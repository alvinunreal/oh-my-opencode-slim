/**
 * Runtime model fallback for foreground (interactive) agent sessions.
 *
 * Retry hooks select an untried model from the agent's configured chain and
 * switch the host's current turn in place. Content-filter refusals and no-route
 * failures share selection and continue the request after a confirmed switch.
 *
 * Spent-allowance errors (issue #966) mark the failing provider exhausted
 * for the descent: failover skips that provider's remaining chain entries,
 * and the error surfaces to the user once no other provider remains.
 *
 */

import { createHmac, randomBytes } from 'node:crypto';
import type { PluginInput } from '@opencode-ai/plugin';
import { ProviderModelIdSchema } from '../../config/model-id-schema';
import { responseError, stringifyError } from '../../utils/child-transcript';
import { isRecord } from '../../utils/guards';
import {
  createInternalAgentTextPart,
  INTERNAL_INITIATOR_METADATA_KEY,
} from '../../utils/internal-initiator';
import { log } from '../../utils/logger';
import { getClient } from '../../utils/opencode-client';
import {
  normalizeAgentHint,
  resolveSessionAgent,
} from '../../utils/prompt-agent';
import { redactSecretsForLog } from '../../utils/redact';
import {
  OperationTimeoutError,
  parseModelReference,
  withTimeout,
} from '../../utils/session';
import type { TimerHandle, TimerSeam } from '../../utils/timer-seam';
import type { ExperimentalV2, V2GenerateModelRef } from '../../v2/client-shim';
import {
  isInternalAdmission,
  isInternalSynthetic,
} from '../../v2/internal-admissions';
import {
  attributedNoRouteModel,
  isNoRouteAnchor,
  noRouteModel,
  noRouteOutcomeID,
} from '../../v2/terminal-fallback';
import type {
  V2SessionContextEvent,
  V2SessionPromptEvent,
} from '../../v2/types';
import type { SessionLifecycle } from '../session-lifecycle';
import { asHttpStatus } from './dedup';

/** Timer port for deterministic test control (see `src/utils/test-timers.ts`):
 *  `now` is observation time; scheduling
 *  comes from `TimerSeam`. Wire both from one harness only when a test wants
 *  them to track together. */
export interface ForegroundFallbackTimers extends TimerSeam {
  now?: () => number;
}

type V2SwitchDetail = {
  agentName: string | undefined;
  variant: string | undefined;
};
type ChainEntry = { id: string; variant?: string };
const entryKey = (id: string, variant?: string) =>
  JSON.stringify([id, variant ?? 'default']);
const asEntry = (entry: ForegroundFallbackModel): ChainEntry =>
  typeof entry === 'string' ? { id: entry } : entry;
const keyOf = (entry: ChainEntry) => entryKey(entry.id, entry.variant);
const sameEntry = (a?: ChainEntry, b?: ChainEntry) =>
  a?.id === b?.id && (a?.variant ?? 'default') === (b?.variant ?? 'default');
// A sole model-only slot uses the native selection's variant.
const matchesConfiguredEntry = (
  entry: ChainEntry,
  current: ChainEntry,
  chain: ReadonlyArray<ForegroundFallbackModel>,
) =>
  sameEntry(entry, current) ||
  (entry.id === current.id &&
    (entry.variant ?? 'default') === 'default' &&
    chain.filter((other) => asEntry(other).id === current.id).length === 1);
type V2RetrySwitchModel = (
  sessionID: string,
  model: V2GenerateModelRef,
  operation?: SwitchOperation,
) => Promise<unknown>;
type PolicyLoader = (
  sessionID: string,
  signal: AbortSignal,
) => Promise<void> | void;
type Launch = {
  agent: string;
  start: number;
  entries: readonly ChainEntry[];
  enabled: boolean;
};
type ReadLaunch = (sessionID: string) => Launch | false | undefined;
type SwitchOperation = { canAdvance: () => boolean; signal: AbortSignal };
type SwitchLaunch = (
  sessionID: string,
  from: V2GenerateModelRef,
  model: V2GenerateModelRef,
  operation: SwitchOperation,
) => Promise<unknown>;
type ChildOutcome = Promise<string | undefined>;
type SessionStatusProps = {
  sessionID?: string;
  info?: { id?: string };
  status?: {
    type?: string;
    message?: string;
    attempt?: number;
    next?: number;
  };
  error?: unknown;
};
type V2RefusalStep = {
  assistantMessageID: string;
  agent: string;
  model: V2GenerateModelRef | undefined;
  epoch: TurnEpoch;
};
const EXTERNAL_PROMPT_TICKET = 'oh-my-opencode-slim.external-prompt';
type V2Admission = { messageID: string; ticket?: number };
type V2ExternalAdmissions = {
  lastIntent?: V2Admission;
  pending: Map<string, number | undefined>;
  awaitingEnqueue: Set<number>;
  latestTicket: number;
  running?: V2Admission & { selectionObserved?: true };
};

// ---------------------------------------------------------------------------
// Retryable error detection
// ---------------------------------------------------------------------------

// Match quota/billing codes and phrases, not generic credits/billing text.
const ACCOUNT_POOL_UNAVAILABLE_PATTERN =
  /\baccount pool (?:has no account available|is unavailable)\b/i;
const QUOTA_BILLING_PATTERNS = [
  /\bpersonal-team-blocked\b/i,
  /\bspending.?limit\b/i,
  /\b(?:ran|run) out of credits\b/i,
  // Account-credit refusal (issue #1935): a deterministic billing 400, not a
  // malformed request, so the chain must advance. Narrow by design: the
  // adapter's own wording only, never generic "credit"/"billing" text.
  /insufficient credits|purchase more credits/i,
  /\bcoding plan package has expired\b/i,
  /\b(?:weekly|monthly) limit exhausted\b/i,
  // Deterministic claude-agent subscription-limit signature (issue #1918):
  // "You've hit your weekly limit · Resets at <ISO timestamp>". No HTTP
  // status and type provider.unknown, so only this exact phrasing can
  // classify it. Narrow by design: a bare "weekly limit" without the
  // "You've hit your" prefix must not match.
  /you['’]?ve hit your (?:weekly|5-hour) limit/i,
  /\bindividual quota reached\b/i,
  /\bupgrade your subscription to increase your limits\b/i,
  ACCOUNT_POOL_UNAVAILABLE_PATTERN,
  /\bquota resets? in\s+\d+(?:\.\d+)?\s*[dhms]\b/i,
  /\brequested Antigravity model is not available to the configured accounts\b/i,
  // Free-tier allowance exhausted (e.g. tokenharbor: "Your free allowance for
  // ':free' models is used up. It comes back on <date>"). Permanent billing:
  // the paid model on the same provider still works, so the chain advances.
  /\bfree allowance\b[^.]*\b(?:used up|exhausted)\b/i,
  /\bfree_tier_limit_reached\b/,
];

const PROVIDER_ERROR_PATTERNS = [
  /rate.?limit/i,
  /too many requests/i,
  // NOTE: spent-allowance wording (isSpentQuotaError, issue #966) still
  // fails over, but excludes the failing provider for the descent.
  /quota.?exceeded/i,
  // Reversed wording, e.g. GitHub Copilot: "You have exceeded your monthly
  // quota".
  /\bexceeded\b[^.]{0,40}\bquota\b/i,
  /\bquota\b.*\bexhausted/i,
  /quota.?threshold/i,
  /usage.?exceeded/i,
  /ExceededBudget/i,
  /over.?budget/i,
  /usage limit/i,
  /overloaded/i,
  /resource.?exhausted/i,
  /insufficient.?(quota|balance)/i,
  /high concurrency/i,
  /reduce concurrency/i,
  /monthly usage limit/i,
  /5-hour usage limit/i,
  /weekly usage limit/i,
  // Forbidden / 403 — providers return these instead of explicit rate-limit
  // signals, but they are equally transient and should trigger fallback.
  /forbidden/i,
  /blocked by gateway/i,
  // Auth/credential availability (e.g. CliProxyAPI disables an exhausted
  // upstream and returns 503 "auth_unavailable: no auth available ...").
  // The provider is temporarily unavailable, so the next model should be
  // tried instead of retrying the same dead model.
  /no auth available/i,
  /auth_unavailable/i,
  ...QUOTA_BILLING_PATTERNS,
];
const ACCESS_ERROR_PATTERN = /\b(?:401|403)\b|forbidden|blocked by gateway/i;

// Spent allowance (issue #966): waiting on this provider cannot recover, so
// the provider is skipped for the descent — unless the same carrier carries
// short-horizon retry phrasing.
const SPENT_QUOTA_PATTERNS = [
  /quota.?exceeded/i,
  /\bexceeded\b[^.]{0,40}\bquota\b/i,
  /usage.?exceeded/i,
  /usage.?limit has been reached/i,
  /usage.?limit reached/i,
];

// Short-horizon retry phrasing: the quota may reset soon, so the normal
// failover applies. Excludes bare "Resets in X days/min" (issue #966).
const SHORT_HORIZON_RETRY_PATTERN =
  /retry (after|in)|resets? (after|at)|will reset at|try again|per minute|per day|\btpm\b|\brpm\b/i;

const PROVIDER_STATUS_CODES = new Set([401, 402, 403, 429, 500, 502, 503, 504]);
// v2 host classification ({type, message, status?}); status is omitted when
// the failure carried no HTTP status (e.g. stream-level provider errors).
const FAILOVER_ERROR_TYPES = new Set([
  'provider.rate-limit',
  'provider.quota',
  'provider.auth',
  'provider.internal',
  'provider.transport',
]);
const OPERATIONAL_ERROR_TYPES = new Set([
  'provider.transport',
  'provider.timeout',
  'provider.internal',
  'provider.rate-limit',
  'provider.quota',
  'provider.go-limit',
  'provider.free-limit',
  'provider.budget-limit',
  'provider.model-budget-limit',
  'provider.chatgpt-limit',
  'provider.chatgpt-workspace-limit',
]);
// (ponytail) validated against real OpenCode error shapes
const TRANSPORT_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EAI_AGAIN',
]);
const TRANSPORT_MESSAGE_PATTERNS = [
  /^fetch failed$/i,
  /^socket hang up$/i,
  /^provider request timeout$/i,
  /^request timeout$/i,
  /^connect ECONNREFUSED\b/i,
  /^getaddrinfo ENOTFOUND\b/i,
  // Bun's fetch aborts connections whose response headers never arrive
  // (e.g. an upstream holding the request instead of answering) with this
  // client-side phrasing. Classify it as failover so a hanging upstream
  // triggers the model chain instead of dying as an opaque error.
  /response headers timed out/i,
  // Provider SDKs also report connection failures with natural-language
  // messages (e.g. "stream error: Cannot connect to API") that carry no
  // transport code. Match the narrow phrase only.
  /cannot connect to api/i,
  /did not begin a response within the pre-response time limit/i,
  // Provider auth plugins throw this once their lifecycle ends (e.g.
  // "Antigravity plugin has been disposed" after a host reload). The
  // provider is gone for this request, so the next model should be tried.
  /\bplugin has been disposed\b/i,
];
const PROVIDER_OUTAGE_PATTERNS = [
  /\binternal server error\b/i,
  /\bbad gateway\b/i,
  /\bgateway timeout\b/i,
  /\bservice unavailable\b/i,
  /\bupstream outage\b/i,
  /\bprovider outage\b/i,
  /\bprovider unavailable\b/i,
  /\bno available channel/i,
];
const REQUEST_ERROR_PATTERNS = [
  // Match policy/filter signatures, not generic flagged/policy error text.
  /\bcyber_policy\b/,
  /\bcontent_policy_violation\b/,
  /flagged for possible cybersecurity risk/i,
  /rejected as a result of our safety system/i,
  /response was blocked by the provider's content filter/i,
  /consecutive unknown assistant finishes without tool calls/i,
  /potentially unsafe or sensitive content/i,
  /rejected because it was considered high risk/i,
  /\b(?:DataInspectionFailed|data_inspection_failed)\b/,
  /may contain inappropriate content/i,
  /Content blocked by guardrail/i,
  /\bflagged_input\b/,
];
const VARIANT_UNAVAILABLE_PATTERN = /\bvariant unavailable\b/i;
const MODEL_UNAVAILABLE_PATTERNS = [
  /\bmodel\b.*\bnot available\b/i,
  /\bmodel is not available\b/i,
  /\bunsupported model\b/i,
  /\bunknown model\b/i,
  /\bmodel unavailable\b/i,
  // OpenCode's ProviderModelNotFoundError uses "Model not found" wording; the
  // model may exist on a later entry in the configured chain.
  /\bmodel not found\b/i,
  // Model retired/end-of-life (HTTP 410 Gone) — the model no longer exists,
  // so the next model must be tried instead of retrying the dead one.
  /\bend of life\b/i,
  /\bno longer available\b/i,
  /\breached its end of life\b/i,
  // The AI SDK surfaces HTTP 410 as the bare title "Gone" in the message,
  // with the detail in responseBody.
  /(?:^|\s)Gone(?:$|\s)/i,
];
// Gateways can report transient streaming backpressure without an HTTP status.
// A deterministic 4xx in the same failure still takes precedence.
const GATEWAY_BACKPRESSURE_PATTERNS = [
  /\bstreaming response failed\b/i,
  /\brequest queue is full\b/i,
  /\bworker local total request limit reached\b/i,
];
/** 4xx other than 408 (timeout) and 429 (rate limit). */
const DETERMINISTIC_4XX_PATTERN = /\b4(?!08\b|29\b)\d\d\b/;
// "upstream error" alone is ambiguous: proxies wrap deterministic 4xx (a
// 400-bodied validation failure, a policy rejection) in the same wording.
// Only treat it as transient when the same message carries a 5xx status,
// an outage marker, or a timeout/unavailable marker.
const UPSTREAM_ERROR_PATTERN = /\bupstream error\b/i;
const UPSTREAM_TRANSIENT_MARKERS = [
  /\b5\d\d\b/,
  /time.?out/i,
  /timed out/i,
  /\bunavailable\b/i,
  /\boverload/i,
  /\btry again\b/i,
  /\brate.?limit\b/i,
  /\b429\b/,
];

/** True when the failure carries a 4xx other than 408/429, in its status
 *  or its text: every replay of that request would reproduce it. */
function hasDeterministic4xx(
  text: string,
  statusCode: number | undefined,
): boolean {
  return (
    (statusCode !== undefined &&
      statusCode >= 400 &&
      statusCode < 500 &&
      statusCode !== 408 &&
      statusCode !== 429) ||
    DETERMINISTIC_4XX_PATTERN.test(text)
  );
}

/** True for "upstream error" with transient context, or gateway
 *  backpressure wording, when no deterministic 4xx is present. */
function isTransientGatewayError(
  text: string,
  statusCode: number | undefined,
): boolean {
  if (hasDeterministic4xx(text, statusCode)) return false;
  return (
    (UPSTREAM_ERROR_PATTERN.test(text) &&
      UPSTREAM_TRANSIENT_MARKERS.some((pattern) => pattern.test(text))) ||
    GATEWAY_BACKPRESSURE_PATTERNS.some((pattern) => pattern.test(text))
  );
}

function nestedField(source: unknown, key: string): unknown {
  return isRecord(source) ? source[key] : undefined;
}

const ZHIPU_BILLING_CODE = /^(?:1113|1308|1309|1310)$/;
const RAW_ZHIPU_BILLING_CODE =
  /"(?:1113|1308|1309|1310)"|"code"\s*:\s*(?:1113|1308|1309|1310)\b/;
const RAW_REQUEST_CODE = /"1301"|"error_type"\s*:\s*"refusal"/;

function httpStatusesInMessages(messages: string[]): Set<number> {
  const statuses = new Set<number>();
  for (const message of messages) {
    const bareStatus = asHttpStatus(message.trim());
    if (bareStatus !== undefined) {
      statuses.add(bareStatus);
      continue;
    }
    for (const match of message.matchAll(
      /\b(?:(?:HTTP\s+|status[\s:=]+)(\d{3})\b|upstream request failed:?\s*\[(\d{3})\])/gi,
    )) {
      statuses.add(Number(match[1] ?? match[2]));
    }
  }
  return statuses;
}

/** Each provider body is a separate carrier, even if it contains several fields. */
function errorBodies(error: Record<string, unknown>) {
  const { data, cause, response } = error;
  return [
    nestedField(data, 'body'),
    nestedField(response, 'body'),
    nestedField(cause, 'body'),
    error.body,
    nestedField(data, 'responseBody'),
    nestedField(cause, 'responseBody'),
    error.responseBody,
  ].flatMap((body) => {
    if (typeof body !== 'string' && !isRecord(body)) return [];
    let parsed: unknown = body;
    if (typeof body === 'string') {
      try {
        parsed = JSON.parse(body);
      } catch {
        // The original string remains the carrier when JSON parsing fails.
      }
    }
    const detail = nestedField(parsed, 'error');
    const fields = [detail, parsed].filter(isRecord);
    const codes = fields.map(({ code }) => code);
    const raw = fields.length === 0 && typeof parsed === 'string' ? parsed : '';
    const messages = [
      raw,
      detail,
      ...fields.flatMap(({ message, reason, status, details, code, type }) => [
        message,
        reason,
        status,
        details,
        type,
        typeof code === 'string' && !/^\d+$/.test(code) ? code : undefined,
      ]),
    ].filter(
      (value): value is string => typeof value === 'string' && value !== '',
    );
    return [
      {
        raw,
        messages,
        statuses: [
          ...fields.flatMap(({ status, statusCode }) => [statusCode, status]),
          ...codes,
        ],
        billing: codes.some(
          (code) =>
            (typeof code === 'string' || typeof code === 'number') &&
            ZHIPU_BILLING_CODE.test(String(code)),
        ),
        rejection:
          codes.some((code) => code === 1301 || code === '1301') ||
          fields.some(({ error_type }) => error_type === 'refusal'),
      },
    ];
  });
}

function extractStatusCode(
  error: unknown,
  bodies = isRecord(error) ? errorBodies(error) : [],
): number | undefined {
  if (!isRecord(error)) return undefined;
  const { data, cause, response } = error;
  const dataObj = isRecord(data) ? data : undefined;
  const causeObj = isRecord(cause) ? cause : undefined;
  const responseObj = isRecord(response) ? response : undefined;

  const candidates = [
    error.statusCode,
    nestedField(dataObj, 'statusCode'),
    nestedField(causeObj, 'statusCode'),
    error.status,
    nestedField(responseObj, 'status'),
    nestedField(responseObj, 'statusCode'),
    nestedField(dataObj, 'status'),
    nestedField(nestedField(dataObj, 'response'), 'status'),
    nestedField(causeObj, 'status'),
    nestedField(nestedField(causeObj, 'response'), 'status'),
    ...bodies.flatMap(({ statuses }) => statuses),
  ];
  return candidates.map(asHttpStatus).find((status) => status !== undefined);
}

function eventSessionID(props: {
  sessionID?: string;
  info?: { id?: string };
}): string | undefined {
  return props.sessionID ?? props.info?.id;
}

/**
 * Spent allowance (issue #966): spent-quota wording without short-horizon
 * retry phrasing in the same carrier. The manager excludes the failing
 * provider for the rest of the descent and surfaces the error once no chain
 * entry on another provider remains. Free-tier plan exhaustion is exempt:
 * upstream routes it as permanent billing (immediate failover, budget skip).
 */
const FREE_TIER_BILLING_PATTERN =
  /free usage exceeded|subscribe to go|free allowance[^.]*\b(?:used up|exhausted)\b|free_tier_limit_reached/i;

export function isSpentQuotaError(error: unknown): boolean {
  if (nestedField(error, 'type') === 'provider.free-limit') return false;
  return quotaCarriers(error).some(
    ({ text }) =>
      SPENT_QUOTA_PATTERNS.some((pattern) => pattern.test(text)) &&
      !SHORT_HORIZON_RETRY_PATTERN.test(text) &&
      !FREE_TIER_BILLING_PATTERN.test(text),
  );
}

function plainErrorMessages(error: unknown): string[] {
  if (typeof error === 'string') return [error];
  if (!isRecord(error)) return [];
  const { data, cause } = error;
  return [
    error.message,
    nestedField(data, 'message'),
    nestedField(cause, 'message'),
    nestedField(nestedField(cause, 'data'), 'message'),
    error.status,
    nestedField(data, 'status'),
  ].filter((value): value is string => typeof value === 'string');
}

function errorMessages(error: unknown): string[] {
  return [
    ...plainErrorMessages(error),
    ...(isRecord(error)
      ? errorBodies(error).flatMap(({ messages }) => messages)
      : []),
  ];
}

function quotaCarriers(
  error: unknown,
  bodies = isRecord(error) ? errorBodies(error) : [],
) {
  const codes = isRecord(error)
    ? [
        error.code,
        nestedField(error.data, 'code'),
        nestedField(error.cause, 'code'),
      ]
        .filter((code) => typeof code === 'string' || typeof code === 'number')
        .map(String)
    : [];
  return [
    ...[...codes, ...plainErrorMessages(error)].map((text) => ({
      text,
      billing: /\b(?:1113|1308|1309|1310)\b/.test(text),
    })),
    ...bodies.map(({ raw, messages, billing }) => ({
      text: messages.join(' '),
      billing: billing || RAW_ZHIPU_BILLING_CODE.test(raw),
    })),
  ];
}

const ANTIGRAVITY_412_PATTERNS = [
  ACCOUNT_POOL_UNAVAILABLE_PATTERN,
  /\brequested Antigravity model is not available to the configured accounts\b/i,
  /\bAntigravity did not begin a response within the pre-response time limit\b/i,
  /\bFAILED_PRECONDITION\b/,
  /\bquota resets? in\s+\d+(?:\.\d+)?\s*[dhms]\b/i,
];

function isAntigravity412Error(text: string, statusCode?: number): boolean {
  if (ANTIGRAVITY_412_PATTERNS.some((pattern) => pattern.test(text))) {
    return true;
  }
  // A bare "Precondition Failed" 412 is a request rejection (e.g. If-Match):
  // require an Antigravity, pool, or quota signal.
  return (
    statusCode === 412 &&
    (/\bantigravity\b/i.test(text) ||
      /\baccount pool\b/i.test(text) ||
      /\bquota\b/i.test(text))
  );
}

function failoverScope(error: unknown): 'provider' | 'request' | undefined {
  const type = nestedField(error, 'type');
  if (type === 'provider.free-limit') return 'request';
  if (type === 'provider.invalid-output')
    return isIncompleteStream(error) ? 'provider' : undefined;
  const bodies = isRecord(error) ? errorBodies(error) : [];
  const plain = plainErrorMessages(error);
  const raw = [...plain, ...bodies.map(({ raw }) => raw)].join(' ');
  const messages = [...plain, ...bodies.flatMap(({ messages }) => messages)];
  const text = messages.join(' ');
  const statusCode = extractStatusCode(error, bodies);
  const messageStatuses = httpStatusesInMessages(messages);
  // Recognizable failover bodies count under HTTP 400; other 400s stay hard.
  // OpenRouter can wrap policy rejections in HTTP 403. The request-specific
  // reason must win over provider status/type/transport signals. 421 and 451
  // are request rejections (content filter / legal), not provider outages.
  if (
    type === 'provider.content-filter' ||
    type === 'provider.no-route' ||
    statusCode === 410 ||
    statusCode === 421 ||
    statusCode === 451 ||
    RAW_REQUEST_CODE.test(raw) ||
    messageStatuses.has(410) ||
    bodies.some(({ rejection }) => rejection) ||
    REQUEST_ERROR_PATTERNS.some((pattern) => pattern.test(text)) ||
    VARIANT_UNAVAILABLE_PATTERN.test(text) ||
    MODEL_UNAVAILABLE_PATTERNS.some((pattern) => pattern.test(text))
  ) {
    return 'request';
  }
  if (
    isAntigravity412Error(text, statusCode) ||
    messageStatuses.has(401) ||
    messageStatuses.has(403) ||
    messageStatuses.has(429) ||
    RAW_ZHIPU_BILLING_CODE.test(raw) ||
    bodies.some(({ billing }) => billing) ||
    PROVIDER_ERROR_PATTERNS.some((pattern) => pattern.test(text)) ||
    PROVIDER_OUTAGE_PATTERNS.some((pattern) => pattern.test(text)) ||
    messages.some((message) =>
      TRANSPORT_MESSAGE_PATTERNS.some((pattern) => pattern.test(message)),
    )
  ) {
    return 'provider';
  }
  // "upstream error" alone is ambiguous: proxies wrap deterministic 4xx
  // (a 400-bodied validation failure, a policy rejection) in the same
  // wording. Only treat it as failover with transient context in the
  // same message.
  if (isTransientGatewayError(text, statusCode)) return 'provider';
  if (!isRecord(error)) return undefined;
  if (
    (statusCode !== undefined && PROVIDER_STATUS_CODES.has(statusCode)) ||
    (typeof error.type === 'string' && FAILOVER_ERROR_TYPES.has(error.type)) ||
    [
      error.code,
      nestedField(error.cause, 'code'),
      nestedField(error.data, 'code'),
    ].some((code) => typeof code === 'string' && TRANSPORT_CODES.has(code))
  ) {
    return 'provider';
  }
  return undefined;
}

function isIncompleteStream(error: unknown): boolean {
  return (
    nestedField(error, 'type') === 'provider.invalid-output' &&
    errorMessages(error).some((message) =>
      /(?:OpenAI|Mistral) Chat stream ended without finish_reason|The provider response ended with an unknown finish reason\./.test(
        message,
      ),
    )
  );
}

function rejectsWholeModel(
  error: unknown,
  messages = errorMessages(error),
): boolean {
  const type = nestedField(error, 'type');
  const message = nestedField(error, 'message');
  const text = messages.join(' ');
  return (
    type === 'provider.free-limit' ||
    extractStatusCode(error) === 410 ||
    httpStatusesInMessages(messages).has(410) ||
    (!VARIANT_UNAVAILABLE_PATTERN.test(text) &&
      ((type === 'provider.no-route' &&
        typeof message === 'string' &&
        noRouteModel(message) !== undefined) ||
        MODEL_UNAVAILABLE_PATTERNS.some((pattern) => pattern.test(text))))
  );
}

function isOperationalRetry(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const { type, message, status, response } = error;
  if (
    typeof type !== 'string' ||
    (!OPERATIONAL_ERROR_TYPES.has(type) &&
      type !== 'provider.invalid-output') ||
    typeof message !== 'string' ||
    (status !== undefined && typeof status !== 'number') ||
    status === 401 ||
    status === 403
  )
    return false;
  const body = nestedField(response, 'body');
  const text = typeof body === 'string' ? `${message} ${body}` : message;
  if (
    (response !== undefined && typeof body !== 'string') ||
    ACCESS_ERROR_PATTERN.test(text) ||
    /\b(?:content[_ -]filter(?:ed)?|content[-_\s]?policy|(?:cyber|safety)[_ -]policy)\b/i.test(
      text,
    ) ||
    // A 5xx can mask a native request rejection as provider.internal.
    /\b(?:invalid_prompt|invalid_request(?:_error)?|validationexception|model_not_found)\b/i.test(
      text,
    ) ||
    /violating our usage policy|blocked by content filtering policy|rejected by the safety system|rejected in accordance with our terms of use/i.test(
      text,
    ) ||
    /"(?:code|status|statusCode)"\s*:\s*"?(?:410|421|451)\b/.test(text)
  )
    return false;
  const failure = { type, message, status, responseBody: body };
  if (type === 'provider.invalid-output') return isIncompleteStream(failure);
  return type === 'provider.free-limit' || failoverScope(failure) !== 'request';
}

export function isFailoverError(error: unknown): boolean {
  return failoverScope(error) !== undefined;
}

const INLINE_STATUS_CODES = new Set([401, 410]);
const PERMANENT_QUOTA_BILLING_PATTERNS = [
  ...QUOTA_BILLING_PATTERNS,
  /\bfree usage exceeded\b/i,
  /\bsubscribe to go\b/i,
  /\bFAILED_PRECONDITION\b/,
  // Spent-allowance wording stays out: it keeps the configured initial
  // delay (a recovery window for intercepting plugins).
];

/**
 * Permanent exhaustion skips the initial delay and fails over immediately.
 * Spent-allowance wording is excluded and keeps the configured initial delay.
 */
export function isPermanentQuotaBillingError(error: unknown): boolean {
  const bodies = isRecord(error) ? errorBodies(error) : [];
  const statusCode = extractStatusCode(error, bodies);
  if (statusCode === 402) return true;
  return quotaCarriers(error, bodies).some(({ text, billing }) =>
    isPermanentQuotaCarrier(text, billing, statusCode),
  );
}

function isPermanentQuotaCarrier(
  text: string,
  billing: boolean,
  statusCode?: number,
): boolean {
  // Short-horizon quota resets (e.g. "Rate limited, quota resets in 30s") are
  // transient rate limits, not permanent exhaustion.
  if (
    /\bquota resets? in\s+\d+(?:\.\d+)?\s*s\b/i.test(text) &&
    !/\bquota resets? in\s+\d+(?:\.\d+)?\s*[dhm]\b/i.test(text) &&
    !ACCOUNT_POOL_UNAVAILABLE_PATTERN.test(text) &&
    !/\bindividual quota reached\b/i.test(text) &&
    !/\brequested Antigravity model is not available to the configured accounts\b/i.test(
      text,
    )
  ) {
    return false;
  }
  if (statusCode === 412 && isAntigravity412Error(text, statusCode)) {
    return true;
  }
  return (
    billing ||
    PERMANENT_QUOTA_BILLING_PATTERNS.some((pattern) => pattern.test(text))
  );
}

/**
 * True when the error is the kind the runtime surfaces inline (401 auth,
 * 410 model gone) — persistent, user-visible, already in the conversation.
 * These should NOT get a toast; the runtime's inline rendering is enough.
 * Other failover errors (429 rate-limit, outage, etc.) get a toast instead.
 */
export function isInlineFailoverError(error: unknown): boolean {
  // The AI SDK surfaces 401/410 as bare strings ("Gone",
  // "AI_APICallError: Gone"); match those directly so they stay inline too.
  const bodies = isRecord(error) ? errorBodies(error) : [];
  const statusCode = extractStatusCode(error, bodies);
  if (statusCode !== undefined && INLINE_STATUS_CODES.has(statusCode)) {
    return true;
  }
  const messages = [
    ...plainErrorMessages(error),
    ...bodies.flatMap(({ messages }) => messages),
  ];
  const text = messages.join(' ');
  const messageStatuses = httpStatusesInMessages(messages);
  return (
    /(?:^|\s)Gone(?:$|\s)/i.test(text) ||
    messageStatuses.has(401) ||
    messageStatuses.has(410) ||
    /\bend of life\b/i.test(text) ||
    /\bno longer available\b/i.test(text)
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Longer host backoffs should use the configured model chain instead. */
const MAX_HOST_RETRY_DELAY_MS = 30 * 60_000;
const PROVIDER_MARK_TTL_MS = 30 * 60_000;
/** Ceiling on host calls: a hung transport must not stall fallback. */
const HOST_CALL_TIMEOUT_MS = 2_000;
const REFUSAL_CONTINUATION =
  "The previous response was stopped by the provider's content filter. Continue from where it stopped without repeating completed content.";
const NO_ROUTE_CONTINUATION =
  'The selected model was unavailable. Continue the previous request using the fallback model.';
const noRouteVariant = (message: string) =>
  /^Variant unavailable for .+?: (.+)$/.exec(message)?.[1];
/** Transcript tail size for resolving a no-route failure. */
const FALLBACK_REPLAY_TAIL_MESSAGES = 50;

const FALLBACK_IN_PROGRESS_KEY = Symbol.for(
  'oh-my-opencode-slim.foreground-fallback.in-progress',
);

function getProcessFallbacksInProgress(): Set<string> {
  const globalWithStore = globalThis as typeof globalThis & {
    [FALLBACK_IN_PROGRESS_KEY]?: Set<string>;
  };
  globalWithStore[FALLBACK_IN_PROGRESS_KEY] ??= new Set();
  return globalWithStore[FALLBACK_IN_PROGRESS_KEY];
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

export type ForegroundFallbackModel = string | { id: string; variant?: string };
type TurnEpoch = { lifetime: symbol; turn: symbol };

function ordinaryChain(entries: ReadonlyArray<ForegroundFallbackModel>) {
  return entries
    .map((entry) => (typeof entry === 'string' ? { id: entry } : { ...entry }))
    .filter((entry) => ProviderModelIdSchema.safeParse(entry.id).success);
}

type FallbackDescent = {
  model: string;
  variant?: string;
  fallback: string;
  fallbackVariant?: string;
  midTurnAt?: number;
  /** The next internal admission allowed to re-probe the original model. */
  reprobeAt?: number;
  /** Permanent billing and request-scoped failures do not schedule re-probes. */
  reprobeBlocked?: boolean;
  /** A primary selection is not recovery until that primary step succeeds. */
  reprobeAttempt?: { epoch: TurnEpoch; stepID?: string };
  /** A probe failed, but rollback is not confirmed by the host yet. */
  reprobeRollback?: { blocked: boolean };
};

export type ForegroundFallbackOptions = {
  /**
   * Ordered fallback chains per agent.
   * e.g. { orchestrator: ['anthropic/claude-opus-4-5', 'openai/gpt-4o'] }
   * Scan from the head, skipping tried models and providers abandoned by
   * this session or its parent.
   */
  chains: Record<string, ReadonlyArray<ForegroundFallbackModel>>;
  input: PluginInput;
  /** Canonicalizes actual registered display names, not config aliases. */
  resolveAgentName?: (agent: string) => string;
  /** Host retry events tolerated before the first model switch. @default 3 */
  maxRetries?: number;
  coordinator?: SessionLifecycle;
  onSessionModelChanged?: (
    sessionID: string,
    model: string,
    detail?: V2SwitchDetail,
  ) => void;
  /**
   * Delay supplied to the native retry decision after a fallback switch.
   * @default 500
   */
  retryDelayMs?: number;
  /** Enables steering of host retry decisions. */
  v2RetryEnabled?: boolean;
  /** Opts into per-session primary re-probes after this many hours. */
  reprobeAfterHours?: number;
  timers?: ForegroundFallbackTimers;
};

/**
 * Manages runtime model fallback for foreground agent sessions.
 *
 * Constructed at plugin init with the ordered fallback chains for each agent
 * (built from _modelArray entries in agents.<name>.model).
 */
export class ForegroundFallbackManager {
  private readonly input: PluginInput;
  private readonly resolveAgentName: (agent: string) => string;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private v2RetryEnabled: boolean;
  private readonly reprobeIntervalMs?: number;
  private readonly chainSource: Record<
    string,
    ReadonlyArray<ForegroundFallbackModel>
  >;
  /** sessionID → chain generation pinned when the session registered (the
   *  same generation as its v2 runtime profile). Shallow copies of the
   *  published table: entry arrays are shared, so publishers replace arrays
   *  and never mutate them in place — pinned generations stay stable. */
  private readonly sessionChains = new Map<
    string,
    Record<string, ReadonlyArray<ForegroundFallbackModel>>
  >();
  /** sessionID → last observed selection */
  private readonly sessionModel = new Map<string, ChainEntry>();
  /** sessionID → confirmed fallback model. */
  private readonly activeFallback = new Map<string, ChainEntry>();
  private readonly descent = new Map<string, FallbackDescent>();
  private readonly restoredFrom = new Map<string, FallbackDescent>();
  private readonly busy = new Set<string>();
  private readonly awaitingRun = new Set<string>();
  private readonly restoreTimers = new Map<string, TimerHandle>();
  private readonly restoring = new Set<string>();
  /** Provider failure timestamps survive internal returns to the primary. */
  private readonly downProviders = new Map<string, Map<string, number>>();
  /** sessionID → agent name observed from the host. */
  private readonly sessionAgent = new Map<string, string>();
  /** True when a SessionLifecycle coordinator owns deletion cleanup. */
  private hasCoordinator = false;

  private readonly sessionRetryEnabled = new Map<string, boolean>();
  private readonly sessionLaunchAgent = new Map<string, string>();
  private readonly policyTokens = new Map<string, object>();
  private readLaunch?: ReadLaunch;
  private retryEnabledFor(sessionID: string): boolean {
    const launch = this.readLaunch?.(sessionID);
    return launch === undefined
      ? (this.sessionRetryEnabled.get(sessionID) ?? this.v2RetryEnabled)
      : !!launch && launch.enabled && launch.entries.length > launch.start + 1;
  }
  private loadPolicy?: PolicyLoader;
  private switchLaunch?: SwitchLaunch;
  setPolicyLoader(
    load: PolicyLoader,
    readLaunch: ReadLaunch,
    switchLaunch?: SwitchLaunch,
  ): void {
    this.loadPolicy = load;
    this.readLaunch = readLaunch;
    this.switchLaunch = switchLaunch;
  }
  private hydratePolicy(sessionID: string) {
    if (!this.loadPolicy) return;
    const controller = new AbortController();
    const pending = this.loadPolicy(sessionID, controller.signal);
    if (!pending) return;
    return withTimeout(
      pending,
      HOST_CALL_TIMEOUT_MS,
      'fallback policy lookup timed out',
      this.timerSeam,
    )
      .then(
        () => true,
        (error) => {
          log('[foreground-fallback] could not read session fallback policy', {
            sessionID,
            error: stringifyError(error),
          });
          return false;
        },
      )
      .finally(() => controller.abort());
  }
  setRetryDefault(enabled: boolean): void {
    if (enabled === this.v2RetryEnabled) return;
    this.v2RetryEnabled = enabled;
    if (enabled) return;
    for (const sessionID of new Set([
      ...this.sessionChains.keys(),
      ...this.policyTokens.keys(),
    ])) {
      if (!this.sessionRetryEnabled.has(sessionID))
        this.cancelPolicyWork(sessionID);
    }
  }

  private policyFence(sessionID: string): () => boolean {
    const token = this.policyTokens.get(sessionID) ?? {};
    this.policyTokens.set(sessionID, token);
    return () => !this.disposed && this.policyTokens.get(sessionID) === token;
  }

  private cancelPolicyWork(sessionID: string): void {
    this.policyTokens.delete(sessionID);
    this.clearRestoreTimer(sessionID);
    this.descent.delete(sessionID);
    this.restoredFrom.delete(sessionID);
  }

  private resetPolicyDescent(sessionID: string): void {
    this.cancelPolicyWork(sessionID);
    this.activeFallback.delete(sessionID);
    this.downProviders.delete(sessionID);
    this.requestRejected.delete(sessionID);
    this.resetRecoveryState(sessionID);
  }

  /** child sessionID → parent sessionID (from session.created info). */
  private readonly sessionParent = new Map<string, string | undefined>();
  /** sessionID → entries already attempted this session */
  private readonly sessionTried = new Map<string, Set<string>>();
  /** Request rejections; unavailable models/variants cannot even be sticky. */
  private readonly requestRejected = new Map<string, Map<string, boolean>>();
  /** sessionID → providers whose allowance is spent (issue #966). The chain
   *  walk skips them; once every chain provider is listed the error
   *  surfaces. Holds at most the providers seen failing, and re-arms with
   *  the retry budget (external turn, recovery, return to primary). A
   *  switch still records the provider in downProviders. */
  private readonly quotaExhaustedProviders = new Map<string, Set<string>>();
  /** Process-local sessions with an active fallback switch in flight. */
  private readonly inProgress = getProcessFallbacksInProgress();
  /** The turn in which a session used its one v2 authentication grace retry. */
  private readonly authGrace = new Map<string, symbol>();
  // Timer seams
  private readonly now: () => number;
  private readonly setTimer: (
    callback: () => void,
    delay: number,
  ) => TimerHandle;
  private readonly clearTimer: (timer: TimerHandle) => void;
  private readonly timerSeam: TimerSeam;
  /** New prompt intents fence suspended work without starting an execution. */
  private readonly turnEpoch = new Map<string, TurnEpoch>();
  private readonly startedAt: number;
  private readonly v2Steps = new Map<string, V2RefusalStep>();
  private readonly childOutcomes = new Map<string, ChildOutcome>();
  private readonly refusalRecoveries = new Map<
    string,
    { outcome: ChildOutcome; message: string }
  >();
  private readonly externalAdmissions = new Map<string, V2ExternalAdmissions>();
  private readonly promptSecret = randomBytes(32);
  private readonly promptTickets = new WeakMap<V2SessionPromptEvent, number>();
  private nextPromptTicket = 0;
  /** Absorbed host retries in the current fallback descent. */
  private readonly sessionRetries = new Map<string, number>();
  /** Exhaustion stage: 0 before exhaustion, 1 after the sticky fallback,
   *  and 2 when no further switch is attempted. */
  private readonly chainExhaustion = new Map<string, number>();
  private readonly adoptedChains = new WeakSet<
    ReadonlyArray<ForegroundFallbackModel>
  >();
  /** Fences suspended switches after the plugin is disposed. */
  private disposed = false;
  /** Notifies consumers when a session switches models. */
  private readonly onSessionModelChanged?: (
    sessionID: string,
    model: string,
    detail?: V2SwitchDetail,
  ) => void;
  /** Reports an in-flight fallback switch. */
  isFallbackInProgress(sessionID: string): boolean {
    return this.inProgress.has(sessionID);
  }

  /**
   * Disable the fallback chain for a specific agent.
   * After calling this, rate-limit errors for that agent surface instead of
   * silently falling back through the chain.
   */
  disableChain(agentName: string): void {
    // Keep the key present (known agent, no chain) rather than deleting it,
    // so resolveChain's "known agent without a chain" path applies and the
    // normalized chains retain the agent entry.
    this.chainSource[agentName] = [];
  }

  private pinnedChains(
    sessionID: string,
  ): Record<string, ReadonlyArray<ForegroundFallbackModel>> {
    let pinned = this.sessionChains.get(sessionID);
    if (!pinned) {
      pinned = { ...this.chainSource };
      this.sessionChains.set(sessionID, pinned);
    }
    return pinned;
  }

  /** Pin the live generation once, or install a bound execution policy. */
  pinSessionChains(
    sessionID: string,
    chains?: Record<string, ReadonlyArray<ForegroundFallbackModel>>,
    enabled?: boolean,
    identity?: { parentID?: string; agent?: string; authoritative?: boolean },
  ): void {
    if (
      identity?.authoritative ||
      (identity && !this.sessionParent.has(sessionID))
    )
      this.sessionParent.set(sessionID, identity.parentID);
    if (identity?.agent) this.acceptAgent(sessionID, identity.agent);
    const previousEnabled =
      this.sessionRetryEnabled.get(sessionID) ?? this.v2RetryEnabled;
    if (enabled !== undefined) this.sessionRetryEnabled.set(sessionID, enabled);
    const previous = this.pinnedChains(sessionID);
    if (!chains && enabled === undefined) return;
    const launch = this.readLaunch?.(sessionID);
    const previousLaunch = this.sessionLaunchAgent.get(sessionID);
    if (launch) this.sessionLaunchAgent.set(sessionID, launch.agent);
    else this.sessionLaunchAgent.delete(sessionID);
    const next = chains
      ? Object.fromEntries(
          Object.entries(chains).map(([name, entries]) => [
            name,
            ordinaryChain(entries),
          ]),
        )
      : previous;
    if (chains) {
      for (const [name, entries] of Object.entries(previous)) {
        if (next[name] === undefined && this.adoptedChains.has(entries))
          next[name] = entries;
      }
      this.sessionChains.set(sessionID, next);
    }
    const owner =
      (launch ? launch.agent : undefined) ?? this.sessionAgent.get(sessionID);
    const sameEntries = (name: string) => {
      const before = ordinaryChain(
        previous[name] ?? this.chainSource[name] ?? [],
      );
      const after = ordinaryChain(next[name] ?? this.chainSource[name] ?? []);
      return (
        before.length === after.length &&
        before.every((entry, index) => sameEntry(entry, after[index]))
      );
    };
    if (
      previousLaunch !== (launch ? launch.agent : undefined) ||
      (owner
        ? !sameEntries(owner)
        : [...Object.keys(previous), ...Object.keys(next)].some(
            (name) => !sameEntries(name),
          ))
    )
      this.resetPolicyDescent(sessionID);
    else if (enabled !== undefined && enabled !== previousEnabled)
      this.cancelPolicyWork(sessionID);
  }

  /** Release a session's pinned generation so a retry after a failed
   *  admission recaptures against the generation current at that retry.
   *  Only safe when no request has run — the capture failed before
   *  admission, so no descent can be mid-flight. */
  releaseSessionChains(sessionID: string): void {
    this.resetPolicyDescent(sessionID);
    this.sessionChains.delete(sessionID);
    this.sessionRetryEnabled.delete(sessionID);
    this.sessionLaunchAgent.delete(sessionID);
  }

  registerSessionAgent(sessionID: string, agentName: string): void {
    const normalizedAgentName = normalizeAgentHint(agentName);
    if (!sessionID || !normalizedAgentName) return;
    this.acceptAgent(sessionID, normalizedAgentName);
    this.pinSessionChains(sessionID);
  }

  private sameAgentOwner(
    a: string | undefined,
    b: string | undefined,
  ): boolean {
    return (
      a === b ||
      (a !== undefined &&
        b !== undefined &&
        this.resolveAgentName(a) === this.resolveAgentName(b))
    );
  }

  /** Compare owners for restoration, but keep the host identity for chains. */
  private acceptAgent(sessionID: string, agentName: string): void {
    const previous = this.sessionAgent.get(sessionID);
    if (previous === agentName) return;
    if (previous && !this.sameAgentOwner(previous, agentName))
      this.resetPolicyDescent(sessionID);
    this.sessionAgent.set(sessionID, agentName);
  }

  private v2AgentName(sessionID: string, hint?: unknown): string | undefined {
    return normalizeAgentHint(hint) ?? this.sessionAgent.get(sessionID);
  }

  /** Cancel restore timers and fence off in-flight switches. */
  dispose(): void {
    this.disposed = true;
    for (const timer of this.restoreTimers.values()) this.clearTimer(timer);
    this.restoreTimers.clear();
    this.descent.clear();
    this.restoredFrom.clear();
    this.busy.clear();
    this.awaitingRun.clear();
    this.childOutcomes.clear();
    this.refusalRecoveries.clear();
    this.externalAdmissions.clear();
    this.turnEpoch.clear();
    this.downProviders.clear();
    this.authGrace.clear();
  }

  private rememberOutcome(key: string, outcome: ChildOutcome) {
    if (this.childOutcomes.size >= 1024) {
      const oldest = this.childOutcomes.keys().next().value;
      if (oldest !== undefined) this.childOutcomes.delete(oldest);
    }
    this.childOutcomes.set(key, outcome);
    return outcome;
  }

  private refusalOutcome(
    sessionID: string,
    step: V2RefusalStep,
    error: unknown,
    rawFinish?: unknown,
    probe?: FallbackDescent,
  ): Promise<string | undefined> {
    const key = `${sessionID}\0${step.assistantMessageID}`;
    const existing = this.childOutcomes.get(key);
    if (existing) return existing;
    const outcome = this.rememberOutcome(
      key,
      probe
        ? this.continueAfterProbeRollback(sessionID, step, probe)
        : this.handleV2Refusal(sessionID, step, error, rawFinish),
    );
    const message = nestedField(error, 'message');
    if (typeof message === 'string' && message)
      this.refusalRecoveries.set(sessionID, { outcome, message });
    return outcome;
  }

  refusalRecovery(sessionID: string) {
    const recovery = this.refusalRecoveries.get(sessionID);
    if (!recovery) return;
    return {
      message: recovery.message,
      model: withTimeout(
        recovery.outcome,
        HOST_CALL_TIMEOUT_MS,
        'refusal decision timed out',
        this.timerSeam,
      ).catch(() => undefined),
    };
  }

  pendingRefusalOutcome(sessionID: string, assistantMessageID: string) {
    return this.childOutcomes.get(`${sessionID}\0${assistantMessageID}`);
  }

  /** Model switches persist across external turns. */
  noteExternalTurn(
    sessionID: string,
    model?: string,
    variant?: string,
    restartHold = true,
  ): void {
    const descent = this.descent.get(sessionID);
    const activeFallback = this.activeFallback.get(sessionID);
    const selection = model === undefined ? undefined : { id: model, variant };
    const manualSelection =
      selection !== undefined && !sameEntry(activeFallback, selection);
    if (this.reprobeIntervalMs !== undefined && selection && manualSelection) {
      this.descent.delete(sessionID);
      this.restoredFrom.delete(sessionID);
      this.activeFallback.delete(sessionID);
      this.downProviders.delete(sessionID);
      this.clearRestoreTimer(sessionID);
      this.sessionModel.set(sessionID, selection);
      return;
    }
    if (
      restartHold &&
      descent &&
      !descent.reprobeBlocked &&
      this.reprobeIntervalMs !== undefined &&
      (descent.reprobeAt !== undefined || descent.reprobeAttempt !== undefined)
    ) {
      this.descent.set(sessionID, {
        ...descent,
        reprobeAt: this.now() + this.reprobeIntervalMs,
        reprobeAttempt: undefined,
        reprobeRollback: undefined,
      });
    }
    if (selection) this.sessionModel.set(sessionID, selection);
    if (model !== undefined && activeFallback?.id !== model) {
      this.activeFallback.delete(sessionID);
      this.downProviders.delete(sessionID);
    }
  }

  noteV2Prompt(sessionID: string): void {
    this.requestRejected.delete(sessionID);
    this.advanceTurn(sessionID);
  }

  private signPrompt(
    sessionID: string,
    messageID: string,
    ticket: number,
  ): string {
    return createHmac('sha256', this.promptSecret)
      .update(JSON.stringify([sessionID, messageID, ticket]))
      .digest('base64url');
  }

  stampV2ExternalPrompt(
    event: V2SessionPromptEvent,
    preparingTicket?: number,
  ): number {
    const previous = this.promptTickets.get(event);
    let ticket = preparingTicket ?? previous;
    if (ticket === undefined) {
      const running = this.admissionsFor(event.sessionID).running;
      const observed = this.promptTicket(
        event.sessionID,
        event.messageID,
        event.metadata,
      );
      ticket =
        running?.messageID === event.messageID &&
        running.ticket === observed &&
        observed !== undefined
          ? observed
          : ++this.nextPromptTicket;
    }
    if (ticket !== previous) {
      this.promptTickets.set(event, ticket);
      // OpenCode preserves this metadata in the hook context, not the provider payload.
      event.metadata = {
        ...event.metadata,
        [EXTERNAL_PROMPT_TICKET]: `${ticket}.${this.signPrompt(event.sessionID, event.messageID, ticket)}`,
      };
    }
    return ticket;
  }

  private promptTicket(
    sessionID: string,
    messageID: string,
    metadata: unknown,
  ): number | undefined {
    const stamp = nestedField(metadata, EXTERNAL_PROMPT_TICKET);
    if (typeof stamp !== 'string') return;
    const dot = stamp.indexOf('.');
    const ticket = Number(stamp.slice(0, dot));
    if (
      Number.isSafeInteger(ticket) &&
      ticket > 0 &&
      ticket <= this.nextPromptTicket &&
      stamp === `${ticket}.${this.signPrompt(sessionID, messageID, ticket)}`
    )
      return ticket;
  }

  private admissionsFor(sessionID: string): V2ExternalAdmissions {
    let admissions = this.externalAdmissions.get(sessionID);
    if (!admissions) {
      admissions = {
        pending: new Map(),
        awaitingEnqueue: new Set(),
        latestTicket: 0,
      };
      this.externalAdmissions.set(sessionID, admissions);
    }
    return admissions;
  }

  private consumeV2Admission(
    sessionID: string,
    admissions: V2ExternalAdmissions,
    message: V2Admission,
    model?: { providerID: string; modelID: string; variant?: string },
  ): void {
    const restartHold =
      admissions.running?.messageID !== message.messageID ||
      admissions.running.ticket !== message.ticket;
    if (restartHold) {
      admissions.running = { ...message };
      if (message.ticket !== undefined)
        admissions.latestTicket = Math.max(
          admissions.latestTicket,
          message.ticket,
        );
      this.noteV2Prompt(sessionID);
    }
    const running = admissions.running;
    if (!running || running.selectionObserved) return;
    if (!restartHold && !model) return;
    if (model) running.selectionObserved = true;
    this.noteExternalTurn(
      sessionID,
      model ? `${model.providerID}/${model.modelID}` : undefined,
      model?.variant,
      restartHold,
    );
  }

  noteV2ExternalSelection(
    sessionID: string,
    messages: V2SessionContextEvent['messages'],
    model: { providerID: string; modelID: string; variant?: string },
  ): void {
    if (this.disposed) return;
    const admissions = this.externalAdmissions.get(sessionID);
    if (!admissions) return;
    const { pending, running, awaitingEnqueue, latestTicket } = admissions;
    let previousIndex: number | undefined;
    let i = messages.length - 1;
    while (i >= 0 && messages[i].role !== 'user') i--;
    let selected = false;
    // One native request may promote queued input and synthetic steers together.
    for (; i >= 0 && messages[i].role === 'user'; i--) {
      const { id: messageID, metadata } = messages[i];
      if (
        !messageID ||
        metadata?.[INTERNAL_INITIATOR_METADATA_KEY] === true ||
        isInternalAdmission(sessionID, messageID) ||
        isInternalSynthetic(sessionID, messageID)
      )
        continue;
      const ticket =
        this.promptTicket(sessionID, messageID, metadata) ??
        pending.get(messageID) ??
        (running?.messageID === messageID ? running.ticket : undefined);
      const accepted =
        pending.has(messageID) && pending.get(messageID) === ticket;
      const current =
        running?.messageID === messageID && running.ticket === ticket;
      if (!selected && current && running.selectionObserved) return;
      let beforeStream = false;
      if (
        ticket !== undefined &&
        !accepted &&
        !current &&
        !awaitingEnqueue.has(ticket)
      ) {
        if (ticket <= latestTicket && running)
          previousIndex ??= messages.findLastIndex(
            ({ id }) => id === running.messageID,
          );
        beforeStream =
          ticket > latestTicket ||
          (previousIndex !== undefined &&
            previousIndex >= 0 &&
            previousIndex < i);
      }
      if (!accepted && !current && !beforeStream) continue;
      if (accepted) pending.delete(messageID);
      else if (beforeStream && ticket !== undefined)
        awaitingEnqueue.add(ticket);
      if (ticket !== undefined)
        admissions.latestTicket = Math.max(admissions.latestTicket, ticket);
      if (!selected) {
        this.consumeV2Admission(
          sessionID,
          admissions,
          { messageID, ticket },
          model,
        );
        selected = true;
      }
    }
  }

  /** Keep request-specific probe failures out of later fallback selection. */
  private recordRequestRejection(
    sessionID: string,
    model: string,
    variant: string | undefined,
    error: unknown,
  ): void {
    if (failoverScope(error) !== 'request') return;
    const messages = errorMessages(error);
    const wholeModel = rejectsWholeModel(error, messages);
    const key = wholeModel ? JSON.stringify([model]) : entryKey(model, variant);
    const rejected = this.requestRejected.get(sessionID) ?? new Map();
    rejected.set(
      key,
      rejected.get(key) ||
        wholeModel ||
        VARIANT_UNAVAILABLE_PATTERN.test(messages.join(' ')),
    );
    this.requestRejected.set(sessionID, rejected);
  }

  /** v2 `session.prompt` fence, observed before the hook's awaits: a new
   *  external prompt supersedes in-flight retry switches of the previous turn.
   *  Budgets stay (v2); the shared registry ignores repeated intents. */
  observeExternalPromptIntent(
    sessionID: string,
    messageID: string,
    ticket?: number,
  ): (() => void) | undefined {
    if (this.disposed) return;
    const admissions = this.admissionsFor(sessionID);
    if (
      (admissions.lastIntent?.messageID === messageID &&
        admissions.lastIntent.ticket === ticket) ||
      admissions.running?.messageID === messageID ||
      (admissions.pending.has(messageID) &&
        admissions.pending.get(messageID) === ticket)
    )
      return;
    const intent = { messageID, ticket };
    admissions.lastIntent = intent;
    this.restoredFrom.delete(sessionID);
    this.advanceTurn(sessionID, false);
    // Native preparation can fail after our hook; its intent only fences work
    // while the hook is running. The inbox owns pending admission identity.
    if (ticket !== undefined)
      return () => {
        if (admissions.lastIntent === intent) delete admissions.lastIntent;
      };
  }

  private epochFor(sessionID: string): TurnEpoch {
    let epoch = this.turnEpoch.get(sessionID);
    if (!epoch) {
      epoch = { lifetime: Symbol(), turn: Symbol() };
      this.turnEpoch.set(sessionID, epoch);
    }
    return epoch;
  }

  private advanceTurn(sessionID: string, executing = true): void {
    const { lifetime, turn } = this.epochFor(sessionID);
    this.turnEpoch.set(sessionID, {
      lifetime,
      turn: executing ? Symbol() : turn,
    });
  }

  private isCurrentTurn(sessionID: string, epoch: TurnEpoch): boolean {
    return !this.disposed && this.turnEpoch.get(sessionID) === epoch;
  }

  private isExecutingTurn(sessionID: string, epoch: TurnEpoch): boolean {
    return !this.disposed && this.turnEpoch.get(sessionID)?.turn === epoch.turn;
  }
  constructor(options: ForegroundFallbackOptions) {
    const {
      chains,
      input,
      maxRetries = 3,
      coordinator,
      onSessionModelChanged,
      retryDelayMs = 500,
      v2RetryEnabled = false,
      reprobeAfterHours,
      timers,
    } = options;
    this.input = input;
    this.resolveAgentName = options.resolveAgentName ?? ((agent) => agent);
    this.maxRetries = maxRetries;
    this.retryDelayMs = retryDelayMs;
    this.v2RetryEnabled = v2RetryEnabled;
    this.reprobeIntervalMs =
      reprobeAfterHours === undefined
        ? undefined
        : reprobeAfterHours * 60 * 60 * 1000;
    this.chainSource = chains;
    this.onSessionModelChanged = onSessionModelChanged;
    if (coordinator) {
      this.hasCoordinator = true;
      coordinator.onSessionDeleted((id) => this.forgetSession(id));
    }

    // Timer seams: defaults to platform globals
    // Late-bound: tests may patch the Date.now global after construction.
    this.now = timers?.now ?? (() => Date.now());
    this.setTimer =
      timers?.setTimeout ?? ((callback, delay) => setTimeout(callback, delay));
    this.clearTimer = timers?.clearTimeout ?? ((timer) => clearTimeout(timer));
    this.startedAt = this.now();
    this.timerSeam = {
      setTimeout: this.setTimer,
      clearTimeout: this.clearTimer,
    };
  }

  /** Drop all per-session state once the session is deleted. */
  private forgetSession(id: string): void {
    this.policyTokens.delete(id);
    this.sessionLaunchAgent.delete(id);
    this.clearRestoreTimer(id);
    this.descent.delete(id);
    this.restoredFrom.delete(id);
    this.busy.delete(id);
    this.awaitingRun.delete(id);
    this.refusalRecoveries.delete(id);
    this.sessionModel.delete(id);
    this.sessionParent.delete(id);
    this.activeFallback.delete(id);
    this.downProviders.delete(id);
    this.sessionAgent.delete(id);
    this.sessionTried.delete(id);
    this.requestRejected.delete(id);
    this.sessionChains.delete(id);
    this.sessionRetryEnabled.delete(id);
    this.authGrace.delete(id);
    this.v2Steps.delete(id);
    // An in-flight switch releases inProgress in its own finally block.
    this.turnEpoch.delete(id);
    this.externalAdmissions.delete(id);
    this.sessionRetries.delete(id);
    this.chainExhaustion.delete(id);
    this.quotaExhaustedProviders.delete(id);
  }

  /** Confirmed fallback serving this session, including unexpired provider failures. */
  getActiveFallback(sessionID: string) {
    const model = this.activeFallback.get(sessionID)?.id;
    if (!model) return;
    return { model, downProviders: this.getDownProviders(sessionID) };
  }

  private getDownProviders(sessionID: string): Set<string> {
    const downProviders = new Set<string>();
    const now = this.now();
    for (const [provider, recordedAt] of this.downProviders.get(sessionID) ??
      []) {
      if (now - recordedAt < PROVIDER_MARK_TTL_MS) downProviders.add(provider);
    }
    return downProviders;
  }

  restoreTarget(
    sessionID: string,
    midTurn = false,
    allowReprobe = false,
  ): { model: string; variant?: string } | undefined {
    const descent = this.descent.get(sessionID);
    const reprobeDue =
      allowReprobe &&
      descent?.reprobeAt !== undefined &&
      this.now() >= descent.reprobeAt;
    if (
      !descent ||
      !this.canRestore(sessionID) ||
      descent.reprobeBlocked === true ||
      descent.reprobeAttempt !== undefined ||
      descent.reprobeRollback !== undefined ||
      (descent.reprobeAt !== undefined && !reprobeDue) ||
      (midTurn
        ? !reprobeDue &&
          (descent.midTurnAt === undefined || this.now() < descent.midTurnAt)
        : this.busy.has(sessionID)) ||
      this.awaitingRun.has(sessionID) ||
      this.isFallbackInProgress(sessionID) ||
      (!reprobeDue &&
        this.getDownProviders(sessionID).has(
          parseModelReference(descent.model)?.providerID ?? '',
        ))
    )
      return;
    return {
      model: descent.model,
      ...(descent.variant ? { variant: descent.variant } : {}),
    };
  }

  private clearRestoreTimer(sessionID: string): void {
    const timer = this.restoreTimers.get(sessionID);
    if (timer !== undefined) this.clearTimer(timer);
    this.restoreTimers.delete(sessionID);
  }

  private canRestore(sessionID: string): boolean {
    return (
      !this.disposed &&
      this.readLaunch?.(sessionID) === undefined &&
      this.retryEnabledFor(sessionID)
    );
  }

  private markReprobeAttempt(
    sessionID: string,
    descent: FallbackDescent,
    epoch: TurnEpoch,
  ): void {
    if (
      this.descent.get(sessionID) !== descent ||
      !this.isCurrentTurn(sessionID, epoch)
    )
      return;
    this.descent.set(sessionID, {
      ...descent,
      reprobeAt: undefined,
      reprobeAttempt: { epoch },
    });
    this.sessionModel.set(sessionID, {
      id: descent.model,
      variant: descent.variant,
    });
    this.onSessionModelChanged?.(sessionID, descent.model, {
      agentName: this.sessionAgent.get(sessionID),
      variant: descent.variant,
    });
    log('[foreground-fallback] v2 primary re-probe selected', {
      sessionID,
      model: descent.model,
    });
  }

  /** A timed re-probe is attempted only at an internal continuation boundary. */
  async prepareV2InternalContinuation(sessionID: string): Promise<void> {
    const descent = this.descent.get(sessionID);
    if (descent?.reprobeRollback && descent.reprobeAttempt) {
      await this.rollbackV2Reprobe(
        sessionID,
        descent,
        descent.reprobeRollback.blocked,
      );
      return;
    }
    if (
      !descent ||
      descent.reprobeAt === undefined ||
      this.now() < descent.reprobeAt
    )
      return;
    await this.restoreV2(sessionID, true, true);
  }

  private commitRestore(
    sessionID: string,
    descent: { model: string; variant?: string },
    preserveQuota = false,
  ): void {
    this.descent.delete(sessionID);
    this.activeFallback.delete(sessionID);
    this.sessionModel.set(sessionID, {
      id: descent.model,
      variant: descent.variant,
    });
    this.resetRecoveryState(sessionID, preserveQuota);
    this.clearRestoreTimer(sessionID);
    this.onSessionModelChanged?.(sessionID, descent.model, {
      agentName: this.sessionAgent.get(sessionID),
      variant: descent.variant,
    });
    log('[foreground-fallback] restored original model', {
      sessionID,
      model: descent.model,
    });
  }

  private async restoreV2(
    sessionID: string,
    midTurn = false,
    allowReprobe = false,
  ): Promise<void> {
    const descent = this.descent.get(sessionID);
    if (
      !descent ||
      !this.canRestore(sessionID) ||
      this.restoring.has(sessionID)
    )
      return;
    const policyLive = this.policyFence(sessionID);
    const reprobeEpoch = this.epochFor(sessionID);
    const target = this.restoreTarget(sessionID, midTurn, allowReprobe);
    if (!target) {
      if (midTurn) return;
      // A configured re-probe happens only at an internal admission. Do not
      // schedule the ordinary provider-mark expiry callback for this descent.
      if (
        descent.reprobeAt !== undefined ||
        descent.reprobeBlocked ||
        descent.reprobeRollback
      )
        return;
      const provider = parseModelReference(descent.model)?.providerID;
      const markedAt = provider
        ? this.downProviders.get(sessionID)?.get(provider)
        : undefined;
      if (
        markedAt !== undefined &&
        markedAt + PROVIDER_MARK_TTL_MS > this.now() &&
        !this.restoreTimers.has(sessionID)
      ) {
        this.restoreTimers.set(
          sessionID,
          this.setTimer(
            () => {
              this.restoreTimers.delete(sessionID);
              void this.restoreV2(sessionID);
            },
            markedAt + PROVIDER_MARK_TTL_MS - this.now(),
          ),
        );
      }
      return;
    }
    const switchModel = (
      this.input as PluginInput & { experimental_v2?: ExperimentalV2 }
    ).experimental_v2?.switchModel;
    const session = getClient(this.input).session;
    if (!switchModel || typeof session.get !== 'function') return;
    this.restoring.add(sessionID);
    let keepMarker = false;
    let reprobeSwitch: Promise<unknown> | undefined;
    let reconcileStaleReprobe = false;
    try {
      const result = await withTimeout(
        session.get({ path: { id: sessionID } }),
        HOST_CALL_TIMEOUT_MS,
        'foreground restore session lookup timed out',
        this.timerSeam,
      );
      const data: unknown = result.data;
      if (
        result.error ||
        !isRecord(data) ||
        !isRecord(data.model) ||
        this.descent.get(sessionID) !== descent ||
        (allowReprobe && !this.isCurrentTurn(sessionID, reprobeEpoch)) ||
        !this.restoreTarget(sessionID, midTurn, allowReprobe)
      )
        return;
      const current = data.model;
      const hostModel =
        typeof current.providerID === 'string' && typeof current.id === 'string'
          ? `${current.providerID}/${current.id}`
          : undefined;
      if (!hostModel) return;
      // A native agent switch may retain the fallback model. Check the
      // identity from this same read before restoring the old agent's model.
      const agent = this.v2AgentName(sessionID, data.agent);
      if (agent) this.acceptAgent(sessionID, agent);
      if (this.descent.get(sessionID) !== descent) return;
      if (
        hostModel === descent.model &&
        (current.variant ?? 'default') === (descent.variant ?? 'default')
      ) {
        if (allowReprobe) {
          this.markReprobeAttempt(sessionID, descent, reprobeEpoch);
        } else {
          this.commitRestore(sessionID, descent);
        }
        return;
      }
      if (
        hostModel !== descent.fallback ||
        (current.variant ?? 'default') !==
          (descent.fallbackVariant ?? 'default')
      ) {
        this.descent.delete(sessionID);
        this.activeFallback.delete(sessionID);
        this.sessionModel.set(sessionID, {
          id: hostModel,
          variant:
            typeof current.variant === 'string' ? current.variant : undefined,
        });
        this.clearRestoreTimer(sessionID);
        return;
      }
      const ref = parseModelReference(target.model);
      if (!ref) return;
      if (
        !this.restoreTarget(sessionID, midTurn, allowReprobe) ||
        (allowReprobe && !this.isCurrentTurn(sessionID, reprobeEpoch))
      )
        return;
      if (midTurn && !allowReprobe) this.restoredFrom.set(sessionID, descent);
      reprobeSwitch = switchModel(sessionID, {
        providerID: ref.providerID,
        id: ref.modelID,
        ...(target.variant ? { variant: target.variant } : {}),
      });
      await withTimeout(
        reprobeSwitch,
        HOST_CALL_TIMEOUT_MS,
        'foreground restore model switch timed out',
        this.timerSeam,
      );
      if (
        policyLive() &&
        this.canRestore(sessionID) &&
        this.descent.get(sessionID) === descent &&
        this.isCurrentTurn(sessionID, reprobeEpoch)
      ) {
        if (allowReprobe) {
          this.markReprobeAttempt(sessionID, descent, reprobeEpoch);
        } else {
          // The triggering step reset old quota; retain evidence from the ACK wait.
          this.commitRestore(sessionID, descent, midTurn);
          keepMarker = true;
        }
      } else if (allowReprobe) {
        // The host accepted the primary switch after a newer turn superseded
        // this probe. Reconcile only after releasing the old restore lock.
        reconcileStaleReprobe = true;
      }
    } catch (error) {
      // A timed-out switch may still have landed on the host.
      keepMarker = error instanceof OperationTimeoutError;
      if (
        allowReprobe &&
        error instanceof OperationTimeoutError &&
        reprobeSwitch
      ) {
        // A newer turn may have replaced the descent before timeout. Track
        // settlement anyway; the reconciliation path checks current ownership.
        void reprobeSwitch
          .then(
            () => {
              if (policyLive())
                return this.reconcileLatePrimarySwitch(
                  sessionID,
                  descent,
                  reprobeEpoch,
                );
            },
            () => undefined,
          )
          .catch((lateError) => {
            log(
              '[foreground-fallback] late primary probe reconciliation failed',
              {
                sessionID,
                error: stringifyError(lateError),
              },
            );
          });
      }
      if (
        allowReprobe &&
        this.canRestore(sessionID) &&
        this.descent.get(sessionID) === descent &&
        this.isCurrentTurn(sessionID, reprobeEpoch) &&
        this.reprobeIntervalMs !== undefined
      ) {
        if (error instanceof OperationTimeoutError && reprobeSwitch) {
          const pendingRollback: FallbackDescent = {
            ...descent,
            reprobeAt: undefined,
            reprobeAttempt: { epoch: reprobeEpoch },
            reprobeRollback: { blocked: false },
          };
          this.descent.set(sessionID, pendingRollback);
        } else {
          this.descent.set(sessionID, {
            ...descent,
            reprobeAt: this.now() + this.reprobeIntervalMs,
            reprobeAttempt: undefined,
            reprobeRollback: undefined,
          });
        }
      }
      log('[foreground-fallback] v2 restore failed', {
        sessionID,
        error: stringifyError(error),
      });
    } finally {
      if (!keepMarker && this.restoredFrom.get(sessionID) === descent)
        this.restoredFrom.delete(sessionID);
      this.restoring.delete(sessionID);
      if (reconcileStaleReprobe && policyLive()) {
        try {
          await this.reconcileLatePrimarySwitch(
            sessionID,
            descent,
            reprobeEpoch,
          );
        } catch (error) {
          log(
            '[foreground-fallback] stale primary probe reconciliation failed',
            { sessionID, error: stringifyError(error) },
          );
        }
      }
    }
  }

  private commitSwitch(
    sessionID: string,
    from: string | undefined,
    model: string,
    error: unknown,
    detail?: V2SwitchDetail,
    fromVariant?: string,
    operational = false,
  ): void {
    const fromProvider = from
      ? parseModelReference(from)?.providerID
      : undefined;
    if (from && !operational) {
      const previous = this.descent.get(sessionID);
      // v2 records the fallback variant; a different one there is a manual pick.
      const sameFallback =
        previous?.fallback === from &&
        (previous.fallbackVariant ?? 'default') === (fromVariant ?? 'default');
      const reprobeFailure =
        previous?.reprobeAttempt !== undefined &&
        previous.model === from &&
        (previous.variant ?? 'default') === (fromVariant ?? 'default');
      const extend = sameFallback || reprobeFailure ? previous : undefined;
      const reprobeEligible =
        failoverScope(error) === 'provider' &&
        !isPermanentQuotaBillingError(error);
      const reprobeAt =
        this.reprobeIntervalMs === undefined
          ? undefined
          : reprobeFailure
            ? reprobeEligible
              ? this.now() + this.reprobeIntervalMs
              : undefined
            : (extend?.reprobeAt ??
              (reprobeEligible
                ? this.now() + this.reprobeIntervalMs
                : undefined));
      const reprobeBlocked =
        this.reprobeIntervalMs !== undefined &&
        (reprobeFailure
          ? !reprobeEligible
          : (extend?.reprobeBlocked ?? !reprobeEligible));
      const originExhausted =
        (isSpentQuotaError(error) || isPermanentQuotaBillingError(error)) &&
        (!extend ||
          (fromProvider !== undefined &&
            fromProvider === parseModelReference(extend.model)?.providerID));
      this.descent.set(sessionID, {
        model: extend?.model ?? from,
        variant: extend ? extend.variant : fromVariant,
        fallback: model,
        fallbackVariant: detail?.variant,
        midTurnAt: originExhausted
          ? undefined
          : extend
            ? extend.midTurnAt
            : failoverScope(error) === 'provider'
              ? this.now() + PROVIDER_MARK_TTL_MS
              : undefined,
        ...(reprobeAt === undefined ? {} : { reprobeAt }),
        ...(reprobeBlocked ? { reprobeBlocked: true } : {}),
      });
      this.clearRestoreTimer(sessionID);
    }
    const downProviders = new Map(this.downProviders.get(sessionID));
    if (
      fromProvider &&
      (failoverScope(error) === 'provider' ||
        (operational &&
          nestedField(error, 'type') !== 'provider.free-limit' &&
          isOperationalRetry(error)))
    ) {
      downProviders.set(fromProvider, this.now());
    }
    const toProvider = parseModelReference(model)?.providerID;
    if (toProvider) downProviders.delete(toProvider);
    this.downProviders.set(sessionID, downProviders);
    const selection = { id: model, variant: detail?.variant };
    this.activeFallback.set(sessionID, selection);
    this.sessionModel.set(sessionID, selection);
    this.onSessionModelChanged?.(sessionID, model, detail);
    log('[foreground-fallback] active fallback committed', {
      sessionID,
      model,
      downProviders: [...downProviders.keys()].sort(),
    });
  }

  /**
   * Process an OpenCode plugin event.
   * Call this from the plugin's `event` hook for every event received.
   */
  async handleEvent(rawEvent: unknown): Promise<void> {
    const event = rawEvent as {
      type: string;
      properties?: unknown;
      data?: unknown;
    };
    if (!event?.type) return;
    if (
      event.type === 'session.inbox.enqueued' ||
      event.type === 'session.inbox.delivered' ||
      event.type === 'session.inbox.cancelled'
    ) {
      this.observeV2Inbox(event.type, event.data ?? event.properties);
      return;
    }
    if (
      !this.v2RetryEnabled &&
      this.sessionRetryEnabled.size === 0 &&
      !this.loadPolicy
    )
      return;
    switch (event.type) {
      case 'session.execution.failed':
        await this.handleV2ExecutionFailed(
          event,
          rawEvent as { id?: unknown; created?: unknown },
        );
        break;

      case 'session.execution.interrupted':
        await this.handleV2ExecutionInterrupted(event);
        break;

      case 'session.step.started':
        this.handleV2StepStarted(event);
        break;

      case 'session.step.failed':
        this.handleV2StepFailed(event);
        break;

      case 'session.step.ended':
      case 'session.execution.succeeded':
        await this.handleV2StepEnded(event);
        break;

      case 'session.status':
        await this.handleSessionStatus(event);
        break;

      case 'session.idle':
        await this.handleSessionIdle(event);
        break;

      case 'session.created':
        this.handleSessionCreated(event);
        break;

      case 'session.deleted':
        this.handleSessionDeleted(event);
        break;
    }
  }

  observeV2Inbox(
    type: string,
    props: unknown,
  ): (V2Admission & { sessionID: string }) | undefined {
    if (
      this.disposed ||
      !isRecord(props) ||
      typeof props.sessionID !== 'string' ||
      typeof props.inboxID !== 'string'
    )
      return;
    const { sessionID, inboxID: messageID } = props;
    if (type === 'session.inbox.enqueued') {
      const item = props.item;
      if (!isRecord(item) || item.type !== 'user') return;
      const metadata = nestedField(item.payload, 'metadata');
      if (
        nestedField(metadata, INTERNAL_INITIATOR_METADATA_KEY) === true ||
        isInternalAdmission(sessionID, messageID)
      )
        return;
      const admissions = this.admissionsFor(sessionID);
      const ticket = this.promptTicket(sessionID, messageID, metadata);
      if (ticket !== undefined && admissions.awaitingEnqueue.delete(ticket))
        return;
      if (
        admissions.running?.messageID !== messageID ||
        admissions.running.ticket !== ticket
      )
        admissions.pending.set(messageID, ticket);
      return;
    }
    const admissions = this.externalAdmissions.get(sessionID);
    const ticket = admissions?.pending.get(messageID);
    if (type === 'session.inbox.cancelled') {
      if (
        admissions?.lastIntent?.messageID === messageID &&
        admissions.lastIntent.ticket === ticket
      )
        delete admissions.lastIntent;
      admissions?.pending.delete(messageID);
      return { sessionID, messageID, ticket };
    }
    if (
      type === 'session.inbox.delivered' &&
      admissions?.pending.delete(messageID)
    )
      this.consumeV2Admission(sessionID, admissions, { messageID, ticket });
  }

  private async handleV2ExecutionFailed(
    event: { properties?: unknown; data?: unknown },
    rawEvent: { id?: unknown; created?: unknown },
  ): Promise<void> {
    const props = isRecord(event.data) ? event.data : event.properties;
    if (
      !isRecord(props) ||
      typeof props.sessionID !== 'string' ||
      !isRecord(props.error)
    )
      return;
    const { sessionID, error } = props;
    const epoch = this.epochFor(sessionID);
    const descent = this.descent.get(sessionID);
    const attempt = descent?.reprobeAttempt;
    const probe =
      descent &&
      attempt &&
      this.canRestore(sessionID) &&
      this.isExecutingTurn(sessionID, attempt.epoch)
        ? descent
        : undefined;
    const noRoute = error.type === 'provider.no-route';
    const message =
      noRoute && typeof error.message === 'string' ? error.message : undefined;
    const model = message === undefined ? undefined : noRouteModel(message);
    const variant = message === undefined ? undefined : noRouteVariant(message);
    if (
      probe &&
      ((model !== undefined && model !== probe.model) ||
        (variant !== undefined && variant !== (probe.variant ?? 'default')))
    )
      return;
    if (noRoute && typeof rawEvent.created === 'number') {
      const outcome = await this.handleV2NoRoute(
        sessionID,
        error,
        {
          ...(typeof rawEvent.id === 'string'
            ? { executionID: rawEvent.id }
            : {}),
          time: { completed: rawEvent.created, created: rawEvent.created },
        },
        probe,
      );
      if (outcome === 'obsolete') return;
    }
    if (probe && attempt && this.isCurrentReprobe(sessionID, probe, epoch)) {
      this.recordRequestRejection(sessionID, probe.model, probe.variant, error);
      await this.rollbackV2Reprobe(
        sessionID,
        probe,
        failoverScope(error) !== 'provider' ||
          isPermanentQuotaBillingError(error),
      );
    }
  }

  private async handleV2ExecutionInterrupted(event: {
    properties?: unknown;
    data?: unknown;
  }): Promise<void> {
    const props = isRecord(event.data) ? event.data : event.properties;
    if (!isRecord(props) || typeof props.sessionID !== 'string') return;
    const sessionID = props.sessionID;
    const descent = this.descent.get(sessionID);
    const attempt = descent?.reprobeAttempt;
    const step = this.v2Steps.get(sessionID);
    if (
      !descent ||
      !attempt ||
      !this.isExecutingTurn(sessionID, attempt.epoch) ||
      (attempt.stepID !== undefined &&
        (step?.assistantMessageID !== attempt.stepID ||
          step.epoch.turn !== attempt.epoch.turn)) ||
      this.restoring.has(sessionID)
    )
      return;

    await this.rollbackV2Reprobe(sessionID, descent);
  }

  private async rollbackV2Reprobe(
    sessionID: string,
    descent: FallbackDescent,
    blocked = false,
  ): Promise<FallbackDescent | undefined> {
    const attempt = descent.reprobeAttempt;
    if (
      !attempt ||
      !this.canRestore(sessionID) ||
      !this.isExecutingTurn(sessionID, attempt.epoch) ||
      this.descent.get(sessionID) !== descent ||
      this.restoring.has(sessionID)
    )
      return;
    const epoch = this.epochFor(sessionID);
    const fallback = parseModelReference(descent.fallback);
    const switchModel = (
      this.input as PluginInput & { experimental_v2?: ExperimentalV2 }
    ).experimental_v2?.switchModel;
    if (!fallback || !switchModel || this.disposed) return;

    this.restoring.add(sessionID);
    try {
      const shouldBlock = blocked || descent.reprobeRollback?.blocked === true;
      // Both host reads can outlive the turn. Validate synchronously before
      // acting on either result, including a successful but stale lookup.
      const reconcile = (
        live: Awaited<ReturnType<typeof this.readV2Selection>>,
      ): FallbackDescent | 'switch' | undefined => {
        if (!this.isCurrentReprobe(sessionID, descent, epoch)) return;
        if (!live) {
          this.keepReprobeRollbackPending(sessionID, descent, shouldBlock);
          return;
        }
        const expectedAgent = this.sessionAgent.get(sessionID);
        if (
          (expectedAgent !== undefined &&
            !this.sameAgentOwner(expectedAgent, live.agent)) ||
          !sameEntry(this.activeFallback.get(sessionID), {
            id: descent.fallback,
            variant: descent.fallbackVariant,
          })
        ) {
          this.dropStaleReprobe(sessionID, descent, live);
          return;
        }
        this.acceptAgent(sessionID, live.agent);
        if (this.matchesDescentModel(live, descent, true)) {
          return this.finishV2ReprobeRollback(
            sessionID,
            descent,
            attempt,
            epoch,
            shouldBlock,
          );
        } else if (this.matchesDescentModel(live, descent, false)) {
          return 'switch';
        } else {
          this.dropStaleReprobe(sessionID, descent, live);
        }
      };

      const initial = reconcile(await this.readV2Selection(sessionID));
      if (initial !== 'switch') return initial;
      let rollbackSwitch: Promise<unknown> | undefined;
      try {
        rollbackSwitch = switchModel(sessionID, {
          providerID: fallback.providerID,
          id: fallback.modelID,
          ...(descent.fallbackVariant
            ? { variant: descent.fallbackVariant }
            : {}),
        });
        await withTimeout(
          rollbackSwitch,
          HOST_CALL_TIMEOUT_MS,
          'foreground primary probe rollback timed out',
          this.timerSeam,
        );
      } catch (error) {
        log('[foreground-fallback] primary re-probe rollback switch failed', {
          sessionID,
          errorType: nestedField(error, 'type') ?? nestedField(error, 'status'),
          error: stringifyError(error),
        });
      }

      if (!this.isCurrentReprobe(sessionID, descent, epoch)) return;
      const confirmed = reconcile(await this.readV2Selection(sessionID));
      if (confirmed === 'switch') {
        this.keepReprobeRollbackPending(sessionID, descent, shouldBlock);
      } else {
        return confirmed;
      }
    } catch (error) {
      if (this.isCurrentReprobe(sessionID, descent, epoch))
        this.keepReprobeRollbackPending(
          sessionID,
          descent,
          blocked || descent.reprobeRollback?.blocked === true,
        );
      log(
        '[foreground-fallback] primary re-probe rollback could not verify host state',
        {
          sessionID,
          errorType: nestedField(error, 'type') ?? nestedField(error, 'status'),
          error: stringifyError(error),
        },
      );
    } finally {
      this.restoring.delete(sessionID);
    }
  }

  private async readV2Selection(
    sessionID: string,
  ): Promise<{ model: string; variant?: string; agent: string } | undefined> {
    const session = getClient(this.input).session;
    if (typeof session.get !== 'function') return;
    const result = await withTimeout(
      session.get({ path: { id: sessionID } }),
      HOST_CALL_TIMEOUT_MS,
      'foreground probe rollback session lookup timed out',
      this.timerSeam,
    );
    const data: unknown = result.data;
    if (
      result.error ||
      !isRecord(data) ||
      !isRecord(data.model) ||
      typeof data.model.providerID !== 'string' ||
      typeof data.model.id !== 'string' ||
      (data.model.variant !== undefined &&
        typeof data.model.variant !== 'string') ||
      typeof data.agent !== 'string'
    )
      return;
    const agent = normalizeAgentHint(data.agent);
    if (!agent) return;
    return {
      model: `${data.model.providerID}/${data.model.id}`,
      ...(typeof data.model.variant === 'string'
        ? { variant: data.model.variant }
        : {}),
      agent,
    };
  }

  private matchesDescentModel(
    selection: { model: string; variant?: string },
    descent: FallbackDescent,
    fallback: boolean,
  ): boolean {
    const model = fallback ? descent.fallback : descent.model;
    const variant = fallback ? descent.fallbackVariant : descent.variant;
    return (
      selection.model === model &&
      (selection.variant ?? 'default') === (variant ?? 'default')
    );
  }

  private isCurrentReprobe(
    sessionID: string,
    descent: FallbackDescent,
    epoch: TurnEpoch,
  ): boolean {
    return (
      this.canRestore(sessionID) &&
      this.descent.get(sessionID) === descent &&
      this.isCurrentTurn(sessionID, epoch)
    );
  }

  private keepReprobeRollbackPending(
    sessionID: string,
    descent: FallbackDescent,
    blocked: boolean,
  ): void {
    if (this.descent.get(sessionID) !== descent) return;
    this.descent.set(sessionID, {
      ...descent,
      ...(blocked ? { reprobeBlocked: true } : {}),
      reprobeRollback: { blocked },
    });
  }

  private finishV2ReprobeRollback(
    sessionID: string,
    descent: FallbackDescent,
    attempt: NonNullable<FallbackDescent['reprobeAttempt']>,
    epoch: TurnEpoch,
    blocked: boolean,
  ): FallbackDescent | undefined {
    if (
      !this.isCurrentReprobe(sessionID, descent, epoch) ||
      this.reprobeIntervalMs === undefined
    )
      return;
    if (
      attempt.stepID &&
      this.v2Steps.get(sessionID)?.assistantMessageID === attempt.stepID
    )
      this.v2Steps.delete(sessionID);
    const {
      reprobeAt: _reprobeAt,
      reprobeBlocked: _reprobeBlocked,
      reprobeAttempt: _reprobeAttempt,
      reprobeRollback: _reprobeRollback,
      ...heldDescent
    } = descent;
    const retained: FallbackDescent = {
      ...heldDescent,
      ...(blocked
        ? { reprobeBlocked: true }
        : { reprobeAt: this.now() + this.reprobeIntervalMs }),
    };
    this.descent.set(sessionID, retained);
    const selection = {
      id: descent.fallback,
      variant: descent.fallbackVariant,
    };
    this.sessionModel.set(sessionID, selection);
    this.activeFallback.set(sessionID, selection);
    this.onSessionModelChanged?.(sessionID, descent.fallback, {
      agentName: this.sessionAgent.get(sessionID),
      variant: descent.fallbackVariant,
    });
    return retained;
  }

  private dropStaleReprobe(
    sessionID: string,
    descent: FallbackDescent,
    selection: { model: string; variant?: string; agent: string },
  ): void {
    if (this.descent.get(sessionID) !== descent) return;
    this.descent.delete(sessionID);
    this.restoredFrom.delete(sessionID);
    this.activeFallback.delete(sessionID);
    this.downProviders.delete(sessionID);
    this.clearRestoreTimer(sessionID);
    this.sessionModel.set(sessionID, {
      id: selection.model,
      variant: selection.variant,
    });
    this.acceptAgent(sessionID, selection.agent);
    this.onSessionModelChanged?.(sessionID, selection.model, {
      agentName: selection.agent,
      variant: selection.variant,
    });
  }

  private async reconcileLatePrimarySwitch(
    sessionID: string,
    originalDescent: FallbackDescent,
    originalEpoch: TurnEpoch,
  ): Promise<void> {
    const descent = this.descent.get(sessionID);
    const epoch = this.turnEpoch.get(sessionID);
    if (
      this.disposed ||
      epoch?.lifetime !== originalEpoch.lifetime ||
      !descent ||
      descent.model !== originalDescent.model ||
      descent.variant !== originalDescent.variant ||
      descent.fallback !== originalDescent.fallback ||
      descent.fallbackVariant !== originalDescent.fallbackVariant ||
      !this.canRestore(sessionID) ||
      !sameEntry(this.activeFallback.get(sessionID), {
        id: descent.fallback,
        variant: descent.fallbackVariant,
      })
    )
      return;
    if (descent.reprobeAttempt && descent.reprobeRollback) {
      await this.rollbackV2Reprobe(
        sessionID,
        descent,
        descent.reprobeRollback.blocked,
      );
      return;
    }
    if (
      descent.reprobeAt === undefined ||
      !sameEntry(this.sessionModel.get(sessionID), {
        id: descent.fallback,
        variant: descent.fallbackVariant,
      })
    )
      return;
    const live = await this.readV2Selection(sessionID);
    if (
      !live ||
      this.descent.get(sessionID) !== descent ||
      !this.isCurrentTurn(sessionID, epoch)
    )
      return;
    const expectedAgent = this.sessionAgent.get(sessionID);
    if (
      (expectedAgent !== undefined &&
        !this.sameAgentOwner(expectedAgent, live.agent)) ||
      !this.matchesDescentModel(live, descent, false)
    ) {
      this.dropStaleReprobe(sessionID, descent, live);
      return;
    }
    const pending: FallbackDescent = {
      ...descent,
      reprobeAt: undefined,
      reprobeAttempt: { epoch },
      reprobeRollback: { blocked: false },
    };
    this.descent.set(sessionID, pending);
    await this.rollbackV2Reprobe(sessionID, pending);
  }

  private handleV2StepStarted(event: {
    properties?: unknown;
    data?: unknown;
  }): void {
    const props = isRecord(event.data) ? event.data : event.properties;
    if (
      isRecord(props) &&
      typeof props.sessionID === 'string' &&
      typeof props.assistantMessageID === 'string' &&
      typeof props.agent === 'string' &&
      isRecord(props.model) &&
      typeof props.model.providerID === 'string' &&
      typeof props.model.id === 'string' &&
      (props.model.variant === undefined ||
        typeof props.model.variant === 'string')
    ) {
      this.v2Steps.set(props.sessionID, {
        assistantMessageID: props.assistantMessageID,
        agent: props.agent,
        epoch: this.epochFor(props.sessionID),
        model: {
          providerID: props.model.providerID,
          id: props.model.id,
          ...(typeof props.model.variant === 'string'
            ? { variant: props.model.variant }
            : {}),
        },
      });
      const descent = this.descent.get(props.sessionID);
      const attempt = descent?.reprobeAttempt;
      const expectedAgent = this.sessionAgent.get(props.sessionID);
      if (
        descent &&
        attempt &&
        this.isExecutingTurn(props.sessionID, attempt.epoch) &&
        (expectedAgent === undefined ||
          this.sameAgentOwner(expectedAgent, props.agent)) &&
        `${props.model.providerID}/${props.model.id}` === descent.model &&
        (props.model.variant ?? 'default') === (descent.variant ?? 'default')
      ) {
        this.descent.set(props.sessionID, {
          ...descent,
          reprobeAttempt: {
            ...attempt,
            stepID: props.assistantMessageID,
          },
        });
      }
    }
  }

  private handleV2StepFailed(event: {
    properties?: unknown;
    data?: unknown;
  }): void {
    const props = isRecord(event.data) ? event.data : event.properties;
    if (
      isRecord(props) &&
      typeof props.sessionID === 'string' &&
      typeof props.assistantMessageID === 'string' &&
      props.finish === 'content-filter'
    ) {
      const step = this.v2Steps.get(props.sessionID);
      if (step?.assistantMessageID === props.assistantMessageID)
        void this.refusalOutcome(
          props.sessionID,
          step,
          props.error,
          props.rawFinish,
        );
    }
  }

  private async handleV2StepEnded(event: {
    type: string;
    properties?: unknown;
    data?: unknown;
  }): Promise<void> {
    const props = isRecord(event.data) ? event.data : event.properties;
    if (
      isRecord(props) &&
      typeof props.sessionID === 'string' &&
      (event.type === 'session.execution.succeeded' ||
        props.finish === 'stop' ||
        props.finish === 'tool-calls' ||
        props.finish === 'length')
    ) {
      const step = this.v2Steps.get(props.sessionID);
      const restored = this.restoredFrom.get(props.sessionID);
      if (
        event.type === 'session.step.ended' &&
        step !== undefined &&
        restored !== undefined &&
        step.assistantMessageID === props.assistantMessageID &&
        step.model &&
        `${step.model.providerID}/${step.model.id}` === restored.model &&
        (step.model.variant ?? 'default') === (restored.variant ?? 'default')
      )
        this.restoredFrom.delete(props.sessionID);
      const reprobeDescent = this.descent.get(props.sessionID);
      const reprobeAttempt = reprobeDescent?.reprobeAttempt;
      const reprobeStepStarted =
        reprobeDescent !== undefined &&
        reprobeAttempt?.stepID !== undefined &&
        step?.assistantMessageID === reprobeAttempt.stepID &&
        step.epoch.turn === reprobeAttempt.epoch.turn &&
        this.isExecutingTurn(props.sessionID, reprobeAttempt.epoch) &&
        step.model !== undefined &&
        `${step.model.providerID}/${step.model.id}` === reprobeDescent.model &&
        (step.model.variant ?? 'default') ===
          (reprobeDescent.variant ?? 'default');
      const reprobeStepSucceeded =
        reprobeStepStarted &&
        event.type === 'session.step.ended' &&
        props.assistantMessageID === reprobeAttempt.stepID;
      if (reprobeStepSucceeded && reprobeDescent)
        this.commitRestore(props.sessionID, reprobeDescent);
      if (
        event.type === 'session.execution.succeeded' &&
        reprobeDescent &&
        reprobeAttempt &&
        !reprobeStepStarted
      ) {
        const epoch = this.epochFor(props.sessionID);
        await this.rollbackV2Reprobe(
          props.sessionID,
          reprobeDescent,
          reprobeDescent.reprobeRollback?.blocked,
        );
        if (!this.isCurrentTurn(props.sessionID, epoch)) return;
      }
      this.resetRecoveryState(props.sessionID);
      if (
        event.type === 'session.step.ended' &&
        props.finish === 'tool-calls'
      ) {
        const epoch = this.epochFor(props.sessionID);
        await this.prepareV2InternalContinuation(props.sessionID);
        if (this.isCurrentTurn(props.sessionID, epoch))
          await this.restoreV2(props.sessionID, true);
      }
    }
  }

  private async handleSessionStatus(event: {
    properties?: unknown;
  }): Promise<void> {
    const props = event.properties as SessionStatusProps | undefined;
    if (!props) return;
    const sessionID = eventSessionID(props);
    if (!sessionID) return;
    if (props.status?.type === 'busy' || props.status?.type === 'retry') {
      this.busy.add(sessionID);
      this.awaitingRun.delete(sessionID);
    } else if (props.status?.type === 'idle') {
      this.busy.delete(sessionID);
      if (!this.inProgress.has(sessionID) && !this.awaitingRun.has(sessionID))
        this.refusalRecoveries.delete(sessionID);
    }
  }
  private async handleSessionIdle(event: {
    properties?: unknown;
  }): Promise<void> {
    const props = event.properties as { sessionID?: string } | undefined;
    const sessionID = props?.sessionID;
    if (!sessionID) return;
    this.busy.delete(sessionID);
    await this.restoreV2(sessionID);
  }

  private handleSessionCreated(event: { properties?: unknown }): void {
    const info = (
      event.properties as
        | { info?: { id?: string; parentID?: string } }
        | undefined
    )?.info;
    if (info?.id && (info.parentID || !this.sessionParent.has(info.id))) {
      this.sessionParent.set(info.id, info.parentID);
    }
  }

  private handleSessionDeleted(event: { properties?: unknown }): void {
    const props = event.properties as
      | { sessionID?: string; info?: { id?: string } }
      | undefined;
    const id = props?.info?.id || props?.sessionID;
    if (id) {
      log('[foreground-fallback] session.deleted observed', {
        sessionID: id,
      });
      this.sessionParent.delete(id);
      // Without a lifecycle coordinator this event is the only deletion
      // signal, so it must clear the retry/terminal state too.
      if (!this.hasCoordinator) this.forgetSession(id);
    }
  }

  /** v2 retry-hook steering. The host calls this hook whenever it is about
   *  to retry (or give up on) a provider failure for a session, passing the
   *  mutable `decision` the host will honor. Steering absorbs host retries
   *  up to `maxRetries`, then switches the model in place via
   *  `session.switchModel` and mutates `decision` so the host retries the
   *  CURRENT turn on the new model — no transcript replay; per-turn races
   *  with new user turns are guarded by epoch validation and `v2RetryEnabled`. */
  async handleV2Retry(
    event: {
      sessionID: string;
      agent?: string;
      model: { providerID: string; id: string; variant?: string };
      error: unknown;
      decision?: { retry: boolean; delay?: number };
    },
    switchModel: V2RetrySwitchModel,
  ): Promise<void> {
    const { sessionID } = event;
    const from = `${event.model.providerID}/${event.model.id}`;
    const variant = event.model.variant;
    const selection = { id: from, variant };
    let failover = false;
    try {
      if (this.disposed) return;
      const epoch = this.epochFor(sessionID);
      const hint = normalizeAgentHint(event.agent);
      if (hint) this.acceptAgent(sessionID, hint);
      const policy = this.hydratePolicy(sessionID);
      if (policy && (!(await policy) || !this.isCurrentTurn(sessionID, epoch)))
        return;
      const operational = !!this.readLaunch?.(sessionID);
      if (operational && !this.switchLaunch) return;
      const agent = this.v2AgentName(sessionID, hint);
      if (!this.retryEnabledFor(sessionID) || this.inProgress.has(sessionID))
        return;
      const restored = this.restoredFrom.get(sessionID);
      this.restoredFrom.delete(sessionID);
      const currentDescent = this.descent.get(sessionID);
      const reprobeFailure =
        !operational &&
        currentDescent?.reprobeAttempt?.epoch.turn === epoch.turn &&
        currentDescent.model === from &&
        (event.model.variant ?? 'default') ===
          (currentDescent.variant ?? 'default');
      const scope = operational ? undefined : failoverScope(event.error);
      const skipHostBudget =
        scope === 'request' ||
        (operational &&
          (nestedField(event.error, 'type') === 'provider.content-filter' ||
            nestedField(event.error, 'type') === 'provider.free-limit'));
      const operationalRetry = (error: unknown) =>
        isRecord(error) &&
        (error.type === 'provider.content-filter' || isOperationalRetry(error));
      failover = operational
        ? operationalRetry(event.error)
        : scope !== undefined;
      if (!failover) return;
      if (operational && !this.resolveChain(agent, selection, sessionID).length)
        return;
      if (reprobeFailure)
        this.recordRequestRejection(sessionID, from, variant, event.error);
      // After a timed-out switch the descent is still live, so the normal
      // path stays safe; only a pending or confirmed restore needs this.
      if (
        !operational &&
        restored?.fallback === from &&
        (restored.fallbackVariant ?? 'default') === (variant ?? 'default') &&
        (this.restoring.has(sessionID) ||
          this.descent.get(sessionID) !== restored)
      ) {
        this.recordRequestRejection(sessionID, from, variant, event.error);
        this.markQuotaExhausted(sessionID, from, event.error);
        event.decision = { retry: true, delay: this.retryDelayMs };
        return;
      }
      if (
        !operational &&
        this.sessionTried.get(sessionID)?.has(keyOf(selection)) &&
        !sameEntry(this.sessionModel.get(sessionID), selection)
      )
        return;
      this.sessionModel.set(sessionID, selection);
      // Spent allowance on every chain provider: leave the host decision.
      // The host names the model whose attempt failed, so attribution is
      // direct: no echo heuristic on this path (an old model's late retry
      // was already dropped by the tried-model check above).
      if (
        !reprobeFailure &&
        this.surfacesSpentQuota(sessionID, event.error, from, variant)
      )
        return;
      const auth401 =
        !operational &&
        isRecord(event.error) &&
        event.error.type === 'provider.auth' &&
        event.error.status === 401;
      if (
        auth401 &&
        !reprobeFailure &&
        this.authGrace.get(sessionID) !== epoch.turn
      ) {
        this.authGrace.set(sessionID, epoch.turn);
        event.decision = { retry: true, delay: 0 };
        return;
      }
      if (event.decision?.retry === true) {
        this.rearmIfFreshDescent(sessionID);
        // Request rejections and spent allowance cannot recover by retrying
        // this model, so steer without charging the host-retry budget.
        if (
          !auth401 &&
          !reprobeFailure &&
          !isPermanentQuotaBillingError(event.error) &&
          !isSpentQuotaError(event.error) &&
          !skipHostBudget &&
          this.absorbHostRetry(sessionID, event.decision.delay)
        )
          return;
      }
      this.inProgress.add(sessionID);
      try {
        const nextModel = await this.switchV2InPlace(
          sessionID,
          from,
          event.error,
          switchModel,
          () => this.isCurrentTurn(sessionID, epoch),
          variant,
          reprobeFailure && currentDescent
            ? {
                model: currentDescent.fallback,
                variant: currentDescent.fallbackVariant,
              }
            : undefined,
          operational,
        );
        if (nextModel)
          event.decision = { retry: true, delay: this.retryDelayMs };
      } finally {
        this.inProgress.delete(sessionID);
      }
    } catch (err) {
      log(
        '[foreground-fallback] retry hook switch failed; host decision unchanged',
        { sessionID: event?.sessionID, error: stringifyError(err) },
      );
    } finally {
      const error = isRecord(event.error) ? event.error : undefined;
      log('[foreground-fallback] v2 retry hook observed', {
        sessionID,
        agent: event.agent,
        from,
        failover,
        steering: this.retryEnabledFor(sessionID),
        type: typeof error?.type === 'string' ? error.type : undefined,
        status: typeof error?.status === 'number' ? error.status : undefined,
        message:
          typeof error?.message === 'string'
            ? redactSecretsForLog(error.message).slice(0, 300)
            : undefined,
        retryAfterMs:
          typeof error?.retryAfterMs === 'number'
            ? error.retryAfterMs
            : undefined,
        decision: event.decision,
      });
    }
  }

  private async switchV2InPlace(
    sessionID: string,
    from: string | undefined,
    error: unknown,
    switchModel: V2RetrySwitchModel | undefined,
    selectionLive: () => boolean,
    fromVariant?: string,
    forcedFallback?: { model: string; variant?: string },
    operational = false,
  ): Promise<string | undefined> {
    const policyLive = this.policyFence(sessionID);
    const live = () => {
      const launch = operational && this.readLaunch?.(sessionID);
      return (
        policyLive() &&
        (operational
          ? !!launch && launch.enabled
          : this.retryEnabledFor(sessionID)) &&
        selectionLive()
      );
    };
    const launchSwitcher = operational ? this.switchLaunch : undefined;
    const fromRef = operational && from ? parseModelReference(from) : undefined;
    const launchFrom =
      fromRef && launchSwitcher
        ? {
            providerID: fromRef.providerID,
            id: fromRef.modelID,
            ...(fromVariant ? { variant: fromVariant } : {}),
          }
        : undefined;
    if (operational && (!launchSwitcher || !launchFrom)) return;
    if (!operational && !switchModel) return;
    let picked: string | undefined;
    let switchRequest: Promise<unknown> | undefined;
    let detail: V2SwitchDetail | undefined;
    let confirmed = false;
    const operation = operational ? new AbortController() : undefined;
    try {
      const forcedRef = forcedFallback
        ? parseModelReference(forcedFallback.model)
        : undefined;
      const selected =
        forcedFallback && forcedRef
          ? {
              agentName: this.sessionAgent.get(sessionID) ?? 'orchestrator',
              currentModel: from,
              nextModel: forcedFallback.model,
              ref: forcedRef,
              variant: forcedFallback.variant,
            }
          : this.selectFallbackModel(sessionID, error);
      if (!selected || selected === 'exhausted') return;
      const { agentName, nextModel, ref, variant } = selected;
      picked = nextModel;
      detail = { agentName, variant };
      const model = {
        providerID: ref.providerID,
        id: ref.modelID,
        ...(variant ? { variant } : {}),
      };
      if (launchSwitcher && launchFrom && operation) {
        switchRequest = launchSwitcher(sessionID, launchFrom, model, {
          canAdvance: () => !operation.signal.aborted && live(),
          signal: operation.signal,
        });
      } else if (switchModel) {
        switchRequest = switchModel(sessionID, model);
      } else {
        return;
      }
      await withTimeout(
        switchRequest,
        HOST_CALL_TIMEOUT_MS,
        'foreground retry model switch timed out',
        this.timerSeam,
      );
      if (!live()) return;
      confirmed = true;
      this.commitSwitch(
        sessionID,
        from,
        nextModel,
        error,
        detail,
        fromVariant,
        operational,
      );
      this.showFallbackToast(agentName, nextModel, error);
      log('[foreground-fallback] v2 switched model in place', {
        sessionID,
        from,
        to: nextModel,
      });
      return nextModel;
    } catch (err) {
      operation?.abort(err);
      if (confirmed) {
        log('[foreground-fallback] v2 switch bookkeeping failed', {
          sessionID,
          error: stringifyError(err),
        });
        return picked;
      }
      // Unconfirmed switch: keep the target selectable on the current turn
      // (a timed-out switch may still land; the next event's model is the
      // host truth). A stale turn's timeout must not delete picked from a
      // fresh descent's tried set.
      if (picked && live()) {
        this.sessionTried
          .get(sessionID)
          ?.delete(entryKey(picked, detail?.variant));
      }
      const pendingSwitch = switchRequest;
      if (
        !operational &&
        err instanceof OperationTimeoutError &&
        picked &&
        pendingSwitch
      ) {
        // Late landing: the timeout cannot cancel the host call. Reconcile
        // only if this turn is still current and the observed model is still
        // the source or already the target; leave any newer, different
        // selection untouched. A new user turn suppresses late reconciliation.
        // The check/write run synchronously. No toast here: the next event's
        // success path notifies; this only repairs state.
        const target = picked;
        void pendingSwitch
          .then(
            () => {
              const observedModel = this.sessionModel.get(sessionID);
              if (
                !live() ||
                (!sameEntry(
                  observedModel,
                  from ? { id: from, variant: fromVariant } : undefined,
                ) &&
                  !sameEntry(observedModel, {
                    id: target,
                    variant: detail?.variant,
                  }))
              )
                return;
              this.commitSwitch(
                sessionID,
                from,
                target,
                error,
                detail,
                fromVariant,
              );
              log('[foreground-fallback] v2 reconciled a late model switch', {
                sessionID,
                from,
                to: target,
              });
            },
            () => {},
          )
          .catch((lateError) => {
            log('[foreground-fallback] v2 late switch bookkeeping failed', {
              sessionID,
              error: stringifyError(lateError),
            });
          });
      }
      log('[foreground-fallback] v2 model switch failed', {
        sessionID,
        error: stringifyError(err),
      });
    }
  }

  private async handleV2NoRoute(
    sessionID: string,
    error: Record<string, unknown>,
    entry: Record<string, unknown>,
    probe?: FallbackDescent,
  ): Promise<'obsolete' | undefined> {
    if (
      this.disposed ||
      error.type !== 'provider.no-route' ||
      typeof error.message !== 'string' ||
      !isRecord(entry.time) ||
      typeof entry.time.completed !== 'number' ||
      !Number.isFinite(entry.time.completed)
    )
      return;
    const failedAt = entry.time.completed;
    if (failedAt < this.startedAt) return 'obsolete';
    const epoch = this.epochFor(sessionID);
    try {
      const policy = this.hydratePolicy(sessionID);
      if (policy && (!(await policy) || !this.isCurrentTurn(sessionID, epoch)))
        return;
      const launch = this.readLaunch?.(sessionID);
      if (!this.retryEnabledFor(sessionID)) return;
      const policyLive = this.policyFence(sessionID);
      const failedVariant = noRouteVariant(error.message);
      const attributed = launch
        ? failedVariant !== undefined
          ? noRouteModel(error.message)
          : attributedNoRouteModel(error.message)
        : undefined;
      if (launch && (!attributed || !this.switchLaunch)) return;
      const session = getClient(this.input).session;
      const result = await withTimeout(
        session.get({ path: { id: sessionID } }),
        HOST_CALL_TIMEOUT_MS,
        'foreground no-route session lookup timed out',
      );
      const data: unknown = result.data;
      if (
        responseError(result) !== undefined ||
        !isRecord(data) ||
        !policyLive()
      )
        return;
      const current = isRecord(data.model) ? data.model : undefined;
      if (
        launch &&
        (!this.readLaunch?.(sessionID) ||
          data.agent !== launch.agent ||
          !attributed ||
          typeof current?.providerID !== 'string' ||
          typeof current.id !== 'string' ||
          (current.variant !== undefined &&
            typeof current.variant !== 'string') ||
          (failedVariant !== undefined &&
            failedVariant !== (current.variant ?? 'default')) ||
          `${current.providerID}/${current.id}` !== attributed ||
          !this.resolveChain(
            launch.agent,
            { id: attributed, variant: current.variant },
            sessionID,
          ).length)
      )
        return;
      if (typeof data.parentID === 'string' && data.parentID) {
        this.sessionParent.set(sessionID, data.parentID);
      }
      let anchor = entry;
      if (launch) {
        const executionID =
          typeof entry.executionID === 'string' ? entry.executionID : undefined;
        if (!executionID) return;
        anchor = { ...entry, id: executionID };
      }
      if (typeof anchor.id !== 'string') {
        let history: { data?: unknown; error?: unknown };
        try {
          history = await withTimeout(
            session.messages({ path: { id: sessionID } }),
            HOST_CALL_TIMEOUT_MS,
            'foreground no-route context lookup timed out',
          );
          if (
            responseError(history) !== undefined ||
            !Array.isArray(history.data)
          )
            throw new Error('foreground no-route context unavailable');
        } catch (error) {
          if (data.parentID) throw error;
          history = await withTimeout(
            session.messages({
              path: { id: sessionID },
              query: { limit: FALLBACK_REPLAY_TAIL_MESSAGES },
            }),
            HOST_CALL_TIMEOUT_MS,
            'foreground no-route tail lookup timed out',
          );
        }
        if (
          responseError(history) !== undefined ||
          !Array.isArray(history.data)
        )
          return;
        const input = history.data.findLast(
          (message: unknown) =>
            isRecord(message) &&
            isRecord(message.info) &&
            isNoRouteAnchor(message.info.role, message.info.status),
        );
        if (!isRecord(input) || !isRecord(input.info)) return;
        anchor = {
          ...input.info,
          id:
            typeof input.info.id === 'string'
              ? noRouteOutcomeID(input.info.id, error.message)
              : undefined,
        };
      }
      if (
        isRecord(anchor.time) &&
        typeof anchor.time.created === 'number' &&
        anchor.time.created > failedAt
      )
        return 'obsolete';
      if (
        typeof anchor.id !== 'string' ||
        !isRecord(anchor.time) ||
        typeof anchor.time.created !== 'number' ||
        !this.isCurrentTurn(sessionID, epoch) ||
        !policyLive()
      )
        return;
      let agent =
        normalizeAgentHint(data.agent) ??
        normalizeAgentHint(anchor.agent) ??
        this.sessionAgent.get(sessionID) ??
        (await resolveSessionAgent(getClient(this.input), sessionID, {
          directory: this.input.directory,
        }));
      if (
        !agent &&
        data.id === sessionID &&
        data.parentID == null &&
        data.agent == null
      ) {
        const native = (
          this.input as PluginInput & { experimental_v2?: ExperimentalV2 }
        ).experimental_v2;
        const owner = normalizeAgentHint(await native?.resolveDefaultAgent?.());
        if (!this.isCurrentTurn(sessionID, epoch) || !policyLive()) return;
        agent = this.sessionAgent.get(sessionID);
        if (!agent && owner && this.hasFallbackChain(sessionID, owner))
          agent = owner;
      }
      if (!agent || !this.isCurrentTurn(sessionID, epoch) || !policyLive())
        return;
      const failedModel = noRouteModel(error.message);
      if (probe) {
        if (
          !this.isCurrentReprobe(sessionID, probe, epoch) ||
          failedModel !== probe.model ||
          (failedVariant === undefined && probe.model === probe.fallback)
        )
          return;
        this.recordRequestRejection(
          sessionID,
          probe.model,
          probe.variant,
          error,
        );
      }
      const failure = launch
        ? attributed
        : (failedModel ??
          (typeof current?.providerID === 'string' &&
          typeof current.id === 'string'
            ? `${current.providerID}/${current.id}`
            : this.sessionModel.get(sessionID)?.id));
      const ref = failure ? parseModelReference(failure) : undefined;
      const model = ref
        ? {
            providerID: ref.providerID,
            id: ref.modelID,
            ...(failedVariant !== undefined
              ? { variant: failedVariant }
              : current?.providerID === ref.providerID &&
                  current.id === ref.modelID &&
                  typeof current.variant === 'string'
                ? { variant: current.variant }
                : {}),
          }
        : undefined;
      await this.refusalOutcome(
        sessionID,
        {
          assistantMessageID: anchor.id,
          agent,
          model,
          epoch,
        },
        error,
        undefined,
        probe,
      );
    } catch (error) {
      log('[foreground-fallback] v2 no-route lookup failed', {
        sessionID,
        error: stringifyError(error),
      });
    }
  }

  private async continueAfterProbeRollback(
    sessionID: string,
    step: V2RefusalStep,
    probe: FallbackDescent,
  ): Promise<string | undefined> {
    if (
      this.inProgress.has(sessionID) ||
      !this.isCurrentReprobe(sessionID, probe, step.epoch)
    )
      return;
    this.inProgress.add(sessionID);
    try {
      const retained = await this.rollbackV2Reprobe(sessionID, probe, true);
      if (!retained || !this.isCurrentReprobe(sessionID, retained, step.epoch))
        return;
      if (
        await this.sendV2Continuation(
          sessionID,
          this.sessionAgent.get(sessionID) ?? step.agent,
          NO_ROUTE_CONTINUATION,
          step.epoch,
        )
      )
        return retained.fallback;
    } catch (error) {
      log('[foreground-fallback] v2 no-route continuation failed', {
        sessionID,
        error: stringifyError(error),
      });
    } finally {
      this.inProgress.delete(sessionID);
    }
  }

  private async handleV2Refusal(
    sessionID: string,
    step: V2RefusalStep,
    error: unknown,
    rawFinish: unknown,
  ): Promise<string | undefined> {
    const epoch = step.epoch;
    const policy = this.hydratePolicy(sessionID);
    if ((policy && !(await policy)) || !this.isCurrentTurn(sessionID, epoch))
      return;
    if (!this.retryEnabledFor(sessionID)) return;
    const operational = !!this.readLaunch?.(sessionID);
    if (operational && !this.switchLaunch) return;
    const agent = this.v2AgentName(sessionID, step.agent);
    const restored = operational
      ? undefined
      : this.sameAgentOwner(agent, this.sessionAgent.get(sessionID))
        ? this.restoredFrom.get(sessionID)
        : undefined;
    this.restoredFrom.delete(sessionID);
    const switchModel = (
      this.input as PluginInput & { experimental_v2?: ExperimentalV2 }
    ).experimental_v2?.switchModel;
    if (
      this.disposed ||
      this.inProgress.has(sessionID) ||
      !isFailoverError(error) ||
      (!operational && !switchModel)
    )
      return;
    const from = step.model
      ? `${step.model.providerID}/${step.model.id}`
      : undefined;
    const selection = from
      ? { id: from, variant: step.model?.variant }
      : undefined;
    const reprobeDescent = operational
      ? undefined
      : this.descent.get(sessionID);
    const reprobeAttempt = reprobeDescent?.reprobeAttempt;
    const failedReprobe =
      !operational &&
      reprobeDescent !== undefined &&
      reprobeAttempt !== undefined &&
      reprobeAttempt.epoch.turn === step.epoch.turn &&
      (reprobeAttempt.stepID === undefined ||
        reprobeAttempt.stepID === step.assistantMessageID) &&
      step.model !== undefined &&
      `${step.model.providerID}/${step.model.id}` === reprobeDescent.model &&
      (step.model.variant ?? 'default') ===
        (reprobeDescent.variant ?? 'default');
    if (
      !operational &&
      selection &&
      this.sessionTried.get(sessionID)?.has(keyOf(selection)) &&
      !sameEntry(this.sessionModel.get(sessionID), selection)
    )
      return;
    this.v2Steps.delete(sessionID);
    if (operational) {
      if (!selection) return;
      if (!this.resolveChain(agent, selection, sessionID).length) return;
    } else if (!this.hasFallbackChain(sessionID, agent)) return;
    const policyLive = this.policyFence(sessionID);
    this.inProgress.add(sessionID);
    log('[foreground-fallback] v2 refusal observed', {
      sessionID,
      agent: step.agent,
      from,
      rawFinish,
    });
    try {
      const session = getClient(this.input).session;
      if (typeof session.get !== 'function') return;
      const result = await withTimeout(
        session.get({ path: { id: sessionID } }),
        HOST_CALL_TIMEOUT_MS,
        'foreground refusal session lookup timed out',
      );
      const data: unknown = result.data;
      if (!policyLive() || !this.retryEnabledFor(sessionID) || !isRecord(data))
        return;
      const current = data.model;
      const restoredStep =
        !operational &&
        restored &&
        from === restored.fallback &&
        (step.model?.variant ?? 'default') ===
          (restored.fallbackVariant ?? 'default') &&
        isRecord(current) &&
        typeof current.providerID === 'string' &&
        typeof current.id === 'string' &&
        `${current.providerID}/${current.id}` === restored.model &&
        (current.variant ?? 'default') === (restored.variant ?? 'default');
      if (operational) {
        if (
          !step.model ||
          !isRecord(current) ||
          typeof current.providerID !== 'string' ||
          typeof current.id !== 'string' ||
          (current.variant !== undefined &&
            typeof current.variant !== 'string') ||
          current.providerID !== step.model.providerID ||
          current.id !== step.model.id ||
          (current.variant ?? 'default') !== (step.model.variant ?? 'default')
        )
          return;
      }
      if (
        (typeof data.agent === 'string' && data.agent !== step.agent) ||
        (!operational &&
          !restoredStep &&
          current !== undefined &&
          step.model !== undefined &&
          (!isRecord(current) ||
            current.providerID !== step.model.providerID ||
            current.id !== step.model.id ||
            (current.variant ?? 'default') !==
              (step.model.variant ?? 'default')))
      )
        return;
      if (!this.isCurrentTurn(sessionID, epoch)) return;
      if (operational && !this.readLaunch?.(sessionID)) return;
      if (agent) this.acceptAgent(sessionID, agent);
      const continuationPolicyLive = this.policyFence(sessionID);
      if (typeof data.parentID === 'string' && data.parentID) {
        this.sessionParent.set(sessionID, data.parentID);
      }
      if (selection && !restoredStep)
        this.sessionModel.set(sessionID, selection);
      if ((restoredStep || failedReprobe) && from)
        this.recordRequestRejection(
          sessionID,
          from,
          step.model?.variant,
          error,
        );
      const nextModel = restoredStep
        ? restored.model
        : await this.switchV2InPlace(
            sessionID,
            from,
            error,
            switchModel,
            // The selection is durable across turns, but not session deletion.
            () =>
              !this.disposed &&
              this.turnEpoch.get(sessionID)?.lifetime === epoch.lifetime,
            step.model?.variant,
            failedReprobe && reprobeDescent
              ? {
                  model: reprobeDescent.fallback,
                  variant: reprobeDescent.fallbackVariant,
                }
              : undefined,
            operational,
          );
      if (
        !nextModel ||
        !continuationPolicyLive() ||
        !this.isCurrentTurn(sessionID, epoch)
      )
        return;
      if (
        await this.sendV2Continuation(
          sessionID,
          step.agent,
          nestedField(error, 'type') === 'provider.no-route'
            ? NO_ROUTE_CONTINUATION
            : REFUSAL_CONTINUATION,
          epoch,
        )
      )
        return nextModel;
    } catch (err) {
      // A timed-out admission may still land; only its busy event releases
      // the continuation fence, never this uncertain failure.
      log('[foreground-fallback] v2 refusal recovery failed', {
        sessionID,
        error: stringifyError(err),
      });
    } finally {
      this.inProgress.delete(sessionID);
      // The failed run's idle may have arrived during this refusal.
      if (!operational && this.isCurrentTurn(sessionID, epoch))
        void this.restoreV2(sessionID);
    }
  }

  private async sendV2Continuation(
    sessionID: string,
    agentName: string,
    text: string,
    epoch: TurnEpoch,
  ): Promise<boolean> {
    this.awaitingRun.add(sessionID);
    const promptResult = await withTimeout(
      getClient(this.input).session.promptAsync({
        path: { id: sessionID },
        body: { agent: agentName, parts: [createInternalAgentTextPart(text)] },
      }),
      HOST_CALL_TIMEOUT_MS,
      'foreground refusal continuation timed out',
    );
    if (isRecord(promptResult) && responseError(promptResult) !== undefined) {
      if (this.turnEpoch.get(sessionID)?.lifetime === epoch.lifetime)
        this.awaitingRun.delete(sessionID);
      return false;
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Retry budget
  // ---------------------------------------------------------------------------

  /** Charge an available host retry against the current descent. */
  private absorbHostRetry(sessionID: string, delayMs?: number): boolean {
    const hasChain = this.hasFallbackChain(sessionID);
    if (hasChain && (delayMs ?? 0) > MAX_HOST_RETRY_DELAY_MS) return false;
    if (!hasChain && (this.chainExhaustion.get(sessionID) ?? 0) >= 2) {
      return false;
    }
    const tried = this.sessionRetries.get(sessionID) ?? 0;
    if (tried < this.maxRetries) {
      this.sessionRetries.set(sessionID, tried + 1);
      log('[foreground-fallback] rate-limit retry', {
        sessionID,
        attempt: tried + 1,
        remaining: this.maxRetries - tried - 1,
      });
      return true;
    }
    return false;
  }

  /** A confirmed recovery starts a new descent, but 401 grace is per execution. */
  private resetRecoveryState(sessionID: string, preserveQuota = false): void {
    this.sessionRetries.delete(sessionID);
    this.chainExhaustion.delete(sessionID);
    this.sessionTried.delete(sessionID);
    if (!preserveQuota) this.quotaExhaustedProviders.delete(sessionID);
  }

  /** Record a spent allowance (issue #966) against the failing model's
   *  provider. Other errors leave the record untouched. */
  private markQuotaExhausted(
    sessionID: string,
    model: string | undefined,
    error: unknown,
  ): ReadonlySet<string> | undefined {
    const provider = model ? parseModelReference(model)?.providerID : undefined;
    if (provider && isSpentQuotaError(error)) {
      let exhausted = this.quotaExhaustedProviders.get(sessionID);
      if (!exhausted) {
        exhausted = new Set();
        this.quotaExhaustedProviders.set(sessionID, exhausted);
      }
      exhausted.add(provider);
    }
    return this.quotaExhaustedProviders.get(sessionID);
  }

  /** Mark spent allowance and surface the error when no provider remains. */
  private surfacesSpentQuota(
    sessionID: string,
    error: unknown,
    failingModel: string,
    variant?: string,
  ): boolean {
    if (!isSpentQuotaError(error)) return false;
    const entries = this.resolveChain(
      this.sessionAgent.get(sessionID),
      { id: failingModel, variant },
      sessionID,
    );
    const exhausted = this.markQuotaExhausted(sessionID, failingModel, error);
    const viable = entries.some(
      (entry) =>
        !exhausted?.has(parseModelReference(entry.id)?.providerID ?? ''),
    );
    if (viable) return false;
    log(
      '[foreground-fallback] spent quota on every chain provider; surfacing',
      {
        sessionID,
        model: failingModel,
        exhausted: [...(exhausted ?? [])].sort(),
      },
    );
    return true;
  }
  /** A return to the OBSERVED configured primary starts a new descent. An
   *  inferred head, dynamic inherit+chain head, or committed fallback does
   *  not count. */
  private rearmIfFreshDescent(sessionID: string): void {
    if (this.readLaunch?.(sessionID) !== undefined) return;
    const observedModel = this.sessionModel.get(sessionID);
    if (!observedModel) return;
    if (sameEntry(this.activeFallback.get(sessionID), observedModel)) return;
    const tried = this.sessionTried.get(sessionID);
    if (!tried || tried.size <= 1) return;
    const agentName = this.sessionAgent.get(sessionID);
    const configured =
      agentName === undefined
        ? undefined
        : (this.pinnedChains(sessionID)[agentName] ??
          this.chainSource[agentName]);
    if (configured) {
      const chain = ordinaryChain(configured);
      if (
        chain[0] === undefined ||
        !matchesConfiguredEntry(chain[0], observedModel, chain)
      )
        return;
    } else if (
      !sameEntry(
        observedModel,
        this.resolveChain(agentName, observedModel, sessionID)[0],
      )
    )
      return;
    // A head whose allowance is spent (issue #966) is not a recovery: the
    // descent continues, so returning to it cannot reopen the chain.
    // A new external turn or a successful response re-arms it instead.
    const headProvider = parseModelReference(observedModel.id)?.providerID;
    if (
      headProvider &&
      this.quotaExhaustedProviders.get(sessionID)?.has(headProvider)
    )
      return;
    this.sessionTried.set(sessionID, new Set());
    this.quotaExhaustedProviders.delete(sessionID);
    this.sessionRetries.delete(sessionID);
    this.chainExhaustion.delete(sessionID);
  }

  private selectFallbackModel(sessionID: string, error: unknown) {
    const observed = this.sessionModel.get(sessionID);
    const agentName = this.sessionAgent.get(sessionID);
    const operational = !!this.readLaunch?.(sessionID);
    const entries = this.resolveChain(agentName, observed, sessionID);
    // Callers pre-check via hasFallbackChain; keep as defensive guard only.
    if (!entries.length) return;
    // When the agent is known but no model was captured, infer the current
    // model as the chain's first entry. Without this, the
    // fallback would incorrectly re-select the primary model as the
    // "next" fallback target.
    const current = observed ?? (agentName ? entries[0] : undefined);
    const currentModel = current?.id;

    if (!this.sessionTried.has(sessionID)) {
      this.sessionTried.set(sessionID, new Set());
    }
    // A fresh turn or continuation returning to the observed configured head
    // re-arms a previous descent. An inferred head or our committed fallback
    // does not: landing on the head mid-descent must retain tried models.
    // A single-entry chain never has tried.size > 1.
    this.rearmIfFreshDescent(sessionID);
    // biome-ignore lint/style/noNonNullAssertion: We just set this above
    const tried = this.sessionTried.get(sessionID)!;

    // Once the sticky retry has failed, leave subsequent errors to the host.
    const exhaustion = this.chainExhaustion.get(sessionID) ?? 0;
    if (exhaustion === 2) return;
    if (current) tried.add(keyOf(current));
    if (!operational && observed)
      this.recordRequestRejection(
        sessionID,
        observed.id,
        observed.variant,
        error,
      );
    const rejected = operational
      ? undefined
      : this.requestRejected.get(sessionID);
    // Re-mark after a re-arm above: the failing provider stays excluded.
    const quotaExhausted = this.markQuotaExhausted(
      sessionID,
      currentModel,
      error,
    );
    const hasAllowance = (model: string) =>
      !quotaExhausted?.has(parseModelReference(model)?.providerID ?? '');

    const downProviders = this.getDownProviders(sessionID);
    const parentID = this.sessionParent.get(sessionID);
    const parentDownProviders = parentID
      ? this.getDownProviders(parentID)
      : undefined;
    const reprobeDescent = this.descent.get(sessionID);
    const origin = reprobeDescent
      ? { id: reprobeDescent.model, variant: reprobeDescent.variant }
      : undefined;
    const blockedProbeOrigin =
      reprobeDescent &&
      (reprobeDescent.reprobeBlocked ||
        (reprobeDescent.reprobeAt !== undefined &&
          this.now() < reprobeDescent.reprobeAt))
        ? origin
        : undefined;
    const skipFailedModel =
      !operational &&
      failoverScope(error) === 'provider' &&
      isPermanentQuotaBillingError(error);
    const rejectedModel =
      operational && rejectsWholeModel(error) ? currentModel : undefined;
    // A sole default entry represents the native variant of the descent's origin.
    const originSlot =
      origin && entries.filter(({ id }) => id === origin.id).length === 1
        ? entries.find(
            ({ id, variant }) =>
              id === origin.id && (variant ?? 'default') === 'default',
          )
        : undefined;
    const candidate = (entry: ChainEntry) =>
      entry === originSlot && origin ? origin : entry;
    const eligible = (entry: ChainEntry, sticky = false) => {
      const rejectedEntry = rejected?.get(keyOf(candidate(entry)));
      return (
        entry.id !== rejectedModel &&
        !rejected?.has(JSON.stringify([entry.id])) &&
        (sticky && this.reprobeIntervalMs === undefined
          ? rejectedEntry !== true
          : rejectedEntry === undefined) &&
        !sameEntry(candidate(entry), blockedProbeOrigin) &&
        hasAllowance(entry.id)
      );
    };
    // A failure after the sticky retry ends the descent even if switching to
    // the sticky entry cleared its provider from the exclusions.
    let next = exhaustion
      ? undefined
      : entries.find((entry) => {
          const provider = parseModelReference(entry.id)?.providerID ?? '';
          return (
            (!skipFailedModel || entry.id !== currentModel) &&
            (operational || !tried.has(keyOf(candidate(entry)))) &&
            eligible(entry) &&
            !downProviders.has(provider) &&
            !parentDownProviders?.has(provider)
          );
        });
    if (!next) {
      if (operational) return;
      if (entries.length > 1) {
        // Retry the last chain entry once, ignoring provider exclusions but
        // retaining tried models. After it fails, stop intervening. Spent
        // allowance (issue #966) is never retried.
        const stickyFallback = entries.findLast((entry) =>
          eligible(entry, true),
        );
        if (stickyFallback === undefined) {
          const allSpent = entries.every(({ id }) => !hasAllowance(id));
          log(
            allSpent
              ? '[foreground-fallback] spent quota on every chain provider; surfacing'
              : '[foreground-fallback] no eligible sticky fallback remains; surfacing',
            {
              sessionID,
              agentName,
              currentModel,
              exhausted: [...(quotaExhausted ?? [])].sort(),
            },
          );
          return;
        }
        if (exhaustion >= 1) {
          this.chainExhaustion.set(sessionID, 2);
          log('[foreground-fallback] chain exhausted after re-fallback', {
            sessionID,
            agentName,
            currentModel,
            tried: [...tried],
          });
          return 'exhausted' as const;
        }
        this.chainExhaustion.set(sessionID, 1);
        log('[foreground-fallback] chain exhausted; retrying sticky fallback', {
          sessionID,
          agentName,
          currentModel,
          tried: [...tried],
          nextModel: stickyFallback.id,
        });
        next = stickyFallback;
      } else {
        this.chainExhaustion.set(sessionID, 2);
        log('[foreground-fallback] fallback chain exhausted', {
          sessionID,
          agentName,
          tried: [...tried],
        });
        return 'exhausted' as const;
      }
    }
    tried.add(keyOf(next));
    const { id: nextModel, variant } = next;
    const ref = parseModelReference(nextModel);
    if (!ref) {
      log('[foreground-fallback] invalid model format', {
        sessionID,
        nextModel,
      });
      return;
    }
    return { agentName, currentModel, nextModel, ref, variant };
  }
  /**
   * Surface a TUI toast when the fallback switches models, so the user isn't
   * surprised by a different model responding (e.g. after a rate-limit on the
   * primary). 401/410 errors (auth, model gone) are already rendered inline by
   * the runtime, so those get no toast — the inline rendering is the notice.
   * Fire-and-forget; a failed toast is never fatal.
   */
  private showFallbackToast(
    agentName: string | undefined,
    nextModel: string,
    error?: unknown,
  ): void {
    // 401/410 surface inline in the conversation; don't toast on top of them.
    if (isInlineFailoverError(error)) return;
    this.input.client?.tui
      ?.showToast({
        body: {
          title: 'Model fallback',
          message: `${agentName ? `@${agentName} ` : ''}switched to ${nextModel}`,
          variant: 'warning',
          duration: 6_000,
        },
      })
      .catch(() => {});
  }

  // ---------------------------------------------------------------------------
  // Chain resolution
  // ---------------------------------------------------------------------------
  /** True when resolveChain yields at least one model for this session. */
  private hasFallbackChain(
    sessionID: string,
    agent = this.sessionAgent.get(sessionID),
  ): boolean {
    return (
      this.resolveChain(agent, this.sessionModel.get(sessionID), sessionID)
        .length > 0
    );
  }

  /**
   * Determine the fallback chain to use for a session.
   *
   * Priority:
   * 1. Agent name known AND has a configured chain → return it, with the
   *    session's live model prepended as a dynamic head when that model is
   *    not part of the configured chain (combined inheritModelFrom + chain
   *    mode: follow the session model first, descend into the configured
   *    entries only when it fails)
   * 2. Agent name known but NO chain in the pinned generation → fall back
   *    to the live chain table for the SAME agent (#1927: a scalar-era
   *    snapshot has no entry at all, so failover would otherwise stay
   *    disabled for it). An explicitly disabled (empty) chain stays empty,
   *    and this never bleeds into other agents' chains.
   * 3. Agent name unknown, current model known → search all chains for
   *    the model to infer which chain to use
   * 4. Nothing matches → flatten all chains as a last resort (only
   *    reached when both agent name and current model are unavailable)
   */
  private resolveChain(
    agentName: string | undefined,
    current: ChainEntry | undefined,
    sessionID: string,
  ): readonly ChainEntry[] {
    const launch = this.readLaunch?.(sessionID);
    if (launch !== undefined) {
      if (launch === false || !launch.enabled || agentName !== launch.agent)
        return [];
      const head = launch.entries[launch.start];
      return head && sameEntry(head, current)
        ? ordinaryChain(launch.entries.slice(launch.start + 1))
        : [];
    }
    // Resolve against the session's pinned generation (lazily pinned on
    // first use), so an in-flight descent never observes a chain swap
    // mid-sequence while its tried-set and exhaustion stage stay valid.
    const generation = this.pinnedChains(sessionID);
    if (agentName) {
      let chain = generation[agentName];
      if (chain === undefined) {
        // No entry in the pinned generation: the session snapshot predates
        // the chain config (scalar-era bundle, #1927) — fall back to the
        // live chain table for the SAME agent. An explicitly disabled chain
        // keeps its empty entry and stays disabled, and this never bleeds
        // into another agent's chain.
        const live = this.chainSource[agentName];
        if (live?.length) {
          const normalized = ordinaryChain(live);
          // Adopt into the existing pin so refreshes cannot change the
          // chain while this session retains its retry and exhaustion state.
          generation[agentName] = normalized;
          this.adoptedChains.add(normalized);
          chain = normalized;
        }
      }
      if (chain) {
        // Dynamic head: when the session runs a model outside the
        // configured chain (session-inherited or /model-picked), that model
        // leads the descent and the configured entries back it. The head is
        // never re-picked — selectFallbackModel marks the current model
        // tried before scanning, so the scan starts at the configured head.
        // Empty chains (disableChain) must stay empty: prepending onto []
        // would resurrect fallback for an agent whose chain was disabled.
        const entries = ordinaryChain(chain);
        if (
          !current ||
          !entries.length ||
          !ProviderModelIdSchema.safeParse(current.id).success
        )
          return entries;
        const index = entries.findIndex((entry) =>
          matchesConfiguredEntry(entry, current, entries),
        );
        if (index === -1) return [current, ...entries];
        if (!sameEntry(entries[index], current)) entries[index] = current;
        return entries;
      }
      // Any known agent without a configured chain: no fallback.
      // Don't bleed into other agents' chains via model-matching —
      // that switches the session to the wrong agent (e.g. Build
      // inherits Orchestrator's chain and becomes Orchestrator).
      return [];
    }

    // Agent unknown: try to infer from the current model.
    const chains = Object.values(generation).map(ordinaryChain);
    if (current) {
      const inferred =
        chains.find((chain) =>
          chain.some((entry) => sameEntry(entry, current)),
        ) ??
        chains.find((chain) => chain.some((entry) => entry.id === current.id));
      if (inferred) return inferred;
    }

    // Last resort: merged list across all agents preserving insertion order.
    // Only reached when both agent name and current model are unavailable.
    const all: ChainEntry[] = [];
    const seen = new Set<string>();
    for (const entry of chains.flat()) {
      const key = keyOf(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(entry);
    }
    return all;
  }
}

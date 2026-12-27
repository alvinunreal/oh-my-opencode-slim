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
import { ProviderModelIdSchema } from '../../config/model-id-schema';
import type { PluginInput } from '../../plugin-contract';
import { responseError, stringifyError } from '../../utils/child-transcript';
import { isRecord } from '../../utils/guards';
import { createInternalAgentTextPart } from '../../utils/internal-initiator';
import { log } from '../../utils/logger';
import { getClient } from '../../utils/opencode-client';
import { normalizeAgentHint } from '../../utils/prompt-agent';
import { redactSecretsForLog } from '../../utils/redact';
import {
  OperationTimeoutError,
  parseModelReference,
  withTimeout,
} from '../../utils/session';
import { isHostTimestamp } from '../../utils/session-runtime-status';
import type { TimerHandle, TimerSeam } from '../../utils/timer-seam';
import type { ExperimentalV2, V2GenerateModelRef } from '../../v2/client-shim';
import { isV2InboxEvent } from '../../v2/event-subscription';
import {
  admitInternalSynthetic,
  CONTINUE_WAKE,
  hasInternalAdmissionMetadata,
  isInternalAdmission,
  isInternalSynthetic,
  sameAdmission,
  stripContinuationWakes,
  type V2Admission,
} from '../../v2/internal-admissions';
import {
  type ChainEntry,
  fromNativeModel,
  readNativeModel,
  sameEntry,
  toNativeModel,
} from '../../v2/model-selection';
import { resolveV2EventPayload } from '../../v2/runtime-profiles';
import {
  isContentFilterStep,
  isNoRouteAnchor,
  noRouteOutcomeID,
  noRouteSelection,
} from '../../v2/terminal-fallback';
import type {
  V2Context,
  V2SessionContextEvent,
  V2SessionPromptEvent,
} from '../../v2/types';
import { appendRetryContinuation } from '../cache-safe-injection';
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
const entryKey = (id: string, variant?: string) =>
  JSON.stringify([id, variant ?? 'default']);
const keyOf = (entry: ChainEntry) => entryKey(entry.id, entry.variant);
// A sole model-only slot uses the native selection's variant.
const matchesConfiguredEntry = (
  entry: ChainEntry,
  current: ChainEntry,
  chain: readonly ChainEntry[],
) =>
  sameEntry(entry, current) ||
  (entry.id === current.id &&
    (entry.variant ?? 'default') === 'default' &&
    chain.filter((other) => other.id === current.id).length === 1);
type V2RetrySwitchModel = ExperimentalV2['switchModel'];
export type ForegroundFallbackService = Pick<
  ForegroundFallbackManager,
  | 'pendingRefusalOutcome'
  | 'refusalRecovery'
  | 'setPolicyLoader'
  | 'pinSessionChains'
  | 'releaseSessionChains'
  | 'observeExternalPromptIntent'
  | 'stampV2ExternalPrompt'
  | 'noteV2ExternalSelection'
  | 'handleV2Retry'
  | 'useNativeContinuations'
  | 'handleV2PrimaryContext'
  | 'handleEvent'
>;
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
type V2RefusalStep = {
  assistantMessageID: string;
  agent: string;
  model: ChainEntry | undefined;
  epoch: TurnEpoch;
  failureType?: string;
  refusal?: { rawFinish: unknown };
};
type PrimaryAttempt = {
  agent: string;
  model: ChainEntry;
  selection?: ChainEntry | null;
  selectionChanged?: true;
  epoch: TurnEpoch;
  attempt?: number;
  retryOffered?: true;
};
type PendingContinue = {
  primary: PrimaryAttempt;
  attempt: number;
  previous?: string;
  terminal?: string;
};
const CONTINUE_KEY = 'content-filter-continue/v1/';
const continueWrites = new Map<string, Promise<unknown>>();

function serializeContinue<T>(sessionID: string, action: () => Promise<T>) {
  const task = (continueWrites.get(sessionID) ?? Promise.resolve())
    .catch(() => {})
    .then(action);
  continueWrites.set(sessionID, task);
  return task.finally(() => {
    if (continueWrites.get(sessionID) === task)
      continueWrites.delete(sessionID);
  });
}

const compacting = (history: Record<string, unknown>[]) =>
  history.some((row) => row.type === 'compaction' && row.status === 'running');

function latestAssistant(history: Record<string, unknown>[]) {
  if (compacting(history)) return;
  return history.findLast((row) => row.type === 'assistant');
}
const EXTERNAL_PROMPT_TICKET = 'oh-my-opencode-slim.external-prompt';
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
const ACCESS_ERROR_PATTERN = /forbidden|blocked by gateway/i;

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
      /\b(?:(?:HTTP(?:\/\d+(?:\.\d+)?)?\s+|status(?:\s+code)?[\s:=]+)(\d{3})\b|upstream request failed:?\s*\[(\d{3})\]|(401)(?=\s+unauthorized\b)|(403)(?=\s+forbidden\b))/gi,
    )) {
      statuses.add(Number(match[1] ?? match[2] ?? match[3] ?? match[4]));
    }
  }
  return statuses;
}

/** Only semantic fields are evidence: request indices aren't HTTP statuses. */
function providerBody(body: string) {
  let parsed: unknown = body;
  try {
    parsed = JSON.parse(body);
  } catch {
    // Providers can return plain text instead of JSON.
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
  return {
    raw,
    messages,
    status: [
      ...fields.flatMap(({ status, statusCode }) => [statusCode, status]),
      ...codes,
    ]
      .map(asHttpStatus)
      .find((value) => value !== undefined),
    transport: codes.some(
      (code) => typeof code === 'string' && TRANSPORT_CODES.has(code),
    ),
    billing: codes.some(
      (code) =>
        (typeof code === 'string' || typeof code === 'number') &&
        ZHIPU_BILLING_CODE.test(String(code)),
    ),
    rejection:
      codes.some((code) => code === 1301 || code === '1301') ||
      fields.some(({ error_type }) => error_type === 'refusal'),
  };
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

function failoverScope(
  type: unknown,
  statusCode: number | undefined,
  texts: ReturnType<typeof errorTexts>,
  incompleteStream: boolean,
  request: boolean,
): 'provider' | 'request' | undefined {
  if (type === 'provider.free-limit') return 'request';
  if (type === 'provider.invalid-output')
    return incompleteStream ? 'provider' : undefined;
  if (request) return 'request';
  const { body, messages, text, raw, messageStatuses } = texts;
  if (
    isAntigravity412Error(text, statusCode) ||
    messageStatuses.has(401) ||
    messageStatuses.has(403) ||
    messageStatuses.has(429) ||
    RAW_ZHIPU_BILLING_CODE.test(raw) ||
    body?.billing ||
    body?.transport ||
    (statusCode !== undefined && PROVIDER_STATUS_CODES.has(statusCode)) ||
    (typeof type === 'string' && FAILOVER_ERROR_TYPES.has(type)) ||
    isTransientGatewayError(text, statusCode) ||
    PROVIDER_ERROR_PATTERNS.some((pattern) => pattern.test(text)) ||
    PROVIDER_OUTAGE_PATTERNS.some((pattern) => pattern.test(text)) ||
    messages.some((message) =>
      TRANSPORT_MESSAGE_PATTERNS.some((pattern) => pattern.test(message)),
    )
  ) {
    return 'provider';
  }
}

// More specific refusal evidence can be wrapped in HTTP 403 or 5xx.
function isRequestFailure(
  type: unknown,
  statusCode: number | undefined,
  { body, text, raw, messageStatuses }: ReturnType<typeof errorTexts>,
): boolean {
  return (
    type === 'provider.content-filter' ||
    type === 'provider.no-route' ||
    statusCode === 410 ||
    statusCode === 421 ||
    statusCode === 451 ||
    (statusCode === 404 && /\bresource not found\b/i.test(text)) ||
    RAW_REQUEST_CODE.test(raw) ||
    messageStatuses.has(410) ||
    body?.rejection ||
    REQUEST_ERROR_PATTERNS.some((pattern) => pattern.test(text)) ||
    VARIANT_UNAVAILABLE_PATTERN.test(text) ||
    MODEL_UNAVAILABLE_PATTERNS.some((pattern) => pattern.test(text))
  );
}

const INCOMPLETE_STREAM_PATTERN =
  /(?:OpenAI|Mistral) Chat stream ended without finish_reason|The provider response ended with an unknown finish reason\./;

function allowsExplicitAdvance(
  error: unknown,
  { body: parsed, messageStatuses }: ReturnType<typeof errorTexts>,
  request: boolean,
  incomplete: boolean,
): boolean {
  if (!isRecord(error)) return false;
  const { type, message, status, response } = error;
  if (type === 'provider.content-filter') return true;
  if (
    typeof type !== 'string' ||
    (!OPERATIONAL_ERROR_TYPES.has(type) &&
      type !== 'provider.invalid-output') ||
    typeof message !== 'string' ||
    (status !== undefined && typeof status !== 'number') ||
    [401, 403].some(
      (code) =>
        status === code || parsed?.status === code || messageStatuses.has(code),
    )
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
  return type === 'provider.invalid-output'
    ? incomplete
    : type === 'provider.free-limit' || !request;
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

function errorTexts(message: string, response: unknown) {
  const source = nestedField(response, 'body');
  const body =
    typeof source === 'string' && source ? providerBody(source) : undefined;
  const messages = body ? [message, ...body.messages] : [message];
  return {
    body,
    messages,
    text: messages.join(' '),
    raw: body?.raw ? `${message} ${body.raw}` : message,
    messageStatuses: httpStatusesInMessages(messages),
  };
}

function classifyFailure(error: unknown) {
  const type = nestedField(error, 'type');
  const message =
    typeof error === 'string' ? error : nestedField(error, 'message');
  const noRoute =
    type === 'provider.no-route' && typeof message === 'string'
      ? noRouteSelection(message)
      : undefined;
  const plain = typeof message === 'string' ? message : '';
  const texts = errorTexts(plain, nestedField(error, 'response'));
  const { body, text, messages, messageStatuses } = texts;
  const status = asHttpStatus(nestedField(error, 'status')) ?? body?.status;
  const incomplete =
    type === 'provider.invalid-output' &&
    messages.some((message) => INCOMPLETE_STREAM_PATTERN.test(message));
  const variantUnavailable = VARIANT_UNAVAILABLE_PATTERN.test(text);
  const request = isRequestFailure(type, status, texts);
  const scope = failoverScope(type, status, texts, incomplete, request);
  // A retry hint in one carrier cannot cancel a spent allowance in the other.
  const carriers = [
    { text: plain, billing: /\b(?:1113|1308|1309|1310)\b/.test(plain) },
  ];
  if (body)
    carriers.push({
      text: body.messages.join(' '),
      billing: body.billing || RAW_ZHIPU_BILLING_CODE.test(body.raw),
    });
  const freeLimit = type === 'provider.free-limit';
  const spent =
    !freeLimit &&
    carriers.some(
      ({ text }) =>
        SPENT_QUOTA_PATTERNS.some((pattern) => pattern.test(text)) &&
        !SHORT_HORIZON_RETRY_PATTERN.test(text) &&
        !FREE_TIER_BILLING_PATTERN.test(text),
    );
  const permanent =
    status === 402 ||
    carriers.some(({ text, billing }) =>
      isPermanentQuotaCarrier(text, billing, status),
    );
  const inline =
    (status !== undefined && INLINE_STATUS_CODES.has(status)) ||
    messageStatuses.has(401) ||
    messageStatuses.has(410) ||
    /(?:^|\s)Gone(?:$|\s)|\bend of life\b|\bno longer available\b/i.test(text);
  const wholeModel =
    freeLimit ||
    status === 410 ||
    (status === 404 && /\bresource not found\b/i.test(text)) ||
    messageStatuses.has(410) ||
    (!variantUnavailable &&
      (noRoute !== undefined ||
        MODEL_UNAVAILABLE_PATTERNS.some((pattern) => pattern.test(text))));
  return {
    type,
    message,
    status,
    scope,
    spent,
    permanent,
    inline,
    wholeModel,
    variantUnavailable,
    noRoute,
    probeEligible: scope === 'provider' && !permanent,
    explicitAdvance: allowsExplicitAdvance(error, texts, request, incomplete),
    freeLimit,
    auth401: type === 'provider.auth' && nestedField(error, 'status') === 401,
  };
}
type Failure = ReturnType<typeof classifyFailure>;
export const isFailoverError = (error: unknown) =>
  classifyFailure(error).scope !== undefined;
export const isSpentQuotaError = (error: unknown) =>
  classifyFailure(error).spent;
export const isPermanentQuotaBillingError = (error: unknown) =>
  classifyFailure(error).permanent;
export const isInlineFailoverError = (error: unknown) =>
  classifyFailure(error).inline;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Longer host backoffs should use the configured model chain instead. */
const MAX_HOST_RETRY_DELAY_MS = 30 * 60_000;

/**
 * The host caps its own retry delay (15 min), so a provider that reports a
 * longer reset via `retryAfterMs` would otherwise look like a short wait.
 * NaN is ignored; Infinity means "never resets" and switches immediately.
 */
function providerRetryDelay(error: unknown, hostDelay?: number): number {
  const retryAfter =
    isRecord(error) &&
    typeof error.retryAfterMs === 'number' &&
    !Number.isNaN(error.retryAfterMs)
      ? error.retryAfterMs
      : 0;
  return Math.max(hostDelay ?? 0, retryAfter);
}
const PROVIDER_MARK_TTL_MS = 30 * 60_000;
/** Ceiling on host calls: a hung transport must not stall fallback. */
const HOST_CALL_TIMEOUT_MS = 2_000;
const REFUSAL_CONTINUATION =
  "The previous response was stopped by the provider's content filter. Continue from where it stopped without repeating completed content.";
const NO_ROUTE_CONTINUATION =
  'The selected model was unavailable. Continue the previous request using the fallback model.';
const FAILED_REQUEST_CONTINUATION =
  'The previous request failed. Continue from where it stopped without repeating completed content.';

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
  origin: ChainEntry;
  retained: ChainEntry;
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
  isRegisteredAgent?: (name: string) => boolean;
  /** Canonicalizes actual registered display names, not config aliases. */
  resolveAgentName?: (agent: string) => string;
  /** Host retry events tolerated before the first model switch. @default 3 */
  maxRetries?: number;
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
  private readonly input: PluginInput & { experimental_v2?: ExperimentalV2 };
  private readonly resolveAgentName: (agent: string) => string;
  private readonly isRegisteredAgent: (name: string) => boolean;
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
    Record<string, readonly ChainEntry[]>
  >();
  private readonly normalizedChains = new WeakMap<
    readonly ForegroundFallbackModel[],
    readonly ChainEntry[]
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

  private readonly sessionRetryEnabled = new Map<string, boolean>();
  private readonly sessionLaunchAgent = new Map<string, string>();
  private readonly policyTokens = new Map<string, object>();
  private nativeContinue?: Pick<V2Context, 'session' | 'storage'>;
  private readonly primaryAttempts = new Map<string, PrimaryAttempt>();
  private readonly pendingContinues = new Map<string, PendingContinue>();
  private readLaunch?: ReadLaunch;
  private continueOverrideEnabled?: (sessionID: string) => boolean;
  private retryEnabledFor(
    sessionID: string,
    launch: ReturnType<ReadLaunch>,
  ): boolean {
    return launch === undefined
      ? (this.sessionRetryEnabled.get(sessionID) ?? this.v2RetryEnabled)
      : !!launch && launch.enabled && launch.entries.length > launch.start + 1;
  }
  private loadPolicy?: PolicyLoader;
  private switchLaunch?: SwitchLaunch;
  useNativeContinuations(ctx: Pick<V2Context, 'session' | 'storage'>): void {
    this.nativeContinue = ctx;
  }

  private async continueBalance(sessionID: string) {
    const value = await this.nativeContinue?.storage.get(
      CONTINUE_KEY + sessionID,
    );
    if (value === undefined) return;
    if (
      !isRecord(value) ||
      (value.used !== 1 && value.used !== 2) ||
      typeof value.messageID !== 'string' ||
      !value.messageID ||
      typeof value.attempt !== 'number' ||
      !Number.isSafeInteger(value.attempt) ||
      value.attempt < 1
    )
      throw new Error('Invalid content-filter continuation record');
    return {
      used: value.used,
      messageID: value.messageID,
      attempt: value.attempt,
    };
  }

  private canContinue(sessionID: string, primary: PrimaryAttempt): boolean {
    const launch = this.readLaunch?.(sessionID);
    const liveAgent = this.sessionAgent.get(sessionID);
    return (
      this.isExecutingTurn(sessionID, primary.epoch) &&
      !primary.selectionChanged &&
      !this.inProgress.has(sessionID) &&
      this.isRegisteredAgent(this.resolveAgentName(primary.agent)) &&
      (liveAgent === undefined ||
        this.sameAgentOwner(liveAgent, primary.agent)) &&
      (launch === undefined
        ? this.retryEnabledFor(sessionID, launch)
        : launch
          ? launch.enabled && this.sameAgentOwner(launch.agent, primary.agent)
          : this.continueOverrideEnabled?.(sessionID) === true)
    );
  }

  private async readContinueSelection(
    sessionID: string,
    agent: string,
    retryHook = false,
  ): Promise<ChainEntry | null | undefined> {
    const native = this.nativeContinue;
    if (!native) return;
    const info = await native.session.get({ sessionID });
    if (
      !isRecord(info) ||
      info.id !== sessionID ||
      (info.agent != null &&
        !this.sameAgentOwner(normalizeAgentHint(info.agent), agent))
    )
      return;
    if (retryHook && info.outcome === 'succeeded' && isRecord(info.time)) {
      const { busy, idle } = info.time;
      // A summary can retry before the success event reaches the plugin.
      if (isHostTimestamp(busy) && isHostTimestamp(idle) && idle > busy) return;
    }
    return info.model == null ? null : readNativeModel(info.model, true);
  }

  private async verifyContinueSelection(
    sessionID: string,
    primary: PrimaryAttempt,
    retryHook = false,
  ) {
    const current = await this.readContinueSelection(
      sessionID,
      primary.agent,
      retryHook,
    );
    return (
      current !== undefined &&
      primary.selection !== undefined &&
      sameEntry(current ?? undefined, primary.selection ?? undefined)
    );
  }

  private async useContinueSlot(
    { sessionID, messages }: V2SessionContextEvent,
    primary: PrimaryAttempt,
    messageID: string,
    attempt: number,
  ) {
    const native = this.nativeContinue;
    if (!native) return;
    const live = () =>
      this.isCurrentTurn(sessionID, primary.epoch) &&
      this.primaryAttempts.get(sessionID) === primary &&
      this.canContinue(sessionID, primary);
    return serializeContinue(sessionID, async () => {
      if (!live()) return;
      const previous = await this.continueBalance(sessionID);
      if (
        previous?.used === 2 ||
        (previous?.messageID === messageID && previous.attempt === attempt) ||
        !live() ||
        !(await this.verifyContinueSelection(sessionID, primary)) ||
        !live()
      )
        return;
      const key = CONTINUE_KEY + sessionID;
      await native.storage.set(key, {
        used: (previous?.used ?? 0) + 1,
        messageID,
        attempt,
      });
      if (live()) {
        appendRetryContinuation(messages);
        return true;
      }
      if (previous) await native.storage.set(key, previous);
      else await native.storage.remove(key);
    });
  }

  async handleV2PrimaryContext(event: V2SessionContextEvent) {
    const native = this.nativeContinue;
    const { sessionID, agent } = event;
    const model = readNativeModel(event.model);
    if (!native || !sessionID || !agent || !model || this.disposed) return;
    const wake = stripContinuationWakes(event);
    const previous = this.primaryAttempts.get(sessionID);
    const primary: PrimaryAttempt = {
      agent,
      model,
      epoch: this.epochFor(sessionID),
    };
    this.primaryAttempts.set(sessionID, primary);
    const pending = this.pendingContinues.get(sessionID);
    this.pendingContinues.delete(sessionID);
    const current = () =>
      this.primaryAttempts.get(sessionID) === primary &&
      this.isExecutingTurn(sessionID, primary.epoch);
    try {
      const selection = await this.readContinueSelection(sessionID, agent);
      if (!current()) return;
      // The native resolver can route within the selected provider.
      if (
        !selection ||
        parseModelReference(selection.id)?.providerID === event.model.providerID
      )
        primary.selection = selection;
      if (previous?.epoch.turn !== primary.epoch.turn) return;
      let messageID = pending?.terminal;
      if (messageID) {
        if (wake !== messageID) return;
      } else {
        if (!previous.retryOffered) return;
        const assistant = latestAssistant(
          await native.session.context({ sessionID }),
        );
        if (
          typeof assistant?.id !== 'string' ||
          !this.sameAgentOwner(
            normalizeAgentHint(assistant.agent),
            previous.agent,
          ) ||
          !sameEntry(readNativeModel(assistant.model, true), previous.model) ||
          !isRecord(assistant.retry) ||
          typeof assistant.retry.attempt !== 'number' ||
          !current()
        )
          return;
        primary.attempt = assistant.retry.attempt;
        if (
          primary.attempt !== pending?.attempt ||
          nestedField(assistant.retry.error, 'type') !==
            'provider.content-filter' ||
          pending.previous === assistant.id
        )
          return;
        messageID = assistant.id;
      }
      if (
        pending?.primary !== previous ||
        !this.sameAgentOwner(previous.agent, agent) ||
        !sameEntry(previous.model, model) ||
        !sameEntry(
          previous.selection ?? undefined,
          primary.selection ?? undefined,
        )
      )
        return;
      return await this.useContinueSlot(
        event,
        primary,
        messageID,
        pending.attempt,
      );
    } catch (error) {
      log(
        '[foreground-fallback] could not confirm content-filter retry',
        stringifyError(error),
      );
    }
  }

  private primaryFor(
    sessionID: string,
    epoch: TurnEpoch,
    agent: string | undefined,
    model: ChainEntry | undefined,
  ) {
    const primary = this.primaryAttempts.get(sessionID);
    // A prompt intent fences pending switches, not the executing request.
    if (
      primary &&
      primary.epoch.turn === epoch.turn &&
      this.sameAgentOwner(primary.agent, agent) &&
      sameEntry(primary.model, model)
    )
      return primary;
  }

  private async preparePrimaryFailure(
    sessionID: string,
    epoch: TurnEpoch,
    primary: PrimaryAttempt,
    failure: Failure,
    attempt: number | undefined,
    terminal?: string,
  ): Promise<'retry' | 'leave' | undefined> {
    const native = this.nativeContinue;
    if (!native) return;
    const filtered = failure.type === 'provider.content-filter';
    const live = () =>
      this.isCurrentTurn(sessionID, epoch) &&
      !primary.selectionChanged &&
      this.primaryAttempts.get(sessionID) === primary;
    try {
      const [previous, history] = await Promise.all([
        filtered ? this.continueBalance(sessionID) : undefined,
        native.session.context({ sessionID }),
      ]);
      // Summaries share the retry hook, and selection events can lag storage.
      if (
        !live() ||
        compacting(history) ||
        !(await this.verifyContinueSelection(sessionID, primary, !terminal)) ||
        !live() ||
        this.pendingContinues.get(sessionID)?.primary === primary ||
        (terminal &&
          previous?.messageID === terminal &&
          previous.attempt === attempt)
      )
        return 'leave';
      const assistant =
        terminal || filtered
          ? history.findLast((row) => row.type === 'assistant')
          : undefined;
      if (
        terminal &&
        (this.v2Steps.has(sessionID) ||
          (assistant
            ? assistant.id !== terminal ||
              nestedField(assistant.error, 'type') !== failure.type ||
              (assistant.agent !== undefined &&
                !this.sameAgentOwner(
                  normalizeAgentHint(assistant.agent),
                  primary.agent,
                )) ||
              (assistant.model !== undefined &&
                !sameEntry(
                  readNativeModel(assistant.model, true),
                  primary.model,
                ))
            : filtered))
      )
        return 'leave';
      if (!terminal) primary.retryOffered = true;
      if (!filtered || previous?.used === 2) return;
      if (
        typeof attempt !== 'number' ||
        !Number.isSafeInteger(attempt) ||
        attempt < 1 ||
        !this.canContinue(sessionID, primary)
      )
        return 'leave';
      const pending = {
        primary,
        attempt,
        terminal,
        previous:
          typeof assistant?.id === 'string' &&
          nestedField(assistant.retry, 'attempt') === attempt
            ? assistant.id
            : undefined,
      };
      this.pendingContinues.set(sessionID, pending);
      if (terminal) {
        // Wake the host without committing any text before it resolves the route.
        await admitInternalSynthetic(
          native.session,
          {
            sessionID,
            text: '',
            metadata: { [CONTINUE_WAKE]: terminal },
            delivery: 'steer',
            resume: true,
          },
          () => {
            throw new Error('Invalid content-filter continuation admission');
          },
        );
        if (!live()) {
          if (this.pendingContinues.get(sessionID) === pending)
            this.pendingContinues.delete(sessionID);
          return 'leave';
        }
      }
      return 'retry';
    } catch (error) {
      if (
        terminal &&
        (!live() ||
          nestedField(error, '_tag') === 'Session.SyntheticConflictError') &&
        this.pendingContinues.get(sessionID)?.terminal === terminal
      )
        this.pendingContinues.delete(sessionID);
      log(
        '[foreground-fallback] could not confirm primary failure',
        stringifyError(error),
      );
      return 'leave';
    }
  }
  setPolicyLoader(
    load: PolicyLoader,
    readLaunch: ReadLaunch,
    switchLaunch?: SwitchLaunch,
    continueOverrideEnabled?: (sessionID: string) => boolean,
  ): void {
    this.loadPolicy = load;
    this.readLaunch = readLaunch;
    this.switchLaunch = switchLaunch;
    this.continueOverrideEnabled = continueOverrideEnabled;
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

  private lateAttempt(
    sessionID: string,
    selection: ChainEntry | undefined,
  ): boolean {
    return (
      !!selection &&
      this.sessionTried.get(sessionID)?.has(keyOf(selection)) === true &&
      !sameEntry(this.sessionModel.get(sessionID), selection)
    );
  }

  private failedProbe(
    sessionID: string,
    selection: ChainEntry | undefined,
    epoch: TurnEpoch,
    stepID?: string,
  ): FallbackDescent | undefined {
    const descent = this.descent.get(sessionID);
    const attempt = descent?.reprobeAttempt;
    if (
      descent &&
      attempt?.epoch.turn === epoch.turn &&
      (stepID === undefined ||
        attempt.stepID === undefined ||
        attempt.stepID === stepID) &&
      sameEntry(selection, descent.origin)
    )
      return descent;
  }

  private interventionMode(
    sessionID: string,
  ): 'ordinary' | 'explicit' | undefined {
    const launch = this.readLaunch?.(sessionID);
    if (!this.retryEnabledFor(sessionID, launch)) return;
    if (!launch) return 'ordinary';
    if (this.switchLaunch) return 'explicit';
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
  ): Record<string, readonly ChainEntry[]> {
    let pinned = this.sessionChains.get(sessionID);
    if (!pinned) {
      pinned = Object.fromEntries(
        Object.entries(this.chainSource).map(([agent, chain]) => [
          agent,
          this.normalizedChain(chain),
        ]),
      );
      this.sessionChains.set(sessionID, pinned);
    }
    return pinned;
  }
  private normalizedChain(
    chain?: readonly ForegroundFallbackModel[],
  ): readonly ChainEntry[] {
    if (!chain?.length) return [];
    let normalized = this.normalizedChains.get(chain);
    if (!normalized) {
      normalized = ordinaryChain(chain);
      this.normalizedChains.set(chain, normalized);
    }
    return normalized;
  }

  /** Pin the live generation once, or install a bound execution policy. */
  pinSessionChains(
    sessionID: string,
    chains?: Record<string, ReadonlyArray<ForegroundFallbackModel>>,
    enabled?: boolean,
    identity?: { parentID?: string; agent?: string; authoritative?: boolean },
    launch?: Launch | false,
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
    const previousLaunch = this.sessionLaunchAgent.get(sessionID);
    if (launch) this.sessionLaunchAgent.set(sessionID, launch.agent);
    else this.sessionLaunchAgent.delete(sessionID);
    const next = chains
      ? Object.fromEntries(
          Object.entries(chains)
            .filter(([name]) => this.isRegisteredAgent(name))
            .map(([name, entries]) => [name, this.normalizedChain(entries)]),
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
      const live = this.chainSource[name];
      const before = previous[name] ?? this.normalizedChain(live);
      const after = next[name] ?? this.normalizedChain(live);
      return (
        before === after ||
        (before.length === after.length &&
          before.every((entry, index) => sameEntry(entry, after[index])))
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
    this.primaryAttempts.clear();
    this.pendingContinues.clear();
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
    failure: Failure,
    probe?: FallbackDescent,
  ): Promise<string | undefined> {
    const key = `${sessionID}\0${step.assistantMessageID}`;
    const existing = this.childOutcomes.get(key);
    if (existing) return existing;
    const outcome = this.rememberOutcome(
      key,
      probe
        ? this.continueAfterProbeRollback(sessionID, step, probe)
        : this.handleV2Refusal(sessionID, step, failure),
    );
    const { message } = failure;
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
    const restartHold = !sameAdmission(admissions.running, message);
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
        hasInternalAdmissionMetadata(metadata) ||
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
      const current = sameAdmission(running, { messageID, ticket });
      if (!selected && current && running?.selectionObserved) return;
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
    selection: ChainEntry,
    failure: Failure,
  ): void {
    const { scope, wholeModel, variantUnavailable } = failure;
    if (scope !== 'request') return;
    const key = wholeModel ? JSON.stringify([selection.id]) : keyOf(selection);
    const rejected = this.requestRejected.get(sessionID) ?? new Map();
    rejected.set(key, rejected.get(key) || wholeModel || variantUnavailable);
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
      sameAdmission(admissions.lastIntent, { messageID, ticket }) ||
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
      isRegisteredAgent = () => true,
      maxRetries = 3,
      onSessionModelChanged,
      retryDelayMs = 500,
      v2RetryEnabled = false,
      reprobeAfterHours,
      timers,
    } = options;
    this.input = input;
    this.resolveAgentName = options.resolveAgentName ?? ((agent) => agent);
    this.isRegisteredAgent = isRegisteredAgent;
    this.maxRetries = maxRetries;
    this.retryDelayMs = retryDelayMs;
    this.v2RetryEnabled = v2RetryEnabled;
    this.reprobeIntervalMs =
      reprobeAfterHours === undefined
        ? undefined
        : reprobeAfterHours * 60 * 60 * 1000;
    this.chainSource = chains;
    this.onSessionModelChanged = onSessionModelChanged;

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
    this.cancelPolicyWork(id);
    this.resetRecoveryState(id);
    this.sessionLaunchAgent.delete(id);
    this.busy.delete(id);
    this.awaitingRun.delete(id);
    this.refusalRecoveries.delete(id);
    this.sessionModel.delete(id);
    this.sessionParent.delete(id);
    this.activeFallback.delete(id);
    this.downProviders.delete(id);
    this.sessionAgent.delete(id);
    this.requestRejected.delete(id);
    this.sessionChains.delete(id);
    this.sessionRetryEnabled.delete(id);
    this.authGrace.delete(id);
    this.v2Steps.delete(id);
    this.primaryAttempts.delete(id);
    this.pendingContinues.delete(id);
    // An in-flight switch releases inProgress in its own finally block.
    this.turnEpoch.delete(id);
    this.externalAdmissions.delete(id);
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
  ): ChainEntry | undefined {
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
          parseModelReference(descent.origin.id)?.providerID ?? '',
        ))
    )
      return;
    return descent.origin;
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
      this.retryEnabledFor(sessionID, undefined)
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
    this.projectSelection(sessionID, descent.origin);
    log('[foreground-fallback] v2 primary re-probe selected', {
      sessionID,
      model: descent.origin.id,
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
    origin: ChainEntry,
    preserveQuota = false,
  ): void {
    this.descent.delete(sessionID);
    this.activeFallback.delete(sessionID);
    this.resetRecoveryState(sessionID, preserveQuota);
    this.clearRestoreTimer(sessionID);
    this.projectSelection(sessionID, origin);
    log('[foreground-fallback] restored original model', {
      sessionID,
      model: origin.id,
    });
  }

  private projectSelection(
    sessionID: string,
    selection: ChainEntry,
    agentName = this.sessionAgent.get(sessionID),
  ): void {
    this.sessionModel.set(sessionID, selection);
    this.onSessionModelChanged?.(sessionID, selection.id, {
      agentName,
      variant: selection.variant,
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
      const provider = parseModelReference(descent.origin.id)?.providerID;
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
    const switchModel = this.input.experimental_v2?.switchModel;
    if (!switchModel) return;
    this.restoring.add(sessionID);
    let keepMarker = false;
    let reprobeSwitch: Promise<unknown> | undefined;
    let reconcileStaleReprobe = false;
    try {
      const live = await this.readV2Selection(sessionID, 'restore');
      if (
        !live ||
        this.descent.get(sessionID) !== descent ||
        (allowReprobe && !this.isCurrentTurn(sessionID, reprobeEpoch)) ||
        !this.restoreTarget(sessionID, midTurn, allowReprobe)
      )
        return;
      const { selection } = live;
      // A native agent switch may retain the fallback model. Check the
      // identity from this same read before restoring the old agent's model.
      const agent = this.v2AgentName(sessionID, live.agent);
      if (agent) this.acceptAgent(sessionID, agent);
      if (this.descent.get(sessionID) !== descent) return;
      if (sameEntry(selection, descent.origin)) {
        if (allowReprobe) {
          this.markReprobeAttempt(sessionID, descent, reprobeEpoch);
        } else {
          this.commitRestore(sessionID, descent.origin);
        }
        return;
      }
      if (!sameEntry(selection, descent.retained)) {
        this.descent.delete(sessionID);
        this.activeFallback.delete(sessionID);
        this.sessionModel.set(sessionID, selection);
        this.clearRestoreTimer(sessionID);
        return;
      }
      const ref = toNativeModel(target);
      if (!ref) return;
      if (
        !this.restoreTarget(sessionID, midTurn, allowReprobe) ||
        (allowReprobe && !this.isCurrentTurn(sessionID, reprobeEpoch))
      )
        return;
      if (midTurn && !allowReprobe) this.restoredFrom.set(sessionID, descent);
      reprobeSwitch = switchModel(sessionID, ref);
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
          this.commitRestore(sessionID, descent.origin, midTurn);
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
    from: ChainEntry | undefined,
    selection: ChainEntry,
    failure: Failure,
    agentName: string | undefined,
    operational: boolean,
  ): void {
    const fromProvider = from && parseModelReference(from.id)?.providerID;
    if (from && !operational) {
      const previous = this.descent.get(sessionID);
      // v2 records the fallback variant; a different one there is a manual pick.
      const sameFallback = sameEntry(previous?.retained, from);
      const reprobeFailure =
        previous?.reprobeAttempt !== undefined &&
        sameEntry(previous.origin, from);
      const extend = sameFallback || reprobeFailure ? previous : undefined;
      const reprobeEligible = failure.probeEligible;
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
        (failure.spent || failure.permanent) &&
        (!extend ||
          (fromProvider !== undefined &&
            fromProvider ===
              parseModelReference(extend.origin.id)?.providerID));
      this.descent.set(sessionID, {
        origin: extend?.origin ?? from,
        retained: selection,
        midTurnAt: originExhausted
          ? undefined
          : extend
            ? extend.midTurnAt
            : failure.scope === 'provider'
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
      (failure.scope === 'provider' ||
        (operational &&
          !failure.freeLimit &&
          failure.explicitAdvance &&
          failure.type !== 'provider.content-filter'))
    ) {
      downProviders.set(fromProvider, this.now());
    }
    const toProvider = parseModelReference(selection.id)?.providerID;
    if (toProvider) downProviders.delete(toProvider);
    this.downProviders.set(sessionID, downProviders);
    this.activeFallback.set(sessionID, selection);
    this.projectSelection(sessionID, selection, agentName);
    log('[foreground-fallback] active fallback committed', {
      sessionID,
      model: selection.id,
      downProviders: [...downProviders.keys()].sort(),
    });
  }

  /**
   * Process an OpenCode plugin event.
   * Call this from the plugin's `event` hook for every event received.
   */
  async handleEvent(
    rawEvent: unknown,
  ): Promise<(V2Admission & { sessionID: string }) | undefined> {
    if (!isRecord(rawEvent) || typeof rawEvent.type !== 'string') return;
    const { type } = rawEvent;
    const props = resolveV2EventPayload(rawEvent);
    if (isV2InboxEvent(type)) return this.observeV2Inbox(type, props);
    if (type === 'session.deleted') {
      const id = nestedField(props.info, 'id') ?? props.sessionID ?? props.id;
      if (typeof id === 'string' && id) {
        log('[foreground-fallback] session.deleted observed', {
          sessionID: id,
        });
        this.forgetSession(id);
        const native = this.nativeContinue;
        if (native)
          await serializeContinue(id, () =>
            native.storage.remove(CONTINUE_KEY + id),
          ).catch((error) =>
            log(
              '[foreground-fallback] continuation removal failed',
              stringifyError(error),
            ),
          );
      }
      return;
    }
    if (
      !this.v2RetryEnabled &&
      this.sessionRetryEnabled.size === 0 &&
      !this.loadPolicy
    )
      return;
    switch (type) {
      case 'session.execution.started':
        if (typeof props.sessionID === 'string')
          this.v2Steps.delete(props.sessionID);
        break;

      case 'session.model.selected':
        if (typeof props.sessionID === 'string') {
          const primary = this.primaryAttempts.get(props.sessionID);
          if (
            primary &&
            !sameEntry(
              primary.selection ?? undefined,
              readNativeModel(props.model, true),
            )
          ) {
            primary.selectionChanged = true;
            this.pendingContinues.delete(props.sessionID);
          }
        }
        break;

      case 'session.execution.failed':
        await this.handleV2ExecutionFailed(props, rawEvent);
        break;

      case 'session.execution.interrupted':
        await this.handleV2ExecutionInterrupted(props);
        break;

      case 'session.step.started':
        this.handleV2StepStarted(props);
        break;

      case 'session.step.failed':
        this.handleV2StepFailed(props);
        break;

      case 'session.step.ended':
        await this.handleV2StepEnded(type, props);
        break;

      case 'session.execution.succeeded': {
        const { sessionID } = props;
        if (typeof sessionID !== 'string') break;
        const primary = this.primaryAttempts.get(sessionID);
        const turn = this.turnEpoch.get(sessionID)?.turn;
        if (
          (rawEvent.created !== undefined &&
            !(await this.confirmV2Success(sessionID, rawEvent.created))) ||
          this.disposed ||
          this.turnEpoch.get(sessionID)?.turn !== turn ||
          this.primaryAttempts.get(sessionID) !== primary
        )
          break;
        this.primaryAttempts.delete(sessionID);
        this.pendingContinues.delete(sessionID);
        await this.handleV2StepEnded(type, props);
        break;
      }

      case 'session.status':
        this.handleSessionStatus(props);
        break;

      case 'session.idle':
        if (typeof props.sessionID === 'string') {
          this.busy.delete(props.sessionID);
          await this.restoreV2(props.sessionID);
        }
        break;

      case 'session.created': {
        const id = nestedField(props.info, 'id') ?? props.sessionID;
        const parent = nestedField(props.info, 'parentID') ?? props.parentID;
        if (
          typeof id === 'string' &&
          id &&
          (parent || !this.sessionParent.has(id))
        )
          this.sessionParent.set(
            id,
            typeof parent === 'string' ? parent : undefined,
          );
        break;
      }
    }
  }

  private observeV2Inbox(
    type: string,
    props: Record<string, unknown>,
  ): (V2Admission & { sessionID: string }) | undefined {
    if (
      this.disposed ||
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
        hasInternalAdmissionMetadata(metadata) ||
        isInternalAdmission(sessionID, messageID)
      )
        return;
      const admissions = this.admissionsFor(sessionID);
      const ticket = this.promptTicket(sessionID, messageID, metadata);
      if (ticket !== undefined && admissions.awaitingEnqueue.delete(ticket))
        return;
      if (!sameAdmission(admissions.running, { messageID, ticket }))
        admissions.pending.set(messageID, ticket);
      return;
    }
    const admissions = this.externalAdmissions.get(sessionID);
    const ticket = admissions?.pending.get(messageID);
    if (type === 'session.inbox.cancelled') {
      if (
        admissions &&
        sameAdmission(admissions.lastIntent, { messageID, ticket })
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
    props: Record<string, unknown>,
    rawEvent: { id?: unknown; created?: unknown },
  ): Promise<void> {
    if (typeof props.sessionID !== 'string' || !isRecord(props.error)) return;
    const { sessionID, error } = props;
    const failure = classifyFailure(error);
    const step = this.v2Steps.get(sessionID);
    this.pendingContinues.delete(sessionID);
    if (
      step?.refusal &&
      failure.type === 'provider.content-filter' &&
      (props.assistantMessageID === undefined ||
        props.assistantMessageID === step.assistantMessageID)
    ) {
      this.v2Steps.delete(sessionID);
      void this.refusalOutcome(sessionID, step, failure);
      return;
    }
    const primary =
      step && this.primaryFor(sessionID, step.epoch, step.agent, step.model);
    const mode = this.interventionMode(sessionID);
    if (
      mode &&
      step &&
      failure.type !== undefined &&
      step.failureType === failure.type &&
      primary &&
      !primary.retryOffered &&
      !primary.selectionChanged &&
      this.isExecutingTurn(sessionID, step.epoch) &&
      failure.scope &&
      (mode !== 'explicit' || failure.explicitAdvance)
    ) {
      // The failed step identifies the request when no retry decision ran.
      this.v2Steps.delete(sessionID);
      await this.refusalOutcome(sessionID, step, failure);
      return;
    }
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
    const { id: model, variant } = failure.noRoute ?? {};
    if (
      probe &&
      ((model !== undefined && model !== probe.origin.id) ||
        (variant !== undefined &&
          variant !== (probe.origin.variant ?? 'default')))
    )
      return;
    if (
      failure.type === 'provider.no-route' &&
      typeof rawEvent.created === 'number'
    ) {
      const outcome = await this.handleV2NoRoute(
        sessionID,
        failure,
        rawEvent.id,
        rawEvent.created,
        probe,
      );
      if (outcome === 'obsolete') return;
    }
    if (probe && attempt && this.isCurrentReprobe(sessionID, probe, epoch)) {
      this.recordRequestRejection(sessionID, probe.origin, failure);
      await this.rollbackV2Reprobe(sessionID, probe, !failure.probeEligible);
    }
  }

  private async handleV2ExecutionInterrupted(
    props: Record<string, unknown>,
  ): Promise<void> {
    if (typeof props.sessionID !== 'string') return;
    const sessionID = props.sessionID;
    const descent = this.descent.get(sessionID);
    const attempt = descent?.reprobeAttempt;
    const step = this.v2Steps.get(sessionID);
    this.v2Steps.delete(sessionID);
    this.advanceTurn(sessionID, false);
    this.primaryAttempts.delete(sessionID);
    this.pendingContinues.delete(sessionID);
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
    const fallback = toNativeModel(descent.retained);
    const switchModel = this.input.experimental_v2?.switchModel;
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
        if (!live?.agent) {
          this.keepReprobeRollbackPending(sessionID, descent, shouldBlock);
          return;
        }
        const expectedAgent = this.sessionAgent.get(sessionID);
        if (
          (expectedAgent !== undefined &&
            !this.sameAgentOwner(expectedAgent, live.agent)) ||
          !sameEntry(this.activeFallback.get(sessionID), descent.retained)
        ) {
          this.dropStaleReprobe(sessionID, descent, live.selection, live.agent);
          return;
        }
        this.acceptAgent(sessionID, live.agent);
        if (sameEntry(live.selection, descent.retained)) {
          return this.finishV2ReprobeRollback(
            sessionID,
            descent,
            attempt,
            epoch,
            shouldBlock,
          );
        } else if (sameEntry(live.selection, descent.origin)) {
          return 'switch';
        } else {
          this.dropStaleReprobe(sessionID, descent, live.selection, live.agent);
        }
      };

      const initial = reconcile(await this.readV2Selection(sessionID));
      if (initial !== 'switch') return initial;
      let rollbackSwitch: Promise<unknown> | undefined;
      try {
        rollbackSwitch = switchModel(sessionID, fallback);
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
    kind: 'restore' | 'probe rollback' = 'probe rollback',
  ): Promise<{ selection: ChainEntry; agent?: string } | undefined> {
    const session = getClient(this.input).session;
    const result = await withTimeout(
      session.get({ path: { id: sessionID } }),
      HOST_CALL_TIMEOUT_MS,
      `foreground ${kind} session lookup timed out`,
      this.timerSeam,
    );
    const data: unknown = result.data;
    if (result.error || !isRecord(data)) return;
    const selection = readNativeModel(data.model, kind === 'restore');
    const agent = normalizeAgentHint(data.agent);
    if (selection && (agent || kind === 'restore')) return { selection, agent };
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
    this.activeFallback.set(sessionID, descent.retained);
    this.projectSelection(sessionID, descent.retained);
    return retained;
  }

  private dropStaleReprobe(
    sessionID: string,
    descent: FallbackDescent,
    selection: ChainEntry,
    agent: string,
  ): void {
    if (this.descent.get(sessionID) !== descent) return;
    this.descent.delete(sessionID);
    this.restoredFrom.delete(sessionID);
    this.activeFallback.delete(sessionID);
    this.downProviders.delete(sessionID);
    this.clearRestoreTimer(sessionID);
    this.acceptAgent(sessionID, agent);
    this.projectSelection(sessionID, selection, agent);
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
      !sameEntry(descent.origin, originalDescent.origin) ||
      !sameEntry(descent.retained, originalDescent.retained) ||
      !this.canRestore(sessionID) ||
      !sameEntry(this.activeFallback.get(sessionID), descent.retained)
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
      !sameEntry(this.sessionModel.get(sessionID), descent.retained)
    )
      return;
    const live = await this.readV2Selection(sessionID);
    if (
      !live?.agent ||
      this.descent.get(sessionID) !== descent ||
      !this.isCurrentTurn(sessionID, epoch)
    )
      return;
    const expectedAgent = this.sessionAgent.get(sessionID);
    if (
      (expectedAgent !== undefined &&
        !this.sameAgentOwner(expectedAgent, live.agent)) ||
      !sameEntry(live.selection, descent.origin)
    ) {
      this.dropStaleReprobe(sessionID, descent, live.selection, live.agent);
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

  private handleV2StepStarted(props: Record<string, unknown>): void {
    const model = readNativeModel(props.model);
    if (
      typeof props.sessionID === 'string' &&
      typeof props.assistantMessageID === 'string' &&
      typeof props.agent === 'string' &&
      model
    ) {
      this.v2Steps.set(props.sessionID, {
        assistantMessageID: props.assistantMessageID,
        agent: props.agent,
        epoch: this.epochFor(props.sessionID),
        model,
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
        sameEntry(model, descent.origin)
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

  private handleV2StepFailed(props: Record<string, unknown>): void {
    if (
      typeof props.sessionID === 'string' &&
      typeof props.assistantMessageID === 'string'
    ) {
      const step = this.v2Steps.get(props.sessionID);
      if (step?.assistantMessageID !== props.assistantMessageID) return;
      const type = nestedField(props.error, 'type');
      if (typeof type === 'string') step.failureType = type;
      // Stop or a native retry can still win after the step is published.
      if (isContentFilterStep(props))
        step.refusal = { rawFinish: props.rawFinish };
    }
  }

  private async handleV2StepEnded(
    type: string,
    props: Record<string, unknown>,
  ): Promise<void> {
    if (
      typeof props.sessionID === 'string' &&
      (type === 'session.execution.succeeded' ||
        props.finish === 'stop' ||
        props.finish === 'tool-calls' ||
        props.finish === 'length')
    ) {
      const step = this.v2Steps.get(props.sessionID);
      if (type === 'session.execution.succeeded' && step?.refusal)
        this.v2Steps.delete(props.sessionID);
      const restored = this.restoredFrom.get(props.sessionID);
      if (
        type === 'session.step.ended' &&
        step !== undefined &&
        restored !== undefined &&
        step.assistantMessageID === props.assistantMessageID &&
        sameEntry(step.model, restored.origin)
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
        sameEntry(step.model, reprobeDescent.origin);
      const reprobeStepSucceeded =
        reprobeStepStarted &&
        type === 'session.step.ended' &&
        props.assistantMessageID === reprobeAttempt.stepID;
      if (reprobeStepSucceeded && reprobeDescent)
        this.commitRestore(props.sessionID, reprobeDescent.origin);
      if (
        type === 'session.execution.succeeded' &&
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
      if (type === 'session.step.ended' && props.finish === 'tool-calls') {
        const epoch = this.epochFor(props.sessionID);
        await this.prepareV2InternalContinuation(props.sessionID);
        if (this.isCurrentTurn(props.sessionID, epoch))
          await this.restoreV2(props.sessionID, true);
      }
    }
  }

  private async confirmV2Success(
    sessionID: string,
    created: unknown,
  ): Promise<boolean> {
    if (!this.nativeContinue) return true;
    if (!isHostTimestamp(created)) return false;
    try {
      const info = await withTimeout(
        this.nativeContinue.session.get({ sessionID }),
        HOST_CALL_TIMEOUT_MS,
        'foreground execution lookup timed out',
        this.timerSeam,
      );
      const busy = nestedField(nestedField(info, 'time'), 'busy');
      // shortcut: a same-millisecond success is ambiguous until the host exposes an execution ID.
      return (
        nestedField(info, 'id') === sessionID &&
        isHostTimestamp(busy) &&
        created > busy
      );
    } catch (error) {
      log('[foreground-fallback] could not confirm execution success', {
        sessionID,
        error: stringifyError(error),
      });
      return false;
    }
  }

  private handleSessionStatus(props: Record<string, unknown>): void {
    const sessionID = props.sessionID ?? nestedField(props.info, 'id');
    if (typeof sessionID !== 'string' || !sessionID) return;
    const status = nestedField(props.status, 'type');
    if (status === 'busy' || status === 'retry') {
      this.busy.add(sessionID);
      this.awaitingRun.delete(sessionID);
    } else if (status === 'idle') {
      this.busy.delete(sessionID);
      if (!this.inProgress.has(sessionID) && !this.awaitingRun.has(sessionID))
        this.refusalRecoveries.delete(sessionID);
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
      attempt?: number;
      decision?: { retry: boolean; delay?: number };
    },
    switchModel: V2RetrySwitchModel,
  ): Promise<void> {
    if (this.disposed) return;
    const { sessionID } = event;
    const failure = classifyFailure(event.error);
    const effective = fromNativeModel(event.model);
    const epoch = this.epochFor(sessionID);
    const hint = normalizeAgentHint(event.agent);
    const primary = this.primaryFor(sessionID, epoch, hint, effective);
    if (this.nativeContinue && !primary) return;
    // A concurrent summary has its own counter, not the next primary retry.
    if (primary?.attempt !== undefined && event.attempt !== primary.attempt + 1)
      return;
    let failover = false;
    try {
      if (hint) this.acceptAgent(sessionID, hint);
      const policy = this.hydratePolicy(sessionID);
      if (policy && (!(await policy) || !this.isCurrentTurn(sessionID, epoch)))
        return;
      if (primary) {
        const continuation = await this.preparePrimaryFailure(
          sessionID,
          epoch,
          primary,
          failure,
          event.attempt,
        );
        if (!this.isCurrentTurn(sessionID, epoch)) return;
        if (continuation === 'retry')
          event.decision = { retry: true, delay: 0 };
        if (continuation) return;
      }
      const mode = this.interventionMode(sessionID);
      if (!mode || this.inProgress.has(sessionID)) return;
      const selection = primary?.selection ?? effective;
      const { id: from, variant } = selection;
      const operational = mode === 'explicit';
      const restored = this.restoredFrom.get(sessionID);
      this.restoredFrom.delete(sessionID);
      const probe = operational
        ? undefined
        : this.failedProbe(sessionID, selection, epoch);
      const skipHostBudget = operational
        ? failure.type === 'provider.content-filter' || failure.freeLimit
        : failure.scope === 'request';
      failover = operational
        ? failure.explicitAdvance
        : failure.scope !== undefined;
      if (!failover) return;
      if (
        operational &&
        !this.resolveChain(
          this.v2AgentName(sessionID, hint),
          selection,
          sessionID,
        ).length
      )
        return;
      if (probe) this.recordRequestRejection(sessionID, selection, failure);
      // After a timed-out switch the descent is still live, so the normal
      // path stays safe; only a pending or confirmed restore needs this.
      if (
        !operational &&
        restored &&
        sameEntry(restored.retained, selection) &&
        (this.restoring.has(sessionID) ||
          this.descent.get(sessionID) !== restored)
      ) {
        this.recordRequestRejection(sessionID, selection, failure);
        this.markQuotaExhausted(sessionID, from, failure);
        event.decision = { retry: true, delay: this.retryDelayMs };
        return;
      }
      if (!operational && this.lateAttempt(sessionID, selection)) return;
      this.sessionModel.set(sessionID, selection);
      // Spent allowance on every chain provider: leave the host decision.
      // The host names the model whose attempt failed, so attribution is
      // direct: no echo heuristic on this path (an old model's late retry
      // was already dropped by the tried-model check above).
      if (!probe && this.surfacesSpentQuota(sessionID, failure, from, variant))
        return;
      const auth401 = !operational && failure.auth401;
      if (auth401 && !probe && this.authGrace.get(sessionID) !== epoch.turn) {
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
          !probe &&
          !failure.permanent &&
          !failure.spent &&
          !skipHostBudget &&
          this.absorbHostRetry(
            sessionID,
            providerRetryDelay(event.error, event.decision.delay),
          )
        )
          return;
      }
      this.inProgress.add(sessionID);
      try {
        const nextModel = await this.switchV2InPlace(
          sessionID,
          selection,
          failure,
          switchModel,
          () => this.isCurrentTurn(sessionID, epoch),
          probe?.retained,
          operational,
        );
        if (nextModel && this.isCurrentTurn(sessionID, epoch))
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
        from: effective.id,
        failover,
        steering: this.retryEnabledFor(sessionID, this.readLaunch?.(sessionID)),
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
    from: ChainEntry | undefined,
    failure: Failure,
    switchModel: V2RetrySwitchModel | undefined,
    selectionLive: () => boolean,
    forcedFallback?: ChainEntry,
    operational = false,
  ): Promise<string | undefined> {
    const policyLive = this.policyFence(sessionID);
    const live = () => {
      const launch = this.readLaunch?.(sessionID);
      return (
        policyLive() &&
        (operational
          ? !!launch && launch.enabled
          : this.retryEnabledFor(sessionID, launch)) &&
        selectionLive()
      );
    };
    const launchSwitcher = operational ? this.switchLaunch : undefined;
    const launchFrom = launchSwitcher && from && toNativeModel(from);
    if (operational && (!launchSwitcher || !launchFrom)) return;
    if (!operational && !switchModel) return;
    let picked: ChainEntry | undefined;
    let switchRequest: Promise<unknown> | undefined;
    let confirmed = false;
    const agent = this.sessionAgent.get(sessionID);
    const agentName = forcedFallback ? (agent ?? 'orchestrator') : agent;
    const operation = operational ? new AbortController() : undefined;
    try {
      picked =
        forcedFallback ??
        this.selectFallbackModel(sessionID, failure, operational);
      const model = picked && toNativeModel(picked);
      if (!picked || !model) return;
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
        picked,
        failure,
        agentName,
        operational,
      );
      if (!failure.inline) this.showFallbackToast(agentName, picked.id);
      log('[foreground-fallback] v2 switched model in place', {
        sessionID,
        from: from?.id,
        to: picked.id,
      });
      return picked.id;
    } catch (err) {
      operation?.abort(err);
      if (confirmed) {
        log('[foreground-fallback] v2 switch bookkeeping failed', {
          sessionID,
          error: stringifyError(err),
        });
        return picked?.id;
      }
      // Unconfirmed switch: keep the target selectable on the current turn
      // (a timed-out switch may still land; the next event's model is the
      // host truth). A stale turn's timeout must not delete picked from a
      // fresh descent's tried set.
      if (picked && live()) {
        this.sessionTried.get(sessionID)?.delete(keyOf(picked));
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
                (!sameEntry(observedModel, from) &&
                  !sameEntry(observedModel, target))
              )
                return;
              this.commitSwitch(
                sessionID,
                from,
                target,
                failure,
                agentName,
                false,
              );
              log('[foreground-fallback] v2 reconciled a late model switch', {
                sessionID,
                from: from?.id,
                to: target.id,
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
    reason: Failure,
    executionID: unknown,
    failedAt: number,
    probe?: FallbackDescent,
  ): Promise<'obsolete' | undefined> {
    if (
      this.disposed ||
      typeof reason.message !== 'string' ||
      !Number.isFinite(failedAt)
    )
      return;
    if (failedAt < this.startedAt) return 'obsolete';
    const epoch = this.epochFor(sessionID);
    try {
      const policy = this.hydratePolicy(sessionID);
      if (policy && (!(await policy) || !this.isCurrentTurn(sessionID, epoch)))
        return;
      const launch = this.readLaunch?.(sessionID);
      if (!this.retryEnabledFor(sessionID, launch)) return;
      const policyLive = this.policyFence(sessionID);
      const failedVariant = reason.noRoute?.variant;
      const attributed = reason.noRoute?.explicit
        ? reason.noRoute.id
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
      const current = readNativeModel(data.model, !launch);
      if (
        launch &&
        (!this.readLaunch?.(sessionID) ||
          data.agent !== launch.agent ||
          !current ||
          current.id !== attributed ||
          (failedVariant !== undefined &&
            failedVariant !== (current.variant ?? 'default')) ||
          !this.resolveChain(launch.agent, current, sessionID).length)
      )
        return;
      if (typeof data.parentID === 'string' && data.parentID) {
        this.sessionParent.set(sessionID, data.parentID);
      }
      let anchor: string;
      if (launch) {
        if (typeof executionID !== 'string' || !executionID) return;
        anchor = executionID;
      } else {
        const history = await withTimeout(
          session.messages({ path: { id: sessionID } }),
          HOST_CALL_TIMEOUT_MS,
          'foreground no-route context lookup timed out',
        );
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
        const info = input?.info;
        if (!info || typeof info.time?.created !== 'number') return;
        if (info.time.created > failedAt) return 'obsolete';
        if (typeof info.id !== 'string') return;
        anchor = noRouteOutcomeID(info.id, reason.message);
      }
      if (!this.isCurrentTurn(sessionID, epoch) || !policyLive()) return;
      let agent = this.v2AgentName(sessionID, data.agent);
      if (
        !agent &&
        data.id === sessionID &&
        data.parentID == null &&
        data.agent == null
      ) {
        const owner = normalizeAgentHint(
          await this.input.experimental_v2?.resolveDefaultAgent?.(),
        );
        if (!this.isCurrentTurn(sessionID, epoch) || !policyLive()) return;
        agent = this.sessionAgent.get(sessionID);
        if (!agent && owner && this.hasFallbackChain(sessionID, owner))
          agent = owner;
      }
      if (!agent) return;
      const failedModel = reason.noRoute?.id;
      if (probe) {
        if (
          !this.isCurrentReprobe(sessionID, probe, epoch) ||
          failedModel !== probe.origin.id ||
          (failedVariant === undefined && probe.origin.id === probe.retained.id)
        )
          return;
        this.recordRequestRejection(sessionID, probe.origin, reason);
      }
      const failure =
        failedModel ?? current?.id ?? this.sessionModel.get(sessionID)?.id;
      const model =
        failure && parseModelReference(failure)
          ? {
              id: failure,
              variant:
                failedVariant ??
                (current?.id === failure ? current.variant : undefined),
            }
          : undefined;
      await this.refusalOutcome(
        sessionID,
        {
          assistantMessageID: anchor,
          agent,
          model,
          epoch,
        },
        reason,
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
          'provider.no-route',
          step.epoch,
        )
      )
        return retained.retained.id;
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
    failure: Failure,
  ): Promise<string | undefined> {
    if (!this.isExecutingTurn(sessionID, step.epoch)) return;
    const epoch = this.epochFor(sessionID);
    const primary = this.primaryFor(sessionID, epoch, step.agent, step.model);
    const policy = this.hydratePolicy(sessionID);
    if ((policy && !(await policy)) || !this.isCurrentTurn(sessionID, epoch))
      return;
    if (
      this.nativeContinue &&
      !primary &&
      failure.type === 'provider.content-filter'
    )
      return;
    // No-route is anchored to the execution before a primary request exists.
    if (primary && failure.type !== 'provider.no-route') {
      const continuation = await this.preparePrimaryFailure(
        sessionID,
        epoch,
        primary,
        failure,
        (primary.attempt ?? 0) + 1,
        step.assistantMessageID,
      );
      if (!this.isCurrentTurn(sessionID, epoch) || continuation === 'leave')
        return;
      if (continuation === 'retry') return primary.model.id;
    }
    const mode = this.interventionMode(sessionID);
    if (!mode) return;
    const operational = mode === 'explicit';
    const agent = this.v2AgentName(sessionID, step.agent);
    const restored = operational
      ? undefined
      : this.sameAgentOwner(agent, this.sessionAgent.get(sessionID))
        ? this.restoredFrom.get(sessionID)
        : undefined;
    this.restoredFrom.delete(sessionID);
    const switchModel = this.input.experimental_v2?.switchModel;
    if (
      this.disposed ||
      this.inProgress.has(sessionID) ||
      !failure.scope ||
      (!operational && !switchModel)
    )
      return;
    const selection = primary?.selection ?? step.model;
    const from = selection?.id;
    const probe = operational
      ? undefined
      : this.failedProbe(sessionID, selection, epoch, step.assistantMessageID);
    if (!operational && this.lateAttempt(sessionID, selection)) return;
    const current = operational ? selection : this.sessionModel.get(sessionID);
    if (!this.resolveChain(agent, current, sessionID).length) return;
    const policyLive = this.policyFence(sessionID);
    this.inProgress.add(sessionID);
    log('[foreground-fallback] v2 refusal observed', {
      sessionID,
      agent: step.agent,
      from,
      rawFinish: step.refusal?.rawFinish,
    });
    try {
      const session = getClient(this.input).session;
      const result = await withTimeout(
        session.get({ path: { id: sessionID } }),
        HOST_CALL_TIMEOUT_MS,
        'foreground refusal session lookup timed out',
      );
      const data: unknown = result.data;
      const launch = this.readLaunch?.(sessionID);
      if (
        !this.isCurrentTurn(sessionID, epoch) ||
        !policyLive() ||
        !this.retryEnabledFor(sessionID, launch) ||
        !isRecord(data)
      )
        return;
      const current = data.model;
      const observed = readNativeModel(current, !operational);
      const restoredStep =
        !operational &&
        restored &&
        sameEntry(selection, restored.retained) &&
        sameEntry(observed, restored.origin);
      if (operational) {
        if (!selection || !sameEntry(observed, selection)) return;
      }
      if (
        (typeof data.agent === 'string' && data.agent !== step.agent) ||
        (!operational &&
          !restoredStep &&
          current !== undefined &&
          step.model !== undefined &&
          !sameEntry(observed, selection))
      )
        return;
      if (operational && !launch) return;
      if (agent) this.acceptAgent(sessionID, agent);
      const continuationPolicyLive = this.policyFence(sessionID);
      if (typeof data.parentID === 'string' && data.parentID) {
        this.sessionParent.set(sessionID, data.parentID);
      }
      if (selection && !restoredStep)
        this.sessionModel.set(sessionID, selection);
      if ((restoredStep || probe) && selection)
        this.recordRequestRejection(sessionID, selection, failure);
      const nextModel = restoredStep
        ? restored.origin.id
        : await this.switchV2InPlace(
            sessionID,
            selection,
            failure,
            switchModel,
            // An issued native switch remains durable across turns.
            () =>
              !this.disposed &&
              this.turnEpoch.get(sessionID)?.lifetime === epoch.lifetime,
            probe?.retained,
            operational,
          );
      if (
        !nextModel ||
        !this.isCurrentTurn(sessionID, epoch) ||
        !continuationPolicyLive()
      )
        return;
      if (
        await this.sendV2Continuation(
          sessionID,
          step.agent,
          failure.type,
          epoch,
        )
      ) {
        if (!this.isCurrentTurn(sessionID, epoch)) return;
        return nextModel;
      }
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
    failureType: unknown,
    epoch: TurnEpoch,
  ): Promise<boolean> {
    if (!this.isCurrentTurn(sessionID, epoch)) return false;
    const text =
      failureType === 'provider.no-route'
        ? NO_ROUTE_CONTINUATION
        : failureType === 'provider.content-filter'
          ? REFUSAL_CONTINUATION
          : FAILED_REQUEST_CONTINUATION;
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
    failure: Failure,
  ): ReadonlySet<string> | undefined {
    const provider = model ? parseModelReference(model)?.providerID : undefined;
    if (provider && failure.spent) {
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
    failure: Failure,
    failingModel: string,
    variant?: string,
  ): boolean {
    if (!failure.spent) return false;
    const entries = this.resolveChain(
      this.sessionAgent.get(sessionID),
      { id: failingModel, variant },
      sessionID,
    );
    const exhausted = this.markQuotaExhausted(sessionID, failingModel, failure);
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
    const chain =
      agentName === undefined
        ? undefined
        : (this.pinnedChains(sessionID)[agentName] ??
          (this.chainSource[agentName] &&
            this.normalizedChain(this.chainSource[agentName])));
    if (chain) {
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
    this.resetRecoveryState(sessionID);
  }

  private selectFallbackModel(
    sessionID: string,
    failure: Failure,
    operational: boolean,
  ) {
    const observed = this.sessionModel.get(sessionID);
    const agentName = this.sessionAgent.get(sessionID);
    const entries = this.resolveChain(agentName, observed, sessionID);
    // Callers pre-check via hasFallbackChain; keep as defensive guard only.
    if (!entries.length) return;
    // When the agent is known but no model was captured, infer the current
    // model as the chain's first entry. Without this, the
    // fallback would incorrectly re-select the primary model as the
    // "next" fallback target.
    const current = observed ?? (agentName ? entries[0] : undefined);
    const currentModel = current?.id;

    // A fresh turn or continuation returning to the observed configured head
    // re-arms a previous descent. An inferred head or our committed fallback
    // does not: landing on the head mid-descent must retain tried models.
    // A single-entry chain never has tried.size > 1.
    this.rearmIfFreshDescent(sessionID);
    const tried = this.sessionTried.get(sessionID) ?? new Set<string>();
    this.sessionTried.set(sessionID, tried);

    // Once the sticky retry has failed, leave subsequent errors to the host.
    const exhaustion = this.chainExhaustion.get(sessionID) ?? 0;
    if (exhaustion === 2) return;
    if (current) tried.add(keyOf(current));
    if (!operational && observed)
      this.recordRequestRejection(sessionID, observed, failure);
    const rejected = operational
      ? undefined
      : this.requestRejected.get(sessionID);
    // Re-mark after a re-arm above: the failing provider stays excluded.
    const quotaExhausted = this.markQuotaExhausted(
      sessionID,
      currentModel,
      failure,
    );
    const hasAllowance = (model: string) =>
      !quotaExhausted?.has(parseModelReference(model)?.providerID ?? '');

    const downProviders = this.getDownProviders(sessionID);
    const parentID = this.sessionParent.get(sessionID);
    const parentDownProviders = parentID
      ? this.getDownProviders(parentID)
      : undefined;
    const reprobeDescent = this.descent.get(sessionID);
    const origin = reprobeDescent?.origin;
    const blockedProbeOrigin =
      reprobeDescent &&
      (reprobeDescent.reprobeBlocked ||
        (reprobeDescent.reprobeAt !== undefined &&
          this.now() < reprobeDescent.reprobeAt))
        ? origin
        : undefined;
    const skipFailedModel =
      !operational && failure.scope === 'provider' && failure.permanent;
    const rejectedModel =
      operational && failure.wholeModel ? currentModel : undefined;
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
          return;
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
        return;
      }
    }
    tried.add(keyOf(next));
    return next;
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
  ): void {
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
        ? launch.entries.filter(
            (entry, index) =>
              index > launch.start &&
              ProviderModelIdSchema.safeParse(entry.id).success,
          )
        : [];
    }
    // Resolve against the session's pinned generation (lazily pinned on
    // first use), so an in-flight descent never observes a chain swap
    // mid-sequence while its tried-set and exhaustion stage stay valid.
    const generation = this.pinnedChains(sessionID);
    if (agentName) {
      let entries = generation[agentName];
      if (entries === undefined) {
        // No entry in the pinned generation: the session snapshot predates
        // the chain config (scalar-era bundle, #1927) — fall back to the
        // live chain table for the SAME agent. An explicitly disabled chain
        // keeps its empty entry and stays disabled, and this never bleeds
        // into another agent's chain.
        const live = this.chainSource[agentName];
        if (live?.length) {
          // Adopt into the existing pin so refreshes cannot change the
          // chain while this session retains its retry and exhaustion state.
          entries = [...this.normalizedChain(live)];
          generation[agentName] = entries;
          this.adoptedChains.add(entries);
        }
      }
      if (entries) {
        // Dynamic head: when the session runs a model outside the
        // configured chain (session-inherited or /model-picked), that model
        // leads the descent and the configured entries back it. The head is
        // never re-picked — selectFallbackModel marks the current model
        // tried before scanning, so the scan starts at the configured head.
        // Empty chains (disableChain) must stay empty: prepending onto []
        // would resurrect fallback for an agent whose chain was disabled.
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
        return sameEntry(entries[index], current)
          ? entries
          : entries.map((entry, i) => (i === index ? current : entry));
      }
      // Any known agent without a configured chain: no fallback.
      // Don't bleed into other agents' chains via model-matching —
      // that switches the session to the wrong agent (e.g. Build
      // inherits Orchestrator's chain and becomes Orchestrator).
      return [];
    }

    // Agent unknown: try to infer from the current model.
    const chains = Object.values(generation);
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

/**
 * v2 setup orchestration.
 *
 * Returns the `setup(ctx)` function v2 calls via `default.setup`. The setup
 * wraps the existing v1 factory (reusing ALL build logic) and translates the
 * returned v1 `Hooks` into v2 registrations: agent/tool/command transforms,
 * a single session context hook (messages transform, chat.message tracking,
 * and interview + generic command marker dispatch), the native
 * `session.prompt` hook (once-per-admission chat.message fidelity), the
 * native `session.model.request` hook (v1 chat.headers — Copilot
 * initiator header), tool execute hooks, and the event stream. Required
 * hook registration failures fail setup loudly. Domain transforms
 * (agent/tool/mcp/command) stay independently try/catch-guarded.
 */

import path from 'node:path';
import type { RegistryFactoryBridge } from '../agents/registry-bridge';
import {
  buildBundledSkillInfos,
  hasLegacySkillSyncState,
  removeLegacySkillSyncState,
} from '../cli/custom-skills';
import { BUILTIN_OPENCODE_SUBAGENTS_TO_DISABLE } from '../config/constants';
import { resolveFeatureGates } from '../config/feature-gates';
import {
  classifyOpenCodeVersion,
  MINIMUM_OPENCODE_VERSION,
  parseOpenCodeVersion,
} from '../config/opencode-version';
import { InterviewConfigSchema } from '../config/schema';
import type { PluginConfigSnapshot } from '../config/snapshot';
import { readPluginConfigSnapshot } from '../config/snapshot';
import { getBuildInfo } from '../generated/build-info';
import { getCurrentRuntimePackageJsonPath } from '../hooks/auto-update-checker/runtime-package';
import {
  isTaggedPart,
  isVolatileTaggedMessage,
  stripTaggedContent,
} from '../hooks/cache-safe-injection';
import {
  CHAT_INITIATOR_HEADER_AGENT,
  CHAT_INITIATOR_HEADER_NAME,
  isCopilotProvider,
} from '../hooks/chat-headers';
import { isCommandEnabled } from '../hooks/command-hook-utils';
import type { createCouncilSeatHook } from '../hooks/council-seats';
import type { ForegroundFallbackManager } from '../hooks/foreground-fallback';
import {
  COUNCIL_INJECT_METADATA_KEY,
  GOAL_POINTER_METADATA_KEY,
  PHASE_REMINDER_METADATA_KEY,
} from '../hooks/prompt-tags';
import { appendRefusalCorrections } from '../hooks/refusal-corrections';
import { BACKGROUND_JOB_BOARD_METADATA_KEY } from '../hooks/volatile-message';
import { OhMyOpenCodeLite } from '../index';
import { MarketplaceBusyError } from '../marketplace/errors';
import {
  retryMarketplaceLeases,
  withImmediateMarketplaceLeases,
} from '../marketplace/lease';
import { loadMergedOpenCodeConfig } from '../marketplace/preflight';
import { skillIdsFromResponse } from '../marketplace/skills';
import type { McpConfig } from '../mcp/types';
import { isPluginDisabledByEnv } from '../utils/env';
import { createEventDirectoryScope } from '../utils/event-directory-scope';
import { isRecord } from '../utils/guards';
import {
  INTERNAL_INITIATOR_METADATA_KEY,
  SLIM_INTERNAL_INITIATOR_MARKER,
} from '../utils/internal-initiator';
import { initLogger, log } from '../utils/logger';
import type {
  ChatModelAvailability,
  ModelImageCapabilityCache,
} from '../utils/model-image-capability';
import { OperationTimeoutError, withTimeout } from '../utils/session';
import {
  adaptTool,
  applyAgentToDraft,
  snapshotNativeAgentForRegistry,
  v1PermKeyToV2,
} from './adapters';
import { sessionAdmissionProfiles } from './admission-view';
import {
  buildPluginInput,
  resetClientShimGenerationWarnings,
  resolveV2Directory,
} from './client-shim';
import {
  createProfileRefreshRunner,
  watchPluginConfigFiles,
} from './config-watch';
import {
  DELEGATION_TOOL_V2,
  subagentArgsToV1,
  toolNameToV1,
  v1ArgsToSubagent,
  wrapCouncilSubagent,
} from './delegation';
import { mapV2EventToV1 } from './event-adapter';
import { buildV2EventSubscriptionTypes } from './event-subscription';
import { appendFreshDelegationPolicy } from './fresh-delegation';
import {
  hasPendingSynthetic,
  isInternalAdmission,
  isInternalSynthetic,
  observeSyntheticHistory,
  recordInternalAdmission,
} from './internal-admissions';
import type { V2InterviewBridge } from './interview-bridge';
import { createPresetCommand, PRESET_COMMAND_NAME } from './preset-command';
import { registerSessionPresetRpc } from './preset-rpc';
import {
  applyRuntimeProfileOptions,
  createSessionProfileBridge,
  reconcileRuntimeProfileOptionKeys,
  resolveV2EventPayload,
  type SessionProfileBridge,
  type V2AgentRuntimeProfiles,
} from './runtime-profiles';
import type {
  SessionPresets,
  SessionTeamAdmission,
  SessionTeamBundle,
} from './session-presets';
import {
  createSessionSubmit,
  MARKER_PREFIX,
  type MarkerMatch,
  replayMarkerExpansions,
  type V1CommandBeforeHook,
  type V2CommandSubmit,
} from './session-submit';
import type {
  V2AgentDraft,
  V2Cleanup,
  V2CommandDefinition,
  V2CommandDraft,
  V2Context,
  V2PermissionRule,
  V2SessionCompactionEvent,
  V2SessionContextEvent,
  V2SessionModelRequestEvent,
  V2SessionPromptEvent,
  V2ToolAfterEvent,
  V2ToolBeforeEvent,
} from './types';

/** Wrap slash-command arguments in the generic v2 command marker. v2 command
 * drafts are add-only (no `template`), so `execute` submits this marker as a
 * plain user prompt and the session context hook recovers it below. */
export function wrapCommandMarker(name: string, args: string): string {
  return `<omos-cmd-command data-name="${name}">${args}</omos-cmd-command>`;
}

// v2 writes the marker as the entire submitted prompt, so it must end the
// text and only MARKER_PREFIX annotations may precede it. A user-typed
// embedded marker must not hijack dispatch in the merged context hook.
const COMMAND_MARKER_PATTERN = new RegExp(
  String.raw`${MARKER_PREFIX}<omos-cmd-command\s+data-name="([\w.-]+)">([\s\S]*?)<\/omos-cmd-command>\s*$`,
  'u',
);

/** Parse the generic command marker from a message text, if present. */
export function parseCommandMarker(text: string): MarkerMatch | undefined {
  const match = text.match(COMMAND_MARKER_PATTERN);
  if (!match) return undefined;
  const [, prefix, name, args] = match;
  return { name, args, ...(prefix.trim() ? { prefix } : {}) };
}

/** Register one v1 synth command on a v2 command draft. Uses `add` when
 * present; callers wrap per-command in try/catch so a throwing `draft.add`
 * only skips that command. */
export function createCommandRegistration(
  draft: V2CommandDraft,
  name: string,
  cmd: { description?: string },
  submit: V2CommandSubmit,
): void {
  if (typeof draft.add !== 'function') {
    log('[v2] command draft has no add', { name });
    return;
  }
  const definition: V2CommandDefinition = {
    name,
    ...(typeof cmd.description === 'string'
      ? { description: cmd.description }
      : {}),
    execute: async (invocation) => {
      // Never throw: v2 surfaces command execution errors to the user.
      try {
        await submit(
          invocation?.sessionID ?? '',
          wrapCommandMarker(name, invocation?.prompt?.text ?? ''),
          ...(invocation?.prompt?.files ? [invocation.prompt.files] : []),
        );
      } catch (err) {
        log('[v2] command submit failed', { name, err: String(err) });
      }
    },
  };
  draft.add(definition);
}

/** Register the v1 synth commands on a v2 command draft. `interview` and
 * `implement` are owned by the interview bridge's own registration (whose
 * context hook owns their markers), so they are skipped here — a duplicate
 * `draft.add` would break those commands on host builds that are first-wins
 * or throw on duplicates. */
export function registerSynthCommands(
  draft: V2CommandDraft,
  entries: Array<[string, { description?: string }]>,
  submit: V2CommandSubmit,
): void {
  for (const [name, cmd] of entries) {
    if (name === 'interview' || name === 'implement') continue;
    try {
      createCommandRegistration(draft, name, cmd, submit);
    } catch (err) {
      log('[v2] command adapt failed', { name, err: String(err) });
    }
  }
}

/** Replay the same expansion whenever the host rebuilds its message history. */
export async function applyCommandMarkerToContext(
  event: V2SessionContextEvent,
  commandBefore: V1CommandBeforeHook,
): Promise<void> {
  await replayMarkerExpansions(event, commandBefore, parseCommandMarker);
}

/** Payload the v1 `chat.message` bridge feeds its consumers (a subset of
 * the real v1 hook input — see src/index.ts wiring). */
export type V1ChatMessageInput = {
  sessionID: string;
  agent?: string;
  model?: { providerID: string; modelID: string; variant?: string };
  messageID?: string;
  parts?: unknown[];
  v2Admission?: true;
};

/** Deps injected into the single session context hook. */
export interface V2SessionContextHandlerDeps {
  /** Interview bridge handleContext (transcript projection + /interview
   * marker dispatch). */
  interviewHandleContext?: (event: V2SessionContextEvent) => Promise<void>;
  /** v1 `command.execute.before` hook (generic command marker dispatch). */
  commandBefore?: V1CommandBeforeHook;
  /** v1 `chat.message` hook (per-request context emulation). Omitted when
   * the native v2 `session.prompt` hook owns message-scoped delivery. */
  chatMessage?: (input: V1ChatMessageInput, output: unknown) => Promise<void>;
  /** Native prompt-hook mode: records per-session agent/model from
   * context events and forwards newly learned state to the v1
   * `chat.message` hook (see createSessionPromptBridge). */
  observeContextAgent?: (event: V2SessionContextEvent) => Promise<void>;
  /** v1 `chat.headers` support: records the trailing user message
   * identity + internal-initiator state per session from context events
   * (context fires before every `model.request` — see
   * createChatHeadersBridge). */
  observeChatHeaders?: (event: V2SessionContextEvent) => void;
  /** Stored session history: the full `SessionMessage.Info` stream
   * (markers included, compaction-bounded — the same window the request
   * loader reads). Drives per-message agent attribution from durable
   * `agent-switched` markers; a failed/absent read degrades attribution to
   * the context event's current agent. */
  sessionContext?: (
    sessionID: string,
  ) => Promise<Array<Record<string, unknown>> | undefined>;
  /** v1 `experimental.chat.messages.transform` hook. The second `hints`
   * argument carries request-scoped facts the v1 signature has no slot for
   * (currently the model this exact request will run on, so image routing
   * never keys on a stale session model). */
  messagesTransform?: (
    input: unknown,
    output: {
      messages: Array<{ info: { role: string }; parts: unknown[] }>;
    },
    hints?: {
      model?: { providerID: string; id: string };
      isCouncilCaller?: (
        agent: string,
        messageID?: string,
      ) => boolean | Promise<boolean>;
    },
  ) => Promise<void>;
  isCouncilCaller?: (sessionID: string, agent: string) => Promise<boolean>;
  refusalRecovery?: ForegroundFallbackManager['refusalRecovery'];
  /** Session-frozen runtime profile application: mutates ONLY the request
   * `options` record (temperature/provider options) for a captured child
   * session. Never touches system/messages/tools. */
  applyRuntimeProfile?: (event: V2SessionContextEvent) => void | Promise<void>;
}

class CouncilCatalogUnavailableError extends Error {}

/** Keep primary options not superseded by the host's variant defaults. */
function withoutVariantSettings(
  options: Record<string, unknown>,
  settings: Record<string, unknown>,
): Record<string, unknown> {
  const entries: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(options)) {
    const selected = Object.hasOwn(settings, key) ? settings[key] : undefined;
    if (selected === undefined) {
      entries.push([key, value]);
    } else if (
      isRecord(value) &&
      !Array.isArray(value) &&
      isRecord(selected) &&
      !Array.isArray(selected)
    ) {
      const remaining = withoutVariantSettings(value, selected);
      if (Object.keys(remaining).length > 0) entries.push([key, remaining]);
    }
  }
  return Object.fromEntries(entries);
}

/**
 * Map each stored user-message id to the agent that owned it at send time,
 * walking the compaction-bounded history. A switch marker closes the prior
 * segment; the first assistant step records the actual agent for a batch
 * without an explicit selection. For the open batch (including multiple
 * promoted steers), the request provides the same agent the step will record.
 */
export function attributeAgentsByHistory(
  history: ReadonlyArray<Record<string, unknown>> | undefined,
  requestAgent?: string,
): Map<string, string | undefined> {
  const attribution = new Map<string, string | undefined>();
  if (!Array.isArray(history)) return attribution;
  let current: string | undefined;
  let segment: string[] = [];
  const attribute = (agent: string | undefined) => {
    for (const id of segment) attribution.set(id, agent);
    segment = [];
  };
  for (const entry of history) {
    if (!isRecord(entry)) continue;
    if (entry.type === 'agent-switched') {
      const seed =
        current ??
        (typeof entry.previous === 'string' && entry.previous
          ? entry.previous
          : undefined);
      attribute(seed);
      if (typeof entry.agent === 'string' && entry.agent) {
        current = entry.agent;
      }
      continue;
    }
    if (entry.type === 'user' && typeof entry.id === 'string') {
      segment.push(entry.id);
    } else if (entry.type === 'assistant' && typeof entry.agent === 'string') {
      attribute(current ?? entry.agent);
    }
  }
  attribute(current ?? requestAgent);
  return attribution;
}

/** Session-frozen runtime-profile step: a captured child session gets its
 * profile's temperature/provider options on the request `options` record.
 * Model/variant travel through session.switchModel at capture time;
 * system/messages/tools stay byte-stable. Shared by the `context` and
 * `generate` hooks so both request kinds see identical options. */
async function applyRuntimeProfileStep(
  event: V2SessionContextEvent,
  applyRuntimeProfile: V2SessionContextHandlerDeps['applyRuntimeProfile'],
): Promise<void> {
  if (!applyRuntimeProfile) return;
  try {
    await applyRuntimeProfile(event);
  } catch (err) {
    log('[v2] runtime profile apply failed', String(err));
  }
}

/** Build the single `ctx.session.hook("context")` handler: interview marker
 * bridge, generic command marker dispatch, chat.message agent tracking, and
 * the v1 messages transform — each independently try/catch-guarded. The
 * native system parts are host-owned and never rewritten. */
export function createSessionContextHandler(
  deps: V2SessionContextHandlerDeps,
): (event: V2SessionContextEvent) => Promise<void> {
  return async (event) => {
    // Interview marker bridge (transcript projection + /interview).
    try {
      await deps.interviewHandleContext?.(event);
    } catch (err) {
      log('[v2] interview context bridge failed', String(err));
    }
    // Generic command marker dispatch (deepwork / reflect).
    if (deps.commandBefore) {
      try {
        await applyCommandMarkerToContext(event, deps.commandBefore);
      } catch (err) {
        log('[v2] command context bridge failed', String(err));
      }
    }
    // Agent/model discovery (native prompt-hook mode): the prompt hook
    // fires before the first context event, so first-admission agent/model
    // must be discovered here and forwarded to the v1 chat.message hook
    // (once per newly learned state, not per request).
    if (deps.observeContextAgent) {
      try {
        await deps.observeContextAgent(event);
      } catch (err) {
        log('[v2] chat.message agent-discovery bridge failed', String(err));
      }
    }
    // Share the attribution read with synthetic classification before headers.
    let storedHistory: Array<Record<string, unknown>> | undefined;
    if (
      Array.isArray(event.messages) &&
      (hasPendingSynthetic(event.sessionID) ||
        (deps.messagesTransform &&
          event.messages.some(
            (message) =>
              message.role === 'user' &&
              (deps.isCouncilCaller || message.agent === undefined),
          )))
    ) {
      try {
        storedHistory = await deps.sessionContext?.(event.sessionID);
        if (storedHistory)
          observeSyntheticHistory(event.sessionID, storedHistory);
      } catch (err) {
        log('[v2] session.context attribution read failed', String(err));
      }
    }
    // chat.headers state (trailing user message identity + internal
    // initiator marker) for the model.request bridge below.
    if (deps.observeChatHeaders) {
      try {
        deps.observeChatHeaders(event);
      } catch (err) {
        log('[v2] chat.headers context tracking failed', String(err));
      }
    }
    // Agent tracking (chat.message equivalent, per-request emulation —
    // only when the native prompt hook did NOT take over).
    if (deps.chatMessage) {
      try {
        const userMessage = trailingUserMessage(event.messages);
        await deps.chatMessage(
          {
            sessionID: event.sessionID,
            agent: event.agent,
            ...(userMessage?.id ? { messageID: userMessage.id } : {}),
          },
          undefined,
        );
      } catch (err) {
        log('[v2] chat.message bridge failed', String(err));
      }
    }
    // Messages transform: v2 Message.content -> v1 {info, parts} -> back.
    // Pass the full v2 message as `info` (preserves id/metadata identity;
    // isMessageWithParts only needs info.role + parts) with content as
    // `parts` (shared ref so in-place part edits propagate). The transform
    // can splice/reorder/replace the array, so rebuild event.messages from
    // the transformed v1messages rather than index-based content copy-back.
    if (
      (deps.messagesTransform || deps.refusalRecovery) &&
      Array.isArray(event.messages)
    ) {
      // Transcript identity enrichment (v2-only): stamp missing session IDs
      // on every role; reconstruct each user message's agent per request
      // from durable `agent-switched` markers in stored history (same
      // compaction window the request loader reads) so switches never
      // re-write attribution.
      // Envelope-only and absence-gated: host-provided values win; read
      // failure or map miss degrades to the event's current agent. Synthetic
      // wakes need their first text part re-flagged (host drops internal
      // part metadata). Idempotent across context events.
      const attribution = attributeAgentsByHistory(storedHistory, event.agent);
      for (const message of event.messages) {
        if (message.sessionID === undefined) {
          message.sessionID = event.sessionID;
        }
        if (message.role !== 'user') continue;
        if (message.agent === undefined) {
          const attributed =
            message.id !== undefined ? attribution.get(message.id) : undefined;
          const fallback =
            typeof event.agent === 'string' && event.agent
              ? event.agent
              : undefined;
          const agent = attributed ?? fallback;
          if (agent !== undefined) {
            message.agent = agent;
          }
        }
        // session.synthetic bypasses session.prompt and the host turns its
        // text into a flagless user part. Restore the v1 internal marker by
        // stored synthetic admission. Foreground fallback can carry the
        // same metadata on a normal prompt.
        if (message.id && isInternalSynthetic(event.sessionID, message.id)) {
          const index = message.content.findIndex(
            (part) => part.type === 'text',
          );
          if (index >= 0) {
            const part = message.content[index];
            if (
              part &&
              (part.synthetic !== true ||
                !isRecord(part.metadata) ||
                part.metadata[INTERNAL_INITIATOR_METADATA_KEY] !== true)
            ) {
              message.content[index] = {
                ...part,
                synthetic: true,
                metadata: {
                  ...(isRecord(part.metadata) ? part.metadata : {}),
                  [INTERNAL_INITIATOR_METADATA_KEY]: true,
                },
              };
            }
          }
        }
      }
      try {
        const v1messages = event.messages.map((m) => ({
          info: m,
          parts: m.content.map((part) =>
            ((part.type === 'tool-call' || part.type === 'tool-result') &&
              (part.toolName ?? part.name) === 'interview_submit_state') ||
            (part.type === 'text' &&
              typeof part.text === 'string' &&
              part.text.includes('<interview_state'))
              ? { ...part }
              : part,
          ),
        }));
        const requestModel = v1ModelFromContext(event.model);
        const isCouncilCaller = deps.isCouncilCaller;
        await deps.messagesTransform?.(
          {},
          { messages: v1messages },
          requestModel || isCouncilCaller
            ? {
                ...(requestModel && {
                  model: {
                    providerID: requestModel.providerID,
                    id: requestModel.modelID,
                  },
                }),
                ...(isCouncilCaller && {
                  isCouncilCaller: (_agent, id) => {
                    const caller = id ? attribution.get(id) : undefined;
                    return caller
                      ? isCouncilCaller(event.sessionID, caller)
                      : false;
                  },
                }),
              }
            : undefined,
        );
        const refusalRecovery = deps.refusalRecovery;
        if (refusalRecovery) {
          const notices = new Map<string, (typeof v1messages)[number]>();
          for (const message of v1messages) {
            const metadata = message.info.metadata;
            if (
              isRecord(metadata) &&
              metadata.source === 'subagent' &&
              typeof metadata.childID === 'string'
            ) {
              notices.delete(metadata.childID);
              notices.set(metadata.childID, message);
            }
          }
          const corrections = (
            await Promise.all(
              Array.from(notices, async ([taskID, notice]) => {
                if (notice.info.metadata?.state !== 'error') return;
                const recovery = refusalRecovery(taskID);
                if (
                  !recovery ||
                  !notice.parts.some(
                    (part) =>
                      part.type === 'text' &&
                      typeof part.text === 'string' &&
                      part.text.includes(recovery.message),
                  )
                )
                  return;
                const model = await recovery.model;
                if (model) return { taskID, model };
              }),
            )
          ).filter((correction) => correction !== undefined);
          if (corrections.length)
            appendRefusalCorrections(
              v1messages,
              event.sessionID,
              event.agent,
              corrections,
            );
        }
        event.messages = v1messages.map((m) => {
          const info = m.info as { content?: unknown };
          info.content = m.parts;
          return m.info;
        }) as V2SessionContextEvent['messages'];

        // One manual breakpoint, after the shared transform: never spend
        // the host's four slots on historical reminders or a volatile board
        // message. Keep all v1 injected parts byte-identical, and copy only
        // the v2 target part (the host may reuse its original object).
        const hasInjection = event.messages.some((message) =>
          message.content.some(
            (part) =>
              isTaggedPart(part, PHASE_REMINDER_METADATA_KEY) ||
              isTaggedPart(part, COUNCIL_INJECT_METADATA_KEY) ||
              isTaggedPart(part, BACKGROUND_JOB_BOARD_METADATA_KEY),
          ),
        );
        if (hasInjection) {
          const target = event.messages.findLast(
            (message) =>
              message.content.length > 0 &&
              !isVolatileTaggedMessage(
                { info: message, parts: message.content },
                BACKGROUND_JOB_BOARD_METADATA_KEY,
              ),
          );
          const part = target?.content.at(-1);
          if (target && part && part.cache === undefined) {
            target.content[target.content.length - 1] = {
              ...part,
              cache: { type: 'ephemeral' },
            };
          }
        }
      } catch (err) {
        // Sending the trigger without its block would make recovery rewrite history.
        if (err instanceof CouncilCatalogUnavailableError) throw err;
        log('[v2] messages transform bridge failed', String(err));
      }
    }
    // Session-frozen runtime profile (options record only).
    await applyRuntimeProfileStep(event, deps.applyRuntimeProfile);
  };
}

/** Cap on per-session bookkeeping maps (FIFO eviction) — mirrors the
 * tool-loop guard's MAX_TRACKED_SESSIONS rationale. */
const MAX_PROMPT_BRIDGE_SESSIONS = 1024;

function pruneSessionMap<T>(map: Map<string, T>): void {
  while (map.size > MAX_PROMPT_BRIDGE_SESSIONS) {
    const oldest = map.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/** v2 Model.Ref from a context event (`{id, providerID, variant?}`) →
 * v1 chat.message model (`{providerID, modelID, variant?}`). */
function v1ModelFromContext(
  model: Record<string, unknown> | undefined,
): { providerID: string; modelID: string; variant?: string } | undefined {
  if (!model) return undefined;
  const id = model.id;
  const providerID = model.providerID;
  if (typeof id !== 'string' || typeof providerID !== 'string') {
    return undefined;
  }
  return {
    providerID,
    modelID: id,
    ...(typeof model.variant === 'string' ? { variant: model.variant } : {}),
  };
}

export interface V2SessionPromptBridge {
  /** `ctx.session.hook("prompt")` handler — one v1 chat.message delivery
   * per admitted input (dedupe by messageID). The FIRST admission per
   * session is deferred until the agent is learned (see
   * `observeContext`) so it is delivered with parts + agent together.
   * The raw admission feed (when wired) still fires immediately, before
   * that deferral. */
  handlePrompt(event: V2SessionPromptEvent): Promise<void>;
  /** Early synchronous external-prompt intent observer. Runs on the first line
   *  of the registered `prompt` callback before any permission or profile awaits. */
  observePromptIntent(event: V2SessionPromptEvent): (() => void) | undefined;
  forgetCancelledAdmission(
    admission: NonNullable<
      ReturnType<ForegroundFallbackManager['observeV2Inbox']>
    >,
  ): void;
  /** Record per-session agent/model from context events; forward NEWLY
   * learned state to the v1 chat.message hook, flushing any deferred
   * first admission with the agent attached. */
  observeContext(event: V2SessionContextEvent): Promise<void>;
  /** Latest agent known for a session from the learned state above (the
   * identity source for transcript user-message enrichment). */
  agentForSession(sessionID: string): string | undefined;
  /** Model resolved for the session's latest observed primary request. */
  modelForSession(
    sessionID: string,
  ): { providerID: string; id: string; variant?: string } | undefined;
}

/** Trailing (last) message with `role === 'user'`, or undefined. Hot
 * path — runs per LLM request on v2 hosts — so it scans backward in
 * place instead of allocating a reversed copy. */
function trailingUserMessage(
  messages: V2SessionContextEvent['messages'],
): V2SessionContextEvent['messages'][number] | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === 'user') return message;
  }
  return undefined;
}

/** Non-empty id of the trailing user message (see `trailingUserMessage`),
 * or undefined when there is none. */
function trailingUserId(event: V2SessionContextEvent): string | undefined {
  const id = trailingUserMessage(event.messages)?.id;
  return typeof id === 'string' && id ? id : undefined;
}

/** Trailing-user-message internal-initiator state per session, learned
 * from context events by `observeChatHeaderState` and consumed by
 * `createChatHeadersBridge`. Bounded via `pruneSessionMap`. */
interface ChatHeaderSessionState {
  messageID?: string;
  internal: boolean;
}
export type ChatHeaderSessionStates = Map<string, ChatHeaderSessionState>;

/** Record the current trailing user message identity and whether it is an
 * internal-initiator admission (plugin-driven wake/fallback prompt). The
 * v1 chat.headers hook answered this per request by fetching the message's
 * parts; on v2 the marker is visible in-band — prompt `metadata` persisted
 * onto the transcript user message (spread onto the LLM Message envelope
 * the context event carries) or the admission tracker for synthetic
 * admissions — so no per-request transcript fetch is needed. Overwrites
 * per context event: each event is the current request's view. */
export function observeChatHeaderState(
  states: ChatHeaderSessionStates,
  event: V2SessionContextEvent,
): void {
  const trailing = trailingUserMessage(event.messages);
  if (!trailing) return;
  const messageID = trailingUserId(event);
  const metadataMarked =
    isRecord(trailing.metadata) &&
    trailing.metadata[INTERNAL_INITIATOR_METADATA_KEY] === true;
  states.set(event.sessionID, {
    ...(messageID ? { messageID } : {}),
    internal:
      metadataMarked ||
      (messageID ? isInternalAdmission(event.sessionID, messageID) : false),
  });
  pruneSessionMap(states);
}

/** One-time (per setup generation) drift canary: a primary `model.request` for a
 * session with NO context-event observation recorded means the host fired
 * the request hook before (or instead of) the context hook — the one
 * dangerous ordering direction, because later requests would then read a
 * STALE internal marker and could stamp `x-initiator: agent` on a genuine
 * user request. Behavior is unchanged (missing state still skips the
 * header); this only surfaces the drift deterministically. */
const MODEL_REQUEST_BEFORE_CONTEXT_WARNING =
  '[v2][chat-headers] model.request observed before any context event ' +
  'for session; host hook ordering may have changed (x-initiator marking ' +
  'may be stale)';
let modelRequestOrderingWarned = false;

/**
 * v1 `chat.headers` → v2 `session.model.request` bridge.
 *
 * The v1 hook sets `x-initiator: agent` on GitHub Copilot provider requests
 * whose user message is an internal-initiator admission, so Copilot's
 * backend does not account plugin-driven turns (orchestrator wake prompts)
 * as user activity. v2 exposes the same transport-level surface via
 * `session.hook("model.request")` with a mutable `headers` record the host
 * merges into the outgoing HTTP request.
 *
 * Translation notes (deliberate deviations, both verified against the v2
 * host source):
 * - The v1 `model.api.npm === '@ai-sdk/github-copilot'` exclusion is not
 *   reproducible (v2 Model.Ref carries no npm package) and not desirable:
 *   v2's built-in Copilot provider hook leaves `x-initiator` unset exactly
 *   for primary requests in root sessions, and the native fetch layer only
 *   escalates (`x-initiator` pre-set to `agent` is honored, never reset to
 *   `user`) — so this bridge composes with the built-in instead of
 *   conflicting.
 * - Auxiliary kinds (compaction/title/generate) are skipped: v2's built-in
 *   Copilot hook already marks those (`conversation-background` /
 *   `conversation-compaction` → `x-initiator: agent`).
 * - The decision constants and provider gate come from
 *   `src/hooks/chat-headers.ts` so both hosts stamp the same header.
 * - Escalation-only writes: an already-present `x-initiator: agent`
 *   (e.g. set by the built-in or another plugin hook) is never rewritten,
 *   mirroring the upstream fetch-layer contract.
 *
 * Headers are transport-level only — no payload content is read or mutated
 * (prompt-cache safety is unaffected).
 *
 * @param onOrderingDrift invoked (once per setup generation — module-global
 *   latch, rearmed by resetV2GenerationWarnings) when a primary request
 *   arrives for a session with no context-event observation; injectable so
 *   tests can observe the tripwire without mocking the logger.
 */
export function createChatHeadersBridge(
  states: ChatHeaderSessionStates,
  onOrderingDrift: () => void = () => log(MODEL_REQUEST_BEFORE_CONTEXT_WARNING),
): (event: V2SessionModelRequestEvent) => Promise<void> {
  return async (event) => {
    try {
      if (event.kind !== 'primary') return;
      // Ordering tripwire (primary requests always have a context event
      // first on conforming hosts — see the canary note above). Any
      // provider: the drift is host-wide, not Copilot-specific.
      if (!states.has(event.sessionID)) {
        if (!modelRequestOrderingWarned) {
          modelRequestOrderingWarned = true;
          onOrderingDrift();
        }
        return;
      }
      if (!isCopilotProvider(event.model.providerID)) return;
      if (!states.get(event.sessionID)?.internal) return;
      if (
        event.headers[CHAT_INITIATOR_HEADER_NAME] !==
        CHAT_INITIATOR_HEADER_AGENT
      ) {
        event.headers[CHAT_INITIATOR_HEADER_NAME] = CHAT_INITIATOR_HEADER_AGENT;
      }
    } catch (err) {
      log('[v2] chat.headers bridge failed', String(err));
    }
  };
}

/**
 * Metadata keys whose tagged synthetic parts the compaction bridge
 * strips: phase reminders, the keyword-triggered Council Mode block, and
 * the deepwork goal pointer are regenerated on the next turn
 * (pure-function re-derivation over the surviving message history).
 * Background job boards must survive to tell the summary which jobs are
 * running; internal wakes do not receive fresh boards. Untagged synthetic
 * parts (e.g. command-marker expansions) are also conversation content.
 */
const COMPACTION_STRIP_METADATA_KEYS: readonly string[] = [
  PHASE_REMINDER_METADATA_KEY,
  COUNCIL_INJECT_METADATA_KEY,
  GOAL_POINTER_METADATA_KEY,
];

/**
 * Native `session.compaction` hook bridge.
 *
 * The host's session summarizer fires `compaction` with the request's
 * message list; without this bridge the summary would bake the plugin's
 * phase reminders into the compacted transcript permanently. The callback
 * strips ONLY tagged phase reminders, reusing `stripTaggedContent` from
 * cache-safe-injection (the same helper every injection strips with) —
 * user text, command markers, job boards, untagged synthetic parts, and
 * message order are untouched; reminder-only messages are dropped.
 *
 * Deliberately read-only on the rest of the event: `system` is never
 * rewritten (open host bug: the compaction system prompt may be absent —
 * adding one would corrupt the request) and `result` is host-owned.
 * Fail-soft like every other bridge.
 */
export function createSessionCompactionBridge(
  metadataKeys: readonly string[] = COMPACTION_STRIP_METADATA_KEYS,
): (event: V2SessionCompactionEvent) => Promise<void> {
  return async (event) => {
    try {
      if (!event || typeof event !== 'object') return;
      if (!Array.isArray(event.messages)) return;
      // Same v1-view bridging as the context handler's messages
      // transform: `parts` shares the `content` array reference so
      // in-place part edits propagate, and `event.messages` is rebuilt
      // because stripTaggedContent splices messages it empties.
      const v1messages = event.messages.map((m) => ({
        info: m,
        parts: m.content,
      }));
      for (const key of metadataKeys) {
        stripTaggedContent(v1messages, key);
      }
      event.messages = v1messages.map((m) => {
        const info = m.info as { content?: unknown };
        info.content = m.parts;
        return m.info;
      }) as V2SessionCompactionEvent['messages'];
    } catch (err) {
      log('[v2] compaction bridge failed', String(err));
    }
  };
}

/** Wildcard characters the OpenCode-core permission evaluator treats
 * as pattern syntax. User-declared wildcard PATTERNS (nested
 * `{tool: {'rm -rf *': ...}}` entries) are never emitted — pattern
 * matching semantics are host-side detail this bridge must not rely
 * on. The one sanctioned wildcard is the whole-tool `'*'` RESOURCE
 * emitted below: it is the host's own canonical form for a
 * whole-tool effect (packages/core/src/tool.ts `whollyDisabled` and
 * the Agent default ruleset both key on it). */
function containsWildcard(value: string): boolean {
  return value.includes('*') || value.includes('?');
}

/**
 * Derive exact-match v2 permission rules from a v1 agent permission map
 * (the child agent's task-policy — the same map `adaptPermissions`
 * consumes for static agent registration).
 *
 * Entries that can be expressed WITHOUT wildcards survive:
 * - the string shorthand and the `'*'` catch-all key apply to every
 *   action and are skipped (the static agent rules carry them);
 * - wildcard-suffixed keys (e.g. MCP-derived `github_*`) are skipped by
 *   the wildcard gate;
 * - nested `{tool: {pattern: effect}}` entries emit
 *   `{action, resource: pattern, effect}` when `pattern` is
 *   wildcard-free (e.g. `skill: {codemap: 'allow'}`,
 *   `bash: {'git push': 'ask'}`);
 * - whole-tool string effects (e.g. `read: 'allow'`, `edit: 'deny'`)
 *   emit `{action, resource: '*', effect}` — the host-canonical form of
 *   the declaration's true scope, identical in shape to the static
 *   agent registration (`adaptPermissions`) and the Agent default
 *   ruleset. On the literal tool-key resource these denies never fired:
 *   `whollyDisabled` requires the last action-match to carry
 *   `resource: '*'` before it strips a tool, and the evaluator matches
 *   the rule resource against the real call resource.
 *
 * Why whole-tool derivation matters: v2 children inherit their parent's
 * session-scoped rules, and the host merges session rules AFTER the
 * agent's static permissions (last-match-wins) — so inherited rules
 * override what the child's agent registration allows, and an unmatched
 * call falls back to `ask` (a permission form, poison for background
 * children: the input-wait suppresses orchestrator wakes). A non-empty
 * derived ruleset makes the bridge REPLACE the inherited list, after
 * which the child's static agent permissions govern every resource the
 * exact rules do not match. Without this, read-only agents whose maps
 * carry only whole-tool effects (the read class: read/glob/grep/…)
 * derived zero rules and kept the parent's inherited list verbatim.
 *
 * The result remains defense-in-depth: the child's static agent-level
 * permissions (from `applyAgentToDraft`) keep governing everything the
 * exact-match ruleset cannot express.
 */
export function deriveExactPermissionRules(perm: unknown): V2PermissionRule[] {
  const rules: V2PermissionRule[] = [];
  if (!perm || typeof perm !== 'object' || Array.isArray(perm)) return rules;
  for (const [tool, value] of Object.entries(perm as Record<string, unknown>)) {
    if (containsWildcard(tool)) continue;
    const actions = v1PermKeyToV2(tool).map((rule) => rule.action);
    if (typeof value === 'string') {
      // Whole-tool effect: one rule per v2 action with the host-canonical
      // `'*'` resource — the declaration's TRUE scope (the literal tool-key
      // resource never matched a real call resource, so denies neither
      // stripped tools from the schema nor gated execution; issue #1244).
      if (value !== 'allow' && value !== 'deny' && value !== 'ask') continue;
      for (const action of actions) {
        rules.push({ action, resource: '*', effect: value });
      }
      continue;
    }
    // Nested pattern maps carry an explicit resource; only wildcard-free
    // patterns may survive.
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    for (const [pattern, effect] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (effect !== 'allow' && effect !== 'deny' && effect !== 'ask') {
        continue;
      }
      if (containsWildcard(pattern)) continue;
      for (const action of actions) {
        if (containsWildcard(action)) continue; // structural invariant
        rules.push({ action, resource: pattern, effect });
      }
    }
  }
  return rules;
}

/**
 * One-time degradation notice for hosts whose session domain lacks
 * `update` (reduced v2 host contexts). Same contract as the
 * client-shim notices established by commit 2bf290ad: ONE
 * deterministic warning per setup generation (module-level latch,
 * rearmed by resetV2GenerationWarnings — `opencode reload` reuses the
 * process, so a new generation must not inherit silence; fixed text,
 * no timestamps or per-call ids) so a missing host capability is
 * observable in the plugin log without per-child noise. Never fakes
 * success — the rules are simply not applied and the static agent
 * permissions keep governing the child.
 */
const PERMISSION_RULES_UNAVAILABLE_WARNING =
  '[v2][permission-rules] child permission bridge disabled: native agent ' +
  'snapshot and ctx.session.update are required';
const PERMISSION_IDENTITY_UNAVAILABLE_WARNING =
  '[v2][permission-rules] child identity unavailable; its permission policy ' +
  'cannot be verified';
const PERMISSION_RULES_OPERATION_TIMEOUT_MS = 5_000;
const MAX_PENDING_PERMISSION_UPDATES = 128;
let permissionRulesUnavailableWarned = false;
let permissionIdentityUnavailableWarned = false;

/**
 * Rearm the one-time degradation warnings for a new setup generation.
 * `opencode reload` (OpenCode v2.0.7) destroys and recreates plugin
 * instances inside one process while module-level state survives the
 * disposal; without this reset the reloaded generation would stay
 * silent about host-capability degradations the previous generation
 * already reported. Also serves as the test-facing reset seam for the
 * latched warning bridges.
 */
export function resetV2GenerationWarnings(): void {
  modelRequestOrderingWarned = false;
  permissionRulesUnavailableWarned = false;
  permissionIdentityUnavailableWarned = false;
  resetClientShimGenerationWarnings();
}

/**
 * #1582: built-in agent names whose host config entry is a non-disable
 * directive. An entry counts as the user's when it holds an object that does
 * not itself request disabling (`disable`/`disabled` true) — such entries own
 * the key and are never removed. Both the v2 `agents` key and the legacy
 * `agent` key are honored.
 */
export function resolveDeclaredBuiltinAgents(
  merged: Record<string, unknown>,
): Set<string> {
  const declares = (entry: unknown): boolean => {
    if (!isRecord(entry)) return false;
    if (entry.disable === true || entry.disabled === true) return false;
    return true;
  };
  const agents = merged.agents as Record<string, unknown> | undefined;
  const legacy = merged.agent as Record<string, unknown> | undefined;
  return new Set(
    BUILTIN_OPENCODE_SUBAGENTS_TO_DISABLE.filter(
      (name) => declares(agents?.[name]) || declares(legacy?.[name]),
    ),
  );
}

/**
 * #1582: drop host built-in subagents so slim agents are the only
 * delegation targets. Declared names are recomputed per pass (rebuilds
 * follow host config edits); exact names only, so removal replays
 * idempotently and never touches the plugin's `explorer`.
 */
function removeHostBuiltinSubagents(
  draft: V2AgentDraft,
  directory: string,
): void {
  let declared: ReadonlySet<string>;
  try {
    declared = resolveDeclaredBuiltinAgents(
      loadMergedOpenCodeConfig(directory),
    );
  } catch (error) {
    // Fail-safe: if the host config can't be read, keep the built-ins.
    // Note: a malformed config FILE is skipped silently by the reader
    // (parse errors yield no entry), so declarations in a broken file
    // don't protect the built-in until the file is fixed.
    declared = new Set(BUILTIN_OPENCODE_SUBAGENTS_TO_DISABLE);
    log(
      '[v2] host config unreadable; keeping built-in subagents',
      String(error),
    );
  }
  for (const name of BUILTIN_OPENCODE_SUBAGENTS_TO_DISABLE) {
    if (declared.has(name)) continue;
    try {
      draft.remove(name);
    } catch (error) {
      log(`[v2] failed to disable built-in agent '${name}'`, String(error));
    }
  }
}

/** Deps for the per-session permission rules bridge. */
export interface V2PermissionRulesOptions {
  /** Task-policy lookup: the permission rules governing a child agent. May
   * resolve asynchronously from the host's finalized agent registry. */
  permissionForAgent: (agent: string) => unknown | Promise<unknown>;
  /** Plugin-defined agent ids — the plugin-managed child gate. A child
   * whose agent is not in this set was not spawned by the plugin's task
   * pipeline and must never have its session rules replaced. */
  pluginAgents: ReadonlySet<string>;
  /** Marketplace child policies are a security ceiling: prompt admission
   * must not proceed until the session identity is known and its rules have
   * been installed. Baseline configured agents retain fail-soft behavior. */
  requireKnownIdentity?: boolean | (() => boolean);
  /** Canonical and visible identities owned by finalized marketplace agents. */
  marketplaceAgentNames?: () => ReadonlySet<string>;
  /** All finalized host/plugin agent identities, including foreign agents. */
  knownAgentNames?: () => ReadonlySet<string>;
  /** Live host agent ids, read at prompt time. Unlike `knownAgentNames`
   * (a snapshot latched on the first transform pass), this sees agents that a
   * foreign plugin registered later. */
  hostAgentNames?: () => Promise<ReadonlySet<string>>;
  /** Effective default agent for agentless root sessions (`opencode run`
   * without `--agent`). Resolved only after a host session lookup confirms
   * the stored session record exists and has no `parentID`. */
  defaultAgent?: () => string | undefined | Promise<string | undefined>;
  /** Injectable degradation sink (tests observe the one-time warning
   * without mocking the logger). */
  onUnavailable?: () => void;
}

type PermissionIdentityState = 'managed' | 'unmanaged' | 'unknown';
type PermissionSessionIdentity = {
  parentKnown: boolean;
  parentID?: string;
  agent?: string;
  state: PermissionIdentityState;
};

/**
 * Read one agent's ordered permission rules from the host's finalized agent
 * registry (after every transform, including host config rules). Returns
 * undefined when the host does not list the agent; throws on malformed rules
 * so a partial policy is never installed.
 */
async function readFinalizedAgentPermissions(
  agentApi: Partial<Pick<V2Context['agent'], 'list'>> | undefined,
  agent: string,
): Promise<V2PermissionRule[] | undefined> {
  if (typeof agentApi?.list !== 'function') return undefined;
  const response = await agentApi.list();
  const listed =
    isRecord(response) && Array.isArray(response.data)
      ? response.data
      : response;
  if (!Array.isArray(listed)) return undefined;
  const native = listed.find((entry) => isRecord(entry) && entry.id === agent);
  if (!isRecord(native)) return undefined;
  const permission = native.permissions;
  if (!Array.isArray(permission)) {
    throw new Error(
      `native agent '${agent}' exposed a malformed permissions field`,
    );
  }
  return permission.map((rule) => {
    if (
      !isRecord(rule) ||
      typeof rule.action !== 'string' ||
      typeof rule.resource !== 'string' ||
      (rule.effect !== 'allow' &&
        rule.effect !== 'ask' &&
        rule.effect !== 'deny')
    ) {
      throw new Error(
        `native agent '${agent}' exposed a malformed permission rule`,
      );
    }
    return {
      action: rule.action,
      resource: rule.resource,
      effect: rule.effect,
    };
  });
}

function isPermissionEffect(
  value: unknown,
): value is V2PermissionRule['effect'] {
  return value === 'allow' || value === 'ask' || value === 'deny';
}

function parseOpenCodePermissionRules(raw: unknown): V2PermissionRule[] {
  if (isPermissionEffect(raw)) {
    return [{ action: '*', resource: '*', effect: raw }];
  }
  if (Array.isArray(raw)) {
    return raw.flatMap((entry) =>
      isRecord(entry) &&
      typeof entry.action === 'string' &&
      typeof entry.resource === 'string' &&
      isPermissionEffect(entry.effect)
        ? [
            {
              action: entry.action,
              resource: entry.resource,
              effect: entry.effect,
            },
          ]
        : [],
    );
  }
  if (!isRecord(raw)) return [];
  const rules: V2PermissionRule[] = [];
  for (const [tool, value] of Object.entries(raw)) {
    if (isPermissionEffect(value)) {
      for (const target of v1PermKeyToV2(tool)) {
        rules.push({ ...target, effect: value });
      }
    } else if (isRecord(value)) {
      for (const [resource, effect] of Object.entries(value)) {
        if (!isPermissionEffect(effect)) continue;
        for (const target of v1PermKeyToV2(tool)) {
          rules.push({ action: target.action, resource, effect });
        }
      }
    }
  }
  return rules;
}

function readHostConfigPermissionContext(
  directory: string,
  agent: string,
  identities: Readonly<Record<string, string>>,
): {
  globalRules: V2PermissionRule[];
  perAgentRules: V2PermissionRule[];
} {
  try {
    const merged = loadMergedOpenCodeConfig(directory);
    const globalRules = [
      ...parseOpenCodePermissionRules(merged.permission),
      ...parseOpenCodePermissionRules(merged.permissions),
    ];
    if (globalRules.length === 0) {
      return { globalRules: [], perAgentRules: [] };
    }
    // Canonical agent rules come before display-alias rules so the visible
    // agent's own override wins under last-match-wins without leaking back
    // onto the canonical identity.
    const candidateNames: string[] = [];
    for (const [canonical, display] of Object.entries(identities)) {
      if (
        display === agent &&
        canonical !== agent &&
        !candidateNames.includes(canonical)
      ) {
        candidateNames.push(canonical);
      }
    }
    if (!candidateNames.includes(agent)) candidateNames.push(agent);
    const perAgentRules: V2PermissionRule[] = [];
    for (const section of [merged.agent, merged.agents]) {
      if (!isRecord(section)) continue;
      for (const name of candidateNames) {
        const entry = section[name];
        if (!isRecord(entry)) continue;
        perAgentRules.push(
          ...parseOpenCodePermissionRules(entry.permission),
          ...parseOpenCodePermissionRules(entry.permissions),
        );
      }
    }
    return { globalRules, perAgentRules };
  } catch {
    return { globalRules: [], perAgentRules: [] };
  }
}

/** Finalized host agent inventory, in native default-first order. */
async function listHostAgents(
  agentApi: Partial<Pick<V2Context['agent'], 'list'>> | undefined,
): Promise<Array<Record<string, unknown> & { id: string }>> {
  if (typeof agentApi?.list !== 'function') return [];
  const response = await withTimeout(
    agentApi.list(),
    PERMISSION_RULES_OPERATION_TIMEOUT_MS,
    'Host agent list timed out',
  );
  const listed =
    isRecord(response) && Array.isArray(response.data)
      ? response.data
      : response;
  if (!Array.isArray(listed)) return [];
  return listed.filter(
    (entry): entry is Record<string, unknown> & { id: string } =>
      isRecord(entry) && typeof entry.id === 'string',
  );
}

function isVisiblePrimary(agent: Record<string, unknown>): boolean {
  return (
    agent.hidden !== true && (agent.mode === 'primary' || agent.mode === 'all')
  );
}

function classifyPermissionIdentity(
  parentKnown: boolean,
  parentID: string | undefined,
  agent: string | undefined,
  pluginAgents: ReadonlySet<string>,
): PermissionIdentityState {
  if (parentKnown && !parentID && agent) return 'unmanaged';
  if (!parentKnown || !agent) return 'unknown';
  if (!parentID) return 'unknown';
  return pluginAgents.has(agent) ? 'managed' : 'unmanaged';
}

/**
 * Per-session permission rules bridge (`ctx.session.update`,
 * capability-probed, fail-soft).
 *
 * v2 children inherit their parent's session-scoped rules at creation
 * and were previously governed ONLY by the static agent-level permission
 * list mapped at agent-transform time (`adaptPermissions`). This bridge
 * observes the RAW v2 `session.created` event from the setup event pump
 * and, for each plugin-managed child session (parentID present AND the
 * child's agent is plugin-defined — the v2-local equivalent of the
 * event-router's `shouldManageSession(parent)` gate, since session agent
 * metadata lives inside the plugin factory), installs the child agent's
 * task-policy as ordered session-scoped rules via
 * `session.update({sessionID, permissions})` exactly once per sessionID
 * (duplicate event delivery is idempotent).
 *
 * `permissions` REPLACES the whole session-scoped rule list (identical
 * replace-semantics to the removed `permission.rules` — both call the
 * host's sessions.setPermissions), so root sessions and foreign-agent
 * children are never touched. Hosts without the capability degrade
 * with the one-time warning above. Failures are logged, never thrown
 * into the event pump.
 */
export function createPermissionRulesBridge(
  session: V2Context['session'] | undefined,
  options: V2PermissionRulesOptions,
): {
  /** Observe one raw event, cache identity before any awaited permission
   * projection, and invalidate stale session identities. Never throws. */
  observeEvent(event: Record<string, unknown>): Promise<void>;
  /** Compatibility seam for focused bridge tests and child creation paths. */
  observeSessionCreated(event: Record<string, unknown>): Promise<void>;
  /** Reclassify identities observed before the finalized plugin-agent roster
   * was available. Runs inside the agent transform, so it must not resolve
   * policy: the prompt barrier installs rules for newly managed children
   * once the host has finalized every agent. */
  refreshPluginAgents(): void;
  /** Cache-first prompt barrier. Unknown identities degrade if lookup is
   * unavailable; known managed identities fail closed on update failures.
   * Marketplace setups also require identity and policy resolution. */
  ensurePromptPermission(sessionID: string): Promise<void>;
  /** null means a verified root; undefined means ancestry is unknown. */
  parentOf(sessionID: string): Promise<string | null | undefined>;
  verifyRequestAgent(sessionID: string, agent: string): Promise<void>;
  dispose(): Promise<void>;
} {
  /** sessionIDs whose rules application was handled (strictly once per
   * child; FIFO-bounded like every per-session bridge map). */
  const applied = new Map<string, true>();
  const identities = new Map<string, PermissionSessionIdentity | null>();
  const pendingIdentityLookups = new Map<
    string,
    { invalidated: boolean; operation?: Promise<void> }
  >();
  const applying = new Map<
    string,
    { operation: Promise<void>; timedOut: boolean }
  >();
  let disposed = false;
  let disposal: Promise<void> | undefined;

  function cacheIdentity(
    sessionID: string,
    identity: PermissionSessionIdentity | null,
    lookup?: { invalidated: boolean; operation?: Promise<void> },
  ): void {
    const pendingLookup = pendingIdentityLookups.get(sessionID);
    if (pendingLookup && pendingLookup !== lookup) {
      pendingLookup.invalidated = true;
    }
    identities.set(sessionID, identity);
    pruneSessionMap(identities);
  }

  function identityFromPayload(
    payload: Record<string, unknown>,
    mode: 'created' | 'lookup' | 'selected',
    previous?: PermissionSessionIdentity | null,
  ): PermissionSessionIdentity {
    const parentProvided = Object.hasOwn(payload, 'parentID');
    const parentKnown =
      mode === 'created' ||
      mode === 'lookup' ||
      parentProvided ||
      previous?.parentKnown === true;
    const parentValue = parentProvided
      ? payload.parentID
      : mode === 'lookup'
        ? undefined
        : previous?.parentID;
    const parentID =
      typeof parentValue === 'string' && parentValue ? parentValue : undefined;
    const agentValue = payload.agent ?? previous?.agent;
    const agent =
      typeof agentValue === 'string' && agentValue ? agentValue : undefined;
    return {
      parentKnown,
      ...(parentID ? { parentID } : {}),
      ...(agent ? { agent } : {}),
      state: classifyPermissionIdentity(
        parentKnown,
        parentID,
        agent,
        options.pluginAgents,
      ),
    };
  }

  function warnUnknownIdentity(): void {
    if (permissionIdentityUnavailableWarned) return;
    permissionIdentityUnavailableWarned = true;
    log(PERMISSION_IDENTITY_UNAVAILABLE_WARNING);
  }

  function rejectUnknownIdentity(): never {
    warnUnknownIdentity();
    throw new Error(
      'child session identity is unknown; prompt blocked until its permission policy is installed',
    );
  }

  function marketplacePolicyRequired(): boolean {
    return typeof options.requireKnownIdentity === 'function'
      ? options.requireKnownIdentity()
      : options.requireKnownIdentity === true;
  }

  function isClassifiedAgent(agent: string | undefined): boolean {
    return Boolean(
      agent &&
        (options.pluginAgents.has(agent) ||
          options.knownAgentNames?.().has(agent)),
    );
  }

  /** Admits a child whose agent is plugin-classified, or a foreign-plugin
   * agent the host lists live. Marketplace names never take the host path,
   * so the marketplace ceiling holds; a failed host read stays unadmitted. */
  async function isAdmittedChildAgent(
    agent: string | undefined,
  ): Promise<boolean> {
    if (isClassifiedAgent(agent)) return true;
    if (!agent || options.marketplaceAgentNames?.().has(agent)) return false;
    try {
      return Boolean((await options.hostAgentNames?.())?.has(agent));
    } catch (error) {
      log('[v2][permission-rules] host agent list failed; child not admitted', {
        agent,
        err: String(error),
      });
      return false;
    }
  }

  function rejectDirectRootMarketplaceAgent(agent: string): never {
    throw new Error(
      `direct root marketplace agent '${agent}' cannot be admitted because its permission ceiling cannot be enforced without replacing root session permissions`,
    );
  }

  function rejectDirectRootMarketplaceAgentIfNeeded(
    identity: PermissionSessionIdentity,
  ): void {
    if (
      identity.parentKnown &&
      !identity.parentID &&
      identity.agent &&
      options.marketplaceAgentNames?.().has(identity.agent)
    ) {
      rejectDirectRootMarketplaceAgent(identity.agent);
    }
  }

  async function applyChildSessionRules(
    sessionID: string,
    agent: string,
    identity: PermissionSessionIdentity,
  ): Promise<void> {
    if (disposed) {
      throw new Error('permission rules bridge is disposed');
    }
    if (applied.has(sessionID)) return;
    const inFlight = applying.get(sessionID);
    if (inFlight) {
      return await withTimeout(
        inFlight.operation,
        PERMISSION_RULES_OPERATION_TIMEOUT_MS,
        'Child permission update timed out',
      );
    }
    if (applying.size >= MAX_PENDING_PERMISSION_UPDATES) {
      throw new Error('too many unresolved child permission updates');
    }
    const task = { operation: Promise.resolve(), timedOut: false };
    task.operation = applyRules(sessionID, agent, identity, task);
    applying.set(sessionID, task);
    // Observe raw completion independently of the bounded admission wait.
    // A timed-out host call stays in the map until it really settles so a
    // duplicate never issues a second write over an unresolved original.
    void task.operation.then(
      () => {
        if (applying.get(sessionID) === task) applying.delete(sessionID);
      },
      () => {
        if (applying.get(sessionID) === task) applying.delete(sessionID);
      },
    );
    try {
      await withTimeout(
        task.operation,
        PERMISSION_RULES_OPERATION_TIMEOUT_MS,
        'Child permission update timed out',
      );
    } catch (err) {
      if (err instanceof OperationTimeoutError) task.timedOut = true;
      throw err;
    }
  }

  async function applyRules(
    sessionID: string,
    agent: string,
    identity: PermissionSessionIdentity,
    attempt: { operation: Promise<void>; timedOut: boolean },
  ): Promise<void> {
    const updateFn = session?.update;
    if (typeof updateFn !== 'function') {
      if (!permissionRulesUnavailableWarned) {
        permissionRulesUnavailableWarned = true;
        (
          options.onUnavailable ??
          (() => log(PERMISSION_RULES_UNAVAILABLE_WARNING))
        )();
      }
      throw new Error('ctx.session.update unavailable');
    }
    const permission = await options.permissionForAgent(agent);
    if (permission === undefined) {
      throw new Error(`permission policy unavailable for agent '${agent}'`);
    }
    const rules = Array.isArray(permission)
      ? permission.filter(
          (rule): rule is V2PermissionRule =>
            isRecord(rule) &&
            typeof rule.action === 'string' &&
            typeof rule.resource === 'string' &&
            (rule.effect === 'allow' ||
              rule.effect === 'ask' ||
              rule.effect === 'deny'),
        )
      : deriveExactPermissionRules(permission);
    if (rules.length === 0) {
      // Legacy permission maps may contain only wildcard-only shapes; an
      // empty replace would add nothing over static agent permissions.
      // Marked handled here — an empty derivation is a final
      // answer that cannot change between duplicate events.
      if (
        disposed ||
        attempt.timedOut ||
        identities.get(sessionID) !== identity
      ) {
        throw new Error('permission identity changed before policy completion');
      }
      applied.set(sessionID, true);
      pruneSessionMap(applied);
      log(
        '[v2][permission-rules] no exact-match rules derivable for child session',
        { sessionID, agent },
      );
      return;
    }
    if (
      disposed ||
      attempt.timedOut ||
      identities.get(sessionID) !== identity
    ) {
      throw new Error('permission identity changed before policy update');
    }
    await updateFn.call(session, { sessionID, permissions: rules });
    if (
      disposed ||
      attempt.timedOut ||
      identities.get(sessionID) !== identity
    ) {
      throw new Error('permission update settled after its barrier expired');
    }
    // Latch only after the host call resolves: a rejected call leaves
    // the slot free, so a replayed or duplicate session.created retries
    // instead of stranding the child on inherited session rules
    // (review on #1194). Concurrent duplicates at worst re-send the
    // same replace payload — idempotent on the host side.
    applied.set(sessionID, true);
    pruneSessionMap(applied);
    log('[v2][permission-rules] applied compiled rules to child session', {
      sessionID,
      agent,
      count: rules.length,
    });
  }

  async function enforceKnownIdentity(
    sessionID: string,
    identity: PermissionSessionIdentity | null | undefined,
  ): Promise<void> {
    if (identity?.state !== 'managed' || !identity.agent) return;
    await applyChildSessionRules(sessionID, identity.agent, identity);
  }

  async function observeEvent(event: Record<string, unknown>): Promise<void> {
    try {
      if (!isRecord(event) || typeof event.type !== 'string') return;
      const payload = resolveV2EventPayload(event);
      const sessionID =
        typeof payload.sessionID === 'string'
          ? payload.sessionID
          : typeof payload.id === 'string'
            ? payload.id
            : undefined;
      if (!sessionID) return;

      if (event.type === 'session.deleted') {
        cacheIdentity(sessionID, null);
        applied.delete(sessionID);
        return;
      }

      if (
        event.type !== 'session.created' &&
        event.type !== 'session.agent.selected'
      ) {
        return;
      }
      const previous = identities.get(sessionID);
      const identity = identityFromPayload(
        payload,
        event.type === 'session.created' ? 'created' : 'selected',
        previous,
      );
      const unchanged =
        event.type === 'session.created' &&
        previous !== undefined &&
        previous !== null &&
        previous.parentKnown === identity.parentKnown &&
        previous.parentID === identity.parentID &&
        previous.agent === identity.agent &&
        previous.state === identity.state;
      const nextIdentity = unchanged ? previous : identity;
      if (!unchanged) {
        cacheIdentity(sessionID, nextIdentity);
        applied.delete(sessionID);
      }
      await enforceKnownIdentity(sessionID, nextIdentity);
    } catch (err) {
      // The event pump stays fail-soft; a later prompt or duplicate event may
      // retry a rejected/expired projection.
      log('[v2][permission-rules] bridge failed', String(err));
    }
  }

  async function loadSessionIdentity(sessionID: string) {
    const getSession = session?.get;
    if (disposed || typeof getSession !== 'function') return;
    let pendingLookup = pendingIdentityLookups.get(sessionID);
    if (!pendingLookup) {
      if (pendingIdentityLookups.size >= MAX_PENDING_PERMISSION_UPDATES) return;
      pendingLookup = { invalidated: false };
      pendingIdentityLookups.set(sessionID, pendingLookup);
      const lookup = pendingLookup;
      lookup.operation = (async () => {
        try {
          const response = await withTimeout(
            getSession.call(session, { sessionID }),
            PERMISSION_RULES_OPERATION_TIMEOUT_MS,
            'Child session identity lookup timed out',
          );
          if (lookup.invalidated || disposed) return;
          const record =
            isRecord(response) && isRecord(response.data)
              ? response.data
              : response;
          const hasStoredSessionId =
            isRecord(record) &&
            ((typeof record.id === 'string' && record.id.length > 0) ||
              (typeof record.sessionID === 'string' &&
                record.sessionID.length > 0));
          if (!isRecord(record)) return;
          const identity = identityFromPayload(record, 'lookup');
          if (!identity.parentID && !identity.agent) {
            if (!hasStoredSessionId) return;
            identity.state = 'unmanaged';
          }
          cacheIdentity(sessionID, identity, lookup);
        } catch (err) {
          if (!lookup.invalidated && !disposed) {
            log(
              '[v2][permission-rules] session identity lookup failed',
              String(err),
            );
          }
        } finally {
          if (pendingIdentityLookups.get(sessionID) === lookup) {
            pendingIdentityLookups.delete(sessionID);
          }
        }
      })();
    }
    await pendingLookup.operation;
    return identities.get(sessionID);
  }

  async function parentOf(sessionID: string) {
    const known = identities.get(sessionID);
    const identity =
      known?.parentKnown || known === null
        ? known
        : await loadSessionIdentity(sessionID);
    return identity?.parentKnown ? (identity.parentID ?? null) : undefined;
  }

  async function ensurePromptPermission(sessionID: string): Promise<void> {
    if (disposed) throw new Error('permission rules bridge is disposed');
    const known = identities.get(sessionID);
    const current =
      known && known.state !== 'unknown'
        ? known
        : await loadSessionIdentity(sessionID);
    if (disposed) throw new Error('permission rules bridge is disposed');
    if (current) rejectDirectRootMarketplaceAgentIfNeeded(current);
    if (current?.state === 'managed') {
      await enforceKnownIdentity(sessionID, current);
    } else if (current?.state === 'unknown' || current === null || !current) {
      if (marketplacePolicyRequired()) rejectUnknownIdentity();
      warnUnknownIdentity();
    } else if (marketplacePolicyRequired()) {
      if (!current.parentID && current.agent) return;
      const admitted = current.parentID
        ? await isAdmittedChildAgent(current.agent)
        : await options.defaultAgent?.();
      if (disposed) throw new Error('permission rules bridge is disposed');
      const latest = identities.get(sessionID);
      if (latest !== current) {
        if (!latest && marketplacePolicyRequired()) rejectUnknownIdentity();
        return ensurePromptPermission(sessionID);
      }
      if (!admitted) rejectUnknownIdentity();
      if (!current.parentID && typeof admitted === 'string') {
        // The native default is a live selection, never a stored identity.
        rejectDirectRootMarketplaceAgentIfNeeded({
          ...current,
          agent: admitted,
        });
      }
    }
  }

  function refreshPluginAgents(): void {
    for (const [sessionID, identity] of identities) {
      if (!identity) continue;
      const state = classifyPermissionIdentity(
        identity.parentKnown,
        identity.parentID,
        identity.agent,
        options.pluginAgents,
      );
      if (state === identity.state) continue;
      identities.set(sessionID, { ...identity, state });
    }
  }

  return {
    observeEvent,
    observeSessionCreated: observeEvent,
    ensurePromptPermission,
    refreshPluginAgents,
    parentOf,
    async verifyRequestAgent(sessionID, agent) {
      if (!options.marketplaceAgentNames?.().has(agent)) return;
      const parent = await parentOf(sessionID);
      if (parent === undefined) rejectUnknownIdentity();
      if (parent === null) rejectDirectRootMarketplaceAgent(agent);
    },
    dispose() {
      if (disposal) return disposal;
      disposed = true;
      const active = [...applying.values()];
      disposal = withTimeout(
        Promise.allSettled(active.map((attempt) => attempt.operation)).then(
          () => undefined,
        ),
        PERMISSION_RULES_OPERATION_TIMEOUT_MS,
        'Timed out draining child permission updates during shutdown',
      )
        .catch((err) => {
          for (const attempt of active) attempt.timedOut = true;
          log(
            '[v2][permission-rules] bounded shutdown drain ended',
            String(err),
          );
        })
        .then(() => {
          applying.clear();
          identities.clear();
          pendingIdentityLookups.clear();
          applied.clear();
        });
      return disposal;
    },
  };
}

/**
 * Native `session.prompt` hook → v1 `chat.message` bridge.
 *
 * v2's prompt hook fires ONCE per admitted input — endpoint prompts AND
 * subagent-tool child prompts (synthetic/shell/compaction inputs skip
 * it) — with the eventual inbox User `messageID`, the exact identity the
 * v1 chat.message consumers key on (task-session-manager +
 * orchestrator-wake `observeChatMessage`, toolLoopGuard
 * `observeNewUserMessage`). The context-hook emulation cannot provide
 * this: it fires per LLM request and has no prompt parts, so
 * `observeChatMessage`'s non-synthetic-part gate never passed on v2.
 *
 * The prompt payload carries NO agent/model, so `observeContext` learns
 * them from the (immediately following) context events and forwards
 * first-seen/changed state — preserving the v1 timing where the session
 * agent is known before the first tool call of a turn.
 *
 * First-admission deferral: the v1 chat.message handler only registers
 * the session agent (sessionMetadata.setAgent) when a delivery carries
 * one, and its consumers gate on that registration
 * (shouldManageSession → getAgent === 'orchestrator'). Forwarding the
 * FIRST admitted prompt before any agent was learned would therefore be
 * dropped by every consumer, and the follow-up agent-only forward (no
 * parts) is dropped by the parts gate — the first external message's
 * state effects (input-wait latch clearing, wake-progress rearm) would
 * be lost. The bridge instead latches that first prompt per session and
 * flushes it once the first agent-bearing context event arrives (parts +
 * agent delivered together, mirroring v1's single chat.message). Bounded
 * fallbacks keep delivery from being lost outright when no agent is ever
 * learned: the next admitted prompt for the session flushes a
 * still-pending one best-known, and so does a context event whose
 * trailing user message shows the conversation has moved past it.
 *
 * Child-session filtering: none, deliberately — the context-hook
 * emulation never filtered child sessions either, and every consumer
 * gates itself (e.g. `shouldManageSession`).
 */
export function createSessionPromptBridge(
  chatMessage: (input: V1ChatMessageInput, output: unknown) => Promise<void>,
  noteExternalPromptIntent?: (
    sessionID: string,
    messageID: string,
    ticket?: number,
  ) => unknown,
  noteExternalSelection?: ForegroundFallbackManager['noteV2ExternalSelection'],
  stampExternalPrompt?: ForegroundFallbackManager['stampV2ExternalPrompt'],
): V2SessionPromptBridge {
  const preparing = new Map<
    string,
    { count: number; ticket?: number; handled?: true; finish?: () => void }
  >();
  /** Last admitted messageID per session (once-per-admission dedupe). */
  const seenAdmissions = new Map<
    string,
    { messageID: string; ticket?: number }
  >();
  /** Latest known agent/model per session (learned from context). */
  const sessionState = new Map<
    string,
    {
      agent?: string;
      model?: { providerID: string; modelID: string; variant?: string };
    }
  >();
  /** First admitted prompt per session, deferred until the agent is
   * learned from a context event (bounded: one per session). */
  const pendingPrompts = new Map<
    string,
    { input: V1ChatMessageInput; ticket?: number }
  >();

  async function deliver(
    label: string,
    input: V1ChatMessageInput,
  ): Promise<void> {
    try {
      await chatMessage(input, undefined);
    } catch (err) {
      log(`[v2] ${label} chat.message bridge failed`, String(err));
    }
  }

  return {
    observePromptIntent(event) {
      if (!noteExternalPromptIntent) return;
      if (!event || typeof event !== 'object') return;
      const sessionID = event.sessionID;
      const messageID = event.messageID;
      if (typeof sessionID !== 'string' || !sessionID) return;
      if (typeof messageID !== 'string' || !messageID) return;

      const internalMetadata =
        isRecord(event.metadata) &&
        event.metadata[INTERNAL_INITIATOR_METADATA_KEY] === true;
      const promptText =
        isRecord(event.prompt) && typeof event.prompt.text === 'string'
          ? event.prompt.text
          : '';
      const internalMarker = promptText.includes(
        SLIM_INTERNAL_INITIATOR_MARKER,
      );

      // Only metadata proves a Slim admission; marker text alone (which a
      // user can paste) skips the fence without widening the registry.
      if (internalMetadata) recordInternalAdmission(sessionID, messageID);
      if (internalMetadata || (internalMarker && !stampExternalPrompt)) return;

      if (isInternalAdmission(sessionID, messageID)) {
        return;
      }

      const key = JSON.stringify([sessionID, messageID]);
      let slot = preparing.get(key);
      const ticket = stampExternalPrompt?.(event, slot?.ticket);
      if (!slot) {
        slot = { count: 0, ticket };
        preparing.set(key, slot);
        try {
          const finish = internalMarker
            ? undefined
            : noteExternalPromptIntent(sessionID, messageID, ticket);
          if (typeof finish === 'function')
            slot.finish = () => {
              finish();
            };
        } catch (err) {
          log('[v2] external prompt intent observer failed', String(err));
        }
      }
      slot.count++;
      return () => {
        if (--slot.count === 0) {
          preparing.delete(key);
          slot.finish?.();
        }
      };
    },

    forgetCancelledAdmission({ sessionID, messageID, ticket }) {
      const seen = seenAdmissions.get(sessionID);
      if (seen?.messageID === messageID && seen.ticket === ticket)
        seenAdmissions.delete(sessionID);
      const pending = pendingPrompts.get(sessionID);
      if (pending?.input.messageID === messageID && pending.ticket === ticket)
        pendingPrompts.delete(sessionID);
    },

    async handlePrompt(event) {
      if (!event || typeof event !== 'object') return;
      const sessionID = event.sessionID;
      const messageID = event.messageID;
      if (typeof sessionID !== 'string' || !sessionID) return;
      if (typeof messageID !== 'string' || !messageID) return;
      const state = sessionState.get(sessionID);
      const prompt: Record<string, unknown> = isRecord(event.prompt)
        ? event.prompt
        : {};
      // Internal-initiator admissions (v2 orchestrator-wake queue prompts)
      // arrive as prompt `metadata` — the part metadata cannot survive the
      // text-only v2 translation (see client-shim). Restore it onto the
      // text part so isInternalInitiatorPart consumers classify the
      // admission as internal (wake admissions must not rearm the
      // no-progress cap or clear wake timers as user activity would).
      const internalInitiator =
        isRecord(event.metadata) &&
        event.metadata[INTERNAL_INITIATOR_METADATA_KEY] === true;
      // Record the admission for the chat-headers bridge: prompt-path
      // internal admissions keep their metadata on the transcript user
      // message (and thus the context-event envelope), but recording here
      // covers hosts that strip envelope metadata.
      if (internalInitiator) {
        recordInternalAdmission(sessionID, messageID);
      }
      const slot = preparing.get(JSON.stringify([sessionID, messageID]));
      if (slot?.handled) return;
      if (slot) slot.handled = true;
      // Rebuild the v1 parts view: observeChatMessage gates on a
      // non-synthetic text/file part being present.
      const parts: Array<Record<string, unknown>> = [];
      if (typeof prompt.text === 'string' && prompt.text) {
        parts.push(
          internalInitiator
            ? {
                type: 'text',
                text: prompt.text,
                synthetic: true,
                metadata: { [INTERNAL_INITIATOR_METADATA_KEY]: true },
              }
            : { type: 'text', text: prompt.text },
        );
      }
      if (Array.isArray(prompt.files)) {
        for (const file of prompt.files) {
          if (isRecord(file)) parts.push({ type: 'file', ...file });
        }
      }
      const ticket =
        !isInternalAdmission(sessionID, messageID) &&
        !isInternalSynthetic(sessionID, messageID)
          ? stampExternalPrompt?.(event, slot?.ticket)
          : undefined;
      const seen = seenAdmissions.get(sessionID);
      if (seen?.messageID === messageID && seen.ticket === ticket) return;
      const admission = { messageID, ticket };
      seenAdmissions.set(sessionID, admission);
      pruneSessionMap(seenAdmissions);
      const input: V1ChatMessageInput = {
        sessionID,
        messageID,
        ...(noteExternalSelection ? { v2Admission: true } : {}),
        ...(state?.agent ? { agent: state.agent } : {}),
        ...(state?.model ? { model: state.model } : {}),
        ...(parts.length > 0 ? { parts } : {}),
      };
      if (state?.agent) {
        await deliver('prompt-hook', input);
        return;
      }
      // Agent not yet learned: forwarding now would be dropped by every
      // v1 consumer (see the first-admission deferral note above). Latch
      // the prompt; the first agent-bearing context event flushes it with
      // the agent attached. Bounded fallback: a still-pending prompt is
      // flushed best-known when the next admission arrives, so delivery
      // is deferred, never lost.
      const pending = pendingPrompts.get(sessionID);
      if (pending) {
        pendingPrompts.delete(sessionID);
        await deliver('prompt-hook', pending.input);
      }
      if (seenAdmissions.get(sessionID) !== admission) return;
      pendingPrompts.set(sessionID, { input, ticket });
      pruneSessionMap(pendingPrompts);
    },

    async observeContext(event) {
      if (!event || typeof event !== 'object') return;
      const sessionID = event.sessionID;
      if (typeof sessionID !== 'string' || !sessionID) return;
      const agent =
        typeof event.agent === 'string' && event.agent
          ? event.agent
          : undefined;
      const model = v1ModelFromContext(event.model);
      const previous = sessionState.get(sessionID);
      const unchanged =
        !!previous &&
        previous.agent === agent &&
        ((previous.model === undefined && model === undefined) ||
          (previous.model !== undefined &&
            model !== undefined &&
            previous.model.providerID === model.providerID &&
            previous.model.modelID === model.modelID &&
            previous.model.variant === model.variant));
      if (!unchanged) {
        sessionState.set(sessionID, {
          ...(agent ? { agent } : {}),
          ...(model ? { model } : {}),
        });
        pruneSessionMap(sessionState);
      }
      const trailing = trailingUserMessage(event.messages);
      const trailingId = trailing?.id;
      if (model) noteExternalSelection?.(sessionID, event.messages, model);
      const pending = pendingPrompts.get(sessionID);
      if (pending) {
        if (agent && previous?.agent !== agent) {
          // Agent newly learned: flush the deferred first admission with
          // the agent attached — one delivery carrying parts + agent
          // together, so the v1 chat.message handler registers the
          // session agent BEFORE its consumers gate on it. This flush
          // supersedes the no-parts state forward below (same trailing
          // messageID, strictly more information).
          pendingPrompts.delete(sessionID);
          await deliver('agent-discovery', {
            ...pending.input,
            agent,
            ...(model ? { model } : {}),
          });
          return;
        }
        if (trailingId && trailingId !== pending.input.messageID) {
          // The conversation moved past the pending admission without the
          // agent ever being learned (e.g. a synthetic/compaction request
          // followed): flush best-known so the delivery is not lost.
          pendingPrompts.delete(sessionID);
          await deliver('agent-discovery', pending.input);
        }
      }
      if (unchanged) return; // nothing newly learned — once-per-admission fidelity holds
      await deliver('agent-discovery', {
        sessionID,
        ...(agent ? { agent } : {}),
        ...(model ? { model } : {}),
        ...(trailingId ? { messageID: trailingId } : {}),
        ...(noteExternalSelection ? { v2Admission: true } : {}),
      });
    },

    agentForSession(sessionID) {
      return sessionState.get(sessionID)?.agent;
    },

    modelForSession(sessionID) {
      const model = sessionState.get(sessionID)?.model;
      return model
        ? {
            providerID: model.providerID,
            id: model.modelID,
            ...(model.variant ? { variant: model.variant } : {}),
          }
        : undefined;
    },
  };
}

/** The v2→v1 tool.execute bridge pair produced by
 * `createToolExecuteBridges`. */
export interface V2ToolBridgeEvents {
  beforeBridge: (
    event: Record<string, unknown> & { input: unknown },
  ) => Promise<void>;
  afterBridge: (
    event: Record<string, unknown> & { result?: unknown },
  ) => Promise<void>;
}

function textContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value
    .filter(isRecord)
    .filter((part) => part.type === 'text')
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join('');
}

function renderOutput(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  try {
    const serialized = JSON.stringify(value);
    return serialized ?? String(value);
  } catch {
    return String(value);
  }
}

function causeTextOf(error: Record<string, unknown>): string {
  if (error._tag !== 'Tool.Error' || error.error === undefined) return '';
  return error.error instanceof Error
    ? errorTextOf(error.error)
    : String(error.error);
}

/** Model-visible text from a v2 execute.after error, unwrapping tool causes. */
function errorTextOf(error: unknown): string {
  if (isRecord(error)) {
    const cause = causeTextOf(error);
    if (cause) return cause;
  }
  if (typeof error === 'string') return error;
  if (isRecord(error) && typeof error.message === 'string') {
    return error.message;
  }
  return renderOutput(error);
}

/**
 * Copy a v1 after-hook's string output back into v2 without changing the
 * representation chosen by the v2 tool. In particular, image/file parts
 * must survive a v1 hook which can only see the concatenated text output.
 */
function updateToolResultContent(
  original: unknown,
  originalText: string,
  updated: unknown,
): unknown {
  const text = typeof updated === 'string' ? updated : renderOutput(updated);
  if (typeof original === 'string') return text;
  if (!Array.isArray(original)) return updated;

  // The common after-hook mutation appends a warning. Put only the suffix on
  // the last text part so mixed content keeps its original ordering.
  if (text.startsWith(originalText) && text.length > originalText.length) {
    const suffix = text.slice(originalText.length);
    for (let index = original.length - 1; index >= 0; index -= 1) {
      const part = original[index];
      if (isRecord(part) && part.type === 'text') {
        return original.map((entry, entryIndex) =>
          entryIndex === index
            ? { ...part, text: `${part.text ?? ''}${suffix}` }
            : entry,
        );
      }
    }
  }

  let replacedTextPart = false;
  const content = original.map((part) => {
    if (!isRecord(part) || part.type !== 'text') return part;
    if (replacedTextPart) return { ...part, text: '' };
    replacedTextPart = true;
    return { ...part, text };
  });
  if (!replacedTextPart && text !== '') {
    content.push({ type: 'text', text });
  }
  return content;
}

/** Build the tool.execute.before/after v2→v1 bridges, including the
 * `subagent`→`task` delegation normalization. Exported for tests. */
export function createToolExecuteBridges(
  before:
    | ((
        i: { tool: string; sessionID: string; callID: string },
        o: { args: unknown },
      ) => Promise<void>)
    | undefined,
  after: ((i: unknown, o: unknown) => Promise<void>) | undefined,
  resolveDelegatedModel?: (input: {
    agentType: string;
    parentSessionID: string;
    callID: string;
    args: Record<string, unknown>;
  }) => string | undefined | Promise<string | undefined>,
): V2ToolBridgeEvents {
  const beforeBridge = async (
    event: Record<string, unknown> & { input: unknown },
  ): Promise<void> => {
    if (!before) return;
    const e = event as unknown as V2ToolBeforeEvent;
    const isDelegation = e.tool.toLowerCase() === 'subagent';
    const argsView = isDelegation
      ? subagentArgsToV1(e.input)
      : { ...(e.input as object) };
    if (
      isDelegation &&
      resolveDelegatedModel &&
      isRecord(argsView) &&
      // A continuation may omit the agent; it still needs the admission the
      // session-preset wrapper consumes, or the wrapped executor throws.
      (typeof argsView.subagent_type === 'string' ||
        typeof argsView.task_id === 'string')
    ) {
      const model = await resolveDelegatedModel({
        agentType:
          typeof argsView.subagent_type === 'string'
            ? argsView.subagent_type
            : '',
        parentSessionID: e.sessionID,
        callID: e.id,
        args: argsView,
      });
      if (model && typeof argsView.model !== 'string') argsView.model = model;
    }
    const out: { args: unknown } = { args: argsView };
    // Rethrow: the host must reject a call that a shared tool guard refuses.
    await before(
      { tool: toolNameToV1(e.tool), sessionID: e.sessionID, callID: e.id },
      out,
    );
    // Hooks like apply-patch replace output.args with recovered/normalized
    // arguments; write back (translated back to v2 names for delegation)
    // so v2 executes the repaired input instead of the original.
    e.input = isDelegation
      ? v1ArgsToSubagent(out.args as Record<string, unknown>)
      : out.args;
  };

  const afterBridge = async (
    event: Record<string, unknown> & { result?: unknown },
  ): Promise<void> => {
    if (!after) return;
    const e = event as unknown as V2ToolAfterEvent;
    const isDelegation = e.tool.toLowerCase() === 'subagent';
    // v2 execute.after is status-discriminated: `completed` → mutable
    // result; `error` → `error` payload (result may be absent or stale).
    // Absent status (defensive null-safety) keeps the completed path.
    // On error, synthesize v1 output from the failure message and return
    // after-hook changes through the failure, not a stale result.
    const errored = e.status === 'error';
    // Map v2 Tool.Result.content (string | Content[]) -> v1 output.output
    // string so shared after-hooks can inspect tool errors without owning
    // the native task result or lifecycle.
    const result = e.result as
      | {
          content?: unknown;
          output?: unknown;
          metadata?: Record<string, unknown>;
        }
      | undefined;
    const rawContent = result?.content;
    const hasRenderableContent =
      result !== undefined &&
      (typeof rawContent === 'string' ||
        (Array.isArray(rawContent) && rawContent.length > 0));
    const rawOutput = result?.output;
    const content = errored
      ? errorTextOf(e.error)
      : hasRenderableContent
        ? textContent(rawContent)
        : renderOutput(rawOutput);
    const originalMetadata = result?.metadata;
    const initialTitle =
      isRecord(result?.metadata) && typeof result.metadata.title === 'string'
        ? result.metadata.title
        : '';
    const output: {
      output: unknown;
      title: string;
      metadata: Record<string, unknown>;
    } = {
      output: content,
      title: initialTitle,
      metadata: isRecord(originalMetadata) ? originalMetadata : {},
    };
    await after(
      {
        tool: toolNameToV1(e.tool),
        sessionID: e.sessionID,
        callID: e.id,
        status: e.status,
        args: isDelegation ? subagentArgsToV1(e.input) : e.input,
      },
      output,
    );

    const updatedText =
      typeof output.output === 'string'
        ? output.output
        : renderOutput(output.output);
    if (errored) {
      if (updatedText !== content && isRecord(e.error)) {
        if (causeTextOf(e.error))
          e.error.error = new Error(updatedText, { cause: e.error.error });
        else e.error.message = updatedText;
      }
      return;
    }
    if (result) {
      if (updatedText !== content) {
        if (hasRenderableContent) {
          result.content = updateToolResultContent(
            rawContent,
            content,
            output.output,
          );
        } else if (Object.hasOwn(result, 'output')) {
          // Keep output as the machine-readable value. The hook's transformed
          // text belongs in the model-visible content field.
          result.content = updatedText;
        }
      }
      const metadataChanged =
        isRecord(output.metadata) &&
        output.metadata !== originalMetadata &&
        (isRecord(originalMetadata) || Object.keys(output.metadata).length > 0);
      if (metadataChanged) {
        result.metadata = output.metadata;
      }
      if (output.title !== initialTitle) {
        result.metadata = {
          ...(isRecord(result.metadata) ? result.metadata : {}),
          title: output.title,
        };
      }
    }
  };

  return { beforeBridge, afterBridge };
}

/** v1 McpConfig → v2 Mcp.ServerConfig（字段几乎同构；仅剔除 undefined）。 */
export function adaptMcpServer(v1: McpConfig): Record<string, unknown> {
  const out: Record<string, unknown> = { type: v1.type };
  if (v1.type === 'remote') {
    out.url = v1.url;
    if (v1.headers) out.headers = v1.headers;
    if (v1.oauth === false) out.oauth = false;
  } else {
    out.command = v1.command;
    if (v1.environment) out.environment = v1.environment;
  }
  return out;
}

/** OpenCode 2.3 always runs subagents in the background and reports every
 * child idle period. Older v2 hosts would silently lose refusal recovery,
 * so fail before registering anything when the version is parseable. */
function assertSupportedV2Host(ctx: V2Context): void {
  const rawVersion = ctx?.app?.version;
  const version =
    typeof rawVersion === 'string' ? parseOpenCodeVersion(rawVersion) : null;
  const classification = classifyOpenCodeVersion(
    typeof rawVersion === 'string' ? rawVersion : '',
  );
  if (classification === 'unknown') {
    log('[v2] host version is preview or not semver; skipping minimum check', {
      version: rawVersion,
    });
    return;
  }
  if (classification === 'unsupported') {
    throw new Error(
      `OpenCode ${version} is unsupported: oh-my-opencode-slim requires OpenCode ${MINIMUM_OPENCODE_VERSION} or newer. Update with npm install -g @opencode/cli@latest.`,
    );
  }
}

export function createV2Setup(): (ctx: V2Context) => Promise<V2Cleanup> {
  return async (ctx: V2Context): Promise<V2Cleanup> => {
    let retireSessionPresets: (() => Promise<void>) | undefined;
    initLogger();
    // First logged line: identify the build that produced every following
    // log entry (logging-only — build info never enters prompt payloads).
    log('[v2] build info', getBuildInfo());
    // The v1 factory returns an empty hook object when disabled. Stop here
    // instead of continuing through v2 bridge setup, which requires the
    // registry bridge that only an enabled factory creates.
    if (isPluginDisabledByEnv()) {
      log('[v2] setup skipped: disabled by OH_MY_OPENCODE_SLIM_DISABLE');
      return async () => {};
    }
    assertSupportedV2Host(ctx);
    // Capability guard: some hosts load this same `setup` with a reduced or
    // TUI-side context where agent/tool/session/event domains are missing.
    // Skip registration instead of crashing the host (and retry-storming).
    if (!ctx || typeof ctx.agent?.transform !== 'function') {
      log(
        '[v2] setup skipped: host context lacks agent.transform (TUI-side or reduced host)',
      );
      return async () => {};
    }
    // A registration-only context cannot run the server plugin.
    if (!ctx.tool && !ctx.session && !ctx.event) {
      log('[v2] setup skipped: registration-only embedded context');
      return async () => {};
    }
    // Directory/location resolution lives in the shim now (single source);
    // setup still needs the directory for config loading and tool adapters.
    const directory = resolveV2Directory(ctx);
    // Validate the host-specific config before claiming a location or wiring
    // any registration. Unsupported positive limits must fail setup, not degrade.
    const startupConfigSnapshot = readPluginConfigSnapshot(directory);
    const preFlightConfig = startupConfigSnapshot.config;
    const featureGates = resolveFeatureGates(preFlightConfig);
    const presetRoutingEnabled = featureGates.presetRouting;

    log('[v2] setup invoked', {
      app: ctx.app,
      cwd: process.cwd(),
      directory,
    });

    // Reload generations: rearm the one-time degradation warning latches
    // BEFORE any bridge of this generation can fire them — module-level
    // state survives instance disposal inside one process.
    resetV2GenerationWarnings();

    // Directory scope (multi-instance): the host loads this plugin once per
    // location and broadcasts every event to every instance in the process.
    // Process only this location's events; unresolved events fall through.
    const eventDirectoryScope = createEventDirectoryScope(directory);
    const disposers: Array<() => Promise<void> | void> = [];
    let generationDisposed = false;
    let stopPermissionPromptAdmission: (() => Promise<void>) | undefined;
    let stopPermissionEventIntake: (() => Promise<void>) | undefined;
    let v1Hooks: Record<string, unknown> | undefined;
    let registryBridge: RegistryFactoryBridge | undefined;

    const boundedPermissionStop = (
      stop: () => Promise<void> | void,
      message: string,
    ): (() => Promise<void>) => {
      let stopping: Promise<void> | undefined;
      return () => {
        if (stopping) return stopping;
        stopping = withTimeout(
          Promise.resolve().then(stop),
          PERMISSION_RULES_OPERATION_TIMEOUT_MS,
          message,
        );
        return stopping;
      };
    };

    const defaultAgent = async () =>
      (await listHostAgents(ctx.agent)).find(isVisiblePrimary)?.id;
    try {
      log('[v2] importing v1 factory...');
      // Capability probe: the v2 model registry (`ctx.model`) resolves the
      // catalog ⊕ config view the host itself uses for media gating. Powers
      // capability-aware image routing; hosts without the domain keep the
      // conservative default.
      const modelDomain = (ctx as V2Context).model?.list
        ? (ctx as V2Context).model
        : undefined;
      log('[v2] ctx.model', { available: Boolean(modelDomain) });
      const pluginInput = {
        ...buildPluginInput(ctx, {
          ...(modelDomain ? { modelDomain } : {}),
          ...(typeof ctx.agent?.list === 'function'
            ? { resolveDefaultAgent: defaultAgent }
            : {}),
        }),
        pluginConfigSnapshot: startupConfigSnapshot,
      };
      log('[v2] calling OhMyOpenCodeLite...');
      v1Hooks = (await OhMyOpenCodeLite(
        pluginInput as never,
      )) as unknown as Record<string, unknown>;
      registryBridge = v1Hooks.registryBridge as RegistryFactoryBridge;
      log('[v2] v1 factory initialized', {
        agents: Object.keys((v1Hooks as { agent?: object }).agent ?? {}).length,
        tools: Object.keys((v1Hooks as { tool?: object }).tool ?? {}).length,
      });
    } catch (err) {
      log('[v2] FATAL: v1 factory init failed', String(err));
      console.error('[oh-my-opencode-slim][v2] factory init failed:', err);
      eventDirectoryScope.release();
      throw err;
    }

    if (!v1Hooks) {
      eventDirectoryScope.release();
      throw new Error('v1 factory returned no plugin hooks');
    }

    // Fail-loud unwinding: session hooks register
    // unconditionally, so any throw from here through the return below
    // must not leak the resources setup already registered (transforms,
    // hooks, the interview bridge, v1 resources). Run the saved
    // disposers LIFO — most recent registration first — each in its own
    // try/catch so a failing disposer cannot mask the original error,
    // then the v1 dispose hook best-effort, then rethrow the original
    // error unchanged. The success path's returned cleanup keeps its
    // own semantics.
    try {
      const pluginConfig = startupConfigSnapshot.config;
      const interviewConfig = InterviewConfigSchema.parse(
        pluginConfig.interview ?? {},
      );
      const disabledCommands = new Set(pluginConfig.disabled_commands ?? []);
      const interviewCommandEnabled = isCommandEnabled('interview', {
        disabledCommands,
      });
      const implementCommandEnabled = isCommandEnabled('implement', {
        disabledCommands,
      });
      // Master switches share the validated startup snapshot; the parsed
      // interview config still supplies the bridge's own options.
      const interviewEnabled = featureGates.interview;
      const sidebarEnabled = featureGates.sidebar;
      const sidebarState = sidebarEnabled
        ? await import('../tui-state')
        : undefined;
      const liveRefreshEnabled = featureGates.liveConfigRefresh;
      log('[v2] feature switches', {
        backgroundJobsMode: featureGates.backgroundJobsMode,
        interview: featureGates.interview,
        sidebar: featureGates.sidebar,
        liveConfigRefresh: featureGates.liveConfigRefresh,
        updateChecker: featureGates.updateChecker,
      });
      const batchEvent = <T>(operation: () => Promise<T>): Promise<T> =>
        sidebarState
          ? sidebarState.withTuiSnapshotBatch(operation)
          : operation();
      let interviewBridge: V2InterviewBridge | undefined;
      if (interviewEnabled) {
        const { createV2InterviewBridge } = await import('./interview-bridge');
        interviewBridge = createV2InterviewBridge(ctx, interviewConfig, {
          commandEnabled: interviewCommandEnabled,
          implementEnabled: implementCommandEnabled,
          refusalOutcome: v1Hooks[
            'v2.pendingRefusalOutcome'
          ] as ForegroundFallbackManager['pendingRefusalOutcome'],
        });
      }
      if (interviewBridge) disposers.push(() => interviewBridge.dispose());
      // Point the submit tool at the bridge service, which owns the live
      // transcript and active interviews. With interviews disabled there is
      // no bridge service to hand over.
      if (interviewBridge) {
        (
          v1Hooks as {
            'v2.setInterviewService'?: (service: unknown) => void;
          }
        )['v2.setInterviewService']?.(interviewBridge.service);
      }

      // Commands do not depend on agent finalization or host state.
      let finalizedRegistry:
        | ReturnType<RegistryFactoryBridge['requireRegistry']>
        | undefined;
      let permissionSnapshotReady = false;
      let permissionSnapshotFailure: Error | undefined;
      let resolvePermissionSnapshotReady!: () => void;
      const permissionSnapshotReadiness = new Promise<void>((resolve) => {
        resolvePermissionSnapshotReady = resolve;
      });
      let pendingAgentDraft: V2AgentDraft | undefined;
      let pendingMarketplaceLeaseRetry: Promise<void> | undefined;
      const marketplaceLeaseAbort = new AbortController();
      disposers.push(() => marketplaceLeaseAbort.abort());
      // An agent pass that ended before the MCP snapshot existed: our agents
      // were added to it afterwards, missing later host transforms.
      let agentPassDeferred = false;
      let agentRebuild: Promise<unknown> | undefined;
      let nativeAgentSnapshot:
        | {
            agents: Record<string, Record<string, unknown>>;
            permissions: Record<string, V2PermissionRule[]>;
          }
        | undefined;
      let permissionRulesBridgeEnabled = false;
      const pluginAgents = new Set<string>();
      // Startup request settings per agent. Primaries apply these in every
      // routing mode (a captured child profile supersedes them); `off` has no
      // profiles, so every agent applies its own static settings.
      const staticRequestOptions = new Map<
        string,
        { options: Record<string, unknown>; temperature?: number }
      >();
      let marketplaceAgentsRequirePromptPolicy = false;
      let permissionRulesBridge:
        | ReturnType<typeof createPermissionRulesBridge>
        | undefined;
      let synthCommands:
        | Record<string, { template?: string; description?: string }>
        | undefined;
      if (!registryBridge)
        throw new Error('v1 factory registry bridge is unavailable');
      if (registryBridge.hasSelectedMarketplaceAgents && !ctx.session) {
        throw new Error(
          'Marketplace agents require session model request hooks',
        );
      }
      registryBridge.setMarketplaceSkillReader(async () => {
        if (typeof ctx.skill?.list !== 'function') {
          throw new Error('Native skill inventory unavailable');
        }
        return skillIdsFromResponse(await ctx.skill.list(), 'id');
      });
      const configCommands: Record<string, unknown> = {};
      registryBridge.prepareCommands(configCommands);
      const command = configCommands.command as
        | Record<string, { template?: string; description?: string }>
        | undefined;
      if (command) synthCommands = command;

      // Read configured namespaces from the MCP transform draft, before
      // finalizing agent permissions. `mcp.list()` would describe live
      // connections, not the configured namespace inventory.
      const mcps = (v1Hooks.mcp ?? {}) as Record<string, McpConfig>;
      let hostMcpSnapshot: Record<string, unknown> | undefined;

      const finalizeAgentDraft = (draft: V2AgentDraft) => {
        if (permissionSnapshotFailure) return;
        if (
          hostMcpSnapshot === undefined ||
          nativeAgentSnapshot === undefined
        ) {
          return;
        }
        // Consume before applying: MCP replays must not reuse this editor.
        pendingAgentDraft = undefined;
        if (pendingMarketplaceLeaseRetry && !finalizedRegistry) return;
        const agentSnapshot = nativeAgentSnapshot;
        const mcpSnapshot = hostMcpSnapshot;
        let registry: ReturnType<RegistryFactoryBridge['requireRegistry']>;
        try {
          registry =
            finalizedRegistry ??
            withImmediateMarketplaceLeases(() =>
              registryBridge.finalize(
                { agent: agentSnapshot.agents, mcp: mcpSnapshot },
                agentSnapshot.permissions,
              ),
            );
        } catch (error) {
          if (!(error instanceof MarketplaceBusyError)) throw error;
          agentPassDeferred = true;
          if (typeof ctx.agent?.reload !== 'function') {
            throw new Error(
              'Marketplace registry needs agent reload after a busy lease',
            );
          }
          pendingMarketplaceLeaseRetry = retryMarketplaceLeases(
            () =>
              registryBridge.finalize(
                { agent: agentSnapshot.agents, mcp: mcpSnapshot },
                agentSnapshot.permissions,
              ),
            marketplaceLeaseAbort.signal,
          )
            .then((result) => {
              if (generationDisposed) return;
              finalizedRegistry = result;
              requestAgentRebuild();
            })
            .catch((cause) => {
              if (generationDisposed) return;
              permissionSnapshotFailure =
                cause instanceof Error ? cause : new Error(String(cause));
              resolvePermissionSnapshotReady();
            });
          return;
        }
        finalizedRegistry = registry;
        marketplaceAgentsRequirePromptPolicy =
          registry.marketplaceAgentNames.length > 0;
        // Deferred agent finalization is the first point where marketplace
        // agents are known. Latch capability failures for the readiness barrier.
        if (
          registry.marketplaceAgentNames.length &&
          typeof ctx.session?.update !== 'function'
        ) {
          permissionSnapshotFailure = new Error(
            'Marketplace agents require ctx.session.update to enforce child permission ceilings',
          );
          resolvePermissionSnapshotReady();
          return;
        }
        const resolvedAgents = registry.getSdkAgentProjection() as Record<
          string,
          Record<string, unknown>
        >;
        pluginAgents.clear();
        for (const name of Object.keys(resolvedAgents)) pluginAgents.add(name);
        if (permissionRulesBridge) {
          permissionRulesBridge.refreshPluginAgents();
        }
        for (const [name, cfg] of Object.entries(resolvedAgents)) {
          if (
            !registry.agentNames.includes(name) &&
            !Object.hasOwn(registry.identities, name)
          )
            continue;
          if (
            (cfg.mode === 'primary' || !presetRoutingEnabled) &&
            (isRecord(cfg.options) || typeof cfg.temperature === 'number')
          ) {
            staticRequestOptions.set(name, {
              options: isRecord(cfg.options) ? { ...cfg.options } : {},
              ...(typeof cfg.temperature === 'number'
                ? { temperature: cfg.temperature }
                : {}),
            });
          }
          applyAgentToDraft(
            draft,
            name,
            cfg,
            registry.nativePolicies[name]?.rules,
          );
        }
        if (
          preFlightConfig.setDefaultAgent !== false &&
          resolvedAgents.orchestrator
        ) {
          try {
            draft.default(registry.identities.orchestrator ?? 'orchestrator');
          } catch {
            /* default() optional */
          }
        }
        // Finalization publishes the startup sidebar identity snapshot.
        // Refresh reads the same frozen registry identity table.
        if (sidebarEnabled) {
          sidebarState?.recordTuiAgentDisplayNames(
            sidebarState.collectAgentDisplayNames(registry.identities),
            directory,
          );
        }
        // Log inside finalization because the transform await only confirms
        // registration; the callback may not have run yet.
        log('[v2] agents registered', {
          count: Object.keys(resolvedAgents).length,
        });
        permissionSnapshotReady = true;
        resolvePermissionSnapshotReady();
      };
      // The host rebuilds agents by running every transform in order; its
      // config transform (global and per-agent permissions) runs after ours.
      // When our agents were added to a pass that already finished, they
      // missed those rules (#1374). Rebuild once so they exist in-pass.
      const requestAgentRebuild = () => {
        if (typeof ctx.agent?.reload !== 'function') return;
        agentRebuild = Promise.resolve()
          .then(() => (generationDisposed ? undefined : ctx.agent.reload()))
          .catch((err) => {
            log(
              '[v2] agent rebuild after deferred finalization failed',
              String(err),
            );
            if (!permissionSnapshotReady && !generationDisposed) {
              permissionSnapshotFailure =
                err instanceof Error ? err : new Error(String(err));
              resolvePermissionSnapshotReady();
            }
          });
      };
      const captureAgentDraft = (draft: V2AgentDraft) => {
        if (permissionSnapshotFailure) {
          if (generationDisposed) {
            throw new Error(
              'Agent transform callback belongs to a retired generation',
            );
          }
          return;
        }
        if (featureGates.replaceBuiltinSubagents) {
          removeHostBuiltinSubagents(draft, directory);
        }
        pendingAgentDraft = draft;
        try {
          if (nativeAgentSnapshot === undefined) {
            const nativeByAgent: Record<string, V2PermissionRule[]> = {};
            const hostAgents: Record<string, Record<string, unknown>> = {};
            const listedAgents = draft.list();
            if (!Array.isArray(listedAgents)) {
              throw new Error('agent transform did not expose a native list');
            }
            for (const listed of listedAgents) {
              const name = typeof listed.id === 'string' ? listed.id : '';
              if (!name) continue;
              const native = draft.get(name) ?? listed;
              // `permissions` is optional in the host type surface: absent
              // means "no native rule overrides", not a fatal condition.
              // Only a malformed non-array value latches a failure (surfaced
              // at prompt time with its cause, never a silent setup death).
              if (
                native.permissions !== undefined &&
                !Array.isArray(native.permissions)
              ) {
                throw new Error(
                  `Native agent '${name}' exposed a malformed permissions field`,
                );
              }
              const snapshot = snapshotNativeAgentForRegistry(native);
              hostAgents[name] = snapshot.config;
              nativeByAgent[name] = snapshot.permissions;
            }
            nativeAgentSnapshot = {
              agents: hostAgents,
              permissions: nativeByAgent,
            };
          }
          finalizeAgentDraft(draft);
          agentPassDeferred = !permissionSnapshotReady;
        } catch (error) {
          if (generationDisposed) throw error;
          log('[v2] agent finalization failed', String(error));
          permissionSnapshotFailure =
            error instanceof Error ? error : new Error(String(error));
          resolvePermissionSnapshotReady();
        }
      };
      try {
        if (typeof ctx.mcp?.transform !== 'function') {
          throw new Error('ctx.mcp.transform is unavailable');
        }
        const reg = await ctx.mcp.transform((draft) => {
          const configured = draft.list();
          if (!Array.isArray(configured)) {
            throw new Error('MCP configuration draft returned no inventory');
          }
          hostMcpSnapshot = Object.fromEntries(configured);
          for (const [name, config] of Object.entries(mcps)) {
            // User/host-configured namespaces own their key (issue #1290):
            // never inject a built-in over an existing entry.
            if (Object.hasOwn(hostMcpSnapshot, name)) continue;
            draft.set(name, adaptMcpServer(config));
          }
          if (pendingAgentDraft) finalizeAgentDraft(pendingAgentDraft);
          if (agentPassDeferred && permissionSnapshotReady) {
            agentPassDeferred = false;
            requestAgentRebuild();
          }
        });
        disposers.push(() => reg.dispose());
      } catch (err) {
        throw new Error(
          'Unable to snapshot configured MCP namespaces: this host cannot ' +
            'expose configured MCP namespaces; update to a supported v2 host',
          { cause: err },
        );
      }

      // ── Agents ──
      try {
        const reg = await ctx.agent.transform(captureAgentDraft);
        disposers.push(() => reg.dispose());
        if (permissionSnapshotFailure) {
          if (
            permissionSnapshotFailure.message.startsWith(
              'Marketplace agents require ctx.session.update',
            )
          ) {
            throw permissionSnapshotFailure;
          }
          throw new Error('Agent permission snapshot finalization failed', {
            cause: permissionSnapshotFailure,
          });
        }
      } catch (err) {
        registryBridge.retire();
        throw err;
      }
      permissionRulesBridgeEnabled = typeof ctx.session?.update === 'function';
      if (!permissionRulesBridgeEnabled && !permissionRulesUnavailableWarned) {
        permissionRulesUnavailableWarned = true;
        log(PERMISSION_RULES_UNAVAILABLE_WARNING);
      }

      // ── Runtime profiles + config-file watcher ──
      // Watches every config candidate (user + project, .json + .jsonc,
      // including not-yet-created files/directories). On a settled change the
      // v1 factory's `v2.refreshProfiles` hook re-reads the config and
      // resolves ONLY model/variant/temperature/options per agent, atomically
      // swapped here and projected to the sidebar through the existing
      // tui-state writer. Failure is honest: no swap, one logged cause.
      //
      // Static fallback uses finalized chains; keep refreshing for active
      // Marketplace candidates and live config without seeding unused views.
      let currentProfiles: V2AgentRuntimeProfiles = {};
      let registeredProfiles: V2AgentRuntimeProfiles = {};
      // Host model catalog cache for stale-pin invalidation (issue #1689).
      // Dropped on every profile refresh so a retired/added model is re-read.
      const modelCatalogCache: ModelImageCapabilityCache = {};
      let currentBundle: SessionTeamBundle | undefined;
      let currentBundleFallback = false;
      let profilesRegistry: typeof finalizedRegistry;
      const runtimeProfilesNeeded =
        presetRoutingEnabled ||
        sidebarEnabled ||
        ((liveRefreshEnabled || registryBridge.hasSelectedMarketplaceAgents) &&
          typeof v1Hooks['v2.session.retry'] === 'function');
      const factoryRefreshProfiles = v1Hooks['v2.refreshProfiles'] as
        | ((options?: {
            allowInvalidFallback?: boolean;
            presetName?: string;
            detached?: boolean;
            configSnapshot?: PluginConfigSnapshot;
          }) => Promise<
            | {
                ok: true;
                profiles: V2AgentRuntimeProfiles;
                bundle: SessionTeamBundle;
                fallback: boolean;
              }
            | { ok: false; reason: string }
          >)
        | undefined;
      const refreshProfiles = async (options?: {
        allowInvalidFallback?: boolean;
        configSnapshot?: PluginConfigSnapshot;
      }) => {
        const registryAtResolution = finalizedRegistry;
        if (!factoryRefreshProfiles)
          return { ok: false as const, reason: 'Runtime profiles unavailable' };
        const result = await factoryRefreshProfiles(options);
        if (result.ok) {
          modelCatalogCache.promise = undefined;
          const profiles = reconcileRuntimeProfileOptionKeys(
            currentProfiles,
            result.profiles,
          );
          currentBundle = { ...result.bundle, profiles };
          currentBundleFallback = result.fallback;
          profilesRegistry = registryAtResolution;
        } else {
          // A rejected refresh keeps the last-good bundle; default roots must
          // not adopt it while the live config is invalid.
          currentBundleFallback = true;
        }
        return result;
      };
      // ── Session presets (routing modes only) ──
      // `off` leaves delegation entirely native: no preset store, no KV
      // reads/writes, no RPC bundle and no server `/preset` command. The
      // preset module loads only when routing is enabled.
      let sessionPresets: SessionPresets | undefined;
      if (presetRoutingEnabled) {
        const { createSessionPresets } = await import('./session-presets');
        const presets = createSessionPresets({
          storage: ctx.storage,
          session: ctx.session,
          directory,
          current: () => {
            if (!currentBundle)
              throw new Error('Session team snapshot unavailable');
            return currentBundle;
          },
          currentIsFallback: () => currentBundleFallback,
          named: async (presetName) => {
            await withTimeout(
              permissionSnapshotReadiness,
              PERMISSION_RULES_OPERATION_TIMEOUT_MS,
              'Agent registry readiness timed out',
            );
            if (permissionSnapshotFailure) throw permissionSnapshotFailure;
            await ensureFinalizedProfiles();
            if (!factoryRefreshProfiles)
              throw new Error('Runtime profiles unavailable');
            const result = await factoryRefreshProfiles({
              presetName,
              detached: true,
            });
            if (!result.ok) throw new Error(result.reason);
            return {
              ...result.bundle,
              profiles: reconcileRuntimeProfileOptionKeys(
                registeredProfiles,
                result.profiles,
              ),
            };
          },
        });
        sessionPresets = presets;
        disposers.push(() => presets.dispose());
        retireSessionPresets = () => presets.dispose();
        const setSessionTeamResolver = v1Hooks['v2.setSessionTeamResolver'] as
          | ((
              resolver: (sessionID: string) => SessionTeamBundle | undefined,
            ) => void)
          | undefined;
        setSessionTeamResolver?.(
          (sessionID) => presets.peek(sessionID)?.bundle,
        );
        if (
          presets.available &&
          ctx.rpc?.register &&
          isCommandEnabled('preset', { disabledCommands })
        ) {
          const registration = await registerSessionPresetRpc(ctx.rpc, {
            read: ({ sessionID }) => presets.readState(sessionID),
            apply: ({ sessionID, presetName }, { signal }) =>
              presets.apply(sessionID, presetName, signal),
          });
          disposers.push(() => registration.dispose());
        }
      }
      try {
        if (
          typeof factoryRefreshProfiles === 'function' &&
          runtimeProfilesNeeded
        ) {
          // Startup has no last-good table. Seed from the loader's normal
          // fallback config so malformed input stays non-fatal, then make all
          // later watcher refreshes strict and retain this seed on failure.
          // The one-shot seed is unconditional: an explicit `/preset` write
          // must keep resolving even when the file watcher is disabled.
          const initial = await refreshProfiles({
            allowInvalidFallback: true,
            configSnapshot: startupConfigSnapshot,
          });
          if (!initial.ok) {
            throw new Error(initial.reason);
          }
          registeredProfiles = initial.profiles;
          currentProfiles = reconcileRuntimeProfileOptionKeys(
            {},
            initial.profiles,
          );
          if (liveRefreshEnabled) {
            const runner = createProfileRefreshRunner({
              refresh: refreshProfiles,
              apply: (profiles) => {
                currentProfiles = reconcileRuntimeProfileOptionKeys(
                  currentProfiles,
                  profiles,
                );
              },
            });
            const watch = watchPluginConfigFiles({
              directory,
              onChanged: (signal) => runner(signal),
            });
            disposers.push(() => watch.dispose());
          } else {
            log(
              '[v2] live config refresh disabled by config; profile reload needs a restart',
            );
          }
        } else {
          log('[v2] runtime profiles not seeded: no active profile consumer');
        }
      } catch (err) {
        log('[v2] config watcher registration failed', String(err));
      }
      // Deferred host transforms can finalize the roster/host overrides after
      // startup's first projection. Resolve that finalized inference baseline
      // once, before the first managed admission (never after root binding).
      let finalizedProfilesRefresh: Promise<void> | undefined;
      const ensureFinalizedProfiles = async () => {
        if (!runtimeProfilesNeeded) return;
        if (profilesRegistry === finalizedRegistry) return;
        finalizedProfilesRefresh ??= (async () => {
          const result = await refreshProfiles({ allowInvalidFallback: true });
          if (!result.ok) throw new Error(result.reason);
          registeredProfiles = result.profiles;
          currentProfiles = reconcileRuntimeProfileOptionKeys(
            currentProfiles,
            result.profiles,
          );
          profilesRegistry = finalizedRegistry;
        })();
        const refresh = finalizedProfilesRefresh;
        try {
          await refresh;
        } finally {
          if (finalizedProfilesRefresh === refresh)
            finalizedProfilesRefresh = undefined;
        }
      };

      // ── Tools ──
      try {
        const tools = (v1Hooks.tool ?? {}) as Record<
          string,
          Record<string, unknown>
        >;
        const toolEntries = Object.entries(tools);
        if (toolEntries.length > 0) {
          // Precompute JSON schemas from zod shapes (zod is bundled in v2 build).
          const zod = (await import('zod')) as unknown as {
            object?: (s: unknown) => unknown;
            toJSONSchema?: (s: unknown) => unknown;
          };
          const schemaFor = (def: Record<string, unknown>): unknown => {
            const args = def.args;
            if (!args || typeof args !== 'object') {
              return { type: 'object', properties: {} };
            }
            try {
              const obj = zod.object?.(args);
              if (zod.toJSONSchema && obj) return zod.toJSONSchema(obj);
            } catch {
              /* fall through */
            }
            return { type: 'object', properties: {} };
          };

          const reg = await ctx.tool.transform((draft) => {
            for (const [name, def] of toolEntries) {
              try {
                // adaptTool stamps `options: { codemode: false }` on every
                // registration (CodeMode opt-out) — without it v2's
                // Tool.snapshot() confines the tool to the `execute` tool's
                // JS runtime instead of the model-visible tool catalog.
                draft.add(
                  adaptTool(
                    name,
                    def,
                    directory,
                    schemaFor(def),
                    ctx.permission,
                    name === 'ast_grep_search' || name === 'ast_grep_replace'
                      ? ctx.session
                      : undefined,
                  ),
                );
              } catch (err) {
                log('[v2] tool adapt failed', { name, err: String(err) });
              }
            }
          });
          disposers.push(() => reg.dispose());
          log('[v2] tools registered', { count: toolEntries.length });
        }
      } catch (err) {
        log('[v2] tool.transform failed', String(err));
      }

      // Opt-in delegation policy lives in the native subagent tool
      // description. It registers independently of Slim task controls and
      // session-preset routing, which may both be off.
      if (pluginConfig.freshForIndependentWork) {
        try {
          const reg = await ctx.tool.transform((draft) => {
            draft.update(DELEGATION_TOOL_V2, (tool) => {
              tool.description = appendFreshDelegationPolicy(tool.description);
            });
          });
          disposers.push(() => reg.dispose());
          log('[v2] fresh delegation policy applied');
        } catch (err) {
          log('[v2] fresh delegation policy failed', String(err));
        }
      }

      log('[v2] mcp servers registered', { count: Object.keys(mcps).length });

      // ── Commands (deepwork / reflect slash commands) ──
      try {
        const entries = Object.entries(synthCommands ?? {});
        if (entries.length > 0) {
          const submitCommand = createSessionSubmit(ctx);
          const reg = await ctx.command.transform((draft) => {
            registerSynthCommands(draft, entries, submitCommand);
          });
          disposers.push(() => reg.dispose());
          log('[v2] commands registered', {
            // Includes `interview`, which the bridge registers below.
            count: entries.length,
          });
        }
      } catch (err) {
        log('[v2] command.transform failed', String(err));
      }

      // ── /preset (server-side, non-TUI clients; routing modes only) ──
      // Absent in `off`: no store backs it, so the command must not exist
      // (a no-store registration would only report failure).
      try {
        const presets = sessionPresets;
        if (
          presetRoutingEnabled &&
          presets &&
          isCommandEnabled('preset', { disabledCommands })
        ) {
          const reg = await ctx.command.transform((draft) => {
            if (typeof draft.add !== 'function') {
              log('[v2] command draft has no add', {
                name: PRESET_COMMAND_NAME,
              });
              return;
            }
            draft.add(
              createPresetCommand({
                directory,
                applyToSession: (sessionID: string, presetName: string) =>
                  presets.apply(sessionID, presetName),
                readSessionPreset: (sessionID: string) =>
                  presets.readState(sessionID),
              }),
            );
          });
          disposers.push(() => reg.dispose());
        }
      } catch (err) {
        log('[v2] preset command registration failed', String(err));
      }

      // `/interview` is a v2 command marker. The context bridge consumes the
      // rendered marker and delegates the actual behavior to the interview
      // service without expanding the global v2 client shim.
      // Skipped together with the bridge when the interview subsystem is
      // disabled: no marker registration exists to consume.
      if (interviewBridge) {
        try {
          const reg = await ctx.command.transform((draft) => {
            try {
              if (interviewCommandEnabled || implementCommandEnabled) {
                interviewBridge.registerCommand(draft);
              }
            } catch (err) {
              log('[v2] interview command adapt failed', String(err));
            }
          });
          disposers.push(() => reg.dispose());
        } catch (err) {
          log('[v2] interview command registration failed', String(err));
        }
      }

      // ── Bundled skills (ctx.skill.transform — in-process, never disk-copied) ──
      try {
        if (typeof ctx.skill?.transform === 'function') {
          const runtimePackageJson = getCurrentRuntimePackageJsonPath();
          if (!runtimePackageJson) {
            log(
              '[v2] bundled skill registration skipped: runtime package.json unresolved',
            );
          } else {
            const packageRoot = path.dirname(runtimePackageJson);
            const disabled = [...(pluginConfig.disabled_skills ?? [])];
            const infos = buildBundledSkillInfos(
              packageRoot,
              disabled,
              pluginConfig.autoinvoke_skills,
            );
            if (infos.length > 0 || hasLegacySkillSyncState()) {
              // A host resolves `transform` on callback *registration*; the
              // callback body may not have run when the await returns. The
              // handle is therefore disposed unconditionally — the one step
              // that must not depend on the callback having run.
              let legacyMigrated = false;
              const reg = await ctx.skill.transform((draft) => {
                // v1-era drafts expose {source,list}, not add — probe before use.
                if (typeof draft.add !== 'function') {
                  log(
                    '[v2] ctx.skill draft lacks add(); bundled skills not registered',
                  );
                  return;
                }
                for (const info of infos) draft.add(info);
                log('[v2] bundled skills registered in-process', {
                  count: infos.length,
                  disabled: disabled.length,
                });
                if (!legacyMigrated) {
                  try {
                    const legacy = removeLegacySkillSyncState(
                      undefined,
                      disabled,
                    );
                    // Latch only on success: a throwing cleanup is transient and
                    // must be retried by a later rebuild. An unreadable manifest
                    // returns normally, so it still latches and is not retried.
                    legacyMigrated = true;
                    if (legacy.kept.length > 0 || legacy.backedUp.length > 0) {
                      log(
                        '[v2] legacy skill copies: kept customized (shadow the in-process registration), backed up disabled',
                        { kept: legacy.kept, backedUp: legacy.backedUp },
                      );
                    }
                    if (legacy.manifestUnreadable) {
                      log(
                        '[v2] legacy skills manifest unreadable — stale copies may shadow registrations; remove ~/.config/opencode/.oh-my-opencode-slim manually',
                      );
                    }
                  } catch (err) {
                    log('[v2] legacy skill cleanup failed', String(err));
                  }
                }
              });
              if (typeof reg?.dispose === 'function') {
                disposers.push(() => reg.dispose());
              }
            }
          }
        } else {
          log(
            '[v2] ctx.skill.transform unavailable; bundled skills not registered',
          );
        }
      } catch (err) {
        log('[v2] bundled skill registration failed', String(err));
      }

      // ── Session context hook: command markers + messages transform ──
      // One registration handles: the interview marker bridge, generic command
      // marker dispatch (deepwork/reflect), chat.message agent tracking
      // (or agent/model discovery when the native prompt hook is active), and
      // the v1 messages transform. System parts stay host-owned.
      const commandBefore = v1Hooks['command.execute.before'] as
        | V1CommandBeforeHook
        | undefined;
      const messagesTransform = v1Hooks[
        'experimental.chat.messages.transform'
      ] as V2SessionContextHandlerDeps['messagesTransform'];
      const refusalRecovery = v1Hooks[
        'v2.refusalRecovery'
      ] as V2SessionContextHandlerDeps['refusalRecovery'];
      let councilCallers: Promise<ReadonlySet<string>> | undefined;
      const isCouncilCaller =
        v1Hooks['v2.hasCouncilInject'] === true
          ? async (sessionID: string, agent: string) => {
              if ((await permissionRulesBridge?.parentOf(sessionID)) !== null)
                return false;
              // The first trigger snapshots the finalized native directory for
              // this generation. Ordinary turns do not read the agent catalog.
              councilCallers ??= listHostAgents(ctx.agent)
                .then(
                  (agents) =>
                    new Set(
                      agents.filter(isVisiblePrimary).map(({ id }) => id),
                    ),
                )
                .catch((cause) => {
                  councilCallers = undefined;
                  throw new CouncilCatalogUnavailableError(
                    'Council agent catalog unavailable. Retry the request.',
                    { cause },
                  );
                });
              return (await councilCallers).has(agent);
            }
          : undefined;
      const chatMessage = v1Hooks['chat.message'] as
        | ((i: V1ChatMessageInput, o: unknown) => Promise<void>)
        | undefined;
      const chatHeadersHook = v1Hooks['chat.headers'] as
        | ((i: unknown, o: unknown) => Promise<void>)
        | undefined;
      // v1 chat.headers marker state, learned from the context events
      // handled below and consumed by the model.request bridge registered
      // after this block. Intentionally NOT cleared on session.deleted /
      // dispose: entries are bounded (FIFO prune), matched by exact
      // message id, and memory-only — stale entries age out and can never
      // fabricate a marking (a marking requires the session's CURRENT
      // trailing user message id to match). Clearing would only add a
      // churn path keyed on events this bridge does not otherwise need.
      const chatHeaderStates = chatHeadersHook
        ? new Map<string, ChatHeaderSessionState>()
        : undefined;

      // Session-frozen runtime profiles: freeze the current profile for each
      // newly seen plugin CHILD session, switching host defaults before the
      // first request but preserving per-call models. Existing children keep
      // their profile until an authorized continuation adopts a changed bound
      // team; parents and foreign agents are never touched.
      //
      // Created BEFORE the native prompt hook below so the hook can await
      // `ensureSessionProfile`: the prompt hook is the guaranteed
      // request-path capture (a child's first admission cannot race the
      // asynchronous event pump), while `observeEvent` remains a
      // prewarm/cleanup consumer of `session.created`/`session.deleted`.
      let promptBridge: V2SessionPromptBridge | undefined;
      // Chain-generation parity: pin the fallback chains when the child's
      // profile freezes, so one registration = one generation for both.
      // A failed admission releases the pin so the retry pairs a fresh
      // capture with the generation current at that retry.
      // `v2.pinSessionChains` / `v2.releaseSessionChains` are factory
      // extension hooks, not in Hooks.
      const pinSessionChainsHook = v1Hooks as {
        'v2.pinSessionChains'?: ForegroundFallbackManager['pinSessionChains'];
        'v2.releaseSessionChains'?: (sessionID: string) => void;
        'v2.setFallbackPolicyLoader'?: ForegroundFallbackManager['setPolicyLoader'];
      };
      // Session-frozen profiles exist only with preset routing; `off` never
      // captures or switches a child profile, so the bridge is not built.
      let sessionProfileBridge: SessionProfileBridge | undefined;
      const fallbackBinding = (sessionID: string) =>
        sessionProfileBridge?.effectiveBinding(sessionID) ??
        sessionPresets?.peek(sessionID);
      const readLaunch = (sessionID: string) => {
        const record = fallbackBinding(sessionID);
        if (!record?.parentID) return;
        const launch = record.explicitLaunch;
        if (launch === undefined && !record.explicitModel) return;
        const execution = record.execution ?? record.bundle;
        return launch && pluginAgents.has(launch.agent)
          ? {
              ...launch,
              entries: execution.chains[launch.agent] ?? [],
              enabled: execution.fallbackEnabled,
            }
          : (false as const);
      };
      const switchModel = ctx.session.switchModel;
      const switchLaunch:
        | NonNullable<
            Parameters<ForegroundFallbackManager['setPolicyLoader']>[2]
          >
        | undefined =
        typeof switchModel === 'function'
          ? async (sessionID, from, model, operation) => {
              const presets = sessionPresets;
              if (!presets)
                throw new Error('Session fallback binding unavailable');
              await presets.switchLaunchModel(
                sessionID,
                from,
                model,
                () => switchModel.call(ctx.session, { sessionID, model }),
                operation.canAdvance,
                operation.signal,
              );
            }
          : undefined;
      const pinBoundSessionChains = (
        sessionID: string,
        identity?: Parameters<ForegroundFallbackManager['pinSessionChains']>[3],
      ) => {
        const record = fallbackBinding(sessionID);
        const parentID = identity ? identity.parentID : record?.parentID;
        if (!parentID || (identity?.agent && !pluginAgents.has(identity.agent)))
          return;
        const execution = record?.execution ?? record?.bundle;
        const launch = readLaunch(sessionID);
        pinSessionChainsHook['v2.pinSessionChains']?.(
          sessionID,
          execution?.chains,
          launch === undefined
            ? execution?.fallbackEnabled
            : !!launch && launch.enabled,
          identity ?? { parentID },
        );
      };
      if (presetRoutingEnabled) {
        const presets = sessionPresets;
        if (!presets) throw new Error('Session preset routing unavailable');
        if (presets.available)
          pinSessionChainsHook['v2.setFallbackPolicyLoader']?.(
            (sessionID, signal) => {
              const pending = presets.loadFallbackBinding(sessionID, signal);
              if (pending)
                return pending.then(() => {
                  if (!signal.aborted) pinBoundSessionChains(sessionID);
                });
              pinBoundSessionChains(sessionID);
            },
            readLaunch,
            switchLaunch,
          );
        const { modelExistsInCatalog } = await import(
          '../utils/model-image-capability'
        );
        sessionProfileBridge = createSessionProfileBridge({
          profiles: () => currentProfiles,
          profilesForSession: async (sessionID) =>
            sessionAdmissionProfiles(
              await presets.ensure(sessionID),
              currentProfiles,
              registeredProfiles,
            ),
          preserveSessionModel: (sessionID) =>
            presets.peek(sessionID)?.preserveModel === true,
          isModelAvailable: (ref) =>
            modelExistsInCatalog(ref, {
              ...(ctx.model?.list ? { modelDomain: ctx.model } : {}),
              cache: modelCatalogCache,
            }),
          registeredProfiles,
          pluginAgents,
          session: ctx.session,
          knownAgent: (sessionID) => promptBridge?.agentForSession(sessionID),
          onSessionCaptured: pinBoundSessionChains,
          onSessionCaptureFailed: (sessionID) => {
            pinSessionChainsHook['v2.releaseSessionChains']?.(sessionID);
          },
        });
      }

      if (ctx.session) {
        // Native per-admission prompt hook (v2): `session.prompt` fires once
        // per admitted input with the eventual inbox User messageID — the
        // identity v1 chat.message consumers key on. With it registered the
        // context hook's per-request chat.message emulation narrows to
        // agent/model discovery (registration is unconditional on full
        // contexts — a registration failure fails setup).
        {
          const noteExternalPromptIntent = v1Hooks[
            'v2.noteExternalPromptIntent'
          ] as
            | ForegroundFallbackManager['observeExternalPromptIntent']
            | undefined;
          const noteExternalSelection = v1Hooks['v2.noteExternalSelection'] as
            | ForegroundFallbackManager['noteV2ExternalSelection']
            | undefined;
          const stampExternalPrompt = v1Hooks['v2.stampExternalPrompt'] as
            | ForegroundFallbackManager['stampV2ExternalPrompt']
            | undefined;
          const bridge = chatMessage
            ? createSessionPromptBridge(
                chatMessage,
                noteExternalPromptIntent,
                noteExternalSelection,
                stampExternalPrompt,
              )
            : undefined;
          promptBridge = bridge;
          const preparePrompt = async (event: V2SessionPromptEvent) => {
            if (!permissionSnapshotReady) {
              await withTimeout(
                permissionSnapshotReadiness,
                PERMISSION_RULES_OPERATION_TIMEOUT_MS,
                'Agent permission snapshot readiness timed out',
              );
            }
            if (permissionSnapshotFailure) {
              if (
                permissionSnapshotFailure.message.startsWith(
                  'Marketplace agents require ctx.session.update',
                )
              ) {
                throw permissionSnapshotFailure;
              }
              throw new Error('Agent permission snapshot finalization failed', {
                cause: permissionSnapshotFailure,
              });
            }
            const permissionBridge = permissionRulesBridge;
            if (permissionBridge) {
              await permissionBridge.ensurePromptPermission(event.sessionID);
            }
            await ensureFinalizedProfiles();
            const presets = sessionPresets;
            const profiles = sessionProfileBridge;
            if (presets && profiles) {
              // Freeze and switch the inference profile before the admitted
              // input's first model request; the event stream is only a
              // prewarm.
              const admission = await presets.ensureAdmission(event.sessionID);
              const binding =
                profiles.effectiveBinding(event.sessionID) ?? admission?.record;
              // A resumed, already-profiled child may acquire an explicit
              // per-call model. Re-pin its execution policy on every admission.
              if (admission)
                pinBoundSessionChains(event.sessionID, admission.identity);
              await profiles.ensureSessionProfile(
                event.sessionID,
                admission?.identity,
                admission
                  ? {
                      profiles: sessionAdmissionProfiles(
                        binding,
                        currentProfiles,
                        registeredProfiles,
                      ),
                    }
                  : undefined,
              );
            }
            await bridge?.handlePrompt(event);
          };
          const promptReg = await ctx.session.hook('prompt', async (event) => {
            const finishIntent = bridge?.observePromptIntent(event);
            try {
              await preparePrompt(event);
            } finally {
              finishIntent?.();
            }
          });
          stopPermissionPromptAdmission = boundedPermissionStop(
            () => promptReg.dispose(),
            'Permission prompt hook disposal timed out',
          );
          disposers.push(stopPermissionPromptAdmission);
          log('[v2] native session prompt hook registered');
        }

        // Per-message agent attribution: stored history (markers included)
        // via the session domain read. Optional: hosts without a context
        // read degrade attribution to the event's current agent.
        const contextRead = ctx.session.context;
        const sessionContextRead = contextRead
          ? (sessionID: string) => contextRead({ sessionID })
          : undefined;
        const variantCompatibleOptions = async (
          options: Record<string, unknown>,
          modelRef: V2SessionContextEvent['model'],
          owner: 'primary' | 'child',
        ): Promise<Record<string, unknown>> => {
          const { providerID, id, variant } = modelRef;
          if (
            !Object.keys(options).length ||
            !variant ||
            variant === 'default'
          ) {
            return options;
          }
          try {
            const catalog = ctx.model?.list
              ? await withTimeout(
                  ctx.model.list(),
                  2_000,
                  'Model variant lookup timed out',
                )
              : undefined;
            const models =
              isRecord(catalog) && Array.isArray(catalog.data)
                ? catalog.data
                : [];
            const model = models.find(
              (entry) =>
                isRecord(entry) &&
                entry.providerID === providerID &&
                entry.id === id,
            );
            const selected =
              isRecord(model) && Array.isArray(model.variants)
                ? model.variants.find(
                    (entry: unknown) => isRecord(entry) && entry.id === variant,
                  )
                : undefined;
            if (isRecord(selected) && selected.settings === undefined) {
              return options;
            }
            if (
              isRecord(selected) &&
              isRecord(selected.settings) &&
              !Array.isArray(selected.settings)
            ) {
              return withoutVariantSettings(options, selected.settings);
            }
            log(`[v2] ${owner} options omitted: model variant unavailable`, {
              providerID,
              modelID: id,
              variant,
            });
          } catch (err) {
            log(`[v2] ${owner} options omitted: model variant lookup failed`, {
              providerID,
              modelID: id,
              variant,
              error: String(err),
            });
          }
          return {};
        };
        // Primaries use the startup registry; child profiles stay
        // session-frozen. `off` has no profile bridge: every agent applies
        // its own startup registry settings instead.
        const applyRuntimeProfile = async (event: V2SessionContextEvent) => {
          const profiles = sessionProfileBridge;
          if (!profiles && staticRequestOptions.size === 0) return;
          const binding =
            profiles?.effectiveBinding(event.sessionID) ??
            sessionPresets?.peek(event.sessionID);
          const profile =
            profiles?.profileForSession(event.sessionID, event.agent) ??
            (binding?.parentID && pluginAgents.has(event.agent)
              ? sessionAdmissionProfiles(
                  binding,
                  currentProfiles,
                  registeredProfiles,
                )[event.agent]
              : undefined);
          if (profile) {
            const providerOptions = await variantCompatibleOptions(
              profile.providerOptions ?? {},
              event.model,
              'child',
            );
            applyRuntimeProfileOptions(
              event,
              { ...profile, providerOptions },
              binding,
            );
          } else if (!binding?.parentID && isRecord(event.options)) {
            const primary = staticRequestOptions.get(event.agent);
            if (!primary) return;
            const options = await variantCompatibleOptions(
              primary.options,
              event.model,
              'primary',
            );
            Object.assign(event.options, options);
            if (primary.temperature !== undefined) {
              event.options.temperature = primary.temperature;
            }
          }
        };
        // Native activation batches can defer the agent transform until setup
        // returns; a not-yet-populated options map does not mean it is empty.
        const requestOptionsNeeded =
          presetRoutingEnabled ||
          !permissionSnapshotReady ||
          staticRequestOptions.size > 0;
        if (
          interviewBridge ||
          commandBefore ||
          promptBridge ||
          chatHeaderStates ||
          messagesTransform ||
          refusalRecovery ||
          requestOptionsNeeded
        ) {
          const handler = createSessionContextHandler({
            interviewHandleContext: interviewBridge
              ? (event) => interviewBridge.handleContext(event)
              : undefined,
            commandBefore,
            observeContextAgent: promptBridge?.observeContext,
            observeChatHeaders: chatHeaderStates
              ? (event) => observeChatHeaderState(chatHeaderStates, event)
              : undefined,
            sessionContext: sessionContextRead,
            messagesTransform,
            isCouncilCaller,
            refusalRecovery,
            applyRuntimeProfile: requestOptionsNeeded
              ? applyRuntimeProfile
              : undefined,
          });
          const reg = await ctx.session.hook('context', handler);
          disposers.push(() => reg.dispose());
          log('[v2] session context hook registered');
        }

        // v2 session.generate: auxiliary generate requests (e.g. warm-up)
        // get the same session-frozen runtime-profile options as the primary
        // loop. System parts and messages stay exactly as the host built
        // them: the host owns prompt assembly and serialization.
        if (requestOptionsNeeded) {
          const reg = await ctx.session.hook('generate', (event) =>
            applyRuntimeProfileStep(event, applyRuntimeProfile),
          );
          disposers.push(() => reg.dispose());
        }

        // v1 chat.headers → v2 session.model.request (per-provider-request
        // HTTP headers; registered unconditionally when the v1
        // hook exists — a failure fails setup rather than silently skipping
        // the Copilot initiator header).
        if (chatHeaderStates || registryBridge.hasSelectedMarketplaceAgents) {
          const headers = chatHeaderStates
            ? createChatHeadersBridge(chatHeaderStates)
            : undefined;
          const headerReg = await ctx.session.hook(
            'model.request',
            async (event) => {
              if (registryBridge.hasSelectedMarketplaceAgents) {
                if (!permissionSnapshotReady) {
                  await withTimeout(
                    permissionSnapshotReadiness,
                    PERMISSION_RULES_OPERATION_TIMEOUT_MS,
                    'Agent registry readiness timed out',
                  );
                }
                if (permissionSnapshotFailure) throw permissionSnapshotFailure;
                if (event.kind === 'primary') {
                  await permissionRulesBridge?.verifyRequestAgent(
                    event.sessionID,
                    event.agent,
                  );
                }
                await registryBridge.verifyMarketplaceSkills();
              }
              await headers?.(event);
            },
          );
          disposers.push(() => headerReg.dispose());
          log('[v2] chat.headers bridge registered (session.model.request)');
        }

        // v2 native compaction hook: strip the plugin's tagged
        // synthetic injections from the host's summarization request so
        // the compacted transcript never bakes volatile board/status
        // content. Install only alongside a tagged injector.
        if (v1Hooks['v2.hasPromptTags'] === true) {
          const reg = await ctx.session.hook(
            'compaction',
            createSessionCompactionBridge(),
          );
          disposers.push(() => reg.dispose());
          log('[v2] compaction bridge registered (session.compaction)');
        }

        const retryHook = v1Hooks['v2.session.retry'] as
          | ForegroundFallbackManager['handleV2Retry']
          | undefined;
        // Without switchModel the retry hook must not register: it would mask
        // the deferred fallback path on hosts that can't switch in place.
        if (
          typeof retryHook === 'function' &&
          typeof switchModel === 'function' &&
          switchLaunch
        ) {
          try {
            const reg = await (
              ctx.session.hook as unknown as (
                name: 'retry',
                cb: (
                  event: Parameters<
                    ForegroundFallbackManager['handleV2Retry']
                  >[0],
                ) => Promise<void>,
              ) => ReturnType<V2Context['session']['hook']>
            )('retry', (event) =>
              retryHook(event, (id, model, operation) =>
                operation
                  ? switchLaunch(id, event.model, model, operation)
                  : switchModel.call(ctx.session, { sessionID: id, model }),
              ),
            );
            disposers.push(() => reg.dispose());
            log('[v2] retry hook registered');
          } catch (err) {
            log('[v2] retry hook registration failed', String(err));
          }
        }

        // ── Tool execute hooks ──
        try {
          const before = v1Hooks['tool.execute.before'] as
            | ((
                i: { tool: string; sessionID: string; callID: string },
                o: { args: unknown },
              ) => Promise<void>)
            | undefined;
          const after = v1Hooks['tool.execute.after'] as
            | ((i: unknown, o: unknown) => Promise<void>)
            | undefined;
          const resolveDelegatedModel = v1Hooks['v2.resolveDelegatedModel'] as
            | ((input: {
                agentType: string;
                parentSessionID: string;
                bundle: SessionTeamBundle | null;
                parentModel?: {
                  providerID: string;
                  id: string;
                  variant?: string;
                };
                isAvailable?: ChatModelAvailability;
              }) => string | undefined)
            | undefined;
          const councilSeats = v1Hooks['v2.councilSeats'] as
            | ReturnType<typeof createCouncilSeatHook>
            | undefined;
          const prepareCouncil = councilSeats?.prepare;
          const captures = presetRoutingEnabled
            ? new Map<string, SessionTeamAdmission>()
            : undefined;
          const captureKey = (parentID: string, callID: string) =>
            JSON.stringify([parentID, callID]);
          let nativePresetWrapperReady = false;
          let councilWrapperReady = false;
          disposers.push(() => {
            councilWrapperReady = false;
          });
          if (captures) disposers.push(() => captures.clear());
          const rememberCapture = (
            key: string,
            admission: SessionTeamAdmission,
          ) => {
            if (!captures) return;
            captures.set(key, admission);
            // A host refusal or interruption can leave a before-hook capture
            // without execute/after. Never recapture an evicted admission.
            if (captures.size > 1024) {
              const oldest = captures.keys().next().value;
              if (oldest !== undefined) captures.delete(oldest);
            }
          };
          const captureTeam = async (callID: string, parentID: string) => {
            if (generationDisposed)
              throw new Error('Session preset generation retired');
            if (!captures) throw new Error('Session preset routing disabled');
            const key = captureKey(parentID, callID);
            const captured = captures.get(key);
            captures.delete(key);
            if (!captured)
              throw new Error(
                `Subagent team admission capture missing for ${parentID}`,
              );
            return captured;
          };
          const resolvePresetRouting = presetRoutingEnabled
            ? (() => {
                const presets = sessionPresets;
                const profiles = sessionProfileBridge;
                if (!presets || !profiles)
                  throw new Error('Session preset routing unavailable');
                return async ({
                  agentType,
                  parentSessionID,
                  callID,
                  args,
                }: {
                  agentType: string;
                  parentSessionID: string;
                  callID: string;
                  args: Record<string, unknown>;
                }) => {
                  const key = captureKey(parentSessionID, callID);
                  const explicitModel = typeof args.model === 'string';
                  // A resume may omit the agent. Reuse the validated host
                  // identity before classifying its owner; named native
                  // targets keep the no-read passthrough below.
                  if (!agentType && typeof args.task_id === 'string') {
                    agentType =
                      (await presets.ensureAdmission(args.task_id))?.identity
                        .agent ?? '';
                  }
                  // Legacy configuration aliases do not own native agents.
                  // Even passthrough calls need a handoff to the wrapper.
                  if (!pluginAgents.has(agentType)) {
                    if (nativePresetWrapperReady)
                      rememberCapture(key, { bundle: null, explicitModel });
                    return;
                  }
                  if (presets.available && !nativePresetWrapperReady)
                    throw new Error(
                      'Native subagent session preset wrapper unavailable',
                    );
                  await ensureFinalizedProfiles();
                  const binding = await presets.ensure(parentSessionID);
                  // A child's independent Apply wins over its in-flight
                  // execution.
                  const bundle =
                    (binding?.execution
                      ? binding.bundle
                      : (profiles.effectiveBinding(parentSessionID)?.bundle ??
                        binding?.bundle)) ?? null;
                  let parentModel:
                    | { providerID: string; id: string; variant?: string }
                    | undefined;
                  if (bundle?.inheritance[agentType]) {
                    const response = await ctx.session.get?.({
                      sessionID: parentSessionID,
                    });
                    const info =
                      isRecord(response) && isRecord(response.data)
                        ? response.data
                        : response;
                    const stored = isRecord(info) ? info.model : undefined;
                    // Session.Info.model is a pin, not the host's resolved default.
                    const model = isRecord(stored)
                      ? stored
                      : promptBridge?.modelForSession(parentSessionID);
                    if (
                      !isRecord(model) ||
                      typeof model.providerID !== 'string' ||
                      typeof model.id !== 'string'
                    ) {
                      if (!explicitModel && typeof args.task_id !== 'string')
                        throw new Error(
                          'Inherited subagent parent model unavailable',
                        );
                    } else
                      parentModel = {
                        providerID: model.providerID,
                        id: model.id,
                        // Native 2.1.2 session/info.fromRow projects an absent
                        // stored variant as "default". That is a
                        // default-selection sentinel, not an explicit
                        // subagent #variant. Keep named variants, and leave
                        // explicit per-call/profile variants untouched by
                        // normalizing only this observed parent ref.
                        ...(typeof model.variant === 'string' &&
                        model.variant !== 'default'
                          ? { variant: model.variant }
                          : {}),
                      };
                  }
                  let model: string | undefined;
                  let isAvailable: ChatModelAvailability | undefined;
                  if (!explicitModel && resolveDelegatedModel) {
                    const { readChatModelAvailability } = await import(
                      '../utils/model-image-capability'
                    );
                    isAvailable = await readChatModelAvailability(ctx.model);
                    model = resolveDelegatedModel({
                      agentType,
                      parentSessionID,
                      bundle,
                      parentModel,
                      isAvailable,
                    });
                  }
                  rememberCapture(key, {
                    bundle,
                    explicitModel,
                    ...(model ? { model } : {}),
                    ...(!model &&
                    isAvailable &&
                    typeof args.task_id !== 'string'
                      ? { preserveNativeModel: true }
                      : {}),
                    ...(binding?.selection
                      ? { selection: binding.selection }
                      : {}),
                    ...(parentModel
                      ? { inheritedProviderID: parentModel.providerID }
                      : {}),
                  });
                  if (typeof args.task_id === 'string' || explicitModel)
                    return undefined;
                  return model;
                };
              })()
            : undefined;
          const bridges = createToolExecuteBridges(
            before,
            after,
            resolvePresetRouting,
          );
          if (before || councilSeats) {
            const reg = await ctx.tool.hook('execute.before', async (event) => {
              try {
                if (
                  event.tool === DELEGATION_TOOL_V2 &&
                  isRecord(event.input) &&
                  typeof event.input.agent === 'string' &&
                  councilSeats?.isCouncilAgent(event.input.agent) &&
                  !councilWrapperReady
                ) {
                  throw new Error('Native Council seat wrapper unavailable');
                }
                await bridges.beforeBridge(event as never);
              } catch (err) {
                captures?.delete(captureKey(event.sessionID, event.id));
                log('[v2] tool.execute.before rejected call', String(err));
                throw err; // v2 refuses the call (see createToolExecuteBridges)
              }
            });
            disposers.push(() => reg.dispose());
          }
          // Before owns the admission captures; after must still run its
          // cleanup when the plugin factory has no post-tool consumers. Without
          // captures (`off`) an empty after hook would be pure overhead.
          if (after || (before && captures)) {
            const reg = await ctx.tool.hook('execute.after', async (event) => {
              try {
                await bridges.afterBridge(event as never);
              } catch (err) {
                log('[v2] tool.execute.after bridge failed', String(err));
              } finally {
                captures?.delete(captureKey(event.sessionID, event.id));
              }
            });
            disposers.push(() => reg.dispose());
          }
          // The preset wrapper consumes admission before Council's native join;
          // no call capture is retained while the discussion is still running.
          if ((before && presetRoutingEnabled) || prepareCouncil) {
            try {
              const wrapSessionPresetSubagent =
                before && presetRoutingEnabled
                  ? (await import('./session-presets'))
                      .wrapSessionPresetSubagent
                  : undefined;
              const presets = sessionPresets;
              const profiles = sessionProfileBridge;
              if (wrapSessionPresetSubagent && (!presets || !profiles))
                throw new Error('Session preset routing unavailable');
              const wrapped = new WeakSet<object>();
              const reg = await ctx.tool.transform((draft) => {
                nativePresetWrapperReady = false;
                councilWrapperReady = false;
                try {
                  draft.update(DELEGATION_TOOL_V2, (tool) => {
                    if (!tool.execute) return;
                    if (wrapped.has(tool.execute)) {
                      nativePresetWrapperReady = Boolean(
                        wrapSessionPresetSubagent,
                      );
                      councilWrapperReady = Boolean(prepareCouncil);
                      return;
                    }
                    let execute = tool.execute;
                    if (prepareCouncil) {
                      execute = wrapCouncilSubagent({
                        execute,
                        prepare: prepareCouncil,
                      });
                    }
                    // Preset admission must be consumed before Council's join,
                    // so its capture is not retained for the whole discussion.
                    if (wrapSessionPresetSubagent && presets && profiles) {
                      execute = wrapSessionPresetSubagent({
                        execute,
                        presets,
                        capture: captureTeam,
                        effectiveBinding: profiles.effectiveBinding,
                        replaceProfile: (sessionID, identity, record) =>
                          profiles.replaceSessionProfile(
                            sessionID,
                            identity,
                            {
                              profiles: sessionAdmissionProfiles(
                                record,
                                currentProfiles,
                                registeredProfiles,
                              ),
                            },
                            record,
                          ),
                      });
                      nativePresetWrapperReady = true;
                    }
                    wrapped.add(execute);
                    tool.execute = execute;
                    councilWrapperReady = Boolean(prepareCouncil);
                  });
                } catch (err) {
                  nativePresetWrapperReady = false;
                  councilWrapperReady = false;
                  log('[v2] delegation wrapper failed', String(err));
                }
              });
              disposers.push(() => reg.dispose());
            } catch (err) {
              nativePresetWrapperReady = false;
              councilWrapperReady = false;
              log('[v2] tool transform registration failed', String(err));
            }
          }
          log('[v2] tool hooks registered', {
            before: !!before,
            after: !!after,
          });
        } catch (err) {
          log('[v2] tool.hook registration failed', String(err));
          if (v1Hooks['v2.councilSeats']) throw err;
        }

        // ── Event stream ──
        try {
          const eventHook = v1Hooks.event as
            | ((i: { event: Record<string, unknown> }) => Promise<void>)
            | undefined;
          if (eventHook || interviewBridge) {
            // ── Per-session permission rules (ctx.session.update) ──
            // Plugin-managed child sessions get their agent's task-policy
            // installed as ordered session-scoped rules at creation
            // (session.update's `permissions` REPLACES the session-scoped
            // list). Fail-soft inside the bridge; the v1 event dispatch
            // below never depends on it (capability-absent hosts degrade
            // with a one-time deterministic warning).
            if (permissionRulesBridgeEnabled) {
              permissionRulesBridge = createPermissionRulesBridge(ctx.session, {
                permissionForAgent: async (agent) => {
                  const registry = finalizedRegistry;
                  const registered = registry?.nativePolicies[agent]?.rules;
                  if (!registry || !registered) return registered;
                  // The host appends global and per-agent config rules AFTER
                  // plugin agent transforms (#1374), so the registered policy
                  // lacks them. Session rules are evaluated after agent rules:
                  // installing the registered policy would override the
                  // user's globals. Project the finalized agent instead and
                  // re-apply only plugin-owned ceilings.
                  try {
                    if (agentRebuild) await agentRebuild;
                    const finalized = await readFinalizedAgentPermissions(
                      ctx.agent,
                      agent,
                    );
                    if (finalized) {
                      const hostPermissionContext =
                        readHostConfigPermissionContext(
                          directory,
                          agent,
                          registry.identities,
                        );
                      return registry.compileChildPermissions(
                        agent,
                        finalized,
                        hostPermissionContext,
                      );
                    }
                  } catch (err) {
                    log(
                      '[v2][permission-rules] finalized agent policy unavailable; using registered policy',
                      { agent, err: String(err) },
                    );
                  }
                  return registered;
                },
                pluginAgents,
                requireKnownIdentity: () =>
                  marketplaceAgentsRequirePromptPolicy,
                marketplaceAgentNames: () => {
                  const registry = finalizedRegistry;
                  if (!registry) return new Set();
                  return new Set(
                    registry.marketplaceAgentNames.flatMap((name) => [
                      name,
                      registry.identities[name] ?? name,
                    ]),
                  );
                },
                hostAgentNames: async () =>
                  new Set(
                    (await listHostAgents(ctx.agent)).map(({ id }) => id),
                  ),
                knownAgentNames: () => {
                  const names = new Set<string>(pluginAgents);
                  for (const [name, config] of Object.entries(
                    nativeAgentSnapshot?.agents ?? {},
                  )) {
                    names.add(name);
                    if (typeof config.displayName === 'string') {
                      names.add(config.displayName);
                    }
                  }
                  const registry = finalizedRegistry;
                  if (registry) {
                    for (const [name, identity] of Object.entries(
                      registry.identities,
                    )) {
                      names.add(name);
                      names.add(identity);
                    }
                  }
                  return names;
                },
                defaultAgent,
              });
              const permissionBridge = permissionRulesBridge;
              disposers.push(() => permissionBridge.dispose());
            }
            const eventTypes = buildV2EventSubscriptionTypes({
              sidebar: sidebarEnabled,
              fallback: typeof v1Hooks['v2.session.retry'] === 'function',
              companion: pluginConfig.companion?.enabled === true,
              cacheMonitor:
                !pluginConfig.disabled_hooks?.includes('cache-monitor'),
              toolLoopGuard:
                !pluginConfig.disabled_hooks?.includes('tool-loop-guard'),
              interview: interviewEnabled,
            });
            const observeInbox = v1Hooks['v2.observeInbox'] as
              | ForegroundFallbackManager['observeV2Inbox']
              | undefined;
            const iter = ctx.event.subscribe({ types: eventTypes });
            const eventIterator = iter[Symbol.asyncIterator]();
            let eventStopped = false;
            void (async () => {
              try {
                while (!eventStopped) {
                  const next = await eventIterator.next();
                  if (next.done) break;
                  const rawType =
                    typeof next.value?.type === 'string' ? next.value.type : '';
                  // Host jobs retain ownership across moves; this plugin only
                  // observes events local to this setup's location.
                  eventDirectoryScope.note(next.value);
                  if (eventDirectoryScope.isForeign(next.value)) continue;
                  try {
                    if (
                      rawType === 'session.inbox.enqueued' ||
                      rawType === 'session.inbox.delivered' ||
                      rawType === 'session.inbox.cancelled'
                    ) {
                      const cancelled = observeInbox?.(
                        rawType,
                        resolveV2EventPayload(next.value),
                      );
                      if (cancelled)
                        promptBridge?.forgetCancelledAdmission(cancelled);
                      continue;
                    }
                    await batchEvent(async () => {
                      await interviewBridge?.handleEvent(next.value);
                      // Only reduced hosts retain legacy created prewarming.
                      // With persistence, native progress must bind before the
                      // first capture; a created event may precede that barrier.
                      if (
                        sessionPresets &&
                        sessionProfileBridge &&
                        rawType === 'session.created' &&
                        !sessionPresets.available
                      ) {
                        // Never hold the shared event pump behind a deferred
                        // roster. The awaited prompt barrier captures later.
                        if (
                          permissionSnapshotReady &&
                          !permissionSnapshotFailure
                        ) {
                          await ensureFinalizedProfiles();
                          await sessionProfileBridge.observeEvent(next.value);
                        }
                      } else if (
                        sessionPresets &&
                        sessionProfileBridge &&
                        rawType === 'session.deleted'
                      ) {
                        await sessionProfileBridge.observeEvent(next.value);
                        const payload =
                          next.value.data ?? next.value.properties;
                        if (isRecord(payload)) {
                          const id = payload.sessionID ?? payload.id;
                          if (typeof id === 'string')
                            await sessionPresets.remove(id);
                        }
                      }
                      await permissionRulesBridge?.observeEvent(next.value);
                      if (eventHook) {
                        for (const ev of mapV2EventToV1(next.value)) {
                          await eventHook({ event: ev });
                        }
                      }
                    });
                  } catch (err) {
                    log('[v2] event handler failed', String(err));
                  }
                }
              } catch (err) {
                log('[v2] event stream ended', String(err));
              }
            })();
            stopPermissionEventIntake = boundedPermissionStop(async () => {
              eventStopped = true;
              await eventIterator.return?.();
            }, 'Permission event intake stop timed out');
            disposers.push(stopPermissionEventIntake);
            log('[v2] event stream subscribed');
          }
        } catch (err) {
          log('[v2] event.subscribe failed', String(err));
        }
      } else {
        throw new Error('ctx.session is unavailable');
      }
      // ── Health check: surface silent zero-registration failures ──
      // Every bridge is fail-soft; without this, a fully broken registration
      // would look like a successful load with an empty session.
      if (disposers.length === 0) {
        console.error(
          '[oh-my-opencode-slim][v2] WARNING: no bridges registered — ' +
            'the plugin loaded but registered nothing. Check the plugin log.',
        );
        log('[v2] health check: zero bridges registered');
      } else {
        log('[v2] health check passed', { bridges: disposers.length });
      }

      const dispose = v1Hooks.dispose as (() => Promise<void>) | undefined;

      return async () => {
        log('[v2] dispose invoked');
        generationDisposed = true;
        const presetDrain = retireSessionPresets?.();
        eventDirectoryScope.release();
        registryBridge?.retire();
        // Mark disposed immediately, then stop new admissions and event
        // intake before awaiting the bounded drain. The OpenCode plugin
        // adapter does not forward AbortSignal; a timed-out host update may
        // still commit remotely later, but it cannot mark this generation
        // successful locally.
        const permissionDrain = permissionRulesBridge?.dispose();
        for (const stop of [
          stopPermissionPromptAdmission,
          stopPermissionEventIntake,
        ]) {
          try {
            if (!stop) continue;
            await stop();
          } catch (err) {
            log('[v2] permission bridge stop failed', String(err));
          }
        }
        await permissionDrain;
        await presetDrain;
        // FIFO is intentional: the success path preserves the historical
        // registration-order teardown; only the abort path unwinds LIFO.
        for (const d of disposers) {
          if (
            d === stopPermissionPromptAdmission ||
            d === stopPermissionEventIntake
          ) {
            continue;
          }
          try {
            await d();
          } catch (err) {
            log('[v2] disposer failed', String(err));
          }
        }
        // Shared factory consumers still own resources outside the native job
        // lifecycle, so always run their cleanup.
        try {
          log('[v2] v1 dispose hook invoked');
          await dispose?.();
        } catch (err) {
          log('[v2] v1 dispose failed', String(err));
        }
      };
    } catch (err) {
      // The abort path never reaches the returned cleanup, so release the
      // scope claim here: a leaked live-directory entry would keep other
      // instances from ever reclaiming this location and would block the
      // last-instance wake reset.
      await retireSessionPresets?.();
      eventDirectoryScope.release();
      registryBridge?.retire();
      // The original cause MUST reach the plugin log and stderr before the
      // unwind: without it a live setup failure is invisible (the host only
      // sees a rejected plugin load). Walk the `cause` chain too — wrapper
      // errors alone hide the host-side reason.
      const causes: string[] = [];
      let cursor: unknown = err;
      while (cursor !== undefined && cursor !== null && causes.length < 5) {
        causes.push(
          cursor instanceof Error
            ? (cursor.stack ?? cursor.message)
            : String(cursor),
        );
        cursor = cursor instanceof Error ? cursor.cause : undefined;
      }
      log(
        '[v2] FATAL: setup failed after factory init',
        causes.join('\ncaused by: '),
      );
      console.error('[oh-my-opencode-slim][v2] setup failed:', err);
      // Best-effort abort-path cleanup: LIFO over the saved disposers,
      // each isolated so a failing disposer cannot mask the original
      // error, then the v1 dispose hook, then rethrow unchanged.
      for (const d of [...disposers].reverse()) {
        try {
          await d();
        } catch (disposerErr) {
          log('[v2] abort-path disposer failed', String(disposerErr));
        }
      }
      const v1Dispose = v1Hooks?.dispose as (() => Promise<void>) | undefined;
      try {
        log('[v2] v1 dispose hook invoked (abort path)');
        await v1Dispose?.();
      } catch (disposeErr) {
        log('[v2] v1 dispose failed (abort path)', String(disposeErr));
      }
      throw err;
    }
  };
}

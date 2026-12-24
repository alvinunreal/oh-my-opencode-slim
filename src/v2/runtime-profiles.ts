/**
 * Session-frozen v2 runtime profiles.
 *
 * AGENTS.md: system prompts and tool sets stay frozen for the lifetime of a
 * session — so a config/preset change must never rebuild agent definitions or
 * reload the host registry. Instead, the adapter resolves ONLY the
 * inference/runtime fields (model, variant, temperature, provider options)
 * into a per-agent profile, freezes the current profile for each NEW child
 * session, and applies it before that child's first request:
 *
 * - `model`/`variant`: `session.switchModel` for host defaults; per-call models
 *   stay untouched (v2 prompts carry no model) unless the catalog proves one
 *   retired (issue #1689) — then the current profile model is switched in.
 * - `temperature`/provider `options`: mutated onto the context hook's
 *   `options` record for that captured session only (never system/messages/
 *   tools — prompt bytes and tool catalogs stay untouched).
 *
 * Existing children keep their capture unless an authorized native continuation
 * explicitly adopts a changed bound team. Parents/foreign agents stay untouched.
 */

import type { SessionPresetRecord } from './session-presets';
import type { ModelRef, V2Context, V2SessionContextEvent } from './types';

/** One agent's hot-applicable inference fields + sidebar projection. */
export interface V2AgentRuntimeProfile {
  model?: { providerID: string; id: string; variant?: string };
  temperature?: number;
  providerOptions?: Record<string, unknown>;
  /** Provider-option keys owned by the startup or refreshed profile. Keys
   * absent from `providerOptions` are removed from the request so clearing a
   * preset field cannot leak the startup registry value into a new child. */
  managedProviderOptionKeys?: readonly string[];
  sidebarModel: string;
  sidebarVariant?: string;
}

export type V2AgentRuntimeProfiles = Record<string, V2AgentRuntimeProfile>;

/** Per-session frozen profile (`null` = frozen with no applicable profile). */
type FrozenProfile = {
  agent: string;
  profile: V2AgentRuntimeProfile | null;
  /** Effective only while native continuation has not committed its snapshot. */
  binding?: SessionPresetRecord;
};

/** Cap on per-session bookkeeping (FIFO eviction, mirrors the other v2 maps). */
const MAX_PROFILE_SESSIONS = 1024;
/** Bound for the request-path model switch. Rejecting (not proceeding) is
 * fail-closed: the prompt hook aborts the admission before any request can
 * run on a stale model, and a retry re-awaits the idempotent switch. */
const PROFILE_SWITCH_TIMEOUT_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sameModel(a: unknown, b: V2AgentRuntimeProfile['model']): boolean {
  return (
    isRecord(a) &&
    b !== undefined &&
    a.providerID === b.providerID &&
    a.id === b.id &&
    (a.variant ?? 'default') === (b.variant ?? 'default')
  );
}

/** Extract the `ModelRef` the catalog lookup expects from a session's
 *  model value (v2 spells it `{ providerID, id, variant? }`). */
function modelRefOf(value: unknown): ModelRef | undefined {
  if (!isRecord(value)) return undefined;
  const providerID =
    typeof value.providerID === 'string' && value.providerID.length > 0
      ? value.providerID
      : undefined;
  const id =
    typeof value.id === 'string' && value.id.length > 0 ? value.id : undefined;
  return providerID && id ? { providerID, id } : undefined;
}

async function withProfileTimeout<T>(
  operation: Promise<T>,
  message: string,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
        (timer as unknown as { unref?: () => void }).unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Resolve the payload of a raw v2 event: live hosts carry it under `data`;
 * `properties` is the legacy spelling. Exported so every raw-event bridge
 * (permission rules, runtime profiles) resolves payloads identically.
 */
export function resolveV2EventPayload(
  event: Record<string, unknown>,
): Record<string, unknown> {
  if (!isRecord(event)) return {};
  if (isRecord(event.data)) return event.data;
  if (isRecord(event.properties)) return event.properties;
  return {};
}

export interface SessionProfileBridgeOptions {
  /** Live profile table used to replace a provably retired pin. */
  profiles: () => V2AgentRuntimeProfiles;
  preserveSessionModel?: (sessionID: string) => boolean;
  /** Catalog check for a differing child model: `false` = provably retired
   *  (switch to the current profile); `true`/`undefined` = keep the child's
   *  model. Implementations must bound their own I/O (issue #1689). */
  isModelAvailable?: (
    ref: ModelRef,
  ) => boolean | undefined | Promise<boolean | undefined>;
  /** Startup profiles, matching the host-registered agent defaults. */
  registeredProfiles?: V2AgentRuntimeProfiles;
  /** Plugin-defined agent ids; foreign children are never profiled. */
  pluginAgents: ReadonlySet<string>;
  session: Pick<V2Context['session'], 'switchModel'>;
  /** Agent most recently learned from the prompt bridge's context events;
   * consulted when `session.get` carries no `agent`. */
  knownAgent?: (sessionID: string) => string | undefined;
  /** Observability/log seam (tests inject; defaults to no logging). */
  log?: (message: string, meta?: unknown) => void;
  /** Fired when a plugin child's profile is frozen (the registration
   *  moment). The factory pins the fallback-chain generation here so the
   *  session's chain snapshot comes from the same generation as its frozen
   *  profile — a refresh between registration and the first failure cannot
   *  mix generations for one child. */
  onSessionCaptured?: (sessionID: string) => void;
  /** A capture attempt failed (switch rejected or timed out) and the
   *  admission aborted — release anything pinned by the failed attempt. */
  onSessionCaptureFailed?: (sessionID: string) => void;
  /** Test seam: override the request-path model-switch bound. */
  switchTimeoutMs?: number;
}

/** Identity verified by the admission transaction. */
interface SessionProfileIdentity {
  parentID?: string;
  agent?: string;
  model?: unknown;
}

interface SessionProfileCapture {
  profiles: V2AgentRuntimeProfiles;
}

export interface SessionProfileBridge {
  remove(sessionID: string): void;
  /** The prompt hook awaits the switch before the first model request. */
  ensureSessionProfile(
    sessionID: string,
    identity: SessionProfileIdentity,
    capture: SessionProfileCapture,
  ): Promise<void>;
  /** Frozen profile for a session (undefined when not captured). */
  profileForSession(
    sessionID: string,
    agent?: string,
  ): V2AgentRuntimeProfile | undefined;
  effectiveBinding(sessionID: string): SessionPresetRecord | undefined;
  /** Replace inference after native selection, without switching the host. */
  replaceSessionProfile(
    sessionID: string,
    identity: SessionProfileIdentity,
    capture: SessionProfileCapture,
    binding: SessionPresetRecord,
  ): Promise<(committed: boolean) => void>;
  /** Captured session count (bounded; test seam). */
  size(): number;
}

/**
 * Freeze the current runtime profile for each newly seen plugin child session
 * and apply the model via `session.switchModel`.
 *
 * Only the prompt admission has both native identity and the bound team;
 * session.created can arrive before native progress persists that binding.
 */
export function createSessionProfileBridge(
  options: SessionProfileBridgeOptions,
): SessionProfileBridge {
  const captured = new Map<string, FrozenProfile>();
  /** A delayed admission cannot re-capture a deleted session. */
  const deleted = new Set<string>();
  /** In-flight captures, so concurrent callers share one switch. */
  const pending = new Map<string, Promise<void>>();
  const emitLog = options.log ?? (() => {});

  function prune(): void {
    while (captured.size > MAX_PROFILE_SESSIONS) {
      const oldest = captured.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      captured.delete(oldest);
    }
    while (deleted.size > MAX_PROFILE_SESSIONS) {
      const oldest = deleted.values().next().value as string | undefined;
      if (oldest === undefined) break;
      deleted.delete(oldest);
    }
  }

  async function ensure(
    sessionID: string,
    identity: SessionProfileIdentity,
    capture: SessionProfileCapture,
  ): Promise<void> {
    if (!sessionID || deleted.has(sessionID)) return;
    const frozen = captured.get(sessionID);
    const inFlight = pending.get(sessionID);
    if (inFlight) {
      await inFlight;
      if (identity.agent && captured.get(sessionID)?.agent !== identity.agent)
        await ensure(sessionID, identity, capture);
      return;
    }
    if (frozen && (!identity.agent || frozen.agent === identity.agent)) return;
    const agent = identity.agent || options.knownAgent?.(sessionID);
    if (!identity.parentID || !agent || !options.pluginAgents.has(agent)) {
      captured.delete(sessionID);
      return;
    }
    const task = (async () => {
      const profile = capture.profiles[agent];
      if (!profile) {
        // Plugin-managed but absent from the profile table (e.g. a
        // marketplace-agent child: the registry registers it yet the table
        // is built from createAgents, which has no marketplace handling).
        // Freeze null so admission proceeds on the host-registered model
        // with no temperature/options applied — never reject the prompt hook.
        captured.set(sessionID, { agent, profile: null });
        options.onSessionCaptured?.(sessionID);
        prune();
        emitLog('[v2][profile] child session captured without a profile', {
          sessionID,
          agent,
        });
        return;
      }
      const registered = options.registeredProfiles?.[agent]?.model;
      // A differing child model is a per-call override and kept — unless the
      // catalog proves it retired (issue #1689); unknown keeps it, so this
      // only ever switches away from a provably retired model. The cheap
      // guards fold in first so a discarded decision never pays the lookup.
      const perCallCandidate = Boolean(
        !frozen &&
          profile.model &&
          !options.preserveSessionModel?.(sessionID) &&
          options.registeredProfiles &&
          identity.model &&
          !sameModel(identity.model, registered),
      );
      let keepPerCallModel = false;
      if (perCallCandidate) {
        const ref = modelRefOf(identity.model);
        let live: boolean | undefined;
        try {
          live = ref ? await options.isModelAvailable?.(ref) : undefined;
        } catch (err) {
          emitLog('[v2][profile] model catalog lookup failed', {
            sessionID,
            error: String(err),
          });
          live = undefined;
        }
        if (deleted.has(sessionID)) return;
        keepPerCallModel = live !== false;
      }
      if (
        frozen ||
        !profile.model ||
        options.preserveSessionModel?.(sessionID) ||
        keepPerCallModel
      ) {
        // Nothing to switch, or the host already runs a per-call model.
        captured.set(sessionID, { agent, profile });
        options.onSessionCaptured?.(sessionID);
        prune();
        emitLog('[v2][profile] child session captured without a model switch', {
          sessionID,
          agent,
        });
        return;
      }
      // A rejected stale pin must land on a live model: the stored team's
      // frozen profile can name the same retired model as the pin (both
      // froze at creation), so refresh onto the current profile model
      // instead (issue #1689). Capture that whole current profile so the
      // session's temperature/provider options follow the live model rather
      // than the retired one's.
      const currentProfile =
        perCallCandidate && !keepPerCallModel
          ? options.profiles()[agent]
          : undefined;
      const appliedProfile = currentProfile?.model ? currentProfile : profile;
      const targetModel = currentProfile?.model ?? profile.model;
      // Pin the chain generation at profile-capture time — before the
      // awaited switch — so a refresh landing mid-switch cannot pair the
      // old profile with a newer chain generation.
      options.onSessionCaptured?.(sessionID);
      // Bounded and fail-closed: this rejection propagates to the prompt hook
      // and aborts the admission BEFORE any request can run on the wrong
      // model. The host call cannot be cancelled, but a late switch can only
      // affect a later retry, which re-awaits the same idempotent call.
      try {
        await withProfileTimeout(
          options.session.switchModel({
            sessionID,
            model: targetModel,
          }),
          'session profile model switch timed out',
          options.switchTimeoutMs ?? PROFILE_SWITCH_TIMEOUT_MS,
        );
      } catch (err) {
        // Aborted admission: no request ran, so releasing the capture-time
        // pin lets the retry pair a fresh capture with the generation
        // current at that retry instead of keeping this attempt's pin.
        options.onSessionCaptureFailed?.(sessionID);
        throw err;
      }
      if (deleted.has(sessionID)) return;
      captured.set(sessionID, {
        agent,
        profile: appliedProfile,
      });
      prune();
      emitLog('[v2][profile] applied model to child session', {
        sessionID,
        agent,
        model: appliedProfile.model,
      });
    })();
    pending.set(sessionID, task);
    try {
      await task;
    } finally {
      pending.delete(sessionID);
    }
  }

  return {
    effectiveBinding(sessionID) {
      return captured.get(sessionID)?.binding;
    },

    async replaceSessionProfile(sessionID, identity, capture, binding) {
      await pending.get(sessionID);
      if (
        deleted.has(sessionID) ||
        !identity.parentID ||
        !identity.agent ||
        !options.pluginAgents.has(identity.agent)
      )
        throw new Error('Subagent runtime profile identity unavailable');
      const previous = captured.get(sessionID)?.profile;
      const profile = capture.profiles[identity.agent];
      const replacement: FrozenProfile = {
        agent: identity.agent,
        profile: profile
          ? {
              ...profile,
              managedProviderOptionKeys: [
                ...new Set([
                  ...(previous?.managedProviderOptionKeys ?? []),
                  ...Object.keys(previous?.providerOptions ?? {}),
                  ...(profile.managedProviderOptionKeys ?? []),
                ]),
              ],
            }
          : null,
        binding,
      };
      captured.set(sessionID, replacement);
      options.onSessionCaptured?.(sessionID);
      prune();
      return (committed) => {
        if (captured.get(sessionID) !== replacement) return;
        if (committed) delete replacement.binding;
        else {
          // Failed execute leaves native model/history as-is. Release only
          // the uncommitted plugin capture; no rollback or replay is promised.
          captured.delete(sessionID);
          options.onSessionCaptureFailed?.(sessionID);
        }
      };
    },

    remove(sessionID) {
      captured.delete(sessionID);
      deleted.add(sessionID);
      prune();
    },

    ensureSessionProfile: ensure,

    profileForSession(sessionID, agent) {
      const frozen = captured.get(sessionID);
      return frozen && (!agent || frozen.agent === agent)
        ? (frozen.profile ?? undefined)
        : undefined;
    },

    size() {
      return captured.size;
    },
  };
}

/**
 * Carry the set of provider-option keys managed by previous profile
 * generations into the next table. Captured session objects are never mutated;
 * each refresh receives fresh profile records and key arrays.
 */
export function reconcileRuntimeProfileOptionKeys(
  previous: V2AgentRuntimeProfiles,
  next: V2AgentRuntimeProfiles,
): V2AgentRuntimeProfiles {
  return Object.fromEntries(
    [...new Set([...Object.keys(previous), ...Object.keys(next)])].map(
      (agent) => {
        const profile = next[agent] ?? previous[agent];
        const managed = new Set([
          ...(previous[agent]?.managedProviderOptionKeys ?? []),
          ...Object.keys(previous[agent]?.providerOptions ?? {}),
          ...Object.keys(profile.providerOptions ?? {}),
        ]);
        return [
          agent,
          {
            ...profile,
            ...(managed.size > 0
              ? { managedProviderOptionKeys: [...managed].sort() }
              : {}),
          },
        ];
      },
    ),
  );
}

/**
 * Apply a captured profile's temperature/provider options to the context
 * event's mutable `options` record. Only that session's requests are affected;
 * `system`, `messages`, and `tools` are never touched (prompt/tool/prefix
 * bytes stay frozen). Reduced hosts without `options` are left alone.
 */
export function applyRuntimeProfileOptions(
  event: V2SessionContextEvent,
  profile: V2AgentRuntimeProfile | undefined,
  binding?: { inheritedProviderID?: string },
): void {
  if (!profile) return;
  const options = (event as { options?: Record<string, unknown> }).options;
  if (!isRecord(options)) return;
  delete options.temperature;
  if (typeof profile.temperature === 'number') {
    options.temperature = profile.temperature;
  }
  for (const key of new Set([
    ...(profile.managedProviderOptionKeys ?? []),
    ...(binding ? Object.keys(profile.providerOptions ?? {}) : []),
  ])) {
    if (binding && key === 'temperature') continue;
    delete options[key];
  }
  if (binding) {
    const origin = profile.model?.providerID ?? binding.inheritedProviderID;
    if (!origin || origin !== event.model.providerID) return;
  }
  if (profile.providerOptions) {
    for (const [key, value] of Object.entries(profile.providerOptions)) {
      if (binding && key === 'temperature') continue;
      options[key] = value;
    }
  }
}

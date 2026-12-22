import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { log } from '../utils/logger';
import { fromNativeModel, sameEntry } from './model-selection';
import { SessionPresetLocationMismatch } from './preset-rpc';
import type { V2AgentRuntimeProfiles } from './runtime-profiles';
import type { V2Context } from './types';

const model = z
  .object({
    providerID: z.string().min(1),
    id: z.string().min(1),
    variant: z.string().optional(),
  })
  .strict();
const profile = z
  .object({
    model: model.optional(),
    temperature: z.number().finite().optional(),
    providerOptions: z.record(z.string(), z.unknown()).optional(),
    managedProviderOptionKeys: z.array(z.string()).optional(),
    sidebarModel: z.string(),
    sidebarVariant: z.string().optional(),
  })
  .strict();
const bundleSchema = z
  .object({
    presetName: z.string().nullable(),
    fallbackEnabled: z.boolean(),
    profiles: z.record(z.string(), profile),
    chains: z.record(
      z.string(),
      z.array(
        z
          .object({
            id: z.string().min(1),
            variant: z.string().optional(),
          })
          .strict(),
      ),
    ),
    inheritance: z.record(z.string(), z.enum(['session', 'orchestrator'])),
  })
  .strict();
const recordSchema = z
  .object({
    schemaVersion: z.literal(1),
    parentID: z.string().optional(),
    bundle: bundleSchema,
    // Selection provenance. Absent legacy records are explicit: they were
    // written before default bindings existed, so never rewrite them eagerly.
    selection: z.enum(['explicit', 'default']).optional(),
    // Applying to a child changes its descendants, not its own inference.
    execution: bundleSchema.optional(),
    preserveModel: z.boolean().optional(),
    explicitModel: z.boolean().optional(),
    // Only a confirmed Slim switch moves this head; false revokes it.
    explicitLaunch: z
      .union([
        z.literal(false),
        z
          .object({ agent: z.string(), start: z.number().int().nonnegative() })
          .strict(),
      ])
      .optional(),
    inheritedProviderID: z.string().min(1).optional(),
  })
  .strict();

export type SessionTeamBundle = Omit<
  z.infer<typeof bundleSchema>,
  'profiles'
> & {
  profiles: V2AgentRuntimeProfiles;
};

function modelPosition(
  chain: SessionTeamBundle['chains'][string] | undefined,
  selection: unknown,
): number {
  const parsed = model.safeParse(selection);
  if (!parsed.success || !chain) return -1;
  const selected = fromNativeModel(parsed.data);
  // Native selection cannot distinguish identical entries. Use the last
  // occurrence so a retry never revisits the segment between duplicates.
  return chain.findLastIndex((entry) => sameEntry(entry, selected));
}

async function untilAborted<T>(pending: Promise<T>, signal: AbortSignal) {
  let abort = () => {};
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
export type SessionPresetRecord = Omit<
  z.infer<typeof recordSchema>,
  'bundle' | 'execution'
> & {
  bundle: SessionTeamBundle;
  execution?: SessionTeamBundle;
};
export type SessionPresetState = {
  sessionID: string;
  status: 'bound' | 'unbound';
  presetName: string | null;
  /** Present on new bindings; absent legacy records mean explicit. */
  selection?: 'explicit' | 'default';
  affects: 'future-children-only';
  team?: {
    agentModels: Record<string, string>;
    agentVariants: Record<string, string>;
    inheritance: Record<string, 'session' | 'orchestrator'>;
  };
};
/** Per-call execution intent is separate from the inherited team bundle. */
export type SessionTeamAdmission = {
  /** Null explicitly leaves execution to the host, never a missing capture. */
  bundle: SessionTeamBundle | null;
  explicitModel: boolean;
  /** Preset model choice kept for override logging when explicitModel is true. */
  model?: string;
  inheritedProviderID?: string;
  /** Uses captured routing, checking the catalog only if adopting a team. */
  resolveResumeModel?: () => Promise<string | undefined>;
  /** No catalog-compatible override: keep the host's choice for a new child. */
  preserveNativeModel?: true;
  /** Parent binding provenance; absent legacy bindings are explicit. */
  selection?: 'explicit' | 'default';
};

/**
 * Precise identity fields parsed from the ONE host read that guards a
 * preset admission (`session.get` inside the `ensure` transaction). The
 * fields are absent only when the host session info lacks them — a
 * missing `parentID` is a proven root. See `ensureAdmission`.
 */
export interface SessionPresetAdmissionIdentity {
  parentID?: string;
  agent?: string;
  model?: unknown;
  /** The fields came from the host's own identity read inside the same
   * transaction, so absences are definitive and consumers must not
   * re-consult the host to fill them. */
  readonly authoritative: true;
}

/**
 * One-admission reuse view of a session preset binding: the record and
 * the precise identity parsed from the SAME host read, produced by ONE
 * `ensure` transaction (one `session.get` + one storage lookup). The
 * `record` object is the exact object `ensure` would return — the
 * internal cache map stays the single owner; there is no second cached
 * copy. `undefined` when the service is unavailable (reduced host without
 * storage/identity) or when the host reports the id as not found — the
 * advisory absence case. A continuation outside the expected parent also
 * yields `undefined`; a historical unbound child yields
 * `{ record: undefined, identity }`.
 */
export type SessionPresetAdmission = {
  record: SessionPresetRecord | undefined;
  identity: SessionPresetAdmissionIdentity;
};

function assertJSON(value: unknown): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    for (const item of value) assertJSON(item);
    return;
  }
  if (
    typeof value === 'object' &&
    value &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    for (const item of Object.values(value)) assertJSON(item);
    return;
  }
  throw new Error('Session preset snapshot is not JSON');
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Host KV is authoritative. Locks cover only one binding transaction, never
 * native execution. Dispose drains writes before the next activation loads. */
export function createSessionPresets(options: {
  storage: V2Context['storage'];
  session: V2Context['session'];
  directory: string;
  current: () => SessionTeamBundle;
  named: (name: string) => Promise<SessionTeamBundle>;
}) {
  const cache = new Map<string, SessionPresetRecord | undefined>();
  const pending = new Map<string, Promise<unknown>>();
  const available =
    typeof options.storage?.get === 'function' &&
    typeof options.storage?.set === 'function' &&
    typeof options.storage?.remove === 'function' &&
    typeof options.session?.get === 'function';
  let retired = false;
  const key = (id: string) => `session-preset/v1/${id}`;
  const check = (signal?: AbortSignal) => {
    if (retired) throw new Error('Session preset generation retired');
    signal?.throwIfAborted();
  };
  const requireAvailable = () => {
    check();
    if (!available)
      throw new Error(
        'Session presets unavailable: host storage or identity API missing',
      );
  };
  const storage = () => {
    requireAvailable();
    const backend = options.storage;
    if (!backend) throw new Error('Session presets require ctx.storage');
    return backend;
  };
  async function serial<T>(id: string, action: () => Promise<T>): Promise<T> {
    check();
    const task = (pending.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(() => {
        check();
        return action();
      });
    pending.set(id, task);
    try {
      return await task;
    } finally {
      if (pending.get(id) === task) pending.delete(id);
    }
  }
  async function read(
    id: string,
    signal?: AbortSignal,
  ): Promise<SessionPresetRecord | undefined> {
    check(signal);
    try {
      const pending = storage().get(key(id));
      const value = await (signal ? untilAborted(pending, signal) : pending);
      check(signal);
      if (value === undefined) {
        cache.delete(id);
        return undefined;
      }
      assertJSON(value);
      const record = freeze(
        recordSchema.parse(JSON.parse(JSON.stringify(value))),
      );
      cache.set(id, record);
      return record;
    } catch (error) {
      cache.delete(id);
      throw error;
    }
  }
  async function write(
    id: string,
    value: SessionPresetRecord,
    signal?: AbortSignal,
  ) {
    // Optional fields are omitted by construction; reject non-JSON provider data.
    assertJSON(value);
    const record = freeze(
      recordSchema.parse(JSON.parse(JSON.stringify(value))),
    );
    check(signal);
    try {
      await storage().set(key(id), record);
    } catch (error) {
      // A backend may report an uncertain commit. Never retain a stale
      // last-good cache entry instead of consulting KV on the next attempt.
      cache.delete(id);
      throw error;
    }
    // KV commit is authoritative even if cancellation arrived while awaiting
    // it. Still reject the caller/prompt, but do not serve the old cache.
    if (!retired) cache.set(id, record);
    check(signal);
    return record;
  }
  /** Host identity read for one session id, unwrapping the `{data}` envelope.
   * The cast mirrors the previous inline read: a missing envelope still
   * yields a falsy value at runtime, caught by the `!info` guard below. */
  async function readSession(id: string) {
    const session = options.session;
    if (!session || typeof session.get !== 'function') {
      throw new Error('Session preset identity unavailable');
    }
    const response = await session.get({ sessionID: id });
    check();
    const value = response as Record<string, unknown>;
    return (value?.data ?? value) as Record<string, unknown>;
  }
  /** Best-effort parent identity read for the session_move fallback:
   * any failure proves nothing, so it reports absence and the caller
   * keeps the strict rejection. */
  async function readSessionQuiet(id: string) {
    try {
      return await readSession(id);
    } catch {
      return undefined;
    }
  }
  /** Only trust a reported directory when the host confirmed the session ID. */
  function sessionDirectory(
    info: Record<string, unknown> | undefined,
    id: string,
  ): string | undefined {
    if (info?.id !== id) return undefined;
    const location = info.location as { directory?: string } | undefined;
    const directory = location?.directory ?? info.directory;
    return typeof directory === 'string' ? directory : undefined;
  }
  function inPluginDirectory(directory: string | undefined): boolean {
    return (
      directory !== undefined &&
      path.resolve(directory) === path.resolve(options.directory)
    );
  }
  async function identity(id: string, classifyLocationMismatch = false) {
    check();
    if (!id || typeof options.session?.get !== 'function') {
      throw new Error('Session preset identity unavailable');
    }
    const info = await readSession(id);
    const directory = sessionDirectory(info, id);
    if (inPluginDirectory(directory)) return info;
    // #1915: a child that moved itself after creation (session_move)
    // reports a directory outside the plugin's startup directory. Its
    // parent still lives there, so prove provenance through the parent
    // instead of rejecting a live child of this project. A session with
    // no reported directory, no parent, or an unprovable parent keeps
    // the strict rejection below.
    const parentID =
      typeof info?.parentID === 'string' ? info.parentID : undefined;
    let parentDirectory: string | undefined;
    if (directory !== undefined && parentID) {
      parentDirectory = sessionDirectory(
        await readSessionQuiet(parentID),
        parentID,
      );
      if (inPluginDirectory(parentDirectory)) return info;
    }
    const mismatch = 'Session preset session/location mismatch';
    // An unavailable parent proves nothing; preserve the internal failure.
    if (
      classifyLocationMismatch &&
      directory &&
      (!parentID || parentDirectory)
    ) {
      throw new SessionPresetLocationMismatch(mismatch);
    }
    throw new Error(mismatch);
  }
  async function ensureTransaction(
    id: string,
    signal: AbortSignal | undefined,
    explicitModel: boolean | undefined,
    info: Record<string, unknown>,
  ): Promise<SessionPresetRecord | undefined> {
    check(signal);
    const existing = await read(id);
    const parentID =
      typeof info.parentID === 'string' ? info.parentID : undefined;
    if (existing) {
      if (existing.parentID !== parentID)
        throw new Error('Session preset parent identity mismatch');
      // 'default' records how the root was bound, not a live subscription.
      // Only Apply replaces a bound root's team.
      const current =
        existing.explicitLaunch && explicitModel !== undefined
          ? { ...existing, explicitLaunch: false as const }
          : existing;
      if (
        explicitModel === true &&
        (!current.explicitModel || !current.preserveModel)
      ) {
        return write(
          id,
          { ...current, explicitModel: true, preserveModel: true },
          signal,
        );
      }
      if (
        explicitModel === false &&
        (current.explicitModel || current.preserveModel)
      ) {
        const { preserveModel: _preserve, ...rest } = current;
        return write(id, { ...rest, explicitModel: false }, signal);
      }
      return current === existing ? existing : write(id, current, signal);
    }
    if (parentID) {
      // Historical/host-created children have no proven launch snapshot.
      // Keep their native compatibility workflow; never infer a team from
      // the parent's *current* bundle after a create→bind interruption.
      return undefined;
    }
    // First admission of an old, unbound root is migration, not recovery
    // of historical settings. Capture now, not at its first delegation.
    return write(
      id,
      { schemaVersion: 1, bundle: options.current(), selection: 'default' },
      signal,
    );
  }

  function admissionIdentity(
    info: Record<string, unknown>,
  ): SessionPresetAdmissionIdentity {
    return {
      ...(typeof info.parentID === 'string' ? { parentID: info.parentID } : {}),
      ...(typeof info.agent === 'string' ? { agent: info.agent } : {}),
      ...(info.model !== undefined ? { model: info.model } : {}),
      authoritative: true,
    };
  }

  async function ensure(
    id: string,
    signal?: AbortSignal,
    explicitModel?: boolean,
  ) {
    check(signal);
    if (!available) return undefined;
    return serial(id, async () => {
      const info = await absentWhenUnknown(id);
      if (!info) return undefined;
      return ensureTransaction(id, signal, explicitModel, info);
    });
  }
  async function ensureAdmission(
    id: string,
    signal?: AbortSignal,
    explicitModel?: boolean,
    expected?: string | { parentID: string; agent?: string },
  ): Promise<SessionPresetAdmission | undefined> {
    check(signal);
    if (!available) return undefined;
    return serial(id, async () => {
      const info = await absentWhenUnknown(id);
      if (!info) return undefined;
      check(signal);
      if (typeof expected === 'string') {
        // A continuation probe is not a first turn or model selection for an
        // unrelated session. Leave the refusal to the native executor.
        if (info.parentID !== expected) return undefined;
      } else if (
        expected &&
        (info.parentID !== expected.parentID || info.agent !== expected.agent)
      ) {
        throw new Error('Subagent resume identity changed');
      }
      const record = await ensureTransaction(id, signal, explicitModel, info);
      return { record, identity: admissionIdentity(info) };
    });
  }
  /** Advisory lookup: only the public 2.6 SessionNotFoundError becomes
   * absence; the native executor owns the missing-ID refusal. */
  async function absentWhenUnknown(
    id: string,
  ): Promise<Record<string, unknown> | undefined> {
    try {
      return await identity(id);
    } catch (error) {
      if (
        (error as { _tag?: string } | undefined)?._tag ===
        'SessionNotFoundError'
      )
        return undefined;
      throw error;
    }
  }

  async function bindChild(
    id: string,
    parentID: string,
    bundle: SessionTeamBundle,
    signal?: AbortSignal,
    selection?: {
      preserveModel?: boolean;
      explicitModel?: boolean;
      inheritedProviderID?: string;
      /** Parent binding provenance; absent legacy bindings are explicit. */
      selection?: 'explicit' | 'default';
    },
  ) {
    requireAvailable();
    return serial(id, async () => {
      const info = await identity(id);
      if (info.parentID !== parentID)
        throw new Error('Subagent parent identity mismatch');
      const existing = await read(id);
      if (existing) {
        if (
          existing.parentID !== parentID ||
          !isDeepStrictEqual(existing.execution ?? existing.bundle, bundle)
        ) {
          throw new Error(
            'Subagent team binding conflicts with existing snapshot',
          );
        }
        check(signal);
        return existing;
      }
      const agent = typeof info.agent === 'string' ? info.agent : '';
      const start = selection?.explicitModel
        ? modelPosition(bundle.chains[agent], info.model)
        : -1;
      return write(
        id,
        {
          schemaVersion: 1,
          parentID,
          bundle,
          ...(selection?.preserveModel ? { preserveModel: true } : {}),
          explicitModel: selection?.explicitModel === true,
          ...(start >= 0 ? { explicitLaunch: { agent, start } } : {}),
          selection: selection?.selection ?? 'explicit',
          ...(selection?.inheritedProviderID
            ? { inheritedProviderID: selection.inheritedProviderID }
            : {}),
        },
        signal,
      );
    });
  }
  const state = (
    id: string,
    record?: SessionPresetRecord,
  ): SessionPresetState => ({
    sessionID: id,
    status: record ? 'bound' : 'unbound',
    presetName: record?.bundle.presetName ?? null,
    ...(record?.selection ? { selection: record.selection } : {}),
    affects: 'future-children-only',
    ...(record
      ? {
          team: {
            agentModels: Object.fromEntries(
              Object.entries(record.bundle.profiles).map(([agent, profile]) => [
                agent,
                profile.model
                  ? `${profile.model.providerID}/${profile.model.id}`
                  : profile.sidebarModel,
              ]),
            ),
            agentVariants: Object.fromEntries(
              Object.entries(record.bundle.profiles).flatMap(
                ([agent, profile]) => {
                  const variant =
                    profile.model?.variant ?? profile.sidebarVariant;
                  return variant === undefined ? [] : [[agent, variant]];
                },
              ),
            ),
            inheritance: { ...record.bundle.inheritance },
          },
        }
      : {}),
  });
  return {
    available,
    ensure,
    ensureAdmission,
    bindChild,
    async adoptExecution(
      id: string,
      adopted: SessionPresetRecord,
      signal?: AbortSignal,
    ) {
      requireAvailable();
      return serial(id, async () => {
        const info = await identity(id);
        const existing = await read(id);
        if (
          !existing ||
          existing.parentID !== adopted.parentID ||
          info.parentID !== adopted.parentID
        )
          throw new Error('Subagent parent identity mismatch');
        // A concurrent child Apply owns the future-delegation bundle
        // and its selection, while this execution still advances. Persist
        // both in the execution branch below: returning early would skip the
        // required durable commit and swallow storage failures.
        return write(
          id,
          existing.execution
            ? {
                ...adopted,
                bundle: existing.bundle,
                execution: adopted.execution ?? adopted.bundle,
                ...(existing.selection
                  ? { selection: existing.selection }
                  : {}),
              }
            : adopted,
          signal,
        );
      });
    },
    checkActive: check,
    peek: (id: string) => cache.get(id),
    async switchLaunchModel(
      id: string,
      from: unknown,
      to: unknown,
      switchModel: () => Promise<unknown>,
      canAdvance: () => boolean,
      signal: AbortSignal,
    ) {
      return serial(id, async () => {
        check(signal);
        const record = cache.has(id) ? cache.get(id) : await read(id, signal);
        const launch = record?.explicitLaunch;
        if (!record || !launch)
          throw new Error('Session fallback launch revoked');
        const chain = (record.execution ?? record.bundle).chains[launch.agent];
        const checkSelection = async (position: number) => {
          const info = await untilAborted(readSession(id), signal);
          check(signal);
          if (
            !canAdvance() ||
            info?.id !== id ||
            info.parentID !== record.parentID ||
            info.agent !== launch.agent ||
            modelPosition(chain, info.model) !== position
          )
            throw new Error('Session fallback selection changed');
        };
        const next = modelPosition(chain, to);
        if (next <= launch.start || modelPosition(chain, from) !== launch.start)
          throw new Error('Session fallback selection changed');
        await checkSelection(launch.start);
        check(signal);
        if (!canAdvance()) throw new Error('Session fallback turn changed');
        await untilAborted(switchModel(), signal);
        await checkSelection(next);
        if (!canAdvance()) throw new Error('Session fallback turn changed');
        await write(
          id,
          { ...record, explicitLaunch: { ...launch, start: next } },
          signal,
        );
      });
    },
    loadFallbackBinding(id: string, signal: AbortSignal) {
      check(signal);
      if (cache.has(id)) return;
      return serial(id, async () => {
        check(signal);
        if (cache.has(id)) return;
        try {
          const record = await read(id, signal);
          check(signal);
          cache.set(id, record);
        } catch (error) {
          // Only native identity can exclude a child binding after a failed KV read.
          check(signal);
          const info = await untilAborted(readSessionQuiet(id), signal);
          check(signal);
          if (info?.id !== id || info.parentID !== undefined) throw error;
        }
      });
    },
    async readState(id: string) {
      requireAvailable();
      return serial(id, async () => {
        const info = await identity(id, true);
        const record = await read(id);
        if (
          record &&
          record.parentID !==
            (typeof info.parentID === 'string' ? info.parentID : undefined)
        )
          throw new Error('Session preset parent identity mismatch');
        return state(id, record);
      });
    },
    async apply(id: string, name: string, signal?: AbortSignal) {
      requireAvailable();
      return serial(id, async () => {
        const info = await identity(id);
        const previous = await read(id);
        const parentID =
          typeof info.parentID === 'string' ? info.parentID : undefined;
        if (previous && previous.parentID !== parentID)
          throw new Error('Session preset parent identity mismatch');
        if (parentID && !previous)
          throw new Error('Cannot apply to an unbound child');
        const bundle = await options.named(name);
        const record = await write(
          id,
          {
            schemaVersion: 1,
            ...(previous?.preserveModel ? { preserveModel: true } : {}),
            ...(previous?.explicitModel !== undefined
              ? { explicitModel: previous.explicitModel }
              : {}),
            ...(previous?.explicitLaunch !== undefined
              ? { explicitLaunch: previous.explicitLaunch }
              : {}),
            ...(previous?.inheritedProviderID
              ? { inheritedProviderID: previous.inheritedProviderID }
              : {}),
            ...(parentID && previous
              ? { parentID, execution: previous.execution ?? previous.bundle }
              : {}),
            bundle,
            selection: 'explicit',
          },
          signal,
        );
        return state(id, record);
      });
    },
    async remove(id: string) {
      check();
      if (!available) return;
      await serial(id, async () => {
        check();
        cache.delete(id);
        await storage().remove(key(id));
      });
    },
    async dispose() {
      retired = true;
      await Promise.allSettled([...pending.values()]);
      cache.clear();
    },
  };
}

export type SessionPresets = ReturnType<typeof createSessionPresets>;

/** Wrap official execute, never duplicate create/prompt or model selection.
 * Creation binds at progress; continuation installs inference there and commits
 * its snapshot only after execute succeeds (including a running return). */
export function wrapSessionPresetSubagent(options: {
  execute: (input: unknown, context: unknown) => Promise<unknown>;
  presets: SessionPresets;
  capture: (callID: string, parentID: string) => Promise<SessionTeamAdmission>;
  effectiveBinding?: (sessionID: string) => SessionPresetRecord | undefined;
  replaceProfile?: (
    sessionID: string,
    identity: SessionPresetAdmissionIdentity,
    record: SessionPresetRecord,
  ) => Promise<(committed: boolean) => void>;
}) {
  return async (input: unknown, rawContext: unknown): Promise<unknown> => {
    const context = rawContext as {
      sessionID: string;
      id: string;
      signal: AbortSignal;
      progress: (update: Record<string, unknown>) => Promise<void>;
    };
    // Consume the handoff before checking cancellation: even an already
    // interrupted execute must not retain its admission entry until after.
    const admission = await options.capture(context.id, context.sessionID);
    const { bundle } = admission;
    options.presets.checkActive(context.signal);
    if (!bundle) return options.execute(input, rawContext);
    const args = input as Record<string, unknown>;
    const existingID =
      typeof args.sessionID === 'string' ? args.sessionID : undefined;
    const resume = (id: string, explicitModel?: boolean) =>
      options.presets.ensureAdmission(
        id,
        context.signal,
        explicitModel,
        context.sessionID,
      );
    const previous = existingID ? await resume(existingID) : undefined;
    const retained = existingID
      ? options.effectiveBinding?.(existingID)
      : undefined;
    const agent = previous?.identity.agent;
    const sameAgent = Boolean(
      agent && agent === args.agent && bundle.profiles[agent],
    );
    const changed = Boolean(
      previous?.record?.parentID === context.sessionID &&
        sameAgent &&
        agent &&
        bundle.profiles[agent] &&
        options.replaceProfile &&
        // A retained runtime binding needs reconciliation even when KV already
        // matches the target. Conversely, matching runtime must not skip a
        // stale KV commit after a previous submission's write failed.
        (retained ||
          !isDeepStrictEqual(
            previous.record.execution ?? previous.record.bundle,
            bundle,
          )),
    );
    // Unchanged teams retain manual model/fallback selections. Legacy and
    // different-agent continuations keep their existing admission behavior.
    const updateSelection =
      !changed && previous?.record && (admission.explicitModel || !sameAgent);
    options.presets.checkActive(context.signal);
    let resumeModel: string | undefined;
    if (changed && !admission.explicitModel && admission.resolveResumeModel) {
      resumeModel = await admission.resolveResumeModel();
      options.presets.checkActive(context.signal);
    }
    let adopted: SessionPresetRecord | undefined;
    let finishProfile: ((committed: boolean) => void) | undefined;
    let submitted = false;
    let committed = false;
    try {
      const result = await options.execute(
        resumeModel ? { ...args, model: resumeModel } : input,
        {
          ...context,
          progress: async (update: Record<string, unknown>) => {
            options.presets.checkActive(context.signal);
            if (typeof update.sessionID === 'string') {
              if (existingID) {
                if (update.sessionID !== existingID)
                  throw new Error('Subagent resume identity changed');
                const current = await options.presets.ensureAdmission(
                  existingID,
                  context.signal,
                  updateSelection ? admission.explicitModel : undefined,
                  updateSelection || changed
                    ? {
                        parentID: context.sessionID,
                        agent:
                          typeof args.agent === 'string' ? args.agent : agent,
                      }
                    : context.sessionID,
                );
                if (changed && current?.record && !adopted) {
                  // Native selection is already applied. Options retain their
                  // captured inheritance origin, not an explicit override's
                  // provider (the same source used when binding a new child).
                  adopted = {
                    schemaVersion: 1,
                    parentID: context.sessionID,
                    bundle: current.record.execution
                      ? current.record.bundle
                      : bundle,
                    ...(current.record.execution ? { execution: bundle } : {}),
                    preserveModel: true,
                    explicitModel: admission.explicitModel,
                    ...(current.record.explicitLaunch !== undefined
                      ? { explicitLaunch: false as const }
                      : {}),
                    selection: current.record.selection ?? 'explicit',
                    ...(admission.inheritedProviderID
                      ? { inheritedProviderID: admission.inheritedProviderID }
                      : {}),
                  };
                  finishProfile = await options.replaceProfile?.(
                    existingID,
                    current.identity,
                    adopted,
                  );
                }
              } else {
                await options.presets.bindChild(
                  update.sessionID,
                  context.sessionID,
                  bundle,
                  context.signal,
                  {
                    preserveModel:
                      typeof args.model === 'string' ||
                      admission.preserveNativeModel,
                    explicitModel: admission.explicitModel,
                    ...(admission.selection
                      ? { selection: admission.selection }
                      : {}),
                    ...(admission.inheritedProviderID
                      ? { inheritedProviderID: admission.inheritedProviderID }
                      : {}),
                  },
                );
              }
            }
            options.presets.checkActive(context.signal);
            await context.progress(update);
          },
        },
      );
      submitted = true;
      if (
        admission.explicitModel &&
        admission.model &&
        typeof args.model === 'string' &&
        args.model.split('#', 1)[0] !== admission.model.split('#', 1)[0]
      ) {
        log('[v2] subagent model override', {
          sessionID: context.sessionID,
          callID: context.id,
          agent: args.agent ?? agent,
          preset: bundle.presetName,
          presetModel: admission.model,
          requestedModel: args.model,
        });
      }
      if (existingID && adopted) {
        await options.presets.adoptExecution(
          existingID,
          adopted,
          context.signal,
        );
        committed = true;
      }
      return result;
    } finally {
      // A KV error after native success must not strip inference from an
      // already submitted child. Retain the unpersisted effective binding.
      if (!submitted || committed) finishProfile?.(committed);
    }
  };
}

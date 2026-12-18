/**
 * Translate the shared factory's SDK calls into native v2 session calls.
 * Only expose the inputs used by the factory and its hooks.
 *
 * The v2 model-switch semantics (prompts carry no model; `switchModel`
 * must precede the prompt) are encapsulated in the `promptAsync`
 * translation. A failed `switchModel` degrades to a logged
 * steer on the current model for callers that pin a model in the body.
 */

import { isRecord } from '../utils/guards';
import {
  INTERNAL_INITIATOR_METADATA_KEY,
  isInternalInitiatorPart,
} from '../utils/internal-initiator';
import { log } from '../utils/logger';
import { withTimeout } from '../utils/session';
import { admitInternalSynthetic } from './internal-admissions';
import type { V2Context } from './types';

/** v2 model reference translated from a v1 prompt body. */
export interface V2GenerateModelRef {
  id: string;
  providerID: string;
  variant?: string;
}

export interface ExperimentalV2 {
  switchModel: (
    sessionID: string,
    model: V2GenerateModelRef,
  ) => Promise<unknown>;
  readonly modelDomain: Pick<V2Context['model'], 'list'>;
  readonly session: Pick<V2Context['session'], 'get' | 'synthetic'>;
  readonly wait: V2Context['session']['wait'];
}

/** Directory from the host-reported location. */
export function resolveV2Directory(ctx: V2Context): string {
  return ctx.location.directory;
}

/** Accept both Hono-style ({path:{id}}) and flat ({sessionID}) calls. */
function sessionIDOf(args: Record<string, unknown>): string {
  return (
    (args?.path as { id?: string } | undefined)?.id ??
    (args?.sessionID as string | undefined) ??
    ''
  );
}

/** Join the text parts of a v1 prompt body into v2 prompt text. */
function textFromBody(args: Record<string, unknown>): string {
  const body = (args?.body ?? {}) as {
    parts?: Array<{ type?: string; text?: string }>;
  };
  const parts = Array.isArray(body.parts) ? body.parts : [];
  return parts
    .filter((p) => p?.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text as string)
    .join('\n');
}

/** Map non-text v1 prompt parts (images, files) into v2 prompt `files`
 * entries. A v1-style body must not silently drop attachments: v1's prompt
 * API carries parts natively, so a text-only translation would resend an
 * attachment-dependent request without its content. Parts whose
 * uri cannot be derived are logged and skipped (honest degradation). */
function filesFromBody(
  args: Record<string, unknown>,
): Array<{ uri: string; name?: string }> {
  const body = (args?.body ?? {}) as {
    parts?: Array<Record<string, unknown>>;
  };
  const parts = Array.isArray(body.parts) ? body.parts : [];
  const files: Array<{ uri: string; name?: string }> = [];
  for (const p of parts) {
    if (!p || typeof p !== 'object') continue;
    if (p.type === 'text') continue;
    const uri = [p.uri, p.url].find((v) => typeof v === 'string' && v) as
      | string
      | undefined;
    if (!uri) {
      log('[v2][shim] non-text prompt part without uri dropped', {
        type: typeof p.type === 'string' ? p.type : 'unknown',
      });
      continue;
    }
    const name =
      (p.filename as string | undefined) ?? (p.name as string | undefined);
    files.push({ uri, ...(name ? { name } : {}) });
  }
  return files;
}

/** v2 transcript message (content parts) → v1 SDK message view
 * (`{info: {id, role}, parts}`) expected by the v1 pipeline.
 *
 * Terminal metadata is preserved, not reduced: `session.context` returns
 * full `SessionMessage.Info` entries (schema-verified upstream), where
 * assistant entries carry `time.completed` (set when the turn
 * finalizes), `finish`, and `error`, and tool parts carry `state.status`
 * in the v1 vocabulary. The old `{id, role}`-only reduction degraded
 * downstream classification: completion times and finish/error states
 * were invisible (live-verified 2.0.8 incident).
 *
 * The 2.0.8 `idle` marker (`{type: 'idle', time, outcome}`) trails every
 * finished session. It is a lifecycle boundary, never content, and has
 * no v1 transcript equivalent, so it maps to the v1 `system` role — the
 * role transcript consumers already skip when scanning for the trailing
 * turn. Every other entry keeps its v2 role name. */
function messageTime(time: unknown): Record<string, unknown> | undefined {
  if (typeof time === 'number' && Number.isFinite(time))
    return { created: time };
  if (!isRecord(time)) return undefined;
  return time;
}

function toV1Message(m: Record<string, unknown>) {
  const sourceType = typeof m.type === 'string' ? m.type : undefined;
  const role =
    sourceType === 'idle' || sourceType === 'model-switched'
      ? 'system'
      : (sourceType ?? m.role);
  const time = messageTime(m.time);
  const contentParts = Array.isArray(m.content)
    ? (m.content as Array<Record<string, unknown>>).map((part) => ({ ...part }))
    : [];
  const text =
    contentParts.length === 0 && typeof m.text === 'string'
      ? m.text
      : contentParts.length === 0 &&
          isRecord(m.payload) &&
          typeof m.payload.text === 'string'
        ? m.payload.text
        : undefined;
  return {
    info: {
      id: m.id,
      role,
      ...(typeof sourceType === 'string' ? { sourceType } : {}),
      ...(typeof m.agent === 'string' ? { agent: m.agent } : {}),
      ...(typeof m.parentID === 'string' ? { parentID: m.parentID } : {}),
      ...(typeof m.outcome === 'string' ? { outcome: m.outcome } : {}),
      ...(typeof m.status === 'string' ? { status: m.status } : {}),
      ...(time ? { time } : {}),
      ...(m.finish !== undefined ? { finish: m.finish } : {}),
      ...(m.rawFinish !== undefined ? { rawFinish: m.rawFinish } : {}),
      ...(m.error !== undefined ? { error: m.error } : {}),
    },
    parts:
      text === undefined
        ? contentParts
        : [
            {
              type: 'text',
              text,
              ...(sourceType === 'synthetic' ? { synthetic: true } : {}),
              ...(sourceType === 'synthetic' && isRecord(m.metadata)
                ? { metadata: m.metadata }
                : {}),
            },
          ],
  };
}

/** v1 body model (`{providerID, modelID}`) → v2 model ref
 * (`{id, providerID}`). */
function modelRefFromBody(body: {
  model?: {
    id?: string;
    modelID?: string;
    providerID?: string;
    variant?: string;
  };
}): V2GenerateModelRef | undefined {
  const model = body.model;
  if (!model) return undefined;
  const id = model.id ?? model.modelID ?? '';
  const providerID = model.providerID ?? '';
  return id && providerID
    ? {
        id,
        providerID,
        ...(typeof model.variant === 'string'
          ? { variant: model.variant }
          : {}),
      }
    : undefined;
}

/**
 * Internal-initiator marker for v2 prompts: the v1 part metadata is lost
 * in the text-only v2 translation, so the marker travels as prompt
 * `metadata` (accepted and propagated by the v2 session.prompt endpoint
 * and its hook). The session-prompt bridge restores it onto the rebuilt
 * v1 parts view so `isInternalInitiatorPart` consumers can distinguish
 * internal admissions from external user activity.
 */
function internalInitiatorMetadataFromBody(
  args: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const body = (args?.body ?? {}) as {
    parts?: Array<Record<string, unknown>>;
  };
  const parts = Array.isArray(body.parts) ? body.parts : [];
  const internalParts = parts.filter((part) => isInternalInitiatorPart(part));
  if (internalParts.length === 0) return undefined;
  return { [INTERNAL_INITIATOR_METADATA_KEY]: true };
}

/**
 * Pure-internal routing gate: ONLY bodies whose every part is an internal
 * initiator may take the session.synthetic admission. Mixed bodies (user
 * parts with an appended internal part) must stay on session.prompt so they
 * remain persisted user input and keep their file attachments (the synthetic
 * branch forwards text only). See the mixed-replay regression test and
 * the greptile P1 review on #1158.
 */
function isPureInternalInitiatorBody(args: Record<string, unknown>): boolean {
  const body = (args?.body ?? {}) as {
    parts?: Array<Record<string, unknown>>;
  };
  const parts = Array.isArray(body.parts) ? body.parts : [];
  return (
    parts.length > 0 && parts.every((part) => isInternalInitiatorPart(part))
  );
}

/**
 * Map one v2 `Session.Info` to the v1 list shape the shim's consumers
 * read (interview dashboard directory discovery: `directory`,
 * `time.updated`; identity fields for any future consumer). Only fields
 * with the right type are copied — nothing is fabricated (no invented
 * `version`/`title` defaults).
 */
function toV1SessionInfo(
  info: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof info.id === 'string') out.id = info.id;
  if (typeof info.parentID === 'string') out.parentID = info.parentID;
  if (typeof info.projectID === 'string') out.projectID = info.projectID;
  if (typeof info.title === 'string') out.title = info.title;
  if (typeof info.agent === 'string') out.agent = info.agent;
  // v2 Session.Info.outcome appears only on terminal transition.
  if (typeof info.outcome === 'string') out.outcome = info.outcome;
  if (isRecord(info.model)) out.model = info.model;
  if (isRecord(info.metadata)) out.metadata = info.metadata;
  // v2 carries the directory on `location` (Location.Ref); v1 had it flat.
  if (isRecord(info.location)) {
    if (typeof info.location.directory === 'string') {
      out.directory = info.location.directory;
    }
  }
  if (typeof info.directory === 'string') out.directory = info.directory;
  if (isRecord(info.time)) {
    const time: Record<string, unknown> = {};
    if (typeof info.time.created === 'number') time.created = info.time.created;
    if (typeof info.time.updated === 'number') time.updated = info.time.updated;
    if (typeof info.time.idle === 'number') time.idle = info.time.idle;
    if (Object.keys(time).length > 0) out.time = time;
  }
  return out;
}

/**
 * v1 `client.session.list` over v2 cursor pages. Refuse incomplete reads
 * after 1000 sessions or 4 seconds.
 */
export function createSessionListShim(
  s: V2Context['session'],
): (args: Record<string, unknown>) => Promise<{ data: unknown[] }> {
  return async (args) => {
    const query = (isRecord(args?.query) ? args.query : args) as Record<
      string,
      unknown
    >;
    const input: Record<string, unknown> = {};
    if (typeof query.directory === 'string' && query.directory) {
      input.directory = query.directory;
    }
    if (query.parentID === null || query.parentID === 'null') {
      input.parentID = null;
    } else if (typeof query.parentID === 'string' && query.parentID !== '') {
      input.parentID = query.parentID;
    }
    const sessions: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    const deadline = performance.now() + 4_000;
    let cursor: string | undefined;
    // Twenty data pages plus one empty terminal probe.
    for (let pageNumber = 0; pageNumber <= 20; pageNumber++) {
      const remaining = deadline - performance.now();
      const timeout = '[v2] session.list read budget exceeded';
      if (remaining <= 0) throw new Error(timeout);
      const page = await withTimeout(
        s.list(cursor ? { cursor, limit: 50 } : { ...input, limit: 50 }),
        remaining,
        timeout,
      );
      if (performance.now() >= deadline) throw new Error(timeout);
      const entries = isRecord(page) ? page.data : undefined;
      if (!Array.isArray(entries) || !entries.every(isRecord)) {
        throw new Error('[v2] session.list returned an invalid page');
      }
      const cursorPage = isRecord(page) ? page.cursor : undefined;
      if (!isRecord(cursorPage)) {
        throw new Error('[v2] session.list returned an invalid cursor');
      }
      const next = cursorPage.next ?? undefined;
      if (next !== undefined && (typeof next !== 'string' || !next)) {
        throw new Error('[v2] session.list returned an invalid cursor');
      }
      if (next && (entries.length === 0 || entries.length > 50)) {
        throw new Error('[v2] session.list returned an invalid continuation');
      }
      if (sessions.length + entries.length > 1000) {
        throw new Error('[v2] session.list exceeded its 1000-session capacity');
      }
      sessions.push(...entries);
      if (!next) return { data: sessions.map(toV1SessionInfo) };
      cursor = next as string;
      if (seen.has(cursor)) {
        throw new Error('[v2] session.list repeated a cursor');
      }
      seen.add(cursor);
    }
    throw new Error('[v2] session.list exceeded its page capacity');
  };
}

/** Build the v1-compatible client view over the native v2 session API. */
export function buildPluginInput(ctx: V2Context): Record<string, unknown> {
  const s = ctx.session;
  const permission = ctx.permission;
  const client = {
    session: {
      get: async (
        args: Record<string, unknown> & { signal?: AbortSignal },
      ) => ({
        data: await s.get(
          { sessionID: sessionIDOf(args) },
          args.signal ? { signal: args.signal } : undefined,
        ),
      }),
      abort: (args: Record<string, unknown>) =>
        s.interrupt({ sessionID: sessionIDOf(args), resume: false }),
      messages: async (
        args: Record<string, unknown> & { signal?: AbortSignal },
      ) => {
        const query = isRecord(args?.query) ? args.query : undefined;
        const limit = query?.limit;
        const hasLimit =
          typeof limit === 'number' && Number.isFinite(limit) && limit > 0;
        const raw = await s.context(
          { sessionID: sessionIDOf(args) },
          args.signal ? { signal: args.signal } : undefined,
        );
        if (!Array.isArray(raw) || !raw.every(isRecord)) {
          throw new Error('[v2] session.context did not return an array');
        }
        const cut = raw.some(
          (message) =>
            message.type === 'compaction' && message.status === 'completed',
        );
        const tail = hasLimit
          ? raw.slice(Math.max(0, raw.length - Math.floor(limit)))
          : raw;
        return {
          data: tail.map(toV1Message),
          page: {
            source: 'session.context',
            complete: !cut && tail.length === raw.length,
          },
        };
      },
      list: createSessionListShim(s),
      prompt: async (
        args: Record<string, unknown> & { beforeSend?: () => void },
      ) => {
        const body = isRecord(args.body) ? args.body : {};
        if (['model', 'variant'].some((key) => body[key] !== undefined)) {
          throw new Error(
            '[v2] session.prompt cannot represent selection overrides (agent/model/variant); inherit the persisted session selection',
          );
        }
        // The flat prompt API inherits the persisted agent; a caller's agent
        // is an identity assertion, not a request to switch selection.
        if (body.agent !== undefined) {
          const session = await withTimeout(
            s.get({ sessionID: sessionIDOf(args) }),
            5_000,
            '[v2] session.prompt agent identity lookup timed out',
          );
          if (
            typeof body.agent !== 'string' ||
            !body.agent ||
            !isRecord(session) ||
            session.agent !== body.agent
          ) {
            throw new Error(
              '[v2] session.prompt cannot represent selection overrides: agent must match the persisted session agent',
            );
          }
        }
        const files = filesFromBody(args);
        // Revalidate the caller's disposal/lease fence after identity lookup.
        args.beforeSend?.();
        return s.prompt({
          sessionID: sessionIDOf(args),
          text: textFromBody(args),
          ...(body.noReply === true
            ? ({ delivery: 'queue', resume: false } as const)
            : ({ delivery: 'steer' } as const)),
          ...(files.length > 0 ? { files } : {}),
        });
      },
      promptAsync: async (
        args: Record<string, unknown> & {
          delivery?: 'steer' | 'queue';
          resume?: boolean;
          modelSelection?: 'inherit';
        },
      ) => {
        const delivery = args?.delivery === 'queue' ? 'queue' : 'steer';
        const body = (args?.body ?? {}) as Parameters<
          typeof modelRefFromBody
        >[0] & {
          messageID?: string;
          parts?: Array<{ type?: string; text?: string }>;
        };
        const metadata = internalInitiatorMetadataFromBody(args);
        const ref = modelRefFromBody(body);
        // Lifecycle continuations inherit the persisted selection, not a
        // stale body pin. Other callers (e.g. interview) retain pin semantics.
        const inheritPersistedSelection = args?.modelSelection === 'inherit';
        if (ref && !inheritPersistedSelection) {
          let skipSwitch = false;
          try {
            const info = await s.get({ sessionID: sessionIDOf(args) });
            const current = isRecord(info) ? info.model : undefined;
            skipSwitch =
              isRecord(current) &&
              current.providerID === ref.providerID &&
              current.id === ref.id;
          } catch {
            // Cannot prove the pin matches; attempt the model switch.
          }
          if (skipSwitch) {
            log(
              '[v2][shim] pin matches current model; variant-preserving skip of session.switchModel',
              { id: sessionIDOf(args), model: ref },
            );
          } else {
            // A failed switch must not drop the load-bearing continuation.
            try {
              await s.switchModel({
                sessionID: sessionIDOf(args),
                model: ref,
              });
            } catch (err) {
              log('[v2][shim] session.switchModel failed', {
                id: sessionIDOf(args),
                model: ref,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          }
        } else if (inheritPersistedSelection && ref) {
          log(
            '[v2][shim] internal continuation inherits persisted host selection; skip session.switchModel',
            { id: sessionIDOf(args), model: ref },
          );
        }
        // Pure internal input is synthetic; mixed/user input must persist
        // as a prompt with its attachments.
        if (isPureInternalInitiatorBody(args)) {
          return admitInternalSynthetic(s, {
            sessionID: sessionIDOf(args),
            text: textFromBody(args),
            description: 'oh-my-opencode-slim internal initiator',
            delivery,
            resume: args?.resume !== false,
          });
        }
        const files = filesFromBody(args);
        return s.prompt({
          sessionID: sessionIDOf(args),
          ...(body.messageID ? { id: body.messageID } : {}),
          text: textFromBody(args),
          delivery,
          ...(files.length > 0 ? { files } : {}),
          ...(metadata ? { metadata } : {}),
          ...(typeof args?.resume === 'boolean' ? { resume: args.resume } : {}),
        });
      },
    },
    permission: {
      list: permission.list.bind(permission),
      get: permission.get.bind(permission),
      reply: (args: Record<string, unknown>) =>
        permission.reply({
          sessionID:
            typeof args.sessionID === 'string'
              ? args.sessionID
              : sessionIDOf(args),
          requestID: typeof args.requestID === 'string' ? args.requestID : '',
          decision:
            args.decision === 'always' || args.decision === 'reject'
              ? args.decision
              : args.reply === 'always' || args.reply === 'reject'
                ? args.reply
                : 'once',
          ...(typeof args.message === 'string'
            ? { message: args.message }
            : {}),
        }),
    },
    app: {
      log: async (args?: Record<string, unknown>) => {
        const body = (args?.body ?? args) as
          | { level?: string; message?: string }
          | undefined;
        const level = body?.level ?? 'info';
        log(`[v2][host-log] ${level}: ${body?.message ?? ''}`);
      },
    },
    tui: {
      showToast: async (args?: Record<string, unknown>) => {
        const body = (args?.body ?? args) as { message?: string } | undefined;
        log('[v2][shim] tui.showToast (no-op on v2)', {
          message: body?.message,
        });
      },
    },
  };
  const directory = resolveV2Directory(ctx);
  return {
    client,
    hostAppName: ctx.app.name,
    directory,
    worktree: directory,
    experimental_v2: {
      modelDomain: ctx.model,
      wait: s.wait.bind(s),
      switchModel: (sessionID: string, model: V2GenerateModelRef) =>
        s.switchModel({ sessionID, model }),
      session: s,
    },
  };
}

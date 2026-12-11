import type { Server } from 'node:http';
import type { InterviewConfig, PluginConfig } from '../config';
import type { ForegroundFallbackManager } from '../hooks/foreground-fallback';
import { releaseInterviewDocumentsForSession } from '../interview/document';
import { createInterviewManager } from '../interview/manager';
import type { InterviewSessionRuntime } from '../interview/runtime';
import type { createInterviewService } from '../interview/service';
import type { InterviewMessage } from '../interview/types';
import type { InterviewSubmitStateService } from '../tools/interview-submit-state';
import { log } from '../utils/logger';
import { createSessionListShim, resolveV2Directory } from './client-shim';
import {
  createInternalSyntheticMessageID,
  recordInternalAdmission,
} from './internal-admissions';
import { resolveV2EventPayload } from './runtime-profiles';
import {
  createSessionSubmit,
  MARKER_PREFIX,
  replayMarkerExpansions,
  type V1CommandBeforeHook,
} from './session-submit';
import type {
  V2CommandDraft,
  V2Context,
  V2Session,
  V2SessionContextEvent,
} from './types';

const INTERVIEW_COMMAND_MARKER =
  '<omos-interview-command>$ARGUMENTS</omos-interview-command>';

const IMPLEMENT_COMMAND_MARKER =
  '<omos-implement-command>$ARGUMENTS</omos-implement-command>';

// v2 writes the marker as the entire submitted prompt, so it must end the
// text and only MARKER_PREFIX annotations may precede it. A user-typed
// embedded marker must not hijack dispatch in the merged context hook.
const INTERVIEW_MARKER_PATTERN = new RegExp(
  String.raw`${MARKER_PREFIX}<omos-interview-command>\s*([\s\S]*?)\s*<\/omos-interview-command>\s*$`,
  'u',
);
const IMPLEMENT_MARKER_PATTERN = new RegExp(
  String.raw`${MARKER_PREFIX}<omos-implement-command>\s*([\s\S]*?)\s*<\/omos-implement-command>\s*$`,
  'u',
);

/** Render the `/interview` command marker with the given arguments. */
export function markerText(args: string): string {
  // Function replacer: a string replacer would interpret `$`-sequences in
  // args (`$&`, `` $` ``, `$$`, ...) instead of emitting them byte-exact.
  return INTERVIEW_COMMAND_MARKER.replace('$ARGUMENTS', () => args);
}

/** Render the `/implement` command marker with the given arguments. */
function implementMarkerText(args: string): string {
  return IMPLEMENT_COMMAND_MARKER.replace('$ARGUMENTS', () => args);
}

function toInterviewMessages(event: V2SessionContextEvent): InterviewMessage[] {
  return event.messages.map((message) => ({
    info: { role: message.role, id: message.id },
    // Tool parts are intentionally dropped because interview parsing consumes
    // the textual transcript only.
    parts: message.content.flatMap((part) =>
      typeof part.text === 'string' ? [{ type: 'text', text: part.text }] : [],
    ),
  }));
}

export interface V2InterviewBridge {
  /** Lazily creates the single manager (and its service) on first access. */
  readonly service: ReturnType<typeof createInterviewService>;
  /** Submit-tool surface that never forces manager construction. */
  readonly submitService: InterviewSubmitStateService;
  readonly runtime: InterviewSessionRuntime;
  registerCommand(draft: V2CommandDraft): void;
  handleContext(event: V2SessionContextEvent): Promise<void>;
  handleEvent(event: Record<string, unknown>): Promise<void>;
  getTranscript(sessionID: string): InterviewMessage[];
  dispose(): Promise<void>;
}

export function createV2InterviewBridge(
  ctx: V2Context,
  config?: InterviewConfig,
  options: {
    /** Whether the /interview command is enabled for this host. */
    commandEnabled?: boolean;
    /** Whether the /implement command is enabled for this host. */
    implementEnabled?: boolean;
    /** Already-listening server for the dashboard role to adopt. */
    server?: Server;
    refusalOutcome?: ForegroundFallbackManager['pendingRefusalOutcome'];
  } = {},
): V2InterviewBridge {
  const transcripts = new Map<string, InterviewMessage[]>();
  const commandContexts = new Set<string>();
  const pendingNotices = new Map<string, string[]>();
  const refusedMessages = new Map<string, string>();
  const coldDeletedSessions = new Set<string>();
  const maxColdDeletedSessions = 512;
  let disposed = false;
  // Reduced hosts may omit the session domain entirely.
  const methods = (ctx.session ?? {}) as V2Session;
  const submitUserText = createSessionSubmit(ctx);

  const runtime: InterviewSessionRuntime = {
    messages: async (sessionID) =>
      disposed ? [] : (transcripts.get(sessionID) ?? []),
    notify: async (sessionID, text) => {
      if (disposed) return;
      if (commandContexts.has(sessionID)) {
        const notices = pendingNotices.get(sessionID) ?? [];
        notices.push(text);
        pendingNotices.set(sessionID, notices);
        return;
      }
      // synthetic only — no prompt fallback: `resume: false` admits the
      // input WITHOUT waking the session, mirroring the v1 noReply prompt
      // (a prompt fallback would double-send and wake the loop).
      if (typeof methods.synthetic !== 'function') {
        log('[v2][interview] synthetic unavailable for notify', { sessionID });
        return;
      }
      try {
        const description = text
          .replace(/\s*\[system status:[^\]]*\]\s*$/, '')
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
          .join(' · ');
        await methods.synthetic({
          sessionID,
          text,
          description,
          resume: false,
        });
      } catch (err) {
        log('[v2][interview] synthetic notify failed', {
          sessionID,
          err: String(err),
        });
      }
    },
    continue: async (sessionID, text) => {
      if (disposed) throw new Error('[v2][interview] bridge disposed');
      if (typeof methods.synthetic !== 'function') {
        throw new Error('session.synthetic is unavailable');
      }
      const id = createInternalSyntheticMessageID();
      recordInternalAdmission(sessionID, id);
      await methods.synthetic({
        sessionID,
        id,
        text,
        description: 'Interview update',
        resume: true,
      });
    },
    rename: async (sessionID, title) => {
      if (disposed) return;
      // Renames go through session.update({sessionID, title}).
      if (typeof methods.update !== 'function') {
        log('[v2][interview] session rename unavailable', { sessionID });
        return;
      }
      try {
        await methods.update({ sessionID, title });
      } catch (err) {
        log('[v2][interview] session rename failed', {
          sessionID,
          err: String(err),
        });
      }
    },
  };

  const interviewDirectory = resolveV2Directory(ctx);
  const pluginContext = { directory: interviewDirectory } as never;
  type InterviewManager = ReturnType<typeof createInterviewManager>;
  // The dashboard role serves cross-process browsing and recovery before any
  // command, so an explicitly configured dashboard (or an adopted server)
  // starts eagerly. Default hosts stay lazy: unrelated sessions must not
  // construct the manager or accumulate per-session service state.
  const eagerDashboard =
    config?.dashboard === true ||
    (config?.port ?? 0) > 0 ||
    options.server !== undefined;
  let manager: InterviewManager | undefined;

  function getManager(): InterviewManager {
    if (disposed) {
      throw new Error('[v2][interview] bridge disposed');
    }
    manager ??= createInterviewManager(
      pluginContext,
      { interview: config } as PluginConfig,
      {
        runtime,
        sessionClient: { list: createSessionListShim(methods) } as never,
        server: options.server,
        hostFlavor: 'v2',
      },
    );
    return manager;
  }

  if (eagerDashboard) getManager();

  function registerCommand(draft: V2CommandDraft): void {
    // v2 command drafts are add-only. `/interview` renders its marker as a
    // user prompt; the context hook below consumes it.
    if (typeof draft.add !== 'function') {
      log('[v2][interview] command draft has no add');
      return;
    }
    if (options.commandEnabled !== false) {
      draft.add({
        name: 'interview',
        description: 'Open a localhost interview UI for a feature idea',
        execute: async (invocation) => {
          // Never throw: v2 surfaces command execution errors to the user.
          try {
            await submitUserText(
              invocation?.sessionID ?? '',
              markerText(invocation?.prompt?.text ?? ''),
            );
          } catch (err) {
            log('[v2][interview] command execute failed', String(err));
          }
        },
      });
    }
    if (options.implementEnabled !== false) {
      draft.add({
        name: 'implement',
        description: 'Read the completed interview markdown and implement it',
        execute: async (invocation) => {
          try {
            await submitUserText(
              invocation?.sessionID ?? '',
              implementMarkerText(invocation?.prompt?.text ?? ''),
            );
          } catch (err) {
            log(
              '[v2][interview] implement command execute failed',
              String(err),
            );
          }
        },
      });
    }
  }

  function isManagedInterviewSession(sessionID: string): boolean {
    return (
      transcripts.has(sessionID) ||
      // Inspect an already-constructed manager only; this runs on every
      // context/event, so it must never force construction.
      Boolean(manager?.service.getActiveInterviewId(sessionID))
    );
  }

  const commandBefore: V1CommandBeforeHook = async (input, output) => {
    if (disposed) return;
    const active = getManager();
    commandContexts.add(input.sessionID);
    try {
      // A marker is expanded inside an active native execution. The first
      // execution.started event preceded lazy construction, so seed the
      // existing busy tracker here without recording unrelated sessions.
      await active.handleEvent({
        event: {
          type: 'session.status',
          properties: { sessionID: input.sessionID, status: { type: 'busy' } },
        },
      });
      if (disposed) return;
      await active.handleCommandExecuteBefore(input, output);
    } finally {
      commandContexts.delete(input.sessionID);
    }
  };

  async function handleContext(event: V2SessionContextEvent): Promise<void> {
    if (disposed) return;
    await replayMarkerExpansions(
      event,
      commandBefore,
      (text) => {
        const parse = (name: string, pattern: RegExp) => {
          const match = text.match(pattern);
          if (!match) return undefined;
          const [, prefix, args] = match;
          return { name, args, ...(prefix.trim() ? { prefix } : {}) };
        };
        return (
          (options.commandEnabled !== false
            ? parse('interview', INTERVIEW_MARKER_PATTERN)
            : undefined) ??
          (options.implementEnabled !== false
            ? parse('implement', IMPLEMENT_MARKER_PATTERN)
            : undefined)
        );
      },
      (index) =>
        !event.messages
          .slice(index + 1)
          .some(
            (message) =>
              message.role === 'assistant' || message.role === 'tool',
          ),
      () => {
        if (!disposed) {
          transcripts.set(event.sessionID, toInterviewMessages(event));
        }
      },
    );
    if (!disposed && isManagedInterviewSession(event.sessionID)) {
      transcripts.set(event.sessionID, toInterviewMessages(event));
    }
  }

  async function handleEvent(event: Record<string, unknown>): Promise<void> {
    if (disposed) return;
    const type = typeof event.type === 'string' ? event.type : '';
    // Data-first: live v2 hosts key the event payload under `data` (the
    // OpenCodeEvent wire shape); `properties` is the legacy/test spelling.
    // Reading only `properties` left this handler dead on live v2 for ALL
    // events. handleContext is unaffected (different event type).
    const properties = resolveV2EventPayload(event);
    const sessionID =
      (typeof properties.sessionID === 'string' && properties.sessionID) ||
      ((properties.info as { id?: string } | undefined)?.id ?? '');
    if (!sessionID) return;

    const managed = isManagedInterviewSession(sessionID);
    // Sessions owned through an in-flight command or a queued notice still
    // need their own lifecycle events; everything else is unrelated and must
    // not reach the manager (which would record per-session state).
    const owned =
      managed ||
      commandContexts.has(sessionID) ||
      pendingNotices.has(sessionID) ||
      refusedMessages.has(sessionID);
    if (type === 'session.text.ended') {
      if (!managed) return;
      const { assistantMessageID, ordinal, text } = properties;
      if (
        typeof assistantMessageID !== 'string' ||
        typeof ordinal !== 'number' ||
        !Number.isInteger(ordinal) ||
        ordinal < 0 ||
        typeof text !== 'string'
      )
        return;
      const messages = transcripts.get(sessionID) ?? [];
      let message = messages.find(
        (item) =>
          item.info?.role === 'assistant' &&
          item.info.id === assistantMessageID,
      );
      if (!message) {
        message = {
          info: { role: 'assistant', id: assistantMessageID },
          parts: [],
        };
        messages.push(message);
      }
      message.parts ??= [];
      message.parts[ordinal] = { type: 'text', text };
      transcripts.set(sessionID, messages);
      return;
    }
    if (type === 'session.deleted') {
      transcripts.delete(sessionID);
      pendingNotices.delete(sessionID);
      refusedMessages.delete(sessionID);
      if (manager) {
        // A created manager owns the full deletion path (abandonment plus the
        // durable owner release above), so every deletion reaches it.
        await manager.handleEvent({
          event: { type: 'session.deleted', properties: { sessionID } },
        });
        return;
      }
      // Cold bridge in per-session mode: durable frontmatter ownership
      // outlives this process, so release the persisted owner directly
      // instead of constructing a manager for one cleanup event.
      if (coldDeletedSessions.has(sessionID)) return;
      const released = await releaseInterviewDocumentsForSession(
        interviewDirectory,
        config?.outputFolder,
        sessionID,
      );
      if (released) {
        coldDeletedSessions.add(sessionID);
        if (coldDeletedSessions.size > maxColdDeletedSessions) {
          const oldest = coldDeletedSessions.values().next().value;
          if (oldest !== undefined) coldDeletedSessions.delete(oldest);
        }
      }
      return;
    }

    if (
      managed &&
      type === 'session.step.failed' &&
      properties.finish === 'content-filter' &&
      typeof properties.assistantMessageID === 'string'
    ) {
      refusedMessages.set(sessionID, properties.assistantMessageID);
      return;
    }

    if (
      type === 'session.execution.started' ||
      type === 'session.execution.succeeded' ||
      type === 'session.execution.failed' ||
      type === 'session.execution.interrupted'
    ) {
      if (!owned) return;
      // Live v2 publishes lifecycle as durable `session.execution.*` events
      // and no longer streams busy/idle `session.status` (see
      // event-adapter.ts). The bridge receives the RAW event, so without this
      // mapping the v2 service never sees a turn end and never posts notices.
      const statusType = type === 'session.execution.started' ? 'busy' : 'idle';
      const messageID = refusedMessages.get(sessionID);
      const deliver = async () => {
        if (disposed) return;
        if (statusType === 'idle') {
          const notices = pendingNotices.get(sessionID) ?? [];
          pendingNotices.delete(sessionID);
          for (const text of notices) await runtime.notify(sessionID, text);
        }
        if (disposed) return;
        await manager?.handleEvent({
          event: {
            type: 'session.status',
            properties: { sessionID, status: { type: statusType } },
          },
        });
      };
      const outcome =
        type === 'session.execution.failed' && messageID
          ? options.refusalOutcome?.(sessionID, messageID)
          : undefined;
      if (outcome) {
        void outcome
          .catch(() => undefined)
          .then((model) => {
            if (refusedMessages.get(sessionID) !== messageID) return;
            refusedMessages.delete(sessionID);
            if (!model) return deliver();
          })
          .catch((err) =>
            log('[v2][interview] deferred idle failed', String(err)),
          );
      } else {
        refusedMessages.delete(sessionID);
        await deliver();
      }
      return;
    }

    if (type === 'session.status') {
      if (!owned) return;
      await manager?.handleEvent({
        event: { type, properties },
      });
    }
  }

  const submitService: InterviewSubmitStateService = {
    getActiveInterviewId: (sessionID) =>
      disposed
        ? null
        : (manager?.service.getActiveInterviewId(sessionID) ?? null),
    submitState: (sessionID, state, messageID) => {
      if (disposed || !manager) {
        return Promise.resolve({
          ok: false,
          message: '⎔ Interview state rejected: no active interview',
        });
      }
      return manager.service.submitState(sessionID, state, messageID);
    },
  };

  return {
    get service() {
      return getManager().service;
    },
    submitService,
    runtime,
    registerCommand,
    handleContext,
    handleEvent,
    getTranscript: (sessionID) =>
      disposed ? [] : (transcripts.get(sessionID) ?? []),
    dispose: async () => {
      disposed = true;
      await manager?.dispose();
      commandContexts.clear();
      pendingNotices.clear();
      refusedMessages.clear();
      transcripts.clear();
      coldDeletedSessions.clear();
      log('[v2][interview] bridge disposed');
    },
  };
}

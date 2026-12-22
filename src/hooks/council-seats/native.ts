import type { PluginInput } from '@opencode-ai/plugin';
import {
  attributeHostRoundToTranscript,
  fetchChildTranscript,
  isCompactedTerminalTranscript,
  latestInputAtOf,
  terminalTextOf,
} from '../../utils/child-transcript';
import { isRecord } from '../../utils/guards';
import { SESSION_ID_PATTERN } from '../../utils/session';
import { raceEvidenceDeadline } from '../../utils/session-info-read';
import {
  composeHostRound,
  hostRoundStateOf,
  hostRunningSince,
  isHostTimestamp,
} from '../../utils/session-runtime-status';
import type { TimerSeam } from '../../utils/timer-seam';

/** Ownership and post-join reads are bounded; the discussion is not. */
const DEFAULT_SEAT_TIMEOUT_MS = 5_000;

export interface SeatReadOptions {
  timeoutMs?: number;
  now?: () => number;
  timers?: TimerSeam;
}

export type SeatEvidence = { label: string } & (
  | { text: string }
  | { reason: 'failed' | 'empty result' }
);

type NativeWait = (
  input: { sessionID: string },
  options: { signal: AbortSignal },
) => Promise<void>;

function boundedRead<T>(
  read: () => Promise<T>,
  remaining: () => number,
  signal: AbortSignal,
  timers?: TimerSeam,
): Promise<T | undefined> {
  signal.throwIfAborted();
  const left = remaining();
  if (left <= 0) return Promise.resolve(undefined);
  return raceEvidenceDeadline(Promise.resolve().then(read), left, timers);
}

/**
 * Join the listed native executions, then return only verified terminal
 * evidence from rounds older than this call. Unknown state rejects the join.
 * The local signal releases sibling waits/reads on every exit; the host still
 * owns seat execution and completion delivery.
 */
export async function joinNativeSeats(
  input: PluginInput,
  parentSessionID: string,
  refs: readonly string[],
  callerSignal: AbortSignal,
  options: SeatReadOptions = {},
): Promise<SeatEvidence[]> {
  const wait = (
    input as PluginInput & { experimental_v2?: { wait?: NativeWait } }
  ).experimental_v2?.wait;
  const session = input.client?.session;
  if (!wait || typeof session?.get !== 'function') {
    throw new Error('Native session wait is unavailable on this host');
  }
  const now = options.now ?? Date.now;
  const synthesisStartedAt = now();
  const reads = new AbortController();
  const signal = AbortSignal.any([callerSignal, reads.signal]);
  const unique = [...new Set(refs)];
  const deadline = () => {
    const end = now() + (options.timeoutMs ?? DEFAULT_SEAT_TIMEOUT_MS);
    return () => Math.max(0, end - now());
  };
  const fail = (childID: string, reason: string): never => {
    throw new Error(`Council seat ${childID}: ${reason}`);
  };
  const readInfo = async (childID: string, remaining: () => number) => {
    signal.throwIfAborted();
    if (childID === parentSessionID)
      throw new Error('Council seat cannot be the calling session');
    if (!SESSION_ID_PATTERN.test(childID)) fail(childID, 'unresolved ref');
    const response = await boundedRead(
      () =>
        (
          session.get as (input: Record<string, unknown>) => Promise<unknown>
        ).call(session, {
          path: { id: childID },
          query: { directory: input.directory },
          signal,
        }),
      remaining,
      signal,
      options.timers,
    );
    signal.throwIfAborted();
    if (!isRecord(response) || response.error || !isRecord(response.data))
      return fail(childID, 'session unreadable');
    const info = response.data;
    if (info.id !== childID) return fail(childID, 'session identity mismatch');
    if (typeof info.parentID !== 'string' || !info.parentID)
      return fail(childID, 'session has no parent');
    if (info.parentID !== parentSessionID)
      return fail(childID, 'session belongs to another parent');
    return info;
  };

  try {
    // Validate the complete set before starting any native wait.
    const ownershipRemaining = deadline();
    for (const childID of unique) await readInfo(childID, ownershipRemaining);
    signal.throwIfAborted();
    await Promise.all(
      unique.map((childID) => wait({ sessionID: childID }, { signal })),
    );
    signal.throwIfAborted();

    // Idle is not success. Re-read ownership, current-round outcome and text.
    const remaining = deadline();
    const results = await Promise.all(
      unique.map(async (childID): Promise<SeatEvidence> => {
        const info = await readInfo(childID, remaining);
        if (hostRunningSince(info) !== undefined)
          return fail(childID, 'still running');
        const label =
          (typeof info.agent === 'string' ? info.agent.trim() : '') || childID;
        const transcript = await boundedRead(
          () =>
            fetchChildTranscript(
              input.client,
              childID,
              input.directory,
              undefined,
              signal,
            ),
          remaining,
          signal,
          options.timers,
        );
        signal.throwIfAborted();
        if (transcript === undefined)
          return fail(childID, 'transcript unreadable');
        const childInputAt = latestInputAtOf(transcript);
        let state = hostRoundStateOf(info);
        let compactedBusyAt: number | undefined;
        if (childInputAt === undefined) {
          const time = isRecord(info.time) ? info.time : undefined;
          if (
            state.kind !== 'terminal' ||
            !isCompactedTerminalTranscript(transcript, state, time?.busy)
          )
            return fail(childID, 'seat prompt boundary unknown');
          if (state.idleAt >= synthesisStartedAt)
            return fail(
              childID,
              'seat prompt is newer than the synthesis call',
            );
          // Confirm native admission/execution evidence after reading context;
          // this is not an atomic transcript snapshot or an admission ledger.
          const finalInfo = await readInfo(childID, remaining);
          const finalTime = isRecord(finalInfo.time)
            ? finalInfo.time
            : undefined;
          const confirmedState = hostRoundStateOf(finalInfo);
          const busyAt = finalTime?.busy;
          const updatedAt = finalTime?.updated;
          if (
            confirmedState.kind !== 'terminal' ||
            confirmedState.idleAt !== state.idleAt ||
            confirmedState.outcome !== state.outcome ||
            !isHostTimestamp(busyAt) ||
            busyAt !== time?.busy ||
            !isHostTimestamp(updatedAt) ||
            updatedAt >= confirmedState.idleAt ||
            hostRunningSince(finalInfo) !== undefined ||
            !isCompactedTerminalTranscript(transcript, confirmedState, busyAt)
          )
            return fail(childID, 'seat prompt boundary unknown');
          compactedBusyAt = busyAt;
          state = confirmedState;
        } else if (childInputAt >= synthesisStartedAt) {
          return fail(childID, 'seat prompt is newer than the synthesis call');
        }
        const round = composeHostRound(
          attributeHostRoundToTranscript(state, transcript),
          childInputAt,
          compactedBusyAt,
        );
        if (round.verdict === 'unreadable')
          return fail(childID, round.reason ?? 'host state unreadable');
        if (round.verdict === 'incomplete')
          return fail(childID, 'still running');
        if (round.verdict === 'error' || round.verdict === 'interrupted')
          return { reason: 'failed', label };
        const text = terminalTextOf(transcript);
        return text && text.trim() !== ''
          ? { text, label }
          : { reason: 'empty result', label };
      }),
    );
    signal.throwIfAborted();
    return results;
  } finally {
    reads.abort();
  }
}

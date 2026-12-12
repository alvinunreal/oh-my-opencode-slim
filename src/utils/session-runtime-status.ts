import type { CurrentRoundClassification } from './child-transcript';
import { isRecord } from './guards';

/** v2 host round evidence derived from the `session.get` info projection.
 *  `outcome` and `time.idle` are written atomically with the idle message;
 *  both absent means the latest round has no terminal transition. */
export type HostRoundState =
  | {
      kind: 'terminal';
      outcome: 'succeeded' | 'failed' | 'interrupted';
      idleAt: number;
    }
  | { kind: 'pending' }
  | { kind: 'unknown'; reason: string };

export function isHostTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** A shutdown leaves this execution open until the host resumes or fails it. */
export function hostRunningSince(
  info: Record<string, unknown> | undefined,
): number | undefined {
  const time = isRecord(info?.time) ? info.time : undefined;
  const busy = time?.busy;
  if (!isHostTimestamp(busy) || !Number.isFinite(new Date(busy).getTime()))
    return undefined;
  const idle = time?.idle;
  return idle === undefined || (isHostTimestamp(idle) && busy > idle)
    ? busy
    : undefined;
}

/** Parse the host round state from a session info payload. A partially
 *  projected round (one of outcome/time.idle present) is abnormal data and
 *  fails closed; both absent is pending. */
export function hostRoundStateOf(
  info: Record<string, unknown> | undefined,
): HostRoundState {
  const outcome = info?.idleOutcome ?? info?.idle_outcome ?? info?.outcome;
  const time = isRecord(info?.time) ? info.time : undefined;
  const idleAt = time?.idle;
  const outcomePresent = outcome !== undefined && outcome !== null;
  if (!outcomePresent && idleAt === undefined) return { kind: 'pending' };
  if (
    !outcomePresent ||
    !isHostTimestamp(idleAt) ||
    (outcome !== 'succeeded' &&
      outcome !== 'failed' &&
      outcome !== 'interrupted')
  ) {
    return { kind: 'unknown', reason: 'host outcome and idle time disagree' };
  }
  return { kind: 'terminal', outcome, idleAt };
}

/** A terminal verdict requires an idle time strictly after the latest input,
 *  or a finished host execution when compaction removed that input. Service-level
 *  claims survive a graceful shutdown on purpose, so the host may still
 *  resume the latest round after a restart. */
export function hostRoundVerdict(
  state: HostRoundState,
  latestInputAt: number | undefined,
  busyAt?: number,
): 'terminal' | 'pending' | 'unknown' {
  if (state.kind === 'unknown') return 'unknown';
  if (state.kind === 'pending') return 'pending';
  return (
    latestInputAt !== undefined
      ? state.idleAt > latestInputAt
      : busyAt !== undefined && busyAt <= state.idleAt
  )
    ? 'terminal'
    : 'pending';
}

/** Legacy classification shape: pending is incomplete; unknown is unreadable. */
export function composeHostRound(
  state: HostRoundState,
  latestInputAt: number | undefined,
  busyAt?: number,
): CurrentRoundClassification {
  const verdict = hostRoundVerdict(state, latestInputAt, busyAt);
  if (verdict === 'unknown') {
    return {
      verdict: 'unreadable',
      reason: state.kind === 'unknown' ? state.reason : 'host state is unknown',
    };
  }
  if (verdict !== 'terminal' || state.kind !== 'terminal') {
    return { verdict: 'incomplete', startedAt: latestInputAt };
  }
  switch (state.outcome) {
    case 'succeeded':
      return {
        verdict: 'completed',
        startedAt: latestInputAt,
        completedAt: state.idleAt,
      };
    case 'failed':
      return {
        verdict: 'error',
        text: 'The historical round failed before an assistant result.',
        startedAt: latestInputAt,
        completedAt: state.idleAt,
      };
    case 'interrupted':
      return {
        verdict: 'interrupted',
        startedAt: latestInputAt,
        completedAt: state.idleAt,
      };
  }
}

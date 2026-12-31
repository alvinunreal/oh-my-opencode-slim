import type { TimerHandle, TimerSeamOptions } from '../../utils/timer-seam';

export function autoAnswerText(timeoutMs: number): string {
  // State the configured duration exactly: questionTimeoutMs accepts any
  // millisecond value at or above one minute, so rounding to whole minutes
  // would tell the agent a false elapsed time (90s reported as 2 minutes).
  const totalSeconds = Math.floor(timeoutMs / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const milliseconds = timeoutMs % 1_000;
  const parts: string[] = [];
  if (minutes > 0) parts.push(`${minutes} minute${minutes === 1 ? '' : 's'}`);
  if (seconds > 0 || parts.length === 0) {
    parts.push(`${seconds} second${seconds === 1 ? '' : 's'}`);
  }
  if (milliseconds > 0) {
    parts.push(`${milliseconds} millisecond${milliseconds === 1 ? '' : 's'}`);
  }
  return `No user response within ${parts.join(' ')}; decide yourself and continue.`;
}

export function createQuestionTimeout<Payload>(
  options: TimerSeamOptions & {
    timeoutMs: number;
    reply: (
      requestID: string,
      sessionID: string,
      payload: Payload,
    ) => Promise<unknown>;
    log?: (message: string, details?: unknown) => void;
  },
) {
  const setTimer = options.setTimeout ?? setTimeout;
  const clearTimer = options.clearTimeout ?? clearTimeout;
  const pending = new Map<string, { sessionID: string; timer: TimerHandle }>();
  let disposed = false;

  function settled(requestID: string): void {
    const entry = pending.get(requestID);
    if (!entry) return;
    pending.delete(requestID);
    clearTimer(entry.timer);
  }

  function sessionGone(sessionID: string): void {
    for (const [requestID, entry] of pending) {
      if (entry.sessionID === sessionID) settled(requestID);
    }
  }

  function dispose(): void {
    disposed = true;
    for (const requestID of pending.keys()) settled(requestID);
  }

  function asked(requestID: string, sessionID: string, payload: Payload): void {
    if (disposed || pending.has(requestID)) return;
    const timer = setTimer(() => {
      pending.delete(requestID);
      void (async () => {
        try {
          await options.reply(requestID, sessionID, payload);
          options.log?.('[question-timeout] reply sent', {
            requestID,
            sessionID,
          });
        } catch (error) {
          options.log?.(
            '[question-timeout] reply failed (possibly already settled)',
            { requestID, sessionID, error: String(error) },
          );
        }
      })();
    }, options.timeoutMs);
    if (typeof timer === 'object' && 'unref' in timer) timer.unref();
    pending.set(requestID, { sessionID, timer });
    options.log?.('[question-timeout] armed', { requestID, sessionID });
  }

  return { asked, settled, sessionGone, dispose };
}

import type { PluginInput } from '../../plugin-contract';
import { isRecord } from '../../utils/guards';
import { log } from '../../utils/logger';
import { joinNativeSeats, type SeatReadOptions } from './native';

const SEATS_LINE_PATTERN = /^Seats:[\t ]*(.*)$/;

/** The verified seat set cannot supply synthesis evidence for this call. */
class CouncilSeatsUnavailableError extends Error {}

/** A delegated Council call must carry the refs its results belong to. */
export class CouncilSeatsRequiredError extends Error {}

/** One host call's mutable input and cancellation context. */
interface CouncilSeatPreparationContext {
  readonly sessionID: string;
  readonly signal: AbortSignal;
}

type CouncilSeatPreparation = (
  input: unknown,
  context: CouncilSeatPreparationContext,
) => Promise<unknown>;

export interface CouncilSeatHookOptions extends SeatReadOptions {
  isCouncilAgent?: (name: string) => boolean;
}

/**
 * Prepare a delegated Council call: join every referenced seat through the
 * native execution wait, then replace the `Seats:` line with verified final
 * evidence. Any pending or unknown seat rejects the call before synthesis;
 * the native executor still owns permissions, child creation, and delivery.
 */
export function createCouncilSeatHook(
  input: PluginInput,
  options: CouncilSeatHookOptions = {},
) {
  const isCouncilAgent = (name: string) =>
    options.isCouncilAgent?.(name.trim()) ?? name.trim() === 'council';
  const prepare: CouncilSeatPreparation = async (raw, context) => {
    if (!isRecord(raw)) return raw;
    const agent = raw.agent;
    if (typeof agent !== 'string' || !isCouncilAgent(agent)) return raw;
    if (typeof raw.prompt !== 'string') return raw;

    // The last matching line wins over a roster quoted in the question.
    const lines = raw.prompt.split('\n');
    for (let index = lines.length - 1; index >= 0; index--) {
      const match = SEATS_LINE_PATTERN.exec(lines[index]);
      if (!match) continue;
      const refs = match[1]
        .split(',')
        .map((ref) => ref.trim())
        .filter((ref) => ref !== '');
      if (refs.length === 0) {
        throw new CouncilSeatsRequiredError(
          'Council synthesis requires at least one seat reference',
        );
      }

      const results = await joinNativeSeats(
        input,
        context.sessionID,
        refs,
        context.signal,
        options,
      );
      if (!results.some((result) => 'text' in result)) {
        throw new CouncilSeatsUnavailableError(
          'No Council seat produced a usable final reply',
        );
      }
      const sections = results.map((result) => {
        const label = result.label;
        const body =
          'text' in result ? result.text : `[no response — ${result.reason}]`;
        return `## Seat: ${label}\n${body}`;
      });
      lines.splice(index, 1);
      const kept = lines.join('\n').replace(/\n+$/, '');
      const prompt = `${kept}\n\n${sections.join('\n\n')}`;
      context.signal.throwIfAborted();
      log('[council-seats] seat assembly applied', {
        parentSessionID: context.sessionID,
        seats: results.length,
        promptLength: prompt.length,
      });
      return { ...raw, prompt };
    }
    throw new CouncilSeatsRequiredError(
      'Council synthesis requires a final Seats: line',
    );
  };
  return { isCouncilAgent, prepare };
}

import { object, toJSONSchema } from 'zod';

/** Loaded only when Slim tools need registration; no second schema runtime. */
export function toolInputSchema(args: unknown): unknown {
  if (args && typeof args === 'object') {
    try {
      return toJSONSchema(object(args as Parameters<typeof object>[0]));
    } catch {
      // A malformed tool must not prevent unrelated registrations.
    }
  }
  return { type: 'object', properties: {} };
}

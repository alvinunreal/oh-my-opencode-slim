import { isRecord } from '../utils/guards';

export function isContentFilterStep({
  finish,
  error,
}: Record<string, unknown>) {
  return (
    finish === 'content-filter' ||
    (finish === undefined &&
      isRecord(error) &&
      error.type === 'provider.content-filter')
  );
}

/** Correlate a no-route failure with the input that started its turn. */
export function noRouteOutcomeID(inputID: string, message: string): string {
  return `no-route:${JSON.stringify([inputID, message])}`;
}

export function isNoRouteAnchor(type: unknown, status: unknown): boolean {
  return (
    type === 'user' ||
    type === 'synthetic' ||
    (type === 'compaction' && status === 'completed')
  );
}

export function noRouteSelection(message: string) {
  const model =
    /^Model unavailable: (.+?)(?:\. This provider has been deprecated;.*)?$/.exec(
      message,
    )?.[1];
  if (model) return { id: model, explicit: true };
  const variant = /^Variant unavailable for (.+?): (.+)$/.exec(message);
  if (variant) return { id: variant[1], variant: variant[2], explicit: true };
  const failed =
    /^(?:Variant unavailable for |Unsupported package for |Cannot initialize )(.+?): /.exec(
      message,
    );
  if (failed) return { id: failed[1], explicit: false };
}

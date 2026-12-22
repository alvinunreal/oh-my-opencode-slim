import { isRecord } from '../utils/guards';
import { INTERNAL_INITIATOR_METADATA_KEY } from '../utils/internal-initiator';
import type { V2Session, V2SessionContextEvent } from './types';

// Prompt admissions can also be internal (foreground fallback), but only
// synthetic admissions should have their text part re-flagged in context.
const MAX_TRACKED_ADMISSIONS = 4096;
const admissions = new Map<string, 'prompt' | 'synthetic'>();
const pending = new Map<string, number>();

export type V2Admission = { messageID: string; ticket?: number };
export const sameAdmission = (
  previous: V2Admission | undefined,
  { messageID, ticket }: V2Admission,
) => previous?.messageID === messageID && previous.ticket === ticket;
export const admissionKey = (sessionID: string, messageID: string) =>
  JSON.stringify([sessionID, messageID]);
export const hasInternalAdmissionMetadata = (metadata: unknown) =>
  isRecord(metadata) && metadata[INTERNAL_INITIATOR_METADATA_KEY] === true;

export const CONTINUE_WAKE = 'oh-my-opencode-slim.continueAfter';

// A synthetic wake is durable history, but never part of the model's prompt.
export function stripContinuationWakes({
  messages,
}: Pick<V2SessionContextEvent, 'messages'>) {
  let latest: string | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    const id = message.metadata?.[CONTINUE_WAKE];
    if (
      typeof id === 'string' &&
      hasInternalAdmissionMetadata(message.metadata) &&
      message.role === 'user' &&
      message.content.length === 1 &&
      message.content[0]?.type === 'text' &&
      message.content[0]?.text === ''
    ) {
      latest ??= id;
      messages.splice(i, 1);
    }
  }
  return latest;
}

function key(sessionID: string, messageID: string): string {
  return `${sessionID}:${messageID}`;
}

export function recordInternalAdmission(
  sessionID: string,
  messageID: string,
  kind: 'prompt' | 'synthetic' = 'prompt',
): void {
  if (!sessionID || !messageID) return;
  admissions.set(key(sessionID, messageID), kind);
  while (admissions.size > MAX_TRACKED_ADMISSIONS) {
    const oldest = admissions.keys().next().value;
    if (oldest === undefined) break;
    admissions.delete(oldest);
  }
}

export function isInternalAdmission(
  sessionID: string,
  messageID: string,
): boolean {
  return admissions.has(key(sessionID, messageID));
}

export function isInternalSynthetic(
  sessionID: string,
  messageID: string,
): boolean {
  // Stored sessions may predate host-minted IDs.
  return (
    messageID.startsWith('msg_omos_') ||
    admissions.get(key(sessionID, messageID)) === 'synthetic'
  );
}

export function hasPendingSynthetic(sessionID: string): boolean {
  return pending.has(sessionID);
}

// The LLM envelope strips synthetic metadata. Stored session.context retains
// both the native type and metadata, including when wake races the response
// or a session is reopened after the in-memory tracker has been cleared.
export function observeSyntheticHistory(
  sessionID: string,
  history: Record<string, unknown>[],
): void {
  for (const row of history) {
    if (
      row.type === 'synthetic' &&
      (row.sessionID === undefined || row.sessionID === sessionID) &&
      typeof row.id === 'string' &&
      isRecord(row.metadata) &&
      row.metadata[INTERNAL_INITIATOR_METADATA_KEY] === true
    ) {
      recordInternalAdmission(sessionID, row.id, 'synthetic');
    }
  }
}

type SyntheticInput = Omit<
  Parameters<NonNullable<V2Session['synthetic']>>[0],
  'id'
>;

// OpenCode compares message IDs lexically on revert. Only the host can
// share its counter across synthetic and ordinary turns in the same ms.
export async function admitInternalSynthetic(
  session: Pick<V2Session, 'synthetic'>,
  input: SyntheticInput,
  onInvalid?: () => never,
): Promise<unknown> {
  const { sessionID } = input;
  pending.set(sessionID, (pending.get(sessionID) ?? 0) + 1);
  try {
    const result = await session.synthetic({
      ...input,
      metadata: { ...input.metadata, [INTERNAL_INITIATOR_METADATA_KEY]: true },
    });
    // A reconciled inbox item may describe a previous admission.
    if (
      isRecord(result) &&
      result.sessionID === sessionID &&
      typeof result.id === 'string' &&
      /^msg_.+/.test(result.id) &&
      result.type === 'synthetic' &&
      result.delivery === (input.delivery ?? 'steer') &&
      isRecord(result.payload) &&
      result.payload.text === input.text &&
      result.payload.description === input.description &&
      isRecord(result.payload.metadata) &&
      result.payload.metadata[INTERNAL_INITIATOR_METADATA_KEY] === true
    ) {
      recordInternalAdmission(sessionID, result.id, 'synthetic');
    } else {
      onInvalid?.();
    }
    return result;
  } finally {
    const remaining = (pending.get(sessionID) ?? 1) - 1;
    if (remaining) pending.set(sessionID, remaining);
    else pending.delete(sessionID);
  }
}

export function __resetInternalAdmissionsForTesting(): void {
  admissions.clear();
  pending.clear();
}

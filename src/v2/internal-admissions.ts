import { randomBytes } from 'node:crypto';

/**
 * Internal-initiator admission tracking on v2 hosts.
 *
 * The v1 `chat.headers` hook decides whether the current provider request
 * carries an agent-initiated user message by fetching that message's parts
 * (part-level marker metadata). v2 has no `session.message` equivalent and
 * its transcript user messages are flat (`{id, text, metadata, ...}`,
 * message-level metadata), so the v2 bridge (`src/v2/setup.ts`) learns the
 * marker from in-band sources instead:
 *
 * - `session.prompt` admissions carry prompt `metadata` (the session-prompt
 *   bridge already reads the internal-initiator key) — recorded here at
 *   admission time;
 * - `session.synthetic` admissions bypass the prompt hook entirely and the
 *   host drops synthetic metadata from the LLM context envelope, so the
 *   client shim records the admission HERE, passing a client-chosen
 *   `msg_`-prefixed id the host honors (`Session.synthetic` accepts
 *   `input.id`) and preserves on the context message.
 *
 * The chat-headers bridge then matches the trailing user message id (learned
 * from context events, which fire before every `model.request`) against this
 * tracker — no per-request transcript round-trip.
 *
 * Bounded FIFO (mirrors the prompt bridge's session-map pruning): stale ids
 * from failed admissions simply never match a real context message.
 */

const MAX_TRACKED_ADMISSIONS = 4096;
const ID_ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** Marks Slim-created ids inside the random tail of the host id format. */
const INTERNAL_SYNTHETIC_TAIL_MARKER = 'OmosSyn';
const INTERNAL_SYNTHETIC_ID_PATTERN = new RegExp(
  `^msg_[0-9a-f]{12}${INTERNAL_SYNTHETIC_TAIL_MARKER}`,
);
/** Id prefix used before the host-sortable format; still present in stored
 * sessions and must keep being recognised as Slim-owned. */
const LEGACY_INTERNAL_SYNTHETIC_MESSAGE_PREFIX = 'msg_omos_';
let lastIdTimestamp = 0;
let idCounter = 0;

/** Internal-initiator admissions by `sessionID:messageID`. Intentionally
 * NOT cleared on session.deleted / plugin dispose: the map is bounded
 * (FIFO prune below), matched by exact message id, and memory-only —
 * stale entries age out and can never fabricate a marking (marking
 * requires the session's CURRENT trailing user message id to match an
 * admitted id). Clearing would only add a churn path keyed on events no
 * consumer here otherwise needs. */
const admissions = new Map<string, true>();

function key(sessionID: string, messageID: string): string {
  return `${sessionID}:${messageID}`;
}

function prune(): void {
  while (admissions.size > MAX_TRACKED_ADMISSIONS) {
    const oldest = admissions.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    admissions.delete(oldest);
  }
}

/** Record that `messageID` in `sessionID` was admitted by an
 * internal-initiator prompt (plugin-driven, not user-typed). */
export function recordInternalAdmission(
  sessionID: string,
  messageID: string,
): void {
  if (!sessionID || !messageID) return;
  admissions.set(key(sessionID, messageID), true);
  prune();
}

/** Whether `messageID` in `sessionID` is a known internal-initiator
 * admission. */
export function isInternalAdmission(
  sessionID: string,
  messageID: string,
): boolean {
  return admissions.has(key(sessionID, messageID));
}

/** Client-chosen message id for internal synthetic admissions. v2
 * `SessionMessage.ID` must start with `msg_`; the synthetic endpoint honors
 * `input.id` and preserves it on the LLM context message for admission tracking.
 * The host's session_message.id is a global primary key: a collision across
 * sessions raises SyntheticConflictError, while one within the same session
 * silently drops the new admission. IDs must survive process restarts.
 *
 * The format mirrors the host's ascending ids (12 hex chars of
 * `timestamp * 0x1000 + counter`, then a 14-char random tail) because clients
 * compare ids as text to locate revert boundaries; a letter-leading prefix
 * would sort after every real id. Slim ownership lives in the tail marker. */
export function createInternalSyntheticMessageID(
  timestamp = Date.now(),
): string {
  // Never go below the last issued millisecond: if the wall clock moves back
  // (NTP step, VM resume) keep counting in the last millisecond so new ids do
  // not sort before earlier ones.
  const effective = Math.max(timestamp, lastIdTimestamp);
  if (effective !== lastIdTimestamp) {
    lastIdTimestamp = effective;
    idCounter = 0;
  }
  idCounter++;
  const time = (BigInt(effective) * 0x1000n + BigInt(idCounter))
    .toString(16)
    .padStart(12, '0')
    .slice(-12);
  const random = Array.from(
    randomBytes(14 - INTERNAL_SYNTHETIC_TAIL_MARKER.length),
    (byte) => ID_ALPHABET[byte % 62],
  ).join('');
  return `msg_${time}${INTERNAL_SYNTHETIC_TAIL_MARKER}${random}`;
}

/** Whether `id` was created by `createInternalSyntheticMessageID`, in the
 * current or the legacy (`msg_omos_<uuid>`) format. */
export function isInternalSyntheticMessageID(id: string): boolean {
  return (
    INTERNAL_SYNTHETIC_ID_PATTERN.test(id) ||
    id.startsWith(LEGACY_INTERNAL_SYNTHETIC_MESSAGE_PREFIX)
  );
}

export function __resetInternalAdmissionsForTesting(): void {
  admissions.clear();
  lastIdTimestamp = 0;
  idCounter = 0;
}

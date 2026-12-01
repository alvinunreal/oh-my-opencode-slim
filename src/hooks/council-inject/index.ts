/**
 * Explicit-prefix Council Mode injection (safe cache-safe injection
 * discipline).
 *
 * The full Council Mode dispatch procedure is NOT part of the orchestrator's
 * static prompt: it is appended as a tagged synthetic part only to
 * orchestrator user messages whose first eligible text part begins with an
 * explicit `Council:` prefix (case-insensitive, optional leading
 * whitespace). Ordinary keywords, negations, quoted or fenced citations and
 * slash commands never trigger, so a message that merely mentions councils
 * pays no tokens for the procedure.
 *
 * First-hit injection: at most ONE block per transcript. The block lands on
 * the FIRST triggering message and reads as a standing procedure; later
 * triggering messages reuse the block already in history instead of
 * re-injecting it (a session with N triggering messages costs one block,
 * not N). Because the earliest triggering message never moves in an
 * append-only transcript, the derivation stays a pure function of the
 * message list, so the cache-safety contract below is preserved.
 *
 * Cache safety (see ../cache-safe-injection): the block is a
 * construction-time constant (delegation vocabulary) and the trigger
 * decision is a pure function of the message text — re-running this
 * transform on later turns reproduces the same bytes at the same positions.
 * Do not make this tail-only (PR #790) and never gate it on in-memory
 * session state: a plugin restart would drop the block and rewrite already-
 * cached prefix bytes every turn.
 *
 * Compaction: the compaction bridge strips this part
 * (COMPACTION_STRIP_METADATA_KEYS). If a triggering message survives
 * compaction, the block is regenerated on the next turn by the same
 * pure-function re-derivation — no restoration state is needed.
 */
import { formatSystemReminder } from '../../config/constants';
import { isInternalInitiatorPart } from '../../utils/internal-initiator';
import {
  appendTaggedSyntheticPart,
  hasTaggedPart,
} from '../cache-safe-injection';
import type { MessageTransformView } from '../message-transform-view';
import { resolveView } from '../message-transform-view';

export const COUNCIL_INJECT_METADATA_KEY = 'oh-my-opencode-slim.councilInject';

/** Explicit `Council:` prefix: case-insensitive, optional leading
 * whitespace, and anchored at the start so a keyword elsewhere in prose,
 * a negated mention, a slash command, or a quoted/fenced citation never
 * triggers. Pure function of the text, as the cache-safety contract
 * requires. */
const COUNCIL_PREFIX_PATTERN = /^\s*Council:/i;

/** Whether the text carries the explicit Council Mode prefix. */
export function hasCouncilPrefix(text: string): boolean {
  return COUNCIL_PREFIX_PATTERN.test(text);
}

/** Construction-time Council identity for the injected procedure. */
export interface CouncilModeOptions {
  /** Native delegation wording for the host flavor. Structurally typed so
   * the hooks layer does not import from src/v2. */
  wording: {
    tool: string;
    agentParam: string;
    /** The session-ID parameter name the seat dispatches return (v2
     * `sessionID`, v1 `task_id`) — step 4 names it so the model knows
     * exactly which value to list on the Seats line. */
    resumeParam: string;
  };
  /** Effective seat agent names (configured display names included). Listed
   * explicitly so the procedure works when the static `## Council` pointer
   * is absent (`council-roster` off) or a native prompt replacement removed
   * it. */
  seatNames: readonly string[];
  /** Effective council synthesizer agent name (configured display name/ID). */
  synthesisAgent: string;
}

/**
 * Build the Council Mode dispatch block. Pure function of the construction-
 * time options, so the rendered bytes are stable for the lifetime of the
 * plugin generation.
 *
 * Deliberately terse: seat names are listed explicitly (the static roster
 * may be replaced), and the tool schemas document themselves, so the block
 * only carries what the model cannot infer — the gate condition, the
 * dispatch shape with concrete targets, and the councillors' capability
 * boundary. The gate sentence is descriptive, not restrictive ("when the
 * conversation calls for it"), so weaker models still run the procedure on
 * a genuine ask while stronger models can decline incidental mentions.
 */
export function buildCouncilModeBlock(options: CouncilModeOptions): string {
  const { wording, seatNames, synthesisAgent } = options;
  return [
    '## Council Mode',
    '',
    'When the conversation calls for multi-model consensus, run this procedure:',
    '1. Include brief context in each seat prompt (seats receive only their prompt).',
    `2. Ask these seats in parallel: ${seatNames.join(', ')} — one ${wording.tool}() call per seat, ${wording.agentParam}=<exact name>; seats use their preset models.`,
    '3. Collect replies; retry empty seats once; mark missing seats; do not wait on stragglers.',
    `4. Call ${wording.tool}(${wording.agentParam}='${synthesisAgent}', description='Council synthesis', prompt=<question + final 'Seats: <id, id>' line of returned ${wording.resumeParam}s>) — the harness attaches verified responses; do not paste them.`,
  ].join('\n');
}

/**
 * Creates the experimental.chat.messages.transform hook for explicit-prefix
 * Council Mode injection. Runs right before sending to API (no UI display).
 * Injection eligibility is per-message: only the FIRST orchestrator-authored
 * message whose first eligible text part carries the prefix carries the
 * block — later triggering messages reuse the block already planted in
 * history (first-hit, one block per transcript).
 *
 * `view` is an internal wiring argument (see ../message-transform-view): the
 * root transform passes the request-local view so the latest-user lookup and
 * user scans reuse one traversal. When omitted the hook builds its own view;
 * `resolveView` rebuilds when the view's identity or length no longer
 * matches the array.
 */
export function createCouncilInjectHook(options: CouncilModeOptions) {
  const block = formatSystemReminder(buildCouncilModeBlock(options));

  return {
    'experimental.chat.messages.transform': async (
      _input: Record<string, never>,
      output: { messages?: unknown },
      view?: MessageTransformView,
    ): Promise<void> => {
      const messages = Array.isArray(output.messages) ? output.messages : [];

      const resolved = resolveView(view, messages);

      const lastUserMessage = resolved.latestUser;
      if (!lastUserMessage) {
        return;
      }

      const { sessionID } = lastUserMessage.info;

      // First-hit dedupe: if this payload already carries a block (e.g. the
      // same output object transformed twice), add nothing anywhere.
      const alreadyInjected = resolved.userMessages.some(
        (message) =>
          message.info.agent === 'orchestrator' &&
          message.info.sessionID === sessionID &&
          hasTaggedPart(message, COUNCIL_INJECT_METADATA_KEY),
      );
      if (alreadyInjected) {
        return;
      }

      for (const message of resolved.userMessages) {
        if (
          message.info.agent !== 'orchestrator' ||
          message.info.sessionID !== sessionID
        ) {
          continue;
        }

        // Only the FIRST eligible real text part is a trigger candidate.
        // A prefix in a later part must not inject around prose that opened
        // the message.
        const firstText = message.parts.find(
          (part) =>
            part.type === 'text' &&
            typeof part.text === 'string' &&
            part.synthetic !== true &&
            !isInternalInitiatorPart(part),
        );
        if (!firstText || typeof firstText.text !== 'string') {
          continue;
        }

        if (hasCouncilPrefix(firstText.text)) {
          appendTaggedSyntheticPart(message, {
            text: block,
            metadataKey: COUNCIL_INJECT_METADATA_KEY,
          });
          return;
        }
      }
    },
  };
}

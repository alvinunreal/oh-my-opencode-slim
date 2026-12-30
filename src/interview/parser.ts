import type {
  InterviewAssistantState,
  InterviewMessage,
  InterviewQuestion,
} from './types';
import { RawInterviewStateSchema, RawQuestionSchema } from './types';

const OPEN_TAG = '<interview_state>';
const CLOSE_TAG = '</interview_state>';
const OPEN_TAG_PATTERN = /<interview_state>/gi;
const CLOSE_TAG_PATTERN = /<\/interview_state>/gi;

/**
 * Case-insensitive tag search on the original text. Searching a
 * lowercased copy instead would misalign every index after a character
 * whose lowercase form changes length (e.g. U+0130 İ → i̇).
 */
function indexOfTag(text: string, pattern: RegExp, from: number): number {
  pattern.lastIndex = from;
  const match = pattern.exec(text);
  return match ? match.index : -1;
}

export interface InterviewStateBlock {
  start: number;
  end: number;
  json: string;
}

export function replaceInterviewStateBlocks(
  text: string,
  replace: (block: InterviewStateBlock) => string,
): string {
  const blocks = locateInterviewStateBlocks(text);
  return [...blocks]
    .sort((left, right) => right.start - left.start)
    .reduce(
      (result, block) =>
        result.slice(0, block.start) + replace(block) + result.slice(block.end),
      text,
    );
}

export function hasInterviewStateBlock(text: string): boolean {
  // A complete region needs an opening tag before a closing tag: a message
  // that merely mentions both tags in reverse order carries no state and
  // must not read as a malformed block.
  const open = indexOfTag(text, OPEN_TAG_PATTERN, 0);
  if (open < 0) return false;
  return indexOfTag(text, CLOSE_TAG_PATTERN, open + OPEN_TAG.length) >= 0;
}

const OPEN_TAG_PREFIX_PATTERN = /<interview_state/i;

/**
 * Cheap prefilter for parts that may carry a state block. Case-insensitive
 * like the block search itself, so a case-variant tag the parser accepts
 * is never screened out before it can be located.
 */
export function containsInterviewStateOpenTag(text: string): boolean {
  return OPEN_TAG_PREFIX_PATTERN.test(text);
}

/**
 * Every block whose body parses. A preface that merely mentions the opening
 * tag is skipped, so the mention does not swallow the real block that follows.
 */
export function locateInterviewStateBlocks(
  text: string,
): InterviewStateBlock[] {
  const blocks: InterviewStateBlock[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const start = indexOfTag(text, OPEN_TAG_PATTERN, cursor);
    if (start < 0) {
      break;
    }
    const contentStart = start + OPEN_TAG.length;
    let closeSearch = contentStart;
    let matched = false;
    while (closeSearch < text.length) {
      const close = indexOfTag(text, CLOSE_TAG_PATTERN, closeSearch);
      if (close < 0) {
        break;
      }
      const json = text.slice(contentStart, close).trim();
      if (parseInterviewStateJson(json)) {
        blocks.push({
          start,
          end: close + CLOSE_TAG.length,
          json,
        });
        cursor = close + CLOSE_TAG.length;
        matched = true;
        break;
      }
      closeSearch = close + 1;
    }
    if (!matched) {
      cursor = contentStart;
    }
  }
  return blocks;
}

function normalizeQuestion(
  value: unknown,
  index: number,
): InterviewQuestion | null {
  // Validate raw question object with Zod
  const result = RawQuestionSchema.safeParse(value);
  if (!result.success) {
    return null;
  }
  const question =
    typeof result.data.question === 'string' ? result.data.question.trim() : '';
  if (!question) {
    return null;
  }

  const options = Array.isArray(result.data.options)
    ? result.data.options
        .filter((option): option is string => typeof option === 'string')
        .map((option) => option.trim())
        .filter(Boolean)
        .slice(0, 4)
    : [];

  return {
    id:
      typeof result.data.id === 'string' && result.data.id.trim().length > 0
        ? result.data.id.trim()
        : `q-${index + 1}`,
    question,
    options,
    suggested:
      typeof result.data.suggested === 'string' &&
      result.data.suggested.trim().length > 0
        ? result.data.suggested.trim()
        : undefined,
  };
}

export function parseInterviewStateJson(
  json: string,
): Record<string, unknown> | null {
  let rawJson = json.trim();
  try {
    JSON.parse(rawJson);
  } catch {
    rawJson = repairJsonNewlines(rawJson);
  }
  try {
    const raw = JSON.parse(rawJson);
    const parsed = RawInterviewStateSchema.parse(raw);
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** JSON escape for a raw control character (U+0000-U+001F). */
function escapeControl(char: string): string {
  if (char === '\n') return '\\n';
  if (char === '\r') return '\\r';
  if (char === '\t') return '\\t';
  return `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;
}

function repairJsonNewlines(json: string): string {
  let result = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < json.length; i++) {
    const char = json[i];
    if (inString) {
      if (escaped) {
        // A backslash before a raw control is not a valid escape; keep both
        // characters by escaping the backslash and the control.
        result += char < ' ' ? `\\${escapeControl(char)}` : char;
        escaped = false;
      } else if (char === '\\') {
        result += char;
        escaped = true;
      } else if (char === '"') {
        result += char;
        inString = false;
      } else if (char < ' ') {
        // JSON forbids every raw control character inside a string.
        result += escapeControl(char);
      } else {
        result += char;
      }
    } else {
      if (char === '"') {
        inString = true;
      }
      result += char;
    }
  }
  return result;
}

export function flattenMessage(message: InterviewMessage): string {
  return (message.parts ?? [])
    .map((part) => part.text ?? '')
    .join('\n')
    .trim();
}

export function buildFallbackState(
  messages: InterviewMessage[],
): InterviewAssistantState {
  const answerCount = messages.filter(
    (message) => message.info?.role === 'user',
  ).length;

  return {
    summary:
      answerCount > 0
        ? 'Interview in progress.'
        : 'Waiting for the first interview response.',
    questions: [],
  };
}

/**
 * Normalize a raw parsed state object into the canonical assistant state.
 * Shared by the text parser and the `interview_submit_state` tool path so
 * both produce identical state for equivalent input.
 */
export function normalizeAssistantState(
  parsed: Record<string, unknown>,
  maxQuestions = 2,
): InterviewAssistantState {
  const summary =
    typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
  const patch = typeof parsed.patch === 'string' ? parsed.patch : undefined;
  const title =
    typeof parsed.title === 'string' && parsed.title.trim().length > 0
      ? parsed.title.trim()
      : undefined;
  const questions = Array.isArray(parsed.questions)
    ? parsed.questions
        .map((value, index) => normalizeQuestion(value, index))
        .filter((value): value is InterviewQuestion => value !== null)
        .slice(0, maxQuestions)
    : [];

  if (
    new Set(questions.map((question) => question.id)).size !== questions.length
  ) {
    throw new Error('Duplicate interview question IDs');
  }
  return { summary, patch, title, questions };
}

function parseAssistantState(
  text: string,
  maxQuestions = 2,
): {
  state: InterviewAssistantState | null;
  error?: string;
} {
  const blocks = locateInterviewStateBlocks(text);
  const parsed = parseInterviewStateJson(blocks[blocks.length - 1]?.json ?? '');
  if (!parsed) {
    if (hasInterviewStateBlock(text)) {
      return {
        state: null,
        error: 'Failed to parse interview state',
      };
    }
    return { state: null };
  }

  try {
    return { state: normalizeAssistantState(parsed, maxQuestions) };
  } catch (error) {
    return {
      state: null,
      error:
        error instanceof Error
          ? error.message
          : 'Failed to parse interview state',
    };
  }
}

export function findLatestAssistantState(
  messages: InterviewMessage[],
  maxQuestions = 2,
): {
  state: InterviewAssistantState | null;
  latestAssistantError?: string;
} {
  let latestAssistantError: string | undefined;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.info?.role !== 'assistant') {
      continue;
    }

    const parsed = parseAssistantState(flattenMessage(message), maxQuestions);
    if (parsed.state) {
      return {
        state: parsed.state,
        latestAssistantError,
      };
    }

    if (!latestAssistantError) {
      latestAssistantError = parsed.error ?? 'Missing <interview_state> block';
    }
  }

  return {
    state: null,
    latestAssistantError,
  };
}

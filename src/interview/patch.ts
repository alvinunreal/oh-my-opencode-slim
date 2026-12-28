export class InterviewPatchApplyError extends Error {
  constructor(
    readonly failedHunk: string,
    readonly contextWindow: string,
  ) {
    super('Interview spec patch did not apply');
    this.name = 'InterviewPatchApplyError';
  }
}

type HunkLine = { kind: ' ' | '+' | '-'; text: string };

type Hunk = {
  raw: string;
  oldStart: number;
  oldCount: number;
  newCount: number;
  lines: HunkLine[];
};

export type PatchApplyResult =
  | { ok: true; text: string }
  | { ok: false; failedHunk: string; contextWindow: string };

const CONTEXT_RADIUS = 10;

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/;

function splitLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const lines = text.split('\n');
  if (text.endsWith('\n')) {
    lines.pop();
  }
  return lines;
}

function parseHunks(patch: string): Hunk[] | { failedHunk: string } {
  const rawLines = patch.replace(/\r\n/g, '\n').split('\n');
  const hunks: Hunk[] = [];
  let current: {
    header: string;
    oldStart: number;
    oldCount: number;
    newCount: number;
    body: string[];
  } | null = null;

  const flush = (): { failedHunk: string } | null => {
    if (!current) {
      return null;
    }
    const lines: HunkLine[] = [];
    let lastBodyIndex = current.body.length - 1;
    while (
      lastBodyIndex >= 0 &&
      (current.body[lastBodyIndex].length === 0 ||
        current.body[lastBodyIndex].startsWith('\\'))
    ) {
      lastBodyIndex -= 1;
    }
    // A blank context line is ' ' in a strict diff, but models often emit
    // it empty. An empty line with more hunk body after it can only be
    // that blank context line. One trailing empty line is ambiguous — the
    // patch's final newline or a hunk separator — and header counts alone
    // cannot settle it (models overstate them; see the first-turn
    // fixture), so it stays ignored. Empty lines beyond that one have no
    // terminator/separator meaning left: when the body so far is also
    // short of both header counts by the same amount, that many of the
    // excess empty lines are the missing blank context. Dropping them
    // instead would let the hunk apply against context it never stated
    // (or the wrong duplicate line).
    let bodyOldCount = 0;
    let bodyNewCount = 0;
    for (let index = 0; index <= lastBodyIndex; index += 1) {
      const line = current.body[index];
      if (line.startsWith('\\')) continue;
      if (line.length === 0 || line[0] === ' ') {
        bodyOldCount += 1;
        bodyNewCount += 1;
      } else if (line[0] === '-') {
        bodyOldCount += 1;
      } else if (line[0] === '+') {
        bodyNewCount += 1;
      }
    }
    const oldDeficit = current.oldCount - bodyOldCount;
    let trailingEmptyLines = 0;
    for (
      let index = lastBodyIndex + 1;
      index < current.body.length;
      index += 1
    ) {
      if (current.body[index].length === 0) trailingEmptyLines += 1;
    }
    // Only infer when the hunk has an actual body line: a header-only
    // (truncated) hunk followed by empty lines must stay rejected, not
    // gain a synthesized blank context line that applies as a no-op.
    const trailingBlankContext =
      lastBodyIndex >= 0 &&
      oldDeficit > 0 &&
      oldDeficit === current.newCount - bodyNewCount
        ? Math.min(oldDeficit, Math.max(0, trailingEmptyLines - 1))
        : 0;
    let trailingBlankContextLeft = trailingBlankContext;
    for (let index = 0; index < current.body.length; index += 1) {
      const line = current.body[index];
      if (line.startsWith('\\')) {
        continue;
      }
      if (line.length === 0) {
        if (index < lastBodyIndex) {
          lines.push({ kind: ' ', text: '' });
        } else if (index > lastBodyIndex && trailingBlankContextLeft > 0) {
          lines.push({ kind: ' ', text: '' });
          trailingBlankContextLeft -= 1;
        }
        continue;
      }
      const kind = line[0];
      if (kind !== ' ' && kind !== '+' && kind !== '-') {
        return {
          failedHunk: [current.header, ...current.body].join('\n'),
        };
      }
      lines.push({ kind, text: line.slice(1) });
    }
    if (lines.length === 0) {
      return { failedHunk: current.header };
    }
    if (current.oldCount > 0 && !lines.some((line) => line.kind !== '+')) {
      return { failedHunk: [current.header, ...current.body].join('\n') };
    }
    hunks.push({
      raw: [current.header, ...current.body].join('\n'),
      oldStart: current.oldStart,
      oldCount: current.oldCount,
      newCount: current.newCount,
      lines,
    });
    current = null;
    return null;
  };

  for (const line of rawLines) {
    const header = line.match(HUNK_HEADER);
    if (header) {
      const failed = flush();
      if (failed) {
        return failed;
      }
      current = {
        header: line,
        oldStart: Number(header[1]),
        oldCount: Number(header[2] ?? 1),
        newCount: Number(header[3] ?? 1),
        body: [],
      };
      continue;
    }
    if (current) {
      current.body.push(line);
    }
  }
  const failed = flush();
  if (failed) {
    return failed;
  }
  return hunks;
}

function matchesAt(lines: string[], needle: string[], index: number): boolean {
  if (index < 0 || index + needle.length > lines.length) {
    return false;
  }
  for (let offset = 0; offset < needle.length; offset += 1) {
    if (lines[index + offset] !== needle[offset]) {
      return false;
    }
  }
  return true;
}

function contextAround(lines: string[], center: number): string {
  const start = Math.max(0, Math.min(center, lines.length) - CONTEXT_RADIUS);
  const end = Math.min(lines.length, start + CONTEXT_RADIUS * 2);
  return lines.slice(start, end).join('\n');
}

function findSequence(
  lines: string[],
  needle: string[],
  hint: number,
  min: number,
): number {
  if (needle.length === 0) {
    return Math.min(Math.max(hint, min), lines.length);
  }
  if (hint >= min && matchesAt(lines, needle, hint)) {
    return hint;
  }
  const last = lines.length - needle.length;
  let nearest = -1;
  let distance = Number.POSITIVE_INFINITY;
  for (let index = min; index <= last; index += 1) {
    if (!matchesAt(lines, needle, index)) continue;
    const candidateDistance = Math.abs(index - hint);
    if (candidateDistance < distance) {
      nearest = index;
      distance = candidateDistance;
    }
  }
  return nearest;
}

/** Apply a unified diff to the current spec body. Frontmatter is not part of `source`. */
export function applyUnifiedDiff(
  source: string,
  patch: string,
): PatchApplyResult {
  const parsed = parseHunks(patch);
  if (!Array.isArray(parsed)) {
    return {
      ok: false,
      failedHunk: parsed.failedHunk,
      contextWindow: '',
    };
  }
  if (parsed.length === 0) {
    return {
      ok: false,
      failedHunk: patch.trim() || '(empty patch)',
      contextWindow: '',
    };
  }

  // parseHunks normalizes the patch to LF, so normalize the source the
  // same way: a spec saved with CRLF endings (e.g. edited on Windows)
  // would otherwise keep a trailing '\r' on every line and no context
  // line could ever match. The caller rewrites the document with LF.
  const normalizedSource = source.replace(/\r\n/g, '\n');
  const trailingNewline = normalizedSource.endsWith('\n');
  let lines = splitLines(normalizedSource);
  let searchFrom = 0;
  let lineOffset = 0;

  for (const hunk of parsed) {
    const oldLines = hunk.lines
      .filter((line) => line.kind !== '+')
      .map((line) => line.text);
    const newLines = hunk.lines
      .filter((line) => line.kind !== '-')
      .map((line) => line.text);
    const hinted = Math.max(
      0,
      (hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1) + lineOffset,
    );
    const index = findSequence(lines, oldLines, hinted, searchFrom);
    if (index < 0) {
      return {
        ok: false,
        failedHunk: hunk.raw,
        contextWindow: contextAround(lines, hinted),
      };
    }
    lines = [
      ...lines.slice(0, index),
      ...newLines,
      ...lines.slice(index + oldLines.length),
    ];
    lineOffset += newLines.length - oldLines.length;
    searchFrom = index + newLines.length;
  }

  const text = lines.join('\n');
  return {
    ok: true,
    text: trailingNewline && text.length > 0 ? `${text}\n` : text,
  };
}

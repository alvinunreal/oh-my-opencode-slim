import type {
  LineComparator,
  PatchChunk,
  RescueResult,
  SeekHit,
} from './types';

const UNICODE_MAP: Record<string, string> = {
  '\u00A0': ' ',
  '\u2010': '-',
  '\u2011': '-',
  '\u2012': '-',
  '\u2013': '-',
  '\u2014': '-',
  '\u2015': '-',
  '\u2018': "'",
  '\u2019': "'",
  '\u201A': "'",
  '\u201B': "'",
  '\u201C': '"',
  '\u201D': '"',
  '\u201E': '"',
  '\u201F': '"',
  '\u2026': '...',
};

export function normalizeUnicode(
  text: string,
  nfc = true,
  rescue = true,
): string {
  return (nfc ? text.normalize('NFC') : text).replace(
    rescue
      ? /[\u00A0\u2002-\u200A\u2010-\u2015\u2018-\u201F\u2026\u202F\u205F\u2212\u3000]/g
      : /[\u00A0\u2002-\u200A\u2010-\u2015\u2018-\u201F\u202F\u205F\u2212\u3000]/g,
    (char) => UNICODE_MAP[char] ?? (char === '\u2212' ? '-' : ' '),
  );
}

const normalizeRescue = (line: string) => normalizeUnicode(line.trim());
const MAX_LCS_CHUNK_LINES = 48;
const MAX_LCS_CANDIDATES = 64;

// Native prefers exact, trim-end, trim, then unicode-trim matches across the
// entire file (not the first position that matches any level).
function tryMatch(
  lines: string[],
  pattern: string[],
  start: number,
  eof: boolean,
  norm: (line: string) => string,
): number | undefined {
  const at = (index: number) => {
    for (let offset = 0; offset < pattern.length; offset += 1) {
      if (norm(lines[index + offset]) !== pattern[offset]) return false;
    }
    return true;
  };
  const last = lines.length - pattern.length;
  if (eof) return last >= start && at(last) ? last : undefined;
  for (let index = start; index <= last; index += 1) {
    if (at(index)) return index;
  }
  return undefined;
}

export function seekMatch(
  lines: string[],
  pattern: string[],
  start: number,
  eof = false,
  nfc = true,
): SeekHit | undefined {
  if (pattern.length === 0) {
    return undefined;
  }

  const levels = [
    (line: string) => line,
    (line: string) => line.trimEnd(),
    (line: string) => line.trim(),
    (line: string) => normalizeUnicode(line.trim(), nfc, false),
  ];
  for (const [level, norm] of levels.entries()) {
    const at = tryMatch(lines, pattern.map(norm), start, eof, norm);
    if (at !== undefined) {
      return { index: at, exact: level === 0 };
    }
  }

  return undefined;
}

export function seekRescueMatch(
  lines: string[],
  pattern: string[],
  start: number,
  eof = false,
): number | 'ambiguous' | undefined {
  if (pattern.length === 0) return undefined;
  const norm = normalizeRescue;
  const normalized = pattern.map(norm);
  const index = tryMatch(lines, normalized, start, eof, norm);
  if (
    index !== undefined &&
    !eof &&
    tryMatch(lines, normalized, index + 1, false, norm) !== undefined
  ) {
    return 'ambiguous';
  }
  return index;
}

export function seek(
  lines: string[],
  pattern: string[],
  start: number,
  eof = false,
  nfc = true,
): number {
  return seekMatch(lines, pattern, start, eof, nfc)?.index ?? -1;
}

export function commonEdges(
  old_lines: string[],
  new_lines: string[],
  same: LineComparator = (a, b) => a === b,
): { prefixLength: number; suffixLength: number } {
  let prefixLength = 0;

  while (
    prefixLength < old_lines.length &&
    prefixLength < new_lines.length &&
    same(old_lines[prefixLength], new_lines[prefixLength])
  ) {
    prefixLength += 1;
  }

  let suffixLength = 0;

  while (
    old_lines.length - suffixLength - 1 >= prefixLength &&
    new_lines.length - suffixLength - 1 >= prefixLength &&
    same(
      old_lines[old_lines.length - suffixLength - 1],
      new_lines[new_lines.length - suffixLength - 1],
    )
  ) {
    suffixLength += 1;
  }

  return { prefixLength, suffixLength };
}

function isSubsequence(shorter: string[], longer: string[]): boolean {
  let index = 0;
  for (const line of longer) {
    if (line === shorter[index]) index++;
  }
  return index === shorter.length;
}

function nonSubstitutionIndices({
  old_lines,
  new_lines,
  context = [],
}: PatchChunk) {
  const indices: number[] = [];
  let oldStart = 0;
  let newStart = 0;
  // Each context pair separates independent edit intervals.
  for (const [oldEnd, newEnd] of [
    ...context,
    [old_lines.length, new_lines.length],
  ]) {
    const old = old_lines.slice(oldStart, oldEnd);
    const next = new_lines.slice(newStart, newEnd);
    const onlyInsertsOrDeletes =
      old.length <= next.length
        ? isSubsequence(old, next)
        : isSubsequence(next, old);
    if (onlyInsertsOrDeletes) {
      // A redundant -/+ pair cannot authorize overwriting an unrelated line.
      for (let index = oldStart; index < oldEnd; index++) indices.push(index);
    }
    oldStart = oldEnd + 1;
    newStart = newEnd + 1;
  }
  return indices;
}

export function rescueByPrefixSuffix(
  lines: string[],
  chunk: PatchChunk,
  start: number,
): RescueResult {
  const { old_lines, new_lines, context = [] } = chunk;
  let prefixLength = 0;
  while (
    context[prefixLength]?.[0] === prefixLength &&
    context[prefixLength]?.[1] === prefixLength
  )
    prefixLength++;
  let suffixLength = 0;
  for (let index = context.length - 1; index >= prefixLength; index--) {
    const [oldIndex, newIndex] = context[index];
    if (
      oldIndex !== old_lines.length - suffixLength - 1 ||
      newIndex !== new_lines.length - suffixLength - 1
    )
      break;
    suffixLength++;
  }

  const common = commonEdges(old_lines, new_lines);
  const leftLength = prefixLength || common.prefixLength;
  const rightLength = suffixLength || common.suffixLength;
  if (
    leftLength === 0 ||
    rightLength === 0 ||
    leftLength + rightLength > old_lines.length
  ) {
    return { kind: 'miss' };
  }

  // Only the unicode + trim-end level is safe for fuzzy edges. Full-trim
  // would bind stale patches across indentation depths.
  const norm = (line: string) => normalizeUnicode(line.trimEnd());
  const pattern = old_lines.map(norm);
  const left = pattern.slice(0, leftLength);
  const rightOffset = pattern.length - rightLength;
  const right = pattern.slice(rightOffset);
  const normalized = lines.map(norm);
  const required = context
    .map(([oldIndex]) => oldIndex)
    .concat(nonSubstitutionIndices(chunk));

  let found: number | undefined;
  for (let index = start; index <= lines.length - pattern.length; index++) {
    if (
      !left.every((line, offset) => normalized[index + offset] === line) ||
      !right.every(
        (line, offset) => normalized[index + rightOffset + offset] === line,
      ) ||
      required.some((offset) => normalized[index + offset] !== pattern[offset])
    )
      continue;
    if (found !== undefined)
      return { kind: 'ambiguous', phase: 'prefix_suffix' };
    found = index;
  }
  if (found === undefined) return { kind: 'miss' };
  return {
    kind: 'match',
    edges: [prefixLength, suffixLength],
    hit: {
      start: found + prefixLength,
      del: old_lines.length - suffixLength - prefixLength,
      add: preserveContext(lines, found, new_lines, context).slice(
        prefixLength,
        new_lines.length - suffixLength,
      ),
    },
  };
}

export function preserveContext(
  lines: string[],
  start: number,
  inserted: string[],
  context: PatchChunk['context'],
): string[] {
  const result = [...inserted];
  for (const [oldIndex, newIndex] of context ?? []) {
    result[newIndex] = lines[start + oldIndex];
  }
  return result;
}

function score(a: string[], b: string[]): number {
  let previous = Array<number>(b.length + 1).fill(0);

  for (let i = 1; i <= a.length; i += 1) {
    const current = Array<number>(b.length + 1).fill(0);

    for (let j = 1; j <= b.length; j += 1) {
      current[j] =
        a[i - 1] === b[j - 1]
          ? previous[j - 1] + 1
          : Math.max(previous[j], current[j - 1]);
    }

    previous = current;
  }

  return previous[b.length];
}

function normalizeLcsLine(line: string): string {
  return normalizeUnicode(line).trim();
}

function countLcsUpperBound(a: string[], b: string[]): number {
  const counts = new Map<string, number>();

  for (const line of a) {
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }

  let shared = 0;
  for (const line of b) {
    const available = counts.get(line) ?? 0;
    if (available === 0) {
      continue;
    }

    shared += 1;
    if (available === 1) {
      counts.delete(line);
      continue;
    }

    counts.set(line, available - 1);
  }

  return shared;
}

function collectBorderAnchoredStarts(
  lines: string[],
  oldLines: string[],
  start: number,
): number[] {
  const candidates: number[] = [];
  const lastOffset = oldLines.length - 1;
  const firstLine = normalizeRescue(oldLines[0]);
  const lastLine = normalizeRescue(oldLines[lastOffset]);
  const maxStart = lines.length - oldLines.length;

  for (let index = start; index <= maxStart; index += 1) {
    if (
      normalizeRescue(lines[index]) === firstLine &&
      normalizeRescue(lines[index + lastOffset]) === lastLine
    ) {
      candidates.push(index);
      if (candidates.length > MAX_LCS_CANDIDATES) break;
    }
  }

  return candidates;
}

export function rescueByLcs(
  lines: string[],
  chunk: PatchChunk,
  start: number,
): RescueResult {
  const { old_lines, new_lines, context = [] } = chunk;
  if (old_lines.length === 0 || old_lines.length > MAX_LCS_CHUNK_LINES) {
    return { kind: 'miss' };
  }

  const needed = Math.ceil(old_lines.length * 0.7);
  const candidates = collectBorderAnchoredStarts(lines, old_lines, start);

  if (candidates.length === 0 || candidates.length > MAX_LCS_CANDIDATES) {
    return { kind: 'miss' };
  }

  let best: number | undefined;
  let bestScore = needed - 1;
  let tied = false;
  const normalizedOld = old_lines.map(normalizeLcsLine);
  const required = nonSubstitutionIndices(chunk);

  for (const index of candidates) {
    const window = lines
      .slice(index, index + old_lines.length)
      .map(normalizeLcsLine);
    if (
      required.some(
        (oldIndex) => window[oldIndex] !== normalizedOld[oldIndex],
      ) ||
      countLcsUpperBound(normalizedOld, window) < needed
    ) {
      continue;
    }

    const current = score(normalizedOld, window);

    if (current > bestScore) {
      bestScore = current;
      tied = false;
      best = index;
    } else if (current === bestScore) tied = true;
  }

  if (best === undefined) return { kind: 'miss' };
  if (tied) {
    return { kind: 'ambiguous', phase: 'lcs' };
  }
  // An LCS score locates a window, but cannot authorize moving context or
  // deleting a line that slid into an editable slot.
  if (
    context.some(
      ([oldIndex]) =>
        normalizeLcsLine(lines[best + oldIndex]) !== normalizedOld[oldIndex],
    )
  )
    return { kind: 'miss' };
  return {
    kind: 'match',
    hit: {
      start: best,
      del: old_lines.length,
      add: preserveContext(lines, best, new_lines, context),
    },
  };
}

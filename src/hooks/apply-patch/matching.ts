import type {
  LineComparator,
  MatchComparatorName,
  MatchHit,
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

type NamedComparator = {
  name: MatchComparatorName;
  exact: boolean;
  norm: (line: string) => string;
};

export type PreparedAutoRescueTarget = Record<MatchComparatorName, string>;

const LEVELS: NamedComparator[] = [
  { name: 'exact', exact: true, norm: (line) => line },
  { name: 'trim-end', exact: false, norm: (line) => line.trimEnd() },
  { name: 'trim', exact: false, norm: (line) => line.trim() },
  {
    name: 'unicode-trim',
    exact: false,
    norm: (line) => normalizeUnicode(line.trim()),
  },
];

const MAX_LCS_CHUNK_LINES = 48;
const MAX_LCS_CANDIDATES = 64;

export function prepareAutoRescueTarget(
  target: string,
): PreparedAutoRescueTarget {
  return Object.fromEntries(
    LEVELS.map(({ name, norm }) => [name, norm(target)]),
  ) as PreparedAutoRescueTarget;
}

export function matchesAt(
  candidate: string,
  target: PreparedAutoRescueTarget,
): MatchComparatorName | undefined {
  for (const { name, norm } of LEVELS) {
    if (norm(candidate) === target[name]) return name;
  }
  return undefined;
}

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

  for (const level of LEVELS) {
    const { exact } = level;
    const norm =
      level.name === 'unicode-trim'
        ? (line: string) => normalizeUnicode(line.trim(), nfc, false)
        : level.norm;
    const at = tryMatch(lines, pattern.map(norm), start, eof, norm);
    if (at !== undefined) {
      return { index: at, exact };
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
  const norm = LEVELS[3].norm;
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

function lowerBound(values: number[], target: number): number {
  let low = 0;
  let high = values.length;

  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (values[middle] < target) {
      low = middle + 1;
      continue;
    }

    high = middle;
  }

  return low;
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
  const left = old_lines.slice(0, leftLength).map(norm);
  const rightOffset = old_lines.length - rightLength;
  const right = old_lines.slice(rightOffset).map(norm);
  const normalized = lines.map(norm);
  const leftHits: number[] = [];
  const rightHits: number[] = [];

  for (let index = start; index < normalized.length; index += 1) {
    if (
      normalized[index] === left[0] &&
      left.every((line, offset) => normalized[index + offset] === line)
    ) {
      leftHits.push(index);
    }
    if (
      index > start &&
      normalized[index] === right[0] &&
      right.every((line, offset) => normalized[index + offset] === line)
    ) {
      rightHits.push(index);
    }
  }

  if (leftHits.length === 0 || rightHits.length === 0) {
    return { kind: 'miss' };
  }

  let hit: MatchHit | undefined;
  const required = context
    .map(([oldIndex]) => oldIndex)
    .concat(nonSubstitutionIndices(chunk));

  for (const leftIndex of leftHits) {
    const rightIndex = leftIndex + rightOffset;
    if (rightHits[lowerBound(rightHits, rightIndex)] !== rightIndex) continue;
    if (
      required.some(
        (oldIndex) =>
          normalized[leftIndex + oldIndex] !== norm(old_lines[oldIndex]),
      )
    ) {
      continue;
    }
    if (hit) return { kind: 'ambiguous', phase: 'prefix_suffix' };
    hit = {
      start: leftIndex + prefixLength,
      del: old_lines.length - suffixLength - prefixLength,
      add: preserveContext(lines, leftIndex, new_lines, context).slice(
        prefixLength,
        new_lines.length - suffixLength,
      ),
    };
  }

  if (!hit) {
    return { kind: 'miss' };
  }

  return { kind: 'match', hit, edges: [prefixLength, suffixLength] };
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
  if (oldLines.length === 0) {
    return [];
  }

  const candidates: number[] = [];
  const firstLine = prepareAutoRescueTarget(oldLines[0]);
  const lastLine = prepareAutoRescueTarget(oldLines[oldLines.length - 1]);

  // LCS keeps the full native-compatible chain at its borders, including
  // full-trim. Only prefix/suffix rescue excludes full-trim edge matches.
  const lastOffset = oldLines.length - 1;
  const maxStart = lines.length - oldLines.length;

  for (let index = start; index <= maxStart; index += 1) {
    const end = index + lastOffset;

    if (matchesAt(lines[index], firstLine) === undefined) {
      continue;
    }

    if (
      oldLines.length === 1 ||
      matchesAt(lines[end], lastLine) !== undefined
    ) {
      candidates.push(index);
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
  if (old_lines.length === 0 || lines.length === 0) {
    return { kind: 'miss' };
  }

  if (old_lines.length > MAX_LCS_CHUNK_LINES) {
    return { kind: 'miss' };
  }

  const needed =
    old_lines.length <= 2
      ? old_lines.length
      : Math.max(2, Math.ceil(old_lines.length * 0.7));
  const candidates = collectBorderAnchoredStarts(lines, old_lines, start);

  if (candidates.length === 0 || candidates.length > MAX_LCS_CANDIDATES) {
    return { kind: 'miss' };
  }

  let best: MatchHit | undefined;
  let bestScore = 0;
  let ties = 0;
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
      ties = 1;
      best = {
        start: index,
        del: old_lines.length,
        add: new_lines,
      };
      continue;
    }

    if (current === bestScore && current > 0) {
      ties += 1;
    }
  }

  if (!best || bestScore < needed) {
    return { kind: 'miss' };
  }

  if (ties > 1) {
    return { kind: 'ambiguous', phase: 'lcs' };
  }
  // An LCS score locates a window, but cannot authorize moving context or
  // deleting a line that slid into an editable slot.
  if (
    context.some(
      ([oldIndex]) =>
        normalizeLcsLine(lines[best.start + oldIndex]) !==
        normalizedOld[oldIndex],
    )
  )
    return { kind: 'miss' };
  best.add = preserveContext(lines, best.start, new_lines, context);
  return { kind: 'match', hit: best };
}

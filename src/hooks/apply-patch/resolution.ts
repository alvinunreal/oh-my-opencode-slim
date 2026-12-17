import {
  matchesAt,
  prepareAutoRescueTarget,
  preserveContext,
  rescueByLcs,
  rescueByPrefixSuffix,
  seek,
  seekRescueMatch,
} from './matching';
import {
  applyHits,
  CURRENT_PATCH_SEMANTICS,
  seekNativeChunk,
  splitFileLines,
} from './native-update';
import type { MatchHit, PatchChunk, ResolvedChunk } from './types';

export function resolveChunkStart(
  lines: string[],
  chunk: PatchChunk,
  start: number,
  nfc = true,
): number {
  if (!chunk.change_context) return start;

  const pattern = [chunk.change_context];
  const at = seek(lines, pattern, start, false, nfc);
  if (at >= 0) return at + 1;
  const rescued = seekRescueMatch(lines, pattern, start);
  if (rescued === 'ambiguous') {
    throw new Error(
      `Unicode rescue was ambiguous for context '${chunk.change_context}'`,
    );
  }
  return rescued === undefined ? start : rescued + 1;
}

function resolveUniqueAnchor(
  lines: string[],
  changeContext: string,
  start: number,
):
  | { kind: 'ambiguous' }
  | {
      kind: 'match';
      index: number;
      exact: boolean;
    } {
  let matchedIndex: number | undefined;
  const anchorTarget = prepareAutoRescueTarget(changeContext);

  for (let index = start; index < lines.length; index += 1) {
    if (!matchesAt(lines[index], anchorTarget)) {
      continue;
    }

    if (matchedIndex !== undefined) {
      return { kind: 'ambiguous' };
    }

    matchedIndex = index;
  }

  if (matchedIndex === undefined) throw new Error('Missing insertion anchor');

  return {
    kind: 'match',
    index: matchedIndex,
    exact: lines[matchedIndex] === changeContext,
  };
}

function buildResolvedChunk(
  lines: string[],
  chunk: PatchChunk,
  hit: MatchHit,
  rewritten: boolean,
  canonicalStart = hit.start,
  canonicalEnd = hit.start + hit.del,
  canonicalNewLines = chunk.new_lines,
  canonicalChangeContext?: string,
): ResolvedChunk {
  return {
    hit,
    canonical_old_lines: lines.slice(canonicalStart, canonicalEnd),
    canonical_new_lines: [...canonicalNewLines],
    canonical_change_context: canonicalChangeContext,
    resolved_is_end_of_file: canonicalEnd === lines.length,
    rewritten,
    canonical_start: canonicalStart,
    canonical_end: canonicalEnd,
  };
}

export function locateChunk(
  lines: string[],
  file: string,
  chunk: PatchChunk,
  start: number,
  nfc = true,
): ResolvedChunk {
  const old_lines = chunk.old_lines;
  let new_lines = chunk.new_lines;
  let context = chunk.context ?? [];
  let match = seekNativeChunk(lines, chunk, start, nfc);
  if (!match) {
    const find = (pattern: string[]) => {
      const index = seekRescueMatch(
        lines,
        pattern,
        start,
        chunk.is_end_of_file,
      );
      if (index === 'ambiguous') {
        throw new Error(
          `Unicode rescue was ambiguous in ${file}:\n${pattern.join('\n')}`,
        );
      }
      return index;
    };
    let index = find(old_lines);
    const retried = index === undefined && old_lines.at(-1) === '';
    if (retried) index = find(old_lines.slice(0, -1));
    if (index !== undefined) match = { index, exact: false, retried };
  }

  if (match) {
    const del = old_lines.length - Number(match.retried);
    const lastContext = context.at(-1);
    if (match.retried && lastContext?.[0] === del) {
      const newIndex = lastContext[1];
      new_lines = [
        ...new_lines.slice(0, newIndex),
        ...new_lines.slice(newIndex + 1),
      ];
      context = context.slice(0, -1);
    }
    const add = preserveContext(lines, match.index, new_lines, context);
    return buildResolvedChunk(
      lines,
      chunk,
      { start: match.index, del, add },
      !match.exact || match.retried,
      match.index,
      match.index + del,
      add,
    );
  }

  const prefixSuffix = rescueByPrefixSuffix(lines, chunk, start);

  if (prefixSuffix.kind === 'ambiguous') {
    throw new Error(
      `Prefix/suffix rescue was ambiguous in ${file}:\n${chunk.old_lines.join(
        '\n',
      )}`,
    );
  }

  if (prefixSuffix.kind === 'match') {
    const hit = prefixSuffix.hit;
    const [prefix, suffix] = prefixSuffix.edges ?? [0, 0];
    const end = hit.start + hit.del;
    return buildResolvedChunk(
      lines,
      chunk,
      hit,
      true,
      hit.start - prefix,
      end + suffix,
      [
        ...lines.slice(hit.start - prefix, hit.start),
        ...hit.add,
        ...lines.slice(end, end + suffix),
      ],
    );
  }

  const lcs = rescueByLcs(lines, chunk, start);

  if (lcs.kind === 'ambiguous') {
    throw new Error(
      `LCS rescue was ambiguous in ${file}:\n${chunk.old_lines.join('\n')}`,
    );
  }

  if (lcs.kind === 'match') {
    const hit = lcs.hit;
    return buildResolvedChunk(
      lines,
      chunk,
      hit,
      true,
      hit.start,
      hit.start + hit.del,
      hit.add,
    );
  }

  throw new Error(
    `Failed to find expected lines in ${file}:\n${chunk.old_lines.join('\n')}`,
  );
}

export function resolveUpdate(
  file: string,
  text: string,
  chunks: PatchChunk[],
  semantics = CURRENT_PATCH_SEMANTICS,
): {
  resolved: ResolvedChunk[];
  nextText: string;
} {
  const { lines, bom } = splitFileLines(text);
  const resolved: ResolvedChunk[] = [];
  let start = 0;

  for (const chunk of chunks) {
    const chunkStart = resolveChunkStart(lines, chunk, start, semantics.nfc);
    const canonicalContext =
      chunk.change_context && chunkStart > start
        ? lines[chunkStart - 1]
        : undefined;
    const contextRewritten = canonicalContext !== chunk.change_context;

    if (chunk.old_lines.length === 0) {
      const appendAt = lines.length;
      if (chunk.is_end_of_file || !chunk.change_context) {
        resolved.push(
          buildResolvedChunk(
            lines,
            chunk,
            { start: appendAt, del: 0, add: [...chunk.new_lines] },
            contextRewritten,
            appendAt,
            appendAt,
            chunk.new_lines,
            canonicalContext,
          ),
        );
        start = chunkStart;
        continue;
      }

      if (!canonicalContext) {
        throw new Error(
          `Failed to find insertion anchor in ${file}:\n${chunk.change_context}`,
        );
      }
      const anchorMatch = resolveUniqueAnchor(lines, canonicalContext, start);
      if (anchorMatch.kind === 'ambiguous') {
        throw new Error(
          `Insertion anchor was ambiguous in ${file}:\n${chunk.change_context}`,
        );
      }

      const insertAt = anchorMatch.index + 1;
      const hit = { start: insertAt, del: 0, add: [...chunk.new_lines] };
      if (insertAt === lines.length) {
        resolved.push(
          buildResolvedChunk(
            lines,
            chunk,
            hit,
            !anchorMatch.exact || contextRewritten,
            insertAt,
            insertAt,
            chunk.new_lines,
            canonicalContext,
          ),
        );
        start = insertAt;
        continue;
      }

      const anchor = lines[insertAt];
      resolved.push(
        buildResolvedChunk(
          lines,
          chunk,
          hit,
          true,
          insertAt,
          insertAt + 1,
          [...chunk.new_lines, anchor],
          canonicalContext,
        ),
      );
      start = insertAt;
      continue;
    }

    const found = locateChunk(lines, file, chunk, chunkStart, semantics.nfc);
    if (chunk.is_end_of_file && !found.resolved_is_end_of_file) {
      throw new Error(`Failed to find EOF-anchored lines in ${file}`);
    }
    if (
      chunk.change_context &&
      !canonicalContext &&
      seekRescueMatch(
        lines,
        found.canonical_old_lines,
        start,
        chunk.is_end_of_file,
      ) !== found.canonical_start
    ) {
      throw new Error(
        `Failed to find context '${chunk.change_context}' in ${file}`,
      );
    }
    found.canonical_change_context = canonicalContext;
    found.rewritten ||= contextRewritten;
    resolved.push(found);
    start = found.hit.start + found.hit.del;
  }

  const hits = resolved.map(({ hit }) => hit).sort((a, b) => a.start - b.start);

  for (let index = 1; index < hits.length; index += 1) {
    const previous = hits[index - 1];
    const current = hits[index];
    if (previous.start + previous.del > current.start) {
      throw new Error(`Overlapping patch chunks in ${file}`);
    }
  }

  return {
    resolved,
    nextText: applyHits(lines, hits, bom, semantics),
  };
}

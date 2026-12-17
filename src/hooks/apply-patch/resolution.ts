import {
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

function resolveChunkStart(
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

function buildResolvedChunk(
  lines: string[],
  hit: MatchHit,
  rewritten: boolean,
  [prefix, suffix] = [0, 0],
): ResolvedChunk {
  const start = hit.start - prefix;
  const tail = hit.start + hit.del;
  const end = tail + suffix;
  return {
    hit,
    rewritten,
    start,
    end,
    canonical: {
      old_lines: lines.slice(start, end),
      new_lines: [
        ...lines.slice(start, hit.start),
        ...hit.add,
        ...lines.slice(tail, end),
      ],
    },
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
      { start: match.index, del, add },
      !match.exact || match.retried,
    );
  }

  let rescue = rescueByPrefixSuffix(lines, chunk, start);
  if (rescue.kind === 'miss') rescue = rescueByLcs(lines, chunk, start);
  if (rescue.kind === 'ambiguous') {
    const phase = rescue.phase === 'lcs' ? 'LCS' : 'Prefix/suffix';
    throw new Error(
      `${phase} rescue was ambiguous in ${file}:\n${old_lines.join('\n')}`,
    );
  }
  if (rescue.kind === 'match')
    return buildResolvedChunk(lines, rescue.hit, true, rescue.edges);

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

    let found: ResolvedChunk;
    if (chunk.old_lines.length === 0) {
      const append = chunk.is_end_of_file || !chunk.change_context;
      if (!append) {
        if (!canonicalContext) {
          throw new Error(
            `Failed to find insertion anchor in ${file}:\n${chunk.change_context}`,
          );
        }
        if (
          seekRescueMatch(lines, [canonicalContext], start) !==
          chunkStart - 1
        ) {
          throw new Error(
            `Insertion anchor was ambiguous in ${file}:\n${chunk.change_context}`,
          );
        }
      }
      const insertAt = append ? lines.length : chunkStart;
      const suffix = Number(insertAt < lines.length);
      found = buildResolvedChunk(
        lines,
        { start: insertAt, del: 0, add: [...chunk.new_lines] },
        !!suffix,
        [0, suffix],
      );
      start = chunkStart;
    } else {
      found = locateChunk(lines, file, chunk, chunkStart, semantics.nfc);
      if (chunk.is_end_of_file && found.end !== lines.length) {
        throw new Error(`Failed to find EOF-anchored lines in ${file}`);
      }
      if (
        chunk.change_context &&
        !canonicalContext &&
        seekRescueMatch(
          lines,
          found.canonical.old_lines,
          start,
          chunk.is_end_of_file,
        ) !== found.start
      ) {
        throw new Error(
          `Failed to find context '${chunk.change_context}' in ${file}`,
        );
      }
      start = found.hit.start + found.hit.del;
    }
    found.canonical.change_context = canonicalContext;
    found.canonical.is_end_of_file = chunk.is_end_of_file;
    found.rewritten ||= contextRewritten;
    resolved.push(found);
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

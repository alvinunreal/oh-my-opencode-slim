import { seek, seekMatch } from './matching';
import type { MatchHit, PatchChunk } from './types';

export function splitFileLines(text: string) {
  const content = text.replace(/^\uFEFF+/, '');
  const lines = content.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return { lines, bom: content !== text };
}

export function applyHits(
  lines: string[],
  hits: MatchHit[],
  bom = false,
): string {
  const out = [...lines];
  for (let index = hits.length - 1; index >= 0; index -= 1) {
    const { start, del, add } = hits[index];
    out.splice(start, del, ...add);
  }
  out.push('');
  const text = out.join('\n');
  const content = text.replace(/^\uFEFF+/, '');
  return bom || content !== text ? `\uFEFF${content}` : content;
}

export function seekNativeChunk(
  lines: string[],
  chunk: PatchChunk,
  start: number,
) {
  const find = (pattern: string[]) =>
    seekMatch(lines, pattern, start, chunk.is_end_of_file);
  const full = find(chunk.old_lines);
  if (full) return { ...full, retried: false };
  if (chunk.old_lines.at(-1) !== '') return undefined;
  const shortened = find(chunk.old_lines.slice(0, -1));
  if (shortened) return { ...shortened, retried: true };
  return undefined;
}

export function nativeDeriveUpdate(
  text: string,
  chunks: PatchChunk[],
): string | undefined {
  const { lines, bom } = splitFileLines(text);
  const hits: MatchHit[] = [];
  let cursor = 0;

  for (const chunk of chunks) {
    if (chunk.change_context) {
      const at = seek(lines, [chunk.change_context], cursor, false);
      if (at < 0) return undefined;
      cursor = at + 1;
    }

    if (chunk.old_lines.length === 0) {
      const at = lines.length;
      hits.push({ start: at, del: 0, add: chunk.new_lines });
      continue;
    }

    const match = seekNativeChunk(lines, chunk, cursor);
    if (!match) return undefined;
    const del = chunk.old_lines.length - Number(match.retried);
    const add =
      match.retried && chunk.new_lines.at(-1) === ''
        ? chunk.new_lines.slice(0, -1)
        : chunk.new_lines;
    hits.push({ start: match.index, del, add });
    cursor = match.index + del;
  }

  hits.sort((a, b) => a.start - b.start);
  return applyHits(lines, hits, bom);
}

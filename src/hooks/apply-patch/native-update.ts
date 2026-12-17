import { seek, seekMatch } from './matching';
import type { MatchHit, PatchChunk } from './types';

export type PatchSemantics = { nfc: boolean; restoreTerminator: boolean };

export const CURRENT_PATCH_SEMANTICS: PatchSemantics = {
  nfc: true,
  restoreTerminator: true,
};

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
  semantics = CURRENT_PATCH_SEMANTICS,
): string {
  const out = [...lines];
  for (let index = hits.length - 1; index >= 0; index -= 1) {
    const { start, del, add } = hits[index];
    out.splice(start, del, ...add);
  }
  if (semantics.restoreTerminator || out.at(-1) !== '') out.push('');
  const text = out.join('\n');
  const content = text.replace(/^\uFEFF+/, '');
  return bom || content !== text ? `\uFEFF${content}` : content;
}

export function seekNativeChunk(
  lines: string[],
  chunk: PatchChunk,
  start: number,
  nfc: boolean,
) {
  const find = (pattern: string[]) =>
    seekMatch(lines, pattern, start, chunk.is_end_of_file, nfc);
  const full = find(chunk.old_lines);
  if (full) return { ...full, retried: false };
  if (chunk.old_lines.at(-1) !== '') return undefined;
  const shortened = find(chunk.old_lines.slice(0, -1));
  if (shortened) return { ...shortened, retried: true };
  return undefined;
}

export function nativeDeriveUpdate(
  file: string,
  text: string,
  chunks: PatchChunk[],
  semantics: PatchSemantics,
): string {
  const { lines, bom } = splitFileLines(text);
  const hits: MatchHit[] = [];
  let cursor = 0;

  for (const chunk of chunks) {
    if (chunk.change_context) {
      const at = seek(
        lines,
        [chunk.change_context],
        cursor,
        false,
        semantics.nfc,
      );
      if (at < 0) {
        throw new Error(
          `Failed to find context '${chunk.change_context}' in ${file}`,
        );
      }
      cursor = at + 1;
    }

    if (chunk.old_lines.length === 0) {
      const at = lines.length;
      hits.push({ start: at, del: 0, add: chunk.new_lines });
      continue;
    }

    const match = seekNativeChunk(lines, chunk, cursor, semantics.nfc);
    if (!match) {
      throw new Error(
        `Failed to find expected lines in ${file}:\n${chunk.old_lines.join('\n')}`,
      );
    }
    const del = chunk.old_lines.length - Number(match.retried);
    const add =
      match.retried && chunk.new_lines.at(-1) === ''
        ? chunk.new_lines.slice(0, -1)
        : chunk.new_lines;
    hits.push({ start: match.index, del, add });
    cursor = match.index + del;
  }

  hits.sort((a, b) => a.start - b.start);
  return applyHits(lines, hits, bom, semantics);
}

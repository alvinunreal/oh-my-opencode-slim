import { commonEdges } from './matching';
import type { ParsedPatch, PatchChunk, PatchHunk } from './types';

const HEADERS = [
  { prefix: '*** Add File:', type: 'add' },
  { prefix: '*** Delete File:', type: 'delete' },
  { prefix: '*** Update File:', type: 'update' },
] as const;

function parseHeader(lines: string[], index: number) {
  const line = lines[index].trim();
  const header = HEADERS.find(({ prefix }) => line.startsWith(prefix));
  if (!header) return null;
  const file = line.slice(header.prefix.length).trim();
  if (!file) return null;

  let move: string | undefined;
  let next = index + 1;
  if (header.type === 'update' && lines[next]?.startsWith('*** Move to:')) {
    move = lines[next].slice('*** Move to:'.length).trim();
    if (!move) return null;
    next += 1;
  }

  return {
    type: header.type,
    file,
    move,
    next,
    canonicalized:
      !line.startsWith(`${header.prefix} `) ||
      (move !== undefined && !lines[index + 1].startsWith('*** Move to: ')),
  };
}

function unexpectedPatchLine(context: string, line: string): never {
  const rendered = line.length === 0 ? '<empty>' : line;
  throw new Error(
    `Invalid patch format: unexpected line ${context}: ${rendered}`,
  );
}

const isContextHeader = (line: string) =>
  line.trimEnd() === '@@' || line.startsWith('@@ ');

function parseChunks(
  lines: string[],
  index: number,
  state: { canonicalized: boolean },
) {
  const chunks: PatchChunk[] = [];
  let at = index;

  while (at < lines.length && !lines[at].startsWith('***')) {
    if (lines[at].trimEnd() === '' && chunks.at(-1)?.is_end_of_file) {
      at += 1;
      continue;
    }
    const implicit =
      chunks.length === 0 && (lines[at] === '' || /^[ +-]/.test(lines[at]));
    if (!isContextHeader(lines[at]) && !implicit) {
      unexpectedPatchLine('in update body', lines[at]);
    }
    if (chunks[chunks.length - 1]?.is_end_of_file) {
      throw new Error('Invalid patch format: chunk follows End of File');
    }

    const changeContext = implicit
      ? undefined
      : lines[at].trimEnd().slice(3) || undefined;
    if (!implicit) at += 1;

    const old_lines: string[] = [];
    const new_lines: string[] = [];
    const context: NonNullable<PatchChunk['context']> = [];
    let eof = false;

    while (
      at < lines.length &&
      !lines[at].startsWith('@@') &&
      (!lines[at].startsWith('***') ||
        lines[at].trimEnd() === '*** End of File')
    ) {
      const line = lines[at];

      if (line.trimEnd() === '*** End of File') {
        eof = true;
        at += 1;
        break;
      }

      if (line === '' || line.startsWith(' ')) {
        if (line.trim() === '*** End Patch') {
          throw new Error('Invalid patch format: End Patch in hunk context');
        }
        context.push([old_lines.length, new_lines.length]);
        old_lines.push(line.slice(1));
        new_lines.push(line.slice(1));
        if (line === '') state.canonicalized = true;
        at += 1;
        continue;
      }

      if (line.startsWith('-')) {
        old_lines.push(line.slice(1));
        at += 1;
        continue;
      }

      if (line.startsWith('+')) {
        new_lines.push(line.slice(1));
        at += 1;
        continue;
      }

      unexpectedPatchLine('in patch chunk', line);
    }

    if (old_lines.length === 0 && new_lines.length === 0) {
      throw new Error(
        'Invalid patch format: Update hunk does not contain any lines',
      );
    }
    chunks.push({
      old_lines,
      new_lines,
      ...(context.length > 0 && { context }),
      change_context: changeContext,
      is_end_of_file: eof || undefined,
    });
  }

  return { chunks, next: at };
}

function parseAdd(lines: string[], index: number) {
  const contents: string[] = [];
  let at = index;

  while (at < lines.length && !lines[at].startsWith('***')) {
    if (lines[at] === '') break;
    if (lines[at].startsWith('+')) {
      contents.push(`${lines[at].slice(1)}\n`);
      at += 1;
      continue;
    }

    unexpectedPatchLine('in Add File body', lines[at]);
  }

  return {
    content: contents.join(''),
    next: at,
  };
}

export function parsePatch(patchText: string): ParsedPatch {
  const text = patchText.trim();
  const heredoc = text.match(
    /^(?:cat\s+)?<<(['"]?)(\w+)\1\s*\n([\s\S]*?)\n\2\s*$/,
  );
  const fence = text.match(/^```(?:patch|diff)?[ \t]*\r?\n([\s\S]*?)\n```$/i);
  const lines = (heredoc?.[3] ?? fence?.[1] ?? text)
    .split('\n')
    .map((line) => line.replace(/\r$/, ''));
  const end = lines.length - 1;
  if (
    end < 1 ||
    lines[0].trim() !== '*** Begin Patch' ||
    lines[end].trim() !== '*** End Patch'
  ) {
    throw new Error('Invalid patch format: missing Begin/End markers');
  }
  lines[end] = '*** End Patch';

  const hunks: PatchHunk[] = [];
  const state = { canonicalized: text !== patchText || !!heredoc || !!fence };
  let index = 1;

  while (index < end) {
    const header = parseHeader(lines, index);

    if (!header && lines[index] === '') {
      state.canonicalized = true;
      index += 1;
      continue;
    }
    if (!header) {
      unexpectedPatchLine('between hunks', lines[index]);
    }
    state.canonicalized ||= header.canonicalized;

    if (header.type === 'add') {
      const next = parseAdd(lines, header.next);
      hunks.push({
        type: 'add',
        path: header.file,
        contents: next.content,
      });
      index = next.next;
      continue;
    }

    if (header.type === 'delete') {
      hunks.push({ type: 'delete', path: header.file });
      index = header.next;
      continue;
    }

    const next = parseChunks(lines, header.next, state);
    if (next.chunks.length === 0) {
      throw new Error(
        `Invalid patch format: Update File is missing @@ chunk body: ${header.file}`,
      );
    }

    hunks.push({
      type: 'update',
      path: header.file,
      move_path: header.move,
      chunks: next.chunks,
    });
    index = next.next;
  }

  return state.canonicalized ? { hunks, canonicalized: true } : { hunks };
}

function renderChunk(chunk: PatchChunk): string[] {
  const lines = [chunk.change_context ? `@@ ${chunk.change_context}` : '@@'];
  const { prefixLength: prefix, suffixLength: suffix } = commonEdges(
    chunk.old_lines,
    chunk.new_lines,
    (a, b) => a === b && a.trim() !== '*** End Patch',
  );

  for (const line of chunk.old_lines.slice(0, prefix)) lines.push(` ${line}`);
  for (const line of chunk.old_lines.slice(
    prefix,
    chunk.old_lines.length - suffix,
  ))
    lines.push(`-${line}`);
  for (const line of chunk.new_lines.slice(
    prefix,
    chunk.new_lines.length - suffix,
  ))
    lines.push(`+${line}`);
  for (const line of chunk.old_lines.slice(chunk.old_lines.length - suffix))
    lines.push(` ${line}`);

  if (chunk.is_end_of_file) {
    lines.push('*** End of File');
  }

  return lines;
}

function renderAddContents(contents: string): string[] {
  if (contents.length === 0) {
    return [];
  }

  if (!contents.endsWith('\n'))
    throw new Error('Add contents lack a terminator');
  return contents
    .slice(0, -1)
    .split('\n')
    .map((line) => `+${line}`);
}

export function formatPatch(patch: ParsedPatch): string {
  const lines = ['*** Begin Patch'];

  for (const hunk of patch.hunks) {
    if (hunk.type === 'add') {
      lines.push(`*** Add File: ${hunk.path}`);
      lines.push(...renderAddContents(hunk.contents));
      continue;
    }

    if (hunk.type === 'delete') {
      lines.push(`*** Delete File: ${hunk.path}`);
      continue;
    }

    lines.push(`*** Update File: ${hunk.path}`);
    if (hunk.move_path) {
      lines.push(`*** Move to: ${hunk.move_path}`);
    }
    for (const chunk of hunk.chunks) {
      lines.push(...renderChunk(chunk));
    }
  }

  lines.push('*** End Patch');
  // Native strips one CR from each patch line, even when the CR is payload.
  return lines
    .map((line) => (line.endsWith('\r') ? `${line}\r` : line))
    .join('\n');
}

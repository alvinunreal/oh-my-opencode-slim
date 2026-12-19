import { afterEach, expect } from 'bun:test';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as previous from '@opencode/util/patch';
import * as current from '@opencode/util-263/patch';

import { rewritePatch } from './rewrite';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

export async function createTempDir(prefix = 'apply-patch-'): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

export async function writeFixture(
  root: string,
  relativePath: string,
  contents: string,
): Promise<void> {
  const target = path.join(root, relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, 'utf-8');
}

export async function readText(
  root: string,
  relativePath: string,
): Promise<string> {
  return await readFile(path.join(root, relativePath), 'utf-8');
}

export const patch = (...body: string[]) =>
  ['*** Begin Patch', ...body, '*** End Patch'].join('\n');

export async function createFixture(files: Record<string, string>) {
  const root = await createTempDir();
  for (const [file, text] of Object.entries(files))
    await writeFixture(root, file, text);
  return root;
}

export async function expectFiles(
  root: string,
  expected: Record<string, string | null>,
) {
  for (const [file, text] of Object.entries(expected)) {
    if (text === null) await expect(readText(root, file)).rejects.toThrow();
    else expect(await readText(root, file)).toBe(text);
  }
}

export async function applyPatch(
  root: string,
  patchText: string,
  version: '2.6.3' | '2.4.3' = '2.6.3',
): Promise<void> {
  const { derive, joinBom, parse } = version === '2.4.3' ? previous : current;
  const parsed = parse(patchText);
  if (parsed._tag === 'Failure') throw parsed.failure;
  const staged = new Map<string, string | null>();
  const steps: { target: string; text: string | null; source?: string }[] = [];
  for (const hunk of parsed.success) {
    const source = path.resolve(root, hunk.path);
    if (hunk.type === 'add') {
      staged.set(source, hunk.contents);
      steps.push({ target: source, text: hunk.contents });
      continue;
    }
    const original = staged.has(source)
      ? staged.get(source)
      : await readFile(source, 'utf-8');
    if (original == null) throw new Error(`Native source missing: ${source}`);
    if (hunk.type === 'delete') {
      staged.set(source, null);
      steps.push({ target: source, text: null });
      continue;
    }
    const target = hunk.movePath ? path.resolve(root, hunk.movePath) : source;
    const { content, bom } = derive(source, hunk.chunks, original);
    const text = joinBom(content, bom);
    if (target !== source) staged.set(source, null);
    staged.set(target, text);
    steps.push({
      target,
      text,
      source: target !== source ? source : undefined,
    });
  }
  for (const { target, text, source } of steps) {
    if (text === null) await unlink(target);
    else {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, text);
      if (source) await unlink(source);
    }
  }
}

export async function rewritePatchText(
  root: string,
  patchText: string,
  worktree?: string,
): Promise<string> {
  return (await rewritePatch(root, patchText, worktree)).patchText;
}

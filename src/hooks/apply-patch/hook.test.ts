import { describe, expect, test } from 'bun:test';
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { buildPluginInput } from '../../v2/client-shim';
import { createToolExecuteBridges } from '../../v2/setup';
import { parsePatch } from './codec';
import { createApplyPatchHook } from './index';
import {
  applyPatch,
  createFixture,
  createTempDir,
  expectFiles,
  patch,
  writeFixture,
} from './test-helpers';

function createHook(
  root = '/tmp/hook-root',
  worktree = root,
  version = '2.6.3',
) {
  return createApplyPatchHook({
    client: {} as never,
    directory: root,
    worktree,
    patchHost: { version, directory: root, hasCd: async () => false },
  } as never);
}

async function runHook(root: string, patchText: string, worktree?: string) {
  const hook = createHook(root, worktree);
  const output = { args: { patchText } };
  await hook['tool.execute.before']({ tool: 'patch' }, output);
  return output.args.patchText;
}

describe('apply-patch/hook', () => {
  test.each([
    ['blank after EOF', 'x\ny\n', '@@\n-y\n+Y\n*** End of File\n', 'x\nY\n'],
    [
      'unprefixed blank context',
      'before\n\nafter\n',
      '@@\n before\n\n-after\n+done',
      'before\n\ndone\n',
    ],
    ['implicit first chunk', 'before\n', '-before\n+after', 'after\n'],
    [
      'append after a trailing blank',
      '# Title\n\n',
      '@@\n+Paragraph',
      '# Title\n\nParagraph\n',
    ],
    [
      'host Unicode table',
      'a\u202fb\nx \u2212 y\n',
      '@@\n-a b\n-x - y\n+done',
      'done\n',
    ],
  ])('forwards %s as a native patch', async (name, text, body, expected) => {
    const root = await createFixture({ 'a.txt': text });
    const forwarded = await runHook(
      root,
      patch('*** Update File: a.txt', body),
    );
    if (name === 'unprefixed blank context')
      expect(forwarded).toContain('\n \n');
    await applyPatch(root, forwarded);
    await expectFiles(root, { 'a.txt': expected });
  });

  test('preserves EOF anchoring', async () => {
    const root = await createFixture({
      'a.txt': 'first\nsame\nmiddle\nsame\n',
    });
    const input = patch(
      '*** Update File: a.txt',
      '@@',
      '-same',
      '+last',
      '*** End of File',
    );
    const forwarded = await runHook(root, input);
    await expect(
      runHook(root, input.replace('-same\n+last', '-middle\n+changed')),
    ).rejects.toThrow();
    await applyPatch(root, forwarded);
    await expectFiles(root, { 'a.txt': 'first\nsame\nmiddle\nlast\n' });
  });

  test.each([
    ['+b\n+\n*** Update File: a.txt\n@@\n+c', 'a\n\nb\nc\n'],
    ['-a\n+A', 'A\n'],
  ])('uses the 2.4.3 terminator with %j', async (body, expected) => {
    const root = await createTempDir();
    await writeFixture(root, 'a.txt', 'a\n\n');
    const hook = createHook(root, root, '2.4.3');
    const output = {
      args: {
        patchText: `*** Begin Patch\n*** Update File: a.txt\n@@\n${body}\n*** End Patch`,
      },
    };
    const original = output.args.patchText;
    await hook['tool.execute.before']({ tool: 'patch' }, output);
    if (body.includes('*** Update File:'))
      expect(output.args.patchText).not.toBe(original);
    await applyPatch(root, output.args.patchText, '2.4.3');
    expect(await readFile(path.join(root, 'a.txt'), 'utf-8')).toBe(expected);
  });

  test('v2 canonicalizes tolerated blank section separators', async () => {
    const root = await createFixture({ 'a.txt': 'a\n' });
    await applyPatch(
      root,
      await runHook(
        root,
        patch(
          '*** Add File: n.txt',
          '+n',
          '',
          '*** Update File: a.txt',
          '@@',
          '-a',
          '+A',
        ),
      ),
    );
    await expectFiles(root, { 'a.txt': 'A\n', 'n.txt': 'n\n' });
  });

  test('passes unrelated tools through byte-identically', async () => {
    const hook = createHook();
    const patchText = '*** Begin Patch\n*** End Patch';
    for (const tool of ['read', 'grep', 'patched', 'apply_patch']) {
      const output = { args: { patchText } };

      await hook['tool.execute.before']({ tool }, output);

      expect(output.args.patchText).toBe(patchText);
    }
  });

  test('serves the v2 native patch tool: rewrites and mutates args in place', async () => {
    const root = await createTempDir('apply-patch-hook-');
    await writeFixture(root, 'sample.txt', 'prefix\nstale-value\nsuffix\n');
    const hook = createHook(root);
    const patchText = `*** Begin Patch
*** Update File: sample.txt
@@
 prefix
-old-value
+new-value
 suffix
*** End Patch`;
    const args = { patchText };
    const output = { args };

    await hook['tool.execute.before']({ tool: 'patch' }, output);

    expect(output.args).toBe(args);
    expect(args.patchText).toContain('-stale-value');
    expect(args.patchText).toContain('+new-value');

    await applyPatch(root, args.patchText);
    expect(await readFile(path.join(root, 'sample.txt'), 'utf-8')).toBe(
      'prefix\nnew-value\nsuffix\n',
    );
  });

  test('v2 patch tool with a non-string patchText passes through untouched', async () => {
    const hook = createHook();
    const output = { args: { patchText: 42 } };

    await hook['tool.execute.before']({ tool: 'patch' }, output);

    expect(output.args.patchText).toBe(42);
  });

  test('blocks an unrecoverable patch as verification before native execution', async () => {
    const root = await createTempDir('apply-patch-hook-');
    await writeFixture(root, 'sample.txt', 'alpha\nbeta\ngamma\n');
    const hook = createHook(root);
    const patchText = `*** Begin Patch
*** Update File: sample.txt
@@
-missing
+omega
*** End Patch`;
    const output = { args: { patchText } };

    await expect(
      hook['tool.execute.before']({ tool: 'patch' }, output),
    ).rejects.toThrow(
      'patch verification failed: Failed to find expected lines',
    );

    expect(output.args.patchText).toBe(patchText);
  });

  test('passes through an absolute target outside root/worktree before native execution', async () => {
    const root = await createTempDir('apply-patch-hook-');
    const outsideDir = await createTempDir('apply-patch-hook-outside-');
    const outsidePath = path.join(outsideDir, 'outside.txt');
    await writeFile(outsidePath, 'outside\n', 'utf-8');
    const patchText = `*** Begin Patch
*** Update File: ${outsidePath}
@@
-outside
+changed
*** End Patch`;
    expect(await runHook(root, patchText, root)).toBe(patchText);
    expect(await readFile(outsidePath, 'utf-8')).toBe('outside\n');
  });

  test('rewrites a stale prefix patch and remains applicable', async () => {
    const root = await createTempDir('apply-patch-hook-');
    await writeFixture(
      root,
      'sample.txt',
      'top\nA\nB-stale\nC\nD\nE\nbottom\n',
    );
    const patchText = `*** Begin Patch
*** Update File: sample.txt
@@ top
 A
-B
-C
-D
-E
+B
+C
+D
+X
*** End Patch`;
    const rewrittenText = await runHook(root, patchText);
    const rewritten = parsePatch(rewrittenText).hunks[0];
    expect(rewritten.type).toBe('update');
    expect(
      rewritten.type === 'update' && rewritten.chunks[0]?.old_lines,
    ).toEqual(['A', 'B-stale', 'C', 'D', 'E']);

    await applyPatch(root, rewrittenText);
    expect(await readFile(path.join(root, 'sample.txt'), 'utf-8')).toBe(
      'top\nA\nB\nC\nD\nX\nbottom\n',
    );
  });

  test('blocks a malformed @@ at runtime before native execution', async () => {
    const root = await createTempDir('apply-patch-hook-');
    await writeFixture(root, 'sample.txt', 'alpha\nbeta\n');
    const hook = createHook(root);
    const patchText = `*** Begin Patch
*** Update File: sample.txt
@@
 alpha
garbage
-beta
+BETA
*** End Patch`;
    const output = { args: { patchText } };

    await expect(
      hook['tool.execute.before']({ tool: 'patch' }, output),
    ).rejects.toThrow(
      'patch validation failed: Invalid patch format: unexpected line in patch chunk: garbage',
    );

    expect(output.args.patchText).toBe(patchText);
  });

  test.skipIf(process.platform === 'win32' || (process.getuid?.() ?? 0) === 0)(
    'blocks internal guard errors before native execution',
    async () => {
      const root = await createTempDir('apply-patch-hook-');
      const lockedDir = path.join(root, 'locked');
      await mkdir(lockedDir, { recursive: true });
      await chmod(lockedDir, 0o000);
      const hook = createHook(root);
      const patchText = `*** Begin Patch
*** Add File: locked/child.txt
+fresh
*** End Patch`;
      const output = { args: { patchText } };

      try {
        await expect(
          hook['tool.execute.before']({ tool: 'patch' }, output),
        ).rejects.toThrow('patch internal error:');

        expect(output.args.patchText).toBe(patchText);
      } finally {
        await chmod(lockedDir, 0o755);
      }
    },
  );

  test('rewrites anchored insertion to avoid native EOF handling', async () => {
    const root = await createFixture({
      'sample.txt': 'top\nanchor-insert\nafter-anchor\nend\n',
    });
    const input = patch(
      '*** Update File: sample.txt',
      '@@ anchor-insert',
      '+middle-inserted',
    );
    await applyPatch(root, await runHook(root, input));
    await expectFiles(root, {
      'sample.txt': 'top\nanchor-insert\nmiddle-inserted\nafter-anchor\nend\n',
    });
  });

  test('rewrites only the update hunk in a patch with add + update', async () => {
    const root = await createFixture({
      'sample.txt': 'top\nprefix\nstale-value\nsuffix\n',
    });
    const patchText = `*** Begin Patch
*** Add File: added.txt
+fresh
*** Update File: sample.txt
@@ top
 prefix
-old-value
+new-value
 suffix
*** End Patch`;
    const rewritten = await runHook(root, patchText);
    expect(rewritten).toBe(patchText.replace('-old-value', '-stale-value'));
    await applyPatch(root, rewritten);
    await expectFiles(root, {
      'sample.txt': 'top\nprefix\nnew-value\nsuffix\n',
      'added.txt': 'fresh\n',
    });
  });

  test('preserves an absolute path inside worktree without a confirmed session directory', async () => {
    const worktree = await createTempDir('apply-patch-worktree-');
    const root = path.join(worktree, 'subdir');
    await mkdir(root, { recursive: true });
    const siblingPath = path.join(worktree, 'shared.txt');
    const patchText = `*** Begin Patch
*** Add File: ${siblingPath}
+fresh
*** End Patch`;
    expect(
      parsePatch(await runHook(root, patchText, worktree)).hunks[0],
    ).toMatchObject({
      type: 'add',
      path: siblingPath,
      contents: 'fresh\n',
    });
  });

  test('v2 bridge leaves absolute and session-relative patch paths to the host when cd is available', async () => {
    const root = await createTempDir();
    const cwd = path.join(root, 'pkg');
    await writeFixture(root, 'same.txt', 'parent\n');
    await writeFixture(cwd, 'same.txt', 'child\n');
    let probes = 0;
    const hook = createApplyPatchHook(
      buildPluginInput({
        app: { name: 'opencode', version: '2.6.3' },
        location: { directory: root },
        tool: {
          list: async () => {
            probes++;
            return [{ id: 'cd' }];
          },
        },
      } as never) as never,
    );
    const { beforeBridge } = createToolExecuteBridges(
      (input, output) => hook['tool.execute.before'](input, output as never),
      undefined,
    );
    expect(probes).toBe(0);
    const patchText = `*** Begin Patch\n*** Delete File: ${path.join(root, 'same.txt')}\n*** Update File: same.txt\n@@\n-child\n+updated\n*** End Patch`;
    const event = {
      tool: 'patch',
      sessionID: 'session',
      id: 'patch-call',
      input: { patchText },
    };
    await beforeBridge(event);
    expect(probes).toBe(1);
    expect(event.input.patchText).toBe(patchText);
    await applyPatch(cwd, event.input.patchText);
    await expect(
      readFile(path.join(root, 'same.txt'), 'utf-8'),
    ).rejects.toThrow();
    expect(await readFile(path.join(cwd, 'same.txt'), 'utf-8')).toBe(
      'updated\n',
    );
  });

  test('passes through mixed patches with outside paths without partial rewrite', async () => {
    const root = await createTempDir('apply-patch-hook-');
    const outsideDir = await createTempDir('apply-patch-hook-outside-');
    await writeFixture(root, 'sample.txt', 'prefix\nstale-value\nsuffix\n');
    await writeFixture(outsideDir, 'outside.txt', 'legacy\n');
    const outsideAdded = path.join(path.dirname(root), 'outside-added.txt');
    const patchText = `*** Begin Patch
*** Add File: ../outside-added.txt
+fresh
*** Update File: sample.txt
@@
 prefix
-old-value
+new-value
 suffix
*** Delete File: ../${path.basename(outsideDir)}/outside.txt
*** End Patch`;
    expect(await runHook(root, patchText)).toBe(patchText);
    await expectFiles(root, { 'sample.txt': 'prefix\nstale-value\nsuffix\n' });
    expect(await stat(outsideAdded).catch(() => null)).toBeNull();
    await expectFiles(outsideDir, { 'outside.txt': 'legacy\n' });
  });

  test.skipIf(process.platform === 'win32')(
    'a colon in a local filename does not bypass the Add guard',
    async () => {
      const root = await createTempDir();
      await writeFixture(root, 'README.md', 'original\n');
      const patch = (target: string) =>
        `*** Begin Patch\n*** Add File: ${target}\n+fresh\n*** Add File: README.md\n+overwrite\n*** End Patch`;
      await expect(
        runHook(root, patch('2026-12-17T21:59:00Z.log')),
      ).rejects.toThrow('Add File target already exists');
      const machine = patch('gpu:~/report.log');
      expect(await runHook(root, machine)).toBe(machine);
      expect(await readFile(path.join(root, 'README.md'), 'utf-8')).toBe(
        'original\n',
      );
    },
  );

  test('does not expose the tool.execute.after hook', () => {
    const hook = createHook() as Record<string, unknown>;

    expect(hook['tool.execute.after']).toBeUndefined();
  });

  test('does not alter an exact patch', async () => {
    const root = await createFixture({ 'sample.txt': 'alpha\nbeta\n' });
    const patchText = patch(
      '*** Update File: sample.txt',
      '@@',
      '-alpha',
      '+omega',
      ' beta',
    );
    expect(await runHook(root, patchText)).toBe(patchText);
  });
});

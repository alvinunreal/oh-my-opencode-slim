import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findOpenCode, selectWindowsExecutable } from './system';

test('finds and identifies OpenCode in ~/.opencode/bin', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opencode-system-test-'));
  try {
    const bin = join(dir, '.opencode', 'bin');
    const opencode = join(bin, 'opencode');
    mkdirSync(bin, { recursive: true });
    writeFileSync(opencode, '#!/bin/sh\necho opencode v2.2.4\n', {
      mode: 0o755,
    });
    expect(
      findOpenCode({ ...process.env, HOME: dir, PATH: '/usr/bin:/bin' }),
    ).toEqual({
      path: opencode,
      version: 'opencode v2.2.4',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('uses the opencode command when a legacy shim also exists on PATH', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opencode-system-test-'));
  try {
    const opencode = join(dir, 'opencode');
    writeFileSync(opencode, '#!/bin/sh\necho opencode v2.6.0\n', {
      mode: 0o755,
    });
    writeFileSync(join(dir, 'opencode2'), '#!/bin/sh\necho opencode v2.5.9\n', {
      mode: 0o755,
    });
    expect(
      findOpenCode({ ...process.env, HOME: dir, PATH: `${dir}:/usr/bin:/bin` }),
    ).toEqual({
      path: opencode,
      version: 'opencode v2.6.0',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prefers an unknown preview on PATH over another supported host', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opencode-system-test-'));
  try {
    const bin = join(dir, 'bin');
    const fallback = join(dir, '.opencode', 'bin');
    mkdirSync(bin, { recursive: true });
    mkdirSync(fallback, { recursive: true });
    writeFileSync(join(bin, 'opencode'), '#!/bin/sh\necho opencode vlocal\n', {
      mode: 0o755,
    });
    writeFileSync(
      join(fallback, 'opencode'),
      '#!/bin/sh\necho opencode v2.6.0\n',
      { mode: 0o755 },
    );
    expect(
      findOpenCode({ ...process.env, HOME: dir, PATH: `${bin}:/usr/bin:/bin` })
        ?.path,
    ).toBe(join(bin, 'opencode'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('never picks the npm files that cmd.exe cannot run', () => {
  const shim = 'C:\\Users\\First Last\\AppData\\Roaming\\npm\\opencode';
  expect(selectWindowsExecutable([shim, `${shim}.ps1`])).toBeNull();
  expect(selectWindowsExecutable([shim, `${shim}.ps1`, `${shim}.cmd`])).toBe(
    `${shim}.cmd`,
  );
});

test.skipIf(process.platform !== 'win32')(
  'finds an npm shim under a user folder whose name contains a space',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'opencode system test-'));
    try {
      const appData = join(dir, 'AppData', 'Roaming');
      const npm = join(appData, 'npm');
      const opencode = join(npm, 'opencode.cmd');
      mkdirSync(npm, { recursive: true });
      writeFileSync(opencode, '@echo opencode v2.6.0\r\n');
      // Not spread from process.env, where PATH can be spelled `Path`.
      const { SystemRoot } = process.env;
      const environment = { SystemRoot, HOME: dir, LOCALAPPDATA: dir };
      const system32 = `${SystemRoot}\\System32`;
      const found = { path: opencode, version: 'opencode v2.6.0' };

      // On PATH.
      expect(
        findOpenCode({
          ...environment,
          APPDATA: dir,
          PATH: `${npm};${system32}`,
        }),
      ).toEqual(found);
      // Not on PATH, only in npm's default folder.
      expect(
        findOpenCode({ ...environment, APPDATA: appData, PATH: system32 }),
      ).toEqual(found);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== 'win32')(
  'finds a shim on PATH when `where` garbles its path',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'opencode-system-test-'));
    try {
      const bin = join(dir, '李 明');
      mkdirSync(bin);
      writeFileSync(join(bin, 'opencode.cmd'), '@echo opencode v2.6.0\r\n');
      // The answer of the real one in code page 437 when Node starts it.
      writeFileSync(
        join(bin, 'where.cmd'),
        `@echo ${dir}\\? ?\\opencode.cmd\r\n`,
      );
      const { SystemRoot } = process.env;
      expect(
        findOpenCode({
          SystemRoot,
          HOME: dir,
          APPDATA: dir,
          LOCALAPPDATA: dir,
          PATH: `${bin};${SystemRoot}\\System32`,
        }),
      ).toEqual({ path: 'opencode', version: 'opencode v2.6.0' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

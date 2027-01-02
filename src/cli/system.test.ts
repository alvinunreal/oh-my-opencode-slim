import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findOpenCode } from './system';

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

test('retries a slow-starting OpenCode instead of reporting it missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opencode-system-test-'));
  try {
    const bin = join(dir, '.opencode', 'bin');
    const opencode = join(bin, 'opencode');
    mkdirSync(bin, { recursive: true });
    // Real delay is the subject here: the binary must outlast the first
    // probe timeout yet answer within the slow-retry budget.
    writeFileSync(opencode, '#!/bin/sh\nsleep 0.3\necho opencode v2.6.7\n', {
      mode: 0o755,
    });
    expect(
      findOpenCode(
        { ...process.env, HOME: dir, PATH: '/usr/bin:/bin' },
        { versionTimeoutMs: 50, slowRetryTimeoutMs: 5000 },
      ),
    ).toEqual({
      path: opencode,
      version: 'opencode v2.6.7',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('keeps candidate priority when a slow unsupported host is retried', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opencode-system-test-'));
  try {
    const bin = join(dir, 'bin');
    const fallback = join(dir, '.local', 'bin');
    mkdirSync(bin, { recursive: true });
    mkdirSync(fallback, { recursive: true });
    // Real delay is the subject here: the higher-priority candidate must
    // time out on the fast probe, then answer unsupported on retry, while
    // the lower-priority candidate answers unsupported immediately.
    writeFileSync(
      join(bin, 'opencode'),
      '#!/bin/sh\nsleep 0.3\necho opencode v2.5.9\n',
      { mode: 0o755 },
    );
    writeFileSync(
      join(fallback, 'opencode'),
      '#!/bin/sh\necho opencode v2.5.8\n',
      { mode: 0o755 },
    );
    expect(
      findOpenCode(
        { ...process.env, HOME: dir, PATH: `${bin}:/usr/bin:/bin` },
        { versionTimeoutMs: 50, slowRetryTimeoutMs: 5000 },
      ),
    ).toEqual({
      path: join(bin, 'opencode'),
      version: 'opencode v2.5.9',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prefers a supported host over a slow unsupported higher priority', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opencode-system-test-'));
  try {
    const bin = join(dir, 'bin');
    const fallback = join(dir, '.local', 'bin');
    mkdirSync(bin, { recursive: true });
    mkdirSync(fallback, { recursive: true });
    writeFileSync(
      join(bin, 'opencode'),
      '#!/bin/sh\nsleep 0.3\necho opencode v2.5.9\n',
      { mode: 0o755 },
    );
    writeFileSync(
      join(fallback, 'opencode'),
      '#!/bin/sh\necho opencode v2.6.0\n',
      { mode: 0o755 },
    );
    expect(
      findOpenCode(
        { ...process.env, HOME: dir, PATH: `${bin}:/usr/bin:/bin` },
        { versionTimeoutMs: 50, slowRetryTimeoutMs: 5000 },
      ),
    ).toEqual({
      path: join(fallback, 'opencode'),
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

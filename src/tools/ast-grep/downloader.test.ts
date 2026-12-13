import { afterEach, describe, expect, test } from 'bun:test';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { getCacheDir } from './downloader';

describe('getCacheDir XDG_CACHE_HOME handling', () => {
  const original = process.env.XDG_CACHE_HOME;

  afterEach(() => {
    if (original === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = original;
  });

  test.skipIf(process.platform === 'win32')(
    'preserves trailing spaces in an absolute XDG_CACHE_HOME',
    () => {
      process.env.XDG_CACHE_HOME = '  /tmp/xdg-cache  ';
      expect(getCacheDir()).toBe(
        resolve('/tmp/xdg-cache  ', 'oh-my-opencode-slim', 'bin'),
      );
    },
  );

  test.skipIf(process.platform === 'win32')(
    'falls back to ~/.cache when XDG_CACHE_HOME is relative',
    () => {
      process.env.XDG_CACHE_HOME = 'relative/xdg-cache';
      expect(getCacheDir()).toBe(
        join(homedir(), '.cache', 'oh-my-opencode-slim', 'bin'),
      );
    },
  );

  test.skipIf(process.platform === 'win32')(
    'falls back to ~/.cache when XDG_CACHE_HOME is only whitespace',
    () => {
      process.env.XDG_CACHE_HOME = '   ';
      expect(getCacheDir()).toBe(
        join(homedir(), '.cache', 'oh-my-opencode-slim', 'bin'),
      );
    },
  );
});

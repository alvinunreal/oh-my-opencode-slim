/// <reference types="bun-types" />

import { afterEach, describe, expect, test } from 'bun:test';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getMarketplacePaths } from './paths';

const MARKETPLACE_SUFFIX = join(
  'opencode',
  'storage',
  'oh-my-opencode-slim',
  'marketplace',
);

describe('marketplace paths', () => {
  const originalDataHome = process.env.XDG_DATA_HOME;

  afterEach(() => {
    if (originalDataHome === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = originalDataHome;
  });

  test('preserves trailing spaces in an absolute XDG_DATA_HOME', () => {
    process.env.XDG_DATA_HOME = '/tmp/data home ';
    expect(getMarketplacePaths().rootDir).toBe(
      join('/tmp/data home ', MARKETPLACE_SUFFIX),
    );
  });

  test('strips leading padding but keeps trailing spaces', () => {
    process.env.XDG_DATA_HOME = '  /tmp/data home ';
    expect(getMarketplacePaths().rootDir).toBe(
      join('/tmp/data home ', MARKETPLACE_SUFFIX),
    );
  });

  test('falls back when XDG_DATA_HOME is relative', () => {
    process.env.XDG_DATA_HOME = 'relative/data';
    expect(getMarketplacePaths().rootDir).toBe(
      join(homedir(), '.local', 'share', MARKETPLACE_SUFFIX),
    );
  });

  test('falls back when XDG_DATA_HOME is only whitespace', () => {
    process.env.XDG_DATA_HOME = '   ';
    expect(getMarketplacePaths().rootDir).toBe(
      join(homedir(), '.local', 'share', MARKETPLACE_SUFFIX),
    );
  });
});

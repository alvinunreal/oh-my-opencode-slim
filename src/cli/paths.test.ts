/// <reference types="bun-types" />

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureConfigDir,
  getConfigJson,
  getConfigJsonc,
  getExistingConfigPath,
  getExistingLiteConfigPath,
  getLiteConfig,
} from '../config/paths';

describe('paths', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.OPENCODE_CONFIG_DIR;
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
  });

  test('config paths include json and jsonc', () => {
    process.env.XDG_CONFIG_HOME = '/tmp/xdg-config';
    expect([getConfigJson(), getConfigJsonc()]).toEqual([
      '/tmp/xdg-config/opencode/opencode.json',
      '/tmp/xdg-config/opencode/opencode.jsonc',
    ]);
  });

  test('config paths respect OPENCODE_CONFIG_DIR', () => {
    process.env.OPENCODE_CONFIG_DIR = '/custom/directory';
    process.env.XDG_CONFIG_HOME = '/tmp/xdg-config';
    expect([getConfigJson(), getConfigJsonc()]).toEqual([
      '/custom/directory/opencode.json',
      '/custom/directory/opencode.jsonc',
    ]);
  });

  test('getConfigJson() returns correct path', () => {
    process.env.XDG_CONFIG_HOME = '/tmp/xdg-config';
    expect(getConfigJson()).toBe('/tmp/xdg-config/opencode/opencode.json');
  });

  test('getConfigJsonc() returns correct path', () => {
    process.env.XDG_CONFIG_HOME = '/tmp/xdg-config';
    expect(getConfigJsonc()).toBe('/tmp/xdg-config/opencode/opencode.jsonc');
  });

  test('getLiteConfig() returns correct path', () => {
    process.env.XDG_CONFIG_HOME = '/tmp/xdg-config';
    expect(getLiteConfig()).toBe(
      '/tmp/xdg-config/opencode/oh-my-opencode-slim.json',
    );
  });

  test('OPENCODE_CONFIG_DIR is preserved verbatim like the XDG dirs', () => {
    // A trailing space can be part of the directory name; trimming it
    // would point config at a sibling directory.
    process.env.OPENCODE_CONFIG_DIR = '/custom/my config ';
    expect(getConfigJson()).toBe('/custom/my config /opencode.json');
    // Leading padding is stripped, whitespace-only counts as unset.
    process.env.OPENCODE_CONFIG_DIR = '  /custom/directory';
    expect(getConfigJson()).toBe('/custom/directory/opencode.json');
    process.env.OPENCODE_CONFIG_DIR = '   ';
    process.env.XDG_CONFIG_HOME = '/tmp/xdg-config';
    expect(getConfigJson()).toBe('/tmp/xdg-config/opencode/opencode.json');
  });

  test('getLiteConfig() respects OPENCODE_CONFIG_DIR', () => {
    process.env.OPENCODE_CONFIG_DIR = '/custom/directory';
    expect(getLiteConfig()).toBe('/custom/directory/oh-my-opencode-slim.json');
  });

  test('selects the last OpenCode file defining plugin and prefers JSONC otherwise', () => {
    const dir = mkdtempSync(join(tmpdir(), 'opencode-paths-'));
    process.env.OPENCODE_CONFIG_DIR = dir;
    for (const name of ['opencode', 'oh-my-opencode-slim']) {
      writeFileSync(join(dir, `${name}.json`), '{}');
      writeFileSync(join(dir, `${name}.jsonc`), '{}');
    }
    writeFileSync(join(dir, 'opencode.json'), '{"plugin":["user-a"]}');
    expect(getExistingConfigPath()).toBe(join(dir, 'opencode.json'));
    writeFileSync(join(dir, 'opencode.jsonc'), '{"plugin":["user-b"]}');
    expect(getExistingConfigPath()).toBe(join(dir, 'opencode.jsonc'));
    writeFileSync(join(dir, 'opencode.json'), '{}');
    writeFileSync(join(dir, 'opencode.jsonc'), '{}');
    expect(getExistingConfigPath()).toBe(join(dir, 'opencode.jsonc'));
    expect(getExistingLiteConfigPath()).toBe(
      join(dir, 'oh-my-opencode-slim.jsonc'),
    );
    rmSync(dir, { recursive: true, force: true });
  });

  describe('getExistingConfigPath()', () => {
    let tmpDir: string;

    afterEach(() => {
      if (tmpDir && existsSync(tmpDir)) {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    test('returns .json if it exists', () => {
      tmpDir = mkdtempSync(join(tmpdir(), 'opencode-test-'));
      process.env.XDG_CONFIG_HOME = tmpDir;

      const configDir = join(tmpDir, 'opencode');
      ensureConfigDir();

      const jsonPath = join(configDir, 'opencode.json');
      writeFileSync(jsonPath, '{}');

      expect(getExistingConfigPath()).toBe(jsonPath);
    });

    test("returns .jsonc if .json doesn't exist but .jsonc does", () => {
      tmpDir = mkdtempSync(join(tmpdir(), 'opencode-test-'));
      process.env.XDG_CONFIG_HOME = tmpDir;

      const configDir = join(tmpDir, 'opencode');
      ensureConfigDir();

      const jsoncPath = join(configDir, 'opencode.jsonc');
      writeFileSync(jsoncPath, '{}');

      expect(getExistingConfigPath()).toBe(jsoncPath);
    });

    test('returns default .json if neither exists', () => {
      tmpDir = mkdtempSync(join(tmpdir(), 'opencode-test-'));
      process.env.XDG_CONFIG_HOME = tmpDir;

      const jsonPath = join(tmpDir, 'opencode', 'opencode.json');
      expect(getExistingConfigPath()).toBe(jsonPath);
    });
  });

  test("ensureConfigDir() creates directory if it doesn't exist", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'opencode-test-'));
    process.env.XDG_CONFIG_HOME = tmpDir;
    const configDir = join(tmpDir, 'opencode');

    expect(existsSync(configDir)).toBe(false);
    ensureConfigDir();
    expect(existsSync(configDir)).toBe(true);

    rmSync(tmpDir, { recursive: true, force: true });
  });
});

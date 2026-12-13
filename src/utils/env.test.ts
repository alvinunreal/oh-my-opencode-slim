import { describe, expect, test } from 'bun:test';
import {
  isPluginDisabledByEnv,
  isTruthyEnvValue,
  PLUGIN_DISABLE_ENV,
  resolveXdgDir,
} from './env';

describe('isTruthyEnvValue', () => {
  test.each(['1', 'true', 'TRUE', ' yes ', 'on'])('%p is truthy', (value) => {
    expect(isTruthyEnvValue(value)).toBe(true);
  });

  test.each([undefined, '', '0', 'false', 'no', 'off', 'anything'])(
    '%p is not truthy',
    (value) => {
      expect(isTruthyEnvValue(value)).toBe(false);
    },
  );
});

describe('isPluginDisabledByEnv', () => {
  test('reads OH_MY_OPENCODE_SLIM_DISABLE', () => {
    expect(isPluginDisabledByEnv({ [PLUGIN_DISABLE_ENV]: '1' })).toBe(true);
    expect(isPluginDisabledByEnv({ [PLUGIN_DISABLE_ENV]: '0' })).toBe(false);
  });
});

describe('resolveXdgDir', () => {
  const fallback = '/home/me/.config';

  test('preserves an absolute path verbatim, trailing spaces included', () => {
    expect(resolveXdgDir('/tmp/xdg  ', fallback)).toBe('/tmp/xdg  ');
  });

  test('strips leading padding before the absolute path', () => {
    expect(resolveXdgDir('  /tmp/xdg  ', fallback)).toBe('/tmp/xdg  ');
  });

  test('allowRelative keeps a relative path, padding stripped', () => {
    expect(
      resolveXdgDir('  relative/xdg', fallback, { allowRelative: true }),
    ).toBe('relative/xdg');
    expect(resolveXdgDir('   ', fallback, { allowRelative: true })).toBe(
      fallback,
    );
  });

  test.each([undefined, '', '   ', 'relative/xdg', '  relative/xdg'])(
    'falls back for %p',
    (value) => {
      expect(resolveXdgDir(value, fallback)).toBe(fallback);
    },
  );
});

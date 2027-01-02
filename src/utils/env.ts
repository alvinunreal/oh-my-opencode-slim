import { isAbsolute } from 'node:path';

const TRUTHY_ENV_VALUES = new Set(['1', 'true', 'yes', 'on']);

export const PLUGIN_DISABLE_ENV = 'OH_MY_OPENCODE_SLIM_DISABLE';

export function isTruthyEnvValue(value: string | undefined): boolean {
  return TRUTHY_ENV_VALUES.has(value?.trim().toLowerCase() ?? '');
}

export function isPluginDisabledByEnv(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return isTruthyEnvValue(env[PLUGIN_DISABLE_ENV]);
}

/**
 * Resolve an XDG base-directory env value (XDG_CONFIG_HOME and friends).
 *
 * Per the XDG spec the value must be an absolute path; a relative or
 * whitespace-only value is ignored in favour of `fallback`, unless the
 * caller deliberately resolves relative values itself
 * (`allowRelative`, e.g. the ast-grep cache dir). Leading
 * padding is stripped, but the rest of an absolute path is preserved
 * verbatim — trailing spaces can be part of a legitimate directory
 * name, so they are never trimmed away.
 *
 * `fallback` may be a thunk so callers can defer computing it (e.g.
 * `homedir()`) until the env value is actually unusable; a valid
 * absolute value never evaluates the fallback.
 */
export function resolveXdgDir(
  value: string | undefined,
  fallback: string | (() => string),
  options?: { allowRelative?: boolean },
): string {
  const resolveFallback = (): string =>
    typeof fallback === 'function' ? fallback() : fallback;
  if (!value) return resolveFallback();
  const unpadded = value.replace(/^\s+/, '');
  if (!unpadded) return resolveFallback();
  return isAbsolute(unpadded) || options?.allowRelative
    ? unpadded
    : resolveFallback();
}

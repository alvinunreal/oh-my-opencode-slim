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
 */
export function resolveXdgDir(
  value: string | undefined,
  fallback: string,
  options?: { allowRelative?: boolean },
): string {
  if (!value) return fallback;
  const unpadded = value.replace(/^\s+/, '');
  if (!unpadded) return fallback;
  return isAbsolute(unpadded) || options?.allowRelative ? unpadded : fallback;
}

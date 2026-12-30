import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { resolveXdgDir } from '../utils/env';

export interface MarketplacePaths {
  rootDir: string;
  packagesDir: string;
  lockfilePath: string;
  lockDir: string;
  stagingDir: string;
}

const MARKETPLACE_SUFFIX = [
  'opencode',
  'storage',
  'oh-my-opencode-slim',
  'marketplace',
] as const;

export function getMarketplacePaths(rootDir?: string): MarketplacePaths {
  // Same XDG resolution as every other consumer (config paths, dashboard):
  // leading padding stripped, absolute paths preserved verbatim so a
  // trailing-space directory name is not silently redirected.
  const dataHome = resolveXdgDir(
    process.env.XDG_DATA_HOME,
    join(homedir(), '.local', 'share'),
  );
  const root = rootDir ?? join(dataHome, ...MARKETPLACE_SUFFIX);
  return {
    rootDir: root,
    packagesDir: join(root, 'packages'),
    lockfilePath: join(root, 'lock.json'),
    lockDir: join(root, 'marketplace.lock'),
    stagingDir: join(root, '.staging'),
  };
}

/**
 * Root dir the pre-verbatim resolution would have used for the current
 * environment, when it differs from the current root. Earlier versions
 * trimmed `XDG_DATA_HOME`, so an absolute value whose directory name ends
 * in whitespace stored the marketplace under the trimmed tree; installs
 * there must be detected on upgrade instead of silently reading as empty.
 * Returns undefined when both resolutions agree (the ordinary case).
 */
export function getLegacyMarketplaceRootDir(): string | undefined {
  const trimmed = process.env.XDG_DATA_HOME?.trim();
  if (!trimmed || !isAbsolute(trimmed)) return undefined;
  const legacyRoot = join(trimmed, ...MARKETPLACE_SUFFIX);
  return legacyRoot === getMarketplacePaths().rootDir ? undefined : legacyRoot;
}

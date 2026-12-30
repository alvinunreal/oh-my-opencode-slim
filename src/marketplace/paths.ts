import { homedir } from 'node:os';
import { join } from 'node:path';
import { resolveXdgDir } from '../utils/env';

export interface MarketplacePaths {
  rootDir: string;
  packagesDir: string;
  lockfilePath: string;
  lockDir: string;
  stagingDir: string;
}

export function getMarketplacePaths(rootDir?: string): MarketplacePaths {
  // Same XDG resolution as every other consumer (config paths, dashboard):
  // leading padding stripped, absolute paths preserved verbatim so a
  // trailing-space directory name is not silently redirected.
  const dataHome = resolveXdgDir(
    process.env.XDG_DATA_HOME,
    join(homedir(), '.local', 'share'),
  );
  const root =
    rootDir ??
    join(dataHome, 'opencode', 'storage', 'oh-my-opencode-slim', 'marketplace');
  return {
    rootDir: root,
    packagesDir: join(root, 'packages'),
    lockfilePath: join(root, 'lock.json'),
    lockDir: join(root, 'marketplace.lock'),
    stagingDir: join(root, '.staging'),
  };
}

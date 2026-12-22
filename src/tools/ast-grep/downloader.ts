import { chmodSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { extractZip } from '../../utils';
import { crossWrite } from '../../utils/compat';
import { resolveXdgDir } from '../../utils/env';

const REPO = 'ast-grep/ast-grep';

// IMPORTANT: Update this when bumping @ast-grep/cli in package.json
// This is only used as fallback when @ast-grep/cli package.json cannot be read
const DEFAULT_VERSION = '0.40.0';

function getAstGrepVersion(): string {
  try {
    const require = createRequire(import.meta.url);
    const pkg = require('@ast-grep/cli/package.json');
    return pkg.version;
  } catch {
    return DEFAULT_VERSION;
  }
}

interface PlatformInfo {
  arch: string;
  os: string;
}

const PLATFORM_MAP: Record<string, PlatformInfo> = {
  'darwin-arm64': { arch: 'aarch64', os: 'apple-darwin' },
  'darwin-x64': { arch: 'x86_64', os: 'apple-darwin' },
  'linux-arm64': { arch: 'aarch64', os: 'unknown-linux-gnu' },
  'linux-x64': { arch: 'x86_64', os: 'unknown-linux-gnu' },
  'win32-x64': { arch: 'x86_64', os: 'pc-windows-msvc' },
  'win32-arm64': { arch: 'aarch64', os: 'pc-windows-msvc' },
  'win32-ia32': { arch: 'i686', os: 'pc-windows-msvc' },
};

export function getCacheDir(): string {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || process.env.APPDATA;
    const base = localAppData || join(homedir(), 'AppData', 'Local');
    return resolve(base, 'oh-my-opencode-slim', 'bin');
  }

  // A relative XDG_CACHE_HOME is resolved against the server cwd by
  // resolve() below (deliberate, see cli-relative-cache.test.ts); only
  // whitespace-only values fall back.
  const base = resolveXdgDir(
    process.env.XDG_CACHE_HOME,
    join(homedir(), '.cache'),
    { allowRelative: true },
  );
  return resolve(base, 'oh-my-opencode-slim', 'bin');
}

export function getBinaryName(): string {
  return process.platform === 'win32' ? 'sg.exe' : 'sg';
}

export function getCachedBinaryPath(): string | null {
  const binaryPath = join(getCacheDir(), getBinaryName());
  return existsSync(binaryPath) ? binaryPath : null;
}

async function downloadAstGrep(
  version: string = DEFAULT_VERSION,
): Promise<string | null> {
  const platformKey = `${process.platform}-${process.arch}`;
  const platformInfo = PLATFORM_MAP[platformKey];

  if (!platformInfo) {
    console.error(
      `[oh-my-opencode-slim] Unsupported platform for ast-grep: ${platformKey}`,
    );
    return null;
  }

  const cacheDir = getCacheDir();
  const binaryName = getBinaryName();
  const binaryPath = join(cacheDir, binaryName);

  if (existsSync(binaryPath)) {
    return binaryPath;
  }

  const { arch, os } = platformInfo;
  const assetName = `app-${arch}-${os}.zip`;
  const downloadUrl = `https://github.com/${REPO}/releases/download/${version}/${assetName}`;

  console.log(`[oh-my-opencode-slim] Downloading ast-grep binary...`);

  try {
    if (!existsSync(cacheDir)) {
      mkdirSync(cacheDir, { recursive: true });
    }

    const response = await fetch(downloadUrl, { redirect: 'follow' });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const archivePath = join(cacheDir, assetName);
    const arrayBuffer = await response.arrayBuffer();
    await crossWrite(archivePath, arrayBuffer);

    await extractZip(archivePath, cacheDir);

    if (existsSync(archivePath)) {
      unlinkSync(archivePath);
    }

    if (process.platform !== 'win32' && existsSync(binaryPath)) {
      chmodSync(binaryPath, 0o755);
    }

    console.log(`[oh-my-opencode-slim] ast-grep binary ready.`);

    return binaryPath;
  } catch (err) {
    console.error(
      `[oh-my-opencode-slim] Failed to download ast-grep: ${err instanceof Error ? err.message : err}`,
    );
    return null;
  }
}

export async function ensureAstGrepBinary(
  failedPath?: string,
): Promise<string | null> {
  const cachedPath = getCachedBinaryPath();
  if (cachedPath) {
    // Execution is the validity check: size alone cannot detect missing loaders.
    // Evict only our own failed cache entry, never a package or system binary.
    if (failedPath && resolve(failedPath) === resolve(cachedPath)) {
      unlinkSync(cachedPath);
    } else {
      return cachedPath;
    }
  }

  const version = getAstGrepVersion();
  return downloadAstGrep(version);
}

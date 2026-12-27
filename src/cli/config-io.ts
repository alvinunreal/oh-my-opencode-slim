import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutateJsonFile, writeJsonAtomic } from '../config/json-file';
import { parseJsonConfigText } from '../config/jsonc';
import {
  ensureConfigDir,
  ensureOpenCodeConfigDir,
  getExistingConfigPath,
  getLiteConfig,
} from '../config/paths';
import {
  getPluginSpec,
  getPlugins,
  INSTALLER_MANAGED_PLUGIN_OPTION,
  type PluginEntry,
} from '../plugin-entry';
import { generateLiteConfig } from './providers';
import type { ConfigMergeResult, InstallConfig, OpenCodeConfig } from './types';

const PACKAGE_NAME = 'oh-my-opencode-slim';

/**
 * Read and parse a `package.json`, or null when it is missing, unreadable
 * or malformed. A leading UTF-8 BOM (RFC 8259 permits one; Windows
 * editors commonly save it) is stripped so `JSON.parse` does not choke,
 * matching the config readers and `findOwnedPackageJson`.
 */
function readPackageJson(
  packageJsonPath: string,
): { name?: unknown; version?: unknown } | null {
  try {
    return JSON.parse(
      readFileSync(packageJsonPath, 'utf-8').replace(/^\uFEFF/, ''),
    ) as { name?: unknown; version?: unknown };
  } catch {
    return null;
  }
}

function normalizePathForMatch(path: string): string {
  return path.replaceAll('\\', '/');
}

function findPackageRoot(startPath: string): string | null {
  let currentPath = dirname(startPath);

  while (true) {
    const packageJsonPath = join(currentPath, 'package.json');

    if (existsSync(packageJsonPath)) {
      // Ignore invalid package.json while walking upward.
      if (readPackageJson(packageJsonPath)?.name === PACKAGE_NAME) {
        return currentPath;
      }
    }

    const parentPath = dirname(currentPath);
    if (parentPath === currentPath) {
      return null;
    }
    currentPath = parentPath;
  }
}

function isLocalPackageRootEntry(entry: string): boolean {
  if (!entry || entry.startsWith('file://')) {
    return false;
  }

  const packageJsonPath = join(entry, 'package.json');
  if (!existsSync(packageJsonPath)) {
    return false;
  }

  return readPackageJson(packageJsonPath)?.name === PACKAGE_NAME;
}

function isPackagePathSegment(segment: string): boolean {
  return segment === PACKAGE_NAME || segment.startsWith(`${PACKAGE_NAME}@`);
}

// Entry points a file:// plugin entry for this package can legitimately
// name, relative to the package root: the root itself, the published
// main/server entries (package.json "main"/"exports"), and the dev
// source entries.
const PACKAGE_ENTRY_SUFFIXES = new Set([
  '',
  'dist/index.js',
  'dist/server/index.js',
  'src/index.ts',
  'src/plugin.ts',
  'index.js',
  'index.ts',
]);

function isFilePluginEntry(entry: string): boolean {
  let decodedPath: string;
  let isUnc = false;
  let checkManifest = true;
  try {
    const url = new URL(entry);
    // A hostname other than localhost is a Windows UNC server:
    // file://server/share/... (also written file:////server/share/...).
    // Such entries were recognised before file URLs went through
    // fileURLToPath, which only accepts them on Windows, so rebuild
    // the UNC path explicitly and identify it like a local entry.
    const pathSegments = url.pathname.split('/').filter(Boolean);
    const uncHost =
      url.hostname && url.hostname !== 'localhost'
        ? url.hostname
        : url.pathname.startsWith('//')
          ? pathSegments[0]
          : undefined;
    if (uncHost) {
      isUnc = true;
      const shareSegments = (
        url.hostname ? pathSegments : pathSegments.slice(1)
      ).map((segment) => decodeURIComponent(segment));
      const uncSegments = [uncHost, ...shareSegments];
      decodedPath =
        process.platform === 'win32'
          ? `\\\\${uncSegments.join(sep)}`
          : `//${uncSegments.join('/')}`;
      // Off Windows the UNC path is not a native path, so its
      // manifest cannot be consulted; the structural claim stands,
      // as it does for unavailable local paths. On Windows the
      // manifest check below still vetoes a different package.
      checkManifest = process.platform === 'win32';
    } else {
      decodedPath = fileURLToPath(url);
    }
  } catch {
    return false;
  }

  // Inspect only the package root and known entry points. Keep the native
  // drive/root intact when checking a Windows checkout's manifest.
  for (const suffix of PACKAGE_ENTRY_SUFFIXES) {
    const tail = suffix ? sep + suffix.split('/').join(sep) : '';
    if (!decodedPath.endsWith(tail)) continue;
    const root = decodedPath.slice(0, decodedPath.length - tail.length);
    if (!root) continue;
    // A UNC root needs server, share, and a package directory; the
    // server or share name alone never identifies this package.
    if (isUnc && root.split(sep).filter(Boolean).length < 3) continue;
    if (checkManifest) {
      // Stale installs may no longer have a readable manifest.
      const manifest = readPackageJson(join(root, 'package.json'));
      if (typeof manifest?.name === 'string')
        return manifest.name === PACKAGE_NAME;
    }
    if (isPackagePathSegment(basename(root))) return true;
  }
  return false;
}

function isPackageManagerInstall(path: string): boolean {
  const segments = normalizePathForMatch(path).split('/');
  return segments.some(
    (segment, index) =>
      segment === 'node_modules' &&
      segments[index + 1] !== undefined &&
      isPackagePathSegment(segments[index + 1]),
  );
}

function isPluginEntry(entry: string): boolean {
  return (
    entry === PACKAGE_NAME ||
    entry.startsWith(`${PACKAGE_NAME}@`) ||
    // A file entry is ours only when it positively identifies as this
    // package's root or entry point; a substring or ancestor-segment
    // match would also claim (and the installer would then delete)
    // unrelated entries such as
    // file:///home/me/oh-my-opencode-slim-extras/index.ts or
    // file:///home/me/oh-my-opencode-slim/other-plugin/index.js.
    (entry.startsWith('file://') && isFilePluginEntry(entry)) ||
    isLocalPackageRootEntry(entry)
  );
}

function isMatchingPluginEntry(entry: unknown): boolean {
  const spec = getPluginSpec(entry);
  return spec ? isPluginEntry(spec) : false;
}

function removePluginEntries(config: OpenCodeConfig): OpenCodeConfig {
  for (const key of ['plugin', 'plugins'] as const) {
    if (Array.isArray(config[key])) {
      config[key] = config[key].filter(
        (entry) => !isMatchingPluginEntry(entry),
      );
    }
  }
  return config;
}

function getCliEntryPath(): string | undefined {
  const entry = process.argv[1];
  if (!entry) return undefined;
  try {
    return realpathSync(entry);
  } catch {
    return entry;
  }
}

function getPluginEntry(): PluginEntry {
  const cliEntryPath = getCliEntryPath();

  if (!cliEntryPath) {
    return PACKAGE_NAME;
  }

  try {
    const packageRoot = findPackageRoot(cliEntryPath);

    if (!packageRoot) {
      return PACKAGE_NAME;
    }

    if (isPackageManagerInstall(packageRoot)) {
      const version = getVersionFromPackageRoot(packageRoot);
      const requestedTag = getRequestedPackageTag(packageRoot);
      if (!version || !requestedTag || requestedTag === 'latest') {
        return PACKAGE_NAME;
      }
      return {
        package: `${PACKAGE_NAME}@${version}`,
        options: { [INSTALLER_MANAGED_PLUGIN_OPTION]: true },
      };
    }

    return packageRoot;
  } catch {
    return PACKAGE_NAME;
  }
}

function getRequestedPackageTag(packageRoot: string): string | undefined {
  const normalizedPath = normalizePathForMatch(packageRoot);
  const marker = `/bunx-`;
  const markerIndex = normalizedPath.lastIndexOf(marker);
  if (markerIndex === -1) return undefined;

  const bunxSegment = normalizedPath
    .slice(markerIndex + marker.length)
    .split('/')[0];
  const packagePrefix = `${PACKAGE_NAME}@`;
  const packageIndex = bunxSegment.lastIndexOf(packagePrefix);
  if (packageIndex === -1) return undefined;

  const tag = bunxSegment.slice(packageIndex + packagePrefix.length);
  return tag || undefined;
}

/**
 * Reads the version from the package.json at the given package root.
 * Used as a fallback when the config entry is unpinned (e.g. bunx @beta install).
 */
function getVersionFromPackageRoot(packageRoot: string): string | undefined {
  const packageJsonPath = join(packageRoot, 'package.json');
  if (!existsSync(packageJsonPath)) return undefined;
  const version = readPackageJson(packageJsonPath)?.version;
  return typeof version === 'string' ? version : undefined;
}

export function parseConfigFile(path: string): {
  config: OpenCodeConfig | null;
  error?: string;
} {
  try {
    if (!existsSync(path)) return { config: null };
    const stat = statSync(path);
    if (stat.size === 0) return { config: null };
    // Strip a UTF-8 BOM (RFC 8259 permits one) so JSON.parse does not choke.
    const content = readFileSync(path, 'utf-8').replace(/^\uFEFF/, '');
    if (content.trim().length === 0) return { config: null };
    return { config: parseJsonConfigText(content) as OpenCodeConfig };
  } catch (err) {
    return { config: null, error: String(err) };
  }
}

export function parseConfig(path: string): {
  config: OpenCodeConfig | null;
  error?: string;
} {
  const result = parseConfigFile(path);
  if (result.config || result.error) return result;

  if (path.endsWith('.json')) {
    const jsoncPath = path.replace(/\.json$/, '.jsonc');
    return parseConfigFile(jsoncPath);
  }
  return { config: null };
}

export async function addPluginToOpenCodeConfig(): Promise<ConfigMergeResult> {
  const configPath = getExistingConfigPath();

  try {
    ensureOpenCodeConfigDir();
  } catch (err) {
    return {
      success: false,
      configPath,
      error: `Failed to create config directory: ${err}`,
    };
  }

  try {
    const pluginEntry = getPluginEntry();
    const otherPath = configPath.endsWith('.jsonc')
      ? configPath.slice(0, -1)
      : `${configPath}c`;
    const otherConfig = parseConfigFile(otherPath).config;
    mutateJsonFile(configPath, (current) => {
      const config = removePluginEntries(current as OpenCodeConfig);
      config.plugins = [...(config.plugins ?? []), pluginEntry];
      if (config.lsp === undefined && otherConfig?.lsp === undefined)
        config.lsp = true;
      return config;
    });
    if (
      otherConfig &&
      getPlugins(otherConfig).some(isMatchingPluginEntry) &&
      realpathSync(otherPath) !== realpathSync(configPath)
    ) {
      mutateJsonFile(otherPath, (current) =>
        removePluginEntries(current as OpenCodeConfig),
      );
    }
    return { success: true, configPath };
  } catch (err) {
    return {
      success: false,
      configPath,
      error: `Failed to update opencode config: ${err}`,
    };
  }
}

export function writeLiteConfig(
  installConfig: InstallConfig,
  targetPath?: string,
): ConfigMergeResult {
  const configPath = targetPath ?? getLiteConfig();

  try {
    ensureConfigDir();
    const config = generateLiteConfig(installConfig);
    writeJsonAtomic(configPath, config);

    return { success: true, configPath };
  } catch (err) {
    return {
      success: false,
      configPath,
      error: `Failed to write lite config: ${err}`,
    };
  }
}

// Antigravity, Google provider, and Chutes provider functions removed in simplification refactor.

export function isPluginConfigured(): boolean {
  const { config } = parseConfig(getExistingConfigPath());
  return !!config && getPlugins(config).some(isMatchingPluginEntry);
}

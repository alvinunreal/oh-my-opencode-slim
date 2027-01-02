import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { type CrossSpawnResult, crossSpawn } from '../../utils/compat';
import type { TimerHandle, TimerSeamOptions } from '../../utils/timer-seam';
import { applyRewrites } from './apply-rewrites';
import {
  DEFAULT_MAX_MATCHES,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_TIMEOUT_MS,
  findSgCliPathSync,
  getSgCliPath,
  setSgCliPath,
} from './constants';
import { ensureAstGrepBinary, getBinaryName, getCacheDir } from './downloader';
import type { CliLanguage, CliMatch, SgResult } from './types';

export interface RunOptions {
  pattern: string;
  lang: CliLanguage;
  /** Session directory: relative paths and the '.' default resolve here. */
  cwd: string;
  paths?: string[];
  globs?: string[];
  rewrite?: string;
  context?: number;
  updateAll?: boolean;
}

type SearchProcess = Pick<
  CrossSpawnResult,
  'stdout' | 'stderr' | 'exited' | 'kill'
>;
interface RunDependencies extends TimerSeamOptions {
  spawn?: (...args: Parameters<typeof crossSpawn>) => SearchProcess;
  ensureBinary?: typeof ensureAstGrepBinary;
  findBinary?: typeof findSgCliPathSync;
}

async function executeSg(
  cliPath: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv | undefined,
  dependencies: RunDependencies,
): Promise<[string, string, number]> {
  const spawn = dependencies.spawn ?? crossSpawn;
  const setTimer = dependencies.setTimeout ?? setTimeout;
  const clearTimer = dependencies.clearTimeout ?? clearTimeout;
  let timer: TimerHandle | undefined;
  let proc: SearchProcess | undefined;

  try {
    proc = spawn([cliPath, 'run', '--json=compact', ...args], {
      cwd,
      env,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimer(() => {
        reject(new Error(`Search timeout after ${DEFAULT_TIMEOUT_MS}ms`));
      }, DEFAULT_TIMEOUT_MS);
    });
    // Observe exit rejection immediately, even if a stream never settles.
    return await Promise.race([
      Promise.all([proc.stdout(), proc.stderr(), proc.exited]),
      timeoutPromise,
    ]);
  } catch (error) {
    proc?.kill();
    throw error;
  } finally {
    if (timer !== undefined) clearTimer(timer);
  }
}

// Share initialization and recovery so callers cannot overwrite one download.
let initPromise: Promise<string | null> | null = null;

function initializeAstGrep(
  dependencies: RunDependencies = {},
  failedPath?: string,
): Promise<string | null> {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const findBinary = dependencies.findBinary ?? findSgCliPathSync;
    const ensureBinary = dependencies.ensureBinary ?? ensureAstGrepBinary;
    // A stale path may have an installed replacement; try it offline.
    // Do not rediscover an existing binary that already failed to execute.
    const syncPath =
      !failedPath || !existsSync(failedPath) ? findBinary() : null;
    const recoveredPath =
      syncPath && existsSync(syncPath)
        ? syncPath
        : await ensureBinary(failedPath);
    if (recoveredPath) setSgCliPath(recoveredPath);
    return recoveredPath;
  })().finally(() => {
    initPromise = null;
  });

  return initPromise;
}

export async function getAstGrepPath(): Promise<string | null> {
  if (initPromise) return initPromise;

  const currentPath = getSgCliPath();
  if (currentPath !== 'sg' && existsSync(currentPath)) {
    return currentPath;
  }

  return initializeAstGrep();
}

/**
 * Pre-spawn path check: the CLI exits 0 for a missing directory, which then
 * looks like "no matches" instead of a bad path.
 */
function validatePaths(cwd: string, paths: string[]): string | undefined {
  if (!existsSync(cwd)) {
    return `Session directory does not exist: ${cwd}`;
  }
  // POSIX must resolve .. through the filesystem, not lexically across symlinks.
  const missing = paths
    .map((path) =>
      process.platform === 'win32'
        ? resolve(cwd, path)
        : isAbsolute(path)
          ? path
          : `${cwd}/${path}`,
    )
    .filter((path) => !existsSync(path));
  return missing.length > 0
    ? `Path does not exist: ${missing.join(', ')}`
    : undefined;
}

function recoverTruncatedMatchArray(raw: string): CliMatch[] | null {
  const start = raw.search(/\S/);
  if (start === -1 || raw[start] !== '[') return null;

  // An empty report is far below the byte limit, so a cut array has a match.
  const firstElementOffset = raw.slice(start + 1).search(/\S/);
  if (
    firstElementOffset === -1 ||
    raw[start + 1 + firstElementOffset] !== '{'
  ) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  let lastElementEnd = -1;

  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{' || ch === '[') {
      depth += 1;
    } else if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 1 && ch === '}') {
        lastElementEnd = i;
      } else if (depth <= 0) {
        break;
      }
    }
  }

  if (lastElementEnd === -1) {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(
      `${raw.slice(start, lastElementEnd + 1)}]`,
    );
    return Array.isArray(parsed) ? (parsed as CliMatch[]) : null;
  } catch {
    return null;
  }
}

export async function runSg(
  options: RunOptions,
  dependencies: RunDependencies = {},
): Promise<SgResult> {
  const args = ['-p', options.pattern, '--lang', options.lang];

  if (options.rewrite !== undefined) {
    args.push('-r', options.rewrite);
  }

  if (options.context && options.context > 0) {
    args.push('-C', String(options.context));
  }

  if (options.globs) {
    for (const glob of options.globs) {
      args.push('--globs', glob);
    }
  }

  const paths =
    options.paths && options.paths.length > 0 ? options.paths : ['.'];
  const pathError = validatePaths(options.cwd, paths);
  if (pathError) {
    return { matches: [], totalMatches: 0, truncated: false, error: pathError };
  }
  args.push(...paths);

  let cliPath = getSgCliPath();
  const path = process.env.PATH;
  const entries = path?.split(':');
  const serverPrefix = `${process.cwd().replace(/\/$/, '')}/`;
  // Keep symlink/.. traversal intact; path.resolve would change PATH lookup.
  const env =
    process.platform !== 'win32' && entries?.some((entry) => !isAbsolute(entry))
      ? {
          ...process.env,
          PATH: entries
            .map((entry) =>
              isAbsolute(entry) ? entry : `${serverPrefix}${entry}`,
            )
            .join(':'),
        }
      : undefined;

  const timeout = DEFAULT_TIMEOUT_MS;
  let stdout = '';
  let stderr = '';
  let exitCode = 1;

  // One execution plus at most one recovery, including genuinely missing files.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      [stdout, stderr, exitCode] = await executeSg(
        cliPath,
        args,
        options.cwd,
        env,
        dependencies,
      );
      break;
    } catch (e) {
      const error = e as NodeJS.ErrnoException;
      if (error.message?.includes('timeout')) {
        return {
          matches: [],
          totalMatches: 0,
          truncated: true,
          truncatedReason: 'timeout',
          error: error.message,
        };
      }

      if (
        ['ENOENT', 'EACCES', 'ENOEXEC'].includes(error.code ?? '') ||
        error.message?.includes('ENOENT') ||
        error.message?.includes('not found')
      ) {
        // ENOENT can mean an existing binary has an unavailable ELF loader.
        const present = existsSync(cliPath);
        let recoveryError = '';
        if (attempt === 0) {
          try {
            const recoveredPath = await initializeAstGrep(
              dependencies,
              cliPath,
            );
            if (recoveredPath) {
              cliPath = recoveredPath;
              continue;
            }
          } catch (err) {
            recoveryError = ` ${(err as Error).message}`;
          }
        }
        return {
          matches: [],
          totalMatches: 0,
          truncated: false,
          error:
            (present
              ? `ast-grep CLI binary exists but cannot execute: ${cliPath}.\n`
              : `ast-grep CLI binary not found: ${cliPath}.\n`) +
            `${error.message}${recoveryError}\n\n` +
            `Automatic recovery failed on ${process.platform}-${process.arch}. ` +
            `The binary may require an unavailable loader (e.g. glibc on Alpine/musl).\n` +
            `Install a compatible binary in the plugin cache below, then restart OpenCode. ` +
            `On Alpine/musl, build it locally with cargo install ast-grep --locked:\n` +
            `  ${join(getCacheDir(), getBinaryName())}\n` +
            `Other manual install options:\n` +
            `  bun add -D @ast-grep/cli\n` +
            `  brew install ast-grep`,
        };
      }

      return {
        matches: [],
        totalMatches: 0,
        truncated: false,
        error: `Failed to spawn ast-grep: ${error.message}`,
      };
    }
  }

  if (exitCode !== 0 && stdout.trim() === '') {
    if (stderr.includes('No files found')) {
      return { matches: [], totalMatches: 0, truncated: false };
    }
    if (stderr.trim()) {
      return {
        matches: [],
        totalMatches: 0,
        truncated: false,
        error: stderr.trim(),
      };
    }
    return { matches: [], totalMatches: 0, truncated: false };
  }

  if (!stdout.trim()) {
    return { matches: [], totalMatches: 0, truncated: false };
  }

  // JSON mode reports rewrites but never writes them, even with --update-all.
  // Check the raw report before truncating it: a single match can exceed the
  // entire report budget and leave no parseable matches below.
  let rewritesApplied = false;
  if (
    options.rewrite !== undefined &&
    options.updateAll &&
    stdout.trimStart().startsWith('[{')
  ) {
    const applyError = await applyRewrites(
      cliPath,
      args,
      timeout,
      options.cwd,
      {
        env,
      },
    );
    if (applyError) {
      return {
        matches: [],
        totalMatches: 0,
        truncated: false,
        error: applyError,
      };
    }
    rewritesApplied = true;
  }

  const outputTruncated = stdout.length >= DEFAULT_MAX_OUTPUT_BYTES;
  const outputToProcess = outputTruncated
    ? stdout.substring(0, DEFAULT_MAX_OUTPUT_BYTES)
    : stdout;

  let matches: CliMatch[] = [];
  try {
    matches = JSON.parse(outputToProcess) as CliMatch[];
  } catch {
    if (outputTruncated) {
      const recovered = recoverTruncatedMatchArray(outputToProcess);
      if (recovered === null) {
        return {
          matches: [],
          totalMatches: 0,
          truncated: true,
          truncatedReason: 'max_output_bytes',
          error: 'Output too large and could not be parsed',
          rewritesApplied,
        };
      }
      matches = recovered;
    } else {
      return { matches: [], totalMatches: 0, truncated: false };
    }
  }

  const totalMatches = matches.length;
  const matchesTruncated = totalMatches > DEFAULT_MAX_MATCHES;
  const finalMatches = matchesTruncated
    ? matches.slice(0, DEFAULT_MAX_MATCHES)
    : matches;

  return {
    matches: finalMatches,
    totalMatches,
    rewritesApplied,
    truncated: outputTruncated || matchesTruncated,
    truncatedReason: outputTruncated
      ? 'max_output_bytes'
      : matchesTruncated
        ? 'max_matches'
        : undefined,
  };
}

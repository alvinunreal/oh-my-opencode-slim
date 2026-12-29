import { spawnSync } from 'node:child_process';
import { classifyOpenCodeVersion } from '../config/opencode-version';

const VERSION_COMMAND_TIMEOUT_MS = 2000;
// A cold start through the Windows npm shim can take ~7s (#2079), well past
// the fast probe above. Candidates that time out are retried once with this
// budget instead of being reported as not installed; missing candidates
// fail instantly, so the retry only ever waits on binaries that exist.
const SLOW_VERSION_COMMAND_TIMEOUT_MS = 15000;

function resolvePathCommand(
  command: string,
  environment: NodeJS.ProcessEnv = process.env,
): string | null {
  try {
    const isWindows = process.platform === 'win32';
    const resolver = isWindows ? 'where' : 'which';
    const result = spawnSync(resolver, [command], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: environment,
      // On Windows, `where opencode` returns multiple shims (opencode, opencode.cmd,
      // opencode.ps1). Node's spawnSync cannot execute an extensionless npm shim,
      // and since Node's CVE-2024-27980 patch .cmd/.bat files also require a shell.
      shell: isWindows,
    });

    if (result.status !== 0) {
      return null;
    }

    const lines = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      return null;
    }

    // On Windows, prefer executable shims (.cmd, .exe, .ps1) over the
    // extensionless npm wrapper that Node cannot spawn directly.
    if (isWindows) {
      const executable = lines.find((line) =>
        /\.(cmd|exe|ps1|bat)$/i.test(line),
      );
      return executable ?? lines[0];
    }

    return lines[0];
  } catch {
    return null;
  }
}

function getOpenCodePaths(
  environment: NodeJS.ProcessEnv = process.env,
): string[] {
  const home = environment.HOME || environment.USERPROFILE || '';
  const isWindows = process.platform === 'win32';
  const appData = environment.APPDATA || `${home}\\AppData\\Roaming`;
  const localAppData = environment.LOCALAPPDATA || `${home}\\AppData\\Local`;

  const windowsPaths = isWindows
    ? [
        // npm global shims (created as .cmd on Windows)
        `${appData}\\npm\\opencode.cmd`,
        `${appData}\\npm\\opencode.ps1`,
        // pnpm global
        `${localAppData}\\pnpm\\opencode.cmd`,
        // Yarn global
        `${localAppData}\\Yarn\\bin\\opencode.cmd`,
        // opencode.ai/install .exe location
        `${localAppData}\\Programs\\opencode\\opencode.exe`,
        // Scoop
        `${home}\\scoop\\shims\\opencode.exe`,
        `${home}\\scoop\\apps\\opencode\\current\\bin\\opencode.exe`,
        // Chocolatey
        `C:\\ProgramData\\chocolatey\\bin\\opencode.exe`,
      ]
    : [];

  return [
    ...windowsPaths,
    // User local installations (Linux & macOS)
    `${home}/.local/bin/opencode`,
    `${home}/.opencode/bin/opencode`,
    `${home}/bin/opencode`,
    // System-wide installations
    '/usr/local/bin/opencode',
    '/opt/opencode/bin/opencode',
    '/usr/bin/opencode',
    '/bin/opencode',
    // macOS specific
    '/Applications/OpenCode.app/Contents/MacOS/opencode',
    `${home}/Applications/OpenCode.app/Contents/MacOS/opencode`,
    // Homebrew (macOS & Linux)
    '/opt/homebrew/bin/opencode',
    '/home/linuxbrew/.linuxbrew/bin/opencode',
    `${home}/homebrew/bin/opencode`,
    // macOS user Library
    `${home}/Library/Application Support/opencode/bin/opencode`,
    // Snap (Linux)
    '/snap/bin/opencode',
    '/var/snap/opencode/current/bin/opencode',
    // Flatpak (Linux)
    '/var/lib/flatpak/exports/bin/ai.opencode.OpenCode',
    `${home}/.local/share/flatpak/exports/bin/ai.opencode.OpenCode`,
    // Nix (Linux/macOS)
    `${home}/.nix-profile/bin/opencode`,
    '/run/current-system/sw/bin/opencode',
    // Cargo (Rust toolchain)
    `${home}/.cargo/bin/opencode`,
    // npm/npx global
    `${home}/.npm-global/bin/opencode`,
    // Yarn global
    `${home}/.yarn/bin/opencode`,
    // PNPM
    `${home}/.pnpm-global/bin/opencode`,
  ];
}

type OpenCodeHost = { path: string; version: string };

function probeOpenCode(
  path: string,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
): OpenCodeHost | 'timeout' | null {
  try {
    const result = spawnSync(path, ['--version'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: environment,
      shell: process.platform === 'win32' && !/\.exe$/i.test(path),
      timeout: timeoutMs,
    });
    if (result.status === 0) {
      return { path, version: result.stdout.trim() };
    }
    const error = result.error as NodeJS.ErrnoException | undefined;
    if (error?.code === 'ETIMEDOUT') return 'timeout';
  } catch {
    // Try the next location.
  }
  return null;
}

export function findOpenCode(
  environment: NodeJS.ProcessEnv = process.env,
  timeouts: { versionTimeoutMs?: number; slowRetryTimeoutMs?: number } = {},
): OpenCodeHost | null {
  const versionTimeoutMs =
    timeouts.versionTimeoutMs ?? VERSION_COMMAND_TIMEOUT_MS;
  const slowRetryTimeoutMs =
    timeouts.slowRetryTimeoutMs ?? SLOW_VERSION_COMMAND_TIMEOUT_MS;
  const paths = [
    resolvePathCommand('opencode', environment) ?? 'opencode',
    ...getOpenCodePaths(environment),
  ];
  // Unsupported hosts are only a last resort, but among themselves the
  // earliest candidate wins — even when it only answers on the slow retry
  // after a later candidate already replied. Track the candidate index so
  // a retried higher-priority unsupported host can displace a fallback
  // recorded from a lower-priority one. Any usable host still beats every
  // unsupported fallback.
  let unsupported: { host: OpenCodeHost; index: number } | undefined;
  const rememberUnsupported = (host: OpenCodeHost, index: number) => {
    if (!unsupported || index < unsupported.index) {
      unsupported = { host, index };
    }
  };
  const timedOut: { path: string; index: number }[] = [];
  // Retry slow candidates in priority order; the first usable host wins.
  const retryTimedOut = (): OpenCodeHost | undefined => {
    for (const candidate of timedOut) {
      const host = probeOpenCode(
        candidate.path,
        environment,
        slowRetryTimeoutMs,
      );
      if (host && host !== 'timeout') {
        if (classifyOpenCodeVersion(host.version) !== 'unsupported') {
          return host;
        }
        rememberUnsupported(host, candidate.index);
      }
    }
    return undefined;
  };
  let index = 0;
  for (const path of new Set(paths)) {
    const candidateIndex = index++;
    if (!path) continue;
    const host = probeOpenCode(path, environment, versionTimeoutMs);
    if (host === 'timeout') {
      timedOut.push({ path, index: candidateIndex });
    } else if (host) {
      if (classifyOpenCodeVersion(host.version) !== 'unsupported') {
        // An earlier candidate that merely started slowly outranks this
        // one, so give it its retry before settling.
        return retryTimedOut() ?? host;
      }
      rememberUnsupported(host, candidateIndex);
    }
  }
  return retryTimedOut() ?? unsupported?.host ?? null;
}

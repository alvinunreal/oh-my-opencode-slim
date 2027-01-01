import { spawnSync } from 'node:child_process';
import { classifyOpenCodeVersion } from '../config/opencode-version';

const VERSION_COMMAND_TIMEOUT_MS = 2000;

/**
 * Pick the line of `where` that can be started: not the extensionless npm
 * wrapper, which is a shell script, and not a .ps1, which cmd.exe opens in the
 * associated program instead of running it.
 */
export function selectWindowsExecutable(lines: string[]): string | null {
  return lines.find((line) => /\.(cmd|exe|bat)$/i.test(line)) ?? null;
}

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

    return isWindows ? selectWindowsExecutable(lines) : lines[0];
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

export function findOpenCode(
  environment: NodeJS.ProcessEnv = process.env,
): { path: string; version: string } | null {
  // With .PS1 in PATHEXT, `where` and cmd.exe would find opencode.ps1 as well.
  const env =
    process.platform === 'win32'
      ? { ...environment, PATHEXT: '.COM;.EXE;.BAT;.CMD' }
      : environment;
  const paths = [
    resolvePathCommand('opencode', env),
    // `where` answers in the console's code page, so a path such as
    // C:\Users\李 明\bin arrives garbled. cmd.exe still finds the bare name.
    'opencode',
    ...getOpenCodePaths(environment),
  ];
  let unsupported: { path: string; version: string } | undefined;
  for (const path of new Set(paths)) {
    if (!path) continue;
    const shell = process.platform === 'win32' && !/\.exe$/i.test(path);
    try {
      // cmd.exe cuts an unquoted command at its first space, as in
      // C:\Users\First Last\AppData\Roaming\npm\opencode.cmd.
      const result = spawnSync(shell ? `"${path}"` : path, ['--version'], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
        env,
        shell,
        timeout: VERSION_COMMAND_TIMEOUT_MS,
      });
      if (result.status === 0) {
        const version = result.stdout.trim();
        const host = { path, version };
        if (classifyOpenCodeVersion(version) !== 'unsupported') return host;
        unsupported ??= host;
      }
    } catch {
      // Try the next location.
    }
  }
  return unsupported ?? null;
}

import * as fs from 'node:fs';
import { appendFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { redactSecretsForLog } from './redact';

const LOG_PREFIX = 'oh-my-opencode-slim.';
const LOG_SUFFIX = '.log';
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * Process identity for the log file name. `opencode` loads this plugin once
 * per location inside a single server process, and the sink below is
 * process-global, so one file per process is the correct unit. The pid
 * suffix keeps two processes that start within the same second from
 * colliding on the file name.
 */
const PROCESS_LOG_STAMP = new Date()
  .toISOString()
  .replace(/[-:]/g, '')
  .slice(0, 15);

type LogSink =
  | { kind: 'uninitialized' }
  | { kind: 'file'; filePath: string }
  | { kind: 'stderr' };

const FALLBACK_WARNING =
  '[oh-my-opencode-slim] file logging unavailable, falling back to stderr';

let loggerGeneration = 0;
let currentSink: LogSink = { kind: 'uninitialized' };
let writeChain: Promise<void> = Promise.resolve();

function getLogDir(): string {
  // A set-but-blank OPENCODE_LOG_DIR (empty or whitespace-only, as
  // templated env files produce) is not a directory: empty made
  // mkdirSync throw into the stderr fallback, whitespace created a
  // literal spaces-named directory in the cwd. Blank falls back to
  // the default; a non-blank value (relative included) is kept
  // verbatim — the selected directory is also the log-cleanup scope,
  // so it must never be rewritten (no leading-space stripping).
  // The default is only evaluated when actually needed: resolving
  // the home directory eagerly could throw at startup even with a
  // valid override.
  const override = process.env.OPENCODE_LOG_DIR;
  if (override !== undefined && override.trim() !== '') {
    return override;
  }
  return path.join(os.homedir(), '.local/share/opencode/log');
}

function cleanupOldLogs(logDir: string): void {
  try {
    const entries = fs.readdirSync(logDir);
    const now = Date.now();
    for (const entry of entries) {
      if (entry.startsWith(LOG_PREFIX) && entry.endsWith(LOG_SUFFIX)) {
        const filePath = path.join(logDir, entry);
        try {
          const stat = fs.statSync(filePath);
          if (now - stat.mtimeMs > RETENTION_MS) {
            fs.unlinkSync(filePath);
          }
        } catch {
          // Skip individual file errors
        }
      }
    }
  } catch {
    // Directory may not exist yet - that's fine
  }

  // Apply the same 7-day retention to persisted background task files
  try {
    const bgTaskDir = path.join(logDir, 'bg-tasks');
    const taskFiles = fs.readdirSync(bgTaskDir);
    const now = Date.now();
    for (const entry of taskFiles) {
      if (!entry.endsWith('.json')) continue;
      const filePath = path.join(bgTaskDir, entry);
      try {
        const stat = fs.statSync(filePath);
        if (now - stat.mtimeMs > RETENTION_MS) {
          fs.unlinkSync(filePath);
        }
      } catch {
        // Skip individual file errors
      }
    }
  } catch {
    // bg-tasks dir may not exist yet - that's fine
  }
}

function safeStderr(message: string): void {
  try {
    console.error(message);
  } catch {
    // Logging must remain best-effort.
  }
}

function enterStderrFallback(expectedGeneration: number): void {
  if (expectedGeneration !== loggerGeneration) return;
  if (currentSink.kind === 'stderr') return;

  currentSink = { kind: 'stderr' };
  safeStderr(FALLBACK_WARNING);
}

function handleAppendFailure(failedGeneration: number, logEntry: string): void {
  enterStderrFallback(failedGeneration);
  safeStderr(logEntry.trimEnd());
}

export function initLogger(tag?: 'tui'): void {
  // The sink is a process-global singleton shared by every plugin instance in
  // this process. Re-initializing with the same log directory is a no-op:
  // later instances (one per location) reuse the file instead of re-pointing
  // the sink and re-scanning the directory on every load. A changed log
  // directory (test isolation, explicit reconfiguration) re-initializes. The
  // first init also owns the tag: server and client run in separate
  // processes, so a mixed tag in one directory is not reachable in practice.
  const dir = getLogDir();
  if (
    currentSink.kind === 'file' &&
    path.dirname(currentSink.filePath) === dir
  ) {
    // Reuse the file, but still run retention: a long-lived process reloads
    // instances without changing the directory, and old logs/background-task
    // files should not wait for a restart. The scan is cheap now that the file
    // count is O(processes), not O(loads).
    cleanupOldLogs(dir);
    return;
  }

  const attemptGeneration = ++loggerGeneration;

  try {
    fs.mkdirSync(dir, { recursive: true });

    const nextLogFile = path.join(
      dir,
      `${LOG_PREFIX}${tag ? `${tag}-` : ''}${PROCESS_LOG_STAMP}-${process.pid}${LOG_SUFFIX}`,
    );
    fs.closeSync(fs.openSync(nextLogFile, 'a'));

    if (attemptGeneration !== loggerGeneration) return;

    currentSink = {
      kind: 'file',
      filePath: nextLogFile,
    };
    cleanupOldLogs(dir);
  } catch {
    enterStderrFallback(attemptGeneration);
  }
}

/** @internal Reset logger state for testing */
export function resetLogger(): void {
  loggerGeneration += 1;
  currentSink = { kind: 'uninitialized' };
  writeChain = Promise.resolve();
}

/** @internal Wait for queued log writes in tests. */
export async function flushLoggerForTesting(): Promise<void> {
  await writeChain;
}

export function log(message: string, data?: unknown): void {
  try {
    const sink = currentSink;
    const entryGeneration = loggerGeneration;

    if (sink.kind === 'uninitialized') return;

    const timestamp = new Date().toISOString();
    let dataStr = '';
    if (data !== undefined) {
      try {
        dataStr = JSON.stringify(data);
      } catch {
        dataStr = '[unserializable]';
      }
    }

    // Redaction choke point: every sink below (file append, stderr, and
    // the append-failure stderr fallback) receives this one composed,
    // already-redacted entry, so no call site can bypass the masking.
    // Best-effort shape-based barrier against accidental credential
    // leaks — see src/utils/redact.ts for the documented limits.
    const logEntry = redactSecretsForLog(
      `[${timestamp}] ${message} ${dataStr}\n`,
    );

    if (sink.kind === 'stderr') {
      safeStderr(logEntry.trimEnd());
      return;
    }

    const filePath = sink.filePath;
    writeChain = writeChain
      .catch(() => undefined)
      .then(async () => {
        if (
          entryGeneration === loggerGeneration &&
          currentSink.kind === 'stderr'
        ) {
          safeStderr(logEntry.trimEnd());
          return;
        }

        try {
          await appendFile(filePath, logEntry);
        } catch {
          handleAppendFailure(entryGeneration, logEntry);
        }
      })
      .catch(() => undefined);
  } catch {
    // Logging must remain best-effort.
  }
}

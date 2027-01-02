import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { UnsupportedHostConfigError } from '../config/feature-gates';
import { loadRawPluginConfigFromPath } from '../config/loader';
import type { CompanionConfig } from '../config/schema';
import {
  cloneConfigValue,
  type PluginConfigSnapshot,
  readPluginConfigSnapshot,
} from '../config/snapshot';
import {
  clearProjectPresetOnDisk,
  getPresetSelectionState,
  type PresetSwitchResult,
  switchPresetOnDisk,
} from '../tools/preset-switch';
import { resolveXdgDir } from '../utils/env';
import { log } from '../utils/logger';
import {
  acquirePidFileLock,
  isProcessAlive,
  parsePidFile,
} from '../utils/pid-file-lock';
import {
  attachDesktopServiceProcess,
  isDirectoryAttached,
  liveTuiAttachments,
  type TuiAttachment,
} from './attachments';
import {
  companionSessionIdForDirectory,
  legacyStateFilePath,
  normalizeCompanionDirectory,
  registerCompanionCleanup,
  stateFilePath,
} from './runtime';

export { companionSessionIdForDirectory, stateFilePath };

// One process exit listener cleans rows for the currently active managers.
// Module-level state survives plugin re-inits because the module is not
// re-evaluated.
let activeExitListener: (() => void) | null = null;
const activeManagers = new Set<CompanionManager>();
const MAX_PRESET_REQUESTS = 64;
const MAX_KNOWN_COMPANION_PROJECTS = 64;
const PRESET_REFRESH_EVERY_TICKS = 4;
const POLL_INTERVAL_MS = 250;
const STATE_PUBLISH_RETRY_MS = 250;
const STATE_REMOVE_RETRY_MS = 25;
const STATE_REMOVE_RETRIES = 20;

interface CompanionPresetState {
  /** Backward-compatible effective view for older Companion binaries. */
  current?: string;
  available: string[];
  effective?: string;
  project?: string;
  global?: string;
  project_available?: string[];
  global_available?: string[];
  message?: string;
  last_request_id?: string;
  result_ok?: boolean;
  last_scope?: CompanionPresetScope;
}

type CompanionPresetScope = 'effective' | 'project' | 'global';

interface CompanionPresetRequest {
  request_id: string;
  session_id: string;
  target_cwd?: string;
  scope?: CompanionPresetScope;
  preset?: string;
  inherit?: boolean;
}

interface CompanionAgentDetail {
  session_id: string;
  agent: string;
  model?: string;
  variant?: string;
}

interface CompanionSession {
  session_id: string;
  cwd: string;
  active_agents: string[];
  active_agent_details?: CompanionAgentDetail[];
  status: string;
  attention_seq?: number;
  attention_request_id?: string;
  pid: number;
  config?: CompanionState['config'];
  preset?: CompanionPresetState;
}

interface CompanionKnownProject {
  cwd: string;
  last_seen: number;
  preset?: CompanionPresetState;
}

// An applied edit can outlive its manager while the shared state file is locked.
const pendingOfflinePresets = new Map<
  string,
  {
    target: CompanionKnownProject;
    request: CompanionPresetRequest;
    result: PresetSwitchResult;
    scope: CompanionPresetScope;
  }
>();

interface CompanionState {
  version: 1;
  sessions: CompanionSession[];
  known_projects?: CompanionKnownProject[];
  window_positions?: Record<string, { x: number; y: number }>;
  preset_requests?: CompanionPresetRequest[];
  config?: {
    enabled: boolean;
    position: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
    size: 'small' | 'medium' | 'large';
    gifPack: 'default';
    loopStyle: 'classic' | 'smooth';
    speed: number;
    debug: boolean;
  };
}

function pidFilePath(): string {
  const base = resolveXdgDir(process.env.XDG_DATA_HOME, () =>
    path.join(os.homedir(), '.local', 'share'),
  );
  return path.join(
    base,
    'opencode',
    'storage',
    'oh-my-opencode-slim',
    'companion.pid',
  );
}

interface SpawnAttemptAttachment {
  pid: number;
  startTime?: string;
}

interface SpawnAttemptRecord {
  attachments: SpawnAttemptAttachment[];
}

function spawnAttemptFilePath(): string {
  return path.join(path.dirname(pidFilePath()), 'companion-spawn.json');
}

function readSpawnAttemptRecord(): SpawnAttemptRecord | null {
  try {
    const record = JSON.parse(
      readFileSync(spawnAttemptFilePath(), 'utf8'),
    ) as Partial<SpawnAttemptRecord>;
    if (!Array.isArray(record.attachments)) return null;
    if (
      !record.attachments.every(
        (attachment) =>
          Number.isSafeInteger(attachment?.pid) &&
          attachment.pid > 0 &&
          (attachment.startTime === undefined ||
            typeof attachment.startTime === 'string'),
      )
    ) {
      return null;
    }
    return record as SpawnAttemptRecord;
  } catch {
    return null;
  }
}

function isSpawnRecorded(
  attachment: TuiAttachment,
  record: SpawnAttemptRecord,
) {
  return record.attachments.some(
    (previous) =>
      previous.pid === attachment.pid &&
      (attachment.startTime === null ||
        previous.startTime === undefined ||
        previous.startTime === attachment.startTime),
  );
}

function attachmentsWithPublishedRows(
  attachments: readonly TuiAttachment[],
  state: CompanionState,
): TuiAttachment[] {
  // Mirror pruneDeadSessions: a row from a dead generation (e.g. a killed
  // TUI) must not count as published until a state write prunes it.
  const liveRows = state.sessions.filter(
    (session) =>
      !Number.isInteger(session.pid) ||
      session.pid === process.pid ||
      isProcessAlive(session.pid),
  );
  return attachments.filter((attachment) =>
    liveRows.some((session) => isDirectoryAttached([attachment], session.cwd)),
  );
}

function writeSpawnAttemptRecord(
  attachments: readonly TuiAttachment[],
  isLockOwned: () => boolean,
): boolean {
  const file = spawnAttemptFilePath();
  try {
    if (!isLockOwned()) return false;
    writeFileSync(
      file,
      JSON.stringify({
        attachments: attachments.map(({ pid, startTime }) => ({
          pid,
          ...(startTime === null ? {} : { startTime }),
        })),
      } satisfies SpawnAttemptRecord),
    );
    return true;
  } catch (error) {
    log('[companion] spawn history write failed', String(error));
    return false;
  }
}

function clearSpawnAttemptRecordIfDetached(
  attachments: readonly TuiAttachment[] | null,
): void {
  const file = spawnAttemptFilePath();
  if (!attachments || attachments.length > 0 || !existsSync(file)) return;
  let release: ReturnType<typeof acquirePidFileLock>;
  try {
    release = acquirePidFileLock(pidFilePath());
  } catch {
    return;
  }
  if (!release) return;
  try {
    const current = liveTuiAttachments();
    if (release.isOwned() && current?.length === 0) {
      rmSync(file, { force: true });
    }
  } finally {
    release();
  }
}

function updateSpawnAttemptRecordIfAttached(
  attachments: readonly TuiAttachment[],
  record: SpawnAttemptRecord | null,
): void {
  const published = attachmentsWithPublishedRows(attachments, readState());
  if (
    record &&
    !published.some((attachment) => !isSpawnRecorded(attachment, record))
  ) {
    return;
  }
  let release: ReturnType<typeof acquirePidFileLock>;
  try {
    release = acquirePidFileLock(pidFilePath());
  } catch {
    return;
  }
  if (!release) return;
  try {
    const current = liveTuiAttachments();
    const currentPublished = current
      ? attachmentsWithPublishedRows(current, readState())
      : [];
    const currentRecord = readSpawnAttemptRecord();
    if (
      release.isOwned() &&
      currentPublished.length > 0 &&
      (!currentRecord ||
        currentPublished.some(
          (attachment) => !isSpawnRecorded(attachment, currentRecord),
        ))
    ) {
      writeSpawnAttemptRecord(currentPublished, release.isOwned);
    }
  } finally {
    release();
  }
}

function clearSpawnAttemptRecordOnDispose(): void {
  let release: ReturnType<typeof acquirePidFileLock>;
  try {
    release = acquirePidFileLock(pidFilePath());
  } catch {
    return;
  }
  if (!release) return;
  try {
    if (release.isOwned()) rmSync(spawnAttemptFilePath(), { force: true });
  } finally {
    release();
  }
}

function defaultBinaryPath(): string {
  const base = resolveXdgDir(process.env.XDG_DATA_HOME, () =>
    path.join(os.homedir(), '.local', 'share'),
  );
  const binaryName =
    os.platform() === 'win32'
      ? 'oh-my-opencode-slim-companion.exe'
      : 'oh-my-opencode-slim-companion';
  return path.join(
    base,
    'opencode',
    'storage',
    'oh-my-opencode-slim',
    'bin',
    binaryName,
  );
}

export function resolveCompanionBinaryPath(
  config?: CompanionConfig,
): string | null {
  const configured = config?.binaryPath?.trim();
  const bin = configured || defaultBinaryPath();
  return existsSync(bin) ? bin : null;
}

/**
 * Identity of the state file on disk. Two reads with the same identity are
 * byte-identical, so the parsed state can be reused.
 */
interface StateFileIdentity {
  dev: number;
  ino: number;
  mtimeMs: number;
  ctimeMs: number;
  size: number;
}

interface StateFileMemo {
  identity: StateFileIdentity;
  state: CompanionState;
}

/**
 * Per-process memo of the parsed state file, keyed by the resolved state
 * path (one entry per distinct `XDG_DATA_HOME` seen in this process). The
 * memo is only an optimization: every read re-stats the file and falls back
 * to a full parse whenever the identity moved, so a stale memo can never be
 * served.
 */
const stateFileMemos = new Map<string, StateFileMemo>();
/** Bound the memo so a process that keeps changing `XDG_DATA_HOME` cannot
 * grow it without limit. */
const MAX_STATE_FILE_MEMOS = 4;

function statStateFile(file: string): StateFileIdentity | null {
  try {
    const stat = statSync(file);
    return {
      dev: stat.dev,
      ino: stat.ino,
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      size: stat.size,
    };
  } catch {
    return null;
  }
}

function sameStateIdentity(
  left: StateFileIdentity,
  right: StateFileIdentity,
): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs &&
    left.size === right.size
  );
}

function rememberStateFile(
  file: string,
  identity: StateFileIdentity,
  state: CompanionState,
): void {
  if (
    stateFileMemos.size >= MAX_STATE_FILE_MEMOS &&
    !stateFileMemos.has(file)
  ) {
    const oldest = stateFileMemos.keys().next();
    if (!oldest.done) stateFileMemos.delete(oldest.value);
  }
  stateFileMemos.set(file, { identity, state });
}

function forgetStateFile(file: string): void {
  stateFileMemos.delete(file);
}

/** Legacy paths already diagnosed in this process (log once per path). */
const diagnosedLegacyStatePaths = new Set<string>();
/** Parsed legacy recoveries, keyed like `stateFileMemos`. */
const legacyStateMemos = new Map<string, StateFileMemo>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recoveredLegacyConfig(
  value: unknown,
): CompanionState['config'] | undefined {
  if (!isRecord(value)) return undefined;
  const positions = ['bottom-right', 'bottom-left', 'top-right', 'top-left'];
  const sizes = ['small', 'medium', 'large'];
  if (
    typeof value.enabled !== 'boolean' ||
    !positions.includes(value.position as string) ||
    !sizes.includes(value.size as string) ||
    value.gifPack !== 'default' ||
    value.loopStyle !== 'classic' ||
    typeof value.speed !== 'number' ||
    !Number.isFinite(value.speed) ||
    typeof value.debug !== 'boolean'
  ) {
    return undefined;
  }
  return value as unknown as CompanionState['config'];
}

/**
 * Upgrade recovery for the pre-verbatim (trimmed `XDG_DATA_HOME`) tree.
 *
 * Only durable records are carried over — `known_projects` (offline
 * preset switching), `window_positions`, and the mirrored `config`.
 * Runtime state is deliberately not copied: `sessions` and
 * `preset_requests` belong to the old process generation, and the
 * PID/lock files and installed binary stay in the legacy tree untouched
 * (the updater reinstalls the binary at the new path; copying a possibly
 * running executable plus its version metadata would be unsafe). The
 * recovered state is returned in memory and persisted to the current
 * path by the next `writeState`, so nothing is moved or deleted and a
 * still-running older version keeps its own files. Returns null when
 * there is no usable legacy state.
 */
function recoverLegacyState(currentFile: string): CompanionState | null {
  const legacyFile = legacyStateFilePath();
  if (!legacyFile) return null;
  const before = statStateFile(legacyFile);
  if (!before) return null;
  const memo = legacyStateMemos.get(legacyFile);
  if (memo && sameStateIdentity(before, memo.identity)) return memo.state;

  let parsed: Partial<CompanionState>;
  try {
    parsed = JSON.parse(
      readFileSync(legacyFile, 'utf8'),
    ) as Partial<CompanionState>;
  } catch (err) {
    log('[companion] legacy state recovery failed', String(err));
    return null;
  }
  if (parsed?.version !== 1 || !Array.isArray(parsed.sessions)) return null;

  const knownProjects = (
    Array.isArray(parsed.known_projects) ? parsed.known_projects : []
  )
    .filter(
      (project): project is CompanionKnownProject =>
        isRecord(project) &&
        typeof project.cwd === 'string' &&
        project.cwd.length > 0 &&
        typeof project.last_seen === 'number' &&
        Number.isFinite(project.last_seen),
    )
    .map((project) => ({
      cwd: project.cwd,
      last_seen: project.last_seen,
      ...(isRecord(project.preset) ? { preset: project.preset } : {}),
    }))
    .slice(-MAX_KNOWN_COMPANION_PROJECTS);
  const windowPositions = isRecord(parsed.window_positions)
    ? Object.fromEntries(
        Object.entries(parsed.window_positions).filter(
          (entry): entry is [string, { x: number; y: number }] =>
            isRecord(entry[1]) &&
            typeof entry[1].x === 'number' &&
            Number.isFinite(entry[1].x) &&
            typeof entry[1].y === 'number' &&
            Number.isFinite(entry[1].y),
        ),
      )
    : undefined;
  const config = recoveredLegacyConfig(parsed.config);
  const state: CompanionState = {
    version: 1,
    sessions: [],
    ...(knownProjects.length > 0 ? { known_projects: knownProjects } : {}),
    ...(windowPositions && Object.keys(windowPositions).length > 0
      ? { window_positions: windowPositions }
      : {}),
    ...(config ? { config } : {}),
  };

  const after = statStateFile(legacyFile);
  if (after && sameStateIdentity(before, after)) {
    if (
      legacyStateMemos.size >= MAX_STATE_FILE_MEMOS &&
      !legacyStateMemos.has(legacyFile)
    ) {
      const oldest = legacyStateMemos.keys().next();
      if (!oldest.done) legacyStateMemos.delete(oldest.value);
    }
    legacyStateMemos.set(legacyFile, { identity: after, state });
  } else {
    legacyStateMemos.delete(legacyFile);
  }

  if (!diagnosedLegacyStatePaths.has(legacyFile)) {
    if (diagnosedLegacyStatePaths.size >= MAX_STATE_FILE_MEMOS) {
      const oldest = diagnosedLegacyStatePaths.values().next();
      if (!oldest.done) diagnosedLegacyStatePaths.delete(oldest.value);
    }
    diagnosedLegacyStatePaths.add(legacyFile);
    // JSON.stringify keeps trailing whitespace in either path visible.
    log(
      `[companion] recovered durable Companion state from legacy trimmed-XDG path ${JSON.stringify(legacyFile)} for current path ${JSON.stringify(currentFile)}: known_projects, window_positions and config carry over on the next state write; sessions, preset_requests, PID/lock files and the installed binary are not copied (the updater reinstalls the binary at the new path) and legacy files are left untouched.`,
    );
  }
  return state;
}

/**
 * Read the companion state file.
 *
 * The happy path is a stat plus a memo lookup: the parsed state is reused
 * while the file identity (`dev`/`ino`/`mtime`/`ctime`/`size`) is unchanged.
 * A changed identity re-reads and re-parses the file, and the identity is
 * re-checked afterwards so a file rewritten during the read is never cached
 * as if it were stable. Any stat/read/parse failure drops the memo and
 * returns the empty default state, so the next call retries from scratch.
 * The one exception is a missing current file with a usable legacy
 * (pre-verbatim trimmed-XDG) state file: its durable records are
 * recovered in memory (see `recoverLegacyState`) instead of silently
 * starting empty after an upgrade. A present-but-malformed current file
 * never triggers recovery, so corruption is not masked or overwritten.
 */
function readState(): CompanionState {
  const file = stateFilePath();
  const before = statStateFile(file);
  const memo = stateFileMemos.get(file);
  if (before && memo && sameStateIdentity(before, memo.identity)) {
    return memo.state;
  }

  try {
    const raw = readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw) as Partial<CompanionState>;
    if (parsed?.version === 1 && Array.isArray(parsed.sessions)) {
      const state = parsed as CompanionState;
      // Identity drift during the read means the bytes may be a mixture of
      // two revisions: keep them out of the memo and re-read next time.
      const after = statStateFile(file);
      if (after && before && sameStateIdentity(before, after)) {
        rememberStateFile(file, after, state);
      } else {
        forgetStateFile(file);
      }
      return state;
    }
  } catch (err) {
    forgetStateFile(file);
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return recoverLegacyState(file) ?? { version: 1, sessions: [] };
    }
    log('[companion] state load failed', String(err));
    return { version: 1, sessions: [] };
  }
  // A malformed file is never remembered: the next read must observe the
  // repaired file instead of this fallback.
  forgetStateFile(file);
  return { version: 1, sessions: [] };
}

/** Persisted local history consists only of actual OpenCode plugin workspaces. */
export function rememberKnownCompanionProject(
  state: CompanionState,
  cwd: string,
  preset: CompanionPresetState | undefined,
  now = Date.now(),
): void {
  const key = normalizeCompanionDirectory(cwd);
  const previous = (state.known_projects ?? []).filter(
    (project) => normalizeCompanionDirectory(project.cwd) !== key,
  );
  previous.push({ cwd: path.resolve(cwd), last_seen: now, preset });
  state.known_projects = previous.slice(-MAX_KNOWN_COMPANION_PROJECTS);
}

/** Reject paths that were never registered by an OpenCode Companion manager. */
export function resolveKnownCompanionProject(
  state: CompanionState,
  candidate: string,
): CompanionKnownProject | null {
  if (!candidate.trim() || !path.isAbsolute(candidate)) return null;
  const key = normalizeCompanionDirectory(candidate);
  return (
    state.known_projects?.find(
      (project) => normalizeCompanionDirectory(project.cwd) === key,
    ) ?? null
  );
}

function pruneDeadSessions(state: CompanionState): void {
  state.sessions = state.sessions.filter(
    (session) =>
      !Number.isInteger(session.pid) ||
      session.pid === process.pid ||
      isProcessAlive(session.pid),
  );
  if (!state.preset_requests?.length) return;

  const liveSessionIds = new Set(
    state.sessions.map((session) => session.session_id),
  );
  state.preset_requests = state.preset_requests.filter((request) =>
    liveSessionIds.has(request.session_id),
  );
  if (state.preset_requests.length === 0) delete state.preset_requests;
}

/**
 * Read the state file for mutation.
 *
 * The writer must never hand out the memoized object itself: the mutator
 * mutates it in place, and the memo is shared with every reader. The memoized
 * state is therefore cloned before it is handed to the mutator, and a fresh
 * identity is taken under the lock so a state file rewritten by another
 * writer (the native Companion) is picked up instead of the stale memo.
 */
function readStateForWrite(file: string): CompanionState {
  const before = statStateFile(file);
  const memo = stateFileMemos.get(file);
  if (before && memo && sameStateIdentity(before, memo.identity)) {
    return structuredClone(memo.state);
  }
  forgetStateFile(file);
  return structuredClone(readState());
}

function writeState(mutator: (state: CompanionState) => void): boolean {
  const file = stateFilePath();
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    // Never age-steal a state lock from a live writer. Recovery is based on
    // the PID/token owner record; this prevents a paused writer from losing
    // ownership and committing over a successor.
    const release = acquirePidFileLock(file);
    if (!release) return false;
    try {
      const state = readStateForWrite(file);
      pruneDeadSessions(state);
      mutator(state);
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(tmp, JSON.stringify(state));
      if (!release.isOwned()) {
        rmSync(tmp, { force: true });
        log('[companion] state lock ownership changed before commit');
        return false;
      }
      renameSync(tmp, file);
      // The published file is the new source of truth: refresh the memo
      // only after the rename succeeded, so a failed write can never leave
      // readers with a memo that does not match the file on disk.
      const identity = statStateFile(file);
      if (identity) rememberStateFile(file, identity, structuredClone(state));
      else forgetStateFile(file);
      return true;
    } finally {
      release();
    }
  } catch (err) {
    log('[companion] write failed', String(err));
    return false;
  }
}

function removePresetRequest(state: CompanionState, requestId: string): void {
  const remaining = state.preset_requests?.filter(
    (candidate) => candidate.request_id !== requestId,
  );
  if (!remaining?.length) delete state.preset_requests;
  else {
    state.preset_requests =
      remaining.length > MAX_PRESET_REQUESTS
        ? remaining.slice(-MAX_PRESET_REQUESTS)
        : remaining;
  }
}

function hasHardPresetWarnings({ warnings }: PluginConfigSnapshot): boolean {
  return warnings.some(
    ({ kind }) =>
      kind === 'invalid-json' ||
      kind === 'invalid-schema' ||
      kind === 'read-error',
  );
}

function localPresetMatches(
  projectConfigPath: string | null,
  expected: string | undefined,
): boolean {
  if (!projectConfigPath) return expected === undefined;
  const local = loadRawPluginConfigFromPath(projectConfigPath, {
    silent: true,
  });
  return local !== null && local.preset === expected;
}

function writeSessionState(
  sessionId: string,
  update: (state: CompanionState) => void,
): boolean {
  const pending = pendingOfflinePresets.get(sessionId);
  if (!pending) return writeState(update);
  const { target, request, scope, result } = pending;
  const written = writeState((state) => {
    update(state);
    removePresetRequest(state, request.request_id);
    const relay = state.sessions.find((row) => row.session_id === sessionId);
    if (relay?.preset) relay.preset.last_request_id = request.request_id;

    const known = resolveKnownCompanionProject(state, target.cwd);
    // A reopened project or a later relay owns the newer row.
    if (
      !known ||
      known.last_seen !== target.last_seen ||
      known.preset?.last_request_id !== target.preset?.last_request_id
    )
      return;
    let next: ReturnType<typeof getPresetSelectionState> | undefined;
    let current = !result.ok;
    if (result.ok) {
      try {
        const snapshot = readPluginConfigSnapshot(target.cwd);
        if (!hasHardPresetWarnings(snapshot)) {
          next = getPresetSelectionState(target.cwd);
          current = result.inheritedFrom
            ? next.effectiveSource === result.inheritedFrom &&
              (next.effective ?? '') === result.presetName
            : next[scope] === result.presetName;
          if (current && scope === 'project') {
            current = localPresetMatches(
              snapshot.paths.projectConfigPath,
              result.inheritedFrom ? undefined : result.presetName,
            );
          }
        }
      } catch (err) {
        if (!(err instanceof UnsupportedHostConfigError)) throw err;
        // Keep the last readable selection; the applied request still needs its ack.
        next = undefined;
      }
    }
    known.preset = {
      ...(next
        ? {
            current: next.effective,
            available: next.projectAvailable,
            effective: next.effective,
            project: next.project,
            global: next.global,
            project_available: next.projectAvailable,
            global_available: next.globalAvailable,
          }
        : (known.preset ?? { available: [] })),
      last_request_id: request.request_id,
      message: current ? result.message : undefined,
      result_ok: current ? result.ok : undefined,
      last_scope: current ? scope : undefined,
    };
  });
  if (written) pendingOfflinePresets.delete(sessionId);
  return written;
}

function dropRow(state: CompanionState, sessionId: string): void {
  state.sessions = state.sessions.filter(
    (session) => session.session_id !== sessionId,
  );
  state.preset_requests = (state.preset_requests ?? []).filter(
    (request) => request.session_id !== sessionId,
  );
  if (state.preset_requests.length === 0) delete state.preset_requests;
}

/**
 * Tracks live agent activity per session and mirrors it to the companion
 * state file. Source of truth is OpenCode's session.status events: every
 * spawned specialist (foreground or background) runs in its own session,
 * which reports busy/idle independently. Tool-call lifecycles are NOT used
 * because background Task launches return immediately while the agent keeps
 * running in its child session.
 */
export class CompanionManager {
  private readonly id: string;
  private readonly cwd: string;
  private status = 'idle';
  private readonly sessions = new Map<
    string,
    {
      busy: boolean;
      agent?: string;
      model?: string;
      variant?: string;
      waits?: Set<string>;
    }
  >();
  private attentionSeq = 0;
  private lastAttentionRequestId: string | undefined;
  private readonly config?: CompanionConfig;
  private retired = false;
  private presetPoller: NodeJS.Timeout | null = null;
  private publishRetryTimer: NodeJS.Timeout | null = null;
  private unattachedTicks = 0;
  private lastReconcileState?: {
    desired: boolean;
    actual: boolean;
    count: number;
  };
  private presetRefreshTick = 0;
  private effectivePreset: string | undefined;
  private projectPreset: string | undefined;
  private globalPreset: string | undefined;
  private projectAvailablePresets: string[] = [];
  private globalAvailablePresets: string[] = [];
  private presetMessage: string | undefined;
  private presetLastRequestId: string | undefined;
  private presetResultOk: boolean | undefined;
  private presetLastScope: CompanionPresetScope | undefined;
  private readonly appliedPresetRequestIds = new Set<string>();
  /**
   * Fingerprint of the config snapshot the published preset state was
   * derived from. `undefined` while nothing was derived yet, and never set
   * from an errored snapshot (hard warnings) so a repaired config is always
   * re-derived instead of being mistaken for the last good input.
   */
  private presetSnapshotFingerprint: string | undefined;
  /**
   * Snapshot taken by the root orchestrator during async setup and passed
   * in so the first refresh does not duplicate that initialization load.
   */
  private pendingInitialSnapshot?: PluginConfigSnapshot;
  /**
   * Disposer for the desktop-service attachment record this manager wrote
   * in onLoad (`hostAppName === 'desktop'` only); null otherwise. Released
   * in onExit/disposeForReplacement so a stale record never outlives its
   * server process.
   */
  private desktopServiceDetach: (() => void) | null = null;

  constructor(
    sessionId: string,
    cwd: string,
    config?: CompanionConfig,
    initialSnapshot?: PluginConfigSnapshot,
    private readonly hostAppName?: string,
  ) {
    this.id = sessionId;
    this.cwd = cwd;
    this.config = config;
    this.pendingInitialSnapshot = initialSnapshot;
  }

  private restoreAttentionState(): void {
    const previous = readState().sessions.find(
      (session) => session.session_id === this.id,
    );
    const previousSeq = previous?.attention_seq;
    if (
      typeof previousSeq === 'number' &&
      Number.isSafeInteger(previousSeq) &&
      previousSeq >= 0
    ) {
      this.attentionSeq = Math.max(this.attentionSeq, previousSeq);
    }
    if (typeof previous?.attention_request_id === 'string') {
      this.lastAttentionRequestId = previous.attention_request_id;
    }
  }

  private refreshPresetState(): boolean {
    let snapshot: PluginConfigSnapshot;
    try {
      snapshot =
        this.pendingInitialSnapshot ?? readPluginConfigSnapshot(this.cwd);
    } catch (err) {
      if (!(err instanceof UnsupportedHostConfigError)) throw err;
      // An edit that reintroduces retired V2 keys is rejected before any
      // defaults apply. Retain the last good fingerprint/state and retry on a
      // later tick; unrelated read failures still propagate.
      log('[companion] preset refresh rejected config', String(err));
      return false;
    }
    this.pendingInitialSnapshot = undefined;
    if (hasHardPresetWarnings(snapshot)) return false;
    if (this.presetSnapshotFingerprint === snapshot.fingerprint) {
      return false;
    }

    const next = getPresetSelectionState(this.cwd);
    const projectCatalogChanged =
      this.projectAvailablePresets.length !== next.projectAvailable.length ||
      this.projectAvailablePresets.some(
        (name, index) => name !== next.projectAvailable[index],
      );
    const globalCatalogChanged =
      this.globalAvailablePresets.length !== next.globalAvailable.length ||
      this.globalAvailablePresets.some(
        (name, index) => name !== next.globalAvailable[index],
      );
    const changed =
      this.effectivePreset !== next.effective ||
      this.projectPreset !== next.project ||
      this.globalPreset !== next.global ||
      projectCatalogChanged ||
      globalCatalogChanged;

    // The fingerprint is recorded even when the derived view did not change:
    // it is the input identity, not the output identity, so an unchanged view
    // under a changed input must become the new fast-path baseline.
    this.presetSnapshotFingerprint = snapshot.fingerprint;
    if (!changed) return false;
    this.effectivePreset = next.effective;
    this.projectPreset = next.project;
    this.globalPreset = next.global;
    this.projectAvailablePresets = next.projectAvailable;
    this.globalAvailablePresets = next.globalAvailable;
    // Keep the request id for completion matching, but discard stale feedback.
    this.presetMessage = undefined;
    this.presetResultOk = undefined;
    this.presetLastScope = undefined;
    return true;
  }

  private pollPresetState(): void {
    if (this.config?.enabled !== true) return;
    const state = readState();
    this.reconcileCompanion(state);
    if (this.consumePresetRequest(readState())) {
      this.presetRefreshTick = 0;
      return;
    }

    this.presetRefreshTick += 1;
    if (this.presetRefreshTick < PRESET_REFRESH_EVERY_TICKS) return;
    this.presetRefreshTick = 0;
    this.refreshConfigDrivenPresetState();
  }

  private reconcileCompanion(state: CompanionState = readState()): void {
    const attachments = liveTuiAttachments();
    if (attachments === null) return;
    const count = attachments.length;
    const desired = count > 0;
    clearSpawnAttemptRecordIfDetached(attachments);
    const directoryAttached = isDirectoryAttached(attachments, this.cwd);
    this.unattachedTicks = directoryAttached ? 0 : this.unattachedTicks + 1;

    const pidFile = pidFilePath();
    let pid: number | null = null;
    try {
      if (existsSync(pidFile)) {
        pid = parsePidFile(readFileSync(pidFile, 'utf8'));
      }
    } catch {
      // The locked spawn path handles unreadable or stale pid files.
    }
    const actual = pid !== null && isProcessAlive(pid);
    if (desired && actual) {
      updateSpawnAttemptRecordIfAttached(attachments, readSpawnAttemptRecord());
    }
    const previousReconcileState = this.lastReconcileState;
    if (
      !previousReconcileState ||
      previousReconcileState.desired !== desired ||
      previousReconcileState.actual !== actual ||
      previousReconcileState.count !== count
    ) {
      this.lastReconcileState = { desired, actual, count };
      log('[companion] attachment lifecycle transition', {
        desired,
        actual,
        dir: this.cwd,
        count,
      });
    }

    const hasSession = state.sessions.some(
      (session) => session.session_id === this.id,
    );
    if (directoryAttached) {
      if (!hasSession) this.flush();
    } else if (this.unattachedTicks >= 8 && hasSession) {
      this.releaseCompanion();
    }
    if (desired && !actual && directoryAttached && hasSession) {
      this.spawnIfAvailable(attachments);
    }
  }

  /**
   * The once-per-four-ticks (~1s) config refresh: only an external
   * `/preset` or manual config edit lands here, and it supersedes feedback
   * from an older Companion request.
   */
  private refreshConfigDrivenPresetState(): void {
    if (this.refreshPresetState()) {
      this.flush();
    }
  }

  private startPresetPoller(): void {
    if (this.presetPoller) return;
    this.presetPoller = setInterval(
      () => this.pollPresetState(),
      POLL_INTERVAL_MS,
    );
    this.presetPoller.unref();
  }

  private schedulePublishRetry(): void {
    if (this.publishRetryTimer || this.config?.enabled !== true) return;
    log('[companion] state publish deferred; retrying', {
      sessionId: this.id,
    });
    this.publishRetryTimer = setTimeout(() => {
      this.publishRetryTimer = null;
      if (!activeManagers.has(this)) return;
      this.flush();
    }, STATE_PUBLISH_RETRY_MS);
    this.publishRetryTimer.unref();
  }

  private acknowledgePresetRequest(requestId: string): boolean {
    const acknowledged = writeState((state) =>
      removePresetRequest(state, requestId),
    );
    if (acknowledged) {
      this.appliedPresetRequestIds.delete(requestId);
    }
    return acknowledged;
  }

  private restorePresetRequestFence(): void {
    const previous = readState().sessions.find(
      (session) => session.session_id === this.id,
    );
    const requestId = previous?.preset?.last_request_id;
    if (typeof requestId === 'string' && requestId.length > 0) {
      this.presetLastRequestId = requestId;
      this.appliedPresetRequestIds.add(requestId);
    }
  }

  private consumePresetRequest(state: CompanionState = readState()): boolean {
    if (this.config?.enabled !== true) return false;
    if (pendingOfflinePresets.has(this.id)) {
      this.flush();
      return true;
    }
    // One shared read serves both the request selection and the offline
    // known-project validation; a second identical read adds only latency.
    const request = state.preset_requests?.find(
      (candidate) => candidate.session_id === this.id,
    );
    if (!request) return false;

    if (
      this.appliedPresetRequestIds.has(request.request_id) ||
      this.presetLastRequestId === request.request_id
    ) {
      // The side effect already ran. A stale queue entry can remain only
      // because acknowledgement persistence failed; retry removal without
      // applying the preset mutation again.
      this.acknowledgePresetRequest(request.request_id);
      return true;
    }

    const offlineTarget = request.target_cwd?.trim();
    const knownTarget = offlineTarget
      ? resolveKnownCompanionProject(state, offlineTarget)
      : null;
    const targetCwd = offlineTarget ? (knownTarget?.cwd ?? null) : this.cwd;
    let targetAvailable = targetCwd !== null;
    if (offlineTarget && targetCwd) {
      try {
        targetAvailable = statSync(targetCwd).isDirectory();
      } catch {
        targetAvailable = false;
      }
    }
    const scope: CompanionPresetScope =
      request.scope === 'global'
        ? 'global'
        : request.scope === 'project'
          ? 'project'
          : 'effective';
    const result = (() => {
      if (targetCwd === null || !targetAvailable) {
        return {
          ok: false,
          presetName: '',
          message: 'Project is not a known accessible Companion workspace.',
          summary: [],
        };
      }

      let snapshot: PluginConfigSnapshot;
      try {
        snapshot = readPluginConfigSnapshot(targetCwd);
      } catch (err) {
        if (!(err instanceof UnsupportedHostConfigError)) throw err;
        // A config edit that reintroduced retired V2 keys is rejected before
        // any defaults apply: acknowledge the request as failed without
        // touching the file or the published offline state.
        log('[companion] preset request rejected config', String(err));
        return {
          ok: false,
          presetName: '',
          message: `Project configuration is not supported on this host: ${err.message} Nothing was changed.`,
          summary: [],
        };
      }
      if (hasHardPresetWarnings(snapshot)) {
        return {
          ok: false,
          presetName: '',
          message:
            'Project configuration cannot be read or validated. Nothing was changed.',
          summary: [],
        };
      }
      if (scope === 'project' && request.inherit === true) {
        return clearProjectPresetOnDisk(targetCwd);
      }
      if (typeof request.preset !== 'string' || !request.preset.trim()) {
        return {
          ok: false,
          presetName: '',
          message: 'Preset request is missing a preset name.',
          summary: [],
        };
      }
      return switchPresetOnDisk(
        targetCwd,
        request.preset,
        cloneConfigValue(snapshot.config),
        { scope },
      );
    })();

    this.refreshPresetState();
    this.presetLastRequestId = request.request_id;
    const ownProject =
      targetCwd !== null &&
      normalizeCompanionDirectory(targetCwd) ===
        normalizeCompanionDirectory(this.cwd);
    if (knownTarget && !ownProject) {
      pendingOfflinePresets.set(this.id, {
        target: knownTarget,
        request,
        result,
        scope,
      });
    } else {
      if (ownProject) {
        this.presetMessage = result.message;
        this.presetResultOk = result.ok;
        this.presetLastScope = scope;
      }
      this.appliedPresetRequestIds.add(request.request_id);
      this.acknowledgePresetRequest(request.request_id);
    }
    this.flush();
    return true;
  }

  onLoad(): void {
    if (this.config?.enabled !== true) {
      pruneDisabledCompanionSession(this.id);
      return;
    }
    this.restorePresetRequestFence();
    // Re-initialization may replace a live manager for the same host session.
    // Recover the generation/request fence before disposing the old manager so
    // the native (session_id, attention_seq) key cannot be reused.
    this.restoreAttentionState();
    this.registerActiveManager();
    this.attachDesktopService();
    this.refreshPresetState();
    this.startPresetPoller();
    this.flush();
  }

  /**
   * Desktop-only hosts (`opencode-cli serve --service` under the Electron
   * app) run no TUI process, so no `tui-attach/<pid>.json` record ever
   * appears and the Companion never spawns (#1993). When the host reports
   * `app.name === 'desktop'`, this manager writes its own per-directory
   * attachment record so the existing spawn/publish gates see a live
   * attachment. Every other host keeps today's behavior: an exact match
   * fails closed for CI, `opencode run`, plain `serve` and the terminal TUI
   * (whose host reports `app.name === 'opencode'`).
   */
  private attachDesktopService(): void {
    if (this.hostAppName !== 'desktop') return;
    if (this.desktopServiceDetach !== null) return;
    this.desktopServiceDetach = attachDesktopServiceProcess(this.cwd);
  }

  private releaseDesktopServiceAttachment(): void {
    if (this.desktopServiceDetach === null) return;
    const detach = this.desktopServiceDetach;
    this.desktopServiceDetach = null;
    detach();
  }

  /**
   * Register this manager behind a single process `exit` listener.
   */
  private registerActiveManager(): void {
    for (const manager of [...activeManagers]) {
      if (manager === this || manager.id !== this.id) continue;
      manager.disposeForReplacement();
    }

    activeManagers.add(this);
    const pending = pendingOfflinePresets.get(this.id);
    if (pending) this.presetLastRequestId = pending.request.request_id;
    if (!activeExitListener) {
      activeExitListener = () => CompanionManager.disposeActiveManagers();
      process.on('exit', activeExitListener);
    }
  }

  private disposeForReplacement(): void {
    this.retired = true;
    this.releaseDesktopServiceAttachment();
    if (this.presetPoller) {
      clearInterval(this.presetPoller);
      this.presetPoller = null;
    }
    if (this.publishRetryTimer) {
      clearTimeout(this.publishRetryTimer);
      this.publishRetryTimer = null;
    }
    activeManagers.delete(this);
  }

  static disposeActiveManagers(sessionId?: string): void {
    for (const manager of [...activeManagers]) {
      if (sessionId && manager.id !== sessionId) continue;
      manager.onExit();
    }
  }

  /**
   * Feed every session.status event here, with the agent name resolved
   * from sessionAgentMap. All active sessions contribute to project status;
   * specialists take priority over orchestrators in the per-agent GIF grid.
   */
  onSessionStatus(input: {
    sessionId?: string;
    agent?: string;
    status?: string;
    /** True when the background job for this session already finished. */
    jobFinished?: boolean;
  }): void {
    if (this.config?.enabled !== true) return;
    const { sessionId, agent, status, jobFinished } = input;
    if (!sessionId || (status !== 'busy' && status !== 'idle')) return;

    const previous = this.sessions.get(sessionId);
    if (status === 'busy') {
      // A busy event that trails a finished job would never be followed by
      // an idle one, leaving the specialist stuck on screen.
      if (jobFinished) return;
      this.sessions.set(sessionId, {
        ...previous,
        agent: agent ?? previous?.agent,
        busy: true,
      });
    } else if ((agent ?? previous?.agent) === 'orchestrator') {
      this.sessions.set(sessionId, {
        agent: 'orchestrator',
        model: previous?.model,
        variant: previous?.variant,
        busy: false,
      });
    } else {
      this.sessions.delete(sessionId);
    }
    this.updateActivityStatus();
    this.flush();
  }

  private updateActivityStatus(): void {
    const sessions = [...this.sessions.values()];
    this.status = sessions.some((session) => session.waits?.size)
      ? 'waiting-input'
      : sessions.some((session) => session.busy)
        ? 'busy'
        : 'idle';
  }

  onSessionModelChanged(input: {
    sessionId?: string;
    model?: string;
    variant?: string;
    variantObserved?: boolean;
  }): void {
    if (this.config?.enabled !== true) return;
    const { sessionId, model, variant, variantObserved = false } = input;
    if (!sessionId || (!model && !variant)) return;

    const previous = this.sessions.get(sessionId);
    const nextModel = model ?? previous?.model;
    // A model change without an observed live variant must clear the previous
    // variant. For the same model, a model-only telemetry update preserves the
    // exact variant captured earlier from chat.message.
    const nextVariant = variantObserved
      ? variant
      : (variant ??
        (model && previous?.model && model !== previous.model
          ? undefined
          : previous?.variant));
    if (previous?.model === nextModel && previous?.variant === nextVariant) {
      return;
    }

    this.sessions.set(sessionId, {
      ...previous,
      busy: previous?.busy ?? false,
      ...(nextModel ? { model: nextModel } : {}),
      variant: nextVariant,
    });
    if (previous?.busy) {
      this.flush();
    }
  }

  onSessionDeleted(sessionId: string | undefined): void {
    if (this.config?.enabled !== true) return;
    if (!sessionId) return;
    if (this.sessions.delete(sessionId)) {
      this.updateActivityStatus();
      this.flush();
    }
  }

  onWaitingInput(input: {
    sessionId?: string;
    kind: 'permission' | 'question';
    requestId?: string;
  }): void {
    if (this.config?.enabled !== true || !input.sessionId) return;
    const { sessionId, kind, requestId } = input;
    const previous = this.sessions.get(sessionId);
    const waits = previous?.waits ?? new Set<string>();
    const key = `${kind}:${requestId ?? ''}`;
    // v2 permission asks are delivered raw + synthesized with the same request
    // id. Advance only for a genuinely new request so additive bridge delivery
    // cannot produce duplicate native notifications.
    const isNewRequest =
      !waits.has(key) &&
      (this.status === 'waiting-input' ||
        (requestId !== undefined
          ? requestId !== this.lastAttentionRequestId
          : true));
    if (isNewRequest) {
      this.attentionSeq += 1;
    }
    if (requestId !== undefined) {
      this.lastAttentionRequestId = requestId;
    }
    waits.add(key);
    this.sessions.set(sessionId, {
      ...previous,
      busy: previous?.busy ?? false,
      waits,
    });
    this.updateActivityStatus();
    this.flush();
  }

  onInputResolved(input: {
    sessionId?: string;
    kind: 'permission' | 'question';
    requestId?: string;
  }): void {
    if (this.config?.enabled !== true || !input.sessionId) return;
    const session = this.sessions.get(input.sessionId);
    if (!session?.waits?.delete(`${input.kind}:${input.requestId ?? ''}`))
      return;
    if (!session.busy && session.waits.size === 0) {
      if (session.agent === 'orchestrator') delete session.waits;
      else this.sessions.delete(input.sessionId);
    }
    this.updateActivityStatus();
    this.flush();
  }

  onExit(): boolean {
    if (this.retired) return true;
    this.retired = true;
    this.releaseDesktopServiceAttachment();
    if (this.presetPoller) {
      clearInterval(this.presetPoller);
      this.presetPoller = null;
    }
    if (this.publishRetryTimer) {
      clearTimeout(this.publishRetryTimer);
      this.publishRetryTimer = null;
    }
    activeManagers.delete(this);
    if (activeManagers.size === 0 && activeExitListener) {
      try {
        process.removeListener('exit', activeExitListener);
      } catch (err) {
        log('[companion] exit listener removal failed', String(err));
      }
      activeExitListener = null;
    }
    if (this.config?.enabled !== true) return true;
    const hasReplacement = [...activeManagers].some(
      (manager) => manager.id === this.id,
    );
    if (hasReplacement) return true;
    return this.removeSessionState();
  }

  async dispose(): Promise<void> {
    if (this.onExit()) return;
    for (let attempt = 0; attempt < STATE_REMOVE_RETRIES; attempt++) {
      await new Promise((resolve) =>
        setTimeout(resolve, STATE_REMOVE_RETRY_MS),
      );
      if ([...activeManagers].some((manager) => manager.id === this.id)) return;
      if (this.removeSessionState()) return;
    }
    log('[companion] state removal failed during disposal', {
      sessionId: this.id,
    });
  }

  private removeSessionState(): boolean {
    // Only removing the last live row can make the native window exit.
    // Keep shared spawn history while another project's row remains.
    let removedLastRow = false;
    if (!existsSync(stateFilePath())) {
      pendingOfflinePresets.delete(this.id);
      return true;
    }
    const removed = writeSessionState(this.id, (state) => {
      const hadRow = state.sessions.some(
        (session) => session.session_id === this.id,
      );
      dropRow(state, this.id);
      removedLastRow = hadRow && state.sessions.length === 0;
    });
    if (removed && removedLastRow) clearSpawnAttemptRecordOnDispose();
    return removed;
  }

  private releaseCompanion(): boolean {
    return writeSessionState(this.id, (state) => {
      const attachments = liveTuiAttachments();
      if (attachments === null || isDirectoryAttached(attachments, this.cwd)) {
        return;
      }
      dropRow(state, this.id);
    });
  }

  private detailFor(sessionId: string, agent: string): CompanionAgentDetail {
    const detail = this.sessions.get(sessionId);
    return {
      session_id: sessionId,
      agent,
      ...(detail?.model ? { model: detail.model } : {}),
      ...(detail?.variant ? { variant: detail.variant } : {}),
    };
  }

  private activeAgentDetails(): CompanionAgentDetail[] {
    const details = [...this.sessions.entries()]
      .filter(([, session]) => session.busy && session.agent !== 'orchestrator')
      .slice(0, 9)
      .map(([sessionId, session]) =>
        this.detailFor(sessionId, session.agent ?? 'orchestrator'),
      );
    if (details.length > 0) return details;

    const root = [...this.sessions.entries()].find(
      ([, session]) => session.busy && session.agent === 'orchestrator',
    );
    if (this.status === 'busy' && root) {
      return [this.detailFor(root[0], 'orchestrator')];
    }

    return [];
  }

  /** One entry per running agent instance (two fixers → two cells). */
  private activeAgents(): string[] {
    const agents = [...this.sessions.values()]
      .filter((session) => session.busy && session.agent !== 'orchestrator')
      .map((session) => session.agent ?? 'orchestrator');
    if (agents.length > 0) return agents.slice(0, 9);
    if (this.status === 'waiting-input') return ['input'];
    if (this.status === 'busy') return ['orchestrator'];
    return ['intro'];
  }

  private flush(): boolean {
    if (this.config?.enabled !== true || !activeManagers.has(this))
      return false;
    try {
      let attached = false;
      const entry: CompanionSession = {
        session_id: this.id,
        cwd: this.cwd,
        active_agents: this.activeAgents(),
        active_agent_details: this.activeAgentDetails(),
        status: this.status,
        attention_seq: this.attentionSeq,
        attention_request_id: this.lastAttentionRequestId,
        pid: process.pid,
        config: this.config
          ? {
              enabled: this.config.enabled ?? false,
              position: this.config.position ?? 'bottom-right',
              size: this.config.size ?? 'medium',
              gifPack: this.config.gifPack ?? 'default',
              loopStyle: this.config.loopStyle ?? 'classic',
              speed: this.config.speed ?? 1,
              debug: this.config.debug ?? false,
            }
          : undefined,
        preset: {
          current: this.effectivePreset,
          available: this.projectAvailablePresets,
          effective: this.effectivePreset,
          project: this.projectPreset,
          global: this.globalPreset,
          project_available: this.projectAvailablePresets,
          global_available: this.globalAvailablePresets,
          message: this.presetMessage,
          last_request_id: this.presetLastRequestId,
          result_ok: this.presetResultOk,
          last_scope: this.presetLastScope,
        },
      };
      const written = writeSessionState(this.id, (state) => {
        const attachments = liveTuiAttachments();
        if (attachments === null) return;
        if (!isDirectoryAttached(attachments, this.cwd)) {
          if (this.unattachedTicks >= 8) dropRow(state, this.id);
          return;
        }
        this.unattachedTicks = 0;
        attached = true;
        const idx = state.sessions.findIndex((s) => s.session_id === this.id);
        if (idx >= 0) {
          state.sessions[idx] = entry;
        } else {
          state.sessions.push(entry);
        }
        rememberKnownCompanionProject(state, this.cwd, entry.preset);
        if (this.config) {
          state.config = {
            enabled: this.config.enabled ?? false,
            position: this.config.position ?? 'bottom-right',
            size: this.config.size ?? 'medium',
            gifPack: this.config.gifPack ?? 'default',
            loopStyle: this.config.loopStyle ?? 'classic',
            speed: this.config.speed ?? 1,
            debug: this.config.debug ?? false,
          };
        }
      });
      if (!written) this.schedulePublishRetry();
      return written && attached;
    } catch (err) {
      log('[companion] flush failed', String(err));
      this.schedulePublishRetry();
      return false;
    }
  }

  private spawnIfAvailable(
    attachments: readonly TuiAttachment[] | null = liveTuiAttachments(),
  ): boolean {
    if (this.config?.enabled !== true || !attachments?.length) return false;
    const pidFile = pidFilePath();
    let releasePidFileLock: ReturnType<typeof acquirePidFileLock>;
    try {
      releasePidFileLock = acquirePidFileLock(pidFile);
      if (releasePidFileLock === null) {
        log('[companion] another instance already running, skipping spawn');
        return false;
      }
    } catch (err) {
      log('[companion] PID file lock failed', String(err));
      return false;
    }
    let spawnedChild: ReturnType<typeof spawn> | null = null;
    let attemptRecorded = false;
    try {
      const currentAttachments = liveTuiAttachments();
      if (currentAttachments === null) return false;
      const count = currentAttachments.length;
      if (count === 0) {
        rmSync(spawnAttemptFilePath(), { force: true });
        return false;
      }
      if (existsSync(pidFile)) {
        const existingPid = parsePidFile(readFileSync(pidFile, 'utf8'));
        if (existingPid !== null && isProcessAlive(existingPid)) {
          log('[companion] spawn skipped; companion PID is alive', {
            pid: existingPid,
            dir: this.cwd,
            count,
          });
          return false;
        }
        log('[companion] removing stale PID file', {
          pid: existingPid,
          dir: this.cwd,
          count,
        });
        rmSync(pidFile, { force: true });
      }
      const previousAttempt = readSpawnAttemptRecord();
      const state = readState();
      const publishedAttachments = attachmentsWithPublishedRows(
        currentAttachments,
        state,
      );
      if (
        !isDirectoryAttached(publishedAttachments, this.cwd) ||
        !state.sessions.some((session) => session.session_id === this.id)
      ) {
        return false;
      }
      if (
        previousAttempt &&
        !publishedAttachments.some(
          (attachment) => !isSpawnRecorded(attachment, previousAttempt),
        )
      ) {
        return false;
      }
      if (
        !writeSpawnAttemptRecord(
          publishedAttachments,
          releasePidFileLock.isOwned,
        )
      ) {
        return false;
      }
      attemptRecorded = true;

      const bin = resolveCompanionBinaryPath(this.config);
      if (!bin) {
        const expected = this.config.binaryPath?.trim() || defaultBinaryPath();
        log(
          `[companion] enabled but companion binary not found at expected path: ${expected}. Please install/download the companion binary separately.`,
        );
        return true;
      }
      const child = spawn(bin, [], {
        detached: true,
        windowsHide: true,
        env: {
          ...process.env,
          OH_MY_OPENCODE_SLIM_COMPANION_SESSION_ID: this.id,
          ...(this.config.debug === true
            ? { OH_MY_OPENCODE_SLIM_COMPANION_DEBUG: '1' }
            : {}),
        },
        stdio: 'ignore',
      });
      spawnedChild = child;
      child.once('error', (err) => {
        log('[companion] spawn failed', String(err));
      });
      child.unref();
      if (child.pid == null) {
        log('[companion] spawn returned without a child PID, skipping guard');
        return true;
      }
      writeFileSync(pidFile, String(child.pid));
      log('[companion] spawned', {
        pid: child.pid,
        dir: this.cwd,
        count,
        bin,
        sessionId: this.id,
      });
      return true;
    } catch (err) {
      if (spawnedChild) {
        try {
          spawnedChild.kill();
        } catch (killErr) {
          log('[companion] spawn failed', String(killErr));
        }
      }
      log('[companion] spawn guard failed', String(err));
      return attemptRecorded;
    } finally {
      releasePidFileLock?.();
    }
  }
}

// The light `runtime.ts` disabled-startup helper only dynamically imports
// this module when state exists. Register the disposal seam here at load: it
// resolves the class static at call time (never a captured instance) and is
// never cleared, so later generations in this process stay reachable.
registerCompanionCleanup((sessionId) => {
  CompanionManager.disposeActiveManagers(sessionId);
});

/**
 * Disabled-companion startup cleanup: stop any manager this process still
 * runs for the session (live config flip) and drop the session's stale
 * entry from the shared state file. Never creates the state file.
 */
export function pruneDisabledCompanionSession(sessionId: string): void {
  CompanionManager.disposeActiveManagers(sessionId);
  try {
    if (!existsSync(stateFilePath())) return;
    writeState((state) => {
      dropRow(state, sessionId);
    });
  } catch (err) {
    log('[companion] status update failed', String(err));
  }
}

/**
 * TUI host wiring for the client-side pane lifecycle (task 3.6).
 *
 * The v2 `setup()` calls `createTuiPaneWiring` with options from `v2-host.ts`;
 * standalone and invalid hosts stay off
 * (NFR-6). This module owns the client-local concerns the frozen lifecycle
 * core cannot know about:
 *
 * - admission: project config `multiplexer.type` x this client's own
 *   environment (FR-9), with exactly one process-wide diagnostic per cause;
 * - config reading (FR-12) and plugin log initialization (FR-13);
 * - reachability and lifecycle events supplied by the host adapter;
 * - disposal: unsubscribe, stop timers, best-effort close of owned panes.
 *
 * The module imports no TUI rendering code so its unit tests run without a
 * renderer. Adapters and the lifecycle core are injected (NFR-3).
 */

import { loadPluginConfig } from '../../config/loader';
import {
  type MultiplexerConfig,
  MultiplexerConfigSchema,
  MultiplexerConfigStrictSchema,
  type MultiplexerType,
} from '../../config/schema';
import { initLogger } from '../../utils/logger';
import { getMultiplexer } from '../factory';
import { resolveRexContext } from '../rex';
import { PANE_VIEWER_ENV, type ViewerFlavor } from '../shared';
import type { Multiplexer } from '../types';
import {
  createOnceGate,
  DIAGNOSTIC_EVENT_NO_PANE,
  type DiagnosticLogger,
  logNoPane,
  type OnceGate,
  PLUGIN_LOG_SINK,
} from './diagnostics';
import { PaneLifecycle, type ReadinessPolicy } from './lifecycle';
import { encodePaneTitle } from './pane-title';
import type {
  AdapterFactory,
  ClientPorts,
  Clock,
  ClockTimerHandle,
  SessionListReader,
  SessionStatusReader,
} from './ports';
import {
  asSweepAdapter,
  defaultIsProcessAlive,
  type SweepAdapter,
  sweepLeftoverPanes,
} from './sweep';
import type { AdapterType, NoPaneReason, SessionLifecycleEvent } from './types';

/** Base URL the embedded (listener-less) host reflects (stage A evidence 1.2). */
export const EMBEDDED_HOST_BASE_URL = 'http://opencode.internal';

/**
 * Stable-idle debounce window (FR-10). OQ-1 fixes the final value after the
 * scenario 6 measurement; 5s keeps the 1-2s "brief idle" case alive.
 */
const DEFAULT_STABLE_IDLE_MS = 5_000;

/** Bounded readiness probe: ~2s total, inside the NFR-1 latency budget. */
const DEFAULT_READINESS: ReadinessPolicy = {
  maxAttempts: 10,
  retryDelayMs: 200,
};

/** Minimum gap between recovery probes once the host looked unreachable. */
export const HOST_REPROBE_INTERVAL_MS = 5_000;

/**
 * Low-frequency reconcile cadence (FR-7). The TUI event bus exposes no
 * reconnect signal (stage A 1.5), so a bounded periodic pass is the trigger
 * for the server-list difference compensation. A sweep owed at startup or
 * after `unreachable → reachable` drains on this tick, never inline with an
 * event; completed sweeps do not repeat every 30s.
 */
const RECONCILE_INTERVAL_MS = 30_000;
const ROUTE_POLL_INTERVAL_MS = 250;

/** Result of reading the project config for pane admission. */
export interface LoadedPaneConfig {
  multiplexer: MultiplexerConfig;
  /** True for loader-level failures (invalid JSON/schema/read error). */
  invalid: boolean;
}

/** Client-local admission outcome (FR-9). */
export interface AdmissionDecision {
  enabled: boolean;
  /** Admitted adapter; null when disabled. */
  adapter: AdapterType | null;
  /** Why admission failed; null when enabled. */
  reason: NoPaneReason | null;
  /** True when an invalid config forced the feature off. */
  configInvalid: boolean;
}

export interface TuiPaneWiringOptions {
  /** Project directory this client serves. */
  directory: string;
  /** Directory of the displayed session, resolved again after route changes. */
  getDirectory?: () => string;
  /** Session currently displayed; read per event because routes change. */
  getDisplayedSessionId?: () => string | null | undefined;
  /** Environment of this client process; defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Config loader seam; defaults to `loadPluginConfig`. */
  loadConfig?: (directory: string) => LoadedPaneConfig;
  /**
   * Pre-read admission config (the TUI entry's own config snapshot). When
   * set, the wiring admits from it instead of reading the config again;
   * a later multiplexer change rebuilds the wiring, which reads the current
   * config afresh.
   */
  paneConfig?: LoadedPaneConfig;
  /** Adapter factory seam; defaults to `getMultiplexer`. */
  adapterFactory?: AdapterFactory;
  /** Diagnostic sink; defaults to the plugin file logger. */
  logger?: DiagnosticLogger;
  /** Once-per-process gate; defaults to a module-level gate. */
  onceGate?: OnceGate;
  /** Clock for the lifecycle core; defaults to real timers. */
  clock?: Clock;
  stableIdleMs?: number;
  readiness?: ReadinessPolicy;
  /** Plugin log initializer seam; defaults to `initLogger`. */
  initLogging?: () => void;
  /** Owner pid encoded into pane titles (FR-8); defaults to `process.pid`. */
  ownerPid?: number;
  /** Reconcile cadence (FR-7); defaults to `RECONCILE_INTERVAL_MS`. */
  reconcileIntervalMs?: number;
  /** Sweep capability seam; defaults to narrowing the admitted adapter. */
  sweepAdapter?: SweepAdapter | null;
  /** Liveness probe seam for the FR-8 sweep. */
  isProcessAlive?: (pid: number) => boolean;
  /** The host adapter owns transport, authentication and event projection. */
  baseUrl: string;
  isSessionTerminal: (childSessionId: string) => Promise<boolean>;
  probeHost: (directory: string) => Promise<boolean>;
  statusReader: SessionStatusReader;
  sessionListReader: SessionListReader;
  sessionEvents: (
    handler: (event: SessionLifecycleEvent) => void,
  ) => () => void;
  /** Viewer command flavor handed to adapters (FR-2 matrix); defaults to the shared service. */
  viewerFlavor?: ViewerFlavor;
  /** `v2-remote` only: password forwarded into the viewer command. */
  viewerPassword?: string;
}

export interface TuiPaneWiring {
  readonly admission: AdmissionDecision;
  readonly detectedAdapter: AdapterType | null;
  /** Core instance; null when admission or host reachability disabled panes. */
  readonly lifecycle: PaneLifecycle | null;
  /** Current host reachability as seen by `resolveServerUrl`. */
  isHostReachable(): boolean;
  /** Unsubscribes, stops timers and best-effort closes owned panes. */
  dispose(): Promise<void>;
}

/** Process-wide gate for once-per-process diagnostics (FR-9/FR-13). */
const processOnceGate = createOnceGate();

/** Detects the multiplexer this client runs inside (FR-9, adapter matrix). */
export function detectClientAdapter(
  env: Record<string, string | undefined> = process.env,
): AdapterType | null {
  if (env.CMUX_TUI_SOCKET || env.CMUX_MUX_SOCKET) return 'cmux-tui';
  if (env.TMUX_PANE) return 'tmux';
  if (env.ZELLIJ_PANE_ID) return 'zellij';
  if (env.HC_TERMINAL_ID || env.HERDR_PANE_ID) return 'herdr';
  // Rex is after Herdr and before Kitty; nested tmux/Zellij already won.
  if (resolveRexContext(env)) return 'rex';
  if (env.KITTY_WINDOW_ID) return 'kitty';
  // WezTerm hosts tmux/zellij sessions, which must win when nested inside it;
  // Orca sits after it for the same reason (a nested session inside either
  // host still wins, checked above).
  if (env.WEZTERM_PANE) return 'wezterm';
  if (env.ORCA_TERMINAL_HANDLE) return 'orca';
  return null;
}

/** The explicit adapter named by config, if the config names one. */
function explicitAdapterOf(type: MultiplexerType): AdapterType | undefined {
  return type === 'auto' || type === 'none' ? undefined : type;
}

/** Applies the FR-9 admission table: `none` / `auto` / explicit adapter. */
export function decideAdmission(
  type: MultiplexerType,
  detected: AdapterType | null,
  configInvalid = false,
): AdmissionDecision {
  if (configInvalid) {
    return {
      enabled: false,
      adapter: null,
      reason: 'admission-unavailable',
      configInvalid: true,
    };
  }
  if (type === 'none') {
    return {
      enabled: false,
      adapter: null,
      reason: 'admission-none',
      configInvalid: false,
    };
  }
  if (type === 'auto') {
    return detected === null
      ? {
          enabled: false,
          adapter: null,
          reason: 'admission-unavailable',
          configInvalid: false,
        }
      : {
          enabled: true,
          adapter: detected,
          reason: null,
          configInvalid: false,
        };
  }
  return detected === type
    ? { enabled: true, adapter: type, reason: null, configInvalid: false }
    : {
        enabled: false,
        adapter: null,
        reason: 'admission-mismatch',
        configInvalid: false,
      };
}

/** Native anchor of this client, used for the FR-13 success record. */
export function resolveAnchoredTarget(
  adapter: AdapterType,
  env: Record<string, string | undefined> = process.env,
): string | null {
  switch (adapter) {
    case 'tmux':
      return env.TMUX_PANE ?? null;
    case 'zellij':
      return env.ZELLIJ_PANE_ID ?? null;
    case 'herdr':
      return env.HC_TERMINAL_ID ?? env.HERDR_PANE_ID ?? null;
    case 'rex':
      return resolveRexContext(env)?.block ?? null;
    case 'kitty':
      return env.KITTY_WINDOW_ID ?? null;
    case 'wezterm':
      return env.WEZTERM_PANE ?? null;
    case 'orca':
      return env.ORCA_TERMINAL_HANDLE ?? null;
    case 'cmux-tui':
      return env.CMUX_TUI_TERMINAL_ID ?? env.CMUX_TUI_SOCKET ?? null;
  }
}

/** True for the embedded-mode sentinel: there is no listener to attach to. */
function isEmbeddedHostUrl(baseUrl: string): boolean {
  return baseUrl.replace(/\/+$/, '') === EMBEDDED_HOST_BASE_URL;
}

/** Last-resort defaults: pane management off, spec layout/size values. */
const FALLBACK_MULTIPLEXER_CONFIG: MultiplexerConfig =
  MultiplexerConfigStrictSchema.parse({});

function parseMultiplexerConfig(value: unknown): MultiplexerConfig | null {
  try {
    return MultiplexerConfigSchema.parse(value);
  } catch {
    return null;
  }
}

/**
 * Derive the admission config from an already-read plugin config: the
 * loader-level failure flag and the parsed multiplexer block. A malformed
 * multiplexer block forces admission off (invalid), exactly like a
 * loader-level failure.
 */
export function paneConfigOf(
  config: { multiplexer?: unknown },
  loaderInvalid: boolean,
): LoadedPaneConfig {
  const multiplexer = parseMultiplexerConfig(config.multiplexer ?? {});
  if (multiplexer === null) {
    return { multiplexer: FALLBACK_MULTIPLEXER_CONFIG, invalid: true };
  }
  return { multiplexer, invalid: loaderInvalid };
}

/** Reads the project config; loader-level failures force admission off. */
export function loadPaneConfig(directory: string): LoadedPaneConfig {
  let invalid = false;
  const config = loadPluginConfig(directory, {
    silent: true,
    onWarning: (warning) => {
      if (
        warning.kind === 'invalid-json' ||
        warning.kind === 'invalid-schema' ||
        warning.kind === 'read-error'
      ) {
        invalid = true;
      }
    },
  });
  return paneConfigOf(config, invalid);
}

export function initClientLogging(): void {
  try {
    initLogger('tui');
  } catch {
    // Logging is best-effort; diagnostics fall back to the default sink.
  }
}

/**
 * Creates the client-local pane wiring. Admission, config, log init and the
 * host probe are resolved before returning; events flow afterwards.
 */
export async function createTuiPaneWiring(
  options: TuiPaneWiringOptions,
): Promise<TuiPaneWiring> {
  const logger = options.logger ?? PLUGIN_LOG_SINK;
  const onceGate = options.onceGate ?? processOnceGate;
  const env = options.env ?? process.env;
  const directory = options.directory;
  const getDirectory = options.getDirectory ?? (() => directory);

  (options.initLogging ?? initClientLogging)();

  if (env[PANE_VIEWER_ENV] === '1') {
    logger.log('[multiplexer] pane wiring skipped in viewer');
    return disabledWiring(decideAdmission('none', null), null);
  }

  let loaded: LoadedPaneConfig;
  try {
    loaded =
      options.paneConfig ?? (options.loadConfig ?? loadPaneConfig)(directory);
  } catch {
    loaded = {
      multiplexer: FALLBACK_MULTIPLEXER_CONFIG,
      invalid: true,
    };
  }

  const detected = detectClientAdapter(env);
  const admission = decideAdmission(
    loaded.multiplexer.type,
    detected,
    loaded.invalid,
  );
  const configured = explicitAdapterOf(loaded.multiplexer.type);

  if (!admission.enabled) {
    logAdmissionFailure(logger, onceGate, admission, configured, detected);
    return disabledWiring(admission, detected);
  }

  const baseUrl = options.baseUrl;
  if (baseUrl === undefined || isEmbeddedHostUrl(baseUrl)) {
    // Embedded mode: no listener exists and none can be created by us, so
    // the feature stays off for this process (D3, deployment matrix).
    logHostUnreachable(logger, onceGate, admission.adapter);
    return disabledWiring(admission, detected);
  }

  const { clock, clearAll } = createTrackedClock(options.clock);
  let hostState: 'reachable' | 'unreachable' = 'unreachable';
  let nextProbeAt = 0;
  let probeInFlight: Promise<unknown> | null = null;
  /** FR-8: a sweep is owed after startup / an `unreachable → reachable` edge. */
  let sweepDue = false;

  const { probeHost } = options;
  const runProbe = async (): Promise<boolean> => {
    const wasReachable = hostState === 'reachable';
    const reachable = await probeHost(getDirectory());
    hostState = reachable ? 'reachable' : 'unreachable';
    nextProbeAt = clock.now() + HOST_REPROBE_INTERVAL_MS;
    // The startup probe counts as a transition too: `hostState` starts
    // unreachable, so a first success owes exactly one sweep.
    if (reachable && !wasReachable) sweepDue = true;
    return reachable;
  };

  const ensureReachable = async (): Promise<void> => {
    if (hostState === 'reachable') return;
    if (probeInFlight) {
      await probeInFlight;
      return;
    }
    if (clock.now() < nextProbeAt) return;
    probeInFlight = runProbe().finally(() => {
      probeInFlight = null;
    });
    await probeInFlight;
  };

  if (!(await runProbe())) {
    // A transient probe failure may recover; the first event retries at once.
    nextProbeAt = 0;
    logHostUnreachable(logger, onceGate, admission.adapter);
  }

  const adapterFactory: AdapterFactory =
    options.adapterFactory ?? createReusingAdapterFactory(loaded.multiplexer);
  const ownerPid = options.ownerPid ?? process.pid;
  const ports: ClientPorts = {
    clock,
    statusReader: options.statusReader,
    sessionListReader: options.sessionListReader,
    adapterFactory,
    resolveServerUrl: () =>
      hostState === 'reachable' ? { url: baseUrl } : { unreachable: true },
    resolveAnchoredTarget: () =>
      admission.adapter === null
        ? null
        : resolveAnchoredTarget(admission.adapter, env),
    resolvePaneTitle: (childSessionId) =>
      encodePaneTitle(ownerPid, childSessionId),
    onChildTracked: (childSessionId, childDirectory) =>
      rememberDirectory(knownDirectories, childSessionId, childDirectory),
  };

  const lifecycle = new PaneLifecycle(
    ports,
    {
      directory,
      displayedSessionId: options.getDisplayedSessionId?.() ?? null,
      adapter: admission.adapter,
      stableIdleMs: options.stableIdleMs ?? DEFAULT_STABLE_IDLE_MS,
      readiness: options.readiness ?? DEFAULT_READINESS,
      viewer: {
        viewerFlavor: options.viewerFlavor,
        viewerPassword: options.viewerPassword,
        viewerSurface: loaded.multiplexer.viewer ?? 'mini',
      },
      agents: loaded.multiplexer.agents,
    },
    logger,
  );

  // FR-8 sweep capability: narrow the admitted adapter at first use (the
  // adapter is also created per operation by the core; this instance is only
  // used for pane scanning/closing). An unavailable adapter is not cached, so
  // a later sweep can recover, matching the factory's policy.
  let sweepAdapterCache: SweepAdapter | null | undefined = options.sweepAdapter;
  const resolveSweepAdapter = (): SweepAdapter | null => {
    if (sweepAdapterCache !== undefined) return sweepAdapterCache;
    if (admission.adapter === null) return null;
    const adapter = asSweepAdapter(adapterFactory.create(admission.adapter));
    if (adapter) sweepAdapterCache = adapter;
    return adapter;
  };

  const isProcessAlive = options.isProcessAlive ?? defaultIsProcessAlive;
  const { isSessionTerminal } = options;

  /** Returns true when the pass completed (even with zero candidates). */
  const runSweep = async (): Promise<boolean> => {
    const adapter = resolveSweepAdapter();
    if (!adapter) return true;
    try {
      const stats = await sweepLeftoverPanes({
        adapter,
        isProcessAlive,
        isSessionTerminal,
        logger,
      });
      // A partial scan (some terminals could not be inspected) re-arms the
      // owed sweep exactly like a wholesale failure.
      return !(stats.scanFailed || stats.scanIncomplete);
    } catch {
      // Fail-soft: leftovers stay for the documented user fallback.
      return false;
    }
  };

  /**
   * FR-8 trigger: the leftover sweep runs once at startup and once per
   * `unreachable → reachable` transition, on the reconcile tick rather than
   * in the event path. The cmux discovery reads one launch argv per terminal;
   * repeating it every 30s x N terminals is wasteful. Crashes and reconnects
   * bound the number of runs instead. A failed or incomplete scan re-arms the
   * owed sweep so a later tick retries (a broken daemon costs at most one
   * scan per tick); a completed scan — including a clean empty one — is never
   * repeated.
   */
  const drainDueSweep = async (): Promise<void> => {
    if (!sweepDue || hostState !== 'reachable') return;
    sweepDue = false;
    if (!(await runSweep())) sweepDue = true;
  };

  let disposed = false;
  const unsubscribers: Array<() => void> = [];
  /** Child ids seen in this client's directory, for directory-less events. */
  const knownDirectories = new Map<string, string>();
  let displayedSession = options.getDisplayedSessionId?.() ?? null;
  let displayedDirectory = getDirectory();
  const updateDisplayed = (schedule = true): void => {
    const session = options.getDisplayedSessionId?.() ?? null;
    const directory = getDirectory();
    const changed =
      session !== displayedSession || directory !== displayedDirectory;
    displayedSession = session;
    displayedDirectory = directory;
    lifecycle.setDisplayedSession(session);
    lifecycle.setDisplayedDirectory(directory);
    // An in-flight pass queues exactly one rerun, which coalesces bursts.
    if (changed && schedule) void runReconcile();
  };

  const processProjectedEvent = async (
    projected: SessionLifecycleEvent,
  ): Promise<void> => {
    if (disposed) return;
    const displayedDirectory = getDirectory();
    const event = withDirectory(projected, knownDirectories, lifecycle);
    if (event.directory === displayedDirectory) {
      rememberDirectory(knownDirectories, event.sessionId, displayedDirectory);
    }
    updateDisplayed();

    await ensureReachable();
    if (disposed) return;
    if (hostState !== 'reachable') {
      logHostUnreachable(logger, onceGate, admission.adapter, event.sessionId);
      return;
    }
    await lifecycle.handleEvent(event);
  };

  try {
    unsubscribers.push(
      options.sessionEvents((event) => {
        void processProjectedEvent(event);
      }),
    );
  } catch {
    // Reconciliation can still discover children if subscription fails.
  }

  // FR-7 trigger: the bus has no reconnect signal, so reconcile runs once at
  // startup and then on a low-frequency cadence. Disposal clears the tracked
  // clock, stopping the chain.
  let reconcileHandle: ClockTimerHandle | null = null;
  let reconciling = false;
  let reconcileAgain = false;
  const scheduleReconcile = (): void => {
    if (disposed) return;
    reconcileHandle = clock.setTimeout(() => {
      reconcileHandle = null;
      void runReconcile();
    }, options.reconcileIntervalMs ?? RECONCILE_INTERVAL_MS);
  };
  const runReconcile = async (): Promise<void> => {
    if (disposed) return;
    if (reconciling) {
      reconcileAgain = true;
      return;
    }
    if (reconcileHandle !== null) clock.clearTimeout(reconcileHandle);
    reconcileHandle = null;
    reconciling = true;
    try {
      updateDisplayed(false);
      await ensureReachable();
      if (disposed) return;
      if (hostState === 'reachable') {
        // Visible panes first; the leftover sweep never gates them.
        await lifecycle.onReconnect();
        if (disposed) return;
        await drainDueSweep();
      }
    } finally {
      reconciling = false;
      if (!disposed) {
        if (reconcileAgain) {
          reconcileAgain = false;
          void runReconcile();
        } else scheduleReconcile();
      }
    }
  };
  const pollRoute = (): void => {
    if (disposed) return;
    updateDisplayed();
    clock.setTimeout(pollRoute, ROUTE_POLL_INTERVAL_MS);
  };
  clock.setTimeout(pollRoute, ROUTE_POLL_INTERVAL_MS);
  void runReconcile();

  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    for (const unsubscribe of unsubscribers.splice(0)) {
      try {
        unsubscribe();
      } catch {
        // Best-effort teardown.
      }
    }
    if (reconcileHandle !== null) {
      clock.clearTimeout(reconcileHandle);
      reconcileHandle = null;
    }
    clearAll();
    // The lifecycle closes tracked panes and self-closes any spawn that is
    // still in flight, so nothing can register a pane after this point.
    await lifecycle.dispose();
  };

  return {
    admission,
    detectedAdapter: detected,
    lifecycle,
    isHostReachable: () => hostState === 'reachable',
    dispose,
  };
}

function disabledWiring(
  admission: AdmissionDecision,
  detected: AdapterType | null,
): TuiPaneWiring {
  return {
    admission,
    detectedAdapter: detected,
    lifecycle: null,
    isHostReachable: () => false,
    dispose: async () => {},
  };
}

/**
 * Status/idle envelopes carry no directory (stage A evidence 1.1); for
 * children this client holds (or has seen) the directory is already known,
 * so the core's FR-3 condition (1) still sees a match. Unknown sessions stay
 * directory-less and the core ignores them (fail-closed).
 */
function withDirectory(
  event: SessionLifecycleEvent,
  knownDirectories: ReadonlyMap<string, string>,
  lifecycle: PaneLifecycle,
): SessionLifecycleEvent {
  if (event.directory !== undefined) return event;
  if (knownDirectories.has(event.sessionId)) {
    return { ...event, directory: knownDirectories.get(event.sessionId) };
  }
  const directory = lifecycle.directoryOf(event.sessionId);
  if (directory !== undefined) return { ...event, directory };
  return event;
}

/** Bounded memory: only this client's directory entries are remembered. */
function rememberDirectory(
  knownDirectories: Map<string, string>,
  sessionId: string,
  directory: string,
): void {
  if (knownDirectories.has(sessionId)) return;
  if (knownDirectories.size >= 256) {
    const oldest = knownDirectories.keys().next().value;
    if (oldest !== undefined) knownDirectories.delete(oldest);
  }
  knownDirectories.set(sessionId, directory);
}

function logAdmissionFailure(
  logger: DiagnosticLogger,
  onceGate: OnceGate,
  admission: AdmissionDecision,
  configured: AdapterType | undefined,
  detected: AdapterType | null,
): void {
  const reason = admission.reason;
  if (reason === null) return;
  const gateKey = admission.configInvalid
    ? 'admission:config-invalid'
    : `admission:${reason}`;
  if (!onceGate(gateKey)) return;
  if (admission.configInvalid) {
    logger.log(
      '[multiplexer] no pane: admission-unavailable (invalid config)',
      {
        event: DIAGNOSTIC_EVENT_NO_PANE,
        reason,
        configInvalid: true,
        detectedAdapter: detected,
      },
    );
    return;
  }
  if (reason === 'admission-mismatch') {
    logNoPane(logger, reason, {
      adapter: configured,
    });
    return;
  }
  logNoPane(logger, reason);
}

function logHostUnreachable(
  logger: DiagnosticLogger,
  onceGate: OnceGate,
  adapter: AdapterType | null,
  childSessionId?: string,
): void {
  if (!onceGate('host-unreachable')) return;
  logNoPane(logger, 'host-unreachable', {
    adapter: adapter ?? undefined,
    childSessionId,
  });
}

function createAdapterFromFactory(
  type: AdapterType,
  multiplexer: MultiplexerConfig,
): Multiplexer | null {
  try {
    return getMultiplexer({ ...multiplexer, type });
  } catch {
    return null;
  }
}

/**
 * Default adapter factory: one instance per adapter type for the lifetime of
 * the wiring. Adapters retain placement state (herdr's agent-area pane and
 * spawn mutex, tmux's pane-to-anchor map, kitty's applied
 * layout), so building a fresh instance per spawn/close would silently lose
 * it. A `null` (unavailable) result is not cached, so a temporarily
 * unavailable adapter can recover on a later call.
 *
 * The memoized instance is shared by the lifecycle core and the FR-8 sweep,
 * so a sweep close can run concurrently with a core spawn on one instance;
 * the adapters tolerate that (worst case a placement glitch), and serializing
 * them further would stall pane creation behind sweep scans.
 */
export function createReusingAdapterFactory(
  config: MultiplexerConfig,
): AdapterFactory {
  const instances = new Map<AdapterType, Multiplexer>();
  return {
    create: (type) => {
      const existing = instances.get(type);
      if (existing) return existing;
      const created = createAdapterFromFactory(type, config);
      if (created) instances.set(type, created);
      return created;
    },
  };
}

/** Wraps a clock so every pending core timer can be cleared on dispose. */
function createTrackedClock(base?: Clock): {
  clock: Clock;
  clearAll: () => void;
} {
  const source: Clock = base ?? {
    now: () => Date.now(),
    setTimeout: (handler, delayMs) => setTimeout(handler, delayMs),
    clearTimeout: (handle) => clearTimeout(handle),
  };
  const handles = new Set<ClockTimerHandle>();
  return {
    clock: {
      now: () => source.now(),
      setTimeout: (handler, delayMs) => {
        const handle = source.setTimeout(() => {
          handles.delete(handle);
          handler();
        }, delayMs);
        handles.add(handle);
        return handle;
      },
      clearTimeout: (handle) => {
        handles.delete(handle);
        source.clearTimeout(handle);
      },
    },
    clearAll: () => {
      for (const handle of handles) source.clearTimeout(handle);
      handles.clear();
    },
  };
}

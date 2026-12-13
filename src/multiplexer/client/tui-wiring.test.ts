/**
 * Unit tests for the TUI host wiring (task 3.6): admission three variants,
 * embedded-mode fail-closed, event projection with directory extraction,
 * host probes and dispose cleanup.
 *
 * The wiring imports no TUI rendering code, so these tests run headless.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  type MultiplexerConfig,
  MultiplexerConfigSchema,
} from '../../config/schema';
import type { Multiplexer, PaneResult, PaneSpawnOptions } from '../types';
import {
  createOnceGate,
  DIAGNOSTIC_EVENT_PANE_CREATED,
  type DiagnosticLogger,
  type OnceGate,
} from './diagnostics';
import { encodePaneTitle } from './pane-title';
import type { Clock, ClockTimerHandle } from './ports';
import type { SweepAdapter, SweepPane } from './sweep';
import { defaultIsProcessAlive } from './sweep';
import {
  createReusingAdapterFactory,
  createTuiPaneWiring,
  decideAdmission,
  detectClientAdapter,
  EMBEDDED_HOST_BASE_URL,
  type LoadedPaneConfig,
  loadPaneConfig,
  resolveAnchoredTarget,
  type TuiPaneWiring,
} from './tui-wiring';
import type { AdapterType, SessionLifecycleEvent } from './types';
import { subscribeV2SessionEvents } from './v2-host';

const DIRECTORY = '/project';
const PARENT = 'parent-1';
const CHILD = 'child-1';
const SERVER_URL = 'http://127.0.0.1:4321';
const PANE_ID = '%7';

interface LogEntry {
  message: string;
  data?: unknown;
}

class CapturingLogger implements DiagnosticLogger {
  readonly entries: LogEntry[] = [];

  log(message: string, data?: unknown): void {
    this.entries.push({ message, data });
  }

  /** Every `NoPaneReason` recorded through the structured diagnostics. */
  reasons(): string[] {
    return this.entries
      .map((entry) => (entry.data as { reason?: unknown } | undefined)?.reason)
      .filter((reason): reason is string => typeof reason === 'string');
  }

  events(): string[] {
    return this.entries
      .map((entry) => (entry.data as { event?: unknown } | undefined)?.event)
      .filter((event): event is string => typeof event === 'string');
  }
}

class FakeClock implements Clock {
  private current = 0;
  private nextId = 1;
  private readonly timers = new Map<
    number,
    { due: number; handler: () => void }
  >();

  now(): number {
    return this.current;
  }

  setTimeout(handler: () => void, delayMs: number): ClockTimerHandle {
    const id = this.nextId;
    this.nextId += 1;
    this.timers.set(id, { due: this.current + Math.max(0, delayMs), handler });
    return id;
  }

  clearTimeout(handle: ClockTimerHandle): void {
    this.timers.delete(handle as number);
  }

  advance(milliseconds: number): void {
    this.current += milliseconds;
    const due = [...this.timers.entries()]
      .filter(([, timer]) => timer.due <= this.current)
      .sort((a, b) => a[1].due - b[1].due);
    for (const [id, timer] of due) {
      if (!this.timers.has(id)) continue;
      this.timers.delete(id);
      timer.handler();
    }
  }

  get pendingTimers(): number {
    return this.timers.size;
  }
}

class FakeEventBus {
  private handler?: (event: SessionLifecycleEvent) => void;
  subscribe(handler: (event: SessionLifecycleEvent) => void) {
    this.handler = handler;
    return () => {
      this.handler = undefined;
    };
  }
  emit(event: SessionLifecycleEvent) {
    this.handler?.(event);
  }
  listenerCount() {
    return this.handler ? 1 : 0;
  }
}

class FakeAdapter implements Multiplexer {
  readonly spawns: Array<{
    sessionId: string;
    description: string;
    serverUrl: string;
    directory: string;
    parentSessionId?: string;
    subagentType?: string;
    viewerFlavor?: string;
    viewerPassword?: string;
    viewerSurface?: PaneSpawnOptions['viewerSurface'];
  }> = [];
  readonly closes: string[] = [];
  /** FR-8 sweep capability: panes this fake multiplexer reports. */
  panes: SweepPane[] = [];
  spawnResult: PaneResult = { success: true, paneId: PANE_ID };

  constructor(readonly type: AdapterType) {}

  async listPanesWithTitles(): Promise<SweepPane[]> {
    return [...this.panes];
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }

  isInsideSession(): boolean {
    return true;
  }

  async spawnPane(
    sessionId: string,
    description: string,
    serverUrl: string,
    directory: string,
    options?: PaneSpawnOptions,
  ): Promise<PaneResult> {
    this.spawns.push({
      sessionId,
      description,
      serverUrl,
      directory,
      parentSessionId: options?.parentSessionId,
      subagentType: options?.subagentType,
      viewerFlavor: options?.viewerFlavor,
      viewerPassword: options?.viewerPassword,
      viewerSurface: options?.viewerSurface,
    });
    return this.spawnResult;
  }

  async closePane(paneId: string): Promise<boolean> {
    this.closes.push(paneId);
    return true;
  }
}

type FakeSessionGetResult = 'found' | 'notfound' | 'error';

interface FakeClientState {
  baseUrl?: string;
  statuses: Record<string, { type: 'busy' | 'idle' | 'retry' }>;
  statusCalls: string[];
  sessions: Array<{
    id: string;
    parentID?: string;
    agent?: string;
    title?: string;
  }>;
  listCalls: string[];
  /** `session.get` outcomes for the FR-8 terminal probe. */
  getResults: Record<string, FakeSessionGetResult>;
  getCalls: string[];
}

function createClientState(
  overrides: Partial<FakeClientState> = {},
): FakeClientState {
  return {
    baseUrl: SERVER_URL,
    statuses: { [CHILD]: { type: 'busy' } },
    statusCalls: [],
    sessions: [],
    listCalls: [],
    getResults: {},
    getCalls: [],
    ...overrides,
  };
}

function defaultConfig(
  type: MultiplexerConfig['type'] = 'auto',
): LoadedPaneConfig {
  return {
    multiplexer: {
      type,
      layout: 'main-vertical',
      main_pane_size: 60,
      agents: ['*'],
    },
    invalid: false,
  };
}

function createdEvent(
  sessionId = CHILD,
  parentSessionId = PARENT,
  directory = DIRECTORY,
  agent?: string,
) {
  return {
    kind: 'created',
    sessionId,
    parentSessionId,
    directory,
    subagentType: agent,
  } as const;
}
function deletedEvent(sessionId = CHILD, directory = DIRECTORY) {
  return { kind: 'deleted', sessionId, directory } as const;
}
function statusEvent(
  sessionId = CHILD,
  status: 'busy' | 'retry' | 'idle' = 'busy',
) {
  return { kind: 'status', sessionId, status } as const;
}
function idleEvent(sessionId = CHILD) {
  return { kind: 'idle', sessionId } as const;
}

/** Lets queued async event handling settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
}

interface Harness {
  wiring: TuiPaneWiring;
  logger: CapturingLogger;
  bus: FakeEventBus;
  clock: FakeClock;
  state: FakeClientState;
  adapters: Map<AdapterType, FakeAdapter>;
  createdTypes: AdapterType[];
}

async function createHarness(
  options: {
    config?: LoadedPaneConfig;
    loadConfig?: (directory: string) => LoadedPaneConfig;
    env?: Record<string, string | undefined>;
    state?: FakeClientState;
    onceGate?: OnceGate;
    ownerPid?: number;
    reconcileIntervalMs?: number;
    sweepPanes?: SweepPane[];
    sweepAdapter?: SweepAdapter | null;
    isProcessAlive?: (pid: number) => boolean;
    isSessionTerminal?: (childSessionId: string) => Promise<boolean>;
    getDisplayedSessionId?: () => string | null | undefined;
    getDirectory?: () => string;
    /** v2 seam: inject a projected event feed. */
    sessionEvents?: (
      handler: (event: SessionLifecycleEvent) => void,
    ) => () => void;
    /** v2 seam: pre-resolved base URL. */
    baseUrl?: string;
    /** v2 seam: host reachability probe. */
    probeHost?: (directory: string) => Promise<boolean>;
    /** v2 seam: viewer command flavor + password forwarded to adapters. */
    viewers?: {
      flavor: 'v2-shared' | 'v2-remote';
      password?: string;
    };
  } = {},
): Promise<Harness> {
  const state = options.state ?? createClientState();
  const logger = new CapturingLogger();
  const bus = new FakeEventBus();
  const clock = new FakeClock();
  const adapters = new Map<AdapterType, FakeAdapter>();
  const createdTypes: AdapterType[] = [];
  // Pre-seed the tmux adapter so startup sweeps see panes injected by tests.
  const seeded = new FakeAdapter('tmux');
  seeded.panes = options.sweepPanes ?? [];
  adapters.set('tmux', seeded);
  const recorded = new Set<AdapterType>();
  const adapterFactory = {
    create: (type: AdapterType): Multiplexer => {
      if (!recorded.has(type)) {
        recorded.add(type);
        createdTypes.push(type);
      }
      const existing = adapters.get(type);
      if (existing) return existing;
      const adapter = new FakeAdapter(type);
      adapters.set(type, adapter);
      return adapter;
    },
  };

  const wiring = await createTuiPaneWiring({
    directory: DIRECTORY,
    getDisplayedSessionId: options.getDisplayedSessionId ?? (() => PARENT),
    getDirectory: options.getDirectory,
    sessionEvents:
      options.sessionEvents ?? ((handler) => bus.subscribe(handler)),
    env: options.env ?? { TMUX_PANE: '%1' },
    baseUrl: options.baseUrl ?? state.baseUrl,
    probeHost: options.probeHost ?? (async () => true),
    statusReader: {
      async readStatus(directory) {
        state.statusCalls.push(directory);
        return {
          statuses: new Map(
            Object.entries(state.statuses).map(
              ([id, status]) => [id, status.type] as const,
            ),
          ),
        };
      },
    },
    sessionListReader: {
      async listSessions(directory, parentID) {
        state.listCalls.push(directory);
        return {
          sessions: state.sessions
            .filter((s) => s.parentID === parentID)
            .map((s) => ({ sessionId: s.id, subagentType: s.agent })),
        };
      },
    },
    ...(options.viewers === undefined
      ? {}
      : {
          viewerFlavor: options.viewers.flavor,
          ...(options.viewers.password === undefined
            ? {}
            : { viewerPassword: options.viewers.password }),
        }),
    loadConfig:
      options.loadConfig ?? (() => options.config ?? defaultConfig('auto')),
    adapterFactory,
    logger,
    onceGate: options.onceGate ?? createOnceGate(),
    clock,
    initLogging: () => {},
    stableIdleMs: 40,
    readiness: { maxAttempts: 3, retryDelayMs: 1 },
    ownerPid: options.ownerPid,
    reconcileIntervalMs: options.reconcileIntervalMs,
    sweepAdapter: options.sweepAdapter,
    isProcessAlive: options.isProcessAlive,
    isSessionTerminal:
      options.isSessionTerminal ??
      (async (id) => {
        state.getCalls.push(id);
        return (state.getResults[id] ?? 'notfound') === 'notfound';
      }),
  });

  return { wiring, logger, bus, clock, state, adapters, createdTypes };
}

test('pane viewers do not start pane lifecycle wiring', async () => {
  const h = await createHarness({
    env: { TMUX_PANE: '%1', OH_MY_OPENCODE_SLIM_PANE_VIEWER: '1' },
  });
  expect(h.wiring.lifecycle).toBeNull();
  expect(h.bus.listenerCount()).toBe(0);
  expect(h.clock.pendingTimers).toBe(0);
  await h.wiring.dispose();
});

/**
 * v2 host seams: the v2 adapter feeds already-projected events and supplies
 * the authenticated probe/URL.
 *
 * Idle-edge composition was calibrated against a live 2.0.18 tmux host
 * (2026-09-29): `execution.*` terminal states + `session.idle` drive the
 * stable-idle close; see the projector doc in `v2-host.ts` for the evidence
 * path. Re-check on host updates.
 */
function createV2EventFeed(): {
  data: { on: (type: string, handler: (event: unknown) => void) => () => void };
  emit: (type: string, payload: unknown) => void;
  unsubscribed: string[];
} {
  const handlers = new Map<string, (event: unknown) => void>();
  const unsubscribed: string[] = [];
  return {
    data: {
      on: (type, handler) => {
        handlers.set(type, handler);
        return () => {
          unsubscribed.push(type);
        };
      },
    },
    emit: (type, payload) => {
      handlers.get(type)?.(payload);
    },
    unsubscribed,
  };
}

function v2Created(
  childSessionId = CHILD,
  directory = DIRECTORY,
  agent?: string,
): unknown {
  return {
    data: {
      sessionID: childSessionId,
      parentID: PARENT,
      ...(agent === undefined ? {} : { agent }),
    },
    location: { directory },
  };
}

function v2Execution(sessionId = CHILD): unknown {
  return { data: { sessionID: sessionId } };
}

describe('v2 host seams (FR-2/FR-3)', () => {
  test('defaults viewer to mini on v2 hosts', async () => {
    const feed = createV2EventFeed();
    const h = await createHarness({
      config: {
        multiplexer: MultiplexerConfigSchema.parse({ type: 'auto' }),
        invalid: false,
      },
      sessionEvents: (handler) => subscribeV2SessionEvents(feed.data, handler),
      viewers: { flavor: 'v2-shared' },
    });
    feed.emit('session.created', v2Created());
    await flush();
    expect(h.adapters.get('tmux')?.spawns[0]?.viewerSurface).toBe('mini');
    await h.wiring.dispose();
  });

  test('explicit tui viewer overrides the v2 default', async () => {
    const feed = createV2EventFeed();
    const h = await createHarness({
      config: {
        multiplexer: MultiplexerConfigSchema.parse({
          type: 'auto',
          viewer: 'tui',
        }),
        invalid: false,
      },
      sessionEvents: (handler) => subscribeV2SessionEvents(feed.data, handler),
      viewers: { flavor: 'v2-remote' },
    });
    feed.emit('session.created', v2Created());
    await flush();
    expect(h.adapters.get('tmux')?.spawns[0]?.viewerSurface).toBe('tui');
    await h.wiring.dispose();
  });

  test('v2 created events open panes and directory-less execution events stay attributed', async () => {
    const feed = createV2EventFeed();
    const h = await createHarness({
      baseUrl: SERVER_URL,
      sessionEvents: (handler) => subscribeV2SessionEvents(feed.data, handler),
    });

    feed.emit('session.created', v2Created(CHILD, DIRECTORY, 'oracle'));
    await flush();

    const adapter = h.adapters.get('tmux');
    expect(adapter?.spawns).toHaveLength(1);
    expect(adapter?.spawns[0]?.parentSessionId).toBe(PARENT);
    expect(adapter?.spawns[0]?.subagentType).toBe('oracle');

    // Stable-idle close, then rebuild from a location-less busy edge: the
    // directory comes from the record made at `session.created`.
    h.state.statuses[CHILD] = { type: 'idle' };
    feed.emit('session.execution.succeeded', v2Execution());
    await flush();
    h.clock.advance(40);
    await flush();
    expect(adapter?.closes).toEqual([PANE_ID]);

    h.state.statuses[CHILD] = { type: 'busy' };
    feed.emit('session.execution.started', v2Execution());
    await flush();
    expect(adapter?.spawns).toHaveLength(2);
    expect(adapter?.spawns[1]?.subagentType).toBe('oracle');

    await h.wiring.dispose();
  });

  test('v2 events from another location never create panes', async () => {
    const feed = createV2EventFeed();
    const h = await createHarness({
      baseUrl: SERVER_URL,
      sessionEvents: (handler) => subscribeV2SessionEvents(feed.data, handler),
    });

    feed.emit('session.created', v2Created(CHILD, '/elsewhere'));
    await flush();
    expect(h.adapters.get('tmux')?.spawns).toEqual([]);

    await h.wiring.dispose();
  });

  test('an unreachable v2 probe records host-unreachable without spawning', async () => {
    const feed = createV2EventFeed();
    const h = await createHarness({
      baseUrl: SERVER_URL,
      probeHost: async () => false,
      sessionEvents: (handler) => subscribeV2SessionEvents(feed.data, handler),
    });

    feed.emit('session.created', v2Created());
    await flush();
    expect(h.adapters.get('tmux')?.spawns).toEqual([]);
    expect(h.logger.reasons()).toContain('host-unreachable');

    await h.wiring.dispose();
  });

  test('the wiring hands the viewer flavor and password to the adapter', async () => {
    const feed = createV2EventFeed();
    const h = await createHarness({
      baseUrl: SERVER_URL,
      sessionEvents: (handler) => subscribeV2SessionEvents(feed.data, handler),
      viewers: { flavor: 'v2-remote', password: 'pw-1' },
    });

    feed.emit('session.created', v2Created());
    await flush();
    expect(h.adapters.get('tmux')?.spawns[0]?.viewerFlavor).toBe('v2-remote');
    expect(h.adapters.get('tmux')?.spawns[0]?.viewerPassword).toBe('pw-1');

    await h.wiring.dispose();
  });

  test('feed disposal releases every v2 subscription', async () => {
    const feed = createV2EventFeed();
    const h = await createHarness({
      baseUrl: SERVER_URL,
      sessionEvents: (handler) => subscribeV2SessionEvents(feed.data, handler),
    });
    await h.wiring.dispose();
    expect(feed.unsubscribed).toHaveLength(7);
  });
});

describe('client adapter detection (FR-9)', () => {
  test('detects each adapter from its client-local signal', () => {
    expect(detectClientAdapter({})).toBeNull();
    expect(detectClientAdapter({ TMUX_PANE: '%1' })).toBe('tmux');
    expect(detectClientAdapter({ ZELLIJ_PANE_ID: '3' })).toBe('zellij');
    expect(detectClientAdapter({ HERDR_PANE_ID: 'wP:p4' })).toBe('herdr');
    expect(detectClientAdapter({ HC_TERMINAL_ID: 't7' })).toBe('herdr');
    expect(detectClientAdapter({ REX_SESSION: 's1', REX_BLOCK: 'b1' })).toBe(
      'rex',
    );
    expect(detectClientAdapter({ REX_SESSION: 's1' })).toBeNull();
    expect(detectClientAdapter({ REX_BLOCK: 'b1' })).toBeNull();
    expect(detectClientAdapter({ KITTY_WINDOW_ID: '4' })).toBe('kitty');
    expect(detectClientAdapter({ WEZTERM_PANE: '7' })).toBe('wezterm');
    expect(detectClientAdapter({ ORCA_TERMINAL_HANDLE: 'pane-1' })).toBe(
      'orca',
    );
    expect(detectClientAdapter({ CMUX_TUI_SOCKET: '/tmp/cmux.sock' })).toBe(
      'cmux-tui',
    );
    expect(detectClientAdapter({ CMUX_MUX_SOCKET: '/tmp/cmux.sock' })).toBe(
      'cmux-tui',
    );
  });

  test('prefers tmux and zellij nested inside wezterm', () => {
    expect(detectClientAdapter({ WEZTERM_PANE: '7', TMUX_PANE: '%1' })).toBe(
      'tmux',
    );
    expect(
      detectClientAdapter({ WEZTERM_PANE: '7', ZELLIJ_PANE_ID: '3' }),
    ).toBe('zellij');
  });

  test('prefers tmux and zellij nested inside an orca terminal', () => {
    expect(
      detectClientAdapter({ ORCA_TERMINAL_HANDLE: 'pane-1', TMUX_PANE: '%1' }),
    ).toBe('tmux');
    expect(
      detectClientAdapter({
        ORCA_TERMINAL_HANDLE: 'pane-1',
        ZELLIJ_PANE_ID: '3',
      }),
    ).toBe('zellij');
  });

  test('prefers nested tmux and zellij over Rex, and Rex over kitty', () => {
    expect(
      detectClientAdapter({
        REX_SESSION: 's1',
        REX_BLOCK: 'b1',
        KITTY_WINDOW_ID: '4',
      }),
    ).toBe('rex');
    expect(
      detectClientAdapter({
        REX_SESSION: 's1',
        REX_BLOCK: 'b1',
        TMUX_PANE: '%1',
      }),
    ).toBe('tmux');
    expect(
      detectClientAdapter({
        REX_SESSION: 's1',
        REX_BLOCK: 'b1',
        ZELLIJ_PANE_ID: '3',
      }),
    ).toBe('zellij');
    expect(
      detectClientAdapter({
        REX_SESSION: 's1',
        REX_BLOCK: 'b1',
        HERDR_PANE_ID: 'wP:p4',
      }),
    ).toBe('herdr');
  });

  test('prefers wezterm over orca when both host handles are present', () => {
    expect(
      detectClientAdapter({
        ORCA_TERMINAL_HANDLE: 'pane-1',
        WEZTERM_PANE: '7',
      }),
    ).toBe('wezterm');
  });

  test('prefers the cmux signal over a nested tmux pane', () => {
    expect(
      detectClientAdapter({ CMUX_TUI_SOCKET: '/s', TMUX_PANE: '%1' }),
    ).toBe('cmux-tui');
  });
});

describe('admission decision (FR-9)', () => {
  test('none disables panes without consulting the environment', () => {
    expect(decideAdmission('none', 'tmux')).toMatchObject({
      enabled: false,
      adapter: null,
      reason: 'admission-none',
    });
  });

  test('explicit adapter requires a matching client environment', () => {
    expect(decideAdmission('zellij', 'tmux')).toMatchObject({
      enabled: false,
      reason: 'admission-mismatch',
    });
    expect(decideAdmission('tmux', 'tmux')).toMatchObject({
      enabled: true,
      adapter: 'tmux',
    });
  });

  test('auto uses the detected adapter and fails without one', () => {
    expect(decideAdmission('auto', 'kitty')).toMatchObject({
      enabled: true,
      adapter: 'kitty',
    });
    expect(decideAdmission('auto', null)).toMatchObject({
      enabled: false,
      reason: 'admission-unavailable',
    });
  });

  test('invalid config forces the feature off', () => {
    expect(decideAdmission('auto', 'tmux', true)).toMatchObject({
      enabled: false,
      reason: 'admission-unavailable',
      configInvalid: true,
    });
  });
});

describe('project config reading (FR-12)', () => {
  let originalEnv: typeof process.env;
  let configHome: string;

  beforeEach(() => {
    originalEnv = { ...process.env };
    delete process.env.OPENCODE_CONFIG_DIR;
    configHome = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-pane-config-'));
    process.env.XDG_CONFIG_HOME = configHome;
  });

  afterEach(() => {
    fs.rmSync(configHome, { recursive: true, force: true });
    process.env = originalEnv;
  });

  function writeProjectConfig(root: string, content: string): string {
    const projectDir = path.join(root, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'oh-my-opencode-slim.json'), content);
    return projectDir;
  }

  test('reads multiplexer type/layout/main_pane_size from the project config', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-pane-project-'));
    try {
      const projectDir = writeProjectConfig(
        root,
        JSON.stringify({
          multiplexer: { type: 'tmux', layout: 'tiled', main_pane_size: 70 },
        }),
      );

      const loaded = loadPaneConfig(projectDir);

      expect(loaded.invalid).toBe(false);
      expect(loaded.multiplexer).toEqual({
        type: 'tmux',
        layout: 'tiled',
        main_pane_size: 70,
        equalize_panes: true,
        agents: ['*'],
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('invalid project config forces admission off with one diagnostic', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-pane-project-'));
    try {
      const projectDir = writeProjectConfig(root, '{ not json');
      const h = await createHarness({
        loadConfig: () => loadPaneConfig(projectDir),
      });

      expect(h.wiring.admission).toMatchObject({
        enabled: false,
        configInvalid: true,
      });
      expect(h.logger.reasons()).toEqual(['admission-unavailable']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('TUI pane wiring admission variants', () => {
  test('type:none creates no pane and logs one admission-none diagnostic', async () => {
    const h = await createHarness({ config: defaultConfig('none') });

    expect(h.wiring.admission).toMatchObject({
      enabled: false,
      reason: 'admission-none',
    });
    expect(h.wiring.lifecycle).toBeNull();

    h.bus.emit(createdEvent());
    await flush();

    expect(h.createdTypes).toEqual([]);
    expect(h.bus.listenerCount()).toBe(0);
    expect(h.logger.reasons()).toEqual(['admission-none']);
  });

  test('explicit zellij in a tmux client: no pane and exactly one diagnostic', async () => {
    const h = await createHarness({ config: defaultConfig('zellij') });

    expect(h.wiring.admission).toMatchObject({
      enabled: false,
      reason: 'admission-mismatch',
    });
    h.bus.emit(createdEvent());
    h.bus.emit(createdEvent('child-2'));
    await flush();

    expect(h.createdTypes).toEqual([]);
    expect(h.logger.reasons()).toEqual(['admission-mismatch']);
    const context = h.logger.entries[0]?.data as { adapter?: string };
    expect(context.adapter).toBe('zellij');
  });

  test('explicit orca in an orca client: admitted and the pane is created', async () => {
    const env = { ORCA_TERMINAL_HANDLE: 'pane-1', TERM_PROGRAM: 'Orca' };
    const h = await createHarness({ env, config: defaultConfig('orca') });

    expect(h.wiring.admission).toMatchObject({
      enabled: true,
      adapter: 'orca',
    });
    h.bus.emit(createdEvent());
    await flush();

    expect(h.createdTypes).toEqual(['orca']);
    expect(h.adapters.get('orca')?.spawns).toHaveLength(1);
    await h.wiring.dispose();
  });

  test('explicit rex in a Rex client is admitted and creates the pane', async () => {
    const h = await createHarness({
      env: { REX_SESSION: 'session-1', REX_BLOCK: 'block-1' },
      config: defaultConfig('rex'),
    });

    expect(h.wiring.admission).toMatchObject({ enabled: true, adapter: 'rex' });
    expect(
      resolveAnchoredTarget('rex', {
        REX_SESSION: 'session-1',
        REX_BLOCK: 'block-1',
      }),
    ).toBe('block-1');
    h.bus.emit(createdEvent());
    await flush();
    expect(h.createdTypes).toEqual(['rex']);
    expect(h.adapters.get('rex')?.spawns).toHaveLength(1);
    await h.wiring.dispose();
  });

  test('auto admission does not treat a partial Rex environment as a multiplexer', async () => {
    const h = await createHarness({ env: { REX_SESSION: 'session-1' } });

    expect(h.wiring.admission).toMatchObject({
      enabled: false,
      reason: 'admission-unavailable',
    });
    expect(h.createdTypes).toEqual([]);
    await h.wiring.dispose();
  });

  test('explicit zellij in an orca client: no pane and one diagnostic', async () => {
    const env = { ORCA_TERMINAL_HANDLE: 'pane-1', TERM_PROGRAM: 'Orca' };
    const h = await createHarness({ env, config: defaultConfig('zellij') });

    expect(h.wiring.admission).toMatchObject({
      enabled: false,
      reason: 'admission-mismatch',
    });
    h.bus.emit(createdEvent());
    await flush();

    expect(h.createdTypes).toEqual([]);
    expect(h.logger.reasons()).toEqual(['admission-mismatch']);
    await h.wiring.dispose();
  });

  test('auto in tmux creates the pane through the client-local adapter', async () => {
    const h = await createHarness();

    expect(h.wiring.admission).toMatchObject({
      enabled: true,
      adapter: 'tmux',
    });

    h.bus.emit(createdEvent());
    await flush();

    const adapter = h.adapters.get('tmux');
    expect(h.createdTypes).toEqual(['tmux']);
    expect(adapter?.spawns).toHaveLength(1);
    expect(adapter?.spawns[0]).toMatchObject({
      sessionId: CHILD,
      serverUrl: SERVER_URL,
      directory: DIRECTORY,
    });
    expect(h.wiring.lifecycle?.getPane(CHILD)).toMatchObject({
      childSessionId: CHILD,
      parentSessionId: PARENT,
      adapter: 'tmux',
      anchoredTarget: '%1',
    });
    expect(h.state.statusCalls).toContain(DIRECTORY);
    expect(h.logger.reasons()).toEqual([]);
    expect(h.logger.events()).toContain(DIAGNOSTIC_EVENT_PANE_CREATED);
  });

  test('invalid config disables panes with one structured diagnostic', async () => {
    const h = await createHarness({
      config: { ...defaultConfig('auto'), invalid: true },
    });

    expect(h.wiring.admission).toMatchObject({
      enabled: false,
      configInvalid: true,
    });
    h.bus.emit(createdEvent());
    await flush();

    expect(h.createdTypes).toEqual([]);
    const noPane = h.logger.entries.filter(
      (entry) =>
        (entry.data as { event?: string })?.event === 'multiplexer.no-pane',
    );
    expect(noPane).toHaveLength(1);
    expect(noPane[0]?.data).toMatchObject({
      reason: 'admission-unavailable',
      configInvalid: true,
    });
  });

  test('admission diagnostics stay once per process across wirings', async () => {
    const onceGate = createOnceGate();
    const first = await createHarness({
      config: defaultConfig('zellij'),
      onceGate,
    });
    const second = await createHarness({
      config: defaultConfig('zellij'),
      onceGate,
    });

    expect(first.logger.reasons()).toEqual(['admission-mismatch']);
    expect(second.logger.reasons()).toEqual([]);
  });
});

describe('embedded host fail-closed (D3)', () => {
  test('sentinel baseUrl: no pane, no probe, exactly one host-unreachable diagnostic', async () => {
    const urls: string[] = [];
    const h = await createHarness({
      baseUrl: EMBEDDED_HOST_BASE_URL,
      probeHost: async (directory) => {
        urls.push(directory);
        return true;
      },
    });

    expect(h.wiring.admission).toMatchObject({
      enabled: true,
      adapter: 'tmux',
    });
    expect(h.wiring.lifecycle).toBeNull();
    expect(h.wiring.isHostReachable()).toBe(false);

    h.bus.emit(createdEvent());
    h.bus.emit(createdEvent('child-2'));
    await flush();

    expect(urls).toEqual([]);
    expect(h.createdTypes).toEqual([]);
    expect(h.bus.listenerCount()).toBe(0);
    expect(h.logger.reasons()).toEqual(['host-unreachable']);
  });

  test('missing host URL fails closed', async () => {
    const h = await createHarness({
      state: createClientState({ baseUrl: undefined }),
    });

    expect(h.wiring.lifecycle).toBeNull();
    expect(h.wiring.isHostReachable()).toBe(false);
    expect(h.logger.reasons()).toEqual(['host-unreachable']);
  });

  test('probe failure disables panes but recovers on a later event', async () => {
    let reachable = false;
    const state = createClientState();
    const h = await createHarness({
      state,
      probeHost: async () => reachable,
    });

    expect(h.wiring.lifecycle).not.toBeNull();
    expect(h.wiring.isHostReachable()).toBe(false);
    expect(h.logger.reasons()).toEqual(['host-unreachable']);

    h.bus.emit(createdEvent());
    await flush();
    expect(h.createdTypes).toEqual([]);

    reachable = true;
    h.clock.advance(5_000);
    h.bus.emit(createdEvent());
    await flush();

    expect(h.wiring.isHostReachable()).toBe(true);
    expect(h.createdTypes).toEqual(['tmux']);
    expect(h.logger.reasons().filter((r) => r === 'host-unreachable')).toEqual([
      'host-unreachable',
    ]);
  });
});

describe('event handling and dispose', () => {
  test('uses a new route directory for a created event before the reconcile tick', async () => {
    let directory = DIRECTORY;
    let parent = PARENT;
    const h = await createHarness({
      getDirectory: () => directory,
      getDisplayedSessionId: () => parent,
    });
    directory = '/session-project-b';
    parent = 'parent-b';
    h.bus.emit(createdEvent('child-b', parent, directory));
    h.state.statuses['child-b'] = { type: 'busy' };
    await flush();
    expect(h.adapters.get('tmux')?.spawns.at(-1)?.directory).toBe(directory);
    expect(h.adapters.get('tmux')?.spawns.at(-1)?.parentSessionId).toBe(parent);
    await h.wiring.dispose();
  });
  test('a TUI launched in A creates panes for the displayed session in B', async () => {
    const displayedDirectory = '/session-project-b';
    const state = createClientState({
      statuses: { [CHILD]: { type: 'busy' } },
    });
    const h = await createHarness({
      state,
      getDirectory: () => displayedDirectory,
    });
    h.bus.emit(createdEvent(CHILD, PARENT, displayedDirectory));
    await flush();
    expect(h.adapters.get('tmux')?.spawns.at(-1)?.directory).toBe(
      displayedDirectory,
    );
    expect(state.statusCalls).toContain(displayedDirectory);
    await h.wiring.dispose();
  });

  test('a pane from A still closes after switching the displayed session to B', async () => {
    let displayedDirectory = DIRECTORY;
    const h = await createHarness({ getDirectory: () => displayedDirectory });
    h.bus.emit(createdEvent());
    await flush();
    displayedDirectory = '/session-project-b';
    h.state.statuses[CHILD] = { type: 'idle' };
    h.bus.emit(idleEvent());
    await flush();
    h.clock.advance(40);
    await flush();
    expect(h.adapters.get('tmux')?.closes).toEqual([PANE_ID]);
    expect(h.state.statusCalls.at(-1)).toBe(DIRECTORY);
    await h.wiring.dispose();
  });

  test('directory-less idle reaches a held pane and closes it on stable idle', async () => {
    const h = await createHarness();
    h.bus.emit(createdEvent());
    await flush();

    const adapter = h.adapters.get('tmux');
    expect(h.wiring.lifecycle?.getPane(CHILD)).toBeDefined();

    h.state.statuses[CHILD] = { type: 'idle' };
    h.bus.emit(idleEvent());
    await flush();
    h.clock.advance(40);
    await flush();

    expect(adapter?.closes).toEqual([PANE_ID]);
    expect(h.wiring.lifecycle?.getPane(CHILD)).toBeUndefined();
  });

  test('events from another directory never create panes', async () => {
    const h = await createHarness();
    h.bus.emit(createdEvent(CHILD, PARENT, '/elsewhere'));
    await flush();

    expect(h.adapters.get('tmux')?.spawns).toEqual([]);
    expect(h.wiring.lifecycle?.getPane(CHILD)).toBeUndefined();
  });

  test('dispose unsubscribes, stops timers and closes owned panes', async () => {
    const h = await createHarness();
    h.bus.emit(createdEvent());
    await flush();

    const adapter = h.adapters.get('tmux');
    expect(h.bus.listenerCount()).toBe(1);

    h.state.statuses[CHILD] = { type: 'idle' };
    h.bus.emit(idleEvent());
    await flush();

    await h.wiring.dispose();

    expect(h.bus.listenerCount()).toBe(0);
    expect(adapter?.closes).toEqual([PANE_ID]);
    expect(h.clock.pendingTimers).toBe(0);

    await h.wiring.dispose();
    expect(adapter?.closes).toEqual([PANE_ID]);

    h.bus.emit(createdEvent('child-late'));
    await flush();
    expect(adapter?.spawns).toHaveLength(1);
  });
});

describe('pane title encoding at spawn (FR-8)', () => {
  test('spawns carry the encoded owner pid + child session id', async () => {
    const h = await createHarness({ ownerPid: 4242 });
    h.bus.emit(createdEvent());
    await flush();

    const adapter = h.adapters.get('tmux');
    expect(adapter?.spawns).toHaveLength(1);
    expect(adapter?.spawns[0]?.description).toBe(`omosc:4242:${CHILD}`);
  });

  test('the created event subagent type reaches the spawn options (3.5)', async () => {
    const h = await createHarness({ ownerPid: 4242 });
    h.bus.emit(createdEvent(CHILD, PARENT, DIRECTORY, 'oracle'));
    await flush();

    const spawn = h.adapters.get('tmux')?.spawns[0];
    expect(spawn?.subagentType).toBe('oracle');
    // The core never folds the type into the encoded description: adapters
    // that need a display name compute it from the options.
    expect(spawn?.description).toBe(`omosc:4242:${CHILD}`);
  });

  test('multiplexer.agents filters panes end to end', async () => {
    const state = createClientState({
      statuses: {
        [CHILD]: { type: 'busy' },
        child2: { type: 'busy' },
      },
    });
    const h = await createHarness({
      state,
      config: {
        multiplexer: {
          type: 'tmux',
          layout: 'main-vertical',
          main_pane_size: 60,
          agents: ['*', '!explorer'],
        },
        invalid: false,
      },
    });

    h.bus.emit(createdEvent(CHILD, PARENT, DIRECTORY, 'explorer'));
    await flush();
    expect(h.adapters.get('tmux')?.spawns).toHaveLength(0);

    h.bus.emit(createdEvent('child2', PARENT, DIRECTORY, 'oracle'));
    await flush();
    expect(h.adapters.get('tmux')?.spawns).toHaveLength(1);
    expect(h.adapters.get('tmux')?.spawns[0]?.subagentType).toBe('oracle');
  });

  test('all four non-cmux adapters receive the byte-identical encoding (3.8)', async () => {
    const cases: Array<[AdapterType, Record<string, string>]> = [
      ['tmux', { TMUX_PANE: '%1' }],
      ['zellij', { ZELLIJ_PANE_ID: '3' }],
      ['herdr', { HERDR_PANE_ID: 'wP:p4' }],
      ['kitty', { KITTY_WINDOW_ID: '4' }],
    ];
    for (const [type, env] of cases) {
      const h = await createHarness({
        env,
        config: defaultConfig(type),
        ownerPid: 4242,
      });
      h.bus.emit(createdEvent(CHILD, PARENT, DIRECTORY, 'oracle'));
      await flush();

      const spawns = h.adapters.get(type)?.spawns ?? [];
      expect(spawns).toHaveLength(1);
      expect(spawns[0]?.description).toBe(`omosc:4242:${CHILD}`);
    }
  });

  test('the default owner pid is this client process, matching the sweep probe', async () => {
    const h = await createHarness(); // no ownerPid override
    h.bus.emit(createdEvent());
    await flush();

    // The encoded owner pid is the process running the sweep's default
    // liveness probe, so an owner that crashed reads as dead.
    expect(h.adapters.get('tmux')?.spawns[0]?.description).toBe(
      `omosc:${process.pid}:${CHILD}`,
    );
    expect(defaultIsProcessAlive(process.pid)).toBe(true);
  });
});

describe('default adapter factory', () => {
  test('reuses one adapter instance per type', () => {
    const factory = createReusingAdapterFactory(
      defaultConfig('tmux').multiplexer,
    );

    const first = factory.create('tmux');
    const second = factory.create('tmux');

    expect(first).not.toBeNull();
    expect(second).toBe(first);
  });
});

describe('FR-7 reconcile trigger', () => {
  test('route changes backfill on the route poll without another delay', async () => {
    let displayed = 'other-parent';
    const state = createClientState({
      sessions: [{ id: CHILD, parentID: PARENT }],
    });
    const h = await createHarness({
      state,
      getDisplayedSessionId: () => displayed,
    });
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
    expect(h.adapters.get('tmux')?.spawns).toHaveLength(0);
    displayed = PARENT;
    h.clock.advance(250);
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
    expect(
      h.adapters.get('tmux')?.spawns.map((spawn) => spawn.sessionId),
    ).toEqual([CHILD]);
    await h.wiring.dispose();
    expect(h.clock.pendingTimers).toBe(0);
  });

  test('a reconcile tick reads the current displayed session directory', async () => {
    let displayedDirectory = DIRECTORY;
    let displayedSession = PARENT;
    const state = createClientState();
    const h = await createHarness({
      state,
      getDirectory: () => displayedDirectory,
      getDisplayedSessionId: () => displayedSession,
    });
    await flush();
    displayedDirectory = '/session-project-b';
    displayedSession = 'parent-b';
    state.sessions = [{ id: 'child-b', parentID: displayedSession }];
    state.statuses['child-b'] = { type: 'busy' };
    h.clock.advance(30_000);
    await flush();
    expect(state.listCalls.at(-1)).toBe(displayedDirectory);
    expect(state.statusCalls.at(-1)).toBe(displayedDirectory);
    expect(h.adapters.get('tmux')?.spawns.at(-1)?.directory).toBe(
      displayedDirectory,
    );
    await h.wiring.dispose();
  });

  test('a backfilled idle child receives a directory-less resume event', async () => {
    const state = createClientState({
      statuses: {},
      sessions: [{ id: CHILD, parentID: PARENT }],
    });
    const h = await createHarness({ state });
    await flush();
    expect(h.adapters.get('tmux')?.spawns).toHaveLength(0);
    state.statuses[CHILD] = { type: 'busy' };
    h.bus.emit(statusEvent());
    await flush();
    expect(h.adapters.get('tmux')?.spawns).toHaveLength(1);
    await h.wiring.dispose();
  });

  test('reconciles once at startup and again on the periodic cadence', async () => {
    const h = await createHarness({ reconcileIntervalMs: 30_000 });
    await flush();

    expect(h.state.listCalls).toHaveLength(1);

    h.clock.advance(30_000);
    await flush();
    expect(h.state.listCalls).toHaveLength(2);

    h.clock.advance(30_000);
    await flush();
    expect(h.state.listCalls).toHaveLength(3);
  });

  test('reconcile re-reads the displayed session before diffing children', async () => {
    let displayed: string | null = PARENT;
    const h = await createHarness({
      reconcileIntervalMs: 30_000,
      getDisplayedSessionId: () => displayed,
    });
    h.bus.emit(createdEvent());
    await flush();
    expect(h.adapters.get('tmux')?.spawns).toHaveLength(1);

    // The original child stays under its parent while a different child is
    // active in the newly displayed conversation.
    h.state.sessions = [
      { id: CHILD, parentID: PARENT },
      { id: 'child-2', parentID: 'parent-2' },
    ];
    h.state.statuses['child-2'] = { type: 'busy' };
    displayed = 'parent-2';
    h.clock.advance(30_000);
    await flush();

    // The old parent's live child remains held while the new parent backfills.
    expect(h.adapters.get('tmux')?.closes).toHaveLength(0);
    expect(h.wiring.lifecycle.getPane(CHILD)).toBeDefined();
    expect(h.wiring.lifecycle.getPane('child-2')).toBeDefined();
  });

  test('a backfilled child is remembered for a later rebuild', async () => {
    const state = createClientState({
      sessions: [{ id: CHILD, parentID: PARENT }],
    });
    const h = await createHarness({ state, reconcileIntervalMs: 30_000 });
    await flush();
    // No created event ever announced the child; reconcile backfilled it.
    expect(h.adapters.get('tmux')?.spawns).toHaveLength(1);

    // Idle-close the backfilled pane through a directory-less idle event.
    state.statuses[CHILD] = { type: 'idle' };
    h.bus.emit(idleEvent());
    await flush();
    h.clock.advance(40);
    await flush();
    expect(h.adapters.get('tmux')?.closes).toHaveLength(1);

    // A later directory-less busy status must still find the child and rebuild.
    state.statuses[CHILD] = { type: 'busy' };
    h.bus.emit(statusEvent(CHILD, 'busy'));
    await flush();

    expect(h.adapters.get('tmux')?.spawns).toHaveLength(2);
  });

  test('backfilled idle watch survives directory-cache eviction', async () => {
    const state = createClientState({
      statuses: { [CHILD]: { type: 'idle' } },
      sessions: [{ id: CHILD, parentID: PARENT }],
    });
    const h = await createHarness({ state });
    await flush();
    for (let i = 0; i < 256; i += 1) {
      h.bus.emit(createdEvent(`other-${i}`, 'other-parent'));
    }
    await flush();
    state.statuses[CHILD] = { type: 'busy' };
    h.bus.emit(statusEvent(CHILD, 'busy'));
    await flush();
    expect(h.adapters.get('tmux')?.spawns).toHaveLength(1);
    await h.wiring.dispose();
  });

  test('backfill keeps the agent field from the session list (3.4)', async () => {
    const state = createClientState({
      sessions: [{ id: CHILD, parentID: PARENT, agent: 'explorer' }],
    });
    const h = await createHarness({ state, reconcileIntervalMs: 30_000 });
    await flush();

    // No created event ever announced the child; the startup reconcile
    // backfilled it from the list, which carried the agent field.
    expect(h.adapters.get('tmux')?.spawns).toHaveLength(1);
    expect(h.adapters.get('tmux')?.spawns[0]?.subagentType).toBe('explorer');
    expect(h.adapters.get('tmux')?.spawns[0]?.description).toBe(
      `omosc:${process.pid}:${CHILD}`,
    );
  });

  test('dispose stops the reconcile chain', async () => {
    const h = await createHarness({ reconcileIntervalMs: 30_000 });
    await flush();
    const calls = h.state.listCalls.length;

    await h.wiring.dispose();
    h.clock.advance(120_000);
    await flush();

    expect(h.state.listCalls).toHaveLength(calls);
  });

  test('reconcile is skipped while the host is unreachable', async () => {
    let reachable = false;
    const state = createClientState();
    const h = await createHarness({
      state,
      probeHost: async () => reachable,
      reconcileIntervalMs: 30_000,
    });
    await flush();
    expect(h.state.listCalls).toEqual([]);

    reachable = true;
    h.clock.advance(30_000);
    await flush();
    expect(h.state.listCalls).toHaveLength(1);
  });
});

describe('FR-8 leftover sweep', () => {
  test('startup backfill is not blocked by a pending leftover sweep', async () => {
    let releaseSweep: () => void = () => {};
    const sweepAdapter: SweepAdapter = {
      async listPanesWithTitles() {
        await new Promise<void>((resolve) => {
          releaseSweep = resolve;
        });
        return [];
      },
      async closePane() {
        return true;
      },
    };
    const state = createClientState({
      sessions: [{ id: CHILD, parentID: PARENT }],
    });
    const h = await createHarness({ state, sweepAdapter });
    try {
      await flush();
      expect(
        h.adapters.get('tmux')?.spawns.map((spawn) => spawn.sessionId),
      ).toEqual([CHILD]);
    } finally {
      releaseSweep();
      await flush();
      await h.wiring.dispose();
    }
  });

  test('a pending recovery sweep cannot reorder created then deleted into a ghost pane', async () => {
    let reachable = false;
    let releaseSweep: () => void = () => {};
    const sweepAdapter: SweepAdapter = {
      async listPanesWithTitles() {
        await new Promise<void>((resolve) => {
          releaseSweep = resolve;
        });
        return [];
      },
      async closePane() {
        return true;
      },
    };
    const state = createClientState();
    const h = await createHarness({
      state,
      probeHost: async () => reachable,
      sweepAdapter,
    });
    await flush();
    reachable = true;
    h.clock.advance(5_000);
    h.bus.emit(createdEvent());
    await flush();
    h.bus.emit(deletedEvent());
    await flush();
    releaseSweep();
    await flush();
    expect(h.adapters.get('tmux')?.spawns).toHaveLength(1);
    expect(h.adapters.get('tmux')?.closes).toEqual([PANE_ID]);
    expect(h.wiring.lifecycle?.getPane(CHILD)).toBeUndefined();
    await h.wiring.dispose();
  });

  test('startup sweep closes only dead-owner terminal leftovers', async () => {
    const state = createClientState({
      getResults: { ses_gone: 'notfound', ses_alive: 'found' },
    });
    const h = await createHarness({
      state,
      ownerPid: 1000,
      isProcessAlive: (pid) => pid !== 999,
      sweepPanes: [
        {
          paneId: 'pane-dead-terminal',
          title: encodePaneTitle(999, 'ses_gone'),
        },
        { paneId: 'pane-live-owner', title: encodePaneTitle(1000, 'ses_gone') },
        {
          paneId: 'pane-active-child',
          title: encodePaneTitle(999, 'ses_alive'),
        },
        { paneId: 'pane-user', title: 'user-title' },
        { paneId: 'pane-malformed', title: 'omosc:not-a-pid:ses_gone' },
      ],
    });
    await flush();

    expect(h.adapters.get('tmux')?.closes).toEqual(['pane-dead-terminal']);
    // Only dead-owner encoded panes reach the terminal probe, in list order.
    expect(state.getCalls).toEqual(['ses_gone', 'ses_alive']);
  });

  test('the sweep closes confirmed missing sessions and preserves failed lookups', async () => {
    const state = createClientState({
      getResults: {
        ses_deleted: 'notfound',
        ses_alive: 'found',
        ses_error: 'error',
      },
    });
    const h = await createHarness({
      state,
      ownerPid: 1000,
      isProcessAlive: (pid) => pid !== 999,
      sweepPanes: [
        { paneId: 'pane-deleted', title: encodePaneTitle(999, 'ses_deleted') },
        { paneId: 'pane-alive', title: encodePaneTitle(999, 'ses_alive') },
        { paneId: 'pane-error', title: encodePaneTitle(999, 'ses_error') },
      ],
    });
    await flush();

    expect(h.adapters.get('tmux')?.closes).toEqual(['pane-deleted']);
    expect(state.getCalls).toEqual(['ses_deleted', 'ses_alive', 'ses_error']);
  });

  test('the periodic tick never sweeps; only startup and transitions do (4.7)', async () => {
    const state = createClientState({ getResults: { ses_gone: 'notfound' } });
    const h = await createHarness({
      state,
      ownerPid: 1000,
      isProcessAlive: (pid) => pid !== 999,
      reconcileIntervalMs: 30_000,
    });
    await flush();
    expect(h.adapters.get('tmux')?.closes).toEqual([]);

    // A leftover appears after startup; the 30s ticks must not scan for it.
    h.adapters.get('tmux')?.panes.push({
      paneId: 'pane-late',
      title: encodePaneTitle(999, 'ses_gone'),
    });
    h.clock.advance(30_000);
    await flush();
    h.clock.advance(30_000);
    await flush();

    expect(h.adapters.get('tmux')?.closes).toEqual([]);
    expect(state.getCalls).toEqual([]);
  });

  test('sweeps once on an unreachable→reachable transition (4.7)', async () => {
    let reachable = false;
    const state = createClientState({
      getResults: { ses_gone: 'notfound' },
      sessions: [{ id: CHILD, parentID: PARENT }],
    });
    const h = await createHarness({
      state,
      probeHost: async () => reachable,
      ownerPid: 1000,
      isProcessAlive: (pid) => pid !== 999,
      reconcileIntervalMs: 30_000,
    });
    h.adapters.get('tmux')?.panes.push({
      paneId: 'pane-leftover',
      title: encodePaneTitle(999, 'ses_gone'),
    });
    await flush();
    expect(h.adapters.get('tmux')?.closes).toEqual([]);

    // The event observes recovery, but only the next reconcile tick drains
    // the owed sweep; the event itself must not wait behind a terminal scan.
    reachable = true;
    h.clock.advance(5_000);
    h.bus.emit(createdEvent());
    await flush();
    expect(h.adapters.get('tmux')?.closes).toEqual([]);
    h.clock.advance(30_000);
    await flush();
    expect(h.adapters.get('tmux')?.closes).toEqual(['pane-leftover']);

    // Later ticks reconcile but never sweep again.
    h.adapters.get('tmux')?.panes.push({
      paneId: 'pane-later',
      title: encodePaneTitle(999, 'ses_gone'),
    });
    h.clock.advance(30_000);
    await flush();
    expect(h.adapters.get('tmux')?.closes).toEqual(['pane-leftover']);
  });

  test('an unavailable sweep capability leaves panes to the user fallback', async () => {
    const h = await createHarness({ sweepAdapter: null });
    h.adapters.get('tmux')?.panes.push({
      paneId: 'pane-leftover',
      title: encodePaneTitle(999, 'ses_gone'),
    });
    await flush();

    expect(h.adapters.get('tmux')?.closes).toEqual([]);
  });

  test('a clean empty scan counts as done and is not retried', async () => {
    let scans = 0;
    const adapter: SweepAdapter = {
      async listPanesWithTitles() {
        scans += 1;
        return [];
      },
      async closePane() {
        return true;
      },
    };
    const h = await createHarness({
      sweepAdapter: adapter,
      reconcileIntervalMs: 30_000,
    });
    await flush();
    expect(scans).toBe(1);

    h.clock.advance(30_000);
    await flush();
    h.clock.advance(30_000);
    await flush();
    expect(scans).toBe(1);
  });

  test('a failed scan re-arms the owed sweep and a later tick retries', async () => {
    let fail = true;
    let scans = 0;
    const closed: string[] = [];
    const adapter: SweepAdapter = {
      async listPanesWithTitles() {
        scans += 1;
        if (fail) throw new Error('cmux terminal list failed');
        return [
          { paneId: 'term-leftover', title: encodePaneTitle(999, 'ses_gone') },
        ];
      },
      async closePane(paneId: string) {
        closed.push(paneId);
        return true;
      },
    };
    const state = createClientState({ getResults: { ses_gone: 'notfound' } });
    const h = await createHarness({
      state,
      sweepAdapter: adapter,
      ownerPid: 1000,
      isProcessAlive: (pid) => pid !== 999,
      reconcileIntervalMs: 30_000,
    });
    await flush();
    // The startup sweep failed; it stays owed instead of being consumed.
    expect(scans).toBe(1);
    expect(closed).toEqual([]);

    fail = false;
    h.clock.advance(30_000);
    await flush();
    expect(scans).toBe(2);
    expect(closed).toEqual(['term-leftover']);

    // The successful retry is never repeated.
    h.clock.advance(30_000);
    await flush();
    expect(scans).toBe(2);
  });

  test('an incomplete scan re-arms the owed sweep and still closes what it found', async () => {
    let incomplete = true;
    let scans = 0;
    const closed: string[] = [];
    const adapter: SweepAdapter = {
      async listPanesWithTitles() {
        scans += 1;
        const panes =
          closed.length > 0
            ? []
            : [
                {
                  paneId: 'term-leftover',
                  title: encodePaneTitle(999, 'ses_gone'),
                },
              ];
        return incomplete ? { panes, incomplete: true } : panes;
      },
      async closePane(paneId: string) {
        closed.push(paneId);
        return true;
      },
    };
    const state = createClientState({ getResults: { ses_gone: 'notfound' } });
    const h = await createHarness({
      state,
      sweepAdapter: adapter,
      ownerPid: 1000,
      isProcessAlive: (pid) => pid !== 999,
      reconcileIntervalMs: 30_000,
    });
    await flush();
    // The candidate discovered before the uninspectable terminal is closed,
    // and the pass stays owed for a retry.
    expect(scans).toBe(1);
    expect(closed).toEqual(['term-leftover']);

    incomplete = false;
    h.clock.advance(30_000);
    await flush();
    expect(scans).toBe(2);
    expect(closed).toEqual(['term-leftover']);

    // The completed retry is never repeated.
    h.clock.advance(30_000);
    await flush();
    expect(scans).toBe(2);
  });
});

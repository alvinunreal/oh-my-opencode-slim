import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { RGBA, TextAttributes } from '@opentui/core';
import { createElement, insert, setProp, testRender } from '@opentui/solid';
import { createSignal } from 'solid-js';
import sidebarFrameGolden from './sidebar-frame-golden.json';
import type { ModelNamesCache } from './tui';
import {
  applyRemoteAgentModels,
  buildPresetRow,
  compareAliasNumeric,
  createSerializedRefresh,
  createSidebarInteraction,
  fetchRemoteAgentRegistry,
  getActiveSidebarAgentNames,
  getContrastForeground,
  getSidebarActivityIndicator,
  getSidebarAgentNames,
  getSidebarAgentTargets,
  getSidebarReusableTargets,
  hydrateModelNames,
  hydrateRemoteModels,
  isRefreshCurrent,
  makeRouteNavigator,
  overlaySelectedRootModel,
  paneWiringOptions,
  readConfigState,
  reconcileAgentModels,
  renderSidebar,
  resolveHoverBackground,
  resolveSelectedRootModel,
  resolveTuiPaneDirectory,
  retainEqualModelNames,
  STATUS_DOT_GLYPH,
  STATUS_STOPPED_GLYPH,
  selectionGuard,
  shortSessionID,
  sidebarSiblingAnnotation,
  sidebarTargetLabel,
  splitSidebarModelId,
  default as tuiPlugin,
} from './tui';
import type { HostSessionInfo } from './tui-host-sessions';
import {
  getKillAllTargets,
  killAllRunningSubagents,
  killAllSummaryMessage,
} from './tui-kill';
import {
  getTuiStatePath,
  readTuiSnapshot,
  recordTuiAgentActivity,
  recordTuiAgentModels,
  recordTuiSessionParent,
  resolveTuiSnapshotRoot,
  TUI_SESSION_PARENTS_MAX,
  type TuiSnapshot,
  updateSnapshot,
} from './tui-state';
import { SESSION_ABORT_TIMEOUT_MS } from './utils/session';
import { createTimerHarness, tick } from './utils/test-timers';

const ACTIVITY_FRAME_PATTERN = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/;

describe('TUI multiplexer directory scope', () => {
  test('uses the displayed session directory when launch scope differs', () => {
    expect(
      resolveTuiPaneDirectory({
        route: {
          current: { name: 'session', params: { sessionID: 'ses_project' } },
        },
        state: {
          path: { directory: '/home/user' },
          session: {
            get: () => ({ directory: '/home/user/project' }),
          },
        },
      }),
    ).toBe('/home/user/project');
  });

  test('falls back to the TUI directory when session metadata is unavailable', () => {
    expect(
      resolveTuiPaneDirectory({
        route: {
          current: { name: 'session', params: { sessionID: 'ses_missing' } },
        },
        state: {
          path: { directory: '/home/user/project' },
          session: { get: () => undefined },
        },
      }),
    ).toBe('/home/user/project');
  });

  test('passes route-derived directory and session getters to pane wiring', () => {
    const api = {
      route: { current: { name: 'session', params: { sessionID: 'a' } } },
      state: {
        path: { directory: '/launch' },
        session: { get: (id: string) => ({ directory: `/sessions/${id}` }) },
      },
    };
    const options = paneWiringOptions(api);
    expect(options.directory).toBe('/sessions/a');
    expect(options.getDirectory()).toBe('/sessions/a');
    expect(options.getDisplayedSessionId()).toBe('a');
    api.route.current.params.sessionID = 'b';
    expect(options.getDirectory()).toBe('/sessions/b');
    expect(options.getDisplayedSessionId()).toBe('b');
  });
});

// v1 only: both hosts run createSidebarRuntime; v1 is the host that
// rendered after disposal before the runtime was shared.

function createSnapshot(overrides: Partial<TuiSnapshot> = {}): TuiSnapshot {
  return {
    version: 1,
    updatedAt: 0,
    agentModels: {},
    agentVariants: {},
    agentDisplayNames: {},
    activeSessions: {},
    activityPids: {},
    sessionParents: {},
    sessionDetails: {},
    reusableByAgent: {},
    reusableOwners: {},
    ...overrides,
  };
}

describe('resolveSelectedRootModel', () => {
  const selection = {
    providerID: 'opencode-go',
    modelID: 'gemini-x',
    variant: 'high',
  };

  test('root orchestrator session yields the picker model', () => {
    expect(
      resolveSelectedRootModel({
        route: { type: 'session', sessionID: 'root-a' },
        sessionInfo: { agent: 'orchestrator' },
        selected: selection,
      }),
    ).toEqual({ model: 'opencode-go/gemini-x', variant: 'high' });
  });

  test('agent-less root session (host default shape) still yields it', () => {
    expect(
      resolveSelectedRootModel({
        route: { type: 'session', sessionID: 'root-a' },
        sessionInfo: {},
        selected: { providerID: 'zai-coding-plan', modelID: 'glm-5.3' },
      }),
    ).toEqual({ model: 'zai-coding-plan/glm-5.3' });
  });

  test('child session (parentID) is not overlaid', () => {
    expect(
      resolveSelectedRootModel({
        route: { type: 'session', sessionID: 'child-1' },
        sessionInfo: { parentID: 'root-a', agent: 'explorer' },
        selected: selection,
      }),
    ).toBeUndefined();
  });

  test('home screen has no session to speak for', () => {
    expect(
      resolveSelectedRootModel({
        route: { type: 'home' },
        sessionInfo: { agent: 'orchestrator' },
        selected: selection,
      }),
    ).toBeUndefined();
  });

  test('root session under another primary agent is not overlaid', () => {
    expect(
      resolveSelectedRootModel({
        route: { type: 'session', sessionID: 'root-b' },
        sessionInfo: { agent: 'general' },
        selected: selection,
      }),
    ).toBeUndefined();
  });

  test('root session under the orchestrator displayName identity yields it', () => {
    expect(
      resolveSelectedRootModel({
        route: { type: 'session', sessionID: 'root-a' },
        sessionInfo: { agent: 'reasoner' },
        selected: selection,
        agentDisplayNames: { orchestrator: 'reasoner' },
      }),
    ).toEqual({ model: 'opencode-go/gemini-x', variant: 'high' });
  });

  test('root session under an unrelated displayName is not overlaid', () => {
    expect(
      resolveSelectedRootModel({
        route: { type: 'session', sessionID: 'root-b' },
        sessionInfo: { agent: 'advisor' },
        selected: selection,
        agentDisplayNames: { orchestrator: 'reasoner' },
      }),
    ).toBeUndefined();
  });

  test('without the identity map only the canonical orchestrator name passes', () => {
    expect(
      resolveSelectedRootModel({
        route: { type: 'session', sessionID: 'root-a' },
        sessionInfo: { agent: 'reasoner' },
        selected: selection,
      }),
    ).toBeUndefined();
  });

  test('missing optional host APIs degrade to no overlay', () => {
    expect(
      resolveSelectedRootModel({
        route: { type: 'session', sessionID: 'root-a' },
        sessionInfo: undefined, // data.session.get absent
        selected: undefined, // ui.model.current absent
      }),
    ).toBeUndefined();
  });

  test('malformed selection payload is rejected', () => {
    expect(
      resolveSelectedRootModel({
        route: { type: 'session', sessionID: 'root-a' },
        sessionInfo: { agent: 'orchestrator' },
        selected: { providerID: 42, modelID: 'gemini-x' },
      }),
    ).toBeUndefined();
  });
});

describe('overlaySelectedRootModel', () => {
  test('overlays the live selection onto the orchestrator row', () => {
    const snapshot = createSnapshot({
      agentModels: { orchestrator: 'zai-coding-plan/glm-5.3' },
      agentVariants: { orchestrator: 'max' },
    });
    const overlay = overlaySelectedRootModel(snapshot, {
      model: 'opencode-go/gemini-4-argon-contributor',
      variant: 'high',
    });
    expect(overlay.agentModels.orchestrator).toBe(
      'opencode-go/gemini-4-argon-contributor',
    );
    expect(overlay.agentVariants.orchestrator).toBe('high');
    // Clone-on-write: the input snapshot stays untouched.
    expect(snapshot.agentModels.orchestrator).toBe('zai-coding-plan/glm-5.3');
    expect(snapshot.agentVariants.orchestrator).toBe('max');
  });

  test('clears the variant when the selection has none', () => {
    const snapshot = createSnapshot({
      agentModels: { orchestrator: 'zai-coding-plan/glm-5.3' },
      agentVariants: { orchestrator: 'max' },
    });
    const overlay = overlaySelectedRootModel(snapshot, {
      model: 'zai-coding-plan/glm-5.3',
    });
    expect(overlay.agentModels.orchestrator).toBe('zai-coding-plan/glm-5.3');
    expect(overlay.agentVariants.orchestrator).toBeUndefined();
  });

  test('returns the same reference when nothing changes', () => {
    const snapshot = createSnapshot({
      agentModels: { orchestrator: 'openai/gpt-6' },
      agentVariants: { orchestrator: 'high' },
    });
    expect(overlaySelectedRootModel(snapshot, undefined)).toBe(snapshot);
    expect(
      overlaySelectedRootModel(snapshot, {
        model: 'openai/gpt-6',
        variant: 'high',
      }),
    ).toBe(snapshot);
  });

  test('no overlay without an orchestrator row', () => {
    const snapshot = createSnapshot({
      agentModels: { explorer: 'openai/gpt-6' },
    });
    expect(overlaySelectedRootModel(snapshot, { model: 'openai/gpt-6' })).toBe(
      snapshot,
    );
  });
});

describe('tui sidebar agents', () => {
  test('scopes active agents to the visible conversation (#1147)', () => {
    const snapshot = createSnapshot({
      activeSessions: { 'c1-oracle': 'oracle', 'c2-fixer': 'fixer' },
      sessionParents: { 'c1-oracle': 'conv-1', 'c2-fixer': 'conv-2' },
    });

    expect(getActiveSidebarAgentNames(snapshot, 'conv-1')).toEqual(
      new Set(['oracle']),
    );
    expect(getActiveSidebarAgentNames(snapshot, 'conv-2')).toEqual(
      new Set(['fixer']),
    );
    // Home route: no visible conversation, keep the union.
    expect(getActiveSidebarAgentNames(snapshot)).toEqual(
      new Set(['oracle', 'fixer']),
    );
  });

  test('navigating into a child route keeps its own spinner visible', () => {
    const snapshot = createSnapshot({
      activeSessions: { 'child-a': 'oracle' },
      sessionParents: { 'child-a': 'root-a' },
    });

    // Route points at the child; it must resolve to its root before
    // filtering, otherwise its own spinner disappears (#1147).
    expect(getActiveSidebarAgentNames(snapshot, 'child-a')).toEqual(
      new Set(['oracle']),
    );
    expect(getActiveSidebarAgentNames(snapshot, 'root-a')).toEqual(
      new Set(['oracle']),
    );
  });

  test('hides disabled agents when models are persisted explicitly', () => {
    const agentNames = getSidebarAgentNames(
      createSnapshot({
        agentModels: {
          explorer: 'openai/gpt-6-luna',
          fixer: 'openai/gpt-6-luna',
        },
      }),
    );

    expect(agentNames).toEqual(['explorer', 'fixer']);
    expect(agentNames).not.toContain('observer');
  });

  test('hides council agents from persisted snapshot models (#1672)', () => {
    const agentNames = getSidebarAgentNames(
      createSnapshot({
        agentModels: {
          oracle: 'openai/gpt-6',
          council: 'openai/gpt-6',
          councillor: 'openai/gpt-6',
          'councillor-alpha': 'openai/gpt-6',
          'councillor-beta': 'anthropic/claude-x',
          explorer: 'openai/gpt-6-luna',
        },
      }),
    );

    // Ordinary agents keep their snapshot order; council surfaces never show.
    expect(agentNames).toEqual(['oracle', 'explorer']);
  });

  test('council-only snapshot models fall back to the default agent list (#1672)', () => {
    const agentNames = getSidebarAgentNames(
      createSnapshot({
        agentModels: {
          council: 'openai/gpt-6',
          'councillor-alpha': 'openai/gpt-6',
        },
      }),
    );

    expect(agentNames).toContain('explorer');
    expect(agentNames).toContain('fixer');
    expect(agentNames).not.toContain('council');
    expect(agentNames).not.toContain('councillor');
    expect(agentNames).not.toContain('councillor-alpha');
  });

  test('sidebarShowHiddenAgents reveals persisted council models (#1672)', () => {
    const agentNames = getSidebarAgentNames(
      createSnapshot({
        agentModels: {
          oracle: 'openai/gpt-6',
          council: 'openai/gpt-6',
          councillor: 'openai/gpt-6',
          'councillor-alpha': 'anthropic/claude-x',
          'councillor-beta': 'openai/gpt-6',
          explorer: 'openai/gpt-6-luna',
        },
      }),
      true,
    );

    // Snapshot order is preserved; the opt-in only stops the name filter.
    expect(agentNames).toEqual([
      'oracle',
      'council',
      'councillor',
      'councillor-alpha',
      'councillor-beta',
      'explorer',
    ]);
  });

  test('sidebarShowHiddenAgents fallback keeps disabled agents hidden', () => {
    const agentNames = getSidebarAgentNames(createSnapshot({}), true);

    expect(agentNames).toContain('council');
    expect(agentNames).toContain('councillor');
    expect(agentNames).not.toContain('observer');
  });

  test('fills empty snapshot models from the v1 host agent list (#1133)', async () => {
    const seen: unknown[] = [];
    const client = {
      app: {
        async agents(input?: unknown) {
          seen.push(input);
          return {
            data: [
              {
                name: 'explorer',
                model: { providerID: 'openai', modelID: 'gpt-6-luna' },
              },
              {
                name: 'fixer',
                model: { providerID: 'openai', modelID: 'gpt-6' },
              },
              { name: 'unrelated', model: { providerID: 'x', modelID: 'y' } },
              { name: 'oracle' },
            ],
          };
        },
      },
    };

    const remote = await fetchRemoteAgentRegistry(client, '/tmp/project');
    expect(seen).toEqual([{ directory: '/tmp/project' }]);
    expect(remote.models).toEqual({
      explorer: 'openai/gpt-6-luna',
      fixer: 'openai/gpt-6',
      unrelated: 'x/y',
    });
    expect(remote.names).toEqual(['explorer', 'fixer', 'unrelated', 'oracle']);

    const merged = applyRemoteAgentModels(
      createSnapshot({ agentModels: { explorer: 'local/model' } }),
      remote.models,
    );
    expect(merged.agentModels).toEqual({
      explorer: 'local/model',
      fixer: 'openai/gpt-6',
    });
  });

  test('fills models from the v2 agent.list contract (#1133)', async () => {
    const seen: unknown[] = [];
    const client = {
      agent: {
        async list(input?: unknown) {
          seen.push(input);
          return {
            data: {
              data: [
                {
                  id: 'explorer',
                  model: { providerID: 'openai', id: 'gpt-6-luna' },
                },
                {
                  id: 'fixer',
                  model: { providerID: 'openai', id: 'gpt-6' },
                },
                { id: 'unrelated', model: { providerID: 'x', id: 'y' } },
                { id: 'oracle' },
              ],
            },
          };
        },
      },
    };

    const remote = await fetchRemoteAgentRegistry(client, '/srv/project');
    expect(seen).toEqual([{ location: { directory: '/srv/project' } }]);
    expect(remote.models).toEqual({
      explorer: 'openai/gpt-6-luna',
      fixer: 'openai/gpt-6',
      unrelated: 'x/y',
    });
  });

  test('fills models from nested v2.agent.list (#1133)', async () => {
    const seen: unknown[] = [];
    const client = {
      v2: {
        agent: {
          async list(input?: unknown) {
            seen.push(input);
            return {
              data: {
                location: { directory: '/srv/project' },
                data: [
                  {
                    id: 'explorer',
                    model: { providerID: 'openai', id: 'gpt-6-luna' },
                  },
                ],
              },
            };
          },
        },
      },
    };

    const remote = await fetchRemoteAgentRegistry(client, '/srv/project');
    expect(seen).toEqual([{ location: { directory: '/srv/project' } }]);
    expect(remote.models).toEqual({ explorer: 'openai/gpt-6-luna' });
  });

  test('keeps dynamic Council seats from the remote list for the sidebar opt-in (#1672)', async () => {
    const client = {
      agent: {
        async list() {
          return {
            data: {
              data: [
                {
                  id: 'explorer',
                  model: { providerID: 'openai', id: 'gpt-6-luna' },
                },
                {
                  id: 'council',
                  model: { providerID: 'openai', id: 'gpt-6' },
                },
                {
                  id: 'councillor-alpha',
                  model: { providerID: 'anthropic', id: 'claude-x' },
                },
                { id: 'unrelated', model: { providerID: 'x', id: 'y' } },
              ],
            },
          };
        },
      },
    };

    const remote = await fetchRemoteAgentRegistry(client, '/srv/project');
    expect(remote.models).toEqual({
      explorer: 'openai/gpt-6-luna',
      council: 'openai/gpt-6',
      'councillor-alpha': 'anthropic/claude-x',
      unrelated: 'x/y',
    });
    // Both reads retain custom identities, but unqualified foreign agents
    // must not gain a sidebar row just because their models are available.
    expect(remote.names).toContain('unrelated');

    const snapshot = applyRemoteAgentModels(createSnapshot({}), remote.models);
    expect(getSidebarAgentNames(snapshot)).toEqual(['explorer']);
    expect(getSidebarAgentNames(snapshot, true)).toEqual([
      'explorer',
      'council',
      'councillor-alpha',
    ]);
  });

  test('remote model fetch is a no-op without a host client', async () => {
    expect(await fetchRemoteAgentRegistry(undefined, '/tmp/project')).toEqual({
      models: {},
      names: [],
    });
    expect(applyRemoteAgentModels(createSnapshot({}), {}).agentModels).toEqual(
      {},
    );
  });

  test('prunes a renamed agent without adopting unqualified custom rows (#1943)', () => {
    const snapshot = createSnapshot({
      agentModels: { glm: 'openai/stale', explorer: 'openai/gpt-6' },
      agentVariants: { glm: 'high', explorer: 'low' },
    });

    const next = reconcileAgentModels(snapshot, {
      models: { unrelated: 'anthropic/live', explorer: 'openai/gpt-6' },
      names: ['unrelated', 'explorer', 'build'],
    });

    expect(next.agentModels).toEqual({
      explorer: 'openai/gpt-6',
    });
    expect(next.agentVariants).toEqual({ explorer: 'low' });
  });

  test('an ambiguous case-only rename does not qualify a custom row (#1943)', () => {
    const next = reconcileAgentModels(
      createSnapshot({ agentModels: { glm: 'local/stale' } }),
      {
        models: { GLM: 'remote/one', Glm: 'remote/two' },
        names: ['GLM', 'Glm'],
      },
    );
    expect(next.agentModels).toEqual({});
  });

  test('drops a removed agent from the sidebar map (#1943)', () => {
    const snapshot = createSnapshot({
      agentModels: { oracle: 'openai/gpt-6', explorer: 'openai/gpt-6' },
    });

    const next = reconcileAgentModels(snapshot, {
      models: { explorer: 'openai/gpt-6-mini' },
      names: ['explorer'],
    });

    expect(next.agentModels).toEqual({ explorer: 'openai/gpt-6' });
    expect(getSidebarAgentNames(next)).toEqual(['explorer']);
  });

  test('reconciliation reuses proven display aliases but not a new canonical ID (#1943)', () => {
    const aliased = reconcileAgentModels(
      createSnapshot({
        agentModels: { 'Research Lead': 'local/observed' },
        agentDisplayNames: { oracle: 'Research Lead' },
      }),
      { names: ['oracle'], models: {} },
    );
    expect(aliased.agentModels).toEqual({ 'Research Lead': 'local/observed' });
    expect(aliased.agentDisplayNames).toEqual({ oracle: 'Research Lead' });

    const newID = reconcileAgentModels(
      createSnapshot({
        agentModels: { glm: 'local/stale', GLM: 'local/current' },
        agentDisplayNames: { glm: 'GLM' },
      }),
      { names: ['GLM'], models: {} },
    );
    expect(newID.agentModels).toEqual({ GLM: 'local/current' });
    expect(newID.agentDisplayNames).toEqual({});
  });

  test('a failed remote fetch leaves a populated map untouched (#1943)', async () => {
    const snapshot = createSnapshot({
      agentModels: { glm: 'openai/stale', explorer: 'openai/gpt-6' },
    });

    const next = await hydrateRemoteModels(
      snapshot,
      undefined,
      '/srv/project',
      {},
      { now: () => 1_000 },
    );

    expect(next).toBe(snapshot);
    expect(next.agentModels).toEqual({
      glm: 'openai/stale',
      explorer: 'openai/gpt-6',
    });
  });

  test('a roster without eligible models still prunes stale rows and uses the TTL (#1943)', async () => {
    const snapshot = createSnapshot({
      agentModels: { marketplace: 'openai/gpt-6', stale: 'openai/gpt-6' },
    });
    let reads = 0;
    const client = {
      agent: {
        async list() {
          reads += 1;
          return { data: [{ id: 'marketplace' }, { id: 'build' }] };
        },
      },
    };
    const cache = {};
    const next = await hydrateRemoteModels(snapshot, client, '/srv', cache, {
      now: () => 1_000,
    });
    expect(next.agentModels).toEqual({ marketplace: 'openai/gpt-6' });
    await hydrateRemoteModels(snapshot, client, '/srv', cache, {
      now: () => 6_000,
    });
    expect(reads).toBe(1);
  });

  test('a locally observed model still wins over the live default (#1133)', () => {
    const snapshot = createSnapshot({
      agentModels: { explorer: 'local/observed' },
    });

    const next = reconcileAgentModels(snapshot, {
      models: { explorer: 'openai/gpt-6' },
      names: ['explorer'],
    });

    expect(next.agentModels).toEqual({ explorer: 'local/observed' });
  });

  test('reuses a resolved registry for the TTL and refreshes after it (#1943)', async () => {
    let calls = 0;
    const client = {
      agent: {
        async list() {
          calls += 1;
          return {
            data: {
              data: [
                {
                  id: 'oracle',
                  model: { providerID: 'openai', id: 'gpt-5' },
                },
                {
                  id: 'explorer',
                  model: {
                    providerID: 'openai',
                    id: calls === 1 ? 'gpt-6' : 'gpt-7',
                  },
                },
                ...(calls === 1
                  ? []
                  : [
                      {
                        id: 'fixer',
                        model: { providerID: 'openai', id: 'gpt-6' },
                      },
                    ]),
              ],
            },
          };
        },
      },
    };
    const cache = {};
    let clock = 1_000;
    const now = () => clock;
    // The panel re-reads the persisted snapshot on every poll; remote fills
    // are never written back, so each refresh starts from this map.
    const snapshot = createSnapshot({
      agentModels: { oracle: 'openai/gpt-6' },
    });

    const first = await hydrateRemoteModels(
      snapshot,
      client,
      '/srv/project',
      cache,
      { now },
    );
    expect(calls).toBe(1);
    expect(first.agentModels).toEqual({
      oracle: 'openai/gpt-6',
      explorer: 'openai/gpt-6',
    });

    clock += 30_000;
    const cached = await hydrateRemoteModels(
      snapshot,
      client,
      '/srv/project',
      cache,
      { now },
    );
    expect(calls).toBe(1);
    expect(cached.agentModels).toEqual(first.agentModels);

    clock += 30_000;
    const refreshed = await hydrateRemoteModels(
      snapshot,
      client,
      '/srv/project',
      cache,
      { now },
    );
    expect(calls).toBe(2);
    expect(refreshed.agentModels).toEqual({
      oracle: 'openai/gpt-6',
      explorer: 'openai/gpt-7',
      fixer: 'openai/gpt-6',
    });
  });

  test('a config change forces a read and reconciles a renamed roster (#1943)', async () => {
    const rosters = [
      [
        { id: 'glm', model: { providerID: 'openai', id: 'gpt-6' } },
        { id: 'explorer', model: { providerID: 'openai', id: 'gpt-6' } },
      ],
      [
        { id: 'fixer', model: { providerID: 'openai', id: 'gpt-7' } },
        { id: 'explorer', model: { providerID: 'openai', id: 'gpt-6' } },
      ],
    ];
    let calls = 0;
    const client = {
      agent: {
        async list() {
          const data = rosters[Math.min(calls, rosters.length - 1)];
          calls += 1;
          return { data: { data } };
        },
      },
    };
    const cache = {};
    let clock = 1_000;
    const now = () => clock;
    const snapshot = createSnapshot({
      agentModels: { glm: 'openai/gpt-6', explorer: 'openai/gpt-6' },
    });

    const before = await hydrateRemoteModels(
      snapshot,
      client,
      '/srv/project',
      cache,
      { now },
    );
    expect(calls).toBe(1);
    expect(before.agentModels).toEqual({
      glm: 'openai/gpt-6',
      explorer: 'openai/gpt-6',
    });

    clock += 1_000;
    const renamed = await hydrateRemoteModels(
      snapshot,
      client,
      '/srv/project',
      cache,
      { now, force: true },
    );
    expect(calls).toBe(2);
    expect(renamed.agentModels).toEqual({
      explorer: 'openai/gpt-6',
      fixer: 'openai/gpt-7',
    });
  });

  test('a failed read retries after the retry window, not the TTL (#1943)', async () => {
    let calls = 0;
    const client = {
      agent: {
        async list() {
          calls += 1;
          throw new Error('host down');
        },
      },
    };
    const cache = {};
    let clock = 1_000;
    const now = () => clock;
    const snapshot = createSnapshot({ agentModels: { glm: 'openai/stale' } });

    expect(
      await hydrateRemoteModels(snapshot, client, '/srv/project', cache, {
        now,
      }),
    ).toBe(snapshot);
    expect(calls).toBe(1);

    clock += 1_000;
    await hydrateRemoteModels(snapshot, client, '/srv/project', cache, { now });
    expect(calls).toBe(1);

    clock += 4_000;
    await hydrateRemoteModels(snapshot, client, '/srv/project', cache, { now });
    expect(calls).toBe(2);
  });

  test('a stalled remote agent request is cancelled and later refreshes run', async () => {
    const clock = createTimerHarness();
    const signals: AbortSignal[] = [];
    const client = {
      agent: {
        list: (_input: unknown, options?: { signal: AbortSignal }) => {
          if (options) signals.push(options.signal);
          if (signals.length > 1) return Promise.resolve({ data: [] });
          return new Promise<never>((_, reject) => {
            options?.signal.addEventListener('abort', () =>
              reject(new Error('aborted')),
            );
          });
        },
      },
    };
    const scheduleTimer = (callback: () => void, delay: number) => {
      const id = clock.setTimeout(callback, delay);
      return () => clock.clearTimeout(id);
    };
    let commits = 0;
    const refresh = createSerializedRefresh(async () => {
      await fetchRemoteAgentRegistry(client, '/project', scheduleTimer);
      commits++;
    });
    refresh();
    await clock.tick();
    refresh();
    await clock.advance(2_000);
    expect(signals[0]?.aborted).toBe(true);
    await clock.tick();
    expect(signals).toHaveLength(2);
    expect(commits).toBe(2);
    expect(clock.pending()).toBe(0);
  });

  test('serialized refresh coalesces overlap and drops a stale directory (#1133)', async () => {
    expect(isRefreshCurrent('/a', '/a')).toBe(true);
    expect(isRefreshCurrent('/a', '/b')).toBe(false);

    let running = 0;
    let started = 0;
    let finished = 0;
    const release: Array<() => void> = [];
    const clock = createTimerHarness();
    const schedule = createSerializedRefresh(async () => {
      started += 1;
      running += 1;
      await new Promise<void>((resolve) => {
        release.push(() => {
          running -= 1;
          finished += 1;
          resolve();
        });
      });
    });

    schedule();
    schedule();
    schedule();
    expect(started).toBe(1);
    expect(running).toBe(1);
    release[0]?.();
    await clock.tick();
    expect(finished).toBe(1);
    expect(started).toBe(2);
    expect(running).toBe(1);
    release[1]?.();
    await clock.tick();
    expect(finished).toBe(2);
    expect(started).toBe(2);
  });

  test('uses default-enabled fallback before models are persisted', () => {
    const agentNames = getSidebarAgentNames(createSnapshot({}));

    expect(agentNames).toContain('explorer');
    expect(agentNames).toContain('fixer');
    expect(agentNames).not.toContain('observer');
    expect(agentNames).not.toContain('council');
    expect(agentNames).not.toContain('councillor');
  });

  test('derives active agents from concurrent session activity', () => {
    const activeAgents = getActiveSidebarAgentNames(
      createSnapshot({
        activeSessions: {
          'fixer-a': 'fixer',
          'fixer-b': 'fixer',
          'oracle-a': 'oracle',
        },
      }),
    );

    expect([...activeAgents]).toEqual(['fixer', 'oracle']);
  });

  test('renders a deterministic braille frame for active rows', () => {
    expect(getSidebarActivityIndicator(0)).toBe('⠋');
    expect(getSidebarActivityIndicator(100)).toBe('⠙');
    expect(getSidebarActivityIndicator(1_000)).toBe('⠋');
  });
});

describe('live TUI activity rendering', () => {});

describe('splitSidebarModelId', () => {
  test('splits provider from model at the first slash', () => {
    expect(splitSidebarModelId('openai/gpt-6-sol-fast')).toEqual({
      provider: 'openai',
      model: 'gpt-6-sol-fast',
    });
    expect(
      splitSidebarModelId(
        'fireworks-ai/accounts/fireworks/routers/kimi-k2p5-turbo',
      ),
    ).toEqual({
      provider: 'fireworks-ai',
      model: 'accounts/fireworks/routers/kimi-k2p5-turbo',
    });
  });

  test('keeps slashless names as model only', () => {
    expect(splitSidebarModelId('pending')).toEqual({ model: 'pending' });
  });
});

describe('readConfigState', () => {
  let originalEnv: typeof process.env;
  let configHome: string;

  beforeEach(() => {
    originalEnv = { ...process.env };
    // Isolate from real user config and env presets
    delete process.env.OPENCODE_CONFIG_DIR;
    delete process.env.OH_MY_OPENCODE_SLIM_PRESET;
    configHome = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-tui-env-'));
    process.env.XDG_CONFIG_HOME = configHome;
  });

  afterEach(() => {
    fs.rmSync(configHome, { recursive: true, force: true });
    process.env = originalEnv;
  });

  test('detects invalid config from the current directory without persisted state', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-tui-'));
    try {
      const projectDir = path.join(tempDir, 'project');
      const configDir = path.join(projectDir, '.opencode');
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(
        path.join(configDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({ agents: { oracle: { temperature: 5 } } }),
      );

      expect(readConfigState(projectDir).configInvalid).toBe(true);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('returns false for valid config', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-tui-'));
    try {
      const projectDir = path.join(tempDir, 'project');
      const configDir = path.join(projectDir, '.opencode');
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(
        path.join(configDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({ agents: { oracle: { model: 'valid/model' } } }),
      );

      expect(readConfigState(projectDir).configInvalid).toBe(false);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('does not flag config with removed fallback keys as invalid', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-tui-'));
    try {
      const projectDir = path.join(tempDir, 'project');
      const configDir = path.join(projectDir, '.opencode');
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(
        path.join(configDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({
          fallback: {
            enabled: true,
            timeoutMs: 15000,
            runtimeOverride: true,
          },
          agents: { oracle: { model: 'valid/model' } },
        }),
      );

      // Removed fallback keys are dropped with a 'removed-key' warning (not
      // invalid-schema), so the rest of the config loads and the sidebar must
      // NOT show "Config invalid".
      expect(readConfigState(projectDir).configInvalid).toBe(false);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('returns false for config with normalized disabled_* string', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-tui-'));
    try {
      const projectDir = path.join(tempDir, 'project');
      const configDir = path.join(projectDir, '.opencode');
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(
        path.join(configDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({
          disabled_agents: 'explorer',
          agents: { oracle: { model: 'valid/model' } },
        }),
      );

      // The string key is normalized to an array with a 'normalized' warning
      // (not invalid-schema), so the config loads fine and the sidebar must
      // NOT show "Config invalid".
      expect(readConfigState(projectDir).configInvalid).toBe(false);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('uses compact sidebar by default', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-tui-'));
    try {
      const projectDir = path.join(tempDir, 'project');
      fs.mkdirSync(projectDir, { recursive: true });

      expect(readConfigState(projectDir).compactSidebar).toBe(true);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('allows expanded sidebar config', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-tui-'));
    try {
      const projectDir = path.join(tempDir, 'project');
      const configDir = path.join(projectDir, '.opencode');
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(
        path.join(configDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({ compactSidebar: false }),
      );

      expect(readConfigState(projectDir).compactSidebar).toBe(false);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('tui plugin env disable', () => {
  let originalEnv: typeof process.env;

  beforeEach(() => {
    originalEnv = { ...process.env };
  });

  afterEach(() => {
    process.env = originalEnv;
  });
});

describe('getContrastForeground', () => {
  const white = RGBA.fromInts(255, 255, 255);
  const black = RGBA.fromInts(0, 0, 0);
  const darkGray = RGBA.fromInts(30, 30, 30);
  const transparent = RGBA.fromInts(0, 0, 0, 0);

  test('returns theme text when fallback is triggered', () => {
    expect(getContrastForeground(undefined, 'theme-text', 'theme-bg')).toBe(
      'theme-text',
    );
  });

  test('returns black on a light background', () => {
    // White background -> black text
    const result = getContrastForeground(white, white, black) as RGBA;
    expect(result.toInts()).toEqual([0, 0, 0, 255]);
  });

  test('returns white on a dark background', () => {
    // Black background -> white text
    const result = getContrastForeground(black, white, black) as RGBA;
    expect(result.toInts()).toEqual([255, 255, 255, 255]);
  });

  test('respects themeBackground if it is dark and solid when accent is light', () => {
    const result = getContrastForeground(white, white, darkGray) as RGBA;
    expect(result.toInts()).toEqual([30, 30, 30, 255]);
  });

  test('never returns transparent themeBackground even if accent is light', () => {
    const result = getContrastForeground(white, white, transparent) as RGBA;
    expect(result.toInts()).toEqual([0, 0, 0, 255]);
  });

  test('respects themeText if it is light when accent is dark', () => {
    const result = getContrastForeground(black, white, black) as RGBA;
    expect(result.toInts()).toEqual([255, 255, 255, 255]);
  });

  test('parses hex string colors correctly', () => {
    const result = getContrastForeground('#ffffff', '#ffffff', '#1e1e1e');
    expect(result).toBe('#1e1e1e');
  });
});

describe('OpenCode 2 sidebar module', () => {
  let originalEnv: typeof process.env;

  beforeEach(() => {
    originalEnv = { ...process.env };
    delete process.env.OH_MY_OPENCODE_SLIM_DISABLE;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  function createV2Context(directory: string) {
    const slotClaims: Array<{
      append?: string;
      render: (input: { sessionID: string }) => unknown;
    }> = [];
    let disposeCalls = 0;
    const ctx = {
      location: { directory },
      renderer: { requestRender: () => {} },
      theme: {
        text: { default: '#f0f0f0', subdued: '#8a8a8a' },
        background: { default: '#101010' },
        border: { default: '#3a3a3a' },
      },
      ui: {
        slot: (claim: (typeof slotClaims)[number]) => {
          slotClaims.push(claim);
          return () => {
            disposeCalls += 1;
          };
        },
        router: {
          current: () =>
            ({ type: 'home' }) as {
              type?: string;
              sessionID?: string;
            },
        },
      },
    };
    return {
      ctx,
      slotClaims,
      getDisposeCalls: () => disposeCalls,
    };
  }

  type V2Context = Parameters<typeof tuiPlugin.setup>[0];

  test('exposes the setup contract', () => {
    expect(typeof tuiPlugin.id).toBe('string');
    expect(tuiPlugin.id.length).toBeGreaterThan(0);
    expect(Object.keys(tuiPlugin).sort()).toEqual(['id', 'setup']);
    expect(typeof tuiPlugin.setup).toBe('function');
  });

  test('setup registers one sidebar.content slot and cleanup disposes it', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-tui-v2-'));
    let cleanup: (() => void) | undefined;
    try {
      const { ctx, slotClaims, getDisposeCalls } = createV2Context(tempDir);
      cleanup = (await tuiPlugin.setup(
        ctx as unknown as V2Context,
      )) as () => void;

      expect(slotClaims).toHaveLength(1);
      expect(slotClaims[0]?.append).toBe('sidebar.content');
      expect(typeof slotClaims[0]?.render).toBe('function');
      expect(getDisposeCalls()).toBe(0);

      cleanup();
      expect(getDisposeCalls()).toBe(1);
    } finally {
      cleanup?.();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('setup returns early without registering a slot when disabled by env', async () => {
    process.env.OH_MY_OPENCODE_SLIM_DISABLE = '1';
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-tui-v2-'));
    try {
      const { ctx, slotClaims } = createV2Context(tempDir);
      const cleanup = await tuiPlugin.setup(ctx as unknown as V2Context);

      expect(slotClaims).toHaveLength(0);
      expect(cleanup).toBeUndefined();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('clickable sidebar sessions', () => {
  test('pruning keeps ancestry of reusable destinations and their live siblings', () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'omos-reusable-parents-'),
    );
    const restore = withIsolatedDataHome(root);
    try {
      const snapshot = createSnapshot();
      snapshot.sessionParents.retained = 'middle';
      snapshot.sessionParents.middle = 'conversation';
      for (let i = 0; i < TUI_SESSION_PARENTS_MAX - 3; i++) {
        snapshot.sessionParents[`old-${i}`] = `other-${i}`;
      }
      snapshot.sessionParents.live = 'conversation';
      snapshot.activeSessions.live = 'oracle';
      snapshot.activityPids.live = process.pid;
      snapshot.sessionDetails.live = { status: 'busy' };
      snapshot.reusableByAgent.conversation = {
        oracle: [
          {
            taskID: 'retained',
            alias: 'ora-1',
            terminalState: 'completed',
            lastUsedAt: 1,
          },
        ],
      };
      snapshot.reusableOwners.conversation = process.pid;
      expect(
        updateSnapshot(root, (target) => Object.assign(target, snapshot)),
      ).toBe(true);
      recordTuiSessionParent('new', 'other', root);
      const after = readTuiSnapshot(root);
      expect(resolveTuiSnapshotRoot(after, 'retained')).toBe('conversation');
      expect(
        getSidebarAgentTargets(after, 'retained')[0]?.sessions[0]?.sessionID,
      ).toBe('live');
      expect(
        getSidebarReusableTargets(after, 'retained').get('oracle')?.[0]?.taskID,
      ).toBe('retained');
    } finally {
      restore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('getSidebarAgentTargets groups active subagents by agent with alias/status', () => {
    const snapshot = createSnapshot({
      activeSessions: {
        'ora-1-ses': 'oracle',
        'ora-2-ses': 'oracle',
        'fix-ses': 'fixer',
        'root-ses': 'oracle',
      },
      sessionParents: {
        'ora-1-ses': 'conv-1',
        'ora-2-ses': 'conv-1',
        'fix-ses': 'conv-1',
        // root-ses has no parent: a root session running oracle directly
        // must not be offered as a subagent destination.
      },
      sessionDetails: {
        'ora-1-ses': {
          alias: 'ora-1',
          status: 'busy',
        },
        'ora-2-ses': { alias: 'ora-2', status: 'retry' },
      },
    });

    const targets = getSidebarAgentTargets(snapshot, 'conv-1');
    expect(targets.map((t) => t.agentName).sort()).toEqual(['fixer', 'oracle']);
    const oracle = targets.find((t) => t.agentName === 'oracle');
    expect(oracle?.sessions.map((s) => s.sessionID)).toEqual([
      'ora-1-ses',
      'ora-2-ses',
    ]);
    expect(oracle?.sessions[0].alias).toBe('ora-1');
    expect(oracle?.sessions[0]).not.toHaveProperty('model');
    expect(oracle?.sessions[1].status).toBe('retry');

    // Other conversation: no targets even though sessions are active.
    expect(getSidebarAgentTargets(snapshot, 'conv-2')).toEqual([]);
    // Home route: no scoping possible, no navigation offered.
    expect(getSidebarAgentTargets(snapshot, undefined)).toEqual([]);
  });

  test('parallel same-agent sessions get sibling ordinals within the same parent scope', () => {
    const snapshot = createSnapshot({
      activeSessions: {
        exp_a: 'explorer',
        exp_b: 'explorer',
        fix_a: 'fixer',
        fix_b: 'fixer',
      },
      sessionParents: {
        exp_a: 'conv-1',
        exp_b: 'conv-1',
        fix_a: 'conv-1',
        fix_b: 'conv-1',
      },
      sessionDetails: {
        exp_a: { alias: 'exp-1', status: 'busy' },
        exp_b: { alias: 'exp-2', status: 'busy' },
        fix_a: { alias: 'fix-1', status: 'busy' },
        fix_b: { alias: 'fix-2', status: 'busy' },
      },
    });

    const targets = getSidebarAgentTargets(snapshot, 'conv-1');
    const explorer = targets.find((t) => t.agentName === 'explorer');
    expect(
      explorer?.sessions.map((s) => [s.siblingOrdinal, s.siblingTotal]),
    ).toEqual([
      [1, 2],
      [2, 2],
    ]);
    const fixer = targets.find((t) => t.agentName === 'fixer');
    expect(
      fixer?.sessions.map((s) => [s.siblingOrdinal, s.siblingTotal]),
    ).toEqual([
      [1, 2],
      [2, 2],
    ]);
    // Ordinals count per agent: each pair totals 2, not 4.
    expect(sidebarSiblingAnnotation(explorer?.sessions[0] ?? {})).toBe('1/2');
    expect(sidebarSiblingAnnotation(fixer?.sessions[1] ?? {})).toBe('2/2');
  });

  test('same agent under different parents are not siblings (no ordinals)', () => {
    // Two specialists each dispatched one explorer: same agent, same
    // conversation root, but no sibling dispatch — the nesting marker
    // distinguishes them instead.
    const snapshot = createSnapshot({
      activeSessions: {
        exp_a: 'explorer',
        exp_b: 'explorer',
      },
      sessionParents: {
        exp_a: 'fix_a',
        exp_b: 'fix_b',
        fix_a: 'conv-1',
        fix_b: 'conv-1',
      },
      sessionDetails: {
        exp_a: { alias: 'exp-1', status: 'busy' },
        exp_b: { alias: 'exp-2', status: 'busy' },
        fix_a: { alias: 'fix-1', status: 'busy' },
        fix_b: { alias: 'fix-2', status: 'busy' },
      },
    });

    const [group] = getSidebarAgentTargets(snapshot, 'conv-1');
    expect(group.agentName).toBe('explorer');
    for (const session of group.sessions) {
      expect(session.siblingOrdinal).toBeUndefined();
      expect(session.siblingTotal).toBeUndefined();
      expect(sidebarSiblingAnnotation(session)).toMatch(/^via fix-/);
    }
  });

  test('single session per agent gets no sibling attribution', () => {
    const snapshot = createSnapshot({
      activeSessions: { ora: 'oracle' },
      sessionParents: { ora: 'conv-1' },
      sessionDetails: { ora: { alias: 'ora-1', status: 'busy' } },
    });
    const [group] = getSidebarAgentTargets(snapshot, 'conv-1');
    expect(group.sessions[0].siblingOrdinal).toBeUndefined();
    expect(group.sessions[0].siblingTotal).toBeUndefined();
    expect(group.sessions[0].viaParent).toBeUndefined();
    expect(sidebarSiblingAnnotation(group.sessions[0])).toBeUndefined();
  });

  test('depth-2 nesting marks rows via the intermediate parent', () => {
    const snapshot = createSnapshot({
      activeSessions: {
        exp_a: 'explorer',
        exp_b: 'explorer',
        exp_root: 'explorer',
      },
      sessionParents: {
        exp_a: 'fix_ses',
        exp_b: 'fix_ses',
        exp_root: 'conv-1',
        // The fixer specialist is itself a managed child of conv-1.
        fix_ses: 'conv-1',
      },
      sessionDetails: {
        exp_a: { alias: 'exp-1', status: 'busy' },
        exp_b: { alias: 'exp-2', status: 'busy' },
        exp_root: { alias: 'exp-3', status: 'busy' },
        fix_ses: { alias: 'fix-1', status: 'busy' },
      },
    });

    const [group] = getSidebarAgentTargets(snapshot, 'conv-1');
    const byID = new Map(group.sessions.map((s) => [s.sessionID, s]));
    // Depth-2 siblings: ordinals within their specialist parent scope plus
    // the "via" marker naming the intermediate parent.
    expect(sidebarSiblingAnnotation(byID.get('exp_a'))).toBe('1/2 via fix-1');
    expect(sidebarSiblingAnnotation(byID.get('exp_b'))).toBe('2/2 via fix-1');
    // Orchestrator-dispatched: sibling of nobody, parent is the root.
    expect(byID.get('exp_root')?.viaParent).toBeUndefined();
  });

  test('depth-2 via marker falls back to the parent id suffix without an alias', () => {
    const snapshot = createSnapshot({
      activeSessions: { exp_a: 'explorer' },
      sessionParents: { exp_a: 'fix_ses', fix_ses: 'conv-1' },
      sessionDetails: { exp_a: { alias: 'exp-1', status: 'busy' } },
    });

    const [group] = getSidebarAgentTargets(snapshot, 'conv-1');
    // The suffix (tail), never the shared prefix.
    expect(group.sessions[0].viaParent).toBe(shortSessionID('fix_ses'));
    expect(sidebarSiblingAnnotation(group.sessions[0])).toBe('via fix_ses');
  });

  test('depth-2 via marker recovers the board alias when the parent goes idle', () => {
    const snapshot = createSnapshot({
      activeSessions: { exp_a: 'explorer' },
      sessionParents: { exp_a: 'fix_ses', fix_ses: 'conv-1' },
      // The fixer parent is idle: no sessionDetails entry. Its board alias
      // survives in the grandparent's reusable list.
      sessionDetails: { exp_a: { alias: 'exp-1', status: 'busy' } },
      reusableByAgent: {
        'conv-1': {
          fixer: [{ taskID: 'fix_ses', alias: 'fix-1', running: true }],
        },
      },
    });

    const [group] = getSidebarAgentTargets(snapshot, 'conv-1');
    expect(group.sessions[0].viaParent).toBe('fix-1');
    expect(sidebarSiblingAnnotation(group.sessions[0])).toBe('via fix-1');
  });

  test('self-referencing parent entries do not read as depth-2 nesting', () => {
    const snapshot = createSnapshot({
      activeSessions: { ora: 'oracle' },
      sessionParents: { ora: 'conv-1', 'conv-1': 'conv-1' },
      sessionDetails: { ora: { alias: 'ora-1', status: 'busy' } },
    });
    const [group] = getSidebarAgentTargets(snapshot, 'conv-1');
    expect(group.sessions[0].viaParent).toBeUndefined();
  });

  const attributionTheme = {
    accent: '#22c55e',
    background: '#111111',
    borderActive: '#555555',
    text: '#ffffff',
    textMuted: '#aaaaaa',
    success: '#22c55e',
    warning: '#f59e0b',
  };

  async function renderAttributionFrame(
    render: () => unknown,
    width = 60,
  ): Promise<string> {
    const setup = await testRender(() => render() as never, {
      width,
      height: 24,
    });
    try {
      await setup.renderOnce();
      return setup.captureCharFrame();
    } finally {
      setup.renderer.destroy();
    }
  }

  function expandedInteraction(): Parameters<typeof renderSidebar>[7] {
    return {
      navigate: () => {},
      isOpen: () => true,
      toggleOpen: () => {},
      expandedAgents: () => new Set(['explorer']),
      toggleAgent: () => {},
      syncScope: () => false,
    };
  }

  test('sidebar frame shows sibling ordinals for parallel same-agent rows', async () => {
    const snapshot = createSnapshot({
      agentModels: { explorer: 'openai/gpt-6' },
      activeSessions: { exp_a: 'explorer', exp_b: 'explorer' },
      sessionParents: { exp_a: 'conv-1', exp_b: 'conv-1' },
      sessionDetails: {
        exp_a: { alias: 'exp-1', status: 'busy' },
        exp_b: { alias: 'exp-2', status: 'busy' },
      },
    });
    const frame = await renderAttributionFrame(() =>
      renderSidebar(
        snapshot,
        'test',
        attributionTheme,
        false,
        false,
        () => 0,
        'conv-1',
        expandedInteraction(),
      ),
    );
    expect(frame).toContain('exp-1 1/2');
    expect(frame).toContain('exp-2 2/2');
    expect(frame).not.toContain('via');
  });

  test('sidebar frame renders hidden council rows only when opted in', async () => {
    const snapshot = createSnapshot({
      agentModels: {
        council: 'anthropic/claude-x',
        'councillor-alpha': 'openai/gpt-6',
        explorer: 'openai/gpt-6-luna',
      },
    });
    const render = (showHiddenAgents: boolean) =>
      renderSidebar(
        snapshot,
        'test',
        attributionTheme,
        false,
        false,
        () => 0,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        showHiddenAgents,
      );

    const defaultFrame = await renderAttributionFrame(() => render(false));
    expect(defaultFrame).toContain('explorer');
    expect(defaultFrame).not.toContain('council');

    const optedInFrame = await renderAttributionFrame(() => render(true));
    expect(optedInFrame).toContain('council');
    expect(optedInFrame).toContain('councillor-alpha');
  });

  test('sidebar frame marks depth-2 rows with their intermediate parent', async () => {
    const snapshot = createSnapshot({
      agentModels: { explorer: 'openai/gpt-6' },
      activeSessions: { exp_a: 'explorer', exp_b: 'explorer' },
      sessionParents: {
        exp_a: 'fix_ses',
        exp_b: 'fix_ses',
        fix_ses: 'conv-1',
      },
      sessionDetails: {
        exp_a: { alias: 'exp-1', status: 'busy' },
        exp_b: { alias: 'exp-2', status: 'busy' },
        fix_ses: { alias: 'fix-1', status: 'busy' },
      },
    });
    const frame = await renderAttributionFrame(() =>
      renderSidebar(
        snapshot,
        'test',
        attributionTheme,
        false,
        false,
        () => 0,
        'conv-1',
        expandedInteraction(),
      ),
    );
    expect(frame).toContain('exp-1 1/2 via fix-1');
    expect(frame).toContain('exp-2 2/2 via fix-1');
  });

  test('collapsed single depth-2 target marks via parent on the agent row', async () => {
    const snapshot = createSnapshot({
      agentModels: { explorer: 'openai/gpt-6' },
      activeSessions: { exp_a: 'explorer' },
      sessionParents: { exp_a: 'fix_ses', fix_ses: 'conv-1' },
      sessionDetails: {
        exp_a: { alias: 'exp-1' },
        fix_ses: { alias: 'fix-1' },
      },
    });
    const navigated: string[] = [];
    const collapsedInteraction = (): Parameters<typeof renderSidebar>[7] => ({
      navigate: (id: string) => navigated.push(id),
      isOpen: () => true,
      toggleOpen: () => {},
      expandedAgents: () => new Set<string>(),
      toggleAgent: () => {},
      syncScope: () => false,
    });
    const frame = await renderAttributionFrame(() =>
      renderSidebar(
        snapshot,
        'test',
        attributionTheme,
        false,
        false,
        () => 0,
        'conv-1',
        collapsedInteraction(),
      ),
    );
    const explorerLine =
      frame.split('\n').find((l) => l.includes('explorer')) ?? '';
    expect(explorerLine).toContain('via fix-1');
    // Collapsed: the child session row itself is absent.
    expect(frame).not.toContain('exp-1');

    // Clicking the collapsed agent row navigates straight to its session.
    const setup = await testRender(
      () =>
        renderSidebar(
          snapshot,
          'test',
          attributionTheme,
          false,
          false,
          () => 0,
          'conv-1',
          collapsedInteraction(),
        ) as never,
      { width: 60, height: 24 },
    );
    try {
      await setup.renderOnce();
      const lines = setup.captureCharFrame().split('\n');
      const row = lines.findIndex((l) => l.includes('explorer'));
      expect(row).toBeGreaterThan(-1);
      const col = Math.max(lines[row].indexOf('explorer'), 0);
      await setup.mockMouse.click(col + 2, row);
      expect(navigated).toEqual(['exp_a']);
    } finally {
      setup.renderer.destroy();
    }

    // Compact mode keeps the marker on the agent row.
    const compactSetup = await testRender(
      () =>
        renderSidebar(
          snapshot,
          'test',
          attributionTheme,
          false,
          true,
          () => 0,
          'conv-1',
          collapsedInteraction(),
        ) as never,
      { width: 36, height: 24 },
    );
    try {
      await compactSetup.renderOnce();
      const compactLine =
        compactSetup
          .captureCharFrame()
          .split('\n')
          .find((l) => l.includes('explorer')) ?? '';
      expect(compactLine).toContain('via fix-1');
    } finally {
      compactSetup.renderer.destroy();
    }

    // Control: parented directly to the root, so no via marker.
    const control = createSnapshot({
      agentModels: { explorer: 'openai/gpt-6' },
      activeSessions: { exp_a: 'explorer' },
      sessionParents: { exp_a: 'conv-1' },
      sessionDetails: { exp_a: { alias: 'exp-1' } },
    });
    const controlFrame = await renderAttributionFrame(() =>
      renderSidebar(
        control,
        'test',
        attributionTheme,
        false,
        false,
        () => 0,
        'conv-1',
        collapsedInteraction(),
      ),
    );
    expect(controlFrame).not.toContain('via');
  });

  test('board-projected running rows join the same sibling counting', async () => {
    // Two running background explorers known only through the board
    // projection (no active-activity entry): the shared parent scope still
    // yields ordinals on the rendered rows.
    const snapshot = createSnapshot({
      agentModels: { explorer: 'openai/gpt-6' },
      sessionParents: { 'exp-task-a': 'conv-1', 'exp-task-b': 'conv-1' },
      reusableByAgent: {
        'conv-1': {
          explorer: [
            { taskID: 'exp-task-a', alias: 'exp-1', running: true },
            { taskID: 'exp-task-b', alias: 'exp-2', running: true },
          ],
        },
      },
    });
    const frame = await renderAttributionFrame(() =>
      renderSidebar(
        snapshot,
        'test',
        attributionTheme,
        false,
        false,
        () => 0,
        'conv-1',
        expandedInteraction(),
      ),
    );
    expect(frame).toContain('exp-1 1/2');
    expect(frame).toContain('exp-2 2/2');
  });

  test('expanded rows show the session title itself with the alias fallback', async () => {
    const snapshot = createSnapshot({
      agentModels: { explorer: 'openai/gpt-6' },
      activeSessions: { exp_a: 'explorer', exp_b: 'explorer' },
      sessionParents: { exp_a: 'conv-1', exp_b: 'conv-1' },
      sessionDetails: {
        exp_a: { alias: 'exp-1', status: 'busy' },
        exp_b: { alias: 'exp-2', status: 'busy' },
      },
    });
    const frame = await renderAttributionFrame(() =>
      renderSidebar(
        snapshot,
        'test',
        attributionTheme,
        false,
        false,
        () => 0,
        'conv-1',
        expandedInteraction(),
        undefined,
        undefined,
        (sessionID) =>
          sessionID === 'exp_a' ? 'Investigate flaky login tests' : undefined,
      ),
    );
    // The parent row already names the agent, so a titled sub-row shows the
    // title itself (no exp-1 prefix) and keeps its sibling annotation.
    expect(frame).toContain('Investigate flaky login tests 1/2');
    expect(frame).not.toContain('exp-1');
    // Without a title the row falls back to the board alias.
    expect(frame).toContain('exp-2 2/2');
  });

  test('board-projected reusable rows prefer host session titles too', async () => {
    const snapshot = createSnapshot({
      agentModels: { explorer: 'openai/gpt-6' },
      sessionParents: { 'exp-idle-a': 'conv-1', 'exp-idle-b': 'conv-1' },
      reusableByAgent: {
        'conv-1': {
          explorer: [
            {
              taskID: 'exp-idle-a',
              alias: 'exp-9',
              terminalState: 'completed',
              lastUsedAt: 2,
            },
            {
              taskID: 'exp-idle-b',
              alias: 'exp-8',
              terminalState: 'completed',
              lastUsedAt: 1,
            },
          ],
        },
      },
    });
    const frame = await renderAttributionFrame(() =>
      renderSidebar(
        snapshot,
        'test',
        attributionTheme,
        false,
        false,
        () => 0,
        'conv-1',
        expandedInteraction(),
        undefined,
        undefined,
        (sessionID) =>
          sessionID === 'exp-idle-a' ? 'Refactor the config loader' : undefined,
      ),
    );
    expect(frame).toContain('Refactor the config loader');
    expect(frame).not.toContain('exp-9');
    expect(frame).toContain('exp-8');
  });

  test('titled rows truncate adaptively to the sidebar width, annotation pinned', async () => {
    const snapshot = createSnapshot({
      agentModels: { explorer: 'openai/gpt-6' },
      activeSessions: { exp_a: 'explorer', exp_b: 'explorer' },
      sessionParents: { exp_a: 'conv-1', exp_b: 'conv-1' },
      sessionDetails: {
        exp_a: { alias: 'exp-1', status: 'busy' },
        exp_b: { alias: 'exp-2', status: 'busy' },
      },
    });
    const title = 'Investigate systematically the flaky login test failures';
    const renderWithTitle = () =>
      renderSidebar(
        snapshot,
        'test',
        attributionTheme,
        false,
        false,
        () => 0,
        'conv-1',
        expandedInteraction(),
        undefined,
        undefined,
        (sessionID) => (sessionID === 'exp_a' ? title : undefined),
      );
    // Wide sidebar: the full title fits beside its sibling annotation.
    const wide = await renderAttributionFrame(renderWithTitle, 100);
    expect(wide).toContain(`${title} 1/2`);
    expect(wide).toContain('exp-2 2/2');
    // Narrow sidebar: the OpenTUI layout engine ellipsizes the label to
    // the laid-out width while the pinned 1/2 annotation survives.
    const narrow = await renderAttributionFrame(renderWithTitle, 34);
    const titleLine = narrow.split('\n').find((line) => line.includes('1/2'));
    expect(titleLine).toBeDefined();
    expect(titleLine).toContain('Investigat'); // head kept
    expect(titleLine).toContain('...'); // native ellipsis, not a tail cut
    expect(titleLine?.trimEnd().endsWith('1/2')).toBe(true);
    expect(narrow).not.toContain(title);
    expect(narrow).toContain('exp-2 2/2');
  });

  test('renders display names while canonical IDs keep models, activity and clicks', async () => {
    const snapshot = createSnapshot({
      agentModels: { arbiter: 'openai/gpt-6', paladin: 'openai/gpt-6' },
      agentDisplayNames: { arbiter: 'reviewer', paladin: 'auditor' },
      activeSessions: { rev_a: 'arbiter' },
      sessionParents: { rev_a: 'conv-1' },
      sessionDetails: { rev_a: { alias: 'rev-1', status: 'busy' } },
    });
    const navigated: string[] = [];
    const interaction: Parameters<typeof renderSidebar>[7] = {
      navigate: (id: string) => navigated.push(id),
      isOpen: () => true,
      toggleOpen: () => {},
      expandedAgents: () => new Set<string>(),
      toggleAgent: () => {},
      syncScope: () => false,
    };

    const setup = await testRender(
      () =>
        renderSidebar(
          snapshot,
          'test',
          attributionTheme,
          false,
          false,
          () => 0,
          'conv-1',
          interaction,
        ) as never,
      { width: 60, height: 24 },
    );
    try {
      await setup.renderOnce();
      const frame = setup.captureCharFrame();
      expect(frame).toContain('reviewer');
      expect(frame).toContain('auditor');
      expect(frame).not.toContain('arbiter');
      expect(frame).not.toContain('paladin');

      // Activity still resolves through the canonical ID, and a click on the
      // display-labelled row targets the canonical agent's session.
      expect(getActiveSidebarAgentNames(snapshot, 'conv-1')).toEqual(
        new Set(['arbiter']),
      );
      const lines = frame.split('\n');
      const row = lines.findIndex((line) => line.includes('reviewer'));
      expect(row).toBeGreaterThan(-1);
      await setup.mockMouse.click(
        Math.max(lines[row].indexOf('reviewer'), 0) + 2,
        row,
      );
      expect(navigated).toEqual(['rev_a']);
    } finally {
      setup.renderer.destroy();
    }
  });

  test('falls back to the canonical ID when the label is missing or empty', async () => {
    const snapshot = createSnapshot({
      agentModels: { explorer: 'openai/gpt-6' },
      agentDisplayNames: { explorer: '' },
    });
    const frame = await renderAttributionFrame(() =>
      renderSidebar(snapshot, 'test', attributionTheme, false, false, () => 0),
    );
    expect(frame).toContain('explorer');
  });

  test('alias ordering is numeric (ora-2 before ora-10), unaliased last', () => {
    const snapshot = createSnapshot({
      activeSessions: {
        a: 'oracle',
        b: 'oracle',
        c: 'oracle',
      },
      sessionParents: { a: 'conv', b: 'conv', c: 'conv' },
      sessionDetails: {
        a: { alias: 'ora-10' },
        b: { alias: 'ora-2' },
        // c has no alias (board record dropped): sorts last by sessionID.
      },
    });
    const [group] = getSidebarAgentTargets(snapshot, 'conv');
    expect(group.sessions.map((s) => s.sessionID)).toEqual(['b', 'a', 'c']);
    expect(compareAliasNumeric('ora-2', 'ora-10')).toBeLessThan(0);
  });

  test('expansion state: toggle, independent agents, reset on scope change', () => {
    const interaction = createSidebarInteraction((id) => id);
    expect(interaction.expandedAgents().size).toBe(0);
    interaction.toggleAgent('oracle');
    interaction.toggleAgent('fixer');
    expect([...interaction.expandedAgents()].sort()).toEqual([
      'fixer',
      'oracle',
    ]);
    // Toggle off one leaves the other.
    interaction.toggleAgent('oracle');
    expect([...interaction.expandedAgents()]).toEqual(['fixer']);
    // Same conversation root: navigating parent→child must not reset.
    interaction.syncScope('/p', 'conv-1');
    expect([...interaction.expandedAgents()]).toEqual(['fixer']);
    interaction.syncScope('/p', 'conv-1');
    expect([...interaction.expandedAgents()]).toEqual(['fixer']);
    // Root change within the same project resets expansion.
    interaction.syncScope('/p', 'conv-2');
    expect(interaction.expandedAgents().size).toBe(0);
  });

  test('makeRouteNavigator wraps v1 (name,params) and v2 (route object) shapes', () => {
    const v1Calls: unknown[][] = [];
    const v1Owner = {
      navigate(...args: unknown[]) {
        v1Calls.push([this === v1Owner, ...args]);
      },
    };
    const v1 = makeRouteNavigator(v1Owner, 'navigate', false);
    v1?.('ses-1');
    expect(v1Calls).toEqual([[true, 'session', { sessionID: 'ses-1' }]]);

    const v2Calls: unknown[] = [];
    const v2Owner = {
      navigate(route: unknown) {
        v2Calls.push({ self: this === v2Owner, route });
      },
    };
    const v2 = makeRouteNavigator(v2Owner, 'navigate', true);
    v2?.('ses-2');
    expect(v2Calls).toEqual([
      { self: true, route: { type: 'session', sessionID: 'ses-2' } },
    ]);

    expect(makeRouteNavigator(undefined, 'navigate', false)).toBeUndefined();
    expect(makeRouteNavigator({}, 'navigate', false)).toBeUndefined();
    const throwingOwner = {
      navigate() {
        throw new Error('host');
      },
    };
    const throwing = makeRouteNavigator(throwingOwner, 'navigate', false);
    expect(() => throwing?.('ses-3')).not.toThrow();
  });

  test('resolveHoverBackground prefers an explicit hover color', () => {
    expect(
      resolveHoverBackground({
        hover: '#333333',
        background: '#111111',
        text: '#ffffff',
      }),
    ).toBe('#333333');
  });

  test('expansion state is local to each sidebar instance', () => {
    const first = createSidebarInteraction((id) => id);
    const second = createSidebarInteraction((id) => id);
    first.toggleAgent('oracle');
    expect([...first.expandedAgents()]).toEqual(['oracle']);
    expect(second.expandedAgents().size).toBe(0);
  });

  test('selectionGuard only blocks non-empty selected text', () => {
    let selected = '';
    const guard = selectionGuard({
      getSelection: () => ({
        getSelectedText: () => selected,
      }),
    });

    expect(guard()).toBe(false);
    selected = 'selected text';
    expect(guard()).toBe(true);
  });

  test('duplicate aliases in the same group get a short id suffix', () => {
    const snapshot = createSnapshot({
      activeSessions: {
        ses_aaaa1111bbbb2222: 'oracle',
        ses_cccc3333dddd4444: 'oracle',
      },
      sessionParents: {
        ses_aaaa1111bbbb2222: 'conv',
        ses_cccc3333dddd4444: 'conv',
      },
      sessionDetails: {
        ses_aaaa1111bbbb2222: { alias: 'ora-1' },
        ses_cccc3333dddd4444: { alias: 'ora-1' },
      },
    });
    const [group] = getSidebarAgentTargets(snapshot, 'conv');
    expect(group.sessions.map((s) => s.alias)).toEqual([
      'ora-1 bbbb2222',
      'ora-1 dddd4444',
    ]);
  });

  test('shortSessionID keeps ids readable for unaliased rows', () => {
    expect(shortSessionID('ses_1234567890abcdef')).toBe('90abcdef');
    expect(shortSessionID('short')).toBe('short');
  });

  test('getSidebarReusableTargets scopes dots to the visible conversation root', () => {
    const reusable = {
      'conv-1': {
        oracle: [
          {
            taskID: 'ora-old',
            alias: 'ora-1',
            terminalState: 'completed' as const,
            lastUsedAt: 300,
          },
        ],
      },
      'conv-2': {
        oracle: [
          {
            taskID: 'ora-foreign',
            alias: 'ora-9',
            terminalState: 'completed' as const,
            lastUsedAt: 900,
          },
        ],
      },
    };

    // Parent of the visible conversation: reusable destination offered.
    expect(
      getSidebarReusableTargets(
        createSnapshot({ reusableByAgent: reusable }),
        'conv-1',
      ),
    ).toEqual(
      new Map([
        ['oracle', [{ taskID: 'ora-old', alias: 'ora-1', lastUsedAt: 300 }]],
      ]),
    );
    // Different root: no dots.
    expect(
      getSidebarReusableTargets(
        createSnapshot({ reusableByAgent: reusable }),
        'conv-3',
      ).size,
    ).toBe(0);
    // Home route (no visible session): no dots.
    expect(
      getSidebarReusableTargets(
        createSnapshot({ reusableByAgent: reusable }),
        undefined,
      ).size,
    ).toBe(0);
    // No entries at all: no dots.
    expect(getSidebarReusableTargets(createSnapshot({}), 'conv-1').size).toBe(
      0,
    );
  });

  test('getSidebarReusableTargets lists reusable entries across nested parents in recency order', () => {
    const reusable = {
      // Main conversation dispatched a fixer most recently.
      'conv-1': {
        fixer: [
          {
            taskID: 'fix-new',
            alias: 'fix-2',
            terminalState: 'completed' as const,
            completedAt: 1_000,
            lastUsedAt: 100,
          },
          {
            taskID: 'fix-shared',
            alias: 'fix-main',
            terminalState: 'completed' as const,
            completedAt: 500,
            lastUsedAt: 200,
          },
        ],
      },
      // A nested oracle child of the same conversation dispatched an
      // older fixer that was tracked later (insertion order must not
      // decide the winner).
      'child-1': {
        fixer: [
          {
            taskID: 'fix-old',
            alias: 'fix-1',
            terminalState: 'completed' as const,
            completedAt: 100,
            lastUsedAt: 900,
          },
          {
            taskID: 'fix-shared',
            alias: 'fix-nested',
            terminalState: 'completed' as const,
            completedAt: 1_200,
            lastUsedAt: 300,
          },
        ],
      },
    };
    const snapshot = createSnapshot({
      reusableByAgent: reusable,
      sessionParents: { 'child-1': 'conv-1' },
    });

    expect(getSidebarReusableTargets(snapshot, 'conv-1')).toEqual(
      new Map([
        [
          'fixer',
          [
            {
              taskID: 'fix-shared',
              alias: 'fix-nested',
              completedAt: 1_200,
              lastUsedAt: 300,
            },
            {
              taskID: 'fix-new',
              alias: 'fix-2',
              completedAt: 1_000,
              lastUsedAt: 100,
            },
            {
              taskID: 'fix-old',
              alias: 'fix-1',
              completedAt: 100,
              lastUsedAt: 900,
            },
          ],
        ],
      ]),
    );
  });

  test('mouse contract: onMouseUp via element/setProp fires on click, onClick does not', async () => {
    // @opentui 0.5.8: Renderable exposes setters for onMouseUp/Over/Out but
    // NOT for onClick — assigning onClick via setProp is a silent no-op.
    // Our sidebar helpers (element/setProp) must use the mouse setters, and
    // clicks must bubble from the text child to the parent box handler.
    const { createElement, insert, setProp } = await import('@opentui/solid');

    const events: string[] = [];
    const setup = await testRender(
      () => {
        const root = createElement('box');
        setProp(root, 'width', '100%');
        setProp(root, 'height', 3);
        setProp(root, 'onMouseUp', () => events.push('up'));
        setProp(root, 'onMouseOver', () => events.push('over'));
        setProp(root, 'onClick', () => events.push('click-should-not-fire'));
        const label = createElement('text');
        insert(label, 'clickme');
        insert(root, label);
        return root as never;
      },
      { width: 20, height: 6 },
    );

    try {
      await setup.renderOnce();
      const lines = setup.captureCharFrame().split('\n');
      const row = lines.findIndex((l) => l.includes('clickme'));
      expect(row).toBeGreaterThan(-1);
      const col = lines[row].indexOf('clickme');

      await setup.mockMouse.moveTo(col + 2, row);
      await setup.mockMouse.click(col + 2, row);

      expect(events).toContain('up');
      expect(events).toContain('over');
      expect(events).not.toContain('click-should-not-fire');
    } finally {
      setup.renderer.destroy();
    }
  });

  async function mountClickableSidebar(opts: {
    projectDir: string;
    sessionID: string;
    navigate?: (name: string, params?: Record<string, unknown>) => void;
    data?: ReturnType<typeof fakeHostData>;
    client?: unknown;
    forceSelectedModel?: boolean;
    transparentTheme?: boolean;
    sameSurfaceTheme?: boolean;
    /** Golden frames must capture settled RPC state, not race Loading… against Unavailable. */
    waitForInitialRefresh?: boolean;
  }) {
    const disposers: Array<() => void> = [];
    const refreshWaiters: Array<() => void> = [];
    let didRefresh = () => {};
    const initialRefresh = new Promise<void>((resolve) => {
      didRefresh = resolve;
    });
    const claim: { render: (input: { sessionID: string }) => unknown } = {
      render: () => undefined,
    };
    const [sessionID, setSessionID] = createSignal(opts.sessionID);
    const dispose = await tuiPlugin.setup({
      location: { directory: opts.projectDir },
      data: opts.data,
      renderer: {
        requestRender: () => {
          didRefresh();
          for (const resolve of refreshWaiters.splice(0)) resolve();
        },
      },
      client: opts.client,
      theme: {
        text: { default: '#ffffff', subdued: '#aaaaaa' },
        background: opts.transparentTheme
          ? {
              default: RGBA.fromValues(0.1, 0.1, 0.1, 0),
              raised: { base: '#222222', high: '#555555' },
            }
          : opts.sameSurfaceTheme
            ? {
                default: '#002b36',
                raised: { base: '#073642', high: '#073642' },
              }
            : { default: '#111111' },
        border: { default: '#555555' },
        success: '#00ff00',
        warning: '#ffcc00',
      },
      ui: {
        ...(opts.forceSelectedModel
          ? {
              model: {
                current: () => ({ providerID: 'local', modelID: 'selected' }),
              },
            }
          : {}),
        router: {
          current: () => ({ type: 'session', sessionID: sessionID() }),
          navigate:
            opts.navigate &&
            ((route) => {
              opts.navigate?.(route.type, { sessionID: route.sessionID });
            }),
        },
        slot: (input) => {
          expect(input.append).toBe('sidebar.content');
          claim.render = input.render;
          return () => {};
        },
      },
    });
    if (dispose) disposers.push(dispose);
    if (opts.waitForInitialRefresh) await initialRefresh;
    const slotPlugin = {
      slots: {
        sidebar_content: () => claim.render({ sessionID: sessionID() }),
      },
    };
    return {
      slotPlugin,
      disposers,
      setSessionID,
      nextRefresh: () =>
        new Promise<void>((resolve) => refreshWaiters.push(resolve)),
    };
  }

  function fakeHostData(
    ...entries: (HostSessionInfo & { location?: { directory: string } })[]
  ) {
    const sessions = new Map(entries.map((entry) => [entry.id, entry]));
    const running = new Set<string>();
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const rootOf = (id: string) => {
      while (sessions.get(id)?.parentID) {
        id = sessions.get(id)?.parentID as string;
      }
      return id;
    };
    return {
      sessions,
      running,
      listeners,
      session: {
        get: (id: string) => sessions.get(id),
        family: (id: string) =>
          [...sessions.keys()].filter((key) => rootOf(key) === rootOf(id)),
        status: (id: string): 'running' | 'idle' =>
          running.has(id) ? 'running' : 'idle',
      },
      on: (type: string, handler: (event: unknown) => void) => {
        const handlers = listeners.get(type) ?? new Set();
        handlers.add(handler);
        listeners.set(type, handlers);
        return () => handlers.delete(handler);
      },
      emit: (type: string, location?: { directory: string }) => {
        for (const listener of listeners.get(type) ?? []) {
          listener({ type, location, data: { sessionID: 'child' } });
        }
      },
    };
  }

  for (const scenario of [
    'observed team',
    'new canonical label',
    'team fill',
    'case-only rename',
    'removed roster',
  ] as const) {
    test(`live registry final rows: ${scenario} (#1943)`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-roster-'));
      const restore = withIsolatedDataHome(root);
      const configDir = path.join(root, '.opencode');
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(
        path.join(configDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({ sessionPresetRouting: true, compactSidebar: false }),
      );
      let mounted:
        | Awaited<ReturnType<typeof mountClickableSidebar>>
        | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        updateSnapshot(root, (snapshot) => {
          snapshot.agentModels = { glm: 'openai/stale', GLM: '' };
          if (scenario === 'team fill' || scenario === 'case-only rename')
            delete snapshot.agentModels.GLM;
          snapshot.agentVariants = { glm: 'stale' };
          if (scenario === 'new canonical label') {
            snapshot.agentDisplayNames = { glm: 'GLM' };
          }
          if (scenario !== 'team fill') {
            snapshot.sessionModels = {
              root: {
                glm: { model: 'openai/stale-root' },
                ...(scenario === 'case-only rename'
                  ? {}
                  : { GLM: { model: 'zai/glm-5.3', variant: 'high' } }),
              },
              child: { glm: { model: 'openai/stale-child' } },
            };
            snapshot.sessionParents = { child: 'root' };
            snapshot.activeSessions = { child: 'glm' };
          }
        });
        const persisted = readTuiSnapshot(root);
        mounted = await mountClickableSidebar({
          projectDir: root,
          sessionID: 'root',
          waitForInitialRefresh: true,
          client: {
            agent: {
              list: async () => {
                return {
                  data: [
                    ...(scenario === 'removed roster'
                      ? []
                      : [
                          {
                            id: 'GLM',
                            name: 'GLM display',
                            model: { providerID: 'remote', id: 'glm-live' },
                          },
                        ]),
                    {
                      id: 'foreign',
                      name: 'Foreign agent',
                      model: { providerID: 'remote', id: 'unrelated' },
                    },
                  ],
                };
              },
            },
            rpc: () => ({
              read: async () => ({
                sessionID: 'root',
                status: 'bound',
                presetName: 'saved',
                affects: 'future-children-only',
                team: {
                  agentModels: {
                    glm: 'openai/stale-team',
                    ...(scenario === 'team fill' ? { GLM: '' } : {}),
                  },
                  agentVariants: {},
                  inheritance: {},
                },
              }),
            }),
          },
        });
        screen = await testRender(
          () => mounted?.slotPlugin.slots.sidebar_content() as never,
          { width: 68, height: 24 },
        );
        await screen.renderOnce();
        const frame = screen.captureCharFrame();
        expect(frame).not.toContain('glm ');
        expect(frame).not.toContain('stale');
        expect(frame).not.toContain('foreign');
        if (scenario === 'removed roster') {
          expect(frame).not.toContain('GLM');
          expect(frame).not.toContain('orchestrator');
          expect(frame).not.toContain('explorer');
        } else if (
          scenario === 'team fill' ||
          scenario === 'case-only rename'
        ) {
          expect(frame).toMatch(/• GLM\s+provider\s+remote\s+model\s+glm-live/);
        } else {
          expect(frame).toMatch(
            /• GLM\s+provider\s+zai\s+model\s+glm-5\.3\s+variant\s+high/,
          );
        }
        expect(readTuiSnapshot(root)).toEqual(persisted);
      } finally {
        screen?.renderer.destroy();
        for (const dispose of mounted?.disposers ?? []) dispose();
        restore();
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }

  test('host catalog update repaints saved session rows with a warm cache and unchanged Slim config (#1943)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-roster-change-'));
    const restore = withIsolatedDataHome(root);
    const configDir = path.join(root, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    const configPath = path.join(configDir, 'oh-my-opencode-slim.json');
    fs.writeFileSync(configPath, '{"sessionPresetRouting":true}');
    const data = fakeHostData({
      id: 'root',
      agent: 'orchestrator',
      location: { directory: root },
      time: { created: 1 },
    });
    let live = true;
    let reads = 0;
    const refreshed = Promise.withResolvers<void>();
    let presetReads = 0;
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;
    let screen: Awaited<ReturnType<typeof testRender>> | undefined;
    try {
      updateSnapshot(root, (snapshot) => {
        snapshot.agentModels = { explorer: 'openai/gpt-6' };
        snapshot.sessionModels = { root: { GLM: { model: 'zai/glm-5.3' } } };
      });
      mounted = await mountClickableSidebar({
        projectDir: root,
        sessionID: 'root',
        data,
        waitForInitialRefresh: true,
        client: {
          rpc: () => ({
            read: async () => {
              if (++presetReads === 2) refreshed.resolve();
              return {
                sessionID: 'root',
                status: 'unbound',
                presetName: null,
                affects: 'future-children-only',
              };
            },
          }),
          agent: {
            list: async () => {
              reads += 1;
              return {
                data: [
                  { id: 'explorer' },
                  ...(live ? [{ id: 'GLM', name: 'Display label' }] : []),
                ],
              };
            },
          },
        },
      });
      screen = await testRender(
        () => mounted?.slotPlugin.slots.sidebar_content() as never,
        { width: 68, height: 20 },
      );
      await screen.renderOnce();
      expect(screen.captureCharFrame()).toContain('glm-5.3');
      expect(reads).toBe(1);
      expect(data.listeners.get('agent.updated')?.size).toBe(1);
      live = false;
      data.emit('agent.updated', { directory: root });
      await refreshed.promise;
      await tick();
      await screen.renderOnce();
      expect(reads).toBe(2);
      expect(screen.captureCharFrame()).not.toContain('GLM');
      expect(screen.captureCharFrame()).toContain('gpt-6');
      for (const dispose of mounted.disposers.splice(0)) dispose();
      expect(data.listeners.get('agent.updated')?.size).toBe(0);
    } finally {
      screen?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('host overlay excludes stale rows before the first refresh completes', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-host-initial-'));
    const restore = withIsolatedDataHome(root);
    const navigated: unknown[] = [];
    const data = fakeHostData({
      id: 'root',
      agent: 'orchestrator',
      time: { created: 1 },
    });
    let releaseModels = (_value: unknown[]) => {};
    let startedModels = () => {};
    const modelStarted = new Promise<void>((resolve) => {
      startedModels = resolve;
    });
    const pendingModels = new Promise<unknown[]>((resolve) => {
      releaseModels = resolve;
    });
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;
    let screen: Awaited<ReturnType<typeof testRender>> | undefined;
    try {
      updateSnapshot(root, (snapshot) => {
        snapshot.agentModels = { oracle: 'local/model' };
        snapshot.activeSessions = { stale: 'oracle' };
        snapshot.sessionParents = { stale: 'root' };
        snapshot.reusableByAgent = {
          root: {
            oracle: [{ taskID: 'stale', alias: 'ora-1', running: true }],
          },
        };
      });
      mounted = await mountClickableSidebar({
        projectDir: root,
        sessionID: 'root',
        data,
        client: {
          model: {
            list: () => {
              startedModels();
              return pendingModels;
            },
          },
        },
        navigate: (...args) => navigated.push(args),
      });
      await modelStarted;
      screen = await testRender(
        () => mounted?.slotPlugin.slots.sidebar_content() as never,
        { width: 52, height: 16 },
      );
      await screen.renderOnce();
      const lines = screen.captureCharFrame().split('\n');
      const row = lines.findIndex((line) => line.includes('oracle'));
      expect(lines[row]).not.toMatch(ACTIVITY_FRAME_PATTERN);
      expect(lines[row]).not.toContain('✦');
      expect(screen.captureCharFrame()).not.toContain('ora-1');
      await screen.mockMouse.click(lines[row].indexOf('oracle') + 1, row);
      expect(navigated).toEqual([]);
    } finally {
      releaseModels([]);
      screen?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('host overlay refreshes immediately when the visible root changes', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-host-scope-'));
    const restore = withIsolatedDataHome(root);
    const data = fakeHostData(
      { id: 'root-a', agent: 'orchestrator', time: { created: 1 } },
      { id: 'root-b', agent: 'orchestrator', time: { created: 2 } },
      {
        id: 'child-a',
        parentID: 'root-a',
        agent: 'oracle',
        outcome: 'succeeded',
        time: { created: 3, idle: 4 },
      },
      {
        id: 'child-b',
        parentID: 'root-b',
        agent: 'explorer',
        outcome: 'succeeded',
        time: { created: 5, idle: 6 },
      },
    );
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;
    let screen: Awaited<ReturnType<typeof testRender>> | undefined;
    const stat = spyOn(fs.promises, 'stat');
    try {
      recordTuiAgentModels(
        {
          agentModels: {
            orchestrator: 'old',
            oracle: 'local/model',
            explorer: 'local/model',
          },
        },
        root,
      );
      mounted = await mountClickableSidebar({
        projectDir: root,
        sessionID: 'root-a',
        data,
        forceSelectedModel: true,
        waitForInitialRefresh: true,
        navigate: () => {},
      });
      screen = await testRender(
        () => mounted?.slotPlugin.slots.sidebar_content() as never,
        { width: 52, height: 16 },
      );
      await screen.renderOnce();
      expect(
        screen
          .captureCharFrame()
          .split('\n')
          .find((line) => line.includes('oracle')),
      ).toContain('✦');
      stat.mockClear();
      const refreshed = mounted.nextRefresh();
      mounted.setSessionID('root-b');
      await screen.renderOnce();
      expect(
        stat.mock.calls.some(([file]) => file === getTuiStatePath(root)),
      ).toBe(true);
      await refreshed;
      await screen.renderOnce();
      const lines = screen.captureCharFrame().split('\n');
      expect(lines.find((line) => line.includes('explorer'))).toContain('✦');
      expect(lines.find((line) => line.includes('oracle'))).not.toContain('✦');
    } finally {
      stat.mockRestore();
      screen?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('host finished child shows history and its row navigates', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-host-finished-'));
    const restore = withIsolatedDataHome(root);
    const navigated: unknown[] = [];
    const data = fakeHostData(
      { id: 'root', agent: 'orchestrator', time: { created: 1 } },
      {
        id: 'child',
        parentID: 'root',
        agent: 'oracle',
        outcome: 'succeeded',
        time: { created: 2, idle: 3 },
      },
    );
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;
    let screen: Awaited<ReturnType<typeof testRender>> | undefined;
    try {
      recordTuiAgentModels(
        { agentModels: { orchestrator: 'old', oracle: 'local/model' } },
        root,
      );
      mounted = await mountClickableSidebar({
        projectDir: root,
        sessionID: 'root',
        data,
        forceSelectedModel: true,
        waitForInitialRefresh: true,
        navigate: (...args) => navigated.push(args),
      });
      screen = await testRender(
        () => mounted?.slotPlugin.slots.sidebar_content() as never,
        { width: 52, height: 16 },
      );
      await screen.renderOnce();
      const lines = screen.captureCharFrame().split('\n');
      const row = lines.findIndex((line) => line.includes('oracle'));
      expect(lines[row]).toContain('✦');
      await screen.mockMouse.click(lines[row].indexOf('oracle') + 1, row);
      expect(navigated).toEqual([['session', { sessionID: 'child' }]]);
    } finally {
      screen?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('host interrupted child alone gets a coffin in expanded history', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-host-stopped-'));
    const restore = withIsolatedDataHome(root);
    const data = fakeHostData(
      { id: 'root', agent: 'orchestrator', time: { created: 1 } },
      {
        id: 'older',
        parentID: 'root',
        agent: 'oracle',
        outcome: 'succeeded',
        time: { created: 2, idle: 3 },
      },
      {
        id: 'ok',
        parentID: 'root',
        agent: 'oracle',
        outcome: 'succeeded',
        time: { created: 4, idle: 5 },
      },
      {
        id: 'stopped',
        parentID: 'root',
        agent: 'oracle',
        outcome: 'interrupted',
        time: { created: 6, idle: 7 },
      },
    );
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;
    let screen: Awaited<ReturnType<typeof testRender>> | undefined;
    try {
      recordTuiAgentModels(
        { agentModels: { orchestrator: 'old', oracle: 'local/model' } },
        root,
      );
      mounted = await mountClickableSidebar({
        projectDir: root,
        sessionID: 'root',
        data,
        forceSelectedModel: true,
        waitForInitialRefresh: true,
        navigate: () => {},
      });
      screen = await testRender(
        () => mounted?.slotPlugin.slots.sidebar_content() as never,
        { width: 52, height: 16 },
      );
      await screen.renderOnce();
      let lines = screen.captureCharFrame().split('\n');
      const row = lines.findIndex((line) => line.includes('oracle'));
      expect(lines[row]).toContain('▸2');
      await screen.mockMouse.click(lines[row].indexOf('oracle') + 1, row);
      await screen.renderOnce();
      lines = screen.captureCharFrame().split('\n');
      expect(lines.find((line) => line.includes('ora-1'))).toBeUndefined();
      expect(lines.find((line) => line.includes('ora-2'))).toContain('• ora-2');
      expect(lines.find((line) => line.includes('ora-3'))).toContain('⚰ ora-3');
      expect(lines.filter((line) => line.includes('⚰'))).toHaveLength(1);
    } finally {
      screen?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('host running to idle event preserves a clickable row', async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'omos-host-transition-'),
    );
    const restore = withIsolatedDataHome(root);
    const navigated: unknown[] = [];
    const data = fakeHostData(
      { id: 'root', agent: 'orchestrator', time: { created: 1 } },
      {
        id: 'child',
        parentID: 'root',
        agent: 'oracle',
        time: { created: 2, busy: 3 },
      },
    );
    data.running.add('child');
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;
    let screen: Awaited<ReturnType<typeof testRender>> | undefined;
    try {
      recordTuiAgentModels(
        { agentModels: { orchestrator: 'old', oracle: 'local/model' } },
        root,
      );
      mounted = await mountClickableSidebar({
        projectDir: root,
        sessionID: 'root',
        data,
        forceSelectedModel: true,
        waitForInitialRefresh: true,
        navigate: (...args) => navigated.push(args),
      });
      screen = await testRender(
        () => mounted?.slotPlugin.slots.sidebar_content() as never,
        { width: 52, height: 16 },
      );
      await screen.renderOnce();
      let lines = screen.captureCharFrame().split('\n');
      let row = lines.findIndex((line) => line.includes('oracle'));
      expect(lines[row]).toMatch(ACTIVITY_FRAME_PATTERN);
      await screen.mockMouse.click(lines[row].indexOf('oracle') + 1, row);
      expect(navigated).toEqual([['session', { sessionID: 'child' }]]);
      for (const type of [
        'session.created',
        'session.deleted',
        'session.execution.started',
        'session.execution.succeeded',
        'session.execution.failed',
        'session.execution.interrupted',
      ]) {
        expect(data.listeners.get(type)?.size).toBe(1);
      }
      data.running.delete('child');
      const child = data.sessions.get('child') as HostSessionInfo;
      expect(child.time.idle).toBeUndefined();
      expect(child.outcome).toBeUndefined();
      const refreshed = mounted.nextRefresh();
      data.emit('session.execution.succeeded');
      await refreshed;
      await screen.renderOnce();
      lines = screen.captureCharFrame().split('\n');
      row = lines.findIndex((line) => line.includes('oracle'));
      expect(lines[row]).toContain('✦');
      await screen.mockMouse.click(lines[row].indexOf('oracle') + 1, row);
      expect(navigated).toEqual([
        ['session', { sessionID: 'child' }],
        ['session', { sessionID: 'child' }],
      ]);
      child.time.idle = 4;
      child.outcome = 'succeeded';
      for (const dispose of mounted.disposers.splice(0)) dispose();
      expect(data.listeners.get('session.execution.succeeded')?.size).toBe(0);
    } finally {
      screen?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('hover contrasts with the sidebar on matching and transparent themes', async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'omos-transparent-hover-'),
    );
    const restore = withIsolatedDataHome(root);
    const disposers: Array<() => void> = [];
    const screens: Array<Awaited<ReturnType<typeof testRender>>> = [];
    try {
      recordTuiAgentModels({ agentModels: { oracle: 'openai/gpt-6' } }, root);
      const checkHover = async (transparentTheme: boolean) => {
        const mounted = await mountClickableSidebar({
          projectDir: root,
          sessionID: 'root',
          transparentTheme,
          sameSurfaceTheme: !transparentTheme,
        });
        disposers.push(...mounted.disposers);
        const screen = await testRender(
          () => mounted.slotPlugin?.slots.sidebar_content() as never,
          { width: 60, height: 18 },
        );
        screens.push(screen);
        await screen.renderOnce();
        const row = screen
          .captureCharFrame()
          .split('\n')
          .findIndex((line) => line.includes('oracle'));
        expect(row).toBeGreaterThanOrEqual(0);
        await screen.mockMouse.moveTo(5, row);
        await screen.renderOnce();
        const surface = transparentTheme ? '34,34,34' : '7,54,66';
        expect(
          screen.captureSpans().lines[row].spans.some((span) => {
            const [r, g, b, a] = span.bg.toInts();
            return a === 255 && [r, g, b].join(',') !== surface;
          }),
        ).toBe(true);
      };
      await checkHover(false);
      await checkHover(true);
      expect(
        (
          resolveHoverBackground({
            background: RGBA.fromValues(0, 0, 0, 0.2),
            text: '#ffffff',
            hover: RGBA.fromValues(0, 0, 0, 0),
          }) as RGBA
        ).a,
      ).toBe(1);
    } finally {
      for (const dispose of disposers) dispose();
      for (const screen of screens) screen.renderer.destroy();
      restore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  function withIsolatedDataHome(root: string): () => void {
    const originalDataHome = process.env.XDG_DATA_HOME;
    const originalConfigHome = process.env.XDG_CONFIG_HOME;
    const originalOpenCodeConfigDir = process.env.OPENCODE_CONFIG_DIR;
    process.env.XDG_DATA_HOME = path.join(root, 'data');
    process.env.XDG_CONFIG_HOME = path.join(root, 'config');
    process.env.OPENCODE_CONFIG_DIR = path.join(root, 'opencode-config');
    return () => {
      if (originalDataHome === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = originalDataHome;
      if (originalConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = originalConfigHome;
      if (originalOpenCodeConfigDir === undefined) {
        delete process.env.OPENCODE_CONFIG_DIR;
      } else {
        process.env.OPENCODE_CONFIG_DIR = originalOpenCodeConfigDir;
      }
    };
  }

  test('mounted sidebar heading toggles local content visibility', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-sidebar-toggle-'));
    const projectDir = path.join(root, 'project');
    fs.mkdirSync(path.join(projectDir, '.opencode'), { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      '{invalid',
    );
    const restoreDataHome = withIsolatedDataHome(root);
    let setup: Awaited<ReturnType<typeof testRender>> | undefined;
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;

    try {
      recordTuiAgentModels(
        { agentModels: { explorer: 'openai/gpt-6-luna-fast' } },
        projectDir,
      );
      mounted = await mountClickableSidebar({
        projectDir,
        sessionID: 'conv-1',
      });
      setup = await testRender(
        () => mounted?.slotPlugin?.slots.sidebar_content() as never,
        { width: 52, height: 14 },
      );

      await setup.renderOnce();
      expect(setup.captureCharFrame()).toContain('OMO-Slim');
      expect(setup.captureCharFrame()).toMatch(/v\d+\.\d+/);
      expect(setup.captureCharFrame()).toContain('Config invalid');
      expect(setup.captureCharFrame()).toContain('explorer');
      expect(setup.captureCharFrame()).not.toContain('Agents');
      const openHeader =
        setup
          .captureCharFrame()
          .split('\n')
          .find((line) => line.includes('OMO-Slim')) ?? '';
      const openHeaderIndex = setup
        .captureCharFrame()
        .split('\n')
        .findIndex((line) => line.includes('OMO-Slim'));
      expect(
        setup
          .captureSpans()
          .lines[openHeaderIndex]?.spans.find((span) => span.text.includes('▼'))
          ?.fg.toInts(),
      ).toEqual([255, 255, 255, 255]);
      expect(openHeader.indexOf('▼')).toBeGreaterThanOrEqual(0);
      expect(openHeader.indexOf('▼')).toBeLessThan(
        openHeader.indexOf('OMO-Slim'),
      );

      const header = setup
        .captureCharFrame()
        .split('\n')
        .findIndex((line) => line.includes('OMO-Slim'));
      await setup.mockMouse.click(2, header);
      await setup.renderOnce();

      expect(setup.captureCharFrame()).toContain('OMO-Slim');
      expect(setup.captureCharFrame()).toMatch(/v\d+\.\d+/);
      expect(setup.captureCharFrame()).not.toContain('Config invalid');
      expect(setup.captureCharFrame()).not.toContain('explorer');
      expect(setup.captureCharFrame()).not.toContain('Agents');
      const closedHeader =
        setup
          .captureCharFrame()
          .split('\n')
          .find((line) => line.includes('OMO-Slim')) ?? '';
      expect(closedHeader.indexOf('▶')).toBeGreaterThanOrEqual(0);
      expect(closedHeader.indexOf('▶')).toBeLessThan(
        closedHeader.indexOf('OMO-Slim'),
      );

      await setup.mockMouse.click(2, header);
      await setup.renderOnce();
      expect(setup.captureCharFrame()).toContain('Config invalid');
      expect(setup.captureCharFrame()).toContain('explorer');
      expect(
        setup
          .captureCharFrame()
          .split('\n')
          .find((line) => line.includes('OMO-Slim'))
          ?.indexOf('▼'),
      ).toBeLessThan(
        setup
          .captureCharFrame()
          .split('\n')
          .find((line) => line.includes('OMO-Slim'))
          ?.indexOf('OMO-Slim') ?? -1,
      );
    } finally {
      setup?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restoreDataHome();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('preset row shows a differing session preset with the default as a suffix, hovers, and activates', async () => {
    let activations = 0;
    const hover = resolveHoverBackground({
      background: '#111111',
      text: '#ffffff',
    });
    const setup = await testRender(
      () =>
        buildPresetRow(
          {
            name: 'custom',
            sessionPreset: 'team',
            onActivate: () => activations++,
          },
          { text: '#ffffff', textMuted: '#aaaaaa' },
          hover,
        ),
      { width: 48, height: 6 },
    );

    try {
      await setup.renderOnce();
      const frame = () => setup.captureCharFrame().split('\n');
      const line = frame().findIndex((row) => row.includes('Preset'));
      expect(line).toBeGreaterThanOrEqual(0);
      expect(frame()[line]).toContain('Preset team · default custom');
      // Single row: nothing renders below it.
      expect(frame()[line + 1]?.trim()).toBe('');
      const backgrounds = (row: number) =>
        setup.captureSpans().lines[row]?.spans.map((span) => span.bg.toInts());
      const before = backgrounds(line);
      expect(before?.length).toBeGreaterThan(0);

      const col = frame()[line]?.indexOf('team') ?? -1;
      await setup.mockMouse.moveTo(col + 1, line);
      await setup.renderOnce();
      expect(backgrounds(line)).not.toEqual(before);

      await setup.mockMouse.moveTo(0, 5);
      await setup.renderOnce();
      expect(backgrounds(line)).toEqual(before);
      await setup.mockMouse.click(col + 1, line);
      expect(activations).toBe(1);
    } finally {
      setup.renderer.destroy();
    }
  });

  test('sidebar heading never highlights on hover but still toggles on click', async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'omos-sidebar-nohover-'),
    );
    const projectDir = path.join(root, 'project');
    fs.mkdirSync(path.join(projectDir, '.opencode'), { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      '{invalid',
    );
    const restoreDataHome = withIsolatedDataHome(root);
    let setup: Awaited<ReturnType<typeof testRender>> | undefined;
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;

    try {
      recordTuiAgentModels(
        { agentModels: { explorer: 'openai/gpt-6-luna-fast' } },
        projectDir,
      );
      mounted = await mountClickableSidebar({
        projectDir,
        sessionID: 'conv-1',
      });
      setup = await testRender(
        () => mounted?.slotPlugin?.slots.sidebar_content() as never,
        { width: 52, height: 14 },
      );

      await setup.renderOnce();
      const frame = setup.captureCharFrame().split('\n');
      const header = frame.findIndex((line) => line.includes('OMO-Slim'));
      expect(header).toBeGreaterThan(-1);
      const headerCol = Math.max(frame[header].indexOf('OMO-Slim'), 0);
      const agentRow = frame.findIndex((line) => line.includes('explorer'));
      expect(agentRow).toBeGreaterThan(-1);

      const bgOf = (row: number) =>
        setup
          ?.captureSpans()
          .lines[row]?.spans.map((span) => [
            span.bg.r,
            span.bg.g,
            span.bg.b,
            span.bg.a,
          ]);
      // Park the pointer away from the header so the baseline is unhovered.
      await setup.mockMouse.moveTo(2, agentRow);
      await setup.renderOnce();
      const beforeHover = bgOf(header);
      await setup.mockMouse.moveTo(headerCol + 2, header);
      await setup.renderOnce();
      expect(bgOf(header)).toEqual(beforeHover);

      // Activation is intact: clicking still collapses the sidebar.
      await setup.mockMouse.click(2, header);
      await setup.renderOnce();
      expect(setup.captureCharFrame()).toContain('OMO-Slim');
      expect(setup.captureCharFrame()).not.toContain('explorer');
    } finally {
      setup?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restoreDataHome();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('places the session disclosure after the agent name in both layouts', async () => {
    for (const compactSidebar of [true, false]) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-sidebar-row-'));
      const projectDir = path.join(root, 'project');
      fs.mkdirSync(path.join(projectDir, '.opencode'), { recursive: true });
      fs.writeFileSync(
        path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
        JSON.stringify({ compactSidebar }),
      );
      const restoreDataHome = withIsolatedDataHome(root);
      let setup: Awaited<ReturnType<typeof testRender>> | undefined;
      let mounted:
        | Awaited<ReturnType<typeof mountClickableSidebar>>
        | undefined;

      try {
        recordTuiAgentModels(
          { agentModels: { oracle: 'openai/gpt-6-luna-fast' } },
          projectDir,
        );
        for (const sessionID of ['ora-1', 'ora-2']) {
          recordTuiSessionParent(sessionID, 'conv-1', projectDir);
          recordTuiAgentActivity(
            { sessionID, agentName: 'oracle', active: true },
            projectDir,
          );
        }
        mounted = await mountClickableSidebar({
          projectDir,
          sessionID: 'conv-1',
          navigate: () => {},
        });
        setup = await testRender(
          () => mounted?.slotPlugin?.slots.sidebar_content() as never,
          { width: 100, height: 16 },
        );

        await setup.renderOnce();
        const agentLine = setup
          .captureCharFrame()
          .split('\n')
          .find((line) => line.includes('oracle'));
        expect(agentLine).toBeDefined();
        expect(agentLine).toMatch(/oracle ▸2/);

        const agentCol = agentLine?.indexOf('oracle') ?? -1;
        expect(agentCol).toBeGreaterThanOrEqual(0);
        const agentRow = setup
          .captureCharFrame()
          .split('\n')
          .findIndex((line) => line.includes('oracle'));
        await setup.mockMouse.click(agentCol + 1, agentRow);
        await setup.renderOnce();
        const expandedAgentLine = setup
          .captureCharFrame()
          .split('\n')
          .find((line) => line.includes('oracle'));
        expect(expandedAgentLine).toMatch(/oracle ▾2/);
      } finally {
        setup?.renderer.destroy();
        for (const dispose of mounted?.disposers ?? []) dispose();
        restoreDataHome();
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  });

  // v2 only: guards the v2 route shape; the v1 shape is covered by the
  // other click tests below.
  test('mounted sidebar: 1 session navigates (v2)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-click-'));
    const projectDir = path.join(root, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    const restoreDataHome = withIsolatedDataHome(root);
    const navigated: unknown[] = [];
    let setup: Awaited<ReturnType<typeof testRender>> | undefined;
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;

    try {
      recordTuiAgentModels(
        { agentModels: { oracle: 'openai/gpt-6' } },
        projectDir,
      );
      recordTuiSessionParent('ora-only', 'conv-1', projectDir);
      recordTuiAgentActivity(
        {
          sessionID: 'ora-only',
          agentName: 'oracle',
          active: true,
          details: { alias: 'ora-1', status: 'busy' },
        },
        projectDir,
      );

      mounted = await mountClickableSidebar({
        projectDir,
        sessionID: 'conv-1',
        navigate: (...args) => {
          navigated.push(args);
        },
      });
      setup = await testRender(
        () => mounted?.slotPlugin?.slots.sidebar_content() as never,
        { width: 52, height: 16 },
      );
      await setup.renderOnce();

      const lines = setup.captureCharFrame().split('\n');
      const oracleRow = lines.findIndex((l) => l.includes('oracle'));
      expect(oracleRow).toBeGreaterThan(-1);
      const col = Math.max(lines[oracleRow].indexOf('oracle'), 0);
      await setup.mockMouse.click(col + 2, oracleRow);
      expect(navigated).toEqual([['session', { sessionID: 'ora-only' }]]);
    } finally {
      setup?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restoreDataHome();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('mounted sidebar: N sessions expand on first click, child click navigates', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-click-n-'));
    const projectDir = path.join(root, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    const restoreDataHome = withIsolatedDataHome(root);
    const navigated: unknown[] = [];
    let setup: Awaited<ReturnType<typeof testRender>> | undefined;
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;

    try {
      recordTuiAgentModels(
        { agentModels: { oracle: 'openai/gpt-6' } },
        projectDir,
      );
      recordTuiSessionParent('ora-a', 'conv-1', projectDir);
      recordTuiSessionParent('ora-b', 'conv-1', projectDir);
      recordTuiAgentActivity(
        {
          sessionID: 'ora-a',
          agentName: 'oracle',
          active: true,
          details: {
            alias: 'ora-1',
            status: 'busy',
          },
        },
        projectDir,
      );
      recordTuiAgentActivity(
        {
          sessionID: 'ora-b',
          agentName: 'oracle',
          active: true,
          details: {
            alias: 'ora-2',
            status: 'retry',
          },
        },
        projectDir,
      );

      mounted = await mountClickableSidebar({
        projectDir,
        sessionID: 'conv-1',
        navigate: (...args) => {
          navigated.push(args);
        },
      });
      setup = await testRender(
        () => mounted?.slotPlugin?.slots.sidebar_content() as never,
        { width: 80, height: 18 },
      );
      await setup.renderOnce();

      let lines = setup.captureCharFrame().split('\n');
      const oracleRow = lines.findIndex((l) => l.includes('oracle'));
      expect(oracleRow).toBeGreaterThan(-1);
      const col = Math.max(lines[oracleRow].indexOf('oracle'), 0);
      await setup.mockMouse.click(col + 2, oracleRow);
      expect(navigated).toEqual([]);

      await setup.renderOnce();
      lines = setup.captureCharFrame().split('\n');
      const childRow = lines.findIndex((l) => l.includes('ora-1'));
      expect(childRow).toBeGreaterThan(-1);
      const firstChildLine = lines[childRow];
      const secondChildRow = lines.findIndex(
        (line, index) => index > childRow && line.includes('ora-2'),
      );
      expect(secondChildRow).toBeGreaterThan(childRow);
      const secondChildLine = lines[secondChildRow];
      const firstIndicator = firstChildLine.match(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/)?.[0];
      const secondIndicator = secondChildLine.match(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/)?.[0];
      expect(firstIndicator).toBeDefined();
      expect(secondIndicator).toBeDefined();
      expect(firstChildLine.indexOf(firstIndicator ?? '')).toBeLessThan(
        firstChildLine.indexOf('ora-1'),
      );
      expect(secondChildLine.indexOf(secondIndicator ?? '')).toBeLessThan(
        secondChildLine.indexOf('ora-2'),
      );
      expect(firstChildLine).not.toContain('active');
      expect(secondChildLine).not.toContain('retrying');

      const beforeHover = setup
        .captureSpans()
        .lines.map((line) =>
          line.spans.map((span) => [
            span.bg.r,
            span.bg.g,
            span.bg.b,
            span.bg.a,
          ]),
        );
      const childCol = Math.max(lines[childRow].indexOf('ora-1'), 0);
      await setup.mockMouse.moveTo(childCol + 1, childRow);
      await setup.renderOnce();
      const afterHover = setup
        .captureSpans()
        .lines.map((line) =>
          line.spans.map((span) => [
            span.bg.r,
            span.bg.g,
            span.bg.b,
            span.bg.a,
          ]),
        );
      expect(afterHover[childRow]).not.toEqual(beforeHover[childRow]);
      expect(afterHover[secondChildRow]).toEqual(beforeHover[secondChildRow]);
      await setup.mockMouse.click(childCol + 1, childRow);
      expect(navigated).toEqual([['session', { sessionID: 'ora-a' }]]);
    } finally {
      setup?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restoreDataHome();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('mounted sidebar without navigate does not act', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-click-none-'));
    const projectDir = path.join(root, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    const restoreDataHome = withIsolatedDataHome(root);
    let setup: Awaited<ReturnType<typeof testRender>> | undefined;
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;

    try {
      recordTuiAgentModels(
        { agentModels: { oracle: 'openai/gpt-6' } },
        projectDir,
      );
      recordTuiSessionParent('ora-only', 'conv-1', projectDir);
      recordTuiAgentActivity(
        {
          sessionID: 'ora-only',
          agentName: 'oracle',
          active: true,
          details: { alias: 'ora-1', status: 'busy' },
        },
        projectDir,
      );
      // A reusable entry exists, but without navigate the dot must not
      // render at all (decision: no navigate, no dot).
      updateSnapshot(projectDir, (snapshot) => {
        snapshot.reusableByAgent = {
          'conv-1': {
            oracle: [
              {
                taskID: 'ora-old',
                alias: 'ora-1',
                terminalState: 'completed',
                lastUsedAt: 300,
              },
            ],
          },
        };
      });

      mounted = await mountClickableSidebar({
        projectDir,
        sessionID: 'conv-1',
      });
      setup = await testRender(
        () => mounted?.slotPlugin?.slots.sidebar_content() as never,
        { width: 52, height: 16 },
      );
      await setup.renderOnce();
      const frame = setup.captureCharFrame();
      expect(frame).not.toContain('✦');
      const lines = frame.split('\n');
      const oracleRow = lines.findIndex((l) => l.includes('oracle'));
      expect(oracleRow).toBeGreaterThan(-1);
      await setup.mockMouse.click(2, oracleRow);
      await setup.renderOnce();
      expect(setup.captureCharFrame()).not.toContain('ora-1');
    } finally {
      setup?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restoreDataHome();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('mounted sidebar: idle row with history is clickable on the whole line', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-dot-'));
    const projectDir = path.join(root, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    const restoreDataHome = withIsolatedDataHome(root);
    const navigated: unknown[] = [];
    let setup: Awaited<ReturnType<typeof testRender>> | undefined;
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;

    try {
      recordTuiAgentModels(
        { agentModels: { oracle: 'openai/gpt-6' } },
        projectDir,
      );
      // Idle history only: no live session. The whole highlighted row
      // must navigate, not just the glyph.
      updateSnapshot(projectDir, (snapshot) => {
        snapshot.reusableByAgent = {
          'conv-1': {
            oracle: [
              {
                taskID: 'ora-latest',
                alias: 'ora-1',
                terminalState: 'completed',
                lastUsedAt: 300,
              },
            ],
          },
        };
      });

      mounted = await mountClickableSidebar({
        projectDir,
        sessionID: 'conv-1',
        navigate: (...args) => {
          navigated.push(args);
        },
      });
      setup = await testRender(
        () => mounted?.slotPlugin?.slots.sidebar_content() as never,
        { width: 52, height: 16 },
      );
      await setup.renderOnce();

      const lines = setup.captureCharFrame().split('\n');
      const oracleRow = lines.findIndex((l) => l.includes('oracle'));
      expect(oracleRow).toBeGreaterThan(-1);
      const nameCol = lines[oracleRow].indexOf('oracle');
      const starCol = lines[oracleRow].indexOf('✦');
      expect(starCol).toBeGreaterThanOrEqual(0);
      expect(starCol).toBeLessThan(nameCol);

      await setup.mockMouse.click(nameCol + 1, oracleRow);
      expect(navigated).toEqual([['session', { sessionID: 'ora-latest' }]]);
    } finally {
      setup?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restoreDataHome();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('mounted sidebar marks only the stopped session row with ⚰', async () => {
    expect(Bun.stringWidth(STATUS_STOPPED_GLYPH)).toBe(1);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-stopped-'));
    const projectDir = path.join(root, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    const restoreDataHome = withIsolatedDataHome(root);
    const navigated: unknown[] = [];
    let setup: Awaited<ReturnType<typeof testRender>> | undefined;
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;

    try {
      recordTuiAgentModels(
        { agentModels: { oracle: 'openai/gpt-6', fixer: 'openai/gpt-6' } },
        projectDir,
      );
      updateSnapshot(projectDir, (snapshot) => {
        snapshot.reusableByAgent = {
          'conv-1': {
            oracle: [
              {
                taskID: 'ses_stopped',
                alias: 'ora-2',
                terminalState: 'stopped',
                lastUsedAt: 400,
              },
              {
                taskID: 'ses_completed',
                alias: 'ora-1',
                terminalState: 'completed',
                lastUsedAt: 300,
              },
            ],
            fixer: [
              {
                taskID: 'ses_only_stopped',
                alias: 'fix-1',
                terminalState: 'stopped',
                lastUsedAt: 500,
              },
            ],
          },
        };
      });
      mounted = await mountClickableSidebar({
        projectDir,
        sessionID: 'conv-1',
        navigate: (...args) => navigated.push(args),
      });
      setup = await testRender(
        () => mounted?.slotPlugin?.slots.sidebar_content() as never,
        { width: 52, height: 16 },
      );
      await setup.renderOnce();
      let lines = setup.captureCharFrame().split('\n');
      const oracleRow = lines.findIndex((line) => line.includes('oracle'));
      const fixerRow = lines.findIndex((line) => line.includes('fixer'));
      expect(oracleRow).toBeGreaterThan(-1);
      expect(fixerRow).toBeGreaterThan(-1);
      expect(lines[fixerRow]).toContain('✦');
      expect(lines[fixerRow]).not.toContain('⚰');
      expect(lines[oracleRow]).toContain('✦');
      expect(lines[oracleRow]).not.toContain('⚰');
      expect(setup.captureCharFrame()).not.toContain('⚰');
      await setup.mockMouse.click(
        lines[fixerRow].indexOf('fixer') + 1,
        fixerRow,
      );
      expect(navigated).toEqual([
        ['session', { sessionID: 'ses_only_stopped' }],
      ]);
      await setup.mockMouse.click(
        lines[oracleRow].indexOf('oracle') + 1,
        oracleRow,
      );
      await setup.renderOnce();
      lines = setup.captureCharFrame().split('\n');
      const completedRow = lines.findIndex((line) => line.includes('ora-1'));
      const stoppedRow = lines.findIndex((line) => line.includes('ora-2'));
      expect(completedRow).toBeGreaterThan(-1);
      expect(stoppedRow).toBeGreaterThan(-1);
      expect(lines[completedRow]).toContain('• ora-1');
      expect(lines[stoppedRow]).toContain('⚰ ora-2');
      expect(lines[oracleRow]).toContain('✦');
      expect(lines[oracleRow]).not.toContain('⚰');
      const spans = setup.captureSpans().lines;
      const glyphColor = (row: number, glyph: string) =>
        spans[row]?.spans
          .find((span) => span.text.includes(glyph))
          ?.fg.toInts();
      expect(glyphColor(completedRow, STATUS_DOT_GLYPH)).toBeDefined();
      expect(glyphColor(stoppedRow, STATUS_STOPPED_GLYPH)).toEqual(
        glyphColor(completedRow, STATUS_DOT_GLYPH),
      );
      await setup.mockMouse.click(
        lines[stoppedRow].indexOf('ora-2'),
        stoppedRow,
      );
      expect(navigated.at(-1)).toEqual([
        'session',
        { sessionID: 'ses_stopped' },
      ]);
    } finally {
      setup?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restoreDataHome();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('mounted sidebar: live sessions hide the history dot and keep #1197 click', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-dot-live-'));
    const projectDir = path.join(root, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    const restoreDataHome = withIsolatedDataHome(root);
    const navigated: unknown[] = [];
    let setup: Awaited<ReturnType<typeof testRender>> | undefined;
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;

    try {
      recordTuiAgentModels(
        { agentModels: { oracle: 'openai/gpt-6' } },
        projectDir,
      );
      recordTuiSessionParent('ora-live', 'conv-1', projectDir);
      recordTuiAgentActivity(
        {
          sessionID: 'ora-live',
          agentName: 'oracle',
          active: true,
          details: { alias: 'ora-1', status: 'busy' },
        },
        projectDir,
      );
      updateSnapshot(projectDir, (snapshot) => {
        snapshot.reusableByAgent = {
          'conv-1': {
            oracle: [
              {
                taskID: 'ora-old',
                alias: 'ora-1',
                terminalState: 'completed',
                lastUsedAt: 300,
              },
            ],
          },
        };
      });

      mounted = await mountClickableSidebar({
        projectDir,
        sessionID: 'conv-1',
        navigate: (...args) => {
          navigated.push(args);
        },
      });
      setup = await testRender(
        () => mounted?.slotPlugin?.slots.sidebar_content() as never,
        { width: 52, height: 16 },
      );
      await setup.renderOnce();

      const lines = setup.captureCharFrame().split('\n');
      const oracleRow = lines.findIndex((l) => l.includes('oracle'));
      expect(oracleRow).toBeGreaterThan(-1);
      expect(lines[oracleRow]?.match(ACTIVITY_FRAME_PATTERN)).not.toBeNull();
      expect(
        lines[oracleRow]?.match(ACTIVITY_FRAME_PATTERN)?.index,
      ).toBeLessThan(lines[oracleRow]?.indexOf('oracle') ?? -1);
      expect(lines[oracleRow]).not.toContain('✦');

      const col = Math.max(lines[oracleRow].indexOf('oracle'), 0);
      await setup.mockMouse.click(col + 2, oracleRow);
      await setup.renderOnce();
      const expandedLines = setup.captureCharFrame().split('\n');
      const liveRow = expandedLines.findIndex((line) => line.includes('ora-1'));
      expect(liveRow).toBeGreaterThan(-1);
      const reusableRow = expandedLines.findIndex(
        (line, index) => index > liveRow && line.includes('ora-1'),
      );
      expect(reusableRow).toBeGreaterThan(liveRow);
      expect(expandedLines[reusableRow]).not.toContain('✦');
      expect(expandedLines[reusableRow]).not.toContain('reusable');
      expect(expandedLines[reusableRow]).not.toContain('gpt-6');
      const liveAliasCol = expandedLines[liveRow].indexOf('ora-1');
      const reusableAliasCol = expandedLines[reusableRow].indexOf('ora-1');
      expect(reusableAliasCol).toBe(liveAliasCol);
      expect(
        expandedLines[reusableRow].slice(
          reusableAliasCol - 2,
          reusableAliasCol,
        ),
      ).toBe('• ');
      await setup.mockMouse.click(
        expandedLines[liveRow].indexOf('ora-1') + 1,
        liveRow,
      );
      expect(navigated).toEqual([['session', { sessionID: 'ora-live' }]]);
    } finally {
      setup?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restoreDataHome();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('mounted sidebar: animated status remains clickable without history', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-dot-spin-'));
    const projectDir = path.join(root, 'project');
    fs.mkdirSync(projectDir, { recursive: true });
    const restoreDataHome = withIsolatedDataHome(root);
    const navigated: unknown[] = [];
    let setup: Awaited<ReturnType<typeof testRender>> | undefined;
    let mounted: Awaited<ReturnType<typeof mountClickableSidebar>> | undefined;

    try {
      recordTuiAgentModels(
        { agentModels: { oracle: 'openai/gpt-6' } },
        projectDir,
      );
      recordTuiSessionParent('ora-live', 'conv-1', projectDir);
      recordTuiAgentActivity(
        {
          sessionID: 'ora-live',
          agentName: 'oracle',
          active: true,
          details: { alias: 'ora-1', status: 'busy' },
        },
        projectDir,
      );
      mounted = await mountClickableSidebar({
        projectDir,
        sessionID: 'conv-1',
        navigate: (...args) => navigated.push(args),
      });
      setup = await testRender(
        () => mounted?.slotPlugin?.slots.sidebar_content() as never,
        { width: 52, height: 16 },
      );
      await setup.renderOnce();

      const lines = setup.captureCharFrame().split('\n');
      const oracleRow = lines.findIndex((l) => l.includes('oracle'));
      expect(oracleRow).toBeGreaterThan(-1);
      const firstSpinner = lines[oracleRow]?.match(ACTIVITY_FRAME_PATTERN);
      expect(firstSpinner).not.toBeNull();
      expect(
        lines[oracleRow]?.match(ACTIVITY_FRAME_PATTERN)?.index,
      ).toBeLessThan(lines[oracleRow]?.indexOf('oracle') ?? -1);
      expect(lines[oracleRow]).not.toContain('✦');

      await Bun.sleep(200);
      await setup.renderOnce();
      const nextLines = setup.captureCharFrame().split('\n');
      const nextRow = nextLines.findIndex((l) => l.includes('oracle'));
      expect(nextRow).toBe(oracleRow);
      const nextSpinner = nextLines[nextRow]?.match(ACTIVITY_FRAME_PATTERN);
      expect(nextSpinner).not.toBeNull();
      expect(nextSpinner?.[0]).not.toBe(firstSpinner?.[0]);
      expect(
        nextLines[nextRow]?.match(ACTIVITY_FRAME_PATTERN)?.index,
      ).toBeLessThan(nextLines[nextRow]?.indexOf('oracle') ?? -1);
      const oracleCol = nextLines[nextRow]?.indexOf('oracle') ?? 0;
      await setup.mockMouse.click(oracleCol + 1, nextRow);
      expect(navigated).toEqual([['session', { sessionID: 'ora-live' }]]);
    } finally {
      setup?.renderer.destroy();
      for (const dispose of mounted?.disposers ?? []) dispose();
      restoreDataHome();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('sidebar frame text and colors remain byte-identical (v2)', async () => {
    const { version } = (await Bun.file(
      new URL('../package.json', import.meta.url),
    ).json()) as { version: string };
    const versionPattern = new RegExp(
      ` *v${version.replace(/[.+]/g, '\\$&')} *`,
      'g',
    );
    const hashes: Record<string, string> = {};
    for (const compactSidebar of [false, true]) {
      for (const state of ['active', 'retry', 'history', 'idle'] as const) {
        for (const disclosure of ['one', 'closed', 'open'] as const) {
          const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-frame-'));
          const projectDir = path.join(root, 'project');
          fs.mkdirSync(path.join(projectDir, '.opencode'), {
            recursive: true,
          });
          fs.writeFileSync(
            path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
            JSON.stringify({ compactSidebar }),
          );
          const restoreDataHome = withIsolatedDataHome(root);
          let setup: Awaited<ReturnType<typeof testRender>> | undefined;
          let mounted:
            | Awaited<ReturnType<typeof mountClickableSidebar>>
            | undefined;
          try {
            updateSnapshot(projectDir, (snapshot) => {
              snapshot.agentModels = { oracle: 'openai/gpt-6' };
              const count = disclosure === 'one' ? 1 : 2;
              if (state === 'history') {
                snapshot.reusableByAgent['conv-1'] = {
                  oracle: Array.from({ length: count }, (_, index) => ({
                    taskID: `ses_${index + 1}`,
                    alias: `ora-${index + 1}`,
                    terminalState: 'completed',
                    lastUsedAt: 100 - index,
                  })),
                };
              } else if (state !== 'idle') {
                for (let index = 1; index <= count; index++) {
                  const id = `ses_${index}`;
                  snapshot.activeSessions[id] = 'oracle';
                  snapshot.sessionParents[id] = 'conv-1';
                  snapshot.sessionDetails[id] = {
                    alias: `ora-${index}`,
                    status: state === 'retry' ? 'retry' : 'busy',
                  };
                }
              }
            });
            mounted = await mountClickableSidebar({
              waitForInitialRefresh: true,
              projectDir,
              sessionID: 'conv-1',
              navigate: () => {},
            });
            setup = await testRender(
              () => mounted?.slotPlugin?.slots.sidebar_content() as never,
              { width: 60, height: 18 },
            );
            await setup.renderOnce();
            if (disclosure === 'open' && state !== 'idle') {
              const lines = setup.captureCharFrame().split('\n');
              const row = lines.findIndex((line) => line.includes('oracle'));
              await setup.mockMouse.click(
                lines[row].indexOf('oracle') + 1,
                row,
              );
              // Keep the final snapshot independent of the transient hover
              // paint caused by the disclosure click.
              await setup.mockMouse.moveTo(0, 0);
              await setup.renderOnce();
            }
            // The header right-aligns the package version; mask it and the
            // padding around it so release bumps don't invalidate the hashes.
            const normalize = (value: string) =>
              value
                .replace(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/g, '⠋')
                .replace(versionPattern, ' vX.Y.Z');
            const frame = normalize(setup.captureCharFrame());
            const spans = setup
              .captureSpans()
              .lines.map((line) =>
                line.spans.map((span) => [
                  normalize(span.text).trimEnd(),
                  span.fg.toInts(),
                  span.bg.toInts(),
                ]),
              );
            const key = `${compactSidebar ? 'compact' : 'full'}/${state}/${disclosure}`;
            const lines = frame.split('\n');
            const presetRow = lines.findIndex((line) =>
              line.includes('Preset'),
            );
            expect(presetRow).toBeGreaterThan(0);
            // An unreadable session binding falls back to the default alone.
            expect(lines[presetRow]).toContain('Preset (none)');
            expect(frame).not.toContain('default (none)');
            if (process.env.OMO_REVIEW_SIDEBAR_FRAMES === '1') {
              console.log(JSON.stringify({ key, frame, spans }, null, 2));
            }
            hashes[key] = createHash('sha256')
              .update(JSON.stringify({ frame, spans }))
              .digest('hex');
          } finally {
            setup?.renderer.destroy();
            for (const dispose of mounted?.disposers ?? []) dispose();
            restoreDataHome();
            fs.rmSync(root, { recursive: true, force: true });
          }
        }
      }
    }
    // Session-preset baseline: one preset row; a differing session binding
    // renders inline as `<session> · default <name>`.
    // Review updates with OMO_REVIEW_SIDEBAR_FRAMES=1 bun test src/tui.test.ts
    // -t 'sidebar frame text and colors remain byte-identical'; inspect frames
    // and colors before copying the printed hashes to sidebar-frame-golden.json.
    // V2 only: both hosts share the renderer; v1 adapter paths have separate tests.
    if (process.env.OMO_REVIEW_SIDEBAR_FRAMES === '1') {
      console.log('SIDEBAR FRAME HASHES', JSON.stringify(hashes, null, 2));
    }
    expect(hashes).toEqual(sidebarFrameGolden);
  }, 20_000);
});

describe('sidebarTargetLabel', () => {
  const resolver = (sessionID: string): string | undefined =>
    sessionID === 'ses-res' ? 'Resolver title' : undefined;

  test('prefers the resolved title, then alias/id', () => {
    expect(
      sidebarTargetLabel({ sessionID: 'ses-res', alias: 'exp-2' }, resolver),
    ).toBe('Resolver title');
    expect(
      sidebarTargetLabel({ sessionID: 'ses-x', alias: 'exp-3' }, resolver),
    ).toBe('exp-3');
    expect(sidebarTargetLabel({ sessionID: 'ses-x' }, resolver)).toBe(
      shortSessionID('ses-x'),
    );
  });

  test('collapses whitespace in resolved titles', () => {
    expect(
      sidebarTargetLabel(
        { sessionID: 'ses-x', alias: 'exp-2' },
        () => ' Investigate\n\tflaky tests  ',
      ),
    ).toBe('Investigate flaky tests');
  });

  test('a blank resolved title falls back to the alias', () => {
    expect(
      sidebarTargetLabel({ sessionID: 'ses-b', alias: 'exp-4' }, () => ' \n '),
    ).toBe('exp-4');
  });
});

describe('kill-all running subagents', () => {
  let dataHome: string;
  let originalDataHome: string | undefined;
  beforeEach(() => {
    originalDataHome = process.env.XDG_DATA_HOME;
    dataHome = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-kill-data-'));
    process.env.XDG_DATA_HOME = dataHome;
  });
  afterEach(() => {
    if (originalDataHome === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = originalDataHome;
    fs.rmSync(dataHome, { recursive: true, force: true });
  });

  function killSnapshot() {
    return createSnapshot({
      activeSessions: {
        'ora-busy': 'oracle',
        'ora-retry': 'oracle',
        'fix-idle': 'fixer',
        'root-ses': 'oracle',
      },
      sessionParents: {
        'ora-busy': 'conv-1',
        'ora-retry': 'conv-1',
        'fix-idle': 'conv-1',
        // root-ses: no parent — a root session running an agent directly.
      },
      sessionDetails: {
        'ora-busy': { alias: 'ora-1', status: 'busy' },
        'ora-retry': { alias: 'ora-2', status: 'retry' },
        // fix-idle: active in the sidebar but not running (no status) —
        // tui-state only persists busy/retry, absent status means idle.
      },
    });
  }

  test('targets only busy/retry subagents of the visible conversation', () => {
    expect(getKillAllTargets(killSnapshot(), 'conv-1').sort()).toEqual([
      'ora-busy',
      'ora-retry',
    ]);
    // Other conversation / home route: nothing to kill.
    expect(getKillAllTargets(killSnapshot(), 'conv-2')).toEqual([]);
    expect(getKillAllTargets(killSnapshot(), undefined)).toEqual([]);
  });

  test('never targets the visible conversation root, even with a self-parent entry', () => {
    const snapshot = createSnapshot({
      activeSessions: {
        'conv-1': 'orchestrator', // the root itself, busy right now
        'ora-busy': 'oracle',
      },
      sessionParents: {
        'ora-busy': 'conv-1',
        // Defensive: real tui-state data has carried self-referencing
        // parent entries; the root must stay excluded even then.
        'conv-1': 'conv-1',
      },
      sessionDetails: {
        'conv-1': { status: 'busy' },
        'ora-busy': { alias: 'ora-1', status: 'busy' },
      },
    });

    expect(getKillAllTargets(snapshot, 'conv-1')).toEqual(['ora-busy']);
  });

  test('from a grandchild route only the resolved root is protected', () => {
    const snapshot = createSnapshot({
      activeSessions: {
        'conv-1': 'orchestrator',
        A: 'oracle',
        B: 'oracle',
        B1: 'observer',
      },
      sessionParents: { 'conv-1': 'conv-1', A: 'conv-1', B: 'conv-1', B1: 'B' },
      sessionDetails: {
        'conv-1': { status: 'busy' },
        A: { status: 'busy' },
        B: { status: 'busy' },
        B1: { status: 'busy' },
      },
    });

    expect(getKillAllTargets(snapshot, 'B1').sort()).toEqual(['A', 'B', 'B1']);
  });

  test('admits a stop notice to each direct parent before interrupting', async () => {
    const snapshot = createSnapshot({
      activeSessions: {
        A: 'oracle',
        A2: 'oracle',
        B: 'oracle',
        B1: 'observer',
      },
      sessionParents: { A: 'conv-1', A2: 'conv-1', B: 'conv-1', B1: 'B' },
      sessionDetails: {
        A: { status: 'busy' },
        A2: { status: 'busy' },
        B1: { status: 'busy' },
      },
    });
    const notices: unknown[] = [];
    const interrupts: string[] = [];
    const admissions = [
      Promise.withResolvers<void>(),
      Promise.withResolvers<void>(),
    ];
    const client = {
      session: {
        synthetic: (args: unknown) => {
          notices.push(args);
          return admissions[notices.length - 1].promise;
        },
        interrupt: async ({ sessionID }: { sessionID: string }) => {
          interrupts.push(sessionID);
          return { interrupted: true };
        },
      },
    };
    const pending = killAllRunningSubagents(
      client,
      snapshot,
      'conv-1',
      '/proj',
    );
    try {
      await tick();
      expect(notices).toEqual([
        {
          sessionID: 'conv-1',
          text: "User stopped all running subagents (emergency stop). Don't relaunch or retry them; ask how to proceed.",
          delivery: 'steer',
          resume: false,
        },
        {
          sessionID: 'B',
          text: "User stopped all running subagents (emergency stop). Don't relaunch or retry them; ask how to proceed.",
          delivery: 'steer',
          resume: false,
        },
      ]);
      expect(interrupts).toEqual([]);
      admissions[0].resolve();
      await tick();
      expect(interrupts).toEqual([]);
    } finally {
      admissions[0].resolve();
      admissions[1].resolve();
      await pending;
    }
    expect(interrupts.sort()).toEqual(['A', 'A2', 'B1']);
  });

  test('a stalled stop notice times out before interrupting', async () => {
    const clock = createTimerHarness();
    const snapshot = createSnapshot({
      activeSessions: { A: 'oracle' },
      sessionParents: { A: 'conv-1' },
      sessionDetails: { A: { status: 'busy' } },
    });
    const interrupts: string[] = [];
    const client = {
      session: {
        synthetic: () => new Promise(() => {}),
        interrupt: async ({ sessionID }: { sessionID: string }) => {
          interrupts.push(sessionID);
          return { interrupted: true };
        },
      },
    };
    const pending = killAllRunningSubagents(
      client,
      snapshot,
      'conv-1',
      '/proj',
      clock,
    );
    await clock.tick();
    expect(interrupts).toEqual([]);
    await clock.advance(SESSION_ABORT_TIMEOUT_MS);
    await clock.tick();
    expect(interrupts).toEqual(['A']);
    expect(await pending).toEqual({ killed: 1, failed: 0, total: 1 });
  });

  test('empty targets issue no aborts', async () => {
    const aborts: unknown[][] = [];
    const client = {
      session: {
        abort: async (args: unknown) => {
          aborts.push([args]);
        },
      },
    };
    const result = await killAllRunningSubagents(
      client,
      killSnapshot(),
      'conv-2',
    );

    expect(aborts).toHaveLength(0);
    expect(result).toEqual({ killed: 0, failed: 0, total: 0 });
    expect(killAllSummaryMessage(result)).toBe(
      'No running subagents in this conversation.',
    );
  });

  test('one failing abort does not stop the others (fail-soft aggregation)', async () => {
    const aborts: string[] = [];
    const client = {
      // v1 marker: app.agents is the exclusive discriminator used by
      // fetchRemoteAgentRegistry.
      app: { agents: async () => ({}) },
      session: {
        abort: async (args: { path: { id: string } }) => {
          aborts.push(args.path.id);
          if (args.path.id === 'ora-busy') throw new Error('host down');
        },
      },
    };

    const result = await killAllRunningSubagents(
      client,
      killSnapshot(),
      'conv-1',
    );

    expect(aborts.sort()).toEqual(['ora-busy', 'ora-retry']);
    expect(result).toEqual({ killed: 1, failed: 1, total: 2 });
    expect(killAllSummaryMessage(result)).toContain('2 running subagents');
    expect(killAllSummaryMessage(result)).toContain('1 failed');
    expect(killAllSummaryMessage({ killed: 2, failed: 0, total: 2 })).toBe(
      'Kill-all sent to 2 running subagents.',
    );
    expect(killAllSummaryMessage({ killed: 1, failed: 0, total: 1 })).toBe(
      'Kill-all sent to 1 running subagent.',
    );
  });

  test('resolved error envelopes and false results count as failures', async () => {
    // The SDKs resolve (rather than reject) rejected aborts, so a resolved
    // error envelope must not be counted as a killed session.
    const v1Client = {
      app: { agents: async () => ({}) },
      session: {
        abort: async (args: { path: { id: string } }) => ({
          error: `reject ${args.path.id}`,
        }),
      },
    };
    const v1Result = await killAllRunningSubagents(
      v1Client,
      killSnapshot(),
      'conv-1',
    );
    expect(v1Result).toEqual({ killed: 0, failed: 2, total: 2 });

    const v2Client = {
      app: { agents: async () => ({}) },
      v2: {},
      session: {
        abort: async () => ({ error: 'busy' }),
      },
    };
    const v2Result = await killAllRunningSubagents(
      v2Client,
      killSnapshot(),
      'conv-1',
    );
    expect(v2Result).toEqual({ killed: 0, failed: 2, total: 2 });

    const falseClient = {
      app: { agents: async () => ({}) },
      session: {
        abort: async () => false,
      },
    };
    const falseResult = await killAllRunningSubagents(
      falseClient,
      killSnapshot(),
      'conv-1',
    );
    expect(falseResult).toEqual({ killed: 0, failed: 2, total: 2 });
  });

  test('v1 SDK v2 accessor aborts with flat sessionID + directory', async () => {
    const calls: Record<string, unknown>[] = [];
    // Real v2 clients carry app.agents AND the v2 accessor — this fixture
    // reproduces both, so the old app.agents-first routing would misroute
    // it to the v1 branch and this test would fail.
    const client = {
      app: { agents: async () => ({}) },
      v2: {},
      session: {
        abort: async (args: Record<string, unknown>) => {
          calls.push(args);
        },
      },
    };

    const result = await killAllRunningSubagents(
      client,
      killSnapshot(),
      'conv-1',
      '/proj',
    );

    expect(result).toEqual({ killed: 2, failed: 0, total: 2 });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ directory: '/proj' });
    expect(calls.every((c) => !('path' in c))).toBe(true);
    expect(calls.map((c) => c.sessionID).sort()).toEqual([
      'ora-busy',
      'ora-retry',
    ]);
  });

  test('v2 TUI client interrupts each target and counts failures', async () => {
    const calls: Array<{ sessionID: string; resume: boolean }> = [];
    const client = {
      session: {
        interrupt: async (args: { sessionID: string; resume: boolean }) => {
          calls.push(args);
          return args.sessionID === 'ora-retry' ? { error: 'busy' } : true;
        },
      },
    };

    expect(
      await killAllRunningSubagents(client, killSnapshot(), 'conv-1', '/proj'),
    ).toEqual({ killed: 1, failed: 1, total: 2 });
    expect(calls).toEqual([
      { sessionID: 'ora-busy', resume: false },
      { sessionID: 'ora-retry', resume: false },
    ]);
  });

  test('absent client fails soft with every target counted as failed', async () => {
    const result = await killAllRunningSubagents(
      undefined,
      killSnapshot(),
      'conv-1',
    );

    expect(result).toEqual({ killed: 0, failed: 2, total: 2 });
    expect(killAllSummaryMessage(result)).toContain('2 failed');
  });
});

describe('status glyph', () => {
  test('uses the exact small bullet glyph U+2022', () => {
    expect(STATUS_DOT_GLYPH).toBe('\u2022');
    expect(STATUS_DOT_GLYPH.charCodeAt(0)).toBe(0x2022);
  });
});

describe('sidebar model display names', () => {
  const rowTheme = {
    accent: '#22c55e',
    background: '#111111',
    borderActive: '#555555',
    text: '#ffffff',
    textMuted: '#aaaaaa',
  };

  async function renderSidebarFrame(render: () => unknown): Promise<string[]> {
    const setup = await testRender(() => render() as never, {
      width: 60,
      height: 24,
    });
    try {
      await setup.renderOnce();
      return setup.captureCharFrame().split('\n');
    } finally {
      setup.renderer.destroy();
    }
  }

  function providersClient(options: {
    empty?: boolean;
    fail?: boolean;
    hang?: boolean;
  }): {
    calls: () => number;
    client: unknown;
  } {
    let calls = 0;
    return {
      calls: () => calls,
      client: {
        config: {
          providers: async () => {
            calls++;
            if (options.fail) throw new Error('providers unavailable');
            if (options.hang) return new Promise<never>(() => {});
            return {
              data: {
                providers: options.empty
                  ? []
                  : [
                      {
                        id: 'anthropic',
                        models: {
                          'claude-haiku': { name: 'Claude Haiku' },
                        },
                      },
                    ],
              },
            };
          },
        },
      },
    };
  }

  test('compact rows render display names, raw post-slash id otherwise', async () => {
    const snapshot = createSnapshot({
      agentModels: {
        explorer: 'anthropic/claude-haiku',
        fixer: 'openai/gpt-9',
      },
    });
    const names = new Map([['anthropic/claude-haiku', 'Claude Haiku']]);
    const lines = await renderSidebarFrame(() =>
      renderSidebar(
        snapshot,
        'test',
        rowTheme,
        false,
        true,
        () => 0,
        undefined,
        undefined,
        undefined,
        names,
      ),
    );

    const explorerLine = lines.find((line) => line.includes('explorer')) ?? '';
    expect(explorerLine).toMatch(/explorer\s+Claude Haiku/);
    const fixerLine = lines.find((line) => line.includes('fixer')) ?? '';
    expect(fixerLine).toMatch(/fixer\s+gpt-9/);
  });

  test('expanded rows add a name detail row only when it differs', async () => {
    const snapshot = createSnapshot({
      agentModels: {
        explorer: 'anthropic/claude-haiku',
        fixer: 'openai/gpt-9',
      },
    });
    const names = new Map([['anthropic/claude-haiku', 'Claude Haiku']]);
    const lines = await renderSidebarFrame(() =>
      renderSidebar(
        snapshot,
        'test',
        rowTheme,
        false,
        false,
        () => 0,
        undefined,
        undefined,
        undefined,
        names,
      ),
    );

    const explorerIdx = lines.findIndex((line) => line.includes('explorer'));
    const explorerBlock = lines.slice(explorerIdx, explorerIdx + 4).join('\n');
    expect(explorerBlock).toContain('provider');
    expect(explorerBlock).toContain('anthropic');
    expect(explorerBlock).toContain('name');
    expect(explorerBlock).toContain('Claude Haiku');

    const fixerIdx = lines.findIndex((line) => line.includes('fixer'));
    const fixerBlock = lines.slice(fixerIdx, fixerIdx + 4).join('\n');
    expect(fixerBlock).toContain('model');
    expect(fixerBlock).not.toContain('name');
  });

  test('model ids without a provider render as-is with no name row', async () => {
    const snapshot = createSnapshot({ agentModels: { oracle: 'default' } });
    const lines = await renderSidebarFrame(() =>
      renderSidebar(
        snapshot,
        'test',
        rowTheme,
        false,
        false,
        () => 0,
        undefined,
        undefined,
        undefined,
        new Map([['openai/gpt-6', 'GPT-6']]),
      ),
    );

    expect(lines.join('\n')).toContain('default');
    const oracleIdx = lines.findIndex((line) => line.includes('oracle'));
    const block = lines.slice(oracleIdx, oracleIdx + 4).join('\n');
    expect(block).not.toContain('provider');
    expect(block).not.toContain('name');
  });

  test.each([true, false])(
    'renderSidebar supports independent agentNameColor and modelColor overrides with compactSidebar=%s',
    async (compactSidebar) => {
      const snapshot = createSnapshot({
        agentModels: { explorer: 'anthropic/claude-haiku' },
        agentColors: { explorer: '#cc3388' },
      });
      const hex = (v: string) => RGBA.fromHex(v).toInts();
      const renderColors = async (
        colors?: Parameters<typeof renderSidebar>[13],
      ) => {
        const setup = await testRender(
          () =>
            renderSidebar(
              snapshot,
              'test',
              rowTheme,
              false,
              compactSidebar,
              () => 0,
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              false,
              undefined,
              colors,
            ) as never,
          { width: 60, height: 24 },
        );
        try {
          await setup.renderOnce();
          const spans = setup
            .captureSpans()
            .lines.flatMap((line) => line.spans);
          const fgOf = (s: string) =>
            spans.find((span) => span.text.includes(s))?.fg.toInts();
          return { name: fgOf('explorer'), model: fgOf('claude-haiku') };
        } finally {
          setup.renderer.destroy();
        }
      };

      expect(await renderColors()).toEqual({
        name: hex('#cc3388'),
        model: hex('#cc3388'),
      });
      expect(
        await renderColors({ agentNameColor: '#f5a742', modelColor: 'muted' }),
      ).toEqual({ name: hex('#f5a742'), model: hex('#aaaaaa') });
      expect(await renderColors({ modelColor: 'text' })).toEqual({
        name: hex('#cc3388'),
        model: hex('#ffffff'),
      });
    },
  );

  test.each([true, false])(
    'renderSidebar supports plain titleStyle and boldAgentNames with compactSidebar=%s',
    async (compactSidebar) => {
      const snapshot = createSnapshot({
        agentModels: { explorer: 'anthropic/claude-haiku' },
        agentColors: { explorer: '#cc3388' },
      });
      const hex = (v: string) => RGBA.fromHex(v).toInts();
      const renderStyle = async (
        style?: Parameters<typeof renderSidebar>[13],
      ) => {
        const setup = await testRender(
          () =>
            renderSidebar(
              snapshot,
              'test',
              rowTheme,
              false,
              compactSidebar,
              () => 0,
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              false,
              undefined,
              style,
            ) as never,
          { width: 60, height: 24 },
        );
        try {
          await setup.renderOnce();
          const spans = setup
            .captureSpans()
            .lines.flatMap((line) => line.spans);
          const find = (needle: string) =>
            spans.find((span) => span.text.includes(needle));
          const title = find('OMO-Slim');
          const agent = find('explorer');
          const model = find('claude-haiku');
          const headerLine =
            setup
              .captureCharFrame()
              .split('\n')
              .find((line) => line.includes('OMO-Slim')) ?? '';
          return {
            titleFg: title?.fg.toInts(),
            titleBg: title?.bg.toInts(),
            titleBold: ((title?.attributes ?? 0) & TextAttributes.BOLD) !== 0,
            agentFg: agent?.fg.toInts(),
            agentBold: ((agent?.attributes ?? 0) & TextAttributes.BOLD) !== 0,
            modelBold: ((model?.attributes ?? 0) & TextAttributes.BOLD) !== 0,
            headerLine,
          };
        } finally {
          setup.renderer.destroy();
        }
      };

      const accentBg = hex(rowTheme.accent as string);
      const stock = await renderStyle();
      expect(stock.titleBg).toEqual(accentBg);
      expect(stock.titleBold).toBe(false);
      expect(stock.agentFg).toEqual(hex('#cc3388'));
      expect(stock.agentBold).toBe(false);
      expect(stock.modelBold).toBe(false);

      const plainBold = await renderStyle({
        titleStyle: 'plain',
        boldAgentNames: true,
      });
      expect(plainBold.titleFg).toEqual(hex('#ffffff'));
      expect(plainBold.titleBg).not.toEqual(accentBg);
      expect(plainBold.titleBold).toBe(true);
      expect(plainBold.agentFg).toEqual(hex('#cc3388'));
      expect(plainBold.agentBold).toBe(true);
      expect(plainBold.modelBold).toBe(false);
      // Preserves title right padding and version alignment.
      expect(plainBold.headerLine).toBe(stock.headerLine);
    },
  );

  test.each([true, false])(
    'renderSidebar omits outer vertical padding so host gap controls section spacing (open=%s)',
    async (sidebarOpen) => {
      const snapshot = createSnapshot({
        agentModels: { explorer: 'anthropic/claude-haiku' },
      });
      const interaction = createSidebarInteraction(undefined);
      if (!sidebarOpen) interaction.toggleOpen();

      const standalone = await renderSidebarFrame(() =>
        renderSidebar(
          snapshot,
          'test',
          rowTheme,
          false,
          true,
          () => 0,
          undefined,
          interaction,
        ),
      );
      expect(standalone[0]).toContain('OMO-Slim');

      const stacked = await renderSidebarFrame(() => {
        const container = createElement('box');
        setProp(container, 'width', '100%');
        setProp(container, 'flexDirection', 'column');
        setProp(container, 'gap', 1);

        const top = createElement('text');
        insert(top, 'Projects');
        const bottom = createElement('text');
        insert(bottom, 'Quota');

        insert(container, [
          top,
          renderSidebar(
            snapshot,
            'test',
            rowTheme,
            false,
            true,
            () => 0,
            undefined,
            interaction,
          ),
          bottom,
        ]);
        return container;
      });

      const projectsIdx = stacked.findIndex((line) =>
        line.includes('Projects'),
      );
      const headerIdx = stacked.findIndex((line) => line.includes('OMO-Slim'));
      const lastSlimIdx = sidebarOpen
        ? stacked.findIndex((line) => line.includes('explorer'))
        : headerIdx;
      const quotaIdx = stacked.findIndex((line) => line.includes('Quota'));

      expect(projectsIdx).toBe(0);
      expect(headerIdx - projectsIdx - 1).toBe(1);
      expect(quotaIdx - lastSlimIdx - 1).toBe(1);
    },
  );

  test('an equal-content refetch keeps the current map; a change replaces it', () => {
    const current = new Map([['anthropic/claude-haiku', 'Claude Haiku']]);
    const equal = new Map(current);
    expect(retainEqualModelNames(equal, current)).toBe(current);

    const renamed = new Map([['anthropic/claude-haiku', 'Claude Haiku 5']]);
    expect(retainEqualModelNames(renamed, current)).toBe(renamed);
    const added = new Map([...current, ['openai/gpt-9', 'GPT 9']]);
    expect(retainEqualModelNames(added, current)).toBe(added);
    const emptied = new Map<string, string>();
    expect(retainEqualModelNames(emptied, current)).toBe(emptied);
  });

  describe('hydrateModelNames', () => {
    function cache(): ModelNamesCache {
      return { names: new Map() };
    }

    test('loads v2 model names from the location-scoped model list', async () => {
      const calls: unknown[] = [];
      const client = {
        model: {
          list: async (input: unknown) => {
            calls.push(input);
            return {
              data: [
                { providerID: 'openai', id: 'gpt-test', name: 'GPT Test' },
                {
                  providerID: 'openai',
                  id: 'gpt-test-fast',
                  modelID: 'gpt-test',
                  name: 'GPT Test Fast',
                },
                {
                  providerID: 'other',
                  modelID: 'model-two',
                  name: 'Model Two',
                },
                { providerID: 'other', id: 'model-empty', name: '' },
                { id: 'missing-provider', name: 'Invalid' },
              ],
            };
          },
        },
      };
      const names = await hydrateModelNames(client, '/project', cache());
      expect(calls).toEqual([{ location: { directory: '/project' } }]);
      expect(Object.fromEntries(names)).toEqual({
        'openai/gpt-test': 'GPT Test',
        'openai/gpt-test-fast': 'GPT Test Fast',
        'other/model-two': 'Model Two',
        'other/model-empty': 'model-empty',
      });
    });

    test('serves TTL hits and refetches when the directory changes', async () => {
      let clock = 0;
      const stub = providersClient({});
      const namesCache = cache();
      const now = () => clock;

      const first = await hydrateModelNames(
        stub.client,
        '/tmp/a',
        namesCache,
        now,
      );
      expect(stub.calls()).toBe(1);
      expect(first.get('anthropic/claude-haiku')).toBe('Claude Haiku');

      clock = 1_000;
      const second = await hydrateModelNames(
        stub.client,
        '/tmp/a',
        namesCache,
        now,
      );
      expect(stub.calls()).toBe(1);
      expect(second).toBe(first);

      clock = 2_000; // still within the TTL, but the directory changed
      await hydrateModelNames(stub.client, '/tmp/b', namesCache, now);
      expect(stub.calls()).toBe(2);
    });

    test('falls back silently to the previous map on fetch failure', async () => {
      let clock = 0;
      const stub = providersClient({});
      const namesCache = cache();
      const now = () => clock;

      const first = await hydrateModelNames(
        stub.client,
        '/tmp/a',
        namesCache,
        now,
      );
      expect(first.get('anthropic/claude-haiku')).toBe('Claude Haiku');

      const fail = providersClient({ fail: true });
      clock = 100_000; // past the TTL, so a refetch is attempted
      const failed = await hydrateModelNames(
        fail.client,
        '/tmp/a',
        namesCache,
        now,
      );
      expect(fail.calls()).toBe(1);
      expect(failed).toBe(first);
      expect(failed.get('anthropic/claude-haiku')).toBe('Claude Haiku');

      clock = 100_001; // the failure reset the retry clock: still suppressed
      const again = await hydrateModelNames(
        fail.client,
        '/tmp/a',
        namesCache,
        now,
      );
      expect(fail.calls()).toBe(1);
      expect(again).toBe(failed);
    });

    test('a failed fetch for a new directory drops the previous names', async () => {
      let clock = 0;
      const stub = providersClient({});
      const namesCache = cache();
      const now = () => clock;

      const first = await hydrateModelNames(
        stub.client,
        '/tmp/a',
        namesCache,
        now,
      );
      expect(first.get('anthropic/claude-haiku')).toBe('Claude Haiku');

      const fail = providersClient({ fail: true });
      clock = 100_000; // past the TTL, so a refetch is attempted
      const failed = await hydrateModelNames(
        fail.client,
        '/tmp/b',
        namesCache,
        now,
      );
      expect(fail.calls()).toBe(1);
      expect(failed.size).toBe(0);
      expect(failed).not.toBe(first);
    });

    test('a stalled providers fetch resolves via the fetch timeout', async () => {
      const namesCache = cache();
      const hung = providersClient({ hang: true });

      const result = await hydrateModelNames(
        hung.client,
        '/tmp/a',
        namesCache,
        () => 0,
        1,
      );
      expect(hung.calls()).toBe(1);
      expect(result.size).toBe(0);
      expect(namesCache.directory).toBe('/tmp/a');
    });

    test('serves the empty map within the TTL without refetching', async () => {
      let clock = 0;
      const stub = providersClient({ empty: true });
      const namesCache = cache();
      const now = () => clock;

      const first = await hydrateModelNames(
        stub.client,
        '/tmp/a',
        namesCache,
        now,
      );
      expect(stub.calls()).toBe(1);
      expect(first.size).toBe(0);

      clock = 1_000; // still within the TTL: no refetch despite the empty map
      const second = await hydrateModelNames(
        stub.client,
        '/tmp/a',
        namesCache,
        now,
      );
      expect(stub.calls()).toBe(1);
      expect(second).toBe(first);

      clock = 61_000; // past the TTL, so a refetch is attempted
      await hydrateModelNames(stub.client, '/tmp/a', namesCache, now);
      expect(stub.calls()).toBe(2);
    });
  });
});

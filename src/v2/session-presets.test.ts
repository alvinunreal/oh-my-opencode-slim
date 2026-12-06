/** Focused tests for session preset admission and binding.

Scope: the admission transaction returns `{record, identity}` from ONE
host identity read + ONE KV lookup; the fences that make the preset
service trustworthy (id+directory+parent identity on every admission,
serial transactions, write/abort/dispose fences) stay load-bearing.
These tests do NOT build the whole v1 plugin.
*/
import { describe, expect, test } from 'bun:test';
import { sessionPresetRpc } from './preset-rpc';
import type { SessionPresetRecord, SessionTeamBundle } from './session-presets';
import { createSessionPresets } from './session-presets';

const DIRECTORY = '/project';

const BUNDLE: SessionTeamBundle = {
  presetName: 'default',
  fallbackEnabled: true,
  profiles: {
    explorer: { sidebarModel: 'openai/gpt-5-mini' },
  },
  chains: {},
  inheritance: {},
};

function makeHarness(options?: {
  directory?: string;
  named?: (name: string) => Promise<SessionTeamBundle>;
  current?: () => SessionTeamBundle;
  currentIsFallback?: () => boolean;
  switchModel?: (input: {
    sessionID: string;
    model: { id: string; providerID: string; variant?: string };
  }) => Promise<unknown>;
  presetOrchestratorForce?: (name: string) => Promise<
    | {
        model: { providerID: string; id: string; variant?: string };
        temperature?: number;
        providerOptions?: Record<string, unknown>;
      }
    | undefined
  >;
}) {
  const storage = new Map<string, unknown>();
  const getCalls: Array<unknown> = [];
  const log: Array<'identity' | 'kv-read' | 'kv-write'> = [];
  let getResponse: unknown;
  const get = async (input: { sessionID: string }) => {
    getCalls.push(input);
    log.push('identity');
    // A function response routes by sessionID (parent lookups in the
    // session_move tests); anything else is returned as-is.
    return typeof getResponse === 'function'
      ? (getResponse as (input: { sessionID: string }) => unknown)(input)
      : getResponse;
  };
  const backend = {
    get: async (key: string) => {
      log.push('kv-read');
      return storage.get(key);
    },
    set: async (key: string, value: unknown) => {
      log.push('kv-write');
      storage.set(key, value);
    },
    remove: async (key: string) => {
      log.push('kv-write');
      storage.delete(key);
    },
    scan: async () => ({ entries: [] }),
  };
  const presets = createSessionPresets({
    storage: backend,
    session: {
      get,
      ...(options?.switchModel ? { switchModel: options.switchModel } : {}),
    },
    directory: options?.directory ?? DIRECTORY,
    current: options?.current ?? (() => BUNDLE),
    currentIsFallback: options?.currentIsFallback,
    named: options?.named ?? (async () => BUNDLE),
    ...(options?.presetOrchestratorForce
      ? {
          presetOrchestratorForce: options.presetOrchestratorForce,
        }
      : {}),
  });
  return {
    presets,
    storage,
    backend,
    getCalls,
    log,
    setGetResponse: (response: unknown) => {
      getResponse = response;
    },
  };
}

function storageKey(id: string) {
  return `session-preset/v1/${id}`;
}

describe('ensureAdmission', () => {
  test('returns record + precise identity from one identity read and one KV lookup', async () => {
    const h = makeHarness();
    h.setGetResponse({
      data: {
        id: 'root-1',
        agent: 'orchestrator',
        parentID: undefined,
        model: { providerID: 'openai', id: 'gpt-5' },
        location: { directory: DIRECTORY },
      },
    });
    const admission = await h.presets.ensureAdmission('root-1');
    expect(admission).toBeDefined();
    expect(admission?.record?.bundle.presetName).toBe('default');
    expect(admission?.record?.parentID).toBeUndefined();
    expect(admission?.identity).toEqual({
      agent: 'orchestrator',
      model: { providerID: 'openai', id: 'gpt-5' },
      authoritative: true,
    });
    // ONE host identity read and ONE KV lookup for the whole admission.
    expect(h.getCalls).toEqual([{ sessionID: 'root-1' }]);
    expect([...h.storage.keys()]).toEqual([storageKey('root-1')]);
  });

  test('identity is absent fields parsed precisely, not the raw info object', async () => {
    const h = makeHarness();
    h.setGetResponse({
      data: {
        id: 'child-1',
        parentID: 'root-1',
        // No agent, no model: precise identity carries neither.
        location: { directory: DIRECTORY },
      },
    });
    const admission = await h.presets.ensureAdmission('child-1');
    expect(admission?.record).toBeUndefined();
    expect(admission?.identity).toEqual({
      parentID: 'root-1',
      authoritative: true,
    });
    expect(h.getCalls).toHaveLength(1);
  });

  test('next admission revalidates directory and identity', async () => {
    const h = makeHarness();
    const info = {
      data: {
        id: 'root-2',
        location: { directory: DIRECTORY },
      },
    };
    h.setGetResponse(info);
    await h.presets.ensureAdmission('root-2');
    expect(h.getCalls).toHaveLength(1);

    // Second admission re-reads host identity (directory guard) and KV.
    await h.presets.ensureAdmission('root-2');
    expect(h.getCalls).toHaveLength(2);

    // Directory mismatch is still fatal.
    h.setGetResponse({
      data: { id: 'root-2', location: { directory: '/elsewhere' } },
    });
    await expect(h.presets.ensureAdmission('root-2')).rejects.toThrow(
      'Session preset session/location mismatch',
    );
  });

  test('a child that moved itself (session_move) still admits via its parent directory', async () => {
    // #1915: a background child that called session_move into a worktree
    // directory reports a directory outside the plugin's startup
    // directory. Its parent still lives there, so provenance is proven
    // through the parent instead of rejecting a live child.
    const h = makeHarness();
    const movedDirectory =
      '/home/user/.local/share/opencode/worktree/abc123/deep-fixer';
    h.setGetResponse({
      data: {
        id: 'child-1',
        parentID: 'root-1',
        agent: 'deep-fixer',
        location: { directory: DIRECTORY },
      },
    });
    await h.presets.bindChild('child-1', 'root-1', BUNDLE);
    expect(h.storage.get(storageKey('child-1'))).toMatchObject({
      parentID: 'root-1',
    });

    // The child moved itself; the parent stayed in the plugin directory.
    h.setGetResponse((input: { sessionID: string }) =>
      input.sessionID === 'root-1'
        ? { data: { id: 'root-1', location: { directory: DIRECTORY } } }
        : {
            data: {
              id: 'child-1',
              parentID: 'root-1',
              agent: 'deep-fixer',
              location: { directory: movedDirectory },
            },
          },
    );
    const admission = await h.presets.ensureAdmission('child-1');
    expect(admission?.record?.parentID).toBe('root-1');
    expect(admission?.identity.parentID).toBe('root-1');
    expect(admission?.identity.agent).toBe('deep-fixer');
  });

  test('a moved child whose parent is not in the plugin directory still rejects', async () => {
    const h = makeHarness();
    h.storage.set(storageKey('child-1'), {
      schemaVersion: 1,
      parentID: 'root-1',
      bundle: BUNDLE,
    });
    h.setGetResponse((input: { sessionID: string }) =>
      input.sessionID === 'root-1'
        ? { data: { id: 'root-1', location: { directory: '/elsewhere' } } }
        : {
            data: {
              id: 'child-1',
              parentID: 'root-1',
              agent: 'deep-fixer',
              location: { directory: '/worktree/abc123/deep-fixer' },
            },
          },
    );
    await expect(h.presets.ensureAdmission('child-1')).rejects.toThrow(
      'Session preset session/location mismatch',
    );
  });

  test('a moved child whose parent is gone still rejects', async () => {
    const h = makeHarness();
    h.storage.set(storageKey('child-1'), {
      schemaVersion: 1,
      parentID: 'root-1',
      bundle: BUNDLE,
    });
    h.setGetResponse((input: { sessionID: string }) =>
      input.sessionID === 'root-1'
        ? Promise.reject(
            Object.assign(new Error(''), {
              _tag: 'Session.NotFoundError',
              sessionID: 'root-1',
            }),
          )
        : {
            data: {
              id: 'child-1',
              parentID: 'root-1',
              agent: 'deep-fixer',
              location: { directory: '/worktree/abc123/deep-fixer' },
            },
          },
    );
    await expect(h.presets.ensureAdmission('child-1')).rejects.toThrow(
      'Session preset session/location mismatch',
    );
  });

  test('aborts and retries keep the fences', async () => {
    const h = makeHarness();
    h.setGetResponse({
      data: { id: 'root-3', location: { directory: DIRECTORY } },
    });
    const controller = new AbortController();
    controller.abort();
    // Aborted before the transaction starts: nothing is read or written.
    await expect(
      h.presets.ensureAdmission('root-3', controller.signal),
    ).rejects.toThrow();
    expect(h.getCalls).toHaveLength(0);
    expect(h.storage.size).toBe(0);
    // Retry after abort still captures (transaction runs fully).
    const admission = await h.presets.ensureAdmission('root-3');
    expect(admission?.record).toBeDefined();
    expect(h.getCalls).toHaveLength(1);
  });

  test('concurrent admissions serialize on the binding transaction', async () => {
    const h = makeHarness();
    let resolveGet: (value: unknown) => void = () => {};
    h.setGetResponse(
      new Promise((resolve) => {
        resolveGet = resolve;
      }),
    );
    const first = h.presets.ensureAdmission('root-4');
    // A second concurrent admission chains on the pending transaction;
    // its effects only start after the first completes (serial fence).
    const second = h.presets.ensureAdmission('root-4');
    resolveGet({ data: { id: 'root-4', location: { directory: DIRECTORY } } });
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    // Two full transactions, strictly non-interleaved: identity → KV,
    // then identity → KV again (never identity, identity, KV, KV).
    expect(h.log).toEqual([
      'identity',
      'kv-read',
      'kv-write',
      'identity',
      'kv-read',
    ]);
  });

  test('write path (explicit model) still runs inside the admission transaction', async () => {
    const h = makeHarness();
    h.storage.set(storageKey('child-1'), {
      schemaVersion: 1,
      parentID: 'root-1',
      bundle: BUNDLE,
    });
    h.setGetResponse({
      data: {
        id: 'child-1',
        parentID: 'root-1',
        location: { directory: DIRECTORY },
      },
    });
    const admission = await h.presets.ensureAdmission(
      'child-1',
      undefined,
      true,
    );
    expect(admission?.record?.explicitModel).toBe(true);
    expect(admission?.record?.preserveModel).toBe(true);
    expect(admission?.record?.parentID).toBe('root-1');
  });

  test('a continuation the host does not know reports absence, not a failure', async () => {
    const h = makeHarness();
    // The host's tagged not-found carries an EMPTY message; surfacing it as
    // the tool rejection is the empty "tool.execution" error this guards.
    const notFound = Object.assign(new Error(''), {
      _tag: 'Session.NotFoundError',
      sessionID: 'ses_unused',
    });
    h.setGetResponse(Promise.reject(notFound));
    // Absent identity, so the caller keeps its own agent and the host's own
    // lookup owns the refusal wording.
    expect(await h.presets.ensureAdmission('ses_unused')).toBeUndefined();
    expect([...h.storage.keys()]).toEqual([]);
  });

  test('a continuation read that fails for another reason still rejects', async () => {
    const h = makeHarness();
    h.setGetResponse(
      Promise.reject(
        Object.assign(new Error('host unavailable'), { _tag: 'Host.Timeout' }),
      ),
    );
    await expect(h.presets.ensureAdmission('ses_child')).rejects.toThrow(
      'host unavailable',
    );
  });

  test('a snapshot/model re-pin for an unknown continuation stays absent instead of failing', async () => {
    const h = makeHarness();
    const notFound = Object.assign(new Error(''), {
      _tag: 'Session.NotFoundError',
      sessionID: 'ses_unused',
    });
    h.setGetResponse(Promise.reject(notFound));
    expect(await h.presets.ensure('ses_unused')).toBeUndefined();
    expect([...h.storage.keys()]).toEqual([]);
  });

  test('parent identity mismatch still rejects inside an admission', async () => {
    const h = makeHarness();
    h.storage.set(storageKey('child-2'), {
      schemaVersion: 1,
      parentID: 'root-a',
      bundle: BUNDLE,
    });
    h.setGetResponse({
      data: {
        id: 'child-2',
        parentID: 'root-b',
        location: { directory: DIRECTORY },
      },
    });
    await expect(h.presets.ensureAdmission('child-2')).rejects.toThrow(
      'Session preset parent identity mismatch',
    );
  });

  test('strict bindChild rejects an unknown child with the host not-found', async () => {
    const h = makeHarness();
    h.setGetResponse(
      Promise.reject(
        Object.assign(new Error(''), {
          _tag: 'Session.NotFoundError',
          sessionID: 'ses_unused',
        }),
      ),
    );
    // bindChild is strict: the parent link is verified, never inferred.
    await expect(
      h.presets.bindChild('ses_unused', 'root-1', BUNDLE),
    ).rejects.toMatchObject({ _tag: 'Session.NotFoundError' });
    expect([...h.storage.keys()]).toEqual([]);
  });
});

describe('binding provenance', () => {
  test('a root on the live default follows config refreshes; a named team keeps its snapshot', async () => {
    let live: SessionTeamBundle = BUNDLE;
    const h = makeHarness({ current: () => live });
    h.setGetResponse({
      data: { id: 'root', location: { directory: DIRECTORY } },
    });
    await h.presets.ensure('root');
    const refreshed = {
      ...BUNDLE,
      profiles: { explorer: { sidebarModel: 'openai/gpt-5-nano' } },
    };
    live = refreshed;
    expect((await h.presets.ensure('root'))?.bundle).toEqual(refreshed);
    expect(h.storage.get(storageKey('root'))).toEqual({
      schemaVersion: 1,
      bundle: refreshed,
      selection: 'default',
    });

    h.storage.set(storageKey('named'), {
      schemaVersion: 1,
      bundle: BUNDLE,
      selection: 'explicit',
    });
    h.setGetResponse({
      data: { id: 'named', location: { directory: DIRECTORY } },
    });
    expect((await h.presets.ensure('named'))?.bundle).toEqual(BUNDLE);
  });

  test('refresh applies to roots only, and composes with an explicit model flag', async () => {
    let live: SessionTeamBundle = BUNDLE;
    const h = makeHarness({ current: () => live });
    h.setGetResponse({
      data: {
        id: 'child',
        parentID: 'root',
        location: { directory: DIRECTORY },
      },
    });
    h.storage.set(storageKey('child'), {
      schemaVersion: 1,
      parentID: 'root',
      bundle: BUNDLE,
      selection: 'default',
    });
    live = { ...BUNDLE, presetName: 'next' };
    expect((await h.presets.ensure('child'))?.bundle).toEqual(BUNDLE);

    h.setGetResponse({
      data: { id: 'root', location: { directory: DIRECTORY } },
    });
    h.storage.set(storageKey('root'), {
      schemaVersion: 1,
      bundle: BUNDLE,
      selection: 'default',
    });
    const record = await h.presets.ensure('root', undefined, true);
    expect(record?.bundle).toEqual(live);
    expect(record?.explicitModel).toBe(true);
    expect(record?.preserveModel).toBe(true);
  });

  test('a root keeps its snapshot while the live config is a fallback', async () => {
    let live: SessionTeamBundle = BUNDLE;
    let fallback = false;
    const h = makeHarness({
      current: () => live,
      currentIsFallback: () => fallback,
    });
    h.setGetResponse({
      data: { id: 'root', location: { directory: DIRECTORY } },
    });
    await h.presets.ensure('root');
    live = { ...BUNDLE, presetName: 'broken-fallback' };
    fallback = true;
    expect((await h.presets.ensure('root'))?.bundle).toEqual(BUNDLE);
    fallback = false;
    expect((await h.presets.ensure('root'))?.bundle).toEqual(live);
  });

  test('a default root refresh rejects non-JSON live config instead of sanitizing it', async () => {
    let live: SessionTeamBundle = BUNDLE;
    const h = makeHarness({ current: () => live });
    h.setGetResponse({
      data: { id: 'root', location: { directory: DIRECTORY } },
    });
    await h.presets.ensure('root');
    live = {
      ...BUNDLE,
      profiles: {
        explorer: { sidebarModel: 'openai/gpt-5-nano', limit: Infinity },
      },
    } as unknown as SessionTeamBundle;
    await expect(h.presets.ensure('root')).rejects.toThrow('not JSON');
  });

  test('legacy records without selection read as explicit without an eager rewrite', async () => {
    const legacy = { ...BUNDLE, presetName: 'A' };
    const h = makeHarness();
    h.storage.set(storageKey('root'), {
      schemaVersion: 1,
      bundle: legacy,
    });
    h.setGetResponse({
      data: { id: 'root', location: { directory: DIRECTORY } },
    });
    const state = await h.presets.readState('root');
    expect(state.selection).toBeUndefined();
    expect(sessionPresetRpc.methods.read.output.parse(state)).toEqual(state);
    const record = await h.presets.ensure('root');
    expect(record?.selection).toBeUndefined();
    expect(record?.bundle).toEqual(legacy);
    expect(h.storage.get(storageKey('root'))).toEqual({
      schemaVersion: 1,
      bundle: legacy,
    });
  });

  test('bindChild carries default provenance and keeps absent legacy selection explicit', async () => {
    const h = makeHarness();
    h.setGetResponse({
      data: {
        id: 'child',
        parentID: 'root',
        location: { directory: DIRECTORY },
      },
    });
    await h.presets.bindChild('child', 'root', BUNDLE, undefined, {
      selection: 'default',
    });
    expect(h.storage.get(storageKey('child'))).toMatchObject({
      parentID: 'root',
      selection: 'default',
    });
    h.storage.delete(storageKey('child'));
    await h.presets.bindChild('child', 'root', BUNDLE);
    expect(h.storage.get(storageKey('child'))).toMatchObject({
      parentID: 'root',
      selection: 'explicit',
    });
  });
});

describe('adoptExecution', () => {
  const futureBundle = { ...BUNDLE, presetName: 'newer-future' };
  const previousExecution = { ...BUNDLE, presetName: 'previous-execution' };
  const adoptedBundle = { ...BUNDLE, presetName: 'adopted-bundle' };
  const adoptedExecution = { ...BUNDLE, presetName: 'adopted-execution' };

  function existingRecord(
    selection: 'explicit' | 'default',
  ): SessionPresetRecord {
    return {
      schemaVersion: 1,
      parentID: 'root',
      bundle: futureBundle,
      execution: previousExecution,
      preserveModel: false,
      explicitModel: false,
      selection,
    };
  }

  function adoptedRecord(): SessionPresetRecord {
    return {
      schemaVersion: 1,
      parentID: 'root',
      bundle: adoptedBundle,
      execution: adoptedExecution,
      preserveModel: true,
      explicitModel: true,
      inheritedProviderID: 'openai',
      selection: 'explicit',
    };
  }

  for (const selection of ['default', 'explicit'] as const) {
    test(`persists the new execution while keeping the newer ${selection} future bundle and selection`, async () => {
      const h = makeHarness();
      h.storage.set(storageKey('child'), existingRecord(selection));
      h.setGetResponse({
        data: {
          id: 'child',
          parentID: 'root',
          location: { directory: DIRECTORY },
        },
      });
      const result = await h.presets.adoptExecution('child', adoptedRecord());
      expect(result).toEqual({
        schemaVersion: 1,
        parentID: 'root',
        bundle: futureBundle,
        execution: adoptedExecution,
        preserveModel: true,
        explicitModel: true,
        inheritedProviderID: 'openai',
        selection,
      });
      expect(h.storage.get(storageKey('child'))).toEqual(result);
      expect(h.log).toEqual(['identity', 'kv-read', 'kv-write']);
    });
  }

  test('propagates a storage write failure instead of returning the existing record', async () => {
    const h = makeHarness();
    h.storage.set(storageKey('child'), existingRecord('default'));
    h.setGetResponse({
      data: {
        id: 'child',
        parentID: 'root',
        location: { directory: DIRECTORY },
      },
    });
    const set = h.backend.set;
    h.backend.set = async (key, value) => {
      if (key === storageKey('child')) throw new Error('snapshot write failed');
      await set(key, value);
    };
    await expect(
      h.presets.adoptExecution('child', adoptedRecord()),
    ).rejects.toThrow('snapshot write failed');
  });
});

describe('apply --force-orchestrator (ADR-005)', () => {
  const FORCE_BUNDLE: SessionTeamBundle = {
    presetName: 'powerful',
    fallbackEnabled: true,
    profiles: {
      orchestrator: {
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
        temperature: 0.4,
        providerOptions: { thinking: { type: 'enabled' } },
        sidebarModel: 'anthropic/claude-opus-4-6',
      },
      explorer: { sidebarModel: 'openai/gpt-5-mini' },
    },
    chains: {},
    inheritance: {},
  };

  function rootInfo(model?: unknown) {
    return {
      data: {
        id: 'root-9',
        agent: 'orchestrator',
        parentID: undefined,
        ...(model !== undefined ? { model } : {}),
        location: { directory: DIRECTORY },
      },
    };
  }

  test('a forced root apply switches the live model and stores the force', async () => {
    const switches: Array<unknown> = [];
    const h = makeHarness({
      named: async () => FORCE_BUNDLE,
      presetOrchestratorForce: async () => ({
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
        temperature: 0.4,
        providerOptions: { thinking: { type: 'enabled' } },
      }),
      switchModel: async (input) => {
        switches.push(input);
      },
    });
    h.setGetResponse(
      rootInfo({ providerID: 'openai', id: 'gpt-5', variant: 'default' }),
    );

    const state = await h.presets.apply('root-9', 'powerful', undefined, {
      forceOrchestrator: true,
    });

    expect(switches).toEqual([
      {
        sessionID: 'root-9',
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
      },
    ]);
    expect(state.rootForce).toEqual({
      outcome: 'switched',
      model: 'anthropic/claude-opus-4-6',
    });
    expect(state.root).toEqual({
      model: 'anthropic/claude-opus-4-6',
      forced: true,
    });
    const stored = h.storage.get(storageKey('root-9')) as {
      rootForce?: unknown;
    };
    expect(stored.rootForce).toEqual({
      model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
      temperature: 0.4,
      providerOptions: { thinking: { type: 'enabled' } },
      managedProviderOptionKeys: ['thinking'],
    });
  });

  test('a bound child rejects the flag and applies nothing', async () => {
    const h = makeHarness({
      named: async () => FORCE_BUNDLE,
      switchModel: async () => {},
    });
    h.setGetResponse({
      data: {
        id: 'child-9',
        parentID: 'root-9',
        agent: 'explorer',
        location: { directory: DIRECTORY },
      },
    });
    h.storage.set(storageKey('child-9'), {
      schemaVersion: 1,
      parentID: 'root-9',
      bundle: BUNDLE,
      selection: 'explicit',
    });

    await expect(
      h.presets.apply('child-9', 'powerful', undefined, {
        forceOrchestrator: true,
      }),
    ).rejects.toThrow('--force-orchestrator applies to root sessions only');
    const stored = h.storage.get(storageKey('child-9')) as {
      bundle: { presetName: string };
    };
    expect(stored.bundle.presetName).toBe('default');
  });

  test('a host without switchModel rejects the flag before any write', async () => {
    const h = makeHarness({ named: async () => FORCE_BUNDLE });
    h.setGetResponse(rootInfo());

    await expect(
      h.presets.apply('root-9', 'powerful', undefined, {
        forceOrchestrator: true,
      }),
    ).rejects.toThrow('does not support switching the session model');
    expect(h.storage.has(storageKey('root-9'))).toBe(false);
  });

  test('a host refusal of the model switch applies nothing', async () => {
    const h = makeHarness({
      named: async () => FORCE_BUNDLE,
      presetOrchestratorForce: async () => ({
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
        temperature: 0.4,
        providerOptions: { thinking: { type: 'enabled' } },
      }),
      switchModel: async () => {
        throw new Error('model not in catalog');
      },
    });
    h.setGetResponse(rootInfo({ providerID: 'openai', id: 'gpt-5' }));

    await expect(
      h.presets.apply('root-9', 'powerful', undefined, {
        forceOrchestrator: true,
      }),
    ).rejects.toThrow('the host refused the model switch');
    expect(h.storage.has(storageKey('root-9'))).toBe(false);
  });

  test('a preset without an orchestrator model binds the team and reports it', async () => {
    const switches: Array<unknown> = [];
    const h = makeHarness({
      named: async () => BUNDLE,
      presetOrchestratorForce: async () => undefined,
      switchModel: async (input) => {
        switches.push(input);
      },
    });
    h.setGetResponse(rootInfo());

    const state = await h.presets.apply('root-9', 'default', undefined, {
      forceOrchestrator: true,
    });

    expect(switches).toEqual([]);
    expect(state.rootForce).toEqual({ outcome: 'no-orchestrator-model' });
    const stored = h.storage.get(storageKey('root-9')) as {
      rootForce?: unknown;
    };
    expect(stored.rootForce).toBeUndefined();
  });

  test('a commit failure restores the pre-switch model', async () => {
    const switches: Array<unknown> = [];
    const h = makeHarness({
      named: async () => FORCE_BUNDLE,
      presetOrchestratorForce: async () => ({
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
        temperature: 0.4,
        providerOptions: { thinking: { type: 'enabled' } },
      }),
      switchModel: async (input) => {
        switches.push(input);
      },
    });
    h.setGetResponse(rootInfo({ providerID: 'openai', id: 'gpt-5' }));
    const set = h.backend.set;
    h.backend.set = async (key: string, value: unknown) => {
      if (key === storageKey('root-9')) throw new Error('kv unavailable');
      await set(key, value);
    };

    await expect(
      h.presets.apply('root-9', 'powerful', undefined, {
        forceOrchestrator: true,
      }),
    ).rejects.toThrow('kv unavailable');
    expect(switches).toEqual([
      {
        sessionID: 'root-9',
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
      },
      { sessionID: 'root-9', model: { providerID: 'openai', id: 'gpt-5' } },
    ]);
  });

  test('a native pick consumes the forced root model at the next admission', async () => {
    const h = makeHarness({
      named: async () => FORCE_BUNDLE,
      presetOrchestratorForce: async () => ({
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
        temperature: 0.4,
        providerOptions: { thinking: { type: 'enabled' } },
      }),
      switchModel: async () => {},
    });
    h.setGetResponse(rootInfo({ providerID: 'openai', id: 'gpt-5' }));
    await h.presets.apply('root-9', 'powerful', undefined, {
      forceOrchestrator: true,
    });

    // The switch landed: the live model now equals the forced one.
    h.setGetResponse(
      rootInfo({ providerID: 'anthropic', id: 'claude-opus-4-6' }),
    );
    await h.presets.ensureAdmission('root-9');
    let stored = h.storage.get(storageKey('root-9')) as {
      rootForce?: unknown;
    };
    expect(stored.rootForce).toBeDefined();

    // A native pick to another model consumes the force; the team stays.
    h.setGetResponse(rootInfo({ providerID: 'openai', id: 'gpt-5-mini' }));
    await h.presets.ensureAdmission('root-9');
    stored = h.storage.get(storageKey('root-9')) as {
      rootForce?: unknown;
      bundle: { presetName: string };
      selection: string;
    };
    expect(stored.rootForce).toBeUndefined();
    expect(stored.bundle.presetName).toBe('powerful');
    expect(stored.selection).toBe('explicit');
  });

  test('a plain root reapply drops a previous force', async () => {
    const h = makeHarness({
      named: async () => FORCE_BUNDLE,
      presetOrchestratorForce: async () => ({
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
        temperature: 0.4,
        providerOptions: { thinking: { type: 'enabled' } },
      }),
      switchModel: async () => {},
    });
    h.setGetResponse(rootInfo({ providerID: 'openai', id: 'gpt-5' }));
    await h.presets.apply('root-9', 'powerful', undefined, {
      forceOrchestrator: true,
    });

    const state = await h.presets.apply('root-9', 'powerful');
    expect(state.rootForce).toBeUndefined();
    expect(state.root?.forced).toBe(false);
    const stored = h.storage.get(storageKey('root-9')) as {
      rootForce?: unknown;
    };
    expect(stored.rootForce).toBeUndefined();
  });

  test('a commit failure restores the pre-switch variant on the same model', async () => {
    const switches: Array<unknown> = [];
    const h = makeHarness({
      named: async () => ({
        ...FORCE_BUNDLE,
        profiles: {
          ...FORCE_BUNDLE.profiles,
          orchestrator: {
            ...FORCE_BUNDLE.profiles.orchestrator,
            model: { providerID: 'openai', id: 'gpt-5', variant: 'preview' },
          },
        },
      }),
      presetOrchestratorForce: async () => ({
        model: { providerID: 'openai', id: 'gpt-5', variant: 'preview' },
        temperature: 0.4,
        providerOptions: { thinking: { type: 'enabled' } },
      }),
      switchModel: async (input) => {
        switches.push(input);
      },
    });
    h.setGetResponse(
      rootInfo({ providerID: 'openai', id: 'gpt-5', variant: 'stable' }),
    );
    const set = h.backend.set;
    h.backend.set = async (key: string, value: unknown) => {
      if (key === storageKey('root-9')) throw new Error('kv unavailable');
      await set(key, value);
    };

    await expect(
      h.presets.apply('root-9', 'powerful', undefined, {
        forceOrchestrator: true,
      }),
    ).rejects.toThrow('kv unavailable');
    // Same provider and id, different variant: the rollback must still
    // restore the pre-switch variant, not just a different model.
    expect(switches).toEqual([
      {
        sessionID: 'root-9',
        model: { providerID: 'openai', id: 'gpt-5', variant: 'preview' },
      },
      {
        sessionID: 'root-9',
        model: { providerID: 'openai', id: 'gpt-5', variant: 'stable' },
      },
    ]);
  });

  test('cancellation after the save commits keeps the switched model', async () => {
    const controller = new AbortController();
    const switches: Array<unknown> = [];
    const h = makeHarness({
      named: async () => FORCE_BUNDLE,
      presetOrchestratorForce: async () => ({
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
        temperature: 0.4,
        providerOptions: { thinking: { type: 'enabled' } },
      }),
      switchModel: async (input) => {
        switches.push(input);
      },
    });
    h.setGetResponse(rootInfo({ providerID: 'openai', id: 'gpt-5' }));
    const set = h.backend.set;
    h.backend.set = async (key: string, value: unknown) => {
      await set(key, value);
      if (key === storageKey('root-9'))
        controller.abort(new Error('client went away'));
    };

    await expect(
      h.presets.apply('root-9', 'powerful', controller.signal, {
        forceOrchestrator: true,
      }),
    ).rejects.toThrow('client went away');
    // The KV commit already happened when cancellation landed: the stored
    // binding matches the switched model, so no rollback runs.
    expect(switches).toEqual([
      {
        sessionID: 'root-9',
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
      },
    ]);
    expect(h.storage.has(storageKey('root-9'))).toBe(true);
  });

  test('re-forcing after a native pick rolls back when the save never commits', async () => {
    const controller = new AbortController();
    const switches: Array<{ model: unknown }> = [];
    const h = makeHarness({
      named: async () => FORCE_BUNDLE,
      presetOrchestratorForce: async () => ({
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
        temperature: 0.4,
        providerOptions: { thinking: { type: 'enabled' } },
      }),
      switchModel: async (input) => {
        switches.push(input);
        // Cancellation lands during the host switch: the switch itself
        // resolves, but the save's first cancellation check throws.
        if (switches.length === 2)
          controller.abort(new Error('client went away'));
      },
    });
    const liveB = { providerID: 'openai', id: 'gpt-5' };
    h.setGetResponse(rootInfo(liveB));

    // 1. Force A: stored record now equals the forced attempt.
    await h.presets.apply('root-9', 'powerful', undefined, {
      forceOrchestrator: true,
    });
    const storedBefore = structuredClone(h.storage.get(storageKey('root-9')));

    // 2. Native pick moves the live model to B (no preset apply involved).
    h.setGetResponse(rootInfo(liveB));

    // 3. Force A again: the cache already equals this attempt, and the abort
    // lands during switchModel. Nothing was committed by this call.
    await expect(
      h.presets.apply('root-9', 'powerful', controller.signal, {
        forceOrchestrator: true,
      }),
    ).rejects.toThrow('client went away');

    // Force A (step 1), force A again (step 3), then rollback to B.
    expect(switches).toEqual([
      {
        sessionID: 'root-9',
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
      },
      {
        sessionID: 'root-9',
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
      },
      {
        sessionID: 'root-9',
        model: { providerID: 'openai', id: 'gpt-5' },
      },
    ]);
    expect(h.storage.get(storageKey('root-9'))).toEqual(storedBefore);
  });

  test('a team-only preset with a merged orchestrator model never switches the root', async () => {
    const switches: Array<unknown> = [];
    const h = makeHarness({
      // The merged bundle carries a root-config orchestrator model even
      // though the preset itself defines none.
      named: async (name) => ({ ...FORCE_BUNDLE, presetName: name }),
      presetOrchestratorForce: async () => undefined,
      switchModel: async (input) => {
        switches.push(input);
      },
    });
    h.setGetResponse(rootInfo());

    const state = await h.presets.apply('root-9', 'team-only', undefined, {
      forceOrchestrator: true,
    });

    expect(switches).toEqual([]);
    expect(state.rootForce).toEqual({ outcome: 'no-orchestrator-model' });
    expect(state.status).toBe('bound');
    expect(state.presetName).toBe('team-only');
    const stored = h.storage.get(storageKey('root-9')) as {
      rootForce?: unknown;
    };
    expect(stored.rootForce).toBeUndefined();
  });

  test('a missing orchestrator-force reader rejects the flag before any write', async () => {
    const h = makeHarness({
      named: async () => FORCE_BUNDLE,
      switchModel: async () => {},
    });
    h.setGetResponse(rootInfo());

    await expect(
      h.presets.apply('root-9', 'powerful', undefined, {
        forceOrchestrator: true,
      }),
    ).rejects.toThrow('preset orchestrator entry is not readable');
    expect(h.storage.has(storageKey('root-9'))).toBe(false);
  });

  test('a host-merged orchestrator override never becomes the force target', async () => {
    const switches: Array<unknown> = [];
    const h = makeHarness({
      // The merged team bundle carries a host/root-overridden orchestrator
      // model; the preset's own entry is the anthropic pin below.
      named: async () => ({
        ...FORCE_BUNDLE,
        profiles: {
          ...FORCE_BUNDLE.profiles,
          orchestrator: {
            ...FORCE_BUNDLE.profiles.orchestrator,
            model: { providerID: 'openai', id: 'gpt-5' },
            temperature: 1,
            providerOptions: { overridden: true },
          },
        },
      }),
      presetOrchestratorForce: async () => ({
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
        temperature: 0.4,
        providerOptions: { thinking: { type: 'enabled' } },
      }),
      switchModel: async (input) => {
        switches.push(input);
      },
    });
    h.setGetResponse(rootInfo({ providerID: 'openai', id: 'gpt-5' }));

    const state = await h.presets.apply('root-9', 'powerful', undefined, {
      forceOrchestrator: true,
    });

    expect(switches).toEqual([
      {
        sessionID: 'root-9',
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
      },
    ]);
    expect(state.rootForce).toEqual({
      outcome: 'switched',
      model: 'anthropic/claude-opus-4-6',
    });
    const stored = h.storage.get(storageKey('root-9')) as {
      rootForce?: unknown;
    };
    expect(stored.rootForce).toEqual({
      model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
      temperature: 0.4,
      providerOptions: { thinking: { type: 'enabled' } },
      managedProviderOptionKeys: ['thinking'],
    });
  });

  test('a missing pre-switch model rejects the flag before any mutation', async () => {
    const switches: Array<unknown> = [];
    const h = makeHarness({
      named: async () => FORCE_BUNDLE,
      presetOrchestratorForce: async () => ({
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
        temperature: 0.4,
        providerOptions: { thinking: { type: 'enabled' } },
      }),
      switchModel: async (input) => {
        switches.push(input);
      },
    });
    // No host model pin: there is nothing to restore on a commit failure.
    h.setGetResponse(rootInfo());

    await expect(
      h.presets.apply('root-9', 'powerful', undefined, {
        forceOrchestrator: true,
      }),
    ).rejects.toThrow('current session model is unavailable');
    expect(switches).toEqual([]);
    expect(h.storage.has(storageKey('root-9'))).toBe(false);
  });

  test('readState consumes a persisted mismatched force so a native pick wins', async () => {
    const h = makeHarness({
      named: async () => FORCE_BUNDLE,
      presetOrchestratorForce: async () => ({
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
        temperature: 0.4,
        providerOptions: { thinking: { type: 'enabled' } },
      }),
      switchModel: async () => {},
    });
    h.setGetResponse(rootInfo({ providerID: 'openai', id: 'gpt-5' }));
    await h.presets.apply('root-9', 'powerful', undefined, {
      forceOrchestrator: true,
    });

    // A native pick to another model: the read (not just the next
    // admission) consumes and persists the stripped binding.
    h.setGetResponse(rootInfo({ providerID: 'openai', id: 'gpt-5-mini' }));
    const read = await h.presets.readState('root-9');
    expect(read.root).toEqual({
      model: 'openai/gpt-5-mini',
      forced: false,
    });
    let stored = h.storage.get(storageKey('root-9')) as {
      rootForce?: unknown;
      bundle: { presetName: string };
    };
    expect(stored.rootForce).toBeUndefined();
    expect(stored.bundle.presetName).toBe('powerful');

    // Returning to the formerly forced model natively must not resurrect
    // the force: the persisted record stays stripped.
    h.setGetResponse(
      rootInfo({ providerID: 'anthropic', id: 'claude-opus-4-6' }),
    );
    const reread = await h.presets.readState('root-9');
    expect(reread.root).toEqual({
      model: 'anthropic/claude-opus-4-6',
      forced: false,
    });
    stored = h.storage.get(storageKey('root-9')) as {
      rootForce?: unknown;
    };
    expect(stored.rootForce).toBeUndefined();
  });

  test('stored force unions merged managed names for clearing, never merged values', async () => {
    const switches: Array<unknown> = [];
    const h = makeHarness({
      // The merged bundle carries startup-generation history: a diverged
      // `reasoning` key absent from the preset's own forced options, plus
      // overridden values that must never become the force target.
      named: async () => ({
        ...FORCE_BUNDLE,
        profiles: {
          ...FORCE_BUNDLE.profiles,
          orchestrator: {
            ...FORCE_BUNDLE.profiles.orchestrator,
            model: { providerID: 'openai', id: 'gpt-5' },
            temperature: 1,
            providerOptions: { overridden: true },
            managedProviderOptionKeys: ['reasoning', 'overridden'],
          },
        },
      }),
      presetOrchestratorForce: async () => ({
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
        temperature: 0.4,
        providerOptions: { thinking: { type: 'enabled' } },
      }),
      switchModel: async (input) => {
        switches.push(input);
      },
    });
    h.setGetResponse(rootInfo({ providerID: 'openai', id: 'gpt-5' }));

    await h.presets.apply('root-9', 'powerful', undefined, {
      forceOrchestrator: true,
    });

    expect(switches).toEqual([
      {
        sessionID: 'root-9',
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
      },
    ]);
    const stored = h.storage.get(storageKey('root-9')) as {
      rootForce?: unknown;
    };
    // Own model/temperature/values win; the merged managed names ride
    // along for clearing only, so the request cleanup drops a stale
    // startup `reasoning` value the forced options no longer set.
    expect(stored.rootForce).toEqual({
      model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
      temperature: 0.4,
      providerOptions: { thinking: { type: 'enabled' } },
      managedProviderOptionKeys: ['reasoning', 'overridden', 'thinking'],
    });
  });

  test('a variant-only native pick of the same model keeps the force', async () => {
    const h = makeHarness({
      named: async () => FORCE_BUNDLE,
      presetOrchestratorForce: async () => ({
        model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
        temperature: 0.4,
        providerOptions: { thinking: { type: 'enabled' } },
      }),
      switchModel: async () => {},
    });
    h.setGetResponse(rootInfo({ providerID: 'openai', id: 'gpt-5' }));
    await h.presets.apply('root-9', 'powerful', undefined, {
      forceOrchestrator: true,
    });

    // Same forced model, new native variant: consumption compares
    // provider+id only, so the forced temperature/options keep applying.
    h.setGetResponse(
      rootInfo({
        providerID: 'anthropic',
        id: 'claude-opus-4-6',
        variant: 'stable',
      }),
    );
    await h.presets.ensureAdmission('root-9');
    const stored = h.storage.get(storageKey('root-9')) as {
      rootForce?: unknown;
    };
    expect(stored.rootForce).toBeDefined();
  });

  test('a fresh instance after restart consumes the persisted mismatched force', async () => {
    const forceProfile = {
      model: { providerID: 'anthropic', id: 'claude-opus-4-6' },
      temperature: 0.4,
      providerOptions: { thinking: { type: 'enabled' } },
    };
    const h = makeHarness({
      named: async () => FORCE_BUNDLE,
      presetOrchestratorForce: async () => forceProfile,
      switchModel: async () => {},
    });
    h.setGetResponse(rootInfo({ providerID: 'openai', id: 'gpt-5' }));
    await h.presets.apply('root-9', 'powerful', undefined, {
      forceOrchestrator: true,
    });
    await h.presets.dispose();

    // A native pick intervened while no instance was live. A fresh
    // instance (empty cache, same KV) must still consume and persist.
    const live: unknown = rootInfo({ providerID: 'openai', id: 'gpt-5-mini' });
    const restarted = createSessionPresets({
      storage: h.backend,
      session: {
        get: async () => live,
      },
      directory: DIRECTORY,
      current: () => BUNDLE,
      named: async () => FORCE_BUNDLE,
      presetOrchestratorForce: async () => forceProfile,
    });
    try {
      await restarted.ensureAdmission('root-9');
    } finally {
      await restarted.dispose();
    }
    const stored = h.storage.get(storageKey('root-9')) as {
      rootForce?: unknown;
      bundle: { presetName: string };
    };
    expect(stored.rootForce).toBeUndefined();
    expect(stored.bundle.presetName).toBe('powerful');
  });
});

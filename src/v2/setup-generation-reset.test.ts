/**
 * Generation-scope tests for the v2 one-time degradation warning latches.
 *
 * `opencode reload` (v2.0.7) destroys and recreates plugin instances
 * inside one process, so module-level latches survive the disposal. Each
 * setup() invocation must rearm them: the reloaded generation must not
 * stay silent about host-capability degradations that the previous
 * generation already reported.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as pluginFactory from '../index';
import {
  liveDirectoryCountForTests,
  resetLiveDirectoriesForTests,
} from '../utils/event-directory-scope';
import { flushLoggerForTesting, initLogger } from '../utils/logger';
import {
  createChatHeadersBridge,
  createPermissionRulesBridge,
  createV2Setup,
  resetV2GenerationWarnings,
} from './setup';
import type { V2Context, V2SessionModelRequestEvent } from './types';

const PERMISSION_IDENTITY_UNAVAILABLE_WARNING =
  '[v2][permission-rules] child identity unavailable; its permission policy ' +
  'cannot be verified';

function makePrimaryRequest(): V2SessionModelRequestEvent {
  return {
    sessionID: 'ses_gen_reset',
    agent: 'orchestrator',
    model: { id: 'some-model', providerID: 'anthropic' },
    kind: 'primary',
    headers: {},
  };
}

/** Bridge session with an unknown lookup and no expected writes. */
function makeGenerationSession() {
  return {
    get: async () => undefined,
    update: async () => {
      throw new Error('unexpected session.update call');
    },
  };
}

describe('v2 generation warning latches', () => {
  let originalEnv: typeof process.env;
  let fixtureRoot: string;
  let logDir: string;

  const countLoggedLines = async (text: string): Promise<number> => {
    await flushLoggerForTesting();
    let joined = '';
    for (const entry of readdirSync(logDir)) {
      if (entry.startsWith('oh-my-opencode-slim.') && entry.endsWith('.log')) {
        joined += readFileSync(path.join(logDir, entry), 'utf8');
      }
    }
    return joined.split(text).length - 1;
  };

  beforeEach(async () => {
    originalEnv = { ...process.env };
    fixtureRoot = await mkdtemp(path.join(tmpdir(), 'omo-v2-gen-reset-'));
    logDir = path.join(fixtureRoot, 'logs');
    process.env.OPENCODE_CONFIG_DIR = path.join(fixtureRoot, 'config');
    process.env.XDG_CONFIG_HOME = path.join(fixtureRoot, 'xdg-config');
    process.env.XDG_DATA_HOME = path.join(fixtureRoot, 'xdg-data');
    process.env.XDG_CACHE_HOME = path.join(fixtureRoot, 'xdg-cache');
    process.env.OPENCODE_LOG_DIR = logDir;
    delete process.env.OH_MY_OPENCODE_SLIM_DISABLE;
    initLogger();
  });

  afterEach(async () => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
    await rm(fixtureRoot, { recursive: true, force: true });
  });

  test('resetV2GenerationWarnings rearms the setup-side latches', async () => {
    // Other focused setup suites share these module-level latches in the same
    // Bun process; establish this test's initial generation explicitly.
    resetV2GenerationWarnings();
    const drift = mock(() => {});
    const headersBridge = createChatHeadersBridge(new Map(), drift);
    const rulesBridge = createPermissionRulesBridge(makeGenerationSession(), {
      permissionForAgent: () => ({ read: { file: 'allow' } }),
      pluginAgents: new Set(['fixer']),
    });

    // Fire twice: the module latches must suppress the second notice.
    await headersBridge(makePrimaryRequest());
    await headersBridge(makePrimaryRequest());
    await rulesBridge.ensurePromptPermission('ses_gen_unknown');
    await rulesBridge.ensurePromptPermission('ses_gen_unknown');
    expect(drift).toHaveBeenCalledTimes(1);
    expect(
      await countLoggedLines(PERMISSION_IDENTITY_UNAVAILABLE_WARNING),
    ).toBe(1);

    resetV2GenerationWarnings();

    await headersBridge(makePrimaryRequest());
    await rulesBridge.ensurePromptPermission('ses_gen_unknown');
    expect(drift).toHaveBeenCalledTimes(2);
    expect(
      await countLoggedLines(PERMISSION_IDENTITY_UNAVAILABLE_WARNING),
    ).toBe(2);
    await rulesBridge.dispose();
  });

  test('setup() entry rearms all generation warning latches', async () => {
    // Start from a clean generation: earlier tests in this file leave
    // the latches armed.
    resetV2GenerationWarnings();

    // Arm every latch through its public trigger surface first.
    const drift = mock(() => {});
    const headersBridge = createChatHeadersBridge(new Map(), drift);
    const rulesBridge = createPermissionRulesBridge(makeGenerationSession(), {
      permissionForAgent: () => ({ read: { file: 'allow' } }),
      pluginAgents: new Set(['fixer']),
    });
    await headersBridge(makePrimaryRequest());
    await rulesBridge.ensurePromptPermission('ses_gen_unknown');
    expect(drift).toHaveBeenCalledTimes(1);
    expect(
      await countLoggedLines(PERMISSION_IDENTITY_UNAVAILABLE_WARNING),
    ).toBe(1);

    const projectDir = path.join(fixtureRoot, 'project');
    await Bun.write(
      path.join(
        process.env.OPENCODE_CONFIG_DIR as string,
        'oh-my-opencode-slim.json',
      ),
      JSON.stringify({ companion: { enabled: false } }),
    );

    const cleanup = await createV2Setup()(makeSetupCtx(projectDir));
    try {
      // The new generation's bridges must warn again on the same
      // degradations instead of inheriting the old latches.
      await headersBridge(makePrimaryRequest());
      await rulesBridge.ensurePromptPermission('ses_gen_unknown');
      expect(drift).toHaveBeenCalledTimes(2);
      expect(
        await countLoggedLines(PERMISSION_IDENTITY_UNAVAILABLE_WARNING),
      ).toBe(2);
    } finally {
      await rulesBridge.dispose();
      await cleanup();
    }
  }, 20_000);
});

describe('v2 setup directory claim', () => {
  let originalEnv: typeof process.env;
  let fixtureRoot: string;

  beforeEach(async () => {
    originalEnv = { ...process.env };
    fixtureRoot = await mkdtemp(path.join(tmpdir(), 'omo-v2-claim-'));
    process.env.OPENCODE_CONFIG_DIR = path.join(fixtureRoot, 'config');
    process.env.XDG_CONFIG_HOME = path.join(fixtureRoot, 'xdg-config');
    process.env.XDG_DATA_HOME = path.join(fixtureRoot, 'xdg-data');
    process.env.XDG_CACHE_HOME = path.join(fixtureRoot, 'xdg-cache');
    process.env.OPENCODE_LOG_DIR = path.join(fixtureRoot, 'logs');
    delete process.env.OH_MY_OPENCODE_SLIM_DISABLE;
    resetLiveDirectoriesForTests();
  });

  afterEach(async () => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
    resetLiveDirectoriesForTests();
    await rm(fixtureRoot, { recursive: true, force: true });
  });

  test('unsupported V2 positive limit rejects before a directory claim', async () => {
    await Bun.write(
      path.join(
        process.env.OPENCODE_CONFIG_DIR as string,
        'oh-my-opencode-slim.json',
      ),
      JSON.stringify({ backgroundJobs: { wallClockTimeoutMs: 900000 } }),
    );
    await expect(
      createV2Setup()(makeSetupCtx(path.join(fixtureRoot, 'project'))),
    ).rejects.toThrow(/wallClockTimeoutMs/i);
    expect(liveDirectoryCountForTests()).toBe(0);
  });

  test('factory failure propagates and releases the directory claim', async () => {
    const failure = new Error('factory cannot initialize');
    const factory = spyOn(pluginFactory, 'OhMyOpenCodeLite').mockRejectedValue(
      failure,
    );
    try {
      await expect(
        createV2Setup()(makeSetupCtx(path.join(fixtureRoot, 'project'))),
      ).rejects.toBe(failure);
      expect(liveDirectoryCountForTests()).toBe(0);
    } finally {
      factory.mockRestore();
    }
  });

  test('setup failure after factory init releases the claim', async () => {
    await Bun.write(
      path.join(
        process.env.OPENCODE_CONFIG_DIR as string,
        'oh-my-opencode-slim.json',
      ),
      JSON.stringify({ companion: { enabled: false } }),
    );
    const ctx = makeSetupCtx(path.join(fixtureRoot, 'project'));
    const session = ctx.session as unknown as {
      hook: (name: string, cb: unknown) => Promise<{ dispose(): void }>;
    };
    const hook = session.hook;
    session.hook = async (name, cb) => {
      if (name === 'context') throw new Error('context hook rejected');
      return hook(name, cb);
    };

    await expect(createV2Setup()(ctx)).rejects.toThrow('context hook rejected');
    expect(liveDirectoryCountForTests()).toBe(0);
  }, 20_000);
});

/** Compact full native v2 host context (all domains no-op). */
function makeSetupCtx(projectDir: string): V2Context {
  const reg = () => ({ dispose() {} });
  // Never-resolving event stream: the pump stays parked until cleanup.
  const pendingIterator = {
    next: () => new Promise(() => {}) as Promise<IteratorResult<never>>,
    return: () =>
      Promise.resolve({ value: undefined, done: true }) as Promise<
        IteratorResult<never>
      >,
  };
  const stored = new Map<string, unknown>();
  return {
    app: { name: 'opencode', version: 'v2-gen-reset-test' },
    options: {},
    rpc: {
      register: async () => reg(),
    },
    storage: {
      get: async (key: string) => stored.get(key),
      set: async (key: string, value: unknown) => {
        stored.set(key, value);
      },
      remove: async (key: string) => {
        stored.delete(key);
      },
      scan: async () => ({ entries: [] }),
    },
    location: {
      directory: projectDir,
      project: {
        id: 'proj_reset',
        directory: projectDir,
        canonical: projectDir,
      },
    },
    model: {
      list: async () => ({ data: [] }),
    },
    skill: {
      list: async () => [],
      transform: async (cb: (draft: unknown) => void) => {
        cb({ add: () => {}, update: () => {}, remove: () => {} });
        return reg();
      },
    },
    permission: {
      list: async () => [],
      get: async ({
        sessionID,
        requestID,
      }: {
        sessionID: string;
        requestID: string;
      }) => ({
        id: requestID,
        sessionID,
        action: 'read',
        resources: [],
      }),
      reply: async () => ({}),
      assert: async () => {},
    },
    agent: {
      transform: async (cb: (draft: unknown) => void) => {
        cb({
          list: () => [],
          get: () => undefined,
          default: () => {},
          update: () => {},
          remove: () => {},
        });
        return reg();
      },
      reload: async () => ({}),
      list: async () => [],
    },
    tool: {
      transform: async (cb: (draft: unknown) => void) => {
        cb({ add: () => {}, update: () => {}, get: () => undefined });
        return reg();
      },
      hook: async () => reg(),
    },
    command: {
      transform: async (cb: (draft: unknown) => void) => {
        cb({ add: () => {} });
        return reg();
      },
      list: async () => [],
    },
    session: {
      hook: async () => reg(),
      get: async () => undefined,
      wait: async () => {},
      list: async () => ({ data: [], cursor: {} }),
      interrupt: async () => ({}),
      update: async () => ({}),
      switchModel: async () => ({}),
      context: async () => [],
      prompt: async () => ({}),
      synthetic: async () => ({}),
      switchAgent: async () => ({}),
    },
    mcp: {
      transform: async (cb: (draft: unknown) => void) => {
        cb({
          list: () => [],
          get: () => undefined,
          set: () => {},
          update: () => {},
          remove: () => {},
        });
        return reg();
      },
      reload: async () => {},
    },
    event: {
      subscribe: () => ({ [Symbol.asyncIterator]: () => pendingIterator }),
    },
  } as unknown as V2Context;
}

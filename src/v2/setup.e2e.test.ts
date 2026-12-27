/**
 * End-to-end coverage for `createV2Setup()` against a hand-written mock
 * V2Context: factory init → all registrations → bridge interactions →
 * graceful degradation → dispose.
 *
 * Mock design:
 * - Every ctx domain (agent/tool/command/session/mcp/event/generate/
 *   location) is a programmable capture: draft methods record calls, hook
 *   registrations capture callbacks, transforms return disposables.
 * - `event.subscribe()` returns a test-controlled async iterator (manual
 *   push, pull counter, return() tracking).
 * - The v1 factory runs for real against a minimal temp-dir fixture
 *   (empty plugin config, companion disabled), mirroring src/index.test.ts.
 *
 * Assertion approaches (documented per the plan):
 * - Native task controls are observed through their registered tool surface;
 *   no plugin job board or background-job persistence is constructed.
 * - Event-pump mapping is proven name-specifically via cache-monitor: only
 *   the SYNTHESIZED `message.updated` (from v2 `session.step.ended`) can
 *   trip its bust warning, which is written to the plugin log
 *   (`OPENCODE_LOG_DIR` fixture + `flushLoggerForTesting`).
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  spyOn,
  test,
} from 'bun:test';
import * as fs from 'node:fs';
import { existsSync, readdirSync as readDirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import type { BundledSkillInfo } from '../cli/custom-skills';
import { withTuiAttachment } from '../companion/attachment-test-helper';
import { stateFilePath } from '../companion/manager';
import { RuntimeConfig } from '../config/runtime';
import { acquireMarketplaceLease } from '../marketplace/lease';
import { MarketplaceStore } from '../marketplace/store';
import { INTERNAL_INITIATOR_METADATA_KEY } from '../utils/internal-initiator';
import { flushLoggerForTesting } from '../utils/logger';
import { tick } from '../utils/test-timers';
import * as configWatch from './config-watch';
import { FRESH_DELEGATION_POLICY } from './fresh-delegation';
import { compilePermissionPolicy } from './permissions';
import type { SessionPresetRecord } from './session-presets';
import { createV2Setup } from './setup';
import type {
  V2Context,
  V2PermissionRule,
  V2SessionPresetRpcHandlers,
  V2SessionPromptEvent,
} from './types';

type CapturedTool = {
  name: string;
  input: {
    type: string;
    properties: Record<string, Record<string, unknown>>;
    required?: string[];
    additionalProperties?: boolean;
  };
  options?: { codemode?: boolean };
  execute: (input: unknown, context: unknown) => Promise<unknown>;
};

interface MockCalls {
  agentUpdates: Array<{ id: string }>;
  /** Latest projected draft per agent id, for permission assertions. */
  agentDrafts: Map<string, Record<string, unknown>>;
  agentRemoves: string[];
  agentDefault: string | undefined;
  agentTransformCount: number;
  toolAdds: CapturedTool[];
  commandAdds: Array<{ name: string; definition: Record<string, unknown> }>;
  skillAdds: BundledSkillInfo[];
  mcpSets: Array<{ name: string; config: Record<string, unknown> }>;
  /** Replay the registered MCP transform with the configured inventory. */
  replayMcp: () => void;
  hooks: string[];
  toolBeforeCb:
    | ((event: Record<string, unknown> & { input: unknown }) => Promise<void>)
    | undefined;
  toolAfterCb:
    | ((event: Record<string, unknown> & { result?: unknown }) => Promise<void>)
    | undefined;
  contextHookCb:
    | ((event: Record<string, unknown>) => Promise<void>)
    | undefined;
  promptHookCb:
    | ((event: {
        sessionID: string;
        messageID: string;
        prompt: { text: string };
      }) => Promise<void>)
    | undefined;
  modelRequestHookCb:
    | ((event: Record<string, unknown>) => Promise<void>)
    | undefined;
  retryHookCb: ((event: any) => Promise<void>) | undefined;
  disposed: string[];
  /** Replay registered skill transforms for one simulated state rebuild. */
  rebuildSkills: () => void;
  pluginUpdates: Array<Record<string, unknown>>;
  activatePlugins: () => Promise<void>;
}

/** Test-controlled event stream: manual push, pull/return observability. */
function createEventQueue() {
  const pending: Array<Record<string, unknown>> = [];
  let resolveNext:
    | ((r: IteratorResult<Record<string, unknown>>) => void)
    | undefined;
  let returnCalled = false;
  let pulled = 0;
  let resolveDrained: (() => void) | undefined;

  const iterator: AsyncIterator<Record<string, unknown>> = {
    next: () => {
      if (pending.length > 0) {
        pulled += 1;
        return Promise.resolve({
          value: pending.shift() as Record<string, unknown>,
          done: false,
        });
      }
      if (returnCalled) {
        return Promise.resolve({ value: undefined, done: true });
      }
      resolveDrained?.();
      resolveDrained = undefined;
      return new Promise((resolve) => {
        resolveNext = resolve;
      });
    },
    return: () => {
      returnCalled = true;
      resolveNext?.({ value: undefined, done: true });
      resolveNext = undefined;
      pending.length = 0;
      return Promise.resolve({ value: undefined, done: true });
    },
  };

  return {
    iterable: {
      [Symbol.asyncIterator]: () => {
        returnCalled = false;
        return iterator;
      },
    },
    push(event: Record<string, unknown>): void {
      if (returnCalled) return; // pump closed — dropped
      const resolve = resolveNext;
      resolveNext = undefined;
      if (resolve) {
        pulled += 1;
        resolve({ value: event, done: false });
      } else {
        pending.push(event);
      }
    },
    pulled: () => pulled,
    drained: () =>
      resolveNext
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            resolveDrained = resolve;
          }),
    isReturnCalled: () => returnCalled,
    pendingCount: () => pending.length,
  };
}

function makeMockV2Context(
  projectDir: string,
  skillDraftHasAdd = true,
  options: {
    mcpInventory?: ReadonlyArray<readonly [string, Record<string, unknown>]>;
  } = {},
): {
  ctx: V2Context;
  calls: MockCalls;
  events: ReturnType<typeof createEventQueue>;
  nativeSubagent: {
    description: string;
    execute: (input: unknown, context: unknown) => Promise<unknown>;
  };
} {
  const skillCallbacks = new Set<(draft: unknown) => void>();
  const agentCallbacks = new Set<(draft: unknown) => void>();
  const stored = new Map<string, unknown>();
  let pluginInventoryPublished = false;
  const nativeSubagent = {
    description: 'Native subagent',
    execute: async (_input: unknown, _context: unknown) => ({}),
  };
  const calls: MockCalls = {
    agentUpdates: [],
    agentDrafts: new Map(),
    agentRemoves: [],
    agentDefault: undefined,
    agentTransformCount: 0,
    toolAdds: [],
    commandAdds: [],
    skillAdds: [],
    mcpSets: [],
    replayMcp: () => {},
    hooks: [],
    toolBeforeCb: undefined,
    toolAfterCb: undefined,
    contextHookCb: undefined,
    promptHookCb: undefined,
    modelRequestHookCb: undefined,
    retryHookCb: undefined,
    disposed: [],
    pluginUpdates: [],
    rebuildSkills: () => {
      for (const cb of skillCallbacks) {
        cb({
          ...(skillDraftHasAdd
            ? {
                add: (skill: BundledSkillInfo) => {
                  calls.skillAdds.push(skill);
                },
              }
            : {}),
          get: () => undefined,
          list: () => [],
          remove: () => {},
          update: () => {},
        });
      }
    },
    activatePlugins: async () => {
      if (pluginInventoryPublished) return;
      pluginInventoryPublished = true;
      calls.pluginUpdates.push({
        id: 'evt_plugins',
        created: 1,
        type: 'plugin.updated',
        location: {
          directory: projectDir,
          ...(ctx.location?.workspaceID === undefined
            ? {}
            : { workspaceID: ctx.location.workspaceID }),
        },
        data: {},
      });
    },
  };
  const events = createEventQueue();
  const mcpInventory = options.mcpInventory ?? [];
  const reg = (label: string) => ({
    dispose: () => {
      calls.disposed.push(label);
    },
  });
  // The skill domain replays registered transforms on simulated dirty-state
  // rebuilds. The registration handle removes its callback on disposal.
  const ctx = {
    app: { name: 'opencode', version: 'v2-e2e' },
    rpc: { register: async () => reg('rpc.register') },
    options: {},
    storage: {
      get: async (key: string) => structuredClone(stored.get(key)),
      set: async (key: string, value: unknown) => {
        stored.set(key, structuredClone(value));
      },
      remove: async (key: string) => {
        stored.delete(key);
      },
      scan: async () => ({ entries: [] }),
    },
    location: {
      directory: projectDir,
      project: {
        id: 'proj_e2e',
        directory: projectDir,
        canonical: projectDir,
      },
    },
    agent: {
      transform: async (cb: (draft: unknown) => void) => {
        calls.agentTransformCount += 1;
        agentCallbacks.add(cb);
        runAgentTransform(cb);
        const registration = reg(`agent:${calls.agentTransformCount}`);
        return {
          dispose: () => {
            agentCallbacks.delete(cb);
            registration.dispose();
          },
        };
      },
      reload: async () => {
        for (const cb of agentCallbacks) runAgentTransform(cb);
      },
      list: async () => [...calls.agentDrafts.values()],
    },
    tool: {
      transform: async (cb: (draft: unknown) => void) => {
        cb({
          update: (id: string, update: (tool: unknown) => void) => {
            if (id === 'subagent') update(nativeSubagent);
          },
          get: (id: string) => (id === 'subagent' ? nativeSubagent : undefined),
          add: (toolDef: Record<string, unknown>) => {
            calls.toolAdds.push(toolDef as unknown as CapturedTool);
          },
        });
        return reg('tool.transform');
      },
      hook: async (
        name: 'execute.before' | 'execute.after',
        cb: (event: never) => Promise<void>,
      ) => {
        calls.hooks.push(`tool:${name}`);
        if (name === 'execute.before') {
          calls.toolBeforeCb = cb as unknown as MockCalls['toolBeforeCb'];
        } else {
          calls.toolAfterCb = cb as unknown as MockCalls['toolAfterCb'];
        }
        return reg(`tool.hook:${name}`);
      },
    },
    command: {
      transform: async (cb: (draft: unknown) => void) => {
        cb({
          add: (definition: Record<string, unknown>) => {
            calls.commandAdds.push({
              name: definition.name as string,
              definition,
            });
          },
        });
        return reg(`command:${calls.commandAdds.length}`);
      },
      list: async () => [],
    },
    skill: {
      transform: async (cb: (draft: unknown) => void) => {
        skillCallbacks.add(cb);
        return {
          dispose: () => {
            calls.disposed.push('skill.transform');
            skillCallbacks.delete(cb);
          },
        };
      },
      list: async () => [],
      reload: async () => {},
    },
    // The supported host supplies durable KV and location-qualified identity.
    // Other runtime methods stay absent unless a test needs them.
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({
        id: sessionID,
        directory: projectDir,
        agent: 'orchestrator',
      }),
      hook: async (
        name: 'context' | 'prompt' | 'retry' | 'model.request',
        cb: (event: never) => Promise<void>,
      ) => {
        calls.hooks.push(`session:${name}`);
        if (name === 'context') {
          calls.contextHookCb = cb as unknown as MockCalls['contextHookCb'];
        } else if (name === 'prompt') {
          calls.promptHookCb = cb as unknown as MockCalls['promptHookCb'];
        } else if (name === 'model.request') {
          calls.modelRequestHookCb =
            cb as unknown as MockCalls['modelRequestHookCb'];
        } else if (name === 'retry') {
          calls.retryHookCb = cb as MockCalls['retryHookCb'];
        }
        return reg(`session.hook:${name}`);
      },
    },
    mcp: {
      transform: async (cb: (draft: unknown) => void) => {
        const draft = () => ({
          list: () => mcpInventory,
          get: (name: string) =>
            mcpInventory.find(([key]) => key === name)?.[1],
          set: (name: string, config: Record<string, unknown>) => {
            calls.mcpSets.push({ name, config });
          },
          update: () => {},
          remove: () => {},
        });
        calls.replayMcp = () => cb(draft());
        cb(draft());
        return reg('mcp.transform');
      },
      reload: async () => {},
    },
    event: {
      subscribe: () => events.iterable,
    },
    generate: {
      text: async (input: { prompt: string }) => ({
        text: `generated:${input.prompt}`,
      }),
    },
  } as unknown as V2Context;

  function runAgentTransform(cb: (draft: unknown) => void): void {
    cb({
      list: () => [],
      get: () => undefined,
      default: (id: string | undefined) => {
        calls.agentDefault = id;
      },
      update: (id: string, fn: (agent: unknown) => void) => {
        calls.agentUpdates.push({ id });
        const draft: Record<string, unknown> = {};
        fn(draft);
        calls.agentDrafts.set(id, draft);
      },
      remove: (id: string) => {
        calls.agentRemoves.push(id);
        calls.agentDrafts.delete(id);
      },
    });
  }

  return { ctx, calls, events, nativeSubagent };
}

/** v2 per-step usage telemetry event (cache-monitor bust signature). */
let usageSequence = 0;
function v2UsageEvent(
  sessionID: string,
  tokens: { input: number; read: number; write?: number },
): Record<string, unknown> {
  const sequence = ++usageSequence;
  return {
    id: `evt_usage_${sequence}`,
    created: sequence,
    type: 'session.step.ended',
    data: {
      sessionID,
      assistantMessageID: `msg_usage_${sequence}`,
      finish: 'stop',
      cost: 0,
      tokens: {
        input: tokens.input,
        output: 5,
        reasoning: 0,
        cache: { read: tokens.read, write: tokens.write ?? 0 },
      },
    },
  };
}

describe('createV2Setup e2e', () => {
  let originalEnv: typeof process.env;
  let fixtureRoot: string;
  let projectDir: string;
  let configDir: string;
  let logDir: string;

  const readPluginLog = (): string => {
    const files = readDirSync(logDir).filter(
      (f) => f.startsWith('oh-my-opencode-slim.') && f.endsWith('.log'),
    );
    return files
      .map((f) => readFileSync(path.join(logDir, f), 'utf8'))
      .join('');
  };

  const settlePump = async (ms = 50): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await flushLoggerForTesting();
  };

  beforeEach(async () => {
    originalEnv = { ...process.env };
    fixtureRoot = await mkdtemp(path.join(tmpdir(), 'omo-v2-setup-e2e-'));
    projectDir = path.join(fixtureRoot, 'project');
    configDir = path.join(fixtureRoot, 'config');
    logDir = path.join(fixtureRoot, 'logs');
    await mkdir(path.join(projectDir, '.opencode'), { recursive: true });
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      // Minimal fixture: empty plugin config with the companion disabled so
      // factory init stays hermetic (no user config, no side processes).
      JSON.stringify({ companion: { enabled: false } }),
    );
    process.env.OPENCODE_CONFIG_DIR = configDir;
    process.env.XDG_CONFIG_HOME = path.join(fixtureRoot, 'xdg-config');
    process.env.XDG_DATA_HOME = path.join(fixtureRoot, 'xdg-data');
    process.env.XDG_CACHE_HOME = path.join(fixtureRoot, 'xdg-cache');
    process.env.OPENCODE_LOG_DIR = logDir;
    delete process.env.OH_MY_OPENCODE_SLIM_DISABLE;
  });

  afterEach(async () => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
    await rm(fixtureRoot, { recursive: true, force: true });
  });

  test('task_status recovers follow-up IDs from one native page without reading child state', async () => {
    const { ctx, calls } = makeMockV2Context(projectDir);
    const child = {
      id: 'ses_child',
      parentID: 'ses_parent',
      title: 'Fix\n  login',
      agent: 'fixer',
      time: { created: 1, updated: 2, busy: 2 },
    };
    const metadata = {
      codemodeAgent: { childID: 'ses_code', structured: false },
    };
    const list = jest.fn(async () => ({
      data: [
        { ...child, metadata }, // An inherited marker is not this child's.
        { ...child, id: 'ses_ext.1' },
        { ...child, id: 'ses_second' },
        { ...child, id: 'ses_other', parentID: 'ses_foreign' },
        { ...child, id: 'ses_old', time: { ...child.time, archived: 0 } },
        { ...child, id: 'ses_aut_job_1' },
        { ...child, id: 'ses_code', metadata },
      ],
      cursor: { next: 'opaque' },
    }));
    ctx.session.list = list;
    ctx.session.get = jest.fn(async () => child);
    ctx.session.context = jest.fn(async () => []);
    ctx.permission = { list: jest.fn(async () => []), reply: jest.fn() };
    const cleanup = await createV2Setup()(ctx);
    try {
      const status = calls.toolAdds.find((tool) => tool.name === 'task_status');
      if (!status) throw new Error('task_status not registered');
      const context = { sessionID: child.parentID };
      expect(await status.execute({ search: 'Fix' }, context)).toEqual({
        content: 'ses_child fixer Fix login\nses_second fixer Fix login',
      });
      expect(list).toHaveBeenCalledWith({
        parentID: child.parentID,
        archived: false,
        search: 'Fix',
        limit: 50,
      });
      expect(ctx.session.get).not.toHaveBeenCalled();
      expect(ctx.session.context).not.toHaveBeenCalled();
      expect(ctx.permission.list).not.toHaveBeenCalled();
      await status.execute({ sessionID: child.id }, context);
      expect(ctx.session.get).toHaveBeenCalledTimes(1);
      expect(list).toHaveBeenCalledTimes(1);
    } finally {
      await cleanup();
    }
  });

  test('ast-grep tools follow the moved child session directory', async () => {
    // Isolate real CLI execution from process-wide mocks in other suites.
    if (!process.env.OMOS_AST_MOVE_CHILD) {
      const child = Bun.spawn(
        [
          process.execPath,
          'test',
          import.meta.path,
          '-t',
          'ast-grep tools follow the moved child session directory',
        ],
        {
          env: { ...process.env, OMOS_AST_MOVE_CHILD: '1' },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      const [stdout, stderr, exit] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect({ exit, stdout, stderr }).toEqual(
        expect.objectContaining({ exit: 0 }),
      );
      return;
    }

    const { setSgCliPath } = await import('../tools/ast-grep/constants');
    setSgCliPath(
      path.join(
        path.dirname(
          createRequire(import.meta.url).resolve('@ast-grep/cli/package.json'),
        ),
        process.platform === 'win32' ? 'ast-grep.exe' : 'ast-grep',
      ),
    );
    const movedDir = path.join(fixtureRoot, 'moved');
    await mkdir(movedDir);
    const original = 'console.log("server");\n';
    const moved = 'console.log("moved");\n';
    await Bun.write(path.join(projectDir, 'sample.js'), original);
    await Bun.write(path.join(movedDir, 'sample.js'), moved);
    const { ctx, calls } = makeMockV2Context(projectDir);
    const reads: string[] = [];
    let sessionDirectory = projectDir;
    ctx.session.get = async ({ sessionID }) => {
      reads.push(sessionID);
      return { id: sessionID, location: { directory: sessionDirectory } };
    };
    const cleanup = await createV2Setup()(ctx);
    try {
      const search = calls.toolAdds.find(
        (tool) => tool.name === 'ast_grep_search',
      );
      const replace = calls.toolAdds.find(
        (tool) => tool.name === 'ast_grep_replace',
      );
      expect(search).toBeDefined();
      expect(replace).toBeDefined();
      if (!search || !replace) throw new Error('ast-grep tools not registered');
      const input = { pattern: 'console.log($$$ARGS)', lang: 'javascript' };
      const context = { sessionID: 'ses_child' };
      expect(
        ((await search.execute(input, context)) as { content: string }).content,
      ).toContain('server');
      sessionDirectory = movedDir;
      const found = (await search.execute(input, context)) as {
        content: string;
      };
      expect(found.content).toContain('moved');
      expect(found.content).not.toContain('server');
      const rewritten = (await replace.execute(
        { ...input, rewrite: 'console.error($$$ARGS)', dryRun: false },
        context,
      )) as { content: string };
      expect(rewritten.content).toContain('[APPLIED]');
      expect(await Bun.file(path.join(projectDir, 'sample.js')).text()).toBe(
        original,
      );
      expect(await Bun.file(path.join(movedDir, 'sample.js')).text()).toBe(
        moved.replace('console.log', 'console.error'),
      );
      expect(reads).toEqual(['ses_child', 'ses_child', 'ses_child']);

      const status = calls.toolAdds.find((tool) => tool.name === 'task_status');
      expect(status).toBeDefined();
      await expect(status?.execute({}, context)).rejects.toThrow(
        'requires sessionID',
      );
      expect(reads).toEqual(['ses_child', 'ses_child', 'ses_child']);

      ctx.session.get = async ({ sessionID }) => ({
        data: { id: sessionID, location: { directory: movedDir } },
      });
      expect(
        (
          (await search.execute(
            { ...input, pattern: 'console.error($$$ARGS)' },
            context,
          )) as { content: string }
        ).content,
      ).toContain('moved');

      ctx.session.get = async () => {
        throw new Error('lookup failed');
      };
      await expect(
        replace.execute(
          { ...input, rewrite: 'console.error($$$ARGS)', dryRun: false },
          context,
        ),
      ).rejects.toThrow('lookup failed');
      ctx.session.get = async () => ({
        id: 'ses_other',
        location: { directory: projectDir },
      });
      await expect(
        replace.execute(
          { ...input, rewrite: 'console.error($$$ARGS)', dryRun: false },
          context,
        ),
      ).rejects.toThrow('invalid session location');
      ctx.session.get = async () => ({
        id: 'ses_child',
        location: { directory: 'relative' },
      });
      await expect(search.execute(input, context)).rejects.toThrow(
        'invalid session location',
      );
      ctx.session.get = async () => ({
        id: 'ses_child',
        directory: projectDir,
      });
      await expect(
        replace.execute(
          { ...input, rewrite: 'console.error($$$ARGS)', dryRun: false },
          context,
        ),
      ).rejects.toThrow('invalid session location');
      await expect(search.execute(input, {})).rejects.toThrow(
        'missing session ID',
      );
      expect(await Bun.file(path.join(projectDir, 'sample.js')).text()).toBe(
        original,
      );
      expect(await Bun.file(path.join(movedDir, 'sample.js')).text()).toBe(
        moved.replace('console.log', 'console.error'),
      );

      delete ctx.session.get;
      expect(
        ((await search.execute(input, context)) as { content: string }).content,
      ).toContain('server');
    } finally {
      await cleanup();
    }
  }, 30_000);

  test('registers agents, tools, commands, mcp, and hooks on a full ctx', async () => {
    const { ctx, calls } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);

    expect(calls.agentUpdates.map((u) => u.id)).toContain('orchestrator');
    expect(calls.agentDefault).toBe('orchestrator');
    expect(calls.toolAdds.length).toBeGreaterThan(0);
    expect(calls.toolAdds.map((tool) => tool.name)).toContain(
      'marketplace_inspect',
    );
    expect(calls.toolAdds.map((tool) => tool.name)).toContain(
      'marketplace_manage',
    );
    // CodeMode split (upstream Tool.snapshot): every registered tool must
    // carry `options: { codemode: false }` or it never becomes a direct
    // model-visible tool definition — it lands in the `execute` tool's
    // confined JS runtime and session catalogs yield `Unknown tool: ...`.
    for (const tool of calls.toolAdds) {
      expect(tool.options).toEqual({ codemode: false });
    }
    expect(calls.commandAdds.map((c) => c.name)).toContain('deepwork');
    expect(calls.commandAdds.map((c) => c.name)).toContain('interview');
    expect(calls.commandAdds.map((c) => c.name)).toContain('preset');
    expect(calls.mcpSets.map((m) => m.name)).toEqual(['context7', 'gh_grep']);
    expect(calls.mcpSets.map((m) => m.config)).toEqual([
      expect.objectContaining({ type: 'remote' }),
      expect.objectContaining({ type: 'remote' }),
    ]);
    expect(calls.hooks).toContain('session:context');
    expect(calls.hooks).toContain('session:prompt');
    expect(calls.hooks).toContain('tool:execute.before');
    expect(calls.hooks).toContain('tool:execute.after');
    expect(calls.contextHookCb).toBeFunction();
    expect(calls.promptHookCb).toBeFunction();
    await calls.promptHookCb?.({
      sessionID: 'ses_baseline_unknown',
      messageID: 'msg_baseline',
      prompt: { text: 'baseline' },
    });

    await cleanup();
    expect(calls.disposed.length).toBeGreaterThan(0);
  }, 20_000);

  test('registered tool schemas preserve argument descriptions and constraints', async () => {
    const { ctx, calls } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);
    try {
      const input = (name: string) => {
        const registered = calls.toolAdds.find((tool) => tool.name === name);
        if (!registered) throw new Error(`${name} was not registered`);
        return registered.input;
      };
      expect(input('task_status')).toMatchObject({
        type: 'object',
        properties: {
          sessionID: { type: 'string' },
          search: { type: 'string' },
        },
        additionalProperties: false,
      });
      expect(input('task_cancel')).toMatchObject({
        type: 'object',
        properties: {
          sessionID: {
            type: 'string',
            description: 'Exact child session ID',
          },
        },
        required: ['sessionID'],
        additionalProperties: false,
      });
      expect(input('task_reply')).toMatchObject({
        properties: {
          request_id: {
            type: 'string',
            minLength: 1,
            description: 'Pending permission request ID',
          },
          reply: {
            type: 'string',
            enum: ['once', 'always', 'reject'],
            description: 'Permission decision; defaults to once',
          },
        },
        required: ['sessionID', 'request_id'],
      });
      expect(input('webfetch')).toMatchObject({
        properties: {
          timeout: {
            type: 'number',
            description: 'Timeout in seconds, max 120.',
          },
          format: {
            type: 'string',
            enum: ['text', 'markdown', 'html'],
            default: 'markdown',
          },
        },
      });
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('interview tool uses the injected bridge service and fences after disposal', async () => {
    const { ctx, calls } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);
    const tool = calls.toolAdds.find(
      (candidate) => candidate.name === 'interview_submit_state',
    );
    if (!tool) throw new Error('interview_submit_state was not registered');
    const input = { state: { summary: 'Spec', questions: [] } };
    const toolContext = { sessionID: 'ses_no_interview', messageID: 'msg_1' };
    try {
      // The setup injected the eager bridge service, so the resolver reaches
      // the interview domain and rejects for lack of an active interview.
      await expect(tool.execute(input, toolContext)).resolves.toEqual({
        content: '⎔ Interview state rejected: no active interview',
      });
    } finally {
      await cleanup();
    }
    // The bridge (and its closed per-session server) is disposed; a stale
    // tool definition must not restart it.
    await expect(tool.execute(input, toolContext)).rejects.toThrow(
      'interview service unavailable',
    );
  }, 20_000);

  test('session preset RPC and native execute bind one captured team before progress and first prompt', async () => {
    for (const [agentName, model, builtin] of [
      [
        'market-static',
        {
          source: 'explicit',
          candidates: [
            { id: 'manifest/model', variant: 'manifest-v' },
            'manifest-backup/model',
          ],
        },
        undefined,
      ],
      ['market-session', { source: 'session' }, undefined],
      ['market-builtin', { source: 'builtin' }, 'oracle'],
      ['market-orchestrator', { source: 'orchestrator' }, undefined],
    ] as const) {
      new MarketplaceStore({ pluginVersion: '3.2.0' }).install({
        manifest: {
          schemaVersion: 2,
          id: `team/${agentName}`,
          version: '1.0.0',
          displayName: agentName,
          description: 'Inference snapshot fixture',
          agentName,
          prompt: 'Keep resources frozen.',
          skills: [],
          mcps: [],
          tools: ['read'],
          author: { name: 'Test' },
          tags: [],
          license: 'MIT',
          compatibility: { plugin: '>=1.0.0' },
          temperature: 0.25,
          model,
          ...(builtin ? { extends: { builtin, promptMode: 'append' } } : {}),
          routing: {
            description: 'Snapshot fixture',
            when: 'Testing inference.',
            keywords: ['snapshot'],
          },
        } as never,
      });
    }
    const configPath = path.join(
      projectDir,
      '.opencode',
      'oh-my-opencode-slim.json',
    );
    const validConfig = {
      companion: { enabled: false },
      preset: 'A',
      agents: {
        orchestrator: { displayName: 'lead-team' },
        'market-session': { options: { nativeReasoning: true } },
        explorer: {
          temperature: 0.35,
          options: { shared: 'root', root: true },
        },
        oracle: {
          displayName: 'research-team',
          temperature: 0.4,
          variant: 'root-variant',
          options: { shared: 'root', root: true },
        },
      },
      presets: {
        Parent: {
          oracle: {
            model: 'ancestor/model',
            options: { ancestor: true, order: 'ancestor', shared: 'ancestor' },
          },
          explorer: {
            options: { ancestor: true, order: 'ancestor', shared: 'ancestor' },
          },
        },
        A: {
          marketplace: {
            agents: [
              'team/market-static',
              'team/market-session',
              'team/market-builtin',
              'team/market-orchestrator',
            ],
          },
          'market-static': {
            model: [
              { id: 'override/model', variant: 'chain-v' },
              'override-backup/model',
            ],
            variant: 'override-v',
            temperature: 0.75,
            options: { stalePreset: true },
          },
          fixer: { inheritModelFrom: 'session', variant: 'medium' },
          explorer: {
            model: ['test/a', 'backup/a'],
            variant: 'high',
            temperature: 0.1,
            options: { reasoning: 'A', onlyA: true },
          },
        },
        B: {
          extends: 'Parent',
          agents: {
            oracle: {
              model: 'child/model',
              temperature: 0.8,
              variant: 'child-variant',
              options: { order: 'child', child: true, shared: 'child' },
            },
            fixer: {
              model: 'test/fixed',
              inheritModelFrom: 'session',
              variant: 'low',
            },
            explorer: {
              model: ['test/b', 'backup/b'],
              variant: 'low',
              temperature: 0.8,
              options: { reasoning: 'B', order: 'child', shared: 'child' },
            },
          },
        },
        C: { 'market-session': { model: 'override/static' } },
      },
    };
    const config = JSON.stringify({
      ...validConfig,
      presets: {
        ...validConfig.presets,
        bad: { extends: 'missing', agents: { explorer: { temperature: 0.2 } } },
        cycleA: {
          extends: 'cycleB',
          agents: { explorer: { temperature: 0.2 } },
        },
        cycleB: {
          extends: 'cycleA',
          agents: { explorer: { temperature: 0.2 } },
        },
      },
    });
    await Bun.write(configPath, config);
    const { ctx, calls } = makeMockV2Context(projectDir);
    const originalAgentTransform = ctx.agent.transform;
    const hostOracle = {
      id: 'research-team',
      model: {
        providerID: 'host',
        id: 'oracle-model',
        variant: 'host-variant',
      },
      request: { body: { shared: 'host', host: true } },
    };
    const hostLead = {
      id: 'lead-team',
      model: { providerID: 'host', id: 'lead-model', variant: 'medium' },
    };
    ctx.agent.transform = (callback) =>
      originalAgentTransform((draft) =>
        callback({
          ...draft,
          list: () => [hostOracle, hostLead],
          get: (id) =>
            id === hostOracle.id
              ? hostOracle
              : id === hostLead.id
                ? hostLead
                : draft.get(id),
        }),
      );
    const stored = new Map<string, any>();
    const identities = new Map<string, any>([
      [
        'root',
        {
          id: 'root',
          directory: projectDir,
          agent: 'orchestrator',
          model: { providerID: 'native', id: 'root-model' },
        },
      ],
    ]);
    const order: string[] = [];
    let failContinuationWrite = false;
    let rpc: any;
    (ctx as any).rpc = {
      register: async (contract: { id: string }, handlers: unknown) => {
        if (contract.id === 'oh-my-opencode-slim.session-preset.v1') {
          rpc = handlers;
        }
        return { dispose() {} };
      },
    };
    (ctx as any).storage = {
      get: async (key: string) => structuredClone(stored.get(key)),
      set: async (key: string, value: unknown) => {
        if (failContinuationWrite && key === 'session-preset/v1/ses_child-1')
          throw new Error('snapshot write failed');
        stored.set(key, structuredClone(value));
        order.push(`persist:${key.split('/').at(-1)}`);
      },
      remove: async (key: string) => {
        stored.delete(key);
      },
      scan: async () => ({ entries: [] }),
    };
    ctx.session.get = async ({ sessionID }) => {
      const info = identities.get(sessionID);
      if (!info) return info;
      // Match native 2.1.2 session/info.fromRow, not the raw SQLite model:
      // an absent stored variant is projected as the default sentinel.
      return {
        ...info,
        location: { directory: info.directory },
        ...(info.model
          ? {
              model: {
                ...info.model,
                variant: info.model.variant ?? 'default',
              },
            }
          : {}),
      };
    };
    ctx.session.update = async () => ({});
    const resumableChildren = new Set(['ses_child-1']);
    (ctx.session as any).context = async ({
      sessionID,
    }: {
      sessionID: string;
    }) =>
      resumableChildren.has(sessionID)
        ? [
            {
              id: 'msg_delivered_user',
              type: 'user',
              text: 'work',
              time: { created: 1 },
            },
            {
              id: 'msg_completed_assistant',
              type: 'assistant',
              content: [{ type: 'text', text: 'done' }],
              finish: 'stop',
              time: { created: 2, completed: 3 },
            },
            {
              id: 'msg_idle',
              type: 'idle',
              outcome: 'succeeded',
              time: { created: 4 },
            },
          ]
        : [];
    const switches: unknown[] = [];
    ctx.session.switchModel = async (input) => {
      switches.push(input);
    };
    let nativeCalls = 0;
    let nativeFailure: 'authorization' | 'switch' | 'after-prompt' | undefined;
    let afterNativePrompt: ((sessionID: string) => Promise<void>) | undefined;
    let deliveredMetadata: Record<string, unknown>;
    const nativeInputs: Array<Record<string, unknown>> = [];
    const native = {
      description: 'native',
      execute: async (input: any, context: any) => {
        nativeCalls++;
        nativeInputs.push({ ...input });
        if (nativeFailure === 'authorization') throw new Error('native denied');
        const id = input.sessionID ?? `ses_child-${nativeCalls}`;
        const [selection, variant] = String(input.model ?? 'test/a#high').split(
          '#',
        );
        const [providerID, ...modelID] = selection.split('/');
        const model = {
          providerID,
          id: modelID.join('/'),
          ...(variant ? { variant } : {}),
        };
        if (!input.sessionID) {
          identities.set(id, {
            id,
            directory: projectDir,
            parentID: context.sessionID,
            agent: input.agent ?? 'explorer',
            model,
          });
          order.push(`create:${id}`);
        } else if (input.model) {
          if (nativeFailure === 'switch')
            throw new Error('native switch failed');
          identities.get(id).model = model;
        }
        await context.progress({ sessionID: id, status: 'running' });
        const admitted = {
          sessionID: id,
          messageID: `message-${nativeCalls}`,
          prompt: { text: 'work' },
          metadata: {},
        };
        await calls.promptHookCb?.(admitted);
        deliveredMetadata = admitted.metadata;
        order.push(`prompt:${id}`);
        await afterNativePrompt?.(id);
        if (nativeFailure === 'after-prompt') throw new Error('native failed');
        return {
          content: 'native-result',
          metadata: {
            sessionID: id,
            status: input.background ? 'running' : 'completed',
          },
        };
      },
    };
    let replay: (() => void) | undefined;
    ctx.tool.transform = async (cb) => {
      const run = () =>
        cb({
          add: (tool) => calls.toolAdds.push(tool),
          update: (id, update) => {
            if (id === 'subagent') update(native);
          },
          get: (id) => (id === 'subagent' ? native : undefined),
        });
      run();
      replay = run;
      return { dispose() {} };
    };
    const nativeExecute = native.execute;
    let cleanup = await createV2Setup()(ctx);
    try {
      await calls.activatePlugins();
      await calls.promptHookCb?.({
        sessionID: 'root',
        messageID: 'root-first',
        prompt: { text: 'start' },
      });
      const event = {
        tool: 'subagent',
        sessionID: 'root',
        id: 'call-1',
        input: { agent: 'explorer', prompt: 'work', background: false },
      };
      await calls.toolBeforeCb?.(event);
      expect((event.input as any).model).toBe('test/a#high');
      // Tool call ids need only identify a call within its parent session.
      // A second root using the same id cannot overwrite root A's capture.
      identities.set('second-root', {
        id: 'second-root',
        directory: projectDir,
        agent: 'orchestrator',
      });
      await rpc.apply(
        { sessionID: 'second-root', presetName: 'B' },
        { signal: new AbortController().signal },
      );
      const overlapping = {
        ...event,
        sessionID: 'second-root',
        input: {
          agent: 'explorer',
          prompt: 'other root work',
          background: false,
        },
      };
      await calls.toolBeforeCb?.(overlapping);
      expect((overlapping.input as any).model).toBe('test/b#low');
      expect(
        (
          await rpc.apply(
            { sessionID: 'root', presetName: 'B' },
            { signal: new AbortController().signal },
          )
        ).presetName,
      ).toBe('B');
      const execute = native.execute;
      replay?.();
      expect(native.execute).toBe(execute); // replay never nests wrappers
      await native.execute(event.input, {
        sessionID: 'root',
        id: 'call-1',
        signal: new AbortController().signal,
        progress: async () => {
          order.push('progress');
        },
      });
      expect(nativeCalls).toBe(1);
      // No execute.after was delivered. The wrapper itself consumed the
      // handoff, so replaying the same call cannot create another child.
      await expect(
        native.execute(event.input, {
          sessionID: 'root',
          id: 'call-1',
          signal: new AbortController().signal,
          progress: async () => {},
        }),
      ).rejects.toThrow('admission capture missing');
      expect(nativeCalls).toBe(1);
      expect(order.slice(-4)).toEqual([
        'create:ses_child-1',
        'persist:ses_child-1',
        'progress',
        'prompt:ses_child-1',
      ]);
      expect(
        stored.get('session-preset/v1/ses_child-1').bundle.presetName,
      ).toBe('A');
      expect(stored.get('session-preset/v1/ses_child-1').preserveModel).toBe(
        true,
      );
      expect(stored.get('session-preset/v1/ses_child-1').explicitModel).toBe(
        false,
      );
      const inherited = {
        tool: 'subagent',
        sessionID: 'ses_child-1',
        id: 'inherited-call',
        input: {
          agent: 'fixer',
          prompt: 'nested inherited work',
          background: false,
        },
      };
      await calls.toolBeforeCb?.(inherited);
      expect((inherited.input as any).model).toBe('test/a#medium');
      const next = {
        tool: 'subagent',
        sessionID: 'root',
        id: 'call-2',
        input: { agent: 'explorer', prompt: 'next', background: false },
      };
      await calls.toolBeforeCb?.(next);
      expect((next.input as any).model).toBe('test/b#low');
      await native.execute(next.input, {
        sessionID: 'root',
        id: 'call-2',
        signal: new AbortController().signal,
        progress: async () => {},
      });
      expect(
        stored.get('session-preset/v1/ses_child-2').bundle.presetName,
      ).toBe('B');
      const selectedProfiles = stored.get('session-preset/v1/ses_child-2')
        .bundle.profiles;
      expect(
        stored
          .get('session-preset/v1/ses_child-2')
          .bundle.chains.explorer.map((entry: any) => entry.id),
      ).toEqual(['test/b', 'backup/b']);
      expect(selectedProfiles.explorer.temperature).toBe(0.35);
      expect(selectedProfiles.explorer.providerOptions).toEqual({
        ancestor: true,
        order: 'child',
        shared: 'root',
        root: true,
        reasoning: 'B',
      });
      expect(selectedProfiles.oracle).toMatchObject({
        model: {
          providerID: 'host',
          id: 'oracle-model',
          variant: 'host-variant',
        },
        temperature: 0.4,
        providerOptions: { host: true, shared: 'host' },
      });
      const scalar = {
        tool: 'subagent',
        sessionID: 'root',
        id: 'scalar-call',
        input: {
          agent: 'fixer',
          prompt: 'scalar takes precedence',
          background: false,
        },
      };
      await calls.toolBeforeCb?.(scalar);
      expect((scalar.input as any).model).toBe('test/fixed#low');
      expect(switches).toEqual([]); // native root and explicit child model untouched
      expect(await Bun.file(configPath).text()).toBe(config);
      identities.set('other-root', {
        id: 'other-root',
        directory: projectDir,
        agent: 'orchestrator',
      });
      await calls.promptHookCb?.({
        sessionID: 'other-root',
        messageID: 'other-first',
        prompt: { text: 'start' },
      });
      expect((await rpc.read({ sessionID: 'other-root' })).presetName).toBe(
        'A',
      ); // detached named build never changes global
      identities.set('foreign', {
        id: 'foreign',
        directory: '/other-location',
        agent: 'orchestrator',
      });
      await expect(
        rpc.apply(
          { sessionID: 'foreign', presetName: 'B' },
          { signal: new AbortController().signal },
        ),
      ).rejects.toThrow('location mismatch');
      expect(calls.retryHookCb).toBeFunction();
      const retry = async (
        sessionID: string,
        providerID: string,
        id: string,
      ) => {
        const model = identities.get(sessionID).model;
        expect(model).toMatchObject({ providerID, id });
        const request = { sessionID, agent: 'explorer', model };
        await calls.contextHookCb?.({
          ...request,
          messages: [],
          system: [],
          tools: {},
        });
        await calls.retryHookCb?.({
          ...request,
          error: { message: 'quota exceeded' },
          decision: { retry: true },
        });
      };
      const launch = async (
        callID: string,
        parentID: string,
        input: Record<string, unknown>,
      ) => {
        const call = {
          tool: 'subagent',
          sessionID: parentID,
          id: callID,
          input: {
            agent: 'explorer',
            prompt: callID,
            background: false,
            ...input,
          },
        };
        await calls.toolBeforeCb?.(call);
        const result = await native.execute(call.input, {
          sessionID: parentID,
          id: callID,
          signal: new AbortController().signal,
          progress: async () => {},
        });
        return result.metadata.sessionID as string;
      };
      // Automatic before injection is not a user override: preset fallback
      // still runs, but a cross-vendor retry must not reuse preset options.
      await retry('ses_child-2', 'test', 'b');
      expect(switches.at(-1)).toMatchObject({
        sessionID: 'ses_child-2',
        model: { providerID: 'backup', id: 'b' },
      });
      const crossProviderContext = {
        sessionID: 'ses_child-2',
        agent: 'explorer',
        model: { providerID: 'backup', id: 'b' },
        options: {
          reasoning: 'stale',
          shared: 'stale',
          ancestor: true,
          root: true,
          order: 'child',
          native: true,
        },
        system: [],
        messages: [],
        tools: {},
      };
      await calls.contextHookCb?.(crossProviderContext);
      expect(crossProviderContext.options).toEqual({
        temperature: 0.35,
        native: true,
      });
      // Resume a bound child with a model but no agent. The public tool
      // bridge must preserve the override through admission and retry.
      const agentlessChild = await launch('agentless-child', 'root', {});
      expect(
        stored.get(`session-preset/v1/${agentlessChild}`).explicitModel,
      ).toBe(false);
      const ordinaryBinding = stored.get(`session-preset/v1/${agentlessChild}`);
      nativeFailure = 'switch';
      await expect(
        launch('agentless-rejected', 'root', {
          agent: undefined,
          sessionID: agentlessChild,
          model: 'manual/agentless#low',
        }),
      ).rejects.toThrow('native switch failed');
      nativeFailure = undefined;
      expect(stored.get(`session-preset/v1/${agentlessChild}`)).toEqual(
        ordinaryBinding,
      );
      await launch('agentless-resume', 'root', {
        agent: undefined,
        sessionID: agentlessChild,
        model: 'manual/agentless#low',
      });
      expect(
        stored.get(`session-preset/v1/${agentlessChild}`).explicitModel,
      ).toBe(true);
      expect(nativeInputs.at(-1)?.model).toBe('manual/agentless#low');
      const beforeAgentlessRetry = switches.length;
      await retry(agentlessChild, 'manual', 'agentless');
      expect(switches).toHaveLength(beforeAgentlessRetry);

      const explicitChild = await launch('explicit-call', 'root', {
        model: 'manual/chosen#low',
      });
      const explicitRecord = stored.get(`session-preset/v1/${explicitChild}`);
      expect(explicitRecord.explicitModel).toBe(true);
      expect(explicitRecord.bundle.presetName).toBe('B');
      expect(nativeInputs.at(-1)?.model).toBe('manual/chosen#low');
      await launch('matching-model', 'root', { model: 'test/b#high' });
      await flushLoggerForTesting();
      const overrides = readPluginLog()
        .split('\n')
        .filter((line) => line.includes('subagent model override'));
      expect(overrides).toHaveLength(2);
      expect(overrides[0]).toContain('agentless-resume');
      expect(overrides[1]).toContain('explicit-call');
      expect(overrides[1]).toContain('test/b#low');
      expect(overrides[1]).toContain('manual/chosen#low');
      const beforeExplicitRetry = switches.length;
      await retry(explicitChild, 'manual', 'chosen');
      expect(switches).toHaveLength(beforeExplicitRetry);
      const explicitContext = {
        ...crossProviderContext,
        sessionID: explicitChild,
        model: { providerID: 'manual', id: 'chosen' },
        options: { reasoning: 'stale', shared: 'stale', native: true },
      };
      await calls.contextHookCb?.(explicitContext);
      expect(explicitContext.options).toEqual({
        temperature: 0.35,
        native: true,
      });
      // The override protects only this child's execution, not descendants.
      const grandchild = await launch(
        'explicit-grandchild-call',
        explicitChild,
        {},
      );
      expect(
        stored.get(`session-preset/v1/${grandchild}`).bundle.presetName,
      ).toBe('B');
      expect(stored.get(`session-preset/v1/${grandchild}`).explicitModel).toBe(
        false,
      );
      await retry(grandchild, 'test', 'b');
      expect(switches.at(-1)).toMatchObject({
        sessionID: grandchild,
        model: { providerID: 'backup', id: 'b' },
      });
      // Same-ID continuation installs B before the real prompt/context hooks,
      // while KV still contains A. The parent's before-hook intention wins
      // even if another Apply lands before execute starts.
      const modelDomain = {
        list: async () => ({
          data: [
            { providerID: 'test', id: 'a', variants: [{ id: 'high' }] },
            { providerID: 'test', id: 'b', variants: [{ id: 'low' }] },
            { providerID: 'override', id: 'static' },
            {
              providerID: 'override',
              id: 'model',
              variants: [{ id: 'override-v' }],
            },
            {
              providerID: 'manifest',
              id: 'model',
              variants: [{ id: 'manifest-v' }],
            },
            {
              providerID: 'native',
              id: 'root-model',
              variants: [{ id: 'high' }],
            },
            { providerID: 'next-native', id: 'inherited' },
            {
              providerID: 'host',
              id: 'oracle-model',
              variants: [{ id: 'host-variant' }],
            },
            {
              providerID: 'host',
              id: 'lead-model',
              variants: [{ id: 'medium' }],
            },
          ],
        }),
      };
      (ctx as any).model = modelDomain;
      const modelList = spyOn(modelDomain, 'list');
      // Native running is already a successful submission. A later KV error
      // must report failure without discarding the running child's B inference.
      const beforeFailedCommit = structuredClone(
        stored.get('session-preset/v1/ses_child-1'),
      );
      failContinuationWrite = true;
      await expect(
        launch('native-submit-kv-reject', 'root', {
          sessionID: 'ses_child-1',
          background: true,
        }),
      ).rejects.toThrow('snapshot write failed');
      expect(nativeInputs.at(-1)).toMatchObject({
        sessionID: 'ses_child-1',
        background: true,
        model: 'test/b#low',
      });
      expect(stored.get('session-preset/v1/ses_child-1')).toEqual(
        beforeFailedCommit,
      );
      for (const readmission of [false, true]) {
        if (readmission)
          await calls.promptHookCb?.({
            sessionID: 'ses_child-1',
            messageID: 'after-native-submit-kv-error',
            prompt: { text: 'continue submitted work' },
          });
        const request = {
          ...crossProviderContext,
          sessionID: 'ses_child-1',
          model: identities.get('ses_child-1').model,
          options: { reasoning: 'A', onlyA: true, native: true },
        };
        await calls.contextHookCb?.(request);
        expect(request.options).toEqual({
          ...selectedProfiles.explorer.providerOptions,
          temperature: selectedProfiles.explorer.temperature,
          native: true,
        });
      }
      const beforeRetainedRetry = switches.length;
      await retry('ses_child-1', 'test', 'b');
      expect(switches).toHaveLength(beforeRetainedRetry + 1);
      expect(switches.at(-1)).toMatchObject({
        sessionID: 'ses_child-1',
        model: { providerID: 'backup', id: 'b' },
      });
      expect(stored.get('session-preset/v1/ses_child-1')).toEqual(
        beforeFailedCommit,
      );
      failContinuationWrite = false;
      // KV still says A, but the running capture says B. Returning the parent
      // to A must reconcile that retained capture and this call's explicit
      // selection, not treat matching KV as an unchanged execution.
      await rpc.apply(
        { sessionID: 'root', presetName: 'A' },
        { signal: new AbortController().signal },
      );
      afterNativePrompt = async (sessionID) => {
        const request = {
          ...crossProviderContext,
          sessionID,
          model: identities.get(sessionID).model,
          options: {
            ...selectedProfiles.explorer.providerOptions,
            native: true,
          },
        };
        await calls.contextHookCb?.(request);
        expect(request.options).toEqual({
          ...beforeFailedCommit.bundle.profiles.explorer.providerOptions,
          temperature: beforeFailedCommit.bundle.profiles.explorer.temperature,
          native: true,
        });
        const beforeExplicitRetry = switches.length;
        await retry(sessionID, 'test', 'manual-X');
        expect(switches).toHaveLength(beforeExplicitRetry);
        expect(stored.get(`session-preset/v1/${sessionID}`)).toEqual(
          beforeFailedCommit,
        );
      };
      await launch('retained-b-explicit-a', 'root', {
        sessionID: 'ses_child-1',
        model: 'test/manual-X',
        background: true,
      });
      afterNativePrompt = undefined;
      expect(nativeInputs.at(-1)?.model).toBe('test/manual-X');
      expect(identities.get('ses_child-1').model).toEqual({
        providerID: 'test',
        id: 'manual-X',
      });
      expect(stored.get('session-preset/v1/ses_child-1')).toMatchObject({
        bundle: beforeFailedCommit.bundle,
        explicitModel: true,
        preserveModel: true,
      });
      expect(
        stored.get('session-preset/v1/ses_child-1').inheritedProviderID,
      ).toBeUndefined(); // A fixed model profile owns its own provider origin.
      // Retain B again so the existing B→B continuation below also proves
      // that a matching effective team still commits its stale KV snapshot.
      await rpc.apply(
        { sessionID: 'root', presetName: 'B' },
        { signal: new AbortController().signal },
      );
      failContinuationWrite = true;
      await expect(
        launch('retained-b-again', 'root', {
          sessionID: 'ses_child-1',
          background: true,
        }),
      ).rejects.toThrow('snapshot write failed');
      failContinuationWrite = false;
      const continuation = {
        tool: 'subagent',
        sessionID: 'root',
        id: 'adopt-b',
        input: {
          agent: 'explorer',
          sessionID: 'ses_child-1',
          prompt: 'continue history',
          background: true,
        },
      };
      modelList.mockClear();
      await calls.toolBeforeCb?.(continuation);
      expect((continuation.input as any).model).toBeUndefined();
      expect(modelList).not.toHaveBeenCalled();
      await rpc.apply(
        { sessionID: 'root', presetName: 'A' },
        { signal: new AbortController().signal },
      );
      const history = await ctx.session.context?.({ sessionID: 'ses_child-1' });
      afterNativePrompt = async (sessionID) => {
        expect(sessionID).toBe('ses_child-1');
        expect(
          stored.get(`session-preset/v1/${sessionID}`).bundle.presetName,
        ).toBe('A');
        const request = {
          ...crossProviderContext,
          sessionID,
          model: identities.get(sessionID).model,
          options: { reasoning: 'A', onlyA: true, native: true },
        };
        await calls.contextHookCb?.(request);
        expect(request.options).toEqual({
          ...selectedProfiles.explorer.providerOptions,
          temperature: selectedProfiles.explorer.temperature,
          native: true,
        });
        await retry(sessionID, 'test', 'b');
        expect(switches.at(-1)).toMatchObject({
          sessionID,
          model: { providerID: 'backup', id: 'b' },
        });
      };
      const continued = await native.execute(continuation.input, {
        sessionID: 'root',
        id: continuation.id,
        signal: new AbortController().signal,
        progress: async () => {
          expect(modelList).toHaveBeenCalledTimes(1);
          expect(identities.get('ses_child-1').model).toEqual({
            providerID: 'test',
            id: 'b',
            variant: 'low',
          });
          expect(
            stored.get('session-preset/v1/ses_child-1').bundle.presetName,
          ).toBe('A');
        },
      });
      afterNativePrompt = undefined;
      expect(continued.metadata).toEqual({
        sessionID: 'ses_child-1',
        status: 'running',
      });
      expect(nativeInputs.at(-1)?.model).toBe('test/b#low');
      expect(
        stored.get('session-preset/v1/ses_child-1').bundle.presetName,
      ).toBe('B');
      expect(order.slice(-2)).toEqual([
        'prompt:ses_child-1',
        'persist:ses_child-1',
      ]);
      expect(await ctx.session.context?.({ sessionID: 'ses_child-1' })).toEqual(
        history,
      );

      // Native denial/switch failure and a failure after admission all reject
      // honestly, without committing the parent's A snapshot.
      for (const failure of [
        'authorization',
        'switch',
        'after-prompt',
      ] as const) {
        nativeFailure = failure;
        const previous = structuredClone(
          stored.get('session-preset/v1/ses_child-1'),
        );
        await expect(
          launch(`failed-${failure}`, 'root', {
            sessionID: 'ses_child-1',
          }),
        ).rejects.toThrow(
          failure === 'authorization'
            ? 'native denied'
            : failure === 'switch'
              ? 'native switch failed'
              : 'native failed',
        );
        expect(stored.get('session-preset/v1/ses_child-1')).toEqual(previous);
      }
      nativeFailure = undefined;
      failContinuationWrite = true;
      await expect(
        launch('failed-commit', 'root', {
          sessionID: 'ses_child-1',
        }),
      ).rejects.toThrow('snapshot write failed');
      expect(
        stored.get('session-preset/v1/ses_child-1').bundle.presetName,
      ).toBe('B');
      failContinuationWrite = false;

      // Explicit native selection outranks the newly adopted A model. Provider
      // options stay scoped to their original vendor, not the manual model.
      afterNativePrompt = async (sessionID) => {
        const request = {
          ...crossProviderContext,
          sessionID,
          model: identities.get(sessionID).model,
          options: { reasoning: 'B', native: true },
        };
        await calls.contextHookCb?.(request);
        expect(request.options).toEqual({ temperature: 0.35, native: true });
        expect(
          stored.get(`session-preset/v1/${sessionID}`).bundle.presetName,
        ).toBe('B');
      };
      await launch('explicit-resume-call', 'root', {
        sessionID: 'ses_child-1',
        model: 'manual/resumed#low',
      });
      afterNativePrompt = undefined;
      expect(nativeInputs.at(-1)?.model).toBe('manual/resumed#low');
      expect(stored.get('session-preset/v1/ses_child-1').explicitModel).toBe(
        true,
      );
      expect(
        stored.get('session-preset/v1/ses_child-1').bundle.presetName,
      ).toBe('A');
      const beforeResumeRetry = switches.length;
      await retry('ses_child-1', 'manual', 'resumed');
      expect(switches).toHaveLength(beforeResumeRetry);
      modelList.mockClear();
      await launch('fallback-resume-call', 'root', {
        sessionID: 'ses_child-1',
      });
      expect(modelList).not.toHaveBeenCalled();
      expect(stored.get('session-preset/v1/ses_child-1').explicitModel).toBe(
        true,
      );
      expect(stored.get('session-preset/v1/ses_child-1').preserveModel).toBe(
        true,
      );
      const resumedModel = identities.get('ses_child-1')?.model as {
        providerID: string;
        id: string;
      };
      expect(resumedModel).toMatchObject({
        providerID: 'manual',
        id: 'resumed',
      });
      await retry('ses_child-1', resumedModel.providerID, resumedModel.id);
      expect(switches).toHaveLength(beforeResumeRetry);
      expect(nativeInputs.at(-1)?.model).toBeUndefined();

      // A foreground continuation can delegate before its adopted snapshot is
      // committed. Nested calls use runtime B until a child Apply chooses C.
      await rpc.apply(
        { sessionID: 'root', presetName: 'B' },
        { signal: new AbortController().signal },
      );
      afterNativePrompt = async (sessionID) => {
        if (sessionID !== 'ses_child-1') return; // Nested native calls re-enter.
        expect(nativeInputs.at(-1)).toMatchObject({
          sessionID,
          model: 'test/b#low',
          background: false,
        });
        expect(
          stored.get(`session-preset/v1/${sessionID}`).bundle.presetName,
        ).toBe('A');
        await calls.contextHookCb?.({
          ...crossProviderContext,
          sessionID,
          model: identities.get(sessionID).model,
          options: {},
          messages: [
            {
              id: `message-${nativeCalls}`,
              role: 'user',
              content: [],
              metadata: deliveredMetadata,
            },
          ],
        });
        const nestedB = await launch(
          'nested-before-outer-commit',
          sessionID,
          {},
        );
        expect(nativeInputs.at(-1)?.model).toBe('test/b#low');
        expect(
          stored.get(`session-preset/v1/${nestedB}`).bundle.presetName,
        ).toBe('B');
        const nestedRequest = {
          ...crossProviderContext,
          sessionID: nestedB,
          model: identities.get(nestedB).model,
          options: { reasoning: 'A', onlyA: true, native: true },
        };
        await calls.contextHookCb?.(nestedRequest);
        expect(nestedRequest.options).toEqual({
          ...selectedProfiles.explorer.providerOptions,
          temperature: selectedProfiles.explorer.temperature,
          native: true,
        });
        await retry(nestedB, 'test', 'b');
        expect(switches.at(-1)).toMatchObject({
          sessionID: nestedB,
          model: { providerID: 'backup', id: 'b' },
        });
        await rpc.apply(
          { sessionID, presetName: 'C' },
          { signal: new AbortController().signal },
        );
        const nestedC = await launch('nested-after-child-apply', sessionID, {
          agent: 'market-session',
        });
        expect(nativeInputs.at(-1)?.model).toBe('override/static');
        expect(
          stored.get(`session-preset/v1/${nestedC}`).bundle.presetName,
        ).toBe('C');
        const appliedRequest = {
          ...nestedRequest,
          sessionID: nestedC,
          agent: 'market-session',
          model: identities.get(nestedC).model,
          options: {},
        };
        await calls.contextHookCb?.(appliedRequest);
        expect(appliedRequest.options).toEqual({
          temperature: 0.25,
          nativeReasoning: true,
        });
        // Child Apply persists the prior execution A, not the in-flight B.
        // Runtime B must survive it, then commit while preserving bundle C.
        expect(stored.get(`session-preset/v1/${sessionID}`)).toMatchObject({
          bundle: { presetName: 'C' },
          execution: { presetName: 'A' },
        });
        expect(identities.get(sessionID).model).toEqual({
          providerID: 'test',
          id: 'b',
          variant: 'low',
        });
        const outerRequest = {
          ...nestedRequest,
          sessionID,
          model: identities.get(sessionID).model,
          options: { reasoning: 'A', onlyA: true, native: true },
        };
        await calls.contextHookCb?.(outerRequest);
        expect(outerRequest.options).toEqual(nestedRequest.options);
      };
      await launch('adopt-after-child-apply', 'root', {
        sessionID: 'ses_child-1',
      });
      afterNativePrompt = undefined;
      const appliedChild = stored.get('session-preset/v1/ses_child-1');
      expect(appliedChild.bundle.presetName).toBe('C');
      expect(appliedChild.execution.presetName).toBe('B');
      expect(appliedChild.explicitModel).toBe(false);
      identities.get('ses_child-1').model = { providerID: 'backup', id: 'b' };
      const switchesBeforeUnchanged = switches.length;
      await launch('unchanged-fallback', 'root', { sessionID: 'ses_child-1' });
      expect(nativeInputs.at(-1)?.model).toBeUndefined();
      expect(identities.get('ses_child-1').model).toEqual({
        providerID: 'backup',
        id: 'b',
      });
      expect(switches).toHaveLength(switchesBeforeUnchanged);
      // Model-less inherited profiles must use the newly captured parent provider
      // during the uncommitted window, not the old KV provider origin.
      const inheritedUpdate = await launch('inherited-update-child', 'root', {
        agent: 'market-session',
      });
      resumableChildren.add(inheritedUpdate);
      await rpc.apply(
        { sessionID: 'root', presetName: 'A' },
        { signal: new AbortController().signal },
      );
      const parentModel = identities.get('root').model;
      identities.get('root').model = {
        providerID: 'next-native',
        id: 'inherited',
      };
      afterNativePrompt = async (sessionID) => {
        expect(
          stored.get(`session-preset/v1/${sessionID}`).inheritedProviderID,
        ).toBe('native');
        const request = {
          sessionID,
          agent: 'market-session',
          model: identities.get(sessionID).model,
          options: {},
          system: [],
          messages: [],
          tools: {},
        };
        await calls.contextHookCb?.(request);
        expect(request.options).toEqual({
          temperature: 0.25,
          nativeReasoning: true,
        });
      };
      await launch('inherited-update-resume', 'root', {
        agent: 'market-session',
        sessionID: inheritedUpdate,
      });
      afterNativePrompt = undefined;
      expect(nativeInputs.at(-1)?.model).toBe('next-native/inherited');
      expect(
        stored.get(`session-preset/v1/${inheritedUpdate}`).inheritedProviderID,
      ).toBe('next-native');
      identities.get('root').model = parentModel;
      await rpc.apply(
        { sessionID: 'root', presetName: 'B' },
        { signal: new AbortController().signal },
      );
      // Explicit cross-provider continuation preserves native selection, not
      // ownership of the inherited provider's options. Temperature is generic.
      afterNativePrompt = async (sessionID) => {
        const request = {
          sessionID,
          agent: 'market-session',
          model: identities.get(sessionID).model,
          options: { nativeReasoning: true, native: true },
          system: [],
          messages: [],
          tools: {},
        };
        await calls.contextHookCb?.(request);
        expect(request.options).toEqual({ temperature: 0.25, native: true });
        expect(
          stored.get(`session-preset/v1/${sessionID}`).inheritedProviderID,
        ).toBe('next-native');
      };
      await launch('inherited-explicit-cross-provider', 'root', {
        agent: 'market-session',
        sessionID: inheritedUpdate,
        model: 'manual/inherited-override',
      });
      afterNativePrompt = undefined;
      expect(nativeInputs.at(-1)?.model).toBe('manual/inherited-override');
      expect(identities.get(inheritedUpdate).model).toEqual({
        providerID: 'manual',
        id: 'inherited-override',
      });
      expect(stored.get(`session-preset/v1/${inheritedUpdate}`)).toMatchObject({
        inheritedProviderID: 'native',
        explicitModel: true,
        bundle: { presetName: 'B' },
      });
      const cancelled = {
        tool: 'subagent',
        sessionID: 'root',
        id: 'cancelled-call',
        input: {
          agent: 'explorer',
          prompt: 'cancel before execute',
          background: false,
        },
      };
      await calls.toolBeforeCb?.(cancelled);
      const abort = new AbortController();
      abort.abort();
      const callsBeforeCancel = nativeCalls;
      await expect(
        native.execute(cancelled.input, {
          sessionID: 'root',
          id: 'cancelled-call',
          signal: abort.signal,
          progress: async () => {},
        }),
      ).rejects.toThrow();
      await expect(
        native.execute(cancelled.input, {
          sessionID: 'root',
          id: 'cancelled-call',
          signal: new AbortController().signal,
          progress: async () => {},
        }),
      ).rejects.toThrow('admission capture missing');
      expect(nativeCalls).toBe(callsBeforeCancel);
      // Historical/host-command children stay honestly unmanaged. Their
      // native workflow and descendants work, but acquire no guessed team.
      identities.set('host-created', {
        id: 'host-created',
        parentID: 'root',
        directory: projectDir,
        agent: 'explorer',
        model: { providerID: 'native', id: 'historical' },
      });
      await calls.promptHookCb?.({
        sessionID: 'host-created',
        messageID: 'host-created-first',
        prompt: { text: 'legacy work' },
      });
      const compatChild = await launch('compat-child-call', 'host-created', {});
      for (const sessionID of ['host-created', compatChild]) {
        expect(stored.has(`session-preset/v1/${sessionID}`)).toBe(false);
        expect((await rpc.read({ sessionID })).status).toBe('unbound');
      }
      await expect(
        rpc.apply(
          { sessionID: 'host-created', presetName: 'B' },
          { signal: new AbortController().signal },
        ),
      ).rejects.toThrow('unbound child');
      await expect(
        rpc.apply(
          { sessionID: 'root', presetName: 'bad' },
          { signal: new AbortController().signal },
        ),
      ).rejects.toThrow('missing');
      await expect(
        rpc.apply(
          { sessionID: 'root', presetName: 'cycleA' },
          { signal: new AbortController().signal },
        ),
      ).rejects.toThrow('cycle');
      expect((await rpc.read({ sessionID: 'root' })).presetName).toBe('B');
      identities.set('market-root', {
        id: 'market-root',
        directory: projectDir,
        agent: 'orchestrator',
        model: { providerID: 'native', id: 'root-model' },
      });
      await calls.promptHookCb?.({
        sessionID: 'market-root',
        messageID: 'market-first',
        prompt: { text: 'start' },
      });
      const overriddenMarket = await launch('market-A', 'market-root', {
        agent: 'market-static',
      });
      expect(
        stored.get(`session-preset/v1/${overriddenMarket}`).bundle.profiles[
          'market-static'
        ],
      ).toMatchObject({
        model: { providerID: 'override', id: 'model', variant: 'override-v' },
        temperature: 0.75,
        providerOptions: { stalePreset: true },
      });
      await rpc.apply(
        { sessionID: 'market-root', presetName: 'B' },
        { signal: new AbortController().signal },
      );
      const restoredMarket = await launch('market-B', 'market-root', {
        agent: 'market-static',
      });
      const manifestProfile = stored.get(`session-preset/v1/${restoredMarket}`)
        .bundle.profiles['market-static'];
      expect(manifestProfile).toMatchObject({
        model: { providerID: 'manifest', id: 'model', variant: 'manifest-v' },
        temperature: 0.25,
      });
      expect(manifestProfile.providerOptions).toBeUndefined();
      expect(
        stored.get(`session-preset/v1/${restoredMarket}`).bundle.chains[
          'market-static'
        ],
      ).toEqual([
        { id: 'manifest/model', variant: 'manifest-v' },
        { id: 'manifest-backup/model' },
      ]);
      const inheritedMarket = await launch('market-session', 'market-root', {
        agent: 'market-session',
      });
      const inheritedRecord = stored.get(
        `session-preset/v1/${inheritedMarket}`,
      );
      expect(nativeInputs.at(-1)?.model).toBe('native/root-model');
      expect(inheritedRecord.bundle.inheritance['market-session']).toBe(
        'session',
      );
      expect(inheritedRecord.inheritedProviderID).toBe('native');
      for (const providerID of ['native', 'other']) {
        const event = {
          sessionID: inheritedMarket,
          agent: 'market-session',
          model: { providerID, id: 'chosen' },
          options: { nativeReasoning: 'stale', nativeSafe: true },
          system: [],
          messages: [],
          tools: {},
        };
        await calls.contextHookCb?.(event);
        expect(event.options).toEqual({
          temperature: 0.25,
          nativeSafe: true,
          ...(providerID === 'native' ? { nativeReasoning: true } : {}),
        });
      }
      identities.get('market-root').model.variant = 'high';
      await launch('market-inherited-named-variant', 'market-root', {
        agent: 'market-session',
      });
      expect(nativeInputs.at(-1)?.model).toBe('native/root-model#high');
      delete identities.get('market-root').model.variant;
      // Explicit input is not an observed API sentinel, even when its named
      // variant is literally "default". Let native availability validate it.
      await launch('market-explicit-default-variant', 'market-root', {
        agent: 'market-session',
        model: 'manual/with-default#default',
      });
      expect(nativeInputs.at(-1)?.model).toBe('manual/with-default#default');
      for (const [agent, model, variant] of [
        ['market-builtin', 'oracle-model', 'host-variant'],
        ['market-orchestrator', 'lead-model', 'medium'],
      ]) {
        const sourceChild = await launch(`source-${agent}`, 'market-root', {
          agent,
        });
        expect(
          stored.get(`session-preset/v1/${sourceChild}`).bundle.profiles[agent]
            .model,
        ).toEqual({ providerID: 'host', id: model, variant });
        expect(nativeInputs.at(-1)?.model).toBe(`host/${model}#${variant}`);
      }
      await rpc.apply(
        { sessionID: 'market-root', presetName: 'C' },
        { signal: new AbortController().signal },
      );
      const staticOverride = await launch(
        'market-cancel-inheritance',
        'market-root',
        { agent: 'market-session' },
      );
      expect(
        stored.get(`session-preset/v1/${staticOverride}`).bundle.inheritance[
          'market-session'
        ],
      ).toBeUndefined();
      expect(
        stored.get(`session-preset/v1/${staticOverride}`).inheritedProviderID,
      ).toBeUndefined();
      const child = await launch('before-restart', 'other-root', {});
      resumableChildren.add(child);
      expect(nativeInputs.at(-1)?.model).toBe('test/a#high');
      // A malformed project layer must still fail even if a lower layer has
      // the requested valid selection (unlike an unrelated extends failure).
      const { A, B } = validConfig.presets;
      await Bun.write(
        path.join(configDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({
          ...validConfig,
          preset: 'afterRestart',
          presets: {
            ...validConfig.presets,
            afterRestart: { ...A, explorer: B.agents.explorer },
          },
        }),
      );
      await Bun.write(
        configPath,
        JSON.stringify({ agents: { explorer: { temperature: 'invalid' } } }),
      );
      await expect(
        rpc.apply(
          { sessionID: 'market-root', presetName: 'B' },
          { signal: new AbortController().signal },
        ),
      ).rejects.toThrow('config load failed');
      await cleanup();
      await Bun.write(configPath, '{}');
      native.execute = nativeExecute;
      cleanup = await createV2Setup()(ctx);
      await calls.activatePlugins();
      // The new default uses B's explorer but keeps A's marketplace override.
      identities.set('fresh-root', {
        ...identities.get('other-root'),
        id: 'fresh-root',
      });
      await launch('fresh-default', 'fresh-root', {});
      expect(nativeInputs.at(-1)?.model).toBe('test/b#low');
      // The same child ID keeps A's explorer until its parent applies the preset.
      await launch('resume-default', 'other-root', { sessionID: child });
      expect(nativeInputs.at(-1)?.model).toBeUndefined();
      expect(identities.get(child).model).toEqual({
        providerID: 'test',
        id: 'a',
        variant: 'high',
      });
      await rpc.apply(
        { sessionID: 'other-root', presetName: 'afterRestart' },
        { signal: new AbortController().signal },
      );
      await launch('resume-applied', 'other-root', { sessionID: child });
      expect(nativeInputs.at(-1)?.model).toBe('test/b#low');
      // The saved B child still uses the manifest, not A's override.
      await calls.promptHookCb?.({
        sessionID: restoredMarket,
        messageID: 'restored-market',
        prompt: { text: 'resume' },
      });
      expect(
        stored.get(`session-preset/v1/${restoredMarket}`).bundle.profiles[
          'market-static'
        ],
      ).toEqual(manifestProfile);
      expect((await rpc.read({ sessionID: restoredMarket })).presetName).toBe(
        'B',
      );
    } finally {
      await cleanup();
    }
  }, 20_000);

  const prepareExplicitFallbackHarness = async (
    explicit: boolean | string = true,
    explorerModels: Array<string | { id: string; variant: string }> = [
      { id: 'p/model', variant: 'high' },
      { id: 'p/model', variant: 'low' },
      'q/backup',
    ],
    maxRetries = 1,
  ) => {
    const configPath = path.join(
      projectDir,
      '.opencode',
      'oh-my-opencode-slim.json',
    );
    const writeConfig = (enabled: boolean) =>
      Bun.write(
        configPath,
        JSON.stringify({
          companion: { enabled: false },
          fallback: { enabled, maxRetries },
          agents: {
            orchestrator: { model: ['p/root-model', 'q/root-backup'] },
            explorer: { model: explorerModels },
          },
        }),
      );
    await writeConfig(true);
    const { ctx, calls, nativeSubagent } = makeMockV2Context(projectDir);
    const events = createEventQueue();
    ctx.event.subscribe = () => events.iterable;
    const history = new Map<string, Record<string, unknown>[]>();
    ctx.session.context = async ({ sessionID }) => history.get(sessionID) ?? [];
    const balanceKey = (sessionID: string) =>
      `content-filter-continue/v1/${sessionID}`;
    const identities = new Map<string, any>([
      [
        'root',
        {
          id: 'root',
          directory: projectDir,
          agent: 'orchestrator',
          model: { providerID: 'p', id: 'root-model' },
        },
      ],
    ]);
    ctx.session.get = async ({ sessionID }) => {
      const info = identities.get(sessionID);
      if (!info) return info;
      return {
        ...info,
        location: { directory: info.directory },
        ...(info.model
          ? {
              model: {
                ...info.model,
                variant: info.model.variant ?? 'default',
              },
            }
          : {}),
      };
    };
    const switches: Array<{ sessionID: string; model: any }> = [];
    ctx.session.switchModel = async (input) => {
      switches.push(input);
      const identity = identities.get(input.sessionID);
      if (identity) identity.model = input.model;
    };
    let nativeCalls = 0;
    nativeSubagent.execute = async (input: any, context: any) => {
      nativeCalls++;
      const id = input.sessionID ?? `ses_child-${nativeCalls}`;
      const [selection, variant] = String(input.model ?? '').split('#');
      const [providerID, ...modelID] = selection.split('/');
      identities.set(id, {
        id,
        directory: projectDir,
        parentID: context.sessionID,
        agent: 'explorer',
        model: {
          providerID,
          id: modelID.join('/'),
          ...(variant ? { variant } : {}),
        },
      });
      await context.progress({ sessionID: id, status: 'running' });
      await calls.promptHookCb?.({
        sessionID: id,
        messageID: `message-${nativeCalls}`,
        prompt: { text: 'work' },
      });
      return { content: 'native-result', metadata: { sessionID: id } };
    };
    const nativeExecute = nativeSubagent.execute;
    let cleanup = await createV2Setup()(ctx);
    const dispose = async () => {
      await cleanup();
    };
    const admit = async (
      sessionID: string,
      messageID = `resume-${sessionID}`,
    ) => {
      const promptHook = calls.promptHookCb;
      if (!promptHook) throw new Error('prompt hook not registered');
      const event: V2SessionPromptEvent = {
        sessionID,
        messageID,
        prompt: { text: 'resume' },
      };
      await promptHook(event);
      return event;
    };
    try {
      await calls.activatePlugins();
      await admit('root');
      const launch = async (model?: string, sessionID?: string) => {
        const call = {
          tool: 'subagent',
          sessionID: 'root',
          id: sessionID ? 'explicit-resume' : 'explicit-launch',
          input: {
            agent: 'explorer',
            prompt: 'work',
            background: false,
            ...(model ? { model } : {}),
            ...(sessionID ? { sessionID } : {}),
          },
        };
        if (!calls.toolBeforeCb)
          throw new Error('tool before hook not registered');
        await calls.toolBeforeCb(call);
        const result = (await nativeSubagent.execute(call.input, {
          sessionID: 'root',
          id: call.id,
          signal: new AbortController().signal,
          progress: async () => {},
        })) as any;
        return result.metadata.sessionID as string;
      };
      const childID = await launch(
        explicit === true ? 'p/model#high' : explicit || undefined,
      );
      const readRecord = async () => {
        const record = (await ctx.storage?.get(
          `session-preset/v1/${childID}`,
        )) as SessionPresetRecord | undefined;
        if (!record) throw new Error('session preset record missing');
        return record;
      };
      const primary = async (
        sessionID: string,
        model = identities.get(sessionID).model,
        admission?: Awaited<ReturnType<typeof admit>>,
      ) => {
        const { agent } = identities.get(sessionID);
        const request = {
          sessionID,
          agent,
          model,
          tools: {},
          system: [{ type: 'text', text: 'stable system' }],
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: 'stable user' }],
              ...(admission && {
                id: admission.messageID,
                metadata: admission.metadata,
              }),
            },
          ],
        };
        await calls.contextHookCb?.(request);
        return request;
      };
      const retry = async ({
        sessionID = childID,
        error,
        decision = { retry: false },
        attempt = 1,
        model = identities.get(sessionID).model,
      }: {
        sessionID?: string;
        error: unknown;
        decision?: { retry: boolean };
        attempt?: number;
        model?: { providerID: string; id: string; variant?: string };
      }) => {
        if (!calls.retryHookCb) throw new Error('retry hook not registered');
        const { agent } = identities.get(sessionID);
        const event = { sessionID, agent, model, error, decision, attempt };
        await calls.retryHookCb(event);
        return event.decision;
      };
      return {
        identities,
        switches,
        childID,
        launch,
        admit,
        writeConfig,
        readRecord,
        events,
        history,
        ctx,
        modelRequest: async (request: Awaited<ReturnType<typeof primary>>) => {
          const event = { ...request, kind: 'primary' as const, headers: {} };
          await calls.modelRequestHookCb?.(event);
          return event.headers;
        },
        retry,
        primary,
        balance: (sessionID = childID) =>
          ctx.storage.get(balanceKey(sessionID)),
        exhaust: (sessionID = childID) =>
          ctx.storage.set(balanceKey(sessionID), {
            used: 2,
            messageID: 'previous-rejection',
            attempt: 2,
          }),
        confirm: async (
          sessionID: string,
          attempt: number,
          error: unknown,
          model = identities.get(sessionID).model,
          requestModel = model,
        ) => {
          const { agent } = identities.get(sessionID);
          const id = `assistant-${attempt}`;
          history.set(sessionID, [
            ...(history.get(sessionID) ?? []),
            { type: 'assistant', id, agent, model, retry: { attempt, error } },
          ]);
          return primary(sessionID, requestModel);
        },
        expectAdvance: async (model: unknown, start: number) => {
          expect(switches.at(-1)).toEqual({ sessionID: childID, model });
          expect(identities.get(childID).model).toEqual(model);
          expect((await readRecord()).explicitLaunch).toEqual({
            agent: 'explorer',
            start,
          });
        },
        recreate: async () => {
          calls.retryHookCb = undefined;
          await cleanup();
          nativeSubagent.execute = nativeExecute;
          cleanup = await createV2Setup()(ctx);
          await calls.activatePlugins();
        },
        dispose,
      };
    } catch (error) {
      await dispose();
      throw error;
    }
  };

  test('a cold ordinary child retry uses its enabled execution bundle instead of the disabled live default', async () => {
    const harness = await prepareExplicitFallbackHarness(false);
    try {
      expect((await harness.readRecord()).explicitModel).toBe(false);
      await Bun.write(
        path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
        JSON.stringify({
          companion: { enabled: false },
          fallback: { enabled: false },
          agents: { explorer: { model: ['other/a', 'other/b'] } },
        }),
      );
      await harness.recreate();
      await harness.exhaust();
      await harness.primary(harness.childID);
      await harness.retry({
        error: { type: 'provider.content-filter', message: 'content filter' },
        decision: { retry: false },
      });
      expect(harness.switches.at(-1)).toEqual({
        sessionID: harness.childID,
        model: { providerID: 'p', id: 'model', variant: 'low' },
      });
    } finally {
      await harness.dispose();
    }
  });

  test('explicit fallback advances on a free-tier limit and honors the budget for an incomplete stream', async () => {
    const harness = await prepareExplicitFallbackHarness(true, [
      { id: 'p/model', variant: 'high' },
      { id: 'p/model', variant: 'low' },
      'p/paid',
      'q/backup',
    ]);
    try {
      await harness.primary(harness.childID);
      for (const body of [
        '{"error":{"message":"401 Unauthorized"}}',
        'HTTP/1.1 401 Unauthorized',
        'upstream status code 403',
      ]) {
        await harness.retry({
          error: {
            type: 'provider.internal',
            status: 502,
            message: 'Bad Gateway',
            response: { body },
          },
          decision: { retry: false },
        });
        expect(harness.switches).toEqual([]);
      }
      await harness.retry({
        error: {
          type: 'provider.free-limit',
          message: 'The usage limit has been reached. Retry in 401.25s.',
        },
        decision: { retry: true },
      });
      await harness.expectAdvance({ providerID: 'p', id: 'paid' }, 2);
      await harness.primary(harness.childID);
      const incomplete = {
        type: 'provider.invalid-output',
        message: 'OpenAI Chat stream ended without finish_reason',
      };
      await harness.retry({ error: incomplete, decision: { retry: true } });
      expect(harness.switches).toHaveLength(1);
      await harness.retry({
        error: {
          ...incomplete,
          message: 'Mistral Chat stream ended without finish_reason',
        },
        decision: { retry: true },
      });
      await harness.expectAdvance({ providerID: 'q', id: 'backup' }, 3);
    } finally {
      await harness.dispose();
    }
  });

  test('live reload preserves the root’s retry budget and a resumed child skips its parent’s down provider', async () => {
    let refresh: (() => Promise<void>) | undefined;
    const watcher = spyOn(
      configWatch,
      'watchPluginConfigFiles',
    ).mockImplementation(({ onChanged }) => {
      refresh = async () => {
        await onChanged(new AbortController().signal);
      };
      return { dispose: async () => {} };
    });
    try {
      const harness = await prepareExplicitFallbackHarness();
      try {
        if (!refresh) throw new Error('profile refresh not registered');
        const rootError = {
          sessionID: 'root',
          error: { type: 'provider.transport', message: 'socket hang up' },
        };
        await harness.primary('root');
        await harness.retry({ ...rootError, decision: { retry: true } });
        expect(harness.switches).toEqual([]);
        await harness.writeConfig(false);
        await refresh();
        await harness.retry({ ...rootError, decision: { retry: false } });
        expect(harness.switches).toEqual([]);
        await Bun.write(
          path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
          '{',
        );
        await expect(refresh()).rejects.toThrow();
        await harness.retry({ ...rootError, decision: { retry: false } });
        expect(harness.switches).toEqual([]);
        await harness.writeConfig(true);
        await refresh();
        await harness.retry({ ...rootError, decision: { retry: true } });
        expect(harness.switches).toEqual([
          { sessionID: 'root', model: { providerID: 'q', id: 'root-backup' } },
        ]);

        const sessionID = 'historical-child';
        const model = { providerID: 'p', id: 'model', variant: 'high' };
        harness.identities.set(sessionID, {
          id: sessionID,
          directory: projectDir,
          parentID: 'root',
          agent: 'explorer',
          model,
        });
        await harness.admit(sessionID);
        await harness.exhaust(sessionID);
        await harness.primary(sessionID);
        await harness.retry({
          sessionID,
          error: { type: 'provider.content-filter', message: 'blocked' },
          decision: { retry: false },
        });
        expect(harness.switches.at(-1)).toEqual({
          sessionID,
          model: { providerID: 'q', id: 'backup' },
        });
      } finally {
        await harness.dispose();
      }
    } finally {
      watcher.mockRestore();
    }
  });

  test('explicit child continuations share two durable slots then advance same-model variants', async () => {
    const harness = await prepareExplicitFallbackHarness();
    try {
      const { childID, identities } = harness;
      const child = identities.get(childID);
      const original = child.model;
      const finish = {
        type: 'provider.content-filter',
        message: 'content filter',
      };
      const http = {
        type: 'provider.content-filter',
        status: 400,
        message: 'Request was filtered',
        response: { body: '{"error":{"code":"content_filter"}}' },
      };
      expect((await harness.readRecord()).explicitLaunch).toEqual({
        agent: 'explorer',
        start: 0,
      });
      const originalRequest = await harness.primary(childID);
      expect(await harness.retry({ error: finish, attempt: 1 })).toEqual({
        retry: true,
        delay: 0,
      });
      child.model = { ...original, variant: 'low' };
      expect((await harness.confirm(childID, 1, finish)).messages).toEqual(
        originalRequest.messages,
      );
      expect(await harness.balance()).toBeUndefined();
      child.model = original;
      await harness.primary(childID);
      await harness.admit(childID, 'queued-before-retry');
      expect(await harness.retry({ error: finish, attempt: 2 })).toEqual({
        retry: true,
        delay: 0,
      });
      // A concurrent compaction can ask for a retry without publishing
      // an assistant retry or rebuilding the primary request.
      expect(await harness.retry({ error: finish, attempt: 3 })).toEqual({
        retry: false,
      });
      expect(await harness.balance()).toBeUndefined();
      const first = await harness.confirm(childID, 2, finish);
      expect(first).toEqual({
        ...originalRequest,
        messages: [
          ...originalRequest.messages,
          {
            role: 'user',
            content: [{ type: 'text', text: 'CONTINUE' }],
          },
        ],
      });
      expect(await harness.balance()).toEqual({
        used: 1,
        messageID: 'assistant-2',
        attempt: 2,
      });
      expect(harness.switches).toEqual([]);
      harness.events.push({
        type: 'session.execution.succeeded',
        data: { sessionID: childID },
      });
      await harness.events.drained();
      await harness.admit(childID, 'new-external-input');
      child.model = { ...original, variant: 'low' };
      harness.history.set(childID, [
        { type: 'compaction', status: 'completed' },
      ]);
      await harness.recreate();
      await harness.primary(childID);
      expect(await harness.retry({ error: http, attempt: 3 })).toEqual({
        retry: true,
        delay: 0,
      });
      const second = await harness.confirm(childID, 3, http);
      expect(second.model).toEqual(child.model);
      expect(second.messages.at(-1)?.content).toEqual([
        { type: 'text', text: 'CONTINUE' },
      ]);
      expect(await harness.balance()).toEqual({
        used: 2,
        messageID: 'assistant-3',
        attempt: 3,
      });
      expect(harness.switches).toEqual([]);
      for (const [id, parentID] of [
        ['root', undefined],
        ['sibling', 'root'],
      ]) {
        if (parentID) identities.set(id, { ...child, id, parentID });
        await harness.admit(id);
        await harness.primary(id);
        expect(
          await harness.retry({ sessionID: id, error: finish, attempt: 2 }),
        ).toEqual({ retry: true, delay: 0 });
        await harness.confirm(id, 2, finish);
        expect(await harness.balance(id)).toEqual({
          used: 1,
          messageID: 'assistant-2',
          attempt: 2,
        });
      }
      child.model = original;
      await harness.primary(childID);
      harness.events.push({
        type: 'session.execution.succeeded',
        data: { sessionID: childID },
      });
      await harness.events.drained();
      // A background summary can fail after success without a compaction row.
      expect(await harness.retry({ error: http, attempt: 2 })).toEqual({
        retry: false,
      });
      expect(harness.switches).toEqual([]);
      expect((await harness.readRecord()).explicitLaunch).toMatchObject({
        start: 0,
      });
      await harness.primary(childID);
      expect(await harness.retry({ error: finish })).toMatchObject({
        retry: true,
      });
      expect(harness.switches).toHaveLength(1);
      await harness.expectAdvance(
        { providerID: 'p', id: 'model', variant: 'low' },
        1,
      );
      // Recreate the plugin with the same storage and native identities, and
      // fail again before any prompt admission reloads per-session state.
      await harness.recreate();
      await harness.primary(childID);
      harness.history.set(childID, [{ type: 'compaction', status: 'running' }]);
      const summary = await harness.retry({ error: http, attempt: 2 });
      expect(harness.switches).toHaveLength(1);
      expect(summary).toEqual({ retry: false });
      await harness.expectAdvance(
        { providerID: 'p', id: 'model', variant: 'low' },
        1,
      );
      harness.history.set(childID, [{ type: 'compaction', status: 'failed' }]);
      expect(await harness.retry({ error: finish })).toMatchObject({
        retry: true,
      });
      expect(harness.switches).toHaveLength(2);
      await harness.expectAdvance({ providerID: 'q', id: 'backup' }, 2);
    } finally {
      await harness.dispose();
    }
  }, 20_000);

  test.each(['outside the chain', 'resumed with an override'])(
    'an explicit child %s continues twice without switching',
    async (scenario) => {
      const resumed = scenario === 'resumed with an override';
      const harness = await prepareExplicitFallbackHarness(
        resumed || 'manual/model#high',
      );
      try {
        const { childID } = harness;
        if (resumed)
          expect(await harness.launch('p/model#low', childID)).toBe(childID);
        expect(await harness.readRecord()).toMatchObject({
          explicitModel: true,
        });
        expect((await harness.readRecord()).explicitLaunch).toBe(
          resumed ? false : undefined,
        );
        const error = { type: 'provider.content-filter', message: 'blocked' };
        const first = await harness.primary(childID);
        for (const attempt of [2, 3]) {
          expect(await harness.retry({ error, attempt })).toEqual({
            retry: true,
            delay: 0,
          });
          expect(
            (await harness.confirm(childID, attempt, error)).messages,
          ).toEqual([
            ...first.messages,
            { role: 'user', content: [{ type: 'text', text: 'CONTINUE' }] },
          ]);
        }
        expect(await harness.balance()).toMatchObject({ used: 2 });
        expect(await harness.retry({ error, attempt: 4 })).toEqual({
          retry: false,
        });
        expect(harness.switches).toEqual([]);
      } finally {
        await harness.dispose();
      }
    },
  );

  test('a routed continuation fences user selection and keeps the effective model', async () => {
    const harness = await prepareExplicitFallbackHarness(
      'github-copilot/auto#fast',
      [{ id: 'github-copilot/auto', variant: 'fast' }, 'q/backup'],
    );
    try {
      const { childID, identities } = harness;
      const child = identities.get(childID);
      const persisted = child.model;
      const effective = { providerID: 'github-copilot', id: 'routed' };
      const error = { type: 'provider.content-filter', message: 'blocked' };
      const retry = (attempt: number) =>
        harness.retry({ model: effective, error, attempt });
      await harness.primary(childID, effective);
      expect(await retry(2)).toEqual({ retry: true, delay: 0 });
      child.model = { ...persisted, variant: 'slow' };
      expect(
        (await harness.confirm(childID, 2, error, effective)).messages,
      ).toHaveLength(1);
      expect(await harness.balance()).toBeUndefined();
      child.model = persisted;
      await harness.primary(childID, effective);
      expect(await retry(3)).toEqual({ retry: true, delay: 0 });
      const rerouted = { ...effective, id: 'different-route' };
      expect(
        (await harness.confirm(childID, 3, error, effective, rerouted))
          .messages,
      ).toHaveLength(1);
      expect(await harness.balance()).toBeUndefined();
      await harness.primary(childID, effective);
      for (const attempt of [4, 5]) {
        expect(await retry(attempt)).toEqual({ retry: true, delay: 0 });
        await harness.admit(childID, `queued-before-confirmation-${attempt}`);
        const request = await harness.confirm(
          childID,
          attempt,
          error,
          effective,
        );
        expect(request.messages.at(-1)?.content).toEqual([
          { type: 'text', text: 'CONTINUE' },
        ]);
      }
      expect(await harness.balance()).toMatchObject({ used: 2 });
      expect(child.model).toEqual(persisted);
      expect(await retry(6)).toMatchObject({ retry: true });
      await harness.expectAdvance({ providerID: 'q', id: 'backup' }, 1);
    } finally {
      await harness.dispose();
    }
  });

  test('a root native continuation is an internal initiator only for its request', async () => {
    const harness = await prepareExplicitFallbackHarness();
    try {
      harness.identities.get('root').model = {
        providerID: 'github-copilot',
        id: 'model',
      };
      const error = { type: 'provider.content-filter', message: 'blocked' };
      expect(await harness.modelRequest(await harness.primary('root'))).toEqual(
        {},
      );
      expect(
        await harness.retry({ sessionID: 'root', error, attempt: 2 }),
      ).toEqual({ retry: true, delay: 0 });
      const request = await harness.confirm('root', 2, error);
      expect(request.messages.at(-1)).toEqual({
        role: 'user',
        content: [{ type: 'text', text: 'CONTINUE' }],
      });
      expect(await harness.modelRequest(request)).toEqual({
        'x-initiator': 'agent',
      });
      // Background summarization has its own retry counter and no history row.
      await harness.retry({
        sessionID: 'root',
        error: {
          type: 'provider.internal',
          status: 502,
          message: 'Bad Gateway',
        },
        decision: { retry: true },
        attempt: 2,
      });
      expect(
        await harness.retry({ sessionID: 'root', error, attempt: 3 }),
      ).toEqual({ retry: true, delay: 0 });
      expect((await harness.confirm('root', 3, error)).messages).toEqual(
        request.messages,
      );
      expect(await harness.balance('root')).toMatchObject({ used: 2 });
      expect(await harness.modelRequest(await harness.primary('root'))).toEqual(
        {},
      );
    } finally {
      await harness.dispose();
    }
  });

  test('a continuation superseded during the durable write releases its slot', async () => {
    const harness = await prepareExplicitFallbackHarness();
    try {
      const { childID, ctx } = harness;
      const set = ctx.storage.set;
      const writing = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      ctx.storage.set = async (key, value) => {
        if (key === `content-filter-continue/v1/${childID}`) {
          writing.resolve();
          await release.promise;
        }
        return set(key, value);
      };
      const first = await harness.primary(childID);
      const error = { type: 'provider.content-filter', message: 'blocked' };
      expect(await harness.retry({ error, attempt: 2 })).toEqual({
        retry: true,
        delay: 0,
      });
      const request = harness.confirm(childID, 2, error);
      await writing.promise;
      try {
        await harness.admit(childID, 'newer-input');
      } finally {
        release.resolve();
      }
      expect((await request).messages).toEqual(first.messages);
      expect(await harness.balance()).toBeUndefined();
    } finally {
      await harness.dispose();
    }
  });

  test('the child descends when the host ends a step without asking for another retry', async () => {
    const harness = await prepareExplicitFallbackHarness(true, undefined, 10);
    try {
      const { childID, identities, history, events, ctx, admit } = harness;
      const admitted = Promise.withResolvers<unknown>();
      ctx.session.synthetic = async (input) => {
        admitted.resolve(input);
        return {
          sessionID: childID,
          id: 'msg_continued',
          type: 'synthetic',
          delivery: input.delivery,
          payload: input,
        };
      };
      const refused = { type: 'provider.content-filter', message: 'blocked' };
      await harness.primary(childID);
      for (const attempt of [2, 3]) {
        expect(await harness.retry({ error: refused, attempt })).toEqual({
          retry: true,
          delay: 0,
        });
        await harness.confirm(childID, attempt, refused);
      }
      const original = identities.get(childID).model;
      expect(await harness.retry({ error: refused, attempt: 4 })).toMatchObject(
        { retry: true },
      );
      const backup = identities.get(childID).model;
      expect(backup).toEqual({ providerID: 'p', id: 'model', variant: 'low' });
      const error = {
        type: 'provider.internal',
        message: 'Bad Gateway',
        status: 502,
      };
      for (let attempt = 5; attempt <= 11; attempt++) {
        await harness.confirm(
          childID,
          attempt - 1,
          attempt === 5 ? refused : error,
          attempt === 5 ? original : backup,
          backup,
        );
        expect(
          await harness.retry({ error, attempt, decision: { retry: true } }),
        ).toEqual({ retry: true });
      }
      await harness.confirm(childID, 11, error);
      // Only the background summary is offered a retry during this attempt.
      await harness.retry({ error, attempt: 2, decision: { retry: true } });
      const step = {
        sessionID: childID,
        assistantMessageID: 'assistant-12',
        agent: 'explorer',
        model: backup,
      };
      history.set(childID, [
        {
          type: 'assistant',
          id: step.assistantMessageID,
          agent: step.agent,
          model: backup,
          error,
        },
      ]);
      events.push({ type: 'session.step.started', data: step });
      await events.drained();
      // Preparing another prompt doesn't deliver it or rebuild this request.
      await admit(childID, 'queued-input');
      events.push({ type: 'session.step.failed', data: { ...step, error } });
      events.push({
        type: 'session.execution.failed',
        data: { sessionID: childID, error },
      });
      await events.drained();
      await harness.expectAdvance({ providerID: 'q', id: 'backup' }, 2);
      expect(await admitted.promise).toMatchObject({
        sessionID: childID,
        delivery: 'steer',
        resume: true,
      });
      expect(await harness.balance()).toMatchObject({ used: 2 });
    } finally {
      await harness.dispose();
    }
  });

  test('a prompt during a terminal switch keeps the explicit child cursor without continuing', async () => {
    const harness = await prepareExplicitFallbackHarness();
    try {
      const { childID, ctx, events } = harness;
      const { agent, model } = await harness.primary(childID);
      const step = {
        sessionID: childID,
        assistantMessageID: 'a',
        agent,
        model,
      };
      const error = {
        type: 'provider.internal',
        status: 502,
        message: 'Bad Gateway',
      };
      harness.history.set(childID, [
        { type: 'assistant', id: step.assistantMessageID, agent, model, error },
      ]);
      ctx.session.synthetic = jest.fn(async () => {});
      const switchModel = ctx.session.switchModel;
      let queued: Promise<V2SessionPromptEvent> | undefined;
      ctx.session.switchModel = async (input) => {
        await switchModel(input);
        queued ??= harness.admit(childID);
      };
      events.push({ type: 'session.step.started', data: step });
      events.push({ type: 'session.step.failed', data: { ...step, error } });
      events.push({
        type: 'session.execution.failed',
        data: { sessionID: childID, error },
      });
      await events.drained();
      const next = await queued;
      expect(ctx.session.synthetic).not.toHaveBeenCalled();
      await harness.expectAdvance({ ...model, variant: 'low' }, 1);
      await harness.primary(childID, undefined, next);
      await harness.retry({ error });
      await harness.expectAdvance({ providerID: 'q', id: 'backup' }, 2);
    } finally {
      await harness.dispose();
    }
  });

  test('an ordinary child terminal can descend without a prior retry, but needs the failed assistant', async () => {
    const harness = await prepareExplicitFallbackHarness(false);
    try {
      const { childID, identities, history, events } = harness;
      const { agent, model } = identities.get(childID);
      const error = { type: 'provider.internal', message: 'Bad Gateway' };
      const fail = async (id: string, failedID: string) => {
        await harness.primary(childID);
        events.push({
          type: 'session.execution.started',
          data: { sessionID: childID },
        });
        events.push({
          type: 'session.step.started',
          data: { sessionID: childID, assistantMessageID: id, agent, model },
        });
        events.push({
          type: 'session.step.failed',
          data: { sessionID: childID, assistantMessageID: failedID, error },
        });
        events.push({
          type: 'session.execution.failed',
          data: { sessionID: childID, error },
        });
        await events.drained();
      };
      await fail('current', 'stale');
      expect(harness.switches).toEqual([]);
      history.set(childID, [
        { type: 'assistant', id: 'older', agent, model, error },
      ]);
      await fail('unconfirmed', 'unconfirmed');
      expect(harness.switches).toEqual([]);

      history.set(childID, [
        { type: 'assistant', id: 'terminal', agent, model, error },
      ]);
      await fail('terminal', 'terminal');
      expect(harness.switches).toEqual([
        {
          sessionID: childID,
          model: { providerID: 'p', id: 'model', variant: 'low' },
        },
      ]);
    } finally {
      await harness.dispose();
    }
  });

  test('a delayed success preserves the next execution’s offered continuation', async () => {
    const harness = await prepareExplicitFallbackHarness();
    const { childID, ctx, events, identities } = harness;
    const blocked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const remove = ctx.storage.remove;
    ctx.storage.remove = async (key) => {
      if (key === 'content-filter-continue/v1/settling-session') {
        blocked.resolve();
        await release.promise;
      }
      return remove(key);
    };
    try {
      const child = identities.get(childID);
      const execution = (edge: 'started' | 'succeeded', created: number) => ({
        type: `session.execution.${edge}`,
        created,
        data: { sessionID: childID },
      });
      child.time = { created: 1, updated: 10, busy: 10 };
      events.push(execution('started', 10));
      await harness.primary(childID);
      await events.drained();

      events.push({
        type: 'session.deleted',
        data: { id: 'settling-session' },
      });
      await blocked.promise;
      events.push(execution('succeeded', 20));
      const next = await harness.admit(childID, 'next-execution');
      child.time = { ...child.time, busy: 30, idle: 20 };
      events.push(execution('started', 30));
      // The native context hook sees the new input before Slim drains the bus.
      await harness.primary(childID, child.model, next);
      const error = { type: 'provider.content-filter', message: 'blocked' };
      expect(await harness.retry({ error })).toEqual({ retry: true, delay: 0 });
      release.resolve();
      await events.drained();

      const continued = await harness.confirm(childID, 1, error);
      expect(continued.messages.at(-1)?.content).toEqual([
        { type: 'text', text: 'CONTINUE' },
      ]);
      child.time.idle = 40;
      events.push(execution('succeeded', 40));
      await events.drained();
      expect(await harness.retry({ error })).toEqual({ retry: false });
      expect(harness.switches).toHaveLength(0);
    } finally {
      release.resolve();
      await harness.dispose();
    }
  });

  test('a running compaction keeps its native 502 retry and the child launch position', async () => {
    const harness = await prepareExplicitFallbackHarness(true, undefined, 0);
    try {
      const { childID, history } = harness;
      await harness.primary(childID);
      history.set(childID, [{ type: 'compaction', status: 'running' }]);
      const decision = { retry: true, delay: 1000 };
      expect(
        await harness.retry({
          error: {
            type: 'provider.internal',
            status: 502,
            message: 'Bad Gateway',
          },
          attempt: 2,
          decision,
        }),
      ).toEqual(decision);
      expect(harness.switches).toEqual([]);
      expect((await harness.readRecord()).explicitLaunch).toMatchObject({
        start: 0,
      });
    } finally {
      await harness.dispose();
    }
  });

  test('a manual later selection with a successor does not switch or move the persisted launch position', async () => {
    const harness = await prepareExplicitFallbackHarness();
    try {
      // The user's native selection moved to a later entry that still has a
      // successor, while the persisted launch position stays at the start.
      harness.identities.get(harness.childID).model = {
        providerID: 'p',
        id: 'model',
        variant: 'low',
      };
      await harness.exhaust();
      await harness.primary(harness.childID);
      await harness.retry({
        error: { type: 'provider.content-filter', message: 'content filter' },
        decision: { retry: true },
      });
      expect(harness.switches).toEqual([]);
      expect((await harness.readRecord()).explicitLaunch).toEqual({
        agent: 'explorer',
        start: 0,
      });
      await harness.exhaust('root');
      const { model } = await harness.primary('root');
      const manual = { providerID: 'p', id: 'manual' };
      harness.identities.get('root').model = manual;
      // The retry hook can run before the event pump delivers the selection.
      const decision = await harness.retry({
        sessionID: 'root',
        model,
        attempt: 2,
        error: { type: 'provider.content-filter', message: 'blocked' },
      });
      harness.events.push({
        type: 'session.model.selected',
        data: { sessionID: 'root', model: manual },
      });
      await harness.events.drained();
      expect(decision).toEqual({ retry: false });
      expect(harness.identities.get('root').model).toEqual(manual);
      expect(harness.switches).toEqual([]);
    } finally {
      await harness.dispose();
    }
  }, 20_000);

  test('returns cleanly without registering when disabled by env', async () => {
    process.env.OH_MY_OPENCODE_SLIM_DISABLE = '1';
    const { ctx, calls } = makeMockV2Context(projectDir);

    const cleanup = await createV2Setup()(ctx);

    expect(typeof cleanup).toBe('function');
    expect(calls.agentUpdates).toHaveLength(0);
    expect(calls.agentDefault).toBeUndefined();
    expect(calls.agentTransformCount).toBe(0);
    expect(calls.toolAdds).toHaveLength(0);
    expect(calls.commandAdds).toHaveLength(0);
    expect(calls.skillAdds).toHaveLength(0);
    expect(calls.mcpSets).toHaveLength(0);
    expect(calls.hooks).toHaveLength(0);
    expect(calls.contextHookCb).toBeUndefined();
    expect(calls.promptHookCb).toBeUndefined();
    expect(calls.toolBeforeCb).toBeUndefined();
    expect(calls.toolAfterCb).toBeUndefined();
    await cleanup();
    await settlePump();
    expect(readPluginLog()).toContain(
      'setup skipped: disabled by OH_MY_OPENCODE_SLIM_DISABLE',
    );
  });

  test('skips built-in MCP injection when the host owns the key', async () => {
    // User/host-configured namespaces own their key (issue #1290): a
    // built-in must never be injected over an existing draft entry.
    const { ctx, calls } = makeMockV2Context(projectDir);
    const setupCtx = ctx as unknown as {
      mcp: {
        transform: (callback: (draft: unknown) => void) => Promise<{
          dispose: () => void;
        }>;
      };
    };
    setupCtx.mcp.transform = async (callback) => {
      callback({
        list: () => [['gh_grep', { type: 'local', command: ['x'] }]],
        get: (name: string) =>
          name === 'gh_grep' ? { type: 'local', command: ['x'] } : undefined,
        set: (name: string, config: Record<string, unknown>) => {
          calls.mcpSets.push({ name, config });
        },
        update: () => {},
        remove: () => {},
      });
      return { dispose: () => {} };
    };
    const cleanup = await createV2Setup()(ctx);
    try {
      expect(calls.mcpSets.map((m) => m.name)).toEqual(['context7']);
      expect(calls.mcpSets.map((m) => m.config)).toEqual([
        expect.objectContaining({ type: 'remote' }),
      ]);
    } finally {
      await cleanup();
    }
  }, 20_000);

  const configureOffModeCouncil = () =>
    Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        backgroundJobs: { mode: 'off' },
        sessionPresetRouting: false,
        agents: { council: { displayName: 'judge' } },
        council: { presets: { default: { alpha: { model: 'test/seat' } } } },
      }),
    );

  test.each(['preset', 'Council off'] as const)(
    '%s wrapper readiness arms on registry replay, not registration',
    async (owner) => {
      // The v2 registry replays transforms on the next read after a change,
      // never at registration. Admission must observe a wrapped executor,
      // including Council when both optional delegation features are off.
      const council = owner === 'Council off';
      if (council) await configureOffModeCouncil();
      const {
        ctx,
        calls,
        nativeSubagent: nativeTool,
      } = makeMockV2Context(projectDir);
      const setupCtx = ctx as unknown as {
        tool: {
          transform: (
            callback: (draft: unknown) => void,
          ) => Promise<{ dispose: () => void }>;
        };
      };
      let replay: ((draft: unknown) => void) | undefined;
      setupCtx.tool.transform = async (callback) => {
        replay = callback;
        return { dispose: () => {} };
      };
      nativeTool.description = 'Foreground (default) native wording';
      const execute = jest.fn(async (_input: unknown, _context: unknown) => ({
        content: 'native result',
      }));
      nativeTool.execute = execute;
      let toolPresent = true;
      const draft = () => ({
        update: (id: string, fn: (tool: typeof nativeTool) => void) => {
          if (id === 'subagent' && toolPresent) fn(nativeTool);
        },
        get: (id: string) =>
          id === 'subagent' && toolPresent ? nativeTool : undefined,
      });
      let callSeq = 0;
      const sendLaunch = async (agent = council ? 'judge' : 'fixer') => {
        const event = {
          tool: 'subagent',
          sessionID: 'ses_wrapper_parent',
          agent: 'orchestrator',
          messageID: 'msg_wrapper',
          id: `call_wrapper_${++callSeq}`,
          input: {
            agent,
            description: 'wrapper probe',
            prompt: 'Work',
          },
        };
        const hook = calls.toolBeforeCb;
        if (!hook) throw new Error('tool:execute.before not captured');
        await hook(event);
        return event;
      };
      const refusal = council
        ? 'Native Council seat wrapper unavailable'
        : 'Native subagent session preset wrapper unavailable';

      const cleanup = await createV2Setup()(ctx);
      try {
        expect(replay).toBeDefined();
        await expect(sendLaunch()).rejects.toThrow(refusal);
        expect(nativeTool.execute).toBe(execute);
        if (council) {
          expect(calls.agentDrafts.has('judge')).toBe(true);
          await expect(sendLaunch('council')).rejects.toThrow(refusal);
          // The Council fence does not block ordinary native delegation.
          await expect(sendLaunch('fixer')).resolves.toMatchObject({
            input: { agent: 'fixer', prompt: 'Work' },
          });
        }

        replay?.(draft());
        const wrappedExecute = nativeTool.execute;
        expect(wrappedExecute).not.toBe(execute);
        const admitted = await sendLaunch();
        expect('background' in admitted.input).toBe(false);
        expect(nativeTool.description).toBe(
          'Foreground (default) native wording',
        );

        // Replaying the same draft must preserve the executor identity. A
        // second preset wrapper would also consume one admission twice.
        replay?.(draft());
        expect(nativeTool.execute).toBe(wrappedExecute);
        const context = {
          sessionID: admitted.sessionID,
          id: admitted.id,
          signal: new AbortController().signal,
          progress: async () => {},
        };
        if (council) {
          // Reaching seat validation proves the ready path actually invokes
          // preparation for the renamed target before native execution.
          await expect(
            nativeTool.execute(admitted.input, context),
          ).rejects.toThrow('Council synthesis requires a final Seats: line');
          expect(execute).not.toHaveBeenCalled();
        } else {
          expect(await nativeTool.execute(admitted.input, context)).toEqual({
            content: 'native result',
          });
          expect(execute).toHaveBeenCalledTimes(1);
        }

        // A missing tool closes readiness without reporting a replay error.
        toolPresent = false;
        replay?.(draft());
        await expect(sendLaunch()).rejects.toThrow(refusal);
        if (council) await expect(sendLaunch('fixer')).resolves.toBeDefined();
        await flushLoggerForTesting();
        expect(readPluginLog()).not.toContain('[v2] delegation wrapper failed');
        toolPresent = true;
        replay?.(draft());
        expect(nativeTool.execute).toBe(wrappedExecute);
        expect('background' in (await sendLaunch()).input).toBe(false);

        // A throwing replay must not leave stale readiness; the same
        // executor can recover on a later successful replay.
        replay?.({
          update: () => {
            throw new Error('boom');
          },
          get: () => undefined,
        });
        await expect(sendLaunch()).rejects.toThrow(refusal);
        if (council) await expect(sendLaunch('fixer')).resolves.toBeDefined();
        await flushLoggerForTesting();
        expect(readPluginLog()).toContain('[v2] delegation wrapper failed');
        replay?.(draft());
        expect(nativeTool.execute).toBe(wrappedExecute);
        expect('background' in (await sendLaunch()).input).toBe(false);
      } finally {
        await cleanup();
      }
      await expect(sendLaunch()).rejects.toThrow(
        council ? refusal : /disposed|retired/,
      );
    },
    20_000,
  );

  test('preset wrapper registration disposes without leaving a stale admission path', async () => {
    const { ctx, calls } = makeMockV2Context(projectDir);
    const setupCtx = ctx as unknown as {
      tool: {
        transform: (
          callback: (draft: unknown) => void,
        ) => Promise<{ dispose: () => void }>;
      };
    };
    let replay: ((draft: unknown) => void) | undefined;
    setupCtx.tool.transform = async (callback) => {
      replay = callback;
      return { dispose: () => {} };
    };
    const nativeTool = {
      description: 'Foreground (default) native wording',
      execute: async () => ({}),
    };
    const launch = () => ({
      tool: 'subagent',
      sessionID: 'ses_wrapper_dispose',
      agent: 'orchestrator',
      messageID: 'msg_wrapper_dispose',
      id: 'call_wrapper_dispose',
      input: {
        agent: 'fixer',
        description: 'dispose probe',
        prompt: 'Work',
      },
    });

    const cleanup = await createV2Setup()(ctx);
    // Land the wrap before disposal: the omitted-background launch is
    // admitted with no plugin-owned background field (proves the admission
    // path was live before the disposal assertions below).
    replay?.({
      update: (_id: string, fn: (tool: typeof nativeTool) => void) => {
        fn(nativeTool);
      },
      get: (id: string) => (id === 'subagent' ? nativeTool : undefined),
    });
    const admitted = launch();
    const hook = calls.toolBeforeCb;
    if (!hook) throw new Error('tool:execute.before not captured');
    await hook(admitted);
    expect(
      (admitted.input as Record<string, unknown>).background,
    ).toBeUndefined();
    expect(nativeTool.description).toBe('Foreground (default) native wording');

    await cleanup();

    // Disposal must retire the admission path: further execute.before
    // calls are rejected outright and no background field is injected.
    const rejected = launch();
    await expect(hook(rejected)).rejects.toThrow(/disposed|retired/);
    expect(
      (rejected.input as Record<string, unknown>).background,
    ).toBeUndefined();
  }, 20_000);

  test('Council wrapper readiness refuses calls when tool transform registration rejects', async () => {
    await configureOffModeCouncil();
    const { ctx, calls, nativeSubagent } = makeMockV2Context(projectDir);
    const execute = nativeSubagent.execute;
    ctx.tool.transform = async () => {
      throw new Error('tool transform rejected');
    };
    const cleanup = await createV2Setup()(ctx);
    try {
      const before = calls.toolBeforeCb;
      if (!before) throw new Error('tool:execute.before not captured');
      const event = {
        tool: 'subagent',
        sessionID: 'ses_registration_parent',
        agent: 'orchestrator',
        messageID: 'msg_registration',
        id: 'call_registration',
        input: { agent: 'judge', description: 'guard probe', prompt: 'Work' },
      };
      await expect(before(event)).rejects.toThrow(
        'Native Council seat wrapper unavailable',
      );
      expect(nativeSubagent.execute).toBe(execute);
      await expect(
        before({
          ...event,
          id: 'call_registration_fixer',
          input: { ...event.input, agent: 'fixer' },
        }),
      ).resolves.toBeUndefined();
      await flushLoggerForTesting();
      expect(readPluginLog()).toContain(
        '[v2] tool transform registration failed',
      );
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('Council wrapper readiness fails setup and unwinds when before hook registration rejects', async () => {
    await configureOffModeCouncil();
    const { ctx, calls, events } = makeMockV2Context(projectDir);
    const baseHook = ctx.tool.hook.bind(ctx.tool);
    const failure = new Error('Council before hook rejected');
    ctx.tool.hook = async (name, callback) => {
      if (name === 'execute.before') throw failure;
      return baseHook(name, callback);
    };

    await expect(createV2Setup()(ctx)).rejects.toBe(failure);
    expect(calls.toolBeforeCb).toBeUndefined();
    expect(calls.hooks).not.toContain('session:generate');
    expect(calls.disposed).toEqual(
      expect.arrayContaining([
        'mcp.transform',
        'agent:1',
        'tool.transform',
        'skill.transform',
        'session.hook:prompt',
        'session.hook:context',
        'session.hook:model.request',
        'session.hook:compaction',
      ]),
    );
    expect(calls.disposed.indexOf('session.hook:context')).toBeLessThan(
      calls.disposed.indexOf('agent:1'),
    );
    expect(events.pulled()).toBe(0);
    const skillCount = calls.skillAdds.length;
    calls.rebuildSkills();
    expect(calls.skillAdds).toHaveLength(skillCount);
    await flushLoggerForTesting();
    const log = readPluginLog();
    expect(log).toContain('[v2] v1 dispose hook invoked (abort path)');
    expect(log).not.toContain('[v2] abort-path disposer failed');
    expect(log).not.toContain('[v2] v1 dispose failed (abort path)');
  }, 20_000);

  test('Council wrapper readiness prepares renamed calls through native wait with the executor signal', async () => {
    await configureOffModeCouncil();
    const { ctx, calls, nativeSubagent } = makeMockV2Context(projectDir);
    const parentID = 'ses_prepared_parent';
    const seatID = 'ses_prepared_alpha';
    const get = jest.fn(
      async (
        { sessionID }: { sessionID: string },
        _options?: { signal?: AbortSignal },
      ) => ({
        id: sessionID,
        directory: projectDir,
        ...(sessionID === seatID
          ? {
              parentID,
              agent: 'councillor-alpha',
              outcome: 'succeeded',
              time: { idle: 90 },
            }
          : { agent: 'orchestrator' }),
      }),
    );
    const context = jest.fn(
      async (
        _input: { sessionID: string },
        _options?: { signal?: AbortSignal },
      ) => [
        {
          id: 'seat-user',
          type: 'user',
          time: { created: 50 },
          text: 'Review',
        },
        {
          id: 'seat-answer',
          type: 'assistant',
          time: { created: 60, completed: 61 },
          finish: 'stop',
          content: [{ type: 'text', text: 'Verified seat answer.' }],
        },
        { id: 'seat-idle', type: 'idle', time: 90, outcome: 'succeeded' },
      ],
    );
    let joined = Promise.withResolvers<void>();
    let waitStarted = Promise.withResolvers<void>();
    const wait = jest.fn(
      async (
        _input: { sessionID: string },
        options?: { signal?: AbortSignal },
      ) => {
        const signal = options?.signal;
        if (!signal) throw new Error('Council wait did not receive a signal');
        signal.throwIfAborted();
        waitStarted.resolve();
        await new Promise<void>((resolve, reject) => {
          joined.promise.then(resolve, reject);
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
        });
      },
    );
    ctx.session.get = get;
    ctx.session.context = context;
    ctx.session.wait = wait;
    const result = { content: 'native synthesis dispatched' };
    const execute = jest.fn(
      async (_input: unknown, _context: unknown) => result,
    );
    nativeSubagent.execute = execute;
    const cleanup = await createV2Setup()(ctx);
    try {
      const before = calls.toolBeforeCb;
      if (!before) throw new Error('tool:execute.before not captured');
      const event = {
        tool: 'subagent',
        sessionID: parentID,
        agent: 'orchestrator',
        messageID: 'msg_prepared',
        id: 'call_prepared',
        input: {
          agent: 'judge',
          description: 'synthesize verified seats',
          prompt: `Question?\nSeats: ${seatID}`,
        },
      };
      await before(event);
      const caller = new AbortController();
      const executionContext = {
        sessionID: parentID,
        id: event.id,
        signal: caller.signal,
      };
      const pending = nativeSubagent.execute(event.input, executionContext);
      await waitStarted.promise;
      await tick();
      expect(execute).not.toHaveBeenCalled();
      expect(context).not.toHaveBeenCalled();
      expect(wait).toHaveBeenCalledTimes(1);
      expect(wait.mock.calls[0]?.[0]).toEqual({ sessionID: seatID });
      const readSignal = wait.mock.calls[0]?.[1]?.signal;
      expect(readSignal).toBeInstanceOf(AbortSignal);
      expect(readSignal?.aborted).toBe(false);
      joined.resolve();
      expect(await pending).toBe(result);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute).toHaveBeenCalledWith(
        {
          ...event.input,
          prompt:
            'Question?\n\n## Seat: councillor-alpha\nVerified seat answer.',
        },
        executionContext,
      );
      expect(event.input.prompt).toBe(`Question?\nSeats: ${seatID}`);
      expect(get.mock.calls).toEqual([
        [{ sessionID: seatID }, { signal: readSignal }],
        [{ sessionID: seatID }, { signal: readSignal }],
      ]);
      expect(context).toHaveBeenCalledTimes(1);
      expect(context).toHaveBeenCalledWith(
        { sessionID: seatID },
        { signal: readSignal },
      );
      expect(caller.signal.aborted).toBe(false);

      // Host cancellation must release the join and prevent a second dispatch.
      joined = Promise.withResolvers<void>();
      waitStarted = Promise.withResolvers<void>();
      const canceledEvent = { ...event, id: 'call_prepared_canceled' };
      await before(canceledEvent);
      const canceled = new AbortController();
      const cancelPending = nativeSubagent.execute(canceledEvent.input, {
        sessionID: parentID,
        id: canceledEvent.id,
        signal: canceled.signal,
      });
      await waitStarted.promise;
      const cancelReason = new Error('Council execution canceled');
      canceled.abort(cancelReason);
      await expect(cancelPending).rejects.toBe(cancelReason);
      expect(wait.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(context).toHaveBeenCalledTimes(1);
    } finally {
      joined.resolve();
      await cleanup();
    }
  }, 20_000);

  describe('v2 host version floor', () => {
    const setVersion = (ctx: V2Context, version: string) => {
      (ctx.app as { version: string }).version = version;
    };

    for (const version of [
      '1.0.0',
      'v2.5.9',
      '2.6.0-dev',
      '2.6.0-rc.1+build',
    ]) {
      test(`rejects ${version} before any registration`, async () => {
        const { ctx, calls } = makeMockV2Context(projectDir);
        setVersion(ctx, version);
        await expect(createV2Setup()(ctx)).rejects.toThrow(/unsupported/);
        expect(calls.commandAdds).toEqual([]);
        expect(calls.toolAdds).toEqual([]);
        expect(calls.hooks).toEqual([]);
        expect(calls.agentTransformCount).toBe(0);
      }, 20_000);
    }

    for (const version of ['2.6.0', '2.6.0+build', 'v2.6.0', '3.0.0']) {
      test(`accepts ${version} and completes registration`, async () => {
        const { ctx, calls } = makeMockV2Context(projectDir);
        setVersion(ctx, version);
        const cleanup = await createV2Setup()(ctx);
        try {
          expect(calls.commandAdds.map((c) => c.name)).toContain('deepwork');
        } finally {
          await cleanup();
        }
      }, 20_000);
    }

    test('unparseable version passes and completes registration', async () => {
      const { ctx, calls } = makeMockV2Context(projectDir);
      setVersion(ctx, 'not-a-semver');
      const cleanup = await createV2Setup()(ctx);
      try {
        expect(calls.commandAdds.map((c) => c.name)).toContain('deepwork');
      } finally {
        await cleanup();
      }
    }, 20_000);

    test('rejects an old host before probing a reduced context', async () => {
      const { ctx } = makeMockV2Context(projectDir);
      setVersion(ctx, '1.0.0');
      const reduced = { app: ctx.app } as unknown as V2Context;
      await expect(createV2Setup()(reduced)).rejects.toThrow(
        /requires OpenCode 2.6.0/,
      );
    }, 20_000);

    test('rejects an old host in a registration-only context', async () => {
      const { ctx } = makeMockV2Context(projectDir);
      setVersion(ctx, '1.0.0');
      const embedded = {
        app: ctx.app,
        agent: ctx.agent,
        location: ctx.location,
      } as unknown as V2Context;
      await expect(createV2Setup()(embedded)).rejects.toThrow(
        /requires OpenCode 2.6.0/,
      );
    }, 20_000);
  });

  test('bundled skills register through a lazily replayed draft', async () => {
    // Deferred execution previously prevented setup from retaining the
    // registration's explicit cleanup handle.
    const legacyDir = path.join(configDir, '.oh-my-opencode-slim');
    await mkdir(legacyDir, { recursive: true });
    await Bun.write(path.join(legacyDir, 'skills-manifest.json'), '{ invalid');
    const { ctx, calls } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);

    // Nothing has reached the draft yet — the await has already settled.
    expect(calls.skillAdds).toEqual([]);

    calls.rebuildSkills();
    const firstRebuildCount = calls.skillAdds.length;
    expect(firstRebuildCount).toBeGreaterThan(0);
    calls.rebuildSkills();
    expect(calls.skillAdds).toHaveLength(firstRebuildCount * 2);
    await flushLoggerForTesting();
    expect(
      readPluginLog().match(/legacy skills manifest unreadable/g),
    ).toHaveLength(1);
    expect(calls.skillAdds.map((skill) => skill.id)).toContain('deepwork');
    for (const skill of calls.skillAdds) {
      expect(skill.path.endsWith('SKILL.md')).toBe(true);
      expect(skill.content).toBeString();
    }

    await cleanup();
    expect(calls.disposed).toContain('skill.transform');
  }, 20_000);

  test('removed disabled_skills still registers bundled skills and keeps customized legacy skills', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({ disabled_skills: ['reflect'] }),
    );
    const legacyDir = path.join(configDir, '.oh-my-opencode-slim');
    const skillDir = path.join(configDir, 'skills', 'reflect');
    await mkdir(legacyDir, { recursive: true });
    await mkdir(skillDir, { recursive: true });
    await Bun.write(
      path.join(skillDir, 'SKILL.md'),
      'Customized reflect skill',
    );
    await Bun.write(
      path.join(legacyDir, 'skills-manifest.json'),
      JSON.stringify({
        skills: {
          reflect: { status: 'managed', lastManagedHash: '0'.repeat(64) },
        },
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);
    try {
      calls.rebuildSkills();
      expect(calls.skillAdds.map((skill) => skill.id)).toContain('reflect');
      expect(calls.skillAdds.map((skill) => skill.id)).toContain('deepwork');
      expect(await Bun.file(path.join(skillDir, 'SKILL.md')).text()).toBe(
        'Customized reflect skill',
      );
      expect(existsSync(legacyDir)).toBe(false);
      expect(calls.commandAdds.map((command) => command.name)).toContain(
        'reflect',
      );
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('reflect execution follows the native Skill inventory', async () => {
    const { ctx, calls } = makeMockV2Context(projectDir);
    let inventory: Array<{ id: string }> = [];
    ctx.skill.list = async () => inventory;
    const cleanup = await createV2Setup()(ctx);
    try {
      const execute = async (id: string) => {
        const message = {
          id,
          role: 'user',
          content: [
            {
              type: 'text',
              text: '<omos-cmd-command data-name="reflect">--sessions</omos-cmd-command>',
            },
          ],
        };
        await calls.contextHookCb?.({
          sessionID: 'ses_reflect_inventory',
          agent: 'orchestrator',
          model: {},
          system: [],
          tools: {},
          messages: [message],
        });
        return message.content[0].text;
      };

      expect(await execute('missing')).toContain(
        'no reflect Skill is available',
      );
      inventory = [{ id: 'reflect' }];
      expect(await execute('user-skill')).toContain('Session Reflection Mode:');
      ctx.skill.list = async () => {
        throw new Error('inventory unavailable');
      };
      expect(await execute('unreadable')).toContain(
        'no reflect Skill is available',
      );
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('disabled_commands reflect removes the command independently of Skill registration', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({ disabled_commands: ['reflect'] }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);
    try {
      calls.rebuildSkills();
      expect(calls.commandAdds.map((command) => command.name)).not.toContain(
        'reflect',
      );
      expect(calls.skillAdds.map((skill) => skill.id)).toContain('reflect');
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('bundled skills forward configured autoinvoke_skills to ctx.skill.transform', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        autoinvoke_skills: ['*', '!deepwork'],
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);
    try {
      calls.rebuildSkills();
      const deepwork = calls.skillAdds.find((skill) => skill.id === 'deepwork');
      const reflect = calls.skillAdds.find((skill) => skill.id === 'reflect');
      expect(deepwork?.autoinvoke).toBe(false);
      expect(reflect?.autoinvoke).toBe(true);
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('retries a throwing legacy skill cleanup on a later rebuild', async () => {
    const legacyDir = path.join(configDir, '.oh-my-opencode-slim');
    await mkdir(legacyDir, { recursive: true });
    await Bun.write(
      path.join(legacyDir, 'skills-manifest.json'),
      JSON.stringify({ skills: {} }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);

    try {
      // A path-filtered spy, as the marketplace cleanup tests use, so the
      // failure is induced the same way for every uid. chmod would not
      // constrain root, and replacing the module breaks this file's imports.
      const realRmSync = fs.rmSync;
      const removeSpy = spyOn(fs, 'rmSync').mockImplementation(((
        target: fs.PathLike,
        options: fs.RmOptions,
      ) => {
        if (target === legacyDir) {
          throw new Error('injected legacy cleanup failure');
        }
        return realRmSync(target, options);
      }) as typeof fs.rmSync);
      try {
        calls.rebuildSkills();
      } finally {
        removeSpy.mockRestore();
      }

      await flushLoggerForTesting();
      expect(
        readPluginLog().match(/legacy skill cleanup failed/g),
      ).toHaveLength(1);
      expect(existsSync(legacyDir)).toBe(true);

      // The guard must not latch on failure: a later rebuild retries.
      calls.rebuildSkills();
      expect(existsSync(legacyDir)).toBe(false);
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('does not migrate legacy skills when the deferred draft lacks add()', async () => {
    const legacyDir = path.join(configDir, '.oh-my-opencode-slim');
    await mkdir(legacyDir, { recursive: true });
    await Bun.write(
      path.join(legacyDir, 'skills-manifest.json'),
      JSON.stringify({ skills: { deepwork: { status: 'managed' } } }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir, false);
    const cleanup = await createV2Setup()(ctx);
    calls.rebuildSkills();
    await flushLoggerForTesting();

    expect(readPluginLog()).toContain('ctx.skill draft lacks add()');
    expect(
      await Bun.file(path.join(legacyDir, 'skills-manifest.json')).exists(),
    ).toBe(true);
    await cleanup();
  }, 20_000);

  test('v2 context bridge preserves Companion attribution and variant with sidebar disabled', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        sidebar: false,
        companion: {
          enabled: true,
          binaryPath: path.join(fixtureRoot, 'missing-companion-bin'),
        },
      }),
    );

    await withTuiAttachment(projectDir, async () => {
      const { ctx, calls, events } = makeMockV2Context(projectDir);
      const cleanup = await createV2Setup()(ctx);

      try {
        expect(calls.contextHookCb).toBeFunction();
        events.push({
          type: 'session.execution.started',
          data: { sessionID: 'ses_companion_variant' },
        });
        await settlePump();
        await calls.contextHookCb?.({
          sessionID: 'ses_companion_variant',
          agent: 'fixer',
          model: {
            providerID: 'openai',
            id: 'gpt-live',
            variant: 'reasoning-high',
          },
          system: [],
          tools: {},
          messages: [
            {
              info: { id: 'user-live-variant', role: 'user' },
              parts: [{ type: 'text', text: 'hello' }],
            },
          ],
        });

        const state = JSON.parse(readFileSync(stateFilePath(), 'utf8')) as {
          sessions: Array<{
            active_agent_details?: Array<{
              session_id: string;
              agent: string;
              model?: string;
              variant?: string;
            }>;
          }>;
        };
        const details = state.sessions.flatMap(
          (session) => session.active_agent_details ?? [],
        );

        expect(details).toContainEqual({
          session_id: 'ses_companion_variant',
          agent: 'fixer',
          model: 'openai/gpt-live',
          variant: 'reasoning-high',
        });
      } finally {
        await cleanup();
      }
    });
  }, 20_000);

  test('v2 permission raw + synthesized delivery advances Companion attention once per request', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: {
          enabled: true,
          binaryPath: path.join(fixtureRoot, 'missing-companion-bin'),
        },
      }),
    );

    await withTuiAttachment(projectDir, async () => {
      const { ctx, events } = makeMockV2Context(projectDir);
      const cleanup = await createV2Setup()(ctx);

      try {
        events.push({
          type: 'permission.asked',
          // Supported envelopes can carry an unrelated properties object while
          // the canonical request identity remains in data.
          properties: { transport: 'v2' },
          data: {
            id: 'permission-attention-1',
            sessionID: 'ses_permission_attention',
            action: 'bash',
            resources: ['*'],
          },
        });
        await settlePump();

        const readAttentionSeq = () => {
          const state = JSON.parse(readFileSync(stateFilePath(), 'utf8')) as {
            sessions: Array<{ attention_seq?: number }>;
          };
          return state.sessions[0]?.attention_seq;
        };

        // mapV2EventToV1 delivers permission.asked raw + synthesized. The raw
        // copy has unrelated properties while its ID remains in data; both must
        // still collapse to one attention generation.
        expect(readAttentionSeq()).toBe(1);

        events.push({
          type: 'permission.asked',
          data: {
            id: 'permission-attention-2',
            sessionID: 'ses_permission_attention',
            action: 'read',
            resources: ['*'],
          },
        });
        await settlePump();
        expect(readAttentionSeq()).toBe(2);
      } finally {
        await cleanup();
      }
    });
  }, 20_000);

  test('disabled_commands interview gates both registration and execution', async () => {
    // Override the beforeEach fixture: the all-setup wiring test must load
    // its own disabled_commands through the real loadPluginConfig path.
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        disabled_commands: ['interview'],
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);

    // Registration gate: /interview absent, non-disabled commands intact
    expect(calls.commandAdds.map((c) => c.name)).not.toContain('interview');
    expect(calls.commandAdds.map((c) => c.name)).toContain('deepwork');

    // Execution gate: a trailing interview marker passes through untouched
    const trailing = {
      id: 'tail-iv-gate',
      role: 'user',
      content: [
        {
          type: 'text',
          text: '<omos-interview-command>build an app</omos-interview-command>',
        },
      ],
    };
    expect(calls.contextHookCb).toBeFunction();
    await calls.contextHookCb?.({
      sessionID: 'ses_iv_gate',
      agent: 'oracle',
      model: {},
      system: [],
      tools: {},
      messages: [trailing],
    });
    expect(trailing.content).toEqual([
      {
        type: 'text',
        text: '<omos-interview-command>build an app</omos-interview-command>',
      },
    ]);
    // The gate short-circuits before the service; the merged handler swallows
    // bridge errors, so assert the bridge did not fail its way into a no-op.
    // flushLoggerForTesting: log() lands via an async writeChain, and the
    // error-path line is asserted right after the awaited handler.
    await flushLoggerForTesting();
    expect(readPluginLog()).not.toContain('interview context bridge failed');

    await cleanup();
    expect(calls.disposed.length).toBeGreaterThan(0);
  }, 20_000);

  test('disabled_commands preset gates server registration', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        disabled_commands: ['preset'],
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);

    expect(calls.commandAdds.map((c) => c.name)).not.toContain('preset');
    expect(calls.commandAdds.map((c) => c.name)).toContain('deepwork');

    await cleanup();
  }, 20_000);

  test('preset read declares only a confirmed location mismatch', async () => {
    const { ctx } = makeMockV2Context(projectDir);
    const elsewhere = path.join(fixtureRoot, 'other-worktree');
    // Genuine failures must still throw even when their message matches.
    const failure = new Error('Session preset session/location mismatch');
    ctx.session.get = async ({ sessionID }) => {
      if (sessionID === 'host-failure') throw failure;
      if (sessionID === 'unknown') return undefined;
      if (sessionID === 'wrong-id')
        return { id: 'another', directory: elsewhere };
      if (sessionID === 'unknown-location') return { id: sessionID };
      return {
        id: sessionID,
        location: {
          directory: [
            'wrong-location',
            'moved-child',
            'unverified-child',
          ].includes(sessionID)
            ? elsewhere
            : projectDir,
        },
        parentID:
          sessionID === 'moved-child'
            ? 'parent'
            : sessionID === 'unverified-child'
              ? 'host-failure'
              : undefined,
      };
    };
    let handlers: V2SessionPresetRpcHandlers | undefined;
    const get = jest.fn(async (key: string) => {
      if (key.endsWith('/kv-failure')) throw failure;
      return undefined;
    });
    const cleanup = await createV2Setup()({
      ...ctx,
      rpc: {
        register: async (contract, registered) => {
          expect(
            contract.methods.read.errors.session_location_mismatch.parse(null),
          ).toBeNull();
          handlers = registered;
          return { dispose() {} };
        },
      },
      storage: {
        get,
        set: async () => {},
        remove: async () => {},
        scan: async () => ({ entries: [] }),
      },
    });
    try {
      if (!handlers) throw new Error('Preset RPC not registered');
      const { read: readPreset } = handlers;
      const signal = new AbortController().signal;
      const error = jest.fn(
        (type: 'session_location_mismatch', message: string, data: null) => ({
          type,
          message,
          data,
        }),
      );
      const read = (sessionID: string) =>
        readPreset({ sessionID }, { signal, error });
      expect(await read('wrong-location')).toEqual({
        type: 'session_location_mismatch',
        message: failure.message,
        data: null,
      });
      expect(get).not.toHaveBeenCalledWith('session-preset/v1/wrong-location');
      expect(await read('moved-child')).toMatchObject({ status: 'unbound' });
      for (const id of [
        'unknown',
        'wrong-id',
        'unknown-location',
        'unverified-child',
      ]) {
        await expect(read(id)).rejects.toThrow(failure.message);
      }
      await expect(read('host-failure')).rejects.toBe(failure);
      await expect(read('kv-failure')).rejects.toBe(failure);
      await expect(
        handlers.apply(
          { sessionID: 'wrong-location', presetName: 'ignored' },
          { signal },
        ),
      ).rejects.toThrow(failure.message);
      expect(error).toHaveBeenCalledTimes(1);
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('reduced ctx (no agent.transform) skips gracefully', async () => {
    const cleanup = await createV2Setup()({} as never);
    expect(typeof cleanup).toBe('function');
    await expect(cleanup()).resolves.toBeUndefined();
  }, 20_000);

  test('skips gracefully when OH_MY_OPENCODE_SLIM_DISABLE is set', async () => {
    process.env.OH_MY_OPENCODE_SLIM_DISABLE = '1';
    try {
      const { ctx, calls } = makeMockV2Context(projectDir);
      const cleanup = await createV2Setup()(ctx);
      await cleanup();
      expect(calls.agentTransformCount).toBe(0);
      expect(calls.toolAdds.length).toBe(0);
      expect(calls.commandAdds.length).toBe(0);
      expect(calls.skillAdds.length).toBe(0);
    } finally {
      delete process.env.OH_MY_OPENCODE_SLIM_DISABLE;
    }
  }, 20_000);

  test('retired generations reject late agent transform callbacks', async () => {
    const { ctx } = makeMockV2Context(projectDir);
    let deferred: ((draft: unknown) => void) | undefined;
    const agent = ctx.agent as unknown as {
      transform: (callback: (draft: unknown) => void) => Promise<{
        dispose: () => void;
      }>;
    };
    agent.transform = async (callback) => {
      deferred = callback;
      return { dispose: () => {} };
    };
    const cleanup = await createV2Setup()(ctx);
    await cleanup();
    expect(() => deferred?.({ list: () => [] })).toThrow('retired');
  }, 20_000);

  test('agent transform replay reuses the first finalized model and native policy', async () => {
    const { ctx } = makeMockV2Context(projectDir);
    const projectedModels: Array<Record<string, unknown> | undefined> = [];
    const projectedRequests: Array<Record<string, unknown> | undefined> = [];
    const projectedPermissions: Array<Record<string, unknown>[] | undefined> =
      [];
    const nativePermissions: Array<Record<string, unknown>[]> = [];
    const updatedAgents: string[] = [];
    const agent = ctx.agent as unknown as {
      transform: (callback: (draft: unknown) => void) => Promise<{
        dispose: () => void;
      }>;
    };
    agent.transform = async (callback) => {
      for (const providerID of ['host-first', 'host-replay']) {
        const permissions = [
          {
            action: 'read',
            resource: '*',
            effect: providerID === 'host-first' ? 'allow' : 'deny',
          },
        ];
        nativePermissions.push(permissions);
        const native = {
          id: 'orchestrator',
          mode: 'primary',
          model: { providerID, id: 'model' },
          request: {
            settings: { temperature: 0.25, topP: 0.8 },
            headers: { 'x-native': 'preserve' },
            body: { hostSetting: true },
          },
          permissions,
          untouchedByPlugin: 'foreign',
        };
        const foreign = {
          id: 'foreign-agent',
          mode: 'primary',
          permissions: [],
        };
        callback({
          list: () => [{ id: 'orchestrator' }, foreign],
          get: (id: string) => (id === 'orchestrator' ? native : foreign),
          default: () => {},
          update: (
            id: string,
            project: (draft: Record<string, unknown>) => void,
          ) => {
            const draft: Record<string, unknown> = { ...native };
            project(draft);
            updatedAgents.push(id);
            if (id === 'orchestrator') {
              projectedModels.push(
                draft.model as Record<string, unknown> | undefined,
              );
              projectedRequests.push(
                draft.request as Record<string, unknown> | undefined,
              );
              projectedPermissions.push(
                draft.permissions as Record<string, unknown>[] | undefined,
              );
            }
          },
          remove: () => {},
        });
      }
      return { dispose: () => {} };
    };

    const cleanup = await createV2Setup()(ctx);
    try {
      expect(projectedModels.length).toBeGreaterThan(1);
      expect(
        projectedModels.every((model) => model?.providerID === 'host-first'),
      ).toBe(true);
      expect(nativePermissions[1]?.[0]?.effect).toBe('deny');
      expect(
        projectedPermissions.every(
          (permissions) => permissions?.at(-1)?.effect === 'allow',
        ),
      ).toBe(true);
      expect(projectedRequests).toHaveLength(projectedModels.length);
      for (const request of projectedRequests) {
        expect(request).toMatchObject({
          settings: { temperature: 0.25, topP: 0.8 },
          headers: { 'x-native': 'preserve' },
          body: { hostSetting: true },
        });
      }
      expect(updatedAgents).not.toContain('foreign-agent');
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('late malformed agent transform fails readiness without escaping callback', async () => {
    const { ctx, calls } = makeMockV2Context(projectDir);
    let deferred: ((draft: unknown) => void) | undefined;
    const agent = ctx.agent as unknown as {
      transform: (callback: (draft: unknown) => void) => Promise<{
        dispose: () => void;
      }>;
      list: () => Promise<unknown[]>;
    };
    agent.transform = async (callback) => {
      deferred = callback;
      return {
        dispose: () => calls.disposed.push('malformed-agent-transform'),
      };
    };
    agent.list = async () => {
      deferred?.({
        list: () => [{ id: 'explorer' }],
        get: () => ({ id: 'explorer', mode: 'subagent', permissions: 'nope' }),
      });
      return [];
    };

    const cleanup = await createV2Setup()(ctx);
    try {
      const prompt = calls.promptHookCb?.({
        sessionID: 'ses_malformed_agent',
        messageID: 'msg_malformed_agent',
        prompt: { text: 'prompt waits for agent readiness' },
      });
      expect(deferred).toBeFunction();
      expect(() =>
        deferred?.({
          list: () => [{ id: 'explorer' }],
          get: () => ({
            id: 'explorer',
            mode: 'subagent',
            permissions: 'nope',
          }),
        }),
      ).not.toThrow();
      const promptError = await prompt?.then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(promptError).toMatchObject({
        message: 'Agent permission snapshot finalization failed',
        cause: expect.objectContaining({
          message:
            "Native agent 'explorer' exposed a malformed permissions field",
        }),
      });
    } finally {
      await cleanup();
    }
    expect(calls.disposed).toContain('malformed-agent-transform');
  }, 20_000);

  test('native role overrides and inherited permissions stay authoritative without child writes', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        backgroundJobs: { mode: 'off' },
        marketplace: { enabled: false },
        agents: { explorer: { displayName: 'Wayfinder' } },
      }),
    );
    const { ctx, calls, events } = makeMockV2Context(projectDir);
    const writes: unknown[] = [];
    ctx.session.update = async (input) => {
      writes.push(input);
    };
    const inherited = [
      { action: 'read', resource: 'private/*', effect: 'deny' },
    ] as const;
    ctx.session.get = async ({ sessionID }) => ({
      id: sessionID,
      parentID: 'parent',
      agent: sessionID,
      permissions: inherited,
      directory: projectDir,
    });
    const cleanup = await createV2Setup()(ctx);
    try {
      for (const name of ['explorer', 'Wayfinder', 'fixer']) {
        const draft = calls.agentDrafts.get(name);
        if (!draft) throw new Error('Missing registered agent');
        const rules = draft.permissions as V2PermissionRule[];
        // ConfigAgentPlugin appends global, then agent-specific rules after Slim.
        rules.push(
          { action: '*', resource: '*', effect: 'allow' },
          { action: 'subagent', resource: '*', effect: 'deny' },
          { action: 'subagent', resource: 'oracle', effect: 'allow' },
          { action: 'gh_grep_*', resource: '*', effect: 'deny' },
          { action: 'skill', resource: 'review', effect: 'ask' },
        );
        events.push({
          type: 'session.created',
          data: { sessionID: name, parentID: 'parent', agent: name },
        });
        await calls.promptHookCb?.({
          sessionID: name,
          messageID: `msg-${name}`,
          prompt: { text: 'Review' },
        });
        expect(writes).toEqual([]);
        const policy = compilePermissionPolicy({
          baselineRules: rules,
          hostRules: inherited,
        });
        expect(policy.decide('subagent', 'oracle')).toBe('allow');
        expect(policy.decide('subagent', 'other')).toBe('deny');
        expect(policy.decide('gh_grep_search', '*')).toBe('deny');
        expect(policy.decide('skill', 'review')).toBe('ask');
        expect(policy.decide('read', 'private/key')).toBe('deny');
      }
    } finally {
      await cleanup();
    }
  });

  test('#1374 an agent pass that ran before the MCP snapshot is rebuilt so host config rules reach plugin agents', async () => {
    const { ctx } = makeMockV2Context(projectDir);
    const globalRules: V2PermissionRule[] = [
      {
        action: 'external_directory',
        resource: '/approved/*',
        effect: 'allow',
      },
    ];
    let pluginAgentTransform: ((draft: unknown) => void) | undefined;
    let pluginMcpTransform: ((draft: unknown) => void) | undefined;
    let agents = new Map<string, Record<string, unknown>>();
    let reloads = 0;
    // Host State semantics: every read rebuilds a fresh candidate by running
    // transforms in order; the host config transform (internal post plugin)
    // appends global rules to every agent present at that point.
    const rebuild = () => {
      const next = new Map<string, Record<string, unknown>>([
        ['build', { id: 'build', permissions: [] }],
      ]);
      const editor = {
        list: () => [...next.values()],
        get: (id: string) => next.get(id),
        update: (
          id: string,
          mutate: (agent: Record<string, unknown>) => void,
        ) => {
          const agent = next.get(id) ?? { id, permissions: [] };
          mutate(agent);
          next.set(id, agent);
        },
        default: () => {},
        remove: (id: string) => next.delete(id),
      };
      pluginAgentTransform?.(editor);
      for (const agent of editor.list()) {
        (agent.permissions as V2PermissionRule[]).push(...globalRules);
      }
      agents = next;
    };
    ctx.agent.transform = async (callback) => {
      pluginAgentTransform = callback as (draft: unknown) => void;
      return { dispose: () => {} };
    };
    ctx.agent.reload = async () => {
      reloads += 1;
      rebuild();
    };
    ctx.agent.list = async () => [...agents.values()] as never;
    (
      ctx.mcp as unknown as {
        transform: (callback: (draft: unknown) => void) => Promise<{
          dispose: () => void;
        }>;
      }
    ).transform = async (callback) => {
      pluginMcpTransform = callback;
      return { dispose: () => {} };
    };

    const cleanup = await createV2Setup()(ctx);
    try {
      // The agent pass runs before the MCP inventory is known.
      rebuild();
      expect(agents.has('explorer')).toBe(false);
      pluginMcpTransform?.({
        list: () => [],
        get: () => undefined,
        set: () => {},
        update: () => {},
        remove: () => {},
      });
      await settlePump();

      expect(reloads).toBe(1);
      const explorer = agents.get('explorer');
      expect(explorer).toBeDefined();
      expect(
        compilePermissionPolicy({
          baselineRules: explorer?.permissions as V2PermissionRule[],
          hostRules: [],
        }).decide('external_directory', '/approved/report.txt'),
      ).toBe('allow');
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('#1582 removes host built-in subagents so slim agents own delegation', async () => {
    // The draft starts populated (like the host registry) and `remove`
    // mutates it: the test proves the post-transform state, not just the
    // calls — removal placement before the native snapshot matters.
    const registry = new Map<string, Record<string, unknown>>([
      ['build', { id: 'build', permissions: [] }],
      ['general', { id: 'general', mode: 'subagent', permissions: [] }],
      ['explore', { id: 'explore', mode: 'subagent', permissions: [] }],
    ]);
    const { ctx, calls } = makeMockV2Context(projectDir);
    ctx.agent.transform = async (cb) => {
      cb({
        list: () => [...registry.values()],
        get: (id: string) => registry.get(id),
        default: () => {},
        update: () => {},
        remove: (id: string) => {
          calls.agentRemoves.push(id);
          registry.delete(id);
        },
      });
      return { dispose: () => {} };
    };
    const cleanup = await createV2Setup()(ctx);
    try {
      expect([...registry.keys()].sort()).toEqual(['build']);
      expect(calls.agentRemoves).toEqual(['general', 'explore']);
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('#1582 removal replays across rebuild passes', async () => {
    // Host rebuild semantics re-run the registered transform per pass; the
    // removal must stay idempotent and never drift to non-targets. The
    // draft is populated and remove() mutates it, so replay cannot double-
    // remove or leave a built-in behind.
    const registry = new Map<string, Record<string, unknown>>([
      ['build', { id: 'build', permissions: [] }],
      ['general', { id: 'general', mode: 'subagent', permissions: [] }],
      ['explore', { id: 'explore', mode: 'subagent', permissions: [] }],
    ]);
    const makeDraft = () => ({
      list: () => [...registry.values()],
      get: (id: string) => registry.get(id),
      default: () => {},
      update: () => {},
      remove: (id: string) => {
        calls.agentRemoves.push(id);
        registry.delete(id);
      },
    });
    let pluginAgentTransform: ((draft: unknown) => void) | undefined;
    const { ctx, calls } = makeMockV2Context(projectDir);
    const originalTransform = ctx.agent.transform;
    ctx.agent.transform = async (cb) => {
      pluginAgentTransform = cb;
      return originalTransform(cb);
    };
    const cleanup = await createV2Setup()(ctx);
    try {
      pluginAgentTransform?.(makeDraft());
      pluginAgentTransform?.(makeDraft());
      // Setup pass + two manual replay passes, each removing both targets.
      expect(calls.agentRemoves).toEqual([
        'general',
        'explore',
        'general',
        'explore',
        'general',
        'explore',
      ]);
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('#1582 keeps a host-declared built-in agent and removes the rest', async () => {
    // A host declaration owns the key: general survives, explore is still
    // removed. An installer-style self-disabling entry would not protect.
    await Bun.write(
      path.join(projectDir, '.opencode', 'opencode.json'),
      JSON.stringify({ agents: { general: { model: 'x/y' } } }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);
    try {
      expect(calls.agentRemoves).toEqual(['explore']);
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('native agents without a permissions field register normally', async () => {
    const { ctx } = makeMockV2Context(projectDir);
    let updateCalled = false;
    const agent = ctx.agent as unknown as {
      transform: (callback: (draft: unknown) => void) => Promise<{
        dispose: () => void;
      }>;
      list: () => Promise<unknown[]>;
    };
    agent.transform = async (callback) => {
      callback({
        list: () => [{ id: 'build' }],
        get: () => ({ id: 'build', mode: 'primary' }),
        update: (_name: string, mutate: (agent: unknown) => void) => {
          updateCalled = true;
          mutate({});
        },
        default: () => {},
        remove: () => {},
      });
      return { dispose: () => {} };
    };
    agent.list = async () => [];

    const cleanup = await createV2Setup()(ctx);
    expect(typeof cleanup).toBe('function');
    expect(updateCalled).toBe(true);
    await cleanup();
  }, 20_000);

  test('v2 draft registration applies display-name model and ordered policy overrides', async () => {
    await mkdir(path.join(projectDir, '.opencode'), { recursive: true });
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        agents: {
          explorer: {
            displayName: 'Scout',
          },
        },
      }),
    );
    const { ctx } = makeMockV2Context(projectDir);
    const registered = new Map<string, Record<string, unknown>>();
    const visibleRules = [
      { action: 'skill', resource: '*', effect: 'allow' },
      { action: 'skill', resource: 'review-tools', effect: 'deny' },
      { action: 'context7_*', resource: '*', effect: 'deny' },
    ];
    const canonicalRules = [
      { action: 'context7_*', resource: '*', effect: 'allow' },
    ];
    const nativeAgents: Record<string, Record<string, unknown>> = {
      explorer: {
        id: 'explorer',
        mode: 'subagent',
        model: { providerID: 'canonical', id: 'canonical-model' },
        permissions: canonicalRules,
      },
      Scout: {
        id: 'Scout',
        mode: 'subagent',
        model: { providerID: 'visible', id: 'visible-model' },
        permissions: visibleRules,
      },
    };
    const agent = ctx.agent as unknown as {
      transform: (callback: (draft: unknown) => void) => Promise<{
        dispose: () => void;
      }>;
    };
    agent.transform = async (callback) => {
      callback({
        list: () => Object.keys(nativeAgents).map((id) => ({ id })),
        get: (id: string) => nativeAgents[id],
        default: () => {},
        update: (
          id: string,
          project: (draft: Record<string, unknown>) => void,
        ) => {
          const draft = { ...nativeAgents[id] };
          project(draft);
          registered.set(id, draft);
        },
        remove: () => {},
      });
      return { dispose: () => {} };
    };

    const cleanup = await createV2Setup()(ctx);
    try {
      const visible = registered.get('Scout');
      const canonical = registered.get('explorer');
      expect(visible?.model).toEqual({
        providerID: 'visible',
        id: 'visible-model',
      });
      expect(visible?.permissions).toEqual(
        expect.arrayContaining(visibleRules),
      );
      expect(canonical?.model).toEqual({
        providerID: 'canonical',
        id: 'canonical-model',
      });
      expect(canonical?.permissions).not.toEqual(
        expect.arrayContaining(visibleRules),
      );
      const visibleMcpRules = (
        (visible?.permissions ?? []) as Array<Record<string, unknown>>
      ).filter((rule) => rule.action === 'context7_*');
      const canonicalMcpRules = (
        (canonical?.permissions ?? []) as Array<Record<string, unknown>>
      ).filter((rule) => rule.action === 'context7_*');
      expect(visibleMcpRules.at(-1)?.effect).toBe('deny');
      expect(canonicalMcpRules.at(-1)?.effect).toBe('allow');
      const visiblePolicy = compilePermissionPolicy({
        baselineRules: (visible?.permissions ?? []) as V2PermissionRule[],
        hostRules: [],
      });
      const canonicalPolicy = compilePermissionPolicy({
        baselineRules: (canonical?.permissions ?? []) as V2PermissionRule[],
        hostRules: [],
      });
      expect(visiblePolicy.decide('context7_query', '*')).toBe('deny');
      expect(canonicalPolicy.decide('context7_query', '*')).toBe('allow');
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('v2 clears inherited session models and variants from visible agent drafts', async () => {
    await mkdir(path.join(projectDir, '.opencode'), { recursive: true });
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        agents: {
          explorer: { displayName: 'Scout', inheritModelFrom: 'session' },
        },
      }),
    );
    const { ctx } = makeMockV2Context(projectDir);
    const registered = new Map<string, Record<string, unknown>>();
    const nativeAgents: Record<string, Record<string, unknown>> = {
      explorer: {
        id: 'explorer',
        mode: 'subagent',
        model: {
          providerID: 'host',
          id: 'canonical',
          variant: 'canonical-v',
        },
        permissions: [],
      },
      Scout: {
        id: 'Scout',
        mode: 'subagent',
        model: { providerID: 'host', id: 'visible', variant: 'visible-v' },
        permissions: [],
      },
    };
    const agent = ctx.agent as unknown as {
      transform: (callback: (draft: unknown) => void) => Promise<{
        dispose: () => void;
      }>;
    };
    agent.transform = async (callback) => {
      callback({
        list: () => Object.keys(nativeAgents).map((id) => ({ id })),
        get: (id: string) => nativeAgents[id],
        default: () => {},
        update: (
          id: string,
          project: (draft: Record<string, unknown>) => void,
        ) => {
          const draft = { ...nativeAgents[id] };
          project(draft);
          registered.set(id, draft);
        },
        remove: () => {},
      });
      return { dispose: () => {} };
    };

    const cleanup = await createV2Setup()(ctx);
    try {
      for (const name of ['explorer', 'Scout']) {
        expect(registered.get(name)).not.toHaveProperty('model');
        expect(registered.get(name)).not.toHaveProperty('variant');
      }
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('v2 defaults to the visible orchestrator and keeps canonical hidden', async () => {
    await mkdir(path.join(projectDir, '.opencode'), { recursive: true });
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        agents: { orchestrator: { displayName: 'Lead' } },
      }),
    );
    const { ctx } = makeMockV2Context(projectDir);
    const registered = new Map<string, Record<string, unknown>>();
    let defaultAgent: string | undefined;
    const nativeAgents: Record<string, Record<string, unknown>> = {
      orchestrator: {
        id: 'orchestrator',
        mode: 'primary',
        permissions: [],
      },
      Lead: {
        id: 'Lead',
        mode: 'primary',
        permissions: [],
      },
    };
    const agent = ctx.agent as unknown as {
      transform: (callback: (draft: unknown) => void) => Promise<{
        dispose: () => void;
      }>;
    };
    agent.transform = async (callback) => {
      callback({
        list: () => Object.keys(nativeAgents).map((id) => ({ id })),
        get: (id: string) => nativeAgents[id],
        default: (id: string) => {
          defaultAgent = id;
        },
        update: (
          id: string,
          project: (draft: Record<string, unknown>) => void,
        ) => {
          const draft = { ...nativeAgents[id] };
          project(draft);
          registered.set(id, draft);
        },
        remove: () => {},
      });
      return { dispose: () => {} };
    };

    const cleanup = await createV2Setup()(ctx);
    try {
      expect(defaultAgent).toBe('Lead');
      expect(registered.get('orchestrator')?.hidden).toBe(true);
      expect(registered.get('Lead')?.hidden).toBe(false);
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('v2 leaves the host default agent unchanged when disabled', async () => {
    await mkdir(path.join(projectDir, '.opencode'), { recursive: true });
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({ companion: { enabled: false }, setDefaultAgent: false }),
    );
    const { ctx } = makeMockV2Context(projectDir);
    let defaultAgent = 'build';
    ctx.agent.transform = async (callback) => {
      callback({
        list: () => [],
        get: () => undefined,
        default: (id) => {
          defaultAgent = id ?? '';
        },
        update: (_id, update) => update({}),
        remove: () => {},
      });
      return { dispose: () => {} };
    };
    const cleanup = await createV2Setup()(ctx);
    try {
      expect(defaultAgent).toBe('build');
    } finally {
      await cleanup();
    }
  });

  test('tracks child agent switches without reusing another agent profile', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        agents: {
          explorer: { model: 'openai/gpt-5.2', variant: 'high' },
          fixer: { model: 'openai/gpt-5.2', variant: 'high' },
        },
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    const model = { providerID: 'openai', id: 'gpt-5.2', variant: 'high' };
    const frozen = {
      presetName: 'frozen',
      fallbackEnabled: false,
      profiles: {
        explorer: {
          model,
          temperature: 0.1,
          sidebarModel: 'openai/gpt-5.2',
        },
        fixer: {
          model: { ...model, id: 'team-gpt-5.2' },
          temperature: 0.8,
          providerOptions: { reasoningEffort: 'low', serviceTier: 'priority' },
          sidebarModel: 'openai/gpt-5.2',
        },
      },
      chains: {},
      inheritance: {},
    };
    await ctx.storage?.set('session-preset/v1/child', {
      schemaVersion: 1,
      parentID: 'root',
      execution: frozen,
      bundle: {
        ...frozen,
        profiles: {
          ...frozen.profiles,
          fixer: { ...frozen.profiles.fixer, temperature: 0.2 },
        },
      },
      explicitModel: false,
    });
    let agent = 'explorer';
    const switches: unknown[] = [];
    ctx.session.get = async ({ sessionID }) => ({
      id: sessionID,
      directory: projectDir,
      ...(sessionID === 'child' ? { parentID: 'root', agent, model } : {}),
    });
    Object.assign(ctx.session, {
      switchModel: async (input: unknown) => switches.push(input),
    });
    Object.assign(ctx, {
      model: {
        list: async () => ({
          data: [
            {
              providerID: model.providerID,
              id: model.id,
              variants: [{ id: 'high', settings: { reasoningEffort: 'high' } }],
            },
          ],
        }),
      },
    });
    const cleanup = await createV2Setup()(ctx);
    try {
      const admit = () =>
        calls.promptHookCb?.({
          sessionID: 'child',
          messageID: 'message',
          prompt: { text: 'hello' },
        });
      const context = (currentAgent: string) => ({
        sessionID: 'child',
        agent: currentAgent,
        model: { ...model },
        options: { maxTokens: 32000 },
        system: [],
        messages: [],
        tools: {},
      });

      await admit();
      expect(switches).toEqual([{ sessionID: 'child', model }]);
      const explorer = context('explorer');
      await calls.contextHookCb?.(explorer);
      expect(explorer.options).toEqual({ maxTokens: 32000, temperature: 0.1 });

      agent = 'fixer';
      const fixer = context(agent);
      await calls.contextHookCb?.(fixer);
      expect(fixer.options).toEqual({
        maxTokens: 32000,
        temperature: 0.8,
        serviceTier: 'priority',
      });
      expect(fixer.model).toEqual(model);
      await admit();
      expect(switches).toEqual([{ sessionID: 'child', model }]);
      const admittedFixer = context(agent);
      await calls.contextHookCb?.(admittedFixer);
      expect(admittedFixer.options).toEqual(fixer.options);

      agent = 'build';
      const foreign = context(agent);
      await calls.contextHookCb?.(foreign);
      expect(foreign.options).toEqual({ maxTokens: 32000 });
      await admit();
      await calls.contextHookCb?.(foreign);
      expect(foreign.options).toEqual({ maxTokens: 32000 });

      agent = 'explorer';
      await admit();
      const resumed = context(agent);
      await calls.contextHookCb?.(resumed);
      expect(resumed.options).toEqual({ maxTokens: 32000, temperature: 0.1 });
    } finally {
      await cleanup();
    }
  });

  test('a child request preserves the explicitly selected variant settings', async () => {
    await mkdir(path.join(projectDir, '.opencode'), { recursive: true });
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        preset: 'team',
        presets: {
          team: {
            explorer: {
              model: 'openai/gpt-5.2',
              variant: 'low',
              temperature: 0.1,
              options: { reasoningEffort: 'low', serviceTier: 'priority' },
            },
          },
        },
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    ctx.session.get = async ({ sessionID }) => ({
      id: sessionID,
      directory: projectDir,
      ...(sessionID === 'child'
        ? {
            parentID: 'root',
            agent: 'explorer',
            model: { providerID: 'openai', id: 'gpt-5.2', variant: 'high' },
          }
        : { agent: 'orchestrator' }),
    });
    Object.assign(ctx, {
      model: {
        list: async () => ({
          data: [
            {
              providerID: 'openai',
              id: 'gpt-5.2',
              variants: [{ id: 'high', settings: { reasoningEffort: 'high' } }],
            },
          ],
        }),
      },
    });
    const cleanup = await createV2Setup()(ctx);
    try {
      await calls.promptHookCb?.({
        sessionID: 'child',
        messageID: 'message',
        prompt: { text: 'hello' },
      });
      const event = {
        sessionID: 'child',
        agent: 'explorer',
        model: { providerID: 'openai', id: 'gpt-5.2', variant: 'high' },
        options: { maxTokens: 32000 },
        system: [],
        messages: [],
        tools: {},
      };
      await calls.contextHookCb?.(event);
      expect(event.options).toEqual({
        maxTokens: 32000,
        temperature: 0.1,
        serviceTier: 'priority',
      });
    } finally {
      await cleanup();
    }
  });

  test('v2 Orchestrator requests receive startup inference settings', async () => {
    await mkdir(path.join(projectDir, '.opencode'), { recursive: true });
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        preset: 'team',
        presets: {
          team: {
            orchestrator: {
              temperature: 0.25,
              options: {
                reasoningEffort: 'high',
                serviceTier: 'priority',
                include: ['agent-setting'],
                thinking: { type: 'enabled', budgetTokens: 4096 },
              },
            },
          },
        },
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    Object.assign(ctx, {
      model: {
        list: async () => ({
          data: [
            {
              id: 'gpt-6',
              modelID: 'gpt-6-api',
              providerID: 'openai',
              name: 'GPT-6',
              capabilities: { tools: true, input: ['text'], output: ['text'] },
              variants: [
                {
                  id: 'low',
                  settings: {
                    reasoningEffort: 'low',
                    include: ['reasoning.encrypted_content'],
                    temperature: 0.9,
                    thinking: { budgetTokens: 1024, display: 'summarized' },
                  },
                },
              ],
              time: { released: 0 },
              cost: [],
              status: 'active',
              enabled: true,
              limit: { context: 100000, output: 4096 },
            },
            {
              id: 'anthropic.claude-sonnet-4-6',
              modelID: 'anthropic.claude-sonnet-4-6',
              providerID: 'amazon-bedrock',
              name: 'Claude Sonnet',
              capabilities: { tools: true, input: ['text'], output: ['text'] },
              variants: [
                {
                  id: 'low',
                  body: {
                    additionalModelRequestFields: {
                      output_config: { effort: 'low' },
                    },
                  },
                },
              ],
              time: { released: 0 },
              cost: [],
              status: 'active',
              enabled: true,
              limit: { context: 100000, output: 4096 },
            },
          ],
        }),
      },
    });
    const cleanup = await createV2Setup()(ctx);
    try {
      const event = {
        sessionID: 'root-orchestrator',
        agent: 'orchestrator',
        model: { providerID: 'openai', id: 'gpt-6' },
        options: { maxTokens: 2048 },
        system: [],
        messages: [],
        tools: {},
      };
      await calls.contextHookCb?.(event);
      expect(event.options).toEqual({
        maxTokens: 2048,
        temperature: 0.25,
        reasoningEffort: 'high',
        serviceTier: 'priority',
        include: ['agent-setting'],
        thinking: { type: 'enabled', budgetTokens: 4096 },
      });
      const variantEvent = {
        sessionID: 'root-orchestrator-low',
        agent: 'orchestrator',
        model: { providerID: 'openai', id: 'gpt-6', variant: 'low' },
        options: { maxTokens: 2048 },
        system: [],
        messages: [],
        tools: {},
      };
      await calls.contextHookCb?.(variantEvent);
      expect(variantEvent.options).toEqual({
        maxTokens: 2048,
        temperature: 0.25,
        serviceTier: 'priority',
        thinking: { type: 'enabled' },
      });
      const bodyOnlyVariantEvent = {
        sessionID: 'root-orchestrator-bedrock-low',
        agent: 'orchestrator',
        model: {
          providerID: 'amazon-bedrock',
          id: 'anthropic.claude-sonnet-4-6',
          variant: 'low',
        },
        options: { maxTokens: 2048 },
        system: [],
        messages: [],
        tools: {},
      };
      await calls.contextHookCb?.(bodyOnlyVariantEvent);
      expect(bodyOnlyVariantEvent.options).toEqual({
        maxTokens: 2048,
        temperature: 0.25,
        reasoningEffort: 'high',
        serviceTier: 'priority',
        include: ['agent-setting'],
        thinking: { type: 'enabled', budgetTokens: 4096 },
      });
      await flushLoggerForTesting();
      expect(readPluginLog()).not.toContain('[v2] primary options omitted');
      Object.assign(ctx, {
        model: {
          list: async () => {
            throw new Error('catalog unavailable');
          },
        },
      });
      const unavailableVariantEvent = {
        sessionID: 'root-orchestrator-low-unavailable',
        agent: 'orchestrator',
        model: { providerID: 'openai', id: 'gpt-6', variant: 'low' },
        options: {
          maxTokens: 2048,
          reasoningEffort: 'native',
          serviceTier: 'native',
          temperature: 0.8,
        },
        system: [],
        messages: [],
        tools: {},
      };
      await calls.contextHookCb?.(unavailableVariantEvent);
      expect(unavailableVariantEvent.options).toEqual({
        maxTokens: 2048,
        reasoningEffort: 'native',
        serviceTier: 'native',
        temperature: 0.25,
      });
      await flushLoggerForTesting();
      expect(readPluginLog()).toContain('[v2] primary options omitted');
      expect(readPluginLog()).toContain('catalog unavailable');
      const foreign = {
        sessionID: 'root-build',
        agent: 'build',
        model: { providerID: 'openai', id: 'gpt-6' },
        options: { maxTokens: 2048 },
        system: [],
        messages: [],
        tools: {},
      };
      await calls.contextHookCb?.(foreign);
      expect(foreign.options).toEqual({ maxTokens: 2048 });
    } finally {
      await cleanup();
    }
  });

  test('host-only MCP namespaces are denied at registration without child replay', async () => {
    const { ctx, events, calls } = makeMockV2Context(projectDir);
    const setupCtx = ctx as unknown as {
      mcp: {
        transform: (callback: (draft: unknown) => void) => Promise<{
          dispose: () => void;
        }>;
      };
      agent: {
        transform: (callback: (draft: unknown) => void) => Promise<{
          dispose: () => void;
        }>;
      };
      session: {
        update: (input: {
          sessionID: string;
          permissions: Array<Record<string, unknown>>;
        }) => Promise<void>;
      };
    };
    let registeredRules: Array<Record<string, unknown>> = [];
    const childUpdates: Array<{
      sessionID: string;
      permissions: Array<Record<string, unknown>>;
    }> = [];
    setupCtx.mcp.transform = async (callback) => {
      callback({
        list: () => [['host-only', { type: 'local' }]],
        get: (name: string) =>
          name === 'host-only' ? { type: 'local' } : undefined,
        set: (name: string, config: Record<string, unknown>) => {
          calls.mcpSets.push({ name, config });
        },
        update: () => {},
        remove: () => {},
      });
      return { dispose: () => {} };
    };
    setupCtx.agent.transform = async (callback) => {
      callback({
        list: () => [],
        get: () => undefined,
        default: () => {},
        update: (
          name: string,
          project: (agent: Record<string, unknown>) => void,
        ) => {
          const agent: Record<string, unknown> = {};
          project(agent);
          if (name === 'explorer') {
            registeredRules = agent.permissions as Array<
              Record<string, unknown>
            >;
          }
        },
        remove: () => {},
      });
      return { dispose: () => {} };
    };
    setupCtx.session.update = async (input) => {
      childUpdates.push(input);
    };

    const cleanup = await createV2Setup()(ctx);
    try {
      events.push({
        type: 'session.created',
        data: {
          sessionID: 'ses_host_mcp_child',
          parentID: 'ses_parent',
          agent: 'explorer',
        },
      });
      await calls.promptHookCb?.({
        sessionID: 'ses_host_mcp_child',
        messageID: 'msg_native',
        prompt: { text: 'work' },
      });
      expect(registeredRules).toContainEqual(
        expect.objectContaining({ action: 'host-only_*', effect: 'deny' }),
      );
      expect(childUpdates).toHaveLength(0);
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('checks native and bundled skill ids before model requests and reports unverifiable status', async () => {
    new MarketplaceStore({ pluginVersion: '2.2.25' }).install({
      manifest: {
        schemaVersion: 2,
        id: 'team/skills',
        version: '1.0.0',
        displayName: 'Skill user',
        description: 'Skill dependency fixture',
        agentName: 'skill-user',
        prompt: 'Use the requested skills.',
        skills: ['reviewer', 'deepwork'],
        mcps: [],
        tools: ['read'],
        author: { name: 'Test' },
        tags: [],
        license: 'MIT',
        compatibility: { plugin: '>=2.0.0' },
        model: { source: 'explicit', candidates: ['provider/model'] },
        routing: {
          description: 'Skill user',
          when: 'Testing skills',
          keywords: ['skills'],
        },
      } as never,
    });
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        disabled_hooks: ['chat-headers'],
        backgroundJobs: { mode: 'off' },
        preset: 'marketplace-test',
        presets: {
          'marketplace-test': { marketplace: { agents: ['team/skills'] } },
        },
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    const session = {
      id: 'ses_skill_dependency',
      parentID: 'ses_parent',
      directory: projectDir,
      agent: 'skill-user',
    };
    ctx.session.get = async ({ sessionID }) =>
      sessionID === session.id
        ? session
        : { id: sessionID, directory: projectDir, agent: 'orchestrator' };
    ctx.session.update = async (input) => Object.assign(session, input);
    let skillReads = 0;
    let mcpReads = 0;
    (ctx.mcp as unknown as { list: () => Promise<unknown> }).list =
      async () => {
        mcpReads++;
        throw new Error(
          'mcp.list must not be required for skill-only packages',
        );
      };
    let inventory:
      | Array<{
          id: string;
          name: string;
          path: string;
          content: string;
        }>
      | undefined = [
      {
        id: 'reviewer',
        name: 'Reviewer display name',
        path: '/skills/reviewer.md',
        content: 'Review.',
      },
    ];
    let includeBundled = true;
    (ctx.skill as unknown as { list: () => Promise<unknown> }).list =
      async () => {
        skillReads++;
        if (!inventory) throw new Error('inventory unavailable');
        return {
          data: [...inventory, ...(includeBundled ? calls.skillAdds : [])],
        };
      };

    const cleanup = await createV2Setup()(ctx);
    try {
      expect(skillReads).toBe(0);
      calls.rebuildSkills();
      expect(calls.skillAdds.map(({ id }) => id)).toContain('deepwork');
      await calls.activatePlugins();
      expect(calls.modelRequestHookCb).toBeDefined();
      await calls.promptHookCb?.({
        sessionID: session.id,
        messageID: 'msg_skill_dependency',
        prompt: { text: 'Use the package skills.' },
      });
      const request = {
        sessionID: session.id,
        agent: 'skill-user',
        model: { id: 'model', providerID: 'provider' },
        kind: 'primary',
        headers: {},
        body: {},
      };
      const unrelated = {
        ...request,
        sessionID: 'ses_resume',
        agent: 'orchestrator',
      };
      await calls.modelRequestHookCb?.(unrelated);
      expect(skillReads).toBe(0);
      await calls.modelRequestHookCb?.(request);
      expect(skillReads).toBe(1);
      expect(mcpReads).toBe(0);
      inventory = [];
      includeBundled = false;
      await expect(calls.modelRequestHookCb?.(request)).rejects.toThrow(
        'team/skills',
      );
      await calls.modelRequestHookCb?.(unrelated);
      expect(skillReads).toBe(2);
      expect(mcpReads).toBe(0);
      inventory = undefined;
      await expect(calls.modelRequestHookCb?.(request)).rejects.toThrow(
        'Could not verify the native skill inventory',
      );
      await calls.modelRequestHookCb?.(unrelated);
      const inspect = calls.toolAdds.find(
        (item) => item.name === 'marketplace_inspect',
      );
      expect(inspect).toBeDefined();
      const result = (await inspect?.execute(
        { action: 'status' },
        { sessionID: 'ses_resume', agent: 'orchestrator' },
      )) as { content: string };
      const status = JSON.parse(result.content);
      expect(status.reloadRequired).toBeNull();
      expect(status.diagnostics.join(' ')).toContain('verify');
    } finally {
      await cleanup();
    }
  });

  test('marketplace dependency checks isolate packages and ordinary agents', async () => {
    const store = new MarketplaceStore({ pluginVersion: '2.2.25' });
    for (const [id, agent, mcp] of [
      ['team/mcp-dependency', 'mcp-dependency-user', 'package-mcp'],
      ['team/healthy', 'healthy-user', 'healthy-mcp'],
    ]) {
      store.install({
        manifest: {
          schemaVersion: 2,
          id,
          version: '1.0.0',
          displayName: agent,
          description: 'MCP dependency fixture',
          agentName: agent,
          prompt: 'Use the required MCP.',
          skills: [],
          mcps: [mcp],
          tools: ['read'],
          author: { name: 'Test' },
          tags: [],
          license: 'MIT',
          compatibility: { plugin: '>=2.0.0' },
          model: { source: 'explicit', candidates: ['provider/model'] },
          routing: {
            description: agent,
            when: 'Testing MCP dependencies',
            keywords: ['mcp'],
          },
        } as never,
      });
    }
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        backgroundJobs: { mode: 'off' },
        disabled_hooks: ['chat-headers'],
        agents: {
          'mcp-dependency-user': { displayName: 'McpDependent' },
          'healthy-user': { displayName: 'HealthyPackage' },
        },
        preset: 'marketplace-mcp-test',
        presets: {
          'marketplace-mcp-test': {
            marketplace: { agents: ['team/mcp-dependency', 'team/healthy'] },
          },
        },
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir, true, {
      mcpInventory: [
        ['package-mcp', { type: 'local' }],
        ['healthy-mcp', { type: 'local' }],
      ],
    });
    const sessions = new Map<string, Record<string, unknown>>();
    ctx.session.get = async ({ sessionID }) => sessions.get(sessionID);
    ctx.session.update = async ({ sessionID, ...fields }) => {
      const session = sessions.get(sessionID);
      if (!session) throw new Error('Unknown session');
      Object.assign(session, fields);
    };
    let mcpReads = 0;
    let nativeInventory: Array<Record<string, unknown>> | undefined = [
      { name: 'package-mcp', status: { status: 'connected' } },
      { name: 'healthy-mcp', status: { status: 'connected' } },
    ];
    (ctx.mcp as unknown as { list: () => Promise<unknown> }).list =
      async () => {
        mcpReads++;
        if (!nativeInventory) throw new Error('inventory unavailable');
        return { data: nativeInventory };
      };
    const skillList = jest.fn(async () => {
      throw new Error('MCP-only packages must not read the skill inventory');
    });
    ctx.skill.list = skillList;

    const cleanup = await createV2Setup()(ctx);
    try {
      await calls.activatePlugins();
      const request = (agent: string) => ({
        sessionID: `ses_${agent}`,
        agent,
        model: { id: 'model', providerID: 'provider' },
        kind: 'primary',
        headers: {},
        body: {},
      });
      for (const agent of [
        'orchestrator',
        'foreign-agent',
        'mcp-dependency-user',
        'McpDependent',
        'healthy-user',
        'HealthyPackage',
      ]) {
        sessions.set(`ses_${agent}`, {
          id: `ses_${agent}`,
          directory: projectDir,
          ...(['orchestrator', 'foreign-agent'].includes(agent)
            ? {}
            : { parentID: 'ses_orchestrator' }),
          agent,
        });
        await calls.promptHookCb?.({
          sessionID: `ses_${agent}`,
          messageID: `msg_${agent}`,
          prompt: { text: 'Use this agent.' },
        });
        await calls.modelRequestHookCb?.(request(agent));
      }
      const initialMcpReads = mcpReads;
      expect(skillList).not.toHaveBeenCalled();

      for (const unavailable of [
        [{ name: 'package-mcp', status: { status: 'disabled' } }],
        [],
      ]) {
        nativeInventory = [{ name: 'healthy-mcp' }, ...unavailable];
        for (const agent of ['orchestrator', 'foreign-agent']) {
          for (const kind of ['primary', 'compaction', 'title', 'generate']) {
            const before = mcpReads;
            await calls.modelRequestHookCb?.({ ...request(agent), kind });
            expect(mcpReads).toBe(before);
          }
        }
        for (const agent of ['healthy-user', 'HealthyPackage']) {
          await calls.modelRequestHookCb?.(request(agent));
        }
        for (const agent of ['mcp-dependency-user', 'McpDependent']) {
          for (const kind of ['primary', 'compaction', 'title', 'generate']) {
            await expect(
              calls.modelRequestHookCb?.({ ...request(agent), kind }),
            ).rejects.toThrow('team/mcp-dependency: MCP package-mcp');
          }
        }
      }
      nativeInventory = undefined;
      await expect(
        calls.modelRequestHookCb?.(request('mcp-dependency-user')),
      ).rejects.toThrow('Could not verify the native MCP inventory');
      const before = mcpReads;
      await calls.modelRequestHookCb?.(request('orchestrator'));
      expect(mcpReads).toBe(before);

      nativeInventory = [{ name: 'package-mcp' }, { name: 'healthy-mcp' }];
      await calls.modelRequestHookCb?.(request('mcp-dependency-user'));
      expect(initialMcpReads).toBe(4);
      expect(skillList).not.toHaveBeenCalled();
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('publishes marketplace agents after the startup store lease is released', async () => {
    const store = new MarketplaceStore({ pluginVersion: '2.2.25' });
    store.install({
      manifest: {
        schemaVersion: 2,
        id: 'team/startup-busy',
        version: '1.0.0',
        displayName: 'Startup agent',
        description: 'Startup lease fixture',
        agentName: 'startup-busy-agent',
        prompt: 'Use the package capabilities.',
        skills: [],
        mcps: [],
        tools: ['read'],
        author: { name: 'Test' },
        tags: [],
        license: 'MIT',
        compatibility: { plugin: '>=2.0.0' },
        model: { source: 'explicit', candidates: ['provider/model'] },
        routing: {
          description: 'Startup agent',
          when: 'Testing startup',
          keywords: ['startup'],
        },
      } as never,
    });
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        disabled_hooks: ['chat-headers'],
        preset: 'marketplace-test',
        presets: {
          'marketplace-test': {
            marketplace: { agents: ['team/startup-busy'] },
          },
        },
      }),
    );

    const { ctx, calls } = makeMockV2Context(projectDir);
    ctx.session.update = async () => {};
    const transforms = new Set<Parameters<typeof ctx.agent.transform>[0]>();
    let roster = new Map<string, Record<string, unknown>>();
    const rebuild = () => {
      const agents = new Map<string, Record<string, unknown>>([
        ['build', { id: 'build', mode: 'primary', permissions: [] }],
      ]);
      const draft = {
        list: () => [...agents.values()],
        get: (id: string) => agents.get(id),
        default: () => {},
        update: (
          id: string,
          update: (agent: Record<string, unknown>) => void,
        ) => {
          const agent = agents.get(id) ?? { id, permissions: [] };
          update(agent);
          agents.set(id, agent);
        },
        remove: (id: string) => {
          agents.delete(id);
        },
      };
      for (const transform of transforms) transform(draft);
      roster = agents;
    };
    let resolveRebuild!: () => void;
    const rebuilt = new Promise<void>((resolve) => {
      resolveRebuild = resolve;
    });
    ctx.agent.transform = async (transform) => {
      transforms.add(transform);
      rebuild();
      return { dispose: () => transforms.delete(transform) };
    };
    ctx.agent.reload = async () => {
      rebuild();
      resolveRebuild();
    };

    let lease: ReturnType<typeof acquireMarketplaceLease> | undefined =
      acquireMarketplaceLease(store.paths);
    let cleanup: (() => Promise<void>) | undefined;
    try {
      cleanup = await createV2Setup()(ctx);
      expect(roster.has('startup-busy-agent')).toBe(false);
      expect(calls.modelRequestHookCb).toBeDefined();
      lease.release();
      lease = undefined;
      const request = calls.modelRequestHookCb?.({
        sessionID: 'ses_startup_busy',
        agent: 'orchestrator',
        model: { id: 'model', providerID: 'provider' },
        kind: 'primary',
        headers: {},
        body: {},
      });
      await Promise.all([rebuilt, request]);
      expect([...roster.keys()]).toContain('startup-busy-agent');
      expect([...roster.keys()]).toContain('orchestrator');
      await expect(request).resolves.toBeUndefined();
    } finally {
      lease?.release();
      await cleanup?.();
    }
  }, 10_000);

  test('reactivation publishes the roster and serves preset RPC before any prompt', async () => {
    new MarketplaceStore({ pluginVersion: '2.2.25' }).install({
      manifest: {
        schemaVersion: 2,
        id: 'team/reactivated',
        version: '1.0.0',
        displayName: 'Reactivated agent',
        description: 'Reactivation fixture',
        agentName: 'reactivated-agent',
        prompt: 'Use the package capabilities.',
        skills: [],
        mcps: [],
        tools: ['read'],
        author: { name: 'Test' },
        tags: [],
        license: 'MIT',
        compatibility: { plugin: '>=2.0.0' },
        model: { source: 'explicit', candidates: ['provider/model'] },
        routing: {
          description: 'Reactivated agent',
          when: 'Testing reactivation',
          keywords: ['reactivation'],
        },
      } as never,
    });
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        preset: 'marketplace-test',
        presets: {
          'marketplace-test': { marketplace: { agents: ['team/reactivated'] } },
        },
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    ctx.session.update = async () => {};
    let presetRpc:
      | {
          apply: (
            input: { sessionID: string; presetName: string },
            context: { signal: AbortSignal },
          ) => Promise<{ presetName: string }>;
        }
      | undefined;
    ctx.rpc = {
      register: async (contract, handlers) => {
        if (contract.id === 'oh-my-opencode-slim.session-preset.v1') {
          presetRpc = handlers as typeof presetRpc;
        }
        return { dispose() {} };
      },
    } as V2Context['rpc'];
    const transforms = new Set<Parameters<typeof ctx.agent.transform>[0]>();
    let publishedAgents: Array<Record<string, unknown>> = [];
    const rebuildAgents = () => {
      const agents = new Map<string, Record<string, unknown>>([
        ['build', { id: 'build', mode: 'primary', permissions: [] }],
      ]);
      const draft = {
        list: () => [...agents.values()],
        get: (id: string) => agents.get(id),
        default: () => {},
        update: (
          id: string,
          update: (agent: Record<string, unknown>) => void,
        ) => {
          const agent = agents.get(id) ?? { id, permissions: [] };
          update(agent);
          agents.set(id, agent);
        },
        remove: (id: string) => {
          agents.delete(id);
        },
      };
      for (const transform of transforms) transform(draft);
      return [...agents.values()];
    };
    ctx.agent.transform = async (transform) => {
      transforms.add(transform);
      publishedAgents = rebuildAgents();
      return { dispose: () => transforms.delete(transform) };
    };
    ctx.agent.list = async () => {
      return { data: rebuildAgents() };
    };
    ctx.agent.reload = async () => {
      publishedAgents = rebuildAgents();
    };

    let cleanup = await createV2Setup()(ctx);
    try {
      await calls.activatePlugins();
      expect(publishedAgents.some(({ id }) => id === 'reactivated-agent')).toBe(
        true,
      );
      await cleanup();
      ctx.options.revision = 2;
      presetRpc = undefined;
      cleanup = await createV2Setup()(ctx);
      await calls.activatePlugins();
      expect(calls.pluginUpdates).toHaveLength(1);
      if (!presetRpc) throw new Error('missing preset RPC');

      jest.useFakeTimers();
      const applied = presetRpc
        .apply(
          { sessionID: 'ses_reactivated', presetName: 'marketplace-test' },
          { signal: new AbortController().signal },
        )
        .then(
          (result) => result.presetName,
          (error: Error) => error.message,
        );
      for (let i = 0; i < 30; i++) await Promise.resolve();
      jest.advanceTimersByTime(5_001);
      const preset = await applied;
      const session = await ctx.session.get({ sessionID: 'ses_reactivated' });
      const roster = (await ctx.agent.list()) as {
        data: Array<{ id: string }>;
      };
      const selected = roster.data.find((agent) => agent.id === session.agent);
      expect({
        preset,
        resumedAgent: selected?.id,
        packagePresent: roster.data.some(
          (agent) => agent.id === 'reactivated-agent',
        ),
      }).toEqual({
        preset: 'marketplace-test',
        resumedAgent: 'orchestrator',
        packagePresent: true,
      });
    } finally {
      jest.useRealTimers();
      await cleanup();
    }
  });

  test('marketplace agent projection and child session receive the same narrowed native policy', async () => {
    const store = new MarketplaceStore({
      pluginVersion: '2.2.25',
    });
    store.install({
      manifest: {
        schemaVersion: 2,
        id: 'team/v2-marketplace',
        version: '1.0.0',
        displayName: 'V2 marketplace agent',
        description: 'Marketplace child policy fixture',
        agentName: 'v2-marketplace-agent',
        prompt: 'Use only the package-authorized capabilities.',
        skills: [],
        mcps: ['package-mcp'],
        tools: ['read'],
        author: { name: 'Test' },
        tags: [],
        license: 'MIT',
        compatibility: { plugin: '>=2.0.0' },
        model: {
          source: 'explicit',
          candidates: ['provider/package', 'provider/fallback'],
        },
        routing: {
          description: 'Marketplace test lane',
          when: 'Testing marketplace routing.',
          keywords: ['marketplace'],
        },
      } as never,
    });
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        preset: 'marketplace-test',
        presets: {
          'marketplace-test': {
            marketplace: { agents: ['team/v2-marketplace'] },
          },
        },
      }),
    );

    const { ctx, calls } = makeMockV2Context(projectDir);
    const sessions = new Map<string, Record<string, unknown>>();
    ctx.session.get = async ({ sessionID }) => sessions.get(sessionID);
    ctx.session.switchModel = async ({ sessionID, model }) => {
      const session = sessions.get(sessionID);
      if (session) session.model = model;
    };
    const createChild = (sessionID: string) => {
      sessions.set(sessionID, {
        id: sessionID,
        directory: projectDir,
        parentID: 'ses_marketplace_parent',
        agent: 'v2-marketplace-agent',
      });
      return calls.promptHookCb?.({
        sessionID,
        messageID: `msg-${sessionID}`,
        prompt: { text: 'work' },
      });
    };
    const setupCtx = ctx as unknown as {
      mcp: {
        transform: (callback: (draft: unknown) => void) => Promise<{
          dispose: () => void;
        }>;
      };
      agent: {
        transform: (callback: (draft: unknown) => void) => Promise<{
          dispose: () => void;
        }>;
      };
      session: {
        update: (input: {
          sessionID: string;
          permissions: Array<Record<string, unknown>>;
        }) => Promise<void>;
      };
    };
    const childUpdates: Array<{
      sessionID: string;
      permissions: Array<Record<string, unknown>>;
    }> = [];
    let packageAgent: Record<string, unknown> | undefined;
    setupCtx.mcp.transform = async (callback) => {
      callback({
        list: () => [
          ['package-mcp', { type: 'local' }],
          ['host-only-mcp', { type: 'local' }],
        ],
        get: (name: string) =>
          name === 'package-mcp' || name === 'host-only-mcp'
            ? { type: 'local' }
            : undefined,
        set: (name: string, config: Record<string, unknown>) => {
          calls.mcpSets.push({ name, config });
        },
        update: () => {},
        remove: () => {},
      });
      return { dispose: () => {} };
    };
    setupCtx.agent.transform = async (callback) => {
      const replay = () =>
        callback({
          list: () => [],
          get: () => undefined,
          default: () => {},
          update: (
            name: string,
            project: (agent: Record<string, unknown>) => void,
          ) => {
            const agent: Record<string, unknown> = {};
            project(agent);
            if (name === 'v2-marketplace-agent') packageAgent = agent;
          },
          remove: () => {},
        });
      ctx.agent.reload = async () => {
        replay();
      };
      replay();
      return { dispose: () => {} };
    };
    setupCtx.session.update = async (input) => {
      const session = sessions.get(input.sessionID);
      if (!session) throw new Error('unknown session');
      Object.assign(session, input);
      if (input.permissions) childUpdates.push(input);
    };
    ctx.agent.list = async () => ({ data: [packageAgent] });
    const cleanup = await createV2Setup()(ctx);
    try {
      await calls.activatePlugins();
      expect(packageAgent).toBeDefined();
      expect(packageAgent?.model).toMatchObject({
        providerID: 'provider',
        id: 'package',
      });
      const packageRules = packageAgent?.permissions as Array<
        Record<string, unknown>
      >;
      expect(packageRules).toContainEqual(
        expect.objectContaining({ action: 'read', effect: 'allow' }),
      );
      expect(packageRules).toContainEqual(
        expect.objectContaining({
          action: 'skill',
          resource: '*',
          effect: 'deny',
        }),
      );
      expect(packageRules).toContainEqual(
        expect.objectContaining({ action: 'package-mcp_*', effect: 'allow' }),
      );
      expect(packageRules).toContainEqual(
        expect.objectContaining({ action: '*', resource: '*', effect: 'deny' }),
      );
      expect(
        packageRules.some(
          (rule) => rule.action === 'bash' && rule.effect === 'allow',
        ),
      ).toBe(false);
      expect(
        packageRules.some(
          (rule) =>
            rule.action === 'host-only-mcp_*' && rule.effect === 'allow',
        ),
      ).toBe(false);
      expect([
        ...new Set(
          packageRules
            .filter(
              (rule) =>
                typeof rule.action === 'string' &&
                rule.action.endsWith('_*') &&
                rule.effect === 'allow',
            )
            .map((rule) => rule.action),
        ),
      ]).toEqual(['package-mcp_*']);

      await createChild('ses_marketplace_child');
      expect(childUpdates).toHaveLength(1);
      expect(childUpdates[0]?.permissions).toContainEqual(
        expect.objectContaining({ action: '*', resource: '*', effect: 'deny' }),
      );
      await expect(
        calls.promptHookCb?.({
          sessionID: 'ses_marketplace_unknown',
          messageID: 'msg_unknown',
          prompt: { text: 'unknown session' },
        }),
      ).rejects.toThrow('identity unavailable');

      // #1374: the child projects the host-finalized agent, whose global
      // rules follow plugin registration. Ceilings still cap those globals.
      ctx.agent.list = async () =>
        [
          {
            id: 'v2-marketplace-agent',
            permissions: [
              ...packageRules,
              { action: 'bash', resource: '*', effect: 'allow' },
              { action: 'read', resource: '/global/*', effect: 'deny' },
              { action: 'package-mcp_*', resource: '*', effect: 'deny' },
              { action: 'host-only-mcp_*', resource: '*', effect: 'allow' },
            ],
          },
        ] as never;
      await createChild('ses_marketplace_global_child');
      expect(childUpdates[1]?.sessionID).toBe('ses_marketplace_global_child');
      const childPolicy = compilePermissionPolicy({
        baselineRules: packageRules as V2PermissionRule[],
        hostRules: childUpdates[1]?.permissions as V2PermissionRule[],
      });
      expect(childPolicy.decide('bash', 'ls')).toBe('deny');
      expect(childPolicy.decide('read', '/global/secret')).toBe('deny');
      expect(childPolicy.decide('read', 'src/index.ts')).toBe('allow');
      expect(childPolicy.decide('package-mcp_query', '*')).toBe('deny');
      expect(childPolicy.decide('host-only-mcp_query', '*')).toBe('deny');
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('marketplace activation fails when child session.update is unavailable', async () => {
    const store = new MarketplaceStore({ pluginVersion: '2.2.25' });
    store.install({
      manifest: {
        schemaVersion: 2,
        id: 'team/no-child-update',
        version: '1.0.0',
        displayName: 'No child update',
        description: 'Requires child policy enforcement',
        agentName: 'no-child-update-agent',
        prompt: 'Use only admitted capabilities.',
        skills: [],
        mcps: [],
        tools: ['read'],
        author: { name: 'Test' },
        tags: [],
        license: 'MIT',
        compatibility: { plugin: '>=2.0.0' },
        model: { source: 'explicit', candidates: ['provider/package'] },
        routing: {
          description: 'Marketplace test lane',
          when: 'Testing host capability failure.',
          keywords: ['marketplace'],
        },
      } as never,
    });
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        preset: 'marketplace-test',
        presets: {
          'marketplace-test': {
            marketplace: { agents: ['team/no-child-update'] },
          },
        },
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    const setupCtx = ctx as unknown as {
      mcp: {
        transform: (callback: (draft: unknown) => void) => Promise<{
          dispose: () => void;
        }>;
      };
      agent: {
        transform: (callback: (draft: unknown) => void) => Promise<{
          dispose: () => void;
        }>;
      };
    };
    setupCtx.mcp.transform = async (callback) => {
      callback({
        list: () => [],
        get: () => undefined,
        set: () => {},
        update: () => {},
        remove: () => {},
      });
      return {
        dispose: () => calls.disposed.push('marketplace-mcp-transform'),
      };
    };
    setupCtx.agent.transform = async (callback) => {
      const replay = () =>
        callback({
          list: () => [],
          get: () => undefined,
          default: () => {},
          update: () => {},
          remove: () => {},
        });
      ctx.agent.reload = async () => {
        replay();
      };
      replay();
      return {
        dispose: () => calls.disposed.push('marketplace-agent-transform'),
      };
    };

    await expect(createV2Setup()(ctx)).rejects.toThrow(
      'Marketplace agents require ctx.session.update',
    );
    expect(calls.disposed).toContain('marketplace-agent-transform');
    expect(calls.disposed).toContain('marketplace-mcp-transform');
  }, 20_000);

  test('batch-deferred MCP and agent transforms finalize before child prompts', async () => {
    const { ctx, calls, events } = makeMockV2Context(projectDir);
    const mcp = ctx.mcp as unknown as {
      transform: (callback: (draft: unknown) => void) => Promise<{
        dispose: () => void;
      }>;
    };
    const agent = ctx.agent as unknown as {
      transform: (callback: (draft: unknown) => void) => Promise<{
        dispose: () => void;
      }>;
      list: () => Promise<unknown[]>;
    };
    let deferredMcpTransform: ((draft: unknown) => void) | undefined;
    let deferredAgentTransform: ((draft: unknown) => void) | undefined;
    const childUpdates: Array<Record<string, unknown>> = [];
    mcp.transform = async (callback) => {
      deferredMcpTransform = callback;
      return { dispose: () => calls.disposed.push('mcp.transform') };
    };
    agent.transform = async (callback) => {
      deferredAgentTransform = callback;
      return { dispose: () => calls.disposed.push('agent.transform') };
    };
    agent.list = async () => {
      throw new Error('setup must not materialize the agent registry');
    };
    (
      ctx.session as unknown as {
        update: (input: Record<string, unknown>) => Promise<void>;
      }
    ).update = async (input) => {
      childUpdates.push(input);
    };

    const cleanup = await createV2Setup()(ctx);
    const detached = spyOn(RuntimeConfig, 'createDetached');
    try {
      expect(deferredMcpTransform).toBeFunction();
      expect(deferredAgentTransform).toBeFunction();
      expect(calls.hooks).toContain('session:prompt');
      const earlyPrompt = calls
        .promptHookCb?.({
          sessionID: 'ses_deferred_mcp_child',
          messageID: 'msg_early',
          prompt: { text: 'early child prompt' },
        })
        .then(
          () => undefined,
          (error) => error,
        );
      events.push({
        type: 'session.created',
        data: {
          sessionID: 'ses_deferred_mcp_child',
          parentID: 'ses_parent',
          agent: 'explorer',
        },
      });
      events.push({
        type: 'session.deleted',
        data: { sessionID: 'unrelated-deleted' },
      });
      // Event intake must not wait for the still-pending agent roster.
      await events.drained();
      expect(events.pulled()).toBeGreaterThanOrEqual(2);

      const agentDraft = {
        list: () => [],
        get: () => undefined,
        default: () => {},
        update: (
          name: string,
          project: (draft: Record<string, unknown>) => void,
        ) => {
          const draft: Record<string, unknown> = {};
          project(draft);
          if (name === 'explorer') {
            calls.agentUpdates.push({ id: name });
            (calls as unknown as { explorerRules?: unknown }).explorerRules =
              draft.permissions;
          }
        },
        remove: () => {},
      };
      expect(() => deferredAgentTransform?.(agentDraft)).not.toThrow();
      detached.mockImplementationOnce(() => {
        throw new Error('transient inference refresh');
      });
      expect(() =>
        deferredMcpTransform?.({
          list: () => [['host-only', { type: 'local' }]],
          get: () => ({ type: 'local' }),
          set: (name: string, config: Record<string, unknown>) => {
            calls.mcpSets.push({ name, config });
          },
          update: () => {},
          remove: () => {},
        }),
      ).not.toThrow();
      expect(
        (calls as unknown as { explorerRules?: Array<Record<string, unknown>> })
          .explorerRules,
      ).toContainEqual(
        expect.objectContaining({ action: 'host-only_*', effect: 'deny' }),
      );
      await flushLoggerForTesting();
      expect(readPluginLog()).toContain('[v2] agents registered {"count":5}');
      expect(await earlyPrompt).toMatchObject({
        message: 'transient inference refresh',
      });
      detached.mockRestore();
      await calls.promptHookCb?.({
        sessionID: 'ses_deferred_mcp_child',
        messageID: 'msg_deferred_child',
        prompt: { text: 'child prompt after flush' },
      });
      await calls.promptHookCb?.({
        sessionID: 'ses_deferred_mcp',
        messageID: 'msg_deferred_mcp',
        prompt: { text: 'ordinary prompt after flush' },
      });
      expect(childUpdates).toHaveLength(0);
    } finally {
      detached.mockRestore();
      await cleanup();
    }
  }, 20_000);

  test('MCP rebuild does not re-finalize a previously consumed agent draft', async () => {
    const { ctx, calls } = makeMockV2Context(projectDir);
    const setupCtx = ctx as unknown as {
      agent: {
        transform: (callback: (draft: unknown) => void) => Promise<{
          dispose: () => void;
        }>;
      };
      mcp: {
        transform: (callback: (draft: unknown) => void) => Promise<{
          dispose: () => void;
        }>;
      };
    };
    const agentState = new Map<string, Record<string, unknown>>();
    const agentUpdates: string[] = [];
    let defaultAgent: string | undefined;
    const agentDraft = {
      list: () => [],
      get: (name: string) => agentState.get(name),
      default: (name: string | undefined) => {
        defaultAgent = name;
      },
      update: (
        name: string,
        project: (draft: Record<string, unknown>) => void,
      ) => {
        const current = agentState.get(name) ?? {};
        project(current);
        agentState.set(name, current);
        agentUpdates.push(name);
      },
      remove: () => {},
    };
    let mcpTransform: ((draft: unknown) => void) | undefined;
    const makeMcpDraft = () => ({
      list: () => [],
      get: () => undefined,
      set: (name: string, config: Record<string, unknown>) => {
        calls.mcpSets.push({ name, config });
      },
      update: () => {},
      remove: () => {},
    });
    setupCtx.agent.transform = async (callback) => {
      callback(agentDraft);
      return { dispose: () => calls.disposed.push('persistent-agent') };
    };
    setupCtx.mcp.transform = async (callback) => {
      mcpTransform = callback;
      callback(makeMcpDraft());
      return { dispose: () => calls.disposed.push('replayable-mcp') };
    };

    const cleanup = await createV2Setup()(ctx);
    try {
      const explorer = agentState.get('explorer');
      if (!explorer) throw new Error('Explorer agent was not finalized');
      const updatesAfterFinalize = agentUpdates.length;
      const downstreamPermissions = [
        { action: 'read', resource: 'downstream-only', effect: 'allow' },
      ];
      Object.assign(explorer, {
        model: { providerID: 'downstream', id: 'kept-model' },
        permissions: downstreamPermissions,
      });
      defaultAgent = 'downstream-default';

      if (!mcpTransform) throw new Error('MCP transform was not captured');
      for (let replay = 0; replay < 2; replay += 1) {
        mcpTransform(makeMcpDraft());
        expect(explorer).toMatchObject({
          model: { providerID: 'downstream', id: 'kept-model' },
          permissions: downstreamPermissions,
        });
        expect(defaultAgent).toBe('downstream-default');
        expect(agentUpdates).toHaveLength(updatesAfterFinalize);
      }
    } finally {
      await cleanup();
    }
  }, 20_000);

  test.each(['agent-first', 'mcp-first'] as const)(
    'deferred %s callback keeps an unclassified child behind the live marketplace barrier',
    async (callbackOrder) => {
      const store = new MarketplaceStore({ pluginVersion: '2.2.25' });
      store.install({
        manifest: {
          schemaVersion: 2,
          id: 'team/deferred-barrier',
          version: '1.0.0',
          displayName: 'Deferred barrier agent',
          description: 'Deferred marketplace permission fixture',
          agentName: 'deferred-barrier-agent',
          prompt: 'Use only package-authorized capabilities.',
          skills: [],
          mcps: [],
          tools: ['read'],
          author: { name: 'Test' },
          tags: [],
          license: 'MIT',
          compatibility: { plugin: '>=2.0.0' },
          model: { source: 'explicit', candidates: ['provider/package'] },
          routing: {
            description: 'Deferred marketplace lane',
            when: 'Testing deferred marketplace readiness.',
            keywords: ['marketplace'],
          },
        } as never,
      });
      await Bun.write(
        path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
        JSON.stringify({
          companion: { enabled: false },
          preset: 'deferred-marketplace-test',
          presets: {
            'deferred-marketplace-test': {
              marketplace: { agents: ['team/deferred-barrier'] },
            },
          },
        }),
      );

      const { ctx, calls, events } = makeMockV2Context(projectDir);
      const setupCtx = ctx as unknown as {
        mcp: {
          transform: (callback: (draft: unknown) => void) => Promise<{
            dispose: () => void;
          }>;
        };
        agent: {
          transform: (callback: (draft: unknown) => void) => Promise<{
            dispose: () => void;
          }>;
        };
        session: {
          update: (input: Record<string, unknown>) => Promise<void>;
        };
      };
      let deferredMcpTransform: ((draft: unknown) => void) | undefined;
      let deferredAgentTransform: ((draft: unknown) => void) | undefined;
      setupCtx.session.update = async () => {};
      setupCtx.mcp.transform = async (callback) => {
        deferredMcpTransform = callback;
        return { dispose: () => calls.disposed.push('deferred-mcp') };
      };
      setupCtx.agent.transform = async (callback) => {
        deferredAgentTransform = callback;
        return { dispose: () => calls.disposed.push('deferred-agent') };
      };

      const cleanup = await createV2Setup()(ctx);
      try {
        ctx.session.get = async () => undefined;
        events.push({
          type: 'session.created',
          data: {
            sessionID: 'ses_deferred_marketplace_unclassified',
            parentID: 'ses_parent',
            agent: 'unclassified-host-agent',
          },
        });
        await Bun.sleep(25);

        const agentDraft = {
          list: () => [],
          get: () => undefined,
          default: () => {},
          update: (
            _name: string,
            project: (agent: Record<string, unknown>) => void,
          ) => project({}),
          remove: () => {},
        };
        const mcpDraft = {
          list: () => [],
          get: () => undefined,
          set: () => {},
          update: () => {},
          remove: () => {},
        };
        if (!deferredAgentTransform || !deferredMcpTransform) {
          throw new Error('deferred transforms were not captured');
        }
        if (callbackOrder === 'agent-first') {
          deferredAgentTransform(agentDraft);
          deferredMcpTransform(mcpDraft);
        } else {
          deferredMcpTransform(mcpDraft);
          deferredAgentTransform(agentDraft);
        }
        ctx.agent.reload = async () => {
          deferredAgentTransform?.(agentDraft);
        };
        await calls.activatePlugins();

        await expect(
          calls.promptHookCb?.({
            sessionID: 'ses_deferred_marketplace_unclassified',
            messageID: 'msg_deferred_marketplace_unclassified',
            prompt: { text: 'This child has no enforceable agent policy.' },
          }),
        ).rejects.toThrow('identity unavailable');
      } finally {
        await cleanup();
      }
    },
  );

  test('missing MCP draft callback keeps child prompts behind readiness', async () => {
    const { ctx, calls } = makeMockV2Context(projectDir);
    const mcp = ctx.mcp as unknown as {
      transform: (callback: (draft: unknown) => void) => Promise<{
        dispose: () => void;
      }>;
    };
    mcp.transform = async () => ({
      dispose: () => calls.disposed.push('mcp.transform'),
    });

    const cleanup = await createV2Setup()(ctx);
    try {
      await expect(
        calls.promptHookCb?.({
          sessionID: 'ses_missing_mcp_draft',
          messageID: 'msg_missing_mcp_draft',
          prompt: { text: 'Do not admit without finalized MCP scope.' },
        }),
      ).rejects.toThrow('Agent permission snapshot readiness timed out');
    } finally {
      await cleanup();
    }
    expect(calls.disposed).toContain('mcp.transform');
  }, 20_000);

  test('backgroundJobs.mode off still applies configured agent options to requests', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        backgroundJobs: { mode: 'off' },
        agents: {
          orchestrator: {
            temperature: 0.2,
            options: { textVerbosity: 'high' },
          },
          explorer: {
            temperature: 0.3,
            options: {
              thinking: { type: 'enabled', budgetTokens: 4096 },
              textVerbosity: 'low',
            },
          },
        },
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);
    try {
      expect(calls.contextHookCb).toBeFunction();
      for (const [agent, expected] of [
        ['orchestrator', { textVerbosity: 'high', temperature: 0.2 }],
        [
          'explorer',
          {
            thinking: { type: 'enabled', budgetTokens: 4096 },
            textVerbosity: 'low',
            temperature: 0.3,
          },
        ],
      ] as const) {
        const options: Record<string, unknown> = {};
        await calls.contextHookCb?.({
          sessionID: `ses_off_options_${agent}`,
          agent,
          model: { providerID: 'test', id: 'model' },
          options,
          system: [],
          tools: {},
          messages: [
            {
              id: `user-off-options-${agent}`,
              role: 'user',
              content: [{ type: 'text', text: 'hello' }],
            },
          ],
        });
        expect(options).toEqual(expected);
      }
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('fresh delegation is off by default and leaves the native subagent description untouched', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        backgroundJobs: { mode: 'off' },
      }),
    );
    const { ctx, nativeSubagent } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);
    try {
      expect(nativeSubagent.description).toBe('Native subagent');
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('fresh delegation appends fresh-child guidance without wrapping or rewriting delegation', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        backgroundJobs: { mode: 'off' },
        freshForIndependentWork: true,
      }),
    );
    const { ctx, nativeSubagent } = makeMockV2Context(projectDir);
    const originalExecute = nativeSubagent.execute;
    const cleanup = await createV2Setup()(ctx);
    try {
      expect(nativeSubagent.description).toBe(
        `Native subagent\n\n${FRESH_DELEGATION_POLICY}`,
      );
      // The policy is guidance only: the host executor is untouched, so an
      // explicit resume still reaches native delegation unchanged.
      expect(nativeSubagent.execute).toBe(originalExecute);
    } finally {
      await cleanup();
    }
  }, 20_000);

  test.each(['off', 'native'] as const)(
    'unknown and unrelated continuation targets in lifecycle %s reach native refusal without binding',
    async (mode) => {
      // Mirrors the failing deployment: the PARENT exists and the model
      // invented a child id. The preset wrapper reads that child before the
      // native executor runs; the 2.6 adapter returns its public
      // SessionNotFoundError. Letting that escape masks the native refusal.
      await Bun.write(
        path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
        JSON.stringify({
          companion: { enabled: false },
          backgroundJobs: { mode },
        }),
      );
      const { ctx, calls } = makeMockV2Context(projectDir);
      const session = ctx.session as unknown as Record<string, unknown>;
      const sessionReads: string[] = [];
      const notFound = (sessionID: string) =>
        Promise.reject(
          Object.assign(new Error(`Session not found: ${sessionID}`), {
            name: 'SessionNotFoundError',
            _tag: 'SessionNotFoundError',
            sessionID,
          }),
        );
      session.get = async ({ sessionID }: { sessionID: string }) => {
        sessionReads.push(sessionID);
        return sessionID === 'ses_parent' || sessionID === 'ses_other_root'
          ? {
              id: sessionID,
              directory: projectDir,
              agent: 'orchestrator',
              model: { providerID: 'pipi', id: 'glm-5.3-flash' },
            }
          : notFound(sessionID);
      };

      const storage = ctx.storage as unknown as {
        set: (key: string, value: unknown) => Promise<void>;
      };
      const storageSet = storage.set.bind(storage);
      const setKeys: string[] = [];
      storage.set = async (key, value) => {
        setKeys.push(key);
        await storageSet(key, value);
      };

      let nativeCalls = 0;
      const nativeInputs: Array<Record<string, unknown>> = [];
      const native = {
        description: 'native subagent',
        execute: async (
          input: { sessionID?: string },
          _context: unknown,
        ): Promise<unknown> => {
          nativeCalls++;
          nativeInputs.push({ ...input });
          if (input.sessionID === 'ses_other_root')
            throw new Error(
              'Session ses_other_root is not a child of the current session',
            );
          throw new Error(
            `Subagent session not found: ${String(input?.sessionID)}`,
          );
        },
      };
      const tool = ctx.tool as unknown as Record<string, unknown>;
      tool.transform = async (cb: (draft: unknown) => void) => {
        cb({
          add: () => {},
          update: (id: string, update: (candidate: unknown) => void) => {
            if (id === 'subagent') update(native);
          },
          get: (id: string) => (id === 'subagent' ? native : undefined),
        });
        return { dispose() {} };
      };

      const unwrappedExecute = native.execute;
      const cleanup = await createV2Setup()(ctx);
      try {
        if (mode === 'off') expect(native.execute).toBe(unwrappedExecute);
        else expect(native.execute).not.toBe(unwrappedExecute);
        const beforeHook = calls.toolBeforeCb;
        if (!beforeHook) throw new Error('tool:execute.before not captured');
        const event = {
          tool: 'subagent',
          sessionID: 'ses_parent',
          agent: 'orchestrator',
          messageID: 'msg_unknown',
          id: 'call_unknown',
          input: {
            agent: 'explorer',
            description: 'unknown resume',
            prompt: 'Look at the code',
            background: true,
            sessionID: 'ses_unused',
          },
        };
        await beforeHook(event);
        // The invented id is preserved; no session is created under it.
        expect((event.input as { sessionID?: string }).sessionID).toBe(
          'ses_unused',
        );
        // The wrapper must let the host refusal through instead of rejecting
        // first with the adapter's public SessionNotFoundError.
        await expect(
          native.execute(event.input, {
            sessionID: 'ses_parent',
            id: 'call_unknown',
            signal: new AbortController().signal,
            progress: async () => {},
          }),
        ).rejects.toThrow(/Subagent session not found: ses_unused/);
        expect(nativeCalls).toBe(1);
        expect(nativeInputs[0]?.sessionID).toBe('ses_unused');
        expect(setKeys).not.toContain('session-preset/v1/ses_unused');
        // Neither agent inference nor an explicit re-pin is a first turn for
        // another root in the same directory.
        for (const selection of [
          {},
          { agent: 'explorer', model: 'manual/chosen' },
        ]) {
          const id = `call_other_${nativeCalls}`;
          const input = {
            sessionID: 'ses_other_root',
            prompt: 'resume',
            ...selection,
          };
          const otherEvent = { ...event, id, input };
          await beforeHook(otherEvent);
          await expect(
            native.execute(otherEvent.input, {
              sessionID: event.sessionID,
              id,
              signal: new AbortController().signal,
              progress: async () => {},
            }),
          ).rejects.toThrow(
            'Session ses_other_root is not a child of the current session',
          );
          expect(setKeys).not.toContain('session-preset/v1/ses_other_root');
        }
        if (mode === 'off') {
          // Off never reads a child or writes a preset before/around native.
          expect(sessionReads).toEqual([]);
          expect(setKeys).toEqual([]);
        } else {
          expect(sessionReads).toContain('ses_parent');
        }
      } finally {
        await cleanup();
      }
    },
    20_000,
  );

  test('v2 ignores sameProviderPolicy and injects no background field', async () => {
    await Bun.write(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        backgroundJobs: { sameProviderPolicy: { openai: 'foreground' } },
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    const agent = ctx.agent as unknown as {
      transform: (callback: (draft: unknown) => void) => Promise<{
        dispose: () => void;
      }>;
    };
    const hostAgents = {
      orchestrator: {
        id: 'orchestrator',
        mode: 'primary',
        model: { providerID: 'openai', id: 'parent-model' },
        permissions: [],
      },
      fixer: {
        id: 'fixer',
        mode: 'subagent',
        model: { providerID: 'anthropic', id: 'child-model' },
        permissions: [],
      },
    };
    agent.transform = async (callback) => {
      callback({
        list: () => Object.values(hostAgents),
        get: (id: string) => hostAgents[id as keyof typeof hostAgents],
        default: () => {},
        update: (
          _id: string,
          project: (draft: Record<string, unknown>) => void,
        ) => {
          project({});
        },
        remove: () => {},
      });
      return { dispose: () => {} };
    };

    const cleanup = await createV2Setup()(ctx);
    try {
      const beforeHook = calls.toolBeforeCb;
      if (!beforeHook) throw new Error('tool:execute.before not captured');
      // The parent's provider (openai) is listed as 'foreground'; a v1
      // conversion would flip an omitted background to foreground here.
      // v2 owns the field: it must stay omitted and every explicit lane
      // must pass through untouched.
      const omitted = {
        tool: 'subagent',
        sessionID: 'ses_policy_omitted',
        agent: 'orchestrator',
        messageID: 'msg_policy',
        id: 'call_policy_omitted',
        input: {
          agent: 'fixer',
          description: 'policy probe',
          prompt: 'Do the work',
        },
      };
      await beforeHook(omitted);
      expect(
        (omitted.input as Record<string, unknown>).background,
      ).toBeUndefined();

      const explicitBackground = {
        ...omitted,
        sessionID: 'ses_policy_background',
        id: 'call_policy_background',
        input: {
          agent: 'fixer',
          description: 'policy probe',
          prompt: 'Do the work',
          background: true,
        },
      };
      await beforeHook(explicitBackground);
      expect(
        (explicitBackground.input as Record<string, unknown>).background,
      ).toBe(true);

      const explicitForeground = {
        ...omitted,
        sessionID: 'ses_policy_foreground',
        id: 'call_policy_foreground',
        input: {
          agent: 'fixer',
          description: 'policy probe',
          prompt: 'Do the work',
          background: false,
        },
      };
      await beforeHook(explicitForeground);
      expect(
        (explicitForeground.input as Record<string, unknown>).background,
      ).toBe(false);
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('event pump maps v2 events into v1 handler shapes and stops on dispose', async () => {
    const { ctx, events } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);

    // Cache-monitor bust signature (see event-adapter.test.ts): only the
    // SYNTHESIZED message.updated events can trip the warning — the raw
    // v2 session.step.ended passthrough is inert in the v1 pipeline,
    // so this assertion is name-specific to the mapping layer.
    events.push(
      v2UsageEvent('ses_cache', { input: 8000, read: 0, write: 7000 }),
    );
    events.push(v2UsageEvent('ses_cache', { input: 500, read: 9000 }));
    events.push(v2UsageEvent('ses_cache', { input: 12000, read: 0 }));

    // Native terminal events remain host-owned. No managed reconciler is
    // installed beside the cache telemetry observer.
    events.push({
      type: 'session.execution.succeeded',
      properties: { sessionID: 'ses_cache' },
    });

    await settlePump();
    const logDuringRun = readPluginLog();
    expect(logDuringRun).toContain('prompt-cache bust');
    expect(logDuringRun).not.toContain('[task-session-manager]');

    const pullsAtDispose = events.pulled();
    const bustWarningsAtDispose = (
      logDuringRun.match(/prompt-cache bust/g) ?? []
    ).length;

    await cleanup();
    expect(events.isReturnCalled()).toBe(true);

    // After dispose the pump must not process further events: a fresh
    // bust sequence for a new session would add a second warning if the
    // eventHook still ran.
    events.push(
      v2UsageEvent('ses_after', { input: 8000, read: 0, write: 7000 }),
    );
    events.push(v2UsageEvent('ses_after', { input: 12000, read: 0 }));
    events.push({
      type: 'session.execution.succeeded',
      properties: { sessionID: 'ses_after' },
    });
    await settlePump();

    expect(events.pulled()).toBe(pullsAtDispose);
    const logAfterDispose = readPluginLog();
    const bustWarningsAfter = (
      logAfterDispose.match(/prompt-cache bust/g) ?? []
    ).length;
    expect(bustWarningsAfter).toBe(bustWarningsAtDispose);
    expect(logAfterDispose).not.toContain('ses_after');
  }, 20_000);

  test('event pump dispatches deletion once per native or legacy event, even when preset removal fails', async () => {
    const { ctx, events } = makeMockV2Context(projectDir);
    if (!ctx.storage) throw new Error('test preset storage unavailable');
    const remove = spyOn(ctx.storage, 'remove');
    remove.mockRejectedValueOnce(new Error('preset removal unavailable'));
    const cleanup = await createV2Setup()(ctx);

    try {
      // Live wire shape: payload keyed under `data` (verified live).
      events.push({
        id: 'evt_session_deleted',
        created: 1_788_961_637_000,
        type: 'session.deleted',
        durable: { aggregateID: 'ses_gone', seq: 1, version: 1 },
        data: { sessionID: 'ses_gone' },
      });
      events.push({
        type: 'session.deleted',
        properties: { sessionID: 'ses_legacy' },
      });

      await events.drained();
      await flushLoggerForTesting();
      expect(remove.mock.calls.map(([key]) => key)).toEqual([
        'session-preset/v1/ses_gone',
        'content-filter-continue/v1/ses_gone',
        'session-preset/v1/ses_legacy',
        'content-filter-continue/v1/ses_legacy',
      ]);
      const deletions = readPluginLog()
        .split('\n')
        .filter((line) =>
          line.includes('[foreground-fallback] session.deleted observed'),
        );
      expect(deletions).toEqual([
        expect.stringContaining('ses_gone'),
        expect.stringContaining('ses_legacy'),
      ]);
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('dispose runs the shared factory cleanup', async () => {
    const { ctx } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);
    await cleanup();
    await flushLoggerForTesting();

    // Shared factory consumers still need disposal even though no V2 job
    // ledger, wake scheduler, or publication timer exists.
    const logText = readPluginLog();
    expect(logText).toContain('[v2] v1 dispose hook invoked');
    expect(logText).not.toContain('[v2] v1 dispose failed');
  }, 20_000);

  test('disabled_hooks chat-headers skips the model.request bridge registration', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        disabled_hooks: ['chat-headers'],
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);
    const cleanup = await createV2Setup()(ctx);

    // The explicit header gate is off, so the bridge skips both the marker
    // observer and the model.request registration; the rest of the session
    // hooks still register.
    expect(calls.hooks).not.toContain('session:model.request');
    expect(calls.hooks).toContain('session:context');
    expect(calls.hooks).toContain('session:prompt');

    await cleanup();

    // Control: the default config enables the header gate and registers the
    // model.request bridge, so the absence above is the gate and not a dead
    // registration path.
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({ companion: { enabled: false } }),
    );
    const control = makeMockV2Context(projectDir);
    const controlCleanup = await createV2Setup()(control.ctx);
    expect(control.calls.hooks).toContain('session:model.request');
    await controlCleanup();
  }, 20_000);

  test('native model-request header bridge uses context state without reading messages', async () => {
    const { ctx, calls } = makeMockV2Context(projectDir);
    let messageReads = 0;
    (ctx.session as unknown as { message: () => Promise<never> }).message =
      async () => {
        messageReads += 1;
        throw new Error('session.message must not be read');
      };
    const cleanup = await createV2Setup()(ctx);
    try {
      const sessionID = 'ses_native_header';
      await calls.contextHookCb?.({
        sessionID,
        agent: 'orchestrator',
        model: {},
        system: [],
        tools: {},
        messages: [
          {
            id: 'msg_internal',
            role: 'user',
            content: [{ type: 'text', text: 'wake' }],
            metadata: {
              'oh-my-opencode-slim.internalInitiator': true,
            },
          },
        ],
      });
      const request = {
        sessionID,
        agent: 'orchestrator',
        model: { providerID: 'github-copilot', id: 'test-model' },
        kind: 'primary',
        headers: {} as Record<string, string>,
      };
      await calls.modelRequestHookCb?.(request);

      expect(request.headers['x-initiator']).toBe('agent');
      expect(messageReads).toBe(0);
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('host rejecting the model.request hook name fails setup loudly', async () => {
    // Hook-name rejection is a host contract
    // violation, not a degrade path — the error propagates out of setup
    // (no fallback log, no silent skip of the Copilot initiator header).
    const { ctx, calls } = makeMockV2Context(projectDir);
    const baseHook = ctx.session.hook.bind(ctx.session);
    const rejected: string[] = [];
    (ctx.session as { hook: unknown }).hook = async (
      name: string,
      cb: unknown,
    ) => {
      if (name === 'model.request') {
        rejected.push(name);
        throw new Error(`unknown session hook: ${name}`);
      }
      return baseHook(name as 'context', cb as never);
    };

    await expect(createV2Setup()(ctx)).rejects.toThrow(
      'unknown session hook: model.request',
    );

    // Bridges registered before the failure are intact.
    expect(rejected).toEqual(['model.request']);
    expect(calls.hooks).toContain('session:context');
    expect(calls.hooks).toContain('session:prompt');
    expect(calls.contextHookCb).toBeFunction();

    // Abort-path unwinding: every registration saved before the failure
    // is disposed — LIFO, so the most recent registration (the prompt
    // hook) is disposed before the earliest (the agent transform) — and
    // the v1 dispose hook runs before the original error is rethrown.
    expect(calls.disposed).toContain('agent:1');
    expect(calls.disposed).toContain('session.hook:context');
    expect(calls.disposed).toContain('session.hook:prompt');
    expect(calls.disposed.indexOf('session.hook:prompt')).toBeLessThan(
      calls.disposed.indexOf('agent:1'),
    );

    await flushLoggerForTesting();
    const logText = readPluginLog();
    expect(logText).not.toContain('chat.headers not bridged');
    expect(logText).toContain('[v2] v1 dispose hook invoked (abort path)');
  }, 20_000);

  test('root dispose fences a paused native preset-continuation read without sending', async () => {
    const { ctx, calls, nativeSubagent } = makeMockV2Context(projectDir);
    let releaseRead: (value: Record<string, unknown>) => void = () => {};
    let started: () => void = () => {};
    const seen = new Promise<void>((resolve) => {
      started = resolve;
    });
    const prompts: unknown[] = [];
    const session = ctx.session as Record<string, unknown>;
    session.get = async (args: { sessionID?: string }) => {
      if (args.sessionID === 'ses_parent') {
        return {
          id: 'ses_parent',
          directory: projectDir,
          agent: 'orchestrator',
        };
      }
      if (args.sessionID !== 'ses_child') {
        return { error: { message: 'NotFound' } };
      }
      started();
      return new Promise((resolve) => {
        releaseRead = resolve;
      });
    };
    session.context = async () => [];
    session.prompt = async (args: unknown) => {
      prompts.push(args);
      return {};
    };
    const cleanup = await createV2Setup()(ctx);
    try {
      await calls.promptHookCb?.({
        sessionID: 'ses_parent',
        messageID: 'msg_parent',
        prompt: { text: 'hello' },
      });
      await calls.contextHookCb?.({
        sessionID: 'ses_parent',
        agent: 'orchestrator',
        messages: [
          {
            info: { id: 'msg_parent', role: 'user' },
            parts: [{ type: 'text', text: 'hello' }],
          },
        ],
      });
      // v2 retires task_revive: retained sessions resume through the native
      // delegation tool, and the same disposal fence must hold there.
      expect(
        calls.toolAdds.find((tool) => tool.name === 'task_revive'),
      ).toBeUndefined();
      const beforeHook = calls.toolBeforeCb;
      if (!beforeHook) throw new Error('tool:execute.before not captured');
      const event = {
        tool: 'subagent',
        sessionID: 'ses_parent',
        agent: 'orchestrator',
        messageID: 'msg_parent',
        id: 'call_resume',
        input: {
          agent: 'fixer',
          description: 'resume the retained child',
          prompt: 'continue',
          background: true,
          sessionID: 'ses_child',
        },
      };
      await beforeHook(event);
      const pending = nativeSubagent.execute(event.input, {
        sessionID: event.sessionID,
        id: event.id,
        signal: new AbortController().signal,
        progress: async () => {},
      });
      await seen;
      const disposing = cleanup();
      releaseRead({
        id: 'ses_child',
        parentID: 'ses_parent',
        agent: 'fixer',
        time: { created: 9 },
      });
      await expect(pending).rejects.toThrow(
        /disposed|retired|could not|not found/i,
      );
      await disposing;
      expect(prompts).toHaveLength(0);
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('native subagent overrides use the current chat catalog and the parent variant', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        agents: {
          explorer: {
            model: [
              'test/variant-retired',
              'removed/next',
              { id: 'test/alias', variant: 'low' },
            ],
            variant: 'high',
          },
          fixer: {
            inheritModelFrom: 'session',
            variant: 'default',
            model: ['test/other', { id: 'test/alias', variant: 'low' }],
          },
          oracle: {
            inheritModelFrom: 'session',
            variant: 'high',
            model: [
              'removed/inherited-backup',
              { id: 'test/specialist', variant: 'low' },
            ],
          },
        },
      }),
    );
    const { ctx, calls, nativeSubagent } = makeMockV2Context(projectDir);
    const childID = 'ses_native_default';
    ctx.session.get = async ({ sessionID }) => ({
      id: sessionID,
      directory: projectDir,
      ...(sessionID === childID
        ? { parentID: 'root', agent: 'explorer' }
        : {
            agent: 'orchestrator',
            model: { providerID: 'test', id: 'alias', variant: 'default' },
          }),
    });
    const switches: unknown[] = [];
    ctx.session.switchModel = async (input) => void switches.push(input);
    nativeSubagent.execute = async (_input, context: any) => {
      await context.progress({ sessionID: childID });
      await calls.promptHookCb?.({
        sessionID: childID,
        messageID: 'native-default-admission',
        prompt: { text: 'work' },
      });
      return {};
    };
    let catalogReads = 0;
    let chatModels = [
      { providerID: 'test', id: 'variant-retired', variants: [] },
      { providerID: 'test', id: 'specialist', variants: [{ id: 'low' }] },
      {
        providerID: 'test',
        id: 'alias',
        modelID: 'upstream-name',
        variants: [{ id: 'low' }],
      },
    ];
    Object.assign(ctx, {
      model: {
        list: async (input: unknown) => {
          expect(input).toEqual({ types: ['chat'] });
          catalogReads++;
          return { data: chatModels };
        },
      },
    });
    const cleanup = await createV2Setup()(ctx);
    try {
      const prepare = async (agent: string, model?: string) => {
        const event = {
          tool: 'subagent',
          sessionID: 'root',
          id: `launch-${agent}`,
          input: { agent, prompt: 'work', background: false, model },
        };
        await calls.toolBeforeCb?.(event);
        return event;
      };
      expect((await prepare('explorer')).input.model).toBe('test/alias#low');
      expect(catalogReads).toBe(1);
      expect((await prepare('fixer')).input.model).toBe('test/alias');
      expect(catalogReads).toBe(2);
      expect((await prepare('oracle')).input.model).toBe('test/specialist#low');
      expect(catalogReads).toBe(3);
      expect((await prepare('explorer', 'manual/model#high')).input.model).toBe(
        'manual/model#high',
      );
      expect(catalogReads).toBe(3);
      chatModels = [{ providerID: 'native', id: 'default', variants: [] }];
      const noOverride = await prepare('explorer');
      expect(noOverride.input.model).toBeUndefined();
      expect(catalogReads).toBe(4);
      await nativeSubagent.execute(noOverride.input, {
        sessionID: noOverride.sessionID,
        id: noOverride.id,
        signal: new AbortController().signal,
        progress: async () => {},
      });
      expect(switches).toEqual([]);
    } finally {
      await cleanup();
    }
  });

  test('native no-route uses the effective visible primary for an agentless root', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        agents: {
          explorer: { model: ['test/current', 'test/explorer-backup'] },
          orchestrator: { model: ['test/current', 'test/wrong-backup'] },
        },
      }),
    );
    const { ctx, events } = makeMockV2Context(projectDir);
    const sessionID = 'root-no-route-no-agent';
    const created = Date.now();
    ctx.agent.list = async () => ({
      location: ctx.location,
      data: [
        { id: 'hidden', mode: 'primary', hidden: true },
        { id: 'explorer', mode: 'all' },
        { id: 'orchestrator', mode: 'primary' },
      ],
    });
    ctx.session.get = async () => ({
      id: sessionID,
      location: { directory: projectDir },
      model: { providerID: 'test', id: 'current' },
    });
    ctx.session.context = jest.fn(async () => [
      { id: 'msg_user', type: 'user', time: { created } },
    ]);
    const switched: unknown[] = [];
    ctx.session.switchModel = async (input) => {
      switched.push(input);
    };
    ctx.session.hook = async () => ({ dispose() {} });
    const continued = Promise.withResolvers<unknown>();
    ctx.session.synthetic = async (input) => {
      continued.resolve(input);
      return {
        id: 'msg_continued',
        type: 'synthetic',
        sessionID,
        delivery: input.delivery,
        payload: input,
      };
    };
    const cleanup = await createV2Setup()(ctx);
    try {
      events.push({
        type: 'session.execution.failed',
        created: Date.now(),
        data: {
          sessionID,
          error: {
            type: 'provider.no-route',
            message: 'Model unavailable: test/current',
          },
        },
      });
      expect(await continued.promise).toMatchObject({
        sessionID,
        delivery: 'steer',
        resume: true,
        metadata: { [INTERNAL_INITIATOR_METADATA_KEY]: true },
      });
      expect(ctx.session.context).toHaveBeenCalledTimes(1);
      expect(switched).toEqual([
        { sessionID, model: { providerID: 'test', id: 'explorer-backup' } },
      ]);
    } finally {
      await cleanup();
    }
  });

  test('mock context: native prompt hook observes external intent synchronously before permission/profile awaits and suppresses stale retry switch', async () => {
    await Bun.write(
      path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        fallback: { maxRetries: 1 },
        agents: {
          orchestrator: {
            model: [
              'anthropic/claude-3-haiku',
              'anthropic/claude-opus-4-5',
              'openai/gpt-4o',
            ],
          },
        },
      }),
    );
    const { ctx, calls } = makeMockV2Context(projectDir);

    const switchCalls: unknown[] = [];
    const switching = Promise.withResolvers<void>();
    const hold = Promise.withResolvers<void>();
    ctx.session.context = async () => [];
    ctx.session.switchModel = async (input) => {
      switchCalls.push(input);
      switching.resolve();
      await hold.promise;
    };

    const sid = 'ses_intent_race';
    const route = {
      sessionID: sid,
      agent: 'orchestrator',
      model: { providerID: 'anthropic', id: 'claude-opus-4-5' },
    };
    const request = { ...route, error: { message: 'rate limit' } };
    const primary = () =>
      calls.contextHookCb?.({ ...route, messages: [], system: [], tools: {} });
    const admission = Promise.withResolvers<void>();

    const cleanup = await createV2Setup()(ctx);
    try {
      const retryHook = calls.retryHookCb;
      if (!retryHook) throw new Error('retry hook not registered');
      const promptHook = calls.promptHookCb;
      if (!promptHook) throw new Error('prompt hook not registered');

      // 1. First failure on non-head model: absorbs 1 host retry per maxRetries: 1
      await primary();
      const absorbEvent = { ...request, decision: { retry: true, delay: 500 } };
      await retryHook(absorbEvent);
      expect(switchCalls).toHaveLength(0);
      expect(absorbEvent.decision).toEqual({ retry: true, delay: 500 });

      // 2. Second failure: budget absorbed, calls switchModel.
      await primary();
      const oldSwitchEvent = { ...request, decision: { retry: false } };
      const retryPromise = retryHook(oldSwitchEvent);

      // Verify switchModel was called and is currently in flight
      await switching.promise;
      expect(switchCalls).toHaveLength(1);
      expect(switchCalls[0]).toEqual({
        sessionID: sid,
        model: { providerID: 'anthropic', id: 'claude-3-haiku' },
      });

      // 3. A native prompt hook arrives with UNKNOWN agent/model before context
      const entered = Promise.withResolvers<void>();
      const originalSessionGet = ctx.session.get;
      ctx.session.get = async (input) => {
        entered.resolve();
        await admission.promise;
        return originalSessionGet(input);
      };
      const promptPromise = promptHook({
        sessionID: sid,
        messageID: 'msg_prompt_user_1',
        prompt: { text: 'new external prompt' },
      });

      // Wait until the prompt hook enters sessionPresets.ensureAdmission -> session.get,
      // proving that the first-line bridge.observePromptIntent has ALREADY executed
      // synchronously before the permission/profile/admission await.
      await entered.promise;

      // 4. Now release the OLD host switch while prompt hook is still held in admission await
      hold.resolve();
      await retryPromise;

      // The old switch must be suppressed: decision is NOT mutated to retry
      expect(oldSwitchEvent.decision).toEqual({ retry: false });

      // 5. Fail the prompt admission (e.g. permission check or profile failure)
      admission.reject(new Error('admission refused: permission denied'));
      await expect(promptPromise).rejects.toThrow(
        'admission refused: permission denied',
      );
      ctx.session.get = originalSessionGet;

      // 6. The next request fails after a queued prompt is prepared but not
      // delivered. Its retry can still descend without resetting the budget.
      await primary();
      await promptHook({
        sessionID: sid,
        messageID: 'msg_prompt_queued',
        prompt: { text: 'queued external prompt' },
      });
      const subsequentDecision = { retry: true, delay: 500 };
      const subsequentEvent = { ...request, decision: subsequentDecision };
      await retryHook(subsequentEvent);

      expect(switchCalls).toHaveLength(2);
      expect(switchCalls[1]).toEqual({
        sessionID: sid,
        model: { providerID: 'openai', id: 'gpt-4o' },
      });
      expect(subsequentEvent.decision).toEqual({ retry: true, delay: 500 });
    } finally {
      hold.resolve();
      admission.resolve();
      await cleanup();
    }
  });

  describe('inherited subagent parent model (ARGUS-1902-01)', () => {
    const PARENT = 'ses_inherit_parent';
    const CHILD = 'ses_inherit_child';
    const TURN = { providerID: 'turn', id: 'parent-turn', variant: 'high' };

    const setupInherit = async (pinned?: Record<string, unknown>) => {
      await Bun.write(
        path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
        JSON.stringify({
          companion: { enabled: false },
          agents: { explorer: { inheritModelFrom: 'session' } },
        }),
      );
      const { ctx, calls } = makeMockV2Context(projectDir);
      // Native Session.Info has no model unless the creator selected one.
      (ctx.session as unknown as Record<string, unknown>).get = async ({
        sessionID,
      }: {
        sessionID: string;
      }) =>
        sessionID === CHILD
          ? {
              id: CHILD,
              parentID: PARENT,
              directory: projectDir,
              agent: 'explorer',
            }
          : {
              id: sessionID,
              directory: projectDir,
              agent: 'orchestrator',
              ...(sessionID === PARENT && pinned ? { model: pinned } : {}),
            };
      const childRecord = async () =>
        (await ctx.storage.get(`session-preset/v1/${CHILD}`)) as
          | Record<string, unknown>
          | undefined;
      const nativeInputs: Array<Record<string, unknown>> = [];
      const native = {
        description: 'native subagent',
        execute: async (input: unknown, context: unknown): Promise<unknown> => {
          nativeInputs.push({ ...(input as Record<string, unknown>) });
          await (
            context as {
              progress: (update: Record<string, unknown>) => Promise<void>;
            }
          ).progress({ sessionID: CHILD, status: 'running' });
          return { sessionID: CHILD, status: 'running', output: 'running' };
        },
      };
      (ctx.tool as unknown as Record<string, unknown>).transform = async (
        cb: (draft: unknown) => void,
      ) => {
        cb({
          add: () => {},
          update: (id: string, update: (candidate: unknown) => void) => {
            if (id === 'subagent') update(native);
          },
          get: (id: string) => (id === 'subagent' ? native : undefined),
        });
        return { dispose() {} };
      };
      const cleanup = await createV2Setup()(ctx);
      const observe = async (
        sessionID: string,
        model: Record<string, unknown> = TURN,
      ) =>
        calls.contextHookCb?.({
          sessionID,
          agent: 'orchestrator',
          model,
          options: {},
          system: [],
          tools: {},
          messages: [],
        });
      const launch = async (input: Record<string, unknown> = {}) => {
        const event = {
          tool: 'subagent',
          sessionID: PARENT,
          agent: 'orchestrator',
          messageID: 'msg_inherit_assistant',
          id: 'call_inherit',
          input: {
            agent: 'explorer',
            description: 'inherit probe',
            prompt: 'Work',
            ...input,
          } as Record<string, unknown>,
        };
        const before = calls.toolBeforeCb;
        if (!before) throw new Error('tool:execute.before not captured');
        await before(event);
        return event;
      };
      const execute = (event: { id: string; input: unknown }) =>
        native.execute(event.input, {
          sessionID: PARENT,
          id: event.id,
          signal: new AbortController().signal,
          progress: async () => {},
        });
      return {
        cleanup,
        observe,
        launch,
        execute,
        childRecord,
        nativeInputs,
      };
    };

    test('an unpinned parent delegates on the model its current turn runs', async () => {
      const t = await setupInherit();
      try {
        await t.observe(PARENT);
        await t.observe('ses_inherit_other', { providerID: 'other', id: 'x' });
        const event = await t.launch();
        expect(event.input.model).toBe('turn/parent-turn#high');
        await t.execute(event);
        expect(t.nativeInputs.at(-1)?.model).toBe('turn/parent-turn#high');
        expect((await t.childRecord())?.inheritedProviderID).toBe('turn');
      } finally {
        await t.cleanup();
      }
    }, 20_000);

    test('a persisted parent model keeps precedence over the observed turn', async () => {
      const t = await setupInherit({
        providerID: 'pinned',
        id: 'parent-pin',
        variant: 'default',
      });
      try {
        await t.observe(PARENT);
        const event = await t.launch();
        expect(event.input.model).toBe('pinned/parent-pin');
      } finally {
        await t.cleanup();
      }
    }, 20_000);

    test('an explicit per-call model wins and keeps the inherited origin', async () => {
      const t = await setupInherit();
      try {
        await t.observe(PARENT);
        const event = await t.launch({ model: 'explicit/choice' });
        expect(event.input.model).toBe('explicit/choice');
        await t.execute(event);
        expect(await t.childRecord()).toMatchObject({
          explicitModel: true,
          preserveModel: true,
          inheritedProviderID: 'turn',
        });
      } finally {
        await t.cleanup();
      }
    }, 20_000);

    test('an unresolvable parent model still refuses before the executor', async () => {
      const t = await setupInherit();
      try {
        // Another session's observed model must not stand in for the parent's.
        await t.observe('ses_inherit_other', { providerID: 'other', id: 'x' });
        await expect(t.launch()).rejects.toThrow(
          'Inherited subagent parent model unavailable',
        );
      } finally {
        await t.cleanup();
      }
    }, 20_000);
  });
});

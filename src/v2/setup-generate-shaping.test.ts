/**
 * Capture the real setup callbacks: context and generate preserve native
 * system parts and apply inference options; only context shapes messages.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { PHASE_REMINDER_METADATA_KEY } from '../hooks/phase-reminder';
import { createV2Setup } from './setup';
import type { V2Context, V2SessionContextEvent } from './types';

/** Event stream that never yields (the pump parks until dispose). */
function neverIterable(): AsyncIterable<Record<string, unknown>> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () =>
        new Promise<IteratorResult<Record<string, unknown>>>(() => {}),
      return: () =>
        Promise.resolve({ value: undefined, done: true } as IteratorResult<
          Record<string, unknown>
        >),
    }),
  };
}

type ShapeCb = (event: V2SessionContextEvent) => Promise<void>;

// Native baseTranscript shape: registered agent.system followed by joined
// instructions, with host-owned cache hints and instruction source metadata.
const HOST_SYSTEM = [
  {
    type: 'text' as const,
    text: 'host agent system prompt',
    cache: { type: 'ephemeral' },
  },
  {
    type: 'text' as const,
    text: '<env>fixture</env>\n\nhost system rules',
    cache: { type: 'persistent' },
    metadata: {
      experimental: {
        instructions: [
          { key: 'env', text: '<env>fixture</env>' },
          { key: 'AGENTS.md', text: 'host system rules' },
        ],
      },
    },
  },
];

function makeRequest(agent: string) {
  return {
    sessionID: 'ses_gen_shape',
    agent,
    model: {
      id: 'claude-sonnet-4.6',
      providerID: 'github-copilot',
    },
    options: { hostOption: 'keep' } as Record<string, unknown>,
    system: structuredClone(HOST_SYSTEM),
    messages: [
      {
        id: 'msg_1',
        role: 'user',
        content: [{ type: 'text', text: 'warm up' }],
        sessionID: 'ses_gen_shape',
        agent,
      },
    ],
    tools: {},
  };
}

describe('createV2Setup generate hook shaping', () => {
  let originalEnv: typeof process.env;
  let fixtureRoot: string;
  let projectDir: string;
  let configDir: string;
  let logDir: string;

  beforeEach(async () => {
    originalEnv = { ...process.env };
    fixtureRoot = await mkdtemp(path.join(tmpdir(), 'omo-v2-generate-'));
    projectDir = path.join(fixtureRoot, 'project');
    configDir = path.join(fixtureRoot, 'config');
    logDir = path.join(fixtureRoot, 'logs');
    await mkdir(configDir, { recursive: true });
    // Real configured inference options make profile parity non-vacuous.
    await Bun.write(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        agents: {
          orchestrator: {
            temperature: 0.3,
            options: { textVerbosity: 'low' },
          },
        },
      }),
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

  function makeCtx(): {
    ctx: V2Context;
    hooks: string[];
    getContextCb: () => ShapeCb | undefined;
    getGenerateCb: () => ShapeCb | undefined;
  } {
    const hooks: string[] = [];
    let contextCb: ShapeCb | undefined;
    let generateCb: ShapeCb | undefined;
    const stored = new Map<string, unknown>();
    const ctx = {
      app: { name: 'opencode', version: 'v2-generate-test' },
      options: {},
      model: { list: async () => ({ data: [] }) },
      permission: {
        list: async () => [],
        get: async () => ({}),
        reply: async () => ({}),
        assert: async () => {},
      },
      rpc: { register: async () => ({ dispose() {} }) },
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
          id: 'proj_generate',
          directory: projectDir,
          canonical: projectDir,
        },
      },
      mcp: {
        transform: async (
          cb: (draft: {
            list: () => [];
            get: (name: string) => undefined;
            set: (name: string, config: unknown) => void;
            update: () => void;
            remove: () => void;
          }) => void,
        ) => {
          cb({
            list: () => [],
            get: () => undefined,
            set: () => {},
            update: () => {},
            remove: () => {},
          });
          return { dispose: () => {} };
        },
        reload: async () => {},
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
          return { dispose: () => {} };
        },
        reload: async () => ({}),
        list: async () => [],
      },
      command: {
        transform: async (
          cb: (draft: { add: (def: unknown) => void }) => void,
        ) => {
          cb({ add: () => {} });
          return { dispose: () => {} };
        },
        list: async () => [],
      },
      tool: {
        transform: async (
          cb: (draft: {
            add: (tool: unknown) => void;
            get: (id: string) => undefined;
            update: (id: string, update: (tool: unknown) => void) => void;
          }) => void,
        ) => {
          cb({
            add: () => {},
            get: () => undefined,
            update: () => {},
          });
          return { dispose: () => {} };
        },
        hook: async () => ({ dispose: () => {} }),
      },
      skill: {
        transform: async (
          cb: (draft: { add: (skill: unknown) => void }) => void,
        ) => {
          cb({ add: () => {} });
          return { dispose: () => {} };
        },
        list: async () => [],
        reload: async () => {},
      },
      session: {
        hook: async (name: string, cb: ShapeCb) => {
          hooks.push(name);
          if (name === 'context') contextCb = cb;
          if (name === 'generate') generateCb = cb;
          return { dispose: () => {} };
        },
        get: async () => ({}),
        context: async () => [],
        list: async () => ({ data: [], cursor: {} }),
        prompt: async () => ({}),
        synthetic: async () => ({}),
        interrupt: async () => ({}),
        update: async () => ({}),
        switchModel: async () => {},
        switchAgent: async () => ({}),
        wait: async () => {},
      },
      event: { subscribe: () => neverIterable() },
    } as unknown as V2Context;
    return {
      ctx,
      hooks,
      getContextCb: () => contextCb,
      getGenerateCb: () => generateCb,
    };
  }

  test.each(['orchestrator', 'title'])(
    '%s: context and generate preserve native system references and options parity',
    async (agent) => {
      const { ctx, hooks, getContextCb, getGenerateCb } = makeCtx();
      const cleanup = await createV2Setup()(ctx);
      try {
        expect(hooks).toContain('context');
        expect(hooks).toContain('generate');
        const contextCb = getContextCb();
        const generateCb = getGenerateCb();
        if (!contextCb || !generateCb) {
          throw new Error('session hooks not captured');
        }

        const contextEvent = makeRequest(agent);
        const generateEvent = makeRequest(agent);
        const systems = [contextEvent.system, generateEvent.system];
        const parts = systems.map((system) => [...system]);
        const bytes = systems.map((system) => JSON.stringify(system));
        const cache = systems.map((system) => system.map((part) => part.cache));
        const metadata = systems.map((system) =>
          system.map((part) => part.metadata),
        );

        await contextCb(contextEvent);
        await generateCb(generateEvent);

        for (const [index, event] of [contextEvent, generateEvent].entries()) {
          expect(event.system).toBe(systems[index]);
          expect(event.system).toEqual(HOST_SYSTEM);
          expect(JSON.stringify(event.system)).toBe(bytes[index]);
          for (const [partIndex, part] of event.system.entries()) {
            expect(part).toBe(parts[index]?.[partIndex]);
            expect(part.cache).toBe(cache[index]?.[partIndex]);
            expect(part.metadata).toBe(metadata[index]?.[partIndex]);
          }
        }
        expect(generateEvent.system).toEqual(contextEvent.system);
        const expectedOptions =
          agent === 'orchestrator'
            ? { hostOption: 'keep', textVerbosity: 'low', temperature: 0.3 }
            : { hostOption: 'keep' };
        expect(contextEvent.options).toEqual(expectedOptions);
        expect(generateEvent.options).toEqual(expectedOptions);
      } finally {
        await cleanup();
      }
    },
    20_000,
  );

  test('context still shapes messages while generate preserves them', async () => {
    const { ctx, getContextCb, getGenerateCb } = makeCtx();
    const cleanup = await createV2Setup()(ctx);
    try {
      const contextCb = getContextCb();
      const generateCb = getGenerateCb();
      if (!contextCb || !generateCb) {
        throw new Error('session hooks not captured');
      }

      const contextEvent = makeRequest('orchestrator');
      const generateEvent = makeRequest('orchestrator');
      const messages = generateEvent.messages;
      const message = messages[0];
      const content = message?.content;
      const part = content?.[0];
      const bytes = JSON.stringify(messages);
      const tools = generateEvent.tools;

      await contextCb(contextEvent);
      await generateCb(generateEvent);

      expect(JSON.stringify(contextEvent.messages)).toContain(
        PHASE_REMINDER_METADATA_KEY,
      );
      expect(generateEvent.messages).toBe(messages);
      expect(generateEvent.messages[0]).toBe(message);
      expect(generateEvent.messages[0]?.content).toBe(content);
      expect(generateEvent.messages[0]?.content[0]).toBe(part);
      expect(JSON.stringify(generateEvent.messages)).toBe(bytes);
      expect(generateEvent.tools).toBe(tools);
    } finally {
      await cleanup();
    }
  }, 20_000);
});

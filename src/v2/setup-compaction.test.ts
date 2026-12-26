/**
 * v2 compaction hook bridge (`ctx.session.hook("compaction")`).
 *
 * Coverage:
 * - stale tags are stripped and the stable phase anchor is rebuilt. Job
 *   boards and untagged content survive to bridge running-job state into
 *   the summary
 * - read-only guarantees: `system` is never modified and `result` is
 *   never set (host-owned; open host bug — the compaction system prompt
 *   may be absent, so the bridge must not add or rewrite one)
 * - registration contract: a host that rejects the hook
 *   name fails setup loudly — the error propagates instead of being
 *   swallowed with a fallback log (mirrors the model.request contract
 *   test in setup.e2e.test.ts)
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readdirSync as readDirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { createTaggedSyntheticPart } from '../hooks/cache-safe-injection';
import { GOAL_POINTER_METADATA_KEY } from '../hooks/deepwork-goal';
import { PHASE_REMINDER_METADATA_KEY } from '../hooks/phase-reminder';
import { BACKGROUND_JOB_BOARD_METADATA_KEY } from '../hooks/volatile-message';
import { INTERNAL_INITIATOR_METADATA_KEY } from '../utils/internal-initiator';
import { flushLoggerForTesting } from '../utils/logger';
import { CONTINUE_WAKE } from './internal-admissions';
import { createSessionCompactionBridge, createV2Setup } from './setup';
import type { V2Context, V2SessionCompactionEvent } from './types';

function makeCompactionEvent(
  messages: Array<{ id?: string; role: string; content: unknown[] }>,
  overrides?: Partial<V2SessionCompactionEvent>,
): V2SessionCompactionEvent {
  return {
    sessionID: 'ses_compact',
    model: { providerID: 'test', id: 'chat' },
    system: [{ type: 'text', text: 'HOST SYSTEM' }],
    tools: {},
    messages: messages as V2SessionCompactionEvent['messages'],
    ...overrides,
  };
}

describe('createSessionCompactionBridge', () => {
  test('strips phase reminders but keeps job boards and untagged content', async () => {
    const userText = { type: 'text', text: 'real user text' };
    const commandPart = {
      type: 'text',
      text: 'DEEPWORK EXPANDED',
      synthetic: true,
    };
    const board = createTaggedSyntheticPart({
      text: 'BOARD',
      metadataKey: BACKGROUND_JOB_BOARD_METADATA_KEY,
    });
    const user = {
      id: 'msg_1',
      role: 'user',
      content: [
        userText,
        createTaggedSyntheticPart({
          text: 'PHASE REMINDER',
          metadataKey: PHASE_REMINDER_METADATA_KEY,
        }),
        createTaggedSyntheticPart({
          text: 'GOAL POINTER',
          metadataKey: GOAL_POINTER_METADATA_KEY,
        }),
        board,
        commandPart,
      ],
    };
    const assistantBoard = createTaggedSyntheticPart({
      text: 'BOARD 2',
      metadataKey: BACKGROUND_JOB_BOARD_METADATA_KEY,
    });
    const assistant = {
      id: 'msg_2',
      role: 'assistant',
      content: [{ type: 'text', text: 'assistant text' }, assistantBoard],
    };
    const event = makeCompactionEvent([user, assistant]);

    await createSessionCompactionBridge()(event);

    expect(event.messages).toHaveLength(2);
    // Message envelope identity and order are preserved.
    expect(event.messages[0]).toBe(user);
    expect(event.messages[1]).toBe(assistant);
    // Untagged parts survive with their original object identity
    // (user text AND the untagged synthetic command part).
    expect(user.content).toEqual([userText, board, commandPart]);
    expect(user.content[0]).toBe(userText);
    expect(user.content[1]).toBe(board);
    expect(user.content[2]).toBe(commandPart);
    expect(assistant.content).toEqual([
      { type: 'text', text: 'assistant text' },
      assistantBoard,
    ]);
    expect(assistant.content[1]).toBe(assistantBoard);
  });

  test('keeps a board-only trailing message but drops a reminder-only message', async () => {
    const real = {
      id: 'msg_1',
      role: 'user',
      content: [{ type: 'text', text: 'hi' }],
    };
    const volatile = {
      id: 'msg_2',
      role: 'user',
      content: [
        createTaggedSyntheticPart({
          text: 'volatile board',
          metadataKey: BACKGROUND_JOB_BOARD_METADATA_KEY,
        }),
      ],
    };
    const reminder = {
      id: 'msg_3',
      role: 'user',
      content: [
        createTaggedSyntheticPart({
          text: 'phase',
          metadataKey: PHASE_REMINDER_METADATA_KEY,
        }),
      ],
    };
    const event = makeCompactionEvent([real, volatile, reminder]);

    await createSessionCompactionBridge()(event);

    expect(event.messages).toHaveLength(2);
    expect(event.messages[0]).toBe(real);
    expect(event.messages[1]).toBe(volatile);
    expect(real.content).toEqual([{ type: 'text', text: 'hi' }]);
  });

  test('leaves system untouched and never sets result', async () => {
    const system: V2SessionCompactionEvent['system'] = [
      { type: 'text', text: 'HOST SYSTEM' },
    ];
    const message = {
      id: 'msg_1',
      role: 'user',
      content: [
        { type: 'text', text: 'user text' },
        createTaggedSyntheticPart({
          text: 'PHASE',
          metadataKey: PHASE_REMINDER_METADATA_KEY,
        }),
      ],
    };
    const event = makeCompactionEvent([message], { system });

    await createSessionCompactionBridge()(event);

    // Same reference AND same content — the bridge never rewrites the
    // compaction system prompt (host bug: it may be absent).
    expect(event.system).toBe(system);
    expect(event.system).toEqual([{ type: 'text', text: 'HOST SYSTEM' }]);
    expect(Object.hasOwn(event, 'result')).toBe(false);

    // A host-provided result is read-only for the plugin too.
    const presetResult = {
      summary: 'host result',
      native: { messages: [{ role: 'user', content: 'replacement window' }] },
      metadata: { keepID: 'msg_kept' },
    };
    const message2 = {
      id: 'msg_1',
      role: 'user',
      content: [{ type: 'text', text: 'user text' }],
    };
    const event2 = makeCompactionEvent([message2], { result: presetResult });

    await createSessionCompactionBridge()(event2);

    expect(event2.result).toBe(presetResult);
    expect(event2.result).toEqual({
      summary: 'host result',
      native: { messages: [{ role: 'user', content: 'replacement window' }] },
      metadata: { keepID: 'msg_kept' },
    });
  });

  test('plain messages without tags pass through unchanged', async () => {
    const user = {
      id: 'msg_1',
      role: 'user',
      content: [{ type: 'text', text: 'plain user text' }],
    };
    const marker = {
      id: 'msg_2',
      role: 'user',
      content: [
        {
          type: 'text',
          text: '<omos-cmd-command data-name="reflect">a b</omos-cmd-command>',
        },
      ],
    };
    const assistant = {
      id: 'msg_3',
      role: 'assistant',
      content: [{ type: 'text', text: 'assistant reply' }],
    };
    const event = makeCompactionEvent([user, marker, assistant]);

    await createSessionCompactionBridge()(event);

    expect(event.messages).toHaveLength(3);
    expect(event.messages[0]).toBe(user);
    expect(event.messages[1]).toBe(marker);
    expect(event.messages[2]).toBe(assistant);
    expect(user.content).toEqual([{ type: 'text', text: 'plain user text' }]);
    expect(marker.content).toEqual([
      {
        type: 'text',
        text: '<omos-cmd-command data-name="reflect">a b</omos-cmd-command>',
      },
    ]);
    expect(assistant.content).toEqual([
      { type: 'text', text: 'assistant reply' },
    ]);
  });

  test('malformed events resolve without throwing (fail-soft)', async () => {
    const bridge = createSessionCompactionBridge();
    await expect(
      bridge(undefined as unknown as V2SessionCompactionEvent),
    ).resolves.toBeUndefined();
    await expect(
      bridge({ sessionID: 's' } as unknown as V2SessionCompactionEvent),
    ).resolves.toBeUndefined();
    await expect(
      bridge({
        sessionID: 's',
        messages: 'nope',
      } as unknown as V2SessionCompactionEvent),
    ).resolves.toBeUndefined();
  });
});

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

type CompactionCb = (event: V2SessionCompactionEvent) => Promise<void>;

describe('createV2Setup compaction hook', () => {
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

  beforeEach(async () => {
    originalEnv = { ...process.env };
    fixtureRoot = await mkdtemp(path.join(tmpdir(), 'omo-v2-compaction-'));
    projectDir = path.join(fixtureRoot, 'project');
    configDir = path.join(fixtureRoot, 'config');
    logDir = path.join(fixtureRoot, 'logs');
    await Bun.write(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      // Minimal hermetic fixture (mirrors setup.e2e.test.ts): empty
      // plugin config, companion disabled.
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

  function makeCtx(options?: { rejectCompaction?: boolean }): {
    ctx: V2Context;
    hooks: string[];
    rejected: string[];
    getCompactionCb: () => CompactionCb | undefined;
    getContextCb: () => CompactionCb | undefined;
  } {
    const hooks: string[] = [];
    const rejected: string[] = [];
    let compactionCb: CompactionCb | undefined;
    let contextCb: CompactionCb | undefined;
    const ctx = {
      app: { name: 'opencode', version: 'v2-compaction-test' },
      rpc: { register: async () => ({ dispose() {} }) },
      options: {},
      model: {
        list: async () => ({
          data: [
            {
              providerID: 'other',
              id: 'chat',
              settings: { compaction: { type: 'native' } },
            },
            {
              providerID: 'test',
              id: 'chat',
              variants: [
                { id: 'replace', settings: { compaction: { type: 'native' } } },
              ],
            },
          ],
        }),
      },
      location: {
        directory: projectDir,
        project: {
          id: 'proj_compact',
          directory: projectDir,
          canonical: projectDir,
        },
      },
      mcp: {
        transform: async (
          cb: (draft: {
            list: () => [];
            set: (...args: unknown[]) => void;
          }) => void,
        ) => {
          cb({ list: () => [], set: () => {} });
          return { dispose: () => {} };
        },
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
      session: {
        get: async ({ sessionID }: { sessionID: string }) => ({
          id: sessionID,
        }),
        context: async () => [],
        hook: async (name: string, cb: (event: never) => Promise<void>) => {
          if (options?.rejectCompaction && name === 'compaction') {
            rejected.push(name);
            throw new Error(`unknown session hook: ${name}`);
          }
          hooks.push(name);
          if (name === 'compaction') {
            compactionCb = cb as unknown as CompactionCb;
          }
          if (name === 'context') {
            contextCb = cb as unknown as CompactionCb;
          }
          return { dispose: () => {} };
        },
        switchModel: async () => {},
      },
      event: { subscribe: () => neverIterable() },
    } as unknown as V2Context;
    return {
      ctx,
      hooks,
      rejected,
      getCompactionCb: () => compactionCb,
      getContextCb: () => contextCb,
    };
  }

  test('the first summary reuses the primary phase prefix after an agent switch', async () => {
    const { ctx, getContextCb, getCompactionCb } = makeCtx();
    ctx.session.context = async () => [
      { id: 'u1', type: 'user', text: 'first' },
      { type: 'agent-switched', previous: 'orchestrator', agent: 'build' },
      { id: 'u2', type: 'user', text: 'second' },
    ];
    const cleanup = await createV2Setup()(ctx);
    try {
      // The host builds each request from storage, without injected parts.
      const request = () => ({
        ...makeCompactionEvent([
          {
            id: 'u1',
            role: 'user',
            content: [{ type: 'text', text: 'first' }],
          },
          {
            id: 'u2',
            role: 'user',
            content: [{ type: 'text', text: 'second' }],
          },
        ]),
        agent: 'build',
      });
      const primary = request();
      const summary = request();
      const context = getContextCb();
      const compact = getCompactionCb();
      if (!context || !compact) throw new Error('missing session hook');
      await context(primary);
      expect(primary.messages[0].content).toHaveLength(2);
      await compact(summary);
      expect(summary.messages[0].content).toEqual(primary.messages[0].content);
      expect(summary.messages[1].content).toHaveLength(1);
      await compact(summary);
      expect(summary.messages[0].content).toEqual(primary.messages[0].content);
    } finally {
      await cleanup();
    }
  });

  async function disableHooks(...hooks: string[]) {
    await Bun.write(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        disabled_hooks: hooks,
      }),
    );
  }

  test('native replacement can replay untagged user text without persisting a reminder', async () => {
    const { ctx, getContextCb, getCompactionCb } = makeCtx();
    const text = { type: 'text', text: 'first' };
    const request = (content: unknown[]) =>
      makeCompactionEvent([{ id: 'u1', role: 'user', content }], {
        agent: 'orchestrator',
        model: { providerID: 'test', id: 'chat', variant: 'replace' },
      });
    const cleanup = await createV2Setup()(ctx);
    let replay: Array<{ type: string; text: unknown }>;
    try {
      const context = getContextCb();
      const compact = getCompactionCb();
      if (!context || !compact) throw new Error('missing session hook');
      const primary = request([text]);
      await context(primary);
      expect(primary.messages[0].content).toHaveLength(2);
      const native = request([...primary.messages[0].content]);
      await compact(native);
      // Responses can return every input_text part without Slim's metadata.
      replay = native.messages[0].content.map((part) => ({
        type: 'text',
        text: part.text,
      }));
      const enabled = request([...replay]);
      await context(enabled);
      expect(enabled.messages[0].content).toEqual(primary.messages[0].content);
    } finally {
      await cleanup();
    }

    await disableHooks('phase-reminder');
    const disabled = makeCtx();
    const dispose = await createV2Setup()(disabled.ctx);
    try {
      const context = disabled.getContextCb();
      if (!context) throw new Error('missing session hook');
      const next = request(replay);
      await context(next);
      expect(next.messages[0].content).toEqual([text]);
    } finally {
      await dispose();
    }
  });

  test('only a known summary request can restore the phase anchor', async () => {
    const { ctx, getCompactionCb } = makeCtx();
    const model = { providerID: 'test', id: 'chat' };
    const settings = { compaction: { type: 'native' } };
    const variants = [
      { id: 'inherit', settings: {} },
      { id: 'text', settings: { compaction: { type: 'summary' } } },
    ];
    let available = true;
    const cleanup = await createV2Setup()({
      ...ctx,
      model: {
        list: async () => ({
          data: available ? [{ ...model, settings, variants }] : [],
        }),
      },
    });
    try {
      const compact = getCompactionCb();
      if (!compact) throw new Error('missing compaction hook');
      const content = async (variant: string, result?: unknown) => {
        const event = makeCompactionEvent(
          [{ role: 'user', content: [{ type: 'text', text: 'first' }] }],
          { agent: 'orchestrator', model: { ...model, variant }, result },
        );
        await compact(event);
        return event.messages[0].content;
      };
      expect(await content('default')).toHaveLength(1);
      expect(await content('inherit')).toHaveLength(1);
      expect(await content('missing')).toHaveLength(1);
      expect(await content('text')).toHaveLength(2);
      expect(await content('text', { summary: 'done' })).toHaveLength(1);
      available = false;
      expect(await content('text')).toHaveLength(1);
    } finally {
      await cleanup();
    }
  });

  test('a disabled phase reminder stays off for orchestrator summaries', async () => {
    await disableHooks('phase-reminder');
    const { ctx, getCompactionCb } = makeCtx();
    const cleanup = await createV2Setup()(ctx);
    try {
      const event = makeCompactionEvent(
        [{ role: 'user', content: [{ type: 'text', text: 'first' }] }],
        { agent: 'orchestrator' },
      );
      const compact = getCompactionCb();
      if (!compact) throw new Error('missing compaction hook');
      await compact(event);
      expect(event.messages[0].content).toEqual([
        { type: 'text', text: 'first' },
      ]);
    } finally {
      await cleanup();
    }
  });

  test('fallback strips empty continuation wakes with all prompt tags off', async () => {
    await disableHooks('phase-reminder', 'council-inject', 'deepwork-goal');
    const { ctx, getCompactionCb } = makeCtx();
    const cleanup = await createV2Setup()(ctx);
    try {
      const compact = getCompactionCb();
      if (!compact) throw new Error('missing compaction hook');
      const event = makeCompactionEvent([], { agent: 'orchestrator' });
      event.messages.push({
        role: 'user',
        metadata: {
          [INTERNAL_INITIATOR_METADATA_KEY]: true,
          [CONTINUE_WAKE]: 'step-1',
        },
        content: [{ type: 'text', text: '' }],
      });
      await compact(event);
      expect(event.messages).toEqual([]);
    } finally {
      await cleanup();
    }
  });

  test('registers the compaction hook; the registered callback keeps the board', async () => {
    const { ctx, hooks, getCompactionCb, getContextCb } = makeCtx();
    const cleanup = await createV2Setup()(ctx);

    try {
      expect(hooks).toContain('context');
      expect(hooks).toContain('retry');
      expect(hooks).toContain('compaction');
      expect(getContextCb()).toBeFunction();
      const cb = getCompactionCb();
      expect(cb).toBeFunction();
      if (!cb) throw new Error('compaction hook not captured');

      const message = {
        id: 'msg_1',
        role: 'user',
        content: [
          { type: 'text', text: 'user text' },
          createTaggedSyntheticPart({
            text: 'BOARD',
            metadataKey: BACKGROUND_JOB_BOARD_METADATA_KEY,
          }),
        ],
      };
      const event = makeCompactionEvent([message]);
      await cb(event);
      expect(message.content).toEqual([
        { type: 'text', text: 'user text' },
        createTaggedSyntheticPart({
          text: 'BOARD',
          metadataKey: BACKGROUND_JOB_BOARD_METADATA_KEY,
        }),
      ]);

      await flushLoggerForTesting();
      expect(readPluginLog()).toContain(
        '[v2] compaction bridge registered (session.compaction)',
      );
    } finally {
      await cleanup();
    }
  }, 20_000);

  test('host rejecting the compaction hook name fails setup loudly', async () => {
    // Hook-name rejection is a host contract
    // violation, not a degrade path — the error propagates out of setup
    // instead of being swallowed with a fallback log line.
    const { ctx, hooks, rejected, getContextCb } = makeCtx({
      rejectCompaction: true,
    });
    await expect(createV2Setup()(ctx)).rejects.toThrow(
      'unknown session hook: compaction',
    );

    // The compaction registration was attempted exactly once and
    // rejected; bridges registered before the failure are intact.
    expect(rejected).toEqual(['compaction']);
    expect(hooks).toContain('context');
    expect(getContextCb()).toBeFunction();

    await flushLoggerForTesting();
    const logText = readPluginLog();
    expect(logText).not.toContain('compaction sees tagged content');
    expect(logText).not.toContain(
      '[v2] compaction bridge registered (session.compaction)',
    );
  }, 20_000);
});

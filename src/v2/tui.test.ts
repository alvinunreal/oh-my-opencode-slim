import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { RGBA, TextAttributes } from '@opentui/core';
import { testRender } from '@opentui/solid';
import { createSignal } from 'solid-js';
import type { PluginConfig } from '../config';
import { TmuxMultiplexer } from '../multiplexer/tmux';
import baseTui, { readTuiGates } from '../tui';
import {
  recordTuiAgentActivity,
  recordTuiAgentModel,
  recordTuiAgentModels,
  recordTuiSessionParent,
} from '../tui-state';
import { tick } from '../utils/test-timers';
import {
  notifyConfigChanged,
  registerConfigChangeListener,
} from './config-change-coordinator';
import tui2Plugin from './tui';
import { runPresetFlow, type V2TuiPluginContext } from './tui-impl';

function makeConfig(): PluginConfig {
  return {
    preset: 'balanced',
    presets: {
      balanced: {
        orchestrator: { model: 'anthropic/claude-sonnet-4-5' },
        explorer: { model: 'openai/gpt-5-mini' },
      },
      cheap: {
        orchestrator: { model: 'openai/gpt-5-mini', temperature: 0.4 },
      },
    },
  } as PluginConfig;
}

function userConfigPath(): string {
  return path.join(
    process.env.OPENCODE_CONFIG_DIR ?? '',
    'oh-my-opencode-slim.json',
  );
}

function writeUserConfig(content: Record<string, unknown>): void {
  fs.writeFileSync(userConfigPath(), JSON.stringify(content, null, 2));
}

function readUserConfig(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(userConfigPath(), 'utf-8')) as Record<
    string,
    unknown
  >;
}

/** Polls a predicate until it holds; fails loudly on timeout. */
async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('waitFor timed out');
}

describe('v2 tui preset plugin', () => {
  let configHome: string;
  let projectDir: string;
  let originalEnv: typeof process.env;

  beforeEach(() => {
    originalEnv = { ...process.env };
    delete process.env.OH_MY_OPENCODE_SLIM_PANE_VIEWER;
    configHome = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-tui2-cfg-'));
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-tui2-proj-'));
    process.env.OPENCODE_CONFIG_DIR = configHome;
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
    fs.rmSync(configHome, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
  });

  describe('runPresetFlow', () => {
    interface ScriptedCtx {
      ctx: {
        location: { directory: string };
        agent?: { reload: () => Promise<void> };
        ui: {
          dialog?: {
            select: (args: unknown) => Promise<string | undefined>;
            prompt: (args: unknown) => Promise<string | undefined>;
            confirm: (args: unknown) => Promise<boolean | undefined>;
          };
          toast?: { show: (toast: { message: string }) => void };
        };
      };
      toasts: string[];
      selectCalls: unknown[];
      promptCalls: unknown[];
      selectTitles: () => string[];
      reloadCalls: () => number;
    }

    function makeStubCtx(
      script: {
        selects?: Array<string | undefined>;
        prompts?: Array<string | undefined>;
        confirms?: Array<boolean | undefined>;
      } = {},
      options: {
        withToast?: boolean;
        withDialogs?: boolean;
        withReload?: boolean;
      } = {},
    ): ScriptedCtx {
      const {
        withToast = true,
        withDialogs = true,
        withReload = true,
      } = options;
      const selects = [...(script.selects ?? [])];
      const prompts = [...(script.prompts ?? [])];
      const confirms = [...(script.confirms ?? [])];
      const toasts: string[] = [];
      const selectCalls: unknown[] = [];
      const promptCalls: unknown[] = [];
      let reloadCalls = 0;
      const ctx = {
        location: { directory: projectDir },
        ...(withReload
          ? {
              agent: {
                reload: async () => {
                  reloadCalls += 1;
                },
              },
            }
          : {}),
        ui: {
          ...(withDialogs
            ? {
                dialog: {
                  select: async (args: unknown) => {
                    selectCalls.push(args);
                    return selects.shift();
                  },
                  prompt: async (args: unknown) => {
                    promptCalls.push(args);
                    return prompts.shift();
                  },
                  confirm: async (args: unknown) => {
                    void args;
                    return confirms.shift();
                  },
                },
              }
            : {}),
          ...(withToast
            ? {
                toast: {
                  show: (toast: { message: string }) => {
                    toasts.push(toast.message);
                  },
                },
              }
            : {}),
        },
      };
      return {
        ctx,
        toasts,
        selectCalls,
        promptCalls,
        selectTitles: () =>
          selectCalls.map((call) => (call as { title?: string }).title ?? ''),
        reloadCalls: () => reloadCalls,
      };
    }

    /** Route the stub to a session and answer the session-preset RPC. */
    function attachSessionRpc(
      stub: ScriptedCtx,
      options: { sessionID?: string } = {},
    ) {
      const sessionID = options.sessionID ?? 'visible-root';
      const applies: unknown[] = [];
      Object.assign(stub.ctx.ui, {
        router: { current: () => ({ type: 'session', sessionID }) },
      });
      Object.assign(stub.ctx, {
        client: {
          rpc: () => ({
            read: async () => ({
              sessionID,
              status: 'unbound',
              presetName: null,
              affects: 'future-children-only',
            }),
            apply: async (input: unknown, applyOptions: unknown) => {
              applies.push({ input, options: applyOptions });
              return {
                sessionID,
                status: 'bound',
                presetName: (input as { presetName: string }).presetName,
                affects: 'future-children-only',
              };
            },
          }),
        },
      });
      return { applies };
    }

    test('opens the manager and applies the selected preset', async () => {
      writeUserConfig({
        preset: 'balanced',
        presets: {
          balanced: { orchestrator: { model: 'anthropic/claude-sonnet-4-5' } },
          cheap: { orchestrator: { model: 'openai/gpt-5-mini' } },
        },
      });
      const stub = makeStubCtx({
        selects: ['cheap', 'apply', 'global'],
        confirms: [true],
      });
      const unregister = registerConfigChangeListener(projectDir, () => ({
        ok: true,
      }));

      try {
        await runPresetFlow(stub.ctx);

        expect(stub.toasts).toHaveLength(1);
        expect(stub.toasts[0]).toContain('Saved preset "cheap"');
        expect(readUserConfig().preset).toBe('cheap');
      } finally {
        unregister();
      }
      expect(stub.selectTitles()[0]).toBe('Presets');
      const listArgs = stub.selectCalls[0] as {
        current?: string;
        options?: Array<{ title: string; value: string }>;
      };
      expect(listArgs.current).toBe('balanced');
      expect(listArgs.options?.map((option) => option.value)).toEqual([
        'balanced',
        'cheap',
        '__omo_new_preset__',
      ]);
      expect(listArgs.options?.[0]?.title).toContain('(default)');
      expect(stub.selectTitles()[1]).toBe('Preset: cheap');
    });

    test('applies a named preset to the visible session and leaves the default alone', async () => {
      writeUserConfig({
        preset: 'balanced',
        presets: {
          balanced: { orchestrator: { model: 'anthropic/claude-sonnet-4-5' } },
          cheap: { orchestrator: { model: 'openai/gpt-5-mini' } },
        },
      });
      const stub = makeStubCtx();
      const { applies } = attachSessionRpc(stub);

      await runPresetFlow(stub.ctx, 'cheap');

      expect(stub.selectCalls).toHaveLength(0);
      expect(applies).toEqual([
        {
          input: { sessionID: 'visible-root', presetName: 'cheap' },
          options: { location: { directory: projectDir } },
        },
      ]);
      expect(stub.toasts).toHaveLength(1);
      expect(stub.toasts[0]).toBe(
        'Applied preset "cheap" to this session\'s team.',
      );
      expect(readUserConfig().preset).toBe('balanced');
    });

    test('an unknown named preset binds nothing and lists the options', async () => {
      writeUserConfig({
        presets: { cheap: { orchestrator: { model: 'openai/gpt-5-mini' } } },
      });
      const stub = makeStubCtx();
      const { applies } = attachSessionRpc(stub);

      await runPresetFlow(stub.ctx, 'nope');

      expect(applies).toEqual([]);
      expect(stub.toasts).toHaveLength(1);
      expect(stub.toasts[0]).toContain('Preset "nope" not found.');
      expect(stub.toasts[0]).toContain('Available presets: cheap');
    });

    test('a refused session binding surfaces the server reason and writes nothing', async () => {
      writeUserConfig({
        preset: 'balanced',
        presets: { cheap: { orchestrator: { model: 'openai/gpt-5-mini' } } },
      });
      const stub = makeStubCtx();
      Object.assign(stub.ctx.ui, {
        router: { current: () => ({ type: 'session', sessionID: 'child-1' }) },
      });
      Object.assign(stub.ctx, {
        client: {
          rpc: () => ({
            read: async () => ({
              sessionID: 'child-1',
              status: 'unbound',
              presetName: null,
              affects: 'future-children-only',
            }),
            apply: async () => {
              throw new Error('Cannot apply to an unbound child');
            },
          }),
        },
      });

      await runPresetFlow(stub.ctx, 'cheap');

      expect(stub.toasts).toEqual([
        'Preset "cheap" was not applied: Cannot apply to an unbound child',
      ]);
      expect(readUserConfig().preset).toBe('balanced');
    });

    test('a named preset on the home screen applies nothing', async () => {
      writeUserConfig({
        presets: { cheap: { orchestrator: { model: 'openai/gpt-5-mini' } } },
      });
      const stub = makeStubCtx();
      Object.assign(stub.ctx.ui, {
        router: { current: () => ({ type: 'home' }) },
      });

      await runPresetFlow(stub.ctx, 'cheap');

      expect(stub.toasts).toEqual([
        'No session is displayed. Open a conversation first. Nothing was applied.',
      ]);
      expect(readUserConfig().preset).toBeUndefined();
    });

    test('a host without session-preset RPC reports it instead of writing a default', async () => {
      writeUserConfig({
        presets: { cheap: { orchestrator: { model: 'openai/gpt-5-mini' } } },
      });
      const stub = makeStubCtx();
      Object.assign(stub.ctx.ui, {
        router: { current: () => ({ type: 'session', sessionID: 'root' }) },
      });

      await runPresetFlow(stub.ctx, 'cheap');

      expect(stub.toasts).toHaveLength(1);
      expect(stub.toasts[0]).toContain(
        'Session presets are unavailable on this server',
      );
      expect(readUserConfig().preset).toBeUndefined();
    });

    test('a named preset never writes config, so no config listener fires', async () => {
      writeUserConfig({
        preset: 'old',
        presets: { cheap: { orchestrator: { model: 'openai/gpt-5-mini' } } },
      });
      let notifications = 0;
      const unregister = registerConfigChangeListener(projectDir, () => {
        notifications += 1;
        return { ok: true };
      });
      const stub = makeStubCtx();
      attachSessionRpc(stub);

      try {
        await runPresetFlow(stub.ctx, 'cheap');
      } finally {
        unregister();
      }

      expect(notifications).toBe(0);
      expect(readUserConfig().preset).toBe('old');
    });

    test('cancels silently when the manager is dismissed', async () => {
      writeUserConfig({
        presets: { cheap: { orchestrator: { model: 'openai/gpt-5-mini' } } },
      });
      const stub = makeStubCtx({ selects: [undefined] });

      await runPresetFlow(stub.ctx);

      expect(stub.toasts).toEqual([]);
      expect(readUserConfig().preset).toBeUndefined();
    });

    test('bare /preset reads the current route and applies only its session through RPC', async () => {
      writeUserConfig(makeConfig() as unknown as Record<string, unknown>);
      const before = fs.readFileSync(userConfigPath(), 'utf-8');
      const stub = makeStubCtx({
        selects: ['cheap', 'apply', 'session'],
        confirms: [true],
      });
      const reads: unknown[] = [];
      const applies: unknown[] = [];
      Object.assign(stub.ctx.ui, {
        router: {
          current: () => ({ type: 'session', sessionID: 'visible-root' }),
        },
      });
      Object.assign(stub.ctx, {
        client: {
          rpc: (contract: { id: string }) => {
            expect(contract.id).toBe('oh-my-opencode-slim.session-preset.v1');
            return {
              read: async (input: unknown, options: unknown) => {
                reads.push({ input, options });
                return {
                  sessionID: 'visible-root',
                  status: 'unbound',
                  presetName: null,
                  affects: 'future-children-only',
                };
              },
              apply: async (input: unknown, options: unknown) => {
                applies.push({ input, options });
                return {
                  sessionID: 'visible-root',
                  status: 'bound',
                  presetName: 'cheap',
                  affects: 'future-children-only',
                };
              },
            };
          },
        },
      });
      await runPresetFlow(stub.ctx);
      expect(reads).toEqual([
        {
          input: { sessionID: 'visible-root' },
          options: {
            location: { directory: projectDir },
            signal: expect.any(AbortSignal),
          },
        },
      ]);
      expect(applies).toEqual([
        {
          input: { sessionID: 'visible-root', presetName: 'cheap' },
          options: { location: { directory: projectDir } },
        },
      ]);
      expect(stub.toasts[0]).toContain('"cheap" applied.');
      expect(fs.readFileSync(userConfigPath(), 'utf-8')).toBe(before);
      expect(stub.reloadCalls()).toBe(0);
    });

    test('bare /preset on home rejects Current session without RPC or a global write', async () => {
      writeUserConfig(makeConfig() as unknown as Record<string, unknown>);
      const before = readUserConfig();
      const stub = makeStubCtx({ selects: ['cheap', 'apply', 'session'] });
      Object.assign(stub.ctx.ui, {
        router: { current: () => ({ type: 'home' }) },
      });
      await runPresetFlow(stub.ctx);
      expect(stub.toasts).toHaveLength(1);
      expect(stub.toasts[0]).toContain('No session is displayed');
      expect(readUserConfig()).toEqual(before);
    });

    test('opens the create prompt when no presets are configured', async () => {
      // An explicit (preset-less) user config stops the search before the
      // machine's real default config dir.
      writeUserConfig({});
      const stub = makeStubCtx({ prompts: [undefined] });

      await runPresetFlow(stub.ctx);

      expect(stub.selectCalls).toHaveLength(0);
      expect(
        (stub.promptCalls[0] as { title?: string } | undefined)?.title,
      ).toBe('Create new preset');
      // Cancelled create leaves the config untouched and closes the manager.
      expect(readUserConfig()).toEqual({});
    });

    test('applies a named preset without a toast surface', async () => {
      writeUserConfig({
        presets: { cheap: { orchestrator: { model: 'openai/gpt-5-mini' } } },
      });
      const stub = makeStubCtx({}, { withToast: false });
      const { applies } = attachSessionRpc(stub);

      await runPresetFlow(stub.ctx, 'cheap');

      expect(applies).toHaveLength(1);
    });

    test('guides when the host exposes no dialogs', async () => {
      writeUserConfig({
        presets: { cheap: { orchestrator: { model: 'openai/gpt-5-mini' } } },
      });
      const stub = makeStubCtx({}, { withDialogs: false });

      await runPresetFlow(stub.ctx);

      expect(stub.toasts).toHaveLength(1);
      expect(stub.toasts[0]).toContain('dialog API');
      expect(readUserConfig().preset).toBeUndefined();
    });

    test('toasts warning and does not persist when project config preset conflicts', async () => {
      const projectConfigDir = path.join(projectDir, '.opencode');
      fs.mkdirSync(projectConfigDir, { recursive: true });
      fs.writeFileSync(
        path.join(projectConfigDir, 'oh-my-opencode-slim.jsonc'),
        JSON.stringify({ preset: 'locked-by-project' }),
      );

      writeUserConfig({
        preset: 'old',
        presets: {
          cheap: { orchestrator: { model: 'openai/gpt-5-mini' } },
          'locked-by-project': {
            orchestrator: { model: 'anthropic/claude-sonnet-4-5' },
          },
        },
      });

      const stub = makeStubCtx({
        selects: ['cheap', 'apply', 'global'],
        confirms: [true],
      });
      await runPresetFlow(stub.ctx);

      expect(stub.toasts).toHaveLength(1);
      expect(stub.toasts[0]).toContain('project config (.opencode)');
      expect(stub.toasts[0]).toContain('"locked-by-project"');
      expect(readUserConfig().preset).toBe('old');
    });

    test('off mode refuses a named preset without session RPC', async () => {
      writeUserConfig({
        presets: { cheap: { orchestrator: { model: 'openai/gpt-5-mini' } } },
      });
      const stub = makeStubCtx();
      Object.assign(stub.ctx.ui, {
        router: {
          current: () => ({ type: 'session', sessionID: 'visible-root' }),
        },
      });
      const rpc = jest.fn();
      Object.assign(stub.ctx, { client: { rpc } });

      await runPresetFlow(stub.ctx, 'cheap', false);

      expect(rpc).not.toHaveBeenCalled();
      expect(stub.toasts).toHaveLength(1);
      expect(stub.toasts[0]).toContain('Session preset routing is disabled');
      expect(stub.toasts[0]).toContain('bare /preset');
    });

    test('off mode keeps global editing and hides session-only actions', async () => {
      writeUserConfig({
        preset: 'balanced',
        presets: {
          balanced: { orchestrator: { model: 'anthropic/claude-sonnet-4-5' } },
          cheap: { orchestrator: { model: 'openai/gpt-5-mini' } },
        },
      });
      const stub = makeStubCtx({
        selects: ['cheap', 'apply', 'global'],
        confirms: [true],
      });
      Object.assign(stub.ctx.ui, {
        router: {
          current: () => ({ type: 'session', sessionID: 'visible-root' }),
        },
      });
      const rpc = jest.fn();
      Object.assign(stub.ctx, { client: { rpc } });

      await runPresetFlow(stub.ctx, undefined, false);

      // No session binding read, no Current session scope, no New session.
      expect(rpc).not.toHaveBeenCalled();
      const actionMenus = stub.selectCalls
        .map((call) => call as { title?: string; options?: unknown[] })
        .filter((call) => call.title?.startsWith('Preset: '));
      const actionValues = actionMenus.flatMap((call) =>
        (call.options ?? []).map(
          (option) => (option as { value: string }).value,
        ),
      );
      expect(actionValues).not.toContain('new-session');
      const applyTarget = stub.selectCalls.find((call) =>
        (call as { title?: string }).title?.startsWith('Apply: '),
      ) as { options?: Array<{ value: string }> } | undefined;
      expect(applyTarget?.options?.map((option) => option.value)).toEqual([
        'global',
      ]);
      // The global default still updates.
      expect(readUserConfig().preset).toBe('cheap');
      expect(stub.toasts[0]).toContain('Saved preset "cheap"');
    });
  });

  describe('plugin module', () => {
    interface KeymapCommandStub {
      id?: string;
      title?: string;
      group?: string;
      palette?: boolean;
      slash?: { name: string; aliases?: string[]; arguments?: boolean };
      run: (input?: string) => void | Promise<void>;
    }

    interface SetupStub {
      ctx: Record<string, unknown>;
      slotClaims: Array<{ append?: string; render?: () => unknown }>;
      layers: Array<{ mode?: string; commands: KeymapCommandStub[] }>;
      renderAppSlot: () => void;
      keymapDisposed: () => boolean;
      slotDisposeCalls: () => number;
    }

    function makeSetupCtx(
      options: { keymap?: boolean; sessionDirectory?: string } = {},
    ): SetupStub {
      const { keymap = true, sessionDirectory } = options;
      const slotClaims: Array<{ append?: string; render?: () => unknown }> = [];
      const layers: SetupStub['layers'] = [];
      let slotDisposeCalls = 0;
      let keymapDisposed = false;
      const ctx: Record<string, unknown> = {
        location: { directory: projectDir },
        ...(sessionDirectory && {
          data: {
            session: {
              get: (id: string) => ({
                id,
                time: { created: 0 },
                location: { directory: sessionDirectory },
              }),
            },
          },
        }),
        renderer: { requestRender: () => {} },
        theme: {
          categorical: [
            {
              100: '#001100',
              200: '#002200',
              300: '#003300',
              400: RGBA.fromHex('#004400'),
              500: RGBA.fromInts(210, 80, 90),
              600: '#006600',
              700: '#007700',
              800: '#008800',
              900: '#009900',
            },
            {
              100: '#110000',
              200: '#220000',
              300: '#330000',
              400: RGBA.fromHex('#440000'),
              500: RGBA.fromInts(80, 170, 100),
              600: '#660000',
              700: '#770000',
              800: '#880000',
              900: '#990000',
            },
          ],
          hue: {
            interactive: {
              100: '#111111',
              200: RGBA.fromInts(70, 90, 210),
              300: '#333333',
              400: '#444444',
              500: '#555555',
              600: '#666666',
              700: '#777777',
              800: '#888888',
              900: '#999999',
            },
          },
          text: {
            base: '#f0f0f0',
            muted: '#8a8a8a',
            action: {
              primary: { base: RGBA.fromInts(10, 20, 30) },
              secondary: { base: RGBA.fromInts(40, 50, 60) },
            },
            feedback: {
              success: { base: '#12ab34' },
              warning: { base: '#de9b21' },
              error: { base: '#e11d48' },
              info: { base: '#0ea5e9' },
            },
          },
          background: { base: '#101010', raised: { base: '#202020' } },
          border: { base: '#3a3a3a' },
        },
        ui: {
          slot: (claim: { append?: string; render?: () => unknown }) => {
            slotClaims.push(claim);
            return () => {
              slotDisposeCalls += 1;
            };
          },
          router: {
            current: () => ({ type: 'home' }),
          },
        },
      };
      if (keymap) {
        ctx.keymap = {
          layer: (thunk: () => SetupStub['layers'][number]) => {
            layers.push(thunk());
            return {
              dispose: () => {
                keymapDisposed = true;
              },
            };
          },
        };
      }
      return {
        ctx,
        slotClaims,
        layers,
        renderAppSlot: () => {
          const claim = slotClaims.find((slot) => slot.append === 'app');
          claim?.render?.();
        },
        keymapDisposed: () => keymapDisposed,
        slotDisposeCalls: () => slotDisposeCalls,
      };
    }

    test('keeps the v1 dual contract and extends the v2 setup', () => {
      expect(tui2Plugin.id).toBe(baseTui.id);
      // The v1 factory is a thin delegate (the composition loads only when a
      // v1 host calls it), so identity is asserted on the contract shape.
      expect(tui2Plugin).not.toHaveProperty('tui');
      expect(typeof tui2Plugin.setup).toBe('function');
    });

    test('does not write an attachment when Companion is disabled', async () => {
      writeUserConfig({
        sidebar: false,
        companion: { enabled: false },
        autoUpdate: false,
      });
      const dataHome = path.join(configHome, 'data');
      process.env.XDG_DATA_HOME = dataHome;
      let cleanup: (() => void | Promise<void>) | undefined;
      try {
        cleanup = await tui2Plugin.setup(
          makeSetupCtx().ctx as unknown as V2TuiPluginContext,
        );
        expect(
          fs.existsSync(
            path.join(
              dataHome,
              'opencode',
              'storage',
              'oh-my-opencode-slim',
              'tui-attach',
            ),
          ),
        ).toBe(false);
      } finally {
        await cleanup?.();
      }
    });

    test('writes and removes the current TUI attachment when enabled', async () => {
      writeUserConfig({
        sidebar: false,
        companion: { enabled: true },
        autoUpdate: false,
      });
      const dataHome = path.join(configHome, 'enabled-data');
      process.env.XDG_DATA_HOME = dataHome;
      const attachment = path.join(
        dataHome,
        'opencode',
        'storage',
        'oh-my-opencode-slim',
        'tui-attach',
        `${process.pid}.json`,
      );
      let cleanup: (() => void | Promise<void>) | undefined;
      try {
        cleanup = await tui2Plugin.setup(
          makeSetupCtx().ctx as unknown as V2TuiPluginContext,
        );
        expect(JSON.parse(fs.readFileSync(attachment, 'utf8'))).toMatchObject({
          pid: process.pid,
          cwd: projectDir,
        });
      } finally {
        await cleanup?.();
      }
      expect(fs.existsSync(attachment)).toBe(false);
    });

    test('a throwing slot disposer still removes the Companion attachment', async () => {
      writeUserConfig({
        sidebar: false,
        companion: { enabled: true },
        autoUpdate: false,
      });
      const dataHome = path.join(configHome, 'throwing-disposer-data');
      process.env.XDG_DATA_HOME = dataHome;
      const attachment = path.join(
        dataHome,
        'opencode',
        'storage',
        'oh-my-opencode-slim',
        'tui-attach',
        `${process.pid}.json`,
      );
      const setup = makeSetupCtx();
      (
        setup.ctx.ui as {
          slot: (...args: unknown[]) => () => void;
        }
      ).slot = () => () => {
        throw new Error('test slot cleanup failure');
      };
      const cleanup = await tui2Plugin.setup(
        setup.ctx as unknown as V2TuiPluginContext,
      );
      if (!cleanup) throw new Error('expected TUI cleanup');
      try {
        expect(fs.existsSync(attachment)).toBe(true);
        await expect(cleanup()).rejects.toThrow('test slot cleanup failure');
        expect(fs.existsSync(attachment)).toBe(false);
      } finally {
        await cleanup().catch(() => {});
      }
    });

    test('viewer TUI does not check for updates', async () => {
      writeUserConfig({
        sidebar: false,
        companion: { enabled: true },
      });
      process.env.OH_MY_OPENCODE_SLIM_PANE_VIEWER = '1';
      const attachmentDirectory = path.join(
        configHome,
        'viewer-data',
        'opencode',
        'storage',
        'oh-my-opencode-slim',
        'tui-attach',
      );
      process.env.XDG_DATA_HOME = path.join(configHome, 'viewer-data');
      const originalFetch = globalThis.fetch;
      let requests = 0;
      globalThis.fetch = (async () => {
        requests += 1;
        return new Response('{"version":"1.0.0"}');
      }) as typeof fetch;
      jest.useFakeTimers();
      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          makeSetupCtx().ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        jest.advanceTimersByTime(1_500);
        for (let i = 0; i < 30; i += 1) await Promise.resolve();
        expect(requests).toBe(0);
        expect(fs.existsSync(attachmentDirectory)).toBe(false);
      } finally {
        cleanup?.();
        jest.useRealTimers();
        globalThis.fetch = originalFetch;
      }
    });

    test('autoUpdate false alone skips the update notice', async () => {
      writeUserConfig({ autoUpdate: false });
      const originalFetch = globalThis.fetch;
      let requests = 0;
      globalThis.fetch = (async () => {
        requests += 1;
        return new Response('{"version":"1.0.0"}');
      }) as typeof fetch;
      jest.useFakeTimers();
      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          makeSetupCtx().ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        jest.advanceTimersByTime(1_500);
        for (let i = 0; i < 30; i += 1) await Promise.resolve();
        expect(requests).toBe(0);
      } finally {
        cleanup?.();
        jest.useRealTimers();
        globalThis.fetch = originalFetch;
      }
    });

    test('the retired hook alias does not skip the update notice', async () => {
      writeUserConfig({ disabled_hooks: ['auto-update-checker'] });
      const originalFetch = globalThis.fetch;
      let requests = 0;
      globalThis.fetch = (async () => {
        requests += 1;
        return new Response('{"version":"1.0.0"}');
      }) as typeof fetch;
      jest.useFakeTimers();
      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          makeSetupCtx().ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        jest.advanceTimersByTime(1_500);
        for (let i = 0; i < 30; i += 1) await Promise.resolve();
        expect(requests).toBeGreaterThan(0);
      } finally {
        cleanup?.();
        jest.useRealTimers();
        globalThis.fetch = originalFetch;
      }
    });

    test('v2 cleanup returns a promise to the host', async () => {
      writeUserConfig({
        sidebar: false,
        autoUpdate: false,
      });
      const cleanup = await tui2Plugin.setup(
        makeSetupCtx().ctx as unknown as V2TuiPluginContext,
      );
      const done = cleanup?.();
      expect(done).toBeInstanceOf(Promise);
      await done;
    });

    test('sidebar routes preset reads to the visible session directory and rejects stale locations', async () => {
      writeUserConfig({ ...makeConfig(), multiplexer: { type: 'none' } });
      process.env.XDG_DATA_HOME = path.join(configHome, 'sidebar-data');
      process.env.OPENCODE_LOG_DIR = path.join(configHome, 'logs');
      process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS = '60000';
      recordTuiAgentModels(
        { agentModels: { oracle: 'global/team-b' } },
        projectDir,
      );
      const [route, setRoute] = createSignal({
        type: 'session',
        sessionID: 'root-a',
      });
      const workspaceA = path.join(projectDir, 'session-worktree-a');
      const workspaceC = path.join(projectDir, 'session-worktree-c');
      const [sessionDirectory, setSessionDirectory] = createSignal<string>();
      const stub = makeSetupCtx();
      const ui = stub.ctx.ui as { router: { current: () => unknown } };
      ui.router.current = route;
      stub.ctx.location = {
        directory: projectDir,
        workspaceID: 'ui-workspace',
      };
      const firstLookup = Promise.withResolvers<void>();
      const nextRead = Promise.withResolvers<void>();
      const pendingA = Promise.withResolvers<unknown>();
      const pendingC = Promise.withResolvers<unknown>();
      let onSession = (_event: unknown) => {};
      stub.ctx.data = {
        on: (type: string, handler: (event: unknown) => void) => {
          if (type === 'session.created') onSession = handler;
        },
        session: {
          get: (id: string) => ({
            id,
            time: { created: 0 },
            get location() {
              firstLookup.resolve();
              const directory = sessionDirectory();
              return directory ? { directory } : undefined;
            },
          }),
        },
      };
      const requests: unknown[] = [];
      stub.ctx.client = {
        rpc: () => ({
          read: async (
            input: { sessionID: string },
            options: { location: { directory: string } },
          ) => {
            requests.push({ input, options });
            if (input.sessionID === 'root-b') {
              nextRead.resolve();
              return options.location.directory === workspaceA
                ? pendingA.promise
                : pendingC.promise;
            }
            return {
              sessionID: input.sessionID,
              status: 'bound',
              presetName:
                input.sessionID === 'root-a' ? 'server-alpha' : 'server-gamma',
              affects: 'future-children-only',
              team: {
                agentModels: {
                  oracle:
                    input.sessionID === 'root-a'
                      ? 'saved/team-a'
                      : 'saved/team-c',
                },
                agentVariants: {},
                inheritance: {},
              },
            };
          },
        }),
      };
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        cleanup = await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        );
        await firstLookup.promise;
        expect(requests).toHaveLength(0);
        const sidebar = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        if (!sidebar?.render) throw new Error('Sidebar slot missing');
        screen = await testRender(() => sidebar.render?.() as never, {
          width: 80,
          height: 32,
        });
        await screen.renderOnce();
        expect(screen.captureCharFrame()).toContain('Preset balanced');
        expect(screen.captureCharFrame()).toContain('team-b');

        setSessionDirectory(workspaceA);
        onSession({ data: { sessionID: 'root-a' } });
        await waitFor(async () => {
          await screen?.renderOnce();
          return screen?.captureCharFrame().includes('team-a') ?? false;
        });
        expect(requests[0]).toEqual({
          input: { sessionID: 'root-a' },
          options: {
            location: { directory: workspaceA },
            signal: expect.any(AbortSignal),
          },
        });
        expect(screen.captureCharFrame()).toContain(
          'Preset server-alpha · default balanced',
        );
        expect(screen.captureCharFrame()).toContain('team-a');
        expect(screen.captureCharFrame()).not.toContain('team-b');

        setSessionDirectory(workspaceC);
        await screen.renderOnce();
        expect(screen.captureCharFrame()).not.toContain('server-alpha');
        expect(screen.captureCharFrame()).not.toContain('team-a');

        setSessionDirectory(workspaceA);
        setRoute({ type: 'session', sessionID: 'root-b' });
        await screen.renderOnce();
        expect(screen.captureCharFrame()).not.toContain('server-alpha');
        expect(screen.captureCharFrame()).not.toContain('team-a');
        // Loading binding: the default shows alone.
        expect(screen.captureCharFrame()).toContain('Preset balanced');
        expect(screen.captureCharFrame()).not.toContain('· default');
        onSession({ data: { sessionID: 'root-b' } });
        await nextRead.promise;
        const inFlightCount = requests.length;
        setSessionDirectory(workspaceC);
        onSession({ data: { sessionID: 'root-b' } });
        pendingA.resolve({
          sessionID: 'root-b',
          status: 'bound',
          presetName: 'late-beta',
          affects: 'future-children-only',
          team: {
            agentModels: { oracle: 'saved/late-team' },
            agentVariants: {},
            inheritance: {},
          },
        });
        await waitFor(() => requests.length > inFlightCount);
        expect(requests[inFlightCount]).toMatchObject({
          input: { sessionID: 'root-b' },
          options: { location: { directory: workspaceC } },
        });
        // Revisiting the old location before the new read settles must not
        // reveal a stale response cached by the completed read.
        setSessionDirectory(workspaceA);
        await screen.renderOnce();
        expect(screen.captureCharFrame()).not.toContain('late-beta');
        expect(screen.captureCharFrame()).not.toContain('late-team');
        expect(screen.captureCharFrame()).not.toContain('server-alpha');
        setRoute({ type: 'home', sessionID: '' });
        await screen.renderOnce();
        expect(screen.captureCharFrame()).toContain('Preset');
        expect(screen.captureCharFrame()).not.toContain('· default');
      } finally {
        pendingA.resolve(undefined);
        pendingC.resolve(undefined);
        cleanup?.();
        screen?.renderer.destroy();
      }
    });

    test.each([true, false])(
      'sidebar discards a route changed during model-name hydration (new location known: %s)',
      async (locationKnown) => {
        writeUserConfig({
          ...makeConfig(),
          autoUpdate: false,
          multiplexer: { type: 'none' },
        });
        process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS = '60000';
        const stub = makeSetupCtx();
        let sessionID = 'root-a';
        (stub.ctx.ui as { router: { current: () => unknown } }).router.current =
          () => ({ type: 'session', sessionID });
        let onSession = (_event: unknown) => {};
        stub.ctx.data = {
          on: (type: string, handler: (event: unknown) => void) => {
            if (type === 'session.created') onSession = handler;
          },
          session: {
            get: (id: string) => ({
              id,
              time: { created: 0 },
              location:
                id === 'root-a' || locationKnown
                  ? { directory: projectDir }
                  : undefined,
            }),
          },
        };
        const started = Promise.withResolvers<void>();
        const models = Promise.withResolvers<unknown[]>();
        const reads: string[] = [];
        let renders = 0;
        stub.ctx.renderer = { requestRender: () => renders++ };
        stub.ctx.client = {
          model: {
            list: () => {
              started.resolve();
              return models.promise;
            },
          },
          rpc: () => ({
            read: async ({ sessionID }: { sessionID: string }) => {
              reads.push(sessionID);
              return {
                sessionID,
                status: 'unbound',
                presetName: null,
                affects: 'future-children-only',
              };
            },
          }),
        };
        const cleanup = await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        );
        try {
          await started.promise;
          sessionID = 'root-b';
          models.resolve([]);
          await tick();
          expect({ reads, renders }).toEqual({ reads: [], renders: 0 });

          onSession({ data: { sessionID } });
          await waitFor(() => renders > 0);
          expect(reads).toEqual(locationKnown ? ['root-b'] : []);
        } finally {
          models.resolve([]);
          await cleanup?.();
        }
      },
    );

    test('sidebar projects session observations before the session team', async () => {
      writeUserConfig({ ...makeConfig(), compactSidebar: false });
      process.env.XDG_DATA_HOME = path.join(configHome, 'session-team-data');
      process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS = '60000';
      recordTuiAgentModels(
        {
          agentModels: {
            orchestrator: 'global/root',
            explorer: 'global/child',
          },
        },
        projectDir,
      );
      recordTuiSessionParent('child-a', 'root-a', projectDir);
      recordTuiAgentActivity(
        { sessionID: 'child-a', agentName: 'explorer', active: true },
        projectDir,
      );
      recordTuiAgentModel(
        {
          sessionID: 'root-a',
          agentName: 'orchestrator',
          model: 'live/root-observed',
          variant: 'high',
        },
        projectDir,
      );
      recordTuiAgentModel(
        {
          sessionID: 'child-a',
          agentName: 'explorer',
          model: 'live/child-observed',
        },
        projectDir,
      );
      const stub = makeSetupCtx({ sessionDirectory: projectDir });
      (stub.ctx.ui as { router: { current: () => unknown } }).router.current =
        () => ({ type: 'session', sessionID: 'root-a' });
      let notifyRendered = () => {};
      const rendered = new Promise<void>((resolve) => {
        notifyRendered = resolve;
      });
      stub.ctx.renderer = { requestRender: notifyRendered };
      stub.ctx.client = {
        rpc: () => ({
          read: async () => ({
            sessionID: 'root-a',
            status: 'bound',
            presetName: 'balanced',
            affects: 'future-children-only',
            team: {
              agentModels: {
                orchestrator: 'saved/preset-root',
                explorer: 'saved/team-child',
              },
              agentVariants: {},
              inheritance: {},
            },
          }),
        }),
      };
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        cleanup = await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        );
        await rendered;
        const sidebar = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        if (!sidebar?.render) throw new Error('Sidebar slot missing');
        screen = await testRender(() => sidebar.render?.() as never, {
          width: 80,
          height: 32,
        });
        await screen.renderOnce();
        const frame = screen.captureCharFrame();
        expect(frame).toContain('root-observed');
        expect(frame).toMatch(/variant\s+high/);
        expect(frame).toContain('team-child');
        expect(frame).not.toContain('child-observed');
        expect(frame).not.toContain('preset-root');
      } finally {
        cleanup?.();
        screen?.renderer.destroy();
      }
    });

    test('sidebar overlays the picker selection only on a root orchestrator session', async () => {
      writeUserConfig({ ...makeConfig(), compactSidebar: false });
      process.env.XDG_DATA_HOME = path.join(configHome, 'overlay-data');
      process.env.OPENCODE_LOG_DIR = path.join(configHome, 'logs');
      process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS = '60000';
      // Static on-disk projection: what the sidebar shows WITHOUT the overlay.
      recordTuiAgentModels(
        {
          agentModels: { orchestrator: 'zai-coding-plan/glm-5.3' },
          agentVariants: { orchestrator: 'medium' },
        },
        projectDir,
      );
      const [route, setRoute] = createSignal({
        type: 'session',
        sessionID: 'root-a',
      });
      const stub = makeSetupCtx();
      const ui = stub.ctx.ui as {
        router: { current: () => unknown };
        model?: unknown;
      };
      ui.router.current = route;
      ui.model = {
        current: () => ({
          providerID: 'opencode-go',
          modelID: 'gemini-x',
          variant: 'high',
        }),
      };
      stub.ctx.data = {
        session: {
          get: (sessionID: string) =>
            sessionID === 'root-a'
              ? { agent: 'orchestrator' }
              : sessionID === 'child-1'
                ? { parentID: 'root-a', agent: 'explorer' }
                : { agent: 'general' },
        },
      };
      let notifyRendered = () => {};
      const rendered = new Promise<void>((resolve) => {
        notifyRendered = resolve;
      });
      stub.ctx.renderer = { requestRender: () => notifyRendered() };
      stub.ctx.client = {
        rpc: () => ({
          read: async (input: { sessionID: string }) => ({
            sessionID: input.sessionID,
            status: 'bound',
            presetName: 'balanced',
            affects: 'future-children-only',
            team: {
              agentModels: { orchestrator: 'saved/preset-root-model' },
              agentVariants: { orchestrator: 'low' },
              inheritance: {},
            },
          }),
        }),
      };
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      /**
       * Flip the preset row (a real config-state change) to re-drive
       * refreshSidebar, then poll the rendered frame until it shows the
       * expected model. The refresh itself is event-driven; waitFor only
       * bridges the renderOnce/frame microtask gap.
       */
      const assertRouteShows = async (
        preset: string,
        nextRoute: unknown,
        expectedModel: string,
        notExpectedModel: string,
        expectedVariant: string,
      ) => {
        writeUserConfig({
          ...makeConfig(),
          compactSidebar: false,
          preset,
        } as unknown as Record<string, unknown>);
        setRoute(nextRoute as { type: string; sessionID?: string });
        await notifyConfigChanged(projectDir, 'overlay-refresh');
        await waitFor(async () => {
          await screen?.renderOnce();
          return screen?.captureCharFrame().includes(expectedModel) === true;
        });
        const frame = screen?.captureCharFrame() ?? '';
        expect(frame).not.toContain(notExpectedModel);
        expect(frame).not.toContain('preset-root-model');
        expect(frame).toMatch(new RegExp(`variant\\s+${expectedVariant}`));
      };
      try {
        cleanup = await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        );
        await rendered;
        const sidebar = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        if (!sidebar?.render) throw new Error('Sidebar slot missing');
        screen = await testRender(() => sidebar.render?.() as never, {
          width: 80,
          height: 32,
        });
        await screen.renderOnce();
        // Root orchestrator session: the picker selection replaces the
        // static row immediately, before any prompt commits the switch.
        expect(screen.captureCharFrame()).toContain('gemini-x');
        expect(screen.captureCharFrame()).not.toContain('glm-5.3');
        expect(screen.captureCharFrame()).toMatch(/variant\s+high/);

        // Every leg starts from a root-a frame showing gemini-x, so each
        // route change below has an observable transition (no vacuous
        // passes) — child sessions, other root agents, and the home screen
        // all lift the overlay back to the static on-disk model.
        await assertRouteShows(
          'cheap',
          { type: 'session', sessionID: 'child-1' },
          'glm-5.3',
          'gemini-x',
          'medium',
        );
        await assertRouteShows(
          'balanced',
          { type: 'session', sessionID: 'root-a' },
          'gemini-x',
          'glm-5.3',
          'high',
        );
        await assertRouteShows(
          'cheap',
          { type: 'session', sessionID: 'root-b' },
          'glm-5.3',
          'gemini-x',
          'medium',
        );
        await assertRouteShows(
          'balanced',
          { type: 'home', sessionID: '' },
          'glm-5.3',
          'gemini-x',
          'medium',
        );
      } finally {
        cleanup?.();
        screen?.renderer.destroy();
      }
    });

    test('sidebarShowHiddenAgents reveals internal Council rows and a config edit hides them', async () => {
      writeUserConfig({
        ...makeConfig(),
        compactSidebar: false,
        sidebarShowHiddenAgents: true,
      } as unknown as Record<string, unknown>);
      process.env.XDG_DATA_HOME = path.join(configHome, 'hidden-agents-data');
      process.env.OPENCODE_LOG_DIR = path.join(configHome, 'logs');
      process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS = '60000';
      recordTuiAgentModels(
        {
          agentModels: {
            orchestrator: 'openai/gpt-6',
            explorer: 'openai/gpt-6-mini',
            council: 'anthropic/claude-x',
            'councillor-alpha': 'anthropic/claude-y',
          },
          agentVariants: {},
        },
        projectDir,
      );
      const stub = makeSetupCtx();
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        const sidebarSlot = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        if (!sidebarSlot?.render) throw new Error('Sidebar slot missing');
        screen = await testRender(() => sidebarSlot.render?.() as never, {
          width: 80,
          height: 32,
        });
        await screen.renderOnce();
        const optedIn = screen.captureCharFrame();
        expect(optedIn).toContain('council');
        expect(optedIn).toContain('councillor-alpha');
        expect(optedIn).toContain('explorer');

        // The same config file without the switch: the listener re-reads the
        // gates and the next render drops the council rows again.
        writeUserConfig({
          ...makeConfig(),
          compactSidebar: false,
        } as unknown as Record<string, unknown>);
        await notifyConfigChanged(projectDir, 'hidden-agents-off');
        await waitFor(async () => {
          await screen?.renderOnce();
          return screen?.captureCharFrame().includes('council') === false;
        });
        const optedOut = screen?.captureCharFrame() ?? '';
        expect(optedOut).not.toContain('council');
        expect(optedOut).toContain('explorer');
      } finally {
        cleanup?.();
        screen?.renderer.destroy();
      }
    });

    test('sidebar overlays the picker selection on a root session under the orchestrator displayName', async () => {
      writeUserConfig({ ...makeConfig(), compactSidebar: false });
      process.env.XDG_DATA_HOME = path.join(configHome, 'display-identity');
      process.env.OPENCODE_LOG_DIR = path.join(configHome, 'logs');
      process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS = '60000';
      // Static on-disk projection: the canonical orchestrator row carries
      // the registry identity map, so a root session running the visible
      // displayName agent ('reasoner') is still the orchestrator's row.
      recordTuiAgentModels(
        {
          agentModels: { orchestrator: 'zai-coding-plan/glm-5.3' },
          agentVariants: { orchestrator: 'medium' },
          agentDisplayNames: { orchestrator: 'reasoner' },
        },
        projectDir,
      );
      const [route] = createSignal({
        type: 'session',
        sessionID: 'root-a',
      });
      const stub = makeSetupCtx();
      const ui = stub.ctx.ui as {
        router: { current: () => unknown };
        model?: unknown;
      };
      ui.router.current = route;
      ui.model = {
        current: () => ({
          providerID: 'opencode-go',
          modelID: 'gemini-x',
          variant: 'high',
        }),
      };
      stub.ctx.data = {
        session: {
          get: (sessionID: string) =>
            sessionID === 'root-a' ? { agent: 'reasoner' } : { agent: 'other' },
        },
      };
      let notifyRendered = () => {};
      const rendered = new Promise<void>((resolve) => {
        notifyRendered = resolve;
      });
      stub.ctx.renderer = { requestRender: () => notifyRendered() };
      stub.ctx.client = {
        rpc: () => ({
          read: async () => ({
            status: 'unbound',
            presetName: null,
            affects: 'future-children-only',
          }),
        }),
      };
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        cleanup = await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        );
        await rendered;
        const sidebar = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        if (!sidebar?.render) throw new Error('Sidebar slot missing');
        screen = await testRender(() => sidebar.render?.() as never, {
          width: 80,
          height: 32,
        });
        await screen.renderOnce();
        // The picker selection replaces the static row immediately, before
        // any prompt commits the switch — even though the session's agent
        // is the displayName identity, not the canonical 'orchestrator'.
        expect(screen.captureCharFrame()).toContain('gemini-x');
        expect(screen.captureCharFrame()).not.toContain('glm-5.3');
        expect(screen.captureCharFrame()).toMatch(/variant\s+high/);
        // One row, labeled by the display name.
        expect(screen.captureCharFrame().match(/reasoner/g)?.length).toBe(1);
      } finally {
        cleanup?.();
        screen?.renderer.destroy();
      }
    });

    test('setup registers the sidebar slot and the /preset layer in the app slot render', async () => {
      const stub = makeSetupCtx();
      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;

        expect(stub.slotClaims.map((slot) => slot.append)).toEqual([
          'sidebar.content',
          'app',
        ]);
        expect(stub.layers).toHaveLength(0);

        stub.renderAppSlot();

        expect(stub.layers).toHaveLength(1);
        const layer = stub.layers[0];
        expect(layer?.mode).toBe('global');
        const command = layer?.commands[0];
        expect(command?.id).toBe('omo.preset');
        expect(command?.title).toBe('OMO: switch preset');
        expect(command?.group).toBe('System');
        expect(command?.palette).toBe(true);
        expect(command?.slash).toEqual({ name: 'preset', arguments: true });
        expect(stub.keymapDisposed()).toBe(false);

        cleanup?.();
        cleanup = undefined;
        expect(stub.keymapDisposed()).toBe(false);
        expect(stub.slotDisposeCalls()).toBe(2);
      } finally {
        cleanup?.();
      }
    });

    test('disabled_commands preset removes the TUI /preset command', async () => {
      writeUserConfig({ disabled_commands: ['preset'] });
      const stub = makeSetupCtx();
      const cleanup = (await tui2Plugin.setup(
        stub.ctx as unknown as V2TuiPluginContext,
      )) as (() => void) | undefined;

      stub.renderAppSlot();

      expect(stub.layers[0]?.commands.map((command) => command.id)).toEqual([
        'omo.kill_all',
        'omo.open_subagent',
      ]);
      cleanup?.();
    });

    test('disabled_commands preset keeps the sidebar row informational without activation or RPC reads', async () => {
      writeUserConfig({
        ...makeConfig(),
        disabled_commands: ['preset'],
        autoUpdate: false,
        multiplexer: { type: 'none' },
      });
      process.env.XDG_DATA_HOME = path.join(configHome, 'disabled-preset-data');
      process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS = '10';
      const stub = makeSetupCtx({ sessionDirectory: projectDir });
      const ui = stub.ctx.ui as {
        router: { current: () => unknown };
        dialog?: unknown;
      };
      ui.router.current = () => ({ type: 'session', sessionID: 'root-a' });
      const selectCalls: unknown[] = [];
      ui.dialog = {
        select: async (args: unknown) => {
          selectCalls.push(args);
          return undefined;
        },
        prompt: async () => undefined,
        confirm: async () => undefined,
      };
      const reads: unknown[] = [];
      stub.ctx.client = {
        model: { list: async () => [] },
        rpc: () => ({
          read: async (input: unknown) => {
            reads.push(input);
            return {
              sessionID: 'root-a',
              status: 'bound',
              presetName: 'server-team',
              affects: 'future-children-only',
            };
          },
        }),
      };
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        const sidebar = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        if (!sidebar?.render) throw new Error('Sidebar slot missing');
        screen = await testRender(() => sidebar.render?.() as never, {
          width: 80,
          height: 24,
        });
        await screen.renderOnce();
        const lines = () => screen?.captureCharFrame().split('\n') ?? [];
        const presetLine = () =>
          lines().findIndex((line) => line.includes('Preset'));
        // The informational row survives with the configured default: it never
        // shows the session's server binding, and it renders in the same
        // muted, non-interactive style a host without dialogs produces.
        expect(lines()[presetLine()]).toContain('Preset balanced');
        expect(lines()[presetLine()]).not.toContain('▸');
        expect(screen.captureCharFrame()).not.toContain('server-team');
        const presetValue = screen
          .captureSpans()
          .lines.flatMap((line) => line.spans)
          .find((span) => span.text.includes('balanced'));
        expect(presetValue?.fg.r).toBeCloseTo(138 / 255);
        expect(presetValue?.fg.g).toBeCloseTo(138 / 255);
        expect(reads).toHaveLength(0);

        // Clicking the row opens nothing.
        const column = (lines()[presetLine()]?.indexOf('balanced') ?? 0) + 1;
        await screen.mockMouse.click(column, presetLine());
        await screen.flush();
        expect(selectCalls).toHaveLength(0);

        // A completed refresh cycle (proven by the new snapshot reaching the
        // frame) still issues no session-preset read for the disabled command.
        recordTuiAgentModels(
          { agentModels: { oracle: 'openai/gpt-5-mini' } },
          projectDir,
        );
        await waitFor(async () => {
          await screen?.renderOnce();
          return lines().some((line) => line.includes('oracle'));
        }, 10_000);
        expect(reads).toHaveLength(0);
        expect(selectCalls).toHaveLength(0);
      } finally {
        cleanup?.();
        screen?.renderer.destroy();
      }
    }, 20_000);

    test('enabled preset keeps the sidebar row activation and session-preset reads', async () => {
      writeUserConfig({
        ...makeConfig(),
        autoUpdate: false,
        multiplexer: { type: 'none' },
      });
      process.env.XDG_DATA_HOME = path.join(configHome, 'enabled-preset-data');
      process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS = '60000';
      const stub = makeSetupCtx({ sessionDirectory: projectDir });
      const ui = stub.ctx.ui as {
        router: { current: () => unknown };
        dialog?: unknown;
      };
      ui.router.current = () => ({ type: 'session', sessionID: 'root-a' });
      const selectCalls: Array<{ title?: string }> = [];
      ui.dialog = {
        select: async (args: { title?: string }) => {
          selectCalls.push(args);
          return undefined;
        },
        prompt: async () => undefined,
        confirm: async () => undefined,
      };
      const reads: unknown[] = [];
      stub.ctx.client = {
        model: { list: async () => [] },
        rpc: () => ({
          read: async (input: unknown) => {
            reads.push(input);
            return {
              sessionID: 'root-a',
              status: 'bound',
              presetName: 'server-team',
              affects: 'future-children-only',
            };
          },
        }),
      };
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        await waitFor(() => reads.length > 0);
        const sidebar = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        if (!sidebar?.render) throw new Error('Sidebar slot missing');
        screen = await testRender(() => sidebar.render?.() as never, {
          width: 80,
          height: 24,
        });
        await screen.renderOnce();
        const lines = () => screen?.captureCharFrame().split('\n') ?? [];
        const presetLine = () =>
          lines().findIndex((line) => line.includes('Preset'));
        expect(lines()[presetLine()]).toContain(
          'Preset server-team · default balanced',
        );
        expect(lines()[presetLine()]).toContain('▸');
        const presetValue = screen
          .captureSpans()
          .lines.flatMap((line) => line.spans)
          .find((span) => span.text.includes('server-team'));
        expect(presetValue?.fg.r).toBeCloseTo(240 / 255);

        // The row still opens the manager.
        const column = (lines()[presetLine()]?.indexOf('server-team') ?? 0) + 1;
        await screen.mockMouse.click(column, presetLine());
        await waitFor(() => selectCalls.length > 0);
        expect(selectCalls[0]?.title).toContain('Presets');
      } finally {
        cleanup?.();
        screen?.renderer.destroy();
      }
    }, 20_000);

    test('preset gate follows the project switch instead of the setup directory', async () => {
      writeUserConfig({
        ...makeConfig(),
        autoUpdate: false,
        multiplexer: { type: 'none' },
      });
      // The first project disables the command; the second does not.
      fs.mkdirSync(path.join(projectDir, '.opencode'), { recursive: true });
      fs.writeFileSync(
        path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
        JSON.stringify({ disabled_commands: ['preset'] }),
      );
      const otherProject = fs.mkdtempSync(
        path.join(os.tmpdir(), 'omos-tui2-proj2-'),
      );
      fs.mkdirSync(path.join(otherProject, '.opencode'), { recursive: true });
      fs.writeFileSync(
        path.join(otherProject, '.opencode', 'oh-my-opencode-slim.json'),
        JSON.stringify({}),
      );
      process.env.XDG_DATA_HOME = path.join(configHome, 'switch-preset-data');
      process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS = '10';
      const [directory, setDirectory] = createSignal(projectDir);
      const stub = makeSetupCtx({ sessionDirectory: otherProject });
      const ui = stub.ctx.ui as {
        router: { current: () => unknown };
        dialog?: unknown;
      };
      ui.router.current = () => ({ type: 'session', sessionID: 'root-a' });
      const selectCalls: unknown[] = [];
      ui.dialog = {
        select: async (args: unknown) => {
          selectCalls.push(args);
          return undefined;
        },
        prompt: async () => undefined,
        confirm: async () => undefined,
      };
      Object.defineProperty(stub.ctx, 'location', {
        get: () => ({ directory: directory() }),
      });
      const reads: unknown[] = [];
      stub.ctx.client = {
        rpc: () => ({
          read: async (input: unknown) => {
            reads.push(input);
            return {
              sessionID: 'root-a',
              status: 'bound',
              presetName: 'server-team',
              affects: 'future-children-only',
            };
          },
        }),
      };
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        const sidebar = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        if (!sidebar?.render) throw new Error('Sidebar slot missing');
        screen = await testRender(() => sidebar.render?.() as never, {
          width: 80,
          height: 24,
        });
        await screen.renderOnce();
        const frame = () => screen?.captureCharFrame() ?? '';
        // Disabled in the first project: information only, no binding read.
        expect(frame()).toContain('Preset balanced');
        expect(frame()).not.toContain('▸');
        expect(reads).toHaveLength(0);

        setDirectory(otherProject);
        await waitFor(() => reads.length > 0);
        await waitFor(() => frame().includes('server-team'));
        expect(reads.length).toBeGreaterThan(0);
        expect(frame()).toContain('Preset server-team · default balanced');
        expect(frame()).toContain('▸');
      } finally {
        cleanup?.();
        screen?.renderer.destroy();
        fs.rmSync(otherProject, { recursive: true, force: true });
      }
    }, 20_000);

    test('sidebar titleStyle and boldAgentNames follow project switches', async () => {
      writeUserConfig({
        ...makeConfig(),
        autoUpdate: false,
        multiplexer: { type: 'none' },
      });
      fs.mkdirSync(path.join(projectDir, '.opencode'), { recursive: true });
      fs.writeFileSync(
        path.join(projectDir, '.opencode', 'oh-my-opencode-slim.json'),
        JSON.stringify({
          sidebar: { titleStyle: 'plain', boldAgentNames: true },
        }),
      );
      const otherProject = fs.mkdtempSync(
        path.join(os.tmpdir(), 'omos-tui2-style-proj2-'),
      );
      fs.mkdirSync(path.join(otherProject, '.opencode'), { recursive: true });
      fs.writeFileSync(
        path.join(otherProject, '.opencode', 'oh-my-opencode-slim.json'),
        JSON.stringify({
          sidebar: { titleStyle: 'badge', boldAgentNames: false },
        }),
      );
      process.env.XDG_DATA_HOME = path.join(configHome, 'switch-style-data');
      process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS = '10';
      for (const dir of [projectDir, otherProject]) {
        recordTuiAgentModels(
          {
            agentModels: { explorer: 'anthropic/claude-haiku' },
            agentColors: { explorer: '#cc3388' },
          },
          dir,
        );
      }
      const [directory, setDirectory] = createSignal(projectDir);
      const stub = makeSetupCtx();
      Object.defineProperty(stub.ctx, 'location', {
        get: () => ({ directory: directory() }),
      });
      const badgeBg = RGBA.fromInts(70, 90, 210).toInts();
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        const sidebar = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        if (!sidebar?.render) throw new Error('Sidebar slot missing');
        screen = await testRender(() => sidebar.render?.() as never, {
          width: 80,
          height: 24,
        });
        await screen.renderOnce();
        const readStyles = () => {
          const spans =
            screen?.captureSpans().lines.flatMap((line) => line.spans) ?? [];
          const title = spans.find((span) => span.text.includes('OMO-Slim'));
          const agent = spans.find((span) => span.text.includes('explorer'));
          return {
            titleBg: title?.bg.toInts(),
            titleBold: ((title?.attributes ?? 0) & TextAttributes.BOLD) !== 0,
            agentBold: ((agent?.attributes ?? 0) & TextAttributes.BOLD) !== 0,
          };
        };

        // First project: plain bold title and bold agent names.
        const initial = readStyles();
        expect(initial.titleBold).toBe(true);
        expect(initial.titleBg).not.toEqual(badgeBg);
        expect(initial.agentBold).toBe(true);

        // Switch to second project: badge title and non-bold agent names.
        setDirectory(otherProject);
        await waitFor(() => {
          const s = readStyles();
          return !s.titleBold && !s.agentBold;
        }, 2_000);
        const switched = readStyles();
        expect(switched.titleBold).toBe(false);
        expect(switched.titleBg).toEqual(badgeBg);
        expect(switched.agentBold).toBe(false);

        // Switch back to first project: plain bold title and bold agent names return.
        setDirectory(projectDir);
        await waitFor(() => {
          const s = readStyles();
          return s.titleBold && s.agentBold;
        }, 2_000);
        const switchedBack = readStyles();
        expect(switchedBack.titleBold).toBe(true);
        expect(switchedBack.titleBg).not.toEqual(badgeBg);
        expect(switchedBack.agentBold).toBe(true);
      } finally {
        cleanup?.();
        screen?.renderer.destroy();
        fs.rmSync(otherProject, { recursive: true, force: true });
      }
    }, 20_000);

    test('disabling preset while idle repaints the row and stops binding reads', async () => {
      writeUserConfig({
        ...makeConfig(),
        autoUpdate: false,
        multiplexer: { type: 'none' },
      });
      process.env.XDG_DATA_HOME = path.join(configHome, 'idle-preset-data');
      process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS = '10';
      const stub = makeSetupCtx({ sessionDirectory: projectDir });
      const ui = stub.ctx.ui as {
        router: { current: () => unknown };
        dialog?: unknown;
      };
      ui.router.current = () => ({ type: 'session', sessionID: 'root-a' });
      const selectCalls: unknown[] = [];
      ui.dialog = {
        select: async (args: unknown) => {
          selectCalls.push(args);
          return undefined;
        },
        prompt: async () => undefined,
        confirm: async () => undefined,
      };
      const reads: unknown[] = [];
      stub.ctx.client = {
        rpc: () => ({
          read: async (input: unknown) => {
            reads.push(input);
            return {
              sessionID: 'root-a',
              status: 'bound',
              presetName: 'server-team',
              affects: 'future-children-only',
            };
          },
        }),
      };
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        const sidebar = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        if (!sidebar?.render) throw new Error('Sidebar slot missing');
        screen = await testRender(() => sidebar.render?.() as never, {
          width: 80,
          height: 24,
        });
        await screen.renderOnce();
        const frame = () => screen?.captureCharFrame() ?? '';
        await waitFor(() => frame().includes('server-team'));
        expect(frame()).toContain('▸');

        // Only `disabled_commands` changes; the gate must reach the rendered
        // row, not just the binding reads.
        writeUserConfig({
          ...makeConfig(),
          disabled_commands: ['preset'],
          autoUpdate: false,
          multiplexer: { type: 'none' },
        });
        await waitFor(() => !frame().includes('▸'));
        expect(frame()).toContain('Preset balanced');
        expect(frame()).not.toContain('server-team');
        const readsAfterDisable = reads.length;
        // Clicking the now-informational row must not open the manager.
        const lines = frame().split('\n');
        const row = lines.findIndex((line) => line.includes('Preset'));
        const column = (lines[row]?.indexOf('balanced') ?? 0) + 1;
        await screen.mockMouse.click(column, row);
        await screen.flush();
        expect(selectCalls).toHaveLength(0);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(reads.length).toBe(readsAfterDisable);
      } finally {
        cleanup?.();
        screen?.renderer.destroy();
      }
    }, 20_000);

    test('disabled_commands killall/subagent remove their keymap commands', async () => {
      writeUserConfig({ disabled_commands: ['killall', 'subagent'] });
      const stub = makeSetupCtx();
      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;

        stub.renderAppSlot();

        expect(stub.layers[0]?.commands.map((command) => command.id)).toEqual([
          'omo.preset',
        ]);
      } finally {
        cleanup?.();
      }
    });

    test('default enabled commands stay registered (preset, killall, subagent)', async () => {
      // An explicit empty user config stops the search before the machine's
      // real default config dir, so the defaults here are deterministic.
      writeUserConfig({});
      const stub = makeSetupCtx();
      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;

        stub.renderAppSlot();

        expect(stub.layers[0]?.commands.map((command) => command.id)).toEqual([
          'omo.preset',
          'omo.kill_all',
          'omo.open_subagent',
        ]);
      } finally {
        cleanup?.();
      }
    });

    test('setup registers nothing when the tui master switch is false', async () => {
      writeUserConfig({ tui: false });
      const stub = makeSetupCtx();

      const cleanup = await tui2Plugin.setup(
        stub.ctx as unknown as V2TuiPluginContext,
      );

      // No sidebar slot, no app/preset slot, no keymap layer, no disposer:
      // the TUI entry registers nothing at all.
      expect(stub.slotClaims).toHaveLength(0);
      expect(stub.layers).toHaveLength(0);
      expect(cleanup).toBeUndefined();
    });

    test('falls back to configured hex without a roster and keeps the interactive brand hue', async () => {
      const stub = makeSetupCtx();
      writeUserConfig(makeConfig() as unknown as Record<string, unknown>);
      recordTuiSessionParent('oracle-live', 'root', projectDir);
      recordTuiAgentActivity(
        {
          sessionID: 'oracle-live',
          agentName: 'oracle',
          active: true,
          details: { status: 'busy' },
        },
        projectDir,
      );
      recordTuiAgentModels(
        {
          agentModels: {
            oracle: 'openai/gpt-5-mini',
            explorer: 'anthropic/claude-haiku',
          },
          agentDisplayNames: { oracle: 'Oracle' },
          agentColors: { explorer: '#ff0000' },
        },
        projectDir,
      );
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        (stub.ctx.ui as { router: { current: () => unknown } }).router.current =
          () => ({ type: 'session', sessionID: 'root' });
        const sidebarSlot = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );

        expect(sidebarSlot).toBeDefined();
        screen = await testRender(() => sidebarSlot?.render?.() as never, {
          width: 160,
          height: 24,
        });
        await screen.renderOnce();

        const spans = screen.captureSpans().lines.flatMap((line) => line.spans);
        const namedAgent = spans.find((span) => span.text.includes('Oracle'));
        const secondAgent = spans.find((span) =>
          span.text.includes('explorer'),
        );
        const model = spans.find((span) => span.text.includes('gpt-5-mini'));
        const secondModel = spans.find((span) =>
          span.text.includes('claude-haiku'),
        );
        const brand = spans.find((span) => span.text.includes('OMO-Slim'));
        const activeIndicator = spans.find(
          (span) =>
            Math.abs(span.fg.g - 171 / 255) < 0.01 &&
            Math.abs(span.fg.b - 52 / 255) < 0.01,
        );
        const mutedText = spans.find(
          (span) =>
            span.text.startsWith('v') && Math.abs(span.fg.r - 138 / 255) < 0.01,
        );
        expect(namedAgent).toBeDefined();
        expect(secondAgent).toBeDefined();
        expect(model).toBeDefined();
        expect(secondModel).toBeDefined();
        expect(brand).toBeDefined();
        expect(activeIndicator).toBeDefined();
        expect(mutedText).toBeDefined();
        // Without a roster, only configured hex colors tint agent rows.
        expect(namedAgent?.fg).toEqual(mutedText?.fg);
        expect(model?.fg).toEqual(mutedText?.fg);
        expect(secondAgent?.fg.r).toBeCloseTo(1);
        expect(secondAgent?.fg.g).toBeCloseTo(0);
        expect(secondModel?.fg).toEqual(secondAgent?.fg);
        expect(brand?.bg.b).toBeCloseTo(210 / 255);
        expect(brand?.fg.r).toBeCloseTo(240 / 255);
        expect(activeIndicator?.fg.g).toBeCloseTo(171 / 255);
      } finally {
        cleanup?.();
        screen?.renderer.destroy();
      }
    });

    test.each([true, false])(
      'uses live host agent colors with compactSidebar=%s',
      async (compactSidebar) => {
        const stub = makeSetupCtx();
        writeUserConfig({ ...makeConfig(), compactSidebar });
        const [agents, setAgents] = createSignal<
          | { id: string; mode?: string; hidden?: boolean; color?: string }[]
          | undefined
        >([
          { id: 'designer', hidden: true, color: '#ffaa00' },
          { id: 'outside-sidebar', mode: 'subagent' },
          { id: 'explorer', color: '#cc3388' },
          { id: 'fixer' },
          { id: 'Oracle' },
          { id: 'oracle', hidden: true, color: '#ffaa00' },
        ]);
        const defaultLocation = {
          directory: projectDir,
          workspaceID: 'default',
        };
        const location = jest.fn(() => defaultLocation);
        const list = jest.fn((_location: unknown) => agents());
        const first = RGBA.fromHex('#b63355');
        const second = RGBA.fromHex('#3399cc');
        const changed = RGBA.fromHex('#5669aa');
        const [palette, setPalette] = createSignal<
          readonly { 400: RGBA }[] | undefined
        >([{ 400: first }, { 400: RGBA.fromHex('#b63355') }, { 400: second }]);
        stub.ctx.data = { location: { default: location, agent: { list } } };
        const baseTheme = stub.ctx.theme as object;
        Object.defineProperty(stub.ctx, 'theme', {
          get: () => ({ ...baseTheme, categorical: palette() }),
        });
        recordTuiAgentModels(
          {
            agentModels: {
              oracle: 'openai/gpt-5-mini',
              explorer: 'anthropic/claude-haiku',
              fixer: 'anthropic/claude-sonnet',
              designer: 'anthropic/claude-opus',
            },
            agentDisplayNames: { oracle: 'Oracle' },
            agentColors: {
              oracle: 'info',
              explorer: '#ff0000',
              fixer: '#235678',
            },
          },
          projectDir,
        );
        let cleanup: (() => void) | undefined;
        let screen: Awaited<ReturnType<typeof testRender>> | undefined;
        try {
          cleanup = (await tui2Plugin.setup(
            stub.ctx as unknown as V2TuiPluginContext,
          )) as (() => void) | undefined;
          (
            stub.ctx.ui as { router: { current: () => unknown } }
          ).router.current = () => ({ type: 'session', sessionID: 'root' });
          const sidebarSlot = stub.slotClaims.find(
            (slot) => slot.append === 'sidebar.content',
          );
          expect(sidebarSlot).toBeDefined();
          screen = await testRender(() => sidebarSlot?.render?.() as never, {
            width: 160,
            height: 40,
          });
          await screen.renderOnce();

          const style = (needle: string) =>
            screen
              ?.captureSpans()
              .lines.flatMap((line) => line.spans)
              .find((span) => span.text.includes(needle))
              ?.fg.toInts();
          expect(style('Oracle')).toEqual(second.toInts());
          expect(list).toHaveBeenCalledWith(stub.ctx.location);
          expect(style('gpt-5-mini')).toEqual(second.toInts());
          expect(style('explorer')).toEqual(RGBA.fromHex('#cc3388').toInts());
          expect(style('claude-haiku')).toEqual(
            RGBA.fromHex('#cc3388').toInts(),
          );
          expect(style('fixer')).toEqual(first.toInts());
          expect(style('designer')).toEqual(RGBA.fromHex('#ffaa00').toInts());
          expect(style('claude-opus')).toEqual(
            RGBA.fromHex('#ffaa00').toInts(),
          );

          setPalette([{ 400: first }, { 400: changed }]);
          await screen.renderOnce();
          expect(style('Oracle')).toEqual(changed.toInts());

          setAgents([
            { id: 'Oracle', color: '#2f9852' },
            { id: 'oracle', hidden: true, color: '#ffaa00' },
            { id: 'explorer' },
          ]);
          await screen.renderOnce();
          expect(style('Oracle')).toEqual(RGBA.fromHex('#2f9852').toInts());
          expect(style('explorer')).toEqual(changed.toInts());
          expect(style('fixer')).toEqual(RGBA.fromHex('#235678').toInts());
          expect(style('claude-sonnet')).toEqual(
            RGBA.fromHex('#235678').toInts(),
          );

          setPalette(undefined);
          await screen.renderOnce();
          expect(style('Oracle')).toEqual(RGBA.fromHex('#2f9852').toInts());
          expect(style('fixer')).toEqual(RGBA.fromHex('#235678').toInts());

          delete stub.ctx.location;
          setAgents(undefined);
          await screen.renderOnce();
          expect(location).toHaveBeenCalled();
          expect(list).toHaveBeenCalledWith(defaultLocation);
          expect(style('Oracle')).toEqual(RGBA.fromHex('#8a8a8a').toInts());
          expect(style('explorer')).toEqual(RGBA.fromHex('#ff0000').toInts());
        } finally {
          cleanup?.();
          screen?.renderer.destroy();
        }
      },
    );

    test.each([true, false])(
      'styles sidebar agent names and model labels independently with compactSidebar=%s (#1968)',
      async (compactSidebar) => {
        const stub = makeSetupCtx();
        const first = RGBA.fromHex('#b63355');
        stub.ctx.data = {
          location: {
            default: () => ({ directory: projectDir, workspaceID: 'default' }),
            agent: {
              list: () => [
                { id: 'Oracle' },
                { id: 'explorer', color: '#cc3388' },
              ],
            },
          },
        };
        const baseTheme = stub.ctx.theme as object;
        Object.defineProperty(stub.ctx, 'theme', {
          get: () => ({ ...baseTheme, categorical: [{ 400: first }] }),
        });
        writeUserConfig({
          ...makeConfig(),
          compactSidebar,
          sidebar: { agentNameColor: '#f5a742', modelColor: 'muted' },
        });
        recordTuiAgentModels(
          {
            agentModels: {
              oracle: 'openai/gpt-5-mini',
              explorer: 'anthropic/claude-haiku',
            },
            agentDisplayNames: { oracle: 'Oracle' },
          },
          projectDir,
        );
        let cleanup: (() => void) | undefined;
        let screen: Awaited<ReturnType<typeof testRender>> | undefined;
        try {
          cleanup = (await tui2Plugin.setup(
            stub.ctx as unknown as V2TuiPluginContext,
          )) as (() => void) | undefined;
          (
            stub.ctx.ui as { router: { current: () => unknown } }
          ).router.current = () => ({ type: 'session', sessionID: 'root' });
          const sidebarSlot = stub.slotClaims.find(
            (slot) => slot.append === 'sidebar.content',
          );
          expect(sidebarSlot).toBeDefined();
          screen = await testRender(() => sidebarSlot?.render?.() as never, {
            width: 160,
            height: 40,
          });
          await screen.renderOnce();

          const hex = (v: string) => RGBA.fromHex(v).toInts();
          const style = (needle: string) =>
            screen
              ?.captureSpans()
              .lines.flatMap((line) => line.spans)
              .find((span) => span.text.includes(needle))
              ?.fg.toInts();
          const applySidebar = async (
            sidebar: Record<string, unknown>,
            needle: string,
            expected: ReturnType<RGBA['toInts']>,
          ) => {
            writeUserConfig({ ...makeConfig(), compactSidebar, sidebar });
            expect(await notifyConfigChanged(projectDir, 'test')).toEqual({
              ok: true,
            });
            await waitFor(async () => {
              await screen?.renderOnce();
              const actual = style(needle);
              return actual?.every((c, i) => c === expected[i]) === true;
            });
            expect(style(needle)).toEqual(expected);
          };

          // Explicit hex agentNameColor + muted modelColor:
          expect(style('Oracle')).toEqual(hex('#f5a742'));
          expect(style('gpt-5-mini')).toEqual(hex('#8a8a8a'));
          expect(style('explorer')).toEqual(hex('#f5a742'));
          expect(style('claude-haiku')).toEqual(hex('#8a8a8a'));

          // modelColor alone keeps per-agent host colors for names:
          await applySidebar({ modelColor: 'muted' }, 'Oracle', first.toInts());
          expect(style('gpt-5-mini')).toEqual(hex('#8a8a8a'));
          expect(style('explorer')).toEqual(hex('#cc3388'));
          expect(style('claude-haiku')).toEqual(hex('#8a8a8a'));

          // Theme tokens ('info' and 'text') resolve independently on v2:
          await applySidebar(
            { agentNameColor: 'info', modelColor: 'text' },
            'Oracle',
            hex('#0ea5e9'),
          );
          expect(style('gpt-5-mini')).toEqual(hex('#f0f0f0'));

          // Explicit 'agent' restores per-agent coloring on both surfaces:
          await applySidebar(
            { agentNameColor: 'agent', modelColor: 'agent' },
            'Oracle',
            first.toInts(),
          );
          expect(style('gpt-5-mini')).toEqual(first.toInts());
          expect(style('explorer')).toEqual(hex('#cc3388'));
          expect(style('claude-haiku')).toEqual(hex('#cc3388'));

          // titleStyle: 'plain' and boldAgentNames: true update live on v2:
          const spanOf = (needle: string) =>
            screen
              ?.captureSpans()
              .lines.flatMap((line) => line.spans)
              .find((span) => span.text.includes(needle));
          const isBold = (needle: string) =>
            ((spanOf(needle)?.attributes ?? 0) & TextAttributes.BOLD) !== 0;

          expect(isBold('OMO-Slim')).toBe(false);
          expect(isBold('Oracle')).toBe(false);
          writeUserConfig({
            ...makeConfig(),
            compactSidebar,
            sidebar: { titleStyle: 'plain', boldAgentNames: true },
          });
          expect(await notifyConfigChanged(projectDir, 'test')).toEqual({
            ok: true,
          });
          await waitFor(async () => {
            await screen?.renderOnce();
            return isBold('OMO-Slim') && isBold('Oracle');
          });
          expect(spanOf('OMO-Slim')?.fg.toInts()).toEqual(hex('#f0f0f0'));
          expect(spanOf('OMO-Slim')?.bg.b).not.toBeCloseTo(210 / 255);
          expect(isBold('OMO-Slim')).toBe(true);
          expect(isBold('Oracle')).toBe(true);
          expect(isBold('explorer')).toBe(true);
          expect(spanOf('explorer')?.fg.toInts()).toEqual(hex('#cc3388'));
          expect(isBold('gpt-5-mini')).toBe(false);
          expect(isBold('claude-haiku')).toBe(false);
        } finally {
          cleanup?.();
          screen?.renderer.destroy();
        }
      },
    );

    test('sidebar subagent rows render session titles from the host session store', async () => {
      writeUserConfig(makeConfig() as unknown as Record<string, unknown>);
      process.env.XDG_DATA_HOME = path.join(configHome, 'sidebar-titles-data');
      process.env.OPENCODE_LOG_DIR = path.join(configHome, 'logs');
      process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS = '60000';
      recordTuiSessionParent('child-a', 'root', projectDir);
      recordTuiSessionParent('child-b', 'root', projectDir);
      recordTuiAgentActivity(
        {
          sessionID: 'child-a',
          agentName: 'explorer',
          active: true,
          details: { alias: 'exp-1', status: 'busy' },
        },
        projectDir,
      );
      recordTuiAgentActivity(
        {
          sessionID: 'child-b',
          agentName: 'explorer',
          active: true,
          details: { alias: 'exp-2', status: 'busy' },
        },
        projectDir,
      );
      recordTuiAgentModels(
        { agentModels: { explorer: 'openai/gpt-5-mini' } },
        projectDir,
      );
      const stub = makeSetupCtx();
      const ui = stub.ctx.ui as {
        router: {
          current: () => unknown;
          navigate: (route: unknown) => void;
        };
      };
      ui.router.current = () => ({ type: 'session', sessionID: 'root' });
      ui.router.navigate = () => {};
      // get() serves titles in O(1); an untitled get() result keeps the
      // alias instead of scanning list() on every render.
      let listCalls = 0;
      stub.ctx.data = {
        session: {
          get: (sessionID: string) => ({
            parentID: 'root',
            agent: 'explorer',
            title: sessionID === 'child-a' ? 'Audit the login flow' : undefined,
          }),
          list: () => {
            listCalls += 1;
            return [
              { id: 'child-a', title: 'Audit the login flow' },
              { id: 'child-b', title: 'Harden the API client' },
            ];
          },
        },
      };
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        const sidebarSlot = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        expect(sidebarSlot).toBeDefined();
        screen = await testRender(() => sidebarSlot?.render?.() as never, {
          width: 100,
          height: 32,
        });
        await screen.renderOnce();
        // Collapsed: both children share one agent row.
        const collapsed = screen.captureCharFrame();
        const lines = collapsed.split('\n');
        const agentRow = lines.findIndex((line) => line.includes('explorer'));
        expect(agentRow).toBeGreaterThan(-1);
        // Expansion is user-driven: click the agent row to reveal the rows.
        await screen.mockMouse.click(
          Math.max(lines[agentRow].indexOf('explorer'), 0) + 2,
          agentRow,
        );
        await screen.renderOnce();
        const frame = screen.captureCharFrame();
        // A titled row shows the title itself; the untitled one keeps its
        // alias.
        expect(frame).toContain('Audit the login flow 1/2');
        expect(frame).not.toContain('exp-1');
        expect(frame).not.toContain('Harden the API client');
        expect(frame).toContain('2/2');
        expect(listCalls).toBe(0);
      } finally {
        cleanup?.();
        screen?.renderer.destroy();
      }
    });

    test('noncompact rows tint the model detail with the configured color', async () => {
      const stub = makeSetupCtx();
      writeUserConfig({ ...makeConfig(), compactSidebar: false });
      recordTuiAgentModels(
        {
          agentModels: {
            oracle: 'openai/gpt-5-mini',
            explorer: 'anthropic/claude-haiku',
          },
          agentColors: { explorer: '#ff0000' },
        },
        projectDir,
      );
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        const sidebarSlot = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        screen = await testRender(() => sidebarSlot?.render?.() as never, {
          width: 160,
          height: 30,
        });
        await screen.renderOnce();

        const spans = screen.captureSpans().lines.flatMap((line) => line.spans);
        const coloredModel = spans.find((span) =>
          span.text.includes('claude-haiku'),
        );
        const mutedModel = spans.find((span) =>
          span.text.includes('gpt-5-mini'),
        );
        const provider = spans.find((span) => span.text.includes('anthropic'));
        expect(coloredModel?.fg.r).toBeCloseTo(1);
        expect(coloredModel?.fg.g).toBeCloseTo(0);
        expect(mutedModel?.fg.r).toBeCloseTo(138 / 255);
        // Field labels and other detail rows stay muted.
        expect(provider?.fg.r).toBeCloseTo(138 / 255);
      } finally {
        cleanup?.();
        screen?.renderer.destroy();
      }
    });

    test('agent hover contrasts with the raised sidebar surface and restores on exit', async () => {
      const stub = makeSetupCtx();
      writeUserConfig(makeConfig() as unknown as Record<string, unknown>);
      recordTuiAgentModels(
        { agentModels: { oracle: 'openai/gpt-5-mini' } },
        projectDir,
      );
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        (stub.ctx.ui as { router: { current: () => unknown } }).router.current =
          () => ({ type: 'session', sessionID: 'root' });
        const sidebarSlot = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        screen = await testRender(() => sidebarSlot?.render?.() as never, {
          width: 80,
          height: 16,
        });
        await screen.renderOnce();

        const row = screen
          .captureCharFrame()
          .split('\n')
          .findIndex((line) => line.includes('oracle'));
        expect(row).toBeGreaterThanOrEqual(0);
        const backgrounds = () =>
          screen
            ?.captureSpans()
            .lines[row]?.spans.map((span) => span.bg.toInts());
        const before = backgrounds();
        expect(before?.length).toBeGreaterThan(0);
        // Unpainted rows inherit the fixture's raised (#202020) sidebar
        // surface. Hover must be an opaque contrast color, not that surface.
        expect(before?.every((color) => color[3] === 0)).toBe(true);
        await screen.mockMouse.moveTo(5, row);
        await screen.renderOnce();
        const hovered = backgrounds();
        expect(hovered).not.toEqual(before);
        const painted = hovered?.filter((color) => color[3] > 0) ?? [];
        expect(
          painted.length > 0 &&
            painted.every(
              (color) => color[0] !== 32 || color[1] !== 32 || color[2] !== 32,
            ),
        ).toBe(true);
        await screen.mockMouse.moveTo(0, 15);
        await screen.renderOnce();
        expect(backgrounds()).toEqual(before);
      } finally {
        cleanup?.();
        screen?.renderer.destroy();
      }
    });

    test('renders retry indicators with the v2 warning token', async () => {
      const stub = makeSetupCtx();
      for (const sessionID of ['retrying', 'retrying2']) {
        recordTuiSessionParent(sessionID, 'root', projectDir);
        recordTuiAgentActivity(
          {
            sessionID,
            agentName: 'oracle',
            active: true,
            details: { status: 'retry' },
          },
          projectDir,
        );
      }
      recordTuiAgentModels(
        { agentModels: { oracle: 'openai/gpt-5-mini' } },
        projectDir,
      );
      (
        stub.ctx.ui as {
          router: { current: () => unknown; navigate?: unknown };
        }
      ).router.current = () => ({ type: 'session', sessionID: 'root' });
      (stub.ctx.ui as { router: { navigate?: unknown } }).router.navigate =
        () => {};
      let cleanup: (() => void) | undefined;
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        const sidebarSlot = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        expect(sidebarSlot).toBeDefined();
        screen = await testRender(() => sidebarSlot?.render?.() as never, {
          width: 100,
          height: 20,
        });
        await screen.renderOnce();
        const initial = screen.captureSpans();
        const agentLine = initial.lines.findIndex((line) =>
          line.spans.some((span) => span.text.includes('oracle')),
        );
        expect(agentLine).toBeGreaterThanOrEqual(0);
        await screen.mockMouse.click(10, agentLine);
        await screen.flush();
        const spans = screen.captureSpans().lines.flatMap((line) => line.spans);
        const retryIndicator = spans.find(
          (span) =>
            Math.abs(span.fg.r - 222 / 255) < 0.01 &&
            Math.abs(span.fg.g - 155 / 255) < 0.01 &&
            Math.abs(span.fg.b - 33 / 255) < 0.01,
        );
        expect(retryIndicator).toBeDefined();
        expect(retryIndicator?.fg.r).toBeCloseTo(222 / 255);
        expect(retryIndicator?.fg.g).toBeCloseTo(155 / 255);
        expect(retryIndicator?.fg.b).toBeCloseTo(33 / 255);
      } finally {
        cleanup?.();
        screen?.renderer.destroy();
      }
    });

    test('re-invokes layer on every app slot render', async () => {
      const stub = makeSetupCtx();
      const cleanup = (await tui2Plugin.setup(
        stub.ctx as unknown as V2TuiPluginContext,
      )) as (() => void) | undefined;

      stub.renderAppSlot();
      stub.renderAppSlot();

      expect(stub.layers).toHaveLength(2);
      cleanup?.();
    });

    test('runs the preset flow when the registered command is invoked', async () => {
      writeUserConfig({
        presets: { cheap: { orchestrator: { model: 'openai/gpt-5-mini' } } },
      });
      const stub = makeSetupCtx();
      const applies: unknown[] = [];
      (stub.ctx.ui as { router: { current: () => unknown } }).router.current =
        () => ({ type: 'session', sessionID: 'root-a' });
      stub.ctx.client = {
        rpc: () => ({
          read: async () => ({
            sessionID: 'root-a',
            status: 'unbound',
            presetName: null,
            affects: 'future-children-only',
          }),
          apply: async (input: unknown) => {
            applies.push(input);
            return {
              sessionID: 'root-a',
              status: 'bound',
              presetName: (input as { presetName: string }).presetName,
              affects: 'future-children-only',
            };
          },
        }),
      };
      const cleanup = (await tui2Plugin.setup(
        stub.ctx as unknown as V2TuiPluginContext,
      )) as (() => void) | undefined;

      stub.renderAppSlot();
      await stub.layers[0]?.commands[0]?.run('cheap');

      expect(applies).toEqual([{ sessionID: 'root-a', presetName: 'cheap' }]);
      expect(readUserConfig().preset).toBeUndefined();
      cleanup?.();
    });

    test('setup keeps the sidebar when keymap.layer is unavailable', async () => {
      const stub = makeSetupCtx({ keymap: false });
      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;

        expect(stub.slotClaims.map((slot) => slot.append)).toEqual([
          'sidebar.content',
          'app',
        ]);
        stub.renderAppSlot();
        expect(stub.layers).toHaveLength(0);
      } finally {
        cleanup?.();
      }
    });

    test('setup registers nothing when disabled by env', async () => {
      process.env.OH_MY_OPENCODE_SLIM_DISABLE = '1';
      const stub = makeSetupCtx();

      const cleanup = await tui2Plugin.setup(
        stub.ctx as unknown as V2TuiPluginContext,
      );

      expect(stub.slotClaims).toHaveLength(0);
      expect(stub.layers).toHaveLength(0);
      expect(cleanup).toBeUndefined();
    });

    test('layer includes omo.kill_all with alt+w bind', async () => {
      const stub = makeSetupCtx();
      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;

        stub.renderAppSlot();

        const command = stub.layers[0]?.commands.find(
          (c) => c.id === 'omo.kill_all',
        );
        expect(command?.title).toBe('OMO: kill all running subagents');
        expect(command?.group).toBe('System');
        expect(command?.palette).toBe(true);
        expect(command?.slash).toEqual({ name: 'killall' });
        expect((command as { bind?: string } | undefined)?.bind).toBe('alt+w');
      } finally {
        cleanup?.();
      }
    });

    test('omo.kill_all run aborts visible-conversation running subagents and toasts', async () => {
      const originalDataHome = process.env.XDG_DATA_HOME;
      const dataHome = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-kill2-'));
      const aborts: string[] = [];
      const toasts: string[] = [];
      let cleanup: (() => void) | undefined;
      try {
        process.env.XDG_DATA_HOME = dataHome;
        recordTuiSessionParent('ora-live', 'conv-1', projectDir);
        recordTuiAgentActivity(
          {
            sessionID: 'ora-live',
            agentName: 'oracle',
            active: true,
            details: { status: 'busy' },
          },
          projectDir,
        );

        const stub = makeSetupCtx();
        (stub.ctx as { client?: unknown }).client = {
          v2: {},
          session: {
            abort: async (args: { sessionID: string }) => {
              aborts.push(args.sessionID);
            },
          },
        };
        (stub.ctx.ui as { router?: unknown }).router = {
          current: () => ({ type: 'session', sessionID: 'conv-1' }),
        };
        (stub.ctx.ui as { toast?: unknown }).toast = {
          show: (toast: { message: string }) => {
            toasts.push(toast.message);
          },
        };

        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        stub.renderAppSlot();

        const command = stub.layers[0]?.commands.find(
          (c) => c.id === 'omo.kill_all',
        );
        await command?.run();
        // run() is fire-and-forget; drain the flow before checking the toast.
        await tick();

        expect(aborts).toEqual(['ora-live']);
        expect(toasts).toHaveLength(1);
        expect(toasts[0]).toContain('Kill-all sent to 1 running subagent');
      } finally {
        cleanup?.();
        fs.rmSync(dataHome, { recursive: true, force: true });
        if (originalDataHome === undefined) delete process.env.XDG_DATA_HOME;
        else process.env.XDG_DATA_HOME = originalDataHome;
      }
    });

    test('omo.kill_all uses host sessions without a sidebar snapshot', async () => {
      const originalDataHome = process.env.XDG_DATA_HOME;
      const dataHome = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-kill2-'));
      const interrupts: string[] = [];
      const toasts: string[] = [];
      const sessions = {
        'conv-1': { id: 'conv-1', agent: 'orchestrator', time: { created: 1 } },
        'ora-live': {
          id: 'ora-live',
          parentID: 'conv-1',
          agent: 'oracle',
          time: { created: 2, busy: 3 },
        },
      };
      let cleanup: (() => void) | undefined;
      try {
        process.env.XDG_DATA_HOME = dataHome;
        const stub = makeSetupCtx();
        stub.ctx.data = {
          session: {
            get: (id: string) => sessions[id as keyof typeof sessions],
            family: () => ['conv-1', 'ora-live'],
            status: () => 'running',
          },
        };
        stub.ctx.client = {
          session: {
            interrupt: async ({ sessionID }: { sessionID: string }) => {
              interrupts.push(sessionID);
              return { interrupted: true };
            },
          },
        };
        (stub.ctx.ui as { router?: unknown }).router = {
          current: () => ({ type: 'session', sessionID: 'conv-1' }),
        };
        (stub.ctx.ui as { toast?: unknown }).toast = {
          show: ({ message }: { message: string }) => toasts.push(message),
        };
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        stub.renderAppSlot();

        const command = stub.layers[0]?.commands.find(
          (c) => c.id === 'omo.kill_all',
        );
        await command?.run();
        await tick();

        expect(interrupts).toEqual(['ora-live']);
        expect(toasts).toEqual(['Kill-all sent to 1 running subagent.']);
      } finally {
        cleanup?.();
        fs.rmSync(dataHome, { recursive: true, force: true });
        if (originalDataHome === undefined) delete process.env.XDG_DATA_HOME;
        else process.env.XDG_DATA_HOME = originalDataHome;
      }
    });

    test('fallback command navigates to the latest subagent even without tabs', async () => {
      const stub = makeSetupCtx();
      const navigated: unknown[] = [];
      const toasts: string[] = [];
      stub.ctx.data = {
        session: {
          list: () => [
            { id: 'ora-old', parentID: 'conv-1', time: { created: 1 } },
            { id: 'ora-new', parentID: 'conv-1', time: { created: 2 } },
            { id: 'other', parentID: 'conv-2', time: { created: 3 } },
          ],
        },
      };
      (stub.ctx.ui as { router?: unknown }).router = {
        current: () => ({ type: 'session', sessionID: 'conv-1' }),
        navigate: (destination: unknown) => navigated.push(destination),
      };
      (stub.ctx.ui as { tabs?: unknown }).tabs = {
        enabled: () => false,
      };
      (stub.ctx.ui as { toast?: unknown }).toast = {
        show: (toast: { message: string }) => {
          toasts.push(toast.message);
        },
      };

      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        stub.renderAppSlot();

        const command = stub.layers[0]?.commands.find(
          (c) => c.id === 'omo.open_subagent',
        );
        expect(command).toBeDefined();
        expect(navigated).toEqual([]);

        await command?.run();
        expect(navigated).toEqual([{ type: 'session', sessionID: 'ora-new' }]);
        expect(toasts[0]).toContain('ora-new');
      } finally {
        cleanup?.();
      }
    });

    test('a standalone host never wires panes even with a multiplexer configured', async () => {
      const stub = makeSetupCtx();
      const projectConfigDir = path.join(projectDir, '.opencode');
      fs.mkdirSync(projectConfigDir, { recursive: true });
      fs.writeFileSync(
        path.join(projectConfigDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({ sidebar: false, multiplexer: { type: 'tmux' } }),
      );
      process.env.TMUX_PANE = '%1';
      const originalArgv = process.argv;
      process.argv = [...originalArgv, '--standalone'];

      const subscriptions: string[] = [];
      stub.ctx.data = {
        on: (type: string) => {
          subscriptions.push(type);
          return () => {};
        },
      };
      stub.ctx.client = {
        server: {
          info: async () => ({ urls: ['http://127.0.0.1:9999'] }),
        },
      };

      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        // Standalone: no wiring, no subscriptions (diagnostic path instead).
        expect(subscriptions).toEqual([]);
      } finally {
        cleanup?.();
        process.argv = originalArgv;
      }
    });

    test('wires the v2 pane lifecycle in shared mode and disposes it on cleanup', async () => {
      const stub = makeSetupCtx();
      const projectConfigDir = path.join(projectDir, '.opencode');
      fs.mkdirSync(projectConfigDir, { recursive: true });
      fs.writeFileSync(
        path.join(projectConfigDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({ sidebar: false, multiplexer: { type: 'tmux' } }),
      );
      process.env.TMUX_PANE = '%1';

      const subscriptions = new Map<string, unknown>();
      const unsubscribed: string[] = [];
      let infoCalls = 0;
      stub.ctx.data = {
        on: (type: string, handler: (event: unknown) => void) => {
          subscriptions.set(type, handler);
          return () => {
            unsubscribed.push(type);
          };
        },
      };
      // First call resolves the shared-service base URL; every later call is
      // the liveness probe, which fails here so the wiring never reaches the
      // real adapter factory (no tmux commands run during the test).
      stub.ctx.client = {
        server: {
          info: async () => {
            infoCalls += 1;
            if (infoCalls === 1) return { urls: ['http://127.0.0.1:1'] };
            throw new Error('probe down');
          },
        },
      };

      const expectedEvents = [
        'session.created',
        'session.deleted',
        'session.execution.failed',
        'session.execution.interrupted',
        'session.execution.started',
        'session.execution.succeeded',
        'session.idle',
      ];

      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;

        // The wiring subscribes through the host `data.on` feed, proving the
        // lifecycle was established for this v2 process.
        expect([...subscriptions.keys()].sort()).toEqual(expectedEvents);
      } finally {
        cleanup?.();
        cleanup = undefined;
      }

      // Disposal must release every host subscription (fire-and-forget in the
      // setup cleanup; the unsubscribe loop runs synchronously).
      expect([...unsubscribed].sort()).toEqual(expectedEvents);
    });

    async function assertProjectPaneAdmission(sidebar: boolean) {
      writeUserConfig({
        sidebar,
        autoUpdate: false,
      });
      const projectB = path.join(projectDir, 'project-b');
      for (const [directory, type] of [
        [projectDir, 'tmux'],
        [projectB, 'none'],
      ]) {
        const configDir = path.join(directory, '.opencode');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(
          path.join(configDir, 'oh-my-opencode-slim.json'),
          JSON.stringify({ multiplexer: { type } }),
        );
      }
      process.env.TMUX_PANE = '%test';
      const originalArgv = process.argv;
      process.argv = ['opencode'];
      const spawn = jest
        .spyOn(TmuxMultiplexer.prototype, 'spawnPane')
        .mockResolvedValue({ success: true, paneId: '%test-child' });
      const close = jest
        .spyOn(TmuxMultiplexer.prototype, 'closePane')
        .mockResolvedValue(true);
      const sweep = jest
        .spyOn(TmuxMultiplexer.prototype, 'listPanesWithTitles')
        .mockResolvedValue([]);
      const stub = makeSetupCtx();
      let directory = projectDir;
      let parent = 'parent-a';
      Object.defineProperty(stub.ctx, 'location', {
        get: () => ({ directory }),
      });
      (stub.ctx.ui as { router: { current: () => unknown } }).router.current =
        () => ({ type: 'session', sessionID: parent });
      const handlers = new Map<string, (event: unknown) => void>();
      stub.ctx.data = {
        on: (type: string, handler: (event: unknown) => void) => {
          handlers.set(type, handler);
          return () => handlers.delete(type);
        },
      };
      stub.ctx.client = {
        server: { info: async () => ({ urls: ['http://127.0.0.1:1'] }) },
        session: {
          list: async () => [],
          active: async () => ({ 'child-a': {}, 'child-b': {} }),
        },
      };
      jest.useFakeTimers();
      let cleanup: (() => Promise<void>) | undefined;
      try {
        expect(readTuiGates(projectB, 'v2').gates.multiplexerType).toBe('none');
        cleanup = await baseTui.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        );
        handlers.get('session.created')?.({
          data: {
            sessionID: 'child-a',
            parentID: parent,
            location: { directory },
          },
        });
        for (let i = 0; i < 40; i += 1) await Promise.resolve();
        expect(spawn).toHaveBeenCalledTimes(1);
        directory = projectB;
        parent = 'parent-b';
        handlers.get('session.created')?.({
          data: {
            sessionID: 'child-b',
            parentID: parent,
            location: { directory },
          },
        });
        for (let i = 0; i < 40; i += 1) await Promise.resolve();
        expect(spawn).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(5_000);
        for (let i = 0; i < 40; i += 1) await Promise.resolve();
        handlers.get('session.created')?.({
          data: {
            sessionID: 'child-b',
            parentID: parent,
            location: { directory },
          },
        });
        for (let i = 0; i < 40; i += 1) await Promise.resolve();
        expect(spawn).toHaveBeenCalledTimes(1);
      } finally {
        await cleanup?.();
        jest.useRealTimers();
        process.argv = originalArgv;
        spawn.mockRestore();
        close.mockRestore();
        sweep.mockRestore();
      }
    }

    test('sidebar-off project changes apply the new pane admission', () =>
      assertProjectPaneAdmission(false));

    test('sidebar-on project changes apply the new pane admission', () =>
      assertProjectPaneAdmission(true));

    test('sidebar refresh renders project config already synced by pane wiring', async () => {
      writeUserConfig({
        ...makeConfig(),
        sidebar: true,
        autoUpdate: false,
      });
      process.env.XDG_DATA_HOME = path.join(configHome, 'sidebar-project-data');
      process.env.TMUX_PANE = '%test';
      delete process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS;
      delete process.env.OH_MY_OPENCODE_SLIM_PANE_VIEWER;
      const originalArgv = process.argv;
      process.argv = ['opencode'];
      const projectB = path.join(projectDir, 'project-b');
      for (const [directory, type, preset] of [
        [projectDir, 'tmux', 'balanced'],
        [projectB, 'none', 'cheap'],
      ]) {
        const configDir = path.join(directory, '.opencode');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(
          path.join(configDir, 'oh-my-opencode-slim.json'),
          JSON.stringify({
            multiplexer: { type },
            preset,
            compactSidebar: type !== 'none',
          }),
        );
      }
      const sweep = jest
        .spyOn(TmuxMultiplexer.prototype, 'listPanesWithTitles')
        .mockResolvedValue([]);
      const spawn = jest
        .spyOn(TmuxMultiplexer.prototype, 'spawnPane')
        .mockResolvedValue({ success: true, paneId: '%test-child' });
      const close = jest
        .spyOn(TmuxMultiplexer.prototype, 'closePane')
        .mockResolvedValue(true);
      const stub = makeSetupCtx();
      let directory = projectDir;
      (stub.ctx.ui as { router: { current: () => unknown } }).router.current =
        () => ({
          type: 'session',
          sessionID: directory === projectDir ? 'parent-a' : 'parent-b',
        });
      Object.defineProperty(stub.ctx, 'location', {
        get: () => ({ directory }),
      });
      const handlers = new Map<string, (event: unknown) => void>();
      stub.ctx.data = {
        session: {
          get: (id: string) => ({
            id,
            time: { created: 0 },
            location: { directory },
          }),
        },
        on: (type: string, handler: (event: unknown) => void) => {
          handlers.set(type, handler);
          return () => handlers.delete(type);
        },
      };
      stub.ctx.client = {
        server: { info: async () => ({ urls: ['http://127.0.0.1:1'] }) },
        session: { list: async () => [], active: async () => ({}) },
        rpc: () => ({
          read: async (input: { sessionID: string }) => ({
            sessionID: input.sessionID,
            status: 'unbound',
            presetName: null,
            affects: 'future-children-only',
          }),
        }),
      };
      let notifyRender = () => {};
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      stub.ctx.renderer = {
        requestRender: () => {
          notifyRender();
          screen?.renderer.requestRender();
        },
      };
      jest.useFakeTimers();
      let cleanup: (() => Promise<void>) | undefined;
      try {
        let rendered = new Promise<void>((resolve) => {
          notifyRender = resolve;
        });
        cleanup = await baseTui.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        );
        await rendered;
        for (let i = 0; i < 5; i += 1) await Promise.resolve();
        const sidebar = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        if (!sidebar?.render) throw new Error('Sidebar slot missing');
        screen = await testRender(() => sidebar.render?.() as never, {
          width: 80,
          height: 24,
        });
        await screen.renderOnce();
        expect(screen.captureCharFrame()).toContain('Preset balanced');
        directory = projectB;
        handlers.get('session.created')?.({
          data: {
            sessionID: 'child-b',
            parentID: 'parent-b',
            location: { directory },
          },
        });
        rendered = new Promise<void>((resolve) => {
          notifyRender = resolve;
        });
        jest.advanceTimersByTime(1_000);
        await rendered;
        await screen.renderOnce();
        expect(screen.captureCharFrame()).toContain('Preset cheap');
        for (let i = 0; i < 5; i += 1) await Promise.resolve();
        rendered = new Promise<void>((resolve) => {
          notifyRender = resolve;
        });
        recordTuiAgentModels(
          { agentModels: { oracle: 'r2-provider/r2-model' } },
          projectB,
        );
        jest.advanceTimersByTime(1_000);
        await rendered;
        await screen.renderOnce();
        expect(screen.captureCharFrame()).toContain('r2-model');
        expect(screen.captureCharFrame()).toContain('r2-provider');
      } finally {
        await cleanup?.();
        jest.useRealTimers();
        process.argv = originalArgv;
        sweep.mockRestore();
        spawn.mockRestore();
        close.mockRestore();
        screen?.renderer.destroy();
      }
    });

    test('sidebar updates the default preset changed in the preset manager', async () => {
      writeUserConfig({
        ...makeConfig(),
        autoUpdate: false,
        multiplexer: { type: 'none' },
      });
      process.env.XDG_DATA_HOME = path.join(configHome, 'preset-sidebar-data');
      delete process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS;
      delete process.env.OH_MY_OPENCODE_SLIM_PANE_VIEWER;
      const stub = makeSetupCtx({ sessionDirectory: projectDir });
      const ui = stub.ctx.ui as {
        router: { current: () => unknown };
        dialog?: unknown;
      };
      ui.router.current = () => ({ type: 'session', sessionID: 'root' });
      const selections = ['cheap', 'apply', 'global'];
      ui.dialog = {
        select: async () => selections.shift(),
        prompt: async () => undefined,
        confirm: async () => true,
      };
      let notifyRead = () => {};
      stub.ctx.client = {
        rpc: () => ({
          read: async () => {
            notifyRead();
            return {
              sessionID: 'root',
              status: 'bound',
              presetName: 'session-team',
              affects: 'future-children-only',
              team: {
                agentModels: { oracle: 'provider/model' },
                agentVariants: {},
                inheritance: {},
              },
            };
          },
        }),
      };
      let notifyRender = () => {};
      let screen: Awaited<ReturnType<typeof testRender>> | undefined;
      stub.ctx.renderer = {
        requestRender: () => {
          notifyRender();
          screen?.renderer.requestRender();
        },
      };
      jest.useFakeTimers();
      let cleanup: (() => Promise<void>) | undefined;
      try {
        let rendered = new Promise<void>((resolve) => {
          notifyRender = resolve;
        });
        cleanup = await baseTui.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        );
        await rendered;
        for (let i = 0; i < 5; i += 1) await Promise.resolve();
        rendered = new Promise<void>((resolve) => {
          notifyRender = resolve;
        });
        recordTuiAgentModels(
          { agentModels: { oracle: 'provider/model' } },
          projectDir,
        );
        jest.advanceTimersByTime(1_000);
        await rendered;
        const sidebar = stub.slotClaims.find(
          (slot) => slot.append === 'sidebar.content',
        );
        if (!sidebar?.render) throw new Error('Sidebar slot missing');
        screen = await testRender(() => sidebar.render?.() as never, {
          width: 80,
          height: 24,
        });
        await screen.renderOnce();
        expect(screen.captureCharFrame()).toContain(
          'Preset session-team · default balanced',
        );

        await runPresetFlow(stub.ctx as unknown as V2TuiPluginContext);
        expect(readUserConfig().preset).toBe('cheap');
        const refreshed = new Promise<void>((resolve) => {
          notifyRead = resolve;
        });
        jest.advanceTimersByTime(1_000);
        await refreshed;
        await screen.renderOnce();
        expect(screen.captureCharFrame()).toContain(
          'Preset session-team · default cheap',
        );
      } finally {
        await cleanup?.();
        jest.useRealTimers();
        screen?.renderer.destroy();
      }
    });

    test('pane wiring follows the live v2 project location', async () => {
      writeUserConfig({ sidebar: false, multiplexer: { type: 'tmux' } });
      process.env.TMUX_PANE = '%1';
      delete process.env.TMUX;
      const originalArgv = process.argv;
      process.argv = ['opencode'];
      const stub = makeSetupCtx();
      let directory = projectDir;
      Object.defineProperty(stub.ctx, 'location', {
        get: () => ({ directory }),
      });
      const ui = stub.ctx.ui as { router: { current: () => unknown } };
      ui.router.current = () => ({ type: 'session', sessionID: 'parent' });
      const handlers = new Map<string, (event: unknown) => void>();
      stub.ctx.data = {
        on: (type: string, handler: (event: unknown) => void) => {
          handlers.set(type, handler);
          return () => handlers.delete(type);
        },
      };
      const reads: string[] = [];
      stub.ctx.client = {
        server: { info: async () => ({ urls: ['http://127.0.0.1:1'] }) },
        session: {
          list: async (input: { directory: string; parentID?: string }) => {
            if (!input.parentID) reads.push(input.directory);
            return [];
          },
          active: async () => [],
        },
      };
      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        for (let i = 0; i < 20; i += 1) await Promise.resolve();
        reads.length = 0;
        directory = `${projectDir}-new`;
        handlers.get('session.created')?.({
          data: {
            sessionID: 'child',
            parentID: 'parent',
            location: { directory },
          },
        });
        for (let i = 0; i < 20; i += 1) await Promise.resolve();
        expect(reads).toContain(directory);
      } finally {
        cleanup?.();
        process.argv = originalArgv;
      }
    });

    test('pane wiring retries a transient initial shared server failure', async () => {
      writeUserConfig({
        sidebar: false,
        autoUpdate: false,
        multiplexer: { type: 'tmux' },
      });
      process.env.TMUX_PANE = '%1';
      delete process.env.TMUX;
      const originalArgv = process.argv;
      process.argv = ['opencode'];
      const stub = makeSetupCtx();
      const subscriptions: string[] = [];
      stub.ctx.data = {
        on: (type: string) => {
          subscriptions.push(type);
          return () => {};
        },
      };
      let available = false;
      let calls = 0;
      stub.ctx.client = {
        server: {
          info: async () => {
            calls += 1;
            if (!available) throw new Error('temporary');
            return { urls: ['http://127.0.0.1:1'] };
          },
        },
      };
      jest.useFakeTimers();
      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        expect(calls).toBe(1);
        expect(subscriptions).toEqual([]);
        available = true;
        jest.advanceTimersByTime(5_000);
        for (let i = 0; i < 30; i += 1) await Promise.resolve();
        expect(calls).toBeGreaterThan(1);
        expect(subscriptions).toContain('session.created');
      } finally {
        cleanup?.();
        jest.useRealTimers();
        process.argv = originalArgv;
      }
    });

    test('does not wire panes when the v2 server URL cannot be resolved', async () => {
      const stub = makeSetupCtx();
      const projectConfigDir = path.join(projectDir, '.opencode');
      fs.mkdirSync(projectConfigDir, { recursive: true });
      fs.writeFileSync(
        path.join(projectConfigDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({ sidebar: false, multiplexer: { type: 'tmux' } }),
      );
      process.env.TMUX_PANE = '%1';

      const subscriptions: string[] = [];
      stub.ctx.data = {
        on: (type: string) => {
          subscriptions.push(type);
          return () => {};
        },
      };
      stub.ctx.client = {
        server: {
          info: async () => {
            throw new Error('service down');
          },
        },
      };

      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        expect(subscriptions).toEqual([]);
      } finally {
        cleanup?.();
      }
    });

    test('rebuilds the pane wiring when multiplexer.type is enabled (hot reload)', async () => {
      const stub = makeSetupCtx();
      const projectConfigDir = path.join(projectDir, '.opencode');
      fs.mkdirSync(projectConfigDir, { recursive: true });
      const configPath = path.join(
        projectConfigDir,
        'oh-my-opencode-slim.json',
      );
      fs.writeFileSync(
        configPath,
        JSON.stringify({ sidebar: false, multiplexer: { type: 'none' } }),
      );
      process.env.TMUX_PANE = '%1';

      const subscriptions = new Map<string, unknown>();
      const unsubscribed: string[] = [];
      let infoCalls = 0;
      stub.ctx.data = {
        on: (type: string, handler: (event: unknown) => void) => {
          subscriptions.set(type, handler);
          return () => {
            unsubscribed.push(type);
          };
        },
      };
      stub.ctx.client = {
        server: {
          info: async () => {
            infoCalls += 1;
            if (infoCalls === 1) return { urls: ['http://127.0.0.1:1'] };
            throw new Error('probe down');
          },
        },
      };

      const expectedEvents = [
        'session.created',
        'session.deleted',
        'session.execution.failed',
        'session.execution.interrupted',
        'session.execution.started',
        'session.execution.succeeded',
        'session.idle',
      ];

      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        // Disabled at startup: no wiring and no host subscriptions.
        expect(subscriptions.size).toBe(0);

        // v2 hot-reloads config; enabling panes must rebuild the wiring
        // without waiting for a restart.
        fs.writeFileSync(
          configPath,
          JSON.stringify({ sidebar: false, multiplexer: { type: 'tmux' } }),
        );
        // Drive the real config notification instead of waiting on a guessed
        // poll interval (the sidebar-off interval is intentionally 5s).
        const notified = await notifyConfigChanged(
          projectDir,
          'pane-enable-test',
        );
        expect(notified.ok).toBe(true);
        const input = readTuiGates(projectDir, 'v2');
        expect(input.gates.multiplexerType).toBe('tmux');
        expect(input.paneConfig?.invalid).toBe(false);
        await waitFor(() => subscriptions.size > 0);
        expect([...subscriptions.keys()].sort()).toEqual(expectedEvents);
      } finally {
        cleanup?.();
        cleanup = undefined;
      }
      expect([...unsubscribed].sort()).toEqual(expectedEvents);
    });

    test('disposes the pane wiring when multiplexer.type is disabled (hot reload)', async () => {
      const stub = makeSetupCtx();
      const projectConfigDir = path.join(projectDir, '.opencode');
      fs.mkdirSync(projectConfigDir, { recursive: true });
      const configPath = path.join(
        projectConfigDir,
        'oh-my-opencode-slim.json',
      );
      fs.writeFileSync(
        configPath,
        JSON.stringify({ multiplexer: { type: 'tmux' } }),
      );
      process.env.TMUX_PANE = '%1';

      const subscriptions = new Map<string, unknown>();
      const unsubscribed: string[] = [];
      let infoCalls = 0;
      stub.ctx.data = {
        on: (type: string, handler: (event: unknown) => void) => {
          subscriptions.set(type, handler);
          return () => {
            unsubscribed.push(type);
          };
        },
      };
      stub.ctx.client = {
        server: {
          info: async () => {
            infoCalls += 1;
            if (infoCalls === 1) return { urls: ['http://127.0.0.1:1'] };
            throw new Error('probe down');
          },
        },
      };

      const expectedEvents = [
        'session.created',
        'session.deleted',
        'session.execution.failed',
        'session.execution.interrupted',
        'session.execution.started',
        'session.execution.succeeded',
        'session.idle',
      ];

      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        expect([...subscriptions.keys()].sort()).toEqual([
          'agent.updated',
          ...expectedEvents,
        ]);

        // Disabling panes must dispose the live wiring instead of leaving it
        // creating panes for the rest of the process lifetime.
        fs.writeFileSync(
          configPath,
          JSON.stringify({ multiplexer: { type: 'none' } }),
        );
        const notified = await notifyConfigChanged(
          projectDir,
          'pane-disable-test',
        );
        expect(notified.ok).toBe(true);
        await waitFor(() => unsubscribed.length >= expectedEvents.length);
        expect([...unsubscribed].sort()).toEqual(expectedEvents);
      } finally {
        cleanup?.();
        cleanup = undefined;
      }
      expect(unsubscribed).toContain('agent.updated');
    });

    test('disposes the pane wiring on hot reload with the sidebar disabled', async () => {
      // Keep this poll-driven config reload fast without depending on the
      // production 5s sidebar-off interval.
      process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS = '25';
      const stub = makeSetupCtx();
      const projectConfigDir = path.join(projectDir, '.opencode');
      fs.mkdirSync(projectConfigDir, { recursive: true });
      const configPath = path.join(
        projectConfigDir,
        'oh-my-opencode-slim.json',
      );
      fs.writeFileSync(
        configPath,
        JSON.stringify({ sidebar: false, multiplexer: { type: 'tmux' } }),
      );
      process.env.TMUX_PANE = '%1';

      const subscriptions = new Map<string, unknown>();
      const unsubscribed: string[] = [];
      let infoCalls = 0;
      stub.ctx.data = {
        on: (type: string, handler: (event: unknown) => void) => {
          subscriptions.set(type, handler);
          return () => {
            unsubscribed.push(type);
          };
        },
      };
      stub.ctx.client = {
        server: {
          info: async () => {
            infoCalls += 1;
            if (infoCalls === 1) return { urls: ['http://127.0.0.1:1'] };
            throw new Error('probe down');
          },
        },
      };

      const expectedEvents = [
        'session.created',
        'session.deleted',
        'session.execution.failed',
        'session.execution.interrupted',
        'session.execution.started',
        'session.execution.succeeded',
        'session.idle',
      ];

      let cleanup: (() => void) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => void) | undefined;
        expect([...subscriptions.keys()].sort()).toEqual(expectedEvents);

        // The sidebar switch must not take the pane config listener with it.
        fs.writeFileSync(
          configPath,
          JSON.stringify({ sidebar: false, multiplexer: { type: 'none' } }),
        );
        const notified = await notifyConfigChanged(
          projectDir,
          'pane-disable-test',
        );
        expect(notified.ok).toBe(true);
        await waitFor(() => unsubscribed.length >= expectedEvents.length);
        expect([...unsubscribed].sort()).toEqual(expectedEvents);
      } finally {
        cleanup?.();
        cleanup = undefined;
      }
    });

    test('does not leave live pane wiring behind when teardown races a rebuild', async () => {
      const stub = makeSetupCtx();
      const projectConfigDir = path.join(projectDir, '.opencode');
      fs.mkdirSync(projectConfigDir, { recursive: true });
      const configPath = path.join(
        projectConfigDir,
        'oh-my-opencode-slim.json',
      );
      fs.writeFileSync(
        configPath,
        JSON.stringify({ sidebar: false, multiplexer: { type: 'none' } }),
      );
      process.env.TMUX_PANE = '%1';

      const subscriptions = new Map<string, unknown>();
      const unsubscribed: string[] = [];
      let releaseResolve: ((value: { urls: string[] }) => void) | undefined;
      let infoCalls = 0;
      stub.ctx.data = {
        on: (type: string, handler: (event: unknown) => void) => {
          subscriptions.set(type, handler);
          return () => {
            unsubscribed.push(type);
          };
        },
      };
      stub.ctx.client = {
        server: {
          info: async () => {
            infoCalls += 1;
            if (infoCalls === 1) {
              return await new Promise<{ urls: string[] }>((resolve) => {
                releaseResolve = resolve;
              });
            }
            throw new Error('probe down');
          },
        },
      };

      const expectedEvents = [
        'session.created',
        'session.deleted',
        'session.execution.failed',
        'session.execution.interrupted',
        'session.execution.started',
        'session.execution.succeeded',
        'session.idle',
      ];

      let cleanup: (() => Promise<void>) | undefined;
      try {
        cleanup = (await tui2Plugin.setup(
          stub.ctx as unknown as V2TuiPluginContext,
        )) as (() => Promise<void>) | undefined;
        expect(subscriptions.size).toBe(0);

        // Start a rebuild, let it park on the host probe, then tear down
        // while it is still waiting.
        fs.writeFileSync(
          configPath,
          JSON.stringify({ sidebar: false, multiplexer: { type: 'tmux' } }),
        );
        const notified = await notifyConfigChanged(
          projectDir,
          'pane-rebuild-test',
        );
        expect(notified.ok).toBe(true);
        for (let i = 0; i < 30; i += 1) await Promise.resolve();
        expect(infoCalls).toBeGreaterThan(0);
        const done = cleanup();
        let completed = false;
        void done.then(() => {
          completed = true;
        });
        await Promise.resolve();
        expect(completed).toBe(false);
        cleanup = undefined;
        releaseResolve?.({ urls: ['http://127.0.0.1:1'] });

        // The late wiring must dispose itself instead of staying subscribed
        // (and creating panes) for a closed TUI.
        await done;
        expect([...unsubscribed].sort()).toEqual(expectedEvents);
      } finally {
        cleanup?.();
      }
    });
  });
});

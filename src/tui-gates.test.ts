import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as featureGates from './config/feature-gates';
import { MultiplexerConfigSchema } from './config/schema';
import { readPluginConfigSnapshot } from './config/snapshot';
import { decideAdmission } from './multiplexer/client/tui-wiring';
import tuiPlugin, { readConfigState, readTuiGates } from './tui';
import { readTuiGatesOnly } from './tui-gates';
import { tick } from './utils/test-timers';

interface TestEnvironment {
  root: string;
  projectDir: string;
  restore: () => void;
}

const ENV_KEYS = [
  'OPENCODE_CONFIG_DIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'OPENCODE_LOG_DIR',
  'OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS',
  'OH_MY_OPENCODE_SLIM_DISABLE',
  'OH_MY_OPENCODE_SLIM_PRESET',
  'OMOS_TEST_TUI_PRESET',
] as const;

function makeTestEnvironment(): TestEnvironment {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omos-tui-gates-'));
  const projectDir = path.join(root, 'project');
  fs.mkdirSync(projectDir, { recursive: true });
  const original = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  );
  const configDir = path.join(root, 'opencode-config');

  process.env.OPENCODE_CONFIG_DIR = configDir;
  process.env.XDG_CONFIG_HOME = path.join(root, 'xdg-config');
  process.env.XDG_DATA_HOME = path.join(root, 'xdg-data');
  process.env.OPENCODE_LOG_DIR = path.join(root, 'logs');
  delete process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS;
  delete process.env.OH_MY_OPENCODE_SLIM_DISABLE;
  delete process.env.OH_MY_OPENCODE_SLIM_PRESET;
  delete process.env.OMOS_TEST_TUI_PRESET;
  fs.mkdirSync(configDir, { recursive: true });

  return {
    root,
    projectDir,
    restore: () => {
      for (const key of ENV_KEYS) {
        const value = original[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}

function writeUserConfig(config: Record<string, unknown>): void {
  const configDir = process.env.OPENCODE_CONFIG_DIR;
  if (!configDir) throw new Error('OPENCODE_CONFIG_DIR not set');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(
    path.join(configDir, 'oh-my-opencode-slim.json'),
    JSON.stringify(config, null, 2),
  );
}

function writeProjectConfig(
  projectDir: string,
  config: Record<string, unknown>,
): void {
  const configDir = path.join(projectDir, '.opencode');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(
    path.join(configDir, 'oh-my-opencode-slim.json'),
    JSON.stringify(config, null, 2),
  );
}

type Dispose = () => void | Promise<void>;

function makeSidebarApi(projectDir: string): {
  api: Record<string, unknown>;
  disposers: Dispose[];
} {
  const disposers: Dispose[] = [];
  const api = {
    location: { directory: projectDir },
    renderer: { requestRender: () => {} },
    theme: { text: {}, background: {}, border: {} },
    ui: {
      router: { current: () => ({ type: 'home' }) },
      slot: () => () => {},
    },
  };
  apiDisposers.set(api, disposers);
  return { api, disposers };
}

const apiDisposers = new WeakMap<Record<string, unknown>, Dispose[]>();

async function runSidebar(api: Record<string, unknown>): Promise<void> {
  const dispose = await tuiPlugin.setup(api as never);
  if (dispose) apiDisposers.get(api)?.push(dispose);
}

function spyOnIntervals(): {
  delays: number[];
  callbacks: Map<number, () => void>;
  restore: () => void;
} {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const timerHost = globalThis as unknown as {
    setInterval: typeof setInterval;
    clearInterval: typeof clearInterval;
  };
  const delays: number[] = [];
  const callbacks = new Map<number, () => void>();
  const setIntervalSpy = mock((callback: () => void, delay?: number) => {
    callbacks.set(delay ?? 0, callback);
    delays.push(delay ?? 0);
    return 0 as unknown as ReturnType<typeof setInterval>;
  });
  const clearIntervalSpy = mock((_timer: unknown) => {});
  timerHost.setInterval = setIntervalSpy as unknown as typeof setInterval;
  timerHost.clearInterval = clearIntervalSpy as unknown as typeof clearInterval;
  return {
    delays,
    callbacks,
    restore: () => {
      timerHost.setInterval = originalSetInterval;
      timerHost.clearInterval = originalClearInterval;
    },
  };
}

describe('TUI feature gates', () => {
  let env: TestEnvironment;

  beforeEach(() => {
    env = makeTestEnvironment();
  });

  afterEach(() => {
    env.restore();
    fs.rmSync(env.root, { recursive: true, force: true });
  });

  test('question timeout defaults off and follows the configured value', () => {
    // Mutation: omit timeout from the TUI gate projection.
    writeUserConfig({});
    expect(readTuiGates(env.projectDir).gates.questionTimeoutMs).toBe(0);
    writeUserConfig({ questionTimeoutMs: 60_000 });
    expect(readTuiGates(env.projectDir).gates.questionTimeoutMs).toBe(60_000);
  });

  test('a thrown config read leaves question timeout off', () => {
    // Mutation: enable question timeout in fail-open defaults.
    const read = readTuiGatesOnly(null as never);
    expect(read.readFailed).toBe(true);
    expect(read.gates.questionTimeoutMs).toBe(0);
  });

  for (const sidebar of [false, true]) {
    const delay = sidebar ? 1000 : 5000;
    test(`entry and unchanged ${delay}ms polling share parsed config and gates`, async () => {
      writeUserConfig({
        sidebar,
        disabled_commands: ['preset'],
        multiplexer: { type: 'none' },
      });
      const configPath = path.join(
        process.env.OPENCODE_CONFIG_DIR as string,
        'oh-my-opencode-slim.json',
      );
      const realRead = fs.readFileSync;
      const realStat = fs.statSync;
      const realExists = fs.existsSync;
      let reads = 0;
      let stats = 0;
      let discoveries = 0;
      const readSpy = spyOn(fs, 'readFileSync').mockImplementation(
        (...args) => {
          if (String(args[0]) === configPath) reads += 1;
          return realRead(...(args as Parameters<typeof fs.readFileSync>));
        },
      );
      const statSpy = spyOn(fs, 'statSync').mockImplementation((...args) => {
        if (String(args[0]) === configPath) stats += 1;
        return realStat(...(args as Parameters<typeof fs.statSync>));
      });
      const existsSpy = spyOn(fs, 'existsSync').mockImplementation((file) => {
        if (String(file) === `${configPath}c`) discoveries += 1;
        return realExists(file);
      });
      const resolveSpy = spyOn(featureGates, 'resolveFeatureGates');
      const originalParse = MultiplexerConfigSchema.parse;
      const originalSafeParse = MultiplexerConfigSchema.safeParse;
      let parses = 0;
      let safeParses = 0;
      MultiplexerConfigSchema.parse = (...args) => {
        parses += 1;
        return originalParse(...args);
      };
      MultiplexerConfigSchema.safeParse = (...args) => {
        safeParses += 1;
        return originalSafeParse(...args);
      };
      const counts = () => ({
        reads,
        resolves: resolveSpy.mock.calls.length,
        parses,
        safeParses,
      });
      const intervals = spyOnIntervals();
      const { api, disposers } = makeSidebarApi(env.projectDir);
      let refreshed = Promise.withResolvers<void>();
      (api.ui as Record<string, unknown>).model = {
        // Called after config revalidation on each actual sidebar refresh.
        current: () => {
          refreshed.resolve();
          return undefined;
        },
      };
      try {
        await runSidebar(api);
        if (sidebar) {
          await refreshed.promise;
          await tick();
        }
        const startup = counts();
        expect(startup.reads).toBeGreaterThan(0);
        expect(startup.resolves).toBe(1);
        expect(startup.parses).toBeGreaterThan(0);
        const poll = intervals.callbacks.get(delay);
        expect(poll).toBeDefined();
        const runPoll = async () => {
          refreshed = Promise.withResolvers<void>();
          poll?.();
          if (sidebar) {
            await refreshed.promise;
            await tick();
          }
        };
        for (let i = 0; i < 2; i++) {
          const beforeStats = stats;
          const beforeDiscoveries = discoveries;
          await runPoll();
          expect(counts()).toEqual(startup);
          expect(stats).toBeGreaterThan(beforeStats);
          expect(discoveries).toBeGreaterThan(beforeDiscoveries);
        }
        writeUserConfig({ sidebar, preset: 'edited' });
        await runPoll();
        const afterEdit = counts();
        expect(afterEdit.reads).toBeGreaterThan(startup.reads);
        expect(afterEdit.resolves).toBe(startup.resolves + 1);
        expect(readConfigState(env.projectDir).presetName).toBe('edited');
        expect(counts()).toEqual(afterEdit);
      } finally {
        for (const dispose of disposers) await dispose();
        intervals.restore();
        MultiplexerConfigSchema.parse = originalParse;
        MultiplexerConfigSchema.safeParse = originalSafeParse;
        resolveSpy.mockRestore();
        existsSpy.mockRestore();
        statSpy.mockRestore();
        readSpy.mockRestore();
      }
    });
  }

  test('fresh gate reads observe edits even when source stats stay unchanged', () => {
    writeUserConfig({ compactSidebar: false });
    const configPath = path.join(
      process.env.OPENCODE_CONFIG_DIR as string,
      'oh-my-opencode-slim.json',
    );
    const realStat = fs.statSync;
    const frozen = realStat(configPath);
    const statSpy = spyOn(fs, 'statSync').mockImplementation((...args) => {
      if (String(args[0]) === configPath) return frozen;
      return realStat(...(args as Parameters<typeof fs.statSync>));
    });
    try {
      const first = readTuiGates(env.projectDir);
      expect(first.gates.compactSidebar).toBe(false);
      writeUserConfig({ compactSidebar: true });
      const unchanged = readTuiGates(env.projectDir);
      expect(unchanged.fingerprint).toBe(first.fingerprint);
      expect(unchanged.gates.compactSidebar).toBe(false);
      const fresh = readTuiGates(env.projectDir, true);
      expect(fresh.gates.compactSidebar).toBe(true);
      expect(fresh.fingerprint).not.toBe(first.fingerprint);
      expect(readTuiGates(env.projectDir).gates).toEqual(fresh.gates);
    } finally {
      statSpy.mockRestore();
    }
  });

  test('referenced environment and preset overrides refresh gate-visible values', () => {
    process.env.OMOS_TEST_TUI_PRESET = 'muted';
    writeUserConfig({
      preset: '{env:OMOS_TEST_TUI_PRESET}',
      sidebar: { agentNameColor: '{env:OMOS_TEST_TUI_PRESET}' },
      presets: { muted: {}, text: {} },
    });
    const first = readTuiGates(env.projectDir);
    expect(first.gates.configInvalid).toBe(false);
    expect(first.gates.presetName).toBe('muted');
    expect(first.gates.agentNameColor).toBe('muted');
    process.env.OMOS_TEST_TUI_PRESET = 'text';
    const changed = readTuiGates(env.projectDir);
    expect(changed.fingerprint).not.toBe(first.fingerprint);
    expect(changed.gates.configInvalid).toBe(false);
    expect(changed.gates.presetName).toBe('text');
    expect(changed.gates.agentNameColor).toBe('text');
    process.env.OH_MY_OPENCODE_SLIM_PRESET = 'muted';
    const overridden = readTuiGates(env.projectDir);
    expect(overridden.fingerprint).not.toBe(changed.fingerprint);
    expect(overridden.gates.presetName).toBe('muted');
    expect(overridden.gates.agentNameColor).toBe('text');
  });

  test('gate reads discover jsonc creation and removal and isolate A→B→A directories', () => {
    writeUserConfig({ compactSidebar: false });
    const first = readTuiGates(env.projectDir);
    expect(first.gates.compactSidebar).toBe(false);
    const jsoncPath = path.join(
      process.env.OPENCODE_CONFIG_DIR as string,
      'oh-my-opencode-slim.jsonc',
    );
    fs.writeFileSync(jsoncPath, '{ "compactSidebar": true }');
    const jsonc = readTuiGates(env.projectDir);
    expect(jsonc.gates.compactSidebar).toBe(true);
    expect(jsonc.fingerprint).not.toBe(first.fingerprint);
    fs.rmSync(jsoncPath);
    const restored = readTuiGates(env.projectDir);
    expect(restored.gates.compactSidebar).toBe(false);
    expect(restored.fingerprint).toBe(first.fingerprint);

    const otherDir = path.join(env.root, 'other-project');
    writeProjectConfig(env.projectDir, {
      compactSidebar: true,
      multiplexer: { type: 'tmux' },
    });
    writeProjectConfig(otherDir, {
      compactSidebar: false,
      multiplexer: { type: 'zellij' },
    });
    const a = readTuiGates(env.projectDir);
    const b = readTuiGates(otherDir);
    const aAgain = readTuiGates(env.projectDir);
    expect(a.gates.compactSidebar).toBe(true);
    expect(a.gates.multiplexerType).toBe('tmux');
    expect(b.gates.compactSidebar).toBe(false);
    expect(b.gates.multiplexerType).toBe('zellij');
    expect(b.fingerprint).not.toBe(a.fingerprint);
    expect(aAgain.fingerprint).toBe(a.fingerprint);
    expect(aAgain.gates).toEqual(a.gates);
    expect(aAgain.paneConfig).toEqual(a.paneConfig);
  });

  test('a loader-only read failure recovers with the same source fingerprint', () => {
    writeUserConfig({
      tui: false,
      disabled_commands: ['preset'],
      multiplexer: { type: 'tmux' },
    });
    const configPath = path.join(
      process.env.OPENCODE_CONFIG_DIR as string,
      'oh-my-opencode-slim.json',
    );
    const realRead = fs.readFileSync;
    let reads = 0;
    const readSpy = spyOn(fs, 'readFileSync').mockImplementation((...args) => {
      // Fail the loader only; the following source/env scan must succeed.
      if (String(args[0]) === configPath && ++reads === 1) {
        throw Object.assign(new Error('EIO'), { code: 'EIO' });
      }
      return realRead(...(args as Parameters<typeof fs.readFileSync>));
    });
    try {
      const failed = readTuiGates(env.projectDir);
      expect(reads).toBe(2);
      expect(failed.readFailed).toBe(false);
      expect(failed.gates.configInvalid).toBe(true);
      expect(failed.gates.tuiEnabled).toBe(true);
      expect(failed.paneConfig?.invalid).toBe(true);
      const recovered = readTuiGates(env.projectDir);
      expect(reads).toBe(4);
      expect(recovered.fingerprint).toBe(failed.fingerprint);
      expect(recovered.readFailed).toBe(false);
      expect(recovered.gates.configInvalid).toBe(false);
      expect(recovered.gates.tuiEnabled).toBe(false);
      expect(recovered.gates.disabledCommands).toEqual(new Set(['preset']));
      expect(recovered.paneConfig?.invalid).toBe(false);
      expect(recovered.paneConfig?.multiplexer.type).toBe('tmux');
      expect(readTuiGates(env.projectDir).gates).toEqual(recovered.gates);
      expect(reads).toBe(4);
    } finally {
      readSpy.mockRestore();
    }
  });

  for (const configured of [false, true]) {
    test(`returned gates and pane config isolate mutations (${configured ? 'configured' : 'defaults'})`, () => {
      writeUserConfig(
        configured
          ? {
              compactSidebar: false,
              disabled_commands: ['preset'],
              multiplexer: {
                type: 'tmux',
                main_pane_size: 70,
                agents: ['oracle'],
              },
            }
          : {},
      );
      const first = readTuiGates(env.projectDir);
      const independent = readTuiGates(env.projectDir);
      expect(independent.fingerprint).toBe(first.fingerprint);
      expect(independent.gates).not.toBe(first.gates);
      expect(independent.gates.disabledCommands).not.toBe(
        first.gates.disabledCommands,
      );
      expect(independent.paneConfig).not.toBe(first.paneConfig);
      const pane = first.paneConfig?.multiplexer;
      const otherPane = independent.paneConfig?.multiplexer;
      if (!pane || !otherPane) throw new Error('Expected pane config');
      expect(otherPane).not.toBe(pane);
      expect(otherPane.agents).not.toBe(pane.agents);
      first.gates.compactSidebar = !first.gates.compactSidebar;
      const commands = first.gates.disabledCommands as Set<string>;
      commands.clear();
      commands.add('interview');
      pane.type = 'zellij';
      pane.main_pane_size = 20;
      pane.agents.splice(0, pane.agents.length, 'fixer');
      expect(independent.gates.compactSidebar).toBe(!configured);
      expect(independent.gates.disabledCommands).toEqual(
        new Set(configured ? ['preset'] : []),
      );
      expect(otherPane.type).toBe(configured ? 'tmux' : 'none');
      expect(otherPane.main_pane_size).toBe(configured ? 70 : 60);
      expect(otherPane.agents).toEqual(configured ? ['oracle'] : ['*']);
      const later = readTuiGates(env.projectDir);
      expect(later.fingerprint).toBe(independent.fingerprint);
      expect(later.gates).toEqual(independent.gates);
      expect(later.paneConfig).toEqual(independent.paneConfig);
      expect(readTuiGatesOnly(env.projectDir).gates).toEqual(independent.gates);
    });
  }

  test('tui false implies sidebar off and autoUpdate is the update switch', () => {
    writeUserConfig({ tui: false, sidebar: true, autoUpdate: false });
    const off = readTuiGates(env.projectDir).gates;
    expect(off.tuiEnabled).toBe(false);
    expect(off.sidebarEnabled).toBe(false);
    expect(off.companionEnabled).toBe(false);
    expect(off.updateCheckerEnabled).toBe(false);

    // The retired disabled_hooks alias no longer suppresses the notice.
    writeUserConfig({
      tui: true,
      sidebar: true,
      companion: { enabled: true },
      disabled_hooks: ['auto-update-checker'],
    });
    const alias = readTuiGates(env.projectDir).gates;
    expect(alias.tuiEnabled).toBe(true);
    expect(alias.sidebarEnabled).toBe(true);
    expect(alias.companionEnabled).toBe(true);
    expect(alias.updateCheckerEnabled).toBe(true);

    writeUserConfig({ autoUpdate: true });
    expect(readTuiGates(env.projectDir).gates.updateCheckerEnabled).toBe(true);
  });

  test('shared gates preserve invalid-config warnings and repair on edit', () => {
    writeUserConfig({ tui: false });
    expect(readTuiGates(env.projectDir).gates.tuiEnabled).toBe(false);
    const configPath = path.join(
      process.env.OPENCODE_CONFIG_DIR as string,
      'oh-my-opencode-slim.json',
    );
    fs.writeFileSync(configPath, '{ invalid');
    expect(readTuiGates(env.projectDir).gates.configInvalid).toBe(true);
    writeUserConfig({ tui: true, compactSidebar: false });
    const repaired = readTuiGates(env.projectDir);
    expect(repaired.gates.configInvalid).toBe(false);
    expect(repaired.gates.compactSidebar).toBe(false);
    expect(repaired.gates.tuiEnabled).toBe(true);
  });

  test('sidebarShowHiddenAgents defaults off and follows the config', () => {
    writeUserConfig({});
    expect(readTuiGates(env.projectDir).gates.showHiddenAgents).toBe(false);

    writeUserConfig({ sidebarShowHiddenAgents: true });
    expect(readTuiGates(env.projectDir).gates.showHiddenAgents).toBe(true);

    writeUserConfig({ sidebarShowHiddenAgents: false });
    expect(readTuiGates(env.projectDir).gates.showHiddenAgents).toBe(false);
  });

  test('sidebar object config exposes agentNameColor, modelColor, and enabled gate', () => {
    writeUserConfig({});
    expect(readTuiGates(env.projectDir).gates.agentNameColor).toBeUndefined();
    expect(readTuiGates(env.projectDir).gates.modelColor).toBeUndefined();

    writeUserConfig({
      sidebar: { agentNameColor: '#f5a742', modelColor: 'muted' },
    });
    const styled = readTuiGates(env.projectDir).gates;
    expect(styled.sidebarEnabled).toBe(true);
    expect(styled.agentNameColor).toBe('#f5a742');
    expect(styled.modelColor).toBe('muted');

    writeUserConfig({
      sidebar: { enabled: false, agentNameColor: '#f5a742' },
    });
    const disabled = readTuiGates(env.projectDir).gates;
    expect(disabled.sidebarEnabled).toBe(false);
    expect(disabled.agentNameColor).toBe('#f5a742');
  });

  test('render-path gate read includes pane-wiring admission from the same snapshot', () => {
    writeUserConfig({ multiplexer: { type: 'tmux' } });
    const full = readTuiGates(env.projectDir);
    expect(full.paneConfig?.multiplexer.type).toBe('tmux');
    expect(full.paneConfig?.invalid).toBe(false);

    // A thrown read keeps fail-open gates and never invents pane admission.
    const configPath = path.join(
      process.env.OPENCODE_CONFIG_DIR as string,
      'oh-my-opencode-slim.json',
    );
    fs.writeFileSync(configPath, '{ invalid');
    const broken = readTuiGates(env.projectDir);
    expect(broken.gates.configInvalid).toBe(true);
    // Broken config forces pane admission off rather than guessing a type.
    expect(broken.paneConfig?.invalid).toBe(true);
  });

  for (const [name, multiplexer] of [
    ['unknown type', { type: 'bogus' }],
    ['invalid size', { type: 'tmux', main_pane_size: 'wide' }],
    ['invalid agents', { type: 'tmux', agents: [7] }],
    ['non-object block', 'bogus'],
  ] as const) {
    for (const source of ['user', 'project'] as const) {
      test(`${source} ${name} keeps sanitized pane admission off`, () => {
        writeUserConfig({ multiplexer: { type: 'tmux' } });
        const config = { compactSidebar: false, multiplexer };
        if (source === 'user') writeUserConfig(config);
        else writeProjectConfig(env.projectDir, config);

        const snapshot = readPluginConfigSnapshot(env.projectDir);
        // These values are normalized, not rejected as a whole config.
        expect(snapshot.warnings).toEqual([]);
        expect(snapshot.config.compactSidebar).toBe(false);
        const read = readTuiGates(env.projectDir);
        expect(read.gates.multiplexerType).toBe('none');
        expect(read.gates.configInvalid).toBe(false);
        expect(read.paneConfig?.invalid).toBe(false);
        expect(read.paneConfig?.multiplexer).toEqual(
          snapshot.config.multiplexer,
        );
        expect(
          decideAdmission(read.gates.multiplexerType, 'tmux'),
        ).toMatchObject({
          enabled: false,
          reason: 'admission-none',
        });
        expect(readTuiGates(env.projectDir)).toEqual(read);
      });
    }
  }

  test('schema rejection blocks a retained valid pane config until repair', () => {
    writeUserConfig({ multiplexer: { type: 'tmux' } });
    writeProjectConfig(env.projectDir, {
      compactSidebar: 'invalid',
      multiplexer: { type: 'tmux' },
    });
    expect(readPluginConfigSnapshot(env.projectDir).warnings).toEqual([
      expect.objectContaining({ kind: 'invalid-schema' }),
    ]);
    const broken = readTuiGates(env.projectDir);
    expect(broken.gates.configInvalid).toBe(true);
    expect(broken.paneConfig?.multiplexer.type).toBe('tmux');
    expect(broken.paneConfig?.invalid).toBe(true);
    expect(
      decideAdmission(
        broken.gates.multiplexerType,
        'tmux',
        broken.paneConfig?.invalid,
      ),
    ).toMatchObject({ enabled: false, configInvalid: true });
    expect(readTuiGates(env.projectDir)).toEqual(broken);

    writeProjectConfig(env.projectDir, { compactSidebar: false });
    const repaired = readTuiGates(env.projectDir);
    expect(repaired.gates.configInvalid).toBe(false);
    expect(repaired.paneConfig?.invalid).toBe(false);
    expect(repaired.paneConfig?.multiplexer.type).toBe('tmux');
  });

  test('independently reachable internal setup honors tui false', async () => {
    writeUserConfig({ tui: false });

    const cleanup = await tuiPlugin.setup({
      location: { directory: env.projectDir },
    } as unknown as Parameters<typeof tuiPlugin.setup>[0]);

    expect(cleanup).toBeUndefined();
  });

  test('surfaces a rejected positive limit and clears it after repair', () => {
    writeUserConfig({ backgroundJobs: { mode: 'off' } });
    const good = readTuiGates(env.projectDir);
    writeUserConfig({
      backgroundJobs: { concurrency: { providerConcurrency: { openai: 2 } } },
    });
    const refused = readTuiGates(env.projectDir, true);
    expect(refused.readFailed).toBe(false);
    expect(refused.gates.configInvalid).toBe(true);
    expect(refused.fingerprint).not.toBe(good.fingerprint);
    expect(readTuiGates(env.projectDir, true).fingerprint).toBe(
      refused.fingerprint,
    );
    writeUserConfig({ backgroundJobs: { mode: 'off' } });
    const repaired = readTuiGates(env.projectDir, true);
    expect(repaired.gates.configInvalid).toBe(false);
    expect(repaired.fingerprint).not.toBe(refused.fingerprint);
  });

  test('v2 off disables session preset routing without disabling preset editing', () => {
    writeUserConfig({
      preset: 'kept',
      backgroundJobs: { mode: 'off' },
      presets: { kept: { orchestrator: { model: 'openai/gpt-5-mini' } } },
    });

    const off = readTuiGates(env.projectDir).gates;
    expect(off.presetRouting).toBe(false);
    expect(off.tuiEnabled).toBe(true);
    expect(off.presetName).toBe('kept');

    writeUserConfig({ backgroundJobs: { mode: 'native' } });
    expect(readTuiGates(env.projectDir).gates.presetRouting).toBe(true);
  });

  describe('sidebar polling intervals', () => {
    test('sidebar-on rendering keeps the fast 1s poll', async () => {
      writeUserConfig({});
      const intervals = spyOnIntervals();
      const { api, disposers } = makeSidebarApi(env.projectDir);
      try {
        await runSidebar(api);
        expect(intervals.delays).toContain(1000);
        expect(intervals.delays).toContain(100);
        expect(intervals.delays).not.toContain(5000);
      } finally {
        for (const dispose of disposers) await dispose();
        intervals.restore();
      }
    });

    test('sidebar-off config polling uses the slow 5s interval', async () => {
      writeUserConfig({});
      writeProjectConfig(env.projectDir, { sidebar: false });
      const intervals = spyOnIntervals();
      const { api, disposers } = makeSidebarApi(env.projectDir);
      try {
        await runSidebar(api);
        expect(intervals.delays).toContain(5000);
        expect(intervals.delays).not.toContain(1000);
        expect(intervals.delays).not.toContain(100);
      } finally {
        for (const dispose of disposers) await dispose();
        intervals.restore();
      }
    });

    test('the refresh test hook overrides either poll interval', async () => {
      process.env.OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS = '42';
      writeUserConfig({});
      const fastIntervals = spyOnIntervals();
      const fast = makeSidebarApi(env.projectDir);
      try {
        await runSidebar(fast.api);
        expect(fastIntervals.delays).toContain(42);
        expect(fastIntervals.delays).not.toContain(1000);
      } finally {
        for (const dispose of fast.disposers) await dispose();
        fastIntervals.restore();
      }

      writeProjectConfig(env.projectDir, { sidebar: false });
      const slowIntervals = spyOnIntervals();
      const slow = makeSidebarApi(env.projectDir);
      try {
        await runSidebar(slow.api);
        expect(slowIntervals.delays).toContain(42);
        expect(slowIntervals.delays).not.toContain(5000);
      } finally {
        for (const dispose of slow.disposers) await dispose();
        slowIntervals.restore();
      }
    });
  });
});

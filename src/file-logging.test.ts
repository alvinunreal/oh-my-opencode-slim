import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Fresh processes exercise the actual composition roots and fd2, not a sink mock. */
test('disabled file logging preserves errors across server and TUI entry paths', async () => {
  await mkdir('/tmp/opencode', { recursive: true });
  const root = await mkdtemp('/tmp/opencode/omos-file-log-entry-');
  const configDir = path.join(root, 'config');
  const logDir = path.join(root, 'logs');
  const taskDir = path.join(logDir, 'bg-tasks');
  await mkdir(configDir, { recursive: true });
  await mkdir(taskDir, { recursive: true });
  const oldLog = path.join(logDir, 'oh-my-opencode-slim.old.log');
  const oldTask = path.join(taskDir, 'old.json');
  await writeFile(oldLog, 'old log');
  await writeFile(oldTask, '{}');
  await writeFile(
    path.join(configDir, 'oh-my-opencode-slim.json'),
    JSON.stringify({
      backgroundJobs: { mode: 'off' },
      tui: false,
      marketplace: { enabled: false },
      interview: { enabled: false },
      companion: { enabled: false },
      autoUpdate: false,
      liveConfigRefresh: false,
      disabled_commands: ['deepwork', 'reflect'],
      disabled_hooks: [
        'foreground-fallback',
        'phase-reminder',
        'deepwork-goal',
        'chat-headers',
        'cache-monitor',
        'tool-loop-guard',
        'search-path-guard',
        'absolute-path-rescue',
        'apply-patch',
      ],
      disabled_tools: ['webfetch', 'ast_grep_search', 'ast_grep_replace'],
    }),
  );
  const script = `
    import assert from 'node:assert/strict';
    import * as fs from 'node:fs';
    import { createV2Setup } from './src/v2/setup.ts';
    import { OhMyOpenCodeLite } from './src/index.ts';
    import tui from './src/v2/tui.ts';
    import { initClientLogging, createTuiPaneWiring } from './src/multiplexer/client/tui-wiring.ts';
    import { registerQuestionTimeout } from './src/v2/question-timeout-tui.ts';
    import { flushLoggerForTesting, log } from './src/utils/logger.ts';
    const root = process.env.ENTRY_TEST_ROOT;
    const registration = { dispose() {} };
    const makeContext = (directory) => ({
      app: { name: 'opencode', version: '2.6.0' }, options: {},
      location: { directory },
      agent: { async transform(callback) { callback({ list: () => [], get: () => undefined, update(id, mutate) { mutate({}); }, remove() {}, default() {} }); return registration; }, async list() { return []; } },
      tool: { async transform() { return registration; }, async hook() { return registration; } },
      command: { async transform() { return registration; }, async list() { return []; } },
      mcp: { async transform(callback) { callback({ list: () => [], get: () => undefined, set() {}, remove() {} }); return registration; } },
      session: { async hook() { return registration; } },
      event: { async *subscribe() {} },
    });
    const stopA = await createV2Setup()(makeContext(root + '/a'));
    const stopB = await createV2Setup()(makeContext(root + '/b'));
    await stopB(); await stopA();
    assert.equal(await tui.setup({ location: { directory: root } }), undefined);
    initClientLogging();
    const wiring = await createTuiPaneWiring({ directory: root, env: { OH_MY_OPENCODE_SLIM_PANE_VIEWER: '1' } });
    await wiring.dispose();
    registerQuestionTimeout({}, { timeoutMs: 60000 });
    let serializations = 0;
    log('debug must not serialize', { toJSON() { serializations++; return {}; } });
    assert.equal(serializations, 0);
    try {
      await OhMyOpenCodeLite({ directory: root, worktree: root, client: {}, pluginConfigSnapshot: { config: { agents: { explorer: { displayName: 'duplicate' }, oracle: { displayName: 'duplicate' } } }, warnings: [], fingerprint: 'failure' } });
      throw new Error('expected factory failure');
    } catch (caught) {
      assert.match(String(caught), /Duplicate displayName/);
    }
    await flushLoggerForTesting();
    assert.deepEqual(fs.readdirSync(process.env.OPENCODE_LOG_DIR).sort(), ['bg-tasks', 'oh-my-opencode-slim.old.log']);
    process.stdout.write('entry paths passed\\n');
  `;
  try {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (key.startsWith('OPENCODE_') || key.startsWith('OH_MY_OPENCODE_SLIM_'))
        delete env[key];
    }
    Object.assign(env, {
      ENTRY_TEST_ROOT: root,
      HOME: root,
      OPENCODE_CONFIG_DIR: configDir,
      OPENCODE_LOG_DIR: logDir,
      OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
      XDG_CONFIG_HOME: configDir,
      XDG_DATA_HOME: path.join(root, 'data'),
      XDG_CACHE_HOME: path.join(root, 'cache'),
      OH_MY_OPENCODE_SLIM_DISABLE_FILE_LOGGING: '1',
    });
    const child = Bun.spawn([process.execPath, '-e', script], {
      cwd: path.resolve(import.meta.dir, '..'),
      env,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(exit, stderr).toBe(0);
    expect(stdout).toBe('entry paths passed\n');
    expect(stderr).toContain('INIT FAILED:');
    expect(stderr).toContain('Duplicate displayName');
    expect(stderr).not.toContain('file logging unavailable');
    expect(stderr).not.toContain('debug must not serialize');
    expect(await readFile(oldLog, 'utf8')).toBe('old log');
    expect(await readFile(oldTask, 'utf8')).toBe('{}');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

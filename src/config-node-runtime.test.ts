import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

test('registry finalization exposes agents and MCPs without a Bun global', async () => {
  // Keep the bundle under the repository so Node can resolve its dependencies.
  const root = await mkdtemp(join(process.cwd(), '.omos-node-config-'));
  try {
    const build = await Bun.build({
      entrypoints: [join(import.meta.dir, 'index.ts')],
      outdir: root,
      naming: 'plugin.mjs',
      target: 'node',
      packages: 'external',
    });
    expect(build.success).toBe(true);
    await writeFile(
      join(root, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        companion: { enabled: false },
        marketplace: { enabled: false },
        autoUpdate: false,
        tui: false,
      }),
    );
    const script = `
      import { OhMyOpenCodeLite } from './plugin.mjs';
      import assert from 'node:assert/strict';
      assert.equal(typeof Bun, 'undefined');
      const noop = async () => ({});
      const client = new Proxy({ app: { log: noop }, session: new Proxy({}, { get: () => noop }) }, {
        get: (target, key) => key in target ? target[key] : new Proxy({}, { get: () => noop }),
      });
      const hooks = await OhMyOpenCodeLite({ client, directory: process.cwd(), worktree: process.cwd(), serverUrl: new URL('http://127.0.0.1:4096') });
      try {
        const hostConfig = { agent: { general: { model: 'p/m' } }, mcp: {} };
        const preMutation = structuredClone(hostConfig);
        const registry = hooks.registryBridge.finalize(preMutation, {});
        const commands = {};
        hooks.registryBridge.prepareCommands(commands);
        assert.deepEqual(hostConfig.agent.general, { model: 'p/m' });
        assert.equal(preMutation.agent.orchestrator, undefined);
        assert.ok(registry.finalAgentConfig.orchestrator);
        assert.ok(registry.managedMcpConfig.context7);
        assert.ok(commands.command.deepwork);
        assert.ok(commands.command.reflect);
      } finally { await hooks.dispose?.(); }
    `;
    await writeFile(join(root, 'probe.mjs'), script);
    const result = spawnSync('node', [join(root, 'probe.mjs')], {
      cwd: root,
      env: {
        ...process.env,
        OH_MY_OPENCODE_SLIM_DISABLE: '',
        OPENCODE_CONFIG_DIR: root,
        OPENCODE_LOG_DIR: join(root, 'logs'),
        XDG_DATA_HOME: join(root, 'data'),
        XDG_CACHE_HOME: join(root, 'cache'),
        XDG_CONFIG_HOME: join(root, 'xdg'),
      },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(result.status, `${result.error ?? ''}\n${result.stderr}`).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

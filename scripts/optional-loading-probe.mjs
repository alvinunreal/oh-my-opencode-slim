/**
 * Cold-loading probe for scripts/verify-optional-loading.ts.
 *
 * Runs in a throwaway child process owned by the runner. Imports the built
 * server artifact, calls the shared plugin factory with a fake client,
 * records code/CPU/memory/import/init/disposal numbers plus the registered
 * tool and agent rosters, then disposes the instance. Never executes a feature:
 * webfetch is only registered, ACP uses a command string that is never run,
 * and the companion points at a binary that does not exist.
 *
 * Plain JavaScript on purpose: this file is executed by Node, not Bun.
 *
 * Usage: node optional-loading-probe.mjs <entry-path> <case-name>
 * Prints one JSON report line on stdout after disposal.
 */
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import v8 from 'node:v8';

const [entry, caseName] = process.argv.slice(2);
if (!entry || !caseName) {
  throw new Error(
    'usage: node optional-loading-probe.mjs <entry-path> <case-name>',
  );
}

const directory = process.env.OMOS_PROBE_DIRECTORY;
if (!directory) {
  throw new Error('OMOS_PROBE_DIRECTORY is required');
}

// No network is authorized while probing: override the global fetch so any
// attempt fails immediately and is counted. Set before the artifact import so
// module-scope captures of the global see the guard.
let fetchCalls = 0;
globalThis.fetch = () => {
  fetchCalls += 1;
  throw new Error('optional-loading probe: network fetch is not authorized');
};

const startCpu = process.cpuUsage();
const startMemory = process.memoryUsage();
const started = performance.now();
const mod = await import(entry);
const imported = performance.now();
const agents = new Set();
const tools = new Set();
const registration = { dispose() {} };
const agentDraft = {
  list: () => [],
  get: () => undefined,
  add: ({ id }) => agents.add(id),
  update: (id) => agents.add(id),
  remove() {},
  default() {},
};
const cleanup = await mod.default.setup({
  app: { name: 'opencode', version: '2.6.0' },
  options: {},
  location: {
    directory,
    project: { id: 'probe', directory, canonical: directory },
  },
  model: { list: async () => ({ data: [] }) },
  permission: {
    list: async () => [],
    get: async () => undefined,
    reply: async () => {},
    assert: async () => {},
  },
  rpc: { register: async () => registration },
  storage: {
    get: async () => undefined,
    set: async () => {},
    remove: async () => {},
    scan: async () => ({ entries: [] }),
  },
  command: {
    transform: async () => registration,
    list: async () => [],
  },
  skill: {
    list: async () => [],
    reload: async () => {},
    transform: async (fn) => {
      fn({ add() {}, list: () => [], get() {}, update() {}, remove() {} });
      return registration;
    },
  },
  agent: {
    async reload() {},
    async transform(fn) {
      fn(agentDraft);
      return registration;
    },
    async list() {
      return [];
    },
  },
  tool: {
    async transform(fn) {
      fn({
        add: ({ name, id }) => tools.add(name ?? id),
        get: () => undefined,
        update() {},
      });
      return registration;
    },
    async hook() {
      return registration;
    },
  },
  mcp: {
    async reload() {},
    async transform(fn) {
      fn({ list: () => [], get: () => undefined, set() {}, remove() {} });
      return registration;
    },
  },
  session: {
    get: async () => undefined,
    wait: async () => {},
    context: async () => [],
    list: async () => ({ data: [], cursor: {} }),
    interrupt: async () => {},
    update: async () => {},
    switchModel: async () => {},
    switchAgent: async () => {},
    prompt: async () => ({}),
    synthetic: async (input) => ({
      id: 'msg_probe',
      sessionID: input.sessionID,
      type: 'synthetic',
      delivery: input.delivery ?? 'steer',
      payload: input,
    }),
    async hook() {
      return registration;
    },
  },
  event: {
    async *subscribe() {},
  },
});
const initialized = performance.now();

// Shared CJS module cache, viewed from this ESM process. jsdom loads through
// a dynamic require inside the plugin, so its record shows up here.
const require = createRequire(new URL('file:///om_opencode_probe/'));

const hasLoadedJSDOM = () =>
  Object.keys(require.cache).some((key) =>
    key.endsWith('/jsdom/lib/api.js')
      ? require.cache[key]?.loaded === true
      : false,
  );

// Registration must leave JSDOM cold, even with enhanced webfetch enabled.
const settleTurns = 0;
await new Promise((resolve) => setImmediate(resolve));
if (typeof globalThis.gc === 'function') globalThis.gc();
const settledAt = performance.now();
const settledCpu = process.cpuUsage(startCpu);
const settledMemory = process.memoryUsage();
const code = v8.getHeapCodeStatistics();
const jsdomLoaded = hasLoadedJSDOM();

const startedDisposal = performance.now();
await cleanup();
const disposed = performance.now();

console.log(
  JSON.stringify({
    case: caseName,
    importMs: +(imported - started).toFixed(2),
    initMs: +(initialized - imported).toFixed(2),
    settleMs: +(settledAt - initialized).toFixed(2),
    settleTurns,
    disposeMs: +(disposed - startedDisposal).toFixed(2),
    totalMs: +(disposed - started).toFixed(2),
    cpuUserMs: +(settledCpu.user / 1000).toFixed(2),
    cpuSystemMs: +(settledCpu.system / 1000).toFixed(2),
    rssDeltaMB: +((settledMemory.rss - startMemory.rss) / 1048576).toFixed(2),
    heapUsedDeltaMB: +(
      (settledMemory.heapUsed - startMemory.heapUsed) /
      1048576
    ).toFixed(2),
    externalDeltaMB: +(
      (settledMemory.external - startMemory.external) /
      1048576
    ).toFixed(2),
    codeAndMetadataMB: +(code.code_and_metadata_size / 1048576).toFixed(2),
    bytecodeAndMetadataMB: +(code.bytecode_and_metadata_size / 1048576).toFixed(
      2,
    ),
    externalScriptSourceMB: +(
      code.external_script_source_size / 1048576
    ).toFixed(2),
    jsdomLoaded,
    jsdomWaitEnabled: false,
    fetchCalls,
    tools: [...tools].sort(),
    agents: [...agents].sort(),
  }),
);

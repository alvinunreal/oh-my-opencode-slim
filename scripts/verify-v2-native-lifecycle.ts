#!/usr/bin/env bun
import { Database } from 'bun:sqlite';
/**
 * Packed-artifact, headless OpenCode lifecycle verification.
 *
 * Build first, then run:
 *   bun scripts/verify-v2-native-lifecycle.ts
 *   bun scripts/verify-v2-native-lifecycle.ts --restart=running
 * --self-check validates the harness without packing or launching a host.
 * Evidence stays under /tmp/opencode/v2-native-lifecycle/. No source imports,
 * user config, external model, service discovery, or plugin job state is used.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

type RecordValue = Record<string, unknown>;
type Session = {
  id: string;
  parentID?: string;
  agent?: string;
  outcome?: string;
  model?: { providerID: string; id: string };
  time?: { busy?: number; idle?: number };
};
type Message = {
  id: string;
  type: string;
  text?: string;
  status?: string;
  summary?: string;
  finish?: string;
  error?: unknown;
  time?: { created: number; completed?: number };
  metadata?: RecordValue;
  content?: Array<{
    type: string;
    name?: string;
    text?: string;
    state?: {
      status: string;
      content?: unknown;
      error?: unknown;
      input?: RecordValue;
      metadata?: RecordValue;
    };
  }>;
};
type ModelRequest = {
  model: string;
  temperature?: number;
  messages: Array<{ role: string; content?: unknown }>;
  tools?: Array<{
    function?: { name?: string; description?: string; parameters?: unknown };
  }>;
};
type Action =
  | { text: string; hold?: string; finish?: string }
  | { tool: string; input: RecordValue; hold?: string };
type Plan = { id: string; actions: Action[]; index: number };
type Evidence = {
  name: string;
  status: 'pass' | 'fail' | 'skip';
  details?: unknown;
};
type PluginInfo = {
  id?: string;
  state: { status: string; error?: string };
};
type Mode = 'default' | 'native' | 'off';
type PackEntry = { filename?: string };

const ROOT = '/tmp/opencode/v2-native-lifecycle';
// The suite asserts host details that change between releases. Pin the
// expected version explicitly so a different binary cannot pass silently.
const HOST_VERSION = process.env.V2_LIFECYCLE_HOST_VERSION ?? '2.6.0';
const HOST = process.env.V2_LIFECYCLE_HOST ?? 'opencode';
const LIFECYCLE_TITLE = 'Local lifecycle verification';
const COMPACTED_SEAT_FIXTURE = 'COUNCIL_COMPACTION_FIXTURE';
const PLUGIN_KV_NAMESPACE = `plugin:${[...'oh-my-opencode-slim']
  .map((character) => character.charCodeAt(0).toString(16).padStart(4, '0'))
  .join('')}:`;
const REPO = path.resolve(import.meta.dir, '..');
const args = process.argv.slice(2);
const options = {
  selfCheck: args.includes('--self-check'),
  restart:
    args.find((arg) => arg.startsWith('--restart='))?.split('=')[1] ?? 'none',
  modes: (
    args.find((arg) => arg.startsWith('--modes='))?.split('=')[1] ??
    'default,native,off'
  ).split(',') as Mode[],
};
assert(
  options.modes.every((mode) => ['default', 'native', 'off'].includes(mode)),
  'Unknown --modes value',
);
assert(
  ['none', 'running'].includes(options.restart),
  'Use --restart=none or --restart=running',
);
assert(
  args.every(
    (arg) =>
      arg === '--self-check' ||
      arg.startsWith('--modes=') ||
      arg.startsWith('--restart='),
  ),
  'Unknown argument',
);

function object(value: unknown): RecordValue {
  assert(
    value !== null && typeof value === 'object' && !Array.isArray(value),
    'Expected an object',
  );
  return value as RecordValue;
}
function data<T>(value: unknown): T {
  const result = object(value);
  return (result.data ?? value) as T;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function bounded<T>(
  label: string,
  promise: Promise<T>,
  milliseconds = 30_000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out (${milliseconds} ms)`)),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function logTexts(root: string) {
  const texts: string[] = [];
  const walk = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(
      () => [],
    )) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.log'))
        texts.push(
          await Bun.file(full)
            .text()
            .catch(() => ''),
        );
    }
  };
  await walk(root);
  return texts.join('\n');
}
async function poll<T>(
  label: string,
  probe: () => Promise<T | undefined>,
  milliseconds = 30_000,
): Promise<T> {
  const deadline = Date.now() + milliseconds;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    assert(Date.now() < deadline, `${label} timed out`);
    // Real OS-process/SQLite/HTTP readiness: back off between predicate reads.
    // This interval never represents guessed execution or completion settling.
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
  }
}
function chunk(delta: unknown, finish: string) {
  return `data: ${JSON.stringify({
    id: 'local-lifecycle',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'local',
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\ndata: [DONE]\n\n`;
}
function response(action: Action, id: string) {
  return new Response(
    'text' in action
      ? chunk(
          { role: 'assistant', content: action.text },
          action.finish ?? 'stop',
        )
      : chunk(
          {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id,
                type: 'function',
                function: {
                  name: action.tool,
                  arguments: JSON.stringify(action.input),
                },
              },
            ],
          },
          'tool_calls',
        ),
    {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
      },
    },
  );
}
function renderedText(messages: Message[]) {
  return messages
    .flatMap(
      (message) =>
        message.text ??
        message.content?.map((part) => part.text ?? '').join('\n') ??
        '',
    )
    .join('\n');
}
function toolParts(messages: Message[], tool: string) {
  return messages
    .flatMap((message) => message.content ?? [])
    .filter((part) => part.type === 'tool' && part.name === tool);
}
function toolText(messages: Message[], tool: string) {
  return toolParts(messages, tool)
    .map((part) => JSON.stringify(part.state))
    .join('\n');
}

function createModel() {
  const plans = new Map<string, Plan>();
  const holds = new Map<string, ReturnType<typeof deferred<void>>>();
  const reached = new Set<string>();
  const requests: Array<{ plan?: string; index?: number; body: ModelRequest }> =
    [];
  const failures: string[] = [];
  let sequence = 0;
  function plan(role: 'parent' | 'child', actions: Action[]) {
    const id = `${role === 'parent' ? 'P' : 'C'}${++sequence}`;
    plans.set(id, { id, actions, index: 0 });
    return `[HARNESS:${id}]`;
  }
  function release(name: string) {
    reached.add(`released:${name}`);
    holds.get(name)?.resolve();
  }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    // Held responses are released by real event barriers; Bun's default 10 s
    // idle timeout must not manufacture a provider failure during a barrier.
    idleTimeout: 0,
    async fetch(request) {
      if (!new URL(request.url).pathname.endsWith('/chat/completions'))
        return new Response('Not found', { status: 404 });
      const body = (await request.json()) as ModelRequest;
      const transcript = body.messages
        .filter((message) => message.role === 'user')
        .map((message) => JSON.stringify(message.content))
        .join('\n');
      // Refusal fixture: only its marked prompts take these fixed responses;
      // ordinary lifecycle cases keep their scripted plans.
      if (
        body.model === 'child' &&
        transcript.includes('REFUSAL_CHILD_PROMPT')
      ) {
        requests.push({ body });
        return response({ text: '', finish: 'content_filter' }, 'refusal');
      }
      if (
        body.model === 'backup' &&
        transcript.includes('REFUSAL_CHILD_PROMPT')
      ) {
        // Second model in the chain also refuses: each new refusal must be
        // allowed to advance rather than escape to the parent. In 2.5.0 a
        // content-filter retry re-sends the original request; identify this
        // fixture by its original prompt rather than a continuation reminder.
        requests.push({ body });
        return response({ text: '', finish: 'content_filter' }, 'refusal');
      }
      if (
        body.model === 'backup2' &&
        transcript.includes('REFUSAL_CHILD_PROMPT')
      ) {
        requests.push({ body });
        return response({ text: 'CHILD_FALLBACK_DONE' }, 'backup');
      }
      // A compaction request contains earlier plan markers. Preserve the
      // topic, not the launch receipt, without advancing an old plan.
      // Fixture-only: the compacted seat keeps its plan marker inside the
      // summary so the post-compaction step stays scriptable without the
      // summary being treated as the original prompt.
      if (
        transcript.includes(COMPACTED_SEAT_FIXTURE) &&
        transcript.includes('summarize the conversation above')
      ) {
        requests.push({ body });
        const marker = [...transcript.matchAll(/\[HARNESS:(C[0-9]+)\]/g)].at(
          -1,
        )?.[1];
        const text = [
          '## Objective\n- Follow up on the compacted seat after its original prompt was removed.',
          marker
            ? `## Important Context\n- Resume plan [HARNESS:${marker}]`
            : '## Important Context\n- (none)',
        ].join('\n\n');
        return response({ text }, 'summary');
      }
      if (transcript.includes('summarize the conversation above')) {
        requests.push({ body });
        const text = [
          `## Objective\n- Follow up on ${LIFECYCLE_TITLE}.`,
          '## Requirements\n- (none)',
          '## Decisions\n- (none)',
          '## Work State\n### Completed\n- Initial investigation.',
          '### Active\n- (none)',
          '### Blocked\n- (none)',
          '## Next Move\n1. Continue with the same explorer.',
          '## Relevant Files\n- (none)',
          '## Important Context\n- (none)',
        ].join('\n\n');
        return response({ text }, 'summary');
      }
      const prefix = body.model === 'child' ? 'C' : 'P';
      const matches = [
        ...transcript.matchAll(
          new RegExp(`\\[HARNESS:(${prefix}[0-9]+)\\]`, 'g'),
        ),
      ];
      const selected = plans.get(matches.at(-1)?.[1] ?? '');
      // Title/summary requests have no scripted marker and are harmless local calls.
      if (!selected) {
        requests.push({ body });
        return response({ text: 'LOCAL_LIFECYCLE_TITLE' }, 'stop');
      }
      const index = selected.index++;
      requests.push({ plan: selected.id, index, body });
      if (requests.length > 300 || index > selected.actions.length + 12) {
        failures.push(`Unexpected request loop in ${selected.id}`);
        return new Response('Local harness request budget exceeded', {
          status: 400,
        });
      }
      const action = selected.actions[index] ?? {
        text: `SCRIPT_DONE_${selected.id}`,
      };
      if (
        'tool' in action &&
        !body.tools?.some((tool) => tool.function?.name === action.tool)
      ) {
        failures.push(
          `${selected.id}: ${action.tool} absent from model-visible tools`,
        );
        return new Response(`Scripted tool ${action.tool} is unavailable`, {
          status: 400,
        });
      }
      if (action.hold) {
        const gate = deferred<void>();
        holds.set(action.hold, gate);
        reached.add(action.hold);
        if (!reached.has(`released:${action.hold}`)) {
          const aborted = new Promise<void>((resolve) => {
            if (request.signal.aborted) resolve();
            else
              request.signal.addEventListener('abort', () => resolve(), {
                once: true,
              });
          });
          await Promise.race([gate.promise, aborted]);
        }
      }
      return response(action, `call_${selected.id}_${index}`);
    },
  });
  return {
    server,
    plan,
    release,
    reached,
    requests,
    failures,
    async wait(name: string) {
      await poll(`mock barrier ${name}`, async () =>
        reached.has(name) ? true : undefined,
      );
    },
    async waitConsumed(planID: string, index: number) {
      await poll(`mock plan ${planID} step ${index}`, async () =>
        requests.some(
          (request) => request.plan === planID && request.index === index,
        )
          ? true
          : undefined,
      );
    },
    stop() {
      for (const gate of holds.values()) gate.resolve();
      server.stop(true);
    },
  };
}
type Model = ReturnType<typeof createModel>;

async function command(
  commandArgs: string[],
  cwd: string,
  log: string,
  env?: Record<string, string | undefined>,
) {
  const process = Bun.spawn(commandArgs, {
    cwd,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await bounded(
    commandArgs[0],
    Promise.all([
      new Response(process.stdout).text(),
      new Response(process.stderr).text(),
      process.exited,
    ]),
    90_000,
  ).catch((error) => {
    process.kill('SIGKILL');
    throw error;
  });
  await writeFile(log, `${stdout}\n${stderr}`);
  assert.equal(
    code,
    0,
    `${commandArgs.slice(0, 2).join(' ')} exited ${code}; ${log}`,
  );
  return stdout;
}

function parsePackJson(output: string): PackEntry[] {
  // Same npm array / name-keyed object parsing as verify-release-artifact.ts.
  const arrayStart = output.indexOf('[');
  const objectStart = output.indexOf('{');
  if (arrayStart !== -1 && (objectStart === -1 || arrayStart < objectStart)) {
    const end = output.lastIndexOf(']');
    assert(end !== -1 && end >= arrayStart, 'Could not locate npm pack JSON');
    return JSON.parse(output.slice(arrayStart, end + 1)) as PackEntry[];
  }
  const end = output.lastIndexOf('}');
  assert(
    objectStart !== -1 && end !== -1 && end >= objectStart,
    'Could not locate npm pack JSON',
  );
  const parsed = JSON.parse(output.slice(objectStart, end + 1)) as Record<
    string,
    PackEntry | PackEntry[]
  >;
  return Object.values(parsed).flat();
}

const AGENTS = [
  'orchestrator',
  'explorer',
  'fixer',
  'oracle',
  'designer',
  'observer',
  'council',
];
function pluginConfig(mode: Mode) {
  return {
    preset: 'local-lifecycle',
    presets: {
      'local-lifecycle': Object.fromEntries(
        AGENTS.map((agent) => [
          agent,
          {
            model: `capture/${agent === 'orchestrator' ? 'parent' : 'child'}`,
          },
        ]),
      ),
    },
    ...(mode === 'default' ? {} : { backgroundJobs: { mode } }),
    tui: false,
    sidebar: false,
    autoUpdate: false,
    liveConfigRefresh: false,
    interview: { enabled: false },
    marketplace: { enabled: false },
    companion: { enabled: false },
    fallback: { enabled: false },
    multiplexer: { type: 'none' },
    disabled_tools: [
      'webfetch',
      'acp_run',
      'ast_grep_search',
      'ast_grep_replace',
    ],
    disabled_hooks: [
      'foreground-fallback',
      'phase-reminder',
      'absolute-path-rescue',
      'cache-monitor',
      'apply-patch',
      'deepwork-goal',
      'chat-headers',
      'tool-loop-guard',
      'search-path-guard',
      'council-inject',
    ],
    disabled_commands: ['interview', 'implement', 'deepwork', 'reflect'],
  };
}
function refusalConfig() {
  const config = pluginConfig('native') as RecordValue;
  const presets = config.presets as Record<string, RecordValue>;
  const local = presets['local-lifecycle'] as RecordValue;
  local.explorer = {
    model: ['capture/child', 'capture/backup', 'capture/backup2'],
  };
  config.fallback = { enabled: true };
  config.disabled_hooks = (config.disabled_hooks as string[]).filter(
    (name) => name !== 'foreground-fallback',
  );
  return config;
}
function hostConfig(installed: string, model: Model) {
  return {
    model: 'capture/parent',
    default_agent: 'orchestrator',
    compaction: { keep: { tokens: 0 }, background: false },
    agents: {
      explorer: {
        permissions: [{ action: 'read', resource: '*', effect: 'ask' }],
      },
    },
    plugins: [pathToFileURL(installed).href],
    policies: [
      { action: 'mcp.use', resource: 'context7', effect: 'deny' },
      { action: 'mcp.use', resource: 'gh_grep', effect: 'deny' },
    ],
    update: 'disable',
    share: 'disabled',
    snapshots: false,
    providers: {
      capture: {
        package: '@opencode/ai/providers/openai-compatible',
        settings: {
          baseURL: `http://127.0.0.1:${model.server.port}/v1`,
          apiKey: 'local-lifecycle-only',
          timeout: 120_000,
        },
        models: Object.fromEntries(
          ['parent', 'child', 'backup', 'backup2'].map((id) => [
            id,
            {
              name: id,
              limit: { context: 200_000, output: 4_000 },
              capabilities: { tools: true },
            },
          ]),
        ),
      },
    },
  };
}

class Host {
  readonly events: RecordValue[] = [];
  readonly env: Record<string, string | undefined>;
  readonly dbPath: string;
  readonly workspace: string;
  private process?: ReturnType<typeof Bun.spawn>;
  private controller?: AbortController;
  private eventReader?: Promise<void>;
  private capture?: Promise<unknown>;
  private headers: Record<string, string> = {};
  private url = '';
  private generation = 0;
  private stopped = true;
  constructor(
    readonly root: string,
    readonly model: Model,
  ) {
    this.dbPath = path.join(root, 'host.db');
    this.workspace = path.join(root, 'workspace');
    this.env = {
      PATH: process.env.PATH,
      LANG: 'C.UTF-8',
      HOME: path.join(root, 'home'),
      USERPROFILE: path.join(root, 'home'),
      TMPDIR: path.join(root, 'tmp'),
      XDG_CONFIG_HOME: path.join(root, 'config'),
      XDG_DATA_HOME: path.join(root, 'data'),
      XDG_CACHE_HOME: path.join(root, 'cache'),
      XDG_STATE_HOME: path.join(root, 'state'),
      OPENCODE_CONFIG_DIR: path.join(root, 'config', 'opencode'),
      OPENCODE_DB: this.dbPath,
      OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
      OPENCODE_DISABLE_MODELS_FETCH: 'true',
      OPENCODE_DISABLE_CLAUDE_CODE: 'true',
      OPENCODE_FILEWATCHER_DISABLE: 'true',
      OPENCODE_DISABLE_FFF: 'true',
    };
  }
  async configure(installed: string, mode: Mode, customConfig?: RecordValue) {
    for (const directory of [
      'home',
      'tmp',
      'config/opencode',
      'data',
      'cache',
      'state',
      'workspace',
    ]) {
      await mkdir(path.join(this.root, directory), { recursive: true });
    }
    await writeFile(
      path.join(this.env.OPENCODE_CONFIG_DIR as string, 'opencode.json'),
      JSON.stringify(hostConfig(installed, this.model), null, 2),
    );
    await writeFile(
      path.join(
        this.env.OPENCODE_CONFIG_DIR as string,
        'oh-my-opencode-slim.json',
      ),
      JSON.stringify(customConfig ?? pluginConfig(mode), null, 2),
    );
    await writeFile(
      path.join(this.workspace, '.env'),
      'LIFECYCLE_SENSITIVE_SENTINEL=must_not_reach_model\n',
    );
  }
  async start() {
    assert(this.stopped, 'Host is already owned by the harness');
    const generation = ++this.generation;
    this.stopped = false;
    this.process = Bun.spawn(
      [
        HOST,
        'serve',
        '--service',
        '--hostname',
        '127.0.0.1',
        '--port',
        '0',
        '--log-level',
        'debug',
        '--print-logs',
      ],
      {
        cwd: this.workspace,
        env: this.env,
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const child = this.process;
    this.capture = Promise.all([
      new Response(child.stdout)
        .text()
        .then((text) =>
          writeFile(
            path.join(this.root, `host-${generation}.stdout.log`),
            text,
          ),
        ),
      new Response(child.stderr)
        .text()
        .then((text) =>
          writeFile(
            path.join(this.root, `host-${generation}.stderr.log`),
            text,
          ),
        ),
    ]);
    const registration = await poll(
      'isolated service registration',
      async () => {
        assert(
          child.exitCode === null,
          `Host exited before registration (${child.exitCode})`,
        );
        const files = await readdir(
          path.join(this.root, 'state', 'opencode'),
        ).catch(() => [] as string[]);
        for (const file of files.filter((file) =>
          /^service(?:-.*)?\.json$/.test(file),
        )) {
          const value = (await Bun.file(
            path.join(this.root, 'state', 'opencode', file),
          )
            .json()
            .catch(() => undefined)) as
            | { pid?: number; url?: string; password?: string }
            | undefined;
          if (value?.pid === child.pid && value.url && value.password)
            return value;
        }
        return undefined;
      },
      60_000,
    );
    this.url = registration.url as string;
    this.headers = {
      authorization: `Basic ${Buffer.from(`opencode:${registration.password}`).toString('base64')}`,
    };
    const info = await poll(
      'registered service HTTP readiness',
      async () => {
        const result = await this.raw('/api/info').catch(() => undefined);
        return result?.ok ? object(await result.json()) : undefined;
      },
      60_000,
    );
    assert(
      JSON.stringify(info).includes(HOST_VERSION),
      `The registered host is not OpenCode ${HOST_VERSION}`,
    );
    await writeFile(
      path.join(this.root, `host-${generation}.identity.json`),
      JSON.stringify({ pid: child.pid, url: this.url, info }, null, 2),
    );
    this.controller = new AbortController();
    const source = await this.raw('/api/event', {
      signal: this.controller.signal,
    });
    assert(source.ok && source.body, 'Host event stream unavailable');
    this.eventReader = this.readEvents(source);
    await poll('host event subscription', async () =>
      this.events.some((event) => event.type === 'server.connected')
        ? true
        : undefined,
    );
  }
  private async readEvents(source: Response) {
    try {
      let pending = '';
      const reader = source.body?.getReader();
      assert(reader);
      const decoder = new TextDecoder();
      for (;;) {
        const entry = await reader.read();
        if (entry.done) break;
        pending += decoder
          .decode(entry.value, { stream: true })
          .replaceAll('\r\n', '\n');
        const frames = pending.split('\n\n');
        pending = frames.pop() ?? '';
        for (const frame of frames) {
          const text = frame
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trim())
            .join('\n');
          if (!text) continue;
          this.events.push(object(JSON.parse(text)));
        }
      }
    } catch (error) {
      if (!this.controller?.signal.aborted && !this.stopped) throw error;
    }
  }
  async raw(route: string, init?: RequestInit) {
    const url = new URL(route, this.url);
    if (
      [
        '/api/agent',
        '/api/plugin',
        '/api/command',
        '/api/tool',
        '/api/config',
      ].includes(url.pathname) ||
      url.pathname.startsWith('/api/rpc/')
    ) {
      url.searchParams.set('location[directory]', this.workspace);
    }
    return fetch(url, {
      ...init,
      headers: {
        ...this.headers,
        'content-type': 'application/json',
        ...init?.headers,
      },
      signal: init?.signal ?? AbortSignal.timeout(30_000),
    });
  }
  async request<T>(
    route: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
  ): Promise<T> {
    const result = await this.raw(route, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await result.text();
    assert(
      result.ok,
      `${method} ${route}: ${result.status} ${text.slice(0, 2_000)}`,
    );
    return text ? data<T>(JSON.parse(text)) : (undefined as T);
  }
  async create(
    title: string,
    parentID?: string,
    agent: string | null = parentID ? 'explorer' : 'orchestrator',
  ) {
    return this.request<Session>('/api/session', {
      title,
      ...(agent === null ? {} : { agent }),
      model: { providerID: 'capture', id: parentID ? 'child' : 'parent' },
      ...(parentID
        ? { parentID }
        : { location: { directory: this.workspace } }),
    });
  }
  async messages(sessionID: string) {
    return this.request<Message[]>(`/api/session/${sessionID}/context`);
  }
  async prompt(sessionID: string, marker: string, extras: RecordValue = {}) {
    return this.request<RecordValue>(`/api/session/${sessionID}/prompt`, {
      text: marker,
      ...extras,
    });
  }
  async idle(sessionID: string) {
    await poll(`session ${sessionID} idle`, async () => {
      const active = await this.request<RecordValue>('/api/session/active');
      return active[sessionID] === undefined ? true : undefined;
    });
  }
  async contains(sessionID: string, text: string) {
    return poll(`session ${sessionID}: ${text}`, async () => {
      const messages = await this.messages(sessionID);
      return renderedText(messages).includes(text) ? messages : undefined;
    });
  }
  rows(sql: string, ...values: string[]) {
    const db = new Database(this.dbPath, { readonly: true });
    try {
      return db.query(sql).all(...values) as RecordValue[];
    } finally {
      db.close();
    }
  }
  children(parentID: string) {
    return this.rows(
      'select id, parent_id, agent from session_v2 where parent_id = ? order by time_created',
      parentID,
    );
  }
  async child(parentID: string, expected = 1) {
    return poll(`parent ${parentID}: ${expected} children`, async () => {
      const children = this.children(parentID);
      assert(
        children.length <= expected,
        `Unexpected additional child for ${parentID}`,
      );
      return children.length === expected
        ? String(children.at(-1)?.id)
        : undefined;
    });
  }
  notices(parentID: string, childID: string) {
    return this.events.filter((event) => {
      if (event.type !== 'session.inbox.enqueued') return false;
      const payload = object(event.data);
      if (payload.sessionID !== parentID) return false;
      const item = object(payload.item);
      const synthetic = object(item.payload);
      const metadata = synthetic.metadata as RecordValue | undefined;
      return metadata?.source === 'subagent' && metadata.childID === childID;
    });
  }
  inboxAdmissions(parentID: string, text: string) {
    return this.events.filter((event) => {
      if (event.type !== 'session.inbox.enqueued') return false;
      const payload = object(event.data);
      if (payload.sessionID !== parentID) return false;
      const item = object(payload.item);
      return String(object(item.payload).text ?? '').includes(text);
    });
  }
  async inbox(parentID: string) {
    return this.request<
      Array<{
        id: string;
        type: string;
        delivery: string;
        payload: RecordValue;
      }>
    >(`/api/session/${parentID}/inbox`);
  }
  async runTools(sessionID: string, actions: Action[], final: string) {
    const marker = this.model.plan('parent', [...actions, { text: final }]);
    await this.prompt(sessionID, marker);
    await this.contains(sessionID, final);
    await this.idle(sessionID);
    return this.messages(sessionID);
  }
  async stop(signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM') {
    if (!this.process || this.stopped) return;
    this.stopped = true;
    this.controller?.abort();
    this.process.kill(signal);
    await bounded('owned host shutdown', this.process.exited, 8_000).catch(
      async () => {
        this.process?.kill('SIGKILL');
        await this.process?.exited;
      },
    );
    await this.capture;
    await this.eventReader;
    await writeFile(
      path.join(this.root, 'events.json'),
      JSON.stringify(this.events, null, 2),
    );
  }
}

async function checkCase(
  results: Evidence[],
  name: string,
  test: () => Promise<unknown>,
) {
  console.log(`verify: ${name}`);
  try {
    const details = await test();
    results.push({ name, status: 'pass', details });
  } catch (error) {
    results.push({
      name,
      status: 'fail',
      details: error instanceof Error ? error.stack : String(error),
    });
    throw error;
  }
}
function subagent(prompt: string, extra: RecordValue = {}): Action {
  return {
    tool: 'subagent',
    input: {
      agent: 'explorer',
      description: LIFECYCLE_TITLE,
      prompt,
      ...extra,
    },
  };
}
function control(
  tool: string,
  sessionID: string,
  extra: RecordValue = {},
): Action {
  return { tool, input: { sessionID, ...extra } };
}

async function nativeAgentOwnership(
  root: string,
  installed: string,
  model: Model,
  results: Evidence[],
) {
  const disabled = ['observer', 'designer'];
  const host = new Host(root, model);
  await host.configure(installed, 'off', {
    ...pluginConfig('off'),
    disabled_agents: disabled,
  });
  const home = host.env.OPENCODE_CONFIG_DIR as string;
  const directory = path.join(home, 'agent');
  await mkdir(directory, { recursive: true });
  const native = hostConfig(installed, model);
  for (const suppress of [false, true]) {
    await writeFile(
      path.join(home, 'opencode.json'),
      JSON.stringify({
        ...native,
        agents: {
          ...native.agents,
          ...Object.fromEntries(
            disabled.map((name) => [
              name,
              {
                disabled: suppress,
                permissions: [
                  { action: 'edit', resource: '*', effect: 'deny' },
                ],
              },
            ]),
          ),
        },
      }),
    );
    for (const name of disabled) {
      await writeFile(
        path.join(directory, `${name}.md`),
        `---\ndescription: Native ${name}\n${suppress ? 'disabled: true\n' : ''}---\nNative prompt.\n`,
      );
    }
    try {
      await host.start();
      await checkCase(
        results,
        suppress
          ? 'off: last native definition suppresses both omitted Slim agents'
          : 'off: same-name native definitions recreate omitted Slim agents as primary',
        async () => {
          await poll('native ownership plugin activation', async () => {
            const plugins = await host.request<PluginInfo[]>('/api/plugin');
            await writeFile(
              path.join(host.root, 'plugins.json'),
              JSON.stringify(plugins, null, 2),
            );
            const slim = plugins.find(({ id }) => id === 'oh-my-opencode-slim');
            assert(slim?.state.status !== 'failed', JSON.stringify(slim));
            return slim?.state.status === 'active' ? true : undefined;
          });
          const agents = await poll(
            'native config and Slim roster',
            async () => {
              const list =
                await host.request<
                  Array<{
                    id: string;
                    mode: string;
                    model?: unknown;
                    permissions?: Array<{
                      action: string;
                      resource: string;
                      effect: string;
                    }>;
                  }>
                >('/api/agent');
              await writeFile(
                path.join(host.root, 'agents.json'),
                JSON.stringify(list, null, 2),
              );
              // Do not accept a partially activated host as negative evidence.
              return list.some(
                (a) =>
                  a.id === 'explorer' &&
                  a.mode === 'subagent' &&
                  a.permissions?.findLast(
                    (rule) => rule.action === 'read' && rule.resource === '*',
                  )?.effect === 'ask',
              )
                ? list
                : undefined;
            },
          );
          for (const name of disabled) {
            const entry = agents.find((a) => a.id === name);
            if (suppress) assert.equal(entry, undefined);
            else {
              assert.equal(entry?.mode, 'primary');
              assert.equal(entry?.model, undefined);
            }
          }
          assert.equal(agents.find((a) => a.id === 'fixer')?.mode, 'subagent');
          return { agents: agents.map(({ id }) => id) };
        },
      );
    } finally {
      await host.stop();
    }
  }
}

async function lifecycle(host: Host, mode: Mode, results: Evidence[]) {
  const model = host.model;
  const native = mode !== 'off';
  const requestOffset = model.requests.length;
  let main!: Session;
  let childID = '';
  await checkCase(
    results,
    `${mode}: packed plugin and agent catalog`,
    async () => {
      const plugins = await poll('packed plugin inventory', async () => {
        const list = await host.request<PluginInfo[]>('/api/plugin');
        return list.some((plugin) => plugin.id === 'oh-my-opencode-slim')
          ? list
          : undefined;
      });
      const packed = plugins.find(
        (plugin) => plugin.id === 'oh-my-opencode-slim',
      );
      assert(
        packed?.state.status === 'active',
        `Packed plugin not active: ${packed?.state.error ?? 'missing'}`,
      );
      const agents = await poll('packed agent catalog', async () => {
        const list = await host.request<Array<{ id: string }>>('/api/agent');
        return list.some((agent) => agent.id === 'orchestrator') &&
          list.some((agent) => agent.id === 'explorer')
          ? list
          : undefined;
      });
      await writeFile(
        path.join(host.root, 'agents.json'),
        JSON.stringify(agents, null, 2),
      );
      await writeFile(
        path.join(host.root, 'plugins.json'),
        JSON.stringify(plugins, null, 2),
      );
      return { plugin: 'oh-my-opencode-slim', agentCount: agents.length };
    },
  );
  await checkCase(
    results,
    `${mode}: initial background completion and same-ID new execution`,
    async () => {
      main = await host.create('Background and continuation');
      const marker = model.plan('child', [
        { text: 'ROUND_ONE_NATIVE_TEXT', hold: `${mode}:first` },
      ]);
      await host.runTools(
        main.id,
        [subagent(marker)],
        'PARENT_IDLE_AFTER_LAUNCH',
      );
      childID = await host.child(main.id);
      await model.wait(`${mode}:first`);
      const activeWhileHeld = await host.request<RecordValue>(
        '/api/session/active',
      );
      assert.equal(
        activeWhileHeld[main.id],
        undefined,
        'Subagent call blocked the parent while child was held',
      );
      assert(activeWhileHeld[childID], 'Held child was not active');
      // Always-background contract: the call returned while the child was
      // held mid-stream; the returned tool state must describe it as running.
      const launch = toolParts(await host.messages(main.id), 'subagent').at(-1);
      assert.equal(launch?.state?.status, 'completed');
      assert.equal(
        object(launch?.state?.metadata).status,
        'running',
        'subagent call did not report a running background child',
      );
      assert(
        !('background' in object(launch?.state?.input)),
        'Native subagent input still uses the retired background flag',
      );
      model.release(`${mode}:first`);
      await host.contains(main.id, 'ROUND_ONE_NATIVE_TEXT');
      await host.idle(main.id);
      await poll('first host completion admission', async () =>
        host.notices(main.id, childID).length === 1 ? true : undefined,
      );
      const firstNotices = host.notices(main.id, childID).length;
      const second = model.plan('child', [
        { text: 'ROUND_TWO_LATEST_NATIVE_TEXT', hold: `${mode}:second` },
      ]);
      const messages = await host.runTools(
        main.id,
        [subagent(second, { sessionID: childID })],
        'CONTINUATION_ADMITTED',
      );
      await model.wait(`${mode}:second`);
      assert.equal(
        host.children(main.id).length,
        1,
        'Continuation created another child',
      );
      const calls = toolParts(messages, 'subagent');
      assert.equal(calls.length, 2);
      model.release(`${mode}:second`);
      await host.contains(main.id, 'ROUND_TWO_LATEST_NATIVE_TEXT');
      await host.idle(main.id);
      await poll('second host completion admission', async () =>
        host.notices(main.id, childID).length === 2 ? true : undefined,
      );
      if (native) {
        const parentRequest = model.requests
          .slice(requestOffset)
          .find((request) => request.body.model === 'parent' && request.plan);
        const statusTool = parentRequest?.body.tools?.find(
          (tool) => tool.function?.name === 'task_status',
        );
        const statusSchema = object(statusTool?.function?.parameters);
        assert.deepEqual(object(statusSchema.properties).sessionID, {
          type: 'string',
        });
        assert.deepEqual(object(statusSchema.properties).search, {
          type: 'string',
        });
        const cancelTool = parentRequest?.body.tools?.find(
          (tool) => tool.function?.name === 'task_cancel',
        );
        const cancelSchema = object(cancelTool?.function?.parameters);
        assert.deepEqual(object(cancelSchema.properties).sessionID, {
          type: 'string',
          description: 'Exact child session ID',
        });
        assert.deepEqual(cancelSchema.required, ['sessionID']);
        const childRequests = model.requests.filter(
          (request) => request.body.model === 'child' && request.plan,
        ).length;
        const status = await host.runTools(
          main.id,
          [control('task_status', childID)],
          'STATUS_LATEST_FINISHED',
        );
        const latest = toolText(status, 'task_status');
        assert.match(latest, /ROUND_TWO_LATEST_NATIVE_TEXT/);
        assert.doesNotMatch(latest, /ROUND_ONE_NATIVE_TEXT/);
        assert.equal(
          model.requests.filter(
            (request) => request.body.model === 'child' && request.plan,
          ).length,
          childRequests,
          'A status read started child execution',
        );
      }
      assert.equal(host.children(main.id).length, 1);
      const visible = (await host.messages(main.id)).filter(
        (message) =>
          message.type === 'synthetic' &&
          message.metadata?.source === 'subagent' &&
          message.metadata.childID === childID,
      );
      assert.equal(visible.length, 2);
      assert.equal(
        visible.filter((message) =>
          message.text?.includes('ROUND_ONE_NATIVE_TEXT'),
        ).length,
        1,
      );
      assert.equal(
        visible.filter((message) =>
          message.text?.includes('ROUND_TWO_LATEST_NATIVE_TEXT'),
        ).length,
        1,
      );
      const notices = host.notices(main.id, childID);
      assert.equal(
        notices.length,
        2,
        'Duplicate normal-path completion admission',
      );
      return {
        parentID: main.id,
        childID,
        firstNotices,
        totalNotices: notices.length,
        visibleCompletions: visible.length,
        caveat:
          'Normal successful executions only; no cross-crash exactly-once claim.',
      };
    },
  );
  await checkCase(
    results,
    `${mode}: direct child prompt is reported as a later host period`,
    async () => {
      const previousNotices = host.notices(main.id, childID).length;
      const text = 'DIRECT_PROMPT_LATER_NATIVE_TEXT';
      const marker = model.plan('child', [
        { text, hold: `${mode}:direct-prompt` },
      ]);
      await poll('prior subagent job rows cleared', async () =>
        host.rows(
          'select notification_id from job where child_session_id = ?',
          childID,
        ).length === 0
          ? true
          : undefined,
      );
      await host.prompt(childID, marker);
      await model.wait(`${mode}:direct-prompt`);
      assert.equal(
        host.rows(
          'select notification_id from job where child_session_id = ?',
          childID,
        ).length,
        0,
        'Direct prompt unexpectedly started a host Job',
      );
      assert.equal(
        host.notices(main.id, childID).length,
        previousNotices,
        'Direct prompt reported before its held child period settled',
      );
      model.release(`${mode}:direct-prompt`);
      await host.contains(childID, text);
      await poll('direct-prompt host completion admission', async () =>
        host.notices(main.id, childID).length === previousNotices + 1
          ? true
          : undefined,
      );
      await host.contains(main.id, text);
      await host.idle(main.id);
      const notices = host.notices(main.id, childID);
      assert.equal(notices.length, previousNotices + 1);
      const item = object(object(notices.at(-1)?.data).item);
      const payload = object(item.payload);
      const metadata = object(payload.metadata);
      assert.equal(item.type, 'synthetic');
      assert.equal(item.delivery, 'steer');
      assert.equal(metadata.source, 'subagent');
      assert.equal(metadata.childID, childID);
      assert.equal(metadata.state, 'completed');
      const visible = (await host.messages(main.id)).filter((message) =>
        message.text?.includes(text),
      );
      assert.equal(visible.length, 1);
      assert.equal(visible[0].metadata?.source, 'subagent');
      assert.equal(visible[0].metadata?.childID, childID);
      assert.equal(host.children(main.id).length, 1);
      return {
        parentID: main.id,
        childID,
        directPrompt: true,
        hostAdmissions: 1,
        activeJobDuringPrompt: false,
      };
    },
  );
  await checkCase(
    results,
    `${mode}: running-child steer and busy-parent completion`,
    async () => {
      const parent = await host.create('Running steer');
      const first = model.plan('child', [
        { text: 'PRE_STEER_TEXT', hold: `${mode}:steer-child` },
      ]);
      await host.runTools(parent.id, [subagent(first)], 'STEER_CHILD_LAUNCHED');
      const runningID = await host.child(parent.id);
      await model.wait(`${mode}:steer-child`);
      const next = model.plan('child', [{ text: 'LATEST_STEERED_TEXT' }]);
      const parentMarker = model.plan('parent', [
        subagent(next, { sessionID: runningID }),
        { text: 'BUSY_PARENT_RELEASED', hold: `${mode}:busy-parent` },
        { text: 'BUSY_NOTICE_CONSUMED' },
      ]);
      await host.prompt(parent.id, parentMarker);
      await model.wait(`${mode}:busy-parent`);
      model.release(`${mode}:steer-child`);
      await host.contains(runningID, 'LATEST_STEERED_TEXT');
      await poll('busy parent host inbox completion', async () =>
        host.notices(parent.id, runningID).length === 1 ? true : undefined,
      );
      assert(
        (await host.request<RecordValue>('/api/session/active'))[parent.id],
        'Busy parent was not active',
      );
      model.release(`${mode}:busy-parent`);
      await host.contains(parent.id, 'LATEST_STEERED_TEXT');
      await host.idle(parent.id);
      assert.equal(host.children(parent.id).length, 1);
      assert.equal(
        host.notices(parent.id, runningID).length,
        1,
        'Running steer created an extra host job generation',
      );
      return {
        parentID: parent.id,
        childID: runningID,
        nativeCompletionAdmissions: 1,
      };
    },
  );
  await checkCase(
    results,
    `${mode}: native invalid ID is readable and creates no child`,
    async () => {
      const parent = await host.create('Invalid child ID');
      const messages = await host.runTools(
        parent.id,
        [subagent('Must not execute', { sessionID: 'ses_lifecycle_missing' })],
        'INVALID_ID_FINISHED',
      );
      assert.match(
        toolText(messages, 'subagent'),
        /Subagent session not found: ses_lifecycle_missing/,
      );
      assert.equal(host.children(parent.id).length, 0);
      return { readableNativeError: true };
    },
  );
  if (native) {
    await nativeControls(host, mode, main, childID, results);
  }
  await checkCase(
    results,
    `${mode}: orchestrator/explorer task tool surface and host-only completion messages`,
    async () => {
      const parent = model.requests
        .slice(requestOffset)
        .find(
          (request) => request.body.model === 'parent' && request.plan,
        )?.body;
      const child = model.requests
        .slice(requestOffset)
        .find(
          (request) => request.body.model === 'child' && request.plan,
        )?.body;
      assert(parent && child, 'No rendered parent/child requests');
      const parentTools = (parent.tools ?? [])
        .map((tool) => tool.function?.name)
        .filter(Boolean);
      const childTools = (child.tools ?? [])
        .map((tool) => tool.function?.name)
        .filter(Boolean);
      assert(parentTools.includes('subagent'));
      const expected = native
        ? ['task_cancel', 'task_reply', 'task_status']
        : [];
      assert.deepEqual(
        parentTools.filter((name) => name?.startsWith('task_')).sort(),
        expected,
      );
      assert(
        !parentTools.includes('task_report'),
        'Primary may not report to itself',
      );
      assert.deepEqual(
        childTools.filter((name) => name?.startsWith('task_')).sort(),
        native ? ['task_report'] : [],
      );
      const reply = parent.tools?.find(
        (tool) => tool.function?.name === 'task_reply',
      );
      if (native)
        assert(
          !JSON.stringify(reply).includes('"answers"'),
          'Permission-only reply advertised form answers',
        );
      const all = await host.messages(main.id);
      const synthetic = all.filter((message) => message.type === 'synthetic');
      assert(
        synthetic
          .filter((message) =>
            message.text?.startsWith('<background-result kind="subagent" '),
          )
          .every((message) => message.metadata?.source === 'subagent'),
        'A plugin terminal delta duplicated native delivery',
      );
      assert.doesNotMatch(
        renderedText(all),
        /<background-jobs>|<background-job-board>|<task[-_]result>|<task-completion>/,
      );
      return {
        parentTools: parentTools.filter((name) => name?.startsWith('task_')),
        childTools: childTools.filter((name) => name?.startsWith('task_')),
      };
    },
  );
  await checkCase(
    results,
    `${mode}: lifecycle storage absence and preset ownership`,
    async () => {
      const keys = host
        .rows('select key from kv')
        .map((row) => String(row.key));
      // The host namespaces plugin KV by character code; scope the lifecycle
      // check to this plugin so unrelated host/plugin keys are not miscounted.
      const pluginKeys = keys
        .filter((key) => key.startsWith(PLUGIN_KV_NAMESPACE))
        .map((key) => key.slice(PLUGIN_KV_NAMESPACE.length));
      const presetKeys = pluginKeys.filter((key) =>
        key.startsWith('session-preset/'),
      );
      assert.equal(
        pluginKeys.length,
        presetKeys.length,
        `Managed lifecycle KV found: ${pluginKeys.filter((key) => !key.startsWith('session-preset/')).join(', ')}`,
      );
      if (native)
        assert(
          presetKeys.length > 0,
          'Native mode lost session preset storage',
        );
      else
        assert.equal(
          presetKeys.length,
          0,
          'Off mode constructed session-preset routing',
        );
      await writeFile(
        path.join(host.root, 'kv-keys.json'),
        JSON.stringify(
          { pluginNamespace: PLUGIN_KV_NAMESPACE, pluginKeys },
          null,
          2,
        ),
      );
      return {
        pluginKeys,
        presetKeyCount: presetKeys.length,
        managedJobKeyCount: pluginKeys.filter(
          (key) => !key.startsWith('session-preset/'),
        ).length,
      };
    },
  );
  if (mode !== 'native') return;
  await checkCase(
    results,
    'native: recover an older child by title after compaction and restart',
    async () => {
      const foreign = await host.create('Other parent');
      await host.create(LIFECYCLE_TITLE, foreign.id);
      await host.create(LIFECYCLE_TITLE, childID);
      // Push the original child beyond the first unfiltered page.
      for (let i = 0; i < 50; i++) await host.create(`Unrelated ${i}`, main.id);
      assert.equal(host.children(main.id).length, 51);

      await host.request(`/api/session/${main.id}/compact`, {});
      const compacted = await poll('parent compaction', async () =>
        host.events.find(
          (event) =>
            (event.type === 'session.compaction.ended' ||
              event.type === 'session.compaction.failed') &&
            object(event.data).sessionID === main.id,
        ),
      );
      assert.equal(
        compacted.type,
        'session.compaction.ended',
        JSON.stringify(compacted.data),
      );
      await host.idle(main.id);
      await host.stop();
      await host.start();

      const offset = model.requests.length;
      const lookup = await host.runTools(
        main.id,
        [
          { tool: 'task_status', input: { search: '' } },
          { tool: 'task_status', input: { search: 'lifecycle' } },
        ],
        'CHILD_LOOKUP_FINISHED',
      );
      // Restart may also resume earlier plans from unrelated cases.
      const request = model.requests
        .slice(offset)
        .find((entry) => entry.body.model === 'parent' && entry.index === 0);
      assert(request);
      const context = JSON.stringify(request.body.messages);
      assert(context.includes(LIFECYCLE_TITLE));
      assert(!context.includes(childID), 'Compaction retained the target ID');
      const [browse, search] = toolParts(lookup, 'task_status').slice(-2);
      assert.equal(browse.state?.status, 'completed');
      const recent = JSON.stringify(browse.state.content).match(/ses_[\w-]+/g);
      assert.equal(recent?.length, 50);
      assert(!recent.includes(childID));
      assert.equal(search.state?.status, 'completed');
      const ids = JSON.stringify(search.state.content).match(/ses_[\w-]+/g);
      assert.deepEqual(ids, [childID]);

      const next = model.plan('child', [{ text: 'RECOVERED_CHILD_RESULT' }]);
      await host.runTools(
        main.id,
        [subagent(next, { sessionID: ids[0] })],
        'RECOVERY_ADMITTED',
      );
      await host.contains(main.id, 'RECOVERED_CHILD_RESULT');
      await host.idle(main.id);
      await host.contains(childID, 'RECOVERED_CHILD_RESULT');
      const resumed = model.requests.filter(
        (entry) => entry.plan === next.slice(9, -1),
      );
      assert.equal(resumed.length, 1);
      assert.match(
        JSON.stringify(resumed[0].body.messages),
        /ROUND_TWO_LATEST_NATIVE_TEXT/,
      );
      assert.equal(host.children(main.id).length, 51);
      return { parentID: main.id, childID, newerChildren: 50 };
    },
  );
}

async function nativeControls(
  host: Host,
  mode: Mode,
  main: Session,
  childID: string,
  results: Evidence[],
) {
  const model = host.model;
  await checkCase(
    results,
    `${mode}: foreign parent and fork continuation/status/cancel refusal`,
    async () => {
      const foreign = await host.create('Foreign parent');
      const fork = await host.request<Session>(
        `/api/session/${main.id}/fork`,
        {},
      );
      for (const parent of [foreign, fork]) {
        const messages = await host.runTools(
          parent.id,
          [
            subagent('FOREIGN_MUST_NOT_EXECUTE', { sessionID: childID }),
            control('task_status', childID),
            control('task_cancel', childID),
          ],
          `FOREIGN_REFUSED_${parent.id}`,
        );
        assert.match(
          toolText(messages, 'subagent'),
          /not a child of the current session|does not belong/,
        );
        assert.match(
          toolText(messages, 'task_status'),
          /does not belong to this session/,
        );
        assert.match(
          toolText(messages, 'task_cancel'),
          /does not belong to this session/,
        );
        assert.equal(host.children(parent.id).length, 0);
      }
      return { foreignID: foreign.id, forkID: fork.id, childID };
    },
  );
  await checkCase(
    results,
    `${mode}: cancel active execution and idle no-op retain child`,
    async () => {
      const parent = await host.create('Cancellation');
      const marker = model.plan('child', [
        {
          text: 'CANCELLED_RESPONSE_MUST_NOT_COMPLETE',
          hold: `${mode}:cancel`,
        },
      ]);
      await host.runTools(
        parent.id,
        [subagent(marker)],
        'CANCEL_CHILD_LAUNCHED',
      );
      const target = await host.child(parent.id);
      await model.wait(`${mode}:cancel`);
      const active = await host.runTools(
        parent.id,
        [control('task_cancel', target)],
        'ACTIVE_CANCEL_FINISHED',
      );
      assert.match(toolText(active, 'task_cancel'), /Interrupt accepted/);
      await host.idle(target);
      model.release(`${mode}:cancel`);
      const idle = await host.runTools(
        parent.id,
        [control('task_cancel', target)],
        'IDLE_CANCEL_FINISHED',
      );
      assert.match(
        toolText(idle, 'task_cancel'),
        /No active execution interrupted/,
      );
      const retained = await host.request<Session>(`/api/session/${target}`);
      assert.equal(retained.id, target);
      assert.equal(host.children(parent.id).length, 1);
      return {
        childID: target,
        active: 'interrupted=true',
        idle: 'interrupted=false',
        raceGuarantee:
          'Host active execution only; no plugin generation condition.',
      };
    },
  );
  await checkCase(
    results,
    `${mode}: pending permission status and permission-only reply use host open request`,
    async () => {
      const parent = await host.create('Permission rejection');
      const childMarker = model.plan('child', [
        { tool: 'read', input: { path: path.join(host.workspace, '.env') } },
        { text: 'PERMISSION_CHILD_AFTER_REJECTION' },
      ]);
      await host.runTools(
        parent.id,
        [subagent(childMarker)],
        'PERMISSION_CHILD_LAUNCHED',
      );
      const target = await host.child(parent.id);
      const pending = await poll('real child permission request', async () => {
        const requests = await host.request<
          Array<{ id: string; sessionID: string; action: string }>
        >(`/api/session/${target}/permission`);
        return requests.find(
          (request) =>
            request.sessionID === target && request.action === 'read',
        );
      });
      const messages = await host.runTools(
        parent.id,
        [
          control('task_status', target),
          control('task_reply', target, {
            request_id: pending.id,
            reply: 'reject',
          }),
        ],
        'PERMISSION_REPLY_FINISHED',
      );
      assert.match(toolText(messages, 'task_status'), new RegExp(pending.id));
      assert.match(toolText(messages, 'task_status'), /permission|waiting/i);
      assert(
        toolParts(messages, 'task_reply').some(
          (part) => part.state?.status === 'completed',
        ),
        'task_reply failed',
      );
      assert.match(toolText(messages, 'task_reply'), /replied with reject/);
      await poll('host permission cleared', async () =>
        (await host.request<unknown[]>(`/api/session/${target}/permission`))
          .length === 0
          ? true
          : undefined,
      );
      assert.equal(
        (await host.request<Session>(`/api/session/${target}`)).id,
        target,
      );
      assert.equal(host.children(parent.id).length, 1);
      assert(
        !JSON.stringify(model.requests).includes(
          'LIFECYCLE_SENSITIVE_SENTINEL=must_not_reach_model',
        ),
        'Rejected read reached the model',
      );
      return {
        parentID: parent.id,
        childID: target,
        requestID: pending.id,
        decision: 'reject',
        driver:
          'Harness observed host pending request, then admitted a parent prompt that called actual task_status/task_reply.',
      };
    },
  );
  await checkCase(
    results,
    `${mode}: escalation wakes idle parent before child finishes`,
    async () => {
      const parent = await host.create('Idle escalation report');
      const childMarker = model.plan('child', [
        {
          tool: 'task_report',
          input: { kind: 'escalation', message: 'REPORT_IDLE_ESCALATION' },
          hold: `${mode}:report`,
        },
        { text: 'REPORT_CHILD_TERMINAL_HELD', hold: `${mode}:report-terminal` },
      ]);
      const parentMarker = model.plan('parent', [
        subagent(childMarker),
        { text: 'REPORT_PARENT_IDLE' },
        { text: 'REPORT_PARENT_WOKE' },
      ]);
      const parentCalls = () =>
        model.requests.filter(
          (request) => request.plan === parentMarker.slice(9, -1),
        );
      await host.prompt(parent.id, parentMarker);
      await host.contains(parent.id, 'REPORT_PARENT_IDLE');
      await host.idle(parent.id);
      const target = await host.child(parent.id);
      await model.wait(`${mode}:report`);
      const before = parentCalls().length;
      model.release(`${mode}:report`);
      await model.wait(`${mode}:report-terminal`);
      await host.contains(parent.id, 'REPORT_PARENT_WOKE');
      await host.idle(parent.id);
      const admissions = await poll('idle report admission', async () => {
        const items = host.inboxAdmissions(parent.id, 'REPORT_IDLE_ESCALATION');
        return items.length === 1 ? items : undefined;
      });
      assert.equal(
        object(object(admissions[0].data).item).delivery,
        'steer',
        'Report must use the steer lane',
      );
      assert.equal(
        parentCalls().length,
        before + 1,
        'Idle escalation must cause exactly one parent model call',
      );
      assert(
        JSON.stringify(parentCalls().at(-1)?.body.messages).includes(
          'REPORT_IDLE_ESCALATION',
        ),
        'Woken parent request did not contain the escalation',
      );
      assert.equal((await host.inbox(parent.id)).length, 0);
      assert(
        (await host.request<RecordValue>('/api/session/active'))[target],
        'Child finished before the parent consumed the escalation',
      );
      const additionalParentCalls = parentCalls().length - before;
      const output = toolText(await host.messages(target), 'task_report');
      assert.match(output, /accepted.*wake requested/);
      assert.doesNotMatch(
        output,
        /processed successfully|delivered successfully/i,
      );
      model.release(`${mode}:report-terminal`);
      await host.contains(parent.id, 'REPORT_CHILD_TERMINAL_HELD');
      await host.idle(parent.id);
      return {
        parentID: parent.id,
        childID: target,
        delivery: 'steer',
        parentModelCallsBeforeChildFinished: additionalParentCalls,
        inboxAfterReport: 0,
      };
    },
  );
  await checkCase(
    results,
    `${mode}: busy parent receives two reports in its next request`,
    async () => {
      const parent = await host.create('Busy parent reports');
      const childMarker = model.plan('child', [
        {
          tool: 'task_report',
          input: { kind: 'progress', message: 'REPORT_BUSY_PROGRESS' },
          hold: `${mode}:busy-reports-start`,
        },
        {
          tool: 'task_report',
          input: { kind: 'escalation', message: 'REPORT_BUSY_ESCALATION' },
        },
        {
          text: 'BUSY_REPORT_CHILD_TERMINAL',
          hold: `${mode}:busy-reports-terminal`,
        },
      ]);
      const parentMarker = model.plan('parent', [
        subagent(childMarker),
        { text: 'BUSY_REPORT_PARENT_HELD', hold: `${mode}:reports-parent` },
        { text: 'BUSY_REPORTS_CONSUMED' },
      ]);
      const parentCalls = () =>
        model.requests.filter(
          (request) => request.plan === parentMarker.slice(9, -1),
        );
      await host.prompt(parent.id, parentMarker);
      await model.wait(`${mode}:reports-parent`);
      await model.wait(`${mode}:busy-reports-start`);
      const target = await host.child(parent.id);
      const before = parentCalls().length;
      model.release(`${mode}:busy-reports-start`);
      await model.wait(`${mode}:busy-reports-terminal`);
      await poll('both busy report admissions', async () =>
        host.inboxAdmissions(parent.id, 'REPORT_BUSY_PROGRESS').length === 1 &&
        host.inboxAdmissions(parent.id, 'REPORT_BUSY_ESCALATION').length === 1
          ? true
          : undefined,
      );
      const inbox = await host.inbox(parent.id);
      assert.equal(inbox.length, 2);
      assert(inbox.every((item) => item.delivery === 'steer'));
      assert(
        (await host.request<RecordValue>('/api/session/active'))[parent.id],
        'Parent was not held in an active turn',
      );
      assert.equal(parentCalls().length, before);
      model.release(`${mode}:reports-parent`);
      await host.contains(parent.id, 'BUSY_REPORTS_CONSUMED');
      await host.idle(parent.id);
      assert.equal(
        parentCalls().length,
        before + 1,
        'Two reports held during the parent final step must arrive in one parent request',
      );
      const nextRequest = JSON.stringify(parentCalls().at(-1)?.body.messages);
      assert(nextRequest.includes('REPORT_BUSY_PROGRESS'));
      assert(nextRequest.includes('REPORT_BUSY_ESCALATION'));
      assert.equal((await host.inbox(parent.id)).length, 0);
      assert(
        (await host.request<RecordValue>('/api/session/active'))[target],
        'Child finished before the parent consumed both reports',
      );
      model.release(`${mode}:busy-reports-terminal`);
      await host.contains(parent.id, 'BUSY_REPORT_CHILD_TERMINAL');
      await host.idle(parent.id);
      return {
        parentID: parent.id,
        childID: target,
        reportsInNextRequest: 2,
        additionalParentCallsBeforeChildFinished: 1,
        inboxAfterReports: 0,
      };
    },
  );
}

async function nativePromptFidelity(
  root: string,
  installed: string,
  model: Model,
  results: Evidence[],
) {
  const host = new Host(root, model);
  const research = 'researchlane';
  const nativeSystem = 'NATIVE_ORCHESTRATOR_REPLACEMENT: Follow the user.';
  const literal = `Quote \`@${research}\` and <user_request>@${research}</user_request>.`;
  const base = pluginConfig('off');
  await host.configure(installed, 'off', {
    ...base,
    agents: {
      orchestrator: { model: 'test/orchestrator' },
      explorer: { displayName: research },
    },
  });
  const agentDir = path.join(root, 'config', 'opencode', 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeFile(
    path.join(agentDir, 'orchestrator.md'),
    `---\nmode: primary\ndescription: Custom Orchestrator\n---\n${nativeSystem}\n`,
  );
  try {
    await host.start();
    await checkCase(
      results,
      'native prompt override and literal history survive alias delegation',
      async () => {
        const catalog = await poll(
          'native prompt and alias registered',
          async () => {
            const agents =
              await host.request<Array<{ id: string; system?: string }>>(
                '/api/agent',
              );
            return agents.some((agent) => agent.id === research)
              ? agents
              : undefined;
          },
        );
        assert.equal(
          catalog.find((agent) => agent.id === 'orchestrator')?.system,
          nativeSystem,
        );
        const parent = await host.create('Native prompt fidelity');
        const offset = model.requests.length;
        const first = model.plan('parent', [{ text: 'PROMPT_FIDELITY_FIRST' }]);
        await host.prompt(parent.id, `${first}\n${literal}`);
        await host.contains(parent.id, 'PROMPT_FIDELITY_FIRST');
        await host.idle(parent.id);
        const childWork = model.plan('child', [{ text: 'ALIAS_CHILD_RESULT' }]);
        await host.runTools(
          parent.id,
          [subagent(childWork, { agent: research })],
          'ALIAS_CHILD_LAUNCHED',
        );
        await host.contains(parent.id, 'ALIAS_CHILD_RESULT');
        await host.idle(parent.id);
        const [child] = host.children(parent.id);
        assert.equal(child?.agent, research);
        const requests = model.requests.slice(offset);
        const parentRequests = requests.filter(
          ({ body, plan }) => body.model === 'parent' && plan,
        );
        assert(parentRequests.length >= 2, 'Expected first turn and replay');
        for (const { body } of parentRequests) {
          const system = body.messages.filter(({ role }) => role === 'system');
          assert.equal(system.length, 1, 'Host serializer owns system framing');
          assert.equal(
            JSON.stringify(system).split(nativeSystem).length - 1,
            1,
          );
          assert.doesNotMatch(
            JSON.stringify(system),
            /<Workflow>|<user_request>/,
          );
          const user = JSON.stringify(
            body.messages.filter(({ role }) => role === 'user'),
          );
          assert(
            user.includes(literal),
            'User literal changed in provider payload',
          );
        }
        return {
          parentRequests: parentRequests.length,
          systemMessages: 1,
          aliasedChild: child?.agent,
          literalPreserved: true,
        };
      },
    );
  } finally {
    await host.stop();
  }
}

async function councilAndObserver(
  root: string,
  installed: string,
  model: Model,
  results: Evidence[],
) {
  const host = new Host(root, model);
  const config: RecordValue = {
    ...pluginConfig('off'),
    disabled_agents: [
      'orchestrator',
      'oracle',
      'designer',
      'fixer',
      'councillor',
    ],
    replaceBuiltinSubagents: false,
    disabled_hooks: pluginConfig('off').disabled_hooks.filter(
      (name) => name !== 'council-inject',
    ),
    image_routing: 'auto',
    agents: {
      observer: {},
      council: { displayName: 'judge' },
      councillor: {},
    },
    council: {
      presets: {
        default: {
          alpha: { model: 'capture/child' },
          beta: { model: 'capture/child' },
          gamma: { model: 'capture/child' },
        },
      },
    },
  };
  const createParent = (title: string) => host.create(title, undefined, null);
  await host.configure(installed, 'off', config);
  const nativeConfig = {
    ...hostConfig(installed, model),
    default_agent: 'build',
    agents: {
      build: {
        system: 'Native Build fixture system.',
        permissions: [
          { action: 'subagent', resource: '*', effect: 'deny' },
          ...[
            'judge',
            'observer',
            'explorer',
            'councillor-alpha',
            'councillor-beta',
            'councillor-gamma',
          ].map((resource) => ({
            action: 'subagent',
            resource,
            effect: 'allow',
          })),
        ],
      },
    },
  };
  const models = nativeConfig.providers.capture.models as Record<
    string,
    { capabilities: Record<string, unknown> }
  >;
  models.parent.capabilities.input = ['text'];
  models.child.capabilities.input = ['text', 'image'];
  await writeFile(
    path.join(host.env.OPENCODE_CONFIG_DIR as string, 'opencode.json'),
    JSON.stringify(nativeConfig),
  );
  try {
    await host.start();
    await checkCase(
      results,
      'off: native Build owns the default, system and delegation permissions',
      async () => {
        const agents = await poll('Council and Observer catalog', async () => {
          const list = await host.request<Array<{ id: string }>>('/api/agent');
          return list.some(({ id }) => id === 'judge') &&
            list.some(({ id }) => id === 'observer')
            ? list
            : undefined;
        });
        assert(
          !agents.some(({ id }) => id === 'orchestrator'),
          'Disabled Slim primary is still registered',
        );
        assert.equal(agents[0]?.id, 'build');
        assert(
          !agents.some(({ id }) =>
            [
              'orchestrator',
              'councillor',
              'oracle',
              'designer',
              'fixer',
            ].includes(id),
          ),
        );
        assert(agents.some(({ id }) => id === 'explorer'));
        const parent = await createParent('Native delegation policy');
        const offset = model.requests.length;
        const messages = await host.runTools(
          parent.id,
          [subagent('Must not execute', { agent: 'general' })],
          'DENIED_DELEGATION_FINISHED',
        );
        const [denied] = toolParts(messages, 'subagent');
        assert.equal(denied?.state?.status, 'error');
        assert.equal(denied?.state?.input?.agent, 'general');
        assert.equal(object(denied?.state?.error).type, 'permission.rejected');
        assert.equal(host.children(parent.id).length, 0);
        const request = model.requests
          .slice(offset)
          .find((entry) => entry.body.model === 'parent' && entry.plan)?.body;
        assert(request);
        const description = request.tools?.find(
          (tool) => tool.function?.name === 'subagent',
        )?.function?.description;
        assert(description);
        assert.match(description, /Available subagents:/);
        assert.match(description, /\n- observer: .*full file path/);
        assert.match(description, /\n- judge: /);
        assert.doesNotMatch(
          description,
          /\n- (general|explore|councillor-[^:]+): /,
        );
        const system = JSON.stringify(
          request.messages.filter(({ role }) => role === 'system'),
        );
        assert.equal(
          system.split('Native Build fixture system.').length - 1,
          1,
        );
        assert.doesNotMatch(system, /Orchestrator plans, delegates/);
        assert.doesNotMatch(system, /<Agents>/);
        assert.doesNotMatch(system, /## Council\b|Seats:|councillor-/);
        return {
          nativeBuildDefault: true,
          slimPrimaryAbsent: true,
          nativeRosterUsesDescriptions: true,
          deniedAgentCannotSpawn: true,
        };
      },
    );
    await checkCase(
      results,
      'off: keyword-triggered Council with three native seats and joined synthesis bodies',
      async () => {
        const parent = await createParent('Council without task tools');
        const before = model.requests.length;
        const plain = model.plan('parent', [{ text: 'PLAIN_TURN_FINISHED' }]);
        await host.prompt(parent.id, `${plain}\nReview the proposed design.`);
        await host.contains(parent.id, 'PLAIN_TURN_FINISHED');
        await host.idle(parent.id);
        const untriggered = model.requests
          .slice(before)
          .find(({ body, plan }) => body.model === 'parent' && plan);
        assert(untriggered, 'No request for plain first turn');
        assert.doesNotMatch(
          JSON.stringify(untriggered.body),
          /## Council\b|Seats:|councillor-/,
        );
        await host.request(`/api/session/${parent.id}/agent`, {
          agent: 'general',
        });
        const nonPrimary = model.plan('parent', [
          { text: 'NON_PRIMARY_TURN_FINISHED' },
        ]);
        await host.prompt(
          parent.id,
          `${nonPrimary}\nAn earlier request for a second opinion.`,
        );
        await host.contains(parent.id, 'NON_PRIMARY_TURN_FINISHED');
        await host.idle(parent.id);
        const nonPrimaryTurn = model.requests.find(
          ({ plan }) => `[HARNESS:${plan}]` === nonPrimary,
        );
        assert(nonPrimaryTurn);
        assert.doesNotMatch(
          JSON.stringify(nonPrimaryTurn.body),
          /## Council Mode/,
        );
        await host.request(`/api/session/${parent.id}/agent`, {
          agent: 'build',
        });
        const alpha = model.plan('child', [
          { text: 'COUNCIL_ALPHA_EVIDENCE', hold: 'council-alpha-ready' },
        ]);
        const beta = model.plan('child', [
          { text: 'COUNCIL_BETA_EVIDENCE', hold: 'council-beta-ready' },
        ]);
        const gamma = model.plan('child', [
          { text: 'COUNCIL_GAMMA_EVIDENCE', hold: 'council-gamma-ready' },
        ]);
        const start = model.requests.length;
        const review = model.plan('parent', [
          subagent(alpha, { agent: 'councillor-alpha' }),
          subagent(beta, { agent: 'councillor-beta' }),
          subagent(gamma, { agent: 'councillor-gamma' }),
          { text: 'COUNCIL_THREE_SEATS_LAUNCHED' },
        ]);
        await host.prompt(
          parent.id,
          `${review}\nPlease give the proposed design a three-party consensus review.`,
        );
        await host.contains(parent.id, 'COUNCIL_THREE_SEATS_LAUNCHED');
        await host.idle(parent.id);
        const requested = model.requests
          .slice(start)
          .find(({ body, plan }) => body.model === 'parent' && plan);
        assert(requested, 'No request for keyword-triggered Council');
        assert.doesNotMatch(
          JSON.stringify({
            system: requested.body.messages.filter(
              ({ role }) => role === 'system',
            ),
            tools: requested.body.tools,
          }),
          /## Council\b|Seats:|councillor-/,
        );
        for (const message of requested.body.messages)
          if (!JSON.stringify(message).includes('## Council Mode'))
            assert.doesNotMatch(JSON.stringify(message), /councillor-/);
        const requestedUser = JSON.stringify(
          requested.body.messages.filter(({ role }) => role === 'user'),
        );
        assert.equal(requestedUser.split('## Council Mode').length - 1, 1);
        const userRequests = requested.body.messages.filter(
          ({ role }) => role === 'user',
        );
        const oldRequest = userRequests.find((message) =>
          JSON.stringify(message).includes(nonPrimary),
        );
        const newRequest = userRequests.find((message) =>
          JSON.stringify(message).includes(review),
        );
        assert.deepEqual(
          oldRequest,
          nonPrimaryTurn.body.messages.find((message) =>
            JSON.stringify(message).includes(nonPrimary),
          ),
        );
        assert.match(JSON.stringify(newRequest), /## Council Mode/);
        assert.match(
          requestedUser,
          /When the conversation calls for multi-model consensus, run this procedure:/,
        );
        assert.match(
          requestedUser,
          /councillor-alpha, councillor-beta, councillor-gamma/,
        );
        assert.match(requestedUser, /\bjudge\b/);

        // All three seats are held in provider requests. Submit synthesis now
        // and release seats one at a time across native completion barriers.
        // The joined judge's first provider request is held before its read
        // tool call, so its read-only tool surface and joined bodies are
        // observable before any workspace evidence reaches the model.
        await model.wait('council-alpha-ready');
        await model.wait('council-beta-ready');
        await model.wait('council-gamma-ready');
        const seats = host.children(parent.id);
        assert.deepEqual(seats.map((seat) => seat.agent).sort(), [
          'councillor-alpha',
          'councillor-beta',
          'councillor-gamma',
        ]);
        const alphaSeat = seats.find(
          (seat) => seat.agent === 'councillor-alpha',
        );
        const betaSeat = seats.find((seat) => seat.agent === 'councillor-beta');
        const gammaSeat = seats.find(
          (seat) => seat.agent === 'councillor-gamma',
        );
        assert(alphaSeat && betaSeat && gammaSeat);

        // The joined judge must read real workspace evidence with its
        // read-only toolset; councillors never see this sentinel.
        const workspaceEvidence = 'COUNCIL_WORKSPACE_READ_SENTINEL_7F3D';
        const evidencePath = path.join(host.workspace, 'council-evidence.txt');
        await writeFile(
          evidencePath,
          `Council synthesis workspace evidence: ${workspaceEvidence}\n`,
        );
        for (const marker of [alpha, beta, gamma]) {
          const [seatRequest] = model.requests.filter(
            ({ plan }) => plan === marker.slice(9, -1),
          );
          assert(seatRequest, 'Missing councillor provider request');
          assert(
            !JSON.stringify(seatRequest.body.messages).includes(
              workspaceEvidence,
            ),
            'Councillor prompt contained the judge workspace evidence',
          );
        }

        const threeSynthesis = model.plan('child', [
          {
            tool: 'read',
            input: { path: evidencePath },
            hold: 'council-three-synthesis-ready',
          },
          { text: 'COUNCIL_THREE_SYNTHESIS_EVIDENCE' },
        ]);
        // The request log keys plans by ID, not by the `[HARNESS:<id>]`
        // marker the model sees.
        const threeSynthesisID = threeSynthesis.slice(9, -1);
        const threeOffset = model.requests.length;
        const councilThreeTurn = model.plan('parent', [
          subagent(
            `Question?\nSeats: ${seats.map((seat) => seat.id).join(', ')}\n${threeSynthesis}`,
            { agent: 'judge' },
          ),
          { text: 'COUNCIL_THREE_SYNTHESIS_LAUNCHED' },
        ]);
        await host.prompt(parent.id, councilThreeTurn);
        await poll('Council three-seat tool call submitted', async () =>
          host.events.some(
            (event) =>
              event.type === 'session.tool.called' &&
              object(event.data).sessionID === parent.id &&
              object(object(event.data).input).agent === 'judge',
          )
            ? true
            : undefined,
        );

        const assertNoThreeSynthesis = (phase: string) => {
          assert.equal(
            host.children(parent.id).filter((child) => child.agent === 'judge')
              .length,
            0,
            `${phase}: judge child created before every three seats settled`,
          );
          assert.equal(
            model.requests
              .slice(threeOffset)
              .filter(
                ({ body, plan }) =>
                  body.model === 'child' && plan === threeSynthesisID,
              ).length,
            0,
            `${phase}: three-seat synthesis provider request started early`,
          );
        };

        assertNoThreeSynthesis('zero seats settled');
        model.release('council-alpha-ready');
        await host.idle(String(alphaSeat.id));
        await poll('alpha completion notice', async () =>
          host.notices(parent.id, String(alphaSeat.id)).length === 1
            ? true
            : undefined,
        );
        assertNoThreeSynthesis('one seat settled');

        model.release('council-beta-ready');
        await host.idle(String(betaSeat.id));
        await poll('beta completion notice', async () =>
          host.notices(parent.id, String(betaSeat.id)).length === 1
            ? true
            : undefined,
        );
        assertNoThreeSynthesis('two seats settled');

        model.release('council-gamma-ready');
        await host.idle(String(gammaSeat.id));
        await poll('gamma completion notice', async () =>
          host.notices(parent.id, String(gammaSeat.id)).length === 1
            ? true
            : undefined,
        );
        for (const seat of seats)
          assert(
            !renderedText(await host.messages(String(seat.id))).includes(
              workspaceEvidence,
            ),
            `Councillor ${seat.agent} output contained the judge workspace evidence`,
          );

        await model.wait('council-three-synthesis-ready');
        const initialSynthesisRequests = model.requests
          .slice(threeOffset)
          .filter(
            ({ body, plan }) =>
              body.model === 'child' && plan === threeSynthesisID,
          );
        assert.equal(
          initialSynthesisRequests.length,
          1,
          'Three-seat Council started more than one initial synthesis request',
        );
        const request = initialSynthesisRequests[0].body;
        const text = JSON.stringify(request.messages);
        for (const value of [
          '## Seat: councillor-alpha',
          'COUNCIL_ALPHA_EVIDENCE',
          '## Seat: councillor-beta',
          'COUNCIL_BETA_EVIDENCE',
          '## Seat: councillor-gamma',
          'COUNCIL_GAMMA_EVIDENCE',
        ])
          assert(
            text.includes(value),
            `Missing three-seat synthesis context: ${value}`,
          );
        assert.doesNotMatch(text, /Seats: ses_/);
        assert(
          !text.includes(workspaceEvidence),
          'Synthesis prompt contained workspace evidence before the read',
        );
        const judgeTools = (request.tools ?? []).flatMap(
          (tool) => tool.function?.name ?? [],
        );
        for (const name of ['read', 'glob', 'grep'])
          assert(
            judgeTools.includes(name),
            `Judge synthesis request is missing read-only tool: ${name}`,
          );
        for (const name of ['shell', 'edit', 'write', 'subagent', 'question'])
          assert(
            !judgeTools.includes(name),
            `Judge synthesis request exposed denied tool: ${name}`,
          );

        const judges = host
          .children(parent.id)
          .filter((child) => child.agent === 'judge');
        assert.equal(judges.length, 1, 'Expected exactly one synthesis child');
        const [judge] = judges;
        model.release('council-three-synthesis-ready');
        await host.contains(parent.id, 'COUNCIL_THREE_SYNTHESIS_EVIDENCE');
        await host.contains(parent.id, 'COUNCIL_THREE_SYNTHESIS_LAUNCHED');
        await host.idle(parent.id);
        await host.idle(String(judge.id));
        const synthesisSteps = model.requests
          .slice(threeOffset)
          .filter(
            ({ body, plan }) =>
              body.model === 'child' && plan === threeSynthesisID,
          );
        assert(
          synthesisSteps.length >= 2,
          'Judge synthesis did not continue after the read tool call',
        );
        const initialSynthesisCalls = synthesisSteps.filter(
          ({ index }) => index === 0,
        ).length;
        assert.equal(
          initialSynthesisCalls,
          1,
          'Three-seat Council started more than one initial synthesis step',
        );
        const readFollowUp = synthesisSteps.find(({ index }) => index === 1);
        assert(
          readFollowUp,
          'Judge synthesis did not issue a follow-up request',
        );
        assert(
          readFollowUp.body.messages.some(
            (message) =>
              message.role === 'tool' &&
              JSON.stringify(message.content).includes(workspaceEvidence),
          ),
          'Judge follow-up request omitted the read tool result',
        );
        const judgeReads = toolParts(
          await host.messages(String(judge.id)),
          'read',
        );
        assert(
          judgeReads.some(
            (part) =>
              part.state?.status === 'completed' &&
              part.state.input?.path === evidencePath &&
              JSON.stringify(part.state.content).includes(workspaceEvidence),
          ),
          'Judge read tool did not complete with the workspace evidence',
        );
        assert.equal(host.notices(parent.id, String(judge.id)).length, 1);
        assert.equal(
          host.children(parent.id).filter((child) => child.agent === 'judge')
            .length,
          1,
        );
        return {
          seats: seats.length,
          alias: 'judge',
          threeSeatSynthesisHasAllBodies: true,
          historicalNonPrimaryMessageUnchanged: true,
          terminalSeatCountsWithoutSynthesis: [0, 1, 2],
          initialSynthesisRequests: initialSynthesisRequests.length,
          synthesisCalls: synthesisSteps.length,
          judgeReadToolCompleted: true,
        };
      },
    );
    await checkCase(
      results,
      'off: Council all seats terminal without usable evidence',
      async () => {
        const parent = await createParent('Council all failed');
        // Non-empty content-filter failures avoid host empty-reply recovery.
        const alphaFail = model.plan('child', [
          {
            text: 'ALPHA_FAILED',
            finish: 'content_filter',
            hold: 'council-failed-alpha',
          },
        ]);
        const betaFail = model.plan('child', [
          {
            text: 'BETA_FAILED',
            finish: 'content_filter',
            hold: 'council-failed-beta',
          },
        ]);
        const gammaFail = model.plan('child', [
          {
            text: 'GAMMA_FAILED',
            finish: 'content_filter',
            hold: 'council-failed-gamma',
          },
        ]);
        const review = model.plan('parent', [
          subagent(alphaFail, { agent: 'councillor-alpha' }),
          subagent(betaFail, { agent: 'councillor-beta' }),
          subagent(gammaFail, { agent: 'councillor-gamma' }),
          { text: 'COUNCIL_ALL_FAILED_LAUNCHED' },
        ]);
        await host.prompt(parent.id, review);
        await host.contains(parent.id, 'COUNCIL_ALL_FAILED_LAUNCHED');
        await host.idle(parent.id);
        await model.wait('council-failed-alpha');
        await model.wait('council-failed-beta');
        await model.wait('council-failed-gamma');
        const seats = host.children(parent.id);
        assert.deepEqual(seats.map((seat) => seat.agent).sort(), [
          'councillor-alpha',
          'councillor-beta',
          'councillor-gamma',
        ]);
        model.release('council-failed-alpha');
        model.release('council-failed-beta');
        model.release('council-failed-gamma');
        for (const seat of seats) {
          await host.idle(String(seat.id));
          assert.equal(
            (await host.request<Session>(`/api/session/${seat.id}`)).outcome,
            'failed',
            `Unexpected terminal outcome for ${seat.agent}`,
          );
          await poll(`unusable seat ${seat.id} completion notice`, async () =>
            host.notices(parent.id, String(seat.id)).length === 1
              ? true
              : undefined,
          );
        }

        // Every seat is terminal but unusable: the native join must refuse
        // before the host ever creates the synthesis judge child.
        const offset = model.requests.length;
        const synthesis = model.plan('child', [
          { text: 'COUNCIL_ALL_FAILED_SYNTHESIS_EVIDENCE' },
        ]);
        const councilTurn = model.plan('parent', [
          subagent(
            `Question?\nSeats: ${seats.map((seat) => seat.id).join(', ')}\n${synthesis}`,
            { agent: 'judge' },
          ),
          { text: 'COUNCIL_ALL_FAILED_SYNTHESIS_REFUSED' },
        ]);
        await host.prompt(parent.id, councilTurn);
        await host.contains(parent.id, 'COUNCIL_ALL_FAILED_SYNTHESIS_REFUSED');
        await host.idle(parent.id);
        const decision = toolParts(
          await host.messages(parent.id),
          'subagent',
        ).at(-1);
        assert.equal(decision?.state?.status, 'error');
        assert.match(
          JSON.stringify(decision?.state?.error),
          /No Council seat produced a usable final reply/,
        );
        assert.equal(
          host.children(parent.id).filter((child) => child.agent === 'judge')
            .length,
          0,
          'Judge child was created despite every seat failing',
        );
        assert.equal(
          model.requests
            .slice(offset)
            .filter(
              ({ body, plan }) =>
                body.model === 'child' && plan === synthesis.slice(9, -1),
            ).length,
          0,
          'Synthesis model request was sent despite failed seat results',
        );
        return {
          seats: seats.length,
          failedSeats: 3,
          emptySeats: 0,
          judgeChildren: 0,
          synthesisCalls: 0,
        };
      },
    );
    await checkCase(
      results,
      'off: Council mixed terminal seats synthesize once with usable and no-response sections',
      async () => {
        const parent = await createParent('Council mixed');
        const alpha = model.plan('child', [
          { text: 'COUNCIL_MIXED_ALPHA_EVIDENCE', hold: 'council-mixed-alpha' },
        ]);
        const betaFail = model.plan('child', [
          {
            text: 'COUNCIL_MIXED_BETA_FAILED',
            finish: 'content_filter',
            hold: 'council-mixed-beta',
          },
        ]);
        const review = model.plan('parent', [
          subagent(alpha, { agent: 'councillor-alpha' }),
          subagent(betaFail, { agent: 'councillor-beta' }),
          { text: 'COUNCIL_MIXED_LAUNCHED' },
        ]);
        await host.prompt(parent.id, review);
        await host.contains(parent.id, 'COUNCIL_MIXED_LAUNCHED');
        await host.idle(parent.id);
        await model.wait('council-mixed-alpha');
        await model.wait('council-mixed-beta');
        const seats = host.children(parent.id);
        assert.deepEqual(seats.map((seat) => seat.agent).sort(), [
          'councillor-alpha',
          'councillor-beta',
        ]);
        model.release('council-mixed-alpha');
        model.release('council-mixed-beta');
        for (const seat of seats) {
          await host.idle(String(seat.id));
          assert.equal(
            (await host.request<Session>(`/api/session/${seat.id}`)).outcome,
            seat.agent === 'councillor-beta' ? 'failed' : 'succeeded',
            `Unexpected terminal outcome for ${seat.agent}`,
          );
          await poll(`mixed seat ${seat.id} completion notice`, async () =>
            host.notices(parent.id, String(seat.id)).length === 1
              ? true
              : undefined,
          );
        }

        const synthesis = model.plan('child', [
          {
            text: 'COUNCIL_MIXED_SYNTHESIS_EVIDENCE',
            hold: 'council-mixed-synthesis-ready',
          },
        ]);
        const synthesisID = synthesis.slice(9, -1);
        const offset = model.requests.length;
        const councilTurn = model.plan('parent', [
          subagent(
            `Question?\nSeats: ${seats.map((seat) => seat.id).join(', ')}\n${synthesis}`,
            { agent: 'judge' },
          ),
          { text: 'COUNCIL_MIXED_SYNTHESIS_LAUNCHED' },
        ]);
        await host.prompt(parent.id, councilTurn);
        await poll('Council mixed judge call submitted', async () =>
          host.events.some(
            (event) =>
              event.type === 'session.tool.called' &&
              object(event.data).sessionID === parent.id &&
              object(object(event.data).input).agent === 'judge',
          )
            ? true
            : undefined,
        );
        await model.wait('council-mixed-synthesis-ready');
        const synthesisRequests = model.requests
          .slice(offset)
          .filter(
            ({ body, plan }) => body.model === 'child' && plan === synthesisID,
          );
        assert.equal(
          synthesisRequests.length,
          1,
          'Mixed Council synthesized more than once',
        );
        const text = JSON.stringify(synthesisRequests[0].body.messages);
        for (const value of [
          '## Seat: councillor-alpha',
          'COUNCIL_MIXED_ALPHA_EVIDENCE',
          '## Seat: councillor-beta',
          '[no response — failed]',
        ])
          assert(
            text.includes(value),
            `Missing mixed synthesis context: ${value}`,
          );
        assert.doesNotMatch(text, /Seats: ses_/);
        const judge = host
          .children(parent.id)
          .find((child) => child.agent === 'judge');
        assert(judge);
        model.release('council-mixed-synthesis-ready');
        await host.contains(parent.id, 'COUNCIL_MIXED_SYNTHESIS_EVIDENCE');
        await host.contains(parent.id, 'COUNCIL_MIXED_SYNTHESIS_LAUNCHED');
        await host.idle(parent.id);
        assert.equal(
          model.requests
            .slice(offset)
            .filter(
              ({ body, plan }) =>
                body.model === 'child' && plan === synthesisID,
            ).length,
          1,
        );
        assert.equal(host.notices(parent.id, String(judge.id)).length, 1);
        return {
          mixedSeats: seats.length,
          synthesisCalls: synthesisRequests.length,
        };
      },
    );
    await checkCase(
      results,
      'off: parent interrupt while the native Council join is pending',
      async () => {
        const parent = await createParent('Council interrupt pending');
        const alpha = model.plan('child', [
          { text: 'INTERRUPT_ALPHA_EVIDENCE', hold: 'council-interrupt-alpha' },
        ]);
        const review = model.plan('parent', [
          subagent(alpha, { agent: 'councillor-alpha' }),
          { text: 'COUNCIL_INTERRUPT_LAUNCHED' },
        ]);
        const interruptOffset = model.requests.length;
        await host.prompt(parent.id, review);
        await host.contains(parent.id, 'COUNCIL_INTERRUPT_LAUNCHED');
        await host.idle(parent.id);
        await model.wait('council-interrupt-alpha');
        const [alphaSeat] = host.children(parent.id);
        assert(alphaSeat, 'Missing held seat child');
        assert.equal(alphaSeat.agent, 'councillor-alpha');

        const pendingSynthesis = model.plan('child', [
          { text: 'COUNCIL_INTERRUPT_SYNTHESIS_EVIDENCE' },
        ]);
        const pendingTurn = model.plan('parent', [
          subagent(`Question?\nSeats: ${alphaSeat.id}\n${pendingSynthesis}`, {
            agent: 'judge',
          }),
          { text: 'COUNCIL_PENDING_SYNTHESIS_LAUNCHED' },
        ]);
        // The join waits on the held seat; interrupt the parent execution
        // while the judge call is still pending, then let the seat finish.
        await host.prompt(parent.id, pendingTurn);
        await poll('Council pending judge call submitted', async () =>
          host.events.some(
            (event) =>
              event.type === 'session.tool.called' &&
              object(event.data).sessionID === parent.id &&
              object(object(event.data).input).agent === 'judge',
          )
            ? true
            : undefined,
        );
        const interrupted = await host.request<{ interrupted: boolean }>(
          `/api/session/${parent.id}/interrupt`,
          {},
          'POST',
        );
        assert.equal(interrupted.interrupted, true, 'Parent was not active');
        await host.idle(parent.id);
        assert.equal(
          (await host.request<Session>(`/api/session/${parent.id}`)).outcome,
          'interrupted',
        );
        assert(
          (await host.request<RecordValue>('/api/session/active'))[
            String(alphaSeat.id)
          ],
          'Parent interruption cancelled the held seat child',
        );
        const noSynthesis = () =>
          model.requests
            .slice(interruptOffset)
            .filter(
              ({ body, plan }) =>
                body.model === 'child' &&
                plan === pendingSynthesis.slice(9, -1),
            ).length;
        assert.equal(
          host.children(parent.id).filter((child) => child.agent === 'judge')
            .length,
          0,
          'Judge child was created despite the parent interrupt',
        );
        assert.equal(noSynthesis(), 0, 'Synthesis request raced the interrupt');

        // The seat child must finish on its own; the driver only releases it.
        model.release('council-interrupt-alpha');
        await host.contains(String(alphaSeat.id), 'INTERRUPT_ALPHA_EVIDENCE');
        await host.idle(String(alphaSeat.id));
        assert.equal(
          (await host.request<Session>(`/api/session/${alphaSeat.id}`)).outcome,
          'succeeded',
        );
        await poll('interrupted parent seat completion notice', async () =>
          host.notices(parent.id, String(alphaSeat.id)).length === 1
            ? true
            : undefined,
        );
        await host.idle(parent.id);
        assert.equal(
          host.children(parent.id).filter((child) => child.agent === 'judge')
            .length,
          0,
          'Judge child was created after the parent was cancelled',
        );
        assert.equal(
          noSynthesis(),
          0,
          'Synthesis request ran after the interrupt',
        );
        return {
          parentInterrupted: true,
          seatOutcome: 'succeeded',
          judgeChildren: 0,
          synthesisCalls: 0,
        };
      },
    );
    await checkCase(
      results,
      'off: native Council join synthesizes a verified compacted seat reply',
      async () => {
        const parent = await createParent('Council compacted seat');
        const seatFile = path.join(
          host.workspace,
          'council-compacted-seat.txt',
        );
        await writeFile(seatFile, 'Compaction fixture evidence\n');
        // The first provider step is held so compaction can be queued while
        // the seat is active. The second step is held so the harness can prove
        // the original prompt left context before returning the good answer.
        const seat = model.plan('child', [
          {
            tool: 'read',
            input: { path: seatFile },
            hold: 'council-compacted-seat-first',
          },
          {
            text: 'GOOD_FINAL_ANSWER',
            hold: 'council-compacted-seat-second',
          },
        ]);
        const seatPlanID = seat.slice(9, -1);
        const synthesis = model.plan('child', [
          { text: 'COUNCIL_COMPACTED_SEAT_SYNTHESIS' },
        ]);
        const launch = model.plan('parent', [
          subagent(
            `${seat}\n${COMPACTED_SEAT_FIXTURE}: read the seat evidence.`,
            { agent: 'councillor-alpha' },
          ),
          { text: 'SEATED_COMPACTION_LAUNCHED' },
        ]);
        await host.prompt(parent.id, launch);
        await host.contains(parent.id, 'SEATED_COMPACTION_LAUNCHED');
        await host.idle(parent.id);
        const seatID = await host.child(parent.id);
        assert(seatID.length > 0, 'Missing held seat child');
        await model.wait('council-compacted-seat-first');
        const activeWhileHeld = await host.request<RecordValue>(
          '/api/session/active',
        );
        assert(activeWhileHeld[seatID], 'Seat was not active while held');
        // Queue the real host compaction while the seat is active; it must be
        // admitted and run between child steps rather than after the answer.
        const compactionRequest = await host.request<RecordValue>(
          `/api/session/${seatID}/compact`,
          {},
        );
        assert.equal(
          compactionRequest.type,
          'compaction',
          'Compaction request was not admitted',
        );
        model.release('council-compacted-seat-first');
        await model.waitConsumed(seatPlanID, 1);
        await model.wait('council-compacted-seat-second');

        const beforeAnswer = await host.messages(seatID);
        const beforeTypes = beforeAnswer.map((message) => message.type);
        const compactionMessage = beforeAnswer.find(
          (message) => message.type === 'compaction',
        );
        assert(
          !beforeTypes.includes('user'),
          `Original prompt survived compaction before the answer: ${JSON.stringify(beforeTypes)}`,
        );
        assert.equal(
          compactionMessage?.status,
          'completed',
          'Compaction was not completed before the post-compaction answer',
        );
        assert(
          compactionMessage?.summary?.includes(`[HARNESS:${seatPlanID}]`),
          'Compaction summary lost the scripted marker',
        );
        assert(
          !renderedText(beforeAnswer).includes('GOOD_FINAL_ANSWER'),
          'Final answer was already present before its held step returned',
        );
        // The plugin transcript is session.context, not the raw message list;
        // one raw page still shows the original user input and its timestamp.
        const rawUserPage = await host.request<RecordValue[]>(
          `/api/session/${seatID}/message?type=user&limit=1&order=desc`,
        );
        assert(
          Array.isArray(rawUserPage) && rawUserPage.length === 1,
          'Expected exactly one raw user page entry',
        );
        const rawFirst = object(rawUserPage[0]);
        assert.equal(rawFirst.type, 'user');
        assert(
          String(rawFirst.text ?? '').includes(COMPACTED_SEAT_FIXTURE),
          'Raw user page lost the original fixture prompt',
        );
        const rawCreatedAt = Number(object(rawFirst.time).created);
        assert(
          Number.isFinite(rawCreatedAt),
          'Raw user input has no creation timestamp',
        );
        const compactionEnded = await poll('seat compaction ended', async () =>
          host.events.find(
            (event) =>
              event.type === 'session.compaction.ended' &&
              object(event.data).sessionID === seatID,
          ),
        );
        assert.equal(compactionEnded.type, 'session.compaction.ended');
        const compactionCreatedAt = Number(
          object(compactionEnded).created ?? 0,
        );
        if (compactionCreatedAt > 0)
          assert(
            rawCreatedAt < compactionCreatedAt,
            'Original prompt is not older than the compaction cutoff',
          );
        // The provider request that carries the good answer contains the
        // summary marker, not the original fixture prompt.
        const secondStep = model.requests.find(
          (request) => request.plan === seatPlanID && request.index === 1,
        );
        assert(secondStep, 'Missing post-compaction provider step');
        const secondText = JSON.stringify(secondStep.body.messages);
        assert(
          secondText.includes(`[HARNESS:${seatPlanID}]`),
          'Post-compaction step lost its scripted marker',
        );
        assert(
          !secondText.includes(COMPACTED_SEAT_FIXTURE),
          'Post-compaction step still carried the original prompt marker',
        );
        const firstStepIndex = model.requests.findIndex(
          (request) => request.plan === seatPlanID && request.index === 0,
        );
        const compactionModelIndex = model.requests.findIndex(
          (request) =>
            !request.plan &&
            JSON.stringify(request.body.messages).includes(
              COMPACTED_SEAT_FIXTURE,
            ),
        );
        const secondStepIndex = model.requests.findIndex(
          (request) => request.plan === seatPlanID && request.index === 1,
        );
        assert(
          firstStepIndex >= 0 &&
            compactionModelIndex > firstStepIndex &&
            secondStepIndex > compactionModelIndex,
          'Compaction request did not run between the child steps',
        );

        model.release('council-compacted-seat-second');
        await host.contains(seatID, 'GOOD_FINAL_ANSWER');
        await host.idle(seatID);
        const seatInfo = await host.request<Session>(`/api/session/${seatID}`);
        assert.equal(
          seatInfo.outcome,
          'succeeded',
          'Compacted seat did not succeed',
        );
        assert(
          typeof seatInfo.time?.busy === 'number' &&
            typeof seatInfo.time?.idle === 'number',
          'Seat host busy/idle timestamps missing',
        );
        await poll('compacted seat completion notice', async () =>
          host.notices(parent.id, seatID).length === 1 ? true : undefined,
        );
        await host.idle(parent.id);

        const contextMessages = await host.messages(seatID);
        const contextTypes = contextMessages.map((message) => message.type);
        assert(
          !contextTypes.includes('user'),
          `Original prompt survived compaction: ${JSON.stringify(contextTypes)}`,
        );
        assert(
          renderedText(contextMessages).includes('GOOD_FINAL_ANSWER'),
          'Compacted seat did not produce its final answer',
        );

        // The join may use the completed compacted terminal only after its
        // evidence and post-read host confirmation prove the closed snapshot.
        const judgeOffset = model.requests.length;
        await host.runTools(
          parent.id,
          [
            subagent(`Question?\nSeats: ${seatID}\n${synthesis}`, {
              agent: 'judge',
            }),
          ],
          'COUNCIL_COMPACTED_SEAT_SYNTHESIS_COMPLETE',
        );
        const judge = await poll('compacted-seat judge child', async () =>
          host.children(parent.id).find((child) => child.agent === 'judge'),
        );
        await host.contains(
          String(judge.id),
          'COUNCIL_COMPACTED_SEAT_SYNTHESIS',
        );
        await host.idle(String(judge.id));
        const judgeChildren = host
          .children(parent.id)
          .filter((child) => child.agent === 'judge');
        assert.equal(
          judgeChildren.length,
          1,
          'Expected exactly one judge child',
        );
        const synthesisRequests = model.requests
          .slice(judgeOffset)
          .filter(({ plan }) => plan === synthesis.slice(9, -1));
        assert.equal(
          synthesisRequests.length,
          1,
          'Expected exactly one synthesis provider request',
        );
        const synthesisText = JSON.stringify(
          synthesisRequests[0].body.messages,
        );
        assert(
          synthesisText.includes('GOOD_FINAL_ANSWER'),
          'Council synthesis omitted the verified compacted seat reply',
        );
        const parentMessages = await host.messages(parent.id);
        const lastSubagent = toolParts(parentMessages, 'subagent').at(-1);
        assert.equal(lastSubagent?.state?.status, 'completed');
        const councilError = lastSubagent?.state?.error;
        assert.equal(councilError, undefined);
        const judgeToolCalls = host.events.filter(
          (event) =>
            event.type === 'session.tool.called' &&
            object(event.data).sessionID === parent.id &&
            object(object(event.data).input).agent === 'judge',
        );
        assert.equal(judgeToolCalls.length, 1);
        const nativeEvents = host.events.filter(
          (event) =>
            object(event.data).sessionID === seatID ||
            (event.type === 'session.tool.called' &&
              object(event.data).sessionID === parent.id),
        );
        const receipt = {
          seatID,
          seatOutcome: seatInfo.outcome,
          seatTaskTimestamps: seatInfo.time,
          seatAnswer: 'GOOD_FINAL_ANSWER',
          contextTypes,
          beforeAnswerTypes: beforeTypes,
          rawUserPage,
          rawUserCreatedAt: rawCreatedAt,
          compactionCreatedAt,
          compactionRequest,
          compactionEvent: compactionEnded,
          compactionMessage: {
            id: compactionMessage?.id,
            status: compactionMessage?.status,
            summaryHasPlanMarker:
              compactionMessage?.summary?.includes(`[HARNESS:${seatPlanID}]`) ??
              false,
          },
          providerOrder: {
            firstStepIndex,
            compactionModelIndex,
            secondStepIndex,
          },
          judgeChildren: judgeChildren.length,
          judgeToolCalls: judgeToolCalls.length,
          synthesisCalls: synthesisRequests.length,
          synthesisIncludesVerifiedSeatAnswer:
            synthesisText.includes('GOOD_FINAL_ANSWER'),
          councilError,
          nativeEvents,
          repro:
            'verified compacted terminal accepted without treating summary as original input',
        };
        await writeFile(
          path.join(host.root, 'council-compacted-seat.json'),
          JSON.stringify(receipt, null, 2),
        );
        return receipt;
      },
    );
    await checkCase(
      results,
      'off: batched native inputs preserve the Council prefix on replay',
      async () => {
        const parent = await createParent('Council batched input');
        const trigger = 'Get a second opinion on this design.';
        await host.prompt(parent.id, trigger, {
          delivery: 'steer',
          resume: false,
        });
        const start = model.requests.length;
        const first = model.plan('parent', [{ text: 'COUNCIL_BATCH_FIRST' }]);
        await host.prompt(parent.id, `${first}\nInclude this follow-up.`, {
          delivery: 'steer',
        });
        await host.contains(parent.id, 'COUNCIL_BATCH_FIRST');
        await host.idle(parent.id);
        const initial = model.requests
          .slice(start)
          .find(({ plan }) => `[HARNESS:${plan}]` === first);
        assert(initial);
        const input = initial.body.messages.filter(
          ({ role }) => role === 'user',
        );
        assert.equal(input.length, 2);
        assert.match(JSON.stringify(input[0]), /## Council Mode/);
        assert.doesNotMatch(JSON.stringify(input[1]), /## Council Mode/);

        const next = model.plan('parent', [{ text: 'COUNCIL_BATCH_REPLAYED' }]);
        await host.prompt(parent.id, `${next}\nProceed.`);
        await host.contains(parent.id, 'COUNCIL_BATCH_REPLAYED');
        await host.idle(parent.id);
        const replay = model.requests
          .slice(start)
          .find(({ plan }) => `[HARNESS:${plan}]` === next);
        assert(replay);
        assert.deepEqual(
          replay.body.messages
            .filter(({ role }) => role === 'user')
            .slice(0, 2),
          input,
        );
        return { promotedUserMessages: input.length, prefixUnchanged: true };
      },
    );
    await checkCase(
      results,
      'off: auto attachment relay and Observer native image read',
      async () => {
        const parent = await createParent('Observer without task tools');
        // Valid 64x64 PNG, independent of any cloned source checkout.
        const image =
          'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAATUlEQVR42u3PQQkAAAgAseuf0TBG8C0MVmBNvZaAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAwGUBYffAxH86nSMAAAAASUVORK5CYII=';
        const marker = model.plan('parent', [
          { text: 'OBSERVER_ATTACHMENT_ADMITTED' },
        ]);
        const offset = model.requests.length;
        await host.prompt(parent.id, marker, {
          files: [{ name: 'relay.png', uri: `data:image/png;base64,${image}` }],
        });
        await host.contains(parent.id, 'OBSERVER_ATTACHMENT_ADMITTED');
        await host.idle(parent.id);
        const parentRequest = model.requests
          .slice(offset)
          .find((entry) => entry.body.model === 'parent')?.body;
        assert(parentRequest);
        const text = JSON.stringify(parentRequest.messages);
        assert(text.includes('Delegate to @observer'));
        assert(!text.includes('data:image/'));
        assert(
          !(parentRequest.tools ?? []).some((tool) =>
            tool.function?.name?.startsWith('task_'),
          ),
        );
        const directory = path.join(
          host.workspace,
          '.opencode',
          'images',
          parent.id,
        );
        const files = await readdir(directory);
        assert.equal(files.length, 1);
        const file = path.join(directory, files[0]);
        const observe = model.plan('child', [
          { tool: 'read', input: { path: file } },
          { text: 'OBSERVER_IMAGE_READ_EVIDENCE' },
        ]);
        const childOffset = model.requests.length;
        await host.runTools(
          parent.id,
          [subagent(`${observe}\nRead ${file}`, { agent: 'observer' })],
          'OBSERVER_LAUNCHED',
        );
        await host.contains(parent.id, 'OBSERVER_IMAGE_READ_EVIDENCE');
        await host.idle(parent.id);
        const requests = model.requests
          .slice(childOffset)
          .filter((entry) => entry.body.model === 'child');
        assert(requests.length >= 2);
        const tools = (requests[0].body.tools ?? []).map(
          (tool) => tool.function?.name,
        );
        assert(tools.includes('read'));
        assert(
          !tools.some(
            (name) =>
              ['edit', 'write', 'shell', 'execute'].includes(name ?? '') ||
              name?.startsWith('task_'),
          ),
        );
        assert.match(
          JSON.stringify(requests[1].body.messages),
          /data:image\/png;base64,/,
        );
        const child = host
          .children(parent.id)
          .find((entry) => entry.agent === 'observer');
        assert(child);
        assert.equal(host.notices(parent.id, String(child.id)).length, 1);
        return { attachmentRelayed: true, imageInObserverRequest: true, tools };
      },
    );
    const [major, minor] = HOST_VERSION.split('.').map(Number);
    if (major > 2 || (major === 2 && minor >= 6)) {
      await checkCase(
        results,
        'off: OpenCode 2.6 default depth allows native Explorer to delegate Observer',
        async () => {
          const parent = await createParent('Observer at native depth two');
          const file = path.join(host.workspace, 'observer-depth.png');
          await writeFile(
            file,
            await Bun.file(path.join(REPO, 'img/ping.png')).bytes(),
          );
          const observerPlan = model.plan('child', [
            { tool: 'read', input: { path: file } },
            { text: 'NESTED_OBSERVER_READ_COMPLETE' },
          ]);
          const explorerPlan = model.plan('child', [
            {
              tool: 'subagent',
              input: {
                agent: 'observer',
                description: 'Read image evidence',
                prompt: `${observerPlan}\nRead ${file} and report visible text.`,
              },
            },
            { text: 'NESTED_EXPLORER_COMPLETE' },
          ]);
          assert(
            !Object.hasOwn(nativeConfig, 'experimental'),
            'The 2.6 depth case must use host defaults, not a depth override',
          );
          const requestOffset = model.requests.length;
          await host.runTools(
            parent.id,
            [
              subagent(
                `${explorerPlan}\nDelegate reading ${file} to Observer.`,
                { agent: 'explorer' },
              ),
            ],
            'NESTED_OBSERVER_DELIVERY_COMPLETE',
          );
          const explorer = await poll('native Explorer child', async () =>
            host
              .children(parent.id)
              .find((entry) => entry.agent === 'explorer'),
          );
          const observer = await poll('nested Observer child', async () =>
            host
              .children(String(explorer.id))
              .find((entry) => entry.agent === 'observer'),
          );
          await host.contains(
            String(observer.id),
            'NESTED_OBSERVER_READ_COMPLETE',
          );
          await host.idle(String(observer.id));
          await host.contains(String(explorer.id), 'NESTED_EXPLORER_COMPLETE');
          await host.idle(String(explorer.id));
          const requests = model.requests.slice(requestOffset);
          const observerRequest = requests.find(
            ({ plan, index }) =>
              plan === observerPlan.slice(9, -1) && index === 1,
          );
          assert(observerRequest, 'Observer did not continue after its read');
          assert.match(
            JSON.stringify(observerRequest.body.messages),
            /data:image\/png;base64,/,
            'Native Observer read did not attach the PNG to its model request',
          );
          const explorerTools = requests.find(
            ({ plan, index }) =>
              plan === explorerPlan.slice(9, -1) && index === 0,
          )?.body.tools;
          assert(
            explorerTools?.some((tool) => tool.function?.name === 'subagent'),
            'Explorer did not receive the native subagent tool',
          );
          const observerTools = requests.find(
            ({ plan, index }) =>
              plan === observerPlan.slice(9, -1) && index === 0,
          )?.body.tools;
          assert(
            observerTools?.some((tool) => tool.function?.name === 'read') &&
              !observerTools.some((tool) => tool.function?.name === 'subagent'),
            'Observer must read images without gaining nested dispatch',
          );
          return {
            parentAgent: 'build',
            childAgents: ['explorer', 'observer'],
            depthOverride: false,
            observerReadsImage: true,
            observerCanDelegate: false,
          };
        },
      );
    }
  } finally {
    await host.stop();
  }
}

async function retainedNativeExplore(
  root: string,
  installed: string,
  model: Model,
  results: Evidence[],
) {
  const host = new Host(root, model);
  const base = pluginConfig('off');
  const slimModels = ['capture/child', 'capture/backup'];
  const slimTemperature = 0.37;
  await host.configure(installed, 'off', {
    ...base,
    replaceBuiltinSubagents: false,
    sessionPresetRouting: true,
    fallback: { enabled: true },
    disabled_hooks: base.disabled_hooks.filter(
      (name) => name !== 'foreground-fallback',
    ),
    agents: {
      explorer: {
        model: slimModels,
        temperature: slimTemperature,
      },
    },
  });
  await writeFile(
    path.join(host.env.OPENCODE_CONFIG_DIR as string, 'opencode.json'),
    JSON.stringify({
      ...hostConfig(installed, model),
      agents: { explore: { model: 'capture/parent' } },
    }),
  );
  try {
    await host.start();
    await checkCase(
      results,
      'off with preset routing: retained native Explore is isolated from Slim explorer',
      async () => {
        const agents = await poll('finalized mixed agent catalog', async () => {
          const list = await host.request<Array<{ id: string }>>('/api/agent');
          return list.some((entry) => entry.id === 'explorer')
            ? list
            : undefined;
        });
        // Explore has a host config entry; undeclared General makes the
        // replacement opt-out observable independently of that declaration.
        for (const id of ['explore', 'general'])
          assert(
            agents.some((entry) => entry.id === id),
            `Missing native ${id}`,
          );

        const parent = await host.create('Native Explore and Slim explorer');
        const run = async (
          round: string,
          target: { agent: 'explore' | 'explorer'; sessionID?: string },
          expectedModel: string,
        ) => {
          const text = `EXPLORE_ISOLATION_${round}_DONE`;
          // The existing DSL keys plans by model family. Accept either prefix
          // here so a misrouted request fails on its actual model, not a timeout.
          const markers = (['parent', 'child'] as const).map((role) =>
            model.plan(role, [{ text }]),
          );
          const planIDs = markers.map((marker) => marker.slice(9, -1));
          const messages = await host.runTools(
            parent.id,
            [subagent(markers.join('\n'), target)],
            `EXPLORE_ISOLATION_${round}_LAUNCHED`,
          );
          const launch = toolParts(messages, 'subagent').at(-1)?.state;
          assert.equal(
            launch?.status,
            'completed',
            `${round}: ${JSON.stringify(launch)}`,
          );
          const childID = launch?.metadata?.sessionID;
          assert(typeof childID === 'string', `${round}: missing child ID`);
          if (target.sessionID) assert.equal(childID, target.sessionID, round);
          await host.contains(childID, text);
          await host.contains(parent.id, text);
          await host.idle(childID);
          await host.idle(parent.id);

          const requests = model.requests.filter(
            (entry) => entry.plan && planIDs.includes(entry.plan),
          );
          const temperature =
            target.agent === 'explorer' ? slimTemperature : undefined;
          assert.deepEqual(
            requests.map(({ body }) => ({
              model: body.model,
              temperature: body.temperature,
            })),
            [{ model: expectedModel, temperature }],
            `${round}: wrong request model or temperature`,
          );
          const persisted = host
            .children(parent.id)
            .find((row) => row.id === childID);
          assert.equal(
            persisted?.agent,
            target.agent,
            `${round}: wrong stored agent`,
          );
          const stored = await host.request<Session>(`/api/session/${childID}`);
          assert.equal(stored.model?.providerID, 'capture', round);
          assert.equal(stored.model?.id, expectedModel, round);
          return {
            childID,
            agent: target.agent,
            model: requests[0].body.model,
            temperature: requests[0].body.temperature ?? null,
          };
        };

        const native = await run('NATIVE', { agent: 'explore' }, 'parent');
        // A same-agent continuation keeps the current native pin, even when
        // it differs from the agent's configured capture/parent model.
        await host.request(`/api/session/${native.childID}/model`, {
          model: { providerID: 'capture', id: 'backup2' },
        });
        const resumed = await run(
          'RESUMED',
          { agent: 'explore', sessionID: native.childID },
          'backup2',
        );
        const slim = await run('SLIM', { agent: 'explorer' }, 'child');
        assert.notEqual(slim.childID, native.childID);
        const presetRows = (id: string) =>
          host.rows(
            'select value from kv where key = ?',
            `${PLUGIN_KV_NAMESPACE}session-preset/v1/${id}`,
          );
        assert.equal(
          presetRows(native.childID).length,
          0,
          'Native Explore acquired a Slim preset bundle',
        );
        const [slimBinding] = presetRows(slim.childID);
        assert(slimBinding, 'Slim explorer lost its preset binding');
        const slimRecord =
          typeof slimBinding.value === 'string'
            ? object(JSON.parse(slimBinding.value))
            : object(slimBinding.value);
        const bundle = object(slimRecord.bundle);
        assert.equal(bundle.fallbackEnabled, true);
        const slimChain = object(bundle.chains).explorer;
        assert.deepEqual(
          slimChain,
          slimModels.map((id) => ({ id })),
        );

        // A different target on the same ID takes its native configured model.
        const switched = await run(
          'SWITCHED',
          { agent: 'explore', sessionID: slim.childID },
          'parent',
        );
        assert.equal(host.children(parent.id).length, 2);
        return {
          native,
          resumed,
          slim,
          switched,
          nativePresetBinding: false,
          slimChain,
        };
      },
    );
  } finally {
    await host.stop();
  }
}

async function restartRunning(host: Host, results: Evidence[]) {
  const model = host.model;
  await checkCase(
    results,
    'restart: registered managed service resumes running native child from same DB',
    async () => {
      const parent = await host.create('Crash recovery');
      const child = model.plan('child', [
        { text: 'KILLED_STREAM_MUST_NOT_FINISH', hold: 'restart:running' },
        { text: 'NATIVE_CHILD_RECOVERED_AFTER_RESTART' },
      ]);
      await host.runTools(parent.id, [subagent(child)], 'RESTART_PARENT_IDLE');
      const target = await host.child(parent.id);
      await model.wait('restart:running');
      const persisted = host.rows(
        'select notification_id, id, status, recovery from job where id = ?',
        target,
      );
      assert.equal(
        persisted.length,
        1,
        'Native background job was not persisted',
      );
      assert.equal(persisted[0].status, 'running');
      await writeFile(
        path.join(host.root, 'restart-before.json'),
        JSON.stringify(persisted, null, 2),
      );
      await host.stop('SIGKILL');
      model.release('restart:running');
      await host.start();
      await host.contains(target, 'NATIVE_CHILD_RECOVERED_AFTER_RESTART');
      await host.contains(parent.id, 'NATIVE_CHILD_RECOVERED_AFTER_RESTART');
      await host.idle(parent.id);
      assert.equal(host.children(parent.id).length, 1);
      const notices = host.notices(parent.id, target);
      assert.equal(
        notices.length,
        1,
        'Unexpected recovery completion count in this run',
      );
      await poll(
        'host removes delivered background notification marker',
        async () =>
          host.rows('select notification_id from job where id = ?', target)
            .length === 0
            ? true
            : undefined,
      );
      return {
        parentID: parent.id,
        childID: target,
        db: host.dbPath,
        registeredService: true,
        samePersistentDatabase: true,
        recovery: 'Host startup sweep only',
        caveat:
          'Observed one successful recovery; host recovery is at-least-once and may repeat external side effects.',
      };
    },
  );
}

async function refusalFallback(
  root: string,
  installed: string,
  model: Model,
  results: Evidence[],
) {
  const host = new Host(root, model);
  await host.configure(installed, 'native', refusalConfig());
  try {
    await host.start();
    const parent = await host.create('refusal chain');
    await checkCase(
      results,
      'native: two consecutive refusals continue once and the host delivers the result once',
      async () => {
        const requestOffset = model.requests.length;
        // Hold the parent inside its second model call so every child period
        // and every parent admission stays observable without a step boundary.
        const marker = model.plan('parent', [
          subagent('REFUSAL_CHILD_PROMPT'),
          { text: 'REFUSAL_PARENT_HELD', hold: 'refusal:parent' },
        ]);
        await host.prompt(parent.id, marker);
        await model.wait('refusal:parent');
        const childID = await host.child(parent.id);
        await host.contains(childID, 'CHILD_FALLBACK_DONE');
        await host.idle(childID);
        // Each refusal continued exactly once: one request per chain model.
        // A 2.5.0 content-filter retry re-sends the original request instead
        // of a synthetic continuation, so model identity carries the chain.
        const chain = model.requests
          .slice(requestOffset)
          .filter(
            (request) =>
              ['child', 'backup', 'backup2'].includes(request.body.model) &&
              JSON.stringify(request.body.messages).includes(
                'REFUSAL_CHILD_PROMPT',
              ),
          );
        for (const id of ['child', 'backup', 'backup2'])
          assert.equal(
            chain.filter((request) => request.body.model === id).length,
            1,
            `${id} was not continued exactly once`,
          );
        // Zero-output retries in 2.5.0 retain the assistant and publish a
        // retry event, not a failed step. Count the native refusal evidence
        // in either form; duplicate events still fail the exact-count check.
        const refusals = host.events.filter((event) => {
          const props = object(event.data);
          return (
            props.sessionID === childID &&
            ((event.type === 'session.step.failed' &&
              props.finish === 'content-filter') ||
              (event.type === 'session.retry.scheduled' &&
                object(props.error).type === 'provider.content-filter'))
          );
        });
        assert.equal(
          refusals.length,
          2,
          'Expected exactly two consecutive content-filter refusals',
        );
        // The host owns the completion notice: exactly one parent admission
        // carries the finished text and it carries host subagent metadata.
        await poll('host refusal completion admission', async () =>
          host.inboxAdmissions(parent.id, 'CHILD_FALLBACK_DONE').length >= 1
            ? true
            : undefined,
        );
        const admissions = host.inboxAdmissions(
          parent.id,
          'CHILD_FALLBACK_DONE',
        );
        assert.equal(
          admissions.length,
          1,
          'Slim duplicated the host completion notice',
        );
        const admission = object(object(admissions[0].data).item);
        assert.equal(admission.type, 'synthetic');
        assert.equal(admission.delivery, 'steer');
        const admissionMetadata = object(object(admission.payload).metadata);
        assert.equal(admissionMetadata.source, 'subagent');
        assert.equal(admissionMetadata.childID, childID);
        assert.equal(admissionMetadata.state, 'completed');
        const queued = (await host.inbox(parent.id)).filter((item) =>
          String(item.payload.text ?? '').includes('CHILD_FALLBACK_DONE'),
        );
        assert.equal(
          queued.length,
          1,
          'Unexpected second pending completion item',
        );
        assert.equal(queued[0].type, 'synthetic');
        assert.equal(object(queued[0].payload.metadata).source, 'subagent');
        assert.equal(object(queued[0].payload.metadata).childID, childID);
        const launch = toolParts(await host.messages(parent.id), 'subagent')[0];
        assert(
          !('background' in object(launch?.state?.input)),
          'Refusal launch still used the retired background flag',
        );
        model.release('refusal:parent');
        await host.contains(parent.id, 'CHILD_FALLBACK_DONE');
        await host.idle(parent.id);
        const visible = (await host.messages(parent.id)).filter((message) =>
          message.text?.includes('CHILD_FALLBACK_DONE'),
        );
        assert.equal(
          visible.length,
          1,
          'Slim duplicated the delivery in the parent transcript',
        );
        assert.equal(visible[0].type, 'synthetic');
        assert.equal(visible[0].metadata?.source, 'subagent');
        assert.equal(visible[0].metadata?.childID, childID);
        assert.equal(host.children(parent.id).length, 1);
        return {
          parentID: parent.id,
          childID,
          refusals: 2,
          continuations: ['backup', 'backup2'],
          hostAdmissions: 1,
        };
      },
    );
  } finally {
    await host.stop();
  }
}

async function strictManaged(
  root: string,
  installed: string,
  model: Model,
  results: Evidence[],
) {
  const migratedRoot = path.join(root, 'migrated');
  const migrated = new Host(migratedRoot, model);
  await migrated.configure(installed, 'native', {
    ...pluginConfig('native'),
    backgroundJobs: {
      mode: 'managed',
      wallClockTimeoutMs: 0,
      concurrency: {
        defaultConcurrency: 0,
        providerConcurrency: { openai: 0 },
      },
    },
  });
  await checkCase(
    results,
    'managed and inert settings migrate on v2',
    async () => {
      try {
        await migrated.start();
        const plugins = await poll(
          'active migrated plugin inventory',
          async () => {
            const list = await migrated.request<PluginInfo[]>('/api/plugin');
            return list.some(
              (plugin) =>
                plugin.id === 'oh-my-opencode-slim' &&
                plugin.state.status === 'active',
            )
              ? list
              : undefined;
          },
        );
        await writeFile(
          path.join(migratedRoot, 'plugins.json'),
          JSON.stringify(plugins, null, 2),
        );
        await migrated.stop();
        const logs = await logTexts(migratedRoot);
        assert.match(logs, /removed-key/);
        for (const key of ['mode', 'wallClockTimeoutMs', 'concurrency']) {
          assert(
            logs.includes(`backgroundJobs.${key}`),
            `Missing migration warning for ${key}`,
          );
        }
        return { status: 'active', warnings: true };
      } finally {
        await migrated.stop();
      }
    },
  );
  const refusedRoot = path.join(root, 'refused');
  const host = new Host(refusedRoot, model);
  await host.configure(installed, 'native', {
    ...pluginConfig('native'),
    backgroundJobs: { concurrency: { providerConcurrency: { openai: 2 } } },
  });
  await checkCase(
    results,
    'positive managed limit on v2: clear startup refusal',
    async () => {
      try {
        await host.start();
        // A failed plugin setup is an inventory failure; the host stays alive.
        // Do not require unrelated HTTP endpoints to fail with the plugin.
        const plugins = await poll('failed plugin inventory', async () => {
          const list = await host.request<PluginInfo[]>('/api/plugin');
          return list.some((plugin) => plugin.state.status === 'failed')
            ? list
            : undefined;
        });
        assert(
          !plugins.some(
            (plugin) =>
              plugin.id === 'oh-my-opencode-slim' &&
              plugin.state.status === 'active',
          ),
          'Plugin with a positive limit remained active',
        );
        const inventoryError = plugins
          .map((plugin) => plugin.state.error)
          .filter((error): error is string => typeof error === 'string')
          .join('\n');
        await writeFile(
          path.join(refusedRoot, 'plugins.json'),
          JSON.stringify(plugins, null, 2),
        );
        // Host stdout is flushed by stop(); combine it with plugin logs before
        // deciding whether the refusal names the unsupported setting.
        await host.stop();
        const diagnostic = [inventoryError, await logTexts(refusedRoot)].join(
          '\n',
        );
        assert(
          diagnostic.includes(
            path.join(
              refusedRoot,
              'config',
              'opencode',
              'oh-my-opencode-slim.json',
            ),
          ),
        );
        assert.match(
          diagnostic,
          /backgroundJobs\.concurrency\.providerConcurrency\.openai = 2/,
        );
        return { status: 'failed', clearDiagnostic: true };
      } finally {
        // Flush host stdout/stderr before the report is written. No credential
        // registration or authorization header is included in these files.
        await host.stop();
      }
    },
  );
}

async function selfCheck() {
  const model = createModel();
  try {
    const marker = model.plan('parent', [
      {
        tool: 'subagent',
        input: {
          agent: 'explorer',
          description: 'Self check',
          prompt: 'Local',
        },
      },
      { text: 'SELF_CHECK_OK' },
    ]);
    const input = {
      model: 'parent',
      messages: [{ role: 'user', content: marker }],
      tools: [{ function: { name: 'subagent' } }],
    };
    const first = await fetch(
      `http://127.0.0.1:${model.server.port}/v1/chat/completions`,
      { method: 'POST', body: JSON.stringify(input) },
    );
    assert.match(await first.text(), /tool_calls/);
    const second = await fetch(
      `http://127.0.0.1:${model.server.port}/v1/chat/completions`,
      { method: 'POST', body: JSON.stringify(input) },
    );
    assert.match(await second.text(), /SELF_CHECK_OK/);
    assert.deepEqual(
      model.requests.map(({ plan }) => plan),
      [marker.slice(9, -1), marker.slice(9, -1)],
      'Recorded plan IDs must exclude the model-facing marker wrapper',
    );
    const refusal = await fetch(
      `http://127.0.0.1:${model.server.port}/v1/chat/completions`,
      {
        method: 'POST',
        body: JSON.stringify({
          model: 'child',
          messages: [{ role: 'user', content: 'REFUSAL_CHILD_PROMPT' }],
        }),
      },
    );
    assert.equal(refusal.status, 200);
    assert.match(await refusal.text(), /content_filter/);
    const backup = await fetch(
      `http://127.0.0.1:${model.server.port}/v1/chat/completions`,
      {
        method: 'POST',
        body: JSON.stringify({
          model: 'backup',
          messages: [{ role: 'user', content: 'REFUSAL_CHILD_PROMPT' }],
        }),
      },
    );
    assert.equal(backup.status, 200);
    assert.match(await backup.text(), /content_filter/);
    const backup2 = await fetch(
      `http://127.0.0.1:${model.server.port}/v1/chat/completions`,
      {
        method: 'POST',
        body: JSON.stringify({
          model: 'backup2',
          messages: [{ role: 'user', content: 'REFUSAL_CHILD_PROMPT' }],
        }),
      },
    );
    assert.equal(backup2.status, 200);
    assert.match(await backup2.text(), /CHILD_FALLBACK_DONE/);
    const fixtureModel = createModel();
    try {
      const marker = fixtureModel.plan('child', [
        { text: 'COUNCIL_COMPACTED_SEAT_FIXTURE_TEXT' },
      ]);
      const first = await fetch(
        `http://127.0.0.1:${fixtureModel.server.port}/v1/chat/completions`,
        {
          method: 'POST',
          body: JSON.stringify({
            model: 'child',
            messages: [
              {
                role: 'user',
                content: `${marker}\n${COMPACTED_SEAT_FIXTURE}`,
              },
            ],
          }),
        },
      );
      assert.match(await first.text(), /COUNCIL_COMPACTED_SEAT_FIXTURE_TEXT/);
      const summary = await fetch(
        `http://127.0.0.1:${fixtureModel.server.port}/v1/chat/completions`,
        {
          method: 'POST',
          body: JSON.stringify({
            model: 'child',
            messages: [
              { role: 'user', content: 'summarize the conversation above' },
              {
                role: 'user',
                content: `${marker} preserve ${COMPACTED_SEAT_FIXTURE}`,
              },
            ],
          }),
        },
      );
      const summaryText = await summary.text();
      assert.match(summaryText, /compacted seat/);
      const planID = marker.slice(9, -1);
      assert.match(
        summaryText,
        new RegExp(`\\[HARNESS:${planID}\\]`),
        'Compacted summary must keep the plan marker without treating it as the original prompt',
      );
      assert.match(
        JSON.stringify(fixtureModel.requests[1].body.messages),
        new RegExp(`\\[HARNESS:${planID}\\]`),
        'Post-compaction provider request must receive the kept plan marker',
      );
      assert.equal(fixtureModel.requests.length, 2);
    } finally {
      fixtureModel.stop();
    }
    const packEntry = { filename: 'local-candidate.tgz' };
    assert.deepEqual(
      parsePackJson(`npm notice\n${JSON.stringify([packEntry])}\n`),
      [packEntry],
    );
    assert.deepEqual(
      parsePackJson(JSON.stringify({ 'oh-my-opencode-slim': packEntry })),
      [packEntry],
    );
    assert.deepEqual(
      parsePackJson(JSON.stringify({ 'oh-my-opencode-slim': [packEntry] })),
      [packEntry],
    );
    assert(!('backgroundJobs' in pluginConfig('default')));
    assert.equal(pluginConfig('off').backgroundJobs?.mode, 'off');
    assert('plugins' in hostConfig('/tmp/opencode/local-only', model));
    assert(!('plugin' in hostConfig('/tmp/opencode/local-only', model)));
    assert.match(HOST_VERSION, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(subagent('Local', { sessionID: 'ses_local' }).input, {
      agent: 'explorer',
      description: 'Local lifecycle verification',
      prompt: 'Local',
      sessionID: 'ses_local',
    });
    assert(
      !('background' in subagent('Local').input),
      'Harness native calls still pass the retired background flag',
    );
    assert.deepEqual(refusalConfig().fallback, { enabled: true });
    assert(
      !(refusalConfig().disabled_hooks as string[]).includes(
        'foreground-fallback',
      ),
    );
    assert.equal(model.failures.length, 0);
    console.log(
      'Harness self-check passed; no candidate packed or host launched.',
    );
  } finally {
    model.stop();
  }
}

async function main() {
  if (options.selfCheck) return selfCheck();
  await mkdir(ROOT, { recursive: true });
  const root = await mkdtemp(path.join(ROOT, 'run-'));
  const results: Evidence[] = [];
  const model = createModel();
  let failure: unknown;
  let installed = '';
  let tarball = '';
  const hosts: Host[] = [];
  console.log(`Evidence: ${root}`);
  try {
    assert(
      await Bun.file(path.join(REPO, 'dist', 'server', 'index.js')).exists(),
      'Build candidate dist before running the harness',
    );
    const version = await command(
      [HOST, '--standalone', '--version'],
      REPO,
      path.join(root, 'version.log'),
      { PATH: process.env.PATH, HOME: root },
    );
    assert.match(version, new RegExp(HOST_VERSION.replaceAll('.', '\\.')));
    for (const directory of ['pkg', 'app'])
      await mkdir(path.join(root, directory));
    const packed = await command(
      [
        'npm',
        'pack',
        '--ignore-scripts',
        '--json',
        '--pack-destination',
        path.join(root, 'pkg'),
      ],
      REPO,
      path.join(root, 'pack.log'),
    );
    const filename = parsePackJson(packed)[0]?.filename;
    assert(filename, 'npm pack did not return a tarball filename');
    tarball = path.join(root, 'pkg', filename);
    await writeFile(
      path.join(root, 'app', 'package.json'),
      JSON.stringify({
        name: 'v2-native-lifecycle-verification',
        private: true,
      }),
    );
    await command(
      ['bun', 'add', '--ignore-scripts', tarball],
      path.join(root, 'app'),
      path.join(root, 'install.log'),
    );
    installed = path.join(root, 'app', 'node_modules', 'oh-my-opencode-slim');
    const packageInfo = await Bun.file(
      path.join(installed, 'package.json'),
    ).json();
    await writeFile(
      path.join(root, 'artifact.json'),
      JSON.stringify(
        {
          tarball,
          package: packageInfo,
          host: version.trim(),
          command: [process.execPath, ...process.argv.slice(1)],
        },
        null,
        2,
      ),
    );
    if (options.modes.includes('off')) {
      await nativeAgentOwnership(
        path.join(root, 'native-agents'),
        installed,
        model,
        results,
      );
    }
    for (const mode of options.modes) {
      const host = new Host(path.join(root, mode), model);
      hosts.push(host);
      await host.configure(installed, mode);
      await host.start();
      await lifecycle(host, mode, results);
      if (options.restart === 'running' && mode === 'native')
        await restartRunning(host, results);
      await host.stop();
    }
    if (options.modes.includes('off')) {
      await councilAndObserver(
        path.join(root, 'council-observer'),
        installed,
        model,
        results,
      );
      await nativePromptFidelity(
        path.join(root, 'native-prompt-fidelity'),
        installed,
        model,
        results,
      );
      await retainedNativeExplore(
        path.join(root, 'retained-native-explore'),
        installed,
        model,
        results,
      );
    }
    await refusalFallback(
      path.join(root, 'refusal-fallback'),
      installed,
      model,
      results,
    );
    await strictManaged(
      path.join(root, 'explicit-managed'),
      installed,
      model,
      results,
    );
    assert.equal(model.failures.length, 0, model.failures.join('\n'));
  } catch (error) {
    failure = error;
    if (!results.some((result) => result.status === 'fail'))
      results.push({
        name: 'harness setup or runtime',
        status: 'fail',
        details: error instanceof Error ? error.stack : String(error),
      });
  } finally {
    await Promise.all(hosts.map((host) => host.stop()));
    model.stop();
    await writeFile(
      path.join(root, 'model-requests.json'),
      JSON.stringify(model.requests, null, 2),
    );
    await writeFile(
      path.join(root, 'model-failures.json'),
      JSON.stringify(model.failures, null, 2),
    );
    const limitations = [
      'No external provider or user session; deterministic loopback OpenAI-compatible mock only.',
      'The harness assumes dist is already built; it packs with npm --ignore-scripts and installs the tarball into a throwaway Bun app.',
      'Module cold-loading, cancel transport timeout, stop-versus-prompt races, native continuation while permission/form-waiting, and preset/cache projections require focused source/unit validation. Off mode additionally covers Observer attachment relay with a real PNG request.',
      'Off-mode Council coverage uses provider gates and native completion admissions: no judge child/request at zero, one, or two terminal seats; one initial judge request with all three bodies, then a real read tool call whose result feeds the follow-up request; refusal when every seat fails with content_filter; mixed successful/failed seats; parent interruption while joining a held seat that then succeeds; and a seat compacted between provider steps whose verified terminal answer reaches synthesis. Summary text is never used as the original prompt. Compacted seats settling at or after synthesis remain refused. Terminal empty results remain focused-unit coverage because the host can continue empty replies. No atomic snapshot, crash/restart, or external-provider Council guarantee is claimed.',
      'The compacted-seat fixture records a real manual compaction between child steps, the removed original input, successful final answer, host timestamps, and native events. It asserts exactly one judge child and one synthesis provider request containing GOOD_FINAL_ANSWER. The raw user page is driver-only evidence; the plugin uses only its public session context/get APIs.',
      'Off mode with preset routing enabled also covers native Explore versus Slim explorer selection, settings and preset binding, including same-ID continuation and an agent switch. Foreign model errors are not induced in this case.',
      'Rendered catalogs cover orchestrator/explorer with this local test preset, across requested default/native/off modes. Other caller roles/presets, disabled-tool matrices, and before/after prompt byte comparisons require parent focused validation.',
      'Omitted background, explicit same-ID follow-ups, and direct child prompts are exercised in every requested mode; the host always returns a running background child.',
      'Direct-prompt later-period coverage holds the parent model call and asserts no host Job outbox row exists while the direct prompt runs, then checks the host subagent metadata on the single completion admission.',
      'Progress report real-host coverage proves idle-parent wake and reports held during the parent final step; interrupted and form-waiting parents are not exercised on a real host.',
      'Refusal fallback coverage uses native mode with a three-model chain: exactly two consecutive content-filter refusals are asserted from native step-failure/retry events, each chain model is called once, and the single completion admission must carry host subagent metadata rather than a Slim duplicate.',
      `The harness asserts OpenCode ${HOST_VERSION} exactly; point V2_LIFECYCLE_HOST at a ${HOST_VERSION} binary.`,
      'Terminal-but-not-yet-admitted crash and admitted-but-unconsumed restart windows need a deterministic host-side fault seam. No host DB mutations or plugin recovery are used to fabricate those states.',
      ...(options.restart === 'none' || !options.modes.includes('native')
        ? [
            'Running-child restart was not requested; run --modes=native --restart=running to exercise the registered service startup sweep.',
          ]
        : []),
    ];
    const report = {
      root,
      command:
        `bun scripts/verify-v2-native-lifecycle.ts ${args.join(' ')}`.trim(),
      exitCode: failure ? 1 : 0,
      host: HOST,
      expectedHostVersion: HOST_VERSION,
      tarball,
      installed,
      isolation:
        'Clean environment, isolated HOME/XDG/config/database and owned registered service; local model catalog fetching disabled.',
      results,
      limitations,
    };
    await writeFile(
      path.join(root, 'report.json'),
      JSON.stringify(report, null, 2),
    );
    await writeFile(
      path.join(ROOT, 'latest-report-path.txt'),
      `${path.join(root, 'report.json')}\n`,
    );
    console.log(
      JSON.stringify({
        exitCode: report.exitCode,
        report: path.join(root, 'report.json'),
        passed: results.filter((result) => result.status === 'pass').length,
        failed: results.filter((result) => result.status === 'fail').length,
      }),
    );
    if (failure) {
      console.error(failure);
      process.exitCode = 1;
    }
  }
}

await main();

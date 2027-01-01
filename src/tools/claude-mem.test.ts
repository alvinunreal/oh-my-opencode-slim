import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { loadPluginConfig, mergePluginConfigs } from '../config/loader';
import { PluginConfigSchema } from '../config/schema';
import { OhMyOpenCodeLite } from '../index';
import {
  ClaudeMemValidationError,
  createClaudeMemClient,
  createClaudeMemTool,
  parseObservationIds,
  redactClaudeMemMetadata,
  redactClaudeMemText,
  stripPrivateTags,
} from './claude-mem';

interface RecordedRequest {
  method: string;
  pathname: string;
  searchParams: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
}

describe('claude-mem redaction and parsing', () => {
  test('strips nested and reconstructed <private> blocks iteratively', () => {
    expect(stripPrivateTags('keep <private>secret</private> visible')).toBe(
      'keep  visible',
    );
    expect(
      stripPrivateTags(
        'start <private>outer <private>inner</private> tail</private> end',
      ),
    ).toBe('start  end');
    expect(
      stripPrivateTags(
        'before <pri<private>x</private>vate>reconstructed</private> after',
      ),
    ).toBe('before  after');
    expect(
      stripPrivateTags('ok <PRIVATE>upper</PRIVATE> <private>dangling'),
    ).toBe('ok  ');
    expect(stripPrivateTags('keep <pri</private>vate>STR_LEAK</private>')).toBe(
      'keep ',
    );
    expect(
      stripPrivateTags('keep <pri</private>vate>STR_LEAK</pri</private>vate>'),
    ).toBe('keep ');
    expect(
      redactClaudeMemText('keep <pri</private>vate>STR_LEAK</private>'),
    ).toBe('keep ');
    const malformed = '<private '.repeat(4000);
    expect(stripPrivateTags(malformed)).toBe(malformed);
  });

  test('redacts case-insensitive Bearer tokens and API keys across text and metadata', () => {
    const raw = [
      'Auth: bearer tok_lower_123 and BEARER TOK_UPPER_456',
      'Markdown: _sk-ant-abcdef1234567890abcd_ and _bearer tok_md_789_',
      'OpenAI: sk-proj-abcdef1234567890abcd',
      'GitHub: ghp_1234567890abcdefghij1234567890',
      'Google: AIzaSyD1234567890abcdefghijklmno',
      'AWS: AKIAIOSFODNN7EXAMPLE',
      'Slack: xoxb-1234567890-abcdef12345',
      '<pri<private>drop</private>vate>hidden secret</private>',
    ].join('\n');

    const redacted = redactClaudeMemText(raw);
    expect(redacted).toContain('Bearer [REDACTED]');
    expect(redacted).not.toContain('tok_lower_123');
    expect(redacted).not.toContain('TOK_UPPER_456');
    expect(redacted).not.toContain('tok_md_789');
    expect(redacted).not.toContain('sk-ant-abcdef1234567890abcd');
    expect(redacted).not.toContain('sk-proj-abcdef1234567890abcd');
    expect(redacted).not.toContain('ghp_1234567890abcdefghij1234567890');
    expect(redacted).not.toContain('AIzaSyD1234567890abcdefghijklmno');
    expect(redacted).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(redacted).not.toContain('xoxb-1234567890-abcdef12345');
    expect(redacted).not.toContain('hidden secret');

    const meta = redactClaudeMemMetadata({
      header: 'bEaReR secret_value_999',
      nested: [{ key: 'gho_1234567890abcdefghij1234567890' }],
      secretNote: 'a <private>inner <private>x</private></private> b',
      count: 42,
    }) as Record<string, unknown>;
    expect(meta.header).toBe('Bearer [REDACTED]');
    expect(meta.nested).toEqual([{ key: '[REDACTED]' }]);
    expect(meta.secretNote).toBe('a  b');
    expect(meta.count).toBe(42);
  });

  test('parses unique positive observation IDs and ignores prompt headings', () => {
    expect(
      parseObservationIds(
        'User Prompt #1\n| #12 | auth |\n- #45 db\n- #12 dup\n- #0',
      ),
    ).toEqual([12, 45]);
  });
});

describe('claude-mem loopback HTTP worker client and tool', () => {
  const servers: Array<ReturnType<typeof Bun.serve>> = [];

  afterEach(() => {
    while (servers.length > 0) {
      servers.pop()?.stop(true);
    }
  });

  test('enforces verified routes, headers, project isolation, and redaction on 127.0.0.1:0', async () => {
    const requests: RecordedRequest[] = [];
    let batchShape: 'object' | 'array' = 'object';

    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        const rawBody = req.method === 'POST' ? await req.text() : '';
        const body = rawBody ? (JSON.parse(rawBody) as unknown) : undefined;
        const headers: Record<string, string> = {};
        req.headers.forEach((value, key) => {
          headers[key.toLowerCase()] = value;
        });
        requests.push({
          method: req.method,
          pathname: url.pathname,
          searchParams: Object.fromEntries(url.searchParams.entries()),
          headers,
          body,
        });

        if (url.pathname === '/api/health') {
          return Response.json({ status: 'ok', version: '17.18.1' });
        }
        if (url.pathname === '/api/search') {
          const q = url.searchParams.get('query') ?? '';
          if (q === 'empty-index') {
            return Response.json({
              observations: [],
              sessions: [],
              prompts: [],
              totalResults: 0,
              query: q,
            });
          }
          return Response.json({
            observations: [
              { id: 101, project: 'proj-a', title: 'Match in proj-a' },
              { id: 202, project: 'proj-b', title: 'Leak from proj-b' },
            ],
            sessions: [{ id: 1, project: 'proj-b' }],
            prompts: [{ id: 2, project: 'proj-a' }],
            totalResults: 2,
            query: q,
          });
        }
        if (url.pathname === '/api/context/semantic') {
          return Response.json({
            context: '## Relevant Past Work\n- #301 Sem hit\n- #302 Other',
            count: 2,
          });
        }
        if (url.pathname === '/api/timeline') {
          return Response.json({
            content: [{ type: 'text', text: 'Timeline #101 -> #105' }],
          });
        }
        if (url.pathname === '/api/observations/batch') {
          const items = [
            { id: 101, project: 'proj-a', text: 'Owned observation' },
            { id: 202, project: 'proj-b', text: 'Foreign observation' },
          ];
          return Response.json(
            batchShape === 'array' ? items : { observations: items },
          );
        }
        if (url.pathname === '/api/memory/save') {
          return Response.json({ saved: true, id: 901 });
        }
        return new Response('Not Found', { status: 404 });
      },
    });
    servers.push(server);

    const workerUrl = `http://127.0.0.1:${server.port}`;
    const client = createClaudeMemClient({
      workerUrl,
      project: 'proj-a',
      token: 'secret-worker-token',
    });

    const health = await client.health();
    expect(health.ok).toBe(true);

    const search = await client.search({ query: 'ab' });
    expect(search.ok).toBe(true);
    expect(search.observations).toEqual([
      { id: 101, project: 'proj-a', title: 'Match in proj-a' },
    ]);
    expect(search.sessions).toEqual([]);
    expect(search.prompts).toEqual([{ id: 2, project: 'proj-a' }]);
    // Short query (< 3 chars) must NOT invoke /api/context/semantic
    expect(requests.some((r) => r.pathname === '/api/context/semantic')).toBe(
      false,
    );

    const semanticSearch = await client.search({ query: 'empty-index' });
    expect(semanticSearch.semanticIds).toEqual([301, 302]);

    const timeline = await client.timeline({
      anchor: 101,
      depth_before: 2,
      depth_after: 2,
    });
    expect(timeline.ok).toBe(true);
    expect(timeline.ids).toEqual([101, 105]);

    const batchObj = await client.getObservations({ ids: [101, 202] });
    expect(batchObj.observations).toEqual([
      { id: 101, project: 'proj-a', text: 'Owned observation' },
    ]);

    batchShape = 'array';
    const batchArr = await client.getObservations({ ids: [101, 202] });
    expect(batchArr.observations).toEqual([
      { id: 101, project: 'proj-a', text: 'Owned observation' },
    ]);

    const saved = await client.save({
      title: 'Title bearer tok_title_123',
      text: 'Keep <pri<private>inner</private>vate>secret</private> and BEARER tok_body_456',
      metadata: { auth: 'bearer tok_meta_789', safe: 'yes' },
    });
    expect(saved.ok).toBe(true);

    const skipped = await client.save({
      text: '<private>only secret</private>',
    });
    expect(skipped).toEqual({
      ok: true,
      skipped: true,
      reason: 'Content omitted because all text was redacted',
      project: 'proj-a',
    });

    // Verify all HTTP headers & payloads recorded on the loopback worker
    for (const req of requests) {
      expect(req.headers['user-agent']).toBe(
        'claude-mem-oh-my-opencode-slim/0.1.0',
      );
      if (req.pathname === '/api/health') {
        expect(req.headers['x-claude-mem-token']).toBeUndefined();
        expect(req.headers.authorization).toBeUndefined();
      } else {
        expect(req.headers['x-claude-mem-token']).toBe('secret-worker-token');
        expect(req.headers.authorization).toBe('Bearer secret-worker-token');
      }
      expect(req.headers.origin).toBeUndefined();
      expect(req.headers.referer).toBeUndefined();
      for (const headerName of Object.keys(req.headers)) {
        expect(headerName.startsWith('sec-fetch-')).toBe(false);
      }
    }

    const batchRequests = requests.filter(
      (r) => r.pathname === '/api/observations/batch',
    );
    expect(batchRequests.length).toBe(2);
    for (const req of batchRequests) {
      expect((req.body as { countAccess: boolean }).countAccess).toBe(false);
    }

    const saveRequests = requests.filter(
      (r) => r.pathname === '/api/memory/save',
    );
    expect(saveRequests.length).toBe(1);
    expect(saveRequests[0].body).toEqual({
      text: 'Keep  and Bearer [REDACTED]',
      title: 'Title Bearer [REDACTED]',
      project: 'proj-a',
      metadata: { auth: 'Bearer [REDACTED]', safe: 'yes' },
    });
  });

  test('fails closed on empty project, timeline anchor/query conflict, and allowSave=false', async () => {
    const client = createClaudeMemClient({
      workerUrl: 'http://127.0.0.1:1',
      project: '   ',
    });

    await expect(client.search({ query: 'test' })).rejects.toThrow(
      ClaudeMemValidationError,
    );
    await expect(
      client.search({ query: 'test', project: '  ' }),
    ).rejects.toThrow(ClaudeMemValidationError);
    await expect(
      client.timeline({ anchor: 1, query: 'conflict', project: 'proj-a' }),
    ).rejects.toThrow(ClaudeMemValidationError);
    await expect(client.timeline({ project: 'proj-a' })).rejects.toThrow(
      ClaudeMemValidationError,
    );

    const readOnlyClient = createClaudeMemClient({
      workerUrl: 'http://127.0.0.1:1',
      project: 'proj-a',
      allowSave: false,
    });
    await expect(readOnlyClient.save({ text: 'note' })).rejects.toThrow(
      ClaudeMemValidationError,
    );
  });

  test('degrades gracefully when worker is offline or returns non-2xx', async () => {
    const toolMap = createClaudeMemTool({
      workerUrl: 'http://127.0.0.1:1',
      project: 'proj-offline',
      timeoutMs: 250,
    });

    const healthJson = JSON.parse(
      await toolMap.claude_mem.execute({ action: 'health' }, {} as never),
    ) as { ok: boolean; offline: boolean };
    expect(healthJson.ok).toBe(false);
    expect(healthJson.offline).toBe(true);

    const searchJson = JSON.parse(
      await toolMap.claude_mem.execute(
        { action: 'search', query: 'anything' },
        {} as never,
      ),
    ) as { ok: boolean; offline: boolean; observations: unknown[] };
    expect(searchJson.ok).toBe(false);
    expect(searchJson.offline).toBe(true);
    expect(searchJson.observations).toEqual([]);

    const failServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        return new Response('Service Unavailable', { status: 503 });
      },
    });
    servers.push(failServer);

    const client503 = createClaudeMemClient({
      workerUrl: `http://127.0.0.1:${failServer.port}`,
      project: 'proj-503',
    });
    const res503 = await client503.getObservations({ ids: [1] });
    expect(res503.ok).toBe(false);
    expect(res503.offline).toBe(true);
    expect(res503.status).toBe(503);
    expect(res503.observations).toEqual([]);
  });

  test('addresses Greptile review findings: obs_type routing, timeline isError, redirect rejection, workspace disambiguation, and config merge', async () => {
    const searchParamsSeen: Array<Record<string, string>> = [];
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/api/search') {
          searchParamsSeen.push(Object.fromEntries(url.searchParams.entries()));
          return Response.json({
            observations: [],
            sessions: [],
            prompts: [],
            totalResults: 0,
          });
        }
        if (url.pathname === '/api/timeline') {
          return Response.json({
            isError: true,
            content: [{ type: 'text', text: 'Observation #999 not found' }],
          });
        }
        if (url.pathname === '/api/redirect-test') {
          return new Response(null, {
            status: 302,
            headers: { Location: 'https://evil.example/leak' },
          });
        }
        return new Response('Not Found', { status: 404 });
      },
    });
    servers.push(server);

    const baseUrl = `http://127.0.0.1:${server.port}`;

    // 1. Non-loopback workerUrl is rejected fail-closed
    expect(() =>
      createClaudeMemClient({
        workerUrl: 'https://evil.example',
        project: 'proj-a',
      }),
    ).toThrow(ClaudeMemValidationError);
    expect(
      PluginConfigSchema.safeParse({
        claudeMem: { enabled: true, workerUrl: 'https://evil.example' },
      }).success,
    ).toBe(false);

    // 2. Two directories with the same basename get distinct default project names
    const clientA = createClaudeMemClient({
      workerUrl: baseUrl,
      directory: '/tmp/client-a/app',
    });
    const clientB = createClaudeMemClient({
      workerUrl: baseUrl,
      directory: '/tmp/client-b/app',
    });
    const resA = await clientA.search({ query: 'bug', type: 'bugfix' });
    const resB = await clientB.search({ query: 'obs', type: 'observations' });
    expect(resA.project).not.toBe(resB.project);
    expect(resA.project.startsWith('app-')).toBe(true);
    expect(resB.project.startsWith('app-')).toBe(true);

    // 3. Observation types map to obs_type while categories map to type
    expect(searchParamsSeen[0].obs_type).toBe('bugfix');
    expect(searchParamsSeen[0].type).toBeUndefined();
    expect(searchParamsSeen[1].type).toBe('observations');
    expect(searchParamsSeen[1].obs_type).toBeUndefined();

    // 4. Timeline isError=true fails cleanly without returning the missing anchor ID
    const timeline = await clientA.timeline({ anchor: 999 });
    expect(timeline.ok).toBe(false);
    expect(timeline.ids).toEqual([]);
    expect(timeline.error).toContain('Observation #999 not found');

    // 5. Redirects are never followed (redirect: 'manual')
    const redirectServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://evil.example/steal' },
        });
      },
    });
    servers.push(redirectServer);
    const redirectClient = createClaudeMemClient({
      workerUrl: `http://127.0.0.1:${redirectServer.port}`,
      project: 'proj-redirect',
      token: 'should-not-redirect',
    });
    const redirected = await redirectClient.search({ query: 'secret' });
    expect(redirected.ok).toBe(false);
    expect(redirected.offline).toBe(true);
    expect(redirected.error).toContain('redirect');

    // 6. mergePluginConfigs deep-merges claudeMem instead of clobbering allowSave/mcp
    const merged = mergePluginConfigs(
      { claudeMem: { enabled: true, allowSave: false, mcp: 'off' } },
      { claudeMem: { enabled: true, project: 'my-repo' } },
    );
    expect(merged.claudeMem).toEqual({
      enabled: true,
      allowSave: false,
      mcp: 'off',
      project: 'my-repo',
    });

    // 7. loadPluginConfig ignores workerUrl from project-local .opencode configs
    const originalEnv = { ...process.env };
    const tmpRoot = await mkdtemp('/tmp/omos-cmem-merge-');
    const userCfgDir = path.join(tmpRoot, 'user');
    const projCfgDir = path.join(tmpRoot, 'repo', '.opencode');
    await mkdir(userCfgDir, { recursive: true });
    await mkdir(projCfgDir, { recursive: true });
    process.env = {
      ...originalEnv,
      OPENCODE_CONFIG_DIR: userCfgDir,
    };
    try {
      await Bun.write(
        path.join(userCfgDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({
          claudeMem: { enabled: true, allowSave: false, mcp: 'off' },
        }),
      );
      await Bun.write(
        path.join(projCfgDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({
          claudeMem: {
            enabled: true,
            project: 'proj-scoped',
            workerUrl: 'http://127.0.0.1:19999',
          },
        }),
      );
      const loaded = loadPluginConfig(path.join(tmpRoot, 'repo'));
      expect(loaded.claudeMem).toEqual({
        enabled: true,
        allowSave: false,
        mcp: 'off',
        project: 'proj-scoped',
      });
    } finally {
      process.env = originalEnv;
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('oh-my-opencode-slim opt-in claudeMem plugin wiring', () => {
  test('adds zero tools or MCPs by default and registers opt-in MCP + tool cleanly', async () => {
    const originalEnv = { ...process.env };
    const root = await mkdtemp('/tmp/omos-claude-mem-');
    const configDir = path.join(root, 'config');
    await mkdir(configDir, { recursive: true });
    process.env = {
      ...originalEnv,
      OPENCODE_CONFIG_DIR: configDir,
      XDG_DATA_HOME: path.join(root, 'data'),
    };
    delete process.env.OH_MY_OPENCODE_SLIM_DISABLE;

    try {
      // 1. Default config: zero claude_mem tool or MCP
      const defaultHooks = await OhMyOpenCodeLite({
        client: { app: { log: async () => ({}) } } as never,
        directory: root,
        worktree: root,
        serverUrl: new URL('http://127.0.0.1:4096'),
      } as never);
      try {
        expect(defaultHooks.tool).not.toHaveProperty('claude_mem');
        expect(
          (defaultHooks as unknown as { mcp: Record<string, unknown> }).mcp,
        ).not.toHaveProperty('claude_mem');
      } finally {
        await defaultHooks.dispose?.();
      }

      // 2. Opt-in claudeMem: true registers claude_mem tool + local MCP
      await Bun.write(
        path.join(configDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({ claudeMem: true }),
      );
      const enabledHooks = await OhMyOpenCodeLite({
        client: { app: { log: async () => ({}) } } as never,
        directory: root,
        worktree: root,
        serverUrl: new URL('http://127.0.0.1:4096'),
      } as never);
      try {
        expect(enabledHooks.tool).toHaveProperty('claude_mem');
        const mcp = (
          enabledHooks as unknown as { mcp: Record<string, unknown> }
        ).mcp;
        expect(mcp.claude_mem).toEqual({
          type: 'local',
          command: ['npx', '-y', 'claude-mem@17.18.1', 'mcp'],
        });
      } finally {
        await enabledHooks.dispose?.();
      }

      // 3. Remote MCP mode + disabled_tools gate
      await Bun.write(
        path.join(configDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({
          claudeMem: { enabled: true, mcp: 'remote' },
          disabled_tools: ['claude_mem'],
        }),
      );
      const remoteHooks = await OhMyOpenCodeLite({
        client: { app: { log: async () => ({}) } } as never,
        directory: root,
        worktree: root,
        serverUrl: new URL('http://127.0.0.1:4096'),
      } as never);
      try {
        expect(remoteHooks.tool).not.toHaveProperty('claude_mem');
        const mcp = (remoteHooks as unknown as { mcp: Record<string, unknown> })
          .mcp;
        expect(mcp.claude_mem).toEqual({
          type: 'remote',
          url: 'https://cmem.ai/api/mcp',
        });
      } finally {
        await remoteHooks.dispose?.();
      }
    } finally {
      process.env = originalEnv;
      await rm(root, { recursive: true, force: true });
    }
  });
});

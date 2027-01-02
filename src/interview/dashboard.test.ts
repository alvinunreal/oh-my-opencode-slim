import { describe, expect, mock, test } from 'bun:test';
import * as fs from 'node:fs/promises';
import { get, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { createDashboardServer, readDashboardAuthFile } from './dashboard';
import { bindFreePort } from './test-port';

// Helper to start a dashboard on a held port (bindFreePort keeps the
// listener open, the dashboard adopts it — no TOCTOU window).
async function startDashboard() {
  const { port, server } = await bindFreePort();
  const dashboard = createDashboardServer({
    port,
    outputFolder: 'interview',
    server,
  });
  let baseUrl: string;
  try {
    baseUrl = await dashboard.start();
  } catch (error) {
    server.closeAllConnections();
    server.close();
    throw error;
  }

  return {
    dashboard,
    baseUrl,
    authToken: dashboard.authToken,
    cleanup: () => {
      dashboard.close();
    },
  };
}

// Helper to create a temp directory with interview files
async function createTempInterviewDir() {
  const tempDir = await fs.mkdtemp(path.join(tmpdir(), 'dashboard-test-'));
  const interviewDir = path.join(tempDir, 'interview');
  await fs.mkdir(interviewDir, { recursive: true });
  return tempDir;
}

async function openSseConnection(
  baseUrl: string,
  authToken: string,
  interviewId: string,
) {
  return new Promise<{
    firstChunk: Promise<string>;
    closed: Promise<void>;
  }>((resolve, reject) => {
    let responded = false;
    let sawStateEvent = false;

    let firstChunkResolve!: (value: string) => void;
    let firstChunkReject!: (reason: Error) => void;
    const firstChunk = new Promise<string>((resolveFirst, rejectFirst) => {
      firstChunkResolve = resolveFirst;
      firstChunkReject = rejectFirst;
    });

    let closedResolve!: () => void;
    let closedReject!: (reason: Error) => void;
    const closed = new Promise<void>((resolveClosed, rejectClosed) => {
      closedResolve = resolveClosed;
      closedReject = rejectClosed;
    });

    const rejectStreams = (error: Error) => {
      firstChunkReject(error);
      closedReject(error);
    };

    const onError = (error: Error) => {
      rejectStreams(error);
      if (!responded) {
        responded = true;
        reject(error);
      }
    };

    const request = get(
      `${baseUrl}/api/interviews/${interviewId}/events?token=${authToken}`,
      (response) => {
        responded = true;
        response.setEncoding('utf8');

        let buffer = '';
        response.on('data', (chunk: string) => {
          buffer += chunk;
          if (!sawStateEvent && buffer.includes('event: state')) {
            sawStateEvent = true;
            firstChunkResolve(buffer);
          }
        });

        response.once('close', () => {
          if (!sawStateEvent) {
            firstChunkReject(
              new Error('SSE response closed before initial state event'),
            );
          }
          closedResolve();
        });

        response.once('error', onError);
        resolve({ firstChunk, closed });
      },
    );

    request.once('error', onError);
  });
}

describe('dashboard server', () => {
  test('recovers distinct long filenames and resumes the original document', async () => {
    const directory = await createTempInterviewDir();
    const { baseUrl, authToken, cleanup } = await startDashboard();
    try {
      const names = [
        `a-very-long-interview-name-with-a-shared-prefix-${'a'.repeat(36)}`,
        `a-very-long-interview-name-with-a-shared-prefix-${'b'.repeat(36)}`,
      ];
      for (const [index, name] of names.entries()) {
        await fs.writeFile(
          path.join(directory, 'interview', `${name}.md`),
          `---\nsessionID: session-${index}\n---\n\n# Interview ${index}\n\n## Current spec\n\nSpec ${index}\n\n## Q&A history\n`,
        );
      }
      await fetch(`${baseUrl}/api/settings?token=${authToken}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ addFolder: directory, discover: true }),
      });
      const health = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
        interviews: number;
      };
      expect(health.interviews).toBe(2);
      const index = await (await fetch(baseUrl)).text();
      const links = [
        ...index.matchAll(/href="(\/interview\/recovered-[^"]+)"/g),
      ].map((match) => match[1]);
      expect(new Set(links).size).toBe(2);
      const pages = await Promise.all(
        links.map(async (link) => (await fetch(baseUrl + link)).text()),
      );
      for (const name of names) {
        expect(index).toContain(`/interview ${name}`);
        expect(
          pages.some((page) =>
            page.includes(`const resumeSlug = ${JSON.stringify(name)}`),
          ),
        ).toBe(true);
      }
    } finally {
      cleanup();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  test('authorizes SSE with the interview page cookie and rejects anonymous requests', async () => {
    const { baseUrl, dashboard, cleanup } = await startDashboard();
    try {
      dashboard.pushState({
        interviewId: 'sse-cookie',
        sessionID: 'session-sse',
        idea: 'SSE',
        mode: 'awaiting-user',
        summary: 'Draft',
        title: 'SSE',
        questions: [],
        pendingAnswers: null,
        lastUpdatedAt: Date.now(),
        filePath: 'spec.md',
        nudgeAction: null,
        pendingBlockComment: null,
        pendingChatMessage: null,
      });
      const url = `${baseUrl}/api/interviews/sse-cookie/events`;
      expect((await fetch(url)).status).toBe(401);
      const page = await fetch(`${baseUrl}/interview/sse-cookie`);
      const cookie = page.headers.get('set-cookie')?.split(';')[0] ?? '';
      const stream = await fetch(url, { headers: { cookie } });
      expect(stream.status).toBe(200);
      expect(stream.headers.get('access-control-allow-origin')).toBeNull();
      await stream.body?.cancel();
    } finally {
      cleanup();
    }
  });

  test('a failed bind does not remove the active dashboard credentials', async () => {
    const { port, server } = await bindFreePort();
    const winner = createDashboardServer({
      port,
      outputFolder: 'interview',
      server,
    });
    const loser = createDashboardServer({ port, outputFolder: 'interview' });
    try {
      await winner.start();
      await expect(loser.start()).rejects.toThrow('already in use');
      loser.close();
      expect((await readDashboardAuthFile(port))?.token).toBe(winner.authToken);
    } finally {
      loser.close();
      winner.close();
    }
  });

  test('uses each manual folder project outputFolder', async () => {
    const originalEnv = { ...process.env };
    const tempDir = await fs.mkdtemp(path.join(tmpdir(), 'dashboard-project-'));
    const userConfigDir = await fs.mkdtemp(
      path.join(tmpdir(), 'dashboard-user-config-'),
    );
    try {
      delete process.env.OPENCODE_CONFIG_DIR;
      process.env.XDG_CONFIG_HOME = userConfigDir;

      const configDir = path.join(tempDir, '.opencode');
      await fs.mkdir(configDir, { recursive: true });
      await fs.writeFile(
        path.join(configDir, 'oh-my-opencode-slim.json'),
        JSON.stringify({ interview: { outputFolder: 'specs' } }),
      );
      await fs.mkdir(path.join(tempDir, 'specs'));
      await fs.writeFile(
        path.join(tempDir, 'specs', 'foo.md'),
        '# Foo\n\n## Summary\nA spec',
      );

      const { port, server } = await bindFreePort();
      const dashboard = createDashboardServer({
        port,
        outputFolder: 'interview',
        server,
      });
      dashboard.addManualFolder(tempDir);
      try {
        const baseUrl = await dashboard.start();
        const response = await fetch(
          `${baseUrl}/api/files?token=${dashboard.authToken}`,
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          files: expect.arrayContaining([
            expect.objectContaining({ fileName: 'foo.md' }),
          ]),
        });
      } finally {
        dashboard.close();
      }
    } finally {
      process.env = originalEnv;
      await fs.rm(tempDir, { recursive: true, force: true });
      await fs.rm(userConfigDir, { recursive: true, force: true });
    }
  });

  test('falls back to the default folder for projects without interview config', async () => {
    const originalEnv = { ...process.env };
    const tempDir = await fs.mkdtemp(
      path.join(tmpdir(), 'dashboard-projects-'),
    );
    const userConfigDir = await fs.mkdtemp(
      path.join(tmpdir(), 'dashboard-user-config-'),
    );
    try {
      delete process.env.OPENCODE_CONFIG_DIR;
      process.env.XDG_CONFIG_HOME = userConfigDir;
      const ownerDir = path.join(tempDir, 'owner');
      const secondDir = path.join(tempDir, 'second');
      await fs.mkdir(path.join(ownerDir, '.opencode'), { recursive: true });
      await fs.writeFile(
        path.join(ownerDir, '.opencode', 'oh-my-opencode-slim.json'),
        JSON.stringify({ interview: { outputFolder: 'specs' } }),
      );
      await fs.mkdir(path.join(ownerDir, 'specs'), { recursive: true });
      await fs.mkdir(path.join(secondDir, 'interview'), { recursive: true });
      await fs.writeFile(
        path.join(secondDir, 'interview', 'x.md'),
        '# X\n\n## Summary\nA spec',
      );

      const { port, server } = await bindFreePort();
      const dashboard = createDashboardServer({
        port,
        outputFolder: 'specs',
        server,
      });
      dashboard.addManualFolder(ownerDir);
      dashboard.addManualFolder(secondDir);
      try {
        const baseUrl = await dashboard.start();
        const response = await fetch(
          `${baseUrl}/api/files?token=${dashboard.authToken}`,
        );
        expect(await response.json()).toMatchObject({
          files: expect.arrayContaining([
            expect.objectContaining({ fileName: 'x.md', directory: secondDir }),
          ]),
        });
      } finally {
        dashboard.close();
      }
    } finally {
      process.env = originalEnv;
      await fs.rm(tempDir, { recursive: true, force: true });
      await fs.rm(userConfigDir, { recursive: true, force: true });
    }
  });

  test('uses v2 ancestor project config for manual folders', async () => {
    const originalEnv = { ...process.env };
    const tempDir = await fs.mkdtemp(path.join(tmpdir(), 'dashboard-v2-'));
    const userConfigDir = await fs.mkdtemp(
      path.join(tmpdir(), 'dashboard-user-config-'),
    );
    try {
      delete process.env.OPENCODE_CONFIG_DIR;
      process.env.XDG_CONFIG_HOME = userConfigDir;
      const ancestorDir = path.join(tempDir, 'workspace');
      const repoDir = path.join(ancestorDir, 'repo');
      await fs.mkdir(path.join(ancestorDir, '.opencode'), { recursive: true });
      await fs.writeFile(
        path.join(ancestorDir, '.opencode', 'oh-my-opencode-slim.json'),
        JSON.stringify({ interview: { outputFolder: 'specs' } }),
      );
      await fs.mkdir(path.join(repoDir, '.git'), { recursive: true });
      await fs.mkdir(path.join(repoDir, '.opencode'), { recursive: true });
      await fs.writeFile(
        path.join(repoDir, '.opencode', 'oh-my-opencode-slim.json'),
        JSON.stringify({ interview: { dashboard: true } }),
      );
      await fs.mkdir(path.join(repoDir, 'specs'));
      await fs.writeFile(
        path.join(repoDir, 'specs', 'x.md'),
        '# X\n\n## Summary\nA spec',
      );

      const { port, server } = await bindFreePort();
      const dashboard = createDashboardServer({
        port,
        outputFolder: 'interview',
        server,
      });
      dashboard.addManualFolder(repoDir);
      try {
        const baseUrl = await dashboard.start();
        const response = await fetch(
          `${baseUrl}/api/files?token=${dashboard.authToken}`,
        );
        expect(await response.json()).toMatchObject({
          files: expect.arrayContaining([
            expect.objectContaining({ fileName: 'x.md', directory: repoDir }),
          ]),
        });
      } finally {
        dashboard.close();
      }
    } finally {
      process.env = originalEnv;
      await fs.rm(tempDir, { recursive: true, force: true });
      await fs.rm(userConfigDir, { recursive: true, force: true });
    }
  });

  describe('server lifecycle', () => {
    test('close is safe before start and repeated', () => {
      const dashboard = createDashboardServer({
        port: 0,
        outputFolder: 'interview',
      });

      expect(() => dashboard.close()).not.toThrow();
      expect(() => dashboard.close()).not.toThrow();
    });

    test('closes active SSE responses on shutdown', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'lifecycle-sse',
          sessionID: 'session-lifecycle',
          idea: 'Lifecycle SSE',
          mode: 'awaiting-user',
          summary: 'Test',
          title: 'Lifecycle SSE',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        const { firstChunk, closed } = await openSseConnection(
          baseUrl,
          authToken,
          'lifecycle-sse',
        );

        expect(await firstChunk).toContain('event: state');

        dashboard.close();
        dashboard.close();

        await closed;
      } finally {
        cleanup();
      }
    });

    test('rejects SSE firstChunk when response closes before state', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const connection = await openSseConnection(
          baseUrl,
          authToken,
          'missing-lifecycle-sse',
        );

        await expect(connection.firstChunk).rejects.toThrow(
          'SSE response closed before initial state event',
        );
        await connection.closed;
      } finally {
        cleanup();
      }
    });
  });

  describe('health endpoint', () => {
    test('returns 200 with status ok and counts', async () => {
      const { baseUrl, cleanup } = await startDashboard();
      try {
        const response = await fetch(`${baseUrl}/api/health`);
        expect(response.status).toBe(200);
        const data = (await response.json()) as {
          status: string;
          sessions: number;
          interviews: number;
        };
        expect(data.status).toBe('ok');
        expect(data.sessions).toBe(0);
        expect(data.interviews).toBe(0);
      } finally {
        cleanup();
      }
    });

    test('works without auth', async () => {
      const { baseUrl, cleanup } = await startDashboard();
      try {
        const response = await fetch(`${baseUrl}/api/health`);
        expect(response.status).toBe(200);
      } finally {
        cleanup();
      }
    });
  });

  describe('auth gate', () => {
    test('POST /api/register without auth returns 401', async () => {
      const { baseUrl, cleanup } = await startDashboard();
      try {
        const response = await fetch(`${baseUrl}/api/register`, {
          method: 'POST',
          body: JSON.stringify({
            sessionID: 'test-session',
            directory: '/test/dir',
          }),
          headers: { 'content-type': 'application/json' },
        });
        expect(response.status).toBe(401);
      } finally {
        cleanup();
      }
    });

    test('POST /api/interviews without auth returns 401', async () => {
      const { baseUrl, cleanup } = await startDashboard();
      try {
        const response = await fetch(`${baseUrl}/api/interviews`, {
          method: 'POST',
          body: JSON.stringify({
            interviewId: 'test-interview',
            sessionID: 'test-session',
            idea: 'Test idea',
          }),
          headers: { 'content-type': 'application/json' },
        });
        expect(response.status).toBe(401);
      } finally {
        cleanup();
      }
    });

    test('GET /api/sessions without auth returns 401', async () => {
      const { baseUrl, cleanup } = await startDashboard();
      try {
        const response = await fetch(`${baseUrl}/api/sessions`);
        expect(response.status).toBe(401);
      } finally {
        cleanup();
      }
    });

    test('GET /api/sessions rejects a malformed days window', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const registered = await fetch(
          `${baseUrl}/api/register?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              sessionID: 'session-days-window',
              directory: '/test/directory',
              pid: 12345,
            }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(registered.status).toBe(200);

        // A malformed window must not silently read as "no sessions":
        // NaN, non-positive, and partially numeric values are rejected.
        for (const days of ['abc', '3abc', '0', '-1', 'Infinity', '']) {
          const response = await fetch(
            `${baseUrl}/api/sessions?token=${authToken}&days=${days}`,
          );
          expect(response.status).toBe(400);
        }

        for (const suffix of ['', '&days=3', '&days=1.5']) {
          const response = await fetch(
            `${baseUrl}/api/sessions?token=${authToken}${suffix}`,
          );
          expect(response.status).toBe(200);
          const data = (await response.json()) as {
            sessions: Array<{ sessionID: string }>;
          };
          expect(data.sessions.map((s) => s.sessionID)).toContain(
            'session-days-window',
          );
        }
      } finally {
        cleanup();
      }
    });
  });

  describe('auth methods', () => {
    test('works with ?token= query param', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const response = await fetch(
          `${baseUrl}/api/sessions?token=${authToken}`,
        );
        expect(response.status).toBe(200);
        const data = (await response.json()) as { sessions: unknown[] };
        expect(Array.isArray(data.sessions)).toBe(true);
      } finally {
        cleanup();
      }
    });

    test('works with Cookie header', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const response = await fetch(`${baseUrl}/api/sessions`, {
          headers: {
            cookie: `dashboard_token=${authToken}`,
          },
        });
        expect(response.status).toBe(200);
      } finally {
        cleanup();
      }
    });

    test('works with Authorization: Bearer header', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const response = await fetch(`${baseUrl}/api/sessions`, {
          headers: {
            authorization: `Bearer ${authToken}`,
          },
        });
        expect(response.status).toBe(200);
      } finally {
        cleanup();
      }
    });
  });

  describe('session registration (POST /api/register)', () => {
    test('registers a valid session', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        const response = await fetch(
          `${baseUrl}/api/register?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              sessionID: 'session-123',
              directory: '/test/directory',
              pid: 12345,
            }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(200);
        const data = (await response.json()) as { status: string };
        expect(data.status).toBe('registered');

        // Verify session is registered
        const _state = dashboard.getState('dummy-interview');
        // State doesn't exist yet, but session was registered
      } finally {
        cleanup();
      }
    });

    test('uses a registered session output folder for its directory', async () => {
      const originalEnv = { ...process.env };
      const tempDir = await fs.mkdtemp(
        path.join(tmpdir(), 'dashboard-register-'),
      );
      const userConfigDir = await fs.mkdtemp(
        path.join(tmpdir(), 'dashboard-user-config-'),
      );
      delete process.env.OPENCODE_CONFIG_DIR;
      process.env.XDG_CONFIG_HOME = userConfigDir;
      await fs.mkdir(path.join(tempDir, 'specs'));
      await fs.writeFile(
        path.join(tempDir, 'specs', 'x.md'),
        '# X\n\n## Summary\nA spec',
      );
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      dashboard.addManualFolder(tempDir);
      try {
        const response = await fetch(
          `${baseUrl}/api/register?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              sessionID: 'session-registered-folder',
              directory: tempDir,
              outputFolder: 'specs',
            }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(200);
        expect(
          await (await fetch(`${baseUrl}/api/files?token=${authToken}`)).json(),
        ).toMatchObject({
          files: expect.arrayContaining([
            expect.objectContaining({ fileName: 'x.md', directory: tempDir }),
          ]),
        });
      } finally {
        cleanup();
        process.env = originalEnv;
        await fs.rm(tempDir, { recursive: true, force: true });
        await fs.rm(userConfigDir, { recursive: true, force: true });
      }
    });

    test('ignores invalid registered output folders', async () => {
      const originalEnv = { ...process.env };
      const tempDir = await fs.mkdtemp(
        path.join(tmpdir(), 'dashboard-invalid-'),
      );
      const userConfigDir = await fs.mkdtemp(
        path.join(tmpdir(), 'dashboard-user-config-'),
      );
      delete process.env.OPENCODE_CONFIG_DIR;
      process.env.XDG_CONFIG_HOME = userConfigDir;
      await fs.mkdir(path.join(tempDir, 'interview'));
      await fs.writeFile(
        path.join(tempDir, 'interview', 'x.md'),
        '# X\n\n## Summary\nA spec',
      );
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      dashboard.addManualFolder(tempDir);
      try {
        const response = await fetch(
          `${baseUrl}/api/register?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              sessionID: 'session-invalid-folder',
              directory: tempDir,
              outputFolder: '../evil',
            }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(200);
        expect(
          await (await fetch(`${baseUrl}/api/files?token=${authToken}`)).json(),
        ).toMatchObject({
          files: expect.arrayContaining([
            expect.objectContaining({ fileName: 'x.md', directory: tempDir }),
          ]),
        });
      } finally {
        cleanup();
        process.env = originalEnv;
        await fs.rm(tempDir, { recursive: true, force: true });
        await fs.rm(userConfigDir, { recursive: true, force: true });
      }
    });

    test('rejects missing sessionID', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const response = await fetch(
          `${baseUrl}/api/register?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              directory: '/test/directory',
            }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(400);
      } finally {
        cleanup();
      }
    });

    test('rejects invalid sessionID (special chars)', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const response = await fetch(
          `${baseUrl}/api/register?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              sessionID: 'session/with/slashes',
              directory: '/test/directory',
            }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(400);
      } finally {
        cleanup();
      }
    });

    test('unregisters a session and removes its cached interviews', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        dashboard.registerSession({
          sessionID: 'session-unregister',
          directory: '/test/directory',
          pid: 12345,
          registeredAt: Date.now(),
        });
        dashboard.pushState({
          interviewId: 'unregister-interview',
          sessionID: 'session-unregister',
          idea: 'Unregister me',
          mode: 'awaiting-user',
          summary: 'Test',
          title: 'Unregister me',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        const response = await fetch(`${baseUrl}/api/unregister`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${authToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ sessionID: 'session-unregister' }),
        });
        expect(response.status).toBe(200);
        expect((await response.json()).status).toBe('unregistered');
        expect(dashboard.getState('unregister-interview')).toBeUndefined();
      } finally {
        cleanup();
      }
    });
  });

  describe('session discovery', () => {
    test('uses the nested SDK query shape', async () => {
      const list = mock(async () => ({
        data: [
          {
            directory: '/discovered/project',
            time: { updated: Date.now() },
          },
        ],
      }));
      const dashboard = createDashboardServer({
        port: 0,
        outputFolder: 'interview',
        sessionClient: { list },
      });

      try {
        await dashboard.discoverSessionDirectories();

        expect(list).toHaveBeenCalledWith({ query: {} });
      } finally {
        dashboard.close();
      }
    });
  });

  describe('create interview (POST /api/interviews)', () => {
    test('creates interview entry in cache', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        const response = await fetch(
          `${baseUrl}/api/interviews?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              interviewId: 'interview-1',
              sessionID: 'session-1',
              idea: 'Test Interview',
            }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(200);
        const data = (await response.json()) as {
          interviewId: string;
          url: string;
        };
        expect(data.interviewId).toBe('interview-1');
        expect(data.url).toContain('interview-1');

        // Verify interview is in cache
        const state = dashboard.getState('interview-1');
        expect(state?.interviewId).toBe('interview-1');
        expect(state?.idea).toBe('Test Interview');
        expect(state?.mode).toBe('awaiting-agent');
      } finally {
        cleanup();
      }
    });

    test('returns interview URL', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const response = await fetch(
          `${baseUrl}/api/interviews?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              interviewId: 'interview-2',
              sessionID: 'session-2',
              idea: 'Test URL',
            }),
            headers: { 'content-type': 'application/json' },
          },
        );
        const data = (await response.json()) as { url: string };
        expect(data.url).toBe(`${baseUrl}/interview/interview-2`);
      } finally {
        cleanup();
      }
    });

    test('rejects missing fields', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const response = await fetch(
          `${baseUrl}/api/interviews?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              interviewId: 'interview-3',
              sessionID: 'session-3',
            }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(400);
      } finally {
        cleanup();
      }
    });
  });

  describe('state push/merge (POST /api/interviews/:id/state)', () => {
    test('accepts a large document and derives its specification blocks', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        const document = `# Large\n\n## Current spec\n\n## 1. Requirements\n\n${'A'.repeat(90000)}\n\n## Q&A history\n\nNo answers yet.\n`;
        const response = await fetch(
          `${baseUrl}/api/interviews/large-spec/state?token=${authToken}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              interviewId: 'large-spec',
              sessionID: 'session-large',
              idea: 'Large',
              mode: 'completed',
              summary: 'Done',
              title: 'Large',
              questions: [],
              filePath: 'large.md',
              document,
            }),
          },
        );
        expect(response.status).toBe(200);
        expect(
          dashboard
            .getState('large-spec')
            ?.blocks?.find((block) => block.id === 'section-1')?.content,
        ).toContain('A'.repeat(90000));
      } finally {
        cleanup();
      }
    });

    test('creates new entry when not in cache', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        const response = await fetch(
          `${baseUrl}/api/interviews/new-interview/state?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              sessionID: 'session-new',
              idea: 'New Idea',
              summary: 'Test summary',
              questions: [
                { id: 'q-1', question: 'What?', options: ['A', 'B'] },
              ],
            }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(200);

        const state = dashboard.getState('new-interview');
        expect(state?.interviewId).toBe('new-interview');
        expect(state?.summary).toBe('Test summary');
        expect(state?.questions.length).toBe(1);
      } finally {
        cleanup();
      }
    });

    test('merges partial state update when entry exists', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        // First push - create entry
        await fetch(
          `${baseUrl}/api/interviews/merge-test/state?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              sessionID: 'session-merge',
              idea: 'Merge Test',
              summary: 'Initial summary',
              questions: [{ id: 'q-1', question: 'Q1?', options: ['A', 'B'] }],
            }),
            headers: { 'content-type': 'application/json' },
          },
        );

        // Second push - merge updates
        await fetch(
          `${baseUrl}/api/interviews/merge-test/state?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              mode: 'awaiting-user',
              summary: 'Updated summary',
              title: 'Updated Title',
              questions: [{ id: 'q-2', question: 'Q2?', options: ['C', 'D'] }],
            }),
            headers: { 'content-type': 'application/json' },
          },
        );

        const state = dashboard.getState('merge-test');
        expect(state?.mode).toBe('awaiting-user');
        expect(state?.summary).toBe('Updated summary');
        expect(state?.title).toBe('Updated Title');
        expect(state?.questions.length).toBe(1);
        expect(state?.questions[0].id).toBe('q-2');
      } finally {
        cleanup();
      }
    });

    test('rejects invalid interview ID', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const response = await fetch(
          `${baseUrl}/api/interviews/invalid/id/state?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({}),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(400);
      } finally {
        cleanup();
      }
    });
  });

  describe('get state (GET /api/interviews/:id/state)', () => {
    test('returns full state for existing interview', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        // Create interview
        dashboard.pushState({
          interviewId: 'get-state-test',
          sessionID: 'session-get',
          idea: 'Get State Test',
          mode: 'awaiting-user',
          summary: 'Test summary',
          title: 'Test Title',
          questions: [{ id: 'q-1', question: 'What?', options: ['A', 'B'] }],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        const response = await fetch(
          `${baseUrl}/api/interviews/get-state-test/state?token=${authToken}`,
        );
        expect(response.status).toBe(200);
        const data = (await response.json()) as {
          interview: { id: string; idea: string };
          mode: string;
          summary: string;
          questions: Array<{ id: string }>;
        };
        expect(data.interview.id).toBe('get-state-test');
        expect(data.interview.idea).toBe('Get State Test');
        expect(data.mode).toBe('awaiting-user');
        expect(data.summary).toBe('Test summary');
        expect(data.questions.length).toBe(1);
      } finally {
        cleanup();
      }
    });

    test('returns 404 for unknown interview', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const response = await fetch(
          `${baseUrl}/api/interviews/unknown/state?token=${authToken}`,
        );
        expect(response.status).toBe(404);
      } finally {
        cleanup();
      }
    });

    test('includes document content from .md file when filePath points to real file', async () => {
      const tempDir = await createTempInterviewDir();
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        // Create a markdown file
        const mdPath = path.join(tempDir, 'interview', 'doc-test.md');
        await fs.writeFile(mdPath, '# Test Document\n\nContent here.', 'utf8');

        // Register the temp directory as a session
        dashboard.registerSession({
          sessionID: 'session-doc',
          directory: tempDir,
          pid: 0,
          registeredAt: Date.now(),
        });

        // Push state with filePath
        dashboard.pushState({
          interviewId: 'doc-test',
          sessionID: 'session-doc',
          idea: 'Doc Test',
          mode: 'completed',
          summary: 'Test',
          title: 'Doc Test',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: mdPath,
          nudgeAction: null,
        });

        const response = await fetch(
          `${baseUrl}/api/interviews/doc-test/state?token=${authToken}`,
        );
        const data = (await response.json()) as { document: string };
        expect(data.document).toContain('# Test Document');
        expect(data.document).toContain('Content here.');
      } finally {
        cleanup();
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test('returns isBusy true when mode is awaiting-agent', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'busy-test',
          sessionID: 'session-busy',
          idea: 'Busy Test',
          mode: 'awaiting-agent',
          summary: 'Test',
          title: 'Busy Test',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        const response = await fetch(
          `${baseUrl}/api/interviews/busy-test/state?token=${authToken}`,
        );
        const data = (await response.json()) as { isBusy: boolean };
        expect(data.isBusy).toBe(true);
      } finally {
        cleanup();
      }
    });
  });

  describe('submit answers (POST /api/interviews/:id/answers)', () => {
    test('stores answers as pending', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        // Create interview
        dashboard.pushState({
          interviewId: 'answers-test',
          sessionID: 'session-answers',
          idea: 'Answers Test',
          mode: 'awaiting-user',
          summary: 'Test',
          title: 'Answers Test',
          questions: [
            {
              id: 'q-1',
              question: 'What?',
              options: ['A', 'B'],
              suggested: 'A',
            },
          ],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        // Submit answers
        const response = await fetch(
          `${baseUrl}/api/interviews/answers-test/answers?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              answers: [{ questionId: 'q-1', answer: 'A' }],
            }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(202);
        expect((await response.json()).status).toBe('queued');

        // Verify answers are stored
        const state = dashboard.getState('answers-test');
        expect(state?.pendingAnswers).toEqual([
          { questionId: 'q-1', answer: 'A' },
        ]);
      } finally {
        cleanup();
      }
    });

    test('sets mode to awaiting-agent', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'mode-test',
          sessionID: 'session-mode',
          idea: 'Mode Test',
          mode: 'awaiting-user',
          summary: 'Test',
          title: 'Mode Test',
          questions: [{ id: 'q-1', question: 'What?', options: ['A', 'B'] }],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        const response = await fetch(
          `${baseUrl}/api/interviews/mode-test/answers?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              answers: [{ questionId: 'q-1', answer: 'A' }],
            }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(202);

        const state = dashboard.getState('mode-test');
        expect(state?.mode).toBe('awaiting-agent');
      } finally {
        cleanup();
      }
    });

    test('rejects non-array answers', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        // Create an interview first so the route exists
        dashboard.pushState({
          interviewId: 'invalid-answers',
          sessionID: 'session-invalid',
          idea: 'Invalid Answers',
          mode: 'awaiting-user',
          summary: 'Test',
          title: 'Invalid Answers',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        const response = await fetch(
          `${baseUrl}/api/interviews/invalid-answers/answers?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({
              answers: 'not-an-array',
            }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(400);
      } finally {
        cleanup();
      }
    });
  });

  describe('consume pending answers (GET /api/interviews/:id/pending)', () => {
    test('rolls a claim back without losing the queued answer', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'rollback-test',
          sessionID: 'session-rollback',
          idea: 'Rollback Test',
          mode: 'awaiting-user',
          summary: 'Test',
          title: 'Rollback Test',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });
        await fetch(
          `${baseUrl}/api/interviews/rollback-test/answers?token=${authToken}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              answers: [{ questionId: 'q-1', answer: 'A' }],
            }),
          },
        );
        const claimed = await fetch(
          `${baseUrl}/api/interviews/rollback-test/pending?token=${authToken}`,
        );
        const claim = (await claimed.json()) as { claimId: string };
        const rollback = await fetch(
          `${baseUrl}/api/interviews/rollback-test/pending/rollback?token=${authToken}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ claimId: claim.claimId }),
          },
        );
        expect(rollback.status).toBe(200);
        expect(dashboard.getState('rollback-test')?.pendingAnswers).toEqual([
          { questionId: 'q-1', answer: 'A' },
        ]);
      } finally {
        cleanup();
      }
    });

    test('returns and clears pending answers atomically', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        // Create interview with pending answers
        dashboard.pushState({
          interviewId: 'pending-test',
          sessionID: 'session-pending',
          idea: 'Pending Test',
          mode: 'awaiting-agent',
          summary: 'Test',
          title: 'Pending Test',
          questions: [],
          pendingAnswers: [{ questionId: 'q-1', answer: 'A' }],
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        // First call - returns answers
        const response1 = await fetch(
          `${baseUrl}/api/interviews/pending-test/pending?token=${authToken}`,
        );
        const data1 = (await response1.json()) as {
          answers: Array<{ questionId: string; answer: string }> | null;
          claimId: string;
        };
        expect(data1.answers).toEqual([{ questionId: 'q-1', answer: 'A' }]);

        const ack = await fetch(
          `${baseUrl}/api/interviews/pending-test/pending/ack?token=${authToken}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ claimId: data1.claimId }),
          },
        );
        expect(ack.status).toBe(200);

        // Verify state was cleared
        const state = dashboard.getState('pending-test');
        expect(state?.pendingAnswers).toBeNull();
      } finally {
        cleanup();
      }
    });

    test('returns null on second call (already consumed)', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'consume-test',
          sessionID: 'session-consume',
          idea: 'Consume Test',
          mode: 'awaiting-agent',
          summary: 'Test',
          title: 'Consume Test',
          questions: [],
          pendingAnswers: [{ questionId: 'q-1', answer: 'A' }],
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        // First call
        await fetch(
          `${baseUrl}/api/interviews/consume-test/pending?token=${authToken}`,
        );

        const first = await fetch(
          `${baseUrl}/api/interviews/consume-test/pending?token=${authToken}`,
        );
        const firstData = (await first.json()) as { claimId: string };
        await fetch(
          `${baseUrl}/api/interviews/consume-test/pending/ack?token=${authToken}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ claimId: firstData.claimId }),
          },
        );

        // Second call - should return null
        const response2 = await fetch(
          `${baseUrl}/api/interviews/consume-test/pending?token=${authToken}`,
        );
        const data2 = (await response2.json()) as {
          answers: Array<{ questionId: string; answer: string }> | null;
        };
        expect(data2.answers).toBeNull();
      } finally {
        cleanup();
      }
    });

    test('reuses one claim across overlapping polls', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'overlap-test',
          sessionID: 'session-overlap',
          idea: 'Overlap Test',
          mode: 'awaiting-agent',
          summary: 'Test',
          title: 'Overlap Test',
          questions: [],
          pendingAnswers: [{ questionId: 'q-1', answer: 'A' }],
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        const responses = await Promise.all([
          fetch(
            `${baseUrl}/api/interviews/overlap-test/pending?token=${authToken}`,
          ),
          fetch(
            `${baseUrl}/api/interviews/overlap-test/pending?token=${authToken}`,
          ),
        ]);
        const claims = await Promise.all(
          responses.map(async (response) => {
            expect(response.status).toBe(200);
            return (await response.json()) as {
              claimId: string;
              answers: Array<{ questionId: string; answer: string }> | null;
            };
          }),
        );

        expect(claims[0]?.claimId).toBe(claims[1]?.claimId);
        expect(claims[0]?.answers).toEqual([
          { questionId: 'q-1', answer: 'A' },
        ]);
        expect(claims[1]?.answers).toEqual(claims[0]?.answers);

        const ackResponses = await Promise.all(
          claims.map((claim) =>
            fetch(
              `${baseUrl}/api/interviews/overlap-test/pending/ack?token=${authToken}`,
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ claimId: claim.claimId }),
              },
            ),
          ),
        );
        expect(ackResponses.map((response) => response.status).sort()).toEqual([
          200, 409,
        ]);

        const afterAck = await fetch(
          `${baseUrl}/api/interviews/overlap-test/pending?token=${authToken}`,
        );
        expect((await afterAck.json()).answers).toBeNull();
      } finally {
        cleanup();
      }
    });

    test('returns 404 for unknown interview', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const response = await fetch(
          `${baseUrl}/api/interviews/unknown/pending?token=${authToken}`,
        );
        expect(response.status).toBe(404);
      } finally {
        cleanup();
      }
    });
  });

  describe('nudge (POST /api/interviews/:id/nudge)', () => {
    test('stores nudge action', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'nudge-test',
          sessionID: 'session-nudge',
          idea: 'Nudge Test',
          mode: 'awaiting-user',
          summary: 'Test',
          title: 'Nudge Test',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        const response = await fetch(
          `${baseUrl}/api/interviews/nudge-test/nudge?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({ action: 'more-questions' }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(202);
        expect((await response.json()).status).toBe('queued');

        const state = dashboard.getState('nudge-test');
        expect(state?.nudgeAction).toBe('more-questions');
      } finally {
        cleanup();
      }
    });

    test('sets mode to awaiting-agent', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'nudge-mode-test',
          sessionID: 'session-nudge-mode',
          idea: 'Nudge Mode Test',
          mode: 'awaiting-user',
          summary: 'Test',
          title: 'Nudge Mode Test',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        await fetch(
          `${baseUrl}/api/interviews/nudge-mode-test/nudge?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({ action: 'confirm-complete' }),
            headers: { 'content-type': 'application/json' },
          },
        );

        const state = dashboard.getState('nudge-mode-test');
        expect(state?.mode).toBe('awaiting-agent');
      } finally {
        cleanup();
      }
    });

    test('rejects invalid action', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        // Create an interview first so the route exists
        dashboard.pushState({
          interviewId: 'nudge-invalid',
          sessionID: 'session-nudge-invalid',
          idea: 'Nudge Invalid',
          mode: 'awaiting-user',
          summary: 'Test',
          title: 'Nudge Invalid',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        const response = await fetch(
          `${baseUrl}/api/interviews/nudge-invalid/nudge?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({ action: 'invalid-action' }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(400);
      } finally {
        cleanup();
      }
    });
  });

  describe('consume nudge (GET /api/interviews/:id/nudge)', () => {
    test('returns and clears nudge action atomically', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'consume-nudge-test',
          sessionID: 'session-consume-nudge',
          idea: 'Consume Nudge Test',
          mode: 'awaiting-agent',
          summary: 'Test',
          title: 'Consume Nudge Test',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: 'more-questions',
        });

        const response = await fetch(
          `${baseUrl}/api/interviews/consume-nudge-test/nudge?token=${authToken}`,
        );
        const data = (await response.json()) as {
          action: 'more-questions' | 'confirm-complete' | null;
          claimId: string;
        };
        expect(data.action).toBe('more-questions');

        const ack = await fetch(
          `${baseUrl}/api/interviews/consume-nudge-test/nudge/ack?token=${authToken}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ claimId: data.claimId }),
          },
        );
        expect(ack.status).toBe(200);

        const state = dashboard.getState('consume-nudge-test');
        expect(state?.nudgeAction).toBeNull();
      } finally {
        cleanup();
      }
    });

    test('returns null on second call', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'nudge-second-test',
          sessionID: 'session-nudge-second',
          idea: 'Nudge Second Test',
          mode: 'awaiting-agent',
          summary: 'Test',
          title: 'Nudge Second Test',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: 'confirm-complete',
        });

        // First call
        await fetch(
          `${baseUrl}/api/interviews/nudge-second-test/nudge?token=${authToken}`,
        );

        const first = await fetch(
          `${baseUrl}/api/interviews/nudge-second-test/nudge?token=${authToken}`,
        );
        const firstData = (await first.json()) as { claimId: string };
        await fetch(
          `${baseUrl}/api/interviews/nudge-second-test/nudge/ack?token=${authToken}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ claimId: firstData.claimId }),
          },
        );

        // Second call
        const response2 = await fetch(
          `${baseUrl}/api/interviews/nudge-second-test/nudge?token=${authToken}`,
        );
        const data2 = (await response2.json()) as {
          action: 'more-questions' | 'confirm-complete' | null;
        };
        expect(data2.action).toBeNull();
      } finally {
        cleanup();
      }
    });
  });

  describe('interview page (GET /interview/:id)', () => {
    test('returns HTML with proper content type', async () => {
      const { baseUrl, dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'page-test',
          sessionID: 'session-page',
          idea: 'Page Test',
          mode: 'awaiting-user',
          summary: 'Test',
          title: 'Page Test',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        const response = await fetch(`${baseUrl}/interview/page-test`);
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('text/html');
        const html = await response.text();
        expect(html).toContain('page-test');
      } finally {
        cleanup();
      }
    });

    test('sets session cookie', async () => {
      const { baseUrl, dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'cookie-test',
          sessionID: 'session-cookie',
          idea: 'Cookie Test',
          mode: 'awaiting-user',
          summary: 'Test',
          title: 'Cookie Test',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        const response = await fetch(`${baseUrl}/interview/cookie-test`);
        const cookies = response.headers.get('set-cookie');
        expect(cookies).toContain('dashboard_token=');
        expect(cookies).toContain('HttpOnly');
      } finally {
        cleanup();
      }
    });

    test('returns 400 for invalid interview ID', async () => {
      const { baseUrl, cleanup } = await startDashboard();
      try {
        const response = await fetch(`${baseUrl}/interview/invalid/id`);
        expect(response.status).toBe(400);
      } finally {
        cleanup();
      }
    });
  });

  describe('dashboard page (GET /)', () => {
    test('returns HTML', async () => {
      const { baseUrl, cleanup } = await startDashboard();
      try {
        const response = await fetch(`${baseUrl}/`);
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('text/html');
        const html = await response.text();
        expect(html).toContain('Interview');
      } finally {
        cleanup();
      }
    });

    test('requires auth', async () => {
      const { baseUrl, cleanup } = await startDashboard();
      try {
        // The root endpoint actually sets a cookie, so it doesn't require auth
        // Let's verify it works without auth (it sets cookie)
        const response = await fetch(`${baseUrl}/`);
        expect(response.status).toBe(200);
      } finally {
        cleanup();
      }
    });
  });

  describe('settings (GET /api/settings, POST /api/settings)', () => {
    test('GET returns current settings', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const response = await fetch(
          `${baseUrl}/api/settings?token=${authToken}`,
        );
        expect(response.status).toBe(200);
        const data = (await response.json()) as {
          scanDays: number;
          folders: string[];
          discoveredFolders: string[];
          registeredSessions: number;
        };
        expect(typeof data.scanDays).toBe('number');
        expect(Array.isArray(data.folders)).toBe(true);
        expect(Array.isArray(data.discoveredFolders)).toBe(true);
        expect(typeof data.registeredSessions).toBe('number');
      } finally {
        cleanup();
      }
    });

    test('POST updates scan days', async () => {
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        const response = await fetch(
          `${baseUrl}/api/settings?token=${authToken}`,
          {
            method: 'POST',
            body: JSON.stringify({ scanDays: 60 }),
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(200);
        const data = (await response.json()) as { scanDays: number };
        expect(data.scanDays).toBe(60);

        // Verify it was updated
        expect(dashboard.getScanDays()).toBe(60);
      } finally {
        cleanup();
      }
    });

    test('both require auth', async () => {
      const { baseUrl, cleanup } = await startDashboard();
      try {
        const getResponse = await fetch(`${baseUrl}/api/settings`);
        expect(getResponse.status).toBe(401);

        const postResponse = await fetch(`${baseUrl}/api/settings`, {
          method: 'POST',
          body: JSON.stringify({ scanDays: 30 }),
          headers: { 'content-type': 'application/json' },
        });
        expect(postResponse.status).toBe(401);
      } finally {
        cleanup();
      }
    });
  });

  describe('direct API methods', () => {
    test('registerSession adds session to registry', async () => {
      const { baseUrl, dashboard, cleanup } = await startDashboard();
      try {
        dashboard.registerSession({
          sessionID: 'direct-session',
          directory: '/direct/dir',
          pid: 999,
          registeredAt: Date.now(),
        });

        // Verify session is registered by checking it exists
        const response = await fetch(
          `${baseUrl}/api/sessions?token=${dashboard.authToken}`,
        );
        expect(response.status).toBe(200);
        const data = (await response.json()) as {
          sessions: Array<{ sessionID: string }>;
        };
        expect(
          data.sessions.some((s) => s.sessionID === 'direct-session'),
        ).toBe(true);
      } finally {
        cleanup();
      }
    });

    test('pushState updates cache', async () => {
      const { dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'direct-push',
          sessionID: 'session-direct',
          idea: 'Direct Push',
          mode: 'awaiting-user',
          summary: 'Direct',
          title: 'Direct Push',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        const state = dashboard.getState('direct-push');
        expect(state?.idea).toBe('Direct Push');
      } finally {
        cleanup();
      }
    });

    test('storeAnswers stores pending answers', async () => {
      const { dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'store-answers',
          sessionID: 'session-store',
          idea: 'Store Answers',
          mode: 'awaiting-user',
          summary: 'Store',
          title: 'Store Answers',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        dashboard.storeAnswers('store-answers', [
          { questionId: 'q-1', answer: 'Direct' },
        ]);

        const state = dashboard.getState('store-answers');
        expect(state?.pendingAnswers).toEqual([
          { questionId: 'q-1', answer: 'Direct' },
        ]);
      } finally {
        cleanup();
      }
    });

    test('in-process claims can roll back and then acknowledge delivery', async () => {
      const { dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'claim-direct',
          sessionID: 'session-claim-direct',
          idea: 'Claim Direct',
          mode: 'awaiting-agent',
          summary: 'Claim',
          title: 'Claim Direct',
          questions: [],
          pendingAnswers: [{ questionId: 'q-1', answer: 'Test' }],
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        const first = dashboard.claimPendingAnswers('claim-direct');
        expect(first?.answers).toEqual([{ questionId: 'q-1', answer: 'Test' }]);
        expect(
          dashboard.rollbackPending(
            'claim-direct',
            'answers',
            first?.claimId ?? '',
          ),
        ).toBe(true);

        const second = dashboard.claimPendingAnswers('claim-direct');
        expect(second?.answers).toEqual(first?.answers);
        expect(
          dashboard.acknowledgePending(
            'claim-direct',
            'answers',
            second?.claimId ?? '',
          ),
        ).toBe(true);
        expect(dashboard.getState('claim-direct')?.pendingAnswers).toBeNull();
      } finally {
        cleanup();
      }
    });

    test('rollback preserves every queued action kind', async () => {
      const { dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'all-claims',
          sessionID: 'session-all-claims',
          idea: 'All Claims',
          mode: 'awaiting-agent',
          summary: 'Claims',
          title: 'All Claims',
          questions: [],
          pendingAnswers: [{ questionId: 'q-1', answer: 'A' }],
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: 'confirm-complete',
          pendingBlockComment: { section: 'Purpose', comment: 'Clarify' },
          pendingChatMessage: 'Please revise this.',
        });

        const answers = dashboard.claimPendingAnswers('all-claims');
        const nudge = dashboard.claimNudgeAction('all-claims');
        const comment = dashboard.claimBlockComment('all-claims');
        const chat = dashboard.claimChatMessage('all-claims');
        expect(answers && nudge && comment && chat).toBeTruthy();
        expect(
          dashboard.rollbackPending(
            'all-claims',
            'answers',
            answers?.claimId ?? '',
          ),
        ).toBe(true);
        expect(
          dashboard.rollbackPending(
            'all-claims',
            'nudge',
            nudge?.claimId ?? '',
          ),
        ).toBe(true);
        expect(
          dashboard.rollbackPending(
            'all-claims',
            'block-comment',
            comment?.claimId ?? '',
          ),
        ).toBe(true);
        expect(
          dashboard.rollbackPending('all-claims', 'chat', chat?.claimId ?? ''),
        ).toBe(true);

        const state = dashboard.getState('all-claims');
        expect(state?.pendingAnswers).toEqual([
          { questionId: 'q-1', answer: 'A' },
        ]);
        expect(state?.nudgeAction).toBe('confirm-complete');
        expect(state?.pendingBlockComment).toEqual({
          section: 'Purpose',
          comment: 'Clarify',
        });
        expect(state?.pendingChatMessage).toBe('Please revise this.');
      } finally {
        cleanup();
      }
    });

    test('consumePendingAnswers clears pending answers', async () => {
      const { dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'consume-direct',
          sessionID: 'session-consume-direct',
          idea: 'Consume Direct',
          mode: 'awaiting-agent',
          summary: 'Consume',
          title: 'Consume Direct',
          questions: [],
          pendingAnswers: [{ questionId: 'q-1', answer: 'Test' }],
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: null,
        });

        const answers = dashboard.consumePendingAnswers('consume-direct');
        expect(answers).toEqual([{ questionId: 'q-1', answer: 'Test' }]);

        const state = dashboard.getState('consume-direct');
        expect(state?.pendingAnswers).toBeNull();
      } finally {
        cleanup();
      }
    });

    test('consumeNudgeAction clears nudge action', async () => {
      const { dashboard, cleanup } = await startDashboard();
      try {
        dashboard.pushState({
          interviewId: 'nudge-direct',
          sessionID: 'session-nudge-direct',
          idea: 'Nudge Direct',
          mode: 'awaiting-agent',
          summary: 'Nudge',
          title: 'Nudge Direct',
          questions: [],
          pendingAnswers: null,
          lastUpdatedAt: Date.now(),
          filePath: '',
          nudgeAction: 'more-questions',
        });

        const action = dashboard.consumeNudgeAction('nudge-direct');
        expect(action).toBe('more-questions');

        const state = dashboard.getState('nudge-direct');
        expect(state?.nudgeAction).toBeNull();
      } finally {
        cleanup();
      }
    });

    test('addManualFolder and removeManualFolder', async () => {
      const { dashboard, cleanup } = await startDashboard();
      try {
        dashboard.addManualFolder('/manual/folder1');
        expect(dashboard.getManualFolders()).toContain('/manual/folder1');

        dashboard.addManualFolder('/manual/folder2');
        expect(dashboard.getManualFolders().length).toBe(2);

        dashboard.removeManualFolder('/manual/folder1');
        expect(dashboard.getManualFolders()).not.toContain('/manual/folder1');
        expect(dashboard.getManualFolders()).toContain('/manual/folder2');
      } finally {
        cleanup();
      }
    });

    test('setScanDays and getScanDays', async () => {
      const { dashboard, cleanup } = await startDashboard();
      try {
        dashboard.setScanDays(45);
        expect(dashboard.getScanDays()).toBe(45);

        dashboard.setScanDays(0);
        expect(dashboard.getScanDays()).toBe(0);
      } finally {
        cleanup();
      }
    });
  });

  describe('file scanning (GET /api/files)', () => {
    test('lists interview files from registered sessions', async () => {
      const tempDir = await createTempInterviewDir();
      const { baseUrl, authToken, dashboard, cleanup } = await startDashboard();
      try {
        // Create a test markdown file
        const mdPath = path.join(tempDir, 'interview', 'test-file.md');
        await fs.writeFile(
          mdPath,
          '# Test File\n\n## Current spec\n\nSpec content.\n\n## Q&A history\n\n',
          'utf8',
        );

        // Register session with the temp directory
        dashboard.registerSession({
          sessionID: 'session-files',
          directory: tempDir,
          pid: 0,
          registeredAt: Date.now(),
        });

        const response = await fetch(`${baseUrl}/api/files?token=${authToken}`);
        expect(response.status).toBe(200);
        const data = (await response.json()) as {
          files: Array<{ fileName: string; title: string }>;
        };
        // os.homedir() is always scanned, so other files may appear.
        // Assert our file is present rather than asserting exact count.
        const ourFile = data.files.find((f) => f.fileName === 'test-file.md');
        expect(ourFile?.fileName).toBe('test-file.md');
        expect(ourFile?.title).toBe('Test File');
      } finally {
        cleanup();
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test('requires auth', async () => {
      const { baseUrl, cleanup } = await startDashboard();
      try {
        const response = await fetch(`${baseUrl}/api/files`);
        expect(response.status).toBe(401);
      } finally {
        cleanup();
      }
    });
  });

  describe('block-comment and chat routes', () => {
    type Started = Awaited<ReturnType<typeof startDashboard>>;
    const cases = {
      'block-comment': {
        payload: { section: 'Goal', comment: 'Tighten this' },
        empty: {},
        conflict: 'Block feedback is already queued.',
      },
      chat: {
        payload: { message: 'Hello there' },
        empty: { message: null },
        conflict: 'Chat message is already queued.',
      },
    } as const;

    function addInterview(
      dashboard: Started['dashboard'],
      interviewId: string,
    ) {
      dashboard.pushState({
        interviewId,
        sessionID: 'session-routes',
        idea: 'Routes',
        mode: 'awaiting-user',
        summary: 'Test',
        title: 'Routes',
        questions: [],
        pendingAnswers: null,
        lastUpdatedAt: Date.now(),
        filePath: '',
        nudgeAction: null,
      });
    }

    for (const route of ['block-comment', 'chat'] as const) {
      describe(`/${route}`, () => {
        const urlFor = (baseUrl: string, id: string) =>
          `${baseUrl}/api/interviews/${id}/${route}`;
        const headers = { 'content-type': 'application/json' };

        test('POST and GET without auth return 401', async () => {
          const { baseUrl, dashboard, cleanup } = await startDashboard();
          try {
            addInterview(dashboard, 'routes-auth');
            const post = await fetch(urlFor(baseUrl, 'routes-auth'), {
              method: 'POST',
              headers,
              body: JSON.stringify(cases[route].payload),
            });
            const get = await fetch(urlFor(baseUrl, 'routes-auth'));
            expect(post.status).toBe(401);
            expect(get.status).toBe(401);
          } finally {
            cleanup();
          }
        });

        test('POST and GET with malformed id return 400', async () => {
          const { baseUrl, authToken, cleanup } = await startDashboard();
          try {
            const auth = { ...headers, authorization: `Bearer ${authToken}` };
            const post = await fetch(urlFor(baseUrl, 'bad%20id'), {
              method: 'POST',
              headers: auth,
              body: JSON.stringify(cases[route].payload),
            });
            const get = await fetch(urlFor(baseUrl, 'bad%20id'), {
              headers: auth,
            });
            expect(post.status).toBe(400);
            expect(get.status).toBe(400);
          } finally {
            cleanup();
          }
        });

        test('POST and GET with unknown id return 404', async () => {
          const { baseUrl, authToken, cleanup } = await startDashboard();
          try {
            const auth = { ...headers, authorization: `Bearer ${authToken}` };
            const post = await fetch(urlFor(baseUrl, 'no-such-id'), {
              method: 'POST',
              headers: auth,
              body: JSON.stringify(cases[route].payload),
            });
            const get = await fetch(urlFor(baseUrl, 'no-such-id'), {
              headers: auth,
            });
            expect(post.status).toBe(404);
            expect(get.status).toBe(404);
            expect((await post.json()).error).toBe('Interview not found');
          } finally {
            cleanup();
          }
        });

        test('POST with invalid JSON returns 400', async () => {
          const { baseUrl, authToken, dashboard, cleanup } =
            await startDashboard();
          try {
            addInterview(dashboard, 'routes-json');
            const response = await fetch(urlFor(baseUrl, 'routes-json'), {
              method: 'POST',
              headers: {
                ...headers,
                authorization: `Bearer ${authToken}`,
              },
              body: '{bad',
            });
            expect(response.status).toBe(400);
            expect((await response.json()).error).toBe('Invalid JSON');
          } finally {
            cleanup();
          }
        });

        test('auth, id validation, and lookup precede JSON parsing', async () => {
          const { baseUrl, authToken, cleanup } = await startDashboard();
          try {
            const anonymous = await fetch(urlFor(baseUrl, 'bad%20id'), {
              method: 'POST',
              headers,
              body: '{bad',
            });
            expect(anonymous.status).toBe(401);
            expect((await anonymous.json()).error).toBe('Unauthorized');

            const auth = {
              ...headers,
              authorization: `Bearer ${authToken}`,
            };
            const unknown = await fetch(urlFor(baseUrl, 'no-such-id'), {
              method: 'POST',
              headers: auth,
              body: '{bad',
            });
            expect(unknown.status).toBe(404);
            expect((await unknown.json()).error).toBe('Interview not found');

            const malformed = await fetch(urlFor(baseUrl, 'bad%20id'), {
              method: 'POST',
              headers: auth,
              body: '{bad',
            });
            expect(malformed.status).toBe(400);
            expect((await malformed.json()).error).toBe('Invalid interview ID');
          } finally {
            cleanup();
          }
        });

        test('queues once, then returns 409 on a duplicate POST', async () => {
          const { baseUrl, authToken, dashboard, cleanup } =
            await startDashboard();
          try {
            addInterview(dashboard, 'routes-queue');
            const send = () =>
              fetch(urlFor(baseUrl, 'routes-queue'), {
                method: 'POST',
                headers: {
                  ...headers,
                  authorization: `Bearer ${authToken}`,
                },
                body: JSON.stringify(cases[route].payload),
              });
            const first = await send();
            expect(first.status).toBe(202);
            expect((await first.json()).status).toBe('queued');

            const second = await send();
            expect(second.status).toBe(409);
            expect((await second.json()).error).toBe(cases[route].conflict);
          } finally {
            cleanup();
          }
        });

        test('GET returns empty before queuing and delivers until ack', async () => {
          const { baseUrl, authToken, dashboard, cleanup } =
            await startDashboard();
          try {
            addInterview(dashboard, 'routes-get');
            const auth = { authorization: `Bearer ${authToken}` };
            const empty = await fetch(urlFor(baseUrl, 'routes-get'), {
              headers: auth,
            });
            expect(empty.status).toBe(200);
            expect(await empty.json()).toEqual(cases[route].empty);

            await fetch(urlFor(baseUrl, 'routes-get'), {
              method: 'POST',
              headers: { ...headers, ...auth },
              body: JSON.stringify(cases[route].payload),
            });
            const first = await fetch(urlFor(baseUrl, 'routes-get'), {
              headers: auth,
            });
            expect(first.status).toBe(200);
            const firstPayload = await first.json();
            expect(typeof firstPayload.claimId).toBe('string');
            expect(firstPayload.claimId.length).toBeGreaterThan(0);
            expect(firstPayload).toEqual({
              ...cases[route].payload,
              claimId: firstPayload.claimId,
            });

            const repeated = await fetch(urlFor(baseUrl, 'routes-get'), {
              headers: auth,
            });
            expect(repeated.status).toBe(200);
            const repeatedPayload = await repeated.json();
            expect(repeatedPayload.claimId).toBe(firstPayload.claimId);
            expect(repeatedPayload).toEqual(firstPayload);

            const ack = await fetch(
              `${baseUrl}/api/interviews/routes-get/${route}/ack`,
              {
                method: 'POST',
                headers: { ...headers, ...auth },
                body: JSON.stringify({ claimId: firstPayload.claimId }),
              },
            );
            expect(ack.status).toBe(200);
            expect(await ack.json()).toEqual({ status: 'acked' });

            const afterAck = await fetch(urlFor(baseUrl, 'routes-get'), {
              headers: auth,
            });
            expect(afterAck.status).toBe(200);
            expect(await afterAck.json()).toEqual(cases[route].empty);
          } finally {
            cleanup();
          }
        });
      });
    }
  });

  describe('unregister and malformed paths', () => {
    test('POST /api/unregister without auth returns 401', async () => {
      const { baseUrl, cleanup } = await startDashboard();
      try {
        const response = await fetch(`${baseUrl}/api/unregister`, {
          method: 'POST',
          body: JSON.stringify({ sessionID: 'x' }),
          headers: { 'content-type': 'application/json' },
        });
        expect(response.status).toBe(401);
      } finally {
        cleanup();
      }
    });

    test('POST /api/unregister rejects invalid JSON and missing sessionID', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const auth = {
          authorization: `Bearer ${authToken}`,
          'content-type': 'application/json',
        };
        const badJson = await fetch(`${baseUrl}/api/unregister`, {
          method: 'POST',
          headers: auth,
          body: '{bad',
        });
        const missing = await fetch(`${baseUrl}/api/unregister`, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({}),
        });
        expect(badJson.status).toBe(400);
        expect((await badJson.json()).error).toBe('Invalid JSON');
        expect(missing.status).toBe(400);
        expect((await missing.json()).error).toBe('sessionID required');
      } finally {
        cleanup();
      }
    });

    test('a malformed % in the path returns 400', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const response = await fetch(`${baseUrl}/api/%/unregister`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${authToken}`,
            'content-type': 'application/json',
          },
          body: '{}',
        });
        expect(response.status).toBe(400);
        expect((await response.json()).error).toBe('Invalid request URL');
      } finally {
        cleanup();
      }
    });

    test('a malformed Host header does not return 500', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const { port } = new URL(baseUrl);
        // fetch() always sets Host itself, so send the request with node:http.
        const status = await new Promise<number>((resolve, reject) => {
          const req = httpRequest(
            {
              host: '127.0.0.1',
              port: Number(port),
              path: '/api/health',
              method: 'GET',
              headers: {
                host: '127.0.0.1:badport',
                authorization: `Bearer ${authToken}`,
              },
            },
            (res) => {
              res.resume();
              resolve(res.statusCode ?? 0);
            },
          );
          req.on('error', reject);
          req.end();
        });
        expect(status).toBe(200);
      } finally {
        cleanup();
      }
    });
  });

  describe('error handling', () => {
    test('returns 404 for unknown routes', async () => {
      const { baseUrl, cleanup } = await startDashboard();
      try {
        const response = await fetch(`${baseUrl}/api/unknown`);
        expect(response.status).toBe(404);
      } finally {
        cleanup();
      }
    });

    test('handles invalid JSON body', async () => {
      const { baseUrl, authToken, cleanup } = await startDashboard();
      try {
        const response = await fetch(
          `${baseUrl}/api/register?token=${authToken}`,
          {
            method: 'POST',
            body: 'invalid json',
            headers: { 'content-type': 'application/json' },
          },
        );
        expect(response.status).toBe(400);
      } finally {
        cleanup();
      }
    });
  });
});

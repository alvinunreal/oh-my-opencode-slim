import { describe, expect, mock, spyOn, test } from 'bun:test';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as interviewManagerFactories from '../interview/manager';
import { bindFreePort } from '../interview/test-port';
import { parseFrontmatter } from '../utils/frontmatter';
import { isInternalAdmission } from './internal-admissions';
import { createV2InterviewBridge, markerText } from './interview-bridge';

function createContext(overrides?: {
  synthetic?: (input: Record<string, unknown>) => Promise<unknown>;
  update?: (input: Record<string, unknown>) => Promise<unknown>;
  prompt?: (input: Record<string, unknown>) => Promise<unknown>;
}): any {
  return {
    session: {
      hook: mock(async () => ({ dispose() {} })),
      synthetic: overrides?.synthetic,
      update: overrides?.update,
      prompt: overrides?.prompt,
      create: mock(async () => ({ id: 'side-session' })),
    },
  };
}

describe('markerText', () => {
  test('renders args byte-exact', () => {
    expect(markerText('build a notes app')).toBe(
      '<omos-interview-command>build a notes app</omos-interview-command>',
    );
    expect(markerText('')).toBe(
      '<omos-interview-command></omos-interview-command>',
    );
  });

  test('does not mangle $-sequences in args (regression)', () => {
    // A string replacer would turn $$ into $, $& into the whole match, and
    // $` into the preceding text. Function replacer keeps them byte-exact.
    expect(markerText('pay $$ now')).toBe(
      '<omos-interview-command>pay $$ now</omos-interview-command>',
    );
    expect(markerText('a $& b')).toBe(
      '<omos-interview-command>a $& b</omos-interview-command>',
    );
    expect(markerText('a $` b')).toBe(
      '<omos-interview-command>a $` b</omos-interview-command>',
    );
  });
});

describe('v2 interview bridge', () => {
  test('replays a command across retries and tool steps without repeating its handler', async () => {
    const bridge = createV2InterviewBridge(createContext());
    const handler = mock(async (_input: any, output: any) => {
      output.parts.push({ type: 'text', text: 'expanded interview' });
    });
    bridge.service.handleCommandExecuteBefore = handler;
    const marker = {
      id: 'command',
      role: 'user',
      content: [{ type: 'text', text: markerText('idea') }],
    };
    const event = (messages: any[]) => ({
      sessionID: 'ses_replay',
      agent: 'orchestrator',
      model: {},
      system: [],
      tools: {},
      messages,
    });
    const first = event([structuredClone(marker)]);
    const retry = event([structuredClone(marker)]);
    const next = event([
      structuredClone(marker),
      {
        id: 'assistant',
        role: 'assistant',
        content: [{ type: 'tool-call', id: 'call', name: 'read', input: {} }],
      },
      {
        id: 'tool',
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            id: 'call',
            name: 'read',
            result: { type: 'text', value: 'ok' },
          },
        ],
      },
    ]);

    await bridge.handleContext(first);
    await bridge.handleContext(retry);
    await bridge.handleContext(next);
    expect(retry.messages[0].content).toEqual(first.messages[0].content);
    expect(next.messages[0].content).toEqual(first.messages[0].content);
    expect(handler).toHaveBeenCalledTimes(1);

    const restarted = createV2InterviewBridge(createContext());
    const historic = event(
      next.messages.map((message) => structuredClone(message)),
    );
    historic.messages[0] = structuredClone(marker);
    await restarted.handleContext(historic);
    expect(historic.messages[0].content).toEqual([
      { type: 'text', text: 'idea' },
    ]);
    await bridge.dispose();
    await restarted.dispose();
  });

  test('propagates v2 synthetic failures through interview continuation', async () => {
    const synthetic = mock(async () => {
      throw new Error('synthetic rejected');
    });
    const bridge = createV2InterviewBridge(createContext({ synthetic }), {
      outputFolder: `.tmp-v2-prompt-error-${Date.now()}`,
    } as never);

    await expect(
      bridge.runtime.continue('ses_prompt_error', 'Continue.'),
    ).rejects.toThrow('synthetic rejected');
    await bridge.dispose();
  });

  test('registers an add-only marker command and rewrites only the tail', async () => {
    const directory = `.tmp-v2-interview-${Date.now()}`;
    const synthetic = mock(async () => ({}));
    const update = mock(async () => ({}));
    const bridge = createV2InterviewBridge(
      createContext({ synthetic, update }),
      {
        outputFolder: directory,
      } as never,
    );
    const added: Array<{ name: string; description?: string }> = [];
    bridge.registerCommand({
      add: (def) =>
        added.push({ name: def.name, description: def.description }),
    });

    expect(added).toEqual([
      {
        name: 'interview',
        description: 'Open a localhost interview UI for a feature idea',
      },
      {
        name: 'implement',
        description: 'Read the completed interview markdown and implement it',
      },
    ]);

    const earlier = {
      id: 'old',
      role: 'user',
      content: [{ type: 'text', text: 'Earlier context' }],
    };
    const event = {
      sessionID: 'ses_v2',
      agent: 'orchestrator',
      model: {},
      system: [],
      tools: {},
      messages: [
        earlier,
        {
          id: 'tail',
          role: 'user',
          content: [
            {
              type: 'text',
              text: markerText('build a notes app'),
            },
          ],
        },
      ],
    };
    const earlierBefore = structuredClone(earlier);
    await bridge.handleContext(event);

    expect(earlier).toEqual(earlierBefore);
    expect(event.messages[1].content[0].text).toContain('build a notes app');
    expect(event.messages[1].content[0].text).toContain('<interview_state>');
    expect(synthetic).not.toHaveBeenCalled();
    await bridge.handleEvent({
      type: 'session.execution.succeeded',
      data: { sessionID: 'ses_v2' },
    });
    expect(synthetic).toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({
      sessionID: 'ses_v2',
      title: 'Interview: build a notes app',
    });

    await bridge.dispose();
    await fs.rm(`${process.cwd()}/${directory}`, {
      recursive: true,
      force: true,
    });
  });

  test('does not intercept markers when the command is disabled', async () => {
    const directory = `.tmp-v2-interview-disabled-${Date.now()}`;
    const synthetic = mock(async () => ({}));
    const update = mock(async () => ({}));
    const bridge = createV2InterviewBridge(
      createContext({ synthetic, update }),
      { outputFolder: directory } as never,
      { commandEnabled: false },
    );
    const handler = mock(async () => {});
    bridge.service.handleCommandExecuteBefore = handler;
    const trailing = {
      id: 'tail-disabled',
      role: 'user',
      content: [{ type: 'text', text: markerText('disabled idea') }],
    };
    const before = structuredClone(trailing.content);

    await bridge.handleContext({
      sessionID: 'ses_v2_disabled',
      agent: 'orchestrator',
      model: {},
      system: [],
      tools: {},
      messages: [trailing],
    });

    expect(trailing.content).toEqual(before);
    expect(bridge.getTranscript('ses_v2_disabled')).toEqual([]);
    expect(handler).not.toHaveBeenCalled();
    expect(synthetic).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    await bridge.dispose();
    await fs.rm(`${process.cwd()}/${directory}`, {
      recursive: true,
      force: true,
    });
  });

  test('uses the v2 project directory for interview files', async () => {
    const projectDir = await fs.mkdtemp(
      path.join(tmpdir(), 'v2-interview-project-'),
    );
    try {
      const outputFolder = 'specs';
      await fs.mkdir(path.join(projectDir, outputFolder));
      await fs.writeFile(
        path.join(projectDir, outputFolder, 'feature.md'),
        '# Feature\n\n## Summary\nA feature',
      );

      const bridge = createV2InterviewBridge(
        { ...createContext(), location: { directory: projectDir } },
        { outputFolder } as never,
      );
      try {
        await expect(bridge.service.listInterviewFiles()).resolves.toEqual([
          expect.objectContaining({ fileName: 'feature.md' }),
        ]);
      } finally {
        await bridge.dispose();
      }
    } finally {
      await fs.rm(projectDir, { recursive: true, force: true });
    }
  });

  test('intercepts markers when the command is enabled', async () => {
    const directory = `.tmp-v2-interview-enabled-${Date.now()}`;
    const synthetic = mock(async () => ({}));
    const update = mock(async () => ({}));
    const bridge = createV2InterviewBridge(
      createContext({ synthetic, update }),
      { outputFolder: directory } as never,
      { commandEnabled: true },
    );
    const handler = mock(async () => {});
    bridge.service.handleCommandExecuteBefore = handler;
    const trailing = {
      id: 'tail-enabled',
      role: 'user',
      content: [
        { type: 'text', text: markerText('enabled idea') },
        { type: 'text', text: '[chair] guard', synthetic: true },
      ],
    };

    await bridge.handleContext({
      sessionID: 'ses_v2_enabled',
      agent: 'orchestrator',
      model: {},
      system: [],
      tools: {},
      messages: [trailing],
    });

    expect(handler).toHaveBeenCalled();
    expect(trailing.content[0]?.text).not.toBe(markerText('enabled idea'));
    expect(trailing.content[1]).toEqual({
      type: 'text',
      text: '[chair] guard',
      synthetic: true,
    });
    await bridge.dispose();
    await fs.rm(`${process.cwd()}/${directory}`, {
      recursive: true,
      force: true,
    });
  });

  test('registerCommand is a no-op when the draft has no add', async () => {
    const bridge = createV2InterviewBridge(createContext());
    expect(() => bridge.registerCommand({} as never)).not.toThrow();
    await bridge.dispose();
  });

  test('expands interview and implement markers behind an annotation', async () => {
    for (const [name, marker] of [
      ['interview', markerText('idea')],
      ['implement', '<omos-implement-command>idea</omos-implement-command>'],
    ]) {
      const bridge = createV2InterviewBridge(createContext());
      const handler = mock(async (_input: any, output: any) => {
        output.parts.push({ type: 'text', text: 'expanded' });
      });
      bridge.service.handleCommandExecuteBefore = handler;
      const message = {
        id: `tagged-${name}`,
        role: 'user',
        content: [{ type: 'text', text: `§1232§ ${marker}` }],
      };

      await bridge.handleContext({
        sessionID: 'ses_tagged',
        agent: 'orchestrator',
        model: {},
        system: [],
        tools: {},
        messages: [message],
      });

      expect(handler.mock.calls[0]?.[0]).toEqual({
        command: name,
        sessionID: 'ses_tagged',
        arguments: 'idea',
      });
      expect(message.content).toEqual([
        { type: 'text', text: '§1232§ expanded' },
      ]);
      await bridge.dispose();
    }
  });

  test('embedded interview markers are not dispatched (whole-text anchor)', async () => {
    const synthetic = mock(async () => ({}));
    const bridge = createV2InterviewBridge(createContext({ synthetic }), {
      outputFolder: `.tmp-v2-embedded-${Date.now()}`,
    } as never);
    const trailing = {
      id: 't',
      role: 'user',
      content: [
        {
          type: 'text',
          text: `before ${markerText('hijack')} after`,
        },
      ],
    };
    const before = structuredClone(trailing.content);

    await bridge.handleContext({
      sessionID: 'ses_embed',
      agent: 'orchestrator',
      model: {},
      system: [],
      tools: {},
      messages: [trailing],
    });

    expect(trailing.content).toEqual(before);
    expect(synthetic).not.toHaveBeenCalled();
    await bridge.dispose();
  });

  test('continue admits a tracked synthetic update without switching agents', async () => {
    const calls: Array<{ method: string; input: Record<string, unknown> }> = [];
    const track =
      (method: string) =>
      async (input: Record<string, unknown>): Promise<unknown> => {
        calls.push({ method, input });
        return {};
      };
    const bridge = createV2InterviewBridge({
      session: {
        get: async () => ({ agent: 'coworker' }),
        prompt: track('prompt'),
        synthetic: track('synthetic'),
        switchAgent: track('switchAgent'),
      },
    } as never);

    await bridge.runtime.continue('ses_c', 'go on');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: 'synthetic',
      input: {
        sessionID: 'ses_c',
        id: expect.any(String),
        text: 'go on',
        description: 'Interview update',
        resume: true,
      },
    });
    expect(isInternalAdmission('ses_c', calls[0].input.id as string)).toBe(
      true,
    );
    await bridge.dispose();
  });

  test('runtime methods probe the v2 session domain with flat inputs', async () => {
    const calls: Array<{ method: string; input: Record<string, unknown> }> = [];
    const track =
      (method: string) =>
      async (input: Record<string, unknown>): Promise<unknown> => {
        calls.push({ method, input });
        return {};
      };
    const bridge = createV2InterviewBridge({
      session: {
        prompt: track('prompt'),
        synthetic: track('synthetic'),
        switchAgent: track('switchAgent'),
        update: track('update'),
      },
    } as never);

    await bridge.runtime.notify(
      'ses_n',
      '⎔ Interview UI ready\n\nOpen: http://127.0.0.1:43211/interview/id\n\n[system status: continue without acknowledging this notification]',
    );
    expect(calls).toContainEqual({
      method: 'synthetic',
      // resume:false = admit the interview URL without waking the session
      // (v1's noReply prompt equivalent; no agent turn, no double-send).
      input: {
        sessionID: 'ses_n',
        text: '⎔ Interview UI ready\n\nOpen: http://127.0.0.1:43211/interview/id\n\n[system status: continue without acknowledging this notification]',
        description:
          '⎔ Interview UI ready · Open: http://127.0.0.1:43211/interview/id',
        resume: false,
      },
    });

    await bridge.runtime.rename('ses_r', 'Interview: x');
    expect(calls).toContainEqual({
      method: 'update',
      input: { sessionID: 'ses_r', title: 'Interview: x' },
    });

    await bridge.dispose();
  });

  test('notify is a no-op (no prompt fallback) when synthetic is unavailable', async () => {
    const prompt = mock(async () => ({}));
    const bridge = createV2InterviewBridge({
      session: { prompt },
    } as never);
    await bridge.runtime.notify('ses_f', 'hey');
    expect(prompt).not.toHaveBeenCalled();
    await bridge.dispose();
  });

  test('rename logs and skips when unavailable', async () => {
    const prompt = mock(async () => ({}));
    const bridge = createV2InterviewBridge({
      session: { prompt },
    } as never);
    await expect(
      bridge.runtime.rename('ses_ru', 'Interview: x'),
    ).resolves.toBeUndefined();
    expect(prompt).not.toHaveBeenCalled();
    await bridge.dispose();
  });

  test('snapshots transcript before downstream part injection', async () => {
    const directory = `.tmp-v2-interview-snap-${Date.now()}`;
    const bridge = createV2InterviewBridge(createContext(), {
      outputFolder: directory,
    } as never);
    const event = {
      sessionID: 'ses_snapshot',
      agent: 'orchestrator',
      model: {},
      system: [],
      tools: {},
      messages: [
        {
          id: 'answer',
          role: 'user',
          content: [{ type: 'text', text: markerText('the answer') }],
        },
      ],
    };

    await bridge.handleContext(event);
    const captured = bridge.getTranscript('ses_snapshot');
    event.messages[0].content.push({
      type: 'text',
      text: 'injected by downstream transform',
      synthetic: true,
      metadata: { source: 'bridge-test' },
    } as { type: string; text: string });

    expect(captured[0]?.parts?.[0]?.text).toContain('the answer');
    expect(
      captured[0]?.parts?.some(
        (part) => part.text === 'injected by downstream transform',
      ),
    ).toBe(false);
    await bridge.dispose();
    await fs.rm(`${process.cwd()}/${directory}`, {
      recursive: true,
      force: true,
    });
  });

  test('maps v2 session.execution lifecycle into a turn notice', async () => {
    const directory = `.tmp-v2-interview-exec-${Date.now()}`;
    const synthetic = mock(async () => ({}));
    const bridge = createV2InterviewBridge(createContext({ synthetic }), {
      outputFolder: directory,
    } as never);
    await bridge.handleContext({
      sessionID: 'ses_exec',
      agent: 'orchestrator',
      model: {},
      system: [],
      tools: {},
      messages: [
        {
          id: 'u',
          role: 'user',
          content: [{ type: 'text', text: markerText('exec idea') }],
        },
      ],
    });
    expect(bridge.service.getActiveInterviewId('ses_exec')).not.toBeNull();

    await bridge.handleEvent({
      type: 'session.text.ended',
      data: {
        sessionID: 'ses_exec',
        assistantMessageID: 'msg-1',
        ordinal: 0,
        text: 'Done.',
      },
    });

    // Live v2 emits execution.started (busy) before the turn's tool submit.
    await bridge.handleEvent({
      type: 'session.execution.started',
      properties: { sessionID: 'ses_exec' },
    });
    const applied = await bridge.service.submitState(
      'ses_exec',
      {
        summary: 'Exec spec',
        questions: [{ id: 'q-1', question: 'Q?' }],
      },
      'msg-1',
    );
    expect(applied.ok).toBe(true);
    await bridge.handleEvent({
      type: 'session.execution.succeeded',
      properties: { sessionID: 'ses_exec' },
    });

    const calls = synthetic.mock.calls as unknown as Array<[{ text?: string }]>;
    const notices = calls.map((call) => String(call[0]?.text ?? ''));
    expect(notices.some((text) => text.includes('⎔ Spec updated'))).toBe(true);
    await bridge.dispose();
    await fs.rm(`${process.cwd()}/${directory}`, {
      recursive: true,
      force: true,
    });
  });

  test('projects text events and removes a deleted session', async () => {
    const directory = `.tmp-v2-interview-text-${Date.now()}`;
    const bridge = createV2InterviewBridge(createContext(), {
      outputFolder: directory,
    } as never);
    await bridge.handleContext({
      sessionID: 'ses_text',
      agent: 'orchestrator',
      model: {},
      system: [],
      tools: {},
      messages: [
        {
          id: 'u',
          role: 'user',
          content: [{ type: 'text', text: markerText('hello') }],
        },
      ],
    });
    await bridge.handleEvent({
      type: 'session.text.ended',
      properties: {
        sessionID: 'ses_text',
        assistantMessageID: 'msg-1',
        ordinal: 0,
        text: 'one',
      },
    });
    await bridge.handleEvent({
      type: 'session.text.ended',
      properties: {
        sessionID: 'ses_text',
        assistantMessageID: 'msg-1',
        ordinal: 1,
        text: ' two',
      },
    });
    await bridge.handleEvent({
      type: 'session.text.ended',
      properties: {
        sessionID: 'ses_text',
        assistantMessageID: 'msg-2',
        ordinal: 0,
        text: 'next',
      },
    });
    expect(
      bridge
        .getTranscript('ses_text')
        .slice(-2)
        .map((message) => message.parts),
    ).toEqual([
      [
        { type: 'text', text: 'one' },
        { type: 'text', text: ' two' },
      ],
      [{ type: 'text', text: 'next' }],
    ]);

    await bridge.handleEvent({
      type: 'session.deleted',
      properties: { sessionID: 'ses_text' },
    });
    expect(bridge.getTranscript('ses_text')).toEqual([]);
    await bridge.dispose();
    await fs.rm(`${process.cwd()}/${directory}`, {
      recursive: true,
      force: true,
    });
  });

  test('resolves sessionID from live `data`-keyed events (text + deletion)', async () => {
    // Live v2 hosts key the event payload under `data`; reading only
    // `event.properties` left handleEvent dead on live v2 for ALL events.
    const directory = `.tmp-v2-interview-live-${Date.now()}`;
    const bridge = createV2InterviewBridge(createContext(), {
      outputFolder: directory,
    } as never);
    await bridge.handleContext({
      sessionID: 'ses_live',
      agent: 'orchestrator',
      model: {},
      system: [],
      tools: {},
      messages: [
        {
          id: 'u',
          role: 'user',
          content: [{ type: 'text', text: markerText('hello') }],
        },
      ],
    });
    await bridge.handleEvent({
      type: 'session.text.ended',
      data: {
        sessionID: 'ses_live',
        assistantMessageID: 'msg-live',
        ordinal: 0,
        text: 'from data',
      },
    });
    expect(bridge.getTranscript('ses_live').at(-1)?.parts?.[0]?.text).toBe(
      'from data',
    );

    await bridge.handleEvent({
      type: 'session.deleted',
      data: { sessionID: 'ses_live' },
    });
    expect(bridge.getTranscript('ses_live')).toEqual([]);
    await bridge.dispose();
    await fs.rm(`${process.cwd()}/${directory}`, {
      recursive: true,
      force: true,
    });
  });

  test('ignores text streams for sessions that are not interviews', async () => {
    const bridge = createV2InterviewBridge(createContext());
    await bridge.handleContext({
      sessionID: 'ses_plain',
      agent: 'orchestrator',
      model: {},
      system: [],
      tools: {},
      messages: [
        {
          id: 'u',
          role: 'user',
          content: [{ type: 'text', text: 'hello' }],
        },
      ],
    });
    await bridge.handleEvent({
      type: 'session.text.ended',
      properties: {
        sessionID: 'ses_plain',
        assistantMessageID: 'msg-plain',
        ordinal: 0,
        text: 'ignored',
      },
    });
    expect(bridge.getTranscript('ses_plain')).toEqual([]);
    await bridge.dispose();
  });

  test('shares one configured dashboard across multiple v2 sessions', async () => {
    const directory = `.tmp-v2-dashboard-${Date.now()}`;
    const { port, server } = await bindFreePort();
    const config = {
      outputFolder: directory,
      dashboard: true,
      port,
    } as never;
    const synthetic1 = mock(async () => ({}));
    const synthetic2 = mock(async () => ({}));
    const bridge1 = createV2InterviewBridge(
      createContext({ synthetic: synthetic1 }),
      config,
      { server },
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    const bridge2 = createV2InterviewBridge(
      createContext({ synthetic: synthetic2 }),
      config,
    );

    try {
      const createEvent = (sessionID: string, idea: string) => ({
        sessionID,
        agent: 'orchestrator',
        model: {},
        system: [],
        tools: {},
        messages: [
          {
            id: `${sessionID}-command`,
            role: 'user',
            content: [
              {
                type: 'text',
                text: markerText(idea),
              },
            ],
          },
        ],
      });

      const event1 = createEvent('v2-session-1', 'first dashboard idea');
      const event2 = createEvent('v2-session-2', 'second dashboard idea');
      await bridge1.handleContext(event1);
      await bridge2.handleContext(event2);
      await bridge1.handleEvent({
        type: 'session.execution.succeeded',
        data: { sessionID: 'v2-session-1' },
      });
      await bridge2.handleEvent({
        type: 'session.execution.succeeded',
        data: { sessionID: 'v2-session-2' },
      });

      expect(
        synthetic1.mock.calls.some(([notice]) =>
          notice.text.includes(`http://127.0.0.1:${port}/interview/`),
        ),
      ).toBe(true);
      expect(
        synthetic2.mock.calls.some(([notice]) =>
          notice.text.includes(`http://127.0.0.1:${port}/interview/`),
        ),
      ).toBe(true);
    } finally {
      await bridge1.dispose();
      await bridge2.dispose();
      // Safety net: close the held server if the dashboard never adopted it.
      if (server.listening) {
        server.closeAllConnections();
        server.close();
      }
      await fs.rm(`${process.cwd()}/${directory}`, {
        recursive: true,
        force: true,
      });
    }
  });

  test('unrelated lifecycle events never construct the manager', async () => {
    const managerSpy = spyOn(
      interviewManagerFactories,
      'createInterviewManager',
    );
    const bridge = createV2InterviewBridge(createContext());
    try {
      await bridge.handleEvent({
        type: 'session.execution.started',
        data: { sessionID: 'ses_unrelated' },
      });
      await bridge.handleEvent({
        type: 'session.text.ended',
        data: {
          sessionID: 'ses_unrelated',
          assistantMessageID: 'msg-1',
          ordinal: 0,
          text: 'ignored',
        },
      });
      await bridge.handleEvent({
        type: 'session.status',
        data: { sessionID: 'ses_unrelated', status: { type: 'idle' } },
      });
      await bridge.handleEvent({
        type: 'session.deleted',
        data: { sessionID: 'ses_unrelated' },
      });
      expect(managerSpy).not.toHaveBeenCalled();
      expect(bridge.submitService.getActiveInterviewId('ses_unrelated')).toBe(
        null,
      );
      expect(
        await bridge.submitService.submitState('ses_unrelated', {
          summary: 'Spec',
          questions: [],
        }),
      ).toEqual({
        ok: false,
        message: '⎔ Interview state rejected: no active interview',
      });
      expect(managerSpy).not.toHaveBeenCalled();
      await bridge.dispose();
      expect(managerSpy).not.toHaveBeenCalled();
      // A disposed bridge cannot reactivate: no manager is built, and neither
      // the service getter nor the submit facade revives one.
      expect(bridge.submitService.getActiveInterviewId('ses_unrelated')).toBe(
        null,
      );
      expect(
        await bridge.submitService.submitState('ses_unrelated', {
          summary: 'Spec',
          questions: [],
        }),
      ).toEqual({
        ok: false,
        message: '⎔ Interview state rejected: no active interview',
      });
      expect(() => bridge.service).toThrow('[v2][interview] bridge disposed');
      expect(managerSpy).not.toHaveBeenCalled();
    } finally {
      managerSpy.mockRestore();
    }
  });

  test('a plain context does not construct the manager', async () => {
    const managerSpy = spyOn(
      interviewManagerFactories,
      'createInterviewManager',
    );
    const bridge = createV2InterviewBridge(createContext());
    try {
      await bridge.handleContext({
        sessionID: 'ses_plain_context',
        agent: 'orchestrator',
        model: {},
        system: [],
        tools: {},
        messages: [
          {
            id: 'u',
            role: 'user',
            content: [{ type: 'text', text: 'just a question' }],
          },
        ],
      });
      await bridge.handleEvent({
        type: 'session.execution.succeeded',
        data: { sessionID: 'ses_plain_context' },
      });
      expect(bridge.getTranscript('ses_plain_context')).toEqual([]);
      expect(managerSpy).not.toHaveBeenCalled();
    } finally {
      await bridge.dispose();
      managerSpy.mockRestore();
    }
  });

  test('disposal fences an in-flight command and late runtime calls', async () => {
    const synthetic = mock(async () => ({}));
    const update = mock(async () => ({}));
    const bridge = createV2InterviewBridge(
      createContext({ synthetic, update }),
    );
    let enter!: () => void;
    let resume!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const held = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const command = spyOn(
      bridge.service,
      'handleCommandExecuteBefore',
    ).mockImplementation(async (_input, output) => {
      enter();
      await held;
      await bridge.runtime.notify('ses_dispose_command', 'late notice');
      output.parts.push({ type: 'text', text: 'expanded command' });
    });
    const context = {
      sessionID: 'ses_dispose_command',
      agent: 'orchestrator',
      model: {},
      system: [],
      tools: {},
      messages: [
        {
          id: 'held-command',
          role: 'user',
          content: [{ type: 'text', text: markerText('held idea') }],
        },
        {
          id: 'late-command',
          role: 'user',
          content: [{ type: 'text', text: markerText('late idea') }],
        },
      ],
    };
    const handling = bridge.handleContext(context);
    try {
      await entered;
      await bridge.dispose();
      resume();
      await handling;
      expect(bridge.getTranscript(context.sessionID)).toEqual([]);
      await bridge.runtime.notify(context.sessionID, 'another late notice');
      await bridge.runtime.rename(context.sessionID, 'late rename');
      await expect(
        bridge.runtime.continue(context.sessionID, 'late continuation'),
      ).rejects.toThrow('bridge disposed');
      expect(synthetic).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(() => bridge.service).toThrow('bridge disposed');
    } finally {
      resume();
      await handling;
      await bridge.dispose();
      command.mockRestore();
    }
  });

  test('cold deletion results are bounded and incomplete cleanup is retried', async () => {
    const scan = spyOn(fs, 'readdir').mockResolvedValue([]);
    const bridge = createV2InterviewBridge(createContext());
    const deleted = (sessionID: string) =>
      bridge.handleEvent({ type: 'session.deleted', data: { sessionID } });
    try {
      await deleted('ses_oldest');
      await deleted('ses_oldest');
      expect(scan).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 512; i++) await deleted(`ses_deleted_${i}`);
      await deleted('ses_deleted_511');
      expect(scan).toHaveBeenCalledTimes(513);
      await deleted('ses_oldest');
      expect(scan).toHaveBeenCalledTimes(514);
      scan.mockRejectedValueOnce(
        Object.assign(new Error('temporary scan error'), { code: 'EIO' }),
      );
      await deleted('ses_retry');
      await deleted('ses_retry');
      await deleted('ses_retry');
      expect(scan).toHaveBeenCalledTimes(516);
    } finally {
      await bridge.dispose();
      scan.mockRestore();
    }
  });

  test('the first /interview use constructs the manager exactly once', async () => {
    const directory = `.tmp-v2-interview-lazy-${Date.now()}`;
    const managerSpy = spyOn(
      interviewManagerFactories,
      'createInterviewManager',
    );
    const synthetic = mock(async () => ({}));
    const bridge = createV2InterviewBridge(createContext({ synthetic }), {
      outputFolder: directory,
    } as never);
    const event = {
      sessionID: 'ses_lazy',
      agent: 'orchestrator',
      model: {},
      system: [],
      tools: {},
      messages: [
        {
          id: 'cmd',
          role: 'user',
          content: [{ type: 'text', text: markerText('lazy idea') }],
        },
      ],
    };
    try {
      expect(managerSpy).not.toHaveBeenCalled();
      await bridge.handleContext(event);
      expect(managerSpy).toHaveBeenCalledTimes(1);
      expect(bridge.submitService.getActiveInterviewId('ses_lazy')).not.toBe(
        null,
      );
      // The submitState facade delegates to the very same manager.
      expect(
        (
          await bridge.submitService.submitState('ses_lazy', {
            summary: 'Facade spec',
            questions: [],
          })
        ).ok,
      ).toBe(true);
      // A repeat marker replay reuses the cached expansion, no new manager.
      await bridge.handleContext(structuredClone(event));
      expect(managerSpy).toHaveBeenCalledTimes(1);
      // The public service getter also reuses it.
      expect(bridge.service.handleCommandExecuteBefore).toBeFunction();
      expect(managerSpy).toHaveBeenCalledTimes(1);
      await bridge.dispose();
      // Disposing a used bridge never constructs a replacement manager.
      expect(managerSpy).toHaveBeenCalledTimes(1);
      await bridge.handleEvent({
        type: 'session.execution.succeeded',
        data: { sessionID: 'ses_lazy' },
      });
      expect(managerSpy).toHaveBeenCalledTimes(1);
      // Disposal is terminal for both surfaces: nothing reactivates and no
      // replacement manager appears.
      expect(bridge.submitService.getActiveInterviewId('ses_lazy')).toBeNull();
      expect(
        await bridge.submitService.submitState('ses_lazy', {
          summary: 'Facade spec',
          questions: [],
        }),
      ).toEqual({
        ok: false,
        message: '⎔ Interview state rejected: no active interview',
      });
      expect(() => bridge.service).toThrow('[v2][interview] bridge disposed');
    } finally {
      managerSpy.mockRestore();
      await fs.rm(`${process.cwd()}/${directory}`, {
        recursive: true,
        force: true,
      });
    }
  });

  test('an explicitly configured dashboard starts eagerly', async () => {
    const directory = `.tmp-v2-interview-eager-${Date.now()}`;
    const { port, server } = await bindFreePort();
    const managerSpy = spyOn(
      interviewManagerFactories,
      'createInterviewManager',
    );
    const bridge = createV2InterviewBridge(
      createContext(),
      { outputFolder: directory, dashboard: true, port } as never,
      { server },
    );
    try {
      expect(managerSpy).toHaveBeenCalledTimes(1);
      expect(bridge.submitService.getActiveInterviewId('ses_eager')).toBeNull();
      await bridge.dispose();
      expect(managerSpy).toHaveBeenCalledTimes(1);
    } finally {
      managerSpy.mockRestore();
      // Safety net: close the held server if the dashboard never adopted it.
      if (server.listening) {
        server.closeAllConnections();
        server.close();
      }
      await fs.rm(`${process.cwd()}/${directory}`, {
        recursive: true,
        force: true,
      });
    }
  });

  test('a pre-marker execution event keeps the command turn lifecycle intact', async () => {
    const directory = `.tmp-v2-interview-preturn-${Date.now()}`;
    const synthetic = mock(async () => ({}));
    const bridge = createV2InterviewBridge(createContext({ synthetic }), {
      outputFolder: directory,
    } as never);
    const sessionID = 'ses_premarker';
    try {
      // Before the first marker the bridge is cold; the event is dropped and
      // the manager is not constructed.
      await bridge.handleEvent({
        type: 'session.execution.started',
        data: { sessionID },
      });
      await bridge.handleContext({
        sessionID,
        agent: 'orchestrator',
        model: {},
        system: [],
        tools: {},
        messages: [
          {
            id: 'cmd',
            role: 'user',
            content: [{ type: 'text', text: markerText('pre marker idea') }],
          },
        ],
      });
      // No second started event arrives before inference. The context must
      // preserve the native busy state that preceded lazy construction.
      expect(bridge.service.isSessionIdle(sessionID)).toBe(false);
      const interviewID = bridge.service.getActiveInterviewId(sessionID);
      if (!interviewID) throw new Error('Interview did not start');
      await expect(
        bridge.service.handleNudgeAction(interviewID, 'confirm-complete'),
      ).rejects.toThrow('Interview session is busy');
      const applied = await bridge.service.submitState(
        sessionID,
        { summary: 'Pre marker spec', questions: [] },
        'msg-pre',
      );
      expect(applied.ok).toBe(true);
      await bridge.handleEvent({
        type: 'session.execution.succeeded',
        data: { sessionID },
      });
      expect(bridge.service.isSessionIdle(sessionID)).toBe(true);
      const notices = synthetic.mock.calls.map((call) =>
        String(call[0]?.text ?? ''),
      );
      expect(
        notices.filter((text) => text.includes('⎔ Spec updated')),
      ).toHaveLength(1);
    } finally {
      await bridge.dispose();
      await fs.rm(`${process.cwd()}/${directory}`, {
        recursive: true,
        force: true,
      });
    }
  });

  test('deleting a persisted owner releases the document without a manager', async () => {
    const projectDir = await fs.mkdtemp(
      path.join(tmpdir(), 'v2-interview-owner-'),
    );
    const outputFolder = 'specs';
    const managerSpy = spyOn(
      interviewManagerFactories,
      'createInterviewManager',
    );
    const ownerPath = path.join(projectDir, outputFolder, 'draft.md');
    const foreignPath = path.join(projectDir, outputFolder, 'other.md');
    const doc = (sessionID: string, body: string) =>
      [
        '---',
        `sessionID: ${sessionID}`,
        'baseMessageCount: 2',
        'updatedAt: 2026-01-01T00:00:00.000Z',
        'version: 1.0',
        'date_created: 2026-01-01',
        'owner: agent',
        'tags: [spec, diagnostic]',
        '---',
        '',
        body,
      ].join('\n');
    await fs.mkdir(path.join(projectDir, outputFolder), { recursive: true });
    await fs.writeFile(
      ownerPath,
      doc(
        'ses_owner',
        '# Draft\n\n## Current spec\n\nBody\n\n## Q&A history\n',
      ),
    );
    await fs.writeFile(
      foreignPath,
      doc(
        'ses_other',
        '# Other\n\n## Current spec\n\nBody\n\n## Q&A history\n',
      ),
    );

    const bridge = createV2InterviewBridge(
      { ...createContext(), location: { directory: projectDir } } as never,
      { outputFolder } as never,
    );
    try {
      // Restart-shaped state: no manager, empty maps, persisted owner.
      await bridge.handleEvent({
        type: 'session.deleted',
        data: { sessionID: 'ses_owner' },
      });
      expect(managerSpy).not.toHaveBeenCalled();
      const released = await fs.readFile(ownerPath, 'utf8');
      expect(parseFrontmatter(released)?.sessionID).toBeUndefined();
      const foreign = await fs.readFile(foreignPath, 'utf8');
      expect(parseFrontmatter(foreign)?.sessionID).toBe('ses_other');
      const scanSpy = spyOn(fs, 'readdir');
      try {
        await bridge.handleEvent({
          type: 'session.deleted',
          data: { sessionID: 'ses_owner' },
        });
        expect(scanSpy).not.toHaveBeenCalled();
      } finally {
        scanSpy.mockRestore();
      }
    } finally {
      await bridge.dispose();
      managerSpy.mockRestore();
      await fs.rm(projectDir, { recursive: true, force: true });
    }
  });

  test('a manager-backed deletion still follows the manager path', async () => {
    const projectDir = await fs.mkdtemp(
      path.join(tmpdir(), 'v2-interview-managed-delete-'),
    );
    const outputFolder = 'specs';
    const ownerPath = path.join(projectDir, outputFolder, 'managed.md');
    await fs.mkdir(path.join(projectDir, outputFolder), { recursive: true });
    await fs.writeFile(
      ownerPath,
      [
        '---',
        'sessionID: ses_managed',
        'baseMessageCount: 0',
        'updatedAt: 2026-01-01T00:00:00.000Z',
        'version: 1.0',
        'date_created: 2026-01-01',
        'owner: agent',
        'tags: [spec, diagnostic]',
        '---',
        '',
        '# Managed\n\n## Current spec\n\nBody\n\n## Q&A history\n',
      ].join('\n'),
    );
    const bridge = createV2InterviewBridge(
      {
        ...createContext(),
        location: { directory: projectDir },
      } as never,
      { outputFolder } as never,
    );
    try {
      // Opening an interview constructs the manager; deletions must still
      // reach it so the service's abandonment bookkeeping runs.
      await bridge.handleContext({
        sessionID: 'ses_managed',
        agent: 'orchestrator',
        model: {},
        system: [],
        tools: {},
        messages: [
          {
            id: 'cmd',
            role: 'user',
            content: [{ type: 'text', text: markerText('managed idea') }],
          },
        ],
      });
      expect(bridge.service.getActiveInterviewId('ses_managed')).not.toBeNull();
      await bridge.handleEvent({
        type: 'session.deleted',
        data: { sessionID: 'ses_managed' },
      });
      expect(bridge.getTranscript('ses_managed')).toEqual([]);
      expect(bridge.service.getActiveInterviewId('ses_managed')).toBeNull();
    } finally {
      await bridge.dispose();
      await fs.rm(projectDir, { recursive: true, force: true });
    }
  });
});

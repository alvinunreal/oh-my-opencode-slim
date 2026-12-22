import { describe, expect, mock, test } from 'bun:test';
import type { PluginInput } from '@opencode-ai/plugin';
import { createTimerHarness, tick } from '../../utils/test-timers';
import { wrapCouncilSubagent } from '../../v2/delegation';
import { CouncilSeatsRequiredError, createCouncilSeatHook } from './index';

const PARENT = 'ses_parent';
const CHILD = 'ses_child';
const BETA = 'ses_beta';
const LABEL = 'councillor-alpha';
const ANSWER = 'Seat answer.\n  Indented detail.';
const NOW = 300;

function hostInfo(overrides: Record<string, unknown> = {}) {
  return {
    id: CHILD,
    parentID: PARENT,
    agent: LABEL,
    outcome: 'succeeded',
    time: { idle: 90 },
    ...overrides,
  };
}

function user(at: number) {
  return { info: { id: `user-${at}`, role: 'user', time: { created: at } } };
}

function answer(at: number, text = ANSWER) {
  return {
    info: {
      id: `answer-${at}`,
      role: 'assistant',
      time: { created: at, completed: at + 1 },
    },
    parts: [{ type: 'text', text }],
  };
}

function pluginInput(
  session: object,
  experimental: {
    wait?: (input: unknown, options?: unknown) => Promise<void>;
  } = {
    wait: async () => {},
  },
) {
  return {
    client: { session },
    directory: '/fixture',
    experimental_v2: experimental,
  } as unknown as PluginInput;
}

function fakeHost({
  get = ({ path: { id } }: { path: { id: string } }) => ({
    data: hostInfo({ id }),
  }),
  messages = () => ({ data: [user(50), answer(60)] }),
  wait = mock(async () => {}),
  now = () => NOW,
}: {
  get?: (input: unknown) => unknown;
  messages?: (input: unknown) => unknown;
  wait?: (input: unknown, options?: unknown) => Promise<void>;
  now?: () => number;
} = {}) {
  const session = { get: mock(get), messages: mock(messages) };
  const { prepare } = createCouncilSeatHook(pluginInput(session, { wait }), {
    now,
    timers: createTimerHarness(),
  });
  return { prepare, ...session, wait };
}

function prompt(refs = CHILD) {
  return { agent: 'council', prompt: `Question?\nSeats: ${refs}` };
}

function context(signal = new AbortController().signal) {
  return { sessionID: PARENT, signal };
}

describe('Council native seat join', () => {
  test('leaves non-Council calls byte-identically untouched', async () => {
    const host = fakeHost();
    const raw = { agent: 'explorer', prompt: 'Question?\nSeats: ses_child' };
    expect(await host.prepare(raw, context())).toBe(raw);
    expect(host.get).not.toHaveBeenCalled();
    expect(host.wait).not.toHaveBeenCalled();
  });

  test.each([
    ['missing', 'Question without refs'],
    ['empty', 'Question?\nSeats: ,  ,'],
    ['blank final', `Question?\nSeats: ${CHILD}\nSeats:   `],
  ])(
    'rejects a delegated Council call with a %s seat list',
    async (_, text) => {
      const host = fakeHost();
      await expect(
        host.prepare({ agent: 'council', prompt: text }, context()),
      ).rejects.toBeInstanceOf(CouncilSeatsRequiredError);
      expect(host.wait).not.toHaveBeenCalled();
    },
  );

  test('waits for every distinct seat once and renders first-reference order', async () => {
    const order: string[] = [];
    const host = fakeHost({
      get: ({ path: { id } }) => {
        order.push(`get:${id}`);
        return {
          data: hostInfo({
            id,
            agent: id === CHILD ? `  ${LABEL} \t` : 'councillor-beta',
          }),
        };
      },
      messages: ({ path: { id } }) => ({
        data: [user(50), answer(60, id === CHILD ? ANSWER : 'Beta answer.')],
      }),
      wait: async ({ sessionID }) => {
        order.push(`wait:${sessionID}`);
      },
    });
    const result = (await host.prepare(
      prompt(`${CHILD}, ${BETA}, ${CHILD}`),
      context(),
    )) as { prompt: string };
    expect(result.prompt).toBe(
      `Question?\n\n## Seat: ${LABEL}\n${ANSWER}\n\n## Seat: councillor-beta\nBeta answer.`,
    );
    expect(order.slice(0, 2)).toEqual([`get:${CHILD}`, `get:${BETA}`]);
    expect(order.filter((entry) => entry.startsWith('wait:'))).toEqual([
      `wait:${CHILD}`,
      `wait:${BETA}`,
    ]);
    expect(order.slice(2, 4)).toEqual([`wait:${CHILD}`, `wait:${BETA}`]);
    expect(order.slice(4)).toEqual([`get:${CHILD}`, `get:${BETA}`]);
  });

  test('rejects a seat still incomplete after native settlement', async () => {
    const host = fakeHost({
      get: () => ({ data: hostInfo({ outcome: undefined, time: {} }) }),
    });
    await expect(host.prepare(prompt(), context())).rejects.toThrow(
      'still running',
    );
  });

  test.each([
    ['failed', { outcome: 'failed' }],
    ['interrupted', { outcome: 'interrupted' }],
    ['empty terminal', { outcome: 'succeeded', time: { idle: 90 } }],
  ])('rejects when every seat is %s with no usable reply', async (_, info) => {
    const host = fakeHost({
      get: () => ({ data: hostInfo(info) }),
      messages: () => ({ data: [user(50), answer(60, ' \t\n')] }),
    });
    await expect(host.prepare(prompt(), context())).rejects.toThrow(
      'No Council seat produced a usable final reply',
    );
  });

  test.each([
    [
      'foreign parent',
      () => ({ data: hostInfo({ parentID: 'ses_other' }) }),
      'session belongs to another parent',
    ],
    [
      'unreadable session',
      () => ({ error: 'unavailable' }),
      'session unreadable',
    ],
    [
      'calling session',
      () => ({ data: hostInfo({ id: PARENT, parentID: PARENT }) }),
      'Council seat cannot be the calling session',
    ],
  ])('rejects %s before waiting', async (_, get, message) => {
    const host = fakeHost({ get });
    await expect(
      host.prepare(prompt(_ === 'calling session' ? PARENT : CHILD), context()),
    ).rejects.toThrow(message);
    expect(host.wait).not.toHaveBeenCalled();
  });

  test('cancels its waits from the host call signal', async () => {
    const controller = new AbortController();
    const host = fakeHost({
      wait: (_input, options) => {
        const signal = (options as { signal: AbortSignal }).signal;
        if (signal.aborted) return Promise.reject(signal.reason);
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
        });
      },
    });
    const pending = host.prepare(prompt(), context(controller.signal));
    controller.abort(new Error('stopped'));
    await expect(pending).rejects.toThrow('stopped');
  });

  function compactedSeat({
    idleAt = 90,
    outcome = 'succeeded',
    text = ANSWER,
    withAssistant = true,
  } = {}) {
    return {
      info: hostInfo({
        outcome,
        time: { busy: 50, idle: idleAt, updated: idleAt - 1 },
      }),
      transcript: {
        data: [
          {
            info: {
              id: 'compact',
              role: 'compaction',
              sourceType: 'compaction',
              status: 'completed',
              time: { created: 40 },
            },
            parts: [{ type: 'text', text: 'summary only; not seat input' }],
          },
          ...(withAssistant ? [answer(50, text)] : []),
          {
            info: {
              id: 'idle',
              role: 'system',
              sourceType: 'idle',
              outcome,
              time: { created: idleAt },
            },
            parts: [],
          },
        ],
      },
    };
  }

  test('prepares the actual reply from a compacted seat with three host reads', async () => {
    const seat = compactedSeat();
    const host = fakeHost({
      get: () => ({ data: seat.info }),
      messages: () => seat.transcript,
    });
    await expect(host.prepare(prompt(), context())).resolves.toEqual({
      agent: 'council',
      prompt: `Question?\n\n## Seat: ${LABEL}\n${ANSWER}`,
    });
    expect(host.get).toHaveBeenCalledTimes(3);
    expect(host.messages).toHaveBeenCalledTimes(1);
    expect(host.wait).toHaveBeenCalledTimes(1);
  });

  test.each([NOW, NOW + 1])(
    'rejects compacted terminal %i at or after the pre-wait synthesis cutoff',
    async (idleAt) => {
      let now = NOW;
      const seat = compactedSeat({ idleAt });
      const host = fakeHost({
        now: () => now,
        wait: async () => {
          now = NOW + 100;
        },
        get: () => ({ data: seat.info }),
        messages: () => seat.transcript,
      });
      const execute = mock(async () => 'must not run');
      const wrapped = wrapCouncilSubagent({ execute, prepare: host.prepare });
      await expect(wrapped(prompt(), context())).rejects.toThrow(
        'seat prompt is newer than the synthesis call',
      );
      expect(now).toBe(NOW + 100);
      expect(execute).not.toHaveBeenCalled();
    },
  );

  const unknownBoundary = 'seat prompt boundary unknown';
  test.each([
    [
      'ownership',
      { parentID: 'ses_other' },
      'session belongs to another parent',
    ],
    ['identity', { id: BETA }, 'session identity mismatch'],
    ['outcome', { outcome: 'failed' }, unknownBoundary],
    ['idle', { time: { busy: 50, idle: 91, updated: 80 } }, unknownBoundary],
    [
      'updated equals idle',
      { time: { busy: 50, idle: 90, updated: 90 } },
      unknownBoundary,
    ],
    [
      'updated after idle',
      { time: { busy: 50, idle: 90, updated: 91 } },
      unknownBoundary,
    ],
    [
      'busy after idle',
      { time: { busy: 91, idle: 90, updated: 80 } },
      unknownBoundary,
    ],
    [
      'busy after assistant',
      { time: { busy: 70, idle: 90, updated: 80 } },
      unknownBoundary,
    ],
    ['missing busy', { time: { idle: 90, updated: 80 } }, unknownBoundary],
    [
      'malformed busy',
      { time: { busy: '50', idle: 90, updated: 80 } },
      unknownBoundary,
    ],
    ['missing updated', { time: { busy: 50, idle: 90 } }, unknownBoundary],
    [
      'malformed updated',
      { time: { busy: 50, idle: 90, updated: Number.NaN } },
      unknownBoundary,
    ],
    ['missing outcome', { outcome: undefined }, unknownBoundary],
    ['malformed outcome', { outcome: 'unknown' }, unknownBoundary],
  ])(
    'rejects changed or malformed %s on the compacted confirmation read before execution',
    async (_, change, reason) => {
      const seat = compactedSeat();
      let transcriptRead = false;
      const host = fakeHost({
        get: () => ({
          data: transcriptRead ? { ...seat.info, ...change } : seat.info,
        }),
        messages: () => {
          transcriptRead = true;
          return seat.transcript;
        },
      });
      const execute = mock(async () => 'must not run');
      const wrapped = wrapCouncilSubagent({ execute, prepare: host.prepare });
      await expect(wrapped(prompt(), context())).rejects.toThrow(reason);
      expect(host.get).toHaveBeenCalledTimes(3);
      expect(host.messages).toHaveBeenCalledTimes(1);
      expect(execute).not.toHaveBeenCalled();
    },
  );

  test.each(['failed', 'interrupted', 'textless'])(
    'prepares a compacted %s placeholder beside a non-compacted reply',
    async (kind) => {
      const seat = compactedSeat({
        outcome: kind === 'textless' ? 'succeeded' : kind,
        text: ' \t\n',
        withAssistant: kind === 'textless',
      });
      const host = fakeHost({
        get: ({ path: { id } }) => ({
          data:
            id === CHILD
              ? hostInfo()
              : { ...seat.info, id, agent: 'councillor-beta' },
        }),
        messages: ({ path: { id } }) =>
          id === CHILD ? { data: [user(50), answer(60)] } : seat.transcript,
      });
      await expect(
        host.prepare(prompt(`${CHILD}, ${BETA}`), context()),
      ).resolves.toEqual({
        agent: 'council',
        prompt: `Question?\n\n## Seat: ${LABEL}\n${ANSWER}\n\n## Seat: councillor-beta\n[no response — ${kind === 'textless' ? 'empty result' : 'failed'}]`,
      });
      expect(
        host.get.mock.calls.filter(([input]) => input.path.id === CHILD),
      ).toHaveLength(2);
      expect(
        host.get.mock.calls.filter(([input]) => input.path.id === BETA),
      ).toHaveLength(3);
    },
  );

  test('rejects a seat prompt newer than this synthesis', async () => {
    const host = fakeHost({
      messages: () => ({ data: [user(NOW), answer(NOW + 10)] }),
      get: () => ({ data: hostInfo({ time: { idle: NOW + 20 } }) }),
    });
    await expect(host.prepare(prompt(), context())).rejects.toThrow(
      'seat prompt is newer than the synthesis call',
    );
  });

  test('rejects an unreadable seat even when another seat has a usable reply', async () => {
    const host = fakeHost({
      get: ({ path: { id } }) =>
        id === CHILD ? { data: hostInfo() } : { error: 'unavailable' },
    });
    await expect(
      host.prepare(prompt(`${CHILD}, ${BETA}`), context()),
    ).rejects.toThrow('session unreadable');
  });

  test('keeps the synthesis cutoff from before the native wait', async () => {
    let now = NOW;
    const host = fakeHost({
      now: () => now,
      wait: async () => {
        now = NOW + 100;
      },
      messages: () => ({ data: [user(NOW + 10), answer(NOW + 20)] }),
      get: () => ({ data: hostInfo({ time: { idle: NOW + 30 } }) }),
    });
    await expect(host.prepare(prompt(), context())).rejects.toThrow(
      'seat prompt is newer than the synthesis call',
    );
  });

  test.each(['failed', 'interrupted', 'empty'])(
    'allows a successful reply together with a terminal %s seat',
    async (outcome) => {
      const host = fakeHost({
        get: ({ path: { id } }) => ({
          data: hostInfo({
            id,
            agent: id === CHILD ? LABEL : 'councillor-beta',
            outcome:
              id === CHILD || outcome === 'empty' ? 'succeeded' : outcome,
          }),
        }),
        messages: ({ path: { id } }) => ({
          data: [user(50), answer(60, id === CHILD ? ANSWER : '')],
        }),
      });
      const prepared = await host.prepare(
        prompt(`${CHILD}, ${BETA}`),
        context(),
      );
      expect(prepared).toEqual({
        agent: 'council',
        prompt: `Question?\n\n## Seat: ${LABEL}\n${ANSWER}\n\n## Seat: councillor-beta\n[no response — ${outcome === 'empty' ? 'empty result' : 'failed'}]`,
      });
    },
  );

  test.each(['session', 'transcript', 'ownership', 'outcome', 'running'])(
    'rejects unknown %s evidence after the join alongside a success',
    async (missing) => {
      let joined = false;
      const host = fakeHost({
        wait: async () => {
          joined = true;
        },
        get: ({ path: { id } }) => {
          if (joined && id === BETA) {
            if (missing === 'session') return { error: 'unavailable' };
            if (missing === 'ownership')
              return { data: hostInfo({ parentID: 'ses_other' }) };
            if (missing === 'outcome')
              return { data: hostInfo({ outcome: 'unknown' }) };
            if (missing === 'running')
              return { data: hostInfo({ outcome: undefined, time: {} }) };
          }
          return { data: hostInfo({ id }) };
        },
        messages: ({ path: { id } }) =>
          id === BETA && missing === 'transcript'
            ? { error: 'unavailable' }
            : { data: [user(50), answer(60)] },
      });
      const execute = mock(async () => 'must not run');
      const wrapped = wrapCouncilSubagent({ execute, prepare: host.prepare });
      await expect(
        wrapped(prompt(`${CHILD}, ${BETA}`), context()),
      ).rejects.toThrow();
      expect(execute).not.toHaveBeenCalled();
    },
  );

  test('rejects a newly busy execution even if previous success and text remain', async () => {
    let joined = false;
    const host = fakeHost({
      wait: async () => {
        joined = true;
      },
      get: () => ({
        data: hostInfo({
          time: joined ? { idle: 90, busy: 250 } : { idle: 90 },
        }),
      }),
    });
    const execute = mock(async () => 'must not run');
    const wrapped = wrapCouncilSubagent({ execute, prepare: host.prepare });
    await expect(wrapped(prompt(), context())).rejects.toThrow('still running');
    expect(execute).not.toHaveBeenCalled();
  });

  test('does not reuse a historical reply for an unfinished newer round', async () => {
    const host = fakeHost({
      messages: () => ({ data: [user(10), answer(20, 'OLD'), user(100)] }),
    });
    await expect(host.prepare(prompt(), context())).rejects.toThrow(
      'still running',
    );
  });

  test('releases sibling waits when a native wait fails', async () => {
    const signals: AbortSignal[] = [];
    const host = fakeHost({
      wait: async ({ sessionID }, options) => {
        const signal = (options as { signal: AbortSignal }).signal;
        signals.push(signal);
        if (sessionID === CHILD) throw new Error('native wait failed');
        return new Promise<void>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
        });
      },
    });
    await expect(
      host.prepare(prompt(`${CHILD}, ${BETA}`), context()),
    ).rejects.toThrow('native wait failed');
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(host.messages).not.toHaveBeenCalled();
  });

  test('cancels a post-join transcript read without starting synthesis', async () => {
    const started = Promise.withResolvers<void>();
    const controller = new AbortController();
    const host = fakeHost({
      messages: ({ signal }: { signal: AbortSignal }) => {
        started.resolve();
        return new Promise<never>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
        });
      },
    });
    const execute = mock(async () => 'must not run');
    const wrapped = wrapCouncilSubagent({ execute, prepare: host.prepare });
    const pending = wrapped(prompt(), context(controller.signal));
    await started.promise;
    controller.abort(new Error('stopped'));
    await expect(pending).rejects.toThrow('stopped');
    expect(execute).not.toHaveBeenCalled();
  });

  test('an evidence deadline rejects unknown seats without partial dispatch', async () => {
    const timers = createTimerHarness();
    await timers.advanceTo(NOW);
    const input = pluginInput({
      get: async () => ({ data: hostInfo() }),
      messages: async () => new Promise<never>(() => {}),
    });
    const execute = mock(async () => 'must not run');
    const wrapped = wrapCouncilSubagent({
      execute,
      prepare: createCouncilSeatHook(input, { now: timers.now, timers })
        .prepare,
    });
    const result = wrapped(prompt(), context()).catch((error) => error);
    await tick();
    await timers.advance(5_000);
    expect(await result).toBeInstanceOf(Error);
    expect((await result).message).toContain('transcript unreadable');
    expect(timers.pending()).toBe(0);
    expect(execute).not.toHaveBeenCalled();
  });

  test('requires the native wait capability', async () => {
    const { prepare } = createCouncilSeatHook(
      pluginInput({ get: async () => ({ data: hostInfo() }) }, {}),
      { now: () => NOW },
    );
    await expect(prepare(prompt(), context())).rejects.toThrow(
      'Native session wait is unavailable on this host',
    );
  });
});

describe('wrapCouncilSubagent', () => {
  test('calls the native executor once after preparation', async () => {
    const order: string[] = [];
    const execute = mock(async (input: unknown) => {
      order.push('execute');
      return input;
    });
    const wrapped = wrapCouncilSubagent({
      execute,
      prepare: async (input) => {
        order.push('prepare');
        expect(input).toEqual(prompt());
        return { ...prompt(), prompt: 'ready' };
      },
    });
    const result = await wrapped(prompt(), {
      sessionID: PARENT,
      id: 'call',
      signal: new AbortController().signal,
    });
    expect(order).toEqual(['prepare', 'execute']);
    expect(result).toEqual({ agent: 'council', prompt: 'ready' });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test('does not dispatch the native executor after cancellation', async () => {
    const execute = mock(async () => 'ran');
    const wrapped = wrapCouncilSubagent({
      execute,
      prepare: async () => 'ready',
    });
    const controller = new AbortController();
    controller.abort(new Error('stopped'));
    await expect(
      wrapped(prompt(), {
        sessionID: PARENT,
        id: 'call',
        signal: controller.signal,
      }),
    ).rejects.toThrow('stopped');
    expect(execute).not.toHaveBeenCalled();
  });
});

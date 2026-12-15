import { afterEach, describe, expect, mock, test } from 'bun:test';

import { buildPluginInput } from '../v2/client-shim';
import {
  createNativeTaskControlTools,
  type NativePermissionBridge,
} from './native-task-control';

type HostFixture = {
  parentID?: string;
  agent?: string;
  outcome?: 'succeeded' | 'failed' | 'interrupted';
  idleAt?: number;
  busyAt?: number;
  compacted?: boolean;
  failure?: string;
  inputAt?: number;
  assistantText?: string;
};

function transcript(fixture: HostFixture) {
  const inputAt = fixture.inputAt ?? 1_000;
  const entries: unknown[] = fixture.compacted
    ? [
        {
          info: {
            id: 'msg_c',
            role: 'compaction',
            sourceType: 'compaction',
            time: { created: 1_500 },
          },
          parts: [{ type: 'text', text: 'summary' }],
        },
      ]
    : [{ info: { id: 'msg_u', role: 'user', time: { created: inputAt } } }];
  if (fixture.assistantText !== undefined) {
    entries.push({
      info: {
        id: 'msg_a',
        role: 'assistant',
        time: { created: 1_600, completed: 2_000 },
      },
      parts: [{ type: 'text', text: fixture.assistantText }],
    });
  }
  if (fixture.failure) {
    entries.push({
      info: {
        id: 'msg_i',
        role: 'system',
        sourceType: 'idle',
        outcome: 'failed',
        error: { type: 'aborted', message: fixture.failure },
        time: { created: 2_500 },
      },
    });
  }
  return { data: entries };
}

/**
 * SDK session methods read `this._client`, so the abort mock must depend on
 * its receiver: a detached call fails loudly instead of silently posting.
 */
function abortOnReceiver(response: unknown) {
  return mock(function (this: { _client: string }) {
    if (this?._client !== 'client') {
      throw new Error('session method called without its receiver');
    }
    return Promise.resolve(response);
  });
}

function createTools(
  fixture: HostFixture = {},
  options?: {
    noGet?: boolean;
    noAbort?: boolean;
    abortResponse?: unknown;
    abortImpl?: () => Promise<unknown>;
    messages?: () => Promise<unknown>;
    abortTimeoutMs?: number;
    permission?: NativePermissionBridge;
  },
) {
  const parentID = fixture.parentID ?? 'ses_parent';
  const get = mock(async () => ({
    data: {
      id: 'ses_child',
      parentID,
      agent: fixture.agent ?? 'explorer',
      ...(fixture.outcome
        ? {
            outcome: fixture.outcome,
            time: {
              busy: fixture.busyAt ?? 1_000,
              idle: fixture.idleAt ?? 2_500,
            },
          }
        : { time: { created: 500 } }),
    },
  }));
  const messages = mock(options?.messages ?? (async () => transcript(fixture)));
  const abort = options?.abortImpl
    ? mock(function (this: unknown) {
        if (this !== session) 'use the receiver';
        return options.abortImpl?.();
      })
    : abortOnReceiver(options?.abortResponse ?? { interrupted: true });
  const session = {
    _client: 'client',
    ...(options?.noGet ? {} : { get }),
    messages,
    ...(options?.noAbort ? {} : { abort }),
  } as { _client: string } & Record<string, unknown>;
  const client = { session, delete: mock(async () => ({})) };
  const tools = createNativeTaskControlTools({
    input: {
      directory: '/test/project',
      client,
    } as never,
    ...(options?.abortTimeoutMs !== undefined
      ? { abortTimeoutMs: options.abortTimeoutMs }
      : {}),
    ...(options?.permission ? { permission: options.permission } : {}),
  });
  return { tools, get, messages, abort, client };
}

const v2Context = { sessionID: 'ses_parent', agent: 'orchestrator' } as never;

function permissionRequest(sessionID = 'ses_child', id = 'per_request') {
  return {
    id,
    sessionID,
    action: 'edit',
    resources: ['src/file.ts'],
  };
}

function permissionBridge(
  overrides: Partial<NativePermissionBridge> = {},
): NativePermissionBridge {
  return {
    list: async () => [],
    get: async ({ sessionID, requestID }) =>
      permissionRequest(sessionID, requestID),
    reply: async () => undefined,
    ...overrides,
  };
}

afterEach(() => {
  mock.restore();
});

describe('native task controls', () => {
  test('task_status reports a resumed child as running from host busy/idle', async () => {
    const { tools, messages } = createTools({
      outcome: 'succeeded',
      idleAt: 2_500,
      busyAt: 3_000,
      inputAt: 2_800,
    });
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('state: running');
    expect(output).toContain('Do not poll');
    expect(messages).not.toHaveBeenCalled();
  });

  test('task_status does not claim running with a malformed host idle time', async () => {
    const { tools } = createTools({
      outcome: 'succeeded',
      idleAt: -1,
      busyAt: 3_000,
    });
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('state: unknown');
    expect(output).not.toContain('state: running');
  });

  test('task_status handles an unrepresentable host busy time without throwing', async () => {
    const { tools } = createTools({
      outcome: 'succeeded',
      busyAt: 8_640_000_000_000_001,
    });
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).not.toContain('state: running');
  });

  test('task_status reports a compacted finished round as completed', async () => {
    const { tools } = createTools({
      outcome: 'succeeded',
      compacted: true,
      assistantText: 'the seat answer',
    });
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('state: completed');
    expect(output).toContain('the seat answer');
  });

  test('task_status shows the host error of a failed round', async () => {
    const failure =
      'Execution was interrupted repeatedly and will not be resumed automatically.';
    const { tools } = createTools({ outcome: 'failed', failure });
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('state: error');
    expect(output).toContain(`error: ${failure}`);
  });

  test('task_status reports a completed child and its latest result', async () => {
    const { tools, messages } = createTools({
      outcome: 'succeeded',
      assistantText: 'the seat answer',
    });
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('Session ses_child');
    expect(output).toContain('agent: explorer');
    expect(output).toContain('state: completed');
    expect(output).toContain('the seat answer');
    // Read-only: no delete, no interrupt.
    expect(messages).toHaveBeenCalledTimes(1);
  });

  test('task_status never claims a live run from transcript-only evidence', async () => {
    const { tools } = createTools();
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('state: unknown (incomplete');
    expect(output).not.toContain('It is still working');
    expect(output).toContain('host notifies on completion');
  });

  test('task_status reports a textless success as incomplete, not running', async () => {
    const { tools } = createTools({ outcome: 'succeeded' });
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('state: unknown (incomplete');
    expect(output).not.toContain('state: completed');
  });

  test('task_status refuses a child owned by another parent without reading further', async () => {
    const { tools, messages } = createTools({ parentID: 'ses_other' });
    await expect(
      tools.task_status.execute({ sessionID: 'ses_child' }, v2Context),
    ).rejects.toThrow('does not belong to this session');
    expect(messages).not.toHaveBeenCalled();
  });

  test('task_status accepts the host-native identifier parameter', async () => {
    const { tools } = createTools({
      outcome: 'succeeded',
      assistantText: 'ok',
    });
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('state: completed');
  });

  test('task_status surfaces an unreadable transcript as unknown', async () => {
    const { tools } = createTools(
      {},
      {
        messages: async () => {
          throw new Error('gone');
        },
      },
    );
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('transcript could not be read');
  });

  test('task_cancel interrupts through the host method with its receiver', async () => {
    const { tools, abort, client } = createTools();
    const output = await tools.task_cancel.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(abort).toHaveBeenCalledTimes(1);
    expect(output).toContain('Interrupt accepted for ses_child');
    expect(output).toContain('session retained');
    expect(client.delete).not.toHaveBeenCalled();
  });

  test('task_cancel reads no transcript and polls no host state', async () => {
    const { tools, messages, get } = createTools();
    await tools.task_cancel.execute({ sessionID: 'ses_child' }, v2Context);
    expect(messages).not.toHaveBeenCalled();
    // Exactly one ownership read; no post-abort observation.
    expect(get).toHaveBeenCalledTimes(1);
  });

  test('an idle host interrupt reports that nothing was interrupted', async () => {
    const { tools } = createTools(
      {},
      { abortResponse: { interrupted: false } },
    );
    const output = await tools.task_cancel.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('No active execution interrupted');
    expect(output).not.toContain('Interrupt accepted');
  });

  test('an absent outcome is never reported as a stop or a failure', async () => {
    const { tools } = createTools({}, { abortResponse: {} });
    const output = await tools.task_cancel.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('did not report an interruption outcome');
    expect(output).not.toContain('No active execution interrupted');
    expect(output).not.toContain('Interrupt accepted');
  });

  test('an error envelope fails honestly instead of claiming success', async () => {
    const { tools } = createTools(
      {},
      { abortResponse: { error: { message: 'nope' } } },
    );
    await expect(
      tools.task_cancel.execute({ sessionID: 'ses_child' }, v2Context),
    ).rejects.toThrow('was rejected for ses_child');
  });

  test('a thrown transport error stays uncertain and is not swallowed', async () => {
    const { tools } = createTools(
      {},
      {
        abortImpl: async () => {
          throw new Error('socket closed');
        },
      },
    );
    await expect(
      tools.task_cancel.execute({ sessionID: 'ses_child' }, v2Context),
    ).rejects.toThrow('could not confirm the interruption');
  });

  test('task_cancel surfaces an honest failure when the host has no abort API', async () => {
    const { tools } = createTools({}, { noAbort: true });
    await expect(
      tools.task_cancel.execute({ sessionID: 'ses_child' }, v2Context),
    ).rejects.toThrow('no session.abort API');
  });

  test('task_cancel refuses a child owned by another parent', async () => {
    const { tools, abort } = createTools({ parentID: 'ses_other' });
    await expect(
      tools.task_cancel.execute({ sessionID: 'ses_child' }, v2Context),
    ).rejects.toThrow('does not belong to this session');
    expect(abort).not.toHaveBeenCalled();
  });

  test('task_status requires an explicit ID or search, never both', async () => {
    const { tools, get } = createTools();
    for (const args of [
      {},
      { task_id: 'ses_child' },
      { sessionID: '  ' },
      { sessionID: 'ses_child', search: '' },
      { sessionID: '', search: 'fix' },
    ]) {
      await expect(tools.task_status.execute(args, v2Context)).rejects.toThrow(
        'requires sessionID or search',
      );
    }
    await expect(
      tools.task_status.execute({ search: '' }, {} as never),
    ).rejects.toThrow('task_status requires a calling session');
    expect(get).not.toHaveBeenCalled();
    await expect(tools.task_cancel.execute({}, v2Context)).rejects.toThrow(
      'task_cancel requires sessionID',
    );
  });

  test('missing session.get is reported as capability absence', async () => {
    const { tools } = createTools({}, { noGet: true });
    await expect(
      tools.task_status.execute({ sessionID: 'ses_child' }, v2Context),
    ).rejects.toThrow('no session.get API');
  });

  test('only task_status accepts search; no control exposes task_id', () => {
    const { tools } = createTools();
    expect(Object.keys(tools.task_status.args)).toEqual([
      'sessionID',
      'search',
    ]);
    expect(Object.keys(tools.task_cancel.args)).toEqual(['sessionID']);
    expect(Object.keys(tools.task_reply?.args ?? {})).toEqual([
      'sessionID',
      'request_id',
      'reply',
    ]);
  });

  test('browsing fits 50 short children or truncates whole UTF-8 rows', async () => {
    const data = Array.from({ length: 50 }, (_, i) => ({
      id: `ses_${String(i).padStart(26, '0')}`,
      parentID: 'ses_parent',
      agent: 'fixer',
      title: `Fix issue ${i}`,
      time: { created: 1, updated: 2 },
    }));
    const list = mock(async () => ({ data, cursor: { next: 'opaque' } }));
    const { task_status } = createNativeTaskControlTools({
      input: buildPluginInput({ session: { list } } as never) as never,
    });
    const browse = async (search = '') =>
      String(await task_status.execute({ search }, v2Context));
    data[0].title = `${'a'.repeat(118)}😀x`;
    data[1].title = `${'a'.repeat(112)}${' '.repeat(15)}follow-up`;
    const padding = ' \t\n'.repeat(10_000);
    data[2].title = padding;
    const exactTitle = `${'a'.repeat(118)}😀`;
    data[3].agent = `${padding}fixer${padding}`;
    data[3].title = `${padding}${exactTitle}${padding}`;
    const short = await browse();
    expect(list.mock.calls).toEqual([
      [{ parentID: 'ses_parent', archived: false, search: '', limit: 50 }],
    ]);
    expect(short).toContain(`${data[0].id} fixer ${'a'.repeat(118)}…`);
    expect(short).toContain(`${data[1].id} fixer ${'a'.repeat(112)} follow…`);
    expect(short).toContain(`${data[2].id} fixer (untitled)`);
    expect(short.split('\n')[3]).toBe(`${data[3].id} fixer ${exactTitle}`);
    expect(short).toContain(data[49].id);
    expect(short).toContain('may');
    expect(short).not.toContain('truncated');
    expect(Buffer.byteLength(short)).toBeLessThanOrEqual(4096);

    for (const child of data) child.title = '界'.repeat(10_000);
    const long = await browse('   ');
    expect(list.mock.calls[1]).toEqual(list.mock.calls[0]);
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(4096);
    const rows = long.split('\n');
    expect(rows.pop()).toMatch(/truncated.*narrow/i);
    expect(rows.length).toBeGreaterThan(0);
    for (const [i, row] of rows.entries()) {
      expect(row).toStartWith(`${data[i].id} fixer 界`);
      expect(row).toEndWith('…');
    }

    // The warning must displace a row rather than exceed the byte cap.
    data[0].agent = 'a'.repeat(40);
    list.mockResolvedValueOnce({ data: [...data.slice(0, 49), null] });
    const partial = await browse();
    expect(partial).toStartWith('Warning: Results incomplete;');
    expect(partial).toEndWith('… Results truncated; narrow search.');
    expect(Buffer.byteLength(partial)).toBeLessThanOrEqual(4096);
  });

  test('search skips invalid sessions only when it can return children', async () => {
    const child = { id: 'ses_b', parentID: 'ses_parent', time: {} };
    let data: unknown[] = [
      null,
      child,
      { id: 'ses_bad' },
      { ...child, id: 'ses_a' },
    ];
    const list = async () => ({ data });
    const { task_status } = createNativeTaskControlTools({
      input: buildPluginInput({ session: { list } } as never) as never,
    });
    const search = () => task_status.execute({ search: '' }, v2Context);
    expect((await search()).split('\n')).toEqual([
      'Warning: Results incomplete; invalid sessions skipped.',
      'ses_b ? (untitled)',
      'ses_a ? (untitled)',
    ]);

    const filtered = Array(49).fill({ ...child, parentID: 'ses_other' });
    for (const bad of [null, { ...child, id: '' }, { ...child, time: [] }]) {
      data = [bad, ...filtered];
      await expect(search()).rejects.toThrow(
        'session.list returned an invalid session',
      );
    }
  });

  test('a missing or failed session.list is not an empty search', async () => {
    const { tools } = createTools();
    await expect(
      tools.task_status.execute({ search: '' }, v2Context),
    ).rejects.toThrow('session.list');
    const list = mock(async () => ({ data: [], cursor: {} }))
      .mockRejectedValueOnce(new Error('read failed'))
      .mockResolvedValueOnce({ data: null });
    const { task_status } = createNativeTaskControlTools({
      input: buildPluginInput({ session: { list } } as never) as never,
    });
    const search = () => task_status.execute({ search: ' fix ' }, v2Context);
    await expect(search()).rejects.toThrow('read failed');
    await expect(search()).rejects.toThrow('session.list');
    expect(await search()).toContain('No matching');
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ search: 'fix' }),
    );
  });

  test('task_status lists the owned child pending permissions', async () => {
    const list = mock(async () => [
      permissionRequest(),
      permissionRequest('ses_child', 'per_second'),
    ]);
    const { tools } = createTools(
      {},
      {
        permission: permissionBridge({
          list: list as unknown as NativePermissionBridge['list'],
        }),
      },
    );
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('pending permissions: 2');
    expect(output).toContain('per_request');
    expect(output).toContain('per_second');
    expect(output).toContain('edit');
  });

  test('task_status renders an ellipsis suffix when a permission request has more than three resources', async () => {
    // The host returns a request with 4 resources; only the first 3 are
    // displayed but the suffix must reflect resourceCount (4), not the
    // already-truncated resources array (which has length 3 after slicing).
    const list = mock(async () => [
      {
        id: 'per_many',
        sessionID: 'ses_child',
        action: 'edit',
        resources: ['a.ts', 'b.ts', 'c.ts', 'd.ts'],
      },
    ]);
    const { tools } = createTools(
      {},
      {
        permission: permissionBridge({
          list: list as unknown as NativePermissionBridge['list'],
        }),
      },
    );
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('a.ts');
    expect(output).toContain('b.ts');
    expect(output).toContain('c.ts');
    // The ellipsis must appear because resourceCount (4) > PENDING_PERMISSION_RESOURCE_LIMIT (3)
    expect(output).toContain('…');
  });

  test('task_status reports pending permissions as unavailable without the host capability', async () => {
    const { tools } = createTools();
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('pending permissions: unavailable');
    // The ordinary status read still works.
    expect(output).toContain('state: unknown (incomplete');
  });

  test('task_status preserves child state before long permission details', async () => {
    const longResource = '界'.repeat(120);
    const list = mock(async () =>
      Array.from({ length: 5 }, (_, index) => ({
        ...permissionRequest('ses_child', `per_${index}`),
        resources: [longResource, longResource, longResource],
      })),
    );
    const { tools } = createTools(
      { outcome: 'succeeded', assistantText: 'completed result' },
      {
        permission: permissionBridge({
          list: list as unknown as NativePermissionBridge['list'],
        }),
      },
    );
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(output).toContain('state: completed');
    expect(output.indexOf('state: completed')).toBeLessThan(
      output.indexOf('pending permissions: 5'),
    );
    for (let index = 0; index < 5; index++) {
      expect(output).toContain(`per_${index}`);
    }
    for (const line of output
      .split('\n')
      .filter((entry) => entry.startsWith('- per_'))) {
      expect(new TextEncoder().encode(line).byteLength).toBeLessThanOrEqual(
        180,
      );
    }
    expect(output).toContain('resource details shortened');
    expect(output).not.toContain('permission details truncated');
    expect(output).toContain('completed result');
    expect(new TextEncoder().encode(output).byteLength).toBeLessThanOrEqual(
      4096,
    );
  });

  test('task_status keeps the whole result inside the UTF-8 byte cap', async () => {
    const long = 'x'.repeat(20_000);
    const { tools } = createTools(
      { outcome: 'succeeded', assistantText: long },
      {
        permission: permissionBridge({
          list: (async () => [permissionRequest()]) as never,
        }),
      },
    );
    const output = await tools.task_status.execute(
      { sessionID: 'ses_child' },
      v2Context,
    );
    expect(new TextEncoder().encode(output).byteLength).toBeLessThanOrEqual(
      4096,
    );
    expect(output).toContain('pending permissions: 1');
  });

  test('task_reply refuses a child owned by another parent', async () => {
    const reply = mock(async () => undefined);
    const { tools } = createTools(
      { parentID: 'ses_other' },
      {
        permission: permissionBridge({
          reply: reply as unknown as NativePermissionBridge['reply'],
        }),
      },
    );
    await expect(
      tools.task_reply?.execute(
        { sessionID: 'ses_child', request_id: 'per_request' },
        v2Context,
      ),
    ).rejects.toThrow('does not belong to this session');
    expect(reply).not.toHaveBeenCalled();
  });

  test('task_reply refuses a request that belongs to another session', async () => {
    const reply = mock(async () => undefined);
    const { tools } = createTools(
      {},
      {
        permission: permissionBridge({
          get: (async () => permissionRequest('ses_other')) as never,
          reply: reply as unknown as NativePermissionBridge['reply'],
        }),
      },
    );
    await expect(
      tools.task_reply?.execute(
        { sessionID: 'ses_child', request_id: 'per_request' },
        v2Context,
      ),
    ).rejects.toThrow('does not belong to child session');
    expect(reply).not.toHaveBeenCalled();
  });

  test('task_reply reports a request that was resolved elsewhere via core or server tagged error', async () => {
    const taggedErrors = [
      // Pinned core TaggedError: no custom message
      { _tag: 'Permission.NotFoundError', requestID: 'per_request' },
      // Server / protocol TaggedError
      {
        _tag: 'PermissionNotFoundError',
        requestID: 'per_request',
        message: 'Permission request not found: per_request',
      },
      // Explicit 404 transport response envelope
      { response: { ok: false, status: 404 } },
    ];

    for (const notFoundError of taggedErrors) {
      const reply = mock(async () => undefined);
      const { tools } = createTools(
        {},
        {
          permission: permissionBridge({
            get: (async () => {
              throw notFoundError;
            }) as never,
            reply: reply as unknown as NativePermissionBridge['reply'],
          }),
        },
      );
      const output = await tools.task_reply?.execute(
        { sessionID: 'ses_child', request_id: 'per_request' },
        v2Context,
      );
      expect(output).toContain('no longer pending');
      expect(output).toContain('Nothing was replied');
      expect(reply).not.toHaveBeenCalled();
    }
  });

  test('task_reply reports a reply that raced a resolution via core or server tagged error', async () => {
    const taggedErrors = [
      // Pinned core TaggedError: no custom message
      { _tag: 'Permission.NotFoundError', requestID: 'per_request' },
      // Server / protocol TaggedError
      {
        _tag: 'PermissionNotFoundError',
        requestID: 'per_request',
        message: 'Permission request not found: per_request',
      },
      // Explicit 404 transport response envelope
      { response: { ok: false, status: 404 } },
    ];

    for (const notFoundError of taggedErrors) {
      const { tools } = createTools(
        {},
        {
          permission: permissionBridge({
            reply: (async () => {
              throw notFoundError;
            }) as never,
          }),
        },
      );
      const output = await tools.task_reply?.execute(
        { sessionID: 'ses_child', request_id: 'per_request' },
        v2Context,
      );
      expect(output).toContain('resolved elsewhere');
      expect(output).toContain('Nothing was replied');
      expect(output).not.toContain('replied with');
    }
  });

  test('task_reply does not misdiagnose arbitrary errors containing 404 or not found as resolved', async () => {
    const arbitraryErrors = [
      new Error('connecting to gateway on port 4040 failed'),
      new Error('device driver not found on host'),
    ];

    for (const arbitraryError of arbitraryErrors) {
      const { tools } = createTools(
        {},
        {
          permission: permissionBridge({
            get: (async () => {
              throw arbitraryError;
            }) as never,
          }),
        },
      );
      await expect(
        tools.task_reply?.execute(
          { sessionID: 'ses_child', request_id: 'per_request' },
          v2Context,
        ),
      ).rejects.toThrow('task_reply could not read permission');
    }
  });

  test('task_reply defaults to a once decision', async () => {
    const reply = mock(async () => undefined);
    const { tools } = createTools(
      {},
      {
        permission: permissionBridge({
          reply: reply as unknown as NativePermissionBridge['reply'],
        }),
      },
    );
    const output = await tools.task_reply?.execute(
      { sessionID: 'ses_child', request_id: 'per_request' },
      v2Context,
    );
    expect(reply).toHaveBeenCalledWith({
      sessionID: 'ses_child',
      requestID: 'per_request',
      decision: 'once',
    });
    expect(output).toContain('replied with once');
  });

  test('task_reply fails honestly without the host permission capability', async () => {
    const { tools } = createTools();
    await expect(
      tools.task_reply?.execute(
        { sessionID: 'ses_child', request_id: 'per_request' },
        v2Context,
      ),
    ).rejects.toThrow('permission get/reply APIs are unavailable');
  });
});

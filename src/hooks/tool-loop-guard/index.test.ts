import { beforeEach, describe, expect, test } from 'bun:test';
import type { ToolLoopGuardHook } from './hook';
import {
  createToolLoopGuardHook,
  LOOP_GUARD_WARNING,
  MAX_TRACKED_SESSIONS,
} from './hook';

function beforeInput(
  overrides: Partial<{ tool: string; sessionID: string; callID: string }> = {},
) {
  return { tool: 'read', sessionID: 's1', callID: 'c1', ...overrides };
}

function afterInput(
  overrides: Partial<{ tool: string; sessionID: string; callID: string }> = {},
) {
  return { tool: 'read', sessionID: 's1', callID: 'c1', ...overrides };
}

describe('tool-loop-guard', () => {
  let hook: ToolLoopGuardHook;

  beforeEach(() => {
    hook = createToolLoopGuardHook();
  });

  async function runIdenticalCall(
    callID: string,
    args: unknown,
    toolOutput = '...file contents...',
  ) {
    await hook['tool.execute.before'](beforeInput({ callID }), { args });
    const output = { output: toolOutput, metadata: {} };
    await hook['tool.execute.after'](afterInput({ callID }), output);
    return output;
  }

  async function runToolCall(
    tool: string,
    callID: string,
    args: unknown,
    toolOutput: unknown,
  ) {
    await hook['tool.execute.before'](beforeInput({ tool, callID }), { args });
    const output = { output: toolOutput, metadata: {} };
    await hook['tool.execute.after'](afterInput({ tool, callID }), output);
    return output;
  }

  function makeTaskStatusOutput(state = 'running') {
    return `Session ses_child1\nagent: fixer\nstate: ${state}`;
  }

  test('leaves output untouched for first and second identical calls', async () => {
    const o1 = await runIdenticalCall('c1', { filePath: 'a.ts' });
    const o2 = await runIdenticalCall('c2', { filePath: 'a.ts' });
    expect(o1.output).toBe('...file contents...');
    expect(o2.output).toBe('...file contents...');
  });

  test('appends warning on third identical consecutive call', async () => {
    await runIdenticalCall('c1', { filePath: 'a.ts' });
    await runIdenticalCall('c2', { filePath: 'a.ts' });
    const o3 = await runIdenticalCall('c3', { filePath: 'a.ts' });
    expect(o3.output).toContain(LOOP_GUARD_WARNING);
  });

  test('resets the count when arguments change', async () => {
    await runIdenticalCall('c1', { filePath: 'a.ts' });
    await runIdenticalCall('c2', { filePath: 'a.ts' });
    const o3 = await runIdenticalCall('c3', { filePath: 'b.ts' });
    expect(o3.output).toBe('...file contents...');
    const o4 = await runIdenticalCall('c4', { filePath: 'b.ts' });
    expect(o4.output).toBe('...file contents...');
  });

  test('key order in args does not defeat detection', async () => {
    await runIdenticalCall('c1', { filePath: 'a.ts', offset: 12 });
    await runIdenticalCall('c2', { offset: 12, filePath: 'a.ts' });
    const o3 = await runIdenticalCall('c3', { filePath: 'a.ts', offset: 12 });
    expect(o3.output).toContain(LOOP_GUARD_WARNING);
  });

  test('sixth identical call with stable identical results is refused', async () => {
    for (let i = 1; i <= 5; i++) {
      await runIdenticalCall(`c${i}`, { filePath: 'a.ts' });
    }
    await expect(
      hook['tool.execute.before'](beforeInput({ callID: 'c6' }), {
        args: { filePath: 'a.ts' },
      }),
    ).rejects.toThrow('infinite loop');
  });

  test('blocked fingerprint stays blocked', async () => {
    for (let i = 1; i <= 5; i++) {
      await runIdenticalCall(`c${i}`, { filePath: 'a.ts' });
    }
    await expect(
      hook['tool.execute.before'](beforeInput({ callID: 'c6' }), {
        args: { filePath: 'a.ts' },
      }),
    ).rejects.toThrow();
    await expect(
      hook['tool.execute.before'](beforeInput({ callID: 'c7' }), {
        args: { filePath: 'a.ts' },
      }),
    ).rejects.toThrow();
  });

  test('task_status with identical running output appends warning on 3rd call and does not block at call 5 and beyond', async () => {
    const statusOutput = makeTaskStatusOutput();

    for (let i = 1; i <= 6; i++) {
      const output = await runToolCall(
        'task_status',
        `s${i}`,
        { sessionID: 'ses_child1' },
        statusOutput,
      );
      if (i < 3) {
        expect(output.output).toBe(statusOutput);
      } else {
        expect(output.output).toContain(LOOP_GUARD_WARNING);
      }
    }
  });

  test('task_status search warns without blocking until results change', async () => {
    const args = { search: 'login' };
    const first = 'ses_child1 fixer Fix login';
    for (let i = 1; i <= 6; i++) {
      const { output } = await runToolCall('task_status', `s${i}`, args, first);
      expect(output).toBe(i < 3 ? first : `${first}\n${LOOP_GUARD_WARNING}`);
    }
    const changed = `${first}\nses_child2 explorer Check login`;
    const next = await runToolCall('task_status', 's7', args, changed);
    expect(next.output).toBe(changed);
  });

  test('task_status search does not reset exact-ID polling', async () => {
    const args = { sessionID: 'ses_child1' };
    const status = makeTaskStatusOutput();
    await runToolCall('task_status', 's1', args, status);
    await runToolCall('task_status', 's2', args, status);
    await runToolCall('task_status', 'q', { search: '' }, 'ses_child1 fixer');
    const third = await runToolCall('task_status', 's3', args, status);
    expect(third.output).toContain(LOOP_GUARD_WARNING);
  });

  test('a new parent turn resets polling counters but not within-turn detection', async () => {
    const statusOutput = makeTaskStatusOutput();

    await runToolCall(
      'task_status',
      'turn-1-status',
      { sessionID: 'ses_child1' },
      statusOutput,
    );
    const withinTurn = await runToolCall(
      'task_status',
      'turn-1-repeat',
      { sessionID: 'ses_child1' },
      statusOutput,
    );
    expect(withinTurn.output).not.toContain(LOOP_GUARD_WARNING);
    await runToolCall(
      'task_status',
      'turn-1-status-2',
      { sessionID: 'ses_child1' },
      statusOutput,
    );

    hook.resetTurn('s1');

    const newTurn = await runToolCall(
      'task_status',
      'turn-2-repeat',
      { sessionID: 'ses_child1' },
      statusOutput,
    );
    expect(newTurn.output).not.toContain(LOOP_GUARD_WARNING);
  });

  test('changes in status details do not break consecutive identical detection for task_status', async () => {
    for (let i = 1; i <= 6; i++) {
      const output = await runToolCall(
        'task_status',
        `s${i}`,
        { sessionID: 'ses_child1' },
        makeTaskStatusOutput(`running (detail ${i})`),
      );
      if (i < 3) {
        expect(output.output).not.toContain(LOOP_GUARD_WARNING);
      } else {
        expect(output.output).toContain(LOOP_GUARD_WARNING);
      }
    }
  });

  test('genuine state change resets the consecutive run counter', async () => {
    // 2 running calls
    for (let i = 1; i <= 2; i++) {
      const output = await runToolCall(
        'task_status',
        `s${i}`,
        { sessionID: 'ses_child1' },
        makeTaskStatusOutput(),
      );
      expect(output.output).not.toContain(LOOP_GUARD_WARNING);
    }

    // 3rd call has state change: completed
    const completedOutput = await runToolCall(
      'task_status',
      's3',
      { sessionID: 'ses_child1' },
      makeTaskStatusOutput('completed'),
    );
    expect(completedOutput.output).not.toContain(LOOP_GUARD_WARNING);

    // 4th call is completed again -> counter 2 -> no warning
    const completedOutput2 = await runToolCall(
      'task_status',
      's4',
      { sessionID: 'ses_child1' },
      makeTaskStatusOutput('completed'),
    );
    expect(completedOutput2.output).not.toContain(LOOP_GUARD_WARNING);

    // 5th call is completed again -> counter 3 -> warning appended
    const completedOutput3 = await runToolCall(
      'task_status',
      's5',
      { sessionID: 'ses_child1' },
      makeTaskStatusOutput('completed'),
    );
    expect(completedOutput3.output).toContain(LOOP_GUARD_WARNING);
  });

  test('task and task_cancel remain exempt', async () => {
    const exemptTools = [
      { tool: 'task', args: { subagent_type: 'explorer', prompt: 'find x' } },
      { tool: 'task_cancel', args: { sessionID: 'ses_child1' } },
    ];

    for (const { tool: toolName, args } of exemptTools) {
      for (let i = 1; i <= 8; i++) {
        await hook['tool.execute.before'](
          beforeInput({ tool: toolName, callID: `${toolName}_${i}` }),
          { args },
        );
        const output = { output: 'ok', metadata: {} };
        await hook['tool.execute.after'](
          afterInput({ tool: toolName, callID: `${toolName}_${i}` }),
          output,
        );
        expect(output.output).toBe('ok');
      }
    }
  });

  test('a tool named like an Object.prototype member is not exempt', async () => {
    // `constructor` survives tool-name lowercasing and used to resolve
    // through the plain-object exempt/block tables' prototype chain: the
    // guard never tracked it. It must behave like any other non-readonly
    // tool — warn on the 3rd identical call, never hard-block.
    for (let i = 1; i <= 6; i++) {
      const output = await runToolCall(
        'constructor',
        `ctor${i}`,
        { x: 1 },
        'same',
      );
      if (i < 3) {
        expect(output.output).toBe('same');
      } else {
        expect(output.output).toContain(LOOP_GUARD_WARNING);
      }
    }
  });

  test('non-readonly tools warn but are never hard-blocked', async () => {
    // bash is not in BLOCK_TOOLS: confirmed identical runs warn at 3 but
    // even a long identical run never throws.
    for (let i = 1; i <= 6; i++) {
      await hook['tool.execute.before'](
        beforeInput({ tool: 'bash', callID: `b${i}` }),
        { args: { command: 'uname' } },
      );
      const output = { output: 'Linux', metadata: {} };
      await hook['tool.execute.after'](
        afterInput({ tool: 'bash', callID: `b${i}` }),
        output,
      );
      // never throws (bash is not in BLOCK_TOOLS)
      expect(output.output).toContain(i >= 3 ? LOOP_GUARD_WARNING : 'Linux');
    }
  });

  test('identical args returning changing results never block', async () => {
    // Each re-read returns different content (file was modified) — this is
    // progress, not a loop. 6 identical-args calls must never be refused.
    for (let i = 1; i <= 6; i++) {
      await hook['tool.execute.before'](beforeInput({ callID: `d${i}` }), {
        args: { filePath: 'a.ts' },
      });
      const output = { output: `revision ${i}`, metadata: {} };
      await hook['tool.execute.after'](afterInput({ callID: `d${i}` }), output);
      expect(output.output).toBe(`revision ${i}`); // never warned, never blocked
    }
  });

  test('identical args with stable identical output warn but no block for non-readonly tool', async () => {
    // bash is not in BLOCK_TOOLS: warn at 3 but never throw even at 6.
    for (let i = 1; i <= 6; i++) {
      await expect(
        hook['tool.execute.before'](
          beforeInput({ tool: 'bash', callID: `e${i}` }),
          { args: { command: 'uname' } },
        ),
      ).resolves.toBeUndefined();
      const output = { output: 'Linux', metadata: {} };
      await hook['tool.execute.after'](
        afterInput({ tool: 'bash', callID: `e${i}` }),
        output,
      );
      if (i < 3) {
        expect(output.output).toBe('Linux');
      } else {
        expect(output.output).toContain(LOOP_GUARD_WARNING);
      }
    }
  });

  test('overlapping same-args calls with changing results never block', async () => {
    // All befores fire before any after — simulates parallel execution
    // where the counter previously inflated past the threshold.
    for (let i = 1; i <= 6; i++) {
      await hook['tool.execute.before'](beforeInput({ callID: `o${i}` }), {
        args: { filePath: 'a.ts' },
      });
    }
    // then results arrive, each different (file was being modified)
    for (let i = 1; i <= 6; i++) {
      const output = { output: `revision ${i}`, metadata: {} };
      await hook['tool.execute.after'](afterInput({ callID: `o${i}` }), output);
      expect(output.output).toBe(`revision ${i}`); // never warned
    }
    // next same-args call is still allowed
    await hook['tool.execute.before'](beforeInput({ callID: 'o7' }), {
      args: { filePath: 'a.ts' },
    });
  });

  test('overlapping same-args calls with identical results block the next call', async () => {
    for (let i = 1; i <= 6; i++) {
      await hook['tool.execute.before'](beforeInput({ callID: `p${i}` }), {
        args: { filePath: 'a.ts' },
      });
    }
    for (let i = 1; i <= 5; i++) {
      await hook['tool.execute.after'](afterInput({ callID: `p${i}` }), {
        output: 'same',
        metadata: {},
      });
    }
    // 5 confirmed identical results: the next same-args call is refused
    await expect(
      hook['tool.execute.before'](beforeInput({ callID: 'p7' }), {
        args: { filePath: 'a.ts' },
      }),
    ).rejects.toThrow('infinite loop');
  });

  test('sessions are isolated', async () => {
    for (let i = 1; i <= 2; i++) {
      await runIdenticalCall(`a${i}`, { filePath: 'a.ts' });
    }
    // same args, different session: count starts fresh
    await hook['tool.execute.before'](
      beforeInput({ sessionID: 's2', callID: 'b1' }),
      { args: { filePath: 'a.ts' } },
    );
    const output = { output: '...file contents...', metadata: {} };
    await hook['tool.execute.after'](
      afterInput({ sessionID: 's2', callID: 'b1' }),
      output,
    );
    expect(output.output).toBe('...file contents...');
  });

  test('does not append marker twice', async () => {
    let out = { output: 'x' };
    for (let i = 1; i <= 4; i++) {
      out = await runIdenticalCall(`c${i}`, { filePath: 'a.ts' });
    }
    const count =
      String(out.output).split(LOOP_GUARD_WARNING.trim()).length - 1;
    expect(count).toBe(1);
  });

  test('bounds pending calls whose after hook never runs', async () => {
    const args = { filePath: 'a.ts' };
    await runIdenticalCall('c1', args);
    const output = await runIdenticalCall('c2', args);
    await hook['tool.execute.before'](beforeInput({ callID: 'c3' }), { args });
    for (let i = 0; i <= MAX_TRACKED_SESSIONS; i++) {
      await hook['tool.execute.before'](
        beforeInput({ callID: `failed-${i}` }),
        {
          args: { filePath: `failed-${i}.ts` },
        },
      );
    }
    await hook['tool.execute.after'](afterInput({ callID: 'c3' }), output);
    expect(output.output).not.toContain(LOOP_GUARD_WARNING);
  });

  test('resetSession clears loop guard state for a specific session', async () => {
    for (let i = 1; i <= 3; i++) {
      await runIdenticalCall(`c${i}`, { filePath: 'a.ts' });
    }
    // After 3 calls, warning is appended
    const o3 = await runIdenticalCall('c3_check', { filePath: 'a.ts' });
    expect(o3.output).toContain(LOOP_GUARD_WARNING);

    // Reset session
    hook.resetSession('s1');

    // Next call starts fresh with no warning
    const fresh = await runIdenticalCall('c4_fresh', { filePath: 'a.ts' });
    expect(fresh.output).toBe('...file contents...');
  });

  test('resetForTests clears all tracked sessions', async () => {
    await runIdenticalCall('c1', { filePath: 'a.ts' });
    await runIdenticalCall('c2', { filePath: 'a.ts' });
    hook.resetForTests();

    const o1 = await runIdenticalCall('c3', { filePath: 'a.ts' });
    expect(o1.output).toBe('...file contents...');
  });

  test('session reset removes pending calls and ignores late after hooks', async () => {
    await hook['tool.execute.before'](
      beforeInput({ tool: 'task_status', callID: 'pending' }),
      { args: { sessionID: 'ses_child1' } },
    );
    hook.resetSession('s1');

    for (let i = 1; i <= 4; i++) {
      const output = { output: makeTaskStatusOutput(), metadata: {} };
      await hook['tool.execute.after'](
        afterInput({ tool: 'task_status', callID: `late-${i}` }),
        output,
      );
      expect(output.output).not.toContain(LOOP_GUARD_WARNING);
    }
  });

  test('normalizes equivalent read path spellings and allows forward pagination after truncation', async () => {
    hook = createToolLoopGuardHook({ directory: '/workspace/proj' });
    const truncatedPage1 =
      'Read file src/big.ts, lines 1-100\n[content]\nOutput truncated. Continue reading with offset: 101';
    const spellings = [
      { path: 'src/big.ts', offset: 1, limit: 100 },
      { path: './src/big.ts', offset: 1, limit: 100 },
      { filePath: '/workspace/proj/src/big.ts', offset: 1, limit: 100 },
      { path: 'src//big.ts', offset: 1, limit: 100 },
      { path: 'src/big.ts', offset: 1, limit: 100 },
    ];
    for (let i = 0; i < spellings.length; i++) {
      await hook['tool.execute.before'](beforeInput({ callID: `p${i + 1}` }), {
        args: spellings[i],
      });
      const out = {
        output:
          i === 2
            ? 'Read file /workspace/proj/src/big.ts, lines 1-100\n[content]\nOutput truncated. Continue reading with offset: 101'
            : truncatedPage1,
        metadata: {},
      };
      await hook['tool.execute.after'](
        afterInput({ callID: `p${i + 1}` }),
        out,
      );
      if (i >= 2) {
        expect(out.output).toContain(LOOP_GUARD_WARNING);
      }
    }

    // 6th read of the same page is blocked even with another path alias
    await expect(
      hook['tool.execute.before'](beforeInput({ callID: 'p6_same' }), {
        args: { path: './src/big.ts', offset: 1, limit: 100 },
      }),
    ).rejects.toThrow('infinite loop');

    await expect(
      hook['tool.execute.before'](beforeInput({ callID: 'p6_next' }), {
        args: { path: 'src/big.ts', offset: 101, limit: 100 },
      }),
    ).resolves.toBeUndefined();
    await expect(
      hook['tool.execute.before'](beforeInput({ callID: 'p6_wider_limit' }), {
        args: { path: 'src/big.ts', offset: 1, limit: 200 },
      }),
    ).resolves.toBeUndefined();
  });

  test('normalizes a dotdot-prefixed file name across path spellings', async () => {
    // `..foo.ts` is a file inside the workspace, not a parent traversal:
    // the relative and absolute spellings must canonicalize identically,
    // or alternating them evades the loop counter forever.
    hook = createToolLoopGuardHook({ directory: '/workspace/proj' });
    const spellings = [
      { path: '..foo.ts', offset: 1, limit: 100 },
      { filePath: '/workspace/proj/..foo.ts', offset: 1, limit: 100 },
      { path: '..foo.ts', offset: 1, limit: 100 },
      { filePath: '/workspace/proj/..foo.ts', offset: 1, limit: 100 },
      { path: '..foo.ts', offset: 1, limit: 100 },
    ];
    for (let i = 0; i < spellings.length; i++) {
      await hook['tool.execute.before'](beforeInput({ callID: `d${i + 1}` }), {
        args: spellings[i],
      });
      const out = {
        output:
          i % 2 === 1
            ? 'Read file /workspace/proj/..foo.ts, lines 1-100\n[content]'
            : 'Read file ..foo.ts, lines 1-100\n[content]',
        metadata: {},
      };
      await hook['tool.execute.after'](
        afterInput({ callID: `d${i + 1}` }),
        out,
      );
      if (i >= 2) {
        expect(out.output).toContain(LOOP_GUARD_WARNING);
      }
    }

    await expect(
      hook['tool.execute.before'](beforeInput({ callID: 'd6_same' }), {
        args: { filePath: '/workspace/proj/..foo.ts', offset: 1, limit: 100 },
      }),
    ).rejects.toThrow('infinite loop');
  });

  test('observeNewUserMessage resets read streak across external user turns but ignores internal admissions', async () => {
    for (let i = 1; i <= 5; i++) {
      await runIdenticalCall(`t1_${i}`, { filePath: 'a.ts' });
    }
    // Internal admission (wake / background notification) must NOT clear a confirmed block
    hook.observeNewUserMessage('s1', 'msg-internal-wake', {
      internalAdmission: true,
    });
    await expect(
      hook['tool.execute.before'](beforeInput({ callID: 't1_blocked' }), {
        args: { filePath: 'a.ts' },
      }),
    ).rejects.toThrow('infinite loop');

    // Genuine external user message resets the streak
    hook.observeNewUserMessage('s1', 'msg-next-turn');
    const fresh = await runIdenticalCall('t2_1', { filePath: 'a.ts' });
    expect(fresh.output).toBe('...file contents...');
  });
});

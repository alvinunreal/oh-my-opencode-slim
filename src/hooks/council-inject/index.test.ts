import { describe, expect, test } from 'bun:test';
import { createInternalAgentTextPart } from '../../utils/internal-initiator';
import {
  buildCouncilModeBlock,
  COUNCIL_INJECT_METADATA_KEY,
  createCouncilInjectHook,
  matchesCouncilTrigger,
} from './index';

const SEATS = ['councillor-alpha', 'councillor-beta'] as const;
const isCaller = (agent: string) => agent === 'orchestrator';

function blockFor(
  wording: {
    tool: string;
    agentParam: string;
    resumeParam: string;
  },
  seatNames: readonly string[] = SEATS,
  synthesisAgent = 'council',
): string {
  return buildCouncilModeBlock({ wording, seatNames, synthesisAgent });
}

describe('matchesCouncilTrigger', () => {
  test('matches ASCII keywords with word boundaries', () => {
    expect(matchesCouncilTrigger('run a council on this')).toBe(true);
    expect(matchesCouncilTrigger('please get a second opinion')).toBe(true);
    expect(matchesCouncilTrigger('this plan needs consensus')).toBe(true);
    expect(matchesCouncilTrigger('@council compare these')).toBe(true);
    expect(matchesCouncilTrigger('dispatch @councillor-a now')).toBe(true);
    // Plural forms are natural council phrasing and must trigger too.
    expect(matchesCouncilTrigger('ask the councillors')).toBe(true);
    expect(matchesCouncilTrigger('gather opinions from multiple models')).toBe(
      true,
    );
  });

  test('matches CJK keywords by substring', () => {
    expect(matchesCouncilTrigger('拉个议会评估一下')).toBe(true);
    expect(matchesCouncilTrigger('多方代理讨论，要共识')).toBe(true);
    expect(matchesCouncilTrigger('多模型交叉验证')).toBe(true);
    expect(matchesCouncilTrigger('用多代理的方式再讨论一遍')).toBe(true);
  });

  test('matches keywords in every supported language', () => {
    // 日本語
    expect(matchesCouncilTrigger('この件は評議会にかけよう')).toBe(true);
    expect(matchesCouncilTrigger('円卓会議で合意を取りたい')).toBe(true);
    expect(matchesCouncilTrigger('セカンドオピニオンが欲しい')).toBe(true);
    expect(matchesCouncilTrigger('マルチエージェントで意見を集めて')).toBe(
      true,
    );
    // 한국어
    expect(matchesCouncilTrigger('평의회에 부탁해보자')).toBe(true);
    expect(matchesCouncilTrigger('원탁 토의로 합의를 만들자')).toBe(true);
    expect(matchesCouncilTrigger('여러 모델에게 물어봐')).toBe(true);
    // فارسی
    expect(matchesCouncilTrigger('لطفاً از شورا بپرس')).toBe(true);
    expect(matchesCouncilTrigger('اینجا به اجماع نیاز داریم')).toBe(true);
    expect(matchesCouncilTrigger('چند مدل نظر بدهند')).toBe(true);
    // 繁體中文
    expect(matchesCouncilTrigger('開個圓桌會議求共識')).toBe(true);
    expect(matchesCouncilTrigger('問問其他模型的第二意見')).toBe(true);
  });

  test('matches broader English council phrasings', () => {
    expect(matchesCouncilTrigger('get diverse perspectives on this')).toBe(
      true,
    );
    expect(matchesCouncilTrigger('use it as a sounding board')).toBe(true);
    expect(matchesCouncilTrigger('is this a deliberate design choice?')).toBe(
      true,
    );
    expect(matchesCouncilTrigger('compare it as a multi-agent approach')).toBe(
      true,
    );
  });

  test('does not match single-token hot words', () => {
    expect(matchesCouncilTrigger('switch the model for this task')).toBe(false);
    expect(matchesCouncilTrigger('このモデルは速い')).toBe(false);
  });

  test('does not match plain text without triggers', () => {
    expect(matchesCouncilTrigger('fix the login bug')).toBe(false);
    expect(matchesCouncilTrigger('refactor the parser module')).toBe(false);
  });

  test('does not match keywords inside code fences or inline code', () => {
    expect(
      matchesCouncilTrigger(
        'review my config:\n```jsonc\n"council": { "presets": {} }\n```\nthanks',
      ),
    ).toBe(false);
    expect(
      matchesCouncilTrigger('the `council` key goes in the plugin config'),
    ).toBe(false);
  });

  test('does not match slash commands', () => {
    expect(matchesCouncilTrigger('/council run this')).toBe(false);
  });

  test('does not do negation parsing (recall-biased)', () => {
    expect(matchesCouncilTrigger('上次没用 council，这次来一次')).toBe(true);
    expect(matchesCouncilTrigger('do not use council here')).toBe(true);
  });
});

describe('buildCouncilModeBlock', () => {
  test('v2 wording renders the concrete two-seat procedure', () => {
    const block = blockFor({
      tool: 'subagent',
      agentParam: 'agent',
      resumeParam: 'sessionID',
    });

    expect(block).toContain('## Council Mode');
    // Descriptive gate, not a restrictive one: weaker models must still run
    // the procedure on a genuine ask.
    expect(block).toContain(
      'When the conversation calls for multi-model consensus',
    );
    // The on-demand procedure publishes the concrete seat names.
    expect(block).toContain(
      'Ask these seats in parallel: councillor-alpha, councillor-beta',
    );
    expect(block).toContain('one subagent() call per seat');
    expect(block).toContain('agent=<exact name>');
    expect(block).toContain('seats use their preset models');
    expect(block).not.toContain('## Council roster');
    // The synthesis call names the configured synthesizer and its parameters.
    expect(block).toMatch(
      /subagent\(agent='council', description='Council synthesis', prompt=/,
    );
    // Harness assembly: the synthesis call carries only returned refs; the
    // harness attaches the responses.
    expect(block).toContain("'Seats: <id, id>' line");
    expect(block).toContain('returned sessionIDs');
    expect(block).toContain('the harness attaches verified responses');
    expect(block).toContain('do not paste them');
  });

  test('v1 wording uses task/subagent_type', () => {
    const block = blockFor({
      tool: 'task',
      agentParam: 'subagent_type',
      resumeParam: 'task_id',
    });

    expect(block).toContain(
      'Ask these seats in parallel: councillor-alpha, councillor-beta',
    );
    expect(block).toContain('one task() call per seat');
    expect(block).toContain('subagent_type=<exact name>');
    expect(block).not.toContain('subagent(');
    expect(block).toMatch(/task\(subagent_type='council', description=/);
    expect(block).toContain("'Seats: <id, id>' line");
    expect(block).toContain('returned task_ids');
    expect(block).toContain('the harness attaches verified responses');
  });

  test('a custom seat name is listed verbatim', () => {
    const block = blockFor(
      { tool: 'subagent', agentParam: 'agent', resumeParam: 'sessionID' },
      ['ConfiguredSeat'],
    );
    expect(block).toContain('Ask these seats in parallel: ConfiguredSeat');
    expect(block).not.toContain('councillor-alpha');
  });

  test('a custom synthesizer display name is targeted verbatim', () => {
    const block = blockFor(
      { tool: 'subagent', agentParam: 'agent', resumeParam: 'sessionID' },
      SEATS,
      'ArchitectureCouncil',
    );
    expect(block).toContain("agent='ArchitectureCouncil'");
    expect(block).not.toContain("agent='council'");
  });

  test('ref-passing wording replaced the old paste-the-responses instruction', () => {
    for (const wording of [
      { tool: 'subagent', agentParam: 'agent', resumeParam: 'sessionID' },
      { tool: 'task', agentParam: 'subagent_type', resumeParam: 'task_id' },
    ]) {
      const block = blockFor(wording);
      expect(block).not.toContain('every seat response labeled');
      expect(block).not.toContain('Synthesize council report');
    }
  });

  test('two- and three-seat procedures fit 715 bytes including the wrapper', () => {
    for (const seatNames of [
      ['councillor-alpha', 'councillor-beta'],
      ['councillor-alpha', 'councillor-beta', 'councillor-gamma'],
    ]) {
      for (const wording of [
        { tool: 'subagent', agentParam: 'agent', resumeParam: 'sessionID' },
        { tool: 'task', agentParam: 'subagent_type', resumeParam: 'task_id' },
      ]) {
        const block = blockFor(wording, seatNames, 'ArchitectureCouncil');
        expect(
          Buffer.byteLength(`<system-reminder>\n${block}\n</system-reminder>`),
        ).toBeLessThanOrEqual(715);
      }
    }
  });

  test('block bytes are pure and stable across repeated renders and transforms (cache safety)', async () => {
    const wordings = [
      {
        tool: 'subagent',
        agentParam: 'agent',
        resumeParam: 'sessionID',
      },
      { tool: 'task', agentParam: 'subagent_type', resumeParam: 'task_id' },
    ];
    for (const wording of wordings) {
      // Pure function of the options: repeated renders are byte-identical.
      const block1 = blockFor(wording);
      const block2 = blockFor(wording);
      expect(block1).toContain('## Council Mode');
      expect(block1).toBe(block2);
      const hook = createCouncilInjectHook({
        wording,
        seatNames: SEATS,
        synthesisAgent: 'council',
      });
      const repeat = hook['experimental.chat.messages.transform'];
      const render = () => ({
        messages: [
          {
            info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
            parts: [{ type: 'text', text: 'run a council on this' }],
          },
        ],
      });
      const first = render();
      await repeat({}, first, undefined, isCaller);
      const second = render();
      await repeat({}, second, undefined, isCaller);
      await repeat({}, second, undefined, isCaller);
      // Same bytes at the same position on every first hit, and a repeated
      // transform on one payload never mutates them.
      expect(
        (second.messages[0] as { parts: { text: string }[] }).parts[1],
      ).toEqual((first.messages[0] as { parts: { text: string }[] }).parts[1]);
      expect(
        (second.messages[0] as { parts: { text: string }[] }).parts[1].text,
      ).toContain('## Council Mode');
    }
  });
});

describe('createCouncilInjectHook', () => {
  const hook = createCouncilInjectHook({
    wording: {
      tool: 'subagent',
      agentParam: 'agent',
      resumeParam: 'sessionID',
    },
    seatNames: SEATS,
    synthesisAgent: 'council',
  });
  const transform = (_input: object, output: { messages: unknown[] }) =>
    hook['experimental.chat.messages.transform'](
      {},
      output,
      undefined,
      isCaller,
    );

  test('checks the historical caller only for a genuine keyword match', async () => {
    const message = (
      agent: string,
      text: string,
      metadata?: Record<string, unknown>,
    ) => ({
      info: { agent, role: 'user', sessionID: 's1', metadata },
      parts: [{ type: 'text', text }],
    });
    const output = {
      messages: [
        message('build', 'Review this'),
        message('build', 'Council result', { source: 'subagent' }),
        message('observer', 'Need a second opinion'),
        message('build', 'Need a second opinion'),
        message('plan', 'Need a council'),
      ],
    };
    const checked: string[] = [];
    const apply = () =>
      hook['experimental.chat.messages.transform'](
        {},
        output,
        undefined,
        async (agent) => {
          checked.push(agent);
          return agent === 'build' || agent === 'plan';
        },
      );
    await apply();
    await apply();
    expect(checked).toEqual(['observer', 'build']);
    expect(output.messages.map(({ parts }) => parts.length)).toEqual([
      1, 1, 1, 2, 1,
    ]);
  });

  test('appends the block only to matching orchestrator messages', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'fix the parser' }],
        },
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'run a council on the plan' }],
        },
      ],
    };

    await transform({}, output);

    expect(output.messages[0].parts.length).toBe(1);
    expect(output.messages[1].parts.length).toBe(2);
    const injected = output.messages[1].parts[1];
    expect(injected).toMatchObject({
      synthetic: true,
      metadata: { [COUNCIL_INJECT_METADATA_KEY]: true },
    });
    expect(injected.text).toContain('## Council Mode');
    expect(injected.text).toContain('councillor-alpha, councillor-beta');
  });

  test.each([
    'get a consensus from multiple models',
    'do not use council here',
    'The docs say "run a council" in the log',
  ])('matching prose injects without intent parsing: %s', async (text) => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text }],
        },
      ],
    };

    await transform({}, output);

    expect(output.messages[0].parts.length).toBe(2);
    expect(output.messages[0].parts[1]).toMatchObject({ synthetic: true });
  });

  test('fenced and inline code citations never inject', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [
            {
              type: 'text',
              text: 'The `council` key goes here:\n```jsonc\n"council": { "presets": {} }\n```',
            },
          ],
        },
      ],
    };

    await transform({}, output);

    expect(output.messages[0].parts.length).toBe(1);
  });

  test('scans every text part, not just the first', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [
            { type: 'text', text: 'compare these two designs' },
            { type: 'text', text: 'and run a council before choosing' },
          ],
        },
      ],
    };

    await transform({}, output);

    expect(output.messages[0].parts.length).toBe(3);
    expect(output.messages[0].parts[2]).toMatchObject({ synthetic: true });
  });

  test('a leading slash command disables the whole multipart message', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [
            { type: 'text', text: '/preset openai' },
            { type: 'text', text: 'and run a council after that' },
          ],
        },
      ],
    };

    await transform({}, output);

    // Slash commands never trigger, even when a later part carries a
    // trigger word.
    expect(output.messages[0].parts.length).toBe(2);
  });

  test('the first eligible text part owns the slash-command veto', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [
            { type: 'text', synthetic: true, text: 'run a council' },
            createInternalAgentTextPart('run a council'),
            { type: 'text', text: '`config`\n /preset openai' },
            { type: 'text', text: 'and get a second opinion' },
          ],
        },
      ],
    };

    await transform({}, output);

    expect(output.messages[0].parts.length).toBe(4);
  });

  test('ineligible leading parts do not hide a later keyword', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [
            {
              type: 'text',
              synthetic: true,
              text: 'prior reminder',
            },
            createInternalAgentTextPart('internal note'),
            { type: 'text', text: 'please get a second opinion on this' },
          ],
        },
      ],
    };

    await transform({}, output);

    expect(output.messages[0].parts.length).toBe(4);
    expect(output.messages[0].parts[3]).toMatchObject({ synthetic: true });
  });

  test('does not inject onto non-orchestrator messages', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'explorer', sessionID: 's1' },
          parts: [
            { type: 'text', text: 'please get a second opinion on this' },
          ],
        },
      ],
    };

    await transform({}, output);

    expect(output.messages[0].parts.length).toBe(1);
  });

  test('does not inject onto internal initiator parts', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [createInternalAgentTextPart('wake: run a council now')],
        },
      ],
    };

    await transform({}, output);

    expect(output.messages[0].parts.length).toBe(1);
  });

  test('synthetic keyword mentions never trigger', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [
            { type: 'text', synthetic: true, text: 'run a council' },
            { type: 'text', text: 'fix the parser' },
          ],
        },
      ],
    };

    await transform({}, output);

    expect(output.messages[0].parts.length).toBe(2);
  });

  test.each([false, true])(
    'another session cannot trigger or suppress injection (tagged: %s)',
    async (tagged) => {
      const output = {
        messages: [
          {
            info: { role: 'user', agent: 'orchestrator', sessionID: 'other' },
            parts: [
              { type: 'text', text: 'run a council on this' },
              ...(tagged
                ? [
                    {
                      type: 'text',
                      synthetic: true,
                      text: 'other session block',
                      metadata: { [COUNCIL_INJECT_METADATA_KEY]: true },
                    },
                  ]
                : []),
            ],
          },
          {
            info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
            parts: [{ type: 'text', text: 'please get a second opinion' }],
          },
        ],
      };
      const otherSessionBytes = JSON.stringify(output.messages[0]);

      await transform({}, output);

      expect(JSON.stringify(output.messages[0])).toBe(otherSessionBytes);
      expect(output.messages[1].parts.length).toBe(2);
      expect(output.messages[1].parts[1]).toMatchObject({
        metadata: { [COUNCIL_INJECT_METADATA_KEY]: true },
      });
    },
  );

  test('council block persists across a specialist turn (issue #1640)', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'run a council on this' }],
        },
      ],
    };

    await transform({}, output);
    const anchorBytes = JSON.stringify(output.messages[0]);
    expect(
      output.messages[0].parts.some(
        (part) => part.metadata?.[COUNCIL_INJECT_METADATA_KEY] === true,
      ),
    ).toBe(true);

    output.messages.push({
      info: { role: 'user', agent: 'explorer', sessionID: 's1' },
      parts: [{ type: 'text', text: 'specialist turn' }],
    });
    await transform({}, output);

    expect(JSON.stringify(output.messages[0])).toBe(anchorBytes);
    expect(
      output.messages[0].parts.some(
        (part) => part.metadata?.[COUNCIL_INJECT_METADATA_KEY] === true,
      ),
    ).toBe(true);
    expect(output.messages[1].parts).toHaveLength(1);
  });

  test('is idempotent across repeated transforms on the same payload', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'run a council' }],
        },
      ],
    };

    await transform({}, output);
    const partsAfterFirst = [...output.messages[0].parts];
    await transform({}, output);

    // The tagged-part dedupe keeps the second run from appending again.
    expect(output.messages[0].parts.length).toBe(2);
    expect(output.messages[0].parts[1]).toEqual(partsAfterFirst[1]);
  });

  test('replays byte-identical blocks on later turns (cache safety)', async () => {
    const turnOne = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'run a council on this' }],
        },
      ],
    };
    await transform({}, turnOne);

    // Turn two: the host re-renders history WITHOUT the injected part (it is
    // never persisted) and adds a new user message. The historical block must
    // be re-derived at the same position with the same bytes.
    const turnTwo = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'run a council on this' }],
        },
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'thanks, now just fix it' }],
        },
      ],
    };
    await transform({}, turnTwo);

    expect(turnTwo.messages[0].parts.length).toBe(2);
    expect(turnTwo.messages[0].parts[1]).toEqual(turnOne.messages[0].parts[1]);
    expect(turnTwo.messages[1].parts.length).toBe(1);
  });

  test('injects once per transcript: later triggers never add a second block', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'run a council on the API design' }],
        },
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [
            { type: 'text', text: 'also get a second opinion on the CLI' },
          ],
        },
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: '再来一轮共识确认一下' }],
        },
      ],
    };

    await transform({}, output);

    // First-hit: exactly one block, on the earliest triggering message.
    expect(output.messages[0].parts.length).toBe(2);
    expect(output.messages[1].parts.length).toBe(1);
    expect(output.messages[2].parts.length).toBe(1);
  });

  test('a block already in the payload suppresses any further injection', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [
            { type: 'text', text: 'run a council on this' },
            {
              type: 'text',
              synthetic: true,
              text: 'pre-existing block',
              metadata: { [COUNCIL_INJECT_METADATA_KEY]: true },
            },
          ],
        },
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'another trigger: consensus check' }],
        },
      ],
    };

    await transform({}, output);

    // The existing tagged part satisfies the one-block invariant; a new
    // triggering message must not grow a second one.
    expect(output.messages[0].parts.length).toBe(2);
    expect(output.messages[1].parts.length).toBe(1);
  });
});

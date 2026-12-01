import { describe, expect, test } from 'bun:test';
import { createInternalAgentTextPart } from '../../utils/internal-initiator';
import {
  buildCouncilModeBlock,
  COUNCIL_INJECT_METADATA_KEY,
  createCouncilInjectHook,
  hasCouncilPrefix,
} from './index';

const SEATS = ['councillor-alpha', 'councillor-beta'] as const;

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

describe('hasCouncilPrefix', () => {
  test('matches an explicit Council: prefix, case-insensitively', () => {
    expect(hasCouncilPrefix('Council: review this design')).toBe(true);
    expect(hasCouncilPrefix('council: review this design')).toBe(true);
    expect(hasCouncilPrefix('COUNCIL: review this design')).toBe(true);
    expect(hasCouncilPrefix('  Council: review this design')).toBe(true);
  });

  test('does not match ordinary council keywords', () => {
    expect(hasCouncilPrefix('run a council on this')).toBe(false);
    expect(hasCouncilPrefix('please get a second opinion')).toBe(false);
    expect(hasCouncilPrefix('this plan needs consensus')).toBe(false);
    expect(hasCouncilPrefix('@council compare these')).toBe(false);
    expect(hasCouncilPrefix('ask the councillors')).toBe(false);
    expect(hasCouncilPrefix('拉个议会评估一下')).toBe(false);
    expect(hasCouncilPrefix('この件は評議会にかけよう')).toBe(false);
    expect(hasCouncilPrefix('평의회에 부탁해보자')).toBe(false);
    expect(hasCouncilPrefix('لطفاً از شورا بپرس')).toBe(false);
  });

  test('does not match quoted, fenced or inline citations', () => {
    expect(hasCouncilPrefix('they wrote "Council: run this" in the log')).toBe(
      false,
    );
    expect(hasCouncilPrefix('```\nCouncil: run this\n```')).toBe(false);
    expect(hasCouncilPrefix('the `Council:` prefix goes first')).toBe(false);
    // A prefix mentioned later in prose is not a prefix.
    expect(hasCouncilPrefix('Note: Council: is the trigger')).toBe(false);
  });

  test('does not match slash commands or negations', () => {
    expect(hasCouncilPrefix('/council run this')).toBe(false);
    expect(hasCouncilPrefix('/Council: run this')).toBe(false);
    expect(hasCouncilPrefix('do not use Council: here')).toBe(false);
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
    // Seat names are listed concretely: the static `## Council` pointer may
    // be disabled (`council-roster`) or replaced by a native prompt.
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
            parts: [{ type: 'text', text: 'Council: run this' }],
          },
        ],
      });
      const first = render();
      await repeat({}, first);
      const second = render();
      await repeat({}, second);
      await repeat({}, second);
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
  const transform = hook['experimental.chat.messages.transform'];

  test('appends the block only to matching orchestrator messages', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'fix the parser' }],
        },
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'council: run on the plan' }],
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

  test('ordinary council keywords never inject', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [
            { type: 'text', text: 'get a consensus from multiple models' },
          ],
        },
      ],
    };

    await transform({}, output);

    expect(output.messages[0].parts.length).toBe(1);
  });

  test('quoted and fenced citations never inject', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [
            {
              type: 'text',
              text: 'The docs say "Council: run this" and:\n```\nCouncil: run this\n```',
            },
          ],
        },
      ],
    };

    await transform({}, output);

    expect(output.messages[0].parts.length).toBe(1);
  });

  test('the prefix must sit on the first eligible text part', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [
            { type: 'text', text: 'compare these two designs' },
            { type: 'text', text: 'Council: and review both' },
          ],
        },
      ],
    };

    await transform({}, output);

    // A prefix in a later part must not inject around prose that opened the
    // message.
    expect(output.messages[0].parts.length).toBe(2);
  });

  test('ineligible leading parts do not consume the prefix slot', async () => {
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
            { type: 'text', text: 'Council: review this' },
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
          parts: [{ type: 'text', text: 'Council: review this' }],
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
          parts: [
            createInternalAgentTextPart('wake: Council: run a council now'),
          ],
        },
      ],
    };

    await transform({}, output);

    expect(output.messages[0].parts.length).toBe(1);
  });

  test('council block persists across a specialist turn (issue #1640)', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'Council: run on this' }],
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
          parts: [{ type: 'text', text: 'Council: run' }],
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
          parts: [{ type: 'text', text: 'Council: run on this' }],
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
          parts: [{ type: 'text', text: 'Council: run on this' }],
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

  test('injects once per transcript: later prefixes never add a second block', async () => {
    const output = {
      messages: [
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'Council: review the API design' }],
        },
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'Council: also review the CLI' }],
        },
        {
          info: { role: 'user', agent: 'orchestrator', sessionID: 's1' },
          parts: [{ type: 'text', text: 'Council: one more round' }],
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
            { type: 'text', text: 'Council: run on this' },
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
          parts: [{ type: 'text', text: 'Council: another round' }],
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

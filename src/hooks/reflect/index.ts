import { createInternalAgentTextPart } from '../../utils/internal-initiator';
import { registerCommandHook } from '../command-hook-utils';

const COMMAND_NAME = 'reflect';

function activationPrompt(
  focus: string,
  isSessionMode = false,
  lastN = 50,
): string {
  const focusBlock = focus
    ? ['Focus:', focus]
    : [
        'Focus:',
        isSessionMode
          ? 'Analyze recent sessions to find repeated patterns, friction, and improvement opportunities.'
          : 'Review recent work broadly and identify repeated workflow friction worth improving.',
      ];

  const modeBlock = isSessionMode
    ? [
        '',
        'Session Reflection Mode:',
        `- Analyze the last ${lastN} sessions (use --last N to adjust)`,
        '- Discover and load sessions from SQLite as described in the skill',
        '- Analyze each session for patterns and friction',
        '- Aggregate findings across all sessions',
        '- Report with scope (global/cross-repo/project-specific), confidence, and impact',
      ]
    : [];

  return [
    'Use the reflect skill for this request.',
    '',
    'Reflect requirements:',
    '- inspect existing skills, commands, agents, prompt overrides, MCP permissions, config, and project playbooks before suggesting anything new;',
    '- find repeated workflow patterns from the current conversation, project notes, local memories, logs, or session artifacts that are available and safe to inspect;',
    '- prefer evidence from repeated recent behavior over speculation;',
    '- recommend the smallest useful improvement: prompt/config rule, skill, command, custom agent, MCP/tool permission change, project playbook, or skip;',
    '- treat creating nothing as a valid result when evidence is weak;',
    '- ask before changing prompts, skills, commands, agents, MCP access, or config unless the user explicitly requested the exact edit;',
    '- return a compact report with findings, recommended changes, skipped candidates, and items needing more evidence.',
    ...modeBlock,
    '',
    ...focusBlock,
  ].join('\n');
}

export function createReflectCommandHook(
  isSkillAvailable: () => Promise<boolean>,
): {
  registerCommand: (config: Record<string, unknown>) => void;
  handleCommandExecuteBefore: (
    input: { command: string; sessionID: string; arguments: string },
    output: { parts: Array<{ type: string; text?: string }> },
  ) => Promise<void>;
} {
  let shouldHandleCommand = false;

  return {
    registerCommand: (opencodeConfig) => {
      shouldHandleCommand ||= registerCommandHook(
        opencodeConfig,
        COMMAND_NAME,
        'Review repeated work and suggest workflow improvements',
        'Use reflect to learn from repeated workflows and suggest reusable improvements',
      );
    },

    handleCommandExecuteBefore: async (input, output) => {
      if (input.command !== COMMAND_NAME || !shouldHandleCommand) return;
      if (!(await isSkillAvailable())) {
        const attachments = output.parts.filter((part) => part.type !== 'text');
        output.parts.length = 0;
        output.parts.push(
          createInternalAgentTextPart(
            'Tell the user that /reflect cannot run because no reflect Skill is available in OpenCode. Check Skill installation and native skill.use policies, or use disabled_commands to hide the command.',
          ),
          ...attachments,
        );
        return;
      }

      const args = input.arguments.trim();
      // Flags count only as whole tokens: a focus that merely mentions a
      // flag-like substring (e.g. `my--sessions-notes`) must stay focus
      // text, not switch modes or lose characters.
      const isSessionMode = /(?:^|\s)--sessions(?=\s|$)/.test(args);
      const lastMatch = args.match(/(?:^|\s)--last\s+(\d+)(?=\s|$)/);
      const last = lastMatch
        ? Math.min(Math.max(parseInt(lastMatch[1], 10), 1), 100)
        : 50;

      // Remove flags from focus text
      const focus = args
        .replace(/(?:^|\s)--sessions(?=\s|$)/g, ' ')
        .replace(/(?:^|\s)--last\s+\d+(?=\s|$)/g, ' ')
        .trim();

      const attachments = output.parts.filter((part) => part.type !== 'text');
      output.parts.length = 0;
      output.parts.push({
        type: 'text',
        text: activationPrompt(focus, isSessionMode, last),
      });
      output.parts.push(...attachments);
    },
  };
}

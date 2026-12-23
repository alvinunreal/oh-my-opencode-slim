import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PluginInput } from '../plugin-contract';
import { isRecord } from '../utils/guards';
import { SLIM_INTERNAL_INITIATOR_MARKER } from '../utils/internal-initiator';
import type { ExperimentalV2 } from '../v2/client-shim';
import { admitInternalSynthetic } from '../v2/internal-admissions';
import type { ToolDefinition } from './types';

const MAX_REPORT_LENGTH = 2000;

const TASK_REPORT_ARGS = {
  kind: z
    .enum(['progress', 'escalation'])
    .describe(
      'Use progress for a material update; escalation for a blocker or decision.',
    ),
  message: z
    .string()
    .trim()
    .min(1)
    .max(MAX_REPORT_LENGTH)
    .describe(`Update for the parent (max ${MAX_REPORT_LENGTH} characters)`),
};

export function createTaskReportTool(options: {
  input: PluginInput;
  isDisposed?: () => boolean;
}): Record<'task_report', ToolDefinition> {
  const task_report = {
    description:
      'Send a bounded progress update or blocker to the calling child’s verified parent. Use for material milestones, consequential findings, blockers, or decisions the parent must make. Requests a wake unless the parent was interrupted; processing is not confirmed.',
    args: TASK_REPORT_ARGS,
    async execute(args, toolContext) {
      if (options.isDisposed?.()) throw new Error('Plugin is disposing');
      const childSessionID = toolContext?.sessionID;
      if (!childSessionID) {
        throw new Error('task_report requires a subagent session');
      }

      const session = (
        options.input as PluginInput & { experimental_v2?: ExperimentalV2 }
      ).experimental_v2?.session;
      if (
        !session ||
        typeof session.get !== 'function' ||
        typeof session.synthetic !== 'function'
      ) {
        throw new Error(
          'task_report requires the native v2 session.get and session.synthetic capabilities',
        );
      }

      const child = await session.get({ sessionID: childSessionID });
      if (options.isDisposed?.()) throw new Error('Plugin is disposing');

      if (!isRecord(child) || child.id !== childSessionID) {
        throw new Error('Could not verify the calling subagent session');
      }
      const parentID = child.parentID;
      if (typeof parentID !== 'string' || !parentID) {
        throw new Error('task_report is only available in a child session');
      }

      // Parent read supplies only the last outcome: an interrupted parent is
      // not woken. Parent existence stays the host admission authority.
      const parent = await session.get({ sessionID: parentID });
      if (options.isDisposed?.()) throw new Error('Plugin is disposing');

      if (!isRecord(parent) || parent.id !== parentID) {
        throw new Error('Could not verify the owning parent session');
      }
      const dormant = parent.outcome === 'interrupted';

      const agent = typeof child.agent === 'string' ? child.agent : undefined;
      const updateID = randomUUID();
      const message = [
        `<subagent-update id="${updateID}" kind="${args.kind}">`,
        `From @${agent ?? 'subagent'} (session ${childSessionID}):`,
        args.message.trim(),
        '</subagent-update>',
      ].join('\n');
      const text = `${message}\n${SLIM_INTERNAL_INITIATOR_MARKER}`;
      const description = 'oh-my-opencode-slim internal initiator';

      if (options.isDisposed?.()) throw new Error('Plugin is disposing');

      await admitInternalSynthetic(
        session,
        {
          sessionID: parentID,
          text,
          description,
          delivery: 'steer',
          resume: !dormant,
        },
        () => {
          throw new Error('The parent session did not accept the report');
        },
      );

      return dormant
        ? `Update ${updateID} accepted for the parent without waking it; processing is not confirmed.`
        : `Update ${updateID} accepted for the parent; wake requested, processing is not confirmed.`;
    },
  } satisfies ToolDefinition<typeof TASK_REPORT_ARGS>;

  return { task_report };
}

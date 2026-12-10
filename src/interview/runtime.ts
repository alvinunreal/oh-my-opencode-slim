import type { PluginInput } from '@opencode-ai/plugin';
import { createInternalAgentTextPart } from '../utils/internal-initiator';
import { resolveSessionAgent, withAgent } from '../utils/prompt-agent';
import type { InterviewMessage } from './types';

export interface InterviewSessionRuntime {
  messages(sessionID: string): Promise<InterviewMessage[]>;
  notify(sessionID: string, text: string): Promise<void>;
  continue(
    sessionID: string,
    text: string,
    model?: { providerID: string; modelID: string },
  ): Promise<void>;
  rename(sessionID: string, title: string): Promise<void>;
}

/** The v1 implementation deliberately stays inside the interview boundary. */
export function createV1InterviewSessionRuntime(
  ctx: PluginInput,
): InterviewSessionRuntime {
  const client = ctx.client;

  return {
    async messages(sessionID) {
      const result = await client.session.messages({
        path: { id: sessionID },
      });
      return result.data as InterviewMessage[];
    },
    async notify(sessionID, text) {
      // `noReply` suppresses the model turn but NOT the agent rewrite: an
      // agent-less body still makes OpenCode resolve its default primary and
      // change the session's agent.
      const agent = await resolveSessionAgent(client, sessionID, {
        directory: ctx.directory,
      });
      if (!agent) return;
      await client.session.prompt({
        path: { id: sessionID },
        body: withAgent(
          {
            noReply: true,
            // `as const` because the literal is no longer in a contextually
            // typed position: withAgent() would widen `type` to string.
            parts: [{ type: 'text' as const, text }],
          },
          agent,
        ),
      });
    },
    async continue(sessionID, text, model) {
      // Preserve the session's live agent (same probe as notify()).
      const agent = await resolveSessionAgent(client, sessionID, {
        directory: ctx.directory,
      });
      if (!agent)
        throw new Error(
          'Cannot continue interview without a resolved session agent',
        );
      await client.session.promptAsync({
        path: { id: sessionID },
        body: withAgent(
          {
            parts: [createInternalAgentTextPart(text)],
            ...(model ? { model } : {}),
          },
          agent,
        ),
      });
    },
    async rename(sessionID, title) {
      await client.session.update({
        path: { id: sessionID },
        body: { title },
      });
    },
  };
}

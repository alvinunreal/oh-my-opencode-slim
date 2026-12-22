/**
 * Internal shared-factory boundary, not a replacement OpenCode SDK.
 * The v2 adapter supplies this v1-style nested client surface.
 */
import type { AgentConfig } from './agents/types';
import type { MessageInfo, MessagePart } from './hooks/types';
import type { ToolDefinition } from './tools/types';

type ClientResponse<T = unknown> = {
  data?: T;
  error?: unknown;
};

type SessionRequest = {
  path: { id: string };
  query?: { directory?: string };
  signal?: AbortSignal;
};

type PromptRequest = SessionRequest & {
  body?: {
    messageID?: string;
    model?: { providerID: string; modelID: string };
    agent?: string;
    noReply?: boolean;
    system?: string;
    tools?: Record<string, boolean>;
    parts: unknown[];
  };
};

/** Only the nested calls used by the shared factory and its consumers. */
export interface PluginClient {
  session: {
    abort?(input: SessionRequest): Promise<unknown>;
    get?(input: SessionRequest): Promise<ClientResponse>;
    messages?(
      input: SessionRequest & {
        query?: { directory?: string; limit?: number };
      },
    ): Promise<ClientResponse>;
    prompt(input: PromptRequest): Promise<unknown>;
    promptAsync(input: PromptRequest): Promise<unknown>;
  };
  app: {
    log(input: {
      body: {
        service: string;
        level: 'debug' | 'info' | 'warn' | 'error';
        message: string;
      };
    }): Promise<unknown>;
  };
  tui: {
    showToast(input: {
      body: {
        title?: string;
        message: string;
        variant: 'info' | 'success' | 'warning' | 'error';
        duration?: number;
      };
    }): Promise<unknown>;
  };
}

export interface PluginInput {
  client: PluginClient;
  directory: string;
  worktree: string;
  [key: string]: unknown;
}

export interface Hooks {
  agent?: Record<string, AgentConfig>;
  tool?: Record<string, ToolDefinition>;
  mcp?: Record<string, unknown>;
  dispose?: () => Promise<void>;
  event?: (input: {
    event: {
      type: string;
      properties?: Record<string, unknown>;
      [key: string]: unknown;
    };
  }) => Promise<void>;
  'tool.execute.before'?: (
    input: { tool: string; sessionID: string; callID: string },
    output: { args: Record<string, unknown> },
  ) => Promise<void>;
  'tool.execute.after'?: (
    input: {
      tool: string;
      sessionID: string;
      callID: string;
      args: Record<string, unknown>;
    },
    output: {
      title: string;
      output: string;
      metadata: Record<string, unknown>;
    },
  ) => Promise<void>;
  'command.execute.before'?: (
    input: { command: string; sessionID: string; arguments: string },
    output: { parts: MessagePart[] },
  ) => Promise<void>;
  'chat.message'?: (
    input: {
      sessionID: string;
      agent?: string;
      model?: { providerID: string; modelID: string; variant?: string };
      messageID?: string;
      variant?: string;
    },
    output: { message: MessageInfo; parts: MessagePart[] },
  ) => Promise<void>;
  'experimental.chat.messages.transform'?: (
    input: Record<string, never>,
    output: { messages: unknown[] },
  ) => Promise<void>;
  [key: string]: unknown;
}

export type Plugin = (
  input: PluginInput,
  options?: Record<string, unknown>,
) => Promise<Hooks>;

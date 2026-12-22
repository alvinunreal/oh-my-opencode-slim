import type { AgentPermission } from './permissions';

/** Only the agent fields produced or read by Slim's shared factory. */
export interface AgentConfig {
  model?: string;
  variant?: string;
  temperature?: number;
  color?: string;
  options?: Record<string, unknown>;
  prompt?: string;
  permission?: 'ask' | 'allow' | 'deny' | AgentPermission;
  description?: string;
  tools?: Record<string, boolean>;
  mode?: 'subagent' | 'primary' | 'all';
  hidden?: boolean;
  [key: string]: unknown;
}

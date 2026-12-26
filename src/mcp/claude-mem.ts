import type { LocalMcpConfig, McpConfig, RemoteMcpConfig } from './types';

const CLAUDE_MEM_LOCAL_MCP: LocalMcpConfig = {
  type: 'local',
  command: ['npx', '-y', 'claude-mem@17.18.1', 'mcp'],
};

const CLAUDE_MEM_REMOTE_MCP: RemoteMcpConfig = {
  type: 'remote',
  url: 'https://cmem.ai/api/mcp',
};

/**
 * Create the opt-in Claude-Mem MCP configuration.
 * @see https://github.com/thedotmack/claude-mem
 */
export function createClaudeMemMcp(
  mode: 'local' | 'remote' = 'local',
): McpConfig {
  return mode === 'remote'
    ? { ...CLAUDE_MEM_REMOTE_MCP }
    : {
        ...CLAUDE_MEM_LOCAL_MCP,
        command: [...CLAUDE_MEM_LOCAL_MCP.command],
      };
}

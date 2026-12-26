import { describe, expect, test } from 'bun:test';
import { adaptMcpServer } from '../v2/setup';
import { createClaudeMemMcp } from './claude-mem';

describe('createClaudeMemMcp', () => {
  test('defaults to pinned local stdio MCP command', () => {
    const config = createClaudeMemMcp();
    expect(config).toEqual({
      type: 'local',
      command: ['npx', '-y', 'claude-mem@17.18.1', 'mcp'],
    });
    expect(adaptMcpServer(config)).toEqual({
      type: 'local',
      command: ['npx', '-y', 'claude-mem@17.18.1', 'mcp'],
    });
  });

  test('supports hosted remote MCP endpoint with OAuth enabled', () => {
    const config = createClaudeMemMcp('remote');
    expect(config).toEqual({
      type: 'remote',
      url: 'https://cmem.ai/api/mcp',
    });
    expect(adaptMcpServer(config)).toEqual({
      type: 'remote',
      url: 'https://cmem.ai/api/mcp',
    });
  });
});

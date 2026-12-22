import { describe, expect, test } from 'bun:test';
import { createBuiltinMcps, getOverriddenBuiltinMcpKeys } from './index';

describe('createBuiltinMcps', () => {
  test('returns all built-in MCPs', () => {
    const mcps = createBuiltinMcps();
    const names = Object.keys(mcps);

    expect(names).toEqual(['context7', 'gh_grep']);
  });

  test('MCP configs have required properties', () => {
    const mcps = createBuiltinMcps();

    for (const [_name, config] of Object.entries(mcps)) {
      expect(config).toBeDefined();
      // Each MCP should have either url (remote) or command (local)
      const hasUrl = 'url' in config;
      const hasCommand = 'command' in config;
      expect(hasUrl || hasCommand).toBe(true);
    }
  });

  test('context7 MCP has correct structure', () => {
    const mcps = createBuiltinMcps();
    const context7 = mcps.context7;

    expect(context7).toBeDefined();
    expect('url' in context7).toBe(true);
  });

  test('gh_grep MCP has correct structure', () => {
    const mcps = createBuiltinMcps();
    const gh_grep = mcps.gh_grep;

    expect(gh_grep).toBeDefined();
    expect('url' in gh_grep).toBe(true);
  });
});

describe('getOverriddenBuiltinMcpKeys', () => {
  test('returns built-in keys the user has defined', () => {
    const builtins = createBuiltinMcps();
    const keys = getOverriddenBuiltinMcpKeys(builtins, {
      gh_grep: { type: 'remote', url: 'https://user.example.com/mcp' },
    });
    expect(keys).toEqual(['gh_grep']);
  });

  test('returns empty when user defines none of the built-ins', () => {
    const keys = getOverriddenBuiltinMcpKeys(createBuiltinMcps(), {
      other_mcp: { type: 'remote', url: 'https://x.example.com' },
    });
    expect(keys).toEqual([]);
  });

  test('counts an entry as user-defined even when null', () => {
    const keys = getOverriddenBuiltinMcpKeys(createBuiltinMcps(), {
      context7: null,
    });
    expect(keys).toEqual(['context7']);
  });
});

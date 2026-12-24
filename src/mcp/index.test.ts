import { describe, expect, test } from 'bun:test';
import { createBattleTrainingMcp } from './battle-training';
import { createBuiltinMcps, getOverriddenBuiltinMcpKeys } from './index';

describe('createBuiltinMcps', () => {
  test('returns all built-in MCPs', () => {
    const mcps = createBuiltinMcps();
    const names = Object.keys(mcps);

    expect(names).toEqual(['context7', 'gh_grep', 'battle_training']);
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

  test('battle_training MCP has correct remote Streamable HTTP structure', () => {
    const mcps = createBuiltinMcps();
    const bt = mcps.battle_training;

    expect(bt).toBeDefined();
    expect(bt.type).toBe('remote');
    expect('url' in bt && bt.url).toBe('https://api.battle.training/mcp');
    expect('oauth' in bt && bt.oauth).toBe(false);
  });

  test('createBattleTrainingMcp attaches Bearer auth header only when key is non-empty', () => {
    const prev = process.env.BATTLE_TRAINING_API_KEY;
    process.env.BATTLE_TRAINING_API_KEY = 'exported_ambient_key';
    try {
      const keyless = createBattleTrainingMcp({});
      expect(keyless.headers).toBeUndefined();

      const blank = createBattleTrainingMcp({ BATTLE_TRAINING_API_KEY: '   ' });
      expect(blank.headers).toBeUndefined();

      const authed = createBattleTrainingMcp({
        BATTLE_TRAINING_API_KEY: 'bt_test_key',
      });
      expect(authed.headers).toEqual({ Authorization: 'Bearer bt_test_key' });

      const fromAmbient = createBattleTrainingMcp();
      expect(fromAmbient.headers).toEqual({
        Authorization: 'Bearer exported_ambient_key',
      });
    } finally {
      if (prev === undefined) {
        delete process.env.BATTLE_TRAINING_API_KEY;
      } else {
        process.env.BATTLE_TRAINING_API_KEY = prev;
      }
    }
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

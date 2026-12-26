import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { getAgentMcpList, parseList } from './agent-mcps';
import { RuntimeConfig } from './runtime';

const DIR = 'agent-mcps-test-dir';

describe('agent-mcps', () => {
  beforeEach(() => {
    RuntimeConfig.reset(DIR);
  });

  afterEach(() => {
    RuntimeConfig.reset(DIR);
  });

  test('parseList supports wildcard, exclusions, explicit lists, and whitespace', () => {
    const all = ['context7', 'gh_grep', 'render', 'trail'];
    expect(parseList(['*', '!render'], all)).toEqual([
      'context7',
      'gh_grep',
      'trail',
    ]);
    expect(parseList([' !render ', ' * '], all)).toEqual([
      'context7',
      'gh_grep',
      'trail',
    ]);
    expect(parseList(['!*', 'context7'], all)).toEqual([]);
    expect(parseList(['trail', 'context7', 'missing'], all)).toEqual([
      'trail',
      'context7',
    ]);
  });

  test('getAgentMcpList prefers explicit override over role defaults and is prototype-safe', () => {
    const runtime = RuntimeConfig.init(DIR, {
      agents: {
        fixer: { mcps: ['*', '!render'] },
        councillor: { mcps: ['context7'] },
      },
    });

    expect(getAgentMcpList('fixer', runtime)).toEqual(['*', '!render']);
    expect(getAgentMcpList('explorer', runtime)).toEqual([
      'context7',
      'gh_grep',
    ]);
    expect(getAgentMcpList('councillor-seat-a', runtime)).toEqual(['context7']);
    expect(getAgentMcpList('constructor', runtime)).toEqual([]);
  });
});

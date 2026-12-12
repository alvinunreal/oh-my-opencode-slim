import { describe, expect, test } from 'bun:test';
import { ALL_AGENT_NAMES } from './config/constants';
import {
  minimumExpectedAgentCount,
  minimumExpectedToolCount,
} from './health-check';

describe('plugin health thresholds', () => {
  test('agent floor accounts for the configured disabled roster', () => {
    expect(
      minimumExpectedAgentCount(['explorer', 'oracle', 'designer', 'fixer']),
    ).toBe(4);
    expect(minimumExpectedAgentCount(['observer'])).toBe(7);
    expect(
      minimumExpectedAgentCount([
        'explorer',
        'oracle',
        'designer',
        'fixer',
        'observer',
      ]),
    ).toBe(3);
  });

  test('agent floor omits council agents when no council is configured', () => {
    expect(minimumExpectedAgentCount(['observer'], false)).toBe(5);
    expect(
      minimumExpectedAgentCount(
        ['explorer', 'oracle', 'designer', 'fixer'],
        false,
      ),
    ).toBe(2);
    expect(minimumExpectedAgentCount(['observer'], true)).toBe(7);
  });

  test('agent floor follows createAgents when council is explicitly disabled', () => {
    expect(minimumExpectedAgentCount(['council', 'observer'])).toBe(5);
    expect(
      minimumExpectedAgentCount(['council', 'observer', 'explorer'], true),
    ).toBe(4);
  });

  test('agent floor safely handles malformed or exhaustive disabled input', () => {
    expect(minimumExpectedAgentCount('' as any)).toBe(ALL_AGENT_NAMES.length);
    expect(minimumExpectedAgentCount(null as any)).toBe(ALL_AGENT_NAMES.length);
    expect(minimumExpectedAgentCount({} as any)).toBe(ALL_AGENT_NAMES.length);
    expect(minimumExpectedAgentCount([...ALL_AGENT_NAMES])).toBe(0);
  });

  test('disabled tools only lower the floor once per active baseline tool', () => {
    const disabled = ['task_reply', 'task_reply', 'webfetch', 'unknown'];
    expect(minimumExpectedToolCount(disabled, true, 'native')).toBe(4);
    expect(minimumExpectedToolCount(disabled, false, 'native')).toBe(4);
    expect(minimumExpectedToolCount(disabled, false, 'off')).toBe(2);
  });

  test('never throws when disabledTools is not an array', () => {
    expect(minimumExpectedToolCount('' as any)).toBe(6);
    expect(minimumExpectedToolCount(null as any)).toBe(6);
    expect(minimumExpectedToolCount({} as any)).toBe(6);
  });

  test('native mode includes the v2 permission reply in its baseline', () => {
    expect(minimumExpectedToolCount([], true, 'native')).toBe(6);
    expect(minimumExpectedToolCount(['task_reply'], true, 'native')).toBe(5);
    expect(minimumExpectedToolCount(['task_cancel'], true, 'native')).toBe(5);
    expect(
      minimumExpectedToolCount(
        ['task_cancel', 'task_status', 'task_reply'],
        true,
        'native',
      ),
    ).toBe(3);
    expect(minimumExpectedToolCount([], true, 'off')).toBe(3);
  });

  test('task_report stays outside the baseline in every host lifecycle', () => {
    for (const mode of ['native', 'off'] as const) {
      expect(minimumExpectedToolCount(['task_report'], true, mode)).toBe(
        minimumExpectedToolCount([], true, mode),
      );
    }
  });

  test('excludes task controls when background jobs are off', () => {
    expect(minimumExpectedToolCount([], true, 'off')).toBe(3);
    expect(minimumExpectedToolCount(['task_reply'], true, 'off')).toBe(3);
    expect(minimumExpectedToolCount(['task_revive'], true, 'off')).toBe(3);
    expect(minimumExpectedToolCount(['task_message'], true, 'off')).toBe(3);
    expect(minimumExpectedToolCount([], false, 'off')).toBe(2);
  });
});

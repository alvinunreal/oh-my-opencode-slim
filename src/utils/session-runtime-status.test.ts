import { describe, expect, test } from 'bun:test';
import {
  composeHostRound,
  hostRoundStateOf,
  hostRoundVerdict,
} from './session-runtime-status';

describe('host round state', () => {
  test('terminal evidence needs outcome and idle together', () => {
    expect(
      hostRoundStateOf({ outcome: 'succeeded', time: { idle: 12 } }),
    ).toEqual({ kind: 'terminal', outcome: 'succeeded', idleAt: 12 });
    expect(hostRoundStateOf({ time: { created: 9 } })).toEqual({
      kind: 'pending',
    });
    expect(hostRoundStateOf(undefined)).toEqual({ kind: 'pending' });
  });

  test('partial or malformed projections fail closed', () => {
    for (const info of [
      { outcome: 'succeeded' },
      { time: { idle: 12 } },
      { outcome: 'completed', time: { idle: 12 } },
      { outcome: 'succeeded', time: { idle: Number.NaN } },
      { outcome: 'succeeded', time: { idle: -1 } },
      { outcome: 'succeeded', time: { idle: 1.5 } },
      { outcome: 'succeeded', time: { idle: Number.MAX_SAFE_INTEGER + 1 } },
    ]) {
      expect(hostRoundStateOf(info).kind).toBe('unknown');
    }
  });
});

describe('host round composition', () => {
  test.each([
    ['succeeded', 'completed'],
    ['failed', 'error'],
    ['interrupted', 'interrupted'],
  ] as const)(
    'maps %s terminal evidence after latest input',
    (outcome, verdict) => {
      const state = { kind: 'terminal', outcome, idleAt: 12 } as const;
      expect(hostRoundVerdict(state, 10)).toBe('terminal');
      expect(composeHostRound(state, 10)).toMatchObject({
        verdict,
        startedAt: 10,
        completedAt: 12,
      });
      if (outcome === 'failed') {
        expect(composeHostRound(state, 10).text).toBe(
          'The historical round failed before an assistant result.',
        );
      }
    },
  );

  test('old or unanchored terminal is pending for the latest input', () => {
    const state = {
      kind: 'terminal',
      outcome: 'succeeded',
      idleAt: 10,
    } as const;
    expect(hostRoundVerdict(state, 10)).toBe('pending');
    expect(composeHostRound(state, 10)).toEqual({
      verdict: 'incomplete',
      startedAt: 10,
    });
    expect(hostRoundVerdict({ ...state, idleAt: 12 }, undefined)).toBe(
      'pending',
    );
    expect(composeHostRound({ ...state, idleAt: 12 }, undefined)).toEqual({
      verdict: 'incomplete',
      startedAt: undefined,
    });
  });

  test('unfinished and unknown remain distinguishable', () => {
    expect(hostRoundVerdict({ kind: 'pending' }, 10)).toBe('pending');
    expect(composeHostRound({ kind: 'pending' }, 10)).toEqual({
      verdict: 'incomplete',
      startedAt: 10,
    });
    const unknown = { kind: 'unknown', reason: 'offline' } as const;
    expect(hostRoundVerdict(unknown, 10)).toBe('unknown');
    expect(composeHostRound(unknown, 10)).toEqual({
      verdict: 'unreadable',
      reason: 'offline',
    });
  });
});

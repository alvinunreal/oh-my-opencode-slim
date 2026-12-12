import { describe, expect, test } from 'bun:test';
import {
  OperationTimeoutError,
  sessionAbortFailure,
  withTimeout,
} from './session';

function never<T>(): Promise<T> {
  return new Promise<T>(() => {});
}

describe('session utilities', () => {
  test('withTimeout resolves without waiting for the timeout', async () => {
    const result = await withTimeout(Promise.resolve('ok'), 50, 'too slow');

    expect(result).toBe('ok');
  });

  test('withTimeout rejects with OperationTimeoutError when operation hangs', async () => {
    await expect(withTimeout(never(), 5, 'too slow')).rejects.toThrow(
      OperationTimeoutError,
    );
  });

  test('sessionAbortFailure reads both SDK envelopes', () => {
    expect(sessionAbortFailure({ error: 'boom' })).toBe(
      'session abort rejected: boom',
    );
    expect(sessionAbortFailure({ error: { message: 'nope' } })).toBe(
      'session abort rejected: {"message":"nope"}',
    );
    expect(sessionAbortFailure(false)).toBe('session abort returned false');
    expect(sessionAbortFailure(undefined)).toBeNull();
    expect(sessionAbortFailure({ data: { ok: true } })).toBeNull();
    expect(sessionAbortFailure(null)).toBeNull();
  });
});

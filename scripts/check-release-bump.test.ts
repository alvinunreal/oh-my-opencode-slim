import { describe, expect, test } from 'bun:test';
import {
  checkReleaseBump,
  detectBumpKind,
  findBreakingCommits,
  parseGitLogRecords,
} from './check-release-bump.mjs';

describe('check-release-bump', () => {
  test('parses git log records with multiline bodies', () => {
    const raw =
      'abcdef1234567890\x1frefactor(agents)!: change config\x1fLine 1\nLine 2\x1e' +
      '1234567890abcdef\x1ffix(tui): minor tweak\x1f\x1e';
    expect(parseGitLogRecords(raw)).toEqual([
      {
        hash: 'abcdef1234567890',
        subject: 'refactor(agents)!: change config',
        body: 'Line 1\nLine 2',
      },
      {
        hash: '1234567890abcdef',
        subject: 'fix(tui): minor tweak',
        body: '',
      },
    ]);
  });

  test('detects Conventional Commit !: headers and BREAKING CHANGE footers', () => {
    const commits = [
      { hash: '11111111', subject: 'fix(foo): normal fix', body: '' },
      {
        hash: '22222222',
        subject: 'refactor(agents)!: remove old key',
        body: '',
      },
      { hash: '33333333', subject: 'feat!: drop legacy mode', body: '' },
      {
        hash: '44444444',
        subject: 'feat(config): change default',
        body: 'Details\n\nBREAKING CHANGE: old key removed',
      },
      {
        hash: '55555555',
        subject: 'chore: bump floor',
        body: 'BREAKING-CHANGE: requires host 3.0',
      },
    ];
    expect(findBreakingCommits(commits).map((c) => c.hash)).toEqual([
      '22222222',
      '33333333',
      '44444444',
      '55555555',
    ]);
  });

  test('blocks release:patch when breaking commits exist', () => {
    const result = checkReleaseBump({
      bump: 'patch',
      sinceTag: 'v3.0.9',
      commits: [
        {
          hash: '70a5ac211f4af981',
          subject: 'refactor(agents)!: delegate permissions',
          body: '',
        },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('Refusing patch release');
    expect(result.error).toContain('70a5ac21');
    expect(result.error).toContain('docs/installation.md#upgrading');
  });

  test('allows release:patch when explicitly overridden or no breaking commits', () => {
    expect(
      checkReleaseBump({
        bump: 'patch',
        sinceTag: 'v3.0.10',
        commits: [{ hash: 'aaaaaaaa', subject: 'fix: small bug', body: '' }],
      }).ok,
    ).toBe(true);

    const overridden = checkReleaseBump({
      bump: 'patch',
      sinceTag: 'v3.0.9',
      allowBreakingPatch: true,
      commits: [
        { hash: '70a5ac21', subject: 'refactor(agents)!: breaking', body: '' },
      ],
    });
    expect(overridden.ok).toBe(true);
    expect(overridden.warning).toContain('Breaking Changes');
  });

  test('permits minor and major releases with a breaking-changes reminder', () => {
    const result = checkReleaseBump({
      bump: 'minor',
      sinceTag: 'v3.0.10',
      commits: [
        { hash: '70a5ac21', subject: 'feat!: breaking change', body: '' },
      ],
    });
    expect(result.ok).toBe(true);
    expect(result.warning).toContain('Breaking Changes');
    expect(result.warning).toContain('docs/installation.md#upgrading');
  });

  test('detectBumpKind classifies patch, minor, major, and prerelease transitions', () => {
    expect(detectBumpKind('v3.0.10', '3.0.11')).toBe('patch');
    expect(detectBumpKind('v3.0.10', '3.1.0')).toBe('minor');
    expect(detectBumpKind('v3.0.10', '4.0.0')).toBe('major');
    expect(detectBumpKind('v3.0.10', '4.0.0-beta.0')).toBe('prerelease');
    expect(detectBumpKind('v3.0.10', '3.0.10')).toBeNull();
    expect(detectBumpKind('not-a-tag', '3.0.11')).toBeNull();
  });
});

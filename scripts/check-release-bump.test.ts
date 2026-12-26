import { describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  checkReleaseBump,
  detectBumpKind,
  findBreakingCommits,
  parseGitLogRecords,
  selectLatestStableTag,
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

  test('selectLatestStableTag ignores beta prerelease tags', () => {
    expect(
      selectLatestStableTag(['v4.0.0-beta.1', 'v4.0.0-beta.0', 'v3.0.10']),
    ).toBe('v3.0.10');
    expect(selectLatestStableTag(['v4.0.0-beta.0'])).toBeNull();
    expect(selectLatestStableTag([])).toBeNull();
  });

  test('CLI scans past beta tags and restores package.json when --restore-version-files rejects a patch bump', () => {
    const repoDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'check-release-bump-test-'),
    );
    const scriptPath = path.resolve(import.meta.dir, 'check-release-bump.mjs');
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
      });
    try {
      git('init');
      fs.writeFileSync(
        path.join(repoDir, 'package.json'),
        '{\n  "version": "3.0.10"\n}\n',
      );
      git('add', 'package.json');
      git('commit', '-m', 'chore: initial 3.0.10');
      git('tag', 'v3.0.10');

      fs.writeFileSync(path.join(repoDir, 'change.txt'), 'breaking\n');
      git('add', 'change.txt');
      git('commit', '-m', 'refactor(agents)!: breaking change shipped in beta');
      git('tag', 'v3.1.0-beta.0');

      fs.writeFileSync(path.join(repoDir, 'followup.txt'), 'polish\n');
      git('add', 'followup.txt');
      git('commit', '-m', 'fix: follow-up after beta');

      // Simulate `npm version patch` editing package.json before running the version hook.
      fs.writeFileSync(
        path.join(repoDir, 'package.json'),
        '{\n  "version": "3.0.11"\n}\n',
      );

      const res = spawnSync(
        process.execPath,
        [scriptPath, '--bump=auto', '--restore-version-files'],
        { cwd: repoDir, encoding: 'utf8' },
      );
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('since v3.0.10');
      expect(res.stderr).toContain('breaking change shipped in beta');
      expect(res.stderr).toContain('Restored package.json');
      // Working tree is clean again so an immediate `npm version minor` succeeds.
      expect(git('status', '--porcelain').trim()).toBe('');
      expect(
        JSON.parse(fs.readFileSync(path.join(repoDir, 'package.json'), 'utf8'))
          .version,
      ).toBe('3.0.10');

      // Promoting past the beta to minor (3.1.0) succeeds with a reminder.
      fs.writeFileSync(
        path.join(repoDir, 'package.json'),
        '{\n  "version": "3.1.0"\n}\n',
      );
      const minorRes = spawnSync(
        process.execPath,
        [scriptPath, '--bump=auto', '--restore-version-files'],
        { cwd: repoDir, encoding: 'utf8' },
      );
      expect(minorRes.status).toBe(0);
      expect(minorRes.stderr).toContain(
        'Breaking commit(s) detected since v3.0.10',
      );
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });
});

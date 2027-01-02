import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  claimInterviewDocument,
  extractSpecOutline,
  InterviewPatchRequiredError,
  markInterviewDocumentComplete,
  markInterviewDocumentIncomplete,
  releaseInterviewDocument,
  rewriteInterviewDocument,
} from './document';
import firstTurn from './fixtures/first-applied-turn.json';
import { applyUnifiedDiff, InterviewPatchApplyError } from './patch';
import type { InterviewRecord } from './types';

const SOURCE = [
  '# Introduction',
  '',
  'alpha',
  '',
  '## 1. Purpose & Scope',
  '',
  'keep',
].join('\n');

describe('applyUnifiedDiff', () => {
  test('rejects a replacement without any old lines', () => {
    const patch = '@@ -1,2 +1,1 @@\n+A';
    expect(applyUnifiedDiff('a\nb', patch)).toMatchObject({
      ok: false,
      failedHunk: patch,
    });
  });

  test('applies an insertion at the hinted old zero-count position', () => {
    const applied = applyUnifiedDiff('a\nb', '@@ -1,0 +2,1 @@\n+x');
    expect(applied).toEqual({ ok: true, text: 'a\nx\nb' });
  });

  test('adjusts later hunk hints after an earlier line-count change', () => {
    const patch = [
      '@@ -1,1 +1,2 @@',
      '-a',
      '+a',
      '+inserted',
      '@@ -2,1 +3,1 @@',
      '-b',
      '+changed',
    ].join('\n');
    const applied = applyUnifiedDiff('a\nb\nc', patch);
    expect(applied).toEqual({ ok: true, text: 'a\ninserted\nchanged\nc' });
  });
  test('replaces a matching line and keeps the surrounding spec', () => {
    const patch = [
      '--- a/spec',
      '+++ b/spec',
      '@@ -1,7 +1,7 @@',
      ' # Introduction',
      ' ',
      '-alpha',
      '+beta',
      ' ',
      ' ## 1. Purpose & Scope',
      ' ',
      ' keep',
    ].join('\n');

    const applied = applyUnifiedDiff(SOURCE, patch);
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.text).toContain('beta');
      expect(applied.text).not.toContain('alpha');
      expect(applied.text).toContain('## 1. Purpose & Scope');
    }
  });

  test('returns the failed hunk when context is missing', () => {
    const patch = ['@@ -1,3 +1,3 @@', ' missing', '-nope', '+yep'].join('\n');
    const applied = applyUnifiedDiff(SOURCE, patch);
    expect(applied.ok).toBe(false);
    if (!applied.ok) {
      expect(applied.failedHunk).toContain('-nope');
    }
  });

  test('rejects a payload that is not a unified diff', () => {
    const applied = applyUnifiedDiff(SOURCE, 'just the whole spec again');
    expect(applied.ok).toBe(false);
  });

  test('treats an empty line as a blank context line', () => {
    const patch = [
      '@@ -1,4 +1,4 @@',
      ' # T',
      '',
      '-alpha',
      '+beta',
      ' keep',
    ].join('\n');
    expect(applyUnifiedDiff('# T\n\nalpha\nkeep', patch)).toEqual({
      ok: true,
      text: '# T\n\nbeta\nkeep',
    });
  });

  test('treats a trailing empty line as blank context when the header counts require it', () => {
    // The blank context line after `alpha` is emitted empty (not ' '),
    // followed by the patch's final newline. Header counts (-1,2 +1,2)
    // are short by one on both sides without it, so the excess empty
    // line is context: only the `alpha` that is actually followed by a
    // blank line may be rewritten.
    const patch = ['@@ -1,2 +1,2 @@', '-alpha', '+beta', '', ''].join('\n');
    expect(applyUnifiedDiff('alpha\nx\nalpha\n\nkeep', patch)).toEqual({
      ok: true,
      text: 'alpha\nx\nbeta\n\nkeep',
    });
    // And when no `alpha` is followed by a blank line, the stated context
    // does not match anywhere, so the patch must not apply at all.
    expect(applyUnifiedDiff('alpha\nx', patch).ok).toBe(false);
  });

  test('keeps a trailing empty line as a separator when the header counts are satisfied', () => {
    const patch = [
      '@@ -1,1 +1,1 @@',
      '-alpha',
      '+beta',
      '',
      '@@ -3,1 +3,1 @@',
      '-gamma',
      '+delta',
    ].join('\n');
    expect(applyUnifiedDiff('alpha\nx\ngamma', patch)).toEqual({
      ok: true,
      text: 'beta\nx\ndelta',
    });
  });

  test('applies an LF patch to a CRLF source', () => {
    const patch = [
      '@@ -1,4 +1,4 @@',
      ' # T',
      ' ',
      '-alpha',
      '+beta',
      ' keep',
    ].join('\n');
    expect(applyUnifiedDiff('# T\r\n\r\nalpha\r\nkeep\r\n', patch)).toEqual({
      ok: true,
      text: '# T\n\nbeta\nkeep\n',
    });
  });

  test('rejects a trailing header-only hunk without changing the source', () => {
    const patch = ['@@ -1,1 +1,1 @@', '-a', '+changed', '@@ -3,1 +3,1 @@'].join(
      '\n',
    );
    const applied = applyUnifiedDiff('a\nb\nc', patch);
    expect(applied.ok).toBe(false);
  });

  test('rejects a truncated final hunk followed only by empty lines', () => {
    // Regression: trailing blank context must not be inferred for a
    // header-only hunk, or the synthesized blank context line would let
    // a cut-off patch apply as a no-op instead of being rejected.
    const source = 'alpha\nx\n\nkeep';
    const patch = [
      '@@ -1,1 +1,1 @@',
      '-alpha',
      '+beta',
      '@@ -3,1 +3,1 @@',
      '',
      '',
    ].join('\n');
    expect(applyUnifiedDiff(source, patch).ok).toBe(false);
  });
});

describe('rewriteInterviewDocument', () => {
  test('applies an LF patch through a complete CRLF interview document', async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'interview-crlf-'),
    );
    const record: InterviewRecord = {
      id: 'crlf',
      sessionID: 'crlf-session',
      idea: 'Windows spec',
      markdownPath: path.join(directory, 'spec.md'),
      status: 'active',
      baseMessageCount: 0,
    };
    try {
      const original = await rewriteInterviewDocument(record, SOURCE);
      await fs.writeFile(record.markdownPath, original.replace(/\n/g, '\r\n'));
      const patched = await rewriteInterviewDocument(
        record,
        '',
        undefined,
        '@@ -3,1 +3,1 @@\n-alpha\n+beta',
      );
      expect(patched).toContain('# Introduction\n\nbeta');
      expect(patched).toContain('## Q&A history');
      expect(patched).toContain('No answers yet.');
      expect(patched).toContain('crlf-session');
      expect(await fs.readFile(record.markdownPath, 'utf8')).toBe(patched);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  test('uses the kickoff summary when the empty patch targets the placeholder', async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'interview-patch-empty-kickoff-'),
    );
    const record: InterviewRecord = {
      id: 'interview-empty-kickoff',
      sessionID: 'session-empty-kickoff',
      idea: 'Empty kickoff',
      markdownPath: path.join(directory, 'spec.md'),
      baseMessageCount: 0,
      status: 'active',
      completed: false,
    };

    await rewriteInterviewDocument(record, '', 'empty-kickoff');
    const next = await rewriteInterviewDocument(
      record,
      'Full kickoff specification',
      'empty-kickoff',
      '',
    );

    expect(next).toContain('Full kickoff specification');
    expect(next).not.toContain('Waiting for interview answers.');
    await fs.rm(directory, { recursive: true, force: true });
  });

  test('applies a patch onto the current spec and leaves Q&A history alone', async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'interview-patch-'),
    );
    const record: InterviewRecord = {
      id: 'interview-1',
      sessionID: 'session-1',
      idea: 'Patch idea',
      markdownPath: path.join(directory, 'spec.md'),
      createdAt: new Date().toISOString(),
      status: 'active',
      baseMessageCount: 0,
    };

    await rewriteInterviewDocument(record, SOURCE, 'patch-idea');
    const patched = await rewriteInterviewDocument(
      record,
      'Updated the introduction.',
      undefined,
      ['@@ -3,1 +3,1 @@', '-alpha', '+beta'].join('\n'),
    );

    expect(patched).toContain('beta');
    expect(patched).not.toContain('\nalpha\n');
    expect(patched).toContain('## Q&A history');
    expect(patched).not.toContain('Updated the introduction.');
    await fs.rm(directory, { recursive: true, force: true });
  });

  test('does not write a short status when the patch fails', async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'interview-patch-'),
    );
    const record: InterviewRecord = {
      id: 'interview-2',
      sessionID: 'session-2',
      idea: 'Patch idea',
      markdownPath: path.join(directory, 'spec.md'),
      createdAt: new Date().toISOString(),
      status: 'active',
      baseMessageCount: 0,
    };
    await rewriteInterviewDocument(record, SOURCE);

    await expect(
      rewriteInterviewDocument(
        record,
        'status only',
        undefined,
        '@@ -1,1 +1,1 @@\n-missing\n+nope',
      ),
    ).rejects.toBeInstanceOf(InterviewPatchApplyError);

    const saved = await fs.readFile(record.markdownPath, 'utf8');
    expect(saved).toContain('alpha');
    expect(saved).not.toContain('status only');
    await fs.rm(directory, { recursive: true, force: true });
  });

  test('requires a patch after the initial spec has been written', async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'interview-patch-'),
    );
    const record: InterviewRecord = {
      id: 'interview-required-patch',
      sessionID: 'session-required-patch',
      idea: 'Patch idea',
      markdownPath: path.join(directory, 'spec.md'),
      createdAt: new Date().toISOString(),
      status: 'active',
      baseMessageCount: 0,
    };
    await rewriteInterviewDocument(record, SOURCE);

    await expect(
      rewriteInterviewDocument(record, 'status only'),
    ).rejects.toBeInstanceOf(InterviewPatchRequiredError);
    await fs.rm(directory, { recursive: true, force: true });
  });

  test('keeps the current spec when patch is explicitly empty', async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'interview-patch-'),
    );
    const record: InterviewRecord = {
      id: 'interview-3',
      sessionID: 'session-3',
      idea: 'Patch idea',
      markdownPath: path.join(directory, 'spec.md'),
      createdAt: new Date().toISOString(),
      status: 'active',
      baseMessageCount: 0,
    };
    await rewriteInterviewDocument(record, SOURCE);
    const next = await rewriteInterviewDocument(
      record,
      'No spec change.',
      undefined,
      '',
    );
    expect(next).toContain('alpha');
    expect(next).not.toContain('No spec change.');
    expect(extractSpecOutline(SOURCE)).toContain('## 1. Purpose & Scope');
    await fs.rm(directory, { recursive: true, force: true });
  });

  test('leaves the body unchanged when a trailing hunk is cut off', async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'interview-patch-cutoff-'),
    );
    const record: InterviewRecord = {
      id: 'interview-cutoff',
      sessionID: 'session-cutoff',
      idea: 'Cutoff idea',
      markdownPath: path.join(directory, 'spec.md'),
      createdAt: new Date().toISOString(),
      status: 'active',
      baseMessageCount: 0,
    };
    await rewriteInterviewDocument(record, SOURCE);
    await expect(
      rewriteInterviewDocument(
        record,
        'ignored',
        undefined,
        '@@ -3,1 +3,1 @@\n-alpha\n+beta\n@@ -7,1 +7,1 @@',
      ),
    ).rejects.toBeInstanceOf(InterviewPatchApplyError);
    expect(await fs.readFile(record.markdownPath, 'utf8')).toContain('alpha');
    await fs.rm(directory, { recursive: true, force: true });
  });
});

describe('document status updates', () => {
  test('claims a document with a padded opening delimiter', async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'interview-padded-frontmatter-'),
    );
    const markdownPath = path.join(directory, 'spec.md');
    try {
      const body = '## Current spec\r\n\r\n## Q&A history\r\n';
      await fs.writeFile(
        markdownPath,
        `--- \t\r\ntitle: Spec\r\n---\r\n${body}`,
      );
      await claimInterviewDocument(markdownPath, 'owner', 3);
      expect(await fs.readFile(markdownPath, 'utf8')).toBe(
        `--- \t\r\nsessionID: owner\r\nbaseMessageCount: 3\r\ntitle: Spec\r\n---\r\n${body}`,
      );
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  test('reopens, completes, releases and reclaims a BOM-prefixed interview', async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'interview-bom-'),
    );
    const markdownPath = path.join(directory, 'spec.md');
    const record: InterviewRecord = {
      id: 'bom',
      sessionID: 'first',
      idea: 'BOM',
      markdownPath,
      createdAt: new Date().toISOString(),
      status: 'active',
      baseMessageCount: 2,
    };
    const opening = '\uFEFF---\r\n';
    const owner = 'sessionID: first\r\nbaseMessageCount: 2\r\n';
    const metadata = 'title: Interview\r\n';
    const status = 'status: complete\r\n';
    const body = '---\r\n\r\n## Current spec\r\n\r\n## Q&A history\r\n';
    const original = opening + owner + metadata + status + body;
    try {
      await fs.writeFile(markdownPath, original);
      await claimInterviewDocument(markdownPath, 'first', 2);
      await markInterviewDocumentIncomplete(record);
      expect(await fs.readFile(markdownPath, 'utf8')).toBe(
        opening + owner + metadata + body,
      );
      await markInterviewDocumentComplete(record);
      expect(await fs.readFile(markdownPath, 'utf8')).toBe(original);
      await releaseInterviewDocument(markdownPath, 'first');
      expect(await fs.readFile(markdownPath, 'utf8')).toBe(
        opening + metadata + status + body,
      );
      await claimInterviewDocument(markdownPath, 'second', 3);
      expect(await fs.readFile(markdownPath, 'utf8')).toBe(
        opening +
          'sessionID: second\r\nbaseMessageCount: 3\r\n' +
          metadata +
          status +
          body,
      );
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  test('preserves custom frontmatter and body when completing and reopening', async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'interview-document-status-'),
    );
    const record: InterviewRecord = {
      id: 'status-preservation',
      sessionID: 'owner-session',
      idea: 'Status idea',
      markdownPath: path.join(directory, 'spec.md'),
      createdAt: new Date().toISOString(),
      status: 'active',
      baseMessageCount: 0,
    };
    const frontmatter = [
      '---',
      'title: Custom title',
      'owner: custom-owner',
      'tags: [one, two]',
      'date_created: 2026-10-07',
      'status: active',
      'custom: preserved',
      '---',
    ].join('\n');
    const body = '\n# Custom body\n\nDo not rewrite this.\n';
    await fs.writeFile(record.markdownPath, frontmatter + body, 'utf8');

    const expectedComplete =
      [
        '---',
        'title: Custom title',
        'owner: custom-owner',
        'tags: [one, two]',
        'date_created: 2026-10-07',
        'status: complete',
        'custom: preserved',
        '---',
      ].join('\n') + body;

    const complete = await markInterviewDocumentComplete(record);
    expect(complete).toBe(expectedComplete);

    const expectedIncomplete =
      [
        '---',
        'title: Custom title',
        'owner: custom-owner',
        'tags: [one, two]',
        'date_created: 2026-10-07',
        'custom: preserved',
        '---',
      ].join('\n') + body;

    const incomplete = await markInterviewDocumentIncomplete(record);
    expect(incomplete).toBe(expectedIncomplete);
    expect(incomplete).not.toContain('status:');

    await fs.writeFile(record.markdownPath, expectedIncomplete, 'utf8');

    const expectedAdded =
      [
        '---',
        'title: Custom title',
        'owner: custom-owner',
        'tags: [one, two]',
        'date_created: 2026-10-07',
        'custom: preserved',
        'status: complete',
        '---',
      ].join('\n') + body;

    const added = await markInterviewDocumentComplete(record);
    expect(added).toBe(expectedAdded);
    await fs.rm(directory, { recursive: true, force: true });
  });
});

describe('already applied hunks', () => {
  test('does not let a later hunk apply above an earlier hunk', () => {
    const patch = [
      '@@ -3,1 +3,1 @@',
      '-a',
      '+x',
      '@@ -1,1 +1,1 @@',
      '-a',
      '+y',
    ].join('\n');
    const applied = applyUnifiedDiff('a\nb\na', patch);
    expect(applied.ok).toBe(false);
  });

  test('does not treat a blank-only addition as an already-applied mismatch', () => {
    const applied = applyUnifiedDiff('other\n\n', '@@ -1,1 +1,1 @@\n-old\n+');
    expect(applied.ok).toBe(false);
  });

  test('retains an inserted blank line', () => {
    const applied = applyUnifiedDiff('a\nb', '@@ -1,0 +2,1 @@\n+');
    expect(applied).toEqual({ ok: true, text: 'a\n\nb' });
  });

  test('a miss stays a miss when the added lines are absent', () => {
    const applied = applyUnifiedDiff(
      'other\n',
      '@@ -1,1 +1,1 @@\n-missing\n+added-run',
    );
    expect(applied.ok).toBe(false);
    if (!applied.ok) {
      expect(applied.contextWindow.split('\n').length).toBeLessThanOrEqual(20);
    }
  });

  test('a miss fails when deletions are gone and additions are contiguous', () => {
    const patch = [
      '@@ -1,3 +1,3 @@',
      ' # Introduction',
      ' ',
      '-alpha',
      '+beta',
    ].join('\n');
    const once = applyUnifiedDiff(SOURCE, patch);
    expect(once.ok).toBe(true);
    if (!once.ok) {
      return;
    }
    expect(applyUnifiedDiff(once.text, patch).ok).toBe(false);
  });

  test('does not skip an addition when the resulting lines already match', () => {
    const applied = applyUnifiedDiff('a\nb\nc', '@@ -1,1 +1,2 @@\n a\n+b');
    expect(applied).toEqual({ ok: true, text: 'a\nb\nb\nc' });
  });

  test('reports about 20 lines around the mismatch', () => {
    const lines = Array.from({ length: 80 }, (_, index) => `line-${index}`);
    const applied = applyUnifiedDiff(
      lines.join('\n'),
      '@@ -1,1 +1,1 @@\n-missing\n+nope',
    );
    expect(applied.ok).toBe(false);
    if (!applied.ok) {
      const windowLines = applied.contextWindow.split('\n');
      expect(windowLines.length).toBeLessThanOrEqual(20);
      expect(applied.contextWindow).toContain('line-0');
      expect(applied.contextWindow).not.toContain('line-40');
    }
  });

  test('the session first multi-hunk patch rejects a repeated submission', () => {
    const once = applyUnifiedDiff(firstTurn.summary, firstTurn.patch);
    expect(once.ok).toBe(true);
    if (!once.ok) {
      return;
    }
    expect(once.text).toContain('remove command MUST report');
    expect(once.text).not.toContain(
      'Should the list command support filtering in a later iteration?\n',
    );
    const removeExamples = once.text
      .split('\n')
      .filter((line) =>
        line.includes('complete create, list, and remove examples'),
      );
    expect(removeExamples).toHaveLength(1);
    expect(applyUnifiedDiff(once.text, firstTurn.patch).ok).toBe(false);
  });
});

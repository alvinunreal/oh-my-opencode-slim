import { describe, expect, test } from 'bun:test';
import {
  createCouncilAgent,
  ensureCouncilCompactionException,
} from './council';

const COMPACTION_EXCEPTION =
  'Exception: if the host asks you to produce a session checkpoint or compaction summary in a specific template, follow that template exactly and do not use the council report format.';

const base = createCouncilAgent('test/model').config.prompt ?? '';
const headings = [
  '## Council Response',
  '## Per-Councillor Details',
  '## Council Summary',
];

describe('council synthesis', () => {
  test('the agent allows inspection and denies mutation, delegation, and unknown tools', () => {
    const permission = createCouncilAgent('test/model').config
      .permission as Record<string, string>;
    for (const tool of [
      'read',
      'glob',
      'grep',
      'lsp',
      'list',
      'codesearch',
      'ast_grep_search',
    ]) {
      expect(permission[tool]).toBe('allow');
    }
    expect(permission['*']).toBe('deny');
    expect(permission.execute).toBe('deny');
    for (const tool of [
      'bash',
      'shell',
      'edit',
      'write',
      'apply_patch',
      'ast_grep_replace',
      'task',
      'subagent',
      'question',
      'execute',
      'unlisted_tool',
    ]) {
      expect(permission[tool] ?? permission['*']).toBe('deny');
    }
  });

  test('the default report and compaction exception appear once', () => {
    expect(ensureCouncilCompactionException(base)).toBe(base);
    for (const section of [...headings, COMPACTION_EXCEPTION]) {
      expect(base.split(section)).toHaveLength(2);
    }
    expect(base).toStartWith('Report:');
    expect(base).toContain('By exact seat name');
    expect(base).toContain('failure status');
    expect(base).toContain(
      'If no seat answered, report synthesis unavailable.',
    );
    expect(base).toContain('Consensus Level (unanimous | majority | split)');
    expect(base).toEndWith(COMPACTION_EXCEPTION);
  });

  test('a formatless override gains only the checkpoint exception', () => {
    const custom = 'Custom council prompt without format rules.';
    const finalized = ensureCouncilCompactionException(custom);
    expect(finalized).toBe(`${custom}\n\n${COMPACTION_EXCEPTION}`);
    expect(finalized).not.toContain('Report:');
    for (const heading of headings) expect(finalized).not.toContain(heading);
  });

  test('custom report headings are preserved, never replaced', () => {
    const custom =
      '## Verdict\nState the decision.\n\n## Dissent\nList disagreements.';
    const finalized = ensureCouncilCompactionException(custom);
    expect(finalized).toBe(`${custom}\n\n${COMPACTION_EXCEPTION}`);
    expect(finalized.split('## Verdict')).toHaveLength(2);
    expect(finalized.split('## Dissent')).toHaveLength(2);
    for (const heading of headings) expect(finalized).not.toContain(heading);
  });

  test('the exception is idempotent and never duplicated', () => {
    const finalized = ensureCouncilCompactionException('Custom format.');
    expect(ensureCouncilCompactionException(finalized)).toBe(finalized);
    expect(finalized.split(COMPACTION_EXCEPTION)).toHaveLength(2);

    const withException = `Custom headings.\n\n${COMPACTION_EXCEPTION}`;
    expect(ensureCouncilCompactionException(withException)).toBe(withException);
  });
});

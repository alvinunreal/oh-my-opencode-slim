import { expect, test } from 'bun:test';
import type { SgResult } from './types';
import { formatReplaceResult, formatSearchResult } from './utils';

test('byte-truncated searches count only the displayed matches and files', () => {
  const match = {
    file: 'a.js',
    range: {
      byteOffset: { start: 0, end: 5 },
      start: { line: 0, column: 0 },
      end: { line: 0, column: 5 },
    },
    lines: 'foo()',
    text: 'foo()',
    language: 'javascript',
  };
  const output = formatSearchResult({
    matches: Array(500).fill(match),
    totalMatches: 501,
    truncated: true,
    truncatedReason: 'max_output_bytes',
  });

  expect(output.split('\n').at(-1)).toContain(
    'Showing 500 matches in 1 file. Totals unavailable.',
  );
});

test('a truncated parse error does not erase successful writes', () => {
  const result: SgResult = {
    matches: [],
    totalMatches: 0,
    truncated: true,
    truncatedReason: 'max_output_bytes',
    rewritesApplied: true,
    error: 'Output too large and could not be parsed',
  };

  expect(formatReplaceResult(result, false)).toBe(
    '\n[APPLIED] Replacements written. Report truncated (max_output_bytes); replacement and file totals unavailable.',
  );
});

test('truncated previews keep available snippets without claiming full totals', () => {
  const result: SgResult = {
    matches: [
      {
        file: 'repro.js',
        range: {
          byteOffset: { start: 0, end: 12 },
          start: { line: 0, column: 0 },
          end: { line: 0, column: 12 },
        },
        lines: 'console.log()',
        text: 'console.log()',
        replacement: 'console.error()',
        language: 'javascript',
      },
    ],
    totalMatches: 1,
    truncated: true,
    truncatedReason: 'max_output_bytes',
  };

  const output = formatReplaceResult(result, true);
  expect(output).toContain('"console.log()" → "console.error()"');
  expect(output).toContain('[DRY RUN] No files changed.');
  expect(output).toContain('replacement and file totals unavailable');
  expect(output).not.toContain('1 replacements in 1 files');
});

test('renders empty replacement strings distinctly from missing replacements', () => {
  const baseMatch = {
    file: 'repro.js',
    range: {
      byteOffset: { start: 0, end: 13 },
      start: { line: 0, column: 0 },
      end: { line: 0, column: 13 },
    },
    lines: 'console.log();',
    text: 'console.log();',
    language: 'javascript',
  };

  const emptyOutput = formatReplaceResult(
    {
      matches: [{ ...baseMatch, replacement: '' }],
      totalMatches: 1,
      truncated: false,
    },
    true,
  );
  expect(emptyOutput).toContain('"console.log();" → ""');
  expect(emptyOutput).not.toContain('[no replacement]');

  const missingOutput = formatReplaceResult(
    {
      matches: [baseMatch],
      totalMatches: 1,
      truncated: false,
    },
    true,
  );
  expect(missingOutput).toContain('"console.log();" → "[no replacement]"');
});

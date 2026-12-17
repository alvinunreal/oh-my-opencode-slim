import { describe, expect, test } from 'bun:test';

import {
  commonEdges,
  rescueByLcs,
  rescueByPrefixSuffix,
  seek,
  seekMatch,
} from './matching';

describe('apply-patch/matching', () => {
  test.each([
    ['unicode + trim-end', 'console.log(“hola”);  ', 'console.log("hola");'],
    ['indentation', '  console.log("hola");', 'console.log("hola");'],
    [
      'curly + straight quotes',
      'const title = "it\'s ready";',
      'const title = “it’s ready”;',
    ],
  ])('seek matches %s', (_, fileLine, patchLine) => {
    expect(seek([fileLine], [patchLine], 0)).toBe(0);
  });

  test('common edges do not absorb explicit typographic substitutions', () => {
    expect(
      commonEdges(['Wait...', 'old', 'end'], ['Wait…', 'new', 'end']),
    ).toEqual({
      prefixLength: 0,
      suffixLength: 1,
    });
  });

  test('rescueByPrefixSuffix rescues a stale block with multiline edges', () => {
    const result = rescueByPrefixSuffix(
      ['L1', 'x', 'L1', 'L2 “q”', 'stale', 'R1', 'R2', 'R1', 'y'],
      {
        old_lines: ['L1', 'L2 "q"', 'old', 'R1', 'R2'],
        new_lines: ['L1', 'L2 "q"', 'new-value', 'R1', 'R2'],
        context: [
          [0, 0],
          [1, 1],
          [3, 3],
          [4, 4],
        ],
      },
      0,
    );

    expect(result).toEqual({
      kind: 'match',
      edges: [2, 2],
      hit: {
        start: 4,
        del: 1,
        add: ['new-value'],
      },
    });
  });

  test('rescueByPrefixSuffix does not anchor on indentation-only edges', () => {
    const result = rescueByPrefixSuffix(
      ['  left', 'stale-value', 'right'],
      {
        old_lines: ['left', 'old-value', 'right'],
        new_lines: ['left', 'new-value', 'right'],
        context: [
          [0, 0],
          [2, 2],
        ],
      },
      0,
    );

    expect(result).toEqual({ kind: 'miss' });
  });

  test('rescueByPrefixSuffix marks ambiguity when multiple locations exist', () => {
    expect(
      rescueByPrefixSuffix(
        ['left', 'stale-one', 'right', 'gap', 'left', 'stale-two', 'right'],
        {
          old_lines: ['left', 'old', 'right'],
          new_lines: ['left', 'new', 'right'],
          context: [
            [0, 0],
            [2, 2],
          ],
        },
        0,
      ),
    ).toEqual({ kind: 'ambiguous', phase: 'prefix_suffix' });
  });

  test('rescueByPrefixSuffix preserves one-line unicode plus trim-end pairing', () => {
    expect(
      rescueByPrefixSuffix(
        ['left “x”', 'stale', 'right  '],
        {
          old_lines: ['left "x"', 'old', 'right'],
          new_lines: ['left "x"', 'new', 'right'],
          context: [
            [0, 0],
            [2, 2],
          ],
        },
        0,
      ),
    ).toEqual({
      kind: 'match',
      edges: [1, 1],
      hit: {
        start: 1,
        del: 1,
        add: ['new'],
      },
    });
  });

  test('rescueByPrefixSuffix keeps tolerant one-line ambiguity detection', () => {
    expect(
      rescueByPrefixSuffix(
        ['left', 'stale-one', 'right', 'left  ', 'stale-two', 'right'],
        {
          old_lines: ['left', 'old', 'right'],
          new_lines: ['left', 'new', 'right'],
          context: [
            [0, 0],
            [2, 2],
          ],
        },
        0,
      ),
    ).toEqual({ kind: 'ambiguous', phase: 'prefix_suffix' });
  });

  test('rescueByPrefixSuffix ignores one-line right hits before the left edge', () => {
    expect(
      rescueByPrefixSuffix(
        ['right', 'left', 'stale'],
        {
          old_lines: ['left', 'old', 'right'],
          new_lines: ['left', 'new', 'right'],
          context: [
            [0, 0],
            [2, 2],
          ],
        },
        0,
      ),
    ).toEqual({ kind: 'miss' });
  });

  test('rescueByLcs respects the start and finds a single candidate', () => {
    const result = rescueByLcs(
      [
        'head',
        'left',
        'stable-old',
        'keep',
        'right',
        'gap',
        'anchor',
        'left',
        'stale-old',
        'keep',
        'right',
        'tail',
      ],
      {
        old_lines: ['left', 'old', 'keep', 'right'],
        new_lines: ['left', 'new', 'keep', 'right'],
        context: [
          [0, 0],
          [2, 2],
          [3, 3],
        ],
      },
      5,
    );

    expect(result).toEqual({
      kind: 'match',
      hit: {
        start: 7,
        del: 4,
        add: ['left', 'new', 'keep', 'right'],
      },
    });
  });

  test('rescueByLcs marks ambiguity when two windows tie without common edges', () => {
    expect(
      rescueByLcs(
        ['head', 'alpha', 'beta', 'mid', 'alpha', 'beta', 'tail'],
        { old_lines: ['alpha', 'beta'], new_lines: ['ALPHA', 'BETA'] },
        0,
      ),
    ).toEqual({ kind: 'ambiguous', phase: 'lcs' });
  });

  test('rescueByLcs rejects windows with only one matching edge even when the score is high', () => {
    expect(
      rescueByLcs(
        ['a', 'a', 'a', 'a', 'b', 'c'],
        { old_lines: ['a', 'b', 'c', 'd'], new_lines: ['A', 'B', 'C', 'D'] },
        0,
      ),
    ).toEqual({ kind: 'miss' });
  });

  test('rescueByLcs prunes a disproportionate chunk even when it has compatible edges', () => {
    const oldLines = Array.from({ length: 49 }, (_, index) => `line-${index}`);
    const lines = [...oldLines];
    lines[24] = 'line-24-stale';

    expect(
      rescueByLcs(
        lines,
        {
          old_lines: oldLines,
          new_lines: oldLines.map((line, index) =>
            index === 24 ? 'line-24-new' : line,
          ),
        },
        0,
      ),
    ).toEqual({ kind: 'miss' });
  });

  test('rescueByLcs discards an implausible window before expensive scoring', () => {
    expect(
      rescueByLcs(
        ['left', 'noise-a', 'keep', 'noise-b', 'right'],
        {
          old_lines: ['left', 'old-a', 'old-b', 'old-c', 'right'],
          new_lines: ['left', 'new-a', 'new-b', 'new-c', 'right'],
        },
        0,
      ),
    ).toEqual({ kind: 'miss' });
  });

  test('seekMatch reports when the match was only tolerant and safe', () => {
    expect(
      seekMatch(['console.log(“hola”);  '], ['console.log("hola");'], 0),
    ).toEqual({
      index: 0,
      exact: false,
    });
  });
});

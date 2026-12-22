import { describe, expect, test } from 'bun:test';
import { locateChunk, resolveUpdate } from './resolution';
import type { PatchChunk } from './types';

describe('apply-patch/resolution', () => {
  test('locateChunk rescues prefix/suffix and preserves file context', () => {
    const chunk: PatchChunk = {
      old_lines: [
        'const title = "Hola";',
        'old-value',
        'const footer = "Fin";',
      ],
      new_lines: [
        'const title = "Hola";',
        'new-value',
        'const footer = "Fin";',
      ],
      context: [
        [0, 0],
        [2, 2],
      ],
    };

    const resolved = locateChunk(
      ['top', 'const title = “Hola”;', 'stale-value', 'const footer = “Fin”;'],
      'sample.txt',
      chunk,
      0,
    );

    expect(resolved.rewritten).toBe(true);
    expect(resolved.canonical.old_lines).toEqual([
      'const title = “Hola”;',
      'stale-value',
      'const footer = “Fin”;',
    ]);
    expect(resolved.canonical.new_lines).toEqual([
      'const title = “Hola”;',
      'new-value',
      'const footer = “Fin”;',
    ]);
  });

  test('locateChunk preserves a real final blank line when it exists in the file', () => {
    const chunk: PatchChunk = {
      old_lines: ['alpha', ''],
      new_lines: ['omega', ''],
    };

    const resolved = locateChunk(['alpha', ''], 'sample.txt', chunk, 0);

    expect(resolved.canonical.old_lines).toEqual(['alpha', '']);
    expect(resolved.canonical.new_lines).toEqual(['omega', '']);
  });

  test('T12 retries without the non-existent final blank context line', () => {
    const chunk: PatchChunk = {
      old_lines: ['alpha', ''],
      new_lines: ['omega', ''],
      context: [[1, 1]],
    };

    expect(locateChunk(['alpha'], 'sample.txt', chunk, 0)).toMatchObject({
      rewritten: true,
      canonical: { old_lines: ['alpha'], new_lines: ['omega'] },
    });
  });

  test('T1 resolves EOF at the tail and adds the native terminator', () => {
    expect(
      resolveUpdate('sample.txt', 'beta\nalpha\nbeta', [
        { old_lines: ['beta'], new_lines: ['omega'], is_end_of_file: true },
      ]).nextText,
    ).toBe('beta\nalpha\nomega\n');
  });

  test('resolveUpdate preserves CR on actual context but new lines use LF', () => {
    expect(
      resolveUpdate('sample.txt', 'alpha\r\nbeta\r\ngamma\r\n', [
        {
          old_lines: ['alpha', 'beta', 'gamma'],
          new_lines: ['alpha', 'BETA', 'gamma'],
          context: [
            [0, 0],
            [2, 2],
          ],
        },
      ]).nextText,
    ).toBe('alpha\r\nBETA\ngamma\r\n');
  });

  test.each([
    ['interior', 'anchor', 'anchor', ['bottom']],
    ['EOF', 'anchor', 'anchor', []],
    ['tolerant EOF', '"anchor"', '“anchor”', []],
    ['trim-end interior', 'anchor', 'anchor  ', ['bottom']],
  ])('resolves an anchored insertion at %s', (_, anchor, actual, tail) => {
    const source = ['top', actual, ...tail];
    const { resolved, nextText } = resolveUpdate(
      'sample.txt',
      `${source.join('\n')}\n`,
      [{ old_lines: [], new_lines: ['middle'], change_context: anchor }],
    );
    expect(nextText).toBe(`${['top', actual, 'middle', ...tail].join('\n')}\n`);
    expect(resolved[0]).toMatchObject({
      start: 2,
      end: source.length,
      rewritten: tail.length > 0 || anchor !== actual,
      canonical: {
        change_context: actual,
        old_lines: tail,
        new_lines: ['middle', ...tail],
      },
    });
  });

  test.each([
    {
      name: 'ambiguous anchor',
      text: 'top\nanchor\none\nsplit\nanchor\ntwo\n',
      chunks: [
        { old_lines: [], new_lines: ['middle'], change_context: 'anchor' },
      ],
      message: 'Insertion anchor was ambiguous',
    },
    {
      name: 'ambiguous tolerant anchor',
      text: 'top\n“anchor”\n"anchor"\n',
      chunks: [
        { old_lines: [], new_lines: ['middle'], change_context: '"anchor"' },
      ],
      message: 'Insertion anchor was ambiguous',
    },
    {
      name: 'missing insertion anchor',
      text: 'alpha\n',
      chunks: [
        { old_lines: [], new_lines: ['middle'], change_context: 'nope' },
      ],
      message: 'Failed to find insertion anchor',
    },
    {
      name: 'ambiguous later chunk',
      text: 'alpha\none\nomega\nsplit\nleft\nstale-one\nright\ngap\nleft\nstale-two\nright\n',
      chunks: [
        { old_lines: ['one'], new_lines: ['ONE'] },
        {
          old_lines: ['left', 'old', 'right'],
          new_lines: ['left', 'new', 'right'],
          context: [
            [0, 0],
            [2, 2],
          ],
        },
      ],
      message: 'ambiguous',
    },
  ])('resolveUpdate rejects $name', ({ text, chunks, message }) => {
    expect(() => resolveUpdate('sample.txt', text, chunks)).toThrow(message);
  });

  test('resolveUpdate rescues a stale EOF and preserves the final update', () => {
    expect(
      resolveUpdate('sample.txt', 'alpha\nstale\nomega', [
        {
          old_lines: ['alpha', 'old', 'omega'],
          new_lines: ['alpha', 'new', 'omega'],
          context: [
            [0, 0],
            [2, 2],
          ],
          is_end_of_file: true,
        },
      ]).nextText,
    ).toBe('alpha\nnew\nomega\n');
  });
});

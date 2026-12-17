import { describe, expect, test } from 'bun:test';
import {
  applyPatch,
  createTempDir,
  readText,
  rewritePatchText,
  writeFixture,
} from './test-helpers';

const patch = (...body: string[]) =>
  ['*** Begin Patch', ...body, '*** End Patch'].join('\n');

type Files = Record<string, string>;
type Expected = Record<string, string | null>;
type Accepted = [string, Files, string, Expected, (true | Expected)?];
type Blocked = [string, Files, string, string];

const accepted: Accepted[] = [
  [
    'T4 unanchored append leaves the native cursor available to later chunks',
    { 'a.txt': 'first\nnext\n' },
    patch(
      '*** Update File: a.txt',
      '@@',
      '+footer',
      '@@',
      '-first',
      '+new first',
    ),
    { 'a.txt': 'new first\nnext\nfooter\n' },
    true,
  ],
  [
    'T5 blank lines between hunks',
    { 'a.txt': 'a\n', 'b.txt': 'b\n', 'd.txt': 'd\n' },
    patch(
      '*** Add File: n.txt',
      '+n',
      '',
      '*** Delete File: d.txt',
      '',
      '*** Update File: a.txt',
      '@@',
      '-a',
      '+A',
      '',
      '*** Update File: b.txt',
      '@@',
      '-b',
      '+B',
    ),
    { 'a.txt': 'A\n', 'b.txt': 'B\n', 'd.txt': null, 'n.txt': 'n\n' },
  ],
  [
    'T5b blank line before End Patch',
    { 'a.txt': 'a\n' },
    patch('*** Update File: a.txt', '@@', '-a', '+A', ''),
    { 'a.txt': 'A\n' },
  ],
  [
    'T6b fence around markers',
    { 'a.txt': 'a\n' },
    `\`\`\`patch\n${patch('*** Update File: a.txt', '@@', '-a', '+A')}\n\`\`\``,
    { 'a.txt': 'A\n' },
  ],
  [
    'T7 context-only rename',
    { 'a.txt': 'a\n' },
    patch('*** Update File: a.txt', '*** Move to: b.txt', '@@', ' a'),
    { 'a.txt': null, 'b.txt': 'a\n' },
  ],
  [
    'T8 unified-diff header as absent context',
    { 'a.txt': 'a\nb\nc\n' },
    patch('*** Update File: a.txt', '@@ -1,3 +1,3 @@', ' a', '-b', '+B', ' c'),
    { 'a.txt': 'a\nB\nc\n' },
  ],
  [
    'T8b stale @@ context',
    { 'a.txt': 'def f(x):\n    return x\n' },
    patch(
      '*** Update File: a.txt',
      '@@ def f(x, y):',
      '-    return x',
      '+    return x + 1',
    ),
    { 'a.txt': 'def f(x):\n    return x + 1\n' },
  ],
  [
    'T9 @@ context consumed by prior chunk',
    { 'a.txt': 'L0\nL1\nL2\nL3\nL4\nL5\n' },
    patch(
      '*** Update File: a.txt',
      '@@',
      ' L1',
      '-L2',
      '+X',
      ' L3',
      '@@ L3',
      '-L4',
      '+Y',
    ),
    { 'a.txt': 'L0\nL1\nX\nL3\nY\nL5\n' },
  ],
  [
    'T11 separate EOF hunks preserve the later occurrence',
    { 'a.txt': 'c\na\nb\nc\n' },
    patch(
      '*** Update File: a.txt',
      '@@',
      '-c',
      '+C',
      '*** End of File',
      '*** Update File: a.txt',
      '@@',
      '+Z',
      '*** End of File',
    ),
    { 'a.txt': 'c\na\nb\nC\nZ\n' },
  ],
  [
    'P0-4 folded middle insertion retains native old lines',
    { 'a.txt': 'a\nc\n' },
    patch(
      '*** Update File: a.txt',
      '@@ a',
      '+X',
      '*** Update File: a.txt',
      '*** Move to: b.txt',
      '@@',
      ' a',
    ),
    { 'a.txt': null, 'b.txt': 'a\nX\nc\n' },
  ],
  [
    'T12 retry without final empty context',
    { 'a.txt': 'a\nb\n' },
    patch('*** Update File: a.txt', '@@', ' a', '-b', '+B', ' '),
    { 'a.txt': 'a\nB\n' },
  ],
  [
    'T13 trim precedes unicode',
    { 'a.txt': 'x\n“k”\ny\n  "k"\ny\n' },
    patch('*** Update File: a.txt', '@@ "k"', '-y', '+Y'),
    { 'a.txt': 'x\n“k”\ny\n  "k"\nY\n' },
  ],
  [
    'T14 Add with final empty line',
    {},
    patch('*** Add File: n.txt', '+a', '+'),
    { 'n.txt': 'a\n\n' },
  ],
  [
    'T14b Add with only empty line',
    {},
    patch('*** Add File: n.txt', '+'),
    { 'n.txt': '\n' },
  ],
  [
    'T15 missing @@ on EOF insertion removed',
    { 'a.txt': 'a\n' },
    patch('*** Update File: a.txt', '@@ nope', '+Z', '*** End of File'),
    { 'a.txt': 'a\nZ\n' },
  ],
  [
    'T17 second update uses new @@ anchor',
    { 'a.txt': 'L0\nL1\nL2\n' },
    patch(
      '*** Update File: a.txt',
      '@@ L1',
      '+N',
      '*** Update File: a.txt',
      '@@ N',
      '-L2',
      '+M',
    ),
    { 'a.txt': 'L0\nL1\nN\nM\n' },
  ],
  [
    'U1 fuzzy whitespace edge preserves bytes',
    { 'a.txt': 'foo  \nold\nbar\n' },
    patch('*** Update File: a.txt', '@@', ' foo', '-stale', '+new', ' bar'),
    { 'a.txt': 'foo  \nnew\nbar\n' },
  ],
  [
    'U2 fuzzy unicode edge preserves bytes',
    { 'a.py': 'msg = “hi”\nold()\nend()\n' },
    patch(
      '*** Update File: a.py',
      '@@',
      ' msg = "hi"',
      '-stale()',
      '+new()',
      ' end()',
    ),
    { 'a.py': 'msg = “hi”\nnew()\nend()\n' },
  ],
  [
    'N4 EOF insertion preserves interior and final blanks',
    { 'a.txt': 'a\n\nb\n\n' },
    patch('*** Update File: a.txt', '@@', '+X', '*** End of File'),
    { 'a.txt': 'a\n\nb\n\nX\n' },
  ],
  [
    'N8 indented @@ matches the correct function',
    {
      'a.py':
        'class A:\n    def run(self):\n        return 1\ndef run(self):\n    return 1\n',
    },
    patch(
      '*** Update File: a.py',
      '@@     def run(self):',
      '-        return 1',
      '+        return 2',
    ),
    {
      'a.py':
        'class A:\n    def run(self):\n        return 2\ndef run(self):\n    return 1\n',
    },
    true,
  ],
  [
    'F1 EOF append keeps a blank-ended file native-exact',
    { 'a.txt': 'a\n\n' },
    patch('*** Update File: a.txt', '@@', '+b', '+', '*** End of File'),
    { 'a.txt': 'a\n\nb\n\n' },
  ],
  [
    'F1b native writer preserves the final blank line',
    { 'a.txt': 'x\n\n' },
    patch('*** Update File: a.txt', '@@', '-x', '+X'),
    { 'a.txt': 'X\n\n' },
  ],
  [
    'F1c two sequential updates see the same final blank',
    { 'a.txt': 'a\n\n' },
    patch(
      '*** Update File: a.txt',
      '@@',
      ' a',
      '-',
      '*** Update File: a.txt',
      '@@',
      '+b',
    ),
    { 'a.txt': 'a\nb\n' },
  ],
  [
    'F2 native cursor advances past context and hits',
    { 'a.txt': 'x\nx\nx\n' },
    patch('*** Update File: a.txt', '@@ x', '-x', '+X', '@@', '-x', '+Y'),
    { 'a.txt': 'x\nX\nY\n' },
  ],
  [
    'N1 CRLF two updates keep untouched CR bytes',
    { 'a.txt': 'a\r\nb\r\nc\r\nd\r\n' },
    patch(
      '*** Update File: a.txt',
      '@@',
      '-a',
      '+A',
      '*** Update File: a.txt',
      '@@',
      '-d',
      '+D',
    ),
    { 'a.txt': 'A\nb\r\nc\r\nD\n' },
  ],
  [
    'T1 repeated closing brace EOF',
    {
      'a.ts':
        'function a() {\n  return 1;\n}\n\nfunction b() {\n  return 2;\n}\n',
    },
    patch(
      '*** Update File: a.ts',
      '@@',
      ' }',
      '+',
      '+export { a, b };',
      '*** End of File',
    ),
    {
      'a.ts':
        'function a() {\n  return 1;\n}\n\nfunction b() {\n  return 2;\n}\n\nexport { a, b };\n',
    },
  ],
  [
    'N6 mid-chunk empty line is canonicalized',
    { 'a.py': 'def foo():\n    x = 1\n    y = 2\n\n    return x\n' },
    patch(
      '*** Update File: a.py',
      '@@ def foo():',
      '     x = 1',
      '-    y = 2',
      '+    y = 3',
      '',
      '     return x',
    ),
    { 'a.py': 'def foo():\n    x = 1\n    y = 3\n\n    return x\n' },
  ],
  [
    'An explicit typographic replacement survives stale edges',
    { 'a.txt': 'start\nWait...\nold value\nend\n' },
    patch(
      '*** Update File: a.txt',
      '@@',
      ' start',
      '-Wait...',
      '+Wait…',
      '-stale',
      '+new',
      ' end',
    ),
    { 'a.txt': 'start\nWait…\nnew\nend\n' },
  ],
  [
    'Minimized fold keeps the indented anchor in the later function',
    {
      'a.js':
        'function old() {\n  setup();\n  return 0;\n}\nsetup();\nfunction recent() {\n  setup();\n  return 0;\n}\n',
    },
    patch(
      '*** Update File: a.js',
      '@@ function recent() {',
      '   setup();',
      '-  return 0;',
      '+  return 1;',
      '*** Update File: a.js',
      '@@ function recent() {',
      '-  return 1;',
      '+  return 2;',
    ),
    {
      'a.js':
        'function old() {\n  setup();\n  return 0;\n}\nsetup();\nfunction recent() {\n  setup();\n  return 2;\n}\n',
    },
    true,
  ],
  [
    'Native retry without an explicit deleted blank beats LCS',
    {
      'a.txt':
        '[feature]\nenabled=true\nlabel=old\nother=true\n[feature]\nenabled=true\nlabel=keep\n\n',
    },
    patch(
      '*** Update File: a.txt',
      '@@',
      ' [feature]',
      ' enabled=true',
      '-label=old',
      '-',
      '+label=new',
    ),
    {
      'a.txt':
        '[feature]\nenabled=true\nlabel=new\nother=true\n[feature]\nenabled=true\nlabel=keep\n\n',
    },
    true,
  ],
  [
    'Native retry without a context blank beats the hook-only ellipsis match',
    { 'a.txt': 'Wait...\nnext\nWait…\n\n' },
    patch('*** Update File: a.txt', '@@', '-Wait...', '+Done', ' '),
    { 'a.txt': 'Done\nnext\nWait…\n\n' },
    true,
  ],
  [
    'Retry discards the absent context blank but keeps an explicit new blank',
    { 'a.txt': 'old\n' },
    patch('*** Update File: a.txt', '@@', '-old', '+new', ' ', '+tail', '+'),
    { 'a.txt': 'new\ntail\n\n' },
    { 'a.txt': 'new\n\ntail\n' },
  ],
  [
    'Retry without an explicit deleted blank keeps the explicit insertion',
    { 'a.txt': 'old\n' },
    patch('*** Update File: a.txt', '@@', '-old', '-', '+new', '+'),
    { 'a.txt': 'new\n\n' },
    { 'a.txt': 'new\n' },
  ],
  [
    'EOF limits hook-only equivalence to the final occurrence',
    { 'a.txt': '# Trial\nWait…\n# Premium\nWait…\n' },
    patch(
      '*** Update File: a.txt',
      '@@',
      '-Wait...',
      '+Done',
      '*** End of File',
    ),
    { 'a.txt': '# Trial\nWait…\n# Premium\nDone\n' },
  ],
  [
    'Anchored insertion keeps the trailing blank',
    { 'a.txt': 'title\n\n' },
    patch('*** Update File: a.txt', '@@ title', '+body'),
    { 'a.txt': 'title\nbody\n\n' },
  ],
  [
    'A blank inserted by one update survives the next',
    { 'a.txt': '# Title' },
    patch(
      '*** Update File: a.txt',
      '@@',
      '+',
      '*** Update File: a.txt',
      '@@',
      '+Paragraph',
    ),
    { 'a.txt': '# Title\n\nParagraph\n' },
  ],
  [
    'Native NFC comparator matches decomposed text',
    { 'a.txt': 'Cafe\u0301\n' },
    patch('*** Update File: a.txt', '@@', '-Café', '+Tea'),
    { 'a.txt': 'Tea\n' },
  ],
  [
    'BOM does not hide a repeated first line from the dependent update',
    { 'a.txt': '\uFEFF---\nbody\n---\n' },
    patch(
      '*** Update File: a.txt',
      '@@',
      '----',
      '+first',
      '*** Update File: a.txt',
      '@@',
      '-first',
      '+next',
    ),
    { 'a.txt': '\uFEFFnext\nbody\n---\n' },
  ],
];

const blocked: Blocked[] = [
  [
    'Hook-only line equivalence cannot choose between two occurrences',
    { 'a.txt': '# Trial\nWait…\n# Premium\nWait…\n' },
    patch('*** Update File: a.txt', '@@', '-Wait...', '+Done'),
    'Unicode rescue was ambiguous',
  ],
  [
    'Hook-only context equivalence cannot choose between two anchors',
    { 'a.txt': 'Wait…\ntrial\nWait…\npremium\n' },
    patch('*** Update File: a.txt', '@@ Wait...', '-premium', '+Done'),
    'Unicode rescue was ambiguous for context',
  ],
  [
    'A blank immediately after the update header is required context',
    { 'a.txt': 'a\n' },
    patch('*** Update File: a.txt', '', '@@', '-a', '+A'),
    'Failed to find expected lines',
  ],
  [
    'T10 unbounded prefix/suffix deletion',
    { 'a.txt': 'start\nold\nx1\nx2\nx3\nx4\nx5\nx6\nx7\nx8\nend\n' },
    patch('*** Update File: a.txt', '@@', ' start', '-stale', '+new', ' end'),
    'patch verification failed:',
  ],
  [
    'T16 Add followed by Delete',
    {},
    patch('*** Add File: n.txt', '+a', '*** Delete File: n.txt'),
    'patch verification failed:',
  ],
  [
    'T6 stray Markdown fence',
    { 'a.txt': 'a\n' },
    `${patch('*** Update File: a.txt', '@@', '-a', '+A')}\n\`\`\``,
    'missing Begin/End markers',
  ],
  [
    'T7 Move requires a body',
    { 'a.txt': 'a\n' },
    patch('*** Update File: a.txt', '*** Move to: b.txt'),
    'missing @@ chunk body',
  ],
  [
    'N10 consecutive context headers cannot form an empty chunk',
    { 'a.txt': 'a\nb\n' },
    patch('*** Update File: a.txt', '@@ a', '@@ b', '+c'),
    'Update hunk does not contain any lines',
  ],
  [
    'A second patch wrapper cannot be dropped by canonicalization',
    {},
    `${patch('*** Add File: a.txt', '+A')}\n${patch('*** Add File: b.txt', '+B')}`,
    'unexpected line between hunks',
  ],
  [
    'A stale insertion cannot delete a line in the gap',
    { 'a.txt': 'start();\nsaveOrder();\nfinish();\n' },
    patch(
      '*** Update File: a.txt',
      '@@',
      ' start();',
      '+audit();',
      ' finish();',
    ),
    'Failed to find expected lines',
  ],
  [
    'LCS cannot restore changed interior context',
    {
      'a.txt':
        '  start\nkeep 1\nnew_trace()\nkeep 2\nold value\nkeep 3\n  end\n',
    },
    patch(
      '*** Update File: a.txt',
      '@@',
      ' start',
      ' keep 1',
      ' old_trace()',
      ' keep 2',
      '-old value',
      '+new value',
      ' keep 3',
      ' end',
    ),
    'Failed to find expected lines',
  ],
  [
    'Prefix/suffix rescue cannot delete an unrelated line between matching borders',
    { 'a.txt': 'start();\nsaveOrder();\nfinish();\n' },
    patch(
      '*** Update File: a.txt',
      '@@',
      ' start();',
      '-debug();',
      ' finish();',
    ),
    'Failed to find expected lines',
  ],
  [
    'Redundant +/- edges cannot turn a stale deletion into a substitution',
    { 'a.txt': 'start();\nsaveOrder();\nnotify();\nfinish();\n' },
    patch(
      '*** Update File: a.txt',
      '@@',
      ' start();',
      '-debug();',
      '-notify();',
      '+notify();',
      ' finish();',
    ),
    'Failed to find expected lines',
  ],
  [
    'Prefix/suffix rescue cannot use a net insertion to restore a stale line',
    { 'a.txt': 'start();\nsaveOrder();\nfinish();\n' },
    patch(
      '*** Update File: a.txt',
      '@@',
      ' start();',
      '-debug();',
      '+debug();',
      '+audit();',
      ' finish();',
    ),
    'Failed to find expected lines',
  ],
  [
    'LCS cannot use a retained interior line to authorize stale deletions',
    {
      'a.txt':
        '  start();\nprepare();\nbeginTransaction();\nsaveOrder();\ncommit();\nreport();\n  finish();\n',
    },
    patch(
      '*** Update File: a.txt',
      '@@',
      ' start();',
      ' prepare();',
      '-traceStart();',
      '-saveOrder();',
      '-traceEnd();',
      '+saveOrder();',
      ' report();',
      ' finish();',
    ),
    'Failed to find expected lines',
  ],
  [
    'LCS cannot use a substitution to authorize an unrelated deletion in another interval',
    {
      'a.txt':
        '  start();\nsaveOrder();\nkeep();\nold();\ncheck();\n  finish();\n',
    },
    patch(
      '*** Update File: a.txt',
      '@@',
      ' start();',
      '-debug();',
      ' keep();',
      '-old();',
      '+new();',
      ' check();',
      ' finish();',
    ),
    'Failed to find expected lines',
  ],
  [
    'Pa missing @@ insertion anchor fails closed',
    { 'a.txt': 'a\n' },
    patch('*** Update File: a.txt', '@@ nope', '+X'),
    'Failed to find insertion anchor',
  ],
  [
    'Pb stale @@ with duplicate old lines fails closed',
    { 'a.py': 'def f(x):\n    return x\n\ndef g(x):\n    return x\n' },
    patch(
      '*** Update File: a.py',
      '@@ def g_new(x):',
      '-    return x',
      '+    return x + 1',
    ),
    'Failed to find context',
  ],
  [
    'Pb stale @@ with an earlier tolerant match and a later exact match fails closed',
    { 'a.txt': '# Trial\nWait…\n# Premium\nWait...\n' },
    patch('*** Update File: a.txt', '@@ # Trial (old)', '-Wait...', '+Done'),
    'Failed to find context',
  ],
];

describe('apply-patch/native regressions', () => {
  test('cancelling updates stay as two executable hunks', async () => {
    const root = await createTempDir();
    await writeFixture(root, 'a.txt', 'a\n');
    const input = patch(
      '*** Update File: a.txt',
      '@@',
      '-a',
      '+b',
      '*** Update File: a.txt',
      '@@',
      '-b',
      '+a',
    );
    expect(await rewritePatchText(root, input)).toBe(input);
    await applyPatch(root, input);
    expect(await readText(root, 'a.txt')).toBe('a\n');
  });
  test.each(accepted)('%s', async (...row: Accepted) => {
    const [, files, input, expected, original] = row;
    const root = await createTempDir();
    for (const [file, text] of Object.entries(files))
      await writeFixture(root, file, text);
    if (original) {
      const baseline = await createTempDir();
      for (const [file, text] of Object.entries(files))
        await writeFixture(baseline, file, text);
      await applyPatch(baseline, input);
      for (const [file, text] of Object.entries(
        original === true ? expected : original,
      )) {
        expect(await readText(baseline, file)).toBe(text);
      }
    }
    const rewritten = await rewritePatchText(root, input);
    await applyPatch(root, rewritten);
    for (const [file, text] of Object.entries(expected)) {
      if (text === null) await expect(readText(root, file)).rejects.toThrow();
      else expect(await readText(root, file)).toBe(text);
    }
  });

  test.each(blocked)('%s is blocked', async (_name, files, input, error) => {
    const root = await createTempDir();
    for (const [file, text] of Object.entries(files))
      await writeFixture(root, file, text);
    await expect(rewritePatchText(root, input)).rejects.toThrow(error);
  });
});

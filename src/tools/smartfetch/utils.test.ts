import { describe, expect, test } from 'bun:test';
import { loadJSDOM } from '../../utils/jsdom';
import {
  withCssTreeWarningsSuppressed,
  withJsdomCssParsingErrorsSuppressed,
} from './html-extraction';
import {
  cleanFetchedMarkdown,
  cleanFetchedText,
  detectQualitySignals,
  extractFromHtml,
  extractHeadingsFromMarkdown,
  trimBlankRuns,
  wordCount,
} from './utils';

// 200 段逗号分隔的 box-shadow 链 —— csstree/csstree#294 的复现案例，
// 稳定触发 css-tree lexer 15000 迭代上限警告（jsdom 29 + css-tree 3.2.1 已验证）。
// 若上游修复后不再触发，本测试退化为弱断言（无泄漏仍成立），可移除 helper。
const CSS_TREE_WARNING_HTML = (() => {
  const shadows: string[] = [];
  for (let i = 1; i <= 200; i++) {
    shadows.push(`${i}px 0 0 -${Math.min(i + 3, 200)}px #cfcfcf`);
  }
  return `<!DOCTYPE html><html><head><style>
.range-block__range::-webkit-slider-thumb { box-shadow: ${shadows.join(', ')}; }
</style></head><body><article><h1>Hello</h1><p>World</p></article></body></html>`;
})();

// Garbage CSS tokens that jsdom's CSS parser cannot make sense of; verified
// to emit a "css-parsing" jsdomError ("Could not parse CSS stylesheet"),
// which leaks to console.error when no custom virtualConsole is supplied.
const CSS_PARSING_ERROR_HTML = `<!DOCTYPE html><html><head>
<style>}}} ;;;; @@@</style>
</head><body><article><h1>Hello</h1><p>World</p></article></body></html>`;

describe('smartfetch/utils', () => {
  test('counts CJK characters individually instead of as one word', () => {
    const chinese = '这是一篇关于智能体编排的长篇文章。'.repeat(30);
    const japanese = 'これはエージェント編成に関する長い記事です。'.repeat(30);

    expect(wordCount(chinese)).toBe(480);
    expect(wordCount(japanese)).toBe(630);
    expect(wordCount('hello 世界')).toBe(3);
    expect(wordCount('hello world')).toBe(2);
    expect(wordCount('ｶﾀｶﾅ'.repeat(30))).toBe(120);
    expect(wordCount('𠀀'.repeat(30))).toBe(30);
    expect(wordCount(`中${'・'.repeat(100)}`)).toBe(1);
    expect(wordCount('   ')).toBe(0);
    expect(
      detectQualitySignals({
        text: chinese,
        markdown: chinese,
        rawContent: chinese,
        wordCount: wordCount(chinese),
        sourceKind: 'text',
        extractedMain: false,
      }),
    ).not.toContain('very_short_content');
  });

  test('counts Thai/Lao/Khmer/Myanmar letters individually, not per phrase', () => {
    // These scripts do not delimit words with whitespace either; spaces
    // separate phrases or sentences. Combining marks do not count.
    expect(wordCount('สวัสดีครับ')).toBe(7);
    expect(wordCount('ສະບາຍດີ')).toBe(6);
    expect(wordCount('សួស្តី')).toBe(3);
    expect(wordCount('မင်္ဂလာပါ')).toBe(5);
    expect(wordCount('hello สวัสดี')).toBe(5);

    const thai =
      'การเรียนรู้ของเครื่องเป็นสาขาหนึ่งของปัญญาประดิษฐ์ที่ช่วยให้คอมพิวเตอร์เรียนรู้จากข้อมูลได้โดยไม่ต้องเขียนโปรแกรมอย่างชัดเจน '.repeat(
        20,
      );
    expect(wordCount(thai)).toBe(1920);
    expect(
      detectQualitySignals({
        text: thai,
        markdown: thai,
        rawContent: thai,
        wordCount: wordCount(thai),
        sourceKind: 'text',
        extractedMain: true,
      }),
    ).not.toContain('very_short_content');
  });

  test('collapses CRLF and whitespace-only blank-line runs', () => {
    // Fetched bodies keep the server's line endings; a CRLF blank run or
    // blank lines carrying spaces/tabs must collapse like a bare-LF run.
    expect(trimBlankRuns('a\n\n\n\nb')).toBe('a\n\nb');
    expect(trimBlankRuns('a\r\n\r\n\r\n\r\nb')).toBe('a\n\nb');
    expect(trimBlankRuns('a\n\n   \n\t\n\nb')).toBe('a\n\nb');
    expect(cleanFetchedText('a\r\n\r\n\r\nb')).toBe('a\n\nb');
    // A single blank line is not a run and stays verbatim.
    expect(trimBlankRuns('a\n\nb')).toBe('a\n\nb');
    expect(trimBlankRuns('a\r\n\r\nb')).toBe('a\r\n\r\nb');
    // Collapsing must not eat the next line's indentation.
    expect(trimBlankRuns('a\n\n\n    code')).toBe('a\n\n    code');
    expect(trimBlankRuns('a\n\n   \n    code')).toBe('a\n\n    code');
  });

  test('preserves blank lines inside Markdown fences while cleaning prose', () => {
    const code = '```python\nvalue = """a\n \n \nb"""\n```';
    expect(cleanFetchedMarkdown(`before\n\n \n\n${code}\nafter`)).toBe(
      `before\n\n${code}\nafter`,
    );
  });

  test('SF-05: preserves inline whitespace separators without indenting block starts', async () => {
    const html = `<html><body><article><p> \n <strong>Hello</strong> <em>world</em> !</p><p> \n <strong>Next</strong> block</p><p>${'Useful article content with enough detail for Readability. '.repeat(12)}</p></article></body></html>`;
    const article = await extractFromHtml(html, 'https://example.com/', true);
    const fallback = await extractFromHtml(html, 'https://example.com/', false);

    expect(article.extractedMain).toBe(true);
    expect(article.text).toStartWith('Hello world !\n\nNext block\n\n');
    expect(fallback.text).toStartWith('Hello world !\n\nNext block\n\n');
  });

  test('keeps code blocks intact: indentation and inner backtick fences', async () => {
    const html =
      '<html><body><p>Intro</p><pre><code>\n  - name: a\n    run: b\n</code></pre>' +
      '<p>Fences</p><pre><code>Use:\n```js\nx\n```</code></pre><p>Outro</p></body></html>';
    const result = await extractFromHtml(html, 'https://example.com/', false);

    expect(result.markdown).toContain('```\n  - name: a\n    run: b\n```');
    expect(result.markdown).toContain('````\nUse:\n```js\nx\n```\n````');
    expect(result.markdown).toEndWith('Outro');
    expect(result.text).toContain('  - name: a\n    run: b');

    const cleaned = cleanFetchedMarkdown(result.markdown);
    expect(cleaned).toContain('````\nUse:\n```js\nx\n```\n````');
  });

  test('resolves relative links and images in fallback markdown', async () => {
    const html =
      '<html><head><base href="https://cdn.example.org/root/"></head><body>' +
      '<h2 id="install">Install <a href="#install">¶</a></h2>' +
      '<p>See <a href="../api/ref.html">API reference</a>, ' +
      '<a href="//example.net/x">mirror</a> and ' +
      '<a href="mailto:docs@example.com">mail</a>.</p>' +
      '<p><img src="img/diagram.png" alt="diagram"> inline</p>' +
      '</body></html>';
    const result = await extractFromHtml(
      html,
      'https://example.com/docs/guide/page.html',
      false,
    );

    expect(result.markdown).toContain(
      '[API reference](https://cdn.example.org/api/ref.html)',
    );
    expect(result.markdown).toContain('[mirror](https://example.net/x)');
    expect(result.markdown).toContain('[mail](mailto:docs@example.com)');
    expect(result.markdown).toContain(
      '![diagram](https://cdn.example.org/root/img/diagram.png)',
    );
    // Same-page anchors stay fragment-only so heading-permalink cleanup
    // in cleanFetchedMarkdown still recognizes them.
    expect(result.markdown).toContain('[¶](#install)');
    // The raw HTML surface is untouched.
    expect(result.html).toBe(html);
  });

  test('cleanFetchedMarkdown leaves heading-like lines inside a long fence alone', () => {
    const input = "````\n```\n# 'Quoted'\n```\n````\n# 'Outside'";
    expect(cleanFetchedMarkdown(input)).toBe(
      "````\n```\n# 'Quoted'\n```\n````\n# Outside",
    );
  });

  test('only standalone matching fence lines close a code block', () => {
    for (const fence of ['````', '~~~~']) {
      const input = `${fence}\ninside ${fence} text\n# 'Quoted'\n${fence}\n# 'Outside'`;
      expect(cleanFetchedMarkdown(input)).toBe(
        `${fence}\ninside ${fence} text\n# 'Quoted'\n${fence}\n# Outside`,
      );
    }
  });

  test('preserves nested-list code and cleans headings after the list', () => {
    const input =
      "- outer\n  - inner\n    ```md\n    # 'Quoted'\n    ```\n\n# 'Outside'";
    expect(cleanFetchedMarkdown(input)).toBe(
      input.replace("# 'Outside'", '# Outside'),
    );
    const unclosed = "- ```md\n  # 'Quoted'\n\n# 'Outside'";
    expect(cleanFetchedMarkdown(unclosed)).toBe(
      unclosed.replace("# 'Outside'", '# Outside'),
    );
  });

  test('counts tab stops when protecting list code', () => {
    for (const prefix of ['- ', '-\t']) {
      const input = `${prefix}\`\`\`md\n\t# 'Quoted'\n\t\`\`\`\n\n# 'Outside'`;
      expect(cleanFetchedMarkdown(input)).toBe(
        input.replace("# 'Outside'", '# Outside'),
      );
    }
  });

  test('keeps the indent of a leading code block in text output', async () => {
    const html =
      '<html><body><pre><code>  - name: a\n    run: b</code></pre></body></html>';
    const result = await extractFromHtml(html, 'https://example.com/', false);
    expect(result.text).toBe('  - name: a\n    run: b');
    expect(result.markdown).toBe('```\n  - name: a\n    run: b\n```');
  });

  test('handles code with very many backtick runs', async () => {
    const code = '`\n'.repeat(1_000_000);
    const html = `<html><body><pre><code>${code}</code></pre></body></html>`;
    const result = await extractFromHtml(html, 'https://example.com/', false);
    expect(result.markdown.startsWith('```\n`\n')).toBe(true);
  });

  test('cleanFetchedMarkdown leaves an unclosed trailing fence alone', () => {
    const input = "# 'Title'\n````\n```\n# 'Quoted'";
    expect(cleanFetchedMarkdown(input)).toBe("# Title\n````\n```\n# 'Quoted'");
  });

  test('extracts article content without boilerplate or joined inline words', async () => {
    const html = `<html><body><nav>NAVTOKENR3</nav><article><h1>Main heading</h1><p><b>line break</b> <script>1</script>C# F#</p><p>${'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(12)}</p></article><footer>FOOTERTOKENR3</footer></body></html>`;
    const result = await extractFromHtml(
      html,
      'https://example.com/article',
      true,
    );
    expect(result.extractedMain).toBe(true);
    expect(result.text).toContain('line break C# F#');
    for (const content of [result.html, result.text, result.markdown]) {
      expect(content).toContain('Lorem ipsum');
      expect(content).not.toContain('NAVTOKENR3');
      expect(content).not.toContain('FOOTERTOKENR3');
    }
  });

  test('bounds markdown cleaning generators below one second', () => {
    const mib = 1024 * 1024;
    const PL = '"Permanent link")';
    const generators: Array<
      [string, (n: number) => string, (s: string) => unknown]
    > = [
      [
        'U+2028',
        (n) => `${'\u2028'.repeat(Math.floor(n / 3))}![`,
        cleanFetchedMarkdown,
      ],
      ['lone CR', (n) => ' \r'.repeat(n / 2), cleanFetchedMarkdown],
      ['hashes', (n) => '#'.repeat(n), cleanFetchedMarkdown],
      [
        'permalink prefix',
        (n) => `${'#'.repeat(n - 7)}[¶](#`,
        cleanFetchedMarkdown,
      ],
      ['incomplete images', (n) => '![]('.repeat(n / 4), cleanFetchedMarkdown],
      [
        'Image lines',
        (n) => 'Image\n'.repeat(Math.floor(n / 6)),
        cleanFetchedMarkdown,
      ],
      ['spaces and newlines', (n) => ' \n'.repeat(n / 2), cleanFetchedMarkdown],
      [
        'anchor whitespace',
        (n) => `${' \t'.repeat(n / 2)}(#x)`,
        cleanFetchedMarkdown,
      ],
      [
        'permalink CR',
        (n) => `#${' '.repeat(n - 32)}[¶](#\r${PL}`,
        cleanFetchedMarkdown,
      ],
      [
        'permalink U+2028',
        (n) => `#${' '.repeat(n - 32)}[¶](#\u2028${PL}`,
        cleanFetchedMarkdown,
      ],
      [
        'permalink U+2029',
        (n) => `#${' '.repeat(n - 32)}[¶](#\u2029${PL}`,
        cleanFetchedMarkdown,
      ],
      [
        'repeated permalink starts',
        (n) => `#${'[¶](#'.repeat(Math.floor(n / 6))}${PL}`,
        cleanFetchedMarkdown,
      ],
      [
        'permalink suffix padding',
        (n) => `# [¶](#item ${PL}${' '.repeat(n - 32)}`,
        cleanFetchedMarkdown,
      ],
    ];
    for (const [name, make, run] of generators) {
      run(make(8192));
      const start = performance.now();
      run(make(mib));
      expect(performance.now() - start, name).toBeLessThan(1_000);
    }
  });

  test('suppresses css-tree warnings and preserves F10 unextracted HTML', async () => {
    const originalWarn = console.warn;
    const originalError = console.error;
    const warnCalls: unknown[][] = [];
    const errorCalls: unknown[][] = [];
    console.warn = (...args: unknown[]) => warnCalls.push(args);
    console.error = (...args: unknown[]) => errorCalls.push(args);
    try {
      const result = await extractFromHtml(
        CSS_TREE_WARNING_HTML,
        'https://example.com/',
        false,
      );

      const cssTreeWarnings = warnCalls.filter((args) =>
        String(args[0]).startsWith('[csstree-match]'),
      );
      expect(cssTreeWarnings).toEqual([]);
      expect(errorCalls).toEqual([]);
      expect(result.text).toContain('Hello');
      expect(result.text).toContain('World');
      expect(result.html).toBe(CSS_TREE_WARNING_HTML);
    } finally {
      console.warn = originalWarn;
      console.error = originalError;
    }
  });

  test('filters only css-tree warnings inside the guard', () => {
    const originalWarn = console.warn;
    const warnCalls: unknown[][] = [];
    console.warn = (...args: unknown[]) => warnCalls.push(args);
    try {
      withCssTreeWarningsSuppressed(() => {
        console.warn('[csstree-match] BREAK after 15000 iterations');
        console.warn('[smartfetch] unrelated warning');
      });

      expect(warnCalls).toEqual([['[smartfetch] unrelated warning']]);
    } finally {
      console.warn = originalWarn;
    }
  });

  test('restores the original console.warn after extraction', async () => {
    const originalWarn = console.warn;
    try {
      await extractFromHtml(
        CSS_TREE_WARNING_HTML,
        'https://example.com/',
        false,
      );

      expect(console.warn).toBe(originalWarn);
    } finally {
      console.warn = originalWarn;
    }
  });

  test('suppresses css-parsing errors during main extraction but forwards other jsdomErrors', async () => {
    const originalError = console.error;
    const errorCalls: unknown[][] = [];
    console.error = (...args: unknown[]) => errorCalls.push(args);
    try {
      const result = await extractFromHtml(
        CSS_PARSING_ERROR_HTML,
        'https://example.com/',
        true,
      );
      expect(result.text).toContain('Hello');
      expect(errorCalls).toEqual([]);
      const { VirtualConsole } = await loadJSDOM();
      withJsdomCssParsingErrorsSuppressed((vc) => {
        vc.emit('jsdomError', {
          type: 'css-parsing',
          message: 'Could not parse CSS stylesheet',
        });
        vc.emit('jsdomError', {
          type: 'resource-loading',
          message: 'Failed to load resource',
        });
      }, VirtualConsole);

      expect(errorCalls).toHaveLength(1);
      expect((errorCalls[0][0] as Error).message).toBe(
        'Failed to load resource',
      );
    } finally {
      console.error = originalError;
    }
  });

  test('skips Readability for documents with over 15k elements', async () => {
    const html = `<html><body><article><h1>Large page</h1><p>Content</p>${'<span>x</span>'.repeat(15_001)}</article></body></html>`;
    const result = await extractFromHtml(html, 'https://example.com/', true);
    expect(result.extractedMain).toBe(false);
    expect(result.html).toBe(html);
    expect(result.text).toContain('Content');
  });

  test('does not extract headings from fenced code blocks', () => {
    const markdown = [
      '# Real title',
      '',
      '```bash',
      '# install deps',
      'npm install',
      '```',
      '',
      '## Usage',
      '',
      '~~~python',
      '# not a heading either',
      'x = 1',
      '~~~',
      '',
      '### After',
    ].join('\n');
    expect(extractHeadingsFromMarkdown(markdown)).toEqual([
      'Real title',
      'Usage',
      'After',
    ]);
  });

  test('a shorter inner fence does not close a longer outer fence', () => {
    const markdown = [
      '# Title',
      '````markdown',
      '```',
      '# still code',
      '```',
      '````',
      '## Real section',
    ].join('\n');
    expect(extractHeadingsFromMarkdown(markdown)).toEqual([
      'Title',
      'Real section',
    ]);
  });

  test('an unclosed fence keeps the rest of the document as code', () => {
    const markdown = '# Title\n\n```sh\n# comment\n## also code';
    expect(extractHeadingsFromMarkdown(markdown)).toEqual(['Title']);
  });

  test('keeps real headings after a fenced list item', () => {
    for (const marker of ['- ', '1. ']) {
      const indent = ' '.repeat(marker.length);
      const markdown = `# Title\n\n${marker}\`\`\`sh\n${indent}# code\n${indent}\`\`\`\n\n## After`;
      expect(extractHeadingsFromMarkdown(markdown)).toEqual(['Title', 'After']);
    }
  });
});

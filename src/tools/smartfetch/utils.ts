import { escapeHtml } from '../../utils/escape-html';
import { parseFrontmatter } from '../../utils/frontmatter';
import type { CachedFetch, ExtractedContent } from './types';

// Han, Hiragana, Katakana, Thai, Lao, Khmer, and Myanmar text is not
// whitespace-delimited (spaces separate phrases or sentences, not words),
// so each letter counts as one word; otherwise a long article in one of
// those scripts counts as a handful of words and trips the short-content
// quality signals in detectQualitySignals. The \p{Letter} intersection
// keeps combining marks (Thai tone marks, Khmer subscripts, ...) out.
const SPACELESS_SCRIPT_LETTERS =
  /[[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Thai}\p{Script_Extensions=Lao}\p{Script_Extensions=Khmer}\p{Script_Extensions=Myanmar}]&&\p{Letter}]/gv;

export function wordCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const cjkCount = trimmed.match(SPACELESS_SCRIPT_LETTERS)?.length ?? 0;
  if (cjkCount === 0) return trimmed.split(/\s+/).length;
  const rest = trimmed.replace(SPACELESS_SCRIPT_LETTERS, ' ').trim();
  const restCount = rest
    ? rest.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length
    : 0;
  return cjkCount + restCount;
}

function byteLength(text: string) {
  return Buffer.byteLength(text || '', 'utf8');
}

function quote(value: unknown) {
  return JSON.stringify(value ?? '');
}

export function frontmatter(metadata: Record<string, unknown>): string {
  const lines = ['---'];
  for (const [key, value] of Object.entries(metadata)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: []`);
        continue;
      }
      lines.push(`${key}:`);
      for (const item of value) lines.push(`  - ${quote(item)}`);
      continue;
    }
    lines.push(`${key}: ${quote(value)}`);
  }
  lines.push('---', '', '');
  return lines.join('\n');
}

const BLANK_RUNS = /\r?\n(?:[ \t]*\r?\n){2,}/g;

export function trimBlankRuns(input: string): string {
  // Fetched bodies keep the server's line endings, so a blank run may be
  // CRLF-terminated or carry spaces/tabs on its blank lines; bare-LF runs
  // are only the special case. Anchoring on the first line break keeps
  // the scan linear on long whitespace with no newline, and ending the
  // match at a line break preserves the next line's indentation.
  return input.replace(BLANK_RUNS, '\n\n').trim();
}

function mapOutsideCodeBlocks(
  input: string,
  transform: (value: string) => string,
) {
  // Fence indentation is relative to its list container, not the document.
  // Scan lines once so inline runs cannot close a block and nested lists do
  // not need a second Markdown parser.
  let output = '';
  let last = 0;
  let open:
    | { start: number; marker: string; length: number; indent: number }
    | undefined;
  const listIndents: number[] = [];
  for (const match of input.matchAll(/[^\n]*(?:\n|$)/g)) {
    // Expand only the indentation/list prefix for parsing; slices below keep
    // the original tabs in code output. Markdown tab stops are four columns.
    const line = match[0]
      .replace(/\r?\n$/, '')
      .replace(/^[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?/, (prefix) => {
        if (!prefix.includes('\t')) return prefix;
        let expanded = '';
        for (const char of prefix)
          expanded +=
            char === '\t' ? ' '.repeat(4 - (expanded.length % 4)) : char;
        return expanded;
      });
    const spaces = /^ */.exec(line)?.[0].length ?? 0;
    if (open) {
      const outdented = line.trim() !== '' && spaces < open.indent;
      const closing = /^ *(`{3,}|~{3,})[ \t]*$/.exec(line);
      const closes =
        closing &&
        spaces <= open.indent + 3 &&
        closing[1][0] === open.marker &&
        closing[1].length >= open.length;
      if (!outdented && !closes) continue;
      const end = match.index + (outdented ? 0 : match[0].length);
      output +=
        transform(input.slice(last, open.start)) + input.slice(open.start, end);
      last = end;
      open = undefined;
      if (!outdented) continue;
    }
    if (line.trim()) {
      while (listIndents.length && spaces < listIndents[listIndents.length - 1])
        listIndents.pop();
    }
    let indent = listIndents[listIndents.length - 1] ?? 0;
    const list = /^( *)((?:[-+*]|\d{1,9}[.)])[ \t]+)(.*)$/.exec(line);
    let content = line.slice(indent);
    if (list && spaces - indent <= 3) {
      indent = spaces + list[2].length;
      listIndents.push(indent);
      content = list[3];
    }
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(content);
    if (!fence || (fence[1][0] === '`' && fence[2].includes('`'))) continue;
    open = {
      start: match.index,
      marker: fence[1][0],
      length: fence[1].length,
      indent,
    };
  }
  if (open) {
    // An unclosed fence runs through the remaining input.
    return (
      output +
      transform(input.slice(last, open.start)) +
      input.slice(open.start)
    );
  }
  return output + transform(input.slice(last));
}

export function cleanHeadingText(input: string): string {
  const normalized = trimBlankRuns(input)
    .replace(/(?<!¶)¶+$/, '')
    .trim();
  if (/^(?:C|F)#$/.test(normalized)) return normalized;
  if (/\s#+$/.test(normalized)) {
    return normalized.replace(/\s#+$/g, '').trim();
  }
  return normalized;
}

export function cleanFetchedMarkdown(input: string): string {
  const PL = '"Permanent link")';
  const output = mapOutsideCodeBlocks(input, (value) =>
    value
      .split('\n')
      .map((line) => {
        let cleaned = line
          .replace(/^[^\S\n]*!\[[^\]]*\]\([^)]+\)[^\S\n]*$/, 'Image omitted')
          .replace(/^Image$/, 'Image omitted')
          .replace(
            /^[^\S\n]*(#{1,6})[^\S\n]*\\?\['([^'\n]+)'[^\S\n]*$/,
            '$1 $2',
          )
          .replace(/^[^\S\n]*(#{1,6})[^\S\n]*'([^'\n]+)'\][^\S\n]*$/, '$1 $2')
          .replace(/^[^\S\n]*(#{1,6})[^\S\n]*'([^'\n]+)'[^\S\n]*$/, '$1 $2');
        const p = cleaned.startsWith('#') ? cleaned.indexOf('[¶](#', 1) : -1;
        if (p !== -1) {
          const t = cleaned.lastIndexOf(PL);
          if (
            t >= p + 5 &&
            /^[^\S\n]*$/.test(cleaned.slice(t + PL.length)) &&
            !/[\r\u2028\u2029]/.test(cleaned.slice(0, t))
          )
            cleaned = cleaned.slice(0, p).trimEnd();
        }
        return cleaned.replace(
          /(?<![^\S\n])[^\S\n]+\(#[A-Za-z0-9_-]+\)[^\S\n]*$/,
          '',
        );
      })
      .join('\n')
      .replace(BLANK_RUNS, '\n\n'),
  );

  return output.trim();
}

export function cleanFetchedText(input: string): string {
  return trimBlankRuns(input);
}

export function renderMessageForFormat(
  content: string,
  format: 'text' | 'markdown' | 'html',
): string {
  if (format === 'html') return `<pre>${escapeHtml(content)}</pre>`;
  return content;
}

export function buildRedirectResultMessage(
  originalUrl: string,
  redirectUrl: string,
  statusCode: number,
) {
  return [
    'Redirect was blocked by policy.',
    `Original URL: ${originalUrl}`,
    `Redirect URL: ${redirectUrl}`,
    `Status: ${statusCode}`,
    '',
    'Re-run webfetch with the redirect URL to continue.',
  ].join('\n');
}

// Loaded on first use so JSDOM, Readability, and Turndown stay cold until an
// HTML response needs extraction.
export async function extractFromHtml(
  html: string,
  finalUrl: string,
  extractMain: boolean,
): Promise<ExtractedContent> {
  const { extractFromHtml: extractHtml } = await import('./html-extraction');
  return extractHtml(html, finalUrl, extractMain);
}

export function inferCanonicalUrlFromText(content: string, finalUrl: string) {
  const frontmatterData = parseFrontmatter(content);
  const raw = frontmatterData?.url;
  return raw && URL.canParse(raw, finalUrl)
    ? new URL(raw, finalUrl).toString()
    : undefined;
}

export function extractHeadingsFromMarkdown(content: string) {
  const headings: string[] = [];
  // Share the cleaner's fence handling, including list-item openers.
  mapOutsideCodeBlocks(content, (outside) => {
    for (const line of outside.split(/\r?\n/)) {
      if (headings.length === 12) break;
      if (!/^#{1,6}\s+/.test(line)) continue;
      const heading = cleanHeadingText(line.replace(/^#{1,6}\s+/, ''));
      if (heading) headings.push(heading);
    }
    return outside;
  });
  return headings.length ? headings : undefined;
}

export function detectQualitySignals(
  fetchResult: Pick<
    CachedFetch,
    | 'text'
    | 'markdown'
    | 'rawContent'
    | 'wordCount'
    | 'sourceKind'
    | 'extractedMain'
  >,
) {
  const signals = new Set<string>();
  const text = `${fetchResult.text}\n${fetchResult.markdown}`;

  if (fetchResult.wordCount > 0 && fetchResult.wordCount < 60) {
    signals.add('very_short_content');
  }

  if (
    /(subscribe to continue|subscription required|sign in to continue|log in to continue|create an account to continue|members only|premium content|paywall)/i.test(
      text,
    )
  ) {
    signals.add('possible_paywall');
  }

  if (fetchResult.sourceKind === 'html') {
    const renderedBytes = Math.max(byteLength(fetchResult.text), 1);
    const rawBytes = byteLength(fetchResult.rawContent);
    const ratio = rawBytes / renderedBytes;
    if (
      !fetchResult.extractedMain &&
      ratio >= 10 &&
      fetchResult.wordCount < 1200
    ) {
      signals.add('high_boilerplate_ratio');
    }
  }

  return [...signals];
}

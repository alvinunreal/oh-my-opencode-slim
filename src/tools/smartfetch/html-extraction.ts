import { Readability } from '@mozilla/readability';
import TurndownService from 'turndown';
import { type JsdomModule, loadJSDOM } from '../../utils/jsdom';
import type { ExtractedContent } from './types';
import { cleanHeadingText, trimBlankRuns } from './utils';

const CSS_TREE_WARN_PREFIX = '[csstree-match]';
const BLOCK_TAGS =
  /^(?:ARTICLE|ASIDE|BLOCKQUOTE|DIV|DL|DT|DD|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TBODY|TD|TH|THEAD|TR|UL)$/;

/**
 * Suppresses css-tree lexer warnings ([csstree-match] prefix) emitted
 * synchronously during JSDOM construction (jsdom uses css-tree to parse
 * stylesheets; css-tree calls the global console.warn directly, bypassing
 * jsdom's virtualConsole). Other warnings pass through untouched.
 */
export function withCssTreeWarningsSuppressed<T>(fn: () => T): T {
  const originalWarn = console.warn;
  console.warn = ((...args: unknown[]) => {
    const first = typeof args[0] === 'string' ? args[0] : '';
    if (!first.startsWith(CSS_TREE_WARN_PREFIX)) originalWarn(...args);
  }) as typeof console.warn;
  try {
    return fn();
  } finally {
    console.warn = originalWarn;
  }
}

/**
 * Suppresses jsdom "css-parsing" errors ("Could not parse CSS stylesheet")
 * that jsdom would otherwise forward to console.error when no custom
 * virtualConsole is supplied, leaking parser noise into the TUI. Other
 * jsdomErrors pass through to console.error as full error objects,
 * preserving stack, cause, and URL metadata.
 */
export function withJsdomCssParsingErrorsSuppressed<T>(
  fn: (vc: InstanceType<JsdomModule['VirtualConsole']>) => T,
  VirtualConsoleClass: JsdomModule['VirtualConsole'],
): T {
  const vc = new VirtualConsoleClass();
  vc.on('jsdomError', (error) => {
    const type = (error as Error & { type?: string }).type;
    if (type !== 'css-parsing') console.error(error);
  });
  return fn(vc);
}

function cleanExtractedText(input: string) {
  // Same as trimBlankRuns, but a leading <pre> keeps its first-line indent.
  return trimCodeBlock(input);
}

/** Code text without its blank first and last lines; indentation is kept. */
function trimCodeBlock(input: string): string {
  return input
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^(?:[^\S\n]*\n)+/, '')
    .trimEnd();
}

/** A backtick fence longer than any backtick run inside `text`. */
function codeFence(text: string): string {
  let longest = 0;
  for (const match of text.matchAll(/`+/g)) {
    longest = Math.max(longest, match[0].length);
  }
  return '`'.repeat(Math.max(3, longest + 1));
}

function extractStructuredText(root: Element | null) {
  if (!root) return '';
  const chunks: string[] = [];
  const ignoredTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
  const isText = (node: Node) => node.nodeType === node.TEXT_NODE;
  const isElement = (node: Node) => node.nodeType === node.ELEMENT_NODE;
  const pushText = (value: string) => {
    const normalized = value.replace(/\s+/g, ' ');
    const previous = chunks[chunks.length - 1];
    if (!previous || /\n$| $/.test(previous)) {
      chunks.push(normalized.trimStart());
    } else {
      chunks.push(normalized);
    }
  };
  const pushBreak = (count = 1) => {
    const wanted = '\n'.repeat(count);
    const last = chunks[chunks.length - 1] || '';
    const trailing = last.match(/\n+$/)?.[0].length || 0;
    if (trailing >= count) return;
    if (trailing > 0) {
      chunks[chunks.length - 1] = last.replace(/\n+$/, '') + wanted;
      return;
    }
    chunks.push(wanted);
  };
  const visit = (node: Node) => {
    if (isText(node)) {
      pushText(node.textContent || '');
      return;
    }
    if (!isElement(node)) return;
    const element = node as Element;
    const tag = element.tagName;
    if (ignoredTags.has(tag)) return;
    if (tag === 'BR') {
      pushBreak(1);
      return;
    }
    if (tag === 'PRE') {
      const text = trimCodeBlock(element.textContent || '');
      if (!text) return;
      pushBreak(2);
      chunks.push(text);
      pushBreak(2);
      return;
    }
    const isBlock = BLOCK_TAGS.test(tag);
    if (isBlock) pushBreak(tag === 'LI' ? 1 : 2);
    if (tag === 'LI') chunks.push('- ');
    for (const child of element.childNodes) visit(child);
    if (isBlock) pushBreak(tag === 'LI' ? 1 : 2);
  };
  visit(root);
  return cleanExtractedText(chunks.join(''));
}

const turndown = new TurndownService({
  headingStyle: 'atx',
  bulletListMarker: '-',
  codeBlockStyle: 'fenced',
});

turndown.remove(['script', 'style', 'noscript', 'meta', 'link']);
turndown.remove(
  (node: unknown) =>
    (node as Element).nodeName === 'A' &&
    /permanent link/i.test((node as Element).getAttribute('title') || ''),
);
turndown.addRule('fenced-pre-code', {
  filter(node: unknown) {
    return (
      (node as Element).nodeName === 'PRE' &&
      !!(node as Element).querySelector('code')
    );
  },
  replacement(_content: string, node: unknown) {
    const code = (node as Element).querySelector('code');
    const text = trimCodeBlock(
      code?.textContent || (node as Element).textContent || '',
    );
    if (!text) return '';
    const fence = codeFence(text);
    return `\n\n${fence}\n${text}\n${fence}\n\n`;
  },
});

export async function extractFromHtml(
  html: string,
  finalUrl: string,
  extractMain: boolean,
): Promise<ExtractedContent> {
  const { JSDOM, VirtualConsole } = await loadJSDOM();
  const createDom = () =>
    withCssTreeWarningsSuppressed(() =>
      withJsdomCssParsingErrorsSuppressed(
        (vc) => new JSDOM(html, { url: finalUrl, virtualConsole: vc }),
        VirtualConsole,
      ),
    );
  const dom = createDom();
  const document = dom.window.document;
  const title = document.title || undefined;
  const canonical =
    document.querySelector('link[rel="canonical"]')?.getAttribute('href') ||
    undefined;
  const canonicalUrl =
    canonical && URL.canParse(canonical, finalUrl)
      ? new URL(canonical, finalUrl).toString()
      : undefined;
  const headings = Array.from(
    document.querySelectorAll<HTMLElement>('h1, h2, h3'),
  )
    .map((node) => cleanHeadingText(node.textContent || ''))
    .filter(Boolean)
    .slice(0, 12);

  let fallbackDocument = document;
  if (extractMain) {
    // Readability mutates its document. Check the size before invoking it so
    // very large pages fall back to the original document instead of blocking.
    if (document.getElementsByTagName('*').length <= 15_000) {
      const article = new Readability<Element>(document, {
        serializer: (node) => node as Element,
      }).parse();
      const articleContent = article?.content;
      const articleHtml = articleContent?.innerHTML;
      if (articleContent && articleHtml?.trim()) {
        const reparsed = document.createElement('div');
        reparsed.innerHTML = articleHtml;
        return {
          title: article?.title || title,
          rawContent: html,
          html: articleHtml,
          text: extractStructuredText(reparsed),
          markdown: trimBlankRuns(turndown.turndown(articleHtml)),
          extractedMain: true,
          canonicalUrl,
          headings,
        };
      }
      // A failed Readability attempt may have changed the DOM; restore it.
      fallbackDocument = createDom().window.document;
    }
  }

  // Readability absolutizes link/image URLs against the document base;
  // the fallback must do the same or its markdown carries relative and
  // protocol-relative targets no follow-up fetch can use. The href/src
  // IDL attributes already resolve against finalUrl and any <base>.
  // Fragment-only anchors stay as-is: cleanFetchedMarkdown recognizes
  // heading permalinks by their (#...) form. Only the fallback DOM is
  // mutated; the returned raw html stays byte-identical.
  for (const anchor of fallbackDocument.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href')?.trim();
    if (href && !href.startsWith('#')) {
      anchor.setAttribute('href', (anchor as HTMLAnchorElement).href);
    }
  }
  for (const image of fallbackDocument.querySelectorAll('img[src]')) {
    if (image.getAttribute('src')?.trim()) {
      image.setAttribute('src', (image as HTMLImageElement).src);
    }
  }
  const bodyHtml = fallbackDocument.body?.innerHTML || html;
  const bodyText = extractStructuredText(fallbackDocument.body);
  const markdown = trimBlankRuns(turndown.turndown(bodyHtml));
  return {
    title,
    rawContent: html,
    html,
    text: bodyText,
    markdown,
    extractedMain: false,
    canonicalUrl,
    headings,
  };
}

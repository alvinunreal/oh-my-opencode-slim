// Both delimiters must be whole lines (`---` plus optional trailing
// spaces/tabs): a line that merely starts with `---`, such as `----` or
// `---foo`, is content, not a delimiter. Trailing whitespace is accepted
// on the opening line exactly as on the closing one — editors that pad
// lines must not make the whole block invisible.
export const FRONTMATTER_PATTERN =
  /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * Parse `---` delimited frontmatter from a string.
 * Handles both `\n` and `\r\n` line endings, and an optional UTF-8 BOM
 * (Windows editors and some static-site generators emit one; callers
 * should not each have to strip it before parsing).
 * Returns null if no frontmatter is found.
 */
export function parseFrontmatter(
  content: string,
): Record<string, string> | null {
  const match = content.match(FRONTMATTER_PATTERN);
  if (!match) return null;
  const result: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.+?)\s*$/);
    if (!kv) continue;
    result[kv[1]] = kv[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return result;
}

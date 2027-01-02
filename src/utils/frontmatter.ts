// The closing delimiter must be a whole line (`---` plus optional trailing
// spaces/tabs): a line that merely starts with `---`, such as `----` or
// `---foo`, is content, not the end of the block. The content group is
// optional so an empty block (`---\n---`) still matches, with no group.
export const FRONTMATTER_PATTERN =
  /^\uFEFF?---\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/;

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
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.+?)\s*$/);
    if (!kv) continue;
    // Own data property: plain assignment would route a `__proto__` key
    // through the Object.prototype setter, which ignores string values,
    // so that entry would silently never land in the record.
    Object.defineProperty(result, kv[1], {
      value: kv[2].replace(/^(['"])(.*)\1$/, '$2'),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}

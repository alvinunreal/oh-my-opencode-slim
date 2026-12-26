/**
 * The shared `"*"` / `"!name"` list syntax: an entry without a leading `!`
 * allows, `!name` denies, `"*"` covers every available name, and `"!*"` denies
 * everything. Shared by per-agent `mcps` / `skills` selectors, internal role
 * MCP defaults, `autoinvoke_skills`, and the multiplexer pane filter.
 */

export interface ListFilter {
  allow: readonly string[];
  deny: readonly string[];
}

// Normalize before composing lists so removals and exclusions compare the
// same tokens that the final permission check will see.
export function normalizeListFilterEntries(items: readonly string[]): string[] {
  const entries: string[] = [];
  for (const item of items) {
    const entry = item.trim();
    if (entry.startsWith('!')) {
      const name = entry.slice(1).trim();
      if (name) entries.push(`!${name}`);
    } else if (entry) {
      entries.push(entry);
    }
  }
  return entries;
}

/** Splits a filter list into its allow and deny halves (deny drops the `!`). */
export function splitListFilter(items: readonly string[]): ListFilter {
  const allow: string[] = [];
  const deny: string[] = [];
  for (const entry of normalizeListFilterEntries(items)) {
    if (entry.startsWith('!')) {
      deny.push(entry.slice(1));
    } else {
      allow.push(entry);
    }
  }
  return { allow, deny };
}

/**
 * Whether one name passes the filter. A name that cannot be read never passes
 * an explicit allow list: only a wildcard-inclusive filter covers it.
 */
export function matchesListFilter(
  name: string | undefined,
  { allow, deny }: ListFilter,
): boolean {
  if (deny.includes('*')) return false;
  if (name === undefined) return allow.includes('*');
  if (allow.includes('*')) return !deny.includes(name);
  return allow.includes(name) && !deny.includes(name);
}

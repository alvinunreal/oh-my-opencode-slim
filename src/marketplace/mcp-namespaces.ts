/** Native permission namespace for one MCP server name. */
export function mcpNamespace(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function ambiguousMcpNamespaces(
  required: readonly string[],
  available: ReadonlySet<string>,
): string[] {
  const conflicts = new Set<string>();
  const names = [...available].sort();
  for (const name of required) {
    const own = mcpNamespace(name);
    for (const other of names) {
      const otherNamespace = mcpNamespace(other);
      if (
        name !== other &&
        (own === otherNamespace ||
          own.startsWith(`${otherNamespace}_`) ||
          otherNamespace.startsWith(`${own}_`))
      ) {
        conflicts.add([name, other].sort().join(' and '));
      }
    }
  }
  return [...conflicts].sort();
}

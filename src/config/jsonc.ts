import { type Node, parseTree } from 'jsonc-parser';

/** JSON object shape shared by config file readers and writers. */
export type JsonConfig = Record<string, unknown>;

/**
 * Convert a jsonc-parser tree node to a plain value.
 *
 * jsonc-parser's own `parse` builds objects with `result[key] = value`,
 * so a `"__proto__"` member silently becomes the object's prototype
 * instead of an own property and vanishes from Object.keys. Building via
 * Object.fromEntries defines every member as an own property, matching
 * JSON.parse, so no config key is dropped or mutates a prototype.
 * Duplicate keys keep the last value, as with `parse`.
 */
function nodeValue(node: Node): unknown {
  if (node.type === 'object') {
    return Object.fromEntries(
      (node.children ?? []).map((property) => [
        property.children?.[0]?.value as string,
        nodeValue(property.children?.[1] as Node),
      ]),
    );
  }
  if (node.type === 'array') {
    return (node.children ?? []).map(nodeValue);
  }
  return node.value;
}

/** Parse config text into a JSON object, rejecting arrays and primitives. */
export function parseJsonConfigText(source: string): JsonConfig {
  const errors: Parameters<typeof parseTree>[1] = [];
  const root = parseTree(source.replace(/^\uFEFF/, ''), errors, {
    allowTrailingComma: true,
  });
  if (errors.length > 0 || !root) {
    throw new SyntaxError('Invalid JSONC config');
  }
  const parsed: unknown = nodeValue(root);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SyntaxError('Config file must contain a JSON object');
  }
  return parsed as JsonConfig;
}

import { AGENT_ALIASES, ALL_AGENT_NAMES } from '../config';
import type { RuntimeConfig } from '../config/runtime';
import { lookupWithAliases } from '../config/utils';

/**
 * Normalizes an agent name by trimming whitespace and removing the optional @ prefix.
 *
 * @param agentName - The agent name to normalize (e.g., "@oracle" or "oracle")
 * @returns The normalized agent name without @ prefix and trimmed of whitespace
 *
 * @example
 * normalizeAgentName("@oracle") // returns "oracle"
 * normalizeAgentName("  explore  ") // returns "explore"
 */
export function normalizeAgentName(agentName: string): string {
  const trimmed = agentName.trim();
  return trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
}

export function isBuiltInOrchestrator(agent: string): boolean {
  return agent === 'orchestrator';
}

function getRuntimeAgentNames(runtime: RuntimeConfig): string[] {
  const unique = new Set<string>([
    ...ALL_AGENT_NAMES,
    ...runtime.customAgentNames,
  ]);
  return [...unique];
}

/**
 * Resolve a runtime-provided agent name to an internal agent name.
 *
 * Supports:
 * - internal names (e.g. "oracle")
 * - @-prefixed names (e.g. "@oracle")
 * - displayName aliases (e.g. "advisor" -> "oracle")
 */
export function resolveRuntimeAgentName(
  runtime: RuntimeConfig,
  agentName: string,
): string {
  const normalized = normalizeAgentName(agentName);
  if (!normalized) {
    return normalized;
  }

  if ((ALL_AGENT_NAMES as readonly string[]).includes(normalized)) {
    return normalized;
  }

  const agents = runtime.agents();
  for (const internalName of getRuntimeAgentNames(runtime)) {
    const displayName = lookupWithAliases(agents, internalName)?.displayName;
    if (!displayName) {
      continue;
    }

    if (normalizeAgentName(displayName) === normalized) {
      return internalName;
    }
  }

  return AGENT_ALIASES[normalized] ?? normalized;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

import { AGENT_ALIASES, ALL_AGENT_NAMES } from './constants';
import { mergeAgentOverrides } from './presets';
import type { AgentOverrideConfig, PluginConfig } from './schema';

/**
 * All legacy alias keys that map onto `name` (rename continuity), in table
 * order. Empty for names that were never renamed.
 */
export function legacyAliasesFor(name: string): string[] {
  const legacyNames: string[] = [];
  for (const [legacy, canonical] of Object.entries(AGENT_ALIASES)) {
    if (canonical === name) {
      legacyNames.push(legacy);
    }
  }
  return legacyNames;
}

/**
 * Record lookup with rename continuity: the canonical entry first, then the
 * first legacy alias entry that has a value (AGENT_ALIASES order). Field-level
 * merging lives in `mergeWithAliases`; this is a plain fallback read.
 */
export function lookupWithAliases<T>(
  record: Record<string, T>,
  name: string,
): T | undefined {
  // Own keys only: an agent named e.g. `toString` must not read
  // Object.prototype members off a plain config record.
  const value = Object.hasOwn(record, name) ? record[name] : undefined;
  if (value !== undefined) return value;
  for (const legacyName of legacyAliasesFor(name)) {
    const legacy = Object.hasOwn(record, legacyName)
      ? record[legacyName]
      : undefined;
    if (legacy !== undefined) return legacy;
  }
  return undefined;
}

/**
 * Field-level merge of every legacy alias record into the canonical one.
 * The canonical record wins field-by-field; legacy-only fields survive
 * (rename continuity, e.g. `agents.librarian` → `explorer`).
 */
export function mergeWithAliases(
  record: Record<string, AgentOverrideConfig>,
  name: string,
): AgentOverrideConfig | undefined {
  const canonical = Object.hasOwn(record, name) ? record[name] : undefined;
  let merged = canonical;
  for (const legacyName of legacyAliasesFor(name)) {
    const legacy = Object.hasOwn(record, legacyName)
      ? record[legacyName]
      : undefined;
    if (!legacy) continue;
    merged = merged
      ? mergeAgentOverrides({ [name]: legacy }, { [name]: merged })[name]
      : legacy;
  }
  return merged;
}

/**
 * Get agent override config by name, supporting backward-compatible aliases.
 *
 * @param config - The plugin configuration
 * @param name - The current agent name
 * @returns The agent-specific override configuration if found
 */
export function getAgentOverride(
  config: PluginConfig | undefined,
  name: string,
): AgentOverrideConfig | undefined {
  return mergeWithAliases(config?.agents ?? {}, name);
}

/**
 * Get custom agent names declared in config.agents.
 *
 * Custom agents are unknown keys that are neither built-in agent names nor
 * legacy aliases.
 */
export function getCustomAgentNames(
  config: PluginConfig | undefined,
): string[] {
  const overrides = config?.agents ?? {};
  return Object.keys(overrides).filter((name) => {
    if (AGENT_ALIASES[name] !== undefined) {
      return false;
    }

    return !(ALL_AGENT_NAMES as readonly string[]).includes(name);
  });
}

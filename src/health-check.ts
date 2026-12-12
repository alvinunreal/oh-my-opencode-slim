import { ALL_AGENT_NAMES } from './config/constants';
import type { BackgroundJobsMode } from './config/schema';

/**
 * Compute the minimum agent count expected from the built-in roster after
 * explicitly disabled agents are removed and after Council Mode's own agents
 * are omitted when no council is configured (createAgents does the same).
 * Malformed config values are treated as no disabled agents.
 */
export function minimumExpectedAgentCount(
  disabledAgents: readonly string[] = [],
  councilEnabled = true,
): number {
  const safeDisabledAgents = Array.isArray(disabledAgents)
    ? disabledAgents
    : [];
  const disabled = new Set(safeDisabledAgents);
  // The bare councillor is registered only with the council agent.
  const councilDisabled = disabled.has('council');
  return ALL_AGENT_NAMES.filter(
    (name) =>
      !disabled.has(name) &&
      (councilEnabled || (name !== 'council' && name !== 'councillor')) &&
      !(councilDisabled && name === 'councillor'),
  ).length;
}

const BACKGROUND_TASK_TOOL_NAMES = ['task_cancel', 'task_status', 'task_reply'];

/** Count each enabled baseline tool once, ignoring unknown disabled names. */
export function minimumExpectedToolCount(
  disabledTools: readonly string[] = [],
  webfetchEnabled = true,
  backgroundJobsMode: BackgroundJobsMode = 'native',
): number {
  const baseline = new Set(['ast_grep_search', 'ast_grep_replace']);
  if (webfetchEnabled) baseline.add('webfetch');
  if (backgroundJobsMode !== 'off') {
    for (const name of BACKGROUND_TASK_TOOL_NAMES) baseline.add(name);
  }
  if (Array.isArray(disabledTools)) {
    for (const name of disabledTools) baseline.delete(name);
  }
  return baseline.size;
}

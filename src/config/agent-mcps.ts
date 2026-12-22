import type { AgentName } from './constants';

/** Default MCPs per agent - "*" means all MCPs, "!item" excludes specific MCPs */

export const DEFAULT_AGENT_MCPS: Record<AgentName, string[]> = {
  orchestrator: ['*', '!context7'],
  designer: [],
  oracle: [],
  explorer: ['context7', 'gh_grep'],
  fixer: [],
  observer: [],
  council: [],
  councillor: [],
};

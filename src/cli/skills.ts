import { AGENT_ALIASES } from '../config/constants';
import { CUSTOM_SKILLS } from './custom-skills-registry';

/**
 * Names of the bundled skills granted to an agent by default: skills whose `allowedAgents`
 * includes `'*'` or the canonical agent name, in CUSTOM_SKILLS order.
 * Skills the plugin does not bundle get no named default grant, since
 * nothing guarantees they are installed.
 */
function getDefaultGrantedSkillNames(agentName: string): string[] {
  const canonicalAgentName = AGENT_ALIASES[agentName] ?? agentName;
  const names: string[] = [];
  for (const skill of CUSTOM_SKILLS) {
    if (
      skill.allowedAgents.includes('*') ||
      skill.allowedAgents.includes(canonicalAgentName)
    ) {
      names.push(skill.name);
    }
  }
  return names;
}

/** Default Skill permissions for an OMOS role or a package capability list. */
export function getSkillPermissionsForAgent(
  agentName: string,
  skills?: readonly string[],
): Record<string, 'allow' | 'ask' | 'deny'> {
  const permissions: Record<string, 'allow' | 'ask' | 'deny'> = {
    '*':
      skills === undefined
        ? agentName === 'orchestrator'
          ? 'allow'
          : 'deny'
        : skills.includes('*')
          ? 'allow'
          : 'deny',
  };
  const names = skills ?? getDefaultGrantedSkillNames(agentName);
  if (!names.includes('!*')) {
    for (const name of names) {
      if (name !== '*' && !name.startsWith('!')) permissions[name] = 'allow';
    }
  }
  for (const name of names) {
    if (name.startsWith('!') && name.length > 1) {
      permissions[name.slice(1)] = 'deny';
    }
  }
  if (names.includes('!*')) permissions['*'] = 'deny';
  return permissions;
}

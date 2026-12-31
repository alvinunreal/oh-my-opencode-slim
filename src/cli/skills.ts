import { AGENT_ALIASES } from '../config/constants';
import {
  normalizeListFilterEntries,
  splitListFilter,
} from '../config/list-filter';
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

/**
 * Record one permission entry as an own data property. Plain assignment
 * would route a skill named `__proto__` through the Object.prototype
 * setter, which ignores string values — the grant (or, worse, an explicit
 * exclusion under a `*` grant) would silently never land in the record.
 */
function setSkillPermission(
  permissions: Record<string, 'allow' | 'ask' | 'deny'>,
  name: string,
  value: 'allow' | 'ask' | 'deny',
): void {
  Object.defineProperty(permissions, name, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Default or configured Skill permissions for an OMOS agent or Marketplace
 * package capability list. Exclusions (`!name`, `!*`) always win regardless of
 * list order.
 */
export function getSkillPermissionsForAgent(
  agentName: string,
  skills?: readonly string[],
): Record<string, 'allow' | 'ask' | 'deny'> {
  if (skills !== undefined) {
    const { allow, deny } = splitListFilter(skills);
    const wildcardDenied = deny.includes('*');
    const permissions: Record<string, 'allow' | 'ask' | 'deny'> = {
      '*': !wildcardDenied && allow.includes('*') ? 'allow' : 'deny',
    };
    if (!wildcardDenied) {
      for (const name of allow) {
        if (name !== '*') setSkillPermission(permissions, name, 'allow');
      }
    }
    for (const name of deny) {
      setSkillPermission(permissions, name, 'deny');
    }
    return permissions;
  }

  const permissions: Record<string, 'allow' | 'ask' | 'deny'> = {
    '*': agentName === 'orchestrator' ? 'allow' : 'deny',
  };
  for (const name of getDefaultGrantedSkillNames(agentName)) {
    setSkillPermission(permissions, name, 'allow');
  }
  return permissions;
}

/**
 * Fold per-agent skill directives into an effective skills list.
 *
 * 1. Without a base `skills` list the working base is `defaultSkills` (for
 *    example a Marketplace manifest's `skills`) or the agent's built-in role
 *    defaults (orchestrator defaults to `['*']`), so `skills_add` alone keeps
 *    defaults and appends, and `skills_remove` alone prunes from them.
 * 2. Explicit token removals apply to the working base first so
 *    `skills_remove: ['!name']` lifts an inherited exclusion before additions.
 * 3. Remaining `'!name'` exclusions and plain removals suppress additions of
 *    the same name (removal wins over addition).
 * 4. If the result contains `'*'`, a plain-name removal becomes an explicit
 *    `'!name'` exclusion so the wildcard does not re-grant it.
 *
 * Returns `undefined` when nothing is configured to resolve so the agent keeps
 * its default skill behavior.
 */
export function resolveEffectiveSkills(
  agentName: string,
  base: readonly string[] | undefined,
  add: readonly string[] | undefined,
  remove: readonly string[] | undefined,
  defaultSkills?: readonly string[],
): string[] | undefined {
  const addList = Array.isArray(add) ? normalizeListFilterEntries(add) : [];
  const removeList = Array.isArray(remove)
    ? normalizeListFilterEntries(remove)
    : [];
  if (base === undefined && addList.length === 0 && removeList.length === 0) {
    return undefined;
  }

  const workingBase =
    base ??
    defaultSkills ??
    (agentName === 'orchestrator'
      ? ['*']
      : getDefaultGrantedSkillNames(agentName));

  const removeSet = new Set(removeList);
  const baseAfterRemoval = normalizeListFilterEntries(workingBase).filter(
    (token) => !removeSet.has(token),
  );

  const excluded = new Set(
    baseAfterRemoval
      .filter((token) => token.startsWith('!'))
      .map((token) => token.slice(1)),
  );

  const list = [
    ...new Set([
      ...baseAfterRemoval,
      ...addList.filter((name) => !excluded.has(name) && !removeSet.has(name)),
    ]),
  ];

  if (list.includes('*')) {
    for (const name of new Set(removeList)) {
      if (name.startsWith('!')) {
        continue;
      }
      const exclusion = `!${name}`;
      if (!list.includes(exclusion)) {
        list.push(exclusion);
      }
    }
  }

  return list;
}

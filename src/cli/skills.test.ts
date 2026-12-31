import { describe, expect, it } from 'bun:test';
import { getSkillPermissionsForAgent, resolveEffectiveSkills } from './skills';

describe('skills permissions', () => {
  it('should allow all skills for orchestrator by default', () => {
    const permissions = getSkillPermissionsForAgent('orchestrator');
    expect(permissions['*']).toBe('allow');
  });

  it('should deny all skills for other agents by default', () => {
    const permissions = getSkillPermissionsForAgent('designer');
    expect(permissions['*']).toBe('deny');
  });

  it('should allow bundled skills for specific agents', () => {
    // Designer should only inherit the default non-orchestrator deny rule
    const designerPerms = getSkillPermissionsForAgent('designer');
    expect(Object.keys(designerPerms)).toEqual(['*']);

    // Oracle should have simplify allowed by default
    const oraclePerms = getSkillPermissionsForAgent('oracle');
    expect(oraclePerms.simplify).toBe('allow');

    const orchestratorPerms = getSkillPermissionsForAgent('orchestrator');
    expect(orchestratorPerms.clonedeps).toBe('allow');
    expect(orchestratorPerms.deepwork).toBe('allow');
    expect(orchestratorPerms['verification-planning']).toBe('allow');
    expect(orchestratorPerms.reflect).toBe('allow');
    expect(orchestratorPerms.worktrees).toBe('allow');
    expect(orchestratorPerms['oh-my-opencode-slim']).toBe('allow');
  });

  it('uses an explicit capability list without inheriting the role wildcard', () => {
    expect(getSkillPermissionsForAgent('orchestrator', [])).toEqual({
      '*': 'deny',
    });
    expect(getSkillPermissionsForAgent('designer', ['my-skill'])).toEqual({
      '*': 'deny',
      'my-skill': 'allow',
    });
  });

  it('allows a wildcard only when the capability list contains it', () => {
    expect(getSkillPermissionsForAgent('designer', ['*'])).toEqual({
      '*': 'allow',
    });
  });

  it('keeps exclusions authoritative for package capability lists', () => {
    expect(
      getSkillPermissionsForAgent('__marketplace__', ['*', '!simplify']),
    ).toEqual({ '*': 'allow', simplify: 'deny' });
    expect(
      getSkillPermissionsForAgent('__marketplace__', ['simplify', '!simplify']),
    ).toEqual({ '*': 'deny', simplify: 'deny' });
    expect(
      getSkillPermissionsForAgent('__marketplace__', ['!*', 'simplify']),
    ).toEqual({ '*': 'deny' });
    expect(
      getSkillPermissionsForAgent('__marketplace__', [' !simplify ', ' * ']),
    ).toEqual({ '*': 'allow', simplify: 'deny' });
  });

  it('records a skill named __proto__ as an own permission entry', () => {
    const granted = getSkillPermissionsForAgent('explorer', [
      '__proto__',
      'real-skill',
    ]);
    expect(Object.hasOwn(granted, '__proto__')).toBe(true);
    expect(granted['__proto__']).toBe('allow');
    expect(granted['real-skill']).toBe('allow');

    // The exclusion must land too: under a `*` grant, dropping it would
    // silently grant the very skill the config excluded.
    const excluded = getSkillPermissionsForAgent('explorer', [
      '*',
      '!__proto__',
    ]);
    expect(Object.hasOwn(excluded, '__proto__')).toBe(true);
    expect(excluded['__proto__']).toBe('deny');
    expect(excluded['*']).toBe('allow');
    // The record itself is not prototype-polluted.
    expect(Object.getPrototypeOf(excluded)).toBe(Object.prototype);
  });
});

describe('resolveEffectiveSkills', () => {
  it('returns undefined when no skill directives are configured', () => {
    expect(
      resolveEffectiveSkills('oracle', undefined, undefined, undefined),
    ).toBeUndefined();
  });

  it('adds and removes relative to defaults and custom manifest bases', () => {
    expect(
      resolveEffectiveSkills('oracle', undefined, ['extra'], undefined),
    ).toEqual(['simplify', 'extra']);
    expect(
      resolveEffectiveSkills('oracle', undefined, undefined, ['simplify']),
    ).toEqual([]);
    expect(
      resolveEffectiveSkills('arbiter', undefined, ['local-check'], undefined, [
        'review',
      ]),
    ).toEqual(['review', 'local-check']);
  });

  it('turns plain removals on wildcard lists into explicit exclusions and lets removals lift !exclusions', () => {
    expect(
      resolveEffectiveSkills('orchestrator', ['*'], undefined, ['deepwork']),
    ).toEqual(['*', '!deepwork']);
    expect(
      resolveEffectiveSkills(
        'orchestrator',
        ['*', '!deepwork'],
        ['deepwork'],
        ['!deepwork'],
      ),
    ).toEqual(['*', 'deepwork']);
    // Removal wins over addition when both name the same skill
    expect(resolveEffectiveSkills('fixer', [], ['a', 'b'], ['b'])).toEqual([
      'a',
    ]);
  });
});

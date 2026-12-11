import { describe, expect, it } from 'bun:test';
import { getSkillPermissionsForAgent } from './skills';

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

  it('should honor explicit skill list overrides', () => {
    // Override with empty list
    const emptyPerms = getSkillPermissionsForAgent('orchestrator', []);
    expect(emptyPerms['*']).toBe('deny');
    expect(Object.keys(emptyPerms).length).toBe(1);

    // Override with specific list
    const specificPerms = getSkillPermissionsForAgent('designer', [
      'my-skill',
      '!bad-skill',
    ]);
    expect(specificPerms['*']).toBe('deny');
    expect(specificPerms['my-skill']).toBe('allow');
    expect(specificPerms['bad-skill']).toBe('deny');
  });

  it('should honor wildcard in explicit list', () => {
    const wildcardPerms = getSkillPermissionsForAgent('designer', ['*']);
    expect(wildcardPerms['*']).toBe('allow');
  });

  it('exclusions win regardless of their position in the list', () => {
    // Regression: a single in-order pass let a later plain name
    // overwrite an earlier exclusion for the same skill.
    expect(
      getSkillPermissionsForAgent('oracle', ['!simplify', 'simplify']).simplify,
    ).toBe('deny');
    expect(
      getSkillPermissionsForAgent('oracle', ['simplify', '!simplify']).simplify,
    ).toBe('deny');
    expect(getSkillPermissionsForAgent('oracle', ['!*', '*'])['*']).toBe(
      'deny',
    );
    expect(getSkillPermissionsForAgent('oracle', ['*', '!*'])['*']).toBe(
      'deny',
    );
    // A named exclusion still carves out of a wildcard allow.
    const carved = getSkillPermissionsForAgent('oracle', ['!simplify', '*']);
    expect(carved['*']).toBe('allow');
    expect(carved.simplify).toBe('deny');
    // A wildcard exclusion blocks named grants too, in either order:
    // no named allow may survive for the last matching rule to grant.
    for (const list of [
      ['!*', 'simplify'],
      ['simplify', '!*'],
    ]) {
      const blocked = getSkillPermissionsForAgent('oracle', list);
      expect(blocked['*']).toBe('deny');
      expect(blocked.simplify).not.toBe('allow');
    }
  });
});

describe('getSkillPermissionsForAgent with malformed disabledSkillNames', () => {
  it('does not throw when disabledSkillNames is not an array', () => {
    expect(() =>
      getSkillPermissionsForAgent(
        'orchestrator',
        undefined,
        'not-an-array' as any,
      ),
    ).not.toThrow();
  });

  it('treats non-array disabledSkillNames as empty array', () => {
    const permsWithDisabled = getSkillPermissionsForAgent(
      'orchestrator',
      undefined,
      ['simplify'],
    );
    const permsWithMalformed = getSkillPermissionsForAgent(
      'orchestrator',
      undefined,
      'not-an-array' as any,
    );
    // When simplify is disabled, it should be explicitly denied
    expect(permsWithDisabled.simplify).toBe('deny');
    // When disabledSkillNames is malformed (treated as empty), simplify should be allowed
    expect(permsWithMalformed['*']).toBe('allow');
  });

  it('handles object as disabledSkillNames gracefully', () => {
    const perms = getSkillPermissionsForAgent('orchestrator', undefined, {
      invalid: 'object',
    } as any);
    expect(perms['*']).toBe('allow');
  });
});

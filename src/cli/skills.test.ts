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
  });
});

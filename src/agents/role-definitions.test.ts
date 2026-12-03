import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { SUPPORTED_SPECIALIST_ROLES } from '../config/agent-roles';
import { createDesignerAgent } from './designer';
import { createExplorerAgent } from './explorer';
import { createFixerAgent } from './fixer';
import { createObserverAgent } from './observer';
import { createOracleAgent } from './oracle';
import { ROLE_DEFINITIONS } from './role-definitions';
import { SPECIALIST_DESCRIPTIONS } from './role-descriptions';

const FACTORIES = {
  explorer: createExplorerAgent,
  oracle: createOracleAgent,
  designer: createDesignerAgent,
  fixer: createFixerAgent,
  observer: createObserverAgent,
} as const;

describe('specialist role definitions', () => {
  test('matches golden factory prompts and descriptions', () => {
    const outputs = SUPPORTED_SPECIALIST_ROLES.map((role) => {
      const agent = FACTORIES[role]('test/model');
      return {
        name: agent.name,
        description: agent.description,
        promptSha256: createHash('sha256')
          .update(agent.config.prompt)
          .digest('hex'),
      };
    });

    expect(outputs).toMatchSnapshot();
  });

  test('preserve baseline factory definitions', () => {
    expect(Object.keys(ROLE_DEFINITIONS)).toEqual([
      ...SUPPORTED_SPECIALIST_ROLES,
    ]);

    for (const role of SUPPORTED_SPECIALIST_ROLES) {
      const definition = ROLE_DEFINITIONS[role];
      const agent = FACTORIES[role]('test/model');
      expect(agent.name).toBe(role);
      expect(agent.description).toBe(definition.description);
      expect(agent.config.model).toBe('test/model');
      expect(agent.config.prompt).toBe(definition.prompt);
    }
  });

  test('preserves custom prompt precedence and append behavior', () => {
    const base = ROLE_DEFINITIONS.explorer.prompt;
    expect(createExplorerAgent('m', 'custom', 'append').config.prompt).toBe(
      'custom',
    );
    expect(createExplorerAgent('m', undefined, 'append').config.prompt).toBe(
      `${base}\n\nappend`,
    );
  });

  test('publishes shared routing guidance as native descriptions', () => {
    for (const role of SUPPORTED_SPECIALIST_ROLES) {
      expect(FACTORIES[role]('provider/model').description).toBe(
        SPECIALIST_DESCRIPTIONS[role],
      );
    }
    expect(SPECIALIST_DESCRIPTIONS.observer).toContain('full file path');
    expect(SPECIALIST_DESCRIPTIONS.oracle).toContain(
      'Not for routine verification',
    );
  });
  test('keeps behavioral steering while fixing local prompt inconsistencies', () => {
    const designerPrompt = ROLE_DEFINITIONS.designer.prompt;

    expect(designerPrompt).toContain('Craft and review cohesive UI/UX');
    expect(designerPrompt).toContain('balances visual impact with usability');
    expect(designerPrompt).toContain('Commit fully to distinctive visions');
    expect(designerPrompt).not.toContain('extraordinary creative work');
    expect(designerPrompt).toContain(
      'Prioritize visual excellence-code perfection comes second',
    );
    expect(designerPrompt).toContain('requested product language');
    expect(designerPrompt).not.toContain('regular english');
  });

  test('default prompts keep role and guardrails, not tool catalogs', () => {
    const explorerPrompt = ROLE_DEFINITIONS.explorer.prompt;
    expect(explorerPrompt).toContain('Navigate the codebase');
    expect(explorerPrompt).toContain('research external docs/libraries');
    expect(explorerPrompt).toContain('link official docs');
    expect(explorerPrompt).toContain('READ-ONLY: inspect and report');
    expect(ROLE_DEFINITIONS.oracle.prompt).toContain('Advise on architecture');
    expect(ROLE_DEFINITIONS.oracle.prompt).toContain(
      'Do not implement changes.',
    );
    expect(ROLE_DEFINITIONS.fixer.prompt).toContain(
      "Implement the Orchestrator's bounded specification",
    );
    expect(ROLE_DEFINITIONS.fixer.prompt).toContain('Do not research or plan.');
    expect(ROLE_DEFINITIONS.observer.prompt).toContain('never guess');
    expect(ROLE_DEFINITIONS.observer.prompt).toContain('never paraphrase');
    expect(explorerPrompt).not.toContain('**Tool selection**');
    for (const catalog of [
      'ast_grep_search',
      'context7',
      'gh_grep',
      'glob/grep/ast_grep_search',
      'cat/head/tail/sed/awk',
    ]) {
      expect(explorerPrompt).not.toContain(catalog);
    }

    for (const role of SUPPORTED_SPECIALIST_ROLES) {
      const prompt = ROLE_DEFINITIONS[role].prompt;
      expect(prompt.trim()).not.toBe('');
      expect(prompt).not.toMatch(/^You are\b/);
      expect(prompt).not.toContain('glob/grep/ast_grep_search');
      expect(prompt).not.toContain('cat/head/tail/sed/awk');
    }
  });
});

describe('nested-dispatch stance', () => {
  test('advisory roles scope task to observer-only with deny-first order', () => {
    for (const role of ['explorer', 'oracle', 'designer'] as const) {
      const def = FACTORIES[role]('provider/model');
      const task = (
        def.config.permission as Record<string, Record<string, string>>
      ).task;
      expect(task).toBeDefined();
      // Last-match evaluation: the '*' deny must precede the observer allow.
      expect(Object.keys(task)).toEqual(['*', 'observer']);
      expect(task['*']).toBe('deny');
      expect(task.observer).toBe('allow');
    }
  });

  test('fixer and observer deny nested dispatch entirely', () => {
    for (const role of ['fixer', 'observer'] as const) {
      const def = FACTORIES[role]('provider/model');
      const task = (
        def.config.permission as Record<string, Record<string, string>>
      ).task;
      expect(task).toEqual({ '*': 'deny' });
    }
  });
});

describe('observer read-only permissions', () => {
  test('grants inspection tools only and keeps the no-nested stance', () => {
    const def = createObserverAgent('provider/model');
    const permission = def.config.permission as Record<
      string,
      'allow' | 'ask' | 'deny' | Record<string, 'allow' | 'ask' | 'deny'>
    >;

    for (const tool of [
      'read',
      'glob',
      'grep',
      'lsp',
      'list',
      'codesearch',
      'ast_grep_search',
    ]) {
      expect(permission[tool]).toBe('allow');
    }
    for (const tool of [
      'bash',
      'edit',
      'write',
      'apply_patch',
      'ast_grep_replace',
      'question',
    ]) {
      expect(permission[tool]).toBe('deny');
    }
    // Unlisted tools stay unavailable, and the read-only spread's
    // `task: 'deny'` yields to the role's nested-dispatch stance.
    expect(permission['*']).toBe('deny');
    expect(permission.task).toEqual({ '*': 'deny' });
  });
});

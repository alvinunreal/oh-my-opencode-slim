import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginConfig } from '../config';
import { CouncilConfigSchema } from '../config';
import { RuntimeConfig } from '../config/runtime';
import { createAgents, getAgentConfigsFromDefinitions } from './index';
import {
  buildOrchestratorPrompt,
  createOrchestratorAgent,
} from './orchestrator';
import { SPECIALIST_DESCRIPTIONS } from './role-descriptions';

const DIRECTORY = 'runtime-test-orchestrator-native-catalog';
function agentsFor(config: PluginConfig = {}) {
  RuntimeConfig.reset(DIRECTORY);
  const runtime = RuntimeConfig.init(DIRECTORY, config);
  return { runtime, agents: createAgents(runtime) };
}

afterEach(() => RuntimeConfig.reset(DIRECTORY));

function promptOf(config: PluginConfig = {}): string {
  return agentsFor(config).agents.find((agent) => agent.name === 'orchestrator')
    ?.config.prompt as string;
}

describe('orchestrator prompt', () => {
  test('keeps coordination policy without a second agent catalog', () => {
    const prompt = buildOrchestratorPrompt();
    for (const policy of [
      'Orchestrator plans, delegates, monitors, reconciles and verifies',
      'context-heavy docs',
      'disjoint',
      'Name a verifier (you or a specialist)',
      'Separate investigation from review',
      'reviewer even for read-only work',
      'You own final acceptance',
      '<user_request>',
      'commands, exit statuses',
      'Summaries are claims, not evidence',
      'same child',
      'routine user replies and progress updates brief',
      'Delegation briefs are exempt',
      'check results against the full request',
      'Make the final answer stand alone',
      'even if reported earlier',
    ]) {
      expect(prompt).toContain(policy);
    }
    for (const duplicate of [
      '<Agents>',
      'Skills:',
      'Available subagents:',
      '@explorer',
      '@fixer',
      'completion notifications resume you',
      '`subagent`',
      'task_id',
      'task_message',
      'task_revive',
    ]) {
      expect(prompt).not.toContain(duplicate);
    }
  });

  test('renders deterministic bytes', () => {
    const first = buildOrchestratorPrompt();
    expect(buildOrchestratorPrompt()).toBe(first);
    expect(first).toMatchSnapshot();
  });

  test('manual user steps remain tool-neutral', () => {
    const prompt = buildOrchestratorPrompt();
    expect(prompt).toContain('external manual step, give concrete');
    expect(prompt).toContain('instructions, then ask and end the turn.');
    expect(prompt).not.toContain('wait_for_user');
    expect(prompt).not.toContain('`question`');
  });

  test('custom replacements and append text are unchanged', () => {
    expect(
      createOrchestratorAgent(undefined, 'custom', 'extra').config.prompt,
    ).toBe('custom\n\nextra');
    expect(createOrchestratorAgent().config.prompt).toBe(
      buildOrchestratorPrompt(),
    );
  });
});

describe('native agent catalog ownership', () => {
  test('ordinary roster changes do not alter the coordinator prompt', () => {
    const expected = buildOrchestratorPrompt();
    for (const config of [
      {},
      { backgroundJobs: { mode: 'off' } },
      { disabled_agents: ['explorer', 'oracle', 'designer', 'fixer'] },
      { agents: { fixer: { model: 'provider/fixer' } } },
    ] satisfies PluginConfig[]) {
      expect(promptOf(config)).toBe(expected);
    }
  });

  test('native descriptions carry routing criteria and permission maps stay authored', () => {
    const { agents } = agentsFor({
      disabled_agents: [],
      agents: {
        oracle: { displayName: 'Advisor' },
      },
    });
    const config = getAgentConfigsFromDefinitions(agents);
    expect(config.Advisor.description).toBe(SPECIALIST_DESCRIPTIONS.oracle);
    // The role's authored nested-dispatch stance survives the native catalog.
    const permissions = config.oracle.permission as {
      task: Record<string, string>;
    };
    expect(Object.entries(permissions.task)).toEqual([
      ['*', 'deny'],
      ['observer', 'allow'],
    ]);
    expect(config.orchestrator.prompt).not.toContain('<Agents>');
    expect(config.orchestrator.prompt).not.toContain('@Advisor');
  });

  test('skill authorization no longer needs a second routing projection', () => {
    const { agents } = agentsFor({});
    const fixer = agents.find((agent) => agent.name === 'fixer');
    // Skill authorization is the role's authored native permission map; the
    // coordinator prompt carries no second projection of it.
    const permission = fixer?.config.permission as
      | { skill: Record<string, string> }
      | undefined;
    expect(permission?.skill['*']).toBe('deny');
    expect(
      agents.find((agent) => agent.name === 'orchestrator')?.config.prompt,
    ).not.toContain('Skills:');
  });

  test.each([false, true])(
    'hidden Council seats add no static prompt bytes (injection disabled: %s)',
    (injectionDisabled) => {
      const { agents } = agentsFor({
        backgroundJobs: { mode: 'off' },
        disabled_agents: ['explorer', 'oracle', 'designer', 'fixer'],
        disabled_hooks: injectionDisabled ? ['council-inject'] : [],
        council: CouncilConfigSchema.parse({
          presets: { default: { alpha: { model: 'test/seat' } } },
        }),
      });
      const config = getAgentConfigsFromDefinitions(agents);
      expect(config.orchestrator.prompt).toBe(buildOrchestratorPrompt());
      expect(config['councillor-alpha']).toMatchObject({
        mode: 'subagent',
        hidden: true,
      });
      expect(config.observer.description).toBe(
        SPECIALIST_DESCRIPTIONS.observer,
      );
    },
  );
});

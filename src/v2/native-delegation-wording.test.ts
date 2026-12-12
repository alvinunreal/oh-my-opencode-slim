/**
 * Native delegation vocabulary belongs to host tool descriptions. Generated
 * role prompts keep workflow policy without repeating tool names, argument
 * syntax, or model-selection mechanics.
 */

import { describe, expect, test } from 'bun:test';
import { createAgents } from '../agents';
import { buildOrchestratorPrompt } from '../agents/orchestrator';
import type { PluginConfig } from '../config';
import { CouncilConfigSchema } from '../config';
import { RuntimeConfig } from '../config/runtime';
import { delegationWording } from './delegation';

const TEST_DIRECTORY = 'runtime-test-native-delegation-wording';

function runtimeFor(config: PluginConfig | undefined = {}) {
  RuntimeConfig.reset(TEST_DIRECTORY);
  RuntimeConfig.init(TEST_DIRECTORY, config ?? {});
  return RuntimeConfig.get(TEST_DIRECTORY);
}

function councilConfig() {
  return CouncilConfigSchema.parse({
    presets: { default: { alpha: { model: 'test/councillor' } } },
  });
}

function orchestratorPromptFor(hostFlavor?: string): string {
  const agents = createAgents(
    runtimeFor({
      council: councilConfig(),
      disabled_agents: [],
    }),
    { hostFlavor },
  );
  const orchestrator = agents.find((a) => a.name === 'orchestrator');
  return orchestrator?.config.prompt as string;
}

describe('delegationWording', () => {
  test("v2 → { tool: 'subagent', agentParam: 'agent', resumeParam: 'sessionID' }", () => {
    expect(delegationWording()).toEqual({
      tool: 'subagent',
      agentParam: 'agent',
      resumeParam: 'sessionID',
    });
  });
});

describe('buildOrchestratorPrompt delegation vocabulary', () => {
  test('v2 leaves completion mechanics to native tool descriptions', () => {
    const prompt = buildOrchestratorPrompt();

    expect(prompt).not.toContain('completion notifications resume you');
    expect(prompt).not.toContain('wake scheduler resume you');
    expect(prompt).not.toContain('`subagent` calls in one message');
    expect(prompt).not.toContain('subagent_type');
    expect(prompt).not.toContain('task(');
    expect(prompt).not.toContain('task_id');
  });

  test('the default prompt does not repeat host completion guidance', () => {
    const prompt = buildOrchestratorPrompt();

    expect(prompt).not.toContain('completion notifications resume you');
    expect(prompt).not.toContain('`task` calls in one message');
    expect(prompt).not.toContain('subagent(');
  });
});

describe('createAgents native delegation vocabulary', () => {
  test('v2 does not adopt the v1 task_revive-first rule', () => {
    const v2 = orchestratorPromptFor('v2');

    expect(v2).not.toContain('task_result');
    expect(v2).not.toContain('task_revive');
    expect(v2).not.toContain(
      'Only sessions listed under Reusable Sessions may be resumed with `subagent()`.',
    );
    expect(v2).not.toContain('task_revive(task_id:');
    expect(v2).not.toContain('task_id');
    expect(v2).not.toContain('task(');
  });
});

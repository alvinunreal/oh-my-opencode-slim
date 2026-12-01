/**
 * Native delegation vocabulary belongs to host tool descriptions. Generated
 * role prompts keep the workflow and council roster without repeating tool
 * names, argument syntax, or model-selection mechanics.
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

/** v2.0.5+ model-param guidance, appended at the two `vocab.tool` prompt
 * sites (orchestrator base prompt + council block) when the host's
 * subagent tool supports the optional `model` parameter. */
const MODEL_PARAM_SENTENCE = ` The subagent tool also accepts an optional \`model\` argument ("providerID/modelID"). Only set it when the user explicitly asks for a specific model or variant; never guess the ID — look it up with the models tool first, filtering to your own provider.`;

describe('createAgents council seat pointer vocabulary', () => {
  test('v2 hostFlavor emits a roster-only seat pointer, not the full procedure', () => {
    const prompt = orchestratorPromptFor('v2');

    // The static pointer lists seats. The first explicit Council request
    // supplies the full procedure through the message hook.
    expect(prompt).toContain('## Council');
    expect(prompt).toContain('Seats: councillor-alpha');
    expect(prompt).not.toContain('dispatch via subagent()');
    expect(prompt).not.toContain('## Council Mode');
    expect(prompt).not.toContain('in PARALLEL');
    expect(prompt).not.toContain('models tool');
    expect(prompt).not.toContain('subagent_type');
    expect(prompt).not.toContain('task(');
  });

  test('v1 (no hostFlavor) keeps a roster-only seat pointer', () => {
    const prompt = orchestratorPromptFor();

    expect(prompt).toContain('## Council');
    expect(prompt).toContain('Seats: councillor-alpha');
    expect(prompt).not.toContain('dispatch via task()');
    expect(prompt).not.toContain('## Council Mode');
    expect(prompt).not.toContain('subagent(');
    expect(prompt).not.toContain(MODEL_PARAM_SENTENCE);
    expect(prompt).not.toContain('models tool');
  });

  test('disabling procedure injection adds no standing manual hint', () => {
    const agents = createAgents(
      runtimeFor({
        council: councilConfig(),
        disabled_agents: [],
        disabled_hooks: ['council-inject'],
      }),
      { hostFlavor: 'v2' },
    );
    expect(agents.find((a) => a.name === 'orchestrator')?.config.prompt).toBe(
      orchestratorPromptFor('v2'),
    );
  });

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

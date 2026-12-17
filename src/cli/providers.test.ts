/// <reference types="bun-types" />

import { describe, expect, test } from 'bun:test';
import { generateLiteConfig, MODEL_MAPPINGS } from './providers';

describe('providers', () => {
  test('MODEL_MAPPINGS includes supported providers', () => {
    const keys = Object.keys(MODEL_MAPPINGS);
    expect(keys.sort()).toEqual(['openai', 'opencode-go']);
  });

  test('generateLiteConfig defaults to openai and includes generated presets', () => {
    const config = generateLiteConfig({
      reset: false,
    });

    expect(config.$schema).toBe(
      'https://unpkg.com/oh-my-opencode-slim@latest/oh-my-opencode-slim.schema.json',
    );
    expect(config.preset).toBe('openai');
    expect(config.disabled_agents).toBeUndefined();
    expect((config.presets as any)['opencode-go']).toBeDefined();
    expect((config.presets as any)['opencode-go'].observer.model).toBe(
      'opencode-go/mimo-v2.5',
    );
    const agents = (config.presets as any).openai;
    expect(agents).toBeDefined();
    expect(agents.orchestrator.model).toBe('openai/gpt-6.1-sol');
    expect(agents.orchestrator.variant).toBe('medium');
    expect(agents.fixer.model).toBe('openai/gpt-6.1-sol');
    expect(agents.fixer.variant).toBe('low');
  });

  test('preserves exact OpenAI model and variant mappings', () => {
    const config = generateLiteConfig({
      reset: false,
    });

    const agents = (config.presets as any).openai;
    const expected = {
      orchestrator: { model: 'openai/gpt-6.1-sol', variant: 'medium' },
      oracle: { model: 'openai/gpt-6.1-sol', variant: 'high' },
      explorer: { model: 'openai/gpt-6-luna', variant: 'low' },
      designer: { model: 'openai/gpt-6-luna', variant: 'medium' },
      fixer: { model: 'openai/gpt-6.1-sol', variant: 'low' },
    } as const;

    expect(MODEL_MAPPINGS.openai).toEqual(expected);
    expect(agents).toMatchObject(expected);
  });

  test('generateLiteConfig can set opencode-go as active preset', () => {
    const config = generateLiteConfig({
      preset: 'opencode-go',
      reset: false,
    });

    expect(config.preset).toBe('opencode-go');
    expect(config.disabled_agents).toEqual([]);
    expect((config.presets as any).openai).toBeDefined();
    const agents = (config.presets as any)['opencode-go'];
    expect(agents).toBeDefined();
    expect(agents).toMatchObject({
      orchestrator: { model: 'opencode-go/minimax-m3', variant: 'thinking' },
      oracle: { model: 'opencode-go/qwen3.8-max', variant: 'xhigh' },
      explorer: {
        model: 'opencode-go/deepseek-v4.1-flash',
        variant: 'high',
      },
      designer: { model: 'opencode-go/kimi-k2.7-code' },
      fixer: { model: 'opencode-go/deepseek-v4.1-flash', variant: 'high' },
      observer: { model: 'opencode-go/mimo-v2.5' },
    });
    expect(agents.council).toBeUndefined();
    expect(agents.designer.variant).toBeUndefined();
    expect(agents.observer.variant).toBeUndefined();
  });

  test('generateLiteConfig rejects unsupported preset', () => {
    expect(() =>
      generateLiteConfig({
        preset: 'not-real',
        reset: false,
      }),
    ).toThrow('Unsupported preset "not-real"');
  });

  test('generateLiteConfig rejects non-generated model mappings as active presets', () => {
    expect(() =>
      generateLiteConfig({
        preset: 'kimi',
        reset: false,
      }),
    ).toThrow('Unsupported preset "kimi"');
  });

  test('generateLiteConfig rejects inherited property names as presets', () => {
    expect(() =>
      generateLiteConfig({
        preset: 'toString',
        reset: false,
      }),
    ).toThrow('Unsupported preset "toString"');
  });

  test('generateLiteConfig omits companion config', () => {
    const config = generateLiteConfig({
      reset: false,
    });
    expect(config.companion).toBeUndefined();
  });

  test('generated presets carry only model and variant per agent', () => {
    const config = generateLiteConfig({
      reset: false,
    });

    const presets = config.presets as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    expect(Object.keys(presets).sort()).toEqual(['openai', 'opencode-go']);
    for (const preset of Object.values(presets)) {
      for (const agent of Object.values(preset)) {
        expect(Object.keys(agent).sort()).toEqual(['model', 'variant']);
        expect(agent.skills).toBeUndefined();
        expect(agent.mcps).toBeUndefined();
      }
    }
    expect(presets.openai.orchestrator).toEqual({
      model: 'openai/gpt-6.1-sol',
      variant: 'medium',
    });
    expect(presets['opencode-go'].designer).toEqual({
      model: 'opencode-go/kimi-k2.7-code',
      variant: undefined,
    });
  });
});

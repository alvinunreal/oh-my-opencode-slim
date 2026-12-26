import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  doctor,
  formatJsonDoctorResult,
  parseDoctorArgs,
  runDoctorCheck,
} from './doctor';

describe('parseDoctorArgs', () => {
  test('no args returns empty', () => {
    const result = parseDoctorArgs([]);
    expect(result).toEqual({});
  });

  test('--json sets json flag', () => {
    const result = parseDoctorArgs(['--json']);
    expect(result.json).toBe(true);
  });

  test('--help sets help flag', () => {
    const result = parseDoctorArgs(['--help']);
    expect(result).toEqual({ help: true });
  });

  test('unknown option returns error', () => {
    const result = parseDoctorArgs(['--project']);
    expect(result.error).toBe('Unknown doctor option: --project');
  });

  test('multiple unknown options keeps first error', () => {
    const result = parseDoctorArgs(['--bad1', '--json', '--bad2']);
    expect(result).toEqual({
      json: true,
      error: 'Unknown doctor option: --bad1',
    });
  });

  test('positional arg returns error', () => {
    const result = parseDoctorArgs(['/my/project']);
    expect(result.error).toBe('Unknown doctor option: /my/project');
  });
});

describe('runDoctorCheck', () => {
  let tempDir: string;
  let originalCwd: string;
  let originalEnv: typeof process.env;

  function setupTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-test-'));
    return dir;
  }

  beforeEach(() => {
    tempDir = setupTempDir();
    originalCwd = process.cwd();
    originalEnv = { ...process.env };
    delete process.env.OPENCODE_CONFIG_DIR;
    delete process.env.OH_MY_OPENCODE_SLIM_PRESET;
    process.env.XDG_CONFIG_HOME = path.join(tempDir, 'user-config');
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
  });

  test('no config files returns ok', () => {
    const projectDir = path.join(tempDir, 'project');
    fs.mkdirSync(projectDir, { recursive: true });

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(true);
    expect(result.configs).toHaveLength(2);
    expect(result.configs[0].scope).toBe('user');
    expect(result.configs[0].exists).toBe(false);
    expect(result.configs[1].scope).toBe('project');
    expect(result.configs[1].exists).toBe(false);
    expect(result.presetCheck).toBeUndefined();
  });

  test('reports a retired v2 setting in an inherited file even when a closer file selects native mode', () => {
    const project = path.join(tempDir, 'workspace', 'repo');
    const oldConfig = path.join(
      tempDir,
      'workspace',
      '.opencode',
      'oh-my-opencode-slim.json',
    );
    const newConfig = path.join(
      project,
      '.opencode',
      'oh-my-opencode-slim.json',
    );
    for (const file of [oldConfig, newConfig])
      fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      oldConfig,
      '{"backgroundJobs":{"concurrency":{"providerConcurrency":{"openai":2}}}}',
    );
    fs.writeFileSync(newConfig, '{"backgroundJobs":{"mode":"native"}}');

    const result = runDoctorCheck(project);
    expect(result.ok).toBe(false);
    expect(result.configs).toContainEqual(
      expect.objectContaining({
        path: oldConfig,
        ok: false,
        error: {
          kind: 'unsupported-host',
          message: expect.stringContaining(
            'backgroundJobs.concurrency.providerConcurrency.openai',
          ),
        },
      }),
    );
  });

  test('removed fallback keys name the invalid layer without hiding valid disables', () => {
    const ancestor = path.join(tempDir, 'workspace');
    const project = path.join(ancestor, 'repo');
    const userFile = path.join(
      tempDir,
      'user-config',
      'opencode',
      'oh-my-opencode-slim.json',
    );
    const ancestorFile = path.join(
      ancestor,
      '.opencode',
      'oh-my-opencode-slim.json',
    );
    const projectFile = path.join(
      project,
      '.opencode',
      'oh-my-opencode-slim.json',
    );
    for (const file of [userFile, ancestorFile, projectFile]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
    }
    fs.writeFileSync(
      projectFile,
      JSON.stringify({
        backgroundJobs: { mode: 'off' },
        disabled_hooks: ['foreground-fallback'],
      }),
    );
    for (const invalidFile of [userFile, ancestorFile]) {
      for (const [key, value] of [
        ['continuationPolicy', 'retry-primary'],
        ['initialRetryDelayMs', 0],
      ] as const) {
        fs.writeFileSync(
          invalidFile,
          JSON.stringify({
            fallback: { [key]: value },
            disabled_tools: ['webfetch'],
          }),
        );
        const result = runDoctorCheck(project);
        expect(result.ok).toBe(false);
        expect(
          JSON.parse(formatJsonDoctorResult(result)).configs,
        ).toContainEqual(
          expect.objectContaining({
            path: invalidFile,
            ok: false,
            error: {
              kind: 'unsupported-host',
              message: expect.stringContaining(`fallback.${key}`),
            },
          }),
        );
        const invalid = result.configs.find(
          (config) => config.path === invalidFile,
        );
        expect(invalid?.error?.message).toContain('then run /reload');
        expect(invalid?.config).toBeUndefined();
        const valid = result.configs.find(
          (config) => config.path === projectFile,
        );
        expect(valid?.ok).toBe(true);
        expect(valid?.config).toMatchObject({
          backgroundJobs: { mode: 'off' },
          disabled_hooks: ['foreground-fallback'],
        });
        fs.writeFileSync(invalidFile, '{}');
      }
    }
  });

  test('reports the retired allowlist with its file and native replacement', () => {
    const configDir = path.join(tempDir, 'project', '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    const file = path.join(configDir, 'oh-my-opencode-slim.json');
    fs.writeFileSync(
      file,
      '{"agents":{"orchestrator":{"subagents":["fixer"]}}}',
    );
    const result = runDoctorCheck(path.dirname(configDir));
    expect(result.ok).toBe(false);
    expect(result.configs).toContainEqual(
      expect.objectContaining({
        path: file,
        ok: false,
        error: {
          kind: 'unsupported-host',
          message: expect.stringContaining('agents.orchestrator.subagents'),
        },
      }),
    );
    expect(formatJsonDoctorResult(result)).toContain('opencode.json[c]');
  });

  test('checks all inherited layers and resolves presets across them', () => {
    const workspace = path.join(tempDir, 'workspace');
    const projectDir = path.join(workspace, 'repo');
    const nested = path.join(projectDir, 'packages', 'backend');
    fs.mkdirSync(nested, { recursive: true });
    const configs = [
      { directory: workspace, config: { presets: { shared: {} } } },
      { directory: projectDir, config: { preset: 'shared' } },
    ];
    const configPaths = configs.map(({ directory, config }) => {
      const configDir = path.join(directory, '.opencode');
      fs.mkdirSync(configDir);
      const filename = path.join(configDir, 'oh-my-opencode-slim.json');
      fs.writeFileSync(filename, JSON.stringify(config));
      return filename;
    });

    const result = runDoctorCheck(nested);
    expect(result.ok).toBe(true);
    expect(result.configs.slice(1).map((config) => config.path)).toEqual(
      configPaths,
    );
    expect(result.presetCheck).toEqual({ preset: 'shared', ok: true });

    fs.writeFileSync(configPaths[0], '{ invalid');
    const invalid = runDoctorCheck(nested);
    expect(invalid.ok).toBe(false);
    expect(invalid.configs[1].error?.kind).toBe('invalid-json');
    expect(invalid.configs[2].ok).toBe(true);
  });

  test('finds ancestor configuration above a git root on v2', () => {
    const bin = path.join(tempDir, 'bin');
    const ancestor = path.join(tempDir, 'workspace');
    const project = path.join(ancestor, 'repo');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(
      path.join(bin, 'opencode'),
      '#!/bin/sh\necho opencode v2.2.4\n',
      { mode: 0o755 },
    );
    process.env.PATH = `${bin}:/usr/bin:/bin`;
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    fs.mkdirSync(path.join(ancestor, '.opencode'), { recursive: true });
    fs.writeFileSync(
      path.join(ancestor, '.opencode', 'oh-my-opencode-slim.json'),
      '{"preset":"missing"}',
    );
    expect(runDoctorCheck(project).presetCheck?.error?.kind).toBe(
      'missing-preset',
    );
  });

  test('v2 reports an invalid explicit mode instead of silently enabling native controls', () => {
    const bin = path.join(tempDir, 'bin');
    const project = path.join(tempDir, 'project');
    const configDir = path.join(project, '.opencode');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(
      path.join(bin, 'opencode'),
      '#!/bin/sh\necho opencode v2.3.2\n',
      { mode: 0o755 },
    );
    process.env.PATH = `${bin}:/usr/bin:/bin`;
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({ backgroundJobs: { mode: 'of' } }),
    );
    const result = runDoctorCheck(project);
    expect(result.ok).toBe(false);
    expect(
      result.configs.find((config) => config.scope === 'project')?.error
        ?.message,
    ).toContain('Invalid backgroundJobs.mode');
  });

  test('interpolates environment values before validating presets', () => {
    const configDir = path.join(tempDir, 'project', '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    process.env.REVIEW_PRESET = 'work';
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      '{"preset":"{env:REVIEW_PRESET}","presets":{"work":{}}}',
    );
    expect(runDoctorCheck(path.dirname(configDir)).presetCheck).toEqual({
      preset: 'work',
      ok: true,
    });
  });

  test('env values with quotes, backslashes, and newlines are not invalid JSON', () => {
    const configDir = path.join(tempDir, 'project', '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    process.env.REVIEW_PROMPT = 'say "hi" from C:\\work\\proj\nsecond line';
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      '{"agents":{"oracle":{"prompt":"{env:REVIEW_PROMPT}"}}}',
    );
    const result = runDoctorCheck(path.dirname(configDir));
    expect(result.ok).toBe(true);
    const project = result.configs.find((config) => config.scope === 'project');
    expect(project?.config?.agents?.oracle?.prompt).toBe(
      process.env.REVIEW_PROMPT,
    );
  });

  test('reports invalid preset inheritance', () => {
    const configDir = path.join(tempDir, 'project', '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      '{"preset":"work","presets":{"work":{"extends":"absent"}}}',
    );
    const result = runDoctorCheck(path.dirname(configDir));
    expect(result.ok).toBe(false);
    expect(result.presetCheck?.error?.message).toContain('absent');
  });

  test('valid project config returns ok', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.jsonc'),
      `{
        // JSONC comments are supported.
        "agents": {
          "oracle": { "model": "test/model" },
        },
      }`,
    );

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(true);
    expect(result.configs[1].ok).toBe(true);
    expect(result.configs[1].path).toContain('.jsonc');
  });

  test('string disabled_agents normalizes instead of failing schema validation', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        disabled_agents: 'explorer',
        agents: { oracle: { model: 'test/model' } },
      }),
    );

    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = runDoctorCheck(projectDir);
      expect(formatJsonDoctorResult(result)).toContain(
        'should be an array; normalized',
      );

      // The string is normalized (matching the loader), so the config is
      // valid rather than a false invalid-schema diagnosis
      expect(result.ok).toBe(true);
      expect(result.configs[1].ok).toBe(true);
      expect(result.configs[1].error).toBeUndefined();
      expect(result.configs[1].config?.disabled_agents).toEqual(['explorer']);
      expect(result.configs[1].config?.agents?.oracle?.model).toBe(
        'test/model',
      );

      expect(result.configs[1].warnings?.[0]).toContain(
        'should be an array; normalized',
      );
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('string retired disabled_hooks value reports the removal diagnostic', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        disabled_hooks: 'auto-update-checker',
        disabled_tools: ['webfetch'],
        agents: { oracle: { model: 'test/model' } },
      }),
    );

    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = runDoctorCheck(projectDir);

      // The supported string shape reaches the removal strip, so the config
      // stays valid and gets the canonical-switch diagnostic, not a typo.
      expect(result.ok).toBe(true);
      expect(result.configs[1].ok).toBe(true);
      expect(result.configs[1].error).toBeUndefined();
      expect(formatJsonDoctorResult(result)).toContain('use autoUpdate: false');
      expect(result.configs[1].warnings).toHaveLength(1);
      expect(result.configs[1].warnings?.[0]).toContain('was removed');
      expect(result.configs[1].warnings?.[0]).toContain(
        'use autoUpdate: false',
      );
      expect(result.configs[1].warnings?.[0]).not.toContain('Valid values');

      const config = result.configs[1].config;
      expect(Object.hasOwn(config ?? {}, 'disabled_hooks')).toBe(false);
      expect(Object.hasOwn(config ?? {}, 'autoUpdate')).toBe(false);
      expect(config?.disabled_tools).toEqual(['webfetch']);
      expect(config?.agents?.oracle?.model).toBe('test/model');
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('array disabled_tools config passes unchanged', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        disabled_tools: ['webfetch'],
        agents: { oracle: { model: 'test/model' } },
      }),
    );

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(true);
    expect(result.configs[1].ok).toBe(true);
    expect(result.configs[1].error).toBeUndefined();
    expect(result.configs[1].config?.disabled_tools).toEqual(['webfetch']);
  });

  test('config with UTF-8 BOM is accepted as valid', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      `\uFEFF${JSON.stringify({
        agents: { oracle: { model: 'test/model' } },
      })}`,
    );

    const result = runDoctorCheck(projectDir);

    // The BOM is stripped before parsing, so the config is valid rather
    // than a false invalid-json diagnosis
    expect(result.ok).toBe(true);
    expect(result.configs[1].ok).toBe(true);
    expect(result.configs[1].error).toBeUndefined();
    expect(result.configs[1].config?.agents?.oracle?.model).toBe('test/model');
  });

  test('invalid JSON returns not ok with invalid-json error', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      '{ invalid json }',
    );

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(false);
    expect(result.configs[1].ok).toBe(false);
    expect(result.configs[1].error?.kind).toBe('invalid-json');
    expect(result.presetCheck).toBeUndefined();
  });

  test('config deleted after discovery returns read error with path', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    const configPath = path.join(configDir, 'oh-my-opencode-slim.json');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(configPath, '{}');

    const statSpy = spyOn(fs, 'statSync').mockImplementation(() => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    });

    try {
      const result = runDoctorCheck(projectDir);

      expect(result.ok).toBe(false);
      expect(result.configs[1].path).toBe(configPath);
      expect(result.configs[1].exists).toBe(false);
      expect(result.configs[1].ok).toBe(false);
      expect(result.configs[1].error?.kind).toBe('read-error');
      expect(result.configs[1].error?.message).toBe(
        'File was not found while reading',
      );
    } finally {
      statSpy.mockRestore();
    }
  });

  test('invalid schema returns not ok with schema issues', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    // temperature must be 0-2
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({ agents: { oracle: { temperature: 99 } } }),
    );

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(false);
    expect(result.configs[1].ok).toBe(false);
    expect(result.configs[1].error?.kind).toBe('invalid-schema');
    expect(result.configs[1].error?.issues).toBeDefined();
    expect(result.configs[1].error?.issues[0].path).toContain('temperature');
  });

  test('multiple schema errors includes relevant paths', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        agents: { oracle: { temperature: 99 } },
        multiplexer: { type: 'unknown' },
      }),
    );

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(false);
    expect(result.configs[1].error?.kind).toBe('invalid-schema');
    const issuePaths = result.configs[1].error?.issues?.map((i) =>
      i.path.join('.'),
    );
    expect(issuePaths).toContain('agents.oracle.temperature');
    expect(issuePaths).toContain('multiplexer.type');
    // The sanitizer keeps the invalid value out of the main parse, so the
    // diagnostic must appear exactly once.
    expect(issuePaths?.filter((p) => p === 'multiplexer.type')).toHaveLength(1);
  });

  test('multiplexer-only schema error is reported instead of being sanitized away', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        agents: { oracle: { model: 'test/model' } },
        multiplexer: { type: 'unknown' },
      }),
    );

    const result = runDoctorCheck(projectDir);

    // The main parse succeeds thanks to runtime sanitization, but doctor
    // must still fail the config and name the offending path.
    expect(result.ok).toBe(false);
    expect(result.configs[1].ok).toBe(false);
    expect(result.configs[1].error?.kind).toBe('invalid-schema');
    const issuePaths = result.configs[1].error?.issues?.map((i) =>
      i.path.join('.'),
    );
    expect(issuePaths).toContain('multiplexer.type');
    expect(issuePaths?.filter((p) => p === 'multiplexer.type')).toHaveLength(1);
  });

  test('valid multiplexer config returns ok', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        multiplexer: { type: 'tmux', layout: 'tiled', main_pane_size: 40 },
      }),
    );

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(true);
    expect(result.configs[1].ok).toBe(true);
    expect(result.configs[1].error).toBeUndefined();
    expect(result.configs[1].config?.multiplexer).toEqual({
      type: 'tmux',
      layout: 'tiled',
      main_pane_size: 40,
      equalize_panes: true,
      agents: ['*'],
    });
  });

  test('non-object multiplexer block is surfaced instead of being skipped', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({ multiplexer: 'tmux' }),
    );

    const result = runDoctorCheck(projectDir);

    // Runtime sanitization rewrites this to `type: "none"`; doctor must still
    // fail the config and name the block so disabled panes are explainable.
    expect(result.ok).toBe(false);
    expect(result.configs[1].ok).toBe(false);
    expect(result.configs[1].error?.kind).toBe('invalid-schema');
    const issuePaths = result.configs[1].error?.issues?.map((i) =>
      i.path.join('.'),
    );
    expect(issuePaths).toContain('multiplexer');
  });

  test('empty config file returns invalid-json error', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'oh-my-opencode-slim.json'), '');

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(false);
    expect(result.configs[1].error?.kind).toBe('invalid-json');
    expect(result.configs[1].error?.message).toContain('Empty file');
  });

  test('invalid user config skips preset check', () => {
    const userOpencodeDir = path.join(tempDir, 'user-config', 'opencode');
    fs.mkdirSync(userOpencodeDir, { recursive: true });
    fs.writeFileSync(
      path.join(userOpencodeDir, 'oh-my-opencode-slim.json'),
      '{ invalid }',
    );

    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        preset: 'mypreset',
        presets: { mypreset: { oracle: { model: 'test/model' } } },
      }),
    );

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(false);
    expect(result.configs[0].ok).toBe(false);
    expect(result.presetCheck).toBeUndefined();
  });

  test('preset check passes with valid preset', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        preset: 'mypreset',
        presets: { mypreset: { oracle: { model: 'test/model' } } },
      }),
    );

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(true);
    expect(result.presetCheck).toEqual({ preset: 'mypreset', ok: true });
  });

  test('preset check fails for missing preset', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        preset: 'nonexistent',
        presets: { other: {} },
      }),
    );

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(false);
    expect(result.presetCheck?.ok).toBe(false);
    expect(result.presetCheck?.error?.kind).toBe('missing-preset');
  });

  test('env preset overrides config preset', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        preset: 'config-preset',
        presets: {
          'config-preset': { oracle: { model: 'config/model' } },
          'env-preset': { oracle: { model: 'env/model' } },
        },
      }),
    );

    process.env.OH_MY_OPENCODE_SLIM_PRESET = 'env-preset';

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(true);
    expect(result.presetCheck?.preset).toBe('env-preset');
    expect(result.presetCheck?.ok).toBe(true);
  });

  test('project config overrides user config with merge', () => {
    const userOpencodeDir = path.join(tempDir, 'user-config', 'opencode');
    fs.mkdirSync(userOpencodeDir, { recursive: true });
    fs.writeFileSync(
      path.join(userOpencodeDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        agents: { oracle: { temperature: 0.5 } },
        presets: {
          'test-preset': {
            oracle: { model: 'user/model' },
            explorer: { model: 'user/explorer' },
          },
        },
      }),
    );

    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        preset: 'test-preset',
        agents: { oracle: { model: 'project/model' } },
      }),
    );

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(true);
    expect(result.presetCheck?.preset).toBe('test-preset');
    expect(result.presetCheck?.ok).toBe(true);
    expect(result.configs[0].config?.agents?.oracle?.temperature).toBe(0.5);
    expect(result.configs[1].config?.agents?.oracle?.model).toBe(
      'project/model',
    );
  });

  test('json formatter omits parsed config payload', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({ agents: { oracle: { model: 'secret/model' } } }),
    );

    const result = runDoctorCheck(projectDir);
    const parsed = JSON.parse(formatJsonDoctorResult(result));

    expect(result.configs[1].config?.agents?.oracle?.model).toBe(
      'secret/model',
    );
    expect(parsed.configs[1].config).toBeUndefined();
  });

  test('project preset overrides user preset', () => {
    const userOpencodeDir = path.join(tempDir, 'user-config', 'opencode');
    fs.mkdirSync(userOpencodeDir, { recursive: true });
    fs.writeFileSync(
      path.join(userOpencodeDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        preset: 'user-preset',
        presets: {
          'user-preset': { oracle: { model: 'user/model' } },
          'project-preset': { oracle: { model: 'project/model' } },
        },
      }),
    );

    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({
        preset: 'project-preset',
      }),
    );

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(true);
    expect(result.presetCheck?.preset).toBe('project-preset');
    expect(result.presetCheck?.ok).toBe(true);
  });

  test('.jsonc preferred over .json', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });

    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({ agents: { oracle: { model: 'json-model' } } }),
    );
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.jsonc'),
      JSON.stringify({ agents: { oracle: { model: 'jsonc-model' } } }),
    );

    const result = runDoctorCheck(projectDir);

    expect(result.ok).toBe(true);
    expect(result.configs[1].path).toContain('.jsonc');
  });

  test('per-agent skill and mcps selector fields pass while retired global switches warn with no file write', () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    const configPath = path.join(configDir, 'oh-my-opencode-slim.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        preset: 'team-legacy',
        disabled_skills: ['reflect'],
        disabled_mcps: ['context7'],
        presets: {
          'team-legacy': {
            librarian: {
              mcps: ['context7', 'gh_grep'],
              skills: ['codemap'],
            },
            explorer: { mcps: [] },
          },
          structured: {
            agents: {
              skills: { model: 'test/skills-agent' },
              mcps: { model: 'test/mcps-agent' },
            },
          },
        },
        agents: {
          oracle: { mcps: ['context7'], skills_add: ['simplify'] },
        },
      }),
    );
    const originalBytes = fs.readFileSync(configPath);

    const result = runDoctorCheck(projectDir);
    const projectCheck = result.configs.find((c) => c.scope === 'project');
    expect(result.ok).toBe(true);
    expect(projectCheck?.ok).toBe(true);
    expect(projectCheck?.error).toBeUndefined();
    const warnings = projectCheck?.warnings?.join('\n');
    expect(warnings).toContain('disabled_skills');
    expect(warnings).toContain('disabled_mcps');
    expect(warnings).toContain('presets.team-legacy.explorer.mcps');
    expect(warnings).not.toContain('presets.team-legacy.librarian.mcps');
    expect(warnings).not.toContain('agents.oracle.mcps');
    expect(warnings).not.toContain('agents.oracle.skills_add');
    expect(projectCheck?.config?.presets?.['team-legacy']).toEqual({
      librarian: {
        mcps: ['context7', 'gh_grep'],
        skills: ['codemap'],
      },
      explorer: {},
    });
    expect(projectCheck?.config?.presets?.structured).toEqual({
      agents: {
        skills: { model: 'test/skills-agent' },
        mcps: { model: 'test/mcps-agent' },
      },
    });
    expect(projectCheck?.config?.agents?.oracle).toEqual({
      mcps: ['context7'],
      skills_add: ['simplify'],
    });
    expect(fs.readFileSync(configPath)).toEqual(originalBytes);
  });
});

describe('doctor CLI wrapper', () => {
  let tempDir: string;
  let originalCwd: string;
  let originalEnv: typeof process.env;

  async function runDoctorCliFrom(
    projectDir: string,
    args: Parameters<typeof doctor>[0] = {},
  ): Promise<number> {
    process.chdir(projectDir);
    try {
      return await doctor(args);
    } finally {
      process.chdir(originalCwd);
    }
  }

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-cli-test-'));
    originalCwd = process.cwd();
    originalEnv = { ...process.env };
    delete process.env.OPENCODE_CONFIG_DIR;
    delete process.env.OH_MY_OPENCODE_SLIM_PRESET;
    process.env.XDG_CONFIG_HOME = path.join(tempDir, 'user-config');
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
  });

  test('help exits 0', async () => {
    const projectDir = path.join(tempDir, 'project');
    fs.mkdirSync(projectDir, { recursive: true });

    const exitCode = await runDoctorCliFrom(projectDir, { help: true });
    expect(exitCode).toBe(0);
  });

  test('unknown arg exits 1', async () => {
    const projectDir = path.join(tempDir, 'project');
    fs.mkdirSync(projectDir, { recursive: true });

    const exitCode = await runDoctorCliFrom(projectDir, {
      error: 'Unknown doctor option: --bad',
    });
    expect(exitCode).toBe(1);
  });

  test('no config exits 0', async () => {
    const projectDir = path.join(tempDir, 'project');
    fs.mkdirSync(projectDir, { recursive: true });

    const exitCode = await runDoctorCliFrom(projectDir);
    expect(exitCode).toBe(0);
  });

  test('invalid config exits 1', async () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      '{ invalid }',
    );

    const exitCode = await runDoctorCliFrom(projectDir);
    expect(exitCode).toBe(1);
  });

  test('--json mode outputs valid JSON', async () => {
    const projectDir = path.join(tempDir, 'project');
    fs.mkdirSync(projectDir, { recursive: true });

    const consoleLogSpy = spyOn(console, 'log').mockImplementation(() => {});
    try {
      const exitCode = await runDoctorCliFrom(projectDir, { json: true });
      const output = consoleLogSpy.mock.calls
        .map((c) => c.join(' '))
        .join('\n');

      expect(exitCode).toBe(0);
      const parsed = JSON.parse(output);
      expect(parsed.ok).toBe(true);
      expect(fs.realpathSync(parsed.project)).toBe(fs.realpathSync(projectDir));
      expect(parsed.configs).toHaveLength(2);
      expect(parsed.configs[0].scope).toBe('user');
      expect(parsed.configs[1].scope).toBe('project');
    } finally {
      consoleLogSpy.mockRestore();
    }
  });

  test('JSON output has correct shape with schema error', async () => {
    const projectDir = path.join(tempDir, 'project');
    const configDir = path.join(projectDir, '.opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      JSON.stringify({ agents: { oracle: { temperature: 5 } } }),
    );

    const consoleLogSpy = spyOn(console, 'log').mockImplementation(() => {});
    try {
      const exitCode = await runDoctorCliFrom(projectDir, { json: true });
      const output = consoleLogSpy.mock.calls
        .map((c) => c.join(' '))
        .join('\n');
      const parsed = JSON.parse(output);

      expect(exitCode).toBe(1);
      expect(parsed.ok).toBe(false);
      expect(parsed.configs[1].error.kind).toBe('invalid-schema');
      expect(Array.isArray(parsed.configs[1].error.issues)).toBe(true);
      expect(parsed.configs[1].error.issues[0].path).toContain('temperature');
    } finally {
      consoleLogSpy.mockRestore();
    }
  });
});

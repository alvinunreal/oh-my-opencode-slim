import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { discoverProjectLocalSkillNames } from './project-skills';

describe('discoverProjectLocalSkillNames', () => {
  let tempDir: string;
  let originalDisable: string | undefined;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-skills-test-'));
    originalDisable = process.env.OPENCODE_DISABLE_PROJECT_CONFIG;
    delete process.env.OPENCODE_DISABLE_PROJECT_CONFIG;
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (originalDisable === undefined) {
      delete process.env.OPENCODE_DISABLE_PROJECT_CONFIG;
    } else {
      process.env.OPENCODE_DISABLE_PROJECT_CONFIG = originalDisable;
    }
  });

  test('discovers valid SKILL.md names from .opencode/skills and .agents/skills across ancestors', () => {
    const parent = path.join(tempDir, 'workspace');
    const child = path.join(parent, 'packages', 'app');
    fs.mkdirSync(path.join(parent, '.opencode', 'skills', 'shared-skill'), {
      recursive: true,
    });
    fs.mkdirSync(path.join(child, '.agents', 'skills', 'nested', 'app-skill'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(parent, '.opencode', 'skills', 'shared-skill', 'SKILL.md'),
      '---\nname: shared-skill\n---\n',
    );
    fs.writeFileSync(
      path.join(child, '.agents', 'skills', 'nested', 'app-skill', 'SKILL.md'),
      '---\nname: app-skill\n---\n',
    );
    // Requires .opencode dir in child to be picked up as a project config dir
    fs.mkdirSync(path.join(child, '.opencode'), { recursive: true });

    expect(discoverProjectLocalSkillNames(child)).toEqual([
      'app-skill',
      'shared-skill',
    ]);
  });

  test('honors OPENCODE_DISABLE_PROJECT_CONFIG and blocks symlinked skill roots', () => {
    const external = path.join(tempDir, 'external-skills', 'leak');
    const project = path.join(tempDir, 'project');
    fs.mkdirSync(external, { recursive: true });
    fs.writeFileSync(
      path.join(external, 'SKILL.md'),
      '---\nname: leaked-skill\n---\n',
    );
    fs.mkdirSync(path.join(project, '.opencode'), { recursive: true });
    fs.symlinkSync(
      path.join(tempDir, 'external-skills'),
      path.join(project, '.opencode', 'skills'),
    );

    expect(discoverProjectLocalSkillNames(project)).toEqual([]);

    fs.mkdirSync(path.join(project, '.agents', 'skills', 'legit'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(project, '.agents', 'skills', 'legit', 'SKILL.md'),
      '---\nname: legit\n---\n',
    );
    expect(discoverProjectLocalSkillNames(project)).toEqual(['legit']);

    process.env.OPENCODE_DISABLE_PROJECT_CONFIG = '1';
    expect(discoverProjectLocalSkillNames(project)).toEqual([]);
  });
});

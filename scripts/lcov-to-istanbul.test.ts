import { expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Step = {
  uses?: string;
  run?: string;
  with: Record<string, unknown>;
  'continue-on-error'?: boolean;
};
type Workflow = {
  jobs: {
    test: { steps: Step[] };
    fallow: {
      if: string;
      needs: string | string[];
      'continue-on-error': boolean;
      steps: Step[];
    };
  };
};

const WORKFLOW = join(import.meta.dir, '..', '.github/workflows/ci.yml');

test('converts line hits and function ranges from LCOV', () => {
  const dir = mkdtempSync(join(tmpdir(), 'slim-lcov-'));
  try {
    const source = join(dir, 'fixture.ts');
    const lcov = join(dir, 'lcov.info');
    const output = join(dir, 'coverage-final.json');
    writeFileSync(
      source,
      'function hit() {\n  return 1;\n}\nfunction missed() {\n  return 2;\n}\nconst twice = (n: number) =>\n  n * 2;\nconst identity = x => x;\n',
    );
    writeFileSync(
      lcov,
      `SF:${source}\nDA:2,1\nDA:5,0\nDA:8,0\nDA:9,1\nend_of_record\nSF:${source}\nDA:2,2\nend_of_record\n`,
    );

    const result = Bun.spawnSync([
      process.execPath,
      'tools/coverage/lcov-to-istanbul.ts',
      lcov,
      output,
    ]);
    expect(result.stderr.toString()).not.toContain('ast-grep failed');
    expect(result.exitCode).toBe(0);

    const [coverage] = Object.values(JSON.parse(readFileSync(output, 'utf8')));
    expect(coverage).toMatchObject({
      s: { 0: 3, 1: 0 },
      f: { 0: 1, 1: 0 },
      statementMap: {
        2: { end: { line: 8, column: 7 } },
        3: { start: { line: 9, column: 17 }, end: { line: 9, column: 23 } },
      },
      fnMap: {
        2: { name: 'twice' },
        3: { name: 'identity' },
        0: { name: 'hit', loc: { start: { line: 1 }, end: { line: 3 } } },
        1: { name: 'missed', loc: { start: { line: 4 }, end: { line: 6 } } },
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fallow audit consumes the pinned coverage artifact', () => {
  const workflow = Bun.YAML.parse(readFileSync(WORKFLOW, 'utf8')) as Workflow;
  const { test: testJob, fallow: fallowJob } = workflow.jobs;

  const upload = testJob.steps.find(
    (step) => step.uses === 'actions/upload-artifact@v4',
  );
  assert(upload);
  expect(upload.with.name).toBe('test-results-bun-pinned');
  expect(String(upload.with.path)).toContain('coverage/lcov.info');
  expect(String(upload.with.path)).toContain('reports/junit.xml');

  expect([fallowJob.needs].flat()).toContain('test');

  const steps = fallowJob.steps;
  const download = steps.find(
    (step) => step.uses === 'actions/download-artifact@v4',
  );
  assert(download);
  expect(download.with.name).toBe('test-results-bun-pinned');
  expect(download.with.path).toBe('.');
  expect(download['continue-on-error']).toBeUndefined();

  const auditIndex = steps.findIndex((step) =>
    step.uses?.startsWith('fallow-rs/fallow@'),
  );
  const converts = (step: Step) =>
    step.run?.includes('bun run coverage:istanbul');
  expect(testJob.steps.some(converts)).toBe(false);
  const conversionIndex = steps.findIndex(converts);
  expect(conversionIndex).toBeGreaterThan(steps.indexOf(download));
  expect(auditIndex).toBeGreaterThan(conversionIndex);
  expect(steps[auditIndex].with['fail-on-issues']).toBe(false);
  expect(String(steps[auditIndex].with.args)).toContain(
    '--coverage coverage/coverage-final.json',
  );

  const setupBunIndex = steps.findIndex(
    (step) => step.uses === 'oven-sh/setup-bun@v2',
  );
  const installIndex = steps.findIndex((step) => step.run === 'bun ci');
  expect(setupBunIndex).toBeGreaterThan(-1);
  expect(installIndex).toBeGreaterThan(-1);
  expect(setupBunIndex).toBeLessThan(installIndex);
  expect(installIndex).toBeLessThan(auditIndex);

  expect(fallowJob.if).toBe("github.event_name == 'pull_request'");
  expect(fallowJob['continue-on-error']).toBe(true);
});

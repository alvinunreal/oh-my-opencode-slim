import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { RunOptions } from './cli';
import { DEFAULT_MAX_MATCHES } from './constants';
import type { SgResult } from './types';
import { formatReplaceResult, formatSearchResult } from './utils';

const SOURCE = 'function add(a, b) {\n  console.log("add", a, b);\n}\n';

// The sg entry is a shim that looks up ast-grep on PATH. Use the real binary.
const astGrepBin = join(
  dirname(createRequire(import.meta.url).resolve('@ast-grep/cli/package.json')),
  process.platform === 'win32' ? 'ast-grep.exe' : 'ast-grep',
);

// Other suites mock utils/compat process-wide. Isolate real CLI executions.
async function runSgInChild(
  options: Omit<RunOptions, 'cwd'> & { cwd?: string },
  applyError?: string,
): Promise<SgResult> {
  const source = `
    if (process.env.SG_APPLY_ERROR) {
      const { mock } = await import('bun:test');
      mock.module(process.env.APPLY_URL, () => ({
        applyRewrites: async () => process.env.SG_APPLY_ERROR,
      }));
    }
    const { runSg } = await import(process.env.CLI_URL);
    const { setSgCliPath } = await import(process.env.CONSTANTS_URL);
    setSgCliPath(process.env.SG_PATH);
    console.log(JSON.stringify(await runSg(JSON.parse(process.env.SG_OPTIONS))));
  `;
  const proc = Bun.spawn([process.execPath, '-e', source], {
    env: {
      ...process.env,
      CLI_URL: pathToFileURL(join(import.meta.dir, 'cli.ts')).href,
      CONSTANTS_URL: pathToFileURL(join(import.meta.dir, 'constants.ts')).href,
      APPLY_URL: pathToFileURL(join(import.meta.dir, 'apply-rewrites.ts')).href,
      SG_PATH: astGrepBin,
      SG_OPTIONS: JSON.stringify({
        ...options,
        cwd: options.cwd ?? process.cwd(),
      }),
      SG_APPLY_ERROR: applyError ?? '',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`runSg child exited with ${exitCode}: ${stderr}`);
  }
  return JSON.parse(stdout) as SgResult;
}

describe('runSg rewrite', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'omos-ast-grep-'));
    file = join(dir, 'repro.js');
    writeFileSync(file, SOURCE);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('writes the rewrite to disk when updateAll is set', async () => {
    const result = await runSgInChild({
      pattern: 'console.log($$$ARGS)',
      rewrite: 'console.error($$$ARGS)',
      lang: 'javascript',
      paths: [file],
      updateAll: true,
    });

    expect(result.error).toBeUndefined();
    expect(result.totalMatches).toBe(1);
    expect(result.rewritesApplied).toBe(true);
    expect(result.matches[0].replacement).toBe('console.error("add", a, b)');
    expect(formatReplaceResult(result, false)).toContain(
      '[APPLIED] 1 replacements in 1 files',
    );
    expect(readFileSync(file, 'utf8')).toBe(
      SOURCE.replace('console.log', 'console.error'),
    );
  });

  test.each([false, true])(
    'handles empty rewrite string for node deletion (updateAll=%s)',
    async (updateAll) => {
      const result = await runSgInChild({
        pattern: 'console.log($$$ARGS);',
        rewrite: '',
        lang: 'javascript',
        paths: [file],
        updateAll,
      });

      expect(result.error).toBeUndefined();
      expect(result.totalMatches).toBe(1);
      expect(result.rewritesApplied).toBe(updateAll);
      expect(result.matches[0].replacement).toBe('');
      const output = formatReplaceResult(result, !updateAll);
      expect(output).toContain('"console.log("add", a, b);" → ""');
      expect(output).not.toContain('[no replacement]');
      expect(output).toContain(
        updateAll
          ? '[APPLIED] 1 replacements in 1 files'
          : '[DRY RUN] 1 replacements in 1 files',
      );
      expect(readFileSync(file, 'utf8')).toBe(
        updateAll ? SOURCE.replace('console.log("add", a, b);', '') : SOURCE,
      );
    },
  );

  test.each([true, false])(
    'reports honestly when the first match exceeds the report limit (apply=%s)',
    async (updateAll) => {
      // More than the 1 MiB report budget; no complete match fits in the report.
      const big = `console.log("${'x'.repeat(1024 * 1024 + 1)}");\n`;
      writeFileSync(file, big);

      const result = await runSgInChild({
        pattern: 'console.log($$$ARGS)',
        rewrite: 'console.error($$$ARGS)',
        lang: 'javascript',
        paths: [file],
        updateAll,
      });

      expect(result.error).toBeUndefined();
      expect(result.matches).toEqual([]);
      expect(result.truncated).toBe(true);
      expect(result.truncatedReason).toBe('max_output_bytes');
      expect(result.rewritesApplied).toBe(updateAll);
      expect(readFileSync(file, 'utf8')).toBe(
        updateAll ? big.replace('console.log', 'console.error') : big,
      );
      const output = formatReplaceResult(result, !updateAll);
      expect(output).toContain(
        updateAll
          ? '[APPLIED] Replacements written.'
          : '[DRY RUN] No files changed.',
      );
      expect(output).toContain('Report truncated (max_output_bytes)');
      expect(output).toContain('replacement and file totals unavailable');
      expect(output).not.toContain('No matches found');
      expect(output).not.toContain('0 replacements');
      if (!updateAll) expect(output).toContain('dryRun=false');
    },
  );

  test('recovers complete matches when JSON output exceeds the report limit', async () => {
    const line = `console.log({ a: 1, b: 2, pad: "${'x'.repeat(200)}" });\n`;
    writeFileSync(file, line.repeat(2000));

    const result = await runSgInChild({
      pattern: 'console.log($$$ARGS)',
      lang: 'javascript',
      paths: [file],
    });

    expect(result.error).toBeUndefined();
    expect(result.truncated).toBe(true);
    expect(result.truncatedReason).toBe('max_output_bytes');
    expect(result.matches.length).toBe(DEFAULT_MAX_MATCHES);
    expect(result.totalMatches).toBeGreaterThan(DEFAULT_MAX_MATCHES);
    expect(result.matches[0].text).toContain('console.log({ a: 1, b: 2');
  });

  test('handles a single oversized match whose source text contains "},"', async () => {
    const big = `console.log({ a: 1 }, "${'x'.repeat(1024 * 1024 + 1)}");\n`;
    writeFileSync(file, big);

    const result = await runSgInChild({
      pattern: 'console.log($$$ARGS)',
      lang: 'javascript',
      paths: [file],
    });

    expect(result.error).toBeUndefined();
    expect(result.matches).toEqual([]);
    expect(result.truncated).toBe(true);
    expect(result.truncatedReason).toBe('max_output_bytes');
    expect(formatSearchResult(result)).toBe(
      'Report truncated (max_output_bytes); no complete match fits in it.',
    );
  });

  test('leaves the file alone without updateAll', async () => {
    const result = await runSgInChild({
      pattern: 'console.log($$$ARGS)',
      rewrite: 'console.error($$$ARGS)',
      lang: 'javascript',
      paths: [file],
    });

    expect(result.error).toBeUndefined();
    expect(result.totalMatches).toBe(1);
    expect(result.matches[0].replacement).toBe('console.error("add", a, b)');
    expect(formatReplaceResult(result, true)).toContain(
      '[DRY RUN] 1 replacements in 1 files',
    );
    expect(readFileSync(file, 'utf8')).toBe(SOURCE);
  });

  test('search still reports matches without changing the file', async () => {
    const result = await runSgInChild({
      pattern: 'console.log($$$ARGS)',
      lang: 'javascript',
      paths: [file],
    });

    expect(result.error).toBeUndefined();
    expect(result.totalMatches).toBe(1);
    expect(result.matches[0].text).toBe('console.log("add", a, b)');
    expect(readFileSync(file, 'utf8')).toBe(SOURCE);
  });

  test('applies only files selected by the same paths and globs', async () => {
    const excluded = join(dir, 'excluded.js');
    writeFileSync(excluded, SOURCE);
    const result = await runSgInChild({
      pattern: 'console.log($$$ARGS)',
      rewrite: 'console.error($$$ARGS)',
      lang: 'javascript',
      paths: [dir],
      globs: ['!excluded.js'],
      updateAll: true,
    });

    expect(result.error).toBeUndefined();
    expect(result.totalMatches).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe(
      SOURCE.replace('console.log', 'console.error'),
    );
    expect(readFileSync(excluded, 'utf8')).toBe(SOURCE);
  });

  test('resolves relative paths and the default path against the session cwd', async () => {
    const search = (paths?: string[]) =>
      runSgInChild({
        pattern: 'console.log($$$ARGS)',
        lang: 'javascript',
        cwd: dir,
        ...(paths ? { paths } : {}),
      });

    for (const result of [await search(['repro.js']), await search()]) {
      expect(result.error).toBeUndefined();
      expect(result.totalMatches).toBe(1);
      expect(result.matches[0].file.endsWith('repro.js')).toBe(true);
    }
  });

  test('applies rewrites for relative paths in the session cwd', async () => {
    const result = await runSgInChild({
      pattern: 'console.log($$$ARGS)',
      rewrite: 'console.error($$$ARGS)',
      lang: 'javascript',
      cwd: dir,
      paths: ['repro.js'],
      updateAll: true,
    });

    expect(result.error).toBeUndefined();
    expect(result.rewritesApplied).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(
      SOURCE.replace('console.log', 'console.error'),
    );
  });

  test.skipIf(process.platform === 'win32')(
    'rejects paths with missing intermediate directories',
    async () => {
      for (const path of [
        'missing/../repro.js',
        `${dir}/missing/../repro.js`,
      ]) {
        const result = await runSgInChild({
          pattern: 'console.log($$$ARGS)',
          lang: 'javascript',
          cwd: dir,
          paths: [path],
        });

        expect(result.error).toContain('Path does not exist:');
        expect(result.error).toContain('missing/../repro.js');
      }
    },
  );

  test.skipIf(process.platform === 'win32').each(['relative', 'absolute'])(
    'rewrites the filesystem target of a %s symlink path followed by ..',
    async (kind) => {
      const actual = join(dir, 'actual');
      mkdirSync(join(actual, 'nested'), { recursive: true });
      const target = join(actual, 'target.js');
      writeFileSync(target, SOURCE);
      symlinkSync(join(actual, 'nested'), join(dir, 'link'));

      const result = await runSgInChild({
        pattern: 'console.log($$$ARGS)',
        rewrite: 'console.error($$$ARGS)',
        lang: 'javascript',
        cwd: dir,
        paths: [
          kind === 'relative'
            ? 'link/../target.js'
            : `${dir}/link/../target.js`,
        ],
        updateAll: true,
      });

      expect(result.error).toBeUndefined();
      expect(result.totalMatches).toBe(1);
      expect(result.rewritesApplied).toBe(true);
      expect(readFileSync(target, 'utf8')).toBe(
        SOURCE.replace('console.log', 'console.error'),
      );
      expect(readFileSync(file, 'utf8')).toBe(SOURCE);
    },
  );

  test('matches globs relative to the session cwd', async () => {
    mkdirSync(join(dir, 'sub'), { recursive: true });
    writeFileSync(join(dir, 'sub', 'other.js'), SOURCE);
    const result = await runSgInChild({
      pattern: 'console.log($$$ARGS)',
      lang: 'javascript',
      cwd: dir,
      globs: ['sub/**/*.js'],
    });

    expect(result.error).toBeUndefined();
    expect(result.totalMatches).toBe(1);
    expect(result.matches[0].file.endsWith(join('sub', 'other.js'))).toBe(true);
  });

  // A root outside cwd keeps an absolute path, so session-relative slash
  // patterns cannot match there. The schema description states this.
  test('anchored globs cannot match a root outside the session cwd', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'ast-grep-outside-'));
    try {
      writeFileSync(join(outside, 'other.js'), SOURCE);
      const run = (globs: string[]) =>
        runSgInChild({
          pattern: 'console.log($$$ARGS)',
          lang: 'javascript',
          cwd: dir,
          paths: [outside],
          globs,
        });

      expect((await run(['other/*.js'])).totalMatches).toBe(0);
      expect((await run(['**/other.js'])).totalMatches).toBe(1);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test.each(['Permission denied', 'Rewrite timeout after 300000ms'])(
    'surfaces apply errors instead of reporting applied: %s',
    async (applyError) => {
      const result = await runSgInChild(
        {
          pattern: 'console.log($$$ARGS)',
          rewrite: 'console.error($$$ARGS)',
          lang: 'javascript',
          paths: [file],
          updateAll: true,
        },
        applyError,
      );

      expect(result.error).toBe(applyError);
      expect(result.rewritesApplied).not.toBe(true);
      expect(result.matches).toEqual([]);
      expect(formatReplaceResult(result, false)).toBe(`Error: ${applyError}`);
      expect(readFileSync(file, 'utf8')).toBe(SOURCE);
    },
  );
});

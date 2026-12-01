import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

test.skipIf(process.platform === 'win32').each(['missing', 'shadow'])(
  'discovers and runs the server cache with a different session cwd (%s)',
  async (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'omos-sg-relative-cache-'));
    try {
      const require = createRequire(import.meta.url);
      const pkg = require.resolve('@ast-grep/cli/package.json');
      const binary = require(
        join(dirname(pkg), 'postinstall.js'),
      ).resolveBinaryPath();
      const source = String.raw`
        import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
        import { join } from 'node:path';
        const cache = join(process.cwd(), '.cache', 'oh-my-opencode-slim', 'bin', 'sg');
        const session = join(process.cwd(), 'session');
        mkdirSync(join(process.cwd(), '.cache', 'oh-my-opencode-slim', 'bin'), { recursive: true });
        mkdirSync(session);
        copyFileSync(process.env.BINARY, cache);
        writeFileSync(join(session, 'source.js'), 'foo(42);\n');
        const marker = join(session, 'shadow-ran');
        if (process.env.MODE === 'shadow') {
          const shadowDir = join(session, '.cache', 'oh-my-opencode-slim', 'bin');
          mkdirSync(shadowDir, { recursive: true });
          writeFileSync(join(shadowDir, 'sg'), '#!/bin/sh\ntouch "' + marker + '"\necho "[]"\n', { mode: 0o755 });
        }
        let downloads = 0;
        globalThis.fetch = async () => { downloads++; throw new Error('unexpected download'); };
        const { getSgCliPath } = await import(process.env.CONSTANTS_URL);
        const { runSg } = await import(process.env.CLI_URL);
        const discovered = getSgCliPath();
        const options = { pattern: 'foo($A)', lang: 'javascript', cwd: session, paths: ['source.js'] };
        const search = await runSg(options);
        const rewrite = await runSg({ ...options, rewrite: 'bar($A)', updateAll: true });
        console.log('REPORT:' + JSON.stringify({ cache, discovered, search, rewrite, downloads,
          cacheExists: existsSync(cache), shadowRan: existsSync(marker),
          content: readFileSync(join(session, 'source.js'), 'utf8') }));
      `;
      const proc = Bun.spawn([process.execPath, '-e', source], {
        cwd: root,
        env: {
          ...process.env,
          XDG_CACHE_HOME: '.cache',
          BINARY: binary,
          MODE: mode,
          CONSTANTS_URL: pathToFileURL(join(import.meta.dir, 'constants.ts'))
            .href,
          CLI_URL: pathToFileURL(join(import.meta.dir, 'cli.ts')).href,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      expect({ exitCode, stderr }).toMatchObject({ exitCode: 0 });
      const report = JSON.parse(stdout.split('REPORT:')[1]);
      expect(report.shadowRan).toBe(false);
      expect(report.cacheExists).toBe(true);
      expect(report.downloads).toBe(0);
      expect(stderr).toBe('');
      expect(report.search.error).toBeUndefined();
      expect(report.search.totalMatches).toBe(1);
      expect(report.rewrite.error).toBeUndefined();
      expect(report.rewrite.rewritesApplied).toBe(true);
      expect(report.content).toBe('bar(42);\n');
      expect(report.discovered).toBe(report.cache);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

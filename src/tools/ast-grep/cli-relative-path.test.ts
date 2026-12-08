import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

test
  .skipIf(process.platform === 'win32')
  .each(['relative', 'empty', 'symlink'])(
  'runs bare sg and its nested helper from server PATH (%s)',
  async (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'omos-sg-relative-path-'));
    try {
      const require = createRequire(import.meta.url);
      const pkg = require.resolve('@ast-grep/cli/package.json');
      const binary = require(
        join(dirname(pkg), 'postinstall.js'),
      ).resolveBinaryPath();
      const source = String.raw`
        import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
        import { join } from 'node:path';
        const root = process.cwd();
        const session = join(root, 'session');
        const serverLog = join(root, 'server-log');
        const helperLog = join(root, 'helper-log');
        const shadowLog = join(root, 'shadow-log');
        mkdirSync(session);
        mkdirSync(join(root, 'helpers'));
        let serverDir = root;
        let shadowDir = session;
        let entry = '';
        if (process.env.MODE === 'relative') {
          entry = 'bin';
          serverDir = join(root, 'bin');
          shadowDir = join(session, 'bin');
          mkdirSync(serverDir);
          mkdirSync(shadowDir);
        } else if (process.env.MODE === 'symlink') {
          entry = 'link/../bin';
          serverDir = join(root, 'external', 'bin');
          shadowDir = join(session, 'bin');
          mkdirSync(join(root, 'external', 'nested'), { recursive: true });
          mkdirSync(join(session, 'nested'));
          mkdirSync(serverDir);
          mkdirSync(shadowDir);
          symlinkSync(join(root, 'external', 'nested'), join(root, 'link'));
          symlinkSync(join(session, 'nested'), join(session, 'link'));
        }
        writeFileSync(join(serverDir, 'sg'), '#!/bin/sh\nprintf x >> "$SERVER_LOG"\nexec helper "$@"\n', { mode: 0o755 });
        writeFileSync(join(root, 'helpers', 'helper'), '#!/bin/sh\nprintf x >> "$HELPER_LOG"\nexec "$BINARY" "$@"\n', { mode: 0o755 });
        writeFileSync(join(root, 'helpers', 'sg'), '#!/bin/sh\nprintf x >> "$SHADOW_LOG"\necho "[]"\n', { mode: 0o755 });
        writeFileSync(join(shadowDir, 'sg'), '#!/bin/sh\nprintf x >> "$SHADOW_LOG"\necho "[]"\n', { mode: 0o755 });
        writeFileSync(join(session, 'source.js'), 'foo(42);\n');
        process.env.PATH = 'missing:' + entry + ':helpers:/usr/bin:/bin';
        process.env.SERVER_LOG = serverLog;
        process.env.HELPER_LOG = helperLog;
        process.env.SHADOW_LOG = shadowLog;
        const { setSgCliPath } = await import(process.env.CONSTANTS_URL);
        const { runSg } = await import(process.env.CLI_URL);
        setSgCliPath('sg');
        const options = { pattern: 'foo($A)', lang: 'javascript', cwd: session, paths: ['source.js'] };
        const search = await runSg(options);
        const rewrite = await runSg({ ...options, rewrite: 'bar($A)', updateAll: true });
        console.log('REPORT:' + JSON.stringify({ search, rewrite,
          serverLog: existsSync(serverLog) ? readFileSync(serverLog, 'utf8') : '',
          helperLog: existsSync(helperLog) ? readFileSync(helperLog, 'utf8') : '',
          shadowLog: existsSync(shadowLog) ? readFileSync(shadowLog, 'utf8') : '',
          content: readFileSync(join(session, 'source.js'), 'utf8') }));
      `;
      const proc = Bun.spawn([process.execPath, '-e', source], {
        cwd: root,
        env: {
          ...process.env,
          BINARY: binary,
          MODE: mode,
          XDG_CACHE_HOME: join(root, 'unused-cache'),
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
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
      const report = JSON.parse(stdout.split('REPORT:')[1]);
      expect(report.shadowLog).toBe('');
      expect(report.search.error).toBeUndefined();
      expect(report.search.totalMatches).toBe(1);
      expect(report.rewrite.error).toBeUndefined();
      expect(report.rewrite.rewritesApplied).toBe(true);
      expect(report.content).toBe('bar(42);\n');
      expect(report.serverLog).toBe('xxx');
      expect(report.helperLog).toBe('xxx');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

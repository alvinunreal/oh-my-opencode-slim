import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ast_grep_replace, ast_grep_search } from './tools';

// In-process on purpose: a mocked or child-process run reports no coverage to
// Stryker, and the missing-path error names the resolved base, so it proves
// `cwd: context.directory` reached runSg without spawning the CLI.
let dir: string;
let context: Record<string, unknown>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'omos-ast-grep-tool-'));
  context = {
    sessionID: 'session',
    messageID: 'message',
    agent: 'orchestrator',
    directory: dir,
    worktree: dir,
    abort: new AbortController().signal,
    metadata: () => {},
    ask: async () => {},
  };
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('ast_grep tools', () => {
  test.each([
    ['ast_grep_search', ast_grep_search, { pattern: 'foo($A)' }],
    [
      'ast_grep_replace',
      ast_grep_replace,
      { pattern: 'foo($A)', rewrite: 'bar($A)' },
    ],
  ] as const)(
    '%s resolves paths against the session directory',
    async (_name, definition, args) => {
      const output = await definition.execute(
        { ...args, lang: 'javascript', paths: ['missing'] } as never,
        context as never,
      );
      // The error alone: no "No matches found." hint on top of it.
      expect(output).toBe(
        `Error: Path does not exist: ${join(dir, 'missing')}`,
      );
    },
  );

  test('reports a missing session directory', async () => {
    rmSync(dir, { recursive: true, force: true });

    const output = await ast_grep_search.execute(
      { pattern: 'foo($A)', lang: 'javascript' } as never,
      context as never,
    );

    expect(output).toStartWith('Error: Session directory does not exist:');
  });

  // Acceptance criterion: the glob semantics must be documented in both
  // schemas. Without this, the description is free to drift to "".
  test('both schemas document how paths and globs resolve', () => {
    for (const definition of [ast_grep_search, ast_grep_replace]) {
      const { paths, globs } = definition.args as Record<
        string,
        { description?: string }
      >;
      expect(paths?.description).toContain('session directory');
      expect(globs?.description).toContain('session directory');
      expect(globs?.description).toContain('**/');
    }
  });
});

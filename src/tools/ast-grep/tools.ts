import { type ToolDefinition, tool } from '@opencode-ai/plugin';
import { runSg } from './cli';
import type { CliLanguage } from './types';
import { CLI_LANGUAGES } from './types';
import {
  formatReplaceResult,
  formatSearchResult,
  getEmptyResultHint,
} from './utils';

function showOutputToUser(context: unknown, output: string): void {
  const ctx = context as {
    metadata?: (input: { metadata: { output: string } }) => void;
  };
  ctx.metadata?.({ metadata: { output } });
}

const PATHS_DESC =
  "Paths to search (default: ['.']). Relative paths resolve against the session directory.";
const GLOBS_DESC =
  'Include/exclude globs (prefix ! to exclude). Matched against the file path relative to the session directory; use "**/" in front for search roots outside it.';

const sharedArgs = {
  paths: tool.schema
    .array(tool.schema.string())
    .optional()
    .describe(PATHS_DESC),
  globs: tool.schema
    .array(tool.schema.string())
    .optional()
    .describe(GLOBS_DESC),
};

export const ast_grep_search: ToolDefinition = tool({
  description:
    'Search code patterns across filesystem using AST-aware matching. ' +
    'Use meta-variables: $VAR (single node), $$$ (multiple nodes). ' +
    'IMPORTANT: Patterns must be complete AST nodes (valid code) — ' +
    "for functions, include params and body: 'export async function $NAME($$$) { $$$ }', not 'export async function $NAME'. " +
    "More examples: 'console.log($MSG)', 'def $FUNC($$$):'",
  args: {
    pattern: tool.schema
      .string()
      .describe(
        'AST pattern with meta-variables ($VAR, $$$). Must be complete AST node.',
      ),
    lang: tool.schema.enum(CLI_LANGUAGES).describe('Target language'),
    ...sharedArgs,
    context: tool.schema
      .number()
      .optional()
      .describe('Context lines around match'),
  },
  execute: async (args, context) => {
    try {
      const result = await runSg({
        pattern: args.pattern,
        lang: args.lang as CliLanguage,
        cwd: context.directory,
        paths: args.paths,
        globs: args.globs,
        context: args.context,
      });

      let output = formatSearchResult(result);

      if (result.matches.length === 0 && !result.error) {
        const hint = getEmptyResultHint(args.pattern, args.lang as CliLanguage);
        if (hint) {
          output += `\n\n${hint}`;
        }
      }

      showOutputToUser(context, output);
      return output;
    } catch (e) {
      const output = `Error: ${e instanceof Error ? e.message : String(e)}`;
      showOutputToUser(context, output);
      return output;
    }
  },
});

export const ast_grep_replace: ToolDefinition = tool({
  description:
    'Replace code patterns across filesystem with AST-aware rewriting. ' +
    'Dry-run by default. Use meta-variables in rewrite to preserve matched content. ' +
    "Example: pattern='console.log($MSG)' rewrite='logger.info($MSG)'",
  args: {
    pattern: tool.schema.string().describe('AST pattern to match'),
    rewrite: tool.schema
      .string()
      .describe('Replacement pattern (can use $VAR from pattern)'),
    lang: tool.schema.enum(CLI_LANGUAGES).describe('Target language'),
    ...sharedArgs,
    dryRun: tool.schema
      .boolean()
      .optional()
      .describe('Preview changes without applying (default: true)'),
  },
  execute: async (args, context) => {
    try {
      const result = await runSg({
        pattern: args.pattern,
        rewrite: args.rewrite,
        lang: args.lang as CliLanguage,
        cwd: context.directory,
        paths: args.paths,
        globs: args.globs,
        updateAll: args.dryRun === false,
      });
      const output = formatReplaceResult(result, args.dryRun !== false);
      showOutputToUser(context, output);
      return output;
    } catch (e) {
      const output = `Error: ${e instanceof Error ? e.message : String(e)}`;
      showOutputToUser(context, output);
      return output;
    }
  },
});

import type { PluginInput } from '@opencode-ai/plugin';
import { gte, major } from 'semver';

import {
  MINIMUM_OPENCODE_VERSION,
  parseOpenCodeVersion,
} from '../../config/opencode-version';
import { log } from '../../utils/logger';
import { ensureApplyPatchError } from './errors';
import { rewritePatch } from './rewrite';

interface ToolExecuteBeforeInput {
  tool: string;
  directory?: string;
}

interface ToolExecuteBeforeOutput {
  args?: {
    patchText?: unknown;
    [key: string]: unknown;
  };
}

export function createApplyPatchHook(
  ctx: PluginInput & {
    patchHost?: {
      version?: string;
      directory?: string;
      hasCd?: () => Promise<boolean | undefined>;
    };
  },
) {
  const version = parseOpenCodeVersion(ctx.patchHost?.version ?? '');
  const semantics =
    version && major(version) === 2 && gte(version, MINIMUM_OPENCODE_VERSION)
      ? { nfc: gte(version, '2.6.0'), restoreTerminator: gte(version, '2.4.5') }
      : undefined;
  return {
    'tool.execute.before': async (
      input: ToolExecuteBeforeInput,
      output: ToolExecuteBeforeOutput,
    ): Promise<void> => {
      if (input.tool !== 'patch') {
        return;
      }

      const args = output.args;
      if (!args || typeof args.patchText !== 'string') {
        return;
      }
      const patchText = args.patchText;

      const root = input.directory || ctx.patchHost?.directory;
      if (!root || !semantics) return;
      // execute.before has no session CWD or environment. With cd available,
      // even an absolute path can refer to a different machine.
      if (
        !input.directory &&
        (await ctx.patchHost?.hasCd?.().catch(() => undefined)) !== false
      )
        return;
      const worktree = ctx.worktree || root;
      try {
        const result = await rewritePatch(root, patchText, worktree, {
          semantics,
          relativize: !!input.directory,
        });

        if (result.changed) {
          args.patchText = result.patchText;
          log('apply-patch hook rewrite');
          return;
        }

        log('apply-patch hook unchanged');
        return;
      } catch (error) {
        const normalizedError = ensureApplyPatchError(
          error,
          'Unexpected hook failure before native apply',
        );

        if (
          normalizedError.code === 'outside_workspace' ||
          normalizedError.code === 'host_path_resolution'
        ) {
          log('apply-patch hook skipped', {
            kind: normalizedError.kind,
            code: normalizedError.code,
            reason: normalizedError.message,
            failOpen: true,
            rewriteStage: 'before-native',
          });
          return;
        }

        log(`apply-patch hook ${normalizedError.kind}`, {
          kind: normalizedError.kind,
          code: normalizedError.code,
          reason: normalizedError.message,
          failOpen: false,
          rewriteStage: 'before-native',
        });
        throw normalizedError;
      }
    },
  };
}

import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';

import { parsePatch } from './codec';
import { ApplyPatchError, getErrorMessage } from './errors';
import { CURRENT_PATCH_SEMANTICS, type PatchSemantics } from './native-update';
import { resolveUpdate } from './resolution';
import type {
  AddPatchHunk,
  DeletePatchHunk,
  ParsedPatch,
  PatchHunk,
  UpdatePatchHunk,
} from './types';

type PathGuardContext = {
  root: string;
  rootReal?: Promise<ResolvedPath>;
  worktree?: string;
  worktreeReal?: Promise<ResolvedPath>;
};

type ResolvedPath = { name: string; unresolvedLink: boolean };

type PreparedFileState =
  | {
      exists: false;
      derived: boolean;
    }
  | {
      exists: true;
      text: string;
      derived: boolean;
      sharedWrite: boolean;
      physicalID?: string;
    };

type ExistingFileState = Extract<PreparedFileState, { exists: true }>;

export type SimulatedStep =
  | { type: 'add'; hunk: AddPatchHunk; filePath: string; finalText: string }
  | {
      type: 'delete';
      hunk: DeletePatchHunk;
      filePath: string;
      physicalID?: string;
    }
  | {
      type: 'update';
      hunk: UpdatePatchHunk;
      filePath: string;
      movePath?: string;
      current: ExistingFileState;
      resolved: ResolvedPreparedUpdate['resolved'];
      nextText: string;
    };

type PatchExecutionContext = {
  hunks: PatchHunk[];
  pathsNormalized: boolean;
  physicalPaths: Map<string, string | null>;
  staged: Map<string, PreparedFileState>;
  getPreparedFileState: (
    filePath: string,
    verb: 'update' | 'delete',
  ) => Promise<ExistingFileState>;
  assertPreparedPathMissing: (
    filePath: string,
    verb: 'add' | 'move',
  ) => Promise<void>;
};

type ResolvedPreparedUpdate = {
  resolved: ReturnType<typeof resolveUpdate>['resolved'];
  nextText: string;
};

function isMissingPathError(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}

async function real(target: string): Promise<ResolvedPath> {
  const parts: string[] = [];
  let current = path.resolve(target);
  let unresolvedLink = false;

  while (true) {
    const exact = await fs.realpath(current).catch((error: unknown) => {
      if (isMissingPathError(error)) {
        return null;
      }

      throw new ApplyPatchError(
        'internal',
        `Failed to resolve real path: ${current}`,
        error,
      );
    });
    if (exact) {
      return { name: path.join(exact, ...parts.reverse()), unresolvedLink };
    }
    unresolvedLink ||=
      (await statOrNull(current, fs.lstat))?.isSymbolicLink() ?? false;

    const parent = path.dirname(current);
    if (parent === current) {
      return { name: path.join(current, ...parts.reverse()), unresolvedLink };
    }

    parts.push(path.basename(current));
    current = parent;
  }
}

function inside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
}

async function guard(
  ctx: PathGuardContext,
  target: string,
): Promise<string | null> {
  const { name, unresolvedLink } = await real(target);
  const physicalPath = unresolvedLink ? null : name;
  // Both resolutions are lazy: whichever rejects first is observed here,
  // and the other is never created, so no promise is left unhandled.
  ctx.rootReal ??= real(ctx.root);
  if (inside((await ctx.rootReal).name, name)) {
    return physicalPath;
  }

  // Resolve the worktree lazily, without an unobserved promise on root hits.
  if (ctx.worktree && ctx.worktree !== '/') {
    ctx.worktreeReal ??= real(ctx.worktree);
    if (inside((await ctx.worktreeReal).name, name)) return physicalPath;
  }

  throw new ApplyPatchError(
    'blocked',
    `patch contains path outside workspace root: ${target}`,
  );
}

async function statOrNull(
  filePath: string,
  stat = fs.stat,
): Promise<Stats | null> {
  try {
    return await stat(filePath);
  } catch (error) {
    if (isMissingPathError(error)) return null;
    throw new ApplyPatchError(
      'internal',
      `Failed to stat file for patch verification: ${filePath}`,
      error,
    );
  }
}

function collectPatchTargets(root: string, hunks: PatchHunk[]): string[] {
  const targets = new Set<string>();

  for (const hunk of hunks) {
    targets.add(path.resolve(root, hunk.path));

    if (hunk.type === 'update' && hunk.move_path) {
      targets.add(path.resolve(root, hunk.move_path));
    }
  }

  return [...targets];
}

function normalizePatchPath(root: string, value: string): string {
  if (!path.isAbsolute(value)) return value;
  const relative = path.relative(root, path.resolve(value));
  return relative || '.';
}

function normalizePatchPaths(
  root: string,
  hunks: PatchHunk[],
): {
  hunks: PatchHunk[];
  changed: boolean;
} {
  const resolvedRoot = path.resolve(root);
  let changed = false;

  const normalized = hunks.map((hunk): PatchHunk => {
    const nextPath = normalizePatchPath(resolvedRoot, hunk.path);
    if (hunk.type === 'update') {
      const nextMove = hunk.move_path
        ? normalizePatchPath(resolvedRoot, hunk.move_path)
        : undefined;
      if (nextPath === hunk.path && nextMove === hunk.move_path) return hunk;
      changed = true;
      return { ...hunk, path: nextPath, move_path: nextMove };
    }
    if (nextPath === hunk.path) return hunk;
    changed = true;
    return { ...hunk, path: nextPath };
  });

  return { hunks: normalized, changed };
}

async function guardPatchTargets(
  root: string,
  worktree: string | undefined,
  targets: string[],
) {
  const guardContext: PathGuardContext = { root, worktree };
  const physicalPaths = new Map<string, string | null>();

  for (const target of targets) {
    physicalPaths.set(target, await guard(guardContext, target));
  }
  return physicalPaths;
}

function parseValidatedPatch(patchText: string): ParsedPatch {
  let parsed: ParsedPatch;

  try {
    parsed = parsePatch(patchText);
  } catch (error) {
    throw new ApplyPatchError('validation', getErrorMessage(error));
  }

  if (parsed.hunks.length === 0) {
    const clean = patchText.replace(/\r\n/g, '\n').trim();
    if (clean === '*** Begin Patch\n*** End Patch') {
      throw new ApplyPatchError('validation', 'empty patch');
    }

    throw new ApplyPatchError('validation', 'no hunks found');
  }

  return parsed;
}

async function readPreparedFileText(
  filePath: string,
  verb: 'update' | 'delete',
): Promise<string> {
  try {
    return await fs.readFile(filePath, 'utf-8');
  } catch (error) {
    if (isMissingPathError(error)) {
      throw new ApplyPatchError(
        'verification',
        `Failed to read file to ${verb}: ${filePath}`,
      );
    }

    throw new ApplyPatchError(
      'internal',
      `Failed to read file for patch verification: ${filePath}`,
      error,
    );
  }
}

function requiresHostPathResolution(target: string): boolean {
  if (
    target === '~' ||
    target.startsWith('~/') ||
    (path.sep === '\\' && target.startsWith('~\\'))
  )
    return true;
  // A bare name:relative can be a local filename. Match rooted machine
  // addresses and the host's reserved prefixes, but not URLs or drives.
  const machine =
    /^(local|wrk_[A-Za-z0-9_-]+|[A-Za-z][A-Za-z0-9._-]{1,62}):(?!\/\/)(.*)/.exec(
      target,
    );
  return (
    !!machine &&
    (machine[1] === 'local' ||
      /^wrk_[A-Za-z0-9_-]+$/.test(machine[1]) ||
      /^(?:\/|~|[A-Za-z]:[\\/]|\\)/.test(machine[2]))
  );
}

async function createPatchExecutionContext(
  root: string,
  patchText: string,
  worktree?: string,
  relativize = true,
): Promise<PatchExecutionContext> {
  const parsed = parseValidatedPatch(patchText);
  const parsedHunks = parsed.hunks;
  for (const hunk of parsedHunks) {
    for (const target of [
      hunk.path,
      hunk.type === 'update' ? hunk.move_path : undefined,
    ]) {
      if (target && requiresHostPathResolution(target)) {
        throw new ApplyPatchError(
          'delegated',
          `patch target requires host path resolution: ${target}`,
        );
      }
    }
  }
  const physicalPaths = await guardPatchTargets(
    root,
    worktree,
    collectPatchTargets(root, parsedHunks),
  );
  const normalized = relativize
    ? normalizePatchPaths(root, parsedHunks)
    : { hunks: parsedHunks, changed: false };
  const staged = new Map<string, PreparedFileState>();
  const implicitDirectories = new Set<string>();

  async function assertPreparedPathMissing(
    filePath: string,
    verb: 'add' | 'move',
  ): Promise<void> {
    const message =
      verb === 'add'
        ? `Add File target already exists: ${filePath}`
        : `Move destination already exists: ${filePath}`;
    const existing = staged.get(filePath);
    if (
      implicitDirectories.has(filePath) ||
      (existing ? existing.exists : await statOrNull(filePath))
    ) {
      throw new ApplyPatchError('verification', message);
    }

    let parent = path.dirname(filePath);
    while (!implicitDirectories.has(parent)) {
      const stagedParent = staged.get(parent);
      const disk = stagedParent ? null : await statOrNull(parent);
      if (stagedParent?.exists || (disk && !disk.isDirectory())) {
        throw new ApplyPatchError(
          'verification',
          `Patch destination has a non-directory ancestor: ${parent}`,
        );
      }
      if (disk?.isDirectory()) break;
      implicitDirectories.add(parent);
      const next = path.dirname(parent);
      if (next === parent) break;
      parent = next;
    }
  }

  async function getPreparedFileState(
    filePath: string,
    verb: 'update' | 'delete',
  ): Promise<ExistingFileState> {
    const existing = staged.get(filePath);
    if (existing) {
      if (!existing.exists) {
        throw new ApplyPatchError(
          'verification',
          `Failed to read file to ${verb}: ${filePath}`,
        );
      }

      return existing;
    }

    const stat = await statOrNull(filePath);
    if (!stat?.isFile()) {
      throw new ApplyPatchError(
        'verification',
        `Failed to read file to ${verb}: ${filePath}`,
      );
    }
    const text = await readPreparedFileText(filePath, verb);
    const state: PreparedFileState = {
      exists: true,
      text,
      derived: false,
      physicalID: `${stat.dev}:${stat.ino}`,
      sharedWrite:
        verb === 'update' &&
        (stat.nlink > 1 ||
          (await statOrNull(filePath, fs.lstat))?.isSymbolicLink() === true),
    };
    staged.set(filePath, state);
    return state;
  }

  return {
    hunks: normalized.hunks,
    pathsNormalized: normalized.changed || !!parsed.canonicalized,
    physicalPaths,
    staged,
    getPreparedFileState,
    assertPreparedPathMissing,
  };
}

export async function simulatePatch(
  root: string,
  patchText: string,
  worktree?: string,
  semantics = CURRENT_PATCH_SEMANTICS,
  relativize = true,
): Promise<{
  hunks: PatchHunk[];
  pathsNormalized: boolean;
  physicalPaths: Map<string, string | null>;
  steps: SimulatedStep[];
}> {
  const {
    hunks,
    pathsNormalized,
    physicalPaths,
    staged,
    getPreparedFileState,
    assertPreparedPathMissing,
  } = await createPatchExecutionContext(root, patchText, worktree, relativize);
  const steps: SimulatedStep[] = [];
  const addedPaths = new Set<string>();

  for (const hunk of hunks) {
    const filePath = path.resolve(root, hunk.path);

    if (hunk.type === 'add') {
      await assertPreparedPathMissing(filePath, 'add');
      const finalText = hunk.contents;
      steps.push({ type: 'add', hunk, filePath, finalText });
      addedPaths.add(filePath);
      staged.set(filePath, {
        exists: true,
        text: finalText,
        derived: true,
        sharedWrite: false,
      });
      continue;
    }

    if (hunk.type === 'delete') {
      if (addedPaths.has(filePath)) {
        throw new ApplyPatchError(
          'verification',
          `Failed to read file to delete: ${filePath}`,
        );
      }
      const { physicalID } = await getPreparedFileState(filePath, 'delete');
      steps.push({ type: 'delete', hunk, filePath, physicalID });
      staged.set(filePath, { exists: false, derived: true });
      continue;
    }

    const movePath = hunk.move_path
      ? path.resolve(root, hunk.move_path)
      : undefined;
    if (movePath === filePath) {
      throw new ApplyPatchError(
        'validation',
        `Move destination is the source: ${filePath}`,
      );
    }
    const current = await getPreparedFileState(filePath, 'update');
    if (movePath && movePath !== filePath) {
      await assertPreparedPathMissing(movePath, 'move');
    }

    const { resolved, nextText } = resolvePreparedUpdate(
      filePath,
      current.text,
      hunk,
      semantics,
    );
    steps.push({
      type: 'update',
      hunk,
      filePath,
      movePath,
      current,
      resolved,
      nextText,
    });

    if (movePath && movePath !== filePath) {
      staged.set(filePath, { exists: false, derived: true });
    }
    staged.set(movePath ?? filePath, {
      exists: true,
      text: nextText,
      derived: true,
      sharedWrite: !movePath && current.sharedWrite,
      physicalID: movePath ? undefined : current.physicalID,
    });
  }

  return { hunks, pathsNormalized, physicalPaths, steps };
}

function resolvePreparedUpdate(
  filePath: string,
  currentText: string,
  hunk: UpdatePatchHunk,
  semantics: PatchSemantics,
): ResolvedPreparedUpdate {
  try {
    return resolveUpdate(filePath, currentText, hunk.chunks, semantics);
  } catch (error) {
    throw new ApplyPatchError('verification', getErrorMessage(error), error);
  }
}

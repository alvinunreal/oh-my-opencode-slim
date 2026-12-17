import path from 'node:path';

import { formatPatch, parsePatch } from './codec';
import { ApplyPatchError, ensureApplyPatchError } from './errors';
import { type SimulatedStep, simulatePatch } from './execution-context';
import { commonEdges } from './matching';
import {
  CURRENT_PATCH_SEMANTICS,
  nativeDeriveUpdate,
  type PatchSemantics,
  splitFileLines,
} from './native-update';
import type { PatchChunk, PatchHunk, UpdatePatchHunk } from './types';

type RewritePatchResult = {
  patchText: string;
  changed: boolean;
};

function reproduces(
  hunk: PatchHunk,
  base: string,
  expected: string,
  semantics: PatchSemantics,
): boolean {
  try {
    const { hunks, canonicalized } = parsePatch(formatPatch({ hunks: [hunk] }));
    const [emitted] = hunks;
    if (canonicalized || hunks.length !== 1 || emitted.path !== hunk.path) {
      return false;
    }
    if (hunk.type === 'add') {
      return emitted.type === 'add' && emitted.contents === expected;
    }
    return (
      hunk.type === 'update' &&
      emitted.type === 'update' &&
      emitted.move_path === hunk.move_path &&
      nativeDeriveUpdate(emitted.path, base, emitted.chunks, semantics) ===
        expected
    );
  } catch {
    return false;
  }
}

function minimize(chunk: PatchChunk): PatchChunk {
  const { prefixLength, suffixLength } = commonEdges(
    chunk.old_lines,
    chunk.new_lines,
  );
  if (
    chunk.old_lines.length === prefixLength + suffixLength &&
    (suffixLength > 0 || !chunk.is_end_of_file)
  ) {
    return chunk;
  }
  return {
    old_lines: chunk.old_lines.slice(
      prefixLength,
      chunk.old_lines.length - suffixLength,
    ),
    new_lines: chunk.new_lines.slice(
      prefixLength,
      chunk.new_lines.length - suffixLength,
    ),
    change_context:
      prefixLength > 0
        ? chunk.old_lines[prefixLength - 1]
        : chunk.change_context,
    is_end_of_file: suffixLength === 0 ? chunk.is_end_of_file : undefined,
  };
}

function collapse(
  hunk: UpdatePatchHunk,
  base: string,
  expected: string,
  semantics: PatchSemantics,
): UpdatePatchHunk | undefined {
  const source = splitFileLines(base);
  const target = splitFileLines(expected);
  if (!source.bom && target.bom && target.lines.length > 0) {
    target.lines[0] = `\uFEFF${target.lines[0]}`;
  }
  const whole: PatchChunk = {
    old_lines: source.lines,
    new_lines: target.lines,
    is_end_of_file: true,
  };
  for (const chunk of [minimize(whole), whole]) {
    const candidate = { ...hunk, chunks: [chunk] };
    if (reproduces(candidate, base, expected, semantics)) return candidate;
  }
  return undefined;
}

function canonicalChunks(
  step: Extract<SimulatedStep, { type: 'update' }>,
): PatchChunk[] {
  const chunks: PatchChunk[] = [];
  let lastEnd = -1;
  for (const [index, resolved] of step.resolved.entries()) {
    const chunk: PatchChunk = {
      old_lines: resolved.canonical_old_lines,
      new_lines: resolved.canonical_new_lines,
      change_context: resolved.canonical_change_context,
      is_end_of_file: step.hunk.chunks[index].is_end_of_file,
    };
    const previous = chunks.at(-1);
    const overlap = lastEnd - resolved.canonical_start;
    if (
      previous &&
      overlap > 0 &&
      overlap <= previous.old_lines.length &&
      overlap <= chunk.old_lines.length
    ) {
      // The preceding rescue or anchored insertion shares context with this chunk.
      previous.old_lines = previous.old_lines
        .slice(0, -overlap)
        .concat(chunk.old_lines);
      previous.new_lines = previous.new_lines
        .slice(0, -overlap)
        .concat(chunk.new_lines);
      previous.is_end_of_file = chunk.is_end_of_file;
      lastEnd = Math.max(lastEnd, resolved.canonical_end);
    } else {
      chunks.push(chunk);
      lastEnd = resolved.canonical_end;
    }
  }
  return chunks;
}

function touchedPaths(root: string, hunk: PatchHunk): string[] {
  const source = path.resolve(root, hunk.path);
  return hunk.type === 'update' && hunk.move_path
    ? [source, path.resolve(root, hunk.move_path)]
    : [source];
}

function interferes(left: string, right: string): boolean {
  return (
    left === right ||
    left.startsWith(`${right}${path.sep}`) ||
    right.startsWith(`${left}${path.sep}`)
  );
}

export async function rewritePatch(
  root: string,
  patchText: string,
  worktree?: string,
  { semantics = CURRENT_PATCH_SEMANTICS, relativize = true } = {},
): Promise<RewritePatchResult> {
  try {
    const { pathsNormalized, physicalPaths, steps } = await simulatePatch(
      root,
      patchText,
      worktree,
      semantics,
      relativize,
    );
    const rewritten: PatchHunk[] = [];
    const groups = new Map<string, { index: number; base: string }>();
    // Staging is lexical. Moving a write across another path to the same
    // file can change the final content or the link that the write follows.
    const lastPhysicalTouch = new Map<string, number>();
    let changed = pathsNormalized;

    for (const step of steps) {
      const { filePath, hunk } = step;
      if (step.type !== 'update') {
        if (step.type === 'add')
          groups.set(filePath, { index: rewritten.length, base: '' });
        else {
          groups.delete(filePath);
          if (step.physicalID) {
            lastPhysicalTouch.set(step.physicalID, rewritten.length);
          }
        }
        rewritten.push(step.hunk);
        continue;
      }

      const { current, movePath, nextText } = step;
      const update = step.hunk;
      const canonical = { ...update, chunks: canonicalChunks(step) };
      const originalWorks = reproduces(
        update,
        current.text,
        nextText,
        semantics,
      );
      const needsCanonical = step.resolved.some((chunk) => chunk.rewritten);
      const selected =
        !needsCanonical && originalWorks
          ? update
          : reproduces(canonical, current.text, nextText, semantics)
            ? canonical
            : originalWorks
              ? update
              : collapse(update, current.text, nextText, semantics);
      if (!selected) {
        throw new ApplyPatchError(
          'verification',
          `Native patch tool would not reproduce the verified update: ${filePath}`,
        );
      }

      const destination = movePath ?? filePath;
      const group = current.derived ? groups.get(filePath) : undefined;
      if (group) {
        const first = rewritten[group.index];
        const firstPaths = touchedPaths(root, first);
        const touched = [...firstPaths, ...touchedPaths(root, selected)];
        // A move writes before unlinking. Keep an earlier unlink or a write
        // visible through another link in the original execution order.
        const moveDependsOnOrder =
          movePath &&
          first.type === 'update' &&
          (interferes(firstPaths[0], destination) ||
            (!first.move_path && current.sharedWrite));
        const canFold =
          !moveDependsOnOrder &&
          (!current.physicalID ||
            (lastPhysicalTouch.get(current.physicalID) ?? -1) <= group.index) &&
          !rewritten.slice(group.index + 1).some((between) =>
            touchedPaths(root, between).some((other) => {
              const otherPhysical = physicalPaths.get(other);
              return (
                !otherPhysical ||
                touched.some((target) => {
                  const targetPhysical = physicalPaths.get(target);
                  return (
                    !targetPhysical ||
                    interferes(target, other) ||
                    interferes(targetPhysical, otherPhysical)
                  );
                })
              );
            }),
          );
        if (canFold) {
          let folded: PatchHunk | undefined;
          const target = update.move_path ?? update.path;
          if (first.type === 'add') {
            const candidate = { ...first, path: target, contents: nextText };
            if (reproduces(candidate, group.base, nextText, semantics))
              folded = candidate;
          } else if (
            first.type === 'update' &&
            group.base !== nextText &&
            !first.chunks.some((chunk) => chunk.is_end_of_file)
          ) {
            const move = firstPaths[0] !== destination ? target : undefined;
            const candidate = { ...first, move_path: move };
            if (!first.move_path && !movePath) {
              const merged = {
                ...candidate,
                chunks: [...first.chunks, ...selected.chunks].map(minimize),
              };
              if (reproduces(merged, group.base, nextText, semantics))
                folded = merged;
            }
            folded ??= collapse(candidate, group.base, nextText, semantics);
          }
          if (folded) {
            rewritten[group.index] = folded;
            groups.delete(filePath);
            groups.set(destination, group);
            changed = true;
            continue;
          }
        }
      }

      if (current.physicalID) {
        lastPhysicalTouch.set(current.physicalID, rewritten.length);
      }
      rewritten.push(selected);
      changed ||= selected !== hunk;
      groups.delete(filePath);
      groups.set(destination, {
        index: rewritten.length - 1,
        base: current.text,
      });
    }

    return {
      patchText: changed ? formatPatch({ hunks: rewritten }) : patchText,
      changed,
    };
  } catch (error) {
    throw ensureApplyPatchError(error, 'Unexpected rewrite failure');
  }
}

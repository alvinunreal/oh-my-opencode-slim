# src/hooks/apply-patch/

## Purpose

Preflights patch-tool calls before OpenCode's native tool runs: `patch` with `{ patchText }` input. It validates the patch, guards target paths, simulates hunks against in-memory file state, and rewrites patches when paths or matched content need canonicalization. The hook does not apply or roll back changes on disk.

## Entry point and contract

- `index.ts` exports `createApplyPatchHook(ctx)` for `tool.execute.before`. Only calls with `input.tool === 'patch'` and a string `output.args.patchText` are processed; the v2 tool bridge (`src/v2/setup.ts`) forwards the v2 name unchanged.
- Rewrites mutate `output.args.patchText` on the original args object; the hook never replaces `output.args`.
- The root is an effective directory supplied by the caller, or the v2 host location if the live tool registry reports no `cd`. Absolute path spelling is preserved unless the caller supplies the effective directory. The absence of `cd` is a registry observation, not proof that machines are disabled (another plugin can remove the tool).
- An unchanged patch keeps the original args and bytes.
- Unknown patch semantics, an unavailable local base, host-specific paths, and paths outside the root/worktree delegate the whole patch without rewriting. Validation, verification, and internal errors leave args intact and throw. `errors.ts` supplies `ApplyPatchError` with stable `kind`, `code`, message, and optional cause.

## Pipeline

1. `codec.ts` validates one complete Begin/End wrapper, with optional matched heredoc or Markdown fence. It records which lines were context (separately from `+`/`-`), keeps one newline per Add line, and rejects empty Update/Move bodies and chunks after EOF within one Update.
2. `execution-context.ts` resolves and guards targets, then prepares hunks in order. Staged file contents, deletions, and implicit directories determine whether subsequent operations are viable.
3. `resolution.ts` resolves canonical chunks against the active host's text model. BOM is separate from matching; splitting on LF leaves CR on existing lines. The host version controls NFC matching and the final terminator. An unambiguous `@@` insertion goes after its anchor; an unanchored or EOF insertion appends.
4. `matching.ts` searches by native priority: exact, trim-end, trim, then Unicode. Both native attempts (with and, if needed, without the final blank) run before rescue. Rescue-only equivalences require a unique match and are not accepted by the strict verifier. Prefix/suffix rescue needs a unique equal-length window and cannot make an insertion delete existing lines. LCS is limited to 48 old lines and 64 candidates, requires both borders and at least 70% overlap (minimum two lines), rejects ties and refuses changed or shifted context it cannot safely retain.
5. `rewrite.ts` verifies canonical and folded updates by formatting, reparsing, and deriving their exact bytes with `native-update.ts`, using the correct staged base. It keeps operations separate when folding would lose EOF, erase a cancelling sequence, cross an interfering path, or remove an unlink or shared-file write required by a later Move.

## Safety and configuration

- Prefix/suffix and LCS rescue are enabled whenever local preflight runs. Production never writes; the test helper prepares rewritten hunks with the real `@opencode/util` oracle and then applies the prepared steps to fixtures.
- `errors.ts` also exports `getErrorMessage`, consumed by `src/companion/updater.ts` to report fetch and install failures.
- Local preflight checks real paths before reading and rejects non-regular sources. Missing `@@` context may be removed if the remaining chunk identifies the target. OpenCode handles authorization, writes, and formatting.

## Verification

Run `bun test src/hooks/apply-patch src/v2/client-shim.test.ts src/v2/setup-command.test.ts`, `bun run typecheck`, and `bunx biome check src/hooks/apply-patch`. The oracle alias is pinned to 2.6.3 for tests; the 2.4.3 dependency remains pinned.

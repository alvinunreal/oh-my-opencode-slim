# Same-Provider Foreground Subagent Mode

This project does not re-introduce a plugin-side `backgroundJobs.sameProviderPolicy` foreground execution wrapper in OpenCode v2 native mode.

## Why this is out of scope

`backgroundJobs.sameProviderPolicy` (#1179) was removed alongside the retired managed job-board lifecycle (#1842, v3.0.8).

On OpenCode v2.3+, the host owns child execution and completion delivery:

- `SubagentTool` (`packages/core/src/tool/plugin/subagent.ts`) always runs subagents in the background and has no synchronous or foreground execution option.
- `SubagentCompletion.deliver()` (`packages/core/src/session/subagent-completion.ts`) unconditionally injects a `<subagent>` completion message into the parent session whenever the child goes idle.
- Waiting for child idle inside a plugin `subagent` hook and returning the result inline in the tool output produces duplicate result delivery to the parent (verified against OpenCode 2.3.2), because the host still delivers its own `<subagent>` completion message separately.

Building a parallel plugin-side lifecycle or message-suppression layer around `subagent` conflicts with the repository's **No duplicate design** constraint. If upstream OpenCode adds a native foreground mode or a public way to suppress completion notices for a single call while preserving delivery on fallback, this can be revisited.

## Prior requests

- #1956: "[Feature]: Restore a same-provider foreground switch for native mode (the #1179 capability lost in 3.0.8)"

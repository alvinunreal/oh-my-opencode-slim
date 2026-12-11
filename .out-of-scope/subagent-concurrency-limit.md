# Plugin-Side Subagent Concurrency Limits

This project does not re-introduce a plugin-side subagent concurrency cap or execution queue (`backgroundJobs.concurrency.defaultConcurrency`) in OpenCode v2 native mode.

## Why this is out of scope

`backgroundJobs.concurrency` was intentionally removed alongside the retired managed lifecycle (#1842 / #1902, v3.0.8) when OpenCode v2.3+ took ownership of native subagent execution and Job persistence.

Enforcing a concurrency cap cleanly cannot be done as a thin check: it requires queueing, slot release on completion/error/cancellation, and lifecycle tracking — rebuilding the parallel plugin-side scheduler that v3.0.8 deleted. That directly conflicts with the repository's **No duplicate design** constraint.

- Provider and request concurrency limits belong upstream in OpenCode's native `SubagentTool` / `Job` layer (which currently bounds `subagent_depth`, not concurrent subagent count).
- For terminal multiplexer pane crowding (`tmux`, `herdr`, etc.), per-agent pane filtering was added in #1946.

## Prior requests

- #1960: "[Feature]: Adds a mechanism to limit the number of concurrency subagents"

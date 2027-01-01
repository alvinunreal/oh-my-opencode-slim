# Tools & Capabilities

What Slim adds to OpenCode. Native tools are documented upstream; this page covers the tools Slim registers and the native calls it intercepts.

See [Optional OpenCode Tools](native-tools.md) for media generation, automation,
and their effect on model context.

Slim registers enabled tools with their parameter descriptions and constraints.
OpenCode owns request serialization and argument validation; Slim prepares the
schemas once at registration, not on each request.

## apply_patch rescue

Slim preflights local `patch` calls within the workspace or worktree. It validates the full patch and prepares hunks in order against in-memory file state, so later hunks see earlier changes. It tries the host's matching rules first, including the final-blank retry. Rescue requires an unambiguous match and cannot delete or restore unrelated context. Rewrites are checked against the bytes expected from the host's patch engine. Existing lines may retain CRLF while new lines use LF.

If a target is outside the workspace and worktree, needs machine-specific path resolution, or Slim cannot establish a local base or the host's patch semantics, it passes the whole patch through unchanged. In particular, a registered `cd` tool can change the session's directory or machine, which the before-hook cannot see. OpenCode still owns path authorization and writes; the preflight does not guarantee atomic application. Slim does not rewrite `edit` or `write` inputs. Disable with `disabled_hooks: ["apply-patch"]` (see [Hooks](configuration.md#hooks)).

---

## interview_submit_state

`interview_submit_state` stores the current interview state without printing the
specification or patch in assistant text. Use it once per interview turn: the
kickoff carries the full spec, and later turns carry a one-line status, an
optional unified diff against the current spec body, and questions.

## Web Fetch

Enhanced version of OpenCode's built-in `webfetch`. Overrides the default when
this plugin is active. Fetch remote pages with content extraction tuned for
docs/static sites.

| Tool | Description |
|------|-------------|
| `webfetch` | Fetch a URL with `llms.txt` probing, main-content extraction from HTML, binary save support, and a minimal conditional status header |

See the full [Webfetch documentation](webfetch.md) for parameters, output
format, caching, llms.txt probing, redirect policy, binary detection, and
implementation details.

`webfetch` blocks cross-origin redirects unless the requested URL or derived permission patterns explicitly allow them.

---

## Code Search Tools

Fast, structural code search and refactoring - more powerful than plain text grep.

| Tool | Description |
|------|-------------|
| `ast_grep_search` | AST-aware code pattern matching across 25 languages |
| `ast_grep_replace` | AST-aware code refactoring with dry-run support |

`ast_grep` understands code structure, so it can find patterns like "all arrow functions that return a JSX element" rather than relying on exact text matching.

If the ast-grep CLI is missing or cannot execute, the tools attempt automatic
recovery once, then return an error rather than retrying indefinitely.
Concurrent calls share recovery work. Missing paths are rediscovered locally
before downloading, so an installed CLI can be used offline. Only an unusable
plugin-cached binary is removed; package and system binaries are never deleted.
Downloaded Linux binaries require glibc.
On Alpine/musl, build a compatible binary locally
(`cargo install ast-grep --locked`), copy it to the plugin cache path shown in
the error, and restart OpenCode.

`ast_grep_replace` previews changes by default. Set `dryRun: false` to write
the replacements. Report-size limits do not limit which matching rewrites
are applied. Write failures and timeouts return errors instead of a successful
`[APPLIED]` report.
If the report is truncated, the output distinguishes successful writes from
dry-run previews and does not claim complete replacement or file totals.

For both `ast_grep` tools, relative `paths` resolve against the session
directory, and omitting `paths` searches it. A `paths` entry that does not
exist returns an error instead of an empty result. `globs` are matched against
the file path relative to the session directory: a pattern containing `/`
counts from there, while a pattern without `/` matches file names at any
depth. When `paths` points outside the session directory, its files keep a
path the glob cannot anchor to, so prefix slash patterns with `**/`.
On OpenCode v2, the tools use the new directory after a session move takes
effect. If the session lookup fails or returns an invalid directory, the
tools stop instead of searching or rewriting in the original checkout.

Before the built-in `grep`/`glob` tools run, the plugin pre-checks that the
requested `path` is valid, using the host's resolution rules for both tools.
Missing paths and paths with a non-directory
component fail fast with an actionable error instead of an opaque "ripgrep
execution failed" message or a silent search of the parent directory.
Resolution uses the host process's native path flavor, preserving Windows
drive-relative behavior; if no project directory is available, the guard
conservatively passes the path through. Disable with
`disabled_hooks: ["search-path-guard"]` (see [Hooks](configuration.md#hooks)).

---

## Background Task Control

| Tool | Description |
|------|-------------|
| `task_status` | Find child session IDs by title or read one child's state and latest result by exact ID |
| `task_report` | (V2 native) Steer a bounded progress update or blocker from a running subagent to its owning parent |
| `task_reply` | Answer a child's pending control request by exact session ID and request ID. On V2 it is a permission-only host bridge; answer questions in the host UI |
| `task_cancel` | Ask the host to interrupt the child's active execution while retaining its session |

`backgroundJobs.mode: "native"` is the V2 default. It leaves child execution,
continuation, completion delivery, and restart recovery to the host and
registers these controls:
`task_status`, `task_cancel`, and `task_reply` on the parent, plus the
child-only `task_report`. `mode: "off"` registers no OMOS task tools.

If compaction dropped the ID for a follow-up, use `task_status({search: "webhook"})`
to search child titles or `task_status({search: ""})` to browse recent children.
The host filters unarchived direct children by title before applying the
50-row limit. Slim then hides automation and Code Mode workers without fetching
another page. If all 50 are internal workers, browsing shows only a prompt to
narrow the search. Search by part of the title to reach older children.

The candidate list fits in 4 KiB and shows IDs, agents and titles. If a page
contains malformed records, Slim returns the usable matches with one warning
or reports an error if none remain. A match neither selects nor resumes a child.

When you know the ID, skip the search. Pass `sessionID` **instead of** `search`.
Status, cancellation and permission replies verify ownership by exact ID.
`task_status({sessionID})` reports `running` when host timestamps show an
active execution. Otherwise it checks the host outcome against the transcript
and reports `unknown` if the evidence is inconclusive. It also lists a bounded
set of pending permission requests for that child when the host exposes
`permission.list`; a host without the capability reports `unavailable` instead
of inventing an empty list. This is an on-demand pull after a missing notice,
not a poll loop. `task_cancel` sends the host's own interrupt without a status
pre-check: it is a no-op for an idle session, reports whether the host reported
interruption, and leaves cleanup plus the terminal notification to the host. The
session is never deleted and stays continuable.

On V2 native, a child can use `task_report` for a material milestone,
consequential finding, blocker, or decision request. The recipient is always
read from the child session's host-owned `parentID`; callers cannot choose
another session. Native child and parent reads verify the relationship and
check the parent's interruption state; `session.synthetic` admits the update
without changing its agent/model. Reports enter the host's serialized inbox
with `delivery: "steer"`. The tool requests a wake (`resume: true`) unless the
parent's outcome is `interrupted`; a busy parent consumes reports at a step
boundary. Acceptance does not confirm that the parent read the report. The
parent can reply by continuing the same child session with the native V2
`subagent(sessionID, prompt)` tool.

Continue a completed, errored, or interrupted child through
`subagent(sessionID, prompt)`. OpenCode resolves the exact session ID.
See [Background Orchestration](background-orchestration.md) for the lifecycle.

---

## Repeated Tool-Call Loop Guard

A safety net for model-side infinite loops where a sub-agent (e.g. a model
that can degenerate, such as DeepSeek V4 Flash in Explorer) re-issues the
exact same tool call with identical arguments and gets identical results,
making no progress. The plugin watches each session's consecutive identical
tool calls — counting only calls that return results identical to the
previous call, so a call returning new information (e.g. a file that was
modified) never counts toward a block — and responds:

- After the 3rd confirmed-identical result: appends a corrective notice to
  the tool output telling the model to stop repeating and change approach.
  Applies to all tools.
- After the 5th confirmed-identical result: refuses the next identical call
  for the read-only file tools `read`, `grep`, and `glob`, terminating the
  loop. Other tools stay warn-only.

The count is confirmed in `tool.execute.after`, so overlapping parallel
calls cannot inflate it before their results are known.

`task` and `task_cancel` are exempt from the guard. Repeated `task_status`
searches compare arguments and results. Exact-ID reads track the child's
lifecycle state. Both can trigger a warning, but neither is blocked.

Disable with `disabled_hooks: ["tool-loop-guard"]` (see
[Hooks](configuration.md#hooks)).

---

## Opt-in Claude-Mem Tool (`claude_mem`)

Registered only when `claudeMem: true` (or `claudeMem: { enabled: true }`) is set in plugin configuration and `"claude_mem"` is not in `disabled_tools`. Talks directly to the local [Claude-Mem](https://github.com/thedotmack/claude-mem) worker (`http://127.0.0.1:37777` by default) using progressive disclosure (`search` -> `timeline` -> `get`) plus `health` and opt-in `save` (with `<private>` tag stripping and secret redaction), strict project isolation, and graceful offline degradation.

# Runtime efficiency

Slim keeps the same features and enabled defaults while avoiding repeated work.
Feature switches stay independent: disabling the sidebar does not remove pane
management, and disabling background task controls does not remove native
subagents, council or observer.

## Configuration reads

Setup, TUI gates and Companion share one bounded merged-config cache. Its
fingerprint covers the selected source paths, their stat fields and referenced
`{env:NAME}` values. A watcher or explicit configuration notification passes
`fresh`, covering writes that timestamp granularity cannot distinguish. Read
failures are not cached. Preset editors keep their own raw user and validated
project reads.

TUI reads still revalidate source paths, stats and referenced environment values
on every poll. The same immutable snapshot reuses its gate derivation; pane
admission uses the loader-validated multiplexer config without validating it
again. Invalid multiplexer values still normalize to `type: none`; rejected
config layers still block pane admission. Returned gates, command sets and pane
settings remain caller-owned. This avoids repeated validation, not the
filesystem checks for external edits.

The sidebar keeps its 1s render poll. With `sidebar: false`, the 5s config poll
still detects external multiplexer edits, but unchanged files are not parsed
again. `OH_MY_OPENCODE_SLIM_TUI_REFRESH_MS` overrides the interval (minimum
10 ms); leave this test knob unset in normal use. `tui: false` also stops the
server-side sidebar recorder: no state-file writes or parent-hydration
`session.get` reads. With either `tui: false` or `sidebar: false`, server setup
also leaves the sidebar-state implementation unloaded; enabled sidebars retain
the same file locking, batching and activity semantics.
`disabled_tools: ["webfetch"]` skips the enhanced implementation. Even when
enabled, its HTML extraction stack (JSDOM, Readability, Turndown) stays
unloaded until HTML extraction is requested.
Companion request detection keeps its 250ms interval; its config refresh is a
separate once-per-second duty.

## Pass-local facts

Agent registration reuses merged overrides, model arrays and MCP inputs within
each pass; a larger custom-agent roster no longer repeats those whole-table
derivations. Health accounting comes from completed registrations. Inference-only
refreshes skip replacement/append prompt discovery and file reads entirely;
the full registration still checks prompt conflicts.

User permissions live in native OpenCode configuration. Ordinary children no
longer parse host config files, compile deny tails, read the agent catalog, or
replace session permissions. One native session read on admission checks whether
a prior Marketplace ceiling needs restoration. Only a package agent compiles a
ceiling; its original native rules are retained in host metadata for restart and
agent-switch recovery. There is no plugin policy cache or second permission
resolver for ordinary agents.

On v2 with session preset routing enabled, one prompt admission reuses its
validated session identity and preset binding for profile capture; the next
admission rechecks host identity and storage. `backgroundJobs.mode: "off"`
defaults session-preset routing off; set `sessionPresetRouting: true` to keep
it. With routing off, `off` constructs neither the preset store nor the child
profile bridge, registers no session-preset RPC or server command, and leaves
the native executor unchanged. V2 seeds runtime profiles only for session
preset routing, the sidebar, or fallback with live config refresh or selected
Marketplace agents. Without those consumers, static fallback uses the chains
published when the registry is finalized. With routing off, delegation, prompt,
and event paths do no session reads or KV work for preset routing; static agent
inference settings still register with the host.
Stored history is read for agent attribution only when a user message lacks
an agent. Native completion notices do not trigger a separate timestamp read
or projection; the retired managed-delivery observer has no replacement in
Slim. Message transforms use a request-local view of valid/user messages,
rebuilt after structural edits, preserving phase/council anchors and the
trailing goal pointer byte-for-byte.

## Image lookup and replay

Auto image routing bounds its host model-catalog lookup to 2 seconds. Concurrent
and later requests share one bounded promise per plugin generation or config
reset, including failed or timed-out results. Those results mean unknown, not
`false`. Image routing keeps that unknown until a fresh generation or config
reset so a late lookup cannot change historical relay text between requests.
The separate catalog-existence lookup used for saved model pins retries after
failed, timed-out, empty or unparseable reads. An older unknown result clears
only its own cache slot and cannot evict a newer lookup. Native live-profile
refresh resets the pin cache, not the image-routing decision.

Freshly replayed historical images still decode and hash on every request. Their
content-addressed workspace files remain the durable deduplication memo; no
historical decode cache or second image ledger is added. For `H` warm regular-file
candidates, the candidate-path checks shrink from the source-derived baseline of
`2H` `lstat` calls plus `H` existence checks to `H` `lstat` calls and no existence
checks or writes. The focused regression warms four historical images and checks
these candidate-filtered counts across three fresh replays with later turns,
including byte-identical historical transformations. Parent/session symlink
guards and `.gitignore` checks still run; filenames, digests and nudges are
unchanged. Hard candidate-metadata errors leave the image inline without writing
or unlinking an indeterminate path; exclusive-create races still advance the
bounded collision suffix. This is a narrow filesystem-operation reduction, not a reduction in
the `H` decodes/hashes per replay or an end-to-end latency claim.

Native media storage does not replace this persistence on default OpenCode
2.6.0+ releases: `media_blob` is enabled by default only in dev/local builds, and
the context hook receives inline Media without a structured exact
attachment-to-path map. Slim does not infer paths from neighboring text or enable
host flags to obtain them. Native media reuse is not claimed here.

## Optional implementations

The server entry keeps shared coordination in small leaf modules. Optional
implementations load inside their existing activation gates instead of through
hook, tool or utility barrels:

- `backgroundJobs.mode: "native"` loads thin host-read controls and the child
  report; `"off"` loads neither implementation.
- `autoUpdate: false` skips loading the v1 update implementation. On v2 the
  v1 server updater is never loaded
  (it cannot install there and its toast is a shim no-op); the host owns
  package management and the TUI notice. Tool guards follow their existing
  hook switches. When every post-tool consumer is off, the shared v1
  `tool.execute.after` hook is absent; on v2 the bridge keeps that hook only
  while it actually owns admission captures (routing enabled).
- Disabling both AST tools skips their shared implementation. ACP loads only
  when at least one enabled wrapper can use `acp_run`; disabling that tool also
  removes its unusable wrapper agents. Each wrapper can omit its generated
  routing prompt without removing the tool.
- Selected Marketplace packages initialize at startup. With an empty selection,
  management tools stay registered and resolve one shared service on the first
  validated, authorized, non-aborted call; failed initialization can be retried.
  This shifts startup work to first use, not an end-to-end speedup.
- The image relay loads only for `image_routing: "auto"`. It checks image
  identity before full payload extraction, skipping full-payload base64 decodes
  for non-image PDF/audio attachments. Untyped media keeps signature-based
  rescue, and non-image parts stay inline. Phase reminders require the Slim
  Orchestrator. Deepwork goal and Council injections load only when enabled.
- Without consumers, Slim skips the associated message and tool work.
  `generate` applies request options and does no work if the finalized agent
  roster needs none; `compaction` is registered for tagged
  injections, and `prompt` for package admission and child permission ceilings. With no
  bundled skills to register or legacy disk copies to clean up, Slim skips its
  skill transform.
- Council seat assembly loads only when the Council agent is present. It wraps
  the native `subagent` executor with a cancellable join over the exact seats;
  the host still owns child creation, permissions, completion and recovery.
  Interview and Marketplace retain their gates, with one Interview owner per
  host. The v2 Interview bridge forwards status/execution/text only for sessions
  it owns or is currently admitting; session deletion always reaches cleanup.
- Disabled Companion startup uses a small cleanup module. It still disposes
  managers from earlier generations when no state file exists; persisted state
  uses the original manager's locking and pruning path.

Fallback retains the manager required by explicit preset applications and saved
session bindings on v2, even with the file watcher off.
Disabling the `foreground-fallback` hook removes that implementation entirely.

Both contracts on the thin TUI entry check the environment and `tui` gate before
loading the render stack. Public entry paths are unchanged and ESM chunks ship
with the package; release verification checks every relative static and dynamic
import target.

These are cold-start savings. ESM modules already evaluated in a process cannot
be unloaded by a later configuration change. Disposal stops owned work; start a
fresh host process to measure the full memory benefit of a smaller feature set.

## Prompt size

Default agent prompts retain roles, routing and workflow constraints without
repeating native delegation syntax, continuation or completion mechanics. The
native `subagent` tool renders permitted, visible IDs with their descriptions
and routing criteria. OpenCode owns system construction, serialization and
Skill access. Slim does not reappend agent systems or rewrite aliases in user
text. Hidden Council seat names are supplied by the keyword-triggered reminder,
not the standing prompt. The phase reminder stays on the first eligible
message. See [Cache Verification](cache-verification.md).

## State and events

Native event batches coalesce recorder writes and projection work into one
locked commit. Cross-process locks, atomic
publication, retries and per-owner disposal remain in place.

The v2 event subscription freezes the union required by enabled consumers.
Identity, move and deletion events always serve permissions and cleanup.
Lifecycle events follow status consumers; step events follow fallback or cache
telemetry. Forms and permission wait events follow Companion, and Interview
adds its text streams. With the sidebar off, event fan-out also skips TUI
snapshot batches.

## Verification

Focused tests count reads/derivations and exercise file replacement, malformed
configuration, admission identity, event selection and publication. Image tests
use deterministic timers for bounded catalog lookup and count candidate-path
filesystem calls on fresh warm-history replays. Prompt
snapshots and prefix-stability properties guard model-facing bytes. Build and
packed-artifact checks cover lazy imports. `bun run verify:optional-loading`
runs the built server entry in fresh processes, comparing evaluated module
bytes, registrations, heap/code stats and disposal across isolated feature
matrices. Operation counts and emitted bytes are not CPU, RSS or end-to-end
latency benchmarks.

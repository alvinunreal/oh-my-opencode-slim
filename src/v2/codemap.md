# OpenCode 2 adapter

Slim requires **OpenCode 2.6.0+**. `src/plugin.ts` exports `{ id, setup }`
and loads `setup.ts`, which adapts the shared factory's registrations into
OpenCode 2 domains and finalizes the agent registry from pre-mutation host
snapshots. It never invokes a V1 `config()` or `chat.headers` hook; this is an
internal calling convention, not a V1 runtime entry point. `types.ts` mirrors
the consumed Promise hook surface;
`mirror-conformance.ts` checks it against `@opencode/plugin` 2.6.0 at typecheck.
That pin is not integration coverage for every provider or unreleased host.

[Installation](../../docs/installation.md) covers package loading and upgrades;
[Background Orchestration](../../docs/background-orchestration.md) and
[Tools](../../docs/tools.md#background-task-control) own the lifecycle and
control contracts. The host owns execution, Jobs, delivery and recovery. Slim
keeps no child-job ledger or secondary completion path.

## Setup and policy

- The server imports `../tui-state` only when the sidebar gate is enabled
  (or `runtime.sidebarEnabled` on the shared factory), so a sidebar-disabled
  host never loads the state recorder/projection code.
- Reduced TUI/registration-only contexts skip server activation. Full setup
  registers the MCP transform before the agent transform. The callbacks capture
  host namespaces and then freeze the finalized managed registry, without forcing
  `ctx.agent.list()`. A missing required transform, premature finalization or
  session-hook registration failure does not silently run incomplete policy.
  Managed prompt admission fails closed until registry readiness.
- `adapters.ts` maps ordered `bash`/`task` declarations to native `shell`/`subagent`
  rules, retaining order. `execute` is a separate Code Mode action, not an inner
  tool grant. Dynamic asks use native `permission.assert`; a reduced host without
  it cannot enforce those asks. Configured host MCP entries win their
  namespace; built-in servers fill missing keys and are not filtered by any
  registration-time selector.
- `createPermissionRulesBridge` in `setup.ts` applies Marketplace capabilities
  from finalized host rules plus the original native session rules. Host
  metadata preserves that original list before replacement, and owned markers
  restore it when leaving a package, including after restart. Inherited markers
  never restore an ancestor's original list over a child's inherited rules.
  Ordinary unmarked sessions receive no policy compilation or permission writes.
  The request guard verifies actual package identity; resumed Jobs verify the
  durable ceiling without changing a previously built tool catalog. A failed
  native policy read rejects admission. Native managed policies remain final.
- Prompts, native permissions, and agent/MCP/Skill registrations are
  frozen for a generation. Native OpenCode `skill.use`/`mcp.use` policies and
  `agents.<id>.permissions` rules remain the user controls for Skill/MCP access;
  role defaults precede those native rules; Marketplace manifest ceilings still
  cap package agents. Per-request dependency checks use the requesting package's
  canonical/display identity; a missing dependency does not block ordinary or
  other package agents. Foreign agents
  keep their native configuration. Startup and refreshed profiles share config
  snapshots; a failed refresh retains the last valid state. Marketplace reports
  desired/live differences, not a claimed host reload. A native reload creates
  a new generation and disposes owned resources; ESM module state can survive.
  See [Runtime efficiency](../../docs/runtime-efficiency.md).

## Host session calls

`client-shim.ts` exposes only capabilities present on the host. It maps the
shared factory's session operations without inventing successful results:

| Shared factory call | Native contract |
|---|---|
| `session.get` | Native identity/state lookup; forwards the read abort signal |
| `experimental_v2.wait` | Native `session.wait` idle barrier with the caller's signal |
| `experimental_v2.listSessions` | One native `session.list` page for parent-scoped `task_status` title searches |
| `session.abort` | `session.interrupt({sessionID, resume: false})`; acceptance does not prove cleanup |
| `session.messages` | `session.context`, retaining finish/error data and lifecycle markers; full-context reads forward the abort signal |
| `session.prompt` | Steer by default; `noReply` means queue with `resume: false` |
| `session.list` | Consume cursor pages through the terminal page within 1,000 sessions / four seconds; never return an incomplete inventory |

An explicit agent in a shared-factory prompt asserts the stored session agent;
it does not select another one. Plugin-initiated submissions must preserve
session identity. Unverified ownership and unsupported per-call model/variant
changes fail before admission. The synchronous `beforeSend` check runs after
identity validation and is not forwarded to the host. `session-submit.ts`
shares native command-marker submission between command and Interview paths.

## Request shaping

- Tool registration serializes plain argument shapes through the project's
  existing Zod instance so descriptions and constraints survive; OpenCode owns
  validation and request serialization. The converter loads only with enabled
  Slim tools.
- `prompt` observes external intent before awaits, admits child permission and
  inference policy, and tracks internal admissions separately. Native
  `session.model.request` can stamp the Copilot internal-initiator header only
  for supported request kinds when the factory's explicit
  `v2.chatHeadersEnabled` gate is on.
- `context` replays command markers, applies active message transforms and sets
  inference options. Native identity or stored `agent-switched` markers provide
  user attribution. Council checks historical caller IDs against the native
  primary catalog on demand. Agent aliases do not rewrite user text.
- `generate` is only registered for inference options and does not replay
  message transforms.
  The host owns system construction and serialization in both hooks. Slim does
  not append another Orchestrator prompt or flatten native system parts.
- With tagged injectors enabled, `compaction` strips their reminders without discarding native replay
  metadata or results. Council follows the host checkpoint template instead of
  its normal report format. When tagged content is present, the context bridge
  copies the last eligible part for one ephemeral cache hint, skipping volatile
  messages. See [Cache Verification](../../docs/cache-verification.md).
- `retry` steers native decisions when foreground fallback is available,
  including content-filter refusals. Terminal refusal recovery correlates the
  failed step; no-route recovery correlates the execution with its anchor.
  Both reuse the session, and child completion stays native.

## Delegation and events

`delegation.ts` normalizes native `subagent` parameters for shared before/after
hooks, translating edits back. Before-hook rejection reaches the host. After
hooks preserve error versus completion and are omitted when no consumer or
preset admission capture needs them. Council's executor wrapper joins the
listed seats through native `session.wait` with the tool call's abort signal,
then re-reads owned terminal evidence before dispatch. Preset admission is
consumed before the join; the finalized Council predicate also guards calls
until registry replay installs the wrapper. Missing waits, unknown evidence,
and an empty successful set reject synthesis. This works independently of
Slim task controls and adds no child-job ledger.

`event-subscription.ts` freezes the needed event types. `event-adapter.ts`
passes raw events first and maps their `data` to the shared consumers' shapes:

- Native execution events supply busy/terminal observations and preserve the
  host timestamp as `activityAt`; shutdown interruption is raw-only. A consumer
  of both mapped idle forms must be idempotent, as must permission consumers
  that see raw and mapped forms of the same request.
- Identity, move and deletion serve policy, directory scope and cleanup;
  mapped deletion carries the ID spellings the existing consumers use.
- The Interview bridge filters unrelated status/execution/text events before
  per-session state handling; deletion bypasses that ownership filter.
- `session.step.ended` supplies per-request cache telemetry, not cumulative
  usage. Refusal evidence uses correlated started/failed step events.
- Companion receives selected permission/form events. MCP elicitation forms
  owned by the global sentinel session are not mapped to session questions.
  Interview subscribes to text events only while enabled.

## Session presets and TUI

`session-presets.ts` persists resolved inference bundles, not permissions.
`backgroundJobs.mode: "off"` defaults `sessionPresetRouting` off: no store,
profile bridge, session RPC or preset executor wrapper. Council's join remains
active when Council is configured. Only routing, the sidebar, or
fallback with live config refresh or selected Marketplace agents need a profile
seed. Otherwise fallback uses the finalized registry's chains. Foreign native
targets do not receive Slim bindings or chains.

`admission-view.ts` shares validated identity and binding facts with profile
capture. Direct children inherit the parent's bundle before their first
request. A same-agent continuation can take a changed parent profile via the
native progress hook; an independently applied child bundle still governs its
future delegations. Native submit precedes the snapshot commit. A commit
failure reports an error without claiming the submitted run did not start.
[Preset Switching](../../docs/presets/preset-switching.md) owns user-visible
scope and persistence semantics.

`preset-command.ts` applies a session binding and returns feedback through
command rejection (no non-turn result channel). The TUI `/preset` paths use
the same apply helper via RPC or write the global default and request refresh.
`disabled_commands: ["preset"]` removes UI/command/RPC entry points, not internal
admission. TUI commands use the host keymap provider and dialogs;
`question-timeout-tui.ts` handles eligible forms only in an attached Slim TUI.
Panes require the shared service or an explicit `--server` (see
[deployment modes](../../docs/multiplexer-integration.md#deployment-modes)).

## Verification

- `mirror-conformance.ts`: compiled hook/type membership.
- `setup-feature-gates.test.ts`, `permission-rules-bridge.test.ts`, and
  `setup-command.test.ts`: gates, identity, child-policy and request bridges.
- `src/hooks/cache-safety.property.test.ts` and snapshots: rendered prefix safety.
- `scripts/verify-v2-native-lifecycle.ts`: packed plugin against its specified
  real host and mock provider, including off-mode Council and Observer.

Mock inference does not establish real model quality, TUI visibility, Companion
behavior or recovery exactly-once for external effects.

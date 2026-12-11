# OpenCode 2 adapter

Slim requires **OpenCode 2.4.3+**. `src/plugin.ts` exports `{ id, setup }`
and loads `setup.ts`, which adapts the shared factory's V1-shaped hooks into
OpenCode 2 registrations. This is an internal calling convention, not a V1
runtime entry point. `types.ts` mirrors the consumed Promise hook surface;
`mirror-conformance.ts` checks it against `@opencode/plugin` 2.4.3 at typecheck.
That pin is not integration coverage for every provider or unreleased host.

[Installation](../../docs/installation.md) covers package loading and upgrades;
[Background Orchestration](../../docs/background-orchestration.md) and
[Tools](../../docs/tools.md#background-task-control) own the lifecycle and
control contracts. The host owns execution, Jobs, delivery and recovery. Slim
keeps no child-job ledger or secondary completion path.

## Setup and policy

- Reduced TUI/registration-only contexts skip server activation. Full setup
  registers the MCP transform before the agent transform. The callbacks capture
  host namespaces and then freeze the finalized managed registry, without forcing
  `ctx.agent.list()`. A missing required transform, premature finalization or
  session-hook registration failure does not silently run incomplete policy.
  Managed prompt admission fails closed until registry readiness.
- The server imports `../tui-state` only when the sidebar gate is enabled
  (or `runtime.sidebarEnabled` on the shared factory), so a sidebar-disabled
  host never loads the state recorder/projection code.
- Bundled skills are registered through `ctx.skill.transform`: the builder
  reads each `SKILL.md` body and frontmatter metadata at setup and passes them
  in-process; the host inserts the content only when a skill is invoked. This
  is not a zero-memory design — the builder holds those payloads.
- Marketplace tools follow both the feature gate and `disabled_tools`. At
  startup `getMarketplaceService()` constructs the service only when packages
  are selected; otherwise enabled tool schemas stay available and the first
  validated call resolves the service on demand.
- `adapters.ts` maps ordered `bash`/`task` declarations to native `shell`/`subagent`
  rules, retaining order. `execute` is a separate Code Mode action, not an inner
  tool grant. Dynamic asks use native `permission.assert`; a reduced host without
  it cannot enforce those asks. Configured host MCP entries win their namespace.
- The permission-rules and prompt bridges in `setup.ts` apply child policy
  before first inference via `session.update({sessionID, permissions})`, which replaces
  the session rules. Project the finalized host policy and Slim-owned ceilings;
  do not replay old allows over stricter rules or widen resource exceptions.
  Host `experimental.policies` denies remain final. Identity/agent changes can
  trigger reprojection; unresolved required identity or policy admission fails.
- Prompts, permissions, registrations, and Skill/MCP grants are frozen for a
  generation. Foreign agents keep their native configuration. Startup and
  refreshed profiles share config snapshots; a failed refresh retains the last
  valid state. Marketplace reports desired/live differences, not a claimed host
  reload. A native reload creates a new generation and disposes owned resources;
  ESM module state can survive. See [Runtime efficiency](../../docs/runtime-efficiency.md).

## Host session calls

`client-shim.ts` exposes only capabilities present on the host. It maps the
shared factory's session operations without inventing successful results:

| Shared factory call | Native contract |
|---|---|
| `session.get` | Native identity/state lookup; forwards the read abort signal |
| `experimental_v2.wait` | Native `session.wait` idle barrier with the caller's signal |
| `session.abort` | `session.interrupt({sessionID, resume: false})`; acceptance does not prove cleanup |
| `session.messages` | `session.context`, retaining finish/error data and lifecycle markers; full-context reads forward the abort signal |
| `session.prompt` | Steer by default; `noReply` means queue with `resume: false` |
| `session.update` | Update title |
| `session.list` | Consume cursor pages through the terminal page within 1,000 sessions / four seconds; never return an incomplete inventory |
| `session.delete` | Native remove |

An explicit agent in a shared-factory prompt asserts the stored session agent;
it does not select another one. Plugin-initiated submissions must preserve
session identity. Unverified ownership and unsupported per-call model/variant
changes fail before admission. The synchronous `beforeSend` check runs after
identity validation and is not forwarded to the host. `session-submit.ts`
shares native command-marker submission between command and Interview paths.

## Request shaping

- `prompt` observes external intent before awaits, admits child permission and
  inference policy, and tracks internal admissions separately. Native
  `session.model.request` can stamp the Copilot internal-initiator header only
  for supported request kinds when `chat-headers` is enabled.
- `context` replays command markers, applies active message transforms and sets
  inference options. Native identity or stored `agent-switched` markers provide
  user attribution. Council checks historical caller IDs against the native
  primary catalog on demand. Agent aliases do not rewrite user text.
- `generate` is only registered for inference options and does not replay
  message transforms.
  The host owns system construction and serialization in both hooks. Slim does
  not append another Orchestrator prompt or flatten native system parts, and it
  registers no `experimental.chat.system.transform` injection; the system prompt
  is assembled natively from the finalized agent registry.
- With tagged injectors enabled, `compaction` strips their reminders without discarding native replay
  metadata or results. Council follows the host checkpoint template instead of
  its normal report format. When tagged content is present, the context bridge
  copies the last eligible part for one ephemeral cache hint, skipping volatile
  messages. See [Cache Verification](../../docs/cache-verification.md).
- `retry` steers native decisions when foreground fallback is available. Refusal
  and no-route continuations use the latest user, synthetic or completed
  compaction anchor. They reuse the same session; child completion stays native.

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
- `session.step.ended` supplies per-request cache telemetry, not cumulative
  usage. Refusal evidence uses correlated started/failed step events.
- Companion receives selected permission/form events. MCP elicitation forms
  owned by the global sentinel session are not mapped to session questions.
  Interview subscribes to text events only while enabled.

`interview-bridge.ts` exposes a lazy `service` getter and a `submitService`
facade that never forces construction. Default hosts create the manager on the
first interview command/context, so unrelated sessions accumulate no execution
state. An explicit dashboard, configured port, or adopted server keeps the
manager eager. A constructed manager owns the full `session.deleted` path; a
cold bridge releases durable document ownership directly through
`releaseInterviewDocumentsForSession`.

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

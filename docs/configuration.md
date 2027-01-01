# Configuration Reference

Core settings, feature switches, and configuration precedence for the current
OpenCode 2.6.0+ plugin. The generated
[`oh-my-opencode-slim.schema.json`](../oh-my-opencode-slim.schema.json) lists
accepted fields and types. Feature-specific settings live in the guides linked
below; they are not separate configuration systems.

## Config Files

| Location | Purpose |
|---|---|
| `<user-config>/opencode.json[c]` | Native OpenCode providers, permissions and `plugins` registration |
| `<user-config>/oh-my-opencode-slim.json[c]` | User-wide Slim agents, presets and optional features |
| `<directory>/.opencode/oh-my-opencode-slim.json[c]` | Project and ancestor overrides |

Slim looks first in `OPENCODE_CONFIG_DIR` when set, then in
`$XDG_CONFIG_HOME/opencode` (or `~/.config/opencode`). It reads the first user
file found, not both. Writes target the configured user directory. JSONC accepts
comments and trailing commas; `.jsonc` wins within a directory. Use
`{env:NAME}` for environment substitution; an unset value is empty.

Loading order is user configuration, then ancestor project configurations from
the filesystem root down to the current directory. Closer layers override
matching values, preserving unrelated settings. Objects merge; ordinary arrays
replace inherited arrays. Presets have the rules below.
Only ancestors are inherited, not siblings. Projects under `$HOME` also inherit
`~/.opencode`, which can override matching user-wide settings.

**Trust every inherited directory.** Project configurations and prompt files can
change agents, permissions and executable ACP commands. Set
`OPENCODE_DISABLE_PROJECT_CONFIG=true` or `1` to disable project configuration,
prompt and local-skill discovery while retaining user configuration.

Configuration writes preserve symlinks and update their resolved targets.
Dangling or unresolvable links make the write fail. Backups are written beside
the configuration path. Marketplace project-scoped writes target the current
project, never an ancestor.

| Environment variable | Effect |
|---|---|
| `OPENCODE_CONFIG_DIR` | Preferred user configuration directory |
| `XDG_CONFIG_HOME` | Base of the default user configuration directory |
| `OH_MY_OPENCODE_SLIM_PRESET` | Override the configured preset selection |
| `OPENCODE_DISABLE_PROJECT_CONFIG` | Skip project configuration, prompts and project Skill discovery |
| `OH_MY_OPENCODE_SLIM_DISABLE` | `1`, `true`, `yes` or `on` skips all Slim setup; OpenCode still loads the package |

Run `oh-my-opencode-slim doctor` from the project to inspect discovered layers
and warnings. Unreadable or invalid layers are normally skipped without losing
other layers. Explicit unsupported host settings instead refuse startup with
the source path before merging; a nearer override cannot hide them. See
[Upgrading](installation.md#upgrading).

Configuration snapshots revalidate file identity and referenced environment
values. See [Runtime Efficiency](runtime-efficiency.md) for cold-loading and
refresh costs.

## Minimal Setup

Merge this into an existing Council/Observer configuration to use those
specialists with OpenCode's own primary agent. Keep your vision-capable
Observer model and `council.presets`:

```jsonc
{
  "backgroundJobs": { "mode": "off" },
  "tui": false,
  "autoUpdate": false,
  "liveConfigRefresh": false,
  "interview": { "enabled": false },
  "marketplace": { "enabled": false },
  "companion": { "enabled": false },
  "disabled_agents": [
    "orchestrator",
    "explorer",
    "oracle",
    "designer",
    "fixer",
    "councillor",
  ],
  "replaceBuiltinSubagents": false,
  "disabled_commands": ["deepwork", "reflect"],
  "disabled_hooks": [
    "phase-reminder",
    "foreground-fallback",
    "deepwork-goal",
    "chat-headers",
    "cache-monitor",
    "tool-loop-guard",
    "search-path-guard",
    "absolute-path-rescue",
    "apply-patch",
  ],
  "disabled_tools": [
    "webfetch",
    "ast_grep_search",
    "ast_grep_replace",
    "acp_run",
  ],
}
```

OpenCode selects the default primary. Set `default_agent` in `opencode.json[c]`
to choose it explicitly, and switch any existing session that still selects the
removed Slim Orchestrator. A native agent with the same ID is not removed.
Use [native delegation permissions](#native-delegation-permissions) to restrict
which specialists that primary can call. Keep `council-inject` for keyword
invocation. Observer's `auto` relay works from a non-vision primary; set
`image_routing: "direct"` to leave images inline and delegate files manually.
Restarts are required to measure cold-start savings: an already evaluated ESM
module stays loaded even after its hooks are disposed.

Observer, Council, and Councillor deny every Skill by default because they hold
no role grants. To deny a Skill or MCP for all agents, add an OpenCode
`skill.use` or `mcp.use` policy to `opencode.json[c]`; per-agent Skill and MCP
access uses native `agents.<id>.permissions` rules in `opencode.json[c]`. See
[Skills](skills.md#skills-assignment) and [MCPs](mcps.md).

### Implied switches

| Switch | Additional disables normally unnecessary |
|---|---|
| `tui: false` | `sidebar: false`, `/killall`, `/subagent`, TUI `/preset`, pane settings |
| `interview.enabled: false` | `/interview`, `/implement`, `interview_submit_state` |
| `marketplace.enabled: false` | `marketplace_inspect`, `marketplace_manage` |
| `backgroundJobs.mode: "off"` | Four Slim task tools; session routing unless explicitly enabled |
| Disabled `foreground-fallback` hook | `fallback.enabled: false` |

These implications are one-way. Keep a granular disable if its feature remains
active, or as an explicit veto against a nearer layer enabling that feature.

## Full Option Reference

### Core and feature switches

| Option | Default | Purpose |
|---|---|---|
| `preset` | Unset | Select startup agent configuration from `presets` |
| `presets` | Unset | Named agent configurations; optional single-parent `extends` |
| `agents` | Unset | Overrides shared across presets; unknown safe names define custom specialists |
| `setDefaultAgent` | `true` | Use the enabled Slim Orchestrator as the default unless a native default supersedes it. This switch does not disable the agent |
| `backgroundJobs.mode` | `"native"` | `native` registers Slim task controls; `off` registers none. Both use native execution |
| `sessionPresetRouting` | Follows task mode | Independently enable persisted per-session inference bindings; `native` defaults on, `off` defaults off |
| `replaceBuiltinSubagents` | `true` | Hide undeclared native `general`/`explore`; `false` keeps their host configuration |
| `freshForIndependentWork` | `false` | Native v2 `subagent` guidance: omit `sessionID` for a new deliverable, investigation, or verification scope; keep it for same-deliverable follow-ups and explicit resumes |
| `tui` | `true` | Enable all Slim TUI surfaces and server-side sidebar recording |
| `sidebar` | `true` | Sidebar switch (`boolean`) or object `{ enabled?, agentNameColor?, modelColor? }` for independent sidebar-local colors; other TUI features remain enabled when off |
| `compactSidebar` | `true` | Compact rather than expanded sidebar layout |
| `sidebarShowHiddenAgents` | `false` | Show Council internals as sidebar rows; registration and native agent visibility are unchanged |
| `liveConfigRefresh` | `true` | Watch configuration candidates for inference-profile refresh; no watcher is created without a consumer |
| `stripOrchestratorModel` | `false` | Omit Orchestrator `model`/`variant` from agent registration unless the selected resolved preset defines `orchestrator.model`; session selections and configured fallback entries are unchanged |
| `autoUpdate` | `true` | Enable Slim TUI update checks and notices; host package management is separate |
| `questionTimeoutMs` | Unset/`0` | Opt-in automatic answer for eligible unanswered questions; enabled range 60,000–2,147,483,647 ms |
| `image_routing` | Observer-dependent | `auto` relays supported attachments when native vision is unavailable; `direct` leaves them inline |
| `interview.enabled` | `true` | Enable the Interview subsystem |
| `marketplace.enabled` | `true` | Enable Marketplace operations and activation |
| `companion.enabled` | `false` | Enable the optional desktop Companion |
| `multiplexer.type` | `"none"` | Select an optional child-pane backend |
| `multiplexer.agents` | `["*"]` | Filter which subagents open panes, not which can run; see [Multiplexer Configuration](multiplexer-integration.md#configuration) |

`questionTimeoutMs` requires an attached Slim TUI with `tui` enabled. It answers
questions that permit custom responses, never permissions or closed-choice
requests. Restart the TUI after changing it; an already-open question is not
re-armed on restart.

`freshForIndependentWork` appends one guideline to the native v2 `subagent` tool
description. It never inspects or rewrites delegation arguments: the host starts
a fresh child when `sessionID` is omitted and continues the exact child when it
is present, so explicit resume keeps working. Reload the plugin after changing
this setting; starting a new session alone does not reload it.

Observer is disabled by default. Removing it from `disabled_agents` enables the
agent; configure a model that accepts images. When `image_routing` is omitted,
it resolves to `auto` with Observer enabled and `direct` otherwise. Explicit
`auto` requires Observer. Vision-capable request models keep their attachments
inline; `direct` leaves Observer available for manual delegation. Supported
pasted images saved under `.opencode/images/<session>/` remain until you remove
them. PDFs, remote-only images and tool-produced media are not automatically
saved by this relay.

Generated advisory dispatch grants and new image-relay nudges use Slim's resolved
Observer identity: `agents.observer.displayName`, with a host `displayName`
override taking precedence (for example, `vision` routes to `@vision`). Authored
legacy task maps and native permission rules keep their existing precedence and
are never retargeted. This identity resolution does not rewrite prompt text or
already-rendered relay text. When Slim omits Observer, it generates no dispatch
grant and the relay keeps attachments inline without saving them; a same-name
host or Marketplace agent is not a fallback target. Host Observer aliases must be
safe and unambiguous: wildcard, built-in/legacy aliases, and collisions with
configured agent identities are rejected.

### Disable lists

| Option | Effect |
|---|---|
| `disabled_agents` | Omits only Slim's registration for named agents; default `["observer"]`. A host agent with the same ID is not removed. Includes `orchestrator`; disabling bare `councillor` leaves `councillor-<seat>` agents available |
| `disabled_tools` | Skip Slim tool registration and implementation loading; native tools are unaffected |
| `disabled_hooks` | Stop the named interception/injection/observation hooks; see [Hooks](#hooks) |
| `disabled_commands` | Remove only the named Slim command; see [Slash Commands](#slash-commands) |
| `autoinvoke_skills` | Control whether registered bundled skills are advertised in the model's `<available_skills>` prompt list (`boolean`, `"*"` / `"!name"` filter list, or `{ "<skill>": boolean }`); `false` entries remain manually invocable |

Disabling Slim `webfetch` preserves the native tool. Disabling `acp_run` also
removes wrapper agents that cannot execute. Council is absent when unconfigured;
explicitly disabling `council` removes its seat chain too. Individual dynamic
`councillor-<seat>` agents can be disabled by exact name.

The retired `disabled_mcps` key is ignored with a warning; use an OpenCode
`mcp.use` policy in `opencode.json[c]` to deny MCP servers globally.

`disabled_agents` omits only Slim's registration; it does not remove a native
agent with the same ID. To recreate a disabled agent as a primary, define the
exact registered ID (for example `observer`) in a host `agent/<id>.md` and add
`agents.<id>.permissions` rules in `opencode.json[c]`. The last native
definition for an ID wins, and Markdown frontmatter in a directory is applied
after JSON in that same directory; put `disabled: true` in the last definition
you want to suppress. Run `/reload`, then verify the registry at `/api/agent`.

## Agent Settings and Presets

The same agent fields work under root `agents` and a preset. Put a value inside
presets when it should vary by lineup; root `agents` overrides every preset.

| Field | Meaning |
|---|---|
| `model` | Scalar `provider/model`, or a non-empty ordered chain of IDs / `{ id, variant }` entries |
| `variant` | Provider-specific variant; overrides the first chain entry's variant |
| `temperature` | Number 0–2; omission retains the host default |
| `options` | Provider-specific inference options |
| `inheritModelFrom` | `session` or `orchestrator`; follow the live model instead of a configured primary |
| `skills` | Registration-time Skill list using `"*"`, `"!name"`, `"!*"` (or `[]`); for Marketplace agents, sets explicit owner-granted Skills |
| `skills_add` | Skills to add on top of agent/manifest defaults or base `skills` |
| `skills_remove` | Skills or `"!name"` exclusions to remove; removal wins over `skills_add` |
| `skills_include_local` | Boolean; adds valid project-local `.opencode/skills` / `.agents/skills` (honors `OPENCODE_DISABLE_PROJECT_CONFIG`) |
| `mcps` | Registration-time MCP server list using `"*"`, `"!name"`, `"!*"` (or `[]`); for Marketplace agents, sets explicit owner-granted MCPs |
| `prompt` | Nonempty inline replacement; wins over a prompt file |
| `orchestratorPrompt` | Additional routing guidance for a non-Orchestrator specialist |
| `description` | Short description of when to delegate, shown in the native `subagent` roster |
| `displayName` | Unique user-facing alias, not a new canonical agent name |
| `color` | Six-digit hex or `primary`, `secondary`, `accent`, `success`, `warning`, `error`, `info` |

Slim accepts no per-agent `permission` field; an old key refuses startup.
Declare raw tool rules in `opencode.json[c]` under `agents.<id>.permissions`;
see [Agent Permissions](#agent-permissions). Per-agent Skill and MCP access can
be configured concisely with `skills`, `skills_add`, `skills_remove`,
`skills_include_local`, and `mcps` in Slim (compiled into registration defaults
before native rules, or owner grants for Marketplace agents) or directly via
native `agents.<id>.permissions` rules (`skill` actions for Skill IDs,
`<mcp>_*` actions for MCP namespaces). See [Skills](skills.md#skills-assignment)
and [MCPs](mcps.md).

### Preset inheritance

```jsonc
{
  "preset": "review",
  "presets": {
    "base": {
      "oracle": { "model": "provider/model-a" },
      "fixer": { "model": "provider/model-b" }
    },
    "review": {
      "extends": "base",
      "oracle": { "model": "provider/model-c" }
    }
  }
}
```

One parent is supported. Overlapping agent fields follow:

**ancestor preset < child preset < root `agents` < native host configuration**.

Inheritance cycles and missing parents are errors. New preset names use letters,
digits, `-` and `_`; reserved JavaScript properties and `__omo_*` are rejected.
Existing names outside that syntax remain selectable.

### Runtime Preset Switching

The configured `preset` selects startup agent settings. With session routing
enabled, `/preset <name>` applies resolved subagent inference settings to the
current session, not the global default. The TUI manager also offers **Global
default**, which writes configuration for sessions that have not yet bound.
Root sessions save the effective default before their first prompt unless you
already applied a preset. Those bindings survive configuration edits and
restarts. To adopt an edited definition, run `/preset <name>` again.
See [Preset Switching](presets/preset-switching.md) for scope and failure rules.

`sessionPresetRouting: false` skips the binding store, session RPC and native
executor wrapper without disabling static presets or global editing. With
routing off, children use registered agent settings. `disabled_commands:
["preset"]` removes command/RPC/editor entry points but is not the internal
routing switch. Live refresh only updates inference fields, not prompts,
permissions or registration; those require a new host generation.

For Orchestrator model precedence and session overrides, see
[Orchestrator model selection](#orchestrator-model-selection).

### Independent agent model inheritance

- A scalar `model` wins over `inheritModelFrom` in the same effective override.
- Inheritance without a model clears a lower-layer model, including a host
  model. Both sources follow the live session/Orchestrator selection.
- An array plus inheritance follows the live model while retaining the array as
  its fallback chain. The followed model is not retried as a chain candidate.
- An inline chain-head variant belongs to that model and is cleared during
  inheritance; set an agent-level variant when it should apply regardless.
- Without either field, normal precedence applies; unconfigured Fixer retains
  its Explorer-model default.
- Do not combine an array `model` with `inheritModelFrom: "session"` on
  Orchestrator if you want the array to set its agent default: the combined
  policy leaves the array for fallback rather than using its head as the agent
  default.

Independent specialists use their own chains. When choosing a model for a
new delegation, Slim skips models and variants missing from a known chat
catalog. It also skips providers abandoned by a confirmed parent fallback.
An unavailable inherited choice can use the specialist's chain if fallback is
enabled. With `foreground-fallback` in `disabled_hooks`, Slim still checks
the initial choice but never walks the chain.
Request/content-policy failures and manual selections do not mark a provider
as down. Explicit tool model overrides still go to OpenCode unchanged.

### Orchestrator model selection

By default, the first entry of Orchestrator's resolved `model` array is its
agent default. OpenCode uses an existing session selection first, then the
agent default if available, then its own default. For a new TUI session, a
valid pick remembered for the location and agent takes precedence over the
agent default. Applying a session preset changes delegation settings without
changing the running root's model.

The same array supplies ordered fallback candidates. If the selected model is
outside the chain, failover scans from the first configured entry, skipping
models already tried. The chain does not cap spending.

`/api/agent` shows the registered agent default, not the session's model. The
plugin's `foreground-fallback` logs show model switches, not a complete usage
history.

When `stripOrchestratorModel` applies, it can suppress a host-configured agent
default in the registered agent. It does not edit the config file.

### Agent Display Names

Aliases are normalized by trimming whitespace and an optional `@`. They must be
unique and cannot collide with canonical agent names. Mentions in the final
Orchestrator prompt and custom routing snippets use the configured display name;
TUI history, models and click targets stay keyed by canonical identity. Aliases
and configured colors are frozen until reload. Councillor color overrides
Council color for seats.

On OpenCode v2, the sidebar uses the visible agent's explicit `#RRGGBB` color
or the host's categorical palette in its default TUI design. An agent with
`displayName` uses the color of that visible host entry. Use a hex value to
set an explicit color in both places. Explicit hex colors also survive hidden
rows and configured rows missing from the live roster. V2 does not accept agent
color tokens such as `info` or `primary`. The v2 plugin API does not expose the
legacy design setting (`experimental.new-designs: false`), so automatic shades
may differ from native colors in that mode.

To style sidebar agent names and model labels independently without changing
OpenCode's prompt status line, set `sidebar` to an object with
`agentNameColor` and/or `modelColor` (e.g.
`{ "agentNameColor": "#f5a742", "modelColor": "muted" }`). Each field accepts
`#RRGGBB`, `"agent"` (default: follow each agent's resolved color), `"text"`,
`"muted"`, or a theme token (`primary`, `secondary`, `accent`, `success`,
`warning`, `error`, `info`). Omitting a field keeps the agent's color for that
surface.

## Prompt Overriding

Create replacement or append files under
`<user-config>/oh-my-opencode-slim/` or
`<directory>/.opencode/oh-my-opencode-slim/`:

| File | Effect |
|---|---|
| `<agent>.md` | Default replacement when no inline `prompt` exists |
| `<agent>_append.md` | Append after whichever base prompt wins |

### Prompt Lookup Precedence

Replacement and append files are resolved **independently**:

1. Current project's `<preset>/<agent>.md`, then `<agent>.md`.
2. Repeat that order in each ancestor, nearest first.
3. Preset files in the user search directories, in [config lookup order](#config-files).
4. Root prompt files in the same user search order.

The corresponding `_append.md` uses the same search. A nearer root file beats a
farther preset-specific file. Only the first file of each kind is used; ancestor
append files are not concatenated. A preset without an inline prompt can share
a root prompt file across lineups. Project discovery obeys the trust/disable
rules in [Config Files](#config-files).

### Prompt Composition Rules

The base is **inline `prompt` > resolved file > agent default**. When inline and
file prompts coexist, Slim warns that inline wins. Append text follows that
base, separated by two newlines. File and append inputs can come from different
locations. User-authored content is not shortened by stock prompt changes.

OpenCode owns the final registered `system` and renders the request. A native
`agent/orchestrator.md` replacement does not get Slim's prompt appended again.
Replacing the Slim base prompt leaves configured routing hints in place.
Neither form of replacement changes the keyword-triggered Council hook.

### Host Vocabulary in Custom Prompts

Use native `subagent`, `agent` and `sessionID` names in every supplied prompt:
inline strings, files, append files, custom/ACP routing and Council seat
guidance. Slim does not rewrite delegation vocabulary. Display-name substitution
is separate: it rewrites `@<internalName>` mentions in the final Orchestrator
prompt and routing snippets.

Put role-specific delegation criteria in the agent's `description`. OpenCode
includes it in the native `subagent` roster. Slim separately identifies hidden
Council seats, which are not in that roster.

### Custom Routing Guidance (`orchestratorPrompt`)

Non-Orchestrator agents can add routing guidance under a project-specific
section of the Orchestrator prompt. Use this for cross-agent policy rather than
repeating `description`. It is omitted for disabled agents. Start the guidance
with `@<agent-name>`; setting it on Orchestrator is rejected.

For an ACP wrapper, `acpAgents.<name>.orchestratorPrompt` accepts a string to
replace the default routing block, or `false` to omit it while keeping the
wrapper and `acp_run` available.

## Custom Agents

Unknown safe names under `agents` create specialist agents, not new primaries:

```jsonc
{
  "agents": {
    "reviewer": {
      "model": "provider/model",
      "prompt": "Review the named code; report evidence and risks, do not edit.",
      "description": "Use for focused code-risk reviews, not routine edits."
    }
  }
}
```

Custom agents need a model and cannot collide with built-in, ACP, display or
reserved Council-seat identities. Missing models are reported and skipped.
`librarian` remains a reserved alias for Explorer: explicit Explorer fields win;
use `explorer` in new configuration. Declare the custom agent's native
permissions separately under `agents.<id>.permissions` in `opencode.json[c]`.

## Agent Permissions

Slim registers each agent with role default rules at registration. After that,
OpenCode evaluates native global rules, then `agents.<id>.permissions`, then
session rules; the last matching rule wins. Slim accepts no per-agent
`permission` map; an old key refuses startup so it cannot silently drop or
loosen a layer. Remove it and declare native rules in `opencode.json[c]`:

```jsonc
{
  "agents": {
    "oracle": {
      "permissions": [
        { "action": "skill", "resource": "*", "effect": "deny" },
        { "action": "skill", "resource": "simplify", "effect": "allow" },
        { "action": "context7_*", "resource": "*", "effect": "allow" },
        { "action": "subagent", "resource": "*", "effect": "deny" }
      ]
    }
  }
}
```

Each rule has `action`, `resource`, and `effect` (`allow`, `ask`, or `deny`).
Use native action names: `shell`, `subagent`, `skill`, `read`, `edit`,
`external_directory`, or `<server>_*` for an MCP namespace. `resource` is `*`,
a Skill ID, an agent ID, or a command/path pattern. Slim's internal `bash` and
`task` names map to native `shell` and `subagent` in its role defaults only.

**Global allows can override role denies.** A global rule such as
`{ "action": "*", "resource": "*", "effect": "allow" }` is evaluated after
Slim's registration defaults and can reopen them. Prefer per-agent restrictions
in `agents.<id>.permissions`.

Ordinary agents get no child replay or session writes: child sessions inherit
the native policy and OpenCode evaluates it. Only Marketplace packages retain
manifest capability ceilings; see
[Marketplace](marketplace.md#customize-an-installed-agent).

### Evaluation order

1. Slim's role defaults and per-agent `skills*` / `mcps` selectors are
   registered with the agent.
2. Native global `permissions` rules follow.
3. Native `agents.<id>.permissions` rules follow.
4. Native session rules follow.

The last matching rule wins. Because native rules run after Slim registration,
Slim `skills` and `mcps` exclusions are registration defaults, not immutable
ceilings — a trailing native global `* allow` can widen past them, so add a
native per-agent deny in `opencode.json[c]` when you need a hard restriction.
Native `skill.use` and `mcp.use` policies still deny use at the final registry
or inventory. See [MCPs](mcps.md), [ADR-006](adr/006-per-agent-skill-and-mcp-selectors.md),
and [Marketplace](marketplace.md#customize-an-installed-agent) for package
ceilings.

### Native Delegation Permissions

Set ordered `subagent` rules in **OpenCode's** `opencode.json[c]`. For example,
permit only `fixer` when the active agent is `orchestrator`:

```jsonc
{
  "agents": {
    "orchestrator": {
      "permissions": [
        { "action": "subagent", "resource": "*", "effect": "deny" },
        { "action": "subagent", "resource": "fixer", "effect": "allow" }
      ]
    }
  }
}
```

Use the exact registered IDs, including a configured visible alias where used.
To keep Council under a restrictive policy, allow its synthesis agent and the
configured `councillor-<seat>` IDs as well. OpenCode enforces the rules even for
hidden seats. Slim's role defaults already deny nested dispatch for most agents;
these native rules refine that stance, and a global `*` allow can reopen it.

## Model fallback

Each entry in an agent's `model` array needs a `provider/model` ID. Slim warns
and drops invalid entries from agent and preset chains. If none remain, Slim
ignores that model override and keeps the rest of the configuration layer.

| Setting | Default | Effect |
|---|---|---|
| `fallback.enabled` | `true` | Enable automatic model-chain intervention |
| `fallback.maxRetries` | `3` | Host retries tolerated before advancing the chain; `0` advances immediately |
| `fallback.retryDelayMs` | `500` | Delay placed on the host retry decision after a model switch; `0` disables that delay |
| `fallback.reprobe.afterHours` | omitted | On v2, hold a confirmed fallback for this many hours, then try the original model on the next internal continuation |

`fallback.reprobe.afterHours` is opt-in and accepts any positive finite number.
Its clock is per session (so agents and sessions do not share probe attempts).
The original model is retried at the next internal continuation, including a
tool-call boundary, after the hold expires. An external user turn on the held
fallback restarts the hold when OpenCode runs it, not when it enters the queue.
An explicit model or variant selection clears the hold.
Transient provider failures return to the fallback and start another hold.
Permanent billing and policy/content-filter failures block further probes. No
background probe runs while the session is idle. This option is supported only
on OpenCode v2.

This is not native provider retry configuration or a wall-clock deadline. Slim
switches the model in place, leaving the host to retry the same turn. Request
rejections and spent allowance skip the retry budget; a host-announced wait
over 30 minutes bypasses it too. Authentication 401 gets one same-model retry
per turn before failover.

The chain is scanned from its head, excluding tried/request-rejected models and
providers abandoned by this session or its parent. Provider marks expire after
30 minutes; another provider-level switch refreshes the age. Independent children
keep their own chain. When no candidate remains, one last-entry retry may run;
otherwise the host decision is left unchanged. Spent-allowance providers do not
get that sticky retry. Short retry/per-minute wording is treated as a rate
limit, not permanent allowance exhaustion; free-tier billing errors remain
permanent billing errors.

The retry budget remains spent across model switches and new user turns. A
successful `stop`, `tool-calls` or `length` step, successful execution, session
deletion, or fresh descent from the configured primary re-arms it. Returning
through a fallback restore or landing on an exhausted primary is not itself
fresh recovery. Request-rejected models stay excluded until the next external
prompt even if other recovery resets occur.

When OpenCode sends a content-filter refusal to `session.retry`, Slim can
switch models and continue the same turn directly. Failed-step recovery remains
available when the host ends the step without retrying. The host reports child
completions; Slim adds no second completion notifier. A late switch is reconciled
only when the observed selection still matches its source or target; a newer
user-selected model is untouched.

`fallback.enabled: false` stops intervention but retains retry bookkeeping for
live/session-applied configuration. `disabled_hooks: ["foreground-fallback"]`
is the cold disable and removes the manager/hook entirely. Explicit retired
`continuationPolicy` or `initialRetryDelayMs` keys refuse startup with their
source path, even when the hook/task controls are off. Failed live refresh keeps
the last valid profiles. Remove the keys; see [Upgrading](installation.md#upgrading).

## Background Job Management

`backgroundJobs.mode` selects optional Slim controls, not child execution.
OpenCode owns spawn, continuation, steering, completion delivery and restart
recovery. See [Background Orchestration](background-orchestration.md) for
ownership and limits; [Tools](tools.md#background-task-control) owns tool usage.

## Hooks

| `disabled_hooks` value | What is stopped |
|---|---|
| `phase-reminder` | Fixed-anchor workflow reminder on the first eligible Orchestrator message |
| `council-inject` | First-keyword injection of the seat names and procedure; automatic seat assembly remains active |
| `deepwork-goal` | Disk progress-pointer reminder, once per compaction epoch |
| `foreground-fallback` | Model-chain manager and retry intervention |
| `chat-headers` | Slim Copilot internal-initiator HTTP header |
| `cache-monitor` | Observation-only prompt-cache warnings |
| `tool-loop-guard` | Repeated-call warning/blocking |
| `search-path-guard` | Search path preflight |
| `absolute-path-rescue` | Unambiguous recovery of guessed absolute paths |
| `apply-patch` | Native patch input validation/recovery |

Guards are optional protections: disabling them exposes raw host behavior.
Dedicated subsystem switches are not hook names. Unknown hook/command names
are stripped with warnings; a list consisting only of unknown names is treated
as unset so a lower layer's list still applies.

## Slash Commands

`disabled_commands` accepts `interview`, `implement`, `deepwork`, `reflect`,
`preset`, `killall` and `subagent`. A disabled command is neither registered nor
intercepted, leaving a same-named user command alone. Skill registration and
command registration are independent.

`killall` and `subagent` are TUI commands. `tui: false` removes the entire Slim
TUI surface; granular command disables leave other TUI features active. See
[Skills](skills.md) for workflow commands and [Preset Switching](presets/preset-switching.md)
for `/preset`.

## Feature Guides

| Feature | Authoritative details |
|---|---|
| Council lineup, synthesis and failures | [Council](council.md) |
| Skills and per-agent Skill permissions | [Skills](skills.md) |
| MCP servers and per-agent MCP permissions | [MCPs](mcps.md) |
| ACP process configuration and inner models | [ACP Agents](acp-agents.md) |
| Interview server/dashboard and questions | [Interview](interview.md) |
| Marketplace activation and package restrictions | [Marketplace](marketplace.md) |
| TUI panes, layouts and deployment modes | [Multiplexer Integration](multiplexer-integration.md) |
| Companion appearance, binary and compositor rules | [Companion](companion.md) |
| Enhanced fetch and extraction | [Webfetch](webfetch.md) |
| Native integration and verification | [OpenCode 2 adapter](../src/v2/codemap.md) |

## Invalid or Retired Settings

The option tables above contain active settings only. `doctor` reports retired
keys and unsupported host limits with their source paths. The plugin does not
provide a reusable-session pool, job board, alias authority, idle TODO scheduler,
wall-clock watchdog or concurrency queue. No line-count/token budget replaces
those retired mechanisms. Positive old concurrency/wall-clock limits refuse
startup because the native host does not enforce them for Slim.

Some older keys are discarded with warnings, and `managed` task mode is read as
`native` by the existing loader. This is not an equivalent implementation of
the retired feature. The removed global `disabled_skills` / `disabled_mcps`
switches are stripped with warnings: their old global exclusions no longer
apply, so configure native `skill.use` / `mcp.use` policies before upgrading to
avoid restoring access globally. Per-agent `skills`, `skills_add`,
`skills_remove`, `skills_include_local`, and `mcps` remain supported as
registration defaults (and Marketplace owner grants).
Per-agent `permission` keys (root `agents`, preset agents, and wrapped preset
agents) refuse startup with their source path. Replace them with `agents.<id>.permissions` rules in
`opencode.json[c]`. Review all inherited layers and remove obsolete settings;
see [Upgrading](installation.md#upgrading). Other unknown or invalid fields
make their configuration layer invalid.

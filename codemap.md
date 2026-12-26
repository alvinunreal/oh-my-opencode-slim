# Repository Atlas: oh-my-opencode-slim

## Project Responsibility

`oh-my-opencode-slim` is an OpenCode plugin that implements a specialist-agent operating model on top of the host runtime. Its core responsibilities include:

- Defining orchestrator and specialist agent factories with permission policies
- Loading layered plugin configuration and native per-agent permissions
- Exposing additional tools and MCP integrations
- Using native background delegation and providing terminal multiplexer visualization
- Injecting workflow-enforcement hooks plus runtime command handlers
- Shipping install-time skills and a bootstrap CLI

This codemap covers the plugin repository itself and excludes the nested `opencode/` upstream checkout.

## System Entry Points

| Path | Role |
|---|---|
| `package.json` | Package manifest, dependency graph, release scripts, published file list. |
| `src/index.ts` | Main plugin bootstrap: wires agents (incl. dynamic councillors), tools, MCPs, hooks, native task controls, interview support, cache monitor, TUI preset switching, and health checks. Does not touch multiplexer pane lifecycle (client-only). Published entry points use `src/plugin.ts` and expose only OpenCode 2 setup. |
| `src/cli/index.ts` | CLI entrypoint for installation/bootstrap workflows. |
| `src/config/schema.ts` | Source-of-truth runtime config schema used by validation and schema generation. |
| `src/config/runtime.ts` | Per-directory `RuntimeConfig` singleton: derived getters over the frozen plugin config, pre-mutation host-config snapshot, and preset/model overrides. |
| `scripts/generate-schema.ts` | Generates `oh-my-opencode-slim.schema.json` from the Zod config schema. |

## Repository Directory Map

| Directory | Responsibility Summary | Detailed Map |
|---|---|---|
| `src/` | Main application surface that composes plugin bootstrap, runtime model chains, hook orchestration, native task controls, and installer-facing code. | [View Map](src/codemap.md) |
| `src/agents/` | Agent factory layer for orchestrator and specialists (incl. dynamic `councillor-<name>` agents from council presets), including prompt/model overrides, task-rejection instruction, display-name normalization, permission shaping, and role default Skill/MCP grants. | [View Map](src/agents/codemap.md) |
| `src/cli/` | Installer, config editing, provider preset generation, and built-in skill installation. | [View Map](src/cli/codemap.md) |
| `src/config/` | Configuration schema, layered loaders, the depth-first preset resolver, compatibility migrations, constant tables, provider/model-ID schema, the `RuntimeConfig` runtime-state singleton, and role default grant tables. | [View Map](src/config/codemap.md) |

| `src/hooks/` | Aggregated runtime hook surface: prompt transforms, cache-safe injection, recovery logic, task-session aliasing, cache monitoring, orchestrator wake, and lifecycle policies. | [View Map](src/hooks/codemap.md) |
| `src/hooks/absolute-path-rescue/` | Rewrites misguessed absolute tool paths (read/list/glob/grep) by re-anchoring the longest workspace-suffix match; ENOENT-only, unambiguous existing candidates, never invents paths. | [View Map](src/hooks/absolute-path-rescue/codemap.md) |
| `src/hooks/apply-patch/` | Structured `apply_patch` parsing, matching, recovery, and rewrite pipeline. | [View Map](src/hooks/apply-patch/codemap.md) |
| `src/hooks/foreground-fallback/` | Interactive-session fallback control path for rate-limit or degraded foreground execution with event-driven agent mapping. | [View Map](src/hooks/foreground-fallback/codemap.md) |
| `src/hooks/phase-reminder/` | Message-transform reminder enforcing orchestrator workflow phases. | [View Map](src/hooks/phase-reminder/codemap.md) |
| `src/hooks/search-path-guard/` | Pre-checks `grep`/`glob` `args.path` validity in `tool.execute.before` and fails fast with an actionable error instead of upstream ripgrep noise. | [View Map](src/hooks/search-path-guard/codemap.md) |
| `src/hooks/tool-loop-guard/` | Detects byte-identical repeated tool calls per session; corrective warning at 3, hard block at 5, with task-lifecycle exemptions and per-turn wait-tool counting. | [View Map](src/hooks/tool-loop-guard/codemap.md) |
| `src/hooks/cache-monitor/` | Observation-only runtime watchdog over provider cache telemetry (`tokens.cache.read/write`) that warns on prompt-cache busts and frozen-prefix plateaus. | [View Map](src/hooks/cache-monitor/codemap.md) |
| `src/interview/` | `/interview` feature: per-session and dashboard prompt/state orchestration, persistence, local UI, and cross-process coordination. | [View Map](src/interview/codemap.md) |
| `src/mcp/` | Built-in MCP registry and per-provider MCP definitions. | [View Map](src/mcp/codemap.md) |
| `src/multiplexer/` | Terminal multiplexer abstraction layer: backend selection plus tmux/zellij/herdr/rex/kitty/wezterm/orca/cmux-tui adapters. Pane lifecycle (admission, spawn, stable-idle close, rebuild, optional leftover sweep) runs in the TUI client process under `client/`; the server does not participate. | [View Map](src/multiplexer/codemap.md) |
| `src/multiplexer/tmux/` | tmux backend implementation for pane lifecycle and layout management. | [View Map](src/multiplexer/tmux/codemap.md) |
| `src/multiplexer/zellij/` | zellij backend implementation for tab/pane lifecycle. | [View Map](src/multiplexer/zellij/codemap.md) |
| `src/multiplexer/herdr/` | herdr backend implementation for pane lifecycle. | [View Map](src/multiplexer/herdr/codemap.md) |
| `src/multiplexer/rex/` | Superlogical Rex adapter: explicitly scoped parent-block splits and child-block close; no equalization or crash-leftover sweep. | [View Map](src/multiplexer/rex/codemap.md) |
| `src/multiplexer/cmux/` | cmux new-generation TUI adapter only; no dedicated lifecycle, global state registry, or close policy. | [View Map](src/multiplexer/codemap.md) |
| `src/multiplexer/client/` | Per-client pane lifecycle core in the TUI client process: admission, event filtering, readiness gating, stable-idle close, busy rebuilds, reconnect backfill, crash-leftover sweep, pane-title metadata, and diagnostics. | [View Map](src/multiplexer/client/codemap.md) |
| `src/skills/` | Bundled install-time OpenCode skills shipped as static payloads. | [View Map](src/skills/codemap.md) |
| `src/skills/codemap/` | Repository-mapping skill package and codemap state-management script. | [View Map](src/skills/codemap/codemap.md) |
| `src/skills/clonedeps/` | Workflow-only dependency source mirroring skill that routes discovery/ref resolution through explorer and direct orchestrator git operations. | [View Map](src/skills/clonedeps/codemap.md) |
| `src/skills/simplify/` | Behavior-preserving simplification skill package. | [View Map](src/skills/simplify/codemap.md) |
| `src/tools/` | Tool factory surface for AST-grep, smartfetch, ACP, and task lifecycle controls (cancel/status/result/revive/wait-for-user, plus the v1-only amendment channel `task_message`), plus shared task-status policy and activity trackers and on-disk preset-switching helpers. | [View Map](src/tools/codemap.md) |
| `src/tools/ast-grep/` | AST-grep binary management and AST-aware search/replace tool flow. | [View Map](src/tools/ast-grep/codemap.md) |
| `src/tools/smartfetch/` | Fetch/extract/cache pipeline for web content and binary persistence. | [View Map](src/tools/smartfetch/codemap.md) |
| `src/utils/` | Cross-cutting helpers: logging, session metadata, live session-status reads, in-process opencode client access, task parsing, env, compat/zip, and client call-shape contracts. | [View Map](src/utils/codemap.md) |
| `src/v2/` | OpenCode 2 adapter: bridges the shared plugin factory into OpenCode’s promise-plugin transform/runtime-hook API. Loaded via `default.setup`. | [View Map](src/v2/codemap.md) |
| `scripts/` | Build/release validation and generated-artifact maintenance scripts. | [View Map](scripts/codemap.md) |
| `src/generated/` | Generated build metadata (`build-info.ts` via `scripts/gen-build-info.ts`); never edit by hand. | [View Map](src/generated/codemap.md) |
| `src/companion/` | Plugin-side state manager, installer/updater, and pinned native release metadata. Rust/media/builds/releases live in the separate [oh-my-opencode-companion](https://github.com/alvinunreal/oh-my-opencode-companion) repository, with its crate at the root. | [View Map](src/companion/codemap.md) |

## Runtime Control Flow

1. **Plugin startup**
   - OpenCode loads `src/plugin.ts` through `default.setup`.
   - Config is loaded and normalized through `src/config/`; the `RuntimeConfig` singleton captures the pre-mutation host config.
   - Agent definitions (incl. dynamic councillors) are produced by `src/agents/`.
   - Tool factories from `src/tools/` and MCP definitions from `src/mcp/` are registered.
   - Hooks from `src/hooks/` are attached; the observation-only cache monitor is created only when its `disabled_hooks` entry is absent.
   - OpenCode owns child execution and Slim registers thin host-read controls. Interview support, TUI preset switching, and the init health check are initialized per their own gates. Each optional subsystem is skipped entirely when its master switch is off (`backgroundJobs.mode`, `interview.enabled`, `marketplace.enabled`, `autoUpdate`); the TUI surface/state follows `tui` (with `sidebar` narrowing it) and the live config watcher follows `liveConfigRefresh`. The server imports the sidebar state module only when the sidebar gate is enabled. (Multiplexer pane lifecycle is initialized by the TUI client in `src/tui.ts`, never by the server entry.)

2. **Interactive request handling**
   - The orchestrator prompt drives routing decisions.
   - Tool calls resolve through `src/tools/` or built-in OpenCode tools.
   - OpenCode assembles and serializes the registered agent system prompt. Slim's feature hooks can project command and message content or repair tool calls.
   - Prompt content is injected only through the cache-safe helpers in `src/hooks/cache-safe-injection.ts` so provider prompt-cache prefixes stay byte-stable.

3. **Delegated execution**
   - OpenCode 2.6.0+ owns native background child execution, same-session continuation, steering, Job persistence, completion delivery, and restart recovery. `task_status` finds children by title or reads one by exact ID. Slim also registers exact-ID `task_cancel`/`task_reply` and child `task_report`; it reads host sessions on demand, keeps no child-job ledger, and adds no second completion message.
   - The TUI client (`src/tui.ts` → `src/multiplexer/client/`) optionally mirrors those sessions into tmux, Zellij, Herdr, Rex, cmux-tui, kitty, WezTerm, or Orca panes/surfaces; each client anchors new panes to its own pane resolved from the client environment at spawn time (never a shared registry).
   - Results flow back into the parent session through notifications/output polling.

4. **Install/release path**
   - `src/cli/` configures host OpenCode instances.
   - `src/skills/` ships inside the package; the setup entry registers them in-process.
   - `scripts/` validates generated schema, package completeness, and host-load behavior.

## Key Cross-Module Integration Points

- `src/index.ts` is the central composition root for nearly every runtime subsystem.
- `src/config/` feeds `src/agents/`, session/delegation utilities, and MCP type definitions.
- `src/cli/skills.ts` and `src/cli/custom-skills.ts` bridge install-time skill packaging with runtime permission policy.
- `src/multiplexer/` is client-only: `src/tui.ts` wires the per-client pane lifecycle, while the server entry must not reach `src/multiplexer/client/*` or the adapters (enforced by `src/dependency-contract.test.ts`, invariant I1).
- `src/multiplexer/cmux/` is a plain adapter: readiness polling, retry/mutation queues, orphan cooldowns, close budgets, and global pane registries no longer exist in the module.
- `council-agents.ts` builds the hidden `councillor-<name>` agents. The
  keyword-triggered `council-inject` hook supplies their names and procedure
  without a standing roster. The Orchestrator dispatches them via OpenCode and
  passes their session IDs to the synthesizer. `src/hooks/council-seats/`
  joins those native executions and attaches verified terminal host results,
  independently of OMOS background-job settings.
- Optional subsystems are cold-gated by one pure `resolveFeatureGates` projection: `backgroundJobs.mode`, `sessionPresetRouting` (defaults from the mode), `replaceBuiltinSubagents`, `interview.enabled`, `marketplace.enabled`, `autoUpdate`, `tui` (which also stops server sidebar state; `sidebar` narrows TUI only), and `liveConfigRefresh`. A disabled subsystem is not constructed (no tools, listeners, timers, state files, or server), and its implementation modules load only inside the branch that owns the enabled feature. The enhanced `webfetch` is skipped entirely when disabled; when enabled its JSDOM parser loads only for HTML extraction, not startup.

- `src/tools/preset-switch.ts` + `src/tui-preset.ts` + `src/preset-editor-domain.ts` implement `/preset` switching: the preset name (or preset edits) is persisted to the user config file. Agent definitions are never hot-swapped mid-session; on v2 hosts the write requests the live refresh and only the inference fields (`model`, `variant`, `temperature`, `options`) apply to NEW child sessions (frozen for each child before its first request via the awaited `session.prompt` hook) plus the sidebar, while prompts/tools/permissions/skills/MCPs stay frozen for existing sessions; a malformed config is rejected before any swap (last-known-good state kept). v1 hosts apply on the next reload. The `preset-editor-domain` module holds the pure domain helpers (name validation, sentinel-safe choices, descriptions, inheritance, immutable edits, parsing) shared by the v1 JSX editor and the v2 promise-dialog editor.
- `src/tui-kill.ts` interrupts active children through the host.
- `src/hooks/cache-monitor/` watches `message.updated` cache telemetry across all sessions and logs prompt-cache-bust/plateau warnings; it is observation-only and never mutates messages.
- `src/v2/` wraps the v1 factory for the v2 host: `setup(ctx)` shims a v1 `PluginInput`, runs the v1 `config()` hook, and adapts agent/tool/command/hook registrations into v2 domains.
- Skill and MCP access is registered from role defaults and per-agent `skills` / `skills_add` / `skills_remove` / `skills_include_local` / `mcps` selectors (and explicit owner grants for Marketplace agents, bounded by core-tool ceilings) as native `permissions` rules; native OpenCode `skill.use`/`mcp.use` policies and `agents.<id>.permissions` rules in `opencode.json[c]` still run after registration (last match wins). The removed global `disabled_skills`/`disabled_mcps` switches are dropped with warnings; the removed per-agent `permission` field refuses startup. `autoinvoke_skills`, `disabled_tools`, and Marketplace manifest ceilings are retained. Ordinary agents get no child replay or session writes. The plugin does not rewrite `<available_skills>` in conversation text.
- `src/interview/` hooks into plugin command/event surfaces exposed by `src/index.ts`.
  `patch.ts` applies body-relative unified diffs, `history.ts` performs the
  active-interview kickoff collapse, and `service.ts` handles quiet state turns
  plus `/implement` (including newest completed-spec fallback). The
  `interview_submit_state` tool is registered statically and bridged for v1/v2.

## Runtime Reuse Seams

- `src/config/snapshot.ts` owns bounded shared source reads, resolved config
  outcomes and raw/validated preset catalog views. `jsonc.ts`, `json-file.ts`
  and `paths.ts` sit below CLI and runtime callers; installer logic stays in CLI.
- Agent registry/projection passes reuse override/model/MCP tables locally.
  `getMarketplaceService()` shares one asynchronous initialization of
  `MarketplaceService` and `registry-runtime.ts`. Selected packages require it
  at startup; with none selected, management tool schemas stay registered and
  the service/store is constructed on first valid use.
- `src/hooks/message-transform-view.ts` is request-local, rebuilt after
  structural transcript edits; injected bytes and hook ordering are unchanged.
- `src/tui-state.ts` batches native-event recorder/projection work in an isolated
  asynchronous scope and commits synchronously under the existing file lock. The
  server imports it only when the sidebar gate is enabled.
- v2 admission shares its validated record/identity with profile capture. Native
  event filters freeze the required type union once; Interview has one eager
  owner and drops unrelated per-session lifecycle/text traffic before state
  handling, while deletion always reaches cleanup.
- Native v2 owns package checks and installation; Slim's server-side v1
  updater loads only on v1, and the TUI keeps its own notice on both hosts.
  Optional implementations are
  emitted as packaged ESM chunks; entry paths remain unchanged. See
  [Runtime Efficiency](docs/runtime-efficiency.md) and release import checks.

## Root Assets

- `README.md`: user-facing product overview, install docs, and agent descriptions.
- `AGENTS.md`: agent operating conventions for this repository.
- `biome.json`: formatting/lint policy.
- `tsconfig.json`: TypeScript compiler settings.
- `knip.jsonc`: dead-code audit config (entries cover files the import graph cannot see); run via `bun run knip`; deliberate export keeps carry `@public knip:` tags with inline reasons.
- `.slim/codemap.json`: codemap change-detection state for this repository.
- `scripts/verify-release-artifact.ts`: release artifact validation script.
- `src/health-check.ts`: plugin init health-check thresholds (`HEALTH_CHECK`) and `minimumExpectedToolCount` (accounts for disabled baseline tools); kept internal — never re-exported from the package root — so the legacy plugin loader cannot mis-invoke helpers as plugin factories (issue #894).
- `src/plugin-entry.ts`: `INSTALLER_MANAGED_PLUGIN_OPTION` marker and `PluginEntry` type for installer-managed config entries.
- `src/tui-preset.ts`: three-level TUI `/preset` manager (preset list → agents → agent edit) using `api.ui` dialogs, persisting via `src/tools/preset-switch.ts`. The pure domain logic (name validation, wrapping, descriptions, inheritance, immutable edits, temperature/options parsing) is shared with the v2 editor through `src/preset-editor-domain.ts`; `src/v2/preset-manager.ts` is the promise-dialog counterpart.
- `src/preset-editor-domain.ts`: pure, host-agnostic preset-editor domain helpers shared by the v1 JSX editor and the v2 promise-dialog editor.

## Recommended Reading Order

1. `codemap.md`
2. `src/codemap.md`
3. One of:
   - `src/agents/codemap.md`
   - `src/multiplexer/codemap.md`
   - `src/tools/codemap.md`
   - `src/hooks/codemap.md`
4. Relevant subsystem sub-map for the task at hand

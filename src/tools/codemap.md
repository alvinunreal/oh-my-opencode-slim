# src/tools/

## Responsibility

Centralized tool factory and registry for the OpenCode plugin system. This directory defines all executable tools exposed to OpenCode agents, including:

- **Task lifecycle tools**: Thin host-read controls (`task_status`, `task_cancel`, `task_reply`) and child progress reports (`task_report`); OpenCode owns child execution, completion delivery, and resume
- **Code intelligence tools**: AST-grep pattern matching and transformation across languages
- **Web capabilities**: Smart web fetching with caching and content extraction
- **ACP integration**: External agent protocol execution
- **Preset switching**: On-disk persistence helpers used by the v2 TUI `/preset` manager; the pure editor domain lives in `src/preset-editor-domain.ts`
- **Interview state**: `interview-submit-state.ts` persists quiet interview
  kickoff/status/patch updates for primary agents.

These tools enable agents to perform file operations, manage background tasks, and interact with external systems while maintaining security boundaries through the OpenCode tool schema. Multi-LLM council orchestration is agent-level (dynamic `councillor-<name>` subagents in `src/agents/`), not a tool.

## Design

### Architecture Pattern: **Tool Factory Pattern**

Each tool is implemented as a factory function that returns a `ToolDefinition` record compatible with the `@opencode-ai/plugin` SDK. The pattern provides:

- **Encapsulation**: Tool creation logic and dependencies are isolated per tool
- **Composition**: Tools are imported directly from their own modules or folders (no barrel; `src/tools/index.ts` was removed as dead code)
- **Testability**: Factories accept dependencies as parameters, enabling mock injection
- **Type Safety**: Zod schemas validate tool arguments at runtime

### Core Tool Families

| Tool Family | Purpose | Key Components |
|------------|---------|----------------|
| **Task Management** | Exact-ID status, interrupt, permission reply, and progress reports | `native-task-control.ts`, `task-report.ts`, `untracked-task-observation.ts` |
| **Marketplace** | Inspect and manage selected packages; the manager is resolved lazily on first valid tool use when no package is selected | `marketplace.ts`, `src/marketplace/service.ts` |
| **ACP Integration** | External agent protocol execution with live progress streaming to the parent TUI (`ctx.metadata`) | `acp-run.ts`, ACP client implementation |
| **Code Intelligence** | AST-based code manipulation | `ast-grep/` directory, `tools.ts` |
| **Web Fetching** | Intelligent web content retrieval | `smartfetch/` directory, `tool.ts` |
| **Preset Switching** | On-disk preset persistence for the TUI `/preset` manager | `preset-switch.ts`, TUI state integration |

### Security & Validation

- **Agent Restrictions**: Tools validate calling agent identity and configured permissions
- **Permission Prompts**: Web fetching and ACP tools require explicit user permission via `ctx.ask()`
- **Timeout Controls**: Configurable timeouts prevent unbounded execution
- **Input Sanitization**: Zod schemas validate all tool arguments

### State Management

- **Runtime Presets**: Preset switching (`preset-switch.ts`) persists the preset name (or edits) to the user config file. The agent registry is never hot-swapped mid-session; the v2 promise-dialog editor uses `src/preset-editor-domain.ts` helpers, and only the inference fields (`model`, `variant`, `temperature`, `options`) hot-apply to NEW child sessions (frozen before the child's first request via the awaited `session.prompt` hook — the `session.created` event consumer is only a prewarm) plus the sidebar (via `src/v2/config-watch.ts` + `src/v2/runtime-profiles.ts`); a malformed refresh (`invalid-json`/`invalid-schema`/`read-error`) is rejected before any swap so the last-known-good profiles/sidebar stay — hot-swapping the full agent tree during an active conversation risks context truncation, drifted prior turns, and stale subagent references

## Flow

### Tool Creation Lifecycle

```
1. Plugin Initialization (src/index.ts)
   └─> the feature-gated registry composes each enabled tool factory

2. Tool Factory Execution
   ├─> Accepts PluginInput context and domain-specific dependencies
   ├─> Validates configuration and environment
   ├─> Returns ToolDefinition record with execute() handler
   └─> Registers tool with OpenCode via plugin API

3. Tool Invocation
   ├─> Agent calls tool with validated arguments
   ├─> Tool executes business logic
   ├─> May call ctx.ask() for user permission
   ├─> Returns structured result or error
   └─> OpenCode presents result to agent
```

### Task Control Flow

`native-task-control.ts` verifies ownership by exact session ID. Status reads
host transcript and pending permission evidence. Cancel asks the host to
interrupt the active child. Reply sends a verified permission response.
`task-report.ts` reads the child for ownership and the parent for interruption
state, then uses native `session.synthetic` with `delivery: "steer"` and the
existing internal-initiator tracking. It requests a wake unless the parent's
outcome is `interrupted`; no parent-agent pin or record-tracking heuristic is used.
Completion notices are pushed by the host; `task_status` is the documented
fallback after a missing notice and instructs the caller not to poll.

### ACP Agent Execution Flow

```
1. Agent invokes acp_run tool
   ├─> Validates calling agent matches configured agent name
   ├─> Requests launch permission via ctx.ask()
   ├─> Optional acp_run.model is an exact INNER ACP selector for this call, independent of the OUTER wrapper model
   ├─> Spawns ACP client process with config
   ├─> Initializes/creates session; explicit model validates the advertised select option and confirms exact id/currentValue before prompt (fail closed); omission uses the external default
   ├─> Sends prompt via JSON-RPC over stdin/stdout
   ├─> Handles permission requests via ctx.ask()
   ├─> Collects streaming output chunks
   ├─> Enforces timeout if configured
   └─> Returns concatenated output or error
```

### AST-grep Pattern Matching Flow

```
1. Agent invokes ast_grep_search or ast_grep_replace
   ├─> Validates language support and pattern syntax
   ├─> Ensures CLI binary available (downloads if needed)
   ├─> Executes sg (AST-grep CLI) process
   ├─> Parses JSON output into structured matches/edits
   └─> Returns typed results to agent
```

`marketplace.ts` defines `marketplace_inspect` and `marketplace_manage`
(orchestrator-only schemas). Both accept either a constructed service or an
async getter; valid use resolves the service lazily and retries marketplace
leases with the caller's abort signal. Mutations change desired disk state only
and never reload the host.

### Web Fetching Flow

```
1. Agent invokes webfetch tool
   ├─> Validates URL and configuration
   ├─> Checks cache for fresh content
   ├─> If cache miss, fetches via network with timeout
   ├─> Caches result for future requests
   └─> Returns extracted content to agent
```

## Integration


### Consumers

- **Main Plugin** (`src/index.ts`, composed by `src/v2/setup.ts`):
  - `OhMyOpenCodeLite()` constructs each enabled tool behind its feature and registration gates; `createV2Setup()` adapts the definitions into host registrations.
  
- **Agents** (`src/agents/`):
  - Orchestrator dispatches councillors as subagents (agent-level, not a tool)
  - Individual agents use `acp_run` tool for specialized tasks
  - All agents use `ast_grep_search`/`ast_grep_replace` for code manipulation

- **TUI** (`src/v2/preset-manager.ts`):
  - `/preset` manager uses the on-disk preset persistence helpers from `preset-switch.ts`
  - ACP tool factories receive the resolved ACP agent configuration at registration

### Dependencies

| Dependency | Purpose |
|------------|---------|
| `@opencode-ai/plugin` | Tool schema and execution framework |
| `Session Runtime Status` (`src/utils/session-runtime-status.ts`) | Bounded live session-status reads for `task_status` |
| `Config System` (`src/config/`) | ACP agent configurations and presets |
| `Marketplace Service` (`src/marketplace/service.ts`) | Package inspection/management behind the lazy getter |
| `AST-grep CLI` | Pattern matching and transformation engine |
| `Network Utilities` | Web fetching and caching |

### Cross-Module Data Flow

```
Tools Layer → Background Layer
├─ task_status → bounded session.get ownership check → live session-status snapshot
├─ task_cancel → bounded session.get ownership check → session.abort
├─ task_reply → verified child/request pair → host permission response
└─> Returns lifecycle, transport, or status report (no board, ledger, or lease)

Tools Layer → Config Layer
├─ acp_run tool → AcpAgentsConfig from config system
├─ preset-switch → reads/writes the user config file's `presets`/`preset` fields
└─> Validates and persists preset state

Tools Layer → AST-grep Layer
├─ ast_grep_search/ast_grep_replace → CLI binary execution
└─> Returns typed AST matches and edit results

Tools Layer → Web Layer
└─ webfetch tool → Network utilities with caching and content extraction
```

### Configuration Integration

- **ACP Agents**: Defined in `src/config/schema.ts`, consumed by `acp-run.ts`
- **Presets**: Defined in plugin config (`oh-my-opencode-slim.jsonc`), persisted by `preset-switch.ts` for the TUI `/preset` manager


### Error Handling & Recovery

- **Session Aborts**: `task_cancel` in `native-task-control.ts` bounds the abort round-trip with `SESSION_ABORT_TIMEOUT_MS` and reports the host's interruption outcome
- **Timeouts**: All network and process operations enforce configurable timeouts
- **Permission Denials**: Tools gracefully handle user rejection via `ctx.ask()`
- **Binary Availability**: `ast-grep/` tools auto-download CLI on first use


## Tool Reference

### Tool Imports

Import each tool from its own module or folder; there is no tool barrel. The
enhanced webfetch factory is loaded directly from `./smartfetch` after its
feature gate.

Preset switching is not a tool: `preset-switch.ts` exposes on-disk helpers
(`switchPresetOnDisk`, `writePreset`, `deletePreset`) consumed by the TUI
`/preset` manager (`src/v2/preset-manager.ts`).

### Tool-Specific Configuration


#### ACP Agents (acp-run.ts)
- Configured in `src/config/schema.ts` as `AcpAgentsConfig`
- Each agent requires: `command`, `args`, `cwd`, `permissionMode`
- Supports: `ask` (prompt user), `reject` (auto-deny), `allow` (auto-approve)

#### Council Sessions (agent-level, not a tool)
- Configured via council presets in plugin config
- `src/agents/council-agents.ts` builds a prefixed `councillor-<name>` subagent per preset seat
- Orchestrator dispatches each councillor as a subagent; the council agent synthesizes responses into a consensus report

#### Presets (preset-switch.ts)
- Defined in plugin config under `presets` field
- Each preset maps agent names to `AgentOverrideConfig`
- `switchPresetOnDisk` persists the preset name to the user config file. The
  v2 manager requests a live inference-profile/sidebar refresh for new child
  sessions while existing sessions stay frozen.

#### AST-grep (ast-grep/)
- Auto-downloads CLI binary on first use
- Supports 25+ languages via CLI_LANGUAGES constant
- Provides search (pattern matching) and replace (transformation) tools

#### Webfetch (smartfetch/)
- Implements caching with configurable TTL
- Extracts main content from HTML (Readability) with llms.txt probing
- Handles redirects, timeouts, and error recovery

## Testing Strategy

- **Unit Tests**: Individual tool factories tested in `*.test.ts` files
- **Integration Tests**: Tools tested with mock dependencies and OpenCode context
- **E2E Tests**: ACP tools tested with real external services
- **Binary Tests**: AST-grep CLI availability and functionality verified

## Performance Considerations

- **Binary Downloads**: AST-grep CLI downloaded once and cached
- **Network Caching**: Webfetch results cached to avoid redundant requests
- **Timeout Enforcement**: Prevents unbounded execution of external tools
- **Parallel Execution**: Councillors run as parallel subagent tasks

## Security Considerations

- **Agent Restrictions**: Tools validate calling agent identity
- **Permission Prompts**: User approval required for web and ACP operations
- **Input Validation**: Zod schemas validate all tool arguments
- **Process Isolation**: ACP agents run in separate processes
- **Timeout Controls**: Prevents denial-of-service via hanging operations

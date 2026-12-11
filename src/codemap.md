# src/

## Responsibility

Core plugin implementation for **oh-my-opencode-slim**, providing:
- Main plugin initialization and OpenCode integration (`index.ts`, invoked by the v2 setup)
- OpenCode v2 plugin export `{ id, setup }` (`plugin.ts`), built for the root and `./server` entries
- Published TUI entry (`v2/tui.ts`) and shared sidebar implementation (`tui.ts`)
- Client-side multiplexer pane lifecycle, wired only from the TUI entry (`src/multiplexer/client/`)
- TUI state persistence and synchronization across sessions (`tui-state.ts`), imported lazily only when the sidebar gate is enabled
- Three-level TUI `/preset` manager (`v2/preset-manager.ts`)
- Emergency kill-all for running subagents (`tui-kill.ts`)
- Installer-managed plugin-entry marker (`plugin-entry.ts`)
- Plugin init health-check thresholds and helpers (`health-check.ts`)

This directory serves as the primary entry point for the plugin's runtime behavior, configuration system, and user-facing UI components.

## Design

### Architectural Patterns

- **Plugin Pattern**: The plugin follows OpenCode's plugin architecture with a single exported plugin function that returns agent, tool, and MCP registrations
- **Facade Pattern**: `index.ts` acts as a facade that composes multiple subsystems (agents, tools, MCPs, hooks)
- **Observer Pattern**: Event-driven architecture using OpenCode's event system for session lifecycle, message updates, and tool execution
- **Strategy Pattern**: Runtime model selection and fallback via `ForegroundFallbackManager`
- **Client-local pane lifecycle**: `src/multiplexer/client/` runs only in the TUI entry's dependency graph (per-client pane map, in-process uniqueness, stable-idle close); the server entry never reaches it (invariant I1, enforced by `dependency-contract.test.ts`)
- **Lazy optional state and services**: `tui-state.ts` is imported only when the sidebar gate is enabled. The Marketplace manager is constructed at startup only when selected packages exist; with none selected, the management tool schemas register and the full service is built on first valid tool use. Interview's v2 bridge creates its manager lazily (`service` getter/`submitService` facade), and starts eagerly only for an explicit dashboard/port/adopted server.

### Data Flow

```
OpenCode Core → v2 setup → Plugin Initialization (index.ts)
  → Agent Registration (createAgents/getAgentConfigs)
  → Tool Registration (native task controls, task_report, interview, webfetch, AST-grep, ACP, Marketplace tools)
  → MCP Registration (createBuiltinMcps)
  → Hook Registration (phase reminders, cache monitor, tool guards, etc.)
  → Event Subscription (session lifecycle, message updates, tool execution)
  → Runtime State Tracking (tui-state.ts, sidebar-gated)
  → TUI Rendering (v2/tui.ts → tui.ts sidebar slot)
  → TUI Client Pane Lifecycle (multiplexer/client/tui-wiring.ts)
  → TUI /preset Management (v2/preset-manager.ts → tools/preset-switch.ts)
```

### Key Components

| File | Role | Dependencies |
|------|------|--------------|
| `index.ts` | Shared plugin factory invoked by the v2 setup; orchestrates server-side subsystems | Config system, agent factories, tool creators, hooks, v2 adapter |
| `plugin.ts` | v2 `{ id, setup }` default export loaded by the package entries | v2/setup |
| `v2/tui.ts` | Thin published TUI entry: gate read first, then lazy `v2/tui-impl` import | tui-gates, v2/tui-impl |
| `tui.ts` | Shared TUI sidebar plugin/rendering implementation; wires the client-side multiplexer pane lifecycle | tui-state.ts, config constants, multiplexer/client |
| `tui-host-sessions.ts` | In-memory projection of host session history and activity for the sidebar | tui-state.ts, v2/team-display.ts |
| `tui-gates.ts` | Render-stack-free config gate read (`readTuiGates`/`readConfigState`); re-exported by `tui.ts`. Needed by the thin v2 entry so `tui: false` never loads OpenTUI/Solid | config/snapshot, config/schema, multiplexer/client/tui-wiring |
| `tui-state.ts` | Persistent TUI state; imported lazily only when the sidebar gate is enabled | Node.js fs/promises, os module |
| `v2/preset-manager.ts` | Three-level `/preset` manager (preset list → agents → agent edit) using `ui.dialog` | tools/preset-switch.ts, config loader/constants |
| `plugin-entry.ts` | Installer-managed plugin entry marker and `PluginEntry` type | none |
| `health-check.ts` | Init health-check thresholds and disabled-tool-aware minimum tool count | none (kept internal, not re-exported) |

## Flow

### Plugin Initialization Flow (index.ts)

1. **Config Loading**: `readPluginConfigSnapshot()` shares validated source outcomes across setup; `RuntimeConfig` is seeded from an isolated snapshot and host config captured before mutation
2. **Agent Creation**: `createAgents()` instantiates agent definitions (incl. dynamic councillors) with prompts and permissions
3. **Agent Configuration**: `getAgentConfigs()` merges defaults with user overrides and runtime presets
4. **Tool Registration**: Tools are created inside their feature/registration gates (native task controls, `task_report`, interview submit state, webfetch, AST-grep, ACP, Marketplace management); a Marketplace tool registers its schema without constructing the store when no package is selected, disabled tools never load an unavailable implementation
5. **MCP Registration**: Built-in MCPs are created (context7, gh_grep)
6. **Hook Initialization**: Phase reminders, Council injection, deepwork goal, cache monitor, and tool guards.
7. **Runtime Model Resolution**: Resolves model arrays to startup primaries; independent children leave their primary provider only when the parent's confirmed fallback has a live mark for it in `getActiveFallback().downProviders` (30-minute expiry), choosing the first healthy entry in their own chain. Inherited children follow the live parent for either error scope. Delegated calls use per-call `model`/`variant` overrides; completion continuation follows the host-native delivery path (there is no V1 task-resume runtime in this package).
8. **TUI State Sync**: `recordTuiAgentModels()` captures resolved models/variants for TUI display
9. **Health Check**: Validates agent/tool/MCP counts against `HEALTH_CHECK` thresholds, adjusted for disabled baseline tools via `minimumExpectedToolCount`
10. **Companion Management**: Ensures companion version compatibility

The server entry does not initialize any multiplexer/pane subsystem: pane
lifecycle lives in the TUI entry's dependency graph (`multiplexer/client/`).

### TUI Rendering Flow (v2/tui.ts → tui.ts)

1. **Plugin Registration**: The published `./tui` entry (`src/v2/tui.ts`) registers `{ id, setup }`; `tui: false` returns before loading the render stack, and enabled setup lazily imports `v2/tui-impl`
2. **Version Detection**: Reads plugin version from package.json or uses 'dev'
3. **Config Validation**: Checks if current directory has valid plugin config
4. **Snapshot Loading**: Reads `tui-state.ts` and reconciles sidebar rows against
   the host catalog after applying the saved session and team projections
   (#1943). A nonempty roster is cached for a minute even if its agents have no
   explicit models; failed or empty reads leave rows alone and retry after 5s.
   Slim config changes, directory switches, and the v2 host's `agent.updated`
   event (including after `/reload`) bypass the cache. Live models fill gaps
   without replacing local selections (#1133) or adding unrelated host rows.
   An unambiguous case-only rename carries the row, not its old model or variant.
5. **Live Updates**: Refreshes persisted state every 1000ms and reactively
   advances 100ms animation frames only while agents are active; identical
   model-name refreshes do not rebuild the sidebar
6. **Pane Lifecycle Wiring**: `createTuiPaneWiring()` resolves admission from
   the client's own environment, initializes plugin logging, reflects the
   server URL, subscribes to session events, and drives per-client pane
   create/close/rebuild plus the periodic reconcile sweep
7. **Sidebar Rendering**: Renders sidebar with:
   - Plugin header (OMO-Slim + version)
   - Config status warning (if invalid)
   - Agent list with resolved model names and Braille activity indicators
8. **Lifecycle Management**: Cleans up refresh/animation timers, unsubscribes
   pane events, stops timers, and best-effort closes this client's panes on
   dispose

### State Persistence Flow (tui-state.ts)

1. **State Path Resolution**: Determines XDG-compliant state directory (`~/.local/share/opencode/storage/oh-my-opencode-slim/tui-state.json`)
2. **Snapshot Operations**:
   - `readTuiSnapshot()`: Reads and parses state file (returns empty snapshot on error)
   - `readTuiSnapshotAsync()`: Async variant for TUI rendering
   - `recordTuiAgentModels()`: Updates both agent models and variants atomically
   - `recordTuiAgentModel()`: Records session-scoped model/variant observations;
     the sidebar projects the root and active children of the visible conversation,
     falling back to configured defaults; pruning retains active sessions
   - `recordTuiAgentActivity()`: Tracks active agents by session so concurrent
     runs of the same agent remain visible until all runs finish
   - `clearTuiAgentActivities()`: Removes stale activity during startup
3. **Atomic Writes**: Cross-process file locking serializes read → mutate →
   atomic rename transactions. `withTuiSnapshotBatch` coalesces recorders and
   Board projections within one native event; standalone calls remain immediate.
   A shared stat-key cache preserves reader isolation and parent insertion order;
   verified single-key no-ops skip cloning, including within compatible batches.
   Parent hydration reuses one stat-validated snapshot until an asynchronous host lookup.
   Pruning keeps ancestry for active sessions and reusable destinations.
4. **Error Handling**: All operations are best-effort; failures don't crash plugin
5. **Instance Cleanup**: On shutdown, each plugin instance removes only sessions
   it marked active, preserving activity owned by other running instances
6. **Instance Scope**: opencode loads the plugin once per location inside one
   server process and broadcasts every event to every instance. The v2 setup
   event pump (which invokes the shared factory's event hook) processes only
   events whose directory resolves to this instance's location (fail-open when
   the directory is unresolved or no live instance owns it), so per-instance
   state never absorbs another location's sessions. Every exit path of an
   instance — normal dispose or setup failure — releases its
   live-directory claim.

### Event Handling Flow (index.ts)

Key event flows:

1. **Session Lifecycle**:
   - `session.created` → register child session
   - `session.status` → Companion updates and TUI activity state (pane
     lifecycle is handled separately by the TUI client wiring)
   - `session.deleted` → cleanup session agent map, Companion state, and TUI
     activity state

2. **Message Updates**:
   - `message.updated` (shared consumer shape) → cache usage telemetry; on the native v2 host the raw source is `session.step.ended`, mapped onto that shape

3. **Tool Execution**:
   - `tool.execute.before` → apply patch, path guards, and Council wrapper readiness
   - Native `subagent` executor → cancellable Council seat join and verified evidence assembly
   - `tool.execute.after` → post-tool hooks (tool-loop-guard repeated-call warnings)

4. **Chat Integration**:
   - `chat.message` → track session → agent/model mapping and mark TUI activity
   - The host constructs and serializes native system parts from the registered agents
   - `experimental.chat.messages.transform` → phase reminders, Council/deepwork reminders, interview kickoff collapse, and image attachment processing

5. **Command Execution**:
   - `command.execute.before` → interview, deepwork, and reflect command hooks (preset switching moved to the TUI)

6. **Cache Telemetry**:
   - native v2 `session.step.ended` per-request telemetry is mapped to the shared completed-assistant shape → cache monitor observes `tokens.cache.read/write` and logs prompt-cache bust/plateau warnings (cumulative usage updates are not treated as requests)

## Integration

### Consumers

- **OpenCode Core**: Main plugin entry point consumed by OpenCode's plugin system
- **TUI System**: `tui.ts` slot registration consumed by OpenCode's TUI renderer
- **Agents**: Agent configurations consumed by OpenCode's agent registry
- **Tools**: Tool definitions consumed by OpenCode's tool system
- **MCPs**: MCP definitions consumed by OpenCode's MCP registry

### Dependencies

- **Config System** (`src/config/`): Configuration loading, validation, the `RuntimeConfig` runtime-state singleton, and runtime presets
- **Agents** (`src/agents/`): Agent personalities and permission sets
- **Tools** (`src/tools/`): Tool implementations (native task controls, webfetch, AST operations, ACP, Marketplace, interview submission)
- **Hooks** (`src/hooks/`): Phase reminders, cache monitoring, event observations, and tool guards.
- **Multiplexer** (`src/multiplexer/`): Client-side pane lifecycle (`client/`) plus tmux/Zellij/Herdr/Rex/cmux-tui/kitty/WezTerm/Orca adapters; wired only from the TUI entry
- **Council** (`src/agents/council.ts`, `src/agents/council-agents.ts`): Multi-LLM council orchestration
- **Companion** (`src/companion/`): Companion version management
- **Utils** (`src/utils/`): Logger, environment checks, and session status
- **V2 Adapter** (`src/v2/`): Adapts the shared factory's internal V1-shaped calling convention into v2 registrations via `default.setup`

### Cross-Directory Flow

1. **Plugin Initialization**: `src/index.ts` imports and composes the server-side subsystems; the TUI entry composes its own sidebar and pane-lifecycle wiring
2. **State Synchronization**: TUI state in `src/tui-state.ts` is updated during plugin init and message events
3. **UI Integration**: TUI plugin in `src/tui.ts` reads state and renders sidebar
4. **Event Propagation**: Events flow from OpenCode → plugin handlers → subsystems → state updates

### Configuration Integration

- Plugin config loaded via `loadPluginConfig()` with support for:
  - User overrides from `~/.config/opencode/oh-my-opencode-slim.json`
  - Preset switching via the TUI `/preset` manager (persisted to the config file; v2 requests a live inference-profile refresh for NEW child sessions and the sidebar — existing sessions stay frozen — and a malformed config keeps the last-known-good state)
  - Environment-based disablement via `OH_MY_OPENCODE_SLIM_DISABLE`
- Agent configurations merged with user settings from OpenCode config
- Model resolution supports both string models and array-based fallback chains

### Error Handling & Resilience

- **Config Errors**: Non-fatal; plugin continues with defaults and logs warnings
- **State Errors**: Non-fatal; TUI falls back to empty state
- **Event Errors**: Wrapped in try/catch; plugin continues operation
- **Dependency Failures**: Health checks detect missing dependencies (e.g., jsdom for webfetch)

## Testing & Validation

- **Type Safety**: TypeScript strict mode ensures type correctness
- **Health Checks**: Validates minimum agent/tool/MCP registrations on init
- **Config Validation**: Schema-based validation via Zod in config system
- **TUI State**: Best-effort persistence; failures don't affect core functionality

## Performance Considerations

- **Live Updates**: TUI reads state every 1000ms and animates active Braille
  indicators every 100ms without extra disk reads
- **Atomic State**: State writes are atomic to prevent corruption
- **Cold Gating**: Disabled optional subsystems are never constructed — no tools, listeners, timers, state files, or servers. The enhanced `webfetch` implementation is skipped when disabled. The sidebar state module loads only behind the sidebar gate; the Marketplace manager starts at startup only when packages are selected, otherwise it is built on first valid management tool use.
- **Lazy Initialization**: JSDOM loads only for HTML extraction, never at plugin startup. The v2 Interview bridge defers manager construction until an interview command/context needs it (explicit dashboard/port remains eager).
- **Event-Driven**: Minimal polling; relies on OpenCode's event system

## Future Extensions

- **Dynamic Agent Registration**: Support runtime agent addition/removal
- **State Migration**: Versioned state format for breaking changes
- **TUI Customization**: Allow user-defined sidebar layouts
- **Performance Metrics**: Track and display plugin performance in TUI

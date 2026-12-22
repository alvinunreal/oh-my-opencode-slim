# src/multiplexer/zellij/

## Responsibility
Implements a Zellij-based multiplexer adapter that creates and manages terminal panes for sub-agent sessions. Runs inside the client process that displays the parent OpenCode session and anchors every child pane to that client's parent pane.

## Design

### Architecture Pattern
- **Adapter Pattern**: Wraps Zellij's CLI actions to implement the Multiplexer interface
- **Live anchor**: Resolve the parent pane's current tab for each viewer.

### Core Components

#### ZellijMultiplexer Class
- Implements `Multiplexer` interface with `type = 'zellij'`
- Manages Zellij binary discovery, availability checks, and version gating
- Single pane-placement behavior: child panes are always created in the tab
  containing the parent pane (no dedicated agents tab, no tab switching, no
  focus save/restore, no first-pane reuse)

#### Version Gating
- `isAvailable()` runs `zellij --version` and requires Zellij >= 0.44.1
- Older releases (or unparsable version output) make `isAvailable()` return
  `false`, so the backend is skipped with an `unavailable` failure
- Required because the same-tab path still uses `new-pane --tab-id` and the
  stable `tab_id` field of `list-panes --json --tab --all`; both only exist
  in 0.44.1+ (`rename-pane -p` / `write-chars -p` are no longer used — they
  retired with the agent tab)

#### Session Management
- **Session routing**: On 0.46.1+ with `ZELLIJ_SESSION_ID`, omit `--session`
  so Zellij follows renames. Never retry a failed ID by name. Otherwise use
  `--session <ZELLIJ_SESSION_NAME>` for every action.
- **Fail-closed anchoring**: no create without a session and a parent pane
  whose tab can be resolved.
- **Lifecycle**: `closePane()` uses the same session for both actions.

#### Layout Handling
- Maps `MultiplexerLayout` to Zellij pane directions:
  - `'main-vertical'` → `'right'` (vertical split)
  - `'main-horizontal'` → `'down'` (horizontal split)
  - `'even-horizontal'`, `'even-vertical'`, `'tiled'` → `null` (no direction, Zellij handles tiling)

### Shell Integration
- **Command Construction**: Uses the shared `buildViewCommand()` for the selected viewer
- **Pane Naming**: Keeps the full viewer title for orphan detection
- **Shell Safety**: Runs the attach command through `sh -lc`

## Flow

### Spawn
```
1. Plugin loads → ZellijMultiplexer instantiated with layout='main-vertical'
2. spawnPane() guards the client environment:
   - No session name or usable ID → no action, { success: false, error: 'not_found' }
   - ZELLIJ_PANE_ID missing      → no command, { success: false, error: 'not_found' }
3. isAvailable() resolves the binary and gates on zellij >= 0.44.1
4. readAnchor() looks up ZELLIJ_PANE_ID via list-panes --json --tab --all.
5. On 0.45+ main-vertical splits the parent or an owned right-column pane
   via ZELLIJ_PANE_ID. Other placements use --tab-id <parentTab>.
6. closePane() uses the shared shutdown sequence in the same session.
```

## Integration Points

### Dependencies
- **Zellij**: External terminal multiplexer (binary must be in PATH)
- **Multiplexer Interface**: Implements `src/multiplexer/types.ts::Multiplexer`
- **Config Schema**: Uses `src/config/schema.ts::MultiplexerLayout`
- **Utils**: Uses `src/utils/compat.ts::crossSpawn` for cross-platform process spawning

### Consumers
- **Multiplexer factory**: instantiates ZellijMultiplexer (client process)
- **Client lifecycle**: `src/multiplexer/client/lifecycle.ts` calls `spawnPane`/`closePane`

### Environment
- **ZELLIJ_PANE_ID**: parent pane; detection signal and the anchor used to
  resolve the parent tab
- **ZELLIJ_SESSION_ID** / **ZELLIJ_SESSION_NAME**: see Session Management.

### Error Handling
- Distinguishable failure reasons: `unavailable` (no binary / old version),
  `not_found` (unresolvable anchor: missing env or failed parent tab lookup),
  `hard` (new-pane failures / exceptions)
- Only directed, tab-targeted splits retry once without a direction on failure.
  Pane-targeted `main-vertical` splits do not fall back to an unrelated pane.
- Layout changes are no-op after pane creation (Zellij doesn't support dynamic layout rebalancing)

## Key Implementation Details

### Pane Identity Management
- Zellij pane IDs are strings like "terminal_0", "terminal_1"
- `normalizePaneId()` strips "terminal_" prefix for numeric comparisons
- Tab IDs are numeric strings (e.g., "1", "2")

### State Tracking
- `parentPaneId`, `sessionId` and `sessionName` are captured at construction.

## Testing
- Test file: `src/multiplexer/zellij/index.test.ts`
- Tests cover: detection via `ZELLIJ_PANE_ID`, version gating, same-tab
  placement, session ID and explicit name routing,
  fail-closed behavior without an anchor, crowded-split fallback, layout
  mapping, and closePane addressing
- Uses mocking for Zellij binary interactions via crossSpawn

## Limitations
- Requires Zellij >= 0.44.1 (older versions make `isAvailable()` return false;
  0.44.0 lacks `new-pane --tab-id`)
- The height of the right column limits how many viewers can be stacked
- Zellij doesn't support exact main pane sizing like tmux
- Layout configuration only affects future pane creation directions
- Requires Zellij to be installed and in PATH
- No dynamic layout rebalancing after initial pane creation

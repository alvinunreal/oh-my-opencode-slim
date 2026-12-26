# src/cli/

## Responsibility

CLI entry point and command-line interface for the oh-my-opencode-slim plugin. Provides installation, configuration, and diagnostic commands for setting up and managing the OpenCode plugin. Manages agent skill installation, configuration generation.

## Design

The CLI follows a command pattern with two primary commands:
- `install`: Sets up the plugin with OpenCode (adds plugin to config, configures background subagents, writes configuration)
- `doctor`: Diagnoses plugin configuration issues and validates setup
- `companion install`: Standalone desktop companion install (downloads the binary, enables `companion` in the existing config)

### Architecture Pattern: Command Router

- **index.ts**: Routes CLI arguments to appropriate command handlers (install/doctor)
- **install.ts**: Orchestrates multi-step installation workflow
- **doctor.ts**: Validates configuration and environment (includes multiplexer validation)
- **types.ts**: Shared CLI argument and configuration types
- **eval.ts**: Source-checkout eval entry point (run, offline scoring, diff,
  precheck, manual collection). Uses `src/evals/suite-runner.ts`,
  `auto-collect.ts`, `eval-server.ts`, and `git-lifecycle.ts`; not an installed
  plugin runtime command. See `docs/evals.md`.

### Configuration Management Pattern

- **config-io.ts**: Installer/config generation workflows; shared JSONC parsing and locked atomic writes are imported from `src/config/`
- **../config/paths.ts**: Canonical user/project config path lookup used by both CLI and runtime; no CLI forwarding path Module
- **providers.ts**: Generates configuration presets and manages model mappings for different providers
- **system.ts**: Resolves the `opencode` binary path (Windows-aware `where`/`which` + shell handling) and related system checks

### Permission and Skill Management

- **custom-skills.ts**: Bundled skill discovery and safe cleanup of legacy copies
- **skills.ts**: Role default Skill grants from the bundled registry; per-agent Skill/MCP access uses native `agents.<id>.permissions` rules and global `skill.use`/`mcp.use` policies

### Integration Management

- **companion.ts**: Desktop companion binary installation and management

## Flow

### Command Flow: CLI Entry Point

```
1. CLI invoked (bunx oh-my-opencode-slim install/doctor)
2. index.ts parses arguments and routes to command handler
3. Command handler executes workflow
   - install: Runs multi-step installation process
   - doctor: Runs diagnostic checks
```

### Installation Workflow (install.ts)

```
1. Parse install arguments (preset, background subagents, etc.)
2. Check OpenCode 2.6.0+ installation
3. Add plugin and default LSP setting to OpenCode configuration
7. Write oh-my-opencode-slim configuration
```

OpenCode's built-in `general`/`explore` subagents are disabled at runtime by
the plugin itself (#1582); the installer no longer writes config entries.

### Configuration Resolution Flow (../config/paths.ts)

```
1. Determine config directory:
   - OPENCODE_CONFIG_DIR environment variable (highest priority)
   - XDG_CONFIG_HOME/opencode
   - ~/.config/opencode (default)
2. Resolve file paths:
   - Last opencode.jsonc/opencode.json defining `plugins` or the legacy `plugin` key; otherwise prefer .jsonc
   - oh-my-opencode-slim.jsonc → oh-my-opencode-slim.json (fallback)
   - tui.jsonc → tui.json (fallback)
```

### Configuration Generation Flow (providers.ts)

```
1. Generate configuration presets for supported providers:
   - openai (default)
   - opencode-go
2. Map agents to models with variants:
   - orchestrator → high-capacity model
   - oracle → high variant
   - explorer → low variant
   - designer → medium variant
   - fixer → low variant
3. Write only model/variant per agent; no Skill/MCP selectors are written
4. Generate final configuration with schema URL
```

### Doctor Diagnostics Flow (doctor.ts)

```
1. Parse command line arguments
2. Check user and project configuration files exist and are valid JSON/JSONC
3. Load and validate agent preset configurations
4. Validate schema compliance for all configuration files
5. Perform multiplexer-specific validation (collectMultiplexerIssues)
6. Generate human-readable or JSON-formatted diagnostic reports
```

### Skill Permissions Flow (skills.ts)

```
1. Fold per-agent skill directives (`skills`, `skills_add`, `skills_remove`, `skills_include_local`) over role or Marketplace manifest defaults (resolveEffectiveSkills)
2. Build native `skill` rules from an `allow`/`deny` wildcard plus named grants
   (getSkillPermissionsForAgent); exclusions win regardless of order
3. Native `agents.<id>.permissions` rules and OpenCode `skill.use` policies run
   after registration; removed global `disabled_skills` is not read
```

## Integration

### Consumed By

- **Main plugin**: src/index.ts loads CLI entry point via plugin initialization
- **OpenCode**: CLI commands are invoked by OpenCode's plugin system

### Dependencies

- **Config system**: src/config/ - Configuration loading and validation
- **Skills**: src/skills/ - Bundled custom skills registry
- **Companion**: src/companion/ - Desktop companion binary management
- **Utils**: src/utils/ - Cross-platform compatibility utilities

### Integration Points

- **OpenCode plugin system**: CLI commands integrate via OpenCode's command execution
- **Shell environment**: Background subagents modify shell startup files
- **Configuration files**: Atomic writes to user config directory (~/.config/opencode/)
- **Desktop companion**: Optional binary installation and configuration

### Permission Model

- **Orchestrator agent**: Granted all skills by default
- **Other agents**: Restricted permissions, explicit allow rules from custom skills registry
- **External skills**: Not granted to specialists by default; grant them per agent with `skills*` in Slim or native `agents.<id>.permissions` `skill` rules (deny globally with an OpenCode `skill.use` policy)
- **MCP access**: Per-agent `mcps` overrides or role defaults from `DEFAULT_AGENT_MCPS` become `<mcp>_*` permission actions at registration; override per agent with native `agents.<id>.permissions` rules, or deny globally with an `mcp.use` policy. Removed global `disabled_mcps`/`disabled_skills` switches are not read.

### Configuration Files

| File | Purpose | Written By |
|------|---------|------------|
| opencode.json/opencode.jsonc | OpenCode main config | config-io.ts |
| tui.json/tui.jsonc | OpenCode TUI config | config-io.ts |
| oh-my-opencode-slim.json | Plugin-specific config | providers.ts |

## Commands

### `install` Command

Sets up oh-my-opencode-slim plugin with OpenCode.

**Usage:**
```bash
bunx oh-my-opencode-slim install [OPTIONS]
```

**Options:**
- `--preset=<name>`: Select configuration preset (default: openai)
- `--no-tui`: Non-interactive mode
- `--dry-run`: Simulate installation
- `--reset`: Force overwrite existing configuration
- `-h, --help`: Show help

**Available presets:** openai, opencode-go

### `doctor` Command

Diagnoses plugin configuration and environment.

**Usage:**
```bash
bunx oh-my-opencode-slim doctor [OPTIONS]
```

**Options:**
- `--json`: Print diagnostics as JSON
- `-h, --help`: Show help

**Checks:**
- Configuration file validity (user and project scopes)
- Preset existence and configuration
- JSON schema validation
- File existence and permissions
- Multiplexer block validation

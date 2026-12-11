# src/cli/

## Responsibility

CLI entry point and command-line interface for the oh-my-opencode-slim plugin. Provides installation, configuration, diagnostic, marketplace, and companion-management commands for setting up and managing the OpenCode plugin. Manages generated provider configuration and agent skill permissions.

## Design

The CLI follows a command router with these commands:
- `install`: Sets up the plugin with OpenCode (adds the plugin entry, writes the generated configuration)
- `doctor`: Diagnoses plugin configuration issues and validates setup
- `marketplace`: Inspects/manages marketplace packages through `MarketplaceService`
- `companion install`: Standalone desktop companion install (downloads the binary, enables `companion` in the existing config)

### Architecture Pattern: Command Router

- **index.ts**: Routes CLI arguments to install/doctor/marketplace/companion handlers
- **install.ts**: Orchestrates the three-step installation workflow
- **doctor.ts**: Validates configuration and environment (includes multiplexer validation)
- **marketplace.ts**: Strict marketplace subcommands backed by the shared service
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
- **skills.ts**: Agent permission management for skills (allow/ask/deny rules; default grants come from the bundled skill registry only)

### Integration Management

- **companion.ts**: Desktop companion binary installation and management

## Flow

### Command Flow: CLI Entry Point

```
1. CLI invoked (bunx oh-my-opencode-slim install/doctor/marketplace/companion)
2. index.ts parses arguments and routes to the command handler
3. Command handler executes its workflow
   - install: Runs the three-step installation process
   - doctor: Runs diagnostic checks
   - marketplace: Runs one strict package operation
   - companion: Installs/updates and enables the desktop companion
```

### Installation Workflow (install.ts)

```
1. Check the OpenCode installation and supported version
2. Add the plugin entry and default LSP setting to OpenCode configuration
3. Write the generated oh-my-opencode-slim configuration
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
3. Apply skill permissions based on agent role (orchestrator `*`, specialists get their bundled defaults)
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
1. Resolve agent skill permissions based on:
   - Default granted skills per agent type (getDefaultGrantedSkillNames)
   - User-configured skill lists (skillList parameter)
   - Disabled skills (disabledSkillNames parameter)
2. Build effective permissions using skill directives:
   - Base skills + added skills - removed skills (resolveEffectiveSkills)
3. Return permission grants as 'allow' | 'ask' | 'deny' for each skill
```

## Integration

### Consumed By

- **Package bin**: `dist/cli/index.js` is exposed as the `oh-my-opencode-slim` command
- **Users/scripts**: invoke `install`, `doctor`, `marketplace`, and `companion install`

### Dependencies

- **Config system**: src/config/ - Configuration loading, validation, and atomic config I/O helpers
- **Skills**: src/skills/ - Bundled skill payloads and permission defaults
- **Companion**: src/companion/ - Desktop companion binary management
- **Marketplace**: src/marketplace/ - Package inspection and management service
- **Utils**: src/utils/ - Cross-platform compatibility utilities

### Integration Points

- **Package bin**: Commands are user-invoked through `bunx oh-my-opencode-slim ...`; the plugin runtime does not load the CLI
- **Configuration files**: Atomic writes to the OpenCode config and plugin config
- **Desktop companion**: Optional binary installation and configuration
- **Marketplace**: Strict commands delegate to `MarketplaceService`; `enable`/`disable` accept `--user`

### Permission Model

- **Orchestrator agent**: Granted all skills by default
- **Other agents**: Restricted permissions; explicit allow rules come from the bundled skill registry
- **External skills**: Not granted to specialists by default; add them per agent with `skills`/`skills_add` and remove with `skills_remove`

### Configuration Files

| File | Purpose | Written By |
|------|---------|------------|
| opencode.json/opencode.jsonc | OpenCode main config | config-io.ts |
| oh-my-opencode-slim.json | Plugin-specific config | config-io.ts (providers.ts builds the content) |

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
- Unsupported host settings and removed-key normalization

### `marketplace` Command

Runs one strict marketplace operation through `MarketplaceService`.

**Usage:**
```bash
bunx oh-my-opencode-slim marketplace <command> [target]
```

**Commands:** install, import, update, update-file, list, show, verify, enable, disable, uninstall, status, request-reload. `enable`/`disable` accept `--user`; activation defaults to the project scope.

### `companion install` Command

Downloads/updates the desktop companion binary and enables `companion` in the existing plugin config.

**Usage:**
```bash
bunx oh-my-opencode-slim companion install [--dry-run]
```

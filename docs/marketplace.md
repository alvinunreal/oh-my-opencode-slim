# Marketplace packages

Marketplace packages add third-party specialist agents. Package data is stored
locally and selected in the active preset; installing a package does not add it
to the running agent registry. Registry membership and permissions are frozen
for each plugin generation.
On v2, a native config agent with the same ID modifies a package agent instead of being rejected.

## CLI

Run commands from the project directory. Bundle paths are resolved relative to
the current working directory.

```sh
oh-my-opencode-slim marketplace install author/package
oh-my-opencode-slim marketplace import ./package.json
oh-my-opencode-slim marketplace list
oh-my-opencode-slim marketplace show author/package
oh-my-opencode-slim marketplace verify [author/package]
oh-my-opencode-slim marketplace enable author/package [--user]
oh-my-opencode-slim marketplace disable author/package [--user]
oh-my-opencode-slim marketplace update author/package
oh-my-opencode-slim marketplace update-file ./package.json
oh-my-opencode-slim marketplace uninstall author/package --global
oh-my-opencode-slim marketplace status
oh-my-opencode-slim marketplace request-reload
```

Commands reject unknown options, missing targets, and extra arguments. `install`
and `update` use the configured marketplace registry; `import` and
`update-file` read local JSON bundles. `enable`/`disable` persist activation
directives into the active preset. Activation defaults to project scope: it
creates a project config override when needed and never falls back to editing
the shared user config. Pass `--user` to explicitly update the user config and
its active preset. The user config is shared by projects. `disable` only changes
activation and never deletes the shared package. `uninstall <id> --global` is
the only package deletion command; the exact `--global` flag is required. It
removes references from the current project and known user configuration, then
removes the package from the shared store. Other project trees are not scanned,
so they may retain dangling references. The command reports this limitation.
Validation, service, and config failures return a nonzero exit status. A failed
verification also returns nonzero.

When a package exists but requires a newer plugin version, install/update report
the package ID, required plugin version range, and current plugin version rather
than presenting it as missing. The client still falls back from the V3 registry
to V2 when V3 has no compatible release; if V2 also has no installable package,
the V3 incompatibility diagnostic is preserved, including when V2 has entries
but none are compatible. Incompatible installs and updates do not modify the
local package store.

`status` compares installed desired packages with the live registry only when
called inside a running plugin generation. Standalone CLI status reports
`liveAvailable: false`, `livePackages: null`, and `reloadRequired: null`, since
it cannot inspect the host's in-memory agent registry.

Status and reload checks share their inspection inputs. Package verification
still runs on every inspection; a desired registry projection is rebuilt from
the current config, host and package digest facts when status is requested.
Failed or incomplete inspections never become a cached success.

## Delegate check execution to Validator

`alvin/validator` is an optional test-execution specialist. Install and enable it
from your project directory, then restart OpenCode:

```sh
bunx oh-my-opencode-slim@latest marketplace install alvin/validator@1.0.0
bunx oh-my-opencode-slim@latest marketplace enable alvin/validator
```

Validator runs established test, lint, typecheck, and build commands, keeps full
logs on disk, and returns exact commands, exit statuses, bounded failure evidence,
and log paths. It reports blocked setup and results made stale by concurrent
edits. It does not repair code, write tests, or assess coverage sufficiency.
Proctor covers test-sufficiency review; designer and oracle retain visual and
technical review responsibilities.

Assign focused checks to implementation lanes. After reconciling writers, the
orchestrator can delegate final checks to Validator, inspect failure evidence,
and route repairs to the appropriate writer. Short checks can run directly when
delegation adds no value. Later edits require revalidating affected results.

The package inherits the session model by default. To use a cheaper hosted or
local model, set `agents.validator.model` to a model configured in your OpenCode
installation. Savings depend on log volume, model pricing, and delegation overhead;
no extra provider is required by the package.

## Orchestrator tools

The orchestrator can use `marketplace_inspect` (`list`, `show`, `verify`,
`status`, `request_reload`) and `marketplace_manage` (`install`, `import`,
`update`, `update_file`, `uninstall`, `enable`, `disable`). `uninstall` requires
`acknowledge_other_projects: true` and means global shared-store deletion; its
result warns that other projects are not inspected. Both tools are restricted by
agent permissions and an execution-time orchestrator identity guard that
accounts for a configured orchestrator display alias.
`enable` and `disable` accept optional `scope: project|user`, defaulting to
`project`; other actions reject `scope`.

Management tools mutate desired disk state only. `request_reload` only reports
whether restarting/reloading OpenCode is required; it never reloads the host or
claims that newly configured agents are already available. Restart OpenCode to
create a new plugin generation and agent registry.

## Preset selection

Marketplace activation lives under a preset's `marketplace` block. A root-level
`marketplace` block is the subsystem switch only (`{"enabled": false}`); an
activation list placed at the root is inert. For example:

```jsonc
{
  "preset": "work",
  "presets": {
    "work": {
      "marketplace": {
        "agents_add": ["author/package"],
      },
    },
  },
}
```

Use the CLI `enable`/`disable` commands to update this state safely, including
layered presets. Their default project scope creates a project override; pass
`--user` only to change shared user activation. See
[Marketplace package contract](marketplace-contract.md) for bundle and registry
schemas and [Configuration](configuration.md) for config locations.

## Customize an installed agent

Marketplace packages provide the starting configuration. Once a package is
selected in a preset, customize its non-permission fields using the same
`agents.<name>` configuration as a built-in or custom OMOS agent. Use the
manifest's runtime `agentName` (for example, `chronicler`), not the package ID.
Declare native permissions separately in `opencode.json[c]`:

```jsonc
{
  "agents": {
    "chronicler": {
      "permissions": [
        { "action": "skill", "resource": "*", "effect": "deny" },
        { "action": "skill", "resource": "writing-auditor", "effect": "allow" },
        { "action": "context7_*", "resource": "*", "effect": "allow" }
      ]
    }
  }
}
```

Marketplace packages default to the Skill and MCP capabilities declared by
their manifest so an installed package cannot escalate itself. Native
`opencode.json[c]` permission rules can narrow that ceiling but cannot expand
it. To explicitly grant an installed Marketplace agent extra Skills or MCP
servers from your own config, set `skills`, `skills_add`, `skills_remove`,
`skills_include_local`, or `mcps` under that agent's `runtimeName` in
`oh-my-opencode-slim.json[c]` (for example `"mcps": ["*", "!render"]`,
`"skills": ["*"]`, `"skills_include_local": true`). `skills_add` and
`skills_remove` fold onto the package manifest's `skills` list, wildcard MCP
expansions fail closed on ambiguous namespaces, and native `opencode.json[c]`
rules or global `skill.use` / `mcp.use` policies can still narrow or deny those
owner grants. If a global policy removes a manifest-required dependency from
the native inventory, model requests to that package are rejected, including
its display-name alias. After registry finalization, each request checks only
its package's requirements; ordinary agents and other packages remain usable,
so Marketplace management can repair the selection.

Owner Skill and MCP grants do **not** expand the marketplace package's
core-tool permissions (`tools` manifest) or `external_directory`. Effective
native rules can further restrict grants, and explicitly named ambiguous MCP
namespaces are rejected. Only Marketplace package child sessions keep manifest
capability ceilings (incorporating any explicit owner Skill/MCP grants);
ordinary agents use the native policy unchanged, with no child replay or
session writes.

For a package child, Slim stores the original native session rules in host
metadata before applying the manifest ceiling. Switching back to an ordinary
agent restores those rules before removing the marker; a restart retains this
recovery information even if the package is disabled. Children ignore an
ancestor's marker and keep their own inherited rules. A resumed host Job must
have the expected durable package policy before inference. Failed native-policy
reads reject admission instead of replaying an older grant. Metadata and
permission updates are separate host writes; another client must not replace
those fields concurrently during admission.

For OpenCode v2 Code Mode, a standalone package or an extension of Designer
or Fixer can explicitly include `"execute"` in its manifest `tools`. Extensions
of the read-only Explorer, Oracle and Observer roles still reject this
capability during construction, even though the manifest schema accepts it.
This admits the dispatcher for supported packages through the existing tool
ceiling; it does not grant shell, file-edit, delegation, or unselected MCP
capabilities. Native agent and host rules can further restrict `execute`.
Packages that omit it remain denied, even if a native rule sets `execute`
`allow`. An MCP permission alone does not grant the dispatcher.

This grants the host's Code Mode runtime, not an MCP-only wrapper. In
OpenCode 2.1.4, that runtime also exposes a global `fetch` for HTTP requests
which does not check the `webfetch` tool permission or MCP permissions. Denying
`webfetch` therefore does not disable those requests. The host controls this
behavior; see [OpenCode PR #59354](https://github.com/anomalyco/opencode/pull/59354)
for the proposed permission check. Evaluate the target host version before
granting `execute`; plugin permission tests do not certify runtime confinement.

Older plugin versions reject this tool name; packages using it must require
a plugin release that includes this support. OpenCode v1 does not provide
the v2 dispatcher.

`external_directory` is an OpenCode safety guard, not a manifest tool
capability: a package's `tools` list never grants it, and a manifest tool
grant (for example `read`) never implies it. Owner configuration can declare
it with a native `external_directory` rule in `agents.<name>.permissions` —
either a whole-tool `allow`/`ask`/`deny` or path-pattern resources. The native
guard checks an external directory boundary, normally ending in `/*`, separately
from the file's `read` or `edit` permission. For example, a rule with
`"resource": "/approved/*"` and `"effect": "allow"`, followed by a rule with
`"resource": "/approved/private/*"` and `"effect": "deny"`. Native rules
participate in ordered matching: a later global or per-agent allow, including a
wildcard-action allow, can open the guard, while a later deny or ask restricts
an earlier owner allow. Without an owner declaration or an applicable host rule,
the guard stays denied. Marketplace package child sessions additionally keep
manifest capability ceilings; ordinary agents receive no child policy replay.

To customize the agent prompt, use the same global or project-local Markdown
files as other OMOS agents:

```text
.opencode/oh-my-opencode-slim/
├── chronicler.md          # replaces the marketplace prompt
└── chronicler_append.md   # appends after the selected base prompt
```

The prompt precedence is inline `agents.chronicler.prompt`, then
`chronicler.md`, then the assembled marketplace package prompt.
`chronicler_append.md` appends to whichever base wins. Preset-specific files,
ancestor lookup and global fallback follow
[configuration precedence](configuration.md#prompt-lookup-precedence).
Prompts and capability policies are captured per plugin generation; restart
OpenCode to apply changes to new sessions.

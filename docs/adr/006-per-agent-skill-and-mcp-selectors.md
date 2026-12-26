# ADR-006: Keep per-agent Skill and MCP selectors as registration defaults and Marketplace owner grants

**Date:** 2026-12-26
**Status:** Accepted
**Deciders:** User + Orchestrator

## Context

[PR #2046](https://github.com/alvinunreal/oh-my-opencode-slim/pull/2046) removed
Slim's duplicate per-agent `permission` map, ordinary child permission replay,
global `disabled_skills` / `disabled_mcps` switches, and per-agent `skills` /
`skills_add` / `skills_remove` / `skills_include_local` / `mcps` selectors in
favor of native OpenCode `opencode.json[c]` rules.

Removing the parallel `permission` map and child-session replay eliminated a
large source of precedence bugs against OpenCode v2's last-match-wins model
(#1989, #1990, #2032, #2059). However, removing the per-agent `skills*` and
`mcps` selectors at the same time broke three concrete workflows that native
`opencode.json[c]` does not cover (#2076):

1. **User-granted skills and MCPs on installed Marketplace agents:**
   Marketplace manifests act as a ceiling against packages self-escalating.
   Native `opencode.json[c]` permission rules can only narrow that ceiling, so a
   user installing a package that declares `skills: []` / `mcps: []` had no
   supported way to grant it their own skills or MCP servers without forking the
   package and losing marketplace updates.
2. **Wildcard-with-exclusion MCP selection (`["*", "!render"]`):**
   Native OpenCode permissions have no MCP-only wildcard action; granting all
   MCP servers except one required enumerating every `<server>_*` rule per agent
   and manually updating every agent whenever a new MCP server was installed.
   Granting `*` would also open file-editing and shell tools.
3. **Preset-scoped and project-local skill ergonomics:**
   `opencode.json[c]` has no concept of Slim `presets`, and has no shorthand
   equivalent to `skills: [], skills_include_local: true` (grant only valid
   `.opencode/skills` / `.agents/skills` in the project tree without enumerating
   each name).

Until now, nothing in `docs/adr/` recorded *why* these per-agent selectors exist
alongside native OpenCode permissions. Without that record, any future cleanup
applying the "No duplicate design" rule in `AGENTS.md` can mistake them for
redundant permission machinery and delete them again.

## Decisions

### 1. Keep per-agent `skills`, `skills_add`, `skills_remove`, `skills_include_local`, and `mcps`

**Decision:** Retain these five per-agent fields under `agents.<id>` and
`presets.<name>.<id>` (including structured `presets.<name>.agents.<id>`).

**Rationale:** Each provides a capability or ergonomic surface that native
`opencode.json[c]` rules do not cover: preset-scoped selection, MCP-only
wildcard/exclusion filtering (`["*", "!name"]`), project-local skill opt-in
(`skills_include_local`), and explicit owner grants for Marketplace agents.
Reusing `splitListFilter`, `matchesListFilter`, and `getSkillPermissionsForAgent`
keeps the implementation small and avoids reintroducing a parallel permission
engine.

### 2. Compile selectors into registration defaults — never a child-replay engine

**Decision:** For ordinary agents (built-in, custom, and councillors), per-agent
`skills*` and `mcps` compile purely into the agent's initial registration-time
permission map (`permission.skill` and `<mcp>_*` keys). Slim does **not**
restore per-agent `permission` maps, global `disabled_skills` / `disabled_mcps`,
or ordinary child-session permission replay.

**Rationale:** OpenCode appends native global `permissions`, per-agent
`agents.<id>.permissions`, and session rules after plugin registration using
last-match-wins semantics (#2032). Treating Slim selectors as registration
defaults preserves a single runtime authorization authority in OpenCode while
keeping per-agent Skill/MCP selection concise. Users who also configure a
trailing native global `* allow` rule can still add a native per-agent deny in
`opencode.json[c]` when they want a hard restriction.

### 3. Marketplace manifests stay the default ceiling; owner config can opt in

**Decision:** When the user does not configure `skills*` or `mcps` on an
installed Marketplace agent, the package manifest remains the strict capability
ceiling. When the user explicitly sets `skills`, `skills_add`, `skills_remove`,
`skills_include_local`, or `mcps` for that agent in their own
`oh-my-opencode-slim.json[c]`, those owner-granted capabilities become the
agent's admitted skills/MCPs (using the manifest's `skills` as the base for
`skills_add` / `skills_remove` / `skills_include_local`).

**Rationale:** A package manifest protects users from an untrusted package
granting itself access. A grant written in the user's own config is explicit
owner consent. Core tools (`tools` manifest) and `external_directory` remain
strictly bounded by the manifest: granting extra skills or MCPs never opens file
edits, shell access, or delegation. Native `opencode.json[c]` rules and global
`skill.use` / `mcp.use` policies can still narrow or deny those grants, and
wildcard MCP expansions continue to fail closed on ambiguous namespaces.

### 4. Guard patch releases against unannounced breaking commits

**Decision:** Run `scripts/check-release-bump.mjs` before `release:patch` (and
print a reminder on `release:minor` / `release:major`) so Conventional Commit
breaking markers (`!:` or `BREAKING CHANGE:`) since the last `v*` tag cannot
quietly ship in a patch release without explicit acknowledgement and release-note
migration guidance.

## Consequences

- Future refactors targeting "duplicate config" must check this ADR before
  removing per-agent `skills*` or `mcps` selectors: removal requires OpenCode
  native config to cover Marketplace user grants, MCP-only wildcard/exclusion
  rules, and preset-scoped selection, or an explicit decision to drop those
  capabilities in a breaking release.
- Raw tool permissions (`agents.*.permission`), global `disabled_skills` /
  `disabled_mcps`, and child-session permission replay remain owned by OpenCode
  and must not be re-added on the plugin side.

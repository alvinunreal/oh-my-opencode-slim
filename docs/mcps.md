# MCP Servers

Built-in Model Context Protocol (MCP) servers ship with oh-my-opencode-slim and give agents access to external tools - library documentation and code search.

---

## Built-in websearch (recommended)

The plugin no longer ships a websearch MCP. OpenCode has a built-in `websearch` tool that replaces it, so you do not need an API key or an extra MCP server.

Enable the built-in tool by setting these environment variables in your shell profile or launch command:

```sh
env OPENCODE_ENABLE_EXA=true OPENCODE_ENABLE_PARALLEL=true opencode
```

The oh-my-opencode-slim installer sets `OPENCODE_ENABLE_EXA=1` when you accept
the environment setup. Parallel search remains opt-in.

The built-in tool is Exa-backed (optionally Parallel), needs no API key, and is only available when using the `opencode` provider OR when those flags are set. Control access per agent with `permission: { "websearch": "allow" }` (all tools are allowed by default).

---

## Built-in MCPs

| MCP | Purpose | Endpoint |
|-----|---------|----------|
| `context7` | Official library documentation (up-to-date) | `https://mcp.context7.com/mcp` |
| `gh_grep` | GitHub code search via grep.app | `https://mcp.grep.app` |

### User-defined entries win

If you define an MCP server with the same name in the host configuration, your entry is used as-is and the plugin does not inject its built-in for that key. A partial entry is used as-is too: fields missing from your entry are not back-filled from the built-in. `disabled_mcps` omits the built-in and filters Slim's agent capability selection; it does not remove an existing user server. Disable that server in the host MCP configuration with `mcp.servers.<name>.disabled`.

---

## Default Permissions Per Agent

| Agent | Default MCPs |
|-------|-------------|
| `orchestrator` | `*`, `!context7` |
| `explorer` | `context7`, `gh_grep` |
| `designer` | none |
| `oracle` | none |
| `fixer` | none |
| `observer` | none (disabled by default; see `disabled_agents`) |
| `council` | none |
| `councillor` | none |

---

## Configuring MCP Access

Control which MCPs each agent can use via the `mcps` array in your preset config (`~/.config/opencode/oh-my-opencode-slim.json` or `.jsonc`):

| Syntax | Meaning |
|--------|---------|
| `["*"]` | All MCPs |
| `["*", "!context7"]` | All MCPs except `context7` |
| `["context7", "gh_grep"]` | Only listed MCPs |
| `[]` | No MCPs |
| `["!*"]` | Deny all MCPs |

**Rules:**
- `*` expands to all available enabled MCPs
- `!item` excludes a specific MCP
- Conflicts (e.g. `["a", "!a"]`) → deny wins

**Example:**

```json
{
  "presets": {
    "my-preset": {
      "orchestrator": {
        "mcps": ["*", "!context7"]
      },
      "oracle": {
        "mcps": ["*", "!gh_grep"]
      },
      "fixer": {
        "mcps": []
      }
    }
  }
}
```

> **Tip:** Omit `mcps` to inherit defaults. Explicit lists, including `[]`,
> override them. The loader's existing repair applies only to the same-preset
> pair `librarian.mcps: ["context7", "gh_grep"]` + `explorer.mcps: []`: it drops
> the empty Explorer list so the retained list is inherited, with a warning and
> no file write. Customized pairs are untouched. Use `explorer.mcps: ["!*"]`
> for intentional deny-all in that exact legacy shape; use `explorer` in new config.

---

## Disabling MCPs Globally

To disable specific MCPs for all agents regardless of preset, add them to `disabled_mcps` at the root of your config:

```json
{
  "disabled_mcps": ["gh_grep"]
}
```

This is useful when you want to skip Slim's built-in servers entirely (e.g.
air-gapped environments or cost control). A server you declare yourself is
still your host's to connect.

An explicit `agents.<name>.mcps` list replaces the agent's defaults.
MCP availability, native core-tool permissions, and host restrictions remain
separate. For installed packages, see
[Marketplace customization](marketplace.md#customize-an-installed-agent).

---

## Native Permission Precedence

OpenCode appends global and per-agent `permission`/`permissions` from
`opencode.json[c]` after Slim registers its agents (last matching rule wins).
Configure conflicting decisions there: a native deny or `ask` is never relaxed
by Slim's `mcps` selection. In root sessions, a native allow can also override a
Slim exclusion such as Orchestrator's default `!context7`.
OMOS-managed children and Marketplace packages retain their compiled ceilings,
which can be stricter than native allows. Explicit session rules and managed
policies remain later host layers. Narrower tool/resource rules and approvals
continue to apply.

This removes the child grant replay introduced in #1990. For each managed
agent, Slim checks once per setup generation for selected MCP namespaces
restricted by native `deny` or `ask`. The log names the agent, namespace,
effect and native per-agent grant remedy. If the check fails, permissions
still apply and Slim retries the check on the next child policy read.

Managed children require `ctx.agent.list`. If the host lacks it, Slim reports
the missing capability. If the host cannot return a valid policy, retry after
recovery. Both cases block admission without installing stale grants. Root
sessions are unchanged.

For example, keep the Orchestrator off Context7 while granting it to Explorer
under a native global allow:

```jsonc
{
  "permissions": [{ "action": "*", "resource": "*", "effect": "allow" }],
  "agents": {
    "orchestrator": {
      "permissions": [
        { "action": "context7_*", "resource": "*", "effect": "deny" }
      ]
    },
    "explorer": {
      "permissions": [
        { "action": "context7_*", "resource": "*", "effect": "allow" }
      ]
    }
  }
}
```

OpenCode applies the per-agent rules after the global allow. A Slim `mcps`
selection cannot reopen the Orchestrator deny. Explorer's native allow is still
subject to applicable compiled child and package ceilings.

---

## Unknown MCP names in agent selections

If a resolved agent's `mcps` list names an MCP missing from Slim's registry
snapshot, the plugin logs once per registry setup:

```
[plugin] MCP not found in Slim agent registry {"agent":"explorer","preset":"my-preset","mcp":"my-mcp"}
```

`preset` is the active resolved preset (`null` when none). This includes
marketplace agents customized with an explicit `agents.<runtime-name>.mcps`
list. Wildcards, `!name` exclusions, host-declared names (including
host-disabled entries), built-ins, and `disabled_mcps` entries never warn. A
live profile refresh reuses the existing registry, so the check runs again only
on the next registry setup.

The v2 host replays MCP transforms in registration order, so Slim sees only the
inventory configured up to its own snapshot; a name added by a later plugin is
not visible here. The warning is diagnostic only: it makes no connectivity
claim and does not change permissions or runtime selection.

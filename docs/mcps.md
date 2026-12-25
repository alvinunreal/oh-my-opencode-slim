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

The built-in tool is Exa-backed (optionally Parallel), needs no API key, and is only available when using the `opencode` provider OR when those flags are set. Control access per agent with a native `websearch` rule in `agents.<id>.permissions`, for example `{ "action": "websearch", "resource": "*", "effect": "allow" }` (all tools are allowed by default).

---

## Built-in MCPs

| MCP        | Purpose                                     | Endpoint                       |
| ---------- | ------------------------------------------- | ------------------------------ |
| `context7` | Official library documentation (up-to-date) | `https://mcp.context7.com/mcp` |
| `gh_grep`  | GitHub code search via grep.app             | `https://mcp.grep.app`         |

### User-defined entries win

If you define an MCP server with the same name in the host configuration, your entry is used as-is and the plugin does not inject its built-in for that key. A partial entry is used as-is too: fields missing from your entry are not back-filled from the built-in. Slim's built-in MCP servers always register in-process; control their use with the OpenCode permissions and policies below. Disable a server you declared yourself in the host MCP configuration with `mcp.servers.<name>.disabled`.

---

## Default Permissions Per Agent

Slim registers these MCP servers globally and applies role defaults as native
permission rules at registration. Native `agents.<id>.permissions` rules can
narrow or open those defaults.

| Agent          | Default MCPs             |
| -------------- | ------------------------ |
| `orchestrator` | all except `context7`    |
| `explorer`     | `context7`, `gh_grep`    |
| `designer`     | none                     |
| `oracle`       | none                     |
| `fixer`        | none                     |
| `observer`     | none (`disabled_agents`) |
| `council`      | none                     |
| `councillor`   | none                     |

---

## Configuring MCP Access

MCP access is a native OpenCode permission. Each MCP server maps to the
permission action `<mcp>_*` (for example `context7_*` or `gh_grep_*`). Grant or
deny a server per agent with native `agents.<id>.permissions` rules in
`opencode.json[c]`:

```jsonc
{
  "agents": {
    "oracle": {
      "permissions": [
        { "action": "context7_*", "resource": "*", "effect": "allow" },
        { "action": "gh_grep_*", "resource": "*", "effect": "deny" }
      ]
    }
  }
}
```

**Rules:**

- Rule order is precedence: the last matching rule wins.
- Name the servers you want to open or close; unmentioned servers keep the
  role default from the table above.
- A later deny for one server wins over an earlier wider grant.
- Only registered, enabled MCP servers can be opened.
- A `<mcp>_*` action covers that server's tools. OpenCode's MCP resource and
  event tools use separate native actions (`opencode_list_mcp_resources`,
  `opencode_read_mcp_resource`, `opencode_list_mcp_events`) and are controlled
  by their own agent rules.

The removed per-agent `mcps` selector (`"*"`, `"!name"`, explicit lists) is
dropped with a warning. Use these native actions instead; the `mcp.use` policy
below covers every agent at once.

Native `agents.<id>.permissions` rules are evaluated after Slim's registration
defaults for that agent; a global `*` allow can override role denies, so prefer
per-agent restrictions. MCP availability, native core-tool permissions, and
host restrictions remain separate. For installed packages, see
[Marketplace customization](marketplace.md#customize-an-installed-agent).

A global `mcp.use` policy removes a server from the final registry for every
agent and child session; an agent grant cannot restore it. Agent restrictions,
consent gates, and narrower tool or resource restrictions still apply.

---

## Denying MCPs Globally

To deny an MCP server for every agent, add an OpenCode `mcp.use` policy to
`opencode.json[c]`:

```jsonc
{
  "policies": [
    { "action": "mcp.use", "resource": "gh_grep", "effect": "deny" },
  ],
}
```

`resource` is the MCP server name, and OpenCode applies the policy to the final
MCP registry, so it also covers Marketplace agents and servers you declare
yourself. The retired root `disabled_mcps` key is ignored with a warning and is
not migrated. Built-in servers still register; a denied server cannot be used.

Marketplace packages keep their manifest MCP capability ceilings: a package
still sees only the servers its manifest declares, and the native policy can
narrow that set further.

---

## Opt-in Claude-Mem Persistent Memory

Enable persistent cross-session memory via [Claude-Mem](https://github.com/thedotmack/claude-mem) without adding default token overhead:

```jsonc
{
  "claudeMem": {
    "enabled": true,
    "mcp": "local" // "local" (npx -y claude-mem@17.18.1 mcp), "remote" (https://cmem.ai/api/mcp), or "off"
  }
}
```

When omitted or `false`, neither the `claude_mem` MCP server nor the `claude_mem` tool is registered. User-defined `mcp.claude_mem` entries in `opencode.json[c]` override the built-in entry.

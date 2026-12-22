# Author's Preset

This is the exact configuration the author runs day-to-day.

---

## The Config

```jsonc
{
  "$schema": "https://unpkg.com/oh-my-opencode-slim@latest/oh-my-opencode-slim.schema.json",
  "preset": "openai",
  "showStartupToast": false,
  "companion": {
    "enabled": true,
    "position": "bottom-left",
    "size": "small",
  },
  "presets": {
    "openai": {
      "orchestrator": {
        "model": "openai/gpt-6-sol-fast",
      },
      "oracle": {
        "model": "openai/gpt-6-sol-fast",
        "variant": "high",
      },
      "explorer": {
        "model": "openai/gpt-5.3-codex-spark",
        "variant": "low",
      },
      "designer": {
        "model": "omniroute/antigravity/gemini-3-flash-agent",
      },
      "fixer": {
        "model": "xai/grok-4.5",
      },
    },
  },
  "agents": {
    "fast-generic": {
      "model": "openai/gpt-5.3-codex-spark",
      "variant": "low",
      "prompt": "You are a fast generic execution agent for routine mechanical command work. Run requested shell commands, inspect results, and report concise outcomes. For git commits or pushes, inspect git status, git diff, and recent log first; stage only intended files; avoid secrets; preserve repository commit-message style; never amend, rebase, reset --hard, clean, force-push, delete branches, or perform destructive history operations unless the user explicitly requested that exact operation. Do not edit code or make architecture/design decisions.",
      "orchestratorPrompt": "Delegate to @fast-generic for routine mechanical command work: git status/diff/log reconnaissance, normal commit preparation, creating commits, pushing commits, and no-edit command validation such as lint, typecheck, static verification, tests, builds, or package-manager equivalents. Ask it to inspect diffs before committing, stage only intended files, avoid secrets, preserve repository commit-message style, and report final commit hashes or push results. Do not use it for code edits, design work, architecture, debugging strategy, docs research, or destructive git history operations such as amend, rebase, reset --hard, clean, force-push, or deleting branches unless the user explicitly requested that exact operation.",
    },
  },
  "acpAgents": {
    "claude-acp": {
      "command": "npx",
      "args": ["-y", "@agentclientprotocol/claude-agent-acp"],
      "description": "Claude ACP agent for launching Claude Code",
      "wrapperModel": "openai/gpt-6-luna-fast",
      "permissionMode": "allow",
      "timeoutMs": 0,
    },
  },
  "multiplexer": {
    "type": "tmux",
    "layout": "main-vertical",
    "main_pane_size": 60,
  },
}
```

The Slim config above carries models and feature switches only. The same
per-agent Skill and MCP grants live natively in `opencode.json[c]`:

```jsonc
{
  "agents": {
    "orchestrator": {
      "permissions": [
        { "action": "skill", "resource": "*", "effect": "allow" },
        { "action": "skill", "resource": "make-interfaces-feel-better", "effect": "deny" },
        { "action": "context7_*", "resource": "*", "effect": "deny" },
        { "action": "gh_app_*", "resource": "*", "effect": "deny" }
      ]
    },
    "oracle": {
      "permissions": [
        { "action": "skill", "resource": "*", "effect": "deny" },
        { "action": "skill", "resource": "ce-brainstorm", "effect": "allow" },
        { "action": "skill", "resource": "workers-best-practices", "effect": "allow" },
        { "action": "skill", "resource": "web-perf", "effect": "allow" },
        { "action": "codegraph_*", "resource": "*", "effect": "allow" },
        { "action": "searxng_*", "resource": "*", "effect": "allow" },
        { "action": "crawl4ai_*", "resource": "*", "effect": "allow" }
      ]
    },
    "explorer": {
      "permissions": [
        { "action": "skill", "resource": "*", "effect": "deny" },
        { "action": "skill", "resource": "customer-research", "effect": "allow" },
        { "action": "codegraph_*", "resource": "*", "effect": "allow" },
        { "action": "gh_grep_*", "resource": "*", "effect": "deny" },
        { "action": "gh_app_*", "resource": "*", "effect": "allow" },
        { "action": "searxng_*", "resource": "*", "effect": "allow" },
        { "action": "crawl4ai_*", "resource": "*", "effect": "allow" }
      ]
    },
    "designer": {
      "permissions": [
        { "action": "skill", "resource": "*", "effect": "deny" },
        { "action": "skill", "resource": "make-interfaces-feel-better", "effect": "allow" },
        { "action": "skill", "resource": "better-icons", "effect": "allow" },
        { "action": "skill", "resource": "vue", "effect": "allow" },
        { "action": "skill", "resource": "nuxt", "effect": "allow" },
        { "action": "skill", "resource": "motion", "effect": "allow" },
        { "action": "skill", "resource": "image", "effect": "allow" },
        { "action": "skill", "resource": "marketing-psychology", "effect": "allow" },
        { "action": "skill", "resource": "video", "effect": "allow" },
        { "action": "codegraph_*", "resource": "*", "effect": "allow" }
      ]
    },
    "fixer": {
      "permissions": [
        { "action": "skill", "resource": "*", "effect": "deny" },
        { "action": "skill", "resource": "vitest", "effect": "allow" },
        { "action": "skill", "resource": "pnpm", "effect": "allow" },
        { "action": "skill", "resource": "vite", "effect": "allow" },
        { "action": "skill", "resource": "tsdown", "effect": "allow" },
        { "action": "codegraph_*", "resource": "*", "effect": "allow" },
        { "action": "searxng_*", "resource": "*", "effect": "allow" },
        { "action": "crawl4ai_*", "resource": "*", "effect": "allow" }
      ]
    }
  }
}
```

## Skill Reference

Each skill is listed with a short description and its source. The native block
expresses grants as native `permissions` rules: `skill` actions select Skill
IDs and `<server>_*` actions select MCP servers; the last matching rule wins.
`author` means the author's own third party skill (not part of the plugin);
`public` means a public tool, framework, or MCP server.

| Skill | Description | Source |
| --- | --- | --- |
| `*` (excl. `!make-interfaces-feel-better`) | All installed skills except those explicitly excluded | `author` |
| `better-icons` | Icon design | `author` |
| `ce-brainstorm` | Brainstorming workflow | `author` |
| `codegraph` | (MCP) code graph navigation | `public` |
| `context7` | (MCP) library docs lookup | `public` |
| `crawl4ai` | (MCP) web crawling | `public` |
| `customer-research` | Customer research | `author` |
| `gh_app` | (MCP) GitHub app access | `public` |
| `image` | Image generation/editing | `author` |
| `make-interfaces-feel-better` | UI/UX polish | `author` |
| `marketing-psychology` | Marketing psychology | `author` |
| `motion` | Animation/motion design | `author` |
| `nuxt` | Nuxt framework | `public` |
| `pnpm` | pnpm package manager | `public` |
| `searxng` | (MCP) metasearch engine | `public` |
| `tsdown` | tsdown bundler | `public` |
| `video` | Video generation/editing | `author` |
| `vitest` | Vitest test runner | `public` |
| `vite` | Vite build tool | `public` |
| `vue` | Vue framework | `public` |
| `web-perf` | Web performance optimization | `author` |
| `workers-best-practices` | Worker best practices | `author` |

For the complete configuration reference, see [Configuration](../configuration.md).

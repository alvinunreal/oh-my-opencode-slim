# OpenAI Preset

`openai` is the default generated preset. The installer builds both `openai`
and `opencode-go`; OpenAI is the one that runs unless you pick the other.

## Install with OpenAI Active

```bash
bunx oh-my-opencode-slim@latest install
```

Then authenticate and refresh models:

```bash
opencode auth login
opencode models
```

On OpenCode v2, use `opencode models` instead.

## Switch at Runtime

If both presets are already in your config, type `/preset openai` inside
OpenCode to apply it directly (reload still required).

See [Preset Switching](preset-switching.md) for the full runtime switching
workflow.

## Bundled Model Mapping

The generated `openai` preset assigns each specialist an OpenAI model:

| Agent | Model |
|-------|-------|
| Orchestrator | `openai/gpt-6.1-sol` (`medium`) |
| Oracle | `openai/gpt-6.1-sol` (`high`) |
| Explorer | `openai/gpt-6-luna` (`low`) |
| Designer | `openai/gpt-6-luna` (`medium`) |
| Fixer | `openai/gpt-6.1-sol` (`low`) |

## Generated Config Shape

Your generated config includes `openai` under `presets` and activates it by
setting the top-level `preset` field:

```jsonc
{
  "preset": "openai",
  "presets": {
    "openai": {
      "orchestrator": {
        "model": "openai/gpt-6.1-sol",
        "variant": "medium",
      },
      "oracle": {
        "model": "openai/gpt-6.1-sol",
        "variant": "high",
      },
      "explorer": {
        "model": "openai/gpt-6-luna",
        "variant": "low",
      },
      "designer": {
        "model": "openai/gpt-6-luna",
        "variant": "medium",
      },
      "fixer": {
        "model": "openai/gpt-6.1-sol",
        "variant": "low",
      },
    },
  },
}
```

Per-agent Skill and MCP defaults (the Orchestrator gets every bundled Skill,
Oracle gets `simplify`, and Explorer gets `context7` and `gh_grep`) are applied
at registration; generated configs omit them so they never pin stale values.
Change them with native `agents.<id>.permissions` rules in `opencode.json[c]`.

## Skill Reference

Each skill is listed with a short description and its source. Role defaults
supply the grants below. `author` means the author's own third party skill (not
part of the plugin); `public` means a public tool, framework, or MCP server.

| Skill | Description | Source |
| --- | --- | --- |
| `*` | Every registered skill granted | `public` |
| `simplify` | Code simplification | `public` |

For the complete configuration reference, see
[Configuration](../configuration.md).

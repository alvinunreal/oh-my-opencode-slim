# OpenCode Go Preset

`opencode-go` runs the Pantheon agents on OpenCode Go models instead of the
default OpenAI setup.

The installer builds both `openai` and `opencode-go`. OpenAI stays active unless
you choose OpenCode Go at install time or switch to it later.

Because the `opencode-go` Orchestrator model (`minimax-m3`) is not multimodal,
installing with `--preset=opencode-go` also enables the Observer agent and
configures it with `opencode-go/mimo-v2.5` (a native omnimodal model) for
visual analysis.

## Install with OpenCode Go Active

```bash
bunx oh-my-opencode-slim@latest install --preset=opencode-go
```

Then authenticate and refresh models:

```bash
opencode auth login
opencode models
```

On OpenCode v2, use `opencode models` instead.

## Switch at Runtime

If both presets are already in your config, type `/preset opencode-go` inside
OpenCode to apply it directly (reload still required).

See [Preset Switching](preset-switching.md) for the full runtime switching
workflow. If you originally installed with the default OpenAI preset, also add
`"disabled_agents": []` to your config and restart OpenCode so Observer is
available before switching to `opencode-go`.

`disabled_agents` is global, not per-preset. If you later switch back to OpenAI
and restart while keeping `"disabled_agents": []`, Observer will remain enabled
and use the default Observer model unless you configure one explicitly.

## Bundled Model Mapping

The generated `opencode-go` preset maps each specialist to a model tuned for its
role:

| Agent | Model |
|-------|-------|
| Orchestrator | `opencode-go/minimax-m3` (`thinking`) |
| Oracle | `opencode-go/qwen3.8-max` (`xhigh`) |
| Explorer | `opencode-go/deepseek-v4.1-flash` (`high`) + MCPs |
| Designer | `opencode-go/kimi-k2.7-code` |
| Fixer | `opencode-go/deepseek-v4.1-flash` (`high`) |
| Observer | `opencode-go/mimo-v2.5` |

## Generated Config Shape

Your generated config includes `opencode-go` under `presets` and activates it by
setting the top-level `preset` field:

```jsonc
{
  "preset": "opencode-go",
  "disabled_agents": [],
  "presets": {
    "opencode-go": {
      "orchestrator": {
        "model": "opencode-go/minimax-m3",
        "variant": "thinking"
      },
      "oracle": {
        "model": "opencode-go/qwen3.8-max",
        "variant": "xhigh"
      },
      "explorer": {
        "model": "opencode-go/deepseek-v4.1-flash",
        "variant": "high"
      },
      "designer": {
        "model": "opencode-go/kimi-k2.7-code"
      },
      "fixer": {
        "model": "opencode-go/deepseek-v4.1-flash",
        "variant": "high"
      },
      "observer": {
        "model": "opencode-go/mimo-v2.5"
      }
    }
  }
}
```

## Skill Reference

The generated config carries models only. Each agent keeps its bundled Skill
and MCP defaults at registration: the Orchestrator keeps every bundled Skill,
and Explorer keeps `context7` and `gh_grep`. The removed per-agent `skills` and
`mcps` fields are no longer written; change these grants with native
`agents.<id>.permissions` rules in `opencode.json[c]`
([Skills](../skills.md#skills-assignment), [MCPs](../mcps.md)).

| Skill | Description | Source |
| --- | --- | --- |
| `*` | Every registered skill, as granted to the Orchestrator | `public` |

For the complete configuration reference, see
[Configuration](../configuration.md).

# $40 Preset

This preset pairs **Claude Pro ($20/month)** with **ChatGPT Plus ($20/month)**.

It represents the powerhouse dual-subscription setup for developers holding both top-tier consumer plans, totaling **$40/month**.

- **Anthropic (Claude Pro)** handles high-level human interaction and visual aesthetics via `claude-opus-5-5` as **Orchestrator** and **Designer**, eliminating interrogation loops and stiff robotic hesitation.
- **OpenAI (ChatGPT Plus)** handles lightning-fast reconnaissance via `gpt-6-luna` (**Explorer**), adversarial architectural and bug scrutiny via `gpt-6-astra` (**Oracle**), and concrete code implementation via `gpt-6.1-sol` (**Fixer**).
- **Council** uses `gpt-6.1-sol` as the synthesizer, cross-examining competing verdicts between `gpt-6-astra` (Seat Alpha) and `claude-opus-5-5` (Seat Beta).

---

## The Config

```jsonc
{
  "preset": "fortydollars",
  "presets": {
    "fortydollars": {
      "orchestrator": {
        "model": "anthropic/claude-opus-5-5",
        "variant": "xhigh",
        "permission": { "context7_*": "allow" },
      },
      "explorer": {
        "model": "openai/gpt-6-luna",
        "variant": "xhigh",
      },
      "oracle": {
        "model": "openai/gpt-6-astra",
        "variant": "max",
      },
      "council": {
        "model": "openai/gpt-6.1-sol",
        "variant": "max",
      },
      "designer": {
        "model": "anthropic/claude-opus-5-5",
        "variant": "high",
      },
      "fixer": {
        "model": "openai/gpt-6.1-sol",
        "variant": "xhigh",
      },
    },
  },
  "council": {
    "default_preset": "fortydollars",
    "presets": {
      "fortydollars": {
        "alpha": {
          "model": "openai/gpt-6-astra",
          "variant": "max",
        },
        "beta": {
          "model": "anthropic/claude-opus-5-5",
          "variant": "max",
        },
      },
    },
  },
}
```

## Skill Reference

Role defaults supply the bundled Skill grants: the Orchestrator keeps every
bundled Skill, and Explorer keeps its default MCP servers (`context7`,
`gh_grep`). Per-agent Skill and MCP access is configured with native
`permission` rules; see [Skills](../skills.md#skills-assignment) and
[MCPs](../mcps.md).

| Skill | Description | Source |
| --- | --- | --- |
| `*` | Every registered skill, as granted to the Orchestrator | `public` |

For the complete configuration reference, see [Configuration](../configuration.md).

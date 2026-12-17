# $30 Preset

This preset pairs **Codex Plus ($20/month)** with **GitHub Copilot Pro ($10/month)**.

Codex Plus covers the OpenAI models and Copilot covers the design models, so you get a mixed-provider setup for about **$30/month total**.

---

## The Config

```jsonc
{
  "preset": "thirtydollars",
  "presets": {
    "thirtydollars": {
      "orchestrator": {
        "model": "openai/gpt-6-sol",
        "variant": "medium",
        "permission": { "context7_*": "allow" },
      },
      "oracle": { "model": "openai/gpt-6-astra", "variant": "high" },
      "explorer": { "model": "openai/gpt-6-luna", "variant": "low" },
      "designer": { "model": "github-copilot/gemini-3.5-flash" },
      "fixer": { "model": "openai/gpt-6-luna", "variant": "medium" },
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

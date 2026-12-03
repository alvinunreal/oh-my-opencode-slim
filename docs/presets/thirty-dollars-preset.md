# $30 预设

此预设搭配使用 **Codex Plus（$20/月）** 和 **GitHub Copilot Pro（$10/月）**。

Codex Plus 提供 OpenAI 模型，Copilot 提供设计模型，因此**每月总计约 $30** 即可获得一套混合提供商配置。

---

## 配置

```jsonc
{
    "preset": "thirtydollars",
    "presets": {
      "thirtydollars": { "orchestrator": { "model": "openai/gpt-6-sol", "variant": "medium", "skills": [ "*" ], "mcps": [ "*" ] },
        "oracle": { "model": "openai/gpt-6-astra", "variant": "high", "skills": [], "mcps": [] },
        "explorer": { "model": "openai/gpt-6-luna", "variant": "low", "skills": [], "mcps": [ "context7", "gh_grep" ] },
        "designer": { "model": "github-copilot/gemini-3.5-flash", "skills": [], "mcps": [] },
        "fixer": { "model": "openai/gpt-6-luna", "variant": "medium", "skills": [], "mcps": [] }
      }
    }
  }
```

## 技能参考

| 技能 | 说明 | 来源 |
| --- | --- | --- |
| `*` | 所有已安装技能（通配符） | `public` |

完整配置参考请参阅[配置](../configuration.md)。

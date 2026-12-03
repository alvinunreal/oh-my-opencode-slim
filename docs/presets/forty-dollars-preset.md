# $40 预设

此预设搭配使用 **Claude Pro（$20/月）** 和 **ChatGPT Plus（$20/月）**。

对于同时订阅这两款顶级个人套餐的开发者，这是一套强大的双订阅配置，总计 **$40/月**。

- **Anthropic（Claude Pro）** 通过担任**编排器**和**设计师**的 `claude-opus-5-5` 负责高层次的人机交互与视觉美感，消除反复盘问以及生硬、机械的犹豫。
- **OpenAI（ChatGPT Plus）** 通过 `gpt-6-luna`（**探索者**）执行极速探查，通过 `gpt-6-astra`（**架构顾问**）对架构和缺陷进行对抗式审查，并通过 `gpt-6.1-sol`（**修复者**）完成具体的代码实现。
- **理事会**使用 `gpt-6.1-sol` 作为综合器，对 `gpt-6-astra`（Alpha 席位）和 `claude-opus-5-5`（Beta 席位）的不同裁决进行交叉质询。

---

## 配置

```jsonc
{
  "preset": "fortydollars",
  "presets": {
    "fortydollars": {
      "orchestrator": {
        "model": "anthropic/claude-opus-5-5",
        "variant": "xhigh",
        "skills": [ "*" ],
        "mcps": [ "*" ]
      },
      "explorer": {
        "model": "openai/gpt-6-luna",
        "variant": "xhigh",
        "skills": [],
        "mcps": [ "context7", "gh_grep" ]
      },
      "oracle": {
        "model": "openai/gpt-6-astra",
        "variant": "max",
        "skills": [],
        "mcps": []
      },
      "council": {
        "model": "openai/gpt-6.1-sol",
        "variant": "max",
        "skills": [],
        "mcps": []
      },
      "designer": {
        "model": "anthropic/claude-opus-5-5",
        "variant": "high",
        "skills": [],
        "mcps": []
      },
      "fixer": {
        "model": "openai/gpt-6.1-sol",
        "variant": "xhigh",
        "skills": [],
        "mcps": []
      }
    }
  },
  "council": {
    "default_preset": "fortydollars",
    "presets": {
      "fortydollars": {
        "alpha": {
          "model": "openai/gpt-6-astra",
          "variant": "max"
        },
        "beta": {
          "model": "anthropic/claude-opus-5-5",
          "variant": "max"
        }
      }
    }
  }
}
```

## 技能参考

| 技能 | 说明 | 来源 |
| --- | --- | --- |
| `*` | 所有已安装技能（通配符） | `public` |

完整配置参考请参阅[配置](../configuration.md)。

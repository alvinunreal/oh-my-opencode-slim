# OpenCode Go 预设

`opencode-go` 让 Pantheon 智能体使用 OpenCode Go 模型运行，
以替代默认的 OpenAI 配置。

安装程序同时生成 `openai` 和 `opencode-go`。除非在安装时选择 OpenCode Go
或之后切换到它，否则始终启用 OpenAI。

由于 `opencode-go` 的编排器模型（`minimax-m3`）不支持多模态，
使用 `--preset=opencode-go` 安装时还会启用观察者智能体，
并为其配置 `opencode-go/mimo-v2.5`（原生全模态模型），用于
视觉分析。

## 安装并启用 OpenCode Go

```bash
bunx oh-my-opencode-slim@latest install --preset=opencode-go
```

然后完成身份验证并刷新模型列表：

```bash
opencode auth login
opencode models
```

在 OpenCode v2 上，请改用 `opencode models`。

## 运行时切换

如果配置中已包含这两个预设，在 OpenCode 中输入 `/preset opencode-go`
即可直接应用该预设（仍需重新加载）。

完整的运行时切换流程请参阅
[预设切换](preset-switching.md)。如果最初安装时使用了默认的 OpenAI 预设，还需在配置中添加
`"disabled_agents": []`，并重启 OpenCode，确保在切换到 `opencode-go` 之前
观察者已可用。

`disabled_agents` 是全局配置，并非按预设配置。如果之后切回 OpenAI
并在保留 `"disabled_agents": []` 的情况下重启，观察者将继续启用，
并使用默认的观察者模型，除非为它显式配置了其他模型。

## 内置模型映射

生成的 `opencode-go` 预设将每个专业智能体映射到针对其职责
优化的模型：

| 智能体 | 模型 |
|-------|-------|
| 编排器 | `opencode-go/minimax-m3`（`thinking`） |
| 架构顾问 | `opencode-go/qwen3.8-max`（`xhigh`） |
| 探索者 | `opencode-go/deepseek-v4.1-flash`（`high`）+ MCP |
| 设计师 | `opencode-go/kimi-k2.7-code` |
| 修复者 | `opencode-go/deepseek-v4.1-flash`（`high`） |
| 观察者 | `opencode-go/mimo-v2.5` |

## 生成的配置结构

生成的配置在 `presets` 下包含 `opencode-go`，并通过设置顶层
`preset` 字段来启用它：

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

## 技能参考

此预设通过 `generateLiteConfig` 定义各智能体的 `skills`（编排器获得 `skills: ["*"]`）。生成的配置会省略 `mcps`，改为应用运行时默认值，因此探索者仍会获得 `context7` 和 `gh_grep`。

| 技能 | 说明 | 来源 |
| --- | --- | --- |
| `*` | 所有已安装技能（通配符） | `public` |

完整配置参考请参阅
[配置](../configuration.md)。

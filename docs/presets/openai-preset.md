# OpenAI 预设

`openai` 是默认生成的预设。安装程序同时生成 `openai`
和 `opencode-go`；除非选择后者，否则默认运行 OpenAI。

## 安装并启用 OpenAI

```bash
bunx oh-my-opencode-slim@latest install
```

然后完成身份验证并刷新模型列表：

```bash
opencode auth login
opencode models
```

在 OpenCode v2 上，请改用 `opencode models`。

## 运行时切换

如果配置中已包含这两个预设，在 OpenCode 中输入 `/preset openai`
即可直接应用该预设（仍需重新加载）。

完整的运行时切换流程请参阅
[预设切换](preset-switching.md)。

## 内置模型映射

生成的 `openai` 预设为每个专业智能体分配一个 OpenAI 模型：

| 智能体 | 模型 |
|-------|-------|
| 编排器 | `openai/gpt-6.1-sol`（`medium`） |
| 架构顾问 | `openai/gpt-6.1-sol`（`high`） |
| 探索者 | `openai/gpt-6-luna`（`low`） |
| 设计师 | `openai/gpt-6-luna`（`medium`） |
| 修复者 | `openai/gpt-6.1-sol`（`low`） |

## 生成的配置结构

生成的配置在 `presets` 下包含 `openai`，并通过设置顶层
`preset` 字段来启用它：

```jsonc
{
  "preset": "openai",
  "presets": {
    "openai": {
      "orchestrator": {
        "model": "openai/gpt-6.1-sol",
        "variant": "medium",
        "skills": ["*"]
      },
      "oracle": {
        "model": "openai/gpt-6.1-sol",
        "variant": "high",
        "skills": ["simplify"]
      },
      "explorer": {
        "model": "openai/gpt-6-luna",
        "variant": "low",
        "skills": []
      },
      "designer": {
        "model": "openai/gpt-6-luna",
        "variant": "medium",
        "skills": []
      },
      "fixer": {
        "model": "openai/gpt-6.1-sol",
        "variant": "low",
        "skills": []
      }
    }
  }
}
```

各智能体的 MCP 默认值（例如为 `explorer` 分配 `context7` 和 `gh_grep`）
在运行时应用；生成的配置会省略这些值，避免将过时的值
固定在配置中。

## 技能参考

下表列出了各项技能的简要说明和来源。上方配置块
展示了各智能体使用的技能。`author` 表示作者自己的第三方
技能（不属于本插件）；`public` 表示公开的工具、框架或 MCP
服务器。

| 技能 | 说明 | 来源 |
| --- | --- | --- |
| `*` | 所有已安装技能（通配符） | `public` |
| `simplify` | 代码简化 | `public` |

完整配置参考请参阅
[配置](../configuration.md)。

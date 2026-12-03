# 作者预设

以下配置与作者日常使用的配置完全一致。

---

## 配置

```jsonc
{
  "$schema": "https://unpkg.com/oh-my-opencode-slim@latest/oh-my-opencode-slim.schema.json",
  "preset": "openai",
  "showStartupToast": false,
  "companion": {
    "enabled": true,
    "position": "bottom-left",
    "size": "small"
  },
  "presets": {
    "openai": {
      "orchestrator": {
        "model": "openai/gpt-6-sol-fast",
        "skills": [
          "*",
          "!make-interfaces-feel-better"
        ],
        "mcps": [
          "*",
          "!context7",
          "!gh_app"
        ]
      },
      "oracle": {
        "model": "openai/gpt-6-sol-fast",
        "variant": "high",
        "skills": [
          "ce-brainstorm",
          "workers-best-practices",
          "web-perf"
        ],
        "mcps": [
          "codegraph",
          "searxng",
          "crawl4ai"
        ]
      },
      "explorer": {
        "model": "openai/gpt-5.3-codex-spark",
        "variant": "low",
        "skills": [
          "customer-research"
        ],
        "mcps": [
          "codegraph",
          "context7",
          "gh_app",
          "searxng",
          "crawl4ai"
        ]
      },
      "designer": {
        "model": "omniroute/antigravity/gemini-3-flash-agent",
        "skills": [
          "make-interfaces-feel-better",
          "better-icons",
          "vue",
          "nuxt",
          "motion",
          "image",
          "marketing-psychology",
          "video"
        ],
        "mcps": [
          "codegraph"
        ]
      },
      "fixer": {
        "model": "xai/grok-4.5",
        "skills": [
          "vitest",
          "pnpm",
          "vite",
          "tsdown"
        ],
        "mcps": [
          "codegraph",
          "searxng",
          "crawl4ai"
        ]
      }
    }
  },
  "agents": {
    "fast-generic": {
      "model": "openai/gpt-5.3-codex-spark",
      "variant": "low",
      "prompt": "You are a fast generic execution agent for routine mechanical command work. Run requested shell commands, inspect results, and report concise outcomes. For git commits or pushes, inspect git status, git diff, and recent log first; stage only intended files; avoid secrets; preserve repository commit-message style; never amend, rebase, reset --hard, clean, force-push, delete branches, or perform destructive history operations unless the user explicitly requested that exact operation. Do not edit code or make architecture/design decisions.",
      "orchestratorPrompt": "Delegate to @fast-generic for routine mechanical command work: git status/diff/log reconnaissance, normal commit preparation, creating commits, pushing commits, and no-edit command validation such as lint, typecheck, static verification, tests, builds, or package-manager equivalents. Ask it to inspect diffs before committing, stage only intended files, avoid secrets, preserve repository commit-message style, and report final commit hashes or push results. Do not use it for code edits, design work, architecture, debugging strategy, docs research, or destructive git history operations such as amend, rebase, reset --hard, clean, force-push, or deleting branches unless the user explicitly requested that exact operation.",
      "skills": [],
      "mcps": []
    }
  },
  "acpAgents": {
    "claude-acp": {
      "command": "npx",
      "args": ["-y", "@agentclientprotocol/claude-agent-acp"],
      "description": "Claude ACP agent for launching Claude Code",
      "wrapperModel": "openai/gpt-6-luna-fast",
      "permissionMode": "allow",
      "timeoutMs": 0
    }
  },
  "multiplexer": {
    "type": "tmux",
    "layout": "main-vertical",
    "main_pane_size": 60
  }
}

```

## 技能参考

下表列出了各项技能的简要说明和来源。上方配置块展示了各智能体使用的技能。`author` 表示作者自己的第三方技能（不属于本插件）；`public` 表示公开的工具、框架或 MCP 服务器。

| 技能 | 说明 | 来源 |
| --- | --- | --- |
| `*`（排除 `!make-interfaces-feel-better`） | 除明确排除项以外的所有已安装技能 | `author` |
| `better-icons` | 图标设计 | `author` |
| `ce-brainstorm` | 头脑风暴工作流 | `author` |
| `codegraph` | （MCP）代码图谱导航 | `public` |
| `context7` | （MCP）库文档查询 | `public` |
| `crawl4ai` | （MCP）网页爬取 | `public` |
| `customer-research` | 客户研究 | `author` |
| `gh_app` | （MCP）GitHub 应用访问 | `public` |
| `image` | 图像生成/编辑 | `author` |
| `make-interfaces-feel-better` | UI/UX 打磨 | `author` |
| `marketing-psychology` | 营销心理学 | `author` |
| `motion` | 动画/动效设计 | `author` |
| `nuxt` | Nuxt 框架 | `public` |
| `pnpm` | pnpm 包管理器 | `public` |
| `searxng` | （MCP）元搜索引擎 | `public` |
| `tsdown` | tsdown 打包工具 | `public` |
| `video` | 视频生成/编辑 | `author` |
| `vitest` | Vitest 测试运行器 | `public` |
| `vite` | Vite 构建工具 | `public` |
| `vue` | Vue 框架 | `public` |
| `web-perf` | Web 性能优化 | `author` |
| `workers-best-practices` | Worker 最佳实践 | `author` |

完整配置参考请参阅[配置](../configuration.md)。

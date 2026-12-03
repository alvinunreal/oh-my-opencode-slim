# 安装指南

当前源码要求使用 **OpenCode 2.3.0 或更新版本**。已发布的 npm 标签可能
落后于 `master`；测试尚未发布的变更时，请使用本地检出的源码。

## 面向人类用户

### 快速安装

```bash
bunx oh-my-opencode-slim@latest install
# Non-interactive installer:
bunx oh-my-opencode-slim@latest install --no-tui
```

CLI 兼容 Node；也可以使用 `npx`。`--no-tui` 用于选择安装器
界面，不等同于运行时的 `tui: false` 设置。

使用 `install --help` 查看所有参数。常用选项包括
`--preset=<openai|opencode-go>`（默认为 `openai`）、`--dry-run` 和 `--reset`。
安装器会生成这两个具名预设；当前模型映射见
[OpenAI](presets/openai-preset.md) 和 [OpenCode Go](presets/opencode-go-preset.md)
指南。选择 OpenCode Go 安装时，还会启用
支持视觉的观察者，因为其默认编排器仅支持文本。

除非显式使用 `--reset`，否则会保留现有 Slim 配置。
重置会在替换前写入 `.bak`；它不是用于修复单个
错误字段的命令。安装器会在 `opencode.json[c]` 中添加插件，在
同一用户目录中生成 Slim 配置，并且仅在
宿主未显式设置 `lsp` 时启用 LSP。`OPENCODE_CONFIG_DIR` 用于选择该目录。

通过 `bunx` 指定确切版本或非 `latest` 标签调用安装器时，会将解析出的
包版本固定在宿主配置中。`npx` 的缓存路径不包含原始
请求，因此其安装器写入的条目不会固定版本。

### 身份验证与检查

提供商身份验证需要用户交互：

```bash
opencode auth login
opencode auth list
opencode models
```

检查 `oh-my-opencode-slim.json[c]`，选择你实际有权访问的模型，
然后启动 OpenCode。`/plugins` 会显示插件激活错误。请让
编排器执行一次小规模委派，以验证所选的智能体/模型，
不要仅凭注册成功就认定可用。

内置技能在进程内注册，不会复制到你的技能目录。
`disabled_skills` 会跳过选定的内置技能，用户目录中的同名
技能会覆盖内置注册。参见[技能](skills.md)。

是否替换原生 `general`/`explore` 由运行时设置决定。设置
`replaceBuiltinSubagents: false` 即可保留它们；安装器无需
另一套智能体移除机制。

### 从检出的源码运行

```bash
git clone https://github.com/alvinunreal/oh-my-opencode-slim.git
cd oh-my-opencode-slim
bun install
bun run build
bun dist/cli/index.js install
```

请注册完整的包目录，不要只注册单个 `dist` 文件：构建产物使用
相对路径的 ESM 分块和可选依赖。更新时依次运行 `git pull`、
`bun install` 和 `bun run build`，然后重启或重新加载 OpenCode。

### 请另一个编程智能体协助

```text
Install and configure oh-my-opencode-slim using its Installation Guide:
https://github.com/alvinunreal/oh-my-opencode-slim/blob/master/docs/installation.md
```

## 面向 LLM 智能体

1. 检查 `opencode --version` 是否满足宿主最低版本要求。
2. 阅读现有配置；必要时使用 `--dry-run`，未经批准不要重置
   自定义配置。
3. 按要求的预设/界面运行安装器。
4. 向用户提供具体的身份验证步骤。不要代用户执行交互式登录，
   也不要暴露已存储的凭据。
5. 在项目目录中运行 `oh-my-opencode-slim doctor`，并使用可用模型验证一次小规模原生
   委派。

模型阵容、功能禁用、权限和提示词覆盖属于
[配置](configuration.md)的范畴，不应另外建立安装器专用的配置模式。

<a id="upgrading"></a>

## 升级

加载要求较新宿主的源码版本前，请先升级 OpenCode：

```bash
npm install -g @opencode/cli@latest
opencode --version
```

可根据所用包管理器改用等效命令。当前
Slim 代码不包含 OpenCode 1 运行时；切换到
原生生命周期前，请先完成托管模式下的工作。

检查**每一个继承的配置层**，包括 `OPENCODE_CONFIG_DIR`、
优先使用的 JSONC 文件、祖先目录中的 `.opencode`，以及
位于 `$HOME` 下的项目所继承的 `~/.opencode`。在每个项目目录中运行 `oh-my-opencode-slim doctor`。
[发现规则](configuration.md#config-files)同时适用于
运行时和诊断。

OpenCode 现在负责子会话执行、同一会话内的延续、引导、持久化
作业、重启恢复和完成通知。Slim 不再提供作业看板、
短别名、可复用会话池、周期性的空闲 TODO 调度器或托管
限制。默认任务模式为 `native`；`off` 默认会移除 Slim 任务工具和
会话预设路由。`sessionPresetRouting` 仍可独立
选择。

| 旧设置 | 当前行为 |
|---|---|
| `backgroundJobs.mode: "managed"` | 现有加载器会应用 `native` 并发出警告；如果不需要 Slim 任务控制工具，请选择 `off` |
| 设置 `backgroundJobs.enabled: false`，未设置 `mode` | 现有加载器会将原先的禁用选择保留为 `off`，并发出警告 |
| 设置为正数的 `backgroundJobs.concurrency` 限制 | 拒绝启动：Slim 无法在原生宿主上强制执行这些限制 |
| 设置为正数的 `backgroundJobs.wallClockTimeoutMs` | 出于同样原因拒绝启动 |
| 旧版看板/复用/唤醒/截止期限设置 | 已移除；不会创建等效的插件机制 |
| 根级 `webfetch` 区块 | 已移除；使用 `disabled_tools: ["webfetch"]` 可仅保留原生抓取 |
| 禁用 `auto-update-checker` 钩子 | 已移除；请使用 `autoUpdate: false` |
| `fallback.continuationPolicy`, `fallback.initialRetryDelayMs` | 拒绝启动：两者都不控制原生 V2 回退；即使任务模式或钩子已关闭，也应移除这些键 |
| `routingBlock` | 移除此键。原生 `subagent` 会列出允许的智能体及其描述；Slim 不再单独渲染 `<Agents>` 区块 |
| Slim 的 `agents.<name>.subagents` 及预设中的对应字段 | 使用[原生子智能体权限](configuration.md#native-delegation-permissions)实现所需限制，再移除此键。加载会失败，不会通过丢弃配置层来放宽权限 |

显式设置的宿主限制会在合并前检查，即使更近的配置层选择了
`off` 也不例外。错误会指出源文件和设置。例如：

```text
<config path>: Unsupported backgroundJobs.concurrency.providerConcurrency.openai = 2 on OpenCode v2: Slim no longer enforces this limit. Remove the key or set it to 0, then run /reload.
```

激活被拒绝时，使用 `/plugins` → 查看错误或运行 `doctor`，修正
指出的文件后执行 `/reload`。禁用功能和无效限制是不同的情况：
更近的覆盖配置不能掩盖无法兑现的限制承诺。

### 现有工作与恢复

旧 Slim 看板/投递记录不会被读取或更改。插件既不会
将其导入原生作业，也不会删除。宿主中的原有会话仍保留在
OpenCode 中；使用原生 `subagent(sessionID, prompt)` 可继续已知的子会话。
旧别名不是原生会话 ID。

宿主恢复采用**至少一次**语义，对外部副作用不保证恰好一次。
结果不确定的提交仍有可能已经生效；不要盲目重新发送。
不运行宿主恢复扫描的独立嵌入场景，也不会
从 Slim 获得此扫描。参见[后台编排](background-orchestration.md)。

## 故障排查

| 现象 | 检查项 |
|---|---|
| 安装器失败 | `install --help`、配置路径是否可写，以及依赖安装情况 |
| 提示存在现有配置 | 保留现有配置，或显式选择 `--reset`；不要将此提示与激活失败混淆 |
| 智能体不回答 | `opencode auth list`、可用模型、`/plugins` 和项目中的 `doctor` 输出 |
| 缺少 Slim 任务工具 | 宿主最低版本、`backgroundJobs.mode` 和 `disabled_tools`；`off` 模式下原生子智能体仍可工作 |
| 本地构建可以加载，但 HTML 提取失败 | 必须能从包目录解析可选依赖 `jsdom` |
| 窗格无法打开 | 使用共享服务或显式指定 `--server`；`--standalone` 不支持 Slim 窗格 |

有关窗格部署、身份验证和后端设置，请使用
[终端复用器集成](multiplexer-integration.md)指南，不要使用旧版 `--port` 或
后台子智能体环境变量方案。

编辑器自动补全使用与版本相符的生成模式文件：

```jsonc
{
  "$schema": "https://unpkg.com/oh-my-opencode-slim@latest/oh-my-opencode-slim.schema.json"
}
```

对于检出的未发布源码，请使用本地生成的模式文件，不要使用较旧的
已发布标签。有关所依赖的宿主契约和验证，参见
[OpenCode 2 适配器](../src/v2/codemap.md)。

## 卸载

1. 从原生 `opencode.json[c]` 的 `plugins` 中移除 Slim；如果还单独
   注册在 `tui.json` 的 `plugins` 中，也应移除。遵循 `OPENCODE_CONFIG_DIR` 的设置。
2. 仅在不再需要时移除 Slim 配置。检查 `.jsonc`、`.json`
   和备份，不要不加区分地删除自定义数据。
3. 内置技能会随插件一同消失。检查用户技能目录下
   旧版复制的技能；仅移除不再使用的副本。
4. 旧版安装器可能写入了 `agent.general`/`agent.explore` 禁用设置，
   或 `OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS` 和
   `OPENCODE_ENABLE_EXA` 的 shell 导出语句。如果不再需要，请移除安装器写入的条目。
   插件不存在时，运行时替换会停止。
5. 仅在不需要时移除可选的伴侣资源；其路径见
   [伴侣](companion.md)。不要更改共享的宿主会话存储
   和凭据。

重启 OpenCode，确认 `/plugins` 中不再列出 Slim，且其
智能体和命令已消失。身份验证状态不能用作插件清单。

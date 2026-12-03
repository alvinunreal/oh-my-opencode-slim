# ACP 智能体

将外部[智能体客户端协议](https://agentclientprotocol.com/)智能体
作为可选的 OpenCode 子智能体提供。

当你希望编排器将任务委派给与软件对接的工具时，可以使用此功能，
例如 Claude Code ACP、Gemini ACP 或其他兼容 ACP 的编程智能体。

## 工作原理

每个已启用的 `acpAgents` 条目都会创建一个轻量的封装子智能体。在
`disabled_tools` 中禁用 `acp_run` 会移除该工具及其封装智能体；通过
`disabled_agents` 禁用某个封装智能体则不影响其他 ACP 智能体。
封装智能体只能调用 `acp_run`，其执行步骤如下：

1. 检查调用方智能体，并请求启动权限。
2. 启动已配置的 ACP 子进程，通过 stdio 通信并发送 `initialize`。
3. 使用 `session/new` 创建会话；如果提供了 `acp_run.model`，则验证服务器公布的
   选择器，并通过 `session/set_config_option` 确认选择。
4. 仅在选择成功后通过 `session/prompt` 发送任务。
5. 收集 `session/update` 中的 `agent_message_chunk` 文本，并返回输出。

封装智能体受沙箱隔离，无法使用常规本地工具，例如 `bash`、`edit`、
`task`、`webfetch`、`grep` 和 `glob`。

## 配置

将 `acpAgents` 添加到 `~/.config/opencode/oh-my-opencode-slim.jsonc` 或
项目本地的 `.opencode/oh-my-opencode-slim.jsonc` 文件中：

```jsonc
{
  "acpAgents": {
    "claude-research": {
      "command": "claude-code-acp",
      "args": [],
      "description": "Claude Code subscription agent for deep research",
      "wrapperModel": "openai/gpt-6-luna",
      "permissionMode": "ask",
      "timeoutMs": 300000
    },
    "gemini-acp": {
      "command": "gemini",
      "args": ["--experimental-acp"],
      "description": "Gemini CLI through ACP"
    }
  }
}
```

修改配置后重启 OpenCode，然后直接调用生成的智能体：

```text
@claude-research investigate this bug and summarize the likely cause
```

也可以在其路由提示词与任务匹配时，让编排器将任务委派给它。

## 选项

| 选项 | 类型 | 默认值 | 说明 |
|--------|------|---------|-------------|
| `command` | string | - | ACP 可执行程序。命令行标志应放在 `args` 中，不要写在此处。 |
| `args` | string[] | `[]` | ACP 命令的参数。 |
| `env` | object | `{}` | 传递给子进程的额外环境变量。 |
| `cwd` | string | 当前项目目录 | 覆盖工作目录。ACP 路径应为绝对路径。 |
| `description` | string | 自动生成 | 向 OpenCode 和编排器展示的角色说明。 |
| `prompt` | string | 自动生成 | 封装子智能体的完整提示词，通常无需设置。 |
| `orchestratorPrompt` | string | 自动生成 | 注入编排器提示词的完整路由区块。 |
| `wrapperModel` | string | 预设的主模型 | 封装子智能体使用的模型；未设置时使用预设的主模型，再回退到会话模型。 |
| `permissionMode` | `ask` \| `allow` \| `reject` | `ask` | 对 ACP 权限请求的响应方式。 |
| `timeoutMs` | integer | `0` | 单次 ACP 运行的超时时间，单位为毫秒。`0` 表示禁用超时。 |

> **`permission` 与 `permissionMode`：** 两者是不同的概念。
> - **`permission`**（用于常规自定义智能体、内置智能体和预设智能体）提供由 SDK 强制执行、支持模式匹配的逐工具规则，表达能力更强，接受 `ask`/`allow`/`deny`。参见[智能体权限](configuration.md#agent-permissions)。
> - **`permissionMode`**（仅用于 ACP 智能体）控制插件如何响应外部 ACP 子进程的权限请求，选项较简单，为 `ask`/`allow`/`reject`。

## 为每次调用选择内层模型

两种模型选择相互独立：

- **外层封装：** `wrapperModel`（或原生 `subagent.model`）选择
  调用工具的 OpenCode 模型。可以按需固定此模型。
- **内层 ACP 模型：** 可选的 `acp_run.model` 指定外部 ACP 服务器
  公布的精确选择器，仅对本次调用生效。它不是
  OpenCode 的 `provider/model`，也不会读取或转换宿主的会话模型。

对于公布了 `fable` 选择器的服务器，封装智能体会这样调用：

```text
acp_run(agent: "claude-code", model: "fable", prompt: "Investigate this bug")
```

已在某个服务器上观察到 `fable`；可用的选择器取决于你的
服务器及其版本。不要猜测其他模型的别名。后续调用可以提供
*另一个已公布的选择器*，而无需更改外层封装模型。
省略 `model` 时使用外部智能体的默认模型：不会记住之前的
选择，也没有进程级全局模型状态或环境修改。每次调用
都会启动各自的 ACP 子进程和会话，并行调用也不例外。

### 通过封装智能体委派任务

自动生成的编排器指引会在**委派提示词**中
传递明确的内层模型选择，例如：

```text
Inner ACP selector: fable
Task: Investigate this bug and summarize the likely cause.
Constraints: Read-only; do not change files.
```

自动生成的封装提示词仅包含封装智能体的角色和
外层与内层的区别；调用语法及参数语义由 `acp_run` 工具描述定义。
这种提取**由 LLM 完成**：没有新增原生
`subagent` 参数，也没有针对委派文本的确定性解析器。原生
`subagent.model` 仍然只选择外层封装模型，不得用它
选择内层 ACP 模型。

封装智能体不得根据自身模型、之前的调用，或
任务内容中偶然出现的模型名称推断选择器。它会原样传递明确请求的内层
选择器；只有请求未指定内层选择器时才省略该参数。
精确选择器的验证规则和省略参数的语义由 `acp_run` 工具的
模式定义。

自定义的 `acpAgents.<name>.prompt` 和 `orchestratorPrompt` 覆盖项会替换
各自自动生成的指令。它们会绕过默认的提取与路由
指引，因此编写者必须自行保留相同的外层与内层区分，并明确要求
转发选择器。工具无法推断覆盖项是否遗漏了
请求中指定的选择。

### 协议与失败行为

ACP 的 `session/new` 响应必须公布且仅公布一个用于选择模型的配置
选项（ID 或类别为 `model`），其平铺或分组选项中必须包含
请求的精确值。发送提示词前，`session/set_config_option` 必须返回
相同的选项 ID，且 `currentValue` 必须与请求值完全一致。选项缺失或
有歧义、值不受支持、设置操作出错，或确认结果
不匹配时，都会停止运行，不发送提示词。不会使用
`session/set_model` 模拟旧协议，也不会静默回退到默认模型。
省略模型参数时不要求存在模型配置选项，也不会发送设置请求。

超时计时从获得启动权限后开始，涵盖 ACP 启动、
模型选择和提示词处理。创建进程前中止会阻止启动；如果在选择过程中超时或中止，
即使随后收到确认，也不会触发提示词发送。
所有执行路径都会等待子进程清理完成。

成功时，桥接层会尽力调用元数据接口，传入 `requestedModel`
和 `acpModel`，两者均保存请求并获确认的精确 **ACP 选择器**。
这些字段记录协议确认结果，不能证明提供商的
最终路由。是否在 UI 中显示取决于宿主；即使元数据回调抛出异常，
后端输出也不会改变。

## 身份验证

ACP 智能体可能在初始化时公布 `authMethods`，也可能要求在
`session/new` 之前完成身份验证。如果智能体报告需要身份验证的错误，
桥接层会尝试使用其公布的第一种身份验证方法。

有些智能体仍需要先手动设置。例如，在使用封装智能体之前，
先在终端中运行外部智能体的登录命令：

```bash
claude /login
```

请使用你的 ACP 服务器要求的命令。

## 进度展示

外部智能体工作时，`acp_run` 会将 ACP 进度作为实时工具元数据
流式传入父会话的 TUI：工具调用（`tool_call` /
`tool_call_update`）显示为 `▸ Title` / `✓ Title` 行，计划更新
显示为计划区块。工具结果本身仍是智能体的最终
消息。

## 安全说明

- 插件会在启动已配置的子进程前请求许可。
- 封装智能体只能调用 `acp_run`。
- `acp_run` 只能由与之匹配的封装智能体调用。
- 外部 ACP 智能体仍可能根据自身的实现和权限流程
  运行自己的工具。
- 将机密信息保存在环境变量中，并仅通过 `env`
  传递所需的最少信息。

## 故障排查

- **智能体不可用：** 编辑配置后重启 OpenCode。
- **未知的 ACP 智能体：** 检查 `acpAgents` 的键名是否与你的
  `@agent` 名称匹配。
- **需要身份验证：** 直接运行 ACP 智能体的登录或身份验证设置命令。
- **没有输出：** 在终端或 ACP 客户端中验证该命令能否作为 ACP
  服务器正常运行。

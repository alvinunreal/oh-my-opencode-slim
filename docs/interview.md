<a id="interview"></a>

# 访谈

`/interview` 会打开本地浏览器 UI，让你在同一个 OpenCode 会话中细化功能构想。

在 Slim 配置中设置 `"disabled_commands": ["interview"]` 可以全局禁用该命令；
禁用的 `/interview` 不会被注册。

使用 `"interview": { "enabled": false }` 可以从冷启动阶段关闭整个访谈子系统。
该开关比 `disabled_commands` 更彻底：完全不构造访谈管理器、浏览器服务器和工具。
它还会禁用 `/implement`，因为 `/implement` 使用同一访谈流程；
如果只想隐藏命令名称，同时保持子系统可用，请使用 `disabled_commands`。
开关保持默认值（`true`）时，所有功能仍可用。

当聊天过于松散，而你希望有更清晰的问答流程，并将 Markdown 规格保存到仓库时，可以使用它。

> 提示：`/interview` 通常适合搭配快速模型。如果流程比预期慢，可在 OpenCode 中先按 `Ctrl+X`，再按 `m` 切换模型，选择更快的模型。

<a id="quick-start"></a>

## 快速开始

开始新的访谈：

```text
/interview build a kanban app for design teams
```

接下来会发生：

1. OpenCode 在当前会话中启动访谈
2. 默认在浏览器中打开一个本地主机页面
3. UI 显示当前问题和建议答案
4. 答案提交回同一会话
5. 仓库中的 Markdown 规格随之更新

OpenCode 会发布一个本地主机 URL，如下所示：

![访谈 URL](../img/interview-url.png)

浏览器 UI 如下所示：

![访谈网页](../img/interview-website.png)

恢复已有访谈：

```text
/interview interview/kanban-design-tool.md
```

如果文件位于配置的输出文件夹中，也可以按不含扩展名的文件名恢复：

```text
/interview kanban-design-tool
```

要恢复的文档必须包含访谈的 `## Current spec` 和 `## Q&A history` 部分；
无关的 Markdown 文件不会被修改。所属 OpenCode 会话被删除后，其访谈文档会被释放，
可由其他会话恢复。

共享仪表板停止后，会话会回退到本地访谈 URL，并要求重新提交仪表板中待处理的输入。
仅保存在已停止仪表板内存中的输入无法恢复。

<a id="what-the-tui-shows"></a>

## TUI 显示的内容

默认情况下，访谈不会打印规格或补丁差异。编排器会改为调用 `interview_submit_state`
工具，TUI 仅显示工具行（`⚙ interview_submit_state`）。

每轮结束后，服务会发布一行状态：

```text
⎔ Spec updated · N questions · UI: <url> · Doc: <path>
```

如果某轮结束时没有新状态，则改为发布一行错误：

```text
⎔ Interview update failed: <reason> · UI: <url>
```

补丁失败（包括打印状态的失败）会返回错误；对于服务发起的轮次，最多会收到一次修复提示。
对于用户手动输入的轮次，只显示错误，不启动修复；下一次服务轮次会携带简短说明，
要求以当前规格为基础重新生成补丁。失败补丁不会被部分应用：磁盘上保留最后一次接受的规格。

如果模型打印 `<interview_state>` 区块而未调用工具，桥接层会使用回退路径，
已打印的区块仍然可见。

使用插件工具允许列表的提供商必须将 `interview_submit_state` 加入允许列表，
然后完全重启；否则模型会使用文本区块回退路径。

将 `interview.printState` 设为 `true`，可保持完整的 `<interview_state>` 区块可见
（旧版行为）。参阅[选项](#options)。

<a id="what-the-browser-ui-gives-you"></a>

## 浏览器 UI 提供的功能

- 聚焦的提问流程，替代开放式聊天
- 明确标记为推荐项的建议答案
- 通过键盘选择当前问题的答案
- 需要时可自由输入自定义答案；没有选项的问题会直接显示文本框
- 显示 Markdown 访谈文件的路径
- 更大、更易阅读的访谈 UI

<a id="markdown-output"></a>

## Markdown 输出

默认情况下，访谈文件写入：

```text
interview/
```

示例：

```text
interview/kanban-design-tool.md
```

文件包含三个部分：

- `Frontmatter` - 用于恢复的会话元数据
- `Current spec` - 包含 11 个部分的结构化规格文档（引言、目的、需求、数据契约、验收标准等）
- `Q&A history` - 仅追加的问答记录

示例：

```md
# Kanban App For Design Teams

## Current spec

# Introduction
...

## 1. Purpose & Scope
...

## Q&A history

Q: Who is this for?
A: Design teams

Q: Is this web only or mobile too?
A: Web first
```

<a id="how-filenames-are-chosen"></a>

### 如何选择文件名

新的访谈 Markdown 文件名由构想转换成的短名加唯一 ID 组成。

示例：

- 用户输入：`build a kanban app for design teams with lightweight reviews`
- 文件：`interview/build-a-kanban-app-for-design-teams-with-lightwe-<uuid>.md`

规格中的标题不决定文件名。短名会转换为小写，每段连续的非字母数字字符都替换为 `-`，
再将结果截断至 48 个字符。

<a id="frontmatter"></a>

### 前置元数据

访谈文件包含 YAML 前置元数据，用于崩溃或重启后的恢复：

```yaml
---
sessionID: ses_abc123
baseMessageCount: 42
updatedAt: 2026-04-14T10:30:00.000Z
version: 1.0
date_created: 2026-04-14
owner: agent
tags: [spec, diagnostic]
consumedState: <sha256-hash>
status: complete
---
```

这样即使没有在线会话，仪表板也能从磁盘重建状态。

<a id="keyboard-shortcuts"></a>

## 键盘快捷键

在访谈页面中：

- `1`、`2`、`3` 等数字键选择当前问题的选项
- 最后一个数字键选择 `Custom`
- `↑` / `↓` 切换当前问题
- `Cmd+Enter` 或 `Ctrl+Enter` 提交
- `Cmd+S` 或 `Ctrl+S` 也可提交

<a id="modes"></a>

## 模式

访谈模块有两种模式：**按会话**（默认）和**仪表板**（需主动启用）。

<a id="per-session-mode-default"></a>

### 按会话模式（默认）

当 `port: 0`（或未设置）且 `dashboard: false`（或未设置）时，每个 OpenCode 进程
都会在操作系统分配的随机端口上运行自己的访谈服务器。服务器在首次调用 `/interview` 时
延迟启动，所有状态仅属于该会话。无需配置。

<a id="dashboard-mode"></a>

### 仪表板模式

`dashboard: true` 或 `port > 0` 会启用单个仪表板服务器，汇集本机**所有**
OpenCode 会话的访谈：

```jsonc
"interview": { "dashboard": true }               // default port 43211
"interview": { "dashboard": true, "port": 8888 } // custom port
"interview": { "port": 43211 }                   // port > 0 implies dashboard
```

- 一个 URL 列出所有当前和过去的访谈，仪表板会将答案转发回所属会话。
- 会话仍负责智能处理（驱动 LLM 并写入 `.md` 文件）；仪表板只是带 Web UI 的简单汇集器，
  因此不依赖跨进程 SDK。提交使用认领与确认协议，因此轮询失败绝不会悄悄丢弃排队中的操作。
- 它绑定到 `127.0.0.1`，通过令牌认证，重启后从 `.md` 文件的前置元数据重建状态。
  最先绑定端口的进程取得控制权；推送或健康探测失败后，其他进程会接管。
- 每个会话自动注册其项目目录，并默认扫描主目录下的输出文件夹。
  仪表板设置面板控制扫描天数（默认 30）、额外文件夹和会话发现。
<a id="configuration"></a>

## 配置

```jsonc
{
  "oh-my-opencode-slim": {
    "interview": {
      "maxQuestions": 2,
      "outputFolder": "interview",
      "autoOpenBrowser": true,
      "port": 0,
      "dashboard": false,
      "printState": false
    }
  }
}
```

<a id="options"></a>

### 选项

- `maxQuestions` - 每轮最多问题数，`1-10`，默认 `2`
- `outputFolder` - Markdown 文件的写入位置，默认 `interview`
- `autoOpenBrowser` - 交互式运行时，在默认浏览器中打开本地主机 UI，默认 `true`（在测试和 CI 中自动抑制）
- `port` - 访谈服务器端口，`0-65535`，默认 `0`（按会话模式下由操作系统分配）。设置固定端口会启用仪表板模式。注意：大多数系统上的 1-1023 端口需要提升权限。
- `dashboard` - 在默认端口（`43211`）上启用仪表板模式，默认 `false`。将 `port` 设为大于 `0` 的值也会启用仪表板模式。两者均设置时，以 `port` 为准。
- `printState` - 默认 `false`。为 `true` 时，访谈模型在 TUI 中打印完整的 `<interview_state>` 区块，且不会剔除该区块。为 `false` 时，使用不打印状态的提交工具路径。

<a id="patch-based-updates"></a>

### 基于补丁的更新

初始轮次写入一次完整规格。后续轮次提交一行 `summary` 状态和统一差异补丁，
补丁应用于磁盘上的 `Current spec` 正文。差异块行号以该正文为基准，不以 YAML 前置元数据
或问答历史为基准：旧侧行数表示删除行和上下文行，新侧行数表示结果行；
旧侧行数为零的差异块会在其从 1 开始计数的行号提示处插入。空补丁保持正文不变。
前置元数据中的 `consumedState` 哈希用于去除重复观测到的状态；失败的差异块始终进入修复流程，
不会被当作已应用。

初始轮次之后，缺少 `patch` 的状态会被拒绝，并返回 `Interview spec patch
required`。差异块无法应用时，访谈会进入 `patch did not
apply` 错误状态。服务发起的轮次会发送一次自动修复提示；用户手动输入的轮次则显示错误，
将修复推迟到下一次服务轮次。同一个服务轮次中，第二次补丁失败不会再次触发修复。

对同一构想重复执行 `/interview` 会恢复现有的非占位规格，即使进程已经重启也一样，
并使用基于补丁的恢复提示词，而非重新启动初始轮次。对于缺少构想哈希的旧文档，
自动匹配要求使用原始标题；否则请按路径恢复。

 `interview_submit_state` 工具是不打印状态的提交路径。通用 TUI 行中会省略其对象参数，
随后显示一行 `Spec updated` 或 `Interview update failed` 状态。
该工具允许主智能体使用，禁止子智能体使用。文本区块回退内容在 TUI 中仍然可见。
参阅[工具](tools.md#interview_submit_state)。

<a id="implementing-a-completed-spec"></a>

## 实现已完成的规格

答案在新的已接受状态将其纳入前，始终处于待处理状态。此时，`/implement` 会拒绝使用
活跃访谈及其显式路径。最新规格更新处于错误或等待修复状态时，也会拒绝执行，
即使最后接受的规格已无未解决问题。
`/implement` 指示智能体读取选中的已完成访谈 Markdown，并实现其中的 `Current spec`，
而不重新打印内容。有在线访谈时，只要仍有未解决问题就会拒绝执行；
接受一轮零问题状态后，无需按下**完成**即可运行。不带参数且没有活跃访谈时，
会回退到前置元数据含 `status: complete` 的最新文件；也可显式提供路径或不含扩展名的文件名，
但显式路径只有在其前置元数据包含 `status: complete` 时才会被接受。

重新打开已完成的访谈，会在新一轮开始前清除 `status: complete` 标记。
完成操作在文档锁内写入 `status: complete`，且具有幂等性，因此并发确认只会产生一次完成通知。

<a id="mode-selection"></a>

### 模式选择

| `port` | `dashboard` | 模式 |
|--------|-------------|------|
| `0`（默认） | `false`（默认） | 按会话 - 每个进程运行独立服务器 |
| `0` | `true` | 仪表板使用默认端口 43211 |
| `> 0` | 任意值 | 仪表板使用指定端口 |

v2 桥接层会收到全部六个访谈选项解析后的值，因此 OpenCode 加载 v2 插件入口时，
也会遵循 `maxQuestions`、`outputFolder`、`autoOpenBrowser`、`port`、`dashboard` 和
`printState`。

<a id="remote-access"></a>

## 远程访问

访谈 UI 绑定到 `127.0.0.1`。从远程机器访问的方法如下：

<a id="tailscale-serve"></a>

### Tailscale Serve

```text
tailscale serve --bg --https=443 http://127.0.0.1:<port>
```

<a id="cloudflare-tunnel"></a>

### Cloudflare Tunnel

```text
cloudflared tunnel --url http://127.0.0.1:<port>
```

<a id="ssh-tunnel"></a>

### SSH 隧道

```text
ssh -L <port>:127.0.0.1:<port> your-server
```

<a id="good-use-cases"></a>

## 适用场景

- 功能规划
- 实现前澄清需求
- 将粗略构想转化为智能体可据以开发的规格
- 迭代时在仓库中保留轻量的产品简报

<a id="current-limitations"></a>

## 当前限制

- 仅提供本地主机 UI
- 按会话模式的浏览器更新采用轮询；仪表板页面还会接收 SSE 状态推送，并以轮询回退
- 运行时访谈状态保存在内存中；Markdown 文件是持久化产物
- 流程依赖助手通过 `interview_submit_state` 工具或文本区块回退路径返回有效状态
- 仪表板所属会话在空闲时接收排队操作；其他会话每 10 秒轮询一次仪表板

<a id="related"></a>

## 相关文档

- [README.md](../README.md)
- [tools.md](tools.md)
- [configuration.md](configuration.md)

<a id="opencode-v2"></a>

## OpenCode v2

在 OpenCode v2 上，`/interview` 使用由编排器负责的标记命令和上下文桥接层。
只有末尾的标记消息会被改写，从而保留提供商缓存前缀；流式文本事件在内存中构建访谈记录。
桥接层使用 v2 会话方法处理通知、继续执行和重命名，不扩展全局客户端兼容层。

活跃访谈历史中，先前每次包含完整规格的初始内容都会折叠为占位符
（`Previous spec omitted. The current spec is on disk.`）；文本区块和工具调用部分均适用。
后续状态或补丁轮次会保留。这种改写仅限有活跃访谈的会话，每次访谈会有意造成一次缓存未命中。

选择**完成**会在文档锁内为文档标记 `status: complete`。答案尚待纳入时，会拒绝该操作。
该操作具有幂等性，重复点击不会再次发布完成通知。

在仪表板模式下，会话客户端在 `/api/register` 注册，清理时在 `/api/unregister` 注销。
浏览器提交返回 HTTP `202` 和 `{ "status": "queued" }`；所属会话会在空闲时处理。

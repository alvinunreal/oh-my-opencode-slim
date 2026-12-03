# 终端复用器集成指南

使用 tmux、Zellij、Herdr、Superlogical Rex、cmux-tui、kitty、WezTerm 或 Orca，
通过锚定到父会话所在 TUI 客户端的实时视图（分割窗格，或 cmux-tui 的同级标签页），
观察子智能体的工作过程。

> **执行模型：** 窗格由 **TUI 客户端** 打开，绝不会由
> OpenCode 服务器打开。每个
> 客户端仅管理自己的窗格。请参阅
> [各客户端的视图语义](#per-client-view-semantics)。

> **OpenCode v2 宿主：** 当父会话的 TUI 连接到共享后台服务（默认情况）
> 或显式指定的 `--server` URL 时，支持创建
> 窗格。不支持 `--standalone` 宿主（采取失败关闭策略，每个进程输出一次
> 诊断），并会回退到 v2 的原生子智能体界面。请参阅
> [部署模式](#deployment-modes)和
> [已知限制](#known-limitations)。

## 目录

- [概述](#overview)
- [部署模式](#deployment-modes)
- [快速开始](#quick-start)
  - [Rex 设置与限制](#rex)
- [配置](#configuration)
- [布局](#layouts)
- [各客户端的视图语义](#per-client-view-semantics)
- [诊断与日志](#diagnostics-and-logs)
- [已知限制](#known-limitations)
- [行为变更与移除项](#behavior-changes-and-removals)
- [故障排查](#troubleshooting)

---

<a id="overview"></a>

## 概述

当 OpenCode 启动子智能体会话时，oh-my-opencode-slim 可以自动为这些会话
打开窗格。

- **实时查看**智能体活动
- 在任务运行期间**自动管理窗格**
- 跳转到实时会话，**方便调试**
- 在不同会话或端口上**支持多个项目**

![Tmux 终端复用器视图](../img/tmux.png)

*OpenCode 在 tmux 中运行，并显示子智能体的实时窗格。*

工作原理：

1. **服务器**运行会话并调度子智能体。它绝不会创建、
   关闭或定位窗格，也绝不会读取终端复用器的
   环境变量。
2. 每个显示父会话的 **TUI 客户端**都会订阅
   宿主会话事件，并为每个符合条件的子会话，在
   **自身运行所在的窗格**中创建视图：分割窗格（tmux / Zellij / Herdr / Rex /
   kitty / WezTerm / Orca），或在该窗格中追加同级标签页（cmux-tui）。
3. 窗格运行用于查看现有子会话的命令：

   ```text
   opencode mini --session <childSessionId>
   ```

   窗格不会接收任何提示词或指令；插件的窗格流程
   绝不会创建会话，也绝不会发送提示词。窗格是一个
   已有子会话的视图。
4. 当子会话被删除或进入稳定空闲状态时，客户端会关闭其窗格。
   如果父会话仍在显示，且子会话再次转为忙碌，窗格
   会在当时的显示位置重建（绝不会使用记忆中的位置）。

由于调度仅在服务器上进行，从多个客户端打开窗格
不会成倍增加子智能体调度次数：无论存在多少窗格，调度次数始终等于
父会话启动的任务数。

只有客户端能够确定所有必要信息时，才会打开窗格。任何
不确定情况（准入不匹配、嵌入式宿主没有监听端点、缺少
锚点、就绪超时、适配器失败）都会触发**失败关闭策略**：不创建
窗格，并记录结构化原因。

<a id="deployment-modes"></a>

## 部署模式

各宿主模式的窗格行为固定如下：

| 宿主启动方式 | 进程形态 | 服务器 URL | 窗格行为 |
|---|---|---|---|
| `opencode run` | 无 TUI 宿主 | — | 无窗格（子会话在宿主的原生后台模式中运行） |
| `opencode mini` | TUI 宿主不加载插件 | — | 无窗格 |
| 共享后台服务（默认） | 用户级共享服务的 TUI 客户端 | 通过服务注册信息发现 | 支持：默认查看器运行 `opencode mini --session <id>` 并重新发现同一服务；`viewer: "tui"` 使用 `opencode --session <id> <dir>` |
| `--server <url>` | 显式指定服务器的 TUI 客户端 | `--server` URL | 适配器能够传递所需凭据时支持：默认查看器运行 `opencode mini --server <url> --session <id>`；`viewer: "tui"` 使用 `opencode --server <url> --session <id> <dir>`。`OPENCODE_PASSWORD` 密钥来自父进程环境，在创建窗格时通过终端复用器的进程启动环境机制注入（参阅[密钥处理](#known-limitations)），绝不会通过查看器的命令行传递。Rex 会在分割前拒绝需要密码的查看器 |
| `--standalone` | 私有 stdio 服务器（不注册、使用随机密码、随父进程退出） | 临时回环地址 | **不支持**：采取失败关闭策略，且仅输出一条诊断；使用 `/subagent` 导航到最新的子会话，或使用宿主的原生子智能体选择器 |

如果起初无法解析 v2 共享服务的 URL，启用状态下的窗格初始化会
每五秒重试一次；不受支持的宿主模式仍保持禁用。

在 v2 宿主上，事件源是 TUI 自身的 `data` 事件流
（`session.created` / `session.execution.*` / `session.idle` /
`session.deleted`)。执行事件不携带目录，因此窗格
生命周期会在 `session.created` 时记录每个子会话的目录并复用；
读取操作（会话列表、运行中会话集合）
通过已认证的 TUI 客户端进行，而非直接使用 HTTP。

`opencode run` 和 `opencode mini` 从不初始化窗格事件接入，因此
既不会产生窗格，也不会产生诊断噪声。

<a id="quick-start"></a>

## 快速开始

### 1. 启用终端复用器

编辑 `~/.config/opencode/oh-my-opencode-slim.json`（或 `.jsonc`）：

**自动检测（推荐）：**

```jsonc
{
  "multiplexer": {
    "type": "auto",
    "layout": "main-vertical",
    "main_pane_size": 60
  }
}
```

**指定适配器：**

```jsonc
{
  "multiplexer": {
    "type": "tmux"
  }
}
```

`type` 按**每个客户端**分别解析：客户端检查自身环境，
仅在配置的适配器与检测结果匹配时启用窗格。

### 2. 启动 OpenCode 并连接可访问的服务器

**单机（共享服务）：**

```bash
tmux            # or launch OpenCode inside Zellij / Herdr / Rex / kitty / WezTerm / Orca / cmux-tui
opencode
```

运行多个实例时，不要硬编码固定端口，应选择空闲端口。

**多客户端 / 远程服务器（目标部署方式）：**

```bash
opencode serve --port 4096
```

然后，在每个需要显示该会话的终端复用器窗格内运行：

```bash
opencode --server http://127.0.0.1:4096
```

### 3. 各适配器的设置

**Tmux** — 无需设置。通过 `TMUX_PANE` 检测客户端，并使用
从 `TMUX` 获取的 `-S <socket>` 寻址其所属的 tmux 服务器。
在 Windows 上，psmux 3.4.0 或更新版本可通过 `type: "tmux"` 或
`"auto"` 使用此适配器；目标窗格限定在客户端的 psmux 会话内。查看器
在 PowerShell 中运行，因此请将 psmux 的 `default-shell` 保持为 PowerShell。

**Zellij** — 需要 Zellij **0.44.1 或更新版本**。通过
`ZELLIJ_PANE_ID` 检测；每条命令都使用来自
`ZELLIJ_SESSION_NAME` 的 `--session <name>` 指定目标。子窗格始终在父窗格
所在的标签页中打开，不设专用的智能体标签页，也不会切换标签页。在 **0.45.0 或
更新版本**中，自动创建查看器不会改变焦点。

**Herdr Desktop** — 通过 `HC_TERMINAL_ID` 检测。适配器检查
当前核心终端的 `herdr.space` 和 `herdr.tab` 标签，通过 `hc run --parent`
将每个查看器启动为其子终端，并复制父终端的 Herdr
空间/标签页标签，使应用将窗格放置在该终端旁边。`hc run
--no-notify` 可防止核心通知被当作输入键入父终端。适配器
会等待应用的终端列表报告该窗格后，才返回成功。
在对运行中的子终端执行 `hc kill` 或对已结束的记录执行
`hc rm` 前，会重新检查父终端与归属标签。每个子终端都有唯一的 `omosc.spawn` 标签。如果
`hc run` 返回格式错误的输出，清理过程会按该标签扫描，并验证
父终端、所有者和会话标记后，才关闭候选终端。清扫会列出
当前父终端范围内的终端，并验证各终端的父终端和
`omosc` 标记。Herdr 每 500 ms 检查一次核心事件，因此适配器会按该间隔
最多轮询三次，等待应用将子终端纳入窗格布局。如果当前
终端缺少 Herdr 的空间/标签页标签，则不创建窗格。当
`herdr-app commands` 同时声明支持 `terminal.keep` 和
`pane.size_managed` 时，适配器会启动一个不带标签的子终端，并请求 Herdr
将其放置在父终端或本客户端拥有的智能体窗格旁。
仅当目标标签页中除父终端外的所有终端都归本客户端所有时，才使用此流程。否则，
仍通过标签让应用自动将子终端纳入窗格布局。放置完成后，若启用了
`equalize_panes`，则应用配置的 `main-*` 布局和 `main_pane_size`。
在执行 `terminal.keep` 前，会等待父终端的 `sub_agents` 缓存
列出该子终端。随后等待返回的窗格 ID 和两个位置标签
均匹配后，才报告成功。
此 MVP 不支持 Windows，也不支持远程 v2 查看器凭据，因此
这些模式会采取失败关闭策略。

**旧版 Herdr** — 通过 `HERDR_PANE_ID` 检测。Herdr 自带的 OpenCode 生命周期
集成可以单独安装：

```bash
herdr integration install opencode
```

每次创建窗格或关闭智能体窗格后，插件都会通过 Herdr 的套接字 API
（`layout.export` /
`layout.set_split_ratio`）重新均分智能体窗格，使同级智能体窗格保持相同尺寸（在
`main-vertical` 智能体列中等高，在 `main-horizontal` 智能体行中等宽）。
主窗格边界的分割比例会单独重置为 `main_pane_size`。
只会均分此客户端创建的窗格，因此同一标签页内无关的窗格
会保留自身比例。
手动调整的尺寸会保持到下一次创建或关闭窗格，已缩放的标签页
不会受到影响。尺寸均分会尽力执行；
失败会记录在日志中，绝不会影响窗格的创建或关闭。将
`multiplexer.equalize_panes` 设为 `false` 可跳过此步骤，保留手动设置的窗格
尺寸。

#### Rex

**Superlogical Rex** — 将 `multiplexer.type` 设为 `"rex"` 或 `"auto"`，并
在 Rex 终端中启动 OpenCode，确保客户端的 `PATH` 中可以找到 `rex`。
`REX_SESSION` 和 `REX_BLOCK` 去除首尾空白后均须非空；
适配器绝不会回退到当前获得焦点的区块。检测顺序为 cmux-tui →
tmux → Zellij → Herdr → Rex → kitty → WezTerm → Orca，因此嵌套的 tmux/Zellij
会话优先于 Rex。

每个查看器都从原始父区块分割而来，使用 `--session` 和 `--block`
显式指定目标，并传入 `--focus=false`、`--cwd` 和 `--label`。
共享的查看器辅助函数会根据宿主版本选择完整 TUI 或 mini。
布局设置仅选择方向和新窗格所占百分比；不设
专用的智能体区域，也不进行尺寸均分或布局再平衡。关闭操作以
返回的子区块为目标，并限定在其原始 Rex 会话内。

不支持 Windows。Rex 的 CLI 不支持在进程启动时注入环境变量：
定义了 `viewerPassword` 的 v2 远程查看器，以及
定义了 `OPENCODE_SERVER_PASSWORD` 的 v1 查看器，都会在任何分割操作前采取失败关闭策略，
即使值为空也一样。密码不会写入命令文本、argv 或标签。
共享服务查看器无需这种传递机制。尚未实现崩溃遗留视图
清扫；请手动关闭遗留的 Rex 视图。

发出的分割操作超时或返回不可用响应后，
客户端会禁止为该子会话自动分割，包括由状态归并
和重复忙碌事件触发的分割。预检失败仍可重试。此防护
在客户端生命周期内持续生效，直到会话被权威数据源确认移除；它
不会发现或关闭未知区块，也不会在客户端
重启后保留。由此产生的任何未跟踪区块都需要手动清理。

CLI 参考：[自动化](https://www.superlogical.com/rex/docs/automate/cli.md)
和[命令](https://www.superlogical.com/rex/docs/reference/cli.md)。

**cmux-tui** — 将 `multiplexer.type` 设为 `cmux-tui` 可选择
跨平台 Rust TUI（`cmux.protocol/2`；实际使用所需的最低版本为
`cmux-tui-v0.13.3+`）。通过 `CMUX_TUI_SOCKET`（首选）或旧版
`CMUX_MUX_SOCKET` 检测；锚点由 `CMUX_TUI_TERMINAL_ID` 解析。
可用性通过协议读取自检确定，而非 `--version`，因为该二进制程序
报告的是其 crate 版本（`0.1.0`），与 npm
发行包的版本无关。

> **cmux-tui 并非那个 macOS 应用。** macOS 上的 `cmux` 是**仅名称相同的
> 另一个产品**。它使用 0.64.x 的 surface（终端视图）模型
> （`CMUX_SOCKET_PATH`、`CMUX_SURFACE_ID`、`CMUX_PANEL_ID`、
> `CMUX_REMOTE_TRANSPORT`、`CMUX_BUNDLED_CLI_PATH` 等），此
> 适配器不会读取这些变量；该应用还**自带 CLI**，通常安装在
> `~/.cmux/bin/cmux`，会在 `PATH` 上遮蔽 cmux-tui，且 `cmux ssh`
> 会覆盖此位置（删除原本放在此处的 cmux-tui 二进制程序）。该
> 应用及其自带 CLI 均不受支持。插件在设置了
> `multiplexer.cmux_tui_binary` 时优先使用该路径，然后依次尝试 `which cmux-tui` 和
> `which cmux`（最后这一回退步骤可能选中该应用自带的
> CLI；探测会记录 `[cmux-tui] findBinary: found <path>`）。请设置该配置
> 键，或确保真正的 cmux-tui 在 `PATH` 中排在前面。

子视图是**追加在父窗格内的同级标签页**，创建时
即采用便于阅读的 `parent_name/child_name` 形式命名
（`pane <parent pane> run --on-exit keep --name <parent_name/child_name> --
<attach argv>`）。`parent_name` 是父标签页的 `name`，为空时则使用 `Agent<plugin
pid>`；`child_name` 为 `<subagent_type>:<up to 5 characters of
the child session id>`（类型不可用时使用 `subagent`；例如
`Agent770446/oracle:GdEx6`）。新标签页
追加在末尾（不重新排序），创建后会恢复该窗格先前的活动标签页
（无法确定时回退到
父标签页）。关闭操作使用 `terminal close`，会移除该终端的所有视图
**并结束其进程**；而 `tab close` / `pane close`
会让没有视图的进程继续存活。cmux-tui **不提供布局表达方式**：
`multiplexer.layout` 和 `multiplexer.main_pane_size` 会被忽略（不发出
命令）。

**Kitty** — 需要在 `kitty.conf` 中同时设置 `allow_remote_control`
**和** `listen_on`：

```conf
allow_remote_control yes
listen_on unix:/tmp/kitty-rc-$(USER)
```

`listen_on` 使 kitty 向其子进程（包括 OpenCode）导出
`KITTY_LISTEN_ON`；插件会将其传递给每次 `kitten @`
调用。编辑 `kitty.conf` 后，**重启 kitty** 以创建
套接字，并在普通 shell 中使用 `kitten @ ls` 验证。

**WezTerm** — 无需配置。WezTerm 向每个窗格导出 `WEZTERM_PANE`、
`WEZTERM_UNIX_SOCKET` 和 `WEZTERM_EXECUTABLE`，插件通过
与运行中的 GUI 安装在同一位置的 `wezterm` CLI 控制它
（回退到 `PATH`），始终使用 `--no-auto-start`，使失效的套接字
导致失败，而不是启动后台终端复用服务器。请在普通 shell 中使用
`wezterm cli list` 验证。自动检测在 Rex 和 kitty 之后检查 WezTerm，
因此在 WezTerm 内运行的 tmux 或 Zellij 仍优先。不支持原生 Windows，
也未经测试：没有 `SHELL` 时适配器会报告不可用，
而 MSYS 风格的 `SHELL` 可能无法被原生 `wezterm.exe` 解析。

**Orca** — 无需配置。Orca 导出 `ORCA_TERMINAL_HANDLE`（运行
OpenCode 的窗格句柄）和 `TERM_PROGRAM=Orca`；插件
从 `$ORCA_CLI_BIN_DIR/orca` 解析 CLI，回退到
`PATH` 中的 `orca`，并通过 `orca status --json` 探测可用性。子窗格
从该锚点终端分割而来（`orca terminal split --terminal <handle>
--direction … --command …`），返回的分割句柄就是插件
关闭窗格时使用的窗格 ID（`orca terminal close --terminal <handle>`）。请使用
`orca terminal list --json` 验证。自动检测在 cmux、tmux、
Zellij、Herdr、Rex、kitty 和 WezTerm 之后检查 Orca，因此 Orca 终端内的嵌套会话仍
优先。有两项限制：`terminal split` 没有 `--cwd`，因此窗格在
工作树路径下打开；拒绝 Windows 宿主（参阅
[已知限制](#known-limitations)）。

### 4. 触发委派工作

让 OpenCode 执行会启动子智能体的工作。新窗格会出现在
显示父会话的窗格旁边（对于 cmux-tui，则在该窗格内出现一个
新标签页）。

<a id="configuration"></a>

## 配置

```jsonc
{
  "multiplexer": {
    "type": "auto",
    "layout": "main-vertical",
    "main_pane_size": 60
  }
}
```

使用 `agents` 筛选哪些子智能体获得窗格，其 `"*"` /
`"!name"` 列表语法与智能体的 `skills` 和 `mcps` 相同：

```jsonc
{
  "multiplexer": {
    "type": "tmux",
    "agents": ["*", "!explorer", "!librarian"]
  }
}
```

- `["*"]`（默认）为每个子智能体打开窗格。
- `["*", "!explorer"]` 为除 `explorer` 外的每个子智能体打开窗格。
- `["oracle", "fixer"]` 仅为这两个子智能体打开窗格。

筛选器仅影响窗格：被筛除的子智能体仍作为普通
子会话运行，只是不创建其窗格。更改
`multiplexer.agents` 后，请重启 OpenCode TUI 以加载新的筛选器。

| 设置项 | 类型 | 默认值 | 说明 |
|---------|------|---------|-------------|
| `type` | string | `"none"` | `"auto"`、`"tmux"`、`"zellij"`、`"herdr"`、`"rex"`、`"cmux-tui"`、`"kitty"`、`"wezterm"`、`"orca"` 或 `"none"` |
| `agents` | string[] | `["*"]` | 哪些子智能体获得窗格，使用与智能体 `skills` 和 `mcps` 相同的 `"*"` / `"!name"` 列表语法：`["*"]` 为每个子会话打开窗格，`["*", "!explorer"]` 为除被排除名称外的每个子会话打开窗格，`["oracle", "fixer"]` 仅为所列名称打开窗格。被筛除的子智能体仍正常运行，只是不创建其窗格 |
| `layout` | string | `"main-vertical"` | 布局预设：`main-vertical`、`main-horizontal`、`tiled`、`even-horizontal`、`even-vertical`。每个适配器将其映射为最接近的原生表达方式；cmux-tui 忽略此设置，Orca 仅使用分割方向，Rex 使用分割方向和百分比（参阅[布局](#layouts)）。旧版 Herdr 为两种 `main-*` 布局构建智能体区域，并在每次创建/关闭后仅重新均分其中的智能体窗格；Herdr Desktop 忽略此设置 |
| `main_pane_size` | number | `60` | 主窗格尺寸百分比（`20`–`80`）。适用于 tmux 的 `main-*` 布局，以及 Zellij 0.45.0+（首次 `main-vertical` 分割，近似实现）、旧版 Herdr（首次智能体区域分割；后续智能体窗格会重新均分）、WezTerm（首次智能体窗格分割）和 Rex（每次分割父区块时，使用 `100 - main_pane_size` 作为新窗格所占百分比）；Herdr Desktop、kitty、cmux-tui 和 Orca 忽略此设置 |
| `equalize_panes` | boolean | `true` | 仅适用于 Herdr：每次创建窗格和关闭智能体窗格后，通过 Herdr 的套接字 API 均分 `main-*` 智能体窗格，并将主窗格占比恢复为 `main_pane_size`。设为 `false` 可保留手动设置的窗格尺寸 |
| `cmux_tui_binary` | string | 未设置 | cmux-tui 二进制程序的显式路径。省略时，客户端先在 `PATH` 中查找 `cmux-tui`，再查找 `cmux` |
| `viewer` | string | v1 为 `"tui"`，v2 为 `"mini"` | 子智能体窗格界面：`"tui"`（完整界面）或 `"mini"`（轻量界面）。显式值会覆盖宿主默认值。在 v2 上，mini 查看器运行不带目录位置参数的 `opencode mini`，因此适配器会固定当前工作目录（Herdr/Rex/kitty/WezTerm 原生支持，tmux 使用 `-c`，Zellij 使用 `--cwd`，cmux-tui 和 Orca 在 POSIX shell 和 fish 中使用 `cd`）。更改此值后，下次启动 opencode 时生效 |

所有 `multiplexer.*` 值仅由客户端读取。无效值
会禁用窗格管理（采取失败关闭策略），并在每个进程中输出一次诊断。

<a id="layouts"></a>

## 布局

下表列出了五种标准布局及其在各适配器中的固定映射。如果适配器
没有完全对应的布局，则采用最接近的原生表达方式（标记为
*近似*）；`main_pane_size` 适用于 tmux 的 `main-*` 布局、Rex 的每次
`main-*` 父区块分割、Zellij 0.45.0+ 的首次 `main-vertical` 分割，以及
旧版 Herdr/WezTerm 的首次智能体窗格分割。
随后，旧版 Herdr 会在每次创建/关闭后仅均分其智能体
窗格，保持主窗格占比不变；cmux-tui 则完全忽略这两项
设置（其子视图是父窗格内的标签页，并非布局中的
窗格）；Orca 忽略 `main_pane_size`（它没有布局原语，因此
布局仅在创建时选择分割方向）。

Rex 也通过分别分割父区块来近似实现布局：

| 布局 | Rex 方向 | 新窗格所占百分比（`--ratio`） |
|--------|---------------|--------------------------------|
| `main-vertical` | `right` | `100 - main_pane_size` |
| `main-horizontal` | `below` | `100 - main_pane_size` |
| `even-horizontal` | `right` | `50` |
| `even-vertical` | `below` | `50` |
| `tiled` | `right` | `50` |

每个 Rex 子区块都会再次分割原始父区块。这些百分比适用于
当次分割，而非整个窗口；重复分割可能使父区块缩小。
`even-*` 和 `tiled` 均不保证整体布局均匀或平铺。
`equalize_panes` 对 Rex 无效。

| 布局 | tmux | Zellij | Herdr | kitty | WezTerm | Orca | cmux-tui |
|--------|------|--------|-------|-------|---------|------|------|
| `main-vertical` | 对锚点执行 `-h` 分割，或对下一窗格执行 `-v -b`，随后执行 `select-layout main-vertical`（加上 `main-pane-width`） | 0.45.0+：在父窗格右侧分割并*近似*调整尺寸，随后在智能体列中向下分割；更早版本：`new-pane --direction right` | `pane split --direction right`；*近似*智能体列（向下堆叠） | `tall` 布局 | `split-pane --right --percent <100 - main_pane_size>`；*近似*智能体列（向下堆叠） | 从锚点执行 `terminal split --direction horizontal`；*近似*，不指定尺寸 | 忽略（不提供布局表达方式） |
| `main-horizontal` | 对锚点执行 `-v` 分割，或对下一窗格执行 `-h -b`，随后执行 `select-layout main-horizontal`（加上 `main-pane-height`） | `new-pane --direction down` | `pane split --direction down`；*近似*智能体行（向右堆叠） | `fat` 布局 | `split-pane --bottom --percent <100 - main_pane_size>`；*近似*智能体行 | 从锚点执行 `terminal split --direction vertical`；*近似*，不指定尺寸 | 忽略（不提供布局表达方式） |
| `even-horizontal` | 执行 `-h` 分割，随后执行 `select-layout even-horizontal` | 不指定方向（Zellij 原生放置方式） | `pane split --direction right` | `horizontal` 布局 | 从父窗格执行 `split-pane --right` | 从锚点执行 `terminal split --direction horizontal` | 忽略（不提供布局表达方式） |
| `even-vertical` | 执行 `-v` 分割，随后执行 `select-layout even-vertical` | 不指定方向（原生放置方式） | `pane split --direction down` | `vertical` 布局 | 从父窗格执行 `split-pane --bottom` | 从锚点执行 `terminal split --direction vertical` | 忽略（不提供布局表达方式） |
| `tiled` | 执行 `-h` 分割，随后执行 `select-layout tiled` | 不指定方向（原生放置方式） | `pane split --direction right` | `grid` 布局 | 从父窗格执行 `split-pane --right` | 从锚点执行 `terminal split --direction horizontal` | 忽略（不提供布局表达方式） |

适配器说明：

- **tmux** — `select-layout` 仅应用于本客户端亲自分割过的
  锚点窗格（创建的窗格按锚点分别跟踪）。它与分割或关闭操作在同一次
  调用中执行；若窗格已经
  退出，则单独执行。对于 `main-*`，锚点没有下一窗格时就分割锚点；否则，
  使用 `-b` 分割下一窗格。这些布局还会根据 `main_pane_size` 设置 `main-pane-width` /
  `main-pane-height`。
- **Zellij** — 在 0.45.0+ 上使用 `main-vertical` 时，第一个查看器会在
  父窗格右侧分割，适配器再按 Zellij 的尺寸调整步长，将边界调整到接近
  `main_pane_size` 的比例。后续查看器仅分割本客户端在右侧列中打开且仍存活的
  窗格，不进行回退分割。
  在 0.45.x 上，除非 Zellij
  确认父标签页的浮动层已隐藏，否则会跳过自动创建 `main-vertical` 查看器。这可避免在
  浮动层可见时启动未放置的查看器。
  在旧版本和其他布局中，若 Zellij 报告定向分割失败，
  适配器会使用原生的同标签页放置方式重试一次。
- **Herdr** — `main-*` 布局采用近似实现：第一个子窗格按
  `main_pane_size` 划出智能体区域（`main-vertical` 使用 `right`，
  `main-horizontal` 使用 `down`），后续子窗格在该智能体区域窗格内堆叠
  （`main-vertical` 向下，`main-horizontal` 向右）；如果该窗格
  被关闭，下次创建时会从父窗格重新划出该区域。`even-*` 和 `tiled`
  始终分割父窗格，不指定比例。运行时会检测 Herdr 是否拒绝
  `pane split --ratio` 标志：若拒绝，则不带该标志重试分割一次，
  并在当前进程内持续禁用该能力，使窗格功能继续
  可用（此时主窗格维持 Herdr 的 50/50 比例）。每次成功
  创建窗格或关闭智能体窗格后，都会通过 `layout.export` /
  `layout.set_split_ratio` 修正布局：仅包含智能体的每棵子树都会均匀分割（
  垂直于该方向的分割保留较大一侧的跨度），并将主窗格/智能体区域的
  边界恢复为 `main_pane_size`，这也会修复回退
  分割时无法设置尺寸的情况。手动调整的尺寸会保持到下一次创建
  或关闭窗格；已缩放的标签页会被跳过。将 `multiplexer.equalize_panes` 设为
  `false` 可完全禁用基于套接字的布局修正。
- **kitty** — kitty 不提供按窗口设置布局的 API。映射后的内置布局
  （`tall` / `fat` / `grid` / `horizontal` / `vertical`）会通过 `goto-layout --match=window_id:<id>`
  应用于父窗口所在的标签页，
  新窗口通过 `--next-to=id:<id>` 放置在父窗口旁（`id:`
  是窗口搜索字段；`window_id:` 属于标签页级别，不能用于
  此处）。已应用的布局不会重复应用。
- **WezTerm** — 没有预设布局，因此与 Herdr 一样，通过分割顺序构建
  布局：对于 `main-*`，第一个子窗格按 `100 -
  main_pane_size` 的百分比分割父窗格，后续子窗格在该智能体窗格内堆叠
  （`main-vertical` 向下，`main-horizontal` 向右）；如果该窗格
  被关闭，下次创建时会从父窗格重新创建。`even-*` 和 `tiled`
  始终分割父窗格。不进行再平衡。只有 WezTerm 报告智能体窗格已不存在时（`pane_id N
  invalid`），堆叠才会回退到
  父窗格；其他任何分割失败都会报告为错误，且不再
  进行第二次分割，因为未能报告结果的分割仍可能已经创建了
  窗格。`split-pane` 会将焦点移到新窗格，因此会重新聚焦用户之前选中的
  窗格（通过 `wezterm cli list-clients` 获取）；无法读取时则聚焦
  父窗格。与 Herdr 一样，如果关闭第一个智能体窗格时
  仍有堆叠的同级窗格，下次创建会开始新的一列智能体窗格。
  关闭时先发送 Ctrl+C，再执行 `kill-pane`；操作失败时，只有遇到
  WezTerm 的 `no such pane N` 错误才视为已关闭，因此临时 CLI 错误会使窗格
  继续被跟踪，避免遗忘仍在运行的查看器。
- **Orca** — 没有布局原语：`main_pane_size` 会被忽略。布局
  仅在创建时选择分割
  方向（`main-vertical`、`even-horizontal` 和 `tiled` 使用 `horizontal`；
  `main-horizontal` 和 `even-vertical` 使用 `vertical`），每个子窗格都
  分割锚点终端，不设智能体区域，也不调整尺寸或
  再平衡。这里假定 `horizontal` 表示左右并排。分割操作有
  时间上限（5 s）；超时会记录日志并报告为软失败，因为
  窗格仍可能已经打开。关闭会立即执行（`orca terminal
  close`，不提供 Ctrl+C 宽限期），关闭失败时会继续跟踪窗格。
- **cmux-tui** — 不提供布局表达方式：子视图是父窗格内的标签页，
  因此会忽略 `multiplexer.layout` 和 `multiplexer.main_pane_size`，
  不发出任何布局命令。

<a id="per-client-view-semantics"></a>

## 各客户端的视图语义

窗格是一个**视图**，视图归查看它的客户端所有：

- 每个独立打开且显示父会话的 TUI 客户端都管理**自己的**窗格。
  两个客户端即使显示同一父会话和同一子会话，也各自拥有
  独立窗格，锚定到各自的父窗格（位于其旁边；cmux-tui 则作为
  其内部的标签页）。这是预期行为，并非泄漏：锚点、控制平面
  和视图句柄均为客户端本地对象。
- Slim 启动的完整 TUI 查看器不管理窗格，即使导航到
  父会话也一样；因此它们不会为孙级会话打开窗格。
- 客户端之间**没有跨进程文件，也不进行协调**。
  客户端绝不会将自身位置写入文件，也绝不会操作其他客户端的窗格。
- 单个客户端为**每个子会话最多维护一个窗格**（状态保存在
  进程内）；重复/重放事件和重连补偿无法在同一客户端中创建
  第二个窗格。
- 调度次数与窗格数量无关：同一子会话的多个视图
  不会导致额外的子智能体调度。
- 切换显示的会话不会泄漏窗格：客户端仍会处理已持有子会话的状态/空闲/删除
  事件，因此这些子会话的
  窗格仍按正常规则关闭。状态归并还会检查已持有的
  其他父会话的窗格，补偿丢失的空闲或删除信号。重建时要求
  父会话在当时再次成为显示中的会话。
- 显示的会话或项目发生变化后，会在下一次
  路由轮询时触发状态归并；每 30 秒执行一次的定期检查仍作为回退。

如果不希望某个客户端显示窗格，可在该客户端中禁用该
项目的窗格（`"type": "none"`），或直接关闭窗格；子会话
仍会在服务器上运行。

<a id="diagnostics-and-logs"></a>

## 诊断与日志

客户端会初始化插件日志，并为每次“未创建窗格”的结果记录
结构化、可区分的原因：

| 原因 | 含义 |
|--------|---------|
| `admission-none` | `multiplexer.type` 为 `"none"` |
| `admission-mismatch` | 已显式配置适配器，但客户端运行在另一种终端复用器中 |
| `admission-unavailable` | `auto` 未检测到受支持的终端复用器，或配置无效 |
| `not-our-child` | 子会话的 `parentID` 不是该客户端当前显示的会话 |
| `agent-filtered` | 子会话的子智能体类型被 `multiplexer.agents` 排除；子会话继续运行，只是不创建其窗格 |
| `host-unreachable` | 嵌入式宿主（无监听端点 / 使用哨兵 URL），或服务器探测失败 |
| `readiness-timeout` | 在有限的重试预算内，子会话既未出现在该目录最新的会话列表页中，也未出现在运行中会话集合中 |
| `adapter-unavailable` | 适配器无法在此运行（二进制程序缺失、版本过旧、协议自检失败、无控制平面，或平台/shell 不支持查看器密钥桥接） |
| `adapter-not-found` | 适配器无法解析其锚点目标；**不会发出任何终端复用器命令** |
| `adapter-hard` | 终端复用器命令因其他原因失败 |

每次成功创建都会记录完整标识信息：子会话、父会话、
适配器、视图句柄（cmux-tui 使用终端 ID），以及创建视图时所锚定的
目标。对于准入和宿主诊断，每个原因在每个进程中
最多输出一次。在无法承载窗格的 v2 宿主上
（`--standalone` 或格式错误的启动模式），已配置的 `multiplexer.type`
会使每个进程产生一条 `multiplexer.host-unsupported` 记录；共享服务和
`--server` 宿主绝不会记录此项。

**日志路径：**

- 客户端（TUI）：`$HOME/.local/share/opencode/log/oh-my-opencode-slim.tui-<stamp>.log`
  （遵循 `OPENCODE_LOG_DIR`；不遵循 `XDG_DATA_HOME`）
- 服务器：`$HOME/.local/share/opencode/log/oh-my-opencode-slim.<stamp>.log`

<a id="known-limitations"></a>

## 已知限制

- **崩溃遗留视图的清理只能尽力执行。** Rex 不提供崩溃遗留视图清扫，
  即使其区块带有标签也一样；请手动关闭遗留视图。其他
  视图携带适配器专用的元数据，编码了所有者 PID 和子会话 ID（WezTerm 除外，其
  CLI 无法设置窗格标题；Orca 也不设置标题，因为窗格的
  shell 会自动覆盖标题；这两种适配器的遗留视图从不清扫）。tmux /
  Zellij / Herdr / kitty 将其写入窗格标题（`omosc:<owner pid>:<child session id>`）；
  cmux-tui 则在启动进程的 argv 中嵌入 `# omosc:<owner pid>:<child session id>`
  数据标记（其标签页名称采用便于阅读的
  `parent_name/child_name` 形式）。启动/重连时，客户端会扫描自身的
  终端复用器，关闭所有者进程已终止**且**子会话
  已不存在的视图。tmux 3.0a 及更新版本还会将该标记存入窗格
  选项，因此宿主修改标题不会将其抹去。不强制要求最低 tmux
  版本；旧版本回退到窗格标题。对于仅使用标题的适配器，
  宿主可能覆盖该标题，导致窗格需要手动关闭。对于 cmux-tui，
  清扫通过 `terminal list` 发现候选终端，再使用 `terminal <sel> process show` 读取每个终端的
  argv，因此绝不会操作用户终端。
  已退出的终端仍出现在 `terminal list` 中，且仍会返回其
  argv，因此进程已退出的遗留标签页也会被清理。
  仍有两类视图需要手动关闭：在
  `cmd.exe` shell 下启动的视图（数据标记无法写成注释，因而
  被省略，清扫无法识别），以及由先前实现产生的旧版 cmux-tui
  遗留视图。跨终端复用器的遗留视图始终需要
   手动清理。
- **Herdr 恢复范围仅限当前父终端。** 桌面端清扫仅列出
  当前 `HC_TERMINAL_ID` 拥有的终端；无法恢复
  属于其他父终端或不可用父终端的遗留视图。如果窗格的子会话
  看起来仍处于活动状态，清扫会跳过该窗格。探测错误和所有者 PID 仍存活均会导致
  跳过。因此，PID 复用可能留下孤立窗格。只有当
  所有者 PID 看起来已终止且子会话已不存在时，才会关闭窗格。清扫
  会尽力执行。
  并发的插件进程不共享去重注册表，因此它们
  可能检查同一批遗留视图。
- **cmux-tui 子视图占用父窗格的标签栏。** 每个子智能体都会在
  父窗格中获得一个标签页，追加在末尾且从不重新排序；当子会话被删除，或因稳定空闲而关闭窗格时，
  标签页会被回收。这样放置能清楚表达子会话与父会话的关系，避免把同级标签页
  误认为其他标签页的子视图；代价是每个子智能体的视图都会占用
  父窗格标签栏中的一个位置。
- **关闭 cmux-tui 子标签页可能使窗格一并消失。** 如果父标签页
  已关闭，而子标签页是该窗格的最后一个标签页，那么关闭
  子标签页也会移除窗格本身（cmux-tui 自身的生命周期规则）。这种情况
  只会在你移除父视图后发生。
- **关闭当前活动视图会改变活动视图。** 关闭流程
  绝不会操作用户焦点，但有一个无法避免的例外：当被关闭的视图
  本身就是活动视图时，活动视图必然改变
  （不存在能够移除视图而不产生此副作用的关闭原语）。
  在 cmux-tui 中，只要子标签页是父窗格的活动标签页，就会出现这种情况；这是
  可接受的行为，并非缺陷。
- **旧版 cmux-tui 遗留视图需要手动清理。** 先前的 cmux-tui
  实现将 `omosc:<pid>:<session>` 写入窗格名称；新的
  清扫仅通过 argv 数据标记识别 cmux-tui 视图，因此无法识别这些旧版
  窗格，必须手动关闭。
- **Orca 窗格在工作树路径下打开。** `orca terminal split` 没有
  `--cwd`，因此查看器会在 Orca 为分割打开的目录
  （工作树路径）中启动，而非项目目录；继承
  工作树目录的子会话不受影响。v2 的 `mini` 查看器
  不接收目录参数，因此会先运行 `cd <dir> && …`（POSIX shell 和
  fish）。
- **Orca 没有布局原语。** `main_pane_size` 会被忽略：布局
  仅在创建时选择分割
  方向，每个子窗格都分割锚点终端，绝不会
  调整尺寸或再平衡。
- **Orca 分割超时属于软失败。** 分割命令有时间上限
  （5 s）；超时会记录日志并报告为 `adapter-unavailable`，绝不会视为
  窗格丢失，因为分割仍可能已经打开窗格。由于 Orca
  标题无法携带清扫标记，此类窗格绝不会被清扫；如果出现，请
  手动关闭。
- **Orca 窗格标题无法保证保留，插件也不使用它。** `orca terminal
  set-pane-title` 可以生效，但窗格的 shell 会自动覆盖标题，因此
  插件不设置标题，也绝不回读；崩溃遗留的 Orca 视图
  需要手动关闭（与 WezTerm 的处理方式相同）。
- **拒绝 Windows 上的 Orca 宿主。** `spawnPane` 在
  win32 上报告不可用，不会将使用 POSIX 引号规则的查看器命令键入 cmd/PowerShell
  窗格（#1620 一类的缺陷）。不会创建窗格。
- **稳定空闲采用防抖机制，不代表任务级完成。** 当
  子会话持续空闲超过防抖窗口（默认 5 s），且最后一次
  复查确认其并不忙碌时，窗格才会关闭：缺少 `/session/status` 条目视为
  静默状态（opencode 会在轮次结束时移除该条目）；`busy`/`retry`
  或无法读取状态则会保留窗格。因此，子会话在模型轮次之间短暂空闲时，
  窗格可能关闭，并在子会话再次忙碌时重建
  （表现为窗格明显地关闭又重开）。会话删除始终会立即关闭窗格。
- **同一窗口内的布局更新交错仅影响外观。** tmux `select-layout`
  会重新平衡整个窗口；共享同一 tmux 窗口的两个客户端可能
  交错更新布局。操作范围仅限本客户端创建的锚点，
  但仍可能出现无害的视觉交错。
- **就绪检查包含空闲会话。** 已经创建但
  从未运行的子会话，如果位于该目录最新的 200 个
  会话中，仍可获得窗格。
- **`--standalone` 宿主没有窗格功能**（参阅
  [部署模式](#deployment-modes)）。在 v2 `--standalone` 中，配置的
  `multiplexer.type` 会被忽略，每个进程记录一次诊断；请使用
  `/subagent` 导航到最新的子会话，或使用宿主的子智能体选择器。
- **v2 查看器是客户端，并非只读视图。** 窗格默认打开 `mini`，
  也可通过 `viewer: "tui"` 打开完整 TUI。打开会话会替换
  其 shell 命令使用的进程环境（以最后打开该会话的客户端
  为准），未读/需关注状态则由服务器在各客户端之间共享。
- **密钥处理（v2 `--server` 宿主）。** 查看器使用
  `OPENCODE_PASSWORD` 认证。[Rex](#rex) 没有受支持的凭据传递机制，
  因此会在任何修改操作前拒绝需要密码的查看器。对于其他适配器，
  如果终端复用器 CLI 提供进程启动时的环境变量标志，
  则通过该标志注入密钥，密钥仅存在于新窗格的环境中：
  tmux `split-window -e OPENCODE_PASSWORD=…`、herdr `pane split --env …`、
  kitty `kitten @ launch --env …`。Zellij、WezTerm、cmux-tui 和 Orca 没有
  此类标志，因此窗格启动脚本会从插件进程自身的
  `/proc/<pid>/environ`（仅所属用户可读）读取该值，并在
  查看器启动前将其导出；密钥绝不会进入命令文本或 argv。
  这与 v2 客户端自身连接时查找 `OPENCODE_PASSWORD`（回退到
  `OPENCODE_SERVER_PASSWORD`）的方式
  相同，因此受密码保护的显式服务器本就要求 TUI 环境中
  存在该值；原生标志读取同一个值，`/proc`
  桥接读取启动时的快照，窗格无需额外设置。
  仅在 TUI 启动后才出现的值（例如后来导出到
  shell 中）不会被读取；如果服务器要求密码，且
  没有可用密码，查看器会报告密码缺失。
  残余暴露：在创建调用期间（毫秒级），该值在终端复用器客户端的 argv
  中可见；与任何环境变量
  一样，同一用户的进程可通过检查查看器环境
  读取它；它绝不会出现在查看器命令行、shell
  历史记录或窗格回滚缓冲区中。限制：`/proc` 桥接逐行读取
  该值，因此包含换行的密码只能恢复
  第一行；请使用单行密码。该桥接设有门禁，不满足平台或 shell 条件时不启用，
  也不创建窗格；适配器在每个进程中输出一次带有以下原因代码的结构化诊断，
  生命周期流程还会额外记录
  每次尝试的 `adapter-unavailable` 结果。Zellij 要求 Linux
  （`password-bridge-requires-linux`）；cmux-tui 要求 Linux **以及**
  POSIX shell，即 sh/bash/zsh/dash/ksh
  （`password-bridge-requires-linux` / `password-bridge-requires-posix-shell`）。
  WezTerm 要求 Linux 和 POSIX shell，使用相同的原因代码。
- **嵌套终端复用器的检测优先级保持不变**（例如 herdr
  内的 kitty），且客户端仅为其
  当前显示会话的子会话打开窗格。
- **窗格范围是 TUI 加载时的项目目录。** 窗格
  生命周期限定在 TUI 插件启动时的目录内
  （加载时的 `api.state.path.directory`）。默认安装下，该目录绝不会
  改变（`/sessions` 限定于当前目录，`/move` 移动的是
  会话，而非 TUI）。启用实验性工作区功能
  （`OPENCODE_EXPERIMENTAL_WORKSPACES`）后，目录可在运行时改变
  （通过 `/warp`、通过 `/workspaces` 删除当前工作区，或打开
  属于其他工作区的会话），但窗格管理只有在
  重启 TUI 后才会更新范围。（后续工作：当路由目录改变时，重新设定接入范围并
  重新执行准入检查。）

<a id="behavior-changes-and-removals"></a>

## 行为变更与移除项

此版本将窗格操作从服务器移至 TUI 客户端。以下列出
所有被移除或更改的行为，以及迁移指引：

| # | 项目 | 旧行为 | 新行为 | 迁移方式 |
|---|------|--------------|--------------|-----------|
| 1 | `multiplexer.zellij_pane_mode` + 智能体标签页 | 使用专用的 `opencode-agents` 标签页；可通过 `current-tab` 选择在父标签页中打开 | 已移除：忽略并发出警告。Zellij 窗格始终在父窗格所在的标签页中打开 | 从配置中删除 `zellij_pane_mode` |
| 2 | tmux 窗格位置注册表 | TUI 写入 `…/opencode/storage/oh-my-opencode-slim/tmux-panes/<hash>.json`（会话 → `TMUX_PANE`、所有者 PID、30 s TTL）；服务器读取该文件，否则回退到**服务器自身的** `TMUX_PANE` | 运行时不使用跨进程文件。每个客户端锚定自身的 `TMUX_PANE`，在创建时重新解析，并通过来自 `TMUX` 的 `-S <socket>` 寻址自身的 tmux 服务器 | 无需迁移。可删除过期的 `tmux-panes/*.json` 文件；已无任何组件读取它们 |
| 4 | cmux-tui 适配器 | 使用那个仅名称相同的另一款 macOS 应用（0.64.x，surface（终端视图）模型）：`CMUX_SOCKET_PATH` / 工作区 / surface ID、就绪轮询、延迟创建重试、孤立视图冷却期、有限的关闭预算、热重载接管，以及纵向 `equalize` 再平衡 | 为 **cmux-tui**（`cmux.protocol/2`）重写：使用 `CMUX_TUI_SOCKET`（或旧版 `CMUX_MUX_SOCKET`）、两跳锚点（`CMUX_TUI_TERMINAL_ID` → 终端 → 标签页 → 窗格）、追加在父窗格内的同级标签页（`pane run --on-exit keep --name <parent/child> -- <argv>`）以及 `terminal close`；通过协议读取自检判断可用性，绝不使用 `--version`；不设冷却期、预算、延迟创建、注册表、`equalize` 或屏幕级分割 | 安装 **cmux-tui**（`cmux-tui-v0.13.3+`）。该 macOS 应用及其自带 CLI 不在支持范围内；macOS 和 Linux 使用相同的 cmux-tui 二进制程序和接口 |
| 9 | 服务器端窗格操作 | `src/index.ts` 构建终端复用器会话管理器，并在服务器上路由 `session.created/status/idle/deleted`；窗格代码从服务器进程读取终端复用器环境变量 | 窗格代码仅存在于 TUI 入口的依赖图中。服务器绝不会创建、关闭或定位窗格，也绝不会读取终端复用器环境变量（不变量 I1） | 无需迁移。无界面宿主不受影响；v2 TUI 宿主通过 v2 宿主适配器接入生命周期（支持共享服务/`--server`，`--standalone` 采取失败关闭策略） |
| 11 | `multiplexer.type: "cmux"` 值 | 类型值 `"cmux"` 选择 cmux-tui 适配器 | 该值重命名为 `"cmux-tui"`；`"cmux"` 不再是有效类型，因此该键会被丢弃，类型回退到 `"none"`（禁用窗格管理），并在每个进程中输出一次诊断，提示重命名 | 将该值改为 `"cmux-tui"` |

<a id="troubleshooting"></a>

## 故障排查

**完全没有窗格**

1. 检查客户端日志
   （`$HOME/.local/share/opencode/log/oh-my-opencode-slim.tui-*.log`）中的
   `no pane` 原因。
2. `admission-none` → 将 `multiplexer.type` 设为 `auto` 或正确的适配器。
3. `admission-mismatch` → 配置的适配器与客户端
   所处的终端复用器不一致（例如在 tmux 中运行，却设置了 `type: "zellij"`）。
4. `host-unreachable` → 已认证的 `server.info()` 探测失败；
   请检查共享服务或
   `--server` URL。
5. `readiness-timeout` → 子会话既未出现在该目录最新的
   会话列表页中，也未出现在运行中会话集合中（参阅
   [已知限制](#known-limitations)）。

**窗格打开位置不正确**

- 视图始终在创建时显示父会话的窗格中生成：
  tmux / Zellij / Herdr / Rex / kitty / WezTerm / Orca 使用分割窗格，
  cmux-tui 则在该
  窗格内创建标签页。请先将父会话移到其他窗格/终端复用器；
  子会话转为忙碌后重建的窗格会跟随新位置。
- 缺少锚点（`adapter-not-found`）表示根本没有发出任何终端复用器命令，
  因为客户端无法从环境中解析自身的锚点。

**Zellij**

- 低于 0.44.1 → 适配器报告不可用并被跳过。
- 在 0.45.0+ 上使用 `main-vertical` 时，如果右侧列
  容不下分割，则不会回退。对于其他放置方式，如果 Zellij 报告定向分割失败，
  则在同一标签页中不指定方向重试。

**Rex**

- `REX_SESSION` 和 `REX_BLOCK` 均须非空，且 `rex` 必须位于
  TUI 客户端的 `PATH` 中。即使显式设为 `"rex"`，仍要求准入匹配；
  嵌套的 tmux 或 Zellij 会话会在检测中优先胜出。
- 需要密码的查看器或 Windows 上不创建窗格是预期行为；请参阅
  [Rex](#rex)。子会话仍在服务器上运行。
- 重复分割导致父区块缩小是预期行为；Rex 不会构建
  Herdr 式的智能体区域，也不会重新平衡布局。

**Kitty**

- 缺少 `KITTY_LISTEN_ON` → 在 `kitty.conf` 中添加 `listen_on` 并重启
  kitty；使用 `kitten @ ls` 验证。

**WezTerm**

- 设置服务器密码时出现 `adapter-unavailable` → `/proc` 密码桥接
  需要 Linux 和 POSIX shell（sh/bash/zsh/dash/ksh）；客户端日志会显示
  `password-bridge-requires-linux` 或 `password-bridge-requires-posix-shell`。
- 创建窗格后焦点移到父窗格 → 无法读取 `wezterm cli list-clients`，
  因此焦点回退到父窗格。
- `Error while decoding response pdu` 等错误表示 `wezterm` CLI
  与正在运行的 WezTerm GUI 版本不同（通常出现在
  升级后未重启 WezTerm 的情况）。此时命令可能已经执行，却报告
  失败：适配器会报告错误，而不会再次分割，但
  WezTerm 实际创建的窗格未被跟踪，必须手动关闭。
  空闲查看器窗格也可能保持打开，因为 `kill-pane` 失败时会继续
  跟踪它们，不会猜测其状态。请重启 WezTerm。

**cmux-tui**

- `adapter-unavailable` → 解析出的二进制程序并非 cmux-tui。常见原因
  是 macOS 应用自带的 CLI 在 `PATH` 中遮蔽了它（该应用将
  自身安装为 `~/.cmux/bin/cmux`，且 `cmux ssh` 会重写该路径）。检查
  客户端日志中 `findBinary: found` 行报告的路径，以确定选择了哪个
  二进制程序；日志脱敏器会遮蔽连续 33 个及以上的不透明字符
  （保留开头 4 个和结尾 2 个），因此嵌套很深的路径会显示为
  `/tmp/…ux`，而常见安装路径会完整显示。然后将
  `multiplexer.cmux_tui_binary` 设为真正的 cmux-tui 二进制程序，或使其在
  `PATH` 中排在最前；显式配置键会在任何 `PATH` 探测之前尝试。

**窗格关闭后又重新打开**

- 子会话空闲超过防抖窗口后，又再次转为忙碌。这符合
  既定的稳定空闲语义；请参阅
  [已知限制](#known-limitations)。

**客户端崩溃后的遗留视图**

- 清扫只能尽力执行，且 Rex、WezTerm 和 Orca 窗格从不清扫（请
  手动关闭）。对于旧版 tmux / Zellij / Herdr / kitty，如果窗格标题
  被 `opencode attach` 改写，往往无法匹配。对于 cmux-tui，
  清扫通过 argv 中的 `# omosc:...` 标记识别视图；已退出的终端保留该
  argv，且 `terminal close` 仍可用于它们，因此无论进程是否仍在运行，都能识别崩溃客户端遗留的
  标签页。只有
  先前实现创建的旧版 cmux-tui 遗留视图（将
  `omosc:` 写入窗格名称）无法识别。请手动关闭这些视图。

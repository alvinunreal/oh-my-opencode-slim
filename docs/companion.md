<a id="desktop-companion-app"></a>

# 桌面伴侣应用

桌面伴侣应用提供悬浮状态层，显示运行中和活跃的智能体。

原生源码、媒体、构建和发布位于公开的
[oh-my-opencode-companion 仓库](https://github.com/alvinunreal/oh-my-opencode-companion)，
Rust crate 位于该仓库根目录。本插件保留 TypeScript 状态管理器、安装器与更新器、CLI，
以及固定版本的发布清单。二进制文件与归档名称、`companion-vX.Y.Z` 标签、配置和安装路径
均保持不变。

将鼠标悬停在活跃智能体卡片上，可查看该会话记录的实时提供商与模型。
只有在实时 `chat.message` 选择中观测到模型变体时，才会显示它；仅含模型的遥测绝不会
根据智能体配置猜测模型变体。因此，伴侣不会将配置中的默认值显示成用户当前的运行时选择。

本 PR 有意将提醒范围限定为等待输入。待处理的问题或权限请求会显示轮廓线，直到显式的
回复或拒绝流程将其解决。错误提醒有意推迟：原始 `session.error` 不是可靠的终态证据，
因为前台或模型回退仍可能恢复该轮次，而伴侣不应重复实现回退子系统的终态判定状态机。

所选会话收到新的 `waiting-input` 请求时，插件会递增单调计数器 `attention_seq`。
原生伴侣针对每个 `(session_id, attention_seq)` 组合只请求一次信息性用户提醒。
即使文件监视器将快速的 `resolved → waiting-input` 转换合并，重复的问题仍能彼此区分。
插件为同一会话替换管理器时，会从共享状态恢复代次和上一次请求的身份，因此重新初始化
不会复用原生提醒键。恢复普通状态后，会重置原生提醒请求。
具体效果由平台或窗口管理器决定（例如任务栏闪烁或 Dock 提醒）；不支持的环境可以安全忽略。
这里有意不发送错误或失败通知，因为作为基础的状态 PR 并未声称能提供权威的已确定终态证据。

右键点击伴侣，会在动画窗口之外打开一个**独立的原生控制弹窗**。
弹窗采用紧凑、可滚动的布局，具有**横贯顶部的拖动手柄**（按住鼠标左键拖动时仅移动弹窗），
以及**右上角的 × 关闭按钮**。主动画窗口保持原位。
弹窗在 UI 准备期间保持隐藏。在 Windows 上，它还会等待原生窗口和绘图区达到预定的位置
和大小后再显示。打开时使用点击处的桌面物理坐标和弹窗自身的 DPI 比例（包括 UI 缩放），
因此主显示器采用不同缩放比例也不会使菜单出现在错误的显示器上。
菜单限制在所选显示器的可用区域内，不包含任务栏。显示后可独立拖动，不会跳回打开时的位置。
其中展示完整项目名称与路径、搜索框，以及适应可用宽度的预设选择器。
过长的已选名称会在视觉上缩短；悬停可查看全名。

弹窗提供三种项目视图：

- **活动：** 正在工作或等待输入的在线 OpenCode 项目实例。
- **全部打开：** 在线 OpenCode 插件实例当前发布的所有项目，包括空闲项目。
- **已知：** 最多 64 个曾出现过的项目目录，仅在真实 OpenCode 插件实例在该目录运行时记录。
  已知视图**不会**扫描文件系统，也不会推断通用项目根目录。
  条目可能指向 OpenCode 实例已停止运行的项目。

打开弹窗会固定当前动画所对应的会话。选择项目以编辑预设时，**不会改变动画的会话或窗口位置**。
点击列表中的项目只会改变编辑器目标；菜单关闭前，后台活动无法抢占该目标。
如果所选在线项目在菜单打开期间退出（或已记住的条目被淘汰），其身份会保留，
但预设编辑会被禁用，并显示明确警告。任何请求都不会悄悄回退到当前显示的项目。
一个项目有多个 OpenCode 实例时，只要任一实例正在工作或等待输入，它就会保留在活动视图中。
按 Escape、点击关闭，或将焦点移到弹窗外部，即可关闭弹窗。

明确选择**项目 / 全局**范围，再从下拉菜单按名称选择预设。项目范围提供**继承**选项。
已记住的项目没有活跃 OpenCode 实例时，在线的 TypeScript CompanionManager 会将其请求
转发到已注册目录；Rust 绝不写入 OMO 配置或 JSONC。最后观测到的预设列表可能过时，
界面会对此作出提示。不存在或未注册的文件夹，以及无效配置，都会拒绝写入并返回反馈。
只有至少一个 OpenCode 实例可用于转发请求时，才可以编辑已记住的项目。

桌面上同时打开多个项目时，项目范围是安全的默认选择。它始终写入当前项目的 `.opencode` 层，
必要时创建规范的 `oh-my-opencode-slim.jsonc` 文件。项目导航也包含**继承**选项，
它仅移除本地 `preset` 键，让项目采用继承链中的下一个选择：符合条件的祖先目录固定值；
如果没有祖先目录固定预设，则使用全局选择。环境变量中的预设覆盖仍然优先。
结果消息会指出实际继承的选择，共享的祖先目录文件绝不会被修改。

启用 `OPENCODE_DISABLE_PROJECT_CONFIG` 时，项目预设写入和继承操作会被拒绝，
避免报告重载后会被忽略的更改。全局范围仍然可用。

全局范围只写入用户或全局配置，且仅提供该全局层中定义的预设。
有本地覆盖的项目保持不变，其他已打开项目则通过现有伴侣刷新路径获取新的全局选择。

预设更改通过伴侣状态通道回传给插件；原生二进制文件绝不直接解析或编辑 OMO 配置文件。
请求待处理时，预设控件保持禁用，直到任一在线会话中出现匹配的完成结果，或请求的目标会话消失。
因此，目标丢失后无需重启伴侣即可恢复，也不会误报成功。
请求执行通过请求 ID 保证隔离：请求一旦应用，因确认写入失败而遗留的陈旧队列条目只会被
再次确认，绝不会重复应用。持久化成功时，插件重启后也会从共享状态恢复完成 ID。

同一紧凑菜单还提供不依赖 OpenCode 宿主的项目文件夹操作：**打开**会在平台文件管理器中
打开会话的精确 `cwd`，**复制**则将同一路径放入系统剪贴板。
后台工作线程会等待文件管理器启动进程结束，因此不会留下僵尸子进程，也不会阻塞伴侣 UI。
打开状态仅属于所选会话；完成时绝不会关闭随后打开的菜单。
启动失败或非零退出状态会在现有紧凑行内显示为红色 **!打开** 按钮，悬停可查看详细错误，
即使在伴侣的最小尺寸下也是如此。这些操作只使用会话状态已经发布的目录，
不会猜测仓库根目录或扫描文件系统。

<a id="how-to-enable-in-configuration"></a>

## 如何在配置中启用

添加 `companion` 部分到设置配置文件（`~/.config/opencode/oh-my-opencode-slim.json` 或 `.opencode/oh-my-opencode-slim.json`），即可启用伴侣：

```jsonc
{
  "companion": {
    "enabled": true,
    "binaryPath": "/path/to/oh-my-opencode-slim-companion",
    "position": "bottom-right",
    "size": "medium",
    "gifPack": "default",
    "loopStyle": "classic",
    "speed": 1,
    "debug": false
  }
}
```

`companion.enabled` 也是冷启动门禁开关：当它为 `false`（默认值）时，插件不会构造
伴侣管理器、启动其轮询器或写入伴侣状态。设置为 `true` 会启用全部功能；代码没有被移除。

<a id="supported-values"></a>

### 支持的值

- **`companion.position`**:
  - `bottom-right`（默认）
  - `bottom-left`
  - `top-right`
  - `top-left`

- **`companion.size`**:
  - `small` (80px)
  - `medium` (120px)（默认）
  - `large` (160px)

- **`companion.gifPack`**:
  - `default`（默认）- 随包提供的伴侣动画集，由原生仓库 `VIDEOS/` 中纳入版本控制的
    MP4 源文件生成。映射关系和重新生成说明见
    [源视频 README](https://github.com/alvinunreal/oh-my-opencode-companion/blob/HEAD/VIDEOS/README.md)。

- **`companion.loopStyle`**:
  - `classic`（默认）- 正向播放，结束后循环回到第一帧。
  - `smooth` - 往返播放，到末尾时反向播放，使过渡更平滑。

- **`companion.speed`**：可选的动画播放速度倍数，范围为 `0.25` 到 `4`，默认值为 `1`。
  大于 `1` 时加快播放，小于 `1` 时减慢播放。

- **`companion.debug`**：排查窗口或会话行为时，设置为 `true` 可启用详细的原生伴侣
  调试日志。日志写入 `$XDG_DATA_HOME/opencode/log/` 或 `~/.local/share/opencode/log/`。

- **`companion.binaryPath`**：可选的自定义伴侣二进制文件路径。设置后，运行时会启动该文件，
  而非默认安装路径中的文件。自定义二进制文件由用户管理，不会被伴侣自动更新替换。

<a id="remembered-window-position"></a>

### 记住窗口位置

你可以将伴侣窗口拖到自定义位置。伴侣按项目记住上次拖动后的位置，并在下次打开该项目时恢复。
如果项目尚未保存自定义位置，就使用 `companion.position` 配置的角落。

在 Windows 上，原生拖动会为主显示器左侧或上方的显示器保留带符号的桌面坐标。
恢复原生窗口前，会结合当前 DPI 比例和 UI 缩放，将保存的位置与实际连接的显示器矩形区域
核对，包括负值的虚拟桌面原点。对于已断开显示器或屏幕外的坐标，会回退到可见的锚定位置，
且不覆盖已存储的偏好。其他平台保留现有的位置恢复行为。
位置持久化在原生 UI 线程之外执行，因此共享状态锁繁忙也不会冻结动画或拖动。
重试延迟写入期间，以内存中的位置为准。

---

<a id="installing"></a>

## 安装

伴侣与插件分开安装。先运行常规安装器，再运行：

```bash
bunx oh-my-opencode-slim companion install
```

该命令下载适用于当前操作系统与架构的原生二进制文件，并将
`"companion": { "enabled": true }` 写入现有 `oh-my-opencode-slim.json(c)`，
保留其他伴侣设置和注释。如果插件配置尚不存在，命令会报错退出。
传入 `--dry-run` 可打印目标、归档 URL 和路径，而不写入任何内容。
重启 OpenCode 即可启动伴侣。

原生二进制文件现已修复，伴侣可以在 niri 上正常安装。

<a id="niri-support-status"></a>

## niri 支持状态

原生 `companion-v0.1.3` 二进制文件可在 niri 上运行，并公开稳定的 Wayland app-id 和标题：
`oh-my-opencode-slim-companion`。

希望伴侣以悬浮层形式运行的 niri 用户，应在 niri 配置中添加窗口规则，例如：

```kdl
window-rule {
    match app-id=r"^oh-my-opencode-slim-companion$"
    match title=r"^oh-my-opencode-slim-companion$"
    open-floating true
    open-focused false
    default-floating-position x=16 y=16 relative-to="bottom-right"
}
```

该规则是可选的，但如果没有 `open-floating true`，niri 可能像处理其他普通 xdg-toplevel
窗口一样平铺伴侣。若偏好其他位置，可调整 `x`/`y` 间距或 `relative-to` 角落。

运行诊断：

```bash
oh-my-opencode-slim doctor
```

---

<a id="expected-binary-install-path"></a>

## 预期的二进制文件安装路径

运行时在以下位置查找伴侣二进制文件：

```text
$XDG_DATA_HOME/opencode/storage/oh-my-opencode-slim/bin/oh-my-opencode-slim-companion
```

未设置 `XDG_DATA_HOME` 时，该路径解析为：

```text
~/.local/share/opencode/storage/oh-my-opencode-slim/bin/oh-my-opencode-slim-companion
```

如果二进制文件不在此目录中，请将 `companion.binaryPath` 设为希望插件运行时启动的二进制文件。

伴侣启用并使用默认安装路径时，插件会让原生二进制文件与已安装插件包所附的伴侣版本保持一致。
更新器在二进制文件旁写入安装元数据，让后续启动可以跳过不必要的下载。
早于元数据机制的现有 `companion-v0.1.2` 安装会就地迁移，无需重新下载。

启动检查在伴侣进程创建前于后台运行，因此下载绝不会阻塞 OpenCode 启动；
安装结束（或失败）后，伴侣才会启动。插件自动更新也会在新包安装后尝试更新伴侣二进制文件。
下载失败时，插件更新仍会成功，并在下次重启 OpenCode 时重试伴侣更新。
更新器使用锁，防止多个并行 OpenCode 进程替换同一二进制文件，
因更新崩溃而遗留的陈旧锁会自动清理。

伴侣要求加载 OMOS TUI 插件，并启用其 `tui` 门禁。
无界面的 `opencode serve`、`opencode run`、ACP 或编辑器客户端，以及 `tui: false`
都不会创建 TUI 附着记录，因此不会打开伴侣。每个启用伴侣的 TUI 都会在其存储目录下记录
进程附着关系。TUI 与 OpenCode 服务器必须使用同一个 `XDG_DATA_HOME`，
才能读取相同的附着文件。第一个有效附着记录出现时会启动单例原生窗口；
只要仍有已附着 TUI 存活，窗口就保持打开，包括其他项目目录中的 TUI。
会话行仍限定在项目范围内，目录没有有效附着记录时会被移除；最后一行消失后，原生伴侣会自行关闭。
Linux 上通过 PID 加进程启动时间识别陈旧附着记录；其他平台仅通过 PID 判断存活状态，
因此 PID 复用可能让陈旧附着记录及窗口继续存活。

原生自动更新仅使用打包的伴侣清单中列出的发布归档，每个归档都必须有匹配的 SHA256 校验和。
通过 `companion.binaryPath` 配置的自定义二进制文件绝不会被覆盖。

独立仓库中的原生发布自动化独立于插件发布，构建全部五个平台的归档。
本插件的定时或手动清单同步工作流读取这些公开发布，对所有下载归档计算哈希，
并提出仅修改插件清单的 PR。`npm version` 和 `npm publish` 会验证固定的远程发布身份
及归档校验和，独立于离线清单一致性检查。清单 PR 合并并发布新的 npm 插件版本后，
托管安装会自动更新，无需手动操作 `.exe` 或 `.exe.json`。
参阅[发布流程](release.md)。

---

<a id="release-strategy"></a>

## 发布策略

伴侣二进制文件与插件分开发布，作为原生仓库中的 GitHub Release 资产。
资产名称、支持的目标平台和清单同步工作流见
[发布](release.md#companion-release-strategy)。

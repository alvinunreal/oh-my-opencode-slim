# 配置参考

本文介绍当前 OpenCode 2.3+ 插件的核心设置、功能开关和配置优先级。
生成的
[`oh-my-opencode-slim.schema.json`](../oh-my-opencode-slim.schema.json) 列出了
可用字段及其类型。各项功能的专用设置见下方链接的指南；
它们都属于同一套配置系统。

<a id="config-files"></a>

## 配置文件

| 位置 | 用途 |
|---|---|
| `<user-config>/opencode.json[c]` | 原生 OpenCode 的提供商、权限和 `plugins` 注册 |
| `<user-config>/oh-my-opencode-slim.json[c]` | 用户级 Slim 智能体、预设和可选功能 |
| `<directory>/.opencode/oh-my-opencode-slim.json[c]` | 项目及祖先目录的覆盖配置 |

如果设置了 `OPENCODE_CONFIG_DIR`，Slim 会先在该目录中查找，再查找
`$XDG_CONFIG_HOME/opencode`（或 `~/.config/opencode`）。它只读取找到的第一个
用户配置文件，不会同时读取两处文件。写入操作以配置指定的用户目录为目标。JSONC 支持
注释和尾随逗号；同一目录内优先使用 `.jsonc`。使用
`{env:NAME}` 替换环境变量；未设置的变量替换为空字符串。

加载顺序为先加载用户配置，再从文件系统根目录到当前目录依次加载
祖先目录中的项目配置。距离当前目录更近的配置层会覆盖
对应值，同时保留无关设置。对象会合并；普通数组
会替换继承的数组。预设和权限对象遵循下文的规则。
仅继承祖先目录，不继承同级目录。位于 `$HOME` 下的项目还会继承
`~/.opencode`，其中的配置可以覆盖对应的用户级设置。

**请确保信任每个被继承的目录。** 项目配置和提示词文件可以
更改智能体、权限和可执行的 ACP 命令。设置
`OPENCODE_DISABLE_PROJECT_CONFIG=true`，或将其值设为 `1`，可禁用项目配置、
提示词和本地技能发现，同时保留用户配置。

配置写入会保留符号链接，并更新链接解析后的目标。
悬空或无法解析的链接会导致写入失败。备份写入
配置路径旁。Marketplace 的项目级写入以当前
项目为目标，绝不会写入祖先目录。

| 环境变量 | 作用 |
|---|---|
| `OPENCODE_CONFIG_DIR` | 优先使用的用户配置目录 |
| `XDG_CONFIG_HOME` | 默认用户配置目录的基目录 |
| `OH_MY_OPENCODE_SLIM_PRESET` | 覆盖配置中选定的预设 |
| `OPENCODE_DISABLE_PROJECT_CONFIG` | 跳过项目配置、提示词和本地技能发现 |
| `OH_MY_OPENCODE_SLIM_DISABLE` | 设为 `1`、`true`、`yes` 或 `on` 时，跳过所有 Slim 初始化；OpenCode 仍会加载该包 |

在项目目录中运行 `oh-my-opencode-slim doctor`，查看发现的配置层
和警告。通常会跳过无法读取或无效的配置层，同时保留
其他配置层。但对于显式设置且不受支持的宿主设置，系统会在合并前拒绝启动，
并指出来源路径；更近的覆盖配置无法掩盖这些设置。参见
[升级](installation.md#upgrading)。

配置快照会重新验证文件身份和引用的环境变量值。
有关冷加载和刷新开销，参见[运行时效率](runtime-efficiency.md)。

<a id="minimal-setup"></a>

## 最小配置

将以下内容合并到现有的理事会/观察者配置中。保留
支持视觉的观察者模型和 `council.presets`；此示例仅更改功能
选择，不更改模型阵容：

```jsonc
{
  "backgroundJobs": { "mode": "off" },
  "tui": false,
  "autoUpdate": false,
  "liveConfigRefresh": false,
  "interview": { "enabled": false },
  "marketplace": { "enabled": false },
  "companion": { "enabled": false },
  "disabled_agents": ["explorer", "oracle", "designer", "fixer"],
  "agents": {
    "orchestrator": { "skills": [] },
    "observer": { "skills": [] },
    "council": { "skills": [] },
    "councillor": { "skills": [] }
  },
  "disabled_mcps": ["context7", "gh_grep"],
  "disabled_commands": ["deepwork", "reflect"],
  "disabled_hooks": [
    "phase-reminder", "foreground-fallback", "deepwork-goal", "chat-headers",
    "cache-monitor", "tool-loop-guard", "search-path-guard",
    "absolute-path-rescue", "apply-patch"
  ],
  "disabled_tools": ["webfetch", "ast_grep_search", "ast_grep_replace", "acp_run"]
}
```

原生子智能体、完成结果投递、理事会席位组装和观察者仍然
可用。被禁用的功能实现不会被构造。已经求值的
ESM 模块无法卸载；请重启宿主，以衡量冷启动节省的开销。

### 隐含的开关关系

| 开关 | 通常无需再额外禁用的项目 |
|---|---|
| `tui: false` | `sidebar: false`、`/killall`、`/subagent`、TUI `/preset`、窗格设置 |
| `interview.enabled: false` | `/interview`、`/implement`、`interview_submit_state` |
| `marketplace.enabled: false` | `marketplace_inspect`、`marketplace_manage` |
| `backgroundJobs.mode: "off"` | 四个 Slim 任务工具；会话路由（除非显式启用） |
| 禁用 `foreground-fallback` 钩子 | `fallback.enabled: false` |
| `disabled_skills: ["reflect"]` | 禁用 `/reflect` 命令 |

这些隐含关系是单向的。如果相关功能仍然
启用，或者需要显式阻止更近的配置层启用该功能，请保留对应的细粒度禁用设置。

## 完整选项参考

### 核心与功能开关

| 选项 | 默认值 | 用途 |
|---|---|---|
| `preset` | 未设置 | 从 `presets` 中选择启动时的智能体配置 |
| `presets` | 未设置 | 具名智能体配置；可选用单父级 `extends` 继承 |
| `agents` | 未设置 | 所有预设共享的覆盖配置；未知且安全的名称用于定义自定义专业智能体 |
| `setDefaultAgent` | `true` | 当原生默认智能体未设置或指向子智能体时，将其设为编排器 |
| `backgroundJobs.mode` | `"native"` | `native` 注册 Slim 任务控制工具；`off` 不注册任何此类工具。两者均使用原生执行机制 |
| `sessionPresetRouting` | 随任务模式变化 | 独立启用按会话持久化的推理绑定；`native` 模式下默认开启，`off` 模式下默认关闭 |
| `replaceBuiltinSubagents` | `true` | 隐藏未声明的原生 `general`/`explore`；`false` 会保留它们的宿主配置 |
| `tui` | `true` | 启用所有 Slim TUI 界面及服务端的侧边栏记录 |
| `sidebar` | `true` | 侧边栏开关（`boolean`），也可使用对象 `{ enabled?, agentNameColor?, modelColor? }` 独立设置仅作用于侧边栏的颜色；关闭时其他 TUI 功能仍保持启用 |
| `compactSidebar` | `true` | 使用紧凑的侧边栏布局，而非展开布局 |
| `sidebarShowHiddenAgents` | `false` | 将理事会内部智能体显示为侧边栏行；不更改注册情况和原生智能体可见性 |
| `liveConfigRefresh` | `true` | 监视候选配置文件，以刷新推理配置；没有使用方时不会创建监视器 |
| `stripOrchestratorModel` | `false` | 除非选定预设解析后定义了 `orchestrator.model`，否则在智能体注册时省略编排器的 `model`/`variant`；不更改会话选择和已配置的回退条目 |
| `autoUpdate` | `true` | 启用 Slim TUI 的更新检查和通知；宿主的包管理独立运行 |
| `questionTimeoutMs` | 未设置/`0` | 可按需启用，为符合条件的未回答问题自动作答；启用值的范围为 60,000–2,147,483,647 毫秒 |
| `image_routing` | 取决于观察者 | 原生视觉不可用时，`auto` 会中转支持的附件；`direct` 会将附件保留在原消息中 |
| `interview.enabled` | `true` | 启用访谈子系统 |
| `marketplace.enabled` | `true` | 启用 Marketplace 操作与激活 |
| `companion.enabled` | `false` | 启用可选的桌面伴侣 |
| `multiplexer.type` | `"none"` | 选择可选的子窗格后端 |
| `multiplexer.agents` | `["*"]` | 筛选哪些子智能体打开窗格，不限制哪些子智能体可以运行；参见[终端复用器配置](multiplexer-integration.md#configuration) |

`questionTimeoutMs` 需要已连接的 Slim TUI，且 `tui` 已启用。它会回答
允许自定义回答的问题，绝不会处理权限请求或仅允许从给定选项中选择的
请求。更改后请重启 TUI；重启不会为已经打开的问题
重新设置自动回答计时。

观察者默认禁用。将其从 `disabled_agents` 中移除即可启用
该智能体；请配置一个支持图像输入的模型。省略 `image_routing` 时，
如果观察者已启用，其解析值为 `auto`，否则为 `direct`。显式设置
`auto` 需要观察者。支持视觉的请求模型会将附件保留在
原消息中；使用 `direct` 时仍可手动委派给观察者。受支持的
粘贴图像会保存到 `.opencode/images/<session>/`，并一直保留到你手动
删除。此中转机制不会自动保存 PDF、仅位于远程的图像及工具生成的
媒体。

### 禁用列表

| 选项 | 作用 |
|---|---|
| `disabled_agents` | 移除指定名称的专业智能体；默认为 `["observer"]`。编排器和基础理事智能体受保护 |
| `disabled_tools` | 跳过 Slim 工具的注册与实现加载；不影响原生工具 |
| `disabled_hooks` | 停止指定名称的拦截/注入/观察钩子；参见[钩子](#hooks) |
| `disabled_commands` | 仅移除指定名称的 Slim 命令；参见[斜杠命令](#slash-commands) |
| `disabled_mcps` | 不注册选定的内置 MCP 服务器 |
| `disabled_skills` | 不注册或授予选定的内置技能，即使预设请求这些技能也不例外 |
| `autoinvoke_skills` | 控制是否在模型的 `<available_skills>` 提示词列表中列出已注册的内置技能（`boolean`、`"*"` / `"!name"` 筛选列表，或 `{ "<skill>": boolean }`）；值为 `false` 的条目仍可手动调用 |

禁用 Slim 的 `webfetch` 会保留原生工具。禁用 `acp_run` 还会
移除无法执行的包装智能体。未配置时不会出现理事会；
显式禁用 `council` 还会移除其席位链。可使用确切名称禁用单个动态
`councillor-<seat>` 智能体。

## 智能体设置与预设

根级 `agents` 和预设都支持相同的智能体字段。如果某个值
需要随阵容变化，请将其放在预设内；根级 `agents` 会覆盖所有预设。

| 字段 | 含义 |
|---|---|
| `model` | 标量 `provider/model`，或由 ID / `{ id, variant }` 条目组成的非空有序链 |
| `variant` | 提供商特有的模型变体；覆盖链中第一个条目的模型变体 |
| `temperature` | 0–2 之间的数值；省略时保留宿主默认值 |
| `options` | 提供商特有的推理选项 |
| `inheritModelFrom` | `session` 或 `orchestrator`；跟随当前使用的模型，而非配置的主模型 |
| `prompt` | 非空的内联替换提示词；优先于提示词文件 |
| `orchestratorPrompt` | 为编排器以外的专业智能体提供额外路由指引 |
| `description` | 说明何时应委派的简短描述，显示在原生 `subagent` 名单中 |
| `displayName` | 面向用户的唯一别名，不是新的智能体规范名称 |
| `color` | 六位十六进制值，或 `primary`、`secondary`、`accent`、`success`、`warning`、`error`、`info` |
| `skills`, `skills_add`, `skills_remove`, `skills_include_local` | 原生技能授权与继承列表调整；参见[技能](skills.md#skills-assignment) |
| `mcps` | 插件的 MCP 选择（`*`、`!name`、显式列表）；不是原生智能体属性 |
| `permission` | 有序权限映射或标量操作值；参见[智能体权限](#agent-permissions) |

<a id="preset-inheritance"></a>

### 预设继承

```jsonc
{
  "preset": "review",
  "presets": {
    "base": {
      "oracle": { "model": "provider/model-a" },
      "fixer": { "model": "provider/model-b" }
    },
    "review": {
      "extends": "base",
      "oracle": { "model": "provider/model-c" }
    }
  }
}
```

仅支持一个父级。重复的智能体字段按以下优先级处理：

**祖先预设 < 子预设 < 根级 `agents` < 原生宿主配置**。

循环继承和父级缺失均会报错。新的预设名称使用字母、
数字、`-` 和 `_`；不接受保留的 JavaScript 属性名及 `__omo_*`。
不符合该语法的现有名称仍可选择。

### 运行时预设切换

配置的 `preset` 决定启动时的智能体设置。启用会话路由后，
`/preset <name>` 会将解析后的子智能体推理设置应用到
当前会话，不更改全局默认值。TUI 管理器还提供**全局默认值**选项，
会将设置写入配置。具名会话绑定在重启后仍然保留，
并保持固定，直到重新应用；绑定到默认值的根会话会在准入时刷新。
有关作用范围和失败处理规则，参见[预设切换](presets/preset-switching.md)。

`sessionPresetRouting: false` 会跳过绑定存储、会话 RPC 和原生
执行器包装层，但不会禁用静态预设或全局编辑。关闭
路由时，子会话使用已注册的智能体设置。`disabled_commands:
["preset"]` 会移除命令/RPC/编辑器入口，但不是内部
路由开关。实时刷新仅更新推理字段，不更新提示词、
权限、技能、MCP 或注册信息；后者需要启动新一代宿主实例。

有关编排器模型优先级和会话覆盖，参见
[编排器模型选择](#orchestrator-model-selection)。

### 独立智能体的模型继承

- 在同一份生效的覆盖配置中，标量 `model` 的优先级高于 `inheritModelFrom`。
- 仅指定继承而不指定模型时，会清除较低配置层的模型，包括宿主
  模型。两种继承来源分别跟随当前会话/编排器的实时模型选择。
- 数组与继承同时使用时，会跟随当前模型，同时将数组保留为
  回退链。不会再将所跟随的模型作为链中的候选项重试。
- 链首条目内的模型变体属于该模型，在继承时会被
  清除；如果希望模型变体无论如何都适用，请在智能体级别设置。
- 两个字段都未设置时，采用通常的优先级；未配置的修复者仍然
  默认使用探索者的模型。
- 如果希望数组决定编排器的智能体默认模型，请勿为
  编排器同时设置数组 `model` 和 `inheritModelFrom: "session"`：组合使用时，
  该策略会将数组留作回退链，不会将链首模型用作智能体
  默认模型。

独立专业智能体仅会在父会话确认发生回退，
并放弃相应提供商后，才离开自己的主模型。请求失败、内容策略失败和手动
选择不会触发这种切换。其他情况下，各子会话使用自己的回退链；
参见[模型回退](#model-fallback)。

<a id="orchestrator-model-selection"></a>

### 编排器模型选择

默认情况下，编排器解析后的 `model` 数组的第一个条目是其
智能体默认模型。OpenCode 优先使用现有会话选择，其次在可用时使用
智能体默认模型，最后使用自身的默认模型。对于新的 TUI 会话，
为该位置和智能体记住的有效模型选择优先于
智能体默认模型。应用会话预设会更改委派设置，但不会
更改正在运行的根会话的模型。

同一数组还提供有序的回退候选模型。如果选定模型
不在链中，故障转移会从配置的第一个条目开始扫描，跳过
已经尝试的模型。回退链不限制开支。

`/api/agent` 显示注册的智能体默认模型，而非会话的模型。
插件的 `foreground-fallback` 日志显示模型切换，不是完整的使用
历史。

`stripOrchestratorModel` 生效时，可能会在已注册的智能体中
抑制宿主配置的智能体默认模型。它不会编辑配置文件。

### 智能体显示名称

别名会通过移除两端空白和可选的 `@` 进行规范化。别名必须
唯一，且不能与智能体规范名称冲突。最终
编排器提示词和自定义路由片段中的提及会使用配置的显示名称；
TUI 历史记录、模型和点击目标仍以规范身份为键。别名
和配置的颜色在重新加载前保持不变。对于席位，理事颜色优先于
理事会颜色。

在 OpenCode v2 默认的 TUI 设计中，侧边栏使用可见智能体显式设置的 `#RRGGBB` 颜色，
或宿主的分类调色板。设置了
`displayName` 的智能体使用宿主中该可见条目的颜色。使用十六进制值可以
在两处指定显式颜色。对于隐藏行，或已配置但未出现在实时名单中的行，
显式十六进制颜色也会保留。V2 不接受智能体
颜色标记，例如 `info` 或 `primary`。v2 插件 API 不提供
旧版设计设置（`experimental.new-designs: false`），因此在该模式下，自动配色
可能与原生颜色不同。

如果希望独立设置侧边栏中的智能体名称和模型标签样式，同时不更改
OpenCode 的提示词状态行，请将 `sidebar` 设为包含
`agentNameColor` 和/或 `modelColor` 的对象（例如
`{ "agentNameColor": "#f5a742", "modelColor": "muted" }`）。每个字段支持
`#RRGGBB`、`"agent"`（默认值：跟随各智能体解析后的颜色）、`"text"`、
`"muted"` 或主题标记（`primary`、`secondary`、`accent`、`success`、
`warning`、`error`、`info`）。省略字段时，相应界面元素会保留该智能体的
颜色。

## 提示词覆盖

在以下目录下创建替换文件或追加文件：
`<user-config>/oh-my-opencode-slim/` 或
`<directory>/.opencode/oh-my-opencode-slim/`：

| 文件 | 作用 |
|---|---|
| `<agent>.md` | 没有内联 `prompt` 时，默认用于替换提示词 |
| `<agent>_append.md` | 追加到最终采用的基础提示词之后 |

<a id="prompt-lookup-precedence"></a>

### 提示词查找优先级

替换文件与追加文件**独立**解析：

1. 当前项目的 `<preset>/<agent>.md`，然后是 `<agent>.md`。
2. 按从近到远的顺序，在每个祖先目录中重复上述查找顺序。
3. 按[配置查找顺序](#config-files)，查找用户搜索目录中的预设文件。
4. 按相同的用户搜索顺序，查找根级提示词文件。

对应的 `_append.md` 使用相同的查找方式。更近的根级文件优先于
更远的预设专用文件。每类文件只使用找到的第一个；不会拼接祖先目录中的
追加文件。未设置内联提示词的预设可以在不同阵容间共享
根级提示词文件。项目发现遵循[配置文件](#config-files)中的信任与禁用
规则。

### 提示词组合规则

基础提示词的优先级为**内联 `prompt` > 解析后的文件 > 智能体默认值**。当内联提示词和
文件提示词同时存在时，Slim 会警告内联提示词优先。追加文本位于
基础提示词之后，以两个换行符分隔。文件提示词与追加文本可以来自不同
位置。内置提示词的变动不会缩减用户编写的内容。

### 自定义提示词中的宿主术语

在所有提供的提示词中使用原生名称 `subagent`、`agent` 和 `sessionID`，包括
内联字符串、文件、追加文件、自定义/ACP 路由和理事会席位
指引。Slim 不会改写委派术语。显示名称替换
是另一项机制：它会改写最终编排器
提示词和路由片段中的 `@<internalName>` 提及。

将角色特定的委派标准写入智能体的 `description`。OpenCode
会将其纳入原生 `subagent` 名单。Slim 会单独标识隐藏的
理事会席位，这些席位不在该名单中。

<a id="custom-routing-guidance-orchestratorprompt"></a>

### 自定义路由指引（`orchestratorPrompt`）

编排器以外的智能体可以在编排器提示词的项目专用
部分添加路由指引。请将其用于跨智能体策略，而不是
重复 `description`。已禁用智能体的指引会被省略。指引应以
`@<agent-name>` 开头；不允许在编排器上设置此字段。

<a id="custom-agents"></a>

## 自定义智能体

`agents` 下未知且安全的名称会创建专业智能体，而不是新的主智能体：

```jsonc
{
  "agents": {
    "reviewer": {
      "model": "provider/model",
      "prompt": "Review the named code; report evidence and risks, do not edit.",
      "description": "Use for focused code-risk reviews, not routine edits.",
      "permission": { "*": "deny", "read": "allow", "glob": "allow", "grep": "allow" }
    }
  }
}
```

自定义智能体需要配置模型，且不能与内置智能体、ACP 智能体、显示身份或
保留的理事会席位身份冲突。缺少模型时会报告并跳过。
没有内联或文件提示词时，智能体按委派的范围和约束完成任务、报告结果与阻塞，并向调用方询问缺失的必要输入；它不会根据名称推断专业职责。
`librarian` 仍是探索者的保留别名：显式设置的探索者字段优先；
新配置请使用 `explorer`。`doctor` 会报告对旧版自动生成的 MCP 配对所做的
修复；不会推断或改写自定义权限。

<a id="agent-permissions"></a>

## 智能体权限

`permission` 接受 `"ask"`、`"allow"`、`"deny"`，或将操作
映射到这些值或模式映射的对象。在 V2 上，Slim 会将 `bash` 映射到原生 `shell`，
将 `task` 映射到原生 `subagent`；`execute` 是独立的 Code Mode 分发器。
允许它不等于授予其内部工具权限。未知操作键和 MCP 操作键会原样传递。

**键的顺序决定优先级：最后匹配的规则生效。** 先写通配符基础
规则，再写具体的例外：

```jsonc
"permission": {
  "*": "deny",
  "read": "allow",
  "glob": "allow",
  "grep": "allow",
  "bash": { "*": "ask", "git status*": "allow" },
  "task": "deny"
}
```

权限对象在跨层合并时保留编写顺序。后加载配置层的
条目位于继承条目之后。未被后层提及、且限制程度不低于
后层通配符的继承规则，会保留在该通配符之后（`deny > ask > allow`）；
要解除继承的拒绝规则，必须显式写出操作名称。这类继承的模式
映射会保留顺序，其中较宽松条目的限制会提升到后层通配符的
限制级别。嵌套映射对自身的 `*` 应用相同规则；基础映射的
通配符仍用作回退规则。这种合并不会一概放宽权限。

`read`、`edit`、`glob`、`grep`、`list`、`bash`、`task`、`external_directory`、
`lsp` 和 `skill` 支持模式。`todowrite`、`question`、`webfetch`、
`websearch`、`codesearch` 和 `doom_loop` 仅接受标量操作值。
子智能体默认不允许提问；可以通过显式的按智能体配置
更改这一行为。父会话任务控制、包的能力上限和原生策略仍会
在各自的执行边界生效。

### 合并语义

1. 显式 `permission` 提供基础权限。
2. 解析后的 `skills` 授权决定 `permission.skill`；全局禁用仍然优先。
3. MCP 选择仅填充缺失的 `<mcp>_*` 键；显式操作条目优先。
4. 原生宿主规则和角色/包的能力上限可以进一步限制
   最终授予的权限。

使用技能/MCP 数组进行相应选择，使用权限规则控制文件、
shell、委派及其他操作。有关相应的能力上限，参见 [MCP](mcps.md) 和
[Marketplace](marketplace.md#customize-an-installed-agent)。

<a id="native-delegation-permissions"></a>

### 原生委派权限

在 **OpenCode 的** `opencode.json[c]` 中设置有序的 `subagent` 规则。例如，
当活动智能体为 `orchestrator` 时，仅允许委派给 `fixer`：

```jsonc
{
  "agents": {
    "orchestrator": {
      "permissions": [
        { "action": "subagent", "resource": "*", "effect": "deny" },
        { "action": "subagent", "resource": "fixer", "effect": "allow" }
      ]
    }
  }
}
```

使用确切的注册 ID；如果使用了配置的可见别名，也应使用该别名。
要在限制性策略下保留理事会，还需允许其综合智能体和
配置的 `councillor-<seat>` ID。OpenCode 对隐藏席位
同样强制执行这些规则。现有 Slim `permission.task` 映射仍会转换为原生规则。

<a id="model-fallback"></a>

## 模型回退

| 设置 | 默认值 | 作用 |
|---|---|---|
| `fallback.enabled` | `true` | 启用自动模型链干预 |
| `fallback.maxRetries` | `3` | 推进模型链前允许的宿主重试次数；`0` 表示立即推进 |
| `fallback.retryDelayMs` | `500` | 模型切换后，在宿主重试决策中施加的延迟；`0` 表示禁用该延迟 |

这不是原生提供商重试配置，也不是实际耗时的截止期限。Slim
会就地切换模型，由宿主重试同一轮。请求被拒绝
或额度耗尽时，会跳过重试预算；宿主声明的等待时间
超过 30 分钟时也会跳过。遇到身份验证 401 时，每轮会先用同一模型重试一次，
再进行故障转移。

模型链从头开始扫描，排除已尝试的模型、拒绝了请求的模型，以及
当前会话或其父会话已放弃的提供商。提供商标记会在
30 分钟后过期；再次发生提供商级切换会重新计算有效期。独立子会话
保留自己的回退链。当没有剩余候选项时，可能会对链尾条目再重试一次；
其他情况下则保留宿主原有决策。额度耗尽的提供商不会
获得这种保留链尾条目的重试。包含短时重试或每分钟限额措辞的错误会被视为速率
限制，而非永久性的额度耗尽；免费层级的计费错误仍被视为
永久性计费错误。

模型切换和新的用户轮次都不会恢复已消耗的重试预算。
成功的 `stop`、`tool-calls` 或 `length` 步骤、成功执行、会话
删除，或从配置的主模型开始新一轮回退，都会重置该预算。通过
回退恢复返回主模型，或切换到已耗尽的主模型，本身不算
新的恢复。即使发生其他恢复重置，拒绝了请求的模型也会继续被排除，直到下一个外部
提示词到来。

OpenCode 2.3 在结束内容过滤步骤时不会调用重试钩子。Slim 会使用
失败步骤的证据切换模型，并继续同一个会话。宿主负责报告
子会话的执行周期；Slim 不会再添加第二个完成通知器。延迟发生的模型切换仅会在
观测到的选择仍是其源模型或目标模型时归并；
不会触及用户后来选择的模型。

`fallback.enabled: false` 会停止干预，但仍为
实时配置或会话应用的配置保留重试记录。`disabled_hooks: ["foreground-fallback"]`
会彻底禁用该功能，完全移除管理器和钩子。显式设置已退役的
`continuationPolicy` 或 `initialRetryDelayMs` 键会导致拒绝启动，并指出其
来源路径，即使钩子或任务控制已关闭也不例外。实时刷新失败时，会保留
最近一次有效的推理配置。请移除这些键；参见[升级](installation.md#upgrading)。

## 后台作业管理

`backgroundJobs.mode` 选择可选的 Slim 控制工具，不决定子会话如何执行。
OpenCode 负责创建、延续、引导、完成结果投递和重启
恢复。有关职责归属和限制，参见[后台编排](background-orchestration.md)；
工具用法以[工具](tools.md#background-task-control)文档为准。

<a id="hooks"></a>

## 钩子

| `disabled_hooks` 值 | 停止的行为 |
|---|---|
| `phase-reminder` | 在第一条符合条件的编排器消息上注入固定锚点的工作流提醒 |
| `council-inject` | 首次命中关键词时注入理事会流程；席位组装仍然启用 |
| `deepwork-goal` | 磁盘上的进度指针提醒，每个压缩周期一次 |
| `foreground-fallback` | 模型链管理器与重试干预 |
| `chat-headers` | Slim Copilot 的内部发起者 HTTP 标头 |
| `cache-monitor` | 仅作观察的提示词缓存警告 |
| `tool-loop-guard` | 重复调用警告与阻止 |
| `search-path-guard` | 搜索路径预检 |
| `absolute-path-rescue` | 对猜测的绝对路径进行无歧义恢复 |
| `apply-patch` | 原生补丁输入验证与恢复 |

防护机制属于可选保护：禁用后会直接呈现宿主的原始行为。
专用子系统开关不是钩子名称。未知钩子或命令名称
会被移除并产生警告；仅包含未知名称的列表会被视为
未设置，因此较低配置层的列表仍会生效。

<a id="slash-commands"></a>

## 斜杠命令

`disabled_commands` 接受 `interview`、`implement`、`deepwork`、`reflect`、
`preset`、`killall` 和 `subagent`。被禁用的命令既不会注册，
也不会被拦截，同名用户命令会保持不变。禁用 `reflect`
技能也会禁用对应命令；仅禁用 `deepwork` 技能不会
移除其独立实现的命令。

`killall` 和 `subagent` 是 TUI 命令。`tui: false` 会移除整个 Slim
TUI 界面；按命令细粒度禁用时，其他 TUI 功能仍然启用。有关
工作流命令，参见[技能](skills.md)；有关 `/preset`，参见[预设切换](presets/preset-switching.md)。

## 功能指南

| 功能 | 权威说明 |
|---|---|
| 理事会阵容、综合与失败处理 | [理事会](council.md) |
| 技能与继承列表调整 | [技能](skills.md) |
| 内置 MCP 选择 | [MCP](mcps.md) |
| ACP 进程配置与内部模型 | [ACP 智能体](acp-agents.md) |
| 访谈服务器/仪表板与问题 | [访谈](interview.md) |
| Marketplace 激活与包限制 | [Marketplace](marketplace.md) |
| TUI 窗格、布局与部署模式 | [终端复用器集成](multiplexer-integration.md) |
| 伴侣外观、二进制文件与合成器规则 | [伴侣](companion.md) |
| 增强抓取与提取 | [Webfetch](webfetch.md) |
| 原生集成与验证 | [OpenCode 2 适配器](../src/v2/codemap.md) |

<a id="invalid-or-retired-settings"></a>

## 无效或已退役的设置

上方选项表仅包含仍在使用的设置。`doctor` 会报告已退役的
键和不受支持的宿主限制，并指出其来源路径。插件不
提供可复用会话池、作业看板、别名权威来源、空闲 TODO 调度器、
实际耗时监视器或并发队列。任何行数或令牌预算都不能替代
这些已退役的机制。旧版并发限制或实际耗时限制若设置为正数，会导致拒绝
启动，因为原生宿主不会为 Slim 强制执行这些限制。

部分旧键会被丢弃并产生警告，现有加载器会将 `managed` 任务模式解读为
`native`。这并非已退役功能的
等价实现。请检查所有继承层并移除过时设置；
参见[升级](installation.md#upgrading)。其他未知或无效字段会使
其所在配置层无效。

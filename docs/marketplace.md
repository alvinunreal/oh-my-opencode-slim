# 市场包

市场包用于添加第三方专业智能体。包数据存储在
本地，并在当前启用的预设中选择；安装包不会将其添加到
正在运行的智能体注册表中。每个插件实例的注册表成员和权限
在其生命周期内保持固定。
在 v2 上，原生配置中与包智能体具有相同 ID 的智能体会修改该包智能体，而不会被拒绝。

## CLI

请在项目目录中运行命令。包文件路径相对于
当前工作目录解析。

```sh
oh-my-opencode-slim marketplace install author/package
oh-my-opencode-slim marketplace import ./package.json
oh-my-opencode-slim marketplace list
oh-my-opencode-slim marketplace show author/package
oh-my-opencode-slim marketplace verify [author/package]
oh-my-opencode-slim marketplace enable author/package [--user]
oh-my-opencode-slim marketplace disable author/package [--user]
oh-my-opencode-slim marketplace update author/package
oh-my-opencode-slim marketplace update-file ./package.json
oh-my-opencode-slim marketplace uninstall author/package --global
oh-my-opencode-slim marketplace status
oh-my-opencode-slim marketplace request-reload
```

命令会拒绝未知选项、缺失的目标和多余参数。`install`
和 `update` 使用已配置的市场注册表；`import` 和
`update-file` 读取本地 JSON 包文件。`enable`/`disable` 将启用或禁用
指令持久化到当前启用的预设中。启用状态默认作用于项目范围：
必要时会创建项目配置覆盖项，绝不会回退到编辑
共享用户配置。传入 `--user` 可明确更新用户配置及其
当前启用的预设。用户配置由多个项目共享。`disable` 只改变
启用状态，绝不会删除共享包。`uninstall <id> --global` 是
唯一的包删除命令；必须原样提供 `--global` 标志。该命令会
先移除当前项目及已知用户配置中的引用，再
从共享存储中移除该包。它不会扫描其他项目目录树，
因此这些项目可能保留悬空引用。命令会报告这一限制。
校验、服务和配置失败时会返回非零退出状态。验证
失败也会返回非零退出状态。

当包存在但要求更新的插件版本时，安装或更新会报告
包 ID、要求的插件版本范围和当前插件版本，
不会将其报告为包不存在。当 V3 没有兼容版本时，客户端仍会从 V3 注册表
回退到 V2；如果 V2 也没有可安装的包，
则保留 V3 的不兼容诊断，包括 V2 有条目
但均不兼容的情况。不兼容的安装和更新不会修改
本地包存储。

`status` 只有在运行中的插件实例内调用时，才会将已安装且期望启用的包
与实时注册表进行比较。独立 CLI 的状态会报告
`liveAvailable: false`、`livePackages: null` 和 `reloadRequired: null`，因为
它无法检查宿主内存中的智能体注册表。

状态检查和重新加载检查共享检查输入。每次检查仍会
执行包验证；请求状态时，会根据
当前配置、宿主信息和包摘要信息重新构建期望的注册表投影。
失败或未完成的检查绝不会被缓存为成功结果。

## 将检查执行委派给 Validator

`alvin/validator` 是一个可选的测试执行专业智能体。在项目目录中安装并启用它，
然后重启 OpenCode：

```sh
bunx oh-my-opencode-slim@latest marketplace install alvin/validator@1.0.0
bunx oh-my-opencode-slim@latest marketplace enable alvin/validator
```

Validator 运行既定的测试、代码检查、类型检查和构建命令，将完整
日志保存在磁盘上，并返回准确的命令、退出状态、篇幅受限的失败证据
和日志路径。它会报告受阻的环境准备步骤，以及因并发
编辑而失效的结果。它不修复代码、编写测试或评估覆盖是否充分。
Proctor 负责审查测试是否充分；设计师和架构顾问仍分别负责视觉
审查和技术审查。

将有明确范围的检查分配给实施工作通道。在整合各编辑者的改动后，
编排器可以将最终检查委派给 Validator，检查失败证据，
再将修复任务交给相应的编辑者。如果委派没有额外价值，
可直接运行简短检查。后续编辑需要重新验证受影响的结果。

该包默认继承会话模型。要使用成本更低的托管模型或
本地模型，请将 `agents.validator.model` 设置为你的 OpenCode
安装中已配置的模型。节省的成本取决于日志量、模型定价和委派开销；
该包不要求额外的提供商。

## 编排器工具

编排器可以使用 `marketplace_inspect`（`list`、`show`、`verify`、
`status`、`request_reload`）和 `marketplace_manage`（`install`、`import`、
`update`、`update_file`、`uninstall`、`enable`、`disable`）。`uninstall` 要求
`acknowledge_other_projects: true`，表示从全局共享存储中删除包；其
结果会警告其他项目未经检查。两个工具都受智能体权限以及
执行时的编排器身份检查约束，身份检查会
考虑已配置的编排器显示别名。
`enable` 和 `disable` 接受可选的 `scope: project|user`，默认为
`project`；其他操作会拒绝 `scope`。

管理工具只修改磁盘上的期望状态。`request_reload` 只报告
是否需要重启或重新加载 OpenCode；它绝不会重新加载宿主，
也不会声称新配置的智能体已经可用。重启 OpenCode 可
创建新的插件实例和智能体注册表。

## 预设选择

市场包的启用状态位于预设的 `marketplace` 区块中。根级
`marketplace` 区块仅用作子系统开关（`{"enabled": false}`）；放在根级的
启用列表不会生效。例如：

```jsonc
{
  "preset": "work",
  "presets": {
    "work": {
      "marketplace": {
        "agents_add": ["author/package"],
      },
    },
  },
}
```

使用 CLI 的 `enable`/`disable` 命令可以安全更新此状态，
包括分层预设中的状态。默认的项目范围会创建项目覆盖项；仅在需要修改
共享用户配置中的启用状态时传入 `--user`。包文件和注册表模式请参阅
[市场包契约](marketplace-contract.md)，
配置文件位置请参阅[配置](configuration.md)。

<a id="customize-an-installed-agent"></a>

## 自定义已安装的智能体

市场包提供初始配置。在预设中选中包后，
可以使用与内置或自定义 OMOS 智能体相同的 `agents.<name>`
配置来自定义其智能体。请使用清单中的运行时
`agentName`（例如 `chronicler`），不要使用包 ID。

```jsonc
{
  "agents": {
    "chronicler": {
      "skills_add": ["writing-auditor", "pretty-mermaid"],
      "mcps": ["context7", "gh_grep", "serena"]
    }
  }
}
```

没有覆盖项时，市场包的技能和 MCP 保留包内默认值。
显式的 `skills` 或 `mcps` 列表会替换相应类别的默认值；
`[]` 表示全部拒绝。`skills_add`、`skills_remove` 和
`skills_include_local` 可以调整包的默认技能，
无需将其复制到用户配置中。技能授权使用原生 OpenCode 技能 ID；
`["*", "!name"]` 授予除 `name` 以外的所有技能。MCP 选择同样
接受 `*` 和 `!name`，但只会选中已启用且可用的 MCP 服务器。
未知技能只有在宿主注册后才能加载。用户选择的
可选能力缺失时，不会导致包启用失败。
清单中声明的依赖项仍需通过现有的启用检查。

本地技能和 MCP 选择**不会**扩大市场包的
核心工具权限。生效的原生规则可以进一步限制授权，
存在歧义的 MCP 命名空间会被拒绝。

对于 OpenCode v2 Code Mode，独立包，以及扩展设计师
或修复者的包，可以在清单的 `tools` 中显式包含 `"execute"`。对
探索者、架构顾问和观察者这些只读角色的扩展，仍会在创建智能体时拒绝该
能力，即使清单模式接受它。
这会通过现有工具权限上限，允许受支持的包使用分发器；
但不会授予 shell、文件编辑、委派或未选中 MCP 的
能力。智能体权限和宿主的原生规则可以进一步限制
`execute`。省略该工具的包仍会被拒绝，即使本地权限
设置了 `execute: allow`。仅选择 MCP 不会授予分发器权限。

这项授权开放的是宿主的 Code Mode 运行时，而非仅封装 MCP 的接口。在
OpenCode 2.1.4 中，该运行时还提供用于 HTTP 请求的全局 `fetch`，
它不会检查 `webfetch` 工具权限或 MCP 选择。因此，拒绝
`webfetch` 不会禁用这些请求。这一行为由宿主控制；
拟议的权限检查请参阅 [OpenCode PR #59354](https://github.com/anomalyco/opencode/pull/59354)。
授予 `execute` 前应评估目标宿主版本；
插件权限测试不能证明运行时的隔离性。

旧版插件会拒绝此工具名；使用它的包必须要求
包含此支持的插件版本。OpenCode v1 不提供
v2 分发器。

`external_directory` 是 OpenCode 的安全防护机制，不是清单中的工具
能力：包的 `tools` 列表绝不会授予它，清单中的工具
授权（例如 `read`）也不会隐含此权限。所有者配置可以通过
`agents.<name>.permission.external_directory` 声明它，使用
作用于整个工具的 `allow`/`ask`/`deny`，或路径模式映射。原生防护机制会
单独检查外部目录边界，通常以 `/*` 结尾，与
文件的 `read` 或 `edit` 权限分开检查。例如，
`{ "/approved/*": "allow", "/approved/private/*": "deny" }`。最终确定的宿主
权限规则也会参与按顺序匹配：适用的宿主
允许规则（包括操作通配符的允许规则）可以放行该防护检查，而后续的
宿主拒绝或询问规则会限制所有者的允许规则。当
所有者显式拒绝该权限时，也适用此顺序：在注册时以及编译生成的
子会话中，后续宿主允许或询问规则都会对匹配的目录边界
覆盖该拒绝规则。目录防护的拒绝规则不会作为包能力
上限重新应用；工具、技能和 MCP 的权限上限保持不变。如果没有所有者
声明或适用的宿主覆盖规则，该智能体及其编译生成的子会话
仍会被拒绝通过该防护检查。

要自定义智能体提示词，请使用与其他 OMOS 智能体相同的全局或项目本地 Markdown
文件：

```text
.opencode/oh-my-opencode-slim/
├── chronicler.md          # replaces the marketplace prompt
└── chronicler_append.md   # appends after the selected base prompt
```

提示词的优先级依次为内联的 `agents.chronicler.prompt`、
`chronicler.md`，最后是组装后的市场包提示词。
`chronicler_append.md` 会追加到最终选中的基础提示词后。预设专用文件、
祖先目录查找和全局回退遵循
[配置优先级](configuration.md#prompt-lookup-precedence)。
提示词和能力策略在每个插件实例创建时捕获；重启
OpenCode 后，更改才会应用于新会话。

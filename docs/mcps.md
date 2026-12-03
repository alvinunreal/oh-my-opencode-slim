# MCP 服务器

oh-my-opencode-slim 随附内置的模型上下文协议（MCP）服务器，让智能体能够使用外部工具，获取库文档并搜索代码。

---

## 内置 websearch（推荐）

插件不再随附 websearch MCP。OpenCode 内置的 `websearch` 工具已取代它，因此无需 API 密钥或额外的 MCP 服务器。

在 shell 配置文件或启动命令中设置以下环境变量，即可启用内置工具：

```sh
env OPENCODE_ENABLE_EXA=true OPENCODE_ENABLE_PARALLEL=true opencode
```

当你接受环境设置时，oh-my-opencode-slim 安装程序会设置
`OPENCODE_ENABLE_EXA=1`。Parallel 搜索仍需自行启用。

内置工具由 Exa 提供支持（也可选用 Parallel），无需 API 密钥，并且仅在使用 `opencode` 提供商或设置了上述标志时可用。使用 `permission: { "websearch": "allow" }` 可控制各智能体的访问权限（默认允许所有工具）。

---

## 内置 MCP

| MCP | 用途 | 端点 |
|-----|---------|----------|
| `context7` | 最新的官方库文档 | `https://mcp.context7.com/mcp` |
| `gh_grep` | 通过 grep.app 搜索 GitHub 代码 | `https://mcp.grep.app` |

### 用户自定义条目优先

如果你在宿主配置中定义了同名 MCP 服务器，插件会原样使用你的条目，不会为该键注入内置条目。不完整的条目也会原样使用：不会从内置条目补齐缺失字段。`disabled_mcps` 会跳过内置条目，并过滤 Slim 的智能体能力选择；它不会移除现有的用户服务器。要禁用该服务器，请在宿主 MCP 配置中使用 `mcp.servers.<name>.disabled`。

---

## 各智能体的默认权限

| 智能体 | 默认 MCP |
|-------|-------------|
| `orchestrator` | `*`, `!context7` |
| `explorer` | `context7`, `gh_grep` |
| `designer` | 无 |
| `oracle` | 无 |
| `fixer` | 无 |
| `observer` | 无（默认禁用；参见 `disabled_agents`） |
| `council` | 无 |
| `councillor` | 无 |

---

## 配置 MCP 访问权限

通过预设配置（`~/.config/opencode/oh-my-opencode-slim.json` 或 `.jsonc`）中的 `mcps` 数组，控制每个智能体可以使用哪些 MCP：

| 语法 | 含义 |
|--------|---------|
| `["*"]` | 所有 MCP |
| `["*", "!context7"]` | 除 `context7` 以外的所有 MCP |
| `["context7", "gh_grep"]` | 仅列出的 MCP |
| `[]` | 不使用 MCP |
| `["!*"]` | 拒绝所有 MCP |

**规则：**
- `*` 展开为所有可用且已启用的 MCP
- `!item` 排除指定的 MCP
- 出现冲突时（例如 `["a", "!a"]`）→ 拒绝优先

**示例：**

```json
{
  "presets": {
    "my-preset": {
      "orchestrator": {
        "mcps": ["*", "!context7"]
      },
      "oracle": {
        "mcps": ["*", "!gh_grep"]
      },
      "fixer": {
        "mcps": []
      }
    }
  }
}
```

> **提示：** 省略 `mcps` 可继承默认值。显式列表（包括 `[]`）
> 会覆盖默认值。加载器现有的修复仅适用于同一预设中的
> `librarian.mcps: ["context7", "gh_grep"]` + `explorer.mcps: []` 组合：它会删除
> 探索者的空列表，以便继承保留的列表，同时发出警告，
> 不写入文件。自定义过的组合不受影响。在这一特定旧配置形式中，如需明确拒绝所有 MCP，
> 请使用 `explorer.mcps: ["!*"]`；新配置请使用 `explorer`。

---

## 全局禁用 MCP

要对所有智能体禁用指定的 MCP，而不受预设影响，请将其添加到配置根级的 `disabled_mcps` 中：

```json
{
  "disabled_mcps": ["gh_grep"]
}
```

当你希望完全跳过 Slim 的内置服务器时（例如在
物理隔离的环境中，或为了控制成本），这很有用。你自行声明的服务器
仍由宿主负责连接。

显式的 `agents.<name>.mcps` 列表会替换智能体的默认值。
MCP 可用性、原生核心工具权限和宿主限制仍然
各自独立。对于已安装的包，请参阅
[市场包自定义](marketplace.md#customize-an-installed-agent)。

---

## 智能体选择中的未知 MCP 名称

如果解析后的智能体 `mcps` 列表中包含 Slim 注册表快照里
不存在的 MCP 名称，插件会在每次注册表初始化时记录一次日志：

```
[plugin] MCP not found in Slim agent registry {"agent":"explorer","preset":"my-preset","mcp":"my-mcp"}
```

`preset` 是解析后的当前启用预设（没有时为 `null`）。此检查也包括
通过显式 `agents.<runtime-name>.mcps` 列表自定义的
市场包智能体。通配符、`!name` 排除项、宿主声明的名称（包括
宿主禁用的条目）、内置条目和 `disabled_mcps` 条目都不会触发警告。
实时配置刷新会复用现有注册表，因此仅在
下次注册表初始化时才会再次运行检查。

v2 宿主会按注册顺序重新执行 MCP 转换，因此 Slim 只能看到
自身创建快照时已经配置的条目；后续插件添加的名称
在此处不可见。该警告仅用于诊断：它不表示任何连接状态，
也不会更改权限或运行时选择。

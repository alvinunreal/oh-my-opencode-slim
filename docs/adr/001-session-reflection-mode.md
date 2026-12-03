# ADR-001：/reflect 的会话反思模式

**日期：** 2026-06-29
**状态：** Accepted
**决策者：** 用户 + 编排器

## 背景

我们正在为 oh-my-opencode-slim 的 `/reflect` 命令添加 `--sessions` 模式。该模式通过分析过去的 OpenCode 会话，发现反复出现的模式、阻碍和改进机会，从而实现跨会话反思。

当前的 `/reflect` 只查看当前对话和项目文件。新模式会分析所有仓库的历史会话，发现以下模式：
- “哪些工作流程最常成功？”
- “哪些智能体会陷入停滞？”
- “哪些模型会导致重试？”
- “成功完成任务之前发生了什么？”

## 决策

### 1. 实现方式：仅使用提示词

**决策：** 在 reflect 技能（SKILL.md）中扩展会话反思说明。不新增代码工具或命令钩子。

**理由：**
- 与 `/reflect` 当前的工作方式一致（通过提示词引导）
- LLM 已有完成全部所需操作的工具（Read、Write、Bash）
- 最小可用形式，无需修改代码
- YAGNI：从简单方案开始，如果仅靠提示词不足，再添加代码

**考虑过的替代方案：**
- 混合方式（技能 + 命令钩子）：枚举更可靠，但会增加代码复杂度
- 完全通过代码实现（新工具）：执行最快，但最复杂

### 2. 命令语法

**决策：** 移除 `--global`（从未发布），添加 `--sessions` 标志。

```
/reflect                          # Local mode (current repo)
/reflect release workflow         # Local mode, focused theme
/reflect --sessions               # Session archaeology (last 50 sessions)
/reflect --sessions --last 20     # Session archaeology, last 20
/reflect --sessions release workflow  # Session archaeology, focused theme
```

**理由：**
- `--global` 从未推出，因此无需迁移
- `--sessions` 清楚地描述了该模式的用途
- `--last N` 让用户能够控制范围

### 3. 会话发现

> **已由本文末尾的 2026-10 修订取代。** 反思流程
> 现在直接查询 `opencode.db`，不再通过 grep 检索日志。

**决策：** LLM 读取 `~/.local/share/opencode/log/opencode.log`，通过 grep 搜索 `session.id=ses_[a-f0-9]+`，提取会话 ID。

**理由：**
- 会话 ID 会可靠地出现在 OpenCode 主日志中
- 模式稳定，用简单的 grep 即可解析
- 无需新增 API 依赖

**日志格式：**
```
timestamp=2026-06-10T15:08:45.427Z level=INFO run=9bd29194 message=loop session.id=ses_14de9c68effegtZtlATm42wnz7 step=0
```

### 4. 会话范围

**决策：** 分析所有项目合计最近的 N 个会话，而不是每个项目各分析 N 个。

**理由：**
- 实现更简单
- 跨仓库分析能自然呈现模式
- 用户通过 `--last N` 控制范围
- 如有需要，后续可以添加每个项目的数量上限

**默认值：** 50 个会话
**最大值：** 100 个会话（设置上限以避免上下文膨胀）

### 5. 存储位置

**决策：** 将反思摘要存储在 `~/.config/opencode/oh-my-opencode-slim/reflections/`。

**理由：**
- 现有 OMOS 目录已经包含预设、提示词和 orchestrator_append.md
- 务实：将所有 OMOS 数据集中存放
- 便于查找和清理
- 跨项目全局可用（会话并不专属于某个项目）

**结构：**
```
~/.config/opencode/oh-my-opencode-slim/reflections/
  sessions/
    ses_14de9c68effegtZtlATm42wnz7.json
  weekly/
    week-26.json
  monthly/
    month-06.json
```

**考虑过的替代方案：**
| 方案 | 优点 | 缺点 | 决策 |
|--------|------|------|----------|
| `~/.config/opencode/oh-my-opencode-slim/reflections/` | 使用现有目录，集中存放 | 配置与数据混存 | **Accepted** |
| `~/.local/share/oh-my-opencode-slim/reflections/` | 符合 XDG 规范，数据独立存放 | 需要新目录，分散 OMOS 数据 | Rejected |
| `.slim/reflections/`（项目本地） | 与代码库绑定 | 会话是全局的，并不专属于某个项目 | Rejected |
| 临时使用（不存储） | 无磁盘开销 | 需重复分析成本高昂的会话，无法跟踪趋势 | Rejected |

### 6. 两阶段架构

**决策：** 先对每个会话分别反思，再汇总。

**理由：**
- 可扩展：每次处理一个会话（无需在上下文中同时容纳数百个会话）
- 汇总基于简明摘要（20-30k token），而不是原始会话（数百万 token）
- 支持分层汇总：会话 → 每周 → 每月

**流程：**
```
OpenCode logs
  → Extract session IDs
  → For each session:
      → Load via client.session.messages()
      → Analyze and produce structured summary
      → Store in reflections/sessions/<id>.json
  → Aggregate all summaries
  → Produce final recommendations
```

### 7. 缓存模式

**决策：** LLM 使用 Read/Write 工具自行管理缓存。

**理由：**
- 无需新增代码，LLM 已有文件工具
- 避免重复分析成本高昂的会话
- 支持增量更新（只分析新会话）

**逻辑：**
1. 检查 `reflections/sessions/<id>.json` 是否存在
2. 如果存在，则加载它（节省 token）
3. 如果不存在，则分析会话并保存摘要
4. 汇总所有摘要，生成最终报告

### 8. 逐会话分析

**决策：** 每个会话生成一份结构化 JSON 摘要，包含元数据、阻碍和建议。

**模式定义：**
```json
{
  "session": "ses_14de9c68effegtZtlATm42wnz7",
  "project": "/home/user/Projects/oh-my-opencode-slim",
  "timestamp": "2026-06-10T15:08:45.427Z",
  "goal": "Fix CI failure",
  "success": true,
  "frictions": [
    "Repeated grep to find test file",
    "Three failed test runs before passing"
  ],
  "recommendations": [
    "Create /test-ci command"
  ],
  "duration_minutes": 18,
  "models_used": ["opencode/mimo-v2.5-free"],
  "agents_used": ["orchestrator", "fixer", "explorer"],
  "tools_used": ["Read", "Edit", "Bash"],
  "confidence": 0.85
}
```

**置信度评分：**
- 0.9-1.0：成功或失败明确，模式明显
- 0.7-0.9：结果较为可信，根据工具使用情况推断模式
- 0.5-0.7：结果不确定，证据有限
- <0.5：跳过或标记为“需要更多证据”

## 实现说明

- LLM 使用 Read/Write 工具自行管理缓存
- 反思文件为 JSON 格式，包含会话元数据、阻碍和建议
- 分层汇总：会话 → 每周 → 每月摘要
- 可按时间或数量清理旧反思（可配置）
- 技能说明引导 LLM 完成整个工作流程

## 2026-10 修订：直接通过 SQLite 发现会话（议题 #1475）

上述通过 grep 检索日志发现会话及调用 `client.session.messages()` 的流程已被
取代：技能现在直接查询 `opencode.db`。OpenCode v2 宿主将
当前数据存储在 `session_v2`/`session_message` 中，v1 宿主则使用 `session`/`message`；
发现过程在 `sqlite_master` 中探测 `session_v2`，并整体选择对应的
一对表。查询通过临时脚本文件运行，以避免 Windows
PowerShell 引号处理破坏 SQL。第 4 节中所有项目合计最近 N 个会话的范围保持不变。

## 影响

- 无需修改代码，只需更新技能说明
- 所有 OMOS 持久化数据位于同一目录树中
- 反思在所有项目中均可使用（全局）
- LLM 管理文件 I/O、缓存和汇总
- 用户可以手动查看或删除反思
- 通过已存储的摘要，可以进行分层汇总（每周 / 每月）
- 如有需要，后续可以添加每个项目的会话数量上限

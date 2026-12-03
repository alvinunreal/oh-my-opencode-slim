# 维护者指南

本文档是 `oh-my-opencode-slim` 中议题分诊和轻量仓库维护的唯一事实来源。

## 目标

- 缺陷报告应提供足够信息以便处理，提交流程保持轻量。
- 支持问题转到 Telegram，不进入议题跟踪器。
- 维护者快速决策，并始终采用一致的标准。

## 各类事项的处理渠道

### GitHub Issues

议题用于：

- 缺陷报告
- 功能请求

### Telegram

Telegram 频道用于：

- 安装配置问题
- 故障排查求助
- 一般支持
- 开放式使用问题

如果某个议题实际是支持请求，请简短回复，并引导用户前往 [Telegram](https://t.me/boringdystopiadevelopment)。

## 议题表单

### 缺陷报告

缺陷报告应包含：

- 实际发生的情况
- 预期行为
- 复现步骤
- 相关配置
- OpenCode 版本
- `oh-my-opencode-slim` 版本
- 操作系统
- 相关日志、截图或补充背景（如适用）

目标是提供足以复现问题的信息，同时避免让表单变成繁琐的文书工作。

### 功能请求

功能请求应保持简洁，重点说明：

- 要解决的问题
- 希望做出的变更
- 可选的补充背景

### 社区预设提交

社区预设提交使用单独的表单（`preset_submission.yml`）。
提交时必须提供预设名称、GitHub 用户名、配置块、支持的提供商和
预期使用场景。添加 `community-preset` 标签，并在合并前检查内容是否清晰、
有效。

## 标签

标准标签分类定义见
[`docs/agents/triage-labels.md`](agents/triage-labels.md)。本节仅介绍
分诊流程。

## 分诊流程

需要安装 `mattpocock/skills` 中的 `triage` 技能。

**安装技能：** `npx skills add https://github.com/mattpocock/skills --skill triage`

该技能所需的标签映射已在
[`docs/agents/triage-labels.md`](agents/triage-labels.md) 中提供。本仓库**不**需要
运行 `/setup-matt-pocock-skills`。

按以下方式分流每个新议题：

1. **缺陷报告或功能请求？** → 运行 `/triage`。标准角色及其
   GitHub 标签映射见
   [`docs/agents/triage-labels.md`](agents/triage-labels.md)；角色模型和
   状态转换由该技能定义。
2. **支持请求？** → 简短回复，引导至 [Telegram](https://t.me/boringdystopiadevelopment)，必要时关闭议题。

**PR 作为独立的处理入口。** 外部 PR 只添加分类标签
（`bug`/`enhancement`），不进入分诊状态机。完整的 PR
分诊政策见
[`docs/agents/issue-tracker.md`](agents/issue-tracker.md)。

本指南仅介绍本仓库特有的分流规则。标签应用和状态转换由 `triage` 技能及
`triage-labels.md` 规定。

## 关闭政策

- 目前手动关闭议题。
- 不使用 stale-bot 自动化。
- 如果议题缺少继续处理所需的细节，请清晰、简短地请求补充信息。

## 拉取请求

PR 使用一条简短的提示：

> 改了什么，为什么需要这样改？

目标是表达清晰，同时避免增加流程负担。

## 后续变更

如果议题数量或维护者的工作量发生变化，本文档可补充：

- 更多标签
- 更严格的优先级规则
- 长期无活动议题的处理政策
- 贡献者工作流程指导

在此之前，保持这套机制精简。

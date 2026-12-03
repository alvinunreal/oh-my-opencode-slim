# 分诊标签映射

将**标准分诊角色**（由 `mattpocock/skills` 中的
`triage` 技能定义）映射到本仓库
议题跟踪器实际使用的 GitHub 标签字符串。技能使用标准角色名称；本文件负责
转换映射（“角色定义技能行为；字符串体现仓库政策”）。

> **另见：** [`docs/maintainers.md`](../maintainers.md)：分诊工作
> 流程（如何添加标签、何时关闭等）。

| `mattpocock/skills` 中的标签 | 本仓库跟踪器中的标签 | 含义 |
| ---------------------------- | -------------------- | ------- |
| `bug`                        | `bug`                | 存在功能故障 |
| `enhancement`                | `enhancement`        | 新功能或改进 |
| `needs-triage`               | *（无标签）*         | 需要维护者评估 |
| `needs-info`                 | `needs-info`         | 等待报告者补充信息 |
| `ready-for-agent`            | `good-to-code`       | 规格完整，可交由无人值守智能体执行 |
| `ready-for-human`            | `good-to-code`       | 需要人工实现 |
| `wontfix`                    | `wontfix`            | 不予处理 |

## 说明

- `needs-triage` 按设计**不设标签**：无标签的议题隐含处于
  `needs-triage` 状态。
- `ready-for-agent` 和 `ready-for-human` 均映射到 `good-to-code`。
  区别在于由谁实现：`ready-for-agent` 由智能体接手；
  `ready-for-human` 由人工实现。`status:in-review` 是独立的人工审查
  状态（用于代码已存在并等待审查的情况），不要将其用于
  尚待实现的议题。
- 以下仓库标签有意排除在分诊分类**之外**，
  不应由 `/triage` 添加：
  - `status:in-review`：人工审查状态（可叠加在 `good-to-code` 上）
  - `release`：发布管理
  - `Share Your Thoughts`：开放式社区反馈
  - `community-preset`：社区提交（通过 `preset_submission.yml` 表单添加）

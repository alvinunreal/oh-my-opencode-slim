# 议题跟踪器：GitHub

本仓库的议题和 PR 均在 GitHub 的议题系统中跟踪。所有操作都使用 `gh` CLI。项目仓库为 `alvinunreal/oh-my-opencode-slim`。

## 约定

- **创建议题**：`gh issue create --repo alvinunreal/oh-my-opencode-slim --title "..." --body "..."`。多行正文使用 heredoc。
- **阅读议题**：`gh issue view <number> --comments`，使用 `jq` 筛选评论，并同时获取标签。
- **列出议题**：`gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`，配合适当的 `--label` 和 `--state` 筛选条件。
- **评论议题**：`gh issue comment --repo alvinunreal/oh-my-opencode-slim <number> --body "..."`
- **添加 / 移除标签**：`gh issue edit --repo alvinunreal/oh-my-opencode-slim <number> --add-label "..."` / `--remove-label "..."`
- **关闭议题**：`gh issue close --repo alvinunreal/oh-my-opencode-slim <number> --comment "..."`

通过 `git remote -v` 推断仓库；在克隆副本中运行时，`gh` 会自动完成此操作。**写入操作（创建 / 打标签 / 评论 / 关闭）必须指向上游跟踪器：** 传入 `--repo alvinunreal/oh-my-opencode-slim`（或设置 `GH_REPO=alvinunreal/oh-my-opencode-slim`）。在 fork 的克隆副本中，不指定仓库的 `gh` 命令会修改你的 fork，而不是项目跟踪器。

## 维护者处理 PR 的规则

审查清理、缺陷修复和优化类 PR；对值得采纳的变更直接修正，
并在检查通过后合并。合并时感谢作者。新增功能的 PR，
包括同时包含功能和修复的 PR，添加 `feature` 标签并保持打开，
等待 Alvin 审查。根据行为和差异分类，不要只看标题。

## 将拉取请求作为分诊入口

**PR 可以作为请求入口。** 这是一个开源仓库；外部 PR 是附带代码的功能请求。它们进入分诊队列，**仅用于添加分类标签**，不进入完整的状态机。协作者正在进行的 PR 会由下述 `authorAssociation` 筛选规则排除。

**范围：仅添加分类标签。** 根据 PR 描述或关联议题，为外部 PR 添加 `bug` 或 `enhancement` 分类标签。它们**不**参与分诊状态转换，且在分诊过程中**绝不**自动关闭。

约束（依据理事会审查）：
- 在分类分诊时添加 `bug` 或 `enhancement`；新增功能还需添加 `feature`，供仓库所有者审查。不要添加状态标签（`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`）。
- 绝不要为 PR 添加 `good-to-code`，因为它们已经有代码，这个标签只会产生干扰。
- 绝不要在分诊过程中自动关闭外部 PR。是否关闭仍由审查流程或维护者决定。
- 根据 `authorAssociation` 筛选，不根据 PR 内容：保留 CONTRIBUTOR / FIRST_TIME_CONTRIBUTOR / FIRST_TIMER / MANNEQUIN / NONE（所有非协作者关系）；排除 OWNER / MEMBER / COLLABORATOR。
- PR 分诊不计入议题指标，不要将 PR 数量混入议题分诊报告。

启用 PR 分诊时，使用对应的 `gh pr` 命令处理标签：

- **阅读 PR**：`gh pr view --repo alvinunreal/oh-my-opencode-slim <number> --comments`，差异使用 `gh pr diff --repo alvinunreal/oh-my-opencode-slim <number>` 查看。
- **列出待分诊的外部 PR**：使用 `gh pr list --repo alvinunreal/oh-my-opencode-slim --state open --json number,title,body,labels,author,comments` 枚举打开的 PR，再对每个 PR 运行 `gh api repos/alvinunreal/oh-my-opencode-slim/pulls/<number> --jq '.author_association'`，只保留 `CONTRIBUTOR`、`FIRST_TIME_CONTRIBUTOR`、`FIRST_TIMER`、`MANNEQUIN` 或 `NONE`（排除 `OWNER`/`MEMBER`/`COLLABORATOR`）。
- **评论 / 打标签 / 关闭**：`gh pr comment --repo alvinunreal/oh-my-opencode-slim`、`gh pr edit --repo alvinunreal/oh-my-opencode-slim --add-label`/`--remove-label`、`gh pr close --repo alvinunreal/oh-my-opencode-slim`。

GitHub 的议题和 PR 共用同一编号空间，因此单独的 `#42` 可能指代两者中的任何一种；先用 `gh pr view --repo alvinunreal/oh-my-opencode-slim 42` 确认，失败时再用 `gh issue view 42`。

## 当技能要求“发布到议题跟踪器”时

创建一个 GitHub 议题。

## 当技能要求“获取相关工单”时

运行 `gh issue view <number> --comments`（如果是 PR，则运行 `gh pr view`）。

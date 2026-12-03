# ADR-003：将评估 CLI 合并为单一入口

**日期：** 2026-08-29
**状态：** Accepted；实现细节于 2026-10-21 修订
**决策者：** 用户 + 智能体

## 背景

评估 CLI 曾有四个独立入口，职责相互重叠：

- `eval.ts`（单套件运行器）
- `eval-all.ts`（多套件编排器，含评判、架构顾问和综合）
- `eval-diff.ts`（结果比较）
- `precheck.ts`（套件验证）

此外还提取了库模块 `run-eval-suite.ts`，让 `eval.ts` 和 `eval-all.ts` 共享“运行单个套件”的逻辑。

经过三次架构审查会话，评估子系统的模块得到了深化：逐用例执行、轮询引擎、评判、会话管理器、Git 生命周期和共享客户端类型均被提取到专用模块中。与此同时，CLI 层累积了过多层次。

## 决策动因

- **一个适配器 → 假想的扩展接点。** 删除 `eval.ts` 后，`run-eval-suite.ts` 只有一个调用方。只有一个调用方的模块只是在透传调用，并非值得保留的接点。
- **服务器生命周期只有一个调用方。** `server-lifecycle.ts` 共 55 行，仅由 `eval.ts` 导入。删除检验：删除它只需将逻辑移入 `eval.ts`，不会损失任何能力。
- **四个入口使用同一个运行时。** `eval.ts`、`eval-diff.ts`、`precheck.ts` 和 `collect.ts` 都导入同一套评估核心、解析参数，然后退出。它们的区别仅在于调用的模式。
- **基于标志分派更简单。** 在 `eval.ts` 中使用 `--diff`、`--precheck` 或 `--collect` 标志，即可替代三个独立文件，且不产生重复。

## 考虑过的方案

### 方案 1：单个文件，基于标志分派

将四个入口全部合并到 `eval.ts` 中，添加 `--diff`、`--precheck`、`--collect` 标志。文件会更大（541 行），但没有重复内容，每个模式都是一个提前退出的分支。

- **优点**：单一入口，无重复，无浅层模块，可删除 4 个文件
- **缺点**：文件更大，必须保持分支相互独立

### 方案 2：保留独立入口

保留 `eval.ts` 作为运行器，`eval-diff.ts` 用于差异比较，`precheck.ts` 用于验证，`collect.ts` 用于手动采集。保留 `run-eval-suite.ts` 作为共享库。

- **优点**：每个文件都很小，职责单一
- **缺点**：4 个文件各有 2-3 项导入，`run-eval-suite.ts` 只有一个调用方，`server-lifecycle.ts` 也只有一个调用方，各文件重复导入列表和 parseArgs

### 方案 3：库 + 薄 CLI 包装层

保留 `run-eval-suite.ts` 作为库，将每个 CLI 入口缩减为 10 行的导入与调用。

- **优点**：CLI 与库清晰分离
- **缺点**：`run-eval-suite.ts` 仍只有一个调用方（CLI），库只是在透传调用。`import.meta.main` 守卫已经让这个库本身具备 CLI 入口的能力。

## 决策

合并为**单个文件，基于标志分派**（方案 1）。

## 理由

1. **删除检验。** `run-eval-suite.ts` 通过了并入 `eval.ts` 的删除检验，其逻辑集中到唯一的调用方中。`server-lifecycle.ts` 也通过了同样的检验。这两个文件均已删除。
2. **不会牺牲测试。** 运行器逻辑通过 `src/evals/` 测试。CLI 层只是包在库调用外面的薄层，单独测试没有价值。
3. **基于标志分派已有验证。** `--suite`、`--smoke`、`--judge`、`--outputs-file` 已可正常工作。添加 `--diff`、`--precheck`、`--collect` 沿用同一模式。
4. **未来添加模式不增加架构成本。** 添加 `--watch`、`--ci` 或 `--json`，只需在 parseArgs 中增加一个选项，再增加一个提前退出的分支。

## 影响

### 正面影响

- 单一 `eval.ts` 入口。所有模式都可以通过 `bun run eval` 运行。
- 删除 4 个文件：`eval-diff.ts`、`precheck.ts`、`run-eval-suite.ts`、`server-lifecycle.ts`
- 不再重复导入列表和 parseArgs 代码块
- 服务器生命周期逻辑仅在 eval.ts 内部使用，不再导出

### 负面影响

- `eval.ts` 共 541 行。如此大的单文件可能诱使后续作者加入无关逻辑。
- 缓解方式：文件在结构上是一个分派器，每个模式都是独立的提前退出代码块。模式之间不共享可变状态。

### 风险

- `--collect` 模式内联了交互式 stdin 读取逻辑。如果该模式明显扩大，就应将其提取。目前为 64 行，删除检验仍表明“保持现状”。
- 缓解方式很简单：交互式采集逻辑超过约 100 行时再提取。

## 实现说明

当前实现保留了一个基于标志的 CLI 入口，但提取了
`eval-server.ts`，以便独立测试 URL 和所有权行为。明确指定的
`OPENCODE_URL` 目标只允许连接；不会终止任何不属于本工具的监听进程。
在线命令需要兼容的 v1 端点或 `OPENCODE_V1_EXECUTABLE`；
绝不自动选择未明确指定版本的系统 `opencode`，因为它可能是 v2。
`suite-runner.ts` 负责验证、采集与评分以及工作树恢复；
`results.ts` 负责结果查找。下述历史文件数量及私有
`startServe`/`stopServe` 的描述针对最初的合并，
并非当前模块结构。参见 `src/evals/README.md` 和 `docs/evals.md`。

- `startServe`/`stopServe` 位于 `src/cli/eval-server.ts` 中，不从 `eval.ts` 导出。
- `--diff` 使用运行器中的 `loadLatestResultPath` + `loadAllResults` 读取结果文件。
- `--precheck` 根据 `EvalSuiteSchema` 验证所有套件，然后退出。
- `--collect` 交互式读取 stdin 并写入输出 JSON，然后退出。
- `--diff` 和 `--collect` 必须指定 `--suite`；`--precheck` 和默认运行模式则可选。

## 相关决策

- ADR-001：会话反思模式，与本决策无关，位于同一 docs/adr 目录
- 评估架构深化（无 ADR）：轮询引擎、逐用例逻辑提取、评判模块、session-manager、eval-client、withTimeout 工具函数

## 参考资料

- `src/cli/eval.ts`：合并后的入口
- `src/evals/`：所有运行器与断言模块

# 变异测试

前台回退的变异测试门禁检查测试能否检测出
重试去重逻辑的变化。它使用 [Stryker](https://stryker-mutator.io/)。

## 工具链

- `tools/mutation/` 将工具链锁定在运行器旁：
  `@stryker-mutator/core` 10.0.0、
  [`@hughescr/stryker-bun-runner`](https://github.com/hughescr/stryker-bun-runner) 1.6.0，
  以及 `typescript` 7.0，与仓库使用的版本相同。根目录的 `bun.lock` 和
  仓库的 `typescript: 7.0` 均不会被修改。扫描使用
  `coverageAnalysis: 'perTest'`，因此每个变异体都会关联到
  覆盖它的测试。
- Stryker 核心的 tsconfig 预处理器会调用 `ts.parseConfigFileTextToJson`，
  该函数已在 TypeScript 7 中移除（调用时会报错
  `TypeError: ts.parseConfigFileTextToJson is not a function`）。它仅用于
  重写跨越沙箱边界的 `extends`/`references` 路径，而
  本项目的 `tsconfig.json` 中没有这类路径，因此 `stryker.foreground-fallback.conf.mjs` 将
  `tsconfigFile` 指向一个非文件目标，使这套处理逻辑不会运行。Bun
  运行器的 `typescript: '<7'` 对等依赖约束针对的是其未启用的
  `checkers: ['typescript']` 钩子（此处未启用；该钩子不可用时会输出一行日志
  并降级）。
- **如果向 `tsconfig.json` 添加 `extends` 或 `references`：** 请在
  `stryker.foreground-fallback.conf.mjs` 中将 `tsconfigFile` 重新指向该文件。只有在不需要
  重写 tsconfig 时，才能跳过 TypeScript 7 的这项处理；而要执行重写，
  则需要 Stryker 上游提供针对 TypeScript 7 的修复。
- 要求 Bun >= 1.4.0（运行器拒绝更旧版本）和 Node >= 22
  （`@stryker-mutator/core` 的引擎要求）。仓库在 `packageManager` 中锁定的版本
  （`bun@1.3.14`）低于此下限，因此请使用更新版本的 Bun 运行扫描。
- `bunfig.toml` 的 `[test].preload` 中使用字面路径
  `./node_modules/@opentui/solid/scripts/preload.js`，因为 Bun
  测试运行器的 bunfig 清理逻辑会相对于
  项目根目录解析每个 preload 条目，将 `@opentui/solid/preload` 导出转换为
  Stryker 沙箱内不存在的路径。请保留该字面路径；它正是
  该导出的 `bun` 条件当前加载的文件。

## 运行扫描

```sh
bun run mutation
```

CI 通过 `bun run mutation:foreground-fallback` 运行相同的扫描。扫描目标为
`dedup.ts`，并要求该文件中存在变异体。变异得分必须达到 80%。

JSON 报告生成在 `reports/mutation/mutation.json`（`reports/` 已被
Git 忽略）。不要将扫描输出纳入提交。

## 解读结果

| 状态 | 含义 |
|---|---|
| `Killed` | 已杀灭：某个测试在变异体下失败。`testFiles` 将 `killedBy` ID 映射到测试名称。 |
| `Survived` | 所有覆盖该变异体的测试均通过：没有测试能识别此变异。 |
| `NoCoverage` | 无覆盖：没有测试执行到变异后的代码。这属于覆盖缺口，不算已杀灭，也绝不能报告为幸存。 |
| `Timeout` | 变异体导致某个覆盖它的测试挂起；计为已检测到，但必须注明超时。 |

锁定变异体的测试使用 `contract:` 标题前缀，因此
`bun test -t contract` 可以选出变异锁定测试子集。

## 变异测试清理 PR 的证据标准

1. 基线通过：目标测试文件通过，并且在做出任何变更前，
   `bun tools/mutation/node_modules/@stryker-mutator/core/bin/stryker.js run
   --dryRunOnly` 成功。绝不要使用 `bunx stryker`：不带作用域的
   `stryker` 包是一个无关且已停止维护的 v0 项目。
2. 至少杀灭一个已知变异体，并通过
   `killedBy` ID 将其关联到具名测试。
3. 将未覆盖的变异体报告为 `NoCoverage`，绝不并入 `Survived`。
4. 可重复性：两次基线扫描中，具有同一稳定标识的变异体必须得到相同状态
   （标识应包含变异体完整的起止范围；
   多个变异体可能具有相同的起始位置）。

报告状态变化时，应逐个列出已杀灭的变异体（行号、算子、替换内容和
将其杀灭的断言），不能只报告总数。对于预期会幸存的变异体，应结合调用处
给出等价性证明；仅有 Stryker 状态不足以说明
处置结论。

## 幸存变异体台账：foreground-fallback（#1850）

保留目标的结果：

| 文件：范围 | 变异体 | 结果 | 杀灭测试 / 证据 |
| --- | --- | --- | --- |
| `dedup.ts:2:7-2:32` | `typeof value === 'number'` → `true` | Equivalent (not killed) | 在该变异体下，对于任意输入，分支结果都与原实现相同：`Number.isInteger` 已经拒绝所有非数值，因此这项类型检查不会改变整个条件的结果。该类型守卫仍不能删除，因为 `value` 的类型是 `unknown`，需要它来收窄类型；这也解释了为什么没有测试能观察到差异。 |
| `dedup.ts:5:7-5:32` | 字符串类型守卫 → `true` | Killed | `contract: non-string values that stringify to a status are rejected`（`index.property.test.ts`）。 |

范围是扫描时的快照。变异测试门禁的目标检查会根据
当次运行的报告验证每一行。

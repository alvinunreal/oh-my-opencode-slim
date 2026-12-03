<a id="cache-verification"></a>

# 缓存验证

本项目有四个互补层次。它们回答不同的问题，不应混为一谈。

- **持续缓存安全测试**随 `bun test` 运行（因此也会在 CI 中运行），直接针对钩子流水线
  强制检查载荷不变量。这是防止缓存回归的第一道防线。
- **确定性载荷验证**证明，在受控的本地捕获服务器环境中，此插件能够生成稳定的提供商载荷。
  它不测量提供商缓存。
- **在线缓存基准测试**记录已运行、连接模型提供商的 OpenCode 服务器返回的遥测数据。
  它需要主动启用，且与提供商有关，适合比较明确受控的实验组；它不是 CI 检查，也不提供
  通用的缓存保证。
- **运行时缓存监控**在真实会话期间观察提供商报告的缓存遥测，在出现缓存失效特征时
  记录警告。
- **在线缓存冒烟检查**（`bun run cache:smoke`）是单命令运行探针：使用常规配置、认证和
  插件启动真实的 `opencode serve`，运行简短的脚本化对话，并报告每个请求的提供商
  缓存遥测和判定结果。

<a id="continuous-cache-safety-tests-ci"></a>

## 持续缓存安全测试（CI）

提供商提示词缓存会对渲染后的请求执行精确的字节前缀匹配。
这些测试套件不枚举已知正确的载荷形态，而是断言每次变换都必须维持的属性，
因此也能捕获此前从未出现过的错误：

- `src/hooks/cache-safety.property.test.ts` — 通过真实变换流水线重新渲染不断增长的
  对话（对应 `src/index.ts` 中的组合方式），断言各轮之间的字节前缀稳定性、易变内容
  仅存在于带标记的末尾消息中、挂钟时间或随机性变化下的确定性，以及专业智能体载荷的
  原样传递。如果 `src/index.ts` 新增、移除或重排变换步骤，而测试套件没有同步更新，
  漂移守卫就会失败。
- `src/hooks/cache-payload.snapshot.test.ts` — 为插件注入的每种提示词内容保留基准快照
  （阶段提醒、编排器系统提示词、规范化的变换后载荷）。失败意味着该改动会使现有会话的
  提供商缓存失效一次；请有意使用 `bun test --update-snapshots` 更新快照，
  让 PR 差异记录这一影响。
- `src/cache-safety-tripwire.test.ts` — 扫描提示词组装目录，查找有充分理由的允许列表
  之外的易变输入模式（`Date.now`、`new Date`、`Math.random`、`randomUUID`、
  `performance.now`）。
- `src/v2/setup-command.test.ts` — 通过 V2 上下文桥接层，在完成通知和工具结果续接
  过程中运行检查点流水线，断言作业看板的字节绝不进入载荷（问题 #1647），且先前内容
  逐字节保持不变。真实工具调用批次还会验证调用始终与其结果相连，不被拆开。

所有钩子注入都必须经过 `src/hooks/cache-safe-injection.ts`；编写规则见 `AGENTS.md`
中的“提示词缓存安全”一节。

访谈历史折叠是有意且受门禁控制的改写：它只在有活跃访谈的会话中运行，将初始规格折叠一次，
每次访谈会有意产生一次缓存未命中。缓存安全测试框架覆盖其组合方式，属性测试套件的漂移守卫
锁定该门禁调用。

<a id="live-cache-smoke-bun-run-cachesmoke"></a>

## 在线缓存冒烟检查（`bun run cache:smoke`）

只需少量真实请求，就能回答“我的环境现在能正常使用提供商提示词缓存吗？”。
它启动独立的 `opencode serve`（沿用全局配置、认证和插件），在新会话中运行脚本化场景，
再从已存储的助手消息中读取 `tokens.cache.read/write`，包括委派场景创建的子智能体子会话。

每个场景都用于触发特定的插件载荷机制：

| 场景 | 触发内容 | 默认启用情况 |
|---|---|---|
| `plain` | 阶段提醒、技能过滤器、系统变换 | ✅ |
| `tools` | 工具结果在多个步骤中增长 | ✅ |
| `nudge` | 直接读取文件、后续轮次中的阶段提醒 | extensive |
| `todos` | todowrite 反复变化（跨轮次创建、更新、完成） | extensive |
| `long` | 在六轮历史中滑动的缓存断点 | extensive |
| `board` | 跨轮次的后台作业活动：不注入看板，仅发送完成通知 | extensive |
| `board-churn` | 多轮作业反复变化；载荷绝不能出现看板字节 | extensive |
| `running-lane` | 连续请求中，历史中部仍在运行的任务 tool_result（PR #871） | extensive |
| `agents` | 重复委派、任务会话复用、子智能体缓存 | extensive |

```bash
bun run cache:smoke                          # plain + tools (fast, cheap)
bun run cache:smoke -- --scenario extensive  # full matrix, several minutes
bun run cache:smoke -- --scenario board,agents
bun run cache:smoke -- --provider anthropic --model claude-sonnet-5
bun run cache:smoke -- --server http://127.0.0.1:4096   # reuse a running server
```

可检测两种失败特征，另有一种无法判定的情况：

- 当请求不是该会话的首个请求、输入 ≥4096 个词元（高于所有提供商的最小可缓存前缀），
  且读取的缓存词元数为零时，将其标为**可疑**。这就是缓存失效特征。
- 当 `cache-read` 连续 3 次以上请求保持在同一个非零值，同时未缓存输入累计达到
  ≥6144 个词元时，将会话标为**平台期**。这就是问题 #874 的特征：虽然读取量始终不为零，
  但可复用前缀已停止增长。

退出码：`0` 表示缓存正常，`1` 表示检测到失效或平台期，`2` 表示无法判定
（提供商未报告缓存遥测），`3` 表示环境配置错误。仅报告读取遥测的提供商
（OpenAI 风格的 `cached_tokens`）会显示 `cache-write 0`，这是正常情况，不属于失败。

<a id="runtime-cache-monitoring"></a>

## 运行时缓存监控

`src/hooks/cache-monitor/` 观察 `message.updated` 事件，以及提供商报告的
`tokens.cache.read` / `tokens.cache.write` 计数器。它记录三类警告
（仅观察，写入插件日志）：

- `possible prompt-cache bust` — 先前命中过缓存的会话，在较大请求中报告的缓存读取
  词元数为零（每段连续失效只警告一次）。这是会话中途提示词前缀发生变化的特征。
- `never hit the provider cache` — 会话从第一轮开始，每个较大请求报告的缓存词元数
  都为零，并同时超过连续请求次数阈值和未缓存输入累计阈值（每个会话只警告一次）。
  这是前缀在*每个*请求中都会变化的特征，也是 v2.2.5 检查点看板回归在实际使用中的表现。
  OpenCode 会将缺失的提供商遥测统一归为零，因此无法与不提供缓存的提供商区分；
  阈值和保留余地的措辞可防止这种歧义造成噪声，而不提供缓存的提供商上的小型会话不会触发警告。
- `cache-read plateau` — 读取量连续 4 次以上请求保持在同一个非零值，同时未缓存输入
  累计达到 ≥50K 个词元（每个平台期只警告一次；读取值变化后重新布防）。
  这是问题 #874 的特征：虽然读取量始终不为零，但可复用前缀已停止增长。

更换智能体、模型或提供商后，监控器会针对新配置下的首个请求重新布防：
每种配置渲染出的提示词前缀不同，因此冷缓存符合预期，不属于回归。
v2 已完成步骤的遥测不含智能体或模型身份，因此在新配置下开始一个步骤时会清除基线
（一个会话一次只运行一个步骤）。模型变体不在跟踪范围内，因为 OpenCode 将提示词缓存
设置保留在模型级别。

这是实际使用中的安全网，用于发现离线测试无法模拟的提供商侧行为。

<a id="prerequisites"></a>

## 前置条件

运行以下任一检查前，请先安装依赖并构建本地插件：

```bash
bun install
bun run build
```

确定性测试框架要求提前单独准备**严格为** `opencode-ai@1.18.2` 的宿主，
并提供其绝对路径。它有意不自行安装宿主二进制文件或依赖。

<a id="offline-deterministic-payload-verification"></a>

## 离线确定性载荷验证

使用预先准备的宿主二进制文件运行测试框架：

```bash
OPENCODE_BIN=/absolute/path/to/node_modules/.bin/opencode \
  bun run verify:cache-stability
```

脚本会拒绝缺失、非绝对路径、路径不存在或版本不是 `1.18.2` 的 `OPENCODE_BIN`。
它使用构建后的本地插件和本地捕获提供商，禁用 Bun 自动安装，不发起外部提供商请求，
也不进行依赖解析网络调用。

它会断言请求形态的确定性，包括：

- 主智能体或编排器的模型请求恰好有四个；
- 这些请求中的系统、工具和选项投影保持稳定；
- 对话输入和历史变换后的用户提示词只追加，且前缀稳定；
- 整个会话视图中恰好只有一个阶段提醒，锚定在第一条符合条件的用户投影上，后续符合条件的
  投影不再携带提醒（这取代了 PR #790 的逐消息形式），系统指令中也没有提醒标记；
- `read` 和 `todowrite` 可用，且对话记录包含其执行结果。

通过此检查表明，载荷在该测试夹具下保持稳定。它不能证明任何外部模型提供商接收或复用了
缓存前缀。

<a id="opt-in-live-cache-benchmark"></a>

## 按需启用在线缓存基准测试

运行器直接与现有 OpenCode HTTP 服务器通信。它不启动服务器、不加载凭据，也不使用 SDK。
必需的 CLI 调用约定如下：

```bash
bun scripts/benchmark-opencode-cache.ts \
  --server http://127.0.0.1:4096 \
  --provider PROVIDER_ID \
  --model MODEL_ID \
  --runs N \
  --output /safe/output.json \
  --arm ARM_ID \
  --plugin-build BUILD_ID
```

`--server`、`--provider`、`--model`、`--runs`、`--output`、`--arm` 和
`--plugin-build` 为必填项。不会造成破坏的计时与重试参数有默认值：
`--timeout-ms`（120000）、`--retries`（2）和 `--retry-delay-ms`（500）。
只有已运行的服务器需要 HTTP 请求头时，才使用可重复传入的 `--header NAME:VALUE`；
请求头不会持久化。`--overwrite` 允许覆盖现有输出文件。

每个新会话都指定 `orchestrator` 和所请求的提供商与模型。固定流程要求完成
`Read(package.json)`、一次完整的 `TodoWrite`、最终回答，以及用户的第二次追问。
运行器在发送提示词前确保 SSE 事件覆盖，删除所有创建的会话，并记录剔除的样本，不重新采样。
重试、压缩、路由不匹配、轨迹不完整、流覆盖失败，以及助手或提供商错误，都会使会话失效。

<a id="zen-free-example"></a>

### Zen 免费路由示例

对于 OpenCode Zen 免费路由，使用提供商 `opencode` 和模型
`nemotron-3.5-lightning-free`（或通过 `opencode models` 查看当前免费模型）。
将凭据保存在仓库之外，放入独立服务器进程的环境中。在独立的 OpenCode 配置中显式指定模型，
并禁用标题生成，防止它额外发出的小模型请求干扰本次运行：

```json
{
  "default_agent": "orchestrator",
  "model": "opencode/nemotron-3.5-lightning-free",
  "small_model": "opencode/nemotron-3.5-lightning-free",
  "agent": {
    "orchestrator": { "model": "opencode/nemotron-3.5-lightning-free" },
    "title": { "disable": true }
  }
}
```

独立服务器运行后，在线调用示例如下：

```bash
bun scripts/benchmark-opencode-cache.ts \
  --server http://127.0.0.1:4096 \
  --provider opencode \
  --model nemotron-3.5-lightning-free \
  --runs 12 \
  --arm current \
  --plugin-build "$(git rev-parse HEAD)" \
  --output /tmp/opencode-zen-nemotron-current.json
```

<a id="report-interpretation"></a>

## 报告解读

JSON 报告有意进行了脱敏。它不包含提示词与响应文本、请求体、工具输入与输出、工作区路径、
请求头、一次性随机值和原始事件属性。它保留规范化的路由、工具状态、可安全记录的助手与
提供商错误码分类、缓存词元遥测、计时观测、剔除原因和比较元数据。

如果提供商未报告缓存字段，请求观测会将其保留为 `null`；`null` 不代表缓存未命中。
`totalInput` 只有能通过 `input + cacheRead + cacheWrite` 重建时才有定义。
每个合格会话的第一个请求会作为原始预热数据保留，但不计入汇总的缓存与计时指标。

主要指标区块包含以下指标按会话聚类、自助法计算的 95% 置信区间：排除预热后的零缓存未命中率、
缓存覆盖率、提示词循环 TTFT p50 和提示词循环延迟 p50。提示词循环计时以每个提交的用户轮次
作为一次观测，不会按提供商步骤重复统计。只有提供商报告了足够的遥测数据以供计算时，
`eligiblePrefixCoverage` 才有意义；否则应视为不可用。

<a id="methodology-and-limits"></a>

## 方法与限制

每个实验组都应使用相同的 OpenCode 宿主版本、工作区夹具、提供商配置、智能体与模型路由，
以及运行器修订版本。以等同方式构建或打包各实验组插件，为每组运行一次单会话的干净预检，
再分别运行基线组和当前组。比较生成的脱敏报告；不要在一个服务器中混用实验组，
也不要悄悄替换被剔除的会话。

这不是 CI。提供商缓存语义、免费路由策略、缓存 TTL、容量、模型修订版本、使用权限和路由
都可能独立于本仓库发生变化。在线结果只是其记录环境中的证据，不能作为普遍适用的性能结论。

<a id="observed-784-controlled-zen-hy3-result"></a>

## #784 中观测到的 Zen HY3 受控实验结果

以下是**特定环境下**的受控观测，不构成保证。它所使用路由中的 `hy3-free` 模型此后已从
Zen 免费层退役；上面的示例命令使用当前免费模型。该实验使用独立的 OpenCode `1.18.2`
宿主、所有智能体均使用免费模型的配置、禁用标题生成、`opencode/hy3-free` 路由、
固定工具轨迹，并为每个实验组运行 12 个独立的合格会话。

| 指标 | 基线 `67e2a556` | 当前 `08e9fa5` |
| --- | ---: | ---: |
| 合格 / 被剔除的会话数 | 12 / 0 | 12 / 0 |
| 排除预热后的请求观测数 | 24 | 24 |
| 零缓存未命中率（95% 置信区间） | 1.000 [1.000, 1.000] | 0.000 [0.000, 0.000] |
| 缓存覆盖率（95% 置信区间） | 0.000 [0.000, 0.000] | 0.941345 [0.940887, 0.942179] |
| 合格前缀覆盖率中位数 | 0.000000 | 0.903893 |
| 缓存读取 / 写入词元数 | 0 / 0 | 397760 / 0 |
| 提示词循环 TTFT p50 ms（95% 置信区间） | 2915.24 [2883.83, 2983.40] | 2115.54 [2033.55, 2326.98] |
| 提示词循环延迟 p50 ms（95% 置信区间） | 3216.77 [3072.35, 3255.93] | 2267.81 [2248.48, 3012.78] |

每个合格会话都完成了 `read` 和 `todowrite`；观测到的路由为
`orchestrator` / `opencode` / `hy3-free`（现已退役；当前在线模型为
`nemotron-3.5-lightning-free`）。在其他提供商账户、宿主、模型修订版本或缓存策略下
得出结论前，请重复这一受控流程。

<a id="observed-openai-manual-verification"></a>

## 观测到的 OpenAI 手动验证结果

这个单会话手动冒烟检查结果**不是**基线比较。它使用独立宿主、已有的本地 OpenAI 认证、
当前插件构建，以及 `openai/gpt-5.6-terra-fast`。

| 指标 | 观测值 |
| --- | ---: |
| 合格会话数 | 1 |
| 预热后的缓存读取词元数 | 12288, 13824, 14336 |
| 排除预热后的缓存覆盖率 | 93.33% |
| 合格前缀覆盖率 | 85.64% |
| 第二轮提示词循环 TTFT | 1983.02 ms |
| 第二轮提示词循环延迟 | 2278.46 ms |

要求的 `read` 和 `todowrite` 轨迹已完成，未发生助手或提供商错误。
在对整个提供商作出性能结论前，请重复受控的基线组与当前组比较。

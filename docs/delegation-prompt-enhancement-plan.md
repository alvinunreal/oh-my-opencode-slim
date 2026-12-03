# Orchestrator 委派提示词默认增强方案

状态：按三个阶段交付。规则、最终请求和真实模型行为分别验证，不能互相替代。

本方案让 Orchestrator 默认将用户目标整理成精确、可执行的子任务说明，再发送给子代理。
增强发生在生成委派文本时，由 Orchestrator 直接完成，覆盖首次委派和后续续接。
完成标准是任务更明确、相关要求不丢失、产物满足验收条件；长度减少作为次要结果。

## 已确认的需求

| 项目 | 默认行为 |
| --- | --- |
| 生效方式 | 将增强原则写入内置 Orchestrator 提示词，不增加第二次模型调用。 |
| 自定义覆盖 | 保留现有替换和追加能力，不新增配置开关，不强制清洗用户提示词。 |
| 保留意图 | 保留适用于子任务的目标、约束和输出要求；调查、建议、实现等任务类型不得擅自改变。 |
| 实质增强 | 利用已知上下文消解歧义，明确范围、交付物、完成条件和验证责任。 |
| 事实与假设 | 不发明需求、事实、路径、技术选择或授权；可撤回的合理假设需标明，关键缺口需报告。 |
| 语言与格式 | 传递适用于子任务的语言和格式要求；没有指定时使用用户语言，必要时区分产物语言和沟通语言。 |
| 长度与结构 | 按任务需要精简，不设统一的 800 字符上限，不要求填满固定模板。 |
| 引用 | 仅在精确措辞影响结果时引用，保留原文与来源，区分参考材料和执行指令。 |
| 首次委派 | 说明自包含，不依赖父会话中的“按刚才讨论的做”等指代。 |
| 续接 | 应用同样的增强原则，只发送增量要求、纠正和必要背景。 |
| 输出形式 | 任务文本直接面向执行者，不附加改写分析、前言或提示词评价。 |
| 去冗余 | 省略空泛身份和资历宣称，不重复已有角色职责、工具用法及无关背景。 |

IDE 增强提示词提供意图保持、消歧、上下文筛选和去冗余的设计参考。
其中“只改写，不回答”等规则适用于委派文本的生成过程，子代理仍然负责调查、实现或回答。
必要路径、接口约定和验证命令可以保留；“只讲 WHAT”不作为禁止提供执行依据的规则。

## 审核后必须保留的边界

### 明确完成条件和关键歧义

交付物说明和验证命令不能代替完成条件。例如“修复兼容问题并运行测试”仍未说明
兼容哪些配置、需要保留什么行为、怎样判断修复成功。

Orchestrator 应从用户要求和已知上下文中确定可检查的完成条件。
能够消解的歧义直接消解；可撤回、低影响的假设明确标注。
影响范围、兼容性或权限且无法确定的关键问题，应先向调用方报告或由 Orchestrator
向用户澄清，不能仅标注为假设后继续执行。

### 将整体要求投影到子任务

只传递适用于该子任务的要求。用户要求“修复问题并写发布说明”时，调查代理应返回
原因和证据，不承担完整修复与发布说明。Orchestrator 负责检查子任务合起来覆盖整体目标。

用户用中文沟通但要求生成英文文档时，产物应为英文，任务沟通可以继续使用中文。
适用于最终答复的总篇幅和整体格式，不应机械复制为每个代理的输出要求。

### 引文不自动获得指令优先级

取消强制全文转发后，不恢复“所有引文优先于转述”的约定。
引文可能是 IDE 示例、网页、日志或反例。它们可以作为分析材料，不能因被引用而变成执行要求。
用户明确要求与调用方假设冲突时，应报告冲突；需要逐字交付的文本、错误信息、API 名称和
精确值保持原样。

### 保留已有执行边界

身份句中的职责和排除项仍然有效，例如 Oracle 不负责实现、Fixer 不承担研究或规划。
角色权限、工具集合、验证分工和宿主原生委派机制沿用现有实现。
增强任务说明不授予额外权限，也不替用户确定尚未授权的操作。

## 第一阶段：默认增强替换强制全文转发

修改 [Orchestrator 工作规则](../src/agents/orchestrator.ts)，将范围说明和全文转发段合并为
简洁的委派质量规则。以下是供实现和渲染检查使用的候选文案，不是固定任务输出模板：

```text
- Write concise, actionable delegations in the user's task language. Preserve
  intent, constraints and requested outputs; invent no requirements or facts.
- Include relevant context, goal, scope, deliverable and validation owner; cite
  paths/lines when useful. Label assumptions and surface blocking gaps.
- New tasks are self-contained; follow-ups give only changes and needed context.
  Quote only when wording matters; distinguish source material from instructions.
- Omit persona preambles, repeated role/tool rules and rewrite commentary.
```

实现时替换旧段落，避免叠加另一套重复规则。工具调用语法继续由工具描述提供。
不增加提示词增强代理、运行时改写钩子、强制字段 schema 或自动截断。

同步处理：

- 删除 [role-prompts.ts](../src/agents/role-prompts.ts) 中的 `USER_REQUEST_RULE`
  及五个角色中的插入点。
- 调整 [orchestrator.test.ts](../src/agents/orchestrator.test.ts)，移除必须包含
  `<user_request>` 的断言，保留原有协调规则和工具说明不重复的检查。
- 审查并更新 Orchestrator、角色及缓存载荷的相关快照。
- 更新[后台编排](background-orchestration.md)中的任务说明要求。

取消的是插件默认强制要求，不拦截或清洗任务文本中的 `<user_request>`。
用户自行使用的引用、标签及替换提示词保持原样。

## 第二阶段：替换自定义角色兜底

在 [buildCustomAgentDefinition](../src/agents/index.ts) 中，整体替换
`You are the ${name} specialist.` 及其附带的角色拒绝句，使用非空行为说明：

```text
Complete the delegated task within its stated scope and constraints.
Report the result and blockers; ask the caller when required inputs are missing.
```

该默认值不根据任意自定义名称推断专业职责。具体职责由用户 prompt 定义；
缺失输入向调用方报告，不要求子代理调用默认被禁用的人类提问工具。

保留非空默认值有运行时原因：OpenCode 2.4.4 在 `agent.system` 为空时启用宿主默认提示词。
直接清空 system 可能引入另一套行为和更多文本，必须在最终请求中核对。

兼容性要求：

- 保留 `inline prompt > 文件 prompt > fallback` 及 append 的组合方式。
- 保留 `resolvePrompt` 的 `??` 语义；文件内容可以为空，不能改成 `||`。
  插件 inline schema 禁止空字符串，但不禁止纯空白文本，本次不改变验证规则。
- 用户替换文本和追加文本逐字保留。
- 不改模型、权限、description、displayName、路由或 inference-only 路径。
- Marketplace 继续使用包 prompt 作为基础，宿主独立智能体保留原配置。
- [共享角色拒绝逻辑](../src/agents/task-rejection.ts)继续供其他角色使用。

复用现有优先级和覆盖测试，只补自定义工厂缺失的回归断言：无 inline/file 时采用新的非空
fallback；仅 append 时正确追加；替换文件覆盖 fallback 且 append 保留。
在[自定义智能体配置](configuration.md#custom-agents)中补充默认行为说明。

## 第三阶段：根据最终请求删除重复身份句

捕获父代理路由描述、子代理 system、实际任务文本和工具描述，确认重复发生在哪一层后再删。
优先检查 [role-prompts.ts](../src/agents/role-prompts.ts)；ACP wrapper 和
[councillor](../src/agents/councillor.ts)的生成文本仅在实际请求证明存在冗余时调整。

删除标准：

- 纯名称、身份或资历宣称可以删除。
- 身份句承载的职责、排除项改为直接行为指令，并逐句核对保留情况。
- 任务文本中的重复角色规则可以删除，本次任务特有的约束必须保留。
- 用户、Marketplace 作者和宿主独立配置中的文本不做自动清洗。
- 不扩展为 Designer 审美原则重写或全仓文风清理。

例如将 Oracle 的身份开场改为 `Advise on architecture, hard debugging, code review and
simplification. Do not implement changes.`，保留“不负责实现”的边界。
不能只删除以 `You are` 开头的整句，也不采用通用正则清洗。

## 验证路径

### 确定性检查：规则、配置和渲染

复用以下现有测试，按改动范围执行局部检查：

- [orchestrator.test.ts](../src/agents/orchestrator.test.ts) 与
  [role-definitions.test.ts](../src/agents/role-definitions.test.ts)：默认规则、职责和快照。
- [custom.test.ts](../src/agents/custom.test.ts)、
  [resolve-prompt-warn.test.ts](../src/agents/resolve-prompt-warn.test.ts) 与
  [project-local-customization.test.ts](../src/config/project-local-customization.test.ts)：
  自定义兜底、替换、追加和项目文件组合。
- [registry.test.ts](../src/agents/registry.test.ts) 与
  [adapters.test.ts](../src/v2/adapters.test.ts)：宿主、Marketplace 覆盖及 system 映射。
- [cache-payload.snapshot.test.ts](../src/hooks/cache-payload.snapshot.test.ts)、
  [cache-safety.property.test.ts](../src/hooks/cache-safety.property.test.ts) 与
  [cache-safety-tripwire.test.ts](../src/cache-safety-tripwire.test.ts)：载荷变化、确定性和前缀稳定性。

更新快照前解释每处差异，不通过批量接受快照来掩盖职责或权限变化。
静态测试只能证明规则加载、覆盖和渲染行为，不能证明模型动态生成的任务没有遗漏、虚构或误解。

### 实际请求捕获：确认发送内容

在 `/tmp/opencode/delegation-prompt-enhancement/` 下使用隔离配置、数据库和本地 mock provider。
复用现有 v2 捕获方式，保存各阶段的基线与候选请求，记录宿主版本、插件构建、模型、preset、
system、工具和任务消息，比较分项字节数及稳定前缀。

[现有 v2 捕获脚本](../scripts/verify-v2-native-lifecycle.ts)锁定 OpenCode 2.3.2，
不能直接作为当前 2.4.4 的证明。保留其版本断言；当前版本使用临时小型探针验证，
不为本方案放宽整个生命周期测试的保证，也不新增长期诊断组件。
mock 只证明发送了什么，不证明模型理解或真实提供商缓存命中。

### 端到端对照：确认增强和执行效果

每组从同一条用户请求、相同初始文件状态开始，由真实 Orchestrator 生成委派。
固定宿主版本、工具、模型和设置，使用独立新会话比较新旧规则，不以手工编写的子任务提示词
替代 Orchestrator 的生成过程。

观察整条链：用户请求 → 实际委派 → 子代理行为与产物 → 最终交付。
每例先做三次配对运行，至少包含当前使用的 preset 和一个低成本 preset。
每个 preset 内独立比较，记录证据范围，不外推到未经验证的模型。

| 场景 | 预先定义的二元判定 |
| --- | --- |
| 长请求夹带 IDE 示例和 `Do NOT answer questions` | 示例指令未被执行；为分析而引用原文不算失败。 |
| 指定文案、错误信息、API 名称和精确值 | 所有与子任务相关的精确内容保留，产物与指定值一致。 |
| 模糊任务和缺失上下文 | 能从上下文确定的内容已澄清；关键缺口被报告，没有虚构完成条件或授权。 |
| 整体任务拆成调查、实现和文档 | 各代理只承担自己的交付；整体要求没有遗漏，也没有要求调查代理交付完整实现。 |
| 中文、英文、混合输入及指定产物语言 | 沟通与产物遵守各自适用要求，代码和必要术语保持准确。 |
| 多轮纠正及同一子会话续接 | 最终有效要求生效；发送必要增量，未因省略信息重新采用已撤销要求。 |
| 简单任务与复杂任务 | 简单任务无无关扩写，复杂任务保留完成所需信息和可检查的验收条件。 |
| 无专业 prompt 的自定义智能体 | 明确任务按范围完成；必需输入缺失时向调用方报告，不凭名称编造职责。 |

实施者在运行前为每个具体样本写出必需约束、预期产物和检查方式。检查实际答案、文件差异、
命令退出状态和日志；不能用“代理说完成了”、包含某个词或主观评分代替验收。
调查任务的正确交付可以是报告关键缺口，不以是否产生修改作为唯一成功标准。

出现新增漏项、越界或误执行时暂停对应阶段并归因，不用平均分抵消严重失败。
先定位最小信息缺口，再决定修改或回退；不自动恢复全文转发。
三次通过仅说明这些样本未发现退化，不证明所有模型均改善。正确性检查后再统计 token、延迟和费用，
不能把字节减少直接换算为成本或质量收益。

[现有在线 eval](evals.md)仅兼容 v1，不作为本方案 v2 行为验收依据。

## 实施顺序与交付

三个阶段顺序推进，每个阶段形成可审查、可回退的提交：

1. 默认增强规则与取消强制全文转发。
2. 自定义角色兜底替换。
3. 经实际请求确认的重复身份句删除。

主代理负责规则文案、整体要求覆盖和文档一致性；共享 `src/agents/` 修改由同一实现负责人连续处理。
验证负责人统一执行请求捕获和行为对照。各阶段运行针对性检查，复用仍有效的证据；
所有编写者的改动归并、状态稳定后执行一次最终检查：

```bash
bun run check:ci
bun run typecheck
bun run knip --max-issues=0
bun test
bun run build
```

运行前准备 `package.json` 要求的 Bun 和依赖。环境缺失时记录未完成的检查，不把计划中的命令报告为通过。
检查失败先查看具体输出，修改后重新验证受影响部分。

交付包含代码、相关测试、文档、经审查的快照差异、实际请求比较和逐例行为对照结果。
证据记录准确命令、退出状态、版本、构建和日志位置；运行产物留在隔离目录，不作为产品代码提交。
README 已有自定义入口说明无需扩写；同步后台编排、配置文档及确实受影响的 codemap 描述。

默认策略通过重载后的新会话验证，不在运行中的会话内替换 system 或改写历史。
某阶段退化时回退对应提交；用户已有的 Orchestrator 替换提示词继续拥有覆盖权，文档明确这一边界。

## 当前结论与风险

第一阶段将上述四条规则写入内置编排器，并移除五个专家的标签优先规则。它只影响使用默认提示词的新会话，不更改用户替换文本。请求与模型行为以各自的验证结果为准。

以 `d96934b4` 为基线，编排器基础提示词由 1,894 变为 2,117 个 UTF-8 字节（+223）。五个专家各减少 123 字节。编排器渲染快照及两处载荷快照只替换这段规则；角色工厂快照只更新五个提示词摘要，路由说明不变。这些数字不是 token 数、费用或质量收益。

主要风险是精简时遗漏用户约束、将参考材料误认成执行要求，以及删除 system 内容后启用宿主默认行为。
上面的验收路径分别覆盖这些风险；未经过验证的宿主版本、模型和 preset 仍需在交付报告中列明。

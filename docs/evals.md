# 路由与可靠性评估

这套在源码检出副本中运行的开发者评估工具通过 OpenCode v1 SDK 执行提示词，
记录会话内容，并对已声明的断言评分。它**不能**证明
智能体交付的实现正确。理事会评判仅供参考，
不会改变确定性评分或退出状态。本工具不提供 v2 基准测试，
也不宣称跨模型性能表现。

## 离线命令（不调用模型）

```bash
bun run eval --precheck
bun run eval --suite orchestrator-direct-execution --outputs-file /path/outputs.json
bun run eval --diff --suite orchestrator-direct-execution
bun run eval --diff --suite orchestrator-direct-execution --baseline /path/result.json
bun run eval --collect --suite orchestrator-direct-execution
```

已保存的输出将用例 ID 映射到字符串或多次试验输出组成的字符串数组。
`outputs.json` 旁配套的 `outputs-transcripts.json` 可提供可选的会话记录。
文件断言仍检查当前检出副本，因此离线评分并非对
历史文件系统状态的回放。缺少输出会导致命令失败。

## 在线命令（消耗模型 token）

在线采集和 `--judge` 需要**兼容的 OpenCode 1.x 运行时**。
已安装或默认的 `opencode` 可能是 v2（例如 2.0.28）；本评估工具
未实现其 API，也绝不会自动选择该可执行文件。请提供
`OPENCODE_URL` 以指定现有的 v1 端点，或提供 `OPENCODE_V1_EXECUTABLE`
以明确指定 v1 二进制文件。本工具不会安装运行时，也不会更改日常使用的
OpenCode 配置。上述离线命令不需要这两者。

兼容性检查会在将工作内容存入 stash 或创建任何评估会话之前执行：明确指定的
二进制文件必须通过 `--version` 报告 1.x 版本；端点必须返回健康的 1.x
`/global/health` 响应，并提供 v1 的 `/session` 数组 API。如果运行时缺失、
无法验证或属于 v2，命令会立即失败，不会启动消耗 token 的
运行。这些检查用于确认 API 基线，不属于在线模型基准测试。

请使用**可丢弃的检出副本**，不要使用有其他编辑者同时操作或有活跃
智能体会话的工作树。评估提示词可能会编辑文件。采集过程会将已跟踪和
未跟踪的工作内容存入 stash，在各轮运行之间重置并清理工作区，并在评分结束或采集失败后恢复
已暂存和未暂存的工作。被忽略的文件不会保存在
stash 中，仍可能被智能体修改。未经明确授权，绝不要将在线测试套件作为
常规单元验证的一部分运行。

在一次试验返回之前（包括成功、停滞或超时），评估工具
会等待其创建的会话及递归验证过的后代会话确认中止。
它反复检查子会话树和运行时状态，直到连续两次
扫描均为空闲。只中止本工具拥有的会话 ID；服务器状态映射中的
无关会话会被忽略。所有并发工作单元均完成关闭后，才会进行
轮次间清理或最终恢复。

关闭过程最长为 10 秒，每个单独请求也设有时限。如果中止、
子会话枚举或状态检查失败，或者提示词提交未收到
成功的 HTTP 确认，命令会失败，且**不执行重置、清理或
stash 恢复**。这也包括传输层拒绝：客户端 promise 被拒绝
并不能证明宿主已丢弃请求，宿主仍可能在
空闲扫描后接收提示词。客户端超时后才到达的成功结果，同样不算
试验已观察到的确认。
命令会打印检出副本的位置和保留的 stash 提交。这样做有意优先保留
可恢复的 stash 工作内容，以免在可能仍有写入者运行时将其恢复。
请通过所选服务器，仅停止报告中列出的评估会话及其后代会话；
确认它们已停止后，再检查或丢弃评估产生的编辑，并使用
`git stash apply --index <commit>` 应用打印出的 stash。不要停止
无关的生产会话，也不要盲目弹出其他 stash。进程突然
终止后，恢复前同样需要检查评估会话。

```bash
# Connect only to an already running compatible v1 server:
OPENCODE_URL=http://127.0.0.1:8765 bun run eval --suite orchestrator-natural-routing

# Or explicitly select an installed v1 executable to manage a local server:
OPENCODE_V1_EXECUTABLE=/path/to/opencode-v1 bun run eval --smoke --suite orchestrator-direct-execution
OPENCODE_V1_EXECUTABLE=/path/to/opencode-v1 bun run eval --suite orchestrator-natural-routing --exclude case-id,other-case
```

省略 `--suite` 会运行所有发现的套件。完整采集对每个用例运行三次
试验；冒烟测试只将带标签的用例运行一次。`EVAL_CONCURRENCY` 用于将
工作单元数量设置为正整数（默认为 3）。

设置 `OPENCODE_URL` 时，评估工具只连接该 URL：即使同时设置了
`OPENCODE_V1_EXECUTABLE`，也绝不会为此启动或停止本地服务器。
只设置 `OPENCODE_V1_EXECUTABLE` 时，目标是 `http://127.0.0.1:4096`：优先复用
兼容且健康的 v1 服务器，否则尝试使用该确切可执行文件启动本工具拥有的
子进程。不会终止任何现有的监听进程，即使它不健康。
启动失败时只清理该子进程。对已保存输出进行评分时不会连接
服务器，除非同时指定 `--judge`。

`--judge` 通过同一客户端增加消耗 token 的理事会反馈和架构顾问综合，
并使本工具拥有的服务器保持运行，直到两者都完成。评判评分
失败仅影响参考意见，但出于安全考虑，若无法确认评判会话已关闭，命令必须失败。
确定性套件失败时退出码为 1；观察到不稳定试验时退出码为 2。
结果保存在 `src/evals/results/` 中带时间戳且被 Git 忽略的 JSON 文件中；`--diff`
比较最近两次套件结果，或与明确指定的基线比较。

模式定义和模块职责见[评估开发](../src/evals/README.md)。

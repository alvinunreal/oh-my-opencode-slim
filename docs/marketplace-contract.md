# 市场包契约

本包通过 `oh-my-opencode-slim/marketplace-contract` 子路径公开市场数据契约。此入口用于需要解析、校验、规范化或检查市场包及注册表数据的工具，无需导入 OpenCode 插件入口。

```ts
import {
  MarketplacePackageBundleSchema,
  MarketplaceRegistryIndexSchema,
  digestMarketplaceBundle,
  parseMarketplaceRegistryIndex,
} from 'oh-my-opencode-slim/marketplace-contract';
```

导出内容包括包和注册表的 Zod 模式及相关类型、规范化与摘要辅助函数、清单摘要投影、注册表条目与索引辅助函数、选择器解析，以及基于兼容性的注册表条目解析。当 V2 和 V3 的传输格式不同时，会分别导出各自的模式和 API 变体。注册表契约会校验包身份、版本兼容性、确定性的产物路径、摘要，以及有序的注册表条目。

V3 的路由文本行（包括 `delegateWhen`）最多允许 256 个字符。相比已发布的 164 字符和 170 字符路由行，这一限制留出了余量，同时使渲染后的各个路由值保持有界。

## 规范化包的摘要

在规范化或计算哈希之前，先使用对应的 V2 或 V3 包文件模式解析输入。规范文本为 JSON，其中对象键按 JavaScript 字符串比较规则（UTF-16 码元）递归排序；数组顺序保持不变。原始类型值和字符串的编码遵循 ECMAScript 的 `JSON.stringify`。值为 undefined 的对象属性会被省略。JSON 数据模型之外的值（包括值为 undefined 的数组元素、非有限数值、非普通对象、访问器、符号键和循环引用）会被拒绝。

解析后的清单提示词会作为 JavaScript 字符串原样保留：它必须包含非空白内容，且最多为 100,000 个字符，但不会裁剪或规范化开头的缩进、末尾的换行、CRLF 序列及其他空白字符。提示词中的空白属于规范化包的一部分，因此会影响其摘要。

SHA-256 摘要根据该规范文本的原始 UTF-8 字节计算，不含 BOM，也不含末尾换行。不会对 Unicode 进行规范化：规范等价但编码不同的字符串仍然不同。例如，规范文本会保留测试向量数据中分解形式的 `e` 及其后的组合尖音符。数值采用 ECMAScript 编码，因此 `-0` 会编码为 `0`。

摘要域（`marketplace-agent-bundle-v2` 或 `marketplace-agent-bundle-v3`）是注册表摘要对象中的元数据；它不会被添加到待计算哈希的字节前，也不会以其他方式包含在其中。固定的、经模式解析的 V2/V3 输入包、其精确规范文本，以及字面值形式的 SHA-256 测试向量均由 `src/marketplace/canonical.test.ts` 覆盖。

## 注册表版本选择

未锁定版本的选择器按语义化版本的优先级解析为最高的兼容包版本，包括预发布版本。精确锁定版本时，会选择该版本，而 `minimumVersion` 是不包含边界值的下界。这些规则同时适用于 V2 和 V3 注册表索引。

此子路径仅导出数据契约：它本身不会安装或启用包。插件生命周期服务和 CLI 的文档见[市场指南](marketplace.md)。

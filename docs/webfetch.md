# Webfetch (smartfetch)

`webfetch` 工具抓取远程 URL，智能提取并返回其内容，
适用于文档、静态页面和结构化文本。它提供缓存、
`llms.txt` 探测和二进制内容处理功能。

OpenCode 已内置 `webfetch` 工具。本插件使用增强版本
替换它：实现在 `src/tools/smartfetch/` 中，
工具以相同的 `webfetch` 名称注册，从而覆盖默认工具。

## 参数

| 参数 | 类型 | 默认值 | 说明 |
|-----------|------|---------|-------------|
| `url` | URL（string） | **必填** | 要抓取的 URL。必须是有效的 HTTP/HTTPS URL。 |
| `format` | `"text"` \| `"markdown"` \| `"html"` | `"markdown"` | 输出格式。`markdown`/`text` 会对 HTML 页面执行 Readability 提取（超过 15,000 个元素的页面会跳过 Readability，回退到完整页面）；`html` 返回未经修改的原始页面。 |
| `timeout` | number | `30` | 超时时间，单位为秒（最大 `120`）。 |
| `save_binary` | boolean | `false` | 将二进制载荷（图片、PDF、音频、视频）保存到系统临时目录下的磁盘文件中。禁用时，二进制响应会返回包含类型、大小和重试提示的单行消息。 |

## 输出

### 文本内容（HTML、纯文本、llms.txt）

按请求的 `format` 返回抓取的内容。正文前可能按需附带
精简的状态头：仅输出会影响调用方下一步
决策的键，没有需要报告的信息时，
整个状态头都会省略：

- `title` — 页面标题（如果可用）
- `final_url` — 仅在与请求 URL 不同时出现（重定向、HTTPS 升级、llms.txt 路径；忽略片段）
- `truncated` — 仅在正文被截断时出现；正文后还会追加 `[..content truncated..]`
  标记
- `quality_signals` — 仅在非空时出现：
  - `very_short_content` — 少于 60 个词
  - `possible_paywall` — 内容匹配付费墙或登录关键词
  - `high_boilerplate_ratio` — 未执行 Readability 提取，且 HTML 与文本的大小比值较高

`format: html` 从不附带状态头；它返回原始页面（截断时
附加截断标记）。抓取的观测信息（URL、内容类型、
截断情况）通过工具元数据提供给 UI，而不写入正文。

### 二进制内容

二进制响应（图片、PDF、音频、视频）会返回单行消息：

1. **仅元数据** — 内容超过下载限制（未启用
   `save_binary` 时为 2 MiB，启用时为 10 MiB），或已被截断。报告类型和大小，并附带
   `Re-run with save_binary=true` 提示。
2. **已保存到磁盘** — 当 `save_binary=true` 时，二进制内容会写入
   `<tmpdir>/opencode-smartfetch/<filename>`，响应中会包含
   文件系统路径。

### 被阻止的重定向

当跨源重定向被策略阻止时，响应会说明尝试访问的
URL，并提供重定向目标 URL，以便你直接抓取。

## 缓存

抓取结果通过 LRU 缓存保存在内存中（最大 50 MiB，TTL 为 15 分钟）。
页面缓存键包含 URL 和请求选项（`format`、`save_binary`）；
更改格式会使用该格式首选的 `Accept` 重新抓取页面。llms.txt 保持
自身的文本 `Accept`，同源页面共享一个与格式无关的
缓存条目，过期后会重新探测。每次调用都会请求权限，
包括命中缓存的调用。

如果可用，会使用 `ETag`/`Last-Modified` 重新验证过期条目。
相同最终 URL 返回 `304` 时，会复用缓存正文并刷新其 TTL。
如果重定向改变了最终 URL，则会发起新的无条件抓取，获取
新资源。网络错误时绝不会返回过期内容。llms.txt 内容过期后
会重新进行无条件探测；探测会先验证响应，
再将其缓存。

## llms.txt 探测

对于文档站点，`webfetch` 会先自动探测 `/llms-full.txt`，
再探测 `/llms.txt`，最后才回退到页面本身。仅当
域名看起来与文档相关（例如后缀为 `.readthedocs.io`、
`.readthedocs.org`、`.gitbook.io`、`.netlify.app`、`.vercel.app`、`docs.rs`；
前缀为 `docs.`、`developer.`、`dev.`、`wiki.`）
且请求格式为 `markdown` 或 `text` 时才会探测；`format: html` 会跳过
探测，因为 llms.txt 是纯文本，而非原始页面。

探测遵循跨源重定向策略（仅允许同源）。如果
`llms.txt` 响应是 HTML 或登录页面，则拒绝此次探测。要在非文档域名上强制
使用 llms.txt，请直接抓取 `https://<site>/llms.txt`。

## 重定向策略

`webfetch` 每次请求最多跟随 10 次重定向，但仅限于
同源范围。跨源重定向会被阻止，并提示调用方
直接抓取新 URL。

对于以 `http://` 输入的 URL，`webfetch` 会先尝试 `https://`，
如果 HTTPS 尝试失败（连接错误、重定向被阻止，
或状态码不属于 2xx），则回退到 `http://`。

如果 HTTPS 页面返回 HTTP 403，并带有 `cf-mitigated: challenge` 且设置了
cookie，`webfetch` 会关闭响应，从原始 URL 重试一次，
将这些 cookie 发回，行为与任何保留 cookie 的客户端相同（使用相同的 User-Agent
和请求头；重定向保持同源；不存储任何内容）。没有 cookie
或使用明文 HTTP 的质询不会重试，llms.txt 探测也不会重试。
如果质询持续存在，仍会报告 HTTP 403，并建议改用其他来源。

## 二进制检测

内容类型检测遵循以下流程：

1. 明确的二进制 MIME 类型（`image/*`、`audio/*`、`video/*`、
   `application/pdf`、`application/zip`、`application/octet-stream`）
   按二进制处理。
2. MIME 类型缺失或为通用类型（`application/octet-stream`）时，会先检查
   PNG/JPEG/GIF/WebP 魔数，再使用文本启发式判断。否则，通用
   二进制类型和已知文本类型会使用前 2 KiB 区分文本与二进制内容。
3. 声明为 text/plain 但看起来像 HTML 的内容会升级为
   `text/html`，以改善内容提取效果。

对于未在 HTTP 中声明字符集的 HTML，会在
前 2,048 字节中检查字符集 meta 标签。之后的声明不会覆盖解码器的回退选择。

## 工具超时

- 默认超时时间：30 秒
- 最大超时时间：120 秒
- llms.txt 探测超时时间：受总体超时约束，最多 8 秒
- 多个作用范围的超时计时并行运行（单次调用中的 llms.txt 探测和页面抓取
  相互独立）

## 配置

### 禁用

在 `disabled_tools` 中列出 `webfetch` 可跳过加载增强版本。
OpenCode 内置的 `webfetch` 仍然可用。启用增强功能后，
只有 HTML 响应需要提取时才会加载 JSDOM，
不会在插件启动时加载：

```jsonc
{
  "disabled_tools": ["webfetch"]
}
```

已废弃的根级 `webfetch` 区块不再生效；请使用上述形式。
列表会替换整个数组，因此更近层级的 `disabled_tools: []` 会重新启用
增强工具。

### 权限

可以在插件的权限规则中配置 `webfetch` 权限。
详情请参阅[配置](configuration.md)。

## 注册

该工具在 `src/index.ts` 中以 `webfetch` 名称注册，
启用本插件时会覆盖 OpenCode 内置的 `webfetch`。

## 实现

增强的 `webfetch` 实现在 `src/tools/smartfetch/` 中（内部模块
名为 "smartfetch"；公开工具名为 `webfetch`）。该目录中的源码
记录了各模块的职责。

# 发布流程

插件与原生伴侣使用独立的仓库和版本：

- **插件：** 本仓库，npm 包版本取自 `package.json`，标签格式为
  `v<version>`。
- **原生伴侣：** [alvinunreal/oh-my-opencode-companion](https://github.com/alvinunreal/oh-my-opencode-companion)，
  标签格式为 `companion-v<version>`。Rust crate、资源文件、原生 CI 和自主运行的
  原生发布工作流均位于该仓库，crate 位于仓库根目录。

仅涉及插件的变更不会重新构建原生二进制文件。TypeScript 管理器、
安装器、更新器和 CLI 仍保留在本仓库中。此次拆分不会改变二进制文件名
`oh-my-opencode-slim-companion`、归档文件名、状态通道或原生标签
格式。

## 伴侣清单交接

[伴侣清单同步](../.github/workflows/companion-manifest-sync.yml)
工作流每六小时运行一次，也可手动触发。它读取原生
仓库最新的已发布版本，要求五个受支持的归档文件齐全，
根据文件的实际字节计算哈希，并提议更新
`src/companion/companion-manifest.json` 以及 `src/companion/updater.ts` 中对应的
`COMPANION_MANIFEST` 回退清单。两者已一致时不写入任何内容；遇到 API
错误、发布不完整、发布标识无效、下载截断、
版本降级或同一标签的校验和变化时，工作流会拒绝继续，并且绝不构建
原生代码或重写现有发布。

它只需要原生仓库的公开读取权限：使用自身的
`GITHUB_TOKEN` 在本仓库创建 PR，因此无需跨仓库写入
令牌或仓库派发配置。机器人 PR 需要按常规流程审查和
合并，针对这些 PR 的专项检查在同步工作流内运行，因为使用
`GITHUB_TOKEN` 创建的 PR 不会触发常规 PR 工作流。

在发布依赖新原生版本的插件之前，先合并生成的
清单 PR。受管理的安装使用已安装插件中锁定的版本，
而非上游当时的最新版本。

<a id="companion-release-strategy"></a>

### 伴侣发布策略

- 二进制文件作为 `companion-vX.Y.Z` GitHub Release 资源发布在
  [oh-my-opencode-companion](https://github.com/alvinunreal/oh-my-opencode-companion/releases) 中；
  GitHub Releases 是唯一事实来源（后续可使用 R2 镜像）。
- 伴侣与插件独立管理版本，因此插件测试版无需
  重新构建原生程序。`companion install` 会为当前操作系统和架构选择归档文件，
  插件则在清单中携带发布版本和 SHA-256。
- 资源文件名为
  `oh-my-opencode-slim-companion-vX.Y.Z-<target>.tar.gz`（Windows 使用 `.zip`），
  支持 `aarch64-apple-darwin`、`x86_64-apple-darwin`、
  `x86_64-unknown-linux-gnu`、`aarch64-unknown-linux-gnu` 和
  `x86_64-pc-windows-msvc`。
- 原生 CI 和自主运行的发布工作流位于伴侣
  仓库中。可使用以下命令手动同步元数据：
  `gh workflow run companion-manifest-sync.yml --repo alvinunreal/oh-my-opencode-slim`；
  本地恢复时先运行 `bun run sync:companion-manifest`，再运行
  `bun run verify:companion-manifest` 和 `bun run verify:companion-release`。
### 本地同步 / 恢复

```bash
# Discover latest public native release, hash downloads, update both copies.
bun run sync:companion-manifest

# Or download a specific, already published release and generate both copies.
mkdir -p /tmp/opencode/companion-assets
gh release download companion-v0.1.9 \
  --repo alvinunreal/oh-my-opencode-companion \
  --dir /tmp/opencode/companion-assets
node scripts/prepare-companion-release.mjs \
  --version=0.1.9 --assets-dir=/tmp/opencode/companion-assets

bun run verify:companion-manifest
bun run verify:companion-release
```

`prepare-companion-release.mjs` 只写入插件清单。它要求
五个已发布的归档文件齐全，且不会读取或修改 Cargo 文件。原生
构建或发布的恢复操作应在原生仓库中进行；绝不要覆盖
已发布的原生标签或归档文件。需要修正时，应发布后续补丁版本。

对于版本 `X.Y.Z`，支持的归档文件如下：

```text
oh-my-opencode-slim-companion-vX.Y.Z-aarch64-apple-darwin.tar.gz
oh-my-opencode-slim-companion-vX.Y.Z-aarch64-unknown-linux-gnu.tar.gz
oh-my-opencode-slim-companion-vX.Y.Z-x86_64-apple-darwin.tar.gz
oh-my-opencode-slim-companion-vX.Y.Z-x86_64-pc-windows-msvc.zip
oh-my-opencode-slim-companion-vX.Y.Z-x86_64-unknown-linux-gnu.tar.gz
```

### 独立发布检查

- `verify:companion-manifest` **离线**运行：验证版本和标签、
  独立仓库、完整的目标集合、SHA-256 语法，以及回退清单与 JSON
  的一致性。无需原生仓库检出副本、本地伴侣标签、Cargo 或网络。
- `verify:companion-release` **在线**运行：从原生
  仓库读取锁定的确切标签，检查已发布版本和仓库的标识以及资源
  URL，并将五个下载归档文件的哈希与清单逐一比较。
  它不使用 `latest` 确认来源。已变更的归档文件无法悄然
  替换由标签和校验和共同记录的不可变发布标识。

`npm version`（`preversion`）和 `npm publish`（`prepublishOnly`）都会运行这些
检查。公开读取无需身份验证；可选的 `GH_TOKEN` 可提供
经过身份验证的读取速率配额。API 或下载失败会阻止发布。这里
没有针对同一仓库内原生源码漂移的门禁：原生源码的来源追踪和
发布创建由独立自主运行的原生仓库负责。

## 插件发布

### 1. 检查发布差异并选择版本

编写发布说明前，检查相对于上一个
插件标签的实际变更：

```bash
git log --oneline --decorate <previous-plugin-tag>..HEAD
git diff --stat <previous-plugin-tag>..HEAD
git diff --name-only <previous-plugin-tag>..HEAD
```

根据差异编写发布说明（新增、变更、修复、文档、CI、
兼容性与迁移说明、发布注意事项）。插件版本
独立于伴侣版本选择；只有原生代码或所需的
状态协议、资源集合发生变化时，才升级原生版本。

涉及宿主或配置兼容性的变更时，在发布说明中链接
[升级检查清单](installation.md#upgrading)，并说明
最低宿主版本和用户必须移除的配置键。

### 2. 创建标签或发布前验证

```bash
bun run check:ci
bun run typecheck
bun run knip --max-issues=0
bun test
bun test ./scripts/check-companion-release.test.ts ./scripts/companion-release-scripts.test.ts
bun run build
bun run verify:companion-manifest
bun run verify:companion-release
bun run verify:release
bun run verify:optional-loading
V2_LIFECYCLE_HOST="$(command -v opencode)" bun run verify:host-smoke
```

CI 使用 `packageManager` 中锁定的 Bun 版本、`bun ci`、JUnit/LCOV 报告、
不阻塞合并的最新 Bun 金丝雀检查、针对影响包内容的 PR 的包冒烟测试，以及
针对 OpenCode 2.3.2 的定期兼容性检查。

检查 `git status --short`、`git diff` 和 `git log --oneline -10`。只暂存
预期文件。在更新版本前，先提交并推送发布准备变更。

### 3. 升级插件版本

```bash
npm version patch
```

`preversion` 首先验证伴侣。`version` 钩子会在 npm 创建版本提交
和附注标签**之前**，强制重新生成并暂存
`src/generated/build-info.ts`。它绝不会修订已打标签的提交。常规构建不会修改
已提交的构建戳。

如果手动编辑 `package.json`，运行 `bun run gen:build-info`，并将
生成的构建戳纳入版本提交。之后**不要**再运行 `npm version`
或 `release:*` 脚本，否则会重复升级版本。此时应手动创建附注
标签 `v<version>`。

在自动流程中，`bun run release:patch` 先运行 `npm version patch`，再通过
`git push --follow-tags` 推送，最后发布。`release:minor`、`release:major`、
`release:beta` 和 `release:beta:next` 遵循相同顺序，并使用各自的
版本及发布标签。这些命令会修改远程状态；请先审查
待处理的变更，并确保工作树干净。

### 4. 推送标签并创建插件 GitHub 发布

```bash
git push --follow-tags
git ls-remote --tags origin v<version>
gh release create v<version> --title "v<version>" \
  --notes-file /tmp/opencode/plugin-release-notes.md
gh release view v<version>
```

如果插件发布已存在，使用 `gh release edit`，并指定相同的标题
和发布说明文件。原生版本只能在原生仓库中发布。

### 5. 最后发布到 npm

```bash
npm login
npm publish
npm view oh-my-opencode-slim version
```

测试版使用 `npm publish --tag beta`。`prepublishOnly` 会构建
包并运行两项伴侣检查。发布前，确认插件标签和 GitHub 发布
均已存在，锁定的原生版本包含所有预期资源，所有检查通过，且
工作树干净。

# 64 — 强制从最新发布 Tag 开始版本开发

**Category:** enhancement
**Status:** complete
**Blocked by:** 63 — 集成本地项目库与安全切换入口

## Problem

历史版本只递增 `package.json`，没有 Git Tag，也没有自动检查当前开发是否包含最新发布
基线。这让不同工作区能够各自打包同一产品，却无法证明功能全集来自同一版本。

## Acceptance

- [x] 提供可重复执行的发布基线检查：当前 HEAD 必须包含最高语义版本 Tag。
- [x] 提供发布 Tag 检查：`v<package version>` 必须存在并精确指向发布提交。
- [x] 文档明确每个版本都创建 annotated Tag；下一版本只从最新 Tag 的后代开发。
- [x] 0.1.9 的 arm64 DMG、提交与 `v0.1.9` 指向同一源码状态。
- [x] 不启动已打包应用、Chrome 或真实 Provider。

## TDD seam

通过临时 Git 仓库调用发布校验 CLI，覆盖最新 Tag 不在祖先链和版本 Tag 未指向 HEAD 的
可观察失败，以及正确基线的成功结果。

## Verification

- `pnpm exec vitest run tests/scripts/release-git-guard.test.ts --reporter=dot`：9 项通过。
- `pnpm typecheck`：通过。
- `pnpm copy:check`：4 项通过。
- `pnpm schema:check`：26 项通过。
- `pnpm secret:scan`：通过（769 个文件）。
- `git diff --check`：通过。
- Node 24.18.0 下单工作进程完整测试：216 个文件通过、1 个跳过；2358 项通过、1 项跳过。
- 首次 Tag 引导前 `pnpm release:check-base` 按设计失败：仓库尚无语义版本 Tag。
- Node 24.18.0 下 `pnpm make:mac`：通过；完成 Ticket 的最终提交固定后重新构建同版本 DMG。
- `hdiutil verify`：0.1.9 arm64 DMG 为 VALID；包内 `Info.plist` 版本为 0.1.9。
- 应用内 18 个 Mach-O 均为 arm64；应用包与解包 ASAR 密钥扫描通过（1230 个文件）。
- 发布后只读后置校验 `pnpm release:check`：`v0.1.9` 为 annotated Tag，直接指向最终 `HEAD`，且是其最高版本祖先。
- 未启动 Electron、Chrome 或真实 Provider。

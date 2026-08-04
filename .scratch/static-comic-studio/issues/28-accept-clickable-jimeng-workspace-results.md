# 28 — 接收即梦可点击结果卡中的四张图片

**Category:** bug
**Status:** complete
**Blocked by:** 27 — 接收即梦返回的 WebP 角色参考图

## Problem

新版即梦把已完成结果图放在可点击卡片中。当前适配器会排除任何位于
`button` 或 `[role="button"]` 内的图片，因此即使旧工作区已经展示四张成功结果，
应用仍会等待至超时并进入恢复状态。

## Acceptance

- [x] 已验证当前工作区中的四张可点击结果图可被识别、下载并按顺序返回。
- [x] 完成卡操作区的小图标不得被误认作候选图。
- [x] 候选仍必须来自已匹配的当前工作区，并且必须恰好四张。
- [x] 不修改检查点、不保存原始工作区标识、不重新提交生成。
- [x] 离线回归测试覆盖“可点击四图 + 操作图标 → 四图完成”。

## Verification

- `pnpm vitest run tests/images/jimeng-browser-adapter.test.ts -t 'recover clickable workspace results'`：修复前稳定失败，修复后通过。
- `pnpm vitest run tests/images/jimeng-browser-adapter.test.ts --reporter=dot`：51 项通过。
- `pnpm typecheck`、`pnpm schema:check`、`pnpm copy:check`、`pnpm secret:scan` 与 `git diff --check` 通过。
- `pnpm test -- --reporter=dot`：188 个文件通过、1 个跳过；2,130 项通过、1 项跳过。
- `pnpm make:mac`：arm64 DMG 与 ZIP 构建成功；应用包含 18 个 arm64 Mach-O 文件。

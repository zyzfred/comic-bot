# 26 — 从新版即梦完成卡中精确选择四张结果图

**Category:** bug
**Status:** complete
**Blocked by:** 25 — 从专属浏览器历史恢复已提交角色图

## Problem

即梦完成卡的操作区域可能带有图标图片。适配器若只取“最近的含图片祖先”，会把
操作图标所在容器误判为候选图区，已完成的四张结果图因此无法回收。

## Acceptance

- [x] 只在已验证的当前工作区内，选择与完成操作同属一张卡的四张结果图片。
- [x] 操作区域的图标图片不得计入候选图。
- [x] 离线回归测试覆盖“操作区域含图标 + 四张结果图 → 四图完成”。
- [x] 不修改检查点、不保存原始工作区标识、不重新提交生成。

## Verification

- `pnpm vitest run tests/images/jimeng-browser-adapter.test.ts`（50 项通过）。
- `pnpm typecheck`、`pnpm schema:check`、`pnpm copy:check`、`pnpm secret:scan` 与 `git diff --check` 通过。
- `pnpm test`（188 个文件通过、1 个跳过；2,130 项通过、1 项跳过）。
- `pnpm make:mac`（arm64 DMG 与 ZIP 已构建）。

# 27 — 接收即梦返回的 WebP 角色参考图

**Category:** bug
**Status:** complete
**Blocked by:** 26 — 从新版即梦完成卡中精确选择四张结果图

## Problem

角色参考图适配器已将 WebP 作为可导入的本地图片格式，却在即梦结果下载边界只接受 PNG 与 JPEG。
当即梦结果以 WebP 返回时，四张图片虽已在专属浏览器完成，应用仍会在落盘前进入恢复状态。

## Acceptance

- [x] 已完成当前工作区的四张 WebP 结果图可通过与 PNG/JPEG 相同的尺寸与比例校验。
- [x] WebP 结果以 `.webp` 后缀暂存，并以正确媒体类型导入项目本地参考图。
- [x] 离线回归测试覆盖“四张 9:16 WebP 结果图 → 完成并暂存”。
- [x] 不修改已提交任务的检查点、不记录原始工作区标识、不重新提交生成。

## Verification

- 先运行 `pnpm vitest run tests/images/jimeng-browser-adapter.test.ts -t 'stage four WebP current JiMeng workspace results'`，确认修复前失败；修复后通过。
- `pnpm vitest run tests/images/jimeng-browser-adapter.test.ts`（51 项通过）。
- `pnpm vitest run tests/engine/character-designs.test.ts -t 'confirmed Character Design uses the selected Project image model'`（1 项通过）。
- `pnpm typecheck`、`pnpm test`（188 个文件通过、1 个跳过；2,130 项通过、1 项跳过）、`pnpm schema:check`、`pnpm copy:check`、`pnpm secret:scan` 与 `git diff --check` 通过。

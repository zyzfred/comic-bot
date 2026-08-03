# 18 — 修复新版即梦提交前配置

**Category:** bug
**Status:** complete
**Blocked by:** 09 — Control dedicated Chrome and download JiMeng candidates

**What to repair:** 新版即梦首页的活动弹层和设置浮层不得让应用在提交前超时。应用必须在不提交生成的前提下关闭非验证活动弹层，并按新版语义选择模型、比例、清晰度和生成数量。

## Acceptance

- [x] 活动弹层遮挡工具栏时，角色参考图提交前配置仍能完成。
- [x] 新版设置浮层中的 9:16、高清 2K、4 张能被选择；旧工具栏 fixture 继续兼容。
- [x] 不记录原始页面、Cookie、提示词或 Provider 错误。
- [x] 真实验证仅在用户已授权后单次提交，不自动重投。

## Verification

- `pnpm test` — 188 passed, 1 skipped; 2,127 passed, 1 skipped.
- `pnpm exec vitest run tests/images/jimeng-browser-adapter.test.ts` — 45 passed.
- `pnpm typecheck`, `pnpm schema:check`, `pnpm copy:check`, `pnpm secret:scan`.
- A temporary unauthenticated JiMeng session verified the current page's 4.0 model menu and settings surface without submitting a generation. Its agreement dialog was classified as human login, not dismissed.

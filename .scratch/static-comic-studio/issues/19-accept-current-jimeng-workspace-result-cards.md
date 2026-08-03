# 19 — 接受新版即梦同任务结果卡

**Category:** bug
**Status:** complete
**Blocked by:** 18 — 修复新版即梦提交前配置

**What to repair:** 新版即梦工作区会为同一生成任务呈现多张结果卡。适配器必须把同一浏览器内任务标识去重，而不能把四张候选图误判为四个冲突任务；成功候选仍须以哈希后的不透明标识进入可移植检查点并保存为本地参考图。

## Acceptance

- [x] 同一新版工作区任务的四张结果卡能够推进 `submitting → submitted → completed`。
- [x] 四张图片均经既有受限下载路径保存为项目 Local Reference，默认选择第一张。
- [x] 不保存原始 workspace/task 标识、页面正文、Cookie 或凭据。
- [x] 不放宽不同任务标识之间的冲突检查，也不自动重投。

## Verification

- `pnpm exec vitest run tests/images/jimeng-browser-adapter.test.ts` — 46 passed，其中新增新版工作区“一任务四卡”回归用例。
- `pnpm exec vitest run tests/engine/utility-production-image-bridge.test.ts` — 27 passed。
- `pnpm exec vitest run tests/engine/character-designs.test.ts` — 44 passed。
- `pnpm typecheck`、`pnpm test`、`pnpm schema:check`、`pnpm copy:check`、`pnpm secret:scan` 通过。
- 真实项目验收受一条无可认领提交标识的历史检查点阻塞；该安全退出路径由后续独立票据处理，不重投旧任务。

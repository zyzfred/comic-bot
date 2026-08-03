# 24 — 从即梦最近任务恢复已提交角色图

**Category:** bug
**Status:** complete
**Blocked by:** 23 — 将角色参考图风格锚定为二次元

## Problem

即梦在提交后进入带 `workspace` 标识的结果页。应用重启或页面被带回首页后，
可移植检查点只保存该标识的哈希，现有适配器因此无法重新进入匹配结果页并下载
四张候选图，即使浏览器最近任务列表仍保留该链接。

## Acceptance

- [ ] 已提交任务仅在最近任务链接的工作区标识哈希精确匹配原检查点时恢复。
- [ ] 恢复后四张候选图按既有受限下载路径保存为 Local Reference，默认选择第一张。
- [ ] 不持久化原始工作区标识，不扫描或认领不匹配的最近任务，不再次提交。
- [ ] 有离线浏览器适配器回归测试覆盖“首页最近任务 → 匹配工作区 → 四图完成”。

## Verification

- `pnpm vitest run tests/images/jimeng-browser-adapter.test.ts tests/engine/character-designs.test.ts`
  （94 项通过）。
- `pnpm typecheck && pnpm schema:check && pnpm copy:check && pnpm secret:scan && git diff --check`。
- `pnpm test`（188 个文件通过、1 个跳过；2,130 项通过、1 项跳过）。

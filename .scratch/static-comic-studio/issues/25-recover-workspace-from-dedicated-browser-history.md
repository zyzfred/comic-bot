# 25 — 从专属浏览器历史恢复已提交角色图

**Category:** bug
**Status:** complete
**Blocked by:** 24 — 从即梦最近任务恢复已提交角色图

## Problem

即梦首页可能不渲染已完成任务的可点击链接，但应用专属浏览器仍保留该结果页的
本地导航历史。仅扫描首页 DOM 会让已经提交且实际已完成的任务无法恢复。

## Acceptance

- [x] 首先扫描当前页面链接；缺失时仅只读应用专属浏览器的本地历史。
- [x] 只在历史地址的工作区标识哈希精确匹配原检查点时进入结果页。
- [x] 不把原始工作区标识写入项目、日志或诊断；不重新提交生成。
- [x] 有离线回归测试覆盖“首页无链接、专属历史有匹配任务 → 四图完成”。

## Verification

- `pnpm vitest run tests/images/jimeng-browser-adapter.test.ts tests/engine/character-designs.test.ts`
  （95 项通过）。
- `pnpm typecheck && pnpm schema:check && pnpm copy:check && pnpm secret:scan && git diff --check`。
- `pnpm test`（188 个文件通过、1 个跳过；2,130 项通过、1 项跳过）。
- `pnpm make:mac`（arm64 DMG 与 ZIP 已构建）。

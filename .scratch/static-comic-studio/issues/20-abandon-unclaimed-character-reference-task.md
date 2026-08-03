# 20 — 明确结束未认领的角色图任务

**Category:** bug
**Status:** complete
**Blocked by:** 19 — 接受新版即梦同任务结果卡

**What to repair:** 当角色参考图停在 `recovery_required` 且应用无法安全认领历史即梦任务时，用户必须能够显式结束本地等待状态并重新编辑角色；该操作不得删除历史记录、不得重新提交即梦任务、不得写入任何 Provider 原文。

## Acceptance

- [x] 仅匹配当前输入、处于 `waiting_for_user / recovery_required` 的角色图任务可被显式结束。
- [x] 结束后保留原有检查点作为本地审计记录，并以固定 `character_reference.interrupted` 分类标记为失败。
- [x] 角色编辑重新可用；用户修改、保存并重新确认后才会出现新的生成入口。
- [x] 公共桌面接口、恢复投影和角色工作区均有红绿测试；不会点击或打开即梦提交动作。

## Verification

- `pnpm typecheck`
- `pnpm exec vitest run tests/engine/character-designs.test.ts tests/main/project-ipc-character-designs.test.ts tests/main/preload-character-designs.test.ts src/renderer/character-design-workspace.interaction.test.ts src/renderer/character-design-workspace-controller.test.ts`（83 项通过）
- `pnpm test`（188 个测试文件通过，1 个跳过；2,129 项通过，1 项跳过）
- `pnpm exec vitest run tests/images/jimeng-browser-adapter.test.ts`（46 项通过）
- `pnpm schema:check && pnpm copy:check && pnpm secret:scan && git diff --check`

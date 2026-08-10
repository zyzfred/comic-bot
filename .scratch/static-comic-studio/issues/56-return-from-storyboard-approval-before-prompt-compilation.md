# 56 — 人工确认立即返回并进入生图阶段

**Category:** bug
**Status:** ready-for-human
**Blocked by:** None

## What happened

“确认分镜”同时执行本地审批提交与整集生图提示词编译。提示词 Agent 较慢时，
分镜页长时间显示“正在确认…”，成功后也没有显式切换到“生图”阶段。

## What I expected

人工确认只原子保存 Storyboard 的 `approved` 状态并立即返回。Renderer 在确认成功
后直接切换到“生图”阶段；提示词编译由生图工作区的明确操作负责，不阻塞确认。

## Steps to reproduce

1. 生成一集人工审核的 Storyboard。
2. 在待确认状态点击“确认分镜”。
3. 观察按钮持续显示“正在确认…”，直至 Prompt Writer 完成。

## Acceptance

- [x] 审批命令只持久化 `approved` Storyboard，不调用 Prompt Writer。
- [x] 审批结果为 `compiling_prompts` 且 Prompt Manifest 仍为空。
- [x] 进入生图工作区后，用户可用现有“生成提示词”操作显式编译。
- [x] Renderer 仅在审批成功后切换到“生图”；失败时留在分镜页并显示原错误。
- [x] Production Engine 与 Renderer 导航边界均有回归测试。

## Verification

- RED — `pnpm exec vitest run tests/engine/storyboard-prompts.test.ts -t "manual Storyboard approval returns"`
  — 1 failed：审批后已生成 Prompt Manifest，状态错误地成为 `ready`。
- GREEN — 同一命令 — 1 passed、77 skipped。
- RED — `pnpm exec vitest run src/renderer/storyboard-workspace-controller.interaction.test.ts -t "人工确认不等待"`
  — 1 failed：后台项目刷新 pending 时审批 Promise 超时。
- GREEN — 同一命令 — 1 passed、4 skipped。
- RED — `pnpm exec vitest run src/renderer/project-navigation.interaction.test.ts`
  — 新增的成功/失败导航测试 2 failed。
- GREEN — `pnpm exec vitest run src/renderer/project-navigation.interaction.test.ts src/renderer/storyboard-workspace-controller.interaction.test.ts tests/engine/storyboard-prompts.test.ts -t "manual Storyboard approval returns|人工确认不等待|分镜确认"`
  — 3 files、4 tests passed、89 skipped。
- `pnpm exec vitest run src/renderer/storyboard-workspace-controller.test.ts src/renderer/storyboard-workspace-controller.interaction.test.ts src/renderer/storyboard-workspace-controller.event.test.ts src/renderer/storyboard-workspace.test.ts src/renderer/storyboard-workspace.interaction.test.ts src/renderer/project-navigation.interaction.test.ts`
  — 6 files、59 tests passed。
- `pnpm typecheck` — passed（Schema 类型重新生成与 TypeScript 构建均通过）。
- `git diff --check` — passed。
- 首轮双轴审查发现生图页可能短暂继承审批前的 Project revision，且导航测试没有经过真实按钮。
- RED — `pnpm exec vitest run src/renderer/storyboard-workspace-controller.interaction.test.ts -t "人工确认不等待"`
  — 1 failed：控制器只返回布尔值，无法把审批后的 revision 交给下一阶段。
- RED — `pnpm exec vitest run src/renderer/app-storyboard-approval-transition.test.ts`
  — 2 failed：真实确认按钮尚无审批 revision 交接与阶段跳转控制器。
- GREEN — `pnpm exec vitest run src/renderer/app-storyboard-approval-transition.test.ts src/renderer/storyboard-workspace-controller.interaction.test.ts src/renderer/project-navigation.interaction.test.ts`
  — 3 files、15 tests passed；真实确认按钮成功后进入生图并携带新 revision，失败时留在分镜。
- 第二轮 Standards 审查发现审批 A→B 后全局权威若直接前进到 C，临时 revision 可能滞留在 B。
- RED — `pnpm exec vitest run src/renderer/app-storyboard-approval-transition.test.ts -t "点击真实确认按钮"`
  — 1 failed：全局 revision 前进到 C 后，生图仍看到 B。
- GREEN — Node 24.18.0 直接运行 `node_modules/vitest/vitest.mjs run src/renderer/app-storyboard-approval-transition.test.ts`
  — 2 tests passed；交接只在全局仍为审批前 revision A 时生效，离开 A 后立即跟随 B 或 C。
- 最终双轴代码审查：Standards 0 findings；Spec 0 findings。
- Node 24.18.0 直接运行 `scripts/run-tests.mjs --mode=desktop-safe`
  — 210 files passed、1 skipped；2313 tests passed、1 skipped，0 失败。
- Node 24.18.0 直接运行 Schema 合同 — 26 tests passed，0 失败。
- Node 24.18.0 直接运行中文文案合同 — 4 tests passed，0 失败。
- Node 24.18.0 直接运行 `scripts/secret-scan.mjs` — 748 files 通过。
- Node 24.18.0 生成 0.1.7 arm64 App、DMG 与 ZIP；DMG 校验和、ZIP 压缩数据、包内 `CFBundleShortVersionString/CFBundleVersion` 均通过。
- 0.1.7 App 与解包 ASAR 联合秘密扫描 — 1209 files 通过；待用户安装后验证确认按钮近乎即时进入生图页。

# 55 — 分镜成功后结束界面的生成等待

**Category:** bug
**Status:** ready-for-human
**Blocked by:** None

## What happened

长分镜任务已经持久化完整 Storyboard，并发布 `storyboard.completed`，但 Renderer
仍只等待最初的 `generateEpisodeStoryboard` 调用返回。该调用未回到页面时，界面会
一直显示“正在生成分镜…”，看不到已经成功的镜头。

## What I expected

当前 Episode 收到终态 Storyboard 事件后，Renderer 重新查询权威快照。只要查询
成功，就采用已持久化结果、结束对应操作，并刷新项目阶段状态；不依赖原长调用先返回。

## Steps to reproduce

1. 打开一个可生成长分镜的 Episode，点击“生成分镜”。
2. 等待 Agent 完成所有窗口并持久化 Storyboard。
3. 令原 IPC 请求保持 pending，观察页面是否仍停留在生成状态。

## Acceptance

- [x] 当前 Episode 的 `storyboard.completed` 或 `storyboard.cache_reused` 事件会触发权威快照查询。
- [x] 查询成功后立即展示完整 Storyboard 并清除“正在生成”状态，即使原请求仍 pending。
- [x] 其他 Episode 或非 Storyboard 终态事件不会结束当前操作。
- [x] 通过真实 React Hook、Desktop Production Event 与公开快照边界覆盖回归。

## Verification

- RED — `pnpm exec vitest run src/renderer/storyboard-workspace-controller.event.test.ts`
  — 1 failed：成功事件后镜头数仍为 `0`。
- GREEN — `pnpm exec vitest run src/renderer/storyboard-workspace-controller.event.test.ts src/renderer/storyboard-workspace-controller.interaction.test.ts src/renderer/storyboard-workspace-controller.test.ts`
  — 3 files、9 tests passed。
- `pnpm typecheck` — passed（Schema 类型重新生成与 TypeScript 构建均通过）。
- `git diff --check` — passed。
- 双轴代码审查：Standards 0 findings；Spec 0 findings。
- 本修复已进入 0.1.7 arm64 App、DMG 与 ZIP；DMG、ZIP、包内版本与打包资产秘密扫描均通过，待用户安装后验证项目 6 的成功结果能立即回到界面。

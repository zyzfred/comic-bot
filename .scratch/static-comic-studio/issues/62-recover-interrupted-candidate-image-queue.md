# 62 — 锁屏中断后恢复候选图队列

**Category:** bug
**Status:** complete
**Blocked by:** 61 — 显式续跑未开始镜头并说明成片素材门禁

## Problem

电脑锁屏或 Chrome 页面失活会使正在生成的候选图终态化为可重试失败。现有“继续生成”只处理从未开始的 `ready` 节点；当其余镜头已完成、只剩这类失败节点时，继续命令错误地拒绝执行，用户只能看到无法继续。

## Acceptance

- [x] 显式“继续生成”会先安全恢复当前 Prompt 权威下所有可重试的失败镜头，再处理未开始镜头。
- [x] 没有已提交检查点的中断可重新生成；已有提交检查点只恢复既有供应商任务，绝不重复提交。
- [x] 锁屏/挂起导致的进行中候选图任务会终态化为可恢复状态，而不是永久占用“生成中”。
- [x] Production Engine 与 Renderer 公开边界有回归测试，且不启动真实 Chrome、即梦或 Electron。

## Verification

- Red：模拟锁屏后的 `browser.page_unavailable` 后，`episode.images.continue` 返回 `images.takeover_not_required`；只剩可重试失败镜头时，生图页没有“继续生成剩余 1 个镜头”。
- Green：Production Engine 覆盖无检查点重试、已有 `submitted` 检查点恢复且不重提、人工接管后新失败不自动重试；Renderer 工作区与控制器边界均覆盖锁屏失败继续。Node 24.18.0 下相应引擎 4 项、Renderer 20 项回归通过，`pnpm typecheck`、`pnpm schema:check`、`pnpm copy:check`、`pnpm secret:scan` 通过。
- 全量：Node 24.18.0 下 `pnpm test` 为 211 个测试文件通过、1 个跳过；2,329 项通过、1 项跳过、0 失败。未启动 Electron、Chrome、即梦或真实渲染流程；未修改测试项目数据。

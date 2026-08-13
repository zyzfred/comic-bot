# 68 — 恢复卡住的分镜提示词编译

**Category:** bug
**Status:** in-progress
**Blocked by:** 67 — 允许压缩旁白末尾一帧解码误差并恢复默认音乐粗剪

## Problem

项目 6 已完成分镜确认，但进入生图阶段后长期停留在“正在编译提示词…”。页面没有候选图，
Agent 控制台显示尚未运行，重试入口不可用，用户无法继续生图。

## Acceptance

- [x] 从项目文件、DAG 与 Agent 事件中确定卡住阶段，不通过手工改写项目状态绕过。
- [x] 已完成或已失败的提示词编译不会让 Renderer 永久保持忙碌状态。
- [x] 可恢复任务保留安全重试入口；不可恢复问题显示稳定的简体中文说明。
- [x] 通过公开 Batch Agent Runner 接缝的红绿回归测试。
- [ ] 使用打包 QA 应用在项目 6 上成功编译全部分镜提示词并进入可生图状态。

## TDD seam

现场证据把故障定位到 Production Engine 下方的公开 Batch Agent Runner：Codex 已完整写出
权威 `RESULT.json`，但 `turn.completed` 会被仍存活的辅助进程拖延，调用方只能等进程退出。
回归测试通过 `BatchAgentRunner.run()` 复刻“权威最终结果已稳定、Provider 终态尚未到达、整个
进程组仍挂起”，只观察运行结果和进程组是否被完整回收。

## Verification

- Project 6 第二次提示词编译在 64 秒时已写出 66/66 条完整结果，原实现直到 287 秒后才返回。
- 0.1.11 首轮打包 QA 暴露原回归与真实协议不符：权威结果在 42 秒时完整写出，`turn.completed`
  尚未到达，未修正的打包应用又等待 217 秒才返回。
- 红灯：新增回归在 500 毫秒后返回 `agent.batch_timed_out`。
- 绿灯：同一回归约 340 毫秒成功，并确认主进程与辅助进程均退出。
- 失败终态红灯：`turn.failed` 后进程组继续存活时，原实现误报 `agent.batch_timed_out`。
- 失败终态绿灯：返回稳定的 `agent.batch_process_failed`，并确认主进程与辅助进程均退出。
- `pnpm exec vitest run tests/agents/batch-process-lifecycle.test.ts tests/agents/batch-provider-results.test.ts tests/node/bounded-regular-file.test.ts`：97/97 通过。
- `pnpm typecheck`：通过。
- `pnpm test -- --maxWorkers=2`：216 个文件通过、1 个跳过；2366 项通过、1 项跳过。
- `pnpm secret:scan`：通过。

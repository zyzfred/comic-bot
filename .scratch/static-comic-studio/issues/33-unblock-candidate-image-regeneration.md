# 33 — 解除候选图恢复与主动重新生成死锁

**Category:** bug
**Status:** complete
**Blocked by:** 32 — 停止正在运行的生图队列

## Problem

候选图协调器把恢复已有 `submitted` 即梦任务、自动重试和用户主动重新生成共用为
同一 `attempts/maxAttempts` 预算。恢复会错误消耗预算，达到上限后用户不能继续恢复，
也不能明确创建新的本镜任务；批量失败项还会被首个上限错误整体截断。页面只要求用户
修改分镜，却没有提供可执行动作。

## Acceptance

- [x] 恢复同一 `submitted` 任务不增加新的提交尝试，也不受历史尝试上限阻止。
- [x] 自动队列仍有单次运行边界和停止能力，但用户主动“重新生成本镜”始终可用。
- [x] 主动重新生成保留已有候选与历史记录，明确创建新 generation，且不会由恢复路径误触发。
- [x] 批量失败项逐镜独立处理；一个镜头失败不能阻止后续镜头恢复。
- [x] 生图页分别提供“继续获取已有结果”和“重新生成本镜”，错误提示不再把用户导向无证据的分镜修改。
- [x] 测试覆盖 Production Engine 命令/查询、项目重开、停止及真实 Renderer 交互 seam。

## Verification

- `tests/project-store/dag-state-store.test.ts`: 历史 `submitted` checkpoint 在旧上限恢复时不增加 attempts。
- `tests/engine/storyboard-prompts.test.ts`: 重开恢复、停止恢复、旧上限恢复和主动新建本镜任务均穿透 Production Engine。
- `tests/main/project-ipc-storyboard.test.ts` 与 `tests/main/preload-candidate-images.test.ts`: 独立 regenerate 命令通过受限桌面边界。
- `tests/renderer/candidate-images-workspace-controller*.test.ts` 与 `tests/renderer/candidate-images-workspace.test.ts`: 批次隔离、逐镜快照采纳和双动作 UI 通过。
- 聚焦 Vitest、TypeScript、Schema 26/26、中文文案 4/4 通过。

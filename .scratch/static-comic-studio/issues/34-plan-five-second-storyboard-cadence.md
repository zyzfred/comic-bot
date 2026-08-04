# 34 — 按锁定旁白规划约五秒分镜

**Category:** bug
**Status:** complete
**Blocked by:** 33 — 解除候选图恢复与主动重新生成死锁

## Problem

分镜 Agent 自由决定镜头数量，合同只验证连续覆盖 Timeline，不验证默认三至五秒节奏。
测试项目3的 301.5 秒旁白因此被均分为 16 个约 18.85 秒镜头并通过批准。当前单次整集
Agent 请求还携带完整 Timeline 并输出完整大 JSON，扩展到约 60 镜时成本与失败面过大。

## Acceptance

- [x] 程序从锁定旁白 Timeline、SRT 段边界与 Beat Map 确定约五秒的目标时间槽；301.5 秒基准约为 60–61 镜。
- [x] 常规生成结果若明显低于目标密度或含无理由的异常长镜头，不能通过 Storyboard 合同。
- [x] Agent 在有界时间窗口内填写镜头视觉内容，合并后连续、无重叠、无空隙覆盖整集。
- [x] 每个窗口只接收相关旁白段和节拍上下文，避免重复传入整集高体积输入。
- [x] 生图提示词与候选图 DAG 使用合并后的权威 Storyboard，逐镜生成和选择行为保持不变。
- [x] 分镜页在批准前展示目标镜头数、当前镜头数和平均时长。

## Verification

- `tests/storyboard/storyboard-cadence.test.ts`: 9,046 帧与 192 段旁白确定性生成 60 个槽、5 个窗口，并贴合字幕/节拍边界。
- `tests/contracts/storyboard-contract.test.ts`: Agent 必须逐槽保留帧边界，窗口只验证自己的连续范围。
- `tests/engine/storyboard-prompts.test.ts`: 301.5 秒 Episode 经 5 次有界 Agent Run 合并为 60 镜，Prompt Manifest 使用合并后的 Storyboard；完整 54 项分镜链回归中发现的问题均已修复并聚焦复验。
- `src/renderer/storyboard-workspace.test.ts`: 页面展示目标、当前和平均镜头时长。
- Node 24.18.0 下聚焦测试、TypeScript 与中文文案检查通过。

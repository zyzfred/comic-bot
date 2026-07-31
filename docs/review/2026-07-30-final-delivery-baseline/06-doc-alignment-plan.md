# 第二阶段文档对齐计划

本文件记录基线审查提出的第二阶段对齐。父任务已并行把多数权威文档更新到工作树；本审查目录不代替这些文档的最终提交与复核。

## 已满足的前置条件

- 13O 已提交为 `20e2a61`。
- 13P 已提交为 `debbffc`。
- Standards 4 项与 Spec 2+1 项已由 `5cd4cfb` 修复并复核无剩余。
- 最终包已从上述源码状态后台重建。
- ZIP/ASAR、架构、Windows/E2E 隔离、13P in-ASAR 与 package secret 796 静态验证通过。

## 仍需如实保留的 pending

- `5cd4cfb` 的最终单 worker desktop-safe full 已运行，但因严重宿主调度失真有界中止，完整门禁未满足；受影响 4 files 136/136 通过不能替代 full。
- 当前最终包从未启动；未经用户新授权不得补跑。
- 真实供应商四项尚未完成；未经逐项费用/操作授权不得执行。
- `/private/tmp/static-comic-studio-next-session-handoff.md` 已从头重生成并绑定文档基线 `8cd72fa`。

## 目标文档与顺序

### 1. 工单、DAG 与验收记录

目标：

- `.scratch/static-comic-studio/issues/13-package-real-provider-acceptance.md`
- `.scratch/static-comic-studio/issues/13o-exclude-windows-node-pty-payload.md`
- `.scratch/static-comic-studio/issues/13p-fail-closed-on-uncertain-minimax-submission.md`
- `docs/delivery-dag.yaml`
- `docs/FINAL_ACCEPTANCE.md`

动作：父任务工作树应固定三次提交、最终包大小/哈希，以及 single-worker full 有界中止、4 files 136/136、其他静态/合同门禁通过且无遗留测试进程的准确证据。父工单继续保留 incomplete full、current-package smoke 与真实供应商未完成项。

### 2. 产品与架构权威

目标：

- `.scratch/static-comic-studio/spec.md`
- `docs/TECHNICAL_ARCHITECTURE.md`
- `docs/DATA_CONTRACTS.md`
- `docs/UI_SPEC.md`
- `docs/copy.zh-CN.json`

动作：上述事实已进入父任务工作树；提交前复核 `narration.submission_uncertain`、`narration.checkpoint_invalid`、保留 checkpoint、source/edit/invalidation 不删除安全证据、精确 retained generation 人工确认，以及 provider 无可靠幂等/对账前不得自动恢复。

### 3. 测试策略与发布运行手册

目标：

- `docs/TEST_STRATEGY.md`
- `README.md`

动作：桌面授权分层与 unsigned/unnotarized ZIP 的安全首次打开说明已进入父任务工作树；默认 desktop-safe 命令、工具链 guard 与 ASAR/package secret verifier 仍是后续代码项。

### 4. 下一会话入口

目标：

- `IMPLEMENTATION_GOAL.md`
- `README.md` 当前状态
- `/private/tmp/static-comic-studio-next-session-handoff.md`

动作：已从同一最终证据写入 commit、工具链、测试结果、ZIP/ASAR 哈希和 current-package smoke 状态；后续不从旧文件逐段拼接。

## 可以立即写成当前事实的内容

- 提交链：`20e2a61`、`debbffc`、`5cd4cfb`。
- ZIP：123,849,411 bytes，SHA-256 `ff9b8b80bc2f5d2007c4ee856ffbaf17482b0bcb68d08f122475f7b460b15e1e`。
- `app.asar`：16,866,777 bytes，SHA-256 `be7c8401edd7173ed9b1da3d31d6c10c03c99c21c4cdfd40cf7a49084fe8b38e`。
- 最终 ASAR 不含 winpty/conpty、Windows/非 arm64 prebuild 或 E2E fixture 入口。
- 13P uncertain code、精确确认字段与中文风险文案已进入 ASAR。
- package secret scan 796 通过。
- 2026-07-30 在 `5cd4cfb` 上运行了排除即梦浏览器适配器、`maxWorkers=1` 的 desktop-safe full；因 6 个宿主调度 timing/timeout failures 主动中止，完整门禁未满足。
- 受影响 4 files 136/136 通过（125.70 秒）；typecheck、Schema 26、copy 4、仓库秘密扫描 597、ticket tracker 1 与 diff 通过；无遗留测试进程。
- 当前包未启动；真实供应商四项未完成。

## 必须等待确认的事实

- 仅在稳定空闲宿主上经明确安排的一次有界 desktop-safe full 的完整结束结果；不得自动或无限重跑。
- 最终包启动、clean profile、native module 与退出结果。
- 真实 MiniMax 与即梦的费用、任务和工件结果。
- 真实 MP4/Delivery Bundle 的媒体属性与哈希。

## 必须先改代码、不能只改文档的项目

- 桌面安全默认测试命令、30 分钟总时限与进程组清理已由 13Q 固化；保留合同防止回归，并在 full 完整结束前保持工单开放。
- 强制 release 工具链版本。
- 将实际 ASAR payload/package secret 检查和 build manifest 纳入标准门禁。
- 若决定分发给其他 Mac，再增加 Developer ID、公证或明确保持本机 unsigned 范围的产品决策。

## 推荐执行顺序

1. 只在稳定空闲宿主上经明确安排执行一次有界 full；不自动或无限重跑。
2. 获得用户新授权，执行一次当前包 smoke。
3. 再进入真实供应商逐项授权链。

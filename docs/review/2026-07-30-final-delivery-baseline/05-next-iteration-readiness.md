# 下一阶段就绪度

## 当前判断

13O、13P 与最终审查修复已提交并进入同一 arm64 Release；P0 已清零，Standards 4 项与 Spec 2+1 项复核无剩余。产品仍不能宣告最终交付，因为 `5cd4cfb` 的单工作线程 desktop-safe full 因严重宿主调度失真被有界中止、完整门禁未满足，当前包未启动，真实供应商四项也未完成。

## 自动化与产物状态

- 已提交：`20e2a61`、`debbffc`、`5cd4cfb`。
- 2026-07-30 在 `5cd4cfb` 上显式排除即梦浏览器适配器、以 `maxWorkers=1` 运行 desktop-safe full；观察到 BGM 3、Agent Profile symlink 1、CLI hanging probe 1、Storyboard checkpoint 1，共 6 个 timing/timeout failures。
- Storyboard 单例约 939 秒、文件约 1,008 秒；为避免继续占用用户机器主动中止，完整 full 不能称为已完成或全绿。
- 受影响 4 files 随后 136/136 通过（125.70 秒）；typecheck、Schema 26、copy 4、仓库秘密扫描 597、ticket tracker 1 与 diff 通过；无遗留测试进程。
- ZIP：123,849,411 bytes，SHA-256 `ff9b8b80bc2f5d2007c4ee856ffbaf17482b0bcb68d08f122475f7b460b15e1e`。
- ASAR：16,866,777 bytes，SHA-256 `be7c8401edd7173ed9b1da3d31d6c10c03c99c21c4cdfd40cf7a49084fe8b38e`。
- ZIP/ASAR、架构、Windows/E2E 隔离、13P in-ASAR 与 package secret 796 均通过。

## 进入最终交付前必须完成的 P0/P1

### P0

无。

### P1

1. 仅在稳定空闲宿主上经明确安排执行一次有界的 `5cd4cfb` single-worker desktop-safe full，并把完整结果与同一提交/产物绑定；不得自动或无限重跑。
2. 刷新 `/private/tmp/static-comic-studio-next-session-handoff.md`，移除 `b8e8c0b` 与旧哈希。
3. 取得用户新授权后，仅执行一次当前最终包的有界启动/退出 smoke。
4. 分别取得真实供应商与费用授权，完成真实 Script Analysis/MiniMax 锁定、即梦过期恢复、一次付费生成、同一真实 Project 的 MP4/Bundle 与哈希。

## 后续应固化的测试与门禁

- 增加 `test:desktop-safe`，默认不启动 Electron、Chrome 或真实 provider。
- 将 Browser adapter、可见 Electron E2E、真实 provider smoke 设为三个明确 opt-in 层级。
- 将实际 ASAR payload、E2E 隔离与 796 文件秘密扫描固化为 release verifier。
- 生成 build manifest，绑定 commit、Node、pnpm、Electron、ZIP/ASAR/helper hash。
- 保留已经落地的 MiniMax response loss、checkpoint gap、restart、invalidation、stale confirmation 与 Renderer 二次确认高层测试。

## 文档对齐状态

1. `docs/FINAL_ACCEPTANCE.md`、`README.md` 与 `IMPLEMENTATION_GOAL.md` 已在父任务工作树写入最终提交、产物和真实 pending 状态，待整批固定与复核。
2. PRD、架构、数据契约、UI、Provider Config 与测试策略已在父任务工作树吸收 MiniMax 安全态和桌面授权边界，待整批固定与复核。
3. `/private/tmp/static-comic-studio-next-session-handoff.md` 仍需最终重生成，不能增量修补旧数字。

## 需要收紧的架构边界

- 把 remote side-effect acceptance 与 local checkpoint commit 作为显式两阶段状态机审查模板。
- 把 release source、artifact 和 evidence 绑定到机器可读 manifest。
- 把实际 archive inspection 提升为标准 release verifier。
- 让可见测试授权进入脚本命名和默认行为，而不只存在于文档或会话。

## 可复用模块与资产

- `ProjectStore` 原子 authority 与 DAG state。
- `UtilityProductionEngine` 的跨进程请求、取消和恢复框架。
- `RemoteNarrationAdapter` 与 MiniMax uncertain submission 状态机。
- `JimengBrowserImageGenerator` 的 paid-click checkpoint。
- `LocalBatchAgentRunner` 的 isolation、stream redaction 和 exact-run lifecycle。
- `MainDeliverySecretScanner` 与安全交付文件助手。
- copy/schema/secret/ASAR policy contracts。

## 分阶段路线

### 阶段 A：自动化封板

先按本次未满足结果刷新权威文档和 handoff；完整 single-worker full 只在稳定空闲宿主上经明确安排做一次有界后台运行，不启动窗口，不自动重跑。

### 阶段 B：经授权运行

执行一次 current-package smoke；若失败，开 durable bug ticket，不扩大真实供应商尝试。

### 阶段 C：真实供应商链

按费用和尝试次数授权依次完成真实 Script Analysis/MiniMax、即梦过期恢复、一次生图、最终 MP4/Bundle。

### 阶段 D：交付封板

记录真实工件哈希并关闭父工单 13；只有全部需求证据为“已证明”后才标记 `/goal` 完成。

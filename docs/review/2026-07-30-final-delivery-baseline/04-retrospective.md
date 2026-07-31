# 最终交付回顾

## 当前设计骨架

项目真正的架构主干不是 Electron 页面，而是一个文件 authority 系统：Renderer 只提交命令和展示 projection；Main 管理主机权限、秘密和外部供应商；Utility 作为 Project 单写者运行 Production Engine；Project Store 用 versioned JSON/JSONL、哈希、原子替换和 checkpoint 保持可恢复状态。Narration Master 控制时间，Timeline 控制结构，其他媒体都是派生或交付工件。

这条骨架已经支撑了从剧本到 Delivery Bundle 的 fixture 全链，也支撑了后续 13B–13P 对竞态、终态、关闭、权限和不确定副作用的持续加固。13O、13P 与最终审查修复已分别固定在 `20e2a61`、`debbffc`、`5cd4cfb`，并进入同一最终静态包。

## 应继续保留的决策

### 文件 Project 而非数据库

透明、可移动、易备份的 Project 是产品价值本身。现有原子写、revision、hash、单写队列和未来版本只读策略已经构成可用基础，不应为查询便利引入数据库。

### 深 Production Engine 与窄 IPC

界面不理解 Codex 参数、MiniMax task、Chrome selector 或 FFmpeg 命令。最终验收中频繁出现的恢复和竞态问题，能够在 coordinator/store/adapter 层修复而不重写 UI，证明该边界有效。

### 权限与可移植配置分离

`production_batch_v1` 只能由本机 fresh probe 签发；Project、Profile、Kimi 或 custom CLI 不能自我授权。这个决定显著降低了移动 Project 成为主机执行载体的风险。

### 把不确定远端副作用建模为状态

即梦的 submitting/submitted checkpoint，以及 13P 的 `narration.submission_uncertain`，都遵循同一原则：远端可能已经发生的付费动作不能被普通 retry 吞没。它应成为显式、持久、generation-bound 的人工决策点。

## 最终验收暴露的结构性问题

### 源码、工单、包和证据尚未由机器绑定

当前包已同时包含 13O、13P 与 `5cd4cfb` 审查修复，先前“包只含 13O”的漂移已经消除。README、FINAL_ACCEPTANCE、IMPLEMENTATION_GOAL 与临时 handoff 已对齐。缺少机器可读 build manifest，仍会让“代码已修”“包已包含”“文档已刷新”依赖人工同步。

### 门禁是命令约定，不是可执行发布策略

仓库有丰富测试，但没有 CI，也没有统一的 release verifier。13Q 已使普通 test/watch 默认无浏览器，把 `test:desktop-safe` 与 `test:browser` 分开，并为 desktop-safe full 加入总时限和进程组清理；该工单仍等待完整 full 证据。Node 版本仍只警告，ASAR 内容和构建来源仍依赖手工审计。最终阶段的风险不是测试数量不足，而是缺少把这些门禁绑定到同一 commit/同一 artifact 的机制。

### 可见 E2E 与共享桌面冲突

连续打开、输入、点击、关闭的压力循环干扰用户工作。停止该测试是正确的，但这意味着发布流程需要设计成一次、有界、经授权的可见 smoke，而不是把压力测试作为默认门禁。

### 共享宿主调度也会扭曲后台门禁

2026-07-30 的 `maxWorkers=1` desktop-safe full 虽然没有启动浏览器，却仍因共享宿主调度严重失真而出现 6 个 timing/timeout failures；Storyboard 单例约 939 秒、文件约 1,008 秒。受影响 4 files 随后 136/136 通过（125.70 秒），支持调度干扰判断，但不等于完整 full 全绿。为避免继续占用用户机器主动中止且确认无遗留测试进程，是比无限重跑更正确的资源边界。发布策略应同时约束可见 UI 和后台运行：只在稳定空闲宿主上经明确安排执行一次有界 full，超时即如实报告未完成。

### 供应商的“成功”与本地持久化之间存在不可消除的缝

MiniMax task 创建、即梦付费点击、下载和本地 checkpoint 跨越不同 authority。网络响应丢失无法用单纯异常重试解决；需要幂等键、远端对账能力，或像 13P 一样 fail closed 并要求人工确认。

## 历史信号

13B–13H 主要修复 DAG join、render inspection、Stage navigation、DAG state 和 Utility shutdown；13I–13N 修复交付契约、批量导入、分析取消恢复、Agent admission 和包元数据；13O–13P 又发现实际 ASAR 与付费副作用缝隙。`5cd4cfb` 进一步关闭 Standards 4 项与 Spec 2+1 项，复核无剩余。这个序列说明架构方向稳定，但“最终交付”会持续找到跨进程、跨文件系统和跨供应商的不确定边界。后续评审应优先审查 authority transfer，而非页面样式或局部代码洁净度。

## 增加变更成本的文档问题

- `/private/tmp` handoff 曾与仓库事实完全脱节；本轮已从头重生成，但仍需持续人工同步。
- 验收数字和哈希手工复制到 README、goal、ticket、FINAL_ACCEPTANCE 多处。
- PRD/架构/数据/UI 文档没有一个统一位置描述“远端副作用不确定态”。
- 测试策略没有把用户的桌面安全边界编码为默认命令。
- 全量门禁没有机器可执行的总时限与宿主稳定性前置条件，容易把调度失真变成无界资源占用。
- 未签名应用缺乏最终用户安装运行说明。

## 下一次大迭代前必须澄清的事实

- v1 是否继续只做本机 unsigned ZIP，还是进入 Developer ID、公证与自动更新。
- MiniMax 是否提供可靠 idempotency key 或 task reconciliation；没有时必须保留人工确认。
- 当前包 smoke 应采用怎样的一次性、可见、不会循环抢焦点的协议。
- 真实供应商验收的费用上限、允许尝试次数和可记录证据格式。
- Kimi/custom production admission 是否永远排除于 v1，还是进入独立隔离项目。

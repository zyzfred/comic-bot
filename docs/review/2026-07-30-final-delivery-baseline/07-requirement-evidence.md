# 需求—证据完成审计

## 判定规则

- **已证明：** 当前权威证据覆盖需求的完整范围。
- **部分证明：** fixture、旧版本、静态检查或部分路径成立，但不足以覆盖当前最终交付。
- **未证明：** 尚无对应运行或工件证据。
- **被当前证据否定：** 当前 artifact 或状态明确不满足需求。

## 证据快照

- 已提交源码：13O `20e2a61`、13P `debbffc`、最终审查修复 `5cd4cfb`
- 审查复核：Standards 4 项与 Spec 2+1 项均已修复，无剩余发现
- 当前包：包含上述修复；ZIP `ff9b8b80…`，ASAR `be7c8401…`
- 自动化：2026-07-30 在 `5cd4cfb` 上运行排除即梦浏览器适配器、`maxWorkers=1` 的 desktop-safe full；严重宿主调度失真导致 6 个 timing/timeout failures，运行主动中止，完整 full gate 未满足
- 聚焦复核：受影响 4 files 136/136 通过（125.70 秒）；typecheck、Schema 26、copy 4、仓库秘密扫描 597、ticket tracker 1 与 diff 通过；无遗留测试进程
- 最后可见 E2E：`e001d7c`，21/21
- 用户边界：未经新授权不得启动 Electron、浏览器自动化或真实供应商

## 产品与架构需求

| 需求 | 权威来源 | 当前证据 | 判定 | 缺口 |
| --- | --- | --- | --- | --- |
| 本地优先 macOS 桌面应用 | PRD、ADR 0001 | Electron/React/TS 源码与 arm64 `.app`/ZIP 存在 | 部分证明 | 当前包未启动 |
| 不使用应用数据库，Project 可移植 | PRD、ADR 0002、Schema | ProjectStore、JSON/JSONL、迁移与历史测试 | 已证明 | 无当前已知缺口 |
| 每 Project 恰好一个 Primary Aspect Ratio | PRD、Schema | Project manifest 与契约测试 | 已证明 | 无当前已知缺口 |
| Source Script 独立且支持批量导入 | PRD、13J | 批量导入实现、原子失败测试 | 已证明 | 真实 Project 只导入了一个验收脚本 |
| Narration Master 为时间权威，Timeline 为结构权威 | ADR 0003、数据契约 | Store/Engine、无效化、Timeline/SRT 测试 | 已证明 | 真实 Narration Master 尚未生成 |
| 单一 Production Engine 深接口 | ADR 0004 | command/query/event、Main/Utility bridge | 已证明 | 无当前已知缺口 |

## Agent 与秘密需求

| 需求 | 权威来源 | 当前证据 | 判定 | 缺口 |
| --- | --- | --- | --- | --- |
| Codex/Kimi/custom 可交互发现 | PRD、Provider Config | CLI discovery、PTY 与设置测试 | 已证明 | 当前包未重新运行 |
| 生产只允许 probe-qualified canonical Codex | PRD、ADR 0008 | `production_batch_v1` admission 与桌面安全测试证据 | 已证明 | 当前本机实际重新探测需运行时证据 |
| Project 不能授予主机权限或释放 secret | ADR 0007/0008、Data Contracts | resolver fail-closed、Secret Slot rejection tests | 已证明 | 无当前已知缺口 |
| 密钥不进入 Project/log/bundle/commit | PRD、架构 | safeStorage、0600/0700、delivery scan、仓库 scan；最终 package secret 796 通过 | 部分证明 | 包扫描尚未成为默认门禁；真实最终 Bundle 未产生 |

## MiniMax 与时间线需求

| 需求 | 权威来源 | 当前证据 | 判定 | 缺口 |
| --- | --- | --- | --- | --- |
| MiniMax 配置、预览、校准、长文本生成 | PRD、Provider Config | fixture/HTTP tests；用户已配置 slot | 部分证明 | 真实预览/生成未运行 |
| 不确定付费提交不得盲重试 | 付费安全不变量、13P | `debbffc` + `5cd4cfb`、跨层测试、13P in-ASAR 静态检查 | 已证明 | 真实 provider 对账能力仍未知，继续 fail closed |
| 真实 Narration Master 可试听并锁定 | 父工单 13 | MiniMax node 仍 pending、0 attempts | 未证明 | 需新的真实供应商与费用授权 |
| Episode 至少五分钟或报告 Manual Padding Gap | PRD | 300 CPM 回退、Timeline/shortfall 测试 | 已证明 | 真实音频未验证 |
| SRT 来自音频对齐 | PRD、ADR 0003 | fixture Narration/Timeline/SRT 测试 | 部分证明 | 真实音频 Timeline/SRT 未产生 |

## Character、BGM、Storyboard 与图像需求

| 需求 | 权威来源 | 当前证据 | 判定 | 缺口 |
| --- | --- | --- | --- | --- |
| 1–3 主角及状态化 Character Design | PRD | Engine/UI/Store 测试与 fixture 全链 | 已证明 | 真实内容质量未验收 |
| 本地 BGM、beat、ducking、rough mix | PRD | 本地 adapter、真实 FFmpeg fixture E2E | 已证明 | 真实 Project 尚未继续到此阶段 |
| Timeline-bound Storyboard 与四种 motion | PRD | Storyboard contracts、fixture shots/render | 已证明 | 真实内容尚未产生 |
| 即梦必须经过专属 Chrome 人工认证 | PRD、ADR 0006 | 用户真实登录、adapter restart 复用、无付费点击 | 部分证明 | 不等同于 release Renderer 全链；过期恢复未验收 |
| 登录过期恢复不重复付费点击 | 父工单 13 | fixture checkpoint tests | 部分证明 | 真实站点过期恢复未执行 |
| 一次真实即梦生成并下载 Candidate | 父工单 13 | 无付费授权、无真实 Candidate | 未证明 | 需要明确一次授权 |
| 保留全部成功候选，候选一默认选中 | PRD | fixture 12 Candidates 与手动改选 | 已证明 | 真实 Candidate 尚无 |

## Render 与 Delivery 需求

| 需求 | 权威来源 | 当前证据 | 判定 | 缺口 |
| --- | --- | --- | --- | --- |
| H.264 2K/30 fps、AAC、字幕成片 | PRD、Release definition | packaged fixture 用真实 FFmpeg 通过 | 部分证明 | 同一真实 Project MP4 未产生 |
| 重启恢复与缓存继续 | PRD | historical packaged E2E、Store/Engine tests | 部分证明 | 13P 新恢复语义尚未在包中运行 |
| 完整 Delivery Bundle 与哈希 | PRD、Data Contracts | fixture Bundle、Schema、文件与媒体验证 | 部分证明 | 真实 Project Bundle 和最终哈希缺失 |
| Delivery 不泄露秘密 | Product constraints | baseline + configured-secret scanners | 部分证明 | 真实最终 Bundle 未产生 |

## UI 与可用性需求

| 需求 | 权威来源 | 当前证据 | 判定 | 缺口 |
| --- | --- | --- | --- | --- |
| 产品文案全部简体中文 | PRD、UI Spec | 中文 copy gate 4/4；最终 ASAR 含 provider-neutral 13P 风险文案 | 已证明 | 当前包 UI 尚未可见 smoke |
| loading/waiting/failed/stale/complete 与恢复动作 | UI Spec | Renderer tests、historical packaged E2E | 已证明 | 当前包未启动 |
| 不显示 raw exception | UI Spec | problem-copy contracts | 已证明 | 无当前已知缺口 |
| 不循环抢占用户桌面 | 用户明确要求 | 自动可见测试已停止；13Q 使普通 test/watch 默认无浏览器，Browser/Electron/provider 明确 opt-in | 已证明（流程与命令边界） | 重型后台 full 仍需稳定空闲宿主上的一次有界安排 |

## Release 与最终交付需求

| 需求 | 权威来源 | 当前证据 | 判定 | 缺口 |
| --- | --- | --- | --- | --- |
| arm64 macOS ZIP 完整 | Release definition | 123,849,411 bytes；SHA `ff9b8b80…`；archive integrity 通过 | 已证明 | 无当前静态缺口 |
| 只携带目标 native payload | 13N/13O | ASAR `be7c8401…` 无 winpty/conpty、Windows/非 arm64 prebuild | 已证明 | 无当前静态缺口 |
| Release 与 E2E fixture 隔离 | Acceptance | 最终 ASAR 无 fixture/E2E 入口，架构隔离通过 | 已证明 | 当前包尚未运行 |
| 当前包从固定源码和工具链可追溯 | Release definition | 提交链与 Node/pnpm、ZIP/ASAR 哈希均记录 | 部分证明 | 缺少机器可读 build manifest 与强制工具链 guard |
| 当前包启动并通过 packaged smoke | Release definition | 只有 `e001d7c` 旧包 21/21 | 未证明 | 需要新授权的一次性 smoke |
| Type/copy/schema/secret/full suite 对最终源码全绿 | Engineering workflow | typecheck、Schema 26、copy 4、repo secret 597、ticket tracker 1、diff 通过；受影响 4 files 136/136 通过。`5cd4cfb` single-worker full 因严重宿主调度失真有界中止 | 部分证明 | 完整 full gate 未满足；仅可在稳定空闲宿主上经明确安排有界运行一次，不得自动重跑 |
| 未签名本地交付范围准确 | FINAL_ACCEPTANCE、README | unsigned/unnotarized 范围与安全首次打开说明已在父任务工作树对齐 | 已证明 | 文档批次尚待固定 |
| 父工单 13 全部完成 | Parent ticket | 自动化安全修复和最终包已形成，current-package smoke 与真实供应商四项仍未完成 | 被当前证据否定 | 新授权的 smoke、真实 providers、真实 artifacts |

## 最终完成判定

目标尚未完成。当前最强证据已经支持“13O/13P 与最终审查修复进入同一静态安全包”以及“受影响 4 个测试文件和静态/合同门禁通过”，handoff 也已刷新；但不支持“`5cd4cfb` 完整 full 全绿”，也不支持“当前包已运行并完成真实供应商生产”。之后仅在稳定空闲宿主上经明确安排执行一次有界后台 full，再取得当前包 smoke 与四项真实供应商证据，才能把最终交付判为已证明。

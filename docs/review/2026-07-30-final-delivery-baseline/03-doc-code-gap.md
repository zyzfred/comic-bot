# 文档—代码差距矩阵

| 文档项 | 对应代码/产物位置 | 当前状态 | 差异描述 | 差异类型 | 影响范围 | 建议动作 |
| --- | --- | --- | --- | --- | --- | --- |
| `/private/tmp/static-comic-studio-next-session-handoff.md` | HEAD、13O/13P/审查修复、最终 ZIP | 已重生成 | 已写入 `5cd4cfb`、文档基线 `8cd72fa`、最终哈希、full 有界中止、授权边界与剩余门槛，旧事实已移除 | 已解决 | 下一会话全部决策 | 保持与验收记录同步 |
| `README.md` 当前 Release | 最终 ZIP/ASAR | 工作树已对齐，待固定 | 已写入 `5cd4cfb`、最终哈希、single-worker full 有界中止且门禁未满足，以及安全首次打开说明 | 已解决 | 交付识别、完整性检查 | 随文档批次提交 |
| `docs/FINAL_ACCEPTANCE.md` 交付物 | 最终 ZIP/ASAR 与提交链 | 工作树已对齐，待固定 | 已记录最终大小/哈希、13P in-ASAR、package secret 796、current-package smoke 未授权、incomplete full 与 4 files 136/136 聚焦复核 | 已解决 | 验收与复核 | 随文档批次提交 |
| `IMPLEMENTATION_GOAL.md` 当前 checkpoint | 13O/13P complete、最终审查修复 | 工作树已对齐，待固定 | 已记录 `5cd4cfb`、最终产物、full 有界中止、136/136 聚焦复核与无遗留进程 | 已解决 | 实施前沿 | 随文档批次提交 |
| 父工单 13 自动化证据 | 13O/13P 工单、delivery DAG | 工作树已对齐，待固定 | 已区分完整 full gate 未满足、当前包未启动与真实供应商四项 | 已解决 | Release frontier | 随文档批次提交 |
| 13N “无 Windows payload” | `forge.config.ts`、13O、最终 ASAR | 已由 13O 补救 | 代码和最终包已满足；旧验收描述若仍归因于 13N 会掩盖修复来源 | 文档过时 | 供应链与包体 | 更新文档 |
| MiniMax 不确定提交语义 | `src/narration/*`、Coordinator、Store、IPC、UI | 代码/包完成，文档工作树已对齐 | PRD、架构、数据契约和 UI 规范已在父任务工作树统一描述 uncertain、invalid checkpoint 与 generation-bound 确认；尚待固定 | 待确认 | 付费安全、恢复 UX、接口 | 更新文档 |
| Standards 4 项与 Spec 2+1 项 | `5cd4cfb` 及新增高层测试 | 已关闭 | 代码复核无剩余；父任务工作树已吸收最终 fail-closed 与 provider-neutral UI 事实 | 待确认 | 安全状态机、UI | 更新文档 |
| “全部自动化发布门槛已通过” | 当前测试记录 | 表述过强 | `5cd4cfb` single-worker full 已运行，但宿主调度严重失真并在 6 个 timing/timeout failures 后为保护用户机器主动中止；4 files 136/136 通过不能替代完整 full | 文档过时 | 发布结论 | 更新文档 |
| `docs/TEST_STRATEGY.md` 的默认 `pnpm test` | `package.json`、JiMeng adapter test | 行为已由 13Q 对齐，发布门禁待完成 | 普通 test/watch 默认排除浏览器；`test:desktop-safe` 单工作线程、30 分钟总时限并清理所属进程组，`test:browser` 明确 opt-in；完整 full 尚待稳定空闲宿主 | 部分待验收 | 桌面干扰、维护流程 | 保持合同测试并完成一次 full |
| Node 24.18.0 / pnpm 10.28.2 发布约束 | `.node-version`、`package.json`、`.npmrc` | 仅记录 | 有版本事实，缺少强制 guard 和 build manifest | 双方不完整 | 可复现构建 | 修正代码 |
| Release package secret scan | `scripts/secret-scan.mjs`、最终 ASAR | 当前 796 文件通过、流程非正式 | 当前包证据成立，但默认扫描未固化相同 archive 检查 | 双方不完整 | 凭据泄漏防回归 | 修正代码 |
| 未签名应用首次运行 | README、签名状态 | 工作树已对齐 | 已加入 Control-click、系统设置与“不关闭 Gatekeeper”说明；尚待文档批次固定 | 待确认 | 安装与支持成本 | 更新文档 |
| 构建来源绑定 | `5cd4cfb`、最终 ZIP/ASAR | 人工可追溯 | 提交与最终哈希已有记录，但没有机器可读 manifest 自动校验 | 双方不完整 | 发布复现、审计 | 修正代码 |
| 当前包启动与真实供应商结果 | 父工单 13 | 未执行 | 必须由新授权的真实运行产生，不能由文档补齐 | 待确认 | 最终交付 | 保留待后续决策 |
| 完整 desktop-safe full | `5cd4cfb` 测试记录 | 门禁未满足 | 受影响 4 files 136/136、typecheck、Schema 26、copy 4、secret 597、ticket tracker 1 与 diff 通过；完整运行因严重宿主调度失真有界中止，无遗留测试进程 | 证据不完整 | Release 自动化 | 仅在稳定空闲宿主上经明确安排有界复跑一次 |

## 已对齐且应保持的文档—代码事实

- Project 使用可移植文件而非应用数据库。
- Narration Master 与 Timeline 的 authority 顺序。
- 生产 Agent 只接受应用签发 `production_batch_v1` 的 probe-qualified Codex。
- Kimi 与 custom CLI 只用于 Agent 控制台。
- 即梦必须使用应用专属 Chrome Profile，不复制其他浏览器 Cookie。
- 13O 排除 winpty/conpty 与非目标原生负载；13P 对不确定付费提交 fail closed。
- 当前交付形式是未签名、未公证的本地 macOS ZIP。
- fixture、静态包与真实账号证据必须明确分层。

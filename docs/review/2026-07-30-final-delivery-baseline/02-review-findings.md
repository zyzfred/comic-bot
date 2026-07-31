# 审查发现

## P0

无遗留 P0。

13P 初审发现的 MiniMax 不确定付费提交风险已由 `debbffc` 修复；Standards 审查的 4 项与 Spec 审查的 2+1 项已由 `5cd4cfb` 修复并再次复核，未发现剩余项。最终 `app.asar` 已包含不确定态代码、精确 generation 确认字段与中文风险文案。

## P1

### F-01 当前最终包尚无本版本启动证据

- **严重级别：** P1
- **领域：** 测试 / 运维
- **现象：** 最后一次完整可见 Electron E2E 是 `e001d7c` 的 21/21。包含 13O、13P 与最终审查修复的当前包按用户桌面边界从未启动。
- **证据：** `docs/FINAL_ACCEPTANCE.md` 的 current-package smoke 状态；当前 Release ZIP `ff9b8b80…`；用户明确要求未经新授权不得启动窗口、Playwright 或浏览器自动化。
- **影响：** 静态包完整性不能证明 Main/Utility 启动、native module 加载、clean profile、退出清理或当前 UI 的真实运行行为。
- **建议：** 只在用户重新明确授权后，对最终包执行一次有界、非循环的打开/退出 smoke；不做压力循环，不自动进入供应商流程。
- **是否需要同步更新文档：** 是，结果只能在真实运行后写入。
- **置信度：** 高

## 已关闭的文档发现

### F-02 下一会话交接文件曾严重过时，现已关闭

- **严重级别：** 已关闭（原 P1）
- **领域：** 文档
- **现象：** 旧文件曾记录 `b8e8c0b`、旧 ZIP 和旧测试数字；本轮已从头重生成。
- **证据：** 当前 handoff 写入 `5cd4cfb`、文档基线 `8cd72fa`、最终 ZIP/ASAR、full 有界中止、授权边界与六项剩余门槛，旧事实检索无结果。
- **影响：** 已解除下一会话回退到旧提交、旧哈希或越过桌面边界的风险。
- **建议：** 后续只在验收事实变化时同步更新，不从旧版本增量拼接。
- **是否需要同步更新文档：** 已完成。
- **置信度：** 高

## P1（续）

### F-03 父工单 13 的真实供应商交付仍未完成

- **严重级别：** P1
- **领域：** 测试 / 运维 / 产品
- **现象：** 专属即梦 Profile 的真实登录和复用已完成，MiniMax 已配置；成功的真实 Script Analysis/MiniMax 锁定、即梦真实会话过期恢复、一次明确授权的付费生图，以及同一真实 Project 的 MP4/Delivery Bundle 尚无完整证据。
- **证据：** `.scratch/static-comic-studio/issues/13-package-real-provider-acceptance.md`；`docs/FINAL_ACCEPTANCE.md`；临时 handoff 的 remaining human gates。
- **影响：** fixture 与静态包不能证明真实账号、页面漂移、计费、供应商响应和真实长媒体链。
- **建议：** 当前包静态与自动化门禁收口后，按费用和次数逐项请求新授权；不自动重试，不把一次授权扩展到下一项。
- **是否需要同步更新文档：** 是，必须基于真实运行证据。
- **置信度：** 高

### F-04 当前源码的单工作线程全量门禁未完成

- **严重级别：** P1
- **领域：** 测试 / 运维
- **现象：** 2026-07-30 在 `5cd4cfb` 上显式排除即梦浏览器适配器、以 `maxWorkers=1` 运行 desktop-safe full。宿主调度严重失真，观察到 6 个 timing/timeout failures：BGM 3、Agent Profile symlink 1、CLI hanging probe 1、Storyboard checkpoint 1；Storyboard 单例约 939 秒、所在文件约 1,008 秒。为避免继续占用用户机器主动中止，运行既不完整也不能称全绿。
- **证据：** 本轮单 worker 运行记录；随后受影响 4 个测试文件 136/136 通过（125.70 秒）；typecheck、Schema 26、copy 4、仓库秘密扫描 597、ticket tracker 1 与 diff 通过；无遗留测试进程。
- **影响：** 聚焦复跑支持“这些失败与严重宿主调度相关”，但不能证明 `5cd4cfb` 的完整 desktop-safe full 门禁已经结束并通过。
- **建议：** 仅在稳定空闲宿主上经明确安排执行一次有界后台 full；不自动重试，不以循环运行占用用户机器。完成前保持 Release full gate 未满足。
- **是否需要同步更新文档：** 是，所有验收入口必须区分“受影响文件全绿”与“完整 full 未完成”。
- **置信度：** 高

## P2

### F-05 发布工具链已记录但未强制执行

- **严重级别：** P2
- **领域：** 运维
- **现象：** `.node-version` 与 `package.json.engines` 指定 Node 24.18.0，发布记录使用 pnpm 10.28.2，但 pnpm 的 engine check 仍可只产生警告，也没有机器可读 build manifest。
- **证据：** `.node-version`、`.npmrc`、`package.json`、13O/13P Verification。
- **影响：** 后续维护者可能用不同工具链重建；提交、工具链和产物的绑定仍靠人工记录。
- **建议：** 增加 release preflight guard，并生成包含 Git commit、Node、pnpm、Electron、ZIP/ASAR/helper hash 的 manifest。
- **是否需要同步更新文档：** 是。
- **置信度：** 高

### F-06 默认测试命令没有固化桌面安全边界，行为已关闭、发布门禁待完成

- **严重级别：** 行为已关闭（原 P2）；13Q 仍为 `in-progress`
- **领域：** 测试 / 运维
- **现象：** 13Q 已使 `pnpm test` 与 `pnpm test:watch` 默认排除 JiMeng Browser Adapter，并提供带 30 分钟总时限、单工作线程和进程组清理的 `test:desktop-safe`。
- **证据：** 公共 package-command plan 合同与超时进程组合同均先红后绿；focused contract 2/2 通过，浏览器合同只由 `pnpm test:browser` 明确命名。
- **影响：** 普通维护测试不再隐式启动 Chrome；浏览器、Electron 与真实 provider 保持独立 opt-in。
- **建议：** 保持合同测试，禁止把浏览器合同重新并回普通命令；13Q 只在一次完整 desktop-safe full 结束后关闭。
- **是否需要同步更新文档：** 行为文档已完成；全量证据待补。
- **置信度：** 高

### F-07 包内秘密扫描已通过但尚未成为标准门禁

- **严重级别：** P2
- **领域：** 安全 / 测试
- **现象：** 最终包的 796 文件秘密扫描为零命中，但默认 `secret:scan` 仍主要面向仓库、diff 与测试报告，ASAR/package 解析依赖本轮专门命令。
- **证据：** `scripts/secret-scan.mjs`；13P Verification；最终 ASAR 静态检查。
- **影响：** 当前包安全证据成立，但后续 Release 可能遗漏同等包内检查。
- **建议：** 将 ASAR 文本枚举、禁止路径和秘密模式扫描加入统一 release verifier。
- **是否需要同步更新文档：** 是。
- **置信度：** 高

### F-08 缺少 CI 与同一 Release 的证据绑定

- **严重级别：** P2
- **领域：** 测试 / 运维
- **现象：** 仓库没有 CI 定义；提交、测试、包与文档证据靠本机会话串联。`5cd4cfb` 单 worker desktop-safe full 因严重宿主调度失真被有界中止；受影响 4 files 136/136 通过，但完整 full gate 仍未满足。
- **证据：** 仓库 CI inventory；本轮测试记录；13O/13P 工单。
- **影响：** 局部绿灯可能被误写成最终整套门禁，后续改动也缺少自动防回归。
- **建议：** 在不启动窗口的 CI/本机 release job 中绑定有界的单 worker full、type、Schema、copy、secret、package verifier 与同一 commit；超出时间预算即报告未完成，不自动或无限重跑。
- **是否需要同步更新文档：** 是。
- **置信度：** 高

### F-09 未签名本地交付说明正在对齐，尚待固定

- **严重级别：** P2
- **领域：** 文档 / 运维
- **现象：** 当前范围仍是 unsigned/unnotarized 本地 ZIP。父任务工作树中的 README 已对齐最终提交/哈希，加入 Control-click、系统设置与“不关闭 Gatekeeper”的安全说明，但该文档批次尚未固定。
- **证据：** 当前 `README.md` 工作树；package signing 状态；最终 ZIP `ff9b8b80…`。
- **影响：** 在文档提交前，旧提交仍不具备这份最终用户说明；若未来面向其他 Mac 分发，本机 unsigned 流程也不能替代 Developer ID/公证决策。
- **建议：** 随父任务文档批次提交并复核首次打开说明；若扩大分发范围，另立签名/公证工单。
- **是否需要同步更新文档：** 是。
- **置信度：** 高

## 已关闭的审查发现

- 13O：`20e2a61` 排除完整 winpty/conpty 根并加入回归合同；最终 ASAR 不含 Windows 或非 arm64 原生负载。
- 13P：`debbffc` 覆盖 provider response loss、Utility response loss、checkpoint write gap、重启、无效化、IPC、Renderer 与 generation-bound 确认。
- 最终审查：`5cd4cfb` 关闭 Standards 4 项和 Spec 2+1 项，包括缺失 checkpoint 的持久 fail-closed、提交安全问题不被瞬时 UI 错误覆盖、严格 IPC 组合校验及相应高层测试；复核无剩余发现。
- 最终包：ZIP/ASAR、架构、Windows/E2E 隔离、13P in-ASAR 与 package secret 796 均通过静态验证。
- 13Q 行为：普通测试与 watch 默认排除浏览器合同，`test:desktop-safe` 的总时限/进程组清理与 `test:browser` 的副作用边界由公共命令合同固定；工单状态保持开放直到 full gate。

## Mutation / Invariant Audit

### 已审查的最高风险写路径

- MiniMax 创建付费任务、远端响应丢失、task ID checkpoint、Utility 边界丢失与重新提交。
- 即梦付费点击前后 checkpoint 与登录过期恢复。
- Agent run 取消、重新运行和结果发布。
- Project authority 原子写、DAG state 更新与 invalidation。
- Delivery Bundle 跨目录复制、发布和失败残留。

### 已确认的不变量

- Portable Project 不能授予主机生产权限或释放 Secret Slot。
- Agent 自动生产只接受 fresh probe 后的 canonical Codex。
- MiniMax uncertain generation 与 invalid checkpoint 都不能进入普通 retry；source/edit/analysis invalidation 不删除付费安全证据。
- MiniMax replacement generation 只能由精确 retained generation ID 的独立人工确认触发。
- 即梦在 paid click 前持久化 submitting checkpoint；submitted checkpoint 恢复不重复点击。
- Delivery export 不跟随 symlink，不覆盖既有 bundle，失败残留保留为证据。

### 仍需外部证据的边界

- MiniMax 是否提供可靠 idempotency 或 task reconciliation 仍未知；在此之前必须保留人工 fail-closed。
- 当前包的 Main/Utility/native 启动与退出尚未运行。
- 真实即梦过期恢复与一次付费提交仍需逐项新授权。

## 值得保留的实现

- 高稳定接口测试优先于私有函数测试。
- 供应商专属行为没有泄漏到 Production Engine 的公共领域模型。
- 文件 Project、内容哈希、原子替换和单写者使恢复状态可审计。
- 13O 把验证从 Forge policy 提升到实际 ASAR 清单。
- 13P 把不确定远端副作用建模为独立业务状态，而非模糊的 retryable error。

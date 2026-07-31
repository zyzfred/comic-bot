# 最终交付验收记录

## 结论

截至 2026-07-31（Asia/Shanghai），隔离 E2E fixture、完整生产 DAG、真实
FFmpeg 渲染、重启恢复与 Delivery Bundle 均已有自动化证据。当前未使用
Developer ID 签名、未经 Apple 公证的 macOS 候选交付由 Release 源码提交
`8700ba7` 在隔离副本中完整构建：DMG 为
主交付，ZIP 为备用，两者的完整性、arm64 架构、包体隔离与哈希均已静态验收。
用户在旧候选包中先发现“当前项目”和“Agent”侧栏项不可点击，随后又发现第一步
剧本分析失效；当前候选已包含 13R 侧栏、13T Codex 解释器 PATH、13U 严格
输出 Schema 与 13V 有界本地失败诊断。2026-07-31，用户明确授权启动的是上一
候选 `8f8b9a0`，并且只执行一次真实 Codex 剧本分析：`当前项目`与`Agent`侧栏
均可点击，既有 Project 成功打开；分析最终失败且未重试。当前 `8700ba7` 候选
尚未启动，也没有第二次真实供应商调用。最终单工作线程的无浏览器全量回归曾
因宿主调度严重失真而主动中止，既未通过也未完整结束；因此本记录不把当前源码
的自动化门槛表述为全部通过。

用户已要求停止会抢占桌面焦点的可见 Electron 压力测试。最后一次完整可见
Electron E2E 在 `e001d7c` 上 21/21 通过；其后的变更主要通过无窗口 TDD、
静态审查、DMG/ZIP 完整性检查和后台打包验收。上一包的单次人工启动和真实
Codex 分析由用户另行明确授权，不是自动化 E2E；该次分析没有调用 MiniMax、
即梦或浏览器自动化。当前包的构建和验收均未启动 Electron 或供应商。

Ticket 13 仍保持 `in-progress`：应用专属 Chrome 中的真实即梦登录与会话
持久化已由用户在本机完成，MiniMax 也已由用户在应用内配置；成功的真实剧本
分析与 MiniMax 旁白、登录过期恢复、一次明确授权的即梦生成，以及同一真实
Project 的最终产物哈希仍待验收。fixture 结果不替代真实供应商证据。

## 交付物

| 交付物 | 路径 | 大小 | SHA-256 |
| --- | --- | ---: | --- |
| macOS DMG（主交付） | `release/8700ba7/静态漫工作台-0.1.0-arm64.dmg` | 123,054,012 bytes | `5f14a0d709bf75c4103bce4ac92f6f16d8fb71c7973198e8e4a1c5abc4060f9a` |
| macOS ZIP（备用） | `release/8700ba7/静态漫工作台-darwin-arm64-0.1.0.zip` | 123,853,279 bytes | `ffc5a701e4311d17905322f81afef5a9b1cd691a1bf4a38b401c5bb444631f34` |
| DMG/ZIP 内 macOS 应用 | `静态漫工作台.app` | — | `app.asar`: `7d562589a3ea756d2a87944e8819b122d75a59bcc820d76b8c7851b96a640358` |

- 应用名：`静态漫工作台`
- Bundle ID：`com.staticcomic.studio`
- `app.asar`：16,877,905 bytes
- 安全交付文件助手 `static-comic-safe-delivery-fs`：54,960 bytes，arm64，
  具有可执行权限；SHA-256
  `a9df84beb4681de6746cfe2e7efb542c6515a1e747782fbd620f0bfabfbda695`
- `Info.plist` 的系统权限说明均为简体中文，且
  `NSAllowsArbitraryLoads=false`。
- `node-pty` 只保留 Darwin arm64 的 `pty.node` 与 `spawn-helper`；包内没有
  Windows winpty/conpty 树、Windows 预构建或非 arm64 Darwin 预构建。
- 18 个包内 Mach-O 均验证为 arm64；ASAR 不包含 fixture 或 E2E 入口，包含
  13P 的不确定提交保护、13R 的`当前项目`与`Agent`可点击侧栏、13T 的受信
  Codex 解释器 PATH、13U 的 `staticcomic-batch/v3` 严格 Schema 编译器，
  以及 13V 只写入 Application Support 的有界本地失败诊断。
- DMG 完整性：`hdiutil verify` 报告 VALID；只读挂载包含 arm64 Release app
  与 `Applications -> /Applications` 拖拽入口。
- ZIP 完整性：`unzip -tq` 通过；DMG 与 ZIP 内的 `app.asar` 哈希一致。
- 交付形式：DMG 只是主交付容器，绝不代表 Developer ID 签名或 Apple 公证；
  签名、公证、自动更新与 App Store 分发不属于第一版范围。
- 应用级严格代码签名校验不会通过；本记录不把 linker ad-hoc 标记误报为
  Developer ID 签名或公证。

## Release 与 fixture 隔离

- Release：`静态漫工作台` / `com.staticcomic.studio`
- Fixture：`静态漫工作台 E2E` / `com.staticcomic.studio.e2e`
- Fixture `app.asar`：20,019,262 bytes，SHA-256
  `75b24e55c0f917829449d99f9cff7fbdc9ccb9f9280ee20efc7067a76965d2c3`
- 当前 Release `app.asar` SHA-256 为
  `7d562589a3ea756d2a87944e8819b122d75a59bcc820d76b8c7851b96a640358`；
  ASAR 静态清单不包含 fixture 或 E2E 入口。
- 两者使用独立入口、应用名、Bundle ID 与输出目录。fixture 打包脚本具有
  打包前后保护 Release 哈希的机制；本轮没有重建或启动 fixture。

## 验收环境

- macOS 26.3（25D125），arm64
- Node.js 24.18.0
- pnpm 10.28.2
- Electron 43.2.0
- Chrome 150.0.7871.187
- FFmpeg / ffprobe 8.0.1

## 自动化发布门槛

| 门槛 | 结果 |
| --- | --- |
| 无浏览器全量单元/集成测试 | 2026-07-30 对 `5cd4cfb` 执行显式排除即梦浏览器适配器、`maxWorkers=1` 的全量。宿主调度严重失真，观察到 6 个 timeout/时序失败：BGM 3 项、Agent Profile symlink 1 项、CLI hanging probe 1 项、Storyboard checkpoint 1 项；Storyboard 单例约 939 秒、该文件约 1,008 秒。为避免继续占用用户机器而中止整轮，不能报告全量通过或完整。随后同一 4 个受影响文件以 `maxWorkers=1` 聚焦复跑，4/4 个文件、136/136 项通过，用时 125.70 秒；无遗留 Vitest 或测试运行进程。全量门槛仍未满足，只能在稳定空闲宿主上经明确安排后重跑，不得自动或无限重跑 |
| 13P 聚焦回归 | 跨层 12 个测试文件、213 项通过；审查修复 7 个测试文件、119 项通过 |
| Electron E2E | `e001d7c`：21/21 通过；完整 packaged DOM 生产链 11.8 秒 |
| 连续链稳定性 | 早期修复基线曾 20/20；后续共享桌面压力运行暴露关闭竞态并按用户要求停止；其后未再运行可见压力测试 |
| 当前包静态验收 | 由 `8700ba7` 使用 Node.js 24.18.0、pnpm 10.28.2 在隔离副本完整 Make；DMG VALID、只读挂载结构、ZIP 完整性、DMG/ZIP/构建目录的 ASAR 哈希一致、Info.plist 中文/ATS/ASAR integrity、18 个 Mach-O arm64、助手权限、Windows/non-arm64 排除、13R/13T/13U/13V 与 ASAR/fixture 隔离通过 |
| 最终包启动冒烟 | `e001d7c` 的历史 Release 启动 2/2 通过。上一候选 `8f8b9a0` 于 2026-07-31 经用户明确要求从只读 DMG 人工启动，`当前项目`与`Agent`侧栏均可点击，既有 Project 成功打开；唯一一次真实 Codex 分析以 `agent.batch_process_failed` 结束。当前 `8700ba7` 候选尚未启动，因此不能报告当前包启动或真实分析冒烟通过 |
| TypeScript | 当前源码 `pnpm typecheck` 通过 |
| 聚焦无窗口合同 | 13T 通过 3 个文件/53 项；13U 通过 7 个文件/149 项；13V 通过 7 个文件/103 项，原生助手通过 1 个文件/17 项；均未启动 Electron、浏览器或供应商 |
| Schema | 26/26 通过 |
| 中文文案 | 4/4 通过 |
| 秘密扫描 | 当前仓库 612 个文件通过；当前 `.app` 与 ASAR 解包联合扫描 1,072 个文件通过 |
| 工单契约 | 1/1 通过 |
| 差异检查 | `git diff --check` 通过 |
| 独立代码审查 | 13Q、13R 与 13S 的既有复审无剩余项；13U 各审查轴为 0；13V 最终 Spec、Standards 与安全/崩溃确认均为 0 项发现。真实供应商、当前包启动与共享全量仍是验收门槛 |

完整 E2E 只通过界面触发生产动作：配置 MiniMax、导入并分析剧本、生成并
确认角色、生成并锁定旁白、生成分集、导入 BGM、保存混音与生成粗剪、生成
并确认分镜、浏览器认证、生成候选图、手动改选、渲染、重启和导出素材包。
Bridge 调用只读取状态、ID 与修订。

## 完整生产链证据

- Project：format v2，可创建、重启后重开并迁移旧版本；未来版本只读。
- 时间基准：1 秒可播放 MP3 旁白夹具，32 kHz、单声道；锁定后生成 30 帧
  Timeline，并记录 8,970 帧人工补齐缺口。
- 角色与 BGM 两条并行支线无论完成顺序，Storyboard 都无需重开即可解锁。
- Storyboard：3 个镜头，人工确认后生成 Prompt Manifest。
- 浏览器认证：界面强制经过
  `login_required → 打开 Chrome → 我已登录 → ready`；认证跨真实
  Main↔Utility bridge，登录资料只属于应用专属 Chrome Profile。
- 候选图：3 个镜头 × 4 张，共 12 张；镜头 1 手选候选 2，镜头 2/3 默认
  候选 1。
- 成片：真实 FFmpeg 生成并验证 H.264、1440×2560、30 fps、AAC 48 kHz
  双声道、`mov_text` 字幕的 MP4。
- Delivery Bundle：包含 final video、base/final timeline、SRT、BGM mix、
  12 张候选图与 Selection Manifest；Schema、文件存在性、可播放性、媒体
  属性与秘密扫描全部通过。
- 20 节点概念 DAG 中，P00/P10 分别由 Project/Source Manifest 承担；P35
  角色批准折叠在 Character Catalog ready/approved 与
  `characters.extract` 生命周期中；其余生产节点均在 `dag/state.json`
  验证为终态，`ready` 也被视为未完成。

自动化验收使用短媒体以控制运行时间，测试结束后删除临时 Project；它证明
产品机制与真实编码链，不构成真实供应商内容交付。

## 验收素材

- 剧本：`资产/剧本/凡人1-out.txt`
  - 1,791 个 Unicode 字符
  - 300 字/分钟回退估算约 5.97 分钟
  - SHA-256：`1371318400cf6d6c2d30c268329e96ac33c31c9168fa22397d8bda24c85a88c5`
- BGM：`/private/tmp/static-comic-acceptance-bgm.wav`
  - 360 秒，15,876,078 bytes
  - SHA-256：`d3f1787f0988856c672eaec607af21140ab2180c6c8b93f884ad35c1faadaf9f`

## 浏览器认证与真实供应商门槛

即梦真实流程必须使用应用打开的专属可见 Chrome Profile。Codex 内置浏览器、
默认 Chrome 或其他 Profile 中的登录均不能绕过认证步骤；应用不读取、不复制
Cookie，也不把认证数据写入 Project、日志或 Delivery Bundle。

当前真实验收状态：

- 2026-07-30，用户在应用专属 Chrome Profile 中亲自完成即梦登录；生产
  适配器在用户确认后返回 `ready`，全过程未提交生成。
- 关闭适配器并重新启动独立验收后，同一专属 Profile 直接恢复为 `ready`；
  证明登录会话可跨适配器重启复用，且未借用 Codex 内置浏览器或默认 Chrome
  的 Cookie。
- 验收运行的是源码提交 `2a79c91` 中的生产适配器入口
  `scripts/manual-jimeng-smoke.mjs`，与应用共用同一专属 Profile，不等同于
  在 release Renderer 内完成真实站点的完整生产行程。首次人工接管后的输出为
  `验收通过：即梦页面已就绪，未提交任何生成。`；独立重启后的输出相同，且
  不再要求登录。该入口及即梦生产适配器从 `2a79c91` 到当前 Release 源码
  `8700ba7` 无差异。
- 尚未获得一次真实付费生图授权，因此没有执行付费点击。
- 2026-07-30，用户亲自在当时的 release 验收包（不是当前 `8700ba7` 包）的
  `设置 → 服务与密钥 → MiniMax` 中完成配置；界面只显示`已配置`，验收过程
  未读取、导出或记录密钥值。
- 验收剧本 `凡人1-out.txt` 已复制进真实 Project，Project 副本与源文件
  SHA-256 均为
  `1371318400cf6d6c2d30c268329e96ac33c31c9168fa22397d8bda24c85a88c5`。
- 2026-07-31 上一候选 `8f8b9a0` 运行之前，两个真实 Project 的脱敏持久化元数据各记录
  2 次 Codex 剧本分析：第一个 Project 依次为约 600 秒的
  `agent.batch_timed_out` 与约 65 秒的 `agent.batch_process_failed`；第二个
  Project 依次为约 64 秒与约 2.1 秒的 `agent.batch_process_failed`。这些运行
  均未发布分析结果。
- 2026-07-31，用户明确授权从只读 DMG 启动 `8f8b9a0`，并且只执行一次真实
  Codex 剧本分析。Codex 0.146.0 与 `staticcomic-batch/v3` Adapter 从
  `2026-07-31T05:43:23.814Z` 运行至 `2026-07-31T05:43:53.491Z`；当前 DAG 的
  attempts 从 3 增至 4，终态为 `agent.batch_process_failed`，失败后没有重试。
  Narration 保持 `pending`、attempts 为 0；该次受限运行调用 MiniMax 0 次、
  即梦 0 次、浏览器自动化 0 次，且没有发布分析结果。
- 13T 通过无供应商公开 Runner 回归确定性复现了最新 Finder PATH 缺失 `node`
  的边界；13U 通过本地 loopback 与无供应商回归发现 Codex 严格输出 Schema
  不兼容。实现和验证两项修复时均未调用真实供应商，也未自动重试历史运行。
- 当前 `8700ba7` 候选加入 13V 安全诊断：只允许记录 Schema 版本、Run ID、
  时间、退出码、规范化信号与协议阶段，写入 Application Support，不进入
  Project，也不保留 Source、Skill、prompt、response 或原始 stdout/stderr。
  该候选已完成构建与静态验收，但没有启动；上一轮授权已经耗尽，没有第二次
  Codex 调用。
- 当前失败后，以虚构输入执行的 localhost loopback 在不读取 Project、不连接
  外部供应商的条件下通过；它只证明受控本地链路可完成，不足以判断本次真实
  `agent.batch_process_failed` 的根因。持久化记录按设计不保留原始 stderr，
  因此本记录不对真实失败作无证据归因。
- 当前 Project 的 MiniMax 旁白节点仍为 `pending`、尝试次数为 0，因此预览、
  校准和正式旁白均未调用。应用未提供供应商账单数据，验收记录不推断上述
  Codex 尝试是否产生实际费用。

用户需完成：

1. 在稳定空闲宿主上经明确安排后，单次完成无浏览器、单工作线程完整全量测试；
   若再次出现严重宿主调度失真则停止并报告，不得循环重试。
2. 获得新的桌面操作授权后，从 DMG 单次启动当前 `8700ba7` 候选，完成不调用
   供应商的有界启动检查。
3. 获得新的真实供应商操作授权后，在当前 release 应用内分析验收剧本；成功后
   再生成、试听和锁定真实 MiniMax 旁白。
4. 在不执行额外付费点击的前提下，验证真实即梦会话过期后回到中文人工接管
   并可恢复。
5. 明确授权一次真实即梦付费生成，下载至少一张候选图。
6. 用真实素材继续渲染并导出 Delivery Bundle，再记录 Narration Master、
   Candidate、MP4 与 Delivery Manifest 哈希。

若即梦受验证码、账号权限或页面漂移阻塞，只记录时间、稳定问题码、中文提示、
操作按钮和脱敏截图；不得记录 Cookie、手机号、昵称、API Key 或其他凭据。

真实登录过期恢复仍不得用 fixture 代替：已有测试证明机制会回到中文人工接管、
保留 checkpoint 并避免第二次付费点击，但 Ticket 13 要求再以真实站点验证一次。

真实 Codex 超时暴露了恢复文案缺口：运行终态准确持久化为
`agent.batch_timed_out`，但界面曾泛化成“检查剧本整理 Agent 的设置”。13C
已增加专属的“剧本分析超时”提示，说明运行已停止、原剧本未改，并引导确认
命令行程序能够连接服务；它不重试也不改变真实供应商失败事实。

## 发布缺陷与审查

- [13B — Unlock Storyboard when parallel prerequisites converge](../.scratch/static-comic-studio/issues/13b-unlock-storyboard-without-reopen.md)
  - 根因：并行 DAG 缺少稳定 join barrier，命令层懒创建掩盖了 Renderer 阻塞。
  - 修复提交：`2a79c91`
  - 回归：DAG 60/60、无重开 packaged E2E、两种完成顺序与既有 pending
    lifecycle 均覆盖。
- 打包审查发现的终态 `ready` 漏检、中途重开、伪 MP3 与传递依赖问题均在
  `2a79c91` 中关闭。
- [13C — Name Script Analysis timeout in product recovery copy](../.scratch/static-comic-studio/issues/13c-name-script-analysis-timeout.md)
  - 真实 Codex 分析在 600 秒边界超时，DAG 与进程清理正确，但 UI 错误指向
    Agent 设置。
  - 修复后专属显示`剧本分析超时`与命令行服务连接恢复路径；不增加自动重试。
  - 修复提交：`85678ca`；工单依赖修正：`10129bb`。
- [13D — Block Rhythm Inspector while busy](../.scratch/static-comic-studio/issues/13d-block-rhythm-inspector-while-busy.md)
  - Rhythm 加载、导入、保存或生成期间统一禁用 Inspector，避免编辑与异步结果
    互相覆盖。
  - 修复提交：`fd3a5ee`。
- [13E — Linearize active Render inspection](../.scratch/static-comic-studio/issues/13e-linearize-render-inspection.md)
  - 运行结束与运行启动两个方向均以生命周期代次重取稳定快照；严格 Schema
    校验保持不变，持续抖动返回可重试 `render.authority_changed`。
  - 修复提交：`52d9ba9`、`1f35788`；测试泛化：`800d470`、`5f05e92`。
- [13F — Disable Stage navigation during protected operations](../.scratch/static-comic-studio/issues/13f-disable-stage-navigation-during-protected-operations.md)
  - Rhythm 与 Storyboard 受保护操作期间使用原生 disabled Stage 按钮，终态后
    在同一挂载实例恢复。
  - 修复提交：`f33e39e`；packaged 回归：`f6f68dd`、`62ad6df`。
- [13G — Linearize DAG state inspection](../.scratch/static-comic-studio/issues/13g-linearize-dag-state-inspection.md)
  - `dag/state.json` 公共读取与写入共享串行 authority，内部重入避免死锁，
    消除原子 rename 窗口中的 `dag_state.conflict`。
  - 修复提交：`70e1da3`。
- [13H — Wait for the Production Utility to exit on shutdown](../.scratch/static-comic-studio/issues/13h-wait-for-utility-exit-on-shutdown.md)
  - Main 收到 shutdown acknowledgement 并发送 kill 后，对真实 PID 等待
    `exit` 或 2 秒边界；`kill()` 返回 true/false 均覆盖。
  - 修复提交：`b8e8c0b`；无界面 Utility/shutdown 聚焦测试 79/79。
- [13I — Reconcile final delivery contracts and ticket evidence](../.scratch/static-comic-studio/issues/13i-reconcile-delivery-contracts.md)
  - 补齐 production DAG 的 `human` 资源、Delivery DAG 的 13A–13I 阻塞项，
    并恢复所有已完成工单的可复现验证入口。
  - 入口对齐提交：`543e374`；修复提交：`4f5caa2`。
- [13J — Batch-import independent Source Scripts](../.scratch/static-comic-studio/issues/13j-batch-import-source-scripts.md)
  - 一次选择可原子导入多个独立 UTF-8 剧本；失败不会发布部分权威状态，
    不确定提交会进入可恢复状态。
  - 修复提交：`bacfdf5`；交付阻塞项记录：`825dab1`。
- [13K — Cancel and safely resume Script Analysis](../.scratch/static-comic-studio/issues/13k-cancel-and-resume-script-analysis.md)
  - 长时间剧本分析可停止；只恢复同一执行指纹下已持久化的完整结果，重新
    运行才会创建新供应商调用，关闭重开不会自动启动。
  - 修复提交：`ea15d81`。
- [13L — Align production Agent eligibility across UI and runtime](../.scratch/static-comic-studio/issues/13l-align-production-agent-eligibility.md)
  - 生产批处理只接受应用刚刚探测并签发 `production_batch_v1` 的 canonical
    Codex；Kimi 与自定义 CLI 保留为控制台交互选项。
  - 修复提交：`5f20ba6`；无界面全量测试 1,897 项通过、1 项跳过。
- [13M — Decide the version-one alternate production runtime boundary](../.scratch/static-comic-studio/issues/13m-decide-alternate-production-runtimes.md)
  - 按用户选择的方案 1 固化第一版运行时边界：portable Project 不得授予
    主机生产权限，其他 runtime 待隔离、凭据和沙箱前置条件完备后再扩展。
  - 决策文档提交：`9606f83`。
- [13N — Harden macOS package metadata and native payload](../.scratch/static-comic-studio/issues/13n-harden-macos-package-metadata.md)
  - 覆盖 Electron 模板中的英文系统权限说明并关闭任意 ATS 加载；arm64 包
    只保留匹配的 `node-pty` 原生件，ZIP 减少约 13.9 MB。
  - 修复提交：`778a00b`；无界面全量测试 1,899 项通过、1 项跳过。
- [13O — Exclude Windows-only node-pty payload from the macOS Release](../.scratch/static-comic-studio/issues/13o-exclude-windows-node-pty-payload.md)
  - 补齐打包策略，排除 arm64 macOS 不需要的 winpty/conpty Windows 树；
    当前 ASAR 不包含 Windows 或非 arm64 Darwin 原生负载。
  - 修复提交：`20e2a61`。
- [13P — Fail closed on an uncertain MiniMax paid submission](../.scratch/static-comic-studio/issues/13p-fail-closed-on-uncertain-minimax-submission.md)
  - MiniMax 请求已发出但任务 ID 尚未持久化时保留不确定证据，禁止普通重试；
    只有用户针对原代次独立确认后才能重新提交，避免重复任务与费用。
  - 修复提交：`debbffc`；审查修复：`5cd4cfb`。
- [13Q — Make ordinary test commands browser-safe by default](../.scratch/static-comic-studio/issues/13q-make-default-tests-browser-safe.md)
  - 普通测试与 watch 默认排除即梦 Browser Adapter；桌面安全全量从前置编译
    开始执行 30 分钟总时限，并在返回前清理其拥有的完整进程组。
  - 修复提交：`7a130ac`；最终监督修复：`f4c5ccc`。共享全量门槛仍开放。
- [13R — Make sidebar Project and Agent actions clickable](../.scratch/static-comic-studio/issues/13r-make-sidebar-project-and-agent-actions-clickable.md)
  - `当前项目`通过既有草稿保护返回生产阶段；`Agent`切换现有底部控制台。
  - 修复提交：`2871dea`、`1b5f343`；DOM 回归：`d5b75a1`。上一候选
    `8f8b9a0` 的人工检查已于 2026-07-31 通过；当前候选尚未启动。
- [13S — Add a macOS DMG delivery](../.scratch/static-comic-studio/issues/13s-add-macos-dmg-delivery.md)
  - DMG 为主交付、ZIP 为备用；两者来自同一完整 Make，DMG 原生打包助手已
    纳入 pnpm 构建白名单。DMG 不代表 Developer ID 签名或 Apple 公证。
  - 初始实现：`a36921d`；原生构建修复：`833a825`。共享全量门槛仍开放。
- [13T — Keep the Codex interpreter on the GUI runtime PATH](../.scratch/static-comic-studio/issues/13t-keep-codex-interpreter-on-gui-runtime-path.md)
  - Finder/LaunchServices 进程 PATH 可能缺少 Homebrew，导致 canonical Codex
    JavaScript 入口的 `#!/usr/bin/env node` 在供应商启动前退出。
  - 修复提交：`2c61c4e`。新包静态验收已通过；成功真实分析与共享全量仍开放。
- [13U — Compile strict Codex output schemas at the Provider boundary](../.scratch/static-comic-studio/issues/13u-compile-strict-codex-output-schema.md)
  - Codex Provider 需要严格 Structured Outputs 子集；临时 Provider Schema
    由 Adapter 编译，原 Project Schema 字节、哈希与后验校验权威保持不变。
  - 修复提交：`8f8b9a0`。新包静态验收已通过；成功真实分析与共享全量仍开放。
- [13V — Record a safe Codex batch failure phase](../.scratch/static-comic-studio/issues/13v-record-safe-codex-failure-phase.md)
  - 非零退出只写入 Application Support 的有界、allowlisted 本地诊断；不进入
    Project，不保留输入、供应商文本、凭据或原始 stderr。原生助手使用固定槽、
    descriptor-relative 操作、进程锁与崩溃安全的最新记录顺序。
  - 实现与审查修复提交：`0cdab48`、`32bcdda`、`ce6c1be`、`5f58a90`、
    `63d537a`、`8700ba7`。当前包静态验收通过；真实分析与共享全量仍开放。

## 可见测试边界

2026-07-30，用户明确要求停止会循环打开、输入、点击和关闭窗口的 Electron
压力测试，因为它会干扰同一桌面的正常工作。该测试已立即以退出码 130 停止，
并确认没有残留 E2E、Playwright 或 fixture 进程。之后只在 2026-07-31 获得
用户逐项明确授权时，启动上一候选 `8f8b9a0` 并执行了唯一一次真实 Codex 分析；
失败后没有重试，也没有调用 MiniMax、即梦或浏览器自动化。当前 `8700ba7`
候选在隔离构建与静态验收后保持未启动。任何新的可见 Electron、
浏览器或真实供应商操作仍必须先获得用户明确同意。

同日执行的无浏览器单工作线程全量也因宿主调度严重失真而主动中止，避免继续
占用用户机器；中止后确认没有遗留 Vitest 或测试运行进程。4 个受影响文件的
136/136 项聚焦复跑通过不能替代完整全量绿灯。全量门槛只能在稳定、空闲宿主
上经明确安排后重新执行，不得由后续会话自动触发或无限重跑。

## 可重复命令

```bash
pnpm typecheck
pnpm schema:check
pnpm copy:check
pnpm secret:scan
pnpm make:mac
hdiutil verify 'release/8700ba7/静态漫工作台-0.1.0-arm64.dmg'
unzip -tq 'release/8700ba7/静态漫工作台-darwin-arm64-0.1.0.zip'
shasum -a 256 'release/8700ba7/静态漫工作台-0.1.0-arm64.dmg' \
  'release/8700ba7/静态漫工作台-darwin-arm64-0.1.0.zip'
node scripts/secret-scan.mjs \
  '/private/tmp/static-comic-13v-build.HWcXYN/source/out/静态漫工作台-darwin-arm64/静态漫工作台.app' \
  '/private/tmp/static-comic-13v-build.HWcXYN/asar-extract'
git diff --check
```

下列完整全量命令当前不是自动首检项；只有在稳定、空闲的宿主上经明确安排后
才能单次执行，并应在再次出现严重调度失真时停止，而不是无限重跑：

```bash
pnpm test:desktop-safe
```

项目固定 Node 24.18.0 与 pnpm 10.28.2；系统默认 Node 不应替代该版本运行
发布命令。普通 `pnpm test` 与 `pnpm test:watch` 已默认排除即梦浏览器适配器；
该合同只由明确的 `pnpm test:browser` 启动。`pnpm test:e2e`、
`pnpm smoke:electron`、`pnpm test:browser`、可见 Chrome、Electron
以及任何真实供应商流程均需用户新一轮明确同意，因此不列入默认重复命令。

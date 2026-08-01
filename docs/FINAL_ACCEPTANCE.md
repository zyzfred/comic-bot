# 最终交付验收记录

## 2026-08-01 v7 真实分析更新（当前结论）

当前可交付候选为源码提交 `217c955` 构建的 `v7` 包。它从只读 DMG 启动后，已对
当前真实 Source Script 完成 **一次** 获授权的 Codex 剧本分析：脱敏持久化记录为
`succeeded`、第 `1` 次尝试、无重试关联，运行器为 Codex `0.146.0` /
`staticcomic-batch/v7`，输出通过 `script-analysis/v2` 校验，界面中的 Source Script
状态为“已完成”。MiniMax、即梦和浏览器自动化调用均为 `0`。

根因不是缺少 Codex Key。无剧本健康检查先前已确认凭据、配置和可达性；旧版失败在
于要求模型同时生成大量可本地推导的精确 ID、文本与 UTF-16 定位数据，造成严格结果
合同在本地校验阶段失配。`v7` 仅向 Codex 提供以 canonical section ID 为引用的紧凑
推理合同，由本地引擎确定性补齐结构字段，再按原始可移植合同校验。

本候选的 DMG/ZIP 完整性、18 个 arm64 Mach-O、应用/ASAR 秘密扫描均通过；
`pnpm typecheck`、秘密扫描及 desktop-safe 全量均通过（181 个通过文件、1 个跳过；
2,004 项通过测试、1 项跳过）。测试主机为 Node 24.14，低于项目声明的 Node 24.18
最低版本，因此该差异仍是发布工具链门槛，不影响已发生的真实分析成功事实。

| 交付物 | 路径 | 大小 | SHA-256 |
| --- | --- | ---: | --- |
| macOS DMG（主交付） | `release/217c955/静态漫工作台-0.1.0-arm64.dmg` | 123,055,077 bytes | `613a02693a990849c09e47f8315dec09cc75b0f37fc58d53c48527f02c70a273` |
| macOS ZIP（备用） | `release/217c955/静态漫工作台-darwin-arm64-0.1.0.zip` | 123,857,807 bytes | `bfbabb4d2d82e9ef997654ccd1e5014dc4f3a08f4fd3677cbd7ae5b8fba37b3b` |
| DMG/ZIP 内应用 | `静态漫工作台.app` | `app.asar` 16,885,849 bytes | `72ecbbd73bbfc1bb8d5d0d1161f657279799a4a95eff608e450362bf17c93c33` |

Ticket 13 的其他真实供应商与最终交付门槛仍开放：MiniMax 旁白、即梦过期恢复与一次
明确授权的生成、最终 MP4/Delivery Bundle、Developer ID 签名与 Apple 公证均未因本次
成功而完成。以下 `e4d407f` 及更早记录仅保留为历史，不再代表当前 13W 状态。

## 历史结论（已被 v7 更新替代）

截至 2026-08-01（Asia/Shanghai），隔离 E2E fixture、完整生产 DAG、真实
FFmpeg 渲染、重启恢复与 Delivery Bundle 均有自动化证据。当前未使用
Developer ID 签名、未经 Apple 公证的 macOS 候选交付由 Release 源码提交
`e4d407f` 构建：DMG 为主交付、ZIP 为备用，二者的完整性、arm64 架构、包体
隔离、哈希和应用/ASAR 秘密扫描均已静态验收。

用户先后在获得明确授权的前提下启动 `8f8b9a0`、`2bbe117` 与 `e4d407f` 候选，
并各执行一轮真实 Codex 剧本分析；三次失败后均未重试，且未调用 MiniMax、即梦
或浏览器自动化。后两轮均安全分类为“配置”。本轮的 13W 修复仅从临时 Codex
`--output-schema` 投影中移除严格输出接口不接受的类型校验约束，项目内可移植
Schema、哈希和本地后验校验保持不变，Kimi 继续接收原始 Schema 字节。

`e4d407f` 已于 2026-08-01 启动，并且其唯一真实剧本分析以退出码 1、无信号、
`turn_failed` / `configuration` 结束。类型约束投影不足以证明根因或成功。随后
曾探索一个删除 Schema 文档元数据的候选，但代码审查确认它可能改变相对 `$ref`
语义，已在 `f2a7f3d` 撤回；该未发布产物不得使用。当前最新无浏览器全量在本机
Node 24.14（低于声明的 24.18）下通过 181/182 个文件与 1,995/1,996 项测试；
该环境偏差不替代固定 Node 24.18.0 的发布门槛。用户已要求停止会抢占桌面焦点的
可见 Electron 压力测试；最后一次完整可见 Electron E2E 在 `e001d7c` 上 21/21
通过。静态验收与历史可见测试不代表已成功完成真实剧本分析。

Ticket 13 仍保持 `in-progress`：应用专属 Chrome 中的真实即梦登录与会话
持久化已由用户在本机完成，MiniMax 也已在早前包内配置；成功的真实剧本分析、
MiniMax 旁白、登录过期恢复、一次明确授权的即梦生成，以及同一真实 Project 的
最终产物哈希仍待验收。fixture 结果不替代真实供应商证据。
## 历史交付物（e4d407f）

| 交付物 | 路径 | 大小 | SHA-256 |
| --- | --- | ---: | --- |
| macOS DMG（主交付） | `release/e4d407f/静态漫工作台-0.1.0-arm64.dmg` | 123,054,092 bytes | `311706795b8af101916fb55fda35675a368045a4d4a939f14ed5c3b1922a8afd` |
| macOS ZIP（备用） | `release/e4d407f/静态漫工作台-darwin-arm64-0.1.0.zip` | 123,853,098 bytes | `dfae8c32700d265dac23a54b49face1f6c60bb5770d60d7ce44d3ce6272db351` |
| DMG/ZIP 内 macOS 应用 | `静态漫工作台.app` | — | `app.asar`: `6edc83a8df582a6a955e8575f5f85355b102cb32d37cc09c6e8516773399d71c` |

- 应用名：`静态漫工作台`
- Bundle ID：`com.staticcomic.studio`
- `app.asar`：16,879,540 bytes
- 安全交付文件助手 `static-comic-safe-delivery-fs`：54,960 bytes，arm64，
  具有可执行权限；SHA-256
  `1ff7f820b0c82f35267c80d7dc424a5dc506e70dfe0f53b85f7c369221f58c3b`
- `Info.plist` 的系统权限说明均为简体中文，且
  `NSAllowsArbitraryLoads=false`。
- `node-pty` 只保留 Darwin arm64 的 `pty.node` 与 `spawn-helper`；包内没有
  Windows winpty/conpty 树、Windows 预构建或非 arm64 Darwin 预构建。
- 18 个包内 Mach-O 均验证为 arm64；ASAR 不包含 fixture 或 E2E 入口，包含
  13P 的不确定提交保护、13R 的`当前项目`与`Agent`可点击侧栏、13T 的受信
  Codex 解释器 PATH、13U 的 `staticcomic-batch/v3` 严格 Schema 编译器、
  13V 的有界本地失败诊断，以及 13W 的 Provider-only 类型约束投影。
- DMG 完整性：`hdiutil verify` 报告 VALID；本候选尚未挂载或启动。
- ZIP 完整性：`unzip -tq` 通过；两份发布文件的 SHA-256 与
  `SHA256SUMS.txt` 一致。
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
  `6edc83a8df582a6a955e8575f5f85355b102cb32d37cc09c6e8516773399d71c`；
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
| 无浏览器全量单元/集成测试 | 2026-07-31 在稳定空闲宿主、固定 Node 24.18.0 与 pnpm 10.28.2 下单次执行 `pnpm test:desktop-safe`，显式排除即梦浏览器适配器、`maxWorkers=1`：181/182 个文件、1994/1995 项通过，耗时 340.37 秒；唯一跳过项为该明确排除的浏览器适配器。历史 `5cd4cfb` 的宿主调度中止记录保留为历史，不再构成当前全量门槛 |
| 13P 聚焦回归 | 跨层 12 个测试文件、213 项通过；审查修复 7 个测试文件、119 项通过 |
| Electron E2E | `e001d7c`：21/21 通过；完整 packaged DOM 生产链 11.8 秒 |
| 连续链稳定性 | 早期修复基线曾 20/20；后续共享桌面压力运行暴露关闭竞态并按用户要求停止；其后未再运行可见压力测试 |
| 当前包静态验收 | `e4d407f` 的既有静态验收仍有效：DMG VALID、ZIP 完整性、SHA-256 核验、Info.plist 中文/ATS/ASAR integrity、18 个 Mach-O arm64、助手权限、Windows/non-arm64 排除、13R/13T/13U/13V/13W 与 ASAR/fixture 隔离通过。2026-08-01 的 `e4d407f` 启动与一次真实分析已证明其不应被表述为成功候选 |
| 最终包启动冒烟 | `e001d7c` 的历史 Release 启动 2/2 通过。`8f8b9a0` 于 2026-07-31 经用户明确要求从只读 DMG 人工启动，`当前项目`与`Agent`侧栏均可点击；随后 `2bbe117` 与 `e4d407f` 各经授权完成一次真实 Codex 分析，后两次均安全分类为“配置”且未重试。因此当前没有可报告为真实分析成功的包启动冒烟 |
| TypeScript | 当前源码 `pnpm typecheck` 通过 |
| 聚焦无窗口合同 | 当前 Codex Provider Schema 投影回归通过 1 个文件/72 项；历史 13T、13U、13V 的无窗口回归仍通过；均未启动 Electron、浏览器或供应商 |
| Schema | 26/26 通过 |
| 中文文案 | 4/4 通过 |
| 秘密扫描 | 当前仓库 613 个文件通过；当前 `.app` 与 ASAR 解包联合扫描 1,073 个文件通过 |
| 工单契约 | 1/1 通过 |
| 差异检查 | `git diff --check` 通过 |
| 独立代码审查 | 13Q、13R 与 13S 的既有复审无剩余项；13U、13V 与 13W 的 Spec、Standards 审查均为 0 项发现。真实供应商与当前包启动仍是验收门槛 |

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
  `e4d407f` 无差异。
- 尚未获得一次真实付费生图授权，因此没有执行付费点击。
- 2026-07-30，用户亲自在当时的 release 验收包（不是当前 `e4d407f` 包）的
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
- 随后用户授权启动 `2bbe117` 并仅执行一次当前剧本的 Codex 分析。Codex 0.146.0
  已启动并达到 `turn_failed`，安全诊断固定分类为“配置”；失败后没有重试，且调用
  MiniMax 0 次、即梦 0 次、浏览器自动化 0 次。无剧本的本地健康检查确认凭据、
  配置和连通性均可用，因而将修复收敛到严格输出 Schema 兼容层。
- 13T 通过无供应商公开 Runner 回归确定性复现了最新 Finder PATH 缺失 `node`
  的边界；13U 建立临时严格 Schema 编译器；13W 再按官方严格输出兼容子集移除
  仅 Provider 不接受的类型约束。实现和本地验证均未调用真实供应商，也未自动
  重试历史运行。
- `8700ba7` 候选最初加入 13V 安全诊断；`2bbe117` 在其上新增固定错误类别；
  当前 `e4d407f` 再加入 13W Schema 投影。诊断只允许记录 Schema 版本、Run ID、
  时间、退出码、规范化信号、协议阶段和认证/权限或额度/网络/服务端/配置/未知
  之一，写入 Application Support，不进入 Project，也不保留 Source、Skill、
  prompt、response、原始错误或 stdout/stderr。当前候选已完成构建与静态验收，
  但没有启动；该轮真实授权已经耗尽，没有第二次 Codex 调用。
- 当前失败后，以虚构输入执行的 localhost loopback 在不读取 Project、不连接
  外部供应商的条件下通过；它只证明受控本地链路可完成，不足以判断本次真实
  `agent.batch_process_failed` 的根因。持久化记录按设计不保留原始 stderr，
  因此本记录不对真实失败作无证据归因。
- 当前 Project 的 MiniMax 旁白节点仍为 `pending`、尝试次数为 0，因此预览、
  校准和正式旁白均未调用。应用未提供供应商账单数据，验收记录不推断上述
  Codex 尝试是否产生实际费用。

用户需完成：

1. 获得新的桌面操作授权后，从 DMG 单次启动当前 `e4d407f` 候选，完成不调用
   供应商的有界启动检查。
2. 获得新的真实供应商操作授权后，在当前 release 应用内分析验收剧本；成功后
   再生成、试听和锁定真实 MiniMax 旁白。
3. 在不执行额外付费点击的前提下，验证真实即梦会话过期后回到中文人工接管
   并可恢复。
4. 明确授权一次真实即梦付费生成，下载至少一张候选图。
5. 用真实素材继续渲染并导出 Delivery Bundle，再记录 Narration Master、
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
  - 修复提交：`2c61c4e`。新包静态验收与无浏览器全量已通过；成功真实分析仍开放。
- [13U — Compile strict Codex output schemas at the Provider boundary](../.scratch/static-comic-studio/issues/13u-compile-strict-codex-output-schema.md)
  - Codex Provider 需要严格 Structured Outputs 子集；临时 Provider Schema
    由 Adapter 编译，原 Project Schema 字节、哈希与后验校验权威保持不变。
  - 修复提交：`8f8b9a0`。新包静态验收与无浏览器全量已通过；成功真实分析仍开放。
- [13V — Record a safe Codex batch failure boundary](../.scratch/static-comic-studio/issues/13v-record-safe-codex-failure-phase.md)
  - 非零退出只写入 Application Support 的有界、allowlisted 本地诊断；诊断错误
    类别只能是认证、权限或额度、网络、服务端、配置或未知；不进入 Project，
    不保留输入、供应商文本、凭据或原始 stderr。原生助手使用固定槽、
    descriptor-relative 操作、进程锁与崩溃安全的最新记录顺序。
  - 实现与审查修复提交：`0cdab48`、`32bcdda`、`ce6c1be`、`5f58a90`、
    `63d537a`、`8700ba7`、`2bbe117`。当前包静态验收与无浏览器全量通过；
    真实分析仍开放。
- [13W — Project Codex Provider Schema type-constraint projection](../.scratch/static-comic-studio/issues/13w-project-codex-provider-schema-type-constraints.md)
  - 真实单次分析的安全分类为“配置”后，将严格输出接口不接受的字符串、数值和
    数组约束仅从临时 Codex Provider Schema 投影中移除；项目内可移植 Schema、
    哈希和本地后验校验保持权威，Kimi 原样接收其 Schema。
  - 修复提交：`e4d407f`。2026-08-01 的单次真实分析仍以
    `turn_failed` / “配置”失败，未重试；因此该投影不能被表述为完整根因修复。
    后续元数据投影因可能改变相对引用语义而在 `f2a7f3d` 撤回，未发布。

## 可见测试边界

2026-07-30，用户明确要求停止会循环打开、输入、点击和关闭窗口的 Electron
压力测试，因为它会干扰同一桌面的正常工作。该测试已立即以退出码 130 停止，
并确认没有残留 E2E、Playwright 或 fixture 进程。之后只在用户逐项明确授权时，
启动候选 `8f8b9a0`、`2bbe117` 与 `e4d407f`，并分别执行一轮真实 Codex 分析；
每轮失败后均未重试，也没有调用 MiniMax、即梦或浏览器自动化。`e4d407f` 于
2026-08-01 达到 `turn_failed` / “配置”失败。任何新的可见 Electron、浏览器或
真实供应商操作仍必须先获得用户明确同意。

历史无浏览器单工作线程全量曾因宿主调度严重失真而主动中止；当前 `e4d407f`
源码已在稳定空闲宿主单次完成固定 Node 24.18.0 的同一门槛。后续不应重复运行
全量，除非有新的源码变化或用户明确安排。

## 可重复命令

```bash
pnpm typecheck
pnpm schema:check
pnpm copy:check
pnpm secret:scan
pnpm make:mac
hdiutil verify 'release/e4d407f/静态漫工作台-0.1.0-arm64.dmg'
unzip -tq 'release/e4d407f/静态漫工作台-darwin-arm64-0.1.0.zip'
shasum -a 256 'release/e4d407f/静态漫工作台-0.1.0-arm64.dmg' \
  'release/e4d407f/静态漫工作台-darwin-arm64-0.1.0.zip'
# 将 ZIP 与 app.asar 分别解压到临时目录后：
node scripts/secret-scan.mjs \
  '/绝对路径/静态漫工作台.app' \
  '/绝对路径/app.asar-解包目录'
git diff --check
```

下列完整全量命令已经在本候选源码上通过；除非有新的源码变化或用户明确安排，
不应重复运行：

```bash
pnpm test:desktop-safe
```

项目固定 Node 24.18.0 与 pnpm 10.28.2；系统默认 Node 不应替代该版本运行
发布命令。普通 `pnpm test` 与 `pnpm test:watch` 已默认排除即梦浏览器适配器；
该合同只由明确的 `pnpm test:browser` 启动。`pnpm test:e2e`、
`pnpm smoke:electron`、`pnpm test:browser`、可见 Chrome、Electron
以及任何真实供应商流程均需用户新一轮明确同意，因此不列入默认重复命令。

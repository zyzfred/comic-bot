# 最终交付验收记录

## 结论

截至 2026-07-30（Asia/Shanghai），本地 Release、隔离 E2E fixture、完整
生产 DAG、真实 FFmpeg 渲染、重启恢复与 Delivery Bundle 自动化验收均已
通过。当前未签名 macOS 交付包由 Release 源码提交 `778a00b` 构建。

用户已要求停止会抢占桌面焦点的可见 Electron 压力测试。最后一次完整可见
Electron E2E 在 `e001d7c` 上 21/21 通过；其后的 13I–13N 变更只通过无界面
TDD、静态审查、ZIP 完整性检查和后台打包验收，没有再次启动可见应用、浏览器
或真实供应商流程。

Ticket 13 仍保持 `in-progress`：应用专属 Chrome 中的真实即梦登录与会话
持久化已由用户在本机完成，MiniMax 也已由用户在应用内配置；成功的真实剧本
分析与 MiniMax 旁白、登录过期恢复、一次明确授权的即梦生成，以及同一真实
Project 的最终产物哈希仍待验收。fixture 结果不替代真实供应商证据。

## 交付物

| 交付物 | 路径 | 大小 | SHA-256 |
| --- | --- | ---: | --- |
| macOS 应用 | `out/静态漫工作台-darwin-arm64/静态漫工作台.app` | — | `app.asar`: `047d37234f5d325e3085956b44be2222c46bd70ae5c734c9fb20ec86fe342bc4` |
| macOS ZIP | `out/make/zip/darwin/arm64/静态漫工作台-darwin-arm64-0.1.0.zip` | 125,240,882 bytes | `c012a90ecc3a3916b6b83963462eb83d3fcb666cac2d720459540911630b3a76` |

- 应用名：`静态漫工作台`
- Bundle ID：`com.staticcomic.studio`
- `app.asar`：20,309,041 bytes
- 安全交付文件助手 `static-comic-safe-delivery-fs`：53,504 bytes，arm64，
  具有可执行权限；SHA-256
  `3c204fd395029bafc0eec6b121f1bd23b24474b2ff3049a6f3504d83910d287c`
- `Info.plist` 的系统权限说明均为简体中文，且
  `NSAllowsArbitraryLoads=false`。
- `node-pty` 只保留 arm64 的 `pty.node` 与 `spawn-helper`，未携带 x64 或
  Windows 预构建；ZIP 相比修复前减少 13,850,851 bytes。
- ZIP 完整性：`unzip -tq` 通过
- 交付形式：未使用 Developer ID 签名的本地 macOS 应用；签名、公证、
  自动更新与 App Store 分发不属于第一版范围。
- 应用级严格代码签名校验不会通过；本记录不把 linker ad-hoc 标记误报为
  Developer ID 签名或公证。

## Release 与 fixture 隔离

- Release：`静态漫工作台` / `com.staticcomic.studio`
- Fixture：`静态漫工作台 E2E` / `com.staticcomic.studio.e2e`
- Fixture `app.asar`：20,019,262 bytes，SHA-256
  `75b24e55c0f917829449d99f9cff7fbdc9ccb9f9280ee20efc7067a76965d2c3`
- 当前 Release `app.asar` SHA-256 为
  `047d37234f5d325e3085956b44be2222c46bd70ae5c734c9fb20ec86fe342bc4`；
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
| 桌面安全的全量单元/集成测试 | `778a00b`：显式排除真实即梦浏览器适配器；177 个测试文件通过、1 个跳过；1,899 个测试通过、1 个跳过；179.85 秒 |
| Electron E2E | `e001d7c`：21/21 通过；完整 packaged DOM 生产链 11.8 秒 |
| 连续链稳定性 | 早期修复基线曾 20/20；后续共享桌面压力运行暴露关闭竞态并按用户要求停止；其后未再运行可见压力测试 |
| 当前包静态验收 | 由 `778a00b` 使用 Node.js 24.18.0、pnpm 10.28.2 后台构建；ZIP 完整性、哈希、Info.plist 中文/ATS 策略、arm64 原生件、助手权限与 ASAR 隔离通过 |
| 最终包启动冒烟 | `e001d7c` 的 Release 启动 2/2 通过；当前 `778a00b` 包未启动，不能把静态验收表述为新的启动冒烟 |
| TypeScript | `pnpm typecheck` 通过 |
| Schema | 26/26 通过 |
| 中文文案 | 4/4 通过 |
| 秘密扫描 | 587 个文件通过 |
| 差异检查 | `git diff --check` 通过 |
| 独立代码审查 | 13D–13N 最终静态复审无未关闭的 P1/P2；打包审查的代码侧发现均已关闭 |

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
  `778a00b` 无差异。
- 尚未获得一次真实付费生图授权，因此没有执行付费点击。
- 2026-07-30，用户亲自在 release 应用的
  `设置 → 服务与密钥 → MiniMax` 中完成配置；界面只显示`已配置`，验收过程
  未读取、导出或记录密钥值。
- 验收剧本 `凡人1-out.txt` 已复制进真实 Project，Project 副本与源文件
  SHA-256 均为
  `1371318400cf6d6c2d30c268329e96ac33c31c9168fa22397d8bda24c85a88c5`。
- 用户授权最多一次 Codex 剧本分析及一次真实 MiniMax 旁白流程，总费用上限
  ¥10，失败不自动重试。唯一一次 Codex 分析于 2026-07-30 14:07:19
  （Asia/Shanghai）启动，在 Agent Profile 的 600 秒边界以
  `agent.batch_timed_out` 失败；DAG 尝试次数为 1，未生成分析结果，子进程组已
  清理，也没有启动第二次分析。
- MiniMax 旁白节点仍为 `pending`、尝试次数为 0，因此预览、校准和正式旁白均
  未调用。应用未提供供应商账单数据，验收记录不推断本次 Codex 尝试是否产生
  实际费用。

用户需完成：

1. 获得费用授权后，在 release 应用内分析验收剧本，并生成、试听和锁定真实
   MiniMax 旁白。
2. 在不执行额外付费点击的前提下，验证真实即梦会话过期后回到中文人工接管
   并可恢复。
3. 明确授权一次真实即梦付费生成，下载至少一张候选图。
4. 用真实素材继续渲染并导出 Delivery Bundle，再记录 Narration Master、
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

## 可见测试边界

2026-07-30，用户明确要求停止会循环打开、输入、点击和关闭窗口的 Electron
压力测试，因为它会干扰同一桌面的正常工作。该测试已立即以退出码 130 停止，
并确认没有残留 E2E、Playwright 或 fixture 进程。之后只运行无界面测试与
后台打包；任何新的可见 Electron、浏览器或真实供应商操作都必须先获得用户
明确同意。

## 可重复命令

```bash
pnpm typecheck
pnpm test -- --exclude tests/images/jimeng-browser-adapter.test.ts
pnpm schema:check
pnpm copy:check
pnpm secret:scan
pnpm make:mac
unzip -tq 'out/make/zip/darwin/arm64/静态漫工作台-darwin-arm64-0.1.0.zip'
shasum -a 256 'out/make/zip/darwin/arm64/静态漫工作台-darwin-arm64-0.1.0.zip'
git diff --check
```

项目固定 Node 24.18.0 与 pnpm 10.28.2；系统默认 Node 不应替代该版本运行
发布命令。`pnpm test:e2e`、真实即梦浏览器适配器、可见 Chrome、Electron
以及任何真实供应商流程均需用户新一轮明确同意，因此不列入默认重复命令。

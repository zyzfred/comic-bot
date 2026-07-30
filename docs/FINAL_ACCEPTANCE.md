# 最终交付验收记录

## 结论

截至 2026-07-30（Asia/Shanghai），本地 release、隔离 E2E fixture、完整
生产 DAG、真实 FFmpeg 渲染、重启恢复与 Delivery Bundle 自动化验收均已
通过。Release 源码提交为 `2a79c91`。

Ticket 13 仍保持 `in-progress`：应用专属 Chrome 中的真实即梦登录与会话
持久化已由用户在本机完成；真实 MiniMax 旁白、登录过期恢复和一次明确授权
的即梦生成仍待验收，fixture 结果不替代真实供应商证据。

## 交付物

| 交付物 | 路径 | 大小 | SHA-256 |
| --- | --- | ---: | --- |
| macOS 应用 | `out/静态漫工作台-darwin-arm64/静态漫工作台.app` | — | `app.asar`: `cf2f62a15365ec56cffb5c00c0f9556e888089691455db887b9464c0fb791429` |
| macOS ZIP | `out/make/zip/darwin/arm64/静态漫工作台-darwin-arm64-0.1.0.zip` | 139,084,834 bytes | `70eff2e181475244484f222e0777c7c732da036b7101d74181901bbe029d964c` |

- 应用名：`静态漫工作台`
- Bundle ID：`com.staticcomic.studio`
- `app.asar`：20,279,416 bytes
- ZIP 完整性：`unzip -tq` 通过
- 交付形式：未签名本地 macOS 应用；签名、公证、自动更新与 App Store
  分发不属于第一版范围。

## Release 与 fixture 隔离

- Release：`静态漫工作台` / `com.staticcomic.studio`
- Fixture：`静态漫工作台 E2E` / `com.staticcomic.studio.e2e`
- Fixture `app.asar`：20,017,148 bytes，SHA-256
  `74633028dbacb5e55e4b4d04c5d0b286fd204adc680c30620b3a1416c8936acc`
- Fixture 打包脚本在打包前后校验 release `app.asar`；最终 release 哈希均为
  `cf2f62a15365ec56cffb5c00c0f9556e888089691455db887b9464c0fb791429`。
- Release 未包含 fixture 入口或 fixture 标记；两者使用独立入口、应用名、
  Bundle ID 与输出目录。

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
| 全量单元/集成测试 | 166 个测试文件通过、1 个跳过；1,829 个测试通过、1 个跳过；170.08 秒 |
| Electron E2E | 21/21 通过；完整 packaged DOM 生产链 9.2 秒 |
| 连续链稳定性 | 无中途 reload/reopen 的完整生产链额外 10/10 通过 |
| 最终包启动冒烟 | 2/2 通过，2.8 秒 |
| TypeScript | `pnpm typecheck` 通过 |
| Schema | 24/24 通过 |
| 中文文案 | 4/4 通过 |
| 秘密扫描 | 554 个文件通过 |
| 差异检查 | `git diff --check` 通过 |
| 独立代码审查 | Storyboard 修复无 P0/P1/P2；打包审查的代码侧发现均已关闭 |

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
- 验收运行的是 release 源码提交 `2a79c91` 中的生产适配器入口
  `scripts/manual-jimeng-smoke.mjs`，与应用共用同一专属 Profile，不等同于
  在 release Renderer 内完成真实站点的完整生产行程。首次人工接管后的输出为
  `验收通过：即梦页面已就绪，未提交任何生成。`；独立重启后的输出相同，且
  不再要求登录。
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

## 可重复命令

```bash
pnpm typecheck
pnpm test
pnpm schema:check
pnpm copy:check
pnpm secret:scan
pnpm test:e2e
pnpm make:mac
git diff --check
```

项目固定 Node 24.18.0 与 pnpm 10.28.2；系统默认 Node 不应替代该版本运行
发布命令。

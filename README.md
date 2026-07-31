# 静态漫工作台

一个面向 macOS 的本地静态漫生产工具设计项目。目标流程是：剧本、旁白、时间轴、BGM、文字分镜、即梦生图、静态运镜剪辑和完整素材交付。

## 当前状态

工单 01–12 与 13A–13P 已完成；父工单 13 及开放发布工单 13Q–13V 仍为 `in-progress`。当前产品已经覆盖可移植 Project、安全设置、剧本分析、MiniMax 旁白、时间轴与字幕、角色设计、BGM、文字分镜、即梦候选图、2K/30 fps 成片、断点恢复、Delivery Bundle，以及 Project format v2 兼容迁移。

v1 将“可在控制台交互”与“可执行生产批处理”分开：Codex、Kimi 与自定义 CLI 均可用于 Agent 控制台；只有应用刚完成安全探测、绑定 canonical 可执行文件并签发 `production_batch_v1` 的 Codex Installation 才会出现在生产角色中。Project 文件不能声明或扩大这项本机权限。

即梦使用应用独占的 Chrome Profile。真实流程必须先由用户在可见 Chrome 窗口中登录；应用只检查该专用会话，不读取或复制其他浏览器的 Cookie，并在付费生成点击前保留可恢复检查点。

当前唯一交付前沿是工单 13：打包应用的完整生产 DAG、真实供应商人工接管、发布门槛与最终验收证据。

打包应用、完整 DOM 生产链、真实 FFmpeg 成片、重启恢复与 Delivery Bundle 已有自动化证据。当前 macOS 候选交付来自源码 `8700ba7`：主交付 [静态漫工作台-0.1.0-arm64.dmg](release/8700ba7/静态漫工作台-0.1.0-arm64.dmg) 为 123,054,012 bytes，SHA-256 为 `5f14a0d709bf75c4103bce4ac92f6f16d8fb71c7973198e8e4a1c5abc4060f9a`；备用 [静态漫工作台-darwin-arm64-0.1.0.zip](release/8700ba7/静态漫工作台-darwin-arm64-0.1.0.zip) 为 123,853,279 bytes，SHA-256 为 `ffc5a701e4311d17905322f81afef5a9b1cd691a1bf4a38b401c5bb444631f34`。两者包含同一份 16,877,905-byte `app.asar`（SHA-256 `7d562589a3ea756d2a87944e8819b122d75a59bcc820d76b8c7851b96a640358`）与 54,960-byte arm64 安全文件助手（SHA-256 `a9df84beb4681de6746cfe2e7efb542c6515a1e747782fbd620f0bfabfbda695`），已纳入 13R 侧栏、13T Codex 解释器 PATH、13U 严格 Schema 与 13V 有界本地失败诊断，且不包含 E2E fixture。

2026-07-31，上一候选 `8f8b9a0` 已从只读挂载的 DMG 启动一次，真实 Project 中的“当前项目”和“Agent”侧栏交互正常。用户随后只授权一次真实 Codex 剧本分析：Codex 0.146.0 通过 `staticcomic-batch/v3` 在 `2026-07-31T05:43:23.814Z` 至 `2026-07-31T05:43:53.491Z` 运行，DAG attempts 从 3 增至 4，最终仅记录通用 `agent.batch_process_failed`，且没有重试；Narration 仍为 pending、attempts 0，MiniMax、即梦与浏览器自动化调用均为 0。受 localhost/macOS 网络限制约束的本地虚构 loopback 已完整通过 production flags 与编译后的严格 Schema，但这不足以判定真实 provider 失败的根因。当前 `8700ba7` 候选新增的 13V 只会把 Schema 版本、Run ID、时间戳、协议阶段、退出码与规范化信号写入 Application Support 的有界本地诊断，不保留输入、输出或原始 stderr；它已完成静态验收，但尚未启动，也没有第二次真实 Codex 调用。2026-07-30 的无浏览器全量回归因宿主调度严重失真出现 6 个 timeout/时序失败，为避免继续占用用户机器而中止；随后 4 个受影响文件以单工作线程聚焦复跑 136/136 通过。完整全量门槛仍只能在稳定、空闲宿主上经明确安排后单次执行，不得自动或无限重试。

应用专属 Chrome 中的真实即梦登录与会话复用已通过，且没有提交生成。父工单 13 仍需完成成功的真实剧本分析与真实 MiniMax 旁白、即梦真实会话过期恢复、一次用户明确授权的真实生成，以及同一真实 Project 的成片、Delivery Bundle 与产物哈希，详见 [最终交付验收记录](docs/FINAL_ACCEPTANCE.md)。

用户已要求停止会抢占桌面焦点的可见压力测试。最后一次完整可见 Electron E2E 在 `e001d7c` 上 21/21 通过；其后只对上一候选进行了上述一次用户明确要求的人工启动及其中唯一一次 Codex 分析，其余工作均为无窗口、无浏览器回归测试、静态审查、完整性检查与后台打包。普通 `pnpm test` 与 `pnpm test:watch` 默认排除即梦浏览器合同；只有明确的 `pnpm test:browser` 会运行即梦 Browser Adapter 合同，Electron E2E 与启动冒烟仍是另外的显式授权边界。13T 聚焦回归通过 3 个文件、53 项测试；13U 聚焦回归通过 7 个文件、149 项测试；13V 聚焦回归通过 7 个文件、103 项测试，原生助手回归通过 1 个文件、17 项测试。TypeScript、612-file 仓库秘密扫描与差异检查均通过，当前 `.app` 与 ASAR 解包联合秘密扫描通过 1,072 个文件；13V 的 Spec、Standards 与安全/崩溃确认均为 0 项发现。任何新的 Electron、浏览器自动化或真实供应商操作都必须先获得用户的新一轮明确同意。

## 安装与首次打开

1. 优先核对 DMG 的 SHA-256 与上方记录一致，双击挂载后把`静态漫工作台.app`拖入`Applications`。DMG 只是更符合 macOS 习惯的交付容器，不代表应用已获得 Developer ID 签名或 Apple 公证；当前严格签名与 Gatekeeper 评估不会通过。
2. ZIP 是备用交付。核对其 SHA-256 后可用 Finder 解压，也可以用 macOS 自带的 `ditto` 保留应用包结构与权限：

   ```bash
   ditto -x -k 'release/8700ba7/静态漫工作台-darwin-arm64-0.1.0.zip' '/你选择的目标目录'
   ```

3. 第一版未使用 Developer ID 签名，也未经过 Apple 公证。首次打开时，在 Finder 中按住 Control 点按`静态漫工作台.app`，选择`打开`并再次确认。若 macOS 仍阻止打开，可在尝试打开后进入`系统设置 → 隐私与安全性`，核对应用来源后选择`仍要打开`。不要关闭 Gatekeeper，也不要降低系统的全局安全策略。
4. 在应用内配置 MiniMax 与生产 Agent。密钥只保存在本机受保护设置中，不应写入 Project。
5. 即梦浏览器认证是实际生产流程的必经步骤：由应用打开专属可见 Chrome Profile，用户亲自登录并完成验证，再回到应用选择`我已登录`。应用不会读取 Codex 内置浏览器、默认 Chrome 或其他 Profile 的 Cookie。

- [产品规格](.scratch/static-comic-studio/spec.md)
- [下一会话实施目标](IMPLEMENTATION_GOAL.md)
- [技术架构](docs/TECHNICAL_ARCHITECTURE.md)
- [数据契约](docs/DATA_CONTRACTS.md)
- [界面规范](docs/UI_SPEC.md)
- [生产 DAG](docs/production-dag.yaml)
- [交付 DAG](docs/delivery-dag.yaml)
- [TDD 策略](docs/TEST_STRATEGY.md)
- [最终交付验收记录](docs/FINAL_ACCEPTANCE.md)
- [供应商配置](docs/PROVIDER_CONFIG.md)
- [界面原型](prototypes/codex-ui/README.md)

## 原型预览

```bash
python3 -m http.server 4173 --directory prototypes/codex-ui
```

打开 `http://127.0.0.1:4173/?variant=focus`。

## 下一步

只从父工单 13 及其开放阻塞项 13Q–13V 继续。不要重做工单 01–12 或 13A–13P；只有无窗口、无浏览器回归测试证明已交付行为失效时，才回到对应切片修复。未经用户新的明确同意，不得启动任何可见窗口、浏览器自动化或真实供应商调用。

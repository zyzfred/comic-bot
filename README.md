# 静态漫工作台

一个面向 macOS 的本地静态漫生产工具设计项目。目标流程是：剧本、旁白、时间轴、BGM、文字分镜、即梦生图、静态运镜剪辑和完整素材交付。

## 当前状态

工单 01–12 与 13A–13P 已完成；父工单 13 仍为 `in-progress`。当前产品已经覆盖可移植 Project、安全设置、剧本分析、MiniMax 旁白、时间轴与字幕、角色设计、BGM、文字分镜、即梦候选图、2K/30 fps 成片、断点恢复、Delivery Bundle，以及 Project format v2 兼容迁移。

v1 将“可在控制台交互”与“可执行生产批处理”分开：Codex、Kimi 与自定义 CLI 均可用于 Agent 控制台；只有应用刚完成安全探测、绑定 canonical 可执行文件并签发 `production_batch_v1` 的 Codex Installation 才会出现在生产角色中。Project 文件不能声明或扩大这项本机权限。

即梦使用应用独占的 Chrome Profile。真实流程必须先由用户在可见 Chrome 窗口中登录；应用只检查该专用会话，不读取或复制其他浏览器的 Cookie，并在付费生成点击前保留可恢复检查点。

当前唯一交付前沿是工单 13：打包应用的完整生产 DAG、真实供应商人工接管、发布门槛与最终验收证据。

打包应用、完整 DOM 生产链、真实 FFmpeg 成片、重启恢复与 Delivery Bundle 已有自动化证据。当前 Release 源码为 `5cd4cfb`；ZIP 位于 `out/make/zip/darwin/arm64/静态漫工作台-darwin-arm64-0.1.0.zip`，大小为 123,849,411 bytes，SHA-256 为 `ff9b8b80bc2f5d2007c4ee856ffbaf17482b0bcb68d08f122475f7b460b15e1e`。本轮只在后台构建并完成静态验收，没有启动该包。2026-07-30 针对该提交执行了显式排除即梦浏览器适配器、`maxWorkers=1` 的无浏览器全量回归；宿主调度严重失真并出现 6 个 timeout/时序失败，为避免继续占用用户机器而中止整轮，因此不能报告全量通过或完整。随后同一批 4 个受影响测试文件以单工作线程聚焦复跑，4/4 个文件、136/136 项测试通过，用时 125.70 秒，且没有遗留 Vitest 或测试运行进程。当前全量门槛仍未满足，只能在稳定、空闲的宿主上经明确安排后重跑，不得自动或无限重试。应用专属 Chrome 中的真实即梦登录与会话复用已通过，且没有提交生成。父工单 13 仍需完成成功的真实剧本分析与 MiniMax 旁白、即梦真实会话过期恢复、一次用户明确授权的真实生成，以及同一真实 Project 的成片、Delivery Bundle 与产物哈希，详见 [最终交付验收记录](docs/FINAL_ACCEPTANCE.md)。

用户已要求停止会抢占桌面焦点的可见压力测试。最后一次完整可见 Electron E2E 在 `e001d7c` 上 21/21 通过；其后只执行无窗口、无浏览器回归测试、静态审查、ZIP 完整性检查与后台打包。普通 `pnpm test` 与 `pnpm test:watch` 现已默认排除即梦浏览器合同；只有明确的 `pnpm test:browser` 会进入浏览器自动化层。当前静态门槛已重新通过：TypeScript、Schema 26/26、中文文案 4/4、仓库秘密扫描 599 个文件、工单契约 1/1 与差异检查。任何新的 Electron、浏览器自动化或真实供应商操作都必须先获得用户的新一轮明确同意。

## 安装与首次打开

1. 先核对 ZIP 的 SHA-256 与上方记录一致，再使用 Finder 解压；也可以用 macOS 自带的 `ditto` 保留应用包结构与权限：

   ```bash
   ditto -x -k 'out/make/zip/darwin/arm64/静态漫工作台-darwin-arm64-0.1.0.zip' '/你选择的目标目录'
   ```

2. 第一版是未签名的本地应用。首次打开时，在 Finder 中按住 Control 点按`静态漫工作台.app`，选择`打开`并再次确认。若 macOS 仍阻止打开，可在尝试打开后进入`系统设置 → 隐私与安全性`，核对应用来源后选择`仍要打开`。不要关闭 Gatekeeper，也不要降低系统的全局安全策略。
3. 在应用内配置 MiniMax 与生产 Agent。密钥只保存在本机受保护设置中，不应写入 Project。
4. 即梦浏览器认证是实际生产流程的必经步骤：由应用打开专属可见 Chrome Profile，用户亲自登录并完成验证，再回到应用选择`我已登录`。应用不会读取 Codex 内置浏览器、默认 Chrome 或其他 Profile 的 Cookie。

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

只从 `.scratch/static-comic-studio/issues/13-package-real-provider-acceptance.md` 继续。不要重做工单 01–12 或 13A–13P；只有无窗口、无浏览器回归测试证明已交付行为失效时，才回到对应切片修复。未经用户新的明确同意，不得启动任何可见窗口、浏览器自动化或真实供应商调用。

# 静态漫工作台

一个面向 macOS 的本地静态漫生产工具设计项目。目标流程是：剧本、旁白、时间轴、BGM、文字分镜、即梦生图、静态运镜剪辑和完整素材交付。

## 当前状态

工单 01–12 与 13A–13M 已完成；父工单 13 仍为 `in-progress`。当前产品已经覆盖可移植 Project、安全设置、剧本分析、MiniMax 旁白、时间轴与字幕、角色设计、BGM、文字分镜、即梦候选图、2K/30 fps 成片、断点恢复、Delivery Bundle，以及 Project format v2 兼容迁移。

v1 将“可在控制台交互”与“可执行生产批处理”分开：Codex、Kimi 与自定义 CLI 均可用于 Agent 控制台；只有应用刚完成安全探测、绑定 canonical 可执行文件并签发 `production_batch_v1` 的 Codex Installation 才会出现在生产角色中。Project 文件不能声明或扩大这项本机权限。

即梦使用应用独占的 Chrome Profile。真实流程必须先由用户在可见 Chrome 窗口中登录；应用只检查该专用会话，不读取或复制其他浏览器的 Cookie，并在付费生成点击前保留可恢复检查点。

当前唯一交付前沿是工单 13：打包应用的完整生产 DAG、真实供应商人工接管、发布门槛与最终验收证据。

打包应用、完整 DOM 生产链、真实 FFmpeg 成片、重启恢复、Delivery Bundle 与全部自动化发布门槛已经通过。最近一次已归档的 Release 源码为 `b8e8c0b`，验收记录提交为 `b3b7334`；对应 ZIP 位于 `out/make/zip/darwin/arm64/静态漫工作台-darwin-arm64-0.1.0.zip`，SHA-256 为 `fc4d1fd1cece6748b769cc55e4746e4e7d055e1390353f9fc466f673bb3278d2`。应用专属 Chrome 中的真实即梦登录与会话复用也已通过，且没有提交生成。父工单 13 仍需完成成功的真实剧本分析与 MiniMax 旁白、即梦真实会话过期恢复、一次用户明确授权的真实生成，以及同一真实 Project 的成片、Delivery Bundle 与产物哈希，详见 [最终交付验收记录](docs/FINAL_ACCEPTANCE.md)。

用户已要求停止会抢占桌面焦点的可见压力测试。最后一次完整可见 Electron E2E 在 `e001d7c` 上 21/21 通过；`b8e8c0b` 之后只执行无界面测试、静态审查、ZIP 完整性检查与后台打包。任何新的 Electron、浏览器自动化或真实供应商操作都必须先获得用户的新一轮明确同意。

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

只从 `.scratch/static-comic-studio/issues/13-package-real-provider-acceptance.md` 继续。不要重做工单 01–12 或 13A–13M；只有无界面回归测试证明已交付行为失效时，才回到对应切片修复。未经用户新的明确同意，不得启动任何可见窗口、浏览器自动化或真实供应商调用。

# 静态漫工作台

一个面向 macOS 的本地静态漫生产工具设计项目。目标流程是：剧本、旁白、时间轴、BGM、文字分镜、即梦生图、静态运镜剪辑和完整素材交付。

## 当前状态

当前仓库已完成实现级设计，并交付了前三条可运行的桌面垂直切片：可移植 Project、加密设置与 CLI 能力发现，以及 Source Script 导入和结构化 Agent 分析。

- 工单 01 已完成：Electron/React/TypeScript 骨架、Production Engine、原子 Project Store、中文欢迎与创建流程、打包应用烟测。
- 工单 02 已完成：macOS `safeStorage` 密钥保护、Codex/Kimi CLI 能力发现、可移植 Agent Profile 与交互式 Agent 控制台。
- 工单 03 已完成：UTF-8 剧本导入、内容寻址修订、Codex 批处理、结构化结果校验、缓存与过期传播、中文剧本工作区和 fake-Agent 打包验收。
- 当前并行交付前沿：工单 04（MiniMax 旁白）和工单 06（角色设计）。

- [产品规格](.scratch/static-comic-studio/spec.md)
- [下一会话实施目标](IMPLEMENTATION_GOAL.md)
- [技术架构](docs/TECHNICAL_ARCHITECTURE.md)
- [数据契约](docs/DATA_CONTRACTS.md)
- [界面规范](docs/UI_SPEC.md)
- [生产 DAG](docs/production-dag.yaml)
- [交付 DAG](docs/delivery-dag.yaml)
- [TDD 策略](docs/TEST_STRATEGY.md)
- [供应商配置](docs/PROVIDER_CONFIG.md)
- [界面原型](prototypes/codex-ui/README.md)

## 原型预览

```bash
python3 -m http.server 4173 --directory prototypes/codex-ui
```

打开 `http://127.0.0.1:4173/?variant=focus`。

## 下一步

优先从 `.scratch/static-comic-studio/issues/04-minimax-narration.md` 继续；有独立容量时可并行推进 `.scratch/static-comic-studio/issues/06-character-designs.md`。严格按照 TDD 和 `docs/delivery-dag.yaml` 分别提交每个垂直切片。

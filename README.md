# 静态漫工作台

一个面向 macOS 的本地静态漫生产工具设计项目。目标流程是：剧本、旁白、时间轴、BGM、文字分镜、即梦生图、静态运镜剪辑和完整素材交付。

## 当前状态

当前仓库已完成实现级设计，并交付了第一条可运行的桌面垂直切片：可以在沙箱化 Electron 界面中创建、关闭和重新打开可移植 Project。

- 工单 01 已完成：Electron/React/TypeScript 骨架、Production Engine、原子 Project Store、中文欢迎与创建流程、打包应用烟测。
- 当前交付前沿：工单 02，配置加密密钥并发现 CLI 能力。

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

从 `.scratch/static-comic-studio/issues/02-secrets-cli-capabilities.md` 继续，严格按照 TDD 和 `docs/delivery-dag.yaml` 完成每个垂直切片。

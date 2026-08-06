# 37 — 停止后换模型并落实无状态提示词

**Category:** bug
**Status:** complete
**Blocked by:** 36 — 增加即梦 5.0 Lite 2K 模型

## Problem

旧安装包仍以即梦 4.6 为默认模型，候选图任务停止后会因已经存在 Candidate
Manifest 而锁死项目模型。旧包生成的项目级即梦 Skill 还允许 Prompt Writer
输出冗长反向提示词，导致即梦 4.0/5.0 Lite 收到无效排除描述。

## Acceptance

- [x] 新建 Project 默认使用 `jimeng-5.0-lite` 与固定 2K。
- [x] Candidate Image 任务停止或已有候选图后仍可切换项目模型。
- [x] 切换模型会使旧 Prompt、Candidate、Selection 谱系失效，并允许重新编译和生成，不混用不同模型结果。
- [x] 生图页停止后启用模型选择，不再显示“模型已锁定”逻辑。
- [x] Storyboard 与 Prompt Writer 指令明确每次生图无状态、只写可见画面、连续场景锚点与景别跳变规则。
- [x] Prompt Manifest 与即梦提交的 `negativePrompt` 恒为空，正向提示词不含否定句、避免项或画面外说明。
- [x] 新版 macOS arm64 应用真实安装后显示“即梦 5.0 Lite”，并能打开测试项目4。
- [x] TypeScript、Schema、中文文案、秘密扫描、全量测试与打包校验通过。

## Verification

- Node 24.18.0：`pnpm test:desktop-safe` 最终结果为 192 个测试文件通过、1 个跳过；2185 项测试通过、1 项跳过、0 失败。
- `pnpm typecheck`、Schema 26/26、中文文案 4/4、秘密扫描 767 个文件全部通过。
- 停止后切换模型的 UI/Controller 集成测试覆盖已有 Candidate Manifest 与失败状态；引擎集成测试覆盖切换后旧谱系失效、重新编译和新一轮生成。
- `dag/retired-image-submissions.json` 集成测试覆盖 `submitting`、`submitted`、模型切换和 DAG 失效，确保旧付费提交证据不丢失且内容去重。
- 历史项目 Skill/Schema/Profile 混合迁移测试通过；测试项目4已真实迁移、打开并切换为 `jimeng-5.0-lite`，旧 submitted checkpoint 已归档，未创建新即梦任务。
- 测试项目4用真实 Storyboard、角色目录和旧 Prompt Manifest 运行最终编译器：第一条 Prompt 不含重复旧风格词、场景/配角/道具背景锚点、抽象主角身份、否定句或排除项；`negativePrompt` 为空，模型为 `jimeng-5.0-lite`。
- 最终 arm64 `.app` 已安装到 `/Applications/静态漫工作台.app`；应用包内 18 个 Mach-O 均为 arm64。最后一次提示词收紧只修改确定性编译器，安装后真实 UI 验收沿用同一 UI 构建：显示 5.0 Lite、隐藏反向提示词并允许重新编译。

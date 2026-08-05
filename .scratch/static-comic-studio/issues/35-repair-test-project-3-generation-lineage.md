# 35 — 修复测试项目3生成谱系并完成真实验收

**Category:** bug
**Status:** complete
**Blocked by:** 33 — 解除候选图恢复与主动重新生成死锁；34 — 按锁定旁白规划约五秒分镜

## Problem

测试项目3保存了 16 镜旧 Storyboard、15 个历史 `submitted` 即梦任务和被恢复路径错误
增加的尝试计数。即使代码修复，既有项目仍需要安全迁移、保留已有候选与提交检查点，
并以新分镜密度重新建立后续生成谱系。

同一条生产链还暴露了提示词契约与可见进度问题：即梦 4.0 需要简洁的
正向视觉描述、固定风格前缀与空反向提示词；连续镜头需在前一镜完成后
携带前图参考，每个已完成镜头必须立即落盘并在 UI 中默认选中第一张。

## Acceptance

- [x] 打开旧项目时安全识别并修复由历史恢复造成的上限死锁，不删除已有候选或 `submitted` checkpoint。
- [x] 旧 16 镜 Storyboard 明确标记为节奏需要更新，用户可以生成新的约 60 镜版本。
- [x] 已提交任务可跨重启与旧节奏合同恢复，不消耗新尝试或创建新即梦任务。
- [x] 用户主动重新生成不受历史尝试上限阻塞；使用该镜头默认第一候选作连续参考的下游镜头同步级联失效。
- [x] 项目可设置画面风格前缀，默认为“二次元仙侠世界”；即梦提示词仅保留可见视觉信息，反向提示词恒为空。
- [x] 画面风格使用独立版本化项目配置，不改写冻结的 `project.json v2`；生图页只展示实际参与生成的正向风格与画面描述。
- [x] 连续场景使用主角参考与前一镜已生成候选，上一镜不可用时不提交下一个付费任务。
- [x] 每镜候选完成后立即落盘、刷新列表并默认选中第一张；生图页提供停止操作。
- [x] 使用“凡人1”从声音流程新建真实项目，验证分镜后生成 5 个镜头并停止。
- [x] 隔离提交构建的 DMG/ZIP、校验、Schema、中文文案、秘密扫描、arm64 Mach-O 与全量测试全部通过。

## Verification

- `pnpm typecheck`
- `pnpm test`: 2172 passed, 1 skipped, 0 failed (Node 24.18.0)
- `pnpm schema:check`: 26/26
- `pnpm copy:check`: 4/4
- `pnpm secret:scan`: 766 files passed
- `pnpm test:e2e`: packaged Electron suite passed
- `pnpm package:mac`: arm64 application package built
- `pnpm make:mac`: DMG and ZIP produced with Node 24.18.0 ABI 137
- Real GUI: 280.6-second locked narration produced 56 approved shots; all 56
  JiMeng 4.0 prompts use the configured prefix and an empty negative prompt.
- Real JiMeng: five shots succeeded, each saved four checksum-valid WebP
  candidates and default-selected candidate 1; generation stopped with no running
  task.
- Final rebuilt UI: Storyboard remains complete; the image page shows 5/56,
  the configured style and all five default selections; image and character pages
  expose no negative-prompt or exclusion-description controls.

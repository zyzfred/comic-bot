# 33 — 完整展示角色参考图并优化参考图切换

**Category:** bug
**Status:** complete
**Blocked by:** 32 — 停止正在运行的生图队列

## Problem

角色页把网站下载的完整参考图放进固定 `4:3` 媒体框，并由受挤压的自适应网格排列。
真实 `9:16` 四图因此被拆成四行，完整角色只能以很小的尺寸显示；参考图切换、生产选择
与放大审阅也缺少清晰的状态分工。

## Acceptance

- [x] 角色参考图始终按原始宽高比完整显示，不裁切、不拉伸。
- [x] 四张 `9:16` 参考图显示为一行，四张 `16:9` 参考图显示为两行。
- [x] 本地参考图使用可键盘访问的 Tab 语义，切换后在独立审阅舞台完整显示当前图片。
- [x] 审阅舞台切换只动画 `opacity` 与 `transform`，并尊重“减少动态效果”。
- [x] 放大审阅脱离卡片裁切上下文，`Escape`、关闭按钮与背景点击均可返回。
- [x] 有真实渲染器回归测试、类型检查与隔离桌面验收。

## Verification

- `pnpm vitest run src/renderer/character-design-workspace.reference-review.test.ts src/renderer/character-design-workspace.interaction.test.ts src/renderer/character-design-workspace.test.ts src/renderer/character-design-workspace-controller.test.ts src/renderer/image-review-preview.test.ts tests/renderer/character-reference-review-style.test.ts`
- `pnpm typecheck`
- `pnpm copy:check`
- `pnpm schema:check`
- `pnpm secret:scan`
- `node scripts/run-tests.mjs --mode=default --maxWorkers=2` — 193 files passed, 1 skipped; 2154 tests passed, 1 skipped.
- `pnpm package:mac`
- `node .scratch/static-comic-studio/diagnostics/character-reference-layout.mjs` — 使用真实项目内 203×360 WebP 验证四张竖图一行、完整审阅不溢出；模拟 1600×900 后验证两行。

2026-08-07 将主工作树已完成人工验收的角色页修改移植到包含最新生图链路的
`codex/unify-image-review-layout` 分支；49 项角色审核聚焦测试、TypeScript 与中文文案
检查均通过。主工作树原有未提交修改保持原样。

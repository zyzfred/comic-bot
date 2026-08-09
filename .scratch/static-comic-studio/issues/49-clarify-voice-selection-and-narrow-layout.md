# 49 — 明确音色选择并修复窄宽度布局

**Category:** bug
**Status:** complete
**Blocked by:** 34 — 选择 MiniMax 音色目录并调整完整旁白语速

## Problem

音色卡片可点击但没有未选中态的明确选择文案。目录失败时，提示和“重新载入”
占用了原本的可滚动列表行；窄宽度下该行收缩到接近零，内容侵入首个分组。

## Acceptance

- [x] 每个已分类音色都明确显示“选择”或“已选择”。
- [x] 选择操作有包含音色名的可访问名称。
- [x] 在产品最小窗口及约 620px 中心区宽度下，失败提示、重试按钮、分组计数与音色卡片不重叠。
- [x] 长目录只在声音列表内滚动。

## Verification

- `tests/e2e/narration-voice-layout.spec.ts` 先在 1180×720 打包态稳定复现 32px 重叠，修复后 1 passed。
- Renderer 音色、Controller、样式与文案聚焦测试：83 passed。
- `pnpm dlx node@24.18.0 ./node_modules/typescript/bin/tsc -b --pretty false` 通过。

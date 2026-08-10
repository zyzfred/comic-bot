# 59 — 候选图仅传输缩略预览，成片继续使用原始素材

**Category:** bug
**Status:** complete
**Blocked by:** None

## Problem

候选图工作台将 2560 × 1440 的原始 JiMeng 文件直接经媒体协议发送到 Renderer，只在 CSS 中缩放。用户挑选时消耗不必要的内存和传输带宽；但最终成片必须继续使用已验证的原始素材，不能把缩略图写回项目。

## Acceptance

- [x] 可见候选图只向 Renderer 提供长边不超过 512 px、保持原始宽高比的临时预览。
- [x] 原始候选图的路径、哈希、尺寸和选择权威不变；最终渲染读取原始已下载素材。
- [x] 缩略预览不写入项目包、日志或候选清单，并随不透明媒体授权释放。
- [x] 通过媒体协议和最终渲染权威测试覆盖预览尺寸、原图完整性与释放边界。

## Verification

- Red: 2K 源图仍以原始字节交给 Renderer，且 Main IPC 拒绝缩小后的 opaque handle。
- Green: Node 24.18.0 下预览编码、媒体授权、通用媒体协议、最终渲染权威与候选图 UI 聚焦回归 72 项通过；`pnpm typecheck` 通过。

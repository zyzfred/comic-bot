# 58 — 候选图快照必须绑定项目会话

**Category:** bug
**Status:** complete
**Blocked by:** None

## Problem

测试项目 5 的权威候选图已经完整，测试项目 6 则有缺图和失败项；界面却可能把两者显示为相同统计。候选图 Renderer 仅以 Episode 与 Project revision 判断迟到读取和事件归属，缺少不可复用的项目会话身份，无法在跨项目切换时拒绝旧响应。

## Acceptance

- [x] 候选图查询、异步操作和生产事件均绑定当前项目身份/会话；来自已关闭项目的结果绝不被当前工作区采纳。
- [x] 同 Episode ID、同 revision 的两个不同项目也不能共享可见快照、错误状态或预览授权。
- [x] 打开另一项目后，Renderer 仅显示新项目权威快照，且旧预览授权被释放。
- [x] 通过 Renderer 公开控制器边界和 Main IPC 会话边界回归测试覆盖上述竞态。

## Verification

- Red: `同 Episode、同修订的另一项目不能复用旧候选图快照`、跨项目生产事件和迟到操作身份断言失败。
- Green: Node 24.18.0 下候选图 Renderer、预览授权和 Main IPC 聚焦回归 53 项通过；`pnpm typecheck` 通过。

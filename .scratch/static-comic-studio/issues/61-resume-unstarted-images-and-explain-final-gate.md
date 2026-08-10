# 61 — 显式续跑未开始镜头并说明成片素材门禁

**Category:** bug
**Status:** complete
**Blocked by:** 57 — 单镜头生图恢复应返回可操作状态；60 — 单镜头恢复回归断言与队列边界对齐

## Problem

单镜头恢复在 57 后会按用户意图只处理目标镜头。若同一 Episode 仍有从未开始的镜头，工作台只显示“缺图”统计，没有提供继续处理这些镜头的显式操作。测试项目 5 和 6 因此都停在 44 / 62 个镜头：18 个镜头保持 `ready / attempts=0`，而不是失败。

成片必须拒绝缺少已选原图的镜头；但当最终工作台尚无快照时，`render.inputs_missing` 被折叠为泛化的“成片暂时不可用”，用户无法知道应先回到生图补齐素材。

## Acceptance

- [x] 部分完成且存在 `not_started` 镜头时，生图工作台显示带准确数量的显式“继续生成剩余镜头”操作。
- [x] 继续操作只在用户点击后调用既有批量继续入口；不会在单镜恢复完成后自动提交剩余镜头。
- [x] 缺少已选图片导致的成片门禁即使没有最终快照，也显示中文原因与恢复路径，不显示原始问题码。
- [x] Renderer 交互及成片呈现回归测试覆盖上述边界，并通过类型检查。

## Verification

- Red：部分完成快照未显示“继续生成剩余 2 个镜头”；控制器不会把用户点击传给批量继续边界；Production Engine 对无人工接管的 `episode.images.continue` 返回 `images.takeover_not_required`；最终快照为空时将 `render.inputs_missing` 显示为泛化工作台错误。
- Green：Node 24.18.0 下 Production Engine 回归 80 项、Renderer 与渲染权威回归 99 项通过；`pnpm typecheck`、`pnpm schema:check`、`pnpm copy:check` 和 `pnpm secret:scan` 通过。
- 全量：Node 24.18.0 下 `pnpm test` 为 211 个测试文件通过、1 个跳过；2,326 项通过、1 项跳过、0 失败。未启动 Electron、Chrome、即梦或真实渲染流程。

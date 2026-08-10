# 57 — 单镜头生图恢复应返回可操作状态

**Category:** bug
**Status:** complete
**Blocked by:** None

## Problem

用户点击“重试本镜头”或“重新生成本镜”后，协调器在目标镜头完成后继续驱动同一 Episode 的其他 ready 镜头。调用方因此长期保持“生成中”，而失败镜头的恢复动作被禁用；后续失败还会被误认为是用户刚刚点击的镜头。`即梦页面需要检查` 也只给出泛化提示，缺少明确的下一步入口。

## Acceptance

- [x] 单镜头重试和重新生成只处理用户指定的镜头；目标镜头进入完成、失败或人工接管后立即返回权威快照。
- [x] 终态失败后 Renderer 回到空闲状态，用户可再次选择“继续获取已有结果”或“重新生成本镜”。
- [x] 页面状态不可确认时以固定中文说明“无法确认当前任务状态”，提供打开 Chrome 的明确动作，不显示原始页面、URL 或异常。
- [x] 通过 Production Engine 和 Renderer 交互测试覆盖：目标完成而其他镜头尚 ready、目标失败、以及页面状态异常三条路径。

## Verification

- Node 24.18.0 红测：`storyboard-prompts` 中单镜头重试与重新生成均继续驱动
  `shot_002`、`shot_003`，与用户意图冲突；页面异常文案也未说明无法确认任务状态。
- Node 24.18.0 绿测：聚焦的 Production Engine 与 Renderer 交互用例 5 项通过；
  `pnpm typecheck` 通过。

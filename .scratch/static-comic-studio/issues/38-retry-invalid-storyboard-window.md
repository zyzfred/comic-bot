# 38 — 自动重试无效的分镜窗口

**Category:** bug
**Status:** in-progress
**Blocked by:** 37 — 停止后换模型并落实无状态提示词

## Problem

五分钟 Episode 会被拆成多个最多 12 镜头的 Storyboard Agent 窗口。测试项目5的前两个窗口已经成功持久化，第三个窗口返回
`storyboard_director.schema_invalid` 后，协调器立即终止整集并让 UI 显示零分镜和“现有内容未更改”，用户无法判断失败窗口，也无法从同一次操作自动恢复。

## Acceptance

- [ ] 一个窗口首次返回可重试的 Schema/Semantic 无效结果时，只重跑该窗口一次。
- [ ] 已成功窗口继续复用，不重复运行；恢复后完整合并全部 62 个镜头。
- [ ] 第二次仍无效时保持失败且可由用户重试，不形成无限循环。
- [ ] UI 区分 Agent 输出无效与“内容未更改”，提供可行动的简体中文说明。
- [ ] 测试项目5真实重试后生成完整分镜并允许进入生图链路。
- [ ] TypeScript、聚焦测试、全量测试及 macOS arm64 打包验收通过。

## Verification

- Pending.

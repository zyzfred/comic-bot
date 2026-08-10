# 60 — 单镜头恢复回归断言与队列边界对齐

**Category:** test
**Status:** complete
**Blocked by:** 57

## Problem

57 已将“重试本镜头”和“重新生成本镜”收敛为只处理用户指定镜头，但三条既有 Production Engine 测试仍预期该动作会继续处理其他 ready 镜头。旧断言混淆了单镜恢复与“继续生图”的队列职责，导致全量回归无法表达实际产品边界。

## Acceptance

- [x] 单镜头重试、提交恢复和重新生成的测试只断言目标镜头被驱动。
- [x] 未触及的 ready 镜头保留为未开始；批量继续动作仍由独立用例覆盖。
- [x] 全量测试通过。

## Verification

- Node 24.18.0：`pnpm exec vitest run tests/engine/storyboard-prompts.test.ts --testNamePattern='Candidate Image generation resumes human takeover|stopping Candidate Image generation preserves published candidates|explicit Candidate Image regeneration discards'` 3 项通过；`pnpm typecheck` 通过。
- Node 24.18.0：`pnpm test` 211 个测试文件通过、1 个跳过；2,323 项通过、1 项跳过、0 失败。

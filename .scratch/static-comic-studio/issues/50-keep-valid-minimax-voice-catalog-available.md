# 50 — 保持有效 MiniMax 音色目录可用

**Category:** bug
**Status:** complete
**Blocked by:** 48 — 接收 MiniMax 真实克隆音色目录

## What happened

用户在声音阶段仍看到“声音列表未能载入”，界面只显示两个本地兜底音色，
无法选择 MiniMax 帐户中的普通话系统音色和已克隆音色。

## What I expected

单条不符合产品筛选规则的系统音色不应阻断其余有效目录；用户应能搜索、筛选、
试听并选择所有合资格的普通话与已克隆音色。

## Steps to reproduce

1. 在设置中配置中国区 MiniMax 凭据。
2. 打开一个 Project 并进入声音阶段。
3. 查看声音目录。
4. 目录显示载入失败，只剩本地默认男声和女声。

## Acceptance

- [x] 有效的普通话系统音色和已克隆音色可正常载入。
- [x] 不合资格的非普通话系统音色不会让整份目录降级。
- [x] 其余 Provider 字段与 Project 内的 Voice ID 仍保持严格校验。
- [x] 真实已安装应用不再显示本地兜底目录。

## Verification

- `pnpm dlx node@24.18.0 ./node_modules/vitest/vitest.mjs run tests/narration/minimax-narration-adapter.test.ts`
  — 公开 MiniMax 适配器回归测试先稳定复现目录失败，修复后 `22 passed`。
- `pnpm dlx node@24.18.0 ./node_modules/vitest/vitest.mjs run tests/narration/minimax-narration-adapter.test.ts tests/narration/calibrated-narration-adapter.test.ts tests/engine/utility-production-narration-bridge.test.ts tests/engine/narration-master.test.ts`
  — MiniMax 适配器、语速校准包装器、Utility 桥接与 Production Engine 公开查询 `78 passed`。
- `pnpm dlx node@24.18.0 ./node_modules/typescript/bin/tsc --noEmit` — 通过。
- `pnpm dlx node@24.18.0 scripts/secret-scan.mjs` — `Secret scan passed (737 files)`。
- 使用当前本机设置执行的脱敏真实目录闭环由失败转为通过；诊断探针已删除，
  未记录凭据、Voice ID 或 Provider 原始响应。

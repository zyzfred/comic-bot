# 48 — 接收 MiniMax 真实克隆音色目录

**Category:** bug
**Status:** complete
**Blocked by:** 34 — 选择 MiniMax 音色目录并调整完整旁白语速

## Problem

中国区 `get_voice` 成功返回已克隆音色时，`voice_name` 可能是空字符串。
当前目录会因一条空名称拒绝整份成功响应，用户只能看到本地默认音色。

## Acceptance

- [x] 有效 Voice ID 且空 `voice_name` 的已克隆音色使用 Voice ID 作为显示名。
- [x] 其他目录字段继续严格校验，不保存 Provider 原始响应或凭据。
- [x] 公开目录接口返回普通话系统音色与已克隆音色。

## Verification

- `pnpm dlx node@24.18.0 ./node_modules/vitest/vitest.mjs run tests/narration/minimax-narration-adapter.test.ts tests/narration/calibrated-narration-adapter.test.ts tests/engine/utility-production-narration-bridge.test.ts tests/engine/narration-master.test.ts`
  — 76 passed.
- `pnpm dlx node@24.18.0 ./node_modules/typescript/bin/tsc -b --pretty false` 通过。

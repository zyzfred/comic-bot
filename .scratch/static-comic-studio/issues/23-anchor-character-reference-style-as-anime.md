# 23 — 将角色参考图风格锚定为二次元

**Category:** bug
**Status:** complete
**Blocked by:** 22 — 防止 Agent 运行时探测阻塞项目打开

## Problem

角色参考图默认提示词使用“2D 中国仙侠风”。实际生图中该媒介描述不足以稳定
约束为二次元视觉语法，可能产出三维渲染风格。

## Acceptance

- [ ] 角色参考图的共享默认提示词使用“二次元”作为明确风格锚点。
- [ ] 不改变分镜候选图提示词、模型、比例、数量或已有 Local Reference。
- [ ] 有针对提示词构造的离线回归测试，覆盖二次元锚点。

## Verification

- `pnpm vitest run tests/contracts/character-design-contract.test.ts tests/engine/character-designs.test.ts`
  （59 项通过）。
- `pnpm typecheck && pnpm schema:check && pnpm copy:check && pnpm secret:scan && git diff --check`。
- `pnpm test`（188 个文件通过、1 个跳过；2,130 项通过、1 项跳过）。

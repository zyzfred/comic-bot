# 52 — 让分镜 Agent 只推断创意字段

**Category:** bug
**Status:** ready-for-human
**Blocked by:** None

## What happened

项目 6 的分集、节拍和角色均已完成，但分镜 Agent 连续两次返回
`storyboard_director.schema_invalid`，页面没有生成任何镜头。当前 Codex 输出合约仍要求 Agent
重复填写由应用掌握并会被覆盖的 Project 身份、哈希、镜头 ID、帧边界、旁白引用、画幅和裁切几何，
任意冗余字段偏差都会在创意结果进入规范化之前令整窗失败。

## What I expected

Codex 只负责每个节拍槽的画面、人物、动作、表情、构图、光线、道具和运镜意图；应用负责补齐并
严格验证所有确定性生产字段。有效创意结果不应因重复抄写权威数据失败，真正缺失或空白的创意字段
仍必须拒绝且只自动重试一次。

## Acceptance

- [x] Codex 临时输出 Schema 只要求分镜创意字段、角色/文本身份引用和运镜意图，不再要求确定性生产字段。
- [x] 分镜协调器在严格 portable Schema 与语义验证前补齐 Project 身份、哈希、Run ID、镜头 ID、帧边界、旁白引用、画幅及裁切几何。
- [x] Kimi 或历史完整分镜输出继续兼容，并采用相同的本地严格校验。
- [x] 缺失、空白或超限的创意字段仍失败；镜头数量与节拍槽不一致仍只自动重试一次。
- [x] 通过 Production Engine 公开接口的回归测试证明省略确定性字段的 5 分钟分镜可完整生成。
- [ ] 项目 6 的副本可完成分镜生成；原项目不被测试修改。
- [x] TypeScript、聚焦测试、全量测试、Schema、中文文案与秘密扫描通过。

## Verification

- `pnpm dlx node@24.18.0 ./node_modules/vitest/vitest.mjs run tests/engine/storyboard-prompts.test.ts -t 'creative-only Storyboard inference' --reporter=verbose`
  — 回归先以 `storyboard_director.schema_invalid` 稳定失败；最小补齐后 `1 passed`，60 镜完整生成。
- `pnpm dlx node@24.18.0 ./node_modules/vitest/vitest.mjs run tests/engine/storyboard-prompts.test.ts -t 'creative-only Storyboard inference can retry' --reporter=verbose`
  — 单镜精简结果先以 `storyboard.retry_invalid` 失败；补齐锁定镜头的确定性字段后通过。
- `pnpm dlx node@24.18.0 ./node_modules/vitest/vitest.mjs run tests/engine/storyboard-prompts.test.ts -t 'oversized creative references' --reporter=verbose`
  — 193 条未知引用先被错误过滤并放行；修复后返回非重试的 `storyboard_director.resource_limit`。
- `pnpm dlx node@24.18.0 ./node_modules/typescript/bin/tsc -b --pretty false`
  — TypeScript build 通过，0 项错误。
- `pnpm dlx node@24.18.0 ./node_modules/vitest/vitest.mjs run tests/agents/batch-provider-results.test.ts tests/contracts/storyboard-contract.test.ts tests/engine/storyboard-prompts.test.ts --reporter=dot`
  — Provider、合同与 Production Engine 分镜链 `189 passed`，0 失败。
- 双轴代码审查复核：Standards 0 findings；Spec 0 findings。
- `pnpm dlx node@24.18.0 scripts/run-tests.mjs --mode=desktop-safe`
  — 208 files passed、1 skipped；2309 tests passed、1 skipped，0 失败。
- Schema 26 tests、中文文案 4 tests、743 files 秘密扫描、TypeScript 与
  `git diff --check` 全部通过。
- Node 24.18.0 成功生成包内版本为 0.1.6 的 arm64 App、DMG 与 ZIP；
  DMG 校验和与 ZIP 归档完整性通过。
- 待新打包应用在项目 6 副本上完成真实 Agent 验收后，将本票转为 `complete`。

# 51 — 保持音乐与节拍工作区稳定

**Category:** bug
**Status:** complete
**Blocked by:** None

## What happened

用户进入音乐与节拍阶段后，即使没有任何操作，已经载入的音乐库、Beat Map 和轨道顺序
仍会持续被“正在读取节拍…”替换，造成整个中央工作区频闪。

## What I expected

首次读取完成后，已有 Beat Map、配乐计划和当前选择应持续可见。只有 Project 或分集时间线
的权威版本真正变化时才重新载入；普通渲染和后台通知回调更新不应卸载工作区。

## Steps to reproduce

1. 打开一个已有旁白时间线和配乐计划的 Project。
2. 进入音乐与节拍阶段。
3. 等待 Beat Map 首次载入完成，不进行其他操作。
4. 中央工作区在完整内容和“正在读取节拍…”之间持续切换。

## Acceptance

- [x] 首次载入完成后，未变化的 Project 和时间线不会再次进入整页读取态。
- [x] 后台状态通知回调的引用变化不会触发节拍工作区重新载入。
- [x] 真正变化的 Project 或时间线权威仍能触发重新载入并采用新快照。
- [x] 已显示的当前轨道、焦点与滚动位置不会因无关刷新丢失。
- [x] 真实打包应用载入已有 Project 后，音乐与节拍工作区连续保持稳定。

## Verification

- `pnpm dlx node@24.18.0 ./node_modules/vitest/vitest.mjs run src/renderer/rhythm-workspace-controller.interaction.test.ts`
  — 回调引用变化回归先稳定失败为 `expected ready, received loading`，修复后 `2 passed`；
  同时确认真实 Project 与时间线版本变化仍采用下一份 Beat Map。
- `pnpm dlx node@24.18.0 ./node_modules/vitest/vitest.mjs run src/renderer/rhythm-workspace-controller.interaction.test.ts src/renderer/rhythm-workspace-controller.test.ts`
  — Renderer Hook 与节拍控制器 `22 passed`。
- `pnpm dlx node@24.18.0 scripts/run-tests.mjs --mode=desktop-safe`
  — `207 passed, 1 skipped` 个测试文件，`2302 passed, 1 skipped` 项测试，`0 failed`。
- `pnpm dlx node@24.18.0 node_modules/.bin/json2ts --input docs/schemas/project.schema.json --output src/shared/generated/project-manifest.ts --cwd docs/schemas --no-enableConstEnums && pnpm dlx node@24.18.0 ./node_modules/typescript/bin/tsc -b --pretty false`
  — TypeScript build 通过，`0` 项错误。
- `pnpm dlx node@24.18.0 ./node_modules/vitest/vitest.mjs run tests/contracts/schema.test.ts`
  — Project Schema `26 passed`。
- `pnpm dlx node@24.18.0 ./node_modules/vitest/vitest.mjs run tests/contracts/copy.test.ts tests/contracts/renderer-copy-literals.test.ts`
  — 中文文案 `4 passed`。
- `pnpm dlx node@24.18.0 scripts/secret-scan.mjs && git diff --check`
  — `Secret scan passed (739 files)`，diff 检查通过且无输出。
- 当前 arm64 打包应用使用同一已有 Project 验收：修复前连续 3 秒出现 `47–56` 次
  ready/loading 切换；修复后 `193` 次逐帧采样全部 ready，`0` 次切换、`0` 次读取态、
  `0` 次缺失态。专用诊断脚本与录屏帧缓存已删除。

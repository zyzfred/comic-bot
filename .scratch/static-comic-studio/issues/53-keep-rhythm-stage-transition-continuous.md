# 53 — 保持节拍阶段切换连续

**Category:** bug
**Status:** in-progress
**Blocked by:** 51 — 保持音乐与节拍工作区稳定

## What happened

Issue 51 已停止无操作时的持续刷新反馈循环，但用户切换到已有 Beat Map 的节拍阶段时，
后台权威刷新仍会用“正在读取节拍…”卸载现有工作区；全局工作区从透明开始的入场动画又放大了
这次替换，因此仍能看到频闪。保存一次调整后的 Project revision 更新也会经过同一刷新链路。

## What I expected

同一分集已有可用快照时，后台刷新保持当前 Beat Map、轨道、检查器和选择，仅暂时禁用写操作；
切换到其他尚无匹配快照的分集时才显示真实加载态。节拍阶段不执行整页透明入场。连续保存时，
每次请求使用上一次成功响应的新 Project revision，最后一次成功响应成为界面权威。

## Acceptance

- [x] 同一已选分集存在快照时，后台刷新不再以 loading 文案替换完整工作区。
- [x] 切换到尚无匹配快照的分集时仍显示真实 loading，不展示上一集内容。
- [x] 节拍阶段关闭整页透明入场动画；其他阶段的统一过渡保持不变。
- [x] 后台刷新期间写操作继续禁用。
- [x] 连续两次保存使用递进的 Project revision，并采用最后一次成功返回的完整计划。
- [x] Renderer 展示、Hook 交互和样式测试覆盖以上边界。
- [ ] 全量测试、Schema、中文文案、秘密扫描与新安装包验收通过。

## Verification

- Red：`src/renderer/rhythm-workspace.test.ts` 中已有同分集快照且 `loading=true` 时，
  工作区被 loading 文案替换；修复后保留完整网格，切换分集仍显示 loading。
- Red：`tests/renderer/rhythm-workspace-style.test.ts` 首次执行找不到节拍阶段动画覆盖；
  修复后匹配 `animation: none`。
- `pnpm dlx node@24.18.0 ./node_modules/typescript/bin/tsc -b --pretty false`
  — TypeScript build 通过，0 项错误。
- `pnpm dlx node@24.18.0 ./node_modules/vitest/vitest.mjs run src/renderer/rhythm-workspace.test.ts src/renderer/rhythm-workspace-controller.test.ts src/renderer/rhythm-workspace-controller.interaction.test.ts tests/renderer/rhythm-workspace-style.test.ts --reporter=dot`
  — 4 files、73 tests passed，0 失败。

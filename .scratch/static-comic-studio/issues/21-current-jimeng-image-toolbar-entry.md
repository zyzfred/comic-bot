# 21 — 适配当前即梦图片工具栏

**Category:** bug
**Status:** complete
**Blocked by:** 20 — 明确结束未认领的角色图任务

**What to repair:** 即梦图片工作区已将比例、分辨率和生成数量合并为一个参数按钮，模型选项也附带说明文字。角色参考图自动化必须识别当前已选模型，并通过当前参数工具栏配置 `9:16 / 高清 2K / 4`，不得把配置失败误报为已提交的生成任务。

## Acceptance

- [x] 当前模型已是 `jimeng-4.0` 时，不打开模型菜单等待过期的精确选项名称。
- [x] 当前合并参数按钮可配置 `9:16`、`高清 2K` 和 `4`。
- [x] 提示词只在全部配置成功后写入；单次提交语义与恢复检查点不变。
- [x] 有离线回归测试，且以专用已登录 profile 做无提交工具栏探测。

## Verification

- `pnpm exec vitest run tests/images/jimeng-browser-adapter.test.ts`（47 项通过）
- `pnpm typecheck && pnpm schema:check && pnpm copy:check && pnpm secret:scan && git diff --check`
- `pnpm test`（188 个测试文件通过，1 个跳过；2,129 项通过，1 项跳过）
- 使用应用专用已登录 profile 对 `https://jimeng.jianying.com/ai-tool/home/?type=image` 进行无提示词、无提交探测：模型为 `图片 4.0`，参数菜单可选 `9:16 / 高清 2K / 4`。

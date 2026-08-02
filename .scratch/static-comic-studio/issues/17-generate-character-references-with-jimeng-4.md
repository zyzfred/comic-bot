# 17 — 用即梦 4.0 生成角色参考图

**Category:** enhancement
**Status:** complete
**Blocked by:** 16 — 增加本地角色库与可移植导入

**What to build:** 在角色设计阶段使用应用专属即梦 Chrome 会话，为已批准的角色生成提示词创建白底、正面、全身的 2D 中国仙侠风参考图。角色参考图固定使用免费即梦 4.0；它与分镜候选图的模型选择互不混淆。

- [x] 提交前显示“即梦 4.0（免费）”和最终角色提示词，且用户可编辑后确认。
- [x] 每次生成只提交一个角色状态；登录、验证、失败和恢复沿用应用专属 Chrome 的人工接管规则，不自动重投。
- [x] 成功图片先作为项目 Local Reference 保存，再可选择发布到 Character Library；不替换原有参考图。
- [x] 生成请求固定包含白色背景、正面、全身、2D 中国仙侠风，并保留角色状态的可编辑视觉描述。
- [x] 不把 Cookie、凭据、原始 Provider 输出或浏览器选择器泄露到项目、日志、测试夹具或提交。
- [x] 公共生产命令、恢复投影和角色工作区行为先红后绿；变更角色图不得改写文字分镜或提交分镜候选图。

## Verification

- `pnpm vitest run tests/engine/character-designs.test.ts`
- `pnpm vitest run src/renderer/character-design-workspace.interaction.test.ts src/renderer/character-design-workspace.test.ts`
- `pnpm typecheck`
- `pnpm schema:check`
- `pnpm copy:check`
- `pnpm secret:scan`
- `pnpm test` — 187 passed, 1 skipped; 2,111 passed, 1 skipped.

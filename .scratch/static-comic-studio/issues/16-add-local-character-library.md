# 16 — 增加本地角色库与可移植导入

**Category:** enhancement
**Status:** complete
**Blocked by:** 15 — 将角色设计纳入主流程

**What to build:** 增加侧边栏“本地角色库”，直接管理用户选择的本地文件夹。角色库条目含名称、角色生成提示词和参考图；可从库导入到当前项目，也可将当前项目已批准的角色发布到库。项目导入时必须物化副本，不能依赖外部路径。

- [x] 默认名称使用“角色名－状态”；用户可在发布时填写自定义名称，冲突采用可见且稳定的递增后缀。
- [x] 用户可选择并在 Finder 打开角色库文件夹，浏览、导入、发布和重命名条目；不使用数据库。
- [x] 从角色库导入后，项目获得独立的 Character Design 与 Local References；移动、编辑或删除库原文件不会损坏项目。
- [x] 角色库不保存密钥、Cookie、访问令牌、剧本文本或 Provider 原始错误。
- [x] 文件系统、公共桌面接口、角色工作区和项目可移植性以红绿测试覆盖。

## Verification

- `pnpm vitest run tests/characters/character-library.test.ts tests/engine/character-designs.test.ts tests/main/project-ipc-character-designs.test.ts tests/main/preload-character-designs.test.ts src/renderer/character-library-workspace.test.ts`
- `pnpm typecheck`
- `pnpm schema:check`
- `pnpm copy:check`

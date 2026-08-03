# 22 — 防止 Agent 运行时探测阻塞项目打开

**Category:** bug
**Status:** completed
**Blocked by:** 21 — 适配当前即梦图片工具栏

## Problem

在已存在完成剧本分析的项目中，桌面应用在 `project.open` 已持有本地
`project.lock` 后，可能持续停留在“正在打开…”。项目打开后的 Agent 运行时
重新校验与本地项目读取共用同步链路；若 CLI 探测未返回，角色参考图等不依赖
该探测的本地工作流也无法进入。

## Acceptance

- [x] Agent 运行时探测未返回时，项目打开不会无限期停留在“正在打开…”。
- [x] 已存在的项目权威文件、旁白锁定状态与即梦恢复检查点不被改写或重复提交。
- [x] 运行时不可用仍以既有的可恢复状态呈现，不泄露原始 CLI 输出。
- [x] 有离线回归测试覆盖“完成剧本分析 + 永不返回的运行时解析”这一打开路径。

## Verification

- 延后恢复的永久挂起运行时解析在受限等待后返回；已完成的剧本分析
  与项目修订保持不变。
- `pnpm typecheck`、`pnpm schema:check`、`pnpm copy:check`、
  `pnpm secret:scan` 通过。
- `pnpm test` 通过：188 个文件通过、1 个跳过；2130 项通过、1 项跳过。

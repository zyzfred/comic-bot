# 63 — 集成本地项目库与安全切换入口

**Category:** enhancement
**Status:** complete
**Blocked by:** 62 — 锁屏中断后恢复候选图队列

## Problem

0.1.8 已包含音色目录与锁屏续跑修复，但应用完成最后制作阶段后仍缺少稳定的
Project 管理入口。项目库实现只存在于另一个未提交工作区，尚未集成到当前发布基线。

## Acceptance

- [x] 应用以版本化本地 JSON 文件记录成功创建或打开的 Project，不写入 Project 包，
      不引入数据库。
- [x] 启动页列出所有已记录 Project，可进入任意一项、创建新 Project 或手动打开其他
      Project。
- [x] 制作侧边栏与成片终点均提供“项目库”入口；返回前安全关闭当前 Project，并
      撤销媒体授权。
- [x] 项目目录损坏不阻断手动打开；产品问题使用简体中文稳定文案。
- [x] 通过 Desktop API、Main IPC 与 Renderer 公开边界测试，不启动 Electron、Chrome
      或真实 Provider。

## TDD seam

1. Renderer 应用公开交互：启动时展示项目库、直接打开、创建、手动打开与返回。
2. Desktop API/Main IPC：目录持久化、成功创建/打开后登记、按 Project ID 打开与关闭。

## Verification

- 项目库、打开回滚、兼容页、成片终点与问题文案聚焦回归：13 个文件、89 项通过。
- `pnpm typecheck`：通过。
- `pnpm copy:check`：4 项通过。
- `pnpm schema:check`：26 项通过。
- `pnpm secret:scan`：通过（766 个文件）。
- `git diff --check`：通过。
- Node 24.18.0 下单工作进程完整测试：215 个文件通过、1 个跳过；2349 项通过、1 项跳过。
- 双轴审查修复：损坏目录可自愈、Catalog ID 在 ProjectStore 打开前强校验、目录持久化失败返回稳定 notice、兼容页保持唯一动作、移除内部 Catalog mock 与重复打开/关闭逻辑。
- 未启动 Electron、Chrome 或真实 Provider。

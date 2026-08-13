# 65 — 恢复地址匹配但内容空白的即梦已提交任务

**Category:** bug
**Status:** complete
**Blocked by:** 64 — 强制从最新发布 Tag 开始版本开发

## Problem

候选图任务已经保存 `submitted` 检查点，但即梦在提交后先短暂进入空白
`workspace`，随后才异步跳转到真实任务。旧适配器把短暂地址持久化，恢复时又只凭
地址认定工作区正确，于是在“开启你的新创作”页面等待结果直至
`images.result_timeout`；应用重启后仍会重复这一过程。

## Acceptance

- [x] 新提交会等待真实工作区地址稳定，不再持久化短暂空白工作区。
- [x] 历史错误检查点只在最近任务中存在唯一、完整且提示词精确相等的结果时迁移，
      并先把真实哈希任务 ID 持久化，再读取候选；不会再次点击付费生成。
- [x] 两个最近任务提示词相同时拒绝迁移；登录、验证和不匹配工作区仍遵守既有安全边界。
- [x] 通过公开 Browser Image Generator 接缝的离线 Playwright 回归复刻 Project 5 状态。
- [x] Project 5 的镜头 50 已恢复，全部 64 个镜头生成及默认选图成功，已有 57 个镜头不被改写。

## TDD seam

通过 `BrowserImageGenerator.generate()` 驱动本地 HTTP 页面夹具：第一次进入错误的空白
工作区，最近任务中呈现四张候选；另用两个相同提示词的最近任务验证歧义拒绝。测试只
观察检查点、完成结果与总提交次数，不调用私有函数。

## Verification

- 首轮 Red：Node 24.18.0 下运行
  `pnpm exec vitest run tests/images/jimeng-browser-adapter.test.ts -t "submitted recovery resynchronizes" --reporter=dot`，
  稳定失败为 `browser.generation_failed` / `completion_detection`。
- 第二轮 Red：`pnpm exec vitest run tests/images/jimeng-browser-adapter.test.ts -t
  "refuses two recent completed tasks" --reporter=dot` 稳定失败，证明旧实现会选择首个
  同提示词任务并伪装成旧 ID。
- Green：唯一匹配返回 `resynchronized` 与真实哈希任务 ID；歧义匹配拒绝且
  `submitRequests === 0`。即梦适配器完整离线回归 70/70、Utility/Main 协议桥接
  32/32、角色图协调器 48/48、检查点写入顺序回归通过，`pnpm typecheck` 通过。
- Full suite：Node 24.18.0 下 `pnpm test` 为 216 个文件通过、1 个跳过；
  2,358 项通过、1 项跳过、0 失败。
- Project 5：DAG 中 `images.generate` 64/64、`images.select_default` 64/64 成功；
  镜头 50–56 共 28/28 个候选文件为 2560×1440 且 SHA-256 校验通过。修复前已有
  57 个镜头的 `generationInputSha256` 与候选文件 SHA-256 指纹保持
  `e329851af7a4b05199b587dd412895bd4faeaeee04afbeb0db5a987c01e785ee`。

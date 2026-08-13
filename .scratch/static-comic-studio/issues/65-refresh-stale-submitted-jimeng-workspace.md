# 65 — 恢复地址匹配但内容空白的即梦已提交任务

**Category:** bug
**Status:** in-progress
**Blocked by:** 64 — 强制从最新发布 Tag 开始版本开发

## Problem

候选图任务已经保存 `submitted` 检查点，专属 Chrome 也停留在哈希匹配的即梦
`workspace` 地址，但页面内容仍是“开启你的新创作”空编辑器。恢复逻辑只凭地址认定
当前工作区正确，随后在同一空页面等待结果直至 `images.result_timeout`；应用重启后仍会
重复这一过程。

## Acceptance

- [ ] 恢复已提交任务时，地址匹配但仍显示空创作编辑器的工作区会被重新同步一次。
- [ ] 同步后只读取原 `submissionId` 对应的结果，绝不再次点击付费生成。
- [ ] 正常已加载的当前工作区不增加刷新；登录、验证和不匹配工作区仍遵守既有安全边界。
- [ ] 通过公开 Browser Image Generator 接缝的离线 Playwright 回归复刻 Project 5 状态。
- [ ] Project 5 的镜头 50 能恢复，剩余镜头可继续完成，且已有 57 个镜头不被改写。

## TDD seam

通过 `BrowserImageGenerator.generate()` 驱动本地 HTTP 页面夹具：第一次进入匹配工作区
只呈现空创作编辑器，重新同步后呈现四张候选。测试只观察完成结果与总提交次数，
不调用私有函数。

## Verification

- Red：Node 24.18.0 下运行
  `pnpm exec vitest run tests/images/jimeng-browser-adapter.test.ts -t "submitted recovery resynchronizes" --reporter=dot`，
  稳定失败为 `browser.generation_failed` / `completion_detection`；1 项失败、65 项跳过。
- Green：同一命令通过；1 项通过、65 项跳过。即梦适配器完整离线回归 66/66 通过，
  `pnpm typecheck` 通过。
- Full suite：Node 24.18.0 下 `pnpm test` 为 216 个文件通过、1 个跳过；
  2,358 项通过、1 项跳过、0 失败。Schema 26/26、中文文案 4/4、秘密扫描
  768 个文件、差异格式检查均通过。
- Project 5：待记录。

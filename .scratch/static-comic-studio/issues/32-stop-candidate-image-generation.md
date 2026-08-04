# 32 — 停止正在运行的生图队列

**Category:** enhancement
**Status:** complete
**Blocked by:** 31 — 逐镜头发布即梦 WebP 候选图

## Problem

候选图生成队列运行时，生图页只有等待整批结束的路径。用户无法在已经看到满意候选
后停止剩余镜头，也无法通过明确的产品动作要求协调器中断当前浏览器操作并保留已经
发布的候选和付费提交检查点。

## Acceptance

- [x] 生图运行时显示“停止生图”，停止请求进行中显示“正在停止…”，且不能重复提交。
- [x] 停止命令只针对当前 Episode 的候选图运行，能够与长时间运行的生成命令并发。
- [x] 已发布候选、默认/手动选择和 `submitted` 检查点保持不变；停止不会重新提交即梦任务。
- [x] 停止完成后页面读取权威快照，未完成镜头显示可恢复状态。
- [x] 真实验收在一个新即梦任务的首张候选可见并默认选中后停止剩余生图。
- [x] 测试项目3的现有 `submitted` 检查点先恢复已完成任务，不产生新的付费提交，
      且至少一个真实镜头在程序中显示候选图并默认选择第 1 张。

## Verification

- Engine cancellation tracer bullet preserves the first published/default-selected
  candidate, interrupts the submitted second Shot, starts no third Shot, and resumes
  the second Shot with only its existing `submissionId`: passed.
- Utility cancel validation, Main IPC, preload, real React duplicate-stop guard,
  Renderer batch-retry stop gate and Chinese button states: passed.
- Two-axis review follow-ups: a late stop response cannot overwrite a newer
  same-Episode operation, and a manual ordinal-4 selection survives stop: passed.
- Release acceptance, 2026-08-04: Test Project 3 recovered Shot 01 from its
  existing `submitted` checkpoint without a new provider task. Four WebP files
  were persisted, the running page changed from 0/16 to 1/16, and Candidate 1
  appeared selected by default before the batch request settled.
- Release acceptance, 2026-08-04: a second historical-recovery pass exposed
  “停止生图”; stopping preserved the four published files/default selection,
  left no running node, terminalized the active Shot as `images.interrupted`,
  and prevented the remaining five Shots from being retried.
- Paid-boundary acceptance, 2026-08-04: an isolated copy made exactly one Shot
  eligible for a fresh submission. Its checkpoint advanced from absent to
  `submitted` exactly once, four additional WebP files were published, the page
  updated from 1/16 to 2/16 without reload, and Candidate 1 was selected by
  default. The single-Shot operation then settled naturally. The fresh-submit
  path and stop path were deliberately split across two bounded real runs so
  the one-task cost cap could not be exceeded.

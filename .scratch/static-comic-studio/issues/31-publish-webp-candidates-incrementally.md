# 31 — 逐镜头发布即梦 WebP 候选图

**Category:** bug
**Status:** complete
**Blocked by:** 30 — 升级旧项目的内置分镜 Agent Schema

## Problem

当前即梦工作区返回 WebP 候选图。浏览器适配器能够校验并暂存这些图片，但候选图
协调器和便携 Candidate Manifest 合同只接受 PNG/JPEG，导致每个已完成镜头最终
失败为 `images.download_failed`，项目没有候选文件。即使某镜头成功发布，生图页
也不订阅现有的逐镜头 Production Event，只会在整批命令结束后刷新。

## Acceptance

- [x] 合法 WebP 候选图可通过 Production Engine 落入项目并进入 Candidate
      Manifest，不转码、不丢失原始字节。
- [x] 第一个成功候选在同一发布边界内成为默认选择。
- [x] 生图命令仍在运行时，当前 Episode 收到逐镜头完成/失败/等待事件后增量刷新；
      事件突发不会制造无界并发查询。

## Verification

- Production Engine WebP tracer-bullet: passed.
- Real React controller event refresh and burst coalescing: passed.
- Corrupt extended WebP rejection and selected WebP Final Timeline/render staging:
  passed after two-axis review fixes.
- Candidate contract, Schema 26/26, Chinese copy 4/4, TypeScript and secret scan:
  passed.
- Real `submitted` recovery remains a release acceptance item in ticket 32 because
  the stop control must be installed before provider recovery.

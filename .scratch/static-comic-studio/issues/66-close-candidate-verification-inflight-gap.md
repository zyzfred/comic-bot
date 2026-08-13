# 66 — 关闭候选图并发校验的去重空窗

**Category:** bug
**Status:** complete
**Blocked by:** 47 — 恢复可持久追溯的生产血缘

## Problem

完整测试高负载下，两次相邻的候选图校验可能把同一个未变化文件完整读取两次。
共享读取 Promise 完成后，校验器先删除 `inFlight`，随后才复核文件并发布缓存；在这段
空窗进入的调用既看不到进行中读取，也看不到已验证缓存。

## Acceptance

- [x] 分批交错进入的同一候选图校验共享一次整文件读取。
- [x] 文件稳定性与 Project 根目录身份仍在缓存发布前复核。
- [x] `clear()` 后仍必须重新读取，文件变化仍必须缓存未命中并失败。
- [x] 作为独立提交完成，不扩大 Ticket 65 的即梦适配器范围。

## TDD seam

通过公开 `CandidateImageArtifactVerifier.verifyManifestArtifacts()` 对真实临时文件发起
8 次毫秒级交错检查，只观察存储工作事件；不调用私有函数或 mock 文件系统。

## Verification

- Red：Node 24.18.0 下聚焦测试稳定得到 2 次 `whole_file_buffer`，预期为 1。
- Green：同一聚焦测试通过；完整 verifier 文件 4/4 通过，`pnpm typecheck` 通过。
- Full suite：Node 24.18.0 下 `pnpm test` 为 216 个文件通过、1 个跳过；
  2,358 项通过、1 项跳过、0 失败。

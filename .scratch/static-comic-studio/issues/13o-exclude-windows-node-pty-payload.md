# 13O — Exclude Windows-only node-pty payload from the macOS Release

**Category:** bug
**Status:** complete
**Blocked by:** 13N — Harden macOS package metadata and native payload

**Found during:** final repository baseline audit

## Problem

The arm64 macOS Release filtered non-target `node-pty/prebuilds/**`, but still
packed `node-pty/third_party/conpty/**` Windows PE files and the bundled winpty
build tree inside `app.asar`. The package-policy contract exercised only the
prebuild directory, so the final artifact and its acceptance description could
disagree while the focused test stayed green.

## Acceptance

- [x] The macOS package policy rejects the complete `third_party/conpty` and
      `deps/winpty` trees, including their directory entries.
- [x] A regression test fails against the previous Forge policy and passes only
      after the Windows-only payload is excluded.
- [x] A fresh Node.js 24.18.0 arm64 Release contains neither payload root and
      keeps only the `darwin-arm64` unpacked `node-pty` prebuild.
- [x] The rebuilt ZIP passes archive integrity validation and receives fresh
      ZIP and `app.asar` hashes.
- [x] Focused contracts, type checking, schema, copy, secret, and diff gates
      pass; the historical pre-final-review desktop-safe full result is scoped
      below and does not satisfy parent Ticket 13's `5cd4cfb` full gate.

## TDD evidence

- Red: `pnpm vitest run tests/contracts/macos-package-policy.test.ts` failed
  because a packaged `conpty.dll` path was accepted.
- Green: the same contract passes 3/3 after the Forge filter rejects both
  Windows-only payload roots.

## Verification

- `app.asar`: 16,866,777 bytes, SHA-256
  `be7c8401edd7173ed9b1da3d31d6c10c03c99c21c4cdfd40cf7a49084fe8b38e`
- ZIP: 123,849,411 bytes, SHA-256
  `ff9b8b80bc2f5d2007c4ee856ffbaf17482b0bcb68d08f122475f7b460b15e1e`
- `unzip -t` reports no errors.
- Direct ASAR inspection finds no `node-pty/deps/winpty`,
  `node-pty/third_party/conpty`, non-arm64 Darwin prebuild, or Windows prebuild
  entry.
- At the pre-final-review `debbffc` source point, the desktop-safe suite passed
  177 files with one skipped and 1,922 tests with one skipped. The final
  `5cd4cfb` full-suite status is tracked separately by parent Ticket 13 and must
  not be inferred from this historical ticket-level result.
- No application, browser, or real provider workflow was launched.

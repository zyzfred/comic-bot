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
- [x] Focused contracts, type checking, the desktop-safe full suite, schema,
      copy, secret, and diff gates pass before handoff.

## TDD evidence

- Red: `pnpm vitest run tests/contracts/macos-package-policy.test.ts` failed
  because a packaged `conpty.dll` path was accepted.
- Green: the same contract passes 3/3 after the Forge filter rejects both
  Windows-only payload roots.

## Rebuilt artifact evidence

- `app.asar`: 16,866,834 bytes, SHA-256
  `f4f07d577ea218958c34ecf15ee2b5ff5d7c35c57df2deaa2d7c6b100c52f7ec`
- ZIP: 123,848,135 bytes, SHA-256
  `dcd86ba4e5fa2567219c387ed33f74290d654a1b66114984fd0d6184d5d70374`
- `unzip -t` reports no errors.
- Direct ASAR inspection finds no `node-pty/deps/winpty`,
  `node-pty/third_party/conpty`, non-arm64 Darwin prebuild, or Windows prebuild
  entry.
- The desktop-safe suite passes 177 files with one skipped; 1,922 tests pass
  with one skipped. Type, Schema, copy, secret, and diff gates pass.
- No application, browser, or real provider workflow was launched.

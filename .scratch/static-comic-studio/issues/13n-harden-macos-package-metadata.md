# 13N — Harden macOS package metadata and native payload

**Category:** bug
**Status:** complete
**Blocked by:** 13M — Decide the version-one alternate production runtime boundary

**Found during:** Ticket 13 final artifact audit

## Problem

The Release inherits four English macOS permission descriptions and
`NSAllowsArbitraryLoads=true` from Electron's template. It also ships every
`node-pty` prebuild even though the product is an arm64-only macOS package. The
first violates the Simplified-Chinese product-copy boundary; the latter two
widen policy or payload beyond the version-one delivery target.

## Acceptance

- [x] Product-visible macOS permission descriptions are concise Simplified
      Chinese in the final Release `Info.plist`.
- [x] The Release explicitly disables arbitrary App Transport Security loads.
- [x] The arm64 package contains the `darwin-arm64` `node-pty` prebuild and no
      x64 or Windows prebuild.
- [x] A headless contract test covers metadata and native-payload filtering.
- [x] The Release is rebuilt with Node.js 24.18.0 and pnpm 10.28.2; ZIP,
      `app.asar`, native architecture, permission copy, transport policy, and
      integrity evidence are refreshed without launching an application.
- [x] Type, copy, Schema, secret, diff, and independent static-review gates pass.

## Verification

Red evidence:

- `pnpm vitest run tests/contracts/macos-package-policy.test.ts` fails because
  the Forge config does not override Electron's English permission copy or
  transport policy and retains every `node-pty` prebuild.

Green evidence:

- The focused package-policy and release-blocker contracts pass 2 files and
  28 tests. The policy covers the target directory, `pty.node`, `spawn-helper`,
  all three non-target prebuild families, and a nested Windows native file.
- The desktop-safe suite explicitly excludes the real JiMeng browser adapter:
  177 files passed and one skipped; 1,899 tests passed and one skipped in
  179.85 seconds.
- `pnpm typecheck`, `pnpm copy:check` (4/4), `pnpm schema:check` (26/26),
  `pnpm secret:scan`, and `git diff --check` pass under the declared Node.js
  24.18.0 and pnpm 10.28.2 toolchain.
- `pnpm make:mac` succeeds under the same toolchain. The resulting
  `Info.plist` contains only Simplified-Chinese descriptions and
  `NSAllowsArbitraryLoads=false`.
- The packaged `node-pty/prebuilds` directory contains only the arm64
  `pty.node` (85,496 bytes) and `spawn-helper` (50,480 bytes); both are arm64.
- ZIP integrity passes. The rebuilt ZIP is 125,240,882 bytes with SHA-256
  `c012a90ecc3a3916b6b83963462eb83d3fcb666cac2d720459540911630b3a76`;
  `app.asar` is 20,309,041 bytes with SHA-256
  `047d37234f5d325e3085956b44be2222c46bd70ae5c734c9fb20ec86fe342bc4`.
- Independent review found no P1/P2. All verification was headless; no
  Electron, browser, real production Agent CLI, provider, or paid operation was
  started. Unit/integration tests may start only local fake CLI fixtures.

# 13S — Add a macOS DMG delivery

**Category:** enhancement
**Status:** in-progress
**Blocked by:** 13P — Fail closed on an uncertain MiniMax paid submission

**Found during:** final delivery review after the user requested a normal Mac
installer image instead of a ZIP-only handoff

## Problem

The release Make step produces only a ZIP. That archive preserves the app
bundle and remains useful as a fallback, but it does not provide the familiar
macOS disk-image flow for copying the application into `/Applications`.

## Acceptance

- [x] The macOS Make configuration produces a DMG as the primary human
      delivery and retains the ZIP as a fallback artifact.
- [x] The DMG maker is pinned to the same Electron Forge version as the other
      Forge packages.
- [x] `pnpm make:mac` produces both arm64 artifacts from the same source and
      neither artifact contains the E2E fixture application.
- [x] The DMG passes `hdiutil verify`; the ZIP passes `unzip -tq`; both hashes
      and sizes are recorded.
- [x] README and final acceptance clearly state that DMG packaging does not
      imply Developer ID signing or Apple notarization.
- [x] Focused packaging contracts, type checking, copy, Schema, ticket, secret,
      and diff gates pass without opening Electron, Chrome, or a provider.
- [ ] The desktop-safe full suite completes before this ticket is marked
      `complete`.

## TDD evidence

- Public seam: `createForgeConfig().makers`, followed by the real
  `pnpm make:mac` artifact boundary.
- Red 1: `pnpm vitest run tests/contracts/macos-package-policy.test.ts` failed
  1/4 because only the ZIP maker was configured.
- Green 1: the same contract passed 4/4 after adding DMG before the ZIP
  fallback.
- Red 2: the focused contract failed 1/5 because the DMG maker dependency was
  absent while the other Forge packages were pinned to `7.11.2`.
- Green 2: the focused contract passed 5/5 after adding
  `@electron-forge/maker-dmg@7.11.2` to the manifest and lockfile.
- Red 3: the maker contract failed 1/5 when an explicit product-only DMG name
  would have omitted version and architecture from the artifact filename.
- Green 3: the focused contract passed 5/5 after retaining Forge's default
  versioned, architecture-qualified filename.
- Build red 1: the first real Make packaged the current application but the
  DMG maker failed because `macos-alias` had not been allowed to compile its
  native `volume.node` binding.
- Green 4: a manifest-policy regression failed without `macos-alias` and
  passed after adding it to pnpm's native-build allowlist.
- Build red 2: the next maker run reached `appdmg` and failed because
  `fs-xattr` likewise lacked its native `xattr.node` binding.
- Green 5: the policy now requires both DMG-native helpers in the build
  allowlist; the contract passes 6/6 and both arm64 bindings load under the
  release Node 24 runtime.

## Verification

- `env PATH=/private/tmp/node-v24.18.0-darwin-arm64/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
  pnpm exec vitest run tests/contracts/macos-package-policy.test.ts
  --maxWorkers=1` passed 1 file and 6 tests.
- `env PATH=/private/tmp/node-v24.18.0-darwin-arm64/bin:/opt/homebrew/bin:/usr/bin:/bin
  pnpm typecheck` passed.
- The PATH-pinned full `pnpm make:mac` completed from an isolated copy of source
  `8f8b9a0` without opening Electron or Chrome or touching the user's running
  older application. It produced only the expected DMG and ZIP.
- `release/8f8b9a0/静态漫工作台-0.1.0-arm64.dmg` is 123,044,748 bytes with SHA-256
  `8b2ebac3998c5f27fe2f89a1dd0800b31f29c57a50e51a6bd8eaf44e40830595`;
  `hdiutil verify` reported VALID. A read-only mount contained the arm64
  Release app and an `Applications -> /Applications` link.
- `release/8f8b9a0/静态漫工作台-darwin-arm64-0.1.0.zip` is
  123,848,823 bytes with SHA-256
  `67593df636e7e850fd1d9284b459fdaac0f57e90136025196fc24da6fda53316`;
  `unzip -tq` reported no errors.
- Both artifacts contain the same 16,872,080-byte `app.asar`, SHA-256
  `93147fbc65f9bb9b90e4c612cc7c4820a6095b8e30a2194d5dd7d614609dc6b9`.
  Static ASAR inspection found no E2E fixture entry or fixture Bundle ID and
  found the 13R sidebar affordances, 13T trusted Codex PATH, and 13U
  `staticcomic-batch/v3` strict Schema compiler.
- Strict bundle signature verification and Gatekeeper assessment fail as
  expected for this unsigned local build. DMG packaging is not Developer ID
  signing or Apple notarization.
- The 13T no-window suite passed 3 files/53 tests; the 13U no-window suite passed
  7 files/149 tests. Type checking passed, the repository secret scan passed
  across 607 files, the combined application/ASAR scan passed across 1,067
  files, and `git diff --check` passed.
- No Electron, Chrome, Playwright, browser automation, or provider workflow was
  started by packaging or verification.

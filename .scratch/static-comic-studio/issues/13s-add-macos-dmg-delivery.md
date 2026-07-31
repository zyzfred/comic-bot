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
  `8700ba7` without opening Electron or Chrome or touching the user's running
  older application. It produced only the expected DMG and ZIP.
- `release/8700ba7/静态漫工作台-0.1.0-arm64.dmg` is 123,054,012 bytes with SHA-256
  `5f14a0d709bf75c4103bce4ac92f6f16d8fb71c7973198e8e4a1c5abc4060f9a`;
  `hdiutil verify` reported VALID. A read-only mount contained the arm64
  Release app and an `Applications -> /Applications` link.
- `release/8700ba7/静态漫工作台-darwin-arm64-0.1.0.zip` is
  123,853,279 bytes with SHA-256
  `ffc5a701e4311d17905322f81afef5a9b1cd691a1bf4a38b401c5bb444631f34`;
  `unzip -tq` reported no errors.
- Both artifacts contain the same 16,877,905-byte `app.asar`, SHA-256
  `7d562589a3ea756d2a87944e8819b122d75a59bcc820d76b8c7851b96a640358`,
  and the same 54,960-byte arm64 native helper, SHA-256
  `a9df84beb4681de6746cfe2e7efb542c6515a1e747782fbd620f0bfabfbda695`.
  Static ASAR inspection found no E2E fixture entry or fixture Bundle ID and
  found the 13R sidebar affordances, 13T trusted Codex PATH, and 13U
  `staticcomic-batch/v3` strict Schema compiler plus the 13V safe diagnostic
  boundary.
- Strict bundle signature verification and Gatekeeper assessment fail as
  expected because this local build has no Developer ID signature or Apple
  notarization. DMG packaging supplies neither.
- The 13T no-window suite passed 3 files/53 tests; the 13U no-window suite passed
  7 files/149 tests; the 13V focused suite passed 7 files/103 tests and its
  native helper suite passed 1 file/17 tests. Type checking passed, the
  repository secret scan passed across 612 files; the direct
  `node scripts/secret-scan.mjs <built-app> <asar-extract>` invocation passed the
  combined application/ASAR scan across 1,072 files; and `git diff --check`
  passed. Final 13V Spec, Standards, and Security confirmation reviews each
  report zero findings.
- No Electron, Chrome, Playwright, browser automation, or provider workflow was
  started by packaging or verification. The current `8700ba7` candidate was not
  launched; the sole authorized real Codex attempt remains the historical run
  from `8f8b9a0` and was not retried.

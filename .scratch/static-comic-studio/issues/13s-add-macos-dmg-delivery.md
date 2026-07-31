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
- [ ] `pnpm make:mac` produces both arm64 artifacts from the same source and
      neither artifact contains the E2E fixture application.
- [ ] The DMG passes `hdiutil verify`; the ZIP passes `unzip -tq`; both hashes
      and sizes are recorded.
- [ ] README and final acceptance clearly state that DMG packaging does not
      imply Developer ID signing or Apple notarization.
- [ ] Focused packaging contracts, type checking, copy, Schema, ticket, secret,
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

## Verification

- `env PATH=/private/tmp/node-v24.18.0-darwin-arm64/bin:/opt/homebrew/bin:/usr/bin:/bin
  pnpm vitest run tests/contracts/macos-package-policy.test.ts` passed 1 file
  and 5 tests.
- `env PATH=/private/tmp/node-v24.18.0-darwin-arm64/bin:/opt/homebrew/bin:/usr/bin:/bin
  pnpm typecheck` passed.
- Artifact build and integrity verification remain pending until the packaged
  application is confirmed closed; a complete Make must not replace an app
  bundle while that bundle is running.

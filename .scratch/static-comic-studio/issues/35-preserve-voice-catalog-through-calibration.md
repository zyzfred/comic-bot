# 35 — Preserve the narration voice catalog through speed calibration

**Category:** bug
**Status:** complete
**Blocked by:** 34 — Select the MiniMax voice catalog and retime narration

## What happened

The packaged Narration Workspace reports that the voice catalog could not be
loaded and falls back to two local placeholder voices. The current Mandarin
system voices, activated cloned voices, their distinct fingerprints, and voice
auditions are therefore unavailable even though the MiniMax Key and China
service region are configured.

## What I expected

The speed-calibrated Narration Adapter must preserve the provider-neutral voice
catalog capability exposed by its MiniMax delegate. The Narration Workspace
must receive every eligible catalog item so each voice can be searched,
filtered, classified, identified by its stable fingerprint, and auditioned.

## Steps to reproduce

1. Install the current macOS arm64 test package and open a Project.
2. Configure a MiniMax Key and select the matching narration-service region.
3. Open the Narration Workspace.
4. Observe that the catalog reports a load failure and shows only the default
   male and female placeholder voices.

## TDD seam

The public `NarrationVoiceCatalogAdapter` capability on the speed-calibrated
Narration Adapter remains discoverable and forwards a catalog request without
starting speech calibration.

## Safety boundary

- The regression test does not read a real Key or call MiniMax.
- Provider payloads, credentials, and raw error text remain outside Renderer.
- The fix does not change paid synthesis or submission behavior.

## TDD evidence

- Red: the speed-calibrated Narration Adapter failed the public voice-catalog
  capability guard before any Provider request, reproducing the packaged
  fallback to two local placeholder voices.
- Green: the calibration decorator now preserves and forwards `listVoices`
  without invoking speech calibration. Its factory requires the delegate to
  carry the catalog capability, so a future release composition omission fails
  type checking instead of reaching users.
- Integration: the Production Engine voice-catalog query now runs through the
  same calibration wrapper used by the release composition and retains the
  provider-neutral projection.

## Verification

- Focused regression: 6 files and 148 tests passed; TypeScript and
  `git diff --check` passed.
- Node 24.18.0 desktop-safe suite: 199 files passed, 1 skipped; 2193 tests
  passed, 1 skipped.
- Schema: 26 tests passed. Product-copy audit: 4 tests passed. Secret scan:
  739 files passed.
- Standards review found no hard violation; its capability-probe finding was
  closed by the factory type constraint. Spec review found no missing,
  partial, incorrect, or out-of-scope behavior.
- No Electron, browser, or real MiniMax request was started during automated
  verification.
- macOS arm64 test package `0.1.1` passed DMG verification and ZIP integrity
  checks. The source, packaged app, ZIP, and mounted DMG copies of the default
  BGM share SHA-256
  `6e2e0d6b82f3611f6be80da87348a74eecfd65b475bda631cb9ca0b1129b1d6a`.

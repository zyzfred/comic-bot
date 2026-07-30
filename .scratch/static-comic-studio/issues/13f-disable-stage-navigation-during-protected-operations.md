# 13F — Disable Stage navigation during protected operations

**Category:** bug
**Status:** complete
**Blocked by:** 13A — Freeze Project format v2 and add compatibility migration

**Found during:** Ticket 13 packaged release re-acceptance

## Problem

The Stage rail remains visibly clickable while a Rhythm or Storyboard operation
is still finishing. Draft protection intentionally rejects navigation during
that interval, so a click can appear to do nothing even though the destination
stage is ready.

## Acceptance

- [x] Stage navigation buttons are disabled while Rhythm or Storyboard
      operations make navigation unsafe.
- [x] Once the operation finishes, navigation is enabled without reload or
      reopen.
- [x] The visible disabled state matches the existing draft-protection action
      boundary.
- [x] A deterministic Renderer test covers the locked Stage rail.
- [x] The packaged production DAG passes repeated and full Electron acceptance.

## Verification

- Red: the packaged Renderer journey reached ready Storyboard authority while
  Stage navigation still looked actionable and its click was silently rejected.
- Green: the packaged production DAG holds the BGM file chooser to verify
  Rhythm import disables and then restores Stage navigation; it also verifies
  Storyboard approval disables, then enables and uses the same button in the
  same mounted application after the operation completes — 1/1 passed.
- Disabled navigation uses native `disabled`, suppresses hover, uses the default
  cursor, and lowers opacity.
- `pnpm typecheck` — passed.
- Packaged production DAG stress — 20/20 passed in 3.3 minutes.
- `pnpm test` — 166 files passed, 1 skipped; 1,835 tests passed, 1 skipped.
- `pnpm test:e2e` — 21/21 packaged Electron tests passed.

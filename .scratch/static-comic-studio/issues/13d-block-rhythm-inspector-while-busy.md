# 13D — Block Rhythm Inspector edits while the workspace is busy

**Category:** bug
**Status:** complete
**Blocked by:** 13A — Freeze Project format v2 and add compatibility migration

**Found during:** Ticket 13 packaged release re-acceptance

## Problem

The packaged full-DAG journey intermittently lets the user type into the Rhythm
Inspector while a BGM import is still completing. The controller correctly
rejects edits during a busy operation, but the Inspector remains enabled, so the
typed value is silently discarded and `保存调整` stays disabled.

In 10 isolated packaged repetitions, 2 failed at this boundary.

## Acceptance

- [x] Rhythm Inspector fields are disabled while the workspace is loading,
      importing, saving, or generating.
- [x] The visible control state matches the controller's write boundary; a user
      cannot type a value that the controller will intentionally ignore.
- [x] Normal idle editing still enables `保存调整`.
- [x] A deterministic Renderer test covers the busy Inspector state.
- [x] The packaged production DAG passes repeated and full Electron acceptance.

## Verification

- Red: `src/renderer/rhythm-workspace.test.ts` failed because the Inspector
  fieldset remained enabled during import while the controller rejected edits.
- Green: `pnpm exec vitest run src/renderer/app-stage-rail.test.ts
  src/renderer/rhythm-workspace.test.ts` — 48/48 passed.
- `pnpm typecheck` — passed.
- Packaged production DAG stress — 20/20 passed in 3.3 minutes.
- `pnpm test` — 167 files passed, 1 skipped; 1,837 tests passed, 1 skipped.
- `pnpm test:e2e` — 21/21 packaged Electron tests passed.

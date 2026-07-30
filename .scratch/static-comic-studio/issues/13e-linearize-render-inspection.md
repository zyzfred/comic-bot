# 13E — Linearize active Render inspection

**Category:** bug
**Status:** complete
**Blocked by:** 13A — Freeze Project format v2 and add compatibility migration

**Found during:** Ticket 13 packaged release re-acceptance

## Problem

`RenderCoordinator.inspect()` awaits persisted Project state before reading the
mutable active Render. A background Render can finish in that window, so one
response can combine an older persisted `running` state with a cleared active
run. The strict Utility decoder then correctly rejects the impossible snapshot
as `engine.response_invalid`.

## Acceptance

- [x] One Render inspection uses one coherent active lifecycle projection.
- [x] A run that finishes during an async Project Store read cannot produce
      `status: running` with a null run ID or another Schema-invalid mixture.
- [x] The strict Render snapshot validator remains unchanged.
- [x] A deterministic gated engine test covers the active-to-terminal race.
- [x] Focused, full, and packaged release gates pass.

## Verification

- Red: the gated public Production Engine test returned a Schema-invalid
  `running` snapshot after the active run finished during the authority read;
  a second red test reproduced an active run without its staged Final Timeline.
- Green: `pnpm exec vitest run tests/engine/final-render.test.ts
  tests/engine/utility-production-render-bridge.test.ts` — 15/15 passed.
- `pnpm typecheck` — passed.
- Packaged production DAG stress — 20/20 passed in 3.3 minutes.
- `pnpm test` — 167 files passed, 1 skipped; 1,837 tests passed, 1 skipped.
- `pnpm test:e2e` — 21/21 packaged Electron tests passed.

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
- [x] A run that starts during an async Project Store read cannot combine its
      persisted `running` state with the preceding null active lifecycle.
- [x] The strict Render snapshot validator remains unchanged.
- [x] Deterministic gated engine tests cover both active-to-terminal and
      terminal-to-active races without requiring one concurrency strategy.
- [x] Focused, full, and packaged release gates pass.

## Verification

- Red: gated public Production Engine tests returned Schema-invalid snapshots
  when an active run finished during the authority read, when a new run started
  during that read, and when an active run temporarily lacked its persisted
  Final Timeline. Mutation-checking the final reverse-race test without the
  lifecycle revision guard reproduced `render.snapshot_invalid`.
- Green: `pnpm exec vitest run tests/engine/final-render.test.ts
  tests/engine/utility-production-batch-bridge.test.ts` — 48/48 passed.
- `pnpm typecheck` — passed.
- Packaged production DAG stress — 20/20 passed in 3.3 minutes.
- `pnpm test` — 166 files passed, 1 skipped; 1,836 tests passed, 1 skipped.
- `pnpm test:e2e` — 21/21 packaged Electron tests passed.

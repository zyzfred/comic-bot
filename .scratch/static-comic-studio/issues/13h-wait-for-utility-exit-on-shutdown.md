# 13H — Wait for the Production Utility to exit on shutdown

**Category:** bug
**Status:** complete
**Blocked by:** 13A — Freeze Project format v2 and add compatibility migration

**Found during:** Ticket 13 packaged release stability review

## Problem

Main waited for the Production Utility shutdown acknowledgement and then sent
`kill()`, but application shutdown completed without waiting for the Utility's
actual `exit`. An immediate relaunch could therefore race the old process while
it still owned or appeared to own the Project writer lock.

## Acceptance

- [x] A running Utility with a real PID is killed only after its shutdown
      acknowledgement and application shutdown waits for its `exit`.
- [x] Waiting for exit remains bounded so a broken Utility cannot strand app
      shutdown indefinitely.
- [x] An already-exited Utility and PID-less test doubles keep a fast path.
- [x] A deterministic headless test proves shutdown cannot settle between
      `kill()` and `exit`, whether `kill()` reports success or failure.
- [x] Focused Utility bridge tests and TypeScript pass without opening a window.

## Verification

- Red: the public `UtilityProductionEngine.shutdown()` test observed the
  promise settle immediately after `kill()` and before the fake Utility emitted
  `exit`.
- Green: the same test waits until `exit`; the focused Utility/shutdown group
  passes 79/79.
- `pnpm typecheck` — passed.
- No Electron, browser, provider, or paid operation was run for this fix.

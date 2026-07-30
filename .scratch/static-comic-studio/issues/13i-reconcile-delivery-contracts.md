# 13I — Reconcile final delivery contracts and ticket evidence

**Category:** bug
**Status:** complete
**Blocked by:** 13H — Wait for the Production Utility to exit on shutdown

**Found during:** Ticket 13 final specification and standards audit

## Problem

The final delivery evidence is not fully reproducible from the machine-readable
DAGs and local ticket tracker. The delivery DAG omits completed Ticket 13 release
defects after 13A, the production DAG references an undeclared `human` resource,
and completed Ticket 10 has no recorded verification commands.

## Acceptance

- [x] Every production-DAG node resource is declared in `resource_limits`.
- [x] D110 records every completed Ticket 13 release blocker.
- [x] Every completed local ticket contains a `Verification` section; Ticket 10
      records its public-seam checks without inventing historical results.
- [x] Contract tests first fail on each inconsistency and pass after the smallest
      documentation correction.
- [x] Type checking, focused contract tests, secret scan, and `git diff --check`
      pass without opening any application window.

## Verification

- Red resource contract: `P35:human`, `P45:human`, and `P105:human` were
  reported as undeclared; adding the single-user `human: 1` capacity made all
  25 Schema contract tests pass.
- Red release-blocker contract: D110 exposed only `13A` while the completed
  local blocker set was `13A`–`13H`; D110 now records `13A`–`13I` and derives
  future expectations from completed local Ticket 13 files.
- Red ticket-tracker contract: `10-candidate-gallery.md` was the only completed
  ticket without `## Verification`; the restored focused evidence passes 9
  files and 62 tests.
- `pnpm exec vitest run tests/contracts/ticket-tracker.test.ts
  tests/contracts/schema.test.ts` — 2 files and 27 tests passed.
- `pnpm typecheck`, `pnpm secret:scan`, and `git diff --check` — passed.
- No Electron, browser, provider, or paid operation was run.

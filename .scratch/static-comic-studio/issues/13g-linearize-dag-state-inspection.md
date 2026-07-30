# 13G — Linearize DAG state inspection with local mutations

**Category:** bug
**Status:** complete
**Blocked by:** 13A — Freeze Project format v2 and add compatibility migration

**Found during:** Ticket 13 packaged release re-acceptance

## Problem

Background production work atomically replaces `dag/state.json` while the UI
polls the same authority. `DagStateStore.inspect()` can open the previous inode
just before the replacement and correctly reject the changed path identity as
`dag_state.conflict`. The Utility boundary then exposes that internal transient
as `engine.operation_failed`, even though both committed snapshots are valid.

## Acceptance

- [x] An inspection started after an in-process DAG mutation waits for that
      mutation's committed authority.
- [x] A mutation started during an inspection waits for the reader to finish.
- [x] Nested state reads used by the mutation remain deadlock-free.
- [x] Stable-file identity and canonical JSON validation remain unchanged.
- [x] Deterministic public-store tests cover both read/write arrival orders.
- [x] Focused, full, and packaged release gates pass.

## Verification

- Red: mutation-first inspection returned revision 1 instead of the newly
  committed revision 2; reader-first inspection settled before its gate was
  released, allowing a later writer to overlap the read.
- Green: `pnpm exec vitest run tests/project-store/dag-state-store.test.ts` —
  62/62 passed.
- `pnpm typecheck` — passed.
- Packaged production DAG stress — 20/20 passed in 3.3 minutes with no
  `engine.operation_failed` response.
- `pnpm test` — 167 files passed, 1 skipped; 1,837 tests passed, 1 skipped.
- `pnpm test:e2e` — 21/21 packaged Electron tests passed.

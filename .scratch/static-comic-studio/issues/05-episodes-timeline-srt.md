# 05 — Finalize Episodes and compile Timeline plus SRT

**Category:** enhancement
**Status:** complete
**Blocked by:** 04 — Generate, preview, and lock MiniMax narration

**What to build:** Final Episode boundaries are chosen from real narration timing, never before five minutes, and never across Source Scripts. The application compiles a frame-authoritative Timeline and derived SRT that the user can inspect.

- [x] A behavior test first proves a boundary before five minutes is rejected and the first story-complete boundary at or after five minutes is selected.
- [x] A final short remainder merges backward only within its Source Script.
- [x] A whole short Source Script retains its Manual Padding Gap without silent expansion or merging.
- [x] Timeline intervals use inclusive start and exclusive end frames at 30 fps.
- [x] Sentence timestamps produce readable SRT events synchronized to narration.
- [x] Editing subtitle display text does not invalidate narration; editing spoken text does.
- [x] The Chinese timeline view shows duration, boundaries, subtitle blocks, and shortfall status.
- [x] Schema validation, focused tests, and frame-rounding property tests pass.

## Verification

- Ticket-focused Vitest suite: 13 files, 188 tests passed.
- Full Vitest suite: 997 tests passed, 1 skipped.
- Packaged Electron E2E: 9 specs, 17 tests passed, including all 5 Production Process cases.
- `pnpm typecheck`, `pnpm schema:check`, `pnpm copy:check`, `pnpm secret:scan`, and `git diff --check` passed.
- Validation ran under Node 25.1.0; the repository declares Node `>=24.18.0 <25`, so release automation should use the declared Node 24 range.

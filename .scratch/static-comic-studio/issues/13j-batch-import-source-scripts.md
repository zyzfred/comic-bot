# 13J — Batch-import independent Source Scripts

**Category:** bug
**Status:** complete
**Blocked by:** 03 — Import and analyze one Source Script through an Agent Profile; 13I — Reconcile final delivery contracts and ticket evidence

**Found during:** Ticket 13 final PRD promise audit

## Problem

The PRD requires the user to select multiple UTF-8 text files in one import,
but the application picker accepts one file and the Production Engine exposes
only a one-Source command. Existing Source independence and portable storage are
correct; the missing behavior is one user action that publishes the full selected
set without a silent partial import.

## Acceptance

- [x] The file picker accepts multiple `.txt` files while preserving the existing
      one-file journey.
- [x] One public Production Engine command imports the selected Source Scripts in
      picker order and registers every independent Source/DAG lifecycle.
- [x] Validation failure before authority publication leaves the Project manifest
      and DAG with none of the selected batch newly published.
- [x] An uncertain multi-file publication enters `project.recovery_required`;
      reopening converges to the previous authority or the complete selected
      batch, never a partially visible selection.
- [x] The existing 128-Source and per-file UTF-8/size limits apply to the complete
      batch before authority publication.
- [x] Renderer selects the last newly imported Source and shows one actionable
      Chinese failure instead of claiming partial success.
- [x] Public Engine and Electron IPC tests start red, then focused tests,
      type checking, secret scan, and `git diff --check` pass headlessly.

## Verification

Red evidence:

- `pnpm exec vitest run tests/engine/batch-source-import.test.ts` — failed
  because `source.import_batch` was unsupported, then exposed partial authority
  after an invalid second file.
- `pnpm exec vitest run tests/main/project-ipc-batch-source-import.test.ts` —
  failed because the picker omitted `multiSelections` and submitted the legacy
  one-Source command.
- Focused tracer bullets also failed before fixes for duplicate paths, Renderer
  last-selection/copy behavior, Utility protocol v19, and Sources-directory
  identity swaps during rollback.
- Renderer/Main recovery tracers failed because an invalid batch file or a
  duplicate selection preserved a file-level code whose action targeted the
  existing Source instead of reopening import.
- Project-reopen tracer failed until an unsaved Script narration draft received
  the same explicit discard confirmation as Storyboard and Rhythm drafts.

Green evidence:

- `pnpm exec vitest run tests/engine/batch-source-import.test.ts` — 6/6,
  including post-publication recovery to the complete batch.
- `pnpm vitest run tests/engine/batch-source-import.test.ts tests/main/project-ipc-batch-source-import.test.ts tests/main/project-ipc-project-open.test.ts tests/main/preload-batch-source-import.test.ts src/renderer/app-project-open.test.ts src/renderer/script-workspace-controller.test.ts src/renderer/script-workspace.test.ts tests/engine/utility-production-batch-bridge.test.ts`
  — 8 files, 114/114 tests.
- `pnpm test -- --exclude tests/images/jimeng-browser-adapter.test.ts` —
  desktop-safe suite, 170 files passed plus 1 skipped; 1,821 tests passed plus
  1 skipped. The real Chrome adapter remained excluded by the user's explicit
  no-browser-automation boundary.
- `pnpm typecheck` — passed.
- `pnpm copy:check` — 4/4.
- `pnpm secret:scan` — passed, 573 files scanned.
- `git diff --check` — passed.

All verification was headless. No Electron, Playwright, browser, or provider
workflow was started. The available shell used Node 25.1.0; the repository's
declared release range remains Node 24.18.x and will be rechecked when that
runtime is available.

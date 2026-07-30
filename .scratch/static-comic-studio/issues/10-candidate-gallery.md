# 10 — Review candidates with first-successful default selection

**Category:** enhancement
**Status:** complete
**Blocked by:** 09 — Control dedicated Chrome and download JiMeng candidates

**What to build:** The image stage shows every downloaded candidate in a fast Chinese list/grid. The first successful candidate is selected without an Agent call; the user can replace it and rerender only affected outputs.

- [x] A behavior test first proves ordinals 2–4 never replace ordinal 1 unless the user explicitly selects them.
- [x] Partial results preserve ordinal and status.
- [x] List and grid views remain usable for hundreds of shots through virtualization.
- [x] The user can filter missing, failed, default-selected, and manually-selected shots.
- [x] Candidate selection invalidates render only, not prompts or generation.
- [x] No visual model or token-consuming ranking occurs.
- [x] Keyboard selection, focus state, empty state, and error state use approved Chinese copy.

## Verification

- Implementation commit: `6e71ea5`.
- `pnpm exec vitest run tests/contracts/candidate-selection-contract.test.ts
  tests/project-store/candidate-selection-store.test.ts
  tests/main/project-ipc-candidate-gallery.test.ts
  tests/renderer/candidate-images-workspace.test.ts
  tests/renderer/candidate-images-workspace-controller.interaction.test.ts
  tests/renderer/candidate-gallery-model.test.ts
  tests/renderer/candidate-gallery-navigation.test.ts
  tests/renderer/candidate-gallery-virtualizer.test.ts
  tests/renderer/candidate-image-preview-controller.test.ts` — 9 files and
  62 tests passed on 2026-07-30.
- The final full source suite on Release source `b8e8c0b` passed 1,837 tests
  with one credential-gated test skipped; see `docs/FINAL_ACCEPTANCE.md`.
- No Electron, browser, or provider operation was run to restore this missing
  ticket evidence.

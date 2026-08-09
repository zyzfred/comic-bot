# 48 — Recover Final-stage delivery after reopen

**Category:** bug
**Status:** complete
**Blocked by:** 47 — Restore durable production lineage after reopen

## Problem

After a completed Final render is reopened, the Final stage can still show the
video as complete while Delivery is permanently failed. Finder-created macOS
metadata inside an otherwise valid Delivery Bundle is treated as material
tampering, and the Final stage exposes neither an explicit in-project playback
action nor a way to reveal the verified final MP4 in Finder.

## Scope

Only the Final stage, its public Production Engine delivery/media boundaries,
and the minimum macOS desktop bridge needed by those actions are in scope.
Image generation, narration, Storyboard, and other production stages remain
unchanged.

## Acceptance

- [x] Reopening a complete Delivery Bundle still reports `complete` when Finder
      has added only allowlisted `.DS_Store` metadata; every manifest file and
      all unknown added files remain strictly validated.
- [x] A completed final MP4 is playable inside the Project after reopen.
- [x] The Final stage exposes an explicit `在 Finder 中显示` action that reveals
      only the currently verified final MP4 without exposing its path to the
      Renderer.
- [x] `导出素材包` completes or reuses the existing `.staticcomic-delivery`
      directory and never silently changes the established bundle into a ZIP.
- [x] Public-seam behavior tests, type checking, focused Final/Delivery tests,
      Chinese copy checks, and `git diff --check` pass.

## Verification

- The public Delivery Bundle store test accepts bounded, single-link Finder
  metadata with the real `Bud1` signature while rejecting a same-name impostor;
  the Production Engine close/reopen tracer proves no upstream work is repeated.
- Project 5 was validated through an APFS clone without mutating the source
  Project: reopen returned the existing 298-file, 2,150,241,580-byte Bundle as
  `complete`; explicit export reused it; the final inspection remained
  `complete` with all five verification checks passing. The real tracer passed
  in 84.292 seconds.
- Final/Delivery focused regression: 217/217 passed across 19 files.
- Code-review follow-up Final-stage regression: 47/47 passed across 6 files.
- Full suite on Node 24.18.0: 2,253 passed, 1 skipped, 0 failed across 199
  files.
- TypeScript, Schema 26/26, Chinese copy 4/4, 715-file secret scan, and
  `git diff --check` passed.

## Evidence

- `tests/project-store/delivery-bundle-store.test.ts`
- `tests/engine/storyboard-prompts.test.ts`
- `tests/renderer/final-workspace.interaction.test.ts`
- `.scratch/real-qa/issue-48/project5-final-tab-delivery-validation.json`
- Evidence SHA-256:
  `f905a57a7fab6653a9300b158b57c72852399ec8c868b283af2cbfdfe1b188ae`

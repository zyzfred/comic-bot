# 44 — Download original JiMeng candidate images

**Category:** bug
**Status:** completed
**Blocked by:** 43 — Keep image failures visible and retryable

## Problem

JiMeng renders each completed workspace result card with a small 360 × 203
preview. The Candidate Image adapter currently persists that card resource as
the production artifact, even though the same completed task exposes a
2,560 × 1,440 original through its download action. A 2K final video therefore
upscales thumbnails and looks visibly soft.

## Acceptance

- [x] A production-selector fixture exposes both a small card preview and a
      2K original download; the adapter publishes the original bytes and exact
      dimensions.
- [x] Original recovery reuses the completed JiMeng workspace and never clicks
      generation or creates a new paid task.
- [x] Every downloaded file still passes origin, bounded-byte, media-type,
      aspect-ratio, regular-file, and digest verification before publication.
- [x] Missing or changed preview/download controls produce a fixed recoverable
      candidate-download failure without leaking provider content or URLs.
- [x] Test Project 5 replaces its selected thumbnail candidates with verified
      2K originals while preserving Shot identities, selection ordinals, and
      generation-attempt lineage.

## Verification

- Node 24.18.0: `tests/images/jimeng-browser-adapter.test.ts` — 65/65 passed.
- TypeScript and `git diff --check` passed.
- Direct-download and provider-blob slow streams are cancelled within the
  adapter timeout; a declared original above 24 MiB is aborted from response
  headers before its body is buffered, with zero staging residue.
- Real Test Project 5 recovery: 62 Shots, 243 candidates, 62 selections,
  minimum long edge 2,560 px, 856,208,719 total candidate bytes.
- Every image-generation node remains succeeded with exactly one attempt; the
  retired submission ledger and every selected ordinal are unchanged.

## Evidence

- `.scratch/real-qa/issue-44/original-candidates-validation.json`
- `.scratch/real-qa/issue-44/project.after-aborted-upstream-srt-migration.json`
- `.scratch/real-qa/issue-44/dag-state.after-aborted-upstream-srt-migration.json`
- `.scratch/real-qa/issue-44/original-shot001-1.png`
- `.scratch/real-qa/issue-44/workspace-shot_015.png`
- `.scratch/real-qa/issue-44/workspace-shot_037.png`

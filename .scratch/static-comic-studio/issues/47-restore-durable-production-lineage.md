# 47 — Restore durable production lineage after reopen

**Category:** bug
**Status:** complete
**Blocked by:** 44 — Download original JiMeng candidate images

## Problem

Test Project 5 retained valid content-addressed Character, Storyboard, Prompt,
Candidate, and Selection artifacts, but an interrupted or retired DAG projection
could reopen them as stale. That blocked final rendering and risked rerunning an
Agent or submitting another paid image task even though the durable authority
was already complete.

## Acceptance

- [x] Reopen restores a Character Design node only from a valid catalog and the
      matching succeeded Character Designer audit run.
- [x] Reopen restores current Storyboard and Prompt nodes from their immutable
      artifacts and matching Agent provenance without rerunning either Agent.
- [x] Candidate generation nodes restore from the current Candidate Manifest
      and canonical retired-submission ledger without another provider request
      or attempt increment.
- [x] Current DAG input hashes win over retired history, while conflicting,
      damaged, or configuration-stale history remains rejected.
- [x] A crash-left `running` Character node can recover its already-published
      durable result without overwriting a conflicting succeeded authority.

## Verification

- The vertical reopen tracer proves Character, Storyboard, Prompt, all 62
  Candidate Image nodes, and all 62 Selection nodes return to `succeeded`
  without another Agent or provider request; candidate attempts remain 1.
- Character and DAG focused regression: 119/119 passed on Node 24.18.0.
- Final focused regression: 117/117 passed on Node 24.18.0.
- Full suite: 2,244 passed, 1 skipped, 0 failed across 198 test files.
- Browser adapter suite: 65/65 passed.
- Both TypeScript projects and `git diff --check` passed.

## Evidence

- `tests/engine/storyboard-prompts.test.ts`
- `tests/engine/character-designs.test.ts`
- `.scratch/real-qa/issue-44/original-candidates-validation.json`

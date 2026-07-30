# 13P — Fail closed on an uncertain MiniMax paid submission

**Category:** bug
**Status:** complete
**Blocked by:** 13N — Harden macOS package metadata and native payload

**Found during:** final repository baseline audit

## Problem

MiniMax may accept a paid narration task after the request leaves the app but
before its provider task ID is durably checkpointed. Treating that state as a
normal retryable failure can submit the same paid work twice. Restart,
Renderer fallback actions, and source or analysis invalidation must not erase
the uncertainty or bypass an explicit user decision.

## Acceptance

- [x] A task-creation response loss, Utility-boundary response loss, or local
      checkpoint-write gap becomes `narration.submission_uncertain` with
      `retryable: false` and the original submitting generation retained.
- [x] Restart never re-submits a retained uncertain generation, while a
      running narration with no checkpoint is classified separately as an
      invalid checkpoint and cannot enter the paid submission path.
- [x] Narration edits, source replacement, and analysis invalidation preserve
      the uncertain submission evidence.
- [x] The production domain atomically requires the exact retained generation
      ID before it starts a replacement generation; stale or absent
      confirmations fail closed.
- [x] Desktop IPC strictly validates and forwards the optional confirmation.
- [x] The Chinese UI hides ordinary generate/retry actions, explains the
      duplicate-task/fee risk, and requires an independent, generation-bound
      confirmation before re-submission.
- [x] Focused tests, type checking, Schema, copy, secret, diff, package, and
      static-review gates pass before handoff; the final desktop-safe full
      suite remains an unmet parent Ticket 13 gate after an intentionally
      aborted host-distorted run.

## TDD evidence

- Red: restart recovery originally grouped missing checkpoints with submitted
  tasks and exposed a blind retry path.
- Green: Engine, MiniMax adapter, remote Utility adapter, and DAG mutation
  tests retain uncertainty and reject unconfirmed or stale re-submissions.

## Safety boundary

- No real MiniMax task, JiMeng task, browser, Electron window, or paid provider
  operation is used for this ticket.
- Automatic recovery may be introduced only after the provider exposes a
  reliable idempotency or task-reconciliation contract.

## Verification

- The cross-layer focused suite passes 12 files and 213 tests.
- On 2026-07-30, a desktop-safe full run against `5cd4cfb` explicitly excluded
  the JiMeng browser adapter and used `maxWorkers=1`. Severe host-scheduling
  distortion produced six timeout/timing failures: BGM 3, Agent Profile
  symlink 1, CLI hanging probe 1, and Storyboard checkpoint 1. The Storyboard
  case took about 939 seconds and its file about 1,008 seconds. The run was
  intentionally aborted to stop consuming the user's machine and is not
  reported as green or complete.
- The same four affected files passed a focused `maxWorkers=1` rerun at 4/4
  files and 136/136 tests in 125.70 seconds. No Vitest or test-runner process
  remained. This result does not satisfy the full-suite gate; that gate must be
  scheduled explicitly on a stable idle host and must not be retried
  automatically or indefinitely.
- Type checking, Schema 26/26, Chinese copy 4/4, repository secret scan (597
  files), ticket tracker 1/1, and `git diff --check` were rerun and pass.
  The existing package secret scan (796 files) also passes.
- The rebuilt `app.asar` contains the uncertainty code, exact confirmation
  field, and Chinese risk copy. It is 16,866,777 bytes with SHA-256
  `be7c8401edd7173ed9b1da3d31d6c10c03c99c21c4cdfd40cf7a49084fe8b38e`.
- The rebuilt ZIP is 123,849,411 bytes with SHA-256
  `ff9b8b80bc2f5d2007c4ee856ffbaf17482b0bcb68d08f122475f7b460b15e1e`;
  archive integrity passes.
- No application, browser, real provider, or paid operation was launched.

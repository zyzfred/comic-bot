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
- [x] Focused tests, type checking, the desktop-safe full suite, Schema, copy,
      secret, diff, package, and static-review gates pass before handoff.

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
- The desktop-safe suite passes 177 files with one skipped; 1,922 tests pass
  with one skipped. The JiMeng browser adapter is explicitly excluded.
- Type checking, Schema 26/26, Chinese copy 4/4, repository secret scan (597
  files), package secret scan (796 files), and `git diff --check` pass.
- The rebuilt `app.asar` contains the uncertainty code, exact confirmation
  field, and Chinese risk copy. It is 16,866,834 bytes with SHA-256
  `f4f07d577ea218958c34ecf15ee2b5ff5d7c35c57df2deaa2d7c6b100c52f7ec`.
- The rebuilt ZIP is 123,848,135 bytes with SHA-256
  `dcd86ba4e5fa2567219c387ed33f74290d654a1b66114984fd0d6184d5d70374`;
  archive integrity passes.
- No application, browser, real provider, or paid operation was launched.

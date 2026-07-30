# 13K — Cancel and safely resume Script Analysis

**Category:** bug
**Status:** in-progress
**Blocked by:** 13J — Batch-import independent Source Scripts

**Found during:** Ticket 13 final PRD promise audit

## Problem

The PRD promises control over long Agent runs, but Script Analysis currently
blocks its Utility command queue until the provider finishes. The user cannot
cancel a 600-second run from the Script stage. Treating a fresh billable retry as
“resume” would be misleading because an ephemeral CLI process has no durable
provider task to reconnect.

## Acceptance

- [ ] Script Analysis persists its Agent Run and DAG `running` state before
      emitting `script.analysis.started` with the active `runId`;
      `production.run` may continue awaiting the terminal result.
- [ ] A strictly validated `production.cancel` command bypasses the Utility
      Host's serial operation queue while ordinary commands remain serialized.
- [ ] A user cancel command targets the expected active run ID, terminates only
      that process, and durably records `cancelled` without an automatic retry.
- [ ] `继续恢复` performs zero provider calls and is offered only when the same
      execution fingerprint has a complete, validated, persisted result that was
      not yet published.
- [ ] An interrupted run without a complete result offers only explicit
      `重新运行`; retry creates one linked run and may call the provider once.
- [ ] Close/reopen never restarts a cancelled or interrupted ephemeral run.
- [ ] Script UI exposes calm Simplified-Chinese stop, resume, and rerun states;
      a late cancel cannot terminate a successor run.
- [ ] Public Production Engine, Main/Utility transport, Renderer, persistence,
      type, copy, secret, and diff gates pass without opening a window.

## Verification

Pending.

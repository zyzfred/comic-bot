# 13K — Cancel and safely resume Script Analysis

**Category:** bug
**Status:** complete
**Blocked by:** 13J — Batch-import independent Source Scripts

**Found during:** Ticket 13 final PRD promise audit

## Problem

The PRD promises control over long Agent runs, but Script Analysis currently
blocks its Utility command queue until the provider finishes. The user cannot
cancel a 600-second run from the Script stage. Treating a fresh billable retry as
“resume” would be misleading because an ephemeral CLI process has no durable
provider task to reconnect.

## Acceptance

- [x] Script Analysis persists its Agent Run and DAG `running` state before
      emitting `script.analysis.started` with the active `runId`;
      `production.run` may continue awaiting the terminal result.
- [x] A strictly validated `production.cancel` command bypasses the Utility
      Host's serial operation queue while ordinary commands remain serialized.
- [x] A user cancel command targets the expected active run ID, terminates only
      that process, and durably records `cancelled` without an automatic retry.
- [x] `继续恢复` performs zero provider calls and is offered only when the same
      execution fingerprint has a complete, validated, persisted result that was
      not yet published.
- [x] An interrupted run without a complete result offers only explicit
      `重新运行`; retry creates one linked run and may call the provider once.
- [x] Close/reopen never restarts a cancelled or interrupted ephemeral run.
- [x] Script UI exposes calm Simplified-Chinese stop, resume, and rerun states;
      a late cancel cannot terminate a successor run.
- [x] Public Production Engine, Main/Utility transport, Renderer, persistence,
      type, copy, secret, and diff gates pass without opening a window.

## Verification

- `pnpm vitest run tests/engine/agent-run-audit.test.ts tests/engine/production-utility-host-cancellation.test.ts tests/engine/checkpoint-process-recovery.test.ts tests/engine/remote-batch-agent-runner.test.ts tests/engine/source-script-analysis.test.ts tests/engine/utility-production-batch-bridge.test.ts tests/main/preload-source-analysis.test.ts tests/main/preload-production-event.test.ts tests/main/production-event-ipc.test.ts tests/main/project-ipc-source-narration.test.ts tests/project-store/dag-state-store.test.ts tests/project-store/production-event-store.test.ts src/renderer/script-analysis-control.test.ts src/renderer/script-workspace.test.ts` — 14 files / 250 tests passed.
- `pnpm vitest run --exclude tests/images/jimeng-browser-adapter.test.ts --maxWorkers=4` — 173 files passed, 1 skipped / 1,867 tests passed, 1 skipped; the real-browser adapter was deliberately excluded so the gate opened no window.
- `pnpm typecheck`
- `pnpm schema:check` — 26 tests passed.
- `pnpm copy:check` — 4 tests passed.
- `pnpm secret:scan` — 577 files passed.
- `git diff --check`
- Independent spec/standards review: no remaining P1/P2 findings.

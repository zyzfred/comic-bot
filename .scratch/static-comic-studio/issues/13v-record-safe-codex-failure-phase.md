# 13V — Record a safe Codex batch failure phase

**Category:** bug
**Status:** in-progress
**Blocked by:** 13P — Fail closed on an uncertain MiniMax paid submission

**Found during:** the sole authorized real Script Analysis from Release source
`8f8b9a0`

## Problem

The repaired package started Codex 0.146.0 with
`staticcomic-batch/v3`, crossed the earlier interpreter and Provider-Schema
boundaries, and then exited nonzero after about 30 seconds. The durable Run
correctly records only `agent.batch_process_failed`; raw stderr is intentionally
discarded, so another real attempt would not distinguish failure before the
Codex JSONL protocol, after protocol start, or by process signal.

Do not solve this by retaining provider text or changing the portable Project
format. The next separately authorized attempt must produce a bounded local
diagnostic without exposing the Source, Skill, prompt, response, credential, or
stderr.

## Acceptance

- [x] `LocalBatchAgentRunner.run()` reports one allowlisted local diagnostic on
      a nonzero Codex exit while preserving the existing public business error.
- [x] The diagnostic contains only schema version, Run ID, timestamp, exit code,
      normalized signal, and protocol stage.
- [x] Protocol stage is derived from allowlisted Codex JSONL event types without
      retaining an event record or any text field.
- [x] Main persists only the latest diagnostic under Application Support with a
      bounded, atomic, mode-0600, symlink-safe write; it never enters the Project.
- [x] Diagnostic failure is best-effort and cannot replace or delay the
      production result.
- [x] Focused Runner/Main tests, type checking, secret scanning, and diff checks
      pass without Electron, a browser, or a provider call.
- [ ] A rebuilt DMG and ZIP contain the diagnostic boundary and pass integrity
      checks.
- [ ] After fresh user approval, exactly one real Script Analysis succeeds or
      yields the new safe diagnostic without retry.
- [ ] The desktop-safe full suite completes before this ticket is marked
      `complete`.

## Safety boundary

- No raw stderr, stdout record, prompt, Source, Skill, response, token count,
  credential, environment value, or provider URL may enter the diagnostic.
- No real Codex request, MiniMax request, JiMeng action, browser automation, or
  Electron launch is authorized by this ticket.
- The 2026-07-31 one-attempt authorization is exhausted and cannot be reused.

## TDD evidence

- Red: a fake Codex emitted `thread.started`, `turn.started`, an error event,
  `turn.failed`, private stdout/stderr sentinels, and exit 23. The existing
  public Runner returned only the business error and no diagnostic.
- Green: the same Runner call retains only the allowlisted protocol stage and
  normalized process outcome, reporting `{exitCode: 23, signal: none,
  protocolStage: turn_failed}`. It retains no record or text and preserves
  `agent.batch_process_failed` even if the diagnostic sink throws.
- A separate signal case records `SIGTERM` with a null exit code and
  `before_protocol_output` without retaining raw signal strings.
- Store red-green cycles cover the exact local document, mode 0600, a linked
  destination file, a linked diagnostics directory that must not be chmodded,
  and a non-blocking production sink whose failures are absorbed.
- The old lifecycle fixture's open object Schema was corrected to the 13U
  strict contract; production Schema compilation remains unchanged.

## Verification

- `pnpm exec vitest run tests/agents/batch-process-lifecycle.test.ts
  tests/agents/batch-provider-results.test.ts tests/agents/cli-discovery.test.ts
  tests/main/project-batch-agent-runtime-resolver.test.ts
  tests/main/batch-agent-diagnostic-store.test.ts
  tests/contracts/ticket-tracker.test.ts --maxWorkers=1` passed 6 files and 91
  tests under the pinned Node 24.18.0 runtime.
- The PATH-pinned `pnpm typecheck` passed; `pnpm secret:scan` passed across 610
  files; `git diff --check` passed.
- No Electron, browser automation, real Codex request, MiniMax request, or
  JiMeng operation was started by this implementation or verification.

# 13V — Record a safe Codex batch failure boundary

**Category:** bug
**Status:** complete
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
      normalized signal, protocol stage, and one fixed failure class:
      authentication, authorization/quota, network, service, configuration, or
      unknown.
- [x] Protocol stage is derived from allowlisted Codex JSONL event types without
      retaining an event record or any text field.
- [x] Failure classification inspects only allowlisted Codex error envelopes in
      memory and reduces them immediately to the fixed class; ordinary provider
      items cannot affect the diagnostic.
- [x] Main persists only the latest diagnostic under Application Support with a
      bounded, atomic, mode-0600, symlink-safe write; it never enters the Project.
- [x] Diagnostic failure is best-effort and cannot replace or delay the
      production result.
- [x] Focused Runner/Main tests, type checking, secret scanning, and diff checks
      pass without Electron, a browser, or a provider call.
- [x] A rebuilt DMG and ZIP contain the classified diagnostic boundary and pass
      integrity checks.
- [ ] After fresh user approval, exactly one real Script Analysis succeeds or
      yields the new safe diagnostic without retry.
- [x] The desktop-safe full suite completes once with one worker on the fixed
      Node 24.18.0 toolchain.

## Safety boundary

- No raw stderr, stdout record, error message, prompt, Source, Skill, response,
  token count, credential, environment value, or provider URL may enter the
  diagnostic.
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
- Review red 1: the Runner itself recognized Codex JSONL types. A Provider
  Adapter contract test first failed with no safe stage; the Codex Adapter now
  owns allowlisted event recognition while Kimi exposes no diagnostic stage.
- Review red 2: a Codex process that exited 23 with an invalid trailing JSONL
  record returned `agent.batch_stream_invalid` without a diagnostic. It now
  reports the observed `turn_failed` stage before preserving that business
  error.
- Review red 3: concurrent `record()` calls entered persistence independently.
  A delayed first helper write now proves the second cannot start until the
  first settles, so the last call remains the latest document even after a
  prior failure.
- Review red 4: recursive path creation followed a linked `runtime` directory
  and created `diagnostics` outside Application Support before rejecting it.
  Persistence now anchors an Application Support directory descriptor and uses
  `mkdirat`/`openat`/`renameat` with no-follow checks in the packaged macOS
  helper. Linked ancestors create nothing outside; linked and multiply linked
  targets are rejected; file and directory modes are enforced through held
  descriptors.
- Review correction 5: the ordering regression no longer mocks an internal
  module or asserts helper call order. It compiles a bounded external helper
  fixture, invokes the public Store twice concurrently, and verifies that the
  persisted latest document belongs to the second call even though the first
  external write is deliberately slower.
- Review correction 6: Runner limit options and resolved limits are now derived
  from the single canonical default-limit shape, removing the repeated
  nine-field declaration clump.
- Security red 7: there was no startup recovery/flush method, and a second
  Store with an older `recordedAt` could overwrite a newer persisted
  diagnostic. The focused test failed with `store.flush is not a function` and
  `agent_run_older` as the final document.
- Security review red 8: recovery truncated a pre-positioned external hard
  link, mutable millisecond mtime could not totally order sessions, and the
  stale branch reported success even when stage sanitization failed. The
  timeout and cross-process locking promises also lacked direct regression
  coverage.
- Security green 8: the transaction now has one fixed, 2 KiB-bounded pending
  name instead of unbounded random stages. Startup removes an unowned
  multiply-linked pending name without truncating its external inode. Each
  Store reserves a persistent session generation through two fixed crash-safe
  slots; its records carry an in-session sequence in an atomic file xattr, so
  wall time is display-only and an older session cannot overwrite a newer one
  even in the same millisecond. Replacements and session reservation share the
  native directory lock, and the intermediate stale cleanup propagated every
  inode cleanup and directory-fsync failure. Direct helper tests
  prove the cross-process lock and cleanup failure path; an external delayed
  helper proves the Store flush timeout. Desktop shutdown waits on that
  one-second bounded flush while still absorbing local diagnostic errors.
- Final-review red 9: pending recovery still checked link count before a later
  destructive truncate, so another local process could add a hard link in the
  gap. Node also settled the native helper on `exit`, before stdout pipes were
  guaranteed to close; a committed session generation could therefore parse
  as empty while Store `flush()` hid the rejected initialization.
- Final-review green 9: cleanup never truncates an inode. It conditionally
  unlinks only the descriptor-relative name bound to the owned stage, reports
  permission/fsync failure, and otherwise lets the held descriptor close.
  Recovery likewise unlinks only its private pending name. A held-descriptor
  regression proves the inode bytes are unchanged. Helper completion now waits
  for `close`; a forked external helper proves delayed generation output is
  fully drained. Store separately tracks its queue tail and latest raw result,
  so `flush()` waits resiliently but reports a real initialization/write error.
- Final Standards correction 10: the native file protocol now centralizes
  verified single-link regular-file open/revalidation plus stage creation and
  sealing. Runner configuration now expresses one diagnostics collaborator
  with inseparable `report`/`flush` lifecycle methods, while limit overrides
  live in their own nested object.
- The old lifecycle fixture's open object Schema was corrected to the 13U
  strict contract; production Schema compilation remains unchanged.
- Classification red-green: a real Codex-shaped `item.completed` error with
  `rate_limit_exceeded` first stayed `unknown`; the Adapter now recognizes only
  its nested error envelope and emits `authorization_or_quota`. Table-driven
  regression cases cover the six fixed classes, and a normal assistant item
  containing a category word remains `unknown`.

## Verification

- `pnpm exec vitest run tests/agents/batch-process-lifecycle.test.ts
  tests/agents/batch-provider-results.test.ts tests/agents/cli-discovery.test.ts
  tests/main/project-batch-agent-runtime-resolver.test.ts
  tests/main/batch-agent-diagnostic-store.test.ts
  tests/main/batch-agent-diagnostic-store-order.test.ts
  tests/contracts/ticket-tracker.test.ts --maxWorkers=1` passed 7 files and 103
  tests under the pinned Node 24.18.0 runtime.
- The native descriptor-relative helper suite passed 1 file and 17 tests.
- The PATH-pinned `pnpm typecheck` passed; `pnpm secret:scan` passed across 612
  files; `git diff --check` passed.
- With the fixed Node 24.18.0 and pnpm 10.28.2 toolchain,
  `pnpm test:desktop-safe` passed 181 files and 1,990 tests, with one explicitly
  skipped browser-adapter file/test. It ran once with one worker for 341.25
  seconds and made no Electron, browser, or provider call.
- Release source `2bbe117` was built in an isolated worktree without launching
  the app. `release/2bbe117/静态漫工作台-0.1.0-arm64.dmg` is 123,054,164
  bytes with SHA-256
  `f6c41cd111ceb1dbcb839b3a87e8b008fb961049cc01301a7575757304539476`;
  the 123,853,886-byte ZIP has SHA-256
  `16d9b3a4886762832c16c2313fabe3e6a94d031c0513d1cfed8081a99e8f5b89`.
  DMG verification/read-only mount and ZIP integrity pass. Both contain the
  same 16,879,442-byte `app.asar`, SHA-256
  `ed867281cc86b25c9a24bb73fe0af1d3cc47abf502dd362af3b0730931fcef2c`,
  and all 18 Mach-O files are arm64, including both Darwin arm64 `node-pty`
  prebuilds. The compiled main bundle contains the fixed failure-class boundary;
  the combined application/ASAR secret scan passed across 1,072 files.
- Release source `8700ba7` was built in an isolated copy without launching the
  app. `release/8700ba7/静态漫工作台-0.1.0-arm64.dmg` is 123,054,012
  bytes with SHA-256
  `5f14a0d709bf75c4103bce4ac92f6f16d8fb71c7973198e8e4a1c5abc4060f9a`;
  `release/8700ba7/静态漫工作台-darwin-arm64-0.1.0.zip` is 123,853,279
  bytes with SHA-256
  `ffc5a701e4311d17905322f81afef5a9b1cd691a1bf4a38b401c5bb444631f34`.
  DMG verification/read-only mount and ZIP integrity pass. Both artifacts
  contain the same 16,877,905-byte `app.asar`, SHA-256
  `7d562589a3ea756d2a87944e8819b122d75a59bcc820d76b8c7851b96a640358`,
  and the same 54,960-byte arm64 native helper, SHA-256
  `a9df84beb4681de6746cfe2e7efb542c6515a1e747782fbd620f0bfabfbda695`.
  Static inspection finds the 13V diagnostic boundary in the compiled main
  process and native helper. The direct
  `node scripts/secret-scan.mjs <built-app> <asar-extract>` invocation passed the
  combined application/ASAR secret scan across 1,072 files.
- No Electron, browser automation, real Codex request, MiniMax request, or
  JiMeng operation was started by this implementation, packaging, or
  verification. The current `2bbe117` candidate was not launched and made no
  provider call. The sole authorized real Codex attempt remains the historical
  run from `8f8b9a0`; it was not retried.
- On 2026-07-31, a separately authorized single real Script Analysis used the
  exact `release/2bbe117` DMG. The latest 0600 local diagnostic recorded only
  the allowlisted document fields: exit code 1, no signal, protocol stage
  `turn_failed`, and failure class `configuration`. It stored no Source,
  prompt, response, credential, raw stderr, or error text. The run was not
  retried and did not start MiniMax, JiMeng, or browser automation. This closes
  the ticket's real-run acceptance and supplies the next boundary to 13W.

## Review

- The first two-axis review reported one hard Standards violation, one
  judgement-call smell, three implementation gaps, and the three intentionally
  open delivery gates. The privacy/file-system review independently confirmed
  the directory race and unordered latest-write gap.
- The second Spec review passed with 0 implementation findings and three
  intentionally open delivery gates. Its Standards review found the internal
  test mock and the remaining limit-field clump; both were corrected as
  recorded above. Its security review and the next pre-commit audit then found
  the crash/restart and proof gaps recorded above; all have corresponding
  red-green coverage. The fixed-commit final review then passed Spec with zero
  findings but found the two security and two Standards issues corrected in
  red-green cycles 9–10. The final confirmation pass over Release source
  `8700ba7` reports zero remaining Spec, Standards, and Security findings.

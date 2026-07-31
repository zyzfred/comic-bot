# 13T — Keep the Codex interpreter on the GUI runtime PATH

**Category:** bug
**Status:** in-progress
**Blocked by:** 13P — Fail closed on an uncertain MiniMax paid submission

**Found during:** user QA of Script Analysis in the rebuilt macOS package

## Problem

CLI discovery can find `/opt/homebrew/bin/codex` from the trusted macOS search
directories and stores its canonical npm entry path. That entry is a JavaScript
file with `#!/usr/bin/env node`. The production runtime previously built PATH
from only the canonical file's directory plus the GUI process PATH. A
Finder/LaunchServices environment can omit `/opt/homebrew/bin`, so discovery
reports Codex available while the first real batch run exits before Codex
starts because `env` cannot find `node`.

The user's pre-repair durable Script Analysis run started with the expected
Codex 0.146.0 Profile and Skill, then failed after about 2.1 seconds with
`agent.batch_process_failed` and `retryable: false`. No source text, prompt,
provider response, credential, or raw stderr is persisted.

## Acceptance

- [x] The Project batch runtime retains the same trusted executable directories
      used by CLI discovery, even when the GUI process PATH contains only
      system directories.
- [x] The runtime still uses an explicit allowlist and does not inherit the
      arbitrary parent environment.
- [x] A no-provider probe reproduces exit 127 before the fix and starts the same
      Codex entry successfully after the fix.
- [x] The public Resolver and Runner regressions fail before implementation
      and pass after the minimum PATH-policy change.
- [x] Related CLI discovery, provider-adapter, Resolver tests, and type checking
      pass without Electron, browser automation, or a provider call.
- [x] A rebuilt DMG and ZIP contain the fix and pass their integrity checks.
- [ ] After fresh user approval, one real Script Analysis attempt succeeds or
      records the next redacted actionable boundary without automatic retry.
- [ ] The desktop-safe full suite completes before this ticket is marked
      `complete`.

## TDD evidence

- Public seams: `ProjectBatchAgentRuntimeResolver.resolve()` and
  `LocalBatchAgentRunner.run()` with the exact child-process environment.
- Deterministic external red: invoking the registered Codex entry under the
  pre-fix allowlisted PATH exited 127 with `env: node: No such file or
  directory`; it did not read a Project or call a provider.
- Test red: `tests/main/project-batch-agent-runtime-resolver.test.ts` failed
  1/11 because PATH ended at `/usr/bin:/bin` instead of retaining the trusted
  Homebrew and system executable directories.
- Runner red: a local fake Codex using `#!/usr/bin/env node` failed through
  `LocalBatchAgentRunner.run()` with `agent.batch_process_failed` under the
  pre-fix GUI system PATH. No provider or network was available to the fake.
- Green: discovery and the production Resolver now share one explicit
  executable-environment directory policy. The focused Resolver/Runner test
  passed 12/12, and the same no-provider Codex version probe exited 0 with
  `codex-cli 0.146.0`.

## Verification

- `env PATH=/private/tmp/node-v24.18.0-darwin-arm64/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
  pnpm exec vitest run tests/main/project-batch-agent-runtime-resolver.test.ts
  tests/agents/cli-discovery.test.ts
  tests/agents/batch-provider-results.test.ts --maxWorkers=1` passed 3 files
  and 53 tests.
- The same PATH-pinned `pnpm typecheck` passed; `git diff --check` passed.
- Release source `8700ba7` was built in an isolated copy without launching the
  app. The 123,054,012-byte DMG has SHA-256
  `5f14a0d709bf75c4103bce4ac92f6f16d8fb71c7973198e8e4a1c5abc4060f9a`;
  the 123,853,279-byte ZIP has SHA-256
  `ffc5a701e4311d17905322f81afef5a9b1cd691a1bf4a38b401c5bb444631f34`.
  DMG verification/read-only mount and ZIP integrity pass. Both contain the
  same 16,877,905-byte ASAR, SHA-256
  `7d562589a3ea756d2a87944e8819b122d75a59bcc820d76b8c7851b96a640358`,
  and the same 54,960-byte arm64 native helper, SHA-256
  `a9df84beb4681de6746cfe2e7efb542c6515a1e747782fbd620f0bfabfbda695`;
  static inspection finds the trusted `/opt/homebrew/bin`, `/usr/local/bin`,
  `/usr/bin`, `/bin`, `/usr/sbin`, and `/sbin` environment policy plus the 13V
  safe diagnostic boundary. The repository secret scan passed across 612 files,
  the direct `node scripts/secret-scan.mjs <built-app> <asar-extract>` invocation
  passed the combined application/ASAR scan across 1,072 files, and the 13V
  focused and native suites passed 7 files/103 tests and 1 file/17 tests.
  Current type checking and diff checks pass; final 13V Spec, Standards, and
  Security confirmation reviews each report zero findings.
- On 2026-07-31, the user separately authorized exactly one real Script
  Analysis from the `release/8f8b9a0` DMG. Codex 0.146.0 ran from
  `2026-07-31T05:43:23.814Z` to `2026-07-31T05:43:53.491Z` with
  `adapterVersion: staticcomic-batch/v3`, run attempt 1, and advanced the DAG
  attempt count from 3 to 4. It crossed the former local PATH startup boundary,
  then recorded the next redacted boundary as `agent.batch_process_failed`
  with `retryable: false`; this generic nonzero exit does not establish the
  underlying failure cause.
- The authorized run was not retried. Narration remained `pending` with 0
  attempts, and no MiniMax, JiMeng, or browser-automation operation was called.
  The implementation and packaging work itself started no Electron, Chrome,
  Playwright, provider, MiniMax, or JiMeng operation. The current `8700ba7`
  candidate was not launched and made no provider call; the sole real attempt
  remains attributed only to the prior `8f8b9a0` package.

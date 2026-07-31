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
- [x] After fresh user approval, one real Script Analysis attempt succeeds or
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
- Release source `8f8b9a0` was built in an isolated copy without launching the
  app. The 123,044,748-byte DMG has SHA-256
  `8b2ebac3998c5f27fe2f89a1dd0800b31f29c57a50e51a6bd8eaf44e40830595`;
  the 123,848,823-byte ZIP has SHA-256
  `67593df636e7e850fd1d9284b459fdaac0f57e90136025196fc24da6fda53316`.
  DMG verification/read-only mount and ZIP integrity pass. Both contain the
  same 16,872,080-byte ASAR, SHA-256
  `93147fbc65f9bb9b90e4c612cc7c4820a6095b8e30a2194d5dd7d614609dc6b9`;
  static inspection finds the trusted `/opt/homebrew/bin`, `/usr/local/bin`,
  `/usr/bin`, `/bin`, `/usr/sbin`, and `/sbin` environment policy.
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
  Playwright, provider, MiniMax, or JiMeng operation.

# 13Q — Make ordinary test commands browser-safe by default

**Category:** enhancement
**Status:** in-progress
**Blocked by:** 13P — Fail closed on an uncertain MiniMax paid submission

**Found during:** final delivery baseline review after the user stopped
focus-stealing desktop test cycles

## Problem

Ordinary `pnpm test` and `pnpm test:watch` collect the JiMeng Browser Adapter
contract. That contract launches Chrome automation even though its page is a
local fixture. A maintenance command that appears to be an ordinary unit and
integration suite can therefore cross the user's explicit browser boundary.

## Acceptance

- [x] `pnpm test` excludes the JiMeng Browser Adapter contract by default.
- [x] `pnpm test:watch` excludes the same browser contract by default.
- [x] `pnpm test:desktop-safe` provides the bounded single-worker no-browser
      release command.
- [x] `pnpm test:browser` is the only ordinary package test command that names
      and runs the JiMeng Browser Adapter contract.
- [x] The public package-command contract fails against the prior scripts and
      passes after the minimal script change.
- [x] The bounded command enforces a total deadline and reaps its owned test
      process group on timeout or interruption.
- [ ] The final desktop-safe full suite completes before this ticket is marked
      `complete`; focused green evidence alone does not satisfy handoff policy.
- [x] Focused tests, type checking, copy, Schema, secret, ticket, and diff gates
      pass without starting Electron, Chrome, Playwright, or a real provider.

## TDD evidence

- Public seam: the package-manager commands maintainers invoke, not the private
  implementation of `run-tests.mjs`.
- Initial red: `pnpm vitest run
  tests/contracts/desktop-safe-test-command.test.ts` failed 1/1 because
  ordinary test/watch had no exclusion and the two explicit commands were
  absent.
- Initial green: the same focused contract passed 1/1 after changing the four
  package commands.
- Review red 1: after replacing manifest-string assertions with public
  `pnpm run <script> -- --print-plan` inspection, the focused contract failed
  1/1 because the commands had no no-side-effect plan interface.
- Review green 1: the public plan contract passed 1/1 after centralizing the
  four modes in `run-tests.mjs`; plan inspection exits before native-helper
  preparation or Vitest startup.
- Review red 2: the focused contract passed the plan case and failed the owned
  process-lifecycle case because the bounded runner exited 1 instead of 124
  and did not yet own the fake hanging process group.
- Review green 2: the focused contract passed 2/2 after the desktop-safe mode
  gained a 30-minute total deadline, signal handling, exit code 124 on timeout,
  and owned process-group termination.

## Verification

- `env PATH=/private/tmp/node-v24.18.0-darwin-arm64/bin:/opt/homebrew/bin:/usr/bin:/bin
  pnpm vitest run tests/contracts/desktop-safe-test-command.test.ts` passed
  1 file and 2 tests; the timeout case verified both leader and descendant
  processes were gone.
- The same PATH-pinned focused contract passed 2/2 through ordinary
  `pnpm test -- tests/contracts/desktop-safe-test-command.test.ts` and bounded
  `pnpm test:desktop-safe --
  tests/contracts/desktop-safe-test-command.test.ts`.
- `env PATH=/private/tmp/node-v24.18.0-darwin-arm64/bin:/opt/homebrew/bin:/usr/bin:/bin
  pnpm typecheck` passed.
- Schema, Chinese copy, repository secret scan, ticket contract, and
  `git diff --check` are rerun after the review documentation is aligned.
- `pnpm test:browser` was intentionally not executed because it is now the
  explicit browser-authorization boundary.
- No Electron, Chrome, Playwright, browser automation, or real provider was
  started.

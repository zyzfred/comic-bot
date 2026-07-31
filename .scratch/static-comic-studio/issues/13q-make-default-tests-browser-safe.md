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
- Spec re-review red 1: the public escape regression failed because
  `pnpm test -- --mode=browser --print-plan` still exited 0 and selected the
  browser plan.
- Spec re-review green 1: `pnpm test` now owns `--mode=default`; appending a
  second mode is rejected before browser preparation or Vitest can start.
- Spec re-review red 2: the prerequisite-hang regression exited 0 instead of
  124 because native-helper preparation still ran before the bounded child.
- Spec re-review green 2: one detached worker now performs native-helper
  preparation and then Vitest. The parent starts the total deadline before
  spawning that worker, so preparation, `xcrun`, Vitest, and all descendants
  share the same supervised process group.
- Standards review green: normal cleanup still preserves 124/130/143, while a
  process group that remains after the bounded reap check is now reported and
  exits 1 instead of silently claiming cleanup. Runner and preparation timeout
  tests reuse one hanging-process-tree fixture.

## Verification

- `env PATH=/private/tmp/node-v24.18.0-darwin-arm64/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
  pnpm exec vitest run tests/contracts/desktop-safe-test-command.test.ts
  --maxWorkers=1` passed 1 file and 4 tests. The two timeout cases verified
  both leader and descendant processes were gone; the prerequisite case also
  proved that Vitest never started.
- The PATH-pinned focused contract passed 4/4 through bounded
  `pnpm test -- tests/contracts/desktop-safe-test-command.test.ts` and bounded
  `pnpm test:desktop-safe --
  tests/contracts/desktop-safe-test-command.test.ts`.
- `env PATH=/private/tmp/node-v24.18.0-darwin-arm64/bin:/opt/homebrew/bin:/usr/bin:/bin
  pnpm typecheck` passed.
- Final combined no-window verification passed 7 files and 43 tests, including
  Schema, ticket, Chinese copy, 13Q, 13R, and 13S contracts. The repository
  secret scan passed across 605 files, and `git diff --check` passed.
- `pnpm test:browser` was intentionally not executed because it is now the
  explicit browser-authorization boundary.
- No Electron, Chrome, Playwright, browser automation, or real provider was
  started.

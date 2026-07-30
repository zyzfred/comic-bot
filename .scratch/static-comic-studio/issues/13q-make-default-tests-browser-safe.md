# 13Q — Make ordinary test commands browser-safe by default

**Category:** enhancement
**Status:** complete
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
- [x] Focused tests, type checking, copy, Schema, secret, ticket, and diff gates
      pass without starting Electron, Chrome, Playwright, or a real provider.

## TDD evidence

- Public seam: the package-manager commands maintainers invoke, not the private
  implementation of `run-tests.mjs`.
- Red: `pnpm vitest run tests/contracts/desktop-safe-test-command.test.ts`
  failed 1/1 because ordinary test/watch had no exclusion and the two explicit
  commands were absent.
- Green: the same focused contract passed 1/1 after changing only the four
  package scripts.
- Public-command proof: both `pnpm test --
  tests/contracts/desktop-safe-test-command.test.ts` and
  `pnpm test:desktop-safe -- tests/contracts/desktop-safe-test-command.test.ts`
  passed 1/1; their echoed command lines contained the browser exclusion.

## Verification

- Focused policy contract: 1/1 passed through direct Vitest, ordinary
  `pnpm test`, and bounded `pnpm test:desktop-safe`.
- `pnpm typecheck` passed.
- Schema 26/26, Chinese copy 4/4, repository secret scan across 599 files,
  ticket contract 1/1, and `git diff --check` passed.
- `pnpm test:browser` was intentionally not executed because it is now the
  explicit browser-authorization boundary.
- No Electron, Chrome, Playwright, browser automation, or real provider was
  started.

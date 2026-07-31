# 13R — Make sidebar Project and Agent actions clickable

**Category:** bug
**Status:** in-progress
**Blocked by:** 13P — Fail closed on an uncertain MiniMax paid submission

**Found during:** user QA of the packaged macOS application

## Problem

The left sidebar rendered `当前项目` and `Agent` as static list text while the
adjacent `分集`, `素材库`, and `设置` entries were buttons. Users therefore
could not return from an auxiliary workspace to the current production stage
or open the Agent console through the visible sidebar affordances.

## Acceptance

- [x] `当前项目` is a keyboard-accessible button that returns to the current
      production stage through the existing draft-protection boundary.
- [x] The current production-stage entry exposes `aria-current="page"`.
- [x] `Agent` is a keyboard-accessible button that toggles the existing bottom
      Agent console instead of creating a separate workspace.
- [x] The Agent entry exposes the controlled console through `aria-controls`
      and reflects its state through `aria-expanded`.
- [x] A no-window React interaction test fails against both prior static list
      entries and passes after the minimal UI change.
- [x] The repackaged application is manually checked once for both sidebar
      actions without running provider or browser automation.
- [ ] The desktop-safe full suite completes before this ticket is marked
      `complete`.

## TDD evidence

- Public seam: the real `ProjectNavigation` React element tree and its visible
  buttons, using the same no-DOM interaction harness as existing renderer
  tests.
- Red 1: `pnpm vitest run
  src/renderer/project-navigation.interaction.test.ts` failed because no
  `当前项目` button existed (`missing button 当前项目`).
- Green 1: the same command passed 1/1 after the entry called the existing
  current-stage navigation callback.
- Red 2: the focused command passed the first case and failed the second
  because no `Agent` button existed (`missing button Agent`).
- Green 2: the focused command passed 2/2 after the entry toggled the existing
  controlled Agent console.
- Review red: Standards review rejected the first hand-built element resolver
  because it called function components and handlers without React DOM event
  dispatch, leaving the production navigation connection too easy to miswire.
- Review green: the regression now renders through React into a pure in-memory
  DOM, dispatches real button clicks, observes workspace/console state, and the
  production sidebar passes every destination through the single existing
  draft-protected `onNavigate(view)` boundary.

## Verification

- `env PATH=/private/tmp/node-v24.18.0-darwin-arm64/bin:/opt/homebrew/bin:/usr/bin:/bin
  pnpm vitest run src/renderer/project-navigation.interaction.test.ts`
  passed 1 file and 2 tests.
- `env PATH=/private/tmp/node-v24.18.0-darwin-arm64/bin:/opt/homebrew/bin:/usr/bin:/bin
  pnpm vitest run src/renderer/project-navigation.interaction.test.ts
  src/renderer/agent-console.test.ts
  src/renderer/app-project-compatibility.test.ts
  src/renderer/app-final-workspace-stage.test.ts` passed 4 files and 27 tests.
- `env PATH=/private/tmp/node-v24.18.0-darwin-arm64/bin:/opt/homebrew/bin:/usr/bin:/bin
  pnpm typecheck` passed.
- The reviewed in-memory DOM regression passed 1 file and 2 tests; the related
  Renderer set passed 4 files and 27 tests without Electron or Chromium.
- `env PATH=/private/tmp/node-v24.18.0-darwin-arm64/bin:/opt/homebrew/bin:/usr/bin:/bin
  pnpm vitest run tests/contracts/schema.test.ts
  tests/contracts/ticket-tracker.test.ts tests/contracts/copy.test.ts
  tests/contracts/renderer-copy-literals.test.ts` passed 4 files and 31 tests.
- The final combined no-window release check passed 7 files and 43 tests;
  `pnpm secret:scan` passed across 605 files and `git diff --check` passed.
- No Electron, Chrome, Playwright, browser automation, or provider workflow was
  started by these checks.
- On 2026-07-31, the user-authorized launch of the `release/8f8b9a0` DMG
  confirmed `当前项目` and `Agent` as working sidebar buttons and opened the
  existing Project before the separately authorized single Codex analysis.
  The sidebar check itself called no provider or browser automation. This
  ticket remains `in-progress` only because the desktop-safe full-suite gate is
  still open.

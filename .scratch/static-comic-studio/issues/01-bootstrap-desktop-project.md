# 01 — Bootstrap the desktop and create/open a portable Project

**Category:** enhancement
**Status:** complete
**Blocked by:** None — can start immediately

**What to build:** A runnable Electron desktop tracer bullet with the approved Chinese Codex-like shell. The user can create a Project, choose and lock 9:16 or 16:9, close the app, and reopen the same portable Project without a database.

- [x] A behavior test first proves a Project created through the Production Engine can be reopened with the same ID, ratio, and revision.
- [x] The macOS window shows Chinese welcome, create, and open states using the approved visual system.
- [x] Creating a Project writes a schema-valid package through an atomic operation.
- [x] Reopening after process restart restores the projected state.
- [x] Primary Aspect Ratio cannot be changed after creation.
- [x] Renderer has no direct Node or filesystem access.
- [x] Type checking, focused tests, and an Electron launch smoke test pass.

## Verification

Red evidence:

- `pnpm test -- tests/engine/project-create-open.test.ts` — failed because the Production Engine factory did not exist.
- `pnpm exec playwright test --config=playwright.electron.config.ts tests/e2e/launch.spec.ts` — launched the packaged app and failed on the missing `开始创作` heading.
- `pnpm exec playwright test --config=playwright.electron.config.ts tests/e2e/project-lifecycle.spec.ts` — failed because the create action remained disabled after valid input.
- `pnpm schema:check` — failed because delivery ticket IDs parsed as numbers instead of two-digit strings.
- Packaged QA at `1180 × 720` exposed the long save path shrinking “选择位置” to four wrapped lines; the new layout journey reproduced `flex-shrink: 1` before the fix.
- Standards review reproduced a permanently sealed recovery state, mutation timeout ambiguity, an unbounded ready/crash loop, and an event stream blocking the command FIFO.

Green gates:

- `pnpm test` — 7 files, 20 tests passed.
- `pnpm typecheck` — passed.
- `pnpm schema:check` — 3 tests passed.
- `pnpm copy:check` — 3 tests passed.
- `pnpm secret:scan` — passed across 209 files and the Git diff.
- `pnpm test:e2e` — packaged the arm64 macOS app; all 12 Electron journeys passed.
- `git diff --check` — passed.
- Standards review — passed with no blocking findings after the utility-process recovery and event-subscription hardening.
- Packaged visual QA — passed at `1180 × 720`; long-path create and Project recovery states have no overflow or clipped controls.

Environment note: the repository baseline is Node 24.18 LTS; verification ran on the available Node 25.1 runtime and emitted the expected engine warning. The packaged Electron app uses its bundled runtime.

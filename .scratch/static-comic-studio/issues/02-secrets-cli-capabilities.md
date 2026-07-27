# 02 — Configure encrypted secrets and discover CLI capabilities

**Category:** enhancement
**Status:** complete
**Blocked by:** 01 — Bootstrap the desktop and create/open a portable Project

**What to build:** A Chinese settings journey that stores API keys outside Projects, discovers Codex/Kimi/custom CLIs, displays available Agent, model, and Skill choices, and opens an interactive Agent console.

- [x] A behavior test first proves a configured sentinel secret cannot be found in any Project file, event, log, or exported snapshot.
- [x] MiniMax, Codex, Kimi, and custom secret slots can be configured, replaced, and removed.
- [x] The Renderer receives only configured/unconfigured status after secret submission.
- [x] Codex and Kimi executable discovery reports version and availability with actionable Chinese states.
- [x] Agent Profiles can bind CLI, provider-default or pinned model, and one or more discovered Skills.
- [x] Interactive CLI output streams into the Agent console and accepts input/cancel.
- [x] Raw CLI output is visually labeled as external output and is not treated as product copy.
- [x] Type checking, focused tests, secret scan, and desktop journey pass.

## Verification

Red evidence:

- The fresh packaged launch journey initially failed before creating a window because the main bundle pulled in `node-pty` and looked for `prebuilds/darwin-arm64/pty.node` relative to `.vite/build`.
- The bounded-file FIFO regression initially took 254 ms and required a rescue writer, proving a read-only open could block before fd validation.
- Standards review identified unbounded and ambiguous portable Profile/CLI registry inputs, unknown secret-slot misclassification, and a shutdown listener race before the corresponding regression tests and fixes.

Green gates:

- `pnpm test` — 26 files, 198 tests passed.
- `pnpm typecheck` — passed.
- `pnpm schema:check` — 8 tests passed.
- `pnpm copy:check` — 3 tests passed.
- `pnpm secret:scan` — passed across 260 files and the Git diff.
- `pnpm package:mac` — produced the fresh arm64 macOS application package.
- `pnpm exec playwright test --config=playwright.electron.config.ts --reporter=line` — all 16 packaged Electron journeys passed.
- `git diff --check` — passed.
- Native-boundary audit — the main bundle contains no `node-pty`; the Agent utility owns the native module and the packaged arm64 `spawn-helper` is executable.
- Fixed-point standards review — passed with no remaining P0, P1, P2, or P3 findings after the fd-first `O_NOFOLLOW | O_NONBLOCK` hardening.
- Process-lifecycle audit — no application, utility, PTY, or fixture child process remained after the packaged journeys.

Environment note: verification ran on the available Node 25.1 runtime and emitted the expected warning because the repository baseline is Node 24.18 LTS. The packaged Electron application uses its bundled runtime.

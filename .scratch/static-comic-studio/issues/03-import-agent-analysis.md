# 03 — Import and analyze one Source Script through an Agent Profile

**Category:** enhancement
**Status:** complete
**Blocked by:** 01 — Bootstrap the desktop and create/open a portable Project; 02 — Configure encrypted secrets and discover CLI capabilities

**What to build:** The user imports one UTF-8 Source Script and runs the configured Script Editor Agent. The application streams progress, validates structured output, preserves the source copy, excludes structural headings from speech, and shows editable narratable content and story boundaries.

- [x] A behavior test first proves the supplied sample's section headings are excluded while Hook, body, dialogue, and ending-hook content remain.
- [x] Imported files are copied into the Project and identified by content hash.
- [x] Codex batch execution supports JSONL events and schema-constrained output; the alternate runner satisfies the same contract.
- [x] The UI shows analysis progress, result, validation problems, and retry in Chinese.
- [x] A repeated unchanged analysis reuses the cached result without another Agent call.
- [x] A source edit marks analysis and downstream nodes stale.
- [x] Type checking, focused tests, and a fake-Agent Electron journey pass.

## Verification

- Red-green behavior coverage proves the supplied sample preserves Hook, body, dialogue, and ending-hook narration while structural headings remain silent.
- `pnpm test`: 45 test files and 542 tests passed.
- `pnpm typecheck`: passed.
- `pnpm schema:check`: 15 Schema fixtures passed.
- `pnpm copy:check`: 3 product-copy audits passed.
- `pnpm secret:scan`: 296 files passed.
- `pnpm package:mac`: the latest source tree packaged successfully for macOS arm64.
- `pnpm exec playwright test --config=playwright.electron.config.ts`: 17 packaged Electron journeys passed; the repaired crash-recovery synchronization also passed 10 consecutive runs.
- `git diff --check`: passed.
- Fixed-point spec and standards reviews found no remaining P0, P1, or high-confidence P2 findings.
- Environment note: Node 25.1.0 emits the expected engine warning because the repository declares `>=24.18.0 <25`; no gate failed.

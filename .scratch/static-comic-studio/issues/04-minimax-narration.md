# 04 — Generate, preview, and lock MiniMax narration

**Category:** enhancement
**Status:** complete
**Blocked by:** 03 — Import and analyze one Source Script through an Agent Profile

**What to build:** The user selects the default male or optional female MiniMax voice, configures pauses and characters per minute, previews narration, generates long-form audio with timestamps, and locks a Narration Master.

- [x] A behavior test first proves a locked Narration Master persists its checksum, actual duration, voice, and timing metadata and becomes downstream temporal authority.
- [x] Default settings are male voice, 320 characters per minute, and 0.1-second intra-sentence, inter-sentence, and paragraph pauses.
- [x] A predicted under-five-minute Source Script falls back to 300 characters per minute before generation.
- [x] MiniMax asynchronous task state survives application restart and downloads temporary output immediately after completion.
- [x] Preview, generate, cancel, retry, and lock actions use clear Chinese copy.
- [x] Remaining shortfall after 300 characters per minute becomes a non-blocking Manual Padding Gap.
- [x] Changing spoken text or voice after lock requires explicit confirmation and invalidates dependents.
- [x] Fixture tests pass; a credential-gated real MiniMax smoke test is documented and runnable.

## Verification

- Red-green coverage proves the locked Narration Master records its audio checksum, actual frame-rounded duration, model, voice, rate, pauses, and normalized timing metadata before becoming temporal authority.
- Fixed-point review first found and then closed the confirmed-settings/revision synchronization defect: settings now survive same-Project revision changes, never cross Projects, and a failed revision refresh enters a reload-only barrier.
- `pnpm test`: 77 test files and 825 tests passed; the credential-gated real MiniMax smoke remained skipped.
- The exact Ticket 04 Git index was exported without Ticket 06 and independently passed `pnpm typecheck`, 68 test files and 769 tests, 3 copy audits, 19 Schema tests, a 344-file secret scan, and macOS arm64 packaging.
- Ticket-focused independent reviews: 29 files and 323 tests passed; both specification and security reviews found no remaining P0, P1, or P2 findings.
- `pnpm typecheck`: passed.
- `pnpm schema:check`: 21 Schema tests passed.
- `pnpm copy:check`: 3 product-copy audits passed.
- `pnpm secret:scan`: 362 files passed.
- `pnpm package:mac`: produced the current macOS arm64 application package, including the Production Utility, Agent Utility, and MiniMax decoder worker.
- `pnpm exec playwright test --config=playwright.electron.config.ts`: all 17 packaged Electron journeys passed.
- Process audit after the packaged journeys found no Static Comic Studio, Production Utility, Agent Utility, or MiniMax decoder process left running.
- `git diff --check`: passed.
- The real MiniMax smoke is documented in `docs/PROVIDER_CONFIG.md`; it was not run because this environment has no authorized test key or explicit billable-call acknowledgement.
- Environment note: Node 25.1.0 emits the expected engine warning because the repository declares `>=24.18.0 <25`; no gate failed, and the packaged Electron application uses its bundled runtime.

# Next-session implementation goal

## Objective

Finish Ticket 13 and verify the complete packaged macOS product described by `.scratch/static-comic-studio/spec.md`. A user must be able to configure credentials, authenticate JiMeng in the app-owned visible Chrome profile, import one supplied Source Script, complete every production stage, and receive a playable MP4 plus Delivery Bundle.

## Start here

1. Read `AGENTS.md`, `CONTEXT.md`, all accepted ADRs, and the product specification.
2. Read `docs/delivery-dag.yaml` and find the first ticket whose blockers are complete.
3. Use the installed Matt Pocock Skill named by the role. Start implementation tickets with `$tdd`, then use `$implement` and `$code-review`.
4. Work one vertical ticket at a time. Do not build all infrastructure before user-visible behavior.
5. Keep the root integration branch green and commit each completed ticket separately.

## Current checkpoint

- Tickets 01–12 and 13A–13P are complete. They deliver the production path from portable Project creation through Project format v2, provider settings, Script Analysis, locked Narration Master, Timeline/SRT, Character Designs, BGM, Storyboard, dedicated-Chrome JiMeng generation, Candidate Gallery, 2K/30-fps render, restart recovery, and Delivery Bundle. Ticket 13Q makes ordinary test/watch commands browser-free and bounds the desktop-safe full run. Ticket 13R fixes the user-reported static `当前项目` and `Agent` sidebar labels. Ticket 13S adds a verified DMG primary delivery with a ZIP fallback. Ticket 13T restores the trusted Codex interpreter PATH in Finder/LaunchServices environments. Ticket 13U compiles a temporary strict Codex Provider Schema while retaining the portable Project Schema as authority. Ticket 13V records only an allowlisted, bounded local failure phase outside the portable Project. All six tickets remain `in-progress` for their explicitly listed manual and/or real-provider gates.
- Ticket 13 and its open release blockers 13Q–13V are the only legal delivery frontier. A rebuilt local DMG and ZIP, redacted automated evidence, and refreshed `/private/tmp/static-comic-studio-next-session-handoff.md` exist. The fixed Node 24.18.0, one-worker desktop-safe full-suite gate now passes; successful real Script Analysis, real MiniMax/JiMeng stages, final artifacts, and their hashes remain open.
- The current packaged Release source is `2bbe117`. The primary `release/2bbe117/静态漫工作台-0.1.0-arm64.dmg` is 123,054,164 bytes with SHA-256 `f6c41cd111ceb1dbcb839b3a87e8b008fb961049cc01301a7575757304539476`; the fallback ZIP is 123,853,886 bytes with SHA-256 `16d9b3a4886762832c16c2313fabe3e6a94d031c0513d1cfed8081a99e8f5b89`. Both contain the same 16,879,442-byte `app.asar`, SHA-256 `ed867281cc86b25c9a24bb73fe0af1d3cc47abf502dd362af3b0730931fcef2c`, including 13R, the 13T trusted PATH, the 13U `staticcomic-batch/v3` strict Schema compiler, and the 13V safe classified diagnostic boundary while excluding the E2E fixture. The 54,952-byte arm64 helper has SHA-256 `717ca8722b4fd03120a0411b4059523f6e1834b58b7fd04333bbc20a1cccda15`. Isolated `pnpm make:mac`, DMG verification/read-only mount, ZIP integrity, 18/18 arm64 checks, static ASAR checks, and a 1,072-file application/ASAR secret scan pass. This `2bbe117` package has not been launched and has made no provider call. The prior `8f8b9a0` package alone was launched from its read-only DMG; its `当前项目` and `Agent` actions worked. The last complete visible Electron E2E remains 21/21 at `e001d7c`; the prior manual journey is not a replacement full E2E claim. The DMG does not imply Developer ID signing or Apple notarization, and strict signature/Gatekeeper assessment fails as expected for this local build.
- On 2026-07-30, the user completed real JiMeng login in the app-owned Chrome Profile and an independent production-adapter restart reused that dedicated session at `ready` without submitting generation. The user also configured MiniMax inside an earlier release acceptance package and imported Source Scripts into two real Projects. Redacted durable metadata records four earlier failed Script Analysis runs across those Projects: one 600-second timeout followed by three `agent.batch_process_failed` outcomes. On 2026-07-31 the user authorized exactly one real Codex Script Analysis in the launched `8f8b9a0` package: Codex 0.146.0 with adapter `staticcomic-batch/v3` ran from `2026-07-31T05:43:23.814Z` through `2026-07-31T05:43:53.491Z`, advanced DAG attempts 3→4, and ended with generic `agent.batch_process_failed`; it was not retried. The selected Project's Narration node remains pending with attempts 0, and that journey made zero MiniMax, JiMeng, or browser-automation calls. A localhost/macOS-network-constrained local fictitious loopback completes the production flags and compiled strict Schema, but cannot establish the real provider failure's root cause. The redacted Project records do not retain raw stderr. Ticket 13 remains open for successful real Script Analysis and real MiniMax narration, expired-session recovery, one explicitly authorized JiMeng generation, final media and Delivery Bundle, and real artifact hashes documented in `docs/FINAL_ACCEPTANCE.md`.
- JiMeng authentication is mandatory in the real user flow. Open or focus the application-owned Chrome Profile, require manual login, persist that dedicated session locally, and never transfer cookies from the Codex in-app browser or another browser profile.
- Version-one production Agent roles accept only a canonical Codex Installation that the application has just probe-qualified and granted `production_batch_v1`. Kimi and custom CLIs remain available in the interactive Agent console; a portable Project cannot grant production eligibility.
- The 13L production-admission source is committed at `5f20ba6`. Its no-browser suite, with the JiMeng browser adapter deliberately excluded, passed 1,897 tests with one skipped; type, copy, Schema, secret, and diff gates were green.
- Package hardening is committed at `778a00b` and `20e2a61`. The current arm64 package uses Simplified-Chinese permission descriptions, disables arbitrary transport loads, retains only the matching Darwin `node-pty` prebuild, and excludes the bundled Windows winpty/conpty trees.
- The uncertain MiniMax submission boundary is committed at `debbffc`, with final review fixes at `5cd4cfb`. The cross-layer focused suite passed 12 files/213 tests, and the review-fix suite passed 7 files/119 tests. On 2026-07-30, a final full run against `5cd4cfb` explicitly excluded the JiMeng browser adapter and used `maxWorkers=1`, but severe host-scheduling distortion produced six timeout/timing failures and was intentionally stopped. The same four affected files then passed a focused single-worker rerun at 4/4 files and 136/136 tests in 125.70 seconds. The current `2bbe117` source then completed the fixed Node 24.18.0 one-worker desktop-safe full run: 181/182 files and 1990/1991 tests passed in 341.25 seconds, with only the explicitly excluded browser adapter skipped. The classified 13V suite passed 5 files/90 tests and its native helper suite passed 1 file/17 tests. Type checking passes, the repository secret scan passes across 612 files, the current application/ASAR secret scan passes across 1,072 files, and diff checks pass. Final 13V Spec, Standards, and security/crash confirmations report zero findings. Do not repeat the full suite without new source changes or explicit user scheduling.
- Ticket 13Q makes `pnpm test` and `pnpm test:watch` exclude the JiMeng Browser Adapter by default. Use the 30-minute, single-worker, owned-process-group `pnpm test:desktop-safe` only for an explicitly scheduled full no-browser run; `pnpm test:browser` is opt-in and still requires fresh approval.
- Ticket 13S makes the DMG the primary human handoff and keeps the ZIP as a fallback. Do not describe either artifact as Developer ID signed or Apple-notarized.
- Do not launch Electron, browser automation, visible Chrome, or a real provider operation without fresh explicit user approval. No-window/no-browser tests, read-only audits, integrity checks, and background packaging remain allowed.

## Required first command sequence

```text
git status --short
git log --oneline --decorate -20
read AGENTS.md and CONTEXT.md
open .scratch/static-comic-studio/issues/13-package-real-provider-acceptance.md
invoke the TDD skill
```

## Release definition

- macOS app launches from source and from a local package without Developer ID signing or Apple notarization.
- Product-facing UI copy is Simplified Chinese in the approved Apple-like style.
- API keys are configurable and absent from Projects, logs, tickets, and commits.
- Codex CLI and Kimi CLI can be discovered and used interactively; a production stage can bind Agent + model + Skills only through an application-qualified Codex Installation.
- MiniMax produces and locks narration.
- Dedicated Chrome produces or reaches a clearly actionable human-verification state in JiMeng.
- Candidate images are retained and candidate one is selected by default.
- BGM, SRT, four simulated camera motions, 2K/30fps render, and Delivery Bundle are functional.
- The full test suite, copy audit, schema validation, secret scan, and packaged smoke journey pass.

## Do not redo

- Do not re-interview the user about settled requirements.
- Do not replace Electron with SwiftUI.
- Do not add a database.
- Do not add AI candidate ranking, supporting-character reference systems, multi-voice acting, or automatic script expansion.
- Do not make Codex app-server an architectural dependency.
- Do not rebuild Tickets 01–12 or 13A–13P unless a regression test proves a released behavior is broken. Continue only the open 13Q–13V gates and parent Ticket 13 gates.

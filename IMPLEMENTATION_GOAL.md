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

- Tickets 01–12 and 13A–13P are complete. They deliver the production path from portable Project creation through Project format v2, provider settings, Script Analysis, locked Narration Master, Timeline/SRT, Character Designs, BGM, Storyboard, dedicated-Chrome JiMeng generation, Candidate Gallery, 2K/30-fps render, restart recovery, and Delivery Bundle. Ticket 13Q makes ordinary test/watch commands browser-free and bounds the desktop-safe full run. Ticket 13R fixes the user-reported static `当前项目` and `Agent` sidebar labels. Ticket 13S adds a verified DMG primary delivery with a ZIP fallback. Ticket 13T restores the trusted Codex interpreter PATH in Finder/LaunchServices environments. Ticket 13U compiles a temporary strict Codex Provider Schema while retaining the portable Project Schema as authority. All five tickets remain `in-progress` for their explicitly listed manual, real-provider, and/or shared full-suite gates.
- Ticket 13 and its open release blockers 13Q–13U are the only legal delivery frontier. A rebuilt unsigned DMG and ZIP, redacted automated evidence, and refreshed `/private/tmp/static-comic-studio-next-session-handoff.md` exist. The final single-worker desktop-safe full-suite gate remains unmet after an intentionally aborted host-distorted run; successful real Script Analysis, real MiniMax/JiMeng stages, final artifacts, and their hashes remain open.
- The current packaged Release source is `8f8b9a0`. The primary `release/8f8b9a0/静态漫工作台-0.1.0-arm64.dmg` is 123,044,748 bytes with SHA-256 `8b2ebac3998c5f27fe2f89a1dd0800b31f29c57a50e51a6bd8eaf44e40830595`; the fallback ZIP is 123,848,823 bytes with SHA-256 `67593df636e7e850fd1d9284b459fdaac0f57e90136025196fc24da6fda53316`. Both contain the same 16,872,080-byte `app.asar`, SHA-256 `93147fbc65f9bb9b90e4c612cc7c4820a6095b8e30a2194d5dd7d614609dc6b9`, including 13R, the 13T trusted PATH, and the 13U `staticcomic-batch/v3` strict Schema compiler while excluding the E2E fixture. Isolated `pnpm make:mac`, DMG verification/read-only mount, ZIP integrity, arm64 checks, static ASAR checks, and a 1,067-file package/ASAR secret scan pass. On 2026-07-31 the package was launched once from the read-only DMG, and the real Project's `当前项目` and `Agent` sidebar actions worked. The last complete visible Electron E2E remains 21/21 at `e001d7c`; this one manual journey is not a replacement full E2E claim. The DMG does not imply Developer ID signing or Apple notarization, and strict signature/Gatekeeper assessment fails as expected for this local build.
- On 2026-07-30, the user completed real JiMeng login in the app-owned Chrome Profile and an independent production-adapter restart reused that dedicated session at `ready` without submitting generation. The user also configured MiniMax inside an earlier release acceptance package and imported Source Scripts into two real Projects. Redacted durable metadata records four earlier failed Script Analysis runs across those Projects: one 600-second timeout followed by three `agent.batch_process_failed` outcomes. On 2026-07-31 the user authorized exactly one real Codex Script Analysis in the launched `8f8b9a0` package: Codex 0.146.0 with adapter `staticcomic-batch/v3` ran from `2026-07-31T05:43:23.814Z` through `2026-07-31T05:43:53.491Z`, advanced DAG attempts 3→4, and ended with generic `agent.batch_process_failed`; it was not retried. The selected Project's Narration node remains pending with attempts 0, and that journey made zero MiniMax, JiMeng, or browser-automation calls. A localhost/macOS-network-constrained local fictitious loopback completes the production flags and compiled strict Schema, but cannot establish the real provider failure's root cause. The redacted Project records do not retain raw stderr. Ticket 13 remains open for successful real Script Analysis and real MiniMax narration, expired-session recovery, one explicitly authorized JiMeng generation, final media and Delivery Bundle, and real artifact hashes documented in `docs/FINAL_ACCEPTANCE.md`.
- JiMeng authentication is mandatory in the real user flow. Open or focus the application-owned Chrome Profile, require manual login, persist that dedicated session locally, and never transfer cookies from the Codex in-app browser or another browser profile.
- Version-one production Agent roles accept only a canonical Codex Installation that the application has just probe-qualified and granted `production_batch_v1`. Kimi and custom CLIs remain available in the interactive Agent console; a portable Project cannot grant production eligibility.
- The 13L production-admission source is committed at `5f20ba6`. Its no-browser suite, with the JiMeng browser adapter deliberately excluded, passed 1,897 tests with one skipped; type, copy, Schema, secret, and diff gates were green.
- Package hardening is committed at `778a00b` and `20e2a61`. The current arm64 package uses Simplified-Chinese permission descriptions, disables arbitrary transport loads, retains only the matching Darwin `node-pty` prebuild, and excludes the bundled Windows winpty/conpty trees.
- The uncertain MiniMax submission boundary is committed at `debbffc`, with final review fixes at `5cd4cfb`. The cross-layer focused suite passed 12 files/213 tests, and the review-fix suite passed 7 files/119 tests. On 2026-07-30, a final full run against `5cd4cfb` explicitly excluded the JiMeng browser adapter and used `maxWorkers=1`, but severe host-scheduling distortion produced six timeout/timing failures: three BGM cases, one Agent Profile symlink case, one CLI hanging-probe case, and one Storyboard checkpoint case. The Storyboard case alone took about 939 seconds and its file about 1,008 seconds, so the full run was intentionally aborted to stop consuming the user's machine; it is neither green nor complete. The same four affected files then passed a focused single-worker rerun at 4/4 files and 136/136 tests in 125.70 seconds, with no Vitest or test-runner process left behind. The later 13T suite passed 3 files/53 tests; the 13U suite passed 7 files/149 tests. Type checking passes, the repository secret scan passes across 607 files, package/ASAR secret scan passes across 1,067 files, and diff checks pass. The full-suite gate remains unmet and must be scheduled explicitly on a stable idle host; do not repeat it automatically or indefinitely.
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

- macOS app launches from source and from an unsigned local package.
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
- Do not rebuild Tickets 01–12 or 13A–13P unless a regression test proves a released behavior is broken. Continue only the open 13Q–13U gates and parent Ticket 13 gates.

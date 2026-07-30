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

- Tickets 01–12 and 13A–13Q are complete. They deliver the production path from portable Project creation through Project format v2, provider settings, Script Analysis, locked Narration Master, Timeline/SRT, Character Designs, BGM, Storyboard, dedicated-Chrome JiMeng generation, Candidate Gallery, 2K/30-fps render, restart recovery, and Delivery Bundle. The final audit also removes Windows-only `node-pty` payloads from the macOS package, fails closed when a paid MiniMax submission may have been accepted without a durable task checkpoint, and makes ordinary test/watch commands browser-free by default.
- Ticket 13 is the only legal delivery frontier. Packaged full-DAG acceptance, the unsigned macOS ZIP, redacted automated evidence, and the regenerated `/private/tmp/static-comic-studio-next-session-handoff.md` exist; the handoff is rooted in documentation baseline `8cd72fa`. The final single-worker desktop-safe full-suite gate remains unmet after an intentionally aborted host-distorted run, and the explicitly authorized real-provider journey with resulting artifact hashes remains open.
- The current Release source is `5cd4cfb`; its unsigned macOS ZIP is 123,849,411 bytes with SHA-256 `ff9b8b80bc2f5d2007c4ee856ffbaf17482b0bcb68d08f122475f7b460b15e1e`. Its `app.asar` is 16,866,777 bytes with SHA-256 `be7c8401edd7173ed9b1da3d31d6c10c03c99c21c4cdfd40cf7a49084fe8b38e`. This Release was built in the background and was not launched. The last complete visible Electron E2E passed 21/21 at `e001d7c`; after the user required the focus-stealing window cycle to stop, later changes are verified only with no-window tests, static review, ZIP integrity, and background packaging.
- On 2026-07-30, the user completed real JiMeng login in the app-owned Chrome Profile and an independent production-adapter restart reused that dedicated session at `ready` without submitting generation. The user also configured MiniMax inside the earlier release acceptance package—not the never-launched current `5cd4cfb` package—and imported the supplied Source Script into a real Project. After explicit cost approval, the only Codex Script Analysis attempt reached the Profile's 600-second timeout and failed without retry; MiniMax was not started. Ticket 13 remains open for successful real Script Analysis and MiniMax narration, expired-session recovery, one explicitly authorized JiMeng generation, and real artifact hashes documented in `docs/FINAL_ACCEPTANCE.md`.
- JiMeng authentication is mandatory in the real user flow. Open or focus the application-owned Chrome Profile, require manual login, persist that dedicated session locally, and never transfer cookies from the Codex in-app browser or another browser profile.
- Version-one production Agent roles accept only a canonical Codex Installation that the application has just probe-qualified and granted `production_batch_v1`. Kimi and custom CLIs remain available in the interactive Agent console; a portable Project cannot grant production eligibility.
- The 13L production-admission source is committed at `5f20ba6`. Its no-browser suite, with the JiMeng browser adapter deliberately excluded, passed 1,897 tests with one skipped; type, copy, Schema, secret, and diff gates were green.
- Package hardening is committed at `778a00b` and `20e2a61`. The current arm64 package uses Simplified-Chinese permission descriptions, disables arbitrary transport loads, retains only the matching Darwin `node-pty` prebuild, and excludes the bundled Windows winpty/conpty trees.
- The uncertain MiniMax submission boundary is committed at `debbffc`, with final review fixes at `5cd4cfb`. The cross-layer focused suite passed 12 files/213 tests, and the review-fix suite passed 7 files/119 tests. On 2026-07-30, a final full run against `5cd4cfb` explicitly excluded the JiMeng browser adapter and used `maxWorkers=1`, but severe host-scheduling distortion produced six timeout/timing failures: three BGM cases, one Agent Profile symlink case, one CLI hanging-probe case, and one Storyboard checkpoint case. The Storyboard case alone took about 939 seconds and its file about 1,008 seconds, so the full run was intentionally aborted to stop consuming the user's machine; it is neither green nor complete. The same four affected files then passed a focused single-worker rerun at 4/4 files and 136/136 tests in 125.70 seconds, with no Vitest or test-runner process left behind. The current static gates were rerun and pass: type checking, Schema 26/26, Chinese copy 4/4, repository secret scan across 597 files, ticket tracker 1/1, and diff checks. The full-suite gate remains unmet and must be scheduled explicitly on a stable idle host; do not repeat it automatically or indefinitely.
- Ticket 13Q makes `pnpm test` and `pnpm test:watch` exclude the JiMeng Browser Adapter by default. Use the bounded `pnpm test:desktop-safe` for an explicitly scheduled full no-browser run; `pnpm test:browser` is opt-in and still requires fresh approval.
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
- Do not rebuild Tickets 01–12 or 13A–13Q unless a regression test proves a released behavior is broken.

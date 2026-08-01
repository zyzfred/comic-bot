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

- `217c955` is the current packaged Release source. Its read-only DMG completed exactly one user-authorized real Codex Script Analysis for the current Source Script: `succeeded`, attempt `1`, no retry link, adapter `staticcomic-batch/v7`, and a valid `script-analysis/v2` result. The visible Source Script status is complete. MiniMax, JiMeng, and browser automation were not started. The DMG is 123,055,077 bytes / SHA-256 `613a02693a990849c09e47f8315dec09cc75b0f37fc58d53c48527f02c70a273`; the ZIP is 123,857,807 bytes / SHA-256 `bfbabb4d2d82e9ef997654ccd1e5014dc4f3a08f4fd3677cbd7ae5b8fba37b3b`; their `app.asar` is 16,885,849 bytes / SHA-256 `72ecbbd73bbfc1bb8d5d0d1161f657279799a4a95eff608e450362bf17c93c33`. Static package verification passed. The DMG does not imply Developer ID signing or Apple notarization.
- Tickets 01–12 and 13A–13P are complete. They deliver the production path from portable Project creation through Project format v2, provider settings, Script Analysis, locked Narration Master, Timeline/SRT, Character Designs, BGM, Storyboard, dedicated-Chrome JiMeng generation, Candidate Gallery, 2K/30-fps render, restart recovery, and Delivery Bundle. Ticket 13Q makes ordinary test/watch commands browser-free and bounds the desktop-safe full run. Ticket 13R fixes the user-reported static `当前项目` and `Agent` sidebar labels. Ticket 13S adds a verified DMG primary delivery with a ZIP fallback. Ticket 13T restores the trusted Codex interpreter PATH in Finder/LaunchServices environments. Ticket 13U compiles a temporary strict Codex Provider Schema while retaining the portable Project Schema as authority. Ticket 13V records only an allowlisted, bounded local failure phase outside the portable Project. Ticket 13W is complete: `v7` narrows the exact shipped Script Analysis Provider contract to model judgment fields and locally derives portable structural fields. Tickets 13Q–13V and parent Ticket 13 retain their separately listed manual and/or real-provider gates.
- Ticket 13 and its still-open release blockers 13Q–13V are the legal delivery frontier. A rebuilt local DMG and ZIP, redacted automated evidence, and refreshed `/private/tmp/static-comic-studio-next-session-handoff.md` exist. The one-worker desktop-safe full-suite gate passes; MiniMax/JiMeng stages, final artifacts, and their hashes remain open.
- `e4d407f` is a historical failed candidate, not the current packaged Release. The primary `release/e4d407f/静态漫工作台-0.1.0-arm64.dmg` is 123,054,092 bytes with SHA-256 `311706795b8af101916fb55fda35675a368045a4d4a939f14ed5c3b1922a8afd`; the fallback ZIP is 123,853,098 bytes with SHA-256 `dfae8c32700d265dac23a54b49face1f6c60bb5770d60d7ce44d3ce6272db351`. Both contain the same 16,879,540-byte `app.asar`, SHA-256 `6edc83a8df582a6a955e8575f5f85355b102cb32d37cc09c6e8516773399d71c`, including the earlier 13W Provider-only type-constraint projection. Static package verification passed, but its one authorized real Script Analysis failed without retry and did not call MiniMax, JiMeng, or browser automation. The prior `8f8b9a0` package alone previously verified the visible `当前项目` and `Agent` actions. The last complete visible Electron E2E remains 21/21 at `e001d7c`; the prior manual journey is not a replacement full E2E claim.
- On 2026-07-30, the user completed real JiMeng login in the app-owned Chrome Profile and an independent production-adapter restart reused that dedicated session at `ready` without submitting generation. The user also configured MiniMax inside an earlier release acceptance package and imported Source Scripts into two real Projects. Redacted durable metadata records four earlier failed Script Analysis runs across those Projects: one 600-second timeout followed by three `agent.batch_process_failed` outcomes. On 2026-07-31 the user authorized exactly one real Codex Script Analysis in the launched `8f8b9a0` package; it ended with generic `agent.batch_process_failed` and was not retried. Later, the user authorized exactly one Script Analysis in the launched `2bbe117` candidate; Codex 0.146.0 started, reached `turn_failed`, and returned the fixed `configuration` classification. On 2026-08-01 the same redacted category repeated once in `e4d407f`. A no-source local CLI health check separately confirmed credentials, configuration, and provider reachability, so a missing Codex key is not the leading hypothesis; the later `217c955` / `v7` run then succeeded by sending only narrative judgment fields and locally deriving the previously unstable structural values. A later metadata projection was rejected and reverted because it could change relative-reference semantics. The selected Project's Narration node remains pending with attempts 0. The redacted Project records do not retain raw stderr. Ticket 13 remains open for real MiniMax narration, expired-session recovery, one explicitly authorized JiMeng generation, final media and Delivery Bundle, and real artifact hashes documented in `docs/FINAL_ACCEPTANCE.md`.
- JiMeng authentication is mandatory in the real user flow. Open or focus the application-owned Chrome Profile, require manual login, persist that dedicated session locally, and never transfer cookies from the Codex in-app browser or another browser profile.
- Version-one production Agent roles accept only a canonical Codex Installation that the application has just probe-qualified and granted `production_batch_v1`. Kimi and custom CLIs remain available in the interactive Agent console; a portable Project cannot grant production eligibility.
- The 13L production-admission source is committed at `5f20ba6`. Its no-browser suite, with the JiMeng browser adapter deliberately excluded, passed 1,897 tests with one skipped; type, copy, Schema, secret, and diff gates were green.
- Package hardening is committed at `778a00b` and `20e2a61`. The current arm64 package uses Simplified-Chinese permission descriptions, disables arbitrary transport loads, retains only the matching Darwin `node-pty` prebuild, and excludes the bundled Windows winpty/conpty trees.
- The uncertain MiniMax submission boundary is committed at `debbffc`, with final review fixes at `5cd4cfb`. Historical 13P and 13V focused suites remain green. The latest local `pnpm test:desktop-safe` passed 181/182 files and 2,004/2,005 tests, with only the deliberately excluded JiMeng browser adapter skipped, but used Node 24.14 while the package declares Node 24.18.0 minimum; it is evidence, not release-toolchain replacement. `pnpm typecheck` passes and the repository secret scan covers 613 files. The 2026-08-01 two-axis review rejected the unproven Schema-metadata projection; `217c955` now supplies real-provider success evidence for the narrower v7 contract. Do not repeat the full suite without new source changes or explicit user scheduling.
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
- Do not rebuild Tickets 01–12 or 13A–13P unless a regression test proves a released behavior is broken. Continue only the open 13Q–13W gates and parent Ticket 13 gates.

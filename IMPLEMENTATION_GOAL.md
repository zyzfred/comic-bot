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

- Tickets 01–12 and 13A–13N are complete. They deliver the production path from portable Project creation through Project format v2, provider settings, Script Analysis, locked Narration Master, Timeline/SRT, Character Designs, BGM, Storyboard, dedicated-Chrome JiMeng generation, Candidate Gallery, 2K/30-fps render, restart recovery, and Delivery Bundle, including every release defect found during final acceptance.
- Ticket 13 is the only legal delivery frontier. Packaged full-DAG acceptance, automated release gates, the unsigned macOS ZIP, redacted automated evidence, and final local handoff are complete. Its remaining work is only the explicitly authorized real-provider journey and the resulting artifact hashes.
- The current Release source is `778a00b`; its unsigned macOS ZIP SHA-256 is `c012a90ecc3a3916b6b83963462eb83d3fcb666cac2d720459540911630b3a76`. The last complete visible Electron E2E passed 21/21 at `e001d7c`; after the user required the focus-stealing window cycle to stop, later changes are verified only with headless tests, static review, ZIP integrity, and background packaging.
- On 2026-07-30, the user completed real JiMeng login in the app-owned Chrome Profile and an independent production-adapter restart reused that dedicated session at `ready` without submitting generation. The user also configured MiniMax inside the release app and imported the supplied Source Script into a real Project. After explicit cost approval, the only Codex Script Analysis attempt reached the Profile's 600-second timeout and failed without retry; MiniMax was not started. Ticket 13 remains open for successful real Script Analysis and MiniMax narration, expired-session recovery, one explicitly authorized JiMeng generation, and real artifact hashes documented in `docs/FINAL_ACCEPTANCE.md`.
- JiMeng authentication is mandatory in the real user flow. Open or focus the application-owned Chrome Profile, require manual login, persist that dedicated session locally, and never transfer cookies from the Codex in-app browser or another browser profile.
- Version-one production Agent roles accept only a canonical Codex Installation that the application has just probe-qualified and granted `production_batch_v1`. Kimi and custom CLIs remain available in the interactive Agent console; a portable Project cannot grant production eligibility.
- The 13L production-admission source is committed at `5f20ba6`. Its headless suite, with the JiMeng browser adapter deliberately excluded, passes 1,897 tests with one skipped; type, copy, Schema, secret, and diff gates are green.
- The final 13N package-hardening source is committed at `778a00b`. Its desktop-safe suite passes 1,899 tests with one skipped. The resulting `Info.plist` uses Simplified-Chinese permission descriptions and disables arbitrary transport loads; the arm64 package retains only the matching `node-pty` prebuild.
- Do not launch Electron, browser automation, visible Chrome, or a real provider operation without fresh explicit user approval. Headless tests, read-only audits, integrity checks, and background packaging remain allowed.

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
- Do not rebuild Tickets 01–12 or 13A–13N unless a regression test proves a released behavior is broken.

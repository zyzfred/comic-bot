# Next-session implementation goal

## Objective

Build and verify the complete macOS functional prototype described by `.scratch/static-comic-studio/spec.md`. A user must be able to configure credentials, import one supplied Source Script, complete every production stage, and receive a playable MP4 plus Delivery Bundle.

## Start here

1. Read `AGENTS.md`, `CONTEXT.md`, all accepted ADRs, and the product specification.
2. Read `docs/delivery-dag.yaml` and find the first ticket whose blockers are complete.
3. Use the installed Matt Pocock Skill named by the role. Start implementation tickets with `$tdd`, then use `$implement` and `$code-review`.
4. Work one vertical ticket at a time. Do not build all infrastructure before user-visible behavior.
5. Keep the root integration branch green and commit each completed ticket separately.

## Current checkpoint

- Tickets 01–03 are complete: the packaged Electron app creates and reopens a portable Project, protects local settings, discovers CLI capabilities, imports immutable Source revisions, and completes validated Script Analysis through the batch boundary.
- The current legal delivery frontiers are Ticket 04 (MiniMax narration) and Ticket 06 (Character Designs). Keep each ticket on its own red-green cycle and commit.

## Required first command sequence

```text
git status
git log --oneline --decorate -10
read AGENTS.md and CONTEXT.md
open .scratch/static-comic-studio/issues/04-minimax-narration.md
invoke the TDD skill
```

## Release definition

- macOS app launches from source and from an unsigned local package.
- Product-facing UI copy is Simplified Chinese in the approved Apple-like style.
- API keys are configurable and absent from Projects, logs, tickets, and commits.
- Codex CLI and Kimi CLI can be discovered; a stage can bind Agent + model + Skills.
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
- Do not rebuild Tickets 01–03 unless a regression test proves a released behavior is broken.

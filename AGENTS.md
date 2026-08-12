# Static Comic Studio agent guidance

## Product constraints

- This is a local-first macOS desktop application for producing narrated static-comic videos.
- Do not introduce an application database. Persist project state as portable, versioned files.
- A locked narration audio file is the temporal authority. `timeline.json` is the structured production authority. SRT and rendered media are derived artifacts.
- Source script files remain independent. An episode must be at least five minutes; when needed, narration falls back to 300 Chinese characters per minute and any remaining gap is reported for manual editing.
- One project has exactly one primary aspect ratio.
- Never write API keys, cookies, access tokens, or passwords into a project package, logs, fixtures, tickets, or commits.
- All product-facing interface copy must be Simplified Chinese in an Apple-like voice. Code, tests, commit messages, and raw provider/CLI output may use any language.

## Engineering workflow

- Work from the frontier of `.scratch/static-comic-studio/issues/`: only start a ticket whose blockers are complete.
- Use Matt Pocock's skills in this sequence where applicable: `to-spec` / `to-tickets` → `prototype` → `tdd` → `implement` → `diagnosing-bugs` → `code-review` → `qa` → `handoff`.
- Use TDD as vertical tracer bullets: one externally observable failing test, the minimum implementation to pass, then refactor while green.
- Prefer integration tests through the highest stable interface. Do not test private functions or mock internal collaborators.
- Keep provider-specific behavior behind adapters. The UI and production domain must not depend on Codex, Kimi, MiniMax, Chrome selectors, or FFmpeg command details.
- Never render a raw exception as product copy. Map problems to concise Chinese: what happened, what the user can do next, and a short action label.
- Run type checking and the focused test after every red-green cycle. Run the full suite before handing off.
- Commit completed tickets separately so code review has a fixed comparison point.
- Before starting version development, run `pnpm release:check-base`; HEAD must contain the
  repository's highest SemVer release Tag. The one-time first-Tag bootstrap is documented in
  `docs/RELEASE_PROCESS.md`.
- Every released package version must have an immutable annotated `v<package version>` Tag on
  its exact release commit. Verify it with `pnpm release:check-tag`; never move or reuse a
  release Tag.

## Agent skills

### Issue tracker

Issues are local Markdown tickets under `.scratch/static-comic-studio/issues/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the canonical local status vocabulary. See `docs/agents/triage-labels.md`.

### Domain docs

This is a single-context repository. Read `CONTEXT.md` and the ADRs under `docs/adr/`. See `docs/agents/domain.md`.

## Design and implementation sources

- Product specification: `.scratch/static-comic-studio/spec.md`
- Delivery DAG: `docs/delivery-dag.yaml`
- Architecture: `docs/TECHNICAL_ARCHITECTURE.md`
- Data contracts: `docs/DATA_CONTRACTS.md` and `docs/schemas/`
- UI specification: `docs/UI_SPEC.md`
- Throwaway visual prototype: `prototypes/codex-ui/`
- Next-session entry point: `IMPLEMENTATION_GOAL.md`

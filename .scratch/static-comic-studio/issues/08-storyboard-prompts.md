# 08 — Generate timed Storyboard Shots and JiMeng prompts

**Category:** enhancement
**Status:** complete
**Blocked by:** 05 — Finalize Episodes and compile Timeline plus SRT; 06 — Extract protagonists and manage Character Designs; 07 — Select BGM and build a narration-led rough mix

**What to build:** The Storyboard Director and Prompt Writer Agents create frame-locked visual shots from narration, subtitles, Beat Map, Character Designs, and Text Identities. Every shot receives an allowed source ratio and one simulated camera motion.

- [x] A behavior test first proves generated shots cover the full visual Timeline without gaps and each has exactly one allowed motion.
- [x] Typical shots target three to five seconds while allowing shorter action and longer story-complete beats.
- [x] Prompts include only relevant protagonist state references and stable Text Identities.
- [x] Source ratios are constrained by the Primary Aspect Ratio and crop-safe motion needs.
- [x] JiMeng model can inherit the Project default or be overridden per shot.
- [x] The Chinese storyboard view supports list, grid, timeline, edit, retry, and optional approval.
- [x] Unchanged Timeline/Beat Map/Character inputs reuse cached Agent results.
- [x] Coverage, schema, and deterministic invalidation tests pass.

## Verification

Red evidence:

- The first Storyboard behavior tests rejected missing coverage and missing or multiple camera motions; later tracer bullets covered shot duration guidance, protagonist/Text Identity scoping, crop-safe ratios, Project/per-shot JiMeng models, cache reuse, retry, and optional approval.
- Authority tests first exposed Prompt/Storyboard conflation, stale-input publication, concurrent revision mixing, failed compound manifest/DAG rollback, post-commit uncertainty, and unsafe direct DAG reads.
- Contract and IPC tests first accepted coverage gaps, invalid crop and motion geometry, unknown Episodes, leading-dot Shot IDs, and Prompt states that leaked non-ready content.
- Renderer tests first exposed unsaved-draft loss, incomplete list/grid/timeline parity, misleading retry actions, model changes that invalidated too much work, and Ajv runtime compilation blocked by the packaged app's strict CSP.
- Packaged lifecycle QA first found an outdated E2E heading contract after the real Storyboard workspace replaced its placeholder; the explicit stage-to-workspace-title mapping now preserves both `分镜` navigation and `设计分镜` page semantics.

Green gates:

- Ticket-focused integration and review suite — 14 files and 229 tests passed across Storyboard/Prompt generation, Project/DAG storage, contracts, Main IPC, and Renderer behavior.
- Full Vitest suite — 110 files passed and 1 intentionally skipped; 1,349 tests passed and 1 intentionally skipped.
- TypeScript project build — passed with Node 24.18.0.
- Schema audit — 24 tests passed.
- Chinese product-copy audit — 3 files and 12 tests passed.
- Secret audit — passed across 14,326 files.
- Packaged Electron QA — rebuilt the macOS arm64 application and all 18 journeys passed.
- `git diff --check 0f144f1 --` — passed.
- Two independent Ticket reviews and the final atomic-publication regression review reported 0 P1 / 0 P2 findings.

The immutable Storyboard and Prompt manifests remain separate authorities. `timeline.json` continues to own production timing, while P100/P105/P110 DAG checkpoints bind generation and compilation to exact Timeline, Beat Map, Character Design, profile, model, and artifact hashes.

Compound Project-manifest and DAG publication blocks reads during the publication window. A failure before `project.json` rename preserves the original operation error; any post-commit result that cannot be proven safe fails closed with `project.recovery_required` and converges after close/reopen.

The Simplified Chinese Storyboard workspace provides shared selection across list, grid, and Timeline views, exact frame-boundary editing, relevant identity references, crop-safe motion, Project/per-shot model selection, retry, manual approval, and bounded recovery actions. Geometry validation lives in a pure shared module so the production Renderer remains compatible with its strict CSP.

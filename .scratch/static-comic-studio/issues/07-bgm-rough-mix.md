# 07 — Select BGM and build a narration-led rough mix

**Category:** enhancement
**Status:** complete
**Blocked by:** 05 — Finalize Episodes and compile Timeline plus SRT

**What to build:** The user imports or references a local BGM library, auditions one or more tracks, analyzes their beats and energy, and generates a rough mix that ducks under narration without changing narration timing.

- [x] A behavior test first proves narration frames remain unchanged after beat alignment and rough mixing.
- [x] The user can audition, order, trim, and remove multiple tracks per Episode.
- [x] Local analysis produces schema-valid BPM, beat/downbeat positions, energy sections, and loudness.
- [x] Rough mix performs trim/loop, crossfade, and narration ducking.
- [x] Visual snap tolerance is bounded and stored in the Beat Map.
- [x] Missing analysis tools produce an actionable Chinese setup state.
- [x] Deterministic audio fixtures and output metadata tests pass.

## Verification

Red evidence:

- The first behavior test proved beat alignment and rough-mix generation could not mutate locked narration frames; later tests covered trim, loop, crossfade, ducking, snap tolerance, and deterministic 48 kHz stereo output.
- Contract and persistence tests first rejected neither malformed Beat Maps nor stale Project/Timeline revisions, and exposed Episode deletion, reopen, damaged-artifact, root-replacement, and concurrent-writer recovery gaps.
- Resource tests first reproduced multi-billion clip-sample work from UI-valid plans, oversized WAV metadata, unbounded staged files, and whole-file reads before CPU and byte budgets were checked.
- Main/Utility/Renderer tests first exposed cross-Project media grants, late-response replacement, conflict-state controls that looked actionable but no-op'd, and P80/P90 state changes that did not refresh the workspace.
- Packaged Renderer QA first found Ajv runtime compilation violating the production CSP; packaged Electron QA then isolated macOS reopen-window state blocking native `app.whenReady()` after force-killed test runs.

Green gates:

- Ticket-focused integration and review suite — 5 files, 115 tests passed across audio analysis/mixing, Project persistence, Utility/Main boundaries, media grants, Renderer behavior, and recovery.
- Full Vitest suite — 100 files passed and 1 intentionally skipped; 1,201 tests passed and 1 intentionally skipped.
- `pnpm run typecheck` — passed after regenerating Project Manifest types.
- `pnpm run schema:check` — 24 Schema tests passed.
- `pnpm run copy:check` — 3 product-copy audits passed.
- `pnpm run secret:scan` — passed across 410 files.
- `pnpm run test:e2e` — rebuilt the macOS arm64 package and all 18 packaged Electron journeys passed.
- `git diff --check ce76a820 --` — passed.
- Final independent standards/spec review reported no reproducible P1/P2/P3 findings before handoff.

The locked narration file remains the temporal authority. Beat Map, clip plan, waveform, energy, BPM/downbeats, loudness, and rough-mix metadata are versioned Project files; imported audio and rough mixes are immutable artifacts, while playback grants are process-local and revocable.

Rough mixing performs a bounded two-pass render and rejects work before audio reads when `2 passes × 2 channels × 1,600 × Σ clip timeline-duration frames` exceeds the scheduled-work budget. WAV structure, decoded duration, channel/sample metadata, stage retention, directory identity, and output bytes are bounded independently.

The Rhythm workspace exposes audition, order, trim, loop, fades, snap, ducking, save, generate, recovery, and conflict states in Simplified Chinese. Authority conflicts disable every mutating control while preserving Episode selection and reload. Switching Projects is transactional and revokes stale playback grants.

Packaged QA runs with Node 24.18.0, matching the declared `>=24.18.0 <25` engine. Its Electron launcher passes the process-local macOS `NSArgumentDomain` override `-ApplePersistenceIgnoreState YES`; this prevents AppKit's crash-recovery modal from blocking native readiness without writing user defaults or changing product runtime behavior.

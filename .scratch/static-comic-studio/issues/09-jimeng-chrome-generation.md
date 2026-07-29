# 09 — Control dedicated Chrome and download JiMeng candidates

**Category:** enhancement
**Status:** complete
**Blocked by:** 02 — Configure encrypted secrets and discover CLI capabilities; 08 — Generate timed Storyboard Shots and JiMeng prompts

**What to build:** The application opens a visible dedicated Chrome profile, lets the user log in to JiMeng, selects the configured JiMeng model/2K/source ratio, submits prompts and protagonist references, and downloads every successful candidate.

- [x] A behavior test first drives a local JiMeng fixture through login-ready, submit, partial-success, download, and retry states.
- [x] The app never attaches to the user's default Chrome profile.
- [x] JiMeng 4.0, 4.1, 4.5, and 4.6 are selectable.
- [x] Supported source ratios are 9:16, 16:9, 21:9, 3:4, and 4:3 at the requested 2K setting.
- [x] Verification emits a blocking Chinese human-takeover request and resumes without restarting completed shots.
- [x] One to four successful candidates are downloaded and hashed; missing candidates do not discard successful ones.
- [x] Retries are shot-scoped and selectors live only in the versioned Browser Image Generator Adapter.
- [x] A real-site smoke script is available but requires the user's login and is not part of unattended CI.

## Verification

Red evidence:

- The local JiMeng fixture first exposed missing login/verification takeover, model and ratio configuration, partial candidate retention, shot-scoped retry, strict download validation, and dedicated-profile ownership.
- Paid-submit tracers first exposed restart click replay, ambiguous multi-task adoption, unbound CAPTCHA nodes without task IDs, historical tasks masking a global CAPTCHA, and toolbar navigation that destroyed the user's active browser scene.
- Authority tracers first exposed Candidate Manifest publication rollback gaps and invalid reuse after semantic Shot edits; `candidateRebaseSource` now carries only validated, generation-input-identical candidates across the next explicit Prompt publication.
- Main/Utility and Renderer boundary tests first exposed host-path staging, mutable reference bytes, nested extra-field projection, sparse/named-array properties, and reference temporary-file TOCTOU. Reference uploads now use copied Main-only buffer capabilities and Playwright `FilePayload` values.
- Full-suite diagnosis first reproduced BGM media-test scheduler saturation. The suite runner now caps default fan-out at four workers, while the timeout-separation tracer still proves `8 s preflight < 9 s decode < 15 s operation`.

Green gates:

- Real Chrome Browser Image Generator Adapter — 27/27 tests passed, including one-use paid permits, unbound CAPTCHA takeover, immediate multi-task recovery, foreground-only open, immutable reference bytes, and 128 MiB aggregate capability limits.
- Ticket-focused cross-layer suite — 20 files and 264 tests passed across contracts, Project/DAG authority, Utility/Main bridges, IPC, Renderer, and Chinese copy.
- Candidate projection boundary — 11/11 tests passed, including deep exact-key and dense-array validation.
- Full Vitest suite with bounded worker fan-out — 122 files passed and 1 intentionally skipped; 1,479 tests passed and 1 intentionally skipped.
- TypeScript project build plus generated Schema types — passed with Node 24.18.0.
- Schema audit — 24/24 tests passed.
- Chinese product-copy audit — 3/3 tests passed.
- Secret audit — passed.
- `git diff --check` — passed.
- The credential-free real-site helper is available as `pnpm smoke:jimeng:manual`; it opens only the dedicated Profile, never submits generation, and deliberately requires the user's interactive login.
- Two-axis independent review found the original five P1/P2 issues; the final narrow re-review reported no remaining findings.

The durable checkpoint never contains click authority. A live Main process may hold one one-use permit; once consumed or restarted, the same `submitting` checkpoint can only scan and adopt exactly one new task. Zero or multiple new tasks enter `recovery_required` without another click.

Candidate image references remain portable Project artifacts across Utility. Main revalidates them into copied, bounded in-memory capabilities immediately before Playwright upload; bytes never enter Renderer, Project metadata, or DAG state. Candidate downloads retain a separate bounded staging boundary because they must become verified immutable Project files.

# 13 — Package and run the real-provider acceptance journey

**Category:** enhancement
**Status:** in-progress
**Blocked by:** 13A — Freeze Project format v2 and add compatibility migration

**What to build:** Package an unsigned local macOS app and complete the release journey with configured MiniMax and CLI credentials plus one manually logged-in JiMeng Chrome profile.

- [x] The last authorized full Electron journey passed, and current focused tests, type checking, schema validation, secret scans, and Chinese-copy audit pass.
- [ ] The final `5cd4cfb` no-browser full suite passes with one worker on a stable idle host; the 2026-07-30 attempt was intentionally aborted after severe host-scheduling distortion, while the same four affected files later passed a focused single-worker rerun.
- [x] The packaged app creates and reopens a Project on a clean local profile.
- [ ] One supplied Source Script reaches locked MiniMax narration and schema-valid Timeline/SRT.
- [ ] The real JiMeng journey starts unauthenticated in the app-owned Chrome Profile, blocks all paid submission until the user logs in and reaches `ready`, then reuses only that dedicated local session; an expired session returns to Chinese human takeover and resumes without another paid click.
- [ ] One real JiMeng shot returns at least one downloaded Candidate Image, or the exact external human blocker is documented with captured redacted evidence.
- [x] The packaged fixture produces a playable 2K/30-fps MP4 and complete Delivery Bundle.
- [ ] The same real-provider Project produces its playable MP4 and Delivery Bundle, with Narration Master, Candidate Image, MP4, and Delivery Manifest hashes recorded.
- [x] Product-facing labels, settings, statuses, empty states, notifications, warnings, and recovery actions are Simplified Chinese in the approved Apple-like voice.
- [x] Every release blocker becomes a durable local bug ticket with reproduction steps.
- [x] Project format v2 migration and future-version read-only compatibility from Ticket 13A pass before packaging.
- [x] The regenerated final handoff references the spec, DAG, commits,
      verification commands, outputs, and every remaining external limitation.

**Automated evidence:** current Release source commit `5cd4cfb` passed the
cross-layer 13P suite at 12 files/213 tests and the final review-fix suite at
7 files/119 tests. Type checking, Schema 26/26, Chinese copy 4/4, repository
secret scan across 597 files, package secret scan across 796 files, and diff
checks pass. On 2026-07-30, the final full run against `5cd4cfb` explicitly
excluded the JiMeng browser adapter and used `maxWorkers=1`. Severe host
scheduling distortion produced six timeout/timing failures: three BGM cases,
one Agent Profile symlink case, one CLI hanging-probe case, and one Storyboard
checkpoint case. The Storyboard case took about 939 seconds and its file about
1,008 seconds. The full run was intentionally aborted to stop consuming the
user's machine, so it is neither green nor complete. The same four affected
files then passed a focused single-worker rerun at 4/4 files and 136/136 tests
in 125.70 seconds. No Vitest or test-runner process remained. Type checking,
Schema 26/26, Chinese copy 4/4, repository secret scan across 597 files, ticket
tracker 1/1, and diff checks were rerun and pass. The full-suite gate remains
unmet; schedule one run explicitly on a stable idle host rather than retrying
automatically or indefinitely.

The last complete visible Electron E2E passed 21/21 at `e001d7c`; after the user
required focus-stealing window cycles to stop, later changes were verified only
with no-window tests, static review, ZIP integrity, and background packaging. The
current unsigned macOS ZIP was rebuilt with Node.js 24.18.0 and pnpm 10.28.2. It
is 123,849,411 bytes with SHA-256
`ff9b8b80bc2f5d2007c4ee856ffbaf17482b0bcb68d08f122475f7b460b15e1e`.
Its `app.asar` is 16,866,777 bytes with SHA-256
`be7c8401edd7173ed9b1da3d31d6c10c03c99c21c4cdfd40cf7a49084fe8b38e`.
ZIP integrity passes; critical Mach-O files are arm64; Windows-only,
non-arm64 Darwin, fixture, and E2E payloads are absent. The ASAR contains the
13P problem code, generation-bound confirmation field, and Chinese risk copy.
The current package was not launched and has no current clean-Profile smoke
claim.

**Real-provider evidence (2026-07-30):** the user completed JiMeng login in the
app-owned Chrome Profile. The production adapter returned `ready` without a paid
submission, and an independent adapter restart reused only that dedicated Profile
and immediately returned `ready` again. No credentials, cookies, account identifiers,
or paid artifacts were recorded. The user also configured MiniMax inside the
earlier release acceptance package, not the never-launched current `5cd4cfb`
package; only the non-sensitive `configured` status was inspected. `凡人1-out.txt` was
copied into the real Project with source and Project-copy SHA-256
`1371318400cf6d6c2d30c268329e96ac33c31c9168fa22397d8bda24c85a88c5`.
At setup time the Script Analysis node was `ready` with zero attempts and Narration
was `pending`. After explicit cost approval, exactly one Codex Script Analysis
attempt ran for the full 600-second Profile timeout and failed with
`agent.batch_timed_out`; no retry started, no analysis result was published, and
the owned process group was cleaned. The current Script Analysis evidence therefore
contains one failed attempt; MiniMax remains `pending` with zero attempts.

**Remaining gates:** one explicitly scheduled single-worker no-browser full run
on a stable idle host; successful real Script Analysis and MiniMax narration
lock; real expired-session takeover and recovery without an extra paid click;
one explicitly authorized paid JiMeng generation; and redacted artifact
evidence from the same real Project. Do not automatically or indefinitely
repeat the full suite. Any new Electron, browser, or real-provider operation
requires fresh explicit user approval.

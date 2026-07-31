# 13 — Package and run the real-provider acceptance journey

**Category:** enhancement
**Status:** in-progress
**Blocked by:** 13A — Freeze Project format v2 and add compatibility migration

**What to build:** Package a local macOS app without Developer ID signing or notarization and complete the release journey with configured MiniMax and CLI credentials plus one manually logged-in JiMeng Chrome profile.

- [x] The last authorized full Electron journey passed, and current focused tests, type checking, schema validation, secret scans, and Chinese-copy audit pass.
- [x] The post-13V no-browser full suite passes once with one worker on a stable idle host: fixed Node 24.18.0 ran 181/182 files and 1990/1991 tests successfully, with only the explicitly excluded JiMeng browser adapter skipped.
- [x] The packaged app creates and reopens a Project on a clean local profile.
- [x] The prior `8f8b9a0` package was manually opened from its read-only DMG on 2026-07-31; `当前项目` and `Agent` were clickable and an existing Project opened successfully.
- [ ] After fresh user approval, the current `2bbe117` candidate opens once from its DMG without a provider call; it has not been launched.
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

**Automated evidence:** 13P source commit `5cd4cfb` passed the cross-layer suite
at 12 files/213 tests and the final review-fix suite at 7 files/119 tests. The
later 13T PATH suite passed 3 files/53 tests, and 13U passed 7 files/149 tests.
Current Release source `2bbe117` passed the classified 13V focused suite at 5
files/90 tests and its native descriptor-relative helper suite at 1 file/17
tests. Type checking, repository secret scan across 612 files, and diff checks
pass. Final 13V Spec, Standards, and Security confirmation reviews each report
zero remaining findings. On
2026-07-30, the full run against `5cd4cfb` explicitly excluded the JiMeng
browser adapter and used `maxWorkers=1`. Severe host scheduling distortion
produced six timeout/timing failures: three BGM cases, one Agent Profile symlink
case, one CLI hanging-probe case, and one Storyboard checkpoint case. The
Storyboard case took about 939 seconds and its file about 1,008 seconds. The
full run was intentionally aborted to stop consuming the user's machine, so it
is neither green nor complete. The same four affected files then passed a
focused single-worker rerun at 4/4 files and 136/136 tests in 125.70 seconds.
No Vitest or test-runner process remained. The current `2bbe117` source then
completed one stable-host `pnpm test:desktop-safe` run using Node 24.18.0 and
pnpm 10.28.2: 181/182 files and 1990/1991 tests passed in 341.25 seconds, with
only the explicitly excluded JiMeng browser adapter skipped.

The last complete visible Electron E2E passed 21/21 at `e001d7c`; after the user
required focus-stealing window cycles to stop, later changes were verified only
with no-window tests, static review, integrity checks, and background packaging.
The current macOS candidate without Developer ID signing or notarization was
built from `2bbe117` with Node.js 24.18.0 and pnpm 10.28.2 in an isolated
worktree while the user's older app remained running and untouched. The DMG is
123,054,164 bytes with SHA-256
`f6c41cd111ceb1dbcb839b3a87e8b008fb961049cc01301a7575757304539476`;
the ZIP is 123,853,886 bytes with SHA-256
`16d9b3a4886762832c16c2313fabe3e6a94d031c0513d1cfed8081a99e8f5b89`.
Both contain the same 16,879,442-byte `app.asar`, SHA-256
`ed867281cc86b25c9a24bb73fe0af1d3cc47abf502dd362af3b0730931fcef2c`,
and the same 54,952-byte arm64 native helper, SHA-256
`717ca8722b4fd03120a0411b4059523f6e1834b58b7fd04333bbc20a1cccda15`.
DMG verification/read-only mount and ZIP integrity pass; all 18 Mach-O files are
arm64; Windows runtime, non-arm64 Darwin, fixture, and E2E payloads are absent.
The ASAR contains 13R, the 13T trusted PATH, and the 13U
`staticcomic-batch/v3` strict Schema compiler, and 13V safe classified diagnostic boundary.
Package plus extracted-ASAR secret scanning passed across 1,072 files. The
current `2bbe117` candidate was statically verified but was not launched and
made no provider call. On 2026-07-31, only the prior `8f8b9a0` package was
launched from its read-only DMG; both 13R sidebar actions were clickable and an
existing Project opened successfully. This closes only the bounded historical
manual package/13R check; it does not establish a successful real-provider
analysis or a clean-Profile journey for the current candidate.

**Real-provider evidence (2026-07-30 through 2026-07-31):** the user completed JiMeng login in the
app-owned Chrome Profile. The production adapter returned `ready` without a paid
submission, and an independent adapter restart reused only that dedicated Profile
and immediately returned `ready` again. No credentials, cookies, account identifiers,
or paid artifacts were recorded. The user also configured MiniMax inside the
earlier release acceptance package, not either the prior `8f8b9a0` package or
the current unlaunched `2bbe117` package; only the non-sensitive `configured`
status was inspected. `凡人1-out.txt` was
copied into the real Project with source and Project-copy SHA-256
`1371318400cf6d6c2d30c268329e96ac33c31c9168fa22397d8bda24c85a88c5`.
Earlier redacted durable metadata recorded two Script Analysis attempts in each
of two real Projects. The first Project recorded a 600-second
`agent.batch_timed_out` followed by a roughly 65-second
`agent.batch_process_failed`; the second recorded roughly 64-second and
2.1-second `agent.batch_process_failed` outcomes. On 2026-07-31, the user then
authorized exactly one real Codex Script Analysis from the mounted `8f8b9a0`
package. Codex 0.146.0 with adapter `staticcomic-batch/v3` ran from
`2026-07-31T05:43:23.814Z` through `2026-07-31T05:43:53.491Z`; the current DAG
attempt count moved from 3 to 4 and ended as `agent.batch_process_failed`. The
failure was not retried. Narration remained `pending` at zero attempts, and this
bounded run made zero MiniMax, JiMeng, or browser-automation calls. No analysis
result was published. A later fictional localhost loopback with no Project input
and no external provider passed, proving the controlled local seam works without
establishing the real failure's cause. 13T reproduced the latest interpreter
boundary without a provider; 13U found the strict-Schema incompatibility through
local loopback/no-provider evidence. Because the durable records intentionally
omit raw stderr, they do not assign every process failure to one diagnosis. No
provider was called while implementing or verifying 13T, 13U, or 13V. The
current `2bbe117` candidate has not been launched; no second real Codex attempt
was made from it.

**Remaining gates:** one freshly authorized bounded launch of the current
candidate; successful real Script Analysis and MiniMax narration lock; real
expired-session takeover and recovery without an extra paid click; one explicitly
authorized paid JiMeng generation; and redacted artifact evidence from the same
real Project. Do not repeat the full suite without new source changes or explicit
user scheduling. Any
new Electron, browser, or real-provider operation requires fresh explicit user
approval.

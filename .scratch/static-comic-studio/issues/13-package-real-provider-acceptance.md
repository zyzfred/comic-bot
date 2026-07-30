# 13 — Package and run the real-provider acceptance journey

**Category:** enhancement
**Status:** in-progress
**Blocked by:** 13A — Freeze Project format v2 and add compatibility migration

**What to build:** Package an unsigned local macOS app and complete the release journey with configured MiniMax and CLI credentials plus one manually logged-in JiMeng Chrome profile.

- [x] Full type checking, unit/integration suite, Electron journey, schema validation, secret scan, and Chinese-copy audit pass.
- [x] The packaged app creates and reopens a Project on a clean local profile.
- [ ] One supplied Source Script reaches locked MiniMax narration and schema-valid Timeline/SRT.
- [ ] The real JiMeng journey starts unauthenticated in the app-owned Chrome Profile, blocks all paid submission until the user logs in and reaches `ready`, then reuses only that dedicated local session; an expired session returns to Chinese human takeover and resumes without another paid click.
- [ ] One real JiMeng shot returns at least one downloaded Candidate Image, or the exact external human blocker is documented with captured redacted evidence.
- [x] The packaged fixture produces a playable 2K/30-fps MP4 and complete Delivery Bundle.
- [ ] The same real-provider Project produces its playable MP4 and Delivery Bundle, with Narration Master, Candidate Image, MP4, and Delivery Manifest hashes recorded.
- [x] Product-facing labels, settings, statuses, empty states, notifications, warnings, and recovery actions are Simplified Chinese in the approved Apple-like voice.
- [x] Every release blocker becomes a durable local bug ticket with reproduction steps.
- [x] Project format v2 migration and future-version read-only compatibility from Ticket 13A pass before packaging.
- [x] The final handoff references the spec, DAG, commits, verification commands, outputs, and any remaining external limitation.

**Automated evidence:** final Release source commit `778a00b` passed 1,899
headless tests with one skipped; copy, Schema, secret, type, and diff gates are
green. The last complete visible Electron E2E passed 21/21 at `e001d7c`; after
the user required focus-stealing window cycles to stop, later changes were
verified only with headless tests, static review, ZIP integrity, and background
packaging. The unsigned macOS ZIP was rebuilt with the declared Node.js 24.18.0
and pnpm 10.28.2 toolchain. Its SHA-256 is
`c012a90ecc3a3916b6b83963462eb83d3fcb666cac2d720459540911630b3a76`.

**Real-provider evidence (2026-07-30):** the user completed JiMeng login in the
app-owned Chrome Profile. The production adapter returned `ready` without a paid
submission, and an independent adapter restart reused only that dedicated Profile
and immediately returned `ready` again. No credentials, cookies, account identifiers,
or paid artifacts were recorded. The user also configured MiniMax inside the release
app; only the non-sensitive `configured` status was inspected. `凡人1-out.txt` was
copied into the real Project with source and Project-copy SHA-256
`1371318400cf6d6c2d30c268329e96ac33c31c9168fa22397d8bda24c85a88c5`.
At setup time the Script Analysis node was `ready` with zero attempts and Narration
was `pending`. After explicit cost approval, exactly one Codex Script Analysis
attempt ran for the full 600-second Profile timeout and failed with
`agent.batch_timed_out`; no retry started, no analysis result was published, and
the owned process group was cleaned. The current Script Analysis evidence therefore
contains one failed attempt; MiniMax remains `pending` with zero attempts.

**Remaining human gates:** successful real Script Analysis and MiniMax narration lock;
real expired-session takeover and recovery without an extra paid click; one explicitly
authorized paid JiMeng generation; redacted artifact evidence. Any new Electron,
browser, or real-provider operation requires fresh explicit user approval.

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
- [x] A playable 2K/30-fps MP4 and complete Delivery Bundle are produced.
- [x] Product-facing labels, settings, statuses, empty states, notifications, warnings, and recovery actions are Simplified Chinese in the approved Apple-like voice.
- [x] Every release blocker becomes a durable local bug ticket with reproduction steps.
- [x] Project format v2 migration and future-version read-only compatibility from Ticket 13A pass before packaging.
- [x] The final handoff references the spec, DAG, commits, verification commands, outputs, and any remaining external limitation.

**Automated evidence:** `docs/FINAL_ACCEPTANCE.md` at release commit `2a79c91`.

**Remaining human gates:** real MiniMax narration lock; app-owned Chrome JiMeng login, one explicitly authorized paid generation, and redacted real-provider evidence.

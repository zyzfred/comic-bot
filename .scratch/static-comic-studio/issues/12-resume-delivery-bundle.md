# 12 — Resume interrupted work and export a complete Delivery Bundle

**Category:** enhancement
**Status:** complete
**Blocked by:** 11 — Render the final static-comic video

**What to build:** A Project survives app and worker restarts, resumes only incomplete/stale nodes, and exports a validated Delivery Bundle containing MP4 and all required materials without secrets.

- [x] A behavior test first kills a fake run after a persisted checkpoint, reopens the Project, resumes it, and proves completed provider work is not repeated.
- [x] DAG snapshots, events, and artifact references recover after restart.
- [x] Delivery Bundle contains final MP4, narration, rough/final BGM, SRT, Timeline, prompts, all candidates, selections, Agent records, production logs, and checklist.
- [x] Every bundled file has role, path, media type, size, and SHA-256 in the manifest.
- [x] Schema validation, file presence, playable video, output properties, and secret scan are recorded.
- [x] Manual Padding Gap appears as a non-blocking Chinese delivery warning with exact missing time.
- [x] Export can be repeated without recomputing upstream production.

## Verification

- `/private/tmp/node-v24.18.0-darwin-arm64/bin/node scripts/build-safe-delivery-fs.mjs`
- `/private/tmp/node-v24.18.0-darwin-arm64/bin/node node_modules/typescript/bin/tsc -b --pretty false`
- Focused Ticket 12 integration suite: 15 files, 155 tests passed.
- `/private/tmp/node-v24.18.0-darwin-arm64/bin/node scripts/run-tests.mjs`: 157 files passed, 1 skipped; 1,742 tests passed, 1 skipped.
- Contract Schema suite: 24 tests passed.
- Simplified Chinese copy suites: 3 tests passed.
- `/private/tmp/node-v24.18.0-darwin-arm64/bin/node scripts/secret-scan.mjs`: 527 files scanned, no secret material found.
- `git diff --check`

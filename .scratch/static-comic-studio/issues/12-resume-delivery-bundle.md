# 12 — Resume interrupted work and export a complete Delivery Bundle

**Category:** enhancement
**Status:** ready-for-agent
**Blocked by:** 11 — Render the final static-comic video

**What to build:** A Project survives app and worker restarts, resumes only incomplete/stale nodes, and exports a validated Delivery Bundle containing MP4 and all required materials without secrets.

- [ ] A behavior test first kills a fake run after a persisted checkpoint, reopens the Project, resumes it, and proves completed provider work is not repeated.
- [ ] DAG snapshots, events, and artifact references recover after restart.
- [ ] Delivery Bundle contains final MP4, narration, rough/final BGM, SRT, Timeline, prompts, all candidates, selections, Agent records, production logs, and checklist.
- [ ] Every bundled file has role, path, media type, size, and SHA-256 in the manifest.
- [ ] Schema validation, file presence, playable video, output properties, and secret scan are recorded.
- [ ] Manual Padding Gap appears as a non-blocking Chinese delivery warning with exact missing time.
- [ ] Export can be repeated without recomputing upstream production.

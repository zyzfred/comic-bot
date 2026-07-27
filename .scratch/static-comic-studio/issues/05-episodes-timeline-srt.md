# 05 — Finalize Episodes and compile Timeline plus SRT

**Category:** enhancement
**Status:** ready-for-agent
**Blocked by:** 04 — Generate, preview, and lock MiniMax narration

**What to build:** Final Episode boundaries are chosen from real narration timing, never before five minutes, and never across Source Scripts. The application compiles a frame-authoritative Timeline and derived SRT that the user can inspect.

- [ ] A behavior test first proves a boundary before five minutes is rejected and the first story-complete boundary at or after five minutes is selected.
- [ ] A final short remainder merges backward only within its Source Script.
- [ ] A whole short Source Script retains its Manual Padding Gap without silent expansion or merging.
- [ ] Timeline intervals use inclusive start and exclusive end frames at 30 fps.
- [ ] Sentence timestamps produce readable SRT events synchronized to narration.
- [ ] Editing subtitle display text does not invalidate narration; editing spoken text does.
- [ ] The Chinese timeline view shows duration, boundaries, subtitle blocks, and shortfall status.
- [ ] Schema validation, focused tests, and frame-rounding property tests pass.

# 01 — Bootstrap the desktop and create/open a portable Project

**Category:** enhancement
**Status:** ready-for-agent
**Blocked by:** None — can start immediately

**What to build:** A runnable Electron desktop tracer bullet with the approved Chinese Codex-like shell. The user can create a Project, choose and lock 9:16 or 16:9, close the app, and reopen the same portable Project without a database.

- [ ] A behavior test first proves a Project created through the Production Engine can be reopened with the same ID, ratio, and revision.
- [ ] The macOS window shows Chinese welcome, create, and open states using the approved visual system.
- [ ] Creating a Project writes a schema-valid package through an atomic operation.
- [ ] Reopening after process restart restores the projected state.
- [ ] Primary Aspect Ratio cannot be changed after creation.
- [ ] Renderer has no direct Node or filesystem access.
- [ ] Type checking, focused tests, and an Electron launch smoke test pass.

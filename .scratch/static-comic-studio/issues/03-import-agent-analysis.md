# 03 — Import and analyze one Source Script through an Agent Profile

**Category:** enhancement
**Status:** ready-for-agent
**Blocked by:** 01 — Bootstrap the desktop and create/open a portable Project; 02 — Configure encrypted secrets and discover CLI capabilities

**What to build:** The user imports one UTF-8 Source Script and runs the configured Script Editor Agent. The application streams progress, validates structured output, preserves the source copy, excludes structural headings from speech, and shows editable narratable content and story boundaries.

- [ ] A behavior test first proves the supplied sample's section headings are excluded while Hook, body, dialogue, and ending-hook content remain.
- [ ] Imported files are copied into the Project and identified by content hash.
- [ ] Codex batch execution supports JSONL events and schema-constrained output; the alternate runner satisfies the same contract.
- [ ] The UI shows analysis progress, result, validation problems, and retry in Chinese.
- [ ] A repeated unchanged analysis reuses the cached result without another Agent call.
- [ ] A source edit marks analysis and downstream nodes stale.
- [ ] Type checking, focused tests, and a fake-Agent Electron journey pass.

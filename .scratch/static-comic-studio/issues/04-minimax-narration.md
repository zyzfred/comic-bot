# 04 — Generate, preview, and lock MiniMax narration

**Category:** enhancement
**Status:** ready-for-agent
**Blocked by:** 03 — Import and analyze one Source Script through an Agent Profile

**What to build:** The user selects the default male or optional female MiniMax voice, configures pauses and characters per minute, previews narration, generates long-form audio with timestamps, and locks a Narration Master.

- [ ] A behavior test first proves a locked Narration Master persists its checksum, actual duration, voice, and timing metadata and becomes downstream temporal authority.
- [ ] Default settings are male voice, 320 characters per minute, and 0.1-second intra-sentence, inter-sentence, and paragraph pauses.
- [ ] A predicted under-five-minute Source Script falls back to 300 characters per minute before generation.
- [ ] MiniMax asynchronous task state survives application restart and downloads temporary output immediately after completion.
- [ ] Preview, generate, cancel, retry, and lock actions use clear Chinese copy.
- [ ] Remaining shortfall after 300 characters per minute becomes a non-blocking Manual Padding Gap.
- [ ] Changing spoken text or voice after lock requires explicit confirmation and invalidates dependents.
- [ ] Fixture tests pass; a credential-gated real MiniMax smoke test is documented and runnable.

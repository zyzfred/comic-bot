# 10 — Review candidates with first-successful default selection

**Category:** enhancement
**Status:** ready-for-agent
**Blocked by:** 09 — Control dedicated Chrome and download JiMeng candidates

**What to build:** The image stage shows every downloaded candidate in a fast Chinese list/grid. The first successful candidate is selected without an Agent call; the user can replace it and rerender only affected outputs.

- [ ] A behavior test first proves ordinals 2–4 never replace ordinal 1 unless the user explicitly selects them.
- [ ] Partial results preserve ordinal and status.
- [ ] List and grid views remain usable for hundreds of shots through virtualization.
- [ ] The user can filter missing, failed, default-selected, and manually-selected shots.
- [ ] Candidate selection invalidates render only, not prompts or generation.
- [ ] No visual model or token-consuming ranking occurs.
- [ ] Keyboard selection, focus state, empty state, and error state use approved Chinese copy.

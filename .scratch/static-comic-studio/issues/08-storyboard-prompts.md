# 08 — Generate timed Storyboard Shots and JiMeng prompts

**Category:** enhancement
**Status:** ready-for-agent
**Blocked by:** 05 — Finalize Episodes and compile Timeline plus SRT; 06 — Extract protagonists and manage Character Designs; 07 — Select BGM and build a narration-led rough mix

**What to build:** The Storyboard Director and Prompt Writer Agents create frame-locked visual shots from narration, subtitles, Beat Map, Character Designs, and Text Identities. Every shot receives an allowed source ratio and one simulated camera motion.

- [ ] A behavior test first proves generated shots cover the full visual Timeline without gaps and each has exactly one allowed motion.
- [ ] Typical shots target three to five seconds while allowing shorter action and longer story-complete beats.
- [ ] Prompts include only relevant protagonist state references and stable Text Identities.
- [ ] Source ratios are constrained by the Primary Aspect Ratio and crop-safe motion needs.
- [ ] JiMeng model can inherit the Project default or be overridden per shot.
- [ ] The Chinese storyboard view supports list, grid, timeline, edit, retry, and optional approval.
- [ ] Unchanged Timeline/Beat Map/Character inputs reuse cached Agent results.
- [ ] Coverage, schema, and deterministic invalidation tests pass.

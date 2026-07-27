# 11 — Render the final static-comic video

**Category:** enhancement
**Status:** ready-for-agent
**Blocked by:** 05 — Finalize Episodes and compile Timeline plus SRT; 07 — Select BGM and build a narration-led rough mix; 10 — Review candidates with first-successful default selection

**What to build:** The user previews and renders a 2K, 30-fps MP4 from selected images, Narration Master, BGM, subtitles, and four deterministic simulated camera motions.

- [ ] A behavior test first renders a short fixture and proves exact duration, frame rate, dimensions, audio presence, and subtitle presence through output metadata.
- [ ] Slow push, slow pull, horizontal pan, and vertical pan respect normalized crop rectangles and Primary Aspect Ratio.
- [ ] Narration remains temporally unchanged and BGM ducking remains audible but subordinate.
- [ ] Missing selected images produce a Chinese actionable state rather than a broken FFmpeg command.
- [ ] Preview and final render can be cancelled and resumed from reusable intermediates.
- [ ] Manual Padding Gap warning remains visible but does not block export.
- [ ] Render logs are redacted and mapped to stable problem codes.

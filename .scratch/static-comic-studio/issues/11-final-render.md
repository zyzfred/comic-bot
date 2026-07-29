# 11 — Render the final static-comic video

**Category:** enhancement
**Status:** complete
**Blocked by:** 05 — Finalize Episodes and compile Timeline plus SRT; 07 — Select BGM and build a narration-led rough mix; 10 — Review candidates with first-successful default selection

**What to build:** The user previews and renders a 2K, 30-fps MP4 from selected images, Narration Master, BGM, subtitles, and four deterministic simulated camera motions.

- [x] A behavior test first renders a short fixture and proves exact duration, frame rate, dimensions, audio presence, and subtitle presence through output metadata.
- [x] Slow push, slow pull, horizontal pan, and vertical pan respect normalized crop rectangles and Primary Aspect Ratio.
- [x] Narration remains temporally unchanged and BGM ducking remains audible but subordinate.
- [x] Missing selected images produce a Chinese actionable state rather than a broken FFmpeg command.
- [x] Preview and final render can be cancelled and resumed from reusable intermediates.
- [x] Manual Padding Gap warning remains visible but does not block export.
- [x] Render logs are redacted and mapped to stable problem codes.

## Verification

Red evidence:

- The first FFmpeg tracer exposed missing exact frame/dimension/audio/subtitle assertions and the four crop-motion mappings; the adapter now probes every intermediate and final MP4 against the fixed 2K/30-fps contract.
- Project authority tracers exposed missing-image command leakage, preview loss during final work, preview attempts consuming final retry budget, and stale Final Timeline bindings.
- Crash tracers reproduced a partial content-addressed intermediate that poisoned every exact retry. Intermediates now copy and fsync to a same-directory reserved stage, publish with a no-overwrite hard link, and recover the exact two-link pair by inode before reuse.
- Cleanup fault injection reproduced a destination-path replacement during bounded copy; cleanup now removes only the regular file whose `dev`/`ino` matches the inode created by that operation.
- Terminal persistence injection reproduced `running` with a null public run ID after a failed fail/cancel write. The coordinator now exposes a bounded per-Episode recovery projection until a retry durably begins or Project reopen reconciles the node.
- Desktop event tests first exposed the missing typed Episode identity; render events now retain `episodeId` through Production Engine, Main, preload, and the selected-Episode Renderer refresh.
- Reopen tamper tracers re-signed a different Candidate selection and forged Render metadata while updating content-addressed filenames and DAG output hashes. ProjectStore now reconstructs strict expectations from current Timeline/Storyboard/Candidate/Selection and video-render DAG authority before accepting either document.
- A blocked-staging tracer proved the Utility queue could not observe or cancel `preparing`. Start now returns at the acceptance boundary, compilation and bounded staging continue in the background, and cancellation can abort media copies before FFmpeg starts.
- Recovery tracers proved that installing FFmpeg during the same app session still looped on `render.tools_missing`, and that an initial workspace read error left dead generation buttons. Utility now rediscovers missing tools before retry; the Final workspace shows one truthful reload action when no snapshot exists.
- A real Project package tracer crossed Candidate selection, Final Timeline, render intermediates, DAG preview publication, close, and reopen. It exposed that a short complete Source's 8,700-frame Manual Padding gap was incorrectly rejected against its 300-frame actual Timeline; the gap remains an exact non-blocking warning without fabricating duration.
- StrictMode effect replay reproduced a permanently disposed Final controller. Final-stage activation is now lazy, cleanup is reentrant, current and late video grants are released on exit, and re-entry reloads without eagerly copying a hidden video.

Green gates:

- Ticket-focused render suite — 18 files and 193 tests passed across contracts, real Project/DAG authority and reopen, FFmpeg, coordinator/Utility, Main/preload media grants, Renderer lifecycle, and App integration.
- Full Vitest suite in a loopback-enabled environment — 147 files passed and 1 credential-gated test intentionally skipped; 1,661 tests passed and 1 skipped.
- Real local JiMeng Playwright Adapter regression — 27/27 tests passed independently, proving Ticket 11 did not introduce a browser dependency into P140/P150.
- Exact TypeScript project build — passed with Node 24.18.0.
- Schema and Chinese product-copy audits — 27/27 tests passed.
- Secret audit — 504 files passed.
- `git diff --check` — passed.

The locked narration/rough-mix inputs remain byte and frame authorities. Final Timeline is the immutable render-input authority, Render Manifest is the output authority, and browser authentication remains exclusively a P120 Candidate-generation concern.

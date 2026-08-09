# 45 — Render smooth deterministic camera motion

**Category:** bug
**Status:** complete
**Blocked by:** 43 — Keep image failures visible and retryable

## Problem

The final renderer evaluates normalized crop motion directly against integer
pixel coordinates. Slow horizontal motion can repeat and then jump between
adjacent samples, which is especially visible as left-right shake when a low
resolution source is enlarged to 2K.

## Acceptance

- [x] A rendered-frame tracer first reproduces non-smooth horizontal motion
      and measures the subject displacement between adjacent frames.
- [x] Slow push, slow pull, horizontal pan, and vertical pan remain within the
      locked crop rectangles while their sampled motion is continuous,
      directionally monotonic, and deterministic at 30 fps.
- [x] The motion fix preserves 2,560 × 1,440 output, exact frame count, Primary
      Aspect Ratio, audio timing, subtitle timing, and reusable-intermediate
      semantics.
- [x] Test Project 5 has no visible left-right reversal or one-pixel centering
      oscillation in representative moving Shots.

## Verification

- Node 24.18.0: the 120-frame, four-motion `ease_in_out` tracer passed at
  2,560 × 1,440. It constrains ideal-position error to 1.25 px,
  adjacent-delta error to 0.7 px, reverse tolerance to 0.75 px, the static axis
  to a 0.5 px range, and requires deterministic intermediate hashes across two
  renders.
- Real Test Project 5 rendered all 62 verified intermediates and the 9,347-frame
  final with the smooth-motion adapter. Its population includes 28 pushes,
  14 pulls, 11 horizontal pans, 9 vertical pans, and 59 `ease_in_out` Shots
  ranging from 102 to 196 frames.
- Direct H.264 frame analysis of Project 5 Shot 26 and Shot 40 found zero
  reverse steps beyond 0.25 px at 640 × 360. Their static-axis ranges project
  to only 0.067 px and 0.136 px respectively at 2,560 × 1,440.
- The published final is 2,560 × 1,440 at 30 fps, SHA-256
  `229b4785a1e2f79a5fa1b192b6d7e93450a6ad6237f28ce66141d7c9e39aae38`.
- Representative before/after frame inspection confirms that the new final
  retains the recovered original-image edge and texture detail.
- Directly decoded H.264 contact sequences for Shot 13 and Shot 26 confirm
  monotonic framing and retained source detail at 0.5-second visual samples.
  QuickTime UI playback could not run because macOS re-locked; this is recorded
  separately from the passing decoded-sequence and per-frame measurements.

## Evidence

- `.scratch/real-qa/issue-45/project5-final-motion-validation.json`
- `.scratch/real-qa/issue-45/before-after-shot001-frame090.png`
- `.scratch/real-qa/issue-45/project5-push-contact-sheet.jpg`
- `.scratch/real-qa/issue-45/project5-pan-horizontal-contact-sheet.jpg`

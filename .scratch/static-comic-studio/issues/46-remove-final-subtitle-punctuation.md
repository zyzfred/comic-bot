# 46 — Remove punctuation from final subtitles

**Category:** bug
**Status:** complete
**Blocked by:** 43 — Keep image failures visible and retryable

## Problem

The final MP4 and Delivery Bundle currently carry the editable Episode SRT
verbatim, including Chinese and ASCII punctuation. The requested final visual
style is punctuation-free, but narration text and Timeline timing must remain
authoritative and unchanged.

## Acceptance

- [x] A final-output tracer decodes the subtitle stream and first proves that
      punctuation is present.
- [x] Final video subtitles and the delivered SRT contain no Unicode
      punctuation while retaining all non-punctuation text, line boundaries,
      cue order, and frame-derived timings.
- [x] Episode narration, editable subtitle authority, Timeline, and locked
      narration audio remain byte-for-byte unchanged by rendering.
- [x] Empty display cues cannot be created by normalization; invalid input maps
      to fixed actionable Chinese copy rather than raw exceptions.
- [x] Test Project 5 final MP4 decodes to 189 ordered subtitle samples with zero
      punctuation characters in display text.

## Verification

- Node 24.18.0: SRT normalization, final render, Delivery, and render-authority
  focused tests passed; both TypeScript projects and `git diff --check` passed.
- The real Test Project 5 final is 2,560 × 1,440 at 30 fps with 9,347 frames.
  Its decoded `mov_text` stream contains 189 ordered cues and zero Unicode
  punctuation characters.
- The render-derived SRT and Delivery SRT both contain the same 189 text lines,
  zero punctuation, and SHA-256
  `ceeb33df491076ef45db6617f5e267d04592421c62453f246a4d5f3719c6ed82`.
- The editable source SRT still contains its original 195 punctuation
  characters and remains byte-for-byte unchanged. Timeline, narration audio,
  narration master, and Storyboard hashes also match the pre-render baseline.
- Production Engine Delivery completed with 298 files, 2,150,241,580 bytes,
  and all five verification checks true. Delivery video is byte-identical to
  the published final at SHA-256
  `229b4785a1e2f79a5fa1b192b6d7e93450a6ad6237f28ce66141d7c9e39aae38`.

## Evidence

- `.scratch/real-qa/issue-46/project5-authority-baseline.json`
- `.scratch/real-qa/issue-46/project5-final-subtitle-validation.json`

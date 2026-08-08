# 43 — Keep image failures visible and retryable

**Category:** bug
**Status:** complete
**Blocked by:** 42 — Preserve partial JiMeng results and explain failures

## Problem

Test Project 5 has one failed Storyboard Shot and nine ready Shots without
candidates. Retrying the failed submitted task can persist a terminal JiMeng
problem before the command returns. The retry command then scans other ready
Shots even though the target Shot failed, leaving the Renderer busy; a later
click on `重新生成本镜` is therefore ignored. The UI gives no durable
explanation while the operation waits, so recovery appears unresponsive and
the remaining Shots cannot reach Final.

## Acceptance

- [x] A generation failure opens one application-level error layer above the
      current workspace. It states what happened, what the user can do next,
      and stays visible until the user explicitly closes it.
- [x] The error layer never renders raw exceptions or provider page content and
      does not prevent an explicitly chosen recovery action after dismissal.
- [x] `继续获取已有结果` alone retains a recoverable submitted checkpoint;
      `重新生成本镜` discards stale recovery state and immediately starts one new
      generation without duplicating an already submitted task.
- [x] A failed retry returns to an actionable idle state with the exact mapped
      reason instead of remaining indefinitely busy or appearing inert.
- [x] Test Project 5 reaches 62 / 62 Storyboard Shots with byte-verified local
      candidates and a default selection for every Shot.
- [x] The packaged arm64 app completes Final render for Test Project 5 and
      produces a playable 2K / 30-fps MP4 plus a valid Delivery Bundle.

## Verification

- Red-capable controller, React interaction, Production Engine, render adapter,
  and Utility bridge suite: 164 tests passed. TypeScript and diff checks passed.
- Node 24.18.0 full suite: 2,234 passed, 1 skipped, 0 failed; browser adapter:
  58 passed; Schema 26 / 26 and Simplified Chinese copy 4 / 4 passed.
- Packaged real-provider journey: Test Project 5 reached 62 / 62 Shots with 243
  byte-verified WebP candidates (3,882,894 bytes) and 62 selections. Each newly
  generated Shot 44–53 used one attempt and one unique submission ID.
- Final render: 9,347 frames, 2,560 × 1,440, 30 CFR, H.264 video, AAC 48 kHz
  stereo audio, and 189 `mov_text` Chinese subtitle samples. Final MP4 SHA-256:
  `beba0cd25f66fe99f78e8f66f9ed2012c4b45bd84557ce0b453c3fe2f06b65c3`.
- Delivery Bundle: `delivery_786521763be2020b117b665b5942ade1ce7751c3c24b23cf91682364c686a46b`,
  298 / 298 declared files and hashes verified, 476,415,127 declared bytes,
  Schema/files/video/properties/secret scan all passed. Delivery manifest
  SHA-256: `bc8b09b0d2a03a72a70b125c6a828e0ea9e608cbc097cf894f99b033a449989b`.
- Evidence: `.scratch/real-qa/issue-43/images-validation.json`,
  `.scratch/real-qa/issue-43/final-delivery-validation.json`,
  `.scratch/real-qa/issue-43/real-initial-failure-visible-final.png`,
  `.scratch/real-qa/issue-43/real-all-images-ready.jpg`, and
  `.scratch/real-qa/issue-43/real-final-render-and-delivery-complete.jpg`.

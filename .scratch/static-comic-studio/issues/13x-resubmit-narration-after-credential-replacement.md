# 13X — Resume formal narration after MiniMax credential replacement

**Category:** bug
**Status:** in-progress
**Blocked by:** 13P — Fail closed on an uncertain MiniMax paid submission

## Problem

When MiniMax rejects credentials before returning a provider task ID, the
production domain correctly records `narration.credentials_rejected` as a
non-retryable terminal state. A user can replace the local MiniMax credential,
but the Narration Workspace then continues to hide every formal-generation
action. The domain already permits a new submission for this specific failure;
the renderer leaves the Project unable to recover.

## Acceptance

- [x] A credentials-rejected Narration Workspace provides an explicit,
      user-confirmed resubmission action after the user checks or replaces the
      MiniMax credential; it must not appear as an automatic retry.
- [x] `narration.submission_uncertain`, `narration.checkpoint_invalid`, and
      non-retryable artifact failures retain their current no-blind-resubmit
      safety behavior.
- [x] A focused renderer regression is red before the UI change and green
      after it; type checking and secret scanning pass.
- [ ] The current real Source Script completes one user-authorized MiniMax
      Narration Master generation without starting Codex, JiMeng, or browser
      automation.

## TDD plan

- Public seam: rendered Narration Workspace receives a failed
  `SourceNarrationSnapshot` with `narration.credentials_rejected` and exposes
  the explicit confirmation label while preserving the other blocked states.
- Red: the current rendered workspace has only a settings link and no formal
  resubmission action after a credential failure.
- Green: a distinct user-confirmed action calls the existing safe formal
  generation path. No credential bytes, provider response, Source content, or
  raw error text enter tests, tickets, or commits.

## Safety boundary

- Never inspect, print, persist, or commit the MiniMax API key.
- A credential-rejected submission has no provider task ID. The explicit
  resubmission action remains unavailable for submission uncertainty or an
  invalid checkpoint.

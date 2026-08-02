# 13X — Resume formal narration after MiniMax credential replacement

**Category:** bug
**Status:** in-progress
**Blocked by:** 13P — Fail closed on an uncertain MiniMax paid submission

## Problem

When MiniMax rejects or cannot read credentials before returning a provider
task ID, the production domain correctly records a non-retryable terminal
state. A user can replace the local MiniMax credential, but the Narration
Workspace then continues to hide every formal-generation action. The domain
already permits a new submission only for this pre-task failure; the renderer
leaves the Project unable to recover.

## Acceptance

- [x] A credential-failed Narration Workspace provides an explicit,
      user-confirmed resubmission action only when a fail-closed domain
      projection proves that failure occurred before any MiniMax task was
      recorded; it must not appear as an automatic retry.
- [x] `narration.submission_uncertain`, `narration.checkpoint_invalid`, and
      non-retryable artifact failures retain their current no-blind-resubmit
      safety behavior.
- [x] A focused renderer regression and engine integration tests cover both
      pre-submission credential failure and a recorded provider task; type
      checking and secret scanning pass.
- [x] When current Script Analysis is unavailable or stale, Narration Workspace
      explains the prerequisite, disables preview and formal submission, and
      offers a user-initiated route back to Script. A failed desktop command
      retains its safe problem classification after its snapshot refresh.
- [ ] The current real Source Script completes one user-authorized MiniMax
      Narration Master generation without starting Codex, JiMeng, or browser
      automation.

## TDD plan

- Public seam: rendered Narration Workspace receives a failed
  `SourceNarrationSnapshot` with a credential problem and a
  fail-closed resubmission capability, exposing the explicit confirmation
  label only when that capability is true.
- Red: the current rendered workspace has only a settings link and no formal
  resubmission action after a credential failure, or exposes it for a
  credential failure after a provider task is recorded.
- Green: a distinct user-confirmed action calls the existing safe formal
  generation path only before a provider task exists; the production domain
  rejects direct credential-failure resubmission when a task is already
  recorded. Retryable local artifact repair remains a separate, explicit
  recovery path. No credential bytes, provider response, Source content, or
  raw error text enter tests, tickets, or commits.

## Safety boundary

- Never inspect, print, persist, or commit the MiniMax API key.
- The renderer receives only a boolean capability, never a provider task or
  file ID. The capability is true only for a failed submitting checkpoint with
  neither identifier; it is false by default. The credential resubmission
  action remains unavailable for submission uncertainty, an invalid checkpoint,
  recorded provider work, or non-retryable artifacts.

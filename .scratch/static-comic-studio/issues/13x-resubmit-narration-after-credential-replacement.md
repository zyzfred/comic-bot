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

A Project can also reach a new current Script Analysis with a checkpoint-free
`ready` narration node while historic attempts have already reached the old
budget. Treating that retained counter as current provider work rejects before
the submission checkpoint and produces only a generic desktop failure. The
budget must therefore reset only for this checkpoint-free new authority or for
the already-proven pre-task recovery state; a retained provider checkpoint
must remain bounded even when narration configuration changes.

Current real-user QA also established that the packaged Adapter fixed every
narration request to the international MiniMax endpoint. A Key verified on the
China MiniMax platform is therefore rejected before a provider task exists,
while the product copy misleadingly attributes the failure only to the Key.

## Acceptance

- [x] A pre-task local-setup-failed Narration Workspace provides an explicit,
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
- [x] The local Settings surface accepts only the fixed 中国大陆 / 国际 narration-service
      regions, preserves the historic international route for an older local
      settings document, and never accepts an arbitrary credential destination.
- [x] The MiniMax Adapter resolves the selected fixed regional endpoint immediately
      before a provider request; product copy describes a safe Key-or-region mismatch
      without retaining provider text, source content, or credential bytes.
- [x] A checkpoint-free `ready` narration node starts a fresh budget for its
      current Script Analysis authority, and the fixed pre-task recovery state
      does the same; exhausted nodes with a retained provider checkpoint remain
      blocked even if the narration configuration hash changes.
- [x] A pre-task `narration.provider_rejected` failure becomes resubmittable
      only after the pending narration configuration hash changes. The same
      configuration, or any checkpoint with a provider task or file ID,
      remains blocked; the renderer classifies this as a configuration mismatch
      rather than a network outage.
- [x] The renderer exposes a configuration-correction confirmation only when a
      fail-closed domain projection proves that a `provider_rejected` failure
      happened before provider work existed, and then only after its local
      narration settings differ from the failed settings.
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
  neither identifier; it is false by default. The pre-task recovery
  action remains unavailable for submission uncertainty, an invalid checkpoint,
  recorded provider work, or non-retryable artifacts.
- The service region is a fixed local enum. It is not a user-entered URL, is
  not written into a Project, and a settings change does not submit or retry a
  provider task by itself.

## TDD evidence

- Red: a configured China endpoint supplied through the Adapter options still
  produced two international URLs; a legacy local settings document had no
  region accessor. Both regressions failed without a provider call or secret.
- Green: the Adapter resolves its base URL at the outbound boundary, the
  encrypted local settings document carries only a fixed region enum alongside
  ciphertext, and a reopened legacy document defaults to the historic
  international route. IPC and Preload expose one exact region request; the
  renderer keeps the user-confirmed resubmission boundary and no raw failure
  text reaches product copy.
- Correction: the renderer now separates a remote credential-or-region
  rejection from a locally unreadable credential and a locally unreadable
  service setting. The shared/renderer contract is provider-neutral; only the
  MiniMax Adapter owns endpoint mapping. The interim provider-named local
  region field remains readable and migrates when the setting next changes.
- Correction: `narration.configuration_unavailable` is now preserved across the
  Main-to-Utility bridge. The Adapter resolves the fixed local region before
  resolving the API key or issuing any request, so a malformed local setting is
  classified as configuration rather than credentials. A pre-task recovery
  capability includes that local configuration failure but remains false once
  either provider identifier exists.
- Red: a checkpoint-free `ready` narration node with an exhausted historic
  counter rejected before writing the local submission checkpoint; an exhausted
  credential-recovery state did the same. A review also found that a generic
  changed input hash could have reset a retained provider task budget.
- Green: the DAG state store now resets only a checkpoint-free `ready` node
  with new current authority or the shared fixed pre-task predicate. A retained
  provider task stays bounded even when its narration configuration hash
  changes. The shared predicate keeps the Coordinator and DAG safety checks in
  agreement.
- Red: a project whose persisted `speech-2.8-hd` model was rejected before a
  provider task could not reach a corrected `speech-2.8-turbo` submission;
  serialized checkpoint field ordering also falsely looked like a changed
  configuration. The renderer described this provider rejection as a network
  outage.
- Green: new projects and missing-model fallbacks use `speech-2.8-turbo`.
  A recovered configuration hash is rebuilt in the exact submission shape,
  so only a real change enables the explicit action. The engine integration
  proves the HD rejection, Turbo-only safe resubmission, and resulting draft
  without a provider call. Product copy now asks the user to check model,
  voice, and service region instead of blaming network connectivity.
- Correction: a provider rejection may also be resolved by a changed local
  voice, rate, pause, or pronunciation dictionary. The renderer now receives a
  separate no-provider-task capability and only exposes confirmation when the
  visible settings differ; a recorded task stays opaque and blocked. The shared
  default model is a generic narration policy rather than a provider-branded
  domain constant, and product copy remains provider-neutral.

## Verification

- `pnpm exec vitest run tests/narration/minimax-narration-adapter.test.ts
  tests/settings/secret-store.test.ts tests/main/settings-ipc.test.ts
  tests/main/preload-settings.test.ts src/renderer/secret-settings.test.ts
  src/renderer/narration-workspace.test.ts --maxWorkers=1` passed 6 files and
  71 tests without an Electron launch or provider request.
- `pnpm typecheck`, `pnpm copy:check`, `pnpm secret:scan`, and `git diff --check`
  passed. The full
  desktop-safe suite and a separately authorized real MiniMax Narration Master
  acceptance remain open.
- `pnpm exec vitest run tests/engine/utility-production-narration-bridge.test.ts
  tests/narration/remote-narration-adapter.test.ts
  tests/narration/minimax-narration-adapter.test.ts
  tests/engine/narration-master.test.ts src/renderer/narration-workspace.test.ts
  src/renderer/narration-workspace-controller.test.ts
  src/renderer/narration-workspace-controller.interaction.test.ts --maxWorkers=1`
  passed 7 files and 127 tests without an Electron launch or provider request.
- `pnpm exec vitest run tests/project-store/narration-model-default.test.ts
  tests/contracts/narration-production-contract.test.ts
  tests/engine/narration-master.test.ts src/renderer/narration-workspace.test.ts
  tests/narration/minimax-narration-adapter.test.ts --maxWorkers=1` passed
  5 files and 108 tests. `pnpm typecheck`, `pnpm schema:check`,
  `pnpm copy:check`, `pnpm secret:scan`, and `git diff --check` passed.
- `pnpm test:desktop-safe` passed 185 files and 2054 tests, with 1 skipped
  file and test; it made no provider request. The real MiniMax Narration
  Master acceptance remains separately user-authorized.

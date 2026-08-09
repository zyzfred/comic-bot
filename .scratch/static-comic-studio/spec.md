# Static Comic Studio — product specification

**Category:** enhancement
**Status:** ready-for-agent
**Delivery mode:** local-first macOS desktop application

## Problem Statement

The user has long-form Chinese fantasy scripts and needs to turn them into five-minute-or-longer narrated static-comic videos for Kuaishou. Today the work is fragmented across text models, MiniMax, a local music library, JiMeng in Chrome, subtitle tools, and a video editor. The user must repeatedly copy content, estimate timing, maintain character descriptions, download multiple image candidates, align images to narration and music, and package every intermediate asset. This is slow, easy to lose, difficult to resume, and costly to repeat when an upstream artifact changes.

The desired product is a simple, Codex-like macOS workspace that makes this production line visible and clickable while keeping project data local. It must automate the repetitive work without imposing expensive character-design systems or AI-based candidate ranking.

## Solution

Build a local-first macOS desktop application that turns each imported text file into one or more independent Episodes through a resumable production DAG:

1. An app-admitted production CLI Agent extracts narratable text, story beats, protagonist states, and candidate episode boundaries with a selected model and Skills.
2. MiniMax produces a single-narrator Narration Master from the current Mandarin system and cloned voice catalog. Creators can search, filter, locally audition, and classify voices, configure punctuation pauses, use a default rate near 320 Chinese characters per minute with a 300-character-per-minute duration fallback, and apply a pitch-preserving whole-draft speed adjustment before lock.
3. The actual locked narration determines Episode boundaries and all downstream timing. Episodes target complete story breaks after five minutes and never merge Source Scripts.
4. The application derives a frame-accurate Timeline and SRT, supplies a bundled default BGM, analyzes every local BGM, and prepares a narration-led rough audio cut whose music loops to the exact narration duration with two-second crossfades and a source-tail final segment.
5. An Agent creates timed Storyboard Shots, stable text identities, protagonist-state prompts, and JiMeng prompts.
6. A dedicated Chrome profile opens JiMeng and automates model selection, prompt entry, protagonist reference upload, generation, and download for JiMeng 4.0, 4.1, 4.5, or 4.6 at 2K.
7. Every successfully generated candidate is retained. Candidate one is selected by default unless the user chooses another.
8. The application renders the selected images with slow push, pull, horizontal pan, or vertical pan, mixes narration and BGM, burns subtitles, and exports an MP4 plus a complete Delivery Bundle.

The interface uses a quiet Codex-inspired macOS visual language: a project sidebar, a clearly visible production-stage rail, a focused central workspace, a contextual inspector, and an expandable Agent console.

CLI discovery and interactive console access are intentionally broader than production access. Version one may discover canonical Codex and Kimi installations plus user-added custom CLIs for interactive console sessions. A discovered or runnable CLI is not thereby eligible for a production role. Only a canonical Codex installation that has passed the application's fresh isolation and sandbox probe may receive the app-issued `production_batch_v1` capability required by production batch runs. Kimi and custom CLIs remain available in the Agent console but cannot run the production DAG in version one.

## User Stories

1. As a creator, I want to create a local Project, so that every production artifact stays together.
2. As a creator, I want to open a Project without an account or backend, so that the application remains local-first.
3. As a creator, I want to lock one Primary Aspect Ratio per Project, so that composition decisions remain coherent.
4. As a creator, I want to choose 9:16 or 16:9 as the Primary Aspect Ratio, so that I can publish the correct Kuaishou format.
5. As a creator, I want imported Source Scripts to remain independent, so that chapters are never silently merged.
6. As a creator, I want to batch-import UTF-8 text files, so that I can start from the existing script library.
7. As a creator, I want section headings excluded from narration while their content remains included, so that structural labels are not spoken aloud.
8. As a creator, I want an Agent to identify hooks, body content, ending hooks, dialogue, and story beats, so that manual cleanup is reduced.
9. As a creator, I want to inspect and edit extracted narration text, so that model mistakes are correctable.
10. As a creator, I want the application to discover Codex CLI, Kimi CLI, and custom CLI Agents for interactive console sessions, so that I can use the local tools that fit exploratory work without implying production access.
11. As a creator, I want to configure an eligible Agent, model, and Skills for each production role, so that quality and token cost are controllable without admitting an unverified CLI into the production DAG.
12. As a creator, I want default Agent Profiles to work without composing prompts manually, so that the first production is simple.
13. As a creator, I want to see streaming CLI output, so that I know what an Agent is doing.
14. As a creator, I want to reply to an interactive CLI request from the application, so that I do not need a separate terminal.
15. As a creator, I want to cancel and resume an Agent run, so that long tasks remain controllable.
16. As a creator, I want structured Agent outputs validated before use, so that malformed text cannot corrupt a Project.
17. As a creator, I want API keys configured locally, so that cloud services can be used without a hosted application account.
18. As a creator, I want secrets excluded from Project files and logs, so that Projects can be moved safely.
19. As a creator, I want to search, filter, classify, and audition the current MiniMax Mandarin system and cloned voices, so that the narrator fits the story without leaving the Project.
20. As a creator, I want the male narrator selected by default, so that common projects need less setup.
21. As a creator, I want sentence-internal, sentence-boundary, and paragraph pauses configured separately, so that narration cadence is controllable.
22. As a creator, I want all three pause types to default to 0.1 seconds, so that narration remains dense.
23. As a creator, I want narration speed expressed in Chinese characters per minute, so that it matches the production language.
24. As a creator, I want a default narration target near 320 characters per minute, so that about 80 characters fit in 15 seconds.
25. As a creator, I want the application to fall back to 300 characters per minute when a Source Script risks being shorter than five minutes, so that the platform minimum is more likely to be met.
26. As a creator, I want the exact remaining Manual Padding Gap reported when narration is still shorter than five minutes, so that I can fix it manually.
27. As a creator, I want the application never to expand text, merge files, or add filler silently, so that story content remains mine.
28. As a creator, I want to preview narration before locking it, so that a bad voice or pronunciation does not invalidate later work.
29. As a creator, I want a pronunciation dictionary, so that names and fantasy terms are read consistently.
30. As a creator, I want the locked Narration Master to control all timing, so that subtitles and images follow the audio I approved.
31. As a creator, I want story-complete Episode breaks after five minutes, so that episodes are compliant without cutting a scene mechanically.
32. As a creator, I want Episodes to extend beyond five minutes when required by the story, so that plot completeness wins over an arbitrary upper bound.
33. As a creator, I want SRT generated from audio alignment, so that subtitles match speech rather than estimated character counts.
34. As a creator, I want to edit subtitle text and boundaries, so that final captions remain readable.
35. As a creator, I want downstream work marked stale when locked narration changes, so that mismatched artifacts are not rendered accidentally.
36. As a creator, I want to import a local BGM library, so that I control music rights and style.
37. As a creator, I want to audition BGM tracks, so that I can choose music without leaving the Project.
38. As a creator, I want one or more BGM tracks per Episode, so that musical sections can follow story changes.
39. As a creator, I want local beat and energy analysis, so that image cuts can align near useful musical moments.
40. As a creator, I want narration to remain dominant over music, so that beat matching never damages dialogue.
41. As a creator, I want automatic music ducking under narration, so that speech stays intelligible.
42. As a creator, I want a rough audio cut before images are generated, so that visual timing is designed against real sound.
43. As a creator, I want an Agent to identify one to three protagonists, so that the main visual identities are designed deliberately.
44. As a creator, I want protagonist states for age, clothing, and form changes, so that references match the current story state.
45. As a creator, I want to edit protagonist prompts or choose local reference assets, so that I retain design control.
46. As a creator, I want supporting characters, places, and props locked through Text Identities, so that consistency remains fast and inexpensive.
47. As a creator, I want Storyboard Shots locked to the Timeline, so that every image has an exact narrative and temporal purpose.
48. As a creator, I want shot duration to default around three to five seconds while still allowing action and emotional variation, so that the result can be mechanical but not invalid.
49. As a creator, I want each Storyboard Shot to record scene, character, action, expression, composition, light, props, prompt, and motion, so that regeneration is reproducible.
50. As a creator, I want the image source ratio chosen per shot from supported ratios, so that simulated camera movement has crop room.
51. As a creator, I want source-ratio choices constrained by the Project's Primary Aspect Ratio, so that important content is not cropped away.
52. As a creator, I want a dedicated Chrome profile opened by the application, so that JiMeng login persists without using my everyday browser profile.
53. As a creator, I want to take over Chrome for login or verification, so that automation can recover from human checks.
54. As a creator, I want to choose JiMeng 4.0, 4.1, 4.5, or 4.6 per Project and override it per shot, so that generation is flexible.
55. As a creator, I want JiMeng generations requested at 2K, so that final crops retain useful detail.
56. As a creator, I want protagonist references uploaded only for relevant shots, so that text-only shots remain cheap and simple.
57. As a creator, I want all successfully returned JiMeng candidates downloaded, so that partial four-image results are not discarded.
58. As a creator, I want candidate one selected automatically, so that visual-model ranking does not consume tokens.
59. As a creator, I want to review candidates in a list or grid and choose a replacement, so that key shots remain editable.
60. As a creator, I want failed image jobs retried independently, so that one shot does not restart a whole Episode.
61. As a creator, I want slow push, slow pull, horizontal pan, or vertical pan assigned to every rendered shot, so that static images have controlled motion.
62. As a creator, I want motion crops previewed against the Primary Aspect Ratio, so that faces and subtitles remain safe.
63. As a creator, I want subtitles embedded in the final video, so that the Kuaishou deliverable is immediately usable.
64. As a creator, I want the final video rendered at 2K and 30 fps, so that it matches the target delivery specification.
65. As a creator, I want final MP4 rendering to continue from cached intermediates, so that failures do not repeat costly work.
66. As a creator, I want a complete Delivery Bundle, so that narration, music, SRT, Timeline, prompts, all candidates, selections, logs, and checklists remain available.
67. As a creator, I want a visible warning for Manual Padding Gaps, so that an under-five-minute video is not published accidentally.
68. As a creator, I want export warnings to be non-blocking, so that I can finish the missing time in another editor.
69. As a creator, I want every production stage to show ready, running, waiting, failed, stale, and complete states, so that the workflow is understandable.
70. As a creator, I want long jobs to survive application restarts without silently repeating paid submissions, so that hours of generation and provider spend are not lost.
71. As a creator, I want changes to invalidate only dependent outputs, so that unaffected work and token spending are preserved.
72. As a creator, I want light and dark appearances using macOS conventions, so that the application feels native.
73. As a creator, I want keyboard navigation and visible focus states, so that dense production work remains efficient.
74. As a creator, I want the application to explain required manual action in plain Chinese, so that errors are actionable.
75. As a creator, I want every product-facing label, setting, state, empty view, notification, warning, and recovery action written in Simplified Chinese, so that the application is coherent and immediately usable.
76. As a creator, I want concise Apple-like copy with short verb-led actions and calm explanations, so that a complex workflow still feels simple.
77. As a creator, I want to adjust the complete generated narration locally before locking it, so that I can change pacing without another paid synthesis while preserving pitch.
78. As a creator, I want a bundled default BGM to appear automatically when an Episode has no music, so that a first rough cut needs no manual import.
79. As a creator, I want every imported song to loop to the exact narration duration with two-second crossfades and a source-tail ending, so that music and narration finish together regardless of song length.

## Agent Production Admission Acceptance

- CLI synchronization may discover canonical Codex, canonical Kimi, and user-added custom installations for interactive use. Discovery, executable availability, and interactive capability alone never grant production access.
- Production admission is provider-neutral at its consumer seam: Main settings, the Renderer, and the batch runtime accept an installation only when the current app-local record carries the app-issued `production_batch_v1` capability.
- Version one issues `production_batch_v1` only to a canonical Codex installation after a fresh application-owned probe verifies the required stage-write and outside-stage isolation properties. A registry edit, imported Project, Profile, custom-installation form, or CLI self-report cannot issue or preserve that grant independently.
- Production-role selectors show only currently admitted installations. Kimi and custom CLIs remain selectable in the Agent console and are labeled `仅限 Agent 控制台`; an admitted installation is labeled `可用于生产` there.
- Importing a portable Agent Profile whose bound installation is missing or no longer admitted does not invalidate or rewrite the Profile. Starting its production role fails deterministically with `agent.cli_production_unavailable`, does not retry automatically, and offers exactly one recovery action: `打开 Agent 设置`.
- Adding or editing a custom CLI cannot self-assert `production_batch_v1`, even when the submitted capability list or an app-local registry file contains that value.

## Narration Submission Safety Acceptance

- A narration request may have reached the speech provider even when the application did not receive or durably acknowledge its task identity. That boundary is an **Uncertain Narration Submission**, not a normal retryable failure.
- An Uncertain Narration Submission persists as `failed` with `narration.submission_uncertain`, `retryable: false`, and the original `submitting` checkpoint and generation ID retained. Restart, Source replacement, Script Analysis changes, narration edits, and narration invalidation must preserve that evidence.
- Ordinary generate and retry actions are unavailable while that state exists. Starting replacement work requires a separate user confirmation bound to the exact retained generation ID; an absent, malformed, wrong, or stale confirmation is rejected atomically before any provider request.
- A failed narration node with no valid checkpoint is `narration.checkpoint_invalid`, remains non-retryable, and is preserved across the same invalidation paths. It cannot be converted into a new paid submission by editing upstream inputs.
- If the provider task identity was durably stored but the local acknowledgement was lost, reopening inspects the persisted checkpoint and continues the known task instead of creating another one.
- The recovery UI explains the duplicate-task and fee risk in provider-neutral language using `语音服务`. Provider names, endpoints, response formats, and task semantics remain inside the selected Narration Adapter and its configuration surfaces.
- Automatic recovery from an uncertain submit boundary is forbidden until an Adapter can prove a reliable provider idempotency key or reconcile the exact provider task without creating a replacement.

## Implementation Decisions

- Build the first shippable prototype with Electron, React, and TypeScript. This is the shortest path to macOS packaging, a Codex-like interface, interactive CLI subprocesses, Playwright-controlled Chrome, and local media tooling. Native SwiftUI is not part of the first prototype.
- Keep the renderer sandboxed with context isolation. Expose a small typed IPC interface through a preload layer.
- Place all production behavior behind one deep Production Engine interface. The UI sends typed commands, subscribes to ordered events, and reads snapshots; it never orchestrates providers or DAG order itself.
- Persist each Project as a portable file package with versioned JSON documents, content hashes, append-only run events, atomic writes, and a single-writer lock. Do not use SQLite, Core Data, IndexedDB, or an application database.
- Persist DAG node state with explicit dependencies, input hashes, output references, attempts, checkpoints, and invalidation. A changed input marks only transitive dependents stale.
- Keep secrets in an application-level encrypted secret store backed by macOS protection. Pass a secret only to the process invocation that needs it.
- Support two CLI execution modes behind one Agent Runner seam: structured production batch runs and interactive PTY sessions. Version-one batch runs use only a probe-qualified canonical Codex installation carrying the fresh app-issued `production_batch_v1` capability, through the stable non-interactive CLI with JSONL events and JSON Schema-constrained final output. Interactive sessions may use discovered Codex, Kimi, or custom CLIs and never inherit production admission merely by running successfully. Do not make the product depend on the experimental Codex app server.
- Make long Script Analysis runs controllable by exact run identity. Stopping a run records cancellation without retrying it. `继续恢复` may only publish a complete, validated local result with zero provider calls; an interrupted, failed, or cancelled ephemeral run requires an explicit linked `重新运行`, and reopening a Project never launches a provider.
- Discover available models dynamically where a CLI supports discovery. Default Agent Profiles may inherit the provider's recommended model so that the application does not freeze a deprecated identifier.
- Bind each Agent Profile to a CLI, model selector, Skill list, prompt template, output schema, working directory, environment allowlist, timeout, and permission profile.
- Treat MiniMax as a Narration Adapter. Fetch the provider catalog through `get_voice`, project only Mandarin system voices and cloned voices, and keep Provider response fields out of Renderer. Cache audition audio as portable Project assets. Calibrate provider speed against measured Chinese characters per minute instead of assuming the provider's numeric speed scale maps directly.
- Persist a `submitting` generation before a formal narration request can cross the Adapter boundary. If the request may have been accepted but its task identity is not durably known, retain that generation as non-retryable uncertainty. Only a distinct confirmation carrying the exact retained generation ID may atomically replace it; invalidation is never permission to resubmit. A durably stored task identity remains resumable even when the checkpoint-write acknowledgement is lost.
- Generate narration before final Episode boundaries. Use Agent-proposed semantic candidates, align them against real audio, and select the first complete boundary at or after five minutes.
- Treat the locked audio checksum and duration as the authority for downstream cache keys. Text changes after lock require explicit narration regeneration.
- Analyze BGM locally and keep narration as the timing leader. When an Episode has no music, copy the bundled `古风静态漫bgm.wav` into the same immutable import path used by user tracks. Every imported track uses its measured duration, overlaps adjacent repetitions by two seconds, takes the final partial segment from the source tail, and ends on the narration's final frame. Visual cuts may snap to a nearby beat within a bounded tolerance; speech is never time-stretched to a beat.
- Use one editable Character Design per protagonist state and one Text Identity per recurring supporting entity. Do not require reference assets for supporting entities.
- Control a separately opened, app-dedicated Chrome profile through Playwright. Human verification pauses the relevant node instead of failing the entire Project.
- Treat readiness of that app-dedicated Chrome profile as a required Candidate-generation step in the real user journey. Login and security verification happen in the visible dedicated window, require an explicit user acknowledgement before resuming, and cannot be satisfied by an unrelated browser profile.
- Encapsulate JiMeng selectors, page-state recognition, supported model values, ratio selection, uploads, and downloads in a versioned Browser Image Generator Adapter.
- Retain every downloaded Candidate Image and select candidate one deterministically. Candidate evaluation by another model is excluded by default.
- Render deterministic simulated motion, audio mix, subtitle burn-in, and delivery media locally through a Render Engine backed by FFmpeg-compatible tooling.
- Use frame numbers as the exact edit representation at 30 fps; millisecond values are display and interchange conveniences.
- Maintain a complete audit trail without secrets: provider, model, Skill versions, prompt hash, input hash, outputs, usage when reported, retries, and user interventions.
- Follow TDD through vertical tracer bullets. A single ticket must expose a demonstrable behavior through schema, production engine, UI, and tests rather than landing a horizontal infrastructure layer alone.
- Keep development-language choices independent from product language. All product-facing copy is Simplified Chinese and comes from a centralized copy catalog; raw CLI/provider output may remain in its original language inside the explicitly labeled Agent console.
- Follow an Apple-like copy system: short action labels, no redundant nouns, calm status language, and errors that pair a plain description with one clear next action. Never surface raw exceptions as finished interface text.

## Testing Decisions

- A good test observes behavior through the same public interface used by the Electron main process. It does not inspect private functions, assert internal call order, or mock implementation details.
- The primary seam is the Production Engine command/event/snapshot interface. Integration tests use temporary Project packages and replace only genuine external adapters.
- Every implementation ticket starts with one failing behavior test, implements only enough to pass, and then adds the next behavior test. Do not write the whole suite before the implementation.
- Test Project creation, atomic reopen, schema migration, and crash recovery with real temporary files.
- Test dependency invalidation and resume behavior through public production commands and observed events.
- Test secret isolation by asserting Delivery Bundles, logs, events, and Project files never contain configured test secrets.
- Test Agent Runner adapters with contract fixtures for streaming events, structured output, cancellation, timeout, and interactive input.
- Test narration duration policy with deterministic fake MiniMax audio metadata and separate opt-in contract tests against real credentials.
- Test uncertain narration submission at the Production Engine, persistence, Desktop IPC, Renderer, and Adapter boundaries: no provider call occurs without the exact retained generation confirmation; invalidation preserves the safety state; a durably stored provider task resumes without resubmission.
- Test Timeline compilation with exact frame assertions at 30 fps and round-trip SRT derivation.
- Test candidate-one selection and user overrides without any vision-model mock.
- Test Browser Image Generator behavior against a local JiMeng page fixture; keep real-site smoke tests opt-in because selectors and login are externally unstable.
- Test Render Engine output with short deterministic media fixtures and ffprobe-visible properties rather than pixel-perfect full-length files.
- Test the Electron user journey with Playwright: create Project, configure a fake provider, import one script, run a fake end-to-end DAG, review candidates, and export a fixture Delivery Bundle.
- Test the Renderer for accidental product-facing English strings and for unmapped raw error messages. Provider names, model IDs, file names, and raw console output are allowed exceptions.
- Run type checking and focused tests continuously, the full test suite before every ticket handoff, and a packaged-app smoke test before release.

## Out of Scope

- iOS, iPadOS, Windows, Linux, mobile, or web versions.
- App Store distribution, notarization, auto-update, or commercial licensing in the first product prototype.
- A hosted backend, team accounts, cloud Project synchronization, or collaboration.
- Any application database.
- Automatic source-script expansion, cross-file merging, or silent filler generation.
- Multi-character voice acting or automatic voice switching for dialogue.
- Reference-image consistency systems for every supporting character, scene, or prop.
- AI ranking of image candidates by default.
- AI video generation, lip sync, character animation, or more than the four specified simulated camera motions.
- Automatic acquisition or generation of BGM.
- Automatic publishing to Kuaishou.
- Guaranteed unattended bypass of JiMeng login, CAPTCHA, verification, rate limits, or interface changes.
- Simultaneously composing one Project for multiple Primary Aspect Ratios.
- Final Cut Pro or Premiere editable timeline export in the first prototype.
- Production batch execution through Kimi or a custom CLI. In version one these alternate runtimes are available only for interactive Agent-console sessions; supporting them in the production DAG requires a future isolation, credential, protocol, and structured-output decision.

## Further Notes

- The current workspace contains ten UTF-8 Source Scripts totaling about 21,130 characters. At the default narration rate, this is roughly 66 minutes before pauses and likely requires approximately 800–1,320 Storyboard Shots at three-to-five-second pacing.
- The product optimizes for throughput and low cost rather than film-director-level consistency. Mechanical pacing is acceptable when timing, narration, files, and recovery are reliable.
- Success for the first full prototype means a user can configure credentials, manually log into JiMeng once, import one supplied script, execute every DAG stage, intervene when requested, and receive a playable MP4 plus a complete Delivery Bundle without editing a Project file by hand.
- The visual prototype is deliberately throwaway. Only validated layout, terminology, interaction, and tokens should be carried into production code.

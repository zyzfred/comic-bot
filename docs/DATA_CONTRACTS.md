# Data contracts

## 1. Contract rules

- JSON documents conform to JSON Schema draft 2020-12.
- Every persisted document has a `schemaVersion`.
- IDs are stable opaque strings with a domain prefix, for example `project_`, `source_`, `episode_`, `shot_`, and `artifact_`.
- Paths inside a Project are POSIX-style relative paths. Absolute source locations may appear only in import history, never as the only copy of a required delivery asset.
- All times in the authoritative Timeline are integer frames at 30 fps.
- Hashes use lowercase SHA-256 hex.
- Dates use RFC 3339 UTC strings.
- Enumerations are closed. Unknown values fail validation and trigger migration rather than being silently accepted.
- Secret values, executable paths, resolved Skill paths, secret-to-environment mappings, Credential Grants, and production-admission capabilities are forbidden in Project contracts. A Project may persist Secret Slot IDs and symbolic CLI Installation IDs only as requirements and references; configured status, grants, probe evidence, and `production_batch_v1` authority remain application-local.
- Writes use `document.tmp` followed by `fsync` and atomic rename. The previous valid document is retained until the replacement succeeds.
- The released writer adds at most 128 Source Scripts to one portable Project. The frozen compatibility reader still accepts development-era Projects with up to 10,000 Sources; new libraries larger than 128 Sources are split into independent Projects.
- One import selection may contain one or more TXT files. The writer validates
  and stages every file in picker order before publishing one logical
  manifest-and-DAG transaction. A pre-publication failure publishes none. If
  the durability point cannot be proven after one authority file is replaced,
  the Project enters `project.recovery_required`; reopening converges to the
  previous authority or the complete batch and never exposes a partial batch.

## 2. Project package

```text
ProjectName.staticcomic/
├── project.json
├── project.lock                         # present only while open for writing
├── sources/
│   ├── source_<id>.<sha256>.txt          # immutable imported revisions
│   ├── analysis/
│   │   └── source_<id>.<cache-key>.<content-sha256>.analysis.json
│   └── narration/
│       ├── source_<id>.<source-sha256>.<override-sha256>.txt
│       ├── narration_generation_<id>.audio.mp3
│       ├── narration_generation_<id>.timestamps.json
│       ├── voice-assets.v1.json
│       ├── voice-preview.<sha256>.mp3
│       ├── source_<id>.<source-sha256>.<master-sha256>.master.json
│       └── source_<id>.<master-sha256>.<alignment-sha256>.alignment.json
├── characters/
│   ├── source_<id>.<source-sha256>.<catalog-sha256>.character-designs.json
│   ├── reference-generations/
│   │   └── source_<id>/<character-design-id>.<generation-input-sha256>.json
│   └── references/
│       └── <character-design-id>/<sha256>.<png|jpg>
├── episodes/
│   └── episode_<id>/
│       ├── episode.<sha256>.json
│       ├── timeline.<sha256>.json
│       ├── subtitles.<sha256>[.recovery-<uuid>].srt
│       ├── bgm/
│       │   ├── assets/
│       │   │   └── artifact_bgm_<sha256>.<mp3|wav|flac>
│       │   ├── beat-map.<sha256>.json
│       │   └── rough-mix.<sha256>[.recovery-<uuid>].wav
│       ├── storyboard/
│       │   ├── storyboard.<sha256>.json
│       │   └── prompt-manifest.<sha256>.json
│       ├── images/
│       │   ├── candidate-manifest.<sha256>.json
│       │   ├── selection-manifest.<sha256>.json
│       │   └── shot_<id>/
│       │       ├── candidate_01.<sha256>.<png|jpg|webp>
│       │       └── ...
│       ├── renders/
│       │   ├── preview.mp4
│       │   └── final.mp4
│       └── delivery-manifest.json
├── agents/
│   ├── profiles.json
│   ├── schemas/
│   │   └── <result-contract>.schema.json
│   ├── skills/
│   │   └── <skill-id>/
│   │       └── SKILL.md
│   ├── outputs/
│   │   └── <sha256>.character-designer-output.json
│   └── runs/
│       ├── agent_run_<id>.json
│       └── agent_run_<id>.events.jsonl
├── dag/
│   └── state.json
├── artifacts/
│   └── index.json
├── logs/
│   └── production.jsonl
└── delivery/
    └── <episode-title>.delivery_<authority-prefix>.staticcomic-delivery/
        ├── delivery-manifest.json
        ├── video/
        ├── audio/
        ├── timeline/
        ├── images/
        ├── agents/
        ├── audit/
        └── checklist/
```

## 3. Authority and derivation

```mermaid
flowchart LR
    S["Source Script"] --> A["Immutable Script Analysis"]
    A --> E["Effective narration text\noptional user override"]
    E --> N["Narration Master"]
    N --> A50["Narration Alignment"]
    A50 --> EP["Episode slices"]
    EP --> T["Base Timeline (P70)"]
    T --> SRT["SRT"]
    T --> BM["Beat Map + BGM plan (P80)"]
    BM --> MIX["Rough mix (P90)"]
    A --> C["Character Catalog + approved visual identities"]
    T --> SB["Storyboard Shots"]
    BM --> SB
    C --> SB
    SB --> IMG["Candidate Images"]
    IMG --> SEL["Selections"]
    T --> R["Render"]
    MIX --> R
    SEL --> R
    R --> D["Delivery Bundle"]
```

- A Source Script edit invalidates narration and every transitive descendant.
- Saving a narration override changes the effective spoken text without mutating the immutable Agent analysis. It invalidates narration and every transitive descendant; related Episodes become `needs_attention`.
- A voice or pause edit invalidates the Narration Master and every transitive descendant.
- Invalidation changes derivation authority but never erases paid-submit safety evidence. A failed `narration.submission_uncertain` node retains its original `submitting` checkpoint and generation ID; a failed `narration.checkpoint_invalid` node retains its non-retryable problem. Before any DAG state replacement removes or supersedes an image browser `submitting` or `submitted` checkpoint, the exact safe checkpoint and input hashes are content-deduplicated into the separate append-only `dag/retired-image-submissions.json` ledger. The v1 DAG document remains unchanged so older builds ignore this auxiliary evidence file instead of rejecting the Project. Downstream derived nodes may still become stale.
- A subtitle display-text or frame-boundary edit creates a new immutable Timeline revision and derived SRT, then invalidates render descendants; it never mutates or invalidates the locked narration. Editing spoken text follows the narration invalidation path instead.
- A BGM selection edit invalidates Beat Map, rough mix, Storyboard Shots that snapped to beats, final Timeline compilation, and render. It never changes the locked Narration Master or P70 base Timeline duration.
- A scene-facing Character Design or Text Identity edit invalidates only affected image jobs, selections, and renders. A Character Reference prompt is a separate white-background, front-facing, full-body asset instruction; editing it returns that role to review but never changes Storyboard or Candidate authority.
- A Character Reference generation is a source-and-Character-Design-scoped recovery record bound to the final role-prompt hash. It requests the Project-selected supported JiMeng model (4.0, 4.1, 4.5, 4.6, or 5.0 Lite; new Projects default to 5.0 Lite) in the dedicated browser at fixed 2K with the fixed 2D Chinese-xianxia, white-background, front-facing, full-body constraints. Its only successful output is a new Project Local Reference; it never creates a Storyboard Candidate, changes text Storyboard authority, or replaces an existing Local Reference. The record retains only safe status, opaque browser checkpoint identifiers, hashes, and Local Reference IDs—never browser cookies, credentials, selectors, raw provider output, or script text.
- A Character Catalog may be created from a validated Character Designer Agent Run or directly by the creator after Script Analysis. A manual Catalog has no `agentRunId`, is still bound to the exact Source and Analysis hashes, and completes the same `characters.extract` DAG prerequisite without resolving or starting an Agent runtime.
- A user Prompt override is stored with its Storyboard Shot as human-authored input, then merged after every Prompt Writer run. It remains positive-only: exclusion directives are rejected and `negativePrompt` is always empty. Prompt-configuration invalidation may remove the derived Prompt Manifest but never the override. A visual-semantic edit must update an existing positive override in the same save; otherwise the save is rejected without changing authority.
- A Candidate Image selection edit invalidates affected render nodes and any not-yet-committed downstream Candidate Image input that declares the selected Shot as its continuity reference; the recomputed request uses that exact selected artifact.
- A Primary Aspect Ratio is immutable. A different ratio requires a new Project.

## 4. Timeline invariants

- 每个 Episode Timeline 的 `durationFrames` 等于其在 Source Narration Master 上的半开切片 `sourceEndFrame - sourceStartFrame`；同一 Source 的全部 Episode 切片连续覆盖 Master。
- 非整 Source 的 Episode 不得短于 9,000 帧。唯一允许的短 Episode 是“整条 Source 本身不足五分钟”，此时保留真实时长并记录 `manualPaddingFrames`，不伪造 Timeline 时长。
- `startFrame` is inclusive and `endFrame` is exclusive.
- Every interval has `endFrame > startFrame`.
- Narration segments do not overlap and remain ordered.
- Subtitle events do not overlap by default; an explicit style mode is required to change that rule.
- Subtitle edits atomically replace `displayText`, `startFrame`, and `endFrame` against both Project and Timeline revisions. The content-addressed Episode artifact remains unchanged; Timeline and SRT hashes change together.
- Subtitle display text canonicalizes CRLF and CR to LF before persistence. Non-empty line whitespace is preserved exactly; empty text, NUL, and any empty line (including a leading or trailing one) are rejected so normalization never silently edits content or creates an accidental SRT cue boundary.
- An explicitly missing, checksum-mismatched, or Timeline-inconsistent derived SRT may be regenerated at a new immutable `recovery-<uuid>` path and committed through `project.json`; the old path is never replaced or deleted by recovery. Episode/Timeline authority, path, or storage-recovery failures are never classified as SRT damage and create no recovery SRT.
- The safe review projection exposes the bound Narration Master SHA-256 as a lineage identity, but never its Project-relative audio path. Renderer drafts use that hash only to prevent a draft from an old Master being applied to a regenerated Timeline.
- Storyboard Shots cover the visual range without gaps once the Storyboard stage is complete.
- Every completed Storyboard Shot has exactly one motion.
- Storyboard and Prompt Manifest references publish with their matching DAG success state through one rollback-capable Project mutation. A failed publication never exposes a manifest reference that the DAG did not accept.
- Candidate Images publish through an immutable, content-addressed Candidate Manifest. PNG, JPEG, and WebP provider artifacts are validated and preserved byte-for-byte. Each Shot preserves successful ordinals `1`–`4`, image hashes, dimensions, byte lengths, and the exact generation-input hash; a missing ordinal never renumbers another candidate.
- Candidate choices publish through a separate immutable Selection Manifest bound to the exact Candidate Manifest revision and SHA-256. Every Shot with a successful candidate has exactly one selection; a default selection is the numerically smallest successful ordinal, while a still-valid manual selection survives later Candidate Manifest revisions. Changing a selection never rewrites Candidate or base Timeline authority.
- A Candidate Images desktop projection binds Candidate and Selection data to one stable Project revision. If progressive generation changes the revision during that read, the Production Engine discards the mixed projection and restarts the complete read from the latest revision, with a hard limit of three total attempts; it never publishes a half-old, half-new snapshot.
- A semantic Shot edit may temporarily move the previous Candidate Manifest reference to the Episode's inactive `candidateRebaseSource` while active Prompt/Candidate authority is absent. Its bound Selection Manifest remains attached to that inactive source. The next explicit Prompt publication validates both once, carries forward only unchanged generation-input lineages and still-valid manual choices, then consumes the recovery source. Missing or damaged recovery data is never adopted and cannot invalidate the new Storyboard or Prompt authority.
- Browser submission checkpoints persist `submitting` before the paid click and `submitted` immediately after one unique new task is observed. An unbound CAPTCHA can attach to either a `submitting` or `submitted` checkpoint; the checkpoint contains no click authority. Restart may inspect or adopt durable provider work but never derives a new click permit from disk, and zero or multiple new tasks become `recovery_required` for human inspection. An explicit configuration change may start a new input lineage, but first retires any old paid-submit checkpoint into the independent evidence ledger so the abandoned provider task remains auditable and can never be mistaken for the new input. Project reference bytes remain Main-only until Playwright uploads copied in-memory `FilePayload` values; they never enter Utility transport, Renderer, Project metadata, or DAG state. One call admits at most 16 reference capabilities and 128 MiB in aggregate.
- The desktop Storyboard projection truncates concatenated narration excerpts to 4,096 UTF-16 code units without splitting a surrogate pair; full narration remains authoritative in Timeline.
- Every renderable Storyboard Shot has at least one available Candidate Image and one selected candidate; selection defaults to the first successful ordinal.
- A selected candidate must belong to the same Storyboard Shot.
- Crop rectangles use normalized coordinates from zero to one and remain inside the source image.
- Each crop is interpreted in source-image space: `(source width / source height) × (crop width / crop height)` must equal the Project Primary Aspect Ratio within an absolute tolerance of `0.000001`.
- A slow push-in strictly reduces crop area, a slow pull-out strictly increases it, a horizontal pan preserves width, height, and `y` while changing only `x`, and a vertical pan preserves width, height, and `x` while changing only `y`; normalized geometry comparisons use the same `0.000001` tolerance.
- The four allowed motion values are `slow_push_in`, `slow_pull_out`, `pan_horizontal`, and `pan_vertical`.

## 5. Schema inventory

- `project.schema.json` — frozen Project v2 configuration and manifest.
- `image-generation-config.schema.json` — optional portable Project-local image style configuration at `config/image-generation.json`; absence means the fixed default `二次元仙侠世界`.
- `project-v1.schema.json` — read-only compatibility input for supported development Project v1 manifests; it is never a write target.
- `script-analysis.schema.json` — Agent extraction from one Source Script.
- `narration-master.schema.json` — explicitly locked source-level narration authority.
- `narration-alignment.schema.json` — deterministic P50 binding between Script Analysis narration units, locked spoken text, and provider timing segments.
- `episode.schema.json` — one finalized Source-local Episode slice bound to its Narration Master.
- `character-designs.schema.json` — protagonists, protagonist states, Text Identities, an optional Agent Run provenance ID, and an optional role-reference prompt that is never a Storyboard input.
- `character-reference-generation.schema.json` — one explicit Project-selected JiMeng role-reference submission/recovery state, bound to a Character Design and final prompt hash; it stores no browser credentials or provider payload.
- `character-designer-output.schema.json` — validated Character Designer evidence, 2D Chinese-xianxia visual profiles, and draft identities before product derivation or user edits.
- `character-library-entry.schema.json` — an app-local file-based Character Library Entry. Its optional `libraryEntryId` provenance copied into a Project Character Design is an opaque reusable-entry identity only; it never carries a Library path or creates a live external dependency.
- `timeline.schema.json` — authoritative edit.
- `storyboard.schema.json` — frame-covering visual Shot plan and deterministic motion inputs.
- `prompt-manifest.schema.json` — positive-only JiMeng-ready Prompt items with an empty `negativePrompt`, bound to Storyboard and Character Design authority; legacy non-empty negative fields remain readable but are never submitted.
- `candidate-manifest.schema.json` — immutable successful Candidate Images and their per-Shot generation lineage.
- `selection-manifest.schema.json` — deterministic defaults and explicit user selections bound to one Candidate Manifest authority.
- `final-timeline.schema.json` — immutable 30-fps render authority binding exact Timeline, SRT, rough mix, Storyboard, Candidate, and Selection inputs.
- `render-manifest.schema.json` — content-addressed Shot intermediates plus verified preview/final output metadata bound to one Final Timeline and renderer fingerprint.
- `beat-map.schema.json` — local BGM analysis.
- `agent-profile.schema.json` — portable CLI Installation/model/Skill role binding with Secret Slot requirements, but no secret values, resolved paths, environment mappings, or grants.
- `agent-run.schema.json` — redacted execution record.
- `dag-state.schema.json` — persistent node and interaction state.
- `dag/retired-image-submissions.json` — separate versioned, append-only safe-evidence ledger for browser submission checkpoints superseded by DAG transitions; it contains only opaque IDs, hashes, timestamps, and portable authority fields.
- `delivery-manifest.schema.json` — Delivery Bundle inventory and warnings.

## 6. Script Analysis contract

- Source files are decoded as fatal UTF-8. `startCharacter` is inclusive and `endCharacter` is exclusive; both count UTF-16 code units in the original decoded Source string, matching JavaScript string indexes. They are not UTF-8 byte offsets or Unicode code-point indexes. CRLF is normalized only when canonical content and narration-unit text are compared; spans continue to address the original string.
- The deterministic parser, not the Agent, owns structural sections. A line matching `【标题】` with an optional Chinese or ASCII colon becomes a non-narrated heading. Canonical section IDs, kinds, headings, contents, spans, and joined `narrationText` must match exactly.
- Validation checks `sourceId`, Source SHA-256, and `agentRunId`; IDs are unique across sections, narration units, story beats, and boundaries. Every span is non-empty and inside the Source. Narration units remain ordered, stay inside canonical sections, exactly match their normalized Source slice, and cover every non-whitespace character in narratable sections. Boundary references must name an existing narration unit, including at least one boundary after the final unit. Story-beat and protagonist-evidence spans must also remain inside the Source.
- Resource limits are enforced before or during traversal: 2,000,000 Source UTF-16 code units, 200,000 lines, 200,000 code units per line, 4,096 sections, 50,000 narration units, 20,000 story beats, 20,000 boundary candidates, 1,024 warnings, 250,000 result nodes, 8,000,000 aggregate result-string code units, and depth 16. The Schema further caps protagonist candidates at three and applies per-field bounds.
- Resource, Schema, and semantic failures remain distinct as `script_analysis.resource_limit`, `script_analysis.schema_invalid`, and `script_analysis.semantic_invalid` across Production Engine, Utility Process, Main IPC, Agent Run, and DAG boundaries. Resource limits are non-retryable; Schema and semantic failures are retryable. A Source preflight limit occurs before an Agent Run or DAG attempt starts, so the node remains `ready`; Agent-output validation failures persist the same code and retryability. The Desktop API exposes only the code and retryability; validation issues and raw exceptions do not become UI copy.

## 7. Agent Profile portability and execution

- `agents/profiles.json` stores a declarative runner kind, symbolic CLI Installation ID, model selector, Project Skill IDs and hashes, Project-relative output schema path, permission request, and Secret Slot ID requirements.
- Agent Profile v1 Skill IDs retain the safe legacy contract `^[A-Za-z0-9][A-Za-z0-9_-]*$` with a maximum length of 128. Discovery, runtime staging, and Agent Run audit preserve the exact directory ID without aliases or renaming; path-like, empty, and oversized IDs are rejected, and declared `SKILL.md` frontmatter names must exactly match the directory ID.
- Project Skill packages may contain at most 16 nested directory levels. Discovery and runtime staging share this boundary, reject symbolic links and multiply linked regular files, and verify file identity before and after reading so a Project cannot import host data through a link or link-swap race.
- Executable paths, resolved Skill paths, environment-variable mappings, configured status, Credential Grants, and secret values are application-local and never enter a Project Profile or Agent Run.
- Production admission is an application-local authority evaluated through one provider-neutral rule: the exact resolved CLI Installation must carry the app-issued `production_batch_v1` capability. Main currently issues it only to a canonical Codex Installation after a fresh bounded probe proves an in-stage write and an unreadable outside sentinel. A Project, imported Profile, registry edit, Kimi Installation, or custom Installation cannot request or self-assert the capability.
- An imported Agent Profile remains schema-valid and portable when its referenced Installation is absent or console-only. Production resolution then fails with stable code `agent.cli_production_unavailable`; remapping the Profile to an admitted local Installation is recovery, not Project migration. Kimi and custom Installations remain available only to the interactive Agent console in version one.
- A Secret Slot ID declares a requirement only. Project configuration cannot grant access to a credential or choose how it is injected.
- Interactive sessions are validated local PTY sessions. They may use a selected Profile to choose an Installation or model, but they do not create an isolated stage, inject Profile Skills or schemas, execute the Profile prompt, or release Profile-declared secrets.
- The Production Engine runs in the Utility Process and uses `RemoteBatchAgentRunner` to issue typed resolve/run/cancel reverse RPC to Main. Main owns `LocalBatchAgentRunner`, executable discovery, isolated-stage files, and the CLI child process; neither side persists the runtime execution plan. On a release Utility open, Main first verifies and authorizes the returned Project runtime identity; only then may the internal `project.resume` phase reconcile Agent-runtime authorities (Character Designs, storyboard/prompt artifacts, and Script Analysis) or perform provider-backed recovery. Script Analysis first persists its Agent Run and matching DAG `running` state, then emits `script.analysis.started` with that exact `runId`. A strictly validated `production.cancel` command may bypass the Utility Host's ordinary serial command queue, targets only the expected active Source/run pair, and waits for the original run path to persist the terminal result. Closing the Utility boundary remains a separate lifecycle safety path.
- The Script Analysis runner derives that plan from the validated portable Profile, canonical local executable identity and capabilities, verified Skill hashes, output Schema, model policy, and stage inputs. It first matches the original Project Schema bytes to the execution Profile's expected SHA-256. For Codex, the Adapter then deterministically closes every object, lists every declared property as required, omits Provider-unsupported validation-only keywords, and projects each supported non-object `const` to a single-value `enum` in a temporary strict Provider Schema. A portable `const` plus `enum` is admissible only when the enum contains that exact constant; the temporary output remains the singleton and its resource budget is calculated after projection.
- Exact shipped Script Analysis, Character Designer, and Storyboard Director Schemas use smaller role-specific inference shapes. Storyboard inference contains only creative Shot fields, Character/Text Identity references, and motion type/easing; the Engine supplies Project/source/Episode identities, hashes, Agent Run ID, stable Shot IDs, cadence frames, narration references, aspect ratio, source ratio, and crop-safe geometry. Historical complete outputs remain accepted. Raw collection budgets are enforced before canonical references are filtered, and every hydrated result still passes the original portable Schema and semantic validator, so missing creative fields, wrong Shot counts, invalid coverage, and resource limits fail closed. The temporary inference Schema is staged as `OUTPUT_SCHEMA.json` but never written back to the Project. Only `TASK.json`, the derived Provider Schema, and authorized Skill files enter the isolated stage. Every staged Skill is rehashed with the discovery canonicalizer and matched to its ID binding, while the staged Provider Schema is checked byte-for-byte against the in-memory projection. The complete plan is resolved and compared again after staging, and only the second plan may launch.
- Codex runs under the named `staticcomic_stage` split-filesystem permission profile: only minimal runtime reads plus the isolated workspace root are named, the root is read-only or writable according to the Profile, and sandbox-tool network access is disabled. Every Codex discovery must prove a stage write succeeds while a sibling sentinel remains unreadable. If either condition is not proven, the installation is never registered as available and product batch fails closed.
- D20 implements no Credential Grant. Any non-empty Profile `secretSlotIds` list is rejected before execution, even if the corresponding Secret Store slot is configured. Saved CLI authentication remains owned by the CLI.
- `profile.retryLimit` remains declarative until the DAG scheduler owns general retry policy. D20 does not automatically retry transport failures, cancellations, interruptions, or other failed provider runs. One narrow result-repair exception exists: after a Storyboard window completes with `storyboard_director.schema_invalid` or `storyboard_director.semantic_invalid`, the Storyboard coordinator may immediately execute that same window once more. The failed and replacement executions remain separate Agent Runs linked by `retryOfRunId`; successful earlier windows remain cache-reusable. If the replacement is also invalid, the operation stops and exposes explicit user retry. User cancellation persists one `cancelled` Agent Run, DAG terminal, and Production Event with `retryable: false`. Every other interrupted, failed, or cancelled execution exposes only an explicit retry; each accepted retry creates exactly one Agent Run linked to its predecessor by `retryOfRunId` with an incremented `attempt`. A hard safety ceiling of 10,000 attempts prevents an unbounded chain.
- `继续恢复` is not an Agent reconnect. It is available only when the same Source/Profile/Schema/runtime fingerprint has a succeeded Agent Run whose content-addressed output still exists, matches its recorded hash and Schema, passes Script Analysis semantic validation, and has not yet been published as active Project authority. The Script Analysis rebase itself launches no CLI, creates no Agent Run, and increments no DAG attempt. Opening a Project may repair a published success or expose this resumable result, but never launches a CLI or retries an ephemeral run.
- Agent Run IDs use `agent_run_` plus 1–150 portable ID characters, for a maximum total length of 160 across Run documents, events, `TASK.json`, and Script Analysis references. Usage token counts are non-negative safe integers; provider cost is stored only together with a three-letter uppercase currency code.
- A succeeded Character Designer Agent Run references the exact validated structured output under `agents/outputs/<sha256>.character-designer-output.json` with `schemaId: character-designer-output/v1`; its SHA-256 covers the persisted bytes. The active Character Catalog remains a separate derived artifact referenced by `project.json` and the `characters.extract` DAG output, so Agent evidence survives catalog transformation and later user edits.
- `analysisConfigurationKey` covers the portable Profile and output Schema. The full cache key also covers Source content and the resolved runtime execution fingerprint. Analysis is stale when the Source, Profile/Schema configuration, executable identity/capabilities, selected model policy, or runtime resolution changes. A provider-default result uses the same resolved execution plan across application restarts; restarting alone does not invalidate a validated artifact. A v7 session-bound artifact remains stale after upgrading to v8: only an Adapter-declared compatibility check may offer the user `继续恢复`, after validating the active artifact, exact recorded Run, Source, Profile/Schema, CLI kind/installation/version, and declared prior Adapter version. This pending local recovery blocks narration preview and submission while preserving the unchanged locked Narration Master as authority. The Engine performs that freshness check at every narration command boundary and at the authorized post-open recovery phase; runtime-resolution failure can stale all affected Sources, but one Source's local-read failure stales only that Source. A Project-wide mix of local-recovery and ordinary-stale Sources is committed in one DAG mutation. Explicit resume rebases the local cache without an Agent call, new Agent Run, or attempt increment. After that user-selected rebase, only the same Source's existing narration checkpoint may resume, after its source/analysis/spoken-text hashes still match; it may query or download the already-recorded provider task/file, but never submits a second narration task. It never automatically treats the historical executable/capabilities as proven current.
- Character Designs use the same resolved-runtime freshness rule. Reopen resolves the active Character Designer runtime at most once per Project when succeeded Character nodes exist; an unavailable, invalid, or mismatched `runtime_execution_fingerprint` marks all affected nodes stale through one indexed bulk reconciliation.
- Imported Source revisions, analysis results, and user narration overrides are immutable, content-addressed artifacts. `project.json` atomically changes the active reference; failed writes leave the previous reference and bytes intact. Replacing a Source removes the active override reference without deleting old artifact bytes.
- Kimi satisfies the Adapter contract in tests only; Kimi and custom Installations receive no version-one production capability. Future admission requires an isolated provider HOME; isolation from global MCP configuration, rules, and Skills; an operating-system-enforced stage-only sandbox with a real outside-sentinel probe; an explicit network and credential policy; and an application-owned batch protocol for custom CLIs.

## 8. Narration production and authority

- `get_voice` is an Adapter boundary. The public catalog contains only current Mandarin system voices and already cloned voices, represented by stable voice ID, display name, origin, optional gender, and local audition availability. `voice_generation` results, non-Mandarin system voices, raw Provider payloads, credentials, and endpoints are not portable Project or Renderer data.
- `sources/narration/voice-assets.v1.json` is the versioned portable audition/classification manifest. Each cached `voice-preview.<sha256>.mp3` binds the voice ID, fixed preview-text version, content hash, size, and media type. A checksum-valid hit is replayed locally; local male/female assignments may fill missing Provider gender but must never claim acoustic inference.
- Narration generation is source-scoped. A provider task checkpoint contains only source/analysis/text/configuration hashes, the opaque narration generation ID, normalized settings, and—after they are known—the provider task/file IDs and content-addressed draft references. Normalized settings preserve both the user's `preferredCharactersPerMinute` and the effective `charactersPerMinute`, so a 300 CPM fallback never erases a custom preference. API keys, task tokens, provider URLs, raw responses, and exception text are forbidden.
- `narration.synthesize` remains `running` while the speech task is submitting, polling, or downloading. All formal narration lifecycles share the production DAG's single abortable `tts` slot. Closing the application aborts local network work but preserves resumable polling/downloading checkpoints. After Project identity authorization, restart projects resumable tasks in one DAG scan; an explicit Script Analysis recovery scans only that Source before reading any checkpoint.
- A `submitting` checkpoint with no durable provider task identity is retained when submission may have crossed the side-effect boundary. Restart or submit-response loss atomically moves the node to `failed` with `{ code: "narration.submission_uncertain", retryable: false }`; its exact `narration_generation_*` ID, input hashes, settings, and checkpoint remain available as safety evidence.
- Replacement generation accepts an optional `confirmedUncertainGenerationId` only at the command boundary. It is not a reusable Project grant. Production Engine and DAG mutation both require it to equal the currently retained uncertain generation; missing, malformed, mismatched, unexpected, or stale confirmation fails before provider submission. Starting the replacement consumes the old state by atomically publishing a new `submitting` generation.
- Source replacement, Script Analysis success/recovery/invalidation, narration override edits, and narration invalidation preserve `narration.submission_uncertain`. They also preserve non-retryable `narration.checkpoint_invalid` when a failed narration node has no trustworthy checkpoint. These safety states do not prevent downstream lineage from becoming stale, but neither can be cleared into a paid retry by changing upstream authority.
- When the provider task identity is already durable but the checkpoint-write acknowledgement is lost, the coordinator rereads the checkpoint and proceeds with that exact task. Polling and downloading are restart-resumable; no new submission is created. Automatic uncertain-submit recovery is forbidden until an Adapter supplies a reliable idempotency or exact task-reconciliation contract.
- Provider success is not production authority. Downloaded audio and normalized sentence timings create an immutable draft; `narration.lock` then waits for explicit user approval. Only its succeeded Narration Master reference in `project.json` is authoritative.
- A `ready_to_lock` draft may carry a retime checkpoint with the original provider generation ID/reference, source draft, and requested ratio from 0.75 through 1.25. Local pitch-preserving processing creates a new immutable audio/timestamp pair only when measured duration matches original duration divided by the requested ratio within three frames; repeated adjustment resolves the original source draft instead of processing an already retimed derivative. Failure retains the current playable draft and never mutates a locked Master.
- A formal MiniMax download and its total decoded bundle are each limited to 64 MiB. Provider bytes are streamed to single-instance, app-profile staging, decoded in a worker, then passed Main → Utility as a SHA-256/size/media descriptor. Utility verifies the no-follow single-link file before Project persistence and always releases the staging token, including cancellation or a late response; Main applies a ten-minute abnormal-lifecycle lease. Draft and locked-Master playback use a revocable opaque media capability with Range support and credential-free CORS; Desktop IPC never returns formal audio bytes or Project paths. Renderer does not decode a formal track into full PCM and presents the bounded timing ruler unless a future trusted worker supplies an at-most-192-point derived envelope.
- The Narration Master stores the actual audio checksum, frame-rounded duration at 30 fps, model, voice, measured CPM target, pause settings, media properties, timestamp checksum, and normalized non-overlapping frame segments.
- P50 stores a verified, content-addressed alignment that binds Script Analysis narration units and effective spoken text to the locked Narration Master timing segments. P60 stores Source-local Episode slices; P70 stores one authoritative Timeline plus a byte-for-byte derived SRT per Episode. `project.json` commits only complete artifact triples. Parent directory device/inode identities are checked around every artifact access. New immutable files use path-and-content-bound Project-root stages and no-replace hard links; the captured destination chain is reasserted after the pre-publication boundary and immediately before `link`. After publication but before the reserved stage alias is unlinked, uncertainty retains the owned two-link pair and reports `project.recovery_required`; the destination is never pathname-unlinked. Once the bounded stage unlink has succeeded, a later postcondition failure cannot promise that pair still exists: it preserves the destination and reports `project.recovery_required`. Retry removes only one unique, strictly named, same-inode two-link stage alias after bounded Project-root validation; ambiguous, malformed, active, or link-count-drifted candidates remain untouched. Because Node exposes no directory-descriptor-relative conditional unlink, Project-root stage cleanup is an explicitly bounded pathname operation, not an atomic inode-conditional delete, and recovery may require reopening or manual inspection. A verified damaged derived SRT is never overwritten: repair enters the Project manifest mutation boundary, rereads current authority, and creates a new `subtitles.<sha256>.recovery-<uuid>.srt` only when the current reference is still repairable. Manifest and derived DAG publication complete before that boundary releases, so concurrent repair reads reuse the single published recovery generation.
- When effective spoken text still matches Analysis narration after canonical removal of Unicode whitespace and Unicode punctuation, P50 maps canonical character ranges. This permits provider timestamps that omit punctuation while preserving the original effective-text punctuation in Timeline and SRT; any non-whitespace, non-punctuation mismatch fails closed. Provider timings may split one Analysis unit across adjacent segments or combine adjacent units; `sourceSpan` exists only when both timing boundaries coincide with complete unit boundaries.
- When a user narration override no longer matches immutable Analysis text, P50 uses effective-text-only segments with empty `narrationUnitIds` and no `sourceSpan`. P60 creates one Source-wide Episode rather than inventing semantic boundaries. Reopen derives the expected mapping again from current Analysis, effective text, and Master timings before accepting the saved Alignment.
- Episode compilation persists `running` before work starts, including its complete Source/Analysis/spoken-text/Narration-Master input fingerprint and baseline manifest-authority hash. `attempts` and `maxAttempts` apply only within that exact fingerprint: a same-input retry increments monotonically, while a new Narration Master or other input lineage starts at attempt 1 with no inherited diagnosis. A same-input retry checkpoint may carry the strictly validated optional `previousTerminalProblem`; the running projection still exposes no problem, and reopening an abandoned retry restores that concrete failure instead of replacing it with `episode_timeline.interrupted`. A first abandoned run without a previous failure becomes retryably interrupted. Only publication of verified manifest authority clears the checkpoint and terminal problem.
- Opening a Project reconciles P50/P60/P70 from the manifest and verified alignment/Master bindings in one DAG mutation per locked Source. An unchanged baseline preserves the Source-scoped failed state, while a valid manifest published after that baseline repairs an interrupted DAG to success. Missing or damaged authority rewinds P50 to `ready`, P60 to `pending`, and P70 to `stale`; valid immutable Episode and Timeline bodies remain lazily read.
- A preferred 320 Chinese characters per minute that predicts less than five minutes falls back to 300 before submission. Actual downloaded duration always wins; any remaining difference to 9,000 frames is a non-blocking Manual Padding Gap.
- A preview projection carries the exact normalized voice, preferred/effective rate, pauses, and pronunciation dictionary that produced it. Renderer state presents preview audio only while those settings still match, so a Project refresh cannot relabel stale audio with newly edited settings.
- Changing effective spoken text, the Source Script, voice, pauses, or rate after lock requires explicit confirmation. For settings, confirmation immediately runs a revision-bound domain command before the new Renderer settings are accepted. The command atomically removes the active master reference, marks related Episodes `needs_attention`, and stales transitive DAG dependants; failure rolls the manifest back and retains both the previous settings and authority. Immutable historical bytes remain available for audit.

## 9. BGM analysis and rough-mix authority

- The packaged `古风静态漫bgm.wav` is only a default input. When an Episode has no Beat Map, it is copied and analyzed through the exact same verified P80 contract as a user import; existing plans are authoritative and suppress default insertion.
- P80 verifies and copies each explicitly imported MP3, WAV, or FLAC track into the Episode as `artifact_bgm_<audio-sha256>.<ext>`. The immutable Beat Map binds the exact P70 Timeline SHA-256, locked Narration Master SHA-256, analysis version, track set, ordered beats, energy sections, loudness, a uniformly spaced 2–512-point normalized RMS waveform envelope, bounded snap tolerance, and complete editable mix plan.
- A Beat Map contains at most 32 tracks, 100,000 beats and 10,000 energy sections per track, and 128 clips. Track and clip IDs, content hashes, relative paths, frame ranges, fades, loop duration, section coverage, and media metadata are revalidated on every read; unknown or oversized values fail closed.
- Every imported track, including the packaged default, starts with one high-level narration-length clip. P90 expands loop clips from the track's measured duration: adjacent repetitions overlap by up to 60 frames (bounded for very short tracks), the outgoing/incoming gains fade across the overlap, and the final partial repetition uses the source tail. Narration shorter than one track also uses the source tail. P90 renders that verified lineage with gain and speech ducking into a 48 kHz stereo PCM WAV whose duration equals the P70 Timeline. Neither beat snapping nor rough mixing may move, stretch, or rewrite narration frames.
- A missing, checksum-mismatched, or WAV-metadata-invalid rough mix is a damaged derived artifact, not a loss of P80 authority. Reads return the verified Beat Map and editable plan with `roughMix: null` plus retryable `bgm.mix_invalid`; reopen keeps P80 succeeded and resets P90 to a fresh ready attempt. Regeneration never overwrites or removes the damaged immutable path. When identical output bytes reuse its SHA-256, P90 publishes `rough-mix.<sha256>.recovery-<uuid>.wav` and atomically moves `project.json` authority to that verified recovery artifact. If that recovery artifact later disappears or fails verification while the standard CAS remains damaged, the next regeneration publishes a new recovery UUID rather than retrying the bad standard path.
- Local P90 admits at most 50,000 speech ranges, 256 Mi scheduled clip-sample work units across its two mix passes, a 512 MiB streamed rough-mix output, and a conservatively estimated 512 MiB aggregate canonical-PCM working set for the Narration Master plus referenced tracks. The estimates include loop-expanded clip duration plus both input-container and 48 kHz stereo decode peaks for WAV, MP3, and FLAC and are checked before reading track bytes; exceeding any limit fails nonretryably as `bgm.resource_limit`, preserves the editable plan, and asks the user to reduce tracks or shorten the Episode.
- Main projects content-addressed tracks as bounded `bgm_track_nn` IDs. Renderer plan and audition requests use only those IDs; Main resolves them against the current Project and Timeline revisions before the Engine can save or grant media access. Renderer receives no BGM Project path, media checksum, or content-addressed artifact ID.
- A P80/P90 crash reopens as a retryable `bgm.analysis_interrupted` or `bgm.rough_mix_interrupted` problem. Missing local tools persist a `waiting_for_user` state with actionable Chinese setup copy; no successful artifact is fabricated.

## 10. Final Timeline and render authority

- P140 compiles one immutable `final-timeline/v1` document from the exact P70 Timeline/SRT, P90 rough mix, Storyboard, Candidate Manifest, and Selection Manifest revisions and SHA-256 values. It fixes 30 fps, the Project's single Primary Aspect Ratio, exact 2K dimensions, frame duration, Manual Padding frames, selected image metadata, and normalized motion for every contiguous Shot.
- A selected image is renderable only when its Candidate ID, ordinal, generation-input hash, artifact ID, relative path, byte size, dimensions, media type, and content hash all match current authority. Missing, linked, oversized, replaced, or checksum-invalid input fails before local rendering and never becomes an FFmpeg path error.
- `render-manifest/v1` binds the Final Timeline hash, adapter fingerprint, target-independent render configuration, each Shot input identity, each verified intermediate, and at most one preview plus one final output. Shot intermediates are reusable only when every identity, hash, size, frame count, codec, dimension, and fixed Project path matches.
- Reopen never accepts a Final Timeline or Render Manifest merely because its schema, filename, and own checksum agree. P140 reconstructs strict validation expectations from the current Timeline, Storyboard, Candidate Manifest, and Selection Manifest; P150 binds adapter/configuration to the current `video.render` DAG inputs and derives frame, dimension, codec, audio, and subtitle expectations from that verified Final Timeline. A re-signed self-consistent document with different selected Candidate, adapter, or frame metadata is withheld and its derived DAG authority is reconciled.
- Preview and final are independently named fixed outputs. A final run retains the current preview authority while running, failed, or cancelled; final success retains both. Target-specific attempt counts prevent preview work from consuming the final retry budget.
- Output authority requires exact Timeline frame count and duration, constant 30 fps, Primary-Aspect-Ratio 2K dimensions, H.264 video, 48 kHz stereo AAC audio, and `mov_text` subtitles. The visible burn-in and embedded subtitle track derive from the same bound SRT, while audio consumes the exact P90 rough mix without moving narration frames.
- Public render snapshots contain summaries only. `activeTarget` is non-null only for `preparing`/`running`; `retryTarget` is non-null only for `failed`/`cancelled`. Project-relative paths and manifest hashes stay inside Main/Utility. Renderer playback receives only a revision- and checksum-bound opaque video capability.
- An accepted render start is asynchronous: `preparing` covers Final Timeline compilation and bounded media staging, remains inspectable through the Utility queue, and is cancellable before FFmpeg begins. A pre-begin failure/cancellation or terminal DAG write failure never produces `running` with a null public `runId`: the current coordinator projects a bounded per-Episode `failed`/`cancelled` recovery state until an exact retry durably begins. Project reopen discards that memory-only projection after storage recovery converts any abandoned running node to its persisted interrupted state.
- Cancellation is per run, not adapter lifetime. Verified Shot checkpoints survive cancellation and reopen; a same-input retry reuses them. Manual Padding is an exact, non-blocking gap warning, may exceed the short Source's actual Timeline duration, and never changes the locked narration or Timeline duration.
- JiMeng browser authentication, cookies, and provider state are P120 concerns and are forbidden from Final Timeline, Render Manifest, DAG render checkpoints, public render snapshots, and local P140/P150 prerequisites.

## 11. Delivery Bundle authority

- `delivery-manifest/v1` inventories every copied file by a closed role, canonical bundle-relative POSIX path, media type, byte count, and lowercase SHA-256. Paths cannot be absolute, contain backslashes, empty or traversal segments, or collide after Unicode normalization and case folding. Root `delivery-manifest.json` never lists itself because doing so would create a circular checksum.
- `bundleId` is `delivery_` plus the canonical SHA-256 of exactly the Project ID, Episode ID, Final Timeline SHA-256, Render Manifest SHA-256, final-video SHA-256, and Delivery Contract SHA-256. Creation time, logs, checklist contents, and other derived export bytes never affect this identity, so repeating an unchanged export can reuse the same complete Bundle without recomputing production.
- A public export request binds the expected Project revision, Timeline revision, and final-video SHA-256 visible to the user. Main rejects malformed or extra fields, and ProjectStore compares that SHA-256 with the current verified final output before any Bundle write; a same-Timeline rerender therefore makes an older Final workspace request fail with `delivery.authority_changed`. Paths and Render Manifest revisions remain Main/Utility-only.
- A complete manifest contains the final MP4, Narration Master metadata and audio, imported BGM tracks, Beat Map and the P90 rough/final mix, SRT, base and Final Timelines, Storyboard, Prompt/Candidate/Selection/Render manifests, every Candidate Image, Agent run and event records, production log, and Chinese checklist. Project metadata, narration timestamps, and each Agent Run's structured output travel as additional explicit roles; neither browser cookies nor external provider credentials are valid roles.
- Manual Padding is a single `manual_padding_required` warning with its exact positive frame count and `blocking: false`. Warning codes and message keys are closed, and duplicate warning conditions are invalid.
- A published manifest requires successful Schema, file-presence, playable-video, output-properties, and secret-scan results plus the check time. Any false verification result aborts export and is recorded as a DAG problem/event instead of publishing a Delivery Manifest.
- `logs/production.jsonl` is replayed without truncating its cursor history. The implementation bounds one log at 64 MiB and 131,072 records, and the compatibility frontier requires 65,536 valid records to reopen with room for the new `project.opened` and `project.closed` events. A persisted Delivery `started` without `completed`, `failed`, or `recovered` is converted to `failed` during Project open, before any UI query.
- P160 media verification is descriptor-bound: the SHA-256 reads and ffprobe observe one already-opened, single-link regular file. Bundle writes and publication are directory-descriptor-relative macOS operations; failure to load that boundary is a blocking Delivery error and never enables a pathname fallback. Crash and failed-export stages are atomically retained under the reserved `.delivery-bundle-retained-*` prefix rather than recursively deleted during normal Project open.

## 12. Migration

`project.json` is frozen at `schemaVersion: 2`. This version number belongs only to the Project manifest: `dag/state.json` deliberately remains `schemaVersion: 1` with `graphVersion: static-comic-production-v1`. A Project migration must not rewrite the production graph version or infer that every document in the package shares the Project manifest's version.

The image style is deliberately not added to frozen Project v2. New Projects persist one closed `image-generation-config/v1` companion at `config/image-generation.json`; older Projects without it deterministically use `二次元仙侠世界`. The Prompt Manifest and its image-generation configuration hash bind the effective style used for generated prompts.

The supported Project v1 frontier is finite and fixture-backed. It includes the exact empty Ticket 01 manifest with its five provisional `profile_*` IDs, plus the writer-produced BGM, Storyboard, and Ticket 12 final manifest shapes. Migration maps only those five exact provisional IDs to their `agent_profile_*` successors. Final-shape v1 Projects retain the same Agent Profile IDs and all other authority fields. Ticket 03 and Ticket 04 could persist up to 10,000 Source Scripts, so the v1 reader and v2 compatibility reader retain that historical ceiling. New imports are capped separately at 128 Source Scripts; widening the reader does not reopen the old writer limit.

The Project Store classifies `project.json` before taking a writer lock, running recovery, loading providers, or creating package directories. Classification is a 64 MiB-bounded, no-follow, single-link read; that ceiling covers a schema-valid 10,000-Source historical manifest with every optional Source authority populated. A supported v1 Project then follows one durable transaction relative to a single already-open Project-directory descriptor:

1. Create an exclusive, byte-identical `project.json.backup-v1-<sha256>` in the Project root and sync both file and directory.
2. Serialize the v2 result into a same-directory owned stage and bind its device, inode, byte count, and SHA-256.
3. Reopen and validate the backup, stage, and current v1 authority without following links.
4. Atomically replace `project.json`, verify the published identity and all held authorities, and sync the Project directory. A post-replacement fault is rolled back inside the same native transaction before failure is returned.
5. Publish and sync one canonical committed record binding the old/new SHA-256 values and the exact backup, stage, and rollback names, then repeat all five held-name checks after the final sync before reporting success.

Retry is idempotent only before migration evidence exists: an identical existing backup is reused and a conflicting backup is never overwritten. Once creation of a hidden stage or backup temporary file begins, any uncertain failure immediately reports `project.recovery_required`; reopening cannot allocate more evidence. A failure before publication leaves the active `project.json`, DAG, Agent Profiles, runs, artifacts, and Delivery material unchanged. macOS does not provide an inode-conditional unlink, so the transaction never performs a pathname-based cleanup that could delete a concurrently substituted authority. A successful migration retains exactly one identity-bound stage, rollback copy, and committed record; every later writable v2 open validates that record and the immutable backup/stage/rollback hashes through the native directory-descriptor boundary before recovery writes. The committed record attests to the initial published v2 SHA-256 but does not freeze mutable `project.json`: later schema-valid writer updates remain reopenable. Evidence without one exact committed set remains recovery-required even if `project.json` is syntactically valid v2. Reconciliation of a historical Project's missing Source nodes is one bounded DAG transaction: up to 10,000 Sources create 30,000 nodes in one revision under the 64 MiB DAG ceiling. Source projections and Episode indexes build one DAG index per query; analysis-artifact reads use an eight-worker bound, and multi-Source invalidation uses one indexed dependency traversal and one atomic DAG mutation. Delivery audit collection reuses the same 64 MiB DAG ceiling. Provider Adapters never classify or migrate domain documents.

A syntactically safe Project header with `schemaVersion > 2` and a canonical Project ID (`project_` plus ASCII letters, digits, `_`, or `-`, at most 160 characters total) opens as a zero-write `read_only_compatibility` session. It exposes only Project identity, title, canonical package path, format versions, a safe snapshot, and close. It does not acquire `project.lock`, repair orphan stages, append or replay another Project's events, start providers, reconcile the DAG, or expose writable production queries. Every mutation and unsupported query fails with stable code `project.read_only`. The UI tells the user to update the app or open another Project; closing this session changes no Project byte.

Agent Run documents/events and Script Analysis artifacts begin production at `schemaVersion: 2`. Their Ticket 02 v1 Schemas were provisional and no runtime producer persisted those artifacts, so there is no v1 runtime data to migrate. Agent Profile remains at v1 and keeps its backward-compatible reader boundary.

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
- Secret values, executable paths, resolved Skill paths, secret-to-environment mappings, and Credential Grants are forbidden in Project contracts. A Project may persist Secret Slot IDs only as requirements; configured status and grants remain application-local.
- Writes use `document.tmp` followed by `fsync` and atomic rename. The previous valid document is retained until the replacement succeeds.
- One portable Project contains at most 128 Source Scripts. This is the validated whole-Project capacity for the single-file manifest, DAG, and Agent Run recovery model; larger libraries are split into independent Projects.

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
│       └── source_<id>.<source-sha256>.<master-sha256>.master.json
├── characters/
│   ├── source_<id>.<source-sha256>.<catalog-sha256>.character-designs.json
│   └── references/
├── episodes/
│   └── episode_<id>/
│       ├── episode.json
│       ├── narration/
│       │   ├── master.wav
│       │   └── provider-timestamps.json
│       ├── timeline.json
│       ├── subtitles.srt
│       ├── bgm/
│       │   ├── beat-map.json
│       │   └── rough-mix.wav
│       ├── images/
│       │   └── shot_<id>/
│       │       ├── candidate_01.png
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
    └── <timestamp>/
```

## 3. Authority and derivation

```mermaid
flowchart LR
    S["Source Script"] --> A["Immutable Script Analysis"]
    A --> E["Effective narration text\noptional user override"]
    E --> N["Narration Master"]
    N --> T["Timeline"]
    T --> SRT["SRT"]
    T --> SB["Storyboard Shots"]
    T --> MIX["BGM mix"]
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
- A subtitle-only text edit invalidates SRT and render, not narration, unless it changes spoken content.
- A BGM selection edit invalidates Beat Map, rough mix, Storyboard Shots that snapped to beats, Timeline compilation, and render.
- A Character Design or prompt edit invalidates only affected image jobs, selections, and renders.
- A Candidate Image selection edit invalidates only affected render nodes.
- A Primary Aspect Ratio is immutable. A different ratio requires a new Project.

## 4. Timeline invariants

- `durationFrames` equals the Narration Master duration rounded to the nearest frame, unless a user-created manual edit explicitly extends the Timeline.
- `startFrame` is inclusive and `endFrame` is exclusive.
- Every interval has `endFrame > startFrame`.
- Narration segments do not overlap and remain ordered.
- Subtitle events do not overlap by default; an explicit style mode is required to change that rule.
- Storyboard Shots cover the visual range without gaps once the Storyboard stage is complete.
- Every completed Storyboard Shot has exactly one motion.
- Every renderable Storyboard Shot has at least one available Candidate Image and one selected candidate; selection defaults to the first successful ordinal.
- A selected candidate must belong to the same Storyboard Shot.
- Crop rectangles use normalized coordinates from zero to one and remain inside the source image.
- The four allowed motion values are `slow_push_in`, `slow_pull_out`, `pan_horizontal`, and `pan_vertical`.

## 5. Schema inventory

- `project.schema.json` — Project configuration and manifest.
- `script-analysis.schema.json` — Agent extraction from one Source Script.
- `narration-master.schema.json` — explicitly locked source-level narration authority.
- `character-designs.schema.json` — protagonists, protagonist states, and Text Identities.
- `character-designer-output.schema.json` — validated Character Designer evidence and draft identities before product derivation or user edits.
- `timeline.schema.json` — authoritative edit.
- `beat-map.schema.json` — local BGM analysis.
- `agent-profile.schema.json` — portable CLI Installation/model/Skill role binding with Secret Slot requirements, but no secret values, resolved paths, environment mappings, or grants.
- `agent-run.schema.json` — redacted execution record.
- `dag-state.schema.json` — persistent node and interaction state.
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
- A Secret Slot ID declares a requirement only. Project configuration cannot grant access to a credential or choose how it is injected.
- Interactive sessions are validated local PTY sessions. They may use a selected Profile to choose an Installation or model, but they do not create an isolated stage, inject Profile Skills or schemas, execute the Profile prompt, or release Profile-declared secrets.
- The Production Engine runs in the Utility Process and uses `RemoteBatchAgentRunner` to issue typed resolve/run reverse RPC to Main. Main owns `LocalBatchAgentRunner`, executable discovery, isolated-stage files, and the CLI child process; neither side persists the runtime execution plan. In D20, cancellation is an internal safety boundary only: closing the Utility reverse-RPC boundary rejects its pending request and stops the corresponding Main-owned local run. There is no user-facing Production Engine cancel command.
- The Script Analysis runner derives that plan from the validated portable Profile, canonical local executable identity and capabilities, verified Skill hashes, output Schema, model policy, and stage inputs. It copies only `TASK.json`, `OUTPUT_SCHEMA.json`, and authorized Skill files into an isolated temporary stage. Before provider launch, every staged Skill is rehashed with the discovery canonicalizer and matched to its ID binding, while the staged output Schema is matched to the execution Profile's expected SHA-256. The complete plan is resolved and compared again after staging, and only the second plan may launch.
- Codex runs under the named `staticcomic_stage` split-filesystem permission profile: only minimal runtime reads plus the isolated workspace root are named, the root is read-only or writable according to the Profile, and sandbox-tool network access is disabled. Every Codex discovery must prove a stage write succeeds while a sibling sentinel remains unreadable. If either condition is not proven, the installation is never registered as available and product batch fails closed.
- D20 implements no Credential Grant. Any non-empty Profile `secretSlotIds` list is rejected before execution, even if the corresponding Secret Store slot is configured. Saved CLI authentication remains owned by the CLI.
- `profile.retryLimit` remains declarative until the DAG scheduler owns retry policy. D20 does not automatically retry a failed provider run. Each user-initiated retry creates a new Agent Run linked to its predecessor by `retryOfRunId` and incremented `attempt`; a hard safety ceiling of 10,000 attempts prevents an unbounded manual chain.
- Agent Run IDs use `agent_run_` plus 1–150 portable ID characters, for a maximum total length of 160 across Run documents, events, `TASK.json`, and Script Analysis references. Usage token counts are non-negative safe integers; provider cost is stored only together with a three-letter uppercase currency code.
- A succeeded Character Designer Agent Run references the exact validated structured output under `agents/outputs/<sha256>.character-designer-output.json` with `schemaId: character-designer-output/v1`; its SHA-256 covers the persisted bytes. The active Character Catalog remains a separate derived artifact referenced by `project.json` and the `characters.extract` DAG output, so Agent evidence survives catalog transformation and later user edits.
- `analysisConfigurationKey` covers the portable Profile and output Schema. The full cache key also covers Source content and the resolved runtime execution fingerprint. Analysis is stale when the Source, Profile/Schema configuration, executable identity/capabilities, selected model policy, or provider-default process session changes, or when the runtime can no longer be resolved. A provider-default result may be reused within one application session but becomes stale after restart.
- Character Designs use the same resolved-runtime freshness rule. Reopen resolves the active Character Designer runtime at most once per Project when succeeded Character nodes exist; an unavailable, invalid, or mismatched `runtime_execution_fingerprint` marks all affected nodes stale through one indexed bulk reconciliation.
- Imported Source revisions, analysis results, and user narration overrides are immutable, content-addressed artifacts. `project.json` atomically changes the active reference; failed writes leave the previous reference and bytes intact. Replacing a Source removes the active override reference without deleting old artifact bytes.
- Kimi satisfies the Adapter contract in tests only. The product runtime resolver rejects Kimi batch execution until a stage-only operating-system sandbox, isolated Kimi home, and global MCP isolation are available.

## 8. Narration production and authority

- Narration generation is source-scoped. A provider task checkpoint contains only source/analysis/text/configuration hashes, the provider task/file IDs, normalized settings, and content-addressed draft references. Normalized settings preserve both the user's `preferredCharactersPerMinute` and the effective `charactersPerMinute`, so a 300 CPM fallback never erases a custom preference. API keys, task tokens, provider URLs, raw responses, and exception text are forbidden.
- `narration.synthesize` remains `running` while the MiniMax task is submitting, polling, or downloading. All formal narration lifecycles share the production DAG's single abortable `tts` slot. Closing the application aborts local network work but preserves a resumable polling/downloading checkpoint. Restart projects resumable tasks in one DAG scan; submitting checkpoints without a saved provider task ID are removed and marked retryably failed together in one atomic mutation instead of risking duplicate billing or per-Source rewrite amplification.
- Provider success is not production authority. Downloaded audio and normalized sentence timings create an immutable draft; `narration.lock` then waits for explicit user approval. Only its succeeded Narration Master reference in `project.json` is authoritative.
- A formal MiniMax download and its total decoded bundle are each limited to 64 MiB. Provider bytes are streamed to single-instance, app-profile staging, decoded in a worker, then passed Main → Utility as a SHA-256/size/media descriptor. Utility verifies the no-follow single-link file before Project persistence and always releases the staging token, including cancellation or a late response; Main applies a ten-minute abnormal-lifecycle lease. Draft and locked-Master playback use a revocable opaque media capability with Range support and credential-free CORS; Desktop IPC never returns formal audio bytes or Project paths. Renderer does not decode a formal track into full PCM and presents the bounded timing ruler unless a future trusted worker supplies an at-most-192-point derived envelope.
- The Narration Master stores the actual audio checksum, frame-rounded duration at 30 fps, model, voice, measured CPM target, pause settings, media properties, timestamp checksum, and normalized non-overlapping frame segments.
- A preferred 320 Chinese characters per minute that predicts less than five minutes falls back to 300 before submission. Actual downloaded duration always wins; any remaining difference to 9,000 frames is a non-blocking Manual Padding Gap.
- A preview projection carries the exact normalized voice, preferred/effective rate, pauses, and pronunciation dictionary that produced it. Renderer state presents preview audio only while those settings still match, so a Project refresh cannot relabel stale audio with newly edited settings.
- Changing effective spoken text, the Source Script, voice, pauses, or rate after lock requires explicit confirmation. For settings, confirmation immediately runs a revision-bound domain command before the new Renderer settings are accepted. The command atomically removes the active master reference, marks related Episodes `needs_attention`, and stales transitive DAG dependants; failure rolls the manifest back and retains both the previous settings and authority. Immutable historical bytes remain available for audit.

## 9. Migration

The Project Store owns migrations. Opening a newer unsupported schema is read-only and shows a clear upgrade requirement. Opening an older supported schema creates a backup of the affected document, migrates into a temporary file, validates the new version, and then atomically replaces it. Provider Adapters never migrate domain documents.

Agent Run documents/events and Script Analysis artifacts begin production at `schemaVersion: 2`. Their Ticket 02 v1 Schemas were provisional and no runtime producer persisted those artifacts, so there is no v1 runtime data to migrate. Agent Profile remains at v1 and keeps its backward-compatible reader boundary.

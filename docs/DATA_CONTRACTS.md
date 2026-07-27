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

## 2. Project package

```text
ProjectName.staticcomic/
├── project.json
├── project.lock                         # present only while open for writing
├── sources/
│   ├── source_<id>.txt
│   └── analysis/
│       └── source_<id>.analysis.json
├── characters/
│   ├── designs.json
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
│   └── runs/
│       ├── run_<id>.json
│       └── run_<id>.events.jsonl
├── dag/
│   ├── definition.snapshot.json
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
    S["Source Script"] --> N["Narration Master"]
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
- `character-designs.schema.json` — protagonists, protagonist states, and Text Identities.
- `timeline.schema.json` — authoritative edit.
- `beat-map.schema.json` — local BGM analysis.
- `agent-profile.schema.json` — portable CLI Installation/model/Skill role binding with Secret Slot requirements, but no secret values, resolved paths, environment mappings, or grants.
- `agent-run.schema.json` — redacted execution record.
- `dag-state.schema.json` — persistent node and interaction state.
- `delivery-manifest.schema.json` — Delivery Bundle inventory and warnings.

## 6. Agent Profile portability and execution

- `agents/profiles.json` stores a declarative runner kind, symbolic CLI Installation ID, model selector, Project Skill IDs and hashes, Project-relative output schema path, permission request, and Secret Slot ID requirements.
- Executable paths, resolved Skill paths, environment-variable mappings, configured status, Credential Grants, and secret values are application-local and never enter a Project Profile or Agent Run.
- A Secret Slot ID declares a requirement only. Project configuration cannot grant access to a credential or choose how it is injected.
- D10 interactive sessions are validated local PTY sessions. They may use a selected Profile to choose an Installation or model, but they do not create an isolated stage, inject Profile Skills or schemas, execute the Profile prompt, or release Profile-declared secrets.
- A later batch Agent Runner must derive an ephemeral `ProfileExecutionPlan` from the validated portable Profile, resolved local Installation, current Skill discovery and hashes, stage inputs, and local Credential Grants. Only that plan may materialize an isolated stage and a credential-scoped child environment; the plan itself is not persisted in the Project.

## 7. Migration

The Project Store owns migrations. Opening a newer unsupported schema is read-only and shows a clear upgrade requirement. Opening an older supported schema creates a backup of the affected document, migrates into a temporary file, validates the new version, and then atomically replaces it. Provider Adapters never migrate domain documents.

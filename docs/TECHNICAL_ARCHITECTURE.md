# Technical architecture

## 1. Outcome

The first product is a packaged macOS desktop application that can be configured with local credentials, can control a dedicated Chrome window, and can execute the entire production DAG without a hosted backend or application database.

The implementation optimizes for four things, in order:

1. Recoverable end-to-end delivery.
2. Low human and token cost.
3. Clear stage visibility.
4. Replaceable external providers.

## 2. Chosen stack

- Electron for the macOS host and packaging.
- React and TypeScript for the Renderer.
- A sandboxed Renderer with `contextIsolation` and a narrow preload bridge.
- An Electron utility process for the Production Engine so domain work cannot freeze the window.
- A `LocalBatchAgentRunner` in Electron Main, where local executable discovery and child-process authority remain outside the Utility sandbox; the Utility reaches it through a bounded reverse-RPC Adapter.
- Node child processes for authorized CLI surfaces and FFmpeg-compatible tools. Version-one production batch execution admits only an application-local CLI Installation carrying the app-issued `production_batch_v1` capability; Main currently issues it only to a canonical Codex Installation after a fresh real permission probe. Codex, Kimi, and custom CLIs may also run as user-controlled interactive PTY sessions, while Kimi and custom CLIs remain console-only.
- Playwright connected to a dedicated external Google Chrome profile.
- JSON Schema as the runtime contract and TypeScript types generated or checked from the same contracts.
- Vitest for domain and integration behavior, Playwright for packaged Electron journeys, and deterministic media fixtures for render tests.
- pnpm as the repository package manager.

The first prototype does not use SwiftUI. The reason is recorded in ADR 0001.

## 3. Process topology

```mermaid
flowchart LR
    U["User"] --> R["Electron Renderer\nReact + TypeScript"]
    R -->|"typed IPC"| M["Electron Main\nwindow, dialogs, secret bridge"]
    M -->|"commands / queries / events"| E["Utility Process\nProduction Engine"]
    M --> L["LocalBatchAgentRunner\nlocal process authority"]

    E --> P["Project Store\nportable files"]
    E --> D["DAG Scheduler"]
    D --> A["RemoteBatchAgentRunner\nUtility proxy"]
    D --> T["Narration Adapter"]
    D --> B["BGM + Timeline"]
    D --> J["Browser Image Generator"]
    D --> F["Render Engine"]

    A -->|"reverse RPC\nresolve / run\nboundary-close cancellation"| L
    L --> C["Codex CLI"]
    L -. "Adapter contract only;\nproduct batch disabled" .-> K["Kimi CLI"]
    T --> MM["MiniMax API"]
    J --> CH["Dedicated external Chrome\nJiMeng"]
    F --> FF["FFmpeg / ffprobe"]
```

### Crash boundaries

- A Renderer crash loses only transient presentation state; it rehydrates from a Project snapshot and event cursor.
- A utility-process crash is restarted by Electron Main. The Production Engine reopens the Project, finds interrupted nodes, and resumes only from persisted checkpoints.
- Utility shutdown closes the reverse-RPC boundary and cancels any Main-owned batch run associated with that Utility request. This lifecycle cleanup is distinct from the user-facing Script Analysis stop path: a strictly validated `production.cancel` command bypasses only the Utility Host's ordinary serial command queue, binds the expected Source and `runId`, and cannot cancel a successor run.
- A CLI, Chrome, MiniMax, or FFmpeg failure is an Adapter failure scoped to one DAG node or item, not an application crash.
- Project writes use temporary files plus atomic rename. A partially written document is never treated as current.

## 4. Public Production Engine seam

The Design-It-Twice exercise produced three independent proposals. All converged on a command/query/event interface. The selected public shape is intentionally small:

```ts
interface ProductionEngine {
  execute(command: ProductionCommand): Promise<CommandReceipt>;
  inspect<Q extends ProductionQuery>(query: Q): Promise<QueryResult<Q>>;
  events(scope: EventScope): AsyncIterable<ProductionEvent>;
}
```

### Invariants

- The target command contract separates acceptance from terminal completion. D20 keeps `production.run` backward-compatible by awaiting Script Analysis before returning its receipt; its ordered `ProductionEvent` stream remains live while that request is pending.
- Before `script.analysis.started` becomes observable, the matching Agent Run and DAG `running` state are durable. Its event carries the active `runId`; `production.cancel` addresses that exact run while the original `production.run` path remains the sole writer of its succeeded, failed, or cancelled terminal state.
- Every command has an idempotency key or command ID.
- Every snapshot has a revision and event cursor.
- The UI reads a snapshot, then subscribes after that cursor without losing intervening events.
- Long work ends only with an observed completed, failed, cancelled, or waiting-for-user event.
- Human interaction is one protocol whether its source is a CLI question, missing key, Chrome verification, or business warning.
- Secret values never enter Production Engine commands, snapshots, events, or Project documents. A Project-level Secret Slot requirement is not authority to release that secret.
- The UI receives projected views, not raw Project documents or provider SDK objects.

The internal Adapter registry is not a public plugin system in version one. A new public seam is introduced only after two genuine implementations need to vary at that seam.

## 5. Deep modules

### Production Engine

**Interface:** execute commands, inspect projections, observe events.
**Hides:** DAG topology, transactions, recovery, provider routing, invalidation, interaction, and concurrency.

### Project Store

**Interface:** open/create a Project, atomically read/write versioned documents, append events, resolve artifacts, acquire a writer lock.
**Hides:** package layout, migration, temporary paths, hashing, and corruption recovery.

Project format classification precedes every mutable open. The Store performs one bounded, no-follow, single-link read of `project.json` before it can take `project.lock`, run recovery, create missing directories, append events, or resolve a provider. The Project-document ceiling is 64 MiB, large enough for the maximum frozen 10,000-Source v1 shape while remaining explicitly bounded. Project v2 enters the normal writer session only after the lock-held native evidence gate succeeds. A supported Project v1 first receives an exclusive byte-identical backup, migrates through a same-directory validated stage, and atomically publishes v2; a second read under the writer lock detects a classification-to-lock race. Migration creation, verification, replacement, rollback, and committed-record publication are relative to one already-open Project-directory descriptor in the packaged macOS helper, so an ancestor-path substitution cannot redirect a write. The helper holds and verifies the original, backup, stage, rollback, and committed-record identities through the final sync and performs a verified rollback before reporting any earlier failure. Because Darwin has no inode-conditional unlink, it deliberately retains a bounded evidence set instead of risking pathname cleanup. Successful evidence is exactly stage + rollback + one committed record that canonically binds old/new hashes and names; later gates verify the immutable evidence while treating the published v2 hash as a commit attestation, not a permanent lock on normally mutable `project.json`. Any other evidence shape is recovery-required, including a syntactically valid v2 Project without committed proof. The historical compatibility set is frozen by Ticket 01, BGM, Storyboard, and Ticket 12 fixtures. Readers preserve the development-era 10,000-Source ceiling, while the released writer rejects new imports after 128.

A Project whose safe header declares a version newer than v2 enters a separate `read_only_compatibility` session. Its Project ID uses the same canonical ASCII grammar and 160-character ceiling as Store, Utility, Main, and Schema. That session has no Project writer, persisted event log, DAG recovery, provider lifecycle, or ordinary production projection; entering it resets prior Project event history and delivery lifecycle indexes in memory without ending live subscribers. The Production Engine exposes only its compatibility snapshot, runtime identity, and close; all mutations and unsupported queries return `project.read_only`. Runtime identity includes the Project schema version so restart recovery cannot substitute a future-format Project with a v2 package at the same path. Renderer routes this snapshot to a dedicated compatibility screen and never mounts the production workspace or adds a second recovery action.

Project and DAG versions are independent contracts. `project.json` writes only `schemaVersion: 2`, while `dag/state.json` remains `schemaVersion: 1` and `graphVersion: static-comic-production-v1`; migrating the Project manifest does not rewrite the graph. Reopening a historical high-cardinality Project registers all missing per-Source DAG triplets in one validated atomic revision instead of one rewrite per Source. Multi-Source invalidation builds one node/dependency index, performs one multi-root traversal, and commits at most one DAG revision while preserving still-current analysis roots. Project Sources and Episode Index projections each reuse one indexed DAG snapshot; optional artifact reads use bounded worker pools and empty Sources trigger no artifact I/O. Delivery audit collection uses the same 64 MiB DAG ceiling as the Store. The DAG authority remains bounded at 64 MiB, which covers the frozen 30,000-node compatibility frontier.

### DAG Scheduler

**Target interface:** run a target result for a Project or Episode, cancel, resume, retry failed items, and invalidate dependents. D20 implements persisted Source-analysis state and invalidation, but not this general scheduler command surface.
**Hides:** topological ordering, frontier selection, node concurrency, checkpoints, cache keys, and stale propagation.

Until the general scheduler owns retry policy, the Storyboard coordinator owns one bounded result-repair rule at its existing window orchestration boundary: only `storyboard_director.schema_invalid` and `storyboard_director.semantic_invalid` may re-execute the current window once. This does not retry transport, authentication, cancellation, timeout, persistence, or other Agent failures, and it never restarts already collected windows.

### Batch Agent Runner

**Interface:** execute an ephemeral `ProfileExecutionPlan` with validated stage inputs and a Project-relative output contract.
**Hides:** CLI arguments, JSONL parsing, model flags, isolated-stage construction, Skill materialization, timeouts, result validation, and credential-scoped environments.

D20 implements this boundary for Script Analysis with two concrete halves. `RemoteBatchAgentRunner` lives beside the Production Engine in the Utility Process and sends typed resolve, run, and exact-run cancellation requests to Electron Main. Main owns `LocalBatchAgentRunner`, local executable discovery, stage creation, CLI child processes, and local timeout/cancellation control. A user stop targets only the reverse-RPC request mapped to the expected `runId`; the request remains pending so its original execution path records the terminal audit, DAG state, and event. Closing the Utility boundary instead drops the transport request and performs lifecycle cleanup. The release Utility opens Project files before Main accepts reverse RPC; it therefore completes a Project identity handshake first, and only then sends its internal `project.resume` command. Agent-runtime-dependent reconciliation—including Character Designs, storyboard/prompt artifacts, Script Analysis freshness, and provider-backed recovery—runs only in that second phase. Before execution Main derives a runtime-only plan from the portable Agent Profile, application-local CLI Installation, verified Project Skill hashes, output Schema, and stage inputs. The runner verifies the original Project Schema bytes against the execution Profile hash, then lets the Codex Adapter compile a deterministic strict Provider Schema in which every object is closed, every declared property is required, Provider-unsupported validation-only keywords are omitted, and each supported non-object `const` becomes a single-value `enum`. If a portable node has both `const` and `enum`, the latter must contain the exact constant and the Provider Schema still emits only that singleton; the adapter budgets the emitted enum rather than the discarded alternatives.

Exact shipped Script Analysis, Character Designer, and Storyboard Director contracts instead receive role-specific inference Schemas. Storyboard inference contains only creative Shot fields, Character/Text Identity references, and motion type/easing. The Production Engine derives each role's schema version, identities, hashes, stable IDs, source spans or frame boundaries, narration references, aspect ratio, and crop-safe motion geometry locally as applicable, then applies the unchanged portable Schema and semantic validator. Only that temporary inference Schema is staged as `OUTPUT_SCHEMA.json`, alongside `TASK.json` and authorized Skill copies; the portable Schema remains the post-run validation authority and is never rewritten. Executable paths, resolved Skill paths, environment mappings, and secret values never enter the Project package. Every staged Skill is canonically rehashed against its ID binding, and the derived staged Schema is byte-verified before provider launch. The resolved executable identity, capabilities, Profile, Schema, Skills, model policy, and Adapter version contribute to the execution fingerprint, so a provider-default execution plan remains stable across an application restart. An Adapter may separately declare validated historical artifact compatibility, but the Engine exposes that only as an explicit local `继续恢复`; historical executable/capabilities are never silently considered current. The complete runtime plan is resolved and compared again after staging, and the second resolved plan is the one launched.

Production admission is a provider-neutral application-local check at this seam: the exact resolved Installation must carry `production_batch_v1`. Main may issue that capability only from its own fresh discovery evidence; a Project, imported Agent Profile, user-edited registry record, Kimi Installation, or custom Installation cannot request or assert it. An imported Profile remains a valid portable document when its referenced local Installation is missing or console-only; production resolution fails with `agent.cli_production_unavailable` until the user selects an admitted Installation.

Script Analysis continuation is file-backed rather than process-backed. Reopen evaluates the terminal lineage head against the current Source/Profile/Schema/runtime fingerprint and validates the content-addressed output before offering an action. A complete unpublished result can be explicitly resumed with zero Agent calls, zero new Agent Runs, and no attempt increment. A failed, interrupted, cancelled, missing, or invalid result can only be explicitly retried, creating one linked successor run. The open phase itself never launches a CLI or retries an Agent run; after its identity handshake, it may resume an already-persisted narration task only when the current hashes still match, and never submits a new narration task.

### Interactive Agent Console

**Interface:** open, resize, write to, and stop a PTY session for a validated application-local CLI Installation.
**Hides:** PTY lifecycle, terminal arguments, session identifiers, cancellation, and output redaction.

D10 implements this console separately from batch Profile execution. A selected Profile may help choose an Installation or model, and the user may explicitly select an interactive Codex, Kimi, or custom Installation independently of production admission. The console does not create an isolated stage, inject Profile Skills or an output schema, execute the Profile prompt, or release Profile-declared Secret Slots.

### Narration Pipeline

**Interface:** preview or synthesize narratable text into audio plus sentence timing, then lock a Narration Master.
**Hides:** MiniMax `get_voice` catalog retrieval, Mandarin/system and cloned-voice projection, audition-cache persistence, task polling, rate calibration, temporary URLs, download, pauses, retries, metadata normalization, and local FFmpeg retiming.

Preview identity includes the normalized voice, preferred/effective rate, pauses, and pronunciation dictionary. Downloaded drafts retain the preferred rate separately from the effective fallback rate, and lock performs a final Source/analysis/spoken-text authority comparison before committing the master.

The provider-neutral voice catalog exposes only stable IDs, display names, system/cloned origin, language eligibility, optional gender, and a revocable local audition capability. MiniMax response fields and credentials do not cross into Renderer. Audition bytes and a versioned manifest are stored inside the portable Project; a cached checksum-valid audition avoids another provider call. Provider-unclassified voices are never classified acoustically—the user may assign male or female locally.

Whole-draft speed adjustment is allowed only for a complete unlocked draft. The local retime adapter uses pitch-preserving audio processing, derives a new immutable generation, verifies that measured output duration matches the requested ratio within a three-frame codec tolerance, and scales every sentence boundary against that measured duration. Its checkpoint retains the original provider draft as the source, so repeated adjustments are absolute rather than compounding. A locked Narration Master is never rewritten.

The public seam is provider-neutral and treats a request that may have crossed the paid submit boundary without a durable task identity as an **Uncertain Narration Submission**. That state retains its generation checkpoint, exposes no ordinary retry, and can be replaced only by an exact generation-bound user confirmation that the domain validates atomically before calling an Adapter. Upstream invalidation may stale derived narration lineage, but it cannot erase uncertain-submit or invalid-checkpoint safety evidence.

### Timeline Compiler

**Interface:** compile a locked Narration Master, aligned text, Beat Map, Storyboard Shots, image selections, and output settings into one valid Timeline.
**Hides:** frame rounding, overlap rules, beat snapping, subtitle segmentation, and derived SRT.

### Browser Image Generator

**Interface:** generate and download Candidate Images for a batch of Storyboard Shots and report human takeover when required.
**Hides:** Chrome lifecycle, dedicated profile, JiMeng selectors, model and ratio controls, uploads, waits, downloads, retries, and partial success.

### Render Engine

**Interface:** render an Episode Timeline into a preview or final delivery and inspect output metadata.
**Hides:** crop math, motion filters, subtitle burn-in, FFmpeg filter graphs, temporary intermediates, and encoding. Narration-led ducking is already fixed in the verified P90 rough mix; rendering consumes that exact audio authority without retiming narration.

### Secret Store

**Interface:** put, get, delete, and report whether a named secret slot is configured.
**Hides:** Electron `safeStorage`, macOS protection, encrypted file format, and redaction.

## 6. Production DAG

```mermaid
flowchart TD
    P00["P00 Create/Open Project"] --> P10["P10 Import Source Scripts"]
    P10 --> P20["P20 Extract narratable text + story beats"]

    P20 --> P30["P30 Extract protagonists + states + Text Identities"]
    P20 --> P40["P40 Generate narration preview/master"]

    P30 --> H30{"Character Designs approved?"}
    H30 --> P35["P35 Resolve local/generate protagonist assets"]

    P40 --> H40{"Narration locked?"}
    H40 --> P50["P50 Align sentence timestamps"]
    P50 --> P60["P60 Finalize >=5-minute Episode boundaries"]
    P60 --> P70["P70 Compile base Timeline + SRT"]

    P70 --> P80["P80 Select/analyze local BGM → Beat Map"]
    P80 --> P90["P90 Build narration-led rough mix"]

    P35 --> P100["P100 Generate timed Storyboard Shots"]
    P70 --> P100
    P90 --> P100

    P100 --> H100{"Storyboard accepted or auto-continue?"}
    H100 --> P110["P110 Compile JiMeng prompts"]
    P110 --> P120["P120 Generate/download all candidates"]
    P120 --> P130["P130 Select first successful candidate by default"]

    P130 --> P140["P140 Compile final Timeline"]
    P90 --> P140
    P70 --> P140
    P140 --> P150["P150 Render 2K/30fps MP4"]
    P150 --> P160["P160 Validate and package Delivery Bundle"]
```

The machine-readable form lives in `docs/production-dag.yaml`.

## 7. Node lifecycle and persistence

Allowed node states:

- `pending`
- `ready`
- `running`
- `waiting_for_user`
- `succeeded`
- `failed`
- `stale`
- `cancelled`
- `skipped`

The D20 `dag/state.json` implementation persists:

- document schema/graph versions, Project identity, revision, and update time;
- node ID, type/version, Project/Source/Episode/Shot scope, and dependency IDs;
- status, executor, resource class, normalized input hashes, optional cache key, and output artifact references/hashes;
- attempt count plus safety maximum, optional start/end timestamps, checkpoint data, and structured problem;
- pending interactions.

Explicit Adapter/Profile versions, retry schedules, and provider logs/usage are later scheduler-state targets, not D20 DAG fields. Ticket 03 records Profile/Schema/prompt/runtime fingerprints, a manual retry chain, and sanitized usage in the separate `agents/runs/agent_run_<id>.json` audit documents.

Source replacement and other authority changes normally mark Script Analysis and registered transitive dependents `stale`. An existing `narration.submission_uncertain` or `narration.checkpoint_invalid` node is the safety exception: its failed state and checkpoint evidence survive Source, Analysis, and narration invalidation while downstream derived nodes still become stale. Immutable artifact files are retained.

## 8. Concurrency

- Project writes: one writer per Project package.
- Agent runs: one by default; configurable to two when providers and token budgets allow.
- MiniMax tasks: one per Source Script by default.
- JiMeng generation: one active browser job by default because UI automation and rate limits are externally unstable.
- Downloads: may run concurrently after JiMeng exposes stable URLs.
- FFmpeg: one render per Project by default.
- Different Projects may run independently if system resources permit.

The target scheduler enforces dependency edges and resource classes, not ad-hoc UI disabling. D20 currently serializes Script Analysis through the Project writer and local Agent runner boundaries.

## 9. Codex, Kimi, Agent, and Skill integration

### Batch mode

D20 executes the Script Editor Profile through the runtime-only batch boundary. The Utility publishes bounded preparation, cache-check, Agent, validation, and saving `ProductionEvent` phases; Utility transport, Main IPC, preload, and Renderer form a real ordered event bridge. The current `runSourceAnalysis` request still awaits the terminal snapshot, so the event bridge provides progress while that request is pending rather than changing the command into a fire-and-forget operation. Raw provider JSONL never crosses into product copy.

The shared production-admission interface checks only the application-local `production_batch_v1` capability on the exact resolved CLI Installation. Provider-specific facts belong to capability issuance, not to the Production Engine or portable Profile: in version one, Main grants the capability only to the canonical Codex Installation after a fresh bounded probe proves both an in-stage write and an unreadable outside sentinel. Kimi and custom Installations are never granted it, and hand-authored capability claims are rejected. This keeps imported Profiles schema-valid and portable while making production execution fail closed with `agent.cli_production_unavailable` when the local binding is absent or console-only.

Codex batch roles use its stable non-interactive surface:

```text
codex exec --ephemeral --json --strict-config \
  --config 'default_permissions="staticcomic_stage"' \
  --config 'permissions.staticcomic_stage.filesystem={ ":minimal" = "read", ":workspace_roots" = { "." = "write" } }' \
  --config 'permissions.staticcomic_stage.network.enabled=false' \
  --output-schema <schema> -o <result> <prompt>
```

- `--json` provides JSONL progress events.
- `--output-schema` constrains the final result.
- `-o` writes the final structured message.
- `--ephemeral` avoids retaining unnecessary provider session state.
- `staticcomic_stage` is a named split-filesystem permission profile: Codex receives only its minimal runtime reads, while `.` is the isolated stage root and is read-only or writable according to the portable Profile. The sandboxed tool process has no network permission; provider inference remains owned by Codex itself.
- Every Codex discovery runs a real permission probe. The probe must write inside the stage and must fail to read a sibling sentinel outside it. Unless both conditions are proven, the installation is never registered as available and product batch execution fails closed.
- Saved CLI authentication may be reused if the user chooses it. A configured `CODEX_API_KEY` slot alone grants nothing; because Credential Grants are not implemented, a batch Profile that declares Secret Slots is rejected.
- Stage inputs are bounded to `TASK.json`, the Adapter-derived `OUTPUT_SCHEMA.json`, and verified Skill copies. The Project tree is not a workspace root.

Codex documents these behaviors in its [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode) and [CLI command reference](https://learn.chatgpt.com/docs/developer-commands?surface=cli).

The Kimi Adapter implements and tests the same structured-result, local process-cancellation, output-limit, and Skill-staging contract. That test conformance is not product execution authority: Kimi and custom Installations are console-only in version one. Extending production admission to either requires an isolated provider HOME; isolation from global MCP configuration, rules, and Skills; an operating-system-enforced stage-only sandbox with a real outside-sentinel probe; an explicit network and credential policy; and an application-owned batch protocol for custom CLIs. Interactive use remains a separate user-controlled PTY surface.

### Script Analysis validation

Script Analysis does not trust schema-constrained provider output by itself. The Production Engine first applies the JSON Schema and document resource budget, then validates domain semantics against the exact imported Source revision. Source spans use zero-based, start-inclusive/end-exclusive UTF-16 code-unit offsets into the original decoded string; they are not byte offsets or Unicode code-point indexes.

The deterministic parser owns structural headings, canonical sections, and canonical narratable text. Validation requires matching Source/run identities, globally unique result IDs, valid and ordered spans, exact narration-unit source slices, complete non-whitespace narration coverage, valid boundary references, and an ending boundary. Oversized sources or results fail with the non-retryable `script_analysis.resource_limit` code before expensive traversal; `script_analysis.schema_invalid` and `script_analysis.semantic_invalid` remain distinct retryable codes. Utility and Desktop transports preserve this classification, while Agent Run and DAG documents persist it for restart recovery. Validator issues and raw exceptions never cross into product copy.

### Interactive mode

- Launch the selected CLI in a PTY.
- Render stdout/stderr through an xterm-compatible console inside the Agent drawer.
- Forward user keystrokes and resize events to the PTY.
- Persist only redacted transcript events and the CLI session identifier when available.
- Cancellation first sends the provider's graceful interrupt, then kills the process tree after a timeout.

This interactive surface is not a batch Agent Profile run and does not require `production_batch_v1`. It may select a validated interactive Codex, Kimi, or custom Installation. It never creates the isolated batch stage, injects Profile Skills or structured-output Schemas, runs the Profile prompt, or converts `secretSlotIds` into environment variables; those responsibilities belong only to the validated batch boundary.

### Skill discovery

Search in this order:

1. Skills bundled with the application.
2. Project `agents/skills/`.
3. User-configured directories.
4. Provider-discovered global Skills.

Codex and Kimi both support reusable Agent Skills. Kimi documents project and additional Skill directories in its [Skills documentation](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/skills.html). A portable Profile records each selected Skill by stable ID and content hash. Discovery resolves paths only in application-local memory; the batch runner copies authorized Skill content into its isolated stage and includes verified hashes in the execution fingerprint, never resolved host paths, so content changes invalidate outputs.

Project Skill discovery and runtime staging use the same 16-level nesting limit. Both reject symbolic links and multiply linked regular files and recheck file identity around reads, preventing Project-local paths from aliasing host files.

### Default Agent Profiles

- Script Editor: extract narratable content, headings, story beats, and candidate boundaries.
- Character Designer: extract one to three protagonists, states, and Text Identities.
- Storyboard Director: create timed Storyboard Shots from Timeline, Beat Map, and Character Designs.
- Prompt Writer: compile positive-only JiMeng visual prompts; `negativePrompt` is always empty and exclusion directives are rejected from the positive text.
- Timeline Reviewer: validate timing, coverage, entity names, and output schema.

Each default profile inherits the CLI provider's recommended model unless the user pins a model. This avoids freezing a deprecated model identifier.

## 10. MiniMax narration

The default Adapter uses MiniMax asynchronous long-text speech generation because its official API supports long input, audio metadata, and precise sentence-level subtitle timestamps. The generated file URL is temporary, so the Adapter downloads the audio immediately into the Project before marking the node successful. See the [MiniMax API overview](https://platform.minimax.io/docs/api-reference/api-overview).

The Production Engine runs the provider lifecycle outside its serialized command queue, but the complete formal TTS lifecycle shares the production DAG's single global `tts` slot. It checkpoints `submitting`, `polling`, `downloading`, and `downloaded` with only hashes plus provider task/file IDs once they are known. Application shutdown suspends local polling without cancelling a durable provider task; after Main authorizes the reopened Project identity, a replacement Utility Process projects all resumable narration nodes from one DAG read and resumes polling or downloading through the abortable slot. A user-selected Script Analysis local recovery scopes that scan to its one Source.

`submitting` is the paid side-effect boundary. If task creation may have reached the Adapter but the provider task identity is not durably known, response loss, Utility-boundary loss, or a checkpoint-write gap becomes `failed` + `narration.submission_uncertain` + `retryable: false`; the original generation and `submitting` checkpoint remain persisted. If the provider task checkpoint did commit and only its acknowledgement was lost, the coordinator rereads Project state and continues that exact task. A running node with no checkpoint instead becomes non-retryable `narration.checkpoint_invalid`.

Both safety states survive Source replacement, Analysis publication or invalidation, effective-text edits, and narration invalidation. Renderer hides ordinary generate/retry actions for uncertainty and obtains a separate confirmation for the exact retained `generationId`. Production Engine and Project Store repeat that comparison atomically at the transition to a new `submitting` generation; absent, wrong, or stale confirmation fails before Adapter invocation. No restart path automatically resubmits uncertainty. Such automation remains forbidden until the Adapter can prove provider idempotency or reconcile one exact task without creating new paid work.

Normal authority reconciliation indexes DAG nodes by Source and does not read analysis bodies for Sources without active narration work. If post-open recovery fails, the engine stops recovery work and releases the Project lock before preserving the original error; close likewise releases the lock even when coordinator shutdown fails.

MiniMax credentials, endpoints, calibration, and HTTP remain Main-owned. Preview extraction advances through at most 200 Unicode code points, and pause markup uses one linear suffix index plus bounded source-range chunks, so a near-limit punctuation-heavy script cannot trigger quadratic Main-thread scanning or full-text preview arrays. Formal downloads are capped at 64 MiB and streamed to a private app-profile staging file; a dedicated worker performs ZIP inflation, MP3 frame scanning, and sentence-timing validation away from Main's event loop. One Electron instance owns that profile root, so startup orphan cleanup cannot delete another process's active artifact. The typed reverse RPC carries provider-neutral settings, task/file IDs, and a short-lived staging descriptor rather than formal audio bytes. Utility reopens that regular single-link file without following symlinks, verifies its size and SHA-256, copies it into the Project, and releases the descriptor in `finally`; cancellation remains live through that verification, late responses release immediately, and an unacknowledged lease expires after ten minutes. Application shutdown first lets Utility persist resumable suspension, then stops the stager. Renderer playback receives only a revocable `static-comic-media:` URL backed by a Main-verified Project artifact and Range responses, never a Project path or whole formal audio buffer through IPC. The privileged scheme permits credential-free CORS and is named in both `media-src` and `connect-src`; formal tracks are not decoded into full PCM in Renderer, so the Voice stage uses its timing ruler until a trusted worker supplies a fixed-size derived waveform envelope.

The 64 MiB limit applies independently to the downloaded container and the total expanded ZIP entries. Main never aggregates the formal response. The decoder worker can retain at most one bounded input plus one bounded expanded entry set before writing the verified audio file; stored-entry views and validation no longer add full-size clones. Utility uses one bounded verified file buffer and Project persistence creates the commit buffer. Worker heap limits are defense in depth only; explicit file and expansion limits, not V8 `resourceLimits`, are the external-memory authority.

Downloaded output is a draft. P40 succeeds only after immutable audio and normalized timestamps are stored; P45 then waits for explicit user approval. Only a succeeded P45 and the content-addressed Narration Master referenced by `project.json` make `stage.voice` complete and establish downstream temporal authority.

After lock, a confirmed voice, rate, pause, or pronunciation change first executes a revision-bound `narration.master.invalidate` domain command. The command atomically removes the active manifest reference, marks related Episodes `needs_attention`, and stales the narration lineage before Renderer commits the new local settings. A failed invalidation rolls the manifest back and leaves both the prior settings and locked authority visible.

Configuration fields:

- fixed narration-service region (中国大陆 or 国际), never an arbitrary base URL;
- encrypted API key slot;
- model;
- male and female voice IDs;
- selected default voice;
- target characters per minute;
- sentence-internal, sentence-boundary, and paragraph pauses;
- audio format, sample rate, and channel policy.

### Speed policy

1. Default target is 320 Chinese characters per minute.
2. A short calibration sample measures the selected voice/model's real rate.
3. The Adapter maps characters-per-minute to the provider speed value and caches calibration by model and voice.
4. If a Source Script is predicted to produce less than five minutes, target 300 characters per minute.
5. After synthesis, actual audio duration wins. Any remaining shortage becomes a Manual Padding Gap.

### Pause policy

The domain stores pause durations, not MiniMax-specific control syntax. The Adapter uses provider-supported controls when available; otherwise it composes precisely measured silence between timed chunks.

## 11. Episode and Timeline compilation

Agent analysis produces semantic boundary candidates, not final Episodes. After narration timing is available:

1. Walk sentence boundaries from the Source Script start.
2. Ignore candidates before frame 9,000, which is five minutes at 30 fps.
3. Score the first complete candidate at or after five minutes by story completeness.
4. If no candidate is sufficiently complete, extend until the next one; there is no hard maximum.
5. Repeat within the same Source Script.
6. If the final remainder is shorter than five minutes, merge it backward within the same Source Script.
7. If the whole Source Script remains shorter than five minutes at 300 characters per minute, record a Manual Padding Gap and continue.

All exact edit positions are integer frames. A derived millisecond field may be stored for interoperability, but validation recomputes it from frames.

P50 persists a verified content-addressed Narration Alignment bound to Source, Script Analysis, effective spoken text, and the locked Narration Master. P60 persists only Source-local Episode slices, and P70 persists a frame-authoritative Timeline plus byte-derived SRT for each Episode. Episode, Timeline, and SRT files are immutable; `project.json` atomically publishes their hashes and paths only after every artifact write succeeds. Episode writes use a fixed four-worker pool so a legal 128-Source Project cannot create an unbounded file-descriptor burst. Artifact access captures every parent directory's device/inode identity and rejects symlink or identity replacement. New files use path-and-content-bound stages in the verified Project root and no-replace hard links. The captured destination chain is reasserted after the pre-publication boundary and immediately before `link`; once publication may have succeeded, no failure path pathname-unlinks the destination. Uncertainty detected before the reserved stage alias unlink retains the owned two-link pair and returns `project.recovery_required`. After that bounded unlink succeeds, a postcondition failure still preserves the destination and returns `project.recovery_required`, but cannot promise the stage alias or pair remains. Retry scans at most 64 reserved-prefix entries and removes only one unique, strictly named, inactive, same-inode two-link stage alias whose path and content bindings match; malformed entries, symlinks, multiple binding candidates, or link-count drift fail closed and preserve the evidence. Node exposes no `unlinkat`-style inode-conditional delete, so even Project-root stage cleanup remains an explicitly bounded pathname operation and cannot promise zero residual files. Only an explicitly missing, checksum-mismatched, or Timeline-inconsistent SRT is repairable. Repair enters the existing Project manifest mutation queue, rereads the current reference and Episode/Timeline authority, and either reuses the now-valid published bundle or writes one hash-plus-UUID recovery artifact. Manifest publication and any derived DAG reconciliation finish before the queue releases; the non-reentrant commit primitive keeps the lock order Project manifest mutation → Episode artifact I/O → DAG mutation. Authority, path, and storage-recovery errors are propagated without creating an SRT recovery file.

P50 derives one of two deterministic modes. Source-mapped mode compares Analysis and effective spoken text after canonical removal of Unicode whitespace and Unicode punctuation, maps provider timing ranges onto narration-unit ranges, and permits adjacent timing segments to repeat a split unit ID. This permits provider timestamps that omit punctuation while preserving the original effective-text punctuation in Timeline and SRT; any non-whitespace, non-punctuation mismatch fails closed. Effective-text-only mode is used after a true narration override; its segments intentionally carry no unit IDs or Source spans, so P60 falls back to one Source-wide Episode instead of fabricating story boundaries. Reopen recomputes the expected segment mapping from the current Analysis, effective text, and locked Master and requires an exact match.

Subtitle review is a Timeline edit, not a Narration edit. One revision-bound command atomically updates display text and the half-open start/end frame interval, validates Episode duration and neighboring overlap, writes a new Timeline and SRT, and leaves the Episode and Narration Master hashes unchanged. Regeneration against the same Master preserves user display and timing edits by stable timing-segment identity and advances the Timeline revision; a changed spoken text or Master invalidates the lineage instead.

Renderer subtitle drafts are keyed by Narration Master SHA-256 plus Episode and subtitle IDs. This keeps unsaved work across same-Master Timeline revisions while making a Master change a hard lineage boundary. A stale immutable Episode may still be inspected, but saving is disabled until P50–P70 are current again.

The manifest is the portable artifact authority and `dag/state.json` is the execution projection. Before compilation, P50 durably enters `running` with a complete Source-scoped input fingerprint and the baseline manifest-authority hash. Attempts are lineage-scoped: retries of the same fingerprint increment toward `maxAttempts`, but a new Narration Master or other input starts again at attempt 1. A same-input retry carries its previous concrete terminal problem only inside the checkpoint; queries project `running` with no problem, while reopen restores that diagnosis if the retry was abandoned. A first abandoned run becomes retryable `episode_timeline.interrupted`, and only verified authority publication clears lifecycle evidence. If compilation and failed-state persistence both fail, the coordinator preserves the original compilation `ProductionProblem` and attaches the state failure as an aggregate cause. On open, the Project Store verifies the active Alignment/Master bindings and reconciles P50, P60, and all P70 nodes in one Source-scoped DAG mutation. An unchanged baseline preserves the failed lifecycle, while a newly published valid manifest wins over an interrupted DAG checkpoint. A crash between manifest publication and DAG publication is therefore recoverable and idempotent. Missing or corrupt alignment rewinds the Source to the locked-narration frontier without eagerly reading every Episode body; downstream nodes become stale.

## 12. BGM and rough audio cut

- The packaged application carries `古风静态漫bgm.wav`. An Episode with no Beat Map imports it through the ordinary verified, content-addressed P80 path; the operation is idempotent and never overwrites an existing or user-selected plan.
- The current explicit **Import** action immediately copies each verified local track into the Episode as a content-addressed Project asset, making the Project self-contained. A future reference-only library mode must remain local until the user explicitly chooses self-containment and must never become the sole delivery copy.
- Analyze BPM, beat positions, downbeats where available, section energy, duration, loudness, and a bounded normalized RMS waveform envelope locally. Renderer projects that envelope through trim and loop edits without decoding formal audio or deriving a fake waveform from section energy.
- Let the user audition and order multiple tracks.
- Compose a rough mix led by narration: every imported track receives a narration-length default clip. If narration is shorter than the track, the clip comes from the source tail. Otherwise repetitions normally begin at `measured source duration - 60 frames`, so adjacent segments overlap for two seconds at 30 fps with fade-out/fade-in; tracks too short to carry that transition use a bounded shorter overlap. The final partial segment comes from the source tail and ends on the narration's final frame. Apply ducking under speech and cap music loudness.
- Store imported tracks, Beat Maps, and rough mixes as immutable content-addressed artifacts. `project.json` publishes only verified relative references. Main replaces media artifact IDs and checksums with bounded `bgm_track_nn` presentation IDs before data reaches Renderer, then resolves save and audition requests back against the current revision. Playback uses revocable opaque media grants rather than Project paths or media hashes.
- P80 binds its Beat Map and editable plan to the exact P70 base Timeline and locked Narration Master. P90 renders against that lineage and cannot change narration frames; reopening an interrupted P80 or P90 run produces a retryable domain problem instead of fabricating success.
- Treat a missing, checksum-mismatched, or WAV-metadata-invalid rough mix as a recoverable P90 derivative failure: public inspection preserves the verified P80 Beat Map and plan, reports retryable `bgm.mix_invalid`, and reconciliation resets only P90. Immutable bad files are never overwritten or deleted. If deterministic regeneration has the same SHA-256 as the damaged standard path, publish a verified `rough-mix.<sha256>.recovery-<uuid>.wav` and then move manifest/DAG authority to it.
- A missing or damaged recovery artifact can itself be recovered repeatedly: a missing standard path may be republished in place, but a retained damaged standard path or any failed recovery authority always receives a fresh recovery UUID.
- Local decoding keeps PCM16 mono/stereo WAV on a strict fast path and normalizes supported 24-bit, float, multichannel WAV, MP3, and FLAC through preflighted FFmpeg into 48 kHz stereo PCM16. Decoder output is capped at 128 MiB while it is written and rechecked after completion.
- Local P90 bounds speech ranges, output size, overlap-expanded scheduled clip-sample work across both mix passes, and the worst-case aggregate canonical PCM for every referenced format before reading track bytes. It streams fixed-size output chunks, hashes incrementally, and yields between bounded scan/mix chunks for cancellation. A work, memory, or output overflow is the nonretryable `bgm.resource_limit` problem, not a generic retry instruction.
- Renderer broadcasts both successful and failed P80/P90 terminal states so the global Stage Rail follows the persisted DAG. A dirty Rhythm plan is rebased across an unrelated Project revision only when its Episode, Timeline, tracks, and authoritative BGM plan are unchanged; a true lineage conflict preserves the local draft and requires explicit discard/reload.
- Storyboard cuts may snap to a nearby beat only inside a configurable tolerance and only if the semantic boundary remains intact.

## 13. JiMeng Chrome automation

### Chrome profile

- Store a dedicated user-data directory under Application Support.
- Open visible external Chrome so the user can log in and solve verification.
- Never attach to the user's default Chrome profile.
- Record only session availability, not cookies or credentials, in Project state.

### Adapter behavior

1. Verify login and page readiness.
2. Select JiMeng 4.0, 4.1, 4.5, 4.6, or 5.0 Lite; new Projects default to 5.0 Lite at fixed 2K.
3. Select 2K and the per-shot source ratio.
4. Enter the positive-only prompt and upload protagonist state references; for a continuous scene, also upload the creator-selected previous-Shot image.
5. Submit and wait through observable page states.
6. When verification appears, emit `interaction.required` and wait for `browser-ready`.
7. Download every successful result, even when fewer than four are returned.
8. Hash and register Candidate Images.
9. Select the first successful candidate deterministically.
10. Retry only failed shots up to the configured limit.

Selectors and page-state rules live in a versioned Adapter resource, never in Timeline or UI code. A local fixture page covers automation tests; a real-site smoke test is manual/credential-gated.

The paid submit boundary is three-phase. Utility first persists a `submitting` checkpoint containing the pre-click task-ID baseline; only the same live Main process receives a one-use in-memory click permit. After exactly one new task ID is observed, `submitted` is persisted before polling, verification, or download continues. An unbound CAPTCHA may pause with the same `submitting` checkpoint either before or after the click, but the persisted checkpoint never reveals whether click authority still exists: only the live one-use permit can authorize a click, while a consumed or restarted permit can only scan and adopt one unique new task. Zero or multiple new tasks enter `recovery_required`. Session inspection treats only login and unbound CAPTCHA as global blockers; task-bound historical states are generation observations. Main revalidates Project reference artifacts into copied, capability-bound buffers immediately before each form configuration; Playwright receives `FilePayload` bytes rather than host paths. Reference capabilities are limited to 16 images and 128 MiB in aggregate, then zeroed on release, timeout, or close. Browser-open is a separate provider-neutral, read-only command that only foregrounds the dedicated profile without navigating or reloading it, and never reconciles the DAG or starts generation.

The Candidate Images desktop query projects Candidate and Selection authority from one stable Project revision. Progressive generation may publish the next Shot while that read is in flight; the Production Engine discards the mixed projection and restarts the complete read from the latest revision, up to three total attempts. Persistent concurrent change returns the retryable stale-revision problem instead of looping, while Renderer keeps the last coherent snapshot visible.

## 14. Rendering

For each Storyboard Shot, the Timeline provides source image, crop-safe region, start/end frame, and one motion:

- slow push-in;
- slow pull-out;
- horizontal pan;
- vertical pan.

P140 first compiles an immutable Final Timeline bound by revision and SHA-256 to the exact base Timeline, SRT, P90 rough mix, Storyboard, Candidate Manifest, and Selection Manifest. Missing or mismatched selected images fail as a stable, actionable render problem before FFmpeg starts.

The Render Engine builds deterministic 30-fps transforms, respecting the Primary Aspect Ratio and subtitle safe area. It combines:

- selected images;
- Narration Master;
- rough/final BGM mix;
- SRT-derived subtitle track;
- transitions limited to cuts and audio fades for version one.

The local adapter launches discovered FFmpeg/ffprobe executables directly, with a minimal environment and bounded output, timeout, file-size, duration, and Shot limits. It never constructs a shell command. Every Shot intermediate is probed, hashed, and published under its exact render-input identity; cancellation retains verified intermediates, and an exact-input retry reuses them. Preview and final outputs share those Shot identities, while target-specific retry counters prevent a preview attempt from consuming the final-render budget.

Render start is an acceptance boundary, not a synchronous media-copy boundary. The coordinator returns the run ID immediately, performs Final Timeline compilation and bounded media staging in the background, and exposes `preparing` while the Utility queue remains available for inspect and cancel requests. Cancellation aborts staged copies before FFmpeg starts and resolves to a legal retryable `cancelled` projection. Before each accepted start, Utility retries FFmpeg discovery only when no local adapter is available, so installing the tools can recover in the same application session without restarting the Project or production engine.

The final MP4 is validated with ffprobe-compatible metadata for exact 2K dimensions (`2560×1440` or `1440×2560`), duration, constant 30-fps frame count, H.264 video, 48 kHz stereo AAC audio, and embedded `mov_text` subtitles. The same SRT is also burned into the visible video. Publication is atomic: an already committed preview stays playable while a final render runs, fails, or is cancelled.

Renderer receives only a strict path-free render snapshot. `activeTarget` exists only during `preparing`/`running`; `retryTarget` exists only after `failed`/`cancelled`, so restart recovery never guesses from transient UI state. Main grants preview/final playback through a revision- and checksum-bound opaque `static-comic-media://video/<token>` capability and revokes it on replacement, Episode change, or teardown. The Final-stage controller is mounted only while that stage is visible, so opening a Project does not copy/sync a large video merely to prepare a hidden page; leaving the stage immediately releases its grant.

If preparation fails before a durable DAG `begin`, or if a render terminal-state write itself fails, the coordinator keeps one per-Episode, in-memory recovery projection after releasing the run: failures remain `failed`, pre-begin cancellations use `render.cancelled`, failed persisted cancellations use `render.interrupted`, and every terminal projection exposes the exact `retryTarget`. The emitted terminal event therefore agrees with the inspectable current-session state. A successful replacement run clears that projection at durable `begin`; reopening clears transient projections only after ProjectStore has reconciled any abandoned persisted `running` node.

JiMeng browser authentication belongs exclusively to P120 Candidate generation. P140/P150 are local operations over already committed Project artifacts and never require a browser session, cookie, or provider credential.

## 15. Restart and Delivery boundary

`logs/production.jsonl` is the durable, append-only event cursor authority. Opening a Project validates and replays the complete bounded log, then terminalizes every persisted Delivery `started` operation that lacks a terminal event before `project.open` returns. A same-command concurrent retry shares one in-process Promise, while an already terminal operation is a no-op. The initial implementation accepts up to 64 MiB and 131,072 records, which leaves lifecycle headroom after recovering the explicitly tested 65,536-event frontier.

P160 derives one content-addressed Bundle from the current Final Timeline, Render Manifest, final-video SHA-256, and Delivery Contract. It probes the final MP4 through the exact read-only file descriptor that ProjectStore opened and hashed; ffprobe inherits that descriptor as `pipe:3`, and ProjectStore hashes and stats the same open file again before checking that the authority path still names it. A pathname replacement therefore cannot make validation observe one video while export copies another.

Bundle creation and publication are rooted in already-opened Project and `delivery/` directory descriptors. A small packaged macOS helper performs `openat`/`mkdirat` and `renameatx_np(RENAME_EXCL)` without following parent symlinks; directories created for one file are remembered by device/inode and must match before a later file can reuse them. TypeScript never falls back to pathname writes when that helper is missing. Recovery and export are serialized per `delivery/` root. A failed or crash-orphaned stage is atomically renamed to a hidden `.delivery-bundle-retained-*` evidence directory and is never recursively deleted during Project open, because pathname or `unlinkat` traversal cannot provide inode-conditional deletion under concurrent renames. Both new export and reopen recovery keep the directory descriptor open for the whole operation, and every source or destination is a validated relative path. General high-confidence credential patterns are scanned from the Manifest and all textual Bundle entries on every inspection; configured SecretStore values add a second exact-match scan rather than enabling the baseline scan.

## 16. Secret and permission model

- Secrets live outside Project packages in an encrypted application settings file protected through Electron `safeStorage` on macOS.
- Project documents may store only Secret Slot IDs as credential requirements. Configured/unconfigured status is an application-local projection, not Project authority.
- Production admission is also application-local authority. `production_batch_v1` is issued from fresh Main-owned probe evidence and never appears as a Project request, Profile field, or user-granted capability.
- A configured Secret Slot does not authorize release. There is no Credential Grant implementation in D20, so the runtime resolver rejects every batch Profile with a non-empty `secretSlotIds` list before stage creation or process launch. A future grant flow must match the Profile to an application-local CLI Installation and explicit Credential Grant before adding an approved value to one child-process environment.
- D10 has no Credential Grant store and therefore does not release Profile-declared secrets to the interactive console. Saved CLI authentication remains owned by the CLI itself.
- Logs pass through redaction before persistence or UI display.
- The Renderer never receives a secret value after submission.
- Chrome login cookies remain inside the dedicated Chrome profile.
- Batch Agent workspaces contain only bounded task input, verified Skill copies, and the temporary Provider Schema derived from a validated execution plan; they do not receive the global Project tree.
- The macOS account is the local trust boundary. Storage guards reject malformed packages, symlinks, stale identities, and races between application operations; they do not claim to sandbox an arbitrary hostile process already running as the same user, which could directly read or mutate that user's Project and browser profile without using this application.

## 17. UI architecture

- Renderer state is a projection of Production Engine snapshots plus ordered events.
- Script Analysis events travel Utility → Main → narrow preload subscription → Renderer. The Renderer filters them by selected Source ID and never renders provider JSONL or raw exceptions.
- Render events carry their Episode ID across the same typed bridge, and the Final workspace refreshes only that selected Episode.
- The Script Analysis run IPC remains pending until the Production Engine has completed, failed, or been cancelled and Main has read the terminal projection; progress events are therefore independent of the command response. A separate exact-`runId` cancel IPC can run concurrently, then refreshes the authoritative snapshot instead of inferring success from response order.
- TanStack Query or an equivalent cache may manage queries in memory, but no browser persistence is authoritative.
- Local form state is permitted for unsaved edits.
- Every command uses the latest known revision to detect stale windows.
- A changed snapshot scope triggers targeted re-query rather than replacing a giant global object.
- Narration submit uncertainty is projected independently from ordinary retryability. Renderer uses provider-neutral `语音服务` copy, requires a dedicated confirmation dialog bound to the projected generation ID, and never treats a locked-master invalidation confirmation as paid-resubmission authority.
- The Agent console and Chrome takeover are secondary surfaces; the six-stage production path remains visually primary.

## 18. Verification strategy

### Highest test seam

Most behavior is tested through `ProductionEngine.execute`, `inspect`, and `events` using temporary Project packages. Fake Adapters are real alternate implementations at genuine seams; internal functions are not mocked.

### Adapter contract tests

- Batch Agent Runner: reverse RPC, shared `production_batch_v1` admission, rejection of Project/user/self-asserted authority, complete execution-plan comparison, isolated-stage inputs, Codex split-filesystem sentinel probing, Skill hashes, JSONL, schema result, exact-run user cancellation, Utility-boundary lifecycle cancellation, Secret Slot fail-closed behavior, and redaction. Kimi is exercised only as an Adapter contract implementation.
- Interactive Agent Console: validated Installation selection, PTY input/output, resize, cancellation, and redaction; no batch workspace, Skill injection, or Profile secret release.
- MiniMax: request mapping and status polling against a deterministic HTTP fixture; response loss at task creation maps to non-retryable uncertain submission, while an already durable task identity resumes without resubmission; real API smoke test opt-in.
- Chrome/JiMeng: Playwright against a local fixture; real account smoke test manual.
- Render Engine: short media fixture, ffprobe-visible assertions.

### Desktop journey

A Playwright Electron test creates a Project, configures fixture providers, imports a tiny script, runs the full DAG, accepts default candidate one, renders a short MP4, closes the app, reopens the Project, and verifies the completed state remains.

## 19. Packaging boundary

The first prototype is runnable from source and can be packaged as an unsigned local macOS application. The package build compiles and embeds the macOS Delivery file-system helper as a non-ASAR resource; startup and P160 fail closed if that executable is absent or not executable. Signing, notarization, auto-update, and App Store constraints are intentionally deferred. Runtime discovery distinguishes interactive availability from production admission: an Agent console may preflight Codex, Kimi, or a custom CLI, while an Agent-backed production target requires its exact Installation to carry app-issued `production_batch_v1`. Other targets preflight only their own Chrome, FFmpeg, or API requirements.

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
- An Electron utility process for the Production Engine so long-running CLI, Chrome, audio, and render tasks cannot freeze the window.
- Node child processes for Codex/Kimi CLIs and FFmpeg-compatible tools.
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

    E --> P["Project Store\nportable files"]
    E --> D["DAG Scheduler"]
    D --> A["Agent Runner"]
    D --> T["Narration Adapter"]
    D --> B["BGM + Timeline"]
    D --> J["Browser Image Generator"]
    D --> F["Render Engine"]

    A --> C["Codex CLI"]
    A --> K["Kimi CLI"]
    T --> MM["MiniMax API"]
    J --> CH["Dedicated external Chrome\nJiMeng"]
    F --> FF["FFmpeg / ffprobe"]
```

### Crash boundaries

- A Renderer crash loses only transient presentation state; it rehydrates from a Project snapshot and event cursor.
- A utility-process crash is restarted by Electron Main. The Production Engine reopens the Project, finds interrupted nodes, and resumes only from persisted checkpoints.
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

- `execute` means a command has been validated and accepted, not that a long operation is finished.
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

### DAG Scheduler

**Interface:** run a target result for a Project or Episode, cancel, resume, retry failed items, and invalidate dependents.
**Hides:** topological ordering, frontier selection, node concurrency, checkpoints, cache keys, and stale propagation.

### Batch Agent Runner

**Interface:** execute an ephemeral `ProfileExecutionPlan` with validated stage inputs and a Project-relative output contract.
**Hides:** CLI arguments, JSONL parsing, model flags, isolated-stage construction, Skill materialization, timeouts, result validation, and credential-scoped environments.

The batch runner is later work, not part of D10. Before execution, it must derive a `ProfileExecutionPlan` from the portable Agent Profile, the application-local CLI Installation, current Skill discovery results, stage inputs, and application-local Credential Grants. The plan is runtime-only: executable paths, resolved Skill paths, environment-variable mappings, and secret values never enter the Project package.

### Interactive Agent Console

**Interface:** open, resize, write to, and stop a PTY session for a validated application-local CLI Installation.
**Hides:** PTY lifecycle, terminal arguments, session identifiers, cancellation, and output redaction.

D10 implements this console separately from batch Profile execution. A selected Profile may help choose an Installation or model, but the console does not create an isolated stage, inject Profile Skills or an output schema, execute the Profile prompt, or release Profile-declared Secret Slots.

### Narration Pipeline

**Interface:** preview or synthesize narratable text into audio plus sentence timing, then lock a Narration Master.
**Hides:** MiniMax task polling, rate calibration, temporary URLs, download, pauses, retries, and metadata normalization.

### Timeline Compiler

**Interface:** compile a locked Narration Master, aligned text, Beat Map, Storyboard Shots, image selections, and output settings into one valid Timeline.
**Hides:** frame rounding, overlap rules, beat snapping, subtitle segmentation, and derived SRT.

### Browser Image Generator

**Interface:** generate and download Candidate Images for a batch of Storyboard Shots and report human takeover when required.
**Hides:** Chrome lifecycle, dedicated profile, JiMeng selectors, model and ratio controls, uploads, waits, downloads, retries, and partial success.

### Render Engine

**Interface:** render an Episode Timeline into a preview or final delivery and inspect output metadata.
**Hides:** crop math, motion filters, audio ducking, subtitle burn-in, FFmpeg filter graphs, temporary intermediates, and encoding.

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

    P70 --> P80["P80 Select/analyze local BGM"]
    P80 --> P90["P90 Build narration-led rough mix + Beat Map"]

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

Each node instance persists:

- node ID and version;
- Project/Episode/Shot scope;
- dependency IDs;
- normalized input hashes;
- output artifact references and hashes;
- Adapter and Agent Profile versions;
- attempt count and retry schedule;
- start/end timestamps;
- checkpoint data;
- terminal result or structured problem;
- redacted logs and usage data when a provider reports it.

Changing an input marks that node and its transitive dependents `stale`. Artifact files remain until garbage collection so the user can undo a change or compare versions.

## 8. Concurrency

- Project writes: one writer per Project package.
- Agent runs: one by default; configurable to two when providers and token budgets allow.
- MiniMax tasks: one per Source Script by default.
- JiMeng generation: one active browser job by default because UI automation and rate limits are externally unstable.
- Downloads: may run concurrently after JiMeng exposes stable URLs.
- FFmpeg: one render per Project by default.
- Different Projects may run independently if system resources permit.

The scheduler enforces dependency edges and resource classes, not ad-hoc UI disabling.

## 9. Codex, Kimi, Agent, and Skill integration

### Batch mode

D10 persists portable Profiles and discovers local capabilities but does not yet execute batch Profiles. The later batch path must first build and validate a runtime-only `ProfileExecutionPlan`; the CLI command examples below describe that future Adapter boundary.

Codex batch roles use its stable non-interactive surface:

```text
codex exec --ephemeral --json --output-schema <schema> -o <result> <prompt>
```

- `--json` provides JSONL progress events.
- `--output-schema` constrains the final result.
- `-o` writes the final structured message.
- `--ephemeral` avoids retaining unnecessary provider session state.
- Saved CLI authentication may be reused if the user chooses it. A configured `CODEX_API_KEY` slot alone grants nothing; a later batch runner may pass its value only after the resolved Installation and an application-local Credential Grant authorize that exact release.
- Inference-only roles use a read-only workspace and receive only the files needed for the stage.

Codex documents these behaviors in its [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode) and [CLI command reference](https://learn.chatgpt.com/docs/developer-commands?surface=cli).

Kimi batch roles use the official stream-JSON output and an explicit Skills directory where configured. Kimi documents `--model`, `--skills-dir`, session continuation, and machine-readable output in its [command reference](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-command.html).

### Interactive mode

- Launch the selected CLI in a PTY.
- Render stdout/stderr through an xterm-compatible console inside the Agent drawer.
- Forward user keystrokes and resize events to the PTY.
- Persist only redacted transcript events and the CLI session identifier when available.
- Cancellation first sends the provider's graceful interrupt, then kills the process tree after a timeout.

This D10 surface is an interactive local CLI session, not a batch Agent Profile run. It does not create an isolated stage, inject discovered Skills or structured-output schemas, run the Profile prompt, or convert `secretSlotIds` into environment variables. Those behaviors require a validated `ProfileExecutionPlan` and remain part of the later batch Agent Runner.

### Skill discovery

Search in this order:

1. Skills bundled with the application.
2. Project `agents/skills/`.
3. User-configured directories.
4. Provider-discovered global Skills.

Codex and Kimi both support reusable Agent Skills. Kimi documents project and additional Skill directories in its [Skills documentation](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/skills.html). A portable Profile records each selected Skill by stable ID and content hash. Discovery resolves paths only in application-local memory; a later batch run copies authorized Skill content into its isolated stage and records hashes, never resolved host paths, so content changes correctly invalidate outputs.

### Default Agent Profiles

- Script Editor: extract narratable content, headings, story beats, and candidate boundaries.
- Character Designer: extract one to three protagonists, states, and Text Identities.
- Storyboard Director: create timed Storyboard Shots from Timeline, Beat Map, and Character Designs.
- Prompt Writer: compile JiMeng prompts and negative constraints.
- Timeline Reviewer: validate timing, coverage, entity names, and output schema.

Each default profile inherits the CLI provider's recommended model unless the user pins a model. This avoids freezing a deprecated model identifier.

## 10. MiniMax narration

The default Adapter uses MiniMax asynchronous long-text speech generation because its official API supports long input, audio metadata, and precise sentence-level subtitle timestamps. The generated file URL is temporary, so the Adapter downloads the audio immediately into the Project before marking the node successful. See the [MiniMax API overview](https://platform.minimax.io/docs/api-reference/api-overview).

Configuration fields:

- API region/base URL;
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

## 12. BGM and rough audio cut

- Import and index local music files without copying them until the user chooses to make the Project self-contained.
- Analyze BPM, beat positions, downbeats where available, section energy, duration, and loudness locally.
- Let the user audition and order multiple tracks.
- Compose a rough mix led by narration: trim/loop BGM, crossfade transitions, apply ducking under speech, and cap music loudness.
- Store the Beat Map and rough mix as artifacts.
- Storyboard cuts may snap to a nearby beat only inside a configurable tolerance and only if the semantic boundary remains intact.

## 13. JiMeng Chrome automation

### Chrome profile

- Store a dedicated user-data directory under Application Support.
- Open visible external Chrome so the user can log in and solve verification.
- Never attach to the user's default Chrome profile.
- Record only session availability, not cookies or credentials, in Project state.

### Adapter behavior

1. Verify login and page readiness.
2. Select JiMeng 4.0, 4.1, 4.5, or 4.6.
3. Select 2K and the per-shot source ratio.
4. Enter the prompt and upload protagonist state references when required.
5. Submit and wait through observable page states.
6. When verification appears, emit `interaction.required` and wait for `browser-ready`.
7. Download every successful result, even when fewer than four are returned.
8. Hash and register Candidate Images.
9. Select the first successful candidate deterministically.
10. Retry only failed shots up to the configured limit.

Selectors and page-state rules live in a versioned Adapter resource, never in Timeline or UI code. A local fixture page covers automation tests; a real-site smoke test is manual/credential-gated.

## 14. Rendering

For each Storyboard Shot, the Timeline provides source image, crop-safe region, start/end frame, and one motion:

- slow push-in;
- slow pull-out;
- horizontal pan;
- vertical pan.

The Render Engine builds deterministic 30-fps transforms, respecting the Primary Aspect Ratio and subtitle safe area. It combines:

- selected images;
- Narration Master;
- rough/final BGM mix;
- SRT-derived subtitle track;
- transitions limited to cuts and audio fades for version one.

The final MP4 is validated with ffprobe-compatible metadata for dimensions, duration, frame rate, codecs, and audio presence before packaging.

## 15. Secret and permission model

- Secrets live outside Project packages in an encrypted application settings file protected through Electron `safeStorage` on macOS.
- Project documents may store only Secret Slot IDs as credential requirements. Configured/unconfigured status is an application-local projection, not Project authority.
- A configured Secret Slot does not authorize release. A later batch runner must match the Profile to an application-local CLI Installation and Credential Grant before adding an approved value to one child-process environment.
- D10 has no Credential Grant store and therefore does not release Profile-declared secrets to the interactive console. Saved CLI authentication remains owned by the CLI itself.
- Logs pass through redaction before persistence or UI display.
- The Renderer never receives a secret value after submission.
- Chrome login cookies remain inside the dedicated Chrome profile.
- Future batch Agent workspaces contain only inputs, Skill copies, and schema files named by a validated `ProfileExecutionPlan`; they do not receive the global Project tree by default.

## 16. UI architecture

- Renderer state is a projection of Production Engine snapshots plus ordered events.
- TanStack Query or an equivalent cache may manage queries in memory, but no browser persistence is authoritative.
- Local form state is permitted for unsaved edits.
- Every command uses the latest known revision to detect stale windows.
- A changed snapshot scope triggers targeted re-query rather than replacing a giant global object.
- The Agent console and Chrome takeover are secondary surfaces; the six-stage production path remains visually primary.

## 17. Verification strategy

### Highest test seam

Most behavior is tested through `ProductionEngine.execute`, `inspect`, and `events` using temporary Project packages. Fake Adapters are real alternate implementations at genuine seams; internal functions are not mocked.

### Adapter contract tests

- Batch Agent Runner: `ProfileExecutionPlan` validation, isolated-stage inputs, Skill hashes, JSONL, schema result, cancellation, credential grants, and redaction.
- Interactive Agent Console: validated Installation selection, PTY input/output, resize, cancellation, and redaction; no batch workspace, Skill injection, or Profile secret release.
- MiniMax: request mapping and status polling against a deterministic HTTP fixture; real API smoke test opt-in.
- Chrome/JiMeng: Playwright against a local fixture; real account smoke test manual.
- Render Engine: short media fixture, ffprobe-visible assertions.

### Desktop journey

A Playwright Electron test creates a Project, configures fixture providers, imports a tiny script, runs the full DAG, accepts default candidate one, renders a short MP4, closes the app, reopens the Project, and verifies the completed state remains.

## 18. Packaging boundary

The first prototype is runnable from source and can be packaged as an unsigned local macOS application. Signing, notarization, auto-update, and App Store constraints are intentionally deferred. Runtime discovery preflights Chrome, Codex, Kimi, FFmpeg, and required API configuration before starting a production run.

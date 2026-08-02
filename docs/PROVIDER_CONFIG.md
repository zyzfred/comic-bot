# Provider and credential configuration

## 1. Scope

Provider configuration and runtime authority are local to the application. Projects may carry only safe provider settings and symbolic references; they cannot override executable identity, Credential Grants, probe evidence, or production admission. Secret values never enter Projects. The Project stores only an Agent Profile ID, provider settings that are safe to share, and a Secret Slot ID requirement.

## 2. Global settings

Global non-secret settings include:

- executable paths, detected versions, and app-issued runtime capabilities;
- provider base URLs or regions;
- preferred models and voice IDs;
- Skill discovery directories;
- dedicated Chrome path and profile directory;
- FFmpeg and ffprobe paths;
- default BGM library directories;
- storage and cache limits.

Secret values are stored as encrypted blobs through the Secret Store. The Renderer can ask whether a slot is configured but cannot read the value back.

## 3. Secret slots

Initial slots:

- `secret_slot_minimax_api_key`
- `secret_slot_codex_api_key`
- `secret_slot_kimi_api_key`
- `secret_slot_custom_agent_token`

The UI uses `已配置`, `未配置`, `替换`, and `移除`. It never echoes the full value after save.

## 4. Codex CLI

Configuration:

- executable path, default `codex`;
- authentication mode: saved CLI login; the scoped API-key slot remains configuration-only until Credential Grants exist;
- model strategy: provider default or pinned model;
- reasoning effort;
- Skill directories;
- split-filesystem permission request (`read_only` or `stage_workspace_write` at the portable Profile layer);
- timeout; `profile.retryLimit` is stored for the future scheduler and is not an automatic D20 retry policy.

Batch behavior:

```text
codex exec --ephemeral --json --strict-config \
  --config 'default_permissions="staticcomic_stage"' \
  --config 'permissions.staticcomic_stage.filesystem={ ":minimal" = "read", ":workspace_roots" = { "." = "write" } }' \
  --config 'permissions.staticcomic_stage.network.enabled=false' \
  --output-schema <schema> -o <result> <prompt>
```

`staticcomic_stage` is a named split-filesystem permission profile. Codex receives its minimal runtime reads, while the isolated stage is the sole workspace root and is read-only or writable according to the portable Profile. Sandbox-tool network access is disabled. Each discovery runs a bounded real probe that must both write inside the stage and fail to read a sibling sentinel outside it. Only after both conditions are freshly proven may Main grant the canonical Codex Installation the application-local `production_batch_v1` capability; ordinary capability or probe failures appear as `版本不支持`, while discovery setup failures use the existing unable-to-check problem flow. Product batch therefore fails closed.

`production_batch_v1` is application-issued authority, not portable configuration. A Project, imported Profile, hand-edited registry entry, Kimi Installation, or custom Installation cannot request or self-assert it. Production settings and runtime resolution use the same capability check; a missing or console-only binding fails with `agent.cli_production_unavailable` and leaves the Profile valid for remapping.

The Production Engine does not spawn Codex from the Utility Process. Its `RemoteBatchAgentRunner` sends typed resolve and run reverse RPC to Main, where `LocalBatchAgentRunner` owns the isolated stage, child process, timeout, and local cancellation. D20 cancels a pending Main-owned run only when the Utility reverse-RPC boundary closes; it exposes no user-facing production cancel command.

D20 does not automatically retry a failed Codex run. Choosing `再试一次` starts a new Agent Run linked to its predecessor through `retryOfRunId` and an incremented `attempt`, subject to a hard 10,000-attempt safety ceiling. The future scheduler, not the current Script Analysis path, will interpret `profile.retryLimit` as an automatic retry policy.

D20 has no application-local Credential Grant. It may reuse authentication already owned by the Codex CLI, but it never adds the configured `CODEX_API_KEY` slot to a batch environment. A batch Profile with any `secretSlotIds` entry is rejected before stage creation. Codex supports JSONL progress, JSON Schema-constrained output, and final-message output; D20 always starts an ephemeral non-resumed batch session. See [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode).

Interactive behavior launches `codex` in a PTY and streams it into the Agent console.

## 5. Kimi CLI

Configuration:

- executable path, default `kimi`;
- saved OAuth login for interactive use; a future temporary scoped key may use `KIMI_MODEL_API_KEY` with an explicit `KIMI_MODEL_NAME` after Credential Grants exist;
- optional `KIMI_MODEL_BASE_URL` for that temporary model channel;
- model strategy;
- `--skills-dir` or provider-discovered Skills;
- machine-readable stream format;
- timeout; `profile.retryLimit` remains declarative because D20 does not schedule automatic Kimi retries.

The Kimi Adapter is exercised against the same structured-result, local process-cancellation, output-limit, and Skill-staging contract as Codex. This is contract coverage only: Kimi receives no `production_batch_v1` capability and remains a user-controlled interactive PTY in version one. Product batch remains disabled until it has an isolated HOME; isolation from global MCP configuration, rules, and Skills; an operating-system-enforced stage-only sandbox with a real outside-sentinel probe; and an explicit network and credential policy.

The CLI does not consume `KIMI_API_KEY` directly from the process environment. A future application-local Credential Grant may authorize an explicit, non-persistent `KIMI_MODEL_*` channel, but D20 releases neither channel; a portable Project declaration alone never releases a credential. Kimi's current official CLI supports model selection, custom Skill directories, session continuation, and stream-JSON output. See [Kimi environment variables](https://www.kimi.com/code/docs/en/kimi-code-cli/configuration/env-vars.html), [Kimi command reference](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-command.html), and [Kimi Skills](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/skills.html).

### Custom CLI installations

A custom CLI may be registered only for the interactive Agent console. Its accepted user-declared capabilities must exclude `production_batch_v1`; any production claim is rejected rather than stripped or trusted. Custom production batch support requires the same HOME, global MCP/rules/Skills, operating-system sandbox, outside-sentinel, network, and credential controls as a built-in provider, plus an application-owned batch protocol so executable-specific arguments and output behavior do not leak into the Production Engine interface.

## 6. Default runtime Agent Profiles

The application ships with editable defaults:

| Profile | Default Agent | Model | Bundled Skill | Result contract |
|---|---|---|---|---|
| 剧本整理 | Codex CLI | provider default | `staticcomic-script-editor` | Source Script Analysis |
| 主角设计 | Codex CLI | provider default | `staticcomic-character-designer` | Character Designs |
| 文字分镜 | Codex CLI | provider default | `staticcomic-storyboard` | Storyboard Shots |
| 即梦提示词 | Codex CLI | provider default | `staticcomic-jimeng-prompt` | Prompt Manifest |
| 时间轴检查 | Codex CLI | provider default | `staticcomic-timeline-review` | Validation Report |

The shipped defaults bind Codex, but a Codex kind alone is not production authority: the exact local Installation must carry app-issued `production_batch_v1`. Users may choose another admitted Installation and change a Profile's model or Skills. Imported Profiles bound to Kimi or custom Installations remain valid, but those Installations are console-only in version one, so production fails closed until the Profile is remapped to an admitted Installation.

Provider-default models are deliberate: current recommended model identifiers can change, while users can still pin a tested model when reproducibility matters.

## 7. MiniMax

Configuration:

- API base URL or region;
- API key secret slot;
- long-text speech model;
- fantasy male voice ID;
- fantasy female voice ID;
- default voice, male by default;
- output format and sample rate;
- characters-per-minute calibration.

Shipped global-region defaults use `speech-2.8-hd`, male `Chinese (Mandarin)_Gentleman`, female `Chinese (Mandarin)_Mature_Woman`, MP3/32 kHz/mono, and the encrypted `secret_slot_minimax_api_key`. Voice IDs are provider configuration, while UI and domain contracts retain only opaque IDs plus male/female presentation metadata.

The narration-service setting accepts exactly two fixed regions, never an arbitrary base URL. The MiniMax Adapter maps the selected region internally:

- 中国大陆 uses `https://api.minimaxi.com` and a key created through the China MiniMax Developer Platform.
- 国际 uses `https://api.minimax.io` and a key created through the international MiniMax Platform.

The region is a non-secret, local application setting; it is not written into a Project. Existing installations without a saved region retain the historical international route until the user explicitly changes it. A credential rejection is presented as a safe Key-or-region mismatch, while an unreadable local service setting remains a separate configuration recovery path; neither retains a provider response body. Both can offer one explicit pre-task resubmission only when no provider identifier was recorded.

The Adapter uses synchronous T2A only for a bounded preview and calibration sample. Preview text is collected with a 200-code-point bounded iterator. Formal narration uploads pause-marked UTF-8 text, creates an asynchronous long-text task, polls no faster than the documented limit, and downloads the result immediately because the generated file is available for only nine hours. Pause markup uses a linear suffix index and source-range chunks, including for punctuation-heavy near-limit input. The full submit/poll/download/persist lifecycle shares one global `tts` slot. Completion means audio and normalized sentence timestamps have been copied into the Project and hashed, not merely that a provider task succeeded. See [MiniMax async guide](https://platform.minimax.io/docs/guides/speech-t2a-async) and [task status API](https://platform.minimax.io/docs/api-reference/speech-t2a-async-query).

The Adapter treats task creation as a paid side-effect boundary. A lost or malformed task-creation response becomes non-retryable `narration.submission_uncertain`; the Production Engine applies the same classification when task creation returns but its task-ID checkpoint cannot be proven durable. In either case the Engine retains the original `submitting` generation and requires a separate confirmation carrying that exact generation ID before any replacement request. If the task-ID checkpoint did commit and only the acknowledgement was lost, the Engine rereads it and continues the existing task. Provider configuration does not weaken this rule, and automatic recovery is disabled until this Adapter has a reliable idempotency key or an exact task-reconciliation mechanism. Product-facing recovery copy uses `语音服务`; MiniMax response and task details remain inside this Adapter boundary.

Characters per minute never passes through as MiniMax's numeric `speed`. The Main-owned calibrated Adapter first measures the selected model/voice at provider speed 1 with a punctuation-free Chinese sample, then maps the requested CPM against that observed baseline. Unknown, out-of-range, or unmeasurable calibrations fail closed.

The retrieved bundle and total expanded entries are each capped at 64 MiB and streamed into a private, app-profile staging directory owned by the single running Electron instance. A dedicated decoder worker inflates ZIP entries, scans MP3 frames, and validates sentence timing away from Electron Main's event loop. Main sends Utility only a short-lived staging capability with path, byte length, SHA-256, media metadata, and normalized timings; Utility reopens the single-link regular file without following symlinks, verifies its exact bytes with cancellation still active, and releases the capability in `finally`. Late and abandoned descriptors are also released, with a ten-minute lease as the final backstop. Unknown archive layouts fail as `narration.artifact_invalid`; the Utility Process and Project never receive provider URLs, credentials, task tokens, or raw bundle metadata. Draft and locked-Master playback use a revocable, Range-aware `static-comic-media:` capability, so whole formal audio buffers never cross Main IPC or preload. Renderer deliberately does not decode formal tracks into full PCM; it shows sentence timing until a trusted worker can produce a fixed-size derived waveform envelope.

The settings screen reports whether the encrypted slot is configured; the Voice stage's `试听` is the operational connection check. A key is not considered usable merely because it was saved.

The real asynchronous contract smoke is opt-in because it sends billable text. Run it only with an authorized test key:

```bash
RUN_MINIMAX_NARRATION_SMOKE=1 \
MINIMAX_NARRATION_SMOKE_ACK_COST=YES \
MINIMAX_API_KEY='<test key>' \
pnpm vitest run tests/narration/minimax-narration-smoke.test.ts
```

The ordinary test suite skips this file and uses deterministic HTTP/provider fixtures. The smoke keeps the key in process memory only and never writes it into a Project, fixture, log, or assertion output.

## 8. Chrome and JiMeng

Configuration:

- Google Chrome executable path;
- dedicated user-data directory;
- JiMeng page URL;
- default model: user choice among 4.0, 4.1, 4.5, and 4.6;
- default 2K setting;
- generation timeout and shot retry limit.

There is no JiMeng API key in version one. Authentication occurs in visible Chrome.
When Candidate Image generation reaches `login_required`, the workspace presents
`打开 Chrome`; after the user completes login, `我已登录` validates the expected
page state and resumes the waiting stage. Version one has no separate Settings-level
`检查登录` action. This app-dedicated browser authentication is a required real-user
step: a login in another Chrome profile does not satisfy it, and the application
never automates past login or security verification without the matching explicit
user acknowledgement.

## 9. Media tools

Configuration:

- FFmpeg path;
- ffprobe path;
- local beat-analysis implementation path when it is a separate executable;
- output/cache directory and size limit.

Preflight reports one Chinese state per tool: `可用`, `未找到`, `版本不支持`, or `需要检查`.

## 10. Preflight

Before a production target starts, the engine checks only capabilities required by that target. Agent-backed production requires `production_batch_v1` on the exact resolved Installation; interactive availability of Codex, Kimi, or a custom CLI is insufficient and is checked only when opening the Agent console. For example, Script Analysis does not require Kimi, Chrome, or FFmpeg. A missing or console-only Agent binding fails with `agent.cli_production_unavailable`; other missing configuration emits one `interaction.required` event with a Chinese title, explanation, and action to open the correct settings section.

# Provider and credential configuration

## 1. Scope

Provider configuration is global to the local application and can be overridden by Project references. Secret values never enter Projects. The Project stores only an Agent Profile ID, provider settings that are safe to share, and a secret slot ID.

## 2. Global settings

Global non-secret settings include:

- executable paths and detected versions;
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
- authentication mode: saved CLI login or scoped API key;
- model strategy: provider default or pinned model;
- reasoning effort;
- Skill directories;
- sandbox/permission policy;
- timeout and retry limit.

Batch behavior:

```text
codex exec --ephemeral --json --output-schema <schema> -o <result> <prompt>
```

The `CODEX_API_KEY` value is added only to the spawned process environment. Codex officially supports JSONL progress, JSON Schema-constrained output, final-message output, and resumed non-interactive sessions. See [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode).

Interactive behavior launches `codex` in a PTY and streams it into the Agent console.

## 5. Kimi CLI

Configuration:

- executable path, default `kimi`;
- saved OAuth login; or a temporary scoped key through `KIMI_MODEL_API_KEY`, paired with an explicit `KIMI_MODEL_NAME`;
- optional `KIMI_MODEL_BASE_URL` for that temporary model channel;
- model strategy;
- `--skills-dir` or provider-discovered Skills;
- machine-readable stream format;
- timeout and retry limit.

The CLI does not consume `KIMI_API_KEY` directly from the process environment. The application therefore uses only the explicit, non-persistent `KIMI_MODEL_*` channel when a future application-local Credential Grant authorizes a temporary key; a portable Project declaration alone never releases one. Kimi's current official CLI supports model selection, custom Skill directories, session continuation, and stream-JSON output. See [Kimi environment variables](https://www.kimi.com/code/docs/en/kimi-code-cli/configuration/env-vars.html), [Kimi command reference](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-command.html), and [Kimi Skills](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/skills.html).

## 6. Default runtime Agent Profiles

The application ships with editable defaults:

| Profile | Default Agent | Model | Bundled Skill | Result contract |
|---|---|---|---|---|
| 剧本整理 | Codex CLI | provider default | `staticcomic-script-editor` | Source Script Analysis |
| 主角设计 | Codex CLI | provider default | `staticcomic-character-designer` | Character Designs |
| 文字分镜 | Codex CLI | provider default | `staticcomic-storyboard` | Storyboard Shots |
| 即梦提示词 | Codex CLI | provider default | `staticcomic-jimeng-prompt` | Prompt Manifest |
| 时间轴检查 | Codex CLI | provider default | `staticcomic-timeline-review` | Validation Report |

Equivalent Kimi presets are included and point to the same open Agent Skills. Users may duplicate a profile and change Agent, model, Skills, permissions, or output schema.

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

The Adapter prefers MiniMax asynchronous long-text speech generation because the official API currently supports long inputs, output metadata, and precise sentence-level timestamp/subtitle information. Generated download URLs are temporary, so completion means the audio has been copied into the Project and hashed, not merely that a provider URL exists. See [MiniMax API overview](https://platform.minimax.io/docs/api-reference/api-overview).

The settings screen provides `检查连接` and `生成试听`; a key is not considered usable merely because it was saved.

## 8. Chrome and JiMeng

Configuration:

- Google Chrome executable path;
- dedicated user-data directory;
- JiMeng page URL;
- default model: user choice among 4.0, 4.1, 4.5, and 4.6;
- default 2K setting;
- generation timeout and shot retry limit.

There is no JiMeng API key in version one. Authentication occurs in visible Chrome. `检查登录` opens or focuses Chrome and validates the expected page state.

## 9. Media tools

Configuration:

- FFmpeg path;
- ffprobe path;
- local beat-analysis implementation path when it is a separate executable;
- output/cache directory and size limit.

Preflight reports one Chinese state per tool: `可用`, `未找到`, `版本不支持`, or `需要检查`.

## 10. Preflight

Before a production target starts, the engine checks only capabilities required by that target. For example, script analysis does not require Chrome or FFmpeg. Missing configuration emits one `interaction.required` event with a Chinese title, explanation, and action to open the correct settings section.

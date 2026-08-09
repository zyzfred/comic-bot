# UI specification

## 1. Visual thesis

**A quiet Apple-like production workspace whose memorable element is a precisely aligned eight-stage rail.**

The product is dense because the work is dense, but it should never feel like an enterprise admin panel. Keep the accepted macOS layout and Chinese Apple-like copy, while using the engineered restraint documented in the [x.ai DESIGN.md reference](https://github.com/VoltAgent/awesome-design-md/blob/main/design-md/x.ai/DESIGN.md): an airy neutral canvas, white primary surfaces, hairline separators, compact cards, pill buttons, and tracked monospace labels. Light appearance is the product default; dark appearance preserves the same geometry and hierarchy with dark tokens. The interface reveals detail only when the user selects an Episode, Storyboard Shot, run, or warning.

Blue and purple are permitted only as small, solid semantic accents. Never use a blue-purple gradient or a large blue or purple surface.

## 2. Product language

All product-facing copy is Simplified Chinese.

Allowed non-Chinese content:

- provider and product names such as Codex、Kimi、MiniMax、Chrome、即梦 when identity is required by configuration, selection, or an explicitly opened technical detail;
- model identifiers;
- file names and paths;
- raw CLI/provider output inside the clearly labeled Agent console;
- technical metadata explicitly opened by the user.

Development languages, code identifiers, test names, and commit messages are unrestricted.

### Apple-like Chinese copy rules

- Start actions with verbs: `导入剧本`、`生成旁白`、`继续生图`、`导出成片`.
- Keep button labels within six Chinese characters when practical.
- Do not repeat the selected object's noun in every action. Use `重新生成`, not `重新生成当前旁白音频`.
- Use calm present-progress language: `正在生成旁白…`, not `AI正在全力创作！`.
- Do not use exclamation marks for normal success or failure.
- Avoid AI jargon in the main flow. Say `检查分镜`, not `执行多模态语义一致性审核`.
- State what happened before technical detail.
- Pair every recoverable error with one clear action.
- Use destructive wording only when data is actually removed: `删除候选图`.
- Never show a raw exception as finished product copy.

### Error pattern

```text
Title: 无法连接语音服务
Body: 请检查密钥和网络连接，然后再试一次。
Primary: 再试一次
Secondary: 打开设置
Detail disclosure: 查看详情
```

## 3. Window shell

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ ● ● ●   静态漫工作台 · 凡人静态漫                       ▶ 继续   ···       │
├───────────────┬─────────────────────────────────────────┬────────────────────┤
│ 项目           │ 剧本  声音  分集  节拍  分镜  生图  成片  │ 检查器             │
│               ├─────────────────────────────────────────┤                    │
│ 凡人静态漫    │                                         │ 当前镜头           │
│               │              主工作区                   │ 时长  4.2 秒       │
│               │                                         │ 运镜  缓慢推近     │
│               │                                         │ 画幅  3:4          │
│               │                                         │                    │
│ 素材库        ├─────────────────────────────────────────┤                    │
│ Agent         │ Agent 控制台（可收起）                  │                    │
│ 设置          │                                         │                    │
└───────────────┴─────────────────────────────────────────┴────────────────────┘
```

- Left sidebar: Projects, asset library, Agent, settings.
- Center: eight-stage rail followed by the current stage workspace. Episodes is the stage between Voice and Rhythm, where the user selects its Source and Episode and reviews subtitles. Characters is the stage between Rhythm and Storyboard.
- Right inspector: selected Episode, track, Storyboard Shot, candidate, or run.
- Bottom drawer: Agent console, production log, or warnings. Closed by default unless attention is required.
- Toolbar: current Project, current activity, primary action, overflow menu.
- Top shell: a 24 px native traffic-light strip, a 44 px titlebar, and a quiet theme toggle on the right.
- Use the native macOS traffic-light region and safe titlebar drag area.

Recommended desktop dimensions:

- minimum window: 1,180 × 720;
- sidebar: 224 px, resizable 196–300 px;
- inspector: 304 px, resizable 280–420 px;
- console: 220 px default, resizable, collapsible;
- center has a minimum useful width of 620 px.

## 4. Visual system

### Typography

- UI: system font stack so macOS uses SF Pro and Simplified Chinese uses PingFang SC.
- Numbers and timecodes: SF Mono-compatible monospace.
- Window title: 13 px semibold.
- Stage heading: 22 px semibold.
- Body: 13 px regular.
- Secondary metadata: 11–12 px.

### Color

Light appearance is the default:

- canvas: `#F6F6F2`;
- primary surface: `#FFFFFF`;
- secondary surface: `#EEEEEA`;
- primary text and primary action: `#0A0A0A`;
- secondary text: `#5F5F5A`;
- separator: `rgba(0,0,0,.10)`;
- current/running accent: `#365F82`;
- explicit Candidate Image selection: `#715FA6`;
- attention: `#C45100`;
- failed: `#BD2C23`.

Dark appearance is opt-in from the titlebar and keeps the same layout, spacing, and semantic roles:

- canvas: `#0A0A0A`;
- primary surface: `#141414`;
- secondary surface: `#1A1A1A`;
- primary text and primary action: `#FFFFFF`;
- secondary text: `#A6A6A0`;
- separator: `rgba(255,255,255,.10)`;
- current/running accent: muted blue `#A0C3EC`;
- explicit Candidate Image selection: muted violet `#C4B5FD`;
- attention: sunset orange `#FF7A17`;
- failed: `#FF5F57`.

The production rail itself is monochrome. Muted blue appears only on the current node and selected Storyboard Shot; muted violet appears only on the selected Candidate Image. These are solid colors, never gradients. Scene thumbnails may contain story-driven color, but application chrome remains neutral.

### Shape and depth

- action button radius: full pill;
- form control radius: 8 px;
- card radius: 8 px;
- media radius: 8 px;
- buttons and statuses use pills; cards remain compact rectangles;
- one-pixel separators carry hierarchy; light mode may use only a subtle shadow for dialogs and floating cards;
- sidebar may use subtle macOS material translucency; content surfaces stay opaque and avoid broad elevation.

### Motion

- stage change: 160 ms crossfade plus 6 px horizontal shift;
- drawer open: 180 ms transform;
- current stage emits a slow, restrained radial glow from the centered node;
- progress values animate only when changes are meaningful;
- respect Reduce Motion by replacing transforms and glow with a static focus ring.

## 5. Production rail

Stages are always shown in this order:

1. `剧本`
2. `声音`
3. `分集`
4. `节拍`
5. `角色`
6. `分镜`
7. `生图`
8. `成片`

Each stage displays one state:

- not started: gray dot;
- ready: hollow neutral dot;
- running: muted-blue outlined dot with a static outer ring;
- waiting: orange outlined dot;
- complete: white check on dark, black check on light;
- stale: circular arrow;
- failed: red alert.

Geometry is deterministic: the eight stages occupy eight equal grid cells with no inter-cell gap; every node is centered in its cell. The track starts at the first node center, ends at the eighth node center, and sits exactly on the nodes' vertical midpoint. Progress ends at the current running node center. Track and progress never derive their offsets from approximate percentages of the outer rail.

Clicking a stage opens it but does not silently start work. The toolbar primary action reflects the selected stage, such as `生成旁白` or `继续生图`.

## 6. Screens

### Welcome

- Title: `开始创作`
- Body: `新建一个本地项目，或继续最近的项目。`
- Primary: `新建项目`
- Secondary: `打开项目`
- Recent section: `最近项目`
- Empty: `还没有项目`

Project creation asks for:

- project name;
- save location;
- Primary Aspect Ratio: `竖屏 9:16` or `横屏 16:9`;
- note below ratio: `创建后不可更改`.

### Newer Project compatibility

When a selected Project has a format newer than this app supports, replace the entire production workspace with one calm, non-editable compatibility screen. Do not mount the production rail, Episode list, Agent console, recovery UI, or any provider action. Opening and closing this screen must not modify the Project.

- Badge: `只读兼容`
- Eyebrow: `项目格式较新`
- Title: `项目来自较新版本`
- Body: `当前版本会以只读方式打开，不会修改项目内容。请更新“静态漫工作台”后继续编辑。`
- Version label: `格式兼容`
- Version value: `项目格式 {version} · 当前支持 {supportedVersion}`
- Only action: `打开其他项目…`

Show the Project name and canonical package path as read-only metadata. The page may expose no retry, save, run, browser, or export action; attempting a mutation through another desktop surface still maps stable `project.read_only` to the same upgrade guidance rather than displaying a raw exception.

### Project overview

Show:

- production rail;
- Episode list and durations;
- current active run;
- warnings, including `需人工补足 18.4 秒`;
- next recommended action;
- recent outputs.

Primary copy examples:

- `导入剧本`
- `继续上次任务`
- `检查待处理项`
- `打开成片`

### Script stage

- Source Script list on the left of the central workspace.
- `导入剧本` opens one TXT picker that accepts one or multiple files,
  preserves picker order, and selects the last newly imported Source after the
  whole batch is published. A rejected selection offers `重新选择`; it
  never redirects the user into replacing an existing Source.
- Narratable text editor in the center.
- Structured sections and Agent findings in the inspector.
- Heading rows use `不朗读` status.
- Primary actions: `分析剧本`, `重新分析`, `保存修改`.
- `保存修改` writes a user narration override without changing the immutable Agent analysis. While saving, show `正在保存…`; after success, show `旁白修改已保存`. If persistence fails, keep the editor text and show `无法保存旁白` with `修改仍保留在编辑器中。请再试一次。`.
- Analysis shows an indeterminate progress track with real preparation, cache-check, Agent, validation, and saving phase text. Ordered `ProductionEvent` updates travel from Utility through Main and preload while the `runSourceAnalysis` request itself remains pending until the terminal snapshot.
- After the durable `script.analysis.started` event supplies an active run ID, replace the analysis action with `停止分析`; while that exact stop request is pending, show `正在停止…`. Keep that Source selected across every workspace until the run is terminal. A late stop response refreshes the Source snapshot and must never clear or terminate a successor run.
- A cancelled or interrupted ephemeral run is never restarted automatically. Show a calm explanation and only `重新运行`; the action sends the displayed predecessor run ID so one linked retry can begin. If a complete validated local result exists but was not published, show `可以继续恢复` and `继续恢复`; success explains `本次使用本地已完成结果，没有再次调用 Agent。`
- Schema and semantic validation problems use concise Chinese copy and offer `再试一次`; a resource-limit problem instead explains that the Source must be shortened and offers `替换原文`.
- Source replacement, Profile/Schema changes, executable/model/runtime changes can make an existing result stale. Use `分析结果需要更新` with `剧本、分析设置或运行环境已变化。请重新分析。` Failed re-analysis preserves the previous readable result and any unsaved local edit. A verified v7 provider-default artifact may expose `继续恢复` only after v8 validates its exact local Run and Adapter-declared compatibility; the user chooses this local recovery, which does not call Agent, preserves any unchanged locked Narration Master, and shows `正在恢复本地分析结果…` rather than false re-analysis progress. If that same Source has a current persisted narration task, recovery may continue that known task only; it never creates another narration submission.
- Source spans shown in the inspector address the original text by UTF-16 code units; UI copy never calls them byte offsets. Resource-limit, Schema, and semantic validation failures never expose validator details or raw exceptions.

### Narration stage

- audio playback and sentence timing ruler;
- a true waveform remains deferred until a trusted worker can produce a fixed, at-most-192-point envelope without decoding a full formal track in the Renderer;
- a searchable voice shelf sourced from the current MiniMax catalog, limited to Mandarin system voices and already cloned voices, with `全部`、`男声`、`女声`、`已克隆` filters and male, female, and pending-classification groups;
- each voice card uses a stable Voice-ID-derived micro-waveform icon, exposes selected/cloned/audition state, and can play one fixed Chinese audition sentence from a portable Project-local cache; only one audition plays at a time;
- Provider-unclassified voices require an explicit local male/female classification before selection; no acoustic gender inference is claimed;
- catalog loading, empty, failure, and retry states remain visible without replacing an already selected valid voice;
- voice, generation speed, and three pause settings;
- preview controls;
- after complete narration generation and before lock, a 75%–125% whole-draft speed control applies local pitch-preserving processing and replaces only the pending draft plus its scaled sentence timings;
- duration compliance indicator;
- pronunciation dictionary disclosure;
- lock action.

Copy:

- `生成试听`
- `生成旁白`
- `锁定旁白`
- `预计 5 分 34 秒`
- `已降至每分钟 300 字`
- `仍需人工补足 12.7 秒`

Uncertain-submit state (`narration.submission_uncertain`):

- Treat it as a failed, non-retryable safety state, not as a stale draft or a normal service error. Keep the retained generation visible to the controller but do not expose its ID as ordinary product copy.
- Replace ordinary `生成旁白` and `再试一次` actions with exactly one dedicated action: `我已确认，重新生成`. The state card uses `语音任务状态待确认` and `上次请求可能已被语音服务接收。重新提交可能产生重复任务和费用。请先确认语音任务状态。`
- The dedicated action opens an independent confirmation dialog. It is not satisfied by a prior “旁白母版将失效” confirmation and is not cached or reused. Use `可能重复生成旁白`, `暂不生成`, and `仍要重新生成`, with body `如果语音服务已接收上一次任务，再次生成可能产生重复任务和费用。仅在确认没有可用任务后继续。`
- Confirmation carries the exact retained narration generation ID to the domain command. If the generation is absent or changed before execution, no provider request starts and the workspace remains blocked. Closing the dialog or choosing `暂不生成` performs no mutation.
- Source replacement, Script Analysis changes, narration text edits, and narration invalidation do not clear this card or restore ordinary generation actions. A missing-checkpoint state (`narration.checkpoint_invalid`) is likewise non-retryable and offers no paid resubmission path.
- When a provider task ID was durably checkpointed but its acknowledgement was lost, the workspace follows the resumed existing task instead of presenting a replacement-generation action. Automatic recovery from true submission uncertainty is allowed only after the active Narration Adapter can prove reliable idempotency or exact task reconciliation.
- After `继续恢复` completes, only the selected Source can resume a current persisted narration task. A damaged checkpoint from another Source cannot block it, and this continuation never submits a new narration task.
- Finished UI copy at this boundary is provider-neutral and says `语音服务`; provider names and response details remain in Adapter configuration or explicitly disclosed technical detail.

### Episode and subtitle stage

- The Source list exposes whether a locked Narration Master is ready, stale, or still waiting; `生成分集` and `更新分集` are scoped to the selected Source.
- The workspace lists Episode duration, Source-local frame range, real story boundaries, subtitle blocks, Timeline revision, and any Manual Padding Gap.
- Selecting a subtitle opens an inspector with read-only spoken text plus editable display text, inclusive start frame, and exclusive end frame. Integer frame controls show a derived 30 fps timecode and prevent negative values, inverted intervals, Episode overflow, and overlap with neighboring subtitles.
- `保存字幕` commits text and both boundaries together. While saving, use `正在保存…`; on failure, retain the selected Episode and the complete local draft with `字幕尚未保存。修改仍保留在输入框中，请再试一次。` A late response may update only the exact Episode/subtitle revision it was sent for.
- A stale Episode remains readable, but its subtitle fields are disabled with `旁白已更新。请先更新分集，再修改字幕。` Unsaved drafts are scoped by Narration Master hash, Episode, and subtitle: they survive revisions of the same Master and never cross into a regenerated Master lineage.
- Display-text changes show `已修改显示文字`; timing changes show `已修改时间边界`. Neither action claims to change the locked narration. `修改旁白` routes back to the explicit Narration invalidation flow.
- Loading and generation failures are distinct: a read failure offers `重新载入`, while a generation failure asks the user to confirm Script Analysis and Narration Master readiness.

### Rhythm stage

- an empty Episode automatically imports the bundled `古风静态漫bgm.wav`; an existing or user-selected plan is never overwritten;
- local BGM browser with play buttons;
- selected-track lanes;
- every default or user-imported track is initially planned to cover the exact narration duration; adjacent repetitions overlap for up to two seconds with fade-out/fade-in (safely narrowed for very short tracks), and the final partial repetition comes from the source tail;
- the workspace explains `循环衔接自动交叉淡化 2 秒；最后一段从歌曲结尾截取，并与旁白同时结束。`;
- a bounded RMS waveform, beats, energy sections, and narration overlay;
- ducking and snap-tolerance inspector;
- clip frame inputs never exceed the current Episode duration;
- leaving the stage, changing Source/Episode, reloading, or reopening with an unsaved plan requires explicit discard confirmation;
- unrelated Project revisions preserve and rebase the local plan; a changed BGM lineage keeps the draft visible and offers an explicit discard-and-reload recovery instead of silently replacing it;
- primary action: `生成粗剪`.

### Storyboard stage

Three views share one selection:

- list for fast text editing;
- grid for visual scanning;
- timeline for exact duration.

Each Storyboard Shot shows timecode, narration excerpt, narrative beat, prompt status, motion, source ratio, and protagonist states.

Copy:

- `生成分镜`
- `检查分镜`
- `重新生成本镜`
- `缓慢推近`
- `缓慢拉远`
- `横向平移`
- `纵向平移`

### Image stage

- truly virtualized Shot list and two-column grid; only the visible window and two overscan rows are mounted;
- candidate grid with ordinal `1`–`4`;
- first successful candidate visibly marked `默认`;
- user-selected candidate marked `已选择`;
- mutually exclusive filters: `全部`, `缺图`, `生成失败`, `默认`, `手动`;
- arrow keys move a local browsing focus without writing Project state; click or `Return` explicitly saves the focused candidate;
- Candidate previews use Main-owned opaque `static-comic-media://image/<token>` grants only for the virtualized visible window; Renderer never receives a Project path or image bytes;
- generation queue and Chrome state;
- a Shot blocked by any human takeover uses the neutral status `等待人工操作`; the takeover panel below supplies the exact reason;
- toolbar actions: `打开 Chrome`, `开始生图`, `继续生图`, `重试失败项`.

Login state (`login_required`):

- Title: `在 Chrome 中登录即梦`
- Body: `请在专用 Chrome 窗口中登录。登录状态只保存在浏览器中。`
- Primary: `我已登录`
- Secondary: `打开 Chrome`

Security-verification state (`verification_required`):

- Title: `需要完成安全验证`
- Body: `请在 Chrome 中完成即梦的安全验证。完成后回到这里继续。`
- Primary: `我已完成验证`
- Secondary: `打开 Chrome`

Task-inspection state (`recovery_required`):

- Title: `需要检查即梦任务`
- Body: `上次提交在确认前中断。请打开 Chrome 确认任务状态，再回到这里重新检查；工作台不会自动重复提交。`
- Primary: `重新检查`
- Secondary: `打开 Chrome`

The three states are mutually exclusive and selected only from `interaction.kind`.
While any state is visible, paid submission, batch retry, and per-Shot retry remain
blocked; the workspace shows only the matching human-takeover actions and never a
raw browser error.

### Final stage

- dark contact-sheet workspace with one playable opaque video surface;
- final Timeline summary for duration, Shot count, subtitle count, Primary Aspect Ratio, 2K dimensions, and CFR 30;
- local subtitle safe-area toggle that never edits Timeline or SRT authority;
- Shot-level progress plus mutually exclusive preview/final/cancel operations;
- exact non-blocking Manual Padding warning;
- failed/cancelled retry uses the persisted target after restart;
- an already published preview remains playable while final rendering runs, fails, or is cancelled;
- video playback authorization is requested only while the Final stage is visible and is released when the user leaves it;
- initial workspace read failure hides generation actions and offers only `重新载入`;
- missing local video tools offer `再试一次`; that action re-runs tool discovery and the same render target without restarting the application;
- after a final render completes, show three independent actions: `预览成片`, `在 Finder 中显示`, and `导出素材包`; opening or leaving the Final stage never starts export by itself;
- `预览成片` plays the current opaque final-video authorization in the Project, while `在 Finder 中显示` asks the trusted desktop boundary to reveal the current verified MP4 without exposing a filesystem path to the Renderer;
- `导出素材包` creates or reuses the Project-local `.staticcomic-delivery` directory defined by the Delivery contract; it does not silently convert that directory into a ZIP archive;
- the Delivery Bundle panel shows `尚未就绪`、`可以导出`、`正在导出…`、`已导出`或可恢复失败状态, plus a five-group content checklist and exactly five verification results: Schema, file presence, video playback, output properties, and secret scan;
- completed Delivery UI may show the safe bundle name, file count, and total size, but never a Project or bundle filesystem path, raw exception, secret, cookie, or browser session detail;
- a Delivery Manual Padding warning remains non-blocking and reports both seconds and the exact frame count.

Local preview and final rendering never ask for JiMeng login. Candidate generation treats the app-owned Chrome profile as unauthenticated until that same profile reports readiness; a login in an unrelated browser profile cannot bypass this step. The app opens the dedicated browser for login or security verification and resumes only after the user confirms the matching action. Cookies and credentials remain browser-owned and never appear in Project state or Final-stage requests.

This browser-authentication step is mandatory in the real Candidate-generation journey. The application must never infer readiness from another Chrome profile, silently reuse the user's everyday browser, or skip the explicit `我已登录` / `我已完成验证` acknowledgement.

Copy:

- `生成预览`
- `渲染成片`
- `预览成片`
- `在 Finder 中显示`
- `导出素材包`
- `成片已生成`
- `导出前仍有 1 项需要留意`

### Settings

Sections:

- `服务与密钥`
- `Agent`
- `模型与 Skill`
- `旁白`
- `Chrome`
- `剪辑与导出`
- `存储`

Secret rows show only `未配置`, `已配置`, `替换`, and `移除`.

#### Agent production roles

- The five production-role forms use one shared production-admission result. Their CLI selector contains only installations whose current app-local record carries the app-issued `production_batch_v1` capability; being discovered, executable, or interactive is insufficient.
- In version one, every selectable production installation is a canonical Codex installation that has just passed the application's isolation and sandbox probe. The UI filters by the admission result rather than independently inferring safety from a provider name.
- Kimi and custom CLIs never appear as production choices. Keep them available in the Agent console, and explain the boundary below the selector: `生产任务只显示这台 Mac 上已通过检查的安装。Kimi 与自定义 CLI 仍可在 Agent 控制台使用。`
- The custom-CLI action is console-scoped: `为控制台添加自定义 CLI…`. Completing it neither selects that CLI for a production role nor grants production access.
- A portable imported Profile remains valid and unchanged when its bound installation is missing or no longer admitted. Keep the Profile selected, show `当前命令行程序不可用于生产`, and require the user to choose a currently admitted installation before saving a changed production binding. Never replace the binding silently.
- If a production action reaches that unavailable binding, map stable problem code `agent.cli_production_unavailable` to the following finished UI. Do not show retry, console-launch, or automatic replacement actions:

```text
Title: 无法用于生产任务
Body: 当前命令行程序不可用于生产任务。请选择已通过生产检查的 Codex；Kimi 与自定义 CLI 仍可用于 Agent 控制台。
Only action: 打开 Agent 设置
```

### Agent console

- Header: `Agent 控制台`.
- Its CLI selector lists every currently available interactive Codex, Kimi, and custom installation independently of production-role eligibility.
- Label an installation carrying the current production grant `可用于生产`; label every other interactive installation `仅限 Agent 控制台`.
- Selecting a console-only installation starts only that interactive session. It does not modify the selected production Profile, grant `production_batch_v1`, or make the installation appear in a production-role selector.
- Shows profile, selected CLI, model, Skills, elapsed time, and token usage when reported. Profile Skills and production permissions are descriptive in a console-only session and are not silently injected into the alternate CLI.
- Raw output area may contain any language.
- Input placeholder: `向 Agent 继续说明…`.
- Controls: `发送`, `停止`, `重新运行`, `收起`.
- A visible note separates external output from the product UI without promising that a third-party CLI can never echo secrets: `以下内容来自外部 CLI，请勿输入敏感信息`.

## 7. Inspector behavior

The inspector never duplicates the main workspace. It edits the selected object:

- Episode: duration, source, state, Manual Padding Gap.
- Subtitle: display text, read-only spoken text, half-open frame boundaries, and 30 fps timecode.
- Narration segment: text, timing, pronunciation.
- BGM clip: source range, gain, fades, ducking.
- Storyboard Shot: time, visual description, identities, ratio, model, prompt, motion.
- Candidate Image: ordinal, dimensions, file, select/reveal/regenerate.
- Run: Agent Profile, progress, logs, cancel/retry.

## 8. Keyboard behavior

- `⌘N`: new Project.
- `⌘O`: open Project.
- `⌘S`: save current text edit.
- `⌘,`: settings.
- `⌘1` through `⌘6`: production stages.
- `⌘J`: toggle Agent console.
- `Space`: play/pause current audio or video when a media surface has focus.
- Arrow keys: move between Storyboard Shots or Candidate Images.
- `Return`: choose focused Candidate Image.
- `⌘R`: retry selected failed item only when that action is available.

Destructive shortcuts are intentionally absent.

## 9. Accessibility

- Full keyboard navigation and visible focus ring.
- Minimum 4.5:1 body-text contrast.
- Status never depends on color alone; use icon and label.
- Media thumbnails have generated Chinese accessibility labels.
- Timeline controls expose values and increments to assistive technology.
- Respect Reduce Motion and Increase Contrast.
- Do not place essential subtitles beneath platform UI safe regions in previews.

## 10. Copy implementation

- Product copy lives in one `zh-CN` catalog even though version one ships only Simplified Chinese.
- UI code uses copy keys, not inline prose, except file names, provider names, and user content.
- Problem codes map to title/body/actions in the copy catalog.
- A static audit rejects accidental product-facing English and direct raw-exception rendering.
- Snapshot fixtures cover empty, running, waiting, failed, stale, shortfall, and complete states.

## 11. Prototype decision

The throwaway prototype provides three switchable layouts for comparison. The recommended production default is the Focus layout: sidebar, stage workspace, inspector, and collapsible console. Timeline and Batch variants exist to test density, not as separate visual themes.

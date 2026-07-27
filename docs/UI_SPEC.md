# UI specification

## 1. Visual thesis

**A quiet Codex-like creation console whose one memorable element is a luminous six-stage production rail.**

The product is dense because the work is dense, but it should never feel like an enterprise admin panel. Use macOS hierarchy, calm surfaces, restrained color, and short Chinese actions. The interface reveals detail only when the user selects an Episode, Storyboard Shot, run, or warning.

## 2. Product language

All product-facing copy is Simplified Chinese.

Allowed non-Chinese content:

- provider and product names such as Codex、Kimi、MiniMax、Chrome、即梦;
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
Title: 无法连接 MiniMax
Body: 请检查 API Key 和网络连接，然后再试一次。
Primary: 再试一次
Secondary: 打开设置
Detail disclosure: 查看详情
```

## 3. Window shell

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ ● ● ●   静态漫工作台 · 凡人静态漫                       ▶ 继续   ···       │
├───────────────┬─────────────────────────────────────────┬────────────────────┤
│ 项目/分集     │ 剧本  声音  节拍  分镜  生图  成片       │ 检查器             │
│               ├─────────────────────────────────────────┤                    │
│ 凡人静态漫    │                                         │ 当前镜头           │
│  EP 01  6:12  │              主工作区                   │ 时长  4.2 秒       │
│  EP 02  5:31  │                                         │ 运镜  缓慢推近     │
│  EP 03  需补时│                                         │ 画幅  3:4          │
│               │                                         │                    │
│ 素材库        ├─────────────────────────────────────────┤                    │
│ Agent         │ Agent 控制台（可收起）                  │                    │
│ 设置          │                                         │                    │
└───────────────┴─────────────────────────────────────────┴────────────────────┘
```

- Left sidebar: Projects, Episodes, asset library, Agent, settings.
- Center: stage rail followed by the current stage workspace.
- Right inspector: selected Episode, track, Storyboard Shot, candidate, or run.
- Bottom drawer: Agent console, production log, or warnings. Closed by default unless attention is required.
- Toolbar: current Project, current activity, primary action, overflow menu.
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

Light appearance:

- canvas: `#F5F5F3`;
- primary surface: `#FFFFFF`;
- secondary surface: `#F0F0EE`;
- primary text: `#1D1D1F`;
- secondary text: `#6E6E73`;
- separator: `rgba(0,0,0,.09)`;
- accent: macOS blue `#007AFF`;
- completed: `#30A46C`;
- attention: `#C77C11`;
- failed: `#D13C3C`.

Dark appearance:

- canvas: `#171716`;
- primary surface: `#20201F`;
- secondary surface: `#282827`;
- primary text: `#F5F5F7`;
- secondary text: `#A1A1A6`;
- separator: `rgba(255,255,255,.09)`;
- accent: `#0A84FF`;
- completed: `#45C486`;
- attention: `#E6A23C`;
- failed: `#FF6961`.

The production rail uses a restrained accent-to-mint glow only for the running segment. Everything else remains flat and quiet.

### Shape and depth

- control radius: 7 px;
- card radius: 10 px;
- media radius: 8 px;
- pills only for statuses, not every label;
- one-pixel separators instead of stacked shadows;
- sidebar may use subtle macOS material translucency; content surfaces stay opaque for readability.

### Motion

- stage change: 160 ms crossfade plus 6 px horizontal shift;
- drawer open: 180 ms transform;
- running rail glow: slow 2.4-second opacity pulse;
- progress values animate only when changes are meaningful;
- respect Reduce Motion by replacing transforms with opacity.

## 5. Production rail

Stages are always shown in this order:

1. `剧本`
2. `声音`
3. `节拍`
4. `分镜`
5. `生图`
6. `成片`

Each stage displays one state:

- not started: gray dot;
- ready: hollow accent dot;
- running: accent dot with restrained glow and progress ring;
- waiting: amber dot;
- complete: green check;
- stale: circular arrow;
- failed: red alert.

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
- Narratable text editor in the center.
- Structured sections and Agent findings in the inspector.
- Heading rows use `不朗读` status.
- Primary actions: `分析剧本`, `重新分析`, `保存修改`.

### Narration stage

- waveform and sentence timing;
- voice, speed, and three pause settings;
- preview controls;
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

### Rhythm stage

- local BGM browser with play buttons;
- selected-track lanes;
- waveform, beats, sections, and narration overlay;
- ducking and snap-tolerance inspector;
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

- virtualized shot list;
- candidate grid with ordinal `1`–`4`;
- first successful candidate visibly marked `默认`;
- user-selected candidate marked `已选择`;
- generation queue and Chrome state;
- toolbar actions: `打开 Chrome`, `开始生图`, `继续生图`, `重试失败项`.

Verification state:

- Title: `需要你完成验证`
- Body: `请在 Chrome 中完成登录或验证。完成后回到这里继续。`
- Primary: `我已完成`
- Secondary: `打开 Chrome`

### Final stage

- video preview;
- final Timeline summary;
- subtitle safe-area toggle;
- render and export status;
- Delivery Bundle checklist.

Copy:

- `生成预览`
- `渲染成片`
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

### Agent console

- Header: `Agent 控制台`.
- Shows profile, CLI, model, Skills, elapsed time, and token usage when reported.
- Raw output area may contain any language.
- Input placeholder: `向 Agent 继续说明…`.
- Controls: `发送`, `停止`, `重新运行`, `收起`.
- A visible note separates raw output from the product UI: `以下内容由外部 CLI 原样输出`.

## 7. Inspector behavior

The inspector never duplicates the main workspace. It edits the selected object:

- Episode: duration, source, state, Manual Padding Gap.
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

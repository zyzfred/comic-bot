# 当前系统地图

## 产品边界

静态漫工作台是一个本地优先的 macOS Electron 应用。它把独立 UTF-8 Source Script 转换为至少五分钟的旁白静态漫 Episode，并导出 MP4 与可审计的 Delivery Bundle。Project 是可移动的文件包，不使用应用数据库；真实供应商认证和密钥留在应用本机状态中。

## 主要模块

| 层 | 入口与主要模块 | 责任 |
| --- | --- | --- |
| Renderer | `src/renderer/app.tsx`、各 workspace/controller | 简体中文生产界面、状态展示、明确人工动作；不直接编排供应商 |
| Preload / IPC contract | `src/preload.ts`、`src/shared/desktop-api.ts`、`src/main/*-ipc.ts` | 上下文隔离下的窄类型接口、请求形状校验、事件订阅 |
| Electron Main | `src/main.ts`、`src/main/desktop-application-host.ts` | 窗口、Secret Store、CLI 探测、MiniMax、即梦 Chrome、Utility 生命周期 |
| Production Utility | `src/production-utility.ts`、`src/engine/production-utility-host.ts` | Project 单写者、生产命令/查询/事件、FFmpeg/BGM 本地执行 |
| Production Engine | `src/engine/create-production-engine.ts`、各 coordinator | DAG 调度、状态转换、重启恢复、无效化、checkpoint |
| Project Store | `src/project-store/*` | versioned JSON/JSONL、原子替换、内容哈希、锁、Delivery 发布 |
| Provider adapters | `src/agents/*`、`src/narration/*`、`src/images/*`、`src/render/*` | Codex、MiniMax、即梦、FFmpeg 的专属协议与失败映射 |
| Contracts | `src/shared/*`、`docs/schemas/*` | 可移植文件、IPC、运行和交付结构的边界 |
| Release | `forge.config.ts`、`scripts/*`、`native/darwin-safe-delivery-fs.c` | arm64 macOS 打包、ASAR 过滤、安全交付文件助手、发布门禁 |

## 运行数据流

```mermaid
flowchart LR
  U["用户"] --> R["Renderer 中文界面"]
  R --> P["Preload 类型化 API"]
  P --> M["Electron Main"]
  M --> S["Secret Store / safeStorage"]
  M --> A["Codex / MiniMax / 专属 Chrome"]
  M <--> X["Production Utility"]
  X --> E["Production Engine"]
  E --> F["Project 文件包"]
  X --> L["FFmpeg / 本地 BGM"]
  F --> D["MP4 + Delivery Bundle"]
```

Main 持有主机权限和供应商边界，Utility 持有 Project 单写 authority。浏览器 Cookie 只存在于应用专属 Chrome Profile；MiniMax API Key 只在 Main 的加密 Secret Store 中解密并用于点时调用；portable Project 只携带 Secret Slot ID，不携带值。

## 核心业务 authority

| Authority | 当前规则 |
| --- | --- |
| Source Script | 每个导入文件独立，不自动合并或扩写 |
| Narration Master | 锁定音频控制所有下游时间 |
| Timeline | 结构化生产权威；SRT 与媒体均为派生产物 |
| Primary Aspect Ratio | 每个 Project 恰好一个 |
| DAG state | 记录依赖、输入哈希、尝试、checkpoint、终态与 stale |
| Agent production admission | 只有 fresh probe 后持有 `production_batch_v1` 的 canonical Codex 可执行生产批处理 |
| Browser authentication | `login_required → 打开专属 Chrome → 用户登录 → 我已登录 → ready` |
| Delivery Manifest | 文件角色、大小和 SHA-256 的交付权威 |

## 主要生产路径

1. 创建或打开 Project，锁定纵横比。
2. 批量导入独立 Source Scripts。
3. 使用已准入 Codex Profile 分析剧本；停止和重新运行按 run identity 分离。
4. MiniMax 预览、校准、长文本提交、轮询、下载、试听并锁定 Narration Master。
5. 根据真实音频生成 Episode、Timeline 和 SRT；不足五分钟报告 Manual Padding Gap。
6. 并行完成 Character Design 与 BGM/rough mix，在 join barrier 后生成 Storyboard。
7. 在专属 Chrome 内人工认证即梦，逐镜头生成并下载所有成功 Candidate；候选一默认选中。
8. FFmpeg 生成 2K/30 fps 成片，随后导出含全部权威与派生产物的 Delivery Bundle。

## 高风险写路径与补偿边界

| 写路径 | 不变量 | 当前保护 |
| --- | --- | --- |
| Agent 运行 | 同一 run 不重复、结果必须结构化、关闭不自动供应商调用 | exact run ID、execution fingerprint、持久化终态、无自动 retry |
| MiniMax 提交 | 远端可能已受理时不得盲重提 | 13P：`submission_uncertain`、保留 generation、精确确认后才能新提交；缺失 checkpoint 同样 fail closed |
| 即梦付费点击 | 点击前必须有可恢复 checkpoint，恢复不得二次点击 | submitting/submitted checkpoint、登录 live permit、人工恢复 |
| Project 原子写 | 不发布半个 authority，不越过 revision | 临时文件、rename、单写队列、expected revision/hash |
| Delivery export | 不跟随 symlink、不覆盖既有 bundle、不删除不确定残留 | 原生 `openat`/`renameatx_np` 助手、inode/device 验证、retained evidence |

## 外部依赖与故障边界

- Codex CLI：批处理与交互分离；生产只允许探测合格的 canonical Codex。
- Kimi/custom CLI：v1 仅 Agent 控制台，不能生产。
- MiniMax：真实调用可能计费；没有可靠 provider idempotency 时必须 fail closed。
- Google Chrome / 即梦：必须可见人工认证；页面漂移、验证码和账号状态属于外部阻塞。
- FFmpeg/ffprobe：系统本机工具；应用在常见 Homebrew 路径中发现并做版本预检。
- macOS safeStorage：不可用时禁止保存或解析密钥。

## 构建与交付流

`pnpm make:mac` 通过 Electron Forge/Vite 构建 Main、Preload、Utility、Renderer 和 worker，打包为 arm64 `.app` 与 ZIP。当前 Release 使用 ASAR，只解包 `node-pty` 的 darwin-arm64 预构建，并携带 arm64 安全交付助手。包未使用 Developer ID 签名或公证。

当前 Release 同时包含 `20e2a61` 的 13O payload 过滤、`debbffc` 的 13P 付费提交保护和 `5cd4cfb` 的最终审查修复。ZIP 为 123,849,411 bytes，SHA-256 `ff9b8b80bc2f5d2007c4ee856ffbaf17482b0bcb68d08f122475f7b460b15e1e`；`app.asar` 为 16,866,777 bytes，SHA-256 `be7c8401edd7173ed9b1da3d31d6c10c03c99c21c4cdfd40cf7a49084fe8b38e`。静态验证已通过，但当前包未启动。

## 当前验证运行边界

2026-07-30 在 `5cd4cfb` 上运行了显式排除即梦浏览器适配器、`maxWorkers=1` 的 desktop-safe full。共享宿主调度严重失真，出现 BGM 3 项、Agent Profile symlink 1 项、CLI hanging probe 1 项和 Storyboard checkpoint 1 项 timing/timeout failure；Storyboard 单例约 939 秒、所在文件约 1,008 秒。为避免继续占用用户机器，运行被主动中止，因此完整 full 门禁未满足。随后受影响 4 个文件 136/136 通过（125.70 秒），typecheck、Schema 26、copy 4、仓库秘密扫描 597、ticket tracker 1 和 diff 均通过，且无遗留测试进程。后续 full 只能在稳定空闲宿主上经明确安排执行一次有界后台运行，不得自动或无限重跑。

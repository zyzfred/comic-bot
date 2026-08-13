# 67 — 允许压缩旁白末尾一帧解码误差并恢复默认音乐粗剪

**Category:** bug
**Status:** complete
**Blocked by:** 65 — 恢复地址匹配但内容空白的即梦已提交任务

## Problem

锁定旁白的时间线为 9859 帧；其 MP3 容器呈现时长为 9858.24 帧，FFmpeg 去除
0.016531 秒编码起始时间后的裸 PCM 为 9857.744375 帧。本地音乐适配器把压缩音频末尾
不足一帧的呈现时长差异误判成裸 PCM 短缺超过一帧，导致默认音乐已成功
分析却无法生成粗剪；界面又错误显示为“无法分析这首音乐”。失败节点已达到尝试上限，
升级后也需要一条明确的重新执行路径。

## Acceptance

- [x] 锁定旁白仍是时间权威；解码结果仅在末尾最多短一帧时补静音至请求时长。
- [x] 短两帧及以上仍拒绝，避免掩盖真实损坏或错误素材。
- [x] 音乐分析成功但粗剪失败时，界面明确说明粗剪失败，不误报音乐分析失败。
- [x] 混音实现版本变化能使旧失败节点重新就绪，项目 6 可使用默认音乐生成粗剪。
- [x] 通过公开 `LocalBgmAdapter.renderRoughMix()` 接缝的回归测试与项目 6 实测。

## TDD seam

用确定长度的本地 WAV 夹具调用 `LocalBgmAdapter.renderRoughMix()`：请求旁白源范围比解码
音频多一帧时输出保持锁定时长且尾部为静音；多两帧时仍返回 `bgm.input_invalid`。
另用伪 FFprobe/FFmpeg 工具覆盖压缩音频呈现时间与编码起始时间的组合边界。

## Verification

- `pnpm exec vitest run tests/bgm/local-bgm-adapter.test.ts`：38/38 通过。
- BGM、DAG 与节拍界面聚焦套件：206/206 通过。
- `pnpm test:browser`：73/73 通过。
- `pnpm test:desktop-safe`：2364 通过、1 项按设计跳过。
- `pnpm typecheck`、`pnpm schema:check`、`pnpm copy:check`、`pnpm secret:scan`
  与 `git diff --check` 通过。
- 使用打包 QA 应用重新打开 `/Users/mac/Desktop/AI-Workspace/凡人第六集.staticcomic`：
  旧版本 2 失败节点自动恢复，版本 3 第 1 次生成成功；界面显示“节拍 已完成”和
  “粗剪试听 05:28 · 响度 -26.215 LUFS”。
- 粗剪 WAV SHA-256 为
  `7c779840c5c8bd6b77a3c9c36f57bc8e9d50e935efc300c89a2991c14267fdab`，
  48 kHz 双声道，精确 9859 制作帧，与 `project.json` 及 DAG 输出一致。

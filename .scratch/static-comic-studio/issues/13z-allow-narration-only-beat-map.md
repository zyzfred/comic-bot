# 13Z — 无音乐时生成旁白节拍并直通分镜

**Category:** enhancement
**Status:** complete
**Blocked by:** 05 — Finalize Episodes and compile Timeline plus SRT

**What to build:** 在“音乐与节拍”中，导入本地 BGM 是可选项。用户不导入音乐时，可以仅用锁定的 Narration Master 和 Timeline 生成旁白节拍，然后直接进入分镜；该路径不得伪造 BGM、改变旁白时间或生成粗剪音频。

- [x] 空音乐库显示“仅分析旁白节拍”操作。
- [x] 该操作持久化可验证的 Narration-led Beat Map，并让分镜前置条件满足。
- [x] BGM 导入、Beat Map 和 Rough Mix 的现有路径保持不变。
- [x] 分镜和最终成片在无 BGM 路径中仅使用锁定旁白，不附加虚构音乐轨道。
- [x] 公共生产接口与 Rhythm Workspace 行为测试先红后绿。

## Verification

- 先运行新增的 production command 测试；在命令不存在时以
  `Unsupported command episode.bgm.narration_led.generate` 失败，补齐实现后通过。
- `pnpm vitest run tests/engine/bgm-rough-mix.test.ts tests/engine/storyboard-prompts.test.ts tests/contracts/render-contract.test.ts tests/main/preload-bgm.test.ts tests/main/project-ipc-bgm.test.ts src/renderer/rhythm-workspace-controller.test.ts src/renderer/rhythm-workspace.test.ts --reporter=verbose` 通过，覆盖无 BGM 直通分镜、最终渲染和 Delivery Bundle。
- `pnpm typecheck`、`pnpm copy:check`、`pnpm secret:scan`、`git diff --check` 与 `pnpm package:mac` 通过。
- 已在测试项目 3 的已安装应用中实际执行“仅分析旁白节拍”；节拍阶段变为“已完成”，界面明确显示不添加背景音乐且将使用锁定旁白进入分镜。

# 14 — 将生图模型选择放到候选图阶段

**Category:** bug
**Status:** complete
**Blocked by:** 13Z — 无音乐时生成旁白节拍并直通分镜

**What to build:** “设计分镜”只负责文字分镜与时间轴，不显示或修改即梦模型。候选图阶段在任何即梦提交前显示并保存项目默认生图模型；模型变更仅使提示词与候选图失效，重新编译提示词时不得重新生成或改写已批准的文字分镜，且不得提交即梦任务。

- [x] 分镜工作区不显示生图模型，也不暴露保存模型的交互。
- [x] 候选图工作区显示当前即梦模型，并可在任何生图提交前选择 4.0、4.1、4.5 或 4.6。
- [x] 在候选图阶段更改模型后，只重新编译与新模型绑定的提示词；已批准的分镜文字、时间边界与角色设计保持不变。
- [x] 模型保存和提示词编译都完成后，候选图页才允许提交即梦生成；变更模型本身不打开浏览器、不上传素材、不提交任务。
- [x] 公共桌面接口与两个工作区的行为测试先红后绿。

**Verification:**

- `pnpm vitest run tests/contracts/storyboard-contract.test.ts tests/contracts/candidate-image-api.test.ts tests/renderer/candidate-images-workspace.test.ts tests/renderer/candidate-images-workspace-style.test.ts src/renderer/storyboard-workspace.interaction.test.ts src/renderer/storyboard-workspace-controller.test.ts src/renderer/storyboard-workspace.test.ts tests/engine/storyboard-prompts.test.ts tests/engine/candidate-image-browser-open.test.ts tests/main/project-ipc-storyboard.test.ts tests/main/project-ipc-candidate-gallery.test.ts tests/renderer/candidate-images-workspace-controller.test.ts tests/renderer/candidate-images-workspace-controller.interaction.test.ts tests/main/preload-candidate-images.test.ts --reporter=verbose`
- `pnpm typecheck`
- `pnpm copy:check`
- `pnpm schema:check`
- `pnpm secret:scan`

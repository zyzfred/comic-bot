# 13Y — 从设置打开即梦专用登录

**Category:** enhancement
**Status:** complete
**Blocked by:** 09 — Control dedicated Chrome and download JiMeng candidates

**What to build:** 用户可以在“设置”中提前打开应用专用的即梦 Chrome Profile 并查看登录、验证或就绪状态，而不必先生成分镜或提示词。这个入口不得提交生成、上传素材或读取/保存 Cookie；后续 Candidate Image 生成复用同一专用 Profile。

- [x] 设置中有清晰的“即梦登录”入口和中文状态。
- [x] 打开入口只调用浏览器会话 `open`，不依赖 Episode、Storyboard Shot 或 Prompt。
- [x] 登录、验证和就绪状态都以简洁中文呈现，浏览器错误不泄露原始异常。
- [x] 真实生图仍使用同一专用 Profile；普通浏览器 Profile 不可替代。
- [x] 公共桌面接口和设置交互测试先红后绿。

## Verification

- 先运行桌面接口、IPC 和设置页测试，确认缺少公开接口、处理器和状态映射时共 3 项失败；补齐后 `11` 项通过。
- `pnpm typecheck`、`pnpm copy:check`、`pnpm secret:scan` 与 macOS 打包通过。
- 已从应用设置实际打开应用专用 Profile，返回“已就绪”；未输入凭据、未读取或保存 Cookie，未提交生图请求。

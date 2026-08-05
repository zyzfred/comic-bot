# 36 — 增加即梦 5.0 Lite 2K 模型

**Category:** enhancement
**Status:** complete
**Blocked by:** 35 — 修复测试项目3生成谱系并完成真实验收

## Problem

即梦 5.0 Lite 的 2K 生图可免费使用，但当前项目模型契约与生图页只允许
4.0、4.1、4.5 和 4.6，用户无法选择并提交 5.0 Lite。

## Acceptance

- [x] 新建或既有项目可选择并保存 `jimeng-5.0-lite`，质量继续固定为 2K。
- [x] 生图页在候选生成前显示“即梦 5.0 Lite”选项。
- [x] Prompt Manifest、角色参考图和候选图生产请求保留该模型值。
- [x] 本地生产进程、远程浏览器边界与即梦适配器接受该模型，其他未知模型仍被拒绝。
- [x] 冻结的 `project.json v2` Schema 以兼容扩展方式接受该值，旧项目保持可打开。
- [x] TypeScript、Schema、中文文案、秘密扫描及全量测试通过。

## Verification

- Node.js `24.18.0`: TypeScript 通过。
- Schema `26/26`、中文文案 `4/4`、秘密扫描通过。
- Vitest: `2176` 项通过、`1` 项跳过、`0` 失败（`192` 个测试文件通过、`1` 个跳过）。
- `electron-forge package --platform=darwin --arch=arm64` 通过。
- 即梦浏览器适配器验证提交标签为“图片 5.0 Lite”，画质为“高清 2K”。

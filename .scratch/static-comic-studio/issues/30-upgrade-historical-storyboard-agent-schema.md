# 30 — 升级旧项目的内置分镜 Agent Schema

**Category:** bug
**Status:** complete
**Blocked by:** 14 — 将生图模型选择放到候选图阶段

## Problem

Ticket 14 将生图模型选择从 Storyboard Shot 迁到候选图阶段后，
新建项目使用新 Schema，但已有项目仍可保留要求
`imageModelOverride` 的历史内置 Storyboard Director Schema。Codex 返回符合
项目 Schema 的结果后，当前应用内的 Storyboard 契约会把每个镜头的
该字段视为额外属性，使生成稳定失败为
`storyboard_director.schema_invalid`。

## Acceptance

- [x] 打开携带已知 Ticket 14 前内置 Schema 的项目时，自动升级为当前
      Storyboard Director Schema。
- [x] 升级前的 Schema 以原始字节 SHA-256 命名的独立备份保留。
- [x] 只识别已知内置 Schema 语义哈希；未知或用户自定义 Schema 不被覆盖。
- [x] 测试项目3能在当前应用内生成并显示可编辑分镜。

## Verification

- 旧 Schema 原始字节 SHA-256：
  `babb7641e7d1206d5cc408ef5b62632a9b4a4a861c45ccd7f0d43eb41deada9d`。
- 真实项目打开后自动写入当前 Schema，并保留以上 SHA 命名的独立备份。
- 真实分镜运行 `agent_run_ac90519f-9031-4282-ad42-4bb30b2bfeaa`
  在首次尝试成功，产出 16 个连续镜头，覆盖 `0–9046` 帧且无空隙。
- 程序分镜页显示全部镜头与“确认分镜”操作，未停留在生成中状态。
- Node 24.18.0：2135 项测试通过、1 项跳过、0 失败；TypeScript、
  Schema 26/26、中文文案 4/4、秘密扫描均通过。

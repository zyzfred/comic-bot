# 02 — Configure encrypted secrets and discover CLI capabilities

**Category:** enhancement
**Status:** ready-for-agent
**Blocked by:** 01 — Bootstrap the desktop and create/open a portable Project

**What to build:** A Chinese settings journey that stores API keys outside Projects, discovers Codex/Kimi/custom CLIs, displays available Agent, model, and Skill choices, and opens an interactive Agent console.

- [ ] A behavior test first proves a configured sentinel secret cannot be found in any Project file, event, log, or exported snapshot.
- [ ] MiniMax, Codex, Kimi, and custom secret slots can be configured, replaced, and removed.
- [ ] The Renderer receives only configured/unconfigured status after secret submission.
- [ ] Codex and Kimi executable discovery reports version and availability with actionable Chinese states.
- [ ] Agent Profiles can bind CLI, provider-default or pinned model, and one or more discovered Skills.
- [ ] Interactive CLI output streams into the Agent console and accepts input/cancel.
- [ ] Raw CLI output is visually labeled as external output and is not treated as product copy.
- [ ] Type checking, focused tests, secret scan, and desktop journey pass.

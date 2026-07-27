# 09 — Control dedicated Chrome and download JiMeng candidates

**Category:** enhancement
**Status:** ready-for-agent
**Blocked by:** 02 — Configure encrypted secrets and discover CLI capabilities; 08 — Generate timed Storyboard Shots and JiMeng prompts

**What to build:** The application opens a visible dedicated Chrome profile, lets the user log in to JiMeng, selects the configured JiMeng model/2K/source ratio, submits prompts and protagonist references, and downloads every successful candidate.

- [ ] A behavior test first drives a local JiMeng fixture through login-ready, submit, partial-success, download, and retry states.
- [ ] The app never attaches to the user's default Chrome profile.
- [ ] JiMeng 4.0, 4.1, 4.5, and 4.6 are selectable.
- [ ] Supported source ratios are 9:16, 16:9, 21:9, 3:4, and 4:3 at the requested 2K setting.
- [ ] Verification emits a blocking Chinese human-takeover request and resumes without restarting completed shots.
- [ ] One to four successful candidates are downloaded and hashed; missing candidates do not discard successful ones.
- [ ] Retries are shot-scoped and selectors live only in the versioned Browser Image Generator Adapter.
- [ ] A real-site smoke script is available but requires the user's login and is not part of unattended CI.

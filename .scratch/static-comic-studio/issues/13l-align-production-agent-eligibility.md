# 13L — Align production Agent eligibility across UI and runtime

**Category:** bug
**Status:** complete
**Blocked by:** 13K — Cancel and safely resume Script Analysis

**Found during:** Ticket 13 final PRD promise audit

## Problem

Settings currently allow an interactive-only Kimi or custom CLI installation to
be saved as a production Agent Profile, while the runtime later rejects every
non-Codex batch execution. This is fail-closed but misleading: “discovered” and
“interactive” are not proof that an installation can safely execute an untrusted
portable Project inside the production stage.

## Acceptance

- [x] One provider-neutral production-admission policy is shared by Main settings
      and the batch runtime resolver.
- [x] Only an application-issued, probe-backed `production_batch_v1` capability
      can make an installation selectable for production roles.
- [x] Interactive-only Kimi/custom installations remain available in the Agent
      console and are labelled in Simplified Chinese as console-only.
- [x] Imported Profiles that reference an ineligible installation remain valid
      portable documents but fail with `agent.cli_production_unavailable` and one
      clear “打开 Agent 设置” recovery action.
- [x] Custom installation input cannot self-assert production admission.
- [x] Main/Renderer/resolver public tests, type, copy, secret, and diff gates pass
      without invoking a CLI or opening a window.

## Verification

- Focused Main/Renderer/resolver regression: 18 files, 318 tests passed.
- Full headless suite, explicitly excluding the JiMeng browser adapter:
  176 files passed, one skipped; 1,897 tests passed, one skipped.
- `pnpm typecheck`, `pnpm copy:check`, `pnpm schema:check`,
  `pnpm secret:scan`, and `git diff --check` passed. The secret scan covered
  584 files.
- Three independent final reviews found no remaining P1/P2 after fixes for
  legacy Profiles, cross-workspace recovery, fresh probe authority, canonical
  executable identity, and console refresh/error states.
- No Electron window, browser automation, real CLI, or provider operation was
  started.

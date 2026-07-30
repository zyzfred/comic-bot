# 13L — Align production Agent eligibility across UI and runtime

**Category:** bug
**Status:** ready-for-agent
**Blocked by:** 13K — Cancel and safely resume Script Analysis

**Found during:** Ticket 13 final PRD promise audit

## Problem

Settings currently allow an interactive-only Kimi or custom CLI installation to
be saved as a production Agent Profile, while the runtime later rejects every
non-Codex batch execution. This is fail-closed but misleading: “discovered” and
“interactive” are not proof that an installation can safely execute an untrusted
portable Project inside the production stage.

## Acceptance

- [ ] One provider-neutral production-admission policy is shared by Main settings
      and the batch runtime resolver.
- [ ] Only an application-issued, probe-backed `production_batch_v1` capability
      can make an installation selectable for production roles.
- [ ] Interactive-only Kimi/custom installations remain available in the Agent
      console and are labelled in Simplified Chinese as console-only.
- [ ] Imported Profiles that reference an ineligible installation remain valid
      portable documents but fail with `agent.cli_production_unavailable` and one
      clear “打开 Agent 设置” recovery action.
- [ ] Custom installation input cannot self-assert production admission.
- [ ] Main/Renderer/resolver public tests, type, copy, secret, and diff gates pass
      without invoking a CLI or opening a window.

## Verification

Pending.

# 13M — Decide the version-one alternate production runtime boundary

**Category:** enhancement
**Status:** needs-info
**Blocked by:** 13L — Align production Agent eligibility across UI and runtime

**Found during:** Ticket 13 final PRD promise audit

## Decision required

The PRD says Kimi and custom CLI Agents can be chosen for production roles. The
current product safely supports them only as interactive consoles. Enabling them
by removing the Codex guard would expose the real user HOME, generic Agent files,
global MCP configuration, tools, and potentially credentials to untrusted Source
content.

Choose one version-one boundary:

1. Scope production batch roles to probe-qualified Codex, while keeping Kimi and
   custom CLIs as clearly labelled interactive consoles; update the PRD and
   architecture explicitly.
2. Retain the full multi-CLI production promise and build the larger security
   foundation first: application-local Credential Grants, isolated provider HOME,
   no global MCP/rules/Skills, an enforced network policy, an OS-level stage-only
   sandbox with a real outside-sentinel probe, and an application-owned custom
   batch protocol.

No implementation may weaken the existing fail-closed runtime while this choice
is unresolved.

## Verification

Pending user decision; no provider or CLI process is required to make it.

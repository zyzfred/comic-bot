# 13M — Decide the version-one alternate production runtime boundary

**Category:** enhancement
**Status:** complete
**Blocked by:** 13L — Align production Agent eligibility across UI and runtime

**Found during:** Ticket 13 final PRD promise audit

## Decision

The PRD says Kimi and custom CLI Agents can be chosen for production roles. The
current product safely supports them only as interactive consoles. Enabling them
by removing the Codex guard would expose the real user HOME, generic Agent files,
global MCP configuration, tools, and potentially credentials to untrusted Source
content.

On 2026-07-30 the user selected option 1 for version one:

Only a canonical Codex Installation that the application has just probe-qualified
and granted `production_batch_v1` can execute a version-one production batch role.
Kimi and custom CLI Installations remain clearly labelled interactive Agent
console choices. A Project document, imported Profile, user-supplied capability,
or CLI kind alone cannot grant production eligibility.

## Consequences

- The PRD, architecture, data contracts, provider guide, and UI specification
  distinguish discovery and interactive use from production admission.
- Imported Profiles that reference Kimi, custom, missing, or no-longer-qualified
  Installations remain valid portable data and fail closed at runtime with
  `agent.cli_production_unavailable`.
- Production support for another runtime is deferred until it has
  application-local Credential Grants, an isolated provider HOME, no inherited
  global MCP/rules/Skills, an enforced network policy, an OS-level stage-only
  sandbox with a real outside-sentinel probe, and an application-owned batch
  protocol.
- Removing the Codex adapter guard or allowing a custom capability declaration is
  not an acceptable shortcut.

## Verification

- User decision recorded as option 1.
- Product, UI, architecture, data-contract, provider, and ADR documentation
  updated to match the fail-closed implementation delivered by 13L.
- Cross-document contradiction search and `git diff --check` pass.
- Copy checks pass 4/4, Schema checks pass 26/26, and the secret scan passes
  across 585 files without running Electron, a browser, a CLI, or a provider
  operation.

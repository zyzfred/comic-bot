# 13W — Project Codex Provider Schema type-constraint projection

**Category:** bug
**Status:** in-progress
**Blocked by:** 13U — Compile strict Codex output schemas at the Provider boundary; 13V — Record a safe Codex batch failure boundary

**Found during:** the separately authorized `2bbe117` real Script Analysis on 2026-07-31

## Problem

The current provider projection closes objects and requires every declared
property, but it still carries portable validation constraints such as
`minLength`, `maxLength`, `pattern`, `minimum`, `maximum`, `minItems`, and
`maxItems` into Codex `--output-schema`. The real run reached `turn_failed`
with the fixed `configuration` class after Codex started. Authentication,
network reachability, and local configuration were separately healthy; no raw
provider text is retained.

OpenAI documents that strict Structured Outputs accepts only a subset of JSON
Schema, and some Codex/fine-tuned paths do not accept these type-specific
constraints. The portable Project contract must remain authoritative for local
post-run validation. The Provider Schema must therefore project away only
provider-incompatible validation keywords, never Project data or the portable
schema bytes.

## Acceptance

- [ ] Codex Provider Schema omits the documented type-specific unsupported
      validation keywords: string `minLength`, `maxLength`, `pattern`,
      `format`; numeric `minimum`, `maximum`, `multipleOf`; array `minItems`,
      `maxItems`; and existing `uniqueItems`.
- [ ] The portable output Schema bytes, SHA-256, and Project-side validation
      remain unchanged.
- [ ] Kimi receives the original portable Schema bytes unchanged.
- [ ] A local no-provider Runner regression feeds the production Script
      Analysis contract through a fake strict-Codex verifier that rejects every
      omitted keyword. It is red before the projection change and green after.
- [ ] The regression also covers all other production Codex schemas and
      confirms that arbitrary non-Schema data nested in `const` remains intact.
- [ ] Focused tests, type checking, and secret scanning pass without Electron,
      browser automation, or a provider call.
- [ ] A new DMG/ZIP candidate is built and statically verified without launch.
- [ ] A later real Script Analysis is performed only after fresh user approval;
      it is exactly one attempt and is never automatically retried.

## Safety boundary

- Do not persist or expose a Source, Skill body, prompt, response, credential,
  raw CLI stderr, provider URL, token count, or raw failure text.
- This ticket does not authorize any real Codex request, MiniMax request,
  JiMeng action, browser automation, or Electron launch.

## TDD plan

- Public seam: `LocalBatchAgentRunner.run()` with the existing fake Codex
  executable. It stages the same derived `--output-schema` file that production
  passes to Codex while using no Project Source and no network.
- Red: the fake strict-Codex verifier rejects a derived production Schema if
  any allowlisted incompatible validation keyword survives.
- Green: the same Runner succeeds, while the portable Schema at the Project
  boundary remains byte-identical and Kimi remains unmodified.

## Reference

- OpenAI Structured Outputs compatibility guide:
  <https://developers.openai.com/api/docs/guides/structured-outputs>

# 13W — Project Codex Provider Schema type-constraint projection

**Category:** bug
**Status:** in-progress
**Blocked by:** 13U — Compile strict Codex output schemas at the Provider boundary; 13V — Record a safe Codex batch failure boundary

**Found during:** the separately authorized `2bbe117` real Script Analysis on 2026-07-31

## Problem

The provider projection closes objects and requires every declared property,
but it originally still carried portable validation constraints such as
`minLength`, `maxLength`, `pattern`, `minimum`, `maximum`, `minItems`, and
`maxItems` into Codex `--output-schema`. The real run reached `turn_failed`
with the fixed `configuration` class after Codex started. Authentication,
network reachability, and local configuration were separately healthy; no raw
provider text is retained.

OpenAI documents that strict Structured Outputs accepts only a subset of JSON
Schema, and some Codex/fine-tuned paths do not accept these type-specific
constraints. The portable Project contract must remain authoritative for local
post-run validation. The Provider Schema must therefore project away only
documented provider-incompatible validation keywords, never Project data or
the portable schema bytes.

On 2026-08-01, the separately authorized `e4d407f` real Script Analysis still
reached `turn_failed` with the same fixed `configuration` class after this
projection. It was not retried. Therefore the type-constraint projection is
compatible but not a proven sufficient root-cause fix; this ticket must not be
used to claim successful Script Analysis.

## Acceptance

- [x] Codex Provider Schema omits the documented type-specific unsupported
      validation keywords: string `minLength`, `maxLength`, `pattern`,
      `format`; numeric `minimum`, `maximum`, `multipleOf`; array `minItems`,
      `maxItems`; and existing `uniqueItems`.
- [x] The portable output Schema bytes, SHA-256, and Project-side validation
      remain unchanged.
- [x] Kimi receives the original portable Schema bytes unchanged.
- [x] A local no-provider Runner regression feeds the production Script
      Analysis contract through a fake strict-Codex verifier that rejects every
      omitted keyword. It is red before the projection change and green after.
- [x] The regression also covers all other production Codex schemas and
      confirms that arbitrary non-Schema data nested in `const` remains intact.
- [x] Focused tests, type checking, and secret scanning pass without Electron,
      browser automation, or a provider call.
- [x] A new DMG/ZIP candidate is built and statically verified without launch.
- [x] A later real Script Analysis was performed after fresh user approval from
      `e4d407f`; it was exactly one attempt, did not retry, and produced the
      same redacted `turn_failed` / `configuration` boundary.
- [ ] A root-cause diagnosis supplies a narrower safe discriminant before any
      further separately authorized real Script Analysis.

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

## Local verification — 2026-07-31

- The new test was red before the Provider projection, then passed after it;
  `tests/agents/batch-provider-results.test.ts` now passes 71 tests, including
  all four production Codex contracts and the existing non-Schema `const`
  preservation case.
- `pnpm typecheck` and `pnpm secret:scan` pass using the pinned Node 24.18.0
  runtime. These checks do not launch Electron, browser automation, or a
  provider.
- The default local suite (`pnpm test`) and the final single-worker
  no-browser suite (`pnpm test:desktop-safe`) each pass 181 test files and
  1,994 tests; one browser-adapter test remains intentionally excluded by the
  declared plan.
- Candidate `e4d407f` was built without launch. Its DMG and ZIP SHA-256 values
  are recorded in `release/e4d407f/SHA256SUMS.txt`; DMG verification, ZIP
  integrity, 18/18 arm64 Mach-O checks, and an application/ASAR secret scan
  across 1,073 files pass.
- The `e4d407f` real attempt completed on 2026-08-01 with exit code 1, no
  signal, `turn_failed`, and `configuration`; it did not retry or start
  MiniMax, JiMeng, or browser automation. The same broad category is not a
  root cause.
- A briefly explored metadata projection was rejected in code review because
  removing `$id` or `$schema` can change relative-reference semantics. It was
  reverted before release and must not be revived without provider-specific
  evidence and reference-preservation coverage.
- Follow-up on 2026-08-01: `fdc82cd` adds a focused Runner regression that
  reads the temporary Codex `--output-schema` and preserves `$schema`, `$id`,
  `title`, and a relative `$ref`; it passes 72 focused tests. The current
  single-worker no-browser suite passes 181/182 files and 1,995/1,996 tests.
  These checks ran under Node 24.14 on this host, below the declared 24.18
  minimum, so they are regression evidence rather than a release-toolchain
  substitute.
- The remaining gate is a narrower safe diagnosis and, only with fresh user
  approval, one real Script Analysis. This ticket remains in progress until it
  succeeds or returns a newly classified failure.

## Reference

- OpenAI Structured Outputs compatibility guide:
  <https://developers.openai.com/api/docs/guides/structured-outputs>

# 13W — Project Codex Provider Schema type-constraint projection

**Category:** bug
**Status:** complete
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
projection. It was not retried. A later bounded differential used the exact
staged Script Analysis Provider Schema but no Project Source: the current
Codex strict-output path failed with the portable `const` nodes and completed
when—and only when—those two nodes were represented as single-value `enum`s.
The same fixed derived Schema then completed again. The controlled result
identifies unsupported `const` as the remaining configuration boundary without
retaining a prompt, Source, response, or provider error text.

The freshly built `v4` candidate then completed a real Codex process for the
current Source but rejected its parseable JSON as
`script_analysis.schema_invalid`; the Source and existing analysis remained
unchanged. `v5` also completed one real process and reached the same local
validation class after excluding the first six deterministic root values. The
remaining unstable output—narration-unit IDs, exact text, and UTF-16 spans—is
also locally derivable and adds volume without adding inference value. For the
exact shipped Script Analysis contract, Codex must instead receive a compact
inference Schema that refers only to canonical section IDs. The Engine derives
seven local values, maps the model's selected sections back to portable IDs and
spans, then validates the unchanged portable contract.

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
- [x] Every retained production Codex output contract proves each portable
      `const` is represented by an equal single-value Provider `enum`, while
      the portable Schema file remains byte-identical.
- [x] Provider Schema resource limits count the emitted singleton enum for
      every `const`; a compatible `const` plus oversized source `enum` is
      budgeted as one, including the large-string enum limit, while more than
      1,000 projected constants fail before provider launch.
- [x] The compatibility rule is recorded in the architecture and data-contract
      documents: the portable Schema remains authoritative and is never
      rewritten.
- [x] The changed temporary Provider contract advances the runtime Adapter
      version to `staticcomic-batch/v7`, so an older execution fingerprint
      cannot silently reuse its result or continuation. The later v8 runtime
      removes the process-session component from its execution fingerprint;
      a v7 artifact remains stale until an explicit local resume validates the
      exact active artifact and Run, Source, Profile/Schema, CLI
      kind/installation/version, and Adapter-declared compatibility. Resume
      performs no Agent call or attempt increment, preserves an unchanged
      locked Narration Master, and is rendered as local recovery rather than
      false Agent progress.
- [x] Only a Script Analysis Schema structurally identical to the shipped
      contract receives the compact inference Schema. The Engine derives seven
      local structural fields and maps model section references before the
      unchanged portable Schema and semantic validation run.
- [x] The fake strict-Codex regression proves the inference Schema retains
      only narrative judgment fields and constrains every section reference to
      the current canonical section-ID set; a same-ID modified Schema remains
      on the ordinary portable projection path.
- [x] Focused tests, type checking, and secret scanning pass without Electron,
      browser automation, or a provider call.
- [x] A new DMG/ZIP candidate is built and statically verified without launch.
- [x] A later real Script Analysis was performed after fresh user approval from
      `e4d407f`; it was exactly one attempt, did not retry, and produced the
      same redacted `turn_failed` / `configuration` boundary.
- [x] A root-cause diagnosis supplies a narrower safe discriminant before any
      further separately authorized real Script Analysis.
- [x] A freshly built candidate completes one current real Script Analysis
      after explicit user authorization.

## Verification

- `pnpm exec vitest run tests/agents/batch-provider-results.test.ts tests/main/project-batch-agent-runtime-resolver.test.ts`
- `pnpm typecheck`
- `pnpm secret:scan`
- `pnpm test:desktop-safe`

## v7 real acceptance — 2026-08-01

- Read-only DMG candidate `217c955` completed exactly one authorized Codex
  analysis of the current Source Script. The durable, redacted run record is
  `succeeded`, attempt `1`, has no retry link, uses Codex adapter
  `staticcomic-batch/v7`, and records a valid `script-analysis/v2` result.
- The visible Source Script status became complete. No Source text, prompt,
  response, credential, raw provider output, or error body was read or
  retained for this acceptance record.
- The run did not start MiniMax, JiMeng, or browser automation. The candidate
  passed focused tests, type checking, secret scanning, and the desktop-safe
  full suite (181 passed files / 1 skipped; 2,004 passed tests / 1 skipped).
- The packaged DMG and ZIP passed their static integrity, arm64, and
  application/ASAR secret-scan checks. The host used Node 24.14 while the
  project declares Node 24.18 minimum; that tooling variance remains recorded
  and does not alter the successful real-analysis evidence.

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

## Const-compatibility verification — 2026-08-01

- Red: a public `LocalBatchAgentRunner.run()` regression let 1,001 portable
  `const` nodes pass the pre-launch enum budget because the old accounting
  counted only source `enum` values.
- Green: the Adapter accounts for the temporary Provider projection itself.
  The 1,001 projected constants fail before launch; a portable `const` plus a
  compatible 1,001-value or over-15,000-character source `enum` succeeds
  because Codex receives only the meaningful singleton. The same fixture
  validates all four production Codex output Schemas and their portable files
  remain unmodified.
- `tests/agents/batch-provider-results.test.ts` passes 78 tests and
  `tests/main/project-batch-agent-runtime-resolver.test.ts` passes 12 tests,
  including the new `staticcomic-batch/v4` fingerprint identity. `pnpm
typecheck` passes. They ran with the host's bundled Node 24.14, below the
  declared 24.18 minimum, so the evidence is not a release-toolchain
  substitute.

## Canonical-output verification — 2026-08-01

- Red: a public Script Analysis production flow failed when the fake Agent
  returned only analysis fields; the old Engine required it to echo six local
  canonical values. The fake strict Codex verifier also rejected the unchanged
  temporary Schema because those six fields remained present.
- Green: the Provider Schema first omitted deterministic root fields and the
  Production Engine rehydrated exact Source/run/structure values before the
  original Schema validated.
- Follow-up: `v5` still reached the redacted local Schema-validation class, so
  `v7` replaces the exact shipped contract's Provider shape with a compact
  inference Schema. It derives narration units as one canonical unit per
  section, constrains model references to current section IDs, and maps those
  references back to portable IDs and spans. A structurally changed Schema
  with the same ID retains all portable fields and cannot receive this special
  contract.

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

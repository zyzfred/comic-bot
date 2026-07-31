# 13U — Compile strict Codex output schemas at the Provider boundary

**Category:** bug
**Status:** in-progress
**Blocked by:** 13P — Fail closed on an uncertain MiniMax paid submission

**Found during:** diagnosis of the first packaged Script Analysis failure

## Problem

Codex 0.146.0 sends `--output-schema` to the Responses API as strict
Structured Outputs. OpenAI's strict contract requires every object property to
be listed in `required`. The portable Script Analysis contract intentionally
keeps `warnings`, `pauseAfterSeconds`, and `endsWithHook` optional, so passing
that Project contract through unchanged can be rejected before analysis
produces a result.

The portable contract must remain the persisted and post-run validation
authority. Provider compatibility is an Adapter concern and must not invalidate
historical Project artifacts.

## Acceptance

- [x] Codex receives a deterministic Provider Schema in which every object is
      closed and every declared property is required, including nested and
      referenced schemas.
- [x] The original Project output Schema bytes and SHA-256 remain the portable
      execution contract and are verified before the provider starts.
- [x] The derived Provider Schema is staged with the same bounded, single-link
      integrity checks as other batch inputs and never persists in the Project.
- [x] Kimi and the portable Agent Profile format remain unchanged.
- [x] A no-provider Runner regression uses the production Script Analysis
      contract and fails before the fix but passes after the Adapter projection.
- [x] Related Agent Runner, Profile, Schema, and type checks pass without
      Electron, browser automation, or a real provider call.
- [x] A rebuilt DMG and ZIP contain both 13T and 13U and pass integrity checks.
- [ ] After fresh user approval, one real Script Analysis attempt succeeds or
      records the next redacted actionable boundary without automatic retry.
- [ ] The desktop-safe full suite completes before this ticket is marked
      `complete`.

## Safety boundary

- No Project Source text, Skill body, prompt, provider response, credential, or
  raw CLI stderr is persisted for this diagnosis.
- No Electron, Chrome, Playwright, real Codex request, MiniMax request, or
  JiMeng operation is authorized by this ticket.

## TDD evidence

- Red: the production Script Analysis contract was staged unchanged. A local
  fake Codex recursively enforced the strict Structured Outputs rules and
  exited nonzero, producing `agent.batch_process_failed` before any provider
  was available.
- Green: the Codex Adapter now derives the temporary Provider Schema by
  traversing only JSON Schema child positions. It preserves ordinary data and
  special property names, removes Provider-unsupported `uniqueItems`, closes
  every object, requires every declared property, and removes only the known
  redundant Character Designer presence `anyOf`. The same public
  `LocalBatchAgentRunner.run()` test passes and proves that the Project Schema
  file remains byte-identical.
- Adversarial red-green cases now reject unsupported or ambiguous schemas before
  provider launch: non-object or nullable roots, open and implicit objects,
  undeclared required fields, unsupported compositions and object constraints,
  boolean schemas, unsupported type unions, and schemas beyond the 10-level,
  4,096-node, 120,000-string-character, 1,000-enum-value, large-enum, or
  staged-byte budgets. Omitted `anyOf` branches still consume the same bounded
  work budget.
- Production regressions cover Script Editor, Character Designer, Storyboard
  Director, and Prompt Writer. Kimi stages the exact original portable Schema
  bytes and contains no Codex projection branch.
- The production Adapter version advances from `staticcomic-batch/v2` to
  `staticcomic-batch/v3`, so prior runtime fingerprints cannot silently reuse
  the changed Provider contract.
- A local loopback capture of Codex 0.146.0 proved it sends `--output-schema`
  to the Responses wire format with strict JSON Schema enabled. It contacted no
  external provider and consumed no Project input.
- OpenAI's documented rule is that every Structured Outputs field must be
  required: <https://developers.openai.com/api/docs/guides/structured-outputs>.

## Verification

- `pnpm exec vitest run tests/agents/batch-provider-results.test.ts
  tests/main/project-batch-agent-runtime-resolver.test.ts
  tests/agents/cli-discovery.test.ts tests/contracts/agent-portability.test.ts
  tests/contracts/schema.test.ts tests/engine/source-script-analysis.test.ts
  tests/contracts/ticket-tracker.test.ts --maxWorkers=1` passed 7 files and
  149 tests under the pinned Node 24.18.0 runtime.
- The PATH-pinned `pnpm typecheck` passed; `git diff --check` passed; the secret
  scan passed across 607 files.
- Release source `8f8b9a0` was built in an isolated copy without launching the
  app. The DMG and ZIP integrity checks pass and both contain the same
  16,872,080-byte ASAR, SHA-256
  `93147fbc65f9bb9b90e4c612cc7c4820a6095b8e30a2194d5dd7d614609dc6b9`.
  Static ASAR inspection finds `staticcomic-batch/v3`, the 13T trusted PATH,
  and every 13U strict root/object/keyword/budget guard; fixture/E2E, Windows
  runtime, and non-Darwin-arm64 payload counts are zero. The combined
  application/ASAR secret scan passed across 1,067 files.
- No Electron, Chrome, Playwright, browser automation, real Script Analysis,
  MiniMax, or JiMeng operation was started by this fix.

## Review

- Fixed comparison point: `2c61c4e2257a411cb1384d96cac6fc21d1253b28`.
- Standards review: 0 remaining findings; 0 baseline code smells.
- Spec review: 0 incorrect behaviors; 0 missing or partial requirements; 0
  scope-creep findings.
- Adversarial Schema compiler audit: 0 remaining reproducible semantic or
  security defects.

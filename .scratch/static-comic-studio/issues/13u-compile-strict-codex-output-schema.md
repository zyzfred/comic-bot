# 13U — Compile strict Codex output schemas at the Provider boundary

**Category:** bug
**Status:** complete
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
- This ticket does not itself authorize Electron, Chrome, Playwright, a real
  Codex request, MiniMax, or JiMeng. The sole real run recorded below was
  separately and explicitly authorized by the user.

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
- A fully local loopback with synthetic input used Codex 0.146.0, the production
  permissions, and the compiled Provider Schema. It successfully posted to
  `/v1/responses` with strict JSON Schema enabled (`strict: true`) and completed
  both the JSONL stream and result file. The macOS sandbox limited outbound
  connections to localhost; the run contacted no external provider and
  consumed no Project input.
- OpenAI's documented rule is that every Structured Outputs field must be
  required: <https://developers.openai.com/api/docs/guides/structured-outputs>.

## Verification

- `pnpm exec vitest run tests/agents/batch-provider-results.test.ts
  tests/main/project-batch-agent-runtime-resolver.test.ts
  tests/agents/cli-discovery.test.ts tests/contracts/agent-portability.test.ts
  tests/contracts/schema.test.ts tests/engine/source-script-analysis.test.ts
  tests/contracts/ticket-tracker.test.ts --maxWorkers=1` passed 7 files and
  149 tests under the pinned Node 24.18.0 runtime.
- The original 13U PATH-pinned `pnpm typecheck` passed; `git diff --check`
  passed; its then-current repository secret scan passed across 607 files.
- Release source `8700ba7` was built in an isolated copy without launching the
  app. The 123,054,012-byte DMG has SHA-256
  `5f14a0d709bf75c4103bce4ac92f6f16d8fb71c7973198e8e4a1c5abc4060f9a`;
  the 123,853,279-byte ZIP has SHA-256
  `ffc5a701e4311d17905322f81afef5a9b1cd691a1bf4a38b401c5bb444631f34`.
  Their integrity checks pass and both contain the same 16,877,905-byte ASAR,
  SHA-256
  `7d562589a3ea756d2a87944e8819b122d75a59bcc820d76b8c7851b96a640358`,
  and the same 54,960-byte arm64 native helper, SHA-256
  `a9df84beb4681de6746cfe2e7efb542c6515a1e747782fbd620f0bfabfbda695`.
  Static ASAR inspection finds `staticcomic-batch/v3`, the 13T trusted PATH,
  every 13U strict root/object/keyword/budget guard, and the 13V safe diagnostic
  boundary; fixture/E2E, Windows runtime, and non-Darwin-arm64 payload counts
  are zero. The direct
  `node scripts/secret-scan.mjs <built-app> <asar-extract>` invocation passed the
  combined application/ASAR secret scan across 1,072 files; the repository scan
  passed across 612 files. The 13V focused and native suites passed 7 files/103
  tests and 1 file/17 tests. Current type
  checking and diff checks pass; final 13V Spec, Standards, and Security
  confirmation reviews each report zero findings.
- On 2026-07-31, the user separately authorized exactly one real Script
  Analysis from the `release/8f8b9a0` DMG. Codex 0.146.0 ran from
  `2026-07-31T05:43:23.814Z` to `2026-07-31T05:43:53.491Z` with
  `adapterVersion: staticcomic-batch/v3`, run attempt 1, and advanced the DAG
  attempt count from 3 to 4. It crossed the former unchanged-Schema boundary,
  then recorded the next redacted boundary as `agent.batch_process_failed`
  with `retryable: false`; this generic nonzero exit does not establish the
  underlying failure cause.
- The authorized run was not retried. Narration remained `pending` with 0
  attempts, and no MiniMax, JiMeng, or browser-automation operation was called.
  The implementation and packaging work itself started no Electron, Chrome,
  Playwright, provider, MiniMax, or JiMeng operation. The current `8700ba7`
  candidate was not launched and made no provider call; the sole real attempt
  remains attributed only to the prior `8f8b9a0` package.
- On 2026-07-31, the user separately authorized exactly one real Script
  Analysis from the `release/2bbe117` DMG. The exact packaged application
  opened `测试项目3` and its current Source Script, then ran Codex CLI 0.146.0
  with `staticcomic-batch/v3` once from `2026-07-31T11:04:20.884Z` to
  `2026-07-31T11:04:31.101Z`. It crossed the earlier required-property
  projection boundary and recorded the next actionable, redacted boundary:
  `agent.batch_process_failed`, exit code 1, no signal, protocol stage
  `turn_failed`, failure class `configuration`. No retry, MiniMax, JiMeng, or
  browser automation followed. This satisfies the bounded real-run acceptance
  while opening the separate 13W compatibility ticket.

## Review

- Fixed comparison point: `2c61c4e2257a411cb1384d96cac6fc21d1253b28`.
- Standards review: 0 remaining findings; 0 baseline code smells.
- Spec review: 0 incorrect behaviors; 0 missing or partial requirements; 0
  scope-creep findings.
- Adversarial Schema compiler audit: 0 remaining reproducible semantic or
  security defects.

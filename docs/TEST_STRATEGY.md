# TDD and verification strategy

## 1. Rule

Implementation follows Matt Pocock's TDD Skill: one externally observable failing test, the smallest code that makes it pass, then refactor while green. Do not write all tests first and all code second.

## 2. Highest seam

The preferred behavior seam is the public Production Engine:

```text
execute command → observe events → inspect snapshot/artifact
```

Tests use the same interface as Electron Main. They do not call private node functions, inspect hidden queues, or assert internal Adapter call order.

## 3. Genuine alternate Adapters

External systems vary and therefore earn real seams:

- fixture Agent Runner versus Codex/Kimi;
- fixture Narration Adapter versus MiniMax;
- fixture Browser Image Generator versus JiMeng Chrome;
- fixture Render Adapter versus FFmpeg;
- in-memory encrypted test Secret Store versus macOS-protected production store.

Do not introduce a new Adapter merely to mock one function. A seam needs at least two real implementations or a verified testability requirement.

## 4. Per-ticket red-green loop

For every implementation ticket:

1. Name one user-visible behavior from its acceptance criteria.
2. Write one integration-style test through the highest useful seam.
3. Run only that test and record the red result.
4. Implement the smallest end-to-end path to green.
5. Run the same test and record green.
6. Add the next behavior test only after learning from the first implementation.
7. Refactor while all focused tests remain green.
8. Run type checking and ticket-level tests.
9. Run the full suite before ticket handoff.
10. Use the code-review Skill against the previous ticket commit.

## 5. Planned command contract

The implementation scaffold must provide these stable commands:

```text
pnpm test -- <focused test>
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm schema:check
pnpm copy:check
pnpm secret:scan
pnpm package:mac
```

Agents record the exact commands and outputs in the completed local ticket.

## 6. Test layers

### Production Engine behavior

- Project create/open and atomic recovery.
- command idempotency and revision conflict.
- ordered events and cursor resubscription.
- node dependency scheduling and stale propagation.
- restart/checkpoint recovery.
- human interaction persistence.
- secret exclusion.

### Contract behavior

- all persisted documents validate against current schemas;
- unsupported versions fail read-only;
- supported old versions migrate atomically;
- Timeline frame invariants and candidate ownership hold;
- Delivery Bundle inventory and hashes match disk.

### Provider contract behavior

- JSONL/stream-JSON parsing tolerates partial chunks and provider diagnostics;
- structured Agent output is rejected when invalid;
- cancellation terminates the child process tree;
- MiniMax polling resumes and downloads before URL expiry;
- JiMeng partial candidate success is retained;
- FFmpeg failures map to stable problem codes.

### Renderer behavior

- Chinese stage flow and next action;
- loading, empty, waiting, failed, stale, shortfall, and complete states;
- keyboard navigation and visible focus;
- first-successful Candidate Image selection and user override;
- no raw exception exposed as product copy;
- no accidental product-facing English outside the allowlist.

### Packaged journey

Create Project → configure fixture providers → import script → analyze → generate/lock fixture narration → compile Timeline/SRT → analyze fixture BGM → create Storyboard Shots → generate fixture candidates → render fixture MP4 → close/reopen → export Delivery Bundle.

## 7. Real-provider tests

Real MiniMax, Codex, Kimi, and JiMeng tests are opt-in and never run in ordinary CI. They use local encrypted credentials and scrub outputs before reports. JiMeng requires visible Chrome and may stop for user verification; a human blocker is an expected state, not a flaky assertion.

## 8. Copy audit

The product-copy catalog is `zh-CN`. A static test finds user-facing literal strings outside the catalog. Allowed exceptions are provider names, model IDs, file names, paths, raw Agent console output, and technical details opened explicitly by the user.

Every stable problem code must have:

- Chinese title;
- Chinese body;
- at least one recovery action when recoverable;
- optional technical-detail label;
- no exclamation mark.

## 9. Secret scan

Tests configure unique sentinel secrets, run production and export, then scan:

- Project documents;
- JSONL events and logs;
- Delivery Bundles;
- snapshots and test reports;
- Git diff.

Any sentinel occurrence fails the build.

## 10. Bug workflow

Use `diagnosing-bugs` before hypothesizing. Build one deterministic, fast, red-capable reproduction command that asserts the user's exact symptom. Turn the minimized reproduction into a regression test before applying the fix, then run the original reproduction again.

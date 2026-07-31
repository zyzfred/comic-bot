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
pnpm test:watch
pnpm test:desktop-safe
pnpm test:browser
pnpm test:e2e
pnpm schema:check
pnpm copy:check
pnpm secret:scan
pnpm package:mac
```

Agents record the exact commands and outputs in the completed local ticket.

Plain `pnpm test` and `pnpm test:watch` exclude
`tests/images/jimeng-browser-adapter.test.ts` by default. Browser automation is
available for that JiMeng Browser Adapter contract only through the explicitly
named `pnpm test:browser` entry point. Electron E2E and smoke commands remain
separate higher-tier automation boundaries.

Maintainers can inspect the externally observable command plan with
`pnpm run <script> -- --print-plan`. Inspection exits before native-helper
preparation, Vitest, Electron, Playwright, or Chrome starts; the contract test
uses this interface instead of asserting package-manifest strings.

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

Real use always includes an explicit JiMeng authentication step in the
application-owned visible Chrome Profile. A session from the Codex in-app browser,
default Chrome, or another Profile cannot satisfy this step. Opening or focusing
that Profile, acknowledging login, inspecting session expiry, and submitting a paid
generation all require fresh user authorization during acceptance.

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

## 11. Local execution tiers

### Tier 0 — no window and no browser automation

These checks may run without taking over the desktop:

```bash
pnpm typecheck
pnpm test -- <focused test>
pnpm schema:check
pnpm copy:check
pnpm secret:scan
pnpm package:mac
pnpm make:mac
git diff --check
```

Packaging is a background build only. It does not authorize launching the resulting
application. A no-window command can still consume substantial CPU, I/O, or process
time, so the complete suite is not an automatic Tier 0 first check. Schedule the
following command once on a stable idle host, keep the run bounded, and report an
incomplete result instead of retrying automatically or indefinitely when host
scheduling is severely distorted:

```bash
pnpm test:desktop-safe
```

This single-worker command is the final full-suite evidence when it completes;
higher parallelism can be useful during development but is not the final stability
gate on a busy shared host. The command has one 30-minute total deadline. On
timeout it exits 124; on interruption or timeout it terminates the detached test
process group it owns, including descendants, before returning control.

### Tier 1 — headless browser automation, opt-in

The JiMeng browser adapter contract uses a dedicated temporary Profile and local
fixture, but it still launches Chrome automation:

```bash
pnpm test:browser
```

Run it only after fresh user approval. Plain `pnpm test` and `pnpm test:watch`
exclude this layer and therefore remain browser-free.

### Tier 2 — visible local application, opt-in

These commands open Electron windows and can steal focus:

```bash
pnpm smoke:electron
pnpm test:e2e
```

Run them only after fresh user approval. A historical packaged E2E result does not
prove that a newer Release package has been launched.

### Tier 3 — real browser session or provider, explicit authorization

`pnpm smoke:jimeng:manual`, application-owned JiMeng login/expiry recovery, real
Codex or MiniMax work, and any paid JiMeng generation are separate human acceptance
operations. Each requires fresh authorization, local credential hygiene, and
redacted evidence. No fixture result can replace these real-provider gates.

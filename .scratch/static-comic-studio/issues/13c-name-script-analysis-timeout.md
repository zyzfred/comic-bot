# 13C — Name Script Analysis timeout in product recovery copy

**Category:** bug
**Status:** complete
**Blocked by:** 13A — Freeze Project format v2 and add compatibility migration

**Found during:** Ticket 13 real-provider acceptance

## Problem

One authorized real Codex Script Analysis remained in `running` for the Agent
Profile's full 600-second timeout and then failed with
`agent.batch_timed_out`. The process group was cleaned and no retry started, but
the packaged UI rendered the generic recovery copy:

`无法分析剧本 / 请检查剧本整理 Agent 的设置，然后再试一次。`

The Agent Profile was valid and Codex was logged in. Telling the user to inspect
Agent settings hides the observed timeout and sends recovery toward the wrong
surface.

## Reproduction

1. Open the packaged release app with a valid Script Editor Agent Profile.
2. Import `凡人1-out.txt` and start Script Analysis.
3. Let the owned Codex batch process exceed the Profile's 600-second timeout.
4. Observe `agent.batch_timed_out` in the durable Agent Run and the generic
   Agent-settings message in the Script workspace.

## Acceptance

- [x] `agent.batch_timed_out` renders `剧本分析超时`.
- [x] Recovery explains that the Script Editor Agent waited too long, the run
      stopped without changing the Source Script, and the user should confirm
      that the CLI can connect to its service.
- [x] The action remains the existing bounded `再试一次`; no automatic retry is
      introduced.
- [x] Raw problem codes, CLI output, credentials, and account identifiers remain
      absent from product copy.
- [x] Other Script Analysis failures keep their existing classification.

## Verification

- Red: `src/renderer/script-workspace.test.ts` failed because the timeout still
  rendered `无法分析剧本` and the Agent-settings message.
- Green: focused Renderer suite — 35/35 passed.
- `pnpm typecheck` — passed.
- `pnpm copy:check` — 4/4 passed.

## External result

The copy fix does not convert the real supplier outcome into success. The single
authorized Codex attempt timed out, no retry ran, MiniMax remained `pending`, and
Ticket 13 stays `in-progress`.

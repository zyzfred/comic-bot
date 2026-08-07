# 42 — Preserve partial JiMeng results and explain failures

**Category:** bug
**Status:** complete
**Blocked by:** 41 — Keep live candidate progress coherent

**What to build:** A JiMeng task that reaches a terminal mixed result must keep
every valid candidate, update the Shot projection immediately, and expose one
fixed, actionable Chinese reason for the missing candidates without leaking raw
provider content.

- [x] A production-selector fixture first reproduces three valid workspace
      images plus one `SystemBusy` result and proves the current adapter loses
      all three.
- [x] One to three valid images are staged and published even when another
      result slot fails; the first valid image becomes the default selection.
- [x] A terminal provider-busy slot finishes promptly instead of waiting for
      the whole task timeout, and the Shot no longer remains in the failed
      count after partial publication.
- [x] Partial and fatal failures persist a bounded structured reason. Product
      copy says what happened and what the user can do next; it never contains
      raw page text, prompts, image bytes, cookies, or provider responses.
- [x] Login expiry, verification, provider busy, result collection, candidate
      download, and changed-page failures have distinct fixed recovery copy.
- [x] Test Project 5 reuses its submitted task during real acceptance; the fix
      does not create a duplicate JiMeng task.

## Verification

- Red: the production-selector fixture timed out with
  `browser.generation_failed` for three valid images plus `SystemBusy`.
- Green: Browser adapter 58/58, including a middle failed slot and an
  all-busy page without a completion marker; final failure-reason contract,
  renderer, and Storyboard generation regression 107/107.
- Node 24.18.0: 2,212 tests passed, one skipped, zero failed; TypeScript,
  Schema 26/26, Chinese copy 4/4, secret scan (784 files), and
  `git diff --check` passed. macOS arm64 DMG/ZIP packaging passed.
- Real Test Project 5: Shot 29 reused
  `submission_raw_df7ee26958e2fae97bff3f53881047dfa9463cae0a6b8c7125b230ebce2597fa`
  at attempt one, published three byte-verified WebP candidates, and selected
  ordinal one by default. Shot 34 remains at attempt one with its original
  submitted checkpoint
  `submission_raw_8c68b329d197f73e6929b5aa5adf6a64dce11fdc2b8470dbd9429fa35bd05333`.
  The packaged app displays `找不到原即梦任务` together with both
  `继续获取已有结果` and `重新生成本镜`; no generation action was invoked.
- Evidence:
  `.scratch/real-qa/issue-42/test-project-5-shot-34-exact-reason.jpg`.

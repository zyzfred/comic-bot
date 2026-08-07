# 42 — Preserve partial JiMeng results and explain failures

**Category:** bug
**Status:** in-progress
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
- [ ] Test Project 5 reuses its submitted task during real acceptance; the fix
      does not create a duplicate JiMeng task.

## Verification

- Red: the production-selector fixture timed out with
  `browser.generation_failed` for three valid images plus `SystemBusy`.
- Green: Browser adapter 58/58, including a middle failed slot and an
  all-busy page without a completion marker; focused protocol, persistence,
  renderer, schema, copy, and Storyboard generation regression 149/149.
- Node 24.18.0: TypeScript, Schema 26/26, secret scan (784 files), and
  `git diff --check` passed.
- Real Test Project 5 acceptance and packaged-app verification remain pending.

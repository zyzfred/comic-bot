# 06 — Extract protagonists and manage Character Designs

**Category:** enhancement
**Status:** complete
**Blocked by:** 03 — Import and analyze one Source Script through an Agent Profile

**What to build:** The Character Designer Agent extracts up to three protagonists, their age/clothing/form states, and stable Text Identities. The user edits prompts, generates later, or chooses local protagonist references without introducing reference systems for supporting entities.

- [x] A behavior test first proves a protagonist state change selects a different Character Design while a supporting entity remains a Text Identity.
- [x] The user can approve, edit, add, and remove protagonist states.
- [x] The user can import one or more local references per protagonist state.
- [x] Supporting characters, places, and props expose only stable editable text descriptions.
- [x] Character state and Text Identity changes invalidate only affected prompts, images, and renders.
- [x] Empty, unapproved, and ready states use concise Chinese copy.
- [x] Structured Agent output and Project persistence pass schema validation.

## Verification

Red evidence:

- Catalog mutation tests first reproduced a committed edit becoming a permanent no-op when downstream invalidation failed, concurrent edits both appearing to succeed, and a cross-domain manifest writer overwriting a Character Design update.
- Reopen tests first reproduced stale Character Designer Profile/Schema inputs, a mismatched DAG output hash after a user edit, and damaged active catalog/reference bytes being accepted by the cache probe.
- Media tests first accepted signature-only or structurally inconsistent PNG, JPEG, and WebP inputs, including oversized decoded dimensions.
- Renderer tests first reproduced late operations presenting a different Source, cross-Project Blob previews remaining active, and a 2,048-reference catalog requesting every image concurrently.
- Utility boundary tests first accepted malformed Character Design receipts and query snapshots as trusted runtime values.
- Import-recovery tests first left up to 24 MiB of unreferenced image bytes after downstream invalidation or catalog persistence failed, and concurrent retries could not identify which immutable file they owned.
- Near-limit reopen tests first repeated Character DAG reads/writes, rebuilt dependant indexes per Source, and filtered/sorted every Agent Run for every running node.
- A legacy-package test first proved the Ticket 04 bundled Character Designer Schema, Skill, and default Profile could no longer execute after the output contract changed.
- Fixed-point review tests first reproduced a migration overwriting a concurrent Profile edit, a Character Reference escaping through a swapped parent directory, malformed mutation receipts being accepted, and a structurally valid cross-Project catalog passing the Utility trust boundary.
- Product review tests first reproduced state edits retaining approval, runtime changes retaining a ready cache, Agent Runs pointing at a derived catalog instead of their original evidence, approval losing another local draft, new states collapsing age/clothing/form into one field, and failed previews presenting as an infinite load.
- Final fixed-point tests first reproduced the packaged runtime resolver rejecting the default Character Designer role, migration overwriting an edit made at the final publish boundary, and Catalog, Agent output, backup, Schema, Skill, and Profile paths following an exchanged parent directory.
- Final product-authority tests first reproduced a normal application restart making the Catalog stale and regeneration discarding edited prompts, approvals, local references, and a user-added state; a stable ID remap also silently displaced user-owned content.
- Final cleanup-boundary tests first reproduced a concurrent winner being deleted after the last inode check and an editor writing through an already-open file handle after isolation but before cleanup. Runtime identity tests also first accepted U+0080–U+009F C1 control characters.

Green gates:

- Ticket 06 focused integration suite — 8 files, 181 tests passed across contracts, Project persistence, Utility/Main/preload boundaries, local image validation, Renderer behavior, migration, and reopen recovery.
- Related recovery regression suite — 5 files, 109 tests passed.
- Post-review regression suite — 14 files and 194 tests passed; Renderer interaction coverage passed 23 tests, migration persistence passed 47 tests, and the focused security groups passed 62 tests.
- Final security/resolver regression — 105 security tests and 32 resolver-to-runner integration tests passed.
- Final authority regression — stale regeneration merge, stable-ID conflict, approval-subject refresh, path replacement, and open-file-handle cleanup tests passed.
- Full fixed-point suite — 82 files and 905 tests passed; one test file and one real-credential smoke test remained intentionally skipped.
- `pnpm typecheck` — passed after regenerating Project Manifest types.
- `pnpm schema:check` — 22 Schema tests passed.
- `pnpm copy:check` — 3 product-copy audits passed.
- `pnpm secret:scan` — passed across 372 files.
- `pnpm test:e2e` — macOS arm64 package completed and all 17 packaged Electron journeys passed.
- `git diff --check` — passed.
- Local Reference previews are limited to the selected Character Design's first four images with at most two byte requests in flight; changing Source, Project revision, or selection revokes prior Blob URLs. Imported images are bounded to 24 MiB and 16 megapixels and require structurally valid PNG, JPEG, or WebP containers.
- Failed imports roll back only a newly created regular file whose device/inode identity still matches; concurrent retries serialize through revision-bound CAS and cannot delete a winner's bytes.
- Catalog reads validate reference path and regular-file metadata only. Exact bytes, SHA-256, and image container structure are checked lazily at preview/downstream consumption, so damaged media never regenerates or discards an edited catalog.
- Historical Character Designer assets migrate only when the old Schema semantic hash, Skill raw/package hashes, and default Profile all match. Schema, Skill, and Profile are backed up and rolled back as one operation; any edited active Profile preserves all three assets.
- Migration backups are exclusive independent copies; write and rollback paths use content CAS, preserve concurrent edits, and retain a conflicting backup for recovery. Reference imports bind the complete package-to-design directory identity before and after creation.
- Migration upgrade and rollback use a conditional guard publication protocol. Catalogs, raw Agent outputs, backups, Schemas, Skills, and Profiles bind the Project-root-to-parent directory identity. Application-owned stages are isolated and removed only after inode and byte checks; former user-authority targets and guards retire into bounded `agents/.cleanup-recovery-*` files and are never automatically unlinked. Path replacement or an already-open descriptor edit restores or retains both authorities and fails closed.
- Character mutation receipts require an exact invalidation payload, and Character snapshots bind Project, Source, and Analysis hashes to the locally authorized Project document. Succeeded Agent Runs retain their exact validated evidence under `agents/outputs/`, independently from the editable Catalog.
- A real state edit returns its linked design to unapproved, while a no-op preserves revision and readiness. Reopen resolves the Character Designer runtime once when needed and bulk-stales mismatches. Renderer drafts survive snapshot refreshes, previews have an explicit failed/retry state, and new states keep age, clothing, form, and identity prompt distinct.
- Runtime-stale regeneration merges by stable protagonist, state, design, and Text Identity IDs. User-edited prompts, local references, and user-added states survive; unsafe remaps fail closed, and Agent-owned content loses approval whenever its full approval subject changes.
- The production Batch Runtime Resolver explicitly accepts only Script Editor and Character Designer batch roles; all existing Skill, Schema, permission, installation, and execution-fingerprint checks remain mandatory. Runtime identity strings are bounded to 128 characters and reject C0, DEL, and C1 controls before crossing into the Utility process.
- One portable Project now has a physically supported maximum of 128 Sources. At that limit Character reconciliation performs one DAG read, one node/dependency index, 128 O(1) Source lookups, and one DAG write; Script/Character reopen share one Agent Run scan and one latest-run index.

Environment note: verification ran on Node 25.1.0 and emitted the expected engine warning because the repository declares `>=24.18.0 <25`; no gate failed. The implementation is committed separately after fixed-point standards/spec review.

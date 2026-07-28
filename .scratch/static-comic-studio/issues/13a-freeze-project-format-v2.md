# 13A — Freeze Project format v2 and add compatibility migration

**Category:** bug
**Status:** ready-for-agent
**Blocked by:** 12 — Resume interrupted work and export a complete Delivery Bundle

**What to fix:** Development-time Project v1 remained readable as optional authorities were added, but older builds cannot distinguish later v1 files from their own incompatible v1 contract. Freeze the complete first-release Project format as v2 before packaging, migrate every supported development v1 safely, and make future versions explicitly read-only.

- [ ] Freeze the Ticket 12 Project shape as `schemaVersion: 2`; keep a v1 compatibility schema that accepts every supported development-era v1 package.
- [ ] Classify the Project version before taking a writer lock or running Profile, DAG, Agent-run, or artifact recovery writes.
- [ ] Migrate v1 to v2 through an exclusive byte-identical backup, same-directory stage, v2 validation, fsync, and atomic replacement; reopening is idempotent.
- [ ] A failed backup, stage, validation, or publish leaves `project.json`, DAG, Profiles, Agent runs, and artifacts unchanged.
- [ ] A future Project version opens in explicit read-only compatibility mode with concise Chinese upgrade guidance; every mutation is rejected with a stable problem code.
- [ ] Keep DAG `schemaVersion: 1` and `static-comic-production-v1`: P100/P105/P110 are already part of the original 20-node graph.
- [ ] Migration fixtures cover minimal Ticket 01 v1, BGM-era v1, Storyboard-era v1, and final Ticket 12 v1 packages.
- [ ] Type checking, focused migration/security tests, full suite, Schema validation, and Chinese-copy audit pass.

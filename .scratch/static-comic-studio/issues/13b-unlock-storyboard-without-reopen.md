# 13B — Unlock Storyboard when parallel prerequisites converge

**Category:** bug
**Status:** complete
**Blocked by:** 13A — Freeze Project format v2 and add compatibility migration

**Found during:** Ticket 13 packaged full-DAG acceptance

## Problem

The packaged UI can complete Character Designs, Timeline, BGM analysis, and the
rough mix successfully while `storyboard.generate` is still absent or remains
`pending`. The Storyboard workspace then reports `blocked` and disables
`生成分镜` until the Project is closed and reopened.

The command-level coordinator lazily creates the missing lifecycle, so earlier
tests bypassed the user-visible defect. The real Renderer journey exposed it.

## Reproduction

1. Create a Project and import/analyze a Source Script.
2. Complete and approve Character Designs.
3. Generate and lock Narration, then create the Episode and base Timeline.
4. Import BGM, save the mix plan, and generate the rough mix.
5. Navigate directly to `分镜` without reopening the Project.
6. Observe that `生成分镜` is disabled and the Storyboard snapshot is
   `blocked`, even though all three upstream authorities succeeded.

The reverse convergence order must also work: complete BGM first and Character
Designs last. A Project reopened while the upstream branches are incomplete may
already contain a `pending` Storyboard lifecycle; the final prerequisite must
promote it without another reopen.

## Acceptance

- [x] Completing the rough mix last materializes `storyboard.generate` as
      `ready`, with `storyboard.review` and `prompts.compile` as `pending`.
- [x] Completing Character Designs last produces the same state.
- [x] An existing untouched `pending` Storyboard lifecycle is promoted when the
      final prerequisite succeeds.
- [x] Missing or unsuccessful prerequisites never unlock Storyboard.
- [x] The packaged Renderer journey reaches an enabled `生成分镜` directly,
      with no reload/reopen workaround or direct bridge command.
- [x] Focused tests, type checking, and the full release suite pass.

## Verification

- `node scripts/run-tests.mjs -- tests/project-store/dag-state-store.test.ts`
  — 60/60 passed.
- `node scripts/run-electron-e2e.mjs` — 21/21 packaged Electron tests passed,
  including the no-reopen full production journey.
- `node scripts/run-tests.mjs` — 166 test files passed and 1 skipped; 1,829
  tests passed and 1 skipped.
- `pnpm typecheck` — passed.
- `git diff --check` — passed.

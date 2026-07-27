# Issue tracker

This repository uses local Markdown tickets because it has no remote issue tracker.

- Product tickets live under `.scratch/static-comic-studio/issues/`.
- Each file represents one independently grabbable vertical slice.
- `Blocked by` contains the ticket identifiers that must be complete first.
- Agents may work only on tickets at the current DAG frontier.
- Complete a ticket by changing its status to `complete`, recording verification commands, and committing the implementation separately.
- Do not combine tickets into a single implementation run merely because they touch the same module.

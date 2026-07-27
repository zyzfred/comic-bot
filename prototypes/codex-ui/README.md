# Codex-style UI prototype

This is throwaway code that answers one question: what should the production workspace look like?

Visual direction: xAI-inspired near-black chrome with white primary actions, hairline separators, pill buttons, and compact charcoal cards. Muted blue identifies the current stage or shot; muted violet identifies the chosen Candidate Image. Neither color appears in a gradient.

Run it with one command from the repository root:

```bash
python3 -m http.server 4173 --directory prototypes/codex-ui
```

Then open `http://127.0.0.1:4173`.

Variants:

- `?variant=focus` — recommended sidebar/workspace/inspector layout.
- `?variant=timeline` — a larger editing timeline.
- `?variant=batch` — a denser batch-production view.

The bottom switcher changes variants. Stage buttons, Episode selection, candidate selection, theme, console, and run-state feedback are interactive.

Do not copy this file into production. Carry forward only the decisions captured in `docs/UI_SPEC.md`.

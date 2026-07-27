# 07 — Select BGM and build a narration-led rough mix

**Category:** enhancement
**Status:** ready-for-agent
**Blocked by:** 05 — Finalize Episodes and compile Timeline plus SRT

**What to build:** The user imports or references a local BGM library, auditions one or more tracks, analyzes their beats and energy, and generates a rough mix that ducks under narration without changing narration timing.

- [ ] A behavior test first proves narration frames remain unchanged after beat alignment and rough mixing.
- [ ] The user can audition, order, trim, and remove multiple tracks per Episode.
- [ ] Local analysis produces schema-valid BPM, beat/downbeat positions, energy sections, and loudness.
- [ ] Rough mix performs trim/loop, crossfade, and narration ducking.
- [ ] Visual snap tolerance is bounded and stored in the Beat Map.
- [ ] Missing analysis tools produce an actionable Chinese setup state.
- [ ] Deterministic audio fixtures and output metadata tests pass.

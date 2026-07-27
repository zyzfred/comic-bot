# Static Comic Production

The language shared by the desktop application, production files, tests, tickets, and user interface.

## Language

**Project**:
A portable local workspace for one static-comic production with exactly one Primary Aspect Ratio.
_Avoid_: Workspace, job, database

**Source Script**:
One imported text file that never merges with another Source Script.
_Avoid_: Chapter when referring to the imported file itself

**Episode**:
A publishable story unit derived from exactly one Source Script and intended to last at least five minutes.
_Avoid_: Clip, segment

**Narration Master**:
The user-approved single-narrator audio that is the temporal authority for an Episode.
_Avoid_: Voice draft, voiceover file

**Manual Padding Gap**:
The exact time still required to bring an Episode to five minutes after narration uses the 300-characters-per-minute fallback.
_Avoid_: Automatic filler

**Timeline**:
The structured production authority derived from a Narration Master.
_Avoid_: SRT as the production authority

**Beat Map**:
Timing and energy markers derived from the selected local BGM.
_Avoid_: Music timeline

**Storyboard Shot**:
One timed visual instruction on the Timeline.
_Avoid_: Image when timing and narrative intent are meant

**Character Design**:
A user-editable visual identity for one protagonist state, with an optional local reference asset.
_Avoid_: Supporting-character reference system

**Text Identity**:
A stable and visually distinctive textual description for a recurring supporting character, place, or prop.
_Avoid_: Character Design for non-protagonist entities

**Agent Profile**:
A reusable choice of CLI Agent, model, Skills, prompt behavior, and structured result contract.
_Avoid_: Provider configuration when the whole role binding is meant

**Candidate Image**:
One successfully downloaded JiMeng result for a Storyboard Shot.
_Avoid_: Selected Image until the candidate is selected

**Primary Aspect Ratio**:
The single final composition locked by a Project.
_Avoid_: Source image ratio

**Delivery Bundle**:
The final video and every material required to inspect, revise, or deliver it.
_Avoid_: MP4 when the complete package is meant

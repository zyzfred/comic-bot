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

**Protagonist**:
One of at most three primary recurring characters extracted from a Source Script and managed through explicit visual states.
_Avoid_: Giving every recurring entity a Character Design

**Protagonist State**:
A distinct age, clothing, or physical-form state of one Protagonist that selects exactly one Character Design.
_Avoid_: Treating transient pose, expression, or camera angle as a new state

**Character Design**:
A user-editable visual identity for one Protagonist State, with zero or more local reference assets.
_Avoid_: Supporting-character reference system

**Character Library**:
A user-chosen local folder of reusable Character Library Entries. It is outside a Project and is never an implicit Project dependency.
_Avoid_: A database or a shared live reference

**Character Library Entry**:
A named, file-based reusable visual brief and one or more reference images for a Character Design. Importing it materializes a Project-contained Character Design and Local References.
_Avoid_: Linking a Project directly to a mutable external folder

**Local Reference**:
A Project-contained image imported to guide one Character Design and never shared implicitly across Protagonist States.
_Avoid_: External-path-only references or references for supporting entities

**Text Identity**:
A stable and visually distinctive textual description for a recurring supporting character, place, or prop.
_Avoid_: Character Design for non-protagonist entities

**Agent Profile**:
A reusable choice of CLI Agent, model, Skills, prompt behavior, and structured result contract.
_Avoid_: Provider configuration when the whole role binding is meant

**Production Agent Admission**:
Application-local authority for one exact CLI Installation to execute a production batch role; version one requires the app-issued `production_batch_v1` capability on a freshly probe-qualified canonical Codex Installation.
_Avoid_: Inferring production authority from an imported Agent Profile, provider kind, discovery, or interactive availability

**Candidate Image**:
One successfully downloaded JiMeng result for a Storyboard Shot.
_Avoid_: Selected Image until the candidate is selected

**Primary Aspect Ratio**:
The single final composition locked by a Project.
_Avoid_: Source image ratio

**Delivery Bundle**:
The final video and every material required to inspect, revise, or deliver it.
_Avoid_: MP4 when the complete package is meant

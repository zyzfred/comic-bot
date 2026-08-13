import type { CSSProperties, ChangeEvent } from "react";

import copy from "../../docs/copy.zh-CN.json";
import {
  bgmEnergyBandFor,
  BGM_ENERGY_BAND_LABEL_COPY_KEYS,
  MAXIMUM_BGM_SNAP_TOLERANCE_FRAMES,
} from "../shared/bgm-constants";
import type {
  BgmBeat,
  BgmEnergySection,
} from "../shared/bgm-contract";
import type {
  EpisodeBgmMixPlan,
  EpisodeBgmWorkspaceClip,
  EpisodeBgmWorkspaceSnapshot,
} from "../shared/desktop-api";
import "./rhythm-workspace.css";

type CopyKey = keyof typeof copy;

export const maximumVisibleRhythmBeatMarkers = 512;
export const maximumVisibleRhythmWaveformPoints = 512;
export const maximumVisibleRhythmSections = 128;
export const maximumVisibleRhythmNarrationSegments = 256;

const rhythmRegenerateProblemCodes = new Set([
  "bgm.mix_failed",
  "bgm.mix_invalid",
  "bgm.mix_save_failed",
  "bgm.rough_mix_interrupted",
  "bgm.rough_mix_failed",
  "bgm.output_invalid",
]);

const rhythmReimportProblemCodes = new Set([
  "bgm.analysis_interrupted",
  "bgm.analysis_failed",
  "bgm.analysis_invalid",
  "bgm.analysis_save_failed",
  "bgm.audio_invalid",
  "bgm.audio_not_found",
  "bgm.beat_map_invalid",
  "bgm.import_failed",
  "bgm.input_changed",
  "bgm.input_unavailable",
  "bgm.selection_required",
  "bgm.storage_invalid",
  "bgm.track_unavailable",
]);

const rhythmReloadProblemCodes = new Set([
  "bgm.plan_conflict",
  "bgm.workspace_failed",
  "bgm.workspace_unavailable",
  "project.revision_stale",
  "episode.timeline_revision_stale",
]);

export interface RhythmProblemPresentation {
  title: CopyKey;
  body: CopyKey;
  detail?: CopyKey;
  action: null | {
    kind: "generate" | "reimport" | "reload" | "reopen";
    label: CopyKey;
  };
}

export function rhythmProblemPresentation(
  code: string,
  canGenerate = false,
): RhythmProblemPresentation {
  if (code === "bgm.default_missing" || code === "bgm.default_failed") {
    return {
      title: "rhythm.problem.defaultMissing.title",
      body: "rhythm.problem.defaultMissing.body",
      action: { kind: "reimport", label: "action.reimportBgm" },
    };
  }
  if (code === "bgm.tools_missing") {
    return {
      title: "rhythm.problem.toolsMissing.title",
      body: "rhythm.problem.toolsMissing.body",
      detail: "rhythm.problem.toolsMissing.install",
      action: { kind: "reimport", label: "action.reimportBgm" },
    };
  }
  if (code === "bgm.input_invalid") {
    return canGenerate
      ? {
          title: "rhythm.problem.roughMixFailed.title",
          body: "rhythm.problem.roughMixFailed.body",
          action: { kind: "generate", label: "action.regenerateRoughCut" },
        }
      : {
          title: "rhythm.problem.analysisFailed.title",
          body: "rhythm.problem.analysisFailed.body",
          action: { kind: "reimport", label: "action.reimportBgm" },
        };
  }
  if (rhythmReimportProblemCodes.has(code)) {
    return {
      title: "rhythm.problem.analysisFailed.title",
      body: "rhythm.problem.analysisFailed.body",
      action: { kind: "reimport", label: "action.reimportBgm" },
    };
  }
  if (code === "project.recovery_required") {
    return {
      title: "rhythm.problem.recoveryRequired.title",
      body: "rhythm.problem.recoveryRequired.body",
      action: { kind: "reopen", label: "action.reopenProject" },
    };
  }
  if (code === "bgm.timeline_required") {
    return {
      title: "rhythm.prerequisite.title",
      body: "rhythm.prerequisite.body",
      action: null,
    };
  }
  if (code === "bgm.resource_limit") {
    return {
      title: "rhythm.problem.resourceLimit.title",
      body: "rhythm.problem.resourceLimit.body",
      action: null,
    };
  }
  if (rhythmRegenerateProblemCodes.has(code)) {
    return {
      title: "rhythm.problem.roughMixFailed.title",
      body: "rhythm.problem.roughMixFailed.body",
      action: canGenerate
        ? { kind: "generate", label: "action.regenerateRoughCut" }
        : null,
    };
  }
  if (rhythmReloadProblemCodes.has(code)) {
    return {
      title:
        code === "bgm.plan_conflict"
          ? "rhythm.problem.planConflict.title"
          : "rhythm.problem.title",
      body:
        code === "bgm.plan_conflict"
          ? "rhythm.problem.planConflict.body"
          : "rhythm.problem.body",
      action: { kind: "reload", label: "action.reload" },
    };
  }
  return {
    title: "rhythm.problem.unclassified.title",
    body: "rhythm.problem.unclassified.body",
    action: null,
  };
}

export function sampleRhythmItems<T>(
  items: readonly T[],
  maximum: number,
): T[] {
  if (!Number.isSafeInteger(maximum) || maximum <= 0 || items.length === 0) {
    return [];
  }
  if (items.length <= maximum) {
    return items.slice();
  }
  if (maximum === 1) {
    return [items[0]!];
  }
  return Array.from({ length: maximum }, (_, index) => {
    const sourceIndex = Math.round(
      (index * (items.length - 1)) / (maximum - 1),
    );
    return items[sourceIndex]!;
  });
}

type RhythmTrackProjection = EpisodeBgmWorkspaceSnapshot["tracks"][number];

export interface RhythmTimelineWaveformPoint {
  startFrame: number;
  endFrame: number;
  amplitude: number;
}

export function rhythmTimelineWaveform(
  track: RhythmTrackProjection,
  clip: EpisodeBgmWorkspaceClip,
  maximum = maximumVisibleRhythmWaveformPoints,
): RhythmTimelineWaveformPoint[] {
  const sourceDuration = clip.sourceEndFrame - clip.sourceStartFrame;
  const timelineDuration = clip.timelineEndFrame - clip.timelineStartFrame;
  const waveform = Array.isArray(track.waveform) ? track.waveform : [];
  if (sourceDuration <= 0 || timelineDuration <= 0 || waveform.length === 0) {
    return [];
  }
  const sourceWindows = waveform.flatMap((amplitude, index) => {
    const windowStart = (index * track.durationFrames) / waveform.length;
    const windowEnd = ((index + 1) * track.durationFrames) / waveform.length;
    const startFrame = Math.max(windowStart, clip.sourceStartFrame);
    const endFrame = Math.min(windowEnd, clip.sourceEndFrame);
    return endFrame <= startFrame
      ? []
      : [{ startFrame, endFrame, amplitude }];
  });
  const repetitions = clip.loop
    ? Math.ceil(timelineDuration / sourceDuration)
    : 1;
  return projectRhythmOccurrences(
    sourceWindows,
    repetitions,
    maximum,
    (point, repetition) => ({
      amplitude: point.amplitude,
      startFrame:
        clip.timelineStartFrame +
        repetition * sourceDuration +
        (point.startFrame - clip.sourceStartFrame),
      endFrame: Math.min(
        clip.timelineEndFrame,
        clip.timelineStartFrame +
          repetition * sourceDuration +
          (point.endFrame - clip.sourceStartFrame),
      ),
    }),
  ).filter(({ endFrame, startFrame }) => endFrame > startFrame);
}

export function rhythmTimelineBeats(
  track: RhythmTrackProjection,
  clip: EpisodeBgmWorkspaceClip,
  maximum = maximumVisibleRhythmBeatMarkers,
): BgmBeat[] {
  const sourceDuration = clip.sourceEndFrame - clip.sourceStartFrame;
  const timelineDuration = clip.timelineEndFrame - clip.timelineStartFrame;
  if (sourceDuration <= 0 || timelineDuration <= 0) {
    return [];
  }
  const sourceBeats = track.beats.filter(
    ({ frame }) =>
      frame >= clip.sourceStartFrame && frame < clip.sourceEndFrame,
  );
  const repetitions = clip.loop
    ? Math.ceil(timelineDuration / sourceDuration)
    : 1;
  return projectRhythmOccurrences(
    sourceBeats,
    repetitions,
    maximum,
    (beat, repetition) => ({
      ...beat,
      frame:
        clip.timelineStartFrame +
        repetition * sourceDuration +
        (beat.frame - clip.sourceStartFrame),
    }),
  ).filter(({ frame }) => frame < clip.timelineEndFrame);
}

export function rhythmTimelineSections(
  track: RhythmTrackProjection,
  clip: EpisodeBgmWorkspaceClip,
  maximum = maximumVisibleRhythmSections,
): BgmEnergySection[] {
  const sourceDuration = clip.sourceEndFrame - clip.sourceStartFrame;
  const timelineDuration = clip.timelineEndFrame - clip.timelineStartFrame;
  if (sourceDuration <= 0 || timelineDuration <= 0) {
    return [];
  }
  const sourceSections = track.sections.flatMap((section) => {
    const startFrame = Math.max(section.startFrame, clip.sourceStartFrame);
    const endFrame = Math.min(section.endFrame, clip.sourceEndFrame);
    return endFrame <= startFrame ? [] : [{ ...section, startFrame, endFrame }];
  });
  const repetitions = clip.loop
    ? Math.ceil(timelineDuration / sourceDuration)
    : 1;
  return projectRhythmOccurrences(
    sourceSections,
    repetitions,
    maximum,
    (section, repetition) => ({
      ...section,
      startFrame:
        clip.timelineStartFrame +
        repetition * sourceDuration +
        (section.startFrame - clip.sourceStartFrame),
      endFrame: Math.min(
        clip.timelineEndFrame,
        clip.timelineStartFrame +
          repetition * sourceDuration +
          (section.endFrame - clip.sourceStartFrame),
      ),
    }),
  ).filter(({ endFrame, startFrame }) => endFrame > startFrame);
}

function projectRhythmOccurrences<T, R>(
  source: readonly T[],
  repetitions: number,
  maximum: number,
  project: (item: T, repetition: number) => R,
): R[] {
  const occurrenceCount = source.length * repetitions;
  if (occurrenceCount === 0 || maximum <= 0) {
    return [];
  }
  const visibleCount = Math.min(occurrenceCount, maximum);
  return Array.from({ length: visibleCount }, (_, index) => {
    const occurrence =
      visibleCount === occurrenceCount
        ? index
        : visibleCount === 1
          ? 0
          : Math.round((index * (occurrenceCount - 1)) / (visibleCount - 1));
    return project(
      source[occurrence % source.length]!,
      Math.floor(occurrence / source.length),
    );
  });
}

function text(key: CopyKey): string {
  return copy[key];
}

function formatText(
  key: CopyKey,
  values: Readonly<Record<string, string | number>>,
): string {
  return Object.entries(values).reduce(
    (result, [name, value]) => result.replaceAll(`{${name}}`, String(value)),
    text(key),
  );
}

export interface RhythmNarrationSegment {
  id: string;
  spokenText: string;
  startFrame: number;
  endFrame: number;
}

export type RhythmClipPatch = Partial<
  Pick<
    EpisodeBgmWorkspaceClip,
    | "timelineStartFrame"
    | "timelineEndFrame"
    | "sourceStartFrame"
    | "sourceEndFrame"
    | "gainDb"
    | "loop"
    | "fadeInFrames"
    | "fadeOutFrames"
  >
>;

export type RhythmDuckingPatch = Partial<
  Pick<
    EpisodeBgmMixPlan["ducking"],
    "targetGainDb" | "attackFrames" | "releaseFrames"
  >
>;

export interface RhythmWorkspaceProps {
  snapshot: EpisodeBgmWorkspaceSnapshot | null;
  episodeOptions: readonly { id: string; label: string }[];
  selectedEpisodeId: string | null;
  narrationSegments: readonly RhythmNarrationSegment[];
  timelineDurationFrames?: number | null;
  selectedClipId: string | null;
  auditioningTrackId: string | null;
  loading: boolean;
  importing: boolean;
  saving: boolean;
  generating: boolean;
  planDirty: boolean;
  problemCode: string | null;
  episodeProblemCode?: string | null;
  auditionUrl: string | null;
  auditioningRoughMix: boolean;
  showInspector?: boolean;
  onImport(): void;
  onSelectEpisode(episodeId: string): void;
  onReload(): void;
  onReopenProject?(): void;
  onSelectClip(clipId: string): void;
  onAddTrack?(trackId: string): void;
  onMoveClip(clipId: string, direction: "earlier" | "later"): void;
  onRemoveClip(clipId: string): void;
  onChangeClip(clipId: string, patch: RhythmClipPatch): void;
  onChangeDucking(patch: RhythmDuckingPatch): void;
  onChangeSnapTolerance(frames: number): void;
  onAudition(trackId: string): void;
  onAuditionRoughMix(): void;
  onStopAudition(): void;
  onSavePlan(): void;
  onAnalyzeNarration?(): void;
  onGenerate(): void;
}

export type RhythmInspectorProps = Pick<
  RhythmWorkspaceProps,
  | "snapshot"
  | "selectedClipId"
  | "timelineDurationFrames"
  | "problemCode"
  | "onChangeClip"
  | "onChangeDucking"
  | "onChangeSnapTolerance"
> & {
  disabled: boolean;
};

function formatRhythmDuration(frames: number): string {
  const seconds = Math.floor(frames / 30);
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function frameValue(event: ChangeEvent<HTMLInputElement>): number | null {
  const value = Number(event.currentTarget.value);
  return Number.isSafeInteger(value) ? value : null;
}

function decimalValue(event: ChangeEvent<HTMLInputElement>): number | null {
  const value = Number(event.currentTarget.value);
  return Number.isFinite(value) ? value : null;
}

function rangeStyle(
  startFrame: number,
  endFrame: number,
  durationFrames: number,
): CSSProperties {
  const boundedStart = Math.max(0, Math.min(startFrame, durationFrames));
  const boundedEnd = Math.max(boundedStart, Math.min(endFrame, durationFrames));
  return {
    left: `${(boundedStart / durationFrames) * 100}%`,
    width: `${Math.max(((boundedEnd - boundedStart) / durationFrames) * 100, 0.35)}%`,
  };
}

function pointStyle(frame: number, durationFrames: number): CSSProperties {
  return {
    left: `${(Math.max(0, Math.min(frame, durationFrames)) / durationFrames) * 100}%`,
  };
}

function trackForClip(
  snapshot: EpisodeBgmWorkspaceSnapshot,
  clip: EpisodeBgmWorkspaceClip,
) {
  return snapshot.tracks.find(({ trackId }) => trackId === clip.trackId);
}

export function RhythmInspector({
  snapshot,
  selectedClipId,
  timelineDurationFrames = null,
  disabled,
  problemCode,
  onChangeClip,
  onChangeDucking,
  onChangeSnapTolerance,
}: RhythmInspectorProps) {
  const selectedClip =
    snapshot?.clips.find(({ id }) => id === selectedClipId) ?? null;
  const selectedTrack =
    snapshot === null || selectedClip === null
      ? null
      : trackForClip(snapshot, selectedClip) ?? null;

  if (snapshot === null || selectedClip === null || selectedTrack === null) {
    return (
      <p className="rhythm-inspector-empty">
        {text("rhythm.inspector.empty")}
      </p>
    );
  }

  const clipDuration = selectedClip.timelineEndFrame - selectedClip.timelineStartFrame;
  const writeBlocked = disabled || problemCode === "bgm.plan_conflict";
  return (
    <div className="rhythm-inspector-form">
      <div className="rhythm-inspector-identity">
        <p className="eyebrow">{text("rhythm.inspector.eyebrow")}</p>
        <h3>{selectedTrack.originalFilename}</h3>
      </div>
      <fieldset disabled={writeBlocked}>
        <legend>{text("rhythm.inspector.title")}</legend>
        <div className="rhythm-control-grid">
          <FrameControl
            label={text("rhythm.inspector.sourceStart")}
            value={selectedClip.sourceStartFrame}
            maximum={Math.max(0, selectedClip.sourceEndFrame - 1)}
            onChange={(value) =>
              onChangeClip(selectedClip.id, { sourceStartFrame: value })
            }
          />
          <FrameControl
            label={text("rhythm.inspector.sourceEnd")}
            value={selectedClip.sourceEndFrame}
            minimum={selectedClip.sourceStartFrame + 1}
            maximum={selectedTrack.durationFrames}
            onChange={(value) =>
              onChangeClip(selectedClip.id, { sourceEndFrame: value })
            }
          />
          <FrameControl
            label={text("rhythm.inspector.timelineStart")}
            value={selectedClip.timelineStartFrame}
            maximum={Math.max(0, selectedClip.timelineEndFrame - 1)}
            onChange={(value) =>
              onChangeClip(selectedClip.id, { timelineStartFrame: value })
            }
          />
          <FrameControl
            label={text("rhythm.inspector.timelineEnd")}
            value={selectedClip.timelineEndFrame}
            minimum={selectedClip.timelineStartFrame + 1}
            {...(timelineDurationFrames === null
              ? {}
              : { maximum: timelineDurationFrames })}
            onChange={(value) =>
              onChangeClip(selectedClip.id, { timelineEndFrame: value })
            }
          />
          <FrameControl
            label={text("rhythm.inspector.fadeIn")}
            value={selectedClip.fadeInFrames ?? 0}
            maximum={clipDuration}
            onChange={(value) =>
              onChangeClip(selectedClip.id, { fadeInFrames: value })
            }
          />
          <FrameControl
            label={text("rhythm.inspector.fadeOut")}
            value={selectedClip.fadeOutFrames ?? 0}
            maximum={clipDuration}
            onChange={(value) =>
              onChangeClip(selectedClip.id, { fadeOutFrames: value })
            }
          />
        </div>
        <label className="rhythm-inline-control">
          <span>{text("rhythm.inspector.gain")}</span>
          <input
            type="number"
            min={-60}
            max={12}
            step={0.5}
            value={selectedClip.gainDb}
            onChange={(event) => {
              const value = decimalValue(event);
              if (value !== null) {
                onChangeClip(selectedClip.id, { gainDb: value });
              }
            }}
          />
          <small>{text("rhythm.inspector.decibels")}</small>
        </label>
        <label className="rhythm-check-control">
          <input
            type="checkbox"
            checked={selectedClip.loop}
            onChange={(event) =>
              onChangeClip(selectedClip.id, { loop: event.currentTarget.checked })
            }
          />
          <span>{text("rhythm.inspector.loop")}</span>
        </label>
        {selectedClip.loop ? (
          <p>{text("rhythm.inspector.loopHint")}</p>
        ) : null}
      </fieldset>
      <fieldset disabled={writeBlocked}>
        <legend>{text("rhythm.inspector.ducking")}</legend>
        <p>{text("rhythm.inspector.duckingHint")}</p>
        <label className="rhythm-inline-control">
          <span>{text("rhythm.inspector.duckingGain")}</span>
          <input
            type="number"
            min={-60}
            max={0}
            step={0.5}
            value={snapshot.ducking.targetGainDb}
            onChange={(event) => {
              const value = decimalValue(event);
              if (value !== null) {
                onChangeDucking({ targetGainDb: value });
              }
            }}
          />
          <small>{text("rhythm.inspector.decibels")}</small>
        </label>
        <div className="rhythm-control-grid">
          <FrameControl
            label={text("rhythm.inspector.attack")}
            value={snapshot.ducking.attackFrames}
            maximum={300}
            onChange={(value) => onChangeDucking({ attackFrames: value })}
          />
          <FrameControl
            label={text("rhythm.inspector.release")}
            value={snapshot.ducking.releaseFrames}
            maximum={300}
            onChange={(value) => onChangeDucking({ releaseFrames: value })}
          />
        </div>
      </fieldset>
      <fieldset disabled={writeBlocked}>
        <legend>{text("rhythm.inspector.snap")}</legend>
        <p>{text("rhythm.inspector.snapHint")}</p>
        <FrameControl
          label={text("rhythm.inspector.snap")}
          value={snapshot.snapToleranceFrames}
          maximum={MAXIMUM_BGM_SNAP_TOLERANCE_FRAMES}
          onChange={onChangeSnapTolerance}
        />
      </fieldset>
    </div>
  );
}

function FrameControl({
  label,
  value,
  minimum = 0,
  maximum,
  onChange,
}: {
  label: string;
  value: number;
  minimum?: number;
  maximum?: number;
  onChange(value: number): void;
}) {
  return (
    <label className="rhythm-frame-control">
      <span>{label}</span>
      <span>
        <input
          type="number"
          min={minimum}
          {...(maximum === undefined ? {} : { max: maximum })}
          step={1}
          value={value}
          onChange={(event) => {
            const next = frameValue(event);
            if (next !== null) {
              onChange(next);
            }
          }}
        />
        <small>{text("rhythm.inspector.frames")}</small>
      </span>
    </label>
  );
}

export function RhythmWorkspace({
  snapshot,
  episodeOptions,
  selectedEpisodeId,
  narrationSegments,
  timelineDurationFrames = null,
  selectedClipId,
  auditioningTrackId,
  loading,
  importing,
  saving,
  generating,
  planDirty,
  problemCode,
  episodeProblemCode = null,
  auditionUrl,
  auditioningRoughMix,
  showInspector = true,
  onImport,
  onSelectEpisode,
  onReload,
  onReopenProject = () => undefined,
  onSelectClip,
  onAddTrack = () => undefined,
  onMoveClip,
  onRemoveClip,
  onChangeClip,
  onChangeDucking,
  onChangeSnapTolerance,
  onAudition,
  onAuditionRoughMix,
  onStopAudition,
  onSavePlan,
  onAnalyzeNarration = () => undefined,
  onGenerate,
}: RhythmWorkspaceProps) {
  const busy = loading || importing || saving || generating;
  const authorityBlocked = problemCode === "bgm.plan_conflict";
  const displayedProblemCode = episodeProblemCode ?? problemCode;
  const problemPresentation: RhythmProblemPresentation | null =
    episodeProblemCode !== null
      ? {
          title: "episode.problem.title",
          body: "episode.problem.body",
          action: { kind: "reload", label: "action.reload" },
        }
      : problemCode === null
        ? null
        : rhythmProblemPresentation(
            problemCode,
            snapshot !== null && snapshot.clips.length > 0,
          );
  const selectedClip =
    snapshot?.clips.find(({ id }) => id === selectedClipId) ??
    snapshot?.clips[0] ??
    null;
  const selectedTrack =
    snapshot === null || selectedClip === null
      ? snapshot?.tracks[0] ?? null
      : trackForClip(snapshot, selectedClip) ?? null;
  const narrationOnlyReady =
    snapshot !== null &&
    snapshot.status === "ready" &&
    snapshot.tracks.length === 0 &&
    snapshot.clips.length === 0 &&
    snapshot.roughMix === null;
  const narrationOnlyAvailable =
    snapshot !== null &&
    snapshot.status === "empty" &&
    snapshot.tracks.length === 0 &&
    snapshot.clips.length === 0;
  const hasSelectedEpisodeSnapshot =
    snapshot !== null && snapshot.episodeId === selectedEpisodeId;
  const hasMismatchedEpisodeSnapshot =
    snapshot !== null &&
    selectedEpisodeId !== null &&
    snapshot.episodeId !== selectedEpisodeId;
  const shouldShowLoading =
    hasMismatchedEpisodeSnapshot ||
    (loading && !hasSelectedEpisodeSnapshot);
  const durationFrames = Math.max(
    1,
    selectedClip?.timelineEndFrame ?? 0,
    ...(snapshot?.clips.map(({ timelineEndFrame }) => timelineEndFrame) ?? []),
    ...narrationSegments.map(({ endFrame }) => endFrame),
  );
  return (
    <section className="rhythm-workspace" aria-label={text("rhythm.workspace")}>
      <header className="rhythm-workspace-header">
        <div>
          <p className="eyebrow">{text("rhythm.eyebrow")}</p>
          <h2>{text("rhythm.title")}</h2>
          <p>{text("rhythm.description")}</p>
        </div>
        <div className="rhythm-header-actions">
          <label className="rhythm-episode-picker">
            <span>{text("rhythm.episode")}</span>
            <select
              aria-label={text("rhythm.episode")}
              value={selectedEpisodeId ?? ""}
              disabled={busy || episodeOptions.length === 0}
              onChange={(event) => onSelectEpisode(event.currentTarget.value)}
            >
              {episodeOptions.map((episode) => (
                <option key={episode.id} value={episode.id}>
                  {episode.label}
                </option>
              ))}
            </select>
          </label>
          <button
            className="button button-secondary"
            type="button"
            disabled={busy || authorityBlocked || planDirty || snapshot === null}
            onClick={onImport}
          >
            {importing
              ? text("rhythm.importing")
              : text("rhythm.library.import")}
          </button>
          <button
            className="button button-secondary"
            type="button"
            disabled={busy || authorityBlocked || !planDirty}
            onClick={onSavePlan}
          >
            {saving ? text("rhythm.saving") : text("rhythm.plan.save")}
          </button>
          {!narrationOnlyReady ? (
            <button
              className="button button-primary"
              type="button"
              disabled={
                busy ||
                authorityBlocked ||
                snapshot === null ||
                (narrationOnlyAvailable
                  ? false
                  : snapshot.clips.length === 0)
              }
              onClick={
                narrationOnlyAvailable ? onAnalyzeNarration : onGenerate
              }
            >
              {generating
                ? text(
                    narrationOnlyAvailable
                      ? "rhythm.narrationOnly.analyzing"
                      : "rhythm.generating",
                  )
                : narrationOnlyAvailable
                  ? text("rhythm.narrationOnly.analyze")
                  : text("action.generateRoughCut")}
            </button>
          ) : null}
        </div>
      </header>
      {auditionUrl === null ? null : (
        <audio
          className="rhythm-audio-player"
          src={auditionUrl}
          controls
          autoPlay
          aria-label={text("rhythm.audio.player")}
          onEnded={onStopAudition}
        />
      )}
      {problemPresentation === null ? null : (
        <div
          className={`rhythm-setup-state${
            displayedProblemCode === "bgm.tools_missing" ? "" : " is-problem"
          }`}
          role="alert"
        >
          <span aria-hidden="true">·</span>
          <div>
            <strong>{text(problemPresentation.title)}</strong>
            <p>{text(problemPresentation.body)}</p>
            {problemPresentation.detail === undefined ? null : (
              <p>{text(problemPresentation.detail)}</p>
            )}
          </div>
          {problemPresentation.action === null ? null : (
            <button
              className="button button-secondary"
              type="button"
              disabled={
                busy ||
                (problemPresentation.action.kind === "reimport" && planDirty)
              }
              onClick={
                problemPresentation.action.kind === "reimport"
                  ? onImport
                  : problemPresentation.action.kind === "generate"
                    ? onGenerate
                    : problemPresentation.action.kind === "reopen"
                      ? onReopenProject
                      : onReload
              }
            >
              {text(problemPresentation.action.label)}
            </button>
          )}
        </div>
      )}
      {shouldShowLoading ? (
        <p className="rhythm-loading" role="status">
          {text("rhythm.loading")}
        </p>
      ) : snapshot === null && episodeProblemCode !== null ? null : (
        <div
          className={`rhythm-workspace-grid${showInspector ? " has-inspector" : ""}`}
        >
          <aside className="rhythm-library" aria-labelledby="rhythm-library-title">
            <header>
              <p className="eyebrow">{text("rhythm.library.eyebrow")}</p>
              <h3 id="rhythm-library-title">{text("rhythm.library.title")}</h3>
            </header>
            {snapshot === null ? (
              <div className="rhythm-empty-state">
                <strong>{text("rhythm.prerequisite.title")}</strong>
                <p>{text("rhythm.prerequisite.body")}</p>
                <button
                  className="button button-secondary"
                  type="button"
                  disabled
                  onClick={onImport}
                >
                  {text("rhythm.library.import")}
                </button>
              </div>
            ) : snapshot.tracks.length === 0 ? (
              <div className="rhythm-empty-state">
                <strong>
                  {text(
                    narrationOnlyReady
                      ? "rhythm.narrationOnly.ready.title"
                      : "rhythm.library.empty.title",
                  )}
                </strong>
                <p>
                  {text(
                    narrationOnlyReady
                      ? "rhythm.narrationOnly.ready.body"
                      : "rhythm.library.empty.body",
                  )}
                </p>
                <button
                  className="button button-secondary"
                  type="button"
                  disabled={busy || authorityBlocked || planDirty}
                  onClick={onImport}
                >
                  {text("rhythm.library.import")}
                </button>
              </div>
            ) : (
              <ul className="rhythm-track-list">
                {snapshot.tracks.map((track) => {
                  const auditioning = auditioningTrackId === track.trackId;
                  const inPlan = snapshot.clips.some(
                    (clip) => clip.trackId === track.trackId,
                  );
                  return (
                    <li key={track.trackId}>
                      <div>
                        <strong>{track.originalFilename}</strong>
                        <small>
                          {formatText("rhythm.track.bpm", {
                            bpm: Math.round(track.bpm),
                          })}
                        </small>
                        <small>
                          {formatText("rhythm.track.loudness", {
                            lufs: track.integratedLoudnessLufs,
                          })}
                        </small>
                      </div>
                      <div className="rhythm-track-actions">
                        <button
                          className="rhythm-audition-button"
                          type="button"
                          aria-pressed={auditioning}
                          disabled={busy || authorityBlocked}
                          onClick={() => onAudition(track.trackId)}
                        >
                          <span aria-hidden="true">{auditioning ? "‖" : "▶"}</span>
                          {text(auditioning ? "rhythm.track.stop" : "rhythm.track.audition")}
                        </button>
                        {inPlan ? null : (
                          <button
                            className="button button-secondary"
                            type="button"
                            disabled={busy || authorityBlocked}
                            onClick={() => onAddTrack(track.trackId)}
                          >
                            {text("rhythm.track.add")}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>
          <main className="rhythm-editor">
            <section className="rhythm-timeline" aria-labelledby="rhythm-timeline-title">
              <header>
                <div>
                  <p className="eyebrow">{text("rhythm.timeline.eyebrow")}</p>
                  <h3 id="rhythm-timeline-title">{text("rhythm.timeline.title")}</h3>
                </div>
                {selectedTrack === null ? null : (
                  <span>{formatText("rhythm.track.bpm", { bpm: Math.round(selectedTrack.bpm) })}</span>
                )}
              </header>
              <div className="rhythm-layer-labels" aria-hidden="true">
                <span>{text("rhythm.timeline.waveform")}</span>
                <span>{text("rhythm.timeline.sections")}</span>
                <span>{text("rhythm.timeline.beats")}</span>
                <span>{text("rhythm.timeline.narration")}</span>
              </div>
              <div className="rhythm-layers">
                {snapshot?.clips.map((clip) => {
                  const track = trackForClip(snapshot, clip);
                  if (track === undefined) {
                    return null;
                  }
                  const timelineWaveform = rhythmTimelineWaveform(track, clip);
                  const timelineSections = rhythmTimelineSections(track, clip);
                  const timelineBeats = rhythmTimelineBeats(track, clip);
                  return (
                    <section
                      key={clip.id}
                      className={`rhythm-track-lane${clip.id === selectedClip?.id ? " is-selected" : ""}`}
                      data-track-lane={clip.id}
                      data-timeline-start-frame={clip.timelineStartFrame}
                      data-timeline-end-frame={clip.timelineEndFrame}
                      data-fade-in-frames={clip.fadeInFrames ?? 0}
                      data-fade-out-frames={clip.fadeOutFrames ?? 0}
                      aria-label={track.originalFilename}
                    >
                      <header className="rhythm-track-lane-header">
                        <button
                          type="button"
                          aria-pressed={clip.id === selectedClip?.id}
                          onClick={() => onSelectClip(clip.id)}
                        >
                          {track.originalFilename}
                        </button>
                        <span>
                          {formatText("rhythm.track.bpm", {
                            bpm: Math.round(track.bpm),
                          })}
                        </span>
                      </header>
                      <div className="rhythm-track-lane-canvas">
                        <div
                          className="rhythm-clip-window"
                          style={rangeStyle(
                            clip.timelineStartFrame,
                            clip.timelineEndFrame,
                            durationFrames,
                          )}
                          aria-hidden="true"
                        />
                        {(clip.fadeInFrames ?? 0) > 0 ? (
                          <i
                            className="rhythm-fade-region is-fade-in"
                            style={rangeStyle(
                              clip.timelineStartFrame,
                              Math.min(
                                clip.timelineEndFrame,
                                clip.timelineStartFrame + (clip.fadeInFrames ?? 0),
                              ),
                              durationFrames,
                            )}
                            title={text("rhythm.inspector.fadeIn")}
                          />
                        ) : null}
                        {(clip.fadeOutFrames ?? 0) > 0 ? (
                          <i
                            className="rhythm-fade-region is-fade-out"
                            style={rangeStyle(
                              Math.max(
                                clip.timelineStartFrame,
                                clip.timelineEndFrame - (clip.fadeOutFrames ?? 0),
                              ),
                              clip.timelineEndFrame,
                              durationFrames,
                            )}
                            title={text("rhythm.inspector.fadeOut")}
                          />
                        ) : null}
                        <div className="rhythm-waveform-layer" data-layer="waveform" aria-label={text("rhythm.timeline.waveform")}>
                          {timelineWaveform.map((point, index) => (
                            <i
                              key={`${point.startFrame}-${index}`}
                              data-amplitude={point.amplitude}
                              style={
                                {
                                  ...rangeStyle(
                                    point.startFrame,
                                    point.endFrame,
                                    durationFrames,
                                  ),
                                  "--rhythm-waveform-amplitude": point.amplitude,
                                } as CSSProperties
                              }
                            />
                          ))}
                        </div>
                        <div className="rhythm-section-layer" data-layer="sections" aria-label={text("rhythm.timeline.sections")}>
                          {sampleRhythmItems(
                            timelineSections,
                            maximumVisibleRhythmSections,
                          ).map((section, index) => {
                            const energyBand = bgmEnergyBandFor(section.energy);
                            const energyLabel =
                              section.label === text("rhythm.energy.stable")
                                ? section.label
                                : text(BGM_ENERGY_BAND_LABEL_COPY_KEYS[energyBand]);
                            const energyPercent = Math.round(section.energy * 100);
                            return (
                              <span
                                key={`${section.endFrame}-${index}`}
                                data-energy={section.energy}
                                data-energy-level={energyBand}
                                aria-label={formatText(
                                  "rhythm.timeline.sectionAccessibleLabel",
                                  {
                                    label: energyLabel,
                                    energy: energyPercent,
                                  },
                                )}
                                style={
                                  {
                                    ...rangeStyle(
                                      section.startFrame,
                                      section.endFrame,
                                      durationFrames,
                                    ),
                                    "--rhythm-section-energy": section.energy,
                                  } as CSSProperties
                                }
                              >
                                {formatText("rhythm.timeline.sectionLabel", {
                                  label: energyLabel,
                                  energy: energyPercent,
                                })}
                              </span>
                            );
                          })}
                        </div>
                        <div className="rhythm-beat-layer" data-layer="beats" aria-label={text("rhythm.timeline.beats")}>
                          {sampleRhythmItems(
                            timelineBeats,
                            maximumVisibleRhythmBeatMarkers,
                          ).map((beat, index) => (
                            <i
                              key={`${beat.frame}-${index}`}
                              data-beat-frame={beat.frame}
                              className={beat.kind === "downbeat" ? "is-downbeat" : undefined}
                              style={pointStyle(beat.frame, durationFrames)}
                              title={text(
                                beat.kind === "downbeat"
                                  ? "rhythm.timeline.downbeat"
                                  : "rhythm.timeline.beat",
                              )}
                            />
                          ))}
                        </div>
                      </div>
                    </section>
                  );
                })}
                <div className="rhythm-narration-lane">
                  <strong>{text("rhythm.timeline.narration")}</strong>
                  <div className="rhythm-narration-canvas">
                    <div className="rhythm-narration-layer" data-layer="narration" aria-label={text("rhythm.timeline.narration")}>
                      {sampleRhythmItems(
                        narrationSegments,
                        maximumVisibleRhythmNarrationSegments,
                      ).map((segment) => (
                        <span
                          key={segment.id}
                          style={rangeStyle(segment.startFrame, segment.endFrame, durationFrames)}
                          title={segment.spokenText}
                        >
                          {segment.spokenText}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </section>
            <section className="rhythm-clips" aria-labelledby="rhythm-clips-title">
              <header>
                <div>
                  <p className="eyebrow">{text("rhythm.clips.eyebrow")}</p>
                  <h3 id="rhythm-clips-title">{text("rhythm.clips.title")}</h3>
                </div>
              </header>
              {snapshot?.roughMix === null || snapshot?.roughMix === undefined ? null : (
                <div className="rhythm-rough-mix">
                  <div>
                    <strong>{text("rhythm.roughMix.title")}</strong>
                    <small>
                      {formatText("rhythm.roughMix.meta", {
                        duration: formatRhythmDuration(snapshot.roughMix.durationFrames),
                        lufs: snapshot.roughMix.integratedLoudnessLufs,
                      })}
                    </small>
                  </div>
                  <button
                    className="rhythm-audition-button"
                    type="button"
                    aria-pressed={auditioningRoughMix}
                    disabled={busy || authorityBlocked}
                    onClick={onAuditionRoughMix}
                  >
                    <span aria-hidden="true">
                      {auditioningRoughMix ? "‖" : "▶"}
                    </span>
                    {text(
                      auditioningRoughMix
                        ? "rhythm.roughMix.stop"
                        : "rhythm.roughMix.audition",
                    )}
                  </button>
                </div>
              )}
              {snapshot === null || snapshot.clips.length === 0 ? (
                <p className="rhythm-clips-empty">{text("rhythm.clips.empty")}</p>
              ) : (
                <ol className="rhythm-clip-list">
                  {snapshot.clips.map((clip, index) => {
                    const track = trackForClip(snapshot, clip);
                    if (track === undefined) {
                      return null;
                    }
                    const selected = clip.id === selectedClip?.id;
                    return (
                      <li key={clip.id} className={selected ? "is-selected" : undefined}>
                        <button
                          className="rhythm-clip-select"
                          type="button"
                          aria-pressed={selected}
                          aria-label={formatText("rhythm.clip.itemLabel", {
                            index: index + 1,
                            name: track.originalFilename,
                          })}
                          disabled={busy}
                          onClick={() => onSelectClip(clip.id)}
                        >
                          <span>{formatText("rhythm.clip.order", { index: index + 1 })}</span>
                          <strong>{track.originalFilename}</strong>
                        </button>
                        <div className="rhythm-clip-actions">
                          <button type="button" disabled={busy || authorityBlocked || index === 0} onClick={() => onMoveClip(clip.id, "earlier")}>
                            {text("rhythm.clip.moveEarlier")}
                          </button>
                          <button type="button" disabled={busy || authorityBlocked || index === snapshot.clips.length - 1} onClick={() => onMoveClip(clip.id, "later")}>
                            {text("rhythm.clip.moveLater")}
                          </button>
                          <button type="button" disabled={busy || authorityBlocked} onClick={() => onRemoveClip(clip.id)}>
                            {text("rhythm.clip.remove")}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          </main>
          {showInspector ? (
            <aside className="rhythm-inline-inspector">
              <RhythmInspector
                snapshot={snapshot}
                selectedClipId={selectedClip?.id ?? null}
                timelineDurationFrames={timelineDurationFrames}
                disabled={busy}
                problemCode={problemCode}
                onChangeClip={onChangeClip}
                onChangeDucking={onChangeDucking}
                onChangeSnapTolerance={onChangeSnapTolerance}
              />
            </aside>
          ) : null}
        </div>
      )}
    </section>
  );
}

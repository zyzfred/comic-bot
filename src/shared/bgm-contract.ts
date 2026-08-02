import Ajv2020 from "ajv/dist/2020.js";

import beatMapSchema from "../../docs/schemas/beat-map.schema.json";
import {
  MAXIMUM_BGM_BEATS_PER_TRACK,
  MAXIMUM_BGM_CLIP_ID_LENGTH,
  MAXIMUM_BGM_CLIPS,
  MAXIMUM_BGM_SECTIONS_PER_TRACK,
  MAXIMUM_BGM_TRACKS,
  MAXIMUM_BGM_WAVEFORM_POINTS,
  MINIMUM_BGM_WAVEFORM_POINTS,
} from "./bgm-constants";

export {
  bgmEnergyBandFor,
  BGM_ENERGY_BAND_LABEL_COPY_KEYS,
  BGM_FPS,
  DEFAULT_BGM_SNAP_TOLERANCE_FRAMES,
  MAXIMUM_BGM_BEATS_PER_TRACK,
  MAXIMUM_BGM_CLIP_ID_LENGTH,
  MAXIMUM_BGM_CLIPS,
  MAXIMUM_BGM_SECTIONS_PER_TRACK,
  MAXIMUM_BGM_SNAP_TOLERANCE_FRAMES,
  MAXIMUM_BGM_TRACKS,
  MAXIMUM_BGM_WAVEFORM_POINTS,
  MINIMUM_BGM_WAVEFORM_POINTS,
} from "./bgm-constants";
export type { BgmEnergyBand } from "./bgm-constants";

export type BgmMediaType = "audio/mpeg" | "audio/wav" | "audio/flac";

/**
 * A deterministic Beat Map derived from the locked Narration Master and its
 * Timeline. It deliberately has no BGM tracks, clips, or rendered mix.
 */
export const NARRATION_LED_BEAT_MAP_ANALYSIS_VERSION = "narration-led/v1";

export interface BgmBeat {
  frame: number;
  strength: number;
  kind: "beat" | "downbeat";
}

export interface BgmEnergySection {
  startFrame: number;
  endFrame: number;
  energy: number;
  label: string;
}

export interface BgmTrackAnalysis {
  durationFrames: number;
  sampleRateHz: number;
  channels: number;
  bpm: number;
  integratedLoudnessLufs: number;
  waveform: number[];
  beats: BgmBeat[];
  sections: BgmEnergySection[];
}

export interface BgmTrackDocument extends BgmTrackAnalysis {
  artifactId: string;
  originalFilename: string;
  relativePath: string;
  sha256: string;
  mediaType: BgmMediaType;
}

export interface BgmMixClip {
  id: string;
  artifactId: string;
  timelineStartFrame: number;
  timelineEndFrame: number;
  sourceStartFrame: number;
  sourceEndFrame: number;
  gainDb: number;
  loop: boolean;
  fadeInFrames?: number;
  fadeOutFrames?: number;
}

export interface BgmBeatMapDocument {
  schemaVersion: 1;
  episodeId: string;
  fps: 30;
  timelineSha256: string;
  narrationMasterSha256: string;
  analysisVersion: string;
  tracks: BgmTrackDocument[];
  mixPlan: {
    snapToleranceFrames: number;
    ducking: {
      enabled: true;
      targetGainDb: number;
      attackFrames: number;
      releaseFrames: number;
    };
    clips: BgmMixClip[];
  };
}

export interface BgmRoughMixOutput {
  audioFile: {
    path: string;
    sha256: string;
    byteLength: number;
  };
  mediaType: "audio/wav";
  durationFrames: number;
  sampleRateHz: number;
  channels: number;
  integratedLoudnessLufs: number;
}

export interface EpisodeBgmWorkspaceSnapshot {
  projectRevision: string;
  timelineRevision: number;
  episodeId: string;
  status: "empty" | "selected" | "ready";
  fps: 30;
  snapToleranceFrames: number;
  ducking: BgmBeatMapDocument["mixPlan"]["ducking"];
  tracks: Array<
    Omit<BgmTrackDocument, "relativePath" | "sha256"> & {
      sha256: string;
    }
  >;
  clips: BgmMixClip[];
  roughMix: null | {
    sha256: string;
    mediaType: "audio/wav";
    durationFrames: number;
    sampleRateHz: number;
    channels: number;
    integratedLoudnessLufs: number;
  };
  problem: null | { code: string; retryable: boolean };
}

export class BgmContractProblem extends Error {
  constructor(
    readonly code:
      | "bgm.analysis_invalid"
      | "bgm.beat_map_invalid"
      | "bgm.rough_mix_invalid",
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = "BgmContractProblem";
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateBeatMap = ajv.compile<BgmBeatMapDocument>(beatMapSchema);

export function assertBgmTrackAnalysis(value: unknown): BgmTrackAnalysis {
  if (!isRecord(value)) {
    throw new BgmContractProblem("bgm.analysis_invalid");
  }
  const candidate: BgmTrackAnalysis = value as unknown as BgmTrackAnalysis;
  if (
    !hasExactKeys(candidate, [
      "beats",
      "bpm",
      "channels",
      "durationFrames",
      "integratedLoudnessLufs",
      "sampleRateHz",
      "sections",
      "waveform",
    ]) ||
    !isSafePositiveInteger(candidate.durationFrames) ||
    !isSafeIntegerInRange(candidate.sampleRateHz, 8_000, 192_000) ||
    !isSafeIntegerInRange(candidate.channels, 1, 8) ||
    !isFiniteInRange(candidate.bpm, Number.MIN_VALUE, 1_000) ||
    !isFiniteInRange(candidate.integratedLoudnessLufs, -70, 0) ||
    !Array.isArray(candidate.beats) ||
    !Array.isArray(candidate.sections) ||
    !waveformIsValid(candidate.waveform) ||
    candidate.beats.length === 0 ||
    candidate.beats.length > MAXIMUM_BGM_BEATS_PER_TRACK ||
    candidate.sections.length === 0 ||
    candidate.sections.length > MAXIMUM_BGM_SECTIONS_PER_TRACK ||
    !orderedBeatsAreValid(candidate.beats, candidate.durationFrames) ||
    !orderedSectionsAreValid(candidate.sections, candidate.durationFrames)
  ) {
    throw new BgmContractProblem("bgm.analysis_invalid");
  }
  return cloneAnalysis(candidate);
}

export function assertBgmBeatMapDocument(
  value: unknown,
  episodeDurationFrames?: number,
): BgmBeatMapDocument {
  if (!validateBeatMap(value)) {
    throw new BgmContractProblem(
      "bgm.beat_map_invalid",
      (validateBeatMap.errors ?? []).map(
        ({ instancePath, keyword }) => `${instancePath || "/"}:${keyword}`,
      ),
    );
  }
  if (
    value.tracks.length > MAXIMUM_BGM_TRACKS ||
    value.mixPlan.clips.length > MAXIMUM_BGM_CLIPS
  ) {
    throw new BgmContractProblem("bgm.beat_map_invalid");
  }
  const artifactIds = new Set<string>();
  const trackPathIds = new Set<string>();
  for (const track of value.tracks) {
    const extension = bgmExtensionForMediaType(track.mediaType);
    if (
      artifactIds.has(track.artifactId) ||
      trackPathIds.has(track.relativePath) ||
      track.artifactId !== `artifact_bgm_${track.sha256}` ||
      track.relativePath !==
        `episodes/${value.episodeId}/bgm/assets/${track.artifactId}.${extension}` ||
      track.beats.length === 0 ||
      track.beats.length > MAXIMUM_BGM_BEATS_PER_TRACK ||
      track.sections.length === 0 ||
      track.sections.length > MAXIMUM_BGM_SECTIONS_PER_TRACK ||
      !waveformIsValid(track.waveform) ||
      !orderedBeatsAreValid(track.beats, track.durationFrames) ||
      !orderedSectionsAreValid(track.sections, track.durationFrames) ||
      track.sections.at(-1)?.endFrame !== track.durationFrames
    ) {
      throw new BgmContractProblem("bgm.beat_map_invalid");
    }
    artifactIds.add(track.artifactId);
    trackPathIds.add(track.relativePath);
  }
  const clipIds = new Set<string>();
  for (const clip of value.mixPlan.clips) {
    const track = value.tracks.find(
      ({ artifactId }) => artifactId === clip.artifactId,
    );
    if (
      clipIds.has(clip.id) ||
      clip.id.length > MAXIMUM_BGM_CLIP_ID_LENGTH ||
      !/^bgm_clip_[A-Za-z0-9_-]+$/u.test(clip.id) ||
      track === undefined ||
      clip.timelineEndFrame <= clip.timelineStartFrame ||
      clip.sourceEndFrame <= clip.sourceStartFrame ||
      clip.sourceEndFrame > track.durationFrames ||
      (!clip.loop &&
        clip.timelineEndFrame - clip.timelineStartFrame >
          clip.sourceEndFrame - clip.sourceStartFrame) ||
      (episodeDurationFrames !== undefined &&
        clip.timelineEndFrame > episodeDurationFrames) ||
      (clip.fadeInFrames !== undefined &&
        clip.fadeInFrames > clip.timelineEndFrame - clip.timelineStartFrame) ||
      (clip.fadeOutFrames !== undefined &&
        clip.fadeOutFrames > clip.timelineEndFrame - clip.timelineStartFrame)
    ) {
      throw new BgmContractProblem("bgm.beat_map_invalid");
    }
    clipIds.add(clip.id);
  }
  return structuredClone(value);
}

export function isNarrationLedBeatMap(
  value: Pick<BgmBeatMapDocument, "analysisVersion" | "tracks" | "mixPlan">,
): boolean {
  return (
    value.analysisVersion === NARRATION_LED_BEAT_MAP_ANALYSIS_VERSION &&
    value.tracks.length === 0 &&
    value.mixPlan.clips.length === 0
  );
}

function bgmExtensionForMediaType(
  mediaType: BgmMediaType,
): "mp3" | "wav" | "flac" {
  switch (mediaType) {
    case "audio/mpeg":
      return "mp3";
    case "audio/wav":
      return "wav";
    case "audio/flac":
      return "flac";
  }
}

export function assertBgmRoughMixArtifact(
  value: unknown,
  expectedDurationFrames: number,
  expectedOutputPath: string,
): BgmRoughMixOutput {
  if (!isRecord(value)) {
    throw new BgmContractProblem("bgm.rough_mix_invalid");
  }
  const candidate = value as unknown as BgmRoughMixOutput;
  if (
    !hasExactKeys(candidate, [
      "audioFile",
      "channels",
      "durationFrames",
      "integratedLoudnessLufs",
      "mediaType",
      "sampleRateHz",
    ]) ||
    !isRecord(candidate.audioFile) ||
    !hasExactKeys(candidate.audioFile, ["byteLength", "path", "sha256"]) ||
    candidate.audioFile.path !== expectedOutputPath ||
    !/^[a-f0-9]{64}$/u.test(candidate.audioFile.sha256) ||
    !isSafeIntegerInRange(
      candidate.audioFile.byteLength,
      1,
      512 * 1024 * 1024,
    ) ||
    candidate.mediaType !== "audio/wav" ||
    candidate.durationFrames !== expectedDurationFrames ||
    candidate.sampleRateHz !== 48_000 ||
    candidate.channels !== 2 ||
    !isFiniteInRange(candidate.integratedLoudnessLufs, -70, 0)
  ) {
    throw new BgmContractProblem("bgm.rough_mix_invalid");
  }
  return structuredClone(candidate);
}

function cloneAnalysis(value: BgmTrackAnalysis): BgmTrackAnalysis {
  return {
    ...value,
    waveform: value.waveform.slice(),
    beats: value.beats.map((beat) => ({ ...beat })),
    sections: value.sections.map((section) => ({ ...section })),
  };
}

function waveformIsValid(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length >= MINIMUM_BGM_WAVEFORM_POINTS &&
    value.length <= MAXIMUM_BGM_WAVEFORM_POINTS &&
    value.every((amplitude) => isFiniteInRange(amplitude, 0, 1))
  );
}

function orderedBeatsAreValid(
  beats: readonly BgmBeat[],
  durationFrames: number,
): boolean {
  let previousFrame = -1;
  return beats.every((beat) => {
    const valid =
      isRecord(beat) &&
      hasExactKeys(beat, ["frame", "kind", "strength"]) &&
      Number.isSafeInteger(beat.frame) &&
      beat.frame >= 0 &&
      beat.frame < durationFrames &&
      beat.frame > previousFrame &&
      isFiniteInRange(beat.strength, 0, 1) &&
      (beat.kind === "beat" || beat.kind === "downbeat");
    previousFrame = beat.frame;
    return valid;
  });
}

function orderedSectionsAreValid(
  sections: readonly BgmEnergySection[],
  durationFrames: number,
): boolean {
  let previousEnd = 0;
  return sections.every((section, index) => {
    const valid =
      isRecord(section) &&
      hasExactKeys(section, ["endFrame", "energy", "label", "startFrame"]) &&
      Number.isSafeInteger(section.startFrame) &&
      Number.isSafeInteger(section.endFrame) &&
      section.startFrame === (index === 0 ? 0 : previousEnd) &&
      section.endFrame > section.startFrame &&
      section.endFrame <= durationFrames &&
      isFiniteInRange(section.energy, 0, 1) &&
      typeof section.label === "string" &&
      section.label.length > 0 &&
      section.label.length <= 80;
    previousEnd = section.endFrame;
    return valid;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: object,
  keys: readonly string[],
): boolean {
  return Object.keys(value).sort().join("\u0000") ===
    [...keys].sort().join("\u0000");
}

function isSafePositiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function isSafeIntegerInRange(
  value: unknown,
  minimum: number,
  maximum: number,
): value is number {
  return (
    Number.isSafeInteger(value) &&
    (value as number) >= minimum &&
    (value as number) <= maximum
  );
}

function isFiniteInRange(
  value: unknown,
  minimum: number,
  maximum: number,
): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= minimum &&
    value <= maximum
  );
}

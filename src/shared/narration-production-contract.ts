import type {
  NarrationPausesSeconds,
  NarrationPronunciationEntry,
  NarrationTimingSegment,
} from "./narration-contract";
import { isNarrationPronunciationDictionary } from "./narration-contract";
import type { NarrationMasterDocument } from "./narration-contract";
import type { ManualPaddingGap } from "./narration-policy";

export interface NarrationVoiceCatalogItem {
  id: string;
  name: string;
  gender: "male" | "female" | null;
  origin: "system" | "cloned";
}

export interface NarrationVoiceCatalogSnapshot {
  voices: NarrationVoiceCatalogItem[];
}

export interface NarrationVoicePreviewReference {
  voiceId: string;
  relativePath: string;
  sha256: string;
  byteLength: number;
  mediaType: "audio/mpeg";
  durationMilliseconds: number;
  sampleRateHz: number;
  channels: 1 | 2;
}

export interface NarrationProductionSettings {
  provider: "minimax";
  model: string;
  voice: {
    id: string;
    gender: "male" | "female";
  };
  preferredCharactersPerMinute: number;
  charactersPerMinute: number;
  pausesSeconds: NarrationPausesSeconds;
  pronunciationDictionary?: readonly NarrationPronunciationEntry[];
  audio: {
    format: "mp3" | "wav" | "flac";
    mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
    sampleRateHz: number;
    bitrateBitsPerSecond: number;
    channels: 1 | 2;
  };
}

export interface NarrationDraftReference {
  durationFrames: number;
  audio: {
    path: string;
    sha256: string;
  };
  timestamps: {
    path: string;
    sha256: string;
  };
}

export interface NarrationDraftReviewProjection {
  generationId: string;
  durationFrames: number;
  speedRatio?: number;
  mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
  timingSegments: NarrationTimingSegment[];
}

export interface NarrationDraftRetimeReference {
  sourceGenerationId: string;
  sourceDraft: NarrationDraftReference;
  speedRatio: number;
}

export interface NarrationGenerationCheckpoint {
  schemaVersion: 1;
  generationId: string;
  phase: "submitting" | "polling" | "downloading" | "downloaded";
  sourceSha256: string;
  analysisSha256: string;
  spokenTextSha256: string;
  configurationSha256: string;
  providerTaskId?: string;
  providerFileId?: string;
  settings: NarrationProductionSettings;
  draft?: NarrationDraftReference;
  retime?: NarrationDraftRetimeReference;
}

export type NarrationPreTaskRecoveryProblemCode =
  | "narration.configuration_unavailable"
  | "narration.credentials_rejected"
  | "narration.credentials_unavailable"
  | "narration.provider_rejected";

export function isNarrationPreTaskRecoveryProblem(
  code: string | undefined,
): code is NarrationPreTaskRecoveryProblemCode {
  return (
    code === "narration.configuration_unavailable" ||
    code === "narration.credentials_rejected" ||
    code === "narration.credentials_unavailable" ||
    code === "narration.provider_rejected"
  );
}

export function canRestartNarrationBeforeProviderTask(
  problemCode: string | undefined,
  checkpoint: NarrationGenerationCheckpoint | null | undefined,
  nextConfigurationSha256?: string,
): boolean {
  if (
    !isNarrationPreTaskRecoveryProblem(problemCode) ||
    !isNarrationSubmittingCheckpointWithoutProviderTask(checkpoint)
  ) {
    return false;
  }
  return (
    problemCode !== "narration.provider_rejected" ||
    (nextConfigurationSha256 !== undefined &&
      nextConfigurationSha256 !== checkpoint.configurationSha256)
  );
}

export function isNarrationPreTaskConfigurationCorrectionAllowed(
  problemCode: string | undefined,
  checkpoint: NarrationGenerationCheckpoint | null | undefined,
): boolean {
  return (
    problemCode === "narration.provider_rejected" &&
    isNarrationSubmittingCheckpointWithoutProviderTask(checkpoint)
  );
}

/**
 * A completed provider task can be recovered without making a new paid
 * submission only while its exact output file and the original narration
 * configuration are still recorded. Provider identifiers never leave the
 * production domain; callers receive only this capability projection.
 */
export function canRetryExistingNarrationDownload(
  checkpoint: NarrationGenerationCheckpoint | null | undefined,
  nextConfigurationSha256?: string,
): boolean {
  return (
    checkpoint?.phase === "downloading" &&
    checkpoint.providerTaskId !== undefined &&
    checkpoint.providerFileId !== undefined &&
    nextConfigurationSha256 !== undefined &&
    nextConfigurationSha256 === checkpoint.configurationSha256
  );
}

function isNarrationSubmittingCheckpointWithoutProviderTask(
  checkpoint: NarrationGenerationCheckpoint | null | undefined,
): checkpoint is NarrationGenerationCheckpoint {
  return (
    checkpoint?.phase === "submitting" &&
    checkpoint.providerTaskId === undefined &&
    checkpoint.providerFileId === undefined
  );
}

export type SourceNarrationStatus =
  | "not_ready"
  | "ready"
  | "submitting"
  | "processing"
  | "downloading"
  | "ready_to_lock"
  | "locked"
  | "failed"
  | "cancelled"
  | "stale";

export interface SourceNarrationSnapshot {
  sourceId: string;
  status: SourceNarrationStatus;
  generationId?: string;
  /**
   * A fail-closed recovery capability projection. It is true only when the
   * failed local setup happened before any provider task was recorded.
   * Provider identifiers themselves never cross this boundary.
   */
  preTaskResubmissionAllowed: boolean;
  /**
   * A fail-closed projection for a provider rejection that occurred before any
   * provider task was recorded. The renderer must still prove that the local
   * narration settings have changed before it exposes resubmission.
   */
  preTaskConfigurationCorrectionAllowed: boolean;
  /**
   * A fail-closed recovery capability projection. It is true only when a
   * recorded provider output can be downloaded again with unchanged settings.
   * Provider identifiers themselves never cross this boundary.
   */
  existingDownloadRetryAllowed: boolean;
  draftReview: NarrationDraftReviewProjection | null;
  pronunciationDictionary: NarrationPronunciationEntry[];
  settings: NarrationProductionSettings;
  estimatedDurationSeconds: number;
  usedFallback: boolean;
  manualPaddingGap: ManualPaddingGap | null;
  master: NarrationMasterDocument | null;
  problem: { code: string; retryable: boolean } | null;
  preview: {
    status: "idle" | "generating" | "ready" | "failed";
    settings?: NarrationProductionSettings;
    mediaType?: string;
    durationMilliseconds?: number;
    problem?: { code: string; retryable: boolean };
  };
}

export class NarrationCheckpointProblem extends Error {
  constructor(readonly code = "narration.checkpoint_invalid") {
    super(code);
    this.name = "NarrationCheckpointProblem";
  }
}

export class NarrationDraftReviewProblem extends Error {
  constructor(readonly code = "narration.draft_review_invalid") {
    super(code);
    this.name = "NarrationDraftReviewProblem";
  }
}

const baseCheckpointKeys = [
  "analysisSha256",
  "configurationSha256",
  "generationId",
  "phase",
  "schemaVersion",
  "settings",
  "sourceSha256",
  "spokenTextSha256",
] as const;

export function assertNarrationGenerationCheckpoint(
  value: unknown,
): NarrationGenerationCheckpoint {
  if (!isRecord(value)) {
    throw invalidCheckpoint();
  }
  const optionalKeys = [
    "draft",
    "providerFileId",
    "providerTaskId",
    "retime",
  ];
  if (
    !hasExactKeys(value, [...baseCheckpointKeys, ...optionalKeys], true) ||
    value.schemaVersion !== 1 ||
    !isGenerationId(value.generationId) ||
    !isPhase(value.phase) ||
    !isSha256(value.sourceSha256) ||
    !isSha256(value.analysisSha256) ||
    !isSha256(value.spokenTextSha256) ||
    !isSha256(value.configurationSha256) ||
    !isNarrationProductionSettings(value.settings) ||
    (value.providerTaskId !== undefined &&
      !isProviderIdentifier(value.providerTaskId)) ||
    (value.providerFileId !== undefined &&
      !isProviderIdentifier(value.providerFileId)) ||
    (value.draft !== undefined &&
      !isDraftReference(
        value.draft,
        value.generationId,
        value.settings.audio.format,
      )) ||
    (value.retime !== undefined &&
      !isDraftRetimeReference(
        value.retime,
        value.generationId,
        value.settings.audio.format,
      ))
  ) {
    throw invalidCheckpoint();
  }

  if (
    (value.retime !== undefined && value.phase !== "downloaded") ||
    (value.phase === "submitting" &&
      (value.providerTaskId !== undefined ||
        value.providerFileId !== undefined ||
        value.draft !== undefined)) ||
    (value.phase === "polling" &&
      (value.providerTaskId === undefined || value.draft !== undefined)) ||
    (value.phase === "downloading" &&
      (value.providerTaskId === undefined ||
        value.providerFileId === undefined ||
        value.draft !== undefined)) ||
    (value.phase === "downloaded" &&
      (value.providerTaskId === undefined ||
        value.providerFileId === undefined ||
        value.draft === undefined))
  ) {
    throw invalidCheckpoint();
  }

  return value as unknown as NarrationGenerationCheckpoint;
}

function isDraftRetimeReference(
  value: unknown,
  generationId: unknown,
  format: NarrationProductionSettings["audio"]["format"],
): value is NarrationDraftRetimeReference {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["sourceDraft", "sourceGenerationId", "speedRatio"]) &&
    isGenerationId(value.sourceGenerationId) &&
    value.sourceGenerationId !== generationId &&
    isDraftReference(value.sourceDraft, value.sourceGenerationId, format) &&
    isFiniteRange(value.speedRatio, 0.75, 1.25)
  );
}

export function assertNarrationDraftReviewProjection(
  value: unknown,
): NarrationDraftReviewProjection {
  const draftReviewKeys = [
    "durationFrames",
    "generationId",
    "mediaType",
    "speedRatio",
    "timingSegments",
  ];
  const requiredDraftReviewKeys = draftReviewKeys.filter(
    (key) => key !== "speedRatio",
  );
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => !draftReviewKeys.includes(key)) ||
    requiredDraftReviewKeys.some((key) => !Object.hasOwn(value, key)) ||
    !isGenerationId(value.generationId) ||
    !Number.isSafeInteger(value.durationFrames) ||
    (value.durationFrames as number) <= 0 ||
    !["audio/mpeg", "audio/wav", "audio/flac"].includes(
      value.mediaType as NarrationDraftReviewProjection["mediaType"],
    ) ||
    (value.speedRatio !== undefined &&
      !isFiniteRange(value.speedRatio, 0.75, 1.25)) ||
    !Array.isArray(value.timingSegments) ||
    !value.timingSegments.every(isNarrationTimingSegment)
  ) {
    throw new NarrationDraftReviewProblem();
  }

  const projection = value as unknown as NarrationDraftReviewProjection;
  if (!hasValidDraftReviewTiming(projection)) {
    throw new NarrationDraftReviewProblem();
  }

  return projection;
}

function hasValidDraftReviewTiming(
  projection: NarrationDraftReviewProjection,
): boolean {
  if (
    projection.timingSegments.length < 1 ||
    projection.timingSegments.length > 50_000
  ) {
    return false;
  }

  let previousEndFrame = 0;
  const timingIds = new Set<string>();
  for (const segment of projection.timingSegments) {
    if (
      timingIds.has(segment.id) ||
      segment.startFrame < previousEndFrame ||
      segment.endFrame <= segment.startFrame ||
      segment.endFrame > projection.durationFrames
    ) {
      return false;
    }
    timingIds.add(segment.id);
    previousEndFrame = segment.endFrame;
  }
  return true;
}

function isNarrationTimingSegment(
  value: unknown,
): value is NarrationTimingSegment {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["endFrame", "id", "startFrame", "text"]) &&
    typeof value.id === "string" &&
    /^narration_timing_[A-Za-z0-9_-]{1,128}$/u.test(value.id) &&
    typeof value.text === "string" &&
    value.text.length > 0 &&
    value.text.length <= 20_000 &&
    Number.isSafeInteger(value.startFrame) &&
    (value.startFrame as number) >= 0 &&
    Number.isSafeInteger(value.endFrame) &&
    (value.endFrame as number) >= 1
  );
}

function isNarrationProductionSettings(
  value: unknown,
): value is NarrationProductionSettings {
  const baseKeys = [
    "audio",
    "charactersPerMinute",
    "model",
    "pausesSeconds",
    "preferredCharactersPerMinute",
    "provider",
    "voice",
  ];
  if (
    !isRecord(value) ||
    (!hasExactKeys(value, baseKeys) &&
      !hasExactKeys(value, [...baseKeys, "pronunciationDictionary"])) ||
    value.provider !== "minimax" ||
    !isPortableText(value.model, 128) ||
    !Number.isSafeInteger(value.preferredCharactersPerMinute) ||
    (value.preferredCharactersPerMinute as number) < 300 ||
    (value.preferredCharactersPerMinute as number) > 500 ||
    !Number.isSafeInteger(value.charactersPerMinute) ||
    (value.charactersPerMinute as number) < 300 ||
    (value.charactersPerMinute as number) > 500 ||
    !isRecord(value.voice) ||
    !hasExactKeys(value.voice, ["gender", "id"]) ||
    !isPortableText(value.voice.id, 128) ||
    (value.voice.gender !== "male" && value.voice.gender !== "female") ||
    !isPauses(value.pausesSeconds) ||
    (value.pronunciationDictionary !== undefined &&
      !isNarrationPronunciationDictionary(value.pronunciationDictionary)) ||
    !isAudioSettings(value.audio)
  ) {
    return false;
  }
  return true;
}

function isPauses(value: unknown): value is NarrationPausesSeconds {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["interSentence", "intraSentence", "paragraph"]) &&
    isFiniteRange(value.intraSentence, 0, 3) &&
    isFiniteRange(value.interSentence, 0, 3) &&
    isFiniteRange(value.paragraph, 0, 5)
  );
}

function isAudioSettings(
  value: unknown,
): value is NarrationProductionSettings["audio"] {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "bitrateBitsPerSecond",
      "channels",
      "format",
      "mediaType",
      "sampleRateHz",
    ]) ||
    !Number.isSafeInteger(value.sampleRateHz) ||
    (value.sampleRateHz as number) < 8_000 ||
    (value.sampleRateHz as number) > 192_000 ||
    !Number.isSafeInteger(value.bitrateBitsPerSecond) ||
    (value.bitrateBitsPerSecond as number) <= 0 ||
    (value.channels !== 1 && value.channels !== 2)
  ) {
    return false;
  }
  return (
    (value.format === "mp3" && value.mediaType === "audio/mpeg") ||
    (value.format === "wav" && value.mediaType === "audio/wav") ||
    (value.format === "flac" && value.mediaType === "audio/flac")
  );
}

function isDraftReference(
  value: unknown,
  generationId: unknown,
  format: NarrationProductionSettings["audio"]["format"],
): value is NarrationDraftReference {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["audio", "durationFrames", "timestamps"]) ||
    !Number.isSafeInteger(value.durationFrames) ||
    (value.durationFrames as number) <= 0 ||
    !isArtifactReference(value.audio) ||
    !isArtifactReference(value.timestamps) ||
    typeof generationId !== "string"
  ) {
    return false;
  }
  return (
    value.audio.path ===
      `sources/narration/${generationId}.audio.${format}` &&
    value.timestamps.path ===
      `sources/narration/${generationId}.timestamps.json`
  );
}

function isArtifactReference(
  value: unknown,
): value is { path: string; sha256: string } {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["path", "sha256"]) &&
    typeof value.path === "string" &&
    isSha256(value.sha256)
  );
}

function isPhase(
  value: unknown,
): value is NarrationGenerationCheckpoint["phase"] {
  return ["submitting", "polling", "downloading", "downloaded"].includes(
    value as NarrationGenerationCheckpoint["phase"],
  );
}

function isGenerationId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^narration_generation_[A-Za-z0-9_-]{1,128}$/u.test(value)
  );
}

function isProviderIdentifier(value: unknown): value is string {
  return isPortableText(value, 256);
}

function isPortableText(value: unknown, maximumLength: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximumLength &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function isFiniteRange(value: unknown, minimum: number, maximum: number): boolean {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= minimum &&
    value <= maximum
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  optional = false,
): boolean {
  const allowed = new Set(keys);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    return false;
  }
  return optional
    ? baseCheckpointKeys.every((key) => Object.hasOwn(value, key))
    : keys.every((key) => Object.hasOwn(value, key));
}

function invalidCheckpoint(): NarrationCheckpointProblem {
  return new NarrationCheckpointProblem();
}

import type {
  NarrationPausesSeconds,
  NarrationPronunciationEntry,
} from "../shared/narration-contract";
import { isNarrationPronunciationDictionary } from "../shared/narration-contract";
import type { NarrationVoiceCatalogItem } from "../shared/narration-production-contract";

export type { NarrationVoiceCatalogItem } from "../shared/narration-production-contract";

export type NarrationAudioFormat = "mp3" | "wav" | "flac";
export type NarrationAudioMediaType =
  | "audio/mpeg"
  | "audio/wav"
  | "audio/flac";

export interface NarrationSynthesisRequest {
  text: string;
  model: string;
  voiceId: string;
  language: "zh-CN";
  charactersPerMinute: number;
  pausesSeconds: NarrationPausesSeconds;
  pronunciationDictionary?: readonly NarrationPronunciationEntry[];
  audio: {
    format: NarrationAudioFormat;
    sampleRateHz: number;
    bitrateBitsPerSecond: number;
    channels: 1 | 2;
  };
}

export interface NarrationTaskSubmission {
  taskId: string;
}

export type NarrationTaskStatus =
  | {
      taskId: string;
      status: "processing";
    }
  | {
      taskId: string;
      status: "succeeded";
      fileId: string;
    }
  | {
      taskId: string;
      status: "failed" | "expired";
      retryable: boolean;
    };

export interface NarrationSentenceTiming {
  id: string;
  text: string;
  startMilliseconds: number;
  endMilliseconds: number;
}

export interface NarrationDownloadedArtifact {
  audioBytes: Uint8Array;
  mediaType: NarrationAudioMediaType;
  durationMilliseconds: number;
  sampleRateHz: number;
  channels: 1 | 2;
  sentenceTimings: readonly NarrationSentenceTiming[];
}

export const maximumNarrationTransportAudioBytes = 64 * 1024 * 1024;

export interface NarrationStagedAudioFile {
  token: string;
  path: string;
  sha256: string;
  byteLength: number;
}

export interface NarrationStagedDownloadedArtifact {
  audioFile: NarrationStagedAudioFile;
  mediaType: NarrationAudioMediaType;
  durationMilliseconds: number;
  sampleRateHz: number;
  channels: 1 | 2;
  sentenceTimings: readonly NarrationSentenceTiming[];
}

export interface NarrationOperationOptions {
  signal?: AbortSignal;
}

export interface NarrationVoiceCatalogAdapter {
  listVoices(
    options?: NarrationOperationOptions
  ): Promise<readonly NarrationVoiceCatalogItem[]>;
}

export function validateNarrationVoiceCatalog(
  value: unknown
): NarrationVoiceCatalogItem[] {
  if (!Array.isArray(value) || value.length > 2_000) {
    throw new NarrationAdapterProblem(
      "narration.provider_result_invalid",
      false
    );
  }
  const ids = new Set<string>();
  return value.map((candidate) => {
    if (
      !isRecord(candidate) ||
      !isVoiceCatalogText(candidate.id, 256) ||
      !isVoiceCatalogText(candidate.name, 160) ||
      (candidate.gender !== "male" &&
        candidate.gender !== "female" &&
        candidate.gender !== null) ||
      (candidate.origin !== "system" && candidate.origin !== "cloned") ||
      ids.has(candidate.id)
    ) {
      throw new NarrationAdapterProblem(
        "narration.provider_result_invalid",
        false
      );
    }
    ids.add(candidate.id);
    return {
      id: candidate.id,
      name: candidate.name,
      gender: candidate.gender,
      origin: candidate.origin
    };
  });
}

export function isNarrationVoiceCatalogAdapter(
  value: NarrationAdapter
): value is NarrationAdapter & NarrationVoiceCatalogAdapter {
  return typeof (value as Partial<NarrationVoiceCatalogAdapter>).listVoices ===
    "function";
}

export interface NarrationAdapter {
  preview(
    request: NarrationSynthesisRequest,
    options?: NarrationOperationOptions
  ): Promise<NarrationDownloadedArtifact>;
  submit(
    request: NarrationSynthesisRequest,
    options?: NarrationOperationOptions
  ): Promise<NarrationTaskSubmission>;
  query(
    taskId: string,
    options?: NarrationOperationOptions
  ): Promise<NarrationTaskStatus>;
  download(
    fileId: string,
    options?: NarrationOperationOptions
  ): Promise<NarrationDownloadedArtifact>;
}

/** Main-only extension used to keep formal audio bytes out of Electron IPC. */
export interface StagingNarrationAdapter extends NarrationAdapter {
  downloadStaged(
    fileId: string,
    options?: NarrationOperationOptions
  ): Promise<NarrationStagedDownloadedArtifact>;
  releaseStagedArtifact(token: string): void | Promise<void>;
}

export type NarrationAdapterProblemCode =
  | "narration.request_invalid"
  | "narration.configuration_unavailable"
  | "narration.credentials_unavailable"
  | "narration.credentials_rejected"
  | "narration.calibration_unavailable"
  | "narration.request_cancelled"
  | "narration.submission_uncertain"
  | "narration.provider_unavailable"
  | "narration.provider_rejected"
  | "narration.provider_result_invalid"
  | "narration.download_empty"
  | "narration.download_too_large"
  | "narration.artifact_invalid";

export class NarrationAdapterProblem extends Error {
  constructor(
    readonly code: NarrationAdapterProblemCode,
    readonly retryable: boolean
  ) {
    super(code);
    this.name = "NarrationAdapterProblem";
  }
}

export function assertNarrationRequest(
  request: NarrationSynthesisRequest
): void {
  if (
    !isBoundedText(request.text, 1_000_000) ||
    request.text.includes("<#") ||
    request.text.includes("#>") ||
    !isIdentifier(request.model) ||
    !isIdentifier(request.voiceId) ||
    request.language !== "zh-CN" ||
    !Number.isSafeInteger(request.charactersPerMinute) ||
    request.charactersPerMinute < 300 ||
    request.charactersPerMinute > 500 ||
    !isPauseSeconds(request.pausesSeconds.intraSentence, 3) ||
    !isPauseSeconds(request.pausesSeconds.interSentence, 3) ||
    !isPauseSeconds(request.pausesSeconds.paragraph, 5) ||
    (request.pronunciationDictionary !== undefined &&
      !isNarrationPronunciationDictionary(request.pronunciationDictionary)) ||
    !["mp3", "wav", "flac"].includes(request.audio.format) ||
    !Number.isSafeInteger(request.audio.sampleRateHz) ||
    request.audio.sampleRateHz < 8_000 ||
    request.audio.sampleRateHz > 192_000 ||
    !Number.isSafeInteger(request.audio.bitrateBitsPerSecond) ||
    request.audio.bitrateBitsPerSecond <= 0 ||
    (request.audio.channels !== 1 && request.audio.channels !== 2)
  ) {
    throw new NarrationAdapterProblem(
      "narration.request_invalid",
      false
    );
  }
}

export function assertNarrationTaskIdentifier(value: string): void {
  if (!isIdentifier(value)) {
    throw new NarrationAdapterProblem(
      "narration.request_invalid",
      false
    );
  }
}

export function validateNarrationArtifact(
  value: unknown,
  options: {
    requireSentenceTimings: boolean;
    cloneAudioBytes?: boolean;
  } = {
    requireSentenceTimings: true
  }
): NarrationDownloadedArtifact {
  if (
    !isRecord(value) ||
    !(value.audioBytes instanceof Uint8Array) ||
    value.audioBytes.byteLength === 0 ||
    !isMediaType(value.mediaType) ||
    !Number.isSafeInteger(value.durationMilliseconds) ||
    (value.durationMilliseconds as number) <= 0 ||
    !Number.isSafeInteger(value.sampleRateHz) ||
    (value.sampleRateHz as number) < 8_000 ||
    (value.sampleRateHz as number) > 192_000 ||
    (value.channels !== 1 && value.channels !== 2) ||
    !Array.isArray(value.sentenceTimings) ||
    (options.requireSentenceTimings && value.sentenceTimings.length === 0)
  ) {
    throw new NarrationAdapterProblem(
      "narration.artifact_invalid",
      false
    );
  }

  let previousEnd = 0;
  const timingIds = new Set<string>();
  for (const [index, timing] of value.sentenceTimings.entries()) {
    if (
      !isRecord(timing) ||
      !isIdentifier(timing.id) ||
      !isBoundedText(timing.text, 50_000) ||
      !Number.isSafeInteger(timing.startMilliseconds) ||
      !Number.isSafeInteger(timing.endMilliseconds) ||
      (timing.startMilliseconds as number) < previousEnd ||
      (timing.endMilliseconds as number) <=
        (timing.startMilliseconds as number) ||
      (timing.endMilliseconds as number) >
        (value.durationMilliseconds as number) ||
      (index === 0 && (timing.startMilliseconds as number) < 0) ||
      timingIds.has(timing.id as string)
    ) {
      throw new NarrationAdapterProblem(
        "narration.artifact_invalid",
        false
      );
    }
    timingIds.add(timing.id as string);
    previousEnd = timing.endMilliseconds as number;
  }

  return {
    audioBytes:
      options.cloneAudioBytes === false
        ? value.audioBytes
        : Uint8Array.from(value.audioBytes),
    mediaType: value.mediaType as NarrationAudioMediaType,
    durationMilliseconds: value.durationMilliseconds as number,
    sampleRateHz: value.sampleRateHz as number,
    channels: value.channels,
    sentenceTimings: value.sentenceTimings.map((timing) => ({
      id: timing.id as string,
      text: timing.text as string,
      startMilliseconds: timing.startMilliseconds as number,
      endMilliseconds: timing.endMilliseconds as number
    }))
  };
}

export function validateNarrationStagedArtifact(
  value: unknown
): NarrationStagedDownloadedArtifact {
  if (
    !isRecord(value) ||
    !isRecord(value.audioFile) ||
    !hasExactKeys(value.audioFile, [
      "byteLength",
      "path",
      "sha256",
      "token"
    ]) ||
    typeof value.audioFile.token !== "string" ||
    !/^narration_staging_[A-Za-z0-9_-]{1,192}$/u.test(value.audioFile.token) ||
    typeof value.audioFile.path !== "string" ||
    value.audioFile.path.length === 0 ||
    value.audioFile.path.length > 4_096 ||
    /[\u0000-\u001f\u007f]/u.test(value.audioFile.path) ||
    typeof value.audioFile.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.audioFile.sha256) ||
    !Number.isSafeInteger(value.audioFile.byteLength) ||
    (value.audioFile.byteLength as number) <= 0 ||
    (value.audioFile.byteLength as number) > maximumNarrationTransportAudioBytes
  ) {
    throw new NarrationAdapterProblem("narration.artifact_invalid", false);
  }
  const metadata = validateNarrationArtifact({
    audioBytes: Uint8Array.of(1),
    mediaType: value.mediaType,
    durationMilliseconds: value.durationMilliseconds,
    sampleRateHz: value.sampleRateHz,
    channels: value.channels,
    sentenceTimings: value.sentenceTimings
  });
  return {
    audioFile: {
      token: value.audioFile.token,
      path: value.audioFile.path,
      sha256: value.audioFile.sha256,
      byteLength: value.audioFile.byteLength as number
    },
    mediaType: metadata.mediaType,
    durationMilliseconds: metadata.durationMilliseconds,
    sampleRateHz: metadata.sampleRateHz,
    channels: metadata.channels,
    sentenceTimings: metadata.sentenceTimings.map((timing) => ({ ...timing }))
  };
}

export function isStagingNarrationAdapter(
  value: NarrationAdapter
): value is StagingNarrationAdapter {
  const candidate = value as Partial<StagingNarrationAdapter>;
  return (
    typeof candidate.downloadStaged === "function" &&
    typeof candidate.releaseStagedArtifact === "function"
  );
}

export function throwIfNarrationCancelled(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    throw new NarrationAdapterProblem(
      "narration.request_cancelled",
      true
    );
  }
}

function isIdentifier(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function isBoundedText(value: unknown, maximumLength: number): boolean {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maximumLength &&
    !value.includes("\u0000")
  );
}

function isMediaType(value: unknown): boolean {
  return (
    typeof value === "string" &&
    ["audio/mpeg", "audio/wav", "audio/flac"].includes(value)
  );
}

function isPauseSeconds(value: number, maximum: number): boolean {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= maximum
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isVoiceCatalogText(
  value: unknown,
  maximumLength: number
): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximumLength &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[]
): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return (
    actual.length === sortedExpected.length &&
    actual.every((key, index) => key === sortedExpected[index])
  );
}

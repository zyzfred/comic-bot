import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import narrationMasterSchema from "../../docs/schemas/narration-master.schema.json";

export interface NarrationPausesSeconds {
  intraSentence: number;
  interSentence: number;
  paragraph: number;
}

export interface NarrationPronunciationEntry {
  term: string;
  pronunciation: string;
}

export interface NarrationTimingSegment {
  id: string;
  text: string;
  startFrame: number;
  endFrame: number;
}

export interface NarrationMasterDocument {
  schemaVersion: 1;
  id: string;
  projectId: string;
  sourceId: string;
  spokenTextSha256: string;
  lockedAt: string;
  fps: 30;
  durationFrames: number;
  provider: "minimax";
  model: string;
  voice: {
    id: string;
    gender: "male" | "female";
  };
  charactersPerMinute: number;
  speedRatio?: number;
  pausesSeconds: NarrationPausesSeconds;
  pronunciationDictionary?: NarrationPronunciationEntry[];
  audio: {
    path: string;
    sha256: string;
    mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
    format: "mp3" | "wav" | "flac";
    sampleRateHz: number;
    channels: number;
  };
  timestamps: {
    path: string;
    sha256: string;
    format: "normalized_frames_v1";
    segments: NarrationTimingSegment[];
  };
}

export class NarrationMasterContractProblem extends Error {
  constructor(
    readonly code:
      | "narration_master.schema_invalid"
      | "narration_master.semantic_invalid",
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = "NarrationMasterContractProblem";
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateNarrationMaster =
  ajv.compile<NarrationMasterDocument>(narrationMasterSchema);

export function assertNarrationMasterDocument(
  value: unknown,
): NarrationMasterDocument {
  if (!validateNarrationMaster(value)) {
    throw new NarrationMasterContractProblem(
      "narration_master.schema_invalid",
      (validateNarrationMaster.errors ?? []).map(
        ({ instancePath, keyword }) => `${instancePath || "/"}:${keyword}`,
      ),
    );
  }
  const mediaTypeByFormat: Record<
    NarrationMasterDocument["audio"]["format"],
    NarrationMasterDocument["audio"]["mediaType"]
  > = {
    mp3: "audio/mpeg",
    wav: "audio/wav",
    flac: "audio/flac",
  };
  if (value.audio.mediaType !== mediaTypeByFormat[value.audio.format]) {
    throw new NarrationMasterContractProblem(
      "narration_master.semantic_invalid",
      ["audio.mediaType"],
    );
  }
  if (
    value.pronunciationDictionary !== undefined &&
    !isNarrationPronunciationDictionary(value.pronunciationDictionary)
  ) {
    throw new NarrationMasterContractProblem(
      "narration_master.semantic_invalid",
      ["pronunciationDictionary"],
    );
  }
  let previousEndFrame = 0;
  const timingIds = new Set<string>();
  for (const [index, segment] of value.timestamps.segments.entries()) {
    if (timingIds.has(segment.id)) {
      throw new NarrationMasterContractProblem(
        "narration_master.semantic_invalid",
        [`timestamps.segments[${index}].id`],
      );
    }
    timingIds.add(segment.id);
    if (segment.startFrame < previousEndFrame) {
      throw new NarrationMasterContractProblem(
        "narration_master.semantic_invalid",
        [`timestamps.segments[${index}].startFrame`],
      );
    }
    if (segment.endFrame <= segment.startFrame) {
      throw new NarrationMasterContractProblem(
        "narration_master.semantic_invalid",
        [`timestamps.segments[${index}].endFrame`],
      );
    }
    if (segment.endFrame > value.durationFrames) {
      throw new NarrationMasterContractProblem(
        "narration_master.semantic_invalid",
        [`timestamps.segments[${index}].endFrame`],
      );
    }
    previousEndFrame = segment.endFrame;
  }
  return value;
}

export function isNarrationPronunciationDictionary(
  value: unknown,
): value is readonly NarrationPronunciationEntry[] {
  if (!Array.isArray(value) || value.length > 200) {
    return false;
  }
  const terms = new Set<string>();
  for (const entry of value) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      Object.keys(entry).sort().join(",") !== "pronunciation,term" ||
      !("term" in entry) ||
      !("pronunciation" in entry) ||
      typeof entry.term !== "string" ||
      typeof entry.pronunciation !== "string"
    ) {
      return false;
    }
    const { term, pronunciation } = entry;
    const canonicalTerm = term.normalize("NFC");
    if (
      term.length === 0 ||
      term.length > 100 ||
      pronunciation.length === 0 ||
      pronunciation.length > 200 ||
      term !== term.trim() ||
      pronunciation !== pronunciation.trim() ||
      term.includes("/") ||
      pronunciation.includes("/") ||
      /[\u0000-\u001f\u007f]/u.test(term) ||
      /[\u0000-\u001f\u007f]/u.test(pronunciation) ||
      terms.has(canonicalTerm)
    ) {
      return false;
    }
    terms.add(canonicalTerm);
  }
  return true;
}

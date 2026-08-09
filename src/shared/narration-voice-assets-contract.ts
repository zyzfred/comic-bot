import Ajv2020 from "ajv/dist/2020.js";

import narrationVoiceAssetsSchema from "../../docs/schemas/narration-voice-assets.schema.json";

export interface NarrationVoiceGenderAssignment {
  voiceId: string;
  gender: "male" | "female";
}

export interface NarrationVoicePreviewAsset {
  voiceId: string;
  cacheKey: string;
  relativePath: string;
  sha256: string;
  byteLength?: number;
  mediaType: "audio/mpeg";
  durationMilliseconds: number;
  sampleRateHz: number;
  channels: 1 | 2;
}

export interface NarrationVoiceAssetsDocument {
  schemaVersion: 1;
  genderAssignments: NarrationVoiceGenderAssignment[];
  previews: NarrationVoicePreviewAsset[];
}

export type NarrationVoiceAssetsProblemCode =
  | "narration_voice_assets.schema_invalid"
  | "narration_voice_assets.semantic_invalid";

export class NarrationVoiceAssetsContractProblem extends Error {
  constructor(
    readonly code: NarrationVoiceAssetsProblemCode,
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = "NarrationVoiceAssetsContractProblem";
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateNarrationVoiceAssets = ajv.compile<NarrationVoiceAssetsDocument>(
  narrationVoiceAssetsSchema,
);

export function assertNarrationVoiceAssetsDocument(
  value: unknown,
): NarrationVoiceAssetsDocument {
  if (!validateNarrationVoiceAssets(value)) {
    throw new NarrationVoiceAssetsContractProblem(
      "narration_voice_assets.schema_invalid",
      (validateNarrationVoiceAssets.errors ?? []).map(
        ({ instancePath, keyword }) => `${instancePath || "/"}:${keyword}`,
      ),
    );
  }
  const assignmentIds = new Set<string>();
  for (const assignment of value.genderAssignments) {
    const canonicalId = canonicalVoiceId(assignment.voiceId);
    if (canonicalId === null || assignmentIds.has(canonicalId)) {
      throw semanticProblem("genderAssignments");
    }
    assignmentIds.add(canonicalId);
  }
  const previewKeys = new Set<string>();
  for (const preview of value.previews) {
    const canonicalId = canonicalVoiceId(preview.voiceId);
    const pathSha =
      /^sources\/narration\/voice-preview\.([a-f0-9]{64})\.mp3$/u.exec(
        preview.relativePath,
      )?.[1];
    if (
      canonicalId === null ||
      pathSha !== preview.sha256 ||
      previewKeys.has(preview.cacheKey)
    ) {
      throw semanticProblem("previews");
    }
    previewKeys.add(preview.cacheKey);
  }
  return value;
}

export function serializeNarrationVoiceAssetsDocument(value: unknown): string {
  const document = assertNarrationVoiceAssetsDocument(value);
  return `${JSON.stringify(
    {
      schemaVersion: 1,
      genderAssignments: document.genderAssignments
        .map(({ voiceId, gender }) => ({ voiceId, gender }))
        .sort((left, right) => left.voiceId.localeCompare(right.voiceId, "en")),
      previews: document.previews
        .map((preview) => ({ ...preview }))
        .sort(
          (left, right) =>
            left.voiceId.localeCompare(right.voiceId, "en") ||
            left.cacheKey.localeCompare(right.cacheKey, "en"),
        ),
    },
    null,
    2,
  )}\n`;
}

function canonicalVoiceId(value: string): string | null {
  if (value !== value.trim()) {
    return null;
  }
  return value.normalize("NFC");
}

function semanticProblem(issue: string): NarrationVoiceAssetsContractProblem {
  return new NarrationVoiceAssetsContractProblem(
    "narration_voice_assets.semantic_invalid",
    [issue],
  );
}

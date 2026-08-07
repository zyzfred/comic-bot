import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import candidateManifestSchema from "../../docs/schemas/candidate-manifest.schema.json";
import type { LocalReference } from "./character-design-contract";
import type { PromptManifestItem } from "./storyboard-contract";

export const CANDIDATE_MANIFEST_SCHEMA_ID = "candidate-manifest/v1";

export const CANDIDATE_IMAGE_CONTRACT_LIMITS = {
  shots: 4_096,
  candidatesPerShot: 4,
  artifactBytes: 32 * 1024 * 1024,
  imageDimensionPixels: 8_192,
  imageAreaPixels: 16 * 1024 * 1024,
  aggregateArtifactBytes: 64 * 1024 * 1024 * 1024,
  valueDepth: 16,
  valueNodes: 250_000,
  aggregateStringCharacters: 8_000_000,
} as const;

export type CandidateImageMediaType = "image/png" | "image/jpeg" | "image/webp";
export type CandidateImageOrdinal = 1 | 2 | 3 | 4;
export type CandidateImageIncompleteReason =
  | "provider_busy"
  | "result_incomplete"
  | "candidate_download_failed";

export function isCandidateImageIncompleteReason(
  value: unknown,
): value is CandidateImageIncompleteReason {
  return (
    value === "provider_busy" ||
    value === "result_incomplete" ||
    value === "candidate_download_failed"
  );
}

export interface CandidateImageArtifact {
  artifactId: string;
  relativePath: string;
  sha256: string;
  mediaType: CandidateImageMediaType;
  bytes: number;
  width: number;
  height: number;
  downloadedAt: string;
}

export interface CandidateImage {
  id: string;
  ordinal: CandidateImageOrdinal;
  artifact: CandidateImageArtifact;
}

export interface CandidateManifestShot {
  shotId: string;
  generationInputSha256: string;
  candidates: CandidateImage[];
  incompleteReason?: CandidateImageIncompleteReason;
}

export interface CandidateManifestDocument {
  schemaVersion: 1;
  projectId: string;
  sourceId: string;
  episodeId: string;
  revision: number;
  promptManifestRevision: number;
  promptManifestSha256: string;
  imageGenerationConfigurationSha256: string;
  shots: CandidateManifestShot[];
}

export interface CandidateManifestValidationExpectations {
  projectId: string;
  sourceId: string;
  episodeId: string;
  revision: number;
  promptManifestRevision: number;
  promptManifestSha256: string;
  imageGenerationConfigurationSha256: string;
  shotGenerationInputs: ReadonlyArray<{
    shotId: string;
    generationInputSha256: string;
  }>;
}

export interface CandidateGenerationInputHashes extends Record<string, string> {
  generation_input_sha256: string;
  prompt_item_sha256: string;
  reference_assets_sha256: string;
  image_generation_configuration_sha256: string;
  browser_adapter_sha256: string;
  candidate_contract_sha256: string;
}

export interface CandidateGenerationInputHashRequest {
  promptItem: PromptManifestItem;
  referenceArtifacts: readonly LocalReference[];
  continuityReferenceArtifact?: LocalReference;
  imageGenerationConfigurationSha256: string;
  adapterVersion: "jimeng-browser/v1";
  requestedCandidates: 4;
}

export class CandidateImageContractProblem extends Error {
  constructor(
    readonly code:
      | "candidate_manifest.resource_limit"
      | "candidate_manifest.schema_invalid"
      | "candidate_manifest.semantic_invalid",
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = "CandidateImageContractProblem";
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateCandidateManifest =
  ajv.compile<CandidateManifestDocument>(candidateManifestSchema);

export async function candidateGenerationInputHashes(
  input: Readonly<CandidateGenerationInputHashRequest>,
): Promise<CandidateGenerationInputHashes> {
  const expectedReferenceIds = [
    ...input.promptItem.localReferenceIds,
    ...(input.continuityReferenceArtifact === undefined
      ? []
      : [input.continuityReferenceArtifact.id]),
  ];
  if (
    (input.promptItem.continuityReferenceShotId === undefined) !==
    (input.continuityReferenceArtifact === undefined)
  ) {
    throw new CandidateImageContractProblem(
      "candidate_manifest.semantic_invalid",
      ["generationInput.continuityReference"],
    );
  }
  const referenceArtifacts = [
    ...input.referenceArtifacts,
    ...(input.continuityReferenceArtifact === undefined
      ? []
      : [input.continuityReferenceArtifact]),
  ];
  const referenceById = new Map(
    referenceArtifacts.map((reference) => [reference.id, reference]),
  );
  if (
    !/^[a-f0-9]{64}$/u.test(input.imageGenerationConfigurationSha256) ||
    input.adapterVersion !== "jimeng-browser/v1" ||
    input.requestedCandidates !== 4 ||
    new Set(expectedReferenceIds).size !== expectedReferenceIds.length ||
    referenceById.size !== referenceArtifacts.length ||
    referenceById.size !== expectedReferenceIds.length ||
    expectedReferenceIds.some((id) => !referenceById.has(id))
  ) {
    throw new CandidateImageContractProblem(
      "candidate_manifest.semantic_invalid",
      ["generationInput.references"],
    );
  }
  const orderedReferences = expectedReferenceIds.map((id) => {
    const reference = referenceById.get(id)!;
    return {
      id: reference.id,
      relativePath: reference.relativePath,
      sha256: reference.sha256,
      mediaType: reference.mediaType,
    };
  });
  const promptItemSha256 = await candidateCanonicalSha256(input.promptItem);
  const referenceAssetsSha256 =
    await candidateCanonicalSha256(orderedReferences);
  const browserAdapterSha256 = await candidateCanonicalSha256({
    adapterVersion: input.adapterVersion,
  });
  const candidateContractSha256 = await candidateCanonicalSha256({
    schemaId: CANDIDATE_MANIFEST_SCHEMA_ID,
  });
  const generationInputSha256 = await candidateCanonicalSha256({
    version: "candidate-generation-input/v1",
    promptItemSha256,
    referenceAssetsSha256,
    imageGenerationConfigurationSha256:
      input.imageGenerationConfigurationSha256,
    browserAdapterSha256,
    candidateContractSha256,
    requestedCandidates: input.requestedCandidates,
  });
  return {
    generation_input_sha256: generationInputSha256,
    prompt_item_sha256: promptItemSha256,
    reference_assets_sha256: referenceAssetsSha256,
    image_generation_configuration_sha256:
      input.imageGenerationConfigurationSha256,
    browser_adapter_sha256: browserAdapterSha256,
    candidate_contract_sha256: candidateContractSha256,
  };
}

async function candidateCanonicalSha256(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(
    JSON.stringify(candidateCanonicalValue(value)),
  );
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function candidateCanonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(candidateCanonicalValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, child]) => [key, candidateCanonicalValue(child)]),
    );
  }
  return value;
}

export function assertValidCandidateManifestDocument(
  value: unknown,
  expectations: CandidateManifestValidationExpectations,
): CandidateManifestDocument {
  assertCandidateManifestResourceBudget(value);
  if (!validateCandidateManifest(value)) {
    throw new CandidateImageContractProblem(
      "candidate_manifest.schema_invalid",
      (validateCandidateManifest.errors ?? []).map(
        (error) => `${error.instancePath || "/"}:${error.keyword}`,
      ),
    );
  }
  const issues = candidateManifestSemanticIssues(value, expectations);
  if (issues.length > 0) {
    throw new CandidateImageContractProblem(
      "candidate_manifest.semantic_invalid",
      issues,
    );
  }
  return value;
}

function assertCandidateManifestResourceBudget(value: unknown): void {
  let aggregateArtifactBytes = 0;
  if (isRecord(value) && Array.isArray(value.shots)) {
    if (value.shots.length > CANDIDATE_IMAGE_CONTRACT_LIMITS.shots) {
      throw resourceProblem("shots");
    }
    for (const shot of value.shots) {
      if (!isRecord(shot) || !Array.isArray(shot.candidates)) continue;
      if (
        shot.candidates.length >
        CANDIDATE_IMAGE_CONTRACT_LIMITS.candidatesPerShot
      ) {
        throw resourceProblem("candidates");
      }
      for (const candidate of shot.candidates) {
        if (!isRecord(candidate) || !isRecord(candidate.artifact)) continue;
        const artifact = candidate.artifact;
        if (
          Number.isSafeInteger(artifact.bytes) &&
          Number(artifact.bytes) > CANDIDATE_IMAGE_CONTRACT_LIMITS.artifactBytes
        ) {
          throw resourceProblem("artifact.bytes");
        }
        if (
          [artifact.width, artifact.height].some(
            (dimension) =>
              Number.isSafeInteger(dimension) &&
              Number(dimension) >
                CANDIDATE_IMAGE_CONTRACT_LIMITS.imageDimensionPixels,
          )
        ) {
          throw resourceProblem("artifact.dimensions");
        }
        if (Number.isSafeInteger(artifact.bytes) && Number(artifact.bytes) > 0) {
          aggregateArtifactBytes += Number(artifact.bytes);
          if (
            aggregateArtifactBytes >
            CANDIDATE_IMAGE_CONTRACT_LIMITS.aggregateArtifactBytes
          ) {
            throw resourceProblem("artifact.aggregateBytes");
          }
        }
      }
    }
  }

  let nodes = 0;
  let stringCharacters = 0;
  const active = new WeakSet<object>();
  const visit = (current: unknown, depth: number): void => {
    nodes += 1;
    if (
      depth > CANDIDATE_IMAGE_CONTRACT_LIMITS.valueDepth ||
      nodes > CANDIDATE_IMAGE_CONTRACT_LIMITS.valueNodes
    ) {
      throw resourceProblem("value.structure");
    }
    if (typeof current === "string") {
      stringCharacters += current.length;
      if (
        stringCharacters >
        CANDIDATE_IMAGE_CONTRACT_LIMITS.aggregateStringCharacters
      ) {
        throw resourceProblem("value.strings");
      }
      return;
    }
    if (current === null || typeof current !== "object") return;
    if (active.has(current)) {
      throw resourceProblem("value.cycle");
    }
    active.add(current);
    const children = Array.isArray(current)
      ? current
      : Object.values(current);
    for (const child of children) visit(child, depth + 1);
    active.delete(current);
  };
  visit(value, 0);
}

function resourceProblem(issue: string): CandidateImageContractProblem {
  return new CandidateImageContractProblem(
    "candidate_manifest.resource_limit",
    [issue],
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function candidateManifestSemanticIssues(
  document: CandidateManifestDocument,
  expectations: CandidateManifestValidationExpectations,
): string[] {
  const issues: string[] = [];
  for (const field of [
    "projectId",
    "sourceId",
    "episodeId",
    "revision",
    "promptManifestRevision",
    "promptManifestSha256",
    "imageGenerationConfigurationSha256",
  ] as const) {
    if (document[field] !== expectations[field]) {
      issues.push(`authority.${field}`);
    }
  }
  const expectedInputs = new Map(
    expectations.shotGenerationInputs.map((input) => [input.shotId, input]),
  );
  const documentShotIds = new Set(document.shots.map(({ shotId }) => shotId));
  if (
    expectedInputs.size !== expectations.shotGenerationInputs.length ||
    documentShotIds.size !== document.shots.length ||
    document.shots.length !== expectations.shotGenerationInputs.length ||
    document.shots.some((shot) => !expectedInputs.has(shot.shotId)) ||
    expectations.shotGenerationInputs.some(
      ({ shotId }) => !documentShotIds.has(shotId),
    )
  ) {
    issues.push("shots.coverage");
  }
  if (
    document.shots.some(
      (shot) =>
        expectedInputs.get(shot.shotId)?.generationInputSha256 !==
        shot.generationInputSha256,
    )
  ) {
    issues.push("shots.generationInputSha256");
  }
  if (
    document.shots.some(
      (shot) =>
        new Set(shot.candidates.map(({ ordinal }) => ordinal)).size !==
        shot.candidates.length,
    )
  ) {
    issues.push("candidates.duplicateOrdinal");
  }
  if (
    document.shots.some(
      ({ candidates, incompleteReason }) =>
        incompleteReason !== undefined &&
        (candidates.length < 1 || candidates.length > 3),
    )
  ) {
    issues.push("candidates.incompleteReason");
  }
  for (const shot of document.shots) {
    for (const candidate of shot.candidates) {
      const ordinal = String(candidate.ordinal).padStart(2, "0");
      if (
        candidate.id !==
        `candidate_${shot.shotId.slice("shot_".length)}_${ordinal}`
      ) {
        issues.push(`candidates.identity:${candidate.id}`);
      }
      if (
        candidate.artifact.artifactId !==
        `artifact_${shot.shotId}_candidate_${ordinal}`
      ) {
        issues.push(`artifacts.identity:${candidate.artifact.artifactId}`);
      }
      const extension = candidateImageExtension(candidate.artifact.mediaType);
      const expectedPath =
        `episodes/${document.episodeId}/images/${shot.shotId}/` +
        `candidate_${ordinal}.${candidate.artifact.sha256}.${extension}`;
      if (candidate.artifact.relativePath !== expectedPath) {
        issues.push(`artifacts.path:${candidate.id}`);
      }
    }
  }
  return issues;
}

export function candidateImageExtension(
  mediaType: CandidateImageMediaType,
): "png" | "jpg" | "webp" {
  if (mediaType === "image/png") return "png";
  if (mediaType === "image/webp") return "webp";
  return "jpg";
}

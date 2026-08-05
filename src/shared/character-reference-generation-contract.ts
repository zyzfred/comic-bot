import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import characterReferenceGenerationSchema from "../../docs/schemas/character-reference-generation.schema.json";
import type { BrowserImageRecoveryStage } from "./browser-image-recovery-stage";

export type CharacterReferenceGenerationStatus =
  "running" | "waiting_for_user" | "succeeded" | "failed";

export type CharacterReferenceGenerationInteraction =
  "login_required" | "verification_required" | "recovery_required";

/** The Project-wide JiMeng choice is shared with Storyboard candidate images. */
export type CharacterReferenceImageModel =
  | "jimeng-4.0"
  | "jimeng-4.1"
  | "jimeng-4.5"
  | "jimeng-4.6"
  | "jimeng-5.0-lite";

export type CharacterReferenceGenerationProblemCode =
  | "character_reference.browser_unavailable"
  | "character_reference.generation_failed"
  | "character_reference.result_invalid"
  | "character_reference.browser_history_limit"
  | "character_reference.browser_page_state_invalid"
  | "character_reference.browser_request_invalid"
  | "character_reference.browser_response_invalid"
  | "character_reference.persist_failed"
  | "character_reference.interrupted";

export interface CharacterReferenceGenerationSubmittingCheckpoint {
  adapterVersion: "jimeng-browser/v1";
  phase: "submitting";
  shotId: string;
  generationInputSha256: string;
  baselineSubmissionIds: string[];
  startedAt: string;
}

export interface CharacterReferenceGenerationSubmittedCheckpoint {
  adapterVersion: "jimeng-browser/v1";
  phase: "submitted";
  shotId: string;
  generationInputSha256: string;
  submissionId: string;
}

export type CharacterReferenceGenerationCheckpoint =
  | CharacterReferenceGenerationSubmittingCheckpoint
  | CharacterReferenceGenerationSubmittedCheckpoint;

export interface CharacterReferenceGenerationProblem {
  code: CharacterReferenceGenerationProblemCode;
  retryable: boolean;
}

export interface CharacterReferenceGenerationDocument {
  schemaVersion: 1;
  sourceId: string;
  characterDesignId: string;
  generationInputSha256: string;
  model: CharacterReferenceImageModel;
  status: CharacterReferenceGenerationStatus;
  attempts: 1;
  startedAt: string;
  finishedAt?: string;
  checkpoint?: CharacterReferenceGenerationCheckpoint;
  interaction?: CharacterReferenceGenerationInteraction;
  recoveryStage?: BrowserImageRecoveryStage;
  problem?: CharacterReferenceGenerationProblem;
  generatedReferenceIds?: string[];
}

export interface CharacterReferenceGenerationProjection {
  characterDesignId: string;
  model: CharacterReferenceImageModel;
  /** The durable browser state still belongs to the currently saved prompt. */
  inputMatchesCurrent: boolean;
  status: "not_started" | CharacterReferenceGenerationStatus;
  prompt: string;
  negativePrompt: string;
  attempts: 0 | 1;
  generatedReferenceCount: number;
  interaction: CharacterReferenceGenerationInteraction | null;
  recoveryStage?: BrowserImageRecoveryStage | null;
  problem: CharacterReferenceGenerationProblem | null;
}

export class CharacterReferenceGenerationContractProblem extends Error {
  constructor(
    readonly code:
      | "character_reference.schema_invalid"
      | "character_reference.semantic_invalid",
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = "CharacterReferenceGenerationContractProblem";
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateCharacterReferenceGeneration =
  ajv.compile<CharacterReferenceGenerationDocument>(
    characterReferenceGenerationSchema,
  );

export function assertValidCharacterReferenceGeneration(
  value: unknown,
  expected: Readonly<{
    sourceId: string;
    characterDesignId: string;
    generationInputSha256: string;
  }>,
): CharacterReferenceGenerationDocument {
  if (!validateCharacterReferenceGeneration(value)) {
    throw new CharacterReferenceGenerationContractProblem(
      "character_reference.schema_invalid",
      (validateCharacterReferenceGeneration.errors ?? []).map(
        (error) => `${error.instancePath || "/"}:${error.keyword}`,
      ),
    );
  }
  const document = value as CharacterReferenceGenerationDocument;
  const issues: string[] = [];
  if (document.sourceId !== expected.sourceId) issues.push("sourceId");
  if (document.characterDesignId !== expected.characterDesignId) {
    issues.push("characterDesignId");
  }
  if (document.generationInputSha256 !== expected.generationInputSha256) {
    issues.push("generationInputSha256");
  }
  if (
    document.checkpoint !== undefined &&
    (document.checkpoint.shotId !==
      characterReferenceGenerationShotId(document.characterDesignId) ||
      document.checkpoint.generationInputSha256 !==
        document.generationInputSha256)
  ) {
    issues.push("checkpoint");
  }
  if (issues.length > 0) {
    throw new CharacterReferenceGenerationContractProblem(
      "character_reference.semantic_invalid",
      issues,
    );
  }
  return structuredClone(document);
}

export function characterReferenceGenerationShotId(
  characterDesignId: string,
): string {
  const suffix = characterDesignId.startsWith("character_design_")
    ? characterDesignId.slice("character_design_".length)
    : "invalid";
  return `shot_character_${suffix}`;
}

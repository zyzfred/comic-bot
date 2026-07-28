import { createHash } from "node:crypto";

import Ajv2020 from "ajv/dist/2020.js";

import narrationAlignmentSchema from "../../docs/schemas/narration-alignment.schema.json";
import type {
  EpisodeSourceAnalysisArtifact,
  SourceNarrationMasterArtifact,
  VerifiedNarrationAlignmentArtifact,
} from "../shared/episode-timeline-contract";
import {
  EpisodeTimelineContractProblem,
  deriveNarrationAlignmentSegments,
} from "../shared/episode-timeline-contract";

export interface BuildNarrationAlignmentInput {
  spokenText: string;
  analysis: EpisodeSourceAnalysisArtifact;
  narrationMaster: SourceNarrationMasterArtifact;
}

export class NarrationAlignmentProblem extends Error {
  constructor(
    readonly code:
      | "narration_alignment.input_invalid"
      | "narration_alignment.schema_invalid",
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = "NarrationAlignmentProblem";
  }
}

const validateNarrationAlignment = new Ajv2020({
  allErrors: true,
  strict: true,
}).compile<VerifiedNarrationAlignmentArtifact>(narrationAlignmentSchema);

export function assertNarrationAlignmentArtifact(
  value: unknown,
): VerifiedNarrationAlignmentArtifact {
  if (!validateNarrationAlignment(value)) {
    throw new NarrationAlignmentProblem("narration_alignment.schema_invalid", [
      ...(validateNarrationAlignment.errors ?? []).map(
        ({ instancePath, keyword }) => `${instancePath || "/"}:${keyword}`,
      ),
    ]);
  }
  return value;
}

export function buildNarrationAlignment(
  input: BuildNarrationAlignmentInput,
): VerifiedNarrationAlignmentArtifact {
  if (input.analysis.sourceId !== input.narrationMaster.sourceId) {
    throw new NarrationAlignmentProblem("narration_alignment.input_invalid", [
      "sourceId",
    ]);
  }
  if (input.narrationMaster.spokenTextSha256 !== sha256(input.spokenText)) {
    throw new NarrationAlignmentProblem("narration_alignment.input_invalid", [
      "narrationMaster.spokenTextSha256",
    ]);
  }
  let previousSourceEnd = 0;
  for (const unit of input.analysis.narrationUnits) {
    if (
      unit.text.length === 0 ||
      !Number.isSafeInteger(unit.sourceSpan.startCharacter) ||
      !Number.isSafeInteger(unit.sourceSpan.endCharacter) ||
      unit.sourceSpan.startCharacter < previousSourceEnd ||
      unit.sourceSpan.endCharacter <= unit.sourceSpan.startCharacter
    ) {
      throw new NarrationAlignmentProblem("narration_alignment.input_invalid", [
        "analysis.narrationUnits",
      ]);
    }
    previousSourceEnd = unit.sourceSpan.endCharacter;
  }
  let segments: VerifiedNarrationAlignmentArtifact["segments"];
  try {
    segments = deriveNarrationAlignmentSegments(input);
  } catch (error) {
    if (error instanceof EpisodeTimelineContractProblem) {
      throw new NarrationAlignmentProblem(
        "narration_alignment.input_invalid",
        error.issues,
      );
    }
    throw error;
  }
  return assertNarrationAlignmentArtifact({
    schemaVersion: 1,
    kind: "verified_narration_alignment_v1",
    sourceId: input.analysis.sourceId,
    bindings: {
      analysisSha256: input.analysis.sha256,
      spokenTextSha256: input.narrationMaster.spokenTextSha256,
      narrationMasterSha256: input.narrationMaster.sha256,
    },
    segments,
  });
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import selectionManifestSchema from "../../docs/schemas/selection-manifest.schema.json";
import type {
  CandidateImage,
  CandidateManifestDocument,
} from "./candidate-image-contract";

export const SELECTION_MANIFEST_SCHEMA_ID = "selection-manifest/v1";

export const SELECTION_MANIFEST_CONTRACT_LIMITS = {
  selections: 4_096,
  valueDepth: 16,
  valueNodes: 100_000,
  aggregateStringCharacters: 4_000_000,
} as const;

export type CandidateSelectionMode = "default" | "manual";

export interface CandidateSelection {
  shotId: string;
  generationInputSha256: string;
  candidateId: string;
  candidateOrdinal: CandidateImage["ordinal"];
  candidateArtifactSha256: string;
  selectionMode: CandidateSelectionMode;
}

export type CandidateSelectionIdentity = Omit<
  CandidateSelection,
  "selectionMode"
>;

export interface SelectionManifestDocument {
  schemaVersion: 1;
  projectId: string;
  sourceId: string;
  episodeId: string;
  revision: number;
  candidateManifestRevision: number;
  candidateManifestSha256: string;
  selectionPolicy: "first_successful";
  selections: CandidateSelection[];
}

export interface ReconcileSelectionManifestInput {
  candidateManifest: CandidateManifestDocument;
  candidateManifestSha256: string;
  revision: number;
  previousSelectionManifest: SelectionManifestDocument | null;
  manualSelection?: CandidateSelectionIdentity;
}

export interface SelectionManifestValidationExpectations {
  candidateManifest: CandidateManifestDocument;
  candidateManifestSha256: string;
  revision: number;
}

export class CandidateSelectionContractProblem extends Error {
  constructor(
    readonly code:
      | "selection_manifest.resource_limit"
      | "selection_manifest.schema_invalid"
      | "selection_manifest.semantic_invalid",
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = "CandidateSelectionContractProblem";
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateSelectionManifest =
  ajv.compile<SelectionManifestDocument>(selectionManifestSchema);

export function assertValidSelectionManifestDocument(
  value: unknown,
  expectations: Readonly<SelectionManifestValidationExpectations>,
): SelectionManifestDocument {
  assertSelectionManifestResourceBudget(value);
  if (!validateSelectionManifest(value)) {
    throw new CandidateSelectionContractProblem(
      "selection_manifest.schema_invalid",
      (validateSelectionManifest.errors ?? []).map(
        (error) => `${error.instancePath || "/"}:${error.keyword}`,
      ),
    );
  }
  const issues = selectionManifestSemanticIssues(value, expectations);
  if (issues.length > 0) {
    throw new CandidateSelectionContractProblem(
      "selection_manifest.semantic_invalid",
      issues,
    );
  }
  return value;
}

function assertSelectionManifestResourceBudget(value: unknown): void {
  if (
    isRecord(value) &&
    Array.isArray(value.selections) &&
    value.selections.length > SELECTION_MANIFEST_CONTRACT_LIMITS.selections
  ) {
    throw selectionResourceProblem("selections");
  }
  let nodes = 0;
  let stringCharacters = 0;
  const active = new WeakSet<object>();
  const visit = (current: unknown, depth: number): void => {
    nodes += 1;
    if (
      depth > SELECTION_MANIFEST_CONTRACT_LIMITS.valueDepth ||
      nodes > SELECTION_MANIFEST_CONTRACT_LIMITS.valueNodes
    ) {
      throw selectionResourceProblem("value.structure");
    }
    if (typeof current === "string") {
      stringCharacters += current.length;
      if (
        stringCharacters >
        SELECTION_MANIFEST_CONTRACT_LIMITS.aggregateStringCharacters
      ) {
        throw selectionResourceProblem("value.strings");
      }
      return;
    }
    if (current === null || typeof current !== "object") return;
    if (active.has(current)) {
      throw selectionResourceProblem("value.cycle");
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

function selectionResourceProblem(
  issue: string,
): CandidateSelectionContractProblem {
  return new CandidateSelectionContractProblem(
    "selection_manifest.resource_limit",
    [issue],
  );
}

export function reconcileSelectionManifest(
  input: Readonly<ReconcileSelectionManifestInput>,
): SelectionManifestDocument {
  if (
    input.manualSelection !== undefined &&
    !input.candidateManifest.shots.some(
      (shot) =>
        shot.shotId === input.manualSelection!.shotId &&
        shot.generationInputSha256 ===
          input.manualSelection!.generationInputSha256 &&
        shot.candidates.some(
          (candidate) =>
            candidate.id === input.manualSelection!.candidateId &&
            candidate.ordinal === input.manualSelection!.candidateOrdinal &&
            candidate.artifact.sha256 ===
              input.manualSelection!.candidateArtifactSha256,
        ),
    )
  ) {
    throw new CandidateSelectionContractProblem(
      "selection_manifest.semantic_invalid",
      ["manualSelection.candidate"],
    );
  }
  const previousAuthorityMatches =
    input.previousSelectionManifest !== null &&
    input.previousSelectionManifest.projectId ===
      input.candidateManifest.projectId &&
    input.previousSelectionManifest.sourceId ===
      input.candidateManifest.sourceId &&
    input.previousSelectionManifest.episodeId ===
      input.candidateManifest.episodeId;
  const previousManualByShotId = new Map<string, CandidateSelection>();
  if (previousAuthorityMatches) {
    for (const selection of input.previousSelectionManifest.selections) {
      if (
        selection.selectionMode === "manual" &&
        !previousManualByShotId.has(selection.shotId)
      ) {
        previousManualByShotId.set(selection.shotId, selection);
      }
    }
  }
  const document: SelectionManifestDocument = {
    schemaVersion: 1,
    projectId: input.candidateManifest.projectId,
    sourceId: input.candidateManifest.sourceId,
    episodeId: input.candidateManifest.episodeId,
    revision: input.revision,
    candidateManifestRevision: input.candidateManifest.revision,
    candidateManifestSha256: input.candidateManifestSha256,
    selectionPolicy: "first_successful",
    selections: input.candidateManifest.shots.flatMap((shot) => {
      const requestedManual =
        input.manualSelection?.shotId === shot.shotId
          ? input.manualSelection
          : undefined;
      const previousManual = previousManualByShotId.get(shot.shotId);
      const manual = requestedManual ?? previousManual;
      const manualCandidate =
        manual === undefined
          ? undefined
          : shot.candidates.find(
              (candidate) =>
                shot.generationInputSha256 ===
                  manual.generationInputSha256 &&
                candidate.id === manual.candidateId &&
                candidate.ordinal === manual.candidateOrdinal &&
                candidate.artifact.sha256 ===
                  manual.candidateArtifactSha256,
            );
      const selected =
        manualCandidate ??
        [...shot.candidates].sort(
          (left, right) => left.ordinal - right.ordinal,
        )[0];
      return selected === undefined
        ? []
        : [
            {
              shotId: shot.shotId,
              generationInputSha256: shot.generationInputSha256,
              candidateId: selected.id,
              candidateOrdinal: selected.ordinal,
              candidateArtifactSha256: selected.artifact.sha256,
              selectionMode:
                manualCandidate === undefined ? "default" : "manual",
            },
          ];
    }),
  };
  return assertValidSelectionManifestDocument(document, {
    candidateManifest: input.candidateManifest,
    candidateManifestSha256: input.candidateManifestSha256,
    revision: input.revision,
  });
}

function selectionManifestSemanticIssues(
  document: SelectionManifestDocument,
  expectations: Readonly<SelectionManifestValidationExpectations>,
): string[] {
  const candidateManifest = expectations.candidateManifest;
  const issues: string[] = [];
  if (document.projectId !== candidateManifest.projectId) {
    issues.push("authority.projectId");
  }
  if (document.sourceId !== candidateManifest.sourceId) {
    issues.push("authority.sourceId");
  }
  if (document.episodeId !== candidateManifest.episodeId) {
    issues.push("authority.episodeId");
  }
  if (document.revision !== expectations.revision) {
    issues.push("authority.revision");
  }
  if (document.candidateManifestRevision !== candidateManifest.revision) {
    issues.push("authority.candidateManifestRevision");
  }
  if (
    document.candidateManifestSha256 !== expectations.candidateManifestSha256
  ) {
    issues.push("authority.candidateManifestSha256");
  }

  const selectableShots = candidateManifest.shots.filter(
    ({ candidates }) => candidates.length > 0,
  );
  if (
    document.selections.length !== selectableShots.length ||
    document.selections.some(
      (selection, index) => selection.shotId !== selectableShots[index]?.shotId,
    )
  ) {
    issues.push("selections.coverage");
  }
  const candidateShotById = new Map(
    candidateManifest.shots.map((shot) => [shot.shotId, shot]),
  );
  for (const selection of document.selections) {
    const shot = candidateShotById.get(selection.shotId);
    const selected = shot?.candidates.find(
      (candidate) =>
        candidate.id === selection.candidateId &&
        candidate.ordinal === selection.candidateOrdinal &&
        candidate.artifact.sha256 === selection.candidateArtifactSha256,
    );
    if (
      shot === undefined ||
      shot.generationInputSha256 !== selection.generationInputSha256 ||
      selected === undefined
    ) {
      issues.push(`selections.candidate:${selection.shotId}`);
      continue;
    }
    const firstSuccessfulOrdinal = Math.min(
      ...shot.candidates.map(({ ordinal }) => ordinal),
    );
    if (
      selection.selectionMode === "default" &&
      selection.candidateOrdinal !== firstSuccessfulOrdinal
    ) {
      issues.push(`selections.default:${selection.shotId}`);
    }
  }
  return issues;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

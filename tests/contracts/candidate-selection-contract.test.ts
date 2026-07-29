import { expect, test } from "vitest";

import {
  SELECTION_MANIFEST_CONTRACT_LIMITS,
  assertValidSelectionManifestDocument,
  reconcileSelectionManifest,
} from "../../src/shared/candidate-selection-contract";
import type {
  CandidateImage,
  CandidateImageOrdinal,
  CandidateManifestDocument,
} from "../../src/shared/candidate-image-contract";

const CANDIDATE_MANIFEST_SHA256 = "a".repeat(64);
const GENERATION_INPUT_SHA256 = "b".repeat(64);

test("the first-successful policy defaults to the lowest successful ordinal, not arrival order", () => {
  const candidateManifest = candidateManifestDocument([4, 2]);

  expect(
    reconcileSelectionManifest({
      candidateManifest,
      candidateManifestSha256: CANDIDATE_MANIFEST_SHA256,
      revision: 1,
      previousSelectionManifest: null,
    }),
  ).toEqual({
    schemaVersion: 1,
    projectId: "project_selection_contract",
    sourceId: "source_selection_contract",
    episodeId: "episode_selection_contract",
    revision: 1,
    candidateManifestRevision: 7,
    candidateManifestSha256: CANDIDATE_MANIFEST_SHA256,
    selectionPolicy: "first_successful",
    selections: [
      {
        shotId: "shot_selection_001",
        generationInputSha256: GENERATION_INPUT_SHA256,
        candidateId: "candidate_selection_001_02",
        candidateOrdinal: 2,
        candidateArtifactSha256: "2".repeat(64),
        selectionMode: "default",
      },
    ],
  });
});

test("an explicit manual choice replaces the default with that exact successful Candidate Image", () => {
  const candidateManifest = candidateManifestDocument([4, 2, 1]);

  const reconciled = reconcileSelectionManifest({
    candidateManifest,
    candidateManifestSha256: CANDIDATE_MANIFEST_SHA256,
    revision: 2,
    previousSelectionManifest: null,
    manualSelection: {
      shotId: "shot_selection_001",
      generationInputSha256: GENERATION_INPUT_SHA256,
      candidateId: "candidate_selection_001_04",
      candidateOrdinal: 4,
      candidateArtifactSha256: "4".repeat(64),
    },
  });

  expect(reconciled.selections).toEqual([
    {
      shotId: "shot_selection_001",
      generationInputSha256: GENERATION_INPUT_SHA256,
      candidateId: "candidate_selection_001_04",
      candidateOrdinal: 4,
      candidateArtifactSha256: "4".repeat(64),
      selectionMode: "manual",
    },
  ]);
});

test("a manual choice survives a later Candidate Manifest revision while its exact lineage still exists", () => {
  const previous = reconcileSelectionManifest({
    candidateManifest: candidateManifestDocument([4, 2]),
    candidateManifestSha256: CANDIDATE_MANIFEST_SHA256,
    revision: 2,
    previousSelectionManifest: null,
    manualSelection: {
      shotId: "shot_selection_001",
      generationInputSha256: GENERATION_INPUT_SHA256,
      candidateId: "candidate_selection_001_04",
      candidateOrdinal: 4,
      candidateArtifactSha256: "4".repeat(64),
    },
  });
  const currentCandidates = candidateManifestDocument([4, 2, 1]);
  currentCandidates.revision = 8;

  const current = reconcileSelectionManifest({
    candidateManifest: currentCandidates,
    candidateManifestSha256: "e".repeat(64),
    revision: 3,
    previousSelectionManifest: previous,
  });

  expect(current.selections[0]).toMatchObject({
    candidateId: "candidate_selection_001_04",
    candidateOrdinal: 4,
    candidateArtifactSha256: "4".repeat(64),
    selectionMode: "manual",
  });
});

test("selection reconciliation carries valid manual choices with linear previous-selection reads", () => {
  const shotCount = 256;
  const candidateManifest = multiShotCandidateManifestDocument(shotCount);
  const previous = reconcileSelectionManifest({
    candidateManifest,
    candidateManifestSha256: CANDIDATE_MANIFEST_SHA256,
    revision: 1,
    previousSelectionManifest: null,
  });
  previous.selections = previous.selections.map((selection) => {
    const shot = candidateManifest.shots.find(
      ({ shotId }) => shotId === selection.shotId,
    )!;
    const manualCandidate = shot.candidates.find(({ ordinal }) => ordinal === 4)!;
    return {
      ...selection,
      candidateId: manualCandidate.id,
      candidateOrdinal: manualCandidate.ordinal,
      candidateArtifactSha256: manualCandidate.artifact.sha256,
      selectionMode: "manual" as const,
    };
  });
  let previousSelectionReads = 0;
  previous.selections = new Proxy(previous.selections, {
    get(target, property, receiver) {
      if (typeof property === "string" && /^\d+$/u.test(property)) {
        previousSelectionReads += 1;
      }
      return Reflect.get(target, property, receiver);
    },
  });

  const reconciled = reconcileSelectionManifest({
    candidateManifest: { ...candidateManifest, revision: 8 },
    candidateManifestSha256: "e".repeat(64),
    revision: 2,
    previousSelectionManifest: previous,
  });

  expect(previousSelectionReads).toBeLessThanOrEqual(shotCount * 2);
  expect(reconciled.selections).toHaveLength(shotCount);
  expect(
    reconciled.selections.every(
      ({ candidateOrdinal, selectionMode }) =>
        candidateOrdinal === 4 && selectionMode === "manual",
    ),
  ).toBe(true);
});

test("a Selection Manifest validates against the exact Candidate Manifest authority", () => {
  const candidateManifest = candidateManifestDocument([3, 1]);
  const document = reconcileSelectionManifest({
    candidateManifest,
    candidateManifestSha256: CANDIDATE_MANIFEST_SHA256,
    revision: 1,
    previousSelectionManifest: null,
  });

  expect(
    assertValidSelectionManifestDocument(document, {
      candidateManifest,
      candidateManifestSha256: CANDIDATE_MANIFEST_SHA256,
      revision: 1,
    }),
  ).toBe(document);
});

test("an explicit manual choice is rejected when its Candidate identity is stale", () => {
  const candidateManifest = candidateManifestDocument([1, 4]);

  expect(() =>
    reconcileSelectionManifest({
      candidateManifest,
      candidateManifestSha256: CANDIDATE_MANIFEST_SHA256,
      revision: 2,
      previousSelectionManifest: null,
      manualSelection: {
        shotId: "shot_selection_001",
        generationInputSha256: GENERATION_INPUT_SHA256,
        candidateId: "candidate_selection_001_04",
        candidateOrdinal: 4,
        candidateArtifactSha256: "9".repeat(64),
      },
    }),
  ).toThrowError(
    expect.objectContaining({
      code: "selection_manifest.semantic_invalid",
      issues: ["manualSelection.candidate"],
    }),
  );
});

test("a Selection Manifest rejects an oversized selection collection before Schema traversal", () => {
  const candidateManifest = candidateManifestDocument([1]);
  const document = reconcileSelectionManifest({
    candidateManifest,
    candidateManifestSha256: CANDIDATE_MANIFEST_SHA256,
    revision: 1,
    previousSelectionManifest: null,
  });
  document.selections = new Array(
    SELECTION_MANIFEST_CONTRACT_LIMITS.selections + 1,
  ).fill(document.selections[0]!);

  expect(() =>
    assertValidSelectionManifestDocument(document, {
      candidateManifest,
      candidateManifestSha256: CANDIDATE_MANIFEST_SHA256,
      revision: 1,
    }),
  ).toThrowError(
    expect.objectContaining({
      code: "selection_manifest.resource_limit",
      issues: ["selections"],
    }),
  );
});

test("selection reconciliation refuses a malformed Candidate Manifest authority hash", () => {
  expect(() =>
    reconcileSelectionManifest({
      candidateManifest: candidateManifestDocument([1]),
      candidateManifestSha256: "not-a-sha256",
      revision: 1,
      previousSelectionManifest: null,
    }),
  ).toThrowError(
    expect.objectContaining({ code: "selection_manifest.schema_invalid" }),
  );
});

test("a Selection Manifest bounds untrusted value depth before Schema validation", () => {
  const candidateManifest = candidateManifestDocument([1]);
  const document = reconcileSelectionManifest({
    candidateManifest,
    candidateManifestSha256: CANDIDATE_MANIFEST_SHA256,
    revision: 1,
    previousSelectionManifest: null,
  });
  let nested: unknown = "bounded";
  for (
    let depth = 0;
    depth <= SELECTION_MANIFEST_CONTRACT_LIMITS.valueDepth;
    depth += 1
  ) {
    nested = [nested];
  }
  (document as unknown as Record<string, unknown>).untrusted = nested;

  expect(() =>
    assertValidSelectionManifestDocument(document, {
      candidateManifest,
      candidateManifestSha256: CANDIDATE_MANIFEST_SHA256,
      revision: 1,
    }),
  ).toThrowError(
    expect.objectContaining({
      code: "selection_manifest.resource_limit",
      issues: ["value.structure"],
    }),
  );
});

test("selection reconciliation never carries a manual choice across Episode authority", () => {
  const previous = reconcileSelectionManifest({
    candidateManifest: candidateManifestDocument([4]),
    candidateManifestSha256: CANDIDATE_MANIFEST_SHA256,
    revision: 1,
    previousSelectionManifest: null,
    manualSelection: {
      shotId: "shot_selection_001",
      generationInputSha256: GENERATION_INPUT_SHA256,
      candidateId: "candidate_selection_001_04",
      candidateOrdinal: 4,
      candidateArtifactSha256: "4".repeat(64),
    },
  });
  previous.episodeId = "episode_other";

  const current = reconcileSelectionManifest({
    candidateManifest: candidateManifestDocument([4, 1]),
    candidateManifestSha256: "e".repeat(64),
    revision: 2,
    previousSelectionManifest: previous,
  });

  expect(current.selections[0]).toMatchObject({
    candidateOrdinal: 1,
    selectionMode: "default",
  });
});

function candidateManifestDocument(
  ordinals: readonly CandidateImageOrdinal[],
): CandidateManifestDocument {
  return {
    schemaVersion: 1,
    projectId: "project_selection_contract",
    sourceId: "source_selection_contract",
    episodeId: "episode_selection_contract",
    revision: 7,
    promptManifestRevision: 5,
    promptManifestSha256: "c".repeat(64),
    imageGenerationConfigurationSha256: "d".repeat(64),
    shots: [
      {
        shotId: "shot_selection_001",
        generationInputSha256: GENERATION_INPUT_SHA256,
        candidates: ordinals.map(candidateImage),
      },
    ],
  };
}

function multiShotCandidateManifestDocument(
  shotCount: number,
): CandidateManifestDocument {
  const document = candidateManifestDocument([1, 4]);
  document.shots = Array.from({ length: shotCount }, (_, index) => {
    const suffix = String(index + 1).padStart(4, "0");
    const shotId = `shot_selection_${suffix}`;
    const generationInputSha256 = (index + 1).toString(16).padStart(64, "0");
    return {
      shotId,
      generationInputSha256,
      candidates: ([1, 4] as const).map((ordinal) => {
        const paddedOrdinal = String(ordinal).padStart(2, "0");
        const sha256 = (index * 4 + ordinal)
          .toString(16)
          .padStart(64, "0");
        return {
          id: `candidate_selection_${suffix}_${paddedOrdinal}`,
          ordinal,
          artifact: {
            artifactId: `artifact_shot_selection_${suffix}_candidate_${paddedOrdinal}`,
            relativePath:
              `episodes/episode_selection_contract/images/${shotId}/` +
              `candidate_${paddedOrdinal}.${sha256}.png`,
            sha256,
            mediaType: "image/png" as const,
            bytes: 128,
            width: 1_440,
            height: 2_560,
            downloadedAt: "2026-07-29T00:00:00.000Z",
          },
        };
      }),
    };
  });
  return document;
}

function candidateImage(ordinal: CandidateImageOrdinal): CandidateImage {
  const paddedOrdinal = String(ordinal).padStart(2, "0");
  const sha256 = String(ordinal).repeat(64);
  return {
    id: `candidate_selection_001_${paddedOrdinal}`,
    ordinal,
    artifact: {
      artifactId: `artifact_shot_selection_001_candidate_${paddedOrdinal}`,
      relativePath:
        "episodes/episode_selection_contract/images/shot_selection_001/" +
        `candidate_${paddedOrdinal}.${sha256}.png`,
      sha256,
      mediaType: "image/png",
      bytes: 128,
      width: 1_440,
      height: 2_560,
      downloadedAt: "2026-07-29T00:00:00.000Z",
    },
  };
}

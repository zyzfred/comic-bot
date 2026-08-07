import { expect, test } from "vitest";

import {
  assertValidEpisodeCandidateImagesSnapshot,
  type EpisodeCandidateImagesSnapshot,
} from "../../src/shared/candidate-image-api";

test("the Candidate Images desktop snapshot exposes bounded metadata without host paths", () => {
  const snapshot = candidateImagesSnapshot();

  const projection = assertValidEpisodeCandidateImagesSnapshot(
    snapshot,
    "episode_candidate_api",
  );

  expect(projection).toEqual(snapshot);
  expect(projection).not.toBe(snapshot);
  expect(projection.shots).not.toBe(snapshot.shots);
  expect(projection.shots[0]).not.toBe(snapshot.shots[0]);
  expect(projection.shots[0]!.candidates[0]).not.toBe(
    snapshot.shots[0]!.candidates[0],
  );
  expect(projection.shots[0]!.selection).not.toBe(
    snapshot.shots[0]!.selection,
  );
  expect(JSON.stringify(projection)).not.toMatch(/(?:\/Users\/|stagingPath)/u);
});

test("the Candidate Images desktop snapshot requires a supported Project JiMeng model", () => {
  const missingModel = candidateImagesSnapshot() as unknown as Record<
    string,
    unknown
  >;
  delete missingModel.projectImageModel;
  const unsupportedModel = candidateImagesSnapshot() as unknown as Record<
    string,
    unknown
  >;
  unsupportedModel.projectImageModel = "jimeng-9.9";

  for (const snapshot of [missingModel, unsupportedModel]) {
    expect(() =>
      assertValidEpisodeCandidateImagesSnapshot(
        snapshot,
        "episode_candidate_api",
      ),
    ).toThrowError(TypeError);
  }
});

test("the Candidate Images desktop snapshot accepts JiMeng 5.0 Lite", () => {
  const snapshot = candidateImagesSnapshot();
  snapshot.projectImageModel = "jimeng-5.0-lite";
  snapshot.shots[0]!.model = "jimeng-5.0-lite";

  expect(
    assertValidEpisodeCandidateImagesSnapshot(
      snapshot,
      "episode_candidate_api",
    ),
  ).toMatchObject({
    projectImageModel: "jimeng-5.0-lite",
    shots: [{ model: "jimeng-5.0-lite" }],
  });
});

test("the Candidate Images desktop snapshot keeps the submitted-task capability separate from the failure reason", () => {
  const snapshot = candidateImagesSnapshot();
  snapshot.status = "failed";
  snapshot.completedShotCount = 0;
  snapshot.shots[0] = {
    ...snapshot.shots[0]!,
    status: "failed",
    candidates: [],
    failedOrdinals: [],
    selection: null,
    canContinueSubmittedTask: true,
    problem: { code: "images.task_not_found", retryable: true },
  };

  expect(
    assertValidEpisodeCandidateImagesSnapshot(
      snapshot,
      "episode_candidate_api",
    ).shots[0],
  ).toMatchObject({
    canContinueSubmittedTask: true,
    problem: { code: "images.task_not_found", retryable: true },
  });

  const invalid = structuredClone(snapshot) as unknown as {
    shots: Array<Record<string, unknown>>;
  };
  invalid.shots[0]!.canContinueSubmittedTask = "yes";
  expect(() =>
    assertValidEpisodeCandidateImagesSnapshot(
      invalid,
      "episode_candidate_api",
    ),
  ).toThrowError(TypeError);
});

test("the Candidate Images desktop snapshot rejects an ordinal reported as both saved and failed", () => {
  const snapshot = candidateImagesSnapshot();
  snapshot.shots[0]!.failedOrdinals = [1];

  expect(() =>
    assertValidEpisodeCandidateImagesSnapshot(
      snapshot,
      "episode_candidate_api",
    ),
  ).toThrowError(TypeError);
});

test("the Candidate Images desktop snapshot requires each selection to exactly match one candidate in its Shot", () => {
  const wrongCandidateId = candidateImagesSnapshot();
  wrongCandidateId.shots[0]!.selection!.candidateId =
    "candidate_candidate_api_02";
  const wrongOrdinal = candidateImagesSnapshot();
  wrongOrdinal.shots[0]!.selection!.ordinal = 2;
  const wrongSha256 = candidateImagesSnapshot();
  wrongSha256.shots[0]!.selection!.sha256 = "4".repeat(64);

  for (const snapshot of [wrongCandidateId, wrongOrdinal, wrongSha256]) {
    expect(() =>
      assertValidEpisodeCandidateImagesSnapshot(
        snapshot,
        "episode_candidate_api",
      ),
    ).toThrowError(TypeError);
  }
});

test("the desktop boundary enforces first-successful defaults and Shot-bound Candidate IDs", () => {
  const defaultFour = candidateImagesSnapshot();
  defaultFour.shots[0]!.candidates.push({
    id: "candidate_candidate_api_04",
    ordinal: 4,
    sha256: "4".repeat(64),
    mediaType: "image/png",
    bytes: 1_024,
    width: 1_440,
    height: 2_560,
  });
  defaultFour.shots[0]!.failedOrdinals = [2, 3];
  defaultFour.shots[0]!.selection = {
    candidateId: "candidate_candidate_api_04",
    ordinal: 4,
    sha256: "4".repeat(64),
    mode: "default",
  };
  expect(() =>
    assertValidEpisodeCandidateImagesSnapshot(
      defaultFour,
      "episode_candidate_api",
    ),
  ).toThrowError(TypeError);

  defaultFour.shots[0]!.selection.mode = "manual";
  expect(() =>
    assertValidEpisodeCandidateImagesSnapshot(
      defaultFour,
      "episode_candidate_api",
    ),
  ).not.toThrow();

  const unboundCandidate = candidateImagesSnapshot();
  unboundCandidate.shots[0]!.candidates[0]!.id = "candidate_other_shot_01";
  unboundCandidate.shots[0]!.selection!.candidateId = "candidate_other_shot_01";
  expect(() =>
    assertValidEpisodeCandidateImagesSnapshot(
      unboundCandidate,
      "episode_candidate_api",
    ),
  ).toThrowError(TypeError);
});

test("the Candidate Images desktop snapshot permits no selections without a Selection Manifest revision", () => {
  const retainedSelection = candidateImagesSnapshot();
  retainedSelection.selectionManifestRevision = null;
  expect(() =>
    assertValidEpisodeCandidateImagesSnapshot(
      retainedSelection,
      "episode_candidate_api",
    ),
  ).toThrowError(TypeError);

  const unselected = candidateImagesSnapshot();
  unselected.selectionManifestRevision = null;
  unselected.shots[0]!.selection = null;
  expect(
    assertValidEpisodeCandidateImagesSnapshot(
      unselected,
      "episode_candidate_api",
    ).shots[0]!.selection,
  ).toBeNull();
});

test("the desktop snapshot enforces Prompt, Candidate, and Selection authority hierarchy", () => {
  const selectionWithoutCandidate = candidateImagesSnapshot();
  selectionWithoutCandidate.candidateManifestRevision = null;

  const candidateWithoutPrompt = candidateImagesSnapshot();
  candidateWithoutPrompt.promptManifestRevision = null;

  const candidatesWithoutAuthority = candidateImagesSnapshot();
  candidatesWithoutAuthority.candidateManifestRevision = null;
  candidatesWithoutAuthority.selectionManifestRevision = null;
  candidatesWithoutAuthority.shots[0]!.selection = null;

  const shotWithoutPrompt = candidateImagesSnapshot();
  shotWithoutPrompt.promptManifestRevision = null;
  shotWithoutPrompt.candidateManifestRevision = null;
  shotWithoutPrompt.selectionManifestRevision = null;
  shotWithoutPrompt.status = "not_started";
  shotWithoutPrompt.completedShotCount = 0;
  shotWithoutPrompt.shots[0]!.status = "not_started";
  shotWithoutPrompt.shots[0]!.candidates = [];
  shotWithoutPrompt.shots[0]!.failedOrdinals = [];
  shotWithoutPrompt.shots[0]!.selection = null;

  for (const snapshot of [
    selectionWithoutCandidate,
    candidateWithoutPrompt,
    candidatesWithoutAuthority,
    shotWithoutPrompt,
  ]) {
    expect(() =>
      assertValidEpisodeCandidateImagesSnapshot(
        snapshot,
        "episode_candidate_api",
      ),
    ).toThrowError(TypeError);
  }
});

test("a Selection Manifest revision selects every Shot with candidates and no Shot without candidates", () => {
  const missingSelection = candidateImagesSnapshot();
  missingSelection.shots[0]!.selection = null;
  expect(() =>
    assertValidEpisodeCandidateImagesSnapshot(
      missingSelection,
      "episode_candidate_api",
    ),
  ).toThrowError(TypeError);

  const noCandidate = candidateImagesSnapshot();
  noCandidate.status = "not_started";
  noCandidate.completedShotCount = 0;
  noCandidate.shots[0]!.status = "not_started";
  noCandidate.shots[0]!.candidates = [];
  noCandidate.shots[0]!.failedOrdinals = [];
  noCandidate.shots[0]!.selection = null;
  expect(
    assertValidEpisodeCandidateImagesSnapshot(
      noCandidate,
      "episode_candidate_api",
    ).shots[0]!.selection,
  ).toBeNull();
});

test("the Candidate Images desktop snapshot rejects inconsistent progress and unsafe problem metadata", () => {
  const inconsistent = candidateImagesSnapshot();
  inconsistent.completedShotCount = 0;
  expect(() =>
    assertValidEpisodeCandidateImagesSnapshot(
      inconsistent,
      "episode_candidate_api",
    ),
  ).toThrowError(TypeError);

  const unsafeProblem = candidateImagesSnapshot();
  unsafeProblem.shots[0]!.problem = {
    code: "/Users/private/project.staticcomic",
    retryable: true,
  };
  expect(() =>
    assertValidEpisodeCandidateImagesSnapshot(
      unsafeProblem,
      "episode_candidate_api",
    ),
  ).toThrowError(TypeError);

  const inconsistentTakeover = candidateImagesSnapshot();
  inconsistentTakeover.interaction = {
    id: "interaction_candidate_api",
    shotId: "shot_candidate_api",
    kind: "verification_required",
  };
  expect(() =>
    assertValidEpisodeCandidateImagesSnapshot(
      inconsistentTakeover,
      "episode_candidate_api",
    ),
  ).toThrowError(TypeError);
});

test.each([
  "snapshot",
  "shot",
  "candidate",
  "selection",
  "problem",
  "interaction",
] as const)(
  "the Candidate Images desktop snapshot rejects Utility-only keys on the %s projection",
  (projection) => {
    const snapshot = candidateImagesSnapshotWithUnexpectedKey(projection);

    expect(() =>
      assertValidEpisodeCandidateImagesSnapshot(
        snapshot,
        "episode_candidate_api",
      ),
    ).toThrowError(TypeError);
  },
);

test.each(["shots", "candidates", "failedOrdinals"] as const)(
  "the Candidate Images desktop snapshot rejects Utility-only keys on the %s array",
  (projection) => {
    const snapshot = candidateImagesSnapshot();
    const target =
      projection === "shots"
        ? snapshot.shots
        : snapshot.shots[0]![projection];
    Object.assign(target, {
      stagingPath: "/Users/private/candidate-staging.png",
    });

    expect(() =>
      assertValidEpisodeCandidateImagesSnapshot(
        snapshot,
        "episode_candidate_api",
      ),
    ).toThrowError(TypeError);
  },
);

function candidateImagesSnapshot(): EpisodeCandidateImagesSnapshot {
  return {
    projectRevision: "1".repeat(64),
    projectImageModel: "jimeng-4.6",
    episodeId: "episode_candidate_api",
    promptManifestRevision: 1,
    candidateManifestRevision: 1,
    selectionManifestRevision: 1,
    status: "partial",
    requestedCandidates: 4,
    totalShotCount: 1,
    completedShotCount: 1,
    shots: [
      {
        shotId: "shot_candidate_api",
        prompt: "雪夜城楼上的玄衣剑客",
        negativePrompt: "",
        model: "jimeng-4.6",
        sourceRatio: "9:16",
        generationInputSha256: "2".repeat(64),
        status: "partial",
        attempts: 1,
        candidates: [
          {
            id: "candidate_candidate_api_01",
            ordinal: 1,
            sha256: "3".repeat(64),
            mediaType: "image/png",
            bytes: 1_024,
            width: 1_440,
            height: 2_560,
          },
        ],
        failedOrdinals: [2, 3, 4],
        selection: {
          candidateId: "candidate_candidate_api_01",
          ordinal: 1,
          sha256: "3".repeat(64),
          mode: "default",
        },
        problem: null,
      },
    ],
    interaction: null,
  };
}

function candidateImagesSnapshotWithUnexpectedKey(
  projection:
    | "snapshot"
    | "shot"
    | "candidate"
    | "selection"
    | "problem"
    | "interaction",
): EpisodeCandidateImagesSnapshot {
  const snapshot = candidateImagesSnapshot();
  let target: object;

  if (projection === "snapshot") {
    target = snapshot;
  } else if (projection === "shot") {
    target = snapshot.shots[0]!;
  } else if (projection === "candidate") {
    target = snapshot.shots[0]!.candidates[0]!;
  } else if (projection === "selection") {
    target = snapshot.shots[0]!.selection!;
  } else if (projection === "problem") {
    snapshot.status = "failed";
    snapshot.completedShotCount = 0;
    snapshot.shots[0]!.status = "failed";
    snapshot.shots[0]!.candidates = [];
    snapshot.shots[0]!.failedOrdinals = [];
    snapshot.shots[0]!.selection = null;
    snapshot.shots[0]!.problem = {
      code: "browser.failed",
      retryable: true,
    };
    target = snapshot.shots[0]!.problem;
  } else {
    snapshot.status = "waiting_for_user";
    snapshot.completedShotCount = 0;
    snapshot.shots[0]!.status = "waiting_for_user";
    snapshot.shots[0]!.candidates = [];
    snapshot.shots[0]!.failedOrdinals = [];
    snapshot.shots[0]!.selection = null;
    snapshot.interaction = {
      id: "interaction_candidate_api",
      shotId: "shot_candidate_api",
      kind: "verification_required",
    };
    target = snapshot.interaction;
  }

  Object.assign(target, {
    stagingPath: "/Users/private/candidate-staging.png",
  });
  return snapshot;
}

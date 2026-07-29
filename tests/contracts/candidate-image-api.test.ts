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
  expect(JSON.stringify(projection)).not.toMatch(/(?:\/Users\/|stagingPath)/u);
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
    episodeId: "episode_candidate_api",
    promptManifestRevision: 1,
    candidateManifestRevision: 1,
    status: "partial",
    requestedCandidates: 4,
    totalShotCount: 1,
    completedShotCount: 1,
    shots: [
      {
        shotId: "shot_candidate_api",
        prompt: "雪夜城楼上的玄衣剑客",
        negativePrompt: "文字，水印",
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
        problem: null,
      },
    ],
    interaction: null,
  };
}

function candidateImagesSnapshotWithUnexpectedKey(
  projection: "snapshot" | "shot" | "candidate" | "problem" | "interaction",
): EpisodeCandidateImagesSnapshot {
  const snapshot = candidateImagesSnapshot();
  let target: object;

  if (projection === "snapshot") {
    target = snapshot;
  } else if (projection === "shot") {
    target = snapshot.shots[0]!;
  } else if (projection === "candidate") {
    target = snapshot.shots[0]!.candidates[0]!;
  } else if (projection === "problem") {
    snapshot.status = "failed";
    snapshot.completedShotCount = 0;
    snapshot.shots[0]!.status = "failed";
    snapshot.shots[0]!.candidates = [];
    snapshot.shots[0]!.failedOrdinals = [];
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

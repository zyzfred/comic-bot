import { expect, test } from "vitest";

import {
  CANDIDATE_IMAGE_CONTRACT_LIMITS,
  assertValidCandidateManifestDocument,
  candidateGenerationInputHashes,
  type CandidateManifestDocument,
  type CandidateManifestValidationExpectations,
} from "../../src/shared/candidate-image-contract";

test("Candidate generation hashes the active Prompt and Local References as one canonical input", async () => {
  const hashes = await candidateGenerationInputHashes({
    promptItem: {
      id: "prompt_hash_001",
      shotId: "shot_hash_001",
      prompt: "夜雨中的少女",
      negativePrompt: "模糊",
      characterStateIds: ["character_state_hash"],
      textIdentityIds: ["identity_rain"],
      characterDesignIds: ["character_design_hash"],
      localReferenceIds: ["local_reference_a", "local_reference_b"],
      sourceRatio: "9:16",
      imageModel: "jimeng-4.6",
      quality: "2k",
      userEdited: false,
    },
    referenceArtifacts: [
      {
        id: "local_reference_b",
        relativePath:
          `characters/references/character_design_hash/${"b".repeat(64)}.jpg`,
        sha256: "b".repeat(64),
        mediaType: "image/jpeg",
      },
      {
        id: "local_reference_a",
        relativePath:
          `characters/references/character_design_hash/${"a".repeat(64)}.png`,
        sha256: "a".repeat(64),
        mediaType: "image/png",
      },
    ],
    imageGenerationConfigurationSha256: "9".repeat(64),
    adapterVersion: "jimeng-browser/v1",
    requestedCandidates: 4,
  });

  expect(hashes).toEqual({
    generation_input_sha256:
      "80d9521f608ae69bc3068d8a76a827a5fb7c570eb941fd3b3bbff09ffa4b18bc",
    prompt_item_sha256:
      "5bd351597c26bfeafadd16c65346fbc45c8a275864ddced38551baaf0a80ef14",
    reference_assets_sha256:
      "bafa084d57902404e2292318e16625e3fd21bab3bde81d0a0df9572d0a897fab",
    image_generation_configuration_sha256: "9".repeat(64),
    browser_adapter_sha256:
      "f7ed69eaae83f9738e0b67a80acbc63133c063c19dfc6c15140318a9ddba9394",
    candidate_contract_sha256:
      "803d06e9365c27efa2ecd7ec323f2ee231a6f31df00dcaf7ebb58304f7b06ed3",
  });
});

test("Candidate generation refuses a caller-supplied reference set that differs from the active Prompt", async () => {
  await expect(
    candidateGenerationInputHashes({
      promptItem: {
        id: "prompt_hash_missing",
        shotId: "shot_hash_missing",
        prompt: "雨夜",
        negativePrompt: "",
        characterStateIds: [],
        textIdentityIds: [],
        characterDesignIds: [],
        localReferenceIds: ["local_reference_required"],
        sourceRatio: "9:16",
        imageModel: "jimeng-4.6",
        quality: "2k",
        userEdited: false,
      },
      referenceArtifacts: [],
      imageGenerationConfigurationSha256: "9".repeat(64),
      adapterVersion: "jimeng-browser/v1",
      requestedCandidates: 4,
    }),
  ).rejects.toMatchObject({
    code: "candidate_manifest.semantic_invalid",
    issues: ["generationInput.references"],
  });
});

const SHA = {
  promptManifest: "1".repeat(64),
  generationConfiguration: "2".repeat(64),
  generationInput: "3".repeat(64),
  candidate: "4".repeat(64),
} as const;

test("an Episode Candidate Manifest binds every successful Candidate Image to its generation input", () => {
  const expectations = candidateManifestExpectations();
  const document = candidateManifestDocument();

  expect(assertValidCandidateManifestDocument(document, expectations)).toBe(
    document,
  );
  expect(document.shots[0]!.candidates).toHaveLength(1);
  expect(document.shots[0]!.candidates[0]!.ordinal).toBe(1);
});

test("an in-progress Candidate Manifest keeps a Prompt Shot with no downloaded candidate", () => {
  const document = candidateManifestDocument();
  document.shots[0]!.candidates = [];

  expect(
    assertValidCandidateManifestDocument(
      document,
      candidateManifestExpectations(),
    ),
  ).toBe(document);
});

test("a Shot retains one to four successful PNG or JPEG candidates", () => {
  const document = candidateManifestDocument();
  const first = document.shots[0]!.candidates[0]!;
  for (const ordinal of [2, 3, 4] as const) {
    const sha256 = String(ordinal + 4).repeat(64);
    const jpeg = ordinal === 4;
    document.shots[0]!.candidates.push({
      id: `candidate_contract_001_0${ordinal}`,
      ordinal,
      artifact: {
        ...structuredClone(first.artifact),
        artifactId: `artifact_shot_contract_001_candidate_0${ordinal}`,
        relativePath:
          `episodes/episode_candidate_contract/images/shot_contract_001/` +
          `candidate_0${ordinal}.${sha256}.${jpeg ? "jpg" : "png"}`,
        sha256,
        mediaType: jpeg ? "image/jpeg" : "image/png",
      },
    });
  }

  expect(
    assertValidCandidateManifestDocument(
      document,
      candidateManifestExpectations(),
    ).shots[0]!.candidates.map(({ ordinal }) => ordinal),
  ).toEqual([1, 2, 3, 4]);
});

test("a Shot rejects duplicate successful candidate ordinals", () => {
  const document = candidateManifestDocument();
  document.shots[0]!.candidates.push({
    ...structuredClone(document.shots[0]!.candidates[0]!),
    id: "candidate_contract_001_duplicate",
    artifact: {
      ...structuredClone(document.shots[0]!.candidates[0]!.artifact),
      artifactId: "artifact_shot_contract_001_candidate_duplicate",
    },
  });

  expect(() =>
    assertValidCandidateManifestDocument(
      document,
      candidateManifestExpectations(),
    ),
  ).toThrowError(
    expect.objectContaining<Partial<Error> & { code: string }>({
      code: "candidate_manifest.semantic_invalid",
    }),
  );
});

test.each([
  [
    "Candidate ID",
    (document: CandidateManifestDocument) => {
      document.shots[0]!.candidates[0]!.id = "candidate_other_01";
    },
  ],
  [
    "artifact ID",
    (document: CandidateManifestDocument) => {
      document.shots[0]!.candidates[0]!.artifact.artifactId =
        "artifact_shot_other_candidate_01";
    },
  ],
  [
    "Episode artifact path",
    (document: CandidateManifestDocument) => {
      document.shots[0]!.candidates[0]!.artifact.relativePath =
        document.shots[0]!.candidates[0]!.artifact.relativePath.replace(
          "episode_candidate_contract",
          "episode_other",
        );
    },
  ],
  [
    "Shot artifact path",
    (document: CandidateManifestDocument) => {
      document.shots[0]!.candidates[0]!.artifact.relativePath =
        document.shots[0]!.candidates[0]!.artifact.relativePath.replace(
          "shot_contract_001",
          "shot_other",
        );
    },
  ],
  [
    "ordinal artifact path",
    (document: CandidateManifestDocument) => {
      document.shots[0]!.candidates[0]!.artifact.relativePath =
        document.shots[0]!.candidates[0]!.artifact.relativePath.replace(
          "candidate_01.",
          "candidate_02.",
        );
    },
  ],
  [
    "content hash artifact path",
    (document: CandidateManifestDocument) => {
      document.shots[0]!.candidates[0]!.artifact.relativePath =
        document.shots[0]!.candidates[0]!.artifact.relativePath.replace(
          SHA.candidate,
          "5".repeat(64),
        );
    },
  ],
  [
    "media extension",
    (document: CandidateManifestDocument) => {
      document.shots[0]!.candidates[0]!.artifact.mediaType = "image/jpeg";
    },
  ],
] as const)("a Candidate Image rejects a mismatched %s", (_label, mutate) => {
  const document = candidateManifestDocument();
  mutate(document);

  expect(() =>
    assertValidCandidateManifestDocument(
      document,
      candidateManifestExpectations(),
    ),
  ).toThrowError(
    expect.objectContaining<Partial<Error> & { code: string }>({
      code: "candidate_manifest.semantic_invalid",
    }),
  );
});

test.each([
  [
    "Shot count",
    (document: CandidateManifestDocument) => {
      document.shots = new Array(
        CANDIDATE_IMAGE_CONTRACT_LIMITS.shots + 1,
      ).fill(null) as CandidateManifestDocument["shots"];
    },
  ],
  [
    "candidate count",
    (document: CandidateManifestDocument) => {
      const candidate = document.shots[0]!.candidates[0]!;
      document.shots[0]!.candidates = new Array(
        CANDIDATE_IMAGE_CONTRACT_LIMITS.candidatesPerShot + 1,
      ).fill(candidate);
    },
  ],
  [
    "artifact bytes",
    (document: CandidateManifestDocument) => {
      document.shots[0]!.candidates[0]!.artifact.bytes =
        CANDIDATE_IMAGE_CONTRACT_LIMITS.artifactBytes + 1;
    },
  ],
  [
    "image dimensions",
    (document: CandidateManifestDocument) => {
      document.shots[0]!.candidates[0]!.artifact.height =
        CANDIDATE_IMAGE_CONTRACT_LIMITS.imageDimensionPixels + 1;
    },
  ],
  [
    "nested value depth",
    (document: CandidateManifestDocument) => {
      let nested: unknown = "bounded";
      for (
        let depth = 0;
        depth <= CANDIDATE_IMAGE_CONTRACT_LIMITS.valueDepth;
        depth += 1
      ) {
        nested = [nested];
      }
      (document as unknown as Record<string, unknown>).untrusted = nested;
    },
  ],
] as const)("a Candidate Manifest enforces the %s resource ceiling", (_label, mutate) => {
  const document = candidateManifestDocument();
  mutate(document);

  expect(() =>
    assertValidCandidateManifestDocument(
      document,
      candidateManifestExpectations(),
    ),
  ).toThrowError(
    expect.objectContaining<Partial<Error> & { code: string }>({
      code: "candidate_manifest.resource_limit",
    }),
  );
});

test("a Candidate Manifest covers every expected Prompt Shot exactly once", () => {
  const document = candidateManifestDocument();
  document.shots.push(structuredClone(document.shots[0]!));
  const baseExpectations = candidateManifestExpectations();
  const expectations: CandidateManifestValidationExpectations = {
    ...baseExpectations,
    shotGenerationInputs: [
      ...baseExpectations.shotGenerationInputs,
      {
        shotId: "shot_contract_002",
        generationInputSha256: "6".repeat(64),
      },
    ],
  };

  expect(() =>
    assertValidCandidateManifestDocument(document, expectations),
  ).toThrowError(
    expect.objectContaining<Partial<Error> & { code: string; issues: string[] }>({
      code: "candidate_manifest.semantic_invalid",
      issues: expect.arrayContaining(["shots.coverage"]),
    }),
  );
});

test.each([
  [
    "top-level selection",
    (document: CandidateManifestDocument) => {
      (document as unknown as Record<string, unknown>).selectedCandidateId =
        "candidate_contract_001_01";
    },
  ],
  [
    "Shot selection",
    (document: CandidateManifestDocument) => {
      (
        document.shots[0] as unknown as Record<string, unknown>
      ).selectedCandidateId = "candidate_contract_001_01";
    },
  ],
  [
    "Candidate selection flag",
    (document: CandidateManifestDocument) => {
      (
        document.shots[0]!.candidates[0] as unknown as Record<string, unknown>
      ).selected = true;
    },
  ],
] as const)("the P120 authority excludes %s", (_label, mutate) => {
  const document = candidateManifestDocument();
  mutate(document);

  expect(() =>
    assertValidCandidateManifestDocument(
      document,
      candidateManifestExpectations(),
    ),
  ).toThrowError(
    expect.objectContaining<Partial<Error> & { code: string }>({
      code: "candidate_manifest.schema_invalid",
    }),
  );
});

test.each([
  [
    "provisional schema version",
    (document: CandidateManifestDocument) => {
      (document as unknown as { schemaVersion: number }).schemaVersion = 2;
    },
  ],
  [
    "fifth ordinal",
    (document: CandidateManifestDocument) => {
      (
        document.shots[0]!.candidates[0] as unknown as { ordinal: number }
      ).ordinal = 5;
    },
  ],
  [
    "unsupported media type",
    (document: CandidateManifestDocument) => {
      (
        document.shots[0]!.candidates[0]!.artifact as unknown as {
          mediaType: string;
        }
      ).mediaType = "image/webp";
    },
  ],
  [
    "empty artifact",
    (document: CandidateManifestDocument) => {
      document.shots[0]!.candidates[0]!.artifact.bytes = 0;
    },
  ],
  [
    "fractional dimensions",
    (document: CandidateManifestDocument) => {
      document.shots[0]!.candidates[0]!.artifact.width = 1_536.5;
    },
  ],
  [
    "invalid download time",
    (document: CandidateManifestDocument) => {
      document.shots[0]!.candidates[0]!.artifact.downloadedAt = "today";
    },
  ],
  [
    "unsafe revision",
    (document: CandidateManifestDocument) => {
      document.revision = Number.MAX_SAFE_INTEGER + 1;
    },
  ],
] as const)("a Candidate Manifest rejects an invalid %s", (_label, mutate) => {
  const document = candidateManifestDocument();
  mutate(document);

  expect(() =>
    assertValidCandidateManifestDocument(
      document,
      candidateManifestExpectations(),
    ),
  ).toThrowError(
    expect.objectContaining<Partial<Error> & { code: string }>({
      code: "candidate_manifest.schema_invalid",
    }),
  );
});

function candidateManifestExpectations(): CandidateManifestValidationExpectations {
  return {
    projectId: "project_candidate_contract",
    sourceId: "source_candidate_contract",
    episodeId: "episode_candidate_contract",
    revision: 1,
    promptManifestRevision: 3,
    promptManifestSha256: SHA.promptManifest,
    imageGenerationConfigurationSha256: SHA.generationConfiguration,
    shotGenerationInputs: [
      {
        shotId: "shot_contract_001",
        generationInputSha256: SHA.generationInput,
      },
    ],
  };
}

function candidateManifestDocument(): CandidateManifestDocument {
  return {
    schemaVersion: 1,
    projectId: "project_candidate_contract",
    sourceId: "source_candidate_contract",
    episodeId: "episode_candidate_contract",
    revision: 1,
    promptManifestRevision: 3,
    promptManifestSha256: SHA.promptManifest,
    imageGenerationConfigurationSha256: SHA.generationConfiguration,
    shots: [
      {
        shotId: "shot_contract_001",
        generationInputSha256: SHA.generationInput,
        candidates: [
          {
            id: "candidate_contract_001_01",
            ordinal: 1,
            artifact: {
              artifactId: "artifact_shot_contract_001_candidate_01",
              relativePath:
                `episodes/episode_candidate_contract/images/shot_contract_001/` +
                `candidate_01.${SHA.candidate}.png`,
              sha256: SHA.candidate,
              mediaType: "image/png",
              bytes: 2_048_000,
              width: 1_536,
              height: 2_048,
              downloadedAt: "2026-07-29T08:30:00.000Z",
            },
          },
        ],
      },
    ],
  };
}

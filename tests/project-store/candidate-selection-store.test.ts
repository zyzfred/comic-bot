import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { ProjectStore } from "../../src/project-store/project-store";
import type { CandidateImageStorageWorkObservation } from "../../src/project-store/candidate-image-artifact-verifier";
import {
  candidateGenerationInputHashes,
  type CandidateManifestDocument,
} from "../../src/shared/candidate-image-contract";
import {
  reconcileSelectionManifest,
} from "../../src/shared/candidate-selection-contract";
import type { CharacterDesignCatalogDocument } from "../../src/shared/character-design-contract";
import type {
  PromptManifestDocument,
  StoryboardDocument,
} from "../../src/shared/storyboard-contract";
import { createPromptManifest } from "../../src/shared/storyboard-contract";

const temporaryRoots: string[] = [];
const openStores: ProjectStore[] = [];
const validPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

afterEach(async () => {
  await Promise.all(openStores.splice(0).map((store) => store.close()));
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

test("prepare binds Selection work to the current immutable Candidate Manifest", async () => {
  const fixture = await createCandidateAuthorityFixture();

  const prepared = await fixture.store.prepareEpisodeCandidateSelection(
    fixture.episodeId,
    fixture.projectRevision,
    fixture.candidateManifest.revision,
  );

  expect(prepared).toMatchObject({
    projectId: fixture.projectId,
    sourceId: fixture.sourceId,
    episodeId: fixture.episodeId,
    projectRevision: fixture.projectRevision,
    candidateManifest: {
      document: fixture.candidateManifest,
      relativePath: fixture.candidateManifestRelativePath,
      sha256: fixture.candidateManifestSha256,
    },
    selectionManifest: null,
  });
  await expect(
    fixture.store.readEpisodeSelectionManifest(fixture.episodeId),
  ).resolves.toBeNull();
});

test("a Candidate preview verifies only the requested immutable image", async () => {
  const storageWork: CandidateImageStorageWorkObservation[] = [];
  const pathOperations: string[] = [];
  const fixture = await createCandidateAuthorityFixture({
    onCandidateImageStorageWork(observation) {
      storageWork.push({ ...observation });
    },
    beforeProjectStoragePathOperation(access) {
      pathOperations.push(access.purpose);
    },
  });
  const shot = fixture.candidateManifest.shots[0]!;
  const requested = shot.candidates[0]!;
  const unrelated = shot.candidates[1]!;

  await fixture.store.inspectEpisodeCandidateImageMedia(
    fixture.episodeId,
    shot.shotId,
    requested.id,
  );
  pathOperations.length = 0;
  await fixture.store.inspectEpisodeCandidateImageMedia(
    fixture.episodeId,
    shot.shotId,
    requested.id,
  );

  expect(
    storageWork.filter(({ mode }) => mode === "whole_file_buffer"),
  ).toEqual([
    expect.objectContaining({ relativePath: requested.artifact.relativePath }),
  ]);
  expect(
    storageWork.some(
      ({ relativePath }) => relativePath === unrelated.artifact.relativePath,
    ),
  ).toBe(false);
  expect(pathOperations).toEqual(["candidate_image"]);
});

test("gallery Selection metadata inspection does not read any Candidate Image payload", async () => {
  const storageWork: CandidateImageStorageWorkObservation[] = [];
  const fixture = await createCandidateAuthorityFixture({
    onCandidateImageStorageWork(observation) {
      storageWork.push({ ...observation });
    },
  });

  const selection =
    await fixture.store.inspectEpisodeCandidateSelectionAuthority(
      fixture.episodeId,
      fixture.projectRevision,
      fixture.candidateManifest.revision,
    );

  expect(selection.candidateManifest.document).toEqual(
    fixture.candidateManifest,
  );
  expect(storageWork).toEqual([]);
});

test("publish atomically exposes one immutable Selection Manifest and its derived-state callback", async () => {
  const fixture = await createCandidateAuthorityFixture();
  const document = reconcileSelectionManifest({
    candidateManifest: fixture.candidateManifest,
    candidateManifestSha256: fixture.candidateManifestSha256,
    revision: 1,
    previousSelectionManifest: null,
  });
  let callbackArtifact: unknown;

  const stored = await fixture.store.publishEpisodeSelectionManifest(
    document,
    fixture.projectRevision,
    fixture.candidateManifest.revision,
    async (artifact) => {
      callbackArtifact = artifact;
    },
  );

  expect(stored).toMatchObject({ document });
  expect(stored.relativePath).toBe(
    `episodes/${fixture.episodeId}/images/` +
      `selection-manifest.${stored.sha256}.json`,
  );
  expect(callbackArtifact).toEqual(stored);
  expect(
    fixture.store.inspect().manifest.episodes[0]!.selectionManifest,
  ).toEqual({
    relativePath: stored.relativePath,
    sha256: stored.sha256,
    revision: 1,
    candidateManifestRevision: fixture.candidateManifest.revision,
    candidateManifestSha256: fixture.candidateManifestSha256,
  });
  await expect(
    readFile(join(fixture.packagePath, stored.relativePath), "utf8"),
  ).resolves.toBe(`${JSON.stringify(document, null, 2)}\n`);
  await expect(
    fixture.store.readEpisodeSelectionManifest(fixture.episodeId),
  ).resolves.toEqual(stored);
});

test("Selection publication rejects stale Project, Candidate, and Selection revisions", async () => {
  const fixture = await createCandidateAuthorityFixture();
  const first = reconcileSelectionManifest({
    candidateManifest: fixture.candidateManifest,
    candidateManifestSha256: fixture.candidateManifestSha256,
    revision: 1,
    previousSelectionManifest: null,
  });

  await expect(
    fixture.store.publishEpisodeSelectionManifest(
      first,
      "0".repeat(64),
      fixture.candidateManifest.revision,
    ),
  ).rejects.toMatchObject({ code: "project.revision_stale" });
  await expect(
    fixture.store.publishEpisodeSelectionManifest(
      first,
      fixture.projectRevision,
      fixture.candidateManifest.revision + 1,
    ),
  ).rejects.toMatchObject({ code: "candidate_manifest.revision_stale" });

  await fixture.store.publishEpisodeSelectionManifest(
    first,
    fixture.projectRevision,
    fixture.candidateManifest.revision,
  );
  await expect(
    fixture.store.publishEpisodeSelectionManifest(
      first,
      fixture.store.inspect().revision,
      fixture.candidateManifest.revision,
    ),
  ).rejects.toMatchObject({ code: "selection_manifest.revision_stale" });
});

test("Selection derived-state failure rolls its Project ref back", async () => {
  const fixture = await createCandidateAuthorityFixture();
  const first = reconcileSelectionManifest({
    candidateManifest: fixture.candidateManifest,
    candidateManifestSha256: fixture.candidateManifestSha256,
    revision: 1,
    previousSelectionManifest: null,
  });
  const storedFirst = await fixture.store.publishEpisodeSelectionManifest(
    first,
    fixture.projectRevision,
    fixture.candidateManifest.revision,
  );
  const before = fixture.store.inspect();
  const second = reconcileSelectionManifest({
    candidateManifest: fixture.candidateManifest,
    candidateManifestSha256: fixture.candidateManifestSha256,
    revision: 2,
    previousSelectionManifest: first,
    manualSelection: {
      shotId: fixture.candidateManifest.shots[0]!.shotId,
      generationInputSha256:
        fixture.candidateManifest.shots[0]!.generationInputSha256,
      candidateId: fixture.candidateManifest.shots[0]!.candidates[1]!.id,
      candidateOrdinal:
        fixture.candidateManifest.shots[0]!.candidates[1]!.ordinal,
      candidateArtifactSha256:
        fixture.candidateManifest.shots[0]!.candidates[1]!.artifact.sha256,
    },
  });

  await expect(
    fixture.store.publishEpisodeSelectionManifest(
      second,
      before.revision,
      fixture.candidateManifest.revision,
      async () => {
        throw new Error("derived selection state rejected the publication");
      },
    ),
  ).rejects.toMatchObject({ code: "selection_manifest.save_failed" });

  expect(fixture.store.inspect().revision).toBe(before.revision);
  await expect(
    fixture.store.readEpisodeSelectionManifest(fixture.episodeId),
  ).resolves.toEqual(storedFirst);
});

test("Candidate publication atomically preserves a matching manual Selection", async () => {
  const fixture = await createCandidateAuthorityFixture();
  const previousSelection = manualSecondCandidateSelection(fixture, 1);
  await fixture.store.publishEpisodeSelectionManifest(
    previousSelection,
    fixture.projectRevision,
    fixture.candidateManifest.revision,
  );
  const expectedProjectRevision = fixture.store.inspect().revision;
  stubCandidateGenerationPreparation(fixture, expectedProjectRevision);
  const nextCandidateManifest = {
    ...structuredClone(fixture.candidateManifest),
    revision: 2,
  };
  let callbackSelection: unknown;

  const storedCandidate =
    await fixture.store.publishEpisodeCandidateManifest(
      nextCandidateManifest,
      expectedProjectRevision,
      async (_candidate, selection) => {
        callbackSelection = selection;
      },
    );

  const storedSelection =
    await fixture.store.readEpisodeSelectionManifest(fixture.episodeId);
  expect(storedSelection).not.toBeNull();
  expect(storedSelection!.document).toMatchObject({
    revision: 2,
    candidateManifestRevision: 2,
    candidateManifestSha256: storedCandidate.sha256,
    selections: [
      {
        candidateId: "candidate_selection_store_001_02",
        candidateOrdinal: 2,
        selectionMode: "manual",
      },
    ],
  });
  expect(callbackSelection).toEqual(storedSelection);
  expect(fixture.store.inspect().manifest.episodes[0]).toMatchObject({
    candidateManifest: {
      revision: 2,
      sha256: storedCandidate.sha256,
    },
    selectionManifest: {
      revision: 2,
      candidateManifestRevision: 2,
      candidateManifestSha256: storedCandidate.sha256,
      sha256: storedSelection!.sha256,
    },
  });
});

test("Candidate derived-state failure rolls back both Candidate and Selection refs", async () => {
  const fixture = await createCandidateAuthorityFixture();
  const previousSelectionDocument = manualSecondCandidateSelection(fixture, 1);
  const previousSelection =
    await fixture.store.publishEpisodeSelectionManifest(
      previousSelectionDocument,
      fixture.projectRevision,
      fixture.candidateManifest.revision,
    );
  const before = fixture.store.inspect();
  const previousCandidateReference = structuredClone(
    before.manifest.episodes[0]!.candidateManifest,
  );
  const previousSelectionReference = structuredClone(
    before.manifest.episodes[0]!.selectionManifest,
  );
  stubCandidateGenerationPreparation(fixture, before.revision);

  await expect(
    fixture.store.publishEpisodeCandidateManifest(
      { ...structuredClone(fixture.candidateManifest), revision: 2 },
      before.revision,
      async () => {
        throw new Error("derived state rejected the publication");
      },
    ),
  ).rejects.toMatchObject({ code: "candidate_manifest.save_failed" });

  expect(fixture.store.inspect()).toMatchObject({
    revision: before.revision,
    manifest: {
      episodes: [
        {
          candidateManifest: previousCandidateReference,
          selectionManifest: previousSelectionReference,
        },
      ],
    },
  });
  await expect(
    fixture.store.readEpisodeSelectionManifest(fixture.episodeId),
  ).resolves.toEqual(previousSelection);
});

type CandidateAuthorityFixture = Awaited<
  ReturnType<typeof createCandidateAuthorityFixture>
>;

function manualSecondCandidateSelection(
  fixture: CandidateAuthorityFixture,
  revision: number,
) {
  const shot = fixture.candidateManifest.shots[0]!;
  const candidate = shot.candidates[1]!;
  return reconcileSelectionManifest({
    candidateManifest: fixture.candidateManifest,
    candidateManifestSha256: fixture.candidateManifestSha256,
    revision,
    previousSelectionManifest: null,
    manualSelection: {
      shotId: shot.shotId,
      generationInputSha256: shot.generationInputSha256,
      candidateId: candidate.id,
      candidateOrdinal: candidate.ordinal,
      candidateArtifactSha256: candidate.artifact.sha256,
    },
  });
}

function stubCandidateGenerationPreparation(
  fixture: CandidateAuthorityFixture,
  projectRevision: string,
): void {
  fixture.store.prepareEpisodeCandidateGeneration = async () => ({
    projectId: fixture.projectId,
    sourceId: fixture.sourceId,
    episodeId: fixture.episodeId,
    projectRevision,
    projectIdentity: {
      projectId: fixture.projectId,
      device: "fixture-device",
      inode: "fixture-inode",
    },
    promptManifest: {
      document: fixture.promptManifest,
      relativePath: fixture.promptManifestRelativePath,
      sha256: fixture.promptManifestSha256,
    },
    imageGenerationConfigurationSha256:
      fixture.generationConfigurationSha256,
    shotGenerationInputs: [
      {
        shotId: fixture.candidateManifest.shots[0]!.shotId,
        inputHashes: fixture.generationInputHashes,
      },
    ],
    referenceArtifactsById: {},
    continuityReferenceArtifactsByShotId: {},
    candidateManifest: {
      document: fixture.candidateManifest,
      relativePath: fixture.candidateManifestRelativePath,
      sha256: fixture.candidateManifestSha256,
    },
  });
}

async function createCandidateAuthorityFixture(
  fileSystemBoundary: ConstructorParameters<typeof ProjectStore>[0] = {},
) {
  const temporaryRoot = await mkdtemp(
    join(tmpdir(), "static-comic-selection-store-"),
  );
  temporaryRoots.push(temporaryRoot);
  const packagePath = join(temporaryRoot, "选图权威.staticcomic");
  const store = new ProjectStore(fileSystemBoundary);
  openStores.push(store);
  const open = await store.create({
    packagePath,
    title: "选图权威",
    primaryAspectRatio: "9:16",
  });

  const projectId = open.manifest.id;
  const sourceId = "source_selection_store";
  const episodeId = "episode_selection_store";
  const shotId = "shot_selection_store_001";
  const sourceSha256 = "1".repeat(64);
  const episodeSha256 = "3".repeat(64);
  const timelineSha256 = "4".repeat(64);
  const srtSha256 = "5".repeat(64);
  const beatMapSha256 = "6".repeat(64);
  const roughMixSha256 = "7".repeat(64);
  const analysisCacheKey = "8".repeat(64);
  const analysisConfigurationKey = "9".repeat(64);
  const analysisSha256 = "a".repeat(64);
  const characterStateId = "character_state_selection_store_hero";
  const characterDesignId = "character_design_selection_store_hero";
  const characterCatalog: CharacterDesignCatalogDocument = {
    schemaVersion: 1,
    projectId,
    sourceId,
    sourceSha256,
    analysisSha256,
    agentRunId: "agent_run_selection_store_characters",
    revision: 1,
    protagonists: [
      {
        id: "character_selection_store_hero",
        name: "少年",
        aliases: [],
        states: [
          {
            id: characterStateId,
            label: "常服",
            triggerDescription: "默认形象",
            clothingDescription: "青色长衫",
            characterDesignId,
          },
        ],
      },
    ],
    characterDesigns: [
      {
        id: characterDesignId,
        stateId: characterStateId,
        identityPrompt: "黑发少年，青色长衫",
        localReferences: [],
        approvalStatus: "approved",
        userEdited: false,
      },
    ],
    textIdentities: [],
  };
  const serializedCharacterCatalog =
    `${JSON.stringify(characterCatalog, null, 2)}\n`;
  const characterDesignsSha256 = sha256(serializedCharacterCatalog);
  const characterDesignsPath =
    `characters/${sourceId}.${sourceSha256}.` +
    `${characterDesignsSha256}.character-designs.json`;
  const storyboard: StoryboardDocument = {
    schemaVersion: 1,
    projectId,
    sourceId,
    episodeId,
    timelineSha256,
    beatMapSha256,
    characterDesignsSha256,
    agentRunId: "agent_run_selection_store_storyboard",
    revision: 1,
    approvalStatus: "approved",
    fps: 30,
    durationFrames: 9_000,
    primaryAspectRatio: "9:16",
    allowedSourceRatios: ["9:16"],
    shots: [
      {
        id: shotId,
        startFrame: 0,
        endFrame: 9_000,
        narrationSegmentIds: ["narration_segment_selection_store_001"],
        narrativeBeat: "少年抬头",
        visualDescription: "少年站在山门前抬头。",
        scene: "山门",
        characters: ["少年"],
        action: "抬头",
        expression: "坚定",
        composition: "中景",
        lighting: "晨光",
        props: [],
        characterStateIds: [characterStateId],
        textIdentityIds: [],
        sourceRatio: "9:16",
        motion: {
          type: "slow_push_in",
          startCrop: { x: 0, y: 0, width: 1, height: 1 },
          endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
          easing: "ease_in_out",
        },
        userEdited: false,
      },
    ],
  };
  const serializedStoryboard = `${JSON.stringify(storyboard, null, 2)}\n`;
  const storyboardSha256 = sha256(serializedStoryboard);
  const storyboardRelativePath =
    `episodes/${episodeId}/storyboard/storyboard.${storyboardSha256}.json`;
  const generationConfigurationSha256 = canonicalSha256({
    model: open.manifest.imageGeneration.model,
    quality: open.manifest.imageGeneration.quality,
    stylePrefix:
      open.manifest.imageGeneration.stylePrefix ?? "二次元仙侠世界",
    allowedSourceRatios: open.manifest.imageGeneration.allowedSourceRatios,
  });
  const promptManifest: PromptManifestDocument = createPromptManifest(
    {
      schemaVersion: 1,
      projectId,
      sourceId,
      episodeId,
      storyboardSha256,
      characterDesignsSha256,
      imageGenerationConfigurationSha256: generationConfigurationSha256,
      agentRunId: "agent_run_selection_store_prompt",
      prompts: [
        {
          id: "prompt_selection_store_001",
          shotId,
          prompt: "黑发少年身穿青色长衫，站在山门前。",
          negativePrompt: "",
          characterStateIds: [characterStateId],
          textIdentityIds: [],
        },
      ],
    },
    {
      storyboard,
      characterCatalog,
      projectImageGeneration: {
        model: open.manifest.imageGeneration.model,
        quality: "2k",
        stylePrefix:
          open.manifest.imageGeneration.stylePrefix ?? "二次元仙侠世界",
        allowedSourceRatios:
          open.manifest.imageGeneration.allowedSourceRatios,
      },
    },
  );
  const serializedPromptManifest =
    `${JSON.stringify(promptManifest, null, 2)}\n`;
  const promptManifestSha256 = sha256(serializedPromptManifest);
  const promptManifestRelativePath =
    `episodes/${episodeId}/storyboard/` +
    `prompt-manifest.${promptManifestSha256}.json`;
  const generationInputHashes = await candidateGenerationInputHashes({
    promptItem: promptManifest.prompts[0]!,
    referenceArtifacts: [],
    imageGenerationConfigurationSha256: generationConfigurationSha256,
    adapterVersion: "jimeng-browser/v1",
    requestedCandidates: 4,
  });
  const generationInputSha256 = generationInputHashes.generation_input_sha256;
  const candidateSha256 = sha256(validPng);
  const candidateRelativePath =
    `episodes/${episodeId}/images/${shotId}/` +
    `candidate_01.${candidateSha256}.png`;
  const secondCandidateRelativePath =
    `episodes/${episodeId}/images/${shotId}/` +
    `candidate_02.${candidateSha256}.png`;
  const candidateManifest: CandidateManifestDocument = {
    schemaVersion: 1,
    projectId,
    sourceId,
    episodeId,
    revision: 1,
    promptManifestRevision: 1,
    promptManifestSha256,
    imageGenerationConfigurationSha256: generationConfigurationSha256,
    shots: [
      {
        shotId,
        generationInputSha256,
        candidates: [
          {
            id: "candidate_selection_store_001_01",
            ordinal: 1,
            artifact: {
              artifactId: `artifact_${shotId}_candidate_01`,
              relativePath: candidateRelativePath,
              sha256: candidateSha256,
              mediaType: "image/png",
              bytes: validPng.byteLength,
              width: 1,
              height: 1,
              downloadedAt: "2026-07-29T00:00:00.000Z",
            },
          },
          {
            id: "candidate_selection_store_001_02",
            ordinal: 2,
            artifact: {
              artifactId: `artifact_${shotId}_candidate_02`,
              relativePath: secondCandidateRelativePath,
              sha256: candidateSha256,
              mediaType: "image/png",
              bytes: validPng.byteLength,
              width: 1,
              height: 1,
              downloadedAt: "2026-07-29T00:00:00.000Z",
            },
          },
        ],
      },
    ],
  };
  const serializedCandidateManifest = `${JSON.stringify(candidateManifest, null, 2)}\n`;
  const candidateManifestSha256 = sha256(serializedCandidateManifest);
  const candidateManifestRelativePath =
    `episodes/${episodeId}/images/` +
    `candidate-manifest.${candidateManifestSha256}.json`;

  await Promise.all([
    mkdir(join(packagePath, `episodes/${episodeId}/images/${shotId}`), {
      recursive: true,
    }),
    mkdir(join(packagePath, `episodes/${episodeId}/storyboard`), {
      recursive: true,
    }),
  ]);
  await Promise.all([
    writeFile(join(packagePath, characterDesignsPath), serializedCharacterCatalog),
    writeFile(join(packagePath, storyboardRelativePath), serializedStoryboard),
    writeFile(join(packagePath, promptManifestRelativePath), serializedPromptManifest),
    writeFile(join(packagePath, candidateRelativePath), validPng),
    writeFile(join(packagePath, secondCandidateRelativePath), validPng),
    writeFile(
      join(packagePath, candidateManifestRelativePath),
      serializedCandidateManifest,
    ),
  ]);

  open.manifest.sources.push({
    id: sourceId,
    relativePath: `sources/${sourceId}.${sourceSha256}.txt`,
    originalFilename: "selection.txt",
    sha256: sourceSha256,
    importedAt: "2026-07-29T00:00:00.000Z",
    analysisPath:
      `sources/analysis/${sourceId}.${analysisCacheKey}.` +
      `${analysisSha256}.analysis.json`,
    analysisCacheKey,
    analysisConfigurationKey,
    characterDesignsPath,
    characterDesignsSha256,
  });
  open.manifest.episodes.push({
    id: episodeId,
    sourceId,
    relativePath: `episodes/${episodeId}/episode.${episodeSha256}.json`,
    episodeSha256,
    timelinePath: `episodes/${episodeId}/timeline.${timelineSha256}.json`,
    timelineSha256,
    srtPath: `episodes/${episodeId}/subtitles.${srtSha256}.srt`,
    srtSha256,
    ordinal: 1,
    status: "ready",
    actualDurationFrames: 9_000,
    manualPaddingFrames: 0,
    sourceStartFrame: 0,
    sourceEndFrame: 9_000,
    timelineRevision: 1,
    bgm: {
      beatMapPath: `episodes/${episodeId}/bgm/beat-map.${beatMapSha256}.json`,
      beatMapSha256,
      roughMix: {
        relativePath:
          `episodes/${episodeId}/bgm/rough-mix.${roughMixSha256}.wav`,
        sha256: roughMixSha256,
        mediaType: "audio/wav",
        durationFrames: 9_000,
        sampleRateHz: 48_000,
        channels: 2,
        integratedLoudnessLufs: -18,
      },
    },
    storyboard: {
      relativePath: storyboardRelativePath,
      sha256: storyboardSha256,
      revision: 1,
      timelineSha256,
      beatMapSha256,
      characterDesignsSha256,
      approvalStatus: "approved",
    },
    promptManifest: {
      relativePath: promptManifestRelativePath,
      sha256: promptManifestSha256,
      revision: 1,
      storyboardSha256,
      characterDesignsSha256,
      imageGenerationConfigurationSha256: generationConfigurationSha256,
    },
    candidateManifest: {
      relativePath: candidateManifestRelativePath,
      sha256: candidateManifestSha256,
      revision: candidateManifest.revision,
      promptManifestRevision: candidateManifest.promptManifestRevision,
      promptManifestSha256: candidateManifest.promptManifestSha256,
      imageGenerationConfigurationSha256:
        candidateManifest.imageGenerationConfigurationSha256,
    },
  });

  return {
    store,
    packagePath,
    projectId,
    sourceId,
    episodeId,
    projectRevision: open.revision,
    candidateManifest,
    candidateManifestRelativePath,
    candidateManifestSha256,
    generationInputHashes,
    generationConfigurationSha256,
    promptManifest,
    promptManifestRelativePath,
    promptManifestSha256,
  };
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalSha256(value: unknown): string {
  return sha256(JSON.stringify(sortCanonicalValue(value)));
}

function sortCanonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortCanonicalValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right, "en"))
        .map(([key, child]) => [key, sortCanonicalValue(child)]),
    );
  }
  return value;
}

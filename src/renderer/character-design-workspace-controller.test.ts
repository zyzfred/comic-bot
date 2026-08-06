import { expect, test, vi } from "vitest";

import type {
  CharacterDesignDesktopMutationResult,
  CharacterReferenceImageRequest,
} from "../shared/desktop-api";
import type {
  CharacterDesignsSnapshot,
  LocalReference,
} from "../shared/character-design-contract";
import {
  abandonCharacterReference as abandonCharacterReferenceRequest,
  characterReferencePreviewContextKey,
  characterReferencePreviewRequests,
  commitCharacterDesignChange,
  continueCharacterReference as continueCharacterReferenceRequest,
  createManualCharacterDesign,
  createCharacterReferencePreview,
  generateCharacterReference as generateCharacterReferenceRequest,
  isCharacterOperationContextCurrent,
  loadCharacterReferencePreviews,
  maximumVisibleCharacterReferencePreviews,
  replaceCharacterReferencePreviews,
} from "./character-design-workspace-controller";

function reference(index: number): LocalReference {
  const digest = index.toString(16).padStart(64, "0");
  return {
    id: `local_reference_${index}`,
    relativePath:
      `characters/references/character_design_first/${digest}.png`,
    sha256: digest,
    mediaType: "image/png",
  };
}

function catalogSnapshot(
  referenceCount = 64,
  designCount = 32,
): CharacterDesignsSnapshot {
  const designIds = Array.from({ length: designCount }, (_, index) =>
    index === 0 ? "character_design_first" : `character_design_${index + 1}`,
  );
  return {
    sourceId: "source_fixture",
    status: "ready",
    problem: null,
    catalog: {
      schemaVersion: 1,
      projectId: "project_fixture",
      sourceId: "source_fixture",
      sourceSha256: "a".repeat(64),
      analysisSha256: "b".repeat(64),
      agentRunId: "agent_run_fixture",
      revision: 7,
      protagonists: [
        {
          id: "character_first",
          name: "主角",
          aliases: [],
          states: designIds.map((characterDesignId, index) => ({
            id:
              index === 0
                ? "character_state_first"
                : `character_state_${index + 1}`,
            label: index === 0 ? "当前" : `状态 ${index + 1}`,
            triggerDescription: `状态 ${index + 1} 的触发条件`,
            characterDesignId,
          })),
        },
      ],
      characterDesigns: designIds.map((id, designIndex) => ({
        id,
        stateId:
          designIndex === 0
            ? "character_state_first"
            : `character_state_${designIndex + 1}`,
        identityPrompt: `主角状态 ${designIndex + 1} 形象`,
        localReferences: Array.from({ length: referenceCount }, (_, index) =>
          reference(designIndex * 1_000 + index + 1),
        ),
        approvalStatus: "approved" as const,
        userEdited: true,
      })),
      textIdentities: [],
    },
  };
}

test("a catalog change reads the latest project revision before crossing the desktop boundary", async () => {
  const mutation: CharacterDesignDesktopMutationResult = {
    snapshot: {
      sourceId: "source_fixture",
      status: "ready",
      catalog: null,
      problem: null,
    },
    invalidation: {
      promptIds: ["prompt_1"],
      imageJobIds: [],
      candidateSelectionIds: [],
      renderIds: [],
    },
  };
  const getProjectSources = vi.fn().mockResolvedValue({
    ok: true,
    value: { revision: "a".repeat(64), sources: [] },
  });
  const changeCharacterDesigns = vi.fn().mockResolvedValue({
    ok: true,
    value: mutation,
  });
  const change = {
    type: "character_design.set" as const,
    characterDesignId: "character_design_young",
    approvalStatus: "approved" as const,
  };

  await expect(
    commitCharacterDesignChange(
      { getProjectSources, changeCharacterDesigns },
      {
        sourceId: "source_fixture",
        expectedCatalogRevision: 4,
        change,
      },
    ),
  ).resolves.toEqual({ ok: true, value: mutation });
  expect(changeCharacterDesigns).toHaveBeenCalledWith({
    sourceId: "source_fixture",
    expectedProjectRevision: "a".repeat(64),
    expectedCatalogRevision: 4,
    change,
  });
});

test("a manual Character Design reads the latest Project revision before crossing the desktop boundary", async () => {
  const mutation: CharacterDesignDesktopMutationResult = {
    snapshot: {
      sourceId: "source_fixture",
      status: "unapproved",
      catalog: null,
      problem: null,
    },
    invalidation: {
      promptIds: [],
      imageJobIds: [],
      candidateSelectionIds: [],
      renderIds: [],
    },
  };
  const getProjectSources = vi.fn().mockResolvedValue({
    ok: true,
    value: { revision: "a".repeat(64), sources: [] },
  });
  const createManualCharacterDesigns = vi.fn().mockResolvedValue({
    ok: true,
    value: mutation,
  });
  const draft = {
    name: "阿青",
    stateLabel: "初入江湖",
    triggerDescription: "第一集至拜入宗门前",
    ageDescription: "十六岁",
    identityPrompt: "清瘦少年，黑色束发，背负竹剑",
    referencePrompt:
      "2D 中国仙侠风，白色背景，正面，全身站姿，完整脚部，人物居中，无文字，无水印",
  };

  await expect(
    createManualCharacterDesign(
      { getProjectSources, createManualCharacterDesigns },
      { sourceId: "source_fixture", draft },
    ),
  ).resolves.toEqual({ ok: true, value: mutation });
  expect(createManualCharacterDesigns).toHaveBeenCalledWith({
    sourceId: "source_fixture",
    expectedProjectRevision: "a".repeat(64),
    draft,
  });
});

test("a Character Reference generation, continuation, and explicit recovery end read the latest Project revision", async () => {
  const snapshot: CharacterDesignsSnapshot = {
    sourceId: "source_fixture",
    status: "unapproved",
    catalog: null,
    problem: null,
  };
  const getProjectSources = vi.fn().mockResolvedValue({
    ok: true,
    value: { revision: "f".repeat(64), sources: [] },
  });
  const generateCharacterReference = vi.fn().mockResolvedValue({
    ok: true,
    value: snapshot,
  });
  const continueCharacterReference = vi.fn().mockResolvedValue({
    ok: true,
    value: snapshot,
  });
  const abandonCharacterReference = vi.fn().mockResolvedValue({
    ok: true,
    value: snapshot,
  });
  const request = {
    sourceId: "source_fixture",
    characterDesignId: "character_design_young",
    expectedCatalogRevision: 3,
  };
  const boundary = {
    getProjectSources,
    generateCharacterReference,
    continueCharacterReference,
    abandonCharacterReference,
  };

  await expect(
    generateCharacterReferenceRequest(boundary, request),
  ).resolves.toEqual({ ok: true, value: snapshot });
  await expect(
    continueCharacterReferenceRequest(boundary, request),
  ).resolves.toEqual({ ok: true, value: snapshot });
  await expect(
    abandonCharacterReferenceRequest(boundary, request),
  ).resolves.toEqual({ ok: true, value: snapshot });
  expect(generateCharacterReference).toHaveBeenCalledWith({
    ...request,
    expectedProjectRevision: "f".repeat(64),
  });
  expect(continueCharacterReference).toHaveBeenCalledWith({
    ...request,
    expectedProjectRevision: "f".repeat(64),
  });
  expect(abandonCharacterReference).toHaveBeenCalledWith({
    ...request,
    expectedProjectRevision: "f".repeat(64),
  });
});

test("a reference preview becomes a disposable object URL without exposing a project path", async () => {
  const getCharacterReferenceImage = vi.fn().mockResolvedValue({
    ok: true,
    value: {
      mediaType: "image/png",
      imageBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    },
  });
  const createObjectURL = vi.fn().mockReturnValue("blob:local-reference");
  const revokeObjectURL = vi.fn();

  const result = await createCharacterReferencePreview(
    { getCharacterReferenceImage },
    {
      sourceId: "source_fixture",
      characterDesignId: "character_design_young",
      referenceId: "local_reference_young_1",
    },
    { createObjectURL, revokeObjectURL },
  );

  expect(result?.url).toBe("blob:local-reference");
  expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
  result?.dispose();
  result?.dispose();
  expect(revokeObjectURL).toHaveBeenCalledTimes(1);
  expect(getCharacterReferenceImage).toHaveBeenCalledWith({
    sourceId: "source_fixture",
    characterDesignId: "character_design_young",
    referenceId: "local_reference_young_1",
  });
  expect(JSON.stringify(result)).not.toContain("staticcomic");
});

test("a Character Reference IPC problem becomes an explicit failed preview state", async () => {
  const request: CharacterReferenceImageRequest = {
    sourceId: "source_fixture",
    characterDesignId: "character_design_young",
    referenceId: "local_reference_young_1",
  };
  const getCharacterReferenceImage = vi.fn().mockResolvedValue({
    ok: false,
    problem: { code: "character_reference.preview_unavailable" },
  });

  await expect(
    loadCharacterReferencePreviews([request], (current) =>
      createCharacterReferencePreview({ getCharacterReferenceImage }, current),
    ),
  ).resolves.toEqual([
    {
      referenceId: request.referenceId,
      status: "failed",
      preview: null,
    },
  ]);
});

test("a thrown Character Reference request becomes the same failed state without exposing the exception", async () => {
  const request: CharacterReferenceImageRequest = {
    sourceId: "source_fixture",
    characterDesignId: "character_design_young",
    referenceId: "local_reference_young_2",
  };

  const rawFailure = "raw local path must stay private";
  const result = await loadCharacterReferencePreviews([request], async () => {
    throw new Error(rawFailure);
  });

  expect(result).toEqual([
    {
      referenceId: request.referenceId,
      status: "failed",
      preview: null,
    },
  ]);
  expect(JSON.stringify(result)).not.toContain(rawFailure);
});

test("a late Character Design operation cannot update a different Source or Project revision", () => {
  const started = {
    projectRevision: "a".repeat(64),
    sourceId: "source_first",
    requestId: 4,
  };

  expect(isCharacterOperationContextCurrent(started, started)).toBe(true);
  expect(
    isCharacterOperationContextCurrent(started, {
      ...started,
      sourceId: "source_second",
    }),
  ).toBe(false);
  expect(
    isCharacterOperationContextCurrent(started, {
      ...started,
      projectRevision: "b".repeat(64),
    }),
  ).toBe(false);
  expect(
    isCharacterOperationContextCurrent(started, {
      ...started,
      requestId: 5,
    }),
  ).toBe(false);
});

test("a maximum-size catalog requests only the selected design's bounded first previews", () => {
  const snapshot = catalogSnapshot();
  expect(
    snapshot.catalog!.characterDesigns.reduce(
      (count, design) => count + design.localReferences.length,
      0,
    ),
  ).toBe(2_048);
  const requests = characterReferencePreviewRequests(snapshot, {
    kind: "character_design",
    id: "character_design_first",
  });

  expect(requests).toHaveLength(maximumVisibleCharacterReferencePreviews);
  expect(requests).toEqual(
    Array.from(
      { length: maximumVisibleCharacterReferencePreviews },
      (_, index) => ({
        sourceId: "source_fixture",
        characterDesignId: "character_design_first",
        referenceId: `local_reference_${index + 1}`,
      }),
    ),
  );
});

test("a selected Local Reference outside the first four stays in the bounded preview set", () => {
  const snapshot = catalogSnapshot(8, 1);
  const selectedReference = snapshot.catalog!.characterDesigns[0]!
    .localReferences[7]!;
  snapshot.catalog!.characterDesigns[0] = {
    ...snapshot.catalog!.characterDesigns[0]!,
    selectedLocalReferenceId: selectedReference.id,
  };

  const requests = characterReferencePreviewRequests(snapshot, {
    kind: "character_design",
    id: "character_design_first",
  });

  expect(requests).toHaveLength(maximumVisibleCharacterReferencePreviews);
  expect(requests.map(({ referenceId }) => referenceId)).toEqual([
    "local_reference_1",
    "local_reference_2",
    "local_reference_3",
    selectedReference.id,
  ]);
  expect(
    JSON.parse(
      characterReferencePreviewContextKey(
        "a".repeat(64),
        snapshot,
        { kind: "character_design", id: "character_design_first" },
      ),
    ).references.at(-1),
  ).toEqual({ id: selectedReference.id, sha256: selectedReference.sha256 });
});

test("reference previews load with at most two byte requests in flight", async () => {
  const requests: CharacterReferenceImageRequest[] = Array.from(
    { length: maximumVisibleCharacterReferencePreviews },
    (_, index) => ({
      sourceId: "source_fixture",
      characterDesignId: "character_design_first",
      referenceId: `local_reference_${index + 1}`,
    }),
  );
  let active = 0;
  let maximumActive = 0;
  const releases: Array<() => void> = [];
  const loading = loadCharacterReferencePreviews(
    requests,
    async (request) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise<void>((resolve) => releases.push(resolve));
      active -= 1;
      return { url: `blob:${request.referenceId}`, dispose: vi.fn() };
    },
  );

  await vi.waitFor(() => expect(releases).toHaveLength(2));
  releases.shift()!();
  releases.shift()!();
  await vi.waitFor(() => expect(releases).toHaveLength(2));
  releases.shift()!();
  releases.shift()!();

  await expect(loading).resolves.toHaveLength(
    maximumVisibleCharacterReferencePreviews,
  );
  expect(maximumActive).toBe(2);
});

test("switching Projects with the same Source and catalog revision revokes old preview URLs", () => {
  const snapshot = catalogSnapshot(1);
  const selection = {
    kind: "character_design" as const,
    id: "character_design_first",
  };
  const firstKey = characterReferencePreviewContextKey(
    "a".repeat(64),
    snapshot,
    selection,
  );
  const secondKey = characterReferencePreviewContextKey(
    "b".repeat(64),
    snapshot,
    selection,
  );
  const dispose = vi.fn();

  expect(secondKey).not.toBe(firstKey);
  expect(
    replaceCharacterReferencePreviews(
      [{ url: "blob:first-project", dispose }],
      [],
    ),
  ).toEqual([]);
  expect(dispose).toHaveBeenCalledOnce();
});

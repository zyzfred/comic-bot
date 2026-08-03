import { describe, expect, it } from "vitest";

import {
  CharacterDesignContractProblem,
  assertValidCharacterDesignCatalog,
  assertValidCharacterDesignerOutput,
  characterIdentityInvalidationImpact,
  characterReferenceGenerationPrompt,
  applyCharacterDesignCatalogChange,
  createCharacterDesignCatalog,
  resolveVisualIdentity,
  type CharacterDesignCatalogDocument,
  type CharacterDesignerOutputDocument,
} from "../../src/shared/character-design-contract";

const catalog: CharacterDesignCatalogDocument = {
  schemaVersion: 1,
  projectId: "project_01",
  sourceId: "source_01",
  sourceSha256: "a".repeat(64),
  analysisSha256: "b".repeat(64),
  agentRunId: "agent_run_01",
  revision: 1,
  protagonists: [
    {
      id: "character_hero",
      name: "阿青",
      aliases: [],
      states: [
        {
          id: "character_state_young",
          label: "少年",
          triggerDescription: "故事开篇至成年以前",
          ageDescription: "十五岁",
          characterDesignId: "character_design_young",
        },
        {
          id: "character_state_armored",
          label: "披甲",
          triggerDescription: "入伍以后",
          clothingDescription: "玄色轻甲",
          characterDesignId: "character_design_armored",
        },
      ],
    },
  ],
  characterDesigns: [
    {
      id: "character_design_young",
      stateId: "character_state_young",
      identityPrompt: "清瘦少年，束发，青布短衫",
      localReferences: [
        {
          id: "local_reference_young",
          relativePath:
            `characters/references/character_design_young/` +
            `${"c".repeat(64)}.png`,
          sha256: "c".repeat(64),
          mediaType: "image/png",
        },
      ],
      approvalStatus: "approved",
      userEdited: false,
    },
    {
      id: "character_design_armored",
      stateId: "character_state_armored",
      identityPrompt: "青年将领，束发，玄色轻甲",
      localReferences: [],
      approvalStatus: "approved",
      userEdited: false,
    },
  ],
  textIdentities: [
    {
      id: "identity_guard",
      kind: "supporting_character",
      name: "守门人",
      aliases: [],
      description: "年长守卫，寡言，左眉有浅疤",
      approvalStatus: "approved",
      userEdited: false,
    },
  ],
};

describe("character design domain contract", () => {
  it("approves all pending text identities in one atomic change", () => {
    const pendingCatalog: CharacterDesignCatalogDocument = {
      ...catalog,
      revision: 7,
      textIdentities: [
        {
          ...catalog.textIdentities[0]!,
          approvalStatus: "unapproved",
        },
        {
          id: "identity_mountain_gate",
          kind: "setting",
          name: "山门",
          aliases: [],
          description: "云雾环绕的宗门山门",
          approvalStatus: "unapproved",
          userEdited: false,
        },
      ],
    };

    const result = applyCharacterDesignCatalogChange(
      pendingCatalog,
      { type: "text_identities.approve_all" },
      [],
    );

    expect(result.catalog.revision).toBe(8);
    expect(result.catalog.textIdentities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "identity_guard",
          approvalStatus: "approved",
        }),
        expect.objectContaining({
          id: "identity_mountain_gate",
          approvalStatus: "approved",
        }),
      ]),
    );
    expect(result.invalidation).toEqual({
      promptIds: [],
      imageJobIds: [],
      candidateSelectionIds: [],
      renderIds: [],
    });
  });

  it("keeps the first Local Reference as the default and invalidates downstream work when the creator switches it", () => {
    const catalogWithCandidates = structuredClone(catalog);
    catalogWithCandidates.characterDesigns[0]!.localReferences.push({
      id: "local_reference_young_alternate",
      relativePath:
        `characters/references/character_design_young/` +
        `${"d".repeat(64)}.png`,
      sha256: "d".repeat(64),
      mediaType: "image/png",
    });

    const result = applyCharacterDesignCatalogChange(
      catalogWithCandidates,
      {
        type: "character_design.reference.select",
        characterDesignId: "character_design_young",
        localReferenceId: "local_reference_young_alternate",
      },
      [
        {
          promptId: "prompt_young",
          characterDesignIds: ["character_design_young"],
          textIdentityIds: [],
          imageJobIds: ["image_job_young"],
          candidateSelectionIds: ["selection_young"],
          renderIds: ["render_episode_01"],
        },
      ],
    );

    expect(result.catalog.revision).toBe(2);
    expect(result.catalog.characterDesigns[0]).toMatchObject({
      selectedLocalReferenceId: "local_reference_young_alternate",
      approvalStatus: "unapproved",
      userEdited: true,
    });
    expect(result.invalidation).toEqual({
      promptIds: ["prompt_young"],
      imageJobIds: ["image_job_young"],
      candidateSelectionIds: ["selection_young"],
      renderIds: ["render_episode_01"],
    });
  });

  it("selects the design owned by each protagonist state while supporting entities remain text identities", () => {
    const young = resolveVisualIdentity(catalog, {
      kind: "protagonist_state",
      stateId: "character_state_young",
    });
    const armored = resolveVisualIdentity(catalog, {
      kind: "protagonist_state",
      stateId: "character_state_armored",
    });
    const guard = resolveVisualIdentity(catalog, {
      kind: "text_identity",
      textIdentityId: "identity_guard",
    });

    expect(young).toMatchObject({
      kind: "character_design",
      characterDesign: { id: "character_design_young" },
    });
    expect(armored).toMatchObject({
      kind: "character_design",
      characterDesign: { id: "character_design_armored" },
    });
    expect(young).not.toEqual(armored);
    expect(guard).toEqual({
      kind: "text_identity",
      textIdentity: catalog.textIdentities[0],
    });
  });

  it("accepts a structured Character Designer Agent result at the trust boundary", () => {
    const output = characterDesignerOutputFixture();

    expect(
      assertValidCharacterDesignerOutput(output, {
        sourceId: "source_01",
        sourceSha256: "a".repeat(64),
        analysisSha256: "b".repeat(64),
        agentRunId: "agent_run_01",
        sourceTextLength: 12,
      }),
    ).toBe(output);
  });

  it("derives a dedicated white-background full-body reference prompt from the extracted Chinese-xianxia profile", () => {
    const catalog = createCharacterDesignCatalog(
      characterDesignerOutputFixture(),
      "project_01",
    );
    const referencePrompt = catalog.characterDesigns[0]?.referencePrompt;

    expect(referencePrompt).toContain("2D 中国仙侠动画角色设定图");
    expect(referencePrompt).toContain(
      "身高：一米七五",
    );
    expect(referencePrompt).toContain(
      "职业：外门剑修",
    );
    expect(referencePrompt).toContain(
      "气质：清冷坚韧",
    );
    expect(referencePrompt).toContain(
      "性格：克制果决",
    );
    expect(referencePrompt).toContain(
      "年龄：十五岁",
    );
    expect(referencePrompt).toContain(
      "面部特征：左眉浅痣、眉眼清朗",
    );
    expect(referencePrompt).toContain(
      "服化道：青布短衫、旧木剑",
    );
    expect(referencePrompt).toContain("画面仅一名角色");
    expect(referencePrompt).toContain("纯白无纹理背景");
    expect(referencePrompt).toContain("正面自然站姿");
    expect(referencePrompt).toContain("简洁布鞋");
    expect(referencePrompt).not.toContain("清瘦少年，束发，青布短衫");
    expect(referencePrompt).not.toContain("无文字");
    expect(referencePrompt).not.toContain("无水印");
  });

  it("enforces every reference-image constraint without duplicating an extracted role brief", () => {
    const generated = createCharacterDesignCatalog(
      characterDesignerOutputFixture(),
      "project_01",
    ).characterDesigns[0]!;
    const prompt = characterReferenceGenerationPrompt(generated);

    expect(prompt).toContain("2D 中国仙侠动画角色设定图");
    expect(prompt).toContain("画面仅一名角色");
    expect(prompt).toContain("纯白无纹理背景");
    expect(prompt).toContain("正面自然站姿");
    expect(prompt).toContain("从头到脚完整入画");
    expect(prompt).toContain("简洁布鞋");
    expect(prompt).toContain("人物居中");
    expect(prompt).not.toContain("无文字");
    expect(prompt).not.toContain("无水印");
    expect(prompt.match(/画面仅一名角色/gu)).toHaveLength(1);
  });

  it("returns a role reference prompt to review without invalidating storyboard image work", () => {
    const edited = applyCharacterDesignCatalogChange(
      catalog,
      {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        referencePrompt:
          "2D 中国仙侠风，白色背景，正面，全身，完整双脚，人物居中。",
      },
      [
        {
          promptId: "prompt_young",
          characterDesignIds: ["character_design_young"],
          textIdentityIds: [],
          imageJobIds: ["image_job_young"],
          candidateSelectionIds: ["selection_young"],
          renderIds: ["render_episode_01"],
        },
      ],
    );

    expect(edited.catalog.characterDesigns[0]).toMatchObject({
      referencePrompt:
        "2D 中国仙侠风，白色背景，正面，全身，完整双脚，人物居中。",
      approvalStatus: "unapproved",
      userEdited: true,
    });
    expect(edited.invalidation).toEqual({
      promptIds: [],
      imageJobIds: [],
      candidateSelectionIds: [],
      renderIds: [],
    });
  });

  it("requires Character Designer to return one to three protagonists", () => {
    const output = characterDesignerOutputFixture();
    output.protagonists = [];

    expectCharacterDesignProblem(
      () => assertValidCharacterDesignerOutput(output, outputExpectations()),
      "character_designer.schema_invalid",
      "minItems",
    );
  });

  it("rejects a Character Designer result that gives a supporting entity reference images", () => {
    const output = characterDesignerOutputFixture();
    const supporting = output.textIdentities[0] as unknown as Record<
      string,
      unknown
    >;
    supporting.localReferences = [];

    expectCharacterDesignProblem(
      () => assertValidCharacterDesignerOutput(output, outputExpectations()),
      "character_designer.schema_invalid",
      "additionalProperties",
    );
  });

  it("rejects a persisted state whose selected Character Design belongs to another state", () => {
    const invalid = structuredClone(catalog);
    invalid.protagonists[0]!.states[0]!.characterDesignId =
      "character_design_armored";

    expectCharacterDesignProblem(
      () =>
        assertValidCharacterDesignCatalog(invalid, {
          projectId: "project_01",
          sourceId: "source_01",
          sourceSha256: "a".repeat(64),
          analysisSha256: "b".repeat(64),
        }),
      "character_designs.semantic_invalid",
      "characterDesignState",
    );
  });

  it("validates the portable Character Design catalog before project persistence", () => {
    expect(
      assertValidCharacterDesignCatalog(catalog, {
        projectId: "project_01",
        sourceId: "source_01",
        sourceSha256: "a".repeat(64),
        analysisSha256: "b".repeat(64),
      }),
    ).toBe(catalog);
  });

  it("invalidates only prompts, image work, selections, and renders that depend on the changed identity", () => {
    const dependencies = [
      {
        promptId: "prompt_young",
        characterDesignIds: ["character_design_young"],
        textIdentityIds: ["identity_guard"],
        imageJobIds: ["image_job_young"],
        candidateSelectionIds: ["selection_young"],
        renderIds: ["render_episode_01"],
      },
      {
        promptId: "prompt_armored",
        characterDesignIds: ["character_design_armored"],
        textIdentityIds: ["identity_guard"],
        imageJobIds: ["image_job_armored"],
        candidateSelectionIds: ["selection_armored"],
        renderIds: ["render_episode_02"],
      },
      {
        promptId: "prompt_landscape",
        characterDesignIds: [],
        textIdentityIds: ["identity_mountain"],
        imageJobIds: ["image_job_landscape"],
        candidateSelectionIds: ["selection_landscape"],
        renderIds: ["render_episode_03"],
      },
    ];

    expect(
      characterIdentityInvalidationImpact(
        catalog,
        { kind: "protagonist_state", stateId: "character_state_young" },
        dependencies,
      ),
    ).toEqual({
      promptIds: ["prompt_young"],
      imageJobIds: ["image_job_young"],
      candidateSelectionIds: ["selection_young"],
      renderIds: ["render_episode_01"],
    });

    expect(
      characterIdentityInvalidationImpact(
        catalog,
        { kind: "text_identity", textIdentityId: "identity_guard" },
        dependencies,
      ),
    ).toEqual({
      promptIds: ["prompt_armored", "prompt_young"],
      imageJobIds: ["image_job_armored", "image_job_young"],
      candidateSelectionIds: ["selection_armored", "selection_young"],
      renderIds: ["render_episode_01", "render_episode_02"],
    });
  });

  it("edits, approves, adds, and removes protagonist states while returning only affected downstream work", () => {
    const dependencies = [
      {
        promptId: "prompt_young",
        characterDesignIds: ["character_design_young"],
        textIdentityIds: [],
        imageJobIds: ["image_job_young"],
        candidateSelectionIds: ["selection_young"],
        renderIds: ["render_episode_01"],
      },
      {
        promptId: "prompt_armored",
        characterDesignIds: ["character_design_armored"],
        textIdentityIds: [],
        imageJobIds: ["image_job_armored"],
        candidateSelectionIds: ["selection_armored"],
        renderIds: ["render_episode_02"],
      },
    ];

    const edited = applyCharacterDesignCatalogChange(
      catalog,
      {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        identityPrompt: "清瘦少年，高束发，深青短衫",
      },
      dependencies,
    );
    expect(edited.catalog).toMatchObject({
      revision: 2,
      characterDesigns: [
        {
          id: "character_design_young",
          identityPrompt: "清瘦少年，高束发，深青短衫",
          approvalStatus: "unapproved",
          userEdited: true,
        },
        { id: "character_design_armored" },
      ],
    });
    expect(edited.invalidation).toEqual({
      promptIds: ["prompt_young"],
      imageJobIds: ["image_job_young"],
      candidateSelectionIds: ["selection_young"],
      renderIds: ["render_episode_01"],
    });

    const approved = applyCharacterDesignCatalogChange(
      edited.catalog,
      {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "approved",
      },
      dependencies,
    );
    expect(approved.invalidation).toEqual({
      promptIds: [],
      imageJobIds: [],
      candidateSelectionIds: [],
      renderIds: [],
    });

    const returnedToReview = applyCharacterDesignCatalogChange(
      approved.catalog,
      {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "unapproved",
      },
      dependencies,
    );
    expect(returnedToReview.invalidation).toEqual({
      promptIds: ["prompt_young"],
      imageJobIds: ["image_job_young"],
      candidateSelectionIds: ["selection_young"],
      renderIds: ["render_episode_01"],
    });

    const added = applyCharacterDesignCatalogChange(
      returnedToReview.catalog,
      {
        type: "protagonist_state.add",
        protagonistId: "character_hero",
        state: {
          id: "character_state_robed",
          label: "道袍",
          triggerDescription: "筑基以后",
          clothingDescription: "青色道袍",
          characterDesignId: "character_design_robed",
        },
        characterDesign: {
          id: "character_design_robed",
          stateId: "character_state_robed",
          identityPrompt: "青年修士，高束发，青色道袍",
          localReferences: [],
          approvalStatus: "unapproved",
          userEdited: true,
        },
      },
      dependencies,
    );
    expect(added.catalog.protagonists[0]!.states).toHaveLength(3);
    expect(added.catalog.characterDesigns).toHaveLength(3);

    const removed = applyCharacterDesignCatalogChange(
      added.catalog,
      {
        type: "protagonist_state.remove",
        stateId: "character_state_armored",
      },
      dependencies,
    );
    expect(
      removed.catalog.protagonists[0]!.states.map(({ id }) => id),
    ).not.toContain("character_state_armored");
    expect(removed.catalog.characterDesigns.map(({ id }) => id)).not.toContain(
      "character_design_armored",
    );
    expect(removed.invalidation.promptIds).toEqual(["prompt_armored"]);
  });
});

function characterDesignerOutputFixture(): CharacterDesignerOutputDocument {
  return {
    schemaVersion: 1,
    sourceId: "source_01",
    sourceSha256: "a".repeat(64),
    analysisSha256: "b".repeat(64),
    agentRunId: "agent_run_01",
    protagonists: [
      {
        id: "character_hero",
        name: "阿青",
        aliases: [],
        evidence: [{ startCharacter: 0, endCharacter: 2 }],
        states: [
          {
            id: "character_state_young",
            label: "少年",
            triggerDescription: "故事开篇至成年以前",
            ageDescription: "十五岁",
            evidence: [{ startCharacter: 0, endCharacter: 6 }],
            characterDesign: {
              id: "character_design_young",
              identityPrompt: "清瘦少年，束发，青布短衫",
              visualProfile: {
                height: "一米七五",
                occupation: "外门剑修",
                temperament: "清冷坚韧",
                personality: "克制果决",
                age: "十五岁",
                facialFeatures: "左眉浅痣、眉眼清朗",
                costumeAndProps: "青布短衫、旧木剑",
              },
            },
          },
        ],
      },
    ],
    textIdentities: [
      {
        id: "identity_guard",
        kind: "supporting_character",
        name: "守门人",
        aliases: [],
        description: "年长守卫，寡言，左眉有浅疤",
        evidence: [{ startCharacter: 8, endCharacter: 11 }],
      },
    ],
  };
}

function outputExpectations() {
  return {
    sourceId: "source_01",
    sourceSha256: "a".repeat(64),
    analysisSha256: "b".repeat(64),
    agentRunId: "agent_run_01",
    sourceTextLength: 12,
  } as const;
}

function expectCharacterDesignProblem(
  action: () => unknown,
  code: CharacterDesignContractProblem["code"],
  issue: string,
): void {
  try {
    action();
    throw new Error("Expected CharacterDesignContractProblem");
  } catch (error) {
    expect(error).toBeInstanceOf(CharacterDesignContractProblem);
    expect(error).toMatchObject({ code });
    expect(
      (error as CharacterDesignContractProblem).issues.join("\n"),
    ).toContain(issue);
  }
}

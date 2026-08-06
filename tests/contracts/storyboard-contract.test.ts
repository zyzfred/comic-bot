import { expect, test } from "vitest";

import {
  STORYBOARD_CROP_GEOMETRY_TOLERANCE,
  StoryboardContractProblem,
  assertValidPromptManifest,
  assertValidPromptWriterOutput,
  assertValidStoryboardDocument,
  assertValidStoryboardDirectorOutput,
  createPromptManifest,
  createCropSafeStoryboardMotion,
  createStoryboardDocument,
  storyboardSourceRatiosForPrimaryAspectRatio,
  type PromptWriterOutputDocument,
  type PromptWriterValidationExpectations,
  type StoryboardDirectorOutputDocument,
  type StoryboardValidationExpectations,
} from "../../src/shared/storyboard-contract";
import type { CharacterDesignCatalogDocument } from "../../src/shared/character-design-contract";

const SHA = {
  timeline: "1".repeat(64),
  beatMap: "2".repeat(64),
  characters: "3".repeat(64),
} as const;

test("Storyboard Director output covers the complete visual Timeline with one allowed motion per Shot", () => {
  const expectations = storyboardExpectations();
  const output = storyboardDirectorOutput();

  expect(assertValidStoryboardDirectorOutput(output, expectations)).toBe(
    output,
  );
  expect(
    output.shots.map(({ startFrame, endFrame, motion }) => ({
      startFrame,
      endFrame,
      motion: motion.type,
    })),
  ).toEqual([
    { startFrame: 0, endFrame: 120, motion: "slow_push_in" },
    { startFrame: 120, endFrame: 300, motion: "pan_horizontal" },
  ]);

  output.shots[1]!.startFrame = 121;
  expect(() =>
    assertValidStoryboardDirectorOutput(output, expectations),
  ).toThrowError(
    expect.objectContaining<Partial<StoryboardContractProblem>>({
      code: "storyboard_director.semantic_invalid",
      issues: ["shots.coverage"],
    }),
  );
});

test("Storyboard Director must fill the Engine-planned cadence slots exactly", () => {
  const expectations = storyboardExpectations();
  expectations.shotSlots = [
    { startFrame: 0, endFrame: 120 },
    { startFrame: 120, endFrame: 300 },
  ];
  const output = storyboardDirectorOutput();
  expect(assertValidStoryboardDirectorOutput(output, expectations)).toBe(
    output,
  );

  output.shots[0]!.endFrame = 121;
  output.shots[1]!.startFrame = 121;
  expect(() =>
    assertValidStoryboardDirectorOutput(output, expectations),
  ).toThrowError(
    expect.objectContaining<Partial<StoryboardContractProblem>>({
      code: "storyboard_director.semantic_invalid",
      issues: ["shots.cadence"],
    }),
  );
});

test("one Storyboard Agent window validates only its planned frame range", () => {
  const expectations = storyboardExpectations();
  expectations.coverageStartFrame = 120;
  expectations.coverageEndFrame = 300;
  expectations.shotSlots = [{ startFrame: 120, endFrame: 300 }];
  const output = storyboardDirectorOutput();
  output.shots = [output.shots[1]!];

  expect(assertValidStoryboardDirectorOutput(output, expectations)).toBe(
    output,
  );
});

test("Storyboard Director output cannot choose an image-generation model", () => {
  const output = structuredClone(storyboardDirectorOutput()) as unknown as {
    shots: Array<Record<string, unknown>>;
  };
  output.shots[0]!.imageModelOverride = "jimeng-4.0";

  expect(() =>
    assertValidStoryboardDirectorOutput(output, storyboardExpectations()),
  ).toThrowError(
    expect.objectContaining<Partial<StoryboardContractProblem>>({
      code: "storyboard_director.schema_invalid",
    }),
  );
});

test.each([
  {
    cropKey: "startCrop" as const,
    crop: { x: 0.1, y: 0, width: 0.8, height: 1 },
  },
  {
    cropKey: "endCrop" as const,
    crop: { x: 0.2, y: 0.1, width: 0.5, height: 0.8 },
  },
])(
  "Storyboard rejects a $cropKey whose source-space aspect ratio differs from the Project composition",
  ({ cropKey, crop }) => {
    const expectations = storyboardExpectations();
    const output = storyboardDirectorOutput();
    output.shots[0]!.motion[cropKey] = crop;

    expect(() =>
      assertValidStoryboardDirectorOutput(output, expectations),
    ).toThrowError(
      expect.objectContaining<Partial<StoryboardContractProblem>>({
        code: "storyboard_director.semantic_invalid",
        issues: ["shots.motion.cropAspectRatio"],
      }),
    );
  },
);

test.each([
  {
    reason: "does not change x",
    endCrop: { x: 0.2, y: 0.2, width: 0.6, height: 0.6 },
  },
  {
    reason: "changes y as well as x",
    endCrop: { x: 0.3, y: 0.15, width: 0.6, height: 0.6 },
  },
  {
    reason: "changes crop size",
    endCrop: { x: 0.3, y: 0.2, width: 0.45, height: 0.45 },
  },
])("horizontal pan rejects geometry that $reason", ({ endCrop }) => {
  const expectations = storyboardExpectations();
  const output = storyboardDirectorOutput();
  output.shots[0]!.motion = {
    type: "pan_horizontal",
    startCrop: { x: 0.2, y: 0.2, width: 0.6, height: 0.6 },
    endCrop,
    easing: "linear",
  };

  expect(() =>
    assertValidStoryboardDirectorOutput(output, expectations),
  ).toThrowError(
    expect.objectContaining<Partial<StoryboardContractProblem>>({
      code: "storyboard_director.semantic_invalid",
      issues: ["shots.motion.geometry"],
    }),
  );
});

test.each([
  {
    reason: "does not change y",
    endCrop: { x: 0.2, y: 0.2, width: 0.6, height: 0.6 },
  },
  {
    reason: "changes x as well as y",
    endCrop: { x: 0.25, y: 0.15, width: 0.6, height: 0.6 },
  },
  {
    reason: "changes crop size",
    endCrop: { x: 0.2, y: 0.2, width: 0.45, height: 0.45 },
  },
])("vertical pan rejects geometry that $reason", ({ endCrop }) => {
  const expectations = storyboardExpectations();
  const output = storyboardDirectorOutput();
  output.shots[0]!.motion = {
    type: "pan_vertical",
    startCrop: { x: 0.2, y: 0.2, width: 0.6, height: 0.6 },
    endCrop,
    easing: "linear",
  };

  expect(() =>
    assertValidStoryboardDirectorOutput(output, expectations),
  ).toThrowError(
    expect.objectContaining<Partial<StoryboardContractProblem>>({
      code: "storyboard_director.semantic_invalid",
      issues: ["shots.motion.geometry"],
    }),
  );
});

test.each([
  {
    type: "slow_push_in" as const,
    startCrop: { x: 0.2, y: 0.2, width: 0.6, height: 0.6 },
    endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
  },
  {
    type: "slow_pull_out" as const,
    startCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    endCrop: { x: 0.2, y: 0.2, width: 0.6, height: 0.6 },
  },
])("$type rejects the opposite crop-area direction", (motion) => {
  const expectations = storyboardExpectations();
  const output = storyboardDirectorOutput();
  output.shots[0]!.motion = { ...motion, easing: "ease_in_out" };

  expect(() =>
    assertValidStoryboardDirectorOutput(output, expectations),
  ).toThrowError(
    expect.objectContaining<Partial<StoryboardContractProblem>>({
      code: "storyboard_director.semantic_invalid",
      issues: ["shots.motion.geometry"],
    }),
  );
});

test.each([
  {
    type: "slow_pull_out" as const,
    startCrop: { x: 0.2, y: 0.2, width: 0.6, height: 0.6 },
    endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
  },
  {
    type: "pan_vertical" as const,
    startCrop: { x: 0.05, y: 0, width: 0.9, height: 0.9 },
    endCrop: { x: 0.05, y: 0.1, width: 0.9, height: 0.9 },
  },
])("$type accepts coherent crop geometry", (motion) => {
  const expectations = storyboardExpectations();
  const output = storyboardDirectorOutput();
  output.shots[0]!.motion = { ...motion, easing: "ease_in_out" };

  expect(assertValidStoryboardDirectorOutput(output, expectations)).toBe(
    output,
  );
});

test("crop aspect ratios accept only the documented tight floating tolerance", () => {
  const expectations = storyboardExpectations();
  const output = storyboardDirectorOutput();
  output.shots[0]!.motion.startCrop = {
    x: 0.05,
    y: 0,
    width: 0.9000005,
    height: 0.9,
  };
  output.shots[0]!.motion.endCrop = {
    x: 0.1,
    y: 0.1,
    width: 0.8000005,
    height: 0.8,
  };

  expect(STORYBOARD_CROP_GEOMETRY_TOLERANCE).toBe(0.000001);
  expect(assertValidStoryboardDirectorOutput(output, expectations)).toBe(
    output,
  );
});

test("default crop-safe motions are deterministic and leave pan room for matching source ratios", () => {
  expect(createCropSafeStoryboardMotion("9:16", "3:4", "slow_push_in")).toEqual(
    {
      type: "slow_push_in",
      startCrop: { x: 0.125, y: 0, width: 0.75, height: 1 },
      endCrop: { x: 0.2, y: 0.1, width: 0.6, height: 0.8 },
      easing: "ease_in_out",
    },
  );
  expect(
    createCropSafeStoryboardMotion("16:9", "16:9", "pan_horizontal", "linear"),
  ).toEqual({
    type: "pan_horizontal",
    startCrop: { x: 0, y: 0.05, width: 0.9, height: 0.9 },
    endCrop: { x: 0.1, y: 0.05, width: 0.9, height: 0.9 },
    easing: "linear",
  });
  expect(
    createCropSafeStoryboardMotion("9:16", "9:16", "pan_vertical"),
  ).toEqual({
    type: "pan_vertical",
    startCrop: { x: 0.05, y: 0, width: 0.9, height: 0.9 },
    endCrop: { x: 0.05, y: 0.1, width: 0.9, height: 0.9 },
    easing: "ease_in_out",
  });
});

test.each([
  {
    primaryAspectRatio: "9:16" as const,
    sourceRatio: "9:16" as const,
    allowedSourceRatios: ["9:16"] as const,
  },
  {
    primaryAspectRatio: "16:9" as const,
    sourceRatio: "16:9" as const,
    allowedSourceRatios: ["16:9"] as const,
  },
])(
  "$primaryAspectRatio defaults remain contract-valid only for matching source images",
  ({ primaryAspectRatio, sourceRatio, allowedSourceRatios }) => {
    const expectations = storyboardExpectations();
    expectations.primaryAspectRatio = primaryAspectRatio;
    expectations.allowedSourceRatios = allowedSourceRatios;
    const motionTypes = [
      "slow_push_in",
      "slow_pull_out",
      "pan_horizontal",
      "pan_vertical",
    ] as const;

    for (const motionType of motionTypes) {
      const output = storyboardDirectorOutput();
      output.primaryAspectRatio = primaryAspectRatio;
      output.allowedSourceRatios = [...allowedSourceRatios];
      output.shots.forEach((shot) => {
        shot.sourceRatio = sourceRatio;
        shot.motion = createCropSafeStoryboardMotion(
          primaryAspectRatio,
          sourceRatio,
          motionType,
        );
      });

      expect(assertValidStoryboardDirectorOutput(output, expectations)).toBe(
        output,
      );
    }
  },
);

test.each([
  {
    primaryAspectRatio: "9:16" as const,
    allowedSourceRatios: ["9:16", "16:9"] as const,
  },
  {
    primaryAspectRatio: "16:9" as const,
    allowedSourceRatios: ["16:9", "9:16"] as const,
  },
])(
  "$primaryAspectRatio Storyboard rejects source ratios outside its Project whitelist",
  ({ primaryAspectRatio, allowedSourceRatios }) => {
    const expectations = storyboardExpectations();
    const output = storyboardDirectorOutput();
    output.primaryAspectRatio = primaryAspectRatio;
    output.allowedSourceRatios = [...allowedSourceRatios];
    usePrimaryRatioShotGeometry(output, allowedSourceRatios[0]);
    expectations.primaryAspectRatio = primaryAspectRatio;
    expectations.allowedSourceRatios = allowedSourceRatios;

    expect(() =>
      assertValidStoryboardDirectorOutput(output, expectations),
    ).toThrowError(
      expect.objectContaining<Partial<StoryboardContractProblem>>({
        code: "storyboard_director.semantic_invalid",
        issues: ["allowedSourceRatios.primaryAspectRatio"],
      }),
    );
  },
);

test.each([
  {
    primaryAspectRatio: "9:16" as const,
    allowedSourceRatios: ["9:16", "3:4", "4:3"] as const,
  },
  {
    primaryAspectRatio: "16:9" as const,
    allowedSourceRatios: ["16:9", "21:9", "4:3"] as const,
  },
])(
  "$primaryAspectRatio Storyboard rejects auxiliary source ratios even when listed",
  ({ primaryAspectRatio, allowedSourceRatios }) => {
    const expectations = storyboardExpectations();
    const output = storyboardDirectorOutput();
    output.primaryAspectRatio = primaryAspectRatio;
    output.allowedSourceRatios = [...allowedSourceRatios];
    usePrimaryRatioShotGeometry(output, primaryAspectRatio);
    expectations.primaryAspectRatio = primaryAspectRatio;
    expectations.allowedSourceRatios = allowedSourceRatios;

    expect(() =>
      assertValidStoryboardDirectorOutput(output, expectations),
    ).toThrowError(
      expect.objectContaining<Partial<StoryboardContractProblem>>({
        code: "storyboard_director.semantic_invalid",
        issues: ["allowedSourceRatios.primaryAspectRatio"],
      }),
    );
  },
);

test("Storyboard preparation derives only the exact Project primary ratio", () => {
  const everySourceRatio = ["9:16", "16:9", "21:9", "3:4", "4:3"] as const;
  expect(
    storyboardSourceRatiosForPrimaryAspectRatio("9:16", everySourceRatio),
  ).toEqual(["9:16"]);
  expect(
    storyboardSourceRatiosForPrimaryAspectRatio("16:9", everySourceRatio),
  ).toEqual(["16:9"]);
});

test("Prompt Writer output binds exactly one prompt to every Storyboard Shot", () => {
  const storyboard = createStoryboardDocument(storyboardDirectorOutput(), {
    approvalStatus: "approved",
  });
  const output = promptWriterOutput();
  const expectations: PromptWriterValidationExpectations = {
    projectId: storyboard.projectId,
    sourceId: storyboard.sourceId,
    episodeId: storyboard.episodeId,
    storyboardSha256: "4".repeat(64),
    characterDesignsSha256: SHA.characters,
    imageGenerationConfigurationSha256: "5".repeat(64),
    agentRunId: "agent_run_prompt_contract",
    storyboard,
  };

  expect(assertValidPromptWriterOutput(output, expectations)).toBe(output);
  const invalidNegativePrompt = structuredClone(output);
  invalidNegativePrompt.prompts[0]!.negativePrompt = "避免文字、水印与无关内容";
  expect(() =>
    assertValidPromptWriterOutput(invalidNegativePrompt, expectations),
  ).toThrowError(
    expect.objectContaining<Partial<StoryboardContractProblem>>({
      code: "prompt_writer.schema_invalid",
    }),
  );
  for (const excludedPrompt of [
    "二次元仙侠世界，少年立于山门前，避免文字、水印与无关内容",
    "二次元仙侠世界，少年立于山门前，请勿出现文字",
    "二次元仙侠世界，少年立于山门前，禁止水印",
    "二次元仙侠世界，少年立于山门前，without text",
    "二次元仙侠世界，少年立于山门前，画面外还有城市",
    "二次元仙侠世界，背景不应出现文字和水印",
    "二次元仙侠世界，人物身后没有文字或水印",
    "二次元仙侠世界，移除所有文字与标识",
    "二次元仙侠世界，out of frame: a city",
    "二次元仙侠世界，背景切勿出现文字或水印",
    "二次元仙侠世界，杜绝任何字幕与标识",
    "二次元仙侠世界，do not include text or watermarks",
    "二次元仙侠世界，watermark-free background",
    "二次元仙侠世界，画面以外存在一座城市",
    "二次元仙侠世界，背景别出现文字和水印",
    "二次元仙侠世界，莫要添加字幕或标识",
    "二次元仙侠世界，请省略所有文字与水印",
    "二次元仙侠世界，省略所有文字与水印",
    "二次元仙侠世界，背景别带水印",
    "二次元仙侠世界，画面看不到任何字幕",
  ]) {
    const invalidPositivePrompt = structuredClone(output);
    invalidPositivePrompt.prompts[0]!.prompt = excludedPrompt;
    expect(() =>
      assertValidPromptWriterOutput(invalidPositivePrompt, expectations),
    ).toThrowError(
      expect.objectContaining<Partial<StoryboardContractProblem>>({
        code: "prompt_writer.semantic_invalid",
        issues: ["prompts.positiveOnly"],
      }),
    );
  }

  const visibleNegativeExpression = structuredClone(output);
  visibleNegativeExpression.prompts[0]!.prompt =
    "二次元仙侠世界，少年面无表情，不可思议地望向发光符阵";
  expect(
    assertValidPromptWriterOutput(visibleNegativeExpression, expectations),
  ).toBe(visibleNegativeExpression);
  for (const visiblePrompt of [
    "二次元仙侠世界，少女神色不安，凝视刻有金色文字的石碑",
    "二次元仙侠世界，山门前立着一块不锈钢文字牌",
    "二次元仙侠世界，少年拒绝诱惑，转身离开",
    "二次元仙侠世界，蓝色清除术法阵在地面发光",
  ]) {
    const visibleMaterialDescription = structuredClone(output);
    visibleMaterialDescription.prompts[0]!.prompt = visiblePrompt;
    expect(
      assertValidPromptWriterOutput(visibleMaterialDescription, expectations),
    ).toBe(visibleMaterialDescription);
  }

  output.prompts.pop();
  expect(() =>
    assertValidPromptWriterOutput(output, expectations),
  ).toThrowError(
    expect.objectContaining<Partial<StoryboardContractProblem>>({
      code: "prompt_writer.semantic_invalid",
      issues: ["prompts.coverage"],
    }),
  );
});

test("Prompt compilation sends only selected references and visible per-frame text", () => {
  const storyboard = createStoryboardDocument(storyboardDirectorOutput(), {
    approvalStatus: "approved",
  });
  storyboard.shots[0]!.visualDescription =
    "二次元中国仙侠动画风格。低机位看少年攀上碎骨崖。";
  const characterCatalog: CharacterDesignCatalogDocument = {
    schemaVersion: 1,
    projectId: storyboard.projectId,
    sourceId: storyboard.sourceId,
    sourceSha256: "6".repeat(64),
    analysisSha256: "7".repeat(64),
    agentRunId: "agent_run_character_contract",
    revision: 1,
    protagonists: [],
    characterDesigns: [
      {
        id: "character_design_young",
        stateId: "character_state_young",
        identityPrompt: "清瘦少年，束发，青布短衫",
        localReferences: Array.from({ length: 17 }, (_, index) => ({
          id: `local_reference_${String(index + 1).padStart(2, "0")}`,
          relativePath:
            `characters/references/character_design_young/` +
            `${String(index + 1).padStart(64, "a")}.png`,
          sha256: String(index + 1).padStart(64, "a"),
          mediaType: "image/png" as const,
        })),
        selectedLocalReferenceId: "local_reference_17",
        approvalStatus: "approved",
        userEdited: false,
      },
    ],
    textIdentities: [
      {
        id: "identity_cliff",
        kind: "setting",
        name: "碎骨崖",
        aliases: [],
        description: "韩渊童年失足之处，后来成为宗门禁地",
        approvalStatus: "approved",
        userEdited: false,
      },
      {
        id: "identity_rope",
        kind: "prop",
        name: "磨损的绳索",
        aliases: [],
        description: "长老多年后交给韩渊的宗门信物",
        approvalStatus: "approved",
        userEdited: false,
      },
    ],
  };

  const manifest = createPromptManifest(promptWriterOutput(), {
    storyboard,
    characterCatalog,
    projectImageGeneration: {
      model: "jimeng-4.6",
      quality: "2k",
      stylePrefix: "二次元仙侠世界",
      allowedSourceRatios: ["9:16"],
    },
  });

  expect(
    manifest.prompts.map(({ localReferenceIds }) => localReferenceIds),
  ).toEqual([["local_reference_17"], ["local_reference_17"]]);
  expect(manifest.prompts[0]!.prompt).toContain(
    "核心画面：低机位看少年攀上碎骨崖。",
  );
  expect(manifest.prompts[0]!.prompt).not.toContain("二次元中国仙侠动画风格");
  expect(manifest.prompts[0]!.prompt).not.toContain("韩渊童年失足之处");
  expect(manifest.prompts[0]!.prompt).not.toContain("多年后");
  expect(manifest.prompts[0]!.prompt).not.toContain("清瘦少年，束发");
  expect(manifest.prompts[1]!.prompt).toContain("延续上一个画面");

  const legacyManifest = structuredClone(manifest);
  legacyManifest.prompts[0]!.negativePrompt = "文字，水印";
  expect(
    assertValidPromptManifest(legacyManifest, {
      projectId: storyboard.projectId,
      sourceId: storyboard.sourceId,
      episodeId: storyboard.episodeId,
      storyboardSha256: manifest.storyboardSha256,
      characterDesignsSha256: manifest.characterDesignsSha256,
      imageGenerationConfigurationSha256:
        manifest.imageGenerationConfigurationSha256,
      storyboard,
      characterCatalog,
      defaultImageModel: "jimeng-4.6",
      quality: "2k",
    }),
  ).toBe(legacyManifest);
});

test("Prompt compilation ignores a legacy per-shot image model override", () => {
  const storyboard = createStoryboardDocument(storyboardDirectorOutput(), {
    approvalStatus: "approved",
  });
  (
    storyboard.shots[0] as unknown as { imageModelOverride?: string }
  ).imageModelOverride = "jimeng-5.0-lite";
  assertValidStoryboardDocument(storyboard);
  const characterCatalog: CharacterDesignCatalogDocument = {
    schemaVersion: 1,
    projectId: storyboard.projectId,
    sourceId: storyboard.sourceId,
    sourceSha256: "6".repeat(64),
    analysisSha256: "7".repeat(64),
    agentRunId: "agent_run_character_contract",
    revision: 1,
    protagonists: [],
    characterDesigns: [
      {
        id: "character_design_young",
        stateId: "character_state_young",
        identityPrompt: "清瘦少年，束发，青布短衫",
        localReferences: [],
        approvalStatus: "approved",
        userEdited: false,
      },
    ],
    textIdentities: [],
  };

  const manifest = createPromptManifest(promptWriterOutput(), {
    storyboard,
    characterCatalog,
    projectImageGeneration: {
      model: "jimeng-4.0",
      quality: "2k",
      stylePrefix: "二次元仙侠世界",
      allowedSourceRatios: ["9:16"],
    },
  });

  expect(manifest.prompts.map(({ imageModel }) => imageModel)).toEqual([
    "jimeng-4.0",
    "jimeng-4.0",
  ]);
});

function storyboardExpectations(): StoryboardValidationExpectations {
  return {
    projectId: "project_storyboard_contract",
    sourceId: "source_storyboard_contract",
    episodeId: "episode_storyboard_contract",
    timelineSha256: SHA.timeline,
    beatMapSha256: SHA.beatMap,
    characterDesignsSha256: SHA.characters,
    agentRunId: "agent_run_storyboard_contract",
    durationFrames: 300,
    primaryAspectRatio: "9:16",
    allowedSourceRatios: ["9:16"],
    narrationSegmentIds: ["narration_segment_1", "narration_segment_2"],
    characterStateIds: ["character_state_young"],
    textIdentityIds: ["identity_cliff", "identity_rope"],
  };
}

function storyboardDirectorOutput(): StoryboardDirectorOutputDocument {
  return {
    schemaVersion: 1,
    projectId: "project_storyboard_contract",
    sourceId: "source_storyboard_contract",
    episodeId: "episode_storyboard_contract",
    timelineSha256: SHA.timeline,
    beatMapSha256: SHA.beatMap,
    characterDesignsSha256: SHA.characters,
    agentRunId: "agent_run_storyboard_contract",
    fps: 30,
    durationFrames: 300,
    primaryAspectRatio: "9:16",
    allowedSourceRatios: ["9:16"],
    shots: [
      {
        id: "shot_001",
        startFrame: 0,
        endFrame: 120,
        narrationSegmentIds: ["narration_segment_1"],
        narrativeBeat: "少年贴近崖壁",
        visualDescription: "低机位看少年攀上碎骨崖。",
        scene: "暮色中的碎骨崖",
        characters: ["韩渊"],
        action: "双手扣住岩缝向上攀爬",
        expression: "克制而紧张",
        composition: "低机位中景，人物居中偏下",
        lighting: "暮色侧逆光",
        props: ["磨损的绳索"],
        characterStateIds: ["character_state_young"],
        textIdentityIds: ["identity_cliff", "identity_rope"],
        sourceRatio: "9:16",
        motion: {
          type: "slow_push_in",
          startCrop: { x: 0, y: 0, width: 1, height: 1 },
          endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
          easing: "ease_in_out",
        },
      },
      {
        id: "shot_002",
        startFrame: 120,
        endFrame: 300,
        narrationSegmentIds: ["narration_segment_2"],
        narrativeBeat: "少年抓住最后绳结",
        visualDescription: "少年的手越过岩壁抓住绳结。",
        scene: "碎骨崖顶部",
        characters: ["韩渊"],
        action: "伸手抓住最后一段绳结",
        expression: "坚定",
        composition: "手部特写",
        lighting: "冷色天光",
        props: ["磨损的绳索"],
        characterStateIds: ["character_state_young"],
        textIdentityIds: ["identity_cliff", "identity_rope"],
        sourceRatio: "9:16",
        motion: {
          type: "pan_horizontal",
          startCrop: { x: 0, y: 0.05, width: 0.9, height: 0.9 },
          endCrop: { x: 0.1, y: 0.05, width: 0.9, height: 0.9 },
          easing: "linear",
        },
      },
    ],
  };
}

function promptWriterOutput(): PromptWriterOutputDocument {
  return {
    schemaVersion: 1,
    projectId: "project_storyboard_contract",
    sourceId: "source_storyboard_contract",
    episodeId: "episode_storyboard_contract",
    storyboardSha256: "4".repeat(64),
    characterDesignsSha256: SHA.characters,
    imageGenerationConfigurationSha256: "5".repeat(64),
    agentRunId: "agent_run_prompt_contract",
    prompts: [
      {
        id: "prompt_001",
        shotId: "shot_001",
        prompt: "仙侠写实漫画，少年贴近暮色中的碎骨崖向上攀爬。",
        negativePrompt: "",
        characterStateIds: ["character_state_young"],
        textIdentityIds: ["identity_cliff", "identity_rope"],
      },
      {
        id: "prompt_002",
        shotId: "shot_002",
        prompt: "仙侠写实漫画，少年越过岩壁抓住最后绳结。",
        negativePrompt: "",
        characterStateIds: ["character_state_young"],
        textIdentityIds: ["identity_cliff", "identity_rope"],
      },
    ],
  };
}

function usePrimaryRatioShotGeometry(
  output: StoryboardDirectorOutputDocument,
  sourceRatio: "9:16" | "16:9",
): void {
  output.shots[0]!.sourceRatio = sourceRatio;
  output.shots[0]!.motion = {
    type: "slow_push_in",
    startCrop: { x: 0, y: 0, width: 1, height: 1 },
    endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    easing: "ease_in_out",
  };
  output.shots[1]!.sourceRatio = sourceRatio;
  output.shots[1]!.motion = {
    type: "pan_horizontal",
    startCrop: { x: 0, y: 0.05, width: 0.9, height: 0.9 },
    endCrop: { x: 0.1, y: 0.05, width: 0.9, height: 0.9 },
    easing: "linear",
  };
}

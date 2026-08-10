import Ajv2020 from "ajv/dist/2020.js";

import storyboardDirectorOutputSchema from "../../docs/schemas/storyboard-director-output.schema.json";
import storyboardSchema from "../../docs/schemas/storyboard.schema.json";
import promptManifestSchema from "../../docs/schemas/prompt-manifest.schema.json";
import promptWriterOutputSchema from "../../docs/schemas/prompt-writer-output.schema.json";
import type { CharacterDesignCatalogDocument } from "./character-design-contract";
import { selectedCharacterReferenceId } from "./character-reference-selection";
import { effectiveImageStylePrefix } from "./image-generation-style";
import {
  storyboardCropMatchesPrimaryAspectRatio,
  storyboardMotionHasCoherentGeometry,
  storyboardRectFitsCanvas,
  storyboardSourceRatioMatchesPrimaryAspectRatio,
  type StoryboardMotion,
  type StoryboardNormalizedRect,
  type StoryboardPrimaryAspectRatio,
  type StoryboardSourceRatio,
} from "./storyboard-geometry";

export {
  STORYBOARD_CROP_GEOMETRY_TOLERANCE,
  createCropSafeStoryboardMotion,
  storyboardCropMatchesPrimaryAspectRatio,
  storyboardSourceRatioMatchesPrimaryAspectRatio,
  storyboardSourceRatiosForPrimaryAspectRatio,
  type StoryboardMotion,
  type StoryboardMotionEasing,
  type StoryboardMotionType,
  type StoryboardNormalizedRect,
  type StoryboardPrimaryAspectRatio,
  type StoryboardSourceRatio,
} from "./storyboard-geometry";

export const STORYBOARD_DIRECTOR_OUTPUT_SCHEMA_ID =
  "storyboard-director-output/v1";
export const STORYBOARD_SCHEMA_ID = "storyboard/v1";
export const STORYBOARD_CONTRACT_VERSION = `${STORYBOARD_SCHEMA_ID}:storyboard-cadence/v1`;
export const STORYBOARD_LEGACY_CONTRACT_VERSIONS = [
  STORYBOARD_SCHEMA_ID,
] as const;
export const PROMPT_WRITER_OUTPUT_SCHEMA_ID = "prompt-writer-output/v1";
export const PROMPT_MANIFEST_SCHEMA_ID = "prompt-manifest/v1";
export const PROMPT_COMPILATION_CONTRACT_VERSION = `${PROMPT_MANIFEST_SCHEMA_ID}:jimeng-simple-visual/v1`;

export const STORYBOARD_CONTRACT_LIMITS = {
  shots: 4_096,
  narrationSegmentIdsPerShot: 1_024,
  characterStateIdsPerShot: 192,
  textIdentityIdsPerShot: 256,
  localReferenceIdsPerPrompt: 16,
  descriptiveItemsPerShot: 64,
  promptCharacters: 8_192,
} as const;

export type StoryboardApprovalStatus = "unapproved" | "approved";
export type StoryboardImageModel =
  "jimeng-4.0" | "jimeng-4.1" | "jimeng-4.5" | "jimeng-4.6" | "jimeng-5.0-lite";

export interface StoryboardDirectorShot {
  id: string;
  startFrame: number;
  endFrame: number;
  narrationSegmentIds: string[];
  narrativeBeat: string;
  visualDescription: string;
  scene: string;
  characters: string[];
  action: string;
  expression: string;
  composition: string;
  lighting: string;
  props: string[];
  characterStateIds: string[];
  textIdentityIds: string[];
  sourceRatio: StoryboardSourceRatio;
  motion: StoryboardMotion;
}

export interface StoryboardShot extends StoryboardDirectorShot {
  userEdited: boolean;
  promptOverride?: {
    prompt?: string;
    negativePrompt?: string;
  };
}

export interface StoryboardDirectorOutputDocument {
  schemaVersion: 1;
  projectId: string;
  sourceId: string;
  episodeId: string;
  timelineSha256: string;
  beatMapSha256: string;
  characterDesignsSha256: string;
  agentRunId: string;
  fps: 30;
  durationFrames: number;
  primaryAspectRatio: StoryboardPrimaryAspectRatio;
  allowedSourceRatios: StoryboardSourceRatio[];
  shots: StoryboardDirectorShot[];
}

export interface StoryboardDocument extends Omit<
  StoryboardDirectorOutputDocument,
  "shots"
> {
  agentRunIds?: string[];
  revision: number;
  approvalStatus: StoryboardApprovalStatus;
  shots: StoryboardShot[];
}

export interface StoryboardValidationExpectations {
  projectId: string;
  sourceId: string;
  episodeId: string;
  timelineSha256: string;
  beatMapSha256: string;
  characterDesignsSha256: string;
  agentRunId: string;
  durationFrames: number;
  primaryAspectRatio: StoryboardPrimaryAspectRatio;
  allowedSourceRatios: readonly StoryboardSourceRatio[];
  narrationSegmentIds: readonly string[];
  characterStateIds: readonly string[];
  textIdentityIds: readonly string[];
  coverageStartFrame?: number;
  coverageEndFrame?: number;
  shotSlots?: readonly Readonly<{
    startFrame: number;
    endFrame: number;
  }>[];
}

export interface PromptWriterPrompt {
  id: string;
  shotId: string;
  prompt: string;
  negativePrompt: string;
  characterStateIds: string[];
  textIdentityIds: string[];
}

export interface PromptWriterOutputDocument {
  schemaVersion: 1;
  projectId: string;
  sourceId: string;
  episodeId: string;
  storyboardSha256: string;
  characterDesignsSha256: string;
  imageGenerationConfigurationSha256: string;
  agentRunId: string;
  prompts: PromptWriterPrompt[];
}

export interface PromptManifestItem extends PromptWriterPrompt {
  continuityReferenceShotId?: string;
  characterDesignIds: string[];
  localReferenceIds: string[];
  sourceRatio: StoryboardSourceRatio;
  imageModel: StoryboardImageModel;
  quality: "2k";
  userEdited: boolean;
}

export interface PromptManifestDocument extends Omit<
  PromptWriterOutputDocument,
  "prompts"
> {
  revision: number;
  prompts: PromptManifestItem[];
}

export interface PromptWriterValidationExpectations {
  projectId: string;
  sourceId: string;
  episodeId: string;
  storyboardSha256: string;
  characterDesignsSha256: string;
  imageGenerationConfigurationSha256: string;
  agentRunId: string;
  storyboard: StoryboardDocument;
}

export interface PromptManifestValidationExpectations extends Omit<
  PromptWriterValidationExpectations,
  "agentRunId"
> {
  defaultImageModel: StoryboardImageModel;
  quality: "2k";
  characterCatalog: CharacterDesignCatalogDocument;
}

export interface StoryboardImageGenerationConfiguration {
  model: StoryboardImageModel;
  quality: "2k";
  stylePrefix: string;
  allowedSourceRatios: readonly StoryboardSourceRatio[];
}

export interface PromptManifestBuildContext {
  storyboard: StoryboardDocument;
  characterCatalog: CharacterDesignCatalogDocument;
  projectImageGeneration: StoryboardImageGenerationConfiguration;
}

export class StoryboardContractProblem extends Error {
  constructor(
    readonly code:
      | "storyboard_director.resource_limit"
      | "storyboard_director.schema_invalid"
      | "storyboard_director.semantic_invalid"
      | "storyboard.resource_limit"
      | "storyboard.schema_invalid"
      | "storyboard.semantic_invalid"
      | "prompt_writer.resource_limit"
      | "prompt_writer.schema_invalid"
      | "prompt_writer.semantic_invalid"
      | "prompt_manifest.resource_limit"
      | "prompt_manifest.schema_invalid"
      | "prompt_manifest.semantic_invalid",
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = "StoryboardContractProblem";
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateStoryboardDirectorOutput =
  ajv.compile<StoryboardDirectorOutputDocument>(storyboardDirectorOutputSchema);
const validateStoryboard = ajv.compile<StoryboardDocument>(storyboardSchema);
const validatePromptWriterOutput = ajv.compile<PromptWriterOutputDocument>(
  promptWriterOutputSchema,
);
const validatePromptManifest =
  ajv.compile<PromptManifestDocument>(promptManifestSchema);

export function assertValidStoryboardDirectorOutput(
  value: unknown,
  expectations: StoryboardValidationExpectations,
): StoryboardDirectorOutputDocument {
  const document = assertValidStoryboardDirectorOutputSchema(value);
  const issues = storyboardSemanticIssues(document, expectations);
  if (issues.length > 0) {
    throw new StoryboardContractProblem(
      "storyboard_director.semantic_invalid",
      issues,
    );
  }
  return document;
}

export function assertValidStoryboardDirectorOutputSchema(
  value: unknown,
): StoryboardDirectorOutputDocument {
  assertStoryboardDirectorOutputBudgets(value);
  if (!validateStoryboardDirectorOutput(value)) {
    throw new StoryboardContractProblem(
      "storyboard_director.schema_invalid",
      schemaIssues(validateStoryboardDirectorOutput.errors),
    );
  }
  return value;
}

export function assertStoryboardDirectorOutputBudgets(value: unknown): void {
  assertStoryboardCollectionBudgets(value, "storyboard_director");
}

export function assertValidStoryboardDocument(
  value: unknown,
  expectations?: StoryboardValidationExpectations,
): StoryboardDocument {
  assertStoryboardCollectionBudgets(value, "storyboard");
  if (!validateStoryboard(value)) {
    throw new StoryboardContractProblem(
      "storyboard.schema_invalid",
      schemaIssues(validateStoryboard.errors),
    );
  }
  const issues = storyboardSemanticIssues(value, expectations);
  if (issues.length > 0) {
    throw new StoryboardContractProblem("storyboard.semantic_invalid", issues);
  }
  return value;
}

export function createStoryboardDocument(
  output: StoryboardDirectorOutputDocument,
  options: { approvalStatus: StoryboardApprovalStatus },
): StoryboardDocument {
  return {
    ...structuredClone(output),
    revision: 1,
    approvalStatus: options.approvalStatus,
    shots: output.shots.map((shot) => ({
      ...structuredClone(shot),
      userEdited: false,
    })),
  };
}

export function assertValidPromptWriterOutput(
  value: unknown,
  expectations: PromptWriterValidationExpectations,
): PromptWriterOutputDocument {
  assertPromptCollectionBudgets(value, "prompt_writer");
  if (!validatePromptWriterOutput(value)) {
    throw new StoryboardContractProblem(
      "prompt_writer.schema_invalid",
      schemaIssues(validatePromptWriterOutput.errors),
    );
  }
  const issues = promptWriterSemanticIssues(value, expectations);
  if (issues.length > 0) {
    throw new StoryboardContractProblem(
      "prompt_writer.semantic_invalid",
      issues,
    );
  }
  return value;
}

export function assertValidPromptManifest(
  value: unknown,
  expectations?: PromptManifestValidationExpectations,
): PromptManifestDocument {
  assertPromptCollectionBudgets(value, "prompt_manifest");
  if (!validatePromptManifest(value)) {
    throw new StoryboardContractProblem(
      "prompt_manifest.schema_invalid",
      schemaIssues(validatePromptManifest.errors),
    );
  }
  if (expectations === undefined) return value;
  const issues = promptManifestSemanticIssues(value, expectations);
  if (issues.length > 0) {
    throw new StoryboardContractProblem(
      "prompt_manifest.semantic_invalid",
      issues,
    );
  }
  return value;
}

export function createPromptManifest(
  output: PromptWriterOutputDocument,
  context: PromptManifestBuildContext,
): PromptManifestDocument {
  const stateToDesign = new Map(
    context.characterCatalog.characterDesigns.map((design) => [
      design.stateId,
      design,
    ]),
  );
  const shotById = new Map(
    context.storyboard.shots.map((shot) => [shot.id, shot]),
  );
  const textIdentityById = new Map(
    context.characterCatalog.textIdentities.map((identity) => [
      identity.id,
      identity,
    ]),
  );
  const prompts = output.prompts.map((prompt, index): PromptManifestItem => {
    const shot = shotById.get(prompt.shotId);
    if (shot === undefined) {
      throw new StoryboardContractProblem("prompt_writer.semantic_invalid", [
        "prompts.coverage",
      ]);
    }
    const designs = prompt.characterStateIds.map((stateId) =>
      stateToDesign.get(stateId),
    );
    if (designs.some((design) => design === undefined)) {
      throw new StoryboardContractProblem("prompt_manifest.semantic_invalid", [
        "prompts.characterDesignIds",
      ]);
    }
    const resolvedDesigns = designs.filter(
      (design): design is NonNullable<typeof design> => design !== undefined,
    );
    const previousShot = context.storyboard.shots[index - 1];
    const continuityReferenceShotId =
      previousShot !== undefined &&
      sharesSettingIdentity(previousShot, shot, textIdentityById)
        ? previousShot.id
        : undefined;
    const localReferenceIds = resolvedDesigns.flatMap((design) => {
      const referenceId = selectedCharacterReferenceId(design);
      return referenceId === null ? [] : [referenceId];
    });
    if (
      localReferenceIds.length >
      STORYBOARD_CONTRACT_LIMITS.localReferenceIdsPerPrompt -
        (continuityReferenceShotId === undefined ? 0 : 1)
    ) {
      throw new StoryboardContractProblem("prompt_manifest.resource_limit", [
        "prompts.localReferenceIds",
      ]);
    }
    return {
      ...structuredClone(prompt),
      prompt: compileSimpleJimengVisualPrompt({
        stylePrefix: context.projectImageGeneration.stylePrefix,
        shot,
        continuesPreviousShot: continuityReferenceShotId !== undefined,
        protagonistIdentityPrompts: resolvedDesigns.flatMap((design) =>
          selectedCharacterReferenceId(design) === null
            ? [design.identityPrompt]
            : [],
        ),
      }),
      negativePrompt: "",
      ...(continuityReferenceShotId === undefined
        ? {}
        : { continuityReferenceShotId }),
      characterDesignIds: resolvedDesigns.map(({ id }) => id),
      localReferenceIds,
      sourceRatio: shot.sourceRatio,
      imageModel: context.projectImageGeneration.model,
      quality: context.projectImageGeneration.quality,
      userEdited: false,
    };
  });
  return {
    ...structuredClone(output),
    revision: 1,
    prompts,
  };
}

const jimengAnimeQuality =
  "二次元国风动画电影质感，精细线稿，清晰人物轮廓，细腻材质，层次丰富";

function compileSimpleJimengVisualPrompt(input: {
  stylePrefix: string;
  shot: StoryboardShot;
  continuesPreviousShot: boolean;
  protagonistIdentityPrompts: readonly string[];
}): string {
  const stylePrefix = effectiveImageStylePrefix(input.stylePrefix);
  const coreVisual = coreVisualDescription(
    input.shot.visualDescription,
    stylePrefix,
  );
  const parts = [
    input.continuesPreviousShot
      ? `${stylePrefix}，延续上一个画面，${coreVisual}`
      : `${stylePrefix}，${jimengAnimeQuality}`,
    ...(input.continuesPreviousShot ? [jimengAnimeQuality] : []),
    `光线：${input.shot.lighting}`,
    `构图：${input.shot.composition}`,
    `场景：${input.shot.scene}`,
    promptPart("主角设定", input.protagonistIdentityPrompts),
    promptPart("人物", input.shot.characters),
    `动作：${input.shot.action}`,
    `表情：${input.shot.expression}`,
    promptPart("道具", input.shot.props),
    input.continuesPreviousShot ? null : `核心画面：${coreVisual}`,
  ].filter((part): part is string => part !== null);
  return boundedPrompt(parts, STORYBOARD_CONTRACT_LIMITS.promptCharacters);
}

function coreVisualDescription(
  visualDescription: string,
  stylePrefix: string,
): string {
  const original = visualDescription.trim();
  let visible = original;
  for (const prefix of new Set([
    stylePrefix,
    "二次元仙侠世界",
    "二次元中国仙侠动画风格",
  ])) {
    if (!visible.startsWith(prefix)) continue;
    visible = visible
      .slice(prefix.length)
      .replace(/^[\s，。；:：—-]+/u, "")
      .trim();
  }
  return visible.length === 0 ? original : visible;
}

function sharesSettingIdentity(
  previousShot: Readonly<StoryboardShot>,
  shot: Readonly<StoryboardShot>,
  textIdentityById: ReadonlyMap<
    string,
    CharacterDesignCatalogDocument["textIdentities"][number]
  >,
): boolean {
  const previousSettingIds = new Set(
    previousShot.textIdentityIds.filter(
      (id) => textIdentityById.get(id)?.kind === "setting",
    ),
  );
  return shot.textIdentityIds.some((id) => previousSettingIds.has(id));
}

function promptPart(label: string, values: readonly string[]): string | null {
  return values.length === 0 ? null : `${label}：${values.join("、")}`;
}

function boundedPrompt(parts: readonly string[], maximum: number): string {
  let result = "";
  for (const part of parts) {
    const separator = result.length === 0 ? "" : "；";
    const remaining = maximum - result.length - separator.length;
    if (remaining <= 0) break;
    result += separator + part.slice(0, remaining).trimEnd();
  }
  return result;
}

function storyboardSemanticIssues(
  document: StoryboardDirectorOutputDocument | StoryboardDocument,
  expectations?: StoryboardValidationExpectations,
): string[] {
  const issues: string[] = [];
  const agentRunIds =
    "agentRunIds" in document ? document.agentRunIds : undefined;
  if (agentRunIds !== undefined && agentRunIds.at(-1) !== document.agentRunId) {
    issues.push("agent_runs");
  }
  if (expectations !== undefined) {
    if (
      document.projectId !== expectations.projectId ||
      document.sourceId !== expectations.sourceId ||
      document.episodeId !== expectations.episodeId ||
      document.timelineSha256 !== expectations.timelineSha256 ||
      document.beatMapSha256 !== expectations.beatMapSha256 ||
      document.characterDesignsSha256 !== expectations.characterDesignsSha256 ||
      document.agentRunId !== expectations.agentRunId ||
      document.durationFrames !== expectations.durationFrames ||
      document.primaryAspectRatio !== expectations.primaryAspectRatio ||
      !sameSequence(
        document.allowedSourceRatios,
        expectations.allowedSourceRatios,
      )
    ) {
      issues.push("authority");
    }
  }

  let expectedStartFrame = expectations?.coverageStartFrame ?? 0;
  for (const shot of document.shots) {
    if (
      shot.startFrame !== expectedStartFrame ||
      shot.endFrame <= shot.startFrame
    ) {
      if (!issues.includes("shots.coverage")) issues.push("shots.coverage");
    }
    expectedStartFrame = shot.endFrame;
  }
  if (
    expectedStartFrame !==
      (expectations?.coverageEndFrame ?? document.durationFrames) &&
    !issues.includes("shots.coverage")
  ) {
    issues.push("shots.coverage");
  }

  if (
    expectations?.shotSlots !== undefined &&
    (document.shots.length !== expectations.shotSlots.length ||
      document.shots.some((shot, index) => {
        const slot = expectations.shotSlots?.[index];
        return (
          slot === undefined ||
          shot.startFrame !== slot.startFrame ||
          shot.endFrame !== slot.endFrame
        );
      }))
  ) {
    issues.push("shots.cadence");
  }

  if (
    new Set(document.shots.map(({ id }) => id)).size !== document.shots.length
  ) {
    issues.push("shots.ids");
  }

  const allowedRatios = new Set(document.allowedSourceRatios);
  if (
    document.allowedSourceRatios.some(
      (sourceRatio) =>
        !storyboardSourceRatioMatchesPrimaryAspectRatio(
          document.primaryAspectRatio,
          sourceRatio,
        ),
    )
  ) {
    issues.push("allowedSourceRatios.primaryAspectRatio");
  }
  if (
    document.shots.some(({ sourceRatio }) => !allowedRatios.has(sourceRatio))
  ) {
    issues.push("shots.sourceRatio");
  }
  if (
    document.shots.some(
      ({ motion }) =>
        !storyboardRectFitsCanvas(motion.startCrop) ||
        !storyboardRectFitsCanvas(motion.endCrop),
    )
  ) {
    issues.push("shots.motion.crop");
  }
  if (
    document.shots.some(({ motion, sourceRatio }) =>
      [motion.startCrop, motion.endCrop].some(
        (crop) =>
          !storyboardCropMatchesPrimaryAspectRatio(
            crop,
            sourceRatio,
            document.primaryAspectRatio,
          ),
      ),
    )
  ) {
    issues.push("shots.motion.cropAspectRatio");
  }
  if (
    document.shots.some(
      ({ motion }) => !storyboardMotionHasCoherentGeometry(motion),
    )
  ) {
    issues.push("shots.motion.geometry");
  }

  if (expectations !== undefined) {
    const narrationIds = new Set(expectations.narrationSegmentIds);
    const characterStateIds = new Set(expectations.characterStateIds);
    const textIdentityIds = new Set(expectations.textIdentityIds);
    if (
      document.shots.some((shot) =>
        shot.narrationSegmentIds.some((id) => !narrationIds.has(id)),
      )
    ) {
      issues.push("shots.narrationSegmentIds");
    }
    if (
      document.shots.some((shot) =>
        shot.characterStateIds.some((id) => !characterStateIds.has(id)),
      )
    ) {
      issues.push("shots.characterStateIds");
    }
    if (
      document.shots.some((shot) =>
        shot.textIdentityIds.some((id) => !textIdentityIds.has(id)),
      )
    ) {
      issues.push("shots.textIdentityIds");
    }
  }
  return issues;
}

function promptWriterSemanticIssues(
  document: PromptWriterOutputDocument,
  expectations: PromptWriterValidationExpectations,
): string[] {
  const issues: string[] = [];
  if (
    document.projectId !== expectations.projectId ||
    document.sourceId !== expectations.sourceId ||
    document.episodeId !== expectations.episodeId ||
    document.storyboardSha256 !== expectations.storyboardSha256 ||
    document.characterDesignsSha256 !== expectations.characterDesignsSha256 ||
    document.imageGenerationConfigurationSha256 !==
      expectations.imageGenerationConfigurationSha256 ||
    document.agentRunId !== expectations.agentRunId
  ) {
    issues.push("authority");
  }
  const shots = expectations.storyboard.shots;
  if (
    document.prompts.length !== shots.length ||
    document.prompts.some((prompt, index) => prompt.shotId !== shots[index]?.id)
  ) {
    issues.push("prompts.coverage");
    return issues;
  }
  if (
    new Set(document.prompts.map(({ id }) => id)).size !==
    document.prompts.length
  ) {
    issues.push("prompts.ids");
  }
  if (
    document.prompts.some(({ prompt }) =>
      containsPromptExclusionDirective(prompt),
    )
  ) {
    issues.push("prompts.positiveOnly");
  }
  if (
    document.prompts.some((prompt, index) => {
      const shot = shots[index]!;
      return (
        !sameSet(prompt.characterStateIds, shot.characterStateIds) ||
        !sameSet(prompt.textIdentityIds, shot.textIdentityIds)
      );
    })
  ) {
    issues.push("prompts.references");
  }
  return issues;
}

const promptExclusionDirectives = [
  /(?:避免|不要|排除|请勿|禁止|不得|切勿|严禁|杜绝)/u,
  /(?:别|莫要)(?:出现|包含|添加|加入|绘制|生成|放入|写入|带|保留|显示|呈现)/u,
  /(?:移除|删去|去掉|清除|省略|去除)(?:所有|任何|全部|画面中|背景中|镜头中)?(?:的)?(?:文字|字幕|水印|标识|标志|logo)/iu,
  /(?:不可|不能)(?:出现|包含|添加|加入|绘制|生成)/u,
  /(?:不应|不该|不宜|不准|不许|无需|不需|没有|无)(?:出现|包含|添加|加入|绘制|生成)?[^，。；;]{0,24}(?:文字|字幕|水印|标识|标志|logo)/iu,
  /(?:不|未)(?:应|该|宜|准|许|会|要)?(?:出现|包含|添加|加入|绘制|生成)[^，。；;]{0,24}(?:文字|字幕|水印|标识|标志|logo)/iu,
  /(?:文字|字幕|水印|标识|标志|logo)[^，。；;]{0,24}(?:不|未)(?:应|该|宜|准|许|会|要)?(?:出现|包含|添加|加入|绘制|生成)/iu,
  /(?:看不到|看不见|不可见|未见)[^，。；;]{0,24}(?:文字|字幕|水印|标识|标志|logo)/iu,
  /(?:负向|反向|negative)\s*(?:提示词|prompt)/iu,
  /(?:\bdo\s+not\b|\bdon't\b|\bmust\s+not\b|\bnever\b|\bwithout\b|\bavoid\b|\bexclude\b|\bomit\b|\bremove\b|\bno\s+)/iu,
  /\b(?:text|subtitles?|watermarks?|logos?|letters?)[-\s]?free\b|\bfree\s+of\b/iu,
  /(?:out\s+of\s+(?:the\s+)?frame|off[-\s]?screen|outside\s+(?:the\s+)?frame)/iu,
  /(?:画面|镜头|场景|视野)(?:之外|以外|外)/u,
] as const;

function containsPromptExclusionDirective(prompt: string): boolean {
  return promptExclusionDirectives.some((directive) => directive.test(prompt));
}

function promptManifestSemanticIssues(
  document: PromptManifestDocument,
  expectations: PromptManifestValidationExpectations,
): string[] {
  const raw: PromptWriterOutputDocument = {
    schemaVersion: document.schemaVersion,
    projectId: document.projectId,
    sourceId: document.sourceId,
    episodeId: document.episodeId,
    storyboardSha256: document.storyboardSha256,
    characterDesignsSha256: document.characterDesignsSha256,
    imageGenerationConfigurationSha256:
      document.imageGenerationConfigurationSha256,
    agentRunId: document.agentRunId,
    prompts: document.prompts.map(
      ({
        id,
        shotId,
        prompt,
        negativePrompt,
        characterStateIds,
        textIdentityIds,
      }) => ({
        id,
        shotId,
        prompt,
        negativePrompt,
        characterStateIds,
        textIdentityIds,
      }),
    ),
  };
  const issues = promptWriterSemanticIssues(raw, {
    ...expectations,
    agentRunId: document.agentRunId,
  });
  const textIdentityById = new Map(
    expectations.characterCatalog.textIdentities.map((identity) => [
      identity.id,
      identity,
    ]),
  );
  if (
    document.prompts.some((prompt, index) => {
      const shot = expectations.storyboard.shots[index];
      const previousShot = expectations.storyboard.shots[index - 1];
      const expectedReference =
        shot !== undefined &&
        previousShot !== undefined &&
        sharesSettingIdentity(previousShot, shot, textIdentityById)
          ? previousShot.id
          : undefined;
      return prompt.continuityReferenceShotId !== expectedReference;
    })
  ) {
    issues.push("prompts.continuityReferenceShotId");
  }
  const stateToDesign = new Map(
    expectations.characterCatalog.characterDesigns.map((design) => [
      design.stateId,
      design,
    ]),
  );
  if (
    document.prompts.some((prompt, index) => {
      const shot = expectations.storyboard.shots[index];
      if (shot === undefined) return true;
      const designs = prompt.characterStateIds.map((stateId) =>
        stateToDesign.get(stateId),
      );
      if (designs.some((design) => design === undefined)) return true;
      const resolvedDesigns = designs.filter(
        (design): design is NonNullable<typeof design> => design !== undefined,
      );
      const expectedLocalReferenceIds = resolvedDesigns.flatMap((design) => {
        const referenceId = selectedCharacterReferenceId(design);
        return referenceId === null ? [] : [referenceId];
      });
      return (
        !sameSequence(
          prompt.characterDesignIds,
          resolvedDesigns.map(({ id }) => id),
        ) ||
        !sameSequence(prompt.localReferenceIds, expectedLocalReferenceIds) ||
        expectedLocalReferenceIds.length +
          (prompt.continuityReferenceShotId === undefined ? 0 : 1) >
          STORYBOARD_CONTRACT_LIMITS.localReferenceIdsPerPrompt ||
        prompt.sourceRatio !== shot.sourceRatio ||
        prompt.imageModel !== expectations.defaultImageModel ||
        prompt.quality !== expectations.quality
      );
    })
  ) {
    issues.push("prompts.generationConfiguration");
  }
  return issues;
}

function assertStoryboardCollectionBudgets(
  value: unknown,
  kind: "storyboard_director" | "storyboard",
): void {
  if (!isRecord(value) || !Array.isArray(value.shots)) return;
  if (
    value.shots.length > STORYBOARD_CONTRACT_LIMITS.shots ||
    value.shots.some(
      (shot) =>
        isRecord(shot) &&
        ((Array.isArray(shot.narrationSegmentIds) &&
          shot.narrationSegmentIds.length >
            STORYBOARD_CONTRACT_LIMITS.narrationSegmentIdsPerShot) ||
          (Array.isArray(shot.characterStateIds) &&
            shot.characterStateIds.length >
              STORYBOARD_CONTRACT_LIMITS.characterStateIdsPerShot) ||
          (Array.isArray(shot.textIdentityIds) &&
            shot.textIdentityIds.length >
              STORYBOARD_CONTRACT_LIMITS.textIdentityIdsPerShot) ||
          (Array.isArray(shot.characters) &&
            shot.characters.length >
              STORYBOARD_CONTRACT_LIMITS.descriptiveItemsPerShot) ||
          (Array.isArray(shot.props) &&
            shot.props.length >
              STORYBOARD_CONTRACT_LIMITS.descriptiveItemsPerShot) ||
          (isRecord(shot.promptOverride) &&
            ((typeof shot.promptOverride.prompt === "string" &&
              shot.promptOverride.prompt.length >
                STORYBOARD_CONTRACT_LIMITS.promptCharacters) ||
              (typeof shot.promptOverride.negativePrompt === "string" &&
                shot.promptOverride.negativePrompt.length >
                  STORYBOARD_CONTRACT_LIMITS.promptCharacters)))),
    )
  ) {
    throw new StoryboardContractProblem(`${kind}.resource_limit`);
  }
}

function assertPromptCollectionBudgets(
  value: unknown,
  kind: "prompt_writer" | "prompt_manifest",
): void {
  if (!isRecord(value) || !Array.isArray(value.prompts)) return;
  if (
    value.prompts.length > STORYBOARD_CONTRACT_LIMITS.shots ||
    value.prompts.some(
      (prompt) =>
        isRecord(prompt) &&
        ((typeof prompt.prompt === "string" &&
          prompt.prompt.length > STORYBOARD_CONTRACT_LIMITS.promptCharacters) ||
          (typeof prompt.negativePrompt === "string" &&
            prompt.negativePrompt.length >
              STORYBOARD_CONTRACT_LIMITS.promptCharacters) ||
          (Array.isArray(prompt.characterStateIds) &&
            prompt.characterStateIds.length >
              STORYBOARD_CONTRACT_LIMITS.characterStateIdsPerShot) ||
          (Array.isArray(prompt.textIdentityIds) &&
            prompt.textIdentityIds.length >
              STORYBOARD_CONTRACT_LIMITS.textIdentityIdsPerShot) ||
          (kind === "prompt_manifest" &&
            Array.isArray(prompt.localReferenceIds) &&
            prompt.localReferenceIds.length >
              STORYBOARD_CONTRACT_LIMITS.localReferenceIdsPerPrompt)),
    )
  ) {
    throw new StoryboardContractProblem(`${kind}.resource_limit`);
  }
}

function optionalNonEmptyText(
  value: unknown,
  maximum: number,
  optional = true,
): boolean {
  if (value === undefined) return optional;
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximum &&
    value.trim() === value &&
    !/[\u0000]/u.test(value)
  );
}

function optionalPrompt(
  value: unknown,
  allowEmpty: boolean,
  optional = true,
): boolean {
  if (value === undefined) return optional;
  return (
    typeof value === "string" &&
    value.length <= STORYBOARD_CONTRACT_LIMITS.promptCharacters &&
    (allowEmpty || value.length > 0) &&
    !value.includes("\u0000")
  );
}

function optionalTextList(
  value: unknown,
  maximum: number,
  optional = true,
): boolean {
  if (value === undefined) return optional;
  return (
    Array.isArray(value) &&
    value.length <= maximum &&
    value.every((item) => optionalNonEmptyText(item, 256, false))
  );
}

function optionalIdList(
  value: unknown,
  prefix: string,
  maximum: number,
  optional = true,
): boolean {
  if (value === undefined) return optional;
  return (
    Array.isArray(value) &&
    value.length <= maximum &&
    new Set(value).size === value.length &&
    value.every(
      (item) =>
        typeof item === "string" &&
        item.length <= 160 &&
        item.startsWith(prefix) &&
        /^[A-Za-z0-9._-]+$/u.test(item.slice(prefix.length)),
    )
  );
}

function optionalSourceRatio(value: unknown): boolean {
  return value === undefined || isStoryboardSourceRatio(value);
}

function optionalImageModelOverride(value: unknown): boolean {
  return value === undefined || value === null || isStoryboardImageModel(value);
}

function optionalMotion(value: unknown, optional = true): boolean {
  if (value === undefined) return optional;
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["easing", "endCrop", "startCrop", "type"])
  )
    return false;
  return (
    (value.type === "slow_push_in" ||
      value.type === "slow_pull_out" ||
      value.type === "pan_horizontal" ||
      value.type === "pan_vertical") &&
    (value.easing === "linear" || value.easing === "ease_in_out") &&
    isNormalizedRect(value.startCrop) &&
    isNormalizedRect(value.endCrop)
  );
}

function isNormalizedRect(value: unknown): value is StoryboardNormalizedRect {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["height", "width", "x", "y"]) &&
    [value.x, value.y, value.width, value.height].every(
      (part) => typeof part === "number" && Number.isFinite(part),
    ) &&
    Number(value.x) >= 0 &&
    Number(value.y) >= 0 &&
    Number(value.width) > 0 &&
    Number(value.height) > 0 &&
    storyboardRectFitsCanvas(value as unknown as StoryboardNormalizedRect)
  );
}

function isSourceRatioList(value: unknown): value is StoryboardSourceRatio[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 5 &&
    new Set(value).size === value.length &&
    value.every(isStoryboardSourceRatio)
  );
}

function isStoryboardSourceRatio(
  value: unknown,
): value is StoryboardSourceRatio {
  return (
    value === "9:16" ||
    value === "16:9" ||
    value === "21:9" ||
    value === "3:4" ||
    value === "4:3"
  );
}

function isStoryboardImageModel(value: unknown): value is StoryboardImageModel {
  return (
    value === "jimeng-4.0" ||
    value === "jimeng-4.1" ||
    value === "jimeng-4.5" ||
    value === "jimeng-4.6" ||
    value === "jimeng-5.0-lite"
  );
}

function isSafePositiveInteger(value: unknown): boolean {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function sameSequence<T>(left: readonly T[], right: readonly T[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function sameSet<T>(left: readonly T[], right: readonly T[]): boolean {
  return (
    left.length === right.length && left.every((value) => right.includes(value))
  );
}

function schemaIssues(
  errors:
    null | undefined | readonly { instancePath: string; keyword: string }[],
): string[] {
  return (errors ?? []).map(
    ({ instancePath, keyword }) => `${instancePath || "/"}:${keyword}`,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  return Object.keys(value).sort().join(",") === [...keys].sort().join(",");
}

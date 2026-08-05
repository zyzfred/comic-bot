import {
  storyboardCropMatchesPrimaryAspectRatio,
  storyboardMotionHasCoherentGeometry,
  storyboardSourceRatioMatchesPrimaryAspectRatio,
} from "./storyboard-geometry";

export type StoryboardSourceRatio = "9:16" | "16:9" | "21:9" | "3:4" | "4:3";

export const STORYBOARD_TARGET_SHOT_SECONDS = 5;
export const STORYBOARD_MINIMUM_PLANNED_SHOTS = 3;

export function storyboardTargetShotCount(
  durationFrames: number,
  fps: 30 = 30,
): number {
  return Math.min(
    Math.max(1, Math.floor(durationFrames)),
    Math.max(
      STORYBOARD_MINIMUM_PLANNED_SHOTS,
      Math.round(durationFrames / (fps * STORYBOARD_TARGET_SHOT_SECONDS)),
    ),
  );
}

export type StoryboardImageModel =
  | "jimeng-4.0"
  | "jimeng-4.1"
  | "jimeng-4.5"
  | "jimeng-4.6"
  | "jimeng-5.0-lite";

export type StoryboardMotionType =
  | "slow_push_in"
  | "slow_pull_out"
  | "pan_horizontal"
  | "pan_vertical";

export interface StoryboardNormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StoryboardMotionProjection {
  type: StoryboardMotionType;
  startCrop: StoryboardNormalizedRect;
  endCrop: StoryboardNormalizedRect;
  easing: "linear" | "ease_in_out";
}

export interface StoryboardShotPatch {
  startFrame?: number;
  endFrame?: number;
  narrativeBeat?: string;
  visualDescription?: string;
  scene?: string;
  characters?: string[];
  action?: string;
  expression?: string;
  composition?: string;
  lighting?: string;
  props?: string[];
  characterStateIds?: string[];
  textIdentityIds?: string[];
  sourceRatio?: StoryboardSourceRatio;
  prompt?: string;
  negativePrompt?: string;
  motion?: StoryboardMotionProjection;
}

const storyboardShotPatchKeys = new Set([
  "action",
  "characters",
  "characterStateIds",
  "composition",
  "endFrame",
  "expression",
  "lighting",
  "motion",
  "narrativeBeat",
  "negativePrompt",
  "prompt",
  "props",
  "scene",
  "sourceRatio",
  "startFrame",
  "textIdentityIds",
  "visualDescription",
]);

export function isStoryboardShotPatch(
  value: unknown,
): value is StoryboardShotPatch {
  if (!isRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return (
    keys.length > 0 &&
    keys.every((key) => storyboardShotPatchKeys.has(key)) &&
    (!Object.hasOwn(value, "startFrame") ||
      isNonNegativeSafeInteger(value.startFrame)) &&
    (!Object.hasOwn(value, "endFrame") ||
      isPositiveSafeInteger(value.endFrame)) &&
    isOptionalPatchText(value, "narrativeBeat", 4_096, false) &&
    isOptionalPatchText(value, "visualDescription", 4_096, false) &&
    isOptionalPatchText(value, "scene", 4_096, false) &&
    isOptionalPatchText(value, "action", 4_096, false) &&
    isOptionalPatchText(value, "expression", 4_096, false) &&
    isOptionalPatchText(value, "composition", 4_096, false) &&
    isOptionalPatchText(value, "lighting", 4_096, false) &&
    isOptionalPatchText(value, "prompt", 8_192, false) &&
    isOptionalPatchText(value, "negativePrompt", 8_192, true) &&
    isOptionalPatchTextList(value, "characters", 64) &&
    isOptionalPatchTextList(value, "props", 64) &&
    isOptionalPatchIdList(
      value,
      "characterStateIds",
      "character_state_",
      192,
    ) &&
    isOptionalPatchIdList(value, "textIdentityIds", "identity_", 256) &&
    (!Object.hasOwn(value, "sourceRatio") ||
      isSourceRatio(value.sourceRatio)) &&
    (!Object.hasOwn(value, "motion") || isMotion(value.motion))
  );
}

export type EpisodeStoryboardStatus =
  | "blocked"
  | "empty"
  | "running"
  | "needs_update"
  | "waiting_approval"
  | "compiling_prompts"
  | "ready"
  | "stale"
  | "failed";

export interface StoryboardProblemProjection {
  code: string;
  messageKey: string;
  retryable: boolean;
}

export interface EpisodeStoryboardShotProjection {
  id: string;
  startFrame: number;
  endFrame: number;
  narrationSegmentIds: string[];
  narrationExcerpt: string;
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
  imageModel: StoryboardImageModel;
  motion: StoryboardMotionProjection;
  promptId?: string;
  prompt?: string;
  negativePrompt?: string;
  promptStatus: "missing" | "ready" | "failed";
  userEdited: boolean;
  problem: StoryboardProblemProjection | null;
}

export interface EpisodeStoryboardSnapshot {
  projectRevision: string;
  episodeId: string;
  timelineRevision: number;
  storyboardRevision: number | null;
  promptManifestRevision: number | null;
  status: EpisodeStoryboardStatus;
  approvalStatus: "unapproved" | "approved" | null;
  fps: 30;
  durationFrames: number;
  primaryAspectRatio: "9:16" | "16:9";
  allowedSourceRatios: StoryboardSourceRatio[];
  projectImageModel: StoryboardImageModel;
  shots: EpisodeStoryboardShotProjection[];
  problem: StoryboardProblemProjection | null;
}

export class StoryboardApiProblem extends Error {
  constructor(readonly code: "storyboard.snapshot_invalid") {
    super(code);
    this.name = "StoryboardApiProblem";
  }
}

export function assertValidEpisodeStoryboardSnapshot(
  value: unknown,
  expectedEpisodeId: string,
): EpisodeStoryboardSnapshot {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "allowedSourceRatios",
      "approvalStatus",
      "durationFrames",
      "episodeId",
      "fps",
      "primaryAspectRatio",
      "problem",
      "projectImageModel",
      "projectRevision",
      "promptManifestRevision",
      "shots",
      "status",
      "storyboardRevision",
      "timelineRevision",
    ]) ||
    value.episodeId !== expectedEpisodeId ||
    !isPortableId(value.episodeId, "episode_") ||
    !isSha256(value.projectRevision) ||
    !isPositiveSafeInteger(value.timelineRevision) ||
    !isNullablePositiveSafeInteger(value.storyboardRevision) ||
    !isNullablePositiveSafeInteger(value.promptManifestRevision) ||
    !isStoryboardStatus(value.status) ||
    !isApprovalStatus(value.approvalStatus) ||
    value.fps !== 30 ||
    !isPositiveSafeInteger(value.durationFrames) ||
    !isPrimaryAspectRatio(value.primaryAspectRatio) ||
    !isSourceRatioList(value.allowedSourceRatios) ||
    !isImageModel(value.projectImageModel) ||
    !Array.isArray(value.shots) ||
    value.shots.length > 4_096 ||
    !value.shots.every((shot) =>
      isShotProjection(shot, Number(value.durationFrames)),
    ) ||
    new Set(
      value.shots.map((shot) =>
        isRecord(shot) && typeof shot.id === "string" ? shot.id : "",
      ),
    ).size !== value.shots.length ||
    !hasValidSnapshotSemantics(value) ||
    !isProblemProjection(value.problem)
  ) {
    throw new StoryboardApiProblem("storyboard.snapshot_invalid");
  }
  return structuredClone(value) as unknown as EpisodeStoryboardSnapshot;
}

function hasValidSnapshotSemantics(
  value: Record<string, unknown>,
): boolean {
  const primaryAspectRatio = value.primaryAspectRatio as "9:16" | "16:9";
  const allowedSourceRatios =
    value.allowedSourceRatios as StoryboardSourceRatio[];
  const shots = value.shots as EpisodeStoryboardShotProjection[];
  const durationFrames = Number(value.durationFrames);
  const allowed = new Set(allowedSourceRatios);

  if (
    allowedSourceRatios.some(
      (ratio) =>
        !storyboardSourceRatioMatchesPrimaryAspectRatio(
          primaryAspectRatio,
          ratio,
        ),
    ) ||
    shots.some(
      (shot) =>
        !allowed.has(shot.sourceRatio) ||
        !storyboardCropMatchesPrimaryAspectRatio(
          shot.motion.startCrop,
          shot.sourceRatio,
          primaryAspectRatio,
        ) ||
        !storyboardCropMatchesPrimaryAspectRatio(
          shot.motion.endCrop,
          shot.sourceRatio,
          primaryAspectRatio,
        ) ||
        !storyboardMotionHasCoherentGeometry(shot.motion),
    )
  ) {
    return false;
  }
  if (shots.length === 0) {
    return [
      "blocked",
      "empty",
      "running",
      "needs_update",
      "stale",
      "failed",
    ].includes(String(value.status));
  }
  let expectedStartFrame = 0;
  for (const shot of shots) {
    if (shot.startFrame !== expectedStartFrame) return false;
    expectedStartFrame = shot.endFrame;
  }
  return expectedStartFrame === durationFrames;
}

function isShotProjection(value: unknown, durationFrames: number): boolean {
  if (!isRecord(value)) {
    return false;
  }
  const required = [
    "action",
    "characterStateIds",
    "characters",
    "composition",
    "endFrame",
    "expression",
    "id",
    "imageModel",
    "lighting",
    "motion",
    "narrationExcerpt",
    "narrationSegmentIds",
    "narrativeBeat",
    "problem",
    "promptStatus",
    "props",
    "scene",
    "sourceRatio",
    "startFrame",
    "textIdentityIds",
    "userEdited",
    "visualDescription",
  ];
  const allowed = new Set([
    ...required,
    "negativePrompt",
    "prompt",
    "promptId",
  ]);
  const keys = Object.keys(value);
  return (
    required.every((key) => key in value) &&
    keys.every((key) => allowed.has(key)) &&
    isPortableId(value.id, "shot_") &&
    isNonNegativeSafeInteger(value.startFrame) &&
    isPositiveSafeInteger(value.endFrame) &&
    Number(value.endFrame) > Number(value.startFrame) &&
    Number(value.endFrame) <= durationFrames &&
    isIdList(value.narrationSegmentIds, "narration_segment_", 1_024, true) &&
    isBoundedText(value.narrationExcerpt, 4_096, true) &&
    isBoundedText(value.narrativeBeat, 4_096, false) &&
    isBoundedText(value.visualDescription, 4_096, false) &&
    isBoundedText(value.scene, 4_096, false) &&
    isTextList(value.characters, 64) &&
    isBoundedText(value.action, 4_096, false) &&
    isBoundedText(value.expression, 4_096, false) &&
    isBoundedText(value.composition, 4_096, false) &&
    isBoundedText(value.lighting, 4_096, false) &&
    isTextList(value.props, 64) &&
    isIdList(value.characterStateIds, "character_state_", 192, false) &&
    isIdList(value.textIdentityIds, "identity_", 256, false) &&
    isSourceRatio(value.sourceRatio) &&
    isImageModel(value.imageModel) &&
    isMotion(value.motion) &&
    (value.promptId === undefined || isPortableId(value.promptId, "prompt_")) &&
    (value.prompt === undefined || isBoundedText(value.prompt, 8_192, false)) &&
    (value.negativePrompt === undefined ||
      isBoundedText(value.negativePrompt, 8_192, true)) &&
    (value.promptStatus === "missing" ||
      value.promptStatus === "ready" ||
      value.promptStatus === "failed") &&
    (value.promptStatus === "ready"
      ? typeof value.prompt === "string" &&
        typeof value.negativePrompt === "string"
      : value.promptId === undefined &&
        value.prompt === undefined &&
        value.negativePrompt === undefined) &&
    typeof value.userEdited === "boolean" &&
    isProblemProjection(value.problem)
  );
}

function isMotion(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["easing", "endCrop", "startCrop", "type"]) &&
    (value.type === "slow_push_in" ||
      value.type === "slow_pull_out" ||
      value.type === "pan_horizontal" ||
      value.type === "pan_vertical") &&
    (value.easing === "linear" || value.easing === "ease_in_out") &&
    isNormalizedRect(value.startCrop) &&
    isNormalizedRect(value.endCrop)
  );
}

function isNormalizedRect(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["height", "width", "x", "y"])
  ) {
    return false;
  }
  const parts = [value.x, value.y, value.width, value.height];
  return (
    parts.every(
      (part) => typeof part === "number" && Number.isFinite(part),
    ) &&
    Number(value.x) >= 0 &&
    Number(value.y) >= 0 &&
    Number(value.width) > 0 &&
    Number(value.height) > 0 &&
    Number(value.x) + Number(value.width) <= 1 &&
    Number(value.y) + Number(value.height) <= 1
  );
}

function isProblemProjection(value: unknown): boolean {
  return (
    value === null ||
    (isRecord(value) &&
      hasExactKeys(value, ["code", "messageKey", "retryable"]) &&
      isBoundedIdentifier(value.code, 128) &&
      isBoundedIdentifier(value.messageKey, 128) &&
      typeof value.retryable === "boolean")
  );
}

function isIdList(
  value: unknown,
  prefix: string,
  maximum: number,
  requiresItem: boolean,
): boolean {
  return (
    Array.isArray(value) &&
    (!requiresItem || value.length > 0) &&
    value.length <= maximum &&
    new Set(value).size === value.length &&
    value.every((item) => isPortableId(item, prefix))
  );
}

function isTextList(value: unknown, maximum: number): boolean {
  return (
    Array.isArray(value) &&
    value.length <= maximum &&
    value.every((item) => isBoundedText(item, 256, false))
  );
}

function isBoundedText(
  value: unknown,
  maximum: number,
  allowEmpty: boolean,
): boolean {
  return (
    typeof value === "string" &&
    value.length <= maximum &&
    (allowEmpty || value.length > 0) &&
    !/[\u0000]/u.test(value)
  );
}

function isOptionalPatchText(
  value: Record<string, unknown>,
  key: string,
  maximum: number,
  allowEmpty: boolean,
): boolean {
  return (
    !Object.hasOwn(value, key) ||
    (isBoundedText(value[key], maximum, allowEmpty) &&
      value[key] === String(value[key]).trim())
  );
}

function isOptionalPatchTextList(
  value: Record<string, unknown>,
  key: string,
  maximumItems: number,
): boolean {
  if (!Object.hasOwn(value, key)) {
    return true;
  }
  const items = value[key];
  return (
    Array.isArray(items) &&
    items.length <= maximumItems &&
    items.every(
      (item) =>
        isBoundedText(item, 256, false) && item === String(item).trim(),
    )
  );
}

function isOptionalPatchIdList(
  value: Record<string, unknown>,
  key: string,
  prefix: string,
  maximumItems: number,
): boolean {
  return (
    !Object.hasOwn(value, key) ||
    isIdList(value[key], prefix, maximumItems, false)
  );
}

function isPortableId(value: unknown, prefix: string): value is string {
  return (
    typeof value === "string" &&
    value.length <= 160 &&
    value.startsWith(prefix) &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value.slice(prefix.length))
  );
}

function isBoundedIdentifier(value: unknown, maximum: number): boolean {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximum &&
    /^[a-z][a-z0-9_.-]*$/u.test(value)
  );
}

function isStoryboardStatus(value: unknown): boolean {
  return (
    value === "blocked" ||
    value === "empty" ||
    value === "running" ||
    value === "needs_update" ||
    value === "waiting_approval" ||
    value === "compiling_prompts" ||
    value === "ready" ||
    value === "stale" ||
    value === "failed"
  );
}

function isApprovalStatus(value: unknown): boolean {
  return value === null || value === "unapproved" || value === "approved";
}

function isPrimaryAspectRatio(value: unknown): boolean {
  return value === "9:16" || value === "16:9";
}

function isSourceRatioList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 5 &&
    new Set(value).size === value.length &&
    value.every(isSourceRatio)
  );
}

function isSourceRatio(value: unknown): value is StoryboardSourceRatio {
  return (
    value === "9:16" ||
    value === "16:9" ||
    value === "21:9" ||
    value === "3:4" ||
    value === "4:3"
  );
}

function isImageModel(value: unknown): value is StoryboardImageModel {
  return (
    value === "jimeng-4.0" ||
    value === "jimeng-4.1" ||
    value === "jimeng-4.5" ||
    value === "jimeng-4.6" ||
    value === "jimeng-5.0-lite"
  );
}

function isSha256(value: unknown): boolean {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function isNullablePositiveSafeInteger(value: unknown): boolean {
  return value === null || isPositiveSafeInteger(value);
}

function isPositiveSafeInteger(value: unknown): boolean {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function isNonNegativeSafeInteger(value: unknown): boolean {
  return Number.isSafeInteger(value) && Number(value) >= 0;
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

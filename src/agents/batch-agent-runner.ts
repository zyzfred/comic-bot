import type {
  ScriptAnalysisDocument,
  ScriptStructure,
  SourceScriptProjection,
} from "../shared/script-analysis-contract";
import { assertValidScriptAnalysis } from "../shared/script-analysis-contract";
import type { CharacterDesignCatalogDocument } from "../shared/character-design-contract";
import { assertValidCharacterDesignCatalog } from "../shared/character-design-contract";
import type {
  EpisodeNarrationSegment,
  EpisodeSubtitleEvent,
  EpisodeTimelineMarker,
} from "../shared/episode-timeline-contract";
import type {
  StoryboardBeatContext,
  StoryboardCadenceSlot,
} from "../storyboard/storyboard-cadence";
import type {
  StoryboardDocument,
  StoryboardImageGenerationConfiguration,
  StoryboardSourceRatio,
} from "../shared/storyboard-contract";
import { assertValidStoryboardDocument } from "../shared/storyboard-contract";

export type BatchAgentTaskContext =
  | {
      kind: "character_design";
      analysisSha256: string;
      scriptAnalysis: ScriptAnalysisDocument;
    }
  | StoryboardBatchAgentTaskContext
  | PromptCompilationBatchAgentTaskContext;

export interface StoryboardBatchAgentTaskContext {
  kind: "storyboard";
  timelineSha256: string;
  timeline: {
    schemaVersion: 2;
    projectId: string;
    episodeId: string;
    fps: 30;
    primaryAspectRatio: "9:16" | "16:9";
    durationFrames: number;
    sourceId: string;
    narrationMasterSha256: string;
  };
  beatMapSha256: string;
  characterDesignsSha256: string;
  characterDesigns: CharacterDesignCatalogDocument;
  allowedSourceRatios: StoryboardSourceRatio[];
  cadence: {
    targetShotCount: number;
    targetShotFrames: number;
  };
  window: {
    index: number;
    count: number;
    startFrame: number;
    endFrame: number;
    shotSlots: StoryboardCadenceSlot[];
    narrationSegments: EpisodeNarrationSegment[];
    subtitleEvents: EpisodeSubtitleEvent[];
    markers: EpisodeTimelineMarker[];
    beatContext: StoryboardBeatContext;
  };
  retryTarget?: {
    shotId: string;
    startFrame: number;
    endFrame: number;
    narrationSegmentIds: string[];
  };
}

export interface PromptCompilationBatchAgentTaskContext {
  kind: "prompt_compilation";
  storyboardSha256: string;
  storyboard: StoryboardDocument;
  characterDesignsSha256: string;
  characterDesigns: CharacterDesignCatalogDocument;
  imageGenerationConfigurationSha256: string;
  imageGeneration: StoryboardImageGenerationConfiguration;
}

export interface BatchAgentResolveRequest {
  profileId: string;
  projectPath: string;
  expectedProjectIdentity: BatchAgentProjectIdentity;
}

export interface BatchAgentProjectIdentity {
  schemaVersion: number;
  projectId: string;
  packagePath: string;
  device: string;
  inode: string;
}

export interface BatchAgentRuntimeIdentity {
  kind: "codex" | "kimi" | "custom";
  installationId: string;
  version: string;
  model: string;
  adapterVersion: string;
  executionFingerprint: string;
  /**
   * Adapter-owned compatibility declaration for an explicitly requested local
   * artifact resume. This is deliberately not part of the execution plan or
   * cache identity: it only describes which older adapter artifacts the
   * current adapter knows how to validate before an operator chooses resume.
   */
  legacyArtifactResume?: {
    priorAdapterVersions: readonly string[];
  };
}

export interface BatchAgentRunRequest extends BatchAgentResolveRequest {
  runId: string;
  expectedOutputSchemaSha256: string;
  expectedRuntimeIdentity: BatchAgentRuntimeIdentity;
  source: SourceScriptProjection;
  sourceText: string;
  structure: ScriptStructure;
  taskContext?: BatchAgentTaskContext;
}

export interface BatchAgentRunResult {
  structuredOutput: unknown;
  usage?: {
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
    providerCost?: number;
    currency?: string;
  };
}

export interface BatchAgentRunner {
  resolve(
    request: BatchAgentResolveRequest,
  ): Promise<BatchAgentRuntimeIdentity>;
  run(request: BatchAgentRunRequest): Promise<BatchAgentRunResult>;
  cancel(runId: string): Promise<boolean>;
}

export function isBatchAgentTaskContext(
  value: unknown,
  source: unknown,
  sourceText: unknown,
): value is BatchAgentTaskContext {
  if (
    typeof value !== "object" ||
    value === null ||
    !("kind" in value) ||
    typeof source !== "object" ||
    source === null ||
    !("id" in source) ||
    typeof source.id !== "string" ||
    !("sha256" in source) ||
    typeof source.sha256 !== "string" ||
    typeof sourceText !== "string"
  ) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  const validatedSource = { id: source.id, sha256: source.sha256 };
  if (candidate.kind === "character_design") {
    return isCharacterDesignTaskContext(candidate, validatedSource, sourceText);
  }
  if (candidate.kind === "storyboard") {
    return isStoryboardTaskContext(candidate, validatedSource);
  }
  if (candidate.kind === "prompt_compilation") {
    return isPromptCompilationTaskContext(candidate, validatedSource);
  }
  return false;
}

function isCharacterDesignTaskContext(
  value: Record<string, unknown>,
  source: { id: string; sha256: string },
  sourceText: string,
): boolean {
  if (
    Object.keys(value).sort().join(",") !==
      "analysisSha256,kind,scriptAnalysis" ||
    !("analysisSha256" in value) ||
    typeof value.analysisSha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.analysisSha256) ||
    !("scriptAnalysis" in value) ||
    typeof value.scriptAnalysis !== "object" ||
    value.scriptAnalysis === null ||
    !("agentRunId" in value.scriptAnalysis) ||
    typeof value.scriptAnalysis.agentRunId !== "string"
  ) {
    return false;
  }
  try {
    assertValidScriptAnalysis(value.scriptAnalysis, {
      sourceId: source.id,
      sourceSha256: source.sha256,
      agentRunId: value.scriptAnalysis.agentRunId,
      sourceText,
    });
    return true;
  } catch {
    return false;
  }
}

function isStoryboardTaskContext(
  value: Record<string, unknown>,
  source: { id: string; sha256: string },
): boolean {
  const keys = [
    "allowedSourceRatios",
    "beatMapSha256",
    "cadence",
    "characterDesigns",
    "characterDesignsSha256",
    "kind",
    "timeline",
    "timelineSha256",
    "window",
    ...(Object.hasOwn(value, "retryTarget") ? ["retryTarget"] : []),
  ];
  if (
    !hasExactKeys(value, keys) ||
    !isSha256(value.timelineSha256) ||
    !isSha256(value.beatMapSha256) ||
    !isSha256(value.characterDesignsSha256) ||
    !isAllowedSourceRatios(value.allowedSourceRatios)
  ) {
    return false;
  }
  try {
    const timeline = storyboardTimelineAuthority(value.timeline);
    const window = storyboardWindow(
      value.window,
      timeline.durationFrames,
      Object.hasOwn(value, "retryTarget"),
    );
    const cadence = storyboardCadence(value.cadence);
    const narrationSegmentIds = new Set(
      window.narrationSegments.map(({ id }) => id),
    );
    if (
      timeline.sourceId !== source.id ||
      cadence.targetShotCount < window.shotSlots.length ||
      (Object.hasOwn(value, "retryTarget") &&
        !isStoryboardRetryTarget(
          value.retryTarget,
          timeline.durationFrames,
          narrationSegmentIds,
        ))
    ) {
      return false;
    }
    assertCharacterCatalogForSource(
      value.characterDesigns,
      timeline.projectId,
      source,
    );
    return true;
  } catch {
    return false;
  }
}

function isStoryboardRetryTarget(
  value: unknown,
  durationFrames: number,
  narrationSegmentIds: ReadonlySet<string>,
): boolean {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (
    !hasExactKeys(candidate, [
      "endFrame",
      "narrationSegmentIds",
      "shotId",
      "startFrame",
    ]) ||
    typeof candidate.shotId !== "string" ||
    !/^shot_[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(candidate.shotId) ||
    !Number.isSafeInteger(candidate.startFrame) ||
    !Number.isSafeInteger(candidate.endFrame) ||
    Number(candidate.startFrame) < 0 ||
    Number(candidate.endFrame) <= Number(candidate.startFrame) ||
    Number(candidate.endFrame) > durationFrames ||
    !Array.isArray(candidate.narrationSegmentIds) ||
    candidate.narrationSegmentIds.length === 0 ||
    candidate.narrationSegmentIds.length > 1_024 ||
    new Set(candidate.narrationSegmentIds).size !==
      candidate.narrationSegmentIds.length
  ) {
    return false;
  }
  return candidate.narrationSegmentIds.every(
    (id) => typeof id === "string" && narrationSegmentIds.has(id),
  );
}

function storyboardTimelineAuthority(value: unknown): StoryboardBatchAgentTaskContext["timeline"] {
  if (typeof value !== "object" || value === null) {
    throw new Error("storyboard.timeline.invalid");
  }
  const candidate = value as Record<string, unknown>;
  if (
    !hasExactKeys(candidate, [
      "durationFrames",
      "episodeId",
      "fps",
      "narrationMasterSha256",
      "primaryAspectRatio",
      "projectId",
      "schemaVersion",
      "sourceId",
    ]) ||
    candidate.schemaVersion !== 2 ||
    candidate.fps !== 30 ||
    !validId(candidate.projectId, "project_") ||
    !validId(candidate.episodeId, "episode_") ||
    !validId(candidate.sourceId, "source_") ||
    (candidate.primaryAspectRatio !== "9:16" &&
      candidate.primaryAspectRatio !== "16:9") ||
    !positiveSafeInteger(candidate.durationFrames) ||
    !isSha256(candidate.narrationMasterSha256)
  ) {
    throw new Error("storyboard.timeline.invalid");
  }
  return candidate as unknown as StoryboardBatchAgentTaskContext["timeline"];
}

function storyboardCadence(value: unknown): StoryboardBatchAgentTaskContext["cadence"] {
  if (typeof value !== "object" || value === null) {
    throw new Error("storyboard.cadence.invalid");
  }
  const candidate = value as Record<string, unknown>;
  if (
    !hasExactKeys(candidate, ["targetShotCount", "targetShotFrames"]) ||
    !positiveSafeInteger(candidate.targetShotCount) ||
    !positiveSafeInteger(candidate.targetShotFrames)
  ) {
    throw new Error("storyboard.cadence.invalid");
  }
  return candidate as unknown as StoryboardBatchAgentTaskContext["cadence"];
}

function storyboardWindow(
  value: unknown,
  durationFrames: number,
  allowReferencedNarrationOutsideWindow = false,
): StoryboardBatchAgentTaskContext["window"] {
  if (typeof value !== "object" || value === null) {
    throw new Error("storyboard.window.invalid");
  }
  const candidate = value as Record<string, unknown>;
  if (
    !hasExactKeys(candidate, [
      "beatContext",
      "count",
      "endFrame",
      "index",
      "markers",
      "narrationSegments",
      "shotSlots",
      "startFrame",
      "subtitleEvents",
    ]) ||
    !positiveSafeInteger(candidate.index) ||
    !positiveSafeInteger(candidate.count) ||
    Number(candidate.index) > Number(candidate.count) ||
    !nonNegativeSafeInteger(candidate.startFrame) ||
    !positiveSafeInteger(candidate.endFrame) ||
    Number(candidate.endFrame) <= Number(candidate.startFrame) ||
    Number(candidate.endFrame) > durationFrames ||
    !Array.isArray(candidate.shotSlots) ||
    candidate.shotSlots.length === 0 ||
    candidate.shotSlots.length > 12 ||
    !Array.isArray(candidate.narrationSegments) ||
    candidate.narrationSegments.length === 0 ||
    !Array.isArray(candidate.subtitleEvents) ||
    !Array.isArray(candidate.markers) ||
    !validBeatContext(candidate.beatContext)
  ) {
    throw new Error("storyboard.window.invalid");
  }
  const startFrame = Number(candidate.startFrame);
  const endFrame = Number(candidate.endFrame);
  const narrationSegments = candidate.narrationSegments as Array<Record<string, unknown>>;
  const referencedNarrationIds = new Set(
    (candidate.shotSlots as Array<Record<string, unknown>>).flatMap((slot) =>
      Array.isArray(slot.narrationSegmentIds)
        ? slot.narrationSegmentIds.filter(
            (id): id is string => typeof id === "string",
          )
        : [],
    ),
  );
  if (
    narrationSegments.some(
      (segment) =>
        !validId(segment.id, "narration_segment_") ||
        !nonNegativeSafeInteger(segment.startFrame) ||
        !positiveSafeInteger(segment.endFrame) ||
        ((Number(segment.endFrame) <= startFrame ||
          Number(segment.startFrame) >= endFrame) &&
          (!allowReferencedNarrationOutsideWindow ||
            !referencedNarrationIds.has(String(segment.id)))) ||
        typeof segment.spokenText !== "string" ||
        segment.spokenText.length === 0,
    )
  ) {
    throw new Error("storyboard.window.invalid");
  }
  const narrationIds = new Set(narrationSegments.map(({ id }) => id as string));
  const firstSlot = candidate.shotSlots[0];
  if (typeof firstSlot !== "object" || firstSlot === null) {
    throw new Error("storyboard.window.invalid");
  }
  const firstOrdinal = (firstSlot as Record<string, unknown>).ordinal;
  if (!positiveSafeInteger(firstOrdinal)) {
    throw new Error("storyboard.window.invalid");
  }
  let expectedStartFrame = startFrame;
  for (const [index, rawSlot] of candidate.shotSlots.entries()) {
    if (typeof rawSlot !== "object" || rawSlot === null) {
      throw new Error("storyboard.window.invalid");
    }
    const slot = rawSlot as Record<string, unknown>;
    if (
      !hasExactKeys(slot, [
        "endFrame",
        "narrationSegmentIds",
        "ordinal",
        "startFrame",
      ]) ||
      slot.ordinal !== Number(firstOrdinal) + index ||
      slot.startFrame !== expectedStartFrame ||
      !positiveSafeInteger(slot.endFrame) ||
      Number(slot.endFrame) <= expectedStartFrame ||
      !Array.isArray(slot.narrationSegmentIds) ||
      slot.narrationSegmentIds.length === 0 ||
      slot.narrationSegmentIds.some(
        (id) => typeof id !== "string" || !narrationIds.has(id),
      )
    ) {
      throw new Error("storyboard.window.invalid");
    }
    expectedStartFrame = Number(slot.endFrame);
  }
  if (expectedStartFrame !== endFrame) {
    throw new Error("storyboard.window.invalid");
  }
  return candidate as unknown as StoryboardBatchAgentTaskContext["window"];
}

function validBeatContext(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    hasExactKeys(candidate, ["beats", "sections"]) &&
    Array.isArray(candidate.beats) &&
    Array.isArray(candidate.sections)
  );
}

function isPromptCompilationTaskContext(
  value: Record<string, unknown>,
  source: { id: string; sha256: string },
): boolean {
  if (
    !hasExactKeys(value, [
      "characterDesigns",
      "characterDesignsSha256",
      "imageGeneration",
      "imageGenerationConfigurationSha256",
      "kind",
      "storyboard",
      "storyboardSha256",
    ]) ||
    !isSha256(value.storyboardSha256) ||
    !isSha256(value.characterDesignsSha256) ||
    !isSha256(value.imageGenerationConfigurationSha256) ||
    !isImageGenerationConfiguration(value.imageGeneration)
  ) {
    return false;
  }
  try {
    const storyboard = assertValidStoryboardDocument(value.storyboard);
    if (
      storyboard.sourceId !== source.id ||
      storyboard.characterDesignsSha256 !== value.characterDesignsSha256 ||
      !sameSequence(
        storyboard.allowedSourceRatios,
        value.imageGeneration.allowedSourceRatios,
      )
    ) {
      return false;
    }
    assertCharacterCatalogForSource(
      value.characterDesigns,
      storyboard.projectId,
      source,
    );
    return true;
  } catch {
    return false;
  }
}

function assertCharacterCatalogForSource(
  value: unknown,
  projectId: string,
  source: { id: string; sha256: string },
): CharacterDesignCatalogDocument {
  if (
    typeof value !== "object" ||
    value === null ||
    !("analysisSha256" in value) ||
    typeof value.analysisSha256 !== "string"
  ) {
    throw new Error("character_designs.invalid");
  }
  return assertValidCharacterDesignCatalog(value, {
    projectId,
    sourceId: source.id,
    sourceSha256: source.sha256,
    analysisSha256: value.analysisSha256,
  });
}

function isImageGenerationConfiguration(
  value: unknown,
): value is StoryboardImageGenerationConfiguration {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    hasExactKeys(candidate, [
      "allowedSourceRatios",
      "model",
      "quality",
      "stylePrefix",
    ]) &&
    (candidate.model === "jimeng-4.0" ||
      candidate.model === "jimeng-4.1" ||
      candidate.model === "jimeng-4.5" ||
      candidate.model === "jimeng-4.6") &&
    candidate.quality === "2k" &&
    typeof candidate.stylePrefix === "string" &&
    candidate.stylePrefix.length >= 1 &&
    candidate.stylePrefix.length <= 200 &&
    candidate.stylePrefix.trim() === candidate.stylePrefix &&
    isAllowedSourceRatios(candidate.allowedSourceRatios)
  );
}

function isAllowedSourceRatios(
  value: unknown,
): value is StoryboardSourceRatio[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 5 &&
    new Set(value).size === value.length &&
    value.every(
      (ratio) =>
        ratio === "9:16" ||
        ratio === "16:9" ||
        ratio === "21:9" ||
        ratio === "3:4" ||
        ratio === "4:3",
    )
  );
}

function hasExactKeys(
  value: object,
  keys: readonly string[],
): boolean {
  return Object.keys(value).sort().join(",") === [...keys].sort().join(",");
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function validId(value: unknown, prefix: string): value is string {
  return (
    typeof value === "string" &&
    value.length <= 160 &&
    value.startsWith(prefix) &&
    /^[A-Za-z0-9._-]+$/u.test(value.slice(prefix.length))
  );
}

function nonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function positiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function sameSequence<T>(left: readonly T[], right: readonly T[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => item === right[index])
  );
}

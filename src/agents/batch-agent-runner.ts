import type {
  ScriptAnalysisDocument,
  ScriptStructure,
  SourceScriptProjection,
} from "../shared/script-analysis-contract";
import { assertValidScriptAnalysis } from "../shared/script-analysis-contract";
import type { BgmBeatMapDocument } from "../shared/bgm-contract";
import { assertBgmBeatMapDocument } from "../shared/bgm-contract";
import type { CharacterDesignCatalogDocument } from "../shared/character-design-contract";
import { assertValidCharacterDesignCatalog } from "../shared/character-design-contract";
import type { EpisodeTimelineDocument } from "../shared/episode-timeline-contract";
import { assertEpisodeTimelineDocument } from "../shared/episode-timeline-contract";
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
  timeline: EpisodeTimelineDocument;
  beatMapSha256: string;
  beatMap: BgmBeatMapDocument;
  characterDesignsSha256: string;
  characterDesigns: CharacterDesignCatalogDocument;
  allowedSourceRatios: StoryboardSourceRatio[];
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
    "beatMap",
    "beatMapSha256",
    "characterDesigns",
    "characterDesignsSha256",
    "kind",
    "timeline",
    "timelineSha256",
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
    const timeline = assertEpisodeTimelineDocument(value.timeline);
    const beatMap = assertBgmBeatMapDocument(
      value.beatMap,
      timeline.durationFrames,
    );
    if (
      timeline.sourceId !== source.id ||
      beatMap.episodeId !== timeline.episodeId ||
      beatMap.timelineSha256 !== value.timelineSha256 ||
      (Object.hasOwn(value, "retryTarget") &&
        !isStoryboardRetryTarget(value.retryTarget, timeline))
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
  timeline: EpisodeTimelineDocument,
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
    Number(candidate.endFrame) > timeline.durationFrames ||
    !Array.isArray(candidate.narrationSegmentIds) ||
    candidate.narrationSegmentIds.length === 0 ||
    candidate.narrationSegmentIds.length > 1_024 ||
    new Set(candidate.narrationSegmentIds).size !==
      candidate.narrationSegmentIds.length
  ) {
    return false;
  }
  const timelineSegmentIds = new Set(
    timeline.narrationSegments.map(({ id }) => id),
  );
  return candidate.narrationSegmentIds.every(
    (id) => typeof id === "string" && timelineSegmentIds.has(id),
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
    hasExactKeys(candidate, ["allowedSourceRatios", "model", "quality"]) &&
    (candidate.model === "jimeng-4.0" ||
      candidate.model === "jimeng-4.1" ||
      candidate.model === "jimeng-4.5" ||
      candidate.model === "jimeng-4.6") &&
    candidate.quality === "2k" &&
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

function sameSequence<T>(left: readonly T[], right: readonly T[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => item === right[index])
  );
}

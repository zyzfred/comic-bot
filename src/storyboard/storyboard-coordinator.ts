import { createHash, randomUUID } from "node:crypto";

import type {
  BatchAgentRunRequest,
  BatchAgentRunResult,
  BatchAgentRunner,
  BatchAgentRuntimeIdentity,
  BatchAgentTaskContext,
} from "../agents/batch-agent-runner";
import {
  buildBatchAgentPrompt,
  serializeBatchAgentTask,
} from "../agents/batch-agent-task";
import { ProductionProblem } from "../engine/production-engine";
import type { ProductionEvent } from "../engine/production-engine";
import type {
  PromptWriterExecutionProfile,
  ProjectStore,
  StoryboardDirectorExecutionProfile,
  EpisodeImageGenerationDagState,
  StoredCandidateManifestArtifact,
  StoredSelectionManifestArtifact,
  StoredStoryboardArtifact,
  PreparedEpisodeStoryboardGeneration,
} from "../project-store/project-store";
import type {
  DagEpisodeStoryboardAuthority,
  DagPromptCompilationInputHashes,
  DagStateNode,
  DagStoryboardInputHashes,
} from "../project-store/dag-state-store";
import type {
  AgentRunDocument,
  AgentRunProblem,
  AgentRunUsage,
} from "../shared/agent-run-contract";
import type {
  EpisodeStoryboardSnapshot,
  EpisodeStoryboardStatus,
  StoryboardShotPatch,
  StoryboardProblemProjection,
} from "../shared/storyboard-api";
import { isStoryboardShotPatch } from "../shared/storyboard-api";
import {
  assertValidPromptManifest,
  assertValidPromptWriterOutput,
  assertValidStoryboardDocument,
  assertValidStoryboardDirectorOutput,
  assertValidStoryboardDirectorOutputSchema,
  assertStoryboardDirectorOutputBudgets,
  createCropSafeStoryboardMotion,
  createPromptManifest,
  createStoryboardDocument,
  PROMPT_MANIFEST_SCHEMA_ID,
  PROMPT_COMPILATION_CONTRACT_VERSION,
  PROMPT_WRITER_OUTPUT_SCHEMA_ID,
  storyboardSourceRatiosForPrimaryAspectRatio,
  STORYBOARD_CONTRACT_VERSION,
  STORYBOARD_LEGACY_CONTRACT_VERSIONS,
  STORYBOARD_DIRECTOR_OUTPUT_SCHEMA_ID,
  StoryboardContractProblem,
  type PromptManifestDocument,
  type PromptWriterOutputDocument,
  type StoryboardDocument,
  type StoryboardDirectorOutputDocument,
  type StoryboardMotionEasing,
  type StoryboardMotionType,
  type StoryboardShot,
  type StoryboardValidationExpectations,
} from "../shared/storyboard-contract";
import { extractScriptStructure } from "../shared/script-analysis-contract";
import { effectiveImageStylePrefix } from "../shared/image-generation-style";
import {
  createStoryboardCadencePlan,
  createStoryboardGenerationWindows,
  type StoryboardCadencePlan,
  type StoryboardGenerationWindow,
} from "./storyboard-cadence";

const storyboardContractHash = sha256Text(STORYBOARD_CONTRACT_VERSION);
const legacyStoryboardContractHashes = new Set(
  STORYBOARD_LEGACY_CONTRACT_VERSIONS.map(sha256Text),
);
const promptManifestContractHash = sha256Text(
  PROMPT_COMPILATION_CONTRACT_VERSION,
);

export interface RunEpisodeStoryboardInput {
  episodeId: string;
  expectedProjectRevision: string;
  expectedTimelineRevision: number;
  approvalMode?: "automatic" | "manual";
}

export interface ApproveEpisodeStoryboardInput {
  episodeId: string;
  expectedProjectRevision: string;
  expectedStoryboardRevision: number;
}

export interface CompileApprovedEpisodePromptsInput {
  episodeId: string;
  expectedProjectRevision: string;
}

export interface SaveEpisodeStoryboardShotInput {
  episodeId: string;
  shotId: string;
  expectedProjectRevision: string;
  expectedStoryboardRevision: number;
  patch: StoryboardShotPatch;
}

export interface RetryEpisodeStoryboardShotInput {
  episodeId: string;
  shotId: string;
  expectedProjectRevision: string;
  expectedStoryboardRevision: number;
}

interface AgentStageResult<TOutput> {
  output: TOutput;
  runId: string;
  cacheReused: boolean;
}

interface StableExecution<
  TProfile extends
    | StoryboardDirectorExecutionProfile
    | PromptWriterExecutionProfile,
> {
  profile: TProfile;
  runtime: BatchAgentRuntimeIdentity;
}

export class StoryboardCoordinator {
  constructor(
    private readonly projectStore: ProjectStore,
    private readonly agentRunner: BatchAgentRunner | undefined,
    private readonly emit: (
      type: string,
      episodeId: string,
      sourceId: string,
      phase?: ProductionEvent["phase"],
    ) => void = () => {},
  ) {}

  async inspect(episodeId: string): Promise<EpisodeStoryboardSnapshot> {
    const openProject = this.projectStore.inspect();
    const episodeReference = openProject.manifest.episodes.find(
      ({ id }) => id === episodeId,
    );
    if (episodeReference === undefined) {
      throw new ProductionProblem(
        "episode.not_found",
        "The Episode could not be found.",
      );
    }
    const [bundle, storyboard, promptManifest, dag] = await Promise.all([
      this.projectStore.readEpisodeTimelineBundle(episodeId),
      this.projectStore.readEpisodeStoryboard(episodeId),
      this.projectStore.readEpisodePromptManifest(episodeId),
      this.projectStore.inspectEpisodeStoryboardDagState(episodeId),
    ]);
    const current = this.projectStore.inspect();
    if (current.revision !== openProject.revision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed while the Storyboard snapshot was being read.",
        { retryable: true },
      );
    }
    const currentEpisode = current.manifest.episodes.find(
      ({ id }) => id === episodeId,
    );
    if (currentEpisode === undefined) {
      throw new ProductionProblem(
        "episode.not_found",
        "The Episode could not be found.",
      );
    }

    const promptByShotId = new Map(
      (promptManifest?.document.prompts ?? []).map((prompt) => [
        prompt.shotId,
        prompt,
      ]),
    );
    const narrationById = new Map(
      bundle.timeline.narrationSegments.map((segment) => [segment.id, segment]),
    );
    const promptFailed = terminalFailed(dag.promptCompilation);
    const cadenceNeedsUpdate =
      storyboard !== null &&
      dag.storyboard !== null &&
      legacyStoryboardContractHashes.has(
        (dag.storyboard.inputHashes as DagStoryboardInputHashes)
          .contract_version,
      );
    const problem = cadenceNeedsUpdate
      ? {
          code: "storyboard.cadence_update_required",
          messageKey: "storyboard.cadence_update_required",
          retryable: true,
        }
      : storyboardProblem(dag);
    const shots = (storyboard?.document.shots ?? []).map((shot) => {
      const compiled = promptByShotId.get(shot.id);
      // Read legacy package fields without exposing or executing their stale model choice.
      const {
        promptOverride: _privatePromptOverride,
        imageModelOverride: _legacyImageModelOverride,
        ...projectedShot
      } = structuredClone(shot) as typeof shot & {
        imageModelOverride?: unknown;
      };
      void _privatePromptOverride;
      void _legacyImageModelOverride;
      return {
        ...projectedShot,
        narrationExcerpt: boundedNarrationExcerpt(
          shot.narrationSegmentIds
            .map((id) => narrationById.get(id)?.spokenText ?? "")
            .filter((text) => text.length > 0)
            .join(""),
        ),
        imageModel: compiled?.imageModel ?? current.manifest.imageGeneration.model,
        ...(compiled === undefined || promptFailed
          ? {}
          : {
              promptId: compiled.id,
              prompt: compiled.prompt,
              negativePrompt: compiled.negativePrompt,
            }),
        promptStatus: promptFailed
          ? ("failed" as const)
          : compiled === undefined
            ? ("missing" as const)
            : ("ready" as const),
        problem: null,
      };
    });
    return {
      projectRevision: current.revision,
      episodeId,
      timelineRevision: currentEpisode.timelineRevision,
      storyboardRevision: storyboard?.document.revision ?? null,
      promptManifestRevision: promptManifest?.document.revision ?? null,
      status: cadenceNeedsUpdate
        ? "needs_update"
        : storyboardStatus(storyboard?.document ?? null, promptManifest, dag),
      approvalStatus: storyboard?.document.approvalStatus ?? null,
      fps: 30,
      durationFrames: bundle.timeline.durationFrames,
      primaryAspectRatio: current.manifest.primaryAspectRatio,
      allowedSourceRatios: storyboardSourceRatiosForPrimaryAspectRatio(
        current.manifest.primaryAspectRatio,
        current.manifest.imageGeneration.allowedSourceRatios,
      ),
      projectImageModel: current.manifest.imageGeneration.model,
      shots,
      problem,
    };
  }

  async run(input: RunEpisodeStoryboardInput): Promise<void> {
    if (this.agentRunner === undefined) {
      throw new ProductionProblem(
        "agent.batch_unavailable",
        "No batch Agent runner is available.",
        { retryable: true },
      );
    }
    const prepared = await this.projectStore.prepareEpisodeStoryboardGeneration(
      input.episodeId,
      input.expectedProjectRevision,
      input.expectedTimelineRevision,
    );
    const approvalStatus =
      input.approvalMode === "manual" ? "unapproved" : "approved";
    const storyboard = await this.generateStoryboard(
      prepared,
      approvalStatus,
      false,
    );
    if (storyboard.document.approvalStatus === "unapproved") {
      return;
    }
    const current = this.projectStore.inspect();
    const episode = current.manifest.episodes.find(
      ({ id }) => id === input.episodeId,
    );
    if (episode === undefined) {
      throw new ProductionProblem(
        "episode.not_found",
        "The Episode could not be found.",
      );
    }
    const promptPrepared =
      await this.projectStore.prepareEpisodeStoryboardGeneration(
        input.episodeId,
        current.revision,
        episode.timelineRevision,
      );
    await this.compilePrompts(promptPrepared, storyboard, false);
  }

  async approve(input: ApproveEpisodeStoryboardInput): Promise<void> {
    const openProject = this.projectStore.inspect();
    const episode = openProject.manifest.episodes.find(
      ({ id }) => id === input.episodeId,
    );
    if (episode === undefined) {
      throw new ProductionProblem(
        "episode.not_found",
        "The Episode could not be found.",
      );
    }
    const prepared = await this.projectStore.prepareEpisodeStoryboardGeneration(
      input.episodeId,
      input.expectedProjectRevision,
      episode.timelineRevision,
    );
    if (
      prepared.storyboard === null ||
      prepared.storyboard.document.revision !== input.expectedStoryboardRevision
    ) {
      throw new ProductionProblem(
        "storyboard.revision_stale",
        "The Storyboard changed before it could be approved.",
      );
    }
    let storyboard = prepared.storyboard;
    if (storyboard.document.approvalStatus === "unapproved") {
      const approved: StoryboardDocument = {
        ...structuredClone(storyboard.document),
        revision: incrementRevision(storyboard.document.revision),
        approvalStatus: "approved",
      };
      storyboard = await this.projectStore.persistEpisodeStoryboard(
        approved,
        prepared.projectRevision,
        prepared.timeline.revision,
        storyboardInputHashesFrom(prepared.dag.storyboard),
      );
    }
    const current = this.projectStore.inspect();
    const currentEpisode = current.manifest.episodes.find(
      ({ id }) => id === input.episodeId,
    );
    if (currentEpisode === undefined) {
      throw new ProductionProblem(
        "episode.not_found",
        "The Episode could not be found.",
      );
    }
    const promptPrepared =
      await this.projectStore.prepareEpisodeStoryboardGeneration(
        input.episodeId,
        current.revision,
        currentEpisode.timelineRevision,
      );
    await this.compilePrompts(promptPrepared, storyboard, false);
  }

  async compileApprovedPrompts(
    input: CompileApprovedEpisodePromptsInput,
  ): Promise<void> {
    if (this.agentRunner === undefined) {
      throw new ProductionProblem(
        "agent.batch_unavailable",
        "No batch Agent runner is available.",
        { retryable: true },
      );
    }
    const openProject = this.projectStore.inspect();
    const episode = openProject.manifest.episodes.find(
      ({ id }) => id === input.episodeId,
    );
    if (episode === undefined) {
      throw new ProductionProblem(
        "episode.not_found",
        "The Episode could not be found.",
      );
    }
    const prepared = await this.projectStore.prepareEpisodeStoryboardGeneration(
      input.episodeId,
      input.expectedProjectRevision,
      episode.timelineRevision,
    );
    if (
      prepared.storyboard === null ||
      prepared.storyboard.document.approvalStatus !== "approved"
    ) {
      throw new ProductionProblem(
        "storyboard.approval_required",
        "Approve the Storyboard before compiling Candidate Image prompts.",
        { retryable: true },
      );
    }
    await this.compilePrompts(prepared, prepared.storyboard, false);
  }

  async saveShot(input: SaveEpisodeStoryboardShotInput): Promise<void> {
    if (!isStoryboardShotPatch(input.patch)) {
      throw new ProductionProblem(
        "storyboard.patch_invalid",
        "The Storyboard Shot changes are invalid.",
      );
    }
    const openProject = this.projectStore.inspect();
    const episode = openProject.manifest.episodes.find(
      ({ id }) => id === input.episodeId,
    );
    if (episode === undefined) {
      throw new ProductionProblem(
        "episode.not_found",
        "The Episode could not be found.",
      );
    }
    const prepared = await this.projectStore.prepareEpisodeStoryboardGeneration(
      input.episodeId,
      input.expectedProjectRevision,
      episode.timelineRevision,
    );
    if (
      prepared.storyboard === null ||
      prepared.storyboard.document.revision !== input.expectedStoryboardRevision
    ) {
      throw new ProductionProblem(
        "storyboard.revision_stale",
        "The Storyboard changed before the Shot could be saved.",
      );
    }
    const shotIndex = prepared.storyboard.document.shots.findIndex(
      ({ id }) => id === input.shotId,
    );
    if (shotIndex < 0) {
      throw new ProductionProblem(
        "storyboard.shot_not_found",
        "The Storyboard Shot could not be found.",
      );
    }
    const previousPromptManifest = prepared.promptManifest;
    const previousCandidateManifest =
      await this.readActiveCandidateManifest(prepared);
    const previousSelectionManifest =
      await this.readActiveSelectionManifest(
        input.episodeId,
        previousCandidateManifest,
      );
    const previousImageGenerationDagState =
      previousPromptManifest === null
        ? null
        : await this.projectStore.inspectEpisodeImageGenerationDagState(
            input.episodeId,
          );
    if (
      previousPromptManifest === null &&
      input.patch.prompt !== undefined
    ) {
      throw new ProductionProblem(
        "prompt_manifest.required",
        "Approve the Storyboard and compile prompts before editing a prompt.",
        { retryable: true },
      );
    }

    const document = structuredClone(prepared.storyboard.document);
    document.revision = incrementRevision(document.revision);
    applyShotTimingPatch(document, shotIndex, input.patch);
    document.shots[shotIndex] = applyShotPatch(
      document.shots[shotIndex]!,
      input.patch,
    );
    const semanticPromptInputsChanged = shotSemanticPromptInputsChanged(
      prepared.storyboard.document.shots[shotIndex]!,
      document.shots[shotIndex]!,
    );
    const positivePromptTextWasUpdated = shotPromptTextWasUpdated(
      previousPromptManifest?.document ?? null,
      input.shotId,
      input.patch,
    );
    if (
      semanticPromptInputsChanged &&
      !positivePromptTextWasUpdated &&
      prepared.storyboard.document.shots[shotIndex]!.promptOverride?.prompt !==
        undefined
    ) {
      throw new ProductionProblem(
        "storyboard.prompt_update_required",
        "Update the saved prompt before changing this Shot's visual meaning.",
        { retryable: true },
      );
    }
    applyShotPromptOverride(
      document.shots[shotIndex]!,
      previousPromptManifest?.document ?? null,
      input.shotId,
      input.patch,
      semanticPromptInputsChanged,
      positivePromptTextWasUpdated,
    );
    assertValidStoryboardDocument(
      document,
      storyboardExpectations(prepared, document.agentRunId),
    );

    const storyboardInputHashes = storyboardInputHashesFrom(
      prepared.dag.storyboard,
    );
    const promptInputHashes =
      previousPromptManifest === null
        ? null
        : promptCompilationInputHashesFrom(
            prepared.dag.promptCompilation,
            prepared.storyboard.sha256,
          );
    const promptManifestRequiresRegeneration =
      previousPromptManifest !== null &&
      semanticPromptInputsChanged &&
      !positivePromptTextWasUpdated;
    const previousDagAuthority: DagEpisodeStoryboardAuthority = {
      storyboard: {
        inputHashes: storyboardInputHashes,
        roughMixSha256: prepared.roughMixSha256,
        approvalStatus: prepared.storyboard.document.approvalStatus,
        output: {
          name: "storyboard_shots",
          artifactId: `artifact_storyboard_${input.episodeId}`,
          sha256: prepared.storyboard.sha256,
        },
      },
      promptManifest:
        previousPromptManifest === null || promptInputHashes === null
          ? null
          : {
              inputHashes: promptInputHashes,
              output: {
                name: "prompt_manifest",
                artifactId: `artifact_prompt_manifest_${input.episodeId}`,
                sha256: previousPromptManifest.sha256,
              },
            },
    };
    let failedPromptInputHashes: DagPromptCompilationInputHashes | null = null;
    const storyboard = await this.projectStore.persistEpisodeStoryboard(
      document,
      prepared.projectRevision,
      prepared.timeline.revision,
      storyboardInputHashes,
    );
    try {
      if (
        previousPromptManifest === null ||
        promptInputHashes === null ||
        promptManifestRequiresRegeneration
      ) {
        return;
      }

      const nextPromptInputHashes: DagPromptCompilationInputHashes = {
        ...promptInputHashes,
        storyboard_sha256: storyboard.sha256,
      };
      failedPromptInputHashes = nextPromptInputHashes;
      const current = this.projectStore.inspect();
      const refreshed =
        await this.projectStore.prepareEpisodeStoryboardGeneration(
          input.episodeId,
          current.revision,
          prepared.timeline.revision,
        );
      const manifest = rebuildPromptManifestAfterShotEdit(
        previousPromptManifest.document,
        storyboard,
        refreshed,
        input.shotId,
        input.patch,
      );
      await this.projectStore.markEpisodePromptCompilationRunning(
        input.episodeId,
        nextPromptInputHashes,
        {
          schemaVersion: 1,
          baselineProjectRevision: refreshed.projectRevision,
          baselinePromptManifestSha256: previousPromptManifest.sha256,
        },
      );
      await this.projectStore.persistEpisodePromptManifest(
        manifest,
        refreshed.projectRevision,
        storyboard.document.revision,
        nextPromptInputHashes,
        previousCandidateManifest,
      );
    } catch (error) {
      const problem = asStoryboardProblem(
        error,
        failedPromptInputHashes === null
          ? "storyboard.failed"
          : "prompts.failed",
      );
      if (failedPromptInputHashes !== null) {
        try {
          await this.projectStore.markEpisodePromptCompilationFailed(
            input.episodeId,
            failedPromptInputHashes,
            agentRunProblem(problem, "prompts"),
          );
        } catch {
          // The previous authority restoration below supersedes this
          // best-effort failure projection.
        }
      }
      try {
        await this.projectStore.restoreEpisodeStoryboardAuthority({
          episodeId: input.episodeId,
          expectedProjectRevision: this.projectStore.inspect().revision,
          storyboard: prepared.storyboard,
          promptManifest: previousPromptManifest,
          candidateManifest: previousCandidateManifest,
          selectionManifest: previousSelectionManifest,
          imageGenerationDagState: previousImageGenerationDagState,
          dagAuthority: previousDagAuthority,
          expectedCurrentAuthority: {
            storyboardSha256: storyboard.sha256,
            promptManifestSha256: null,
          },
        });
      } catch (restoreError) {
        throw new ProductionProblem(
          "project.recovery_required",
          "Reopen the Project to restore the previous Storyboard after the Shot save failed.",
          { cause: new AggregateError([error, restoreError]) },
        );
      }
      throw problem;
    }
  }

  private async readActiveCandidateManifest(
    prepared: PreparedEpisodeStoryboardGeneration,
  ): Promise<StoredCandidateManifestArtifact | null> {
    if (prepared.promptManifest === null) return null;
    const episode = this.projectStore.inspect().manifest.episodes.find(
      ({ id }) => id === prepared.episode.id,
    );
    if (episode?.candidateManifest === undefined) return null;
    return (
      await this.projectStore.prepareEpisodeCandidateGeneration(
        prepared.episode.id,
        prepared.projectRevision,
        prepared.promptManifest.document.revision,
      )
    ).candidateManifest;
  }

  private async readActiveSelectionManifest(
    episodeId: string,
    candidateManifest: StoredCandidateManifestArtifact | null,
  ): Promise<StoredSelectionManifestArtifact | null> {
    return candidateManifest === null
      ? null
      : this.projectStore.readEpisodeSelectionManifest(episodeId);
  }

  async retryShot(input: RetryEpisodeStoryboardShotInput): Promise<void> {
    if (this.agentRunner === undefined) {
      throw new ProductionProblem(
        "agent.batch_unavailable",
        "No batch Agent runner is available.",
        { retryable: true },
      );
    }
    const openProject = this.projectStore.inspect();
    const episode = openProject.manifest.episodes.find(
      ({ id }) => id === input.episodeId,
    );
    if (episode === undefined) {
      throw new ProductionProblem(
        "episode.not_found",
        "The Episode could not be found.",
      );
    }
    const prepared = await this.projectStore.prepareEpisodeStoryboardGeneration(
      input.episodeId,
      input.expectedProjectRevision,
      episode.timelineRevision,
    );
    if (
      prepared.storyboard === null ||
      prepared.storyboard.document.revision !== input.expectedStoryboardRevision
    ) {
      throw new ProductionProblem(
        "storyboard.revision_stale",
        "The Storyboard changed before the Shot could be retried.",
      );
    }
    if (
      prepared.dag.storyboard !== null &&
      legacyStoryboardContractHashes.has(
        (prepared.dag.storyboard.inputHashes as DagStoryboardInputHashes)
          .contract_version,
      )
    ) {
      throw new ProductionProblem(
        "storyboard.cadence_update_required",
        "Regenerate the complete Storyboard before retrying one Shot.",
        { retryable: true },
      );
    }
    const previousStoryboard = prepared.storyboard.document;
    const previousShot = previousStoryboard.shots.find(
      ({ id }) => id === input.shotId,
    );
    if (previousShot === undefined) {
      throw new ProductionProblem(
        "storyboard.shot_not_found",
        "The Storyboard Shot could not be found.",
      );
    }
    const previousPromptManifest = prepared.promptManifest?.document ?? null;
    const previousPromptArtifact = prepared.promptManifest;
    const previousCandidateManifest =
      await this.readActiveCandidateManifest(prepared);
    const previousSelectionManifest =
      await this.readActiveSelectionManifest(
        input.episodeId,
        previousCandidateManifest,
      );
    const previousImageGenerationDagState:
      | EpisodeImageGenerationDagState
      | null =
      previousPromptArtifact === null
        ? null
        : await this.projectStore.inspectEpisodeImageGenerationDagState(
            input.episodeId,
          );
    const previousDagAuthority: DagEpisodeStoryboardAuthority = {
      storyboard: {
        inputHashes: storyboardInputHashesFrom(prepared.dag.storyboard),
        roughMixSha256: prepared.roughMixSha256,
        approvalStatus: previousStoryboard.approvalStatus,
        output: {
          name: "storyboard_shots",
          artifactId: `artifact_storyboard_${input.episodeId}`,
          sha256: prepared.storyboard.sha256,
        },
      },
      promptManifest:
        previousPromptArtifact === null
          ? null
          : {
              inputHashes: promptCompilationInputHashesFrom(
                prepared.dag.promptCompilation,
                prepared.storyboard.sha256,
              ),
              output: {
                name: "prompt_manifest",
                artifactId: `artifact_prompt_manifest_${input.episodeId}`,
                sha256: previousPromptArtifact.sha256,
              },
            },
    };
    const storyboard = await this.generateStoryboard(
      prepared,
      previousStoryboard.approvalStatus,
      true,
      (generated) =>
        mergeRetriedStoryboardShot(
          previousStoryboard,
          generated,
          input.shotId,
        ),
      {
        shotId: previousShot.id,
        startFrame: previousShot.startFrame,
        endFrame: previousShot.endFrame,
        narrationSegmentIds: [...previousShot.narrationSegmentIds],
      },
    );
    if (storyboard.document.approvalStatus === "unapproved") return;

    const current = this.projectStore.inspect();
    const currentEpisode = current.manifest.episodes.find(
      ({ id }) => id === input.episodeId,
    );
    if (currentEpisode === undefined) {
      throw new ProductionProblem(
        "episode.not_found",
        "The Episode could not be found.",
      );
    }
    const promptPrepared =
      await this.projectStore.prepareEpisodeStoryboardGeneration(
        input.episodeId,
        current.revision,
        currentEpisode.timelineRevision,
      );
    try {
      await this.compilePrompts(
        promptPrepared,
        storyboard,
        true,
        previousPromptManifest === null
          ? undefined
          : (generated) =>
              mergeRetriedPrompt(
                previousPromptManifest,
                generated,
                input.shotId,
              ),
        previousCandidateManifest,
      );
    } catch (error) {
      try {
        await this.projectStore.restoreEpisodeStoryboardAuthority({
          episodeId: input.episodeId,
          expectedProjectRevision: this.projectStore.inspect().revision,
          storyboard: prepared.storyboard,
          promptManifest: previousPromptArtifact,
          candidateManifest: previousCandidateManifest,
          selectionManifest: previousSelectionManifest,
          imageGenerationDagState: previousImageGenerationDagState,
          dagAuthority: previousDagAuthority,
          expectedCurrentAuthority: {
            storyboardSha256: storyboard.sha256,
            promptManifestSha256: null,
          },
        });
      } catch (restoreError) {
        throw new ProductionProblem(
          "project.recovery_required",
          "Reopen the Project to restore the previous Storyboard after the retry failed.",
          { cause: new AggregateError([error, restoreError]) },
        );
      }
      throw error;
    }
  }

  private async generateStoryboard(
    prepared: PreparedEpisodeStoryboardGeneration,
    approvalStatus: "unapproved" | "approved",
    force: boolean,
    transform: (document: StoryboardDocument) => StoryboardDocument =
      (document) => document,
    retryTarget?: Extract<
      BatchAgentTaskContext,
      { kind: "storyboard" }
    >["retryTarget"],
  ): Promise<StoredStoryboardArtifact<StoryboardDocument>> {
    const profileId = this.projectStore.inspect().manifest.agentProfileRefs
      .storyboardDirector;
    const execution = await this.resolveStableExecution(
      profileId,
      () => this.projectStore.inspectStoryboardDirectorExecutionProfile(),
      "Storyboard",
    );
    const cacheKey = storyboardCacheKey(prepared, execution);
    const inputHashes: DagStoryboardInputHashes = {
      timeline_sha256: prepared.timelineSha256,
      beat_map_sha256: prepared.beatMapSha256,
      character_designs_sha256: prepared.characterDesignsSha256,
      primary_aspect_ratio_sha256: sha256Canonical(
        prepared.primaryAspectRatio,
      ),
      allowed_source_ratios_sha256: sha256Canonical(
        prepared.allowedSourceRatios,
      ),
      agent_profile_sha256: execution.profile.profileSha256,
      output_schema_sha256: execution.profile.outputSchemaSha256,
      runtime_execution_fingerprint: execution.runtime.executionFingerprint,
      contract_version: storyboardContractHash,
    };
    const active = prepared.storyboard;
    if (
      !force &&
      active !== null &&
      dagOutputMatches(
        prepared.dag.storyboard,
        inputHashes,
        active.sha256,
        "storyboard_shots",
      )
    ) {
      if (
        approvalStatus === "approved" &&
        active.document.approvalStatus === "unapproved"
      ) {
        const approved: StoryboardDocument = {
          ...structuredClone(active.document),
          revision: incrementRevision(active.document.revision),
          approvalStatus: "approved",
        };
        const saved = await this.projectStore.persistEpisodeStoryboard(
          approved,
          prepared.projectRevision,
          prepared.timeline.revision,
          inputHashes,
        );
        this.emit(
          "storyboard.cache_reused",
          prepared.episode.id,
          prepared.source.id,
          "cache_check",
        );
        return saved;
      }
      this.emit(
        "storyboard.cache_reused",
        prepared.episode.id,
        prepared.source.id,
        "cache_check",
      );
      return active;
    }

    this.emit(
      "storyboard.started",
      prepared.episode.id,
      prepared.source.id,
      "preparing",
    );
    await this.projectStore.markEpisodeStoryboardRunning(
      prepared.episode.id,
      inputHashes,
      {
        schemaVersion: 1,
        baselineProjectRevision: prepared.projectRevision,
        roughMixSha256: prepared.roughMixSha256,
      },
    );
    try {
      const cadence = createStoryboardCadencePlan(
        prepared.timeline,
        prepared.beatMap,
      );
      const windows =
        retryTarget === undefined
          ? createStoryboardGenerationWindows(
              prepared.timeline,
              prepared.beatMap,
              cadence,
            )
          : [storyboardRetryWindow(prepared, retryTarget)];
      const results: Array<AgentStageResult<StoryboardDirectorOutputDocument>> = [];
      for (const window of windows) {
        const runWindow = (windowForce: boolean) =>
          this.runAgentStage<StoryboardDirectorOutputDocument>({
            prepared,
            profileId,
            role: "storyboard_director",
            execution,
            cacheKey: storyboardWindowCacheKey(cacheKey, window, retryTarget),
            contractHash: storyboardContractHash,
            outputSchemaId: STORYBOARD_DIRECTOR_OUTPUT_SCHEMA_ID,
            sourceText: storyboardWindowSourceText(window),
            taskContext: {
              kind: "storyboard",
              timelineSha256: prepared.timelineSha256,
              timeline: storyboardTimelineAuthority(prepared),
              beatMapSha256: prepared.beatMapSha256,
              characterDesignsSha256: prepared.characterDesignsSha256,
              characterDesigns: prepared.characterCatalog,
              allowedSourceRatios: [...prepared.allowedSourceRatios],
              cadence: {
                targetShotCount: cadence.targetShotCount,
                targetShotFrames: cadence.targetShotFrames,
              },
              window: structuredClone(window),
              ...(retryTarget === undefined
                ? {}
                : { retryTarget: structuredClone(retryTarget) }),
            },
            auditInputHashes: {
              timeline: prepared.timelineSha256,
              beatMap: prepared.beatMapSha256,
              characterDesigns: prepared.characterDesignsSha256,
              cadence: sha256Canonical(cadence),
              window: sha256Canonical(window.shotSlots),
            },
            force: windowForce,
            readCached: (run) =>
              this.readCachedStoryboardOutput(
                run,
                window,
                retryTarget === undefined,
              ),
            validate: (value, runId) => {
              assertStoryboardDirectorOutputBudgets(value);
              const normalized = normalizeStoryboardWindowOutput(
                value,
                prepared,
                runId,
                window,
                retryTarget,
              );
              const structured =
                assertValidStoryboardDirectorOutputSchema(normalized);
              return assertValidStoryboardDirectorOutput(
                structured,
                storyboardExpectations(prepared, runId, window),
              );
            },
            persist: (output, runId) =>
              this.projectStore.persistStoryboardDirectorOutput(
                output,
                runId,
                storyboardCadenceWindowExpectations(window),
              ),
          });
        let result: AgentStageResult<StoryboardDirectorOutputDocument>;
        try {
          result = await runWindow(force);
        } catch (error) {
          if (!isRetryableStoryboardWindowContractProblem(error)) throw error;
          result = await runWindow(true);
        }
        results.push(result);
      }
      const mergedOutput = mergeStoryboardWindowOutputs(results);
      if (retryTarget === undefined) {
        assertValidStoryboardDirectorOutput(
          mergedOutput,
          storyboardExpectations(prepared, mergedOutput.agentRunId, {
            index: 1,
            count: 1,
            startFrame: 0,
            endFrame: prepared.timeline.durationFrames,
            shotSlots: cadence.slots,
            narrationSegments: prepared.timeline.narrationSegments,
            subtitleEvents: prepared.timeline.subtitleEvents,
            markers: prepared.timeline.markers,
            beatContext: { beats: [], sections: [] },
          }),
        );
      }
      let document = createStoryboardDocument(mergedOutput, {
        approvalStatus,
      });
      document.agentRunIds = results.map(({ runId }) => runId);
      if (active !== null) {
        document.revision = incrementRevision(active.document.revision);
      }
      document = transform(document);
      assertValidStoryboardDocument(
        document,
        storyboardExpectations(
          prepared,
          document.agentRunId,
          retryTarget === undefined
            ? {
                index: 1,
                count: 1,
                startFrame: 0,
                endFrame: prepared.timeline.durationFrames,
                shotSlots: cadence.slots,
                narrationSegments: prepared.timeline.narrationSegments,
                subtitleEvents: prepared.timeline.subtitleEvents,
                markers: prepared.timeline.markers,
                beatContext: { beats: [], sections: [] },
              }
            : undefined,
        ),
      );
      const saved = await this.projectStore.persistEpisodeStoryboard(
        document,
        prepared.projectRevision,
        prepared.timeline.revision,
        inputHashes,
      );
      this.emit(
        results.every(({ cacheReused }) => cacheReused)
          ? "storyboard.cache_reused"
          : "storyboard.completed",
        prepared.episode.id,
        prepared.source.id,
        "saving",
      );
      return saved;
    } catch (error) {
      const mapped = asStoryboardProblem(error, "storyboard.failed");
      const problem =
        retryTarget !== undefined &&
        (mapped.code === "storyboard_director.schema_invalid" ||
          mapped.code === "storyboard_director.semantic_invalid")
          ? new ProductionProblem(
              "storyboard.retry_invalid",
              "The retried Agent result did not match the selected Shot window.",
              { cause: mapped, retryable: true },
            )
          : mapped;
      if (problem.code === "project.recovery_required") {
        this.emit(
          "storyboard.failed",
          prepared.episode.id,
          prepared.source.id,
        );
        throw problem;
      }
      await this.projectStore.markEpisodeStoryboardFailed(
        prepared.episode.id,
        inputHashes,
        agentRunProblem(problem, "storyboard"),
      );
      this.emit(
        "storyboard.failed",
        prepared.episode.id,
        prepared.source.id,
      );
      throw problem;
    }
  }

  private async compilePrompts(
    prepared: PreparedEpisodeStoryboardGeneration,
    storyboard: StoredStoryboardArtifact<StoryboardDocument>,
    force: boolean,
    transform: (document: PromptManifestDocument) => PromptManifestDocument =
      (document) => document,
    previousCandidateManifest: StoredCandidateManifestArtifact | null = null,
  ): Promise<StoredStoryboardArtifact<PromptManifestDocument>> {
    const profileId = this.projectStore.inspect().manifest.agentProfileRefs
      .promptWriter;
    const execution = await this.resolveStableExecution(
      profileId,
      () => this.projectStore.inspectPromptWriterExecutionProfile(),
      "Prompt Writer",
    );
    const cacheKey = promptCacheKey(prepared, storyboard.sha256, execution);
    const inputHashes: DagPromptCompilationInputHashes = {
      storyboard_sha256: storyboard.sha256,
      character_designs_sha256: prepared.characterDesignsSha256,
      image_generation_configuration_sha256:
        prepared.imageGenerationConfigurationSha256,
      agent_profile_sha256: execution.profile.profileSha256,
      output_schema_sha256: execution.profile.outputSchemaSha256,
      runtime_execution_fingerprint: execution.runtime.executionFingerprint,
      contract_version: promptManifestContractHash,
    };
    if (
      !force &&
      prepared.promptManifest !== null &&
      prepared.promptManifest.document.storyboardSha256 === storyboard.sha256 &&
      dagOutputMatches(
        prepared.dag.promptCompilation,
        inputHashes,
        prepared.promptManifest.sha256,
        "prompt_manifest",
      )
    ) {
      this.emit(
        "prompts.cache_reused",
        prepared.episode.id,
        prepared.source.id,
        "cache_check",
      );
      return prepared.promptManifest;
    }

    this.emit(
      "prompts.started",
      prepared.episode.id,
      prepared.source.id,
      "preparing",
    );
    await this.projectStore.markEpisodePromptCompilationRunning(
      prepared.episode.id,
      inputHashes,
      {
        schemaVersion: 1,
        baselineProjectRevision: prepared.projectRevision,
        baselinePromptManifestSha256:
          prepared.promptManifest?.sha256 ?? null,
      },
    );
    try {
      const result = await this.runAgentStage<PromptWriterOutputDocument>({
        prepared,
        profileId,
        role: "prompt_writer",
        execution,
        cacheKey,
        contractHash: promptManifestContractHash,
        outputSchemaId: PROMPT_WRITER_OUTPUT_SCHEMA_ID,
        taskContext: {
          kind: "prompt_compilation",
          storyboardSha256: storyboard.sha256,
          storyboard: storyboard.document,
          characterDesignsSha256: prepared.characterDesignsSha256,
          characterDesigns: prepared.characterCatalog,
          imageGenerationConfigurationSha256:
            prepared.imageGenerationConfigurationSha256,
          imageGeneration: {
            model: prepared.imageGeneration.model,
            quality: "2k",
            stylePrefix: effectiveImageStylePrefix(
              prepared.imageGeneration.stylePrefix,
            ),
            allowedSourceRatios: [...prepared.allowedSourceRatios],
          },
        },
        auditInputHashes: {
          storyboard: storyboard.sha256,
          characterDesigns: prepared.characterDesignsSha256,
          imageGeneration:
            prepared.imageGenerationConfigurationSha256,
        },
        force,
        readCached: (run) => this.readCachedPromptOutput(run),
        validate: (value, runId) =>
          assertValidPromptWriterOutput(value, {
            projectId: prepared.projectId,
            sourceId: prepared.source.id,
            episodeId: prepared.episode.id,
            storyboardSha256: storyboard.sha256,
            characterDesignsSha256: prepared.characterDesignsSha256,
            imageGenerationConfigurationSha256:
              prepared.imageGenerationConfigurationSha256,
            agentRunId: runId,
            storyboard: storyboard.document,
          }),
        persist: (output, runId) =>
          this.projectStore.persistPromptWriterOutput(output, runId),
      });
      let manifest = createPromptManifest(result.output, {
        storyboard: storyboard.document,
        characterCatalog: prepared.characterCatalog,
        projectImageGeneration: {
          model: prepared.imageGeneration.model,
          quality: "2k",
          stylePrefix: effectiveImageStylePrefix(
            prepared.imageGeneration.stylePrefix,
          ),
          allowedSourceRatios: [...prepared.allowedSourceRatios],
        },
      });
      manifest = applyStoryboardPromptOverrides(
        manifest,
        storyboard.document,
        effectiveImageStylePrefix(prepared.imageGeneration.stylePrefix),
      );
      if (prepared.promptManifest !== null) {
        manifest.revision = incrementRevision(
          prepared.promptManifest.document.revision,
        );
      }
      manifest = transform(manifest);
      const current = this.projectStore.inspect();
      const saved = await this.projectStore.persistEpisodePromptManifest(
        manifest,
        current.revision,
        storyboard.document.revision,
        inputHashes,
        previousCandidateManifest,
      );
      this.emit(
        result.cacheReused ? "prompts.cache_reused" : "prompts.completed",
        prepared.episode.id,
        prepared.source.id,
        "saving",
      );
      return saved;
    } catch (error) {
      const problem = asStoryboardProblem(error, "prompts.failed");
      if (problem.code === "project.recovery_required") {
        this.emit(
          "prompts.failed",
          prepared.episode.id,
          prepared.source.id,
        );
        throw problem;
      }
      await this.projectStore.markEpisodePromptCompilationFailed(
        prepared.episode.id,
        inputHashes,
        agentRunProblem(problem, "prompts"),
      );
      this.emit(
        "prompts.failed",
        prepared.episode.id,
        prepared.source.id,
      );
      throw problem;
    }
  }

  private async resolveStableExecution<
    TProfile extends
      | StoryboardDirectorExecutionProfile
      | PromptWriterExecutionProfile,
  >(
    profileId: string,
    inspectProfile: () => Promise<TProfile>,
    label: string,
  ): Promise<StableExecution<TProfile>> {
    const openProject = this.projectStore.inspect();
    const expectedProjectIdentity =
      await this.projectStore.inspectRuntimeIdentity();
    const request = {
      profileId,
      projectPath: openProject.packagePath,
      expectedProjectIdentity,
    };
    const initialRuntime = await this.agentRunner!.resolve(request);
    const profile = await inspectProfile();
    const runtime = await this.agentRunner!.resolve(request);
    if (!sameRuntime(initialRuntime, runtime)) {
      throw new ProductionProblem(
        "agent.batch_configuration_changed",
        `The Agent configuration changed while ${label} was prepared.`,
        { retryable: true },
      );
    }
    return { profile, runtime };
  }

  private async runAgentStage<TOutput>(input: {
    prepared: PreparedEpisodeStoryboardGeneration;
    profileId: string;
    role: "storyboard_director" | "prompt_writer";
    execution: StableExecution<
      StoryboardDirectorExecutionProfile | PromptWriterExecutionProfile
    >;
    cacheKey: string;
    contractHash: string;
    outputSchemaId: string;
    taskContext: BatchAgentTaskContext;
    sourceText?: string;
    auditInputHashes: Record<string, string>;
    force: boolean;
    readCached: (run: AgentRunDocument) => Promise<TOutput | null>;
    validate: (value: unknown, runId: string) => TOutput;
    persist: (
      output: TOutput,
      runId: string,
    ) => Promise<{ relativePath: string; sha256: string }>;
  }): Promise<AgentStageResult<TOutput>> {
    const previousAttempt = await this.projectStore.findAgentRunRetry({
      sourceId: input.prepared.source.id,
      profileId: input.profileId,
      cacheFingerprint: input.cacheKey,
    });
    if (
      !input.force &&
      previousAttempt?.status === "succeeded" &&
      previousAttempt.output?.schemaId === input.outputSchemaId
    ) {
      const cached = await input.readCached(previousAttempt);
      if (cached !== null) {
        return {
          output: cached,
          runId: previousAttempt.id,
          cacheReused: true,
        };
      }
    }

    const runId = `agent_run_${randomUUID()}`;
    const attempt = (previousAttempt?.attempt ?? 0) + 1;
    if (attempt > 10_000) {
      throw new ProductionProblem(
        "agent.retry_limit_exceeded",
        "The Agent Run retry limit was reached.",
        { retryable: false },
      );
    }
    const sourceText = input.sourceText ?? input.prepared.sourceText;
    const structure = extractScriptStructure(sourceText);
    const runRequest: BatchAgentRunRequest = {
      profileId: input.profileId,
      projectPath: input.prepared.packagePath,
      expectedProjectIdentity:
        await this.projectStore.inspectRuntimeIdentity(),
      runId,
      expectedOutputSchemaSha256:
        input.execution.profile.outputSchemaSha256,
      expectedRuntimeIdentity: input.execution.runtime,
      source: input.prepared.source,
      sourceText,
      structure,
      taskContext: input.taskContext,
    };
    const promptSha256 = sha256Text(
      buildBatchAgentPrompt(
        input.execution.profile.profile.promptTemplate,
        input.execution.profile.profile.skills,
      ),
    );
    const observedStartedAt = new Date().toISOString();
    const startedAt =
      previousAttempt?.finishedAt !== undefined &&
      Date.parse(observedStartedAt) < Date.parse(previousAttempt.finishedAt)
        ? previousAttempt.finishedAt
        : observedStartedAt;
    const running: AgentRunDocument = {
      schemaVersion: 2,
      id: runId,
      projectId: input.prepared.projectId,
      sourceId: input.prepared.source.id,
      ...(previousAttempt === null
        ? {}
        : { retryOfRunId: previousAttempt.id }),
      profileId: input.profileId,
      role: input.role,
      attempt,
      status: "running",
      startedAt,
      profileSha256: input.execution.profile.profileSha256,
      outputSchemaSha256: input.execution.profile.outputSchemaSha256,
      promptSha256,
      runner: {
        kind: input.execution.runtime.kind,
        installationId: input.execution.runtime.installationId,
        version: input.execution.runtime.version,
        adapterVersion: input.execution.runtime.adapterVersion,
        executionFingerprint:
          input.execution.runtime.executionFingerprint,
        argumentsRedacted: [],
      },
      model: input.execution.runtime.model,
      ...(input.execution.profile.profile.model.reasoningEffort === undefined
        ? {}
        : {
            reasoningEffort:
              input.execution.profile.profile.model.reasoningEffort,
          }),
      skills: input.execution.profile.profile.skills.map(({ id, sha256 }) => ({
        id,
        sha256,
      })),
      inputHashes: {
        ...input.auditInputHashes,
        structure: sha256Text(JSON.stringify(structure)),
        task: sha256Text(serializeBatchAgentTask(runRequest)),
        profile: input.execution.profile.profileSha256,
        outputSchema: input.execution.profile.outputSchemaSha256,
        prompt: promptSha256,
        runtime: input.execution.runtime.executionFingerprint,
        cache: input.cacheKey,
        contract: input.contractHash,
      },
      eventsPath: `agents/runs/${runId}.events.jsonl`,
      secretSlotIds: [
        ...input.execution.profile.profile.secretSlotIds,
      ],
    };
    await this.projectStore.beginAgentRun(running);
    let terminalAuditAttempted = false;
    let usage: AgentRunUsage | undefined;
    try {
      const result = await this.agentRunner!.run(runRequest);
      usage = sanitizeUsage(result.usage);
      const output = input.validate(result.structuredOutput, runId);
      const artifact = await input.persist(output, runId);
      terminalAuditAttempted = true;
      await this.projectStore.finishAgentRun(runId, {
        status: "succeeded",
        finishedAt: terminalTimestamp(startedAt),
        output: {
          ...artifact,
          schemaId: input.outputSchemaId,
          valid: true,
        },
        ...(usage === undefined ? {} : { usage }),
      });
      return { output, runId, cacheReused: false };
    } catch (error) {
      const problem = asStoryboardProblem(
        error,
        input.role === "storyboard_director"
          ? "storyboard.failed"
          : "prompts.failed",
      );
      if (!terminalAuditAttempted) {
        terminalAuditAttempted = true;
        await this.projectStore.finishAgentRun(runId, {
          status:
            problem.code === "agent.batch_cancelled" ? "cancelled" : "failed",
          finishedAt: terminalTimestamp(startedAt),
          problem: agentRunProblem(
            problem,
            input.role === "storyboard_director" ? "storyboard" : "prompts",
          ),
          ...(problem.code === "agent.batch_cancelled" || usage === undefined
            ? {}
            : { usage }),
        });
      }
      throw problem;
    }
  }

  private async readCachedStoryboardOutput(
    run: AgentRunDocument,
    window: StoryboardGenerationWindow,
    normalizeShotIds: boolean,
  ): Promise<StoryboardDirectorOutputDocument | null> {
    if (
      run.output === undefined ||
      run.role !== "storyboard_director" ||
      run.output.schemaId !== STORYBOARD_DIRECTOR_OUTPUT_SCHEMA_ID
    ) {
      return null;
    }
    const output = await this.projectStore.readStoryboardDirectorOutput(
      run.output.relativePath,
      run.output.sha256,
      storyboardCadenceWindowExpectations(window),
    );
    if (output?.agentRunId !== run.id) return null;
    return normalizeShotIds
      ? normalizeStoryboardWindowShotIds(output, window)
      : output;
  }

  private async readCachedPromptOutput(
    run: AgentRunDocument,
  ): Promise<PromptWriterOutputDocument | null> {
    if (
      run.output === undefined ||
      run.role !== "prompt_writer" ||
      run.output.schemaId !== PROMPT_WRITER_OUTPUT_SCHEMA_ID
    ) {
      return null;
    }
    const output = await this.projectStore.readPromptWriterOutput(
      run.output.relativePath,
      run.output.sha256,
    );
    return output?.agentRunId === run.id ? output : null;
  }
}

function storyboardExpectations(
  prepared: PreparedEpisodeStoryboardGeneration,
  agentRunId: string,
  window?: StoryboardGenerationWindow,
): StoryboardValidationExpectations {
  return {
    projectId: prepared.projectId,
    sourceId: prepared.source.id,
    episodeId: prepared.episode.id,
    timelineSha256: prepared.timelineSha256,
    beatMapSha256: prepared.beatMapSha256,
    characterDesignsSha256: prepared.characterDesignsSha256,
    agentRunId,
    durationFrames: prepared.timeline.durationFrames,
    primaryAspectRatio: prepared.primaryAspectRatio,
    allowedSourceRatios: prepared.allowedSourceRatios,
    narrationSegmentIds: prepared.timeline.narrationSegments.map(({ id }) => id),
    characterStateIds: prepared.characterCatalog.protagonists.flatMap(
      ({ states }) => states.map(({ id }) => id),
    ),
    textIdentityIds: prepared.characterCatalog.textIdentities.map(({ id }) => id),
    ...(window === undefined
      ? {}
      : {
          coverageStartFrame: window.startFrame,
          coverageEndFrame: window.endFrame,
          shotSlots: window.shotSlots.map(({ startFrame, endFrame }) => ({
            startFrame,
            endFrame,
          })),
        }),
  };
}

function storyboardCadenceWindowExpectations(
  window: StoryboardGenerationWindow,
): Pick<
  StoryboardValidationExpectations,
  "coverageStartFrame" | "coverageEndFrame" | "shotSlots"
> {
  return {
    coverageStartFrame: window.startFrame,
    coverageEndFrame: window.endFrame,
    shotSlots: window.shotSlots.map(({ startFrame, endFrame }) => ({
      startFrame,
      endFrame,
    })),
  };
}

function storyboardTimelineAuthority(
  prepared: PreparedEpisodeStoryboardGeneration,
): Extract<BatchAgentTaskContext, { kind: "storyboard" }>["timeline"] {
  return {
    schemaVersion: 2,
    projectId: prepared.timeline.projectId,
    episodeId: prepared.timeline.episodeId,
    fps: 30,
    primaryAspectRatio: prepared.timeline.primaryAspectRatio,
    durationFrames: prepared.timeline.durationFrames,
    sourceId: prepared.timeline.sourceId,
    narrationMasterSha256: prepared.timeline.narrationMaster.sha256,
  };
}

function storyboardRetryWindow(
  prepared: PreparedEpisodeStoryboardGeneration,
  retryTarget: NonNullable<
    Extract<BatchAgentTaskContext, { kind: "storyboard" }>["retryTarget"]
  >,
): StoryboardGenerationWindow {
  const narrationSegments = prepared.timeline.narrationSegments.filter(
    (segment) =>
      retryTarget.narrationSegmentIds.includes(segment.id) ||
      (segment.endFrame > retryTarget.startFrame &&
        segment.startFrame < retryTarget.endFrame),
  );
  return {
    index: 1,
    count: 1,
    startFrame: retryTarget.startFrame,
    endFrame: retryTarget.endFrame,
    shotSlots: [
      {
        ordinal: 1,
        startFrame: retryTarget.startFrame,
        endFrame: retryTarget.endFrame,
        narrationSegmentIds: [...retryTarget.narrationSegmentIds],
      },
    ],
    narrationSegments: structuredClone(narrationSegments),
    subtitleEvents: prepared.timeline.subtitleEvents
      .filter(
        (event) =>
          event.endFrame > retryTarget.startFrame &&
          event.startFrame < retryTarget.endFrame,
      )
      .map((event) => structuredClone(event)),
    markers: prepared.timeline.markers
      .filter(
        ({ frame }) =>
          frame >= retryTarget.startFrame && frame <= retryTarget.endFrame,
      )
      .map((marker) => structuredClone(marker)),
    beatContext: {
      beats: prepared.beatMap.tracks
        .flatMap(({ beats }) => beats)
        .filter(
          ({ frame }) =>
            frame >= retryTarget.startFrame && frame <= retryTarget.endFrame,
        )
        .map((beat) => structuredClone(beat)),
      sections: prepared.beatMap.tracks
        .flatMap(({ sections }) => sections)
        .filter(
          (section) =>
            section.endFrame > retryTarget.startFrame &&
            section.startFrame < retryTarget.endFrame,
        )
        .map((section) => structuredClone(section)),
    },
  };
}

function storyboardWindowSourceText(window: StoryboardGenerationWindow): string {
  return window.narrationSegments.map(({ spokenText }) => spokenText).join("\n");
}

function storyboardWindowCacheKey(
  cacheKey: string,
  window: StoryboardGenerationWindow,
  retryTarget: Extract<
    BatchAgentTaskContext,
    { kind: "storyboard" }
  >["retryTarget"],
): string {
  return sha256Text(
    JSON.stringify({
      cacheKey,
      window: {
        startFrame: window.startFrame,
        endFrame: window.endFrame,
        shotSlots: window.shotSlots,
      },
      retryTarget: retryTarget ?? null,
    }),
  );
}

function mergeStoryboardWindowOutputs(
  results: readonly AgentStageResult<StoryboardDirectorOutputDocument>[],
): StoryboardDirectorOutputDocument {
  const final = results.at(-1);
  if (final === undefined) {
    throw new ProductionProblem(
      "storyboard.failed",
      "The Storyboard cadence plan did not contain a generation window.",
    );
  }
  return {
    ...structuredClone(final.output),
    agentRunId: final.runId,
    shots: results.flatMap(({ output }) => structuredClone(output.shots)),
  };
}

function normalizeStoryboardWindowOutput(
  output: unknown,
  prepared: PreparedEpisodeStoryboardGeneration,
  runId: string,
  window: StoryboardGenerationWindow,
  retryTarget: Extract<
    BatchAgentTaskContext,
    { kind: "storyboard" }
  >["retryTarget"],
): unknown {
  const sourceRatio = prepared.allowedSourceRatios[0];
  if (sourceRatio === undefined) {
    throw new ProductionProblem(
      "storyboard.failed",
      "The Project does not have a crop-safe Storyboard source ratio.",
    );
  }
  if (!isStoryboardRecord(output) || !Array.isArray(output.shots)) {
    return output;
  }
  const characterStateIds = new Set(
    prepared.characterCatalog.protagonists.flatMap(({ states }) =>
      states.map(({ id }) => id),
    ),
  );
  const textIdentityIds = new Set(
    prepared.characterCatalog.textIdentities.map(({ id }) => id),
  );
  const narrationSegmentIds = new Set(
    prepared.timeline.narrationSegments.map(({ id }) => id),
  );
  return {
    ...structuredClone(output),
    schemaVersion: 1,
    projectId: prepared.projectId,
    sourceId: prepared.source.id,
    episodeId: prepared.episode.id,
    timelineSha256: prepared.timelineSha256,
    beatMapSha256: prepared.beatMapSha256,
    characterDesignsSha256: prepared.characterDesignsSha256,
    agentRunId: runId,
    fps: 30,
    durationFrames: prepared.timeline.durationFrames,
    primaryAspectRatio: prepared.primaryAspectRatio,
    allowedSourceRatios: [...prepared.allowedSourceRatios],
    shots: output.shots.map((shot, index) => {
      if (!isStoryboardRecord(shot)) return shot;
      const slot = window.shotSlots[index];
      if (slot === undefined) return structuredClone(shot);
      const validNarrationSegmentIds =
        retainKnownStoryboardIds(
          shot.narrationSegmentIds,
          narrationSegmentIds,
        ) ?? [];
      return {
        ...structuredClone(shot),
        ...(retryTarget === undefined
          ? {
              id: `shot_${String(slot.ordinal).padStart(3, "0")}`,
              startFrame: slot.startFrame,
              endFrame: slot.endFrame,
            }
          : {
              id: shot.id === undefined ? retryTarget.shotId : shot.id,
              startFrame:
                shot.startFrame === undefined
                  ? slot.startFrame
                  : shot.startFrame,
              endFrame:
                shot.endFrame === undefined ? slot.endFrame : shot.endFrame,
            }),
        narrationSegmentIds:
          validNarrationSegmentIds.length > 0
            ? validNarrationSegmentIds
            : [...slot.narrationSegmentIds],
        characterStateIds:
          retainKnownStoryboardIds(
            shot.characterStateIds,
            characterStateIds,
          ) ?? shot.characterStateIds,
        textIdentityIds:
          retainKnownStoryboardIds(shot.textIdentityIds, textIdentityIds) ??
          shot.textIdentityIds,
        sourceRatio,
        motion: normalizeStoryboardMotionIntent(
          shot.motion,
          prepared.primaryAspectRatio,
          sourceRatio,
        ),
      };
    }),
  };
}

const storyboardMotionTypes = new Set<StoryboardMotionType>([
  "slow_push_in",
  "slow_pull_out",
  "pan_horizontal",
  "pan_vertical",
]);
const storyboardMotionEasings = new Set<StoryboardMotionEasing>([
  "linear",
  "ease_in_out",
]);

function normalizeStoryboardMotionIntent(
  value: unknown,
  primaryAspectRatio: PreparedEpisodeStoryboardGeneration["primaryAspectRatio"],
  sourceRatio: PreparedEpisodeStoryboardGeneration[
    "allowedSourceRatios"
  ][number],
): unknown {
  if (!isStoryboardRecord(value)) return value;
  const type = value.type;
  const easing = value.easing;
  if (
    !storyboardMotionTypes.has(type as StoryboardMotionType) ||
    !storyboardMotionEasings.has(easing as StoryboardMotionEasing)
  ) {
    return value;
  }
  return createCropSafeStoryboardMotion(
    primaryAspectRatio,
    sourceRatio,
    type as StoryboardMotionType,
    easing as StoryboardMotionEasing,
  );
}

function isStoryboardRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function retainKnownStoryboardIds(
  value: unknown,
  knownIds: ReadonlySet<string>,
): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(
    (id): id is string => typeof id === "string" && knownIds.has(id),
  );
}

function normalizeStoryboardWindowShotIds(
  output: StoryboardDirectorOutputDocument,
  window: StoryboardGenerationWindow,
): StoryboardDirectorOutputDocument {
  return {
    ...structuredClone(output),
    shots: output.shots.map((shot, index) => ({
      ...structuredClone(shot),
      id: `shot_${String(window.shotSlots[index]!.ordinal).padStart(3, "0")}`,
    })),
  };
}

function storyboardCacheKey(
  prepared: PreparedEpisodeStoryboardGeneration,
  execution: StableExecution<StoryboardDirectorExecutionProfile>,
): string {
  return sha256Text(
    JSON.stringify({
      contract: STORYBOARD_CONTRACT_VERSION,
      timelineSha256: prepared.timelineSha256,
      beatMapSha256: prepared.beatMapSha256,
      characterDesignsSha256: prepared.characterDesignsSha256,
      primaryAspectRatio: prepared.primaryAspectRatio,
      allowedSourceRatios: prepared.allowedSourceRatios,
      profileSha256: execution.profile.profileSha256,
      outputSchemaSha256: execution.profile.outputSchemaSha256,
      runtime: execution.runtime,
    }),
  );
}

function promptCacheKey(
  prepared: PreparedEpisodeStoryboardGeneration,
  storyboardSha256: string,
  execution: StableExecution<PromptWriterExecutionProfile>,
): string {
  return sha256Text(
    JSON.stringify({
      contract: PROMPT_COMPILATION_CONTRACT_VERSION,
      storyboardSha256,
      characterDesignsSha256: prepared.characterDesignsSha256,
      imageGenerationConfigurationSha256:
        prepared.imageGenerationConfigurationSha256,
      profileSha256: execution.profile.profileSha256,
      outputSchemaSha256: execution.profile.outputSchemaSha256,
      runtime: execution.runtime,
    }),
  );
}

function dagOutputMatches(
  node: DagStateNode | null,
  inputHashes: Record<string, string>,
  outputSha256: string,
  outputName: string,
): boolean {
  return (
    node?.status === "succeeded" &&
    sameHashRecord(node.inputHashes, inputHashes) &&
    node.outputs.some(
      ({ name, sha256 }) => name === outputName && sha256 === outputSha256,
    )
  );
}

function storyboardInputHashesFrom(
  node: DagStateNode | null,
): DagStoryboardInputHashes {
  const keys = [
    "agent_profile_sha256",
    "allowed_source_ratios_sha256",
    "beat_map_sha256",
    "character_designs_sha256",
    "contract_version",
    "output_schema_sha256",
    "primary_aspect_ratio_sha256",
    "runtime_execution_fingerprint",
    "timeline_sha256",
  ];
  if (
    node === null ||
    node.status !== "succeeded" ||
    Object.keys(node.inputHashes).sort().join(",") !== keys.sort().join(",") ||
    Object.values(node.inputHashes).some(
      (value) => !/^[a-f0-9]{64}$/u.test(value),
    )
  ) {
    throw new ProductionProblem(
      "storyboard.approval_unavailable",
      "Generate the current Storyboard before approving it.",
      { retryable: true },
    );
  }
  return node.inputHashes as DagStoryboardInputHashes;
}

function promptCompilationInputHashesFrom(
  node: DagStateNode | null,
  storyboardSha256: string,
): DagPromptCompilationInputHashes {
  const keys = [
    "agent_profile_sha256",
    "character_designs_sha256",
    "contract_version",
    "image_generation_configuration_sha256",
    "output_schema_sha256",
    "runtime_execution_fingerprint",
    "storyboard_sha256",
  ];
  if (
    node === null ||
    node.status !== "succeeded" ||
    Object.keys(node.inputHashes).sort().join(",") !== keys.sort().join(",") ||
    Object.values(node.inputHashes).some(
      (value) => !/^[a-f0-9]{64}$/u.test(value),
    ) ||
    !/^[a-f0-9]{64}$/u.test(storyboardSha256)
  ) {
    throw new ProductionProblem(
      "storyboard.edit_unavailable",
      "Compile the current Storyboard prompts before editing this Shot.",
      { retryable: true },
    );
  }
  return {
    ...(node.inputHashes as DagPromptCompilationInputHashes),
    storyboard_sha256: storyboardSha256,
  };
}

function applyShotPatch(
  shot: StoryboardShot,
  patch: StoryboardShotPatch,
): StoryboardShot {
  const next = structuredClone(shot);
  next.userEdited = true;
  for (const key of [
    "narrativeBeat",
    "visualDescription",
    "scene",
    "action",
    "expression",
    "composition",
    "lighting",
  ] as const) {
    const value = patch[key];
    if (value !== undefined) next[key] = value;
  }
  if (patch.sourceRatio !== undefined) {
    next.sourceRatio = patch.sourceRatio;
  }
  for (const key of [
    "characters",
    "props",
    "characterStateIds",
    "textIdentityIds",
  ] as const) {
    const value = patch[key];
    if (value !== undefined) next[key] = [...value];
  }
  if (patch.motion !== undefined) {
    next.motion = structuredClone(patch.motion);
  }
  return next;
}

function applyShotTimingPatch(
  document: StoryboardDocument,
  shotIndex: number,
  patch: StoryboardShotPatch,
): void {
  if (patch.startFrame === undefined && patch.endFrame === undefined) return;
  const shot = document.shots[shotIndex]!;
  const previous = document.shots[shotIndex - 1];
  const next = document.shots[shotIndex + 1];
  const startFrame = patch.startFrame ?? shot.startFrame;
  const endFrame = patch.endFrame ?? shot.endFrame;
  if (
    startFrame < 0 ||
    endFrame <= startFrame ||
    endFrame > document.durationFrames ||
    (previous === undefined
      ? startFrame !== 0
      : startFrame <= previous.startFrame) ||
    (next === undefined
      ? endFrame !== document.durationFrames
      : endFrame >= next.endFrame)
  ) {
    throw new ProductionProblem(
      "storyboard.patch_invalid",
      "The Storyboard Shot timing would leave an empty or uncovered frame range.",
    );
  }
  if (previous !== undefined) previous.endFrame = startFrame;
  shot.startFrame = startFrame;
  shot.endFrame = endFrame;
  if (next !== undefined) next.startFrame = endFrame;
}

function shotSemanticPromptInputsChanged(
  previous: StoryboardShot,
  next: StoryboardShot,
): boolean {
  return (
    previous.narrativeBeat !== next.narrativeBeat ||
    previous.visualDescription !== next.visualDescription ||
    previous.scene !== next.scene ||
    previous.action !== next.action ||
    previous.expression !== next.expression ||
    previous.composition !== next.composition ||
    previous.lighting !== next.lighting ||
    JSON.stringify(previous.characters) !== JSON.stringify(next.characters) ||
    JSON.stringify(previous.props) !== JSON.stringify(next.props) ||
    JSON.stringify(previous.characterStateIds) !==
      JSON.stringify(next.characterStateIds) ||
    JSON.stringify(previous.textIdentityIds) !==
      JSON.stringify(next.textIdentityIds)
  );
}

function shotPromptTextWasUpdated(
  previous: PromptManifestDocument | null,
  shotId: string,
  patch: StoryboardShotPatch,
): boolean {
  const previousPrompt = previous?.prompts.find(
    (prompt) => prompt.shotId === shotId,
  );
  return (
    previousPrompt !== undefined &&
    patch.prompt !== undefined &&
    patch.prompt !== previousPrompt.prompt
  );
}

function applyShotPromptOverride(
  shot: StoryboardShot,
  previous: PromptManifestDocument | null,
  shotId: string,
  patch: StoryboardShotPatch,
  semanticInputsChanged: boolean,
  positivePromptWasUpdated: boolean,
): void {
  const previousPrompt = previous?.prompts.find(
    (prompt) => prompt.shotId === shotId,
  );
  if (previousPrompt === undefined) return;
  const override = structuredClone(shot.promptOverride ?? {});
  delete override.negativePrompt;
  if (semanticInputsChanged && !positivePromptWasUpdated) {
    delete override.prompt;
  }
  if (positivePromptWasUpdated) {
    override.prompt = inputPrompt(patch.prompt);
  }
  if (override.prompt === undefined) {
    delete shot.promptOverride;
  } else {
    shot.promptOverride = override;
  }
}

function inputPrompt(value: string | undefined): string {
  if (value === undefined) {
    throw new ProductionProblem(
      "storyboard.patch_invalid",
      "The Storyboard prompt change is incomplete.",
    );
  }
  return value;
}

function applyStoryboardPromptOverrides(
  manifest: PromptManifestDocument,
  storyboard: StoryboardDocument,
  stylePrefix: string,
): PromptManifestDocument {
  const overrideByShotId = new Map(
    storyboard.shots
      .filter(({ promptOverride }) => promptOverride !== undefined)
      .map((shot) => [shot.id, shot.promptOverride!]),
  );
  return {
    ...manifest,
    prompts: manifest.prompts.map((prompt) => {
      const override = overrideByShotId.get(prompt.shotId);
      if (override === undefined) return prompt;
      return {
        ...prompt,
        ...(override.prompt === undefined
          ? {}
          : {
              prompt: promptWithRequiredStylePrefix(
                override.prompt,
                stylePrefix,
              ),
            }),
        negativePrompt: "",
        userEdited: true,
      };
    }),
  };
}

function promptWithRequiredStylePrefix(
  prompt: string,
  stylePrefix: string,
): string {
  const normalized = prompt.trim();
  return normalized.startsWith(stylePrefix)
    ? normalized
    : `${stylePrefix}，${normalized}`;
}

function rebuildPromptManifestAfterShotEdit(
  previous: PromptManifestDocument,
  storyboard: StoredStoryboardArtifact<StoryboardDocument>,
  prepared: PreparedEpisodeStoryboardGeneration,
  shotId: string,
  patch: StoryboardShotPatch,
): PromptManifestDocument {
  const promptByShotId = new Map(
    previous.prompts.map((prompt) => [prompt.shotId, prompt]),
  );
  const output: PromptWriterOutputDocument = {
    schemaVersion: 1,
    projectId: storyboard.document.projectId,
    sourceId: storyboard.document.sourceId,
    episodeId: storyboard.document.episodeId,
    storyboardSha256: storyboard.sha256,
    characterDesignsSha256: prepared.characterDesignsSha256,
    imageGenerationConfigurationSha256:
      prepared.imageGenerationConfigurationSha256,
    agentRunId: previous.agentRunId,
    prompts: storyboard.document.shots.map((shot) => {
      const existing = promptByShotId.get(shot.id);
      if (existing === undefined) {
        throw new ProductionProblem(
          "prompt_manifest.invalid",
          "The current Prompt Manifest does not cover every Storyboard Shot.",
        );
      }
      const selected = shot.id === shotId;
      return {
        id: existing.id,
        shotId: shot.id,
        prompt:
          selected && patch.prompt !== undefined
            ? patch.prompt
            : existing.prompt,
        negativePrompt: "",
        characterStateIds: [...shot.characterStateIds],
        textIdentityIds: [...shot.textIdentityIds],
      };
    }),
  };
  const document = createPromptManifest(output, {
    storyboard: storyboard.document,
    characterCatalog: prepared.characterCatalog,
    projectImageGeneration: {
      model: prepared.imageGeneration.model,
      quality: "2k",
      stylePrefix: effectiveImageStylePrefix(
        prepared.imageGeneration.stylePrefix,
      ),
      allowedSourceRatios: [...prepared.allowedSourceRatios],
    },
  });
  document.revision = incrementRevision(previous.revision);
  const withOverrides = applyStoryboardPromptOverrides(
    document,
    storyboard.document,
    effectiveImageStylePrefix(prepared.imageGeneration.stylePrefix),
  );
  withOverrides.prompts = withOverrides.prompts.map((prompt) => ({
    ...prompt,
    userEdited:
      prompt.userEdited ||
      (promptByShotId.get(prompt.shotId)?.userEdited ?? false),
  }));
  return assertValidPromptManifest(withOverrides, {
    projectId: prepared.projectId,
    sourceId: prepared.source.id,
    episodeId: prepared.episode.id,
    storyboardSha256: storyboard.sha256,
    characterDesignsSha256: prepared.characterDesignsSha256,
    imageGenerationConfigurationSha256:
      prepared.imageGenerationConfigurationSha256,
    storyboard: storyboard.document,
    characterCatalog: prepared.characterCatalog,
    defaultImageModel: prepared.imageGeneration.model,
    quality: "2k",
  });
}

function mergeRetriedStoryboardShot(
  previous: StoryboardDocument,
  generated: StoryboardDocument,
  shotId: string,
): StoryboardDocument {
  const previousShot = previous.shots.find(({ id }) => id === shotId);
  if (previousShot === undefined) {
    throw new ProductionProblem(
      "storyboard.shot_not_found",
      "The Storyboard Shot could not be found.",
    );
  }
  const matchingCandidates = generated.shots.filter(
    (shot) =>
      shot.startFrame === previousShot.startFrame &&
      shot.endFrame === previousShot.endFrame &&
      sameSequence(
        shot.narrationSegmentIds,
        previousShot.narrationSegmentIds,
      ),
  );
  if (matchingCandidates.length !== 1) {
    throw new ProductionProblem(
      "storyboard.retry_invalid",
      "The retried Agent result did not contain one unambiguous Shot for the selected frame range.",
      { retryable: true },
    );
  }
  const retried = matchingCandidates[0]!;
  return {
    ...generated,
    agentRunIds: [
      ...new Set([
        ...(previous.agentRunIds ?? [previous.agentRunId]),
        ...(generated.agentRunIds ?? [generated.agentRunId]),
      ]),
    ],
    shots: previous.shots.map((shot) =>
      shot.id === shotId
        ? {
            ...structuredClone(retried),
            id: shot.id,
            startFrame: shot.startFrame,
            endFrame: shot.endFrame,
            narrationSegmentIds: [...shot.narrationSegmentIds],
            userEdited: false,
          }
        : structuredClone(shot),
    ),
  };
}

function mergeRetriedPrompt(
  previous: PromptManifestDocument,
  generated: PromptManifestDocument,
  shotId: string,
): PromptManifestDocument {
  const fresh = generated.prompts.find((prompt) => prompt.shotId === shotId);
  if (fresh === undefined) {
    throw new ProductionProblem(
      "prompt_manifest.retry_invalid",
      "The retried Agent result did not contain a prompt for the selected Shot.",
      { retryable: true },
    );
  }
  const previousByShotId = new Map(
    previous.prompts.map((prompt) => [prompt.shotId, prompt]),
  );
  return {
    ...generated,
    revision: incrementRevision(previous.revision),
    prompts: generated.prompts.map((prompt) =>
      prompt.shotId === shotId
        ? { ...structuredClone(fresh), userEdited: false }
        : structuredClone(previousByShotId.get(prompt.shotId) ?? prompt),
    ),
  };
}

function sameHashRecord(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>,
): boolean {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) =>
        key === rightKeys[index] && left[key] === right[key],
    )
  );
}

function sameSequence<T>(left: readonly T[], right: readonly T[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => item === right[index])
  );
}

function storyboardStatus(
  storyboard: StoryboardDocument | null,
  promptManifest: StoredStoryboardArtifact<PromptManifestDocument> | null,
  dag: PreparedEpisodeStoryboardGeneration["dag"],
): EpisodeStoryboardStatus {
  if (dag.storyboard?.status === "running") return "running";
  if (terminalFailed(dag.storyboard)) return "failed";
  if (dag.storyboard?.status === "stale") return "stale";
  if (storyboard === null) {
    return dag.storyboard?.status === "ready" ? "empty" : "blocked";
  }
  if (dag.storyboard?.status !== "succeeded") return "stale";
  if (storyboard.approvalStatus === "unapproved") {
    return "waiting_approval";
  }
  if (
    promptManifest !== null &&
    dag.promptCompilation?.status === "succeeded"
  ) {
    return "ready";
  }
  if (dag.promptCompilation?.status === "running") {
    return "compiling_prompts";
  }
  if (terminalFailed(dag.promptCompilation)) return "failed";
  if (dag.promptCompilation?.status === "stale") return "stale";
  if (promptManifest !== null) return "stale";
  return "compiling_prompts";
}

function boundedNarrationExcerpt(text: string): string {
  const maximumLength = 4_096;
  if (text.length <= maximumLength) return text;
  const truncated = text.slice(0, maximumLength);
  const lastCodeUnit = truncated.charCodeAt(truncated.length - 1);
  return lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff
    ? truncated.slice(0, -1)
    : truncated;
}

function storyboardProblem(
  dag: PreparedEpisodeStoryboardGeneration["dag"],
): StoryboardProblemProjection | null {
  const problem =
    dag.promptCompilation?.problem ??
    dag.review?.problem ??
    dag.storyboard?.problem;
  if (problem === undefined) return null;
  return {
    code: problem.code,
    messageKey: problem.messageKey,
    retryable: problem.retryable,
  };
}

function terminalFailed(node: DagStateNode | null): boolean {
  return node?.status === "failed" || node?.status === "cancelled";
}

function sanitizeUsage(
  value: BatchAgentRunResult["usage"],
): AgentRunUsage | undefined {
  if (value === undefined) return undefined;
  const tokens: AgentRunUsage = {};
  for (const key of [
    "inputTokens",
    "cachedInputTokens",
    "outputTokens",
  ] as const) {
    const count = value[key];
    if (Number.isSafeInteger(count) && (count as number) >= 0) {
      tokens[key] = count as number;
    }
  }
  if (
    typeof value.providerCost === "number" &&
    Number.isFinite(value.providerCost) &&
    value.providerCost >= 0 &&
    typeof value.currency === "string" &&
    /^[A-Z]{3}$/u.test(value.currency)
  ) {
    return {
      ...tokens,
      providerCost: value.providerCost,
      currency: value.currency,
    };
  }
  return Object.keys(tokens).length === 0 ? undefined : tokens;
}

function asStoryboardProblem(
  error: unknown,
  fallbackCode: "storyboard.failed" | "prompts.failed",
): ProductionProblem {
  if (error instanceof ProductionProblem) return error;
  if (error instanceof StoryboardContractProblem) {
    return new ProductionProblem(
      error.code,
      "The Agent result did not match the Storyboard contract.",
      {
        cause: error,
        retryable: !error.code.endsWith("resource_limit"),
      },
    );
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code.startsWith("agent.")
  ) {
    return new ProductionProblem(
      error.code,
      "The configured Agent could not complete the Storyboard stage.",
      {
        cause: error,
        retryable:
          "retryable" in error && typeof error.retryable === "boolean"
            ? error.retryable
            : true,
      },
    );
  }
  return new ProductionProblem(
    fallbackCode,
    "The Storyboard stage could not be completed.",
    { cause: error, retryable: true },
  );
}

function isRetryableStoryboardWindowContractProblem(
  error: unknown,
): error is ProductionProblem {
  return (
    error instanceof ProductionProblem &&
    error.retryable !== false &&
    (error.code === "storyboard_director.schema_invalid" ||
      error.code === "storyboard_director.semantic_invalid")
  );
}

function agentRunProblem(
  problem: ProductionProblem,
  stage: "storyboard" | "prompts",
): AgentRunProblem {
  const fallback = stage === "storyboard" ? "storyboard.failed" : "prompts.failed";
  return {
    code: /^[a-z][a-z0-9_.-]{0,127}$/u.test(problem.code)
      ? problem.code
      : fallback,
    messageKey:
      problem.code === "agent.batch_cancelled"
        ? `${stage}.cancelled`
        : problem.code.endsWith("resource_limit")
          ? `${stage}.resource_limit`
          : problem.code.includes("invalid")
            ? `${stage}.invalid`
            : fallback,
    retryable: problem.retryable ?? true,
  };
}

function incrementRevision(value: number): number {
  if (!Number.isSafeInteger(value) || value >= Number.MAX_SAFE_INTEGER) {
    throw new ProductionProblem(
      "storyboard.revision_limit",
      "The Storyboard revision limit was reached.",
      { retryable: false },
    );
  }
  return value + 1;
}

function sameRuntime(
  left: BatchAgentRuntimeIdentity,
  right: BatchAgentRuntimeIdentity,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sha256Canonical(value: unknown): string {
  return sha256Text(JSON.stringify(sortCanonicalValue(value)));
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

function terminalTimestamp(startedAt: string): string {
  const current = new Date().toISOString();
  return Date.parse(current) < Date.parse(startedAt) ? startedAt : current;
}

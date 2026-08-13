import type {
  BrowserImageGenerationCheckpoint,
  BrowserImageGenerationOutcome,
  BrowserImageGenerationRequest,
  BrowserImageGenerator,
} from "../images/browser-image-generator";
import { BrowserImageGeneratorProblem } from "../images/browser-image-generator";
import type {
  EpisodeImageGenerationDagState,
  PreparedEpisodeCandidateGeneration,
  ProjectStore,
} from "../project-store/project-store";
import type {
  DagImageGenerationCheckpoint,
  DagImageGenerationInputHashes,
  DagStateNode,
  DagStateProblem,
} from "../project-store/dag-state-store";
import type {
  CandidateImage,
  CandidateImageIncompleteReason,
  CandidateImageOrdinal,
  CandidateManifestDocument,
} from "../shared/candidate-image-contract";
import type {
  CandidateImageShotProjection,
  EpisodeCandidateImagesSnapshot,
} from "../shared/candidate-image-api";
import type { PromptManifestItem } from "../shared/storyboard-contract";
import { ProductionProblem } from "./production-engine";

export interface CandidateImageEpisodeInput {
  episodeId: string;
  expectedProjectRevision: string;
  expectedPromptManifestRevision: number;
}

export interface RetryCandidateImageShotInput
  extends CandidateImageEpisodeInput {
  shotId: string;
}

export type RegenerateCandidateImageShotInput = RetryCandidateImageShotInput;

type DriveResult = "completed" | "failed" | "waiting";

interface ActiveCandidateImageGeneration {
  episodeId: string;
  controller: AbortController;
  settled: Promise<void>;
}

const candidateOrdinals = [1, 2, 3, 4] as const;

export class CandidateImageCoordinator {
  private activeGeneration: ActiveCandidateImageGeneration | null = null;

  constructor(
    private readonly projectStore: ProjectStore,
    private readonly browser: BrowserImageGenerator | undefined,
    private readonly emit: (
      type: string,
      episodeId: string,
      sourceId: string,
    ) => void = () => {},
  ) {}

  async run(input: CandidateImageEpisodeInput): Promise<void> {
    await this.withActiveGeneration(input.episodeId, async (signal) => {
      this.assertAvailable();
      await this.assertPromptAuthorityReady(input.episodeId);
      await this.prepareAndReconcile(input);
      await this.driveReadyShots(input.episodeId, false, signal);
    });
  }

  private async withActiveGeneration(
    episodeId: string,
    operation: (signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    if (this.activeGeneration !== null) {
      throw new ProductionProblem(
        "images.operation_in_progress",
        "Candidate Image generation is already running.",
        { retryable: true },
      );
    }
    const controller = new AbortController();
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const active = { episodeId, controller, settled };
    this.activeGeneration = active;
    try {
      await operation(controller.signal);
    } finally {
      if (this.activeGeneration === active) this.activeGeneration = null;
      settle();
    }
  }

  async cancel(episodeId: string): Promise<void> {
    const active = this.activeGeneration;
    if (active === null) return;
    if (active.episodeId !== episodeId) {
      throw new ProductionProblem(
        "images.cancel_target_mismatch",
        "Another Episode is generating Candidate Images.",
      );
    }
    active.controller.abort();
    await active.settled;
  }

  async open(input: CandidateImageEpisodeInput): Promise<void> {
    const browser = this.browser;
    if (browser === undefined) {
      throw new ProductionProblem(
        "images.browser_open_failed",
        browserOpenProblemMessage("images.browser_open_failed"),
        { retryable: true },
      );
    }
    await this.assertPromptAuthorityReady(input.episodeId);
    await this.projectStore.prepareEpisodeCandidateGeneration(
      input.episodeId,
      input.expectedProjectRevision,
      input.expectedPromptManifestRevision,
    );
    try {
      await browser.open();
    } catch (error) {
      if (error instanceof ProductionProblem) throw error;
      const problem = mappedImageProblem(error);
      throw new ProductionProblem(
        problem.code,
        browserOpenProblemMessage(problem.code),
        { retryable: problem.retryable },
      );
    }
  }

  async continue(input: CandidateImageEpisodeInput): Promise<void> {
    await this.withActiveGeneration(input.episodeId, (signal) =>
      this.continueActive(input, signal),
    );
  }

  private async continueActive(
    input: CandidateImageEpisodeInput,
    signal: AbortSignal,
  ): Promise<void> {
    const browser = this.assertAvailable();
    const existingDag =
      await this.projectStore.inspectEpisodeImageGenerationDagState(
        input.episodeId,
      );
    const existingResumableProviderWork = existingDag.shots.find(
      ({ node }) =>
        (node.status === "waiting_for_user" || node.status === "failed") &&
        hasPersistedProviderWork(node),
    );
    const promptAuthorityReady = await this.promptAuthorityReady(
      input.episodeId,
    );
    if (existingResumableProviderWork === undefined) {
      if (!promptAuthorityReady) {
        await this.assertPromptAuthorityReady(input.episodeId);
      }
    }
    const prepared = promptAuthorityReady
      ? await this.prepareAndReconcile(input)
      : await this.projectStore.prepareEpisodeCandidateGeneration(
          input.episodeId,
          input.expectedProjectRevision,
          input.expectedPromptManifestRevision,
        );
    const dag = await this.projectStore.inspectEpisodeImageGenerationDagState(
      input.episodeId,
    );
    const waiting = dag.shots.find(
      ({ node }) => node.status === "waiting_for_user",
    );
    if (waiting === undefined) {
      if (
        dag.shots.some(
          ({ node }) =>
            node.status === "ready" || isContinuableFailedImageNode(node),
        )
      ) {
        await this.driveReadyShots(input.episodeId, false, signal, true);
        return;
      }
      throw new ProductionProblem(
        "images.takeover_not_required",
        "Candidate Image generation is not waiting for user action.",
      );
    }
    const shotInput = authoritativeShotInput(prepared, waiting.shotId);
    const checkpoint = imageCheckpoint(waiting.node);
    const session = await browser.acknowledgeHumanTakeover(signal);
    if (session.status !== "ready") {
      await this.projectStore.refreshEpisodeImageGenerationWaiting(
        input.episodeId,
        waiting.shotId,
        shotInput.inputHashes,
        session.status,
      );
      return;
    }
    await this.projectStore.resumeEpisodeImageGeneration(
      input.episodeId,
      waiting.shotId,
      shotInput.inputHashes,
    );
    const result = await this.driveRunningShot(
      prepared,
      waiting.shotId,
      checkpoint,
      signal,
    );
    if (result === "waiting") return;
    if (promptAuthorityReady) {
      await this.driveReadyShots(input.episodeId, true, signal);
    }
  }

  async retry(input: RetryCandidateImageShotInput): Promise<void> {
    await this.withActiveGeneration(input.episodeId, (signal) =>
      this.retryActive(input, signal),
    );
  }

  private async retryActive(
    input: RetryCandidateImageShotInput,
    signal: AbortSignal,
  ): Promise<void> {
    this.assertAvailable();
    const existingDag =
      await this.projectStore.inspectEpisodeImageGenerationDagState(
        input.episodeId,
      );
    const existingShot = existingDag.shots.find(
      ({ shotId }) => shotId === input.shotId,
    );
    const promptAuthorityReady = await this.promptAuthorityReady(
      input.episodeId,
    );
    if (
      existingShot === undefined ||
      !hasPersistedProviderWork(existingShot.node)
    ) {
      if (!promptAuthorityReady) {
        await this.assertPromptAuthorityReady(input.episodeId);
      }
    }
    const prepared = promptAuthorityReady
      ? await this.prepareAndReconcile(input)
      : await this.projectStore.prepareEpisodeCandidateGeneration(
          input.episodeId,
          input.expectedProjectRevision,
          input.expectedPromptManifestRevision,
        );
    const dag = await this.projectStore.inspectEpisodeImageGenerationDagState(
      input.episodeId,
    );
    const shot = dag.shots.find(({ shotId }) => shotId === input.shotId);
    if (shot === undefined) {
      throw new ProductionProblem(
        "images.shot_not_found",
        "The Candidate Image Shot could not be found.",
      );
    }
    if (shot.node.status !== "failed") {
      throw new ProductionProblem(
        "images.retry_not_required",
        "Only a failed Candidate Image Shot can be retried.",
      );
    }
    if (
      shot.node.attempts >= shot.node.maxAttempts &&
      !hasPersistedProviderWork(shot.node)
    ) {
      throw new ProductionProblem(
        "images.retry_limit",
        "The Candidate Image Shot reached its retry limit.",
      );
    }
    await this.driveReadyShot(
      prepared,
      input.shotId,
      shot.node,
      false,
      signal,
    );
  }

  async regenerate(input: RegenerateCandidateImageShotInput): Promise<void> {
    await this.withActiveGeneration(input.episodeId, (signal) =>
      this.regenerateActive(input, signal),
    );
  }

  private async regenerateActive(
    input: RegenerateCandidateImageShotInput,
    signal: AbortSignal,
  ): Promise<void> {
    this.assertAvailable();
    await this.assertPromptAuthorityReady(input.episodeId);
    const prepared = await this.prepareAndReconcile(input);
    const dag = await this.projectStore.inspectEpisodeImageGenerationDagState(
      input.episodeId,
    );
    if (!dag.shots.some(({ shotId }) => shotId === input.shotId)) {
      throw new ProductionProblem(
        "images.shot_not_found",
        "The Candidate Image Shot could not be found.",
      );
    }
    const shotInput = authoritativeShotInput(prepared, input.shotId);
    const reset = await this.projectStore.resetEpisodeImageGenerationForUser(
      prepared.episodeId,
      input.shotId,
      shotInput.inputHashes,
    );
    const regeneratedPrepared =
      reset.projectRevision === prepared.projectRevision
        ? prepared
        : await this.projectStore.prepareEpisodeCandidateGeneration(
            prepared.episodeId,
            reset.projectRevision,
            prepared.promptManifest.document.revision,
          );
    const resetNode = reset.dag.nodes.find(
      (node) =>
        node.type === "images.generate" &&
        node.scope.episodeId === prepared.episodeId &&
        node.scope.shotId === input.shotId,
    );
    if (resetNode === undefined) {
      throw new ProductionProblem(
        "images.state_invalid",
        "The Candidate Image Shot could not be reset for regeneration.",
      );
    }
    await this.driveReadyShot(
      regeneratedPrepared,
      input.shotId,
      resetNode,
      false,
      signal,
    );
  }

  async inspect(episodeId: string): Promise<EpisodeCandidateImagesSnapshot> {
    const open = this.projectStore.inspect();
    const episode = open.manifest.episodes.find(({ id }) => id === episodeId);
    if (episode === undefined) {
      throw new ProductionProblem(
        "episode.not_found",
        "The Episode could not be found.",
      );
    }
    if (episode.promptManifest === undefined) {
      return this.promptRequiredSnapshot(episodeId);
    }
    const promptAuthority =
      await this.projectStore.inspectEpisodeStoryboardDagState(episodeId);
    if (promptAuthority.promptCompilation?.status !== "succeeded") {
      const imageDag =
        await this.projectStore.inspectEpisodeImageGenerationDagState(
          episodeId,
        );
      const hasRecoverableProviderWork = imageDag.shots.some(({ node }) =>
        hasPersistedProviderWork(node),
      );
      const hasPersistedCandidates =
        episode.candidateManifest !== undefined;
      if (!hasRecoverableProviderWork && !hasPersistedCandidates) {
        return this.promptRequiredSnapshot(episodeId);
      }
    }
    let prepared: PreparedEpisodeCandidateGeneration;
    try {
      prepared =
        await this.projectStore.inspectEpisodeCandidateGenerationAuthority(
          episodeId,
          open.revision,
          episode.promptManifest.revision,
        );
    } catch (error) {
      if (
        error instanceof ProductionProblem &&
        error.code === "candidate_manifest.prompt_required" &&
        episode.candidateManifest === undefined
      ) {
        return this.promptRequiredSnapshot(episodeId);
      }
      throw error;
    }
    const dag = await this.projectStore.inspectEpisodeImageGenerationDagState(
      episodeId,
    );
    const candidateShotById = new Map(
      (prepared.candidateManifest?.document.shots ?? []).map((shot) => [
        shot.shotId,
        shot,
      ]),
    );
    const dagShotById = new Map(dag.shots.map((shot) => [shot.shotId, shot]));
    const shots = prepared.promptManifest.document.prompts.map(
      (prompt): CandidateImageShotProjection => {
        const dagShot = dagShotById.get(prompt.shotId);
        const stored = candidateShotById.get(prompt.shotId);
        const candidates = (stored?.candidates ?? [])
          .map(({ id, ordinal, artifact }) => ({
            id,
            ordinal,
            sha256: artifact.sha256,
            mediaType: artifact.mediaType,
            bytes: artifact.bytes,
            width: artifact.width,
            height: artifact.height,
          }))
          .sort((left, right) => left.ordinal - right.ordinal);
        const successfulOrdinals = new Set(
          candidates.map(({ ordinal }) => ordinal),
        );
        const generationInputSha256 = authoritativeShotInput(
          prepared,
          prompt.shotId,
        ).inputHashes.generation_input_sha256;
        const currentDagShot =
          dagShot?.node.inputHashes?.generation_input_sha256 ===
          generationInputSha256
            ? dagShot
            : undefined;
        const status = projectedShotStatus(
          currentDagShot?.node,
          candidates.length,
        );
        return {
          shotId: prompt.shotId,
          prompt: prompt.prompt,
          negativePrompt: "",
          model: prompt.imageModel,
          sourceRatio: prompt.sourceRatio,
          generationInputSha256,
          status,
          attempts: currentDagShot?.node.attempts ?? 0,
          candidates,
          failedOrdinals:
            status === "ready" || status === "partial"
              ? candidateOrdinals.filter(
                  (ordinal) => !successfulOrdinals.has(ordinal),
                )
              : [],
          selection: null,
          canContinueSubmittedTask:
            status === "failed" &&
            currentDagShot?.node.problem?.retryable === true &&
            hasPersistedProviderWork(currentDagShot.node),
          problem:
            stored?.incompleteReason === undefined
              ? projectedImageProblem(currentDagShot?.node)
              : incompleteImageProblem(stored.incompleteReason),
        };
      },
    );
    const generationInputByShotId = new Map(
      prepared.shotGenerationInputs.map(({ shotId, inputHashes }) => [
        shotId,
        inputHashes.generation_input_sha256,
      ]),
    );
    const waiting = dag.shots.find(
      ({ shotId, node, pendingInteraction }) =>
        node.status === "waiting_for_user" &&
        pendingInteraction !== null &&
        node.inputHashes?.generation_input_sha256 ===
          generationInputByShotId.get(shotId),
    );
    const current = this.projectStore.inspect();
    if (current.revision !== prepared.projectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed while Candidate Images were inspected.",
      );
    }
    return {
      projectRevision: current.revision,
      projectImageModel: current.manifest.imageGeneration.model,
      projectImageStylePrefix: current.imageStylePrefix,
      episodeId,
      promptManifestRevision: prepared.promptManifest.document.revision,
      candidateManifestRevision:
        prepared.candidateManifest?.document.revision ?? null,
      selectionManifestRevision: null,
      status: episodeProjectionStatus(shots),
      requestedCandidates: 4,
      totalShotCount: shots.length,
      completedShotCount: shots.filter(
        ({ status }) => status === "ready" || status === "partial",
      ).length,
      shots,
      interaction:
        waiting === undefined
          ? null
          : {
              id: waiting.pendingInteraction!.id,
              shotId: waiting.shotId,
              kind: interactionReason(waiting),
            },
    };
  }

  async resume(): Promise<void> {
    const open = this.projectStore.inspect();
    for (const episode of open.manifest.episodes) {
      if (episode.promptManifest === undefined) continue;
      const promptAuthority =
        await this.projectStore.inspectEpisodeStoryboardDagState(episode.id);
      if (promptAuthority.promptCompilation?.status !== "succeeded") {
        continue;
      }
      const dag =
        await this.projectStore.inspectEpisodeImageGenerationDagState(
          episode.id,
        );
      for (const shot of dag.shots) {
        if (shot.node.status !== "running") continue;
        const current = this.projectStore.inspect();
        const currentEpisode = current.manifest.episodes.find(
          ({ id }) => id === episode.id,
        );
        if (currentEpisode?.promptManifest === undefined) continue;
        const prepared = await this.prepareAndReconcile({
          episodeId: episode.id,
          expectedProjectRevision: current.revision,
          expectedPromptManifestRevision:
            currentEpisode.promptManifest.revision,
        });
        const currentDag =
          await this.projectStore.inspectEpisodeImageGenerationDagState(
            episode.id,
          );
        const currentShot = currentDag.shots.find(
          ({ shotId }) => shotId === shot.shotId,
        );
        if (currentShot?.node.status !== "running") continue;
        const inputHashes = authoritativeShotInput(
          prepared,
          shot.shotId,
        ).inputHashes;
        const checkpoint = imageCheckpoint(currentShot.node);
        if (checkpoint.browser === undefined) {
          await this.projectStore.markEpisodeImageGenerationFailed(
            episode.id,
            shot.shotId,
            inputHashes,
            imageProblem("images.interrupted", true),
          );
          continue;
        }
        if (this.browser === undefined) {
          continue;
        }
        await this.driveRunningShot(prepared, shot.shotId, checkpoint);
      }
    }
  }

  async stop(): Promise<void> {
    await this.browser?.close();
  }

  private async driveReadyShots(
    episodeId: string,
    sessionReady = false,
    signal?: AbortSignal,
    retryFailedShots = false,
  ): Promise<void> {
    const retriedShotIds = new Set<string>();
    while (true) {
      if (signal?.aborted === true) return;
      const open = this.projectStore.inspect();
      const episode = open.manifest.episodes.find(({ id }) => id === episodeId);
      if (episode?.promptManifest === undefined) return;
      const prepared = await this.prepareAndReconcile({
        episodeId,
        expectedProjectRevision: open.revision,
        expectedPromptManifestRevision: episode.promptManifest.revision,
      });
      const dag =
        await this.projectStore.inspectEpisodeImageGenerationDagState(
          episodeId,
        );
      const isDriveable = (shotId: string) => {
        const prompt = promptFor(prepared, shotId);
        return (
          prompt.continuityReferenceShotId === undefined ||
          prepared.continuityReferenceArtifactsByShotId[shotId] !== undefined
        );
      };
      const failed = retryFailedShots
        ? dag.shots.find(
            ({ shotId, node }) =>
              isContinuableFailedImageNode(node) &&
              !retriedShotIds.has(shotId) &&
              isDriveable(shotId),
          )
        : undefined;
      const ready = dag.shots.find(
        ({ shotId, node }) => node.status === "ready" && isDriveable(shotId),
      );
      const next = failed ?? ready;
      if (next === undefined) return;
      if (failed !== undefined) retriedShotIds.add(failed.shotId);
      const result = await this.driveReadyShot(
        prepared,
        next.shotId,
        next.node,
        sessionReady,
        signal,
      );
      if (result === "waiting") return;
      sessionReady = true;
    }
  }

  private async driveReadyShot(
    prepared: PreparedEpisodeCandidateGeneration,
    shotId: string,
    node: DagStateNode,
    sessionReady = false,
    signal?: AbortSignal,
  ): Promise<DriveResult> {
    const browser = this.assertAvailable();
    const shotInput = authoritativeShotInput(prepared, shotId);
    if (node.attempts >= node.maxAttempts && !hasPersistedProviderWork(node)) {
      throw new ProductionProblem(
        "images.retry_limit",
        "The Candidate Image Shot reached its retry limit.",
      );
    }
    const checkpoint =
      node.status === "failed" && node.checkpoint !== undefined
        ? imageCheckpoint(node)
        : baseCheckpoint(prepared, shotId);
    await this.projectStore.markEpisodeImageGenerationRunning(
      prepared.episodeId,
      shotId,
      shotInput.inputHashes,
      checkpoint,
    );
    if (!sessionReady) {
      try {
        const session = await browser.open(signal);
        if (session.status !== "ready") {
          await this.projectStore.markEpisodeImageGenerationWaiting(
            prepared.episodeId,
            shotId,
            shotInput.inputHashes,
            checkpoint,
            session.status,
          );
          this.emit("images.waiting_for_user", prepared.episodeId, prepared.sourceId);
          return "waiting";
        }
      } catch (error) {
        return this.failRunningShot(prepared, shotId, shotInput.inputHashes, error);
      }
    }
    return this.driveRunningShot(prepared, shotId, checkpoint, signal);
  }

  private async driveRunningShot(
    prepared: PreparedEpisodeCandidateGeneration,
    shotId: string,
    checkpoint: DagImageGenerationCheckpoint,
    signal?: AbortSignal,
  ): Promise<DriveResult> {
    const browser = this.assertAvailable();
    const shotInput = authoritativeShotInput(prepared, shotId);
    const prompt = promptFor(prepared, shotId);
    const browserCheckpoint = checkpoint.browser;
    let outcome: BrowserImageGenerationOutcome;
    try {
      outcome = await browser.generate(
        browserRequest(prepared, prompt, shotInput.inputHashes),
        browserCheckpoint,
        signal,
      );
    } catch (error) {
      return this.failRunningShot(
        prepared,
        shotId,
        shotInput.inputHashes,
        error,
      );
    }
    if (
      outcome.status === "submitting" ||
      outcome.status === "submitted" ||
      outcome.status === "resynchronized"
    ) {
      if (!validBrowserCheckpointAdvance(browserCheckpoint, outcome)) {
        return this.failRunningShot(
          prepared,
          shotId,
          shotInput.inputHashes,
          new BrowserImageGeneratorProblem("browser.result_invalid", false),
        );
      }
      const advancedCheckpoint: DagImageGenerationCheckpoint = {
        ...checkpoint,
        browser: structuredClone(outcome.checkpoint),
      };
      await this.projectStore.checkpointEpisodeImageGenerationSubmission(
        prepared.episodeId,
        shotId,
        shotInput.inputHashes,
        advancedCheckpoint,
      );
      return this.driveRunningShot(
        prepared,
        shotId,
        advancedCheckpoint,
        signal,
      );
    }
    if (outcome.status !== "completed") {
      if (
        (outcome.status === "verification_required" &&
          !validVerificationCheckpoint(
            browserCheckpoint,
            outcome.checkpoint,
          )) ||
        (outcome.status === "recovery_required" &&
          (browserCheckpoint?.phase !== "submitting" ||
            !sameBrowserCheckpoint(browserCheckpoint, outcome.checkpoint)))
      ) {
        return this.failRunningShot(
          prepared,
          shotId,
          shotInput.inputHashes,
          new BrowserImageGeneratorProblem("browser.result_invalid", false),
        );
      }
      const waitingCheckpoint: DagImageGenerationCheckpoint = {
        ...checkpoint,
        ...(outcome.status === "verification_required" ||
        outcome.status === "recovery_required"
          ? { browser: outcome.checkpoint }
          : {}),
      };
      await this.projectStore.markEpisodeImageGenerationWaiting(
        prepared.episodeId,
        shotId,
        shotInput.inputHashes,
        waitingCheckpoint,
        outcome.status,
      );
      this.emit("images.waiting_for_user", prepared.episodeId, prepared.sourceId);
      return "waiting";
    }
    if (
      browserCheckpoint?.phase !== "submitted" ||
      browserCheckpoint.submissionId !== outcome.submissionId
    ) {
      return this.failRunningShot(
        prepared,
        shotId,
        shotInput.inputHashes,
        new BrowserImageGeneratorProblem("browser.result_invalid", false),
      );
    }
    return this.persistCompletedOutcome(prepared, prompt, outcome);
  }

  private async persistCompletedOutcome(
    prepared: PreparedEpisodeCandidateGeneration,
    prompt: PromptManifestItem,
    outcome: Extract<BrowserImageGenerationOutcome, { status: "completed" }>,
  ): Promise<DriveResult> {
    const browser = this.assertAvailable();
    const persisted: CandidateImage[] = [];
    const seenOrdinals = new Set<CandidateImageOrdinal>();
    let localPersistenceFailed = false;
    for (const candidate of outcome.candidates) {
      try {
        if (seenOrdinals.has(candidate.ordinal)) {
          throw new ProductionProblem(
            "images.result_invalid",
            "Candidate Image ordinals must be unique.",
          );
        }
        seenOrdinals.add(candidate.ordinal);
        persisted.push(
          await this.projectStore.persistStagedCandidateImage({
            expectedProjectRevision: prepared.projectRevision,
            episodeId: prepared.episodeId,
            shotId: prompt.shotId,
            ordinal: candidate.ordinal,
            downloadedAt: new Date().toISOString(),
            staged: {
              ...candidate,
              mediaType: candidate.mediaType,
            },
          }),
        );
      } catch {
        localPersistenceFailed = true;
      } finally {
        await browser
          .releaseStagedCandidate(candidate.stagingToken)
          .catch(() => undefined);
      }
    }
    if (localPersistenceFailed) {
      return this.failRunningShot(
        prepared,
        prompt.shotId,
        authoritativeShotInput(prepared, prompt.shotId).inputHashes,
        new ProductionProblem(
          "candidate_image.persist_failed",
          "A downloaded Candidate Image could not be persisted.",
          { retryable: true },
        ),
      );
    }
    if (persisted.length === 0) {
      return this.failRunningShot(
        prepared,
        prompt.shotId,
        authoritativeShotInput(prepared, prompt.shotId).inputHashes,
        new BrowserImageGeneratorProblem("browser.generation_failed", true),
      );
    }
    const document = mergedCandidateManifest(
      prepared,
      prompt.shotId,
      persisted,
      outcome.failedOrdinals.length === 0
        ? undefined
        : (outcome.incompleteReason ?? "result_incomplete"),
    );
    const inputHashes = authoritativeShotInput(
      prepared,
      prompt.shotId,
    ).inputHashes;
    const promptAuthorityReady = await this.promptAuthorityReady(
      prepared.episodeId,
    );
    try {
      await this.projectStore.publishEpisodeCandidateManifest(
        document,
        prepared.projectRevision,
        async (stored, selection) => {
          const storedShot = stored.document.shots.find(
            ({ shotId }) => shotId === prompt.shotId,
          );
          if (storedShot === undefined || storedShot.candidates.length === 0) {
            throw new ProductionProblem(
              "images.state_invalid",
              "The Candidate Manifest did not retain the completed Shot.",
            );
          }
          if (!promptAuthorityReady) {
            await this.projectStore.markEpisodeImageGenerationRecoveredStale(
              prepared.episodeId,
              prompt.shotId,
              inputHashes,
            );
            return;
          }
          await this.projectStore.markEpisodeImageGenerationSucceeded(
            prepared.episodeId,
            prompt.shotId,
            inputHashes,
            storedShot.candidates.map(({ artifact }) => ({
              name: "candidate_image",
              artifactId: artifact.artifactId,
              sha256: artifact.sha256,
            })),
          );
          await this.projectStore.reconcileEpisodeImageSelectionNodes(
            prepared.episodeId,
            stored,
            selection,
          );
        },
      );
      this.emit("images.shot.completed", prepared.episodeId, prepared.sourceId);
      return "completed";
    } catch (error) {
      return this.failRunningShot(
        prepared,
        prompt.shotId,
        inputHashes,
        error,
      );
    }
  }

  private async failRunningShot(
    prepared: PreparedEpisodeCandidateGeneration,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
    error: unknown,
  ): Promise<"failed"> {
    const problem = mappedImageProblem(error);
    await this.projectStore.markEpisodeImageGenerationFailed(
      prepared.episodeId,
      shotId,
      inputHashes,
      problem,
    );
    this.emit("images.shot.failed", prepared.episodeId, prepared.sourceId);
    return "failed";
  }

  private async prepareAndReconcile(
    input: CandidateImageEpisodeInput,
  ): Promise<PreparedEpisodeCandidateGeneration> {
    const prepared = await this.projectStore.prepareEpisodeCandidateGeneration(
      input.episodeId,
      input.expectedProjectRevision,
      input.expectedPromptManifestRevision,
    );
    const candidateByShotId = new Map(
      (prepared.candidateManifest?.document.shots ?? []).map((shot) => [
        shot.shotId,
        shot,
      ]),
    );
    await this.projectStore.reconcileEpisodeImageGenerationNodes(
      prepared.episodeId,
      prepared.shotGenerationInputs.map(({ shotId, inputHashes }) => ({
        shotId,
        inputHashes,
        outputs: (candidateByShotId.get(shotId)?.candidates ?? []).map(
          ({ artifact }) => ({
            name: "candidate_image",
            artifactId: artifact.artifactId,
            sha256: artifact.sha256,
          }),
        ),
      })),
    );
    return prepared;
  }

  private async assertPromptAuthorityReady(episodeId: string): Promise<void> {
    if (!(await this.promptAuthorityReady(episodeId))) {
      throw new ProductionProblem(
        "candidate_manifest.prompt_required",
        "Complete the current Prompt Manifest before generating Candidate Images.",
      );
    }
  }

  private async promptAuthorityReady(episodeId: string): Promise<boolean> {
    const dag =
      await this.projectStore.inspectEpisodeStoryboardDagState(episodeId);
    return dag.promptCompilation?.status === "succeeded";
  }

  private promptRequiredSnapshot(
    episodeId: string,
  ): EpisodeCandidateImagesSnapshot {
    const open = this.projectStore.inspect();
    return {
      projectRevision: open.revision,
      projectImageModel: open.manifest.imageGeneration.model,
      projectImageStylePrefix: open.imageStylePrefix,
      episodeId,
      promptManifestRevision: null,
      candidateManifestRevision: null,
      selectionManifestRevision: null,
      status: "not_started",
      requestedCandidates: 4,
      totalShotCount: 0,
      completedShotCount: 0,
      shots: [],
      interaction: null,
    };
  }

  private assertAvailable(): BrowserImageGenerator {
    if (this.browser === undefined) {
      throw new ProductionProblem(
        "images.browser_unavailable",
        "No Browser Image Generator is available.",
        { retryable: true },
      );
    }
    return this.browser;
  }
}

function authoritativeShotInput(
  prepared: PreparedEpisodeCandidateGeneration,
  shotId: string,
) {
  const input = prepared.shotGenerationInputs.find(
    (candidate) => candidate.shotId === shotId,
  );
  if (input === undefined) {
    throw new ProductionProblem(
      "images.state_invalid",
      "Candidate Image inputs do not contain the requested Shot.",
    );
  }
  return input;
}

function promptFor(
  prepared: PreparedEpisodeCandidateGeneration,
  shotId: string,
): PromptManifestItem {
  const prompt = prepared.promptManifest.document.prompts.find(
    (candidate) => candidate.shotId === shotId,
  );
  if (prompt === undefined) {
    throw new ProductionProblem(
      "images.state_invalid",
      "The Prompt Manifest does not contain the requested Shot.",
    );
  }
  return prompt;
}

function baseCheckpoint(
  prepared: PreparedEpisodeCandidateGeneration,
  shotId: string,
): DagImageGenerationCheckpoint {
  return {
    schemaVersion: 1,
    baselineProjectRevision: prepared.projectRevision,
    promptManifestRevision: prepared.promptManifest.document.revision,
    promptManifestSha256: prepared.promptManifest.sha256,
    shotId,
    generationInputSha256: authoritativeShotInput(prepared, shotId).inputHashes
      .generation_input_sha256,
  };
}

function imageCheckpoint(node: DagStateNode): DagImageGenerationCheckpoint {
  const checkpoint = node.checkpoint as DagImageGenerationCheckpoint | undefined;
  if (checkpoint === undefined) {
    throw new ProductionProblem(
      "images.state_invalid",
      "The waiting Candidate Image Shot has no checkpoint.",
    );
  }
  return structuredClone(checkpoint);
}

function hasPersistedProviderWork(node: DagStateNode): boolean {
  const checkpoint = node.checkpoint as DagImageGenerationCheckpoint | undefined;
  return checkpoint?.browser !== undefined;
}

function isContinuableFailedImageNode(node: DagStateNode): boolean {
  return (
    node.status === "failed" &&
    node.problem?.retryable === true &&
    (hasPersistedProviderWork(node) || node.attempts < node.maxAttempts)
  );
}

function projectedImageProblem(
  node: DagStateNode | undefined,
): CandidateImageShotProjection["problem"] {
  if (node?.problem === undefined) return null;
  if (node.attempts >= node.maxAttempts && !hasPersistedProviderWork(node)) {
    return { code: "images.regeneration_required", retryable: false };
  }
  return { code: node.problem.code, retryable: node.problem.retryable };
}

function browserRequest(
  prepared: PreparedEpisodeCandidateGeneration,
  prompt: PromptManifestItem,
  inputHashes: DagImageGenerationInputHashes,
): BrowserImageGenerationRequest {
  const continuityReference =
    prepared.continuityReferenceArtifactsByShotId[prompt.shotId];
  if (
    prompt.continuityReferenceShotId !== undefined &&
    continuityReference === undefined
  ) {
    throw new ProductionProblem(
      "images.reference_invalid",
      "The previous Shot image is not available for this continuous scene.",
    );
  }
  return {
    projectIdentity: prepared.projectIdentity,
    referenceArtifacts: [
      ...prompt.localReferenceIds.map((id) => {
      const reference = prepared.referenceArtifactsById[id];
      if (reference === undefined) {
        throw new ProductionProblem(
          "images.reference_invalid",
          "A Candidate Image reference is no longer available.",
        );
      }
      return {
        artifactId: reference.artifactId,
        relativePath: reference.relativePath,
        sha256: reference.sha256,
        bytes: reference.bytes,
        mediaType: reference.mediaType,
      };
      }),
      ...(continuityReference === undefined
        ? []
        : [
            {
              artifactId: continuityReference.artifactId,
              relativePath: continuityReference.relativePath,
              sha256: continuityReference.sha256,
              bytes: continuityReference.bytes,
              mediaType: continuityReference.mediaType,
            },
          ]),
    ],
    shotId: prompt.shotId,
    generationInputSha256: inputHashes.generation_input_sha256,
    model: prompt.imageModel,
    quality: prompt.quality,
    sourceRatio: prompt.sourceRatio,
    prompt: prompt.prompt,
    negativePrompt: "",
    requestedCandidates: 4,
  };
}

function mergedCandidateManifest(
  prepared: PreparedEpisodeCandidateGeneration,
  completedShotId: string,
  additions: readonly CandidateImage[],
  incompleteReason: CandidateImageIncompleteReason | undefined,
): CandidateManifestDocument {
  const existingByShotId = new Map(
    (prepared.candidateManifest?.document.shots ?? []).map((shot) => [
      shot.shotId,
      shot,
    ]),
  );
  return {
    schemaVersion: 1,
    projectId: prepared.projectId,
    sourceId: prepared.sourceId,
    episodeId: prepared.episodeId,
    revision: (prepared.candidateManifest?.document.revision ?? 0) + 1,
    promptManifestRevision: prepared.promptManifest.document.revision,
    promptManifestSha256: prepared.promptManifest.sha256,
    imageGenerationConfigurationSha256:
      prepared.imageGenerationConfigurationSha256,
    shots: prepared.shotGenerationInputs.map(({ shotId, inputHashes }) => {
      const existingShot = existingByShotId.get(shotId);
      const existing = existingShot?.candidates ?? [];
      const byOrdinal = new Map(
        existing.map((candidate) => [candidate.ordinal, candidate]),
      );
      if (shotId === completedShotId) {
        for (const candidate of additions) {
          byOrdinal.set(candidate.ordinal, candidate);
        }
      }
      const candidates = [...byOrdinal.values()].sort(
        (left, right) => left.ordinal - right.ordinal,
      );
      const reason =
        shotId === completedShotId
          ? candidates.length === 4
            ? undefined
            : incompleteReason
          : existingShot?.incompleteReason;
      return {
        shotId,
        generationInputSha256: inputHashes.generation_input_sha256,
        candidates,
        ...(reason === undefined ? {} : { incompleteReason: reason }),
      };
    }),
  };
}

function incompleteImageProblem(
  reason: CandidateImageIncompleteReason,
): NonNullable<CandidateImageShotProjection["problem"]> {
  switch (reason) {
    case "provider_busy":
      return { code: "images.provider_busy", retryable: true };
    case "candidate_download_failed":
      return { code: "images.download_failed", retryable: true };
    case "result_incomplete":
      return { code: "images.result_incomplete", retryable: true };
  }
}

function shotProjectionStatus(
  node: DagStateNode,
  candidateCount: number,
): CandidateImageShotProjection["status"] {
  switch (node.status) {
    case "ready":
    case "pending":
      return "not_started";
    case "running":
      return "running";
    case "waiting_for_user":
      return "waiting_for_user";
    case "succeeded":
      return candidateCount === 4 ? "ready" : "partial";
    case "failed":
      return "failed";
    case "stale":
    case "cancelled":
    case "skipped":
      return "stale";
  }
}

function projectedShotStatus(
  node: DagStateNode | undefined,
  candidateCount: number,
): CandidateImageShotProjection["status"] {
  if (
    candidateCount > 0 &&
    (node === undefined ||
      node.status === "ready" ||
      node.status === "pending" ||
      node.status === "stale" ||
      node.status === "cancelled" ||
      node.status === "skipped")
  ) {
    return candidateCount === candidateOrdinals.length ? "ready" : "partial";
  }
  return node === undefined
    ? "not_started"
    : shotProjectionStatus(node, candidateCount);
}

function episodeProjectionStatus(
  shots: readonly CandidateImageShotProjection[],
): EpisodeCandidateImagesSnapshot["status"] {
  if (shots.length === 0) return "not_started";
  if (shots.some(({ status }) => status === "waiting_for_user")) {
    return "waiting_for_user";
  }
  if (shots.some(({ status }) => status === "running")) return "running";
  const completed = shots.filter(
    ({ status }) => status === "ready" || status === "partial",
  ).length;
  if (shots.some(({ status }) => status === "failed")) {
    return completed > 0 ? "partial" : "failed";
  }
  if (shots.some(({ status }) => status === "stale")) return "stale";
  if (completed === shots.length) {
    return shots.every(({ status }) => status === "ready")
      ? "ready"
      : "partial";
  }
  return completed > 0 ? "partial" : "not_started";
}

function interactionReason(
  shot: EpisodeImageGenerationDagState["shots"][number],
): "login_required" | "verification_required" | "recovery_required" {
  const form = shot.pendingInteraction?.formSchema;
  const properties = isRecord(form) && isRecord(form.properties)
    ? form.properties
    : null;
  const reason = properties !== null && isRecord(properties.reason)
    ? properties.reason.const
    : undefined;
  return reason === "verification_required" || reason === "recovery_required"
    ? reason
    : "login_required";
}

function validBrowserCheckpointAdvance(
  current: BrowserImageGenerationCheckpoint | undefined,
  outcome: Extract<
    BrowserImageGenerationOutcome,
    { status: "submitting" | "submitted" | "resynchronized" }
  >,
): boolean {
  if (outcome.status === "submitting") {
    return current === undefined && outcome.checkpoint.phase === "submitting";
  }
  if (outcome.status === "resynchronized") {
    return (
      current?.phase === "submitted" &&
      outcome.checkpoint.phase === "submitted" &&
      current.adapterVersion === outcome.checkpoint.adapterVersion &&
      current.shotId === outcome.checkpoint.shotId &&
      current.generationInputSha256 ===
        outcome.checkpoint.generationInputSha256 &&
      current.submissionId !== outcome.checkpoint.submissionId
    );
  }
  return (
    current?.phase === "submitting" &&
    outcome.checkpoint.phase === "submitted" &&
    current.adapterVersion === outcome.checkpoint.adapterVersion &&
    current.shotId === outcome.checkpoint.shotId &&
    current.generationInputSha256 ===
      outcome.checkpoint.generationInputSha256
  );
}

function validVerificationCheckpoint(
  current: BrowserImageGenerationCheckpoint | undefined,
  waiting: BrowserImageGenerationCheckpoint,
): boolean {
  return current === undefined
    ? waiting.phase === "submitting"
    : sameBrowserCheckpoint(current, waiting);
}

function sameBrowserCheckpoint(
  left: BrowserImageGenerationCheckpoint,
  right: BrowserImageGenerationCheckpoint,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function mappedImageProblem(error: unknown): DagStateProblem {
  if (error instanceof BrowserImageGeneratorProblem) {
    switch (error.code) {
      case "browser.resource_limit":
        return imageProblem("images.resource_limit", error.retryable);
      case "browser.provider_busy":
        return imageProblem("images.provider_busy", error.retryable);
      case "browser.page_unavailable":
        return imageProblem("images.page_changed", error.retryable);
      case "browser.result_invalid":
        return imageProblem("images.result_incomplete", error.retryable);
      case "browser.aborted":
        return imageProblem("images.interrupted", true);
      case "browser.profile_invalid":
      case "browser.chrome_unavailable":
      case "browser.reference_invalid":
      case "browser.operation_in_progress":
        return imageProblem("images.generation_failed", error.retryable);
      case "browser.generation_failed":
        if (error.recoveryStage === "candidate_download") {
          return imageProblem("images.download_failed", error.retryable);
        }
        if (
          error.recoveryStage === "candidate_collection" ||
          error.recoveryStage === "candidate_attribute"
        ) {
          return imageProblem("images.result_incomplete", error.retryable);
        }
        if (error.recoveryStage === "completion_detection") {
          return imageProblem("images.result_timeout", error.retryable);
        }
        if (error.recoveryStage === "workspace_lookup") {
          return imageProblem("images.task_not_found", error.retryable);
        }
        return imageProblem("images.generation_failed", error.retryable);
    }
  }
  if (
    error instanceof ProductionProblem &&
    error.code.startsWith("candidate_image.")
  ) {
    return imageProblem("images.download_failed", error.retryable ?? true);
  }
  return imageProblem("images.generation_failed", true);
}

function imageProblem(code: string, retryable: boolean): DagStateProblem {
  const messageKey =
    code === "images.download_failed"
      ? "images.problem.downloadFailed.body"
      : code === "images.provider_busy"
        ? "images.problem.providerBusy.body"
        : code === "images.result_incomplete"
          ? "images.problem.resultIncomplete.body"
          : code === "images.result_timeout"
            ? "images.problem.resultTimeout.body"
            : code === "images.task_not_found"
              ? "images.problem.taskNotFound.body"
      : code === "images.page_changed"
        ? "images.problem.pageChanged.body"
        : code === "images.resource_limit"
          ? "images.problem.resourceLimit.body"
          : code === "images.interrupted"
            ? "images.problem.interrupted.body"
            : code === "images.retry_limit"
              ? "images.problem.retryLimit.body"
              : "images.problem.generationFailed.body";
  return { code, messageKey, severity: "error", retryable };
}

function browserOpenProblemMessage(code: string): string {
  switch (code) {
    case "images.page_changed":
      return "即梦页面暂时无法打开，请在 Chrome 中检查页面后重试。";
    case "images.interrupted":
      return "图像生成浏览器的打开操作已中断，请重试。";
    case "images.resource_limit":
      return "即梦页面返回的内容超出处理限制，请在 Chrome 中检查后重试。";
    default:
      return "无法打开图像生成浏览器，请确认 Chrome 可用后重试。";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

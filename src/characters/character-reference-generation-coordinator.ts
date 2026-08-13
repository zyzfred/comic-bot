import { createHash } from "node:crypto";

import {
  BrowserImageGeneratorProblem,
  type BrowserImageCandidateDownload,
  type BrowserImageGenerationCheckpoint,
  type BrowserImageGenerationOutcome,
  type BrowserImageGenerationRequest,
  type BrowserImageGenerator,
  type BrowserImageRecoveryStage,
} from "../images/browser-image-generator";
import type { ProjectStore } from "../project-store/project-store";
import {
  characterReferenceGenerationNegativePrompt,
  characterReferenceGenerationPrompt,
  type CharacterDesign,
  type CharacterDesignCatalogDocument,
} from "../shared/character-design-contract";
import {
  characterReferenceGenerationShotId,
  type CharacterReferenceGenerationCheckpoint,
  type CharacterReferenceGenerationDocument,
  type CharacterReferenceImageModel,
  type CharacterReferenceGenerationInteraction,
  type CharacterReferenceGenerationProblem,
  type CharacterReferenceGenerationProjection,
} from "../shared/character-reference-generation-contract";
import { isKnownPreSubmissionCharacterReferenceProblem } from "../shared/character-reference-generation-problem";
import { ProductionProblem } from "../engine/production-engine";
import {
  EmptyCharacterDesignInvalidationAdapter,
  type CharacterDesignInvalidationAdapter,
} from "./character-design-invalidation-adapter";

export interface GenerateCharacterReferenceInput {
  sourceId: string;
  characterDesignId: string;
  expectedProjectRevision: string;
  expectedCatalogRevision: number;
}

export class CharacterReferenceGenerationCoordinator {
  constructor(
    private readonly projectStore: ProjectStore,
    private readonly browser: BrowserImageGenerator | undefined,
    private readonly invalidationAdapter: CharacterDesignInvalidationAdapter = new EmptyCharacterDesignInvalidationAdapter(),
    private readonly emit: (type: string, sourceId: string) => void = () => {},
  ) {}

  async inspect(
    sourceId: string,
    catalog?: CharacterDesignCatalogDocument | null,
  ): Promise<CharacterReferenceGenerationProjection[]> {
    const model = this.projectStore.inspect().manifest.imageGeneration
      .model as CharacterReferenceImageModel;
    const current =
      catalog ?? (await this.projectStore.readCharacterDesignCatalog(sourceId));
    if (current === null) return [];
    const projections: CharacterReferenceGenerationProjection[] = [];
    for (const design of current.characterDesigns) {
      const prepared = preparedReference(sourceId, design, model);
      const history =
        await this.projectStore.readCharacterReferenceGenerationHistory({
          sourceId,
          characterDesignId: design.id,
        });
      const matching = history.find(
        ({ generationInputSha256 }) =>
          generationInputSha256 === prepared.generationInputSha256,
      );
      const stored =
        (matching !== undefined && isUnresolvedGeneration(matching)
          ? matching
          : history.find(isUnresolvedGeneration)) ?? matching;
      if (stored === undefined) {
        projections.push(notStartedGeneration(prepared, design));
        continue;
      }
      projections.push(
        projectGeneration(
          stored,
          prepared,
          design,
          stored.generationInputSha256 === prepared.generationInputSha256,
        ),
      );
    }
    return projections;
  }

  async generate(input: GenerateCharacterReferenceInput): Promise<void> {
    const browser = this.assertAvailable();
    const prepared = await this.prepare(input);
    const history =
      await this.projectStore.readCharacterReferenceGenerationHistory({
        sourceId: prepared.sourceId,
        characterDesignId: prepared.design.id,
      });
    if (history.some(isUnresolvedGeneration)) {
      throw new ProductionProblem(
        "character_reference.recovery_pending",
        "Resolve the existing Character Reference browser task before submitting a new prompt.",
        { retryable: false },
      );
    }
    const matching = history.find(
      ({ generationInputSha256 }) =>
        generationInputSha256 === prepared.generationInputSha256,
    );
    if (
      matching !== undefined &&
      !isPreSubmissionFailure(matching)
    ) {
      throw new ProductionProblem(
        "character_reference.already_started",
        "This Character Reference already has a recorded generation state.",
        { retryable: false },
      );
    }
    const running = newGenerationDocument(prepared);
    await this.projectStore.writeCharacterReferenceGeneration(running);
    try {
      const session = await browser.open();
      if (session.status !== "ready") {
        await this.waitForUser(running, session.status);
        return;
      }
      await this.drive(prepared, running);
    } catch (error) {
      await this.recoverOrFail(running, error);
    }
  }

  async continue(input: GenerateCharacterReferenceInput): Promise<void> {
    const browser = this.assertAvailable();
    const prepared = await this.prepare(input, false);
    const history =
      await this.projectStore.readCharacterReferenceGenerationHistory({
        sourceId: prepared.sourceId,
        characterDesignId: prepared.design.id,
      });
    const current = history.find(
      ({ generationInputSha256 }) =>
        generationInputSha256 === prepared.generationInputSha256,
    );
    const unresolved = history.find(isUnresolvedGeneration);
    if (
      unresolved !== undefined &&
      unresolved.generationInputSha256 !== prepared.generationInputSha256
    ) {
      throw new ProductionProblem(
        "character_reference.recovery_input_changed",
        "Restore the prompt bound to the existing Character Reference browser task before checking it.",
        { retryable: false },
      );
    }
    if (current?.status !== "waiting_for_user") {
      throw new ProductionProblem(
        "character_reference.takeover_not_required",
        "Character Reference generation is not waiting for browser action.",
        { retryable: false },
      );
    }
    if (
      current.checkpoint === undefined &&
      prepared.design.approvalStatus !== "approved"
    ) {
      throw new ProductionProblem(
        "character_reference.approval_required",
        "Confirm the Character Design before submitting its Local Reference.",
        { retryable: false },
      );
    }
    try {
      if (current.interaction === "recovery_required") {
        const running = resumeRunningGeneration(current);
        await this.projectStore.writeCharacterReferenceGeneration(running);
        await this.drive(prepared, running);
        return;
      }
      const session = await browser.acknowledgeHumanTakeover();
      if (session.status !== "ready") {
        await this.waitForUser(current, session.status);
        return;
      }
      const running = resumeRunningGeneration(current);
      await this.projectStore.writeCharacterReferenceGeneration(running);
      await this.drive(prepared, running);
    } catch (error) {
      await this.recoverOrFail(current, error);
    }
  }

  /**
   * Ends a user-acknowledged recovery state without touching JiMeng. The
   * checkpoint stays in the portable history so a later inspection can never
   * mistake this for a task that was never prepared.
   */
  async abandon(input: GenerateCharacterReferenceInput): Promise<void> {
    const prepared = await this.prepare(input, false);
    const history =
      await this.projectStore.readCharacterReferenceGenerationHistory({
        sourceId: prepared.sourceId,
        characterDesignId: prepared.design.id,
      });
    const current = history.find(
      ({ generationInputSha256 }) =>
        generationInputSha256 === prepared.generationInputSha256,
    );
    const unresolved = history.find(isUnresolvedGeneration);
    if (
      unresolved !== undefined &&
      unresolved.generationInputSha256 !== prepared.generationInputSha256
    ) {
      throw new ProductionProblem(
        "character_reference.recovery_input_changed",
        "Restore the prompt bound to the existing Character Reference browser task before ending it.",
        { retryable: false },
      );
    }
    if (
      current?.status !== "waiting_for_user" ||
      current.interaction !== "recovery_required"
    ) {
      throw new ProductionProblem(
        "character_reference.takeover_not_required",
        "Character Reference generation is not waiting for recovery.",
        { retryable: false },
      );
    }
    const failed: CharacterReferenceGenerationDocument = {
      ...current,
      status: "failed",
      finishedAt: new Date().toISOString(),
      problem: {
        code: "character_reference.interrupted",
        retryable: false,
      },
    };
    delete failed.interaction;
    delete failed.recoveryStage;
    delete failed.generatedReferenceIds;
    await this.projectStore.writeCharacterReferenceGeneration(failed);
    this.emit("character_reference.abandoned", prepared.sourceId);
  }

  async resume(): Promise<void> {
    const project = this.projectStore.inspect();
    for (const source of project.manifest.sources) {
      let catalog: CharacterDesignCatalogDocument | null;
      try {
        catalog = await this.projectStore.readCharacterDesignCatalog(source.id);
      } catch (error) {
        if (
          error instanceof ProductionProblem &&
          error.code === "character_designs.invalid"
        ) {
          // Resume is best-effort work. A pre-existing catalog problem belongs
          // to the Character Design workspace and must not prevent opening a
          // Project that has no recoverable reference task.
          continue;
        }
        throw error;
      }
      if (catalog === null) continue;
      for (const design of catalog.characterDesigns) {
        const history =
          await this.projectStore.readCharacterReferenceGenerationHistory({
            sourceId: source.id,
            characterDesignId: design.id,
          });
        for (const current of history) {
          if (current.status === "running") {
            await this.waitForUser(current, "recovery_required");
          }
        }
      }
    }
  }

  async stop(): Promise<void> {
    await this.browser?.close();
  }

  private async prepare(
    input: GenerateCharacterReferenceInput,
    requireApproval: boolean = true,
  ): Promise<PreparedCharacterReference> {
    const project = this.projectStore.inspect();
    if (project.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before Character Reference generation.",
      );
    }
    const catalog = await this.projectStore.readCharacterDesignCatalog(
      input.sourceId,
    );
    if (
      catalog === null ||
      catalog.revision !== input.expectedCatalogRevision
    ) {
      throw new ProductionProblem(
        "character_designs.revision_stale",
        "Character Designs changed before Character Reference generation.",
      );
    }
    const design = catalog.characterDesigns.find(
      ({ id }) => id === input.characterDesignId,
    );
    if (design === undefined) {
      throw new ProductionProblem(
        "character_reference.design_not_found",
        "The selected Character Design is unavailable.",
        { retryable: false },
      );
    }
    if (requireApproval && design.approvalStatus !== "approved") {
      throw new ProductionProblem(
        "character_reference.approval_required",
        "Confirm the Character Design before generating its Local Reference.",
        { retryable: false },
      );
    }
    const projectIdentity = await this.projectStore.inspectRuntimeIdentity();
    return {
      sourceId: input.sourceId,
      expectedProjectRevision: input.expectedProjectRevision,
      expectedCatalogRevision: input.expectedCatalogRevision,
      design,
      projectIdentity,
      ...preparedReference(
        input.sourceId,
        design,
        project.manifest.imageGeneration.model as CharacterReferenceImageModel,
      ),
    };
  }

  private async drive(
    prepared: PreparedCharacterReference,
    current: CharacterReferenceGenerationDocument,
  ): Promise<void> {
    try {
      await this.driveUnchecked(prepared, current);
    } catch (error) {
      await this.recoverOrFail(current, error);
    }
  }

  private async driveUnchecked(
    prepared: PreparedCharacterReference,
    current: CharacterReferenceGenerationDocument,
  ): Promise<void> {
    const browser = this.assertAvailable();
    let outcome: BrowserImageGenerationOutcome;
    try {
      outcome = await browser.generate(
        browserRequest(prepared),
        current.checkpoint,
      );
    } catch (error) {
      await this.recoverOrFail(current, error);
      return;
    }
    if (
      outcome.status === "submitting" ||
      outcome.status === "submitted" ||
      outcome.status === "resynchronized"
    ) {
      if (!validCheckpointAdvance(current.checkpoint, outcome)) {
        await this.recoverOrFail(
          current,
          new BrowserImageGeneratorProblem("browser.result_invalid", false),
        );
        return;
      }
      const next: CharacterReferenceGenerationDocument = {
        ...current,
        status: "running",
        checkpoint: structuredClone(outcome.checkpoint),
      };
      delete next.interaction;
      delete next.recoveryStage;
      await this.projectStore.writeCharacterReferenceGeneration(next);
      await this.drive(prepared, next);
      return;
    }
    if (outcome.status !== "completed") {
      if (
        (outcome.status === "verification_required" &&
          !validVerificationCheckpoint(
            current.checkpoint,
            outcome.checkpoint,
          )) ||
        (outcome.status === "recovery_required" &&
          (current.checkpoint?.phase !== "submitting" ||
            !sameCheckpoint(current.checkpoint, outcome.checkpoint)))
      ) {
        await this.recoverOrFail(
          current,
          new BrowserImageGeneratorProblem("browser.result_invalid", false),
        );
        return;
      }
      await this.waitForUser(
        "checkpoint" in outcome
          ? {
              ...current,
              checkpoint: structuredClone(outcome.checkpoint),
            }
          : current,
        outcome.status,
      );
      return;
    }
    if (
      current.checkpoint?.phase !== "submitted" ||
      current.checkpoint.submissionId !== outcome.submissionId
    ) {
      await this.recoverOrFail(
        current,
        new BrowserImageGeneratorProblem("browser.result_invalid", false),
      );
      return;
    }
    const candidates = [...outcome.candidates].sort(
      (left, right) => left.ordinal - right.ordinal,
    );
    if (candidates.length === 0) {
      await this.fail(
        current,
        new BrowserImageGeneratorProblem("browser.generation_failed", true),
      );
      return;
    }
    try {
      const generatedReferenceIds = await this.persistCompletedCandidates(
        prepared,
        candidates,
      );
      const succeeded: CharacterReferenceGenerationDocument = {
        ...current,
        status: "succeeded",
        finishedAt: new Date().toISOString(),
        generatedReferenceIds,
      };
      delete succeeded.checkpoint;
      delete succeeded.interaction;
      delete succeeded.recoveryStage;
      delete succeeded.problem;
      await this.projectStore.writeCharacterReferenceGeneration(succeeded);
      this.emit("character_reference.completed", prepared.sourceId);
    } catch (error) {
      await this.recoverOrFail(
        current,
        new BrowserImageGeneratorProblem("browser.result_invalid", true, {
          cause: error,
          recoveryStage: "project_persistence",
        }),
      );
    } finally {
      await Promise.allSettled(
        candidates.map(({ stagingToken }) =>
          browser.releaseStagedCandidate(stagingToken),
        ),
      );
    }
  }

  private async persistCompletedCandidates(
    prepared: PreparedCharacterReference,
    candidates: readonly BrowserImageCandidateDownload[],
  ): Promise<string[]> {
    const dependencies = await this.invalidationAdapter.dependencies(
      prepared.sourceId,
    );
    let expectedProjectRevision = prepared.expectedProjectRevision;
    let expectedCatalogRevision = prepared.expectedCatalogRevision;
    let invalidationApplied = false;
    const generatedReferenceIds = new Set<string>();
    for (const candidate of candidates) {
      const result = await this.projectStore.importCharacterReference(
        {
          sourceId: prepared.sourceId,
          characterDesignId: prepared.design.id,
          sourcePath: candidate.stagingPath,
          expectedStaged: {
            byteLength: candidate.byteLength,
            sha256: candidate.sha256,
            mediaType: candidate.mediaType,
          },
          expectedProjectRevision,
          expectedCatalogRevision,
        },
        dependencies,
        async (impact) => {
          if (
            !invalidationApplied &&
            (impact.promptIds.length > 0 ||
              impact.imageJobIds.length > 0 ||
              impact.candidateSelectionIds.length > 0 ||
              impact.renderIds.length > 0)
          ) {
            invalidationApplied = true;
            await this.invalidationAdapter.invalidate(impact);
          }
        },
      );
      const storedReference = result.catalog.characterDesigns
        .find(({ id }) => id === prepared.design.id)
        ?.localReferences.find(({ sha256 }) => sha256 === candidate.sha256);
      if (storedReference === undefined) {
        throw new ProductionProblem(
          "character_reference.persist_failed",
          "The generated Character Reference was not retained by the Project.",
        );
      }
      generatedReferenceIds.add(storedReference.id);
      expectedProjectRevision = this.projectStore.inspect().revision;
      expectedCatalogRevision = result.catalog.revision;
    }
    return [...generatedReferenceIds];
  }

  private async waitForUser(
    current: CharacterReferenceGenerationDocument,
    reason: CharacterReferenceGenerationInteraction,
    recoveryStage?: BrowserImageRecoveryStage,
  ): Promise<void> {
    const waiting: CharacterReferenceGenerationDocument = {
      ...current,
      status: "waiting_for_user",
      interaction: reason,
    };
    if (reason === "recovery_required") {
      waiting.recoveryStage =
        recoveryStage ?? current.recoveryStage ?? "unknown";
    } else {
      delete waiting.recoveryStage;
    }
    delete waiting.finishedAt;
    delete waiting.problem;
    await this.projectStore.writeCharacterReferenceGeneration(waiting);
    this.emit("character_reference.waiting_for_user", current.sourceId);
  }

  private async recoverOrFail(
    current: CharacterReferenceGenerationDocument,
    error: unknown,
  ): Promise<void> {
    if (
      current.checkpoint !== undefined ||
      (error instanceof BrowserImageGeneratorProblem &&
        error.code === "browser.operation_in_progress")
    ) {
      if (error instanceof BrowserImageGeneratorProblem) {
        await this.waitForUser(
          current,
          "recovery_required",
          error.recoveryStage,
        );
      } else {
        await this.waitForUser(current, "recovery_required", "unknown");
      }
      return;
    }
    await this.fail(current, error);
  }

  private async fail(
    current: CharacterReferenceGenerationDocument,
    error: unknown,
  ): Promise<void> {
    const problem = mappedProblem(error);
    const failed: CharacterReferenceGenerationDocument = {
      ...current,
      status: "failed",
      finishedAt: new Date().toISOString(),
      problem,
    };
    delete failed.interaction;
    delete failed.recoveryStage;
    await this.projectStore.writeCharacterReferenceGeneration(failed);
    this.emit("character_reference.failed", current.sourceId);
  }

  private assertAvailable(): BrowserImageGenerator {
    if (this.browser === undefined) {
      throw new ProductionProblem(
        "character_reference.browser_unavailable",
        "No Character Reference browser generator is available.",
        { retryable: true },
      );
    }
    return this.browser;
  }
}

interface PreparedCharacterReference {
  sourceId: string;
  expectedProjectRevision: string;
  expectedCatalogRevision: number;
  design: CharacterDesign;
  projectIdentity: Awaited<ReturnType<ProjectStore["inspectRuntimeIdentity"]>>;
  prompt: string;
  negativePrompt: string;
  generationInputSha256: string;
  model: CharacterReferenceImageModel;
}

function preparedReference(
  sourceId: string,
  design: CharacterDesign,
  model: CharacterReferenceImageModel,
): Pick<
  PreparedCharacterReference,
  "model" | "prompt" | "negativePrompt" | "generationInputSha256"
> {
  const prompt = characterReferenceGenerationPrompt(design);
  const negativePrompt = characterReferenceGenerationNegativePrompt(design);
  const generationInputSha256 = createHash("sha256")
    .update(
      JSON.stringify({
        version: "character-reference-generation/v1",
        sourceId,
        characterDesignId: design.id,
        model,
        quality: "2k",
        sourceRatio: "9:16",
        requestedCandidates: 4,
        prompt,
        negativePrompt,
      }),
    )
    .digest("hex");
  return { model, prompt, negativePrompt, generationInputSha256 };
}

function newGenerationDocument(
  prepared: PreparedCharacterReference,
): CharacterReferenceGenerationDocument {
  return {
    schemaVersion: 1,
    sourceId: prepared.sourceId,
    characterDesignId: prepared.design.id,
    generationInputSha256: prepared.generationInputSha256,
    model: prepared.model,
    status: "running",
    attempts: 1,
    startedAt: new Date().toISOString(),
  };
}

function browserRequest(
  prepared: PreparedCharacterReference,
): BrowserImageGenerationRequest {
  return {
    projectIdentity: {
      projectId: prepared.projectIdentity.projectId,
      device: prepared.projectIdentity.device,
      inode: prepared.projectIdentity.inode,
    },
    referenceArtifacts: [],
    shotId: characterReferenceGenerationShotId(prepared.design.id),
    generationInputSha256: prepared.generationInputSha256,
    model: prepared.model,
    quality: "2k",
    sourceRatio: "9:16",
    prompt: prepared.prompt,
    negativePrompt: prepared.negativePrompt,
    requestedCandidates: 4,
  };
}

function projectGeneration(
  document: CharacterReferenceGenerationDocument,
  prepared: Pick<PreparedCharacterReference, "prompt" | "negativePrompt">,
  design: CharacterDesign,
  inputMatchesCurrent: boolean,
): CharacterReferenceGenerationProjection {
  return {
    characterDesignId: document.characterDesignId,
    model: document.model,
    inputMatchesCurrent,
    status: document.status,
    prompt: prepared.prompt,
    negativePrompt: prepared.negativePrompt,
    attempts: document.attempts,
    generatedReferenceCount:
      document.generatedReferenceIds?.filter((id) =>
        design.localReferences.some(
          ({ id: referenceId }) => referenceId === id,
        ),
      ).length ?? 0,
    interaction: document.interaction ?? null,
    recoveryStage: document.recoveryStage ?? null,
    problem: document.problem ?? null,
  };
}

function notStartedGeneration(
  prepared: Pick<
    PreparedCharacterReference,
    "model" | "negativePrompt" | "prompt"
  >,
  design: CharacterDesign,
): CharacterReferenceGenerationProjection {
  return {
    characterDesignId: design.id,
    model: prepared.model,
    inputMatchesCurrent: true,
    status: "not_started",
    prompt: prepared.prompt,
    negativePrompt: prepared.negativePrompt,
    attempts: 0,
    generatedReferenceCount: 0,
    interaction: null,
    recoveryStage: null,
    problem: null,
  };
}

function isUnresolvedGeneration(
  document: CharacterReferenceGenerationDocument,
): boolean {
  return (
    document.status === "running" || document.status === "waiting_for_user"
  );
}

/**
 * Only fixed categories proven to happen before the durable pre-click
 * checkpoint may be retried explicitly. Any failure with a checkpoint stays
 * recovery-only to preserve exact-once behavior around JiMeng's paid click.
 */
function isPreSubmissionFailure(
  document: CharacterReferenceGenerationDocument,
): boolean {
  return (
    document.status === "failed" &&
    document.checkpoint === undefined &&
    isKnownPreSubmissionCharacterReferenceProblem(document.problem?.code)
  );
}

function resumeRunningGeneration(
  current: CharacterReferenceGenerationDocument,
): CharacterReferenceGenerationDocument {
  const running: CharacterReferenceGenerationDocument = {
    ...current,
    status: "running",
  };
  delete running.finishedAt;
  delete running.interaction;
  delete running.recoveryStage;
  delete running.problem;
  delete running.generatedReferenceIds;
  return running;
}

function validCheckpointAdvance(
  current: CharacterReferenceGenerationCheckpoint | undefined,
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
    current.generationInputSha256 === outcome.checkpoint.generationInputSha256
  );
}

function validVerificationCheckpoint(
  current: CharacterReferenceGenerationCheckpoint | undefined,
  next: BrowserImageGenerationCheckpoint,
): boolean {
  return (
    current === undefined ||
    (current.phase === next.phase &&
      current.adapterVersion === next.adapterVersion &&
      current.shotId === next.shotId &&
      current.generationInputSha256 === next.generationInputSha256 &&
      sameCheckpoint(current, next))
  );
}

function sameCheckpoint(
  left: CharacterReferenceGenerationCheckpoint,
  right: BrowserImageGenerationCheckpoint,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function mappedProblem(error: unknown): CharacterReferenceGenerationProblem {
  if (error instanceof ProductionProblem) {
    if (error.code === "character_reference.persist_failed") {
      return { code: "character_reference.persist_failed", retryable: false };
    }
    if (error.code === "character_reference.interrupted") {
      return { code: "character_reference.interrupted", retryable: false };
    }
  }
  if (error instanceof BrowserImageGeneratorProblem) {
    if (error.code === "browser.history_limit") {
      return {
        code: "character_reference.browser_history_limit",
        retryable: false,
      };
    }
    if (error.code === "browser.page_state_invalid") {
      return {
        code: "character_reference.browser_page_state_invalid",
        retryable: false,
      };
    }
    if (error.code === "browser.request_invalid") {
      return {
        code: "character_reference.browser_request_invalid",
        retryable: false,
      };
    }
    if (error.code === "browser.response_invalid") {
      return {
        code: "character_reference.browser_response_invalid",
        retryable: false,
      };
    }
    if (error.code === "browser.result_invalid") {
      return { code: "character_reference.result_invalid", retryable: false };
    }
    if (error.code === "browser.chrome_unavailable") {
      return {
        code: "character_reference.browser_unavailable",
        retryable: error.retryable,
      };
    }
  }
  return {
    code: "character_reference.generation_failed",
    retryable: error instanceof BrowserImageGeneratorProblem && error.retryable,
  };
}

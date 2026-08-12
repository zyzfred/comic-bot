import { createHash, randomUUID } from "node:crypto";

import type {
  BatchAgentRunResult,
  BatchAgentRunRequest,
  BatchAgentRunner,
  BatchAgentRuntimeIdentity,
} from "../agents/batch-agent-runner";
import {
  buildBatchAgentPrompt,
  serializeBatchAgentTask,
} from "../agents/batch-agent-task";
import type {
  CommandReceipt,
  EventScope,
  ProductionCommand,
  ProductionEngine,
  ProductionEvent,
  ProductionQuery,
  ProjectSnapshot,
  QueryResult,
} from "./production-engine";
import { ProductionProblem } from "./production-engine";
import {
  ProjectStore,
  type ScriptAnalysisInputHashes,
  type StoredProjectSourcesProjection,
} from "../project-store/project-store";
import type {
  AgentRunDocument,
  AgentRunProblem,
  AgentRunUsage,
} from "../shared/agent-run-contract";
import {
  assertValidScriptAnalysis,
  extractScriptStructure,
  hydrateScriptAnalysisCanonicalFields,
  ScriptAnalysisContractProblem,
} from "../shared/script-analysis-contract";
import type {
  ProjectSourcesSnapshot,
  SourceAnalysisAgentRunAction,
  SourceAnalysisStatus,
} from "../shared/script-analysis-contract";
import type {
  ProductionStageState,
  ProductionStageStates,
} from "../shared/production-contract";
import type { NarrationAdapter } from "../narration/narration-adapter";
import type { NarrationRetimeAdapter } from "../narration/narration-retime-adapter";
import { NarrationCoordinator } from "./narration-coordinator";
import { CharacterDesignCoordinator } from "../characters/character-design-coordinator";
import { CharacterReferenceGenerationCoordinator } from "../characters/character-reference-generation-coordinator";
import type { CharacterDesignInvalidationAdapter } from "../characters/character-design-invalidation-adapter";
import type { CharacterDesignsSnapshot } from "../shared/character-design-contract";
import { EpisodeTimelineCoordinator } from "./episode-timeline-coordinator";
import { BgmCoordinator } from "./bgm-coordinator";
import type { BgmAdapter } from "../bgm/bgm-adapter";
import { StoryboardCoordinator } from "../storyboard/storyboard-coordinator";
import type { BrowserImageGenerator } from "../images/browser-image-generator";
import { CandidateImageCoordinator } from "./candidate-image-coordinator";
import { CandidateSelectionCoordinator } from "./candidate-selection-coordinator";
import type { EpisodeCandidateImagesSnapshot } from "../shared/candidate-image-api";
import type {
  RenderAdapter,
  RenderOutputVerifier,
} from "../render/render-adapter";
import { RenderCoordinator } from "./render-coordinator";
import {
  ProductionEventStore,
  type PendingProductionEvent,
} from "../project-store/production-event-store";
import type { DeliverySecretScanner } from "../shared/delivery-secret-scan";

export interface CreateProductionEngineOptions {
  projectStore?: ProjectStore;
  agentRunner?: BatchAgentRunner;
  /**
   * The release Utility opens a Project before Main has authorized its
   * runtime identity. Its first project.resume performs a bounded Script
   * runtime revalidation, so local recovery stays safe without allowing CLI
   * discovery to block opening the Project indefinitely.
   */
  deferPostOpenRecovery?: boolean;
  initialResumeRuntimeRevalidationTimeoutMs?: number;
  narrationAdapter?: NarrationAdapter;
  narrationPollIntervalMs?: number;
  narrationPreviewTimeoutMs?: number;
  narrationRetimeAdapter?: NarrationRetimeAdapter;
  characterDesignInvalidationAdapter?: CharacterDesignInvalidationAdapter;
  bgmAdapter?: BgmAdapter;
  defaultBgmSourcePath?: string;
  browserImageGenerator?: BrowserImageGenerator;
  renderAdapter?: RenderAdapter;
  productionEventStore?: ProductionEventStore;
  deliverySecretScanner?: DeliverySecretScanner;
}

const scriptAnalysisContractId = "script-analysis/v2";
const scriptAnalysisContractHash = sha256Text(scriptAnalysisContractId);
const defaultInitialResumeRuntimeRevalidationTimeoutMs = 1_000;
const candidateSnapshotReadAttemptLimit = 3;

interface ActiveScriptAnalysisRun {
  runId: string;
  settled: Promise<void>;
  settle(): void;
}

interface LegacyScriptAnalysisArtifactResume {
  runId: string;
  storedAnalysis: unknown;
}

interface ProjectSourceAnalysisFreshnessOptions {
  revalidateRuntime?: boolean;
  runtimeRevalidationTimeoutMs?: number;
}

interface ProjectSourceAnalysisFreshnessResult {
  storedSnapshot: StoredProjectSourcesProjection;
  runtimeRevalidationPending: boolean;
}

class AgentRuntimeRevalidationTimeout extends Error {}

function createActiveScriptAnalysisRun(runId: string): ActiveScriptAnalysisRun {
  let resolveSettled: () => void = () => {};
  let didSettle = false;
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve;
  });
  return {
    runId,
    settled,
    settle: () => {
      if (didSettle) return;
      didSettle = true;
      resolveSettled();
    },
  };
}

async function awaitAgentRuntimeRevalidation<T>(
  resolution: Promise<T>,
  timeoutMs: number | undefined,
): Promise<T> {
  if (timeoutMs === undefined) {
    return resolution;
  }
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      resolution,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new AgentRuntimeRevalidationTimeout()),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
}

class LocalProductionEngine implements ProductionEngine {
  private readonly eventLog: ProductionEventLog;
  private readonly activeDeliveryExecutions = new Map<string, Promise<void>>();
  private readonly activeDeliveryOperations = new Set<string>();
  private readonly activeScriptAnalysisRuns = new Map<
    string,
    ActiveScriptAnalysisRun
  >();
  private readOnlyCompatibilitySessionOpen = false;
  private initialDeferredResumePending = false;
  private runtimeRevalidationPending = false;
  private readonly narrationCoordinator: NarrationCoordinator;
  private readonly characterDesignCoordinator: CharacterDesignCoordinator;
  private readonly characterReferenceGenerationCoordinator: CharacterReferenceGenerationCoordinator;
  private readonly episodeTimelineCoordinator: EpisodeTimelineCoordinator;
  private readonly bgmCoordinator: BgmCoordinator;
  private readonly storyboardCoordinator: StoryboardCoordinator;
  private readonly candidateImageCoordinator: CandidateImageCoordinator;
  private readonly candidateSelectionCoordinator: CandidateSelectionCoordinator;
  private readonly renderCoordinator: RenderCoordinator;

  constructor(
    private readonly projectStore = new ProjectStore(),
    private readonly agentRunner?: BatchAgentRunner,
    private readonly deferPostOpenRecovery = false,
    private readonly initialResumeRuntimeRevalidationTimeoutMs =
      defaultInitialResumeRuntimeRevalidationTimeoutMs,
    narrationAdapter?: NarrationAdapter,
    narrationPollIntervalMs?: number,
    narrationPreviewTimeoutMs?: number,
    narrationRetimeAdapter?: NarrationRetimeAdapter,
    characterDesignInvalidationAdapter?: CharacterDesignInvalidationAdapter,
    bgmAdapter?: BgmAdapter,
    defaultBgmSourcePath?: string,
    browserImageGenerator?: BrowserImageGenerator,
    renderAdapter?: RenderAdapter,
    productionEventStore = new ProductionEventStore(),
  ) {
    this.eventLog = new ProductionEventLog(productionEventStore);
    this.narrationCoordinator = new NarrationCoordinator(projectStore, {
      ...(narrationAdapter === undefined ? {} : { adapter: narrationAdapter }),
      ...(narrationPollIntervalMs === undefined
        ? {}
        : { pollIntervalMs: narrationPollIntervalMs }),
      ...(narrationPreviewTimeoutMs === undefined
        ? {}
        : { previewTimeoutMs: narrationPreviewTimeoutMs }),
      ...(narrationRetimeAdapter === undefined
        ? {}
        : { retimeAdapter: narrationRetimeAdapter }),
      emit: (type, sourceId) => this.emit(type, sourceId),
    });
    this.characterReferenceGenerationCoordinator =
      new CharacterReferenceGenerationCoordinator(
        projectStore,
        browserImageGenerator,
        characterDesignInvalidationAdapter,
        (type, sourceId) => this.emit(type, sourceId),
      );
    this.characterDesignCoordinator = new CharacterDesignCoordinator(
      projectStore,
      agentRunner,
      (type, sourceId) => this.emit(type, sourceId),
      characterDesignInvalidationAdapter,
      (sourceId, catalog) =>
        this.characterReferenceGenerationCoordinator.inspect(sourceId, catalog),
    );
    this.episodeTimelineCoordinator = new EpisodeTimelineCoordinator(
      projectStore,
      (type, sourceId) => this.emit(type, sourceId),
    );
    this.bgmCoordinator = new BgmCoordinator(
      projectStore,
      bgmAdapter,
      (type, sourceId) => this.emit(type, sourceId),
      defaultBgmSourcePath,
    );
    this.storyboardCoordinator = new StoryboardCoordinator(
      projectStore,
      agentRunner,
      (type, episodeId, sourceId, phase) =>
        this.emitEpisode(type, episodeId, sourceId, phase),
    );
    this.candidateImageCoordinator = new CandidateImageCoordinator(
      projectStore,
      browserImageGenerator,
      (type, episodeId, sourceId) =>
        this.emitEpisode(type, episodeId, sourceId),
    );
    this.candidateSelectionCoordinator = new CandidateSelectionCoordinator(
      projectStore,
    );
    this.renderCoordinator = new RenderCoordinator(
      projectStore,
      renderAdapter,
      (type, episodeId, sourceId) => this.emitRender(type, episodeId, sourceId),
    );
  }

  async execute<C extends ProductionCommand>(
    command: C,
  ): Promise<CommandReceipt<C>> {
    if (
      this.readOnlyCompatibilitySessionOpen &&
      command.type !== "project.close"
    ) {
      throw new ProductionProblem(
        "project.read_only",
        "This newer Project is open in read-only compatibility mode.",
      );
    }
    let characterDesignInvalidation: CommandReceipt["characterDesignInvalidation"];
    switch (command.type) {
      case "project.create":
        {
          const created = await this.projectStore.create(command.input);
          this.readOnlyCompatibilitySessionOpen = false;
          this.initialDeferredResumePending = false;
          this.runtimeRevalidationPending = false;
          try {
            await this.eventLog.open(created.packagePath, created.manifest.id);
            this.emit("project.created");
          } catch (error) {
            await this.projectStore.close().catch(() => undefined);
            throw error;
          }
        }
        break;
      case "project.open":
        {
          let openedByThisCommand = false;
          let eventLogOpened = false;
          try {
            this.runtimeRevalidationPending = false;
            const opened = await this.projectStore.openSession(
              command.input.packagePath,
              command.input.expectedRuntimeIdentity,
              this.agentRunner === undefined
                ? undefined
                : (request) => this.agentRunner!.resolve(request),
              this.deferPostOpenRecovery,
              command.input.expectedProjectId,
            );
            openedByThisCommand = true;
            this.readOnlyCompatibilitySessionOpen = "header" in opened;
            if ("header" in opened) {
              this.initialDeferredResumePending = false;
              this.runtimeRevalidationPending = false;
              this.eventLog.resetForReadOnlyCompatibility();
              break;
            }
            this.initialDeferredResumePending = this.deferPostOpenRecovery;
            await this.eventLog.open(opened.packagePath, opened.manifest.id);
            eventLogOpened = true;
            this.emit("project.opened");
            let terminalizedInterruptedDelivery = false;
            for (const {
              episodeId,
              operationId,
            } of this.eventLog.unterminatedDeliveryOperationStarts()) {
              this.emitDelivery(
                "episode.delivery.failed",
                episodeId,
                operationId,
              );
              terminalizedInterruptedDelivery = true;
            }
            if (terminalizedInterruptedDelivery) {
              await this.eventLog.flush();
            }
            if (!this.deferPostOpenRecovery) {
              await this.resumePostOpenWork();
            }
          } catch (error) {
            if (openedByThisCommand) {
              if (eventLogOpened) {
                try {
                  await this.eventLog.close();
                } catch {
                  // Preserve the failure that caused this open to roll back.
                }
              }
              try {
                await this.narrationCoordinator.stop();
              } catch {
                // Preserve the failure that caused this open to roll back.
              }
              try {
                await this.candidateImageCoordinator.stop();
              } catch {
                // Preserve the failure that caused this open to roll back.
              }
              try {
                await this.renderCoordinator.stop();
              } catch {
                // Preserve the failure that caused this open to roll back.
              }
              try {
                await this.projectStore.close();
              } catch {
                // Preserve the failure that caused this open to roll back.
              }
              this.readOnlyCompatibilitySessionOpen = false;
              this.initialDeferredResumePending = false;
              this.runtimeRevalidationPending = false;
            }
            throw error;
          }
        }
        break;
      case "project.resume":
        {
          const initialDeferredResume = this.initialDeferredResumePending;
          this.initialDeferredResumePending = false;
          if (!initialDeferredResume) {
            await this.projectStore.reconcileAgentRuntimeAuthorities(
              this.agentRunner === undefined
                ? undefined
                : (request) => this.agentRunner!.resolve(request),
            );
          }
          await this.resumePostOpenWork(
            initialDeferredResume
              ? {
                  runtimeRevalidationTimeoutMs:
                    this.initialResumeRuntimeRevalidationTimeoutMs,
                }
              : {},
          );
        }
        break;
      case "project.close":
        {
          if (this.readOnlyCompatibilitySessionOpen) {
            await this.projectStore.close();
            this.readOnlyCompatibilitySessionOpen = false;
            this.initialDeferredResumePending = false;
            this.runtimeRevalidationPending = false;
            break;
          }
          let stopFailure: unknown;
          try {
            await this.narrationCoordinator.stop();
          } catch (error) {
            stopFailure = error;
          }
          try {
            await this.candidateImageCoordinator.stop();
          } catch (error) {
            if (stopFailure === undefined) {
              stopFailure = error;
            }
          }
          try {
            await this.renderCoordinator.stop();
          } catch (error) {
            if (stopFailure === undefined) {
              stopFailure = error;
            }
          }
          try {
            try {
              await this.projectStore.inspectRuntimeIdentity();
              this.emit("project.closed");
            } catch {
              // A Project that already requires recovery cannot safely
              // authorize another persisted event. Closing must still release
              // the event log and writer lock.
            }
            await this.eventLog.close();
          } catch (error) {
            if (stopFailure === undefined) {
              stopFailure = error;
            }
          }
          try {
            await this.projectStore.close();
            this.readOnlyCompatibilitySessionOpen = false;
            this.initialDeferredResumePending = false;
            this.runtimeRevalidationPending = false;
          } catch (error) {
            if (stopFailure === undefined) {
              throw error;
            }
          }
          if (stopFailure !== undefined) {
            throw stopFailure;
          }
        }
        break;
      case "project.image_generation.model.update":
        await this.projectStore.updateProjectImageModel(
          command.input.model,
          command.input.expectedProjectRevision,
        );
        break;
      case "agent.profile.update":
        await this.projectStore.updateAgentProfile(
          command.input.profile,
          command.input.expectedRevision,
        );
        break;
      case "project.pronunciation_lexicon.save":
        await this.projectStore.savePronunciationLexicon(command.input);
        break;
      case "project.narration_voice_gender.assign":
        await this.narrationCoordinator.assignVoiceGender(command.input);
        break;
      case "project.narration_voice_preview.generate":
        await this.narrationCoordinator.generateVoicePreview(command.input);
        break;
      case "characters.catalog.change":
        characterDesignInvalidation =
          await this.characterDesignCoordinator.change(command.input);
        break;
      case "characters.catalog.create_manual":
        characterDesignInvalidation =
          await this.characterDesignCoordinator.createManual(command.input);
        break;
      case "characters.catalog.import_library":
        characterDesignInvalidation =
          await this.characterDesignCoordinator.importLibrary(command.input);
        break;
      case "characters.reference.import":
        characterDesignInvalidation =
          await this.characterDesignCoordinator.importReference(command.input);
        break;
      case "characters.reference.generate":
        await this.characterReferenceGenerationCoordinator.generate(command.input);
        break;
      case "characters.reference.continue":
        await this.characterReferenceGenerationCoordinator.continue(command.input);
        break;
      case "characters.reference.abandon":
        await this.characterReferenceGenerationCoordinator.abandon(command.input);
        break;
      case "episode.subtitle.save":
        await this.episodeTimelineCoordinator.saveSubtitle(command.input);
        break;
      case "episode.bgm.import":
        await this.bgmCoordinator.importTrack(command.input);
        break;
      case "episode.bgm.default.ensure":
        await this.bgmCoordinator.ensureDefault(command.input);
        break;
      case "episode.bgm.rough_mix.generate":
        await this.bgmCoordinator.generateRoughMix(command.input);
        break;
      case "episode.bgm.narration_led.generate":
        await this.bgmCoordinator.generateNarrationLedBeatMap(command.input);
        break;
      case "episode.bgm.plan.save":
        await this.bgmCoordinator.savePlan(command.input);
        break;
      case "episode.storyboard.shot.save":
        await this.storyboardCoordinator.saveShot(command.input);
        break;
      case "episode.storyboard.shot.retry":
        await this.storyboardCoordinator.retryShot(command.input);
        break;
      case "episode.storyboard.approve":
        await this.storyboardCoordinator.approve(command.input);
        break;
      case "episode.prompts.compile":
        await this.storyboardCoordinator.compileApprovedPrompts(command.input);
        break;
      case "episode.images.browser.open":
        await this.candidateImageCoordinator.open(command.input);
        break;
      case "episode.images.continue":
        await this.candidateImageCoordinator.continue(command.input);
        break;
      case "episode.images.shot.retry":
        await this.candidateImageCoordinator.retry(command.input);
        break;
      case "episode.images.shot.regenerate":
        await this.candidateImageCoordinator.regenerate(command.input);
        break;
      case "episode.images.selection.set":
        await this.candidateSelectionCoordinator.select(command.input);
        break;
      case "episode.render.start":
        await this.renderCoordinator.start(command.input, command.commandId);
        break;
      case "episode.render.cancel":
        await this.renderCoordinator.cancel(command.input);
        break;
      case "episode.delivery.export":
        {
          const operationId = createDeliveryOperationId(command.commandId);
          const operationKey = deliveryOperationKey(
            command.input.episodeId,
            operationId,
          );
          const activeExecution =
            this.activeDeliveryExecutions.get(operationKey);
          if (activeExecution !== undefined) {
            await activeExecution;
            break;
          }
          if (
            this.eventLog.deliveryOperationTerminal(
              command.input.episodeId,
              operationId,
            ) !== null
          ) {
            break;
          }
          this.activeDeliveryOperations.add(operationKey);
          const execution = (async () => {
            try {
              let terminalizedInterruptedOperation = false;
              for (const interruptedOperationId of this.eventLog.unterminatedDeliveryOperations(
                command.input.episodeId,
              )) {
                if (
                  interruptedOperationId === operationId ||
                  this.activeDeliveryOperations.has(
                    deliveryOperationKey(
                      command.input.episodeId,
                      interruptedOperationId,
                    ),
                  )
                ) {
                  continue;
                }
                this.emitDelivery(
                  "episode.delivery.failed",
                  command.input.episodeId,
                  interruptedOperationId,
                );
                terminalizedInterruptedOperation = true;
              }
              if (
                !this.eventLog.deliveryOperationWasStarted(
                  command.input.episodeId,
                  operationId,
                )
              ) {
                this.emitDelivery(
                  "episode.delivery.started",
                  command.input.episodeId,
                  operationId,
                );
                await this.eventLog.flush();
              } else if (terminalizedInterruptedOperation) {
                await this.eventLog.flush();
              }
              await this.renderCoordinator.ensureStoredRuntimeAuthority(
                command.input.episodeId,
              );
              const delivery = await this.projectStore.exportEpisodeDelivery(
                command.input,
              );
              if (delivery.bundleId === null) {
                throw new ProductionProblem(
                  "delivery.state_failed",
                  "素材包已生成，但完成状态无效。请重新打开项目后再试。",
                  { retryable: true },
                );
              }
              this.emitDelivery(
                "episode.delivery.completed",
                command.input.episodeId,
                operationId,
                delivery.bundleId,
              );
              await this.eventLog.flush();
            } catch (error) {
              this.emitDelivery(
                "episode.delivery.failed",
                command.input.episodeId,
                operationId,
              );
              await this.eventLog.flush();
              throw error;
            } finally {
              this.activeDeliveryOperations.delete(operationKey);
            }
          })();
          this.activeDeliveryExecutions.set(operationKey, execution);
          try {
            await execution;
          } finally {
            if (this.activeDeliveryExecutions.get(operationKey) === execution) {
              this.activeDeliveryExecutions.delete(operationKey);
            }
          }
        }
        break;
      case "source.import":
      case "source.import_batch":
        {
          const sources = await this.projectStore.importSourceScripts({
            sourcePaths:
              command.type === "source.import"
                ? [command.input.sourcePath]
                : command.input.sourcePaths,
            expectedProjectRevision: command.input.expectedProjectRevision,
          });
          for (const source of sources) {
            this.emit("source.imported", source.id);
          }
        }
        break;
      case "source.replace":
        {
          const source = await this.projectStore.replaceSourceScript(
            command.input,
          );
          if (source.sha256 !== command.input.expectedSourceSha256) {
            await this.narrationCoordinator.cancel(source.id);
            await this.narrationCoordinator.invalidatePreview(source.id);
            this.emit("source.replaced", source.id);
          }
        }
        break;
      case "source.narration.save":
        if (await this.projectStore.saveSourceNarration(command.input)) {
          await this.narrationCoordinator.cancel(command.input.sourceId);
          await this.narrationCoordinator.invalidatePreview(
            command.input.sourceId,
          );
          this.emit("source.narration.saved", command.input.sourceId);
        }
        break;
      case "narration.preview":
        await this.reconcileNarrationSourceAnalysisFreshness();
        await this.narrationCoordinator.preview(command.input);
        break;
      case "narration.generate":
        // NarrationCoordinator validates the persisted Source Script, Script
        // Analysis, and DAG completion immediately before it records a
        // submission checkpoint. A paid narration submission must not wait on
        // a second Agent runtime resolution after the workspace has already
        // established that the analysis is current.
        await this.narrationCoordinator.generate(
          command.input,
          command.input.confirmLockedMasterInvalidation,
          command.input.confirmedUncertainGenerationId,
        );
        break;
      case "narration.cancel":
        await this.narrationCoordinator.cancel(command.input.sourceId);
        break;
      case "narration.lock":
        await this.narrationCoordinator.lock(
          command.input.sourceId,
          command.input.expectedGenerationId,
        );
        break;
      case "narration.draft.retime":
        await this.narrationCoordinator.retimeDraft(command.input);
        break;
      case "narration.master.invalidate":
        if (
          await this.projectStore.invalidateLockedNarrationMaster(command.input)
        ) {
          await this.narrationCoordinator.invalidatePreview(
            command.input.sourceId,
          );
          this.emit("narration.master.invalidated", command.input.sourceId);
        }
        break;
      case "production.run":
        if ("expectedPromptManifestRevision" in command.input) {
          await this.candidateImageCoordinator.run({
            episodeId: command.input.target.episodeId,
            expectedProjectRevision: command.input.expectedProjectRevision,
            expectedPromptManifestRevision:
              command.input.expectedPromptManifestRevision,
          });
        } else if ("expectedTimelineRevision" in command.input) {
          await this.storyboardCoordinator.run({
            episodeId: command.input.target.episodeId,
            expectedProjectRevision: command.input.expectedProjectRevision,
            expectedTimelineRevision: command.input.expectedTimelineRevision,
            ...(command.input.approvalMode === undefined
              ? {}
              : { approvalMode: command.input.approvalMode }),
          });
        } else if (command.input.target.kind === "character_designs") {
          await this.characterDesignCoordinator.run({
            sourceId: command.input.target.sourceId,
            expectedSourceSha256: command.input.expectedSourceSha256,
          });
        } else if (command.input.target.kind === "episode_timelines") {
          await this.episodeTimelineCoordinator.run({
            sourceId: command.input.target.sourceId,
            expectedSourceSha256: command.input.expectedSourceSha256,
            ...(command.input.expectedProjectRevision === undefined
              ? {}
              : {
                  expectedProjectRevision:
                    command.input.expectedProjectRevision,
                }),
          });
        } else {
          await this.runScriptAnalysis({
            target: {
              kind: "script_analysis",
              sourceId: command.input.target.sourceId,
            },
            expectedSourceSha256: command.input.expectedSourceSha256,
            ...(command.input.intent === undefined
              ? {}
              : { intent: command.input.intent }),
            ...(command.input.confirmLockedMasterInvalidation === undefined
              ? {}
              : {
                  confirmLockedMasterInvalidation:
                    command.input.confirmLockedMasterInvalidation,
                }),
          });
        }
        break;
      case "production.cancel":
        if (command.input.target.kind === "candidate_images") {
          await this.candidateImageCoordinator.cancel(
            command.input.target.episodeId,
          );
        } else if ("expectedRunId" in command.input) {
          await this.cancelScriptAnalysis(
            command.input.target.sourceId,
            command.input.expectedRunId,
          );
        }
        break;
      default:
        return assertNever(command);
    }

    if (
      command.type !== "project.close" &&
      !this.readOnlyCompatibilitySessionOpen
    ) {
      await this.eventLog.flush();
    }
    return {
      commandId: command.commandId,
      status: "accepted",
      ...(characterDesignInvalidation === undefined
        ? {}
        : { characterDesignInvalidation }),
    } as CommandReceipt<C>;
  }

  async inspect<Q extends ProductionQuery>(query: Q): Promise<QueryResult<Q>> {
    if (this.readOnlyCompatibilitySessionOpen) {
      if (query.type === "project.runtime_identity") {
        return this.projectStore.inspectRuntimeIdentity() as Promise<
          QueryResult<Q>
        >;
      }
      if (query.type === "project.snapshot") {
        const session = this.projectStore.inspectSession();
        if (!("header" in session)) {
          throw new ProductionProblem(
            "project.session_invalid",
            "Project compatibility session changed unexpectedly.",
          );
        }
        return {
          revision: session.revision,
          eventCursor: 0,
          access: session.access,
          project: {
            id: session.header.id,
            title: session.header.title,
            packagePath: session.packagePath,
          },
        } as QueryResult<Q>;
      }
      throw new ProductionProblem(
        "project.read_only",
        "This newer Project is open in read-only compatibility mode.",
      );
    }
    switch (query.type) {
      case "agent.profiles":
        return this.projectStore.inspectAgentProfiles() as Promise<
          QueryResult<Q>
        >;
      case "agent.skills":
        return this.projectStore.inspectProjectSkills() as Promise<
          QueryResult<Q>
        >;
      case "project.pronunciation_lexicon":
        return this.projectStore.inspectPronunciationLexicon() as Promise<
          QueryResult<Q>
        >;
      case "project.narration_voice_catalog":
        return this.narrationCoordinator.listVoices() as Promise<
          QueryResult<Q>
        >;
      case "project.narration_voice_preview":
        return this.narrationCoordinator.inspectVoicePreview(
          query.input.voiceId,
        ) as Promise<QueryResult<Q>>;
      case "project.sources":
        return this.inspectProjectSources() as Promise<QueryResult<Q>>;
      case "source.analysis":
        return this.inspectSourceAnalysis(query.input.sourceId) as Promise<
          QueryResult<Q>
        >;
      case "source.narration":
        return this.narrationCoordinator.inspect(
          query.input.sourceId,
        ) as Promise<QueryResult<Q>>;
      case "source.narration.preview_audio":
        return Promise.resolve(
          this.narrationCoordinator.inspectPreviewAudio(query.input.sourceId),
        ) as Promise<QueryResult<Q>>;
      case "source.narration.draft_audio":
        return this.inspectNarrationDraftAudioReference(
          query.input.sourceId,
          query.input.generationId,
        ) as Promise<QueryResult<Q>>;
      case "source.character_designs":
        return this.characterDesignCoordinator.inspect(
          query.input.sourceId,
        ) as Promise<QueryResult<Q>>;
      case "project.episode_index":
        return this.episodeTimelineCoordinator.inspectIndex() as Promise<
          QueryResult<Q>
        >;
      case "episode.timeline_review":
        return this.episodeTimelineCoordinator.inspectEpisode(
          query.input.episodeId,
        ) as Promise<QueryResult<Q>>;
      case "episode.bgm":
        return this.bgmCoordinator.inspect(query.input.episodeId) as Promise<
          QueryResult<Q>
        >;
      case "episode.bgm.audio":
        return this.bgmCoordinator.inspectAudio(
          query.input.episodeId,
          query.input.target,
        ) as Promise<QueryResult<Q>>;
      case "episode.storyboard":
        return this.storyboardCoordinator.inspect(
          query.input.episodeId,
        ) as Promise<QueryResult<Q>>;
      case "episode.candidate_images":
        return this.inspectCandidateImages(query.input.episodeId) as Promise<
          QueryResult<Q>
        >;
      case "episode.candidate_image_media":
        return this.projectStore.inspectEpisodeCandidateImageMedia(
          query.input.episodeId,
          query.input.shotId,
          query.input.candidateId,
        ) as Promise<QueryResult<Q>>;
      case "episode.render":
        return this.renderCoordinator.inspect(query.input.episodeId) as Promise<
          QueryResult<Q>
        >;
      case "episode.render_media":
        return this.renderCoordinator.inspectMedia(
          query.input.episodeId,
          query.input.kind,
        ) as Promise<QueryResult<Q>>;
      case "episode.delivery": {
        await this.renderCoordinator.ensureStoredRuntimeAuthority(
          query.input.episodeId,
        );
        const delivery = await this.projectStore.inspectEpisodeDelivery(
          query.input.episodeId,
        );
        const recoveryOperationId =
          delivery.status === "complete" && delivery.bundleId !== null
            ? this.eventLog.findDeliveryRecoveryOperation(
                query.input.episodeId,
                delivery.bundleId,
              )
            : null;
        if (recoveryOperationId !== null && delivery.bundleId !== null) {
          this.emitDelivery(
            "episode.delivery.recovered",
            query.input.episodeId,
            recoveryOperationId,
            delivery.bundleId,
          );
          await this.eventLog.flush();
        }
        if (delivery.status !== "complete") {
          let emittedFailure = false;
          for (const operationId of this.eventLog.unterminatedDeliveryOperations(
            query.input.episodeId,
          )) {
            if (
              this.activeDeliveryOperations.has(
                deliveryOperationKey(query.input.episodeId, operationId),
              )
            ) {
              continue;
            }
            this.emitDelivery(
              "episode.delivery.failed",
              query.input.episodeId,
              operationId,
            );
            emittedFailure = true;
          }
          if (delivery.status === "failed" && delivery.problem !== null) {
            const validationOperationId = createDeliveryValidationOperationId(
              query.input.episodeId,
              delivery.projectRevision,
              delivery.timelineRevision,
              delivery.problem.code,
            );
            if (
              this.eventLog.deliveryOperationTerminal(
                query.input.episodeId,
                validationOperationId,
              ) === null
            ) {
              this.emitDelivery(
                "episode.delivery.failed",
                query.input.episodeId,
                validationOperationId,
              );
              emittedFailure = true;
            }
          }
          if (emittedFailure) await this.eventLog.flush();
        }
        return delivery as QueryResult<Q>;
      }
      case "project.runtime_identity":
        return this.projectStore.inspectRuntimeIdentity() as Promise<
          QueryResult<Q>
        >;
      case "project.snapshot":
        break;
      default:
        return assertNeverQuery(query);
    }
    const openProject = this.projectStore.inspect();
    const { manifest } = openProject;
    const snapshot: ProjectSnapshot = {
      revision: openProject.revision,
      eventCursor: this.eventLog.cursor,
      project: {
        id: manifest.id,
        title: manifest.title,
        packagePath: openProject.packagePath,
        primaryAspectRatio: manifest.primaryAspectRatio,
        createdAt: manifest.createdAt,
        updatedAt: manifest.updatedAt,
        output: {
          width: manifest.output.width,
          height: manifest.output.height,
          fps: manifest.output.fps,
        },
      },
    };
    return snapshot as QueryResult<Q>;
  }

  private async inspectCandidateImages(
    episodeId: string,
  ): Promise<EpisodeCandidateImagesSnapshot> {
    for (
      let attempt = 1;
      attempt <= candidateSnapshotReadAttemptLimit;
      attempt += 1
    ) {
      try {
        const snapshot = await this.candidateImageCoordinator.inspect(episodeId);
        return await this.candidateSelectionCoordinator.project(snapshot);
      } catch (error) {
        if (
          !(error instanceof ProductionProblem) ||
          error.code !== "project.revision_stale"
        ) {
          throw error;
        }
        if (attempt === candidateSnapshotReadAttemptLimit) break;
      }
    }
    throw new ProductionProblem(
      "project.revision_stale",
      "The Project kept changing while Candidate Images were inspected.",
      { retryable: true },
    );
  }

  events(scope: EventScope): AsyncIterable<ProductionEvent> {
    return this.eventLog.subscribe(scope);
  }

  private async inspectNarrationDraftAudioReference(
    sourceId: string,
    expectedGenerationId: string,
  ) {
    const state = await this.projectStore.inspectNarrationState(sourceId);
    const checkpoint = state.checkpoint;
    if (
      state.synthesis.status !== "succeeded" ||
      checkpoint?.phase !== "downloaded" ||
      checkpoint.generationId !== expectedGenerationId ||
      checkpoint.draft === undefined
    ) {
      throw new ProductionProblem(
        "narration.draft_unavailable",
        "The reviewed narration audio is unavailable.",
      );
    }
    return {
      mediaType: checkpoint.settings.audio.mediaType,
      relativePath: checkpoint.draft.audio.path,
      sha256: checkpoint.draft.audio.sha256,
    };
  }

  private async resumePostOpenWork(
    options: ProjectSourceAnalysisFreshnessOptions = {},
  ): Promise<void> {
    const freshness = await this.reconcileProjectSourceAnalysisFreshness(
      options,
    );
    this.runtimeRevalidationPending = freshness.runtimeRevalidationPending;
    if (freshness.runtimeRevalidationPending) {
      return;
    }
    await this.narrationCoordinator.resume();
    await this.episodeTimelineCoordinator.resume();
    await this.characterReferenceGenerationCoordinator.resume();
    await this.candidateImageCoordinator.resume();
    await this.candidateSelectionCoordinator.resume();
    await this.renderCoordinator.resume();
  }

  private async reconcileProjectSourceAnalysisFreshness(
    options: ProjectSourceAnalysisFreshnessOptions = {},
  ): Promise<ProjectSourceAnalysisFreshnessResult> {
    let storedSnapshot = await this.projectStore.inspectSources();
    const revalidationBySourceId =
      indexSourceAnalysisRevalidation(storedSnapshot);
    const staleSourceIds = new Set<string>();
    const localResumeSourceIds = new Set<string>();
    let runtimeRevalidationPending = false;
    for (const source of storedSnapshot.sources) {
      if (source.analysisStatus !== "stale") {
        continue;
      }
      const revalidation = revalidationBySourceId.get(source.id);
      if (revalidation === undefined) {
        throw new Error(
          "The Source Analysis revalidation state is unavailable.",
        );
      }
      if (
        !["stale", "failed", "cancelled"].includes(revalidation.dagStatus) &&
        !revalidation.localResumeRequired
      ) {
        staleSourceIds.add(source.id);
      }
    }
    const completeSources = storedSnapshot.sources.filter(
      ({ analysisStatus }) => analysisStatus === "complete",
    );
    if (
      completeSources.length > 0 &&
      this.agentRunner !== undefined &&
      options.revalidateRuntime !== false
    ) {
      try {
        const openProject = this.projectStore.inspect();
        const profileId = openProject.manifest.agentProfileRefs.scriptEditor;
        const executionProfile =
          await this.projectStore.inspectScriptEditorExecutionProfile();
        const projectIdentity =
          await this.projectStore.inspectRuntimeIdentity();
        const runtime = await awaitAgentRuntimeRevalidation(
          this.agentRunner.resolve({
            profileId,
            projectPath: openProject.packagePath,
            expectedProjectIdentity: projectIdentity,
          }),
          options.runtimeRevalidationTimeoutMs,
        );
        for (const source of completeSources) {
          try {
            const currentCacheKey = scriptAnalysisCacheKey({
              sourceSha256: source.sha256,
              profileSha256: executionProfile.profileSha256,
              outputSchemaSha256: executionProfile.outputSchemaSha256,
              runtime,
            });
            const revalidation = revalidationBySourceId.get(source.id);
            if (revalidation?.analysisCacheKey === currentCacheKey) {
              continue;
            }
            const loaded = await this.projectStore.loadSourceScript(
              source.id,
              source.sha256,
            );
            const legacyResume =
              await this.inspectLegacyScriptAnalysisArtifactResume({
                source: loaded.source,
                sourceText: loaded.sourceText,
                profileId,
                currentCacheKey,
                executionProfile,
                runtime,
              });
            if (legacyResume !== null) {
              localResumeSourceIds.add(source.id);
              continue;
            }
            staleSourceIds.add(source.id);
          } catch {
            staleSourceIds.add(source.id);
          }
        }
      } catch (error) {
        if (error instanceof AgentRuntimeRevalidationTimeout) {
          runtimeRevalidationPending = true;
        } else {
          for (const source of completeSources) {
            if (!localResumeSourceIds.has(source.id)) {
              staleSourceIds.add(source.id);
            }
          }
        }
      }
    }

    for (const sourceId of localResumeSourceIds) {
      staleSourceIds.delete(sourceId);
    }

    if (localResumeSourceIds.size > 0 || staleSourceIds.size > 0) {
      const invalidatedSourceIds = [...staleSourceIds];
      await this.projectStore.reconcileSourceAnalysisFreshness({
        staleSourceIds: invalidatedSourceIds,
        localResumeSourceIds: [...localResumeSourceIds],
      });
      if (invalidatedSourceIds.length > 0) {
        await this.narrationCoordinator.invalidateSourceAnalyses(
          invalidatedSourceIds,
        );
      }
      storedSnapshot = await this.projectStore.inspectSources();
    }
    return { storedSnapshot, runtimeRevalidationPending };
  }

  private async inspectProjectSources(): Promise<ProjectSourcesSnapshot> {
    const { storedSnapshot } = await this.reconcileProjectSourceAnalysisFreshness({
      revalidateRuntime: !this.runtimeRevalidationPending,
    });
    const snapshot = withSourceStageStates(
      publicProjectSourcesSnapshot(storedSnapshot),
    );
    const characterStage = aggregateProductionStageStates(
      await Promise.all(
        snapshot.sources.map(async (source) => {
          if (source.analysisStatus === "stale") return "stale";
          if (source.analysisStatus === "failed") return "failed";
          if (source.analysisStatus !== "complete") return "notStarted";
          try {
            return characterCatalogProductionStageState(
              await this.characterDesignCoordinator.inspect(source.id),
            );
          } catch {
            return "failed";
          }
        }),
      ),
    );
    return {
      ...snapshot,
      stageStates: {
        ...snapshot.stageStates!,
        "stage.characters": characterStage,
        "stage.storyboard": storyboardStageAfterCharacterGate(
          snapshot.stageStates!["stage.storyboard"],
          characterStage,
        ),
      },
    };
  }

  private async reconcileNarrationSourceAnalysisFreshness(): Promise<void> {
    await this.reconcileProjectSourceAnalysisFreshness();
  }

  private async inspectLegacyScriptAnalysisArtifactResume(input: {
    source: StoredProjectSourcesProjection["sources"][number];
    sourceText: string;
    profileId: string;
    currentCacheKey: string;
    executionProfile: {
      profileSha256: string;
      outputSchemaSha256: string;
      configurationKey: string;
    };
    runtime: BatchAgentRuntimeIdentity;
  }): Promise<LegacyScriptAnalysisArtifactResume | null> {
    const legacyCacheKey = this.projectStore.inspectSourceAnalysisCacheKey(
      input.source.id,
    );
    if (
      legacyCacheKey === null ||
      legacyCacheKey === input.currentCacheKey ||
      input.source.analysisPath === undefined ||
      this.projectStore.inspectSourceAnalysisConfigurationKey(
        input.source.id,
      ) !== input.executionProfile.configurationKey
    ) {
      return null;
    }
    const storedAnalysis = await this.projectStore.readSourceAnalysis(
      input.source.id,
    );
    if (storedAnalysis === null) {
      return null;
    }
    const legacyRun = await this.projectStore.readAgentRun(
      readAgentRunId(storedAnalysis),
    );
    const resume = {
      ...input,
      storedAnalysis,
      legacyRun,
      legacyCacheKey,
    };
    if (!isLegacyScriptAnalysisArtifactResume(resume)) {
      return null;
    }
    try {
      assertValidScriptAnalysis(storedAnalysis, {
        sourceId: input.source.id,
        sourceSha256: input.source.sha256,
        agentRunId: resume.legacyRun.id,
        sourceText: input.sourceText,
      });
    } catch {
      return null;
    }
    return { runId: resume.legacyRun.id, storedAnalysis };
  }

  private async runScriptAnalysis(input: {
    target: { kind: "script_analysis"; sourceId: string };
    expectedSourceSha256: string;
    confirmLockedMasterInvalidation?: boolean;
    intent?:
      | { kind: "start" }
      | { kind: "resume"; expectedRunId: string }
      | { kind: "retry"; expectedRunId: string };
  }): Promise<void> {
    if (this.agentRunner === undefined) {
      throw new ProductionProblem(
        "agent.batch_unavailable",
        "No batch Agent runner is available.",
      );
    }
    const openProject = this.projectStore.inspect();
    const loaded = await this.projectStore.loadSourceScript(
      input.target.sourceId,
      input.expectedSourceSha256,
    );
    const confirmLockedMasterInvalidation =
      input.confirmLockedMasterInvalidation === true;
    const intent = input.intent ?? ({ kind: "start" } as const);
    if (intent.kind !== "resume") {
      await this.projectStore.assertSourceAnalysisCanStart(
        loaded.source.id,
        loaded.source.sha256,
        confirmLockedMasterInvalidation,
      );
    }
    let activeRunId: string | null = null;
    let activeRun: ActiveScriptAnalysisRun | null = null;
    let activeRunStartedAt: string | null = null;
    let terminalAuditAttempted = false;
    let runUsage: AgentRunUsage | undefined;
    let dagInputHashes: ScriptAnalysisInputHashes | null = null;
    let dagRunStarted = false;
    let agentExecution: Promise<BatchAgentRunResult> | null = null;
    let agentExecutionSettled = false;
    try {
      const profileId = openProject.manifest.agentProfileRefs.scriptEditor;
      const structure = extractScriptStructure(loaded.sourceText);
      const projectIdentity = await this.projectStore.inspectRuntimeIdentity();
      const resolveRequest = {
        profileId,
        projectPath: openProject.packagePath,
        expectedProjectIdentity: projectIdentity,
      };
      const initialRuntime = await this.agentRunner.resolve(resolveRequest);
      const executionProfile =
        await this.projectStore.inspectScriptEditorExecutionProfile();
      const runtime = await this.agentRunner.resolve(resolveRequest);
      if (!sameBatchAgentRuntimeIdentity(initialRuntime, runtime)) {
        throw new ProductionProblem(
          "agent.batch_configuration_changed",
          "The Agent configuration changed while Script Analysis was prepared.",
          { retryable: true },
        );
      }
      const cacheKey = scriptAnalysisCacheKey({
        sourceSha256: loaded.source.sha256,
        profileSha256: executionProfile.profileSha256,
        outputSchemaSha256: executionProfile.outputSchemaSha256,
        runtime,
      });
      dagInputHashes = {
        source_sha256: loaded.source.sha256,
        agent_profile_sha256: executionProfile.profileSha256,
        output_schema_sha256: executionProfile.outputSchemaSha256,
        runtime_execution_fingerprint: runtime.executionFingerprint,
        contract_version: scriptAnalysisContractHash,
      };
      const storedAnalysis = await this.projectStore.readSourceAnalysis(
        loaded.source.id,
      );
      if (
        storedAnalysis !== null &&
        this.projectStore.inspectSourceAnalysisCacheKey(loaded.source.id) ===
          cacheKey
      ) {
        try {
          const reusedRunId = readAgentRunId(storedAnalysis);
          assertValidScriptAnalysis(storedAnalysis, {
            sourceId: loaded.source.id,
            sourceSha256: loaded.source.sha256,
            agentRunId: reusedRunId,
            sourceText: loaded.sourceText,
          });
          if (intent.kind === "retry") {
            throw new ProductionProblem(
              "script.analysis_retry_stale",
              "The Script Analysis retry predecessor is no longer current.",
            );
          }
          if (
            intent.kind === "resume" &&
            intent.expectedRunId !== reusedRunId
          ) {
            throw new ProductionProblem(
              "script.analysis_resume_unavailable",
              "The expected Script Analysis result is no longer resumable.",
            );
          }
          const cachedDag =
            await this.projectStore.inspectSourceAnalysisDagState(
              loaded.source.id,
            );
          if (["running", "failed", "succeeded"].includes(cachedDag.status)) {
            await this.projectStore.markSourceAnalysisRecovered(
              loaded.source.id,
              dagInputHashes,
            );
          } else {
            await this.projectStore.markSourceAnalysisSucceeded(
              loaded.source.id,
              dagInputHashes,
            );
          }
          this.emit(
            intent.kind === "resume"
              ? "script.analysis.resumed"
              : "script.analysis.cache_reused",
            loaded.source.id,
            undefined,
            reusedRunId,
          );
          this.emit(
            "script.analysis.completed",
            loaded.source.id,
            undefined,
            reusedRunId,
          );
          return;
        } catch (error) {
          if (!(error instanceof ScriptAnalysisContractProblem)) {
            throw error;
          }
        }
      }

      const legacyResume = await this.inspectLegacyScriptAnalysisArtifactResume(
        {
          source: loaded.source,
          sourceText: loaded.sourceText,
          profileId,
          currentCacheKey: cacheKey,
          executionProfile,
          runtime,
        },
      );
      if (legacyResume !== null && intent.kind === "resume") {
        if (intent.expectedRunId !== legacyResume.runId) {
          throw new ProductionProblem(
            "script.analysis_resume_unavailable",
            "The expected Script Analysis result is no longer resumable.",
          );
        }
        const artifact = await this.projectStore.stageSourceAnalysis(
          loaded.source.id,
          loaded.source.sha256,
          cacheKey,
          legacyResume.storedAnalysis,
        );
        await this.projectStore.rebaseSourceAnalysisCache(
          loaded.source.id,
          loaded.source.sha256,
          executionProfile.configurationKey,
          cacheKey,
          dagInputHashes,
          artifact,
        );
        // The user explicitly chose to recover this Script Analysis. Resume
        // only this source's already-persisted narration task; resume() first
        // confirms its source, analysis, and spoken-text hashes and never
        // submits a second provider task.
        await this.narrationCoordinator.resume([loaded.source.id]);
        this.emit(
          "script.analysis.resumed",
          loaded.source.id,
          undefined,
          legacyResume.runId,
        );
        this.emit(
          "script.analysis.completed",
          loaded.source.id,
          undefined,
          legacyResume.runId,
        );
        return;
      }

      const continuation =
        await this.projectStore.inspectScriptAnalysisContinuation({
          sourceId: loaded.source.id,
          profileId,
          cacheFingerprint: cacheKey,
          runtimeExecutionFingerprint: runtime.executionFingerprint,
        });
      if (continuation.kind === "resume") {
        if (intent.kind !== "resume") {
          throw new ProductionProblem(
            intent.kind === "retry"
              ? "script.analysis_retry_stale"
              : "script.analysis_resume_required",
            "A completed Script Analysis result is waiting for explicit resume.",
          );
        }
        if (intent.expectedRunId !== continuation.runId) {
          throw new ProductionProblem(
            "script.analysis_resume_unavailable",
            "The expected Script Analysis result is no longer resumable.",
          );
        }
        await this.projectStore.activateSourceAnalysis(
          loaded.source.id,
          loaded.source.sha256,
          continuation.configurationKey,
          cacheKey,
          continuation.artifact,
          confirmLockedMasterInvalidation,
        );
        await this.narrationCoordinator.cancel(loaded.source.id);
        await this.projectStore.markSourceAnalysisRecovered(
          loaded.source.id,
          continuation.inputHashes,
          continuation.artifact,
        );
        await this.narrationCoordinator.invalidatePreview(loaded.source.id);
        this.emit(
          "script.analysis.resumed",
          loaded.source.id,
          undefined,
          continuation.runId,
        );
        this.emit(
          "script.analysis.completed",
          loaded.source.id,
          undefined,
          continuation.runId,
        );
        return;
      }
      if (intent.kind === "resume") {
        throw new ProductionProblem(
          "script.analysis_resume_unavailable",
          "The expected Script Analysis result is no longer resumable.",
        );
      }
      if (continuation.kind === "retry") {
        if (intent.kind !== "retry") {
          throw new ProductionProblem(
            "script.analysis_retry_required",
            "The previous Script Analysis run requires an explicit retry.",
          );
        }
        if (intent.expectedRunId !== continuation.runId) {
          throw new ProductionProblem(
            "script.analysis_retry_stale",
            "The Script Analysis retry predecessor is no longer current.",
          );
        }
      } else if (intent.kind === "retry") {
        throw new ProductionProblem(
          "script.analysis_retry_stale",
          "The Script Analysis retry predecessor is no longer current.",
        );
      }

      const retryPredecessor =
        continuation.kind === "retry" ? continuation : null;

      const runId = `agent_run_${randomUUID()}`;
      const runRequest: BatchAgentRunRequest = {
        runId,
        expectedOutputSchemaSha256: executionProfile.outputSchemaSha256,
        expectedRuntimeIdentity: runtime,
        source: loaded.source,
        sourceText: loaded.sourceText,
        structure,
        profileId,
        projectPath: openProject.packagePath,
        expectedProjectIdentity: projectIdentity,
      };
      const attempt = (retryPredecessor?.attempt ?? 0) + 1;
      if (attempt > 10_000) {
        throw new ProductionProblem(
          "agent.retry_limit_exceeded",
          "The Agent Run retry limit was reached.",
        );
      }
      const promptSha256 = sha256Text(
        buildBatchAgentPrompt(
          executionProfile.profile.promptTemplate,
          executionProfile.profile.skills,
        ),
      );
      const observedStartedAt = new Date().toISOString();
      const startedAt =
        retryPredecessor?.finishedAt !== undefined &&
        Date.parse(observedStartedAt) < Date.parse(retryPredecessor.finishedAt)
          ? retryPredecessor.finishedAt
          : observedStartedAt;
      const runningDocument: AgentRunDocument = {
        schemaVersion: 2,
        id: runId,
        projectId: openProject.manifest.id,
        sourceId: loaded.source.id,
        ...(retryPredecessor === null
          ? {}
          : { retryOfRunId: retryPredecessor.runId }),
        profileId,
        role: executionProfile.profile.role,
        attempt,
        status: "running",
        startedAt,
        profileSha256: executionProfile.profileSha256,
        outputSchemaSha256: executionProfile.outputSchemaSha256,
        promptSha256,
        runner: {
          kind: runtime.kind,
          installationId: runtime.installationId,
          version: runtime.version,
          adapterVersion: runtime.adapterVersion,
          executionFingerprint: runtime.executionFingerprint,
          argumentsRedacted: [],
        },
        model: runtime.model,
        ...(executionProfile.profile.model.reasoningEffort === undefined
          ? {}
          : {
              reasoningEffort: executionProfile.profile.model.reasoningEffort,
            }),
        skills: executionProfile.profile.skills.map(({ id, sha256 }) => ({
          id,
          sha256,
        })),
        inputHashes: {
          source: loaded.source.sha256,
          structure: sha256Text(JSON.stringify(structure)),
          task: sha256Text(serializeBatchAgentTask(runRequest)),
          profile: executionProfile.profileSha256,
          outputSchema: executionProfile.outputSchemaSha256,
          prompt: promptSha256,
          runtime: runtime.executionFingerprint,
          cache: cacheKey,
          contract: scriptAnalysisContractHash,
        },
        eventsPath: `agents/runs/${runId}.events.jsonl`,
        secretSlotIds: [...executionProfile.profile.secretSlotIds],
      };
      await this.projectStore.markSourceAnalysisRunning(
        loaded.source.id,
        dagInputHashes,
      );
      dagRunStarted = true;
      await this.projectStore.beginAgentRun(runningDocument);
      activeRunId = runId;
      activeRunStartedAt = startedAt;
      activeRun = createActiveScriptAnalysisRun(runId);
      this.activeScriptAnalysisRuns.set(loaded.source.id, activeRun);
      agentExecution = this.agentRunner.run(runRequest);
      void agentExecution.then(
        () => {
          agentExecutionSettled = true;
        },
        () => {
          agentExecutionSettled = true;
        },
      );
      this.emit("script.analysis.started", loaded.source.id, undefined, runId);
      await this.eventLog.flush();
      this.emit("script.analysis.progress", loaded.source.id, "preparing");
      this.emit("script.analysis.progress", loaded.source.id, "cache_check");
      this.emit("script.analysis.progress", loaded.source.id, "agent");
      const result = await agentExecution;
      runUsage = sanitizeAgentRunUsage(result.usage);
      this.emit("script.analysis.progress", loaded.source.id, "validating");
      const expectations = {
        sourceId: loaded.source.id,
        sourceSha256: loaded.source.sha256,
        agentRunId: runId,
        sourceText: loaded.sourceText,
      };
      const analysis = assertValidScriptAnalysis(
        hydrateScriptAnalysisCanonicalFields(result.structuredOutput, {
          sourceId: expectations.sourceId,
          sourceSha256: expectations.sourceSha256,
          agentRunId: expectations.agentRunId,
          structure,
        }),
        expectations,
      );
      this.emit("script.analysis.progress", loaded.source.id, "saving");
      const output = await this.projectStore.stageSourceAnalysis(
        loaded.source.id,
        loaded.source.sha256,
        cacheKey,
        analysis,
      );
      terminalAuditAttempted = true;
      await this.projectStore.finishAgentRun(runId, {
        status: "succeeded",
        finishedAt: terminalTimestamp(startedAt),
        output: {
          ...output,
          schemaId: scriptAnalysisContractId,
          valid: true,
        },
        ...(runUsage === undefined ? {} : { usage: runUsage }),
      });
      await this.projectStore.activateSourceAnalysis(
        loaded.source.id,
        loaded.source.sha256,
        executionProfile.configurationKey,
        cacheKey,
        output,
        confirmLockedMasterInvalidation,
      );
      await this.narrationCoordinator.cancel(loaded.source.id);
      await this.projectStore.markSourceAnalysisSucceeded(
        loaded.source.id,
        dagInputHashes,
        output,
      );
      await this.narrationCoordinator.invalidatePreview(loaded.source.id);
      this.emit(
        "script.analysis.completed",
        loaded.source.id,
        undefined,
        runId,
      );
    } catch (error) {
      if (
        agentExecution !== null &&
        !agentExecutionSettled &&
        activeRunId !== null
      ) {
        try {
          await this.agentRunner.cancel(activeRunId);
        } catch {
          // The original execution promise remains the terminal authority.
        }
        await agentExecution.catch(() => undefined);
      }
      const problem = analysisProductionProblem(error);
      const terminalProblem = agentRunProblemFor(problem);
      let reportedProblem = problem;
      if (
        activeRunId !== null &&
        activeRunStartedAt !== null &&
        !terminalAuditAttempted
      ) {
        terminalAuditAttempted = true;
        try {
          if (problem.code === "agent.batch_cancelled") {
            await this.projectStore.finishAgentRun(activeRunId, {
              status: "cancelled",
              finishedAt: terminalTimestamp(activeRunStartedAt),
              problem: terminalProblem,
            });
          } else {
            await this.projectStore.finishAgentRun(activeRunId, {
              status: "failed",
              finishedAt: terminalTimestamp(activeRunStartedAt),
              problem: terminalProblem,
              ...(runUsage === undefined ? {} : { usage: runUsage }),
            });
          }
        } catch (auditError) {
          reportedProblem = analysisProductionProblem(auditError);
        }
      }
      if (dagRunStarted && dagInputHashes !== null) {
        try {
          if (problem.code === "agent.batch_cancelled") {
            await this.projectStore.markSourceAnalysisCancelled(
              loaded.source.id,
              terminalProblem,
            );
          } else {
            await this.projectStore.markSourceAnalysisFailed(
              loaded.source.id,
              terminalProblem,
            );
          }
        } catch (dagError) {
          reportedProblem = analysisProductionProblem(dagError);
        }
      }
      this.emit(
        problem.code === "agent.batch_cancelled"
          ? "script.analysis.cancelled"
          : "script.analysis.failed",
        loaded.source.id,
        undefined,
        activeRunId ?? undefined,
      );
      throw reportedProblem;
    } finally {
      if (activeRun !== null && activeRunId !== null) {
        const current = this.activeScriptAnalysisRuns.get(loaded.source.id);
        if (current?.runId === activeRunId) {
          this.activeScriptAnalysisRuns.delete(loaded.source.id);
        }
        activeRun.settle();
      }
    }
  }

  private async cancelScriptAnalysis(
    sourceId: string,
    expectedRunId: string,
  ): Promise<void> {
    if (this.agentRunner === undefined) {
      throw new ProductionProblem(
        "agent.batch_unavailable",
        "No batch Agent runner is available.",
      );
    }
    const active = this.activeScriptAnalysisRuns.get(sourceId);
    if (active === undefined || active.runId !== expectedRunId) {
      throw new ProductionProblem(
        "script.analysis_not_running",
        "The expected Script Analysis run is no longer active.",
      );
    }
    let delivered: boolean;
    try {
      delivered = await this.agentRunner.cancel(expectedRunId);
    } catch (error) {
      throw new ProductionProblem(
        "script.analysis_cancel_failed",
        "The Script Analysis stop request could not be delivered.",
        { cause: error, retryable: true },
      );
    }
    if (!delivered) {
      throw new ProductionProblem(
        "script.analysis_not_running",
        "The expected Script Analysis run is no longer active.",
      );
    }
    await active.settled;
    const dagState =
      await this.projectStore.inspectSourceAnalysisDagState(sourceId);
    if (dagState.status !== "cancelled") {
      throw new ProductionProblem(
        dagState.status === "succeeded"
          ? "script.analysis_not_running"
          : "script.analysis_cancel_failed",
        "The Script Analysis run did not reach the cancelled state.",
        { retryable: dagState.status !== "succeeded" },
      );
    }
  }

  private async inspectSourceAnalysis(sourceId: string) {
    const sources = await this.inspectProjectSources();
    const source = sources.sources.find(({ id }) => id === sourceId);
    if (source === undefined) {
      await this.projectStore.loadSourceScript(sourceId);
      throw new Error("Unreachable Source lookup.");
    }
    const activeRun = this.activeScriptAnalysisRuns.get(sourceId);
    const activeRunAction =
      activeRun === undefined
        ? null
        : ({ kind: "cancel", runId: activeRun.runId } as const);
    const loaded = await this.projectStore.loadSourceScript(sourceId);
    const agentRunAction =
      activeRunAction ??
      (source.analysisStatus === "failed" || source.analysisStatus === "stale"
        ? await this.inspectSourceAnalysisContinuationAction(
            loaded.source,
            loaded.sourceText,
          )
        : null);
    const storedAnalysis = await this.projectStore.readSourceAnalysis(sourceId);
    const narrationOverride =
      await this.projectStore.readSourceNarrationOverride(sourceId);
    const dagState =
      await this.projectStore.inspectSourceAnalysisDagState(sourceId);
    const persistedProblem = dagState.problem;
    if (storedAnalysis === null) {
      return {
        sourceId,
        status: source.analysisStatus,
        analysis: null,
        effectiveNarrationText: narrationOverride,
        problem:
          persistedProblem ??
          (source.analysisStatus === "failed"
            ? {
                code: "script.analysis_invalid",
                messageKey: "script.analysis.invalid",
                retryable: true,
              }
            : null),
        agentRunAction,
      } as const;
    }
    const storedRunId = readAgentRunId(storedAnalysis);
    if (readSourceSha256(storedAnalysis) !== loaded.source.sha256) {
      return {
        sourceId,
        status: "stale",
        analysis: null,
        effectiveNarrationText: narrationOverride,
        problem: persistedProblem,
        agentRunAction,
      } as const;
    }
    const analysis = assertValidScriptAnalysis(storedAnalysis, {
      sourceId,
      sourceSha256: loaded.source.sha256,
      agentRunId: storedRunId,
      sourceText: loaded.sourceText,
    });
    return {
      sourceId,
      status: source.analysisStatus,
      analysis,
      effectiveNarrationText: narrationOverride ?? analysis.narrationText,
      problem: persistedProblem,
      agentRunAction,
    } as const;
  }

  private async inspectSourceAnalysisContinuationAction(
    source: StoredProjectSourcesProjection["sources"][number],
    sourceText: string,
  ): Promise<SourceAnalysisAgentRunAction | null> {
    if (this.agentRunner === undefined) return null;
    try {
      const openProject = this.projectStore.inspect();
      const profileId = openProject.manifest.agentProfileRefs.scriptEditor;
      const projectIdentity = await this.projectStore.inspectRuntimeIdentity();
      const resolveRequest = {
        profileId,
        projectPath: openProject.packagePath,
        expectedProjectIdentity: projectIdentity,
      };
      const initialRuntime = await this.agentRunner.resolve(resolveRequest);
      const executionProfile =
        await this.projectStore.inspectScriptEditorExecutionProfile();
      const runtime = await this.agentRunner.resolve(resolveRequest);
      if (!sameBatchAgentRuntimeIdentity(initialRuntime, runtime)) return null;
      const cacheFingerprint = scriptAnalysisCacheKey({
        sourceSha256: source.sha256,
        profileSha256: executionProfile.profileSha256,
        outputSchemaSha256: executionProfile.outputSchemaSha256,
        runtime,
      });
      const continuation =
        await this.projectStore.inspectScriptAnalysisContinuation({
          sourceId: source.id,
          profileId,
          cacheFingerprint,
          runtimeExecutionFingerprint: runtime.executionFingerprint,
        });
      if (continuation.kind !== "none") {
        return { kind: continuation.kind, runId: continuation.runId };
      }
      const legacyResume = await this.inspectLegacyScriptAnalysisArtifactResume(
        {
          source,
          sourceText,
          profileId,
          currentCacheKey: cacheFingerprint,
          executionProfile,
          runtime,
        },
      );
      return legacyResume === null
        ? null
        : { kind: "resume", runId: legacyResume.runId };
    } catch {
      return null;
    }
  }

  private emit(
    type: string,
    sourceId?: string,
    phase?: ProductionEvent["phase"],
    runId?: string,
  ): void {
    const projectId = this.projectStore.inspect().manifest.id;
    this.eventLog.emit({
      type,
      projectId,
      occurredAt: new Date().toISOString(),
      ...(sourceId === undefined ? {} : { sourceId }),
      ...(runId === undefined ? {} : { runId }),
      ...(phase === undefined ? {} : { phase }),
    });
  }

  private emitEpisode(
    type: string,
    episodeId: string,
    sourceId: string,
    phase?: ProductionEvent["phase"],
  ): void {
    const projectId = this.projectStore.inspect().manifest.id;
    this.eventLog.emit({
      type,
      projectId,
      episodeId,
      sourceId,
      occurredAt: new Date().toISOString(),
      ...(phase === undefined ? {} : { phase }),
    });
  }

  private emitRender(type: string, episodeId: string, sourceId?: string): void {
    const projectId = this.projectStore.inspect().manifest.id;
    this.eventLog.emit({
      type,
      projectId,
      episodeId,
      occurredAt: new Date().toISOString(),
      ...(sourceId === undefined ? {} : { sourceId }),
    });
  }

  private emitDelivery(
    type: string,
    episodeId: string,
    operationId: string,
    deliveryId?: string,
  ): void {
    const projectId = this.projectStore.inspect().manifest.id;
    this.eventLog.emit({
      type,
      projectId,
      episodeId,
      operationId,
      occurredAt: new Date().toISOString(),
      ...(deliveryId === undefined ? {} : { deliveryId }),
    });
  }
}

export function createProductionEngine(
  options: CreateProductionEngineOptions = {},
): ProductionEngine {
  const deliveryVideoVerifier: RenderOutputVerifier | undefined =
    options.renderAdapter?.verifyOutput === undefined
      ? undefined
      : {
          verifyOutput: (request, signal) =>
            options.renderAdapter!.verifyOutput!(request, signal),
        };
  return new LocalProductionEngine(
    options.projectStore ??
      new ProjectStore(
        {},
        undefined,
        options.deliverySecretScanner,
        deliveryVideoVerifier,
      ),
    options.agentRunner,
    options.deferPostOpenRecovery,
    options.initialResumeRuntimeRevalidationTimeoutMs,
    options.narrationAdapter,
    options.narrationPollIntervalMs,
    options.narrationPreviewTimeoutMs,
    options.narrationRetimeAdapter,
    options.characterDesignInvalidationAdapter,
    options.bgmAdapter,
    options.defaultBgmSourcePath,
    options.browserImageGenerator,
    options.renderAdapter,
    options.productionEventStore,
  );
}

function readAgentRunId(value: unknown): string {
  if (
    typeof value === "object" &&
    value !== null &&
    "agentRunId" in value &&
    typeof value.agentRunId === "string"
  ) {
    return value.agentRunId;
  }
  return "agent_run_invalid";
}

function readSourceSha256(value: unknown): string | null {
  if (
    typeof value === "object" &&
    value !== null &&
    "sourceSha256" in value &&
    typeof value.sourceSha256 === "string"
  ) {
    return value.sourceSha256;
  }
  return null;
}

function scriptAnalysisCacheKey(input: {
  sourceSha256: string;
  profileSha256: string;
  outputSchemaSha256: string;
  runtime: {
    kind: string;
    installationId: string;
    version: string;
    model: string;
    adapterVersion: string;
    executionFingerprint: string;
  };
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        contract: scriptAnalysisContractId,
        sourceSha256: input.sourceSha256,
        profileSha256: input.profileSha256,
        outputSchemaSha256: input.outputSchemaSha256,
        runtime: {
          kind: input.runtime.kind,
          installationId: input.runtime.installationId,
          version: input.runtime.version,
          model: input.runtime.model,
          adapterVersion: input.runtime.adapterVersion,
          executionFingerprint: input.runtime.executionFingerprint,
        },
      }),
    )
    .digest("hex");
}

function isLegacyScriptAnalysisArtifactResume(input: {
  source: StoredProjectSourcesProjection["sources"][number];
  storedAnalysis: unknown;
  legacyRun: AgentRunDocument | null;
  legacyCacheKey: string;
  profileId: string;
  currentCacheKey: string;
  executionProfile: {
    profileSha256: string;
    outputSchemaSha256: string;
    configurationKey: string;
  };
  runtime: BatchAgentRuntimeIdentity;
}): input is {
  source: StoredProjectSourcesProjection["sources"][number] & {
    analysisPath: string;
  };
  storedAnalysis: unknown;
  legacyRun: AgentRunDocument;
  legacyCacheKey: string;
  profileId: string;
  currentCacheKey: string;
  executionProfile: {
    profileSha256: string;
    outputSchemaSha256: string;
    configurationKey: string;
  };
  runtime: BatchAgentRuntimeIdentity;
} {
  const { source, legacyRun, executionProfile, runtime } = input;
  return (
    source.analysisPath !== undefined &&
    legacyRun !== null &&
    input.legacyCacheKey !== input.currentCacheKey &&
    legacyRun.status === "succeeded" &&
    legacyRun.role === "script_editor" &&
    legacyRun.sourceId === source.id &&
    legacyRun.profileId === input.profileId &&
    legacyRun.profileSha256 === executionProfile.profileSha256 &&
    legacyRun.outputSchemaSha256 === executionProfile.outputSchemaSha256 &&
    legacyRun.model === "provider_default" &&
    runtime.model === "provider_default" &&
    legacyRun.runner.kind === runtime.kind &&
    legacyRun.runner.installationId === runtime.installationId &&
    legacyRun.runner.version === runtime.version &&
    runtime.legacyArtifactResume?.priorAdapterVersions.includes(
      legacyRun.runner.adapterVersion,
    ) === true &&
    legacyRun.inputHashes.cache === input.legacyCacheKey &&
    legacyRun.inputHashes.source === source.sha256 &&
    legacyRun.inputHashes.profile === executionProfile.profileSha256 &&
    legacyRun.inputHashes.outputSchema ===
      executionProfile.outputSchemaSha256 &&
    legacyRun.inputHashes.runtime === legacyRun.runner.executionFingerprint &&
    legacyRun.inputHashes.contract === scriptAnalysisContractHash &&
    legacyRun.output?.schemaId === scriptAnalysisContractId &&
    legacyRun.output.valid === true &&
    legacyRun.output.relativePath === source.analysisPath &&
    source.analysisPath.endsWith(`.${legacyRun.output.sha256}.analysis.json`) &&
    readAgentRunId(input.storedAnalysis) === legacyRun.id
  );
}

function withSourceStageStates(
  snapshot: ProjectSourcesSnapshot,
): ProjectSourcesSnapshot {
  const script = aggregateSourceAnalysisStatuses(
    snapshot.sources.map((source) => source.analysisStatus),
  );
  const base: ProductionStageStates = snapshot.stageStates ?? {
    "stage.script": "notStarted",
    "stage.voice": "notStarted",
    "stage.episodes": "notStarted",
    "stage.rhythm": "notStarted",
    "stage.characters": "notStarted",
    "stage.storyboard": "notStarted",
    "stage.images": "notStarted",
    "stage.final": "notStarted",
  };
  return {
    ...snapshot,
    stageStates: {
      ...base,
      "stage.script": script,
      "stage.voice":
        script === "stale" || script === "failed"
          ? "stale"
          : base["stage.voice"],
    },
  };
}

function characterCatalogProductionStageState(
  snapshot: CharacterDesignsSnapshot,
): ProductionStageState {
  switch (snapshot.status) {
    case "empty":
      return "ready";
    case "running":
      return "running";
    case "unapproved":
      return "waiting";
    case "ready":
      return "complete";
    case "stale":
      return "stale";
    case "failed":
      return "failed";
  }
}

function storyboardStageAfterCharacterGate(
  storyboard: ProductionStageState,
  characters: ProductionStageState,
): ProductionStageState {
  if (characters === "complete") return storyboard;
  if (characters === "stale" || characters === "failed") return "stale";
  return storyboard === "complete" || storyboard === "running"
    ? storyboard
    : "notStarted";
}

function aggregateProductionStageStates(
  states: readonly ProductionStageState[],
): ProductionStageState {
  if (states.length === 0) return "notStarted";
  if (states.every((state) => state === "complete")) return "complete";
  for (const state of [
    "running",
    "waiting",
    "failed",
    "stale",
    "ready",
    "notStarted",
  ] as const) {
    if (states.includes(state)) return state;
  }
  return "notStarted";
}

function indexSourceAnalysisRevalidation(
  snapshot: StoredProjectSourcesProjection,
): Map<string, StoredProjectSourcesProjection["analysisRevalidation"][number]> {
  return new Map(
    snapshot.analysisRevalidation.map((source) => [source.sourceId, source]),
  );
}

function publicProjectSourcesSnapshot(
  snapshot: StoredProjectSourcesProjection,
): ProjectSourcesSnapshot {
  return {
    revision: snapshot.revision,
    sources: snapshot.sources,
    stageStates: snapshot.stageStates,
  };
}

function aggregateSourceAnalysisStatuses(
  statuses: readonly SourceAnalysisStatus[],
): ProductionStageState {
  if (statuses.length === 0) {
    return "notStarted";
  }
  if (statuses.every((status) => status === "complete")) {
    return "complete";
  }
  for (const status of ["running", "failed", "stale", "ready"] as const) {
    if (statuses.includes(status)) {
      return status;
    }
  }
  return "notStarted";
}

function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function createDeliveryOperationId(commandId: string): string {
  return `operation_${sha256Text(`delivery-operation\0${commandId}`)}`;
}

function createDeliveryValidationOperationId(
  episodeId: string,
  projectRevision: string,
  timelineRevision: number,
  problemCode: string,
): string {
  return `operation_${sha256Text(
    `delivery-validation\0${episodeId}\0${projectRevision}\0${timelineRevision}\0${problemCode}`,
  )}`;
}

function createLegacyDeliveryRecoveryOperationId(
  episodeId: string,
  deliveryId: string,
): string {
  return `operation_${sha256Text(
    `delivery-recovery\0${episodeId}\0${deliveryId}`,
  )}`;
}

function deliveryOperationKey(episodeId: string, operationId: string): string {
  return `${episodeId}:${operationId}`;
}

function terminalTimestamp(startedAt: string): string {
  const current = new Date().toISOString();
  return Date.parse(current) < Date.parse(startedAt) ? startedAt : current;
}

function sameBatchAgentRuntimeIdentity(
  left: BatchAgentRunRequest["expectedRuntimeIdentity"],
  right: BatchAgentRunRequest["expectedRuntimeIdentity"],
): boolean {
  return (
    left.kind === right.kind &&
    left.installationId === right.installationId &&
    left.version === right.version &&
    left.model === right.model &&
    left.adapterVersion === right.adapterVersion &&
    left.executionFingerprint === right.executionFingerprint
  );
}

function agentRunProblemFor(problem: ProductionProblem): AgentRunProblem {
  const code = agentRunProblemCodes.has(problem.code)
    ? problem.code
    : "script.analysis_failed";
  return {
    code,
    messageKey:
      code === "script.analysis_invalid" ||
      code === "script_analysis.schema_invalid" ||
      code === "script_analysis.semantic_invalid"
        ? "script.analysis.invalid"
        : code === "script_analysis.resource_limit"
          ? "script.analysis.resource_limit"
          : code === "agent.batch_cancelled"
            ? "script.analysis.cancelled"
            : "script.analysis.failed",
    retryable:
      code === "agent.batch_cancelled" ? false : (problem.retryable ?? true),
  };
}

const agentRunProblemCodes = new Set([
  "agent.cli_production_unavailable",
  "agent.batch_cancelled",
  "agent.batch_authentication_required",
  "agent.batch_configuration_changed",
  "agent.batch_configuration_invalid",
  "agent.batch_failed",
  "agent.batch_output_limit",
  "agent.batch_parent_unavailable",
  "agent.batch_process_failed",
  "agent.batch_project_unauthorized",
  "agent.batch_response_invalid",
  "agent.batch_result_invalid",
  "agent.batch_run_conflict",
  "agent.batch_secret_detected",
  "agent.batch_spawn_failed",
  "agent.batch_stream_invalid",
  "agent.batch_timed_out",
  "agent.batch_unavailable",
  "script.analysis_failed",
  "script.analysis_invalid",
  "script_analysis.resource_limit",
  "script_analysis.schema_invalid",
  "script_analysis.semantic_invalid",
  "source.analysis_save_failed",
  "source.changed",
]);

function sanitizeAgentRunUsage(
  usage: BatchAgentRunResult["usage"],
): AgentRunUsage | undefined {
  if (usage === undefined) {
    return undefined;
  }
  const tokenUsage: {
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
  } = {};
  for (const key of [
    "inputTokens",
    "cachedInputTokens",
    "outputTokens",
  ] as const) {
    const value = usage[key];
    if (Number.isSafeInteger(value) && (value as number) >= 0) {
      tokenUsage[key] = value as number;
    }
  }
  if (
    typeof usage.providerCost === "number" &&
    Number.isFinite(usage.providerCost) &&
    usage.providerCost >= 0 &&
    typeof usage.currency === "string" &&
    /^[A-Z]{3}$/u.test(usage.currency)
  ) {
    return {
      ...tokenUsage,
      providerCost: usage.providerCost,
      currency: usage.currency,
    };
  }
  return Object.keys(tokenUsage).length === 0 ? undefined : tokenUsage;
}

function analysisProductionProblem(error: unknown): ProductionProblem {
  if (error instanceof ProductionProblem) {
    return error;
  }
  if (error instanceof ScriptAnalysisContractProblem) {
    return new ProductionProblem(
      error.code,
      "The Agent result did not match the Script Analysis contract.",
      {
        cause: error,
        retryable: error.code !== "script_analysis.resource_limit",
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
      "The configured Agent could not complete Script Analysis.",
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
    "script.analysis_failed",
    "Script Analysis could not be completed.",
    { cause: error, retryable: true },
  );
}

class ProductionEventLog {
  private readonly history: ProductionEvent[] = [];
  private readonly subscriptions = new Set<ProductionEventSubscription>();
  private readonly latestDeliveryStarted = new Map<
    string,
    { cursor: number; operationId: string | null }
  >();
  private readonly positiveDeliveryTerminalCursors = new Map<string, number>();
  private readonly deliveryTerminals = new Map<
    string,
    "completed" | "failed" | "recovered"
  >();
  private readonly deliveryStarts = new Map<
    string,
    { cursor: number; episodeId: string; operationId: string }
  >();
  private packagePath: string | null = null;
  cursor = 0;

  constructor(private readonly store: ProductionEventStore) {}

  async open(packagePath: string, projectId: string): Promise<void> {
    const snapshot = await this.store.open(packagePath, projectId);
    this.packagePath = packagePath;
    this.cursor = snapshot.cursor;
    this.latestDeliveryStarted.clear();
    this.positiveDeliveryTerminalCursors.clear();
    this.deliveryTerminals.clear();
    this.deliveryStarts.clear();
    for (const event of snapshot.events) {
      this.rememberDeliveryLifecycle(event);
    }
    this.history.splice(0, this.history.length, ...snapshot.events);
  }

  emit(event: PendingProductionEvent): void {
    const sequenced: ProductionEvent =
      this.packagePath === null
        ? { ...event, cursor: (this.cursor += 1) }
        : this.store.append(this.packagePath, event);
    this.cursor = sequenced.cursor;
    this.rememberDeliveryLifecycle(sequenced);
    this.history.push(sequenced);
    for (const subscription of this.subscriptions) {
      subscription.pushIfMatches(sequenced);
    }
  }

  subscribe(scope: EventScope): AsyncIterable<ProductionEvent> {
    const subscription = new ProductionEventSubscription(scope, () =>
      this.subscriptions.delete(subscription),
    );
    for (const event of this.history) {
      subscription.pushIfMatches(event);
    }
    this.subscriptions.add(subscription);
    return subscription;
  }

  findDeliveryRecoveryOperation(
    episodeId: string,
    deliveryId: string,
  ): string | null {
    const latestStarted = this.latestDeliveryStarted.get(episodeId);
    if (latestStarted === undefined) {
      return null;
    }
    const operationId =
      latestStarted.operationId ??
      createLegacyDeliveryRecoveryOperationId(episodeId, deliveryId);
    const positiveTerminalCursor = this.positiveDeliveryTerminalCursors.get(
      deliveryOperationKey(episodeId, operationId),
    );
    return positiveTerminalCursor !== undefined &&
      positiveTerminalCursor > latestStarted.cursor
      ? null
      : operationId;
  }

  deliveryOperationWasStarted(episodeId: string, operationId: string): boolean {
    return this.deliveryStarts.has(
      deliveryOperationKey(episodeId, operationId),
    );
  }

  unterminatedDeliveryOperations(episodeId: string): string[] {
    return [...this.deliveryStarts.values()]
      .filter(
        (started) =>
          started.episodeId === episodeId &&
          !this.deliveryTerminals.has(
            deliveryOperationKey(episodeId, started.operationId),
          ),
      )
      .sort((left, right) => left.cursor - right.cursor)
      .map(({ operationId }) => operationId);
  }

  unterminatedDeliveryOperationStarts(): Array<{
    episodeId: string;
    operationId: string;
  }> {
    return [...this.deliveryStarts.values()]
      .filter(
        ({ episodeId, operationId }) =>
          !this.deliveryTerminals.has(
            deliveryOperationKey(episodeId, operationId),
          ),
      )
      .sort((left, right) => left.cursor - right.cursor)
      .map(({ episodeId, operationId }) => ({ episodeId, operationId }));
  }

  deliveryOperationTerminal(
    episodeId: string,
    operationId: string,
  ): "completed" | "failed" | "recovered" | null {
    return (
      this.deliveryTerminals.get(
        deliveryOperationKey(episodeId, operationId),
      ) ?? null
    );
  }

  async flush(): Promise<void> {
    if (this.packagePath !== null) {
      await this.store.flush(this.packagePath);
    }
  }

  async close(): Promise<void> {
    const packagePath = this.packagePath;
    if (packagePath === null) return;
    this.packagePath = null;
    await this.store.close(packagePath);
  }

  resetForReadOnlyCompatibility(): void {
    this.cursor = 0;
    this.history.splice(0);
    this.latestDeliveryStarted.clear();
    this.positiveDeliveryTerminalCursors.clear();
    this.deliveryTerminals.clear();
    this.deliveryStarts.clear();
    for (const subscription of this.subscriptions) {
      subscription.discardBufferedEvents();
    }
  }

  private rememberDeliveryLifecycle(event: Readonly<ProductionEvent>): void {
    if (
      event.type === "episode.delivery.started" &&
      event.episodeId !== undefined
    ) {
      this.latestDeliveryStarted.set(event.episodeId, {
        cursor: event.cursor,
        operationId: event.operationId ?? null,
      });
      if (event.operationId !== undefined) {
        this.deliveryStarts.set(
          deliveryOperationKey(event.episodeId, event.operationId),
          {
            cursor: event.cursor,
            episodeId: event.episodeId,
            operationId: event.operationId,
          },
        );
      }
    }
    if (
      (event.type === "episode.delivery.completed" ||
        event.type === "episode.delivery.recovered" ||
        event.type === "episode.delivery.failed") &&
      event.episodeId !== undefined
    ) {
      const operationId =
        event.operationId ??
        (event.deliveryId === undefined
          ? null
          : createLegacyDeliveryRecoveryOperationId(
              event.episodeId,
              event.deliveryId,
            ));
      if (operationId !== null) {
        this.deliveryTerminals.set(
          deliveryOperationKey(event.episodeId, operationId),
          event.type === "episode.delivery.completed"
            ? "completed"
            : event.type === "episode.delivery.recovered"
              ? "recovered"
              : "failed",
        );
        if (event.type === "episode.delivery.failed") return;
        this.positiveDeliveryTerminalCursors.set(
          deliveryOperationKey(event.episodeId, operationId),
          event.cursor,
        );
      }
    }
  }
}

class ProductionEventSubscription implements AsyncIterableIterator<ProductionEvent> {
  private readonly values: ProductionEvent[] = [];
  private readonly waiters: Array<
    (result: IteratorResult<ProductionEvent>) => void
  > = [];
  private closed = false;

  constructor(
    private readonly scope: EventScope,
    private readonly onClose: () => void,
  ) {}

  [Symbol.asyncIterator](): AsyncIterableIterator<ProductionEvent> {
    return this;
  }

  next(): Promise<IteratorResult<ProductionEvent>> {
    const value = this.values.shift();
    if (value !== undefined) {
      return Promise.resolve({ done: false, value });
    }
    if (this.closed) {
      return Promise.resolve({ done: true, value: undefined });
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  return(): Promise<IteratorResult<ProductionEvent>> {
    if (!this.closed) {
      this.closed = true;
      this.onClose();
      for (const resolve of this.waiters.splice(0)) {
        resolve({ done: true, value: undefined });
      }
    }
    return Promise.resolve({ done: true, value: undefined });
  }

  discardBufferedEvents(): void {
    this.values.splice(0);
  }

  pushIfMatches(event: ProductionEvent): void {
    if (
      this.closed ||
      (this.scope.projectId !== undefined &&
        event.projectId !== this.scope.projectId) ||
      event.cursor <= (this.scope.afterCursor ?? 0)
    ) {
      return;
    }
    const resolve = this.waiters.shift();
    if (resolve === undefined) {
      this.values.push(event);
    } else {
      resolve({ done: false, value: event });
    }
  }
}

function assertNever(value: never): never {
  throw new ProductionProblem(
    "command.unsupported",
    `Unsupported command: ${JSON.stringify(value)}`,
  );
}

function assertNeverQuery(value: never): never {
  throw new ProductionProblem(
    "query.unsupported",
    `Unsupported query: ${JSON.stringify(value)}`,
  );
}

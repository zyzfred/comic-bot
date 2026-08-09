import { createHash, randomUUID } from "node:crypto";

import {
  isNarrationVoiceCatalogAdapter,
  NarrationAdapterProblem,
  throwIfNarrationCancelled,
  validateNarrationVoiceCatalog,
  type NarrationAdapter,
  type NarrationDownloadedArtifact,
  type NarrationSynthesisRequest,
  type NarrationVoiceCatalogItem,
} from "../narration/narration-adapter";
import {
  NarrationRetimeAdapterProblem,
  type NarrationRetimeAdapter,
} from "../narration/narration-retime-adapter";
import { type DagNarrationGenerationInputHashes } from "../project-store/dag-state-store";
import {
  ProjectStore,
  type PreparedNarrationInput,
} from "../project-store/project-store";
import {
  DEFAULT_NARRATION_MODEL,
  DEFAULT_NARRATION_SETTINGS,
  calculateManualPaddingGap,
  countNarrationCharacters,
  planNarrationRate,
} from "../shared/narration-policy";
import {
  assertNarrationGenerationCheckpoint,
  canRestartNarrationBeforeProviderTask,
  canRetryExistingNarrationDownload,
  isNarrationPreTaskConfigurationCorrectionAllowed,
  isNarrationPreTaskRecoveryProblem,
  type NarrationGenerationCheckpoint,
  type NarrationProductionSettings,
  type NarrationVoicePreviewReference,
  type SourceNarrationSnapshot,
  type SourceNarrationStatus,
} from "../shared/narration-production-contract";
import {
  ProductionProblem,
  type NarrationPreviewAudio,
  type NarrationGenerationRequest,
} from "./production-engine";

interface ActiveNarrationTask {
  controller: AbortController;
  promise: Promise<void>;
}

interface NarrationPreviewState {
  status: "idle" | "generating" | "ready" | "failed";
  settings?: NarrationProductionSettings;
  artifact?: NarrationDownloadedArtifact;
  problem?: { code: string; retryable: boolean };
}

interface NarrationPreviewInputHashes {
  sourceSha256: string;
  analysisSha256: string;
  spokenTextSha256: string;
}

export interface NarrationCoordinatorOptions {
  adapter?: NarrationAdapter;
  pollIntervalMs?: number;
  previewTimeoutMs?: number;
  retimeAdapter?: NarrationRetimeAdapter;
  emit?: (type: string, sourceId: string) => void;
}

const defaultAudioSettings = {
  format: "mp3",
  mediaType: "audio/mpeg",
  sampleRateHz: 32_000,
  bitrateBitsPerSecond: 128_000,
  channels: 1,
} as const;

export class NarrationCoordinator {
  private readonly activeTasks = new Map<string, ActiveNarrationTask>();
  private readonly activePreviews = new Map<string, ActiveNarrationTask>();
  private readonly activeVoicePreviews = new Map<string, ActiveNarrationTask>();
  private readonly activeRetimes = new Map<string, ActiveNarrationTask>();
  private readonly previews = new Map<string, NarrationPreviewState>();
  private readonly discardingPreviews = new Set<string>();
  private readonly suspendingSources = new Set<string>();
  private readonly formalWorkLimiter = new AbortableNarrationWorkLimiter(1);
  private readonly pollIntervalMs: number;
  private readonly previewTimeoutMs: number;

  constructor(
    private readonly projectStore: ProjectStore,
    private readonly options: NarrationCoordinatorOptions = {},
  ) {
    const pollIntervalMs = options.pollIntervalMs ?? 1_000;
    if (
      !Number.isSafeInteger(pollIntervalMs) ||
      pollIntervalMs < 1 ||
      pollIntervalMs > 60_000
    ) {
      throw new ProductionProblem(
        "narration.configuration_invalid",
        "The narration polling interval is invalid.",
      );
    }
    this.pollIntervalMs = pollIntervalMs;
    const previewTimeoutMs = options.previewTimeoutMs ?? 30_000;
    if (
      !Number.isSafeInteger(previewTimeoutMs) ||
      previewTimeoutMs < 1 ||
      previewTimeoutMs > 120_000
    ) {
      throw new ProductionProblem(
        "narration.configuration_invalid",
        "The narration preview timeout is invalid.",
      );
    }
    this.previewTimeoutMs = previewTimeoutMs;
  }

  async preview(input: NarrationGenerationRequest): Promise<void> {
    const adapter = this.requireAdapter();
    if (this.activePreviews.has(input.sourceId)) {
      throw new ProductionProblem(
        "narration.preview_already_running",
        "A narration preview is already running for this source.",
        { retryable: true },
      );
    }
    const prepared = await this.projectStore.prepareNarrationInput(
      input.sourceId,
      input.expectedSourceSha256,
    );
    const settings = narrationSettings(prepared, input);
    this.previews.set(input.sourceId, {
      status: "generating",
      settings: structuredClone(settings),
    });
    this.emit("narration.preview.started", input.sourceId);
    this.launchPreview(
      input.sourceId,
      adapter,
      synthesisRequest(previewExcerpt(prepared.spokenText), settings),
      {
        sourceSha256: prepared.sourceSha256,
        analysisSha256: prepared.analysisSha256,
        spokenTextSha256: prepared.spokenTextSha256,
      },
      settings,
    );
  }

  async listVoices(): Promise<{ voices: NarrationVoiceCatalogItem[] }> {
    return this.loadVoiceCatalog();
  }

  private async loadVoiceCatalog(
    signal?: AbortSignal,
  ): Promise<{ voices: NarrationVoiceCatalogItem[] }> {
    const adapter = this.requireAdapter();
    if (!isNarrationVoiceCatalogAdapter(adapter)) {
      throw new ProductionProblem(
        "narration.provider_unavailable",
        "The narration voice catalog is unavailable.",
        { retryable: true },
      );
    }
    try {
      const [voices, assets] = await Promise.all([
        adapter.listVoices(signal === undefined ? {} : { signal }),
        this.projectStore.inspectNarrationVoiceAssets(),
      ]);
      const safeVoices = validateNarrationVoiceCatalog(voices);
      const assignments = new Map(
        assets.genderAssignments.map(({ voiceId, gender }) => [
          voiceId,
          gender,
        ]),
      );
      return {
        voices: safeVoices.map((voice) => ({
          id: voice.id,
          name: voice.name,
          gender: voice.gender ?? assignments.get(voice.id) ?? null,
          origin: voice.origin,
        })),
      };
    } catch (error) {
      if (error instanceof NarrationAdapterProblem) {
        throw new ProductionProblem(error.code, error.code, {
          retryable: error.retryable,
        });
      }
      throw new ProductionProblem(
        "narration.provider_unavailable",
        "The narration voice catalog could not be loaded.",
        { retryable: true },
      );
    }
  }

  async assignVoiceGender(input: {
    voiceId: string;
    gender: "male" | "female";
  }): Promise<void> {
    const catalog = await this.listVoices();
    const voice = catalog.voices.find(({ id }) => id === input.voiceId);
    if (
      voice === undefined ||
      voice.gender !== null ||
      (input.gender !== "male" && input.gender !== "female")
    ) {
      throw new ProductionProblem(
        "narration.voice_assignment_invalid",
        "The narration voice assignment is invalid.",
      );
    }
    await this.projectStore.assignNarrationVoiceGender({
      voiceId: voice.id,
      gender: input.gender,
    });
  }

  async generateVoicePreview(input: { voiceId: string }): Promise<void> {
    const prepared = await this.prepareVoicePreview(input.voiceId);
    const cached = await this.projectStore.inspectNarrationVoicePreview(
      prepared.cacheKey,
    );
    if (cached !== null) {
      if (cached.voiceId !== input.voiceId) {
        throw new ProductionProblem(
          "narration.voice_preview_unavailable",
          "The cached narration voice preview does not match the voice.",
        );
      }
      return;
    }
    const active = this.activeVoicePreviews.get(prepared.cacheKey);
    if (active !== undefined) {
      await active.promise;
      return;
    }
    const controller = new AbortController();
    const promise = this.runVoicePreview(prepared, controller).finally(() => {
      if (
        this.activeVoicePreviews.get(prepared.cacheKey)?.controller ===
        controller
      ) {
        this.activeVoicePreviews.delete(prepared.cacheKey);
      }
    });
    this.activeVoicePreviews.set(prepared.cacheKey, { controller, promise });
    await promise;
  }

  async retimeDraft(input: {
    sourceId: string;
    expectedGenerationId: string;
    speedRatio: number;
  }): Promise<void> {
    if (
      !Number.isFinite(input.speedRatio) ||
      input.speedRatio < 0.75 ||
      input.speedRatio > 1.25
    ) {
      throw new ProductionProblem(
        "narration.retime_invalid",
        "The narration speed adjustment is outside the supported range.",
      );
    }
    const adapter = this.options.retimeAdapter;
    if (adapter === undefined) {
      throw new ProductionProblem(
        "narration.retime_tools_missing",
        "Local narration speed tools are unavailable.",
      );
    }
    if (
      this.activeTasks.has(input.sourceId) ||
      this.activeRetimes.has(input.sourceId)
    ) {
      throw new ProductionProblem(
        "narration.busy",
        "The narration is already being processed.",
        { retryable: true },
      );
    }
    const controller = new AbortController();
    const promise = (async () => {
      try {
        const source = await this.projectStore.readNarrationDraftRetimeSource(
          input.sourceId,
          input.expectedGenerationId,
        );
        const artifact = await adapter.retime(
          {
            audioBytes: source.audioBytes,
            mediaType: source.mediaType,
            format: source.format,
            sampleRateHz: source.sampleRateHz,
            channels: source.channels,
            bitrateBitsPerSecond: source.bitrateBitsPerSecond,
            speedRatio: input.speedRatio,
          },
          { signal: controller.signal },
        );
        await this.projectStore.persistRetimedNarrationDraft({
          ...input,
          artifact,
        });
        this.emit("narration.draft.retimed", input.sourceId);
      } catch (error) {
        if (error instanceof ProductionProblem) {
          throw error;
        }
        if (error instanceof NarrationRetimeAdapterProblem) {
          throw new ProductionProblem(error.code, error.code, {
            retryable: error.retryable,
            cause: error,
          });
        }
        throw new ProductionProblem(
          "narration.retime_failed",
          "The narration speed adjustment failed.",
          { retryable: true, cause: error },
        );
      }
    })();
    this.activeRetimes.set(input.sourceId, { controller, promise });
    try {
      await promise;
    } finally {
      if (this.activeRetimes.get(input.sourceId)?.controller === controller) {
        this.activeRetimes.delete(input.sourceId);
      }
    }
  }

  async inspectVoicePreview(
    voiceId: string,
  ): Promise<NarrationVoicePreviewReference> {
    const prepared = await this.prepareVoicePreview(voiceId);
    const preview = await this.projectStore.inspectNarrationVoicePreview(
      prepared.cacheKey,
    );
    if (preview === null || preview.voiceId !== voiceId) {
      throw new ProductionProblem(
        "narration.voice_preview_unavailable",
        "Generate the narration voice preview before opening it.",
      );
    }
    const { cacheKey: _cacheKey, ...reference } = preview;
    return reference;
  }

  private async prepareVoicePreview(voiceId: string): Promise<{
    cacheKey: string;
    request: NarrationSynthesisRequest;
  }> {
    if (
      voiceId.length < 1 ||
      voiceId.length > 256 ||
      voiceId !== voiceId.trim() ||
      /[\u0000-\u001f\u007f]/u.test(voiceId)
    ) {
      throw new ProductionProblem(
        "narration.voice_preview_invalid",
        "The selected narration voice is unavailable.",
      );
    }
    const model = await this.projectStore.inspectNarrationVoicePreviewModel();
    const request: NarrationSynthesisRequest = {
      text: narrationVoicePreviewText,
      model,
      voiceId,
      language: "zh-CN",
      charactersPerMinute: DEFAULT_NARRATION_SETTINGS.charactersPerMinute,
      pausesSeconds: { ...DEFAULT_NARRATION_SETTINGS.pausesSeconds },
      audio: {
        format: "mp3",
        sampleRateHz: defaultAudioSettings.sampleRateHz,
        bitrateBitsPerSecond: defaultAudioSettings.bitrateBitsPerSecond,
        channels: defaultAudioSettings.channels,
      },
    };
    const cacheKey = createHash("sha256")
      .update(
        JSON.stringify({
          contract: "narration-voice-preview/v1",
          request,
        }),
      )
      .digest("hex");
    return { cacheKey, request };
  }

  private async runVoicePreview(
    prepared: { cacheKey: string; request: NarrationSynthesisRequest },
    controller: AbortController,
  ): Promise<void> {
    const adapter = this.requireAdapter();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        reject(
          new ProductionProblem(
            "narration.voice_preview_timed_out",
            "The narration voice preview timed out.",
            { retryable: true },
          ),
        );
      }, this.previewTimeoutMs);
      timeout.unref?.();
    });
    try {
      const catalog = await Promise.race([
        this.loadVoiceCatalog(controller.signal),
        deadline,
      ]);
      if (
        !catalog.voices.some(({ id }) => id === prepared.request.voiceId)
      ) {
        throw new ProductionProblem(
          "narration.voice_preview_invalid",
          "The selected narration voice is unavailable.",
        );
      }
      const artifact = await Promise.race([
        adapter.preview(prepared.request, { signal: controller.signal }),
        deadline,
      ]);
      await this.projectStore.persistNarrationVoicePreview({
        voiceId: prepared.request.voiceId,
        cacheKey: prepared.cacheKey,
        artifact,
      });
    } catch (error) {
      if (error instanceof ProductionProblem) {
        throw error;
      }
      const problem = narrationProblem(error);
      throw new ProductionProblem(problem.code, problem.code, {
        retryable: problem.retryable,
        cause: error,
      });
    } finally {
      if (timeout !== undefined) {
        clearTimeout(timeout);
      }
    }
  }

  private launchPreview(
    sourceId: string,
    adapter: NarrationAdapter,
    request: NarrationSynthesisRequest,
    inputHashes: NarrationPreviewInputHashes,
    settings: NarrationProductionSettings,
  ): void {
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        reject(
          new ProductionProblem(
            "narration.preview_timed_out",
            "The narration preview timed out.",
            { retryable: true },
          ),
        );
        controller.abort();
      }, this.previewTimeoutMs);
      timeout.unref?.();
    });
    const promise = this.runPreview(
      sourceId,
      adapter,
      request,
      controller.signal,
      deadline,
      inputHashes,
      settings,
    ).finally(() => {
      if (timeout !== undefined) {
        clearTimeout(timeout);
      }
      if (this.activePreviews.get(sourceId)?.controller === controller) {
        this.activePreviews.delete(sourceId);
      }
    });
    this.activePreviews.set(sourceId, { controller, promise });
  }

  private async runPreview(
    sourceId: string,
    adapter: NarrationAdapter,
    request: NarrationSynthesisRequest,
    signal: AbortSignal,
    deadline: Promise<never>,
    inputHashes: NarrationPreviewInputHashes,
    settings: NarrationProductionSettings,
  ): Promise<void> {
    let abort: (() => void) | undefined;
    const cancellation = new Promise<never>((_resolve, reject) => {
      abort = () => {
        reject(
          new NarrationAdapterProblem("narration.request_cancelled", true),
        );
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) {
        abort();
      }
    });
    try {
      const artifact = await Promise.race([
        adapter.preview(request, { signal }),
        deadline,
        cancellation,
      ]);
      await this.assertPreviewInputCurrent(sourceId, inputHashes, signal);
      this.previews.set(sourceId, {
        status: "ready",
        settings: structuredClone(settings),
        artifact,
      });
      this.emit("narration.preview.completed", sourceId);
    } catch (error) {
      if (signal.aborted && this.discardingPreviews.has(sourceId)) {
        return;
      }
      const problem = narrationProblem(error);
      this.previews.set(sourceId, {
        status: "failed",
        settings: structuredClone(settings),
        problem,
      });
      this.emit("narration.preview.failed", sourceId);
    } finally {
      if (abort !== undefined) {
        signal.removeEventListener("abort", abort);
      }
    }
  }

  private async assertPreviewInputCurrent(
    sourceId: string,
    expected: NarrationPreviewInputHashes,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) {
      throw new NarrationAdapterProblem("narration.request_cancelled", true);
    }
    let current: PreparedNarrationInput;
    try {
      current = await this.projectStore.prepareNarrationInput(
        sourceId,
        expected.sourceSha256,
      );
    } catch (error) {
      if (signal.aborted) {
        throw new NarrationAdapterProblem("narration.request_cancelled", true);
      }
      if (
        error instanceof ProductionProblem &&
        (error.code === "source.changed" ||
          error.code === "source.analysis_required")
      ) {
        throw previewStaleProblem(error);
      }
      throw error;
    }
    if (signal.aborted) {
      throw new NarrationAdapterProblem("narration.request_cancelled", true);
    }
    if (
      current.sourceSha256 !== expected.sourceSha256 ||
      current.analysisSha256 !== expected.analysisSha256 ||
      current.spokenTextSha256 !== expected.spokenTextSha256
    ) {
      throw previewStaleProblem();
    }
  }

  async generate(
    input: NarrationGenerationRequest,
    confirmLockedMasterInvalidation: boolean,
    confirmedUncertainGenerationId?: string,
  ): Promise<void> {
    this.requireAdapter();
    if (this.activeTasks.has(input.sourceId)) {
      throw new ProductionProblem(
        "narration.already_running",
        "Narration generation is already running for this source.",
        { retryable: true },
      );
    }
    const prepared = await this.projectStore.prepareNarrationInput(
      input.sourceId,
      input.expectedSourceSha256,
    );
    const stored = await this.projectStore.inspectNarrationState(
      input.sourceId,
    );
    const existingDownloadCheckpoint = retryableExistingNarrationDownload(
      stored,
      prepared,
      currentNarrationConfigurationSha256(prepared, stored.checkpoint),
    );
    if (existingDownloadCheckpoint !== null) {
      const inputHashes = narrationInputHashes(existingDownloadCheckpoint);
      await this.projectStore.retryNarrationDownload(
        input.sourceId,
        inputHashes,
        existingDownloadCheckpoint,
      );
      await this.cancelPreview(input.sourceId, true);
      this.emit("narration.generation.started", input.sourceId);
      this.launch(input.sourceId, existingDownloadCheckpoint, inputHashes);
      return;
    }
    const settings = narrationSettings(prepared, input);
    const configurationSha256 = sha256Canonical(settings);
    const preTaskRecoveryProblemCode = stored.synthesis.problem?.code;
    if (
      stored.synthesis.status === "failed" &&
      isNarrationPreTaskRecoveryProblem(preTaskRecoveryProblemCode) &&
      !canResubmitPreTaskFailureNarration(stored, configurationSha256)
    ) {
      throw new ProductionProblem(
        preTaskRecoveryProblemCode,
        "The previous narration task has a recorded provider checkpoint and cannot be resubmitted safely.",
        { retryable: false },
      );
    }
    if (
      stored.synthesis.status === "failed" &&
      stored.synthesis.problem?.code === "narration.checkpoint_invalid"
    ) {
      throw new ProductionProblem(
        "narration.checkpoint_invalid",
        "The previous narration task has no valid checkpoint and cannot be resubmitted safely.",
      );
    }
    const uncertainGenerationId = uncertainNarrationGenerationId(stored);
    if (
      uncertainGenerationId !== null &&
      confirmedUncertainGenerationId !== uncertainGenerationId
    ) {
      throw new ProductionProblem(
        "narration.uncertain_submission_confirmation_required",
        "The previous narration submission must be checked before resubmitting.",
      );
    }
    if (
      uncertainGenerationId === null &&
      confirmedUncertainGenerationId !== undefined
    ) {
      throw new ProductionProblem(
        "narration.uncertain_submission_confirmation_required",
        "The narration submission confirmation is stale.",
      );
    }
    const checkpoint = assertNarrationGenerationCheckpoint({
      schemaVersion: 1,
      generationId: `narration_generation_${randomUUID()}`,
      phase: "submitting",
      sourceSha256: prepared.sourceSha256,
      analysisSha256: prepared.analysisSha256,
      spokenTextSha256: prepared.spokenTextSha256,
      configurationSha256,
      settings,
    });
    const inputHashes = narrationInputHashes(checkpoint);
    await this.projectStore.beginNarrationGeneration(
      input.sourceId,
      inputHashes,
      checkpoint,
      confirmLockedMasterInvalidation,
      confirmedUncertainGenerationId,
    );
    await this.cancelPreview(input.sourceId, true);
    this.emit("narration.generation.started", input.sourceId);
    this.launch(
      input.sourceId,
      checkpoint,
      inputHashes,
      synthesisRequest(prepared.spokenText, settings),
    );
  }

  async cancel(sourceId: string): Promise<void> {
    await this.cancelPreview(sourceId, false);
    const active = this.activeTasks.get(sourceId);
    active?.controller.abort();
    if (active !== undefined) {
      await active.promise;
    }
    const state = await this.projectStore.inspectNarrationState(sourceId);
    if (state.synthesis.status === "running") {
      await this.projectStore.markNarrationCancelled(sourceId, {
        code: "narration.request_cancelled",
        retryable: true,
      });
      this.emit("narration.generation.cancelled", sourceId);
    }
  }

  async invalidateSourceAnalyses(sourceIds: readonly string[]): Promise<void> {
    const uniqueSourceIds = [...new Set(sourceIds)];
    const activeOperations: Promise<void>[] = [];
    for (const sourceId of uniqueSourceIds) {
      this.discardingPreviews.add(sourceId);
      const preview = this.activePreviews.get(sourceId);
      preview?.controller.abort();
      if (preview !== undefined) activeOperations.push(preview.promise);
      const task = this.activeTasks.get(sourceId);
      task?.controller.abort();
      if (task !== undefined) activeOperations.push(task.promise);
    }
    try {
      await Promise.all(activeOperations);
    } finally {
      for (const sourceId of uniqueSourceIds) {
        this.previews.delete(sourceId);
        this.discardingPreviews.delete(sourceId);
      }
    }
  }

  async invalidatePreview(sourceId: string): Promise<void> {
    await this.cancelPreview(sourceId, true);
  }

  private async cancelPreview(
    sourceId: string,
    clearState: boolean,
  ): Promise<void> {
    if (clearState) {
      this.discardingPreviews.add(sourceId);
    }
    try {
      const preview = this.activePreviews.get(sourceId);
      preview?.controller.abort();
      if (preview !== undefined) {
        await preview.promise;
      }
    } finally {
      if (clearState) {
        this.previews.delete(sourceId);
        this.discardingPreviews.delete(sourceId);
      }
    }
  }

  async lock(sourceId: string, expectedGenerationId: string): Promise<void> {
    await this.projectStore.lockNarration(sourceId, expectedGenerationId);
    this.emit("narration.master.locked", sourceId);
  }

  async inspect(sourceId: string): Promise<SourceNarrationSnapshot> {
    let prepared: PreparedNarrationInput | null = null;
    try {
      const source = await this.projectStore.loadSourceScript(sourceId);
      prepared = await this.projectStore.prepareNarrationInput(
        sourceId,
        source.source.sha256,
      );
    } catch (error) {
      if (
        !(error instanceof ProductionProblem) ||
        error.code !== "source.analysis_required"
      ) {
        throw error;
      }
    }
    const [stored, pronunciationLexicon] = await Promise.all([
      this.projectStore.inspectNarrationState(sourceId),
      this.projectStore.inspectPronunciationLexicon(),
    ]);
    const fallbackSettings = defaultSettings(prepared);
    const settings = stored.checkpoint?.settings ?? fallbackSettings;
    const characterCount =
      prepared === null ? 0 : countNarrationCharacters(prepared.spokenText);
    const preferredRatePlan = planNarrationRate(
      characterCount,
      settings.preferredCharactersPerMinute,
    );
    const estimatedDurationSeconds =
      characterCount === 0
        ? 0
        : (characterCount / settings.charactersPerMinute) * 60;
    const actualDurationFrames =
      stored.master?.durationFrames ?? stored.checkpoint?.draft?.durationFrames;
    const preview = this.previews.get(sourceId) ?? { status: "idle" as const };
    let status = narrationStatus(stored, prepared !== null);
    let draftReview: SourceNarrationSnapshot["draftReview"] = null;
    let draftProblem: SourceNarrationSnapshot["problem"] = null;
    if (status === "ready_to_lock" && stored.checkpoint !== null) {
      try {
        draftReview = await this.projectStore.inspectNarrationDraftReview(
          sourceId,
          stored.checkpoint.generationId,
        );
      } catch (error) {
        if (
          !(error instanceof ProductionProblem) ||
          ![
            "narration.artifact_invalid",
            "narration.draft_unavailable",
          ].includes(error.code)
        ) {
          throw error;
        }
        status = "failed";
        draftProblem = {
          code: error.code,
          retryable: true,
        };
      }
    }
    const snapshot: SourceNarrationSnapshot = {
      sourceId,
      status,
      ...(stored.checkpoint === null
        ? {}
        : { generationId: stored.checkpoint.generationId }),
      preTaskResubmissionAllowed: canResubmitPreTaskFailureNarration(
        stored,
        currentNarrationConfigurationSha256(prepared, stored.checkpoint),
      ),
      preTaskConfigurationCorrectionAllowed:
        isNarrationPreTaskConfigurationCorrectionAllowed(
          stored.synthesis.problem?.code,
          stored.checkpoint,
        ),
      existingDownloadRetryAllowed: retryableExistingNarrationDownload(
        stored,
        prepared,
        currentNarrationConfigurationSha256(prepared, stored.checkpoint),
      ) !== null,
      pronunciationDictionary: pronunciationLexicon.entries,
      settings,
      estimatedDurationSeconds,
      usedFallback:
        characterCount > 0 &&
        preferredRatePlan.usedFallback &&
        settings.charactersPerMinute === 300,
      manualPaddingGap:
        actualDurationFrames === undefined
          ? null
          : calculateManualPaddingGap(actualDurationFrames),
      master: stored.master,
      draftReview,
      problem:
        draftProblem ??
        (stored.synthesis.problem === undefined
          ? null
          : {
              code: stored.synthesis.problem.code,
              retryable: stored.synthesis.problem.retryable,
            }),
      preview: previewProjection(preview),
    };
    return snapshot;
  }

  inspectPreviewAudio(sourceId: string): NarrationPreviewAudio {
    const preview = this.previews.get(sourceId);
    if (preview?.status !== "ready" || preview.artifact === undefined) {
      throw new ProductionProblem(
        "narration.preview_unavailable",
        "No narration preview audio is ready.",
        { retryable: true },
      );
    }
    return {
      mediaType: preview.artifact.mediaType,
      audioBytes: Uint8Array.from(preview.artifact.audioBytes),
    };
  }

  async resume(sourceIds?: readonly string[]): Promise<void> {
    if (this.options.adapter === undefined) {
      return;
    }
    const tasks =
      await this.projectStore.inspectResumableNarrationTasks(sourceIds);
    const uncertainSourceIds = tasks
      .filter(({ checkpoint }) => checkpoint?.phase === "submitting")
      .map(({ sourceId }) => sourceId);
    if (uncertainSourceIds.length > 0) {
      await this.projectStore.markInterruptedNarrationSubmissions(
        uncertainSourceIds,
        {
          code: "narration.submission_uncertain",
          retryable: false,
        },
      );
      uncertainSourceIds.forEach((sourceId) =>
        this.emit("narration.generation.failed", sourceId),
      );
    }
    const missingCheckpointSourceIds = tasks
      .filter(({ checkpoint }) => checkpoint === null)
      .map(({ sourceId }) => sourceId);
    if (missingCheckpointSourceIds.length > 0) {
      await this.projectStore.markInterruptedNarrationSubmissions(
        missingCheckpointSourceIds,
        {
          code: "narration.checkpoint_invalid",
          retryable: false,
        },
      );
      missingCheckpointSourceIds.forEach((sourceId) =>
        this.emit("narration.generation.failed", sourceId),
      );
    }
    for (const { sourceId, checkpoint } of tasks) {
      if (checkpoint === null || checkpoint.phase === "submitting") {
        continue;
      }
      if (!(await this.isResumableCheckpointCurrent(sourceId, checkpoint))) {
        continue;
      }
      this.launch(sourceId, checkpoint, narrationInputHashes(checkpoint));
      this.emit("narration.generation.resumed", sourceId);
    }
  }

  private async isResumableCheckpointCurrent(
    sourceId: string,
    checkpoint: NarrationGenerationCheckpoint,
  ): Promise<boolean> {
    let prepared: PreparedNarrationInput;
    try {
      prepared = await this.projectStore.prepareNarrationInput(
        sourceId,
        checkpoint.sourceSha256,
      );
    } catch (error) {
      if (
        error instanceof ProductionProblem &&
        (error.code === "source.analysis_required" ||
          error.code === "source.changed")
      ) {
        return false;
      }
      throw error;
    }
    return (
      prepared.sourceSha256 === checkpoint.sourceSha256 &&
      prepared.analysisSha256 === checkpoint.analysisSha256 &&
      prepared.spokenTextSha256 === checkpoint.spokenTextSha256
    );
  }

  async stop(): Promise<void> {
    const active = [...this.activeTasks.entries()];
    const previews = [...this.activePreviews.values()];
    const voicePreviews = [...this.activeVoicePreviews.values()];
    const retimes = [...this.activeRetimes.values()];
    active.forEach(([sourceId, { controller }]) => {
      this.suspendingSources.add(sourceId);
      controller.abort();
    });
    previews.forEach(({ controller }) => controller.abort());
    voicePreviews.forEach(({ controller }) => controller.abort());
    retimes.forEach(({ controller }) => controller.abort());
    await Promise.all([
      ...active.map(([, { promise }]) => promise),
      ...previews.map(({ promise }) => promise),
      ...voicePreviews.map(({ promise }) => promise),
      ...retimes.map(({ promise }) => promise),
    ]);
    active.forEach(([sourceId]) => this.suspendingSources.delete(sourceId));
    this.previews.clear();
  }

  private launch(
    sourceId: string,
    checkpoint: NarrationGenerationCheckpoint,
    inputHashes: DagNarrationGenerationInputHashes,
    request?: NarrationSynthesisRequest,
  ): void {
    if (this.activeTasks.has(sourceId)) {
      return;
    }
    const controller = new AbortController();
    const promise = this.run(
      sourceId,
      checkpoint,
      inputHashes,
      controller.signal,
      request,
    ).finally(() => {
      if (this.activeTasks.get(sourceId)?.controller === controller) {
        this.activeTasks.delete(sourceId);
      }
    });
    this.activeTasks.set(sourceId, { controller, promise });
  }

  private async run(
    sourceId: string,
    initialCheckpoint: NarrationGenerationCheckpoint,
    inputHashes: DagNarrationGenerationInputHashes,
    signal: AbortSignal,
    request?: NarrationSynthesisRequest,
  ): Promise<void> {
    let releaseWorkSlot: (() => void) | null = null;
    let checkpoint = initialCheckpoint;
    let providerTaskCheckpointPending = false;
    try {
      releaseWorkSlot = await this.formalWorkLimiter.acquire(signal);
      const adapter = this.requireAdapter();
      if (checkpoint.phase === "submitting") {
        if (request === undefined) {
          throw new ProductionProblem(
            "narration.interrupted_before_checkpoint",
            "The narration task stopped before its provider identifier was saved.",
            { retryable: true },
          );
        }
        const submission = await adapter.submit(request, { signal });
        providerTaskCheckpointPending = true;
        checkpoint = assertNarrationGenerationCheckpoint({
          ...checkpoint,
          phase: "polling",
          providerTaskId: submission.taskId,
        });
        try {
          await this.projectStore.updateNarrationCheckpoint(
            sourceId,
            checkpoint,
          );
        } catch (error) {
          const persisted =
            await this.projectStore.inspectNarrationState(sourceId);
          if (!isPersistedProviderTaskCheckpoint(persisted, checkpoint)) {
            throw error;
          }
        }
        providerTaskCheckpointPending = false;
        this.emit("narration.generation.processing", sourceId);
      }

      if (checkpoint.phase === "polling") {
        const taskId = checkpoint.providerTaskId!;
        while (true) {
          const status = await adapter.query(taskId, { signal });
          if (status.status === "processing") {
            await waitForPoll(this.pollIntervalMs, signal);
            continue;
          }
          if (status.status !== "succeeded") {
            throw new ProductionProblem(
              status.status === "expired"
                ? "narration.provider_task_expired"
                : "narration.provider_task_failed",
              "The narration provider did not complete the task.",
              { retryable: status.retryable },
            );
          }
          checkpoint = assertNarrationGenerationCheckpoint({
            ...checkpoint,
            phase: "downloading",
            providerFileId: status.fileId,
          });
          await this.projectStore.updateNarrationCheckpoint(
            sourceId,
            checkpoint,
          );
          this.emit("narration.generation.downloading", sourceId);
          break;
        }
      }

      if (checkpoint.phase === "downloading") {
        const artifact = await adapter.download(checkpoint.providerFileId!, {
          signal,
        });
        throwIfNarrationCancelled(signal);
        await this.projectStore.persistNarrationDraft(
          sourceId,
          inputHashes,
          checkpoint,
          artifact,
          { signal },
        );
        this.emit("narration.generation.ready_to_lock", sourceId);
      }
    } catch (error) {
      const problem = providerTaskCheckpointPending
        ? { code: "narration.submission_uncertain", retryable: false }
        : narrationProblem(error);
      if (signal.aborted && this.suspendingSources.has(sourceId)) {
        this.emit("narration.generation.suspended", sourceId);
        return;
      }
      try {
        if (problem.code === "narration.submission_uncertain") {
          await this.projectStore.markNarrationFailed(sourceId, problem);
          this.emit("narration.generation.failed", sourceId);
        } else if (
          signal.aborted ||
          problem.code === "narration.request_cancelled"
        ) {
          await this.projectStore.markNarrationCancelled(sourceId, {
            code: "narration.request_cancelled",
            retryable: true,
          });
          this.emit("narration.generation.cancelled", sourceId);
        } else {
          await this.projectStore.markNarrationFailed(sourceId, problem);
          this.emit("narration.generation.failed", sourceId);
        }
      } catch {
        // The project may have been invalidated by a newer user action.
      }
    } finally {
      releaseWorkSlot?.();
    }
  }

  private requireAdapter(): NarrationAdapter {
    if (this.options.adapter === undefined) {
      throw new ProductionProblem(
        "narration.provider_unavailable",
        "No narration provider is available.",
        { retryable: true },
      );
    }
    return this.options.adapter;
  }

  private emit(type: string, sourceId: string): void {
    this.options.emit?.(type, sourceId);
  }
}

const narrationVoicePreviewText =
  "风从山门掠过，故事从这一刻开始。且听我慢慢道来。";

interface NarrationWorkWaiter {
  signal: AbortSignal;
  grant(): void;
  cancel(): void;
}

class AbortableNarrationWorkLimiter {
  readonly #waiters: NarrationWorkWaiter[] = [];
  #active = 0;

  constructor(readonly maximumActive: number) {
    if (!Number.isSafeInteger(maximumActive) || maximumActive <= 0) {
      throw new RangeError("maximumActive must be a positive safe integer.");
    }
  }

  acquire(signal: AbortSignal): Promise<() => void> {
    throwIfNarrationCancelled(signal);
    if (this.#active < this.maximumActive) {
      this.#active += 1;
      return Promise.resolve(this.#releaseFunction());
    }
    return new Promise<() => void>((resolve, reject) => {
      let waiting = true;
      let waiter!: NarrationWorkWaiter;
      const cleanup = () => signal.removeEventListener("abort", onAbort);
      const onAbort = () => {
        if (!waiting) {
          return;
        }
        waiting = false;
        cleanup();
        reject(
          new NarrationAdapterProblem("narration.request_cancelled", true),
        );
      };
      waiter = {
        signal,
        grant: () => {
          if (!waiting) {
            return;
          }
          waiting = false;
          cleanup();
          this.#active += 1;
          resolve(this.#releaseFunction());
        },
        cancel: onAbort,
      };
      this.#waiters.push(waiter);
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
      }
    });
  }

  #releaseFunction(): () => void {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.#active -= 1;
      while (this.#waiters.length > 0) {
        const waiter = this.#waiters.shift()!;
        if (waiter.signal.aborted) {
          waiter.cancel();
          continue;
        }
        waiter.grant();
        break;
      }
    };
  }
}

function narrationSettings(
  prepared: PreparedNarrationInput,
  input: NarrationGenerationRequest,
): NarrationProductionSettings {
  if (
    !Number.isSafeInteger(input.preferredCharactersPerMinute) ||
    input.preferredCharactersPerMinute < 300 ||
    input.preferredCharactersPerMinute > 500
  ) {
    throw new ProductionProblem(
      "narration.settings_invalid",
      "The narration speed setting is invalid.",
    );
  }
  const ratePlan = planNarrationRate(
    countNarrationCharacters(prepared.spokenText),
    input.preferredCharactersPerMinute,
  );
  const settings = createNarrationProductionSettings({
    model: prepared.model,
    voice: input.voice,
    preferredCharactersPerMinute: input.preferredCharactersPerMinute,
    charactersPerMinute: ratePlan.charactersPerMinute,
    pausesSeconds: input.pausesSeconds,
    pronunciationDictionary: input.pronunciationDictionary,
  });
  assertNarrationGenerationCheckpoint({
    schemaVersion: 1,
    generationId: "narration_generation_validation",
    phase: "submitting",
    sourceSha256: "0".repeat(64),
    analysisSha256: "1".repeat(64),
    spokenTextSha256: "2".repeat(64),
    configurationSha256: "3".repeat(64),
    settings,
  });
  return settings;
}

function defaultSettings(
  prepared: PreparedNarrationInput | null,
): NarrationProductionSettings {
  const charactersPerMinute =
    prepared === null
      ? DEFAULT_NARRATION_SETTINGS.charactersPerMinute
      : planNarrationRate(
          countNarrationCharacters(prepared.spokenText),
          DEFAULT_NARRATION_SETTINGS.charactersPerMinute,
        ).charactersPerMinute;
  return createNarrationProductionSettings({
    model: prepared?.model ?? DEFAULT_NARRATION_MODEL,
    voice: prepared?.defaultVoice ?? {
      id: "Chinese (Mandarin)_Gentleman",
      gender: "male",
    },
    preferredCharactersPerMinute:
      DEFAULT_NARRATION_SETTINGS.charactersPerMinute,
    charactersPerMinute,
    pausesSeconds: DEFAULT_NARRATION_SETTINGS.pausesSeconds,
  });
}

function createNarrationProductionSettings(input: {
  model: string;
  voice: NarrationProductionSettings["voice"];
  preferredCharactersPerMinute: number;
  charactersPerMinute: number;
  pausesSeconds: NarrationProductionSettings["pausesSeconds"];
  pronunciationDictionary?: NarrationProductionSettings["pronunciationDictionary"];
  audio?: NarrationProductionSettings["audio"];
}): NarrationProductionSettings {
  return {
    provider: "minimax",
    model: input.model,
    voice: {
      id: input.voice.id,
      gender: input.voice.gender,
    },
    preferredCharactersPerMinute: input.preferredCharactersPerMinute,
    charactersPerMinute: input.charactersPerMinute,
    pausesSeconds: {
      intraSentence: input.pausesSeconds.intraSentence,
      interSentence: input.pausesSeconds.interSentence,
      paragraph: input.pausesSeconds.paragraph,
    },
    ...(input.pronunciationDictionary === undefined
      ? {}
      : {
          pronunciationDictionary: input.pronunciationDictionary.map(
            ({ term, pronunciation }) => ({ term, pronunciation }),
          ),
        }),
    audio: {
      format: input.audio?.format ?? defaultAudioSettings.format,
      mediaType: input.audio?.mediaType ?? defaultAudioSettings.mediaType,
      sampleRateHz: input.audio?.sampleRateHz ?? defaultAudioSettings.sampleRateHz,
      bitrateBitsPerSecond:
        input.audio?.bitrateBitsPerSecond ??
        defaultAudioSettings.bitrateBitsPerSecond,
      channels: input.audio?.channels ?? defaultAudioSettings.channels,
    },
  };
}

function synthesisRequest(
  text: string,
  settings: NarrationProductionSettings,
): NarrationSynthesisRequest {
  return {
    text,
    model: settings.model,
    voiceId: settings.voice.id,
    language: "zh-CN",
    charactersPerMinute: settings.charactersPerMinute,
    pausesSeconds: { ...settings.pausesSeconds },
    ...(settings.pronunciationDictionary === undefined
      ? {}
      : {
          pronunciationDictionary: settings.pronunciationDictionary.map(
            ({ term, pronunciation }) => ({ term, pronunciation }),
          ),
        }),
    audio: {
      format: settings.audio.format,
      sampleRateHz: settings.audio.sampleRateHz,
      bitrateBitsPerSecond: settings.audio.bitrateBitsPerSecond,
      channels: settings.audio.channels,
    },
  };
}

function narrationInputHashes(
  checkpoint: NarrationGenerationCheckpoint,
): DagNarrationGenerationInputHashes {
  return {
    source_sha256: checkpoint.sourceSha256,
    analysis_sha256: checkpoint.analysisSha256,
    narration_text_sha256: checkpoint.spokenTextSha256,
    narration_configuration_sha256: checkpoint.configurationSha256,
  };
}

function uncertainNarrationGenerationId(
  stored: Awaited<ReturnType<ProjectStore["inspectNarrationState"]>>,
): string | null {
  return stored.synthesis.status === "failed" &&
    stored.synthesis.problem?.code === "narration.submission_uncertain" &&
    stored.checkpoint !== null
    ? stored.checkpoint.generationId
    : null;
}

function canResubmitPreTaskFailureNarration(
  stored: Awaited<ReturnType<ProjectStore["inspectNarrationState"]>>,
  nextConfigurationSha256?: string,
): boolean {
  return (
    stored.synthesis.status === "failed" &&
    canRestartNarrationBeforeProviderTask(
      stored.synthesis.problem?.code,
      stored.checkpoint,
      nextConfigurationSha256,
    )
  );
}

function retryableExistingNarrationDownload(
  stored: Awaited<ReturnType<ProjectStore["inspectNarrationState"]>>,
  prepared: PreparedNarrationInput | null,
  nextConfigurationSha256: string | undefined,
): NarrationGenerationCheckpoint | null {
  const checkpoint = stored.checkpoint;
  if (
    stored.master !== null ||
    !["failed", "cancelled"].includes(stored.synthesis.status) ||
    prepared === null ||
    checkpoint === null ||
    !canRetryExistingNarrationDownload(
      checkpoint,
      nextConfigurationSha256,
    ) ||
    checkpoint.sourceSha256 !== prepared.sourceSha256 ||
    checkpoint.analysisSha256 !== prepared.analysisSha256 ||
    checkpoint.spokenTextSha256 !== prepared.spokenTextSha256
  ) {
    return null;
  }
  const inputHashes = narrationInputHashes(checkpoint);
  return exactNarrationInputHashes(stored.synthesis.inputHashes, inputHashes)
    ? checkpoint
    : null;
}

function exactNarrationInputHashes(
  actual: Readonly<Record<string, string>>,
  expected: DagNarrationGenerationInputHashes,
): boolean {
  const expectedEntries = Object.entries(expected);
  return (
    Object.keys(actual).length === expectedEntries.length &&
    expectedEntries.every(([key, value]) => actual[key] === value)
  );
}

function currentNarrationConfigurationSha256(
  prepared: PreparedNarrationInput | null,
  checkpoint: NarrationGenerationCheckpoint | null,
): string | undefined {
  if (prepared === null || checkpoint === null) {
    return undefined;
  }
  return sha256Canonical(
    createNarrationProductionSettings({
      model: prepared.model,
      voice: checkpoint.settings.voice,
      preferredCharactersPerMinute:
        checkpoint.settings.preferredCharactersPerMinute,
      charactersPerMinute: checkpoint.settings.charactersPerMinute,
      pausesSeconds: checkpoint.settings.pausesSeconds,
      pronunciationDictionary: checkpoint.settings.pronunciationDictionary,
      audio: checkpoint.settings.audio,
    }),
  );
}

function isPersistedProviderTaskCheckpoint(
  stored: Awaited<ReturnType<ProjectStore["inspectNarrationState"]>>,
  expected: NarrationGenerationCheckpoint,
): boolean {
  const actual = stored.checkpoint;
  return (
    stored.synthesis.status === "running" &&
    expected.phase === "polling" &&
    actual?.phase === "polling" &&
    actual.generationId === expected.generationId &&
    actual.providerTaskId === expected.providerTaskId &&
    actual.sourceSha256 === expected.sourceSha256 &&
    actual.analysisSha256 === expected.analysisSha256 &&
    actual.spokenTextSha256 === expected.spokenTextSha256 &&
    actual.configurationSha256 === expected.configurationSha256
  );
}

function narrationStatus(
  stored: Awaited<ReturnType<ProjectStore["inspectNarrationState"]>>,
  inputReady: boolean,
): SourceNarrationStatus {
  if (stored.master !== null) {
    return "locked";
  }
  switch (stored.synthesis.status) {
    case "running":
      switch (stored.checkpoint?.phase) {
        case "submitting":
          return "submitting";
        case "polling":
          return "processing";
        case "downloading":
          return "downloading";
        case "downloaded":
          return "ready_to_lock";
        case undefined:
          return "failed";
      }
    case "succeeded":
      return stored.lock?.status === "succeeded" ? "locked" : "ready_to_lock";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "stale":
      return "stale";
    case "pending":
    case "ready":
    case "waiting_for_user":
    case "skipped":
      return inputReady ? "ready" : "not_ready";
  }
}

function previewProjection(
  state: NarrationPreviewState,
): SourceNarrationSnapshot["preview"] {
  if (state.status === "ready" && state.artifact !== undefined) {
    return {
      status: "ready",
      ...(state.settings === undefined
        ? {}
        : { settings: structuredClone(state.settings) }),
      mediaType: state.artifact.mediaType,
      durationMilliseconds: state.artifact.durationMilliseconds,
    };
  }
  if (state.status === "failed" && state.problem !== undefined) {
    return {
      status: "failed",
      ...(state.settings === undefined
        ? {}
        : { settings: structuredClone(state.settings) }),
      problem: { ...state.problem },
    };
  }
  return {
    status: state.status,
    ...(state.settings === undefined
      ? {}
      : { settings: structuredClone(state.settings) }),
  };
}

function previewExcerpt(text: string): string {
  const excerpt = [...text.trim()].slice(0, 240).join("").trim();
  if (excerpt.length === 0) {
    throw new ProductionProblem(
      "narration.request_invalid",
      "The narration preview has no speakable text.",
    );
  }
  return excerpt;
}

function narrationProblem(error: unknown): {
  code: string;
  retryable: boolean;
} {
  if (error instanceof NarrationAdapterProblem) {
    return { code: error.code, retryable: error.retryable };
  }
  if (error instanceof ProductionProblem) {
    return { code: error.code, retryable: error.retryable ?? true };
  }
  return { code: "narration.failed", retryable: true };
}

function previewStaleProblem(cause?: unknown): ProductionProblem {
  return new ProductionProblem(
    "narration.preview_stale",
    "The narration preview inputs changed before it completed.",
    { ...(cause === undefined ? {} : { cause }), retryable: true },
  );
}

function sha256Canonical(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function waitForPoll(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(
      new NarrationAdapterProblem("narration.request_cancelled", true),
    );
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(new NarrationAdapterProblem("narration.request_cancelled", true));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

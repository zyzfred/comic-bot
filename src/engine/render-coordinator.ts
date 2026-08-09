import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  RenderAdapterProblem,
  type RenderAdapter,
} from "../render/render-adapter";
import type {
  PreparedEpisodeFinalTimeline,
  ProjectStore,
  StagedEpisodeVideoRender,
  StoredEpisodeRenderState,
  StoredEpisodeRenderOutput,
} from "../project-store/project-store";
import { RenderContractProblem } from "../shared/render-contract";
import type {
  CancelEpisodeRenderInput,
  EpisodeRenderMediaReference,
  EpisodeRenderSnapshot,
  StartEpisodeRenderInput,
} from "../shared/render-api";
import { ProductionProblem } from "./production-engine";

interface ActiveRender {
  readonly runId: string;
  readonly episodeId: string;
  readonly target: "preview" | "final";
  readonly abortController: AbortController;
  readonly completion: Promise<void>;
  readonly finish: () => void;
  stagingDirectory: string | null;
  staged: StagedEpisodeVideoRender | null;
  completedShotIds: Set<string>;
  phase: "preparing" | "running";
  began: boolean;
}

interface TerminalRenderRecoveryProjection {
  readonly episodeId: string;
  readonly target: "preview" | "final";
  readonly status: "failed" | "cancelled";
  readonly problem: Readonly<{ code: string; retryable: boolean }>;
}

export class RenderCoordinator {
  private active: ActiveRender | null = null;
  private lifecycleRevision = 0;
  private readonly terminalRecoveries = new Map<
    string,
    TerminalRenderRecoveryProjection
  >();

  constructor(
    private readonly projectStore: ProjectStore,
    private readonly adapter: RenderAdapter | undefined,
    private readonly emit: (
      type: string,
      episodeId: string,
      sourceId?: string,
    ) => void = () => undefined,
  ) {}

  async start(input: StartEpisodeRenderInput, runId: string): Promise<void> {
    if (this.active !== null) {
      throw new ProductionProblem(
        this.active.episodeId === input.episodeId
          ? "render.already_running"
          : "render.project_busy",
        "A video render is already running for this Project.",
        { retryable: true },
      );
    }
    const adapter = this.adapter;
    if (adapter === undefined) {
      throw new ProductionProblem(
        "render.tools_missing",
        "Local video rendering tools are unavailable.",
        { retryable: true },
      );
    }

    const deferred = completionDeferred();
    const active: ActiveRender = {
      runId,
      episodeId: input.episodeId,
      target: input.target,
      abortController: new AbortController(),
      completion: deferred.promise,
      finish: deferred.resolve,
      stagingDirectory: null,
      staged: null,
      completedShotIds: new Set<string>(),
      phase: "preparing",
      began: false,
    };
    this.active = active;
    this.lifecycleRevision += 1;
    void this.prepareAndDrive(active, input, adapter);
  }

  async cancel(input: CancelEpisodeRenderInput): Promise<void> {
    const active = this.active;
    if (active === null) {
      throw new ProductionProblem(
        "render.not_running",
        "No video render is currently running.",
      );
    }
    if (active.episodeId !== input.episodeId || active.runId !== input.runId) {
      throw new ProductionProblem(
        "render.run_conflict",
        "The requested video render is no longer current.",
      );
    }
    this.abort(active);
    await active.completion;
  }

  async inspect(episodeId: string): Promise<EpisodeRenderSnapshot> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const snapshot = await this.inspectAtLifecycleRevision(episodeId);
      if (snapshot !== null) return snapshot;
    }
    throw new ProductionProblem(
      "render.authority_changed",
      "The video render changed while it was inspected.",
      { retryable: true },
    );
  }

  private async inspectAtLifecycleRevision(
    episodeId: string,
  ): Promise<EpisodeRenderSnapshot | null> {
    const lifecycleRevision = this.lifecycleRevision;
    const active = this.active?.episodeId === episodeId ? this.active : null;
    const activeProjection =
      active === null
        ? null
        : {
            runId: active.runId,
            target: active.target,
            phase: active.phase,
            completedShotCount: active.completedShotIds.size,
            finalTimeline: active.staged?.finalTimeline.document ?? null,
          };
    const terminalRecovery =
      activeProjection === null
        ? (this.terminalRecoveries.get(episodeId) ?? null)
        : null;
    const timelineBundle =
      await this.projectStore.readEpisodeTimelineBundle(episodeId);
    let state = await this.projectStore.inspectEpisodeRender(episodeId);
    if (
      activeProjection === null &&
      (await this.reconcileStoredRuntimeAuthority(state))
    ) {
      state = await this.projectStore.inspectEpisodeRender(episodeId);
    }
    if (lifecycleRevision !== this.lifecycleRevision) return null;
    if (
      state.projectRevision !== this.projectStore.inspect().revision ||
      state.timelineRevision !== timelineBundle.timeline.revision
    ) {
      throw new ProductionProblem(
        "render.authority_changed",
        "The Episode changed while video rendering was inspected.",
        { retryable: true },
      );
    }
    const finalTimeline =
      activeProjection?.finalTimeline ?? state.finalTimeline?.document ?? null;
    const warning = state.warning;
    const storedCompletedShotCount =
      finalTimeline !== null && (state.preview !== null || state.final !== null)
        ? finalTimeline.shots.length
        : state.completedShotCount;
    const problem =
      activeProjection !== null
        ? null
        : (terminalRecovery?.problem ??
          (state.problem === null
            ? null
            : {
                code: state.problem.code,
                retryable: state.problem.retryable,
              }));
    return {
      projectRevision: state.projectRevision,
      timelineRevision: state.timelineRevision,
      episodeId,
      runId: activeProjection?.runId ?? null,
      status:
        activeProjection?.phase ?? terminalRecovery?.status ?? state.status,
      activeTarget:
        activeProjection?.target ??
        (terminalRecovery === null && state.status === "running"
          ? state.activeTarget
          : null),
      retryTarget:
        activeProjection === null
          ? (terminalRecovery?.target ?? state.retryTarget)
          : null,
      completedShotCount:
        activeProjection === null
          ? storedCompletedShotCount
          : Math.max(
              storedCompletedShotCount,
              activeProjection.completedShotCount,
            ),
      totalShotCount: finalTimeline?.shots.length ?? 0,
      finalTimeline:
        finalTimeline === null
          ? null
          : {
              revision: finalTimeline.revision,
              durationFrames: finalTimeline.durationFrames,
              fps: finalTimeline.fps,
              width: finalTimeline.width,
              height: finalTimeline.height,
              subtitleCount: timelineBundle.timeline.subtitleEvents.length,
              shotCount: finalTimeline.shots.length,
            },
      preview: outputSummary(state.preview),
      final: outputSummary(state.final),
      warning:
        warning === null
          ? null
          : {
              code: warning.code,
              frames: warning.manualPaddingFrames,
              seconds: warning.manualPaddingFrames / 30,
              blocking: false,
            },
      problem,
    };
  }

  async inspectMedia(
    episodeId: string,
    kind: "preview" | "final",
  ): Promise<EpisodeRenderMediaReference> {
    await this.ensureStoredRuntimeAuthority(episodeId);
    return {
      ...(await this.projectStore.inspectEpisodeRenderMedia(episodeId, kind)),
      mediaType: "video/mp4",
    };
  }

  async ensureStoredRuntimeAuthority(episodeId: string): Promise<void> {
    if (this.adapter?.runtimeAuthorityAvailable === false) {
      throw new ProductionProblem(
        "render.tools_missing",
        "Local video rendering tools are unavailable.",
        { retryable: true },
      );
    }
    const state = await this.projectStore.inspectEpisodeRender(episodeId);
    await this.reconcileStoredRuntimeAuthority(state);
  }

  /** ProjectStore.open reconciles interrupted running nodes to retryable state. */
  async resume(): Promise<void> {
    if (this.active !== null) {
      throw new ProductionProblem(
        "render.project_busy",
        "A video render is already running for this Project.",
        { retryable: true },
      );
    }
    this.terminalRecoveries.clear();
  }

  async stop(): Promise<void> {
    const active = this.active;
    if (active === null) return;
    this.abort(active);
    await active.completion;
  }

  private async prepareAndDrive(
    active: ActiveRender,
    input: StartEpisodeRenderInput,
    adapter: RenderAdapter,
  ): Promise<void> {
    let sourceId: string | undefined;
    try {
      const prepared = await this.projectStore.compileEpisodeFinalTimeline({
        episodeId: input.episodeId,
        expectedProjectRevision: input.expectedProjectRevision,
        expectedTimelineRevision: input.expectedTimelineRevision,
        expectedCandidateManifestRevision:
          input.expectedCandidateManifestRevision,
        expectedSelectionManifestRevision:
          input.expectedSelectionManifestRevision,
      });
      sourceId = prepared.sourceId;
      this.assertCurrent(active);
      throwIfAborted(active.abortController.signal);

      const stagingDirectory = await mkdtemp(
        join(tmpdir(), "static-comic-render-"),
      );
      active.stagingDirectory = stagingDirectory;
      throwIfAborted(active.abortController.signal);
      const staged = await this.projectStore.stageEpisodeVideoRender({
        prepared,
        target: input.target,
        stagingDirectory,
        adapterFingerprintSha256: adapterFingerprint(adapter),
        renderConfigurationSha256: renderConfigurationSha256(
          prepared.finalTimeline.document,
        ),
        signal: active.abortController.signal,
      });
      active.staged = staged;
      this.assertCurrent(active);
      throwIfAborted(active.abortController.signal);
      await this.projectStore.beginEpisodeVideoRender(staged);
      active.began = true;
      throwIfAborted(active.abortController.signal);
      this.terminalRecoveries.delete(active.episodeId);
      active.phase = "running";
      this.emitEvent(
        "episode.render.started",
        active.episodeId,
        prepared.sourceId,
      );
      await this.drive(active);
      return;
    } catch (error) {
      const cancelled =
        active.abortController.signal.aborted ||
        (error instanceof RenderAdapterProblem &&
          error.code === "render.aborted");
      const problem = renderProductionProblem(error);
      try {
        if (active.began && active.staged !== null) {
          if (cancelled) {
            await this.persistCancellation(active.staged);
          } else {
            await this.persistFailure(active.staged, problem);
          }
        } else {
          this.terminalRecoveries.set(active.episodeId, {
            episodeId: active.episodeId,
            target: active.target,
            status: cancelled ? "cancelled" : "failed",
            problem: cancelled
              ? { code: "render.cancelled", retryable: true }
              : {
                  code: persistedRenderProblemCode(problem.code),
                  retryable: problem.retryable ?? true,
                },
          });
        }
      } finally {
        await this.release(active);
      }
      this.emitEvent(
        cancelled ? "episode.render.cancelled" : "episode.render.failed",
        active.episodeId,
        sourceId,
      );
    }
  }

  private async drive(active: ActiveRender): Promise<void> {
    const staged = active.staged;
    const adapter = this.adapter;
    if (staged === null || adapter === undefined) {
      this.terminalRecoveries.set(active.episodeId, {
        episodeId: active.episodeId,
        target: active.target,
        status: "failed",
        problem: { code: "render.failed", retryable: true },
      });
      await this.release(active);
      this.emitEvent("episode.render.failed", active.episodeId);
      return;
    }
    let terminalEvent = "episode.render.failed";
    try {
      const output = await adapter.render(
        {
          ...staged.request,
          onIntermediate: async (artifact) => {
            await this.projectStore.persistEpisodeRenderIntermediate(
              staged,
              artifact,
            );
            if (!active.completedShotIds.has(artifact.shotId)) {
              active.completedShotIds.add(artifact.shotId);
              this.emitEvent(
                "episode.render.progress",
                active.episodeId,
                staged.sourceId,
              );
            }
          },
        },
        active.abortController.signal,
      );
      throwIfAborted(active.abortController.signal);
      await this.projectStore.publishEpisodeVideoRender({ staged, output });
      terminalEvent = "episode.render.completed";
    } catch (error) {
      const cancelled =
        active.abortController.signal.aborted ||
        (error instanceof RenderAdapterProblem &&
          error.code === "render.aborted");
      if (cancelled) {
        await this.persistCancellation(staged);
        terminalEvent = "episode.render.cancelled";
      } else {
        const problem = renderProductionProblem(error);
        await this.persistFailure(staged, problem);
      }
    } finally {
      await this.release(active);
    }
    this.emitEvent(terminalEvent, active.episodeId, staged.sourceId);
  }

  private async persistFailure(
    staged: StagedEpisodeVideoRender,
    problem: ProductionProblem,
  ): Promise<void> {
    const projectedProblem = {
      code: persistedRenderProblemCode(problem.code),
      retryable: problem.retryable ?? true,
    };
    try {
      await this.projectStore.failEpisodeVideoRender(staged, projectedProblem);
      this.terminalRecoveries.delete(staged.episodeId);
    } catch {
      this.terminalRecoveries.set(staged.episodeId, {
        episodeId: staged.episodeId,
        target: staged.target,
        status: "failed",
        problem: projectedProblem,
      });
    }
  }

  private async persistCancellation(
    staged: StagedEpisodeVideoRender,
  ): Promise<void> {
    try {
      await this.projectStore.cancelEpisodeVideoRender(staged);
      this.terminalRecoveries.delete(staged.episodeId);
    } catch {
      this.terminalRecoveries.set(staged.episodeId, {
        episodeId: staged.episodeId,
        target: staged.target,
        status: "cancelled",
        problem: { code: "render.interrupted", retryable: true },
      });
    }
  }

  private abort(active: ActiveRender): void {
    active.abortController.abort();
  }

  private emitEvent(type: string, episodeId: string, sourceId?: string): void {
    try {
      this.emit(type, episodeId, sourceId);
    } catch {
      // Observability must never change the render's persisted outcome.
    }
  }

  private assertCurrent(active: ActiveRender): void {
    if (this.active !== active) {
      throw new ProductionProblem(
        "render.run_conflict",
        "The requested video render is no longer current.",
      );
    }
  }

  private async release(active: ActiveRender): Promise<void> {
    try {
      if (active.stagingDirectory !== null) {
        await rm(active.stagingDirectory, { recursive: true, force: true });
      }
    } catch {
      // A temporary-directory cleanup failure must not strand cancellation.
    } finally {
      if (this.active === active) {
        this.active = null;
        this.lifecycleRevision += 1;
      }
      active.finish();
    }
  }

  private async reconcileStoredRuntimeAuthority(
    state: StoredEpisodeRenderState,
  ): Promise<boolean> {
    const adapter = this.adapter;
    if (
      adapter === undefined ||
      adapter.runtimeAuthorityAvailable === false ||
      state.finalTimeline === null
    ) {
      return false;
    }
    return this.projectStore.reconcileEpisodeRenderRuntimeAuthority({
      episodeId: state.episodeId,
      expectedFinalTimelineSha256: state.finalTimeline.sha256,
      adapterFingerprintSha256: adapterFingerprint(adapter),
      renderConfigurationSha256: renderConfigurationSha256(
        state.finalTimeline.document,
      ),
    });
  }
}

function outputSummary(
  output: StoredEpisodeRenderOutput | null,
): EpisodeRenderSnapshot["preview"] {
  if (output === null) return null;
  return {
    kind: output.kind,
    sha256: output.sha256,
    bytes: output.bytes,
    frameCount: output.frameCount,
    fps: output.fps,
    width: output.width,
    height: output.height,
  };
}

function adapterFingerprint(adapter: RenderAdapter): string {
  return canonicalSha256({
    contract: "render-adapter/v1",
    renderVersion: adapter.renderVersion,
  });
}

function renderConfigurationSha256(
  timeline: PreparedEpisodeFinalTimeline["finalTimeline"]["document"],
): string {
  return canonicalSha256({
    contract: "render-configuration/v2",
    fps: timeline.fps,
    width: timeline.width,
    height: timeline.height,
    videoCodec: "h264",
    audioCodec: "aac",
    subtitleCodec: "mov_text",
    burnInSubtitles: true,
    subtitlePunctuation: "removed",
  });
}

const persistedRenderProblemCodes = new Set([
  "render.tools_missing",
  "render.request_invalid",
  "render.input_invalid",
  "render.inputs_missing",
  "render.inputs_changed",
  "render.intermediate_invalid",
  "render.intermediate_save_failed",
  "render.manifest_resource_limit",
  "render.output_invalid",
  "render.output_save_failed",
  "render.timeout",
  "render.output_limit",
  "render.contract_invalid",
  "render.authority_changed",
  "render.failed",
]);

function persistedRenderProblemCode(code: string): string {
  return persistedRenderProblemCodes.has(code) ? code : "render.failed";
}

function canonicalSha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new RenderAdapterProblem("render.aborted", true);
  }
}

function completionDeferred(): {
  promise: Promise<void>;
  resolve: () => void;
} {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function renderProductionProblem(error: unknown): ProductionProblem {
  if (error instanceof RenderAdapterProblem) {
    return new ProductionProblem(error.code, renderProblemMessage(error.code), {
      retryable: error.retryable,
    });
  }
  if (error instanceof RenderContractProblem) {
    return new ProductionProblem(
      "render.contract_invalid",
      "The video render inputs are not valid.",
      { retryable: false },
    );
  }
  if (error instanceof ProductionProblem) {
    if (error.code.startsWith("render.")) {
      return new ProductionProblem(
        error.code,
        renderProblemMessage(error.code),
        error.retryable === undefined
          ? undefined
          : { retryable: error.retryable },
      );
    }
    if (error.code.includes("revision") || error.code.includes("stale")) {
      return new ProductionProblem(
        "render.authority_changed",
        "The Episode changed before video rendering could start.",
        { retryable: true },
      );
    }
  }
  return new ProductionProblem(
    "render.failed",
    "The video could not be rendered.",
    { retryable: true },
  );
}

function renderProblemMessage(code: string): string {
  switch (code) {
    case "render.tools_missing":
      return "Local video rendering tools are unavailable.";
    case "render.inputs_missing":
    case "render.input_invalid":
      return "A selected image or another render input is unavailable.";
    case "render.aborted":
    case "render.cancelled":
      return "Video rendering was cancelled.";
    case "render.timeout":
      return "Video rendering took too long.";
    case "render.output_limit":
      return "The rendered video exceeded the safe size limit.";
    case "render.authority_changed":
      return "The Episode changed before video rendering could start.";
    default:
      return "The video could not be rendered.";
  }
}

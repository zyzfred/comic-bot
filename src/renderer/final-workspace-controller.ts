import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";

import type {
  FinalRenderTarget,
  FinalWorkspaceOperation,
  FinalWorkspaceSnapshot,
} from "./final-workspace";
import { isOpaqueFinalVideoUrl } from "./final-workspace";
import type {
  DesktopProductionEvent,
  DesktopProblem,
  StaticComicDesktopApi,
} from "../shared/desktop-api";
import type { EpisodeRenderSnapshot } from "../shared/render-api";
import type { EpisodeDeliverySnapshot } from "../shared/delivery-api";

export interface FinalWorkspaceProblem {
  code: string;
  retryable: boolean;
}

export type FinalWorkspaceClientResult<T> =
  | { ok: true; value: T }
  | { ok: false; problem: FinalWorkspaceProblem };

export interface FinalWorkspaceClient {
  load(
    episodeId: string,
  ): Promise<FinalWorkspaceClientResult<FinalWorkspaceSnapshot>>;
  start(
    snapshot: FinalWorkspaceSnapshot,
    target: FinalRenderTarget,
  ): Promise<FinalWorkspaceClientResult<FinalWorkspaceSnapshot>>;
  cancel(
    snapshot: FinalWorkspaceSnapshot,
  ): Promise<FinalWorkspaceClientResult<FinalWorkspaceSnapshot>>;
  loadVideo(
    snapshot: FinalWorkspaceSnapshot,
    target: FinalRenderTarget,
  ): Promise<FinalWorkspaceClientResult<{ mediaUrl: string }>>;
  revealVideo?(
    snapshot: FinalWorkspaceSnapshot,
    target: FinalRenderTarget,
  ): Promise<FinalWorkspaceClientResult<null>>;
  releaseVideo(mediaUrl: string): void | Promise<void>;
  loadDelivery?(
    snapshot: FinalWorkspaceSnapshot,
  ): Promise<FinalWorkspaceClientResult<EpisodeDeliverySnapshot>>;
  exportDelivery?(
    snapshot: FinalWorkspaceSnapshot,
  ): Promise<FinalWorkspaceClientResult<EpisodeDeliverySnapshot>>;
}

export interface FinalRenderSelectionAuthority {
  candidateManifestRevision: number | null;
  selectionManifestRevision: number | null;
}

export function shouldRefreshFinalWorkspaceForProductionEvent(
  event: DesktopProductionEvent,
  selectedEpisodeId: string | null,
): boolean {
  if (
    selectedEpisodeId === null ||
    (!event.type.startsWith("episode.render.") &&
      !event.type.startsWith("episode.delivery."))
  ) {
    return false;
  }
  return event.episodeId === undefined || event.episodeId === selectedEpisodeId;
}

type FinalRenderDesktopBoundary = Pick<
  StaticComicDesktopApi,
  | "getEpisodeRender"
  | "startEpisodeRender"
  | "cancelEpisodeRender"
  | "getEpisodeRenderVideo"
  | "revealEpisodeRenderVideo"
  | "releaseEpisodeRenderVideo"
  | "getEpisodeDelivery"
  | "exportEpisodeDelivery"
  | "onProductionEvent"
>;

export function createDesktopFinalWorkspaceClient(
  desktop: FinalRenderDesktopBoundary,
  selectionAuthority: () => FinalRenderSelectionAuthority,
): FinalWorkspaceClient {
  const rawSnapshots = new Map<string, EpisodeRenderSnapshot>();
  const adopt = (
    snapshot: EpisodeRenderSnapshot,
  ): FinalWorkspaceClientResult<FinalWorkspaceSnapshot> => {
    rawSnapshots.set(snapshot.episodeId, snapshot);
    return { ok: true, value: finalWorkspaceSnapshotFromRender(snapshot) };
  };
  return {
    load: async (episodeId) => {
      const result = await desktop.getEpisodeRender({ episodeId });
      return result.ok ? adopt(result.value) : finalClientFailure(result.problem);
    },
    start: async (snapshot, target) => {
      const raw = rawSnapshots.get(snapshot.episodeId);
      const selection = selectionAuthority();
      if (
        raw === undefined ||
        selection.candidateManifestRevision === null ||
        selection.selectionManifestRevision === null
      ) {
        return missingRenderInputs();
      }
      const result = await desktop.startEpisodeRender({
        episodeId: snapshot.episodeId,
        target,
        expectedProjectRevision: raw.projectRevision,
        expectedTimelineRevision: raw.timelineRevision,
        expectedCandidateManifestRevision:
          selection.candidateManifestRevision,
        expectedSelectionManifestRevision:
          selection.selectionManifestRevision,
      });
      return result.ok ? adopt(result.value) : finalClientFailure(result.problem);
    },
    cancel: async (snapshot) => {
      if (snapshot.runId === null) {
        return {
          ok: false,
          problem: { code: "render.not_running", retryable: true },
        };
      }
      const result = await desktop.cancelEpisodeRender({
        episodeId: snapshot.episodeId,
        runId: snapshot.runId,
      });
      return result.ok ? adopt(result.value) : finalClientFailure(result.problem);
    },
    loadVideo: async (snapshot, target) => {
      const raw = rawSnapshots.get(snapshot.episodeId);
      const output = target === "preview" ? raw?.preview : raw?.final;
      if (raw === undefined || output === null || output === undefined) {
        return {
          ok: false,
          problem: { code: "render.video_unavailable", retryable: true },
        };
      }
      const result = await desktop.getEpisodeRenderVideo({
        episodeId: snapshot.episodeId,
        kind: target,
        expectedProjectRevision: raw.projectRevision,
        expectedTimelineRevision: raw.timelineRevision,
        expectedSha256: output.sha256,
      });
      return result.ok
        ? { ok: true, value: { mediaUrl: result.value.mediaUrl } }
        : finalClientFailure(result.problem);
    },
    revealVideo: async (snapshot, target) => {
      const raw = rawSnapshots.get(snapshot.episodeId);
      const output = target === "preview" ? raw?.preview : raw?.final;
      if (raw === undefined || output === null || output === undefined) {
        return {
          ok: false,
          problem: { code: "render.video_unavailable", retryable: true },
        };
      }
      const result = await desktop.revealEpisodeRenderVideo({
        episodeId: snapshot.episodeId,
        kind: target,
        expectedProjectRevision: raw.projectRevision,
        expectedTimelineRevision: raw.timelineRevision,
        expectedSha256: output.sha256,
      });
      return result.ok
        ? { ok: true, value: null }
        : finalClientFailure(result.problem);
    },
    releaseVideo: async (mediaUrl) => {
      await desktop.releaseEpisodeRenderVideo({ mediaUrl });
    },
    loadDelivery: async (snapshot) => {
      const raw = rawSnapshots.get(snapshot.episodeId);
      const result = await desktop.getEpisodeDelivery({
        episodeId: snapshot.episodeId,
      });
      if (!result.ok) return finalClientFailure(result.problem);
      return raw !== undefined && sameDeliveryAuthority(raw, result.value)
        ? { ok: true, value: result.value }
        : changedDeliveryAuthority();
    },
    exportDelivery: async (snapshot) => {
      const raw = rawSnapshots.get(snapshot.episodeId);
      if (raw === undefined || raw.final === null) {
        return {
          ok: false,
          problem: { code: "delivery.not_ready", retryable: true },
        };
      }
      const result = await desktop.exportEpisodeDelivery({
        episodeId: snapshot.episodeId,
        expectedProjectRevision: raw.projectRevision,
        expectedTimelineRevision: raw.timelineRevision,
        expectedFinalVideoSha256: raw.final.sha256,
      });
      if (!result.ok) return finalClientFailure(result.problem);
      return sameDeliveryAuthority(raw, result.value)
        ? { ok: true, value: result.value }
        : changedDeliveryAuthority();
    },
  };
}

export function finalWorkspaceSnapshotFromRender(
  snapshot: EpisodeRenderSnapshot,
): FinalWorkspaceSnapshot {
  const terminal =
    snapshot.status === "failed" || snapshot.status === "cancelled";
  const active =
    snapshot.status === "preparing" || snapshot.status === "running";
  const status = finalWorkspacePhaseFromRender(snapshot);
  return {
    episodeId: snapshot.episodeId,
    status,
    activeTarget: active ? snapshot.activeTarget : null,
    retryTarget: terminal ? snapshot.retryTarget : null,
    runId: active ? snapshot.runId : null,
    completedShotCount: snapshot.completedShotCount,
    totalShotCount: snapshot.totalShotCount,
    timeline:
      snapshot.finalTimeline === null
        ? null
        : {
            durationFrames: snapshot.finalTimeline.durationFrames,
            fps: snapshot.finalTimeline.fps,
            width: snapshot.finalTimeline.width,
            height: snapshot.finalTimeline.height,
            shotCount: snapshot.finalTimeline.shotCount,
            subtitleCount: snapshot.finalTimeline.subtitleCount,
          },
    preview: finalOutputSummary(snapshot.preview),
    final: finalOutputSummary(snapshot.final),
    manualPaddingSeconds: snapshot.warning?.seconds ?? null,
    problem:
      snapshot.problem === null
        ? null
        : {
            code: snapshot.problem.code,
            retryable: snapshot.problem.retryable,
          },
  };
}

function finalWorkspacePhaseFromRender(
  snapshot: EpisodeRenderSnapshot,
): FinalWorkspaceSnapshot["status"] {
  if (snapshot.status === "preparing" || snapshot.status === "running") {
    return "running";
  }
  if (snapshot.status === "failed" || snapshot.status === "cancelled") {
    return snapshot.status;
  }
  if (snapshot.status === "complete" || snapshot.final !== null) {
    return "final";
  }
  if (snapshot.preview !== null) return "preview";
  return "not_started";
}

function finalOutputSummary(
  output: EpisodeRenderSnapshot["preview"] | EpisodeRenderSnapshot["final"],
): FinalWorkspaceSnapshot["preview"] {
  return output === null
    ? null
    : {
        kind: output.kind,
        frameCount: output.frameCount,
        width: output.width,
        height: output.height,
      };
}

function missingRenderInputs(): FinalWorkspaceClientResult<FinalWorkspaceSnapshot> {
  return {
    ok: false,
    problem: { code: "render.inputs_missing", retryable: true },
  };
}

function changedDeliveryAuthority(): {
  ok: false;
  problem: FinalWorkspaceProblem;
} {
  return {
    ok: false,
    problem: { code: "delivery.authority_changed", retryable: true },
  };
}

function sameDeliveryAuthority(
  render: EpisodeRenderSnapshot,
  delivery: EpisodeDeliverySnapshot,
): boolean {
  return (
    delivery.episodeId === render.episodeId &&
    delivery.projectRevision === render.projectRevision &&
    delivery.timelineRevision === render.timelineRevision
  );
}

function finalClientFailure(
  problem: DesktopProblem,
): { ok: false; problem: FinalWorkspaceProblem } {
  return {
    ok: false,
    problem: {
      code: problem.code,
      retryable: problem.retryable ?? true,
    },
  };
}

export interface FinalWorkspaceControllerState {
  snapshot: FinalWorkspaceSnapshot | null;
  loading: boolean;
  operation: FinalWorkspaceOperation;
  problemCode: string | null;
  videoUrl: string | null;
  videoKind: FinalRenderTarget | null;
  safeAreaEnabled: boolean;
  delivery: EpisodeDeliverySnapshot | null;
  deliveryLoading: boolean;
  deliveryProblemCode: string | null;
  deliveryProblemRetryable: boolean | null;
}

export interface FinalWorkspaceViewController
  extends FinalWorkspaceControllerState {
  reload(): Promise<void>;
  generatePreview(): Promise<void>;
  renderFinal(): Promise<void>;
  retry(): Promise<void>;
  cancel(): Promise<void>;
  revealFinal(): Promise<void>;
  reloadDelivery(): Promise<void>;
  exportDelivery(): Promise<void>;
  toggleSafeArea(): void;
}

export interface UseFinalWorkspaceOptions {
  episodeId: string | null;
  projectRevision: string;
  candidateManifestRevision: number | null;
  selectionManifestRevision: number | null;
  boundary?: FinalRenderDesktopBoundary;
  onProjectStateChanged?(): void | Promise<void>;
}

type FinalWorkspaceListener = () => void;

const initialFinalWorkspaceState: FinalWorkspaceControllerState = {
  snapshot: null,
  loading: false,
  operation: null,
  problemCode: null,
  videoUrl: null,
  videoKind: null,
  safeAreaEnabled: true,
  delivery: null,
  deliveryLoading: false,
  deliveryProblemCode: null,
  deliveryProblemRetryable: null,
};

export class FinalWorkspaceController {
  readonly #client: FinalWorkspaceClient;
  readonly #listeners = new Set<FinalWorkspaceListener>();
  #episodeId: string | null = null;
  #workspaceRequestId = 0;
  #loadRequestId = 0;
  #mutationRequestId = 0;
  #adoptionRequestId = 0;
  #deliveryRequestId = 0;
  #disposed = false;
  #reloadInFlight: Promise<void> | null = null;
  #reloadQueued = false;
  #state: FinalWorkspaceControllerState = initialFinalWorkspaceState;

  constructor(client: FinalWorkspaceClient) {
    this.#client = client;
  }

  get state(): FinalWorkspaceControllerState {
    return this.#state;
  }

  subscribe(listener: FinalWorkspaceListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async setEpisode(episodeId: string | null): Promise<void> {
    if (this.#disposed) return;
    this.#workspaceRequestId += 1;
    this.#loadRequestId += 1;
    this.#mutationRequestId += 1;
    this.#adoptionRequestId += 1;
    this.#deliveryRequestId += 1;
    this.#episodeId = episodeId;
    this.#releaseActiveVideo();
    this.#replaceState({
      ...initialFinalWorkspaceState,
      safeAreaEnabled: this.#state.safeAreaEnabled,
    });
    if (episodeId !== null) await this.reload();
  }

  reload(): Promise<void> {
    if (this.#disposed || this.#episodeId === null) {
      return Promise.resolve();
    }
    if (this.#reloadInFlight !== null) {
      this.#reloadQueued = true;
      return this.#reloadInFlight;
    }
    const refresh = this.#drainReloadQueue();
    this.#reloadInFlight = refresh;
    void refresh.finally(() => {
      if (this.#reloadInFlight !== refresh) return;
      this.#reloadInFlight = null;
      if (this.#reloadQueued && !this.#disposed && this.#episodeId !== null) {
        void this.reload();
      }
    });
    return refresh;
  }

  async #drainReloadQueue(): Promise<void> {
    do {
      this.#reloadQueued = false;
      await this.#reloadOnce();
    } while (
      this.#reloadQueued &&
      !this.#disposed &&
      this.#episodeId !== null
    );
  }

  async #reloadOnce(): Promise<void> {
    const episodeId = this.#episodeId;
    if (this.#disposed || episodeId === null) return;
    const workspaceRequestId = this.#workspaceRequestId;
    const loadRequestId = ++this.#loadRequestId;
    const isCurrent = () =>
      this.#isCurrentLoad(
        workspaceRequestId,
        loadRequestId,
        episodeId,
      );
    this.#patchState({ loading: true, problemCode: null });
    try {
      const result = await this.#client.load(episodeId);
      if (!isCurrent()) return;
      if (!result.ok) {
        this.#patchState({ problemCode: result.problem.code });
        return;
      }
      await this.#adopt(result.value, isCurrent);
    } catch {
      if (isCurrent()) {
        this.#patchState({ problemCode: "render.workspace_unavailable" });
      }
    } finally {
      if (isCurrent()) {
        this.#patchState({ loading: false });
      }
    }
  }

  generatePreview(): Promise<void> {
    return this.#start("preview");
  }

  renderFinal(): Promise<void> {
    return this.#start("final");
  }

  retry(): Promise<void> {
    const snapshot = this.#state.snapshot;
    if (
      (snapshot?.status !== "failed" && snapshot?.status !== "cancelled") ||
      snapshot.retryTarget === null
    ) {
      return Promise.resolve();
    }
    return this.#start(snapshot.retryTarget);
  }

  toggleSafeArea(): void {
    if (this.#disposed) return;
    this.#patchState({ safeAreaEnabled: !this.#state.safeAreaEnabled });
  }

  async cancel(): Promise<void> {
    const snapshot = this.#state.snapshot;
    const episodeId = this.#episodeId;
    if (
      this.#disposed ||
      snapshot === null ||
      episodeId === null ||
      snapshot.status !== "running" ||
      snapshot.runId === null ||
      this.#state.operation !== null
    ) {
      return;
    }
    const workspaceRequestId = this.#workspaceRequestId;
    const mutationRequestId = ++this.#mutationRequestId;
    const isCurrent = () =>
      this.#isCurrentMutation(
        workspaceRequestId,
        mutationRequestId,
        episodeId,
      );
    this.#patchState({ operation: "cancel", problemCode: null });
    try {
      const result = await this.#client.cancel(snapshot);
      if (!isCurrent()) return;
      if (!result.ok) {
        this.#patchState({ problemCode: result.problem.code });
        return;
      }
      await this.#adopt(result.value, isCurrent);
    } catch {
      if (isCurrent()) {
        this.#patchState({ problemCode: "render.cancel_failed" });
      }
    } finally {
      if (isCurrent()) {
        this.#patchState({ operation: null });
      }
    }
  }

  async reloadDelivery(): Promise<void> {
    const snapshot = this.#state.snapshot;
    const episodeId = this.#episodeId;
    if (
      this.#disposed ||
      snapshot === null ||
      episodeId === null ||
      snapshot.status !== "final" ||
      this.#state.operation === "delivery"
    ) {
      return;
    }
    const workspaceRequestId = this.#workspaceRequestId;
    await this.#loadDelivery(snapshot, () =>
      this.#isCurrentWorkspace(workspaceRequestId, episodeId),
    );
  }

  async revealFinal(): Promise<void> {
    const snapshot = this.#state.snapshot;
    const episodeId = this.#episodeId;
    if (
      this.#disposed ||
      snapshot === null ||
      episodeId === null ||
      snapshot.status !== "final" ||
      snapshot.final === null ||
      this.#state.operation !== null ||
      this.#client.revealVideo === undefined
    ) {
      return;
    }
    const workspaceRequestId = this.#workspaceRequestId;
    const mutationRequestId = ++this.#mutationRequestId;
    const isCurrent = () =>
      this.#isCurrentMutation(
        workspaceRequestId,
        mutationRequestId,
        episodeId,
      );
    this.#patchState({ operation: "reveal", problemCode: null });
    try {
      const result = await this.#client.revealVideo(snapshot, "final");
      if (!isCurrent()) return;
      if (!result.ok) {
        this.#patchState({ problemCode: result.problem.code });
      }
    } catch {
      if (isCurrent()) {
        this.#patchState({ problemCode: "render.reveal_failed" });
      }
    } finally {
      if (isCurrent()) this.#patchState({ operation: null });
    }
  }

  async exportDelivery(): Promise<void> {
    const snapshot = this.#state.snapshot;
    const episodeId = this.#episodeId;
    if (
      this.#disposed ||
      snapshot === null ||
      episodeId === null ||
      snapshot.status !== "final" ||
      this.#state.operation !== null ||
      this.#client.exportDelivery === undefined
    ) {
      return;
    }
    const workspaceRequestId = this.#workspaceRequestId;
    const mutationRequestId = ++this.#mutationRequestId;
    ++this.#deliveryRequestId;
    const isCurrent = () =>
      this.#isCurrentMutation(
        workspaceRequestId,
        mutationRequestId,
        episodeId,
      );
    this.#patchState({
      operation: "delivery",
      deliveryProblemCode: null,
      deliveryProblemRetryable: null,
    });
    try {
      const result = await this.#client.exportDelivery(snapshot);
      if (!isCurrent()) return;
      if (!result.ok) {
        this.#patchState({
          deliveryProblemCode: result.problem.code,
          deliveryProblemRetryable: result.problem.retryable,
        });
        return;
      }
      this.#patchState({
        delivery: result.value,
        deliveryProblemCode: result.value.problem?.code ?? null,
        deliveryProblemRetryable: result.value.problem?.retryable ?? null,
      });
    } catch {
      if (isCurrent()) {
        this.#patchState({
          deliveryProblemCode: "delivery.export_failed",
          deliveryProblemRetryable: true,
        });
      }
    } finally {
      if (isCurrent()) this.#patchState({ operation: null });
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#workspaceRequestId += 1;
    this.#loadRequestId += 1;
    this.#mutationRequestId += 1;
    this.#adoptionRequestId += 1;
    this.#deliveryRequestId += 1;
    this.#reloadQueued = false;
    this.#releaseActiveVideo();
    this.#listeners.clear();
  }

  async #start(target: FinalRenderTarget): Promise<void> {
    const snapshot = this.#state.snapshot;
    const episodeId = this.#episodeId;
    if (
      this.#disposed ||
      snapshot === null ||
      episodeId === null ||
      this.#state.operation !== null ||
      !canStartRenderTarget(snapshot, target)
    ) {
      return;
    }
    const workspaceRequestId = this.#workspaceRequestId;
    const mutationRequestId = ++this.#mutationRequestId;
    const isCurrent = () =>
      this.#isCurrentMutation(
        workspaceRequestId,
        mutationRequestId,
        episodeId,
      );
    this.#patchState({ operation: target, problemCode: null });
    try {
      const result = await this.#client.start(snapshot, target);
      if (!isCurrent()) return;
      if (!result.ok) {
        this.#patchState({
          snapshot: {
            ...snapshot,
            status: "failed",
            activeTarget: null,
            retryTarget: target,
            problem: result.problem,
          },
          problemCode: result.problem.code,
        });
        return;
      }
      await this.#adopt(result.value, isCurrent);
    } catch {
      if (isCurrent()) {
        this.#patchState({
          snapshot: {
            ...snapshot,
            status: "failed",
            activeTarget: null,
            retryTarget: target,
            problem: { code: "render.failed", retryable: true },
          },
          problemCode: "render.failed",
        });
      }
    } finally {
      if (isCurrent()) {
        this.#patchState({ operation: null });
      }
    }
  }

  async #adopt(
    snapshot: FinalWorkspaceSnapshot,
    isCurrentRequest: () => boolean,
  ): Promise<void> {
    if (!isCurrentRequest()) return;
    const adoptionRequestId = ++this.#adoptionRequestId;
    const ownsAdoption = () =>
      isCurrentRequest() && adoptionRequestId === this.#adoptionRequestId;
    this.#patchState({ snapshot, problemCode: snapshot.problem?.code ?? null });
    const deliveryLoad =
      snapshot.status === "final"
        ? this.#loadDelivery(snapshot, ownsAdoption)
        : Promise.resolve();
    if (snapshot.status !== "final" && ownsAdoption()) {
      ++this.#deliveryRequestId;
      this.#patchState({
        delivery: null,
        deliveryLoading: false,
        deliveryProblemCode: null,
        deliveryProblemRetryable: null,
      });
    }
    try {
      if (!ownsAdoption()) return;
      if (
        this.#state.videoUrl !== null &&
        (snapshot.status === "running" || snapshot.status === "cancelled")
      ) {
        return;
      }
      const videoKind = preferredVideoKind(snapshot);
      if (videoKind === null) {
        this.#releaseActiveVideo();
        this.#patchState({ videoUrl: null, videoKind: null });
        return;
      }
      let result: FinalWorkspaceClientResult<{ mediaUrl: string }>;
      try {
        result = await this.#client.loadVideo(snapshot, videoKind);
      } catch {
        if (ownsAdoption()) {
          this.#releaseActiveVideo();
          this.#patchState({
            videoUrl: null,
            videoKind: null,
            problemCode: "render.video_unavailable",
          });
        }
        return;
      }
      if (!result.ok) {
        if (ownsAdoption()) {
          this.#releaseActiveVideo();
          this.#patchState({
            videoUrl: null,
            videoKind: null,
            problemCode: result.problem.code,
          });
        }
        return;
      }
      if (
        !ownsAdoption() ||
        !isOpaqueFinalVideoUrl(result.value.mediaUrl)
      ) {
        this.#release(result.value.mediaUrl);
        if (ownsAdoption()) {
          this.#patchState({
            videoUrl: null,
            videoKind: null,
            problemCode: "render.video_unavailable",
          });
        }
        return;
      }
      if (this.#state.videoUrl !== result.value.mediaUrl) {
        this.#releaseActiveVideo();
      }
      this.#patchState({
        videoUrl: result.value.mediaUrl,
        videoKind,
      });
    } finally {
      await deliveryLoad;
    }
  }

  async #loadDelivery(
    snapshot: FinalWorkspaceSnapshot,
    isCurrentRequest: () => boolean,
  ): Promise<void> {
    if (this.#client.loadDelivery === undefined || !isCurrentRequest()) return;
    const deliveryRequestId = ++this.#deliveryRequestId;
    const isCurrent = () =>
      isCurrentRequest() && deliveryRequestId === this.#deliveryRequestId;
    this.#patchState({
      deliveryLoading: true,
      deliveryProblemCode: null,
      deliveryProblemRetryable: null,
    });
    try {
      const result = await this.#client.loadDelivery(snapshot);
      if (!isCurrent()) return;
      if (!result.ok) {
        this.#patchState({
          deliveryProblemCode: result.problem.code,
          deliveryProblemRetryable: result.problem.retryable,
        });
        return;
      }
      this.#patchState({
        delivery: result.value,
        deliveryProblemCode: result.value.problem?.code ?? null,
        deliveryProblemRetryable: result.value.problem?.retryable ?? null,
      });
    } catch {
      if (isCurrent()) {
        this.#patchState({
          deliveryProblemCode: "delivery.workspace_failed",
          deliveryProblemRetryable: true,
        });
      }
    } finally {
      if (isCurrent()) this.#patchState({ deliveryLoading: false });
    }
  }

  #isCurrentWorkspace(
    workspaceRequestId: number,
    episodeId: string,
  ): boolean {
    return (
      !this.#disposed &&
      workspaceRequestId === this.#workspaceRequestId &&
      episodeId === this.#episodeId
    );
  }

  #isCurrentLoad(
    workspaceRequestId: number,
    loadRequestId: number,
    episodeId: string,
  ): boolean {
    return (
      this.#isCurrentWorkspace(workspaceRequestId, episodeId) &&
      loadRequestId === this.#loadRequestId
    );
  }

  #isCurrentMutation(
    workspaceRequestId: number,
    mutationRequestId: number,
    episodeId: string,
  ): boolean {
    return (
      this.#isCurrentWorkspace(workspaceRequestId, episodeId) &&
      mutationRequestId === this.#mutationRequestId
    );
  }

  #replaceState(state: FinalWorkspaceControllerState): void {
    this.#state = state;
    this.#notify();
  }

  #patchState(patch: Partial<FinalWorkspaceControllerState>): void {
    this.#replaceState({ ...this.#state, ...patch });
  }

  #releaseActiveVideo(): void {
    if (this.#state.videoUrl === null) return;
    this.#release(this.#state.videoUrl);
  }

  #release(mediaUrl: string): void {
    try {
      void Promise.resolve(this.#client.releaseVideo(mediaUrl)).catch(
        () => undefined,
      );
    } catch {
      // The one-time media grant expires independently.
    }
  }

  #notify(): void {
    for (const listener of this.#listeners) listener();
  }
}

export function useFinalWorkspace({
  episodeId,
  projectRevision,
  candidateManifestRevision,
  selectionManifestRevision,
  boundary,
  onProjectStateChanged,
}: UseFinalWorkspaceOptions): FinalWorkspaceViewController {
  const desktop = boundary ?? window.staticComic;
  const selectionAuthorityRef = useRef<FinalRenderSelectionAuthority>({
    candidateManifestRevision,
    selectionManifestRevision,
  });
  selectionAuthorityRef.current = {
    candidateManifestRevision,
    selectionManifestRevision,
  };
  const onProjectStateChangedRef = useRef(onProjectStateChanged);
  onProjectStateChangedRef.current = onProjectStateChanged;
  const client = useMemo(
    () =>
      createDesktopFinalWorkspaceClient(
        desktop,
        () => selectionAuthorityRef.current,
      ),
    [desktop],
  );
  const controller = useMemo(
    () => new FinalWorkspaceController(client),
    [client],
  );
  const subscribe = useCallback(
    (listener: () => void) => controller.subscribe(listener),
    [controller],
  );
  const getSnapshot = useCallback(() => controller.state, [controller]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    void controller.setEpisode(episodeId);
  }, [controller, episodeId, projectRevision]);

  useEffect(
    () =>
      desktop.onProductionEvent((event) => {
        if (
          shouldRefreshFinalWorkspaceForProductionEvent(event, episodeId)
        ) {
          if (event.type.startsWith("episode.delivery.")) {
            void controller.reloadDelivery();
          } else {
            void controller.reload();
          }
        }
      }),
    [controller, desktop, episodeId],
  );

  useEffect(
    () => () => {
      void controller.setEpisode(null);
    },
    [controller],
  );

  const notifyProjectStateChanged = useCallback(async () => {
    try {
      await onProjectStateChangedRef.current?.();
    } catch {
      // The render snapshot already carries the authoritative local state.
    }
  }, []);
  const mutate = useCallback(
    async (operation: () => Promise<void>) => {
      await operation();
      await notifyProjectStateChanged();
    },
    [notifyProjectStateChanged],
  );

  return {
    ...state,
    reload: () => controller.reload(),
    generatePreview: () => mutate(() => controller.generatePreview()),
    renderFinal: () => mutate(() => controller.renderFinal()),
    retry: () => mutate(() => controller.retry()),
    cancel: () => mutate(() => controller.cancel()),
    revealFinal: () => controller.revealFinal(),
    reloadDelivery: () => controller.reloadDelivery(),
    exportDelivery: () => mutate(() => controller.exportDelivery()),
    toggleSafeArea: () => controller.toggleSafeArea(),
  };
}

function canStartRenderTarget(
  snapshot: FinalWorkspaceSnapshot,
  target: FinalRenderTarget,
): boolean {
  if (snapshot.status === "failed" || snapshot.status === "cancelled") {
    return snapshot.retryTarget === target;
  }
  if (target === "preview") return snapshot.status === "not_started";
  return snapshot.status === "not_started" || snapshot.status === "preview";
}

function preferredVideoKind(
  snapshot: FinalWorkspaceSnapshot,
): FinalRenderTarget | null {
  if (snapshot.status === "preview" && snapshot.preview !== null) {
    return "preview";
  }
  if (snapshot.status === "final" && snapshot.final !== null) return "final";
  if (snapshot.final !== null) return "final";
  if (snapshot.preview !== null) return "preview";
  return null;
}

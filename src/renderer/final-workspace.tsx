import copy from "../../docs/copy.zh-CN.json";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  EpisodeDeliverySnapshot,
  EpisodeDeliveryVerification,
} from "../shared/delivery-api";
import "./final-workspace.css";

export type FinalRenderTarget = "preview" | "final";
export type FinalWorkspacePhase =
  | "not_started"
  | "preview"
  | "final"
  | "running"
  | "failed"
  | "cancelled";

export interface FinalTimelineSummary {
  durationFrames: number;
  fps: 30;
  width: 1_440 | 2_560;
  height: 1_440 | 2_560;
  shotCount: number;
  subtitleCount: number;
}

export interface FinalOutputSummary {
  kind: FinalRenderTarget;
  frameCount: number;
  width: 1_440 | 2_560;
  height: 1_440 | 2_560;
}

export interface FinalWorkspaceSnapshot {
  episodeId: string;
  status: FinalWorkspacePhase;
  activeTarget: FinalRenderTarget | null;
  retryTarget: FinalRenderTarget | null;
  runId: string | null;
  completedShotCount: number;
  totalShotCount: number;
  timeline: FinalTimelineSummary | null;
  preview: FinalOutputSummary | null;
  final: FinalOutputSummary | null;
  manualPaddingSeconds: number | null;
  problem: { code: string; retryable: boolean } | null;
}

export type FinalWorkspaceOperation =
  | FinalRenderTarget
  | "cancel"
  | "reveal"
  | "delivery"
  | null;

export interface FinalWorkspaceProps {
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
  onGeneratePreview(): void;
  onRenderFinal(): void;
  onCancel(): void;
  onRetry(): void;
  onReload(): void;
  onRevealFinal(): void;
  onExportDelivery(): void;
  onReloadDelivery(): void;
  onToggleSafeArea(): void;
  onOpenProjectLibrary(): void;
}

export interface FinalProblemPresentation {
  title: string;
  body: string;
  action: "retry" | "reload";
  actionLabel: string;
}

const phaseCopy = {
  not_started: copy["status.notStarted"],
  preview: copy["final.status.previewReady"],
  final: copy["final.ready"],
  running: copy["status.running"],
  failed: copy["status.failed"],
  cancelled: copy["final.status.cancelled"],
} as const satisfies Record<FinalWorkspacePhase, string>;

export function FinalWorkspace({
  snapshot,
  loading,
  operation,
  problemCode,
  videoUrl,
  videoKind,
  safeAreaEnabled,
  delivery,
  deliveryLoading,
  deliveryProblemCode,
  deliveryProblemRetryable,
  onGeneratePreview,
  onRenderFinal,
  onCancel,
  onRetry,
  onReload,
  onRevealFinal,
  onExportDelivery,
  onReloadDelivery,
  onToggleSafeArea,
  onOpenProjectLibrary,
}: FinalWorkspaceProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const pendingPlaybackRef = useRef(false);
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const phase = snapshot?.status ?? "not_started";
  const busy = loading || operation !== null || phase === "running";
  const timeline = snapshot?.timeline ?? null;
  const statusCopy =
    snapshot?.problem?.code === "render.interrupted"
      ? copy["final.status.interrupted"]
      : phaseCopy[phase];
  const renderableVideoUrl =
    videoUrl !== null && isOpaqueFinalVideoUrl(videoUrl) ? videoUrl : null;
  const visibleProblemCode =
    problemCode ??
    snapshot?.problem?.code ??
    (playbackFailed
      ? "render.playback_failed"
      : phase === "failed"
        ? "render.failed"
        : null);
  const problem =
    visibleProblemCode === "render.inputs_missing"
      ? finalProblemPresentation(visibleProblemCode)
      : visibleProblemCode !== null && snapshot === null
      ? finalWorkspaceUnavailablePresentation()
      : visibleProblemCode !== null &&
    (phase === "failed" ||
      visibleProblemCode === "render.video_unavailable" ||
      visibleProblemCode === "render.video_stale" ||
      visibleProblemCode === "render.playback_failed" ||
      visibleProblemCode === "render.reveal_failed" ||
      visibleProblemCode === "render.interrupted")
      ? finalProblemPresentation(visibleProblemCode)
      : null;
  const canRetry =
    (phase === "failed" || phase === "cancelled") &&
    snapshot?.retryTarget !== null &&
    snapshot?.retryTarget !== undefined;
  const manualPaddingSeconds =
    delivery?.warning?.seconds ?? snapshot?.manualPaddingSeconds ?? null;
  const visibleDeliveryProblemCode =
    deliveryProblemCode ?? delivery?.problem?.code ?? null;
  const deliveryProblem =
    visibleDeliveryProblemCode === null
      ? null
      : deliveryProblemPresentation(
          visibleDeliveryProblemCode,
          deliveryProblemRetryable ?? delivery?.problem?.retryable ?? true,
        );
  const deliveryBusy =
    deliveryLoading ||
    operation === "delivery" ||
    delivery?.status === "exporting";
  const deliveryExporting =
    operation === "delivery" || delivery?.status === "exporting";
  const canExportDelivery =
    phase === "final" &&
    !deliveryBusy &&
    (delivery?.status === "ready" ||
      delivery?.status === "complete" ||
      (delivery?.status === "failed" &&
        delivery.problem?.retryable === true));
  const playFinalVideo = useCallback((player: HTMLVideoElement) => {
    pendingPlaybackRef.current = false;
    setPlaybackFailed(false);
    void player.play().catch(() => {
      setPlaybackFailed(true);
    });
  }, []);
  useEffect(() => {
    if (
      !pendingPlaybackRef.current ||
      renderableVideoUrl === null ||
      videoKind !== "final" ||
      videoRef.current === null
    ) {
      return;
    }
    playFinalVideo(videoRef.current);
  }, [playFinalVideo, renderableVideoUrl, videoKind]);
  useEffect(() => {
    pendingPlaybackRef.current = false;
    setPlaybackFailed(false);
  }, [snapshot?.episodeId]);
  return (
    <section
      className="final-workspace"
      data-render-phase={phase}
      role="region"
      aria-label={copy["stage.final"]}
      aria-busy={busy}
    >
      <header className="final-workspace-header">
        <div>
          <p className="eyebrow">{copy["episode.timeline.eyebrow"]}</p>
          <h2>{copy["stage.final"]}</h2>
          <p role="status">
            {loading ? copy["status.running"] : statusCopy}
          </p>
        </div>
        <div className="final-workspace-actions">
          {phase === "running" ? (
            <button
              type="button"
              disabled={operation === "cancel"}
              onClick={onCancel}
            >
              {copy["action.cancel"]}
            </button>
          ) : problem !== null && phase !== "final" ? (
            <button
              type="button"
              disabled={operation !== null}
              onClick={problem.action === "retry" ? onRetry : onReload}
            >
              {problem.actionLabel}
            </button>
          ) : canRetry ? (
            <button
              type="button"
              disabled={operation !== null}
              onClick={onRetry}
            >
              {copy["action.tryAgain"]}
            </button>
          ) : phase === "not_started" ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={onGeneratePreview}
              >
                {copy["action.generatePreview"]}
              </button>
              <button type="button" disabled={busy} onClick={onRenderFinal}>
                {copy["action.renderFinal"]}
              </button>
            </>
          ) : phase === "preview" ? (
            <button type="button" disabled={busy} onClick={onRenderFinal}>
              {copy["action.renderFinal"]}
            </button>
          ) : phase === "final" ? (
            <>
              <button
                type="button"
                disabled={busy || deliveryBusy}
                onClick={onOpenProjectLibrary}
              >
                {copy["project.library"]}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (videoRef.current === null || videoKind !== "final") {
                    pendingPlaybackRef.current = true;
                    setPlaybackFailed(false);
                    onReload();
                    return;
                  }
                  playFinalVideo(videoRef.current);
                }}
              >
                {copy["action.previewFinal"]}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onRevealFinal}
              >
                {copy["action.revealFinal"]}
              </button>
              <button
                type="button"
                disabled={
                  deliveryProblem === null
                    ? !canExportDelivery
                    : deliveryBusy
                }
                onClick={
                  deliveryProblem?.action === "reload"
                    ? onReloadDelivery
                    : onExportDelivery
                }
              >
                {deliveryExporting
                  ? copy["delivery.status.exporting"]
                  : deliveryLoading
                    ? copy["delivery.status.loading"]
                    : deliveryProblem?.actionLabel ??
                      copy["action.exportBundle"]}
              </button>
            </>
          ) : null}
        </div>
      </header>
      {problem === null ? null : (
        <aside className="final-render-problem" role="alert">
          <strong>{problem.title}</strong>
          <span>{problem.body}</span>
          {phase === "final" && problem.action === "reload" ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setPlaybackFailed(false);
                onReload();
              }}
            >
              {problem.actionLabel}
            </button>
          ) : null}
        </aside>
      )}
      {manualPaddingSeconds === null ? null : (
        <aside
          className="final-manual-padding"
          data-blocking="false"
          role="status"
        >
          <strong>
            {delivery?.warning === null || delivery?.warning === undefined
              ? formatCopy("episode.manualPadding", {
                  seconds: formatDecimal(manualPaddingSeconds),
                })
              : formatCopy("delivery.manualPadding", {
                  seconds: formatFrameSeconds(delivery.warning.frames),
                  frames: delivery.warning.frames,
                })}
          </strong>
          <span>{copy["episode.manualPaddingHint"]}</span>
        </aside>
      )}
      <div className="final-workspace-deck">
        <section className="final-preview-bay">
          <div
            className="final-film-frame"
            data-safe-area={safeAreaEnabled ? "visible" : "hidden"}
            data-video-kind={videoKind ?? "none"}
            data-aspect={
              timeline === null
                ? "16:9"
                : aspectRatioFor(timeline.width, timeline.height)
            }
          >
            {renderableVideoUrl === null ? (
              <div className="final-preview-empty">
                <span>{statusCopy}</span>
              </div>
            ) : (
              <video
                ref={videoRef}
                controls
                preload="metadata"
                src={renderableVideoUrl}
                aria-label={copy["final.previewPlayer"]}
              />
            )}
            {safeAreaEnabled ? (
              <span className="final-safe-area-frame" aria-hidden="true" />
            ) : null}
          </div>
          <button
            className="final-safe-area-toggle"
            type="button"
            aria-pressed={safeAreaEnabled}
            onClick={onToggleSafeArea}
          >
            <span aria-hidden="true" />
            {copy["final.safeArea"]}
          </button>
        </section>
        <section
          className="final-timeline-summary"
          aria-label={copy["final.timelineSummary"]}
        >
          <header>
            <p className="eyebrow">{copy["episode.timeline.eyebrow"]}</p>
            <h3>{copy["final.timelineSummary"]}</h3>
          </header>
          {timeline === null ? (
            <p>{copy["status.notStarted"]}</p>
          ) : (
            <dl>
              <div>
                <dt>{copy["episode.inspector.duration"]}</dt>
                <dd>{formatFrameTime(timeline.durationFrames, timeline.fps)}</dd>
              </div>
              <div>
                <dt>{copy["images.shots"]}</dt>
                <dd>
                  {formatCopy("final.shotCount", {
                    count: timeline.shotCount,
                  })}
                </dd>
              </div>
              <div>
                <dt>{copy["episode.subtitles"]}</dt>
                <dd>
                  {formatCopy("episode.subtitleCount", {
                    count: timeline.subtitleCount,
                  })}
                </dd>
              </div>
              <div>
                <dt>{copy["project.ratio"]}</dt>
                <dd>
                  {aspectRatioFor(timeline.width, timeline.height)}
                  <span>
                    {timeline.width} × {timeline.height}
                  </span>
                </dd>
              </div>
              <div>
                <dt>{copy["project.framesPerSecond"]}</dt>
                <dd>
                  {formatCopy("final.constantFrameRate", {
                    fps: timeline.fps,
                  })}
                </dd>
              </div>
            </dl>
          )}
        </section>
      </div>
      {phase === "final" ? (
        <FinalDeliveryPanel
          delivery={delivery}
          loading={deliveryLoading}
          operation={operation}
          problem={deliveryProblem}
        />
      ) : null}
      {phase === "running" && snapshot !== null ? (
        <section className="final-render-progress">
          <div>
            <strong>
              {formatCopy("images.progress", {
                completed: snapshot.completedShotCount,
                total: snapshot.totalShotCount,
              })}
            </strong>
            <span>{phaseCopy.running}</span>
          </div>
          <div
            className="final-progress-track"
            role="progressbar"
            aria-label={formatCopy("images.progress", {
              completed: snapshot.completedShotCount,
              total: snapshot.totalShotCount,
            })}
            aria-valuemin={0}
            aria-valuemax={snapshot.totalShotCount}
            aria-valuenow={snapshot.completedShotCount}
          >
            <span
              style={{
                width: `${progressPercent(
                  snapshot.completedShotCount,
                  snapshot.totalShotCount,
                )}%`,
              }}
            />
          </div>
          <ol className="final-shot-strip" aria-label={copy["images.shots"]}>
            {visibleShotTicks(
              snapshot.completedShotCount,
              snapshot.totalShotCount,
            ).map((tick) => (
              <li
                key={tick.ordinal}
                data-shot-state={tick.complete ? "complete" : "pending"}
              >
                <span aria-hidden="true">{tick.ordinal}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </section>
  );
}

function FinalDeliveryPanel({
  delivery,
  loading,
  operation,
  problem,
}: {
  delivery: EpisodeDeliverySnapshot | null;
  loading: boolean;
  operation: FinalWorkspaceOperation;
  problem: FinalProblemPresentation | null;
}) {
  const status = delivery?.status ?? "not_ready";
  const exporting =
    loading || operation === "delivery" || status === "exporting";
  const statusLabel =
    operation === "delivery" || status === "exporting"
      ? copy["delivery.status.exporting"]
      : loading
        ? copy["delivery.status.loading"]
        : deliveryStatusLabel(status);
  const complete =
    delivery?.status === "complete" && delivery.verification !== null;
  return (
    <section
      className="final-delivery-panel"
      data-delivery-status={status}
      aria-label={copy["delivery.title"]}
      aria-busy={exporting}
    >
      <header>
        <div>
          <p className="eyebrow">{copy["delivery.eyebrow"]}</p>
          <h3>{copy["delivery.title"]}</h3>
        </div>
        <p role="status">{statusLabel}</p>
      </header>
      {problem === null ? null : (
        <aside className="final-delivery-problem" role="alert">
          <strong>{problem.title}</strong>
          <span>{problem.body}</span>
        </aside>
      )}
      {!complete || delivery.verification === null ? null : (
        <>
          <div className="final-delivery-result">
            <strong>
              {formatCopy("delivery.completeSummary", {
                count: delivery.fileCount,
                size: formatBytes(delivery.totalBytes),
              })}
            </strong>
            <span>{delivery.bundleName}</span>
          </div>
          <div className="final-delivery-checklists">
            <DeliveryChecklist
              title={copy["delivery.contents"]}
              items={[
                copy["delivery.contents.videoNarration"],
                copy["delivery.contents.musicRhythm"],
                copy["delivery.contents.timelineSubtitles"],
                copy["delivery.contents.images"],
                copy["delivery.contents.production"],
              ]}
            />
            <DeliveryVerificationChecklist
              verification={delivery.verification}
            />
          </div>
        </>
      )}
    </section>
  );
}

function DeliveryChecklist({
  title,
  items,
}: {
  title: string;
  items: readonly string[];
}) {
  return (
    <section>
      <h4>{title}</h4>
      <ul>
        {items.map((item) => (
          <li key={item} data-check="passed">
            <span aria-hidden="true">✓</span>
            {item}
          </li>
        ))}
      </ul>
    </section>
  );
}

function DeliveryVerificationChecklist({
  verification,
}: {
  verification: EpisodeDeliveryVerification;
}) {
  const items = [
    [copy["delivery.verification.schemas"], verification.schemasValid],
    [copy["delivery.verification.files"], verification.filesPresent],
    [copy["delivery.verification.video"], verification.videoPlayable],
    [
      copy["delivery.verification.properties"],
      verification.videoPropertiesMatch,
    ],
    [
      copy["delivery.verification.secrets"],
      verification.secretsScanPassed,
    ],
  ] as const;
  return (
    <section>
      <h4>{copy["delivery.verification"]}</h4>
      <ul>
        {items.map(([label, passed]) => (
          <li key={label} data-check={passed ? "passed" : "failed"}>
            <span aria-hidden="true">{passed ? "✓" : "—"}</span>
            {label}
          </li>
        ))}
      </ul>
    </section>
  );
}

function deliveryStatusLabel(
  status: EpisodeDeliverySnapshot["status"],
): string {
  const labels = {
    not_ready: copy["delivery.status.notReady"],
    ready: copy["delivery.status.ready"],
    exporting: copy["delivery.status.exporting"],
    complete: copy["delivery.status.complete"],
    failed: copy["delivery.status.failed"],
  } as const satisfies Record<EpisodeDeliverySnapshot["status"], string>;
  return labels[status];
}

export function deliveryProblemPresentation(
  code: string,
  retryable: boolean,
): FinalProblemPresentation {
  if (code === "delivery.not_ready") {
    return {
      title: copy["delivery.problem.notReady.title"],
      body: copy["delivery.problem.notReady.body"],
      action: "reload",
      actionLabel: copy["action.reload"],
    };
  }
  if (code === "delivery.authority_changed") {
    return {
      title: copy["delivery.problem.authorityChanged.title"],
      body: copy["delivery.problem.authorityChanged.body"],
      action: "reload",
      actionLabel: copy["action.reload"],
    };
  }
  if (
    code === "delivery.workspace_failed" ||
    code === "delivery.snapshot_invalid"
  ) {
    return {
      title: copy["delivery.problem.workspace.title"],
      body: copy["delivery.problem.workspace.body"],
      action: "reload",
      actionLabel: copy["action.reload"],
    };
  }
  return {
    title: copy["delivery.problem.failed.title"],
    body: copy["delivery.problem.failed.body"],
    action: retryable ? "retry" : "reload",
    actionLabel: copy[retryable ? "action.tryAgain" : "action.reload"],
  };
}

export function isOpaqueFinalVideoUrl(value: string): boolean {
  return /^static-comic-media:\/\/video\/[a-f0-9]{32}$/u.test(value);
}

export function finalProblemPresentation(code: string): FinalProblemPresentation {
  if (code === "render.inputs_missing") {
    return {
      title: copy["final.problem.inputsMissing.title"],
      body: copy["final.problem.inputsMissing.body"],
      action: "reload",
      actionLabel: copy["action.reload"],
    };
  }
  if (code === "render.tools_missing") {
    return {
      title: copy["final.problem.toolsMissing.title"],
      body: copy["final.problem.toolsMissing.body"],
      action: "retry",
      actionLabel: copy["action.tryAgain"],
    };
  }
  if (code === "render.video_unavailable") {
    return {
      title: copy["final.problem.videoUnavailable.title"],
      body: copy["final.problem.videoUnavailable.body"],
      action: "reload",
      actionLabel: copy["action.reload"],
    };
  }
  if (code === "render.video_stale") {
    return {
      title: copy["final.problem.videoStale.title"],
      body: copy["final.problem.videoStale.body"],
      action: "reload",
      actionLabel: copy["action.reload"],
    };
  }
  if (code === "render.playback_failed") {
    return {
      title: copy["final.problem.playbackFailed.title"],
      body: copy["final.problem.playbackFailed.body"],
      action: "reload",
      actionLabel: copy["action.reload"],
    };
  }
  if (code === "render.reveal_failed") {
    return {
      title: copy["final.problem.revealFailed.title"],
      body: copy["final.problem.revealFailed.body"],
      action: "retry",
      actionLabel: copy["action.tryAgain"],
    };
  }
  if (code === "render.authority_changed") {
    return {
      title: copy["final.problem.authorityChanged.title"],
      body: copy["final.problem.authorityChanged.body"],
      action: "reload",
      actionLabel: copy["action.reload"],
    };
  }
  if (code === "render.timeout") {
    return {
      title: copy["final.problem.timeout.title"],
      body: copy["final.problem.timeout.body"],
      action: "retry",
      actionLabel: copy["action.tryAgain"],
    };
  }
  if (code === "render.interrupted") {
    return {
      title: copy["final.problem.interrupted.title"],
      body: copy["final.problem.interrupted.body"],
      action: "retry",
      actionLabel: copy["action.tryAgain"],
    };
  }
  return {
    title: copy["error.renderFailed.title"],
    body: copy["error.renderFailed.body"],
    action: "retry",
    actionLabel: copy["action.tryAgain"],
  };
}

function finalWorkspaceUnavailablePresentation(): FinalProblemPresentation {
  return {
    title: copy["final.problem.workspaceUnavailable.title"],
    body: copy["final.problem.workspaceUnavailable.body"],
    action: "reload",
    actionLabel: copy["action.reload"],
  };
}

function formatCopy(
  key: keyof typeof copy,
  values: Readonly<Record<string, string | number>>,
): string {
  return Object.entries(values).reduce(
    (result, [name, value]) =>
      result.replaceAll(`{${name}}`, String(value)),
    copy[key],
  );
}

function formatDecimal(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function formatFrameSeconds(frames: number): string {
  return (frames / 30).toFixed(2).replace(/\.00$/u, "").replace(/0$/u, "");
}

function formatBytes(bytes: number): string {
  if (bytes < 1_024) return `${bytes} B`;
  if (bytes < 1_024 * 1_024) return `${(bytes / 1_024).toFixed(1)} KB`;
  if (bytes < 1_024 * 1_024 * 1_024) {
    return `${(bytes / (1_024 * 1_024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1_024 * 1_024 * 1_024)).toFixed(1)} GB`;
}

function formatFrameTime(frames: number, fps: number): string {
  const safeFrames = Math.max(0, Math.floor(frames));
  const wholeSeconds = Math.floor(safeFrames / fps);
  const minutes = Math.floor(wholeSeconds / 60);
  const seconds = wholeSeconds % 60;
  const remainder = safeFrames % fps;
  return [minutes, seconds, remainder]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

function aspectRatioFor(width: number, height: number): "16:9" | "9:16" {
  return width > height ? "16:9" : "9:16";
}

function progressPercent(completed: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, (completed / total) * 100));
}

interface FinalShotTick {
  ordinal: number;
  complete: boolean;
}

function visibleShotTicks(completed: number, total: number): FinalShotTick[] {
  const visible = Math.min(Math.max(0, total), 24);
  return Array.from({ length: visible }, (_, index) => {
    const ordinal =
      visible === total
        ? index + 1
        : Math.max(1, Math.round(((index + 1) * total) / visible));
    return { ordinal, complete: ordinal <= completed };
  });
}

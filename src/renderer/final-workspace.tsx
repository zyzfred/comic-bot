import copy from "../../docs/copy.zh-CN.json";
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

export type FinalWorkspaceOperation = FinalRenderTarget | "cancel" | null;

export interface FinalWorkspaceProps {
  snapshot: FinalWorkspaceSnapshot | null;
  loading: boolean;
  operation: FinalWorkspaceOperation;
  problemCode: string | null;
  videoUrl: string | null;
  videoKind: FinalRenderTarget | null;
  safeAreaEnabled: boolean;
  onGeneratePreview(): void;
  onRenderFinal(): void;
  onCancel(): void;
  onRetry(): void;
  onReload(): void;
  onToggleSafeArea(): void;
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
  onGeneratePreview,
  onRenderFinal,
  onCancel,
  onRetry,
  onReload,
  onToggleSafeArea,
}: FinalWorkspaceProps) {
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
    (phase === "failed" ? "render.failed" : null);
  const problem =
    visibleProblemCode !== null && snapshot === null
      ? finalWorkspaceUnavailablePresentation()
      : visibleProblemCode !== null &&
    (phase === "failed" ||
      visibleProblemCode === "render.video_unavailable" ||
      visibleProblemCode === "render.interrupted")
      ? finalProblemPresentation(
          visibleProblemCode,
          snapshot?.problem?.retryable ?? true,
        )
      : null;
  const canRetry =
    (phase === "failed" || phase === "cancelled") &&
    snapshot?.retryTarget !== null &&
    snapshot?.retryTarget !== undefined &&
    snapshot.problem?.retryable !== false;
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
          ) : problem !== null ? (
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
          ) : null}
        </div>
      </header>
      {problem === null ? null : (
        <aside className="final-render-problem" role="alert">
          <strong>{problem.title}</strong>
          <span>{problem.body}</span>
        </aside>
      )}
      {snapshot?.manualPaddingSeconds === null ||
      snapshot?.manualPaddingSeconds === undefined ? null : (
        <aside
          className="final-manual-padding"
          data-blocking="false"
          role="status"
        >
          <strong>
            {formatCopy("episode.manualPadding", {
              seconds: formatDecimal(snapshot.manualPaddingSeconds),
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

export function isOpaqueFinalVideoUrl(value: string): boolean {
  return /^static-comic-media:\/\/video\/[a-f0-9]{32}$/u.test(value);
}

export function finalProblemPresentation(
  code: string,
  retryable: boolean,
): FinalProblemPresentation {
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
    action: retryable ? "retry" : "reload",
    actionLabel: copy[retryable ? "action.tryAgain" : "action.reload"],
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

import type { FormEvent } from "react";

import copy from "../../docs/copy.zh-CN.json";
import type {
  EpisodeIndexEntry,
  EpisodeSourceIndexEntry,
  EpisodeTimelineReviewSnapshot,
  ProjectEpisodeIndexSnapshot,
} from "../shared/episode-timeline-api";
import type {
  EpisodeSubtitleDraft,
  EpisodeSubtitleDraftProblem,
} from "./episode-timeline-workspace-controller";
import "./episode-timeline-workspace.css";

type CopyKey = keyof typeof copy;

function text(key: CopyKey): string {
  return copy[key];
}

function formatText(
  key: CopyKey,
  values: Readonly<Record<string, string | number>>,
): string {
  return Object.entries(values).reduce(
    (result, [name, value]) => result.replaceAll(`{${name}}`, String(value)),
    text(key),
  );
}

function roundedSeconds(frames: number): number {
  return Math.ceil((frames / 30) * 10) / 10;
}

export function formatTimelineDuration(frames: number): string {
  const totalSeconds = roundedSeconds(frames);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.round((totalSeconds - minutes * 60) * 10) / 10;
  if (minutes === 0) {
    return `${seconds} ${text("voice.seconds.unit")}`;
  }
  if (seconds === 0) {
    return formatText("episode.duration.minutes", { minutes });
  }
  return formatText("voice.duration.minutesSeconds", { minutes, seconds });
}

export function formatTimelineTimecode(frames: number): string {
  const totalMilliseconds = Math.round((frames / 30) * 1_000);
  const milliseconds = totalMilliseconds % 1_000;
  const totalSeconds = Math.floor(totalMilliseconds / 1_000);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  const base = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(
    2,
    "0",
  )}.${String(milliseconds).padStart(3, "0")}`;
  return hours === 0 ? base : `${String(hours).padStart(2, "0")}:${base}`;
}

function episodeLabel(ordinal: number): string {
  return formatText("episode.item", {
    ordinal: String(ordinal).padStart(2, "0"),
  });
}

function episodeStatusKey(status: EpisodeIndexEntry["status"]): CopyKey {
  switch (status) {
    case "draft":
      return "episode.status.draft";
    case "processing":
      return "episode.status.processing";
    case "needs_attention":
      return "episode.status.needsAttention";
    case "ready":
      return "episode.status.ready";
    case "exported":
      return "episode.status.exported";
  }
}

function sourceStatusKey(status: EpisodeSourceIndexEntry["status"]): CopyKey {
  switch (status) {
    case "not_ready":
      return "episode.status.notReady";
    case "running":
      return "episode.status.running";
    case "ready":
      return "episode.status.ready";
    case "stale":
      return "episode.status.stale";
    case "failed":
      return "episode.status.failed";
  }
}

function sourceOptionLabel(
  option: Readonly<{ id: string; label: string }>,
  index: ProjectEpisodeIndexSnapshot | null,
): string {
  const source = index?.sources.find(({ sourceId }) => sourceId === option.id);
  return source === undefined
    ? option.label
    : `${option.label} · ${text(sourceStatusKey(source.status))}`;
}

function manualPaddingLabel(frames: number): string {
  return frames === 0
    ? text("episode.manualPaddingNone")
    : formatText("episode.manualPadding", {
        seconds: roundedSeconds(frames),
      });
}

export interface EpisodeTimelineWorkspaceProps {
  sourceOptions: readonly { id: string; label: string }[];
  selectedSourceId: string | null;
  index: ProjectEpisodeIndexSnapshot | null;
  review: EpisodeTimelineReviewSnapshot | null;
  selectedEpisodeId: string | null;
  selectedSubtitleId: string | null;
  loading: boolean;
  reviewLoading: boolean;
  running: boolean;
  saving: boolean;
  sourceSelectionDisabled?: boolean;
  problemCode: string | null;
  problemContext?: "load" | "generate" | null;
  onSelectSource(sourceId: string): void;
  onSelectEpisode(episodeId: string): void;
  onSelectSubtitle(subtitleId: string): void;
  onGenerate(): void;
  onReload(): void;
}

export interface EpisodeSubtitleInspectorProps {
  review: EpisodeTimelineReviewSnapshot | null;
  selectedSubtitleId: string | null;
  draft: EpisodeSubtitleDraft | null;
  editable: boolean;
  saving: boolean;
  problemCode: string | null;
  draftProblem: EpisodeSubtitleDraftProblem | null;
  onChangeDraft(draft: EpisodeSubtitleDraft): void;
  onSave(): void;
  onEditSpokenText(): void;
}

function EpisodeProblem({ generation }: { generation: boolean }) {
  return (
    <div className="episode-problem" role="alert">
      <span className="episode-problem-mark" aria-hidden="true">
        ·
      </span>
      <div>
        <strong>
          {text(
            generation
              ? "episode.problem.generate.title"
              : "episode.problem.title",
          )}
        </strong>
        <p>
          {text(
            generation
              ? "episode.problem.generate.body"
              : "episode.problem.body",
          )}
        </p>
      </div>
    </div>
  );
}

function EpisodeListItem({
  episode,
  selected,
  disabled,
  onSelect,
}: {
  episode: EpisodeIndexEntry;
  selected: boolean;
  disabled: boolean;
  onSelect(): void;
}) {
  return (
    <li>
      <button
        className={`episode-list-item${selected ? " is-selected" : ""}`}
        type="button"
        aria-pressed={selected}
        aria-label={formatText("episode.itemLabel", {
          ordinal: episode.ordinal,
        })}
        disabled={disabled}
        onClick={onSelect}
      >
        <span className="episode-list-ordinal" aria-hidden="true">
          {String(episode.ordinal).padStart(2, "0")}
        </span>
        <span className="episode-list-copy">
          <strong>{episodeLabel(episode.ordinal)}</strong>
          <small>
            {formatText("episode.duration", {
              duration: formatTimelineDuration(episode.actualDurationFrames),
            })}
          </small>
          <small className="episode-list-range">
            {formatText("episode.range", {
              start: formatTimelineTimecode(episode.sourceStartFrame),
              end: formatTimelineTimecode(episode.sourceEndFrame),
            })}
          </small>
        </span>
        <span
          className={`episode-list-status is-${episode.status.replace("_", "-")}`}
        >
          {text(episodeStatusKey(episode.status))}
        </span>
        {episode.manualPaddingFrames === 0 ? null : (
          <span className="episode-list-padding">
            {manualPaddingLabel(episode.manualPaddingFrames)}
          </span>
        )}
      </button>
    </li>
  );
}

function EpisodeReview({
  review,
  selectedSubtitleId,
  saving,
  onSelectSubtitle,
}: {
  review: EpisodeTimelineReviewSnapshot;
  selectedSubtitleId: string | null;
  saving: boolean;
  onSelectSubtitle(subtitleId: string): void;
}) {
  const boundary =
    review.boundaries.find(
      ({ frame }) => frame === review.episode.actualDurationFrames,
    ) ?? review.boundaries.at(-1);
  const duration = formatTimelineDuration(review.episode.actualDurationFrames);
  return (
    <div className="episode-review">
      <section className="episode-review-summary">
        <div className="episode-review-heading">
          <div>
            <p className="eyebrow">{text("episode.timeline.eyebrow")}</p>
            <h3>{episodeLabel(review.episode.ordinal)}</h3>
            <small className="episode-timeline-revision">
              {formatText("episode.timelineRevision", {
                revision: review.timelineRevision,
              })}
            </small>
          </div>
          <strong className="episode-review-duration">{duration}</strong>
        </div>
        <div className="episode-time-spine" aria-hidden="true">
          <span />
          <i />
        </div>
        <dl className="episode-review-facts">
          <div>
            <dt>{text("episode.boundary")}</dt>
            <dd>
              {boundary === undefined
                ? text("episode.boundary.fallback")
                : formatText("episode.boundary.value", {
                    timecode: formatTimelineTimecode(boundary.frame),
                    completeness: Math.round(
                      boundary.storyCompleteness * 100,
                    ),
                  })}
            </dd>
          </div>
          <div>
            <dt>{text("episode.inspector.manualPadding")}</dt>
            <dd
              className={
                review.episode.manualPaddingFrames === 0
                  ? undefined
                  : "is-attention"
              }
            >
              {manualPaddingLabel(review.episode.manualPaddingFrames)}
            </dd>
          </div>
        </dl>
        {review.episode.manualPaddingFrames === 0 ? null : (
          <p className="episode-padding-hint">
            {text("episode.manualPaddingHint")}
          </p>
        )}
      </section>

      <section
        className="episode-subtitle-section"
        aria-labelledby="episode-subtitle-heading"
      >
        <header>
          <div>
            <p className="eyebrow">{text("episode.subtitles")}</p>
            <h3 id="episode-subtitle-heading">
              {text("episode.timeline.title")}
            </h3>
          </div>
          <span>
            {formatText("episode.subtitleCount", {
              count: review.subtitles.length,
            })}
          </span>
        </header>
        <ol className="episode-subtitle-list">
          {review.subtitles.map((subtitle, index) => {
            const selected = subtitle.id === selectedSubtitleId;
            return (
              <li key={subtitle.id}>
                <button
                  className={`episode-subtitle-block${
                    selected ? " is-selected" : ""
                  }`}
                  type="button"
                  aria-pressed={selected}
                  aria-label={formatText("episode.subtitleLabel", {
                    index: index + 1,
                  })}
                  disabled={saving}
                  onClick={() => onSelectSubtitle(subtitle.id)}
                >
                  <span className="episode-subtitle-time">
                    {formatText("episode.range", {
                      start: formatTimelineTimecode(subtitle.startFrame),
                      end: formatTimelineTimecode(subtitle.endFrame),
                    })}
                  </span>
                  <span className="episode-subtitle-copy">
                    {subtitle.displayText}
                  </span>
                  {subtitle.edited || subtitle.timingEdited ? (
                    <span className="episode-subtitle-badges">
                      {subtitle.edited ? (
                        <small>{text("episode.subtitleEdited")}</small>
                      ) : null}
                      {subtitle.timingEdited ? (
                        <small>{text("episode.subtitleTimingEdited")}</small>
                      ) : null}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}

export function EpisodeTimelineWorkspace({
  sourceOptions,
  selectedSourceId,
  index,
  review,
  selectedEpisodeId,
  selectedSubtitleId,
  loading,
  reviewLoading,
  running,
  saving,
  sourceSelectionDisabled = false,
  problemCode,
  problemContext = null,
  onSelectSource,
  onSelectEpisode,
  onSelectSubtitle,
  onGenerate,
  onReload,
}: EpisodeTimelineWorkspaceProps) {
  const source = index?.sources.find(
    ({ sourceId }) => sourceId === selectedSourceId,
  );
  const episodes = source?.episodes ?? [];
  const generation = episodes.length === 0;
  const hasProblem =
    problemCode !== null || (source?.problem ?? null) !== null;
  const generationProblem =
    problemContext === "generate" ||
    (problemContext === null &&
      (generation || source?.status === "stale"));
  const generationBlocked =
    source === undefined || ["not_ready", "running"].includes(source.status);

  return (
    <section
      className="episode-workspace"
      role="region"
      aria-label={text("episode.workspace")}
      aria-busy={loading || running || reviewLoading}
    >
      <header className="episode-workspace-header">
        <div>
          <p className="eyebrow">{text("episode.eyebrow")}</p>
          <h2>{text("episode.title")}</h2>
          <p>{text("episode.description")}</p>
        </div>
        <div className="episode-header-controls">
          {source === undefined ? null : (
            <span
              className={`episode-source-status is-${source.status.replace(
                "_",
                "-",
              )}`}
              role="status"
            >
              <i aria-hidden="true" />
              {text(sourceStatusKey(source.status))}
            </span>
          )}
          <label className="episode-source-picker">
            <span>{text("episode.source")}</span>
            <select
              value={selectedSourceId ?? ""}
              disabled={
                sourceSelectionDisabled || loading || running || saving
              }
              onChange={(event) => onSelectSource(event.currentTarget.value)}
            >
              {sourceOptions.map((option) => (
                <option value={option.id} key={option.id}>
                  {sourceOptionLabel(option, index)}
                </option>
              ))}
            </select>
          </label>
          {problemContext === "load" && index === null ? null : (
            <button
              className="button button-primary"
              type="button"
              disabled={
                selectedSourceId === null ||
                generationBlocked ||
                loading ||
                running ||
                saving
              }
              onClick={onGenerate}
            >
              {running
                ? text("episode.generating")
                : text(generation ? "episode.generate" : "episode.update")}
            </button>
          )}
        </div>
      </header>

      <div className="episode-workspace-body">
        {hasProblem && episodes.length > 0 ? (
          <div className="episode-inline-problem">
            <EpisodeProblem generation={generationProblem} />
            <button
              className="button button-secondary"
              type="button"
              disabled={loading || running}
              onClick={generationProblem ? onGenerate : onReload}
            >
              {text(
                generationProblem ? "action.tryAgain" : "episode.reload",
              )}
            </button>
          </div>
        ) : null}
        {loading && index === null ? (
          <p className="episode-loading" role="status">
            {text("episode.loading")}
          </p>
        ) : hasProblem && episodes.length === 0 ? (
          <div className="episode-problem-shell">
            <EpisodeProblem generation={generationProblem} />
            <button
              className="button button-secondary"
              type="button"
              disabled={loading || running}
              onClick={generationProblem ? onGenerate : onReload}
            >
              {text(
                generationProblem ? "action.tryAgain" : "episode.reload",
              )}
            </button>
          </div>
        ) : episodes.length === 0 ? (
          <div className="episode-empty-state">
            <span className="episode-empty-mark" aria-hidden="true">
              00
            </span>
            <p className="eyebrow">{text("episode.empty.eyebrow")}</p>
            <h3>{text("episode.empty.title")}</h3>
            <p>{text("episode.empty.body")}</p>
            <small>{text("episode.empty.hint")}</small>
            <button
              className="button button-primary"
              type="button"
              disabled={
                selectedSourceId === null || generationBlocked || running
              }
              onClick={onGenerate}
            >
              {running
                ? text("episode.generating")
                : text("episode.generate")}
            </button>
          </div>
        ) : (
          <div className="episode-workspace-grid">
            <aside className="episode-list-panel">
              <header>
                <span>{text("episode.list")}</span>
                <small>
                  {formatText("episode.summary", { count: episodes.length })}
                </small>
              </header>
              <ol className="episode-list">
                {episodes.map((episode) => (
                  <EpisodeListItem
                    key={episode.id}
                    episode={episode}
                    selected={episode.id === selectedEpisodeId}
                    disabled={saving}
                    onSelect={() => onSelectEpisode(episode.id)}
                  />
                ))}
              </ol>
            </aside>
            <div className="episode-review-panel">
              {reviewLoading ? (
                <p className="episode-review-loading" role="status">
                  {text("episode.reviewLoading")}
                </p>
              ) : review === null ? (
                <p className="episode-review-loading" role="status">
                  {text(
                    hasProblem
                      ? "episode.problem.body"
                      : "episode.reviewLoading",
                  )}
                </p>
              ) : (
                <EpisodeReview
                  review={review}
                  selectedSubtitleId={selectedSubtitleId}
                  saving={saving}
                  onSelectSubtitle={onSelectSubtitle}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export function EpisodeSubtitleInspector({
  review,
  selectedSubtitleId,
  draft: controlledDraft,
  editable,
  saving,
  problemCode,
  draftProblem,
  onChangeDraft,
  onSave,
  onEditSpokenText,
}: EpisodeSubtitleInspectorProps) {
  const subtitle = review?.subtitles.find(
    ({ id }) => id === selectedSubtitleId,
  );
  const draft = controlledDraft ?? {
    displayText: subtitle?.displayText ?? "",
    startFrame: String(subtitle?.startFrame ?? 0),
    endFrame: String(subtitle?.endFrame ?? 0),
  };

  if (review === null) {
    return (
      <p className="episode-inspector-empty">
        {text("episode.inspector.empty")}
      </p>
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (subtitle !== undefined && editable) {
      onSave();
    }
  };
  const unchanged =
    subtitle !== undefined &&
    draft.displayText === subtitle.displayText &&
    draft.startFrame === String(subtitle.startFrame) &&
    draft.endFrame === String(subtitle.endFrame);

  return (
    <div className="episode-inspector">
      <dl className="project-facts episode-inspector-facts">
        <div>
          <dt>{text("episode.inspector.episode")}</dt>
          <dd>{episodeLabel(review.episode.ordinal)}</dd>
        </div>
        <div>
          <dt>{text("episode.inspector.duration")}</dt>
          <dd>{formatTimelineDuration(review.episode.actualDurationFrames)}</dd>
        </div>
        <div>
          <dt>{text("episode.inspector.source")}</dt>
          <dd>{review.episode.sourceLabel}</dd>
        </div>
        <div>
          <dt>{text("episode.inspector.state")}</dt>
          <dd>{text(episodeStatusKey(review.episode.status))}</dd>
        </div>
        <div>
          <dt>{text("episode.inspector.manualPadding")}</dt>
          <dd
            className={
              review.episode.manualPaddingFrames === 0
                ? undefined
                : "is-attention"
            }
          >
            {manualPaddingLabel(review.episode.manualPaddingFrames)}
          </dd>
        </div>
      </dl>

      {subtitle === undefined ? (
        <p className="episode-inspector-empty is-compact">
          {text("episode.inspector.empty")}
        </p>
      ) : (
        <form
          className="episode-subtitle-form"
          noValidate
          onSubmit={submit}
        >
          {editable ? null : (
            <p className="episode-form-problem" role="alert">
              {text("episode.inspector.authorityStale")}
            </p>
          )}
          <label>
            <span>{text("episode.inspector.displayText")}</span>
            <textarea
              name="subtitle-display-text"
              rows={5}
              maxLength={4_096}
              required
              value={draft.displayText}
              disabled={saving || !editable}
              onChange={(event) =>
                onChangeDraft({
                  ...draft,
                  displayText: event.currentTarget.value,
                })
              }
            />
          </label>
          <div className="episode-frame-grid">
            <EpisodeFrameControl
              kind="start"
              value={draft.startFrame}
              maximum={review.episode.actualDurationFrames}
              disabled={saving || !editable}
              onChange={(startFrame) =>
                onChangeDraft({ ...draft, startFrame })
              }
            />
            <EpisodeFrameControl
              kind="end"
              value={draft.endFrame}
              maximum={review.episode.actualDurationFrames}
              disabled={saving || !editable}
              onChange={(endFrame) => onChangeDraft({ ...draft, endFrame })}
            />
          </div>
          <p className="episode-form-hint episode-timing-hint">
            {text("episode.inspector.timingHint")}
          </p>
          <p className="episode-form-hint">
            {text("episode.inspector.displayHint")}
          </p>
          {draftProblem === null ? null : (
            <p className="episode-form-problem" role="alert">
              {text(episodeDraftProblemCopyKey(draftProblem))}
            </p>
          )}
          {problemCode === null ? null : (
            <p className="episode-form-problem" role="alert">
              {text("episode.inspector.problem")}
            </p>
          )}
          <button
            className="button button-primary"
            disabled={
              saving ||
              !editable ||
              unchanged
            }
          >
            {text(
              saving
                ? "episode.inspector.saving"
                : "episode.inspector.save",
            )}
          </button>

          <div className="episode-spoken-copy">
            <div>
              <span>{text("episode.inspector.spokenText")}</span>
              <small>{text("episode.inspector.spokenReadOnly")}</small>
            </div>
            <p role="textbox" aria-readonly="true">
              {subtitle.spokenText}
            </p>
            <button
              className="button button-secondary"
              type="button"
              disabled={saving}
              onClick={onEditSpokenText}
            >
              {text("episode.inspector.editSpoken")}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function EpisodeFrameControl({
  kind,
  value,
  maximum,
  disabled,
  onChange,
}: {
  kind: "start" | "end";
  value: string;
  maximum: number;
  disabled: boolean;
  onChange(value: string): void;
}) {
  const inputId = `subtitle-${kind}-frame`;
  const copyKey =
    kind === "start"
      ? "episode.inspector.startFrame"
      : "episode.inspector.endFrame";
  const frame = draftFrameForTimecode(value);
  return (
    <label className="episode-frame-control" htmlFor={inputId}>
      <span>{text(copyKey)}</span>
      <input
        id={inputId}
        name={inputId}
        type="number"
        inputMode="numeric"
        min={0}
        max={maximum}
        step={1}
        required
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      <output htmlFor={inputId}>
        {frame === null
          ? text("episode.inspector.timecodeUnavailable")
          : formatText("episode.inspector.frameTime", {
              timecode: formatTimelineTimecode(frame),
              frame,
            })}
      </output>
    </label>
  );
}

function draftFrameForTimecode(value: string): number | null {
  const frame = Number(value);
  return value.trim().length > 0 && Number.isSafeInteger(frame) && frame >= 0
    ? frame
    : null;
}

function episodeDraftProblemCopyKey(
  problem: EpisodeSubtitleDraftProblem,
): CopyKey {
  return `episode.inspector.validation.${problem}` as CopyKey;
}

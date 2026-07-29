import { memo, type CSSProperties } from "react";

import copy from "../../docs/copy.zh-CN.json";
import type {
  CandidateImageShotProjection,
  CandidateImageShotStatus,
  EpisodeCandidateImagesSnapshot,
} from "../shared/candidate-image-api";
import type {
  CandidateImagesOperation,
  CandidateImagesProblemContext,
} from "./candidate-images-workspace-controller";
import "./candidate-images-workspace.css";

export type {
  CandidateImagesOperation,
  CandidateImagesProblemContext,
} from "./candidate-images-workspace-controller";

type CopyKey = keyof typeof copy;

export interface CandidateImagesWorkspaceProps {
  snapshot: EpisodeCandidateImagesSnapshot | null;
  episodeOptions: readonly { id: string; label: string }[];
  selectedEpisodeId: string | null;
  loading: boolean;
  operation: CandidateImagesOperation;
  problemCode: string | null;
  problemContext: CandidateImagesProblemContext | null;
  onSelectEpisode(episodeId: string): void;
  onGenerate(): void;
  onOpenBrowser(): void;
  onContinue(): void;
  onReload(): void;
  onReopenProject(): void;
  onRetryShot(shotId: string): void;
}

function text(key: CopyKey): string {
  return copy[key];
}

function formatCopy(
  key: CopyKey,
  values: Readonly<Record<string, string>>,
): string {
  return Object.entries(values).reduce(
    (result, [name, value]) => result.replaceAll(`{${name}}`, value),
    text(key),
  );
}

const shotStatusCopyKeys = {
  not_started: "images.status.notStarted",
  running: "images.status.running",
  waiting_for_user: "images.status.waiting",
  partial: "images.status.partial",
  ready: "images.status.ready",
  failed: "images.status.failed",
  stale: "images.status.stale",
} as const satisfies Record<CandidateImageShotStatus, CopyKey>;

const candidateOrdinals = [1, 2, 3, 4] as const;
const candidateShotRenderingStyle = {
  contentVisibility: "auto",
  containIntrinsicSize: "0px 184px",
} satisfies CSSProperties;

interface CandidateShotRowProps {
  shot: CandidateImageShotProjection;
  ordinal: number;
  operation: CandidateImagesOperation;
  onRetryShot(shotId: string): void;
}

const CandidateShotRow = memo(function CandidateShotRow({
  shot,
  ordinal,
  operation,
  onRetryShot,
}: CandidateShotRowProps) {
  const failurePresentation =
    shot.status === "failed" && shot.problem !== null
      ? problemPresentation(shot.problem.code, "retry")
      : null;
  return (
    <article
      className="candidate-shot-row"
      data-shot-status={shot.status}
      role="listitem"
      style={candidateShotRenderingStyle}
    >
      <header className="candidate-shot-heading">
        <div className="candidate-shot-index">
          <span aria-hidden="true">{String(ordinal).padStart(2, "0")}</span>
          <div>
            <strong>
              {formatCopy("images.shot.ordinal", {
                ordinal: String(ordinal).padStart(2, "0"),
              })}
            </strong>
            <small>
              {formatCopy("images.shot.candidates", {
                count: String(shot.candidates.length),
              })}
            </small>
          </div>
        </div>
        <div className="candidate-shot-state">
          <span>{text(shotStatusCopyKeys[shot.status])}</span>
          {shot.status === "failed" && shot.problem?.retryable === true ? (
            <button
              type="button"
              disabled={operation !== null}
              onClick={() => onRetryShot(shot.shotId)}
            >
              {operation?.kind === "retry" &&
              operation.shotId === shot.shotId
                ? text("images.retrying")
                : text("images.shot.retry")}
            </button>
          ) : null}
        </div>
      </header>
      <div className="candidate-shot-copy">
        {failurePresentation === null ? null : (
          <div className="candidate-shot-problem">
            <strong>{text(failurePresentation.title)}</strong>
            <p>{text(failurePresentation.body)}</p>
          </div>
        )}
        <p className="candidate-shot-prompt">{shot.prompt}</p>
      </div>
      <div className="candidate-shot-technical">
        <span>{shot.model}</span>
        <span>{shot.sourceRatio}</span>
      </div>
      <ol className="candidate-contact-strip">
        {candidateOrdinals.map((candidateOrdinal) => {
          const candidate = shot.candidates.find(
            ({ ordinal: storedOrdinal }) => storedOrdinal === candidateOrdinal,
          );
          const failed = shot.failedOrdinals.includes(candidateOrdinal);
          return (
            <li
              key={candidateOrdinal}
              data-candidate-state={
                candidate === undefined ? (failed ? "failed" : "empty") : "ready"
              }
            >
              <span className="candidate-contact-ordinal">
                {String(candidateOrdinal).padStart(2, "0")}
              </span>
              {candidate === undefined ? (
                <span className="candidate-contact-empty">
                  {text(
                    failed
                      ? "images.status.failed"
                      : "images.status.notStarted",
                  )}
                </span>
              ) : (
                <>
                  <strong>
                    {candidate.width} × {candidate.height}
                  </strong>
                  <code>{candidate.sha256.slice(0, 10)}</code>
                </>
              )}
            </li>
          );
        })}
      </ol>
    </article>
  );
});

interface CandidateImagesProblemPresentation {
  title: CopyKey;
  body: CopyKey;
  action: "reload" | "reopen" | null;
}

function problemPresentation(
  code: string,
  context: CandidateImagesProblemContext | null,
): CandidateImagesProblemPresentation {
  if (code === "project.recovery_required") {
    return {
      title: "images.problem.load.title",
      body: "images.problem.load.body",
      action: "reopen",
    };
  }
  if (
    code === "images.prompt_required" ||
    code === "storyboard.inputs_required" ||
    code === "storyboard.rough_mix_required"
  ) {
    return {
      title: "images.problem.prerequisite.title",
      body: "images.problem.prerequisite.body",
      action: null,
    };
  }
  if (code === "images.download_failed") {
    return {
      title: "images.problem.downloadFailed.title",
      body: "images.problem.downloadFailed.body",
      action: "reload",
    };
  }
  if (code === "images.page_changed") {
    return {
      title: "images.problem.pageChanged.title",
      body: "images.problem.pageChanged.body",
      action: "reload",
    };
  }
  if (context === "open_browser") {
    return {
      title: "images.problem.browserOpen.title",
      body: "images.problem.browserOpen.body",
      action: null,
    };
  }
  if (code === "images.resource_limit") {
    return {
      title: "images.problem.resourceLimit.title",
      body: "images.problem.resourceLimit.body",
      action: null,
    };
  }
  if (code === "images.interrupted") {
    return {
      title: "images.problem.interrupted.title",
      body: "images.problem.interrupted.body",
      action: "reload",
    };
  }
  if (code === "images.retry_limit") {
    return {
      title: "images.problem.retryLimit.title",
      body: "images.problem.retryLimit.body",
      action: null,
    };
  }
  if (context === "load" || code === "images.workspace_failed") {
    return {
      title: "images.problem.load.title",
      body: "images.problem.load.body",
      action: "reload",
    };
  }
  return {
    title: "images.problem.generationFailed.title",
    body: "images.problem.generationFailed.body",
    action: "reload",
  };
}

function CandidateImagesProblem({
  code,
  context,
  onReload,
  onReopenProject,
}: {
  code: string;
  context: CandidateImagesProblemContext | null;
  onReload(): void;
  onReopenProject(): void;
}) {
  const presentation = problemPresentation(code, context);
  return (
    <section className="candidate-images-problem" role="alert">
      <div>
        <strong>{text(presentation.title)}</strong>
        <p>{text(presentation.body)}</p>
      </div>
      {presentation.action === null ? null : (
        <button
          type="button"
          onClick={
            presentation.action === "reopen" ? onReopenProject : onReload
          }
        >
          {text(
            presentation.action === "reopen"
              ? "action.reopenProject"
              : "action.reload",
          )}
        </button>
      )}
    </section>
  );
}

export function CandidateImagesInspector({
  snapshot,
}: {
  snapshot: EpisodeCandidateImagesSnapshot | null;
}) {
  if (snapshot === null) {
    return (
      <p className="candidate-images-inspector-empty">
        {text("images.empty.body")}
      </p>
    );
  }
  const interactionShotId = snapshot.interaction?.shotId;
  const shot =
    snapshot.shots.find(({ shotId }) => shotId === interactionShotId) ??
    snapshot.shots.find(({ status }) => status === "failed") ??
    snapshot.shots.find(
      ({ status }) =>
        status === "waiting_for_user" || status === "running",
    ) ??
    snapshot.shots[0];
  const ordinal =
    shot === undefined
      ? 0
      : snapshot.shots.findIndex(({ shotId }) => shotId === shot.shotId) + 1;
  return (
    <div className="candidate-images-inspector">
      <p className="candidate-images-inspector-progress">
        {formatCopy("images.progress", {
          completed: String(snapshot.completedShotCount),
          total: String(snapshot.totalShotCount),
        })}
      </p>
      {shot === undefined ? (
        <p className="candidate-images-inspector-empty">
          {text("images.empty.body")}
        </p>
      ) : (
        <section>
          <div className="candidate-images-inspector-shot-heading">
            <strong>
              {formatCopy("images.shot.ordinal", {
                ordinal: String(ordinal).padStart(2, "0"),
              })}
            </strong>
            <span>{text(shotStatusCopyKeys[shot.status])}</span>
          </div>
          <p>{shot.prompt}</p>
          <dl>
            <div>
              <dt>{shot.model}</dt>
              <dd>{shot.sourceRatio}</dd>
            </div>
            <div>
              <dt>
                {formatCopy("images.shot.candidates", {
                  count: String(shot.candidates.length),
                })}
              </dt>
              <dd>
                <code>{shot.generationInputSha256.slice(0, 10)}</code>
              </dd>
            </div>
          </dl>
        </section>
      )}
    </div>
  );
}

export function CandidateImagesWorkspace({
  snapshot,
  selectedEpisodeId,
  episodeOptions,
  loading,
  operation,
  problemCode,
  problemContext,
  onSelectEpisode,
  onGenerate,
  onOpenBrowser,
  onContinue,
  onReload,
  onReopenProject,
  onRetryShot,
}: CandidateImagesWorkspaceProps) {
  const waitingForUser = snapshot !== null && snapshot.interaction !== null;
  const recoveringSubmission =
    snapshot?.interaction?.kind === "recovery_required";
  const canStart =
    snapshot !== null &&
    snapshot.promptManifestRevision !== null &&
    (snapshot.status === "not_started" || snapshot.status === "stale");
  const hasContactSheet =
    snapshot !== null &&
    snapshot.promptManifestRevision !== null &&
    snapshot.shots.length > 0;
  return (
    <section
      className="candidate-images-workspace"
      aria-label={text("images.workspace")}
    >
      <header className="candidate-images-header">
        <div>
          <p className="eyebrow">{text("images.eyebrow")}</p>
          <h2>{text("images.title")}</h2>
          <p>{text("images.description")}</p>
        </div>
        <label>
          <span>{text("images.episode")}</span>
          <select
            value={selectedEpisodeId ?? ""}
            disabled={loading || operation !== null}
            onChange={(event) => onSelectEpisode(event.currentTarget.value)}
          >
            {episodeOptions.map((episode) => (
              <option key={episode.id} value={episode.id}>
                {episode.label}
              </option>
            ))}
          </select>
        </label>
      </header>
      {problemCode === null ? null : (
        <CandidateImagesProblem
          code={problemCode}
          context={problemContext}
          onReload={onReload}
          onReopenProject={onReopenProject}
        />
      )}
      {waitingForUser ? (
        <section
          className="candidate-images-takeover"
          data-priority="takeover"
          role="alert"
        >
          <div>
            <strong>
              {text(
                recoveringSubmission
                  ? "browser.recovery.title"
                  : "browser.verification.title",
              )}
            </strong>
            <p>
              {text(
                recoveringSubmission
                  ? "browser.recovery.body"
                  : "browser.verification.body",
              )}
            </p>
          </div>
          <div className="candidate-images-takeover-actions">
            <button
              type="button"
              disabled={operation !== null}
              onClick={onOpenBrowser}
            >
              {operation?.kind === "open_browser"
                ? text("images.openingBrowser")
                : text("action.openChrome")}
            </button>
            <button
              type="button"
              className="button button-primary"
              disabled={operation !== null}
              onClick={onContinue}
            >
              {operation?.kind === "continue"
                ? text("images.continuing")
                : text(
                    recoveringSubmission
                      ? "browser.recovery.check"
                      : "browser.verification.done",
                  )}
            </button>
          </div>
        </section>
      ) : null}
      {loading && snapshot === null ? (
        <p className="candidate-images-loading" role="status">
          {text("images.loading")}
        </p>
      ) : !hasContactSheet && problemCode === null ? (
        <section className="candidate-images-empty">
          <h3>{text("images.empty.title")}</h3>
          <p>{text("images.empty.body")}</p>
        </section>
      ) : !hasContactSheet || snapshot === null ? null : (
        <>
          <div className="candidate-images-summary">
            <strong>
              {formatCopy("images.progress", {
                completed: String(snapshot.completedShotCount),
                total: String(snapshot.totalShotCount),
              })}
            </strong>
            <div className="candidate-images-summary-actions">
              {!waitingForUser ? (
                <button
                  type="button"
                  disabled={operation !== null}
                  onClick={onOpenBrowser}
                >
                  {operation?.kind === "open_browser"
                    ? text("images.openingBrowser")
                    : text("action.openChrome")}
                </button>
              ) : null}
              {canStart ? (
                <button
                  type="button"
                  className="button button-primary"
                  disabled={operation !== null}
                  onClick={onGenerate}
                >
                  {operation?.kind === "generate"
                    ? text("images.generating")
                    : text("action.startImages")}
                </button>
              ) : null}
            </div>
          </div>
          <div
            className="candidate-contact-sheet"
            role="list"
            aria-label={text("images.shots")}
          >
            {snapshot.shots.map((shot, index) => (
              <CandidateShotRow
                key={shot.shotId}
                shot={shot}
                ordinal={index + 1}
                operation={operation}
                onRetryShot={onRetryShot}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
}

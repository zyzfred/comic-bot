import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import copy from "../../docs/copy.zh-CN.json";
import type {
  CandidateImagesHumanInteraction,
  CandidateImageBrowserModel,
  CandidateImageShotProjection,
  CandidateImageShotStatus,
  EpisodeCandidateImagesSnapshot,
} from "../shared/candidate-image-api";
import {
  canContinueCandidateImageGeneration,
  isCancellableCandidateImageGenerationOperation,
  shouldDisplayCandidateImagesProblem,
  type CandidateImagesFailureNotice,
  type CandidateImagesOperation,
  type CandidateImagesProblemContext,
} from "./candidate-images-workspace-controller";
import {
  CandidateImagePreviewGrantController,
  type CandidateImagePreviewDescriptor,
  type CandidateImagePreviewState,
} from "./candidate-image-preview-controller";
import {
  candidateGalleryModel,
  type CandidateGalleryFilter,
  type CandidateGalleryShot,
} from "./candidate-gallery-model";
import {
  candidateGalleryKeyboardAction,
  type CandidateGalleryFocus,
} from "./candidate-gallery-navigation";
import {
  candidateContactCssVariables,
  candidateGalleryRowHeight,
  candidateGalleryShotWidth,
  candidateShotUsesCompactLayout,
} from "./candidate-image-layout";
import { ImageReviewPreview } from "./image-review-preview";
import {
  candidateGalleryVirtualWindow,
  type CandidateGalleryView,
} from "./candidate-gallery-virtualizer";
import "./candidate-images-workspace.css";

export type {
  CandidateImagesOperation,
  CandidateImagesProblemContext,
} from "./candidate-images-workspace-controller";

type CopyKey = keyof typeof copy;

export interface CandidateImagesWorkspaceProps {
  /** Project session fences preview grants when two projects share an Episode revision. */
  projectId?: string;
  snapshot: EpisodeCandidateImagesSnapshot | null;
  episodeOptions: readonly { id: string; label: string }[];
  selectedEpisodeId: string | null;
  loading: boolean;
  operation: CandidateImagesOperation;
  stopping?: boolean;
  problemCode: string | null;
  problemContext: CandidateImagesProblemContext | null;
  onSelectEpisode(episodeId: string): void;
  onChangeProjectImageModel(model: CandidateImageBrowserModel): void;
  onCompilePrompts(): void;
  onOpenAgentSettings(): void;
  onGenerate(): void;
  onStop?(): void;
  onOpenBrowser(): void;
  onContinue(): void;
  onReload(): void;
  onReopenProject(): void;
  onRetryFailures(): void;
  onRetryShot(shotId: string): void;
  onRegenerateShot?(shotId: string): void;
  onSelectCandidate(shotId: string, candidateId: string): void;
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

const takeoverCopyKeys = {
  login_required: {
    title: "browser.login.title",
    body: "browser.login.body",
    action: "browser.login.done",
  },
  verification_required: {
    title: "browser.verification.title",
    body: "browser.verification.body",
    action: "browser.verification.done",
  },
  recovery_required: {
    title: "browser.recovery.title",
    body: "browser.recovery.body",
    action: "browser.recovery.check",
  },
} as const satisfies Record<
  CandidateImagesHumanInteraction["kind"],
  Readonly<{ title: CopyKey; body: CopyKey; action: CopyKey }>
>;

const candidateOrdinals = [1, 2, 3, 4] as const;
const candidateImageModels = [
  "jimeng-4.0",
  "jimeng-4.1",
  "jimeng-4.5",
  "jimeng-4.6",
  "jimeng-5.0-lite",
] as const satisfies readonly CandidateImageBrowserModel[];
const candidateImageModelLabels: Readonly<
  Record<CandidateImageBrowserModel, string>
> = {
  "jimeng-4.0": "即梦 4.0",
  "jimeng-4.1": "即梦 4.1",
  "jimeng-4.5": "即梦 4.5",
  "jimeng-4.6": "即梦 4.6",
  "jimeng-5.0-lite": "即梦 5.0 Lite",
};
const candidateGalleryOverscanRows = 2;
const candidateGalleryInitialViewportHeight = 560;
const candidateGalleryViews = ["list", "grid"] as const;
const candidateGalleryFilters = [
  "all",
  "missing",
  "failed",
  "default",
  "manual",
] as const;

const galleryViewCopyKeys = {
  list: "images.view.list",
  grid: "images.view.grid",
} as const satisfies Record<CandidateGalleryView, CopyKey>;

const galleryFilterCopyKeys = {
  all: "images.filter.all",
  missing: "images.filter.missing",
  failed: "images.filter.failed",
  default: "images.filter.default",
  manual: "images.filter.manual",
} as const satisfies Record<CandidateGalleryFilter, CopyKey>;

type CandidateProjection = CandidateImageShotProjection["candidates"][number];

interface CandidateShotRowProps {
  shot: CandidateImageShotProjection;
  ordinal: number;
  operation: CandidateImagesOperation;
  generationBlocked: boolean;
  previewIdentity: string;
  previewStates: ReadonlyMap<string, CandidateImagePreviewState>;
  focusedCandidate: CandidateGalleryFocus | null;
  tabbableCandidateKey: string | null;
  onRetryShot(shotId: string): void;
  onRegenerateShot(shotId: string): void;
  onSelectCandidate(shotId: string, candidateId: string): void;
  onFocusCandidate(shotId: string, candidateId: string): void;
  onCandidateKeyDown(shotId: string, candidateId: string, key: string): void;
  onRetryPreview(key: string): void;
  registerCandidateButton(key: string, button: HTMLButtonElement | null): void;
}

const CandidateShotRow = memo(function CandidateShotRow({
  shot,
  ordinal,
  operation,
  generationBlocked,
  previewIdentity,
  previewStates,
  focusedCandidate,
  tabbableCandidateKey,
  onRetryShot,
  onRegenerateShot,
  onSelectCandidate,
  onFocusCandidate,
  onCandidateKeyDown,
  onRetryPreview,
  registerCandidateButton,
}: CandidateShotRowProps) {
  const [expandedCandidateId, setExpandedCandidateId] = useState<string | null>(
    null,
  );
  const failurePresentation =
    (shot.status === "failed" || shot.status === "partial") &&
    shot.problem !== null
      ? problemPresentation(shot.problem.code, "retry")
      : null;
  const contactStyle = candidateContactCssVariables(
    shot.sourceRatio,
  ) as CSSProperties;
  return (
    <article
      className="candidate-shot-row"
      data-shot-status={shot.status}
      role="listitem"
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
              disabled={operation !== null || generationBlocked}
              onClick={() => onRetryShot(shot.shotId)}
            >
              {operation?.kind === "retry" && operation.shotId === shot.shotId
                ? text("images.retrying")
                : text(
                    shot.canContinueSubmittedTask === true ||
                      shot.problem.code === "images.recovery_available"
                      ? "images.shot.resume"
                      : "images.shot.retry",
                  )}
            </button>
          ) : null}
          {shot.status !== "running" &&
          shot.status !== "waiting_for_user" &&
          shot.status !== "not_started" ? (
            <button
              type="button"
              disabled={operation !== null || generationBlocked}
              onClick={() => onRegenerateShot(shot.shotId)}
            >
              {operation?.kind === "regenerate" &&
              operation.shotId === shot.shotId
                ? text("images.regenerating")
                : text("images.shot.regenerate")}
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
      <ol
        className="candidate-contact-strip"
        data-image-ratio={shot.sourceRatio}
        style={contactStyle}
      >
        {candidateOrdinals.map((candidateOrdinal) => {
          const candidate = shot.candidates.find(
            ({ ordinal: storedOrdinal }) => storedOrdinal === candidateOrdinal,
          );
          const failed = shot.failedOrdinals.includes(candidateOrdinal);
          const selectedMode =
            candidate !== undefined &&
            shot.selection?.candidateId === candidate.id
              ? shot.selection.mode
              : null;
          const savingSelection =
            candidate !== undefined &&
            operation?.kind === "select" &&
            operation.shotId === shot.shotId &&
            operation.candidateId === candidate.id;
          const focusKey =
            candidate === undefined
              ? null
              : candidateFocusKey(shot.shotId, candidate.id);
          const previewKey =
            candidate === undefined
              ? null
              : candidatePreviewKey(previewIdentity, shot.shotId, candidate);
          const previewState =
            previewKey === null
              ? null
              : (previewStates.get(previewKey) ?? { status: "loading" });
          const candidateState = savingSelection
            ? text("images.selection.saving")
            : selectedMode === null
              ? text("images.selection.choose")
              : text(
                  selectedMode === "manual"
                    ? "images.selection.manual"
                    : "images.selection.default",
                );
          const previewReady = previewState?.status === "ready";
          const candidateExpanded = expandedCandidateId === candidate?.id;
          return (
            <li
              className="selection-media-card"
              key={candidateOrdinal}
              data-selected={selectedMode !== null ? "true" : "false"}
              data-expanded={candidateExpanded ? "true" : "false"}
              data-selection-mode={selectedMode ?? undefined}
              data-candidate-state={
                candidate === undefined
                  ? failed
                    ? "failed"
                    : "empty"
                  : "ready"
              }
            >
              {candidate === undefined ? (
                <>
                  <span className="candidate-contact-ordinal">
                    {String(candidateOrdinal).padStart(2, "0")}
                  </span>
                  <span className="candidate-contact-empty">
                    {text(
                      failed
                        ? "images.status.failed"
                        : "images.status.notStarted",
                    )}
                  </span>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="candidate-contact-choice"
                    aria-keyshortcuts="Enter"
                    aria-label={formatCopy("images.candidate.accessible", {
                      shot: String(ordinal).padStart(2, "0"),
                      ordinal: String(candidateOrdinal),
                      state: candidateState,
                    })}
                    aria-pressed={selectedMode !== null}
                    aria-expanded={candidateExpanded}
                    data-focused={
                      focusedCandidate?.shotId === shot.shotId &&
                      focusedCandidate.candidateId === candidate.id
                        ? "true"
                        : undefined
                    }
                    disabled={operation !== null}
                    tabIndex={focusKey === tabbableCandidateKey ? 0 : -1}
                    ref={(button) => {
                      if (focusKey !== null) {
                        registerCandidateButton(focusKey, button);
                      }
                    }}
                    onClick={() => {
                      onSelectCandidate(shot.shotId, candidate.id);
                      if (!previewReady) return;
                      setExpandedCandidateId((current) =>
                        current === candidate.id ? null : candidate.id,
                      );
                    }}
                    onFocus={() => onFocusCandidate(shot.shotId, candidate.id)}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" ||
                        event.key.startsWith("Arrow")
                      ) {
                        event.preventDefault();
                        onCandidateKeyDown(
                          shot.shotId,
                          candidate.id,
                          event.key,
                        );
                      }
                    }}
                  >
                    <span className="candidate-contact-preview">
                      {previewState?.status === "ready" ? (
                        <img
                          src={previewState.mediaUrl}
                          alt=""
                          draggable={false}
                        />
                      ) : (
                        <span>
                          {text(
                            previewState?.status === "failed"
                              ? "images.preview.failed"
                              : "images.preview.loading",
                          )}
                        </span>
                      )}
                    </span>
                    <span className="candidate-contact-meta">
                      <span className="candidate-contact-ordinal">
                        {String(candidateOrdinal).padStart(2, "0")}
                      </span>
                      {selectedMode === null && !savingSelection ? null : (
                        <span className="candidate-selection-badge">
                          {savingSelection
                            ? text("images.selection.saving")
                            : text(
                                selectedMode === "manual"
                                  ? "images.selection.manual"
                                  : "images.selection.default",
                              )}
                        </span>
                      )}
                      <strong>
                        {formatCopy("images.candidate.original", {
                          width: String(candidate.width),
                          height: String(candidate.height),
                        })}
                      </strong>
                      <code>{candidate.sha256.slice(0, 10)}</code>
                    </span>
                  </button>
                  {previewState?.status === "failed" && previewKey !== null ? (
                    <button
                      type="button"
                      className="candidate-preview-retry"
                      onClick={() => onRetryPreview(previewKey)}
                    >
                      {text("images.preview.retry")}
                    </button>
                  ) : null}
                  {candidateExpanded && previewState?.status === "ready" ? (
                    <ImageReviewPreview
                      src={previewState.mediaUrl}
                      alt={formatCopy("images.candidate.accessible", {
                        shot: String(ordinal).padStart(2, "0"),
                        ordinal: String(candidateOrdinal),
                        state: candidateState,
                      })}
                      closeLabel={text("images.preview.collapse")}
                      onClose={() => setExpandedCandidateId(null)}
                    />
                  ) : null}
                </>
              )}
            </li>
          );
        })}
      </ol>
    </article>
  );
});

function candidateFocusKey(shotId: string, candidateId: string): string {
  return `${shotId}\u0000${candidateId}`;
}

function candidatePreviewKey(
  previewIdentity: string,
  shotId: string,
  candidate: CandidateProjection,
): string {
  return `${previewIdentity}\u0000${shotId}\u0000${candidate.id}\u0000${candidate.sha256}`;
}

interface CandidateImagesProblemPresentation {
  title: CopyKey;
  body: CopyKey;
  action: "reload" | "reopen" | "compile" | "settings" | null;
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
    code === "storyboard.rough_mix_required" ||
    code === "storyboard.approval_required"
  ) {
    return {
      title: "images.problem.prerequisite.title",
      body: "images.problem.prerequisite.body",
      action: null,
    };
  }
  if (context === "update_model" || code === "images.model_save_failed") {
    return {
      title: "images.problem.modelSave.title",
      body: "images.problem.modelSave.body",
      action: "reload",
    };
  }
  if (
    context === "compile_prompts" &&
    (code === "agent.batch_unavailable" ||
      code === "agent.cli_production_unavailable")
  ) {
    return {
      title: "images.problem.promptCompile.title",
      body: "images.problem.promptCompile.body",
      action: "settings",
    };
  }
  if (
    context === "compile_prompts" ||
    code === "images.prompt_compile_failed"
  ) {
    return {
      title: "images.problem.promptCompile.title",
      body: "images.problem.promptCompile.body",
      action: "compile",
    };
  }
  if (code === "images.download_failed") {
    return {
      title: "images.problem.downloadFailed.title",
      body: "images.problem.downloadFailed.body",
      action: "reload",
    };
  }
  if (code === "images.provider_busy") {
    return {
      title: "images.problem.providerBusy.title",
      body: "images.problem.providerBusy.body",
      action: null,
    };
  }
  if (code === "images.result_incomplete") {
    return {
      title: "images.problem.resultIncomplete.title",
      body: "images.problem.resultIncomplete.body",
      action: null,
    };
  }
  if (code === "images.result_timeout") {
    return {
      title: "images.problem.resultTimeout.title",
      body: "images.problem.resultTimeout.body",
      action: null,
    };
  }
  if (code === "images.task_not_found") {
    return {
      title: "images.problem.taskNotFound.title",
      body: "images.problem.taskNotFound.body",
      action: null,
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
  if (context === "stop" || code === "images.stop_failed") {
    return {
      title: "images.problem.stop.title",
      body: "images.problem.stop.body",
      action: "reload",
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
  if (code === "images.recovery_available") {
    return {
      title: "images.problem.recoveryAvailable.title",
      body: "images.problem.recoveryAvailable.body",
      action: null,
    };
  }
  if (code === "images.regeneration_required") {
    return {
      title: "images.problem.regenerationRequired.title",
      body: "images.problem.regenerationRequired.body",
      action: null,
    };
  }
  if (code === "images.retry_limit") {
    return {
      title: "images.problem.regenerationRequired.title",
      body: "images.problem.regenerationRequired.body",
      action: "reload",
    };
  }
  if (context === "select" || code === "images.selection_stale") {
    return {
      title: "images.selection.problem.title",
      body: "images.selection.problem.body",
      action: "reload",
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
  onCompilePrompts,
  onOpenAgentSettings,
}: {
  code: string;
  context: CandidateImagesProblemContext | null;
  onReload(): void;
  onReopenProject(): void;
  onCompilePrompts(): void;
  onOpenAgentSettings(): void;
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
          onClick={() => {
            if (presentation.action === "reopen") {
              onReopenProject();
            } else if (presentation.action === "compile") {
              onCompilePrompts();
            } else if (presentation.action === "settings") {
              onOpenAgentSettings();
            } else {
              onReload();
            }
          }}
        >
          {text(
            presentation.action === "reopen"
              ? "action.reopenProject"
              : presentation.action === "compile"
                ? "images.prompts.compile"
                : presentation.action === "settings"
                  ? "action.openSettings"
                  : "action.reload",
          )}
        </button>
      )}
    </section>
  );
}

export function CandidateImagesFailureDialog({
  code,
  context,
  shotOrdinal,
  onClose,
}: {
  code: string;
  context: CandidateImagesProblemContext | null;
  shotOrdinal: number | null;
  onClose(): void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const presentation = problemPresentation(code, context);

  useEffect(() => {
    const dialog = dialogRef.current;
    const returnFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    if (dialog !== null && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLButtonElement>("button")?.focus();
    }
    return () => {
      if (returnFocus?.isConnected === true) returnFocus.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="project-dialog candidate-images-failure-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="candidate-images-failure-title"
      aria-describedby="candidate-images-failure-description"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="project-form">
        <header className="dialog-heading">
          <span className="dialog-index" aria-hidden="true">
            !
          </span>
          <div>
            {shotOrdinal === null ? null : (
              <p className="candidate-images-failure-shot">
                {formatCopy("images.failureDialog.shot", {
                  ordinal: String(shotOrdinal).padStart(2, "0"),
                })}
              </p>
            )}
            <h2 id="candidate-images-failure-title">
              {text(presentation.title)}
            </h2>
            <p id="candidate-images-failure-description">
              {text(presentation.body)}
            </p>
          </div>
        </header>
        <footer className="dialog-actions">
          <button
            className="button button-primary"
            type="button"
            onClick={onClose}
          >
            {text("images.failureDialog.close")}
          </button>
        </footer>
      </div>
    </dialog>
  );
}

export function CandidateImagesFailureNoticeDialog({
  notice,
  onClose,
}: {
  notice: CandidateImagesFailureNotice;
  onClose(): void;
}) {
  return (
    <CandidateImagesFailureDialog
      key={notice.occurrenceId}
      code={notice.code}
      context={notice.context}
      shotOrdinal={notice.shotOrdinal}
      onClose={onClose}
    />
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
      ({ status }) => status === "waiting_for_user" || status === "running",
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

function previewIdentityFor(
  projectSessionId: string,
  snapshot: EpisodeCandidateImagesSnapshot | null,
): string {
  return snapshot === null
    ? "none"
    : `${projectSessionId}\u0000${snapshot.projectRevision}\u0000${snapshot.episodeId}\u0000${snapshot.candidateManifestRevision ?? "none"}`;
}

function candidatePreviewDescriptors(
  projectSessionId: string,
  snapshot: EpisodeCandidateImagesSnapshot | null,
  shots: readonly CandidateGalleryShot[],
): CandidateImagePreviewDescriptor[] {
  if (snapshot === null || snapshot.candidateManifestRevision === null) {
    return [];
  }
  const candidateManifestRevision = snapshot.candidateManifestRevision;
  const previewIdentity = previewIdentityFor(projectSessionId, snapshot);
  return shots.flatMap(({ shot }) =>
    shot.candidates.map((candidate) => ({
      key: candidatePreviewKey(previewIdentity, shot.shotId, candidate),
      projectSessionId,
      episodeId: snapshot.episodeId,
      shotId: shot.shotId,
      candidateId: candidate.id,
      expectedProjectRevision: snapshot.projectRevision,
      expectedCandidateManifestRevision: candidateManifestRevision,
      expectedCandidateSha256: candidate.sha256,
    })),
  );
}

function useCandidateImagePreviewGrants(
  descriptors: readonly CandidateImagePreviewDescriptor[],
): {
  states: ReadonlyMap<string, CandidateImagePreviewState>;
  retry(key: string): void;
} {
  const [states, setStates] = useState<
    ReadonlyMap<string, CandidateImagePreviewState>
  >(() => new Map());
  const descriptorsRef = useRef(descriptors);
  const controllerRef = useRef<CandidateImagePreviewGrantController | null>(
    null,
  );
  descriptorsRef.current = descriptors;
  const signature = descriptors.map(({ key }) => key).join("\u0001");

  useEffect(() => {
    let controller!: CandidateImagePreviewGrantController;
    controller = new CandidateImagePreviewGrantController({
      boundary: window.staticComic,
      onChange: () => setStates(controller.snapshot()),
    });
    controllerRef.current = controller;
    controller.replace(descriptorsRef.current);
    return () => {
      if (controllerRef.current === controller) controllerRef.current = null;
      controller.dispose();
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.replace(descriptorsRef.current);
  }, [signature]);

  const retry = useCallback((key: string) => {
    controllerRef.current?.retry(key);
  }, []);

  return { states, retry };
}

export function CandidateImagesWorkspace({
  projectId = "project_unknown",
  snapshot,
  selectedEpisodeId,
  episodeOptions,
  loading,
  operation,
  stopping = false,
  problemCode,
  problemContext,
  onSelectEpisode,
  onChangeProjectImageModel,
  onCompilePrompts,
  onOpenAgentSettings,
  onGenerate,
  onStop = () => undefined,
  onOpenBrowser,
  onContinue,
  onReload,
  onReopenProject,
  onRetryFailures,
  onRetryShot,
  onRegenerateShot = () => undefined,
  onSelectCandidate,
}: CandidateImagesWorkspaceProps) {
  const contactSheetRef = useRef<HTMLDivElement | null>(null);
  const candidateButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const [galleryView, setGalleryView] = useState<CandidateGalleryView>("list");
  const [galleryFilter, setGalleryFilter] =
    useState<CandidateGalleryFilter>("all");
  const [galleryScrollTop, setGalleryScrollTop] = useState(0);
  const [galleryViewportHeight, setGalleryViewportHeight] = useState(
    candidateGalleryInitialViewportHeight,
  );
  const [galleryViewportWidth, setGalleryViewportWidth] = useState(0);
  const [focusedCandidate, setFocusedCandidate] =
    useState<CandidateGalleryFocus | null>(null);
  const takeoverCopy =
    snapshot?.interaction === null || snapshot?.interaction === undefined
      ? null
      : takeoverCopyKeys[snapshot.interaction.kind];
  const waitingForUser = takeoverCopy !== null;
  const canStart =
    snapshot !== null &&
    snapshot.promptManifestRevision !== null &&
    (snapshot.status === "not_started" || snapshot.status === "stale");
  const canChangeProjectImageModel =
    snapshot !== null && snapshot.interaction === null;
  const canCompilePrompts =
    snapshot !== null &&
    snapshot.promptManifestRevision === null &&
    snapshot.interaction === null &&
    snapshot.status === "not_started";
  const canStopGeneration =
    isCancellableCandidateImageGenerationOperation(operation);
  const visibleProblemCode = shouldDisplayCandidateImagesProblem({
    snapshot,
    operation,
    problemCode,
    problemContext,
  })
    ? problemCode
    : null;
  const hasContactSheet =
    snapshot !== null &&
    snapshot.promptManifestRevision !== null &&
    snapshot.shots.length > 0;
  const retryableFailureCount =
    snapshot?.shots.filter(
      (shot) => shot.status === "failed" && shot.problem?.retryable === true,
    ).length ?? 0;
  const unstartedShotCount =
    snapshot?.shots.filter((shot) => shot.status === "not_started").length ?? 0;
  const retryableFailedShotCount =
    snapshot?.shots.filter(
      (shot) => shot.status === "failed" && shot.problem?.retryable === true,
    ).length ?? 0;
  const continuableShotCount = unstartedShotCount + retryableFailedShotCount;
  const canContinuePendingShots =
    snapshot !== null &&
    !waitingForUser &&
    continuableShotCount > 0 &&
    canContinueCandidateImageGeneration(snapshot);
  const gallery = useMemo(
    () => candidateGalleryModel(snapshot?.shots ?? [], galleryFilter),
    [galleryFilter, snapshot],
  );
  const rowHeight = candidateGalleryRowHeight(
    gallery.shots,
    galleryView,
    galleryViewportWidth,
  );
  const compactCandidateShots = candidateShotUsesCompactLayout(
    candidateGalleryShotWidth(galleryView, galleryViewportWidth),
  );
  const virtualWindow = useMemo(
    () =>
      candidateGalleryVirtualWindow({
        shotCount: gallery.shots.length,
        view: galleryView,
        scrollTop: galleryScrollTop,
        viewportHeight: galleryViewportHeight,
        rowHeight,
        overscanRows: candidateGalleryOverscanRows,
      }),
    [
      gallery.shots.length,
      galleryScrollTop,
      galleryView,
      galleryViewportHeight,
      rowHeight,
    ],
  );
  const mountedGalleryShots = useMemo(
    () =>
      virtualWindow.rows.flatMap((row) =>
        gallery.shots.slice(row.startShotIndex, row.endShotIndexExclusive),
      ),
    [gallery.shots, virtualWindow.rows],
  );
  const previewDescriptors = useMemo(
    () => candidatePreviewDescriptors(projectId, snapshot, mountedGalleryShots),
    [mountedGalleryShots, projectId, snapshot],
  );
  const previews = useCandidateImagePreviewGrants(previewDescriptors);
  const previewIdentity = previewIdentityFor(projectId, snapshot);
  const effectiveFocusedCandidate =
    focusedCandidate !== null &&
    gallery.shots.some(
      ({ shot }) =>
        shot.shotId === focusedCandidate.shotId &&
        shot.candidates.some(({ id }) => id === focusedCandidate.candidateId),
    )
      ? focusedCandidate
      : null;
  const firstCandidate = mountedGalleryShots
    .flatMap(({ shot }) =>
      shot.candidates.map((candidate) => ({ shot, candidate })),
    )
    .at(0);
  const focusedCandidateIsMounted =
    effectiveFocusedCandidate !== null &&
    mountedGalleryShots.some(
      ({ shot }) =>
        shot.shotId === effectiveFocusedCandidate.shotId &&
        shot.candidates.some(
          ({ id }) => id === effectiveFocusedCandidate.candidateId,
        ),
    );
  const tabbableCandidateKey =
    effectiveFocusedCandidate === null || !focusedCandidateIsMounted
      ? firstCandidate === undefined
        ? null
        : candidateFocusKey(
            firstCandidate.shot.shotId,
            firstCandidate.candidate.id,
          )
      : candidateFocusKey(
          effectiveFocusedCandidate.shotId,
          effectiveFocusedCandidate.candidateId,
        );

  useEffect(() => {
    const contactSheet = contactSheetRef.current;
    if (contactSheet === null) return;
    const measure = () => {
      if (contactSheet.clientHeight > 0) {
        setGalleryViewportHeight(contactSheet.clientHeight);
      }
      if (contactSheet.clientWidth > 0) {
        setGalleryViewportWidth(contactSheet.clientWidth);
      }
    };
    measure();
    const ResizeObserverConstructor = globalThis.ResizeObserver;
    if (ResizeObserverConstructor === undefined) return;
    const resizeObserver = new ResizeObserverConstructor(measure);
    resizeObserver.observe(contactSheet);
    return () => resizeObserver.disconnect();
  }, [gallery.shots.length, hasContactSheet]);

  useEffect(() => {
    if (effectiveFocusedCandidate === null) return;
    candidateButtonRefs.current
      .get(
        candidateFocusKey(
          effectiveFocusedCandidate.shotId,
          effectiveFocusedCandidate.candidateId,
        ),
      )
      ?.focus();
  }, [effectiveFocusedCandidate, operation, virtualWindow.startRowIndex]);

  const resetGalleryScroll = useCallback(() => {
    setGalleryScrollTop(0);
    if (contactSheetRef.current !== null) {
      contactSheetRef.current.scrollTop = 0;
    }
  }, []);

  const chooseView = useCallback(
    (nextView: CandidateGalleryView) => {
      if (nextView === galleryView) return;
      setGalleryView(nextView);
      setFocusedCandidate(null);
      resetGalleryScroll();
    },
    [galleryView, resetGalleryScroll],
  );

  const chooseFilter = useCallback(
    (nextFilter: CandidateGalleryFilter) => {
      if (nextFilter === galleryFilter) return;
      setGalleryFilter(nextFilter);
      setFocusedCandidate(null);
      resetGalleryScroll();
    },
    [galleryFilter, resetGalleryScroll],
  );

  const focusCandidate = useCallback((shotId: string, candidateId: string) => {
    setFocusedCandidate({ shotId, candidateId });
  }, []);

  const registerCandidateButton = useCallback(
    (key: string, button: HTMLButtonElement | null) => {
      if (button === null) candidateButtonRefs.current.delete(key);
      else candidateButtonRefs.current.set(key, button);
    },
    [],
  );

  const ensureCandidateMounted = useCallback(
    (target: CandidateGalleryFocus) => {
      const shotPosition = gallery.shots.findIndex(
        ({ shot }) => shot.shotId === target.shotId,
      );
      if (shotPosition < 0) return;
      const rowIndex = Math.floor(shotPosition / virtualWindow.columns);
      if (
        rowIndex >= virtualWindow.startRowIndex &&
        rowIndex < virtualWindow.endRowIndexExclusive
      ) {
        return;
      }
      const nextScrollTop = rowIndex * rowHeight;
      setGalleryScrollTop(nextScrollTop);
      if (contactSheetRef.current !== null) {
        contactSheetRef.current.scrollTop = nextScrollTop;
      }
    },
    [gallery.shots, rowHeight, virtualWindow],
  );

  const handleCandidateKeyDown = useCallback(
    (shotId: string, candidateId: string, key: string) => {
      const action = candidateGalleryKeyboardAction({
        key,
        view: galleryView,
        shots: gallery.shots,
        current: { shotId, candidateId },
      });
      if (action === null) return;
      if (action.kind === "select") {
        onSelectCandidate(action.target.shotId, action.target.candidateId);
        return;
      }
      ensureCandidateMounted(action.target);
      setFocusedCandidate(action.target);
    },
    [ensureCandidateMounted, gallery.shots, galleryView, onSelectCandidate],
  );

  const selectCandidate = useCallback(
    (shotId: string, candidateId: string) => {
      setFocusedCandidate({ shotId, candidateId });
      onSelectCandidate(shotId, candidateId);
    },
    [onSelectCandidate],
  );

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
        {snapshot === null ? null : (
          <div className="candidate-images-style">
            <span>{text("images.style.label")}</span>
            <strong>
              {snapshot.projectImageStylePrefix ?? "二次元仙侠世界"}
            </strong>
          </div>
        )}
        {snapshot === null ? null : (
          <label>
            <span>{text("images.model.label")}</span>
            <select
              name="candidate-image-model"
              value={snapshot.projectImageModel}
              disabled={
                loading || operation !== null || !canChangeProjectImageModel
              }
              onChange={(event) =>
                onChangeProjectImageModel(
                  event.currentTarget.value as CandidateImageBrowserModel,
                )
              }
            >
              {candidateImageModels.map((model) => (
                <option key={model} value={model}>
                  {candidateImageModelLabels[model]}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>
      {visibleProblemCode === null ? null : (
        <CandidateImagesProblem
          code={visibleProblemCode}
          context={problemContext}
          onReload={onReload}
          onReopenProject={onReopenProject}
          onCompilePrompts={onCompilePrompts}
          onOpenAgentSettings={onOpenAgentSettings}
        />
      )}
      {waitingForUser ? (
        <section
          className="candidate-images-takeover"
          data-priority="takeover"
          role="alert"
        >
          <div>
            <strong>{text(takeoverCopy.title)}</strong>
            <p>{text(takeoverCopy.body)}</p>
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
                : text(takeoverCopy.action)}
            </button>
          </div>
        </section>
      ) : null}
      {loading && snapshot === null ? (
        <p className="candidate-images-loading" role="status">
          {text("images.loading")}
        </p>
      ) : !hasContactSheet && visibleProblemCode === null ? (
        <section className="candidate-images-empty">
          <h3>{text("images.empty.title")}</h3>
          <p>{text("images.empty.body")}</p>
          {snapshot !== null && snapshot.promptManifestRevision === null ? (
            <button
              type="button"
              className="button button-primary"
              disabled={!canCompilePrompts || loading || operation !== null}
              onClick={onCompilePrompts}
            >
              {operation?.kind === "compile_prompts"
                ? text("images.prompts.compiling")
                : text("images.prompts.compile")}
            </button>
          ) : null}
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
              {canContinuePendingShots ? (
                <button
                  type="button"
                  className="button button-primary"
                  disabled={operation !== null}
                  onClick={onContinue}
                >
                  {operation?.kind === "continue"
                    ? text("images.continuing")
                    : formatCopy("action.continueRemainingImages", {
                        count: String(continuableShotCount),
                      })}
                </button>
              ) : null}
              {canStopGeneration ? (
                <button
                  type="button"
                  disabled={stopping}
                  aria-busy={stopping}
                  onClick={onStop}
                >
                  {stopping ? text("images.stopping") : text("images.stop")}
                </button>
              ) : null}
              <button
                type="button"
                disabled={
                  operation !== null ||
                  waitingForUser ||
                  retryableFailureCount === 0
                }
                onClick={onRetryFailures}
              >
                {operation?.kind === "retry_failures"
                  ? text("images.retrying")
                  : text("action.retryFailures")}
              </button>
            </div>
          </div>
          <div className="candidate-gallery-toolbar">
            <div
              className="candidate-gallery-segmented"
              role="group"
              aria-label={text("images.view.label")}
            >
              {candidateGalleryViews.map((view) => (
                <button
                  type="button"
                  key={view}
                  aria-pressed={galleryView === view}
                  onClick={() => chooseView(view)}
                >
                  {text(galleryViewCopyKeys[view])}
                </button>
              ))}
            </div>
            <div
              className="candidate-gallery-filters"
              role="group"
              aria-label={text("images.filter.label")}
            >
              {candidateGalleryFilters.map((filter) => {
                const label = text(galleryFilterCopyKeys[filter]);
                return (
                  <button
                    type="button"
                    key={filter}
                    aria-pressed={galleryFilter === filter}
                    onClick={() => chooseFilter(filter)}
                  >
                    {formatCopy("images.filter.count", {
                      label,
                      count: String(gallery.counts[filter]),
                    })}
                  </button>
                );
              })}
            </div>
          </div>
          {gallery.shots.length === 0 ? (
            <section className="candidate-gallery-filter-empty">
              <h3>{text("images.filter.empty.title")}</h3>
              <p>{text("images.filter.empty.body")}</p>
              <button type="button" onClick={() => chooseFilter("all")}>
                {text("images.filter.empty.action")}
              </button>
            </section>
          ) : (
            <div
              className="candidate-contact-sheet"
              role="list"
              aria-label={text("images.shots")}
              ref={contactSheetRef}
              onScroll={(event) =>
                setGalleryScrollTop(event.currentTarget.scrollTop)
              }
            >
              <div
                className="candidate-virtual-canvas"
                style={
                  { height: virtualWindow.totalHeight } satisfies CSSProperties
                }
              >
                {virtualWindow.rows.map((row) => (
                  <div
                    className="candidate-virtual-row"
                    data-view={galleryView}
                    data-virtual-row={row.rowIndex}
                    key={row.rowIndex}
                    style={
                      {
                        height: rowHeight,
                        transform: `translateY(${row.offsetTop}px)`,
                      } satisfies CSSProperties
                    }
                  >
                    {gallery.shots
                      .slice(row.startShotIndex, row.endShotIndexExclusive)
                      .map(({ index, shot }) => (
                        <div
                          className="candidate-shot-cell"
                          data-compact={
                            compactCandidateShots ? "true" : "false"
                          }
                          key={shot.shotId}
                        >
                          <CandidateShotRow
                            shot={shot}
                            ordinal={index + 1}
                            operation={operation}
                            generationBlocked={waitingForUser}
                            previewIdentity={previewIdentity}
                            previewStates={previews.states}
                            focusedCandidate={effectiveFocusedCandidate}
                            tabbableCandidateKey={tabbableCandidateKey}
                            onRetryShot={onRetryShot}
                            onRegenerateShot={onRegenerateShot}
                            onSelectCandidate={selectCandidate}
                            onFocusCandidate={focusCandidate}
                            onCandidateKeyDown={handleCandidateKeyDown}
                            onRetryPreview={previews.retry}
                            registerCandidateButton={registerCandidateButton}
                          />
                        </div>
                      ))}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

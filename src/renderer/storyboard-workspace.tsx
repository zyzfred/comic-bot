import {
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";

import copy from "../../docs/copy.zh-CN.json";
import type { CharacterDesignCatalogDocument } from "../shared/character-design-contract";
import { createCropSafeStoryboardMotion } from "../shared/storyboard-geometry";
import type {
  StoryboardImageModel,
  StoryboardMotionType,
  EpisodeStoryboardShotProjection,
  EpisodeStoryboardSnapshot,
  StoryboardSourceRatio,
  StoryboardShotPatch,
} from "../shared/storyboard-api";
import "./storyboard-workspace.css";

type CopyKey = keyof typeof copy;

type StoryboardView = "list" | "grid" | "timeline";

export type StoryboardApprovalMode = "automatic" | "manual";

export type StoryboardProblemContext =
  | "load"
  | "generate"
  | "save"
  | "retry"
  | "approve"
  | "update_project_model";

const storyboardImageModels = [
  "jimeng-4.0",
  "jimeng-4.1",
  "jimeng-4.5",
  "jimeng-4.6",
] as const satisfies readonly StoryboardImageModel[];

const storyboardMotionCopyKeys = {
  slow_push_in: "motion.pushIn",
  slow_pull_out: "motion.pullOut",
  pan_horizontal: "motion.panHorizontal",
  pan_vertical: "motion.panVertical",
} as const satisfies Record<StoryboardMotionType, CopyKey>;

const storyboardPromptStatusCopyKeys = {
  missing: "storyboard.prompt.missing",
  ready: "storyboard.prompt.ready",
  failed: "storyboard.prompt.failed",
} as const satisfies Record<
  EpisodeStoryboardShotProjection["promptStatus"],
  CopyKey
>;

export type StoryboardOperation =
  | { kind: "generate" | "approve" | "update_project_model" }
  | { kind: "save" | "retry"; shotId: string }
  | null;

export interface StoryboardShotDraft extends StoryboardShotPatch {
  shotId: string;
  startFrame: number;
  endFrame: number;
}

export interface StoryboardWorkspaceProps {
  snapshot: EpisodeStoryboardSnapshot | null;
  episodeOptions: readonly { id: string; label: string }[];
  selectedEpisodeId: string | null;
  selectedShotId: string | null;
  draftDirty: boolean;
  loading: boolean;
  operation: StoryboardOperation;
  problemCode: string | null;
  problemContext?: StoryboardProblemContext | null;
  onSelectEpisode(episodeId: string): void;
  onSelectShot(shotId: string): boolean | void;
  onGenerate(approvalMode: StoryboardApprovalMode): void;
  onChangeProjectImageModel(model: StoryboardImageModel): void;
  onReload(): void;
  onReopenProject?(): void;
  onOpenSettings?(): void;
  onRetryShot(shotId: string): void;
  onApprove(): void;
}

export interface StoryboardShotInspectorProps {
  snapshot: EpisodeStoryboardSnapshot | null;
  characterCatalog?: CharacterDesignCatalogDocument | null;
  selectedShotId: string | null;
  draft: StoryboardShotDraft | null;
  draftDirty: boolean;
  operation: StoryboardOperation;
  problemCode: string | null;
  onChangeDraft(patch: StoryboardShotPatch): void;
  onSave(): void;
  onRetry(): void;
}

interface StoryboardProblemPresentation {
  title: CopyKey;
  body: CopyKey;
  action: null | {
    kind:
      | "reload"
      | "reopen"
      | "open_settings"
      | "generate"
      | "retry"
      | "approve";
    label: CopyKey;
  };
}

function storyboardProblemPresentation(
  code: string,
  context: StoryboardProblemContext | null,
): StoryboardProblemPresentation {
  if (code === "project.recovery_required") {
    return {
      title: "storyboard.problem.recoveryRequired.title",
      body: "storyboard.problem.recoveryRequired.body",
      action: { kind: "reopen", label: "action.reopenProject" },
    };
  }
  if (code === "agent.cli_production_unavailable") {
    return {
      title: "script.problem.productionCli.title",
      body: "script.problem.productionCli.body",
      action: { kind: "open_settings", label: "action.openAgentSettings" },
    };
  }
  if (
    code === "storyboard.workspace_failed" ||
    code === "storyboard.snapshot_invalid" ||
    code === "storyboard.timeline_changed" ||
    code === "storyboard.revision_stale" ||
    code === "project.revision_stale"
  ) {
    return {
      title: "storyboard.problem.load.title",
      body: "storyboard.problem.load.body",
      action: { kind: "reload", label: "action.reload" },
    };
  }
  if (
    code === "storyboard.inputs_required" ||
    code === "storyboard.rough_mix_required"
  ) {
    return {
      title: "storyboard.problem.prerequisite.title",
      body: "storyboard.problem.prerequisite.body",
      action: null,
    };
  }
  if (
    code.endsWith(".resource_limit") ||
    code === "storyboard.revision_limit"
  ) {
    return {
      title: "storyboard.problem.limit.title",
      body: "storyboard.problem.limit.body",
      action: null,
    };
  }
  if (code === "storyboard.prompt_update_required") {
    return {
      title: "storyboard.problem.promptUpdate.title",
      body: "storyboard.problem.promptUpdate.body",
      action: null,
    };
  }
  if (context === "save" || code === "storyboard.shot_save_failed") {
    return {
      title: "storyboard.problem.save.title",
      body: "storyboard.problem.save.body",
      action: null,
    };
  }
  if (
    context === "retry" ||
    code === "storyboard.shot_retry_failed" ||
    code === "storyboard.retry_invalid"
  ) {
    return {
      title: "storyboard.problem.retry.title",
      body: "storyboard.problem.retry.body",
      action: { kind: "retry", label: "action.regenerateShot" },
    };
  }
  if (
    code === "storyboard.image_model_invalid" ||
    code === "storyboard.image_model_save_failed"
  ) {
    return {
      title: "storyboard.problem.imageModel.title",
      body: "storyboard.problem.imageModel.body",
      action: { kind: "reload", label: "action.reload" },
    };
  }
  if (
    code === "storyboard.approve_failed" ||
    code === "storyboard.approval_unavailable"
  ) {
    return {
      title: "storyboard.problem.approval.title",
      body: "storyboard.problem.approval.body",
      action: { kind: "approve", label: "action.approveStoryboard" },
    };
  }
  return {
    title: "storyboard.problem.generate.title",
    body: "storyboard.problem.generate.body",
    action: { kind: "generate", label: "action.tryAgain" },
  };
}

function text(key: CopyKey): string {
  return copy[key];
}

function formatCopy(key: CopyKey, values: Readonly<Record<string, string>>): string {
  return Object.entries(values).reduce(
    (result, [name, value]) => result.replaceAll(`{${name}}`, value),
    text(key),
  );
}

interface StoryboardIdentityOption {
  id: string;
  label: string;
}

function storyboardIdentityOptions(
  characterCatalog: CharacterDesignCatalogDocument | null,
  snapshot: EpisodeStoryboardSnapshot,
): {
  characterStates: StoryboardIdentityOption[];
  textIdentities: StoryboardIdentityOption[];
} {
  const characterStates = new Map<string, StoryboardIdentityOption>();
  const textIdentities = new Map<string, StoryboardIdentityOption>();
  for (const protagonist of characterCatalog?.protagonists ?? []) {
    for (const state of protagonist.states) {
      characterStates.set(state.id, {
        id: state.id,
        label: formatCopy("characters.state.cardLabel", {
          name: protagonist.name,
          state: state.label,
        }),
      });
    }
  }
  for (const identity of characterCatalog?.textIdentities ?? []) {
    textIdentities.set(identity.id, { id: identity.id, label: identity.name });
  }
  let storyboardCharacterStateOrdinal = 0;
  let storyboardTextIdentityOrdinal = 0;
  for (const shot of snapshot.shots) {
    for (const id of shot.characterStateIds) {
      if (!characterStates.has(id)) {
        storyboardCharacterStateOrdinal += 1;
        characterStates.set(id, {
          id,
          label: formatCopy("storyboard.inspector.storyboardCharacterState", {
            ordinal: String(storyboardCharacterStateOrdinal),
          }),
        });
      }
    }
    for (const id of shot.textIdentityIds) {
      if (!textIdentities.has(id)) {
        storyboardTextIdentityOrdinal += 1;
        textIdentities.set(id, {
          id,
          label: formatCopy("storyboard.inspector.storyboardTextIdentity", {
            ordinal: String(storyboardTextIdentityOrdinal),
          }),
        });
      }
    }
  }
  return {
    characterStates: [...characterStates.values()],
    textIdentities: [...textIdentities.values()],
  };
}

function toggledIdentityIds(
  currentIds: readonly string[],
  options: readonly StoryboardIdentityOption[],
  targetId: string,
  checked: boolean,
): string[] {
  const selectedIds = new Set(currentIds);
  if (checked) {
    selectedIds.add(targetId);
  } else {
    selectedIds.delete(targetId);
  }
  return options
    .filter(({ id }) => selectedIds.has(id))
    .map(({ id }) => id);
}

function formatTimecode(frame: number, fps = 30): string {
  const totalMilliseconds = Math.round((frame / fps) * 1_000);
  const hours = Math.floor(totalMilliseconds / 3_600_000);
  const minutes = Math.floor((totalMilliseconds % 3_600_000) / 60_000);
  const seconds = Math.floor((totalMilliseconds % 60_000) / 1_000);
  const milliseconds = totalMilliseconds % 1_000;
  const prefix = hours > 0 ? `${String(hours).padStart(2, "0")}:` : "";
  return `${prefix}${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(milliseconds).padStart(3, "0")}`;
}

function lines(value: string): string[] {
  return value
    .split(/\r?\n/gu)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function parseFrameInput(value: string): number | null {
  if (!/^(?:0|[1-9]\d*)$/u.test(value)) {
    return null;
  }
  const frame = Number(value);
  return Number.isSafeInteger(frame) ? frame : null;
}

function shotLabel(shot: EpisodeStoryboardShotProjection, ordinal: number): string {
  return formatCopy("storyboard.shot.select", { ordinal: String(ordinal) });
}

function ShotButton({
  shot,
  ordinal,
  selected,
  tabIndex,
  className,
  style,
  onSelect,
  onMove,
}: {
  shot: EpisodeStoryboardShotProjection;
  ordinal: number;
  selected: boolean;
  tabIndex: number;
  className: string;
  style?: CSSProperties;
  onSelect(currentTarget: HTMLButtonElement): void;
  onMove(
    direction: -1 | 1,
    currentTarget: HTMLButtonElement,
  ): void;
}) {
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const direction =
      event.key === "ArrowLeft" || event.key === "ArrowUp"
        ? -1
        : event.key === "ArrowRight" || event.key === "ArrowDown"
          ? 1
          : null;
    if (direction === null) {
      return;
    }
    event.preventDefault();
    onMove(direction, event.currentTarget);
  };
  return (
    <button
      type="button"
      className={className}
      aria-label={shotLabel(shot, ordinal)}
      aria-current={selected ? "true" : undefined}
      tabIndex={tabIndex}
      style={style}
      onClick={(event) => onSelect(event.currentTarget)}
      onKeyDown={handleKeyDown}
    >
      <span className="storyboard-shot-ordinal">
        {formatCopy("storyboard.shot.ordinal", { ordinal: String(ordinal) })}
      </span>
      <span className="storyboard-shot-copy">
        <strong>{shot.visualDescription}</strong>
        <span>{shot.narrationExcerpt}</span>
        <span>{shot.narrativeBeat}</span>
      </span>
      <span className="storyboard-shot-metadata">
        <span>{text(storyboardPromptStatusCopyKeys[shot.promptStatus])}</span>
        <span>{text(storyboardMotionCopyKeys[shot.motion.type])}</span>
        <span>{shot.sourceRatio}</span>
        <span>
          {formatCopy("storyboard.shot.characterStates", {
            count: String(shot.characterStateIds.length),
          })}
        </span>
      </span>
      <small className="storyboard-shot-time">
        {formatTimecode(shot.startFrame)} — {formatTimecode(shot.endFrame)}
      </small>
    </button>
  );
}

function ShotView({
  view,
  snapshot,
  selectedShotId,
  onSelectShot,
}: {
  view: StoryboardView;
  snapshot: EpisodeStoryboardSnapshot;
  selectedShotId: string | null;
  onSelectShot(shotId: string): boolean | void;
}) {
  const labels = {
    list: "storyboard.view.listRegion",
    grid: "storyboard.view.gridRegion",
    timeline: "storyboard.view.timelineRegion",
  } as const satisfies Record<StoryboardView, CopyKey>;
  const selectedIndex = snapshot.shots.findIndex(
    ({ id }) => id === selectedShotId,
  );
  const tabbableIndex = selectedIndex < 0 ? 0 : selectedIndex;
  const moveSelection = (
    index: number,
    direction: -1 | 1,
    currentTarget: HTMLButtonElement,
  ) => {
    const nextIndex =
      (index + direction + snapshot.shots.length) % snapshot.shots.length;
    const nextShot = snapshot.shots[nextIndex];
    if (nextShot === undefined) {
      return;
    }
    if (onSelectShot(nextShot.id) === false) {
      return;
    }
    currentTarget.parentElement
      ?.querySelectorAll<HTMLButtonElement>(".storyboard-shot")
      [nextIndex]?.focus();
  };
  const selectFromClick = (
    index: number,
    currentTarget: HTMLButtonElement,
  ) => {
    const shot = snapshot.shots[index];
    if (shot === undefined) {
      return;
    }
    const switched = onSelectShot(shot.id) !== false;
    currentTarget.parentElement
      ?.querySelectorAll<HTMLButtonElement>(".storyboard-shot")
      [switched ? index : tabbableIndex]?.focus();
  };
  return (
    <div
      className={`storyboard-shot-view storyboard-shot-view-${view}`}
      aria-label={text(labels[view])}
    >
      {snapshot.shots.map((shot, index) => (
        <ShotButton
          key={shot.id}
          shot={shot}
          ordinal={index + 1}
          selected={shot.id === selectedShotId}
          tabIndex={index === tabbableIndex ? 0 : -1}
          className={`storyboard-shot storyboard-shot-${view}`}
          {...(view === "timeline"
            ? {
                style: {
                  left: `${(shot.startFrame / snapshot.durationFrames) * 100}%`,
                  width: `${((shot.endFrame - shot.startFrame) / snapshot.durationFrames) * 100}%`,
                },
              }
            : {})}
          onSelect={(currentTarget) => selectFromClick(index, currentTarget)}
          onMove={(direction, currentTarget) =>
            moveSelection(index, direction, currentTarget)
          }
        />
      ))}
    </div>
  );
}

export function StoryboardWorkspace({
  snapshot,
  episodeOptions,
  selectedEpisodeId,
  selectedShotId,
  draftDirty,
  loading,
  operation,
  problemCode,
  problemContext = null,
  onSelectEpisode,
  onSelectShot,
  onGenerate,
  onChangeProjectImageModel,
  onReload,
  onReopenProject = () => undefined,
  onOpenSettings = () => undefined,
  onRetryShot,
  onApprove,
}: StoryboardWorkspaceProps) {
  const [view, setView] = useState<StoryboardView>("list");
  const [manualApproval, setManualApproval] = useState(true);
  const views = ["list", "grid", "timeline"] as const;
  const generating = operation?.kind === "generate";
  const approving = operation?.kind === "approve";
  const awaitingApproval = snapshot?.status === "waiting_approval";
  const busy = loading || operation !== null;
  const recoveryLocked =
    problemCode === "project.recovery_required" ||
    problemCode === "agent.cli_production_unavailable";
  const problemPresentation =
    problemCode === null
      ? null
      : storyboardProblemPresentation(problemCode, problemContext);
  const selectedShot = snapshot?.shots.find(({ id }) => id === selectedShotId);
  const runProblemAction = () => {
    switch (problemPresentation?.action?.kind) {
      case "reload":
        onReload();
        return;
      case "reopen":
        onReopenProject();
        return;
      case "open_settings":
        onOpenSettings();
        return;
      case "generate":
        onGenerate(manualApproval ? "manual" : "automatic");
        return;
      case "retry":
        if (selectedShot !== undefined) {
          onRetryShot(selectedShot.id);
        }
        return;
      case "approve":
        onApprove();
        return;
      case undefined:
        return;
    }
  };
  return (
    <section
      className="storyboard-workspace"
      aria-label={text("storyboard.workspace")}
    >
      <header className="storyboard-workspace-header">
        <div>
          <p className="eyebrow">{text("storyboard.eyebrow")}</p>
          <h2>{text("storyboard.title")}</h2>
          <p>{text("storyboard.description")}</p>
        </div>
        <div className="storyboard-workspace-actions">
          <label>
            <span>{text("storyboard.episode")}</span>
            <select
              aria-label={text("storyboard.episode")}
              value={selectedEpisodeId ?? ""}
              disabled={busy || episodeOptions.length === 0}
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
            <label>
              <span>{text("storyboard.projectModel.label")}</span>
              <select
              name="project-image-model"
              value={snapshot.projectImageModel}
                disabled={
                  busy ||
                  recoveryLocked ||
                  draftDirty ||
                  selectedEpisodeId === null
                }
                onChange={(event) =>
                  onChangeProjectImageModel(
                    event.currentTarget.value as StoryboardImageModel,
                  )
                }
              >
                {storyboardImageModels.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
            </label>
          )}
          {awaitingApproval ? null : (
            <label className="storyboard-approval-mode">
              <input
                type="checkbox"
                role="switch"
                name="manual-approval"
                checked={manualApproval}
                disabled={busy || recoveryLocked}
                onChange={(event) =>
                  setManualApproval(event.currentTarget.checked)
                }
              />
              <span>{text("storyboard.approvalMode.manual")}</span>
            </label>
          )}
          <button
            type="button"
            className="button button-primary"
            disabled={
              busy ||
              recoveryLocked ||
              draftDirty ||
              selectedEpisodeId === null ||
              snapshot?.status === "blocked"
            }
            onClick={
              awaitingApproval
                ? onApprove
                : () => onGenerate(manualApproval ? "manual" : "automatic")
            }
          >
            {awaitingApproval
              ? approving
                ? text("storyboard.approving")
                : text("action.approveStoryboard")
              : generating
                ? text("storyboard.generating")
                : text("action.generateStoryboard")}
          </button>
        </div>
      </header>
      {problemPresentation === null ? null : (
        <div className="storyboard-problem" role="alert">
          <div>
            <strong>{text(problemPresentation.title)}</strong>
            <p>{text(problemPresentation.body)}</p>
          </div>
          {problemPresentation.action === null ||
          (problemPresentation.action.kind === "retry" &&
            selectedShot === undefined) ? null : (
            <button
              type="button"
              className="button button-secondary"
              disabled={busy}
              onClick={runProblemAction}
            >
              {text(problemPresentation.action.label)}
            </button>
          )}
        </div>
      )}
      {loading ? (
        <p role="status">{text("storyboard.loading")}</p>
      ) : problemCode !== null && snapshot === null ? null : snapshot === null ||
        snapshot.shots.length === 0 ? (
        <div className="storyboard-empty" role="note">
          <h3>{text("storyboard.empty.title")}</h3>
          <p>{text("storyboard.empty.body")}</p>
        </div>
      ) : (
        <>
          <div
            className="storyboard-view-switcher"
            role="group"
            aria-label={text("storyboard.view.label")}
          >
            {views.map((candidate) => (
              <button
                key={candidate}
                type="button"
                aria-pressed={candidate === view}
                onClick={() => setView(candidate)}
              >
                {text(`storyboard.view.${candidate}` as CopyKey)}
              </button>
            ))}
          </div>
          <ShotView
            view={view}
            snapshot={snapshot}
            selectedShotId={selectedShotId}
            onSelectShot={onSelectShot}
          />
        </>
      )}
    </section>
  );
}

export function StoryboardShotInspector({
  snapshot,
  characterCatalog = null,
  selectedShotId,
  draft,
  draftDirty,
  operation,
  problemCode,
  onChangeDraft,
  onSave,
  onRetry,
}: StoryboardShotInspectorProps) {
  const index =
    snapshot?.shots.findIndex(({ id }) => id === selectedShotId) ?? -1;
  const shot =
    snapshot === null || index < 0 ? null : snapshot.shots[index] ?? null;
  if (snapshot === null || shot === null) {
    return <p>{text("storyboard.inspector.empty")}</p>;
  }
  const saving = operation?.kind === "save" && operation.shotId === shot.id;
  const retrying = operation?.kind === "retry" && operation.shotId === shot.id;
  const previousShot = snapshot.shots[index - 1];
  const nextShot = snapshot.shots[index + 1];
  const writeBlocked =
    operation !== null ||
    snapshot.status === "stale" ||
    (snapshot.status === "failed" &&
      snapshot.promptManifestRevision !== null) ||
    problemCode === "project.recovery_required" ||
    problemCode === "agent.cli_production_unavailable" ||
    problemCode === "project.revision_stale" ||
    problemCode === "storyboard.revision_stale";
  const visualDescription = draft?.visualDescription ?? shot.visualDescription;
  const startFrame = draft?.startFrame ?? shot.startFrame;
  const endFrame = draft?.endFrame ?? shot.endFrame;
  const narrativeBeat = draft?.narrativeBeat ?? shot.narrativeBeat;
  const scene = draft?.scene ?? shot.scene;
  const characters = draft?.characters ?? shot.characters;
  const action = draft?.action ?? shot.action;
  const expression = draft?.expression ?? shot.expression;
  const composition = draft?.composition ?? shot.composition;
  const lighting = draft?.lighting ?? shot.lighting;
  const props = draft?.props ?? shot.props;
  const characterStateIds =
    draft?.characterStateIds ?? shot.characterStateIds;
  const textIdentityIds = draft?.textIdentityIds ?? shot.textIdentityIds;
  const identityOptions = storyboardIdentityOptions(characterCatalog, snapshot);
  const sourceRatio = draft?.sourceRatio ?? shot.sourceRatio;
  const imageModelOverride =
    draft !== null && Object.hasOwn(draft, "imageModelOverride")
      ? (draft.imageModelOverride ?? null)
      : (shot.imageModelOverride ?? null);
  const prompt = draft?.prompt ?? shot.prompt ?? "";
  const negativePrompt = draft?.negativePrompt ?? shot.negativePrompt ?? "";
  const motion = draft?.motion ?? shot.motion;
  const timeValid =
    Number.isSafeInteger(startFrame) &&
    Number.isSafeInteger(endFrame) &&
    (previousShot === undefined
      ? startFrame === 0
      : previousShot.startFrame < startFrame) &&
    startFrame < endFrame &&
    (nextShot === undefined
      ? endFrame === snapshot.durationFrames
      : endFrame < nextShot.endFrame);
  const requiredDraftValues = [
    narrativeBeat,
    visualDescription,
    scene,
    action,
    expression,
    composition,
    lighting,
  ];
  const draftValid =
    timeValid &&
    requiredDraftValues.every((value) => value.trim().length > 0) &&
    (shot.promptStatus !== "ready" || prompt.trim().length > 0);
  return (
    <section
      className="storyboard-shot-inspector"
      aria-label={text("storyboard.inspector.label")}
    >
      <h3>
        {formatCopy("storyboard.shot.ordinal", { ordinal: String(index + 1) })}
      </h3>
      <dl className="storyboard-inspector-facts">
        <div>
          <dt>{text("storyboard.inspector.time")}</dt>
          <dd>
            <span className="storyboard-timecode">
              {formatTimecode(startFrame)} — {formatTimecode(endFrame)}
            </span>
            <div className="storyboard-frame-inputs">
              <label>
                <span>{text("storyboard.inspector.startFrame")}</span>
                <input
                  type="number"
                  name="shot-start-frame"
                  step={1}
                  min={previousShot === undefined ? 0 : previousShot.startFrame + 1}
                  max={index === 0 ? 0 : endFrame - 1}
                  value={startFrame}
                  aria-invalid={!timeValid}
                  disabled={writeBlocked || index === 0}
                  onChange={(event) => {
                    const value = parseFrameInput(event.currentTarget.value);
                    if (value !== null) {
                      onChangeDraft({ startFrame: value });
                    }
                  }}
                />
              </label>
              <label>
                <span>{text("storyboard.inspector.endFrame")}</span>
                <input
                  type="number"
                  name="shot-end-frame"
                  step={1}
                  min={startFrame + 1}
                  max={
                    nextShot === undefined
                      ? snapshot.durationFrames
                      : nextShot.endFrame - 1
                  }
                  value={endFrame}
                  aria-invalid={!timeValid}
                  disabled={writeBlocked || index === snapshot.shots.length - 1}
                  onChange={(event) => {
                    const value = parseFrameInput(event.currentTarget.value);
                    if (value !== null) {
                      onChangeDraft({ endFrame: value });
                    }
                  }}
                />
              </label>
            </div>
            {timeValid ? null : (
              <small className="storyboard-time-problem" role="alert">
                {text("storyboard.inspector.timeBoundaryProblem")}
              </small>
            )}
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.narrativeBeat")}</dt>
          <dd>
            <textarea
              name="narrative-beat"
              value={narrativeBeat}
              maxLength={4_096}
              disabled={writeBlocked}
              onChange={(event) =>
                onChangeDraft({ narrativeBeat: event.currentTarget.value })
              }
            />
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.visualDescription")}</dt>
          <dd>
            <textarea
              name="visual-description"
              value={visualDescription}
              maxLength={4_096}
              disabled={writeBlocked}
              onChange={(event) =>
                onChangeDraft({ visualDescription: event.currentTarget.value })
              }
            />
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.narrationExcerpt")}</dt>
          <dd>{shot.narrationExcerpt}</dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.scene")}</dt>
          <dd>
            <textarea
              name="shot-scene"
              value={scene}
              maxLength={4_096}
              disabled={writeBlocked}
              onChange={(event) =>
                onChangeDraft({ scene: event.currentTarget.value })
              }
            />
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.characters")}</dt>
          <dd>
            <textarea
              name="shot-characters"
              value={characters.join("\n")}
              maxLength={8_192}
              disabled={writeBlocked}
              onChange={(event) =>
                onChangeDraft({ characters: lines(event.currentTarget.value) })
              }
            />
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.action")}</dt>
          <dd>
            <textarea
              name="shot-action"
              value={action}
              maxLength={4_096}
              disabled={writeBlocked}
              onChange={(event) =>
                onChangeDraft({ action: event.currentTarget.value })
              }
            />
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.expression")}</dt>
          <dd>
            <textarea
              name="shot-expression"
              value={expression}
              maxLength={4_096}
              disabled={writeBlocked}
              onChange={(event) =>
                onChangeDraft({ expression: event.currentTarget.value })
              }
            />
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.composition")}</dt>
          <dd>
            <textarea
              name="shot-composition"
              value={composition}
              maxLength={4_096}
              disabled={writeBlocked}
              onChange={(event) =>
                onChangeDraft({ composition: event.currentTarget.value })
              }
            />
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.lighting")}</dt>
          <dd>
            <textarea
              name="shot-lighting"
              value={lighting}
              maxLength={4_096}
              disabled={writeBlocked}
              onChange={(event) =>
                onChangeDraft({ lighting: event.currentTarget.value })
              }
            />
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.props")}</dt>
          <dd>
            <textarea
              name="shot-props"
              value={props.join("\n")}
              maxLength={8_192}
              disabled={writeBlocked}
              onChange={(event) =>
                onChangeDraft({ props: lines(event.currentTarget.value) })
              }
            />
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.identities")}</dt>
          <dd className="storyboard-identity-groups">
            <fieldset aria-label={text("characters.protagonists.title")}>
              <legend>{text("characters.protagonists.title")}</legend>
              {identityOptions.characterStates.map((option) => (
                <label key={option.id}>
                  <input
                    type="checkbox"
                    name={`character-state-${option.id}`}
                    checked={characterStateIds.includes(option.id)}
                    disabled={writeBlocked}
                    onChange={(event) =>
                      onChangeDraft({
                        characterStateIds: toggledIdentityIds(
                          characterStateIds,
                          identityOptions.characterStates,
                          option.id,
                          event.currentTarget.checked,
                        ),
                      })
                    }
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </fieldset>
            <fieldset aria-label={text("characters.identities.title")}>
              <legend>{text("characters.identities.title")}</legend>
              {identityOptions.textIdentities.map((option) => (
                <label key={option.id}>
                  <input
                    type="checkbox"
                    name={`text-identity-${option.id}`}
                    checked={textIdentityIds.includes(option.id)}
                    disabled={writeBlocked}
                    onChange={(event) =>
                      onChangeDraft({
                        textIdentityIds: toggledIdentityIds(
                          textIdentityIds,
                          identityOptions.textIdentities,
                          option.id,
                          event.currentTarget.checked,
                        ),
                      })
                    }
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </fieldset>
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.sourceRatio")}</dt>
          <dd>
            <select
              name="source-ratio"
              value={sourceRatio}
              disabled={writeBlocked}
              onChange={(event) => {
                const nextSourceRatio = event.currentTarget
                  .value as StoryboardSourceRatio;
                onChangeDraft({
                  sourceRatio: nextSourceRatio,
                  motion: createCropSafeStoryboardMotion(
                    snapshot.primaryAspectRatio,
                    nextSourceRatio,
                    motion.type,
                    motion.easing,
                  ),
                });
              }}
            >
              {snapshot.allowedSourceRatios.map((ratio) => (
                <option key={ratio} value={ratio}>
                  {ratio}
                </option>
              ))}
            </select>
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.imageModel")}</dt>
          <dd>
            <select
              name="image-model"
              value={imageModelOverride ?? ""}
              disabled={writeBlocked}
              onChange={(event) =>
                onChangeDraft({
                  imageModelOverride:
                    event.currentTarget.value === ""
                      ? null
                      : (event.currentTarget.value as StoryboardImageModel),
                })
              }
            >
              <option value="">
                {formatCopy("storyboard.inspector.projectModel", {
                  model: snapshot.projectImageModel,
                })}
              </option>
              {storyboardImageModels.map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
            </select>
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.motion")}</dt>
          <dd>
            <select
              name="camera-motion"
              value={motion.type}
              disabled={writeBlocked}
              onChange={(event) => {
                const nextMotionType = event.currentTarget
                  .value as StoryboardMotionType;
                onChangeDraft({
                  motion: createCropSafeStoryboardMotion(
                    snapshot.primaryAspectRatio,
                    sourceRatio,
                    nextMotionType,
                    motion.easing,
                  ),
                });
              }}
            >
              {(Object.keys(storyboardMotionCopyKeys) as StoryboardMotionType[]).map(
                (motionType) => (
                  <option key={motionType} value={motionType}>
                    {text(storyboardMotionCopyKeys[motionType])}
                  </option>
                ),
              )}
            </select>
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.prompt")}</dt>
          <dd>
            <textarea
              name="shot-prompt"
              value={prompt}
              maxLength={8_192}
              disabled={writeBlocked || shot.promptStatus !== "ready"}
              onChange={(event) =>
                onChangeDraft({ prompt: event.currentTarget.value })
              }
            />
          </dd>
        </div>
        <div>
          <dt>{text("storyboard.inspector.negativePrompt")}</dt>
          <dd>
            <textarea
              name="shot-negative-prompt"
              value={negativePrompt}
              maxLength={8_192}
              disabled={writeBlocked || shot.promptStatus !== "ready"}
              onChange={(event) =>
                onChangeDraft({ negativePrompt: event.currentTarget.value })
              }
            />
            {shot.promptStatus === "missing" ? (
              <small>{text("storyboard.inspector.promptPending")}</small>
            ) : shot.promptStatus === "failed" ? (
              <small>{text("storyboard.inspector.promptFailed")}</small>
            ) : null}
          </dd>
        </div>
      </dl>
      <div className="storyboard-inspector-actions">
        <button
          type="button"
          className="button button-secondary"
          disabled={writeBlocked || !draftDirty || !draftValid}
          onClick={onSave}
        >
          {saving ? text("storyboard.saving") : text("action.save")}
        </button>
        <button
          type="button"
          className="button button-secondary"
          disabled={writeBlocked || draftDirty}
          onClick={onRetry}
        >
          {retrying
            ? text("storyboard.retrying")
            : text("action.regenerateShot")}
        </button>
      </div>
    </section>
  );
}

import {
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import type {
  CharacterDesign,
  CharacterDesignCatalogDocument,
  CharacterDesignCatalogChange,
  CharacterDesignsSnapshot,
  CharacterIdentityInvalidationImpact,
  ManualCharacterDesignDraft,
  Protagonist,
  ProtagonistState,
  TextIdentity,
} from "../shared/character-design-contract";
import type { BrowserImageRecoveryStage } from "../shared/browser-image-recovery-stage";
import { characterReferenceGenerationPrompt } from "../shared/character-reference-prompt";
import { selectedCharacterReferenceId } from "../shared/character-reference-selection";
import { isKnownPreSubmissionCharacterReferenceProblem } from "../shared/character-reference-generation-problem";
import type { CharacterReferenceGenerationProjection } from "../shared/character-reference-generation-contract";

import copy from "../../docs/copy.zh-CN.json";
import { visibleCharacterReferencePreviews } from "./character-reference-preview-policy";
import { ImageReviewPreview } from "./image-review-preview";
import "./character-design-workspace.css";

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

function optionalText(value: string): string | null {
  const normalized = value.trim();
  return normalized.length === 0 ? null : normalized;
}

function referencePromptChange(
  current: string | undefined,
  edited: string,
): { referencePrompt?: string | null } {
  const normalized = optionalText(edited);
  if (normalized === null && current === undefined) {
    return {};
  }
  return { referencePrompt: normalized };
}

type CharacterCatalogScope = Pick<
  CharacterDesignCatalogDocument,
  "projectId" | "sourceId"
>;

function catalogScope(scope: CharacterCatalogScope) {
  return { projectId: scope.projectId, sourceId: scope.sourceId };
}

export function characterStateCardInstanceKey(
  scope: CharacterCatalogScope,
  protagonist: Protagonist,
  state: ProtagonistState,
  design: CharacterDesign,
): string {
  return JSON.stringify({
    scope: catalogScope(scope),
    protagonistId: protagonist.id,
    stateId: state.id,
    characterDesignId: design.id,
  });
}

export function textIdentityCardInstanceKey(
  scope: CharacterCatalogScope,
  identity: TextIdentity,
): string {
  return JSON.stringify({
    scope: catalogScope(scope),
    textIdentityId: identity.id,
  });
}

export function addStateControlInstanceKey(
  scope: CharacterCatalogScope,
  protagonist: Protagonist,
): string {
  return JSON.stringify({
    scope: catalogScope(scope),
    protagonistId: protagonist.id,
  });
}

export type CharacterIdentitySelection =
  | { kind: "character_design"; id: string }
  | { kind: "text_identity"; id: string };

export type CharacterReferencePreviewPresentation =
  | { status: "loading" }
  | { status: "ready"; url: string }
  | { status: "failed" };

export interface CharacterDesignWorkspaceProps {
  sourceOptions: readonly { id: string; label: string }[];
  selectedSourceId: string | null;
  snapshot: CharacterDesignsSnapshot | null;
  loading: boolean;
  running: boolean;
  mutating: boolean;
  sourceSelectionDisabled?: boolean;
  generationReady: boolean;
  problemCode: string | null;
  invalidation: CharacterIdentityInvalidationImpact | null;
  selectedIdentity: CharacterIdentitySelection | null;
  referencePreviews: Readonly<
    Record<string, CharacterReferencePreviewPresentation>
  >;
  onSelectSource(sourceId: string): void;
  onGenerate(): void;
  onCreateManual(draft: ManualCharacterDesignDraft): void;
  onReload(): void;
  onOpenSettings(): void;
  onChange(change: CharacterDesignCatalogChange): void;
  onImportReference(characterDesignId: string): void;
  onGenerateReference(characterDesignId: string): void;
  onContinueReference(characterDesignId: string): void;
  onAbandonReference(characterDesignId: string): void;
  onRetryReferencePreviews(): void;
  onSelectIdentity(selection: CharacterIdentitySelection): void;
}

export interface CharacterDesignInspectorProps {
  snapshot: CharacterDesignsSnapshot | null;
  selectedIdentity: CharacterIdentitySelection | null;
  invalidation: CharacterIdentityInvalidationImpact | null;
}

export function CharacterDesignInspector({
  snapshot,
  selectedIdentity,
  invalidation,
}: CharacterDesignInspectorProps) {
  const catalog = snapshot?.catalog;
  if (catalog === null || catalog === undefined || selectedIdentity === null) {
    return (
      <p className="character-inspector-empty">
        {text("characters.inspector.empty")}
      </p>
    );
  }
  const design =
    selectedIdentity.kind === "character_design"
      ? catalog.characterDesigns.find(({ id }) => id === selectedIdentity.id)
      : undefined;
  const identity =
    selectedIdentity.kind === "text_identity"
      ? catalog.textIdentities.find(({ id }) => id === selectedIdentity.id)
      : undefined;
  const state =
    design === undefined
      ? undefined
      : catalog.protagonists
          .flatMap((protagonist) =>
            protagonist.states.map((protagonistState) => ({
              protagonist,
              state: protagonistState,
            })),
          )
          .find(
            ({ state: protagonistState }) =>
              protagonistState.characterDesignId === design.id,
          );
  const approvalStatus = design?.approvalStatus ?? identity?.approvalStatus;
  const changedItems =
    invalidation === null
      ? 0
      : invalidation.promptIds.length +
        invalidation.imageJobIds.length +
        invalidation.candidateSelectionIds.length +
        invalidation.renderIds.length;

  return (
    <dl className="project-facts character-inspector-facts">
      <div>
        <dt>{text("characters.inspector.identity")}</dt>
        <dd>{state?.protagonist.name ?? identity?.name}</dd>
      </div>
      <div>
        <dt>{text("characters.inspector.type")}</dt>
        <dd>
          {state === undefined
            ? text("characters.inspector.textIdentity")
            : text("characters.inspector.characterDesign")}
        </dd>
      </div>
      {state === undefined ? null : (
        <div>
          <dt>{text("characters.inspector.state")}</dt>
          <dd>{state.state.label}</dd>
        </div>
      )}
      <div>
        <dt>{text("characters.inspector.approval")}</dt>
        <dd>
          {approvalStatus === "approved"
            ? text("characters.approved")
            : text("characters.unapproved")}
        </dd>
      </div>
      {design === undefined ? null : (
        <div>
          <dt>{text("characters.inspector.references")}</dt>
          <dd>{design.localReferences.length}</dd>
        </div>
      )}
      <div>
        <dt>{text("characters.inspector.impact")}</dt>
        <dd>
          {changedItems === 0
            ? text("characters.inspector.impactNone")
            : formatText("characters.inspector.impactCount", {
                count: changedItems,
              })}
        </dd>
      </div>
    </dl>
  );
}

function pendingApprovalCount(snapshot: CharacterDesignsSnapshot): number {
  if (snapshot.catalog === null) {
    return 0;
  }
  return [
    ...snapshot.catalog.characterDesigns,
    ...snapshot.catalog.textIdentities,
  ].filter(({ approvalStatus }) => approvalStatus === "unapproved").length;
}

function CharacterStatus({ snapshot }: { snapshot: CharacterDesignsSnapshot }) {
  const pending = pendingApprovalCount(snapshot);
  const ready = snapshot.status === "ready" && pending === 0;
  const label =
    snapshot.status === "stale"
      ? text("characters.status.stale")
      : snapshot.status === "failed"
        ? text("characters.status.failed")
        : ready
          ? text("characters.status.ready")
          : formatText("characters.status.pending", { count: pending });
  return (
    <div
      className={`character-catalog-status ${
        snapshot.status === "failed"
          ? "is-failed"
          : snapshot.status === "stale"
            ? "is-stale"
            : ready
              ? "is-ready"
              : "is-pending"
      }`}
      role="status"
    >
      <span className="character-status-dot" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

interface CharacterProblemPresentation {
  title: CopyKey;
  body: CopyKey;
  action: CopyKey;
  actionKind: "generate" | "reload" | "open_settings";
  tone: "attention" | "failed";
}

function characterProblemPresentation(
  snapshot: CharacterDesignsSnapshot | null,
  problemCode: string | null,
): CharacterProblemPresentation | null {
  if (problemCode === "agent.cli_production_unavailable") {
    return {
      title: "script.problem.productionCli.title",
      body: "script.problem.productionCli.body",
      action: "action.openAgentSettings",
      actionKind: "open_settings",
      tone: "failed",
    };
  }
  if (snapshot?.status === "stale") {
    return {
      title: "characters.problem.stale.title",
      body: "characters.problem.stale.body",
      action: "characters.regenerate",
      actionKind: "generate",
      tone: "attention",
    };
  }
  if (snapshot?.status === "failed") {
    return {
      title: "characters.problem.failed.title",
      body: "characters.problem.failed.body",
      action: "characters.retry",
      actionKind: "generate",
      tone: "failed",
    };
  }
  if (snapshot?.catalog === null || snapshot?.catalog === undefined) {
    return null;
  }
  if (problemCode === "character_reference.browser_unavailable") {
    return {
      title: "characters.problem.referenceBrowser.title",
      body: "characters.problem.referenceBrowser.body",
      action: "action.openAgentSettings",
      actionKind: "open_settings",
      tone: "failed",
    };
  }
  if (
    problemCode === "character_reference.recovery_pending" ||
    problemCode === "character_reference.recovery_input_changed"
  ) {
    return {
      title: "characters.problem.referenceRecovery.title",
      body: "characters.problem.referenceRecovery.body",
      action: "characters.reload",
      actionKind: "reload",
      tone: "attention",
    };
  }
  if (problemCode?.startsWith("character_reference.") === true) {
    return {
      title: "characters.problem.reference.title",
      body: "characters.problem.reference.body",
      action: "characters.reload",
      actionKind: "reload",
      tone: "failed",
    };
  }
  if (problemCode !== null) {
    return {
      title: "characters.problem.mutation.title",
      body: "characters.problem.mutation.body",
      action: "characters.reload",
      actionKind: "reload",
      tone: "failed",
    };
  }
  return null;
}

function CharacterProblemBanner({
  presentation,
  generationReady,
  running,
  onGenerate,
  onReload,
  onOpenSettings,
}: {
  presentation: CharacterProblemPresentation;
  generationReady: boolean;
  running: boolean;
  onGenerate(): void;
  onReload(): void;
  onOpenSettings(): void;
}) {
  const generates = presentation.actionKind === "generate";
  const action =
    presentation.actionKind === "open_settings"
      ? onOpenSettings
      : generates
        ? onGenerate
        : onReload;
  return (
    <div
      className={`character-problem-banner is-${presentation.tone}`}
      role="alert"
    >
      <div>
        <strong>{text(presentation.title)}</strong>
        <span>{text(presentation.body)}</span>
      </div>
      <button
        className="button button-secondary"
        type="button"
        disabled={generates && (!generationReady || running)}
        onClick={action}
      >
        {text(presentation.action)}
      </button>
    </div>
  );
}

function InvalidationNotice({
  impact,
}: {
  impact: CharacterIdentityInvalidationImpact;
}) {
  const total =
    impact.promptIds.length +
    impact.imageJobIds.length +
    impact.candidateSelectionIds.length +
    impact.renderIds.length;
  if (total === 0) {
    return (
      <div className="character-impact is-clear" role="status">
        <strong>{text("characters.impact.clear.title")}</strong>
        <span>{text("characters.impact.clear.body")}</span>
      </div>
    );
  }
  return (
    <div className="character-impact" role="status">
      <strong>{text("characters.impact.title")}</strong>
      <span>
        {formatText("characters.impact.body", {
          prompts: impact.promptIds.length,
          images: impact.imageJobIds.length,
          selections: impact.candidateSelectionIds.length,
          renders: impact.renderIds.length,
        })}
      </span>
    </div>
  );
}

interface CharacterStateCardProps {
  protagonist: Protagonist;
  state: ProtagonistState;
  design: CharacterDesign;
  selected: boolean;
  mutating: boolean;
  referencePreviews: Readonly<
    Record<string, CharacterReferencePreviewPresentation>
  >;
  referenceGeneration: CharacterReferenceGenerationProjection | null;
  onChange(change: CharacterDesignCatalogChange): void;
  onImportReference(characterDesignId: string): void;
  onGenerateReference(characterDesignId: string): void;
  onContinueReference(characterDesignId: string): void;
  onAbandonReference(characterDesignId: string): void;
  onRetryReferencePreviews(): void;
  onSelectIdentity(selection: CharacterIdentitySelection): void;
}

function CharacterStateCard({
  protagonist,
  state,
  design,
  selected,
  mutating,
  referencePreviews,
  referenceGeneration,
  onChange,
  onImportReference,
  onGenerateReference,
  onContinueReference,
  onAbandonReference,
  onRetryReferencePreviews,
  onSelectIdentity,
}: CharacterStateCardProps) {
  const [label, setLabel] = useState(state.label);
  const [triggerDescription, setTriggerDescription] = useState(
    state.triggerDescription,
  );
  const [ageDescription, setAgeDescription] = useState(
    state.ageDescription ?? "",
  );
  const [clothingDescription, setClothingDescription] = useState(
    state.clothingDescription ?? "",
  );
  const [formDescription, setFormDescription] = useState(
    state.formDescription ?? "",
  );
  const [identityPrompt, setIdentityPrompt] = useState(design.identityPrompt);
  const [referencePrompt, setReferencePrompt] = useState(
    design.referencePrompt ?? "",
  );
  const [expandedReferenceId, setExpandedReferenceId] = useState<string | null>(
    null,
  );
  const [reviewedReferenceId, setReviewedReferenceId] = useState<string | null>(
    null,
  );
  const [referenceAspectRatios, setReferenceAspectRatios] = useState<
    Readonly<Record<string, number>>
  >({});
  const hasUnsavedStateDraft =
    label.trim() !== state.label ||
    triggerDescription.trim() !== state.triggerDescription ||
    optionalText(ageDescription) !== (state.ageDescription ?? null) ||
    optionalText(clothingDescription) !== (state.clothingDescription ?? null) ||
    optionalText(formDescription) !== (state.formDescription ?? null);
  const hasUnsavedVisualDraft =
    identityPrompt.trim() !== design.identityPrompt ||
    optionalText(referencePrompt) !== (design.referencePrompt ?? null);
  const hasUnsavedCardDraft = hasUnsavedStateDraft || hasUnsavedVisualDraft;
  const referenceGenerationActive =
    referenceGeneration?.status === "running" ||
    referenceGeneration?.status === "waiting_for_user";
  const referenceGenerationInputChanged =
    referenceGenerationActive &&
    referenceGeneration?.inputMatchesCurrent === false;
  const editingLocked =
    mutating || (referenceGenerationActive && !referenceGenerationInputChanged);
  const draftReferencePrompt = optionalText(referencePrompt);
  const finalDraftPrompt = characterReferenceGenerationPrompt({
    identityPrompt: identityPrompt.trim() || design.identityPrompt,
    ...(draftReferencePrompt === null
      ? {}
      : { referencePrompt: draftReferencePrompt }),
  });
  const selectedReferenceId = selectedCharacterReferenceId(design);
  const visibleReferences = selected
    ? visibleCharacterReferencePreviews(
        design.localReferences,
        selectedReferenceId,
      )
    : [];
  const hiddenReferenceCount =
    design.localReferences.length - visibleReferences.length;
  const activeReviewedReferenceId = visibleReferences.some(
    ({ id }) => id === reviewedReferenceId,
  )
    ? reviewedReferenceId
    : visibleReferences.some(({ id }) => id === selectedReferenceId)
      ? selectedReferenceId
      : (visibleReferences[0]?.id ?? null);
  const reviewedReferenceIndex = visibleReferences.findIndex(
    ({ id }) => id === activeReviewedReferenceId,
  );
  const reviewedReference =
    reviewedReferenceIndex === -1
      ? null
      : visibleReferences[reviewedReferenceIndex]!;
  const reviewedReferenceOrdinal =
    reviewedReference === null
      ? 0
      : design.localReferences.findIndex(
          ({ id }) => id === reviewedReference.id,
        ) + 1;
  const reviewedReferencePreview =
    reviewedReference === null
      ? null
      : (referencePreviews[reviewedReference.id] ?? {
          status: "loading" as const,
        });
  const referenceOrientation = visibleReferences.some(
    ({ id }) => (referenceAspectRatios[id] ?? 9 / 16) >= 1,
  )
    ? "landscape"
    : "portrait";
  const onReferenceTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    currentIndex: number,
  ) => {
    let nextIndex: number;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        nextIndex = (currentIndex + 1) % visibleReferences.length;
        break;
      case "ArrowLeft":
      case "ArrowUp":
        nextIndex =
          (currentIndex - 1 + visibleReferences.length) %
          visibleReferences.length;
        break;
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = visibleReferences.length - 1;
        break;
      default:
        return;
    }
    const nextReference = visibleReferences[nextIndex];
    if (nextReference === undefined) return;
    event.preventDefault();
    setReviewedReferenceId(nextReference.id);
    event.currentTarget.ownerDocument
      .getElementById(`character-reference-tab-${nextReference.id}`)
      ?.focus();
  };

  const referenceWaitingMessage: CopyKey =
    referenceGeneration?.interaction === "recovery_required"
      ? "characters.referenceGeneration.waitingRecovery"
      : referenceGeneration?.interaction === "login_required"
        ? "characters.referenceGeneration.waitingLogin"
        : "characters.referenceGeneration.waitingVerification";
  const continueReferenceLabel: CopyKey =
    referenceGeneration?.interaction === "recovery_required"
        ? "characters.referenceGeneration.continueRecovery"
        : "characters.referenceGeneration.continue";
  const canAbandonReferenceRecovery =
    referenceGeneration?.status === "waiting_for_user" &&
    referenceGeneration.interaction === "recovery_required" &&
    referenceGeneration.inputMatchesCurrent;
  const canRegenerateReference =
    referenceGeneration?.status === "failed" &&
    isKnownPreSubmissionCharacterReferenceProblem(
      referenceGeneration.problem?.code,
    );

  const saveState = (event: FormEvent) => {
    event.preventDefault();
    onChange({
      type: "protagonist_state.set",
      stateId: state.id,
      label: label.trim(),
      triggerDescription: triggerDescription.trim(),
      ageDescription: optionalText(ageDescription),
      clothingDescription: optionalText(clothingDescription),
      formDescription: optionalText(formDescription),
    });
  };
  const saveDesign = (event: FormEvent) => {
    event.preventDefault();
    onChange({
      type: "character_design.set",
      characterDesignId: design.id,
      identityPrompt: identityPrompt.trim(),
      ...referencePromptChange(design.referencePrompt, referencePrompt),
    });
  };

  return (
    <article
      className={`character-state-card${selected ? " is-selected" : ""}`}
      aria-label={formatText("characters.state.cardLabel", {
        name: protagonist.name,
        state: state.label,
      })}
    >
      <header className="character-state-heading">
        <button
          className="character-state-select"
          type="button"
          aria-pressed={selected}
          onClick={() =>
            onSelectIdentity({ kind: "character_design", id: design.id })
          }
        >
          <span className="character-state-index" aria-hidden="true">
            {String(protagonist.states.indexOf(state) + 1).padStart(2, "0")}
          </span>
          <span>
            <strong>{state.label}</strong>
            <small>
              {design.approvalStatus === "approved"
                ? text("characters.approved")
                : text("characters.unapproved")}
            </small>
          </span>
        </button>
        <button
          className="button button-quiet"
          type="button"
          disabled={editingLocked || protagonist.states.length <= 1}
          title={
            protagonist.states.length <= 1
              ? text("characters.state.keepOne")
              : undefined
          }
          onClick={() =>
            onChange({ type: "protagonist_state.remove", stateId: state.id })
          }
        >
          {text("characters.state.remove")}
        </button>
      </header>

      <div className="character-state-content">
        <form className="character-edit-form" onSubmit={saveState}>
          <div className="character-form-grid">
            <label>
              <span>{text("characters.state.label")}</span>
              <input
                name="state-label"
                required
                maxLength={256}
                value={label}
                disabled={editingLocked}
                onChange={(event) => setLabel(event.currentTarget.value)}
              />
            </label>
            <label className="is-wide">
              <span>{text("characters.state.trigger")}</span>
              <input
                required
                maxLength={4096}
                value={triggerDescription}
                disabled={editingLocked}
                onChange={(event) =>
                  setTriggerDescription(event.currentTarget.value)
                }
              />
            </label>
            <label>
              <span>{text("characters.state.age")}</span>
              <input
                maxLength={256}
                value={ageDescription}
                disabled={editingLocked}
                onChange={(event) =>
                  setAgeDescription(event.currentTarget.value)
                }
              />
            </label>
            <label>
              <span>{text("characters.state.clothing")}</span>
              <input
                maxLength={256}
                value={clothingDescription}
                disabled={editingLocked}
                onChange={(event) =>
                  setClothingDescription(event.currentTarget.value)
                }
              />
            </label>
            <label>
              <span>{text("characters.state.form")}</span>
              <input
                maxLength={256}
                value={formDescription}
                disabled={editingLocked}
                onChange={(event) =>
                  setFormDescription(event.currentTarget.value)
                }
              />
            </label>
          </div>
          <div className="character-form-actions">
            <button
              className="button button-secondary"
              disabled={editingLocked}
            >
              {text("characters.state.save")}
            </button>
          </div>
        </form>

        <form
          className="character-edit-form is-design"
          aria-label={text("characters.prompt.reference")}
          onSubmit={saveDesign}
        >
          <label>
            <span>{text("characters.prompt.identity")}</span>
            <textarea
              name="identity-prompt"
              required
              rows={4}
              maxLength={4096}
              value={identityPrompt}
              disabled={editingLocked}
              onChange={(event) => setIdentityPrompt(event.currentTarget.value)}
            />
          </label>
          <label>
            <span>{text("characters.prompt.reference")}</span>
            <textarea
              name="reference-prompt"
              rows={4}
              maxLength={4096}
              value={referencePrompt}
              disabled={editingLocked}
              onChange={(event) =>
                setReferencePrompt(event.currentTarget.value)
              }
            />
            <small className="character-reference-prompt-hint">
              {text("characters.prompt.referenceHint")}
            </small>
          </label>
          <div className="character-form-actions">
            <button
              className="button button-secondary"
              disabled={editingLocked}
            >
              {text("characters.prompt.save")}
            </button>
            <button
              className="button button-primary"
              type="button"
              disabled={editingLocked || design.approvalStatus === "approved"}
              onClick={() =>
                onChange({
                  type: "character_design.set",
                  characterDesignId: design.id,
                  identityPrompt: identityPrompt.trim(),
                  ...referencePromptChange(
                    design.referencePrompt,
                    referencePrompt,
                  ),
                  approvalStatus: "approved",
                })
              }
            >
              {design.approvalStatus === "approved"
                ? text("characters.approved")
                : text("characters.approveDesign")}
            </button>
          </div>
        </form>

        <section className="character-reference-generation">
          <div className="character-section-heading">
            <div>
              <p className="eyebrow">
                {text("characters.referenceGeneration.eyebrow")}
              </p>
              <h4>{text("characters.referenceGeneration.title")}</h4>
            </div>
          </div>
          <p className="character-reference-generation-hint">
            {formatText("characters.referenceGeneration.modelHint", {
              model: referenceGeneration?.model ?? "—",
            })}
          </p>
          <label>
            <span>{text("characters.referenceGeneration.prompt")}</span>
            <textarea
              aria-label={text("characters.referenceGeneration.prompt")}
              name="character-reference-generation-prompt"
              readOnly
              rows={4}
              value={
                hasUnsavedVisualDraft
                  ? finalDraftPrompt
                  : (referenceGeneration?.prompt ?? finalDraftPrompt)
              }
            />
          </label>
          <p className="character-reference-generation-hint">
            {text("characters.referenceGeneration.promptHint")}
          </p>
          {hasUnsavedCardDraft ? (
            <p className="character-reference-generation-status" role="status">
              {text(
                referenceGenerationInputChanged
                  ? "characters.referenceGeneration.saveRestoredPrompt"
                  : "characters.referenceGeneration.approvalRequired",
              )}
            </p>
          ) : referenceGenerationInputChanged ? (
            <p className="character-reference-generation-status" role="status">
              {text("characters.referenceGeneration.inputChanged")}
            </p>
          ) : referenceGeneration?.status === "waiting_for_user" ? (
            <div className="character-reference-generation-actions">
              <p
                className="character-reference-generation-status"
                role="status"
              >
                {text(referenceWaitingMessage)}
              </p>
              {referenceGeneration.interaction === "recovery_required" &&
              referenceGeneration.recoveryStage != null ? (
                <p className="character-reference-generation-status">
                  {text(
                    characterReferenceRecoveryStageCopyKey(
                      referenceGeneration.recoveryStage,
                    ),
                  )}
                </p>
              ) : null}
              <button
                className="button button-primary"
                type="button"
                disabled={mutating}
                onClick={() => onContinueReference(design.id)}
              >
                {text(continueReferenceLabel)}
              </button>
              {canAbandonReferenceRecovery ? (
                <>
                  <p
                    className="character-reference-generation-status"
                    role="status"
                  >
                    {text("characters.referenceGeneration.abandonHint")}
                  </p>
                  <button
                    className="button button-secondary"
                    type="button"
                    disabled={mutating}
                    onClick={() => onAbandonReference(design.id)}
                  >
                    {text("characters.referenceGeneration.abandon")}
                  </button>
                </>
              ) : null}
            </div>
          ) : referenceGeneration?.status === "running" ? (
            <p className="character-reference-generation-status" role="status">
              {text("characters.referenceGeneration.generating")}
            </p>
          ) : design.approvalStatus !== "approved" ? (
            <p className="character-reference-generation-status" role="status">
              {referenceGeneration?.status === "succeeded"
                ? formatText("characters.referenceGeneration.completed", {
                    count: referenceGeneration.generatedReferenceCount,
                  })
                : text("characters.referenceGeneration.approvalRequired")}
            </p>
          ) : referenceGeneration?.status === "succeeded" ? (
            <p className="character-reference-generation-status" role="status">
              {formatText("characters.referenceGeneration.completed", {
                count: referenceGeneration.generatedReferenceCount,
              })}
            </p>
          ) : referenceGeneration?.status === "failed" ? (
            <div className="character-reference-generation-actions">
              <p
                className="character-reference-generation-status"
                role="status"
              >
                {text(
                  referenceGeneration.problem?.code ===
                    "character_reference.browser_request_invalid"
                    ? "characters.referenceGeneration.failedRequest"
                    : referenceGeneration.problem?.code ===
                        "character_reference.browser_response_invalid"
                      ? "characters.referenceGeneration.failedResponse"
                      : referenceGeneration.problem?.code ===
                          "character_reference.browser_page_state_invalid"
                        ? "characters.referenceGeneration.failedPageState"
                        : referenceGeneration.problem?.code ===
                            "character_reference.browser_history_limit"
                          ? "characters.referenceGeneration.failedHistoryLimit"
                          : canRegenerateReference
                            ? "characters.referenceGeneration.failedBeforeSubmission"
                            : "characters.referenceGeneration.failed",
                )}
              </p>
              {canRegenerateReference ? (
                <button
                  className="button button-primary"
                  type="button"
                  disabled={mutating}
                  onClick={() => onGenerateReference(design.id)}
                >
                  {text("characters.referenceGeneration.regenerate")}
                </button>
              ) : null}
            </div>
          ) : (
            <div className="character-reference-generation-actions">
              <button
                className="button button-primary"
                type="button"
                disabled={mutating || hasUnsavedCardDraft}
                onClick={() => onGenerateReference(design.id)}
              >
                {text("characters.referenceGeneration.generate")}
              </button>
            </div>
          )}
        </section>

        <section className="character-references">
          <div className="character-section-heading">
            <div>
              <p className="eyebrow">{text("characters.references.eyebrow")}</p>
              <h4>{text("characters.references.title")}</h4>
            </div>
            <button
              className="button button-secondary"
              type="button"
              disabled={editingLocked}
              onClick={() => onImportReference(design.id)}
            >
              {text("characters.references.choose")}
            </button>
          </div>
          {design.localReferences.length === 0 ? (
            <p className="character-reference-empty">
              {text("characters.references.empty")}
            </p>
          ) : !selected ? (
            <p className="character-reference-empty">
              {formatText("characters.references.selectToPreview", {
                count: design.localReferences.length,
              })}
            </p>
          ) : (
            <>
              <div className="character-reference-review">
                <div
                  className="character-reference-grid"
                  data-reference-orientation={referenceOrientation}
                  role="tablist"
                  aria-label={text("characters.references.title")}
                >
                  {visibleReferences.map((reference, index) => {
                    const preview = referencePreviews[reference.id] ?? {
                      status: "loading" as const,
                    };
                    const referenceSelected =
                      selectedReferenceId === reference.id;
                    const referenceReviewed =
                      activeReviewedReferenceId === reference.id;
                    const referenceExpanded =
                      expandedReferenceId === reference.id;
                    const referenceOrdinal =
                      design.localReferences.findIndex(
                        ({ id }) => id === reference.id,
                      ) + 1;
                    const alt = formatText("characters.references.alt", {
                      name: protagonist.name,
                      state: state.label,
                      index: referenceOrdinal,
                    });
                    return (
                      <figure
                        className={`character-reference-card selection-media-card${
                          referenceSelected ? " is-selected" : ""
                        }`}
                        data-selected={referenceSelected ? "true" : "false"}
                        data-preview-active={
                          referenceReviewed ? "true" : "false"
                        }
                        data-expanded={referenceExpanded ? "true" : "false"}
                        key={reference.id}
                      >
                        <div
                          className="character-reference-media"
                          style={
                            {
                              "--reference-image-aspect": String(
                                referenceAspectRatios[reference.id] ?? 9 / 16,
                              ),
                            } as CSSProperties
                          }
                        >
                          <button
                            className="character-reference-media-button"
                            type="button"
                            id={`character-reference-tab-${reference.id}`}
                            role="tab"
                            aria-controls="character-reference-panel"
                            aria-selected={referenceReviewed}
                            aria-label={`${alt}${
                              referenceSelected
                                ? ` · ${text("characters.references.selected")}`
                                : ""
                            } · ${text("characters.references.review")}`}
                            tabIndex={referenceReviewed ? 0 : -1}
                            onClick={() => setReviewedReferenceId(reference.id)}
                            onKeyDown={(event) =>
                              onReferenceTabKeyDown(event, index)
                            }
                          >
                            {preview.status === "loading" ? (
                              <span
                                className="character-reference-placeholder"
                                role="status"
                              >
                                {text("characters.references.loading")}
                              </span>
                            ) : preview.status === "failed" ? (
                              <span
                                className="character-reference-placeholder is-failed"
                                role="status"
                              >
                                {text("characters.references.failed")}
                              </span>
                            ) : (
                              <img
                                src={preview.url}
                                alt={alt}
                                onLoad={(event) => {
                                  const { naturalWidth, naturalHeight } =
                                    event.currentTarget;
                                  if (naturalWidth > 0 && naturalHeight > 0) {
                                    const ratio = naturalWidth / naturalHeight;
                                    setReferenceAspectRatios((current) =>
                                      current[reference.id] === ratio
                                        ? current
                                        : { ...current, [reference.id]: ratio },
                                    );
                                  }
                                }}
                              />
                            )}
                          </button>
                        </div>
                        <figcaption>
                          <span>
                            {formatText("characters.references.item", {
                              index: referenceOrdinal,
                            })}
                          </span>
                          {referenceSelected ? (
                            <span className="reference-current-badge">
                              <span aria-hidden="true">✓</span>
                              <span>{text("characters.references.selected")}</span>
                            </span>
                          ) : null}
                        </figcaption>
                      </figure>
                    );
                  })}
                </div>
                {reviewedReference === null ||
                reviewedReferencePreview === null ? null : (
                  <aside
                    className="character-reference-focus"
                    id="character-reference-panel"
                    key={reviewedReference.id}
                    role="tabpanel"
                    aria-labelledby={`character-reference-tab-${reviewedReference.id}`}
                    data-review-reference-id={reviewedReference.id}
                  >
                    <header className="character-reference-focus-heading">
                      <div>
                        <p className="eyebrow">
                          {text("characters.references.review")}
                        </p>
                        <strong>
                          {formatText("characters.references.item", {
                            index: reviewedReferenceOrdinal,
                          })}
                        </strong>
                      </div>
                      {selectedReferenceId === reviewedReference.id ? (
                        <span className="character-reference-selected">
                          <span aria-hidden="true">✓</span>
                          <span>{text("characters.references.selected")}</span>
                        </span>
                      ) : (
                        <button
                          className="button button-secondary character-reference-focus-select"
                          type="button"
                          disabled={editingLocked}
                          onClick={() =>
                            onChange({
                              type: "character_design.reference.select",
                              characterDesignId: design.id,
                              localReferenceId: reviewedReference.id,
                            })
                          }
                        >
                          {text("characters.references.select")}
                        </button>
                      )}
                    </header>
                    {reviewedReferencePreview.status === "loading" ? (
                      <div className="character-reference-focus-media">
                        <div className="character-reference-placeholder">
                          {text("characters.references.loading")}
                        </div>
                      </div>
                    ) : reviewedReferencePreview.status === "failed" ? (
                      <div className="character-reference-focus-media">
                        <div
                          className="character-reference-placeholder is-failed"
                          role="status"
                        >
                          <span>{text("characters.references.failed")}</span>
                          <button
                            className="button button-quiet"
                            type="button"
                            onClick={onRetryReferencePreviews}
                          >
                            {text("characters.references.retry")}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        className="character-reference-focus-media"
                        type="button"
                        aria-expanded={
                          expandedReferenceId === reviewedReference.id
                        }
                        aria-label={`${formatText(
                          "characters.references.alt",
                          {
                            name: protagonist.name,
                            state: state.label,
                            index: reviewedReferenceOrdinal,
                          },
                        )} · ${text("characters.references.expand")}`}
                        onClick={() =>
                          setExpandedReferenceId(reviewedReference.id)
                        }
                      >
                        <img
                          src={reviewedReferencePreview.url}
                          alt={formatText("characters.references.alt", {
                            name: protagonist.name,
                            state: state.label,
                            index: reviewedReferenceOrdinal,
                          })}
                        />
                      </button>
                    )}
                    <p className="character-reference-focus-hint">
                      {text("characters.references.reviewHint")}
                    </p>
                    {expandedReferenceId === reviewedReference.id &&
                    reviewedReferencePreview.status === "ready" ? (
                      <ImageReviewPreview
                        src={reviewedReferencePreview.url}
                        alt={formatText("characters.references.alt", {
                          name: protagonist.name,
                          state: state.label,
                          index: reviewedReferenceOrdinal,
                        })}
                        closeLabel={text("characters.references.collapse")}
                        onClose={() => setExpandedReferenceId(null)}
                      />
                    ) : null}
                  </aside>
                )}
              </div>
              {hiddenReferenceCount > 0 ? (
                <p className="character-reference-more">
                  {formatText("characters.references.more", {
                    count: hiddenReferenceCount,
                  })}
                </p>
              ) : null}
            </>
          )}
        </section>
      </div>
    </article>
  );
}

function characterReferenceRecoveryStageCopyKey(
  stage: BrowserImageRecoveryStage,
): CopyKey {
  switch (stage) {
    case "workspace_lookup":
      return "characters.referenceGeneration.recoveryStage.workspaceLookup";
    case "completion_detection":
      return "characters.referenceGeneration.recoveryStage.completionDetection";
    case "candidate_collection":
      return "characters.referenceGeneration.recoveryStage.candidateCollection";
    case "candidate_attribute":
      return "characters.referenceGeneration.recoveryStage.candidateAttribute";
    case "candidate_download":
      return "characters.referenceGeneration.recoveryStage.candidateDownload";
    case "project_persistence":
      return "characters.referenceGeneration.recoveryStage.projectPersistence";
    case "unknown":
      return "characters.referenceGeneration.recoveryStage.unknown";
  }
}

function ManualCharacterCreateControl({
  disabled,
  onCreate,
}: {
  disabled: boolean;
  onCreate(draft: ManualCharacterDesignDraft): void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [stateLabel, setStateLabel] = useState("");
  const [triggerDescription, setTriggerDescription] = useState("");
  const [ageDescription, setAgeDescription] = useState("");
  const [clothingDescription, setClothingDescription] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [identityPrompt, setIdentityPrompt] = useState("");
  const [referencePrompt, setReferencePrompt] = useState("");
  const [visualDetailsMissing, setVisualDetailsMissing] = useState(false);

  const create = (event: FormEvent) => {
    event.preventDefault();
    const age = optionalText(ageDescription);
    const clothing = optionalText(clothingDescription);
    const form = optionalText(formDescription);
    const trimmedName = name.trim();
    const trimmedStateLabel = stateLabel.trim();
    const trimmedTrigger = triggerDescription.trim();
    const prompt = identityPrompt.trim();
    const reference = referencePrompt.trim();
    if (age === null && clothing === null && form === null) {
      setVisualDetailsMissing(true);
      return;
    }
    if (
      trimmedName.length === 0 ||
      trimmedStateLabel.length === 0 ||
      trimmedTrigger.length === 0 ||
      prompt.length === 0 ||
      reference.length === 0
    ) {
      return;
    }
    onCreate({
      name: trimmedName,
      stateLabel: trimmedStateLabel,
      triggerDescription: trimmedTrigger,
      ...(age === null ? {} : { ageDescription: age }),
      ...(clothing === null ? {} : { clothingDescription: clothing }),
      ...(form === null ? {} : { formDescription: form }),
      identityPrompt: prompt,
      referencePrompt: reference,
    });
  };

  if (!open) {
    return (
      <button
        className="button button-secondary"
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {text("characters.manual.open")}
      </button>
    );
  }

  return (
    <form
      className="character-manual-create"
      aria-label={text("characters.manual.form")}
      onSubmit={create}
    >
      <div className="character-manual-heading">
        <div>
          <p className="eyebrow">{text("characters.manual.eyebrow")}</p>
          <h4>{text("characters.manual.title")}</h4>
        </div>
        <p>{text("characters.manual.body")}</p>
      </div>
      <div className="character-form-grid">
        <label>
          <span>{text("characters.manual.name")}</span>
          <input
            name="manual-character-name"
            required
            maxLength={256}
            value={name}
            disabled={disabled}
            onChange={(event) => setName(event.currentTarget.value)}
          />
        </label>
        <label>
          <span>{text("characters.state.label")}</span>
          <input
            name="manual-state-label"
            required
            maxLength={256}
            value={stateLabel}
            disabled={disabled}
            onChange={(event) => setStateLabel(event.currentTarget.value)}
          />
        </label>
        <label className="is-wide">
          <span>{text("characters.state.trigger")}</span>
          <input
            name="manual-state-trigger"
            required
            maxLength={4096}
            value={triggerDescription}
            disabled={disabled}
            onChange={(event) =>
              setTriggerDescription(event.currentTarget.value)
            }
          />
        </label>
        <label>
          <span>{text("characters.state.age")}</span>
          <input
            name="manual-state-age"
            maxLength={256}
            value={ageDescription}
            disabled={disabled}
            onChange={(event) => {
              setAgeDescription(event.currentTarget.value);
              setVisualDetailsMissing(false);
            }}
          />
        </label>
        <label>
          <span>{text("characters.state.clothing")}</span>
          <input
            name="manual-state-clothing"
            maxLength={256}
            value={clothingDescription}
            disabled={disabled}
            onChange={(event) => {
              setClothingDescription(event.currentTarget.value);
              setVisualDetailsMissing(false);
            }}
          />
        </label>
        <label>
          <span>{text("characters.state.form")}</span>
          <input
            name="manual-state-form"
            maxLength={256}
            value={formDescription}
            disabled={disabled}
            onChange={(event) => {
              setFormDescription(event.currentTarget.value);
              setVisualDetailsMissing(false);
            }}
          />
        </label>
        <label className="is-wide">
          <span>{text("characters.prompt.identity")}</span>
          <textarea
            name="manual-identity-prompt"
            required
            rows={3}
            maxLength={4096}
            value={identityPrompt}
            disabled={disabled}
            onChange={(event) => setIdentityPrompt(event.currentTarget.value)}
          />
        </label>
        <label className="is-wide">
          <span>{text("characters.prompt.reference")}</span>
          <textarea
            name="manual-reference-prompt"
            required
            rows={3}
            maxLength={4096}
            value={referencePrompt}
            disabled={disabled}
            onChange={(event) => setReferencePrompt(event.currentTarget.value)}
          />
          <small className="character-reference-prompt-hint">
            {text("characters.manual.referenceHint")}
          </small>
        </label>
      </div>
      {visualDetailsMissing ? (
        <p className="character-form-problem" role="alert">
          {text("characters.state.visualRequired")}
        </p>
      ) : null}
      <div className="character-form-actions">
        <button
          className="button button-quiet"
          type="button"
          disabled={disabled}
          onClick={() => setOpen(false)}
        >
          {text("characters.cancel")}
        </button>
        <button className="button button-primary" disabled={disabled}>
          {text("characters.manual.create")}
        </button>
      </div>
    </form>
  );
}

function AddStateControl({
  protagonist,
  mutating,
  onChange,
}: {
  protagonist: Protagonist;
  mutating: boolean;
  onChange(change: CharacterDesignCatalogChange): void;
}) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [trigger, setTrigger] = useState("");
  const [ageDescription, setAgeDescription] = useState("");
  const [clothingDescription, setClothingDescription] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [identityPrompt, setIdentityPrompt] = useState("");
  const [visualDetailsMissing, setVisualDetailsMissing] = useState(false);

  const addState = (event: FormEvent) => {
    event.preventDefault();
    const age = optionalText(ageDescription);
    const clothing = optionalText(clothingDescription);
    const form = optionalText(formDescription);
    const prompt = identityPrompt.trim();
    if (age === null && clothing === null && form === null) {
      setVisualDetailsMissing(true);
      return;
    }
    if (prompt.length === 0) {
      return;
    }
    const suffix = `${Date.now().toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    const stateId = `character_state_${suffix}`;
    const characterDesignId = `character_design_${suffix}`;
    onChange({
      type: "protagonist_state.add",
      protagonistId: protagonist.id,
      state: {
        id: stateId,
        label: label.trim(),
        triggerDescription: trigger.trim(),
        ...(age === null ? {} : { ageDescription: age }),
        ...(clothing === null ? {} : { clothingDescription: clothing }),
        ...(form === null ? {} : { formDescription: form }),
        characterDesignId,
      },
      characterDesign: {
        id: characterDesignId,
        stateId,
        identityPrompt: prompt,
        localReferences: [],
        approvalStatus: "unapproved",
        userEdited: true,
      },
    });
    setOpen(false);
    setLabel("");
    setTrigger("");
    setAgeDescription("");
    setClothingDescription("");
    setFormDescription("");
    setIdentityPrompt("");
    setVisualDetailsMissing(false);
  };

  return (
    <div className="character-add-state">
      {open ? (
        <form aria-label={text("characters.state.new")} onSubmit={addState}>
          <p className="eyebrow">{text("characters.state.new")}</p>
          <div className="character-form-grid">
            <label>
              <span>{text("characters.state.label")}</span>
              <input
                name="new-state-label"
                required
                maxLength={256}
                value={label}
                onChange={(event) => setLabel(event.currentTarget.value)}
              />
            </label>
            <label>
              <span>{text("characters.state.trigger")}</span>
              <input
                name="new-state-trigger"
                required
                maxLength={4096}
                value={trigger}
                onChange={(event) => setTrigger(event.currentTarget.value)}
              />
            </label>
            <label>
              <span>{text("characters.state.age")}</span>
              <input
                name="new-state-age"
                maxLength={256}
                value={ageDescription}
                onChange={(event) => {
                  setAgeDescription(event.currentTarget.value);
                  setVisualDetailsMissing(false);
                }}
              />
            </label>
            <label>
              <span>{text("characters.state.clothing")}</span>
              <input
                name="new-state-clothing"
                maxLength={256}
                value={clothingDescription}
                onChange={(event) => {
                  setClothingDescription(event.currentTarget.value);
                  setVisualDetailsMissing(false);
                }}
              />
            </label>
            <label>
              <span>{text("characters.state.form")}</span>
              <input
                name="new-state-form"
                maxLength={256}
                value={formDescription}
                onChange={(event) => {
                  setFormDescription(event.currentTarget.value);
                  setVisualDetailsMissing(false);
                }}
              />
            </label>
            <label className="is-wide">
              <span>{text("characters.prompt.identity")}</span>
              <textarea
                name="new-state-identity-prompt"
                required
                rows={3}
                maxLength={4096}
                value={identityPrompt}
                onChange={(event) =>
                  setIdentityPrompt(event.currentTarget.value)
                }
              />
            </label>
          </div>
          {visualDetailsMissing ? (
            <p className="character-form-problem" role="alert">
              {text("characters.state.visualRequired")}
            </p>
          ) : null}
          <div className="character-form-actions">
            <button
              className="button button-quiet"
              type="button"
              onClick={() => setOpen(false)}
            >
              {text("characters.cancel")}
            </button>
            <button className="button button-primary" disabled={mutating}>
              {text("characters.state.addConfirm")}
            </button>
          </div>
        </form>
      ) : (
        <button
          className="character-add-state-button"
          type="button"
          disabled={mutating || protagonist.states.length >= 64}
          onClick={() => setOpen(true)}
        >
          <span aria-hidden="true">＋</span>
          {text("characters.state.add")}
        </button>
      )}
    </div>
  );
}

function TextIdentityCard({
  identity,
  selected,
  mutating,
  onChange,
  onSelectIdentity,
}: {
  identity: TextIdentity;
  selected: boolean;
  mutating: boolean;
  onChange(change: CharacterDesignCatalogChange): void;
  onSelectIdentity(selection: CharacterIdentitySelection): void;
}) {
  const [description, setDescription] = useState(identity.description);
  return (
    <article className={`text-identity-card${selected ? " is-selected" : ""}`}>
      <button
        className="text-identity-select"
        type="button"
        aria-pressed={selected}
        onClick={() =>
          onSelectIdentity({ kind: "text_identity", id: identity.id })
        }
      >
        <span className="text-identity-kind">
          {text(`characters.identity.kind.${identity.kind}` as CopyKey)}
        </span>
        <strong>{identity.name}</strong>
        <small>
          {identity.approvalStatus === "approved"
            ? text("characters.approved")
            : text("characters.unapproved")}
        </small>
      </button>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onChange({
            type: "text_identity.set",
            textIdentityId: identity.id,
            description: description.trim(),
            negativeDescription: null,
          });
        }}
      >
        <label>
          <span>{text("characters.identity.description")}</span>
          <textarea
            name="identity-description"
            required
            rows={4}
            maxLength={4096}
            value={description}
            disabled={mutating}
            onChange={(event) => setDescription(event.currentTarget.value)}
          />
        </label>
        <div className="character-form-actions">
          <button className="button button-secondary" disabled={mutating}>
            {text("characters.identity.save")}
          </button>
          <button
            className="button button-primary"
            type="button"
            disabled={mutating || identity.approvalStatus === "approved"}
            onClick={() =>
              onChange({
                type: "text_identity.set",
                textIdentityId: identity.id,
                description: description.trim(),
                negativeDescription: null,
                approvalStatus: "approved",
              })
            }
          >
            {identity.approvalStatus === "approved"
              ? text("characters.approved")
              : text("characters.identity.approve")}
          </button>
        </div>
      </form>
    </article>
  );
}

export function CharacterDesignWorkspace({
  sourceOptions,
  selectedSourceId,
  snapshot,
  loading,
  running,
  mutating,
  sourceSelectionDisabled = false,
  generationReady,
  problemCode,
  invalidation,
  selectedIdentity,
  referencePreviews,
  onSelectSource,
  onGenerate,
  onCreateManual,
  onReload,
  onOpenSettings,
  onChange,
  onImportReference,
  onGenerateReference,
  onContinueReference,
  onAbandonReference,
  onRetryReferencePreviews,
  onSelectIdentity,
}: CharacterDesignWorkspaceProps) {
  const isEmpty = snapshot === null || snapshot.status === "empty";
  const catalog = snapshot?.catalog ?? null;
  const pendingTextIdentityCount =
    catalog?.textIdentities.filter(
      ({ approvalStatus }) => approvalStatus === "unapproved",
    ).length ?? 0;
  const problemPresentation = characterProblemPresentation(
    snapshot,
    problemCode,
  );
  const catalogAllowsMutation =
    snapshot?.status === "ready" || snapshot?.status === "unapproved";
  const mutationLocked = mutating || !catalogAllowsMutation;
  const submitChange = (change: CharacterDesignCatalogChange) => {
    if (catalogAllowsMutation) {
      onChange(change);
    }
  };
  const submitReferenceImport = (characterDesignId: string) => {
    if (catalogAllowsMutation) {
      onImportReference(characterDesignId);
    }
  };
  const submitReferenceGeneration = (characterDesignId: string) => {
    if (catalogAllowsMutation) {
      onGenerateReference(characterDesignId);
    }
  };
  const submitReferenceContinuation = (characterDesignId: string) => {
    if (catalogAllowsMutation) {
      onContinueReference(characterDesignId);
    }
  };
  const submitReferenceAbandonment = (characterDesignId: string) => {
    if (catalogAllowsMutation) {
      onAbandonReference(characterDesignId);
    }
  };
  return (
    <section
      className="character-workspace"
      role="region"
      aria-label={text("characters.workspace")}
      aria-busy={loading || running || mutating}
    >
      <header className="character-workspace-header">
        <div>
          <p className="eyebrow">{text("characters.eyebrow")}</p>
          <h2>{text("characters.title")}</h2>
          <p className="character-workspace-description">
            {text("characters.description")}
          </p>
        </div>
        <div className="character-header-actions">
          {snapshot !== null && !isEmpty ? (
            <CharacterStatus snapshot={snapshot} />
          ) : null}
          {sourceOptions.length > 0 ? (
            <label className="character-source-picker">
              <span>{text("characters.source")}</span>
              <select
                aria-label={text("characters.source")}
                value={selectedSourceId ?? ""}
                disabled={
                  sourceSelectionDisabled || loading || running || mutating
                }
                onChange={(event) => onSelectSource(event.currentTarget.value)}
              >
                {sourceOptions.map((source) => (
                  <option value={source.id} key={source.id}>
                    {source.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      </header>

      <div className="character-workspace-scroll">
        {!loading && problemPresentation !== null && catalog === null ? (
          <div className="character-problem-shell">
            <CharacterProblemBanner
              presentation={problemPresentation}
              generationReady={generationReady}
              running={running}
              onGenerate={onGenerate}
              onReload={onReload}
              onOpenSettings={onOpenSettings}
            />
          </div>
        ) : null}
        {loading ? (
          <p className="character-loading" role="status">
            {text("characters.loading")}
          </p>
        ) : problemPresentation !== null &&
          catalog === null ? null : problemCode !== null && catalog === null ? (
          <div className="character-problem" role="alert">
            <p className="eyebrow">{text("characters.problem.eyebrow")}</p>
            <h3>{text("characters.problem.title")}</h3>
            <p>{text("characters.problem.body")}</p>
            <button className="button button-primary" onClick={onReload}>
              {text("characters.retry")}
            </button>
          </div>
        ) : isEmpty ? (
          <div className="character-empty-state">
            <span className="character-empty-mark" aria-hidden="true">
              {text("characters.empty.mark")}
            </span>
            <p className="eyebrow">{text("characters.empty.eyebrow")}</p>
            <h3>{text("characters.empty.title")}</h3>
            <p>{text("characters.empty.body")}</p>
            {!generationReady && selectedSourceId !== null ? (
              <p className="character-generation-gate" role="status">
                {text("characters.empty.analysisRequired")}
              </p>
            ) : null}
            <div className="character-empty-actions">
              <button
                className="button button-primary"
                type="button"
                disabled={
                  running ||
                  mutating ||
                  selectedSourceId === null ||
                  !generationReady
                }
                onClick={onGenerate}
              >
                {text(running ? "characters.generating" : "characters.extract")}
              </button>
              <ManualCharacterCreateControl
                disabled={
                  running ||
                  mutating ||
                  selectedSourceId === null ||
                  !generationReady
                }
                onCreate={onCreateManual}
              />
            </div>
          </div>
        ) : catalog === null ? null : (
          <div className="character-catalog">
            {problemPresentation === null ? null : (
              <CharacterProblemBanner
                presentation={problemPresentation}
                generationReady={generationReady}
                running={running}
                onGenerate={onGenerate}
                onReload={onReload}
                onOpenSettings={onOpenSettings}
              />
            )}
            {invalidation === null ? null : (
              <InvalidationNotice impact={invalidation} />
            )}
            <section className="character-protagonists">
              <div className="character-collection-heading">
                <div>
                  <p className="eyebrow">
                    {text("characters.protagonists.eyebrow")}
                  </p>
                  <h3>{text("characters.protagonists.title")}</h3>
                </div>
                <span>
                  {formatText("characters.protagonists.count", {
                    count: catalog.protagonists.length,
                  })}
                </span>
              </div>
              {catalog.protagonists.map((protagonist) => (
                <section className="character-protagonist" key={protagonist.id}>
                  <header>
                    <h4>{protagonist.name}</h4>
                    <span>
                      {formatText("characters.state.count", {
                        count: protagonist.states.length,
                      })}
                    </span>
                  </header>
                  <div className="character-state-list">
                    {protagonist.states.map((state) => {
                      const design = catalog.characterDesigns.find(
                        ({ id }) => id === state.characterDesignId,
                      );
                      return design === undefined ? null : (
                        <CharacterStateCard
                          key={characterStateCardInstanceKey(
                            catalog,
                            protagonist,
                            state,
                            design,
                          )}
                          protagonist={protagonist}
                          state={state}
                          design={design}
                          selected={
                            selectedIdentity?.kind === "character_design" &&
                            selectedIdentity.id === design.id
                          }
                          mutating={mutationLocked}
                          referencePreviews={referencePreviews}
                          referenceGeneration={
                            snapshot?.referenceGenerations?.find(
                              ({ characterDesignId }) =>
                                characterDesignId === design.id,
                            ) ?? null
                          }
                          onChange={submitChange}
                          onImportReference={submitReferenceImport}
                          onGenerateReference={submitReferenceGeneration}
                          onContinueReference={submitReferenceContinuation}
                          onAbandonReference={submitReferenceAbandonment}
                          onRetryReferencePreviews={onRetryReferencePreviews}
                          onSelectIdentity={onSelectIdentity}
                        />
                      );
                    })}
                  </div>
                  <AddStateControl
                    key={addStateControlInstanceKey(catalog, protagonist)}
                    protagonist={protagonist}
                    mutating={mutationLocked}
                    onChange={submitChange}
                  />
                </section>
              ))}
            </section>

            <section className="character-text-identities">
              <div className="character-collection-heading">
                <div>
                  <p className="eyebrow">
                    {text("characters.identities.eyebrow")}
                  </p>
                  <h3>{text("characters.identities.title")}</h3>
                </div>
                <div className="character-collection-actions">
                  <span>{text("characters.identities.textOnly")}</span>
                  {pendingTextIdentityCount > 0 ? (
                    <button
                      className="button button-secondary"
                      type="button"
                      disabled={mutationLocked}
                      onClick={() =>
                        submitChange({ type: "text_identities.approve_all" })
                      }
                    >
                      {formatText("characters.identities.approveAll", {
                        count: pendingTextIdentityCount,
                      })}
                    </button>
                  ) : null}
                </div>
              </div>
              {catalog.textIdentities.length === 0 ? (
                <p className="character-reference-empty">
                  {text("characters.identities.empty")}
                </p>
              ) : (
                <div className="text-identity-list">
                  {catalog.textIdentities.map((identity) => (
                    <TextIdentityCard
                      key={textIdentityCardInstanceKey(catalog, identity)}
                      identity={identity}
                      selected={
                        selectedIdentity?.kind === "text_identity" &&
                        selectedIdentity.id === identity.id
                      }
                      mutating={mutationLocked}
                      onChange={submitChange}
                      onSelectIdentity={onSelectIdentity}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </section>
  );
}

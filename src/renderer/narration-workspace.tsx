import copy from "../../docs/copy.zh-CN.json";
import type {
  NarrationMasterDocument,
  NarrationPausesSeconds,
  NarrationPronunciationEntry,
} from "../shared/narration-contract";
import type { NarrationDraftReviewProjection } from "../shared/narration-production-contract";
import { useState } from "react";

import "./narration-workspace.css";

type CopyKey = keyof typeof copy;

export type NarrationMasterInvalidationIntent =
  | "settings"
  | "generate"
  | "retry"
  | "spoken_text"
  | "replace_source"
  | "script_analysis";

export interface NarrationVoiceOption {
  id: string;
  name: string;
  gender: "male" | "female" | null;
  origin: "system" | "cloned";
}

export interface NarrationWorkspaceSettings {
  voiceId: string;
  voiceGender: "male" | "female";
  preferredCharactersPerMinute: number;
  pausesSeconds: NarrationPausesSeconds;
  pronunciationDictionary: readonly NarrationPronunciationEntry[];
}

export interface NarrationCommandOptions {
  confirmLockedMasterInvalidation: boolean;
  confirmedUncertainGenerationId?: string;
}

export interface NarrationSettingsChangeOptions extends NarrationCommandOptions {}

export type NarrationWorkspaceStatus =
  | "not_ready"
  | "ready"
  | "submitting"
  | "processing"
  | "downloading"
  | "ready_to_lock"
  | "locked"
  | "failed"
  | "cancelled"
  | "stale";

export interface NarrationWorkspaceSnapshot {
  status: NarrationWorkspaceStatus;
  generationId?: string;
  preTaskResubmissionAllowed: boolean;
  preTaskConfigurationCorrectionAllowed: boolean;
  existingDownloadRetryAllowed: boolean;
  draftReview: NarrationDraftReviewProjection | null;
  pronunciationDictionary: readonly NarrationPronunciationEntry[];
  settings: {
    voice: { id: string; gender: "male" | "female" };
    preferredCharactersPerMinute: number;
    charactersPerMinute: number;
    pausesSeconds: NarrationPausesSeconds;
    pronunciationDictionary?: readonly NarrationPronunciationEntry[];
  };
  estimatedDurationSeconds: number;
  usedFallback: boolean;
  manualPaddingGap: {
    durationFrames: number;
    durationSeconds: number;
    blocksProduction: false;
  } | null;
  master: NarrationMasterDocument | null;
  problem: { code: string; retryable: boolean } | null;
  preview: {
    status: "idle" | "generating" | "ready" | "failed";
    mediaType?: string;
    durationMilliseconds?: number;
    problem?: { code: string; retryable: boolean };
  };
}

export interface NarrationWorkspaceProps {
  snapshot: NarrationWorkspaceSnapshot | null;
  settings: NarrationWorkspaceSettings;
  sourceOptions?: readonly { id: string; label: string }[];
  selectedSourceId?: string | null;
  scriptAnalysisCurrent: boolean;
  voiceOptions?: readonly NarrationVoiceOption[];
  voiceCatalogLoading?: boolean;
  voiceCatalogProblemCode?: string | null;
  onReloadVoiceCatalog?: () => void | Promise<void>;
  onAssignVoiceGender?: (
    voiceId: string,
    gender: "male" | "female",
  ) => boolean | Promise<boolean>;
  voicePreviewUrl?: string | null;
  voicePreviewVoiceId?: string | null;
  voicePreviewLoadingId?: string | null;
  voicePreviewProblemCode?: string | null;
  onPreviewVoice?: (voiceId: string) => void | Promise<void>;
  previewUrl?: string | null;
  draftAudioUrl?: string | null;
  draftAudioEnvelope?: readonly number[] | null;
  draftSpeedRatio?: number;
  retimingDraft?: boolean;
  pronunciationDictionaryDirty?: boolean;
  savingPronunciationDictionary?: boolean;
  problemCode?: string | null;
  disabled?: boolean;
  recoveryOnly?: boolean;
  onChangeSettings: (
    settings: NarrationWorkspaceSettings,
    options: NarrationSettingsChangeOptions,
  ) => void | Promise<void>;
  onSelectSource?: (sourceId: string) => void;
  onOpenScript?: () => void;
  onOpenSettings?: () => void;
  onSavePronunciationDictionary?: () => void;
  onPreview: () => void;
  onChangeDraftSpeedRatio?: (speedRatio: number) => void;
  onRetimeDraft?: () => void;
  onReload?: () => void;
  onGenerate: (options: NarrationCommandOptions) => void;
  onCancel: () => void;
  onRetry: (options: NarrationCommandOptions) => void;
  onLock: () => void;
  onConfirmLockedMasterInvalidation: (
    intent: NarrationMasterInvalidationIntent,
  ) => boolean | Promise<boolean>;
  onConfirmUncertainSubmission: (
    generationId: string,
  ) => boolean | Promise<boolean>;
}

export const defaultNarrationVoiceOptions = [
  {
    id: "Chinese (Mandarin)_Gentleman",
    name: copy["voice.gender.maleDefault"],
    gender: "male",
    origin: "system",
  },
  {
    id: "Chinese (Mandarin)_Mature_Woman",
    name: copy["voice.gender.female"],
    gender: "female",
    origin: "system",
  },
] as const satisfies readonly NarrationVoiceOption[];

const runningStatuses = new Set<NarrationWorkspaceStatus>([
  "submitting",
  "processing",
  "downloading",
]);

const MAX_PRONUNCIATION_ENTRIES = 200;
const MAX_PRONUNCIATION_TERM_LENGTH = 100;
const MAX_PRONUNCIATION_VALUE_LENGTH = 200;

const statusCopy: Record<NarrationWorkspaceStatus, CopyKey> = {
  not_ready: "voice.status.notReady",
  ready: "voice.status.ready",
  submitting: "voice.status.submitting",
  processing: "voice.status.processing",
  downloading: "voice.status.downloading",
  ready_to_lock: "voice.status.readyToLock",
  locked: "voice.locked",
  failed: "voice.status.failed",
  cancelled: "voice.status.cancelled",
  stale: "voice.status.stale",
};

type NarrationRecoveryAction =
  | "reload"
  | "retime"
  | "retry"
  | "preview"
  | "open_script"
  | "open_settings"
  | null;

interface NarrationProblemPresentation {
  title: CopyKey;
  body: CopyKey;
  action: NarrationRecoveryAction;
}

function text(key: CopyKey): string {
  return copy[key];
}

function formatCopy(
  key: CopyKey,
  replacements: Readonly<Record<string, string>>,
): string {
  let value = text(key);
  for (const [name, replacement] of Object.entries(replacements)) {
    value = value.replace(`{${name}}`, replacement);
  }
  return value;
}

type NarrationVoiceFilter = "all" | "male" | "female" | "cloned";

const narrationVoiceFilters = ["all", "male", "female", "cloned"] as const;

const narrationVoiceFilterCopy: Record<NarrationVoiceFilter, CopyKey> = {
  all: "voice.catalog.filter.all",
  male: "voice.catalog.filter.male",
  female: "voice.catalog.filter.female",
  cloned: "voice.catalog.filter.cloned",
};

const narrationVoiceGroupCopy: Record<
  "male" | "female" | "unassigned",
  CopyKey
> = {
  male: "voice.catalog.group.male",
  female: "voice.catalog.group.female",
  unassigned: "voice.catalog.group.unassigned",
};

interface VoiceCatalogProps {
  voices: readonly NarrationVoiceOption[];
  selectedVoiceId: string;
  disabled: boolean;
  loading: boolean;
  problemCode: string | null;
  onReload(): void | Promise<void>;
  onSelect(voice: NarrationVoiceOption): void;
  onAssignGender(
    voiceId: string,
    gender: "male" | "female",
  ): void | Promise<void>;
  previewUrl: string | null;
  previewVoiceId: string | null;
  previewLoadingId: string | null;
  previewProblemCode: string | null;
  onPreview(voiceId: string): void | Promise<void>;
}

export function VoiceCatalog({
  voices,
  selectedVoiceId,
  disabled,
  loading,
  problemCode,
  onReload,
  onSelect,
  onAssignGender,
  previewUrl,
  previewVoiceId,
  previewLoadingId,
  previewProblemCode,
  onPreview,
}: VoiceCatalogProps) {
  const [filter, setFilter] = useState<NarrationVoiceFilter>("all");
  const [query, setQuery] = useState("");
  const filteredVoices = filterNarrationVoices(voices, filter, query);
  const groups = [
    {
      id: "male" as const,
      voices: filteredVoices.filter((voice) => voice.gender === "male"),
    },
    {
      id: "female" as const,
      voices: filteredVoices.filter((voice) => voice.gender === "female"),
    },
    {
      id: "unassigned" as const,
      voices: filteredVoices.filter((voice) => voice.gender === null),
    },
  ].filter((group) => group.voices.length > 0);

  return (
    <section
      className="narration-voice-catalog"
      aria-labelledby="voice-catalog-title"
      aria-busy={loading}
    >
      <header className="narration-voice-catalog-header">
        <div>
          <span id="voice-catalog-title">{text("voice.voice")}</span>
          <small>{text("voice.catalog.hint")}</small>
        </div>
        <div className="narration-voice-search">
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="8.5" cy="8.5" r="5.5" />
            <path d="m12.5 12.5 4 4" />
          </svg>
          <input
            type="search"
            aria-label={text("voice.catalog.search.label")}
            placeholder={text("voice.catalog.search.placeholder")}
            value={query}
            disabled={disabled}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
        <div
          className="narration-voice-filters"
          role="group"
          aria-label={text("voice.catalog.filter.label")}
        >
          {narrationVoiceFilters.map((option) => (
            <button
              key={option}
              className="narration-voice-filter"
              type="button"
              aria-pressed={filter === option}
              disabled={disabled}
              onClick={() => setFilter(option)}
            >
              {text(narrationVoiceFilterCopy[option])}
            </button>
          ))}
        </div>
      </header>

      <div className="narration-voice-catalog-body">
        {loading ? (
          <p className="narration-voice-catalog-status" role="status">
            {text("voice.catalog.loading")}
          </p>
        ) : problemCode === null ? null : (
          <div className="narration-voice-catalog-status" role="alert">
            <span>{text("voice.catalog.loadFailed")}</span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => void onReload()}
            >
              {text("voice.catalog.retry")}
            </button>
          </div>
        )}

        {groups.length === 0 ? (
          <p className="narration-voice-empty" role="status">
            {text("voice.catalog.empty")}
          </p>
        ) : (
          <div className="narration-voice-groups">
            {groups.map((group) => (
              <section
                className="narration-voice-group"
                aria-labelledby={`voice-group-${group.id}`}
                key={group.id}
              >
                <h4 id={`voice-group-${group.id}`}>
                  {text(narrationVoiceGroupCopy[group.id])}
                  <span>{group.voices.length}</span>
                </h4>
                <div className="narration-voice-grid">
                  {group.voices.map((voice) => (
                    <VoiceCatalogCard
                      key={voice.id}
                      voice={voice}
                      selected={voice.id === selectedVoiceId}
                      disabled={disabled}
                      onSelect={onSelect}
                      onAssignGender={onAssignGender}
                      previewUrl={
                        previewVoiceId === voice.id ? previewUrl : null
                      }
                      previewActive={previewVoiceId === voice.id}
                      previewLoading={previewLoadingId === voice.id}
                      onPreview={onPreview}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
        {previewProblemCode === null ? null : (
          <p className="narration-voice-preview-problem" role="alert">
            {text("voice.catalog.previewFailed")}
          </p>
        )}
      </div>
    </section>
  );
}

export function filterNarrationVoices(
  voices: readonly NarrationVoiceOption[],
  filter: NarrationVoiceFilter,
  query: string,
): NarrationVoiceOption[] {
  const normalizedQuery = query
    .trim()
    .normalize("NFKC")
    .toLocaleLowerCase("zh-CN");
  return voices.filter((voice) => {
    const matchesFilter =
      filter === "all" ||
      (filter === "cloned"
        ? voice.origin === "cloned"
        : voice.gender === filter);
    if (!matchesFilter || normalizedQuery.length === 0) {
      return matchesFilter;
    }
    return `${voice.name}\n${voice.id}`
      .normalize("NFKC")
      .toLocaleLowerCase("zh-CN")
      .includes(normalizedQuery);
  });
}

function VoiceCatalogCard({
  voice,
  selected,
  disabled,
  onSelect,
  onAssignGender,
  previewUrl,
  previewActive,
  previewLoading,
  onPreview,
}: {
  voice: NarrationVoiceOption;
  selected: boolean;
  disabled: boolean;
  onSelect(voice: NarrationVoiceOption): void;
  onAssignGender(
    voiceId: string,
    gender: "male" | "female",
  ): void | Promise<void>;
  previewUrl: string | null;
  previewActive: boolean;
  previewLoading: boolean;
  onPreview(voiceId: string): void | Promise<void>;
}) {
  const fingerprint = narrationVoiceFingerprint(voice.id);
  const unassignedHintId = `voice-unassigned-${fingerprint.id}`;
  return (
    <article
      className="narration-voice-card"
      data-selected={selected ? "true" : "false"}
      data-voice-fingerprint={fingerprint.id}
    >
      <button
        className="narration-voice-choice"
        type="button"
        aria-pressed={selected}
        aria-label={formatCopy(
          selected
            ? "voice.catalog.selectedLabel"
            : "voice.catalog.selectLabel",
          { name: voice.name },
        )}
        aria-describedby={voice.gender === null ? unassignedHintId : undefined}
        disabled={disabled || voice.gender === null}
        onClick={() => onSelect(voice)}
      >
        <VoiceFingerprint
          bars={fingerprint.bars}
          label={formatCopy("voice.catalog.fingerprintLabel", {
            name: voice.name,
          })}
        />
        <span className="narration-voice-identity">
          <strong>{voice.name}</strong>
          <span>
            {text(
              voice.origin === "cloned"
                ? "voice.catalog.origin.cloned"
                : "voice.catalog.origin.system",
            )}
          </span>
        </span>
        <span className="narration-voice-selected">
          {text(
            selected ? "voice.catalog.selected" : "voice.catalog.select",
          )}
        </span>
      </button>
      {voice.gender === null ? (
        <div className="narration-voice-assignment" id={unassignedHintId}>
          <span>{text("voice.catalog.unassignedHint")}</span>
          <span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => void onAssignGender(voice.id, "male")}
            >
              {text("voice.catalog.assignMale")}
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => void onAssignGender(voice.id, "female")}
            >
              {text("voice.catalog.assignFemale")}
            </button>
          </span>
        </div>
      ) : null}
      <div className="narration-voice-preview">
        <button
          type="button"
          aria-label={formatCopy("voice.catalog.previewLabel", {
            name: voice.name,
          })}
          aria-pressed={previewActive}
          disabled={disabled || previewLoading}
          onClick={() => void onPreview(voice.id)}
        >
          <span aria-hidden="true">
            {previewLoading ? "···" : previewActive ? "■" : "▶"}
          </span>
          {text(
            previewLoading
              ? "voice.catalog.previewLoading"
              : previewActive
                ? "voice.catalog.previewStop"
                : "voice.catalog.preview",
          )}
        </button>
        {previewActive && previewUrl !== null ? (
          <audio
            aria-label={formatCopy("voice.catalog.playingLabel", {
              name: voice.name,
            })}
            src={previewUrl}
            controls
            autoPlay
            preload="metadata"
          />
        ) : null}
      </div>
    </article>
  );
}

function VoiceFingerprint({
  bars,
  label,
}: {
  bars: readonly number[];
  label: string;
}) {
  return (
    <svg
      className="narration-voice-fingerprint"
      viewBox="0 0 44 32"
      role="img"
      aria-label={label}
    >
      {bars.map((height, index) => (
        <rect
          key={index}
          x={4 + index * 7}
          y={(32 - height) / 2}
          width="4"
          height={height}
          rx="2"
        />
      ))}
    </svg>
  );
}

export function narrationVoiceFingerprint(voiceId: string): {
  id: string;
  bars: readonly number[];
} {
  let hash = 2_166_136_261;
  for (let index = 0; index < voiceId.length; index += 1) {
    hash = Math.imul(hash ^ voiceId.charCodeAt(index), 16_777_619) >>> 0;
  }
  return {
    id: hash.toString(16).padStart(8, "0"),
    bars: Array.from({ length: 6 }, (_, index) => {
      const shift = (index * 5) % 27;
      return 8 + ((hash >>> shift) & 15);
    }),
  };
}

export async function runWithNarrationMasterGuard(
  hasLockedMaster: boolean,
  intent: NarrationMasterInvalidationIntent,
  confirmInvalidation: (
    intent: NarrationMasterInvalidationIntent,
  ) => boolean | Promise<boolean>,
  action: (options: NarrationCommandOptions) => void | Promise<void>,
): Promise<boolean> {
  if (!hasLockedMaster) {
    await action({ confirmLockedMasterInvalidation: false });
    return true;
  }
  if (!(await confirmInvalidation(intent))) {
    return false;
  }
  await action({ confirmLockedMasterInvalidation: true });
  return true;
}

export async function runWithUncertainNarrationSubmissionGuard(
  generationId: string,
  confirm: (generationId: string) => boolean | Promise<boolean>,
  action: (generationId: string) => void | Promise<void>,
): Promise<boolean> {
  if (!(await confirm(generationId))) {
    return false;
  }
  await action(generationId);
  return true;
}

export function formatNarrationDuration(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.round(totalSeconds));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return formatCopy("voice.duration.minutesSeconds", {
    minutes: String(minutes),
    seconds: String(seconds).padStart(2, "0"),
  });
}

export function NarrationWorkspace({
  snapshot,
  settings,
  sourceOptions = [],
  selectedSourceId = null,
  scriptAnalysisCurrent,
  voiceOptions = defaultNarrationVoiceOptions,
  voiceCatalogLoading = false,
  voiceCatalogProblemCode = null,
  onReloadVoiceCatalog = () => {},
  onAssignVoiceGender = () => false,
  voicePreviewUrl = null,
  voicePreviewVoiceId = null,
  voicePreviewLoadingId = null,
  voicePreviewProblemCode = null,
  onPreviewVoice = () => {},
  previewUrl = null,
  draftAudioUrl = null,
  draftSpeedRatio = 1,
  retimingDraft = false,
  pronunciationDictionaryDirty = false,
  savingPronunciationDictionary = false,
  problemCode = null,
  disabled = false,
  recoveryOnly = false,
  onChangeSettings,
  onSelectSource = () => {},
  onOpenScript = () => {},
  onOpenSettings = () => {},
  onSavePronunciationDictionary = () => {},
  onPreview,
  onChangeDraftSpeedRatio = () => {},
  onRetimeDraft = () => {},
  onReload = () => {},
  onGenerate,
  onCancel,
  onRetry,
  onLock,
  onConfirmLockedMasterInvalidation,
  onConfirmUncertainSubmission,
}: NarrationWorkspaceProps) {
  const status = snapshot?.status ?? "not_ready";
  const draftSettingsChanged =
    status === "ready_to_lock" &&
    snapshot !== null &&
    !settingsMatchNarrationSnapshot(settings, snapshot);
  const presentedStatus: NarrationWorkspaceStatus = draftSettingsChanged
    ? "stale"
    : status;
  const isRunning = runningStatuses.has(status);
  const previewRunning = snapshot?.preview.status === "generating";
  const hasLockedMaster =
    snapshot?.master !== null && snapshot?.master !== undefined;
  const activeProblem = resolveNarrationProblem(problemCode, snapshot?.problem);
  const submissionUncertain =
    activeProblem?.code === "narration.submission_uncertain";
  const uncertainGenerationId = submissionUncertain
    ? snapshot?.generationId
    : undefined;
  const analysisRequired = !scriptAnalysisCurrent;
  const showAnalysisRequiredGuidance = analysisRequired;
  const problemPresentation: NarrationProblemPresentation | null =
    showAnalysisRequiredGuidance
      ? {
          title: "voice.problem.analysisRequired.title",
          body: "voice.problem.analysisRequired.body",
          action: "open_script",
        }
      : activeProblem === null
        ? null
        : narrationProblemPresentation(
            activeProblem.code,
            activeProblem.retryable,
            snapshot === null,
          );
  const previewProblemPresentation =
    snapshot?.preview.status === "failed"
      ? narrationPreviewProblemPresentation(snapshot.preview.problem?.code)
      : null;
  const interactionDisabled = disabled || recoveryOnly;
  const controlsDisabled =
    interactionDisabled ||
    isRunning ||
    previewRunning ||
    retimingDraft ||
    savingPronunciationDictionary;
  const pronunciationDictionary = settings.pronunciationDictionary ?? [];
  const pronunciationDictionaryValid = isPronunciationDictionaryValid(
    pronunciationDictionary,
  );
  const preTaskConfigurationCorrectionChanged =
    snapshot?.preTaskConfigurationCorrectionAllowed === true &&
    !settingsMatchNarrationSnapshot(settings, snapshot);
  const preTaskResubmissionAvailable =
    snapshot?.preTaskResubmissionAllowed === true ||
    preTaskConfigurationCorrectionChanged;
  const existingDownloadRetryAvailable =
    snapshot?.existingDownloadRetryAllowed === true;
  const canSynthesize =
    snapshot !== null &&
    status !== "not_ready" &&
    !analysisRequired &&
    pronunciationDictionaryValid;
  const timingReview = narrationTimingReviewFor(snapshot);
  const presentedStatusCopy = submissionUncertain
    ? "voice.status.submissionUncertain"
    : statusCopy[presentedStatus];
  const appliedDraftSpeedRatio = snapshot?.draftReview?.speedRatio ?? 1;
  const draftSpeedChanged =
    Math.abs(draftSpeedRatio - appliedDraftSpeedRatio) >= 0.001;

  const requestSettingsChange = (
    nextSettings: NarrationWorkspaceSettings,
  ): void => {
    void runWithNarrationMasterGuard(
      hasLockedMaster,
      "settings",
      onConfirmLockedMasterInvalidation,
      (options) => onChangeSettings(nextSettings, options),
    );
  };
  const requestGenerate = (): void => {
    void runWithNarrationMasterGuard(
      hasLockedMaster,
      "generate",
      onConfirmLockedMasterInvalidation,
      onGenerate,
    );
  };
  const requestRetry = (): void => {
    void runWithNarrationMasterGuard(
      hasLockedMaster,
      "retry",
      onConfirmLockedMasterInvalidation,
      onRetry,
    );
  };
  const requestUncertainRetry = (): void => {
    if (uncertainGenerationId === undefined) {
      return;
    }
    void runWithUncertainNarrationSubmissionGuard(
      uncertainGenerationId,
      onConfirmUncertainSubmission,
      async (confirmedGenerationId) => {
        await runWithNarrationMasterGuard(
          hasLockedMaster,
          "retry",
          onConfirmLockedMasterInvalidation,
          (options) =>
            onRetry({
              ...options,
              confirmedUncertainGenerationId: confirmedGenerationId,
            }),
        );
      },
    );
  };
  const runProblemRecovery = (action: NarrationRecoveryAction): void => {
    if (action === "reload") {
      onReload();
    } else if (action === "retime") {
      onRetimeDraft();
    } else if (action === "retry") {
      requestRetry();
    } else if (action === "preview") {
      onPreview();
    } else if (action === "open_script") {
      onOpenScript();
    } else if (action === "open_settings") {
      onOpenSettings();
    }
  };
  const updatePause = (
    key: keyof NarrationPausesSeconds,
    value: number,
  ): void => {
    if (!Number.isFinite(value)) {
      return;
    }
    requestSettingsChange({
      ...settings,
      pausesSeconds: { ...settings.pausesSeconds, [key]: value },
    });
  };
  const updatePronunciationEntry = (
    index: number,
    key: keyof NarrationPronunciationEntry,
    value: string,
  ): void => {
    const maximumLength =
      key === "term"
        ? MAX_PRONUNCIATION_TERM_LENGTH
        : MAX_PRONUNCIATION_VALUE_LENGTH;
    requestSettingsChange({
      ...settings,
      pronunciationDictionary: pronunciationDictionary.map((entry, position) =>
        position === index
          ? { ...entry, [key]: value.slice(0, maximumLength) }
          : entry,
      ),
    });
  };
  const addPronunciationEntry = (): void => {
    if (pronunciationDictionary.length >= MAX_PRONUNCIATION_ENTRIES) {
      return;
    }
    requestSettingsChange({
      ...settings,
      pronunciationDictionary: [
        ...pronunciationDictionary,
        { term: "", pronunciation: "" },
      ],
    });
  };
  const removePronunciationEntry = (index: number): void => {
    requestSettingsChange({
      ...settings,
      pronunciationDictionary: pronunciationDictionary.filter(
        (_entry, position) => position !== index,
      ),
    });
  };

  return (
    <section
      className="narration-workspace"
      role="region"
      aria-label={text("voice.workspace")}
      aria-busy={isRunning || previewRunning || savingPronunciationDictionary}
    >
      <header className="narration-workspace-header">
        <div>
          <p className="eyebrow">{text("voice.master.eyebrow")}</p>
          <h2>{text("voice.title")}</h2>
          <p>{text("voice.description")}</p>
        </div>
        <div className="narration-header-controls">
          {sourceOptions.length === 0 ? null : (
            <label className="narration-source-selector">
              <span>{text("voice.source")}</span>
              <select
                aria-label={text("voice.source")}
                value={selectedSourceId ?? ""}
                disabled={interactionDisabled || isRunning}
                onChange={(event) => onSelectSource(event.currentTarget.value)}
              >
                {sourceOptions.map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div
            className="narration-status"
            data-status={presentedStatus}
            role="status"
            aria-live="polite"
          >
            <span aria-hidden="true" />
            {text(presentedStatusCopy)}
          </div>
        </div>
      </header>

      <div className="narration-workspace-grid">
        <section
          className="narration-settings-panel"
          aria-labelledby="narration-settings-title"
        >
          <header>
            <h3 id="narration-settings-title">{text("voice.settings")}</h3>
            <span>{text("voice.settings.hint")}</span>
          </header>

          <div className="narration-setting-stack">
            <VoiceCatalog
              voices={voiceOptions}
              selectedVoiceId={settings.voiceId}
              disabled={controlsDisabled}
              loading={voiceCatalogLoading}
              problemCode={voiceCatalogProblemCode}
              onReload={onReloadVoiceCatalog}
              onSelect={(voice) => {
                if (voice.gender === null) {
                  return;
                }
                requestSettingsChange({
                  ...settings,
                  voiceId: voice.id,
                  voiceGender: voice.gender,
                });
              }}
              onAssignGender={async (voiceId, gender) => {
                const assigned = await onAssignVoiceGender(voiceId, gender);
                if (!assigned) {
                  return;
                }
                requestSettingsChange({
                  ...settings,
                  voiceId,
                  voiceGender: gender,
                });
              }}
              previewUrl={voicePreviewUrl}
              previewVoiceId={voicePreviewVoiceId}
              previewLoadingId={voicePreviewLoadingId}
              previewProblemCode={voicePreviewProblemCode}
              onPreview={onPreviewVoice}
            />

            <label className="narration-field">
              <span>{text("voice.rate")}</span>
              <span className="narration-number-control">
                <input
                  type="number"
                  min={300}
                  max={500}
                  step={1}
                  inputMode="numeric"
                  value={settings.preferredCharactersPerMinute}
                  disabled={controlsDisabled}
                  onChange={(event) => {
                    const value = event.currentTarget.valueAsNumber;
                    if (
                      !Number.isSafeInteger(value) ||
                      value < 300 ||
                      value > 500
                    ) {
                      return;
                    }
                    requestSettingsChange({
                      ...settings,
                      preferredCharactersPerMinute: value,
                    });
                  }}
                />
                <span>{text("voice.rate.unit")}</span>
              </span>
            </label>

            <fieldset className="narration-pauses">
              <legend>{text("voice.pauses")}</legend>
              <div>
                <PauseField
                  label={text("voice.pause.intraSentence")}
                  value={settings.pausesSeconds.intraSentence}
                  max={3}
                  disabled={controlsDisabled}
                  onChange={(value) => updatePause("intraSentence", value)}
                />
                <PauseField
                  label={text("voice.pause.interSentence")}
                  value={settings.pausesSeconds.interSentence}
                  max={3}
                  disabled={controlsDisabled}
                  onChange={(value) => updatePause("interSentence", value)}
                />
                <PauseField
                  label={text("voice.pause.paragraph")}
                  value={settings.pausesSeconds.paragraph}
                  max={5}
                  disabled={controlsDisabled}
                  onChange={(value) => updatePause("paragraph", value)}
                />
              </div>
            </fieldset>

            <details
              className="narration-pronunciation"
              open={pronunciationDictionary.length > 0}
            >
              <summary>
                <span>{text("voice.pronunciation.title")}</span>
                <small>
                  {formatCopy("voice.pronunciation.count", {
                    count: String(pronunciationDictionary.length),
                  })}
                </small>
              </summary>
              <div className="narration-pronunciation-content">
                <p>{text("voice.pronunciation.hint")}</p>
                <p>{text("voice.pronunciation.persistHint")}</p>
                {pronunciationDictionary.length === 0 ? (
                  <p className="narration-pronunciation-empty">
                    {text("voice.pronunciation.empty")}
                  </p>
                ) : (
                  <div className="narration-pronunciation-list">
                    {pronunciationDictionary.map((entry, index) => (
                      <div
                        className="narration-pronunciation-entry"
                        key={index}
                      >
                        <label>
                          <span>{text("voice.pronunciation.term")}</span>
                          <input
                            type="text"
                            value={entry.term}
                            maxLength={MAX_PRONUNCIATION_TERM_LENGTH}
                            placeholder={text(
                              "voice.pronunciation.termPlaceholder",
                            )}
                            disabled={controlsDisabled}
                            onChange={(event) =>
                              updatePronunciationEntry(
                                index,
                                "term",
                                event.currentTarget.value,
                              )
                            }
                          />
                        </label>
                        <label>
                          <span>{text("voice.pronunciation.value")}</span>
                          <input
                            type="text"
                            value={entry.pronunciation}
                            maxLength={MAX_PRONUNCIATION_VALUE_LENGTH}
                            placeholder={text(
                              "voice.pronunciation.valuePlaceholder",
                            )}
                            disabled={controlsDisabled}
                            onChange={(event) =>
                              updatePronunciationEntry(
                                index,
                                "pronunciation",
                                event.currentTarget.value,
                              )
                            }
                          />
                        </label>
                        <button
                          className="button button-secondary"
                          type="button"
                          disabled={controlsDisabled}
                          aria-label={formatCopy(
                            "voice.pronunciation.removeLabel",
                            {
                              term:
                                entry.term ||
                                text("voice.pronunciation.unnamed"),
                            },
                          )}
                          onClick={() => removePronunciationEntry(index)}
                        >
                          {text("voice.pronunciation.remove")}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {!pronunciationDictionaryValid ? (
                  <p className="narration-pronunciation-problem" role="alert">
                    {text("voice.pronunciation.invalid")}
                  </p>
                ) : pronunciationDictionary.length >=
                  MAX_PRONUNCIATION_ENTRIES ? (
                  <p className="narration-pronunciation-limit" role="status">
                    {text("voice.pronunciation.limit")}
                  </p>
                ) : null}
                <div className="narration-pronunciation-actions">
                  <button
                    className="button button-secondary narration-pronunciation-add"
                    type="button"
                    disabled={
                      controlsDisabled ||
                      pronunciationDictionary.length >=
                        MAX_PRONUNCIATION_ENTRIES
                    }
                    onClick={addPronunciationEntry}
                  >
                    {text("voice.pronunciation.add")}
                  </button>
                  <button
                    className="button button-secondary narration-pronunciation-save"
                    type="button"
                    disabled={
                      controlsDisabled ||
                      !pronunciationDictionaryDirty ||
                      !pronunciationDictionaryValid
                    }
                    onClick={onSavePronunciationDictionary}
                  >
                    {text(
                      savingPronunciationDictionary
                        ? "voice.pronunciation.saving"
                        : "voice.pronunciation.save",
                    )}
                  </button>
                </div>
              </div>
            </details>
          </div>
        </section>

        <section
          className="narration-master-panel"
          aria-labelledby="narration-master-title"
        >
          <header>
            <div>
              <p className="eyebrow">{text("voice.timing.eyebrow")}</p>
              <h3 id="narration-master-title">{text("voice.timing")}</h3>
            </div>
            {snapshot === null ? null : (
              <span className="narration-duration">
                {formatCopy(
                  timingReview === null
                    ? "voice.estimatedDuration"
                    : "voice.actualDuration",
                  {
                    duration:
                      timingReview === null
                        ? formatNarrationDuration(
                            snapshot.estimatedDurationSeconds,
                          )
                        : formatActualNarrationDuration(
                            timingReview.durationFrames / timingReview.fps,
                          ),
                  },
                )}
              </span>
            )}
          </header>

          <NarrationTimingView review={timingReview} />

          {(snapshot?.status === "ready_to_lock" &&
            snapshot.draftReview !== null) ||
          (snapshot?.status === "locked" && snapshot.master !== null) ? (
            draftAudioUrl === null ? (
              <p className="narration-draft-audio-state" role="status">
                {text("voice.draft.loading")}
              </p>
            ) : (
              <audio
                className="narration-draft-player"
                controls
                preload="metadata"
                src={draftAudioUrl}
                aria-label={text("voice.draft.player")}
                onLoadStart={(event) =>
                  syncNarrationPlaybackHighlight(event.currentTarget, false)
                }
                onPlay={(event) =>
                  syncNarrationPlaybackHighlight(event.currentTarget, true)
                }
                onPause={(event) =>
                  syncNarrationPlaybackHighlight(event.currentTarget, false)
                }
                onEnded={(event) =>
                  syncNarrationPlaybackHighlight(event.currentTarget, false)
                }
                onTimeUpdate={(event) =>
                  syncNarrationPlaybackHighlight(event.currentTarget, true)
                }
              />
            )
          ) : null}

          {snapshot?.status === "ready_to_lock" &&
          snapshot.draftReview !== null ? (
            <section
              className="narration-draft-speed"
              aria-labelledby="narration-draft-speed-title"
              aria-busy={retimingDraft}
            >
              <header>
                <div>
                  <h4 id="narration-draft-speed-title">
                    {text("voice.draftSpeed.title")}
                  </h4>
                  <p>{text("voice.draftSpeed.hint")}</p>
                </div>
                <output aria-live="polite">
                  {formatCopy("voice.draftSpeed.percent", {
                    percent: String(Math.round(draftSpeedRatio * 100)),
                  })}
                </output>
              </header>
              <input
                type="range"
                min={0.75}
                max={1.25}
                step={0.05}
                value={draftSpeedRatio}
                aria-label={text("voice.draftSpeed.label")}
                disabled={interactionDisabled || retimingDraft}
                onChange={(event) =>
                  onChangeDraftSpeedRatio(event.currentTarget.valueAsNumber)
                }
              />
              <div className="narration-draft-speed-scale" aria-hidden="true">
                <span>75%</span>
                <span>100%</span>
                <span>125%</span>
              </div>
              <button
                className="button button-secondary"
                type="button"
                disabled={
                  interactionDisabled || retimingDraft || !draftSpeedChanged
                }
                onClick={onRetimeDraft}
              >
                {text(
                  retimingDraft
                    ? "voice.draftSpeed.applying"
                    : "voice.draftSpeed.apply",
                )}
              </button>
            </section>
          ) : null}

          {snapshot?.usedFallback === true ? (
            <div className="narration-rate-notice" role="note">
              <strong>{text("voice.fallbackRate")}</strong>
              <span>
                {formatCopy("voice.currentRate", {
                  cpm: String(snapshot.settings.charactersPerMinute),
                })}
              </span>
            </div>
          ) : snapshot === null ? null : (
            <p className="narration-current-rate">
              {formatCopy("voice.currentRate", {
                cpm: String(snapshot.settings.charactersPerMinute),
              })}
            </p>
          )}

          {snapshot?.manualPaddingGap === null ||
          snapshot?.manualPaddingGap === undefined ? null : (
            <aside
              className="narration-padding-gap"
              aria-label={text("voice.manualPadding.label")}
              data-blocks-production="false"
            >
              <span>{text("voice.manualPadding.label")}</span>
              <strong>
                {formatCopy("voice.manualPadding", {
                  seconds: formatSeconds(
                    snapshot.manualPaddingGap.durationSeconds,
                  ),
                })}
              </strong>
              <small>{text("voice.manualPadding.nonBlocking")}</small>
            </aside>
          )}

          {hasLockedMaster ? (
            <p className="narration-locked-hint" role="note">
              {text("voice.lockedChangeHint")}
            </p>
          ) : null}

          {draftSettingsChanged ? (
            <p className="narration-draft-update" role="status">
              {text("voice.status.draftNeedsUpdate")}
            </p>
          ) : null}

          {problemPresentation === null ? null : (
            <div className="problem-alert narration-problem" role="alert">
              <h3>{text(problemPresentation.title)}</h3>
              <span>{text(problemPresentation.body)}</span>
              {problemPresentation.action === null ||
              ((status === "failed" || status === "cancelled") &&
                problemPresentation.action === "retry") ? null : (
                <button
                  className="button button-secondary problem-action"
                  type="button"
                  disabled={disabled}
                  onClick={() => runProblemRecovery(problemPresentation.action)}
                >
                  {text(
                    problemPresentation.action === "reload"
                      ? "action.reload"
                      : problemPresentation.action === "retime"
                        ? "action.reapply"
                        : problemPresentation.action === "open_script"
                          ? "action.openScript"
                          : problemPresentation.action === "open_settings"
                            ? "action.openSettings"
                            : "action.tryAgain",
                  )}
                </button>
              )}
            </div>
          )}

          {snapshot?.preview.status === "generating" ? (
            <div
              className="narration-progress"
              role="progressbar"
              aria-label={text("voice.preview.progress")}
              aria-valuetext={text("voice.preview.generating")}
            >
              <span />
              <p>{text("voice.preview.generating")}</p>
            </div>
          ) : null}

          {snapshot?.preview.status === "failed" ? (
            <div className="narration-preview-state" role="alert">
              <strong>
                {text(
                  previewProblemPresentation?.title ??
                    "voice.problem.preview.title",
                )}
              </strong>
              <span>
                {text(
                  previewProblemPresentation?.body ?? "voice.preview.failed",
                )}
              </span>
            </div>
          ) : snapshot?.preview.status === "ready" ? (
            <p className="narration-preview-state" role="status">
              {text("voice.preview.ready")}
            </p>
          ) : null}

          {snapshot?.preview.status === "ready" && previewUrl !== null ? (
            <audio
              className="narration-preview-player"
              controls
              preload="metadata"
              src={previewUrl}
              aria-label={text("voice.preview.player")}
            />
          ) : null}

          <footer
            className="narration-actions"
            aria-label={text("voice.actions")}
          >
            <button
              className="button button-secondary"
              type="button"
              disabled={
                interactionDisabled ||
                isRunning ||
                previewRunning ||
                savingPronunciationDictionary ||
                !canSynthesize
              }
              onClick={onPreview}
            >
              {text(
                snapshot?.preview.status === "failed"
                  ? "action.tryAgain"
                  : "action.generatePreviewVoice",
              )}
            </button>

            {isRunning || previewRunning ? (
              <button
                className="button button-secondary"
                type="button"
                disabled={interactionDisabled}
                onClick={onCancel}
              >
                {text("action.cancel")}
              </button>
            ) : submissionUncertain ? (
              uncertainGenerationId === undefined ? null : (
                <button
                  className="button button-primary"
                  type="button"
                  disabled={interactionDisabled || analysisRequired}
                  onClick={requestUncertainRetry}
                >
                  {text("voice.submissionUncertain.confirmRetry")}
                </button>
              )
            ) : status === "failed" || status === "cancelled" ? (
              existingDownloadRetryAvailable ? (
                <button
                  className="button button-primary"
                  type="button"
                  disabled={interactionDisabled || analysisRequired}
                  onClick={requestRetry}
                >
                  {text("voice.output.retryDownload")}
                </button>
              ) : preTaskResubmissionAvailable ? (
                <button
                  className="button button-primary"
                  type="button"
                  disabled={interactionDisabled || analysisRequired}
                  onClick={requestRetry}
                >
                  {text("voice.credentials.confirmRetry")}
                </button>
              ) : activeProblem?.retryable === false ? null : (
                <button
                  className="button button-primary"
                  type="button"
                  disabled={interactionDisabled || analysisRequired}
                  onClick={requestRetry}
                >
                  {text("action.tryAgain")}
                </button>
              )
            ) : status === "ready_to_lock" &&
              snapshot !== null &&
              !draftSettingsChanged ? (
              <button
                className="button button-primary"
                type="button"
                disabled={
                  interactionDisabled ||
                  retimingDraft ||
                  snapshot.draftReview === null ||
                  draftAudioUrl === null
                }
                onClick={onLock}
              >
                {text("action.lockVoice")}
              </button>
            ) : (
              <button
                className="button button-primary"
                type="button"
                disabled={
                  interactionDisabled ||
                  previewRunning ||
                  savingPronunciationDictionary ||
                  !canSynthesize
                }
                onClick={requestGenerate}
              >
                {text("action.generateVoice")}
              </button>
            )}
          </footer>
        </section>
      </div>
    </section>
  );
}

interface PauseFieldProps {
  label: string;
  value: number;
  max: number;
  disabled: boolean;
  onChange: (value: number) => void;
}

function PauseField({
  label,
  value,
  max,
  disabled,
  onChange,
}: PauseFieldProps) {
  return (
    <label className="narration-pause-field">
      <span>{label}</span>
      <span className="narration-number-control">
        <input
          type="number"
          min={0}
          max={max}
          step={0.1}
          inputMode="decimal"
          value={value}
          disabled={disabled}
          onChange={(event) => {
            const nextValue = event.currentTarget.valueAsNumber;
            if (
              !Number.isFinite(nextValue) ||
              nextValue < 0 ||
              nextValue > max
            ) {
              return;
            }
            onChange(nextValue);
          }}
        />
        <span>{text("voice.seconds.unit")}</span>
      </span>
    </label>
  );
}

interface NarrationTimingReview {
  durationFrames: number;
  fps: 30;
  segments: readonly NarrationMasterDocument["timestamps"]["segments"][number][];
}

function NarrationTimingView({
  review,
}: {
  review: NarrationTimingReview | null;
}) {
  if (review === null || review.segments.length === 0) {
    return (
      <div className="narration-timing-placeholder" role="note">
        <span aria-hidden="true" />
        <p>{text("voice.timing.placeholder")}</p>
      </div>
    );
  }

  return (
    <div className="narration-timing">
      <ol
        className="narration-timing-list"
        aria-label={text("voice.timing.sentences")}
        data-fps={review.fps}
      >
        {review.segments.map((segment) => (
          <li
            key={segment.id}
            data-end-frame={segment.endFrame}
            data-segment-id={segment.id}
            data-start-frame={segment.startFrame}
          >
            <span>{segment.text}</span>
            <time>
              {formatCopy("voice.timing.range", {
                start: formatNarrationTimestamp(
                  segment.startFrame / review.fps,
                ),
                end: formatNarrationTimestamp(segment.endFrame / review.fps),
              })}
            </time>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function activeNarrationSegmentIdFor(
  segments: readonly {
    id: string;
    startFrame: number;
    endFrame: number;
  }[],
  fps: number,
  currentTimeSeconds: number,
  isPlaying: boolean,
): string | null {
  if (
    !isPlaying ||
    !Number.isFinite(currentTimeSeconds) ||
    !Number.isFinite(fps) ||
    fps <= 0
  ) {
    return null;
  }
  const currentFrame = currentTimeSeconds * fps;
  return (
    segments.find(
      (segment) =>
        currentFrame >= segment.startFrame && currentFrame < segment.endFrame,
    )?.id ?? null
  );
}

function syncNarrationPlaybackHighlight(
  audio: HTMLAudioElement,
  isPlaying: boolean,
): void {
  const panel = audio.closest<HTMLElement>(".narration-master-panel");
  const list = panel?.querySelector<HTMLOListElement>(".narration-timing-list");
  if (list === null || list === undefined) {
    return;
  }

  const fps = Number(list.dataset.fps);
  const items = Array.from(
    list.querySelectorAll<HTMLLIElement>("li[data-segment-id]"),
  );
  const segments = items.flatMap((item) => {
    const id = item.dataset.segmentId;
    const startFrame = Number(item.dataset.startFrame);
    const endFrame = Number(item.dataset.endFrame);
    return id === undefined ||
      !Number.isFinite(startFrame) ||
      !Number.isFinite(endFrame)
      ? []
      : [{ id, startFrame, endFrame }];
  });
  const activeId = activeNarrationSegmentIdFor(
    segments,
    fps,
    audio.currentTime,
    isPlaying,
  );

  for (const item of items) {
    const isActive = item.dataset.segmentId === activeId;
    item.classList.toggle("is-active", isActive);
    if (isActive) {
      item.setAttribute("aria-current", "time");
      item.dataset.active = "true";
    } else {
      item.removeAttribute("aria-current");
      delete item.dataset.active;
    }
  }
}

function narrationTimingReviewFor(
  snapshot: NarrationWorkspaceSnapshot | null,
): NarrationTimingReview | null {
  if (snapshot?.status === "locked" && snapshot.master !== null) {
    return {
      durationFrames: snapshot.master.durationFrames,
      fps: snapshot.master.fps,
      segments: snapshot.master.timestamps.segments,
    };
  }
  const draft: NarrationDraftReviewProjection | null =
    snapshot?.status === "ready_to_lock"
      ? (snapshot.draftReview ?? null)
      : null;
  return draft === null
    ? null
    : {
        durationFrames: draft.durationFrames,
        fps: 30,
        segments: draft.timingSegments,
      };
}

function formatSeconds(seconds: number): string {
  return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1);
}

function formatActualNarrationDuration(totalSeconds: number): string {
  const safeTenths = Math.max(0, Math.round(totalSeconds * 10));
  const minutes = Math.floor(safeTenths / 600);
  const remainingTenths = safeTenths % 600;
  const wholeSeconds = Math.floor(remainingTenths / 10);
  const tenth = remainingTenths % 10;
  const seconds =
    tenth === 0
      ? String(wholeSeconds).padStart(2, "0")
      : `${wholeSeconds}.${tenth}`.padStart(4, "0");
  return formatCopy("voice.duration.minutesSeconds", {
    minutes: String(minutes),
    seconds,
  });
}

function formatNarrationTimestamp(totalSeconds: number): string {
  const safeSeconds = Math.max(0, totalSeconds);
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = (safeSeconds % 60).toFixed(1).padStart(4, "0");
  return `${minutes}:${seconds}`;
}

function timingPercentage(frames: number, durationFrames: number): number {
  if (durationFrames <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(0, (frames / durationFrames) * 100));
}

function resolveNarrationProblem(
  problemCode: string | null,
  snapshotProblem: { code: string; retryable: boolean } | null | undefined,
): { code: string; retryable: boolean } | null {
  if (
    snapshotProblem?.code === "narration.checkpoint_invalid" ||
    snapshotProblem?.code === "narration.submission_uncertain"
  ) {
    return snapshotProblem;
  }
  if (problemCode === null) {
    return snapshotProblem ?? null;
  }
  return {
    code: problemCode,
    retryable:
      snapshotProblem?.code === problemCode ? snapshotProblem.retryable : true,
  };
}

function narrationProblemPresentation(
  code: string,
  retryable: boolean,
  snapshotUnavailable: boolean,
): NarrationProblemPresentation {
  if (code === "narration.submission_uncertain") {
    return {
      title: "voice.problem.submissionUncertain.title",
      body: "voice.problem.submissionUncertain.body",
      action: null,
    };
  }
  if (snapshotUnavailable || code === "source.narration_failed") {
    return {
      title: "voice.problem.state.title",
      body: "voice.problem.state.body",
      action: retryable ? "reload" : null,
    };
  }
  if (code === "narration.lock_failed") {
    return {
      title: "voice.problem.lock.title",
      body: "voice.problem.lock.body",
      action: retryable ? "reload" : null,
    };
  }
  if (code === "narration.invalidation_failed") {
    return {
      title: "voice.problem.invalidation.title",
      body: "voice.problem.invalidation.body",
      action: retryable ? "reload" : null,
    };
  }
  if (code === "narration.project_reload_required") {
    return {
      title: "voice.problem.projectReload.title",
      body: "voice.problem.projectReload.body",
      action: retryable ? "reload" : null,
    };
  }
  if (code === "narration.draft_unavailable") {
    return {
      title: "voice.problem.draftAudio.title",
      body: "voice.problem.draftAudio.body",
      action: retryable ? "reload" : null,
    };
  }
  if (code === "narration.retime_tools_missing") {
    return {
      title: "voice.problem.retimeTools.title",
      body: "voice.problem.retimeTools.body",
      action: "retime",
    };
  }
  if (
    code === "narration.retime_failed" ||
    code === "narration.retime_invalid"
  ) {
    return {
      title: "voice.problem.retime.title",
      body: "voice.problem.retime.body",
      action: "retime",
    };
  }
  if (code.startsWith("pronunciation_lexicon.")) {
    return {
      title: "voice.problem.lexiconSave.title",
      body: "voice.problem.lexiconSave.body",
      action: null,
    };
  }
  if (code === "narration.cancel_failed") {
    return {
      title: "voice.problem.cancel.title",
      body: "voice.problem.cancel.body",
      action: retryable ? "reload" : null,
    };
  }
  if (code === "narration.credentials_rejected") {
    return {
      title: "voice.problem.credentials.title",
      body: "voice.problem.credentials.body",
      action: "open_settings",
    };
  }
  if (code === "narration.credentials_unavailable") {
    return {
      title: "voice.problem.credentialsUnavailable.title",
      body: "voice.problem.credentialsUnavailable.body",
      action: "open_settings",
    };
  }
  if (code === "narration.configuration_unavailable") {
    return {
      title: "voice.problem.serviceConfiguration.title",
      body: "voice.problem.serviceConfiguration.body",
      action: "open_settings",
    };
  }
  if (code === "narration.provider_rejected") {
    return {
      title: "voice.problem.providerRejected.title",
      body: "voice.problem.providerRejected.body",
      action: retryable ? "retry" : null,
    };
  }
  if (
    code === "narration.settings_invalid" ||
    code === "narration.request_invalid" ||
    code === "narration.configuration_invalid"
  ) {
    return {
      title: "voice.problem.settings.title",
      body: "voice.problem.settings.body",
      action: null,
    };
  }
  if (
    code === "narration.provider_result_invalid" ||
    code === "narration.download_empty" ||
    code === "narration.download_too_large" ||
    code === "narration.artifact_invalid"
  ) {
    return {
      title: "voice.problem.output.title",
      body: "voice.problem.output.body",
      action: retryable ? "retry" : null,
    };
  }
  if (code === "narration.request_cancelled") {
    return {
      title: "voice.problem.cancelled.title",
      body: "voice.problem.cancelled.body",
      action: retryable ? "retry" : null,
    };
  }
  if (
    code === "narration.provider_unavailable" ||
    code === "narration.provider_task_expired" ||
    code === "narration.provider_task_failed" ||
    code === "narration.calibration_unavailable" ||
    code === "narration.interrupted_before_checkpoint"
  ) {
    return {
      title: "voice.problem.service.title",
      body: "voice.problem.service.body",
      action: retryable ? "retry" : null,
    };
  }
  if (code.startsWith("narration.preview")) {
    const preview = narrationPreviewProblemPresentation(code);
    return { ...preview, action: retryable ? "preview" : null };
  }
  return {
    title: "voice.problem.title",
    body: "voice.problem.body",
    action: retryable ? "retry" : null,
  };
}

function narrationPreviewProblemPresentation(
  code: string | undefined,
): Omit<NarrationProblemPresentation, "action"> {
  if (code === "narration.preview_timed_out") {
    return {
      title: "voice.problem.previewTimeout.title",
      body: "voice.problem.previewTimeout.body",
    };
  }
  if (code === "narration.preview_stale") {
    return {
      title: "voice.problem.previewStale.title",
      body: "voice.problem.previewStale.body",
    };
  }
  return {
    title: "voice.problem.preview.title",
    body: "voice.problem.preview.body",
  };
}

function settingsMatchNarrationSnapshot(
  local: NarrationWorkspaceSettings,
  snapshot: NarrationWorkspaceSnapshot,
): boolean {
  const generated = snapshot.settings;
  const rateMatches =
    local.preferredCharactersPerMinute ===
    generated.preferredCharactersPerMinute;
  return (
    local.voiceId === generated.voice.id &&
    local.voiceGender === generated.voice.gender &&
    rateMatches &&
    local.pausesSeconds.intraSentence ===
      generated.pausesSeconds.intraSentence &&
    local.pausesSeconds.interSentence ===
      generated.pausesSeconds.interSentence &&
    local.pausesSeconds.paragraph === generated.pausesSeconds.paragraph &&
    pronunciationDictionariesMatch(
      local.pronunciationDictionary ?? [],
      generated.pronunciationDictionary ?? [],
    )
  );
}

function pronunciationDictionariesMatch(
  local: readonly NarrationPronunciationEntry[],
  generated: readonly NarrationPronunciationEntry[],
): boolean {
  return (
    local.length === generated.length &&
    local.every(
      (entry, index) =>
        entry.term === generated[index]?.term &&
        entry.pronunciation === generated[index]?.pronunciation,
    )
  );
}

function isPronunciationDictionaryValid(
  entries: readonly NarrationPronunciationEntry[],
): boolean {
  if (entries.length > MAX_PRONUNCIATION_ENTRIES) {
    return false;
  }
  const terms = new Set<string>();
  for (const entry of entries) {
    const canonicalTerm = entry.term.normalize("NFC");
    if (
      !isPronunciationTextValid(entry.term, MAX_PRONUNCIATION_TERM_LENGTH) ||
      !isPronunciationTextValid(
        entry.pronunciation,
        MAX_PRONUNCIATION_VALUE_LENGTH,
      ) ||
      terms.has(canonicalTerm)
    ) {
      return false;
    }
    terms.add(canonicalTerm);
  }
  return true;
}

function isPronunciationTextValid(
  value: string,
  maximumLength: number,
): boolean {
  return (
    value.length > 0 &&
    value.length <= maximumLength &&
    value === value.trim() &&
    !value.includes("/") &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

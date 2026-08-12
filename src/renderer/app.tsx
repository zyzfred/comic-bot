import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";

import "@xterm/xterm/css/xterm.css";

import copy from "../../docs/copy.zh-CN.json";
import {
  DEFAULT_IMAGE_STYLE_PREFIX,
  IMAGE_STYLE_PREFIX_MAX_LENGTH,
  isImageStylePrefix,
} from "../shared/image-generation-style";
import type {
  AgentTerminalPublicEvent,
  AgentTerminalSessionProjection,
  StartAgentTerminalRequest,
} from "../shared/agent-terminal-contract";
import type { AgentProfile } from "../shared/agent-profile-contract";
import type {
  AgentSettingsSnapshot,
  CliInstallationProjection,
  UpdateAgentProfileRequest,
} from "../shared/agent-settings-contract";
import type {
  PrimaryAspectRatio,
  ProductionStageState,
  ProductionStageStates,
  ProjectSnapshot,
  ReadOnlyCompatibilityProjectSnapshot,
  WritableProjectSnapshot,
} from "../shared/production-contract";
import type { ProjectCatalogEntry } from "../shared/project-catalog-contract";
import type {
  ProjectSourcesSnapshot,
  SourceAnalysisSnapshot,
  SourceScriptProjection,
} from "../shared/script-analysis-contract";
import type { EpisodeStoryboardSnapshot } from "../shared/storyboard-api";
import type {
  DesktopResult,
  DesktopProductionEvent,
  RunSourceAnalysisRequest,
  ScriptAnalysisProgressPhase,
  StaticComicDesktopApi,
} from "../shared/desktop-api";
import type {
  CliCapability,
  ImageGenerationBrowserSession,
  NarrationServiceRegion,
  SecretStoreStatus,
} from "../shared/settings-contract";
import { evaluateProductionAgentAdmission } from "../shared/production-agent-admission";
import {
  isProjectCatalogProblemCode,
  problemCopyFor,
  type ProblemContext,
  type ProblemCopy,
} from "./problem-copy";
import {
  NarrationWorkspace,
  type NarrationMasterInvalidationIntent,
} from "./narration-workspace";
import {
  CharacterDesignInspector,
  CharacterDesignWorkspace,
} from "./character-design-workspace";
import { useCharacterDesignWorkspace } from "./character-design-workspace-controller";
import {
  CharacterLibraryInspector,
  CharacterLibraryWorkspace,
} from "./character-library-workspace";
import { useCharacterLibraryWorkspace } from "./character-library-workspace-controller";
import {
  EpisodeSubtitleInspector,
  EpisodeTimelineWorkspace,
} from "./episode-timeline-workspace";
import { useEpisodeTimelineWorkspace } from "./episode-timeline-workspace-controller";
import { RhythmInspector, RhythmWorkspace } from "./rhythm-workspace";
import { useRhythmWorkspace } from "./rhythm-workspace-controller";
import {
  StoryboardShotInspector,
  StoryboardWorkspace,
} from "./storyboard-workspace";
import { useStoryboardWorkspace } from "./storyboard-workspace-controller";
import {
  CandidateImagesFailureNoticeDialog,
  CandidateImagesInspector,
  CandidateImagesWorkspace,
} from "./candidate-images-workspace";
import { useCandidateImagesWorkspace } from "./candidate-images-workspace-controller";
import {
  useCandidateImagesFailureNoticeQueue,
  useCandidateImagesFailureProjection,
} from "./candidate-images-failure-notice-queue";
import { FinalWorkspace } from "./final-workspace";
import { ProjectLibrary } from "./project-library";
import {
  useFinalWorkspace,
  type FinalRenderSelectionAuthority,
} from "./final-workspace-controller";
import {
  canReuseNarrationInvalidationConfirmation,
  currentNarrationProjectRevision,
  runDesktopCommandWithNarrationConfirmation,
  useNarrationWorkspace,
} from "./narration-workspace-controller";
import { runSourceScriptImport } from "./script-workspace-controller";
import {
  cancelSourceAnalysisAndRefresh,
  refreshSourceAnalysisAfterRunFailure,
  runSourceAnalysisWithIntent,
} from "./script-analysis-control";

const stages = [
  "stage.script",
  "stage.voice",
  "stage.episodes",
  "stage.rhythm",
  "stage.characters",
  "stage.storyboard",
  "stage.images",
  "stage.final",
] as const;

const secretSlots = [
  {
    id: "secret_slot_minimax_api_key",
    label: "secret.minimax",
    configureTitle: "secret.configure.minimax.title",
    replaceTitle: "secret.replace.minimax.title",
  },
  {
    id: "secret_slot_codex_api_key",
    label: "secret.codex",
    configureTitle: "secret.configure.codex.title",
    replaceTitle: "secret.replace.codex.title",
  },
  {
    id: "secret_slot_kimi_api_key",
    label: "secret.kimi",
    configureTitle: "secret.configure.kimi.title",
    replaceTitle: "secret.replace.kimi.title",
  },
  {
    id: "secret_slot_custom_agent_token",
    label: "secret.custom",
    configureTitle: "secret.configure.custom.title",
    replaceTitle: "secret.replace.custom.title",
  },
] as const;

const narrationServiceRegionOptions: ReadonlyArray<{
  region: NarrationServiceRegion;
  label: CopyKey;
  hint: CopyKey;
}> = [
  {
    region: "china",
    label: "settings.narrationService.region.china",
    hint: "settings.narrationService.region.china.hint",
  },
  {
    region: "international",
    label: "settings.narrationService.region.international",
    hint: "settings.narrationService.region.international.hint",
  },
];

const cliKinds = [
  { kind: "codex", label: "cli.codex" },
  { kind: "kimi", label: "cli.kimi" },
] as const;

type CopyKey = keyof typeof copy;
type StageKey = (typeof stages)[number];
type StageState = ProductionStageState;
type SecretSlotDefinition = (typeof secretSlots)[number];
export type AppearanceTheme = "light" | "dark";

interface AppearanceThemeContextValue {
  theme: AppearanceTheme;
  toggleTheme: () => void;
}

const AppearanceThemeContext = createContext<AppearanceThemeContextValue>({
  theme: "light",
  toggleTheme: () => undefined,
});

export function nextAppearanceTheme(theme: AppearanceTheme): AppearanceTheme {
  return theme === "light" ? "dark" : "light";
}

function readInitialAppearanceTheme(): AppearanceTheme {
  if (typeof window === "undefined") {
    return "light";
  }
  try {
    return window.localStorage.getItem("static-comic-studio.theme") === "dark"
      ? "dark"
      : "light";
  } catch {
    return "light";
  }
}

function useAppearanceTheme(): AppearanceThemeContextValue {
  return useContext(AppearanceThemeContext);
}

export type SecretProblemContext = "load" | "put" | "remove";
export type SecretSlotState = "configured" | "notConfigured" | "unavailable";
export interface CliCapabilityPresentation {
  status: CliCapability["status"];
  statusCopy: CopyKey;
  detailCopy: CopyKey;
  version: string | null;
}

export interface ImageGenerationLoginPresentation {
  status: "unchecked" | ImageGenerationBrowserSession["status"];
  title: CopyKey;
  body: CopyKey;
}

export function imageGenerationLoginPresentation(
  session: ImageGenerationBrowserSession | null,
): ImageGenerationLoginPresentation {
  if (session === null) {
    return {
      status: "unchecked",
      title: "settings.imageGenerationLogin.status.unchecked",
      body: "settings.imageGenerationLogin.status.unchecked.hint",
    };
  }
  if (session.status === "login_required") {
    return {
      status: session.status,
      title: "settings.imageGenerationLogin.status.loginRequired",
      body: "settings.imageGenerationLogin.status.loginRequired.hint",
    };
  }
  if (session.status === "verification_required") {
    return {
      status: session.status,
      title: "settings.imageGenerationLogin.status.verificationRequired",
      body: "settings.imageGenerationLogin.status.verificationRequired.hint",
    };
  }
  return {
    status: session.status,
    title: "settings.imageGenerationLogin.status.ready",
    body: "settings.imageGenerationLogin.status.ready.hint",
  };
}

export type AgentTerminalProblemContext =
  "start" | "input" | "cancel" | "runtime";
export type AgentTerminalPhase =
  | "idle"
  | "starting"
  | "running"
  | "stopping"
  | "exited"
  | "cancelled"
  | "failed";
export interface AgentTerminalEventProjection {
  output: string;
  phase: AgentTerminalPhase;
  problem: {
    code: string;
    context: AgentTerminalProblemContext;
  } | null;
}
export interface AgentTerminalMetadataItem {
  label: CopyKey;
  value: string;
}

export interface AgentProfileFormValues {
  installationId: string;
  modelStrategy: "provider_default" | "pinned";
  pinnedModel: string;
  selectedSkillIds: string[];
}
export type AgentSettingsProblemContext = "load" | "save" | "custom";

export const defaultAgentTerminalStartRequest = {
  profileId: "agent_profile_script_editor",
  columns: 80,
  rows: 24,
} as const satisfies StartAgentTerminalRequest;

export function agentTerminalStartRequestForInstallation(
  installationId: string,
  columns: number = defaultAgentTerminalStartRequest.columns,
  rows: number = defaultAgentTerminalStartRequest.rows,
): StartAgentTerminalRequest {
  return {
    ...defaultAgentTerminalStartRequest,
    installationId,
    columns,
    rows,
  };
}

export const maximumAgentTerminalOutputCharacters = 65_536;

export function interactiveAgentInstallations(
  installations: readonly CliInstallationProjection[],
): CliInstallationProjection[] {
  return installations.filter((installation) =>
    installation.capabilities.includes("interactive"),
  );
}

export function agentConsoleInstallationStatusCopy(
  installation: CliInstallationProjection,
): CopyKey {
  return evaluateProductionAgentAdmission(installation).admitted
    ? "agent.console.productionReady"
    : "agent.console.consoleOnly";
}

export function agentConsoleInstallationInventoryCopy({
  loading,
  problemCode,
  installationCount,
}: {
  loading: boolean;
  problemCode: string | null;
  installationCount: number;
}): CopyKey | null {
  if (installationCount > 0) {
    return null;
  }
  if (loading) {
    return "agent.console.cliLoading";
  }
  return problemCode === null
    ? "agent.console.cliEmpty"
    : "agent.console.cliReadFailed";
}

export function agentConsoleInstallationRefreshKey({
  open,
  phase,
  installationRevision,
  retryRevision,
}: {
  open: boolean;
  phase: AgentTerminalPhase;
  installationRevision: number;
  retryRevision: number;
}): string | null {
  if (
    !open ||
    phase === "starting" ||
    phase === "running" ||
    phase === "stopping"
  ) {
    return null;
  }
  return `${installationRevision}:${retryRevision}`;
}

export function finalSelectionAuthorityFor(
  snapshot: {
    episodeId: string;
    candidateManifestRevision: number | null;
    selectionManifestRevision: number | null;
  } | null,
  selectedEpisodeId: string | null,
): FinalRenderSelectionAuthority {
  if (
    snapshot === null ||
    selectedEpisodeId === null ||
    snapshot.episodeId !== selectedEpisodeId
  ) {
    return {
      candidateManifestRevision: null,
      selectionManifestRevision: null,
    };
  }
  return {
    candidateManifestRevision: snapshot.candidateManifestRevision,
    selectionManifestRevision: snapshot.selectionManifestRevision,
  };
}

export interface FinalWorkspaceStageBoundaryProps {
  workspaceView: "stage" | "characters" | "settings";
  selectedStage: StageKey;
  episodeId: string | null;
  projectRevision: string;
  candidateManifestRevision: number | null;
  selectionManifestRevision: number | null;
  candidateImagesLoading: boolean;
  onProjectStateChanged?(): void | Promise<void>;
  onOpenProjectLibrary(): void;
}

type ActiveFinalWorkspaceStageProps = Omit<
  FinalWorkspaceStageBoundaryProps,
  "workspaceView" | "selectedStage"
>;

function ActiveFinalWorkspaceStage({
  episodeId,
  projectRevision,
  candidateManifestRevision,
  selectionManifestRevision,
  candidateImagesLoading,
  onProjectStateChanged,
  onOpenProjectLibrary,
}: ActiveFinalWorkspaceStageProps) {
  const finalWorkspace = useFinalWorkspace({
    episodeId,
    projectRevision,
    candidateManifestRevision,
    selectionManifestRevision,
    ...(onProjectStateChanged === undefined
      ? {}
      : { onProjectStateChanged }),
  });

  return (
    <FinalWorkspace
      snapshot={finalWorkspace.snapshot}
      loading={finalWorkspace.loading || candidateImagesLoading}
      operation={finalWorkspace.operation}
      problemCode={finalWorkspace.problemCode}
      videoUrl={finalWorkspace.videoUrl}
      videoKind={finalWorkspace.videoKind}
      safeAreaEnabled={finalWorkspace.safeAreaEnabled}
      delivery={finalWorkspace.delivery}
      deliveryLoading={finalWorkspace.deliveryLoading}
      deliveryProblemCode={finalWorkspace.deliveryProblemCode}
      deliveryProblemRetryable={finalWorkspace.deliveryProblemRetryable}
      onGeneratePreview={() => void finalWorkspace.generatePreview()}
      onRenderFinal={() => void finalWorkspace.renderFinal()}
      onCancel={() => void finalWorkspace.cancel()}
      onRetry={() => void finalWorkspace.retry()}
      onReload={() => void finalWorkspace.reload()}
      onRevealFinal={() => void finalWorkspace.revealFinal()}
      onExportDelivery={() => void finalWorkspace.exportDelivery()}
      onReloadDelivery={() => void finalWorkspace.reloadDelivery()}
      onToggleSafeArea={finalWorkspace.toggleSafeArea}
      onOpenProjectLibrary={onOpenProjectLibrary}
    />
  );
}

export function FinalWorkspaceStageBoundary({
  workspaceView,
  selectedStage,
  ...activeProps
}: FinalWorkspaceStageBoundaryProps) {
  if (workspaceView !== "stage" || selectedStage !== "stage.final") {
    return null;
  }
  return <ActiveFinalWorkspaceStage {...activeProps} />;
}

const inspectorWidths = {
  minimum: 280,
  initial: 304,
  maximum: 420,
  step: 24,
} as const;

const sidebarWidths = {
  minimum: 196,
  initial: 224,
  maximum: 300,
  step: 24,
} as const;

const collapsedPanelWidth = 42;

type ResizablePanel = "sidebar" | "inspector";

export function clampPanelWidth(
  width: number,
  minimum: number,
  maximum: number,
): number {
  return Math.min(maximum, Math.max(minimum, Math.round(width)));
}

function text(key: CopyKey): string {
  return copy[key];
}

export function buildAgentProfileUpdateRequest(
  settings: AgentSettingsSnapshot,
  profileId: string,
  values: AgentProfileFormValues,
): UpdateAgentProfileRequest | null {
  const profile = settings.profiles.profiles.find(
    (candidate) => candidate.id === profileId,
  );
  const installation = settings.installations.find(
    (candidate) => candidate.installationId === values.installationId,
  );
  if (
    profile === undefined ||
    installation === undefined ||
    !evaluateProductionAgentAdmission(installation).admitted
  ) {
    return null;
  }

  const pinnedModel = values.pinnedModel.trim();
  const discoveredSkills = new Map(
    settings.skills.map((skill) => [skill.id, skill]),
  );
  const existingSkills = new Map(
    profile.skills.map((skill) => [skill.id, skill]),
  );
  const selectedSkillIds = [...new Set(values.selectedSkillIds)];
  const skills = selectedSkillIds.flatMap((skillId) => {
    const discovered = discoveredSkills.get(skillId);
    if (discovered === undefined) {
      return [];
    }
    return [
      {
        ...discovered,
        invocation: existingSkills.get(skillId)?.invocation ?? "explicit",
      } satisfies AgentProfile["skills"][number],
    ];
  });
  if (
    (values.modelStrategy === "pinned" &&
      (pinnedModel.length === 0 ||
        installation.kind === "custom" ||
        !installation.capabilities.includes("model_selection"))) ||
    selectedSkillIds.length === 0 ||
    skills.length !== selectedSkillIds.length
  ) {
    return null;
  }

  const reasoningEffort = profile.model.reasoningEffort;
  const model: AgentProfile["model"] =
    values.modelStrategy === "provider_default"
      ? {
          strategy: "provider_default",
          ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        }
      : {
          strategy: "pinned",
          model: pinnedModel,
          ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        };
  const installationId =
    installation.kind === "custom"
      ? installation.installationId
      : `cli_installation_${installation.kind}_default`;
  return {
    expectedRevision: settings.profiles.revision,
    profile: {
      ...profile,
      runner: {
        ...profile.runner,
        kind: installation.kind,
        installationId,
      },
      model,
      skills,
    },
  };
}

export function productionAgentInstallations(
  installations: readonly CliInstallationProjection[],
): CliInstallationProjection[] {
  return installations.filter(
    (installation) => evaluateProductionAgentAdmission(installation).admitted,
  );
}

export function agentSettingsProblemCopyFor(
  code: string,
  context: AgentSettingsProblemContext,
): ProblemCopy {
  if (code === "agent.cli_production_unavailable") {
    return {
      title: "script.problem.productionCli.title",
      body: "script.problem.productionCli.body",
    };
  }
  if (code === "agent.profiles_stale") {
    return {
      title: "agent.settings.problem.conflict.title",
      body: "agent.settings.problem.conflict.body",
    };
  }
  switch (context) {
    case "load":
      return {
        title: "agent.settings.problem.load.title",
        body: "agent.settings.problem.load.body",
      };
    case "save":
      return {
        title: "agent.settings.problem.save.title",
        body: "agent.settings.problem.save.body",
      };
    case "custom":
      return {
        title: "agent.settings.problem.custom.title",
        body: "agent.settings.problem.custom.body",
      };
  }
}

export function agentSettingsWithInstallation(
  settings: AgentSettingsSnapshot,
  installation: CliInstallationProjection,
): AgentSettingsSnapshot {
  return {
    ...settings,
    installations: [...settings.installations, installation],
  };
}

export function agentProfileFormWithInstallation(
  values: AgentProfileFormValues,
  installation: CliInstallationProjection,
): AgentProfileFormValues {
  return {
    ...values,
    installationId: installation.installationId,
    modelStrategy:
      values.modelStrategy === "pinned" &&
      (installation.kind === "custom" ||
        !installation.capabilities.includes("model_selection"))
        ? "provider_default"
        : values.modelStrategy,
  };
}

function agentProfileFormValuesFor(
  settings: AgentSettingsSnapshot,
  profileId: string,
): AgentProfileFormValues | null {
  const profile = settings.profiles.profiles.find(
    (candidate) => candidate.id === profileId,
  );
  if (profile === undefined) {
    return null;
  }
  const discoveredSkillIds = new Set(settings.skills.map((skill) => skill.id));
  const installation = settings.installations.find(
    (candidate) => candidate.installationId === profile.runner.installationId,
  );
  const supportsPinnedModel =
    installation !== undefined &&
    installation.kind !== "custom" &&
    installation.capabilities.includes("model_selection");
  return {
    installationId: profile.runner.installationId,
    modelStrategy:
      profile.model.strategy === "pinned" && !supportsPinnedModel
        ? "provider_default"
        : profile.model.strategy,
    pinnedModel: profile.model.strategy === "pinned" ? profile.model.model : "",
    selectedSkillIds: profile.skills
      .filter((skill) => discoveredSkillIds.has(skill.id))
      .map((skill) => skill.id),
  };
}

export function agentProfileFormsMatch(
  left: AgentProfileFormValues,
  right: AgentProfileFormValues,
): boolean {
  return (
    left.installationId === right.installationId &&
    left.modelStrategy === right.modelStrategy &&
    (left.modelStrategy === "provider_default" ||
      left.pinnedModel === right.pinnedModel) &&
    left.selectedSkillIds.length === right.selectedSkillIds.length &&
    left.selectedSkillIds.every(
      (skillId, index) => skillId === right.selectedSkillIds[index],
    )
  );
}

export function nextAgentProfileTabIndex(
  key: string,
  currentIndex: number,
  count: number,
): number | null {
  if (count <= 0 || currentIndex < 0 || currentIndex >= count) {
    return null;
  }
  switch (key) {
    case "ArrowRight":
      return (currentIndex + 1) % count;
    case "ArrowLeft":
      return (currentIndex - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

export function secretProblemCopyFor(
  code: string,
  context: SecretProblemContext,
): ProblemCopy {
  if (code === "secret.protection_unavailable") {
    return {
      title: "secret.problem.unavailable.title",
      body: "secret.problem.unavailable.body",
    };
  }

  switch (context) {
    case "load":
      return {
        title: "secret.problem.loadFailed.title",
        body: "secret.problem.loadFailed.body",
      };
    case "put":
      return {
        title: "secret.problem.saveFailed.title",
        body: "secret.problem.saveFailed.body",
      };
    case "remove":
      return {
        title: "secret.problem.removeFailed.title",
        body: "secret.problem.removeFailed.body",
      };
  }
}

export function secretSlotState(
  status: SecretStoreStatus,
  slotId: string,
): SecretSlotState {
  if (!status.available) {
    return "unavailable";
  }
  return status.slots.some((slot) => slot.id === slotId)
    ? "configured"
    : "notConfigured";
}

export function cliCapabilityPresentation(
  capability: CliCapability,
): CliCapabilityPresentation {
  if (capability.status === "available") {
    return {
      status: "available",
      statusCopy: "status.available",
      detailCopy: "cli.available.body",
      version: capability.version,
    };
  }

  switch (capability.status) {
    case "not_found":
      return {
        status: "not_found",
        statusCopy: "status.notFound",
        detailCopy: "cli.notFound.body",
        version: null,
      };
    case "unsupported":
      return {
        status: "unsupported",
        statusCopy: "status.unsupported",
        detailCopy: "cli.unsupported.body",
        version: capability.version,
      };
    case "needs_check":
      return {
        status: "needs_check",
        statusCopy: "status.needsCheck",
        detailCopy: "cli.needsCheck.body",
        version: capability.version,
      };
  }
}

export function cliDiscoveryProblemCopyFor(_code: string): ProblemCopy {
  return {
    title: "cli.problem.discoveryFailed.title",
    body: "cli.problem.discoveryFailed.body",
  };
}

export function agentTerminalProblemCopyFor(
  _code: string,
  context: AgentTerminalProblemContext,
): ProblemCopy {
  switch (context) {
    case "start":
      return {
        title: "agent.problem.startFailed.title",
        body: "agent.problem.startFailed.body",
      };
    case "input":
      return {
        title: "agent.problem.inputFailed.title",
        body: "agent.problem.inputFailed.body",
      };
    case "cancel":
      return {
        title: "agent.problem.cancelFailed.title",
        body: "agent.problem.cancelFailed.body",
      };
    case "runtime":
      return {
        title: "agent.problem.interrupted.title",
        body: "agent.problem.interrupted.body",
      };
  }
}

export function agentTerminalStatusCopyFor(phase: AgentTerminalPhase): CopyKey {
  switch (phase) {
    case "idle":
      return "agent.status.idle";
    case "starting":
      return "agent.status.starting";
    case "running":
      return "agent.status.running";
    case "stopping":
      return "agent.status.stopping";
    case "exited":
      return "agent.status.exited";
    case "cancelled":
      return "agent.status.cancelled";
    case "failed":
      return "agent.status.failed";
  }
}

export function agentTerminalMetadataItems(
  session: AgentTerminalSessionProjection,
): AgentTerminalMetadataItem[] {
  const runnerLabel =
    session.runnerKind === "codex"
      ? text("cli.codex")
      : session.runnerKind === "kimi"
        ? text("cli.kimi")
        : text("agent.cli.custom");
  return [
    { label: "agent.profile", value: session.profileLabel },
    { label: "agent.cli", value: runnerLabel },
    { label: "agent.model", value: session.model },
    {
      label: "agent.skills",
      value:
        session.skillIds.length === 0
          ? text("agent.skills.empty")
          : session.skillIds.join("、"),
    },
  ];
}

export function appendAgentTerminalOutput(
  currentOutput: string,
  chunk: string,
): string {
  const combined = `${currentOutput}${chunk}`;
  if (combined.length <= maximumAgentTerminalOutputCharacters) {
    return combined;
  }

  let bounded = combined.slice(-maximumAgentTerminalOutputCharacters);
  const firstCharacter = bounded.charCodeAt(0);
  if (firstCharacter >= 0xdc00 && firstCharacter <= 0xdfff) {
    bounded = bounded.slice(1);
  }
  return bounded;
}

export function projectAgentTerminalEvent(
  current: AgentTerminalEventProjection,
  event: AgentTerminalPublicEvent,
): AgentTerminalEventProjection {
  switch (event.type) {
    case "output":
      return {
        ...current,
        output: appendAgentTerminalOutput(current.output, event.data),
      };
    case "exit":
      return {
        ...current,
        phase: event.reason === "cancelled" ? "cancelled" : "exited",
        problem: null,
      };
    case "problem":
      return {
        ...current,
        phase: "failed",
        problem: { code: event.code, context: "runtime" },
      };
  }
}

export async function chooseProjectToOpen(
  desktop: Pick<StaticComicDesktopApi, "chooseAndOpenProject">,
  currentProject: ProjectSnapshot | null,
): Promise<DesktopResult<ProjectSnapshot | null>> {
  const result = await desktop.chooseAndOpenProject();
  return result.ok && result.value === null
    ? { ok: true, value: currentProject }
    : result;
}

export function projectOpenTransition(
  currentProject: ProjectSnapshot | null,
  result: DesktopResult<ProjectSnapshot | null>,
): {
  project: ProjectSnapshot | null;
  problemCode: string | null;
  remountWorkspace: boolean;
} {
  if (!result.ok) {
    return {
      project:
        result.problem.code === "project.session_lost"
          ? null
          : currentProject,
      problemCode: result.problem.code,
      remountWorkspace: false,
    };
  }
  const project = result.value ?? currentProject;
  return {
    project,
    problemCode: result.notice?.code ?? null,
    remountWorkspace: project !== null && project !== currentProject,
  };
}

export function episodeReviewProblemForRhythm(
  problemCode: string | null,
  problemContext: "load" | "generate" | null,
): string | null {
  return problemContext === "load" ? problemCode : null;
}

export function reloadRhythmWorkspace({
  episodeProblemCode,
  reloadEpisode,
  reloadRhythm,
}: {
  episodeProblemCode: string | null;
  reloadEpisode(): Promise<void>;
  reloadRhythm(): Promise<void>;
}): Promise<void> {
  return episodeProblemCode === null ? reloadRhythm() : reloadEpisode();
}

export async function reloadAgentAffectedWorkspaces({
  reloadSources,
  reloadCharacters,
  reloadEpisodes,
  reloadStoryboard,
}: {
  reloadSources(): Promise<unknown>;
  reloadCharacters(): Promise<unknown>;
  reloadEpisodes(): Promise<unknown>;
  reloadStoryboard(): Promise<unknown>;
}): Promise<void> {
  await Promise.allSettled([
    reloadSources(),
    reloadCharacters(),
    reloadEpisodes(),
    reloadStoryboard(),
  ]);
}

export function requestScriptDraftDiscard({
  draftDirty,
  confirmDiscard,
  continueAction,
  confirmationMessage = text("script.draft.discardConfirmation"),
}: {
  draftDirty: boolean;
  confirmDiscard(message: string): boolean;
  continueAction(): void;
  confirmationMessage?: string;
}): boolean {
  if (draftDirty && !confirmDiscard(confirmationMessage)) {
    return false;
  }
  continueAction();
  return true;
}

export function hasUnsavedScriptDrafts(
  drafts: Readonly<Record<string, string>>,
  baselines: Readonly<Record<string, string>>,
): boolean {
  return Object.entries(drafts).some(
    ([sourceId, draft]) => draft !== baselines[sourceId],
  );
}

export function requestRhythmIdentityChange({
  planDirty,
  currentIdentity,
  nextIdentity,
  confirmDiscard,
  discardPlan,
  changeIdentity,
}: {
  planDirty: boolean;
  currentIdentity: string | null;
  nextIdentity: string;
  confirmDiscard(message: string): boolean;
  discardPlan(): void;
  changeIdentity(identity: string): void;
}): boolean {
  if (currentIdentity === nextIdentity) {
    return false;
  }
  return requestRhythmDraftDiscard({
    planDirty,
    confirmDiscard,
    discardPlan,
    continueAction: () => changeIdentity(nextIdentity),
  });
}

export function requestRhythmDraftDiscard({
  planDirty,
  confirmDiscard,
  discardPlan,
  continueAction,
}: {
  planDirty: boolean;
  confirmDiscard(message: string): boolean;
  discardPlan(): void;
  continueAction(): void;
}): boolean {
  if (
    planDirty &&
    !confirmDiscard(text("rhythm.plan.discardConfirmation"))
  ) {
    return false;
  }
  if (planDirty) {
    discardPlan();
  }
  continueAction();
  return true;
}

export function requestStoryboardDraftDiscard({
  draftDirty,
  confirmDiscard,
  discardDraft,
  continueAction,
}: {
  draftDirty: boolean;
  confirmDiscard(message: string): boolean;
  discardDraft(): void;
  continueAction(): void;
}): boolean {
  if (
    draftDirty &&
    !confirmDiscard(text("storyboard.draft.discardConfirmation"))
  ) {
    return false;
  }
  if (draftDirty) {
    discardDraft();
  }
  continueAction();
  return true;
}

export function requestStoryboardShotChange({
  draftDirty,
  currentShotId,
  nextShotId,
  confirmDiscard,
  discardDraft,
  selectShot,
}: {
  draftDirty: boolean;
  currentShotId: string | null;
  nextShotId: string;
  confirmDiscard(message: string): boolean;
  discardDraft(): void;
  selectShot(shotId: string): void;
}): boolean {
  if (currentShotId === nextShotId) {
    return false;
  }
  return requestStoryboardDraftDiscard({
    draftDirty,
    confirmDiscard,
    discardDraft,
    continueAction: () => selectShot(nextShotId),
  });
}

export function App() {
  const [theme, setTheme] = useState<AppearanceTheme>(
    readInitialAppearanceTheme,
  );
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [project, setProject] = useState<ProjectSnapshot | null>(null);
  const [catalogProjects, setCatalogProjects] = useState<
    readonly ProjectCatalogEntry[]
  >([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogProblemCode, setCatalogProblemCode] = useState<string | null>(
    null,
  );
  const [projectSession, setProjectSession] = useState(0);
  const [operation, setOperation] = useState<"idle" | "opening" | "closing">(
    "idle",
  );
  const [problemCode, setProblemCode] = useState<string | null>(null);
  const [engineProblemCode, setEngineProblemCode] = useState<string | null>(
    null,
  );
  const [recoveringEngine, setRecoveringEngine] = useState(false);

  const toggleTheme = useCallback(() => {
    setTheme((current) => nextAppearanceTheme(current));
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem("static-comic-studio.theme", theme);
    } catch {
      // Theme persistence is a convenience and must not block the workspace.
    }
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

  const themeContextValue: AppearanceThemeContextValue = {
    theme,
    toggleTheme,
  };

  const loadProjectCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogProblemCode(null);
    try {
      const result = await window.staticComic.getProjectCatalog();
      if (!result.ok) {
        setCatalogProblemCode(result.problem.code);
        return;
      }
      setCatalogProjects(result.value.projects);
    } catch {
      setCatalogProblemCode("project.catalog_unavailable");
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    if (project === null) {
      void loadProjectCatalog();
    }
  }, [loadProjectCatalog, project]);

  const openProjectWith = async (
    request: () => Promise<DesktopResult<ProjectSnapshot | null>>,
  ) => {
    setOperation("opening");
    setProblemCode(null);
    try {
      const result = await request();
      const transition = projectOpenTransition(project, result);
      setProblemCode(transition.problemCode);
      setProject(transition.project);
      if (transition.remountWorkspace) {
        setProjectSession((current) => current + 1);
      }
    } catch {
      setProblemCode("project.open_failed");
    } finally {
      setOperation("idle");
    }
  };

  const openProject = () =>
    openProjectWith(() => chooseProjectToOpen(window.staticComic, project));

  const openProjectFromCatalog = (projectId: string) =>
    openProjectWith(() => window.staticComic.openCatalogProject({ projectId }));

  const returnToProjectLibrary = async () => {
    if (operation !== "idle") {
      return;
    }
    setOperation("closing");
    setProblemCode(null);
    try {
      const result = await window.staticComic.closeProject();
      if (!result.ok) {
        setProblemCode(result.problem.code);
        if (result.problem.code === "project.session_lost") {
          setProject(null);
        }
        return;
      }
      setProject(null);
    } catch {
      setProblemCode("project.close_failed");
    } finally {
      setOperation("idle");
    }
  };

  const retryEngineRecovery = async () => {
    setRecoveringEngine(true);
    try {
      const result = await window.staticComic.retryEngineRecovery();
      if (!result.ok) {
        setEngineProblemCode(result.problem.code);
        return;
      }
      if (result.value !== null) {
        setProject(result.value);
      }
      setEngineProblemCode(null);
    } catch {
      setEngineProblemCode("engine.recovery_failed");
    } finally {
      setRecoveringEngine(false);
    }
  };

  useEffect(
    () =>
      window.staticComic.onEngineProblem((problem) => {
        setEngineProblemCode(problem.code);
      }),
    [],
  );

  useEffect(() => {
    document.title = text("app.name");
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !event.metaKey ||
        project !== null ||
        createDialogOpen ||
        operation !== "idle"
      ) {
        return;
      }
      switch (event.key.toLowerCase()) {
        case "n":
          event.preventDefault();
          setCreateDialogOpen(true);
          break;
        case "o":
          event.preventDefault();
          void openProject();
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [createDialogOpen, operation, project]);

  if (project !== null) {
    return (
      <AppearanceThemeContext.Provider value={themeContextValue}>
        <ProjectSnapshotBoundary
          snapshot={project}
          opening={operation === "opening"}
          problemCode={problemCode}
          onOpenOtherProject={() => void openProject()}
          renderWritableWorkspace={(writableProject) => (
            <ProjectWorkspace
              key={`${writableProject.project.id}:${projectSession}`}
              snapshot={writableProject}
              projectProblemCode={problemCode}
              engineProblemCode={engineProblemCode}
              recoveringEngine={recoveringEngine}
              onRetryEngine={() => void retryEngineRecovery()}
              onReopenProject={() => void openProject()}
              onOpenProjectLibrary={() => void returnToProjectLibrary()}
            />
          )}
        />
      </AppearanceThemeContext.Provider>
    );
  }

  return (
    <AppearanceThemeContext.Provider value={themeContextValue}>
      <AppShell view="welcome">
        <WindowHeader
          context={text("app.local")}
          subtitle={text("app.local")}
        />

        <main className="welcome-layout">
          <section className="welcome-primary" aria-labelledby="welcome-title">
            <StageRail />
            <div className="welcome-copy">
              <p className="eyebrow">{text("app.local")}</p>
              <h1 id="welcome-title">{text("welcome.title")}</h1>
              <p className="welcome-body">{text("welcome.body")}</p>
              <div className="welcome-actions">
                <button
                  className="button button-primary"
                  type="button"
                  onClick={() => setCreateDialogOpen(true)}
                >
                  {text("project.new")}
                </button>
                <button
                  className="button button-secondary"
                  type="button"
                  disabled={operation === "opening"}
                  onClick={() => void openProject()}
                >
                  {operation === "opening"
                    ? text("project.opening")
                    : text("project.open")}
                </button>
              </div>
              {operation === "opening" ? (
                <p className="operation-status" role="status">
                  {text("project.opening")}
                </p>
              ) : null}
              {problemCode !== null ? (
                <ProblemAlert
                  code={problemCode}
                  context="open"
                  action={{
                    label: text("action.tryAgain"),
                    onClick: () => void openProject(),
                  }}
                />
              ) : null}
              {engineProblemCode !== null ? (
                <EngineProblemAlert
                  code={engineProblemCode}
                  recovering={recoveringEngine}
                  onRetry={() => void retryEngineRecovery()}
                />
              ) : null}
            </div>
            <p className="workspace-hint">{text("project.workspaceHint")}</p>
          </section>

          <ProjectLibrary
            projects={catalogProjects}
            loading={catalogLoading}
            busy={operation !== "idle" || createDialogOpen}
            problemCode={catalogProblemCode}
            onOpenProject={(projectId) =>
              void openProjectFromCatalog(projectId)
            }
            onCreateProject={() => setCreateDialogOpen(true)}
            onBrowseProject={() => void openProject()}
            onRetry={() => void loadProjectCatalog()}
          />
        </main>

        {createDialogOpen ? (
          <CreateProjectDialog
            onClose={() => setCreateDialogOpen(false)}
            onCreated={(snapshot, noticeCode) => {
              setCreateDialogOpen(false);
              setProject(snapshot);
              setProblemCode(noticeCode);
            }}
          />
        ) : null}
      </AppShell>
    </AppearanceThemeContext.Provider>
  );
}

function isReadOnlyCompatibilityProject(
  snapshot: ProjectSnapshot,
): snapshot is ReadOnlyCompatibilityProjectSnapshot {
  return snapshot.access?.mode === "read_only_compatibility";
}

export function ProjectSnapshotBoundary({
  snapshot,
  opening,
  problemCode,
  onOpenOtherProject,
  renderWritableWorkspace,
}: {
  snapshot: ProjectSnapshot;
  opening: boolean;
  problemCode: string | null;
  onOpenOtherProject: () => void;
  renderWritableWorkspace: (snapshot: WritableProjectSnapshot) => ReactNode;
}) {
  if (isReadOnlyCompatibilityProject(snapshot)) {
    return (
      <ReadOnlyCompatibilityView
        snapshot={snapshot}
        opening={opening}
        problemCode={problemCode}
        onOpenOtherProject={onOpenOtherProject}
      />
    );
  }
  return <>{renderWritableWorkspace(snapshot)}</>;
}

function ReadOnlyCompatibilityView({
  snapshot,
  opening,
  problemCode,
  onOpenOtherProject,
}: {
  snapshot: ReadOnlyCompatibilityProjectSnapshot;
  opening: boolean;
  problemCode: string | null;
  onOpenOtherProject: () => void;
}) {
  return (
    <AppShell view="read-only-compatibility">
      <WindowHeader
        context={snapshot.project.title}
        subtitle={text("project.readOnly.badge")}
        showThemeToggle={false}
      />
      <main className="compatibility-layout">
        <section
          className="compatibility-card"
          aria-labelledby="compatibility-title"
        >
          <p className="eyebrow">{text("project.readOnly.eyebrow")}</p>
          <h1 id="compatibility-title">{text("project.readOnly.title")}</h1>
          <p className="compatibility-body">{text("project.readOnly.body")}</p>
          <dl className="compatibility-details">
            <div>
              <dt>{text("project.readOnly.version")}</dt>
              <dd>
                {text("project.readOnly.versionValue")
                  .replace("{version}", String(snapshot.access.schemaVersion))
                  .replace(
                    "{supportedVersion}",
                    String(snapshot.access.supportedSchemaVersion),
                  )}
              </dd>
            </div>
            <div>
              <dt>{text("project.name")}</dt>
              <dd>{snapshot.project.title}</dd>
            </div>
            <div>
              <dt>{text("project.path")}</dt>
              <dd>{snapshot.project.packagePath}</dd>
            </div>
          </dl>
          <button
            className="button button-primary"
            type="button"
            disabled={opening}
            onClick={onOpenOtherProject}
          >
            {opening
              ? text("project.opening")
              : text("project.readOnly.openOther")}
          </button>
          {problemCode !== null ? (
            <CompatibilityProblemNotice code={problemCode} />
          ) : null}
        </section>
      </main>
    </AppShell>
  );
}

function CompatibilityProblemNotice({ code }: { code: string }) {
  const problemCopy = problemCopyFor(code, "open");
  return (
    <div className="problem-alert" role="alert">
      <h2>{text(problemCopy.title)}</h2>
      <span>{text(problemCopy.body)}</span>
    </div>
  );
}

interface StageRailProps {
  selectedStage?: StageKey;
  onSelectStage?: (stage: StageKey) => void;
  disabled?: boolean;
  scriptState?: StageState;
  stageStates?: ProductionStageStates;
}

export interface ScriptWorkspaceViewProps {
  sources: readonly SourceScriptProjection[];
  selectedSourceId: string | null;
  analysis: SourceAnalysisSnapshot | null;
  draftNarration: string;
  dirty: boolean;
  saved?: boolean;
  loading: boolean;
  importing: boolean;
  replacing?: boolean;
  saving?: boolean;
  running: boolean;
  restoringLocally?: boolean;
  activeRunId?: string | null;
  stopping?: boolean;
  analysisPhase?: ScriptAnalysisProgressPhase | null;
  problemCode: string | null;
  resultDisposition: "generated" | "reused" | "resumed" | null;
  onImport: () => void;
  onRetryLoad?: () => void;
  onReplace: () => void;
  onSelectSource: (sourceId: string) => void;
  onAnalyze: (intent?: ScriptAnalysisRunIntent) => void;
  onCancel?: (runId: string) => void;
  onSaveNarration?: () => void;
  onOpenSettings?: () => void;
  onReopenProject?: () => void;
  onChangeNarration: (value: string) => void;
}

export function ScriptWorkspaceView({
  sources,
  selectedSourceId,
  analysis,
  draftNarration,
  dirty,
  saved = false,
  loading,
  importing,
  replacing = false,
  saving = false,
  running,
  restoringLocally = false,
  activeRunId = null,
  stopping = false,
  analysisPhase = null,
  problemCode,
  resultDisposition,
  onImport,
  onRetryLoad,
  onReplace,
  onSelectSource,
  onAnalyze,
  onCancel = () => {},
  onSaveNarration = () => {},
  onOpenSettings = () => {},
  onReopenProject = () => {},
  onChangeNarration,
}: ScriptWorkspaceViewProps) {
  const selectedSource =
    sources.find(({ id }) => id === selectedSourceId) ?? null;
  const progressCopy = stopping
    ? "script.analysis.stopping"
    : scriptAnalysisProgressCopy(analysisPhase);
  const continuationIntent = scriptAnalysisRunIntentForAction(
    analysis?.agentRunAction ?? null,
  );
  const continuationNotice = scriptAnalysisContinuationNotice(analysis);
  const problemAction: { label: CopyKey; run: () => void } | null =
    problemCode === null
      ? null
      : isProjectRecoveryProblem(problemCode)
        ? { label: "action.reopenProject", run: onReopenProject }
        : isScriptCancelProblem(problemCode) && activeRunId !== null
          ? {
              label: "action.tryAgain",
              run: () => onCancel(activeRunId),
            }
        : isNarrationSaveProblem(problemCode)
          ? { label: "action.tryAgain", run: onSaveNarration }
          : isAgentSettingsProblem(problemCode)
            ? { label: "action.openAgentSettings", run: onOpenSettings }
            : isSourceImportRetryProblem(problemCode)
              ? { label: "action.chooseAgain", run: onImport }
              : isScriptResourceLimitProblem(problemCode) ||
                  isSourceCapacityProblem(problemCode)
                ? { label: "action.replaceSource", run: onReplace }
                : isSourceFileProblem(problemCode)
                  ? { label: "action.chooseAgain", run: onReplace }
                  : {
                      label: "action.tryAgain",
                      run: () => onAnalyze(continuationIntent),
                    };
  return (
    <section
      className="script-workspace"
      role="region"
      aria-label={text("script.workspace")}
      aria-busy={loading || importing || replacing || saving || running}
    >
      {sources.length === 0 && loading ? (
        <p className="script-loading-state" role="status" aria-live="polite">
          {text("script.loading")}
        </p>
      ) : sources.length === 0 ? (
        <div className="script-empty-state">
          <h2>{text("script.empty.title")}</h2>
          <p>{text("script.empty.body")}</p>
          {problemCode !== null ? (
            <div className="problem-alert script-analysis-problem" role="alert">
              <h2>{text(scriptAnalysisProblemCopy(problemCode).title)}</h2>
              <span>{text(scriptAnalysisProblemCopy(problemCode).body)}</span>
              <button
                className="button button-secondary problem-action"
                type="button"
                onClick={
                  isProjectRecoveryProblem(problemCode)
                    ? onReopenProject
                    : problemCode === "source.list_failed"
                    ? (onRetryLoad ?? onImport)
                    : onImport
                }
              >
                {text(
                  isProjectRecoveryProblem(problemCode)
                    ? "action.reopenProject"
                    : problemCode === "source.list_failed"
                    ? "action.tryAgain"
                    : "action.chooseAgain",
                )}
              </button>
            </div>
          ) : null}
          {problemCode === null ? (
            <button
              className="button button-primary"
              type="button"
              disabled={importing}
              onClick={onImport}
            >
              {text(importing ? "script.importing" : "action.importScript")}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="script-workspace-grid">
          <section
            className="script-source-panel"
            aria-labelledby="script-sources-title"
          >
            <header>
              <h2 id="script-sources-title">{text("script.sources")}</h2>
              <button
                className="button button-secondary"
                type="button"
                disabled={importing || replacing || saving || running}
                onClick={onImport}
              >
                {text(importing ? "script.importing" : "action.importScript")}
              </button>
            </header>
            <div role="listbox" aria-label={text("script.sources")}>
              {sources.map((source, sourceIndex) => (
                <button
                  className="script-source-option"
                  role="option"
                  aria-selected={source.id === selectedSourceId}
                  disabled={running || importing || replacing || saving}
                  tabIndex={
                    source.id === selectedSourceId ||
                    (selectedSourceId === null && sourceIndex === 0)
                      ? 0
                      : -1
                  }
                  type="button"
                  key={source.id}
                  onClick={() => onSelectSource(source.id)}
                  onKeyDown={(event) => {
                    const nextIndex = nextSourceScriptIndex(
                      event.key,
                      sourceIndex,
                      sources.length,
                    );
                    if (nextIndex === null) {
                      return;
                    }
                    event.preventDefault();
                    const nextSource = sources[nextIndex];
                    if (nextSource === undefined) {
                      return;
                    }
                    onSelectSource(nextSource.id);
                    const listbox =
                      event.currentTarget.closest('[role="listbox"]');
                    const options =
                      listbox?.querySelectorAll<HTMLElement>('[role="option"]');
                    options?.[nextIndex]?.focus();
                  }}
                >
                  <strong>{source.originalFilename}</strong>
                  <span>
                    {text(scriptSourceStatusCopy(source.analysisStatus))}
                  </span>
                </button>
              ))}
            </div>
          </section>
          <section
            className="script-editor-panel"
            aria-labelledby="script-editor-title"
          >
            <header>
              <div>
                <p className="eyebrow">{text("script.analysis.result")}</p>
                <h2 id="script-editor-title">{text("script.editor")}</h2>
              </div>
              <div className="script-editor-actions">
                {selectedSource !== null ? (
                  <>
                    <span className="script-source-copy-state">
                      {text("script.source.imported")}
                    </span>
                    <button
                      className="button button-secondary"
                      type="button"
                      disabled={running || importing || replacing || saving}
                      onClick={onReplace}
                    >
                      {text(
                        replacing ? "script.replacing" : "action.replaceSource",
                      )}
                    </button>
                    {activeRunId !== null ? (
                      <button
                        className="button button-secondary"
                        type="button"
                        disabled={stopping}
                        onClick={() => onCancel(activeRunId)}
                      >
                        {text(
                          stopping
                            ? "script.analysis.stopping"
                            : "action.stopAnalysis",
                        )}
                      </button>
                    ) : problemCode === null ||
                      (!isScriptResourceLimitProblem(problemCode) &&
                        !isProductionAgentUnavailableProblem(problemCode)) ? (
                      <button
                        className="button button-primary"
                        type="button"
                        disabled={running || importing || replacing || saving}
                        onClick={() => onAnalyze(continuationIntent)}
                      >
                        {text(
                          continuationIntent?.kind === "resume"
                            ? "action.resumeAnalysis"
                            : continuationIntent?.kind === "retry"
                              ? "agent.rerun"
                              : selectedSource.analysisStatus === "ready"
                                ? "action.analyzeScript"
                                : "action.reanalyze",
                        )}
                      </button>
                    ) : null}
                  </>
                ) : null}
              </div>
            </header>
            {restoringLocally ? (
              <p className="operation-status" role="status" aria-live="polite">
                {text("script.analysis.restoring")}
              </p>
            ) : null}
            {running && !restoringLocally ? (
              <div className="script-analysis-progress">
                <div
                  className="script-progress-track"
                  role="progressbar"
                  aria-label={text("script.analysis.progress")}
                  aria-valuetext={text(progressCopy)}
                >
                  <span aria-hidden="true" />
                </div>
                <p role="status" aria-live="polite" aria-atomic="true">
                  {text(progressCopy)}
                </p>
              </div>
            ) : null}
            {loading && !running ? (
              <p className="operation-status" role="status" aria-live="polite">
                {text("script.inspector.loading")}
              </p>
            ) : null}
            {problemCode !== null ? (
              <div
                className="problem-alert script-analysis-problem"
                role="alert"
              >
                <h2>{text(scriptAnalysisProblemCopy(problemCode).title)}</h2>
                <span>{text(scriptAnalysisProblemCopy(problemCode).body)}</span>
                <button
                  className="button button-secondary problem-action"
                  type="button"
                  onClick={problemAction!.run}
                >
                  {text(problemAction!.label)}
                </button>
              </div>
            ) : null}
            {resultDisposition === "reused" ? (
              <div
                className="script-analysis-notice"
                role="status"
                aria-label={text("script.analysis.status")}
                aria-live="polite"
                aria-atomic="true"
              >
                <strong>{text("script.analysis.reused")}</strong>
                <span>{text("script.analysis.reused.body")}</span>
              </div>
            ) : null}
            {resultDisposition === "resumed" ? (
              <div
                className="script-analysis-notice"
                role="status"
                aria-label={text("script.analysis.status")}
                aria-live="polite"
                aria-atomic="true"
              >
                <strong>{text("script.analysis.resumed")}</strong>
                <span>{text("script.analysis.resumed.body")}</span>
              </div>
            ) : null}
            {continuationNotice !== null ? (
              <div
                className="script-analysis-notice"
                role="status"
                aria-label={text("script.analysis.status")}
              >
                <strong>{text(continuationNotice.title)}</strong>
                <span>{text(continuationNotice.body)}</span>
              </div>
            ) : null}
            {analysis?.status === "stale" ||
            selectedSource?.analysisStatus === "stale" ? (
              <div
                className="script-analysis-notice script-analysis-stale"
                role="status"
                aria-label={text("script.analysis.status")}
              >
                <strong>{text("script.analysis.stale")}</strong>
                <span>{text("script.analysis.stale.body")}</span>
              </div>
            ) : null}
            {analysis?.analysis !== null && analysis?.analysis !== undefined ? (
              <>
                <label className="sr-only" htmlFor="script-narration-editor">
                  {text("script.editor")}
                </label>
                <textarea
                  id="script-narration-editor"
                  aria-label={text("script.editor")}
                  value={draftNarration}
                  onChange={(event) =>
                    onChangeNarration(event.currentTarget.value)
                  }
                />
                <div className="script-draft-toolbar">
                  <p
                    className="script-draft-status"
                    role="status"
                    aria-live="polite"
                  >
                    {text(
                      saving
                        ? "script.narration.saving"
                        : saved
                          ? "script.narration.saved"
                          : dirty
                            ? "script.draft.unsaved"
                            : "script.draft.clean",
                    )}
                  </p>
                  <button
                    className="button button-primary"
                    type="button"
                    aria-keyshortcuts="Meta+S"
                    disabled={
                      !dirty ||
                      saving ||
                      running ||
                      importing ||
                      replacing ||
                      draftNarration.trim().length === 0
                    }
                    onClick={onSaveNarration}
                  >
                    {text(saving ? "script.narration.saving" : "action.save")}
                  </button>
                </div>
              </>
            ) : null}
          </section>
        </div>
      )}
    </section>
  );
}

export type ScriptAnalysisRunIntent = NonNullable<
  RunSourceAnalysisRequest["intent"]
>;

export function scriptAnalysisRunIntentForAction(
  action: SourceAnalysisSnapshot["agentRunAction"],
): ScriptAnalysisRunIntent | undefined {
  if (action?.kind === "resume" || action?.kind === "retry") {
    return { kind: action.kind, expectedRunId: action.runId };
  }
  return undefined;
}

function scriptAnalysisContinuationNotice(
  analysis: SourceAnalysisSnapshot | null,
): { title: CopyKey; body: CopyKey } | null {
  if (analysis?.agentRunAction?.kind === "resume") {
    return {
      title: "script.analysis.resume_available",
      body: "script.analysis.resume_available.body",
    };
  }
  if (
    analysis?.problem?.code === "agent.batch_cancelled" ||
    analysis?.problem?.messageKey === "script.analysis.cancelled"
  ) {
    return {
      title: "script.analysis.cancelled",
      body: "script.analysis.cancelled.body",
    };
  }
  if (
    analysis?.problem?.code === "agent.run_interrupted" ||
    analysis?.problem?.messageKey === "script.analysis.interrupted"
  ) {
    return {
      title: "script.analysis.interrupted",
      body: "script.analysis.interrupted.body",
    };
  }
  return null;
}

export function scriptAnalysisProgressCopy(
  phase: ScriptAnalysisProgressPhase | null,
): CopyKey {
  switch (phase) {
    case "preparing":
      return "script.analysis.phase.preparing";
    case "cache_check":
      return "script.analysis.phase.cacheCheck";
    case "agent":
      return "script.analysis.phase.agent";
    case "validating":
      return "script.analysis.phase.validating";
    case "saving":
      return "script.analysis.phase.saving";
    case null:
      return "script.analysis.phase.starting";
  }
}

export interface ScriptInspectorViewProps {
  source: SourceScriptProjection | null;
  analysis: SourceAnalysisSnapshot | null;
  loading: boolean;
  running: boolean;
  restoringLocally?: boolean;
  problemCode: string | null;
  resultDisposition: "generated" | "reused" | "resumed" | null;
}

export function ScriptInspectorView({
  source,
  analysis,
  loading,
  running,
  restoringLocally = false,
  problemCode,
}: ScriptInspectorViewProps) {
  const document = analysis?.analysis ?? null;
  return (
    <div className="script-inspector-content">
      {document !== null ? (
        <>
          <section
            className="script-inspector-section"
            aria-labelledby="script-sections-title"
          >
            <h3 id="script-sections-title">{text("script.sections")}</h3>
            <ul>
              {document.sections.map((section) => (
                <li key={section.id}>
                  <span>{section.heading}</span>
                  <strong>{text("script.headingNotNarrated")}</strong>
                </li>
              ))}
            </ul>
          </section>
          <section
            className="script-inspector-section"
            aria-labelledby="script-boundaries-title"
          >
            <h3 id="script-boundaries-title">{text("script.boundaries")}</h3>
            <ul>
              {document.boundaryCandidates.map((boundary) => (
                <li key={boundary.id}>
                  <span>{boundary.reason}</span>
                  <small>
                    {text("script.boundaryCompleteness")}{" "}
                    {Math.round(boundary.storyCompleteness * 100)}%
                  </small>
                </li>
              ))}
            </ul>
          </section>
          {problemCode === null ? (
            <section
              className="script-inspector-section"
              aria-labelledby="script-validation-title"
            >
              <h3 id="script-validation-title">{text("script.validation")}</h3>
              <p role="status">{text("script.validation.passed")}</p>
            </section>
          ) : null}
        </>
      ) : null}
      {problemCode !== null ? (
        <section
          className="script-inspector-section"
          aria-labelledby="script-validation-problem-title"
        >
          <h3 id="script-validation-problem-title">
            {text("script.validation")}
          </h3>
          <ul aria-label={text("script.validation.problems")}>
            <li>{text(scriptAnalysisProblemCopy(problemCode).body)}</li>
          </ul>
        </section>
      ) : null}
      {document === null && problemCode === null ? (
        <p className="script-inspector-empty" role="status">
          {text(
            restoringLocally
              ? "script.analysis.restoring"
              : running
                ? "script.inspector.running"
              : loading
                ? "script.inspector.loading"
                : source === null
                  ? "script.empty.body"
                  : "script.inspector.empty",
          )}
        </p>
      ) : null}
    </div>
  );
}

interface ScriptAnalysisProblemCopy {
  title: CopyKey;
  body: CopyKey;
}

export function scriptAnalysisProblemCopy(
  code: string,
): ScriptAnalysisProblemCopy {
  return isProductionAgentUnavailableProblem(code)
    ? {
        title: "script.problem.productionCli.title",
        body: "script.problem.productionCli.body",
      }
    : isProjectRecoveryProblem(code)
    ? {
        title: "script.problem.recovery.title",
        body: "script.problem.recovery.body",
      }
    : isScriptCancelProblem(code)
      ? {
          title: "script.problem.cancel.title",
          body: "script.problem.cancel.body",
        }
    : isDuplicateSourceSelectionProblem(code)
    ? {
        title: "script.problem.duplicateImport.title",
        body: "script.problem.duplicateImport.body",
      }
    : isSourceCapacityProblem(code)
    ? {
        title: "script.problem.sourceLimit.title",
        body: "script.problem.sourceLimit.body",
      }
    : isScriptResourceLimitProblem(code)
    ? {
        title: "script.problem.resourceLimit.title",
        body: "script.problem.resourceLimit.body",
      }
    : isScriptTimeoutProblem(code)
    ? {
        title: "script.problem.timeout.title",
        body: "script.problem.timeout.body",
      }
    : isNarrationSaveProblem(code)
    ? {
        title: "script.problem.narrationSave.title",
        body: "script.problem.narrationSave.body",
      }
    : isSourceFileProblem(code)
      ? {
          title: "script.problem.import.title",
          body: "script.problem.import.body",
        }
      : isScriptValidationProblem(code)
        ? {
            title: "script.problem.validation.title",
            body: "script.problem.validation.body",
          }
        : {
            title: "script.problem.analysis.title",
            body: "script.problem.analysis.body",
          };
}

function isDuplicateSourceSelectionProblem(code: string): boolean {
  return code === "source.duplicate_selection";
}

function isProjectRecoveryProblem(code: string): boolean {
  return code === "project.recovery_required";
}

function isSourceImportRetryProblem(code: string): boolean {
  return (
    isDuplicateSourceSelectionProblem(code) || code === "source.import_failed"
  );
}

function isScriptResourceLimitProblem(code: string): boolean {
  return code === "script_analysis.resource_limit";
}

function isScriptTimeoutProblem(code: string): boolean {
  return code === "agent.batch_timed_out";
}

function isScriptCancelProblem(code: string): boolean {
  return (
    code === "script.analysis_cancel_failed" ||
    code === "script.analysis_not_running"
  );
}

function isSourceCapacityProblem(code: string): boolean {
  return code === "source.resource_limit";
}

function isNarrationSaveProblem(code: string): boolean {
  return code.startsWith("source.narration");
}

function isAgentSettingsProblem(code: string): boolean {
  return (
    code === "agent.cli_production_unavailable" ||
    code === "agent.batch_configuration_invalid" ||
    code === "agent.batch_unavailable" ||
    code === "agent.cli_unavailable" ||
    code === "agent.profile_not_found" ||
    code === "agent.profile_unavailable" ||
    code === "agent.profiles_invalid" ||
    code === "agent.profiles_unavailable" ||
    code === "agent.output_schema_unavailable"
  );
}

function isProductionAgentUnavailableProblem(code: string): boolean {
  return code === "agent.cli_production_unavailable";
}

function isSourceFileProblem(code: string): boolean {
  return (
    code.startsWith("source.") &&
    code !== "source.list_failed" &&
    !isSourceCapacityProblem(code) &&
    !code.startsWith("source.analysis") &&
    !isNarrationSaveProblem(code)
  );
}

function isScriptValidationProblem(code: string): boolean {
  return (
    code === "script.analysis_invalid" ||
    code === "script_analysis.schema_invalid" ||
    code === "script_analysis.semantic_invalid" ||
    code === "source.analysis_invalid"
  );
}

function scriptSourceStatusCopy(
  status: SourceScriptProjection["analysisStatus"],
): CopyKey {
  switch (status) {
    case "ready":
      return "status.ready";
    case "running":
      return "status.running";
    case "complete":
      return "status.complete";
    case "stale":
      return "status.stale";
    case "failed":
      return "status.failed";
  }
}

export function nextSourceScriptIndex(
  key: string,
  currentIndex: number,
  count: number,
): number | null {
  if (count <= 0 || currentIndex < 0 || currentIndex >= count) {
    return null;
  }
  switch (key) {
    case "ArrowDown":
      return (currentIndex + 1) % count;
    case "ArrowUp":
      return (currentIndex - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

export function reconcileNarrationDraft(
  currentDraft: string,
  currentBaseline: string,
  nextNarration: string,
): string {
  return currentDraft === currentBaseline ? nextNarration : currentDraft;
}

export function reconcileCompletedNarrationSave(
  currentDraft: string,
  submittedNarration: string,
): {
  baselineNarration: string;
  draftNarration: string;
  saved: boolean;
} {
  return {
    baselineNarration: submittedNarration,
    draftNarration: currentDraft,
    saved: currentDraft === submittedNarration,
  };
}

export function sourceReplacementChangedContent(
  previousSha256: string,
  replacement: SourceScriptProjection,
): boolean {
  return replacement.sha256 !== previousSha256;
}

function StageRail({
  selectedStage,
  onSelectStage,
  disabled = false,
  scriptState = "ready",
  stageStates,
}: StageRailProps) {
  return (
    <nav className="stage-rail" aria-label={text("stage.railLabel")}>
      <span className="stage-track" aria-hidden="true" />
      {stages.map((key) => {
        const state = stageRailStateFor(
          key,
          onSelectStage === undefined ? "notStarted" : scriptState,
          stageStates,
        );
        const contents = (
          <>
            <span className="stage-node" aria-hidden="true" />
            <span className="stage-name">{text(key)}</span>
            <small className="stage-status">{text(`status.${state}`)}</small>
          </>
        );

        return onSelectStage === undefined ? (
          <div className="stage" data-state={state} key={key}>
            {contents}
          </div>
        ) : (
          <button
            className="stage"
            data-state={state}
            aria-current={selectedStage === key ? "step" : undefined}
            key={key}
            type="button"
            disabled={disabled}
            onClick={() => onSelectStage(key)}
          >
            {contents}
          </button>
        );
      })}
    </nav>
  );
}

export function stageRailStateFor(
  stage: StageKey,
  scriptState: StageState,
  stageStates?: ProductionStageStates,
): StageState {
  return stage === "stage.script"
    ? scriptState
    : (stageStates?.[stage] ?? "notStarted");
}

function WindowHeader({
  context,
  subtitle,
  showThemeToggle = true,
}: {
  context: ReactNode;
  subtitle: string;
  showThemeToggle?: boolean;
}) {
  const { theme, toggleTheme } = useAppearanceTheme();
  const themeLabel = text(
    theme === "light" ? "app.theme.dark" : "app.theme.light",
  );

  return (
    <>
      <div className="window-control-bar" aria-hidden="true" />
      <header className="titlebar">
        <div className="brand" aria-label={text("app.name")}>
          <span className="brand-mark" aria-hidden="true">
            {text("app.mark")}
          </span>
          <span>
            <strong>{text("app.name")}</strong>
            <small>{subtitle}</small>
          </span>
        </div>
        <div className="window-context">{context}</div>
        {showThemeToggle ? (
          <div className="titlebar-actions">
            <button
              className="button button-quiet icon theme-toggle"
              type="button"
              aria-label={themeLabel}
              aria-pressed={theme === "dark"}
              title={themeLabel}
              onClick={toggleTheme}
            >
              <ThemeIcon theme={theme} />
            </button>
          </div>
        ) : null}
      </header>
    </>
  );
}

function AppShell({
  view,
  workspaceView,
  children,
}: {
  view: "welcome" | "project" | "read-only-compatibility";
  workspaceView?: ProjectWorkspaceView;
  children: ReactNode;
}) {
  const { theme } = useAppearanceTheme();
  return (
    <div
      className="app-shell"
      data-theme={theme}
      data-view={view}
      {...(workspaceView === undefined
        ? {}
        : { "data-workspace-view": workspaceView })}
    >
      {children}
    </div>
  );
}

function ChevronIcon({
  direction,
}: {
  direction: "left" | "right";
}) {
  return (
    <svg
      className="ui-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d={
          direction === "left"
            ? "m9.75 3.25-4.5 4.5 4.5 4.5"
            : "m6.25 3.25 4.5 4.5-4.5 4.5"
        }
      />
    </svg>
  );
}

function MinusIcon() {
  return (
    <svg
      className="ui-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3.5 8h9" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg
      className="ui-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M8 3.5v9M3.5 8h9" />
    </svg>
  );
}

function ThemeIcon({ theme }: { theme: AppearanceTheme }) {
  return theme === "light" ? (
    <svg
      className="ui-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="8" cy="8" r="2.5" />
      <path d="M8 1.5v1.25M8 13.25v1.25M1.5 8h1.25M13.25 8h1.25M3.4 3.4l.9.9M11.7 11.7l.9.9M12.6 3.4l-.9.9M4.3 11.7l-.9.9" />
    </svg>
  ) : (
    <svg
      className="ui-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12.9 10.9A5.2 5.2 0 0 1 5.1 3.1 5.5 5.5 0 1 0 12.9 10.9Z" />
    </svg>
  );
}

interface CreateProjectDialogProps {
  onClose: () => void;
  onCreated: (snapshot: ProjectSnapshot, noticeCode: string | null) => void;
}

function CreateProjectDialog({ onClose, onCreated }: CreateProjectDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [stylePrefix, setStylePrefix] = useState(DEFAULT_IMAGE_STYLE_PREFIX);
  const [directoryPath, setDirectoryPath] = useState<string | null>(null);
  const [ratio, setRatio] = useState<PrimaryAspectRatio | null>(null);
  const [choosingDirectory, setChoosingDirectory] = useState(false);
  const [creating, setCreating] = useState(false);
  const [problemCode, setProblemCode] = useState<string | null>(null);
  const [problemContext, setProblemContext] = useState<"create" | "location">(
    "create",
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  const chooseDirectory = async () => {
    setChoosingDirectory(true);
    setProblemCode(null);
    setProblemContext("location");
    try {
      const result = await window.staticComic.chooseCreateDirectory();
      if (!result.ok) {
        setProblemCode(result.problem.code);
        return;
      }
      if (result.value !== null) {
        setDirectoryPath(result.value);
      }
    } catch {
      setProblemCode("project.location_failed");
    } finally {
      setChoosingDirectory(false);
    }
  };

  const createProject = async () => {
    if (ratio === null || directoryPath === null || title.trim().length === 0) {
      return;
    }
    setCreating(true);
    setProblemCode(null);
    setProblemContext("create");
    try {
      const result = await window.staticComic.createProject({
        title,
        primaryAspectRatio: ratio,
        stylePrefix: stylePrefix.trim(),
      });
      if (!result.ok) {
        setProblemCode(
          result.problem.code === "project.revision_stale"
            ? "source.narration_stale"
            : result.problem.code,
        );
        return;
      }
      onCreated(result.value, result.notice?.code ?? null);
    } catch {
      setProblemCode("project.create_failed");
    } finally {
      setCreating(false);
    }
  };

  const canCreate =
    !creating &&
    !choosingDirectory &&
    title.trim().length > 0 &&
    isImageStylePrefix(stylePrefix.trim()) &&
    directoryPath !== null &&
    ratio !== null;

  return (
    <dialog
      ref={dialogRef}
      className="project-dialog"
      aria-labelledby="create-project-title"
      aria-describedby="create-project-description"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
    >
      <form
        className="project-form"
        aria-busy={creating}
        onSubmit={(event) => {
          event.preventDefault();
          void createProject();
        }}
      >
        <header className="dialog-heading">
          <span className="dialog-index" aria-hidden="true">
            ＋
          </span>
          <div>
            <h2 id="create-project-title">{text("project.new")}</h2>
            <p id="create-project-description">
              {text("project.workspaceHint")}
            </p>
          </div>
        </header>

        <label className="field">
          <span>{text("project.name")}</span>
          <input
            ref={titleInputRef}
            autoFocus
            name="title"
            type="text"
            maxLength={200}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>

        <label className="field">
          <span>{text("project.imageStyle")}</span>
          <input
            name="style-prefix"
            type="text"
            maxLength={IMAGE_STYLE_PREFIX_MAX_LENGTH}
            value={stylePrefix}
            disabled={creating}
            onChange={(event) => setStylePrefix(event.target.value)}
          />
          <small className="field-hint">
            {text("project.imageStyleHint")}
          </small>
        </label>

        <div className="field">
          <span>{text("project.location")}</span>
          <div className="location-row">
            <output>{directoryPath ?? text("project.locationEmpty")}</output>
            <button
              className="button button-secondary"
              type="button"
              disabled={creating || choosingDirectory}
              onClick={() => void chooseDirectory()}
            >
              {text("project.chooseLocation")}
            </button>
          </div>
        </div>

        <fieldset className="ratio-fieldset">
          <legend>{text("project.ratio")}</legend>
          <div className="ratio-options">
            <label className="ratio-option">
              <input
                name="ratio"
                type="radio"
                value="9:16"
                checked={ratio === "9:16"}
                disabled={creating}
                onChange={() => setRatio("9:16")}
              />
              <span>{text("project.ratio.vertical")}</span>
            </label>
            <label className="ratio-option">
              <input
                name="ratio"
                type="radio"
                value="16:9"
                checked={ratio === "16:9"}
                disabled={creating}
                onChange={() => setRatio("16:9")}
              />
              <span>{text("project.ratio.horizontal")}</span>
            </label>
          </div>
          <p className="field-hint">{text("project.ratio.lockedHint")}</p>
        </fieldset>

        {creating ? (
          <p className="operation-status" role="status">
            {text("project.creating")}
          </p>
        ) : null}
        {problemCode !== null ? (
          <ProblemAlert
            code={problemCode}
            context={problemContext}
            action={{
              label: text(
                problemContext === "location"
                  ? "action.chooseAgain"
                  : "action.editName",
              ),
              onClick:
                problemContext === "location"
                  ? () => void chooseDirectory()
                  : () => {
                      setProblemCode(null);
                      titleInputRef.current?.focus();
                    },
            }}
          />
        ) : null}

        <footer className="dialog-actions">
          <button
            className="button button-secondary"
            type="button"
            disabled={creating}
            onClick={onClose}
          >
            {text("action.cancel")}
          </button>
          <button
            className="button button-primary"
            type="submit"
            disabled={!canCreate}
          >
            {creating ? text("project.creating") : text("project.create")}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

export interface NarrationInvalidationDialogProps {
  intent: NarrationMasterInvalidationIntent;
  onDecision: (confirmed: boolean) => void;
}

export function NarrationInvalidationDialog({
  intent,
  onDecision,
}: NarrationInvalidationDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const isScriptAnalysis = intent === "script_analysis";

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="project-dialog narration-invalidation-dialog"
      data-intent={intent}
      aria-labelledby="narration-invalidation-title"
      aria-describedby="narration-invalidation-description"
      onCancel={(event) => {
        event.preventDefault();
        onDecision(false);
      }}
    >
      <div className="project-form">
        <header className="dialog-heading">
          <span className="dialog-index" aria-hidden="true">
            ↻
          </span>
          <div>
            <h2 id="narration-invalidation-title">
              {text("voice.confirmation.title")}
            </h2>
            <p id="narration-invalidation-description">
              {text(
                isScriptAnalysis
                  ? "voice.confirmation.scriptAnalysis.body"
                  : "voice.confirmation.body",
              )}
            </p>
          </div>
        </header>
        <footer className="dialog-actions">
          <button
            className="button button-secondary"
            type="button"
            onClick={() => onDecision(false)}
          >
            {text("voice.confirmation.keep")}
          </button>
          <button
            className="button button-primary"
            type="button"
            autoFocus
            onClick={() => onDecision(true)}
          >
            {text(
              isScriptAnalysis
                ? "voice.confirmation.scriptAnalysis.continue"
                : "voice.confirmation.continue",
            )}
          </button>
        </footer>
      </div>
    </dialog>
  );
}

export interface NarrationSubmissionUncertainDialogProps {
  generationId: string;
  onDecision: (confirmed: boolean) => void;
}

export function NarrationSubmissionUncertainDialog({
  generationId,
  onDecision,
}: NarrationSubmissionUncertainDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.open) {
      dialog.showModal();
    }
  }, [generationId]);

  return (
    <dialog
      ref={dialogRef}
      className="project-dialog narration-submission-uncertain-dialog"
      aria-labelledby="narration-submission-uncertain-title"
      aria-describedby="narration-submission-uncertain-description"
      onCancel={(event) => {
        event.preventDefault();
        onDecision(false);
      }}
    >
      <div className="project-form">
        <header className="dialog-heading">
          <span className="dialog-index" aria-hidden="true">
            ?
          </span>
          <div>
            <h2 id="narration-submission-uncertain-title">
              {text("voice.submissionUncertain.confirmation.title")}
            </h2>
            <p id="narration-submission-uncertain-description">
              {text("voice.submissionUncertain.confirmation.body")}
            </p>
          </div>
        </header>
        <footer className="dialog-actions">
          <button
            className="button button-secondary"
            type="button"
            autoFocus
            onClick={() => onDecision(false)}
          >
            {text("voice.submissionUncertain.confirmation.keep")}
          </button>
          <button
            className="button button-primary"
            type="button"
            onClick={() => onDecision(true)}
          >
            {text("voice.submissionUncertain.confirmation.continue")}
          </button>
        </footer>
      </div>
    </dialog>
  );
}

interface NarrationInvalidationConfirmationController {
  pendingIntent: NarrationMasterInvalidationIntent | null;
  confirm(
    intent: NarrationMasterInvalidationIntent,
  ): boolean | Promise<boolean>;
  decide(confirmed: boolean): void;
  consume(): void;
}

function useNarrationInvalidationConfirmation(): NarrationInvalidationConfirmationController {
  const [pendingIntent, setPendingIntent] =
    useState<NarrationMasterInvalidationIntent | null>(null);
  const resolverRef = useRef<((confirmed: boolean) => void) | null>(null);
  const pendingIntentRef = useRef<NarrationMasterInvalidationIntent | null>(
    null,
  );
  const confirmedIntentRef =
    useRef<NarrationMasterInvalidationIntent | null>(null);

  const decide = useCallback((confirmed: boolean): void => {
    const resolve = resolverRef.current;
    const resolvedIntent = pendingIntentRef.current;
    resolverRef.current = null;
    pendingIntentRef.current = null;
    setPendingIntent(null);
    if (confirmed && resolvedIntent !== null) {
      confirmedIntentRef.current = resolvedIntent;
    }
    resolve?.(confirmed);
  }, []);

  const confirm = useCallback(
    (intent: NarrationMasterInvalidationIntent): boolean | Promise<boolean> => {
      if (
        confirmedIntentRef.current !== null &&
        canReuseNarrationInvalidationConfirmation(
          confirmedIntentRef.current,
          intent,
        )
      ) {
        return true;
      }
      confirmedIntentRef.current = null;
      if (resolverRef.current !== null) {
        return false;
      }
      return new Promise<boolean>((resolve) => {
        resolverRef.current = resolve;
        pendingIntentRef.current = intent;
        setPendingIntent(intent);
      });
    },
    [],
  );

  const consume = useCallback((): void => {
    confirmedIntentRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      resolverRef.current?.(false);
      resolverRef.current = null;
      pendingIntentRef.current = null;
      confirmedIntentRef.current = null;
    };
  }, []);

  return {
    pendingIntent,
    confirm,
    decide,
    consume,
  };
}

interface NarrationSubmissionUncertainConfirmationController {
  pendingGenerationId: string | null;
  confirm(generationId: string): Promise<boolean>;
  decide(confirmed: boolean): void;
  cancel(): void;
}

function useNarrationSubmissionUncertainConfirmation(): NarrationSubmissionUncertainConfirmationController {
  const [pendingGenerationId, setPendingGenerationId] = useState<string | null>(
    null,
  );
  const resolverRef = useRef<((confirmed: boolean) => void) | null>(null);

  const decide = useCallback((confirmed: boolean): void => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setPendingGenerationId(null);
    resolve?.(confirmed);
  }, []);

  const confirm = useCallback((generationId: string): Promise<boolean> => {
    if (resolverRef.current !== null) {
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
      setPendingGenerationId(generationId);
    });
  }, []);

  const cancel = useCallback((): void => {
    decide(false);
  }, [decide]);

  useEffect(() => {
    return () => {
      resolverRef.current?.(false);
      resolverRef.current = null;
    };
  }, []);

  return {
    pendingGenerationId,
    confirm,
    decide,
    cancel,
  };
}

interface ProjectWorkspaceProps {
  snapshot: WritableProjectSnapshot;
  projectProblemCode: string | null;
  engineProblemCode: string | null;
  recoveringEngine: boolean;
  onRetryEngine: () => void;
  onReopenProject: () => void;
  onOpenProjectLibrary: () => void;
}

interface ScriptWorkspaceController {
  projectRevision: string;
  sources: readonly SourceScriptProjection[];
  selectedSource: SourceScriptProjection | null;
  selectedSourceId: string | null;
  analysis: SourceAnalysisSnapshot | null;
  draftNarration: string;
  dirty: boolean;
  hasUnsavedDrafts: boolean;
  saved: boolean;
  loading: boolean;
  importing: boolean;
  replacing: boolean;
  saving: boolean;
  running: boolean;
  restoringLocally: boolean;
  activeRunId: string | null;
  stopping: boolean;
  analysisPhase: ScriptAnalysisProgressPhase | null;
  problemCode: string | null;
  resultDisposition: "generated" | "reused" | "resumed" | null;
  stageState: StageState;
  stageStates?: ProductionStageStates;
  importSource(): Promise<void>;
  refreshProjectSources(): Promise<ProjectSourcesSnapshot | null>;
  reloadSources(): Promise<ProjectSourcesSnapshot | null>;
  replaceSource(): Promise<void>;
  selectSource(sourceId: string): void;
  analyzeSource(intent?: ScriptAnalysisRunIntent): Promise<void>;
  cancelAnalysis(runId: string): Promise<void>;
  saveNarration(): Promise<void>;
  changeNarration(value: string): void;
}

export async function runProjectSourcesRefresh(
  purpose: "user_reload" | "narration_revision_sync",
  scriptOperationActive: boolean,
  refresh: () => Promise<ProjectSourcesSnapshot | null>,
): Promise<ProjectSourcesSnapshot | null> {
  if (purpose === "user_reload" && scriptOperationActive) {
    return null;
  }
  return refresh();
}

function useScriptWorkspace(
  projectRevision: string,
  confirmLockedMasterInvalidation: (
    intent: NarrationMasterInvalidationIntent,
  ) => boolean | Promise<boolean>,
  consumeLockedMasterConfirmation: () => void,
): ScriptWorkspaceController {
  const [sourcesSnapshot, setSourcesSnapshot] =
    useState<ProjectSourcesSnapshot | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<SourceAnalysisSnapshot | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [baselines, setBaselines] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNarrationSourceId, setSavedNarrationSourceId] = useState<
    string | null
  >(null);
  const [running, setRunning] = useState(false);
  const [restoringLocally, setRestoringLocally] = useState(false);
  const [activeAnalysisRun, setActiveAnalysisRun] =
    useState<ActiveScriptAnalysisRun | null>(null);
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);
  const [analysisPhase, setAnalysisPhase] =
    useState<ScriptAnalysisProgressPhase | null>(null);
  const [problemCode, setProblemCode] = useState<string | null>(null);
  const [resultDisposition, setResultDisposition] = useState<
    "generated" | "reused" | "resumed" | null
  >(null);
  const analysisRequestRef = useRef(0);

  useEffect(() => {
    setAnalysisPhase(null);
    setStoppingRunId(null);
    return window.staticComic.onProductionEvent((event) => {
      setAnalysisPhase((current) =>
        projectScriptAnalysisProgressPhase(current, event, selectedSourceId),
      );
      setActiveAnalysisRun((current) =>
        projectScriptAnalysisActiveRun(current, event, selectedSourceId),
      );
    });
  }, [projectRevision, selectedSourceId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setProblemCode(null);
    void window.staticComic
      .getProjectSources()
      .then((result) => {
        if (!active) {
          return;
        }
        if (!result.ok) {
          setProblemCode(result.problem.code);
          return;
        }
        setSourcesSnapshot(result.value);
        setSelectedSourceId((current) =>
          current !== null &&
          result.value.sources.some(({ id }) => id === current)
            ? current
            : (result.value.sources[0]?.id ?? null),
        );
      })
      .catch(() => {
        if (active) {
          setProblemCode("source.list_failed");
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [projectRevision]);

  useEffect(() => {
    const requestId = ++analysisRequestRef.current;
    if (selectedSourceId === null) {
      setAnalysis(null);
      setActiveAnalysisRun(null);
      setStoppingRunId(null);
      setAnalysisLoading(false);
      return;
    }
    setAnalysis(null);
    setAnalysisLoading(true);
    setProblemCode(null);
    setResultDisposition(null);
    void window.staticComic
      .getSourceAnalysis({ sourceId: selectedSourceId })
      .then((result) => {
        if (analysisRequestRef.current !== requestId) {
          return;
        }
        if (!result.ok) {
          setProblemCode(result.problem.code);
          setAnalysis(null);
          return;
        }
        setAnalysis(result.value);
        setActiveAnalysisRun(activeScriptAnalysisRunForSnapshot(result.value));
        setSourcesSnapshot((current) =>
          current === null
            ? current
            : {
                ...current,
                sources: current.sources.map((source) =>
                  source.id === selectedSourceId
                    ? { ...source, analysisStatus: result.value.status }
                    : source,
                ),
              },
        );
        setProblemCode(scriptAnalysisProblemCodeForSnapshot(result.value));
        const narration =
          result.value.effectiveNarrationText ??
          result.value.analysis?.narrationText;
        if (narration !== undefined) {
          setDrafts((current) => ({
            ...current,
            [selectedSourceId]: current[selectedSourceId] ?? narration,
          }));
          setBaselines((current) => ({
            ...current,
            [selectedSourceId]: narration,
          }));
        }
      })
      .catch(() => {
        if (analysisRequestRef.current === requestId) {
          setAnalysis(null);
          setProblemCode("source.analysis_failed");
        }
      })
      .finally(() => {
        if (analysisRequestRef.current === requestId) {
          setAnalysisLoading(false);
        }
      });
  }, [projectRevision, selectedSourceId]);

  const sources = sourcesSnapshot?.sources ?? [];
  const selectedSource =
    sources.find(({ id }) => id === selectedSourceId) ?? null;
  const draftNarration =
    selectedSourceId === null ? "" : (drafts[selectedSourceId] ?? "");
  const baselineNarration =
    selectedSourceId === null ? "" : (baselines[selectedSourceId] ?? "");
  const scriptAnalysisOperationActive =
    running ||
    restoringLocally ||
    activeAnalysisRun !== null ||
    stoppingRunId !== null;

  const refreshSources = async (
    reportProblem = true,
  ): Promise<ProjectSourcesSnapshot | null> => {
    try {
      const result = await window.staticComic.getProjectSources();
      if (!result.ok) {
        if (reportProblem) {
          setProblemCode(result.problem.code);
        }
        return null;
      }
      setSourcesSnapshot(result.value);
      setSelectedSourceId((current) =>
        current !== null &&
        result.value.sources.some(({ id }) => id === current)
          ? current
          : (result.value.sources[0]?.id ?? null),
      );
      return result.value;
    } catch {
      if (reportProblem) {
        setProblemCode("source.list_failed");
      }
      return null;
    }
  };

  const applySourceAnalysisSnapshot = (
    sourceId: string,
    snapshot: SourceAnalysisSnapshot,
  ): void => {
    setAnalysis(snapshot);
    setProblemCode(scriptAnalysisProblemCodeForSnapshot(snapshot));
    setActiveAnalysisRun(activeScriptAnalysisRunForSnapshot(snapshot));
    setSourcesSnapshot((current) =>
      current === null
        ? current
        : {
            ...current,
            sources: current.sources.map((source) =>
              source.id === sourceId
                ? { ...source, analysisStatus: snapshot.status }
                : source,
            ),
          },
    );
  };

  const reloadSources = async (): Promise<ProjectSourcesSnapshot | null> => {
    const scriptOperationActive =
      importing || replacing || saving || scriptAnalysisOperationActive;
    if (scriptOperationActive) {
      return runProjectSourcesRefresh(
        "user_reload",
        scriptOperationActive,
        () => refreshSources(),
      );
    }
    setLoading(true);
    setProblemCode(null);
    try {
      return await runProjectSourcesRefresh(
        "user_reload",
        scriptOperationActive,
        () => refreshSources(),
      );
    } finally {
      setLoading(false);
    }
  };

  const importSource = async (): Promise<void> => {
    if (importing || replacing || saving || scriptAnalysisOperationActive) {
      return;
    }
    setImporting(true);
    setSavedNarrationSourceId(null);
    setProblemCode(null);
    setResultDisposition(null);
    try {
      const outcome = await runSourceScriptImport(
        refreshSources,
        (request) => window.staticComic.chooseAndImportSourceScript(request),
      );
      if (outcome.kind === "failed") {
        setProblemCode(outcome.problemCode);
        return;
      }
      if (outcome.kind === "imported") {
        analysisRequestRef.current += 1;
        setAnalysisLoading(false);
        setSourcesSnapshot(outcome.snapshot);
        setSelectedSourceId(outcome.selectedSourceId);
      }
    } catch {
      setProblemCode("source.import_failed");
    } finally {
      setImporting(false);
    }
  };

  const replaceSource = async (): Promise<void> => {
    if (
      selectedSource === null ||
      importing ||
      replacing ||
      saving ||
      scriptAnalysisOperationActive
    ) {
      return;
    }
    setReplacing(true);
    setSavedNarrationSourceId(null);
    setProblemCode(null);
    setResultDisposition(null);
    try {
      const outcome = await runDesktopCommandWithNarrationConfirmation(
        (confirmLockedMasterInvalidation) =>
          window.staticComic.chooseAndReplaceSourceScript({
            sourceId: selectedSource.id,
            expectedSourceSha256: selectedSource.sha256,
            ...(confirmLockedMasterInvalidation
              ? { confirmLockedMasterInvalidation: true }
              : {}),
          }),
        false,
        "replace_source",
        confirmLockedMasterInvalidation,
      );
      if (outcome.usedConfirmation) {
        consumeLockedMasterConfirmation();
      }
      const result = outcome.result;
      if (!result.ok) {
        if (result.problem.code !== "narration.confirmation_required") {
          setProblemCode(result.problem.code);
        }
        return;
      }
      if (result.value !== null) {
        setSourcesSnapshot(result.value);
        const replacement = result.value.sources.find(
          ({ id }) => id === selectedSource.id,
        );
        if (
          replacement !== undefined &&
          sourceReplacementChangedContent(selectedSource.sha256, replacement)
        ) {
          analysisRequestRef.current += 1;
          setAnalysisLoading(false);
          setAnalysis({
            sourceId: selectedSource.id,
            status: "stale",
            analysis: null,
            problem: null,
            agentRunAction: null,
          });
          setDrafts((current) => {
            const next = { ...current };
            delete next[selectedSource.id];
            return next;
          });
          setBaselines((current) => {
            const next = { ...current };
            delete next[selectedSource.id];
            return next;
          });
        }
      }
    } catch {
      consumeLockedMasterConfirmation();
      setProblemCode("source.replace_failed");
    } finally {
      setReplacing(false);
    }
  };

  const analyzeSource = async (
    intent: ScriptAnalysisRunIntent = { kind: "start" },
  ): Promise<void> => {
    if (
      selectedSource === null ||
      importing ||
      replacing ||
      saving ||
      scriptAnalysisOperationActive
    ) {
      return;
    }
    const previousAnalysis =
      analysis?.sourceId === selectedSource.id && analysis.analysis !== null
        ? analysis
        : null;
    const failedAnalysis: SourceAnalysisSnapshot = {
      sourceId: selectedSource.id,
      status: "failed",
      analysis: null,
      problem: null,
      agentRunAction: null,
    };
    const isLocalResume = intent.kind === "resume";
    const markSourceAnalysisFailed = (): void => {
      setSourcesSnapshot((current) =>
        current === null
          ? current
          : {
              ...current,
              sources: current.sources.map((source) =>
                source.id === selectedSource.id
                  ? { ...source, analysisStatus: "failed" }
                  : source,
              ),
            },
      );
    };
    analysisRequestRef.current += 1;
    setAnalysisLoading(false);
    setRunning(!isLocalResume);
    setRestoringLocally(isLocalResume);
    setSavedNarrationSourceId(null);
    setAnalysisPhase(null);
    setProblemCode(null);
    setResultDisposition(null);
    if (!isLocalResume) {
      setSourcesSnapshot((current) =>
        current === null
          ? current
          : {
              ...current,
              sources: current.sources.map((source) =>
                source.id === selectedSource.id
                  ? { ...source, analysisStatus: "running" }
                  : source,
              ),
            },
      );
    }
    try {
      const outcome = await runDesktopCommandWithNarrationConfirmation(
        (confirmLockedMasterInvalidation) =>
          runSourceAnalysisWithIntent(
            window.staticComic,
            {
              sourceId: selectedSource.id,
              expectedSourceSha256: selectedSource.sha256,
              intent,
              ...(confirmLockedMasterInvalidation
                ? { confirmLockedMasterInvalidation: true }
                : {}),
            },
          ),
        false,
        "script_analysis",
        confirmLockedMasterInvalidation,
      );
      if (outcome.usedConfirmation) {
        consumeLockedMasterConfirmation();
      }
      const result = outcome.result;
      if (!result.ok) {
        if (result.problem.code === "narration.confirmation_required") {
          setActiveAnalysisRun(null);
          setAnalysis(previousAnalysis);
          setSourcesSnapshot((current) =>
            current === null
              ? current
              : {
                  ...current,
                  sources: current.sources.map((source) =>
                    source.id === selectedSource.id
                      ? {
                          ...source,
                          analysisStatus: selectedSource.analysisStatus,
                        }
                      : source,
                  ),
                },
          );
          return;
        }
        const refreshed = await refreshSourceAnalysisAfterRunFailure(
          window.staticComic,
          selectedSource.id,
        );
        if (refreshed !== null) {
          applySourceAnalysisSnapshot(selectedSource.id, refreshed);
          if (refreshed.problem === null && refreshed.agentRunAction === null) {
            setProblemCode(result.problem.code);
          }
          await refreshSources(false);
          return;
        }
        setActiveAnalysisRun(null);
        setProblemCode(result.problem.code);
        setAnalysis(previousAnalysis ?? failedAnalysis);
        markSourceAnalysisFailed();
        return;
      }
      const nextAnalysis = result.value.snapshot;
      applySourceAnalysisSnapshot(selectedSource.id, nextAnalysis);
      setResultDisposition(result.value.resultDisposition);
      const narration =
        nextAnalysis.effectiveNarrationText ??
        nextAnalysis.analysis?.narrationText;
      if (narration !== undefined) {
        setDrafts((current) => {
          const currentDraft = current[selectedSource.id] ?? baselineNarration;
          return {
            ...current,
            [selectedSource.id]: reconcileNarrationDraft(
              currentDraft,
              baselineNarration,
              narration,
            ),
          };
        });
        setBaselines((current) => ({
          ...current,
          [selectedSource.id]: narration,
        }));
      }
      await refreshSources(false);
    } catch {
      consumeLockedMasterConfirmation();
      setActiveAnalysisRun(null);
      setProblemCode("source.analysis_failed");
      setAnalysis(previousAnalysis ?? failedAnalysis);
      markSourceAnalysisFailed();
    } finally {
      setRunning(false);
      setRestoringLocally(false);
      setAnalysisPhase(null);
    }
  };

  const cancelAnalysis = async (runId: string): Promise<void> => {
    if (
      selectedSource === null ||
      activeAnalysisRun?.sourceId !== selectedSource.id ||
      activeAnalysisRun.runId !== runId ||
      stoppingRunId !== null
    ) {
      return;
    }
    setStoppingRunId(runId);
    setProblemCode(null);
    setResultDisposition(null);
    try {
      const outcome = await cancelSourceAnalysisAndRefresh(
        window.staticComic,
        { sourceId: selectedSource.id, expectedRunId: runId },
      );
      if (outcome.kind === "failed") {
        setProblemCode(outcome.problemCode);
        return;
      }
      applySourceAnalysisSnapshot(selectedSource.id, outcome.snapshot);
      await refreshSources(false);
    } finally {
      setStoppingRunId((current) => (current === runId ? null : current));
    }
  };

  const saveNarration = async (): Promise<void> => {
    if (
      selectedSource === null ||
      sourcesSnapshot === null ||
      analysis?.analysis === null ||
      analysis?.analysis === undefined ||
      draftNarration === baselineNarration ||
      draftNarration.trim().length === 0 ||
      importing ||
      replacing ||
      saving ||
      scriptAnalysisOperationActive
    ) {
      return;
    }
    const sourceId = selectedSource.id;
    const narrationText = draftNarration;
    setSaving(true);
    setSavedNarrationSourceId(null);
    setProblemCode(null);
    try {
      const outcome = await runDesktopCommandWithNarrationConfirmation(
        (confirmLockedMasterInvalidation) =>
          window.staticComic.saveSourceNarration({
            sourceId,
            narrationText,
            expectedProjectRevision: sourcesSnapshot.revision,
            expectedSourceSha256: selectedSource.sha256,
            ...(confirmLockedMasterInvalidation
              ? { confirmLockedMasterInvalidation: true }
              : {}),
          }),
        false,
        "spoken_text",
        confirmLockedMasterInvalidation,
      );
      if (outcome.usedConfirmation) {
        consumeLockedMasterConfirmation();
      }
      const result = outcome.result;
      if (!result.ok) {
        if (result.problem.code !== "narration.confirmation_required") {
          setProblemCode(
            result.problem.code.startsWith("source.narration")
              ? result.problem.code
              : "source.narration_save_failed",
          );
        }
        return;
      }
      setSourcesSnapshot(result.value);
      setBaselines((current) => ({
        ...current,
        [sourceId]: reconcileCompletedNarrationSave(
          drafts[sourceId] ?? narrationText,
          narrationText,
        ).baselineNarration,
      }));
      setAnalysis((current) =>
        current?.sourceId === sourceId
          ? { ...current, effectiveNarrationText: narrationText }
          : current,
      );
      setSavedNarrationSourceId(sourceId);
    } catch {
      consumeLockedMasterConfirmation();
      setProblemCode("source.narration_save_failed");
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !event.metaKey ||
        event.key.toLowerCase() !== "s" ||
        selectedSource === null ||
        analysis?.analysis === null ||
        analysis?.analysis === undefined
      ) {
        return;
      }
      event.preventDefault();
      void saveNarration();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const stageState = scriptStageStateFor({
    sources,
    selectedSource,
    analysis,
    loading: loading || analysisLoading,
    running: scriptAnalysisOperationActive,
    problemCode,
  });

  return {
    projectRevision: currentNarrationProjectRevision(
      projectRevision,
      sourcesSnapshot?.revision ?? null,
    ),
    sources,
    selectedSource,
    selectedSourceId,
    analysis,
    draftNarration,
    dirty: draftNarration !== baselineNarration,
    hasUnsavedDrafts: hasUnsavedScriptDrafts(drafts, baselines),
    saved:
      savedNarrationSourceId === selectedSourceId &&
      draftNarration === baselineNarration,
    loading: loading || analysisLoading,
    importing,
    replacing,
    saving,
    running: scriptAnalysisOperationActive,
    restoringLocally,
    activeRunId: activeAnalysisRun?.runId ?? null,
    stopping:
      activeAnalysisRun !== null &&
      stoppingRunId === activeAnalysisRun.runId,
    analysisPhase,
    problemCode,
    resultDisposition,
    stageState,
    ...(sourcesSnapshot?.stageStates === undefined
      ? {}
      : { stageStates: sourcesSnapshot.stageStates }),
    importSource,
    refreshProjectSources: () =>
      runProjectSourcesRefresh(
        "narration_revision_sync",
        importing || replacing || saving || scriptAnalysisOperationActive,
        () => refreshSources(),
      ),
    reloadSources,
    replaceSource,
    selectSource: (sourceId) => {
      analysisRequestRef.current += 1;
      setAnalysisLoading(false);
      setSavedNarrationSourceId(null);
      setActiveAnalysisRun(null);
      setStoppingRunId(null);
      setSelectedSourceId(sourceId);
    },
    analyzeSource,
    cancelAnalysis,
    saveNarration,
    changeNarration: (value) => {
      if (selectedSourceId !== null) {
        setSavedNarrationSourceId(null);
        setDrafts((current) => ({
          ...current,
          [selectedSourceId]: value,
        }));
      }
    },
  };
}

export function scriptSourceSelectionAllowed(
  currentSourceId: string | null,
  nextSourceId: string,
  scriptAnalysisRunning: boolean,
): boolean {
  return !scriptAnalysisRunning || currentSourceId === nextSourceId;
}

export function projectScriptAnalysisProgressPhase(
  current: ScriptAnalysisProgressPhase | null,
  event: DesktopProductionEvent,
  selectedSourceId: string | null,
): ScriptAnalysisProgressPhase | null {
  if (selectedSourceId === null || event.sourceId !== selectedSourceId) {
    return current;
  }
  if (event.type === "script.analysis.progress" && event.phase !== undefined) {
    return event.phase;
  }
  switch (event.type) {
    case "script.analysis.cache_reused":
    case "script.analysis.completed":
    case "script.analysis.failed":
    case "script.analysis.cancelled":
      return null;
    default:
      return current;
  }
}

export interface ActiveScriptAnalysisRun {
  sourceId: string;
  runId: string;
}

export function activeScriptAnalysisRunForSnapshot(
  snapshot: SourceAnalysisSnapshot,
): ActiveScriptAnalysisRun | null {
  return snapshot.agentRunAction?.kind === "cancel"
    ? { sourceId: snapshot.sourceId, runId: snapshot.agentRunAction.runId }
    : null;
}

export function scriptAnalysisProblemCodeForSnapshot(
  snapshot: SourceAnalysisSnapshot,
): string | null {
  const problem = snapshot.problem;
  if (
    problem === null ||
    problem.code === "agent.batch_cancelled" ||
    problem.code === "agent.run_interrupted" ||
    problem.code === "script.analysis_resume_available" ||
    problem.messageKey === "script.analysis.cancelled" ||
    problem.messageKey === "script.analysis.interrupted" ||
    problem.messageKey === "script.analysis.resume_available"
  ) {
    return null;
  }
  return problem.code;
}

export function projectScriptAnalysisActiveRun(
  current: ActiveScriptAnalysisRun | null,
  event: DesktopProductionEvent,
  selectedSourceId: string | null,
): ActiveScriptAnalysisRun | null {
  if (selectedSourceId === null || event.sourceId !== selectedSourceId) {
    return current;
  }
  if (
    event.type === "script.analysis.started" &&
    event.runId !== undefined &&
    /^agent_run_[A-Za-z0-9_-]{1,150}$/u.test(event.runId)
  ) {
    return { sourceId: selectedSourceId, runId: event.runId };
  }
  if (
    current !== null &&
    event.runId === current.runId &&
    (event.type === "script.analysis.completed" ||
      event.type === "script.analysis.failed" ||
      event.type === "script.analysis.cancelled")
  ) {
    return null;
  }
  return current;
}

export function scriptStageStateFor(input: {
  sources: readonly SourceScriptProjection[];
  selectedSource: SourceScriptProjection | null;
  analysis: SourceAnalysisSnapshot | null;
  loading: boolean;
  running: boolean;
  problemCode: string | null;
}): StageState {
  if (input.running) {
    return "running";
  }
  if (input.problemCode !== null) {
    return "failed";
  }
  if (input.selectedSource !== null) {
    return input.analysis?.status ?? input.selectedSource.analysisStatus;
  }
  return "ready";
}

function stageNavigationBlocked(input: {
  storyboardDraftActive: boolean;
  storyboardOperationBusy: boolean;
  rhythmOperationBusy: boolean;
}): boolean {
  return input.storyboardDraftActive
    ? input.storyboardOperationBusy
    : input.rhythmOperationBusy;
}

export function useStoryboardApprovalTransition(
  projectRevision: string,
  selectImagesStage: (stage: "stage.images") => void,
): {
  candidateProjectRevision: string;
  approveAndOpenImages(
    approve: () => Promise<EpisodeStoryboardSnapshot | null>,
  ): Promise<boolean>;
} {
  const [approvalHandoff, setApprovalHandoff] = useState<{
    fromProjectRevision: string;
    approvedProjectRevision: string;
  } | null>(null);
  const handoffIsCurrent =
    approvalHandoff?.fromProjectRevision === projectRevision;
  useEffect(() => {
    if (approvalHandoff !== null && !handoffIsCurrent) {
      setApprovalHandoff(null);
    }
  }, [approvalHandoff, handoffIsCurrent]);
  const approveAndOpenImages = useCallback(
    async (
      approve: () => Promise<EpisodeStoryboardSnapshot | null>,
    ): Promise<boolean> => {
      const approved = await approve();
      if (approved === null) {
        return false;
      }
      setApprovalHandoff({
        fromProjectRevision: projectRevision,
        approvedProjectRevision: approved.projectRevision,
      });
      selectImagesStage("stage.images");
      return true;
    },
    [projectRevision, selectImagesStage],
  );
  return {
    candidateProjectRevision: handoffIsCurrent
      ? approvalHandoff.approvedProjectRevision
      : projectRevision,
    approveAndOpenImages,
  };
}

export type ProjectWorkspaceView =
  | "stage"
  | "library"
  | "settings";

interface ProjectNavigationProps {
  projectTitle: string;
  ratioLabel: string;
  workspaceView: ProjectWorkspaceView;
  consoleOpen: boolean;
  collapsed?: boolean;
  width?: number;
  onNavigate(view: ProjectWorkspaceView): void;
  onOpenProjectLibrary(): void;
  onToggleAgentConsole(): void;
  onToggleCollapsed?(): void;
  onResizeStart?(event: ReactPointerEvent<HTMLDivElement>): void;
  onResizeKeyDown?(event: ReactKeyboardEvent<HTMLDivElement>): void;
}

export function ProjectNavigation({
  projectTitle,
  ratioLabel,
  workspaceView,
  consoleOpen,
  collapsed = false,
  width,
  onNavigate,
  onOpenProjectLibrary,
  onToggleAgentConsole,
  onToggleCollapsed = () => undefined,
  onResizeStart,
  onResizeKeyDown,
}: ProjectNavigationProps) {
  return (
    <aside
      className={`project-sidebar${collapsed ? " is-collapsed" : ""}`}
      data-drawer="project-navigation"
      role="navigation"
      aria-label={text("project.navigation")}
      style={width === undefined ? undefined : { width }}
    >
      {collapsed ? (
        <button
          className="drawer-rail-toggle"
          type="button"
          aria-label={text("project.sidebarExpand")}
          aria-expanded="false"
          onClick={onToggleCollapsed}
        >
          <ChevronIcon direction="right" />
        </button>
      ) : (
        <div className="project-sidebar-content">
          <header className="project-sidebar-heading">
            <div>
              <p className="eyebrow">{text("project.overview")}</p>
              <h1>{projectTitle}</h1>
              <p className="project-ratio-label">{ratioLabel}</p>
            </div>
            <button
              className="drawer-toggle"
              type="button"
              aria-label={text("project.sidebarCollapse")}
              aria-expanded="true"
              onClick={onToggleCollapsed}
            >
              <ChevronIcon direction="left" />
            </button>
          </header>
          <ul className="project-navigation-list">
            <li className="project-navigation-action project-navigation-library">
              <button type="button" onClick={onOpenProjectLibrary}>
                {text("project.library")}
              </button>
            </li>
            <li
              className={`project-navigation-action${
                workspaceView === "stage" ? " is-current" : ""
              }`}
            >
              <button
                type="button"
                aria-current={workspaceView === "stage" ? "page" : undefined}
                onClick={() => onNavigate("stage")}
              >
                {text("project.current")}
              </button>
            </li>
            <li
              className={`project-navigation-action${
                workspaceView === "library" ? " is-current" : ""
              }`}
            >
              <button
                type="button"
                aria-current={
                  workspaceView === "library" ? "page" : undefined
                }
                onClick={() => onNavigate("library")}
              >
                {text("project.characterLibrary")}
              </button>
            </li>
            <li className="project-navigation-action">
              <button
                type="button"
                aria-expanded={consoleOpen}
                aria-controls="agent-console"
                onClick={onToggleAgentConsole}
              >
                {text("settings.agents")}
              </button>
            </li>
            <li
              className={`project-navigation-action${
                workspaceView === "settings" ? " is-current" : ""
              }`}
            >
              <button
                type="button"
                aria-current={
                  workspaceView === "settings" ? "page" : undefined
                }
                onClick={() => onNavigate("settings")}
              >
                {text("project.settings")}
              </button>
            </li>
          </ul>
          {onResizeStart === undefined ? null : (
            <div
              className="panel-resize-handle panel-resize-handle-sidebar"
              role="separator"
              aria-label={text("project.sidebarResize")}
              aria-orientation="vertical"
              aria-valuemin={sidebarWidths.minimum}
              aria-valuemax={sidebarWidths.maximum}
              aria-valuenow={width ?? sidebarWidths.initial}
              tabIndex={0}
              onPointerDown={onResizeStart}
              onKeyDown={onResizeKeyDown}
            />
          )}
        </div>
      )}
    </aside>
  );
}

function ProjectWorkspace({
  snapshot,
  projectProblemCode,
  engineProblemCode,
  recoveringEngine,
  onRetryEngine,
  onReopenProject,
  onOpenProjectLibrary,
}: ProjectWorkspaceProps) {
  const [selectedStage, setSelectedStage] = useState<StageKey>("stage.script");
  const [workspaceView, setWorkspaceView] =
    useState<ProjectWorkspaceView>("stage");
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [agentInstallationRevision, setAgentInstallationRevision] =
    useState(0);
  const [sidebarWidth, setSidebarWidth] = useState<number>(
    sidebarWidths.initial,
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [inspectorWidth, setInspectorWidth] = useState<number>(
    inspectorWidths.initial,
  );
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const candidateImagesFailures = useCandidateImagesFailureNoticeQueue();
  const enqueueCandidateImagesFailure = candidateImagesFailures.enqueue;
  const panelResizeRef = useRef<{
    panel: ResizablePanel;
    startX: number;
    startWidth: number;
  } | null>(null);

  const beginPanelResize = useCallback(
    (panel: ResizablePanel, event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      panelResizeRef.current = {
        panel,
        startX: event.clientX,
        startWidth: panel === "sidebar" ? sidebarWidth : inspectorWidth,
      };
      document.body.dataset.panelResizing = panel;
    },
    [inspectorWidth, sidebarWidth],
  );

  const onPanelResizeKeyDown = useCallback(
    (panel: ResizablePanel, event: ReactKeyboardEvent<HTMLDivElement>) => {
      const widths = panel === "sidebar" ? sidebarWidths : inspectorWidths;
      const currentWidth = panel === "sidebar" ? sidebarWidth : inspectorWidth;
      const direction =
        event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      const nextWidth =
        direction === 0
          ? event.key === "Home"
            ? widths.minimum
            : event.key === "End"
              ? widths.maximum
              : null
          : clampPanelWidth(
              currentWidth + direction * widths.step,
              widths.minimum,
              widths.maximum,
            );
      if (nextWidth === null) {
        return;
      }
      event.preventDefault();
      if (panel === "sidebar") {
        setSidebarWidth(nextWidth);
      } else {
        setInspectorWidth(nextWidth);
      }
    },
    [inspectorWidth, sidebarWidth],
  );

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const resize = panelResizeRef.current;
      if (resize === null) {
        return;
      }
      const widths =
        resize.panel === "sidebar" ? sidebarWidths : inspectorWidths;
      const delta =
        resize.panel === "sidebar"
          ? event.clientX - resize.startX
          : resize.startX - event.clientX;
      const nextWidth = clampPanelWidth(
        resize.startWidth + delta,
        widths.minimum,
        widths.maximum,
      );
      if (resize.panel === "sidebar") {
        setSidebarWidth(nextWidth);
      } else {
        setInspectorWidth(nextWidth);
      }
    };
    const endResize = () => {
      panelResizeRef.current = null;
      delete document.body.dataset.panelResizing;
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", endResize);
    window.addEventListener("pointercancel", endResize);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", endResize);
      window.removeEventListener("pointercancel", endResize);
      endResize();
    };
  }, []);
  const narrationInvalidation = useNarrationInvalidationConfirmation();
  const narrationSubmissionUncertain =
    useNarrationSubmissionUncertainConfirmation();
  const scriptWorkspace = useScriptWorkspace(
    snapshot.revision,
    narrationInvalidation.confirm,
    narrationInvalidation.consume,
  );
  const storyboardApprovalTransition = useStoryboardApprovalTransition(
    scriptWorkspace.projectRevision,
    setSelectedStage,
  );
  const narrationWorkspace = useNarrationWorkspace({
    projectId: snapshot.project.id,
    projectRevision: scriptWorkspace.projectRevision,
    selectedSource: scriptWorkspace.selectedSource,
    confirmLockedMasterInvalidation: narrationInvalidation.confirm,
    consumeLockedMasterConfirmation: narrationInvalidation.consume,
    onProjectStateChanged: scriptWorkspace.refreshProjectSources,
  });
  useEffect(() => {
    narrationSubmissionUncertain.cancel();
  }, [
    narrationSubmissionUncertain.cancel,
    scriptWorkspace.projectRevision,
    scriptWorkspace.selectedSource?.id,
    snapshot.project.id,
  ]);
  const characterWorkspace = useCharacterDesignWorkspace({
    projectRevision: scriptWorkspace.projectRevision,
    selectedSource: scriptWorkspace.selectedSource,
    onProjectStateChanged: async () => {
      await scriptWorkspace.reloadSources();
    },
  });
  const characterLibraryWorkspace = useCharacterLibraryWorkspace({
    selectedSourceId: scriptWorkspace.selectedSourceId,
    onCharacterDesignsChanged: async () => {
      await Promise.all([
        characterWorkspace.reload(),
        scriptWorkspace.refreshProjectSources(),
      ]);
    },
  });
  const episodeWorkspace = useEpisodeTimelineWorkspace({
    projectRevision: scriptWorkspace.projectRevision,
    selectedSource: scriptWorkspace.selectedSource,
    onProjectStateChanged: async () => {
      return scriptWorkspace.refreshProjectSources();
    },
  });
  const rhythmWorkspace = useRhythmWorkspace({
    episodeId: episodeWorkspace.review?.episode.id ?? null,
    projectRevision:
      episodeWorkspace.review?.projectRevision ??
      scriptWorkspace.projectRevision,
    timelineRevision: episodeWorkspace.review?.timelineRevision ?? null,
    timelineDurationFrames:
      episodeWorkspace.review?.episode.actualDurationFrames ?? null,
    onProjectStateChanged: scriptWorkspace.refreshProjectSources,
  });
  const storyboardWorkspace = useStoryboardWorkspace({
    projectRevision:
      episodeWorkspace.review?.projectRevision ??
      scriptWorkspace.projectRevision,
    selectedEpisodeId: episodeWorkspace.selectedEpisodeId,
    timelineRevision: episodeWorkspace.review?.timelineRevision ?? null,
    onProjectStateChanged: async () => {
      await scriptWorkspace.refreshProjectSources();
    },
  });
  const candidateImagesWorkspace = useCandidateImagesWorkspace({
    projectId: snapshot.project.id,
    projectRevision: storyboardApprovalTransition.candidateProjectRevision,
    selectedEpisodeId: episodeWorkspace.selectedEpisodeId,
    onProjectStateChanged: async () => {
      await scriptWorkspace.refreshProjectSources();
    },
    onFailureNotice: enqueueCandidateImagesFailure,
  });
  useCandidateImagesFailureProjection(
    candidateImagesWorkspace.snapshot,
    candidateImagesWorkspace.operation,
    candidateImagesFailures,
  );
  const finalSelectionAuthority = finalSelectionAuthorityFor(
    candidateImagesWorkspace.snapshot,
    episodeWorkspace.selectedEpisodeId,
  );
  const episodeProblemCode = episodeReviewProblemForRhythm(
    episodeWorkspace.problemCode,
    episodeWorkspace.problemContext,
  );
  const rhythmOperationBusy =
    rhythmWorkspace.importing ||
    rhythmWorkspace.saving ||
    rhythmWorkspace.generating;
  const storyboardOperationBusy =
    storyboardWorkspace.loading || storyboardWorkspace.operation !== null;
  const storyboardDraftActive =
    workspaceView === "stage" && selectedStage === "stage.storyboard";
  const isCharacterWorkspace =
    workspaceView === "stage" && selectedStage === "stage.characters";
  const isCharacterLibraryWorkspace = workspaceView === "library";
  const disableStageNavigation = stageNavigationBlocked({
    storyboardDraftActive,
    storyboardOperationBusy,
    rhythmOperationBusy,
  });
  const continueAfterWorkspaceDraftDiscard = (continueAction: () => void) => {
    if (storyboardDraftActive) {
      if (storyboardOperationBusy) {
        return false;
      }
      return requestStoryboardDraftDiscard({
        draftDirty: storyboardWorkspace.draftDirty,
        confirmDiscard: (message) => window.confirm(message),
        discardDraft: storyboardWorkspace.discardDraft,
        continueAction,
      });
    }
    if (rhythmOperationBusy) {
      return false;
    }
    return requestRhythmDraftDiscard({
      planDirty: rhythmWorkspace.planDirty,
      confirmDiscard: (message) => window.confirm(message),
      discardPlan: rhythmWorkspace.discardPlan,
      continueAction,
    });
  };
  const navigateWorkspaceWithDraftProtection = (
    nextView: typeof workspaceView,
  ) => {
    if (workspaceView === nextView) {
      return false;
    }
    return continueAfterWorkspaceDraftDiscard(() =>
      setWorkspaceView(nextView),
    );
  };
  const selectStageWithDraftProtection = (stage: StageKey) => {
    if (workspaceView === "stage" && selectedStage === stage) {
      return false;
    }
    return continueAfterWorkspaceDraftDiscard(() => {
      setSelectedStage(stage);
      setWorkspaceView("stage");
    });
  };
  const reopenProjectWithDraftProtection = () => {
    requestScriptDraftDiscard({
      draftDirty: scriptWorkspace.hasUnsavedDrafts,
      confirmDiscard: (message) => window.confirm(message),
      continueAction: () =>
        continueAfterWorkspaceDraftDiscard(onReopenProject),
    });
  };
  const openProjectLibraryWithDraftProtection = () => {
    requestScriptDraftDiscard({
      draftDirty: scriptWorkspace.hasUnsavedDrafts,
      confirmDiscard: (message) => window.confirm(message),
      confirmationMessage: text("project.library.discardConfirmation"),
      continueAction: () =>
        continueAfterWorkspaceDraftDiscard(onOpenProjectLibrary),
    });
  };
  const selectSourceWithDraftProtection = (sourceId: string) => {
    if (
      !scriptSourceSelectionAllowed(
        scriptWorkspace.selectedSourceId,
        sourceId,
        scriptWorkspace.running,
      ) ||
      scriptWorkspace.selectedSourceId === sourceId
    ) {
      return;
    }
    continueAfterWorkspaceDraftDiscard(() =>
      scriptWorkspace.selectSource(sourceId),
    );
  };
  const selectEpisodeWithDraftProtection = (episodeId: string) => {
    if (episodeWorkspace.selectedEpisodeId === episodeId) {
      return;
    }
    continueAfterWorkspaceDraftDiscard(() =>
      episodeWorkspace.selectEpisode(episodeId),
    );
  };
  const selectStoryboardShotWithDraftProtection = (shotId: string) => {
    if (storyboardOperationBusy) {
      return false;
    }
    return requestStoryboardShotChange({
      draftDirty: storyboardWorkspace.draftDirty,
      currentShotId: storyboardWorkspace.selectedShotId,
      nextShotId: shotId,
      confirmDiscard: (message) => window.confirm(message),
      discardDraft: storyboardWorkspace.discardDraft,
      selectShot: storyboardWorkspace.selectShot,
    });
  };
  const reloadAfterAgentProfileChange = () => {
    void reloadAgentAffectedWorkspaces({
      reloadSources: scriptWorkspace.reloadSources,
      reloadCharacters: characterWorkspace.reload,
      reloadEpisodes: episodeWorkspace.reload,
      reloadStoryboard: storyboardWorkspace.reload,
    });
  };
  const rhythmEpisodeOptions =
    episodeWorkspace.index?.sources
      .find(({ sourceId }) => sourceId === scriptWorkspace.selectedSourceId)
      ?.episodes.map((episode) => ({
        id: episode.id,
        label: text("episode.item").replace(
          "{ordinal}",
          String(episode.ordinal).padStart(2, "0"),
        ),
      })) ?? [];
  const ratioLabel =
    snapshot.project.primaryAspectRatio === "9:16"
      ? text("project.ratio.vertical")
      : text("project.ratio.horizontal");

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.metaKey) {
        return;
      }
      if (event.key === ",") {
        event.preventDefault();
        navigateWorkspaceWithDraftProtection("settings");
        return;
      }
      const stageIndex = Number(event.key) - 1;
      const stage = Number.isInteger(stageIndex)
        ? stages[stageIndex]
        : undefined;
      if (stage !== undefined) {
        event.preventDefault();
        selectStageWithDraftProtection(stage);
        return;
      }
      if (event.key.toLowerCase() === "j") {
        event.preventDefault();
        setConsoleOpen((open) => !open);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    rhythmOperationBusy,
    rhythmWorkspace.discardPlan,
    rhythmWorkspace.planDirty,
    selectedStage,
    storyboardOperationBusy,
    storyboardWorkspace.discardDraft,
    storyboardWorkspace.draftDirty,
    workspaceView,
  ]);

  useEffect(() => {
    narrationInvalidation.consume();
  }, [narrationInvalidation.consume, scriptWorkspace.selectedSourceId]);

  return (
    <AppShell view="project" workspaceView={workspaceView}>
      <WindowHeader
        context={snapshot.project.title}
        subtitle={text("app.local")}
      />
      <main
        className="project-layout"
        aria-label={text("project.workspaceLabel")}
      >
        <ProjectNavigation
          projectTitle={snapshot.project.title}
          ratioLabel={ratioLabel}
          workspaceView={workspaceView}
          consoleOpen={consoleOpen}
          collapsed={sidebarCollapsed}
          width={sidebarCollapsed ? collapsedPanelWidth : sidebarWidth}
          onNavigate={navigateWorkspaceWithDraftProtection}
          onOpenProjectLibrary={openProjectLibraryWithDraftProtection}
          onToggleAgentConsole={() => setConsoleOpen((open) => !open)}
          onToggleCollapsed={() =>
            setSidebarCollapsed((collapsed) => !collapsed)
          }
          onResizeStart={(event) => beginPanelResize("sidebar", event)}
          onResizeKeyDown={(event) =>
            onPanelResizeKeyDown("sidebar", event)
          }
        />
        <section className="project-main">
          <StageRail
            {...(workspaceView === "stage" ? { selectedStage } : {})}
            disabled={disableStageNavigation}
            scriptState={scriptWorkspace.stageState}
            {...(scriptWorkspace.stageStates === undefined
              ? {}
              : { stageStates: scriptWorkspace.stageStates })}
            onSelectStage={selectStageWithDraftProtection}
          />
          <div className="engine-notice-slot">
            {projectProblemCode !== null ? (
              <ProblemAlert
                code={projectProblemCode}
                context="open"
                action={{
                  label: text(
                    isProjectCatalogProblemCode(projectProblemCode)
                      ? "project.library"
                      : "action.reopenProject",
                  ),
                  onClick: isProjectCatalogProblemCode(projectProblemCode)
                    ? openProjectLibraryWithDraftProtection
                    : reopenProjectWithDraftProtection,
                }}
              />
            ) : null}
            {engineProblemCode !== null ? (
              <EngineProblemAlert
                code={engineProblemCode}
                recovering={recoveringEngine}
                onRetry={onRetryEngine}
              />
            ) : null}
          </div>
          <div
            className="project-workspace-surface"
            key={`${workspaceView}:${selectedStage}`}
            data-stage={
              workspaceView === "stage" ? selectedStage : workspaceView
            }
          >
            {workspaceView === "settings" ? (
            <SecretSettings
              onAgentProfileChanged={reloadAfterAgentProfileChange}
              onAgentInstallationChanged={() =>
                setAgentInstallationRevision((current) => current + 1)
              }
            />
          ) : isCharacterLibraryWorkspace ? (
            <CharacterLibraryWorkspace
              sourceOptions={scriptWorkspace.sources.map((source) => ({
                id: source.id,
                label: source.originalFilename,
              }))}
              selectedSourceId={scriptWorkspace.selectedSourceId}
              characterDesigns={characterWorkspace.snapshot}
              snapshot={characterLibraryWorkspace.snapshot}
              loading={characterLibraryWorkspace.loading}
              operation={characterLibraryWorkspace.operation}
              problemCode={characterLibraryWorkspace.problemCode}
              onSelectSource={selectSourceWithDraftProtection}
              onChooseDirectory={() =>
                void characterLibraryWorkspace.chooseDirectory()
              }
              onOpenDirectory={() =>
                void characterLibraryWorkspace.openDirectory()
              }
              onReload={() => void characterLibraryWorkspace.reload()}
              onPublish={(characterDesignId, name) =>
                void characterLibraryWorkspace.publish(characterDesignId, name)
              }
              onRename={(entryId, name) =>
                void characterLibraryWorkspace.rename(entryId, name)
              }
              onImport={(entryId) =>
                void characterLibraryWorkspace.importEntry(entryId)
              }
            />
          ) : isCharacterWorkspace ? (
            <CharacterDesignWorkspace
              sourceOptions={scriptWorkspace.sources.map((source) => ({
                id: source.id,
                label: source.originalFilename,
              }))}
              selectedSourceId={scriptWorkspace.selectedSourceId}
              snapshot={characterWorkspace.snapshot}
              loading={characterWorkspace.loading}
              running={characterWorkspace.running}
              mutating={characterWorkspace.mutating}
              sourceSelectionDisabled={scriptWorkspace.running}
              generationReady={
                scriptWorkspace.selectedSource?.analysisStatus === "complete"
              }
              problemCode={characterWorkspace.problemCode}
              invalidation={characterWorkspace.invalidation}
              selectedIdentity={characterWorkspace.selectedIdentity}
              referencePreviews={characterWorkspace.referencePreviews}
              onSelectSource={selectSourceWithDraftProtection}
              onGenerate={() => void characterWorkspace.generate()}
              onCreateManual={(draft) =>
                void characterWorkspace.createManual(draft)
              }
              onReload={() => void characterWorkspace.reload()}
              onOpenSettings={() =>
                navigateWorkspaceWithDraftProtection("settings")
              }
              onChange={(change) => void characterWorkspace.change(change)}
              onImportReference={(characterDesignId) =>
                void characterWorkspace.importReference(characterDesignId)
              }
              onGenerateReference={(characterDesignId) =>
                void characterWorkspace.generateReference(characterDesignId)
              }
              onContinueReference={(characterDesignId) =>
                void characterWorkspace.continueReference(characterDesignId)
              }
              onAbandonReference={(characterDesignId) =>
                void characterWorkspace.abandonReference(characterDesignId)
              }
              onRetryReferencePreviews={
                characterWorkspace.retryReferencePreviews
              }
              onSelectIdentity={characterWorkspace.selectIdentity}
            />
          ) : workspaceView === "stage" &&
            selectedStage === "stage.episodes" ? (
            <EpisodeTimelineWorkspace
              sourceOptions={scriptWorkspace.sources.map((source) => ({
                id: source.id,
                label: source.originalFilename,
              }))}
              selectedSourceId={scriptWorkspace.selectedSourceId}
              index={episodeWorkspace.index}
              review={episodeWorkspace.review}
              selectedEpisodeId={episodeWorkspace.selectedEpisodeId}
              selectedSubtitleId={episodeWorkspace.selectedSubtitleId}
              loading={episodeWorkspace.loading}
              reviewLoading={episodeWorkspace.reviewLoading}
              running={episodeWorkspace.running}
              saving={episodeWorkspace.saving}
              sourceSelectionDisabled={scriptWorkspace.running}
              problemCode={episodeWorkspace.problemCode}
              problemContext={episodeWorkspace.problemContext}
              onSelectSource={selectSourceWithDraftProtection}
              onSelectEpisode={selectEpisodeWithDraftProtection}
              onSelectSubtitle={episodeWorkspace.selectSubtitle}
              onGenerate={() => void episodeWorkspace.run()}
              onReload={() => void episodeWorkspace.reload()}
            />
          ) : selectedStage === "stage.script" ? (
            <ScriptWorkspaceView
              sources={scriptWorkspace.sources}
              selectedSourceId={scriptWorkspace.selectedSourceId}
              analysis={scriptWorkspace.analysis}
              draftNarration={scriptWorkspace.draftNarration}
              dirty={scriptWorkspace.dirty}
              saved={scriptWorkspace.saved}
              loading={scriptWorkspace.loading}
              importing={scriptWorkspace.importing}
              replacing={scriptWorkspace.replacing}
              saving={scriptWorkspace.saving}
              running={scriptWorkspace.running}
              restoringLocally={scriptWorkspace.restoringLocally}
              activeRunId={scriptWorkspace.activeRunId}
              stopping={scriptWorkspace.stopping}
              analysisPhase={scriptWorkspace.analysisPhase}
              problemCode={scriptWorkspace.problemCode}
              resultDisposition={scriptWorkspace.resultDisposition}
              onImport={() => void scriptWorkspace.importSource()}
              onRetryLoad={() => void scriptWorkspace.reloadSources()}
              onReplace={() => void scriptWorkspace.replaceSource()}
              onSelectSource={selectSourceWithDraftProtection}
              onAnalyze={(intent) =>
                void scriptWorkspace.analyzeSource(intent)
              }
              onCancel={(runId) =>
                void scriptWorkspace.cancelAnalysis(runId)
              }
              onSaveNarration={() => void scriptWorkspace.saveNarration()}
              onOpenSettings={() =>
                navigateWorkspaceWithDraftProtection("settings")
              }
              onReopenProject={reopenProjectWithDraftProtection}
              onChangeNarration={scriptWorkspace.changeNarration}
            />
          ) : selectedStage === "stage.voice" ? (
            <NarrationWorkspace
              snapshot={narrationWorkspace.snapshot}
              settings={narrationWorkspace.settings}
              voiceOptions={narrationWorkspace.voiceOptions}
              voiceCatalogLoading={narrationWorkspace.voiceCatalogLoading}
              voiceCatalogProblemCode={
                narrationWorkspace.voiceCatalogProblemCode
              }
              onReloadVoiceCatalog={() =>
                narrationWorkspace.reloadVoiceCatalog()
              }
              onAssignVoiceGender={(voiceId, gender) =>
                narrationWorkspace.assignVoiceGender(voiceId, gender)
              }
              voicePreviewUrl={narrationWorkspace.voicePreviewUrl}
              voicePreviewVoiceId={narrationWorkspace.voicePreviewVoiceId}
              voicePreviewLoadingId={narrationWorkspace.voicePreviewLoadingId}
              voicePreviewProblemCode={
                narrationWorkspace.voicePreviewProblemCode
              }
              onPreviewVoice={(voiceId) =>
                narrationWorkspace.previewVoice(voiceId)
              }
              sourceOptions={scriptWorkspace.sources.map((source) => ({
                id: source.id,
                label: source.originalFilename,
              }))}
              selectedSourceId={scriptWorkspace.selectedSourceId}
              scriptAnalysisCurrent={
                scriptWorkspace.selectedSource?.analysisStatus === "complete"
              }
              previewUrl={narrationWorkspace.previewUrl}
              draftAudioUrl={narrationWorkspace.draftAudioUrl}
              draftAudioEnvelope={narrationWorkspace.draftAudioEnvelope}
              draftSpeedRatio={narrationWorkspace.draftSpeedRatio}
              retimingDraft={narrationWorkspace.retimingDraft}
              onChangeDraftSpeedRatio={
                narrationWorkspace.changeDraftSpeedRatio
              }
              onRetimeDraft={() => void narrationWorkspace.retimeDraft()}
              pronunciationDictionaryDirty={
                narrationWorkspace.pronunciationDictionaryDirty
              }
              savingPronunciationDictionary={
                narrationWorkspace.savingPronunciationDictionary
              }
              problemCode={narrationWorkspace.problemCode}
              recoveryOnly={narrationWorkspace.revisionSyncRequired}
              disabled={
                narrationWorkspace.loading ||
                scriptWorkspace.running ||
                scriptWorkspace.selectedSource === null
              }
              onSelectSource={selectSourceWithDraftProtection}
              onOpenScript={() =>
                selectStageWithDraftProtection("stage.script")
              }
              onOpenSettings={() =>
                navigateWorkspaceWithDraftProtection("settings")
              }
              onSavePronunciationDictionary={() =>
                void narrationWorkspace.savePronunciationDictionary()
              }
              onChangeSettings={(
                settings,
                { confirmLockedMasterInvalidation },
              ) =>
                narrationWorkspace.changeSettings(
                  settings,
                  confirmLockedMasterInvalidation,
                )
              }
              onPreview={() => void narrationWorkspace.preview()}
              onReload={() => void narrationWorkspace.reload()}
              onGenerate={({ confirmLockedMasterInvalidation }) =>
                void narrationWorkspace.generate(
                  confirmLockedMasterInvalidation,
                )
              }
              onCancel={() => void narrationWorkspace.cancel()}
              onRetry={({
                confirmLockedMasterInvalidation,
                confirmedUncertainGenerationId,
              }) =>
                void narrationWorkspace.retry(
                  confirmLockedMasterInvalidation,
                  confirmedUncertainGenerationId,
                )
              }
              onLock={() => void narrationWorkspace.lock()}
              onConfirmLockedMasterInvalidation={
                narrationInvalidation.confirm
              }
              onConfirmUncertainSubmission={
                narrationSubmissionUncertain.confirm
              }
            />
          ) : selectedStage === "stage.rhythm" ? (
            <RhythmWorkspace
              snapshot={rhythmWorkspace.snapshot}
              episodeOptions={rhythmEpisodeOptions}
              selectedEpisodeId={episodeWorkspace.selectedEpisodeId}
              narrationSegments={
                episodeWorkspace.review?.narrationSegments ?? []
              }
              timelineDurationFrames={
                episodeWorkspace.review?.episode.actualDurationFrames ?? null
              }
              selectedClipId={rhythmWorkspace.selectedClipId}
              auditioningTrackId={rhythmWorkspace.auditioningTrackId}
              auditioningRoughMix={rhythmWorkspace.auditioningRoughMix}
              auditionUrl={rhythmWorkspace.auditionUrl}
              loading={
                episodeWorkspace.reviewLoading || rhythmWorkspace.loading
              }
              importing={rhythmWorkspace.importing}
              saving={rhythmWorkspace.saving}
              generating={rhythmWorkspace.generating}
              planDirty={rhythmWorkspace.planDirty}
              problemCode={rhythmWorkspace.problemCode}
              episodeProblemCode={episodeProblemCode}
              showInspector={false}
              onImport={() => void rhythmWorkspace.importTrack()}
              onSelectEpisode={selectEpisodeWithDraftProtection}
              onReload={() =>
                continueAfterWorkspaceDraftDiscard(() => {
                  void reloadRhythmWorkspace({
                    episodeProblemCode,
                    reloadEpisode: episodeWorkspace.reload,
                    reloadRhythm: rhythmWorkspace.reload,
                  });
                })
              }
              onReopenProject={reopenProjectWithDraftProtection}
              onSelectClip={rhythmWorkspace.selectClip}
              onAddTrack={rhythmWorkspace.addTrack}
              onMoveClip={rhythmWorkspace.moveClip}
              onRemoveClip={rhythmWorkspace.removeClip}
              onChangeClip={rhythmWorkspace.changeClip}
              onChangeDucking={rhythmWorkspace.changeDucking}
              onChangeSnapTolerance={
                rhythmWorkspace.changeSnapTolerance
              }
              onAudition={(trackId) =>
                void rhythmWorkspace.auditionTrack(trackId)
              }
              onAuditionRoughMix={() =>
                void rhythmWorkspace.auditionRoughMix()
              }
              onStopAudition={rhythmWorkspace.stopAudition}
              onSavePlan={() => void rhythmWorkspace.savePlan()}
              onAnalyzeNarration={() =>
                void rhythmWorkspace.analyzeNarration()
              }
              onGenerate={() => void rhythmWorkspace.generate()}
            />
          ) : selectedStage === "stage.storyboard" ? (
            <StoryboardWorkspace
              snapshot={storyboardWorkspace.snapshot}
              episodeOptions={rhythmEpisodeOptions}
              selectedEpisodeId={episodeWorkspace.selectedEpisodeId}
              selectedShotId={storyboardWorkspace.selectedShotId}
              draftDirty={storyboardWorkspace.draftDirty}
              loading={
                episodeWorkspace.reviewLoading || storyboardWorkspace.loading
              }
              operation={storyboardWorkspace.operation}
              problemCode={storyboardWorkspace.problemCode}
              problemContext={storyboardWorkspace.problemContext}
              onSelectEpisode={selectEpisodeWithDraftProtection}
              onSelectShot={selectStoryboardShotWithDraftProtection}
              onGenerate={(approvalMode) =>
                void storyboardWorkspace.generate(approvalMode)
              }
              onReload={() => void storyboardWorkspace.reload()}
              onReopenProject={reopenProjectWithDraftProtection}
              onOpenSettings={() =>
                navigateWorkspaceWithDraftProtection("settings")
              }
              onRetryShot={(shotId) =>
                void storyboardWorkspace.retryShot(shotId)
              }
              onApprove={() =>
                void storyboardApprovalTransition.approveAndOpenImages(
                  storyboardWorkspace.approve,
                )
              }
            />
          ) : selectedStage === "stage.images" ? (
            <CandidateImagesWorkspace
              projectId={snapshot.project.id}
              snapshot={candidateImagesWorkspace.snapshot}
              episodeOptions={rhythmEpisodeOptions}
              selectedEpisodeId={episodeWorkspace.selectedEpisodeId}
              loading={candidateImagesWorkspace.loading}
              operation={candidateImagesWorkspace.operation}
              stopping={candidateImagesWorkspace.stopping}
              problemCode={candidateImagesWorkspace.problemCode}
              problemContext={candidateImagesWorkspace.problemContext}
              onSelectEpisode={selectEpisodeWithDraftProtection}
              onChangeProjectImageModel={(model) =>
                void candidateImagesWorkspace.updateModel(model)
              }
              onCompilePrompts={() =>
                void candidateImagesWorkspace.compilePrompts()
              }
              onOpenAgentSettings={() =>
                navigateWorkspaceWithDraftProtection("settings")
              }
              onGenerate={() => void candidateImagesWorkspace.generate()}
              onStop={() => void candidateImagesWorkspace.stopGeneration()}
              onOpenBrowser={() =>
                void candidateImagesWorkspace.openBrowser()
              }
              onContinue={() =>
                void candidateImagesWorkspace.continueGeneration()
              }
              onReload={() => void candidateImagesWorkspace.reload()}
              onReopenProject={reopenProjectWithDraftProtection}
              onRetryFailures={() =>
                void candidateImagesWorkspace.retryFailures()
              }
              onRetryShot={(shotId) =>
                void candidateImagesWorkspace.retryShot(shotId)
              }
              onRegenerateShot={(shotId) =>
                void candidateImagesWorkspace.regenerateShot(shotId)
              }
              onSelectCandidate={(shotId, candidateId) =>
                void candidateImagesWorkspace.selectCandidate(
                  shotId,
                  candidateId,
                )
              }
            />
          ) : selectedStage === "stage.final" ? (
            <FinalWorkspaceStageBoundary
              workspaceView={workspaceView}
              selectedStage={selectedStage}
              episodeId={episodeWorkspace.selectedEpisodeId}
              projectRevision={
                candidateImagesWorkspace.snapshot?.projectRevision ??
                episodeWorkspace.review?.projectRevision ??
                scriptWorkspace.projectRevision
              }
              candidateManifestRevision={
                finalSelectionAuthority.candidateManifestRevision
              }
              selectionManifestRevision={
                finalSelectionAuthority.selectionManifestRevision
              }
              candidateImagesLoading={candidateImagesWorkspace.loading}
              onProjectStateChanged={async () => {
                await scriptWorkspace.refreshProjectSources();
              }}
              onOpenProjectLibrary={openProjectLibraryWithDraftProtection}
            />
          ) : (
            <section
              className="project-stage"
              aria-labelledby="project-stage-title"
            >
              <div className="stage-workspace-copy">
                <p className="eyebrow">{text("status.notStarted")}</p>
                <h2 id="project-stage-title">{text(selectedStage)}</h2>
                <p>{text("project.stageUnavailable")}</p>
              </div>
            </section>
            )}
          </div>
          <AgentConsole
            open={consoleOpen}
            installationRevision={agentInstallationRevision}
            onToggle={() => setConsoleOpen((open) => !open)}
          />
        </section>
        <aside
          className={`project-inspector${
            inspectorCollapsed ? " is-collapsed" : ""
          }`}
          data-drawer="project-inspector"
          aria-label={text("project.inspector")}
          style={{
            width: inspectorCollapsed ? collapsedPanelWidth : inspectorWidth,
            flexBasis: inspectorCollapsed ? collapsedPanelWidth : inspectorWidth,
          }}
        >
          {inspectorCollapsed ? (
            <button
              className="drawer-rail-toggle"
              type="button"
              aria-label={text("project.inspectorExpand")}
              aria-expanded="false"
              onClick={() => setInspectorCollapsed(false)}
            >
              <ChevronIcon direction="left" />
            </button>
          ) : (
            <>
              <div
                className="panel-resize-handle panel-resize-handle-inspector"
                role="separator"
                aria-label={text("project.inspectorResize")}
                aria-orientation="vertical"
                aria-valuemin={inspectorWidths.minimum}
                aria-valuemax={inspectorWidths.maximum}
                aria-valuenow={inspectorWidth}
                tabIndex={0}
                onPointerDown={(event) =>
                  beginPanelResize("inspector", event)
                }
                onKeyDown={(event) =>
                  onPanelResizeKeyDown("inspector", event)
                }
              />
          <header className="inspector-heading">
            <div>
              <p className="eyebrow">
                {text(
                  isCharacterLibraryWorkspace
                    ? "characterLibrary.inspector.eyebrow"
                    : isCharacterWorkspace
                    ? "characters.inspector.eyebrow"
                    : workspaceView === "stage" &&
                        selectedStage === "stage.episodes"
                      ? "episode.inspector.eyebrow"
                    : workspaceView === "stage" &&
                        selectedStage === "stage.script"
                      ? "script.analysis.result"
                      : workspaceView === "stage" &&
                          selectedStage === "stage.rhythm"
                        ? "rhythm.inspector.eyebrow"
                        : workspaceView === "stage" &&
                            selectedStage === "stage.storyboard"
                          ? "storyboard.inspector.eyebrow"
                          : workspaceView === "stage" &&
                              selectedStage === "stage.images"
                            ? "images.eyebrow"
                          : "project.inspector",
                )}
              </p>
              <h2>
                {isCharacterLibraryWorkspace
                  ? text("characterLibrary.inspector.title")
                  : isCharacterWorkspace
                  ? text("characters.inspector.title")
                  : workspaceView === "stage" &&
                      selectedStage === "stage.episodes"
                    ? text("episode.inspector.title")
                  : workspaceView === "stage" &&
                      selectedStage === "stage.script"
                    ? (scriptWorkspace.selectedSource?.originalFilename ??
                      text("script.empty.title"))
                    : workspaceView === "stage" &&
                        selectedStage === "stage.rhythm"
                      ? text("rhythm.inspector.title")
                      : workspaceView === "stage" &&
                          selectedStage === "stage.storyboard"
                        ? text("storyboard.inspector.title")
                        : workspaceView === "stage" &&
                            selectedStage === "stage.images"
                          ? text("images.title")
                        : text("project.current")}
              </h2>
            </div>
            <div
              className="inspector-controls"
              role="group"
              aria-label={text("project.inspectorControls")}
            >
              <button
                type="button"
                aria-label={text("project.inspectorNarrow")}
                disabled={inspectorWidth <= inspectorWidths.minimum}
                onClick={() =>
                  setInspectorWidth((width) =>
                    Math.max(
                      inspectorWidths.minimum,
                      width - inspectorWidths.step,
                    ),
                  )
                }
              >
                <MinusIcon />
              </button>
              <button
                type="button"
                aria-label={text("project.inspectorWiden")}
                disabled={inspectorWidth >= inspectorWidths.maximum}
                onClick={() =>
                  setInspectorWidth((width) =>
                    Math.min(
                      inspectorWidths.maximum,
                      width + inspectorWidths.step,
                    ),
                  )
                }
              >
                <PlusIcon />
              </button>
              <button
                className="drawer-toggle"
                type="button"
                aria-label={text("project.inspectorCollapse")}
                aria-expanded="true"
                onClick={() => setInspectorCollapsed(true)}
              >
                <ChevronIcon direction="right" />
              </button>
            </div>
          </header>
          {isCharacterLibraryWorkspace ? (
            <CharacterLibraryInspector
              snapshot={characterLibraryWorkspace.snapshot}
            />
          ) : isCharacterWorkspace ? (
            <CharacterDesignInspector
              snapshot={characterWorkspace.snapshot}
              selectedIdentity={characterWorkspace.selectedIdentity}
              invalidation={characterWorkspace.invalidation}
            />
          ) : workspaceView === "stage" &&
            selectedStage === "stage.episodes" ? (
            <EpisodeSubtitleInspector
              review={episodeWorkspace.review}
              selectedSubtitleId={episodeWorkspace.selectedSubtitleId}
              draft={episodeWorkspace.subtitleDraft}
              editable={episodeWorkspace.subtitleEditable}
              saving={episodeWorkspace.saving}
              problemCode={episodeWorkspace.subtitleProblemCode}
              draftProblem={episodeWorkspace.subtitleDraftProblem}
              onChangeDraft={episodeWorkspace.changeSubtitleDraft}
              onSave={() => void episodeWorkspace.saveSubtitle()}
              onEditSpokenText={() => {
                const sourceId = episodeWorkspace.review?.episode.sourceId;
                continueAfterWorkspaceDraftDiscard(() => {
                  if (
                    sourceId !== undefined &&
                    sourceId !== scriptWorkspace.selectedSourceId
                  ) {
                    scriptWorkspace.selectSource(sourceId);
                  }
                  setSelectedStage("stage.script");
                  setWorkspaceView("stage");
                });
              }}
            />
          ) : workspaceView === "stage" && selectedStage === "stage.script" ? (
            <ScriptInspectorView
              source={scriptWorkspace.selectedSource}
              analysis={scriptWorkspace.analysis}
              loading={scriptWorkspace.loading}
              running={scriptWorkspace.running}
              restoringLocally={scriptWorkspace.restoringLocally}
              problemCode={scriptWorkspace.problemCode}
              resultDisposition={scriptWorkspace.resultDisposition}
            />
          ) : workspaceView === "stage" &&
            selectedStage === "stage.rhythm" ? (
            <RhythmInspector
              snapshot={rhythmWorkspace.snapshot}
              selectedClipId={rhythmWorkspace.selectedClipId}
              timelineDurationFrames={
                episodeWorkspace.review?.episode.actualDurationFrames ?? null
              }
              disabled={
                episodeWorkspace.reviewLoading ||
                rhythmWorkspace.loading ||
                rhythmWorkspace.importing ||
                rhythmWorkspace.saving ||
                rhythmWorkspace.generating
              }
              problemCode={rhythmWorkspace.problemCode}
              onChangeClip={rhythmWorkspace.changeClip}
              onChangeDucking={rhythmWorkspace.changeDucking}
              onChangeSnapTolerance={
                rhythmWorkspace.changeSnapTolerance
              }
            />
          ) : workspaceView === "stage" &&
            selectedStage === "stage.storyboard" ? (
            <StoryboardShotInspector
              snapshot={storyboardWorkspace.snapshot}
              characterCatalog={characterWorkspace.snapshot?.catalog ?? null}
              selectedShotId={storyboardWorkspace.selectedShotId}
              draft={storyboardWorkspace.draft}
              draftDirty={storyboardWorkspace.draftDirty}
              operation={storyboardWorkspace.operation}
              problemCode={storyboardWorkspace.problemCode}
              onChangeDraft={storyboardWorkspace.changeDraft}
              onSave={() => void storyboardWorkspace.saveShot()}
              onRetry={() => {
                if (storyboardWorkspace.selectedShotId !== null) {
                  void storyboardWorkspace.retryShot(
                    storyboardWorkspace.selectedShotId,
                  );
                }
              }}
            />
          ) : workspaceView === "stage" &&
            selectedStage === "stage.images" ? (
            <CandidateImagesInspector
              snapshot={candidateImagesWorkspace.snapshot}
            />
          ) : (
            <dl className="project-facts">
              <div>
                <dt>{text("project.ratio")}</dt>
                <dd>{ratioLabel}</dd>
              </div>
              <div>
                <dt>{text("project.output")}</dt>
                <dd>
                  {snapshot.project.output.width} ×{" "}
                  {snapshot.project.output.height} ·{" "}
                  {snapshot.project.output.fps}{" "}
                  {text("project.framesPerSecond")}
                </dd>
              </div>
              <div>
                <dt>{text("project.id")}</dt>
                <dd>{snapshot.project.id}</dd>
              </div>
              <div>
                <dt>{text("project.revision")}</dt>
                <dd>{snapshot.revision.slice(0, 12)}</dd>
              </div>
              <div>
                <dt>{text("project.path")}</dt>
                <dd>{snapshot.project.packagePath}</dd>
              </div>
            </dl>
          )}
            </>
          )}
        </aside>
      </main>
      {narrationInvalidation.pendingIntent === null ? null : (
        <NarrationInvalidationDialog
          intent={narrationInvalidation.pendingIntent}
          onDecision={narrationInvalidation.decide}
        />
      )}
      {narrationSubmissionUncertain.pendingGenerationId === null ? null : (
        <NarrationSubmissionUncertainDialog
          generationId={narrationSubmissionUncertain.pendingGenerationId}
          onDecision={narrationSubmissionUncertain.decide}
        />
      )}
      {candidateImagesFailures.notices[0] === undefined ? null : (
        <CandidateImagesFailureNoticeDialog
          notice={candidateImagesFailures.notices[0]}
          onClose={candidateImagesFailures.dismiss}
        />
      )}
    </AppShell>
  );
}

interface AgentConsoleProps {
  open: boolean;
  installationRevision: number;
  onToggle: () => void;
}

const initialAgentTerminalProjection: AgentTerminalEventProjection = {
  output: "",
  phase: "idle",
  problem: null,
};

function agentTerminalThemeFor(theme: AppearanceTheme) {
  return theme === "dark"
    ? {
        background: "#0a0a0a",
        foreground: "#f4f4f4",
        cursor: "#f4f4f4",
        selectionBackground: "#444444",
      }
    : {
        background: "#f6f6f2",
        foreground: "#1d1d1f",
        cursor: "#1d1d1f",
        selectionBackground: "#c9d8e7",
      };
}

function AgentConsole({
  open,
  installationRevision,
  onToggle,
}: AgentConsoleProps) {
  const { theme } = useAppearanceTheme();
  const [session, setSession] = useState<AgentTerminalSessionProjection | null>(
    null,
  );
  const [terminal, setTerminal] = useState<AgentTerminalEventProjection>(
    initialAgentTerminalProjection,
  );
  const [input, setInput] = useState("");
  const [sendingInput, setSendingInput] = useState(false);
  const [consoleInstallations, setConsoleInstallations] = useState<
    CliInstallationProjection[]
  >([]);
  const [selectedConsoleInstallationId, setSelectedConsoleInstallationId] =
    useState<string | null>(null);
  const [consoleInstallationsLoading, setConsoleInstallationsLoading] =
    useState(false);
  const [consoleInstallationsProblemCode, setConsoleInstallationsProblemCode] =
    useState<string | null>(null);
  const [
    consoleInstallationsRetryRevision,
    setConsoleInstallationsRetryRevision,
  ] = useState(0);
  const terminalHostRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const terminalInputEnabledRef = useRef(false);
  const inputOperationQueueRef = useRef<Promise<void>>(Promise.resolve());
  const startingRef = useRef(false);
  const mountedRef = useRef(false);
  const pendingEventsRef = useRef<AgentTerminalPublicEvent[]>([]);
  const consoleInstallationRefreshKey =
    agentConsoleInstallationRefreshKey({
      open,
      phase: terminal.phase,
      installationRevision,
      retryRevision: consoleInstallationsRetryRevision,
    });

  terminalInputEnabledRef.current = terminal.phase === "running";

  useEffect(() => {
    const host = terminalHostRef.current;
    if (host === null) {
      return;
    }
    const xterm = new Terminal({
      convertEol: false,
      cursorBlink: true,
      cursorStyle: "bar",
      fontFamily: 'ui-monospace, "SFMono-Regular", Menlo, monospace',
      fontSize: 11,
      lineHeight: 1.25,
      minimumContrastRatio: 4.5,
      screenReaderMode: true,
      scrollback: 5_000,
      theme: agentTerminalThemeFor(theme),
    });
    const fitAddon = new FitAddon();
    xterm.loadAddon(fitAddon);
    xterm.open(host);
    xtermRef.current = xterm;
    fitAddonRef.current = fitAddon;

    const fit = () => {
      if (host.clientWidth > 0 && host.clientHeight > 0) {
        try {
          fitAddon.fit();
        } catch {
          // A collapsing drawer can briefly have no measurable geometry.
        }
      }
    };
    const resizeObserver = new ResizeObserver(fit);
    resizeObserver.observe(host);

    const inputSubscription = xterm.onData((data) => {
      const sessionId = activeSessionIdRef.current;
      if (sessionId === null || !terminalInputEnabledRef.current) {
        return;
      }
      const operation = inputOperationQueueRef.current.then(async () => {
        if (activeSessionIdRef.current !== sessionId) {
          return;
        }
        try {
          const result = await window.staticComic.sendAgentTerminalInput({
            sessionId,
            data,
          });
          if (!result.ok && mountedRef.current) {
            setTerminal((current) =>
              current.phase === "running"
                ? {
                    ...current,
                    problem: { code: result.problem.code, context: "input" },
                  }
                : current,
            );
          }
        } catch {
          if (mountedRef.current) {
            setTerminal((current) =>
              current.phase === "running"
                ? {
                    ...current,
                    problem: {
                      code: "agent.terminal_input_failed",
                      context: "input",
                    },
                  }
                : current,
            );
          }
        }
      });
      inputOperationQueueRef.current = operation.catch(() => undefined);
    });

    const resizeSubscription = xterm.onResize(({ cols, rows }) => {
      const sessionId = activeSessionIdRef.current;
      if (sessionId === null) {
        return;
      }
      void window.staticComic
        .resizeAgentTerminal({ sessionId, columns: cols, rows })
        .catch(() => undefined);
    });

    window.requestAnimationFrame(fit);
    return () => {
      resizeObserver.disconnect();
      inputSubscription.dispose();
      resizeSubscription.dispose();
      xterm.dispose();
      xtermRef.current = null;
      fitAddonRef.current = null;
    };
  }, []);

  useEffect(() => {
    const xterm = xtermRef.current;
    if (xterm !== null) {
      xterm.options.theme = agentTerminalThemeFor(theme);
    }
  }, [theme]);

  useEffect(() => {
    mountedRef.current = true;
    const unsubscribe = window.staticComic.onAgentTerminalEvent((event) => {
      if (startingRef.current && activeSessionIdRef.current === null) {
        pendingEventsRef.current.push(event);
        return;
      }
      if (event.sessionId !== activeSessionIdRef.current) {
        return;
      }
      if (event.type === "output") {
        xtermRef.current?.write(event.data);
      }
      if (event.type === "exit" || event.type === "problem") {
        activeSessionIdRef.current = null;
      }
      setTerminal((current) => projectAgentTerminalEvent(current, event));
    });

    return () => {
      mountedRef.current = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }
    window.requestAnimationFrame(() => {
      try {
        fitAddonRef.current?.fit();
      } catch {
        // The drawer can be transitioning between collapsed and open sizes.
      }
    });
  }, [open]);

  useEffect(() => {
    if (
      consoleInstallationRefreshKey === null ||
      activeSessionIdRef.current !== null
    ) {
      return;
    }
    let cancelled = false;
    setConsoleInstallationsLoading(true);
    setConsoleInstallationsProblemCode(null);
    void window.staticComic
      .getAgentSettings()
      .then((result) => {
        if (cancelled) {
          return;
        }
        if (!result.ok) {
          setConsoleInstallationsProblemCode(result.problem.code);
          return;
        }
        const installations = interactiveAgentInstallations(
          result.value.installations,
        );
        const profileInstallationId = result.value.profiles.profiles.find(
          ({ id }) => id === defaultAgentTerminalStartRequest.profileId,
        )?.runner.installationId;
        setConsoleInstallations(installations);
        setSelectedConsoleInstallationId((current) => {
          const preferred = current ?? profileInstallationId;
          return (
            installations.find(
              ({ installationId }) => installationId === preferred,
            )?.installationId ??
            installations[0]?.installationId ??
            null
          );
        });
      })
      .catch(() => {
        if (!cancelled) {
          setConsoleInstallationsProblemCode("agent.settings_unavailable");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setConsoleInstallationsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [consoleInstallationRefreshKey]);

  const startAgent = async () => {
    if (
      startingRef.current ||
      selectedConsoleInstallationId === null ||
      consoleInstallationsLoading ||
      consoleInstallationsProblemCode !== null
    ) {
      return;
    }
    startingRef.current = true;
    activeSessionIdRef.current = null;
    pendingEventsRef.current = [];
    xtermRef.current?.reset();
    setSession(null);
    setTerminal({ output: "", phase: "starting", problem: null });

    try {
      try {
        fitAddonRef.current?.fit();
      } catch {
        // The default geometry below remains a valid PTY size.
      }
      const xterm = xtermRef.current;
      const result = await window.staticComic.startAgentTerminal(
        agentTerminalStartRequestForInstallation(
          selectedConsoleInstallationId,
          xterm?.cols ?? defaultAgentTerminalStartRequest.columns,
          xterm?.rows ?? defaultAgentTerminalStartRequest.rows,
        ),
      );
      if (!mountedRef.current) {
        return;
      }
      if (!result.ok) {
        pendingEventsRef.current = [];
        setTerminal({
          output: "",
          phase: "failed",
          problem: { code: result.problem.code, context: "start" },
        });
        return;
      }

      const matchingPendingEvents = pendingEventsRef.current.filter(
        (event) => event.sessionId === result.value.sessionId,
      );
      pendingEventsRef.current = [];
      activeSessionIdRef.current = result.value.sessionId;
      setSession(result.value);
      for (const event of matchingPendingEvents) {
        if (event.type === "output") {
          xtermRef.current?.write(event.data);
        }
      }
      const nextTerminal = matchingPendingEvents.reduce(
        projectAgentTerminalEvent,
        { output: "", phase: "running", problem: null },
      );
      if (
        nextTerminal.phase === "exited" ||
        nextTerminal.phase === "cancelled" ||
        nextTerminal.phase === "failed"
      ) {
        activeSessionIdRef.current = null;
      }
      setTerminal(nextTerminal);
    } catch {
      if (mountedRef.current) {
        pendingEventsRef.current = [];
        setTerminal({
          output: "",
          phase: "failed",
          problem: { code: "agent.terminal_start_failed", context: "start" },
        });
      }
    } finally {
      startingRef.current = false;
    }
  };

  const sendInput = async () => {
    const sessionId = activeSessionIdRef.current;
    if (
      sessionId === null ||
      terminal.phase !== "running" ||
      input.trim().length === 0 ||
      sendingInput
    ) {
      return;
    }

    const submittedInput = input;
    setSendingInput(true);
    setTerminal((current) => ({ ...current, problem: null }));
    try {
      const result = await window.staticComic.sendAgentTerminalInput({
        sessionId,
        data: `${submittedInput}\r`,
      });
      if (!mountedRef.current) {
        return;
      }
      if (!result.ok) {
        setTerminal((current) =>
          current.phase === "running"
            ? {
                ...current,
                problem: { code: result.problem.code, context: "input" },
              }
            : current,
        );
        return;
      }
      setInput("");
      window.requestAnimationFrame(() => inputRef.current?.focus());
    } catch {
      if (mountedRef.current) {
        setTerminal((current) =>
          current.phase === "running"
            ? {
                ...current,
                problem: {
                  code: "agent.terminal_input_failed",
                  context: "input",
                },
              }
            : current,
        );
      }
    } finally {
      if (mountedRef.current) {
        setSendingInput(false);
      }
    }
  };

  const stopAgent = async () => {
    const sessionId = activeSessionIdRef.current;
    if (sessionId === null || terminal.phase !== "running") {
      return;
    }
    setTerminal((current) => ({
      ...current,
      phase: "stopping",
      problem: null,
    }));

    const showCancelProblem = (code: string) => {
      setTerminal((current) =>
        current.phase === "stopping"
          ? {
              ...current,
              phase: "running",
              problem: { code, context: "cancel" },
            }
          : current,
      );
    };

    try {
      const result = await window.staticComic.cancelAgentTerminal({
        sessionId,
      });
      if (mountedRef.current && !result.ok) {
        showCancelProblem(result.problem.code);
      }
    } catch {
      if (mountedRef.current) {
        showCancelProblem("agent.terminal_cancel_failed");
      }
    }
  };

  const metadata = session === null ? [] : agentTerminalMetadataItems(session);
  const problemCopy =
    terminal.problem === null
      ? null
      : agentTerminalProblemCopyFor(
          terminal.problem.code,
          terminal.problem.context,
        );
  const inputEnabled = terminal.phase === "running";
  const canSend = inputEnabled && input.trim().length > 0 && !sendingInput;

  let primaryControl: ReactNode = null;
  if (terminal.phase === "idle") {
    primaryControl = (
      <button
        className="button button-secondary agent-console-action"
        type="button"
        disabled={
          selectedConsoleInstallationId === null ||
          consoleInstallationsLoading ||
          consoleInstallationsProblemCode !== null
        }
        onClick={() => void startAgent()}
      >
        {text("agent.start")}
      </button>
    );
  } else if (terminal.phase === "running" || terminal.phase === "stopping") {
    primaryControl = (
      <button
        className="button button-quiet agent-console-action"
        type="button"
        disabled={terminal.phase === "stopping"}
        onClick={() => void stopAgent()}
      >
        {text(
          terminal.phase === "stopping"
            ? "agent.status.stopping"
            : "agent.stop",
        )}
      </button>
    );
  } else if (
    problemCopy === null &&
    (terminal.phase === "exited" || terminal.phase === "cancelled")
  ) {
    primaryControl = (
      <button
        className="button button-secondary agent-console-action"
        type="button"
        disabled={
          selectedConsoleInstallationId === null ||
          consoleInstallationsLoading ||
          consoleInstallationsProblemCode !== null
        }
        onClick={() => void startAgent()}
      >
        {text("agent.rerun")}
      </button>
    );
  }

  const problemAction = terminal.problem?.context;
  const installationInventoryCopy = agentConsoleInstallationInventoryCopy({
    loading: consoleInstallationsLoading,
    problemCode: consoleInstallationsProblemCode,
    installationCount: consoleInstallations.length,
  });

  return (
    <section
      id="agent-console"
      className={`agent-console${open ? " is-open" : ""}`}
      aria-label={text("agent.console")}
    >
      <button
        className="agent-console-toggle"
        type="button"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span>{text("agent.console")}</span>
        <span className="agent-console-toggle-state" aria-hidden="true">
          <span>{text(agentTerminalStatusCopyFor(terminal.phase))}</span>
          <span>{open ? "−" : "+"}</span>
        </span>
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {text(agentTerminalStatusCopyFor(terminal.phase))}
      </span>
      <div className="agent-console-body" hidden={!open}>
        <div className="agent-console-summary">
          <div className="agent-console-boundary">
            <p>{text("agent.rawOutput")}</p>
            <small>{text("agent.sessionHint")}</small>
            <label className="agent-console-installation">
              <span>{text("agent.console.cli")}</span>
              <select
                value={selectedConsoleInstallationId ?? ""}
                disabled={
                  consoleInstallationsLoading ||
                  terminal.phase === "starting" ||
                  terminal.phase === "running" ||
                  terminal.phase === "stopping" ||
                  consoleInstallationsProblemCode !== null
                }
                onChange={(event) =>
                  setSelectedConsoleInstallationId(event.target.value)
                }
              >
                {installationInventoryCopy === null ? null : (
                  <option value="" disabled>
                    {text(installationInventoryCopy)}
                  </option>
                )}
                {consoleInstallations.map((installation) => (
                  <option
                    key={installation.installationId}
                    value={installation.installationId}
                  >
                    {installation.label} · {installation.version} ·{" "}
                    {text(agentConsoleInstallationStatusCopy(installation))}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="agent-console-controls">
            <span
              className="agent-console-status"
              data-phase={terminal.phase}
              aria-hidden="true"
            >
              {text(agentTerminalStatusCopyFor(terminal.phase))}
            </span>
            {primaryControl}
          </div>
        </div>

        {consoleInstallationsProblemCode === null ? null : (
          <div className="agent-console-problem" role="alert">
            <span>
              <strong>{text("agent.console.cliProblem.title")}</strong>
              {" · "}
              {text("agent.console.cliProblem.body")}
            </span>
            <button
              className="button button-quiet"
              type="button"
              disabled={consoleInstallationsLoading}
              onClick={() =>
                setConsoleInstallationsRetryRevision((current) => current + 1)
              }
            >
              {text("action.tryAgain")}
            </button>
          </div>
        )}

        {metadata.length > 0 ? (
          <dl
            className="agent-console-metadata"
            aria-label={text("agent.metadata")}
          >
            {metadata.map((item) => (
              <div key={item.label} title={item.value}>
                <dt>{text(item.label)}</dt>
                <dd>{item.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        {problemCopy !== null && problemAction !== undefined ? (
          <div className="agent-console-problem" role="alert">
            <span>
              <strong>{text(problemCopy.title)}</strong>
              {" · "}
              {text(problemCopy.body)}
            </span>
            <button
              className="button button-quiet"
              type="button"
              onClick={() => {
                if (problemAction === "start" || problemAction === "runtime") {
                  void startAgent();
                } else if (problemAction === "cancel") {
                  void stopAgent();
                } else {
                  setTerminal((current) => ({ ...current, problem: null }));
                  inputRef.current?.focus();
                }
              }}
            >
              {text(
                problemAction === "start" || problemAction === "runtime"
                  ? "agent.rerun"
                  : problemAction === "input"
                    ? "agent.continueInput"
                    : "action.tryAgain",
              )}
            </button>
          </div>
        ) : null}

        <div
          className="agent-console-terminal-shell"
          data-empty={terminal.output.length === 0 ? "true" : undefined}
          role="log"
          aria-label={text("agent.outputLabel")}
        >
          <div ref={terminalHostRef} className="agent-console-terminal" />
          {terminal.output.length === 0 ? (
            <span className="agent-console-empty" aria-hidden="true">
              {text("agent.empty")}
            </span>
          ) : null}
        </div>

        <form
          className="agent-console-input-row"
          aria-label={text("agent.inputForm")}
          onSubmit={(event) => {
            event.preventDefault();
            void sendInput();
          }}
        >
          <input
            ref={inputRef}
            type="text"
            aria-label={text("agent.inputLabel")}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            maxLength={4_000}
            placeholder={text("agent.inputPlaceholder")}
            value={input}
            disabled={!inputEnabled || sendingInput}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && event.nativeEvent.isComposing) {
                event.preventDefault();
              }
            }}
          />
          <button
            className="button button-primary"
            type="submit"
            disabled={!canSend}
          >
            {text("agent.send")}
          </button>
        </form>
      </div>
    </section>
  );
}

interface SecretEditorState {
  slot: SecretSlotDefinition;
  mode: "configure" | "replace";
}

interface SecretProblemState {
  code: string;
  context: SecretProblemContext;
  slotId?: SecretSlotDefinition["id"];
}

function SecretSettings({
  onAgentProfileChanged,
  onAgentInstallationChanged,
}: {
  onAgentProfileChanged(): void;
  onAgentInstallationChanged(): void;
}) {
  const [status, setStatus] = useState<SecretStoreStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [removingSlotId, setRemovingSlotId] = useState<string | null>(null);
  const [editor, setEditor] = useState<SecretEditorState | null>(null);
  const [problem, setProblem] = useState<SecretProblemState | null>(null);
  const [narrationServiceRegionSaving, setNarrationServiceRegionSaving] =
    useState(false);
  const [narrationServiceRegionProblem, setNarrationServiceRegionProblem] =
    useState(false);
  const [imageGenerationSession, setImageGenerationSession] = useState<
    ImageGenerationBrowserSession | null
  >(null);
  const [imageGenerationBrowserOpening, setImageGenerationBrowserOpening] =
    useState(false);
  const [imageGenerationBrowserProblem, setImageGenerationBrowserProblem] =
    useState(false);
  const [cliCapabilities, setCliCapabilities] = useState<
    CliCapability[] | null
  >(null);
  const [cliLoading, setCliLoading] = useState(true);
  const [cliProblemCode, setCliProblemCode] = useState<string | null>(null);
  const returnFocusRef = useRef<HTMLButtonElement | null>(null);
  const slotActionRefs = useRef(new Map<string, HTMLButtonElement>());

  const loadSecretStatus = async () => {
    setLoading(true);
    setProblem(null);
    setNarrationServiceRegionProblem(false);
    try {
      const result = await window.staticComic.getSecretStatus();
      if (!result.ok) {
        setProblem({ code: result.problem.code, context: "load" });
        return;
      }
      setStatus(result.value);
      if (!result.value.available) {
        setProblem({
          code: "secret.protection_unavailable",
          context: "load",
        });
      }
    } catch {
      setProblem({ code: "secret.store_unavailable", context: "load" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSecretStatus();
  }, []);

  const loadCliCapabilities = async () => {
    setCliLoading(true);
    setCliProblemCode(null);
    try {
      const result = await window.staticComic.discoverCliCapabilities();
      if (!result.ok) {
        setCliProblemCode(result.problem.code);
        return;
      }
      setCliCapabilities(result.value);
    } catch {
      setCliProblemCode("cli.discovery_failed");
    } finally {
      setCliLoading(false);
    }
  };

  useEffect(() => {
    void loadCliCapabilities();
  }, []);

  const focusSlotAction = (slotId: string) => {
    window.requestAnimationFrame(() => {
      slotActionRefs.current.get(slotId)?.focus();
    });
  };

  const closeEditor = () => {
    const returnFocus = returnFocusRef.current;
    setEditor(null);
    window.requestAnimationFrame(() => returnFocus?.focus());
  };

  const saveStatus = (
    nextStatus: SecretStoreStatus,
    slotId: SecretSlotDefinition["id"],
  ) => {
    setStatus(nextStatus);
    setProblem(
      nextStatus.available
        ? null
        : { code: "secret.protection_unavailable", context: "put" },
    );
    setEditor(null);
    focusSlotAction(slotId);
  };

  const removeSecret = async (slotId: SecretSlotDefinition["id"]) => {
    setRemovingSlotId(slotId);
    setProblem(null);
    try {
      const result = await window.staticComic.removeSecret({ slotId });
      if (!result.ok) {
        setProblem({
          code: result.problem.code,
          context: "remove",
          slotId,
        });
        return;
      }
      setStatus(result.value);
      if (!result.value.available) {
        setProblem({
          code: "secret.protection_unavailable",
          context: "remove",
          slotId,
        });
      }
      focusSlotAction(slotId);
    } catch {
      setProblem({
        code: "secret.store_unavailable",
        context: "remove",
        slotId,
      });
    } finally {
      setRemovingSlotId(null);
    }
  };

  const saveNarrationServiceRegion = async (
    region: NarrationServiceRegion,
  ) => {
    if (
      status === null ||
      narrationServiceRegionSaving ||
      status.narrationServiceRegion === region
    ) {
      return;
    }
    setNarrationServiceRegionSaving(true);
    setNarrationServiceRegionProblem(false);
    try {
      const result = await window.staticComic.updateNarrationServiceRegion({
        region,
      });
      if (!result.ok) {
        setNarrationServiceRegionProblem(true);
        return;
      }
      setStatus(result.value);
    } catch {
      setNarrationServiceRegionProblem(true);
    } finally {
      setNarrationServiceRegionSaving(false);
    }
  };

  const openImageGenerationBrowserSession = async () => {
    if (imageGenerationBrowserOpening) {
      return;
    }
    setImageGenerationBrowserOpening(true);
    setImageGenerationBrowserProblem(false);
    try {
      const result =
        await window.staticComic.openImageGenerationBrowserSession();
      if (!result.ok) {
        setImageGenerationBrowserProblem(true);
        return;
      }
      setImageGenerationSession(result.value);
    } catch {
      setImageGenerationBrowserProblem(true);
    } finally {
      setImageGenerationBrowserOpening(false);
    }
  };

  const retryProblem = () => {
    if (problem?.context === "remove" && problem.slotId !== undefined) {
      void removeSecret(problem.slotId);
      return;
    }
    void loadSecretStatus();
  };

  const storeAvailable = status?.available === true;
  const imageGenerationLogin = imageGenerationLoginPresentation(
    imageGenerationSession,
  );

  return (
    <section
      className="settings-workspace"
      aria-labelledby="secret-settings-title"
      aria-busy={loading}
    >
      <header className="settings-heading">
        <p className="eyebrow">{text("project.settings")}</p>
        <h2 id="secret-settings-title">{text("settings.services")}</h2>
        <p>{text("settings.secretsHint")}</p>
      </header>

      {loading ? (
        <p className="operation-status" role="status">
          {text("secret.loading")}
        </p>
      ) : null}
      {removingSlotId !== null ? (
        <p className="operation-status" role="status">
          {text("secret.removing")}
        </p>
      ) : null}
      {problem !== null ? (
        <SecretProblemAlert
          code={problem.code}
          context={problem.context}
          action={{
            disabled: loading || removingSlotId !== null,
            label: text("action.tryAgain"),
            onClick: retryProblem,
          }}
        />
      ) : null}

      <div
        className="secret-settings-card"
        aria-label={text("settings.secretListLabel")}
      >
        {secretSlots.map((slot) => {
          const slotState =
            status === null
              ? "notConfigured"
              : secretSlotState(status, slot.id);
          const configured = slotState === "configured";
          const busy = removingSlotId === slot.id;

          return (
            <div
              className="secret-row"
              role="group"
              aria-label={text(slot.label)}
              key={slot.id}
            >
              <div className="secret-row-label">
                <strong>{text(slot.label)}</strong>
                <span className="secret-state" data-state={slotState}>
                  {text(
                    configured ? "status.configured" : "status.notConfigured",
                  )}
                </span>
              </div>
              <div className="secret-row-actions">
                {configured ? (
                  <>
                    <button
                      ref={(element) => {
                        if (element !== null) {
                          slotActionRefs.current.set(slot.id, element);
                        }
                      }}
                      className="button button-secondary"
                      type="button"
                      disabled={!storeAvailable || busy}
                      onClick={(event) => {
                        returnFocusRef.current = event.currentTarget;
                        setEditor({ slot, mode: "replace" });
                      }}
                    >
                      {text("secret.replace")}
                    </button>
                    <button
                      className="button button-quiet"
                      type="button"
                      disabled={!storeAvailable || busy}
                      onClick={() => void removeSecret(slot.id)}
                    >
                      {text("secret.remove")}
                    </button>
                  </>
                ) : (
                  <button
                    ref={(element) => {
                      if (element !== null) {
                        slotActionRefs.current.set(slot.id, element);
                      }
                    }}
                    className="button button-secondary"
                    type="button"
                    disabled={!storeAvailable || loading}
                    onClick={(event) => {
                      returnFocusRef.current = event.currentTarget;
                      setEditor({ slot, mode: "configure" });
                    }}
                  >
                    {text("secret.configure")}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <section
        className="image-generation-login-settings"
        aria-labelledby="image-generation-login-title"
        aria-busy={imageGenerationBrowserOpening}
      >
        <header className="image-generation-login-heading">
          <h3 id="image-generation-login-title">
            {text("settings.imageGenerationLogin.title")}
          </h3>
          <p>{text("settings.imageGenerationLogin.hint")}</p>
        </header>

        {imageGenerationBrowserProblem ? (
          <div className="problem-alert" role="alert">
            <h2>{text("settings.imageGenerationLogin.problem.title")}</h2>
            <span>{text("settings.imageGenerationLogin.problem.body")}</span>
          </div>
        ) : null}

        <div className="image-generation-login-card">
          <div>
            <strong
              className="image-generation-login-state"
              data-state={imageGenerationLogin.status}
              role="status"
            >
              {text(
                imageGenerationBrowserOpening
                  ? "settings.imageGenerationLogin.opening"
                  : imageGenerationLogin.title,
              )}
            </strong>
            <p>{text(imageGenerationLogin.body)}</p>
          </div>
          <button
            className="button button-secondary"
            type="button"
            disabled={imageGenerationBrowserOpening}
            onClick={() => void openImageGenerationBrowserSession()}
          >
            {text(
              imageGenerationSession === null
                ? "settings.imageGenerationLogin.open"
                : "settings.imageGenerationLogin.check",
            )}
          </button>
        </div>
      </section>

      <section
        className="narration-service-region-settings"
        aria-labelledby="narration-service-region-title"
        aria-busy={narrationServiceRegionSaving}
      >
        <header className="narration-service-region-heading">
          <h3 id="narration-service-region-title">
            {text("settings.narrationService.region")}
          </h3>
          <p>{text("settings.narrationService.region.hint")}</p>
        </header>

        {narrationServiceRegionSaving ? (
          <p className="operation-status" role="status">
            {text("settings.narrationService.region.saving")}
          </p>
        ) : null}
        {narrationServiceRegionProblem ? (
          <div className="problem-alert" role="alert">
            <h2>{text("settings.narrationService.region.error.title")}</h2>
            <span>{text("settings.narrationService.region.error.body")}</span>
            <button
              className="button button-secondary problem-action"
              type="button"
              disabled={loading || narrationServiceRegionSaving}
              onClick={() => void loadSecretStatus()}
            >
              {text("action.tryAgain")}
            </button>
          </div>
        ) : null}

        <fieldset
          className="narration-service-region-options"
          aria-label={text("settings.narrationService.region")}
          disabled={
            loading || status === null || narrationServiceRegionSaving
          }
        >
          {narrationServiceRegionOptions.map((option) => {
            const selected = status?.narrationServiceRegion === option.region;
            return (
              <label key={option.region} data-selected={selected}>
                <input
                  name="narration-service-region"
                  type="radio"
                  value={option.region}
                  checked={selected}
                  onChange={() =>
                    void saveNarrationServiceRegion(option.region)
                  }
                />
                <span>
                  <strong>{text(option.label)}</strong>
                  <small>{text(option.hint)}</small>
                </span>
              </label>
            );
          })}
        </fieldset>
      </section>

      <section
        className="cli-settings-section"
        aria-labelledby="cli-settings-title"
        aria-busy={cliLoading}
      >
        <header className="cli-settings-heading">
          <div>
            <h3 id="cli-settings-title">{text("cli.programs")}</h3>
            <p>{text("cli.programsHint")}</p>
          </div>
          {cliProblemCode === null ? (
            <button
              className="button button-secondary"
              type="button"
              disabled={cliLoading}
              onClick={() => void loadCliCapabilities()}
            >
              {text(cliLoading ? "cli.checking" : "cli.refresh")}
            </button>
          ) : null}
        </header>

        {cliProblemCode !== null ? (
          <CliProblemAlert
            code={cliProblemCode}
            action={{
              label: text("cli.refresh"),
              onClick: () => void loadCliCapabilities(),
            }}
          />
        ) : null}

        <div className="cli-settings-card">
          {cliKinds.map((cli) => {
            const capability = cliCapabilities?.find(
              (candidate) => candidate.kind === cli.kind,
            );
            const presentation =
              capability === undefined
                ? null
                : cliCapabilityPresentation(capability);
            const checking = cliLoading && presentation === null;
            const state = checking
              ? "checking"
              : (presentation?.status ?? "needs_check");
            const statusCopy = checking
              ? "cli.checking"
              : (presentation?.statusCopy ?? "status.needsCheck");
            const detailCopy =
              presentation?.detailCopy ?? "cli.needsCheck.body";

            return (
              <div
                className="cli-row"
                role="group"
                aria-label={text(cli.label)}
                key={cli.kind}
              >
                <div className="cli-row-label">
                  <strong>{text(cli.label)}</strong>
                  <span className="cli-state" data-state={state} role="status">
                    {text(statusCopy)}
                  </span>
                </div>
                <div className="cli-row-detail">
                  {presentation?.version !== null &&
                  presentation?.version !== undefined ? (
                    <span className="cli-version">
                      {text("cli.version")} {presentation.version}
                    </span>
                  ) : null}
                  {!checking ? <p>{text(detailCopy)}</p> : null}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <AgentProfileSettings
        onProfileChanged={onAgentProfileChanged}
        onInstallationChanged={onAgentInstallationChanged}
      />

      {editor !== null ? (
        <SecretEditorDialog
          editor={editor}
          onCancel={closeEditor}
          onSaved={(nextStatus) => saveStatus(nextStatus, editor.slot.id)}
        />
      ) : null}
    </section>
  );
}

type AgentSettingsOperation = "idle" | "loading" | "saving" | "choosing";

interface AgentProfileSettingsProblemState {
  code: string;
  context: AgentSettingsProblemContext;
}

function AgentProfileSettings({
  onProfileChanged,
  onInstallationChanged,
}: {
  onProfileChanged(): void;
  onInstallationChanged(): void;
}) {
  const [settings, setSettings] = useState<AgentSettingsSnapshot | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(
    null,
  );
  const [formValues, setFormValues] = useState<AgentProfileFormValues | null>(
    null,
  );
  const [operation, setOperation] = useState<AgentSettingsOperation>("loading");
  const [problem, setProblem] =
    useState<AgentProfileSettingsProblemState | null>(null);
  const [saved, setSaved] = useState(false);

  const applySnapshot = (
    nextSettings: AgentSettingsSnapshot,
    preferredProfileId?: string | null,
    savedResult = false,
  ) => {
    const selectedProfile =
      nextSettings.profiles.profiles.find(
        (profile) => profile.id === preferredProfileId,
      ) ?? nextSettings.profiles.profiles[0];
    const nextProfileId = selectedProfile?.id ?? null;
    setSettings(nextSettings);
    setSelectedProfileId(nextProfileId);
    setFormValues(
      nextProfileId === null
        ? null
        : agentProfileFormValuesFor(nextSettings, nextProfileId),
    );
    setSaved(savedResult);
  };

  const loadAgentSettings = async (preferredProfileId?: string | null) => {
    setOperation("loading");
    setProblem(null);
    try {
      const result = await window.staticComic.getAgentSettings();
      if (!result.ok) {
        setProblem({ code: result.problem.code, context: "load" });
        return;
      }
      applySnapshot(result.value, preferredProfileId);
    } catch {
      setProblem({ code: "agent.settings_unavailable", context: "load" });
    } finally {
      setOperation("idle");
    }
  };

  useEffect(() => {
    void loadAgentSettings();
  }, []);

  const selectedProfile =
    settings?.profiles.profiles.find(
      (profile) => profile.id === selectedProfileId,
    ) ?? null;
  const baselineValues =
    settings === null || selectedProfileId === null
      ? null
      : agentProfileFormValuesFor(settings, selectedProfileId);
  const updateRequest =
    settings === null || selectedProfileId === null || formValues === null
      ? null
      : buildAgentProfileUpdateRequest(settings, selectedProfileId, formValues);
  const formChanged =
    baselineValues !== null &&
    formValues !== null &&
    !agentProfileFormsMatch(baselineValues, formValues);
  const profileChanged =
    updateRequest !== null &&
    selectedProfile !== null &&
    JSON.stringify(updateRequest.profile) !== JSON.stringify(selectedProfile);
  const dirty = formChanged || profileChanged;
  const busy = operation !== "idle";
  const editable = selectedProfile?.userEditable !== false;
  const selectableInstallations =
    settings === null
      ? []
      : productionAgentInstallations(settings.installations);
  const selectedInstallationAvailable =
    formValues !== null &&
    selectableInstallations.some(
      (installation) =>
        installation.installationId === formValues.installationId,
    );
  const selectedInstallation =
    formValues === null
      ? null
      : (selectableInstallations.find(
          (installation) =>
            installation.installationId === formValues.installationId,
        ) ?? null);
  const canPinModel =
    selectedInstallation !== null &&
    selectedInstallation.kind !== "custom" &&
    selectedInstallation.capabilities.includes("model_selection");

  const reviseForm = (
    revise: (current: AgentProfileFormValues) => AgentProfileFormValues,
  ) => {
    setFormValues((current) => (current === null ? null : revise(current)));
    setSaved(false);
    setProblem(null);
  };

  const selectProfile = (profileId: string) => {
    if (settings === null) {
      return;
    }
    const nextValues = agentProfileFormValuesFor(settings, profileId);
    if (nextValues === null) {
      return;
    }
    setSelectedProfileId(profileId);
    setFormValues(nextValues);
    setSaved(false);
    setProblem(null);
  };

  const saveAgentProfile = async () => {
    if (updateRequest === null || !dirty || busy || !editable) {
      return;
    }
    setOperation("saving");
    setProblem(null);
    try {
      const result = await window.staticComic.updateAgentProfile(updateRequest);
      if (!result.ok) {
        setProblem({ code: result.problem.code, context: "save" });
        return;
      }
      applySnapshot(result.value, selectedProfileId, true);
      onProfileChanged();
    } catch {
      setProblem({ code: "agent.profile_update_failed", context: "save" });
    } finally {
      setOperation("idle");
    }
  };

  const chooseCustomCli = async () => {
    if (settings === null || formValues === null || busy) {
      return;
    }
    setOperation("choosing");
    setProblem(null);
    try {
      const result = await window.staticComic.chooseCustomCliInstallation();
      if (!result.ok) {
        setProblem({ code: result.problem.code, context: "custom" });
        return;
      }
      const installation = result.value;
      if (installation === null) {
        return;
      }
      setSettings(agentSettingsWithInstallation(settings, installation));
      onInstallationChanged();
    } catch {
      setProblem({ code: "cli.installation_failed", context: "custom" });
    } finally {
      setOperation("idle");
    }
  };

  const discardChanges = () => {
    if (baselineValues === null) {
      return;
    }
    setFormValues(baselineValues);
    setSaved(false);
    setProblem(null);
  };

  const retryProblem = () => {
    if (
      problem?.code === "agent.profiles_stale" ||
      problem?.code === "agent.cli_production_unavailable" ||
      problem?.context === "load"
    ) {
      void loadAgentSettings(selectedProfileId);
    } else if (problem?.context === "custom") {
      void chooseCustomCli();
    } else {
      void saveAgentProfile();
    }
  };

  const problemCopy =
    problem === null
      ? null
      : agentSettingsProblemCopyFor(problem.code, problem.context);
  const validationCopy: CopyKey | null =
    formValues === null || selectedProfile === null
      ? null
      : !selectedInstallationAvailable
        ? "agent.settings.cliRequired"
        : formValues.modelStrategy === "pinned" &&
            formValues.pinnedModel.trim().length === 0
          ? "agent.settings.modelRequired"
          : formValues.selectedSkillIds.length === 0
            ? "agent.settings.skillRequired"
            : null;
  const statusCopy: CopyKey | null =
    operation === "loading"
      ? "agent.settings.loading"
      : operation === "saving"
        ? "agent.settings.saving"
        : operation === "choosing"
          ? "agent.settings.choosingCli"
          : saved
            ? "agent.settings.saved"
            : dirty
              ? "agent.settings.unsaved"
              : null;

  return (
    <section
      className="agent-settings-section"
      aria-labelledby="agent-settings-title"
      aria-busy={busy}
    >
      <header className="agent-settings-heading">
        <div>
          <h3 id="agent-settings-title">{text("agent.settings.title")}</h3>
          <p>{text("agent.settings.hint")}</p>
        </div>
      </header>

      {problemCopy !== null && problem !== null ? (
        <div className="problem-alert" role="alert">
          <h2>{text(problemCopy.title)}</h2>
          <span>{text(problemCopy.body)}</span>
          <button
            className="button button-secondary problem-action"
            type="button"
            disabled={busy}
            onClick={retryProblem}
          >
            {text(
              problem.code === "agent.profiles_stale" ||
                problem.code === "agent.cli_production_unavailable"
                ? "agent.settings.reload"
                : problem.context === "custom"
                  ? "agent.settings.addCustomCli"
                  : "action.tryAgain",
            )}
          </button>
        </div>
      ) : null}

      {settings === null && problem === null ? (
        <p className="operation-status" role="status">
          {text("agent.settings.loading")}
        </p>
      ) : null}

      {settings !== null && settings.profiles.profiles.length === 0 ? (
        <p className="agent-settings-empty" role="status">
          {text("agent.settings.empty")}
        </p>
      ) : null}

      {settings !== null && selectedProfile !== null && formValues !== null ? (
        <>
          <div
            className="agent-profile-tabs"
            role="tablist"
            aria-label={text("agent.settings.profilePicker")}
          >
            {settings.profiles.profiles.map((profile, profileIndex) => (
              <button
                type="button"
                id={`agent-profile-tab-${profile.id}`}
                role="tab"
                aria-selected={profile.id === selectedProfile.id}
                aria-controls="agent-profile-panel"
                tabIndex={profile.id === selectedProfile.id ? 0 : -1}
                disabled={busy || (dirty && profile.id !== selectedProfile.id)}
                key={profile.id}
                onClick={() => {
                  if (profile.id !== selectedProfile.id) {
                    selectProfile(profile.id);
                  }
                }}
                onKeyDown={(event) => {
                  const nextIndex = nextAgentProfileTabIndex(
                    event.key,
                    profileIndex,
                    settings.profiles.profiles.length,
                  );
                  if (nextIndex === null || dirty || busy) {
                    return;
                  }
                  const nextProfile = settings.profiles.profiles[nextIndex];
                  if (nextProfile === undefined) {
                    return;
                  }
                  event.preventDefault();
                  selectProfile(nextProfile.id);
                  requestAnimationFrame(() => {
                    document
                      .getElementById(`agent-profile-tab-${nextProfile.id}`)
                      ?.focus();
                  });
                }}
              >
                {profile.label}
              </button>
            ))}
          </div>

          <form
            id="agent-profile-panel"
            className="agent-profile-form"
            role="tabpanel"
            aria-labelledby={`agent-profile-tab-${selectedProfile.id}`}
            aria-busy={operation === "saving"}
            onSubmit={(event) => {
              event.preventDefault();
              void saveAgentProfile();
            }}
          >
            <fieldset
              className="agent-profile-fields"
              disabled={busy || !editable}
            >
              <legend>
                {text("agent.settings.currentProfile")} ·{" "}
                {selectedProfile.label}
              </legend>

              <div className="agent-profile-control agent-profile-cli-control">
                <label htmlFor="agent-profile-installation">
                  {text("agent.settings.cli")}
                </label>
                <div className="agent-profile-cli-row">
                  <select
                    id="agent-profile-installation"
                    required
                    value={
                      selectedInstallationAvailable
                        ? formValues.installationId
                        : ""
                    }
                    onChange={(event) => {
                      const installation = selectableInstallations.find(
                        (candidate) =>
                          candidate.installationId === event.target.value,
                      );
                      if (installation !== undefined) {
                        reviseForm((current) =>
                          agentProfileFormWithInstallation(
                            current,
                            installation,
                          ),
                        );
                      }
                    }}
                  >
                    {!selectedInstallationAvailable ? (
                      <option value="" disabled>
                        {text("agent.settings.cliUnavailable")}
                      </option>
                    ) : null}
                    {selectableInstallations.map((installation) => (
                      <option
                        value={installation.installationId}
                        key={installation.installationId}
                      >
                        {installation.kind === "custom"
                          ? `${text("agent.settings.customCli")} · `
                          : ""}
                        {installation.label} · {installation.version}
                      </option>
                    ))}
                  </select>
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => void chooseCustomCli()}
                  >
                    {text("agent.settings.addCustomCli")}
                  </button>
                </div>
                <p>{text("agent.settings.cliHint")}</p>
              </div>

              <fieldset className="agent-profile-model">
                <legend>{text("agent.settings.model")}</legend>
                <div className="agent-profile-model-options">
                  <label
                    className="agent-profile-model-option"
                    data-selected={
                      formValues.modelStrategy === "provider_default"
                    }
                  >
                    <input
                      name="agent-model-strategy"
                      type="radio"
                      value="provider_default"
                      checked={formValues.modelStrategy === "provider_default"}
                      onChange={() =>
                        reviseForm((current) => ({
                          ...current,
                          modelStrategy: "provider_default",
                        }))
                      }
                    />
                    <span>
                      <strong>{text("agent.settings.modelDefault")}</strong>
                      <small>{text("agent.settings.modelDefaultHint")}</small>
                    </span>
                  </label>
                  <label
                    className="agent-profile-model-option"
                    data-selected={formValues.modelStrategy === "pinned"}
                  >
                    <input
                      name="agent-model-strategy"
                      type="radio"
                      value="pinned"
                      disabled={!canPinModel}
                      checked={formValues.modelStrategy === "pinned"}
                      onChange={() =>
                        reviseForm((current) => ({
                          ...current,
                          modelStrategy: "pinned",
                        }))
                      }
                    />
                    <span>
                      <strong>{text("agent.settings.modelPinned")}</strong>
                      <small>{text("agent.settings.modelPinnedHint")}</small>
                    </span>
                  </label>
                </div>
                {formValues.modelStrategy === "pinned" ? (
                  <label className="agent-profile-model-input">
                    <span>{text("agent.settings.modelName")}</span>
                    <input
                      type="text"
                      autoCapitalize="none"
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={128}
                      value={formValues.pinnedModel}
                      placeholder={text("agent.settings.modelPlaceholder")}
                      onChange={(event) =>
                        reviseForm((current) => ({
                          ...current,
                          pinnedModel: event.target.value,
                        }))
                      }
                    />
                  </label>
                ) : null}
              </fieldset>

              <fieldset className="agent-profile-skills">
                <legend>{text("agent.settings.skills")}</legend>
                {settings.skills.length > 0 ? (
                  <div className="agent-profile-skill-grid">
                    {settings.skills.map((skill) => {
                      const checked = formValues.selectedSkillIds.includes(
                        skill.id,
                      );
                      return (
                        <label key={skill.id} data-selected={checked}>
                          <input
                            type="checkbox"
                            value={skill.id}
                            checked={checked}
                            onChange={(event) =>
                              reviseForm((current) => ({
                                ...current,
                                selectedSkillIds: event.target.checked
                                  ? [...current.selectedSkillIds, skill.id]
                                  : current.selectedSkillIds.filter(
                                      (skillId) => skillId !== skill.id,
                                    ),
                              }))
                            }
                          />
                          <span>{skill.id}</span>
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <p className="agent-settings-empty">
                    {text("agent.settings.skillsEmpty")}
                  </p>
                )}
                <p>{text("agent.settings.skillsHint")}</p>
              </fieldset>
            </fieldset>

            {!editable ? (
              <p className="agent-profile-validation" role="status">
                {text("agent.settings.readOnly")}
              </p>
            ) : validationCopy !== null ? (
              <p className="agent-profile-validation" role="status">
                {text(validationCopy)}
              </p>
            ) : dirty ? (
              <p className="agent-profile-switch-hint">
                {text("agent.settings.switchHint")}
              </p>
            ) : null}

            <footer className="agent-profile-actions">
              <span className="agent-profile-save-status" role="status">
                {statusCopy === null ? "" : text(statusCopy)}
              </span>
              <div>
                {dirty ? (
                  <button
                    className="button button-quiet"
                    type="button"
                    disabled={busy}
                    onClick={discardChanges}
                  >
                    {text("agent.settings.discard")}
                  </button>
                ) : null}
                <button
                  className="button button-primary"
                  type="submit"
                  disabled={
                    busy || !editable || !dirty || updateRequest === null
                  }
                >
                  {text(
                    operation === "saving"
                      ? "agent.settings.saving"
                      : "agent.settings.save",
                  )}
                </button>
              </div>
            </footer>
          </form>
        </>
      ) : null}
    </section>
  );
}

function SecretEditorDialog({
  editor,
  onCancel,
  onSaved,
}: {
  editor: SecretEditorState;
  onCancel: () => void;
  onSaved: (status: SecretStoreStatus) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [problemCode, setProblemCode] = useState<string | null>(null);
  const titleKey =
    editor.mode === "configure"
      ? editor.slot.configureTitle
      : editor.slot.replaceTitle;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  const saveSecret = async () => {
    if (value.length === 0 || saving) {
      return;
    }
    const submittedValue = value;
    setValue("");
    setProblemCode(null);
    setSaving(true);
    let saved = false;
    try {
      const result = await window.staticComic.putSecret({
        slotId: editor.slot.id,
        value: submittedValue,
      });
      if (!result.ok) {
        setProblemCode(result.problem.code);
        window.requestAnimationFrame(() => inputRef.current?.focus());
        return;
      }
      if (!result.value.available) {
        setProblemCode("secret.protection_unavailable");
        window.requestAnimationFrame(() => inputRef.current?.focus());
        return;
      }
      saved = true;
      onSaved(result.value);
    } catch {
      setProblemCode("secret.store_unavailable");
      window.requestAnimationFrame(() => inputRef.current?.focus());
    } finally {
      if (!saved) {
        setSaving(false);
      }
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="project-dialog secret-dialog"
      aria-labelledby="secret-editor-title"
      aria-describedby="secret-editor-description"
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) {
          onCancel();
        }
      }}
    >
      <form
        className="project-form secret-form"
        aria-busy={saving}
        onSubmit={(event) => {
          event.preventDefault();
          void saveSecret();
        }}
      >
        <header className="dialog-heading">
          <span className="dialog-index" aria-hidden="true">
            ◇
          </span>
          <div>
            <h2 id="secret-editor-title">{text(titleKey)}</h2>
            <p id="secret-editor-description">{text("settings.secretsHint")}</p>
          </div>
        </header>

        <label className="field">
          <span>{text("secret.apiKey")}</span>
          <input
            ref={inputRef}
            autoFocus
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            type="password"
            value={value}
            disabled={saving}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>

        {saving ? (
          <p className="operation-status" role="status">
            {text("secret.saving")}
          </p>
        ) : null}
        {problemCode !== null ? (
          <SecretProblemAlert
            code={problemCode}
            context="put"
            action={{
              label: text("secret.reenter"),
              onClick: () => {
                setProblemCode(null);
                inputRef.current?.focus();
              },
            }}
          />
        ) : null}

        <footer className="dialog-actions">
          <button
            className="button button-secondary"
            type="button"
            disabled={saving}
            onClick={onCancel}
          >
            {text("action.cancel")}
          </button>
          <button
            className="button button-primary"
            type="submit"
            disabled={saving || value.length === 0}
          >
            {saving ? text("secret.saving") : text("secret.save")}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

function CliProblemAlert({
  code,
  action,
}: {
  code: string;
  action: {
    label: string;
    onClick: () => void;
  };
}) {
  const problemCopy = cliDiscoveryProblemCopyFor(code);

  return (
    <div className="problem-alert" role="alert">
      <h2>{text(problemCopy.title)}</h2>
      <span>{text(problemCopy.body)}</span>
      <button
        className="button button-secondary problem-action"
        type="button"
        onClick={action.onClick}
      >
        {action.label}
      </button>
    </div>
  );
}

function SecretProblemAlert({
  code,
  context,
  action,
}: {
  code: string;
  context: SecretProblemContext;
  action: {
    disabled?: boolean;
    label: string;
    onClick: () => void;
  };
}) {
  const problemCopy = secretProblemCopyFor(code, context);

  return (
    <div className="problem-alert" role="alert" aria-busy={action.disabled}>
      <h2>{text(problemCopy.title)}</h2>
      <span>{text(problemCopy.body)}</span>
      <button
        className="button button-secondary problem-action"
        type="button"
        disabled={action.disabled}
        onClick={action.onClick}
      >
        {action.label}
      </button>
    </div>
  );
}

interface ProblemAlertProps {
  code: string;
  context: ProblemContext;
  action: {
    disabled?: boolean;
    label: string;
    onClick: () => void;
  };
}

function EngineProblemAlert({
  code,
  recovering,
  onRetry,
}: {
  code: string;
  recovering: boolean;
  onRetry: () => void;
}) {
  return (
    <ProblemAlert
      code={code}
      context="engine"
      action={{
        disabled: recovering,
        label: text(recovering ? "engine.recovering" : "action.tryAgain"),
        onClick: onRetry,
      }}
    />
  );
}

function ProblemAlert({ code, context, action }: ProblemAlertProps) {
  const problemCopy = problemCopyFor(code, context);

  return (
    <div className="problem-alert" role="alert" aria-busy={action.disabled}>
      <h2>{text(problemCopy.title)}</h2>
      <span>{text(problemCopy.body)}</span>
      <button
        className="button button-secondary problem-action"
        type="button"
        disabled={action.disabled}
        onClick={action.onClick}
      >
        {action.label}
      </button>
    </div>
  );
}

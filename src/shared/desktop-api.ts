import type {
  PrimaryAspectRatio,
  ProjectSnapshot
} from "./production-contract";
import type {
  ProjectSourcesSnapshot,
  SourceAnalysisSnapshot
} from "./script-analysis-contract";
import type {
  AgentTerminalCancelRequest,
  AgentTerminalInputRequest,
  AgentTerminalPublicEvent,
  AgentTerminalResizeRequest,
  AgentTerminalSessionProjection,
  StartAgentTerminalRequest
} from "./agent-terminal-contract";
import type {
  AgentSettingsSnapshot,
  CliInstallationProjection,
  UpdateAgentProfileRequest
} from "./agent-settings-contract";
import type {
  CliCapability,
  PutSecretRequest,
  RemoveSecretRequest,
  SecretStoreStatus
} from "./settings-contract";

export const desktopChannels = {
  chooseCreateDirectory: "project.choose-create-directory",
  createProject: "project.create",
  chooseAndOpenProject: "project.choose-and-open",
  chooseAndImportSourceScript: "source.choose-and-import",
  chooseAndReplaceSourceScript: "source.choose-and-replace",
  sourceNarrationSave: "source.narration-save",
  projectSources: "source.project-list",
  sourceAnalysis: "source.analysis",
  sourceAnalysisRun: "source.analysis-run",
  productionEvent: "engine.production-event",
  engineProblem: "engine.problem",
  retryEngineRecovery: "engine.retry-recovery",
  secretStatus: "settings.secret-status",
  putSecret: "settings.secret-put",
  removeSecret: "settings.secret-remove",
  discoverCliCapabilities: "settings.cli-discover",
  agentTerminalStart: "agent.terminal-start",
  agentTerminalInput: "agent.terminal-input",
  agentTerminalResize: "agent.terminal-resize",
  agentTerminalCancel: "agent.terminal-cancel",
  agentTerminalEvent: "agent.terminal-event",
  agentSettings: "agent.settings",
  agentProfileUpdate: "agent.profile-update",
  chooseCustomCliInstallation: "agent.choose-custom-cli"
} as const;

export interface DesktopProblem {
  code: string;
  retryable?: boolean;
}

export type DesktopResult<T> =
  | { ok: true; value: T }
  | { ok: false; problem: DesktopProblem };

export interface CreateProjectRequest {
  title: string;
  primaryAspectRatio: PrimaryAspectRatio;
}

export interface ImportSourceScriptRequest {
  expectedProjectRevision: string;
}

export interface ReplaceSourceScriptRequest {
  sourceId: string;
  expectedSourceSha256: string;
}

export interface SaveSourceNarrationRequest {
  sourceId: string;
  narrationText: string;
  expectedProjectRevision: string;
  expectedSourceSha256: string;
}

export interface SourceAnalysisRequest {
  sourceId: string;
}

export interface RunSourceAnalysisRequest extends SourceAnalysisRequest {
  expectedSourceSha256: string;
}

export interface RunSourceAnalysisResult {
  snapshot: SourceAnalysisSnapshot;
  resultDisposition: "generated" | "reused";
}

export type ScriptAnalysisProgressPhase =
  | "preparing"
  | "cache_check"
  | "agent"
  | "validating"
  | "saving";

export interface DesktopProductionEvent {
  cursor: number;
  type: string;
  projectId: string;
  occurredAt: string;
  sourceId?: string;
  phase?: ScriptAnalysisProgressPhase;
}

export interface StaticComicDesktopApi {
  bridgeVersion: 1;
  chooseCreateDirectory(): Promise<DesktopResult<string | null>>;
  createProject(
    request: CreateProjectRequest
  ): Promise<DesktopResult<ProjectSnapshot>>;
  chooseAndOpenProject(): Promise<DesktopResult<ProjectSnapshot | null>>;
  chooseAndImportSourceScript(
    request: ImportSourceScriptRequest
  ): Promise<DesktopResult<ProjectSourcesSnapshot | null>>;
  chooseAndReplaceSourceScript(
    request: ReplaceSourceScriptRequest
  ): Promise<DesktopResult<ProjectSourcesSnapshot | null>>;
  saveSourceNarration(
    request: SaveSourceNarrationRequest
  ): Promise<DesktopResult<ProjectSourcesSnapshot>>;
  getProjectSources(): Promise<DesktopResult<ProjectSourcesSnapshot>>;
  getSourceAnalysis(
    request: SourceAnalysisRequest
  ): Promise<DesktopResult<SourceAnalysisSnapshot>>;
  runSourceAnalysis(
    request: RunSourceAnalysisRequest
  ): Promise<DesktopResult<RunSourceAnalysisResult>>;
  onProductionEvent(
    listener: (event: DesktopProductionEvent) => void
  ): () => void;
  retryEngineRecovery(): Promise<DesktopResult<ProjectSnapshot | null>>;
  onEngineProblem(listener: (problem: DesktopProblem) => void): () => void;
  getSecretStatus(): Promise<DesktopResult<SecretStoreStatus>>;
  putSecret(request: PutSecretRequest): Promise<DesktopResult<SecretStoreStatus>>;
  removeSecret(
    request: RemoveSecretRequest
  ): Promise<DesktopResult<SecretStoreStatus>>;
  discoverCliCapabilities(): Promise<DesktopResult<CliCapability[]>>;
  startAgentTerminal(
    request: StartAgentTerminalRequest
  ): Promise<DesktopResult<AgentTerminalSessionProjection>>;
  sendAgentTerminalInput(
    request: AgentTerminalInputRequest
  ): Promise<DesktopResult<null>>;
  resizeAgentTerminal(
    request: AgentTerminalResizeRequest
  ): Promise<DesktopResult<null>>;
  cancelAgentTerminal(
    request: AgentTerminalCancelRequest
  ): Promise<DesktopResult<null>>;
  onAgentTerminalEvent(
    listener: (event: AgentTerminalPublicEvent) => void
  ): () => void;
  getAgentSettings(): Promise<DesktopResult<AgentSettingsSnapshot>>;
  updateAgentProfile(
    request: UpdateAgentProfileRequest
  ): Promise<DesktopResult<AgentSettingsSnapshot>>;
  chooseCustomCliInstallation(): Promise<
    DesktopResult<CliInstallationProjection | null>
  >;
}

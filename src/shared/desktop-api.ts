import type {
  PrimaryAspectRatio,
  ProjectSnapshot
} from "./production-contract";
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
}

export type DesktopResult<T> =
  | { ok: true; value: T }
  | { ok: false; problem: DesktopProblem };

export interface CreateProjectRequest {
  title: string;
  primaryAspectRatio: PrimaryAspectRatio;
}

export interface StaticComicDesktopApi {
  bridgeVersion: 1;
  chooseCreateDirectory(): Promise<DesktopResult<string | null>>;
  createProject(
    request: CreateProjectRequest
  ): Promise<DesktopResult<ProjectSnapshot>>;
  chooseAndOpenProject(): Promise<DesktopResult<ProjectSnapshot | null>>;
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

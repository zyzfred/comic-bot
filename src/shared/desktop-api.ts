import type {
  PrimaryAspectRatio,
  ProjectSnapshot
} from "./production-contract";

export const desktopChannels = {
  chooseCreateDirectory: "project.choose-create-directory",
  createProject: "project.create",
  chooseAndOpenProject: "project.choose-and-open",
  engineProblem: "engine.problem",
  retryEngineRecovery: "engine.retry-recovery"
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
}

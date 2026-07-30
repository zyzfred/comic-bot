import type { CliKind } from "./settings-contract";

export interface StartAgentTerminalRequest {
  profileId: string;
  installationId?: string;
  columns: number;
  rows: number;
}

export interface AgentTerminalSessionProjection {
  sessionId: string;
  profileId: string;
  profileLabel: string;
  runnerKind: CliKind | "custom";
  model: string;
  skillIds: string[];
}

export interface AgentTerminalInputRequest {
  sessionId: string;
  data: string;
}

export interface AgentTerminalResizeRequest {
  sessionId: string;
  columns: number;
  rows: number;
}

export interface AgentTerminalCancelRequest {
  sessionId: string;
}

export type AgentTerminalPublicEvent =
  | {
      type: "output";
      sessionId: string;
      data: string;
    }
  | {
      type: "exit";
      sessionId: string;
      reason: "exited" | "cancelled";
      exitCode: number;
    }
  | {
      type: "problem";
      sessionId: string;
      code: string;
    };

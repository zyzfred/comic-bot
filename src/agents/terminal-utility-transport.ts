import type {
  PtySessionCompletion,
  PtySessionOptions
} from "./pty-session-contract";

export const agentTerminalUtilityProtocolVersion = 1 as const;

export type AgentTerminalParentMessage =
  | {
      kind: "start";
      protocolVersion: typeof agentTerminalUtilityProtocolVersion;
      sessionId: string;
      invocation: PtySessionOptions;
    }
  | {
      kind: "input";
      protocolVersion: typeof agentTerminalUtilityProtocolVersion;
      sessionId: string;
      data: string;
    }
  | {
      kind: "resize";
      protocolVersion: typeof agentTerminalUtilityProtocolVersion;
      sessionId: string;
      columns: number;
      rows: number;
    }
  | {
      kind: "cancel";
      protocolVersion: typeof agentTerminalUtilityProtocolVersion;
      sessionId: string;
    };

export type AgentTerminalUtilityMessage =
  | {
      kind: "ready";
      protocolVersion: typeof agentTerminalUtilityProtocolVersion;
    }
  | {
      kind: "started";
      protocolVersion: typeof agentTerminalUtilityProtocolVersion;
      sessionId: string;
    }
  | {
      kind: "output";
      protocolVersion: typeof agentTerminalUtilityProtocolVersion;
      sessionId: string;
      data: string;
    }
  | ({
      kind: "exit";
      protocolVersion: typeof agentTerminalUtilityProtocolVersion;
      sessionId: string;
    } & PtySessionCompletion)
  | {
      kind: "problem";
      protocolVersion: typeof agentTerminalUtilityProtocolVersion;
      sessionId: string;
      code: string;
    };

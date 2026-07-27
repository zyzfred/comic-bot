import { PtySessionProblem } from "./agents/pty-session-contract";
import type { PtySession } from "./agents/pty-session-contract";
import { startPtySession } from "./agents/pty-session";
import type {
  AgentTerminalParentMessage,
  AgentTerminalUtilityMessage
} from "./agents/terminal-utility-transport";
import { agentTerminalUtilityProtocolVersion } from "./agents/terminal-utility-transport";
import { TerminalOutputBatcher } from "./agents/terminal-output-batcher";
import copy from "../docs/copy.zh-CN.json";

const parentPort = process.parentPort;

if (parentPort === undefined) {
  throw new Error("The Agent terminal must run as an Electron utility process.");
}

interface ActiveSession {
  session: PtySession;
  output: TerminalOutputBatcher;
}

const sessions = new Map<string, ActiveSession>();

parentPort.on("message", ({ data }: Electron.MessageEvent) => {
  if (!isParentMessage(data)) {
    return;
  }
  switch (data.kind) {
    case "start":
      start(data);
      break;
    case "input":
      useActiveSession(data.sessionId, (active) => {
        active.session.write(data.data);
      });
      break;
    case "resize":
      useActiveSession(data.sessionId, (active) => {
        active.session.resize(data.columns, data.rows);
      });
      break;
    case "cancel":
      useActiveSession(data.sessionId, (active) => {
        void active.session.cancel();
      });
      break;
  }
});

parentPort.postMessage({
  kind: "ready",
  protocolVersion: agentTerminalUtilityProtocolVersion
} satisfies AgentTerminalUtilityMessage);

function start(
  message: Extract<AgentTerminalParentMessage, { kind: "start" }>
): void {
  if (sessions.has(message.sessionId) || sessions.size >= 1) {
    postProblem(message.sessionId, new PtySessionProblem("agent.terminal_request_rejected"));
    return;
  }
  try {
    const output = new TerminalOutputBatcher(
      (data) =>
        parentPort.postMessage({
          kind: "output",
          protocolVersion: agentTerminalUtilityProtocolVersion,
          sessionId: message.sessionId,
          data
        } satisfies AgentTerminalUtilityMessage),
      {
        truncationNotice: `\r\n${copy["agent.outputTruncated"]}\r\n`
      }
    );
    const session = startPtySession(message.invocation, {
      onData(data) {
        output.push(data);
      }
    });
    const active = { session, output };
    sessions.set(message.sessionId, active);
    parentPort.postMessage({
      kind: "started",
      protocolVersion: agentTerminalUtilityProtocolVersion,
      sessionId: message.sessionId
    } satisfies AgentTerminalUtilityMessage);
    void session.completed.then((completion) => {
      output.flush();
      if (sessions.get(message.sessionId) === active) {
        sessions.delete(message.sessionId);
      }
      parentPort.postMessage({
        kind: "exit",
        protocolVersion: agentTerminalUtilityProtocolVersion,
        sessionId: message.sessionId,
        ...completion
      } satisfies AgentTerminalUtilityMessage);
    });
  } catch (error) {
    postProblem(message.sessionId, error);
  }
}

function useActiveSession(
  sessionId: string,
  operation: (active: ActiveSession) => void
): void {
  const active = sessions.get(sessionId);
  if (active === undefined) {
    return;
  }
  try {
    operation(active);
  } catch (error) {
    try {
      void active.session.cancel();
    } catch {
      // The session already failed; its process-group timers own cleanup.
    }
    postProblem(sessionId, error);
  }
}

function postProblem(sessionId: string, error: unknown): void {
  parentPort.postMessage({
    kind: "problem",
    protocolVersion: agentTerminalUtilityProtocolVersion,
    sessionId,
    code:
      error instanceof PtySessionProblem
        ? error.code
        : "agent.terminal_start_failed"
  } satisfies AgentTerminalUtilityMessage);
}

function isParentMessage(value: unknown): value is AgentTerminalParentMessage {
  if (
    typeof value !== "object" ||
    value === null ||
    !("kind" in value) ||
    !("protocolVersion" in value) ||
    value.protocolVersion !== agentTerminalUtilityProtocolVersion ||
    !("sessionId" in value) ||
    typeof value.sessionId !== "string" ||
    !/^agent_session_[A-Za-z0-9_-]+$/u.test(value.sessionId)
  ) {
    return false;
  }
  switch (value.kind) {
    case "start":
      return "invocation" in value && isInvocation(value.invocation);
    case "input":
      return "data" in value && typeof value.data === "string" && value.data.length <= 64 * 1024;
    case "resize":
      return (
        "columns" in value &&
        typeof value.columns === "number" &&
        "rows" in value &&
        typeof value.rows === "number"
      );
    case "cancel":
      return true;
    default:
      return false;
  }
}

function isInvocation(value: unknown): value is Extract<
  AgentTerminalParentMessage,
  { kind: "start" }
>["invocation"] {
  return (
    typeof value === "object" &&
    value !== null &&
    "executable" in value &&
    typeof value.executable === "string" &&
    "args" in value &&
    Array.isArray(value.args) &&
    value.args.every((argument) => typeof argument === "string") &&
    "cwd" in value &&
    typeof value.cwd === "string" &&
    "environment" in value &&
    typeof value.environment === "object" &&
    value.environment !== null &&
    Object.values(value.environment).every((item) => typeof item === "string") &&
    "redactionValues" in value &&
    Array.isArray(value.redactionValues) &&
    value.redactionValues.every((item) => typeof item === "string") &&
    "columns" in value &&
    typeof value.columns === "number" &&
    "rows" in value &&
    typeof value.rows === "number"
  );
}

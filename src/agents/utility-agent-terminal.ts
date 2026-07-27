import { utilityProcess } from "electron";
import type { UtilityProcess } from "electron";

import { PtySessionProblem } from "./pty-session-contract";
import type { PtySessionOptions } from "./pty-session-contract";
import type {
  AgentTerminalParentMessage,
  AgentTerminalUtilityMessage
} from "./terminal-utility-transport";
import { agentTerminalUtilityProtocolVersion } from "./terminal-utility-transport";

const startupTimeoutMs = 5_000;
const shutdownTimeoutMs = 5_000;

export type AgentTerminalEvent = Exclude<
  AgentTerminalUtilityMessage,
  { kind: "ready" }
>;

type PendingStart = {
  sessionId: string;
  resolve(): void;
  reject(error: unknown): void;
};

export class UtilityAgentTerminal {
  private child: UtilityProcess | null = null;
  private starting: Promise<void> | null = null;
  private ready = false;
  private stopping = false;
  private pendingStart: PendingStart | null = null;
  private activeSessionId: string | null = null;
  private terminatingSessionId: string | null = null;
  private shutdownOperation: Promise<void> | null = null;
  private readonly listeners = new Set<(event: AgentTerminalEvent) => void>();

  constructor(private readonly modulePath: string) {}

  onEvent(listener: (event: AgentTerminalEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(sessionId: string, invocation: PtySessionOptions): Promise<void> {
    if (
      this.stopping ||
      this.activeSessionId !== null ||
      this.terminatingSessionId !== null ||
      this.pendingStart !== null
    ) {
      return Promise.reject(
        new PtySessionProblem("agent.terminal_request_rejected")
      );
    }
    const started = new Promise<void>((resolve, reject) => {
      this.pendingStart = { sessionId, resolve, reject };
    });
    const pending = this.pendingStart!;
    void this.ensureProcess()
      .then(() => {
        if (this.pendingStart !== pending) {
          return;
        }
        const child = this.child;
        if (child === null) {
          throw new PtySessionProblem("agent.terminal_start_failed");
        }
        child.postMessage({
          kind: "start",
          protocolVersion: agentTerminalUtilityProtocolVersion,
          sessionId,
          invocation
        } satisfies AgentTerminalParentMessage);
      })
      .catch((error: unknown) => {
        if (this.pendingStart === pending) {
          this.pendingStart = null;
        }
        pending.reject(
          error instanceof PtySessionProblem
            ? error
            : new PtySessionProblem("agent.terminal_start_failed")
        );
      });
    return started;
  }

  write(sessionId: string, data: string): void {
    this.sendToActive({
      kind: "input",
      protocolVersion: agentTerminalUtilityProtocolVersion,
      sessionId,
      data
    });
  }

  resize(sessionId: string, columns: number, rows: number): void {
    this.sendToActive({
      kind: "resize",
      protocolVersion: agentTerminalUtilityProtocolVersion,
      sessionId,
      columns,
      rows
    });
  }

  cancel(sessionId: string): void {
    if (this.pendingStart?.sessionId === sessionId) {
      const pending = this.pendingStart;
      this.pendingStart = null;
      pending.reject(new PtySessionProblem("agent.terminal_start_failed"));
      if (this.ready) {
        this.child?.postMessage({
          kind: "cancel",
          protocolVersion: agentTerminalUtilityProtocolVersion,
          sessionId
        } satisfies AgentTerminalParentMessage);
      }
      return;
    }
    if (sessionId !== this.activeSessionId) {
      return;
    }
    this.child?.postMessage({
      kind: "cancel",
      protocolVersion: agentTerminalUtilityProtocolVersion,
      sessionId
    } satisfies AgentTerminalParentMessage);
  }

  shutdown(): Promise<void> {
    if (this.shutdownOperation !== null) {
      return this.shutdownOperation;
    }
    this.stopping = true;
    const child = this.child;
    const pendingSessionId = this.pendingStart?.sessionId ?? null;
    this.pendingStart?.reject(
      new PtySessionProblem("agent.terminal_start_failed")
    );
    this.pendingStart = null;
    const sessionId =
      this.activeSessionId ??
      this.terminatingSessionId ??
      (this.ready ? pendingSessionId : null);
    if (child === null) {
      this.activeSessionId = null;
      this.terminatingSessionId = null;
      this.ready = false;
      this.shutdownOperation = Promise.resolve();
      return this.shutdownOperation;
    }

    const waitForSession =
      sessionId !== null && this.ready
        ? this.waitForSessionTermination(child, sessionId)
        : Promise.resolve();

    if (sessionId !== null && this.ready) {
      this.terminatingSessionId = sessionId;
      child.postMessage({
        kind: "cancel",
        protocolVersion: agentTerminalUtilityProtocolVersion,
        sessionId
      } satisfies AgentTerminalParentMessage);
    }
    this.shutdownOperation = waitForSession.finally(() => {
      if (this.child === child) {
        this.child = null;
        this.ready = false;
        this.activeSessionId = null;
        this.terminatingSessionId = null;
        child.kill();
      }
    });
    return this.shutdownOperation;
  }

  private sendToActive(message: AgentTerminalParentMessage): void {
    if (
      this.child === null ||
      !this.ready ||
      message.sessionId !== this.activeSessionId
    ) {
      return;
    }
    this.child.postMessage(message);
  }

  private async ensureProcess(): Promise<void> {
    if (this.child !== null && this.ready) {
      return;
    }
    if (this.starting !== null) {
      return this.starting;
    }
    const operation = this.spawnAndWait();
    const tracked = operation.finally(() => {
      if (this.starting === tracked) {
        this.starting = null;
      }
    });
    this.starting = tracked;
    return tracked;
  }

  private spawnAndWait(): Promise<void> {
    if (this.stopping) {
      return Promise.reject(
        new PtySessionProblem("agent.terminal_start_failed")
      );
    }
    const child = utilityProcess.fork(this.modulePath, [], {
      serviceName: "static-comic-agent-terminal",
      stdio: "ignore"
    });
    this.child = child;
    this.ready = false;
    child.on("message", (message: unknown) => this.receive(child, message));
    child.once("exit", () => this.handleExit(child));
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        child.kill();
        reject(new PtySessionProblem("agent.terminal_start_failed"));
      }, startupTimeoutMs);
      const onMessage = (message: unknown) => {
        if (!isReadyMessage(message)) {
          return;
        }
        cleanup();
        this.ready = true;
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new PtySessionProblem("agent.terminal_start_failed"));
      };
      const onExit = () => {
        cleanup();
        reject(new PtySessionProblem("agent.terminal_start_failed"));
      };
      const cleanup = () => {
        clearTimeout(timeout);
        child.off("message", onMessage);
        child.off("error", onError);
        child.off("exit", onExit);
      };
      child.on("message", onMessage);
      child.once("error", onError);
      child.once("exit", onExit);
    });
  }

  private receive(child: UtilityProcess, message: unknown): void {
    if (child !== this.child || !isUtilityMessage(message) || message.kind === "ready") {
      return;
    }
    if (message.kind === "started") {
      const pending = this.pendingStart;
      if (pending?.sessionId !== message.sessionId) {
        return;
      }
      this.pendingStart = null;
      this.activeSessionId = message.sessionId;
      pending.resolve();
    } else if (message.kind === "problem") {
      if (this.pendingStart?.sessionId === message.sessionId) {
        const pending = this.pendingStart;
        this.pendingStart = null;
        pending.reject(new PtySessionProblem("agent.terminal_start_failed"));
      } else if (this.activeSessionId === message.sessionId) {
        this.activeSessionId = null;
        this.terminatingSessionId = message.sessionId;
      }
    } else if (message.kind === "exit") {
      if (this.activeSessionId === message.sessionId) {
        this.activeSessionId = null;
      }
      if (this.terminatingSessionId === message.sessionId) {
        this.terminatingSessionId = null;
      }
    }
    this.emit(message);
  }

  private handleExit(child: UtilityProcess): void {
    if (child !== this.child) {
      return;
    }
    this.child = null;
    this.ready = false;
    this.pendingStart?.reject(new PtySessionProblem("agent.terminal_start_failed"));
    const sessionId =
      this.activeSessionId ??
      this.terminatingSessionId ??
      this.pendingStart?.sessionId;
    this.pendingStart = null;
    this.activeSessionId = null;
    this.terminatingSessionId = null;
    if (sessionId !== null && sessionId !== undefined && !this.stopping) {
      this.emit({
        kind: "problem",
        protocolVersion: agentTerminalUtilityProtocolVersion,
        sessionId,
        code: "agent.terminal_interrupted"
      });
    }
  }

  private emit(event: AgentTerminalEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A renderer listener cannot take ownership of the utility lifecycle.
      }
    }
  }

  private waitForSessionTermination(
    child: UtilityProcess,
    sessionId: string
  ): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeout);
        child.off("message", onMessage);
        child.off("exit", finish);
        resolve();
      };
      const onMessage = (message: unknown) => {
        if (
          isUtilityMessage(message) &&
          message.kind === "exit" &&
          message.sessionId === sessionId
        ) {
          finish();
        }
      };
      const timeout = setTimeout(finish, shutdownTimeoutMs);
      child.on("message", onMessage);
      child.once("exit", finish);
    });
  }
}

function isReadyMessage(value: unknown): value is Extract<
  AgentTerminalUtilityMessage,
  { kind: "ready" }
> {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "ready" &&
    "protocolVersion" in value &&
    value.protocolVersion === agentTerminalUtilityProtocolVersion
  );
}

function isUtilityMessage(value: unknown): value is AgentTerminalUtilityMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    ["ready", "started", "output", "exit", "problem"].includes(
      String(value.kind)
    ) &&
    "protocolVersion" in value &&
    value.protocolVersion === agentTerminalUtilityProtocolVersion
  );
}

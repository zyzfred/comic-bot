import { randomUUID } from "node:crypto";

import { ipcMain } from "electron";
import type { WebContents } from "electron";

import type { AgentTerminalEvent } from "../agents/utility-agent-terminal";
import type { PtySessionOptions } from "../agents/pty-session-contract";
import type {
  AgentTerminalCancelRequest,
  AgentTerminalInputRequest,
  AgentTerminalPublicEvent,
  AgentTerminalResizeRequest,
  AgentTerminalSessionProjection,
  StartAgentTerminalRequest
} from "../shared/agent-terminal-contract";
import type { DesktopResult } from "../shared/desktop-api";
import { desktopChannels } from "../shared/desktop-api";
import { isTrustedMainFrame } from "./trusted-ipc";

interface AgentTerminalTransport {
  onEvent(listener: (event: AgentTerminalEvent) => void): () => void;
  start(sessionId: string, invocation: PtySessionOptions): Promise<void>;
  write(sessionId: string, data: string): void;
  resize(sessionId: string, columns: number, rows: number): void;
  cancel(sessionId: string): void;
}

export interface ResolvedAgentTerminalStart {
  invocation: PtySessionOptions;
  projection: Omit<AgentTerminalSessionProjection, "sessionId">;
}

interface AgentTerminalIpcDependencies {
  terminal: AgentTerminalTransport;
  resolveStart(
    request: StartAgentTerminalRequest
  ): Promise<ResolvedAgentTerminalStart>;
}

interface ActiveTerminal {
  sessionId: string;
  owner: WebContents;
  onOwnerDestroyed(): void;
}

export function registerAgentTerminalIpc({
  terminal,
  resolveStart
}: AgentTerminalIpcDependencies): void {
  let active: ActiveTerminal | null = null;

  terminal.onEvent((event) => {
    if (active?.sessionId !== event.sessionId) {
      return;
    }
    const owner = active.owner;
    if (owner.isDestroyed()) {
      terminal.cancel(event.sessionId);
      clearActive(event.sessionId);
      return;
    }
    const projected = toPublicEvent(event);
    if (projected !== null) {
      owner.send(desktopChannels.agentTerminalEvent, projected);
    }
    if (event.kind === "exit" || event.kind === "problem") {
      clearActive(event.sessionId);
    }
  });

  ipcMain.handle(
    desktopChannels.agentTerminalStart,
    async (
      event,
      request: StartAgentTerminalRequest
    ): Promise<DesktopResult<AgentTerminalSessionProjection>> => {
      if (!isTrustedMainFrame(event) || !isStartRequest(request)) {
        return rejectedRequest();
      }
      if (active !== null) {
        return problem("agent.terminal_busy");
      }
      const sessionId = `agent_session_${randomUUID()}`;
      const onOwnerDestroyed = () => {
        if (active?.sessionId === sessionId) {
          terminal.cancel(sessionId);
          active = null;
        }
      };
      active = { sessionId, owner: event.sender, onOwnerDestroyed };
      event.sender.once("destroyed", onOwnerDestroyed);
      try {
        const resolved = await resolveStart(request);
        if (
          active?.sessionId !== sessionId ||
          event.sender.isDestroyed()
        ) {
          throw new Error("Agent terminal owner is unavailable.");
        }
        await terminal.start(sessionId, resolved.invocation);
        if (
          active?.sessionId !== sessionId ||
          event.sender.isDestroyed()
        ) {
          terminal.cancel(sessionId);
          throw new Error("Agent terminal owner is unavailable.");
        }
        return {
          ok: true,
          value: { sessionId, ...resolved.projection }
        };
      } catch (error) {
        clearActive(sessionId);
        return problem(problemCode(error, "agent.terminal_start_failed"));
      }
    }
  );

  ipcMain.handle(
    desktopChannels.agentTerminalInput,
    async (
      event,
      request: AgentTerminalInputRequest
    ): Promise<DesktopResult<null>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isInputRequest(request) ||
        !ownsActiveSession(active, event.sender, request.sessionId)
      ) {
        return rejectedRequest();
      }
      terminal.write(request.sessionId, request.data);
      return { ok: true, value: null };
    }
  );

  ipcMain.handle(
    desktopChannels.agentTerminalResize,
    async (
      event,
      request: AgentTerminalResizeRequest
    ): Promise<DesktopResult<null>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isResizeRequest(request) ||
        !ownsActiveSession(active, event.sender, request.sessionId)
      ) {
        return rejectedRequest();
      }
      terminal.resize(request.sessionId, request.columns, request.rows);
      return { ok: true, value: null };
    }
  );

  ipcMain.handle(
    desktopChannels.agentTerminalCancel,
    async (
      event,
      request: AgentTerminalCancelRequest
    ): Promise<DesktopResult<null>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isCancelRequest(request) ||
        !ownsActiveSession(active, event.sender, request.sessionId)
      ) {
        return rejectedRequest();
      }
      terminal.cancel(request.sessionId);
      return { ok: true, value: null };
    }
  );

  function clearActive(sessionId: string): void {
    if (active?.sessionId !== sessionId) {
      return;
    }
    active.owner.off("destroyed", active.onOwnerDestroyed);
    active = null;
  }
}

function toPublicEvent(event: AgentTerminalEvent): AgentTerminalPublicEvent | null {
  switch (event.kind) {
    case "output":
      return { type: "output", sessionId: event.sessionId, data: event.data };
    case "exit":
      return {
        type: "exit",
        sessionId: event.sessionId,
        reason: event.reason,
        exitCode: event.exitCode
      };
    case "problem":
      return { type: "problem", sessionId: event.sessionId, code: event.code };
    case "started":
      return null;
  }
}

function ownsActiveSession(
  active: ActiveTerminal | null,
  sender: WebContents,
  sessionId: string
): boolean {
  return active?.sessionId === sessionId && active.owner === sender;
}

function isStartRequest(value: unknown): value is StartAgentTerminalRequest {
  return (
    (exactObject(value, ["columns", "profileId", "rows"]) ||
      exactObject(value, [
        "columns",
        "installationId",
        "profileId",
        "rows"
    ])) &&
    typeof value.profileId === "string" &&
    value.profileId.length <= 128 &&
    /^agent_profile_[A-Za-z0-9_-]+$/u.test(value.profileId) &&
    (!("installationId" in value) ||
      (typeof value.installationId === "string" &&
        value.installationId.length <= 128 &&
        /^cli_installation_[A-Za-z0-9_-]+$/u.test(value.installationId))) &&
    validDimensions(value.columns, value.rows)
  );
}

function isInputRequest(value: unknown): value is AgentTerminalInputRequest {
  return (
    exactObject(value, ["data", "sessionId"]) &&
    validSessionId(value.sessionId) &&
    typeof value.data === "string" &&
    value.data.length > 0 &&
    Buffer.byteLength(value.data, "utf8") <= 64 * 1024
  );
}

function isResizeRequest(value: unknown): value is AgentTerminalResizeRequest {
  return (
    exactObject(value, ["columns", "rows", "sessionId"]) &&
    validSessionId(value.sessionId) &&
    validDimensions(value.columns, value.rows)
  );
}

function isCancelRequest(value: unknown): value is AgentTerminalCancelRequest {
  return (
    exactObject(value, ["sessionId"]) && validSessionId(value.sessionId)
  );
}

function exactObject<T extends string>(
  value: unknown,
  keys: readonly T[]
): value is Record<T, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).sort().join(",") === [...keys].sort().join(",")
  );
}

function validSessionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^agent_session_[A-Za-z0-9_-]+$/u.test(value)
  );
}

function validDimensions(columns: unknown, rows: unknown): boolean {
  return (
    typeof columns === "number" &&
    Number.isInteger(columns) &&
    columns >= 2 &&
    columns <= 500 &&
    typeof rows === "number" &&
    Number.isInteger(rows) &&
    rows >= 1 &&
    rows <= 200
  );
}

function problem<T>(code: string): DesktopResult<T> {
  return { ok: false, problem: { code } };
}

function rejectedRequest<T>(): DesktopResult<T> {
  return problem("agent.terminal_request_rejected");
}

function problemCode(error: unknown, fallback: string): string {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : fallback;
}

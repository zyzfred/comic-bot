import { EventEmitter } from "node:events";

import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fork: vi.fn()
}));

vi.mock("electron", () => ({
  utilityProcess: { fork: mocks.fork }
}));

import type { PtySessionOptions } from "../../src/agents/pty-session-contract";
import { UtilityAgentTerminal } from "../../src/agents/utility-agent-terminal";

class FakeUtilityProcess extends EventEmitter {
  readonly posted: unknown[] = [];
  autoExitOnCancel = true;
  synchronousExitOnCancel = false;
  killCount = 0;

  postMessage(message: unknown): void {
    this.posted.push(message);
    if (
      this.autoExitOnCancel &&
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "cancel" &&
      "sessionId" in message &&
      typeof message.sessionId === "string"
    ) {
      const emitExit = () => {
        this.emit("message", {
          kind: "exit",
          protocolVersion: 1,
          sessionId: message.sessionId,
          reason: "cancelled",
          exitCode: 137,
          signal: 9
        });
      };
      if (this.synchronousExitOnCancel) {
        emitExit();
      } else {
        queueMicrotask(emitExit);
      }
    }
  }

  kill(): boolean {
    this.killCount += 1;
    return true;
  }
}

const invocation: PtySessionOptions = {
  executable: "/bin/cat",
  args: [],
  cwd: "/tmp",
  environment: { PATH: "/usr/bin:/bin" },
  redactionValues: [],
  columns: 80,
  rows: 24
};

beforeEach(() => {
  mocks.fork.mockReset();
});

test("a pending terminal start reserves the single session before utility startup", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const terminal = new UtilityAgentTerminal("/app/agent-utility.js");

  const firstStart = terminal.start("agent_session_first", invocation);
  const secondStart = terminal.start("agent_session_second", invocation);
  const secondRejection = expect(secondStart).rejects.toMatchObject({
    code: "agent.terminal_request_rejected"
  });
  child.emit("message", { kind: "ready", protocolVersion: 1 });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));

  const startMessages = child.posted.filter(
    (message): message is { kind: string; sessionId: string } =>
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "start" &&
      "sessionId" in message &&
      typeof message.sessionId === "string"
  );
  expect(startMessages).toEqual([
    expect.objectContaining({
      kind: "start",
      sessionId: "agent_session_first"
    })
  ]);
  await secondRejection;

  child.emit("message", {
    kind: "started",
    protocolVersion: 1,
    sessionId: "agent_session_first"
  });
  await expect(firstStart).resolves.toBeUndefined();
  await terminal.shutdown();
});

test("cancelling before utility readiness prevents a ghost process start", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const terminal = new UtilityAgentTerminal("/app/agent-utility.js");

  const start = terminal.start("agent_session_cancelled_early", invocation);
  const rejected = start.catch((error: unknown) => error);
  terminal.cancel("agent_session_cancelled_early");
  child.emit("message", { kind: "ready", protocolVersion: 1 });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));

  expect(
    child.posted.some(
      (message) =>
        typeof message === "object" &&
        message !== null &&
        "kind" in message &&
        message.kind === "start"
    )
  ).toBe(false);
  expect(await rejected).toMatchObject({ code: "agent.terminal_start_failed" });
  await terminal.shutdown();
});

test("a terminal problem keeps the transport reserved until utility cleanup exits", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const terminal = new UtilityAgentTerminal("/app/agent-utility.js");
  const firstStart = terminal.start("agent_session_problem", invocation);
  child.emit("message", { kind: "ready", protocolVersion: 1 });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  child.emit("message", {
    kind: "started",
    protocolVersion: 1,
    sessionId: "agent_session_problem"
  });
  await firstStart;

  child.emit("message", {
    kind: "problem",
    protocolVersion: 1,
    sessionId: "agent_session_problem",
    code: "agent.terminal_interrupted"
  });
  await expect(
    terminal.start("agent_session_during_cleanup", invocation)
  ).rejects.toMatchObject({ code: "agent.terminal_request_rejected" });
  child.emit("message", {
    kind: "exit",
    protocolVersion: 1,
    sessionId: "agent_session_problem",
    reason: "cancelled",
    exitCode: 137,
    signal: 9
  });

  const secondStart = terminal.start("agent_session_after_problem", invocation);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(child.posted).toContainEqual(
    expect.objectContaining({
      kind: "start",
      sessionId: "agent_session_after_problem"
    })
  );
  child.emit("message", {
    kind: "started",
    protocolVersion: 1,
    sessionId: "agent_session_after_problem"
  });
  await secondStart;
  await terminal.shutdown();
});

test("shutdown asks the active PTY tree to cancel before killing its utility owner", async () => {
  const child = new FakeUtilityProcess();
  child.autoExitOnCancel = false;
  mocks.fork.mockReturnValue(child);
  const terminal = new UtilityAgentTerminal("/app/agent-utility.js");
  const start = terminal.start("agent_session_shutdown", invocation);
  child.emit("message", { kind: "ready", protocolVersion: 1 });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  child.emit("message", {
    kind: "started",
    protocolVersion: 1,
    sessionId: "agent_session_shutdown"
  });
  await start;

  const shutdown = terminal.shutdown();
  expect(child.posted).toContainEqual({
    kind: "cancel",
    protocolVersion: 1,
    sessionId: "agent_session_shutdown"
  });
  expect(child.killCount).toBe(0);

  child.emit("message", {
    kind: "exit",
    protocolVersion: 1,
    sessionId: "agent_session_shutdown",
    reason: "cancelled",
    exitCode: 137,
    signal: 9
  });
  await shutdown;
  expect(child.killCount).toBe(1);
});

test("shutdown observes an immediate utility exit without waiting for its timeout", async () => {
  const child = new FakeUtilityProcess();
  child.synchronousExitOnCancel = true;
  mocks.fork.mockReturnValue(child);
  const terminal = new UtilityAgentTerminal("/app/agent-utility.js");
  const start = terminal.start("agent_session_immediate_shutdown", invocation);
  child.emit("message", { kind: "ready", protocolVersion: 1 });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  child.emit("message", {
    kind: "started",
    protocolVersion: 1,
    sessionId: "agent_session_immediate_shutdown"
  });
  await start;

  await terminal.shutdown();

  expect(child.killCount).toBe(1);
});

import { expect, test, vi } from "vitest";

import { registerAgentTerminalIpc } from "../../src/main/agent-terminal-ipc";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => unknown>(),
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: any[]) => unknown) => {
      electronBoundary.handlers.set(channel, handler);
    }),
  },
}));

vi.mock("../../src/main/trusted-ipc", () => ({
  isTrustedMainFrame: () => true,
}));

test("the Agent terminal start IPC accepts one exact interactive Installation binding", async () => {
  const start = vi.fn().mockResolvedValue(undefined);
  const resolveStart = vi.fn().mockResolvedValue({
    invocation: {
      executable: "/private/kimi",
      args: [],
      cwd: "/private/project.staticcomic",
      environment: {},
      redactionValues: [],
      columns: 100,
      rows: 30,
    },
    projection: {
      profileId: "agent_profile_script_editor",
      profileLabel: "剧本整理",
      runnerKind: "kimi",
      model: "跟随服务默认",
      skillIds: ["staticcomic-script-editor"],
    },
  });
  registerAgentTerminalIpc({
    terminal: {
      onEvent: vi.fn(() => () => undefined),
      start,
      write: vi.fn(),
      resize: vi.fn(),
      cancel: vi.fn(),
    },
    resolveStart,
  });
  const handler = electronBoundary.handlers.get(desktopChannels.agentTerminalStart);
  const sender = {
    once: vi.fn(),
    off: vi.fn(),
    isDestroyed: () => false,
    send: vi.fn(),
  };
  const request = {
    profileId: "agent_profile_script_editor",
    installationId: "cli_installation_kimi_default",
    columns: 100,
    rows: 30,
  };

  await expect(handler!({ sender }, request)).resolves.toMatchObject({
    ok: true,
    value: {
      sessionId: expect.stringMatching(/^agent_session_/u),
      runnerKind: "kimi",
    },
  });
  expect(resolveStart).toHaveBeenCalledWith(request);
  expect(start).toHaveBeenCalledOnce();
});

test("the Agent terminal start IPC rejects an unbounded Installation identifier", async () => {
  const resolveStart = vi.fn();
  registerAgentTerminalIpc({
    terminal: {
      onEvent: vi.fn(() => () => undefined),
      start: vi.fn(),
      write: vi.fn(),
      resize: vi.fn(),
      cancel: vi.fn(),
    },
    resolveStart,
  });
  const handler = electronBoundary.handlers.get(desktopChannels.agentTerminalStart);

  await expect(
    handler!(
      { sender: {} },
      {
        profileId: "agent_profile_script_editor",
        installationId: `cli_installation_${"a".repeat(256)}`,
        columns: 100,
        rows: 30,
      },
    ),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "agent.terminal_request_rejected" },
  });
  expect(resolveStart).not.toHaveBeenCalled();
});

test("the Agent terminal start IPC rejects an unbounded Profile identifier", async () => {
  const resolveStart = vi.fn();
  registerAgentTerminalIpc({
    terminal: {
      onEvent: vi.fn(() => () => undefined),
      start: vi.fn(),
      write: vi.fn(),
      resize: vi.fn(),
      cancel: vi.fn(),
    },
    resolveStart,
  });
  const handler = electronBoundary.handlers.get(desktopChannels.agentTerminalStart);

  await expect(
    handler!(
      { sender: {} },
      {
        profileId: `agent_profile_${"a".repeat(256)}`,
        columns: 100,
        rows: 30,
      },
    ),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "agent.terminal_request_rejected" },
  });
  expect(resolveStart).not.toHaveBeenCalled();
});

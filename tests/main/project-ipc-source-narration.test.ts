import { expect, test, vi } from "vitest";

import {
  ProductionProblem,
  type ProductionEngine
} from "../../src/engine/production-engine";
import { registerProjectIpc } from "../../src/main/project-ipc";

const electronBoundary = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>()
}));

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [],
    getFocusedWindow: () => null
  },
  dialog: {
    showOpenDialog: vi.fn()
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      electronBoundary.handlers.set(channel, handler);
    })
  }
}));

vi.mock("../../src/main/trusted-ipc", () => ({
  isTrustedMainFrame: () => true
}));

test("the narration save IPC validates one portable command and returns the new Project revision", async () => {
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted"
  });
  const inspect = vi.fn().mockResolvedValue({
    revision: "b".repeat(64),
    sources: []
  });
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.narration-save");

  expect(handler).toBeDefined();
  const request = {
    sourceId: "source_fixture",
    narrationText: "人工确认的旁白。",
    expectedProjectRevision: "a".repeat(64),
    expectedSourceSha256: "c".repeat(64)
  };
  const result = await handler!({}, request);

  expect(execute).toHaveBeenCalledWith({
    type: "source.narration.save",
    commandId: expect.stringMatching(/^command_/u),
    input: request
  });
  expect(inspect).toHaveBeenCalledWith({ type: "project.sources" });
  expect(result).toEqual({
    ok: true,
    value: { revision: "b".repeat(64), sources: [] }
  });
});

test("the Script Analysis IPC preserves a non-retryable production problem", async () => {
  const execute = vi.fn().mockRejectedValue(
    new ProductionProblem(
      "script_analysis.resource_limit",
      "validator details must stay internal",
      { retryable: false }
    )
  );
  const inspect = vi.fn().mockResolvedValue({
    sourceId: "source_fixture",
    status: "ready",
    analysis: null,
    problem: null
  });
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.analysis-run");

  expect(handler).toBeDefined();
  const result = await handler!({}, {
    sourceId: "source_fixture",
    expectedSourceSha256: "a".repeat(64)
  });

  expect(result).toEqual({
    ok: false,
    problem: {
      code: "script_analysis.resource_limit",
      retryable: false
    }
  });
});

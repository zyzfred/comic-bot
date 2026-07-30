import { beforeEach, expect, test, vi } from "vitest";

import {
  ProductionProblem,
  type ProductionEngine,
} from "../../src/engine/production-engine";
import { registerProjectIpc } from "../../src/main/project-ipc";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  showOpenDialog: vi.fn(),
}));

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [],
    getFocusedWindow: () => null,
  },
  dialog: { showOpenDialog: electronBoundary.showOpenDialog },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      electronBoundary.handlers.set(channel, handler);
    }),
  },
}));

vi.mock("../../src/main/trusted-ipc", () => ({
  isTrustedMainFrame: () => true,
}));

beforeEach(() => {
  electronBoundary.handlers.clear();
  electronBoundary.showOpenDialog.mockReset();
});

test("one desktop import selection submits every chosen Source in picker order", async () => {
  const sourcePaths = ["/scripts/第一章.txt", "/scripts/第二章.txt"];
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: sourcePaths,
  });
  const importedSnapshot = {
    revision: "b".repeat(64),
    sources: [
      { id: "source_first", originalFilename: "第一章.txt" },
      { id: "source_second", originalFilename: "第二章.txt" },
    ],
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue(importedSnapshot);
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get(
    desktopChannels.chooseAndImportSourceScript,
  );

  await expect(
    handler!({}, { expectedProjectRevision: "a".repeat(64) }),
  ).resolves.toEqual({ ok: true, value: importedSnapshot });
  expect(electronBoundary.showOpenDialog).toHaveBeenCalledWith({
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "文本文件", extensions: ["txt"] }],
  });
  expect(execute).toHaveBeenCalledWith({
    type: "source.import_batch",
    commandId: expect.stringMatching(/^command_/u),
    input: {
      sourcePaths,
      expectedProjectRevision: "a".repeat(64),
    },
  });
  expect(inspect).toHaveBeenCalledWith({ type: "project.sources" });
});

test.each(["source.empty", "project.revision_stale"])(
  "%s returns to import instead of offering Source replacement",
  async (problemCode) => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/scripts/空白.txt"],
  });
  const engine = {
    execute: vi
      .fn()
      .mockRejectedValue(
        new ProductionProblem(problemCode, "The import selection is stale."),
      ),
    inspect: vi.fn(),
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get(
    desktopChannels.chooseAndImportSourceScript,
  );

  await expect(
    handler!({}, { expectedProjectRevision: "a".repeat(64) }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "source.import_failed" },
  });
  },
);

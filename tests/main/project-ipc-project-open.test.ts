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

test("cancelling Project selection preserves the current session without side effects", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: true,
    filePaths: [],
  });
  const execute = vi.fn();
  const inspect = vi.fn();
  const revokeAll = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      release: vi.fn(),
      revokeAll,
    },
  });

  const result = await projectOpenHandler()({});

  expect(result).toEqual({ ok: true, value: null });
  expect(execute).not.toHaveBeenCalled();
  expect(inspect).not.toHaveBeenCalled();
  expect(revokeAll).not.toHaveBeenCalled();
});

test("opening another Project closes the current session before revoking media access and opening the selection", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects/next.staticcomic"],
  });
  const calls: string[] = [];
  const currentIdentity = {
    schemaVersion: 2,
    projectId: `project_${"a".repeat(152)}`,
    packagePath: "/projects/current.staticcomic",
    device: "10",
    inode: "20",
  };
  const nextSnapshot = projectSnapshot(
    "project_next",
    "/projects/next.staticcomic",
  );
  const inspect = vi.fn(async (query: { type: string }) => {
    calls.push(`inspect:${query.type}`);
    return query.type === "project.runtime_identity"
      ? currentIdentity
      : nextSnapshot;
  });
  const execute = vi.fn(async (command: { type: string; input?: unknown }) => {
    calls.push(`execute:${command.type}`);
    return { commandId: "command_fixture", status: "accepted" };
  });
  const revokeAll = vi.fn(() => calls.push("grants:revoke"));
  registerProjectIpc(engineWith({ execute, inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      release: vi.fn(),
      revokeAll,
    },
  });

  await expect(projectOpenHandler()({})).resolves.toEqual({
    ok: true,
    value: nextSnapshot,
  });
  expect(calls).toEqual([
    "inspect:project.runtime_identity",
    "execute:project.close",
    "grants:revoke",
    "execute:project.open",
    "inspect:project.snapshot",
  ]);
  expect(execute).toHaveBeenNthCalledWith(1, {
    type: "project.close",
    commandId: expect.stringMatching(/^command_/u),
  });
  expect(execute).toHaveBeenNthCalledWith(2, {
    type: "project.open",
    commandId: expect.stringMatching(/^command_/u),
    input: { packagePath: "/projects/next.staticcomic" },
  });
});

test("a moved current Project is closed and revoked before opening a new selection", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects/next.staticcomic"],
  });
  const nextSnapshot = projectSnapshot(
    "project_next",
    "/projects/next.staticcomic",
  );
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") {
      throw new ProductionProblem(
        "project.root_changed",
        "The current Project root moved or was replaced.",
      );
    }
    return nextSnapshot;
  });
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const revokeAll = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      release: vi.fn(),
      revokeAll,
    },
  });

  await expect(projectOpenHandler()({})).resolves.toEqual({
    ok: true,
    value: nextSnapshot,
  });
  expect(execute).toHaveBeenNthCalledWith(1, {
    type: "project.close",
    commandId: expect.stringMatching(/^command_/u),
  });
  expect(revokeAll).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenNthCalledWith(2, {
    type: "project.open",
    commandId: expect.stringMatching(/^command_/u),
    input: { packagePath: "/projects/next.staticcomic" },
  });
});

test("a recovery-required Project is closed before reopening the selected package", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects/recovering.staticcomic"],
  });
  const recoveredSnapshot = projectSnapshot(
    "project_recovered",
    "/projects/recovering.staticcomic",
  );
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") {
      throw new ProductionProblem(
        "project.recovery_required",
        "The current Project must be reopened.",
      );
    }
    return recoveredSnapshot;
  });
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const revokeAll = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      release: vi.fn(),
      revokeAll,
    },
  });

  await expect(projectOpenHandler()({})).resolves.toEqual({
    ok: true,
    value: recoveredSnapshot,
  });
  expect(execute).toHaveBeenNthCalledWith(1, {
    type: "project.close",
    commandId: expect.stringMatching(/^command_/u),
  });
  expect(revokeAll).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenNthCalledWith(2, {
    type: "project.open",
    commandId: expect.stringMatching(/^command_/u),
    input: { packagePath: "/projects/recovering.staticcomic" },
  });
});

test("a moved current Project reports a lost session when the new selection also fails", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects/broken.staticcomic"],
  });
  const inspect = vi.fn().mockRejectedValue(new ProductionProblem(
    "project.root_changed",
    "The current Project root moved or was replaced.",
  ));
  const execute = vi.fn(async (command: { type: string }) => {
    if (command.type === "project.open") {
      throw new ProductionProblem(
        "project.package_invalid",
        "The selected Project package is invalid.",
      );
    }
    return { commandId: "command_fixture", status: "accepted" };
  });
  const revokeAll = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      release: vi.fn(),
      revokeAll,
    },
  });

  await expect(projectOpenHandler()({})).resolves.toEqual({
    ok: false,
    problem: { code: "project.session_lost" },
  });
  expect(execute).toHaveBeenCalledTimes(2);
  expect(revokeAll).toHaveBeenCalledOnce();
});

test("an uncertain current Project close revokes media access and reports a lost session", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects/next.staticcomic"],
  });
  const currentIdentity = {
    schemaVersion: 2,
    projectId: "project_current",
    packagePath: "/projects/current.staticcomic",
    device: "10",
    inode: "20",
  };
  const inspect = vi.fn().mockResolvedValue(currentIdentity);
  const execute = vi.fn(async (command: { type: string }) => {
    if (command.type === "project.close") {
      throw new ProductionProblem(
        "engine.coordinator_stop_failed",
        "The Project Store closed after a coordinator stop failed.",
      );
    }
    return { commandId: "command_fixture", status: "accepted" };
  });
  const revokeAll = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      release: vi.fn(),
      revokeAll,
    },
  });

  await expect(projectOpenHandler()({})).resolves.toEqual({
    ok: false,
    problem: { code: "project.session_lost" },
  });
  expect(execute).toHaveBeenCalledOnce();
  expect(revokeAll).toHaveBeenCalledOnce();
});

test("a failed Project switch returns the verified restored snapshot with the original problem as a notice", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects/broken.staticcomic"],
  });
  const currentIdentity = {
    schemaVersion: 2,
    projectId: "project_current",
    packagePath: "/projects/current.staticcomic",
    device: "10",
    inode: "20",
  };
  const restoredSnapshot = projectSnapshot(
    "project_current",
    "/projects/current.staticcomic",
  );
  const inspect = vi.fn(async (query: { type: string }) =>
    query.type === "project.runtime_identity"
      ? currentIdentity
      : restoredSnapshot,
  );
  const execute = vi.fn(
    async (command: { type: string; input?: { packagePath?: string } }) => {
      if (
        command.type === "project.open" &&
        command.input?.packagePath === "/projects/broken.staticcomic"
      ) {
        throw new ProductionProblem(
          "project.package_invalid",
          "The selected Project package is invalid.",
        );
      }
      return { commandId: "command_fixture", status: "accepted" };
    },
  );
  const revokeAll = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      release: vi.fn(),
      revokeAll,
    },
  });

  await expect(projectOpenHandler()({})).resolves.toEqual({
    ok: true,
    value: restoredSnapshot,
    notice: { code: "project.package_invalid" },
  });
  expect(execute).toHaveBeenNthCalledWith(3, {
    type: "project.open",
    commandId: expect.stringMatching(/^command_/u),
    input: {
      packagePath: "/projects/current.staticcomic",
      expectedRuntimeIdentity: currentIdentity,
    },
  });
  expect(revokeAll).toHaveBeenCalledOnce();
});

test("a Project switch reports a lost session when both the selection and previous Project fail to open", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects/broken.staticcomic"],
  });
  const currentIdentity = {
    schemaVersion: 2,
    projectId: "project_current",
    packagePath: "/projects/current.staticcomic",
    device: "10",
    inode: "20",
  };
  const inspect = vi.fn().mockResolvedValue(currentIdentity);
  const execute = vi.fn(async (command: { type: string }) => {
    if (command.type === "project.open") {
      throw new ProductionProblem(
        "project.open_failed",
        "The Project could not be opened.",
      );
    }
    return { commandId: "command_fixture", status: "accepted" };
  });
  const revokeAll = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      release: vi.fn(),
      revokeAll,
    },
  });

  await expect(projectOpenHandler()({})).resolves.toEqual({
    ok: false,
    problem: { code: "project.session_lost" },
  });
  expect(execute).toHaveBeenCalledTimes(3);
  expect(revokeAll).toHaveBeenCalledOnce();
});

test("opening a Project without a current session does not close or revoke anything", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects/next.staticcomic"],
  });
  const nextSnapshot = projectSnapshot(
    "project_next",
    "/projects/next.staticcomic",
  );
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") {
      throw new ProductionProblem(
        "project.not_open",
        "No Project is currently open.",
      );
    }
    return nextSnapshot;
  });
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const revokeAll = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      release: vi.fn(),
      revokeAll,
    },
  });

  await expect(projectOpenHandler()({})).resolves.toEqual({
    ok: true,
    value: nextSnapshot,
  });
  expect(execute).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenCalledWith({
    type: "project.open",
    commandId: expect.stringMatching(/^command_/u),
    input: { packagePath: "/projects/next.staticcomic" },
  });
  expect(revokeAll).not.toHaveBeenCalled();
});

test("opening a newer Project returns its read-only compatibility snapshot through Main IPC", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects/future.staticcomic"],
  });
  const futureSnapshot = {
    revision: "b".repeat(64),
    eventCursor: 0 as const,
    access: {
      mode: "read_only_compatibility" as const,
      schemaVersion: 5,
      supportedSchemaVersion: 2 as const,
      reason: "newer_project_version" as const,
    },
    project: {
      id: "project_future",
      title: "未来项目",
      packagePath: "/projects/future.staticcomic",
    },
  };
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") {
      throw new ProductionProblem(
        "project.not_open",
        "No Project is currently open.",
      );
    }
    return futureSnapshot;
  });
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const grant = vi.fn();
  const revokeAll = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect }), {
    narrationMediaGrants: {
      grant,
      release: vi.fn(),
      revokeAll,
    },
  });

  await expect(projectOpenHandler()({})).resolves.toEqual({
    ok: true,
    value: futureSnapshot,
  });
  expect(execute).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenCalledWith({
    type: "project.open",
    commandId: expect.stringMatching(/^command_/u),
    input: { packagePath: "/projects/future.staticcomic" },
  });
  expect(grant).not.toHaveBeenCalled();
  expect(revokeAll).not.toHaveBeenCalled();
});

test("a Project switch restores the previous session when the selected snapshot cannot be validated", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects/next.staticcomic"],
  });
  const currentIdentity = {
    schemaVersion: 2,
    projectId: "project_current",
    packagePath: "/projects/current.staticcomic",
    device: "10",
    inode: "20",
  };
  const restoredSnapshot = projectSnapshot(
    "project_current",
    "/projects/current.staticcomic",
  );
  let snapshotInspections = 0;
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") {
      return currentIdentity;
    }
    snapshotInspections += 1;
    if (snapshotInspections === 1) {
      throw new ProductionProblem(
        "project.snapshot_invalid",
        "The selected Project snapshot is invalid.",
      );
    }
    return restoredSnapshot;
  });
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const revokeAll = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      release: vi.fn(),
      revokeAll,
    },
  });

  await expect(projectOpenHandler()({})).resolves.toEqual({
    ok: true,
    value: restoredSnapshot,
    notice: { code: "project.snapshot_invalid" },
  });
  expect(execute).toHaveBeenNthCalledWith(3, {
    type: "project.close",
    commandId: expect.stringMatching(/^command_/u),
  });
  expect(execute).toHaveBeenNthCalledWith(4, {
    type: "project.open",
    commandId: expect.stringMatching(/^command_/u),
    input: {
      packagePath: "/projects/current.staticcomic",
      expectedRuntimeIdentity: currentIdentity,
    },
  });
  expect(inspect).toHaveBeenLastCalledWith({ type: "project.snapshot" });
});

test("a first Project open closes the selected session when its snapshot cannot be validated", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects/next.staticcomic"],
  });
  const inspect = vi.fn(async (query: { type: string }) => {
    throw new ProductionProblem(
      query.type === "project.runtime_identity"
        ? "project.not_open"
        : "project.snapshot_invalid",
      "The Project session could not be validated.",
    );
  });
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const revokeAll = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      release: vi.fn(),
      revokeAll,
    },
  });

  await expect(projectOpenHandler()({})).resolves.toEqual({
    ok: false,
    problem: { code: "project.snapshot_invalid" },
  });
  expect(execute).toHaveBeenNthCalledWith(1, {
    type: "project.open",
    commandId: expect.stringMatching(/^command_/u),
    input: { packagePath: "/projects/next.staticcomic" },
  });
  expect(execute).toHaveBeenNthCalledWith(2, {
    type: "project.close",
    commandId: expect.stringMatching(/^command_/u),
  });
  expect(revokeAll).not.toHaveBeenCalled();
});

test("a snapshot validation rollback reports a lost session when the previous Project cannot be restored", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects/next.staticcomic"],
  });
  const currentIdentity = {
    schemaVersion: 2,
    projectId: "project_current",
    packagePath: "/projects/current.staticcomic",
    device: "10",
    inode: "20",
  };
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") {
      return currentIdentity;
    }
    throw new ProductionProblem(
      "project.snapshot_invalid",
      "The selected Project snapshot is invalid.",
    );
  });
  let openCount = 0;
  const execute = vi.fn(async (command: { type: string }) => {
    if (command.type === "project.open" && ++openCount === 2) {
      throw new ProductionProblem(
        "project.open_failed",
        "The previous Project could not be restored.",
      );
    }
    return { commandId: "command_fixture", status: "accepted" };
  });
  registerProjectIpc(engineWith({ execute, inspect }));

  await expect(projectOpenHandler()({})).resolves.toEqual({
    ok: false,
    problem: { code: "project.session_lost" },
  });
  expect(execute).toHaveBeenCalledTimes(4);
});

test("a first Project validation failure reports a lost session when the selected Project cannot be closed", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects/next.staticcomic"],
  });
  const inspect = vi.fn(async (query: { type: string }) => {
    throw new ProductionProblem(
      query.type === "project.runtime_identity"
        ? "project.not_open"
        : "project.snapshot_invalid",
      "The Project session could not be validated.",
    );
  });
  const execute = vi.fn(async (command: { type: string }) => {
    if (command.type === "project.close") {
      throw new ProductionProblem(
        "project.close_failed",
        "The selected Project could not be closed.",
      );
    }
    return { commandId: "command_fixture", status: "accepted" };
  });
  registerProjectIpc(engineWith({ execute, inspect }));

  await expect(projectOpenHandler()({})).resolves.toEqual({
    ok: false,
    problem: { code: "project.session_lost" },
  });
  expect(execute).toHaveBeenCalledTimes(2);
});

function projectOpenHandler(): (...args: unknown[]) => Promise<unknown> {
  return electronBoundary.handlers.get(desktopChannels.chooseAndOpenProject) as (
    ...args: unknown[]
  ) => Promise<unknown>;
}

function engineWith(overrides: {
  execute: ReturnType<typeof vi.fn>;
  inspect: ReturnType<typeof vi.fn>;
}): ProductionEngine & { retryRecovery(): Promise<null> } {
  return {
    execute: overrides.execute,
    inspect: overrides.inspect,
    events: vi.fn(),
    retryRecovery: vi.fn().mockResolvedValue(null),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
}

function projectSnapshot(projectId: string, packagePath: string) {
  return {
    revision: "a".repeat(64),
    eventCursor: 4,
    project: {
      id: projectId,
      title: projectId,
      packagePath,
      primaryAspectRatio: "9:16" as const,
      createdAt: "2026-07-29T00:00:00.000Z",
      updatedAt: "2026-07-29T00:00:00.000Z",
      output: { width: 1080, height: 1920, fps: 30 as const },
    },
  };
}

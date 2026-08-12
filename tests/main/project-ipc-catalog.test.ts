import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, expect, test, vi } from "vitest";

import { ProductionProblem } from "../../src/engine/production-engine";
import { ProjectCatalog } from "../../src/main/project-catalog";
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

test("成功创建的 Project 会出现在应用级项目目录中", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects"],
  });
  const snapshot = projectSnapshot(
    "project_created",
    "/projects/新项目.staticcomic",
  );
  const projectCatalog = new ProjectCatalog({
    now: () => new Date("2026-08-13T00:00:00.000Z"),
  });
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }), { projectCatalog });

  await expect(
    handler(desktopChannels.chooseCreateDirectory)({}),
  ).resolves.toEqual({ ok: true, value: "/projects" });
  await expect(
    handler(desktopChannels.createProject)({}, {
      title: "新项目",
      primaryAspectRatio: "9:16",
    }),
  ).resolves.toEqual({ ok: true, value: snapshot });

  await expect(handler(desktopChannels.projectCatalog)({})).resolves.toEqual({
    ok: true,
    value: {
      projects: [
        {
          projectId: "project_created",
          title: "新项目",
          packagePath: "/projects/新项目.staticcomic",
          primaryAspectRatio: "9:16",
          lastOpenedAt: "2026-08-13T00:00:00.000Z",
        },
      ],
    },
  });
});

test("项目目录在应用重启后仍保留全部已记录 Project", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-catalog-"));
  const filePath = join(rootPath, "settings", "projects.v1.json");
  try {
    const catalog = new ProjectCatalog({
      filePath,
      now: () => new Date("2026-08-12T08:00:00.000Z"),
    });
    await catalog.remember(
      projectSnapshot("project_first", "/projects/第一部.staticcomic"),
    );
    await catalog.remember(
      projectSnapshot("project_second", "/projects/第二部.staticcomic"),
    );

    const reopened = new ProjectCatalog({ filePath });
    await expect(reopened.snapshot()).resolves.toEqual({
      projects: [
        expect.objectContaining({
          projectId: "project_first",
          packagePath: "/projects/第一部.staticcomic",
          lastOpenedAt: "2026-08-12T08:00:00.000Z",
        }),
        expect.objectContaining({
          projectId: "project_second",
          packagePath: "/projects/第二部.staticcomic",
          lastOpenedAt: "2026-08-12T08:00:00.000Z",
        }),
      ],
    });
  } finally {
    await rm(rootPath, { recursive: true, force: true });
  }
});

test("用户可以从项目目录直接打开任意已记录 Project", async () => {
  const snapshot = projectSnapshot(
    "project_known",
    "/projects/已记录.staticcomic",
  );
  const projectCatalog = new ProjectCatalog();
  await projectCatalog.remember(snapshot);
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") {
      throw new ProductionProblem(
        "project.not_open",
        "No Project is currently open.",
      );
    }
    return snapshot;
  });
  registerProjectIpc(engineWith({ execute, inspect }), { projectCatalog });

  await expect(
    handler(desktopChannels.projectCatalogOpen)({}, {
      projectId: "project_known",
    }),
  ).resolves.toEqual({ ok: true, value: snapshot });
  expect(execute).toHaveBeenCalledWith({
    type: "project.open",
    commandId: expect.stringMatching(/^command_/u),
    input: {
      packagePath: "/projects/已记录.staticcomic",
      expectedProjectId: "project_known",
    },
  });
});

test("项目目录无法持久化时保留有效 Project 并返回稳定提示", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-catalog-io-"));
  const blockedDirectory = join(rootPath, "blocked");
  await writeFile(blockedDirectory, "not a directory", "utf8");
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects"],
  });
  const snapshot = projectSnapshot(
    "project_created",
    "/projects/新项目.staticcomic",
  );
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  registerProjectIpc(
    engineWith({ execute, inspect: vi.fn().mockResolvedValue(snapshot) }),
    {
      projectCatalog: new ProjectCatalog({
        filePath: join(blockedDirectory, "projects.v1.json"),
      }),
    },
  );

  try {
    await expect(
      handler(desktopChannels.chooseCreateDirectory)({}),
    ).resolves.toEqual({ ok: true, value: "/projects" });
    await expect(
      handler(desktopChannels.createProject)({}, {
        title: "新项目",
        primaryAspectRatio: "9:16",
      }),
    ).resolves.toEqual({
      ok: true,
      value: snapshot,
      notice: { code: "project.catalog_unavailable" },
    });
  } finally {
    await rm(rootPath, { recursive: true, force: true });
  }
});

test("目录路径被替换为其他 Project 时拒绝进入并关闭错误会话", async () => {
  const recorded = projectSnapshot(
    "project_known",
    "/projects/已记录.staticcomic",
  );
  const replacement = projectSnapshot(
    "project_replaced",
    "/projects/已记录.staticcomic",
  );
  const projectCatalog = new ProjectCatalog();
  await projectCatalog.remember(recorded);
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") {
      throw new ProductionProblem(
        "project.not_open",
        "No Project is currently open.",
      );
    }
    return replacement;
  });
  registerProjectIpc(engineWith({ execute, inspect }), { projectCatalog });

  await expect(
    handler(desktopChannels.projectCatalogOpen)({}, {
      projectId: "project_known",
    }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "project.catalog_entry_mismatch" },
  });
  expect(execute).toHaveBeenCalledWith({
    type: "project.close",
    commandId: expect.stringMatching(/^command_/u),
  });
});

test("返回项目目录会关闭当前 Project 并撤销媒体授权", async () => {
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const revokeAll = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect: vi.fn() }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      release: vi.fn(),
      revokeAll,
    },
  });

  await expect(handler(desktopChannels.closeProject)({})).resolves.toEqual({
    ok: true,
    value: null,
  });
  expect(execute).toHaveBeenCalledWith({
    type: "project.close",
    commandId: expect.stringMatching(/^command_/u),
  });
  expect(revokeAll).toHaveBeenCalledOnce();
});

test("损坏的项目目录返回精确问题，但不阻断手动打开", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-catalog-bad-"));
  const filePath = join(rootPath, "projects.v1.json");
  await writeFile(filePath, "{}\n", "utf8");
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/projects/仍可打开.staticcomic"],
  });
  const snapshot = projectSnapshot(
    "project_still_opens",
    "/projects/仍可打开.staticcomic",
  );
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") {
      throw new ProductionProblem(
        "project.not_open",
        "No Project is currently open.",
      );
    }
    return snapshot;
  });
  registerProjectIpc(engineWith({ execute, inspect }), {
    projectCatalog: new ProjectCatalog({ filePath }),
  });

  try {
    await expect(handler(desktopChannels.projectCatalog)({})).resolves.toEqual({
      ok: false,
      problem: { code: "project.catalog_invalid" },
    });
    await expect(
      handler(desktopChannels.chooseAndOpenProject)({}),
    ).resolves.toEqual({ ok: true, value: snapshot });
    await expect(handler(desktopChannels.projectCatalog)({})).resolves.toEqual({
      ok: true,
      value: {
        projects: [
          expect.objectContaining({
            projectId: "project_still_opens",
            packagePath: "/projects/仍可打开.staticcomic",
          }),
        ],
      },
    });
  } finally {
    await rm(rootPath, { recursive: true, force: true });
  }
});

test("无参数的项目目录与关闭命令拒绝额外载荷", async () => {
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect: vi.fn() }));

  await expect(
    handler(desktopChannels.projectCatalog)({}, { extra: true }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  await expect(
    handler(desktopChannels.closeProject)({}, { extra: true }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
});

function handler(channel: string): (...args: unknown[]) => Promise<unknown> {
  const registered = electronBoundary.handlers.get(channel);
  expect(registered, `missing handler ${channel}`).toBeTypeOf("function");
  return registered as (...args: unknown[]) => Promise<unknown>;
}

function engineWith(overrides: {
  execute: ReturnType<typeof vi.fn>;
  inspect: ReturnType<typeof vi.fn>;
}): Parameters<typeof registerProjectIpc>[0] {
  return {
    execute: overrides.execute,
    inspect: overrides.inspect,
    subscribe: vi.fn(() => () => undefined),
    close: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as Parameters<typeof registerProjectIpc>[0];
}

function projectSnapshot(projectId: string, packagePath: string) {
  return {
    revision: "a".repeat(64),
    eventCursor: 0,
    project: {
      id: projectId,
      title: "新项目",
      packagePath,
      primaryAspectRatio: "9:16" as const,
      createdAt: "2026-08-13T00:00:00.000Z",
      updatedAt: "2026-08-13T00:00:00.000Z",
      output: { width: 1_440, height: 2_560, fps: 30 as const },
    },
  };
}

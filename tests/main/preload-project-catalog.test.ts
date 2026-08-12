import { expect, test, vi } from "vitest";

import type { StaticComicDesktopApi } from "../../src/shared/desktop-api";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
}));

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: electronBoundary.exposeInMainWorld },
  ipcRenderer: {
    invoke: electronBoundary.invoke,
    on: electronBoundary.on,
    off: electronBoundary.off,
  },
}));

await import("../../src/preload");

test("Preload 仅通过窄频道提供项目库查询、按 ID 打开与关闭", async () => {
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  expect(api).toBeDefined();

  await api!.getProjectCatalog();
  expect(electronBoundary.invoke).toHaveBeenLastCalledWith(
    desktopChannels.projectCatalog,
  );

  const request = { projectId: "project_fixture" };
  await api!.openCatalogProject(request);
  expect(electronBoundary.invoke).toHaveBeenLastCalledWith(
    desktopChannels.projectCatalogOpen,
    request,
  );

  await api!.closeProject();
  expect(electronBoundary.invoke).toHaveBeenLastCalledWith(
    desktopChannels.closeProject,
  );
});

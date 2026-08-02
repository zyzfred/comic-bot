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

test("the preload exposes narration-service region updates through one narrow IPC channel", async () => {
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  expect(api).toBeDefined();
  const request = { region: "china" as const };

  await api!.updateNarrationServiceRegion(request);

  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.updateNarrationServiceRegion,
    request,
  );
});

test("the preload opens the dedicated image-generation browser with no credential payload", async () => {
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  expect(api).toBeDefined();

  await api!.openImageGenerationBrowserSession();

  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.imageGenerationBrowserOpen,
  );
});

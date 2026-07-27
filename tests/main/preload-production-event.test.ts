import { expect, test, vi } from "vitest";

import type {
  DesktopProductionEvent,
  StaticComicDesktopApi
} from "../../src/shared/desktop-api";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(),
  on: vi.fn(),
  off: vi.fn()
}));

vi.mock("electron", () => ({
  contextBridge: {
    exposeInMainWorld: electronBoundary.exposeInMainWorld
  },
  ipcRenderer: {
    invoke: electronBoundary.invoke,
    on: electronBoundary.on,
    off: electronBoundary.off
  }
}));

await import("../../src/preload");

test("the preload Production Event listener forwards typed events and cleans up once", () => {
  expect(electronBoundary.exposeInMainWorld).toHaveBeenCalledWith(
    "staticComic",
    expect.any(Object)
  );
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  expect(api).toBeDefined();

  const listener = vi.fn();
  const dispose = api!.onProductionEvent(listener);
  const registration = electronBoundary.on.mock.calls.find(
    ([channel]) => channel === desktopChannels.productionEvent
  );
  expect(registration).toBeDefined();
  const handler = registration?.[1] as
    | ((event: unknown, productionEvent: DesktopProductionEvent) => void)
    | undefined;
  const productionEvent: DesktopProductionEvent = {
    cursor: 9,
    type: "script.analysis.progress",
    projectId: "project_fixture",
    sourceId: "source_fixture",
    phase: "saving",
    occurredAt: "2026-07-28T00:00:00.000Z"
  };

  handler?.({}, productionEvent);
  expect(listener).toHaveBeenCalledWith(productionEvent);

  dispose();
  dispose();

  expect(electronBoundary.off).toHaveBeenCalledOnce();
  expect(electronBoundary.off).toHaveBeenCalledWith(
    desktopChannels.productionEvent,
    handler
  );
});

test("the preload forwards narration saves through the narrow project channel", async () => {
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  const request = {
    sourceId: "source_fixture",
    narrationText: "人工确认的旁白。",
    expectedProjectRevision: "a".repeat(64),
    expectedSourceSha256: "b".repeat(64)
  };

  await api!.saveSourceNarration(request);

  expect(electronBoundary.invoke).toHaveBeenCalledWith(
    desktopChannels.sourceNarrationSave,
    request
  );
});

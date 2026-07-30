import { expect, test, vi } from "vitest";

import type { StaticComicDesktopApi } from "../../src/shared/desktop-api";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(),
  on: vi.fn(),
  off: vi.fn()
}));

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: electronBoundary.exposeInMainWorld },
  ipcRenderer: {
    invoke: electronBoundary.invoke,
    on: electronBoundary.on,
    off: electronBoundary.off
  }
}));

await import("../../src/preload");

test("the preload forwards explicit Script Analysis intents and run-bound cancellation through narrow channels", async () => {
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  expect(api).toBeDefined();
  const runRequest = {
    sourceId: "source_fixture",
    expectedSourceSha256: "a".repeat(64),
    intent: {
      kind: "resume" as const,
      expectedRunId: "agent_run_resume_fixture"
    }
  };
  const cancelRequest = {
    sourceId: "source_fixture",
    expectedRunId: "agent_run_resume_fixture"
  };

  await api!.runSourceAnalysis(runRequest);
  await api!.cancelSourceAnalysis(cancelRequest);

  expect(electronBoundary.invoke.mock.calls).toEqual([
    [desktopChannels.sourceAnalysisRun, runRequest],
    [desktopChannels.sourceAnalysisCancel, cancelRequest]
  ]);
});

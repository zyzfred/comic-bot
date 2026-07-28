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

test("the preload exposes Episode Timeline review through four narrow channels", async () => {
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  expect(api).toBeDefined();

  const reviewRequest = { episodeId: "episode_fixture_001" };
  const runRequest = {
    sourceId: "source_fixture",
    expectedProjectRevision: "a".repeat(64),
    expectedSourceSha256: "b".repeat(64),
  };
  const subtitleRequest = {
    episodeId: "episode_fixture_001",
    subtitleId: "subtitle_1_1",
    displayText: "只改变画面上的字幕。",
    startFrame: 30,
    endFrame: 120,
    expectedProjectRevision: "c".repeat(64),
    expectedTimelineRevision: 3,
  };

  await api!.getProjectEpisodeIndex();
  await api!.getEpisodeTimelineReview(reviewRequest);
  await api!.runEpisodeTimelines(runRequest);
  await api!.saveEpisodeSubtitle(subtitleRequest);

  expect(electronBoundary.invoke.mock.calls).toEqual([
    [desktopChannels.projectEpisodeIndex],
    [desktopChannels.episodeTimelineReview, reviewRequest],
    [desktopChannels.sourceEpisodeTimelinesRun, runRequest],
    [desktopChannels.episodeSubtitleSave, subtitleRequest],
  ]);
});

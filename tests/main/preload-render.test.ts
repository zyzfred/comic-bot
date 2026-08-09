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

test("the preload exposes provider-neutral Episode render and opaque video channels", async () => {
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  expect(api).toBeDefined();
  const episode = { episodeId: "episode_fixture_001" };
  const start = {
    ...episode,
    target: "preview" as const,
    expectedProjectRevision: "a".repeat(64),
    expectedTimelineRevision: 2,
    expectedCandidateManifestRevision: 3,
    expectedSelectionManifestRevision: 2,
  };
  const cancel = {
    ...episode,
    runId: "render_run_fixture_001",
  };
  const video = {
    ...episode,
    kind: "preview" as const,
    expectedProjectRevision: start.expectedProjectRevision,
    expectedTimelineRevision: start.expectedTimelineRevision,
    expectedSha256: "b".repeat(64),
  };
  const release = {
    mediaUrl: "static-comic-media://video/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  };

  await api!.getEpisodeRender(episode);
  await api!.startEpisodeRender(start);
  await api!.cancelEpisodeRender(cancel);
  await api!.getEpisodeRenderVideo(video);
  await api!.revealEpisodeRenderVideo(video);
  await api!.releaseEpisodeRenderVideo(release);

  expect(electronBoundary.invoke.mock.calls).toEqual([
    [desktopChannels.episodeRender, episode],
    [desktopChannels.episodeRenderStart, start],
    [desktopChannels.episodeRenderCancel, cancel],
    [desktopChannels.episodeRenderVideo, video],
    [desktopChannels.episodeRenderReveal, video],
    [desktopChannels.episodeRenderVideoRelease, release],
  ]);
});

test("the preload exposes path-free Delivery query and export channels", async () => {
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  expect(api).toBeDefined();
  electronBoundary.invoke.mockClear();
  const episode = { episodeId: "episode_fixture_001" };
  const exportRequest = {
    ...episode,
    expectedProjectRevision: "a".repeat(64),
    expectedTimelineRevision: 2,
    expectedFinalVideoSha256: "b".repeat(64),
  };

  await api!.getEpisodeDelivery(episode);
  await api!.exportEpisodeDelivery(exportRequest);

  expect(electronBoundary.invoke.mock.calls).toEqual([
    [desktopChannels.episodeDelivery, episode],
    [desktopChannels.episodeDeliveryExport, exportRequest],
  ]);
  expect(JSON.stringify(exportRequest)).not.toContain("packagePath");
  expect(JSON.stringify(exportRequest)).not.toContain(
    "expectedRenderManifestRevision",
  );
});

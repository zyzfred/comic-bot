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

test("the preload exposes Candidate Images through provider-neutral Episode and Shot channels", async () => {
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  expect(api).toBeDefined();
  const episode = { episodeId: "episode_fixture_001" };
  const generation = {
    ...episode,
    expectedProjectRevision: "a".repeat(64),
    expectedPromptManifestRevision: 2,
  };
  const retry = { ...generation, shotId: "shot_fixture_001" };
  const selection = {
    episodeId: episode.episodeId,
    shotId: "shot_fixture_001",
    generationInputSha256: "b".repeat(64),
    candidateId: "candidate_fixture_001_04",
    candidateOrdinal: 4 as const,
    candidateArtifactSha256: "c".repeat(64),
    expectedProjectRevision: "d".repeat(64),
    expectedCandidateManifestRevision: 3,
    expectedSelectionManifestRevision: 2,
  };
  const preview = {
    episodeId: episode.episodeId,
    shotId: selection.shotId,
    candidateId: selection.candidateId,
    expectedProjectRevision: selection.expectedProjectRevision,
    expectedCandidateManifestRevision:
      selection.expectedCandidateManifestRevision,
    expectedCandidateSha256: selection.candidateArtifactSha256,
  };
  const release = {
    mediaUrl:
      "static-comic-media://image/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  };

  await api!.getEpisodeCandidateImages(episode);
  await api!.openEpisodeCandidateImageBrowser(generation);
  await api!.generateEpisodeCandidateImages(generation);
  await api!.continueEpisodeCandidateImages(generation);
  await api!.retryEpisodeCandidateImageShot(retry);
  await api!.selectEpisodeCandidateImage(selection);
  await api!.getEpisodeCandidateImagePreview(preview);
  await api!.releaseEpisodeCandidateImagePreview(release);

  expect(electronBoundary.invoke.mock.calls).toEqual([
    [desktopChannels.episodeCandidateImages, episode],
    [desktopChannels.episodeCandidateImageBrowserOpen, generation],
    [desktopChannels.episodeCandidateImagesGenerate, generation],
    [desktopChannels.episodeCandidateImagesContinue, generation],
    [desktopChannels.episodeCandidateImageShotRetry, retry],
    [desktopChannels.episodeCandidateImageSelect, selection],
    [desktopChannels.episodeCandidateImagePreview, preview],
    [desktopChannels.episodeCandidateImagePreviewRelease, release],
  ]);
});

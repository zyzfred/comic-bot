import { expect, test, vi } from "vitest";

import type { EpisodeCandidateImagesSnapshot } from "../../src/shared/candidate-image-api";
import {
  continueCandidateImageGeneration,
  isCandidateImagesOperationIdentityCurrent,
  loadCandidateImages,
  openCandidateImageBrowser,
  retryCandidateImageShot,
  startCandidateImageGeneration,
} from "../../src/renderer/candidate-images-workspace-controller";

const snapshot = {
  projectRevision: "a".repeat(64),
  episodeId: "episode_first",
  promptManifestRevision: 7,
  candidateManifestRevision: null,
  status: "not_started",
  requestedCandidates: 4,
  totalShotCount: 1,
  completedShotCount: 0,
  shots: [],
  interaction: null,
} satisfies EpisodeCandidateImagesSnapshot;

test("迟到的生图结果不能覆盖已切换的 Episode、Project 修订或后续操作", () => {
  const started = {
    requestId: 4,
    episodeId: "episode_first",
    projectRevision: "a".repeat(64),
  };

  expect(isCandidateImagesOperationIdentityCurrent(started, started)).toBe(
    true,
  );
  expect(
    isCandidateImagesOperationIdentityCurrent(started, {
      ...started,
      episodeId: "episode_second",
    }),
  ).toBe(false);
  expect(
    isCandidateImagesOperationIdentityCurrent(started, {
      ...started,
      projectRevision: "b".repeat(64),
    }),
  ).toBe(false);
  expect(
    isCandidateImagesOperationIdentityCurrent(started, {
      ...started,
      requestId: 5,
    }),
  ).toBe(false);
});

test("读取、打开浏览器、开始、接管与单 Shot 重试只通过候选图 Desktop 边界", async () => {
  const getEpisodeCandidateImages = vi
    .fn()
    .mockResolvedValue({ ok: true, value: snapshot });
  const generateEpisodeCandidateImages = vi
    .fn()
    .mockResolvedValue({ ok: true, value: snapshot });
  const openEpisodeCandidateImageBrowser = vi
    .fn()
    .mockResolvedValue({ ok: true, value: snapshot });
  const continueEpisodeCandidateImages = vi
    .fn()
    .mockResolvedValue({ ok: true, value: snapshot });
  const retryEpisodeCandidateImageShot = vi
    .fn()
    .mockResolvedValue({ ok: true, value: snapshot });
  const boundary = {
    getEpisodeCandidateImages,
    openEpisodeCandidateImageBrowser,
    generateEpisodeCandidateImages,
    continueEpisodeCandidateImages,
    retryEpisodeCandidateImageShot,
  };

  await loadCandidateImages(boundary, snapshot.episodeId);
  await openCandidateImageBrowser(boundary, snapshot);
  await startCandidateImageGeneration(boundary, snapshot);
  await continueCandidateImageGeneration(boundary, snapshot);
  await retryCandidateImageShot(boundary, snapshot, "shot_failed");

  expect(getEpisodeCandidateImages).toHaveBeenCalledWith({
    episodeId: "episode_first",
  });
  expect(generateEpisodeCandidateImages).toHaveBeenCalledWith({
    episodeId: "episode_first",
    expectedProjectRevision: "a".repeat(64),
    expectedPromptManifestRevision: 7,
  });
  expect(openEpisodeCandidateImageBrowser).toHaveBeenCalledWith({
    episodeId: "episode_first",
    expectedProjectRevision: "a".repeat(64),
    expectedPromptManifestRevision: 7,
  });
  expect(continueEpisodeCandidateImages).toHaveBeenCalledWith({
    episodeId: "episode_first",
    expectedProjectRevision: "a".repeat(64),
    expectedPromptManifestRevision: 7,
  });
  expect(retryEpisodeCandidateImageShot).toHaveBeenCalledWith({
    episodeId: "episode_first",
    shotId: "shot_failed",
    expectedProjectRevision: "a".repeat(64),
    expectedPromptManifestRevision: 7,
  });
});

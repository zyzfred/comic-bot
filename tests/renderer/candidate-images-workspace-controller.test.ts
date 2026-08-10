import { expect, test, vi } from "vitest";

import type { EpisodeCandidateImagesSnapshot } from "../../src/shared/candidate-image-api";
import {
  compileCandidateImagePrompts,
  continueCandidateImageGeneration,
  isCancellableCandidateImageGenerationOperation,
  isCandidateImagesOperationIdentityCurrent,
  loadCandidateImages,
  openCandidateImageBrowser,
  retryCandidateImageShot,
  retryFailedCandidateImageShots,
  selectCandidateImage,
  shouldDisplayCandidateImagesProblem,
  shouldRefreshCandidateImagesForProductionEvent,
  startCandidateImageGeneration,
  updateCandidateImageModel,
  type CandidateImagesOperation,
} from "../../src/renderer/candidate-images-workspace-controller";

const snapshot = {
  projectRevision: "a".repeat(64),
  projectImageModel: "jimeng-4.6",
  episodeId: "episode_first",
  promptManifestRevision: 7,
  candidateManifestRevision: null,
  selectionManifestRevision: null,
  status: "not_started",
  requestedCandidates: 4,
  totalShotCount: 1,
  completedShotCount: 0,
  shots: [],
  interaction: null,
} satisfies EpisodeCandidateImagesSnapshot;

test("仅有效快照上的可停止生图操作吸收瞬时读取错误", () => {
  const cancellableOperations = [
    { kind: "generate" },
    { kind: "continue" },
    { kind: "retry_failures" },
    { kind: "retry", shotId: "shot_first" },
    { kind: "regenerate", shotId: "shot_first" },
  ] satisfies Exclude<CandidateImagesOperation, null>[];
  for (const operation of cancellableOperations) {
    expect(isCancellableCandidateImageGenerationOperation(operation)).toBe(
      true,
    );
    expect(
      shouldDisplayCandidateImagesProblem({
        snapshot,
        operation,
        problemCode: "project.revision_stale",
        problemContext: "load",
      }),
    ).toBe(false);
  }

  for (const operation of [
    null,
    { kind: "open_browser" as const },
    { kind: "update_model" as const },
    {
      kind: "select" as const,
      shotId: "shot_first",
      candidateId: "candidate_01",
    },
  ]) {
    expect(isCancellableCandidateImageGenerationOperation(operation)).toBe(
      false,
    );
    expect(
      shouldDisplayCandidateImagesProblem({
        snapshot,
        operation,
        problemCode: "images.workspace_failed",
        problemContext: "load",
      }),
    ).toBe(true);
  }

  expect(
    shouldDisplayCandidateImagesProblem({
      snapshot: null,
      operation: { kind: "generate" },
      problemCode: "images.workspace_failed",
      problemContext: "load",
    }),
  ).toBe(true);
});

test("迟到的生图结果不能覆盖已切换的 Project、Episode、修订或后续操作", () => {
  const started = {
    requestId: 4,
    projectId: "project_first",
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
      projectId: "project_second",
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

test("候选图生产事件只刷新当前项目中的当前分集", () => {
  const event = {
    cursor: 41,
    type: "images.shot.failed",
    projectId: "project_first",
    episodeId: "episode_first",
    occurredAt: "2026-08-10T00:00:00.000Z",
  };

  expect(
    shouldRefreshCandidateImagesForProductionEvent(
      event,
      "project_first",
      "episode_first",
    ),
  ).toBe(true);
  expect(
    shouldRefreshCandidateImagesForProductionEvent(
      { ...event, projectId: "project_second" },
      "project_first",
      "episode_first",
    ),
  ).toBe(false);
});

test("候选图阶段保存项目即梦模型只绑定当前 Project 修订", async () => {
  const updated = {
    ...snapshot,
    projectRevision: "b".repeat(64),
    projectImageModel: "jimeng-4.0" as const,
    promptManifestRevision: null,
  } satisfies EpisodeCandidateImagesSnapshot;
  const updateEpisodeCandidateImageModel = vi.fn().mockResolvedValue({
    ok: true,
    value: updated,
  });

  await expect(
    updateCandidateImageModel(
      { updateEpisodeCandidateImageModel },
      snapshot,
      "jimeng-4.0",
    ),
  ).resolves.toEqual({ ok: true, value: updated });
  expect(updateEpisodeCandidateImageModel).toHaveBeenCalledWith({
    episodeId: "episode_first",
    expectedProjectRevision: "a".repeat(64),
    model: "jimeng-4.0",
  });
});

test("候选图阶段编译提示词只绑定当前 Project 修订", async () => {
  const compiled = {
    ...snapshot,
    projectRevision: "b".repeat(64),
    promptManifestRevision: 8,
  } satisfies EpisodeCandidateImagesSnapshot;
  const compileEpisodeCandidateImagePrompts = vi.fn().mockResolvedValue({
    ok: true,
    value: compiled,
  });

  await expect(
    compileCandidateImagePrompts(
      { compileEpisodeCandidateImagePrompts },
      snapshot,
    ),
  ).resolves.toEqual({ ok: true, value: compiled });
  expect(compileEpisodeCandidateImagePrompts).toHaveBeenCalledWith({
    episodeId: "episode_first",
    expectedProjectRevision: "a".repeat(64),
  });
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
  const selectEpisodeCandidateImage = vi
    .fn()
    .mockResolvedValue({ ok: true, value: snapshot });
  const boundary = {
    getEpisodeCandidateImages,
    openEpisodeCandidateImageBrowser,
    generateEpisodeCandidateImages,
    continueEpisodeCandidateImages,
    retryEpisodeCandidateImageShot,
    selectEpisodeCandidateImage,
  };

  await loadCandidateImages(boundary, snapshot.episodeId);
  await openCandidateImageBrowser(boundary, snapshot);
  await startCandidateImageGeneration(boundary, snapshot);
  await continueCandidateImageGeneration(boundary, snapshot);
  await retryCandidateImageShot(boundary, snapshot, "shot_failed");
  const selectable = {
    ...snapshot,
    candidateManifestRevision: 3,
    selectionManifestRevision: 2,
    status: "partial" as const,
    completedShotCount: 1,
    shots: [
      {
        shotId: "shot_first",
        prompt: "云海山门",
        negativePrompt: "模糊",
        model: "jimeng-4.6" as const,
        sourceRatio: "9:16" as const,
        generationInputSha256: "b".repeat(64),
        status: "partial" as const,
        attempts: 1,
        candidates: [
          {
            id: "candidate_first_04",
            ordinal: 4 as const,
            sha256: "c".repeat(64),
            mediaType: "image/png" as const,
            bytes: 68,
            width: 1,
            height: 1,
          },
        ],
        failedOrdinals: [1, 2, 3] as const,
        selection: {
          candidateId: "candidate_first_04",
          ordinal: 4 as const,
          sha256: "c".repeat(64),
          mode: "default" as const,
        },
        problem: null,
      },
    ],
  } satisfies EpisodeCandidateImagesSnapshot;
  await selectCandidateImage(
    boundary,
    selectable,
    "shot_first",
    "candidate_first_04",
  );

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
  expect(selectEpisodeCandidateImage).toHaveBeenCalledWith({
    episodeId: "episode_first",
    shotId: "shot_first",
    generationInputSha256: "b".repeat(64),
    candidateId: "candidate_first_04",
    candidateOrdinal: 4,
    candidateArtifactSha256: "c".repeat(64),
    expectedProjectRevision: "a".repeat(64),
    expectedCandidateManifestRevision: 3,
    expectedSelectionManifestRevision: 2,
  });
});

test("重试失败项按顺序复用单 Shot 边界并为后续请求携带最新修订", async () => {
  const failedShot = (shotId: string, retryable: boolean) => ({
    shotId,
    prompt: `${shotId} 提示词`,
    negativePrompt: "模糊",
    model: "jimeng-4.6" as const,
    sourceRatio: "9:16" as const,
    generationInputSha256: "b".repeat(64),
    status: "failed" as const,
    attempts: 1,
    candidates: [],
    failedOrdinals: [],
    selection: null,
    problem: { code: "images.generation_failed", retryable },
  });
  const initial = {
    ...snapshot,
    status: "failed" as const,
    totalShotCount: 3,
    shots: [
      failedShot("shot_first", true),
      failedShot("shot_manual_check", false),
      failedShot("shot_second", true),
    ],
  } satisfies EpisodeCandidateImagesSnapshot;
  const afterFirst = {
    ...initial,
    projectRevision: "c".repeat(64),
  } satisfies EpisodeCandidateImagesSnapshot;
  const afterSecond = {
    ...afterFirst,
    projectRevision: "d".repeat(64),
  } satisfies EpisodeCandidateImagesSnapshot;
  let resolveFirst!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  const firstResult = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveFirst = resolve;
  });
  const retryEpisodeCandidateImageShot = vi
    .fn()
    .mockReturnValueOnce(firstResult)
    .mockResolvedValueOnce({ ok: true, value: afterSecond });

  const pending = retryFailedCandidateImageShots(
    {
      getEpisodeCandidateImages: vi.fn(),
      retryEpisodeCandidateImageShot,
    },
    initial,
  );
  await Promise.resolve();

  expect(retryEpisodeCandidateImageShot).toHaveBeenCalledTimes(1);
  expect(retryEpisodeCandidateImageShot).toHaveBeenNthCalledWith(1, {
    episodeId: "episode_first",
    shotId: "shot_first",
    expectedProjectRevision: "a".repeat(64),
    expectedPromptManifestRevision: 7,
  });

  resolveFirst({ ok: true, value: afterFirst });
  const result = await pending;

  expect(retryEpisodeCandidateImageShot).toHaveBeenCalledTimes(2);
  expect(retryEpisodeCandidateImageShot).toHaveBeenNthCalledWith(2, {
    episodeId: "episode_first",
    shotId: "shot_second",
    expectedProjectRevision: "c".repeat(64),
    expectedPromptManifestRevision: 7,
  });
  expect(result).toEqual({ ok: true, value: afterSecond });
});

test("重试失败项遇到浏览器验证接管后立即停止队列", async () => {
  const failedShot = (shotId: string) => ({
    shotId,
    prompt: `${shotId} 提示词`,
    negativePrompt: "模糊",
    model: "jimeng-4.6" as const,
    sourceRatio: "9:16" as const,
    generationInputSha256: "b".repeat(64),
    status: "failed" as const,
    attempts: 1,
    candidates: [],
    failedOrdinals: [],
    selection: null,
    problem: { code: "images.generation_failed", retryable: true },
  });
  const initial = {
    ...snapshot,
    status: "failed" as const,
    totalShotCount: 2,
    shots: [failedShot("shot_first"), failedShot("shot_second")],
  } satisfies EpisodeCandidateImagesSnapshot;
  const takeover = {
    ...initial,
    status: "waiting_for_user" as const,
    shots: [
      {
        ...failedShot("shot_first"),
        status: "waiting_for_user" as const,
        problem: null,
      },
      failedShot("shot_second"),
    ],
    interaction: {
      id: "interaction_login",
      shotId: "shot_first",
      kind: "login_required" as const,
    },
  } satisfies EpisodeCandidateImagesSnapshot;
  const retryProblem = { code: "images.login_required", retryable: true };
  const retryEpisodeCandidateImageShot = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, problem: retryProblem });
  const getEpisodeCandidateImages = vi.fn().mockResolvedValue({
    ok: true,
    value: takeover,
  });

  const result = await retryFailedCandidateImageShots(
    {
      getEpisodeCandidateImages,
      retryEpisodeCandidateImageShot,
    },
    initial,
  );

  expect(retryEpisodeCandidateImageShot).toHaveBeenCalledOnce();
  expect(getEpisodeCandidateImages).toHaveBeenCalledOnce();
  expect(result).toEqual({ ok: true, value: takeover });
});

test("重试失败项收到停止请求后不启动下一个镜头", async () => {
  const failedShot = (shotId: string) => ({
    shotId,
    prompt: `${shotId} 提示词`,
    negativePrompt: "模糊",
    model: "jimeng-4.6" as const,
    sourceRatio: "9:16" as const,
    generationInputSha256: "b".repeat(64),
    status: "failed" as const,
    attempts: 1,
    candidates: [],
    failedOrdinals: [],
    selection: null,
    problem: { code: "images.generation_failed", retryable: true },
  });
  const initial = {
    ...snapshot,
    status: "failed" as const,
    totalShotCount: 2,
    shots: [failedShot("shot_first"), failedShot("shot_second")],
  } satisfies EpisodeCandidateImagesSnapshot;
  let stopRequested = false;
  const retryEpisodeCandidateImageShot = vi.fn().mockImplementation(async () => {
    stopRequested = true;
    return { ok: true, value: initial } as const;
  });

  const result = await retryFailedCandidateImageShots(
    {
      getEpisodeCandidateImages: vi.fn(),
      retryEpisodeCandidateImageShot,
    },
    initial,
    () => stopRequested,
  );

  expect(retryEpisodeCandidateImageShot).toHaveBeenCalledOnce();
  expect(result).toEqual({ ok: true, value: initial });
});

test("批量重试失败后无法刷新权威时停止并携带最近有效快照", async () => {
  const failedShot = (shotId: string) => ({
    shotId,
    prompt: `${shotId} 提示词`,
    negativePrompt: "模糊",
    model: "jimeng-4.6" as const,
    sourceRatio: "9:16" as const,
    generationInputSha256: "b".repeat(64),
    status: "failed" as const,
    attempts: 1,
    candidates: [],
    failedOrdinals: [],
    selection: null,
    problem: { code: "images.generation_failed", retryable: true },
  });
  const initial = {
    ...snapshot,
    status: "failed" as const,
    totalShotCount: 3,
    shots: [
      failedShot("shot_first"),
      failedShot("shot_second"),
      failedShot("shot_third"),
    ],
  } satisfies EpisodeCandidateImagesSnapshot;
  const afterFirst = {
    ...initial,
    projectRevision: "c".repeat(64),
  } satisfies EpisodeCandidateImagesSnapshot;
  const problem = { code: "images.download_failed", retryable: true };
  const retryEpisodeCandidateImageShot = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, value: afterFirst })
    .mockResolvedValueOnce({ ok: false, problem });
  const getEpisodeCandidateImages = vi.fn().mockResolvedValue({
    ok: false,
    problem: { code: "project.revision_stale", retryable: true },
  });

  const result = await retryFailedCandidateImageShots(
    { getEpisodeCandidateImages, retryEpisodeCandidateImageShot },
    initial,
  );

  expect(getEpisodeCandidateImages).toHaveBeenCalledOnce();
  expect(retryEpisodeCandidateImageShot).toHaveBeenCalledTimes(2);
  expect(result).toEqual({
    ok: false,
    problem,
    problemShotId: "shot_second",
    latestSnapshot: afterFirst,
  });
});

test("批量重试不会让一个镜头错误阻止后续镜头恢复", async () => {
  const failedShot = (shotId: string) => ({
    shotId,
    prompt: `${shotId} 提示词`,
    negativePrompt: "模糊",
    model: "jimeng-4.6" as const,
    sourceRatio: "9:16" as const,
    generationInputSha256: "b".repeat(64),
    status: "failed" as const,
    attempts: 3,
    candidates: [],
    failedOrdinals: [],
    selection: null,
    problem: { code: "images.generation_failed", retryable: true },
  });
  const initial = {
    ...snapshot,
    status: "failed" as const,
    totalShotCount: 2,
    shots: [failedShot("shot_first"), failedShot("shot_second")],
  } satisfies EpisodeCandidateImagesSnapshot;
  const afterFirstFailure = {
    ...initial,
    projectRevision: "c".repeat(64),
  } satisfies EpisodeCandidateImagesSnapshot;
  const afterSecond = {
    ...afterFirstFailure,
    projectRevision: "d".repeat(64),
    status: "partial" as const,
    completedShotCount: 1,
    shots: [
      failedShot("shot_first"),
      {
        ...failedShot("shot_second"),
        status: "partial" as const,
        problem: null,
      },
    ],
  } satisfies EpisodeCandidateImagesSnapshot;
  const firstProblem = { code: "images.page_changed", retryable: true };
  const retryEpisodeCandidateImageShot = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, problem: firstProblem })
    .mockResolvedValueOnce({ ok: true, value: afterSecond });
  const getEpisodeCandidateImages = vi.fn().mockResolvedValue({
    ok: true,
    value: afterFirstFailure,
  });

  const result = await retryFailedCandidateImageShots(
    { getEpisodeCandidateImages, retryEpisodeCandidateImageShot },
    initial,
  );

  expect(getEpisodeCandidateImages).toHaveBeenCalledWith({
    episodeId: initial.episodeId,
  });
  expect(retryEpisodeCandidateImageShot).toHaveBeenCalledTimes(2);
  expect(retryEpisodeCandidateImageShot).toHaveBeenNthCalledWith(2, {
    episodeId: initial.episodeId,
    shotId: "shot_second",
    expectedProjectRevision: afterFirstFailure.projectRevision,
    expectedPromptManifestRevision: initial.promptManifestRevision,
  });
  expect(result).toEqual({
    ok: false,
    problem: firstProblem,
    problemShotId: "shot_first",
    latestSnapshot: afterSecond,
  });
});

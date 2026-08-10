import type { Dispatch, SetStateAction } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import type { EpisodeCandidateImagesSnapshot } from "../../src/shared/candidate-image-api";
import type { StaticComicDesktopApi } from "../../src/shared/desktop-api";

const hookHarness = vi.hoisted(() => ({
  stateCursor: 0,
  refCursor: 0,
  states: [] as unknown[],
  refs: [] as Array<{ current: unknown }>,
}));

vi.mock("react", () => ({
  useState: <T,>(initialState: T | (() => T)) => {
    const index = hookHarness.stateCursor;
    hookHarness.stateCursor += 1;
    if (!(index in hookHarness.states)) {
      hookHarness.states[index] =
        typeof initialState === "function"
          ? (initialState as () => T)()
          : initialState;
    }
    const setState: Dispatch<SetStateAction<T>> = (next) => {
      const current = hookHarness.states[index] as T;
      hookHarness.states[index] =
        typeof next === "function"
          ? (next as (value: T) => T)(current)
          : next;
    };
    return [hookHarness.states[index] as T, setState] as const;
  },
  useRef: <T,>(initialValue: T) => {
    const index = hookHarness.refCursor;
    hookHarness.refCursor += 1;
    if (!(index in hookHarness.refs)) {
      hookHarness.refs[index] = { current: initialValue };
    }
    return hookHarness.refs[index] as { current: T };
  },
  useCallback: <T,>(callback: T) => callback,
  useEffect: () => undefined,
}));

import { useCandidateImagesWorkspace } from "../../src/renderer/candidate-images-workspace-controller";

const initialSnapshot = {
  projectRevision: "a".repeat(64),
  projectImageModel: "jimeng-4.6",
  episodeId: "episode_first",
  promptManifestRevision: 3,
  candidateManifestRevision: null,
  selectionManifestRevision: null,
  status: "not_started",
  requestedCandidates: 4,
  totalShotCount: 0,
  completedShotCount: 0,
  shots: [],
  interaction: null,
} satisfies EpisodeCandidateImagesSnapshot;

const partiallyGeneratedSnapshot = {
  ...initialSnapshot,
  candidateManifestRevision: 1,
  selectionManifestRevision: 1,
  status: "partial" as const,
  totalShotCount: 2,
  completedShotCount: 1,
  shots: [
    {
      shotId: "shot_complete",
      prompt: "云海山门",
      negativePrompt: "",
      model: "jimeng-4.6" as const,
      sourceRatio: "16:9" as const,
      generationInputSha256: "b".repeat(64),
      status: "ready" as const,
      attempts: 1,
      candidates: [
        {
          id: "candidate_complete_01",
          ordinal: 1 as const,
          sha256: "c".repeat(64),
          mediaType: "image/png" as const,
          bytes: 1,
          width: 512,
          height: 288,
        },
      ],
      failedOrdinals: [],
      selection: {
        candidateId: "candidate_complete_01",
        ordinal: 1 as const,
        sha256: "c".repeat(64),
        mode: "default" as const,
      },
      problem: null,
    },
    {
      shotId: "shot_unstarted",
      prompt: "云海远望",
      negativePrompt: "",
      model: "jimeng-4.6" as const,
      sourceRatio: "16:9" as const,
      generationInputSha256: "d".repeat(64),
      status: "not_started" as const,
      attempts: 0,
      candidates: [],
      failedOrdinals: [],
      selection: null,
      problem: null,
    },
  ],
} satisfies EpisodeCandidateImagesSnapshot;

const lockInterruptedSnapshot = {
  ...initialSnapshot,
  status: "failed" as const,
  totalShotCount: 1,
  shots: [
    {
      shotId: "shot_interrupted",
      prompt: "云海山门",
      negativePrompt: "",
      model: "jimeng-4.6" as const,
      sourceRatio: "16:9" as const,
      generationInputSha256: "e".repeat(64),
      status: "failed" as const,
      attempts: 1,
      candidates: [],
      failedOrdinals: [],
      selection: null,
      problem: { code: "images.page_changed", retryable: true },
    },
  ],
} satisfies EpisodeCandidateImagesSnapshot;

beforeEach(() => {
  hookHarness.stateCursor = 0;
  hookHarness.refCursor = 0;
  hookHarness.states.length = 0;
  hookHarness.refs.length = 0;
  vi.unstubAllGlobals();
});

test("生图返回前切换 Episode 与 Project 修订时丢弃迟到结果", async () => {
  let resolveGeneration!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  const generation = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveGeneration = resolve;
  });
  const onProjectStateChanged = vi.fn();
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValue({ ok: true, value: initialSnapshot }),
    generateEpisodeCandidateImages: vi.fn().mockReturnValue(generation),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController({
    projectRevision: initialSnapshot.projectRevision,
    episodeId: initialSnapshot.episodeId,
    onProjectStateChanged,
  });
  await controller.reload();
  controller = renderController({
    projectRevision: initialSnapshot.projectRevision,
    episodeId: initialSnapshot.episodeId,
    onProjectStateChanged,
  });
  const pending = controller.generate();

  controller = renderController({
    projectRevision: "b".repeat(64),
    episodeId: "episode_second",
    onProjectStateChanged,
  });
  resolveGeneration({
    ok: true,
    value: { ...initialSnapshot, projectRevision: "c".repeat(64) },
  });
  await pending;
  controller = renderController({
    projectRevision: "b".repeat(64),
    episodeId: "episode_second",
    onProjectStateChanged,
  });

  expect(controller.snapshot).toBeNull();
  expect(onProjectStateChanged).not.toHaveBeenCalled();
});

test("同 Episode 切换 Project 修订时立即隐藏旧快照并释放其预览窗口", async () => {
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValue({ ok: true, value: initialSnapshot }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController({
    projectRevision: initialSnapshot.projectRevision,
    episodeId: initialSnapshot.episodeId,
    onProjectStateChanged: vi.fn(),
  });
  await controller.reload();
  controller = renderController({
    projectRevision: initialSnapshot.projectRevision,
    episodeId: initialSnapshot.episodeId,
    onProjectStateChanged: vi.fn(),
  });
  expect(controller.snapshot).toEqual(initialSnapshot);

  controller = renderController({
    projectRevision: "b".repeat(64),
    episodeId: initialSnapshot.episodeId,
    onProjectStateChanged: vi.fn(),
  });

  expect(controller.snapshot).toBeNull();
});

test("同 Episode、同修订的另一项目不能复用旧候选图快照", async () => {
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValue({ ok: true, value: initialSnapshot }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController({
    projectId: "project_first",
    projectRevision: initialSnapshot.projectRevision,
    episodeId: initialSnapshot.episodeId,
    onProjectStateChanged: vi.fn(),
  });
  await controller.reload();
  controller = renderController({
    projectId: "project_first",
    projectRevision: initialSnapshot.projectRevision,
    episodeId: initialSnapshot.episodeId,
    onProjectStateChanged: vi.fn(),
  });
  expect(controller.snapshot).toEqual(initialSnapshot);

  controller = renderController({
    projectId: "project_second",
    projectRevision: initialSnapshot.projectRevision,
    episodeId: initialSnapshot.episodeId,
    onProjectStateChanged: vi.fn(),
  });

  expect(controller.snapshot).toBeNull();
});

test("部分完成且有未开始镜头时，用户明确继续后才调用批量生图边界", async () => {
  const onProjectStateChanged = vi.fn();
  const continueEpisodeCandidateImages = vi.fn().mockResolvedValue({
    ok: true,
    value: partiallyGeneratedSnapshot,
  });
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValue({ ok: true, value: partiallyGeneratedSnapshot }),
    continueEpisodeCandidateImages,
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController({
    projectRevision: partiallyGeneratedSnapshot.projectRevision,
    episodeId: partiallyGeneratedSnapshot.episodeId,
    onProjectStateChanged,
  });
  await controller.reload();
  controller = renderController({
    projectRevision: partiallyGeneratedSnapshot.projectRevision,
    episodeId: partiallyGeneratedSnapshot.episodeId,
    onProjectStateChanged,
  });

  expect(continueEpisodeCandidateImages).not.toHaveBeenCalled();
  await controller.continueGeneration();

  expect(continueEpisodeCandidateImages).toHaveBeenCalledWith({
    episodeId: partiallyGeneratedSnapshot.episodeId,
    expectedProjectRevision: partiallyGeneratedSnapshot.projectRevision,
    expectedPromptManifestRevision:
      partiallyGeneratedSnapshot.promptManifestRevision,
  });
  expect(onProjectStateChanged).toHaveBeenCalledOnce();
});

test("锁屏中断后仅剩可重试失败镜头时，继续生成仍调用批量生图边界", async () => {
  const onProjectStateChanged = vi.fn();
  const continueEpisodeCandidateImages = vi.fn().mockResolvedValue({
    ok: true,
    value: lockInterruptedSnapshot,
  });
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValue({ ok: true, value: lockInterruptedSnapshot }),
    continueEpisodeCandidateImages,
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController({
    projectRevision: lockInterruptedSnapshot.projectRevision,
    episodeId: lockInterruptedSnapshot.episodeId,
    onProjectStateChanged,
  });
  await controller.reload();
  controller = renderController({
    projectRevision: lockInterruptedSnapshot.projectRevision,
    episodeId: lockInterruptedSnapshot.episodeId,
    onProjectStateChanged,
  });

  await controller.continueGeneration();

  expect(continueEpisodeCandidateImages).toHaveBeenCalledWith({
    episodeId: lockInterruptedSnapshot.episodeId,
    expectedProjectRevision: lockInterruptedSnapshot.projectRevision,
    expectedPromptManifestRevision:
      lockInterruptedSnapshot.promptManifestRevision,
  });
  expect(onProjectStateChanged).toHaveBeenCalledOnce();
});

test("停止的候选图任务已有失败产物时仍可切换即梦模型", async () => {
  const stoppedSnapshot = {
    ...initialSnapshot,
    candidateManifestRevision: 4,
    selectionManifestRevision: 4,
    status: "failed" as const,
  } satisfies EpisodeCandidateImagesSnapshot;
  const switchedSnapshot = {
    ...initialSnapshot,
    projectRevision: "c".repeat(64),
    projectImageModel: "jimeng-5.0-lite" as const,
    promptManifestRevision: null,
  } satisfies EpisodeCandidateImagesSnapshot;
  const onProjectStateChanged = vi.fn();
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValue({ ok: true, value: stoppedSnapshot }),
    updateEpisodeCandidateImageModel: vi
      .fn()
      .mockResolvedValue({ ok: true, value: switchedSnapshot }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController({
    projectRevision: stoppedSnapshot.projectRevision,
    episodeId: stoppedSnapshot.episodeId,
    onProjectStateChanged,
  });
  await controller.reload();
  controller = renderController({
    projectRevision: stoppedSnapshot.projectRevision,
    episodeId: stoppedSnapshot.episodeId,
    onProjectStateChanged,
  });
  await controller.updateModel("jimeng-5.0-lite");

  expect(boundary.updateEpisodeCandidateImageModel).toHaveBeenCalledWith({
    episodeId: stoppedSnapshot.episodeId,
    expectedProjectRevision: stoppedSnapshot.projectRevision,
    model: "jimeng-5.0-lite",
  });
  expect(onProjectStateChanged).toHaveBeenCalledOnce();
});

test("重试失败项运行时忽略重复触发并暴露明确的批量状态", async () => {
  const failedSnapshot = {
    ...initialSnapshot,
    status: "failed" as const,
    totalShotCount: 1,
    shots: [
      {
        shotId: "shot_first",
        prompt: "云海山门",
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
      },
    ],
  } satisfies EpisodeCandidateImagesSnapshot;
  let resolveRetry!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  const retryResult = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveRetry = resolve;
  });
  const onProjectStateChanged = vi.fn();
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValue({ ok: true, value: failedSnapshot }),
    retryEpisodeCandidateImageShot: vi.fn().mockReturnValue(retryResult),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged,
  });
  await controller.reload();
  controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged,
  });
  const first = controller.retryFailures();
  const duplicate = controller.retryFailures();
  await Promise.resolve();
  expect(boundary.retryEpisodeCandidateImageShot).toHaveBeenCalledTimes(1);

  controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged,
  });

  expect(controller.operation).toEqual({ kind: "retry_failures" });

  resolveRetry({ ok: true, value: failedSnapshot });
  await Promise.all([first, duplicate]);
  expect(onProjectStateChanged).toHaveBeenCalledOnce();
});

test("失败项重试运行中保留有效快照并隐藏瞬时查询失败", async () => {
  const failedSnapshot = {
    ...initialSnapshot,
    status: "failed" as const,
    promptManifestRevision: 3,
    totalShotCount: 1,
    shots: [
      {
        shotId: "shot_first",
        prompt: "云海山门",
        negativePrompt: "",
        model: "jimeng-5.0-lite" as const,
        sourceRatio: "16:9" as const,
        generationInputSha256: "b".repeat(64),
        status: "failed" as const,
        attempts: 1,
        candidates: [],
        failedOrdinals: [],
        selection: null,
        problem: { code: "images.generation_failed", retryable: true },
      },
    ],
  } satisfies EpisodeCandidateImagesSnapshot;
  let resolveRetry!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  const retryResult = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveRetry = resolve;
  });
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: failedSnapshot })
      .mockResolvedValueOnce({
        ok: false,
        problem: { code: "project.revision_stale", retryable: true },
      })
      .mockRejectedValue(new Error("persistent read failure")),
    retryEpisodeCandidateImageShot: vi.fn().mockReturnValue(retryResult),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged: vi.fn(),
  });
  await controller.reload();
  controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged: vi.fn(),
  });
  const pendingRetry = controller.retryFailures();
  await Promise.resolve();
  controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged: vi.fn(),
  });
  await controller.reload();
  controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged: vi.fn(),
  });

  expect(controller.snapshot).toEqual(failedSnapshot);
  expect(controller.operation).toEqual({ kind: "retry_failures" });
  expect(controller.problemCode).toBeNull();
  expect(controller.problemContext).toBeNull();

  resolveRetry({ ok: true, value: failedSnapshot });
  await pendingRetry;

  controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged: vi.fn(),
  });
  await controller.reload();
  controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged: vi.fn(),
  });
  expect(controller.snapshot).toEqual(failedSnapshot);
  expect(controller.operation).toBeNull();
  expect(controller.problemCode).toBe("images.workspace_failed");
  expect(controller.problemContext).toBe("load");
});

test("批量重试部分成功后仍采纳最新快照并呈现后续失败", async () => {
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
  const failedSnapshot = {
    ...initialSnapshot,
    status: "failed" as const,
    totalShotCount: 2,
    shots: [failedShot("shot_first"), failedShot("shot_second")],
  } satisfies EpisodeCandidateImagesSnapshot;
  const afterFirst = {
    ...failedSnapshot,
    projectRevision: "c".repeat(64),
  } satisfies EpisodeCandidateImagesSnapshot;
  const onProjectStateChanged = vi.fn();
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: failedSnapshot })
      .mockResolvedValue({ ok: true, value: afterFirst }),
    retryEpisodeCandidateImageShot: vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: afterFirst })
      .mockResolvedValueOnce({
        ok: false,
        problem: { code: "images.download_failed", retryable: true },
      }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged,
  });
  await controller.reload();
  controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged,
  });
  await controller.retryFailures();
  controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged,
  });

  expect(controller.snapshot?.projectRevision).toBe(afterFirst.projectRevision);
  expect(controller.problemCode).toBe("images.download_failed");
  expect(controller.problemContext).toBe("retry_failures");
  expect(onProjectStateChanged).toHaveBeenCalledOnce();
});

test("用户主动重新生成单镜时穿透 Renderer 边界并采纳逐镜快照", async () => {
  const failedSnapshot = {
    ...initialSnapshot,
    status: "failed" as const,
    promptManifestRevision: 3,
    totalShotCount: 1,
    shots: [
      {
        shotId: "shot_first",
        prompt: "云海山门",
        negativePrompt: "模糊",
        model: "jimeng-4.6" as const,
        sourceRatio: "9:16" as const,
        generationInputSha256: "b".repeat(64),
        status: "failed" as const,
        attempts: 3,
        candidates: [],
        failedOrdinals: [],
        selection: null,
        problem: { code: "images.regeneration_required", retryable: false },
      },
    ],
  } satisfies EpisodeCandidateImagesSnapshot;
  const regeneratedSnapshot = {
    ...failedSnapshot,
    projectRevision: "c".repeat(64),
    status: "partial" as const,
    candidateManifestRevision: 1,
    selectionManifestRevision: 1,
    completedShotCount: 1,
    shots: [
      {
        ...failedSnapshot.shots[0]!,
        status: "partial" as const,
        attempts: 1,
        candidates: [],
        problem: null,
      },
    ],
  } satisfies EpisodeCandidateImagesSnapshot;
  const onProjectStateChanged = vi.fn();
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValue({ ok: true, value: failedSnapshot }),
    regenerateEpisodeCandidateImageShot: vi
      .fn()
      .mockResolvedValue({ ok: true, value: regeneratedSnapshot }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  let controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged,
  });
  await controller.reload();
  controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged,
  });
  await controller.regenerateShot("shot_first");
  controller = renderController({
    projectRevision: failedSnapshot.projectRevision,
    episodeId: failedSnapshot.episodeId,
    onProjectStateChanged,
  });

  expect(boundary.regenerateEpisodeCandidateImageShot).toHaveBeenCalledWith({
    episodeId: failedSnapshot.episodeId,
    shotId: "shot_first",
    expectedProjectRevision: failedSnapshot.projectRevision,
    expectedPromptManifestRevision: failedSnapshot.promptManifestRevision,
  });
  expect(controller.snapshot).toEqual(regeneratedSnapshot);
  expect(onProjectStateChanged).toHaveBeenCalledOnce();
});

function renderController({
  projectId = "project_fixture",
  projectRevision,
  episodeId,
  onProjectStateChanged,
}: {
  projectId?: string;
  projectRevision: string;
  episodeId: string | null;
  onProjectStateChanged(): void | Promise<void>;
}) {
  hookHarness.stateCursor = 0;
  hookHarness.refCursor = 0;
  return useCandidateImagesWorkspace({
    projectId,
    projectRevision,
    selectedEpisodeId: episodeId,
    onProjectStateChanged,
  });
}

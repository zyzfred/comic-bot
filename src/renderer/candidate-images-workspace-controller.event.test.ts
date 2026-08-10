/** @vitest-environment happy-dom */

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { EpisodeCandidateImagesSnapshot } from "../shared/candidate-image-api";
import type {
  DesktopProductionEvent,
  StaticComicDesktopApi,
} from "../shared/desktop-api";
import { useCandidateImagesWorkspace } from "./candidate-images-workspace-controller";
import type { CandidateImagesFailureNotice } from "./candidate-images-workspace-controller";

let container: HTMLDivElement;
let root: Root;
const reactActEnvironment = globalThis as typeof globalThis & {
  IS_REACT_ACT_ENVIRONMENT: boolean;
};

beforeEach(() => {
  reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
  vi.unstubAllGlobals();
});

test("a completed shot appears and defaults to its first candidate while the batch request is still pending", async () => {
  let productionListener: ((event: DesktopProductionEvent) => void) | null =
    null;
  const initial = candidateSnapshot(false);
  const completed = candidateSnapshot(true);
  const getEpisodeCandidateImages = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, value: initial })
    .mockResolvedValue({ ok: true, value: completed });
  const generation = new Promise<never>(() => {});
  const boundary = {
    getEpisodeCandidateImages,
    generateEpisodeCandidateImages: vi.fn().mockReturnValue(generation),
    onProductionEvent: vi.fn((listener) => {
      productionListener = listener;
      return () => {};
    }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () => root.render(createElement(CandidateWorkspaceHarness)));
  await vi.waitFor(() =>
    expect(controllerState().dataset.candidateCount).toBe("0"),
  );

  await act(async () => {
    generateButton().click();
  });
  await vi.waitFor(() =>
    expect(boundary.generateEpisodeCandidateImages).toHaveBeenCalledOnce(),
  );
  expect(controllerState().dataset.operation).toBe("generate");

  await act(async () => {
    productionListener?.({
      cursor: 1,
      type: "images.shot.completed",
      projectId: "project_fixture",
      sourceId: "source_fixture",
      episodeId: initial.episodeId,
      occurredAt: "2026-08-04T00:00:00.000Z",
    });
  });

  await vi.waitFor(() =>
    expect(controllerState().dataset.candidateCount).toBe("1"),
  );
  expect(controllerState().dataset.selection).toBe(
    "candidate_first_01:default",
  );
  expect(controllerState().dataset.operation).toBe("generate");
  expect(getEpisodeCandidateImages).toHaveBeenCalledTimes(2);
});

test("a production event from another project cannot reload an identical Episode", async () => {
  let productionListener: ((event: DesktopProductionEvent) => void) | null =
    null;
  const initial = candidateSnapshot(false);
  const getEpisodeCandidateImages = vi
    .fn()
    .mockResolvedValue({ ok: true, value: initial });
  const boundary = {
    getEpisodeCandidateImages,
    onProductionEvent: vi.fn((listener) => {
      productionListener = listener;
      return () => {};
    }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () =>
    root.render(
      createElement(CandidateWorkspaceHarness, { projectId: "project_current" }),
    ),
  );
  await vi.waitFor(() =>
    expect(getEpisodeCandidateImages).toHaveBeenCalledOnce(),
  );

  await act(async () => {
    productionListener?.({
      cursor: 17,
      type: "images.shot.failed",
      projectId: "project_previous",
      episodeId: initial.episodeId,
      occurredAt: "2026-08-10T00:00:00.000Z",
    });
    await Promise.resolve();
  });

  expect(getEpisodeCandidateImages).toHaveBeenCalledOnce();
  expect(controllerState().dataset.candidateCount).toBe("0");
});

test("bursts of shot events coalesce to one active and one trailing snapshot reload", async () => {
  let productionListener: ((event: DesktopProductionEvent) => void) | null =
    null;
  let resolveActive!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  let resolveTrailing!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  const active = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveActive = resolve;
  });
  const trailing = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveTrailing = resolve;
  });
  const initial = candidateSnapshot(false);
  const completed = candidateSnapshot(true);
  const getEpisodeCandidateImages = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, value: initial })
    .mockReturnValueOnce(active)
    .mockReturnValueOnce(trailing);
  const boundary = {
    getEpisodeCandidateImages,
    onProductionEvent: vi.fn((listener) => {
      productionListener = listener;
      return () => {};
    }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });
  await act(async () => root.render(createElement(CandidateWorkspaceHarness)));
  await vi.waitFor(() =>
    expect(getEpisodeCandidateImages).toHaveBeenCalledOnce(),
  );

  const event = {
    cursor: 1,
    type: "images.shot.completed",
    projectId: "project_fixture",
    episodeId: initial.episodeId,
    occurredAt: "2026-08-04T00:00:00.000Z",
  } satisfies DesktopProductionEvent;
  await act(async () => {
    productionListener?.(event);
    productionListener?.({ ...event, cursor: 2 });
    productionListener?.({ ...event, cursor: 3 });
  });
  expect(getEpisodeCandidateImages).toHaveBeenCalledTimes(2);

  await act(async () => resolveActive({ ok: true, value: completed }));
  await vi.waitFor(() =>
    expect(getEpisodeCandidateImages).toHaveBeenCalledTimes(3),
  );
  await act(async () => resolveTrailing({ ok: true, value: completed }));
  await Promise.resolve();
  expect(getEpisodeCandidateImages).toHaveBeenCalledTimes(3);
});

test("重试请求仍在等待时，已持久化的失败事件立即上报准确原因", async () => {
  let productionListener: ((event: DesktopProductionEvent) => void) | null =
    null;
  const initial = failedCandidateSnapshot("images.page_changed");
  const terminal = failedCandidateSnapshot("images.task_not_found");
  const onFailureNotice = vi.fn<(notice: CandidateImagesFailureNotice) => void>();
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
  let resolveRefresh!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  const refreshResult = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveRefresh = resolve;
  });
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: initial })
      .mockReturnValue(refreshResult),
    retryEpisodeCandidateImageShot: vi
      .fn()
      .mockReturnValue(retryResult),
    regenerateEpisodeCandidateImageShot: vi
      .fn()
      .mockReturnValue(new Promise<never>(() => {})),
    onProductionEvent: vi.fn((listener) => {
      productionListener = listener;
      return () => {};
    }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () =>
    root.render(
      createElement(CandidateWorkspaceHarness, { onFailureNotice }),
    ),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.episodeId).toBe("episode_first"),
  );

  await act(async () => retryButton().click());
  await vi.waitFor(() =>
    expect(controllerState().dataset.operation).toBe("retry"),
  );

  await act(async () => {
    productionListener?.({
      cursor: 7,
      type: "images.shot.failed",
      projectId: "project_fixture",
      sourceId: "source_fixture",
      episodeId: initial.episodeId,
      occurredAt: "2026-08-08T13:28:00.000Z",
    });
  });

  await vi.waitFor(() =>
    expect(boundary.getEpisodeCandidateImages).toHaveBeenCalledTimes(2),
  );
  await act(async () => resolveRetry({ ok: true, value: terminal }));
  await vi.waitFor(() =>
    expect(controllerState().dataset.operation).toBe("none"),
  );
  await act(async () => resolveRefresh({ ok: true, value: terminal }));

  await vi.waitFor(() => expect(onFailureNotice).toHaveBeenCalledOnce());
  expect(onFailureNotice).toHaveBeenCalledWith({
    occurrenceId:
      "failure:episode_first:shot_first:1:images.task_not_found",
    episodeId: "episode_first",
    shotId: "shot_first",
    shotOrdinal: 1,
    code: "images.task_not_found",
    context: "retry",
  });
  expect(controllerState().dataset.operation).toBe("none");

  await act(async () => regenerateButton().click());
  expect(boundary.regenerateEpisodeCandidateImageShot).toHaveBeenCalledOnce();
  expect(controllerState().dataset.operation).toBe("regenerate");
});

test("无生产事件的镜头重试命令失败也上报顶层原因", async () => {
  const initial = failedCandidateSnapshot("images.page_changed");
  const onFailureNotice = vi.fn<(notice: CandidateImagesFailureNotice) => void>();
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValue({ ok: true, value: initial }),
    retryEpisodeCandidateImageShot: vi.fn().mockResolvedValue({
      ok: false,
      problem: { code: "images.retry_limit", retryable: false },
    }),
    onProductionEvent: vi.fn(() => () => {}),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () =>
    root.render(
      createElement(CandidateWorkspaceHarness, { onFailureNotice }),
    ),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.episodeId).toBe("episode_first"),
  );
  await act(async () => retryButton().click());

  await vi.waitFor(() => expect(onFailureNotice).toHaveBeenCalledOnce());
  expect(onFailureNotice).toHaveBeenCalledWith({
    occurrenceId:
      "failure:episode_first:shot_first:1:images.retry_limit",
    episodeId: "episode_first",
    shotId: "shot_first",
    shotOrdinal: 1,
    code: "images.retry_limit",
    context: "retry",
  });
  expect(controllerState().dataset.operation).toBe("none");
});

test("继续生成命令失败归因到等待用户处理的镜头", async () => {
  const base = candidateSnapshotWithFailures([null, null]);
  const waiting = {
    ...base,
    status: "waiting_for_user" as const,
    shots: base.shots.map((shot) =>
      shot.shotId === "shot_second"
        ? { ...shot, status: "waiting_for_user" as const }
        : shot,
    ),
    interaction: {
      id: "interaction_login",
      shotId: "shot_second",
      kind: "login_required" as const,
    },
  } satisfies EpisodeCandidateImagesSnapshot;
  const onFailureNotice = vi.fn<(notice: CandidateImagesFailureNotice) => void>();
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValue({ ok: true, value: waiting }),
    continueEpisodeCandidateImages: vi.fn().mockResolvedValue({
      ok: false,
      problem: { code: "images.login_required", retryable: true },
    }),
    onProductionEvent: vi.fn(() => () => {}),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () =>
    root.render(
      createElement(CandidateWorkspaceHarness, { onFailureNotice }),
    ),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.episodeId).toBe("episode_first"),
  );
  await act(async () => continueButton().click());

  await vi.waitFor(() => expect(onFailureNotice).toHaveBeenCalledOnce());
  expect(onFailureNotice).toHaveBeenCalledWith({
    occurrenceId:
      "failure:episode_first:shot_second:0:images.login_required",
    episodeId: "episode_first",
    shotId: "shot_second",
    shotOrdinal: 2,
    code: "images.login_required",
    context: "continue",
  });
});

test("分集级生成命令失败不伪归因到第一个镜头", async () => {
  const initial = candidateSnapshotWithFailures([null, null]);
  const onFailureNotice = vi.fn<(notice: CandidateImagesFailureNotice) => void>();
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValue({ ok: true, value: initial }),
    generateEpisodeCandidateImages: vi.fn().mockResolvedValue({
      ok: false,
      problem: { code: "images.provider_busy", retryable: true },
    }),
    onProductionEvent: vi.fn(() => () => {}),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () =>
    root.render(
      createElement(CandidateWorkspaceHarness, { onFailureNotice }),
    ),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.episodeId).toBe("episode_first"),
  );
  await act(async () => generateButton().click());

  await vi.waitFor(() => expect(onFailureNotice).toHaveBeenCalledOnce());
  expect(onFailureNotice).toHaveBeenCalledWith({
    occurrenceId:
      "operation:episode_first:1:episode:images.provider_busy",
    episodeId: "episode_first",
    shotId: null,
    shotOrdinal: null,
    code: "images.provider_busy",
    context: "generate",
  });
});

test("连续生成失败逐个上报对应镜头，不覆盖或误归因", async () => {
  let productionListener: ((event: DesktopProductionEvent) => void) | null =
    null;
  const initial = candidateSnapshotWithFailures([null, null]);
  const afterFirst = candidateSnapshotWithFailures([
    "images.page_changed",
    null,
  ]);
  const afterSecond = candidateSnapshotWithFailures([
    "images.page_changed",
    "images.page_changed",
  ]);
  const onFailureNotice = vi.fn<(notice: CandidateImagesFailureNotice) => void>();
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: initial })
      .mockResolvedValueOnce({ ok: true, value: afterFirst })
      .mockResolvedValue({ ok: true, value: afterSecond }),
    generateEpisodeCandidateImages: vi
      .fn()
      .mockReturnValue(new Promise<never>(() => {})),
    onProductionEvent: vi.fn((listener) => {
      productionListener = listener;
      return () => {};
    }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });
  await act(async () =>
    root.render(
      createElement(CandidateWorkspaceHarness, { onFailureNotice }),
    ),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.episodeId).toBe("episode_first"),
  );
  await act(async () => generateButton().click());

  const event = {
    cursor: 7,
    type: "images.shot.failed",
    projectId: "project_fixture",
    sourceId: "source_fixture",
    episodeId: initial.episodeId,
    occurredAt: "2026-08-08T13:28:00.000Z",
  } satisfies DesktopProductionEvent;
  await act(async () => productionListener?.(event));
  await vi.waitFor(() =>
    expect(onFailureNotice).toHaveBeenCalledTimes(1),
  );
  await act(async () => productionListener?.({ ...event, cursor: 8 }));
  await vi.waitFor(() =>
    expect(onFailureNotice).toHaveBeenCalledTimes(2),
  );

  expect(
    onFailureNotice.mock.calls.map(([notice]) => notice.shotId),
  ).toEqual(["shot_first", "shot_second"]);
});

test("刷新等待期间到达的失败事件跨轮次认领不同镜头", async () => {
  let productionListener: ((event: DesktopProductionEvent) => void) | null =
    null;
  const initial = candidateSnapshotWithFailures([null, null]);
  const bothFailed = candidateSnapshotWithFailures([
    "images.page_changed",
    "images.page_changed",
  ]);
  let resolveFirstRefresh!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  const firstRefresh = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveFirstRefresh = resolve;
  });
  const onFailureNotice = vi.fn<(notice: CandidateImagesFailureNotice) => void>();
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: initial })
      .mockReturnValueOnce(firstRefresh)
      .mockResolvedValue({ ok: true, value: bothFailed }),
    generateEpisodeCandidateImages: vi
      .fn()
      .mockReturnValue(new Promise<never>(() => {})),
    onProductionEvent: vi.fn((listener) => {
      productionListener = listener;
      return () => {};
    }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });
  await act(async () =>
    root.render(
      createElement(CandidateWorkspaceHarness, { onFailureNotice }),
    ),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.episodeId).toBe("episode_first"),
  );
  await act(async () => generateButton().click());

  const event = {
    cursor: 11,
    type: "images.shot.failed",
    projectId: "project_fixture",
    sourceId: "source_fixture",
    episodeId: initial.episodeId,
    occurredAt: "2026-08-08T13:30:00.000Z",
  } satisfies DesktopProductionEvent;
  await act(async () => {
    productionListener?.(event);
    productionListener?.({ ...event, cursor: 12 });
  });
  await act(async () =>
    resolveFirstRefresh({ ok: true, value: bothFailed }),
  );

  await vi.waitFor(() =>
    expect(onFailureNotice).toHaveBeenCalledTimes(2),
  );
  expect(
    onFailureNotice.mock.calls.map(([notice]) => notice.shotId),
  ).toEqual(["shot_first", "shot_second"]);
});

test("批量重试同原因失败时使用当前重试目标区分镜头", async () => {
  let productionListener: ((event: DesktopProductionEvent) => void) | null =
    null;
  const failed = candidateSnapshotWithFailures([
    "images.page_changed",
    "images.page_changed",
  ]);
  let resolveFirstRetry!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  const firstRetry = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveFirstRetry = resolve;
  });
  const onFailureNotice = vi.fn<(notice: CandidateImagesFailureNotice) => void>();
  const boundary = {
    getEpisodeCandidateImages: vi
      .fn()
      .mockResolvedValue({ ok: true, value: failed }),
    retryEpisodeCandidateImageShot: vi
      .fn()
      .mockReturnValueOnce(firstRetry)
      .mockReturnValue(new Promise<never>(() => {})),
    onProductionEvent: vi.fn((listener) => {
      productionListener = listener;
      return () => {};
    }),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });
  await act(async () =>
    root.render(
      createElement(CandidateWorkspaceHarness, { onFailureNotice }),
    ),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.episodeId).toBe("episode_first"),
  );
  await act(async () => retryFailuresButton().click());
  await vi.waitFor(() =>
    expect(boundary.retryEpisodeCandidateImageShot).toHaveBeenCalledTimes(1),
  );

  const event = {
    cursor: 9,
    type: "images.shot.failed",
    projectId: "project_fixture",
    sourceId: "source_fixture",
    episodeId: failed.episodeId,
    occurredAt: "2026-08-08T13:29:00.000Z",
  } satisfies DesktopProductionEvent;
  await act(async () => productionListener?.(event));
  await vi.waitFor(() =>
    expect(onFailureNotice).toHaveBeenCalledTimes(1),
  );

  await act(async () => resolveFirstRetry({ ok: true, value: failed }));
  await vi.waitFor(() =>
    expect(boundary.retryEpisodeCandidateImageShot).toHaveBeenCalledTimes(2),
  );
  await act(async () => productionListener?.({ ...event, cursor: 10 }));
  await vi.waitFor(() =>
    expect(onFailureNotice).toHaveBeenCalledTimes(2),
  );

  expect(
    onFailureNotice.mock.calls.map(([notice]) => notice.shotId),
  ).toEqual(["shot_first", "shot_second"]);
});

test("stop remains concurrent with generation and ignores duplicate requests", async () => {
  let resolveStop!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  const stopResult = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveStop = resolve;
  });
  const boundary = {
    getEpisodeCandidateImages: vi.fn().mockResolvedValue({
      ok: true,
      value: candidateSnapshot(false),
    }),
    generateEpisodeCandidateImages: vi
      .fn()
      .mockReturnValue(new Promise<never>(() => {})),
    stopEpisodeCandidateImages: vi.fn().mockReturnValue(stopResult),
    onProductionEvent: vi.fn(() => () => {}),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () => root.render(createElement(CandidateWorkspaceHarness)));
  await vi.waitFor(() =>
    expect(controllerState().dataset.candidateCount).toBe("0"),
  );
  await act(async () => generateButton().click());
  await vi.waitFor(() =>
    expect(boundary.generateEpisodeCandidateImages).toHaveBeenCalledOnce(),
  );

  await act(async () => {
    stopButton().click();
    stopButton().click();
  });
  await vi.waitFor(() =>
    expect(controllerState().dataset.stopping).toBe("true"),
  );
  expect(boundary.stopEpisodeCandidateImages).toHaveBeenCalledOnce();
  expect(boundary.stopEpisodeCandidateImages).toHaveBeenCalledWith({
    episodeId: "episode_first",
  });

  await act(async () =>
    resolveStop({ ok: true, value: candidateSnapshot(true) }),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.stopping).toBe("false"),
  );
  expect(controllerState().dataset.candidateCount).toBe("1");
});

test("a late stop response cannot overwrite a newer operation after leaving and returning to the Episode", async () => {
  let resolveStop!: (value: {
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }) => void;
  const stopResult = new Promise<{
    ok: true;
    value: EpisodeCandidateImagesSnapshot;
  }>((resolve) => {
    resolveStop = resolve;
  });
  const boundary = {
    getEpisodeCandidateImages: vi.fn(
      async ({ episodeId }: { episodeId: string }) => ({
        ok: true as const,
        value: {
          ...candidateSnapshot(false),
          episodeId,
        },
      }),
    ),
    generateEpisodeCandidateImages: vi
      .fn()
      .mockReturnValue(new Promise<never>(() => {})),
    stopEpisodeCandidateImages: vi.fn().mockReturnValue(stopResult),
    onProductionEvent: vi.fn(() => () => {}),
  } as unknown as StaticComicDesktopApi;
  vi.stubGlobal("window", { staticComic: boundary });

  await act(async () => root.render(createElement(CandidateWorkspaceHarness)));
  await vi.waitFor(() =>
    expect(controllerState().dataset.episodeId).toBe("episode_first"),
  );
  await act(async () => generateButton().click());
  await act(async () => stopButton().click());
  await vi.waitFor(() =>
    expect(controllerState().dataset.stopping).toBe("true"),
  );

  await act(async () =>
    root.render(
      createElement(CandidateWorkspaceHarness, {
        projectRevision: "b".repeat(64),
        selectedEpisodeId: "episode_second",
      }),
    ),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.episodeId).toBe("episode_second"),
  );
  await act(async () =>
    root.render(
      createElement(CandidateWorkspaceHarness, {
        projectRevision: "c".repeat(64),
        selectedEpisodeId: "episode_first",
      }),
    ),
  );
  await vi.waitFor(() =>
    expect(controllerState().dataset.episodeId).toBe("episode_first"),
  );
  expect(controllerState().dataset.operation).toBe("none");
  await act(async () => generateButton().click());
  await vi.waitFor(() =>
    expect(controllerState().dataset.operation).toBe("generate"),
  );

  await act(async () =>
    resolveStop({ ok: true, value: candidateSnapshot(true) }),
  );
  await Promise.resolve();
  expect(controllerState().dataset.episodeId).toBe("episode_first");
  expect(controllerState().dataset.candidateCount).toBe("0");
  expect(controllerState().dataset.operation).toBe("generate");
});

function CandidateWorkspaceHarness({
  projectId = "project_fixture",
  projectRevision = "a".repeat(64),
  selectedEpisodeId = "episode_first",
  onFailureNotice,
}: {
  projectId?: string;
  projectRevision?: string;
  selectedEpisodeId?: string;
  onFailureNotice?(notice: CandidateImagesFailureNotice): void;
}) {
  const controller = useCandidateImagesWorkspace({
    projectId,
    projectRevision,
    selectedEpisodeId,
    onProjectStateChanged: async () => {},
    ...(onFailureNotice === undefined ? {} : { onFailureNotice }),
  });
  const shot = controller.snapshot?.shots[0];
  return createElement(
    "div",
    null,
    createElement("button", {
      id: "generate-candidates",
      onClick: () => void controller.generate(),
    }),
    createElement("button", {
      id: "stop-candidates",
      onClick: () => void controller.stopGeneration(),
    }),
    createElement("button", {
      id: "continue-candidates",
      onClick: () => void controller.continueGeneration(),
    }),
    createElement("button", {
      id: "retry-candidate",
      onClick: () => void controller.retryShot("shot_first"),
    }),
    createElement("button", {
      id: "regenerate-candidate",
      onClick: () => void controller.regenerateShot("shot_first"),
    }),
    createElement("button", {
      id: "retry-failed-candidates",
      onClick: () => void controller.retryFailures(),
    }),
    createElement("div", {
      id: "candidate-controller-state",
      "data-candidate-count": String(shot?.candidates.length ?? 0),
      "data-selection": shot?.selection
        ? `${shot.selection.candidateId}:${shot.selection.mode}`
        : "none",
      "data-operation": controller.operation?.kind ?? "none",
      "data-stopping": String(controller.stopping),
      "data-episode-id": controller.snapshot?.episodeId ?? "none",
    }),
  );
}

function controllerState(): HTMLDivElement {
  return container.querySelector("#candidate-controller-state")!;
}

function generateButton(): HTMLButtonElement {
  return container.querySelector("#generate-candidates")!;
}

function stopButton(): HTMLButtonElement {
  return container.querySelector("#stop-candidates")!;
}

function continueButton(): HTMLButtonElement {
  return container.querySelector("#continue-candidates")!;
}

function retryButton(): HTMLButtonElement {
  return container.querySelector("#retry-candidate")!;
}

function regenerateButton(): HTMLButtonElement {
  return container.querySelector("#regenerate-candidate")!;
}

function retryFailuresButton(): HTMLButtonElement {
  return container.querySelector("#retry-failed-candidates")!;
}

function failedCandidateSnapshot(code: string): EpisodeCandidateImagesSnapshot {
  const snapshot = candidateSnapshot(false);
  return {
    ...snapshot,
    status: "failed",
    shots: snapshot.shots.map((shot) => ({
      ...shot,
      status: "failed" as const,
      attempts: 1,
      problem: { code, retryable: true },
    })),
  };
}

function candidateSnapshotWithFailures(
  problemCodes: readonly (string | null)[],
): EpisodeCandidateImagesSnapshot {
  const base = candidateSnapshot(false);
  const shots = problemCodes.map((code, index) => ({
    ...base.shots[0]!,
    shotId: index === 0 ? "shot_first" : "shot_second",
    status: code === null ? ("not_started" as const) : ("failed" as const),
    attempts: code === null ? 0 : 1,
    problem: code === null ? null : { code, retryable: true },
  }));
  return {
    ...base,
    status: problemCodes.some((code) => code !== null)
      ? "failed"
      : "not_started",
    totalShotCount: shots.length,
    shots,
  };
}

function candidateSnapshot(completed: boolean): EpisodeCandidateImagesSnapshot {
  const sha256 = "b".repeat(64);
  return {
    projectRevision: completed ? "c".repeat(64) : "a".repeat(64),
    projectImageModel: "jimeng-4.6",
    episodeId: "episode_first",
    promptManifestRevision: 3,
    candidateManifestRevision: completed ? 1 : null,
    selectionManifestRevision: completed ? 1 : null,
    status: completed ? "partial" : "not_started",
    requestedCandidates: 4,
    totalShotCount: 1,
    completedShotCount: completed ? 1 : 0,
    shots: [
      {
        shotId: "shot_first",
        prompt: "云海山门",
        negativePrompt: "模糊",
        model: "jimeng-4.6",
        sourceRatio: "9:16",
        generationInputSha256: "d".repeat(64),
        status: completed ? "partial" : "not_started",
        attempts: completed ? 1 : 0,
        candidates: completed
          ? [
              {
                id: "candidate_first_01",
                ordinal: 1,
                sha256,
                mediaType: "image/webp",
                bytes: 34,
                width: 1,
                height: 1,
              },
            ]
          : [],
        failedOrdinals: completed ? [2, 3, 4] : [],
        selection: completed
          ? {
              candidateId: "candidate_first_01",
              ordinal: 1,
              sha256,
              mode: "default",
            }
          : null,
        problem: null,
      },
    ],
    interaction: null,
  };
}

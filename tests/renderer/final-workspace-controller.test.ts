import { expect, test, vi } from "vitest";

import {
  createDesktopFinalWorkspaceClient,
  FinalWorkspaceController,
  shouldRefreshFinalWorkspaceForProductionEvent,
  type FinalWorkspaceClient,
} from "../../src/renderer/final-workspace-controller";
import type { StaticComicDesktopApi } from "../../src/shared/desktop-api";
import type { EpisodeRenderSnapshot } from "../../src/shared/render-api";
import type { FinalWorkspaceSnapshot } from "../../src/renderer/final-workspace";

const previewSnapshot = {
  episodeId: "episode_fixture",
  status: "preview",
  activeTarget: null,
  retryTarget: null,
  runId: null,
  completedShotCount: 8,
  totalShotCount: 8,
  timeline: {
    durationFrames: 9_000,
    fps: 30,
    width: 1_440,
    height: 2_560,
    shotCount: 8,
    subtitleCount: 32,
  },
  preview: {
    kind: "preview",
    frameCount: 9_000,
    width: 1_440,
    height: 2_560,
  },
  final: null,
  manualPaddingSeconds: 4.2,
  problem: null,
} satisfies FinalWorkspaceSnapshot;

test("controller 读取预览快照并只公开不透明视频授权", async () => {
  const mediaUrl =
    "static-comic-media://video/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const client = {
    load: vi.fn().mockResolvedValue({ ok: true, value: previewSnapshot }),
    start: vi.fn(),
    cancel: vi.fn(),
    loadVideo: vi.fn().mockResolvedValue({ ok: true, value: { mediaUrl } }),
    releaseVideo: vi.fn(),
  } satisfies FinalWorkspaceClient;
  const controller = new FinalWorkspaceController(client);

  await controller.setEpisode("episode_fixture");

  expect(client.load).toHaveBeenCalledWith("episode_fixture");
  expect(client.loadVideo).toHaveBeenCalledWith(previewSnapshot, "preview");
  expect(controller.state).toMatchObject({
    snapshot: previewSnapshot,
    loading: false,
    problemCode: null,
    videoKind: "preview",
    videoUrl: mediaUrl,
    safeAreaEnabled: true,
  });
  expect(controller.state.videoUrl).not.toContain("/Users/");
});

test("启动成片渲染时公开操作态，进入 running 后保留既有预览授权", async () => {
  const mediaUrl =
    "static-comic-media://video/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  let resolveStart!: (value: {
    ok: true;
    value: FinalWorkspaceSnapshot;
  }) => void;
  const startResult = new Promise<{
    ok: true;
    value: FinalWorkspaceSnapshot;
  }>((resolve) => {
    resolveStart = resolve;
  });
  const client = {
    load: vi.fn().mockResolvedValue({ ok: true, value: previewSnapshot }),
    start: vi.fn().mockReturnValue(startResult),
    cancel: vi.fn(),
    loadVideo: vi.fn().mockResolvedValue({ ok: true, value: { mediaUrl } }),
    releaseVideo: vi.fn(),
  } satisfies FinalWorkspaceClient;
  const controller = new FinalWorkspaceController(client);
  await controller.setEpisode("episode_fixture");

  const pending = controller.renderFinal();

  expect(controller.state.operation).toBe("final");
  expect(controller.state.videoUrl).toBe(mediaUrl);
  resolveStart({
    ok: true,
    value: {
      ...previewSnapshot,
      status: "running",
      activeTarget: "final",
      retryTarget: null,
      runId: "render_run_fixture",
      completedShotCount: 2,
    },
  });
  await pending;

  expect(client.start).toHaveBeenCalledWith(previewSnapshot, "final");
  expect(client.loadVideo).toHaveBeenCalledOnce();
  expect(controller.state).toMatchObject({
    operation: null,
    videoUrl: mediaUrl,
    videoKind: "preview",
    snapshot: {
      status: "running",
      activeTarget: "final",
      runId: "render_run_fixture",
      completedShotCount: 2,
    },
  });
});

test("started 事件先于 start IPC 返回时仍结束操作态并保持可取消", async () => {
  const runningSnapshot = {
    ...previewSnapshot,
    status: "running",
    activeTarget: "final",
    retryTarget: null,
    runId: "render_run_race",
    completedShotCount: 2,
  } satisfies FinalWorkspaceSnapshot;
  const cancelledSnapshot = {
    ...runningSnapshot,
    status: "cancelled",
    activeTarget: null,
    retryTarget: "final",
    problem: { code: "render.cancelled", retryable: true },
  } satisfies FinalWorkspaceSnapshot;
  let resolveStart!: (result: {
    ok: true;
    value: FinalWorkspaceSnapshot;
  }) => void;
  const client = {
    load: vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: previewSnapshot })
      .mockResolvedValueOnce({ ok: true, value: runningSnapshot }),
    start: vi.fn().mockReturnValue(
      new Promise<{ ok: true; value: FinalWorkspaceSnapshot }>((resolve) => {
        resolveStart = resolve;
      }),
    ),
    cancel: vi.fn().mockResolvedValue({
      ok: true,
      value: cancelledSnapshot,
    }),
    loadVideo: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        mediaUrl:
          "static-comic-media://video/33333333333333333333333333333333",
      },
    }),
    releaseVideo: vi.fn(),
  } satisfies FinalWorkspaceClient;
  const controller = new FinalWorkspaceController(client);
  await controller.setEpisode("episode_fixture");

  const pendingStart = controller.renderFinal();
  await controller.reload();
  expect(controller.state).toMatchObject({
    operation: "final",
    snapshot: { status: "running", runId: "render_run_race" },
  });

  resolveStart({ ok: true, value: runningSnapshot });
  await pendingStart;

  expect(controller.state.operation).toBeNull();
  await controller.cancel();
  expect(client.cancel).toHaveBeenCalledWith(runningSnapshot);
});

test("只取消正在运行的 run，完成后保留可检查的预览", async () => {
  const runningSnapshot = {
    ...previewSnapshot,
    status: "running",
    activeTarget: "final",
    retryTarget: null,
    runId: "render_run_fixture",
    completedShotCount: 5,
  } satisfies FinalWorkspaceSnapshot;
  const cancelledSnapshot = {
    ...runningSnapshot,
    status: "cancelled",
    activeTarget: null,
    retryTarget: "final",
  } satisfies FinalWorkspaceSnapshot;
  let resolveCancel!: (value: {
    ok: true;
    value: FinalWorkspaceSnapshot;
  }) => void;
  const cancelResult = new Promise<{
    ok: true;
    value: FinalWorkspaceSnapshot;
  }>((resolve) => {
    resolveCancel = resolve;
  });
  const mediaUrl =
    "static-comic-media://video/cccccccccccccccccccccccccccccccc";
  const client = {
    load: vi.fn().mockResolvedValue({ ok: true, value: runningSnapshot }),
    start: vi.fn(),
    cancel: vi.fn().mockReturnValue(cancelResult),
    loadVideo: vi.fn().mockResolvedValue({ ok: true, value: { mediaUrl } }),
    releaseVideo: vi.fn(),
  } satisfies FinalWorkspaceClient;
  const controller = new FinalWorkspaceController(client);
  await controller.setEpisode("episode_fixture");

  const pending = controller.cancel();
  expect(controller.state.operation).toBe("cancel");
  resolveCancel({ ok: true, value: cancelledSnapshot });
  await pending;

  expect(client.cancel).toHaveBeenCalledWith(runningSnapshot);
  expect(controller.state).toMatchObject({
    operation: null,
    videoUrl: mediaUrl,
    snapshot: { status: "cancelled", completedShotCount: 5 },
  });
});

test("cancelled 事件先于 cancel IPC 返回时仍结束取消操作态", async () => {
  const runningSnapshot = {
    ...previewSnapshot,
    status: "running",
    activeTarget: "final",
    retryTarget: null,
    runId: "render_run_cancel_race",
    completedShotCount: 5,
  } satisfies FinalWorkspaceSnapshot;
  const cancelledSnapshot = {
    ...runningSnapshot,
    status: "cancelled",
    activeTarget: null,
    retryTarget: "final",
    problem: { code: "render.cancelled", retryable: true },
  } satisfies FinalWorkspaceSnapshot;
  let resolveCancel!: (result: {
    ok: true;
    value: FinalWorkspaceSnapshot;
  }) => void;
  const client = {
    load: vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: runningSnapshot })
      .mockResolvedValueOnce({ ok: true, value: cancelledSnapshot }),
    start: vi.fn(),
    cancel: vi.fn().mockReturnValue(
      new Promise<{ ok: true; value: FinalWorkspaceSnapshot }>((resolve) => {
        resolveCancel = resolve;
      }),
    ),
    loadVideo: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        mediaUrl:
          "static-comic-media://video/44444444444444444444444444444444",
      },
    }),
    releaseVideo: vi.fn(),
  } satisfies FinalWorkspaceClient;
  const controller = new FinalWorkspaceController(client);
  await controller.setEpisode("episode_fixture");

  const pendingCancel = controller.cancel();
  await controller.reload();
  expect(controller.state.operation).toBe("cancel");

  resolveCancel({ ok: true, value: cancelledSnapshot });
  await pendingCancel;

  expect(controller.state).toMatchObject({
    operation: null,
    snapshot: { status: "cancelled", retryTarget: "final" },
  });
});

test("失败重试使用快照中的原始渲染目标", async () => {
  const failedSnapshot = {
    ...previewSnapshot,
    status: "failed",
    activeTarget: null,
    retryTarget: "final",
    runId: null,
    problem: { code: "render.timeout", retryable: true },
  } satisfies FinalWorkspaceSnapshot;
  const finalSnapshot = {
    ...previewSnapshot,
    status: "final",
    activeTarget: null,
    final: {
      kind: "final",
      frameCount: 9_000,
      width: 1_440,
      height: 2_560,
    },
  } satisfies FinalWorkspaceSnapshot;
  const mediaUrl =
    "static-comic-media://video/dddddddddddddddddddddddddddddddd";
  const client = {
    load: vi.fn().mockResolvedValue({ ok: true, value: failedSnapshot }),
    start: vi.fn().mockResolvedValue({ ok: true, value: finalSnapshot }),
    cancel: vi.fn(),
    loadVideo: vi.fn().mockResolvedValue({ ok: true, value: { mediaUrl } }),
    releaseVideo: vi.fn(),
  } satisfies FinalWorkspaceClient;
  const controller = new FinalWorkspaceController(client);
  await controller.setEpisode("episode_fixture");

  await controller.retry();

  expect(client.start).toHaveBeenCalledWith(failedSnapshot, "final");
  expect(client.releaseVideo).not.toHaveBeenCalledWith(mediaUrl);
  expect(controller.state).toMatchObject({
    operation: null,
    problemCode: null,
    videoKind: "final",
    videoUrl: mediaUrl,
    snapshot: { status: "final" },
  });
});

test("控制器不会从已完成 authority 重复发起同输入渲染", async () => {
  const completedSnapshot = {
    ...previewSnapshot,
    status: "final",
    activeTarget: null,
    retryTarget: null,
    final: {
      kind: "final",
      frameCount: 9_000,
      width: 1_440,
      height: 2_560,
    },
  } satisfies FinalWorkspaceSnapshot;
  const client = {
    load: vi.fn().mockResolvedValue({ ok: true, value: completedSnapshot }),
    start: vi.fn(),
    cancel: vi.fn(),
    loadVideo: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        mediaUrl:
          "static-comic-media://video/22222222222222222222222222222222",
      },
    }),
    releaseVideo: vi.fn(),
  } satisfies FinalWorkspaceClient;
  const controller = new FinalWorkspaceController(client);
  await controller.setEpisode("episode_fixture");

  await controller.generatePreview();
  await controller.renderFinal();

  expect(client.start).not.toHaveBeenCalled();
});

test("字幕安全区只改变本地展示状态且不写入生产边界", async () => {
  const client = {
    load: vi.fn().mockResolvedValue({ ok: true, value: previewSnapshot }),
    start: vi.fn(),
    cancel: vi.fn(),
    loadVideo: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        mediaUrl:
          "static-comic-media://video/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      },
    }),
    releaseVideo: vi.fn(),
  } satisfies FinalWorkspaceClient;
  const controller = new FinalWorkspaceController(client);

  controller.toggleSafeArea();
  await controller.setEpisode("episode_fixture");

  expect(controller.state.safeAreaEnabled).toBe(false);
  expect(client.start).not.toHaveBeenCalled();
  expect(client.cancel).not.toHaveBeenCalled();
});

test("预览授权失败时保留已生成快照而不误报渲染失败", async () => {
  const client = {
    load: vi.fn().mockResolvedValue({ ok: true, value: previewSnapshot }),
    start: vi.fn(),
    cancel: vi.fn(),
    loadVideo: vi.fn().mockRejectedValue(new Error("opaque failure")),
    releaseVideo: vi.fn(),
  } satisfies FinalWorkspaceClient;
  const controller = new FinalWorkspaceController(client);

  await controller.setEpisode("episode_fixture");

  expect(controller.state).toMatchObject({
    snapshot: { status: "preview" },
    videoUrl: null,
    videoKind: null,
    problemCode: "render.video_unavailable",
    loading: false,
  });
});

test("释放视频授权会吞掉 IPC teardown 的异步拒绝", async () => {
  const mediaUrl =
    "static-comic-media://video/55555555555555555555555555555555";
  const client = {
    load: vi.fn().mockResolvedValue({ ok: true, value: previewSnapshot }),
    start: vi.fn(),
    cancel: vi.fn(),
    loadVideo: vi.fn().mockResolvedValue({ ok: true, value: { mediaUrl } }),
    releaseVideo: vi.fn(),
  } satisfies FinalWorkspaceClient;
  const controller = new FinalWorkspaceController(client);
  await controller.setEpisode("episode_fixture");
  const rejectedRelease = Promise.reject(new Error("bridge closed"));
  const catchSpy = vi.spyOn(rejectedRelease, "catch");
  client.releaseVideo.mockReturnValue(rejectedRelease);

  controller.dispose();

  expect(catchSpy).toHaveBeenCalledOnce();
  await rejectedRelease.catch(() => undefined);
});

test("离开成片页释放视频授权，同一控制器重新进入时重新加载", async () => {
  const firstMediaUrl =
    "static-comic-media://video/66666666666666666666666666666666";
  const secondMediaUrl =
    "static-comic-media://video/77777777777777777777777777777777";
  const client = {
    load: vi.fn().mockResolvedValue({ ok: true, value: previewSnapshot }),
    start: vi.fn(),
    cancel: vi.fn(),
    loadVideo: vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: { mediaUrl: firstMediaUrl } })
      .mockResolvedValueOnce({ ok: true, value: { mediaUrl: secondMediaUrl } }),
    releaseVideo: vi.fn(),
  } satisfies FinalWorkspaceClient;

  const controller = new FinalWorkspaceController(client);
  await controller.setEpisode("episode_fixture");
  expect(controller.state.videoUrl).toBe(firstMediaUrl);

  await controller.setEpisode(null);
  expect(client.releaseVideo).toHaveBeenCalledWith(firstMediaUrl);
  expect(controller.state.videoUrl).toBeNull();

  await controller.setEpisode("episode_fixture");
  expect(client.load).toHaveBeenCalledTimes(2);
  expect(client.loadVideo).toHaveBeenCalledTimes(2);
  expect(controller.state.videoUrl).toBe(secondMediaUrl);
});

test("离开成片页后晚到的视频授权会立即释放", async () => {
  const lateMediaUrl =
    "static-comic-media://video/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab";
  let resolveVideo!: (result: {
    ok: true;
    value: { mediaUrl: string };
  }) => void;
  const pendingVideo = new Promise<{
    ok: true;
    value: { mediaUrl: string };
  }>((resolve) => {
    resolveVideo = resolve;
  });
  const client = {
    load: vi.fn().mockResolvedValue({ ok: true, value: previewSnapshot }),
    start: vi.fn(),
    cancel: vi.fn(),
    loadVideo: vi.fn().mockReturnValue(pendingVideo),
    releaseVideo: vi.fn(),
  } satisfies FinalWorkspaceClient;
  const controller = new FinalWorkspaceController(client);

  const pendingLoad = controller.setEpisode("episode_fixture");
  await vi.waitFor(() => {
    expect(client.loadVideo).toHaveBeenCalledOnce();
  });
  await controller.setEpisode(null);
  resolveVideo({ ok: true, value: { mediaUrl: lateMediaUrl } });
  await pendingLoad;

  expect(client.releaseVideo).toHaveBeenCalledWith(lateMediaUrl);
  expect(controller.state).toMatchObject({
    snapshot: null,
    videoUrl: null,
    videoKind: null,
  });
});

test("Desktop 适配层封装渲染权威与不透明视频授权", async () => {
  const rawSnapshot = {
    projectRevision: "a".repeat(64),
    timelineRevision: 7,
    episodeId: "episode_fixture",
    runId: null,
    status: "ready",
    activeTarget: null,
    retryTarget: null,
    completedShotCount: 8,
    totalShotCount: 8,
    finalTimeline: {
      revision: 3,
      durationFrames: 9_000,
      fps: 30,
      width: 1_440,
      height: 2_560,
      subtitleCount: 32,
      shotCount: 8,
    },
    preview: {
      kind: "preview",
      sha256: "b".repeat(64),
      bytes: 1_024,
      frameCount: 9_000,
      fps: 30,
      width: 1_440,
      height: 2_560,
    },
    final: null,
    warning: null,
    problem: null,
  } satisfies EpisodeRenderSnapshot & { retryTarget: null };
  const runningSnapshot = {
    ...rawSnapshot,
    runId: "render_run_fixture",
    status: "running" as const,
    activeTarget: "final" as const,
  };
  const mediaUrl =
    "static-comic-media://video/ffffffffffffffffffffffffffffffff";
  const desktop = {
    getEpisodeRender: vi.fn().mockResolvedValue({
      ok: true,
      value: rawSnapshot,
    }),
    startEpisodeRender: vi.fn().mockResolvedValue({
      ok: true,
      value: runningSnapshot,
    }),
    cancelEpisodeRender: vi.fn(),
    getEpisodeRenderVideo: vi.fn().mockResolvedValue({
      ok: true,
      value: { mediaUrl, mediaType: "video/mp4", byteLength: 1_024 },
    }),
    releaseEpisodeRenderVideo: vi.fn().mockResolvedValue({
      ok: true,
      value: null,
    }),
  } as unknown as StaticComicDesktopApi;
  const client = createDesktopFinalWorkspaceClient(desktop, () => ({
    candidateManifestRevision: 11,
    selectionManifestRevision: 5,
  }));

  const loaded = await client.load("episode_fixture");
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  expect(loaded.value).toMatchObject({
    status: "preview",
    activeTarget: null,
    retryTarget: null,
  });

  await client.start(loaded.value, "final");
  expect(desktop.startEpisodeRender).toHaveBeenCalledWith({
    episodeId: "episode_fixture",
    target: "final",
    expectedProjectRevision: "a".repeat(64),
    expectedTimelineRevision: 7,
    expectedCandidateManifestRevision: 11,
    expectedSelectionManifestRevision: 5,
  });

  await client.loadVideo(loaded.value, "preview");
  expect(desktop.getEpisodeRenderVideo).toHaveBeenCalledWith({
    episodeId: "episode_fixture",
    kind: "preview",
    expectedProjectRevision: "a".repeat(64),
    expectedTimelineRevision: 7,
    expectedSha256: "b".repeat(64),
  });
  await client.releaseVideo(mediaUrl);
  expect(desktop.releaseEpisodeRenderVideo).toHaveBeenCalledWith({ mediaUrl });
});

test("生产事件只刷新当前分集的渲染状态", () => {
  const baseEvent = {
    cursor: 8,
    type: "episode.render.progress",
    projectId: "project_fixture",
    occurredAt: "2026-07-29T00:00:00.000Z",
  };

  expect(
    shouldRefreshFinalWorkspaceForProductionEvent(
      { ...baseEvent, episodeId: "episode_fixture" },
      "episode_fixture",
    ),
  ).toBe(true);
  expect(
    shouldRefreshFinalWorkspaceForProductionEvent(
      { ...baseEvent, episodeId: "episode_other" },
      "episode_fixture",
    ),
  ).toBe(false);
  expect(
    shouldRefreshFinalWorkspaceForProductionEvent(
      baseEvent,
      "episode_fixture",
    ),
  ).toBe(true);
  expect(
    shouldRefreshFinalWorkspaceForProductionEvent(
      { ...baseEvent, type: "episode.images.completed" },
      "episode_fixture",
    ),
  ).toBe(false);
});

test("高频生产刷新只保留一次在途读取与一次尾随读取", async () => {
  const pendingLoads: Array<
    (result: { ok: true; value: FinalWorkspaceSnapshot }) => void
  > = [];
  const client = {
    load: vi.fn().mockImplementation(
      () =>
        new Promise<{ ok: true; value: FinalWorkspaceSnapshot }>((resolve) => {
          pendingLoads.push(resolve);
        }),
    ),
    start: vi.fn(),
    cancel: vi.fn(),
    loadVideo: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        mediaUrl:
          "static-comic-media://video/11111111111111111111111111111111",
      },
    }),
    releaseVideo: vi.fn(),
  } satisfies FinalWorkspaceClient;
  const controller = new FinalWorkspaceController(client);

  const initialLoad = controller.setEpisode("episode_fixture");
  expect(client.load).toHaveBeenCalledOnce();
  pendingLoads.shift()?.({ ok: true, value: previewSnapshot });
  await initialLoad;

  const refreshes = Array.from({ length: 64 }, () => controller.reload());
  expect(client.load).toHaveBeenCalledTimes(2);

  pendingLoads.shift()?.({ ok: true, value: previewSnapshot });
  await vi.waitFor(() => expect(client.load).toHaveBeenCalledTimes(3));
  pendingLoads.shift()?.({ ok: true, value: previewSnapshot });
  await Promise.all(refreshes);

  expect(client.load).toHaveBeenCalledTimes(3);
});

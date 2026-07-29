import { afterEach, expect, test, vi } from "vitest";

import {
  ProductionProblem,
  type ProductionEngine,
} from "../../src/engine/production-engine";
import { registerProjectIpc } from "../../src/main/project-ipc";
import { desktopChannels } from "../../src/shared/desktop-api";
import { maximumReadableProjectSources } from "../../src/shared/project-limits";

const electronBoundary = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  showOpenDialog: vi.fn(),
  trusted: true,
}));

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [],
    getFocusedWindow: () => null,
  },
  dialog: { showOpenDialog: electronBoundary.showOpenDialog },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      electronBoundary.handlers.set(channel, handler);
    }),
  },
}));

vi.mock("../../src/main/trusted-ipc", () => ({
  isTrustedMainFrame: () => electronBoundary.trusted,
}));

afterEach(() => {
  electronBoundary.handlers.clear();
  electronBoundary.showOpenDialog.mockReset();
  electronBoundary.trusted = true;
});

test("Episode Timeline IPC exposes safe review queries, generation, and subtitle text and timing saving", async () => {
  const index = projectEpisodeIndex();
  const review = episodeTimelineReview();
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const inspect = vi.fn(async (query: { type: string }) =>
    query.type === "project.episode_index" ? index : review,
  );
  registerProjectIpc(engineWith({ execute, inspect }));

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

  await expect(handler(desktopChannels.projectEpisodeIndex)({})).resolves.toEqual({
    ok: true,
    value: index,
  });
  await expect(
    handler(desktopChannels.episodeTimelineReview)({}, reviewRequest),
  ).resolves.toEqual({ ok: true, value: review });
  await expect(
    handler(desktopChannels.sourceEpisodeTimelinesRun)({}, runRequest),
  ).resolves.toEqual({ ok: true, value: index });
  await expect(
    handler(desktopChannels.episodeSubtitleSave)({}, subtitleRequest),
  ).resolves.toEqual({ ok: true, value: review });

  expect(execute.mock.calls.map(([command]) => command)).toEqual([
    {
      type: "production.run",
      commandId: expect.stringMatching(/^command_/u),
      input: {
        target: { kind: "episode_timelines", sourceId: "source_fixture" },
        expectedProjectRevision: "a".repeat(64),
        expectedSourceSha256: "b".repeat(64),
      },
    },
    {
      type: "episode.subtitle.save",
      commandId: expect.stringMatching(/^command_/u),
      input: subtitleRequest,
    },
  ]);
  expect(inspect.mock.calls.map(([query]) => query)).toEqual([
    { type: "project.episode_index" },
    { type: "episode.timeline_review", input: reviewRequest },
    { type: "project.episode_index" },
    { type: "episode.timeline_review", input: reviewRequest },
  ]);
  expect(JSON.stringify([index, review])).not.toMatch(
    /(?:packagePath|relativePath|audio\.path|failureMessage|\/private\/)/u,
  );
});

test("Episode Timeline IPC projects only review fields even if the Engine includes paths or diagnostic text", async () => {
  const safeIndex = projectEpisodeIndex();
  const safeReview = episodeTimelineReview();
  const unsafeIndex = {
    ...safeIndex,
    packagePath: "/private/project.staticcomic",
    sources: safeIndex.sources.map((source) => ({
      ...source,
      relativePath: "sources/private.txt",
      episodes: source.episodes.map((episode) => ({
        ...episode,
        relativePath: "episodes/private/episode.json",
      })),
    })),
  };
  const unsafeReview = {
    ...safeReview,
    narrationMaster: { audio: { path: "sources/narration/private.mp3" } },
    issues: ["/subtitleEvents/0:text"],
    episode: {
      ...safeReview.episode,
      relativePath: "episodes/private/episode.json",
    },
    subtitles: safeReview.subtitles.map((subtitle) => ({
      ...subtitle,
      failureMessage: "failed at /private/project.staticcomic",
    })),
  };
  const inspect = vi.fn(async (query: { type: string }) =>
    query.type === "project.episode_index" ? unsafeIndex : unsafeReview,
  );
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect }));

  await expect(handler(desktopChannels.projectEpisodeIndex)({})).resolves.toEqual({
    ok: true,
    value: safeIndex,
  });
  await expect(
    handler(desktopChannels.episodeTimelineReview)({}, {
      episodeId: "episode_fixture_001",
    }),
  ).resolves.toEqual({ ok: true, value: safeReview });
});

test("Episode Timeline IPC projects every source from a maximum-size historical Project", async () => {
  const historicalIndex = {
    projectRevision: "c".repeat(64),
    sources: Array.from({ length: maximumReadableProjectSources }, (_, index) => ({
      sourceId: `source_historical_${String(index + 1).padStart(5, "0")}`,
      sourceLabel: `${index + 1}.txt`,
      status: "not_ready" as const,
      problem: null,
      episodes: [],
    })),
  };
  const inspect = vi.fn().mockResolvedValue(historicalIndex);
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect }));

  await expect(handler(desktopChannels.projectEpisodeIndex)({})).resolves.toEqual({
    ok: true,
    value: historicalIndex,
  });
});

test("Episode Timeline IPC rejects untrusted or malformed requests before they reach the Engine", async () => {
  const execute = vi.fn();
  const inspect = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect }));

  electronBoundary.trusted = false;
  await expect(handler(desktopChannels.projectEpisodeIndex)({})).resolves.toEqual(
    rejectedRequest(),
  );
  electronBoundary.trusted = true;

  const malformedRequests = [
    [
      desktopChannels.projectEpisodeIndex,
      { packagePath: "/must/not/cross/ipc" },
    ],
    [
      desktopChannels.episodeTimelineReview,
      { episodeId: "../episode_fixture_001" },
    ],
    [
      desktopChannels.sourceEpisodeTimelinesRun,
      {
        sourceId: "source_fixture",
        expectedProjectRevision: "a".repeat(64),
        expectedSourceSha256: "b".repeat(64),
        sourcePath: "/must/not/cross/ipc",
      },
    ],
    [
      desktopChannels.episodeSubtitleSave,
      {
        episodeId: "episode_fixture_001",
        subtitleId: "subtitle_1_1",
        displayText: "\u0000",
        startFrame: 0,
        endFrame: 90,
        expectedProjectRevision: "c".repeat(64),
        expectedTimelineRevision: 0,
      },
    ],
    [
      desktopChannels.episodeSubtitleSave,
      {
        episodeId: "episode_fixture_001",
        subtitleId: "subtitle_1_1",
        displayText: "第一行\n\n第二行",
        startFrame: 0,
        endFrame: 90,
        expectedProjectRevision: "c".repeat(64),
        expectedTimelineRevision: 1,
      },
    ],
  ] as const;
  for (const [channel, request] of malformedRequests) {
    await expect(handler(channel)({}, request)).resolves.toEqual(
      rejectedRequest(),
    );
  }

  expect(execute).not.toHaveBeenCalled();
  expect(inspect).not.toHaveBeenCalled();
});

test("Episode Timeline IPC maps Engine failures to stable codes without raw paths or exception text", async () => {
  const execute = vi.fn().mockRejectedValue(
    new ProductionProblem(
      "episode_timeline.alignment_invalid",
      "alignment failed at /private/project.staticcomic/timeline.json",
      { retryable: true },
    ),
  );
  const inspect = vi
    .fn()
    .mockRejectedValue(
      new Error("read failed at /private/project.staticcomic/episode.json"),
    );
  registerProjectIpc(engineWith({ execute, inspect }));

  const indexResult = await handler(desktopChannels.projectEpisodeIndex)({});
  const runResult = await handler(desktopChannels.sourceEpisodeTimelinesRun)({}, {
    sourceId: "source_fixture",
    expectedProjectRevision: "a".repeat(64),
    expectedSourceSha256: "b".repeat(64),
  });

  expect(indexResult).toEqual({
    ok: false,
    problem: { code: "episode_timeline.index_failed" },
  });
  expect(runResult).toEqual({
    ok: false,
    problem: {
      code: "episode_timeline.alignment_invalid",
      retryable: true,
    },
  });
  expect(JSON.stringify([indexResult, runResult])).not.toMatch(
    /(?:\/private\/|timeline\.json|episode\.json|alignment failed|read failed)/u,
  );
});

test("Episode Timeline IPC fails closed when a source label is path-shaped", async () => {
  const unsafeIndex = projectEpisodeIndex();
  unsafeIndex.sources[0]!.sourceLabel =
    "/private/project.staticcomic/sources/first.txt";
  const inspect = vi.fn().mockResolvedValue(unsafeIndex);
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect }));

  const result = await handler(desktopChannels.projectEpisodeIndex)({});

  expect(result).toEqual({
    ok: false,
    problem: { code: "episode_timeline.index_failed" },
  });
  expect(JSON.stringify(result)).not.toContain("/private/");
});

function handler(channel: string): (...args: unknown[]) => unknown {
  const registered = electronBoundary.handlers.get(channel);
  expect(registered, channel).toBeDefined();
  return registered!;
}

function rejectedRequest() {
  return {
    ok: false,
    problem: { code: "desktop.request_rejected" },
  } as const;
}

function engineWith(overrides: {
  execute: ReturnType<typeof vi.fn>;
  inspect: ReturnType<typeof vi.fn>;
}): ProductionEngine & { retryRecovery(): Promise<null> } {
  return {
    ...overrides,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
}

function projectEpisodeIndex() {
  return {
    projectRevision: "c".repeat(64),
    sources: [
      {
        sourceId: "source_fixture",
        sourceLabel: "第一卷.txt",
        status: "ready",
        problem: null,
        episodes: [episodeIndexItem()],
      },
    ],
  };
}

function episodeIndexItem() {
  return {
    id: "episode_fixture_001",
    sourceId: "source_fixture",
    ordinal: 1,
    status: "draft",
    timelineRevision: 3,
    actualDurationFrames: 9_360,
    manualPaddingFrames: 0,
    sourceStartFrame: 0,
    sourceEndFrame: 9_360,
  };
}

function episodeTimelineReview() {
  return {
    projectRevision: "c".repeat(64),
    timelineRevision: 3,
    narrationMasterSha256: "d".repeat(64),
    fps: 30,
    problem: null,
    episode: {
      id: "episode_fixture_001",
      sourceId: "source_fixture",
      sourceLabel: "第一卷.txt",
      ordinal: 1,
      status: "draft",
      actualDurationFrames: 9_360,
      manualPaddingFrames: 0,
      sourceStartFrame: 0,
      sourceEndFrame: 9_360,
    },
    boundaries: [
      { id: "boundary_001", frame: 9_360, storyCompleteness: 0.86 },
    ],
    narrationSegments: [
      {
        id: "narration_segment_1_1",
        spokenText: "这是旁白。",
        startFrame: 0,
        endFrame: 90,
      },
    ],
    subtitles: [
      {
        id: "subtitle_1_1",
        displayText: "这是字幕。",
        spokenText: "这是旁白。",
        startFrame: 0,
        endFrame: 90,
        edited: true,
        timingEdited: false,
      },
    ],
  };
}

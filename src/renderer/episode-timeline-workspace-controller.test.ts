import { expect, test, vi } from "vitest";

import type {
  EpisodeTimelineReviewSnapshot,
  ProjectEpisodeIndexSnapshot,
} from "../shared/episode-timeline-api";
import type { StaticComicDesktopApi } from "../shared/desktop-api";
import {
  episodeTimelineIndexAfterSubtitleSave,
  episodeTimelineReviewAfterSubtitleSave,
  retainEpisodeReviewWhileRefreshing,
  clearEpisodeSubtitleDraft,
  episodeSubtitleDraftFor,
  runEpisodeTimelineCompilation,
  saveEpisodeSubtitle,
  updateEpisodeSubtitleDraft,
  validateEpisodeSubtitleDraft,
} from "./episode-timeline-workspace-controller";

const projectRevision = "a".repeat(64);
const sourceSha256 = "b".repeat(64);

test("同一分集刷新期间保留旧 review，切换分集时才清空", () => {
  const review = reviewFixture({
    episodeId: "episode_refresh",
    subtitleId: "subtitle_refresh",
    displayText: "刷新中的字幕",
  });

  expect(retainEpisodeReviewWhileRefreshing(
    review,
    "episode_refresh",
  )).toBe(review);
  expect(retainEpisodeReviewWhileRefreshing(
    review,
    "episode_next",
  )).toBeNull();
});

test("generation is anchored to the current project revision and Source hash", async () => {
  const value: ProjectEpisodeIndexSnapshot = {
    projectRevision: "c".repeat(64),
    sources: [],
  };
  const runEpisodeTimelines = vi.fn().mockResolvedValue({ ok: true, value });
  const boundary = { runEpisodeTimelines } as Pick<
    StaticComicDesktopApi,
    "runEpisodeTimelines"
  >;

  await expect(
    runEpisodeTimelineCompilation(boundary, {
      sourceId: "source_fixture",
      sourceSha256,
      projectRevision,
    }),
  ).resolves.toEqual({ ok: true, value });
  expect(runEpisodeTimelines).toHaveBeenCalledWith({
    sourceId: "source_fixture",
    expectedProjectRevision: projectRevision,
    expectedSourceSha256: sourceSha256,
  });
});

test("one subtitle save submits display text and both frame boundaries atomically", async () => {
  const review = reviewFixture({
    episodeId: "episode_atomic",
    subtitleId: "subtitle_atomic",
    displayText: "已保存字幕",
  });
  const value = { ...review, timelineRevision: 2 };
  const saveEpisodeSubtitleBoundary = vi
    .fn()
    .mockResolvedValue({ ok: true, value });

  await expect(
    saveEpisodeSubtitle(
      { saveEpisodeSubtitle: saveEpisodeSubtitleBoundary },
      review,
      "subtitle_atomic",
      {
        displayText: "  同时保存文字与边界  ",
        startFrame: 15,
        endFrame: 75,
      },
    ),
  ).resolves.toEqual({ ok: true, value });
  expect(saveEpisodeSubtitleBoundary).toHaveBeenCalledWith({
    episodeId: "episode_atomic",
    subtitleId: "subtitle_atomic",
    displayText: "  同时保存文字与边界  ",
    startFrame: 15,
    endFrame: 75,
    expectedProjectRevision: projectRevision,
    expectedTimelineRevision: 1,
  });
  expect(saveEpisodeSubtitleBoundary.mock.calls[0]![0]).not.toHaveProperty(
    "spokenText",
  );
});

test("subtitle frame drafts reject unsafe values, Episode overflow and adjacent overlap", () => {
  const review = reviewFixture({
    episodeId: "episode_validation",
    subtitleId: "subtitle_current",
    displayText: "当前字幕",
  });
  review.subtitles = [
    {
      ...review.subtitles[0]!,
      id: "subtitle_previous",
      startFrame: 0,
      endFrame: 100,
    },
    {
      ...review.subtitles[0]!,
      id: "subtitle_current",
      startFrame: 100,
      endFrame: 200,
    },
    {
      ...review.subtitles[0]!,
      id: "subtitle_next",
      startFrame: 200,
      endFrame: 300,
    },
  ];
  const draft = {
    displayText: "修改后字幕",
    startFrame: "100",
    endFrame: "200",
  };

  expect(
    validateEpisodeSubtitleDraft(review, "subtitle_current", draft),
  ).toEqual({
    ok: true,
    value: {
      displayText: "修改后字幕",
      startFrame: 100,
      endFrame: 200,
    },
  });
  expect(
    validateEpisodeSubtitleDraft(review, "subtitle_current", {
      ...draft,
      startFrame: "1.5",
    }),
  ).toEqual({ ok: false, problem: "integer" });
  expect(
    validateEpisodeSubtitleDraft(review, "subtitle_current", {
      ...draft,
      endFrame: "9007199254740992",
    }),
  ).toEqual({ ok: false, problem: "integer" });
  expect(
    validateEpisodeSubtitleDraft(review, "subtitle_current", {
      ...draft,
      startFrame: "-1",
    }),
  ).toEqual({ ok: false, problem: "range" });
  expect(
    validateEpisodeSubtitleDraft(review, "subtitle_current", {
      ...draft,
      startFrame: "200",
    }),
  ).toEqual({ ok: false, problem: "range" });
  expect(
    validateEpisodeSubtitleDraft(review, "subtitle_current", {
      ...draft,
      endFrame: "9001",
    }),
  ).toEqual({ ok: false, problem: "duration" });
  expect(
    validateEpisodeSubtitleDraft(review, "subtitle_current", {
      ...draft,
      startFrame: "99",
    }),
  ).toEqual({ ok: false, problem: "overlap" });
  expect(
    validateEpisodeSubtitleDraft(review, "subtitle_current", {
      ...draft,
      endFrame: "201",
    }),
  ).toEqual({ ok: false, problem: "overlap" });
  expect(
    validateEpisodeSubtitleDraft(review, "subtitle_current", {
      ...draft,
      displayText: "第一行\n\n第二行",
    }),
  ).toEqual({ ok: false, problem: "format" });
  expect(
    validateEpisodeSubtitleDraft(review, "subtitle_current", {
      ...draft,
      displayText: "第一行\r\n第二行",
    }),
  ).toMatchObject({
    ok: true,
    value: { displayText: "第一行\n第二行" },
  });
});

test("controller-owned drafts survive subtitle and Episode switches until that exact subtitle is saved", () => {
  const episodeA = reviewFixture({
    episodeId: "episode_a",
    subtitleId: "subtitle_shared",
    displayText: "A 已保存",
  });
  const episodeB = reviewFixture({
    episodeId: "episode_b",
    subtitleId: "subtitle_shared",
    displayText: "B 已保存",
  });
  let drafts = {};

  drafts = updateEpisodeSubtitleDraft(
    drafts,
    episodeA,
    "subtitle_shared",
    {
      displayText: "A 未保存草稿",
      startFrame: "12",
      endFrame: "48",
    },
  );

  expect(
    episodeSubtitleDraftFor(drafts, episodeB, "subtitle_shared"),
  ).toEqual({
    displayText: "B 已保存",
    startFrame: "0",
    endFrame: "30",
  });
  expect(
    episodeSubtitleDraftFor(drafts, episodeA, "subtitle_shared"),
  ).toEqual({
    displayText: "A 未保存草稿",
    startFrame: "12",
    endFrame: "48",
  });

  drafts = clearEpisodeSubtitleDraft(
    drafts,
    episodeA.narrationMasterSha256,
    "episode_a",
    "subtitle_shared",
  );
  const savedEpisodeA = reviewFixture({
    episodeId: "episode_a",
    subtitleId: "subtitle_shared",
    displayText: "A 未保存草稿",
  });
  expect(
    episodeSubtitleDraftFor(drafts, savedEpisodeA, "subtitle_shared"),
  ).toEqual({
    displayText: "A 未保存草稿",
    startFrame: "0",
    endFrame: "30",
  });
});

test("subtitle drafts stay within one Narration Master lineage", () => {
  const firstMaster = reviewFixture({
    episodeId: "episode_stable",
    subtitleId: "subtitle_stable",
    displayText: "第一版母版字幕",
    narrationMasterSha256: "1".repeat(64),
  });
  const sameMasterNewRevision = {
    ...firstMaster,
    projectRevision: "b".repeat(64),
    timelineRevision: 2,
  };
  const nextMaster = reviewFixture({
    episodeId: "episode_stable",
    subtitleId: "subtitle_stable",
    displayText: "第二版母版字幕",
    narrationMasterSha256: "2".repeat(64),
  });
  const drafts = updateEpisodeSubtitleDraft(
    {},
    firstMaster,
    "subtitle_stable",
    {
      displayText: "第一版未保存草稿",
      startFrame: "3",
      endFrame: "27",
    },
  );

  expect(
    episodeSubtitleDraftFor(drafts, sameMasterNewRevision, "subtitle_stable"),
  ).toMatchObject({ displayText: "第一版未保存草稿" });
  expect(
    episodeSubtitleDraftFor(drafts, nextMaster, "subtitle_stable"),
  ).toEqual({
    displayText: "第二版母版字幕",
    startFrame: "0",
    endFrame: "30",
  });
});

test("a late save for Episode A cannot replace the visible review after switching to Episode B", () => {
  const reviewA = reviewFixture({
    episodeId: "episode_a",
    subtitleId: "subtitle_a",
    displayText: "A 保存后",
  });
  const reviewB = reviewFixture({
    episodeId: "episode_b",
    subtitleId: "subtitle_b",
    displayText: "B 当前内容",
  });
  const started = {
    sourceId: reviewA.episode.sourceId,
    episodeId: reviewA.episode.id,
    subtitleId: "subtitle_a",
    projectRevision: reviewA.projectRevision,
    timelineRevision: reviewA.timelineRevision,
  };
  const current = {
    sourceId: reviewB.episode.sourceId,
    episodeId: reviewB.episode.id,
    subtitleId: "subtitle_b",
    projectRevision: reviewB.projectRevision,
    timelineRevision: reviewB.timelineRevision,
  };

  expect(
    episodeTimelineReviewAfterSubtitleSave(
      reviewB,
      reviewA,
      started,
      current,
    ),
  ).toBe(reviewB);
  expect(
    episodeTimelineReviewAfterSubtitleSave(reviewB, reviewA, started, {
      ...started,
      sourceId: "source_other",
    }),
  ).toBe(reviewB);
  expect(
    episodeTimelineReviewAfterSubtitleSave(reviewB, reviewA, started, {
      ...started,
      episodeId: "episode_other",
    }),
  ).toBe(reviewB);
  expect(
    episodeTimelineReviewAfterSubtitleSave(reviewB, reviewA, started, {
      ...started,
      timelineRevision: started.timelineRevision + 1,
    }),
  ).toBe(reviewB);
  expect(
    episodeTimelineReviewAfterSubtitleSave(
      reviewA,
      reviewA,
      started,
      started,
    ),
  ).toBe(reviewA);
});

test("a late subtitle save cannot roll a newer Episode index revision backward", () => {
  const savedReview = reviewFixture({
    episodeId: "episode_a",
    subtitleId: "subtitle_a",
    displayText: "A 保存后",
  });
  savedReview.projectRevision = "c".repeat(64);
  savedReview.timelineRevision = 2;
  const started = {
    sourceId: savedReview.episode.sourceId,
    episodeId: savedReview.episode.id,
    subtitleId: "subtitle_a",
    projectRevision,
    timelineRevision: 1,
  };
  const currentIndex: ProjectEpisodeIndexSnapshot = {
    projectRevision: "e".repeat(64),
    sources: [
      {
        sourceId: savedReview.episode.sourceId,
        sourceLabel: "A.txt",
        status: "ready",
        problem: null,
        episodes: [
          {
            id: savedReview.episode.id,
            sourceId: savedReview.episode.sourceId,
            ordinal: 1,
            status: "ready",
            actualDurationFrames: 9_000,
            manualPaddingFrames: 0,
            sourceStartFrame: 0,
            sourceEndFrame: 9_000,
            timelineRevision: 3,
          },
        ],
      },
    ],
  };

  expect(
    episodeTimelineIndexAfterSubtitleSave(
      currentIndex,
      savedReview,
      started,
      started,
    ),
  ).toBe(currentIndex);
  expect(
    episodeTimelineIndexAfterSubtitleSave(
      { ...currentIndex, projectRevision },
      savedReview,
      started,
      started,
    ),
  ).toMatchObject({
    projectRevision: savedReview.projectRevision,
    sources: [
      {
        episodes: [
          {
            id: savedReview.episode.id,
            timelineRevision: savedReview.timelineRevision,
          },
        ],
      },
    ],
  });
});

function reviewFixture(input: {
  episodeId: string;
  subtitleId: string;
  displayText: string;
  narrationMasterSha256?: string;
}): EpisodeTimelineReviewSnapshot {
  return {
    projectRevision,
    timelineRevision: 1,
    narrationMasterSha256: input.narrationMasterSha256 ?? "d".repeat(64),
    fps: 30,
    episode: {
      id: input.episodeId,
      sourceId: `source_${input.episodeId}`,
      sourceLabel: `${input.episodeId}.txt`,
      ordinal: 1,
      status: "ready",
      actualDurationFrames: 9_000,
      manualPaddingFrames: 0,
      sourceStartFrame: 0,
      sourceEndFrame: 9_000,
    },
    boundaries: [],
    narrationSegments: [],
    subtitles: [
      {
        id: input.subtitleId,
        displayText: input.displayText,
        spokenText: "旁白原文",
        startFrame: 0,
        endFrame: 30,
        edited: input.displayText.includes("草稿"),
        timingEdited: false,
      },
    ],
    problem: null,
  };
}

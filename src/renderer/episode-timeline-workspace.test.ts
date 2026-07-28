import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import type {
  EpisodeTimelineReviewSnapshot,
  ProjectEpisodeIndexSnapshot,
} from "../shared/episode-timeline-api";
import {
  EpisodeSubtitleInspector,
  EpisodeTimelineWorkspace,
  formatTimelineDuration,
} from "./episode-timeline-workspace";

const index: ProjectEpisodeIndexSnapshot = {
  projectRevision: "a".repeat(64),
  sources: [
    {
      sourceId: "source_fixture",
      sourceLabel: "凡人第一回.txt",
      status: "ready",
      problem: null,
      episodes: [
        {
          id: "episode_fixture_001",
          sourceId: "source_fixture",
          ordinal: 1,
          status: "needs_attention",
          actualDurationFrames: 9_300,
          manualPaddingFrames: 381,
          sourceStartFrame: 0,
          sourceEndFrame: 9_300,
          timelineRevision: 3,
        },
      ],
    },
  ],
};

const review: EpisodeTimelineReviewSnapshot = {
  projectRevision: "a".repeat(64),
  timelineRevision: 3,
  narrationMasterSha256: "d".repeat(64),
  fps: 30,
  episode: {
    id: "episode_fixture_001",
    sourceId: "source_fixture",
    sourceLabel: "凡人第一回.txt",
    ordinal: 1,
    status: "needs_attention",
    actualDurationFrames: 9_300,
    manualPaddingFrames: 381,
    sourceStartFrame: 0,
    sourceEndFrame: 9_300,
  },
  boundaries: [
    {
      id: "boundary_hook",
      frame: 9_300,
      storyCompleteness: 0.86,
    },
  ],
  narrationSegments: [
    {
      id: "narration_1",
      spokenText: "寒风掠过山口。",
      startFrame: 0,
      endFrame: 90,
    },
  ],
  subtitles: [
    {
      id: "subtitle_1",
      displayText: "寒风，掠过山口。",
      spokenText: "寒风掠过山口。",
      startFrame: 0,
      endFrame: 90,
      edited: true,
      timingEdited: true,
    },
  ],
  problem: null,
};

const workspaceDefaults = {
  sourceOptions: [{ id: "source_fixture", label: "凡人第一回.txt" }],
  selectedSourceId: "source_fixture",
  index,
  review,
  selectedEpisodeId: "episode_fixture_001",
  selectedSubtitleId: "subtitle_1",
  loading: false,
  running: false,
  reviewLoading: false,
  saving: false,
  problemCode: null,
  problemContext: null,
  onSelectSource: vi.fn(),
  onSelectEpisode: vi.fn(),
  onSelectSubtitle: vi.fn(),
  onGenerate: vi.fn(),
  onReload: vi.fn(),
} as const;

test("the Episode workspace shows real audio boundaries, durations, subtitle blocks and Manual Padding Gap", () => {
  const markup = renderToStaticMarkup(
    createElement(EpisodeTimelineWorkspace, workspaceDefaults),
  );

  expect(markup).toContain('aria-label="分集与字幕工作区"');
  expect(markup).toContain("凡人第一回.txt");
  expect(markup).toContain("第 01 集");
  expect(markup).toContain("5 分 10 秒");
  expect(markup).toContain("真实边界");
  expect(markup).toContain("05:10.000");
  expect(markup).toContain("完整度 86%");
  expect(markup).toContain("需人工补足 12.7 秒");
  expect(markup).toContain("寒风，掠过山口。");
  expect(markup).toContain("已修改显示文字");
  expect(markup).toContain("已修改时间边界");
  expect(markup).toContain("时间线修订 3");
  expect(markup).toContain("凡人第一回.txt · 已就绪");
  expect(markup).toContain("30 FPS 制作时间线");
  expect(markup).not.toContain("时间权威");
  expect(markup).toContain("更新分集");
});

test("an empty Source explains the next action without exposing technical errors", () => {
  const markup = renderToStaticMarkup(
    createElement(EpisodeTimelineWorkspace, {
      ...workspaceDefaults,
      index: {
        projectRevision: index.projectRevision,
        sources: [
          {
            ...index.sources[0]!,
            status: "not_ready",
            episodes: [],
          },
        ],
      },
      review: null,
      selectedEpisodeId: null,
      selectedSubtitleId: null,
    }),
  );

  expect(markup).toContain("还没有分集");
  expect(markup).toContain("生成分集");
  expect(markup).toContain("等待锁定旁白");
  expect(markup).toContain("旁白母版");
  expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>生成分集<\/button>/u);
  expect(markup).not.toContain("episode_timeline");
});

test("the first Episode index failure offers reload instead of claiming generation failed", () => {
  const markup = renderToStaticMarkup(
    createElement(EpisodeTimelineWorkspace, {
      ...workspaceDefaults,
      index: null,
      review: null,
      selectedEpisodeId: null,
      selectedSubtitleId: null,
      problemCode: "episode_timeline.index_failed",
      problemContext: "load",
    }),
  );

  expect(markup).toContain("无法读取分集");
  expect(markup).toContain("重新载入");
  expect(markup).not.toContain("无法生成分集");
  expect(markup).not.toContain(">生成分集<");
  expect(markup).not.toContain("episode_timeline.index_failed");
});

test("a failed update keeps the previous readable Timeline and offers one retry", () => {
  const markup = renderToStaticMarkup(
    createElement(EpisodeTimelineWorkspace, {
      ...workspaceDefaults,
      problemCode: "episode_timeline.compile_failed",
      problemContext: "generate",
    }),
  );

  expect(markup).toContain("无法生成分集");
  expect(markup).toContain("寒风，掠过山口。");
  expect(markup).toContain("再试一次");
  expect(markup).not.toContain("episode_timeline.compile_failed");
});

test("a stale alignment keeps readable Episodes and routes recovery through regeneration", () => {
  const staleIndex = structuredClone(index);
  staleIndex.sources[0]!.status = "stale";
  staleIndex.sources[0]!.problem = {
    code: "episode_timeline.alignment_invalid",
    retryable: true,
  };
  const markup = renderToStaticMarkup(
    createElement(EpisodeTimelineWorkspace, {
      ...workspaceDefaults,
      index: staleIndex,
    }),
  );

  expect(markup).toContain("无法生成分集");
  expect(markup).toContain("再试一次");
  expect(markup).toContain("寒风，掠过山口。");
  expect(markup).not.toContain("重新载入");
});

test("saving a subtitle visibly locks Source, Episode and subtitle switches", () => {
  const markup = renderToStaticMarkup(
    createElement(EpisodeTimelineWorkspace, {
      ...workspaceDefaults,
      saving: true,
    }),
  );

  expect(markup).toMatch(/<select disabled=""/u);
  expect(markup).toMatch(
    /aria-label="打开第 1 集" disabled=""/u,
  );
  expect(markup).toMatch(
    /aria-label="打开字幕 1" disabled=""/u,
  );
});

test("the inspector separates editable display text from read-only spoken narration", () => {
  const markup = renderToStaticMarkup(
    createElement(EpisodeSubtitleInspector, {
      review,
      selectedSubtitleId: "subtitle_1",
      draft: {
        displayText: "寒风，掠过山口。",
        startFrame: "0",
        endFrame: "90",
      },
      editable: true,
      saving: false,
      problemCode: null,
      draftProblem: null,
      onChangeDraft: vi.fn(),
      onSave: vi.fn(),
      onEditSpokenText: vi.fn(),
    }),
  );

  expect(markup).toContain("字幕显示文字");
  expect(markup).toContain('name="subtitle-display-text"');
  expect(markup).toContain("旁白原文");
  expect(markup).toContain("寒风掠过山口。");
  expect(markup).toContain("保存后会更新时间线与 SRT 字幕，不会使旁白失效。");
  expect(markup).toContain("旁白原文由已锁定的旁白母版决定。");
  expect(markup).toContain("修改旁白");
  expect(markup).not.toContain("relativePath");
});

test("the inspector restores the controller-owned draft after leaving and reopening Episodes", () => {
  const markup = renderToStaticMarkup(
    createElement(EpisodeSubtitleInspector, {
      review,
      selectedSubtitleId: "subtitle_1",
      draft: {
        displayText: "跨视图保留的未保存字幕",
        startFrame: "12",
        endFrame: "84",
      },
      editable: true,
      saving: false,
      problemCode: null,
      draftProblem: null,
      onChangeDraft: vi.fn(),
      onSave: vi.fn(),
      onEditSpokenText: vi.fn(),
    }),
  );

  expect(markup).toContain("跨视图保留的未保存字幕");
  expect(markup).not.toContain('value="寒风，掠过山口。"');
});

test("the inspector edits frame boundaries and mirrors each value as a 30 FPS timecode", () => {
  const markup = renderToStaticMarkup(
    createElement(EpisodeSubtitleInspector, {
      review,
      selectedSubtitleId: "subtitle_1",
      draft: {
        displayText: "寒风，掠过山口。",
        startFrame: "15",
        endFrame: "75",
      },
      editable: true,
      saving: false,
      problemCode: null,
      draftProblem: null,
      onChangeDraft: vi.fn(),
      onSave: vi.fn(),
      onEditSpokenText: vi.fn(),
    }),
  );

  expect(markup).toContain("开始位置");
  expect(markup).toContain("结束位置");
  expect(markup).toContain('name="subtitle-start-frame"');
  expect(markup).toContain('value="15"');
  expect(markup).toContain('name="subtitle-end-frame"');
  expect(markup).toContain('value="75"');
  expect(markup).toContain("00:00.500");
  expect(markup).toContain("00:02.500");
});

test("an overlapping frame draft is explained in Chinese without technical output", () => {
  const markup = renderToStaticMarkup(
    createElement(EpisodeSubtitleInspector, {
      review,
      selectedSubtitleId: "subtitle_1",
      draft: {
        displayText: "寒风，掠过山口。",
        startFrame: "15",
        endFrame: "75",
      },
      editable: true,
      saving: false,
      problemCode: null,
      draftProblem: "overlap",
      onChangeDraft: vi.fn(),
      onSave: vi.fn(),
      onEditSpokenText: vi.fn(),
    }),
  );

  expect(markup).toContain("字幕时间不能与相邻字幕重叠。");
  expect(markup).not.toContain("overlap");
});

test("a stale Episode stays readable but blocks edits until its Timeline is updated", () => {
  const markup = renderToStaticMarkup(
    createElement(EpisodeSubtitleInspector, {
      review,
      selectedSubtitleId: "subtitle_1",
      draft: {
        displayText: "不应写入旧时间线",
        startFrame: "0",
        endFrame: "90",
      },
      editable: false,
      saving: false,
      problemCode: null,
      draftProblem: null,
      onChangeDraft: vi.fn(),
      onSave: vi.fn(),
      onEditSpokenText: vi.fn(),
    }),
  );

  expect(markup).toContain("旁白已更新。请先更新分集，再修改字幕。");
  expect(markup).toMatch(/name="subtitle-display-text"[^>]*disabled=""/u);
  expect(markup).toMatch(/>保存字幕<\/button>/u);
  expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>保存字幕<\/button>/u);
});

test("frame-derived durations stay deterministic at 30 fps", () => {
  expect(formatTimelineDuration(9_300)).toBe("5 分 10 秒");
  expect(formatTimelineDuration(381)).toBe("12.7 秒");
  expect(formatTimelineDuration(1)).toBe("0.1 秒");
});

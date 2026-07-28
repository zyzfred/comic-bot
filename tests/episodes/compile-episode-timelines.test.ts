import { describe, expect, test } from "vitest";

import { compileEpisodeTimelines } from "../../src/episodes/compile-episode-timelines";
import type { CompileEpisodeTimelinesInput } from "../../src/shared/episode-timeline-contract";
import { EpisodeTimelineContractProblem } from "../../src/shared/episode-timeline-contract";

const ANALYSIS_SHA256 = "a".repeat(64);
const MASTER_SHA256 = "b".repeat(64);
const SPOKEN_TEXT_SHA256 =
  "15b7ca8d7af04b1298eee482b39e26db3b427be693ed2a05092f80a11e13b6c9";

describe("Episode Timeline compiler", () => {
  test("rejects 8,999 frames, accepts 9,000, and rebases the next Episode to local frame zero", () => {
    const result = compileEpisodeTimelines({
      projectId: "project_episode_contract",
      primaryAspectRatio: "9:16",
      spokenText: "甲。乙。丙。",
      analysis: {
        sha256: ANALYSIS_SHA256,
        sourceId: "source_episode_contract",
        narrationUnits: [
          {
            id: "narration_unit_001",
            text: "甲。",
            sourceSpan: { startCharacter: 0, endCharacter: 2 },
          },
          {
            id: "narration_unit_002",
            text: "乙。",
            sourceSpan: { startCharacter: 2, endCharacter: 4 },
          },
          {
            id: "narration_unit_003",
            text: "丙。",
            sourceSpan: { startCharacter: 4, endCharacter: 6 },
          },
        ],
        boundaryCandidates: [
          {
            id: "boundary_early",
            afterNarrationUnitId: "narration_unit_001",
            storyCompleteness: 1,
          },
          {
            id: "boundary_exact",
            afterNarrationUnitId: "narration_unit_002",
            storyCompleteness: 0.8,
          },
          {
            id: "boundary_terminal",
            afterNarrationUnitId: "narration_unit_003",
            storyCompleteness: 1,
          },
        ],
      },
      narrationMaster: {
        id: "narration_master_episode_contract",
        sha256: MASTER_SHA256,
        sourceId: "source_episode_contract",
        spokenTextSha256: SPOKEN_TEXT_SHA256,
        durationFrames: 18_600,
        audio: {
          path: "sources/narration/master.mp3",
          sha256: "c".repeat(64),
          mediaType: "audio/mpeg",
        },
        timingSegments: [
          {
            id: "narration_timing_001",
            text: "甲。",
            startFrame: 0,
            endFrame: 8_999,
          },
          {
            id: "narration_timing_002",
            text: "乙。",
            startFrame: 8_999,
            endFrame: 9_000,
          },
          {
            id: "narration_timing_003",
            text: "丙。",
            startFrame: 9_000,
            endFrame: 18_000,
          },
        ],
      },
      alignment: {
        schemaVersion: 1,
        kind: "verified_narration_alignment_v1",
        sourceId: "source_episode_contract",
        bindings: {
          analysisSha256: ANALYSIS_SHA256,
          spokenTextSha256: SPOKEN_TEXT_SHA256,
          narrationMasterSha256: MASTER_SHA256,
        },
        segments: [
          {
            timingSegmentId: "narration_timing_001",
            narrationUnitIds: ["narration_unit_001"],
            spokenTextSpan: { startCharacter: 0, endCharacter: 2 },
            sourceSpan: { startCharacter: 0, endCharacter: 2 },
          },
          {
            timingSegmentId: "narration_timing_002",
            narrationUnitIds: ["narration_unit_002"],
            spokenTextSpan: { startCharacter: 2, endCharacter: 4 },
            sourceSpan: { startCharacter: 2, endCharacter: 4 },
          },
          {
            timingSegmentId: "narration_timing_003",
            narrationUnitIds: ["narration_unit_003"],
            spokenTextSpan: { startCharacter: 4, endCharacter: 6 },
            sourceSpan: { startCharacter: 4, endCharacter: 6 },
          },
        ],
      },
    });

    expect(
      result.episodes.map(({ episode, timeline }) => ({
        sourceStartFrame: episode.sourceStartFrame,
        sourceEndFrame: episode.sourceEndFrame,
        actualDurationFrames: episode.actualDurationFrames,
        timelineDurationFrames: timeline.durationFrames,
        firstLocalNarrationFrame: timeline.narrationSegments[0]?.startFrame,
      })),
    ).toEqual([
      {
        sourceStartFrame: 0,
        sourceEndFrame: 9_000,
        actualDurationFrames: 9_000,
        timelineDurationFrames: 9_000,
        firstLocalNarrationFrame: 0,
      },
      {
        sourceStartFrame: 9_000,
        sourceEndFrame: 18_600,
        actualDurationFrames: 9_600,
        timelineDurationFrames: 9_600,
        firstLocalNarrationFrame: 0,
      },
    ]);
    expect(result.episodes[1]?.srt).toBe(
      ["1", "00:00:00,000 --> 00:05:00,000", "丙。"].join("\n"),
    );
  });

  test("rejects 0.79 completeness and accepts the first 0.80 boundary", () => {
    const input = thresholdFixture();

    const result = compileEpisodeTimelines(input);

    expect(
      result.episodes.map(({ episode }) => [
        episode.sourceStartFrame,
        episode.sourceEndFrame,
      ]),
    ).toEqual([
      [0, 9_600],
      [9_600, 18_600],
    ]);
  });

  test("uses the persisted Project completeness policy instead of a global threshold", () => {
    const input = thresholdFixture();
    input.minimumStoryCompleteness = 0.9;

    expect(
      compileEpisodeTimelines(input).episodes.map(({ episode }) => [
        episode.sourceStartFrame,
        episode.sourceEndFrame,
      ]),
    ).toEqual([[0, 18_600]]);
  });

  test("merges a final short remainder backward within its Source Script", () => {
    const input = thresholdFixture();
    input.narrationMaster.timingSegments[1]!.endFrame = 9_900;
    input.narrationMaster.timingSegments[2]!.startFrame = 9_900;

    const result = compileEpisodeTimelines(input);

    expect(
      result.episodes.map(({ episode }) => [
        episode.sourceStartFrame,
        episode.sourceEndFrame,
      ]),
    ).toEqual([[0, 18_600]]);
  });

  test("keeps a whole short Source Script and reports its Manual Padding Gap", () => {
    const input = shortSourceFixture(8_940);

    const result = compileEpisodeTimelines(input);

    expect(result.episodes).toHaveLength(1);
    expect(result.episodes[0]).toMatchObject({
      episode: {
        sourceStartFrame: 0,
        sourceEndFrame: 8_940,
        actualDurationFrames: 8_940,
        manualPaddingFrames: 60,
      },
      timeline: {
        durationFrames: 8_940,
        manualPaddingFrames: 60,
      },
    });
  });

  test("fails closed when verified alignment binds a different analysis hash", () => {
    const input = thresholdFixture();
    input.alignment.bindings.analysisSha256 = "f".repeat(64);

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["bindings.analysisSha256"],
      }),
    );
  });

  test("fails closed when verified alignment binds a different spoken-text hash", () => {
    const input = thresholdFixture();
    input.alignment.bindings.spokenTextSha256 = "f".repeat(64);

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["bindings.spokenTextSha256"],
      }),
    );
  });

  test("fails closed when verified alignment binds a different Narration Master hash", () => {
    const input = thresholdFixture();
    input.alignment.bindings.narrationMasterSha256 = "f".repeat(64);

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["bindings.narrationMasterSha256"],
      }),
    );
  });

  test("fails closed when the supplied spoken text bytes do not match the bound hash", () => {
    const input = thresholdFixture();
    input.spokenText = "被替换的旁白。";

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["spokenTextSha256"],
      }),
    );
  });

  test("fails closed instead of combining analysis and a Narration Master from different Sources", () => {
    const input = thresholdFixture();
    input.narrationMaster.sourceId = "source_other";

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["sourceId"],
      }),
    );
  });

  test("fails closed when alignment does not cover every narration unit and timing segment", () => {
    const input = thresholdFixture();
    input.alignment.segments.pop();

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["segments.coverage"],
      }),
    );
  });

  test("fails closed when adjacent repeats disguise a semantically wrong unit mapping", () => {
    const input = thresholdFixture();
    input.alignment.segments = [
      {
        timingSegmentId: "narration_timing_001",
        narrationUnitIds: ["narration_unit_001"],
        spokenTextSpan: { startCharacter: 0, endCharacter: 2 },
      },
      {
        timingSegmentId: "narration_timing_002",
        narrationUnitIds: ["narration_unit_002", "narration_unit_003"],
        spokenTextSpan: { startCharacter: 2, endCharacter: 4 },
      },
      {
        timingSegmentId: "narration_timing_003",
        narrationUnitIds: ["narration_unit_003"],
        spokenTextSpan: { startCharacter: 4, endCharacter: 6 },
      },
    ];

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["segments.semanticMapping"],
      }),
    );
  });

  test("fails closed when explicit spoken-text spans leave an unaligned gap", () => {
    const input = thresholdFixture();
    input.alignment.segments[1]!.spokenTextSpan.startCharacter = 3;

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["segments.spokenTextSpan"],
      }),
    );
  });

  test("fails closed when Narration Master timing segments overlap", () => {
    const input = thresholdFixture();
    input.narrationMaster.timingSegments[1]!.startFrame = 8_999;

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["narrationMaster.timingSegments"],
      }),
    );
  });

  test("fails closed when semantic boundary candidates move backward through the Source", () => {
    const input = thresholdFixture();
    input.analysis.boundaryCandidates = [
      input.analysis.boundaryCandidates[1]!,
      input.analysis.boundaryCandidates[0]!,
      input.analysis.boundaryCandidates[2]!,
    ];

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["analysis.boundaryCandidates.order"],
      }),
    );
  });

  test("skips a candidate inside one timing sentence and continues to the next representable boundary", () => {
    const input = thresholdFixture();
    input.analysis.boundaryCandidates[0]!.storyCompleteness = 0.95;
    input.narrationMaster.timingSegments = [
      {
        id: "narration_timing_001",
        text: "甲。乙。",
        startFrame: 0,
        endFrame: 9_600,
      },
      {
        id: "narration_timing_003",
        text: "丙。",
        startFrame: 9_600,
        endFrame: 18_600,
      },
    ];
    input.alignment.segments = [
      {
        timingSegmentId: "narration_timing_001",
        narrationUnitIds: ["narration_unit_001", "narration_unit_002"],
        spokenTextSpan: { startCharacter: 0, endCharacter: 4 },
        sourceSpan: { startCharacter: 0, endCharacter: 4 },
      },
      {
        timingSegmentId: "narration_timing_003",
        narrationUnitIds: ["narration_unit_003"],
        spokenTextSpan: { startCharacter: 4, endCharacter: 6 },
        sourceSpan: { startCharacter: 4, endCharacter: 6 },
      },
    ];

    expect(
      compileEpisodeTimelines(input).episodes.map(({ episode }) => [
        episode.sourceStartFrame,
        episode.sourceEndFrame,
      ]),
    ).toEqual([
      [0, 9_600],
      [9_600, 18_600],
    ]);
  });

  test("maps a split-unit boundary to the last timing segment containing that unit", () => {
    const input = thresholdFixture();
    input.analysis.narrationUnits = [
      {
        id: "narration_unit_001",
        text: "甲。乙。",
        sourceSpan: { startCharacter: 0, endCharacter: 4 },
      },
      {
        id: "narration_unit_002",
        text: "丙。",
        sourceSpan: { startCharacter: 4, endCharacter: 6 },
      },
    ];
    input.analysis.boundaryCandidates = [
      {
        id: "boundary_split_unit",
        afterNarrationUnitId: "narration_unit_001",
        storyCompleteness: 0.9,
      },
      {
        id: "boundary_terminal",
        afterNarrationUnitId: "narration_unit_002",
        storyCompleteness: 1,
      },
    ];
    input.narrationMaster.timingSegments = [
      {
        id: "narration_timing_001",
        text: "甲。",
        startFrame: 0,
        endFrame: 6_000,
      },
      {
        id: "narration_timing_002",
        text: "乙。",
        startFrame: 6_000,
        endFrame: 9_600,
      },
      {
        id: "narration_timing_003",
        text: "丙。",
        startFrame: 9_600,
        endFrame: 18_600,
      },
    ];
    input.alignment.segments = [
      {
        timingSegmentId: "narration_timing_001",
        narrationUnitIds: ["narration_unit_001"],
        spokenTextSpan: { startCharacter: 0, endCharacter: 2 },
      },
      {
        timingSegmentId: "narration_timing_002",
        narrationUnitIds: ["narration_unit_001"],
        spokenTextSpan: { startCharacter: 2, endCharacter: 4 },
      },
      {
        timingSegmentId: "narration_timing_003",
        narrationUnitIds: ["narration_unit_002"],
        spokenTextSpan: { startCharacter: 4, endCharacter: 6 },
        sourceSpan: { startCharacter: 4, endCharacter: 6 },
      },
    ];

    expect(
      compileEpisodeTimelines(input).episodes.map(({ episode }) => [
        episode.sourceStartFrame,
        episode.sourceEndFrame,
      ]),
    ).toEqual([
      [0, 9_600],
      [9_600, 18_600],
    ]);
  });

  test("fails closed when an optional Source span does not exactly wrap its mapped units", () => {
    const input = thresholdFixture();
    input.alignment.segments[0]!.sourceSpan = {
      startCharacter: 0,
      endCharacter: 3,
    };

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["segments.sourceSpan"],
      }),
    );
  });

  test("fails closed on malformed alignment identifiers instead of trusting TypeScript types", () => {
    const input = thresholdFixture();
    input.narrationMaster.timingSegments[0]!.id = "../timing";
    input.alignment.segments[0]!.timingSegmentId = "../timing";

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["identifiers"],
      }),
    );
  });

  test("fails closed on non-canonical hashes even when the bindings agree", () => {
    const input = thresholdFixture();
    input.analysis.sha256 = "A".repeat(64);
    input.alignment.bindings.analysisSha256 = "A".repeat(64);

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["hashes"],
      }),
    );
  });

  test("accepts unspoken Unicode whitespace between explicit timing spans", () => {
    const input = thresholdFixture();
    const spokenTextSha256 =
      "d2dc16bcf2d1dea18a6bdd63fc4fe10fbb66030b601a7415fdfd433e11a41e62";
    input.spokenText = "甲。\n\n乙。";
    input.analysis.narrationUnits = [
      input.analysis.narrationUnits[0]!,
      {
        ...input.analysis.narrationUnits[1]!,
        sourceSpan: { startCharacter: 4, endCharacter: 6 },
      },
    ];
    input.analysis.boundaryCandidates = [
      {
        id: "boundary_exact",
        afterNarrationUnitId: "narration_unit_001",
        storyCompleteness: 0.8,
      },
      {
        id: "boundary_terminal",
        afterNarrationUnitId: "narration_unit_002",
        storyCompleteness: 1,
      },
    ];
    input.narrationMaster.spokenTextSha256 = spokenTextSha256;
    input.narrationMaster.durationFrames = 18_000;
    input.narrationMaster.timingSegments = [
      {
        id: "narration_timing_001",
        text: "甲。",
        startFrame: 0,
        endFrame: 9_000,
      },
      {
        id: "narration_timing_002",
        text: "乙。",
        startFrame: 9_000,
        endFrame: 18_000,
      },
    ];
    input.alignment.bindings.spokenTextSha256 = spokenTextSha256;
    input.alignment.segments = [
      {
        timingSegmentId: "narration_timing_001",
        narrationUnitIds: ["narration_unit_001"],
        spokenTextSpan: { startCharacter: 0, endCharacter: 2 },
        sourceSpan: { startCharacter: 0, endCharacter: 2 },
      },
      {
        timingSegmentId: "narration_timing_002",
        narrationUnitIds: ["narration_unit_002"],
        spokenTextSpan: { startCharacter: 4, endCharacter: 6 },
        sourceSpan: { startCharacter: 4, endCharacter: 6 },
      },
    ];

    const result = compileEpisodeTimelines(input);

    expect(
      result.episodes.map(({ episode }) => episode.sourceStartFrame),
    ).toEqual([0, 9_000]);
  });

  test("fails closed when an unaligned spoken-text gap contains non-whitespace", () => {
    const input = twoSegmentGapFixture(
      "甲。X乙。",
      "e7a2c9a237ad7f1bdc8f88c62c42d5c71f13a2c81e2e545fd1c4032487207ca1",
      3,
    );

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["segments.spokenTextSpan"],
      }),
    );
  });

  test("fails closed when the alignment artifact is not the verified v1 contract", () => {
    const input = thresholdFixture();
    (input.alignment as { schemaVersion: number }).schemaVersion = 2;

    expect(() => compileEpisodeTimelines(input)).toThrowError(
      expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
        code: "episode_timeline.alignment_invalid",
        issues: ["alignment.contract"],
      }),
    );
  });
});

function twoSegmentGapFixture(
  spokenText: string,
  spokenTextSha256: string,
  secondStartCharacter: number,
): CompileEpisodeTimelinesInput {
  const input = thresholdFixture();
  input.spokenText = spokenText;
  input.analysis.narrationUnits = [
    input.analysis.narrationUnits[0]!,
    {
      ...input.analysis.narrationUnits[1]!,
      sourceSpan: {
        startCharacter: secondStartCharacter,
        endCharacter: secondStartCharacter + 2,
      },
    },
  ];
  input.analysis.boundaryCandidates = [
    {
      id: "boundary_exact",
      afterNarrationUnitId: "narration_unit_001",
      storyCompleteness: 0.8,
    },
    {
      id: "boundary_terminal",
      afterNarrationUnitId: "narration_unit_002",
      storyCompleteness: 1,
    },
  ];
  input.narrationMaster.spokenTextSha256 = spokenTextSha256;
  input.narrationMaster.durationFrames = 18_000;
  input.narrationMaster.timingSegments = [
    {
      id: "narration_timing_001",
      text: "甲。",
      startFrame: 0,
      endFrame: 9_000,
    },
    {
      id: "narration_timing_002",
      text: "乙。",
      startFrame: 9_000,
      endFrame: 18_000,
    },
  ];
  input.alignment.bindings.spokenTextSha256 = spokenTextSha256;
  input.alignment.segments = [
    {
      timingSegmentId: "narration_timing_001",
      narrationUnitIds: ["narration_unit_001"],
      spokenTextSpan: { startCharacter: 0, endCharacter: 2 },
      sourceSpan: { startCharacter: 0, endCharacter: 2 },
    },
    {
      timingSegmentId: "narration_timing_002",
      narrationUnitIds: ["narration_unit_002"],
      spokenTextSpan: {
        startCharacter: secondStartCharacter,
        endCharacter: secondStartCharacter + 2,
      },
      sourceSpan: {
        startCharacter: secondStartCharacter,
        endCharacter: secondStartCharacter + 2,
      },
    },
  ];
  return input;
}

function shortSourceFixture(
  durationFrames: number,
): CompileEpisodeTimelinesInput {
  const input = thresholdFixture();
  const spokenTextSha256 =
    "8c253750d3f6defea05cb346892fc182d3476e4fcfdb740e85855750d58e9bc6";
  input.spokenText = "甲。";
  input.analysis.narrationUnits = input.analysis.narrationUnits.slice(0, 1);
  input.analysis.boundaryCandidates = [
    {
      id: "boundary_terminal",
      afterNarrationUnitId: "narration_unit_001",
      storyCompleteness: 1,
    },
  ];
  input.narrationMaster.spokenTextSha256 = spokenTextSha256;
  input.narrationMaster.durationFrames = durationFrames;
  input.narrationMaster.timingSegments = [
    {
      id: "narration_timing_001",
      text: "甲。",
      startFrame: 0,
      endFrame: durationFrames,
    },
  ];
  input.alignment.bindings.spokenTextSha256 = spokenTextSha256;
  input.alignment.segments = input.alignment.segments.slice(0, 1);
  return input;
}

function thresholdFixture(): CompileEpisodeTimelinesInput {
  return {
    projectId: "project_threshold",
    primaryAspectRatio: "16:9",
    spokenText: "甲。乙。丙。",
    analysis: {
      sha256: ANALYSIS_SHA256,
      sourceId: "source_threshold",
      narrationUnits: [
        {
          id: "narration_unit_001",
          text: "甲。",
          sourceSpan: { startCharacter: 0, endCharacter: 2 },
        },
        {
          id: "narration_unit_002",
          text: "乙。",
          sourceSpan: { startCharacter: 2, endCharacter: 4 },
        },
        {
          id: "narration_unit_003",
          text: "丙。",
          sourceSpan: { startCharacter: 4, endCharacter: 6 },
        },
      ],
      boundaryCandidates: [
        {
          id: "boundary_incomplete",
          afterNarrationUnitId: "narration_unit_001",
          storyCompleteness: 0.79,
        },
        {
          id: "boundary_complete",
          afterNarrationUnitId: "narration_unit_002",
          storyCompleteness: 0.8,
        },
        {
          id: "boundary_terminal",
          afterNarrationUnitId: "narration_unit_003",
          storyCompleteness: 1,
        },
      ],
    },
    narrationMaster: {
      id: "narration_master_threshold",
      sha256: MASTER_SHA256,
      sourceId: "source_threshold",
      spokenTextSha256: SPOKEN_TEXT_SHA256,
      durationFrames: 18_600,
      audio: {
        path: "sources/narration/master.mp3",
        sha256: "c".repeat(64),
        mediaType: "audio/mpeg",
      },
      timingSegments: [
        {
          id: "narration_timing_001",
          text: "甲。",
          startFrame: 0,
          endFrame: 9_000,
        },
        {
          id: "narration_timing_002",
          text: "乙。",
          startFrame: 9_000,
          endFrame: 9_600,
        },
        {
          id: "narration_timing_003",
          text: "丙。",
          startFrame: 9_600,
          endFrame: 18_600,
        },
      ],
    },
    alignment: {
      schemaVersion: 1,
      kind: "verified_narration_alignment_v1",
      sourceId: "source_threshold",
      bindings: {
        analysisSha256: ANALYSIS_SHA256,
        spokenTextSha256: SPOKEN_TEXT_SHA256,
        narrationMasterSha256: MASTER_SHA256,
      },
      segments: [
        {
          timingSegmentId: "narration_timing_001",
          narrationUnitIds: ["narration_unit_001"],
          spokenTextSpan: { startCharacter: 0, endCharacter: 2 },
          sourceSpan: { startCharacter: 0, endCharacter: 2 },
        },
        {
          timingSegmentId: "narration_timing_002",
          narrationUnitIds: ["narration_unit_002"],
          spokenTextSpan: { startCharacter: 2, endCharacter: 4 },
          sourceSpan: { startCharacter: 2, endCharacter: 4 },
        },
        {
          timingSegmentId: "narration_timing_003",
          narrationUnitIds: ["narration_unit_003"],
          spokenTextSpan: { startCharacter: 4, endCharacter: 6 },
          sourceSpan: { startCharacter: 4, endCharacter: 6 },
        },
      ],
    },
  };
}

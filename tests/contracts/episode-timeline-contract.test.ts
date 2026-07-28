import { expect, test } from "vitest";

import {
  EpisodeTimelineContractProblem,
  assertEpisodeDocument,
  assertEpisodeTimelineDocument,
  assertVerifiedNarrationAlignmentArtifact,
  type EpisodeDocument,
  type EpisodeTimelineDocument,
  type VerifiedNarrationAlignmentArtifact,
} from "../../src/shared/episode-timeline-contract";

const MASTER_SHA256 = "a".repeat(64);
const SPOKEN_TEXT_SHA256 = "b".repeat(64);

test("schema-backed Episode and Timeline contracts preserve Source Master authority and local frames", () => {
  const episode = episodeFixture();
  const timeline = timelineFixture();

  expect(assertEpisodeDocument(episode)).toBe(episode);
  expect(assertEpisodeTimelineDocument(timeline)).toBe(timeline);
});

test("Timeline contract rejects an empty BGM interval", () => {
  const timeline = timelineFixture();
  timeline.bgmClips = [
    {
      id: "bgm_clip_contract",
      artifactId: "artifact_bgm_contract",
      startFrame: 30,
      endFrame: 30,
      sourceInFrame: 0,
      sourceOutFrame: 30,
      gainDb: -12,
    },
  ];

  expect(() => assertEpisodeTimelineDocument(timeline)).toThrowError(
    expect.objectContaining<Partial<EpisodeTimelineContractProblem>>({
      code: "episode_timeline.semantic_invalid",
      issues: ["timeline.frameRanges"],
    }),
  );
});

test("persisted Episode and Timeline contracts reject a short partial Source slice", () => {
  const episode = episodeFixture();
  const timeline = timelineFixture();
  episode.narrationMasterDurationFrames = 12_000;
  episode.manualPaddingFrames = 0;
  timeline.narrationMaster.durationFrames = 12_000;
  timeline.manualPaddingFrames = 0;

  expect(() => assertEpisodeDocument(episode)).toThrowError(
    expect.objectContaining({ code: "episode_timeline.semantic_invalid" }),
  );
  expect(() => assertEpisodeTimelineDocument(timeline)).toThrowError(
    expect.objectContaining({ code: "episode_timeline.semantic_invalid" }),
  );
});

test("persisted narration alignment validates schema, ordering, and unique coverage", () => {
  const alignment: VerifiedNarrationAlignmentArtifact = {
    schemaVersion: 1,
    kind: "verified_narration_alignment_v1",
    sourceId: "source_episode_contract",
    bindings: {
      analysisSha256: "d".repeat(64),
      spokenTextSha256: SPOKEN_TEXT_SHA256,
      narrationMasterSha256: MASTER_SHA256,
    },
    segments: [
      {
        timingSegmentId: "narration_timing_001",
        narrationUnitIds: ["narration_unit_001"],
        spokenTextSpan: { startCharacter: 0, endCharacter: 2 },
        sourceSpan: { startCharacter: 4, endCharacter: 6 },
      },
      {
        timingSegmentId: "narration_timing_002",
        narrationUnitIds: ["narration_unit_002"],
        spokenTextSpan: { startCharacter: 3, endCharacter: 5 },
        sourceSpan: { startCharacter: 7, endCharacter: 9 },
      },
    ],
  };

  expect(assertVerifiedNarrationAlignmentArtifact(alignment)).toBe(alignment);
  alignment.segments[1]!.timingSegmentId = "narration_timing_001";
  expect(() => assertVerifiedNarrationAlignmentArtifact(alignment)).toThrowError(
    expect.objectContaining({ code: "episode_timeline.alignment_invalid" }),
  );
});

test("Episode authorities reject unsafe JSON integers before frame arithmetic", () => {
  const episode = episodeFixture();
  const timeline = timelineFixture();
  episode.ordinal = Number.MAX_SAFE_INTEGER + 1;
  timeline.revision = Number.MAX_SAFE_INTEGER + 1;

  expect(() => assertEpisodeDocument(episode)).toThrowError(
    expect.objectContaining({ code: "episode_timeline.schema_invalid" }),
  );
  expect(() => assertEpisodeTimelineDocument(timeline)).toThrowError(
    expect.objectContaining({ code: "episode_timeline.schema_invalid" }),
  );
});

test("persisted narration alignment rejects unsafe character spans", () => {
  const alignment: VerifiedNarrationAlignmentArtifact = {
    schemaVersion: 1,
    kind: "verified_narration_alignment_v1",
    sourceId: "source_episode_contract",
    bindings: {
      analysisSha256: "d".repeat(64),
      spokenTextSha256: SPOKEN_TEXT_SHA256,
      narrationMasterSha256: MASTER_SHA256,
    },
    segments: [
      {
        timingSegmentId: "narration_timing_001",
        narrationUnitIds: ["narration_unit_001"],
        spokenTextSpan: {
          startCharacter: 0,
          endCharacter: Number.MAX_SAFE_INTEGER + 1,
        },
        sourceSpan: { startCharacter: 0, endCharacter: 2 },
      },
    ],
  };

  expect(() => assertVerifiedNarrationAlignmentArtifact(alignment)).toThrowError(
    expect.objectContaining({ code: "episode_timeline.alignment_invalid" }),
  );
});

function episodeFixture(): EpisodeDocument {
  return {
    schemaVersion: 1,
    id: "episode_contract_001",
    projectId: "project_episode_contract",
    sourceId: "source_episode_contract",
    ordinal: 1,
    status: "draft",
    narrationMasterId: "narration_master_episode_contract",
    narrationMasterSha256: MASTER_SHA256,
    narrationMasterDurationFrames: 60,
    spokenTextSha256: SPOKEN_TEXT_SHA256,
    sourceStartFrame: 0,
    sourceEndFrame: 60,
    actualDurationFrames: 60,
    manualPaddingFrames: 8_940,
    endBoundaryCandidateId: null,
  };
}

function timelineFixture(): EpisodeTimelineDocument {
  return {
    schemaVersion: 2,
    projectId: "project_episode_contract",
    episodeId: "episode_contract_001",
    revision: 1,
    fps: 30,
    primaryAspectRatio: "9:16",
    durationFrames: 60,
    manualPaddingFrames: 8_940,
    sourceId: "source_episode_contract",
    sourceStartFrame: 0,
    sourceEndFrame: 60,
    narrationMaster: {
      id: "narration_master_episode_contract",
      sha256: MASTER_SHA256,
      spokenTextSha256: SPOKEN_TEXT_SHA256,
      durationFrames: 60,
      audio: {
        path: "sources/narration/source_episode_contract.master.mp3",
        sha256: "c".repeat(64),
        mediaType: "audio/mpeg",
      },
    },
    narrationSegments: [
      {
        id: "narration_segment_1_1",
        timingSegmentId: "narration_timing_001",
        narrationUnitIds: ["narration_unit_001"],
        spokenText: "甲。",
        startFrame: 0,
        endFrame: 30,
        spokenTextSpan: { startCharacter: 0, endCharacter: 2 },
      },
    ],
    subtitleEvents: [
      {
        id: "subtitle_1_1",
        displayText: "甲。",
        startFrame: 0,
        endFrame: 30,
        narrationSegmentIds: ["narration_segment_1_1"],
        spokenTextSpan: { startCharacter: 0, endCharacter: 2 },
        edited: false,
      },
    ],
    bgmClips: [],
    shots: [],
    markers: [],
  };
}

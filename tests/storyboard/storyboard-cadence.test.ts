import { expect, test } from "vitest";

import {
  createStoryboardCadencePlan,
  createStoryboardGenerationWindows,
} from "../../src/storyboard/storyboard-cadence";
import type { BgmBeatMapDocument } from "../../src/shared/bgm-contract";
import type { EpisodeTimelineDocument } from "../../src/shared/episode-timeline-contract";

test("301.5 秒旁白确定性规划为 60 个连续时间槽和 5 个有界窗口", () => {
  const timeline = timelineFixture(9_046, 192);
  const plan = createStoryboardCadencePlan(timeline, narrationLedBeatMap());

  expect(plan.targetShotCount).toBe(60);
  expect(plan.slots).toHaveLength(60);
  expect(plan.slots[0]?.startFrame).toBe(0);
  expect(plan.slots.at(-1)?.endFrame).toBe(9_046);
  expect(
    plan.slots.every(
      (slot, index) =>
        slot.endFrame > slot.startFrame &&
        (index === 0 ||
          slot.startFrame === plan.slots[index - 1]?.endFrame),
    ),
  ).toBe(true);

  const windows = createStoryboardGenerationWindows(
    timeline,
    narrationLedBeatMap(),
    plan,
  );
  expect(windows).toHaveLength(5);
  expect(windows.every(({ shotSlots }) => shotSlots.length <= 12)).toBe(true);
  expect(
    windows.every(({ narrationSegments, startFrame, endFrame }) =>
      narrationSegments.every(
        (segment) =>
          segment.endFrame > startFrame && segment.startFrame < endFrame,
      ),
    ),
  ).toBe(true);
});

test("时间槽优先贴合字幕与节拍语义边界，而不是机械均分", () => {
  const timeline = timelineFixture(300, 1);
  const beatMap = beatMapWithFrames([90, 240]);

  const plan = createStoryboardCadencePlan(timeline, beatMap);

  expect(plan.targetShotCount).toBe(3);
  expect(plan.slots.map(({ startFrame, endFrame }) => [startFrame, endFrame])).toEqual([
    [0, 90],
    [90, 240],
    [240, 300],
  ]);
});

test("极短时间线仍生成正帧、连续且完整覆盖的最少三个镜头", () => {
  const timeline = timelineFixture(30, 1);
  const plan = createStoryboardCadencePlan(timeline, narrationLedBeatMap());

  expect(plan.targetShotCount).toBe(3);
  expect(plan.slots.map(({ startFrame, endFrame }) => [startFrame, endFrame])).toEqual([
    [0, 10],
    [10, 20],
    [20, 30],
  ]);
});

test("不足三个帧的时间线不会规划出空镜头", () => {
  const timeline = timelineFixture(1, 1);
  const plan = createStoryboardCadencePlan(timeline, narrationLedBeatMap());

  expect(plan.targetShotCount).toBe(1);
  expect(plan.slots).toEqual([
    {
      ordinal: 1,
      startFrame: 0,
      endFrame: 1,
      narrationSegmentIds: ["narration_segment_1"],
    },
  ]);
});

function timelineFixture(
  durationFrames: number,
  narrationSegmentCount: number,
): EpisodeTimelineDocument {
  const narrationSegments = Array.from(
    { length: narrationSegmentCount },
    (_, index) => {
      const startFrame = Math.floor((durationFrames * index) / narrationSegmentCount);
      const endFrame = Math.floor(
        (durationFrames * (index + 1)) / narrationSegmentCount,
      );
      return {
        id: `narration_segment_${index + 1}`,
        timingSegmentId: `narration_timing_${index + 1}`,
        narrationUnitIds: [`narration_unit_${index + 1}`],
        spokenText: `旁白${index + 1}`,
        startFrame,
        endFrame,
        spokenTextSpan: {
          startCharacter: index * 3,
          endCharacter: index * 3 + 3,
        },
      };
    },
  );
  return {
    schemaVersion: 2,
    projectId: "project_cadence",
    episodeId: "episode_cadence",
    revision: 1,
    fps: 30,
    primaryAspectRatio: "9:16",
    durationFrames,
    manualPaddingFrames: 0,
    sourceId: "source_cadence",
    sourceStartFrame: 0,
    sourceEndFrame: durationFrames,
    narrationMaster: {
      id: "narration_master_cadence",
      sha256: "a".repeat(64),
      spokenTextSha256: "b".repeat(64),
      durationFrames,
      audio: {
        path: "narration/master.mp3",
        sha256: "c".repeat(64),
        mediaType: "audio/mpeg",
      },
    },
    narrationSegments,
    subtitleEvents: narrationSegments.map((segment, index) => ({
      id: `subtitle_${index + 1}`,
      displayText: segment.spokenText,
      startFrame: segment.startFrame,
      endFrame: segment.endFrame,
      narrationSegmentIds: [segment.id],
      spokenTextSpan: { ...segment.spokenTextSpan },
      edited: false,
    })),
    bgmClips: [],
    shots: [],
    markers: [],
  };
}

function narrationLedBeatMap(): BgmBeatMapDocument {
  return {
    schemaVersion: 1,
    episodeId: "episode_cadence",
    fps: 30,
    timelineSha256: "d".repeat(64),
    narrationMasterSha256: "a".repeat(64),
    analysisVersion: "narration-led/v1",
    tracks: [],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 12,
      },
      clips: [],
    },
  };
}

function beatMapWithFrames(frames: number[]): BgmBeatMapDocument {
  return {
    ...narrationLedBeatMap(),
    analysisVersion: "cadence-fixture/v1",
    tracks: [
      {
        artifactId: "artifact_bgm_cadence",
        originalFilename: "cadence.wav",
        relativePath:
          "episodes/episode_cadence/bgm/assets/artifact_bgm_cadence.wav",
        sha256: "e".repeat(64),
        mediaType: "audio/wav",
        sampleRateHz: 48_000,
        channels: 2,
        durationFrames: 300,
        bpm: 120,
        integratedLoudnessLufs: -18,
        waveform: [0, 1],
        beats: frames.map((frame, index) => ({
          frame,
          strength: 0.8,
          kind: index === 0 ? ("downbeat" as const) : ("beat" as const),
        })),
        sections: [{ startFrame: 0, endFrame: 300, energy: 0.6, label: "推进" }],
      },
    ],
  };
}

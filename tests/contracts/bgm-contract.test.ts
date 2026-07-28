import { expect, test } from "vitest";

import {
  assertBgmBeatMapDocument,
  assertBgmRoughMixArtifact,
  assertBgmTrackAnalysis,
  bgmEnergyBandFor,
  BgmContractProblem,
  MAXIMUM_BGM_CLIP_ID_LENGTH,
} from "../../src/shared/bgm-contract";

test("BGM energy bands share the analysis boundary values", () => {
  expect([
    bgmEnergyBandFor(0.5),
    bgmEnergyBandFor(0.55),
    bgmEnergyBandFor(0.75),
    bgmEnergyBandFor(0.8),
  ]).toEqual(["low", "medium", "medium", "high"]);
});

test("rough mixes are always 48 kHz stereo PCM authority", () => {
  const outputPath = "/private/tmp/rough-mix.wav";
  const valid = {
    audioFile: {
      path: outputPath,
      sha256: "e".repeat(64),
      byteLength: 1_024,
    },
    mediaType: "audio/wav" as const,
    durationFrames: 300,
    sampleRateHz: 48_000,
    channels: 2,
    integratedLoudnessLufs: -20,
  };

  expect(assertBgmRoughMixArtifact(valid, 300, outputPath)).toEqual(valid);
  expect(() =>
    assertBgmRoughMixArtifact(
      { ...valid, sampleRateHz: 44_100 },
      300,
      outputPath,
    ),
  ).toThrow(BgmContractProblem);
  expect(() =>
    assertBgmRoughMixArtifact(
      { ...valid, channels: 1 },
      300,
      outputPath,
    ),
  ).toThrow(BgmContractProblem);
});

test("BGM analysis requires a bounded normalized RMS waveform and returns an independent value", () => {
  const analysis = {
    durationFrames: 120,
    sampleRateHz: 48_000,
    channels: 2,
    bpm: 120,
    integratedLoudnessLufs: -18,
    waveform: [0, 0.25, 1, 0.5],
    beats: [
      { frame: 0, strength: 1, kind: "downbeat" as const },
      { frame: 15, strength: 0.7, kind: "beat" as const },
    ],
    sections: [
      { startFrame: 0, endFrame: 120, energy: 0.5, label: "平稳" },
    ],
  };

  const accepted = assertBgmTrackAnalysis(analysis);
  accepted.waveform[0] = 0.75;
  expect(analysis.waveform).toEqual([0, 0.25, 1, 0.5]);
  expect(() =>
    assertBgmTrackAnalysis({ ...analysis, waveform: [0.5] }),
  ).toThrow(BgmContractProblem);
  expect(() =>
    assertBgmTrackAnalysis({
      ...analysis,
      waveform: Array.from({ length: 513 }, () => 0.5),
    }),
  ).toThrow(BgmContractProblem);
  expect(() =>
    assertBgmTrackAnalysis({ ...analysis, waveform: [0, 1.01] }),
  ).toThrow(BgmContractProblem);
});

test("Beat Map track identities bind their hash, media type, and exact Episode path", () => {
  const valid = beatMapFixture();

  expect(assertBgmBeatMapDocument(valid, 300)).toEqual(valid);
  expect(() =>
    assertBgmBeatMapDocument(
      {
        ...valid,
        tracks: [
          {
            ...valid.tracks[0]!,
            relativePath:
              `episodes/${valid.episodeId}/bgm/assets/` +
              `${valid.tracks[0]!.artifactId}.mp3`,
          },
        ],
      },
      300,
    ),
  ).toThrow(BgmContractProblem);
  expect(() =>
    assertBgmBeatMapDocument(
      {
        ...valid,
        tracks: [
          {
            ...valid.tracks[0]!,
            artifactId: "artifact_bgm_" + "b".repeat(64),
          },
        ],
      },
      300,
    ),
  ).toThrow(BgmContractProblem);
});

test("Beat Map analysis stays non-empty and non-looping clips cannot outlive their trim", () => {
  const valid = beatMapFixture();
  expect(() =>
    assertBgmBeatMapDocument(
      {
        ...valid,
        tracks: [{ ...valid.tracks[0]!, beats: [] }],
      },
      300,
    ),
  ).toThrow(BgmContractProblem);
  expect(() =>
    assertBgmBeatMapDocument(
      {
        ...valid,
        mixPlan: {
          ...valid.mixPlan,
          clips: [
            {
              ...valid.mixPlan.clips[0]!,
              timelineEndFrame: 300,
              sourceEndFrame: 120,
              loop: false,
            },
          ],
        },
      },
      300,
    ),
  ).toThrow(BgmContractProblem);
});

test("Beat Map collections stay bounded before they reach persistence or UI", () => {
  const valid = beatMapFixture();
  expect(() =>
    assertBgmBeatMapDocument(
      {
        ...valid,
        mixPlan: {
          ...valid.mixPlan,
          clips: Array.from({ length: 129 }, (_, index) => ({
            ...valid.mixPlan.clips[0]!,
            id: `bgm_clip_contract_${index + 1}`,
          })),
        },
      },
      300,
    ),
  ).toThrow(BgmContractProblem);
});

test("Beat Map clip IDs are bounded portable identifiers", () => {
  const valid = beatMapFixture();
  const prefix = "bgm_clip_";
  const boundaryId =
    `${prefix}${"a".repeat(MAXIMUM_BGM_CLIP_ID_LENGTH - prefix.length)}`;
  expect(() =>
    assertBgmBeatMapDocument({
      ...valid,
      mixPlan: {
        ...valid.mixPlan,
        clips: [{ ...valid.mixPlan.clips[0]!, id: boundaryId }],
      },
    }, 300),
  ).not.toThrow();

  for (const id of [
    prefix,
    "bgm_clip_contract/path",
    `${boundaryId}a`,
  ]) {
    expect(() =>
      assertBgmBeatMapDocument({
        ...valid,
        mixPlan: {
          ...valid.mixPlan,
          clips: [{ ...valid.mixPlan.clips[0]!, id }],
        },
      }, 300),
    ).toThrow(BgmContractProblem);
  }
});

function beatMapFixture() {
  const sha256 = "a".repeat(64);
  const artifactId = `artifact_bgm_${sha256}`;
  const episodeId = "episode_contract_fixture";
  return {
    schemaVersion: 1 as const,
    episodeId,
    fps: 30 as const,
    timelineSha256: "c".repeat(64),
    narrationMasterSha256: "d".repeat(64),
    analysisVersion: "contract-fixture-v1",
    tracks: [
      {
        artifactId,
        originalFilename: "节拍.wav",
        relativePath:
          `episodes/${episodeId}/bgm/assets/${artifactId}.wav`,
        sha256,
        mediaType: "audio/wav" as const,
        sampleRateHz: 48_000,
        channels: 2,
        durationFrames: 120,
        bpm: 120,
        integratedLoudnessLufs: -18,
        waveform: [0.1, 0.4, 0.9, 0.3],
        beats: [
          { frame: 0, strength: 1, kind: "downbeat" as const },
          { frame: 15, strength: 0.7, kind: "beat" as const },
        ],
        sections: [
          { startFrame: 0, endFrame: 120, energy: 0.5, label: "平稳" },
        ],
      },
    ],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true as const,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 12,
      },
      clips: [
        {
          id: "bgm_clip_contract_fixture",
          artifactId,
          timelineStartFrame: 0,
          timelineEndFrame: 120,
          sourceStartFrame: 0,
          sourceEndFrame: 120,
          gainDb: -12,
          loop: false,
        },
      ],
    },
  };
}

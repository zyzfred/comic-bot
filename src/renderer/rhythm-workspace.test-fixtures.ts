import type { EpisodeBgmWorkspaceSnapshot } from "../shared/desktop-api";

interface RhythmWorkspaceSnapshotFixtureOptions {
  projectRevision?: string;
  firstClipGainDb?: number;
  trackCount?: 1 | 2;
}

export function rhythmWorkspaceSnapshotFixture(
  options: RhythmWorkspaceSnapshotFixtureOptions = {},
): EpisodeBgmWorkspaceSnapshot {
  const {
    projectRevision = "a".repeat(64),
    firstClipGainDb = -4,
    trackCount = 2,
  } = options;
  const tracks: EpisodeBgmWorkspaceSnapshot["tracks"] = [
    {
      trackId: "bgm_track_01",
      originalFilename: "山雨.wav",
      mediaType: "audio/wav",
      durationFrames: 9_000,
      sampleRateHz: 48_000,
      channels: 2,
      bpm: 96,
      integratedLoudnessLufs: -18,
      waveform: [0.1, 0.4, 0.8, 0.3],
      beats: [{ frame: 0, strength: 1, kind: "downbeat" }],
      sections: [
        { startFrame: 0, endFrame: 9_000, energy: 0.5, label: "full" },
      ],
    },
    {
      trackId: "bgm_track_02",
      originalFilename: "远山.wav",
      mediaType: "audio/wav",
      durationFrames: 6_000,
      sampleRateHz: 48_000,
      channels: 2,
      bpm: 112,
      integratedLoudnessLufs: -20,
      waveform: [0.2, 0.6, 0.9, 0.4],
      beats: [{ frame: 0, strength: 1, kind: "downbeat" }],
      sections: [
        { startFrame: 0, endFrame: 6_000, energy: 0.7, label: "full" },
      ],
    },
  ];
  const clips: EpisodeBgmWorkspaceSnapshot["clips"] = [
    {
      id: "clip_first",
      trackId: "bgm_track_01",
      timelineStartFrame: 0,
      timelineEndFrame: 4_500,
      sourceStartFrame: 0,
      sourceEndFrame: 4_500,
      gainDb: firstClipGainDb,
      loop: false,
    },
    {
      id: "clip_second",
      trackId: "bgm_track_02",
      timelineStartFrame: 4_500,
      timelineEndFrame: 9_000,
      sourceStartFrame: 0,
      sourceEndFrame: 4_500,
      gainDb: -6,
      loop: false,
    },
  ];

  return {
    projectRevision,
    timelineRevision: 7,
    episodeId: "episode_fixture",
    status: "selected",
    fps: 30,
    snapToleranceFrames: 9,
    ducking: {
      enabled: true,
      targetGainDb: -16,
      attackFrames: 6,
      releaseFrames: 12,
    },
    tracks: tracks.slice(0, trackCount),
    clips: clips.slice(0, trackCount),
    roughMix: null,
    problem: null,
  };
}

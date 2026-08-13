import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { expect, test } from "vitest";

import type {
  BgmAnalyzeRequest,
  BgmArtifactStorageAuthority,
  BgmRoughMixRequest,
} from "../../src/bgm/bgm-adapter";
import {
  LocalBgmAdapter as ProductionLocalBgmAdapter,
  type LocalBgmWorkMetrics,
} from "../../src/bgm/local-bgm-adapter";
import { captureStableDirectoryChain } from "../../src/node/stable-directory-chain";
import copy from "../../docs/copy.zh-CN.json";

type TestBgmAnalyzeRequest = Omit<BgmAnalyzeRequest, "storageAuthority"> & {
  storageAuthority?: BgmArtifactStorageAuthority;
};

type TestBgmRoughMixRequest = Omit<
  BgmRoughMixRequest,
  "narration" | "tracks"
> & {
  narration: Omit<
    BgmRoughMixRequest["narration"],
    "storageAuthority"
  > & { storageAuthority?: BgmArtifactStorageAuthority };
  tracks: Array<
    Omit<BgmRoughMixRequest["tracks"][number], "storageAuthority"> & {
      storageAuthority?: BgmArtifactStorageAuthority;
    }
  >;
};

class LocalBgmAdapter extends ProductionLocalBgmAdapter {
  override async analyze(request: TestBgmAnalyzeRequest) {
    return super.analyze({
      ...request,
      storageAuthority:
        request.storageAuthority ??
        (await testStorageAuthority(request.inputPath)),
    });
  }

  override async renderRoughMix(request: TestBgmRoughMixRequest) {
    const productionRequest: BgmRoughMixRequest = {
      ...request,
      narration: {
        ...request.narration,
        storageAuthority:
          request.narration.storageAuthority ??
          (await testStorageAuthority(request.narration.path)),
      },
      tracks: await Promise.all(
        request.tracks.map(async (track) => ({
          ...track,
          storageAuthority:
            track.storageAuthority ??
            (await testStorageAuthority(track.inputPath)),
        })),
      ),
    };
    return super.renderRoughMix(productionRequest);
  }
}

async function testStorageAuthority(
  artifactPath: string,
): Promise<BgmArtifactStorageAuthority> {
  const projectRootPath = dirname(artifactPath);
  return {
    projectRootPath,
    directoryChain: await captureStableDirectoryChain(
      projectRootPath,
      artifactPath,
    ),
  };
}

test("a local PCM WAV click track produces deterministic beats without invented downbeats", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-analysis-"));
  const inputPath = join(rootPath, "120-bpm.wav");
  await writeFile(inputPath, createClickTrackWave({
    durationSeconds: 4,
    bpm: 120,
    sampleRateHz: 48_000,
    channels: 2,
  }));

  const analysis = await new LocalBgmAdapter().analyze({
    inputPath,
    fps: 30,
  });

  expect(analysis).toMatchObject({
    durationFrames: 120,
    sampleRateHz: 48_000,
    channels: 2,
    bpm: 120,
  });
  expect(analysis.beats).toHaveLength(8);
  expect(analysis.beats.map(({ frame }) => frame)).toEqual([
    0, 15, 30, 45, 60, 75, 90, 105,
  ]);
  expect(analysis.beats.every(({ kind }) => kind === "beat")).toBe(true);
  expect(analysis.integratedLoudnessLufs).toBeGreaterThan(-30);
  expect(analysis.integratedLoudnessLufs).toBeLessThan(-10);
  expect(analysis.sections).toEqual([
    {
      startFrame: 0,
      endFrame: 120,
      energy: expect.any(Number),
      label: "稳定",
    },
  ]);
});

test("a repeating four-beat accent provides conservative downbeat phase evidence", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-downbeats-"));
  const inputPath = join(rootPath, "accented-120-bpm.wav");
  await writeFile(inputPath, createClickTrackWave({
    durationSeconds: 8,
    bpm: 120,
    sampleRateHz: 48_000,
    channels: 2,
    accentEveryBeats: 4,
    accentPhase: 1,
  }));

  const analysis = await new LocalBgmAdapter().analyze({
    inputPath,
    fps: 30,
  });

  expect(
    analysis.beats
      .filter(({ kind }) => kind === "downbeat")
      .map(({ frame }) => frame),
  ).toEqual([15, 75, 135, 195]);
  expect(analysis.beats.filter(({ kind }) => kind === "beat")).toHaveLength(12);
});

test("changing click energy produces bounded contiguous sections covering the track", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-sections-"));
  const inputPath = join(rootPath, "energy-sections.wav");
  await writeFile(inputPath, createClickTrackWave({
    durationSeconds: 6,
    bpm: 120,
    sampleRateHz: 48_000,
    channels: 2,
    amplitudeBySecond: [12_000, 12_000, 26_000, 26_000, 12_000, 12_000],
  }));

  const analysis = await new LocalBgmAdapter().analyze({
    inputPath,
    fps: 30,
  });

  expect(analysis.sections.map(({ startFrame, endFrame }) => [
    startFrame,
    endFrame,
  ])).toEqual([
    [0, 60],
    [60, 120],
    [120, 180],
  ]);
  expect(analysis.sections.every(({ energy }) => energy >= 0 && energy <= 1))
    .toBe(true);
  expect(analysis.sections[1]!.energy).toBeGreaterThan(
    analysis.sections[0]!.energy,
  );
  expect(analysis.sections[2]!.energy).toBe(analysis.sections[0]!.energy);
  expect(analysis.sections.map(({ label }) => label)).toEqual([
    copy["rhythm.energy.low"],
    copy["rhythm.energy.high"],
    copy["rhythm.energy.low"],
  ]);
  expect(analysis.waveform).toHaveLength(24);
  expect(analysis.waveform.every((sample) => sample >= 0 && sample <= 1))
    .toBe(true);
  expect(Math.max(...analysis.waveform)).toBe(1);
});

test("rough mixing preserves the exact narration slice while looping and ducking BGM", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-mix-"));
  const narrationPath = join(rootPath, "narration.wav");
  const bgmPath = join(rootPath, "bgm.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: [1_000, 2_000, 3_000, 4_000],
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(bgmPath, createSegmentedConstantWave({
    samplesBySecond: [2_000],
    sampleRateHz: 48_000,
    channels: 2,
  }));

  const output = await new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 30,
      sourceEndFrame: 90,
      storageAuthority: await testStorageAuthority(narrationPath),
    },
    speechRanges: [{ startFrame: 0, endFrame: 30 }],
    durationFrames: 60,
    fps: 30,
    tracks: [await verifiedTrack("artifact_loop", bgmPath)],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 0,
        releaseFrames: 0,
      },
      clips: [{
        id: "bgm_clip_loop",
        artifactId: "artifact_loop",
        timelineStartFrame: 0,
        timelineEndFrame: 60,
        sourceStartFrame: 0,
        sourceEndFrame: 30,
        gainDb: -6,
        loop: true,
      }],
    },
    outputPath,
  });

  const outputBytes = await readFile(outputPath);
  expect(output).toMatchObject({
    audioFile: {
      path: outputPath,
      sha256: createHash("sha256").update(outputBytes).digest("hex"),
      byteLength: outputBytes.byteLength,
    },
    mediaType: "audio/wav",
    durationFrames: 60,
    sampleRateHz: 48_000,
    channels: 2,
  });
  expect(readPcm16Sample(outputBytes, 24_000, 0)).toBe(2_252);
  expect(readPcm16Sample(outputBytes, 72_000, 0)).toBe(4_002);
});

test("rough mixing pads a one-frame decoded narration shortfall with silence", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-narration-tail-padding-"),
  );
  const narrationPath = join(rootPath, "narration.wav");
  const bgmPath = join(rootPath, "bgm.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createConstantWaveForProductionFrames({
    durationFrames: 29,
    sample: 8_000,
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(
    bgmPath,
    createConstantWaveForProductionFrames({
      durationFrames: 30,
      sample: 0,
      sampleRateHz: 48_000,
      channels: 2,
    }),
  );

  await expect(
    new LocalBgmAdapter().renderRoughMix({
      narration: {
        path: narrationPath,
        sha256: createHash("sha256").update(narrationBytes).digest("hex"),
        sourceStartFrame: 0,
        sourceEndFrame: 30,
      },
      speechRanges: [],
      durationFrames: 30,
      fps: 30,
      tracks: [await verifiedTrack("artifact_silent_bgm", bgmPath)],
      mixPlan: {
        snapToleranceFrames: 9,
        ducking: {
          enabled: true,
          targetGainDb: -18,
          attackFrames: 3,
          releaseFrames: 9,
        },
        clips: [
          {
            id: "bgm_clip_silent",
            artifactId: "artifact_silent_bgm",
            timelineStartFrame: 0,
            timelineEndFrame: 30,
            sourceStartFrame: 0,
            sourceEndFrame: 30,
            gainDb: -12,
            loop: false,
          },
        ],
      },
      outputPath,
    }),
  ).resolves.toMatchObject({ durationFrames: 30 });

  const outputBytes = await readFile(outputPath);
  expect(readPcm16Sample(outputBytes, 28 * 1_600, 0)).not.toBe(0);
  expect(readPcm16Sample(outputBytes, 29 * 1_600, 0)).toBe(0);
});

test("rough mixing still rejects a two-frame decoded narration shortfall", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-narration-tail-invalid-"),
  );
  const narrationPath = join(rootPath, "narration.wav");
  const bgmPath = join(rootPath, "bgm.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createConstantWaveForProductionFrames({
    durationFrames: 28,
    sample: 8_000,
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(
    bgmPath,
    createConstantWaveForProductionFrames({
      durationFrames: 30,
      sample: 0,
      sampleRateHz: 48_000,
      channels: 2,
    }),
  );

  await expect(
    new LocalBgmAdapter().renderRoughMix({
      narration: {
        path: narrationPath,
        sha256: createHash("sha256").update(narrationBytes).digest("hex"),
        sourceStartFrame: 0,
        sourceEndFrame: 30,
      },
      speechRanges: [],
      durationFrames: 30,
      fps: 30,
      tracks: [await verifiedTrack("artifact_silent_bgm", bgmPath)],
      mixPlan: {
        snapToleranceFrames: 9,
        ducking: {
          enabled: true,
          targetGainDb: -18,
          attackFrames: 3,
          releaseFrames: 9,
        },
        clips: [
          {
            id: "bgm_clip_silent",
            artifactId: "artifact_silent_bgm",
            timelineStartFrame: 0,
            timelineEndFrame: 30,
            sourceStartFrame: 0,
            sourceEndFrame: 30,
            gainDb: -12,
            loop: false,
          },
        ],
      },
      outputPath,
    }),
  ).rejects.toMatchObject({ code: "bgm.input_invalid", retryable: false });
});

test("rough mixing rejects a decoded narration shortfall just over one frame", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-narration-tail-fractional-invalid-"),
  );
  const narrationPath = join(rootPath, "narration.wav");
  const bgmPath = join(rootPath, "bgm.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createConstantWaveForProductionFrames({
    durationFrames: 28.75,
    sample: 8_000,
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(
    bgmPath,
    createConstantWaveForProductionFrames({
      durationFrames: 30,
      sample: 0,
      sampleRateHz: 48_000,
      channels: 2,
    }),
  );

  await expect(
    new LocalBgmAdapter().renderRoughMix({
      narration: {
        path: narrationPath,
        sha256: createHash("sha256").update(narrationBytes).digest("hex"),
        sourceStartFrame: 0,
        sourceEndFrame: 30,
      },
      speechRanges: [],
      durationFrames: 30,
      fps: 30,
      tracks: [await verifiedTrack("artifact_fractional_silent_bgm", bgmPath)],
      mixPlan: {
        snapToleranceFrames: 9,
        ducking: {
          enabled: true,
          targetGainDb: -18,
          attackFrames: 3,
          releaseFrames: 9,
        },
        clips: [
          {
            id: "bgm_clip_fractional_silent",
            artifactId: "artifact_fractional_silent_bgm",
            timelineStartFrame: 0,
            timelineEndFrame: 30,
            sourceStartFrame: 0,
            sourceEndFrame: 30,
            gainDb: -12,
            loop: false,
          },
        ],
      },
      outputPath,
    }),
  ).rejects.toMatchObject({ code: "bgm.input_invalid", retryable: false });
  await expect(readFile(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("rough mixing renders each loop boundary as an overlapping two-second crossfade", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-crossfade-"));
  const narrationPath = join(rootPath, "narration.wav");
  const bgmPath = join(rootPath, "bgm.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: new Array<number>(6).fill(0),
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(
    bgmPath,
    createSegmentedConstantWave({
      samplesBySecond: [1_000, 2_000, 3_000, 4_000],
      sampleRateHz: 48_000,
      channels: 2,
    }),
  );

  await new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 0,
      sourceEndFrame: 180,
    },
    speechRanges: [],
    durationFrames: 180,
    fps: 30,
    tracks: [await verifiedTrack("artifact_crossfade", bgmPath)],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: [
        {
          id: "bgm_clip_crossfade",
          artifactId: "artifact_crossfade",
          timelineStartFrame: 0,
          timelineEndFrame: 180,
          sourceStartFrame: 0,
          sourceEndFrame: 120,
          gainDb: 0,
          loop: true,
          fadeOutFrames: 60,
        },
      ],
    },
    outputPath,
  });

  const output = await readFile(outputPath);
  expect(readPcm16Sample(output, 24_000, 0)).toBe(1_000);
  expect(readPcm16Sample(output, 120_000, 0)).toBeCloseTo(2_500, -1);
  expect(readPcm16Sample(output, 264_000, 0)).toBeCloseTo(1_000, -1);
  expect(readPcm16Sample(output, 287_999, 0)).toBe(0);
});

test("rough mixing does not decode tracks that are absent from the mix plan", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-unused-track-"));
  const narrationPath = join(rootPath, "narration.wav");
  const usedTrackPath = join(rootPath, "used.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: [1_000],
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(usedTrackPath, createSegmentedConstantWave({
    samplesBySecond: [2_000],
    sampleRateHz: 48_000,
    channels: 2,
  }));

  await expect(new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 0,
      sourceEndFrame: 30,
    },
    speechRanges: [],
    durationFrames: 30,
    fps: 30,
    tracks: [
      await verifiedTrack("artifact_used", usedTrackPath),
      {
        artifactId: "artifact_unused",
        inputPath: join(rootPath, "missing-unused.wav"),
        expectedByteLength: 192_044,
        expectedSha256: "0".repeat(64),
        expectedMediaType: "audio/wav",
        expectedDurationFrames: 30,
        expectedSampleRateHz: 48_000,
        expectedChannels: 2,
      },
    ],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: [{
        id: "bgm_clip_used",
        artifactId: "artifact_used",
        timelineStartFrame: 0,
        timelineEndFrame: 30,
        sourceStartFrame: 0,
        sourceEndFrame: 30,
        gainDb: -6,
        loop: false,
      }],
    },
    outputPath,
  })).resolves.toMatchObject({ durationFrames: 30 });
  await expect(readFile(outputPath)).resolves.toBeInstanceOf(Buffer);
});

test("an oversized aggregate decoded working set fails closed before track reads", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-workset-"));
  const narrationPath = join(rootPath, "narration.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: [0],
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  const tracks: TestBgmRoughMixRequest["tracks"] = Array.from(
    { length: 5 },
    (_, index) => ({
      artifactId: `artifact_oversized_${index}`,
      inputPath: join(rootPath, `missing-${index}.wav`),
      expectedByteLength: 128 * 1024 * 1024,
      expectedSha256: `${index}`.repeat(64),
      expectedMediaType: "audio/wav" as const,
      expectedDurationFrames: 30,
      expectedSampleRateHz: 48_000,
      expectedChannels: 2,
    }),
  );

  await expect(new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 0,
      sourceEndFrame: 30,
    },
    speechRanges: [],
    durationFrames: 30,
    fps: 30,
    tracks,
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: tracks.map((track, index) => ({
        id: `bgm_clip_oversized_${index}`,
        artifactId: track.artifactId,
        timelineStartFrame: 0,
        timelineEndFrame: 30,
        sourceStartFrame: 0,
        sourceEndFrame: 30,
        gainDb: -12,
        loop: false,
      })),
    },
    outputPath,
  })).rejects.toMatchObject({
    code: "bgm.resource_limit",
    retryable: false,
  });
  await expect(readFile(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("small long-form WAV containers reserve canonical decode bytes before track reads", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-wave-workset-"));
  const narrationPath = join(rootPath, "narration.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: [0],
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  const durationFrames = 20_970;
  const tracks: TestBgmRoughMixRequest["tracks"] = Array.from(
    { length: 5 },
    (_, index) => ({
      artifactId: `artifact_long_wave_${index}`,
      inputPath: join(rootPath, `missing-long-${index}.wav`),
      expectedByteLength: 44,
      expectedSha256: `${index + 1}`.repeat(64),
      expectedMediaType: "audio/wav" as const,
      expectedDurationFrames: durationFrames,
      expectedSampleRateHz: 96_000,
      expectedChannels: 6,
    }),
  );

  await expect(new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 0,
      sourceEndFrame: durationFrames,
    },
    speechRanges: [],
    durationFrames,
    fps: 30,
    tracks,
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: tracks.map((track, index) => ({
        id: `bgm_clip_long_wave_${index}`,
        artifactId: track.artifactId,
        timelineStartFrame: 0,
        timelineEndFrame: durationFrames,
        sourceStartFrame: 0,
        sourceEndFrame: durationFrames,
        gainDb: -12,
        loop: false,
      })),
    },
    outputPath,
  })).rejects.toMatchObject({
    code: "bgm.resource_limit",
    retryable: false,
  });
  await expect(readFile(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("compressed input, decoded WAV, and resident tracks share one 512 MiB peak budget", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-transient-peak-"));
  const narrationPath = join(rootPath, "narration.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: [0],
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  const durationFrames = 20_970;
  const tracks: TestBgmRoughMixRequest["tracks"] = Array.from(
    { length: 3 },
    (_, index) => ({
      artifactId: `artifact_compressed_peak_${index}`,
      inputPath: join(rootPath, `missing-${index}.mp3`),
      expectedByteLength: 128 * 1024 * 1024,
      expectedSha256: `${index + 1}`.repeat(64),
      expectedMediaType: "audio/mpeg" as const,
      expectedDurationFrames: durationFrames,
      expectedSampleRateHz: 48_000,
      expectedChannels: 2,
    }),
  );

  await expect(new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 0,
      sourceEndFrame: durationFrames,
    },
    speechRanges: [],
    durationFrames,
    fps: 30,
    tracks,
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: tracks.map((track, index) => ({
        id: `bgm_clip_compressed_peak_${index}`,
        artifactId: track.artifactId,
        timelineStartFrame: 0,
        timelineEndFrame: durationFrames,
        sourceStartFrame: 0,
        sourceEndFrame: durationFrames,
        gainDb: -12,
        loop: false,
      })),
    },
    outputPath,
  })).rejects.toMatchObject({
    code: "bgm.resource_limit",
    retryable: false,
  });
  await expect(readFile(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("rough-mix collection limits fail closed before any file access", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-collections-"));
  const durationFrames = 50_001;
  const track = (index: number): TestBgmRoughMixRequest["tracks"][number] => ({
    artifactId: `artifact_limit_${index}`,
    inputPath: join(rootPath, `missing-track-${index}.wav`),
    expectedByteLength: 192_044,
    expectedSha256: "a".repeat(64),
    expectedMediaType: "audio/wav",
    expectedDurationFrames: durationFrames,
    expectedSampleRateHz: 48_000,
    expectedChannels: 2,
  });
  const clip = (index: number): BgmRoughMixRequest["mixPlan"]["clips"][number] => ({
    id: `bgm_clip_limit_${index}`,
    artifactId: "artifact_limit_0",
    timelineStartFrame: 0,
    timelineEndFrame: 1,
    sourceStartFrame: 0,
    sourceEndFrame: 1,
    gainDb: -12,
    loop: false,
  });
  const base = {
    narration: {
      path: join(rootPath, "missing-narration.wav"),
      sha256: "b".repeat(64),
      sourceStartFrame: 0,
      sourceEndFrame: durationFrames,
    },
    speechRanges: [],
    durationFrames,
    fps: 30 as const,
    tracks: [track(0)],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true as const,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: [clip(0)],
    },
    outputPath: join(rootPath, "rough.wav"),
  } satisfies TestBgmRoughMixRequest;
  const oversized: TestBgmRoughMixRequest[] = [
    {
      ...base,
      tracks: Array.from({ length: 33 }, (_, index) => track(index)),
    },
    {
      ...base,
      mixPlan: {
        ...base.mixPlan,
        clips: Array.from({ length: 129 }, (_, index) => clip(index)),
      },
    },
    {
      ...base,
      speechRanges: Array.from({ length: 50_001 }, (_, frame) => ({
        startFrame: frame,
        endFrame: frame + 1,
      })),
    },
  ];

  for (const request of oversized) {
    await expect(new LocalBgmAdapter().renderRoughMix(request)).rejects
      .toMatchObject({ code: "bgm.input_invalid", retryable: false });
  }
  await expect(readFile(base.outputPath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("an oversized streamed rough-mix output reports the resource limit before file access", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-output-limit-"));
  const durationFrames = 83_887;
  const outputPath = join(rootPath, "rough.wav");

  await expect(new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: join(rootPath, "missing-narration.wav"),
      sha256: "a".repeat(64),
      sourceStartFrame: 0,
      sourceEndFrame: durationFrames,
    },
    speechRanges: [],
    durationFrames,
    fps: 30,
    tracks: [{
      artifactId: "artifact_output_limit",
      inputPath: join(rootPath, "missing-bgm.wav"),
      expectedByteLength: 44,
      expectedSha256: "b".repeat(64),
      expectedMediaType: "audio/wav",
      expectedDurationFrames: durationFrames,
      expectedSampleRateHz: 48_000,
      expectedChannels: 2,
    }],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: [{
        id: "bgm_clip_output_limit",
        artifactId: "artifact_output_limit",
        timelineStartFrame: 0,
        timelineEndFrame: durationFrames,
        sourceStartFrame: 0,
        sourceEndFrame: durationFrames,
        gainDb: -12,
        loop: false,
      }],
    },
    outputPath,
  })).rejects.toMatchObject({
    code: "bgm.resource_limit",
    retryable: false,
  });
  await expect(readFile(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("excessive scheduled loop work reports the resource limit before file access", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-work-limit-"));
  const durationFrames = 9_000;
  const outputPath = join(rootPath, "rough.wav");
  const tracks: TestBgmRoughMixRequest["tracks"] = Array.from(
    { length: 5 },
    (_, index) => ({
      artifactId: `artifact_work_limit_${index}`,
      inputPath: join(rootPath, `missing-${index}.wav`),
      expectedByteLength: 44,
      expectedSha256: `${index + 1}`.repeat(64),
      expectedMediaType: "audio/wav",
      expectedDurationFrames: 30,
      expectedSampleRateHz: 48_000,
      expectedChannels: 2,
    }),
  );

  await expect(new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: join(rootPath, "missing-narration.wav"),
      sha256: "a".repeat(64),
      sourceStartFrame: 0,
      sourceEndFrame: durationFrames,
    },
    speechRanges: [],
    durationFrames,
    fps: 30,
    tracks,
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: tracks.map((track, index) => ({
        id: `bgm_clip_work_limit_${index}`,
        artifactId: track.artifactId,
        timelineStartFrame: 0,
        timelineEndFrame: durationFrames,
        sourceStartFrame: 0,
        sourceEndFrame: 30,
        gainDb: -12,
        loop: true,
      })),
    },
    outputPath,
  })).rejects.toMatchObject({
    code: "bgm.resource_limit",
    retryable: false,
  });
  await expect(readFile(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("loop work budgeting includes overlap-expanded virtual segments", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-expanded-work-limit-"));
  const durationFrames = 40_000;
  const outputPath = join(rootPath, "rough.wav");

  await expect(new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: join(rootPath, "missing-narration.wav"),
      sha256: "a".repeat(64),
      sourceStartFrame: 0,
      sourceEndFrame: durationFrames,
    },
    speechRanges: [],
    durationFrames,
    fps: 30,
    tracks: [{
      artifactId: "artifact_expanded_work_limit",
      inputPath: join(rootPath, "missing-bgm.wav"),
      expectedByteLength: 44,
      expectedSha256: "b".repeat(64),
      expectedMediaType: "audio/wav",
      expectedDurationFrames: 60,
      expectedSampleRateHz: 48_000,
      expectedChannels: 2,
    }],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: [{
        id: "bgm_clip_expanded_work_limit",
        artifactId: "artifact_expanded_work_limit",
        timelineStartFrame: 0,
        timelineEndFrame: durationFrames,
        sourceStartFrame: 0,
        sourceEndFrame: 60,
        gainDb: -12,
        loop: true,
      }],
    },
    outputPath,
  })).rejects.toMatchObject({
    code: "bgm.resource_limit",
    retryable: false,
  });
  await expect(readFile(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("rough mixing revalidates every original BGM identity and metadata field before output", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-identity-"));
  const narrationPath = join(rootPath, "narration.wav");
  const bgmPath = join(rootPath, "bgm.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: [0],
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(bgmPath, createSegmentedConstantWave({
    samplesBySecond: [2_000],
    sampleRateHz: 48_000,
    channels: 2,
  }));
  const expectedTrack = await verifiedTrack("artifact_verified", bgmPath);
  const mismatches: Array<{
    name: string;
    patch: Partial<typeof expectedTrack>;
  }> = [
    { name: "byte-length", patch: { expectedByteLength: expectedTrack.expectedByteLength + 1 } },
    { name: "sha", patch: { expectedSha256: "0".repeat(64) } },
    { name: "media-type", patch: { expectedMediaType: "audio/flac" } },
    { name: "duration", patch: { expectedDurationFrames: 31 } },
    { name: "sample-rate", patch: { expectedSampleRateHz: 44_100 } },
    { name: "channels", patch: { expectedChannels: 1 } },
  ];

  for (const [index, mismatch] of mismatches.entries()) {
    const outputPath = join(rootPath, `rough-${index}-${mismatch.name}.wav`);
    await expect(new LocalBgmAdapter().renderRoughMix({
      narration: {
        path: narrationPath,
        sha256: createHash("sha256").update(narrationBytes).digest("hex"),
        sourceStartFrame: 0,
        sourceEndFrame: 30,
      },
      speechRanges: [],
      durationFrames: 30,
      fps: 30,
      tracks: [{ ...expectedTrack, ...mismatch.patch }],
      mixPlan: {
        snapToleranceFrames: 9,
        ducking: {
          enabled: true,
          targetGainDb: -18,
          attackFrames: 3,
          releaseFrames: 9,
        },
        clips: [{
          id: "bgm_clip_verified",
          artifactId: "artifact_verified",
          timelineStartFrame: 0,
          timelineEndFrame: 30,
          sourceStartFrame: 0,
          sourceEndFrame: 30,
          gainDb: -6,
          loop: false,
        }],
      },
      outputPath,
    })).rejects.toMatchObject({
      code: "bgm.input_invalid",
      retryable: false,
    });
    await expect(readFile(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
  }
});

test("duck attack reaches its target at speech start and release restores afterward", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-duck-envelope-"));
  const narrationPath = join(rootPath, "narration.wav");
  const bgmPath = join(rootPath, "bgm.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: [0, 0, 0, 0],
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(bgmPath, createSegmentedConstantWave({
    samplesBySecond: [10_000, 10_000, 10_000, 10_000],
    sampleRateHz: 48_000,
    channels: 2,
  }));

  await new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 0,
      sourceEndFrame: 120,
    },
    speechRanges: [{ startFrame: 30, endFrame: 60 }],
    durationFrames: 120,
    fps: 30,
    tracks: [await verifiedTrack("artifact_duck", bgmPath)],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -20,
        attackFrames: 30,
        releaseFrames: 30,
      },
      clips: [{
        id: "bgm_clip_duck",
        artifactId: "artifact_duck",
        timelineStartFrame: 0,
        timelineEndFrame: 120,
        sourceStartFrame: 0,
        sourceEndFrame: 120,
        gainDb: 0,
        loop: false,
      }],
    },
    outputPath,
  });

  const outputBytes = await readFile(outputPath);
  const sampleAtProductionFrame = (frame: number) =>
    readPcm16Sample(outputBytes, frame * 1_600, 0);
  expect(sampleAtProductionFrame(0)).toBe(10_000);
  expect(sampleAtProductionFrame(15)).toBe(3_162);
  expect(sampleAtProductionFrame(30)).toBe(1_000);
  expect(sampleAtProductionFrame(60)).toBe(1_000);
  expect(sampleAtProductionFrame(75)).toBe(3_162);
  expect(sampleAtProductionFrame(90)).toBe(10_000);
});

test("overlapping in-phase tracks share one narration-led ducked BGM bus", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-bus-duck-"));
  const narrationPath = join(rootPath, "narration.wav");
  const firstTrackPath = join(rootPath, "first.wav");
  const secondTrackPath = join(rootPath, "second.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: [500, 500, 30_000],
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  for (const trackPath of [firstTrackPath, secondTrackPath]) {
    await writeFile(trackPath, createSegmentedConstantWave({
      samplesBySecond: [3_000, 3_000, 0],
      sampleRateHz: 48_000,
      channels: 2,
    }));
  }

  await new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 0,
      sourceEndFrame: 90,
    },
    speechRanges: [{ startFrame: 30, endFrame: 60 }],
    durationFrames: 90,
    fps: 30,
    tracks: [
      await verifiedTrack("artifact_bus_first", firstTrackPath),
      await verifiedTrack("artifact_bus_second", secondTrackPath),
    ],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 0,
        releaseFrames: 0,
      },
      clips: [
        {
          id: "bgm_clip_bus_first",
          artifactId: "artifact_bus_first",
          timelineStartFrame: 0,
          timelineEndFrame: 90,
          sourceStartFrame: 0,
          sourceEndFrame: 90,
          gainDb: 0,
          loop: false,
        },
        {
          id: "bgm_clip_bus_second",
          artifactId: "artifact_bus_second",
          timelineStartFrame: 0,
          timelineEndFrame: 90,
          sourceStartFrame: 0,
          sourceEndFrame: 90,
          gainDb: 0,
          loop: false,
        },
      ],
    },
    outputPath,
  });

  const outputBytes = await readFile(outputPath);
  const nonSpeechSample = readPcm16Sample(outputBytes, 24_000, 0);
  const speechSample = readPcm16Sample(outputBytes, 72_000, 0);
  const loudNarrationSample = readPcm16Sample(outputBytes, 120_000, 0);
  const quietNarrationSample = loudNarrationSample / 60;
  const nonSpeechMusicBus = nonSpeechSample - quietNarrationSample;
  const duckedMusicBus = speechSample - quietNarrationSample;

  expect(nonSpeechMusicBus / quietNarrationSample).toBeCloseTo(6, 1);
  expect(duckedMusicBus / nonSpeechMusicBus).toBeCloseTo(0.126, 2);
  expect(duckedMusicBus).toBeLessThan(quietNarrationSample);
  expect(maximumPcm16Magnitude(outputBytes)).toBeLessThanOrEqual(29_204);
});

test("rough-mix work stays linear in samples, clips, and narration ranges", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-dense-speech-"));
  const narrationPath = join(rootPath, "narration.wav");
  const bgmPath = join(rootPath, "bgm.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: new Array<number>(2).fill(1_000),
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(bgmPath, createSegmentedConstantWave({
    samplesBySecond: new Array<number>(2).fill(10_000),
    sampleRateHz: 48_000,
    channels: 2,
  }));
  const track = await verifiedTrack("artifact_dense", bgmPath);
  const speechRanges = Array.from({ length: 60 }, (_, frame) => ({
    startFrame: frame,
    endFrame: frame + 1,
  }));
  let observedMetrics: LocalBgmWorkMetrics | null = null;
  await new LocalBgmAdapter({
    onWorkMetrics(metrics) {
      observedMetrics = metrics;
    },
  }).renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 0,
      sourceEndFrame: 60,
    },
    speechRanges,
    durationFrames: 60,
    fps: 30,
    tracks: [track],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -20,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: [{
        id: "bgm_clip_dense",
        artifactId: "artifact_dense",
        timelineStartFrame: 0,
        timelineEndFrame: 60,
        sourceStartFrame: 0,
        sourceEndFrame: 60,
        gainDb: 0,
        loop: false,
      }],
    },
    outputPath,
  });

  const mixPasses = 2;
  const outputSamples = 2 * 48_000 * 2;
  const scheduledClipSamples = outputSamples;
  const linearWorkBudget = mixPasses * (
    outputSamples * 2 +
    scheduledClipSamples +
    2 +
    speechRanges.length
  );
  expect(observedMetrics).not.toBeNull();
  expect(Object.isFrozen(observedMetrics)).toBe(true);
  expect(observedMetrics!.totalWorkUnits).toBe(
    observedMetrics!.sampleWorkUnits +
      observedMetrics!.clipWorkUnits +
      observedMetrics!.rangeWorkUnits,
  );
  expect(observedMetrics!.totalWorkUnits).toBeLessThanOrEqual(
    linearWorkBudget,
  );
  expect(readPcm16Sample(await readFile(outputPath), 48_000, 0)).toBe(2_000);
});

test("a global peak and loudness ceiling prevents flat-topped narration-led mixes", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-ceiling-"));
  const narrationPath = join(rootPath, "narration.wav");
  const bgmPath = join(rootPath, "bgm.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: [24_000, 28_000],
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(bgmPath, createSegmentedConstantWave({
    samplesBySecond: [24_000, 28_000],
    sampleRateHz: 48_000,
    channels: 2,
  }));

  const output = await new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 0,
      sourceEndFrame: 60,
    },
    speechRanges: [{ startFrame: 0, endFrame: 60 }],
    durationFrames: 60,
    fps: 30,
    tracks: [await verifiedTrack("artifact_ceiling", bgmPath)],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -6,
        attackFrames: 0,
        releaseFrames: 0,
      },
      clips: [{
        id: "bgm_clip_ceiling",
        artifactId: "artifact_ceiling",
        timelineStartFrame: 0,
        timelineEndFrame: 60,
        sourceStartFrame: 0,
        sourceEndFrame: 60,
        gainDb: 0,
        loop: false,
      }],
    },
    outputPath,
  });

  const outputBytes = await readFile(outputPath);
  const firstLevel = readPcm16Sample(outputBytes, 24_000, 0);
  const secondLevel = readPcm16Sample(outputBytes, 72_000, 0);
  expect(secondLevel / firstLevel).toBeCloseTo(28 / 24, 3);
  expect(maximumPcm16Magnitude(outputBytes)).toBeLessThanOrEqual(29_204);
  expect(maximumPcm16Magnitude(outputBytes)).toBeLessThan(32_767);
  expect(output.integratedLoudnessLufs).toBeLessThanOrEqual(-12);
  expect(output.durationFrames).toBe(60);
});

test("tool discovery searches trusted install directories outside the GUI PATH", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-gui-path-"));
  const toolDirectory = join(rootPath, "trusted-bin");
  await mkdir(toolDirectory);
  await createFixtureAudioTool(
    join(toolDirectory, "ffmpeg"),
    'process.stdout.write("ffmpeg version fixture-8.0\\n");',
  );
  await createFixtureAudioTool(
    join(toolDirectory, "ffprobe"),
    'process.stdout.write("ffprobe version fixture-8.0\\n");',
  );

  const adapter = await LocalBgmAdapter.discover({
    environment: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    searchDirectories: [toolDirectory],
    workingDirectory: rootPath,
    preflightTimeoutMs: 8_000,
  });

  expect(adapter.analysisVersion).toMatch(/^local-pcm-v1\+[a-f0-9]{16}$/u);
});

test("a short preflight deadline does not shorten the runtime decode budget", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-timeouts-"));
  const toolDirectory = join(rootPath, "bin");
  await mkdir(toolDirectory);
  const decodedWave = createClickTrackWave({
    durationSeconds: 2,
    bpm: 120,
    sampleRateHz: 48_000,
    channels: 2,
  });
  await createFixtureAudioTool(
    join(toolDirectory, "ffmpeg"),
    `
      if (process.argv[2] === "-version") {
        process.stdout.write("ffmpeg version fixture-8.0\\n");
      } else {
        setTimeout(() => require("node:fs").writeFileSync(
          process.argv.at(-1),
          Buffer.from(${JSON.stringify(decodedWave.toString("base64"))}, "base64"),
        ), 9_000);
      }
    `,
  );
  await createFixtureAudioTool(
    join(toolDirectory, "ffprobe"),
    `
      if (process.argv[2] === "-version") {
        process.stdout.write("ffprobe version fixture-8.0\\n");
      } else {
        process.stdout.write(JSON.stringify({
          streams: [{ codec_type: "audio", sample_rate: "48000", channels: 2, duration: "2" }],
          format: { duration: "2" },
        }));
      }
    `,
  );
  const inputPath = join(rootPath, "fixture.mp3");
  await writeFile(inputPath, Buffer.from("compressed fixture", "utf8"));
  const adapter = await LocalBgmAdapter.discover({
    environment: { PATH: toolDirectory },
    workingDirectory: rootPath,
    preflightTimeoutMs: 8_000,
    operationTimeoutMs: 15_000,
  });

  await expect(adapter.analyze({
    inputPath,
    fps: 30,
    storageAuthority: await testStorageAuthority(inputPath),
  })).resolves.toMatchObject({
    durationFrames: 60,
    bpm: 120,
  });
}, 25_000);

test("discovered ffmpeg tools decode a compressed track before deterministic analysis", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-tools-"));
  const toolDirectory = join(rootPath, "bin");
  await mkdir(toolDirectory);
  const decodedWave = createClickTrackWave({
    durationSeconds: 4,
    bpm: 120,
    sampleRateHz: 48_000,
    channels: 2,
  });
  await createFixtureAudioTool(
    join(toolDirectory, "ffmpeg"),
    `
      if (process.argv[2] === "-version") {
        process.stdout.write("ffmpeg version fixture-8.0\\n");
      } else {
        const fileSizeIndex = process.argv.indexOf("-fs");
        if (
          fileSizeIndex < 0 ||
          process.argv[fileSizeIndex + 1] !== String(128 * 1024 * 1024)
        ) {
          process.stderr.write("missing bounded decoded output\\n");
          process.exit(64);
        }
        require("node:fs").writeFileSync(
          process.argv.at(-1),
          Buffer.from(${JSON.stringify(decodedWave.toString("base64"))}, "base64"),
        );
      }
    `,
  );
  await createFixtureAudioTool(
    join(toolDirectory, "ffprobe"),
    `
      if (process.argv[2] === "-version") {
        process.stdout.write("ffprobe version fixture-8.0\\n");
      } else {
        process.stdout.write(JSON.stringify({
          streams: [{ codec_type: "audio", sample_rate: "48000", channels: 2, duration: "4" }],
          format: { duration: "4" },
        }));
      }
    `,
  );
  const inputPath = join(rootPath, "fixture.flac");
  await writeFile(inputPath, Buffer.from("fLaCfixture", "ascii"));

  const adapter = await LocalBgmAdapter.discover({
    environment: { ...process.env, PATH: toolDirectory },
    workingDirectory: rootPath,
    timeoutMs: 2_000,
  });
  const analysis = await adapter.analyze({
    inputPath,
    fps: 30,
    storageAuthority: await testStorageAuthority(inputPath),
  });

  expect(adapter.analysisVersion).toMatch(/^local-pcm-v1\+[a-f0-9]{16}$/u);
  expect(adapter.analysisVersion).not.toContain(rootPath);
  expect(analysis).toMatchObject({
    durationFrames: 120,
    sampleRateHz: 48_000,
    channels: 2,
    bpm: 120,
  });
  expect(analysis.beats.every(({ kind }) => kind === "beat")).toBe(true);
});

test.each([
  { name: "24-bit PCM", encoding: 1, bitsPerSample: 24, channels: 2 },
  { name: "32-bit float", encoding: 3, bitsPerSample: 32, channels: 2 },
  { name: "six-channel PCM16", encoding: 1, bitsPerSample: 16, channels: 6 },
])("a supported $name WAV is normalized through ffmpeg before analysis", async ({
  encoding,
  bitsPerSample,
  channels,
}) => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-wave-normalize-"));
  const toolDirectory = join(rootPath, "bin");
  await mkdir(toolDirectory);
  const decodedWave = createClickTrackWave({
    durationSeconds: 4,
    bpm: 120,
    sampleRateHz: 48_000,
    channels: 2,
  });
  await createFixtureAudioTool(
    join(toolDirectory, "ffmpeg"),
    `
      if (process.argv[2] === "-version") {
        process.stdout.write("ffmpeg version fixture-8.0\\n");
      } else {
        require("node:fs").writeFileSync(
          process.argv.at(-1),
          Buffer.from(${JSON.stringify(decodedWave.toString("base64"))}, "base64"),
        );
      }
    `,
  );
  await createFixtureAudioTool(
    join(toolDirectory, "ffprobe"),
    `
      if (process.argv[2] === "-version") {
        process.stdout.write("ffprobe version fixture-8.0\\n");
      } else {
        process.stdout.write(JSON.stringify({
          streams: [{
            codec_type: "audio",
            sample_rate: "96000",
            channels: ${channels},
            duration: "4",
          }],
          format: { duration: "4" },
        }));
      }
    `,
  );
  const inputPath = join(rootPath, "fixture.wav");
  await writeFile(inputPath, createWaveFixture({
    encoding,
    bitsPerSample,
    channels,
    sampleRateHz: 96_000,
  }));
  const adapter = await LocalBgmAdapter.discover({
    environment: { ...process.env, PATH: toolDirectory },
    workingDirectory: rootPath,
    timeoutMs: 2_000,
  });

  await expect(adapter.analyze({
    inputPath,
    fps: 30,
    storageAuthority: await testStorageAuthority(inputPath),
  })).resolves.toMatchObject({
    durationFrames: 120,
    sampleRateHz: 96_000,
    channels,
    bpm: 120,
  });
});

test("a supported non-PCM16 WAV without ffmpeg reports the missing tool", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-wave-tools-"));
  const inputPath = join(rootPath, "fixture.wav");
  await writeFile(inputPath, createWaveFixture({
    encoding: 1,
    bitsPerSample: 24,
    channels: 2,
    sampleRateHz: 48_000,
  }));

  await expect(new LocalBgmAdapter().analyze({
    inputPath,
    fps: 30,
  })).rejects.toMatchObject({
    code: "bgm.tools_missing",
    retryable: false,
  });
});

test("rough mixing decodes compressed narration and BGM through the preflighted tools", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-compressed-mix-"));
  const toolDirectory = join(rootPath, "bin");
  await mkdir(toolDirectory);
  const narrationWave = createSegmentedConstantWave({
    samplesBySecond: [1_000, 2_000, 3_000, 4_000],
    sampleRateHz: 48_000,
    channels: 2,
  });
  const bgmWave = createSegmentedConstantWave({
    samplesBySecond: [2_000],
    sampleRateHz: 48_000,
    channels: 2,
  });
  await createFixtureAudioTool(
    join(toolDirectory, "ffmpeg"),
    `
      if (process.argv[2] === "-version") {
        process.stdout.write("ffmpeg version fixture-8.0\\n");
      } else {
        const fs = require("node:fs");
        const input = process.argv[process.argv.indexOf("-i") + 1];
        const kind = fs.readFileSync(input, "utf8");
        fs.writeFileSync(
          process.argv.at(-1),
          Buffer.from(
            kind === "narration"
              ? ${JSON.stringify(narrationWave.toString("base64"))}
              : ${JSON.stringify(bgmWave.toString("base64"))},
            "base64",
          ),
        );
      }
    `,
  );
  await createFixtureAudioTool(
    join(toolDirectory, "ffprobe"),
    `
      if (process.argv[2] === "-version") {
        process.stdout.write("ffprobe version fixture-8.0\\n");
      } else {
        const fs = require("node:fs");
        const kind = fs.readFileSync(process.argv.at(-1), "utf8");
        const duration = kind === "narration" ? "4" : "1";
        process.stdout.write(JSON.stringify({
          streams: [{ codec_type: "audio", sample_rate: "48000", channels: 2, duration }],
          format: { duration },
        }));
      }
    `,
  );
  const narrationPath = join(rootPath, "narration.mp3");
  const bgmPath = join(rootPath, "bgm.flac");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = Buffer.from("narration", "utf8");
  await writeFile(narrationPath, narrationBytes);
  await writeFile(bgmPath, Buffer.from("fLaCbgm", "ascii"));
  const adapter = await LocalBgmAdapter.discover({
    environment: { ...process.env, PATH: toolDirectory },
    workingDirectory: rootPath,
    timeoutMs: 2_000,
  });

  await adapter.renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 30,
      sourceEndFrame: 90,
      storageAuthority: await testStorageAuthority(narrationPath),
    },
    speechRanges: [{ startFrame: 0, endFrame: 30 }],
    durationFrames: 60,
    fps: 30,
    tracks: [await verifiedTrack("artifact_compressed", bgmPath, {
      mediaType: "audio/flac",
      durationFrames: 30,
      sampleRateHz: 48_000,
      channels: 2,
    })],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 0,
        releaseFrames: 0,
      },
      clips: [{
        id: "bgm_clip_compressed",
        artifactId: "artifact_compressed",
        timelineStartFrame: 0,
        timelineEndFrame: 60,
        sourceStartFrame: 0,
        sourceEndFrame: 30,
        gainDb: -6,
        loop: true,
      }],
    },
    outputPath,
  });

  const outputBytes = await readFile(outputPath);
  expect(readPcm16Sample(outputBytes, 24_000, 0)).toBe(2_252);
  expect(readPcm16Sample(outputBytes, 72_000, 0)).toBe(4_002);
});

test("rough mixing uses the precise compressed presentation duration before padding codec delay", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-compressed-presentation-tail-"),
  );
  const toolDirectory = join(rootPath, "bin");
  await mkdir(toolDirectory);
  const narrationWave = createConstantWaveForProductionFrames({
    durationFrames: 28.75,
    sample: 8_000,
    sampleRateHz: 48_000,
    channels: 2,
  });
  const bgmWave = createConstantWaveForProductionFrames({
    durationFrames: 30,
    sample: 0,
    sampleRateHz: 48_000,
    channels: 2,
  });
  await createFixtureAudioTool(
    join(toolDirectory, "ffmpeg"),
    `
      if (process.argv[2] === "-version") {
        process.stdout.write("ffmpeg version fixture-8.0\\n");
      } else {
        const fs = require("node:fs");
        const input = process.argv[process.argv.indexOf("-i") + 1];
        const kind = fs.readFileSync(input, "utf8");
        fs.writeFileSync(
          process.argv.at(-1),
          Buffer.from(
            kind === "narration"
              ? ${JSON.stringify(narrationWave.toString("base64"))}
              : ${JSON.stringify(bgmWave.toString("base64"))},
            "base64",
          ),
        );
      }
    `,
  );
  await createFixtureAudioTool(
    join(toolDirectory, "ffprobe"),
    `
      if (process.argv[2] === "-version") {
        process.stdout.write("ffprobe version fixture-8.0\\n");
      } else {
        const fs = require("node:fs");
        const kind = fs.readFileSync(process.argv.at(-1), "utf8");
        const duration = kind === "narration" ? "0.975" : "1";
        process.stdout.write(JSON.stringify({
          streams: [{
            codec_type: "audio",
            sample_rate: "48000",
            channels: 2,
            duration,
            start_time: kind === "narration" ? "0.016667" : "0",
          }],
          format: { duration, start_time: "0" },
        }));
      }
    `,
  );
  const narrationPath = join(rootPath, "narration.mp3");
  const bgmPath = join(rootPath, "bgm.flac");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = Buffer.from("narration", "utf8");
  await writeFile(narrationPath, narrationBytes);
  await writeFile(bgmPath, Buffer.from("fLaCbgm", "ascii"));
  const adapter = await LocalBgmAdapter.discover({
    environment: { ...process.env, PATH: toolDirectory },
    workingDirectory: rootPath,
    timeoutMs: 2_000,
  });

  await expect(adapter.renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 0,
      sourceEndFrame: 30,
      storageAuthority: await testStorageAuthority(narrationPath),
    },
    speechRanges: [],
    durationFrames: 30,
    fps: 30,
    tracks: [await verifiedTrack("artifact_compressed_tail", bgmPath, {
      mediaType: "audio/flac",
      durationFrames: 30,
      sampleRateHz: 48_000,
      channels: 2,
    })],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: [{
        id: "bgm_clip_compressed_tail",
        artifactId: "artifact_compressed_tail",
        timelineStartFrame: 0,
        timelineEndFrame: 30,
        sourceStartFrame: 0,
        sourceEndFrame: 30,
        gainDb: -12,
        loop: false,
      }],
    },
    outputPath,
  })).resolves.toMatchObject({ durationFrames: 30 });

  const outputBytes = await readFile(outputPath);
  expect(readPcm16Sample(outputBytes, 28 * 1_600, 0)).not.toBe(0);
  expect(readPcm16Sample(outputBytes, 29 * 1_600, 0)).toBe(0);
});

test("overlapping BGM clips preserve symmetric endpoints under the mix ceiling", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-crossfade-"));
  const narrationPath = join(rootPath, "narration.wav");
  const firstTrackPath = join(rootPath, "first.wav");
  const secondTrackPath = join(rootPath, "second.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: [0, 0],
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(firstTrackPath, createSegmentedConstantWave({
    samplesBySecond: [30_000, 30_000],
    sampleRateHz: 48_000,
    channels: 2,
  }));
  await writeFile(secondTrackPath, createSegmentedConstantWave({
    samplesBySecond: [-30_000],
    sampleRateHz: 48_000,
    channels: 2,
  }));

  await new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 0,
      sourceEndFrame: 60,
    },
    speechRanges: [],
    durationFrames: 60,
    fps: 30,
    tracks: [
      await verifiedTrack("artifact_first", firstTrackPath),
      await verifiedTrack("artifact_second", secondTrackPath),
    ],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: [
        {
          id: "bgm_clip_first",
          artifactId: "artifact_first",
          timelineStartFrame: 0,
          timelineEndFrame: 60,
          sourceStartFrame: 0,
          sourceEndFrame: 60,
          gainDb: 0,
          loop: false,
          fadeOutFrames: 30,
        },
        {
          id: "bgm_clip_second",
          artifactId: "artifact_second",
          timelineStartFrame: 30,
          timelineEndFrame: 60,
          sourceStartFrame: 0,
          sourceEndFrame: 30,
          gainDb: 0,
          loop: false,
          fadeInFrames: 30,
        },
      ],
    },
    outputPath,
  });

  const outputBytes = await readFile(outputPath);
  const firstEndpoint = readPcm16Sample(outputBytes, 48_000, 0);
  const secondEndpoint = readPcm16Sample(outputBytes, 95_999, 0);
  expect(firstEndpoint).toBeGreaterThan(0);
  expect(Math.abs(readPcm16Sample(outputBytes, 72_000, 0))).toBeLessThanOrEqual(1);
  expect(secondEndpoint).toBe(-firstEndpoint);
  expect(maximumPcm16Magnitude(outputBytes)).toBeLessThanOrEqual(29_204);
});

test("rough mixing rejects a trim that exceeds the re-decoded track duration", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-bounds-"));
  const narrationPath = join(rootPath, "narration.wav");
  const bgmPath = join(rootPath, "short-bgm.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: [0, 0],
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(bgmPath, createSegmentedConstantWave({
    samplesBySecond: [2_000],
    sampleRateHz: 48_000,
    channels: 2,
  }));

  await expect(new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 0,
      sourceEndFrame: 60,
    },
    speechRanges: [],
    durationFrames: 60,
    fps: 30,
    tracks: [await verifiedTrack("artifact_short", bgmPath)],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: [{
        id: "bgm_clip_out_of_bounds",
        artifactId: "artifact_short",
        timelineStartFrame: 0,
        timelineEndFrame: 60,
        sourceStartFrame: 0,
        sourceEndFrame: 60,
        gainDb: 0,
        loop: false,
      }],
    },
    outputPath,
  })).rejects.toMatchObject({
    code: "bgm.input_invalid",
    retryable: false,
  });
  await expect(readFile(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("a successful decoder cannot leave a descendant holding the operation open", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-process-group-"));
  const toolDirectory = join(rootPath, "bin");
  await mkdir(toolDirectory);
  const decodedWave = createClickTrackWave({
    durationSeconds: 2,
    bpm: 120,
    sampleRateHz: 48_000,
    channels: 2,
  });
  await createFixtureAudioTool(
    join(toolDirectory, "ffmpeg"),
    `
      if (process.argv[2] === "-version") {
        process.stdout.write("ffmpeg version fixture-8.0\\n");
      } else {
        const child = require("node:child_process").spawn(
          process.execPath,
          ["-e", "setInterval(() => {}, 1000)"],
          { stdio: ["ignore", "inherit", "inherit"] },
        );
        child.unref();
        require("node:fs").writeFileSync(
          process.argv.at(-1),
          Buffer.from(${JSON.stringify(decodedWave.toString("base64"))}, "base64"),
        );
      }
    `,
  );
  await createFixtureAudioTool(
    join(toolDirectory, "ffprobe"),
    `
      if (process.argv[2] === "-version") {
        process.stdout.write("ffprobe version fixture-8.0\\n");
      } else {
        process.stdout.write(JSON.stringify({
          streams: [{ codec_type: "audio", sample_rate: "48000", channels: 2, duration: "2" }],
          format: { duration: "2" },
        }));
      }
    `,
  );
  const inputPath = join(rootPath, "fixture.mp3");
  await writeFile(inputPath, Buffer.from("compressed fixture", "utf8"));
  const adapter = await LocalBgmAdapter.discover({
    environment: { ...process.env, PATH: toolDirectory },
    workingDirectory: rootPath,
    timeoutMs: 1_000,
  });

  await expect(adapter.analyze({
    inputPath,
    fps: 30,
    storageAuthority: await testStorageAuthority(inputPath),
  })).resolves.toMatchObject({
    durationFrames: 60,
    bpm: 120,
  });
});

test("rough mixing rejects a negative Narration Master slice before creating output", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-narration-bounds-"));
  const narrationPath = join(rootPath, "narration.wav");
  const bgmPath = join(rootPath, "bgm.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: [1_000, 2_000],
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(bgmPath, createSegmentedConstantWave({
    samplesBySecond: [2_000],
    sampleRateHz: 48_000,
    channels: 2,
  }));

  await expect(new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: -30,
      sourceEndFrame: 30,
    },
    speechRanges: [],
    durationFrames: 60,
    fps: 30,
    tracks: [await verifiedTrack("artifact_track", bgmPath)],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: [{
        id: "bgm_clip_track",
        artifactId: "artifact_track",
        timelineStartFrame: 0,
        timelineEndFrame: 60,
        sourceStartFrame: 0,
        sourceEndFrame: 30,
        gainDb: -6,
        loop: true,
      }],
    },
    outputPath,
  })).rejects.toMatchObject({
    code: "bgm.input_invalid",
    retryable: false,
  });
  await expect(readFile(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("cancellation is retryable and is not misreported as invalid audio", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-cancel-"));
  const inputPath = join(rootPath, "track.wav");
  await writeFile(inputPath, createClickTrackWave({
    durationSeconds: 2,
    bpm: 120,
    sampleRateHz: 48_000,
    channels: 2,
  }));
  const adapter = new LocalBgmAdapter();
  adapter.cancel();

  await expect(adapter.analyze({ inputPath, fps: 30 })).rejects.toMatchObject({
    code: "bgm.analysis_failed",
    retryable: true,
  });
});

test("in-progress PCM analysis yields to cancellation", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-analysis-cancel-"));
  const inputPath = join(rootPath, "long-track.wav");
  await writeFile(inputPath, createClickTrackWave({
    durationSeconds: 120,
    bpm: 120,
    sampleRateHz: 48_000,
    channels: 2,
  }));
  const adapter = new LocalBgmAdapter();
  const analysis = adapter.analyze({ inputPath, fps: 30 });

  await new Promise((resolve) => setTimeout(resolve, 50));
  adapter.cancel();

  await expect(analysis).rejects.toMatchObject({
    code: "bgm.analysis_failed",
    retryable: true,
  });
}, 5_000);

test("an in-progress rough mix can be cancelled without leaving partial output", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-mix-cancel-"));
  const narrationPath = join(rootPath, "narration.wav");
  const bgmPath = join(rootPath, "bgm.wav");
  const outputPath = join(rootPath, "rough.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: new Array<number>(5).fill(0),
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(bgmPath, createSegmentedConstantWave({
    samplesBySecond: new Array<number>(5).fill(10_000),
    sampleRateHz: 48_000,
    channels: 2,
  }));
  const adapter = new LocalBgmAdapter();
  const track = await verifiedTrack("artifact_cancel", bgmPath);
  const rendering = adapter.renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 0,
      sourceEndFrame: 150,
    },
    speechRanges: [],
    durationFrames: 150,
    fps: 30,
    tracks: [track],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: Array.from({ length: 128 }, (_, index) => ({
        id: `bgm_clip_cancel_${index}`,
        artifactId: track.artifactId,
        timelineStartFrame: 0,
        timelineEndFrame: 150,
        sourceStartFrame: 0,
        sourceEndFrame: 150,
        gainDb: -60,
        loop: false,
      })),
    },
    outputPath,
  });

  await new Promise((resolve) => setTimeout(resolve, 50));
  adapter.cancel();

  await expect(rendering).rejects.toMatchObject({
    code: "bgm.mix_failed",
    retryable: true,
  });
  await expect(readFile(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
}, 5_000);

test("rough-mix cleanup preserves a path that replaced the created output", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-output-race-"));
  const narrationPath = join(rootPath, "narration.wav");
  const bgmPath = join(rootPath, "bgm.wav");
  const outputPath = join(rootPath, "rough.wav");
  const displacedPath = join(rootPath, "displaced.wav");
  const narrationBytes = createSegmentedConstantWave({
    samplesBySecond: [0, 0],
    sampleRateHz: 48_000,
    channels: 2,
  });
  await writeFile(narrationPath, narrationBytes);
  await writeFile(bgmPath, createSegmentedConstantWave({
    samplesBySecond: [1_000, 1_000],
    sampleRateHz: 48_000,
    channels: 2,
  }));
  const track = await verifiedTrack("artifact_output_race", bgmPath);
  const rendering = new LocalBgmAdapter().renderRoughMix({
    narration: {
      path: narrationPath,
      sha256: createHash("sha256").update(narrationBytes).digest("hex"),
      sourceStartFrame: 0,
      sourceEndFrame: 60,
    },
    speechRanges: [],
    durationFrames: 60,
    fps: 30,
    tracks: [track],
    mixPlan: {
      snapToleranceFrames: 9,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: Array.from({ length: 32 }, (_, index) => ({
        id: `bgm_clip_output_race_${index}`,
        artifactId: track.artifactId,
        timelineStartFrame: 0,
        timelineEndFrame: 60,
        sourceStartFrame: 0,
        sourceEndFrame: 60,
        gainDb: -60,
        loop: false,
      })),
    },
    outputPath,
  });

  for (;;) {
    try {
      await rename(outputPath, displacedPath);
      break;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        throw error;
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  const replacement = Buffer.from("replacement output", "utf8");
  await writeFile(outputPath, replacement);

  await expect(rendering).rejects.toMatchObject({
    code: "bgm.mix_failed",
    retryable: false,
  });
  await expect(readFile(outputPath)).resolves.toEqual(replacement);
}, 5_000);

function createClickTrackWave(options: {
  durationSeconds: number;
  bpm: number;
  sampleRateHz: number;
  channels: number;
  accentEveryBeats?: number;
  accentPhase?: number;
  amplitudeBySecond?: readonly number[];
}): Buffer {
  const sampleFrames = options.durationSeconds * options.sampleRateHz;
  const bytesPerSample = 2;
  const blockAlign = options.channels * bytesPerSample;
  const pcm = Buffer.alloc(sampleFrames * blockAlign);
  const samplesPerBeat = (options.sampleRateHz * 60) / options.bpm;
  const clickSamples = Math.floor(options.sampleRateHz / 100);

  for (let sampleFrame = 0; sampleFrame < sampleFrames; sampleFrame += 1) {
    const phase = sampleFrame % samplesPerBeat;
    const beatIndex = Math.floor(sampleFrame / samplesPerBeat);
    const accented =
      options.accentEveryBeats !== undefined &&
      beatIndex % options.accentEveryBeats === (options.accentPhase ?? 0);
    const amplitude = options.amplitudeBySecond?.[
      Math.floor(sampleFrame / options.sampleRateHz)
    ] ?? (options.accentEveryBeats === undefined
      ? 26_000
      : accented
        ? 26_000
        : 12_000);
    const sample = phase < clickSamples
      ? Math.round(amplitude * (1 - phase / clickSamples))
      : 0;
    for (let channel = 0; channel < options.channels; channel += 1) {
      pcm.writeInt16LE(sample, (sampleFrame * options.channels + channel) * 2);
    }
  }

  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.byteLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(options.channels, 22);
  header.writeUInt32LE(options.sampleRateHz, 24);
  header.writeUInt32LE(options.sampleRateHz * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([header, pcm]);
}

function createSegmentedConstantWave(options: {
  samplesBySecond: number[];
  sampleRateHz: number;
  channels: number;
}): Buffer {
  const sampleFrames = options.samplesBySecond.length * options.sampleRateHz;
  const pcm = Buffer.alloc(sampleFrames * options.channels * 2);
  for (let sampleFrame = 0; sampleFrame < sampleFrames; sampleFrame += 1) {
    const value = options.samplesBySecond[
      Math.floor(sampleFrame / options.sampleRateHz)
    ] ?? 0;
    for (let channel = 0; channel < options.channels; channel += 1) {
      pcm.writeInt16LE(value, (sampleFrame * options.channels + channel) * 2);
    }
  }
  const header = Buffer.alloc(44);
  const blockAlign = options.channels * 2;
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.byteLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(options.channels, 22);
  header.writeUInt32LE(options.sampleRateHz, 24);
  header.writeUInt32LE(options.sampleRateHz * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([header, pcm]);
}

function createConstantWaveForProductionFrames(options: {
  durationFrames: number;
  sample: number;
  sampleRateHz: number;
  channels: number;
}): Buffer {
  const sampleFrames = options.durationFrames * options.sampleRateHz / 30;
  const pcm = Buffer.alloc(sampleFrames * options.channels * 2);
  for (let sampleFrame = 0; sampleFrame < sampleFrames; sampleFrame += 1) {
    for (let channel = 0; channel < options.channels; channel += 1) {
      pcm.writeInt16LE(
        options.sample,
        (sampleFrame * options.channels + channel) * 2,
      );
    }
  }
  const header = Buffer.alloc(44);
  const blockAlign = options.channels * 2;
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.byteLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(options.channels, 22);
  header.writeUInt32LE(options.sampleRateHz, 24);
  header.writeUInt32LE(options.sampleRateHz * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([header, pcm]);
}

function createWaveFixture(options: {
  encoding: number;
  bitsPerSample: number;
  channels: number;
  sampleRateHz: number;
}): Buffer {
  const bytesPerSample = options.bitsPerSample / 8;
  const blockAlign = options.channels * bytesPerSample;
  const pcm = Buffer.alloc(blockAlign);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.byteLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(options.encoding, 20);
  header.writeUInt16LE(options.channels, 22);
  header.writeUInt32LE(options.sampleRateHz, 24);
  header.writeUInt32LE(options.sampleRateHz * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(options.bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([header, pcm]);
}

function readPcm16Sample(
  wave: Buffer,
  sampleFrame: number,
  channel: number,
): number {
  const channels = wave.readUInt16LE(22);
  return wave.readInt16LE(44 + (sampleFrame * channels + channel) * 2);
}

function maximumPcm16Magnitude(wave: Buffer): number {
  let maximum = 0;
  for (let offset = 44; offset < wave.byteLength; offset += 2) {
    maximum = Math.max(maximum, Math.abs(wave.readInt16LE(offset)));
  }
  return maximum;
}

async function verifiedTrack(
  artifactId: string,
  inputPath: string,
  metadata: {
    mediaType: BgmRoughMixRequest["tracks"][number]["expectedMediaType"];
    durationFrames: number;
    sampleRateHz: number;
    channels: number;
  } | undefined = undefined,
): Promise<BgmRoughMixRequest["tracks"][number]> {
  const bytes = await readFile(inputPath);
  const channels = metadata?.channels ?? bytes.readUInt16LE(22);
  const sampleRateHz = metadata?.sampleRateHz ?? bytes.readUInt32LE(24);
  const sampleFrames = metadata === undefined
    ? bytes.readUInt32LE(40) / (channels * 2)
    : 0;
  return {
    artifactId,
    inputPath,
    expectedByteLength: bytes.byteLength,
    expectedSha256: createHash("sha256").update(bytes).digest("hex"),
    expectedMediaType: metadata?.mediaType ?? "audio/wav",
    expectedDurationFrames: metadata?.durationFrames ?? Math.round(
      sampleFrames * 30 / sampleRateHz,
    ),
    expectedSampleRateHz: sampleRateHz,
    expectedChannels: channels,
    storageAuthority: await testStorageAuthority(inputPath),
  };
}

async function createFixtureAudioTool(path: string, body: string): Promise<void> {
  await writeFile(path, `#!${process.execPath}\n${body}`, { mode: 0o700 });
  await chmod(path, 0o700);
}

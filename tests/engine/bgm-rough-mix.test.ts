import { createHash } from "node:crypto";
import {
  cp,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import * as boundedRegularFile from "../../src/node/bounded-regular-file";
import type {
  BatchAgentResolveRequest,
  BatchAgentRunRequest,
  BatchAgentRunner,
} from "../../src/agents/batch-agent-runner";
import {
  BgmAdapterProblem,
  type BgmAdapter,
  type BgmRoughMixRequest,
} from "../../src/bgm/bgm-adapter";
import { LocalBgmAdapter } from "../../src/bgm/local-bgm-adapter";
import { createProductionEngine } from "../../src/engine/create-production-engine";
import { FakeAsyncNarrationAdapter } from "../../src/narration/fake-narration-adapter";
import { DagStateStore } from "../../src/project-store/dag-state-store";
import {
  ProjectStore,
  type BgmAudioStorageWorkObservation,
  type ProjectStoreFileSystemBoundary,
} from "../../src/project-store/project-store";

const temporaryRoots: string[] = [];
const engines: Array<ReturnType<typeof createProductionEngine>> = [];

function episodeBgmAudioStageDirectory(
  packagePath: string,
  episodeId: string,
): string {
  return join(
    packagePath,
    "episodes",
    episodeId,
    "bgm",
    ".bgm-audio-stages",
  );
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.allSettled(
    engines.splice(0).map((engine) =>
      engine.execute({
        type: "project.close",
        commandId: "command_close_bgm_fixture",
      }),
    ),
  );
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("an empty episode adopts the packaged default BGM exactly once", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-default-bgm-"));
  temporaryRoots.push(rootPath);
  const defaultBgmPath = join(rootPath, "古风静态漫bgm.wav");
  await writeFile(defaultBgmPath, deterministicWaveFixture(4_560));
  const analyze = vi.fn(async () =>
    bgmTrackAnalysisFixture(4_560, 96, -19),
  );
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-default-bgm-v1",
    analyze,
    async renderRoughMix() {
      throw new Error("The default-selection test does not render a mix.");
    },
  };
  const { engine, episodeId } = await createCompiledEpisodeFixture(
    rootPath,
    bgmAdapter,
    undefined,
    { defaultBgmSourcePath: defaultBgmPath },
  );
  const empty = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });

  await engine.execute({
    type: "episode.bgm.default.ensure",
    commandId: "command_ensure_default_bgm",
    input: {
      episodeId,
      expectedProjectRevision: empty.projectRevision,
      expectedTimelineRevision: empty.timelineRevision,
    },
  });

  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  expect(selected).toMatchObject({
    status: "selected",
    tracks: [{ originalFilename: "古风静态漫bgm.wav", durationFrames: 4_560 }],
    clips: [
      {
        timelineStartFrame: 0,
        timelineEndFrame: 9_300,
        sourceStartFrame: 0,
        sourceEndFrame: 4_560,
        loop: true,
        fadeOutFrames: 60,
      },
    ],
  });

  await engine.execute({
    type: "episode.bgm.default.ensure",
    commandId: "command_ensure_default_bgm_again",
    input: {
      episodeId,
      expectedProjectRevision: selected.projectRevision,
      expectedTimelineRevision: selected.timelineRevision,
    },
  });
  expect(analyze).toHaveBeenCalledTimes(1);
  await expect(
    engine.inspect({ type: "episode.bgm", input: { episodeId } }),
  ).resolves.toMatchObject({ tracks: [{ originalFilename: "古风静态漫bgm.wav" }] });
});

test("beat alignment and a narration-led rough mix never change narration frames", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "山门.wav");
  const secondBgmPath = join(rootPath, "追逐.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300));
  await writeFile(secondBgmPath, deterministicWaveFixture(240, 17));

  const analyses = [
    {
      durationFrames: 300,
      sampleRateHz: 8_000,
      channels: 1 as const,
      bpm: 120,
      integratedLoudnessLufs: -18,
      waveform: [0.1, 0.6, 1, 0.4],
      beats: [
        { frame: 0, strength: 1, kind: "downbeat" as const },
        { frame: 15, strength: 0.7, kind: "beat" as const },
        { frame: 30, strength: 0.8, kind: "beat" as const },
      ],
      sections: [
        { startFrame: 0, endFrame: 300, energy: 0.55, label: "平稳" },
      ],
    },
    {
      durationFrames: 240,
      sampleRateHz: 8_000,
      channels: 1 as const,
      bpm: 90,
      integratedLoudnessLufs: -20,
      waveform: [0.2, 0.8, 0.5, 0.1],
      beats: [
        { frame: 0, strength: 1, kind: "downbeat" as const },
        { frame: 20, strength: 0.6, kind: "beat" as const },
      ],
      sections: [
        { startFrame: 0, endFrame: 240, energy: 0.8, label: "推进" },
      ],
    },
  ];
  const bgmAdapter = {
    analysisVersion: "fixture-analysis-v1",
    async analyze() {
      return analyses.shift()!;
    },
    async renderRoughMix(input: {
      durationFrames: number;
      outputPath: string;
    }) {
      const audioBytes = deterministicRoughMixWaveFixture(input.durationFrames);
      await writeFile(input.outputPath, audioBytes, { mode: 0o600 });
      return {
        audioFile: {
          path: input.outputPath,
          sha256: createHash("sha256").update(audioBytes).digest("hex"),
          byteLength: audioBytes.byteLength,
        },
        mediaType: "audio/wav" as const,
        sampleRateHz: 48_000,
        channels: 2 as const,
        durationFrames: input.durationFrames,
        integratedLoudnessLufs: -16,
      };
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);

  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_episode_bgm",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const imported = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_second_episode_bgm",
    input: {
      episodeId,
      sourcePath: secondBgmPath,
      expectedProjectRevision: imported.projectRevision,
      expectedTimelineRevision: imported.timelineRevision,
    },
  });
  const twoTracks = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  const firstTrack = twoTracks.tracks.find(
    ({ originalFilename }) => originalFilename === "山门.wav",
  )!;
  const secondTrack = twoTracks.tracks.find(
    ({ originalFilename }) => originalFilename === "追逐.wav",
  )!;
  await engine.execute({
    type: "episode.bgm.plan.save",
    commandId: "command_save_crossfade_bgm_plan",
    input: {
      episodeId,
      expectedProjectRevision: twoTracks.projectRevision,
      expectedTimelineRevision: twoTracks.timelineRevision,
      plan: {
        snapToleranceFrames: 12,
        ducking: {
          enabled: true,
          targetGainDb: -21,
          attackFrames: 4,
          releaseFrames: 15,
        },
        clips: [
          {
            id: "bgm_clip_second",
            artifactId: secondTrack.artifactId,
            timelineStartFrame: 0,
            timelineEndFrame: 4_680,
            sourceStartFrame: 30,
            sourceEndFrame: 210,
            gainDb: -10,
            loop: true,
            fadeInFrames: 15,
            fadeOutFrames: 60,
          },
          {
            id: "bgm_clip_first",
            artifactId: firstTrack.artifactId,
            timelineStartFrame: 4_620,
            timelineEndFrame: 9_300,
            sourceStartFrame: 50,
            sourceEndFrame: 250,
            gainDb: -12,
            loop: true,
            fadeInFrames: 60,
            fadeOutFrames: 15,
          },
        ],
      },
    },
  });
  const ordered = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  expect(ordered.clips.map(({ artifactId }) => artifactId)).toEqual([
    secondTrack.artifactId,
    firstTrack.artifactId,
  ]);
  expect(ordered).toMatchObject({
    snapToleranceFrames: 12,
    ducking: { targetGainDb: -21, attackFrames: 4, releaseFrames: 15 },
    clips: [
      {
        sourceStartFrame: 30,
        sourceEndFrame: 210,
        fadeOutFrames: 60,
      },
      {
        sourceStartFrame: 50,
        sourceEndFrame: 250,
        fadeInFrames: 60,
      },
    ],
  });
  await engine.execute({
    type: "episode.bgm.plan.save",
    commandId: "command_remove_first_bgm_clip",
    input: {
      episodeId,
      expectedProjectRevision: ordered.projectRevision,
      expectedTimelineRevision: ordered.timelineRevision,
      plan: {
        snapToleranceFrames: 9,
        ducking: ordered.ducking,
        clips: [
          {
            id: "bgm_clip_second",
            artifactId: secondTrack.artifactId,
            timelineStartFrame: 0,
            timelineEndFrame: 9_300,
            sourceStartFrame: 30,
            sourceEndFrame: 210,
            gainDb: -10,
            loop: true,
            fadeInFrames: 15,
            fadeOutFrames: 30,
          },
        ],
      },
    },
  });
  const removed = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  expect(removed.tracks).toHaveLength(2);
  expect(removed.clips).toHaveLength(1);
  expect(removed.clips[0]!.artifactId).toBe(secondTrack.artifactId);
  await engine.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_generate_episode_rough_mix",
    input: {
      episodeId,
      expectedProjectRevision: removed.projectRevision,
      expectedTimelineRevision: removed.timelineRevision,
      snapToleranceFrames: 9,
    },
  });

  const after = await engine.inspect({
    type: "episode.timeline_review",
    input: { episodeId },
  });
  expect(after.narrationSegments).toEqual(before.narrationSegments);
  await expect(
    engine.inspect({
      type: "episode.bgm",
      input: { episodeId },
    }),
  ).resolves.toMatchObject({
    status: "ready",
    fps: 30,
    snapToleranceFrames: 9,
    tracks: [
      {
        originalFilename: "山门.wav",
        durationFrames: 300,
        bpm: 120,
        integratedLoudnessLufs: -18,
      },
      {
        originalFilename: "追逐.wav",
        durationFrames: 240,
        bpm: 90,
        integratedLoudnessLufs: -20,
      },
    ],
    clips: [
      {
        timelineStartFrame: 0,
        timelineEndFrame: 9_300,
        sourceStartFrame: 30,
        sourceEndFrame: 210,
        loop: true,
      },
    ],
    roughMix: {
      mediaType: "audio/wav",
      durationFrames: 9_300,
      integratedLoudnessLufs: -16,
    },
    problem: null,
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  const dag = await new DagStateStore().inspect(packagePath, project.project.id);
  const analysisNode = dag.nodes.find(
    (node) =>
      node.type === "bgm.select_and_analyze" &&
      node.scope.episodeId === episodeId,
  );
  const roughMixNode = dag.nodes.find(
    (node) =>
      node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
  );
  expect(analysisNode).toMatchObject({
    status: "succeeded",
    dependencies: [expect.stringContaining("timeline_compile_base")],
    outputs: [{ name: "beat_map" }],
  });
  expect(roughMixNode).toMatchObject({
    status: "succeeded",
    dependencies: [analysisNode!.id],
    outputs: [{ name: "rough_mix" }],
  });
  const savedRhythm = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  const trackAudio = await engine.inspect({
    type: "episode.bgm.audio",
    input: {
      episodeId,
      target: { kind: "track", artifactId: firstTrack.artifactId },
    },
  });
  expect(trackAudio).toEqual({
    mediaType: "audio/wav",
    relativePath: `episodes/${episodeId}/bgm/assets/${firstTrack.artifactId}.wav`,
    sha256: firstTrack.sha256,
  });
  const roughMixAudio = await engine.inspect({
    type: "episode.bgm.audio",
    input: { episodeId, target: { kind: "rough_mix" } },
  });
  expect(roughMixAudio).toMatchObject({
    mediaType: "audio/wav",
    relativePath: expect.stringMatching(
      new RegExp(`^episodes/${episodeId}/bgm/rough-mix\\.[a-f0-9]{64}\\.wav$`),
    ),
    sha256: savedRhythm.roughMix!.sha256,
  });
  expect(JSON.stringify({ trackAudio, roughMixAudio })).not.toContain(
    packagePath,
  );
  await engine.execute({
    type: "project.close",
    commandId: "command_close_before_bgm_reopen",
  });
  const reopened = trackEngine(
    createProductionEngine({
      agentRunner: new OneSentenceAnalysisRunner(
        "少年踏入山门，抬头看见云海翻涌。",
      ),
    }),
  );
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_bgm_fixture",
    input: { packagePath },
  });
  await expect(
    reopened.inspect({ type: "episode.bgm", input: { episodeId } }),
  ).resolves.toEqual(savedRhythm);
  const reopenedReview = await reopened.inspect({
    type: "episode.timeline_review",
    input: { episodeId },
  });
  expect(reopenedReview.narrationMasterSha256).toBe(
    before.narrationMasterSha256,
  );
  expect(reopenedReview.episode).toEqual(before.episode);
  expect(reopenedReview.narrationSegments).toEqual(before.narrationSegments);
});

test("P80 analysis atomically drops Storyboard authority when it publishes a changed Beat Map", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-storyboard-invalidation-"),
  );
  temporaryRoots.push(rootPath);
  const firstBgmPath = join(rootPath, "旧节拍.wav");
  const secondBgmPath = join(rootPath, "新节拍.wav");
  await writeFile(firstBgmPath, deterministicWaveFixture(300, 31));
  await writeFile(secondBgmPath, deterministicWaveFixture(240, 47));
  const analyses = [
    bgmTrackAnalysisFixture(300, 112, -18),
    bgmTrackAnalysisFixture(240, 96, -20),
  ];
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-storyboard-invalidation-v1",
    async analyze() {
      return analyses.shift()!;
    },
    async renderRoughMix() {
      throw new Error("not used");
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_bgm_before_storyboard_authority",
    input: {
      episodeId,
      sourcePath: firstBgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_before_storyboard_authority_fixture",
  });

  const manifestPath = join(packagePath, "project.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    id: string;
    sources: Array<{
      id: string;
      sha256: string;
      characterDesignsPath?: string;
      characterDesignsSha256?: string;
    }>;
    episodes: Array<{
      id: string;
      sourceId: string;
      timelineSha256: string;
      bgm?: { beatMapPath: string; beatMapSha256: string };
      storyboard?: unknown;
      promptManifest?: unknown;
    }>;
  } & Record<string, unknown>;
  const episode = manifest.episodes.find(({ id }) => id === episodeId)!;
  const source = manifest.sources.find(({ id }) => id === episode.sourceId)!;
  const characterDesignsSha256 = "c".repeat(64);
  const storyboardSha256 = "d".repeat(64);
  const promptManifestSha256 = "e".repeat(64);
  source.characterDesignsPath =
    `characters/${source.id}.${source.sha256}.` +
    `${characterDesignsSha256}.character-designs.json`;
  source.characterDesignsSha256 = characterDesignsSha256;
  episode.storyboard = {
    relativePath:
      `episodes/${episodeId}/storyboard/storyboard.` +
      `${storyboardSha256}.json`,
    sha256: storyboardSha256,
    revision: 1,
    timelineSha256: episode.timelineSha256,
    beatMapSha256: episode.bgm!.beatMapSha256,
    characterDesignsSha256,
    approvalStatus: "approved",
  };
  episode.promptManifest = {
    relativePath:
      `episodes/${episodeId}/storyboard/prompt-manifest.` +
      `${promptManifestSha256}.json`,
    sha256: promptManifestSha256,
    revision: 1,
    storyboardSha256,
    characterDesignsSha256,
    imageGenerationConfigurationSha256: "f".repeat(64),
  };
  await writeFile(manifestPath, canonicalJson(manifest));

  const reopened = trackEngine(createProductionEngine({ bgmAdapter }));
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_with_storyboard_authority_fixture",
    input: { packagePath },
  });
  const selected = await reopened.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await expect(
    reopened.execute({
      type: "episode.bgm.import",
      commandId: "command_import_bgm_that_changes_storyboard_beat_map",
      input: {
        episodeId,
        sourcePath: secondBgmPath,
        expectedProjectRevision: selected.projectRevision,
        expectedTimelineRevision: selected.timelineRevision,
      },
    }),
  ).resolves.toMatchObject({ status: "accepted" });

  const updatedManifest = JSON.parse(
    await readFile(manifestPath, "utf8"),
  ) as typeof manifest;
  const updatedEpisode = updatedManifest.episodes.find(
    ({ id }) => id === episodeId,
  )!;
  expect(updatedEpisode).not.toHaveProperty("storyboard");
  expect(updatedEpisode).not.toHaveProperty("promptManifest");
  const dag = await new DagStateStore().inspect(packagePath, manifest.id);
  expect(
    dag.nodes
      .filter(
        ({ scope, type }) =>
          scope.episodeId === episodeId &&
          [
            "storyboard.generate",
            "storyboard.review",
            "prompts.compile",
          ].includes(type),
      )
      .map(({ type, status, outputs }) => ({
        type,
        status,
        outputs: outputs.length,
      })),
  ).toEqual([
    { type: "storyboard.generate", status: "stale", outputs: 0 },
    { type: "storyboard.review", status: "stale", outputs: 0 },
    { type: "prompts.compile", status: "stale", outputs: 0 },
  ]);
});

test("P80 imports a legal BGM with bounded streaming storage work", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-stream-import-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "流式导入.wav");
  const bgmBytes = deterministicWaveFixture(300, 69);
  await writeFile(bgmPath, bgmBytes);
  const storageWork: BgmAudioStorageWorkObservation[] = [];
  const projectStore = new ProjectStore({
    onBgmAudioStorageWork(observation) {
      storageWork.push({ ...observation });
    },
  });
  const { engine, index, episodeId, before } =
    await createCompiledEpisodeFixture(
      rootPath,
      {
        analysisVersion: "fixture-stream-import-v1",
        async analyze() {
          return bgmTrackAnalysisFixture(300, 113, -18);
        },
        async renderRoughMix() {
          throw new Error("not used");
        },
      },
      projectStore,
    );
  const wholeFileReader = vi.spyOn(
    boundedRegularFile,
    "readBoundedRegularFileBytes",
  );

  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_bgm_with_bounded_storage_work",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });

  const imported = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  expect(imported.tracks).toHaveLength(1);
  const importSourceWork = storageWork.filter(
    ({ purpose }) => purpose === "import_source",
  );
  expect(importSourceWork.length).toBeGreaterThan(1);
  const importStorageWork = storageWork.filter(({ purpose }) =>
    ["import_source", "staged_track", "published_audio"].includes(purpose),
  );
  expect(importStorageWork.some(({ purpose }) => purpose === "staged_track"))
    .toBe(true);
  expect(importStorageWork.some(({ purpose }) => purpose === "published_audio"))
    .toBe(true);
  expect(importStorageWork.every(({ mode }) => mode === "stream_chunk"))
    .toBe(true);
  expect(Math.max(...importStorageWork.map(({ byteLength }) => byteLength)))
    .toBeLessThanOrEqual(64 * 1024);
  expect(importSourceWork.reduce((total, work) => total + work.byteLength, 0))
    .toBeGreaterThanOrEqual(bgmBytes.byteLength);
  expect(wholeFileReader).toHaveBeenCalled();
  expect(
    wholeFileReader.mock.calls.filter(
      ([path, maximumBytes]) =>
        maximumBytes === 512 * 1024 * 1024 ||
        /(?:\.bgm-audio-stage-|\.(?:flac|mp3|wav)$)/iu.test(String(path)),
    ),
  ).toEqual([]);
});

test("P80 preserves an existing CAS winner when streamed verification fails", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-cas-winner-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "并发导入.wav");
  const bgmBytes = deterministicWaveFixture(300, 68);
  await writeFile(bgmPath, bgmBytes);
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, {
      analysisVersion: "fixture-cas-winner-v1",
      async analyze() {
        throw new Error("The invalid winner must stop analysis.");
      },
      async renderRoughMix() {
        throw new Error("not used");
      },
    });
  const assetsPath = join(packagePath, "episodes", episodeId, "bgm", "assets");
  await mkdir(assetsPath, { recursive: true });
  const sourceSha256 = createHash("sha256").update(bgmBytes).digest("hex");
  const targetName = `artifact_bgm_${sourceSha256}.wav`;
  const targetPath = join(assetsPath, targetName);
  const winnerBytes = Buffer.from("concurrent-winner");
  await writeFile(targetPath, winnerBytes);
  const winnerIdentity = await lstat(targetPath, { bigint: true });

  await expect(
    engine.execute({
      type: "episode.bgm.import",
      commandId: "command_reject_invalid_streamed_cas_winner",
      input: {
        episodeId,
        sourcePath: bgmPath,
        expectedProjectRevision: index.projectRevision,
        expectedTimelineRevision: before.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({ code: "bgm.import_failed" });

  await expect(readFile(targetPath)).resolves.toEqual(winnerBytes);
  await expect(lstat(targetPath, { bigint: true })).resolves.toMatchObject({
    dev: winnerIdentity.dev,
    ino: winnerIdentity.ino,
  });
  await expect(readdir(assetsPath)).resolves.toEqual([targetName]);
});

test("P80 recovers a retained two-link audio stage after publication interruption", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-stage-recovery-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "发布中断.wav");
  const bgmBytes = deterministicWaveFixture(300, 67);
  await writeFile(bgmPath, bgmBytes);
  let interruptAfterPublish = true;
  let analyzeCalls = 0;
  let assetsPath = "";
  let stageDirectoryPath = "";
  let staleStageName = "";
  const projectStore = new ProjectStore({
    async afterBgmAudioPublishLink({ relativePath }) {
      if (interruptAfterPublish) {
        interruptAfterPublish = false;
        staleStageName =
          `.bgm-audio-stage-${createHash("sha256").update(relativePath).digest("hex")}-` +
          `${createHash("sha256").update(bgmBytes).digest("hex")}-` +
          "00000000-0000-4000-8000-000000000001";
        await writeFile(join(stageDirectoryPath, staleStageName), bgmBytes);
        throw new Error("simulate process loss after link");
      }
    },
  });
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(
      rootPath,
      {
        analysisVersion: "fixture-stage-recovery-v1",
        async analyze() {
          analyzeCalls += 1;
          return bgmTrackAnalysisFixture(300, 116, -18);
        },
        async renderRoughMix() {
          throw new Error("not used");
        },
      },
      projectStore,
    );
  assetsPath = join(packagePath, "episodes", episodeId, "bgm", "assets");
  stageDirectoryPath = episodeBgmAudioStageDirectory(packagePath, episodeId);
  const sourceSha256 = createHash("sha256").update(bgmBytes).digest("hex");
  const targetName = `artifact_bgm_${sourceSha256}.wav`;
  const targetPath = join(assetsPath, targetName);

  await expect(
    engine.execute({
      type: "episode.bgm.import",
      commandId: "command_interrupt_streamed_bgm_publication",
      input: {
        episodeId,
        sourcePath: bgmPath,
        expectedProjectRevision: index.projectRevision,
        expectedTimelineRevision: before.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({ code: "project.recovery_required" });
  expect(analyzeCalls).toBe(0);

  const interruptedEntries = await readdir(stageDirectoryPath);
  const interruptedTarget = await lstat(targetPath, { bigint: true });
  const stageName = (
    await Promise.all(
      interruptedEntries
        .filter((name) => name.startsWith(".bgm-audio-stage-"))
        .map(async (name) => ({
          name,
          metadata: await lstat(join(stageDirectoryPath, name), { bigint: true }),
        })),
    )
  ).find(({ metadata }) => metadata.ino === interruptedTarget.ino)?.name;
  expect(stageName).toBeDefined();
  const interruptedStage = await lstat(join(stageDirectoryPath, stageName!), {
    bigint: true,
  });
  expect({
    targetInode: interruptedTarget.ino,
    stageInode: interruptedStage.ino,
    targetLinks: interruptedTarget.nlink,
    stageLinks: interruptedStage.nlink,
  }).toEqual({
    targetInode: interruptedTarget.ino,
    stageInode: interruptedTarget.ino,
    targetLinks: 2n,
    stageLinks: 2n,
  });

  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_recover_streamed_bgm_publication",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });

  expect(analyzeCalls).toBe(1);
  expect(await readdir(assetsPath)).toEqual([targetName]);
  await expect(readdir(stageDirectoryPath)).resolves.toEqual([]);
  await expect(lstat(join(stageDirectoryPath, staleStageName))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(lstat(targetPath, { bigint: true })).resolves.toMatchObject({
    ino: interruptedTarget.ino,
    nlink: 1n,
  });
});

test("P80 reuses one complete reserved audio stage left before publication", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-prelink-complete-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "链接前完整.wav");
  const bgmBytes = deterministicWaveFixture(300, 65);
  await writeFile(bgmPath, bgmBytes);
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, {
      analysisVersion: "fixture-prelink-complete-v1",
      async analyze() {
        return bgmTrackAnalysisFixture(300, 117, -18);
      },
      async renderRoughMix() {
        throw new Error("not used");
      },
    });
  const relativePath =
    `episodes/${episodeId}/bgm/assets/artifact_bgm_` +
    `${createHash("sha256").update(bgmBytes).digest("hex")}.wav`;
  const assetsPath = join(packagePath, "episodes", episodeId, "bgm", "assets");
  const stageDirectoryPath = episodeBgmAudioStageDirectory(
    packagePath,
    episodeId,
  );
  await mkdir(assetsPath, { recursive: true });
  await mkdir(stageDirectoryPath, { recursive: true });
  const stageName =
    `.bgm-audio-stage-${createHash("sha256").update(relativePath).digest("hex")}-` +
    `${createHash("sha256").update(bgmBytes).digest("hex")}-` +
    "00000000-0000-4000-8000-000000000002";
  const stagePath = join(stageDirectoryPath, stageName);
  await writeFile(stagePath, bgmBytes);
  const stageIdentity = await lstat(stagePath, { bigint: true });

  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_reuse_complete_prelink_bgm_stage",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });

  const targetPath = join(packagePath, relativePath);
  await expect(lstat(targetPath, { bigint: true })).resolves.toMatchObject({
    dev: stageIdentity.dev,
    ino: stageIdentity.ino,
    nlink: 1n,
  });
  await expect(readdir(assetsPath)).resolves.toEqual([basename(relativePath)]);
  await expect(readdir(stageDirectoryPath)).resolves.toEqual([]);
});

test("P80 deterministically converges duplicate complete and partial stages before publication", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-prelink-duplicates-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "多候选恢复.wav");
  const bgmBytes = deterministicWaveFixture(300, 71);
  await writeFile(bgmPath, bgmBytes);
  let analyzeCalls = 0;
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, {
      analysisVersion: "fixture-prelink-duplicates-v1",
      async analyze() {
        analyzeCalls += 1;
        return bgmTrackAnalysisFixture(300, 121, -18);
      },
      async renderRoughMix() {
        throw new Error("not used");
      },
    });
  const sourceSha256 = createHash("sha256").update(bgmBytes).digest("hex");
  const relativePath =
    `episodes/${episodeId}/bgm/assets/artifact_bgm_${sourceSha256}.wav`;
  const assetsPath = join(packagePath, "episodes", episodeId, "bgm", "assets");
  const stageDirectoryPath = episodeBgmAudioStageDirectory(
    packagePath,
    episodeId,
  );
  await mkdir(assetsPath, { recursive: true });
  await mkdir(stageDirectoryPath, { recursive: true });
  const stagePrefix =
    `.bgm-audio-stage-${createHash("sha256").update(relativePath).digest("hex")}-` +
    `${sourceSha256}-`;
  const keeperName = `${stagePrefix}00000000-0000-4000-8000-000000000001`;
  const duplicateName = `${stagePrefix}00000000-0000-4000-8000-000000000002`;
  const partialName = `${stagePrefix}00000000-0000-4000-8000-000000000003`;
  await writeFile(join(stageDirectoryPath, duplicateName), bgmBytes);
  await writeFile(
    join(stageDirectoryPath, partialName),
    bgmBytes.subarray(0, 64 * 1024),
  );
  await writeFile(join(stageDirectoryPath, keeperName), bgmBytes);
  const keeperIdentity = await lstat(join(stageDirectoryPath, keeperName), {
    bigint: true,
  });

  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_converge_duplicate_prelink_bgm_stages",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });

  expect(analyzeCalls).toBe(1);
  await expect(readdir(assetsPath)).resolves.toEqual([basename(relativePath)]);
  await expect(readdir(stageDirectoryPath)).resolves.toEqual([]);
  await expect(lstat(join(packagePath, relativePath), { bigint: true })).resolves
    .toMatchObject({
      dev: keeperIdentity.dev,
      ino: keeperIdentity.ino,
      nlink: 1n,
    });
});

test("P80 discards same-target partial stages before creating a fresh publication", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-prelink-no-complete-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "无完整候选.wav");
  const bgmBytes = deterministicWaveFixture(300, 73);
  await writeFile(bgmPath, bgmBytes);
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, {
      analysisVersion: "fixture-prelink-no-complete-v1",
      async analyze() {
        return bgmTrackAnalysisFixture(300, 123, -18);
      },
      async renderRoughMix() {
        throw new Error("not used");
      },
    });
  const sourceSha256 = createHash("sha256").update(bgmBytes).digest("hex");
  const relativePath =
    `episodes/${episodeId}/bgm/assets/artifact_bgm_${sourceSha256}.wav`;
  const assetsPath = join(packagePath, "episodes", episodeId, "bgm", "assets");
  const stageDirectoryPath = episodeBgmAudioStageDirectory(
    packagePath,
    episodeId,
  );
  await mkdir(assetsPath, { recursive: true });
  await mkdir(stageDirectoryPath, { recursive: true });
  const stagePrefix =
    `.bgm-audio-stage-${createHash("sha256").update(relativePath).digest("hex")}-` +
    `${sourceSha256}-`;
  const partialNames = [
    `${stagePrefix}00000000-0000-4000-8000-000000000011`,
    `${stagePrefix}00000000-0000-4000-8000-000000000012`,
  ];
  await writeFile(
    join(stageDirectoryPath, partialNames[0]!),
    bgmBytes.subarray(0, 4_096),
  );
  await writeFile(
    join(stageDirectoryPath, partialNames[1]!),
    bgmBytes.subarray(0, 8_192),
  );
  const partialIdentities = await Promise.all(
    partialNames.map((name) =>
      lstat(join(stageDirectoryPath, name), { bigint: true }),
    ),
  );

  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_replace_partial_prelink_bgm_stages",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });

  await expect(readdir(assetsPath)).resolves.toEqual([basename(relativePath)]);
  await expect(readdir(stageDirectoryPath)).resolves.toEqual([]);
  const targetIdentity = await lstat(join(packagePath, relativePath), {
    bigint: true,
  });
  expect(partialIdentities.map(({ ino }) => ino)).not.toContain(
    targetIdentity.ino,
  );
  await expect(readFile(join(packagePath, relativePath))).resolves.toEqual(
    bgmBytes,
  );
});

test("P80 never removes a linked same-target stage without its CAS destination", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-prelink-linked-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "链接候选.wav");
  const bgmBytes = deterministicWaveFixture(300, 74);
  await writeFile(bgmPath, bgmBytes);
  let analyzeCalls = 0;
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, {
      analysisVersion: "fixture-prelink-linked-v1",
      async analyze() {
        analyzeCalls += 1;
        return bgmTrackAnalysisFixture(300, 124, -18);
      },
      async renderRoughMix() {
        throw new Error("not used");
      },
    });
  const sourceSha256 = createHash("sha256").update(bgmBytes).digest("hex");
  const relativePath =
    `episodes/${episodeId}/bgm/assets/artifact_bgm_${sourceSha256}.wav`;
  const assetsPath = join(packagePath, "episodes", episodeId, "bgm", "assets");
  const stageDirectoryPath = episodeBgmAudioStageDirectory(
    packagePath,
    episodeId,
  );
  await mkdir(assetsPath, { recursive: true });
  await mkdir(stageDirectoryPath, { recursive: true });
  const stageName =
    `.bgm-audio-stage-${createHash("sha256").update(relativePath).digest("hex")}-` +
    `${sourceSha256}-00000000-0000-4000-8000-000000000013`;
  const stagePath = join(stageDirectoryPath, stageName);
  const linkedAliasPath = join(assetsPath, "linked-stage-alias");
  await writeFile(stagePath, bgmBytes);
  await link(stagePath, linkedAliasPath);
  const linkedIdentity = await lstat(stagePath, { bigint: true });

  await expect(engine.execute({
    type: "episode.bgm.import",
    commandId: "command_retain_linked_same_target_bgm_stage",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  })).rejects.toMatchObject({ code: "project.recovery_required" });

  expect(analyzeCalls).toBe(0);
  for (const path of [stagePath, linkedAliasPath]) {
    await expect(lstat(path, { bigint: true })).resolves.toMatchObject({
      dev: linkedIdentity.dev,
      ino: linkedIdentity.ino,
      nlink: 2n,
    });
  }
  await expect(lstat(join(packagePath, relativePath))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("P80 grants one owner when two imports race to reuse a stage", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-stage-owner-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "并发复用.wav");
  const bgmBytes = deterministicWaveFixture(300, 62);
  await writeFile(bgmPath, bgmBytes);
  let claimArrivals = 0;
  let releaseClaims!: () => void;
  const claimsReady = new Promise<void>((resolve) => {
    releaseClaims = resolve;
  });
  const projectStore = new ProjectStore({
    async beforeBgmAudioStageClaim({ reused }) {
      if (!reused) {
        return;
      }
      claimArrivals += 1;
      if (claimArrivals === 2) {
        releaseClaims();
      }
      await claimsReady;
    },
  });
  const { packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(
      rootPath,
      {
        analysisVersion: "fixture-stage-owner-v1",
        async analyze() {
          throw new Error("Direct storage staging does not analyze audio.");
        },
        async renderRoughMix() {
          throw new Error("not used");
        },
      },
      projectStore,
    );
  const sourceSha256 = createHash("sha256").update(bgmBytes).digest("hex");
  const relativePath =
    `episodes/${episodeId}/bgm/assets/artifact_bgm_${sourceSha256}.wav`;
  const assetsPath = join(packagePath, "episodes", episodeId, "bgm", "assets");
  const stageDirectoryPath = episodeBgmAudioStageDirectory(
    packagePath,
    episodeId,
  );
  await mkdir(assetsPath, { recursive: true });
  await mkdir(stageDirectoryPath, { recursive: true });
  const stageName =
    `.bgm-audio-stage-${createHash("sha256").update(relativePath).digest("hex")}-` +
    `${sourceSha256}-00000000-0000-4000-8000-000000000005`;
  await writeFile(join(stageDirectoryPath, stageName), bgmBytes);
  const input = {
    episodeId,
    sourcePath: bgmPath,
    expectedProjectRevision: index.projectRevision,
    expectedTimelineRevision: before.timelineRevision,
  };

  const results = await Promise.allSettled([
    projectStore.stageEpisodeBgmTrack(input),
    projectStore.stageEpisodeBgmTrack(input),
  ]);

  expect(claimArrivals).toBe(2);
  expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  const rejected = results.find(({ status }) => status === "rejected");
  expect(rejected).toMatchObject({
    status: "rejected",
    reason: { code: "project.recovery_required" },
  });
  const targetPath = join(packagePath, relativePath);
  await expect(readdir(assetsPath)).resolves.toEqual([basename(relativePath)]);
  await expect(readdir(stageDirectoryPath)).resolves.toEqual([]);
  await expect(lstat(targetPath, { bigint: true })).resolves.toMatchObject({
    nlink: 1n,
  });
  await expect(readFile(targetPath)).resolves.toEqual(bgmBytes);
});

test("P80 converges 65 cross-target stages without deleting active or linked stages", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-stage-cap-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "全局收敛.wav");
  const activeBgmPath = join(rootPath, "正在发布.wav");
  const bgmBytes = deterministicWaveFixture(300, 61);
  const activeBgmBytes = deterministicWaveFixture(300, 60);
  await writeFile(bgmPath, bgmBytes);
  await writeFile(activeBgmPath, activeBgmBytes);
  let analyzeCalls = 0;
  let activeRelativePath = "";
  let releaseActivePublish!: () => void;
  let reportActivePublish!: () => void;
  const activePublishRelease = new Promise<void>((resolve) => {
    releaseActivePublish = resolve;
  });
  const activePublishReached = new Promise<void>((resolve) => {
    reportActivePublish = resolve;
  });
  const projectStore = new ProjectStore({
    async beforeBgmAudioPublishLink({ relativePath }) {
      if (relativePath !== activeRelativePath) {
        return;
      }
      reportActivePublish();
      await activePublishRelease;
    },
  });
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(
      rootPath,
      {
        analysisVersion: "fixture-stage-cap-v1",
        async analyze() {
          analyzeCalls += 1;
          return bgmTrackAnalysisFixture(300, 120, -18);
        },
        async renderRoughMix() {
          throw new Error("not used");
        },
      },
      projectStore,
    );
  const assetsPath = join(packagePath, "episodes", episodeId, "bgm", "assets");
  const stageDirectoryPath = episodeBgmAudioStageDirectory(
    packagePath,
    episodeId,
  );
  await mkdir(assetsPath, { recursive: true });
  await mkdir(stageDirectoryPath, { recursive: true });
  let linkedStagePath = "";
  for (let index = 0; index < 65; index += 1) {
    const bytes = Buffer.from(`orphan-stage-${index}`);
    const stageName =
      `.bgm-audio-stage-${createHash("sha256").update(`unrelated-${index}`).digest("hex")}-` +
      `${createHash("sha256").update(bytes).digest("hex")}-` +
      `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
    const stagePath = join(stageDirectoryPath, stageName);
    await writeFile(stagePath, bytes);
    if (index === 64) {
      linkedStagePath = stagePath;
      await link(stagePath, join(assetsPath, "retained-linked-stage"));
    }
  }
  const linkedIdentity = await lstat(linkedStagePath, { bigint: true });
  const activeSha256 = createHash("sha256").update(activeBgmBytes).digest("hex");
  activeRelativePath =
    `episodes/${episodeId}/bgm/assets/artifact_bgm_${activeSha256}.wav`;
  const activeStageName =
    `.bgm-audio-stage-${createHash("sha256").update(activeRelativePath).digest("hex")}-` +
    `${activeSha256}-00000000-0000-4000-8000-000000000065`;
  const activeStagePath = join(stageDirectoryPath, activeStageName);
  await writeFile(activeStagePath, activeBgmBytes);
  const activeStageIdentity = await lstat(activeStagePath, { bigint: true });
  const activePublication = projectStore.stageEpisodeBgmTrack({
    episodeId,
    sourcePath: activeBgmPath,
    expectedProjectRevision: index.projectRevision,
    expectedTimelineRevision: before.timelineRevision,
  });
  await activePublishReached;

  try {
    await engine.execute({
      type: "episode.bgm.import",
      commandId: "command_converge_cross_target_bgm_stages",
      input: {
        episodeId,
        sourcePath: bgmPath,
        expectedProjectRevision: index.projectRevision,
        expectedTimelineRevision: before.timelineRevision,
      },
    });
    await expect(lstat(activeStagePath, { bigint: true })).resolves.toMatchObject({
      dev: activeStageIdentity.dev,
      ino: activeStageIdentity.ino,
      nlink: 1n,
    });
  } finally {
    releaseActivePublish();
  }
  await activePublication;

  expect(analyzeCalls).toBe(1);
  const targetName =
    `artifact_bgm_${createHash("sha256").update(bgmBytes).digest("hex")}.wav`;
  await expect(
    readdir(assetsPath).then((entries) => entries.sort()),
  ).resolves.toEqual(
    [
      "retained-linked-stage",
      targetName,
      basename(activeRelativePath),
    ].sort(),
  );
  await expect(readdir(stageDirectoryPath)).resolves.toEqual([
    basename(linkedStagePath),
  ]);
  await expect(lstat(linkedStagePath, { bigint: true })).resolves.toMatchObject({
    dev: linkedIdentity.dev,
    ino: linkedIdentity.ino,
    nlink: 2n,
  });
});

test("P80 makes bounded progress until more than 128 orphan stages converge", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-stage-batches-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "分批收敛.wav");
  const bgmBytes = deterministicWaveFixture(300, 72);
  await writeFile(bgmPath, bgmBytes);
  let analyzeCalls = 0;
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, {
      analysisVersion: "fixture-stage-batches-v1",
      async analyze() {
        analyzeCalls += 1;
        return bgmTrackAnalysisFixture(300, 122, -18);
      },
      async renderRoughMix() {
        throw new Error("not used");
      },
    });
  const assetsPath = join(packagePath, "episodes", episodeId, "bgm", "assets");
  const stageDirectoryPath = join(
    packagePath,
    "episodes",
    episodeId,
    "bgm",
    ".bgm-audio-stages",
  );
  await mkdir(assetsPath, { recursive: true });
  await mkdir(stageDirectoryPath, { recursive: true });
  for (let orphanIndex = 0; orphanIndex < 257; orphanIndex += 1) {
    const bytes = Buffer.from(`orphan-batch-${orphanIndex}`);
    const stageName =
      `.bgm-audio-stage-${createHash("sha256").update(`unrelated-batch-${orphanIndex}`).digest("hex")}-` +
      `${createHash("sha256").update(bytes).digest("hex")}-` +
      `00000000-0000-4000-8000-${orphanIndex.toString(16).padStart(12, "0")}`;
    await writeFile(join(stageDirectoryPath, stageName), bytes);
  }
  const countReservedStages = async () =>
    (await readdir(stageDirectoryPath)).filter((name) =>
      name.startsWith(".bgm-audio-stage-"),
    ).length;
  let previousStageCount = await countReservedStages();
  expect(previousStageCount).toBe(257);
  let succeeded = false;

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      await engine.execute({
        type: "episode.bgm.import",
        commandId: `command_converge_bgm_stage_batch_${attempt}`,
        input: {
          episodeId,
          sourcePath: bgmPath,
          expectedProjectRevision: index.projectRevision,
          expectedTimelineRevision: before.timelineRevision,
        },
      });
      succeeded = true;
      break;
    } catch (error) {
      expect(error).toMatchObject({ code: "project.recovery_required" });
      const currentStageCount = await countReservedStages();
      expect(currentStageCount).toBeLessThan(previousStageCount);
      previousStageCount = currentStageCount;
    }
  }

  expect(succeeded).toBe(true);
  expect(analyzeCalls).toBe(1);
  expect(await countReservedStages()).toBeLessThanOrEqual(64);
});

test("P80 captures BGM audio stage directory authority before the storage boundary", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-stage-directory-capture-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "暂存目录捕获.wav");
  const bgmBytes = deterministicWaveFixture(300, 76);
  await writeFile(bgmPath, bgmBytes);
  let armed = false;
  let swapped = false;
  let stageDirectoryPath = "";
  let retainedStageDirectoryPath = "";
  let stageName = "";
  let replacementIdentity: { dev: bigint; ino: bigint } | null = null;
  const projectStore = new ProjectStore({
    async beforeEpisodeStorageAccess({ operation, relativePath }) {
      if (
        !armed ||
        swapped ||
        operation !== "write" ||
        !relativePath.includes("/bgm/assets/")
      ) {
        return;
      }
      swapped = true;
      retainedStageDirectoryPath = `${stageDirectoryPath}-retained`;
      await rename(stageDirectoryPath, retainedStageDirectoryPath);
      await mkdir(stageDirectoryPath, { mode: 0o700 });
      const replacementPath = join(stageDirectoryPath, stageName);
      await writeFile(replacementPath, bgmBytes.subarray(0, 4_096));
      const metadata = await lstat(replacementPath, { bigint: true });
      replacementIdentity = { dev: metadata.dev, ino: metadata.ino };
    },
  });
  const { packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(
      rootPath,
      {
        analysisVersion: "fixture-stage-directory-capture-v1",
        async analyze() {
          throw new Error("Direct storage staging does not analyze audio.");
        },
        async renderRoughMix() {
          throw new Error("not used");
        },
      },
      projectStore,
    );
  const sourceSha256 = createHash("sha256").update(bgmBytes).digest("hex");
  const relativePath =
    `episodes/${episodeId}/bgm/assets/artifact_bgm_${sourceSha256}.wav`;
  stageDirectoryPath = episodeBgmAudioStageDirectory(packagePath, episodeId);
  await mkdir(stageDirectoryPath, { recursive: true });
  stageName =
    `.bgm-audio-stage-${createHash("sha256").update(relativePath).digest("hex")}-` +
    `${sourceSha256}-00000000-0000-4000-8000-000000000015`;
  const originalStagePath = join(stageDirectoryPath, stageName);
  await writeFile(originalStagePath, bgmBytes.subarray(0, 8_192));
  const originalIdentity = await lstat(originalStagePath, { bigint: true });
  armed = true;

  try {
    await expect(
      projectStore.stageEpisodeBgmTrack({
        episodeId,
        sourcePath: bgmPath,
        expectedProjectRevision: index.projectRevision,
        expectedTimelineRevision: before.timelineRevision,
      }),
    ).rejects.toMatchObject({ code: "bgm.storage_invalid" });
    expect(swapped).toBe(true);
    await expect(
      lstat(join(retainedStageDirectoryPath, stageName), { bigint: true }),
    ).resolves.toMatchObject({
      dev: originalIdentity.dev,
      ino: originalIdentity.ino,
      nlink: 1n,
    });
    await expect(lstat(originalStagePath, { bigint: true })).resolves.toMatchObject({
      dev: replacementIdentity!.dev,
      ino: replacementIdentity!.ino,
      nlink: 1n,
    });
  } finally {
    if (swapped) {
      await rm(stageDirectoryPath, { recursive: true, force: true });
      await rename(retainedStageDirectoryPath, stageDirectoryPath);
    }
  }
});

test("P80 refuses to unlink through a replaced BGM audio stage directory", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-stage-directory-authority-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "暂存目录身份.wav");
  const bgmBytes = deterministicWaveFixture(300, 75);
  await writeFile(bgmPath, bgmBytes);
  let swappedStageDirectoryPath = "";
  let retainedStageDirectoryPath = "";
  const projectStore = new ProjectStore({
    async beforeBgmAudioStageUnlink({ stagePath, reason }) {
      if (reason !== "invalid" || swappedStageDirectoryPath !== "") {
        return;
      }
      swappedStageDirectoryPath = dirname(stagePath);
      retainedStageDirectoryPath = `${swappedStageDirectoryPath}-retained`;
      await rename(swappedStageDirectoryPath, retainedStageDirectoryPath);
      await symlink(retainedStageDirectoryPath, swappedStageDirectoryPath, "dir");
    },
  });
  const { packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(
      rootPath,
      {
        analysisVersion: "fixture-stage-directory-authority-v1",
        async analyze() {
          throw new Error("Direct storage staging does not analyze audio.");
        },
        async renderRoughMix() {
          throw new Error("not used");
        },
      },
      projectStore,
    );
  const sourceSha256 = createHash("sha256").update(bgmBytes).digest("hex");
  const relativePath =
    `episodes/${episodeId}/bgm/assets/artifact_bgm_${sourceSha256}.wav`;
  const stageDirectoryPath = join(
    packagePath,
    "episodes",
    episodeId,
    "bgm",
    ".bgm-audio-stages",
  );
  await mkdir(stageDirectoryPath, { recursive: true });
  const canonicalStageDirectoryPath = await realpath(stageDirectoryPath);
  const stageName =
    `.bgm-audio-stage-${createHash("sha256").update(relativePath).digest("hex")}-` +
    `${sourceSha256}-00000000-0000-4000-8000-000000000014`;
  const stagePath = join(stageDirectoryPath, stageName);
  await writeFile(stagePath, bgmBytes.subarray(0, 8_192));
  const stageIdentity = await lstat(stagePath, { bigint: true });

  try {
    await expect(
      projectStore.stageEpisodeBgmTrack({
        episodeId,
        sourcePath: bgmPath,
        expectedProjectRevision: index.projectRevision,
        expectedTimelineRevision: before.timelineRevision,
      }),
    ).rejects.toMatchObject({ code: "project.recovery_required" });
    expect(swappedStageDirectoryPath).toBe(canonicalStageDirectoryPath);
    await expect(lstat(stagePath, { bigint: true })).resolves.toMatchObject({
      dev: stageIdentity.dev,
      ino: stageIdentity.ino,
      nlink: 1n,
    });
  } finally {
    if (swappedStageDirectoryPath !== "") {
      await rm(swappedStageDirectoryPath, { recursive: true, force: true });
      await rename(retainedStageDirectoryPath, swappedStageDirectoryPath);
    }
  }
});

test("P80 removes a redundant reserved stage beside a valid target", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-redundant-stage-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "已发布.wav");
  const bgmBytes = deterministicWaveFixture(300, 63);
  await writeFile(bgmPath, bgmBytes);
  let analyzeCalls = 0;
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, {
      analysisVersion: "fixture-redundant-stage-v1",
      async analyze() {
        analyzeCalls += 1;
        return bgmTrackAnalysisFixture(300, 119, -18);
      },
      async renderRoughMix() {
        throw new Error("not used");
      },
    });
  const sourceSha256 = createHash("sha256").update(bgmBytes).digest("hex");
  const relativePath =
    `episodes/${episodeId}/bgm/assets/artifact_bgm_${sourceSha256}.wav`;
  const assetsPath = join(packagePath, "episodes", episodeId, "bgm", "assets");
  const stageDirectoryPath = episodeBgmAudioStageDirectory(
    packagePath,
    episodeId,
  );
  await mkdir(assetsPath, { recursive: true });
  await mkdir(stageDirectoryPath, { recursive: true });
  const targetPath = join(packagePath, relativePath);
  await writeFile(targetPath, bgmBytes);
  const targetIdentity = await lstat(targetPath, { bigint: true });
  const stageName =
    `.bgm-audio-stage-${createHash("sha256").update(relativePath).digest("hex")}-` +
    `${sourceSha256}-00000000-0000-4000-8000-000000000004`;
  const stagePath = join(stageDirectoryPath, stageName);
  await writeFile(stagePath, bgmBytes);
  const stageIdentity = await lstat(stagePath, { bigint: true });

  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_discard_redundant_prelink_bgm_stage",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });

  expect(analyzeCalls).toBe(1);
  await expect(readdir(assetsPath)).resolves.toEqual([basename(relativePath)]);
  await expect(readdir(stageDirectoryPath)).resolves.toEqual([]);
  await expect(lstat(targetPath, { bigint: true })).resolves.toMatchObject({
    dev: targetIdentity.dev,
    ino: targetIdentity.ino,
    nlink: 1n,
  });
  expect(targetIdentity.ino).not.toBe(stageIdentity.ino);
  await expect(lstat(stagePath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("P80 recovers a partial reserved stage after direct discard interruption", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-prelink-partial-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "链接前部分.wav");
  const bgmBytes = deterministicWaveFixture(300, 64);
  await writeFile(bgmPath, bgmBytes);
  let analyzeCalls = 0;
  let interruptDiscard = true;
  const projectStore = new ProjectStore({
    beforeBgmAudioStageUnlink({ reason }) {
      if (reason === "invalid" && interruptDiscard) {
        interruptDiscard = false;
        throw new Error("simulate process loss before orphan stage unlink");
      }
    },
  });
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(
      rootPath,
      {
        analysisVersion: "fixture-prelink-partial-v1",
        async analyze() {
          analyzeCalls += 1;
          return bgmTrackAnalysisFixture(300, 118, -18);
        },
        async renderRoughMix() {
          throw new Error("not used");
        },
      },
      projectStore,
    );
  const sourceSha256 = createHash("sha256").update(bgmBytes).digest("hex");
  const relativePath =
    `episodes/${episodeId}/bgm/assets/artifact_bgm_${sourceSha256}.wav`;
  const assetsPath = join(packagePath, "episodes", episodeId, "bgm", "assets");
  const stageDirectoryPath = episodeBgmAudioStageDirectory(
    packagePath,
    episodeId,
  );
  await mkdir(assetsPath, { recursive: true });
  await mkdir(stageDirectoryPath, { recursive: true });
  const stageName =
    `.bgm-audio-stage-${createHash("sha256").update(relativePath).digest("hex")}-` +
    `${sourceSha256}-00000000-0000-4000-8000-000000000003`;
  const stagePath = join(stageDirectoryPath, stageName);
  await writeFile(stagePath, bgmBytes.subarray(0, 64 * 1024));
  const stageIdentity = await lstat(stagePath, { bigint: true });

  await expect(
    engine.execute({
      type: "episode.bgm.import",
      commandId: "command_interrupt_partial_prelink_bgm_cleanup",
      input: {
        episodeId,
        sourcePath: bgmPath,
        expectedProjectRevision: index.projectRevision,
        expectedTimelineRevision: before.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({ code: "project.recovery_required" });

  expect(analyzeCalls).toBe(0);
  await expect(readdir(assetsPath)).resolves.toEqual([]);
  await expect(readdir(stageDirectoryPath)).resolves.toEqual([stageName]);
  await expect(lstat(stagePath, { bigint: true })).resolves.toMatchObject({
    dev: stageIdentity.dev,
    ino: stageIdentity.ino,
    nlink: 1n,
  });

  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_recover_partial_prelink_bgm_cleanup",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });

  expect(analyzeCalls).toBe(1);
  await expect(readdir(assetsPath)).resolves.toEqual([basename(relativePath)]);
  await expect(readdir(stageDirectoryPath)).resolves.toEqual([]);
  const targetPath = join(packagePath, relativePath);
  const targetIdentity = await lstat(targetPath, { bigint: true });
  expect(targetIdentity).toMatchObject({
    dev: stageIdentity.dev,
    nlink: 1n,
  });
  expect(targetIdentity.ino).not.toBe(stageIdentity.ino);
  await expect(readFile(targetPath)).resolves.toEqual(bgmBytes);
  await expect(lstat(stagePath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("P80 cleanup retains a file that replaces its isolated audio stage", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-cleanup-race-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "节拍粗剪.staticcomic");
  const bgmPath = join(rootPath, "隔离替换.wav");
  const bgmBytes = deterministicWaveFixture(300, 66);
  const targetWinnerBytes = Buffer.from("target-winner");
  const cleanupWinnerBytes = Buffer.from("cleanup-winner");
  await writeFile(bgmPath, bgmBytes);
  let publishRaceArmed = true;
  let cleanupRaceArmed = true;
  let targetWinnerIdentity: { dev: bigint; ino: bigint } | null = null;
  let cleanupWinnerIdentity: { dev: bigint; ino: bigint } | null = null;
  const projectStore = new ProjectStore({
    async beforeBgmAudioPublishLink({ relativePath }) {
      if (!publishRaceArmed) {
        return;
      }
      publishRaceArmed = false;
      const targetPath = join(packagePath, relativePath);
      await writeFile(targetPath, targetWinnerBytes);
      const metadata = await lstat(targetPath, { bigint: true });
      targetWinnerIdentity = { dev: metadata.dev, ino: metadata.ino };
    },
    async beforeBgmAudioStageUnlink({ stagePath: isolatedPath, reason }) {
      if (reason !== "rollback") {
        return;
      }
      if (!cleanupRaceArmed) {
        return;
      }
      cleanupRaceArmed = false;
      await rename(isolatedPath, `${isolatedPath}.owned-displaced`);
      await writeFile(isolatedPath, cleanupWinnerBytes);
      const metadata = await lstat(isolatedPath, { bigint: true });
      cleanupWinnerIdentity = { dev: metadata.dev, ino: metadata.ino };
    },
  });
  const { engine, index, episodeId, before } =
    await createCompiledEpisodeFixture(
      rootPath,
      {
        analysisVersion: "fixture-cleanup-race-v1",
        async analyze() {
          throw new Error("The publication race must stop analysis.");
        },
        async renderRoughMix() {
          throw new Error("not used");
        },
      },
      projectStore,
    );

  await expect(
    engine.execute({
      type: "episode.bgm.import",
      commandId: "command_retain_cleanup_race_winner",
      input: {
        episodeId,
        sourcePath: bgmPath,
        expectedProjectRevision: index.projectRevision,
        expectedTimelineRevision: before.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({ code: "bgm.import_failed" });

  expect(targetWinnerIdentity).not.toBeNull();
  expect(cleanupWinnerIdentity).not.toBeNull();
  const assetsPath = join(packagePath, "episodes", episodeId, "bgm", "assets");
  const stageDirectoryPath = episodeBgmAudioStageDirectory(
    packagePath,
    episodeId,
  );
  const retained = await Promise.all(
    (await readdir(stageDirectoryPath)).map(async (name) => ({
      name,
      metadata: await lstat(join(stageDirectoryPath, name), { bigint: true }),
    })),
  );
  const retainedCleanupWinner = retained.find(
    ({ metadata }) =>
      metadata.dev === cleanupWinnerIdentity!.dev &&
      metadata.ino === cleanupWinnerIdentity!.ino,
  );
  expect(retainedCleanupWinner).toBeDefined();
  await expect(
    readFile(join(stageDirectoryPath, retainedCleanupWinner!.name)),
  ).resolves.toEqual(cleanupWinnerBytes);
  const targetName = `artifact_bgm_${createHash("sha256").update(bgmBytes).digest("hex")}.wav`;
  await expect(lstat(join(assetsPath, targetName), { bigint: true })).resolves
    .toMatchObject({
      dev: targetWinnerIdentity!.dev,
      ino: targetWinnerIdentity!.ino,
    });
  await expect(readFile(join(assetsPath, targetName))).resolves.toEqual(
    targetWinnerBytes,
  );
});

test("P90 publishes a legal rough mix with bounded streaming storage work", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-stream-p90-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "流式粗剪.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 70));
  const storageWork: BgmAudioStorageWorkObservation[] = [];
  const projectStore = new ProjectStore({
    onBgmAudioStorageWork(observation) {
      storageWork.push({ ...observation });
    },
  });
  const { engine, index, episodeId, before } =
    await createCompiledEpisodeFixture(
      rootPath,
      {
        analysisVersion: "fixture-stream-p90-v1",
        async analyze() {
          return bgmTrackAnalysisFixture(300, 115, -18);
        },
        async renderRoughMix(input) {
          return writeSparseRoughMixFixture(
            input.outputPath,
            input.durationFrames,
          );
        },
      },
      projectStore,
    );
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_before_bounded_p90_publish",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  storageWork.splice(0);
  const wholeFileReader = vi.spyOn(
    boundedRegularFile,
    "readBoundedRegularFileBytes",
  );

  await engine.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_generate_bounded_p90_publish",
    input: {
      episodeId,
      expectedProjectRevision: selected.projectRevision,
      expectedTimelineRevision: selected.timelineRevision,
      snapToleranceFrames: selected.snapToleranceFrames,
    },
  });

  const published = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  expect(published.roughMix).not.toBeNull();
  for (const purpose of [
    "staged_track",
    "narration_master",
    "rough_mix_output",
    "published_audio",
  ] as const) {
    expect(storageWork.some((work) => work.purpose === purpose)).toBe(true);
  }
  expect(storageWork.every(({ mode }) => mode === "stream_chunk")).toBe(true);
  expect(Math.max(...storageWork.map(({ byteLength }) => byteLength)))
    .toBeLessThanOrEqual(64 * 1024);
  expect(wholeFileReader).toHaveBeenCalled();
  expect(
    wholeFileReader.mock.calls.filter(
      ([path, maximumBytes]) =>
        maximumBytes === 512 * 1024 * 1024 ||
        /(?:\.bgm-audio-stage-|\.(?:flac|mp3|wav)$)/iu.test(String(path)),
    ),
  ).toEqual([]);
});

test("P90 revalidates each Beat Map track and binds its expected identity into rendering", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-verify-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "可信轨道.wav");
  const originalBytes = deterministicWaveFixture(300, 71);
  await writeFile(bgmPath, originalBytes);
  const renderRequests: BgmRoughMixRequest[] = [];
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-verify-v1",
    async analyze() {
      return bgmTrackAnalysisFixture(300, 112, -18);
    },
    async renderRoughMix(input) {
      renderRequests.push(structuredClone(input));
      const audioBytes = deterministicRoughMixWaveFixture(
        input.durationFrames,
        73,
      );
      await writeFile(input.outputPath, audioBytes, { mode: 0o600 });
      return roughMixFixture(input.outputPath, input.durationFrames, audioBytes);
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);

  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_verified_bgm",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  const track = selected.tracks[0]!;
  await engine.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_render_verified_bgm",
    input: {
      episodeId,
      expectedProjectRevision: selected.projectRevision,
      expectedTimelineRevision: selected.timelineRevision,
      snapToleranceFrames: selected.snapToleranceFrames,
    },
  });

  expect(renderRequests[0]?.tracks).toEqual([
    {
      artifactId: track.artifactId,
      inputPath: expect.stringContaining(
        `/episodes/${episodeId}/bgm/assets/${track.artifactId}.wav`,
      ),
      expectedByteLength: originalBytes.byteLength,
      expectedSha256: track.sha256,
      expectedMediaType: "audio/wav",
      expectedDurationFrames: 300,
      expectedSampleRateHz: 8_000,
      expectedChannels: 1,
      storageAuthority: expect.any(Object),
    },
  ]);
  const trackStorageAuthority = renderRequests[0]!.tracks[0]!.storageAuthority!;
  const canonicalPackagePath = await realpath(packagePath);
  expect(trackStorageAuthority.projectRootPath).toBe(canonicalPackagePath);
  expect(trackStorageAuthority.directoryChain.map(({ path }) => path)).toEqual([
    canonicalPackagePath,
    join(canonicalPackagePath, "episodes"),
    join(canonicalPackagePath, "episodes", episodeId),
    join(canonicalPackagePath, "episodes", episodeId, "bgm"),
    join(canonicalPackagePath, "episodes", episodeId, "bgm", "assets"),
  ]);

  await writeFile(
    join(
      packagePath,
      `episodes/${episodeId}/bgm/assets/${track.artifactId}.wav`,
    ),
    deterministicWaveFixture(300, 79),
  );
  const rendered = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await expect(
    engine.execute({
      type: "episode.bgm.rough_mix.generate",
      commandId: "command_reject_tampered_bgm",
      input: {
        episodeId,
        expectedProjectRevision: rendered.projectRevision,
        expectedTimelineRevision: rendered.timelineRevision,
        snapToleranceFrames: rendered.snapToleranceFrames,
      },
    }),
  ).rejects.toMatchObject({ code: "bgm.input_changed" });
  expect(renderRequests).toHaveLength(1);
});

test.each([
  {
    mutation: "a second hard link",
    async apply(trackPath: string, rootPath: string) {
      await link(trackPath, join(rootPath, "轨道别名.wav"));
    },
  },
  {
    mutation: "a symlink replacement",
    async apply(trackPath: string, rootPath: string) {
      const movedPath = join(rootPath, "轨道原件.wav");
      await rename(trackPath, movedPath);
      await symlink(movedPath, trackPath);
    },
  },
])("P90 refuses $mutation before calling the adapter", async ({ apply }) => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-link-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "链接策略.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 81));
  let renderCalls = 0;
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-link-policy-v1",
    async analyze() {
      return bgmTrackAnalysisFixture(300, 108, -18);
    },
    async renderRoughMix() {
      renderCalls += 1;
      throw new Error("The adapter must not receive an untrusted track.");
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  await engine.execute({
    type: "episode.bgm.import",
    commandId: `command_import_link_policy_${renderCalls}`,
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  const track = selected.tracks[0]!;
  const trackPath = join(
    packagePath,
    `episodes/${episodeId}/bgm/assets/${track.artifactId}.wav`,
  );
  await apply(trackPath, rootPath);

  await expect(
    engine.execute({
      type: "episode.bgm.rough_mix.generate",
      commandId: `command_reject_link_policy_${renderCalls}`,
      input: {
        episodeId,
        expectedProjectRevision: selected.projectRevision,
        expectedTimelineRevision: selected.timelineRevision,
        snapToleranceFrames: selected.snapToleranceFrames,
      },
    }),
  ).rejects.toMatchObject({ code: "bgm.input_changed" });
  expect(renderCalls).toBe(0);
});

test("P90 rejects an assets directory replaced with identical track bytes at the storage boundary", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-dir-chain-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "目录身份.wav");
  const trackBytes = deterministicWaveFixture(300, 87);
  await writeFile(bgmPath, trackBytes);
  let armed = false;
  let replaced = false;
  let renderCalls = 0;
  let packagePath = "";
  const boundary: ProjectStoreFileSystemBoundary = {
    beforeEpisodeStorageAccess: async ({ operation, relativePath }) => {
      if (
        !armed ||
        replaced ||
        operation !== "read" ||
        !relativePath.includes("/bgm/assets/")
      ) {
        return;
      }
      replaced = true;
      const assetsPath = join(packagePath, relativePath, "..");
      const retainedAssetsPath = `${assetsPath}-retained`;
      await rename(assetsPath, retainedAssetsPath);
      await mkdir(assetsPath, { mode: 0o700 });
      await writeFile(
        join(assetsPath, relativePath.slice(relativePath.lastIndexOf("/") + 1)),
        trackBytes,
      );
      await writeFile(join(assetsPath, "replacement-sentinel"), "retain me");
    },
  };
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-dir-chain-v1",
    async analyze() {
      return bgmTrackAnalysisFixture(300, 116, -18);
    },
    async renderRoughMix() {
      renderCalls += 1;
      throw new Error("The adapter must not receive a track through a replaced directory.");
    },
  };
  const fixture = await createCompiledEpisodeFixture(
    rootPath,
    bgmAdapter,
    new ProjectStore(boundary),
  );
  ({ packagePath } = fixture);
  const { engine, index, episodeId, before } = fixture;
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_directory_identity_bgm",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  armed = true;

  await expect(
    engine.execute({
      type: "episode.bgm.rough_mix.generate",
      commandId: "command_reject_replaced_assets_directory",
      input: {
        episodeId,
        expectedProjectRevision: selected.projectRevision,
        expectedTimelineRevision: selected.timelineRevision,
        snapToleranceFrames: selected.snapToleranceFrames,
      },
    }),
  ).rejects.toMatchObject({ code: "bgm.input_changed" });
  expect(replaced).toBe(true);
  expect(renderCalls).toBe(0);
  await expect(
    readFile(
      join(packagePath, `episodes/${episodeId}/bgm/assets/replacement-sentinel`),
      "utf8",
    ),
  ).resolves.toBe("retain me");
});

test("P90 rejects a project ancestor replaced after prepare and before LocalBgmAdapter opens narration", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-adapter-dir-chain-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "适配器目录身份.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 89));
  const localAdapter = new LocalBgmAdapter();
  let replaced = false;
  let replacementSentinelPath = "";
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-adapter-dir-chain-v1",
    async analyze() {
      return bgmTrackAnalysisFixture(300, 119, -18);
    },
    async renderRoughMix(input) {
      replaced = true;
      const sourcesPath = dirname(dirname(input.narration.path));
      const retainedSourcesPath = `${sourcesPath}-retained`;
      await rename(sourcesPath, retainedSourcesPath);
      await cp(retainedSourcesPath, sourcesPath, { recursive: true });
      replacementSentinelPath = join(sourcesPath, "replacement-sentinel");
      await writeFile(replacementSentinelPath, "retain me");
      return localAdapter.renderRoughMix(input);
    },
  };
  const { engine, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_adapter_directory_identity_bgm",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });

  await expect(
    engine.execute({
      type: "episode.bgm.rough_mix.generate",
      commandId: "command_reject_adapter_directory_identity_change",
      input: {
        episodeId,
        expectedProjectRevision: selected.projectRevision,
        expectedTimelineRevision: selected.timelineRevision,
        snapToleranceFrames: selected.snapToleranceFrames,
      },
    }),
  ).rejects.toMatchObject({ code: "bgm.input_invalid" });
  expect(replaced).toBe(true);
  await expect(readFile(replacementSentinelPath, "utf8")).resolves.toBe(
    "retain me",
  );
});

test("P80 rejects staged storage replaced before LocalBgmAdapter opens analysis input", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-analysis-dir-chain-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "分析目录身份.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 91));
  const localAdapter = new LocalBgmAdapter();
  let replaced = false;
  let replacementSentinelPath = "";
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-analysis-dir-chain-v1",
    async analyze(input) {
      replaced = true;
      const assetsPath = dirname(input.inputPath);
      const retainedAssetsPath = `${assetsPath}-retained`;
      await rename(assetsPath, retainedAssetsPath);
      await cp(retainedAssetsPath, assetsPath, { recursive: true });
      replacementSentinelPath = join(assetsPath, "replacement-sentinel");
      await writeFile(replacementSentinelPath, "retain me");
      return localAdapter.analyze(input);
    },
    async renderRoughMix() {
      throw new Error("not used");
    },
  };
  const { engine, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);

  await expect(
    engine.execute({
      type: "episode.bgm.import",
      commandId: "command_reject_analysis_directory_identity_change",
      input: {
        episodeId,
        sourcePath: bgmPath,
        expectedProjectRevision: index.projectRevision,
        expectedTimelineRevision: before.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({ code: "bgm.input_invalid" });
  expect(replaced).toBe(true);
  await expect(readFile(replacementSentinelPath, "utf8")).resolves.toBe(
    "retain me",
  );
});

test("P80 keeps the directory identity captured by the stable write transaction", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-write-authority-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "写入事务目录身份.wav");
  await writeFile(bgmPath, deterministicClickTrackWaveFixture(300));
  let armed = false;
  let replaced = false;
  let packagePath = "";
  let replacementSentinelPath = "";
  const boundary: ProjectStoreFileSystemBoundary = {
    afterEpisodeStorageAccess: async ({ operation, relativePath }) => {
      if (
        !armed ||
        replaced ||
        operation !== "write" ||
        !relativePath.includes("/bgm/assets/")
      ) {
        return;
      }
      replaced = true;
      const assetsPath = join(packagePath, relativePath, "..");
      const retainedAssetsPath = `${assetsPath}-retained`;
      await rename(assetsPath, retainedAssetsPath);
      await cp(retainedAssetsPath, assetsPath, { recursive: true });
      replacementSentinelPath = join(assetsPath, "replacement-sentinel");
      await writeFile(replacementSentinelPath, "retain me");
    },
  };
  const fixture = await createCompiledEpisodeFixture(
    rootPath,
    new LocalBgmAdapter(),
    new ProjectStore(boundary),
  );
  ({ packagePath } = fixture);
  armed = true;

  await expect(
    fixture.engine.execute({
      type: "episode.bgm.import",
      commandId: "command_reject_recaptured_write_directory_identity",
      input: {
        episodeId: fixture.episodeId,
        sourcePath: bgmPath,
        expectedProjectRevision: fixture.index.projectRevision,
        expectedTimelineRevision: fixture.before.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({ code: "bgm.input_invalid" });
  expect(replaced).toBe(true);
  await expect(readFile(replacementSentinelPath, "utf8")).resolves.toBe(
    "retain me",
  );
});

test("Beat Map reads reject a replaced bgm directory even when the bytes are identical", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-beat-map-dir-chain-"));
  temporaryRoots.push(rootPath);
  const sourceBgmPath = join(rootPath, "节拍图目录.wav");
  await writeFile(sourceBgmPath, deterministicWaveFixture(300, 89));
  let armed = false;
  let replaced = false;
  let packagePath = "";
  let episodeId = "";
  const projectStore = new ProjectStore({
    beforeEpisodeStorageAccess: async ({ operation, relativePath }) => {
      if (
        !armed ||
        replaced ||
        operation !== "read" ||
        !relativePath.includes("/bgm/beat-map.")
      ) {
        return;
      }
      replaced = true;
      const bgmDirectory = join(packagePath, "episodes", episodeId, "bgm");
      const retainedDirectory = `${bgmDirectory}-retained`;
      const filename = relativePath.slice(relativePath.lastIndexOf("/") + 1);
      await rename(bgmDirectory, retainedDirectory);
      await mkdir(bgmDirectory, { mode: 0o700 });
      await writeFile(
        join(bgmDirectory, filename),
        await readFile(join(retainedDirectory, filename)),
      );
      await writeFile(join(bgmDirectory, "replacement-sentinel"), "retain me");
    },
  });
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-beat-map-dir-chain-v1",
    async analyze() {
      return bgmTrackAnalysisFixture(300, 118, -18);
    },
    async renderRoughMix() {
      throw new Error("not used");
    },
  };
  const fixture = await createCompiledEpisodeFixture(
    rootPath,
    bgmAdapter,
    projectStore,
  );
  ({ packagePath, episodeId } = fixture);
  await fixture.engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_before_beat_map_directory_replacement",
    input: {
      episodeId,
      sourcePath: sourceBgmPath,
      expectedProjectRevision: fixture.index.projectRevision,
      expectedTimelineRevision: fixture.before.timelineRevision,
    },
  });
  armed = true;

  await expect(
    fixture.engine.inspect({ type: "episode.bgm", input: { episodeId } }),
  ).rejects.toMatchObject({ code: "bgm.beat_map_invalid" });
  expect(replaced).toBe(true);
  await expect(
    readFile(join(packagePath, `episodes/${episodeId}/bgm/replacement-sentinel`), "utf8"),
  ).resolves.toBe("retain me");
});

test("Beat Map publication rejects a replaced bgm directory without deleting replacement files", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-beat-map-publish-dir-"));
  temporaryRoots.push(rootPath);
  const sourceBgmPath = join(rootPath, "发布目录.wav");
  await writeFile(sourceBgmPath, deterministicWaveFixture(300, 91));
  let armed = false;
  let replaced = false;
  let packagePath = "";
  let episodeId = "";
  const projectStore = new ProjectStore({
    beforeEpisodeStorageAccess: async ({ operation, relativePath }) => {
      if (
        !armed ||
        replaced ||
        operation !== "write" ||
        !relativePath.includes("/bgm/beat-map.")
      ) {
        return;
      }
      replaced = true;
      const bgmDirectory = join(packagePath, "episodes", episodeId, "bgm");
      await rename(bgmDirectory, `${bgmDirectory}-retained`);
      await mkdir(bgmDirectory, { mode: 0o700 });
      await writeFile(join(bgmDirectory, "replacement-sentinel"), "retain me");
    },
  });
  const fixture = await createCompiledEpisodeFixture(
    rootPath,
    {
      analysisVersion: "fixture-beat-map-publish-dir-v1",
      async analyze() {
        return bgmTrackAnalysisFixture(300, 120, -18);
      },
      async renderRoughMix() {
        throw new Error("not used");
      },
    },
    projectStore,
  );
  ({ packagePath, episodeId } = fixture);
  await fixture.engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_before_beat_map_publish_directory_replacement",
    input: {
      episodeId,
      sourcePath: sourceBgmPath,
      expectedProjectRevision: fixture.index.projectRevision,
      expectedTimelineRevision: fixture.before.timelineRevision,
    },
  });
  const selected = await fixture.engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  armed = true;

  await expect(
    fixture.engine.execute({
      type: "episode.bgm.plan.save",
      commandId: "command_reject_replaced_beat_map_publish_directory",
      input: {
        episodeId,
        expectedProjectRevision: selected.projectRevision,
        expectedTimelineRevision: selected.timelineRevision,
        plan: {
          snapToleranceFrames: selected.snapToleranceFrames + 1,
          clips: selected.clips,
          ducking: selected.ducking,
        },
      },
    }),
  ).rejects.toMatchObject({ code: "bgm.storage_invalid" });
  expect(replaced).toBe(true);
  await expect(
    readFile(join(packagePath, `episodes/${episodeId}/bgm/replacement-sentinel`), "utf8"),
  ).resolves.toBe("retain me");
});

test("P90 ignores a damaged unreferenced track and sends only referenced tracks to the adapter", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-referenced-only-"));
  temporaryRoots.push(rootPath);
  const firstPath = join(rootPath, "使用.wav");
  const unusedPath = join(rootPath, "未使用.wav");
  await writeFile(firstPath, deterministicWaveFixture(300, 93));
  await writeFile(unusedPath, deterministicWaveFixture(300, 95));
  const renderRequests: BgmRoughMixRequest[] = [];
  const fixture = await createCompiledEpisodeFixture(rootPath, {
    analysisVersion: "fixture-referenced-only-v1",
    async analyze() {
      return bgmTrackAnalysisFixture(300, 122, -18);
    },
    async renderRoughMix(input) {
      renderRequests.push(structuredClone(input));
      const bytes = deterministicRoughMixWaveFixture(input.durationFrames, 97);
      await writeFile(input.outputPath, bytes, { mode: 0o600 });
      return roughMixFixture(input.outputPath, input.durationFrames, bytes);
    },
  });
  await fixture.engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_referenced_track",
    input: {
      episodeId: fixture.episodeId,
      sourcePath: firstPath,
      expectedProjectRevision: fixture.index.projectRevision,
      expectedTimelineRevision: fixture.before.timelineRevision,
    },
  });
  const firstSelected = await fixture.engine.inspect({
    type: "episode.bgm",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_unreferenced_track",
    input: {
      episodeId: fixture.episodeId,
      sourcePath: unusedPath,
      expectedProjectRevision: firstSelected.projectRevision,
      expectedTimelineRevision: firstSelected.timelineRevision,
    },
  });
  const bothSelected = await fixture.engine.inspect({
    type: "episode.bgm",
    input: { episodeId: fixture.episodeId },
  });
  const usedTrack = bothSelected.tracks.find(
    ({ originalFilename }) => originalFilename === "使用.wav",
  )!;
  const unusedTrack = bothSelected.tracks.find(
    ({ originalFilename }) => originalFilename === "未使用.wav",
  )!;
  const usedClip = bothSelected.clips.find(
    ({ artifactId }) => artifactId === usedTrack.artifactId,
  )!;
  await fixture.engine.execute({
    type: "episode.bgm.plan.save",
    commandId: "command_keep_only_referenced_track",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: bothSelected.projectRevision,
      expectedTimelineRevision: bothSelected.timelineRevision,
      plan: {
        snapToleranceFrames: bothSelected.snapToleranceFrames,
        ducking: bothSelected.ducking,
        clips: [usedClip],
      },
    },
  });
  await writeFile(
    join(
      fixture.packagePath,
      `episodes/${fixture.episodeId}/bgm/assets/${unusedTrack.artifactId}.wav`,
    ),
    deterministicWaveFixture(300, 99),
  );
  const planned = await fixture.engine.inspect({
    type: "episode.bgm",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_render_without_unreferenced_track",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: planned.projectRevision,
      expectedTimelineRevision: planned.timelineRevision,
      snapToleranceFrames: planned.snapToleranceFrames,
    },
  });

  expect(renderRequests).toHaveLength(1);
  expect(renderRequests[0]!.tracks.map(({ artifactId }) => artifactId)).toEqual([
    usedTrack.artifactId,
  ]);
});

test("reopening completes a P80 whose verified Beat Map was published before its DAG output", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-published-before-dag-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "已发布节拍.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 82));
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-published-before-dag-v1",
    async analyze() {
      return bgmTrackAnalysisFixture(300, 114, -18);
    },
    async renderRoughMix() {
      throw new Error("not used");
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_before_p80_dag_crash",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const manifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    id: string;
    updatedAt: string;
    episodes: Array<{ id: string; bgm?: { beatMapSha256: string } }>;
  };
  const beatMapSha256 = manifest.episodes.find(({ id }) => id === episodeId)!
    .bgm!.beatMapSha256;
  const publishedDag = await new DagStateStore().inspect(
    packagePath,
    manifest.id,
  );
  await engine.execute({
    type: "project.close",
    commandId: "command_close_after_beat_map_publish",
  });
  const interruptedDag = {
    ...publishedDag,
    nodes: publishedDag.nodes.map((node) => {
      if (
        node.type === "bgm.select_and_analyze" &&
        node.scope.episodeId === episodeId
      ) {
        const { finishedAt: _finishedAt, problem: _problem, ...base } = node;
        return {
          ...base,
          status: "running" as const,
          outputs: [],
          attempts: 1,
          startedAt: manifest.updatedAt,
          checkpoint: {
            schemaVersion: 1,
            baselineProjectRevision: index.projectRevision,
            baselineBeatMapSha256: null,
            baselineAnalysisInputHashes: null,
          },
        };
      }
      if (node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId) {
        const {
          cacheKey: _cacheKey,
          checkpoint: _checkpoint,
          finishedAt: _finishedAt,
          problem: _problem,
          startedAt: _startedAt,
          ...base
        } = node;
        return {
          ...base,
          status: "pending" as const,
          inputHashes: {},
          outputs: [],
          attempts: 0,
        };
      }
      return node;
    }),
  };
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(interruptedDag),
  );

  const reopened = trackEngine(
    createProductionEngine({
      agentRunner: new OneSentenceAnalysisRunner(
        "少年踏入山门，抬头看见云海翻涌。",
      ),
    }),
  );
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_after_p80_publish_crash",
    input: { packagePath },
  });
  const recovered = await new DagStateStore().inspect(packagePath, manifest.id);
  expect(
    recovered.nodes.find(
      (node) =>
        node.type === "bgm.select_and_analyze" &&
        node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "succeeded",
    outputs: [{ name: "beat_map", sha256: beatMapSha256 }],
  });
  expect(
    recovered.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "ready",
    inputHashes: { beat_map_sha256: beatMapSha256 },
    outputs: [],
  });
});

test("reopening rejects a Beat Map bound to a different locked Narration Master", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-narration-lineage-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "错误旁白权威.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 83));
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, {
      analysisVersion: "fixture-narration-lineage-v1",
      async analyze() {
        return bgmTrackAnalysisFixture(300, 116, -18);
      },
      async renderRoughMix() {
        throw new Error("not used");
      },
    });
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_before_narration_lineage_tamper",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_before_narration_lineage_tamper",
  });

  const manifestPath = join(packagePath, "project.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    id: string;
    episodes: Array<{
      id: string;
      bgm?: { beatMapPath: string; beatMapSha256: string };
    }>;
  };
  const reference = manifest.episodes.find(({ id }) => id === episodeId)!;
  const beatMap = JSON.parse(
    await readFile(join(packagePath, reference.bgm!.beatMapPath), "utf8"),
  ) as Record<string, unknown>;
  beatMap.narrationMasterSha256 = "0".repeat(64);
  const serialized = `${JSON.stringify(beatMap, null, 2)}\n`;
  const beatMapSha256 = createHash("sha256").update(serialized).digest("hex");
  const beatMapPath =
    `episodes/${episodeId}/bgm/beat-map.${beatMapSha256}.json`;
  await writeFile(join(packagePath, beatMapPath), serialized);
  reference.bgm = { beatMapPath, beatMapSha256 };
  await writeFile(manifestPath, canonicalJson(manifest));

  const reopened = trackEngine(createProductionEngine());
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_tampered_narration_lineage",
    input: { packagePath },
  });
  await expect(
    reopened.inspect({ type: "episode.bgm", input: { episodeId } }),
  ).rejects.toMatchObject({ code: "bgm.beat_map_invalid" });
  const reconciled = await new DagStateStore().inspect(packagePath, manifest.id);
  expect(
    reconciled.nodes.find(
      (node) =>
        node.type === "bgm.select_and_analyze" &&
        node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({ status: "ready", outputs: [] });
  expect(
    reconciled.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({ status: "pending", outputs: [] });
});

test("reopening rejects a Beat Map with an oversized clip ID", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-oversized-clip-id-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "超长片段标识.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 85));
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, {
      analysisVersion: "fixture-oversized-clip-id-v1",
      async analyze() {
        return bgmTrackAnalysisFixture(300, 117, -18);
      },
      async renderRoughMix() {
        throw new Error("not used");
      },
    });
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_before_oversized_clip_id_tamper",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_before_oversized_clip_id_tamper",
  });

  const manifestPath = join(packagePath, "project.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    id: string;
    episodes: Array<{
      id: string;
      bgm?: { beatMapPath: string; beatMapSha256: string };
    }>;
  };
  const reference = manifest.episodes.find(({ id }) => id === episodeId)!;
  const beatMap = JSON.parse(
    await readFile(join(packagePath, reference.bgm!.beatMapPath), "utf8"),
  ) as { mixPlan: { clips: Array<{ id: string }> } };
  beatMap.mixPlan.clips[0]!.id = `bgm_clip_${"a".repeat(152)}`;
  const serialized = `${JSON.stringify(beatMap, null, 2)}\n`;
  const beatMapSha256 = createHash("sha256").update(serialized).digest("hex");
  const beatMapPath =
    `episodes/${episodeId}/bgm/beat-map.${beatMapSha256}.json`;
  await writeFile(join(packagePath, beatMapPath), serialized);
  reference.bgm = { beatMapPath, beatMapSha256 };
  await writeFile(manifestPath, canonicalJson(manifest));

  const reopened = trackEngine(createProductionEngine());
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_oversized_clip_id",
    input: { packagePath },
  });
  await expect(
    reopened.inspect({ type: "episode.bgm", input: { episodeId } }),
  ).rejects.toMatchObject({ code: "bgm.beat_map_invalid" });
  const reconciled = await new DagStateStore().inspect(packagePath, manifest.id);
  expect(
    reconciled.nodes.find(
      (node) =>
        node.type === "bgm.select_and_analyze" &&
        node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({ status: "ready", outputs: [] });
  expect(
    reconciled.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({ status: "pending", outputs: [] });
});

test("reopening rewinds a waiting P80 when its previously published Beat Map is damaged", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-waiting-damaged-authority-"),
  );
  temporaryRoots.push(rootPath);
  const firstBgmPath = join(rootPath, "已发布节拍.wav");
  const secondBgmPath = join(rootPath, "待分析节拍.wav");
  await writeFile(firstBgmPath, deterministicWaveFixture(300, 87));
  await writeFile(secondBgmPath, deterministicWaveFixture(300, 88));
  let analysisAttempts = 0;
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, {
      analysisVersion: "fixture-waiting-damaged-authority-v1",
      async analyze() {
        analysisAttempts += 1;
        if (analysisAttempts === 2) {
          throw new BgmAdapterProblem("bgm.tools_missing", false);
        }
        return bgmTrackAnalysisFixture(300, 117, -18);
      },
      async renderRoughMix() {
        throw new Error("not used");
      },
    });
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_publish_bgm_before_waiting_authority_damage",
    input: {
      episodeId,
      sourcePath: firstBgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const published = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await expect(
    engine.execute({
      type: "episode.bgm.import",
      commandId: "command_wait_for_tools_after_bgm_publication",
      input: {
        episodeId,
        sourcePath: secondBgmPath,
        expectedProjectRevision: published.projectRevision,
        expectedTimelineRevision: published.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({ code: "bgm.tools_missing" });
  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({ stageStates: { "stage.rhythm": "waiting" } });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_before_waiting_authority_damage",
  });

  const manifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    id: string;
    episodes: Array<{
      id: string;
      bgm?: { beatMapPath: string };
    }>;
  };
  const beatMapPath = manifest.episodes.find(({ id }) => id === episodeId)!.bgm!
    .beatMapPath;
  await writeFile(join(packagePath, beatMapPath), "{damaged", "utf8");

  const reopened = trackEngine(
    createProductionEngine({
      agentRunner: new OneSentenceAnalysisRunner(
        "少年踏入山门，抬头看见云海翻涌。",
      ),
    }),
  );
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_waiting_damaged_bgm_authority",
    input: { packagePath },
  });
  await expect(
    reopened.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({ stageStates: { "stage.rhythm": "ready" } });
  const reconciled = await new DagStateStore().inspect(
    packagePath,
    manifest.id,
  );
  expect(
    reconciled.nodes.find(
      (node) =>
        node.type === "bgm.select_and_analyze" &&
        node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({ status: "ready", outputs: [] });
  expect(
    reconciled.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({ status: "pending", outputs: [] });
  expect(reconciled.pendingInteractions).not.toContainEqual(
    expect.objectContaining({
      nodeId: expect.stringContaining(episodeId),
      kind: "missing_configuration",
    }),
  );
});

test("reopening degrades a damaged rough mix without discarding Beat Map authority", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-failed-damaged-authority-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "已发布粗剪.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 89));
  let mixAttempts = 0;
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-failed-damaged-authority-v1",
    async analyze() {
      return bgmTrackAnalysisFixture(300, 119, -18);
    },
    async renderRoughMix(input) {
      mixAttempts += 1;
      if (mixAttempts === 2) {
        throw new BgmAdapterProblem("bgm.mix_failed", true);
      }
      const audioBytes = deterministicRoughMixWaveFixture(
        input.durationFrames,
        93,
      );
      await writeFile(input.outputPath, audioBytes, { mode: 0o600 });
      return roughMixFixture(
        input.outputPath,
        input.durationFrames,
        audioBytes,
      );
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_bgm_before_failed_authority_damage",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await engine.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_publish_mix_before_failed_authority_damage",
    input: {
      episodeId,
      expectedProjectRevision: selected.projectRevision,
      expectedTimelineRevision: selected.timelineRevision,
      snapToleranceFrames: selected.snapToleranceFrames,
    },
  });
  const published = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await expect(
    engine.execute({
      type: "episode.bgm.rough_mix.generate",
      commandId: "command_fail_mix_after_authority_publication",
      input: {
        episodeId,
        expectedProjectRevision: published.projectRevision,
        expectedTimelineRevision: published.timelineRevision,
        snapToleranceFrames: published.snapToleranceFrames,
      },
    }),
  ).rejects.toMatchObject({ code: "bgm.mix_failed" });
  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({ stageStates: { "stage.rhythm": "failed" } });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_before_failed_authority_damage",
  });

  const manifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    id: string;
    episodes: Array<{
      id: string;
      bgm?: {
        beatMapSha256: string;
        roughMix?: { relativePath: string };
      };
    }>;
  };
  const episodeBgm = manifest.episodes.find(({ id }) => id === episodeId)!.bgm!;
  const roughMixPath = episodeBgm.roughMix!.relativePath;
  await writeFile(join(packagePath, roughMixPath), Uint8Array.from([0]));

  const reopened = trackEngine(
    createProductionEngine({
      agentRunner: new OneSentenceAnalysisRunner(
        "少年踏入山门，抬头看见云海翻涌。",
      ),
      bgmAdapter,
    }),
  );
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_failed_damaged_bgm_authority",
    input: { packagePath },
  });
  await expect(
    reopened.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({ stageStates: { "stage.rhythm": "ready" } });
  await expect(
    reopened.inspect({ type: "episode.bgm", input: { episodeId } }),
  ).resolves.toMatchObject({
    status: "selected",
    tracks: published.tracks,
    clips: published.clips,
    roughMix: null,
    problem: { code: "bgm.mix_invalid", retryable: true },
  });
  const reconciled = await new DagStateStore().inspect(
    packagePath,
    manifest.id,
  );
  expect(
    reconciled.nodes.find(
      (node) =>
        node.type === "bgm.select_and_analyze" &&
        node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "succeeded",
    outputs: [{ name: "beat_map", sha256: episodeBgm.beatMapSha256 }],
  });
  expect(
    reconciled.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "ready",
    attempts: 0,
    inputHashes: { beat_map_sha256: episodeBgm.beatMapSha256 },
    outputs: [],
  });

  const degraded = await reopened.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await reopened.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_recover_same_sha_damaged_bgm_authority",
    input: {
      episodeId,
      expectedProjectRevision: degraded.projectRevision,
      expectedTimelineRevision: degraded.timelineRevision,
      snapToleranceFrames: degraded.snapToleranceFrames,
    },
  });
  const recovered = await reopened.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  expect(recovered).toMatchObject({
    status: "ready",
    tracks: published.tracks,
    clips: published.clips,
    roughMix: { sha256: published.roughMix!.sha256 },
    problem: null,
  });
  expect(mixAttempts).toBe(3);

  const recoveredManifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    episodes: Array<{
      id: string;
      bgm?: { roughMix?: { relativePath: string; sha256: string } };
    }>;
  };
  const recoveredRoughMix = recoveredManifest.episodes.find(
    ({ id }) => id === episodeId,
  )!.bgm!.roughMix!;
  expect(recoveredRoughMix.relativePath).toMatch(
    new RegExp(
      `^episodes/${episodeId}/bgm/rough-mix\\.${published.roughMix!.sha256}` +
        "\\.recovery-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-" +
        "[a-f0-9]{4}-[a-f0-9]{12}\\.wav$",
    ),
  );
  await expect(readFile(join(packagePath, roughMixPath))).resolves.toEqual(
    Buffer.from([0]),
  );
  expect(
    createHash("sha256")
      .update(await readFile(join(packagePath, recoveredRoughMix.relativePath)))
      .digest("hex"),
  ).toBe(published.roughMix!.sha256);

  await reopened.execute({
    type: "project.close",
    commandId: "command_close_before_second_same_sha_recovery",
  });
  await rm(join(packagePath, recoveredRoughMix.relativePath));
  const reopenedAgain = trackEngine(
    createProductionEngine({
      agentRunner: new OneSentenceAnalysisRunner(
        "少年踏入山门，抬头看见云海翻涌。",
      ),
      bgmAdapter,
    }),
  );
  await reopenedAgain.execute({
    type: "project.open",
    commandId: "command_reopen_missing_same_sha_recovery",
    input: { packagePath },
  });
  const degradedAgain = await reopenedAgain.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await reopenedAgain.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_recover_same_sha_damaged_bgm_authority_again",
    input: {
      episodeId,
      expectedProjectRevision: degradedAgain.projectRevision,
      expectedTimelineRevision: degradedAgain.timelineRevision,
      snapToleranceFrames: degradedAgain.snapToleranceFrames,
    },
  });
  const recoveredAgainManifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    episodes: Array<{
      id: string;
      bgm?: { roughMix?: { relativePath: string; sha256: string } };
    }>;
  };
  const recoveredAgainRoughMix = recoveredAgainManifest.episodes.find(
    ({ id }) => id === episodeId,
  )!.bgm!.roughMix!;
  expect(recoveredAgainRoughMix.relativePath).not.toBe(
    recoveredRoughMix.relativePath,
  );
  expect(recoveredAgainRoughMix.relativePath).toMatch(
    new RegExp(
      `^episodes/${episodeId}/bgm/rough-mix\\.${published.roughMix!.sha256}` +
        "\\.recovery-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-" +
        "[a-f0-9]{4}-[a-f0-9]{12}\\.wav$",
    ),
  );
  await expect(readFile(join(packagePath, roughMixPath))).resolves.toEqual(
    Buffer.from([0]),
  );
  expect(mixAttempts).toBe(4);
});

test("reopening degrades a missing rough mix and P90 republishes its standard CAS path", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-missing-authority-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "丢失粗剪.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 95));
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-missing-authority-v1",
    async analyze() {
      return bgmTrackAnalysisFixture(300, 121, -18);
    },
    async renderRoughMix(input) {
      const audioBytes = deterministicRoughMixWaveFixture(
        input.durationFrames,
        97,
      );
      await writeFile(input.outputPath, audioBytes, { mode: 0o600 });
      return roughMixFixture(
        input.outputPath,
        input.durationFrames,
        audioBytes,
      );
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_bgm_before_missing_authority",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await engine.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_publish_mix_before_missing_authority",
    input: {
      episodeId,
      expectedProjectRevision: selected.projectRevision,
      expectedTimelineRevision: selected.timelineRevision,
      snapToleranceFrames: selected.snapToleranceFrames,
    },
  });
  const published = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_before_missing_bgm_authority",
  });
  const manifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    id: string;
    episodes: Array<{
      id: string;
      bgm?: {
        beatMapSha256: string;
        roughMix?: { relativePath: string; sha256: string };
      };
    }>;
  };
  const episodeBgm = manifest.episodes.find(({ id }) => id === episodeId)!.bgm!;
  const standardRoughMixPath = episodeBgm.roughMix!.relativePath;
  await rm(join(packagePath, standardRoughMixPath));

  const reopened = trackEngine(
    createProductionEngine({
      agentRunner: new OneSentenceAnalysisRunner(
        "少年踏入山门，抬头看见云海翻涌。",
      ),
      bgmAdapter,
    }),
  );
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_missing_bgm_authority",
    input: { packagePath },
  });
  const degraded = await reopened.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  expect(degraded).toMatchObject({
    status: "selected",
    tracks: published.tracks,
    clips: published.clips,
    roughMix: null,
    problem: { code: "bgm.mix_invalid", retryable: true },
  });
  const reconciled = await new DagStateStore().inspect(
    packagePath,
    manifest.id,
  );
  expect(
    reconciled.nodes.find(
      (node) =>
        node.type === "bgm.select_and_analyze" &&
        node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "succeeded",
    outputs: [{ name: "beat_map", sha256: episodeBgm.beatMapSha256 }],
  });
  expect(
    reconciled.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({ status: "ready", attempts: 0, outputs: [] });

  await reopened.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_republish_missing_bgm_authority",
    input: {
      episodeId,
      expectedProjectRevision: degraded.projectRevision,
      expectedTimelineRevision: degraded.timelineRevision,
      snapToleranceFrames: degraded.snapToleranceFrames,
    },
  });
  await expect(
    reopened.inspect({ type: "episode.bgm", input: { episodeId } }),
  ).resolves.toMatchObject({
    status: "ready",
    roughMix: { sha256: published.roughMix!.sha256 },
    problem: null,
  });
  const repairedManifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    episodes: Array<{
      id: string;
      bgm?: { roughMix?: { relativePath: string } };
    }>;
  };
  expect(
    repairedManifest.episodes.find(({ id }) => id === episodeId)!.bgm!
      .roughMix!.relativePath,
  ).toBe(standardRoughMixPath);
});

test("reopening degrades a checksum-valid rough mix with mismatched WAV metadata", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-metadata-authority-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "元数据粗剪.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 99));
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-metadata-authority-v1",
    async analyze() {
      return bgmTrackAnalysisFixture(300, 123, -18);
    },
    async renderRoughMix(input) {
      const audioBytes = deterministicRoughMixWaveFixture(
        input.durationFrames,
        101,
      );
      await writeFile(input.outputPath, audioBytes, { mode: 0o600 });
      return roughMixFixture(
        input.outputPath,
        input.durationFrames,
        audioBytes,
      );
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_bgm_before_metadata_mismatch",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await engine.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_publish_mix_before_metadata_mismatch",
    input: {
      episodeId,
      expectedProjectRevision: selected.projectRevision,
      expectedTimelineRevision: selected.timelineRevision,
      snapToleranceFrames: selected.snapToleranceFrames,
    },
  });
  const published = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_before_metadata_mismatch",
  });

  const manifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    id: string;
    episodes: Array<{
      id: string;
      bgm?: {
        beatMapSha256: string;
        roughMix?: { relativePath: string; sha256: string };
      };
    }>;
  } & Record<string, unknown>;
  const episodeBgm = manifest.episodes.find(({ id }) => id === episodeId)!.bgm!;
  const originalRoughMixPath = episodeBgm.roughMix!.relativePath;
  const mismatchedWave = await readFile(
    join(packagePath, originalRoughMixPath),
  );
  mismatchedWave.writeUInt32LE(44_100, 24);
  const mismatchedSha256 = createHash("sha256")
    .update(mismatchedWave)
    .digest("hex");
  const mismatchedRelativePath =
    `episodes/${episodeId}/bgm/rough-mix.${mismatchedSha256}.wav`;
  await writeFile(join(packagePath, mismatchedRelativePath), mismatchedWave, {
    mode: 0o600,
  });
  episodeBgm.roughMix!.relativePath = mismatchedRelativePath;
  episodeBgm.roughMix!.sha256 = mismatchedSha256;
  await writeFile(
    join(packagePath, "project.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  const reopened = trackEngine(
    createProductionEngine({
      agentRunner: new OneSentenceAnalysisRunner(
        "少年踏入山门，抬头看见云海翻涌。",
      ),
      bgmAdapter,
    }),
  );
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_metadata_mismatch",
    input: { packagePath },
  });
  const degraded = await reopened.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  expect(degraded).toMatchObject({
    status: "selected",
    tracks: published.tracks,
    clips: published.clips,
    roughMix: null,
    problem: { code: "bgm.mix_invalid", retryable: true },
  });
  const reconciled = await new DagStateStore().inspect(
    packagePath,
    manifest.id,
  );
  expect(
    reconciled.nodes.find(
      (node) =>
        node.type === "bgm.select_and_analyze" &&
        node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "succeeded",
    outputs: [{ name: "beat_map", sha256: episodeBgm.beatMapSha256 }],
  });
  expect(
    reconciled.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({ status: "ready", attempts: 0, outputs: [] });

  await reopened.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_recover_metadata_mismatch",
    input: {
      episodeId,
      expectedProjectRevision: degraded.projectRevision,
      expectedTimelineRevision: degraded.timelineRevision,
      snapToleranceFrames: degraded.snapToleranceFrames,
    },
  });
  await expect(
    reopened.inspect({ type: "episode.bgm", input: { episodeId } }),
  ).resolves.toMatchObject({
    status: "ready",
    roughMix: { sha256: published.roughMix!.sha256 },
    problem: null,
  });
  const retainedMismatchPath = join(packagePath, mismatchedRelativePath);
  await expect(lstat(retainedMismatchPath)).resolves.toMatchObject({
    size: mismatchedWave.byteLength,
  });
  const retainedMismatchHandle = await open(retainedMismatchPath, "r");
  const retainedSampleRate = Buffer.alloc(4);
  try {
    await retainedMismatchHandle.read(retainedSampleRate, 0, 4, 24);
  } finally {
    await retainedMismatchHandle.close();
  }
  expect(retainedSampleRate.readUInt32LE()).toBe(44_100);
});

test("reopening completes a P90 whose verified rough mix was published at the same recorded instant", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-p90-published-before-dag-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "已发布粗剪.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 84));
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-p90-published-before-dag-v1",
    async analyze() {
      return bgmTrackAnalysisFixture(300, 118, -18);
    },
    async renderRoughMix(input) {
      const audioBytes = deterministicRoughMixWaveFixture(
        input.durationFrames,
        91,
      );
      await writeFile(input.outputPath, audioBytes, { mode: 0o600 });
      return roughMixFixture(input.outputPath, input.durationFrames, audioBytes);
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_before_p90_dag_crash",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await engine.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_render_before_p90_dag_crash",
    input: {
      episodeId,
      expectedProjectRevision: selected.projectRevision,
      expectedTimelineRevision: selected.timelineRevision,
      snapToleranceFrames: selected.snapToleranceFrames,
    },
  });
  const manifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    id: string;
    updatedAt: string;
    episodes: Array<{
      id: string;
      bgm?: { roughMix?: { sha256: string } };
    }>;
  };
  const roughMixSha256 = manifest.episodes.find(({ id }) => id === episodeId)!
    .bgm!.roughMix!.sha256;
  const publishedDag = await new DagStateStore().inspect(
    packagePath,
    manifest.id,
  );
  await engine.execute({
    type: "project.close",
    commandId: "command_close_after_rough_mix_publish",
  });
  const interruptedDag = {
    ...publishedDag,
    nodes: publishedDag.nodes.map((node) => {
      if (node.type !== "bgm.rough_mix" || node.scope.episodeId !== episodeId) {
        return node;
      }
      const { finishedAt: _finishedAt, problem: _problem, ...base } = node;
      return {
        ...base,
        status: "running" as const,
        outputs: [],
        attempts: 1,
        startedAt: manifest.updatedAt,
        checkpoint: {
          schemaVersion: 1,
          baselineProjectRevision: selected.projectRevision,
          baselineRoughMixSha256: null,
        },
      };
    }),
  };
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(interruptedDag),
  );

  const reopened = trackEngine(
    createProductionEngine({
      agentRunner: new OneSentenceAnalysisRunner(
        "少年踏入山门，抬头看见云海翻涌。",
      ),
    }),
  );
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_after_p90_publish_crash",
    input: { packagePath },
  });
  const recovered = await new DagStateStore().inspect(packagePath, manifest.id);
  expect(
    recovered.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "succeeded",
    outputs: [{ name: "rough_mix", sha256: roughMixSha256 }],
  });
});

test("reopening does not attribute a plan-only Beat Map publication to a running P80", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-plan-only-p80-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "方案变更.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 86));
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-plan-only-p80-v1",
    async analyze() {
      return bgmTrackAnalysisFixture(300, 120, -18);
    },
    async renderRoughMix() {
      throw new Error("not used");
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_before_plan_only_change",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const initial = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  const initialManifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    id: string;
    episodes: Array<{ id: string; bgm?: { beatMapSha256: string } }>;
  };
  const initialBeatMapSha256 = initialManifest.episodes.find(
    ({ id }) => id === episodeId,
  )!.bgm!.beatMapSha256;
  const initialDag = await new DagStateStore().inspect(
    packagePath,
    initialManifest.id,
  );
  const initialAnalysis = initialDag.nodes.find(
    (node) =>
      node.type === "bgm.select_and_analyze" &&
      node.scope.episodeId === episodeId,
  )!;
  await engine.execute({
    type: "episode.bgm.plan.save",
    commandId: "command_save_plan_during_p80_attempt",
    input: {
      episodeId,
      expectedProjectRevision: initial.projectRevision,
      expectedTimelineRevision: initial.timelineRevision,
      plan: {
        snapToleranceFrames: initial.snapToleranceFrames,
        ducking: initial.ducking,
        clips: initial.clips.map((clip) => ({ ...clip, gainDb: -19 })),
      },
    },
  });
  const currentManifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    id: string;
    updatedAt: string;
    episodes: Array<{ id: string; bgm?: { beatMapSha256: string } }>;
  };
  const currentBeatMapSha256 = currentManifest.episodes.find(
    ({ id }) => id === episodeId,
  )!.bgm!.beatMapSha256;
  expect(currentBeatMapSha256).not.toBe(initialBeatMapSha256);
  const currentDag = await new DagStateStore().inspect(
    packagePath,
    currentManifest.id,
  );
  const currentAnalysis = currentDag.nodes.find(
    (node) =>
      node.type === "bgm.select_and_analyze" &&
      node.scope.episodeId === episodeId,
  )!;
  expect(currentAnalysis.inputHashes).toEqual(initialAnalysis.inputHashes);
  await engine.execute({
    type: "project.close",
    commandId: "command_close_after_plan_only_publication",
  });
  const interruptedDag = {
    ...currentDag,
    nodes: currentDag.nodes.map((node) => {
      if (
        node.type === "bgm.select_and_analyze" &&
        node.scope.episodeId === episodeId
      ) {
        const { finishedAt: _finishedAt, problem: _problem, ...base } = node;
        return {
          ...base,
          status: "running" as const,
          outputs: [],
          attempts: 1,
          startedAt: currentManifest.updatedAt,
          checkpoint: {
            schemaVersion: 1,
            baselineProjectRevision: initial.projectRevision,
            baselineBeatMapSha256: initialBeatMapSha256,
            baselineAnalysisInputHashes: initialAnalysis.inputHashes,
          },
        };
      }
      if (node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId) {
        const {
          cacheKey: _cacheKey,
          checkpoint: _checkpoint,
          finishedAt: _finishedAt,
          problem: _problem,
          startedAt: _startedAt,
          ...base
        } = node;
        return {
          ...base,
          status: "pending" as const,
          inputHashes: {},
          outputs: [],
          attempts: 0,
        };
      }
      return node;
    }),
  };
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(interruptedDag),
  );

  const reopened = trackEngine(
    createProductionEngine({
      agentRunner: new OneSentenceAnalysisRunner(
        "少年踏入山门，抬头看见云海翻涌。",
      ),
    }),
  );
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_after_plan_only_publication",
    input: { packagePath },
  });
  const recovered = await new DagStateStore().inspect(
    packagePath,
    currentManifest.id,
  );
  expect(
    recovered.nodes.find(
      (node) =>
        node.type === "bgm.select_and_analyze" &&
        node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "failed",
    outputs: [],
    problem: {
      code: "bgm.analysis_interrupted",
      retryable: true,
    },
  });
  await expect(
    reopened.inspect({ type: "episode.bgm", input: { episodeId } }),
  ).resolves.toMatchObject({
    clips: [expect.objectContaining({ gainDb: -19 })],
  });
});

test("reopening repairs an old succeeded P90 from the verified current Beat Map", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-repair-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "旧粗剪.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 83));
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-repair-v1",
    async analyze() {
      return bgmTrackAnalysisFixture(300, 116, -19);
    },
    async renderRoughMix(input) {
      const audioBytes = deterministicRoughMixWaveFixture(
        input.durationFrames,
        89,
      );
      await writeFile(input.outputPath, audioBytes, { mode: 0o600 });
      return roughMixFixture(input.outputPath, input.durationFrames, audioBytes);
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_repair_bgm",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await engine.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_render_old_repair_bgm",
    input: {
      episodeId,
      expectedProjectRevision: selected.projectRevision,
      expectedTimelineRevision: selected.timelineRevision,
      snapToleranceFrames: selected.snapToleranceFrames,
    },
  });
  const oldDag = await new DagStateStore().inspect(
    packagePath,
    (await engine.inspect({ type: "project.snapshot" })).project.id,
  );
  const oldRoughMix = oldDag.nodes.find(
    (node) =>
      node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
  )!;
  expect(oldRoughMix.status).toBe("succeeded");

  const oldReady = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await engine.execute({
    type: "episode.bgm.plan.save",
    commandId: "command_save_new_plan_before_dag_crash",
    input: {
      episodeId,
      expectedProjectRevision: oldReady.projectRevision,
      expectedTimelineRevision: oldReady.timelineRevision,
      plan: {
        snapToleranceFrames: oldReady.snapToleranceFrames,
        ducking: oldReady.ducking,
        clips: oldReady.clips.map((clip) => ({ ...clip, gainDb: -17 })),
      },
    },
  });
  const current = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  expect(current.roughMix).toBeNull();
  await engine.execute({
    type: "project.close",
    commandId: "command_close_before_dag_crash_repair",
  });

  await writeFile(
    join(packagePath, "dag/state.json"),
    `${JSON.stringify(oldDag, null, 2)}\n`,
  );
  const manifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    id: string;
    episodes: Array<{
      id: string;
      bgm?: { beatMapSha256: string; roughMix?: { sha256: string } };
    }>;
  };
  const currentBeatMapSha256 = manifest.episodes.find(
    ({ id }) => id === episodeId,
  )!.bgm!.beatMapSha256;
  expect(currentBeatMapSha256).not.toBe(
    oldRoughMix.inputHashes.beat_map_sha256,
  );

  const reopened = trackEngine(
    createProductionEngine({
      agentRunner: new OneSentenceAnalysisRunner(
        "少年踏入山门，抬头看见云海翻涌。",
      ),
    }),
  );
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_after_dag_crash",
    input: { packagePath },
  });
  const repaired = await new DagStateStore().inspect(packagePath, manifest.id);
  const repairedAnalysis = repaired.nodes.find(
    (node) =>
      node.type === "bgm.select_and_analyze" &&
      node.scope.episodeId === episodeId,
  );
  const repairedRoughMix = repaired.nodes.find(
    (node) =>
      node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
  );
  expect(repairedAnalysis).toMatchObject({
    status: "succeeded",
    outputs: [{ name: "beat_map", sha256: currentBeatMapSha256 }],
  });
  expect(repairedRoughMix).toMatchObject({
    status: "ready",
    inputHashes: { beat_map_sha256: currentBeatMapSha256 },
    outputs: [],
  });
  expect(repairedRoughMix?.outputs).not.toEqual(oldRoughMix.outputs);
});

test("changing the analyzer version starts a clean single-version Beat Map", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-version-"));
  temporaryRoots.push(rootPath);
  const firstPath = join(rootPath, "旧分析.wav");
  const secondPath = join(rootPath, "新分析.wav");
  await writeFile(firstPath, deterministicWaveFixture(300, 97));
  await writeFile(secondPath, deterministicWaveFixture(240, 101));
  let analysisVersion = "fixture-version-v1";
  let announceCleanAnalysisStarted!: () => void;
  let releaseCleanAnalysis!: () => void;
  const cleanAnalysisStarted = new Promise<void>((resolve) => {
    announceCleanAnalysisStarted = resolve;
  });
  const cleanAnalysisRelease = new Promise<void>((resolve) => {
    releaseCleanAnalysis = resolve;
  });
  const analyses = [
    bgmTrackAnalysisFixture(300, 100, -18),
    bgmTrackAnalysisFixture(240, 124, -20),
  ];
  const bgmAdapter: BgmAdapter = {
    get analysisVersion() {
      return analysisVersion;
    },
    async analyze() {
      const next = analyses.shift()!;
      if (analysisVersion === "fixture-version-v2") {
        announceCleanAnalysisStarted();
        await cleanAnalysisRelease;
      }
      return next;
    },
    async renderRoughMix() {
      throw new Error("not used");
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_old_analysis_version",
    input: {
      episodeId,
      sourcePath: firstPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const first = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  analysisVersion = "fixture-version-v2";
  const importingCleanVersion = engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_new_analysis_version",
    input: {
      episodeId,
      sourcePath: secondPath,
      expectedProjectRevision: first.projectRevision,
      expectedTimelineRevision: first.timelineRevision,
    },
  });
  await cleanAnalysisStarted;
  const duringCleanAnalysis = await new DagStateStore().inspect(
    packagePath,
    project.project.id,
  );
  const cleanRunningNode = duringCleanAnalysis.nodes.find(
    (node) =>
      node.type === "bgm.select_and_analyze" &&
      node.scope.episodeId === episodeId,
  )!;
  expect(cleanRunningNode).toMatchObject({
    status: "running",
    checkpoint: {
      baselineProjectRevision: first.projectRevision,
      baselineAnalysisInputHashes: expect.any(Object),
    },
  });
  releaseCleanAnalysis();
  await importingCleanVersion;

  const updated = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  expect(updated.tracks.map(({ originalFilename }) => originalFilename)).toEqual([
    "新分析.wav",
  ]);
  const manifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    episodes: Array<{
      id: string;
      bgm?: { beatMapPath: string };
    }>;
  };
  const beatMapPath = manifest.episodes.find(({ id }) => id === episodeId)!.bgm!
    .beatMapPath;
  const beatMap = JSON.parse(
    await readFile(join(packagePath, beatMapPath), "utf8"),
  ) as { analysisVersion: string; tracks: Array<{ originalFilename: string }> };
  expect(beatMap).toMatchObject({
    analysisVersion: "fixture-version-v2",
    tracks: [{ originalFilename: "新分析.wav" }],
  });
  const afterCleanAnalysis = await new DagStateStore().inspect(
    packagePath,
    project.project.id,
  );
  expect(
    afterCleanAnalysis.nodes.find(
      (node) =>
        node.type === "bgm.select_and_analyze" &&
        node.scope.episodeId === episodeId,
    )!.inputHashes,
  ).toEqual(cleanRunningNode.inputHashes);
});

test("P80 and P90 expose durable running attempts before publishing artifacts", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-running-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "行进.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 23));
  let announceAnalysisStarted!: () => void;
  let releaseAnalysis!: () => void;
  const analysisStarted = new Promise<void>((resolve) => {
    announceAnalysisStarted = resolve;
  });
  const analysisRelease = new Promise<void>((resolve) => {
    releaseAnalysis = resolve;
  });
  let announceMixStarted!: () => void;
  let releaseMix!: () => void;
  const mixStarted = new Promise<void>((resolve) => {
    announceMixStarted = resolve;
  });
  const mixRelease = new Promise<void>((resolve) => {
    releaseMix = resolve;
  });
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-running-v1",
    async analyze() {
      announceAnalysisStarted();
      await analysisRelease;
      return {
        durationFrames: 300,
        sampleRateHz: 8_000,
        channels: 1,
        bpm: 120,
        integratedLoudnessLufs: -18,
        waveform: [0.1, 0.7, 1, 0.3],
        beats: [{ frame: 0, strength: 1, kind: "downbeat" }],
        sections: [
          { startFrame: 0, endFrame: 300, energy: 0.6, label: "行进" },
        ],
      };
    },
    async renderRoughMix(input) {
      announceMixStarted();
      await mixRelease;
      const audioBytes = deterministicRoughMixWaveFixture(
        input.durationFrames,
        31,
      );
      await writeFile(input.outputPath, audioBytes, { mode: 0o600 });
      return {
        audioFile: {
          path: input.outputPath,
          sha256: createHash("sha256").update(audioBytes).digest("hex"),
          byteLength: audioBytes.byteLength,
        },
        mediaType: "audio/wav",
        sampleRateHz: 48_000,
        channels: 2,
        durationFrames: input.durationFrames,
        integratedLoudnessLufs: -16,
      };
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  const project = await engine.inspect({ type: "project.snapshot" });

  const importing = engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_running_bgm",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  await analysisStarted;
  const duringAnalysis = await new DagStateStore().inspect(
    packagePath,
    project.project.id,
  );
  const runningAnalysis = duringAnalysis.nodes.find(
    (node) =>
      node.type === "bgm.select_and_analyze" &&
      node.scope.episodeId === episodeId,
  )!;
  expect(runningAnalysis).toMatchObject({
    status: "running",
    attempts: 1,
    outputs: [],
    startedAt: expect.any(String),
    checkpoint: {
      schemaVersion: 1,
      baselineProjectRevision: index.projectRevision,
      baselineBeatMapSha256: null,
      baselineAnalysisInputHashes: null,
    },
  });
  expect(runningAnalysis.inputHashes).not.toHaveProperty("mix_plan_sha256");
  await expect(engine.inspect({ type: "project.sources" })).resolves.toMatchObject(
    { stageStates: { "stage.rhythm": "running" } },
  );
  releaseAnalysis();
  await importing;

  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  const afterAnalysis = await new DagStateStore().inspect(
    packagePath,
    project.project.id,
  );
  const completedAnalysis = afterAnalysis.nodes.find(
    (node) =>
      node.type === "bgm.select_and_analyze" &&
      node.scope.episodeId === episodeId,
  )!;
  expect(completedAnalysis.inputHashes).toEqual(runningAnalysis.inputHashes);
  expect(completedAnalysis).not.toHaveProperty("checkpoint");
  await expect(engine.inspect({ type: "project.sources" })).resolves.toMatchObject(
    { stageStates: { "stage.rhythm": "ready" } },
  );
  const generating = engine.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_generate_running_bgm_mix",
    input: {
      episodeId,
      expectedProjectRevision: selected.projectRevision,
      expectedTimelineRevision: selected.timelineRevision,
      snapToleranceFrames: selected.snapToleranceFrames,
    },
  });
  await mixStarted;
  const duringMix = await new DagStateStore().inspect(
    packagePath,
    project.project.id,
  );
  const runningMix = duringMix.nodes.find(
    (node) =>
      node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
  )!;
  expect(runningMix).toMatchObject({
    status: "running",
    attempts: 1,
    outputs: [],
    startedAt: expect.any(String),
    checkpoint: {
      schemaVersion: 1,
      baselineProjectRevision: selected.projectRevision,
      baselineRoughMixSha256: null,
    },
  });
  await expect(engine.inspect({ type: "project.sources" })).resolves.toMatchObject(
    { stageStates: { "stage.rhythm": "running" } },
  );
  releaseMix();
  await generating;
  const completed = await new DagStateStore().inspect(
    packagePath,
    project.project.id,
  );
  const completedMix = completed.nodes.find(
    (node) =>
      node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
  )!;
  expect(completedMix.inputHashes).toEqual(runningMix.inputHashes);
  expect(completedMix).not.toHaveProperty("checkpoint");
  expect(
    completed.nodes.filter(
      (node) =>
        node.scope.episodeId === episodeId &&
        ["bgm.select_and_analyze", "bgm.rough_mix"].includes(node.type),
    ),
  ).toEqual([
    expect.objectContaining({
      status: "succeeded",
      attempts: 1,
      finishedAt: expect.any(String),
    }),
    expect.objectContaining({
      status: "succeeded",
      attempts: 1,
      finishedAt: expect.any(String),
    }),
  ]);
  await expect(engine.inspect({ type: "project.sources" })).resolves.toMatchObject(
    { stageStates: { "stage.rhythm": "complete" } },
  );
});

test("a retryable P80 failure resumes the same input as a second durable attempt", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-retry-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "重试.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 41));
  let attempts = 0;
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-retry-v1",
    async analyze() {
      attempts += 1;
      if (attempts === 1) {
        throw new BgmAdapterProblem("bgm.analysis_failed", true);
      }
      return {
        durationFrames: 300,
        sampleRateHz: 8_000,
        channels: 1,
        bpm: 100,
        integratedLoudnessLufs: -19,
        waveform: [0.2, 0.6, 1, 0.4],
        beats: [{ frame: 0, strength: 1, kind: "downbeat" }],
        sections: [
          { startFrame: 0, endFrame: 300, energy: 0.5, label: "平稳" },
        ],
      };
    },
    async renderRoughMix() {
      throw new Error("not used");
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  const project = await engine.inspect({ type: "project.snapshot" });
  const importCommand = {
    type: "episode.bgm.import" as const,
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  };

  await expect(
    engine.execute({
      ...importCommand,
      commandId: "command_import_failed_bgm_attempt",
    }),
  ).rejects.toMatchObject({
    code: "bgm.analysis_failed",
    retryable: true,
  });
  const failed = await new DagStateStore().inspect(
    packagePath,
    project.project.id,
  );
  expect(
    failed.nodes.find(
      (node) =>
        node.type === "bgm.select_and_analyze" &&
        node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "failed",
    attempts: 1,
    finishedAt: expect.any(String),
    problem: {
      code: "bgm.analysis_failed",
      messageKey: "rhythm.problem.analysisFailed.body",
      severity: "error",
      retryable: true,
    },
  });

  await engine.execute({
    ...importCommand,
    commandId: "command_retry_failed_bgm_attempt",
  });
  const recovered = await new DagStateStore().inspect(
    packagePath,
    project.project.id,
  );
  expect(
    recovered.nodes.find(
      (node) =>
        node.type === "bgm.select_and_analyze" &&
        node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "succeeded",
    attempts: 2,
    outputs: [{ name: "beat_map" }],
  });
});

test("a retryable P90 failure keeps the plan and succeeds on its second attempt", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-mix-retry-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "粗剪重试.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 53));
  let mixAttempts = 0;
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-mix-retry-v1",
    async analyze() {
      return {
        durationFrames: 300,
        sampleRateHz: 8_000,
        channels: 1,
        bpm: 110,
        integratedLoudnessLufs: -18,
        waveform: [0.1, 0.7, 1, 0.3],
        beats: [{ frame: 0, strength: 1, kind: "downbeat" }],
        sections: [
          { startFrame: 0, endFrame: 300, energy: 0.5, label: "平稳" },
        ],
      };
    },
    async renderRoughMix(input) {
      mixAttempts += 1;
      if (mixAttempts === 1) {
        throw new BgmAdapterProblem("bgm.mix_failed", true);
      }
      const audioBytes = deterministicRoughMixWaveFixture(
        input.durationFrames,
        59,
      );
      await writeFile(input.outputPath, audioBytes, { mode: 0o600 });
      return {
        audioFile: {
          path: input.outputPath,
          sha256: createHash("sha256").update(audioBytes).digest("hex"),
          byteLength: audioBytes.byteLength,
        },
        mediaType: "audio/wav",
        sampleRateHz: 48_000,
        channels: 2,
        durationFrames: input.durationFrames,
        integratedLoudnessLufs: -16,
      };
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_bgm_for_mix_retry",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  const generateCommand = {
    type: "episode.bgm.rough_mix.generate" as const,
    input: {
      episodeId,
      expectedProjectRevision: selected.projectRevision,
      expectedTimelineRevision: selected.timelineRevision,
      snapToleranceFrames: selected.snapToleranceFrames,
    },
  };
  await expect(
    engine.execute({
      ...generateCommand,
      commandId: "command_fail_first_bgm_mix",
    }),
  ).rejects.toMatchObject({ code: "bgm.mix_failed", retryable: true });
  const failed = await new DagStateStore().inspect(
    packagePath,
    project.project.id,
  );
  expect(
    failed.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "failed",
    attempts: 1,
    problem: {
      code: "bgm.mix_failed",
      messageKey: "rhythm.problem.roughMixFailed.body",
      severity: "error",
      retryable: true,
    },
  });

  await engine.execute({
    ...generateCommand,
    commandId: "command_retry_failed_bgm_mix",
  });
  const recovered = await new DagStateStore().inspect(
    packagePath,
    project.project.id,
  );
  expect(
    recovered.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    version: 3,
    status: "succeeded",
    attempts: 2,
    cacheKey: expect.stringMatching(/^[a-f0-9]{64}$/u),
    outputs: [{ name: "rough_mix" }],
  });
});

test("a new rough-mix implementation resets a legacy exhausted failure and reports the correct stage", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-bgm-mix-version-recovery-"),
  );
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "默认音乐.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 57));
  let failMix = true;
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-mix-version-recovery-v1",
    async analyze() {
      return bgmTrackAnalysisFixture(300, 110, -18);
    },
    async renderRoughMix(input) {
      if (failMix) {
        throw new BgmAdapterProblem("bgm.input_invalid", false);
      }
      const audioBytes = deterministicRoughMixWaveFixture(
        input.durationFrames,
        61,
      );
      await writeFile(input.outputPath, audioBytes, { mode: 0o600 });
      return roughMixFixture(input.outputPath, input.durationFrames, audioBytes);
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_bgm_for_mix_version_recovery",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  const generateInput = {
    episodeId,
    expectedProjectRevision: selected.projectRevision,
    expectedTimelineRevision: selected.timelineRevision,
    snapToleranceFrames: selected.snapToleranceFrames,
  };
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await expect(
      engine.execute({
        type: "episode.bgm.rough_mix.generate",
        commandId: `command_exhaust_legacy_mix_${attempt}`,
        input: generateInput,
      }),
    ).rejects.toMatchObject({ code: "bgm.input_invalid", retryable: false });
  }

  const statePath = join(packagePath, "dag/state.json");
  const legacy = JSON.parse(await readFile(statePath, "utf8")) as {
    nodes: Array<{
      type: string;
      scope: { episodeId?: string };
      version: number;
    }>;
  };
  legacy.nodes.find(
    (node) =>
      node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
  )!.version = 1;
  await writeFile(statePath, canonicalJson(legacy));

  await engine.execute({
    type: "project.close",
    commandId: "command_close_legacy_mix_before_reopen",
  });
  const reopened = trackEngine(createProductionEngine({ bgmAdapter }));
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_legacy_mix_with_new_implementation",
    input: { packagePath },
  });
  await expect(
    reopened.inspect({ type: "episode.bgm", input: { episodeId } }),
  ).resolves.toMatchObject({
    status: "selected",
    problem: null,
  });

  failMix = false;
  await reopened.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_recover_legacy_mix_with_new_implementation",
    input: generateInput,
  });
  const recovered = await new DagStateStore().inspect(
    packagePath,
    project.project.id,
  );
  expect(
    recovered.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    version: 3,
    status: "succeeded",
    attempts: 1,
    cacheKey: expect.stringMatching(/^[a-f0-9]{64}$/u),
    outputs: [{ name: "rough_mix" }],
  });
});

test("a local BGM resource limit remains nonretryable through the coordinator and DAG", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-resource-limit-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "资源上限.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 67));
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-resource-limit-v1",
    async analyze() {
      return {
        durationFrames: 300,
        sampleRateHz: 8_000,
        channels: 1,
        bpm: 110,
        integratedLoudnessLufs: -18,
        waveform: [0.1, 0.7, 1, 0.3],
        beats: [{ frame: 0, strength: 1, kind: "downbeat" }],
        sections: [
          { startFrame: 0, endFrame: 300, energy: 0.5, label: "平稳" },
        ],
      };
    },
    async renderRoughMix() {
      throw new BgmAdapterProblem("bgm.resource_limit", false);
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_bgm_for_resource_limit",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });

  await expect(engine.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_fail_bgm_resource_limit",
    input: {
      episodeId,
      expectedProjectRevision: selected.projectRevision,
      expectedTimelineRevision: selected.timelineRevision,
      snapToleranceFrames: selected.snapToleranceFrames,
    },
  })).rejects.toMatchObject({
    code: "bgm.resource_limit",
    retryable: false,
  });

  const failed = await new DagStateStore().inspect(
    packagePath,
    project.project.id,
  );
  expect(
    failed.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "failed",
    problem: {
      code: "bgm.resource_limit",
      messageKey: "rhythm.problem.resourceLimit.body",
      retryable: false,
    },
  });

  const statePath = join(packagePath, "dag/state.json");
  const dishonest = JSON.parse(await readFile(statePath, "utf8")) as {
    nodes: Array<{
      type: string;
      scope: { episodeId?: string };
      problem?: { messageKey: string };
    }>;
  };
  dishonest.nodes.find(
    (node) =>
      node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
  )!.problem!.messageKey = "rhythm.problem.roughMixFailed.body";
  await writeFile(statePath, canonicalJson(dishonest));
  await expect(
    new DagStateStore().inspect(packagePath, project.project.id),
  ).rejects.toMatchObject({ code: "dag_state.invalid" });
});

test("reopening a Project turns an interrupted local P90 run into a retryable failure", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-reopen-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "中断.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300, 61));
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "fixture-interrupted-v1",
    async analyze() {
      return {
        durationFrames: 300,
        sampleRateHz: 8_000,
        channels: 1,
        bpm: 105,
        integratedLoudnessLufs: -18,
        waveform: [0.1, 0.7, 1, 0.3],
        beats: [{ frame: 0, strength: 1, kind: "downbeat" }],
        sections: [
          { startFrame: 0, endFrame: 300, energy: 0.5, label: "平稳" },
        ],
      };
    },
    async renderRoughMix() {
      throw new Error("not used");
    },
  };
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath, bgmAdapter);
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_bgm_before_interruption",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });
  const selected = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  const store = new DagStateStore();
  const ready = await store.inspect(packagePath, project.project.id);
  const roughMix = ready.nodes.find(
    (node) =>
      node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
  )!;
  await engine.execute({
    type: "project.close",
    commandId: "command_close_before_interrupted_bgm_reopen",
  });
  await store.markEpisodeBgmRoughMixRunning(
    packagePath,
    project.project.id,
    roughMix.scope.sourceId!,
    episodeId,
    {
      timeline_sha256: roughMix.inputHashes.timeline_sha256!,
      narration_master_sha256:
        roughMix.inputHashes.narration_master_sha256!,
      beat_map_sha256: roughMix.inputHashes.beat_map_sha256!,
      mix_plan_sha256: roughMix.inputHashes.mix_plan_sha256!,
    },
    {
      schemaVersion: 1,
      baselineProjectRevision: selected.projectRevision,
      baselineRoughMixSha256: null,
    },
  );

  const reopened = trackEngine(
    createProductionEngine({
      agentRunner: new OneSentenceAnalysisRunner(
        "少年踏入山门，抬头看见云海翻涌。",
      ),
    }),
  );
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_interrupted_bgm_project",
    input: { packagePath },
  });
  const recovered = await store.inspect(packagePath, project.project.id);
  expect(
    recovered.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "failed",
    attempts: 1,
    problem: {
      code: "bgm.rough_mix_interrupted",
      messageKey: "rhythm.problem.roughMixFailed.body",
      severity: "error",
      retryable: true,
    },
  });
  await expect(reopened.inspect({ type: "project.sources" })).resolves.toMatchObject(
    { stageStates: { "stage.rhythm": "failed" } },
  );
});

test("missing local audio tools persist a recoverable P80 setup wait", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bgm-tools-"));
  temporaryRoots.push(rootPath);
  const bgmPath = join(rootPath, "待分析.wav");
  await writeFile(bgmPath, deterministicWaveFixture(300));
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath);

  await expect(
    engine.execute({
      type: "episode.bgm.import",
      commandId: "command_import_bgm_without_tools",
      input: {
        episodeId,
        sourcePath: bgmPath,
        expectedProjectRevision: index.projectRevision,
        expectedTimelineRevision: before.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({
    code: "bgm.tools_missing",
    retryable: false,
  });
  await expect(
    engine.inspect({ type: "episode.bgm", input: { episodeId } }),
  ).resolves.toMatchObject({
    status: "empty",
    tracks: [],
    roughMix: null,
  });
  await expect(engine.inspect({ type: "project.sources" })).resolves.toMatchObject(
    { stageStates: { "stage.rhythm": "waiting" } },
  );

  const snapshot = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_bgm_missing_tools_fixture",
  });
  const reopened = trackEngine(createProductionEngine());
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_bgm_missing_tools_fixture",
    input: { packagePath },
  });
  await expect(
    reopened.inspect({ type: "episode.bgm", input: { episodeId } }),
  ).resolves.toMatchObject({
    status: "empty",
    problem: { code: "bgm.tools_missing", retryable: false },
  });
  const dag = await new DagStateStore().inspect(packagePath, snapshot.project.id);
  const analysisNode = dag.nodes.find(
    (node) =>
      node.type === "bgm.select_and_analyze" &&
      node.scope.episodeId === episodeId,
  );
  expect(analysisNode).toMatchObject({
    status: "waiting_for_user",
    attempts: 0,
    outputs: [],
    problem: {
      code: "bgm.tools_missing",
      messageKey: "rhythm.problem.toolsMissing.body",
      severity: "warning",
      retryable: false,
    },
  });
  expect(dag.pendingInteractions).toContainEqual(
    expect.objectContaining({
      nodeId: analysisNode!.id,
      kind: "missing_configuration",
      titleKey: "rhythm.problem.toolsMissing.title",
      messageKey: "rhythm.problem.toolsMissing.body",
      actions: [
        {
          id: "open_settings",
          labelKey: "action.openSettings",
          role: "default",
        },
      ],
    }),
  );
});

test("a narration-led Beat Map completes rhythm without a BGM or rough-mix artifact", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-narration-rhythm-"));
  temporaryRoots.push(rootPath);
  const { engine, packagePath, index, episodeId, before } =
    await createCompiledEpisodeFixture(rootPath);

  await (engine.execute as unknown as (command: {
    type: "episode.bgm.narration_led.generate";
    commandId: string;
    input: {
      episodeId: string;
      expectedProjectRevision: string;
      expectedTimelineRevision: number;
    };
  }) => Promise<unknown>)({
    type: "episode.bgm.narration_led.generate",
    commandId: "command_generate_narration_led_beat_map",
    input: {
      episodeId,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: before.timelineRevision,
    },
  });

  await expect(
    engine.inspect({ type: "episode.bgm", input: { episodeId } }),
  ).resolves.toMatchObject({
    status: "ready",
    tracks: [],
    clips: [],
    roughMix: null,
    problem: null,
  });
  await expect(engine.inspect({ type: "project.sources" })).resolves.toMatchObject(
    { stageStates: { "stage.rhythm": "complete" } },
  );

  const manifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    id: string;
    episodes: Array<{
      id: string;
      bgm?: { beatMapPath: string; roughMix?: unknown };
    }>;
  };
  const episode = manifest.episodes.find(({ id }) => id === episodeId)!;
  expect(episode.bgm?.roughMix).toBeUndefined();
  const beatMap = JSON.parse(
    await readFile(join(packagePath, episode.bgm!.beatMapPath), "utf8"),
  ) as { analysisVersion: string; tracks: unknown[]; mixPlan: { clips: unknown[] } };
  expect(beatMap).toMatchObject({
    analysisVersion: "narration-led/v1",
    tracks: [],
    mixPlan: { clips: [] },
  });
  const dag = await new DagStateStore().inspect(packagePath, manifest.id);
  expect(
    dag.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "succeeded",
    outputs: [expect.objectContaining({ name: "narration_master" })],
  });
});

function bgmTrackAnalysisFixture(
  durationFrames: number,
  bpm: number,
  integratedLoudnessLufs: number,
) {
  return {
    durationFrames,
    sampleRateHz: 8_000,
    channels: 1 as const,
    bpm,
    integratedLoudnessLufs,
    waveform: [0.1, 0.5, 1, 0.3],
    beats: [
      { frame: 0, strength: 1, kind: "downbeat" as const },
      {
        frame: Math.max(1, Math.floor(durationFrames / 2)),
        strength: 0.6,
        kind: "beat" as const,
      },
    ],
    sections: [
      {
        startFrame: 0,
        endFrame: durationFrames,
        energy: 0.6,
        label: "平稳",
      },
    ],
  };
}

function roughMixFixture(
  outputPath: string,
  durationFrames: number,
  audioBytes: Uint8Array,
) {
  return {
    audioFile: {
      path: outputPath,
      sha256: createHash("sha256").update(audioBytes).digest("hex"),
      byteLength: audioBytes.byteLength,
    },
    mediaType: "audio/wav" as const,
    sampleRateHz: 48_000,
    channels: 2 as const,
    durationFrames,
    integratedLoudnessLufs: -16,
  };
}

async function createCompiledEpisodeFixture(
  rootPath: string,
  bgmAdapter?: BgmAdapter,
  projectStore?: ProjectStore,
  options: { defaultBgmSourcePath?: string } = {},
) {
  const packagePath = join(rootPath, "节拍粗剪.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  const spokenText = "少年踏入山门，抬头看见云海翻涌。";
  await writeFile(sourcePath, `【正文】：\n${spokenText}`, "utf8");

  const engine = trackEngine(
    createProductionEngine({
      ...(projectStore === undefined ? {} : { projectStore }),
      agentRunner: new OneSentenceAnalysisRunner(spokenText),
      narrationAdapter: new FakeAsyncNarrationAdapter([
        {
          taskId: "task_bgm_fixture",
          fileId: "file_bgm_fixture",
          processingQueries: 0,
          artifact: {
            audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
            mediaType: "audio/mpeg",
            durationMilliseconds: 310_000,
            sampleRateHz: 32_000,
            channels: 1,
            sentenceTimings: [
              {
                id: "sentence_bgm_fixture",
                text: spokenText,
                startMilliseconds: 0,
                endMilliseconds: 310_000,
              },
            ],
          },
        },
      ]),
      narrationPollIntervalMs: 1,
      ...(bgmAdapter === undefined ? {} : { bgmAdapter }),
      ...options,
    }),
  );
  await engine.execute({
    type: "project.create",
    commandId: "command_create_bgm_fixture",
    input: {
      packagePath,
      title: "节拍粗剪",
      primaryAspectRatio: "9:16",
    },
  });
  const created = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_bgm_source",
    input: { sourcePath, expectedProjectRevision: created.revision },
  });
  const source = (await engine.inspect({ type: "project.sources" }))
    .sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_bgm_source",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_bgm_narration",
    input: {
      sourceId: source.id,
      expectedSourceSha256: source.sha256,
      voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" },
      preferredCharactersPerMinute: 300,
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
      confirmLockedMasterInvalidation: false,
    },
  });
  await vi.waitFor(async () => {
    await expect(
      engine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ status: "ready_to_lock" });
  });
  const draft = await engine.inspect({
    type: "source.narration",
    input: { sourceId: source.id },
  });
  await engine.execute({
    type: "narration.lock",
    commandId: "command_lock_bgm_narration",
    input: {
      sourceId: source.id,
      expectedGenerationId: draft.generationId!,
    },
  });
  await engine.execute({
    type: "production.run",
    commandId: "command_compile_bgm_episode_timelines",
    input: {
      target: { kind: "episode_timelines", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  const index = await engine.inspect({ type: "project.episode_index" });
  const episodeId = index.sources[0]!.episodes[0]!.id;
  const before = await engine.inspect({
    type: "episode.timeline_review",
    input: { episodeId },
  });
  return { engine, packagePath, index, episodeId, before };
}

function deterministicWaveFixture(
  durationFrames: number,
  firstSample = 0,
  sampleRateHz = 8_000,
  channels = 1,
): Uint8Array {
  const bytesPerSample = 2;
  const sampleCount = (durationFrames * sampleRateHz) / 30;
  const dataBytes = sampleCount * channels * bytesPerSample;
  const bytes = Buffer.alloc(44 + dataBytes);
  bytes.write("RIFF", 0, "ascii");
  bytes.writeUInt32LE(36 + dataBytes, 4);
  bytes.write("WAVE", 8, "ascii");
  bytes.write("fmt ", 12, "ascii");
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(sampleRateHz, 24);
  bytes.writeUInt32LE(sampleRateHz * channels * bytesPerSample, 28);
  bytes.writeUInt16LE(channels * bytesPerSample, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36, "ascii");
  bytes.writeUInt32LE(dataBytes, 40);
  if (dataBytes >= 2) {
    bytes.writeInt16LE(firstSample, 44);
  }
  return bytes;
}

function deterministicClickTrackWaveFixture(durationFrames: number): Buffer {
  const sampleRateHz = 8_000;
  const bytes = Buffer.from(
    deterministicWaveFixture(durationFrames, 0, sampleRateHz, 1),
  );
  const sampleFrames = (durationFrames * sampleRateHz) / 30;
  const samplesPerBeat = sampleRateHz / 2;
  const clickSamples = sampleRateHz / 100;
  for (let sampleFrame = 0; sampleFrame < sampleFrames; sampleFrame += 1) {
    const phase = sampleFrame % samplesPerBeat;
    if (phase < clickSamples) {
      bytes.writeInt16LE(
        Math.round(26_000 * (1 - phase / clickSamples)),
        44 + sampleFrame * 2,
      );
    }
  }
  return bytes;
}

function deterministicRoughMixWaveFixture(
  durationFrames: number,
  firstSample = 0,
): Uint8Array {
  return deterministicWaveFixture(durationFrames, firstSample, 48_000, 2);
}

async function writeSparseRoughMixFixture(
  outputPath: string,
  durationFrames: number,
) {
  const sampleRateHz = 48_000;
  const channels = 2;
  const bytesPerSample = 2;
  const sampleFrames = (durationFrames * sampleRateHz) / 30;
  const dataBytes = sampleFrames * channels * bytesPerSample;
  const byteLength = 44 + dataBytes;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRateHz, 24);
  header.writeUInt32LE(sampleRateHz * channels * bytesPerSample, 28);
  header.writeUInt16LE(channels * bytesPerSample, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataBytes, 40);
  const handle = await open(outputPath, "wx");
  try {
    await handle.write(header, 0, header.byteLength, 0);
    await handle.truncate(byteLength);
    await handle.sync();
  } finally {
    await handle.close();
  }
  const digest = createHash("sha256").update(header);
  const zeros = Buffer.alloc(64 * 1024);
  for (let offset = 0; offset < dataBytes; offset += zeros.byteLength) {
    digest.update(zeros.subarray(0, Math.min(zeros.byteLength, dataBytes - offset)));
  }
  return {
    audioFile: {
      path: outputPath,
      sha256: digest.digest("hex"),
      byteLength,
    },
    mediaType: "audio/wav" as const,
    sampleRateHz,
    channels: 2 as const,
    durationFrames,
    integratedLoudnessLufs: -16,
  };
}

class OneSentenceAnalysisRunner implements BatchAgentRunner {
  constructor(private readonly sentence: string) {}

  async cancel(_runId: string): Promise<boolean> {
    return false;
  }

  async resolve(_request: BatchAgentResolveRequest) {
    return {
      kind: "codex" as const,
      installationId: "cli_installation_codex_bgm_fixture",
      version: "1.0.0",
      model: "gpt-fixture",
      adapterVersion: "bgm-fixture-v1",
      executionFingerprint: "b".repeat(64),
      executablePath: "/fixture/codex",
    };
  }

  async run(request: BatchAgentRunRequest) {
    const startCharacter = request.sourceText.indexOf(this.sentence);
    const sourceSpan = {
      startCharacter,
      endCharacter: startCharacter + this.sentence.length,
    };
    return {
      structuredOutput: {
        schemaVersion: 2 as const,
        sourceId: request.source.id,
        sourceSha256: request.source.sha256,
        agentRunId: request.runId,
        sections: request.structure.sections,
        narrationText: request.structure.narrationText,
        narrationUnits: [
          {
            id: "narration_unit_1",
            text: this.sentence,
            kind: "sentence" as const,
            sourceSpan,
          },
        ],
        storyBeats: [
          {
            id: "story_beat_1",
            summary: this.sentence,
            kind: "ending_hook" as const,
            sourceSpan,
            importance: 0.8,
          },
        ],
        boundaryCandidates: [
          {
            id: "boundary_1",
            afterNarrationUnitId: "narration_unit_1",
            storyCompleteness: 0.9,
            reason: "叙事节点已完整",
            endsWithHook: true,
          },
        ],
        protagonistCandidates: [],
      },
    };
  }
}

function trackEngine<T extends ReturnType<typeof createProductionEngine>>(
  engine: T,
): T {
  engines.push(engine);
  return engine;
}

function canonicalJson(value: unknown): string {
  return `${JSON.stringify(sortJsonKeys(value), null, 2)}\n`;
}

function sortJsonKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonKeys);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right, "en"))
        .map(([key, child]) => [key, sortJsonKeys(child)]),
    );
  }
  return value;
}

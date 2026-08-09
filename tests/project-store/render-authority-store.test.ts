import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { ProjectStore } from "../../src/project-store/project-store";
import { serializeProject } from "../../src/project-store/project-document";
import type {
  RenderIntermediate,
  RenderOutput,
} from "../../src/render/render-adapter";
import type { CandidateManifestDocument } from "../../src/shared/candidate-image-contract";
import type { SelectionManifestDocument } from "../../src/shared/candidate-selection-contract";
import type { BgmBeatMapDocument } from "../../src/shared/bgm-contract";
import type { EpisodeTimelineDocument } from "../../src/shared/episode-timeline-contract";
import {
  renderInputSha256,
  type RenderManifestDocument,
} from "../../src/shared/render-contract";
import type { StoryboardDocument } from "../../src/shared/storyboard-contract";

const temporaryRoots: string[] = [];
const openStores: ProjectStore[] = [];

afterEach(async () => {
  await Promise.all(openStores.splice(0).map((store) => store.close()));
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

test("Final Timeline persistence binds current authorities and stages fixed safe render inputs", async () => {
  const fixture = await createRenderAuthorityFixture();

  const prepared = await fixture.store.compileEpisodeFinalTimeline({
    episodeId: fixture.episodeId,
    expectedProjectRevision: fixture.projectRevision,
    expectedTimelineRevision: 1,
    expectedCandidateManifestRevision: 1,
    expectedSelectionManifestRevision: 1,
  });

  expect(prepared.finalTimeline.document).toMatchObject({
    projectId: fixture.projectId,
    sourceId: fixture.sourceId,
    episodeId: fixture.episodeId,
    durationFrames: 30,
    manualPaddingFrames: 6,
    bindings: {
      baseTimeline: { sha256: fixture.timelineSha256 },
      srt: { sha256: fixture.srtSha256 },
      roughMix: { sha256: fixture.roughMixSha256 },
      storyboard: { sha256: fixture.storyboardSha256 },
      candidateManifest: { sha256: fixture.candidateManifestSha256 },
      selectionManifest: { sha256: fixture.selectionManifestSha256 },
    },
  });
  expect(prepared.finalTimeline.relativePath).toBe(
    `episodes/${fixture.episodeId}/renders/` +
      `final-timeline.${prepared.finalTimeline.sha256}.json`,
  );
  await expect(
    readFile(
      join(fixture.packagePath, prepared.finalTimeline.relativePath),
      "utf8",
    ),
  ).resolves.toBe(
    `${JSON.stringify(prepared.finalTimeline.document, null, 2)}\n`,
  );
  expect(fixture.finalTimelineDagOutput).toMatchObject({
    name: "final_timeline",
    sha256: prepared.finalTimeline.sha256,
  });

  const stagingDirectory = await mkdtemp(
    join(tmpdir(), "static-comic-render-stage-"),
  );
  temporaryRoots.push(stagingDirectory);
  const staged = await fixture.store.stageEpisodeVideoRender({
    prepared,
    target: "preview",
    stagingDirectory,
    adapterFingerprintSha256: "d".repeat(64),
    renderConfigurationSha256: "e".repeat(64),
  });

  expect(staged.request).toMatchObject({
    kind: "preview",
    stagingDirectory,
    outputRelativePath: "preview.mp4",
    audio: { relativePath: "rough-mix.wav", sha256: fixture.roughMixSha256 },
    subtitles: {
      relativePath: "subtitles.srt",
      sha256: sha256(
        Buffer.from("1\n00:00:00,000 --> 00:00:01,000\n你好世界", "utf8"),
      ),
    },
    shots: [
      {
        shotId: fixture.shotId,
        image: {
          relativePath: "shots/shot-00001.png",
          sha256: fixture.imageSha256,
        },
      },
    ],
  });
  await expect(
    readFile(join(stagingDirectory, "rough-mix.wav")),
  ).resolves.toEqual(fixture.roughMixBytes);
  await expect(
    readFile(join(stagingDirectory, "subtitles.srt")),
  ).resolves.toEqual(
    Buffer.from("1\n00:00:00,000 --> 00:00:01,000\n你好世界", "utf8"),
  );
  await expect(
    readFile(join(stagingDirectory, "shots/shot-00001.png")),
  ).resolves.toEqual(fixture.imageBytes);
  expect(staged.warning).toEqual({
    code: "render.manual_padding",
    manualPaddingFrames: 6,
    blocking: false,
  });
});

test("a content-addressed Final Timeline cannot replace the current Selection with another Candidate", async () => {
  const fixture = await createRenderAuthorityFixture();
  const prepared = await fixture.store.compileEpisodeFinalTimeline({
    episodeId: fixture.episodeId,
    expectedProjectRevision: fixture.projectRevision,
    expectedTimelineRevision: 1,
    expectedCandidateManifestRevision: 1,
    expectedSelectionManifestRevision: 1,
  });
  const forgedDocument = structuredClone(prepared.finalTimeline.document);
  const { downloadedAt: _downloadedAt, ...alternateArtifact } =
    fixture.alternateCandidate.artifact;
  forgedDocument.shots[0]!.selectedImage = {
    candidateId: fixture.alternateCandidate.id,
    ordinal: fixture.alternateCandidate.ordinal,
    generationInputSha256: "8".repeat(64),
    ...alternateArtifact,
  };
  const serialized = `${JSON.stringify(forgedDocument, null, 2)}\n`;
  const forgedSha256 = sha256(serialized);
  const relativePath =
    `episodes/${fixture.episodeId}/renders/` +
    `final-timeline.${forgedSha256}.json`;
  await writeFile(join(fixture.packagePath, relativePath), serialized, "utf8");
  fixture.replaceFinalTimelineDagOutput(forgedSha256);

  const reopened = await fixture.reopenForRenderAuthorityInspection();

  await expect(
    reopened.inspectEpisodeRender(fixture.episodeId),
  ).resolves.toMatchObject({
    status: "not_started",
    finalTimeline: null,
  });
});

test("a missing selected image stops before FFmpeg with one retryable actionable problem", async () => {
  const fixture = await createRenderAuthorityFixture();
  const prepared = await fixture.store.compileEpisodeFinalTimeline({
    episodeId: fixture.episodeId,
    expectedProjectRevision: fixture.projectRevision,
    expectedTimelineRevision: 1,
    expectedCandidateManifestRevision: 1,
    expectedSelectionManifestRevision: 1,
  });
  await unlink(join(fixture.packagePath, fixture.imageRelativePath));
  const stagingDirectory = await mkdtemp(
    join(tmpdir(), "static-comic-render-missing-"),
  );
  temporaryRoots.push(stagingDirectory);

  const stage = fixture.store.stageEpisodeVideoRender({
    prepared,
    target: "final",
    stagingDirectory,
    adapterFingerprintSha256: "d".repeat(64),
    renderConfigurationSha256: "e".repeat(64),
  });

  await expect(stage).rejects.toMatchObject({
    code: "render.inputs_missing",
    retryable: true,
  });
  await expect(stage).rejects.not.toThrow(/ffmpeg|-[a-z]/iu);
});

test("a content-addressed Render Manifest cannot rewrite adapter or frame authority", async () => {
  const fixture = await createRenderAuthorityFixture();
  const prepared = await fixture.store.compileEpisodeFinalTimeline({
    episodeId: fixture.episodeId,
    expectedProjectRevision: fixture.projectRevision,
    expectedTimelineRevision: 1,
    expectedCandidateManifestRevision: 1,
    expectedSelectionManifestRevision: 1,
  });
  const staged = await createStagedRender(fixture, prepared, "final");
  await fixture.store.beginEpisodeVideoRender(staged);
  const intermediate = await writeIntermediate(staged);
  const output = await writeOutput(staged, "final", [intermediate]);
  await fixture.store.publishEpisodeVideoRender({ staged, output });
  const originalManifestSha256 = fixture.renderManifestDagOutputSha256();
  const originalManifestPath = join(
    fixture.packagePath,
    `episodes/${fixture.episodeId}/renders/` +
      `render-manifest.${originalManifestSha256}.json`,
  );
  const forgedDocument = JSON.parse(
    await readFile(originalManifestPath, "utf8"),
  ) as RenderManifestDocument;
  forgedDocument.adapter.fingerprintSha256 = "f".repeat(64);
  forgedDocument.renderInputSha256 = await renderInputSha256({
    finalTimelineSha256: forgedDocument.finalTimelineSha256,
    adapterFingerprintSha256: forgedDocument.adapter.fingerprintSha256,
    renderConfigurationSha256: forgedDocument.adapter.configurationSha256,
  });
  forgedDocument.outputs[0]!.frameCount -= 1;
  const serialized = `${JSON.stringify(forgedDocument, null, 2)}\n`;
  const forgedSha256 = sha256(serialized);
  await writeFile(
    join(
      fixture.packagePath,
      `episodes/${fixture.episodeId}/renders/` +
        `render-manifest.${forgedSha256}.json`,
    ),
    serialized,
    "utf8",
  );
  fixture.replaceRenderManifestDagOutput(forgedSha256);

  const reopened = await fixture.reopenForRenderAuthorityInspection();

  await expect(
    reopened.inspectEpisodeRender(fixture.episodeId),
  ).resolves.toMatchObject({ final: null });
});

test("a renderer contract upgrade withholds the old final from inspection and Delivery", async () => {
  const fixture = await createRenderAuthorityFixture();
  const prepared = await fixture.store.compileEpisodeFinalTimeline({
    episodeId: fixture.episodeId,
    expectedProjectRevision: fixture.projectRevision,
    expectedTimelineRevision: 1,
    expectedCandidateManifestRevision: 1,
    expectedSelectionManifestRevision: 1,
  });
  const staged = await createStagedRender(fixture, prepared, "final");
  await fixture.store.beginEpisodeVideoRender(staged);
  const intermediate = await writeIntermediate(staged);
  const output = await writeOutput(staged, "final", [intermediate]);
  await fixture.store.publishEpisodeVideoRender({ staged, output });

  await expect(
    fixture.store.inspectEpisodeRender(fixture.episodeId),
  ).resolves.toMatchObject({ status: "complete", final: { kind: "final" } });

  await expect(
    fixture.store.reconcileEpisodeRenderRuntimeAuthority({
      episodeId: fixture.episodeId,
      expectedFinalTimelineSha256: prepared.finalTimeline.sha256,
      adapterFingerprintSha256: "a".repeat(64),
      renderConfigurationSha256: "b".repeat(64),
    }),
  ).resolves.toBe(true);
  await expect(
    fixture.store.inspectEpisodeRender(fixture.episodeId),
  ).resolves.toMatchObject({ status: "ready", preview: null, final: null });
  await expect(
    fixture.store.inspectEpisodeRenderMedia(fixture.episodeId, "final"),
  ).rejects.toMatchObject({ code: "render.media_not_found" });
  await expect(
    fixture.store.inspectEpisodeDelivery(fixture.episodeId),
  ).resolves.toMatchObject({ status: "not_ready", bundleId: null });
  await expect(
    fixture.store.reconcileEpisodeRenderRuntimeAuthority({
      episodeId: fixture.episodeId,
      expectedFinalTimelineSha256: prepared.finalTimeline.sha256,
      adapterFingerprintSha256: "a".repeat(64),
      renderConfigurationSha256: "b".repeat(64),
    }),
  ).resolves.toBe(false);
});

test("preview stays ready, final completes, reusable intermediates survive, and invalid replacement preserves the old final", async () => {
  const fixture = await createRenderAuthorityFixture();
  const prepared = await fixture.store.compileEpisodeFinalTimeline({
    episodeId: fixture.episodeId,
    expectedProjectRevision: fixture.projectRevision,
    expectedTimelineRevision: 1,
    expectedCandidateManifestRevision: 1,
    expectedSelectionManifestRevision: 1,
  });
  const previewStage = await createStagedRender(fixture, prepared, "preview");
  await fixture.store.beginEpisodeVideoRender(previewStage);
  const intermediate = await writeIntermediate(previewStage);
  const previewOutput = await writeOutput(previewStage, "preview", [
    intermediate,
  ]);

  const previewState = await fixture.store.publishEpisodeVideoRender({
    staged: previewStage,
    output: previewOutput,
  });

  expect(previewState).toMatchObject({
    status: "ready",
    preview: { kind: "preview", sha256: previewOutput.sha256 },
    final: null,
  });
  const finalStage = await createStagedRender(fixture, prepared, "final");
  expect(finalStage.request.reusableIntermediates).toEqual([
    expect.objectContaining({
      shotId: fixture.shotId,
      inputIdentity: intermediate.inputIdentity,
      sha256: intermediate.sha256,
    }),
  ]);
  await fixture.store.beginEpisodeVideoRender(finalStage);
  await expect(
    fixture.store.inspectEpisodeRender(fixture.episodeId),
  ).resolves.toMatchObject({
    status: "running",
    preview: { kind: "preview", sha256: previewOutput.sha256 },
  });
  await expect(
    fixture.store.inspectEpisodeRenderMedia(fixture.episodeId, "preview"),
  ).resolves.toMatchObject({ sha256: previewOutput.sha256 });
  await fixture.store.cancelEpisodeVideoRender(finalStage);
  await expect(
    fixture.store.inspectEpisodeRender(fixture.episodeId),
  ).resolves.toMatchObject({
    status: "cancelled",
    activeTarget: null,
    retryTarget: "final",
    preview: { kind: "preview", sha256: previewOutput.sha256 },
  });
  await expect(
    fixture.store.inspectEpisodeRenderMedia(fixture.episodeId, "preview"),
  ).resolves.toMatchObject({ sha256: previewOutput.sha256 });
  const resumedFinalStage = await createStagedRender(
    fixture,
    prepared,
    "final",
  );
  await fixture.store.beginEpisodeVideoRender(resumedFinalStage);
  const finalOutput = await writeOutput(
    resumedFinalStage,
    "final",
    resumedFinalStage.request.reusableIntermediates,
  );
  const finalState = await fixture.store.publishEpisodeVideoRender({
    staged: resumedFinalStage,
    output: finalOutput,
  });

  expect(finalState).toMatchObject({
    status: "complete",
    preview: { kind: "preview", sha256: previewOutput.sha256 },
    final: { kind: "final", sha256: finalOutput.sha256 },
  });
  await expect(
    fixture.store.inspectEpisodeRenderMedia(fixture.episodeId, "preview"),
  ).resolves.toMatchObject({
    episodeId: fixture.episodeId,
    kind: "preview",
    renderManifestRevision: 2,
    sha256: previewOutput.sha256,
  });
  await expect(
    fixture.store.inspectEpisodeRenderMedia(fixture.episodeId, "final"),
  ).resolves.toMatchObject({
    episodeId: fixture.episodeId,
    kind: "final",
    renderManifestRevision: 2,
    sha256: finalOutput.sha256,
  });
  const finalPath = join(
    fixture.packagePath,
    `episodes/${fixture.episodeId}/renders/final.mp4`,
  );
  const oldFinal = await readFile(finalPath);
  const rejectedStage = await createStagedRender(fixture, prepared, "final");
  await fixture.store.beginEpisodeVideoRender(rejectedStage);
  const invalidOutput: RenderOutput = {
    ...(await writeOutput(
      rejectedStage,
      "final",
      rejectedStage.request.reusableIntermediates,
    )),
    sha256: "f".repeat(64),
  };

  await expect(
    fixture.store.publishEpisodeVideoRender({
      staged: rejectedStage,
      output: invalidOutput,
    }),
  ).rejects.toMatchObject({ code: "render.output_save_failed" });
  await expect(readFile(finalPath)).resolves.toEqual(oldFinal);
  const beforeDagFailure = Buffer.from("new-final-before-dag-failure", "utf8");
  await writeFile(
    join(rejectedStage.request.stagingDirectory, "final.mp4"),
    beforeDagFailure,
  );
  fixture.failNextVideoCompletion();
  await expect(
    fixture.store.publishEpisodeVideoRender({
      staged: rejectedStage,
      output: {
        ...invalidOutput,
        bytes: beforeDagFailure.byteLength,
        sha256: sha256(beforeDagFailure),
      },
    }),
  ).rejects.toMatchObject({ code: "render.output_save_failed" });
  await expect(readFile(finalPath)).resolves.toEqual(oldFinal);
  await writeFile(finalPath, "tampered-final", "utf8");
  await expect(
    fixture.store.inspectEpisodeRenderMedia(fixture.episodeId, "final"),
  ).rejects.toMatchObject({ code: "render.media_invalid", retryable: true });
});

test("cancelling while a persisted intermediate is staged never falls back to regenerating the remaining Shots", async () => {
  const controller = new AbortController();
  let cancelAtReusableCopy = false;
  let reusableCopyAttempts = 0;
  const fixture = await createRenderAuthorityFixture({
    beforeRenderIntermediateStageCopy() {
      reusableCopyAttempts += 1;
      if (cancelAtReusableCopy) controller.abort();
    },
  });
  const prepared = await fixture.store.compileEpisodeFinalTimeline({
    episodeId: fixture.episodeId,
    expectedProjectRevision: fixture.projectRevision,
    expectedTimelineRevision: 1,
    expectedCandidateManifestRevision: 1,
    expectedSelectionManifestRevision: 1,
  });
  const previewStage = await createStagedRender(fixture, prepared, "preview");
  await fixture.store.beginEpisodeVideoRender(previewStage);
  const intermediate = await writeIntermediate(previewStage);
  await fixture.store.publishEpisodeVideoRender({
    staged: previewStage,
    output: await writeOutput(previewStage, "preview", [intermediate]),
  });
  cancelAtReusableCopy = true;
  const stagingDirectory = await mkdtemp(
    join(tmpdir(), "static-comic-render-abort-reuse-"),
  );
  temporaryRoots.push(stagingDirectory);

  await expect(
    fixture.store.stageEpisodeVideoRender({
      prepared,
      target: "final",
      stagingDirectory,
      adapterFingerprintSha256: "d".repeat(64),
      renderConfigurationSha256: "e".repeat(64),
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(reusableCopyAttempts).toBe(1);
});

test("an interruption after an intermediate publish link is recovered by an exact retry", async () => {
  let interruptAfterLink = true;
  const fixture = await createRenderAuthorityFixture({
    afterRenderIntermediatePublishLink() {
      if (!interruptAfterLink) return;
      interruptAfterLink = false;
      throw new Error("simulated process interruption after publish link");
    },
  });
  const prepared = await fixture.store.compileEpisodeFinalTimeline({
    episodeId: fixture.episodeId,
    expectedProjectRevision: fixture.projectRevision,
    expectedTimelineRevision: 1,
    expectedCandidateManifestRevision: 1,
    expectedSelectionManifestRevision: 1,
  });
  const staged = await createStagedRender(fixture, prepared, "preview");
  await fixture.store.beginEpisodeVideoRender(staged);
  const intermediate = await writeIntermediate(staged);
  const intermediateDirectory = join(
    fixture.packagePath,
    `episodes/${fixture.episodeId}/renders/intermediates`,
  );
  const destinationPath = join(
    intermediateDirectory,
    `${fixture.shotId}.${intermediate.inputIdentity}.mp4`,
  );

  await expect(
    fixture.store.persistEpisodeRenderIntermediate(staged, intermediate),
  ).rejects.toMatchObject({
    code: "render.intermediate_save_failed",
    retryable: true,
  });
  await expect(lstat(destinationPath, { bigint: true })).resolves.toMatchObject(
    {
      nlink: 2n,
    },
  );
  expect(
    (await readdir(intermediateDirectory)).filter((name) =>
      name.startsWith(".render-intermediate-publish-"),
    ),
  ).toHaveLength(1);

  await expect(
    fixture.store.persistEpisodeRenderIntermediate(staged, intermediate),
  ).resolves.toEqual(intermediate);
  await expect(lstat(destinationPath, { bigint: true })).resolves.toMatchObject(
    {
      nlink: 1n,
    },
  );
  expect(
    (await readdir(intermediateDirectory)).filter((name) =>
      name.startsWith(".render-intermediate-publish-"),
    ),
  ).toEqual([]);
  await expect(readFile(destinationPath)).resolves.toEqual(
    Buffer.from("render-intermediate-fixture", "utf8"),
  );
});

test("a render terminal problem is persisted after an unrelated Project revision changes", async () => {
  const fixture = await createRenderAuthorityFixture();
  const prepared = await fixture.store.compileEpisodeFinalTimeline({
    episodeId: fixture.episodeId,
    expectedProjectRevision: fixture.projectRevision,
    expectedTimelineRevision: 1,
    expectedCandidateManifestRevision: 1,
    expectedSelectionManifestRevision: 1,
  });
  const staged = await createStagedRender(fixture, prepared, "final");
  await fixture.store.beginEpisodeVideoRender(staged);

  fixture.changeProjectRevision("f".repeat(64));
  await expect(
    fixture.store.failEpisodeVideoRender(staged, {
      code: "render.inputs_changed",
      retryable: true,
    }),
  ).resolves.toBeUndefined();
  await expect(
    fixture.store.inspectEpisodeRender(fixture.episodeId),
  ).resolves.toMatchObject({
    projectRevision: "f".repeat(64),
    status: "failed",
    activeTarget: null,
    retryTarget: "final",
    problem: { code: "render.inputs_changed", retryable: true },
  });
});

async function createRenderAuthorityFixture(
  fileSystemBoundary: ConstructorParameters<typeof ProjectStore>[0] = {},
) {
  const temporaryRoot = await mkdtemp(
    join(tmpdir(), "static-comic-render-authority-"),
  );
  temporaryRoots.push(temporaryRoot);
  const packagePath = join(temporaryRoot, "渲染权威.staticcomic");
  const store = new ProjectStore(fileSystemBoundary);
  openStores.push(store);
  const open = await store.create({
    packagePath,
    title: "渲染权威",
    primaryAspectRatio: "16:9",
  });
  const projectId = open.manifest.id;
  const sourceId = "source_render_authority";
  const episodeId = "episode_render_authority";
  const shotId = "shot_render_authority_001";
  const imageBytes = Buffer.from("selected-image-fixture", "utf8");
  const alternateImageBytes = Buffer.from(
    "alternate-candidate-image-fixture",
    "utf8",
  );
  const roughMixBytes = Buffer.from("RIFF-render-rough-mix", "utf8");
  const srtBytes = Buffer.from(
    "1\n00:00:00,000 --> 00:00:01,000\n你好，世界。\n",
    "utf8",
  );
  const imageSha256 = sha256(imageBytes);
  const alternateImageSha256 = sha256(alternateImageBytes);
  const roughMixSha256 = sha256(roughMixBytes);
  const srtSha256 = sha256(srtBytes);
  const imageRelativePath =
    `episodes/${episodeId}/images/${shotId}/` +
    `candidate_01.${imageSha256}.png`;
  const alternateImageRelativePath =
    `episodes/${episodeId}/images/${shotId}/` +
    `candidate_02.${alternateImageSha256}.png`;
  const roughMixRelativePath = `episodes/${episodeId}/bgm/rough-mix.${roughMixSha256}.wav`;
  const srtRelativePath = `episodes/${episodeId}/subtitles.${srtSha256}.srt`;
  const timeline: EpisodeTimelineDocument = {
    schemaVersion: 2,
    projectId,
    sourceId,
    episodeId,
    revision: 1,
    fps: 30,
    primaryAspectRatio: "16:9",
    durationFrames: 30,
    manualPaddingFrames: 6,
    sourceStartFrame: 0,
    sourceEndFrame: 30,
    narrationMaster: {
      id: "narration_master_render_authority",
      sha256: "1".repeat(64),
      spokenTextSha256: "2".repeat(64),
      durationFrames: 30,
      audio: {
        path: `sources/narration/render.${"3".repeat(64)}.mp3`,
        sha256: "3".repeat(64),
        mediaType: "audio/mpeg",
      },
    },
    narrationSegments: [],
    subtitleEvents: [],
    bgmClips: [],
    shots: [],
    markers: [],
  };
  const timelineSha256 = sha256(`${JSON.stringify(timeline, null, 2)}\n`);
  const beatMap: BgmBeatMapDocument = {
    schemaVersion: 1,
    episodeId,
    fps: 30,
    timelineSha256,
    narrationMasterSha256: timeline.narrationMaster.sha256,
    analysisVersion: "fixture-bgm-analysis/v1",
    tracks: [
      {
        artifactId: `artifact_bgm_${"b".repeat(64)}`,
        originalFilename: "fixture.mp3",
        relativePath:
          `episodes/${episodeId}/bgm/assets/` +
          `artifact_bgm_${"b".repeat(64)}.mp3`,
        sha256: "b".repeat(64),
        mediaType: "audio/mpeg",
        durationFrames: 30,
        sampleRateHz: 48_000,
        channels: 2,
        bpm: 120,
        integratedLoudnessLufs: -18,
        waveform: [0, 0],
        beats: [{ frame: 0, strength: 1, kind: "downbeat" }],
        sections: [{ startFrame: 0, endFrame: 30, energy: 0.5, label: "稳定" }],
      },
    ],
    mixPlan: {
      snapToleranceFrames: 6,
      ducking: {
        enabled: true,
        targetGainDb: -18,
        attackFrames: 3,
        releaseFrames: 9,
      },
      clips: [
        {
          id: "bgm_clip_render_authority",
          artifactId: `artifact_bgm_${"b".repeat(64)}`,
          timelineStartFrame: 0,
          timelineEndFrame: 30,
          sourceStartFrame: 0,
          sourceEndFrame: 30,
          gainDb: -18,
          loop: false,
        },
      ],
    },
  };
  const beatMapSerialized = `${JSON.stringify(beatMap, null, 2)}\n`;
  const beatMapSha256 = sha256(beatMapSerialized);
  const storyboard: StoryboardDocument = {
    schemaVersion: 1,
    projectId,
    sourceId,
    episodeId,
    timelineSha256,
    beatMapSha256,
    characterDesignsSha256: "5".repeat(64),
    agentRunId: "agent_run_render_authority",
    revision: 1,
    approvalStatus: "approved",
    fps: 30,
    durationFrames: 30,
    primaryAspectRatio: "16:9",
    allowedSourceRatios: ["16:9", "21:9", "4:3"],
    shots: [
      {
        id: shotId,
        startFrame: 0,
        endFrame: 30,
        narrationSegmentIds: [],
        narrativeBeat: "少年启程",
        visualDescription: "少年迎着晨光出发。",
        scene: "山路",
        characters: [],
        action: "前行",
        expression: "坚定",
        composition: "中景",
        lighting: "晨光",
        props: [],
        characterStateIds: [],
        textIdentityIds: [],
        sourceRatio: "16:9",
        motion: {
          type: "slow_push_in",
          startCrop: { x: 0, y: 0, width: 1, height: 1 },
          endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
          easing: "ease_in_out",
        },
        userEdited: false,
      },
    ],
  };
  const storyboardSha256 = sha256(`${JSON.stringify(storyboard, null, 2)}\n`);
  const candidateManifest: CandidateManifestDocument = {
    schemaVersion: 1,
    projectId,
    sourceId,
    episodeId,
    revision: 1,
    promptManifestRevision: 1,
    promptManifestSha256: "6".repeat(64),
    imageGenerationConfigurationSha256: "7".repeat(64),
    shots: [
      {
        shotId,
        generationInputSha256: "8".repeat(64),
        candidates: [
          {
            id: "candidate_render_authority_001_01",
            ordinal: 1,
            artifact: {
              artifactId: "artifact_render_authority_001_01",
              relativePath: imageRelativePath,
              sha256: imageSha256,
              mediaType: "image/png",
              bytes: imageBytes.byteLength,
              width: 2_560,
              height: 1_440,
              downloadedAt: "2026-07-29T00:00:00.000Z",
            },
          },
          {
            id: "candidate_render_authority_001_02",
            ordinal: 2,
            artifact: {
              artifactId: "artifact_render_authority_001_02",
              relativePath: alternateImageRelativePath,
              sha256: alternateImageSha256,
              mediaType: "image/png",
              bytes: alternateImageBytes.byteLength,
              width: 2_560,
              height: 1_440,
              downloadedAt: "2026-07-29T00:00:00.000Z",
            },
          },
        ],
      },
    ],
  };
  const candidateManifestSha256 = sha256(
    `${JSON.stringify(candidateManifest, null, 2)}\n`,
  );
  const selectionManifest: SelectionManifestDocument = {
    schemaVersion: 1,
    projectId,
    sourceId,
    episodeId,
    revision: 1,
    candidateManifestRevision: 1,
    candidateManifestSha256,
    selectionPolicy: "first_successful",
    selections: [
      {
        shotId,
        generationInputSha256: "8".repeat(64),
        candidateId: "candidate_render_authority_001_01",
        candidateOrdinal: 1,
        candidateArtifactSha256: imageSha256,
        selectionMode: "default",
      },
    ],
  };
  const selectionManifestSha256 = sha256(
    `${JSON.stringify(selectionManifest, null, 2)}\n`,
  );
  const characterDesignsSha256 = "5".repeat(64);
  const characterDesignsPath =
    `characters/${sourceId}.${"9".repeat(64)}.` +
    `${characterDesignsSha256}.character-designs.json`;
  const promptManifestSha256 = "6".repeat(64);
  const promptManifestRelativePath =
    `episodes/${episodeId}/storyboard/` +
    `prompt-manifest.${promptManifestSha256}.json`;

  await Promise.all([
    mkdir(join(packagePath, `episodes/${episodeId}/images/${shotId}`), {
      recursive: true,
    }),
    mkdir(join(packagePath, `episodes/${episodeId}/bgm`), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(packagePath, imageRelativePath), imageBytes),
    writeFile(
      join(packagePath, alternateImageRelativePath),
      alternateImageBytes,
    ),
    writeFile(join(packagePath, roughMixRelativePath), roughMixBytes),
    writeFile(
      join(
        packagePath,
        `episodes/${episodeId}/bgm/beat-map.${beatMapSha256}.json`,
      ),
      beatMapSerialized,
      "utf8",
    ),
    writeFile(join(packagePath, srtRelativePath), srtBytes),
  ]);
  open.manifest.sources.push({
    id: sourceId,
    relativePath: `sources/${sourceId}.${"9".repeat(64)}.txt`,
    originalFilename: "render.txt",
    sha256: "9".repeat(64),
    importedAt: "2026-07-29T00:00:00.000Z",
    characterDesignsPath,
    characterDesignsSha256,
  });
  open.manifest.episodes.push({
    id: episodeId,
    sourceId,
    relativePath: `episodes/${episodeId}/episode.${"a".repeat(64)}.json`,
    episodeSha256: "a".repeat(64),
    timelinePath: `episodes/${episodeId}/timeline.${timelineSha256}.json`,
    timelineSha256,
    srtPath: srtRelativePath,
    srtSha256,
    ordinal: 1,
    status: "ready",
    actualDurationFrames: 30,
    manualPaddingFrames: 6,
    sourceStartFrame: 0,
    sourceEndFrame: 30,
    timelineRevision: 1,
    bgm: {
      beatMapPath: `episodes/${episodeId}/bgm/beat-map.${beatMapSha256}.json`,
      beatMapSha256,
      roughMix: {
        relativePath: roughMixRelativePath,
        sha256: roughMixSha256,
        mediaType: "audio/wav",
        durationFrames: 30,
        sampleRateHz: 48_000,
        channels: 2,
        integratedLoudnessLufs: -18,
      },
    },
    storyboard: {
      relativePath: `episodes/${episodeId}/storyboard/storyboard.${storyboardSha256}.json`,
      sha256: storyboardSha256,
      revision: 1,
      timelineSha256,
      beatMapSha256,
      characterDesignsSha256: "5".repeat(64),
      approvalStatus: "approved",
    },
    promptManifest: {
      relativePath: promptManifestRelativePath,
      sha256: promptManifestSha256,
      revision: 1,
      storyboardSha256,
      characterDesignsSha256,
      imageGenerationConfigurationSha256: "7".repeat(64),
    },
    candidateManifest: {
      relativePath:
        `episodes/${episodeId}/images/candidate-manifest.` +
        `${candidateManifestSha256}.json`,
      sha256: candidateManifestSha256,
      revision: 1,
      promptManifestRevision: 1,
      promptManifestSha256: "6".repeat(64),
      imageGenerationConfigurationSha256: "7".repeat(64),
    },
    selectionManifest: {
      relativePath:
        `episodes/${episodeId}/images/selection-manifest.` +
        `${selectionManifestSha256}.json`,
      sha256: selectionManifestSha256,
      revision: 1,
      candidateManifestRevision: 1,
      candidateManifestSha256,
    },
  });

  store.prepareEpisodeStoryboardGeneration = async () =>
    ({
      projectId,
      packagePath,
      projectRevision: open.revision,
      source: { id: sourceId },
      episode: { id: episodeId },
      timeline,
      timelineSha256,
      beatMap,
      roughMixSha256,
      storyboard: { document: storyboard, sha256: storyboardSha256 },
    }) as Awaited<
      ReturnType<ProjectStore["prepareEpisodeStoryboardGeneration"]>
    >;
  const preparedSelection = {
    projectId,
    sourceId,
    episodeId,
    projectRevision: open.revision,
    candidateManifest: {
      document: candidateManifest,
      relativePath: open.manifest.episodes[0]!.candidateManifest!.relativePath,
      sha256: candidateManifestSha256,
    },
    selectionManifest: {
      document: selectionManifest,
      relativePath: open.manifest.episodes[0]!.selectionManifest!.relativePath,
      sha256: selectionManifestSha256,
    },
  };
  store.prepareEpisodeCandidateSelection = async () => preparedSelection;
  store.inspectEpisodeCandidateSelectionAuthority = async () =>
    preparedSelection;
  (
    store as unknown as {
      currentEpisodeFinalTimelineAudioBinding(): Promise<{
        relativePath: string;
        sha256: string;
        durationFrames: number;
        sampleRateHz: number;
        channels: number;
      }>;
    }
  ).currentEpisodeFinalTimelineAudioBinding = async () => ({
    relativePath: roughMixRelativePath,
    sha256: roughMixSha256,
    durationFrames: 30,
    sampleRateHz: 48_000,
    channels: 2,
  });
  let finalTimelineDagOutput: unknown;
  let dagNodes: Array<Record<string, unknown>> = [];
  let failNextVideoCompletion = false;
  const dagStore = (
    store as unknown as {
      dagStateStore: {
        inspect: () => Promise<{ nodes: Array<Record<string, unknown>> }>;
        reconcileEpisodeFinalTimelineNode: (
          ...args: unknown[]
        ) => Promise<unknown>;
        reconcileEpisodeVideoRenderNode: (
          ...args: unknown[]
        ) => Promise<unknown>;
        markEpisodeVideoRenderRunning: (...args: unknown[]) => Promise<unknown>;
        updateEpisodeVideoRenderCheckpoint: (
          ...args: unknown[]
        ) => Promise<unknown>;
        markEpisodeVideoPreviewReady: (...args: unknown[]) => Promise<unknown>;
        markEpisodeVideoRenderSucceeded: (
          ...args: unknown[]
        ) => Promise<unknown>;
        markEpisodeVideoRenderFailed: (...args: unknown[]) => Promise<unknown>;
        markEpisodeVideoRenderCancelled: (
          ...args: unknown[]
        ) => Promise<unknown>;
      };
    }
  ).dagStateStore;
  dagStore.inspect = async () => ({
    schemaVersion: 1,
    graphVersion: "static-comic-production-v1",
    projectId,
    revision: 1,
    updatedAt: "2026-07-29T00:00:00.000Z",
    nodes: [
      {
        type: "script.analyze",
        scope: { sourceId },
        inputHashes: { source_sha256: "9".repeat(64) },
      },
      ...dagNodes,
    ],
    pendingInteractions: [],
  });
  dagStore.reconcileEpisodeFinalTimelineNode = async (...args) => {
    finalTimelineDagOutput = args.at(-1);
    dagNodes = [
      {
        type: "timeline.compile_final",
        scope: { episodeId },
        status: "succeeded",
        outputs: [finalTimelineDagOutput],
      },
    ];
    return {};
  };
  dagStore.reconcileEpisodeVideoRenderNode = async (...args) => {
    const inputHashes = args[4];
    const outputs = args[5] as unknown[];
    const previous = dagNodes.find(({ type }) => type === "video.render");
    if (
      previous !== undefined &&
      outputs.length === 0 &&
      JSON.stringify(previous.inputHashes) !== JSON.stringify(inputHashes)
    ) {
      dagNodes = dagNodes.map((node) =>
        node.type === "video.render"
          ? {
              ...node,
              status: "ready",
              inputHashes,
              outputs: [],
              checkpoint: undefined,
              problem: undefined,
            }
          : node,
      );
    }
    return {};
  };
  dagStore.markEpisodeVideoRenderRunning = async (...args) => {
    const inputHashes = args[4];
    const checkpoint = args[5];
    const previous = dagNodes.find(({ type }) => type === "video.render");
    const retainedOutputs =
      (checkpoint as { target?: unknown }).target === "final" &&
      JSON.stringify(previous?.inputHashes) === JSON.stringify(inputHashes)
        ? (previous?.outputs ?? [])
        : [];
    dagNodes = [
      dagNodes.find(({ type }) => type === "timeline.compile_final")!,
      {
        type: "video.render",
        scope: { episodeId },
        status: "running",
        inputHashes,
        checkpoint,
        outputs: retainedOutputs,
      },
    ];
    return {};
  };
  dagStore.updateEpisodeVideoRenderCheckpoint = async (...args) => {
    const checkpoint = args[5];
    dagNodes = dagNodes.map((node) =>
      node.type === "video.render" ? { ...node, checkpoint } : node,
    );
    return {};
  };
  dagStore.markEpisodeVideoPreviewReady = async (...args) => {
    const outputs = args[5];
    dagNodes = dagNodes.map((node) =>
      node.type === "video.render"
        ? { ...node, status: "ready", outputs, checkpoint: undefined }
        : node,
    );
    return {};
  };
  dagStore.markEpisodeVideoRenderSucceeded = async (...args) => {
    if (failNextVideoCompletion) {
      failNextVideoCompletion = false;
      throw new Error("fixture DAG completion failure");
    }
    const outputs = args[5];
    dagNodes = dagNodes.map((node) =>
      node.type === "video.render"
        ? { ...node, status: "succeeded", outputs, checkpoint: undefined }
        : node,
    );
    return {};
  };
  dagStore.markEpisodeVideoRenderFailed = async (...args) => {
    const problem = args[5];
    dagNodes = dagNodes.map((node) =>
      node.type === "video.render"
        ? { ...node, status: "failed", problem }
        : node,
    );
    return {};
  };
  dagStore.markEpisodeVideoRenderCancelled = async () => {
    dagNodes = dagNodes.map((node) =>
      node.type === "video.render"
        ? {
            ...node,
            status: "cancelled",
            problem: { code: "render.cancelled", retryable: true },
          }
        : node,
    );
    return {};
  };

  return {
    store,
    packagePath,
    projectId,
    sourceId,
    episodeId,
    shotId,
    projectRevision: open.revision,
    timelineSha256,
    srtBytes,
    srtSha256,
    roughMixBytes,
    roughMixSha256,
    imageBytes,
    imageSha256,
    imageRelativePath,
    alternateCandidate: candidateManifest.shots[0]!.candidates[1]!,
    storyboardSha256,
    candidateManifestSha256,
    selectionManifestSha256,
    get finalTimelineDagOutput() {
      return finalTimelineDagOutput;
    },
    failNextVideoCompletion() {
      failNextVideoCompletion = true;
    },
    changeProjectRevision(revision: string) {
      open.revision = revision;
    },
    replaceFinalTimelineDagOutput(sha256: string) {
      dagNodes = dagNodes.map((node) =>
        node.type === "timeline.compile_final"
          ? {
              ...node,
              outputs: [
                {
                  name: "final_timeline",
                  artifactId: `artifact_final_timeline_${sha256}`,
                  sha256,
                },
              ],
            }
          : node,
      );
    },
    renderManifestDagOutputSha256() {
      const renderNode = dagNodes.find((node) => node.type === "video.render");
      const output = (
        renderNode?.outputs as
          Array<{ name: string; sha256: string }> | undefined
      )?.find(({ name }) => name === "render_manifest");
      if (output === undefined)
        throw new Error("missing render manifest output");
      return output.sha256;
    },
    replaceRenderManifestDagOutput(sha256: string) {
      dagNodes = dagNodes.map((node) =>
        node.type === "video.render"
          ? {
              ...node,
              outputs: (node.outputs as Array<Record<string, unknown>>).map(
                (output) =>
                  output.name === "render_manifest"
                    ? {
                        name: "render_manifest",
                        artifactId: `artifact_render_manifest_${sha256}`,
                        sha256,
                      }
                    : output,
              ),
            }
          : node,
      );
    },
    async reopenForRenderAuthorityInspection() {
      await writeFile(
        join(packagePath, "project.json"),
        serializeProject(open.manifest),
        "utf8",
      );
      await store.close();
      const reopened = new ProjectStore({}, dagStore as never);
      openStores.push(reopened);
      const internal = reopened as unknown as {
        reconcileEpisodeTimelineAuthorities: () => Promise<void>;
        reconcileEpisodeBgmAuthorities: () => Promise<void>;
        reconcileInterruptedEpisodeBgmRuns: () => Promise<void>;
        reconcileInterruptedEpisodeStoryboardRuns: () => Promise<void>;
        reconcileEpisodeStoryboardAuthorities: () => Promise<void>;
      };
      internal.reconcileEpisodeTimelineAuthorities = async () => {};
      internal.reconcileEpisodeBgmAuthorities = async () => {};
      internal.reconcileInterruptedEpisodeBgmRuns = async () => {};
      internal.reconcileInterruptedEpisodeStoryboardRuns = async () => {};
      internal.reconcileEpisodeStoryboardAuthorities = async () => {};
      reopened.prepareEpisodeStoryboardGeneration = async () =>
        ({
          timeline,
          timelineSha256,
          beatMap,
          roughMixSha256,
          storyboard: {
            document: storyboard,
            relativePath: open.manifest.episodes[0]!.storyboard!.relativePath,
            sha256: storyboardSha256,
          },
        }) as Awaited<
          ReturnType<ProjectStore["prepareEpisodeStoryboardGeneration"]>
        >;
      reopened.inspectEpisodeCandidateSelectionAuthority = async () =>
        preparedSelection;
      await reopened.open(packagePath);
      return reopened;
    },
  };
}

async function createStagedRender(
  fixture: Awaited<ReturnType<typeof createRenderAuthorityFixture>>,
  prepared: Awaited<ReturnType<ProjectStore["compileEpisodeFinalTimeline"]>>,
  target: "preview" | "final",
) {
  const stagingDirectory = await mkdtemp(
    join(tmpdir(), `static-comic-render-${target}-`),
  );
  temporaryRoots.push(stagingDirectory);
  return fixture.store.stageEpisodeVideoRender({
    prepared,
    target,
    stagingDirectory,
    adapterFingerprintSha256: "d".repeat(64),
    renderConfigurationSha256: "e".repeat(64),
  });
}

async function writeIntermediate(
  staged: Awaited<ReturnType<ProjectStore["stageEpisodeVideoRender"]>>,
): Promise<RenderIntermediate> {
  const shot = staged.request.shots[0]!;
  const relativePath =
    `render-intermediates/shot-00001-` +
    `${shot.inputIdentity.slice(0, 24)}.mp4`;
  const bytes = Buffer.from("render-intermediate-fixture", "utf8");
  await mkdir(join(staged.request.stagingDirectory, "render-intermediates"), {
    recursive: true,
  });
  await writeFile(join(staged.request.stagingDirectory, relativePath), bytes);
  return {
    kind: "shot",
    shotId: shot.shotId,
    inputIdentity: shot.inputIdentity,
    relativePath,
    mediaType: "video/mp4",
    bytes: bytes.byteLength,
    sha256: sha256(bytes),
    width: staged.request.width,
    height: staged.request.height,
    fps: 30,
    durationFrames: shot.endFrame - shot.startFrame,
    videoCodec: "h264",
  };
}

async function writeOutput(
  staged: Awaited<ReturnType<ProjectStore["stageEpisodeVideoRender"]>>,
  kind: "preview" | "final",
  intermediates: readonly RenderIntermediate[],
): Promise<RenderOutput> {
  const bytes = Buffer.from(`render-${kind}-fixture`, "utf8");
  await writeFile(join(staged.request.stagingDirectory, `${kind}.mp4`), bytes);
  return {
    kind,
    relativePath: `${kind}.mp4`,
    mediaType: "video/mp4",
    bytes: bytes.byteLength,
    sha256: sha256(bytes),
    width: staged.request.width,
    height: staged.request.height,
    fps: 30,
    durationFrames: staged.request.durationFrames,
    videoCodec: "h264",
    audioCodec: "aac",
    subtitleCodec: "mov_text",
    hasAudio: true,
    hasSubtitles: true,
    intermediates,
  };
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

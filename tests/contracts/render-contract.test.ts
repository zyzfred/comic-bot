import { expect, test } from "vitest";

import {
  assertValidFinalTimelineDocument,
  assertValidRenderManifestDocument,
  buildFinalTimelineDocument,
  buildRenderManifestDocument,
  finalTimelineInputSha256,
  RENDER_CONTRACT_LIMITS,
  renderInputSha256,
  renderShotInputSha256,
  type BuildFinalTimelineDocumentInput,
  type BuildRenderManifestDocumentInput,
} from "../../src/shared/render-contract";
import type { CandidateManifestDocument } from "../../src/shared/candidate-image-contract";
import type { SelectionManifestDocument } from "../../src/shared/candidate-selection-contract";
import type { EpisodeTimelineDocument } from "../../src/shared/episode-timeline-contract";
import type { StoryboardDocument } from "../../src/shared/storyboard-contract";

const SHA = {
  timeline: "1".repeat(64),
  srt: "2".repeat(64),
  roughMix: "3".repeat(64),
  storyboard: "4".repeat(64),
  candidate: "5".repeat(64),
  selection: "6".repeat(64),
  firstImage: "7".repeat(64),
  secondImage: "8".repeat(64),
} as const;

test("Final Timeline binds every render authority and resolves one same-Shot selection without timing drift", async () => {
  const input = finalTimelineInput();

  const document = await buildFinalTimelineDocument(input);

  expect(document).toMatchObject({
    schemaVersion: 1,
    projectId: "project_render_contract",
    sourceId: "source_render_contract",
    episodeId: "episode_render_contract",
    revision: 3,
    fps: 30,
    primaryAspectRatio: "16:9",
    width: 2560,
    height: 1440,
    durationFrames: 9_000,
    manualPaddingFrames: 0,
    bindings: {
      baseTimeline: { revision: 7, sha256: SHA.timeline },
      srt: {
        relativePath:
          `episodes/episode_render_contract/subtitles.${SHA.srt}.srt`,
        sha256: SHA.srt,
      },
      roughMix: {
        relativePath:
          `episodes/episode_render_contract/bgm/rough-mix.${SHA.roughMix}.wav`,
        sha256: SHA.roughMix,
        durationFrames: 9_000,
        sampleRateHz: 48_000,
        channels: 2,
      },
      storyboard: { revision: 4, sha256: SHA.storyboard },
      candidateManifest: { revision: 5, sha256: SHA.candidate },
      selectionManifest: { revision: 6, sha256: SHA.selection },
    },
  });
  expect(document.inputSha256).toMatch(/^[a-f0-9]{64}$/u);
  expect(document.shots).toEqual([
    {
      shotId: "shot_render_001",
      startFrame: 0,
      endFrame: 4_500,
      sourceRatio: "16:9",
      selectedImage: {
        candidateId: "candidate_render_001_02",
        ordinal: 2,
        generationInputSha256: "a".repeat(64),
        artifactId: "artifact_render_001_02",
        relativePath:
          `episodes/episode_render_contract/images/shot_render_001/candidate_02.${SHA.firstImage}.png`,
        sha256: SHA.firstImage,
        mediaType: "image/png",
        bytes: 1_024,
        width: 2560,
        height: 1440,
      },
      motion: {
        type: "slow_push_in",
        startCrop: { x: 0, y: 0, width: 1, height: 1 },
        endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
        easing: "ease_in_out",
      },
    },
    expect.objectContaining({
      shotId: "shot_render_002",
      startFrame: 4_500,
      endFrame: 9_000,
      selectedImage: expect.objectContaining({
        candidateId: "candidate_render_002_01",
        sha256: SHA.secondImage,
      }),
    }),
  ]);
});

test("Final Timeline preserves a selected WebP Candidate for render staging", async () => {
  const input = finalTimelineInput();
  const artifact =
    input.candidateManifest.document.shots[0]!.candidates[0]!.artifact;
  artifact.mediaType = "image/webp";
  artifact.relativePath = artifact.relativePath.replace(/\.png$/u, ".webp");

  const document = await buildFinalTimelineDocument(input);

  expect(document.shots[0]!.selectedImage).toMatchObject({
    mediaType: "image/webp",
    relativePath: artifact.relativePath,
  });
  await expect(assertValidFinalTimelineDocument(document, input)).resolves.toEqual(
    document,
  );
});

test("Final Timeline may bind the locked Narration Master when no BGM mix exists", async () => {
  const input = finalTimelineInput();
  input.roughMix = {
    kind: "narration_master",
    relativePath: "sources/narration/narration_render_contract.audio.mp3",
    sha256: SHA.roughMix,
    durationFrames: input.baseTimeline.document.durationFrames,
    mediaType: "audio/mpeg",
  };

  const document = await buildFinalTimelineDocument(input);

  expect(document.bindings.roughMix).toEqual(input.roughMix);
  await expect(assertValidFinalTimelineDocument(document, input)).resolves.toEqual(
    document,
  );
});

test("a short complete Source keeps its actual Timeline while exposing a larger manual gap", async () => {
  const input = finalTimelineInput();
  input.baseTimeline.document.durationFrames = 300;
  input.baseTimeline.document.manualPaddingFrames = 8_700;
  input.baseTimeline.document.sourceEndFrame = 300;
  input.baseTimeline.document.narrationMaster.durationFrames = 300;
  input.roughMix.durationFrames = 300;
  input.storyboard.document.durationFrames = 300;
  input.storyboard.document.shots[0]!.endFrame = 150;
  input.storyboard.document.shots[1]!.startFrame = 150;
  input.storyboard.document.shots[1]!.endFrame = 300;

  const document = await buildFinalTimelineDocument(input);

  expect(document).toMatchObject({
    durationFrames: 300,
    manualPaddingFrames: 8_700,
    bindings: { roughMix: { durationFrames: 300 } },
    shots: [
      { startFrame: 0, endFrame: 150 },
      { startFrame: 150, endFrame: 300 },
    ],
  });
});

test("Render Manifest binds its adapter and exact Final Timeline while content-addressing every Shot intermediate", async () => {
  const finalTimeline = await buildFinalTimelineDocument(finalTimelineInput());
  const finalTimelineSha256 = "c".repeat(64);
  const adapterFingerprintSha256 = "d".repeat(64);
  const renderConfigurationSha256 = "e".repeat(64);
  const document = await buildRenderManifestDocument({
    revision: 2,
    finalTimeline: { document: finalTimeline, sha256: finalTimelineSha256 },
    adapterFingerprintSha256,
    renderConfigurationSha256,
    intermediates: finalTimeline.shots.map((shot, index) => ({
      shotId: shot.shotId,
      sha256: `${index + 1}`.repeat(64),
      bytes: 2_048,
      frameCount: shot.endFrame - shot.startFrame,
      width: finalTimeline.width,
      height: finalTimeline.height,
      fps: 30 as const,
      videoCodec: "h264" as const,
    })),
    outputs: [
      renderOutput("preview", finalTimeline, "f".repeat(64)),
      renderOutput("final", finalTimeline, "a".repeat(64)),
    ],
  });

  expect(document).toMatchObject({
    schemaVersion: 1,
    projectId: finalTimeline.projectId,
    sourceId: finalTimeline.sourceId,
    episodeId: finalTimeline.episodeId,
    revision: 2,
    finalTimelineRevision: finalTimeline.revision,
    finalTimelineSha256,
    adapter: {
      fingerprintSha256: adapterFingerprintSha256,
      configurationSha256: renderConfigurationSha256,
    },
    outputs: [
      {
        kind: "preview",
        relativePath:
          "episodes/episode_render_contract/renders/preview.mp4",
      },
      {
        kind: "final",
        relativePath: "episodes/episode_render_contract/renders/final.mp4",
      },
    ],
  });
  await expect(
    renderInputSha256({
      finalTimelineSha256,
      adapterFingerprintSha256,
      renderConfigurationSha256,
    }),
  ).resolves.toBe(document.renderInputSha256);
  expect(document.intermediates).toHaveLength(2);
  for (const [index, intermediate] of document.intermediates.entries()) {
    const shot = finalTimeline.shots[index]!;
    const expectedInputSha256 = await renderShotInputSha256({
      shot,
      fps: finalTimeline.fps,
      width: finalTimeline.width,
      height: finalTimeline.height,
      adapterFingerprintSha256,
      renderConfigurationSha256,
    });
    expect(intermediate.inputSha256).toBe(expectedInputSha256);
    expect(intermediate.relativePath).toBe(
      `episodes/${finalTimeline.episodeId}/renders/intermediates/` +
        `${shot.shotId}.${expectedInputSha256}.mp4`,
    );
  }
});

test("persisted Final Timeline validation rejects a stale compilation input hash", async () => {
  const input = finalTimelineInput();
  const document = await buildFinalTimelineDocument(input);
  document.inputSha256 = "f".repeat(64);

  await expect(
    assertValidFinalTimelineDocument(document, input),
  ).rejects.toMatchObject({
    code: "final_timeline.semantic_invalid",
    issues: ["inputSha256"],
  });
  await expect(finalTimelineInputSha256(input)).resolves.not.toBe(
    document.inputSha256,
  );
});

test("persisted Final Timeline validation rejects a same-shaped image that is not the selected Candidate", async () => {
  const input = finalTimelineInput();
  const document = await buildFinalTimelineDocument(input);
  const selectedImage = document.shots[0]!.selectedImage;
  selectedImage.sha256 = "0".repeat(64);
  selectedImage.relativePath =
    `episodes/${document.episodeId}/images/${document.shots[0]!.shotId}/` +
    `candidate_0${selectedImage.ordinal}.${selectedImage.sha256}.png`;

  await expect(
    assertValidFinalTimelineDocument(document, input),
  ).rejects.toMatchObject({
    code: "final_timeline.semantic_invalid",
    issues: expect.arrayContaining(["authority.shots"]),
  });
});

test("persisted Render Manifest validation rejects output metadata not produced by the bound render", async () => {
  const finalTimeline = await buildFinalTimelineDocument(finalTimelineInput());
  const input = renderManifestInput(finalTimeline);
  const document = await buildRenderManifestDocument(input);
  document.outputs[0]!.sha256 = "0".repeat(64);

  await expect(
    assertValidRenderManifestDocument(document, input),
  ).rejects.toMatchObject({
    code: "render_manifest.semantic_invalid",
    issues: expect.arrayContaining(["authority.artifacts"]),
  });
});

test.each([
  {
    type: "slow_push_in" as const,
    startCrop: { x: 0, y: 0, width: 1, height: 1 },
    endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    easing: "ease_in_out" as const,
  },
  {
    type: "slow_pull_out" as const,
    startCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    endCrop: { x: 0, y: 0, width: 1, height: 1 },
    easing: "ease_in_out" as const,
  },
  {
    type: "pan_horizontal" as const,
    startCrop: { x: 0, y: 0.05, width: 0.9, height: 0.9 },
    endCrop: { x: 0.1, y: 0.05, width: 0.9, height: 0.9 },
    easing: "linear" as const,
  },
  {
    type: "pan_vertical" as const,
    startCrop: { x: 0.05, y: 0, width: 0.9, height: 0.9 },
    endCrop: { x: 0.05, y: 0.1, width: 0.9, height: 0.9 },
    easing: "linear" as const,
  },
])("Final Timeline accepts coherent $type geometry through the shared Storyboard rules", async (motion) => {
  const document = await buildFinalTimelineDocument(finalTimelineInput());
  document.shots[0]!.motion = motion;

  await expect(assertValidFinalTimelineDocument(document)).resolves.toBe(
    document,
  );
});

test("Final Timeline distinguishes frame, Shot, and image-byte resource limits", async () => {
  expect(RENDER_CONTRACT_LIMITS).toMatchObject({
    durationFrames: 1_296_000,
    shots: 4_096,
    selectedImageBytes: 33_554_432,
  });
  const frameInput = finalTimelineInput();
  frameInput.baseTimeline.document.durationFrames =
    RENDER_CONTRACT_LIMITS.durationFrames + 1;
  await expect(buildFinalTimelineDocument(frameInput)).rejects.toMatchObject({
    code: "final_timeline.resource_limit",
  });

  const shotInput = finalTimelineInput();
  shotInput.storyboard.document.shots = new Array(
    RENDER_CONTRACT_LIMITS.shots + 1,
  ).fill(shotInput.storyboard.document.shots[0]!);
  await expect(buildFinalTimelineDocument(shotInput)).rejects.toMatchObject({
    code: "final_timeline.resource_limit",
  });

  const byteInput = finalTimelineInput();
  byteInput.candidateManifest.document.shots[0]!.candidates[0]!.artifact.bytes =
    RENDER_CONTRACT_LIMITS.selectedImageBytes + 1;
  await expect(buildFinalTimelineDocument(byteInput)).rejects.toMatchObject({
    code: "final_timeline.resource_limit",
    issues: ["selectedImage.bytes"],
  });
});

test("Render Manifest enforces fixed Episode output paths and exact 30-fps media metadata", async () => {
  const finalTimeline = await buildFinalTimelineDocument(finalTimelineInput());
  const input = renderManifestInput(finalTimeline);
  const document = await buildRenderManifestDocument(input);
  document.outputs[0]!.relativePath =
    "episodes/episode_other/renders/preview.mp4";

  await expect(
    assertValidRenderManifestDocument(document, input),
  ).rejects.toMatchObject({
    code: "render_manifest.semantic_invalid",
    issues: expect.arrayContaining(["outputs.identity"]),
  });

  const malformed = await buildRenderManifestDocument(input);
  (malformed.outputs[0] as unknown as Record<string, unknown>).videoCodec =
    "hevc";
  await expect(
    assertValidRenderManifestDocument(malformed, input),
  ).rejects.toMatchObject({ code: "render_manifest.schema_invalid" });
});

test("Render Manifest rejects artifact bytes before hashing or Schema traversal", async () => {
  const finalTimeline = await buildFinalTimelineDocument(finalTimelineInput());
  const input = renderManifestInput(finalTimeline);
  input.outputs[0]!.bytes = RENDER_CONTRACT_LIMITS.outputBytes + 1;

  await expect(buildRenderManifestDocument(input)).rejects.toMatchObject({
    code: "render_manifest.resource_limit",
    issues: ["outputs.bytes"],
  });
});

function finalTimelineInput(): BuildFinalTimelineDocumentInput {
  const timeline: EpisodeTimelineDocument = {
    schemaVersion: 2,
    projectId: "project_render_contract",
    sourceId: "source_render_contract",
    episodeId: "episode_render_contract",
    revision: 7,
    fps: 30,
    primaryAspectRatio: "16:9",
    durationFrames: 9_000,
    manualPaddingFrames: 0,
    sourceStartFrame: 0,
    sourceEndFrame: 9_000,
    narrationMaster: {
      id: "narration_master_render_contract",
      sha256: "9".repeat(64),
      spokenTextSha256: "a".repeat(64),
      durationFrames: 9_000,
      audio: {
        path: `sources/narration/render.${"b".repeat(64)}.mp3`,
        sha256: "b".repeat(64),
        mediaType: "audio/mpeg",
      },
    },
    narrationSegments: [],
    subtitleEvents: [],
    bgmClips: [],
    shots: [],
    markers: [],
  };
  const storyboard: StoryboardDocument = {
    schemaVersion: 1,
    projectId: timeline.projectId,
    sourceId: timeline.sourceId,
    episodeId: timeline.episodeId,
    timelineSha256: SHA.timeline,
    beatMapSha256: "c".repeat(64),
    characterDesignsSha256: "d".repeat(64),
    agentRunId: "agent_run_render_contract",
    revision: 4,
    approvalStatus: "approved",
    fps: 30,
    durationFrames: timeline.durationFrames,
    primaryAspectRatio: timeline.primaryAspectRatio,
    allowedSourceRatios: ["16:9", "21:9", "4:3"],
    shots: [
      storyboardShot("shot_render_001", 0, 4_500, "slow_push_in"),
      storyboardShot("shot_render_002", 4_500, 9_000, "pan_horizontal"),
    ],
  };
  const candidateManifest: CandidateManifestDocument = {
    schemaVersion: 1,
    projectId: timeline.projectId,
    sourceId: timeline.sourceId,
    episodeId: timeline.episodeId,
    revision: 5,
    promptManifestRevision: 4,
    promptManifestSha256: "e".repeat(64),
    imageGenerationConfigurationSha256: "f".repeat(64),
    shots: [
      candidateShot("shot_render_001", "a".repeat(64), 2, SHA.firstImage),
      candidateShot("shot_render_002", "b".repeat(64), 1, SHA.secondImage),
    ],
  };
  const selectionManifest: SelectionManifestDocument = {
    schemaVersion: 1,
    projectId: timeline.projectId,
    sourceId: timeline.sourceId,
    episodeId: timeline.episodeId,
    revision: 6,
    candidateManifestRevision: candidateManifest.revision,
    candidateManifestSha256: SHA.candidate,
    selectionPolicy: "first_successful",
    selections: candidateManifest.shots.map((shot) => {
      const candidate = shot.candidates[0]!;
      return {
        shotId: shot.shotId,
        generationInputSha256: shot.generationInputSha256,
        candidateId: candidate.id,
        candidateOrdinal: candidate.ordinal,
        candidateArtifactSha256: candidate.artifact.sha256,
        selectionMode: "manual" as const,
      };
    }),
  };
  return {
    revision: 3,
    baseTimeline: { document: timeline, sha256: SHA.timeline },
    srt: {
      relativePath: `episodes/${timeline.episodeId}/subtitles.${SHA.srt}.srt`,
      sha256: SHA.srt,
    },
    roughMix: {
      relativePath:
        `episodes/${timeline.episodeId}/bgm/rough-mix.${SHA.roughMix}.wav`,
      sha256: SHA.roughMix,
      durationFrames: timeline.durationFrames,
      sampleRateHz: 48_000,
      channels: 2,
    },
    storyboard: { document: storyboard, sha256: SHA.storyboard },
    candidateManifest: { document: candidateManifest, sha256: SHA.candidate },
    selectionManifest: { document: selectionManifest, sha256: SHA.selection },
  };
}

function storyboardShot(
  id: string,
  startFrame: number,
  endFrame: number,
  motionType: "slow_push_in" | "pan_horizontal",
): StoryboardDocument["shots"][number] {
  return {
    id,
    startFrame,
    endFrame,
    narrationSegmentIds: ["narration_segment_render_contract"],
    narrativeBeat: "叙事节拍",
    visualDescription: "画面描述",
    scene: "场景",
    characters: [],
    action: "动作",
    expression: "神情",
    composition: "构图",
    lighting: "光线",
    props: [],
    characterStateIds: [],
    textIdentityIds: [],
    sourceRatio: "16:9",
    motion:
      motionType === "slow_push_in"
        ? {
            type: motionType,
            startCrop: { x: 0, y: 0, width: 1, height: 1 },
            endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
            easing: "ease_in_out",
          }
        : {
            type: motionType,
            startCrop: { x: 0, y: 0.05, width: 0.9, height: 0.9 },
            endCrop: { x: 0.1, y: 0.05, width: 0.9, height: 0.9 },
            easing: "linear",
          },
    userEdited: false,
  };
}

function candidateShot(
  shotId: string,
  generationInputSha256: string,
  ordinal: 1 | 2 | 3 | 4,
  sha256: string,
): CandidateManifestDocument["shots"][number] {
  const candidateId = `candidate_${shotId.slice("shot_".length)}_0${ordinal}`;
  return {
    shotId,
    generationInputSha256,
    candidates: [
      {
        id: candidateId,
        ordinal,
        artifact: {
          artifactId: `artifact_${candidateId.slice("candidate_".length)}`,
          relativePath:
            `episodes/episode_render_contract/images/${shotId}/` +
            `candidate_0${ordinal}.${sha256}.png`,
          sha256,
          mediaType: "image/png",
          bytes: 1_024,
          width: 2_560,
          height: 1_440,
          downloadedAt: "2026-07-29T00:00:00.000Z",
        },
      },
    ],
  };
}

function renderOutput(
  kind: "preview" | "final",
  finalTimeline: Awaited<ReturnType<typeof buildFinalTimelineDocument>>,
  sha256: string,
) {
  return {
    kind,
    sha256,
    bytes: 4_096,
    frameCount: finalTimeline.durationFrames,
    fps: 30 as const,
    width: finalTimeline.width,
    height: finalTimeline.height,
    videoCodec: "h264" as const,
    audio: {
      present: true as const,
      codec: "aac" as const,
      sampleRateHz: 48_000 as const,
      channels: 2 as const,
    },
    subtitles: {
      present: true as const,
      codec: "mov_text" as const,
    },
  };
}

function renderManifestInput(
  finalTimeline: Awaited<ReturnType<typeof buildFinalTimelineDocument>>,
): BuildRenderManifestDocumentInput {
  return {
    revision: 2,
    finalTimeline: { document: finalTimeline, sha256: "c".repeat(64) },
    adapterFingerprintSha256: "d".repeat(64),
    renderConfigurationSha256: "e".repeat(64),
    intermediates: finalTimeline.shots.map((shot, index) => ({
      shotId: shot.shotId,
      sha256: `${index + 1}`.repeat(64),
      bytes: 2_048,
      frameCount: shot.endFrame - shot.startFrame,
      width: finalTimeline.width,
      height: finalTimeline.height,
      fps: 30,
      videoCodec: "h264",
    })),
    outputs: [renderOutput("preview", finalTimeline, "f".repeat(64))],
  };
}

import { createHash } from "node:crypto";
import { readSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import type {
  BatchAgentResolveRequest,
  BatchAgentRunRequest,
  BatchAgentRunner,
} from "../../src/agents/batch-agent-runner";
import type { BgmAdapter } from "../../src/bgm/bgm-adapter";
import { CandidateImageCoordinator } from "../../src/engine/candidate-image-coordinator";
import { createProductionEngine } from "../../src/engine/create-production-engine";
import {
  BrowserImageGeneratorProblem,
  type BrowserImageGenerationCheckpoint,
  type BrowserImageGenerationOutcome,
  type BrowserImageGenerationRequest,
  type BrowserImageGenerator,
} from "../../src/images/browser-image-generator";
import { FakeAsyncNarrationAdapter } from "../../src/narration/fake-narration-adapter";
import { ProjectStore } from "../../src/project-store/project-store";
import type { CandidateImageStorageWorkObservation } from "../../src/project-store/candidate-image-artifact-verifier";
import type {
  RenderAdapter,
  RenderIntermediate,
  RenderOutput,
  RenderOutputVerificationRequest,
  RenderRequest,
} from "../../src/render/render-adapter";
import { assertValidEpisodeCandidateImagesSnapshot } from "../../src/shared/candidate-image-api";
import {
  DeliverySecretScanProblem,
  type DeliverySecretScanFileDescriptor,
} from "../../src/shared/delivery-secret-scan";
import { assertValidEpisodeStoryboardSnapshot } from "../../src/shared/storyboard-api";

const temporaryRoots: string[] = [];
const engines: Array<ReturnType<typeof createProductionEngine>> = [];

afterEach(async () => {
  await Promise.allSettled(
    engines.splice(0).map((engine) =>
      engine.execute({
        type: "project.close",
        commandId: "command_close_storyboard_fixture",
      }),
    ),
  );
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("generated storyboard shots cover the visual Timeline without gaps and own one allowed motion", async () => {
  const fixture = await createStoryboardFixture();

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_storyboard_prompts",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: fixture.rhythm.projectRevision,
      expectedTimelineRevision: fixture.rhythm.timelineRevision,
    },
  });

  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  expect(storyboard).toMatchObject({
    status: "ready",
    durationFrames: 300,
    approvalStatus: "approved",
  });
  expect(storyboard.shots).toHaveLength(3);
  expect(
    storyboard.shots.map(({ startFrame, endFrame }) => endFrame - startFrame),
  ).toEqual([90, 150, 60]);
  expect(storyboard.shots[0]!.startFrame).toBe(0);
  for (let index = 1; index < storyboard.shots.length; index += 1) {
    expect(storyboard.shots[index - 1]!.endFrame).toBe(
      storyboard.shots[index]!.startFrame,
    );
  }
  expect(storyboard.shots.at(-1)!.endFrame).toBe(storyboard.durationFrames);

  const allowedMotions = new Set([
    "slow_push_in",
    "slow_pull_out",
    "pan_horizontal",
    "pan_vertical",
  ]);
  for (const shot of storyboard.shots) {
    expect(shot.motion).toEqual(
      expect.objectContaining({ type: expect.any(String) }),
    );
    expect(allowedMotions.has(shot.motion.type)).toBe(true);
    expect(shot.characterStateIds).toEqual(["character_state_storyboard_hero"]);
    expect(shot.textIdentityIds).toEqual(["identity_storyboard_gate"]);
    expect(storyboard.allowedSourceRatios).toContain(shot.sourceRatio);
    expect(shot.promptStatus).toBe("ready");
  }
  expect(storyboard.shots.map(({ imageModel }) => imageModel)).toEqual([
    "jimeng-5.0-lite",
    "jimeng-5.0-lite",
    "jimeng-5.0-lite",
  ]);
});

test("a narration-led Beat Map directly unlocks Storyboard generation without BGM audio", async () => {
  const fixture = await createStoryboardFixture({ narrationOnly: true });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_narration_led_storyboard",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: fixture.rhythm.projectRevision,
      expectedTimelineRevision: fixture.rhythm.timelineRevision,
    },
  });

  await expect(
    fixture.engine.inspect({
      type: "episode.storyboard",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({ status: "ready" });
});

test("a 301.5 second Episode is generated through five bounded Storyboard windows into 60 authoritative Shots", async () => {
  const narrationSentences = Array.from(
    { length: 192 },
    (_, index) => `第${index + 1}段旁白。`,
  );
  const fixture = await createStoryboardFixture({
    durationFrames: 9_046,
    spokenText: narrationSentences.join(""),
    narrationSentences,
    useWindowLocalShotIds: true,
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_five_minute_storyboard_windows",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: fixture.rhythm.projectRevision,
      expectedTimelineRevision: fixture.rhythm.timelineRevision,
    },
  });

  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(storyboard.shots).toHaveLength(60);
  expect(storyboard.shots.map(({ id }) => id)).toEqual(
    Array.from(
      { length: 60 },
      (_, index) => `shot_${String(index + 1).padStart(3, "0")}`,
    ),
  );
  expect(fixture.agentRunner.storyboardRunCount).toBe(5);
  expect(fixture.agentRunner.storyboardTaskContexts).toHaveLength(5);
  expect(
    fixture.agentRunner.storyboardTaskContexts.every(
      (context) =>
        context.window.shotSlots.length <= 12 &&
        context.timeline.narrationSegments === undefined &&
        context.beatMap === undefined,
    ),
  ).toBe(true);
  expect(
    fixture.agentRunner.storyboardSourceTexts.every(
      (sourceText) => sourceText.length < narrationSentences.join("").length,
    ),
  ).toBe(true);
  const project = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as {
    episodes: Array<{ id: string; storyboard?: { relativePath: string } }>;
  };
  const storyboardRef = project.episodes.find(
    ({ id }) => id === fixture.episodeId,
  )!.storyboard!;
  const storedStoryboard = JSON.parse(
    await readFile(
      join(fixture.packagePath, storyboardRef.relativePath),
      "utf8",
    ),
  ) as { agentRunId: string; agentRunIds?: string[] };
  expect(storedStoryboard.agentRunIds).toHaveLength(5);
  expect(storedStoryboard.agentRunIds?.at(-1)).toBe(
    storedStoryboard.agentRunId,
  );
});

test("creative-only Storyboard inference is hydrated into 60 authoritative Shots", async () => {
  const narrationSentences = Array.from(
    { length: 192 },
    (_, index) => `第${index + 1}段旁白。`,
  );
  const fixture = await createStoryboardFixture({
    durationFrames: 9_046,
    spokenText: narrationSentences.join(""),
    narrationSentences,
    useWindowLocalShotIds: true,
  });
  fixture.agentRunner.returnCreativeStoryboardInference = true;

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_hydrate_creative_storyboard_inference",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: fixture.rhythm.projectRevision,
      expectedTimelineRevision: fixture.rhythm.timelineRevision,
    },
  });

  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(storyboard).toMatchObject({ status: "ready", durationFrames: 9_046 });
  expect(storyboard.shots).toHaveLength(60);
  expect(storyboard.shots.map(({ id }) => id)).toEqual(
    Array.from(
      { length: 60 },
      (_, index) => `shot_${String(index + 1).padStart(3, "0")}`,
    ),
  );
  expect(storyboard.shots.every(({ narrationSegmentIds }) => narrationSegmentIds.length > 0)).toBe(true);
  expect(fixture.agentRunner.storyboardRunCount).toBe(5);
});

test("one invalid middle Storyboard window is retried without rerunning successful windows", async () => {
  const narrationSentences = Array.from(
    { length: 192 },
    (_, index) => `第${index + 1}段旁白。`,
  );
  const fixture = await createStoryboardFixture({
    durationFrames: 9_046,
    spokenText: narrationSentences.join(""),
    narrationSentences,
    useWindowLocalShotIds: true,
  });
  fixture.agentRunner.schemaInvalidStoryboardRuns.add(3);

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_retry_one_invalid_storyboard_window",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: fixture.rhythm.projectRevision,
      expectedTimelineRevision: fixture.rhythm.timelineRevision,
    },
  });

  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(storyboard).toMatchObject({ status: "ready" });
  expect(storyboard.shots).toHaveLength(60);
  expect(fixture.agentRunner.storyboardRunCount).toBe(6);
  expect(
    fixture.agentRunner.storyboardTaskContexts.map(
      ({ window }) => window.index,
    ),
  ).toEqual([1, 2, 3, 3, 4, 5]);
});

test("two invalid attempts for one Storyboard window stop without an infinite retry loop", async () => {
  const narrationSentences = Array.from(
    { length: 192 },
    (_, index) => `第${index + 1}段旁白。`,
  );
  const fixture = await createStoryboardFixture({
    durationFrames: 9_046,
    spokenText: narrationSentences.join(""),
    narrationSentences,
    useWindowLocalShotIds: true,
  });
  fixture.agentRunner.schemaInvalidStoryboardRuns.add(3);
  fixture.agentRunner.schemaInvalidStoryboardRuns.add(4);

  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_stop_after_two_invalid_storyboard_attempts",
      input: {
        target: { kind: "storyboard", episodeId: fixture.episodeId },
        expectedProjectRevision: fixture.rhythm.projectRevision,
        expectedTimelineRevision: fixture.rhythm.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({
    code: "storyboard_director.schema_invalid",
    retryable: true,
  });
  expect(fixture.agentRunner.storyboardRunCount).toBe(4);
  expect(
    fixture.agentRunner.storyboardTaskContexts.map(
      ({ window }) => window.index,
    ),
  ).toEqual([1, 2, 3, 3]);

  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(storyboard).toMatchObject({ status: "failed", shots: [] });
});

test("oversized creative references fail before canonical filtering and are not retried", async () => {
  const fixture = await createStoryboardFixture();
  fixture.agentRunner.oversizedCreativeReferencesRunAt = 1;

  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_reject_oversized_storyboard_references",
      input: {
        target: { kind: "storyboard", episodeId: fixture.episodeId },
        expectedProjectRevision: fixture.rhythm.projectRevision,
        expectedTimelineRevision: fixture.rhythm.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({
    code: "storyboard_director.resource_limit",
    retryable: false,
  });
  expect(fixture.agentRunner.storyboardRunCount).toBe(1);
});

test("a JiMeng 4.0 Project compiles each approved Storyboard Shot into one simple style-locked visual prompt", async () => {
  const fixture = await createStoryboardFixture();
  await fixture.engine.execute({
    type: "project.image_generation.model.update",
    commandId: "command_select_jimeng_4_for_simple_visual_prompts",
    input: {
      expectedProjectRevision: fixture.rhythm.projectRevision,
      model: "jimeng-4.0",
    },
  });
  const configured = await fixture.engine.inspect({ type: "project.snapshot" });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_compile_simple_style_locked_visual_prompts",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: configured.revision,
      expectedTimelineRevision: fixture.rhythm.timelineRevision,
    },
  });

  const images = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  const first = images.shots[0]!;
  expect(images.projectImageModel).toBe("jimeng-4.0");
  expect(first.prompt).toMatch(
    /^二次元仙侠世界，二次元国风动画电影质感，精细线稿，清晰人物轮廓，细腻材质，层次丰富；光线：清晨柔光；构图：中景，低角度，主体居中，保留纵向裁切空间；场景：云海中的山门；主角设定：少年，朴素青布短衫，束发；人物：少年；动作：少年抬头看向翻涌云海；表情：沉静而坚定；核心画面：shot_001 第 1 次生成的画面描述$/u,
  );
  expect(first.negativePrompt).toBe("");
  expect(first.prompt).not.toMatch(/避免|不要|无文字|无水印/u);
  expect(first.prompt).not.toContain("云海之间的古朴石质山门");
});

test("a continuous scene carries the selected previous Shot image into the next stateless JiMeng request", async () => {
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId:
      "command_generate_continuous_scene_with_previous_image_reference",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });

  const secondShotRequest = browser.requests.find(
    ({ shotId }) => shotId === "shot_002",
  )!;
  expect(secondShotRequest.prompt).toMatch(
    /^二次元仙侠世界，延续上一个画面，shot_002 第 1 次生成的画面描述；/u,
  );
  expect(secondShotRequest.negativePrompt).toBe("");
  expect(secondShotRequest.referenceArtifacts).toEqual([
    expect.objectContaining({
      artifactId: "artifact_shot_001_candidate_01",
      relativePath: expect.stringMatching(
        /\/images\/shot_001\/candidate_01\.[a-f0-9]{64}\.png$/u,
      ),
      sha256: createHash("sha256").update(candidateFixturePng).digest("hex"),
      mediaType: "image/png",
    }),
  ]);
});

test("retrying a continuous Shot uses the user's selected previous image instead of ordinal one", async () => {
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.candidateOrdinalsByShot.set("shot_001", [1, 4]);
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_fail_continuous_shot_before_manual_selection",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const failed = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  const firstShot = failed.shots[0]!;
  const selected = firstShot.candidates.find(({ ordinal }) => ordinal === 4)!;
  await fixture.engine.execute({
    type: "episode.images.selection.set",
    commandId: "command_select_fourth_candidate_for_continuity",
    input: {
      episodeId: fixture.episodeId,
      shotId: firstShot.shotId,
      generationInputSha256: firstShot.generationInputSha256,
      candidateId: selected.id,
      candidateOrdinal: selected.ordinal,
      candidateArtifactSha256: selected.sha256,
      expectedProjectRevision: failed.projectRevision,
      expectedCandidateManifestRevision: failed.candidateManifestRevision!,
      expectedSelectionManifestRevision: failed.selectionManifestRevision!,
    },
  });
  const manuallySelected = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(manuallySelected.shots[1]).toMatchObject({
    shotId: "shot_002",
    status: "not_started",
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_continuous_shot_with_selected_reference",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: manuallySelected.projectRevision,
      expectedPromptManifestRevision: manuallySelected.promptManifestRevision!,
    },
  });

  const retriedRequest = browser.requests
    .filter(({ shotId }) => shotId === "shot_002")
    .at(-1)!;
  expect(retriedRequest.referenceArtifacts).toEqual([
    expect.objectContaining({
      artifactId: "artifact_shot_001_candidate_04",
      relativePath: expect.stringMatching(
        /\/images\/shot_001\/candidate_04\.[a-f0-9]{64}\.png$/u,
      ),
    }),
  ]);
});

test("a Storyboard window still waits for explicit user retry after two semantically invalid attempts", async () => {
  const narrationSentences = Array.from(
    { length: 192 },
    (_, index) => `第${index + 1}段旁白。`,
  );
  const fixture = await createStoryboardFixture({
    durationFrames: 9_046,
    spokenText: narrationSentences.join(""),
    narrationSentences,
    useWindowLocalShotIds: true,
  });
  fixture.agentRunner.semanticInvalidStoryboardRuns.add(1);
  fixture.agentRunner.semanticInvalidStoryboardRuns.add(2);

  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_fail_semantically_invalid_storyboard_window",
      input: {
        target: { kind: "storyboard", episodeId: fixture.episodeId },
        expectedProjectRevision: fixture.rhythm.projectRevision,
        expectedTimelineRevision: fixture.rhythm.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({
    code: "storyboard_director.semantic_invalid",
    retryable: true,
  });
  expect(fixture.agentRunner.storyboardRunCount).toBe(2);

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_user_retry_semantically_invalid_storyboard_window",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: fixture.rhythm.projectRevision,
      expectedTimelineRevision: fixture.rhythm.timelineRevision,
    },
  });

  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(storyboard.shots).toHaveLength(60);
  expect(fixture.agentRunner.storyboardRunCount).toBe(7);
  expect(fixture.agentRunner.storyboardTaskContexts[0]?.window.index).toBe(1);
  expect(fixture.agentRunner.storyboardTaskContexts[1]?.window.index).toBe(1);
  expect(fixture.agentRunner.storyboardTaskContexts[2]?.window.index).toBe(1);
  expect(fixture.agentRunner.storyboardTaskContexts[3]?.window.index).toBe(2);
});

test("Engine-owned Storyboard cadence and motion geometry are repaired without another Agent run", async () => {
  const narrationSentences = Array.from(
    { length: 192 },
    (_, index) => `第${index + 1}段旁白。`,
  );
  const fixture = await createStoryboardFixture({
    durationFrames: 9_046,
    spokenText: narrationSentences.join(""),
    narrationSentences,
    useWindowLocalShotIds: true,
  });
  fixture.agentRunner.repairableStoryboardDriftRunAt = 1;

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_repair_engine_owned_storyboard_fields",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: fixture.rhythm.projectRevision,
      expectedTimelineRevision: fixture.rhythm.timelineRevision,
    },
  });

  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(storyboard.shots).toHaveLength(60);
  expect(fixture.agentRunner.storyboardRunCount).toBe(5);
  const firstPlannedSlot =
    fixture.agentRunner.storyboardTaskContexts[0]!.window.shotSlots[0];
  expect(storyboard.shots[0]).toMatchObject({
    startFrame: firstPlannedSlot.startFrame,
    endFrame: firstPlannedSlot.endFrame,
    sourceRatio: "9:16",
    characterStateIds: [],
    textIdentityIds: [],
    motion: { type: "slow_push_in" },
  });
  expect(storyboard.shots[0]!.motion.endCrop.width).toBeLessThan(
    storyboard.shots[0]!.motion.startCrop.width,
  );
});

test("Candidate Image generation resumes human takeover, preserves partial results, and explicitly continues unstarted ready Shots", async () => {
  const browser = new CandidateFixtureBrowserGenerator();
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_candidate_images_login",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const loginWait = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(loginWait).toMatchObject({
    status: "waiting_for_user",
    completedShotCount: 0,
    interaction: { shotId: "shot_001", kind: "login_required" },
  });
  expect(browser.generateCalls).toEqual([]);

  browser.humanReady = true;
  await fixture.engine.execute({
    type: "episode.images.continue",
    commandId: "command_continue_candidate_images_after_login",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: loginWait.projectRevision,
      expectedPromptManifestRevision: loginWait.promptManifestRevision!,
    },
  });
  const verificationWait = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(verificationWait).toMatchObject({
    status: "waiting_for_user",
    interaction: {
      shotId: "shot_001",
      kind: "verification_required",
    },
  });
  expect(browser.generateCalls).toEqual([
    { shotId: "shot_001", submissionId: null },
    { shotId: "shot_001", submissionId: null },
    {
      shotId: "shot_001",
      submissionId: "submission_fixture_shot_001",
    },
  ]);

  await fixture.engine.execute({
    type: "episode.images.continue",
    commandId: "command_continue_candidate_images_after_verification",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: verificationWait.projectRevision,
      expectedPromptManifestRevision: verificationWait.promptManifestRevision!,
    },
  });
  const partial = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(() =>
    assertValidEpisodeCandidateImagesSnapshot(partial, fixture.episodeId),
  ).not.toThrow();
  expect(partial).toMatchObject({
    status: "partial",
    completedShotCount: 1,
    interaction: null,
    shots: [
      { shotId: "shot_001", status: "partial", failedOrdinals: [2, 3, 4] },
      { shotId: "shot_002", status: "failed" },
      { shotId: "shot_003", status: "not_started", failedOrdinals: [] },
    ],
  });
  expect(partial.shots[0]!.candidates).toHaveLength(1);
  expect(partial.shots[2]!.candidates).toHaveLength(0);
  expect(browser.releasedTokens).toHaveLength(1);

  const callsBeforeRetry = browser.generateCalls.length;
  await fixture.engine.execute({
    type: "episode.images.shot.retry",
    commandId: "command_retry_candidate_image_shot_002",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: partial.projectRevision,
      expectedPromptManifestRevision: partial.promptManifestRevision!,
    },
  });
  const retried = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(retried).toMatchObject({
    status: "partial",
    completedShotCount: 2,
    shots: [
      { shotId: "shot_001", status: "partial", attempts: 1 },
      { shotId: "shot_002", status: "partial", attempts: 2 },
      { shotId: "shot_003", status: "not_started", attempts: 0 },
    ],
  });
  expect(browser.generateCalls.slice(callsBeforeRetry)).toEqual([
    { shotId: "shot_002", submissionId: null },
    { shotId: "shot_002", submissionId: null },
    {
      shotId: "shot_002",
      submissionId: "submission_fixture_shot_002",
    },
  ]);
  expect(
    browser.generateCalls.some(({ shotId }) => shotId === "shot_003"),
  ).toBe(false);

  const callsBeforeExplicitQueueContinuation = browser.generateCalls.length;
  await fixture.engine.execute({
    type: "episode.images.continue",
    commandId: "command_continue_unstarted_candidate_images",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: retried.projectRevision,
      expectedPromptManifestRevision: retried.promptManifestRevision!,
    },
  });
  const continued = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(continued).toMatchObject({
    status: "partial",
    completedShotCount: 3,
    interaction: null,
    shots: [
      { shotId: "shot_001", status: "partial", attempts: 1 },
      { shotId: "shot_002", status: "partial", attempts: 2 },
      { shotId: "shot_003", status: "partial", attempts: 1 },
    ],
  });
  expect(
    browser.generateCalls.slice(callsBeforeExplicitQueueContinuation),
  ).toEqual([
    { shotId: "shot_003", submissionId: null },
    { shotId: "shot_003", submissionId: null },
    {
      shotId: "shot_003",
      submissionId: "submission_fixture_shot_003",
    },
  ]);
  expect(
    browser.requests.map(({ shotId, model, quality, sourceRatio }) => ({
      shotId,
      model,
      quality,
      sourceRatio,
    })),
  ).toEqual([
    {
      shotId: "shot_001",
      model: "jimeng-5.0-lite",
      quality: "2k",
      sourceRatio: "9:16",
    },
    {
      shotId: "shot_001",
      model: "jimeng-5.0-lite",
      quality: "2k",
      sourceRatio: "9:16",
    },
    {
      shotId: "shot_001",
      model: "jimeng-5.0-lite",
      quality: "2k",
      sourceRatio: "9:16",
    },
    {
      shotId: "shot_001",
      model: "jimeng-5.0-lite",
      quality: "2k",
      sourceRatio: "9:16",
    },
    {
      shotId: "shot_002",
      model: "jimeng-5.0-lite",
      quality: "2k",
      sourceRatio: "9:16",
    },
    {
      shotId: "shot_002",
      model: "jimeng-5.0-lite",
      quality: "2k",
      sourceRatio: "9:16",
    },
    {
      shotId: "shot_002",
      model: "jimeng-5.0-lite",
      quality: "2k",
      sourceRatio: "9:16",
    },
    {
      shotId: "shot_002",
      model: "jimeng-5.0-lite",
      quality: "2k",
      sourceRatio: "9:16",
    },
    {
      shotId: "shot_003",
      model: "jimeng-5.0-lite",
      quality: "2k",
      sourceRatio: "9:16",
    },
    {
      shotId: "shot_003",
      model: "jimeng-5.0-lite",
      quality: "2k",
      sourceRatio: "9:16",
    },
    {
      shotId: "shot_003",
      model: "jimeng-5.0-lite",
      quality: "2k",
      sourceRatio: "9:16",
    },
  ]);
  expect(JSON.stringify(browser.requests)).not.toContain(fixture.packagePath);
  await expect(
    fixture.engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    stageStates: {
      "stage.storyboard": "complete",
      "stage.images": "complete",
    },
  });

  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_candidate_images_before_reopen",
  });
  const reopened = createProductionEngine({
    agentRunner: fixture.agentRunner,
    browserImageGenerator: browser,
  });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_candidate_images",
    input: { packagePath: fixture.packagePath },
  });
  const restored = await reopened.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  const callsBeforeQueueContinuation = browser.generateCalls.length;
  await reopened.execute({
    type: "production.run",
    commandId: "command_skip_completed_candidate_images_after_reopen",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: restored.projectRevision,
      expectedPromptManifestRevision: restored.promptManifestRevision!,
    },
  });
  expect(browser.generateCalls.slice(callsBeforeQueueContinuation)).toEqual([]);

  const restoredShot = restored.shots.find(
    ({ candidates }) => candidates.length > 0,
  )!;
  const restoredCandidate = restoredShot.candidates[0]!;
  const extension = restoredCandidate.mediaType === "image/png" ? "png" : "jpg";
  const candidatePath = join(
    fixture.packagePath,
    "episodes",
    fixture.episodeId,
    "images",
    restoredShot.shotId,
    `candidate_${String(restoredCandidate.ordinal).padStart(2, "0")}.` +
      `${restoredCandidate.sha256}.${extension}`,
  );
  await reopened.execute({
    type: "project.close",
    commandId: "command_close_before_active_candidate_tamper",
  });
  const tamperedCandidate = await readFile(candidatePath);
  tamperedCandidate[tamperedCandidate.length - 1] =
    (tamperedCandidate.at(-1) ?? 0) ^ 0x01;
  await writeFile(candidatePath, tamperedCandidate);
  const rejectedReopen = createProductionEngine({
    agentRunner: fixture.agentRunner,
    browserImageGenerator: browser,
  });
  engines.push(rejectedReopen);

  await expect(
    rejectedReopen.execute({
      type: "project.open",
      commandId: "command_reject_tampered_active_candidate",
      input: { packagePath: fixture.packagePath },
    }),
  ).rejects.toMatchObject({ code: "candidate_manifest.invalid" });
});

test("explicit Candidate Image continuation retries a lock-interrupted failed Shot and resumes remaining ready Shots", async () => {
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  for (const shotId of ["shot_001", "shot_002", "shot_003"]) {
    browser.candidateOrdinalsByShot.set(shotId, [1, 2, 3, 4]);
  }
  browser.failureBeforeSubmissionByShot.set(
    "shot_001",
    new BrowserImageGeneratorProblem("browser.page_unavailable", true),
  );
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_candidates_until_lock_interruption",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const interrupted = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(interrupted).toMatchObject({
    status: "failed",
    completedShotCount: 0,
    interaction: null,
    shots: [
      {
        shotId: "shot_001",
        status: "failed",
        attempts: 1,
        problem: { code: "images.page_changed", retryable: true },
      },
      { shotId: "shot_002", status: "not_started", attempts: 0 },
      { shotId: "shot_003", status: "not_started", attempts: 0 },
    ],
  });

  const callsBeforeContinue = browser.generateCalls.length;
  await fixture.engine.execute({
    type: "episode.images.continue",
    commandId: "command_continue_lock_interrupted_candidate_images",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: interrupted.projectRevision,
      expectedPromptManifestRevision: interrupted.promptManifestRevision!,
    },
  });

  await expect(
    fixture.engine.inspect({
      type: "episode.candidate_images",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    status: "ready",
    completedShotCount: 3,
    interaction: null,
    shots: [
      { shotId: "shot_001", status: "ready", attempts: 2 },
      { shotId: "shot_002", status: "ready", attempts: 1 },
      { shotId: "shot_003", status: "ready", attempts: 1 },
    ],
  });
  expect(browser.generateCalls.slice(callsBeforeContinue)).toEqual([
    { shotId: "shot_001", submissionId: null },
    { shotId: "shot_001", submissionId: null },
    {
      shotId: "shot_001",
      submissionId: "submission_fixture_shot_001",
    },
    { shotId: "shot_002", submissionId: null },
    { shotId: "shot_002", submissionId: null },
    {
      shotId: "shot_002",
      submissionId: "submission_fixture_shot_002",
    },
    { shotId: "shot_003", submissionId: null },
    { shotId: "shot_003", submissionId: null },
    {
      shotId: "shot_003",
      submissionId: "submission_fixture_shot_003",
    },
  ]);
});

test("a provider-busy partial result keeps successful candidates and its actionable reason after reopen", async () => {
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  browser.candidateOrdinalsByShot.set("shot_001", [1, 2, 3]);
  browser.incompleteReasonByShot.set("shot_001", "provider_busy");
  browser.candidateOrdinalsByShot.set("shot_002", [1, 2, 3, 4]);
  browser.candidateOrdinalsByShot.set("shot_003", [1, 2, 3, 4]);
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_preserve_provider_busy_partial",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });

  const partial = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(() =>
    assertValidEpisodeCandidateImagesSnapshot(partial, fixture.episodeId),
  ).not.toThrow();
  expect(partial.completedShotCount).toBe(3);
  expect(partial.shots.filter(({ status }) => status === "failed")).toEqual([]);
  expect(partial.shots[0]).toMatchObject({
    status: "partial",
    candidates: [{ ordinal: 1 }, { ordinal: 2 }, { ordinal: 3 }],
    failedOrdinals: [4],
    selection: { ordinal: 1, mode: "default" },
    problem: { code: "images.provider_busy", retryable: true },
  });

  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_provider_busy_partial",
  });
  const reopened = createProductionEngine({
    agentRunner: fixture.agentRunner,
    browserImageGenerator: browser,
  });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_provider_busy_partial",
    input: { packagePath: fixture.packagePath },
  });
  const restored = await reopened.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(restored.shots[0]).toMatchObject({
    status: "partial",
    candidates: [{ ordinal: 1 }, { ordinal: 2 }, { ordinal: 3 }],
    failedOrdinals: [4],
    selection: { ordinal: 1, mode: "default" },
    problem: { code: "images.provider_busy", retryable: true },
  });
});

test("an all-provider-busy result reports its fixed actionable cause", async () => {
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failureBeforeSubmissionByShot.set(
    "shot_001",
    new BrowserImageGeneratorProblem("browser.provider_busy", true, {
      recoveryStage: "candidate_collection",
    }),
  );
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_report_provider_busy_failure",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const failed = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(failed.shots[0]).toMatchObject({
    status: "failed",
    candidates: [],
    problem: { code: "images.provider_busy", retryable: true },
  });
});

test("an invalid provider result reports result collection rather than a changed page", async () => {
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failureBeforeSubmissionByShot.set(
    "shot_001",
    new BrowserImageGeneratorProblem("browser.result_invalid", false, {
      recoveryStage: "candidate_collection",
    }),
  );
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_report_invalid_provider_result",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const failed = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(failed.shots[0]).toMatchObject({
    status: "failed",
    candidates: [],
    problem: { code: "images.result_incomplete", retryable: false },
  });
});

test("completed WebP candidates are published byte-for-byte and default-selected without resubmission", async () => {
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  browser.candidateMediaType = "image/webp";
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_publish_webp_candidate_images",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });

  const snapshot = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  const firstShot = snapshot.shots[0]!;
  const firstCandidate = firstShot.candidates[0]!;
  expect(firstShot).toMatchObject({
    shotId: "shot_001",
    status: "partial",
    selection: { ordinal: 1, mode: "default" },
  });
  expect(firstCandidate).toMatchObject({
    ordinal: 1,
    mediaType: "image/webp",
    sha256: createHash("sha256").update(candidateFixtureWebp).digest("hex"),
  });
  const persistedBytes = await readFile(
    join(
      fixture.packagePath,
      "episodes",
      fixture.episodeId,
      "images",
      firstShot.shotId,
      `candidate_01.${firstCandidate.sha256}.webp`,
    ),
  );
  expect(persistedBytes).toEqual(candidateFixtureWebp);
  expect(
    browser.generateCalls.filter(
      ({ shotId, submissionId }) =>
        shotId === firstShot.shotId && submissionId === null,
    ),
  ).toHaveLength(2);
  expect(
    browser.generateCalls.filter(
      ({ shotId, submissionId }) =>
        shotId === firstShot.shotId && submissionId !== null,
    ),
  ).toHaveLength(1);
});

test("stopping Candidate Image generation preserves published candidates and continues the submitted Shot without resubmission", async () => {
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  browser.blockSubmittedShotId = "shot_002";
  browser.candidateOrdinalsByShot.set("shot_001", [1, 2, 3, 4]);
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  const generation = fixture.engine.execute({
    type: "production.run",
    commandId: "command_start_cancellable_candidate_images",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  await browser.waitForSubmittedBlock();
  const beforeStop = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(beforeStop.shots[0]!.selection).toMatchObject({
    ordinal: 1,
    mode: "default",
  });
  const firstShot = beforeStop.shots[0]!;
  const manualCandidate = firstShot.candidates.find(
    ({ ordinal }) => ordinal === 4,
  )!;
  await fixture.engine.execute({
    type: "episode.images.selection.set",
    commandId: "command_select_before_stopping_candidate_images",
    input: {
      episodeId: fixture.episodeId,
      shotId: firstShot.shotId,
      generationInputSha256: firstShot.generationInputSha256,
      candidateId: manualCandidate.id,
      candidateOrdinal: manualCandidate.ordinal,
      candidateArtifactSha256: manualCandidate.sha256,
      expectedProjectRevision: beforeStop.projectRevision,
      expectedCandidateManifestRevision: beforeStop.candidateManifestRevision!,
      expectedSelectionManifestRevision: beforeStop.selectionManifestRevision!,
    },
  });
  const cancelResult = await fixture.engine
    .execute({
      type: "production.cancel",
      commandId: "command_stop_candidate_images",
      input: {
        target: { kind: "candidate_images", episodeId: fixture.episodeId },
      },
    } as never)
    .then(
      () => "accepted" as const,
      (error: unknown) => error,
    );
  await generation;

  expect(cancelResult).toBe("accepted");
  const stopped = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(stopped.shots[0]).toMatchObject({
    status: "ready",
    selection: {
      candidateId: manualCandidate.id,
      ordinal: 4,
      mode: "manual",
    },
  });
  expect(stopped.shots[1]).toMatchObject({
    status: "failed",
    canContinueSubmittedTask: true,
    problem: { code: "images.interrupted", retryable: true },
  });
  expect(
    browser.generateCalls.some(({ shotId }) => shotId === "shot_003"),
  ).toBe(false);

  const callsBeforeResume = browser.generateCalls.length;
  await fixture.engine.execute({
    type: "episode.images.continue",
    commandId: "command_continue_stopped_candidate_image",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: stopped.projectRevision,
      expectedPromptManifestRevision: stopped.promptManifestRevision!,
    },
  });
  expect(browser.generateCalls.slice(callsBeforeResume)).toEqual([
    {
      shotId: "shot_002",
      submissionId: "submission_fixture_shot_002",
    },
    { shotId: "shot_003", submissionId: null },
    { shotId: "shot_003", submissionId: null },
    {
      shotId: "shot_003",
      submissionId: "submission_fixture_shot_003",
    },
  ]);
  const resumed = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(resumed.shots).toMatchObject([
    { shotId: "shot_001", status: "ready" },
    { shotId: "shot_002", status: "partial" },
    { shotId: "shot_003", status: "partial", attempts: 1 },
  ]);
});

test("a stopped Candidate Image workflow can switch models and start a fresh generation lineage", async () => {
  const projectStore = new ProjectStore();
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  browser.blockSubmittedShotId = "shot_002";
  browser.candidateOrdinalsByShot.set("shot_001", [1, 2, 3, 4]);
  const fixture = await createStoryboardFixture({
    projectStore,
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const generation = fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_before_model_switch",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  await browser.waitForSubmittedBlock();
  await fixture.engine.execute({
    type: "production.cancel",
    commandId: "command_stop_before_model_switch",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
    },
  } as never);
  await generation;
  const stopped = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(stopped.candidateManifestRevision).not.toBeNull();
  expect(stopped.shots[1]).toMatchObject({
    shotId: "shot_002",
    status: "failed",
    canContinueSubmittedTask: true,
    problem: { code: "images.interrupted" },
  });
  const beforeSwitchDag =
    await projectStore.inspectEpisodeImageGenerationDagState(fixture.episodeId);
  const stoppedShot = beforeSwitchDag.shots.find(
    ({ shotId }) => shotId === "shot_002",
  )!;
  expect(stoppedShot.node.checkpoint).toMatchObject({
    browser: {
      phase: "submitted",
      submissionId: "submission_fixture_shot_002",
    },
  });

  await fixture.engine.execute({
    type: "project.image_generation.model.update",
    commandId: "command_switch_model_after_generation_stopped",
    input: {
      expectedProjectRevision: stopped.projectRevision,
      model: "jimeng-4.0",
    },
  });

  await expect(
    fixture.engine.inspect({
      type: "episode.candidate_images",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    projectImageModel: "jimeng-4.0",
    promptManifestRevision: null,
    candidateManifestRevision: null,
    selectionManifestRevision: null,
    status: "not_started",
    totalShotCount: 0,
    completedShotCount: 0,
    shots: [],
  });

  const durableDag = JSON.parse(
    await readFile(join(fixture.packagePath, "dag/state.json"), "utf8"),
  ) as {
    nodes: Array<{
      type: string;
      scope: { episodeId?: string; shotId?: string };
      status: string;
      inputHashes: Record<string, string>;
      outputs: unknown[];
      checkpoint?: unknown;
    }>;
  };
  const retiredLedger = JSON.parse(
    await readFile(
      join(fixture.packagePath, "dag/retired-image-submissions.json"),
      "utf8",
    ),
  ) as {
    schemaVersion: number;
    entries: Array<{
      nodeId: string;
      inputHashes: Record<string, string>;
      checkpoint: unknown;
      reason: string;
    }>;
  };
  const switchedShot = durableDag.nodes.find(
    ({ type, scope }) =>
      type === "images.generate" &&
      scope.episodeId === fixture.episodeId &&
      scope.shotId === "shot_002",
  );
  expect(switchedShot).toMatchObject({
    status: "stale",
    inputHashes: {},
    outputs: [],
  });
  expect(switchedShot).not.toHaveProperty("checkpoint");
  expect(durableDag).not.toHaveProperty("retiredImageGenerationCheckpoints");
  expect(retiredLedger.schemaVersion).toBe(1);
  expect(retiredLedger.entries).toContainEqual({
    id: expect.stringMatching(/^retired_image_submission_[a-f0-9]{32}$/u),
    nodeId: stoppedShot.node.id,
    sourceId: fixture.sourceId,
    episodeId: fixture.episodeId,
    shotId: "shot_002",
    retiredAt: expect.any(String),
    reason: "checkpoint_replaced",
    inputHashes: stoppedShot.node.inputHashes,
    checkpoint: stoppedShot.node.checkpoint,
  });

  const switchedStoryboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "episode.prompts.compile",
    commandId: "command_compile_new_model_after_generation_stopped",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: switchedStoryboard.projectRevision,
    },
  });
  const freshStoryboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const requestsBeforeFreshGeneration = browser.requests.length;
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_new_model_after_stop",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: freshStoryboard.projectRevision,
      expectedPromptManifestRevision: freshStoryboard.promptManifestRevision!,
    },
  });
  expect(
    browser.requests
      .slice(requestsBeforeFreshGeneration)
      .every(
        ({ model, negativePrompt }) =>
          model === "jimeng-4.0" && negativePrompt === "",
      ),
  ).toBe(true);
});

test("a stale Prompt configuration exposes recompilation without discarding an unmaterialized submitted image", async () => {
  const projectStore = new ProjectStore();
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  browser.blockSubmittedShotId = "shot_001";
  const fixture = await createStoryboardFixture({
    projectStore,
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const generation = fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_before_prompt_configuration_change",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  await browser.waitForSubmittedBlock();
  await fixture.engine.execute({
    type: "production.cancel",
    commandId: "command_stop_before_prompt_configuration_change",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
    },
  } as never);
  await generation;
  const profiles = await fixture.engine.inspect({ type: "agent.profiles" });
  const promptWriter = profiles.profiles.find(
    ({ id }) => id === "agent_profile_prompt_writer",
  );
  if (promptWriter === undefined) {
    throw new Error("Expected the default Prompt Writer Agent Profile.");
  }
  await fixture.engine.execute({
    type: "agent.profile.update",
    commandId: "command_invalidate_submitted_image_prompt_configuration",
    input: {
      expectedRevision: profiles.revision,
      profile: {
        ...promptWriter,
        label: "提示词生成（无状态画面）",
      },
    },
  });

  await expect(
    fixture.engine.inspect({
      type: "episode.candidate_images",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    promptManifestRevision: null,
    candidateManifestRevision: null,
    status: "not_started",
    totalShotCount: 0,
    shots: [],
  });
  const dag = await projectStore.inspectEpisodeImageGenerationDagState(
    fixture.episodeId,
  );
  expect(dag.shots[0]?.node.checkpoint).toBeUndefined();
  const retiredLedger = JSON.parse(
    await readFile(
      join(fixture.packagePath, "dag/retired-image-submissions.json"),
      "utf8",
    ),
  ) as {
    entries: Array<{ checkpoint: { browser?: Record<string, unknown> } }>;
  };
  expect(retiredLedger.entries).toContainEqual(
    expect.objectContaining({
      checkpoint: expect.objectContaining({
        browser: expect.objectContaining({
          phase: "submitted",
          submissionId: "submission_fixture_shot_001",
        }),
      }),
    }),
  );
});

test("a deferred historical image-style migration exposes recompilation while its submitted image remains durable", async () => {
  const projectStore = new ProjectStore();
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  browser.blockSubmittedShotId = "shot_001";
  const fixture = await createStoryboardFixture({
    projectStore,
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const generation = fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_before_deferred_prompt_migration",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  await browser.waitForSubmittedBlock();
  await fixture.engine.execute({
    type: "production.cancel",
    commandId: "command_stop_before_deferred_prompt_migration",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
    },
  } as never);
  await generation;
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_deferred_prompt_migration",
  });
  await writeFile(
    join(fixture.packagePath, "config/image-generation.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        stylePrefix: "二次元仙侠世界（迁移后）",
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  const reopenedStore = new ProjectStore();
  await reopenedStore.open(fixture.packagePath, undefined, undefined, true);
  try {
    const promptDag = await reopenedStore.inspectEpisodeStoryboardDagState(
      fixture.episodeId,
    );
    expect(promptDag.promptCompilation?.status).toBe("succeeded");
    await expect(
      new CandidateImageCoordinator(reopenedStore, undefined).inspect(
        fixture.episodeId,
      ),
    ).resolves.toMatchObject({
      promptManifestRevision: null,
      candidateManifestRevision: null,
      status: "not_started",
      shots: [],
    });
    const imageDag = await reopenedStore.inspectEpisodeImageGenerationDagState(
      fixture.episodeId,
    );
    expect(imageDag.shots[0]?.node.checkpoint).toMatchObject({
      browser: {
        phase: "submitted",
        submissionId: "submission_fixture_shot_001",
      },
    });
  } finally {
    await reopenedStore.close();
  }
});

test("Candidate selection defaults to ordinal one and a manual choice changes only P130", async () => {
  const candidateImageStorageWork: CandidateImageStorageWorkObservation[] = [];
  const projectStore = new ProjectStore({
    onCandidateImageStorageWork(observation) {
      candidateImageStorageWork.push({ ...observation });
    },
  });
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  for (const shotId of ["shot_001", "shot_002", "shot_003"]) {
    browser.candidateOrdinalsByShot.set(shotId, [4, 2, 1, 3]);
  }
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
    projectStore,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_candidates_for_selection",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  candidateImageStorageWork.length = 0;
  const defaults = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(candidateImageStorageWork).toEqual([]);
  expect(defaults.selectionManifestRevision).toBe(3);
  expect(defaults.shots.map(({ selection }) => selection)).toEqual([
    {
      candidateId: "candidate_001_01",
      ordinal: 1,
      sha256: expect.any(String),
      mode: "default",
    },
    {
      candidateId: "candidate_002_01",
      ordinal: 1,
      sha256: expect.any(String),
      mode: "default",
    },
    {
      candidateId: "candidate_003_01",
      ordinal: 1,
      sha256: expect.any(String),
      mode: "default",
    },
  ]);
  const previewAuthority = await fixture.engine.inspect({
    type: "episode.candidate_image_media",
    input: {
      episodeId: fixture.episodeId,
      shotId: defaults.shots[0]!.shotId,
      candidateId: defaults.shots[0]!.candidates[0]!.id,
    },
  });
  expect(previewAuthority).toMatchObject({
    episodeId: fixture.episodeId,
    shotId: defaults.shots[0]!.shotId,
    candidateId: defaults.shots[0]!.candidates[0]!.id,
    projectRevision: defaults.projectRevision,
    candidateManifestRevision: defaults.candidateManifestRevision,
    sha256: defaults.shots[0]!.candidates[0]!.sha256,
    mediaType: defaults.shots[0]!.candidates[0]!.mediaType,
    bytes: defaults.shots[0]!.candidates[0]!.bytes,
  });
  expect(previewAuthority.relativePath).toMatch(
    /^episodes\/episode_[a-z0-9_-]+\/images\/shot_[a-z0-9_-]+\/candidate_[a-z0-9_-]+\.[a-f0-9]{64}\.(?:png|jpg)$/u,
  );
  const beforeDag = JSON.parse(
    await readFile(join(fixture.packagePath, "dag/state.json"), "utf8"),
  ) as { nodes: Array<Record<string, unknown>> };
  const target = defaults.shots[0]!;
  const alternate = target.candidates.find(({ ordinal }) => ordinal === 4)!;

  await fixture.engine.execute({
    type: "episode.images.selection.set",
    commandId: "command_select_candidate_four",
    input: {
      episodeId: fixture.episodeId,
      shotId: target.shotId,
      generationInputSha256: target.generationInputSha256,
      candidateId: alternate.id,
      candidateOrdinal: alternate.ordinal,
      candidateArtifactSha256: alternate.sha256,
      expectedProjectRevision: defaults.projectRevision,
      expectedCandidateManifestRevision: defaults.candidateManifestRevision!,
      expectedSelectionManifestRevision: defaults.selectionManifestRevision!,
    },
  });
  const selected = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(selected.shots[0]!.selection).toEqual({
    candidateId: alternate.id,
    ordinal: 4,
    sha256: alternate.sha256,
    mode: "manual",
  });
  expect(
    selected.shots.slice(1).map(({ selection }) => selection?.ordinal),
  ).toEqual([1, 1]);

  const afterDag = JSON.parse(
    await readFile(join(fixture.packagePath, "dag/state.json"), "utf8"),
  ) as { nodes: Array<Record<string, unknown>> };
  for (const type of ["prompts.compile", "images.generate"]) {
    expect(afterDag.nodes.filter((node) => node.type === type)).toEqual(
      beforeDag.nodes.filter((node) => node.type === type),
    );
  }
  const beforeSelections = beforeDag.nodes.filter(
    (node) => node.type === "images.select_default",
  );
  const afterSelections = afterDag.nodes.filter(
    (node) => node.type === "images.select_default",
  );
  expect(afterSelections[0]).not.toEqual(beforeSelections[0]);
  expect(afterSelections.slice(1)).toEqual(beforeSelections.slice(1));
});

test("reopening restores completed Character, Storyboard, Prompt, and Candidate Images from durable lineage without another provider request", async () => {
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  for (const shotId of ["shot_001", "shot_002", "shot_003"]) {
    browser.candidateOrdinalsByShot.set(shotId, [1, 2, 3, 4]);
  }
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_candidates_before_lineage_recovery",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const completed = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  const requestsBeforeReopen = browser.requests.length;
  expect(completed.shots).toHaveLength(3);
  expect(completed.shots.every(({ attempts }) => attempts === 1)).toBe(true);

  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_lineage_recovery",
  });
  const dagPath = join(fixture.packagePath, "dag/state.json");
  const dag = JSON.parse(await readFile(dagPath, "utf8")) as {
    revision: number;
    updatedAt: string;
    nodes: Array<Record<string, unknown>>;
    pendingInteractions: Array<{ nodeId: string }>;
  };
  const staleNodeIds = new Set<string>();
  for (const node of dag.nodes) {
    if (
      ![
        "characters.extract",
        "storyboard.generate",
        "storyboard.review",
        "prompts.compile",
        "images.generate",
        "images.select_default",
      ].includes(String(node.type))
    ) {
      continue;
    }
    staleNodeIds.add(String(node.id));
    node.status = "stale";
    node.inputHashes = {};
    node.outputs = [];
    delete node.cacheKey;
    delete node.startedAt;
    delete node.finishedAt;
    delete node.checkpoint;
    delete node.problem;
  }
  dag.revision += 1;
  dag.updatedAt = new Date().toISOString();
  dag.pendingInteractions = dag.pendingInteractions.filter(
    ({ nodeId }) => !staleNodeIds.has(nodeId),
  );
  await writeFile(dagPath, `${JSON.stringify(dag, null, 2)}\n`, "utf8");

  const reopened = createProductionEngine({
    agentRunner: fixture.agentRunner,
    browserImageGenerator: browser,
  });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_for_lineage_recovery",
    input: { packagePath: fixture.packagePath },
  });
  const restored = await reopened.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(browser.requests).toHaveLength(requestsBeforeReopen);
  expect(restored.shots).toHaveLength(3);
  expect(restored.shots).toEqual(
    completed.shots.map((shot) => ({
      ...shot,
      problem: null,
    })),
  );
  const restoredDag = JSON.parse(await readFile(dagPath, "utf8")) as {
    nodes: Array<{
      type: string;
      scope: { sourceId?: string; episodeId?: string };
      status: string;
      attempts: number;
      inputHashes: Record<string, string>;
      outputs: unknown[];
    }>;
  };
  const restoredAuthorityNodes = restoredDag.nodes.filter(
    ({ type, scope }) =>
      type === "characters.extract" ||
      (["storyboard.generate", "storyboard.review", "prompts.compile"].includes(
        type,
      ) && scope.episodeId === fixture.episodeId),
  );
  expect(restoredAuthorityNodes).toHaveLength(4);
  expect(
    restoredAuthorityNodes.map(({ type, status, inputHashes }) => ({
      type,
      status,
      hasInputs: Object.keys(inputHashes).length > 0,
    })),
  ).toEqual([
    { type: "characters.extract", status: "succeeded", hasInputs: true },
    { type: "storyboard.generate", status: "succeeded", hasInputs: true },
    { type: "storyboard.review", status: "succeeded", hasInputs: true },
    { type: "prompts.compile", status: "succeeded", hasInputs: true },
  ]);
  const generationNodes = restoredDag.nodes.filter(
    ({ type, scope }) =>
      type === "images.generate" && scope.episodeId === fixture.episodeId,
  );
  expect(generationNodes).toHaveLength(3);
  expect(
    generationNodes.map(({ status, attempts, inputHashes, outputs }) => ({
      status,
      attempts,
      generationInputSha256: inputHashes.generation_input_sha256,
      outputCount: outputs.length,
    })),
  ).toEqual(
    completed.shots.map((shot) => ({
      status: "succeeded",
      attempts: 1,
      generationInputSha256: shot.generationInputSha256,
      outputCount: shot.candidates.length,
    })),
  );
});

test("final rendering and Delivery Bundle export cross the real Project package and survive reopen without upstream work", async () => {
  let secretScanFailure:
    "delivery.secret_detected" | "delivery.secret_scan_failed" | null = null;
  let lastSecretScanFiles: readonly DeliverySecretScanFileDescriptor[] = [];
  const deliverySecretScanner = {
    async scan(files: readonly DeliverySecretScanFileDescriptor[]) {
      lastSecretScanFiles = files;
      if (secretScanFailure !== null) {
        throw new DeliverySecretScanProblem(
          secretScanFailure,
          secretScanFailure === "delivery.secret_scan_failed",
        );
      }
    },
  };
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  for (const shotId of ["shot_001", "shot_002", "shot_003"]) {
    browser.candidateOrdinalsByShot.set(shotId, [1, 2, 3, 4]);
  }
  const renderAdapter = new PackageFixtureRenderAdapter();
  const fixture = await createStoryboardFixture({
    projectStore: new ProjectStore(
      {},
      undefined,
      deliverySecretScanner,
      renderAdapter,
    ),
    browserImageGenerator: browser,
    renderAdapter,
    narrationOnly: true,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_candidates_for_real_render",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const candidates = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(candidates).toMatchObject({
    status: "ready",
    completedShotCount: 3,
    selectionManifestRevision: 3,
  });

  await fixture.engine.execute({
    type: "episode.render.start",
    commandId: "command_render_real_project_preview",
    input: {
      episodeId: fixture.episodeId,
      target: "preview",
      expectedProjectRevision: candidates.projectRevision,
      expectedTimelineRevision: storyboard.timelineRevision,
      expectedCandidateManifestRevision: candidates.candidateManifestRevision!,
      expectedSelectionManifestRevision: candidates.selectionManifestRevision!,
    },
  });
  await vi.waitFor(async () => {
    const snapshot = await fixture.engine.inspect({
      type: "episode.render",
      input: { episodeId: fixture.episodeId },
    });
    expect(snapshot).toMatchObject({
      status: "ready",
      runId: null,
      preview: { kind: "preview", frameCount: 300 },
      problem: null,
    });
  });
  expect(renderAdapter.renderCalls).toBe(1);
  const dag = JSON.parse(
    await readFile(join(fixture.packagePath, "dag/state.json"), "utf8"),
  ) as { nodes: Array<Record<string, unknown>> };
  expect(
    dag.nodes.find(
      (node) =>
        node.type === "video.render" &&
        (node.scope as Record<string, unknown> | undefined)?.episodeId ===
          fixture.episodeId,
    ),
  ).toMatchObject({
    status: "ready",
    outputs: expect.arrayContaining([
      expect.objectContaining({ name: "preview_mp4" }),
      expect.objectContaining({ name: "render_manifest" }),
    ]),
  });

  await fixture.engine.execute({
    type: "episode.render.start",
    commandId: "command_render_real_project_final",
    input: {
      episodeId: fixture.episodeId,
      target: "final",
      expectedProjectRevision: candidates.projectRevision,
      expectedTimelineRevision: storyboard.timelineRevision,
      expectedCandidateManifestRevision: candidates.candidateManifestRevision!,
      expectedSelectionManifestRevision: candidates.selectionManifestRevision!,
    },
  });
  await vi.waitFor(async () => {
    await expect(
      fixture.engine.inspect({
        type: "episode.render",
        input: { episodeId: fixture.episodeId },
      }),
    ).resolves.toMatchObject({
      status: "complete",
      final: { kind: "final", frameCount: 300 },
      problem: null,
    });
  });
  const finalMedia = await fixture.engine.inspect({
    type: "episode.render_media",
    input: { episodeId: fixture.episodeId, kind: "final" },
  });
  await expect(
    fixture.engine.execute({
      type: "episode.delivery.export",
      commandId: "command_reject_previous_same_timeline_final",
      input: {
        episodeId: fixture.episodeId,
        expectedProjectRevision: candidates.projectRevision,
        expectedTimelineRevision: storyboard.timelineRevision,
        expectedRenderManifestRevision: finalMedia.renderManifestRevision,
        expectedFinalVideoSha256: "c".repeat(64),
      },
    }),
  ).rejects.toMatchObject({
    code: "delivery.authority_changed",
    retryable: true,
  });
  await expect(
    fixture.engine.inspect({
      type: "episode.delivery",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({ status: "ready", bundleId: null });
  await fixture.engine.execute({
    type: "episode.delivery.export",
    commandId: "command_export_real_project_delivery",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: candidates.projectRevision,
      expectedTimelineRevision: storyboard.timelineRevision,
      expectedRenderManifestRevision: finalMedia.renderManifestRevision,
      expectedFinalVideoSha256: finalMedia.sha256,
    },
  });
  const delivery = await fixture.engine.inspect({
    type: "episode.delivery",
    input: { episodeId: fixture.episodeId },
  });
  expect(delivery).toMatchObject({
    status: "complete",
    episodeId: fixture.episodeId,
    verification: {
      schemasValid: true,
      filesPresent: true,
      videoPlayable: true,
      videoPropertiesMatch: true,
      secretsScanPassed: true,
    },
  });
  expect(renderAdapter.verifyCalls).toBeGreaterThan(0);
  expect(lastSecretScanFiles).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        relativePath: `delivery/${delivery.bundleName}/delivery-manifest.json`,
      }),
      expect.objectContaining({
        relativePath: `delivery/${delivery.bundleName}/audit/production.jsonl`,
      }),
      expect.objectContaining({
        relativePath: `delivery/${delivery.bundleName}/video/final.mp4`,
      }),
    ]),
  );
  const deliveryEntries = await readdir(join(fixture.packagePath, "delivery"));
  expect(deliveryEntries).toEqual([delivery.bundleName]);
  const deliveryManifestPath = join(
    fixture.packagePath,
    "delivery",
    delivery.bundleName!,
    "delivery-manifest.json",
  );
  const serializedDeliveryManifest = await readFile(
    deliveryManifestPath,
    "utf8",
  );
  const deliveryManifest = JSON.parse(serializedDeliveryManifest) as {
    files: Array<{
      role: string;
      relativePath: string;
      sha256: string;
      mediaType: string;
      bytes: number;
    }>;
  };
  const roles = new Set(deliveryManifest.files.map(({ role }) => role));
  expect([...roles]).toEqual(
    expect.arrayContaining([
      "final_video",
      "narration_master",
      "narration_audio",
      "beat_map",
      "srt",
      "base_timeline",
      "final_timeline",
      "storyboard",
      "prompt_manifest",
      "candidate_manifest",
      "candidate_image",
      "selection_manifest",
      "render_manifest",
      "agent_run",
      "agent_event",
      "production_log",
      "delivery_checklist",
    ]),
  );
  expect(roles).not.toContain("bgm_track");
  expect(roles).not.toContain("bgm_mix");
  await writeFile(
    join(fixture.packagePath, "delivery", delivery.bundleName!, ".DS_Store"),
    Buffer.from("00000001427564310000100000000800", "hex"),
  );
  await writeFile(
    join(
      fixture.packagePath,
      "delivery",
      delivery.bundleName!,
      "images",
      ".DS_Store",
    ),
    Buffer.from("00000001427564310000100000000800", "hex"),
  );
  const upstreamBeforeReopen = {
    browserCalls: browser.generateCalls.length,
    renderCalls: renderAdapter.renderCalls,
    storyboardRuns: fixture.agentRunner.storyboardRunCount,
    promptRuns: fixture.agentRunner.promptCompilationRunCount,
  };

  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_real_render_project",
  });
  const scannerlessEngine = createProductionEngine({
    agentRunner: fixture.agentRunner,
    browserImageGenerator: browser,
    renderAdapter,
  });
  engines.push(scannerlessEngine);
  await scannerlessEngine.execute({
    type: "project.open",
    commandId: "command_open_delivery_without_secret_scanner",
    input: { packagePath: fixture.packagePath },
  });
  await expect(
    scannerlessEngine.inspect({
      type: "episode.delivery",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    problem: { code: "delivery.secret_scan_failed", retryable: true },
  });
  const scannerlessRender = await scannerlessEngine.inspect({
    type: "episode.render",
    input: { episodeId: fixture.episodeId },
  });
  const publishedBundlePath = join(
    fixture.packagePath,
    "delivery",
    delivery.bundleName!,
  );
  const heldBundlePath = join(
    fixture.packagePath,
    "delivery",
    `.held-${delivery.bundleId}`,
  );
  await rename(publishedBundlePath, heldBundlePath);
  await expect(
    scannerlessEngine.execute({
      type: "episode.delivery.export",
      commandId: "command_reject_delivery_without_secret_scanner",
      input: {
        episodeId: fixture.episodeId,
        expectedProjectRevision: scannerlessRender.projectRevision,
        expectedTimelineRevision: scannerlessRender.timelineRevision,
        expectedRenderManifestRevision: finalMedia.renderManifestRevision,
        expectedFinalVideoSha256: finalMedia.sha256,
      },
    }),
  ).rejects.toMatchObject({
    code: "delivery.secret_scan_failed",
    retryable: true,
  });
  expect(await readdir(join(fixture.packagePath, "delivery"))).toEqual([
    `.held-${delivery.bundleId}`,
  ]);
  await scannerlessEngine.execute({
    type: "project.close",
    commandId: "command_close_delivery_without_secret_scanner",
  });
  await rename(heldBundlePath, publishedBundlePath);
  const productionLogPath = join(fixture.packagePath, "logs/production.jsonl");
  const interruptedProductionEvents = (
    await readFile(productionLogPath, "utf8")
  )
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const deliveryCompletedIndex = interruptedProductionEvents.findIndex(
    (event) =>
      event.type === "episode.delivery.completed" &&
      event.episodeId === fixture.episodeId,
  );
  expect(deliveryCompletedIndex).toBeGreaterThan(0);
  const deliveryStartedEvent = interruptedProductionEvents
    .slice(0, deliveryCompletedIndex)
    .reverse()
    .find(
      (event) =>
        event.type === "episode.delivery.started" &&
        event.episodeId === fixture.episodeId,
    )!;
  const deliveryOperationId =
    "operation_1013bed45b9ea2f91ad391a6e052a1f7fe78390cc85d1e01e8fa0ab8f37f508b";
  expect(deliveryStartedEvent.operationId).toBe(deliveryOperationId);
  const interruptedTerminalEvent: Record<string, unknown> = {
    ...interruptedProductionEvents[deliveryCompletedIndex]!,
    type: "episode.delivery.failed",
  };
  delete interruptedTerminalEvent.deliveryId;
  await writeFile(
    productionLogPath,
    `${[
      ...interruptedProductionEvents.slice(0, deliveryCompletedIndex),
      interruptedTerminalEvent,
    ]
      .map((event) => JSON.stringify(event))
      .join("\n")}\n`,
    "utf8",
  );
  const interruptedDeliveryDag = JSON.parse(
    await readFile(join(fixture.packagePath, "dag/state.json"), "utf8"),
  ) as { nodes: Array<Record<string, unknown>> };
  const interruptedDeliveryNode = interruptedDeliveryDag.nodes.find(
    (node) => node.type === "delivery.package",
  )!;
  Object.assign(interruptedDeliveryNode, {
    status: "ready",
    inputHashes: {},
    outputs: [],
    attempts: 0,
  });
  for (const field of [
    "cacheKey",
    "startedAt",
    "finishedAt",
    "checkpoint",
    "problem",
  ]) {
    delete interruptedDeliveryNode[field];
  }
  await writeFile(
    join(fixture.packagePath, "dag/state.json"),
    `${JSON.stringify(interruptedDeliveryDag, null, 2)}\n`,
    "utf8",
  );
  let reopened = createProductionEngine({
    projectStore: new ProjectStore(
      {},
      undefined,
      deliverySecretScanner,
      renderAdapter,
    ),
    agentRunner: fixture.agentRunner,
    browserImageGenerator: browser,
    renderAdapter,
  });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_real_render_project",
    input: { packagePath: fixture.packagePath },
  });
  await expect(
    reopened.inspect({
      type: "episode.render",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    status: "complete",
    preview: { kind: "preview", frameCount: 300 },
    final: { kind: "final", frameCount: 300 },
  });
  const concurrentDeliveryInspections = await Promise.all([
    reopened.inspect({
      type: "episode.delivery",
      input: { episodeId: fixture.episodeId },
    }),
    reopened.inspect({
      type: "episode.delivery",
      input: { episodeId: fixture.episodeId },
    }),
  ]);
  expect(concurrentDeliveryInspections).toEqual([
    expect.objectContaining({
      status: "complete",
      bundleId: delivery.bundleId,
      bundleName: delivery.bundleName,
    }),
    expect.objectContaining({
      status: "complete",
      bundleId: delivery.bundleId,
      bundleName: delivery.bundleName,
    }),
  ]);
  expect(concurrentDeliveryInspections[0]).toMatchObject({
    status: "complete",
    bundleId: delivery.bundleId,
    bundleName: delivery.bundleName,
  });
  const recoveredDeliveryDag = JSON.parse(
    await readFile(join(fixture.packagePath, "dag/state.json"), "utf8"),
  ) as { nodes: Array<Record<string, unknown>> };
  expect(
    recoveredDeliveryDag.nodes.find((node) => node.type === "delivery.package"),
  ).toMatchObject({
    status: "succeeded",
    outputs: expect.arrayContaining([
      expect.objectContaining({ name: "delivery_bundle" }),
      expect.objectContaining({ name: "delivery_manifest" }),
    ]),
  });
  const recoveredProductionEvents = (await readFile(productionLogPath, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(
    recoveredProductionEvents.filter(
      (event) =>
        event.type === "episode.delivery.recovered" &&
        event.episodeId === fixture.episodeId &&
        event.deliveryId === delivery.bundleId &&
        event.operationId === deliveryOperationId,
    ),
  ).toHaveLength(1);
  expect(
    recoveredProductionEvents.filter(
      (event) =>
        event.type === "episode.delivery.failed" &&
        event.episodeId === fixture.episodeId &&
        event.operationId === deliveryOperationId,
    ),
  ).toHaveLength(1);
  await reopened.inspect({
    type: "episode.delivery",
    input: { episodeId: fixture.episodeId },
  });
  const repeatedRecoveryEvents = (await readFile(productionLogPath, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(
    repeatedRecoveryEvents.filter(
      (event) =>
        event.type === "episode.delivery.recovered" &&
        event.episodeId === fixture.episodeId &&
        event.deliveryId === delivery.bundleId &&
        event.operationId === deliveryOperationId,
    ),
  ).toHaveLength(1);

  await reopened.execute({
    type: "project.close",
    commandId: "command_close_before_legacy_delivery_recovery",
  });
  const beforeLegacyRecovery = (await readFile(productionLogPath, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const legacyProductionEventsWithoutPriorTerminal = beforeLegacyRecovery
    .filter(
      (event) =>
        !(
          event.type === "episode.delivery.recovered" &&
          event.episodeId === fixture.episodeId &&
          event.operationId === deliveryOperationId
        ),
    )
    .map((event) => {
      const legacyEvent: Record<string, unknown> = {
        ...event,
      };
      if (
        legacyEvent.episodeId === fixture.episodeId &&
        (legacyEvent.type === "episode.delivery.started" ||
          legacyEvent.type === "episode.delivery.failed") &&
        legacyEvent.operationId === deliveryOperationId
      ) {
        delete legacyEvent.operationId;
      }
      return legacyEvent;
    });
  const legacyStartedIndex =
    legacyProductionEventsWithoutPriorTerminal.findIndex(
      (event) =>
        event.type === "episode.delivery.started" &&
        event.episodeId === fixture.episodeId,
    );
  expect(legacyStartedIndex).toBeGreaterThan(0);
  const priorLegacyCompleted: Record<string, unknown> = {
    ...legacyProductionEventsWithoutPriorTerminal[legacyStartedIndex]!,
    type: "episode.delivery.completed",
    deliveryId: delivery.bundleId,
  };
  const legacyProductionEvents = [
    ...legacyProductionEventsWithoutPriorTerminal.slice(0, legacyStartedIndex),
    priorLegacyCompleted,
    ...legacyProductionEventsWithoutPriorTerminal.slice(legacyStartedIndex),
  ].map((event, index) => ({ ...event, cursor: index + 1 }));
  await writeFile(
    productionLogPath,
    `${legacyProductionEvents.map((event) => JSON.stringify(event)).join("\n")}\n`,
    "utf8",
  );
  reopened = createProductionEngine({
    projectStore: new ProjectStore(
      {},
      undefined,
      deliverySecretScanner,
      renderAdapter,
    ),
    agentRunner: fixture.agentRunner,
    browserImageGenerator: browser,
    renderAdapter,
  });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_legacy_delivery_events",
    input: { packagePath: fixture.packagePath },
  });
  await Promise.all([
    reopened.inspect({
      type: "episode.delivery",
      input: { episodeId: fixture.episodeId },
    }),
    reopened.inspect({
      type: "episode.delivery",
      input: { episodeId: fixture.episodeId },
    }),
  ]);
  const legacyRecoveryOperationId = `operation_${createHash("sha256")
    .update(
      `delivery-recovery\0${fixture.episodeId}\0${delivery.bundleId}`,
      "utf8",
    )
    .digest("hex")}`;
  const afterLegacyRecovery = (await readFile(productionLogPath, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(
    afterLegacyRecovery.filter(
      (event) =>
        event.type === "episode.delivery.recovered" &&
        event.episodeId === fixture.episodeId &&
        event.deliveryId === delivery.bundleId &&
        event.operationId === legacyRecoveryOperationId,
    ),
  ).toHaveLength(1);
  await reopened.execute({
    type: "episode.delivery.export",
    commandId: "command_repeat_real_project_delivery",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: candidates.projectRevision,
      expectedTimelineRevision: storyboard.timelineRevision,
      expectedRenderManifestRevision: finalMedia.renderManifestRevision,
      expectedFinalVideoSha256: finalMedia.sha256,
    },
  });
  expect(await readdir(join(fixture.packagePath, "delivery"))).toEqual([
    delivery.bundleName,
  ]);
  expect({
    browserCalls: browser.generateCalls.length,
    renderCalls: renderAdapter.renderCalls,
    storyboardRuns: fixture.agentRunner.storyboardRunCount,
    promptRuns: fixture.agentRunner.promptCompilationRunCount,
  }).toEqual(upstreamBeforeReopen);

  const validationFailuresBeforeDamage = (
    await readFile(productionLogPath, "utf8")
  )
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((event) => event.type === "episode.delivery.failed").length;
  const removedRepeatedInventoryResults = [];
  for (const role of ["candidate_image", "agent_output"] as const) {
    const tamperedManifest = JSON.parse(serializedDeliveryManifest) as {
      files: typeof deliveryManifest.files;
    };
    const matchingIndexes = tamperedManifest.files.flatMap((file, index) =>
      file.role === role ? [index] : [],
    );
    expect(matchingIndexes.length).toBeGreaterThan(1);
    const [removedFile] = tamperedManifest.files.splice(matchingIndexes[0]!, 1);
    const removedPath = join(
      fixture.packagePath,
      "delivery",
      delivery.bundleName!,
      ...removedFile!.relativePath.split("/"),
    );
    const removedBytes = await readFile(removedPath);
    await writeFile(
      deliveryManifestPath,
      `${JSON.stringify(tamperedManifest, null, 2)}\n`,
      "utf8",
    );
    await rm(removedPath);
    if (role === "agent_output") {
      await rm(dirname(removedPath), { recursive: true });
    }
    removedRepeatedInventoryResults.push(
      await reopened.inspect({
        type: "episode.delivery",
        input: { episodeId: fixture.episodeId },
      }),
    );
    if (role === "agent_output") {
      await mkdir(dirname(removedPath), { recursive: true });
    }
    await writeFile(removedPath, removedBytes);
    await writeFile(deliveryManifestPath, serializedDeliveryManifest, "utf8");
  }
  expect(removedRepeatedInventoryResults).toEqual([
    expect.objectContaining({
      status: "failed",
      problem: { code: "delivery.bundle_invalid", retryable: false },
    }),
    expect.objectContaining({
      status: "failed",
      problem: { code: "delivery.bundle_invalid", retryable: false },
    }),
  ]);
  const damagedBundleDag = JSON.parse(
    await readFile(join(fixture.packagePath, "dag/state.json"), "utf8"),
  ) as { nodes: Array<Record<string, unknown>> };
  expect(
    damagedBundleDag.nodes.find((node) => node.type === "delivery.package"),
  ).toMatchObject({
    status: "failed",
    problem: {
      code: "delivery.bundle_invalid",
      messageKey: "delivery.failed",
      retryable: false,
    },
  });
  const validationFailuresAfterDamage = (
    await readFile(productionLogPath, "utf8")
  )
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((event) => event.type === "episode.delivery.failed").length;
  expect(validationFailuresAfterDamage).toBeGreaterThan(
    validationFailuresBeforeDamage,
  );

  const warninglessManifest = JSON.parse(serializedDeliveryManifest) as Record<
    string,
    unknown
  >;
  warninglessManifest.warnings = [];
  await writeFile(
    deliveryManifestPath,
    `${JSON.stringify(warninglessManifest, null, 2)}\n`,
    "utf8",
  );
  await expect(
    reopened.inspect({
      type: "episode.delivery",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    problem: { code: "delivery.bundle_invalid", retryable: false },
  });
  await writeFile(deliveryManifestPath, serializedDeliveryManifest, "utf8");

  const bundledProductionLogFile = deliveryManifest.files.find(
    ({ role }) => role === "production_log",
  )!;
  const bundledProductionLogPath = join(
    fixture.packagePath,
    "delivery",
    delivery.bundleName!,
    ...bundledProductionLogFile.relativePath.split("/"),
  );
  const originalBundledProductionLog = await readFile(bundledProductionLogPath);
  const secretBearingBundledProductionLog = Buffer.concat([
    originalBundledProductionLog,
    Buffer.from(
      `${JSON.stringify({
        note: ["sk", "fixture-delivery-bundle-1234567890"].join("-"),
      })}\n`,
      "utf8",
    ),
  ]);
  const secretBearingManifest = JSON.parse(serializedDeliveryManifest) as {
    files: typeof deliveryManifest.files;
  };
  const secretBearingProductionLogFile = secretBearingManifest.files.find(
    ({ role }) => role === "production_log",
  )!;
  secretBearingProductionLogFile.bytes =
    secretBearingBundledProductionLog.byteLength;
  secretBearingProductionLogFile.sha256 = createHash("sha256")
    .update(secretBearingBundledProductionLog)
    .digest("hex");
  await writeFile(bundledProductionLogPath, secretBearingBundledProductionLog);
  await writeFile(
    deliveryManifestPath,
    `${JSON.stringify(secretBearingManifest, null, 2)}\n`,
    "utf8",
  );
  const configuredSecretScanFilesBeforeGenericDetection = lastSecretScanFiles;
  await expect(
    reopened.inspect({
      type: "episode.delivery",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    problem: { code: "delivery.secret_detected", retryable: false },
  });
  expect(lastSecretScanFiles).toBe(
    configuredSecretScanFilesBeforeGenericDetection,
  );
  await writeFile(bundledProductionLogPath, originalBundledProductionLog);
  await writeFile(deliveryManifestPath, serializedDeliveryManifest, "utf8");

  const finalMediaPath = join(
    fixture.packagePath,
    ...finalMedia.relativePath.split("/"),
  );
  const finalMediaBytes = await readFile(finalMediaPath);
  await writeFile(finalMediaPath, Buffer.from("corrupt-final-media"));
  await expect(
    reopened.execute({
      type: "episode.delivery.export",
      commandId: "command_reject_corrupt_final_delivery_authority",
      input: {
        episodeId: fixture.episodeId,
        expectedProjectRevision: candidates.projectRevision,
        expectedTimelineRevision: storyboard.timelineRevision,
        expectedRenderManifestRevision: finalMedia.renderManifestRevision,
        expectedFinalVideoSha256: finalMedia.sha256,
      },
    }),
  ).rejects.toMatchObject({
    code: "delivery.authority_invalid",
    retryable: true,
  });
  await expect(
    reopened.inspect({
      type: "episode.delivery",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    problem: { code: "delivery.authority_invalid", retryable: true },
  });
  const corruptFinalDag = JSON.parse(
    await readFile(join(fixture.packagePath, "dag/state.json"), "utf8"),
  ) as { nodes: Array<Record<string, unknown>> };
  expect(
    corruptFinalDag.nodes.find((node) => node.type === "delivery.package"),
  ).toMatchObject({
    status: "failed",
    problem: {
      code: "delivery.authority_invalid",
      messageKey: "delivery.failed",
      retryable: true,
    },
  });
  await writeFile(finalMediaPath, finalMediaBytes);
  await reopened.execute({
    type: "episode.delivery.export",
    commandId: "command_reuse_delivery_after_final_media_restore",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: candidates.projectRevision,
      expectedTimelineRevision: storyboard.timelineRevision,
      expectedRenderManifestRevision: finalMedia.renderManifestRevision,
      expectedFinalVideoSha256: finalMedia.sha256,
    },
  });
  await expect(
    reopened.inspect({
      type: "episode.delivery",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({ status: "complete", bundleId: delivery.bundleId });

  await rm(join(fixture.packagePath, "delivery", delivery.bundleName!), {
    recursive: true,
  });
  const runFilename = (
    await readdir(join(fixture.packagePath, "agents/runs"))
  ).find((filename) => filename.endsWith(".json"))!;
  const runPath = join(fixture.packagePath, "agents/runs", runFilename);
  const secretBearingRun = JSON.parse(
    await readFile(runPath, "utf8"),
  ) as Record<string, unknown>;
  secretBearingRun.model = "configured-delivery-secret-sentinel";
  await writeFile(
    runPath,
    `${JSON.stringify(secretBearingRun, null, 2)}\n`,
    "utf8",
  );
  secretScanFailure = "delivery.secret_detected";

  await expect(
    reopened.execute({
      type: "episode.delivery.export",
      commandId: "command_reject_secret_bearing_delivery",
      input: {
        episodeId: fixture.episodeId,
        expectedProjectRevision: candidates.projectRevision,
        expectedTimelineRevision: storyboard.timelineRevision,
        expectedRenderManifestRevision: finalMedia.renderManifestRevision,
        expectedFinalVideoSha256: finalMedia.sha256,
      },
    }),
  ).rejects.toMatchObject({
    code: "delivery.secret_detected",
    retryable: false,
  });
  await expect(
    reopened.inspect({
      type: "episode.delivery",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    problem: { code: "delivery.secret_detected", retryable: false },
  });
  expect(await readdir(join(fixture.packagePath, "delivery"))).toEqual([]);
  expect(lastSecretScanFiles).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        relativePath: `agents/runs/${runFilename}`,
      }),
      expect.objectContaining({
        relativePath: `episodes/${fixture.episodeId}/renders/final.mp4`,
      }),
    ]),
  );
  const failedDag = JSON.parse(
    await readFile(join(fixture.packagePath, "dag/state.json"), "utf8"),
  ) as { nodes: Array<Record<string, unknown>> };
  expect(
    failedDag.nodes.find(
      (node) =>
        node.type === "delivery.package" &&
        (node.scope as Record<string, unknown> | undefined)?.episodeId ===
          fixture.episodeId,
    ),
  ).toMatchObject({
    status: "failed",
    problem: {
      code: "delivery.secret_detected",
      messageKey: "delivery.failed",
      retryable: false,
    },
  });
  const productionLog = await readFile(productionLogPath, "utf8");
  expect(productionLog).toContain('"type":"episode.delivery.failed"');
  expect(productionLog).not.toContain(secretBearingRun.model as string);

  secretScanFailure = "delivery.secret_scan_failed";
  await expect(
    reopened.execute({
      type: "episode.delivery.export",
      commandId: "command_fail_closed_when_delivery_scanner_unavailable",
      input: {
        episodeId: fixture.episodeId,
        expectedProjectRevision: candidates.projectRevision,
        expectedTimelineRevision: storyboard.timelineRevision,
        expectedRenderManifestRevision: finalMedia.renderManifestRevision,
        expectedFinalVideoSha256: finalMedia.sha256,
      },
    }),
  ).rejects.toMatchObject({
    code: "delivery.secret_scan_failed",
    retryable: true,
  });
  await expect(
    reopened.inspect({
      type: "episode.delivery",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    problem: { code: "delivery.secret_scan_failed", retryable: true },
  });
  expect(await readdir(join(fixture.packagePath, "delivery"))).toEqual([]);

  await reopened.execute({
    type: "project.close",
    commandId: "command_close_before_renderer_upgrade",
  });
  const upgradedRenderAdapter = new PackageFixtureRenderAdapter(
    "package-fixture-render/v2-smooth-motion",
  );
  const upgradedEngine = createProductionEngine({
    projectStore: new ProjectStore(
      {},
      undefined,
      deliverySecretScanner,
      upgradedRenderAdapter,
    ),
    agentRunner: fixture.agentRunner,
    browserImageGenerator: browser,
    renderAdapter: upgradedRenderAdapter,
  });
  engines.push(upgradedEngine);
  await upgradedEngine.execute({
    type: "project.open",
    commandId: "command_open_after_renderer_upgrade",
    input: { packagePath: fixture.packagePath },
  });
  await expect(
    upgradedEngine.inspect({
      type: "episode.delivery",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({ status: "not_ready", bundleId: null });
  await expect(
    upgradedEngine.inspect({
      type: "episode.render_media",
      input: { episodeId: fixture.episodeId, kind: "final" },
    }),
  ).rejects.toMatchObject({ code: "render.media_not_found" });
  const upgradedDag = JSON.parse(
    await readFile(join(fixture.packagePath, "dag/state.json"), "utf8"),
  ) as { nodes: Array<Record<string, unknown>> };
  expect(
    upgradedDag.nodes.find(
      (node) =>
        node.type === "video.render" &&
        (node.scope as Record<string, unknown> | undefined)?.episodeId ===
          fixture.episodeId,
    ),
  ).toMatchObject({ status: "ready", outputs: [] });
});

test("Candidate Image generation persists paid and recovered submission checkpoints before advancing the browser", async () => {
  const projectStore = new ProjectStore();
  const browser = new CheckpointOrderingBrowserGenerator(projectStore);
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
    projectStore,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  browser.episodeId = fixture.episodeId;

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_candidates_with_durable_submission_phases",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });

  expect(browser.observations.slice(0, 3)).toEqual([
    {
      receivedPhase: null,
      receivedSubmissionId: null,
      durablePhase: null,
      durableSubmissionId: null,
    },
    {
      receivedPhase: "submitting",
      receivedSubmissionId: null,
      durablePhase: "submitting",
      durableSubmissionId: null,
    },
    {
      receivedPhase: "submitted",
      receivedSubmissionId: "submission_fixture_shot_001",
      durablePhase: "submitted",
      durableSubmissionId: "submission_fixture_shot_001",
    },
  ]);
  expect(browser.observations[3]).toEqual({
    receivedPhase: "submitted",
    receivedSubmissionId: "submission_recovered_shot_001",
    durablePhase: "submitted",
    durableSubmissionId: "submission_recovered_shot_001",
  });
  await expect(
    fixture.engine.inspect({
      type: "episode.candidate_images",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({ completedShotCount: 3 });
});

test("progressive Candidate reads restart across real Candidate and default Selection publication", async () => {
  const projectStore = new ProjectStore();
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  browser.blockCompletionShotId = "shot_002";
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
    projectStore,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const generation = fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_while_candidate_snapshot_refreshes",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  await browser.waitForCompletionBlock();
  const revisionBeforeNextCandidate = projectStore.inspect().revision;
  const originalSelectionInspection =
    projectStore.inspectEpisodeCandidateSelectionAuthority.bind(projectStore);
  let announceSelectionRead!: () => void;
  const selectionReadStarted = new Promise<void>((resolve) => {
    announceSelectionRead = resolve;
  });
  let releaseSelectionRead!: () => void;
  const selectionReadReleased = new Promise<void>((resolve) => {
    releaseSelectionRead = resolve;
  });
  vi.spyOn(
    projectStore,
    "inspectEpisodeCandidateSelectionAuthority",
  ).mockImplementationOnce(async (...arguments_) => {
    announceSelectionRead();
    await selectionReadReleased;
    return originalSelectionInspection(...arguments_);
  });

  const progressiveSnapshot = fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  await selectionReadStarted;
  browser.releaseCompletionBlock();
  await vi.waitFor(() => {
    expect(projectStore.inspect().revision).not.toBe(
      revisionBeforeNextCandidate,
    );
  });
  releaseSelectionRead();

  const projected = await progressiveSnapshot;
  await generation;
  expect(projected.completedShotCount).toBeGreaterThanOrEqual(2);
  expect(projected.shots[0]).toMatchObject({
    status: "partial",
    candidates: [{ ordinal: 1 }],
    selection: { ordinal: 1, mode: "default" },
  });
});

test("three real Selection publications bound a persistently racing Candidate read", async () => {
  const projectStore = new ProjectStore();
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  browser.candidateOrdinalsByShot.set("shot_001", [1, 2]);
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
    projectStore,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_before_persistent_candidate_read_race",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const before = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  const shot = before.shots[0]!;
  const candidates = new Map(
    shot.candidates.map((candidate) => [candidate.ordinal, candidate]),
  );
  const originalSelectionInspection =
    projectStore.inspectEpisodeCandidateSelectionAuthority.bind(projectStore);
  let selectionRevision = before.selectionManifestRevision!;
  let raceCount = 0;
  const selectionInspection = vi
    .spyOn(projectStore, "inspectEpisodeCandidateSelectionAuthority")
    .mockImplementation(async (...arguments_) => {
      const ordinal = raceCount % 2 === 0 ? 2 : 1;
      const candidate = candidates.get(ordinal)!;
      await fixture.engine.execute({
        type: "episode.images.selection.set",
        commandId: `command_race_candidate_snapshot_${raceCount + 1}`,
        input: {
          episodeId: fixture.episodeId,
          shotId: shot.shotId,
          generationInputSha256: shot.generationInputSha256,
          candidateId: candidate.id,
          candidateOrdinal: candidate.ordinal,
          candidateArtifactSha256: candidate.sha256,
          expectedProjectRevision: arguments_[1],
          expectedCandidateManifestRevision: before.candidateManifestRevision!,
          expectedSelectionManifestRevision: selectionRevision,
        },
      });
      raceCount += 1;
      selectionRevision += 1;
      return originalSelectionInspection(...arguments_);
    });

  await expect(
    fixture.engine.inspect({
      type: "episode.candidate_images",
      input: { episodeId: fixture.episodeId },
    }),
  ).rejects.toMatchObject({
    code: "project.revision_stale",
    retryable: true,
  });
  selectionInspection.mockRestore();
  expect(raceCount).toBe(3);
});

test("an unbound CAPTCHA preserves the submitting checkpoint across human takeover", async () => {
  const browser = new SubmittingVerificationBrowserGenerator();
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_wait_for_unbound_image_captcha",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const waiting = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(waiting).toMatchObject({
    status: "waiting_for_user",
    interaction: { kind: "verification_required", shotId: "shot_001" },
  });
  expect(browser.receivedPhases).toEqual([null, "submitting"]);

  await fixture.engine.execute({
    type: "episode.images.continue",
    commandId: "command_recheck_unbound_image_captcha",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: waiting.projectRevision,
      expectedPromptManifestRevision: waiting.promptManifestRevision!,
    },
  });
  expect(browser.receivedPhases).toEqual([null, "submitting", "submitting"]);
  await expect(
    fixture.engine.inspect({
      type: "episode.candidate_images",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    status: "waiting_for_user",
    interaction: { kind: "verification_required", shotId: "shot_001" },
  });
});

test("an expired login preserves a submitting checkpoint and authorizes exactly one paid click after takeover", async () => {
  const projectStore = new ProjectStore();
  const browser = new SubmittingLoginExpiryBrowserGenerator();
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
    projectStore,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_wait_for_expired_image_login_after_checkpoint",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const waiting = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(waiting).toMatchObject({
    status: "waiting_for_user",
    interaction: { kind: "login_required", shotId: "shot_001" },
  });
  const waitingDag = await projectStore.inspectEpisodeImageGenerationDagState(
    fixture.episodeId,
  );
  const waitingShot = waitingDag.shots.find(
    ({ shotId }) => shotId === "shot_001",
  );
  expect(waitingShot).toMatchObject({
    node: {
      status: "waiting_for_user",
      checkpoint: {
        browser: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitting",
          shotId: "shot_001",
          baselineSubmissionIds: ["submission_existing"],
        },
      },
    },
  });
  expect(browser.paidClickCount).toBe(0);

  await fixture.engine.execute({
    type: "episode.images.continue",
    commandId: "command_recheck_still_expired_image_login",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: waiting.projectRevision,
      expectedPromptManifestRevision: waiting.promptManifestRevision!,
    },
  });
  const stillWaiting = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(stillWaiting).toMatchObject({
    status: "waiting_for_user",
    interaction: { kind: "login_required", shotId: "shot_001" },
  });
  const refreshedDag = await projectStore.inspectEpisodeImageGenerationDagState(
    fixture.episodeId,
  );
  expect(
    refreshedDag.shots.find(({ shotId }) => shotId === "shot_001")!.node,
  ).toEqual(waitingShot!.node);
  expect(browser.paidClickCount).toBe(0);

  browser.humanReady = true;
  await fixture.engine.execute({
    type: "episode.images.continue",
    commandId: "command_continue_expired_image_login_after_checkpoint",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: stillWaiting.projectRevision,
      expectedPromptManifestRevision: stillWaiting.promptManifestRevision!,
    },
  });
  const resumed = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(resumed).toMatchObject({
    status: "partial",
    interaction: null,
    shots: [
      { shotId: "shot_001", status: "partial" },
      { shotId: "shot_002", status: "failed" },
      { shotId: "shot_003", status: "not_started" },
    ],
  });
  expect(browser.paidClickCount).toBe(1);
});

test("an uncertain paid submission waits for recovery and every continue only rescans", async () => {
  const browser = new RecoveryRequiredBrowserGenerator();
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_candidates_into_submission_recovery",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const waiting = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(waiting).toMatchObject({
    status: "waiting_for_user",
    interaction: { kind: "recovery_required", shotId: "shot_001" },
  });
  expect(browser.receivedPhases).toEqual([null, "submitting"]);

  await fixture.engine.execute({
    type: "episode.images.continue",
    commandId: "command_rescan_uncertain_submission",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: waiting.projectRevision,
      expectedPromptManifestRevision: waiting.promptManifestRevision!,
    },
  });
  expect(browser.receivedPhases).toEqual([null, "submitting", "submitting"]);
  await expect(
    fixture.engine.inspect({
      type: "episode.candidate_images",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    status: "waiting_for_user",
    interaction: { kind: "recovery_required" },
  });
});

test("reopening preserves paid running checkpoints without consuming retry attempts", async () => {
  const projectStore = new ProjectStore();
  const browser = new ResumeCheckpointBrowserGenerator();
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
    projectStore,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const initialImages = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  const prepared = await projectStore.prepareEpisodeCandidateGeneration(
    fixture.episodeId,
    initialImages.projectRevision,
    storyboard.promptManifestRevision!,
  );
  const inputsByShotId = new Map(
    prepared.shotGenerationInputs.map((input) => [input.shotId, input]),
  );
  await projectStore.reconcileEpisodeImageGenerationNodes(
    fixture.episodeId,
    prepared.shotGenerationInputs.map(({ shotId, inputHashes }) => ({
      shotId,
      inputHashes,
      outputs: [],
    })),
  );
  for (const shotId of ["shot_001", "shot_002", "shot_003"] as const) {
    const input = inputsByShotId.get(shotId)!;
    const base = {
      schemaVersion: 1 as const,
      baselineProjectRevision: prepared.projectRevision,
      promptManifestRevision: prepared.promptManifest.document.revision,
      promptManifestSha256: prepared.promptManifest.sha256,
      shotId,
      generationInputSha256: input.inputHashes.generation_input_sha256,
    };
    await projectStore.markEpisodeImageGenerationRunning(
      fixture.episodeId,
      shotId,
      input.inputHashes,
      base,
    );
    if (shotId === "shot_001") {
      await projectStore.checkpointEpisodeImageGenerationSubmission(
        fixture.episodeId,
        shotId,
        input.inputHashes,
        {
          ...base,
          browser: {
            adapterVersion: "jimeng-browser/v1",
            phase: "submitted",
            shotId,
            generationInputSha256: input.inputHashes.generation_input_sha256,
            submissionId: "submission_paid_shot_001",
          },
        },
      );
    }
    if (shotId === "shot_002") {
      await projectStore.checkpointEpisodeImageGenerationSubmission(
        fixture.episodeId,
        shotId,
        input.inputHashes,
        {
          ...base,
          browser: {
            adapterVersion: "jimeng-browser/v1",
            phase: "submitting",
            shotId,
            generationInputSha256: input.inputHashes.generation_input_sha256,
            baselineSubmissionIds: ["submission_legacy"],
            startedAt: "2026-07-29T00:00:00.000Z",
          },
        },
      );
    }
  }
  await expect(
    projectStore.inspectEpisodeImageGenerationDagState(fixture.episodeId),
  ).resolves.toMatchObject({
    shots: [
      { node: { status: "running", attempts: 1 } },
      { node: { status: "running", attempts: 1 } },
      { node: { status: "running", attempts: 1 } },
    ],
  });

  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_with_paid_image_checkpoints",
  });
  const reopened = createProductionEngine({
    agentRunner: fixture.agentRunner,
    browserImageGenerator: browser,
    projectStore,
  });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_paid_image_checkpoints",
    input: { packagePath: fixture.packagePath },
  });
  const recovered = await reopened.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(recovered.shots).toMatchObject([
    { shotId: "shot_001", status: "partial", attempts: 1 },
    { shotId: "shot_002", status: "waiting_for_user", attempts: 1 },
    {
      shotId: "shot_003",
      status: "failed",
      attempts: 1,
      problem: { code: "images.interrupted", retryable: true },
    },
  ]);
  expect(recovered.interaction).toMatchObject({
    shotId: "shot_002",
    kind: "recovery_required",
  });
  expect(browser.received).toEqual([
    { shotId: "shot_001", phase: "submitted" },
    { shotId: "shot_002", phase: "submitting" },
  ]);

  await reopened.execute({
    type: "project.close",
    commandId: "command_close_recovered_paid_image_checkpoints",
  });
  const reopenedAgain = createProductionEngine({
    agentRunner: fixture.agentRunner,
    browserImageGenerator: browser,
    projectStore,
  });
  engines.push(reopenedAgain);
  await reopenedAgain.execute({
    type: "project.open",
    commandId: "command_reopen_paid_image_checkpoints_again",
    input: { packagePath: fixture.packagePath },
  });
  const recoveredAgain = await reopenedAgain.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(recoveredAgain.shots[1]).toMatchObject({
    shotId: "shot_002",
    status: "waiting_for_user",
    attempts: 1,
  });
  expect(browser.received).toHaveLength(2);

  await reopenedAgain.execute({
    type: "episode.images.continue",
    commandId: "command_rescan_paid_submission_after_multiple_reopens",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: recoveredAgain.projectRevision,
      expectedPromptManifestRevision: recoveredAgain.promptManifestRevision!,
    },
  });
  const rescanned = await reopenedAgain.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(rescanned.shots[1]).toMatchObject({
    status: "waiting_for_user",
    attempts: 1,
  });
  expect(browser.received.at(-1)).toEqual({
    shotId: "shot_002",
    phase: "submitting",
  });
  expect(browser.received.every(({ phase }) => phase !== null)).toBe(true);
});

test("a user can recover a submitted historical Candidate Image task at the legacy attempt cap", async () => {
  const projectStore = new ProjectStore();
  const browser = new ResumeCheckpointBrowserGenerator();
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
    projectStore,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const initialImages = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  const prepared = await projectStore.prepareEpisodeCandidateGeneration(
    fixture.episodeId,
    initialImages.projectRevision,
    storyboard.promptManifestRevision!,
  );
  await projectStore.reconcileEpisodeImageGenerationNodes(
    fixture.episodeId,
    prepared.shotGenerationInputs.map(({ shotId, inputHashes }) => ({
      shotId,
      inputHashes,
      outputs: [],
    })),
  );
  const shotInput = prepared.shotGenerationInputs.find(
    ({ shotId }) => shotId === "shot_001",
  )!;
  const checkpoint = {
    schemaVersion: 1 as const,
    baselineProjectRevision: prepared.projectRevision,
    promptManifestRevision: prepared.promptManifest.document.revision,
    promptManifestSha256: prepared.promptManifest.sha256,
    shotId: "shot_001",
    generationInputSha256: shotInput.inputHashes.generation_input_sha256,
    browser: {
      adapterVersion: "jimeng-browser/v1" as const,
      phase: "submitted" as const,
      shotId: "shot_001",
      generationInputSha256: shotInput.inputHashes.generation_input_sha256,
      submissionId: "submission_existing_shot_001",
    },
  };
  await projectStore.markEpisodeImageGenerationRunning(
    fixture.episodeId,
    "shot_001",
    shotInput.inputHashes,
    checkpoint,
  );
  await projectStore.markEpisodeImageGenerationFailed(
    fixture.episodeId,
    "shot_001",
    shotInput.inputHashes,
    {
      code: "images.generation_failed",
      messageKey: "images.problem.generationFailed.body",
      severity: "error",
      retryable: true,
    },
  );
  const statePath = join(fixture.packagePath, "dag/state.json");
  const historical = JSON.parse(await readFile(statePath, "utf8")) as {
    nodes: Array<{
      type: string;
      scope: { shotId?: string };
      attempts: number;
      maxAttempts: number;
      inputHashes: Record<string, string>;
    }>;
  };
  const imageNode = historical.nodes.find(
    (node) =>
      node.type === "images.generate" && node.scope.shotId === "shot_001",
  )!;
  imageNode.attempts = imageNode.maxAttempts;
  const storyboardNode = historical.nodes.find(
    (node) => node.type === "storyboard.generate",
  )!;
  storyboardNode.inputHashes.contract_version = createHash("sha256")
    .update("storyboard/v1")
    .digest("hex");
  await writeFile(
    statePath,
    `${JSON.stringify(historical, null, 2)}\n`,
    "utf8",
  );

  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_legacy_cadence_candidate_project",
  });
  const reopened = createProductionEngine({
    agentRunner: {
      resolve: (request) =>
        request.profileId === "agent_profile_prompt_writer"
          ? Promise.reject(new Error("fixture Prompt runtime unavailable"))
          : fixture.agentRunner.resolve(request),
      run: (request) => fixture.agentRunner.run(request),
      cancel: (runId) => fixture.agentRunner.cancel(runId),
    },
    browserImageGenerator: browser,
    projectStore,
  });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_legacy_cadence_candidate_project",
    input: { packagePath: fixture.packagePath },
  });
  const legacyStoryboard = await reopened.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(legacyStoryboard).toMatchObject({
    status: "needs_update",
    problem: {
      code: "storyboard.cadence_update_required",
      retryable: true,
    },
  });
  expect(
    assertValidEpisodeStoryboardSnapshot(legacyStoryboard, fixture.episodeId),
  ).toEqual(legacyStoryboard);
  await expect(
    reopened.execute({
      type: "episode.storyboard.shot.retry",
      commandId: "command_reject_legacy_cadence_single_shot_retry",
      input: {
        episodeId: fixture.episodeId,
        shotId: "shot_001",
        expectedProjectRevision: legacyStoryboard.projectRevision,
        expectedStoryboardRevision: legacyStoryboard.storyboardRevision!,
      },
    }),
  ).rejects.toMatchObject({ code: "storyboard.cadence_update_required" });

  const failed = await reopened.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(failed.shots[0]).toMatchObject({
    status: "failed",
    attempts: 3,
    canContinueSubmittedTask: true,
    problem: { code: "images.generation_failed", retryable: true },
  });
  await reopened.execute({
    type: "episode.images.shot.retry",
    commandId: "command_recover_submitted_candidate_at_legacy_cap",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_001",
      expectedProjectRevision: failed.projectRevision,
      expectedPromptManifestRevision: failed.promptManifestRevision!,
    },
  });

  const recovered = await reopened.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(recovered.shots[0]).toMatchObject({
    shotId: "shot_001",
    status: "partial",
    attempts: 3,
    selection: { ordinal: 1, mode: "default" },
  });
  expect(browser.received).toEqual([
    { shotId: "shot_001", phase: "submitted" },
  ]);
});

test("a user can explicitly regenerate a completed Candidate Image Shot after its legacy attempt budget is exhausted", async () => {
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_before_explicit_regeneration",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const before = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  const projectBeforeRegeneration = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as {
    episodes: Array<{
      id: string;
      candidateManifest?: { relativePath: string; sha256: string };
    }>;
  };
  const candidateManifestBeforeRegeneration =
    projectBeforeRegeneration.episodes.find(
      ({ id }) => id === fixture.episodeId,
    )!.candidateManifest!;
  const candidateDocumentBeforeRegeneration = await readFile(
    join(fixture.packagePath, candidateManifestBeforeRegeneration.relativePath),
    "utf8",
  );
  const statePath = join(fixture.packagePath, "dag/state.json");
  const historical = JSON.parse(await readFile(statePath, "utf8")) as {
    nodes: Array<{
      type: string;
      scope: { shotId?: string };
      attempts: number;
      maxAttempts: number;
    }>;
  };
  const imageNode = historical.nodes.find(
    (node) =>
      node.type === "images.generate" && node.scope.shotId === "shot_001",
  )!;
  imageNode.attempts = imageNode.maxAttempts;
  await writeFile(
    statePath,
    `${JSON.stringify(historical, null, 2)}\n`,
    "utf8",
  );
  const shotOneCallsBefore = browser.generateCalls.filter(
    ({ shotId }) => shotId === "shot_001",
  ).length;
  browser.humanReady = false;

  await fixture.engine.execute({
    type: "episode.images.shot.regenerate",
    commandId: "command_explicitly_regenerate_candidate_at_legacy_cap",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_001",
      expectedProjectRevision: before.projectRevision,
      expectedPromptManifestRevision: before.promptManifestRevision!,
    },
  });

  const waitingForRegenerationLogin = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(waitingForRegenerationLogin.shots[0]).toMatchObject({
    shotId: "shot_001",
    status: "waiting_for_user",
    candidates: [],
  });
  expect(waitingForRegenerationLogin.interaction).toMatchObject({
    shotId: "shot_001",
    kind: "login_required",
  });
  browser.humanReady = true;
  await fixture.engine.execute({
    type: "episode.images.continue",
    commandId: "command_continue_explicit_regeneration_after_login",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: waitingForRegenerationLogin.projectRevision,
      expectedPromptManifestRevision:
        waitingForRegenerationLogin.promptManifestRevision!,
    },
  });

  const regenerated = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(regenerated.shots[0]).toMatchObject({
    shotId: "shot_001",
    status: "partial",
    attempts: 1,
    selection: { ordinal: 1 },
  });
  await expect(
    readFile(
      join(
        fixture.packagePath,
        candidateManifestBeforeRegeneration.relativePath,
      ),
      "utf8",
    ),
  ).resolves.toBe(candidateDocumentBeforeRegeneration);
  expect(
    browser.generateCalls
      .filter(({ shotId }) => shotId === "shot_001")
      .slice(shotOneCallsBefore),
  ).toEqual([
    { shotId: "shot_001", submissionId: null },
    { shotId: "shot_001", submissionId: null },
    {
      shotId: "shot_001",
      submissionId: "submission_fixture_shot_001",
    },
  ]);
});

test.each([
  "episode.images.shot.retry",
  "episode.images.shot.regenerate",
] as const)(
  "%s completes only the user-selected failed Candidate Image Shot",
  async (commandType) => {
    const projectStore = new ProjectStore();
    const browser = new CandidateFixtureBrowserGenerator();
    browser.humanReady = true;
    browser.requiresShotOneVerification = false;
    browser.failsFirstShotTwoAttempt = false;
    const fixture = await createStoryboardFixture({
      browserImageGenerator: browser,
      projectStore,
    });
    await generateStoryboard(fixture);
    const before = await fixture.engine.inspect({
      type: "episode.candidate_images",
      input: { episodeId: fixture.episodeId },
    });
    const prepared = await projectStore.prepareEpisodeCandidateGeneration(
      fixture.episodeId,
      before.projectRevision,
      before.promptManifestRevision!,
    );
    await projectStore.reconcileEpisodeImageGenerationNodes(
      fixture.episodeId,
      prepared.shotGenerationInputs.map(({ shotId, inputHashes }) => ({
        shotId,
        inputHashes,
        outputs: [],
      })),
    );
    const input = prepared.shotGenerationInputs.find(
      ({ shotId }) => shotId === "shot_001",
    )!;
    const checkpoint = {
      schemaVersion: 1 as const,
      baselineProjectRevision: prepared.projectRevision,
      promptManifestRevision: prepared.promptManifest.document.revision,
      promptManifestSha256: prepared.promptManifest.sha256,
      shotId: "shot_001",
      generationInputSha256: input.inputHashes.generation_input_sha256,
    };
    await projectStore.markEpisodeImageGenerationRunning(
      fixture.episodeId,
      "shot_001",
      input.inputHashes,
      checkpoint,
    );
    await projectStore.markEpisodeImageGenerationFailed(
      fixture.episodeId,
      "shot_001",
      input.inputHashes,
      {
        code: "images.generation_failed",
        messageKey: "images.problem.generationFailed.body",
        severity: "error",
        retryable: true,
      },
    );
    const failed = await fixture.engine.inspect({
      type: "episode.candidate_images",
      input: { episodeId: fixture.episodeId },
    });

    await fixture.engine.execute({
      type: commandType,
      commandId: `command_${commandType.replaceAll(".", "_")}`,
      input: {
        episodeId: fixture.episodeId,
        shotId: "shot_001",
        expectedProjectRevision: failed.projectRevision,
        expectedPromptManifestRevision: failed.promptManifestRevision!,
      },
    });

    expect(new Set(browser.generateCalls.map(({ shotId }) => shotId))).toEqual(
      new Set(["shot_001"]),
    );
    const after = await fixture.engine.inspect({
      type: "episode.candidate_images",
      input: { episodeId: fixture.episodeId },
    });
    expect(after.shots.find(({ shotId }) => shotId === "shot_002")).toMatchObject({
      shotId: "shot_002",
      status: "not_started",
    });
  },
);

test("explicit Candidate Image regeneration discards a failed submitting checkpoint before browser re-entry", async () => {
  const projectStore = new ProjectStore();
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
    projectStore,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const initialImages = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  const prepared = await projectStore.prepareEpisodeCandidateGeneration(
    fixture.episodeId,
    initialImages.projectRevision,
    storyboard.promptManifestRevision!,
  );
  await projectStore.reconcileEpisodeImageGenerationNodes(
    fixture.episodeId,
    prepared.shotGenerationInputs.map(({ shotId, inputHashes }) => ({
      shotId,
      inputHashes,
      outputs: [],
    })),
  );
  const shotInput = prepared.shotGenerationInputs.find(
    ({ shotId }) => shotId === "shot_001",
  )!;
  const baseCheckpoint = {
    schemaVersion: 1 as const,
    baselineProjectRevision: prepared.projectRevision,
    promptManifestRevision: prepared.promptManifest.document.revision,
    promptManifestSha256: prepared.promptManifest.sha256,
    shotId: "shot_001",
    generationInputSha256: shotInput.inputHashes.generation_input_sha256,
  };
  await projectStore.markEpisodeImageGenerationRunning(
    fixture.episodeId,
    "shot_001",
    shotInput.inputHashes,
    baseCheckpoint,
  );
  await projectStore.checkpointEpisodeImageGenerationSubmission(
    fixture.episodeId,
    "shot_001",
    shotInput.inputHashes,
    {
      ...baseCheckpoint,
      browser: {
        adapterVersion: "jimeng-browser/v1",
        phase: "submitting",
        shotId: "shot_001",
        generationInputSha256: shotInput.inputHashes.generation_input_sha256,
        baselineSubmissionIds: [],
        startedAt: "2026-08-08T13:11:07.326Z",
      },
    },
  );
  await projectStore.markEpisodeImageGenerationFailed(
    fixture.episodeId,
    "shot_001",
    shotInput.inputHashes,
    {
      code: "images.page_changed",
      messageKey: "images.problem.pageChanged.body",
      severity: "error",
      retryable: true,
    },
  );
  const failed = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(failed.shots[0]).toMatchObject({
    status: "failed",
    attempts: 1,
    canContinueSubmittedTask: true,
  });

  await fixture.engine.execute({
    type: "episode.images.shot.regenerate",
    commandId: "command_regenerate_after_page_changed_while_submitting",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_001",
      expectedProjectRevision: failed.projectRevision,
      expectedPromptManifestRevision: failed.promptManifestRevision!,
    },
  });

  expect(browser.receivedPhasesByShot.get("shot_001")).toEqual([
    null,
    "submitting",
    "submitted",
  ]);
  expect([...new Set(browser.requests.map(({ shotId }) => shotId))]).toEqual([
    "shot_001",
  ]);
  const regenerated = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(regenerated.completedShotCount).toBe(1);
  expect(regenerated.shots[0]).toMatchObject({
    shotId: "shot_001",
    status: "partial",
    attempts: 1,
    selection: { ordinal: 1, mode: "default" },
  });
  expect(regenerated.shots.slice(1)).toMatchObject([
    { shotId: "shot_002", status: "not_started", attempts: 0 },
    { shotId: "shot_003", status: "not_started", attempts: 0 },
  ]);
});

test("a failed single-Shot recovery returns without starting untouched ready Shots", async () => {
  const projectStore = new ProjectStore();
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
    projectStore,
  });
  await generateStoryboard(fixture);
  const generatedStoryboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_make_following_shot_independent_before_failed_retry",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: generatedStoryboard.projectRevision,
      expectedStoryboardRevision: generatedStoryboard.storyboardRevision!,
      patch: {
        textIdentityIds: [],
        prompt: "仙侠写实漫画，少年独立站在云海中，人物面部清晰",
        negativePrompt: "",
      },
    },
  });
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const initialImages = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  const prepared = await projectStore.prepareEpisodeCandidateGeneration(
    fixture.episodeId,
    initialImages.projectRevision,
    storyboard.promptManifestRevision!,
  );
  await projectStore.reconcileEpisodeImageGenerationNodes(
    fixture.episodeId,
    prepared.shotGenerationInputs.map(({ shotId, inputHashes }) => ({
      shotId,
      inputHashes,
      outputs: [],
    })),
  );
  const shotInput = prepared.shotGenerationInputs.find(
    ({ shotId }) => shotId === "shot_001",
  )!;
  await projectStore.markEpisodeImageGenerationRunning(
    fixture.episodeId,
    "shot_001",
    shotInput.inputHashes,
    {
      schemaVersion: 1,
      baselineProjectRevision: prepared.projectRevision,
      promptManifestRevision: prepared.promptManifest.document.revision,
      promptManifestSha256: prepared.promptManifest.sha256,
      shotId: "shot_001",
      generationInputSha256: shotInput.inputHashes.generation_input_sha256,
    },
  );
  await projectStore.markEpisodeImageGenerationFailed(
    fixture.episodeId,
    "shot_001",
    shotInput.inputHashes,
    {
      code: "images.interrupted",
      messageKey: "images.problem.interrupted.body",
      severity: "error",
      retryable: true,
    },
  );
  browser.failureBeforeSubmissionByShot.set(
    "shot_001",
    new BrowserImageGeneratorProblem("browser.page_unavailable", true),
  );
  const failed = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "episode.images.shot.retry",
    commandId: "command_retry_page_changed_shot_only",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_001",
      expectedProjectRevision: failed.projectRevision,
      expectedPromptManifestRevision: failed.promptManifestRevision!,
    },
  });

  expect(browser.requests.map(({ shotId }) => shotId)).toEqual(["shot_001"]);
  const after = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(after.shots).toMatchObject([
    {
      shotId: "shot_001",
      status: "failed",
      problem: { code: "images.page_changed" },
    },
    { shotId: "shot_002", status: "not_started", attempts: 0 },
    { shotId: "shot_003", status: "not_started", attempts: 0 },
  ]);
});

test("all successful JiMeng candidates survive a local partial persistence failure without resubmitting paid work", async () => {
  const projectStore = new ProjectStore();
  const originalPersist =
    projectStore.persistStagedCandidateImage.bind(projectStore);
  let failFirstShotThreePersistence = true;
  vi.spyOn(projectStore, "persistStagedCandidateImage").mockImplementation(
    async (input) => {
      if (
        input.shotId === "shot_003" &&
        input.ordinal === 2 &&
        failFirstShotThreePersistence
      ) {
        failFirstShotThreePersistence = false;
        throw new Error(
          "fixture Candidate persistence failed after submission",
        );
      }
      return originalPersist(input);
    },
  );
  const browser = new CandidateFixtureBrowserGenerator();
  browser.candidateOrdinalsByShot.set("shot_003", [1, 2, 3, 4]);
  browser.humanReady = true;
  browser.failsFirstShotTwoAttempt = false;
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
    projectStore,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_candidates_before_persistence_failure",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const verificationWait = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "episode.images.continue",
    commandId: "command_continue_candidates_into_persistence_failure",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: verificationWait.projectRevision,
      expectedPromptManifestRevision: verificationWait.promptManifestRevision!,
    },
  });
  const failedPersistence = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(
    failedPersistence.shots.find(({ shotId }) => shotId === "shot_003"),
  ).toMatchObject({ status: "failed" });
  expect(
    browser.generateCalls.filter(({ shotId }) => shotId === "shot_003"),
  ).toEqual([
    { shotId: "shot_003", submissionId: null },
    { shotId: "shot_003", submissionId: null },
    {
      shotId: "shot_003",
      submissionId: "submission_fixture_shot_003",
    },
  ]);

  await fixture.engine.execute({
    type: "episode.images.shot.retry",
    commandId: "command_retry_candidate_persistence_without_resubmission",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_003",
      expectedProjectRevision: failedPersistence.projectRevision,
      expectedPromptManifestRevision: failedPersistence.promptManifestRevision!,
    },
  });

  expect(
    browser.generateCalls.filter(({ shotId }) => shotId === "shot_003"),
  ).toEqual([
    { shotId: "shot_003", submissionId: null },
    { shotId: "shot_003", submissionId: null },
    {
      shotId: "shot_003",
      submissionId: "submission_fixture_shot_003",
    },
    {
      shotId: "shot_003",
      submissionId: "submission_fixture_shot_003",
    },
  ]);
  const recovered = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(
    recovered.shots.find(({ shotId }) => shotId === "shot_003"),
  ).toMatchObject({
    status: "ready",
    candidates: [
      { ordinal: 1 },
      { ordinal: 2 },
      { ordinal: 3 },
      { ordinal: 4 },
    ],
  });
});

test("a single Shot prompt and timing edit carries forward only unchanged Candidate lineages", async () => {
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  for (const shotId of ["shot_001", "shot_002", "shot_003"]) {
    browser.candidateOrdinalsByShot.set(shotId, [1, 2, 3, 4]);
  }
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_candidates_before_local_shot_edit",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const before = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(before.status).toBe("ready");

  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_edit_one_shot_without_discarding_other_candidates",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: before.projectRevision,
      expectedStoryboardRevision: storyboard.storyboardRevision!,
      patch: {
        startFrame: 120,
        endFrame: 210,
        prompt: "仙侠写实漫画，少年在云海山门前拔剑，人物面部清晰",
      },
    },
  });

  const after = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  const beforeByShotId = new Map(
    before.shots.map((shot) => [shot.shotId, shot]),
  );
  const afterByShotId = new Map(after.shots.map((shot) => [shot.shotId, shot]));
  for (const shotId of ["shot_001"]) {
    expect(afterByShotId.get(shotId)).toMatchObject({
      generationInputSha256: beforeByShotId.get(shotId)!.generationInputSha256,
      status: "ready",
      candidates: beforeByShotId.get(shotId)!.candidates,
    });
  }
  expect(afterByShotId.get("shot_002")).toMatchObject({
    status: "not_started",
    candidates: [],
  });
  expect(afterByShotId.get("shot_002")!.generationInputSha256).not.toBe(
    beforeByShotId.get("shot_002")!.generationInputSha256,
  );
  expect(afterByShotId.get("shot_003")).toMatchObject({
    status: "not_started",
    candidates: [],
  });
  expect(afterByShotId.get("shot_003")!.generationInputSha256).not.toBe(
    beforeByShotId.get("shot_003")!.generationInputSha256,
  );
  expect(after.candidateManifestRevision).toBe(
    before.candidateManifestRevision! + 1,
  );
  expect(browser.generateCalls).toHaveLength(9);
});

test("Storyboard projection bounds a long narration excerpt before it crosses Desktop IPC", async () => {
  const narrationSentences = Array.from({ length: 5 }, () =>
    "山".repeat(1_000),
  );
  const spokenText = narrationSentences.join("");
  const fixture = await createStoryboardFixture({
    spokenText,
    narrationSentences,
    useAllNarrationSegments: true,
  });
  await generateStoryboard(fixture);

  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(storyboard.shots[0]!.narrationExcerpt).toBe(
    spokenText.slice(0, 4_096),
  );
  expect(() =>
    assertValidEpisodeStoryboardSnapshot(storyboard, fixture.episodeId),
  ).not.toThrow();
});

test("unchanged Timeline, Beat Map, Character, Profile, and runtime inputs reuse both Agent results", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const first = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_reuse_storyboard_prompts",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: first.projectRevision,
      expectedTimelineRevision: first.timelineRevision,
    },
  });
  const reused = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  expect(fixture.agentRunner.storyboardRunCount).toBe(1);
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(1);
  expect(reused.projectRevision).toBe(first.projectRevision);
  expect(reused.storyboardRevision).toBe(first.storyboardRevision);
  expect(reused.promptManifestRevision).toBe(first.promptManifestRevision);
  expect(reused.shots).toEqual(first.shots);
});

test("new Prompt Manifest publication rejects every non-empty negative Prompt", async () => {
  const projectStore = new ProjectStore();
  const fixture = await createStoryboardFixture({ projectStore });
  await generateStoryboard(fixture);
  const stored = await projectStore.readEpisodePromptManifest(
    fixture.episodeId,
  );
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(stored).not.toBeNull();
  const invalid = structuredClone(stored!.document);
  invalid.prompts[0]!.negativePrompt = "文字，水印";

  await expect(
    projectStore.persistEpisodePromptManifest(
      invalid,
      projectStore.inspect().revision,
      storyboard.storyboardRevision!,
      {
        storyboard_sha256: invalid.storyboardSha256,
        character_designs_sha256: invalid.characterDesignsSha256,
        image_generation_configuration_sha256:
          invalid.imageGenerationConfigurationSha256,
        agent_profile_sha256: "1".repeat(64),
        output_schema_sha256: "2".repeat(64),
        runtime_execution_fingerprint: "3".repeat(64),
        contract_version: "prompt-manifest-test-v1",
      },
    ),
  ).rejects.toMatchObject({ code: "prompt_manifest.invalid" });
});

test("changing the Project JiMeng model recompiles all prompts without regenerating the text storyboard", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const generated = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_save_user_prompt_before_project_jimeng_model",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_001",
      expectedProjectRevision: generated.projectRevision,
      expectedStoryboardRevision: generated.storyboardRevision!,
      patch: {
        prompt: "用户锁定的第一镜提示词，切换模型后仍必须保留",
        negativePrompt: "用户锁定的反向提示词",
      },
    },
  });
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "project.image_generation.model.update",
    commandId: "command_update_project_jimeng_model",
    input: {
      expectedProjectRevision: before.projectRevision,
      model: "jimeng-4.1",
    },
  });

  const stale = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(stale).toMatchObject({
    status: "stale",
    projectImageModel: "jimeng-4.1",
    storyboardRevision: before.storyboardRevision,
    promptManifestRevision: null,
  });
  expect(stale.projectRevision).not.toBe(before.projectRevision);
  expect(stale.shots.map(({ imageModel }) => imageModel)).toEqual([
    "jimeng-4.1",
    "jimeng-4.1",
    "jimeng-4.1",
  ]);
  expect(
    stale.shots.every(({ promptStatus }) => promptStatus === "missing"),
  ).toBe(true);
  await expect(
    fixture.engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    stageStates: {
      "stage.storyboard": "complete",
      "stage.images": "stale",
    },
  });

  await fixture.engine.execute({
    type: "episode.prompts.compile",
    commandId: "command_compile_prompts_for_project_jimeng_model",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: stale.projectRevision,
    },
  });
  expect(fixture.agentRunner.storyboardRunCount).toBe(1);
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(2);
  const regenerated = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(regenerated).toMatchObject({
    status: "ready",
    projectImageModel: "jimeng-4.1",
  });
  expect(regenerated.shots[0]).toMatchObject({
    prompt: "二次元仙侠世界，用户锁定的第一镜提示词，切换模型后仍必须保留",
    negativePrompt: "",
    userEdited: true,
  });
  expect(() =>
    assertValidEpisodeStoryboardSnapshot(regenerated, fixture.episodeId),
  ).not.toThrow();

  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_project_jimeng_model",
  });
  const reopened = createProductionEngine({
    agentRunner: fixture.agentRunner,
  });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_project_jimeng_model",
    input: { packagePath: fixture.packagePath },
  });
  await expect(
    reopened.inspect({
      type: "episode.storyboard",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toEqual(regenerated);
  await expect(
    fixture.engine.inspect({
      type: "episode.storyboard",
      input: { episodeId: fixture.episodeId },
    }),
  ).rejects.toMatchObject({ code: "project.not_open" });
  expect(fixture.agentRunner.storyboardRunCount).toBe(1);
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(2);
});

test("JiMeng 5.0 Lite prompt compilation remains fixed at 2K", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const generated = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "project.image_generation.model.update",
    commandId: "command_update_project_to_jimeng_5_lite",
    input: {
      expectedProjectRevision: generated.projectRevision,
      model: "jimeng-5.0-lite",
    },
  });
  const stale = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "episode.prompts.compile",
    commandId: "command_compile_jimeng_5_lite_prompts",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: stale.projectRevision,
    },
  });

  const compiled = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(compiled.projectImageModel).toBe("jimeng-5.0-lite");
  expect(
    compiled.shots.every(({ imageModel }) => imageModel === "jimeng-5.0-lite"),
  ).toBe(true);
  const projectDocument = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as {
    episodes: Array<{
      id: string;
      promptManifest?: { relativePath: string };
    }>;
  };
  const promptManifestPath = projectDocument.episodes.find(
    ({ id }) => id === fixture.episodeId,
  )?.promptManifest?.relativePath;
  if (promptManifestPath === undefined) {
    throw new Error("Expected the JiMeng 5.0 Lite Prompt Manifest.");
  }
  const promptManifest = JSON.parse(
    await readFile(join(fixture.packagePath, promptManifestPath), "utf8"),
  ) as {
    prompts: Array<{
      prompt: string;
      negativePrompt: string;
      imageModel: string;
      quality: string;
    }>;
  };
  expect(
    promptManifest.prompts.every(
      ({ prompt, negativePrompt, imageModel, quality }) =>
        imageModel === "jimeng-5.0-lite" &&
        quality === "2k" &&
        negativePrompt === "" &&
        !/避免|不要|排除|无文字|无水印/u.test(prompt),
    ),
  ).toBe(true);
});

test("a failed Prompt Writer recompilation never exposes the stale Prompt Manifest as editable", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const ready = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const profiles = await fixture.engine.inspect({ type: "agent.profiles" });
  const promptWriter = profiles.profiles.find(
    ({ id }) => id === "agent_profile_prompt_writer",
  );
  if (promptWriter === undefined) {
    throw new Error("Expected the default Prompt Writer Agent Profile.");
  }

  await fixture.engine.execute({
    type: "agent.profile.update",
    commandId: "command_invalidate_prompt_writer_before_failed_recompile",
    input: {
      expectedRevision: profiles.revision,
      profile: {
        ...promptWriter,
        label: "提示词生成（新配置）",
      },
    },
  });
  const stale = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(stale).toMatchObject({
    status: "stale",
    storyboardRevision: ready.storyboardRevision,
    promptManifestRevision: ready.promptManifestRevision,
  });
  await expect(
    fixture.engine.inspect({
      type: "episode.candidate_images",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    projectRevision: stale.projectRevision,
    promptManifestRevision: null,
    candidateManifestRevision: null,
    status: "not_started",
    totalShotCount: 0,
    shots: [],
  });

  fixture.agentRunner.failPromptCompilationRunAt = 2;
  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_fail_invalidated_prompt_writer_recompile",
      input: {
        target: { kind: "storyboard", episodeId: fixture.episodeId },
        expectedProjectRevision: stale.projectRevision,
        expectedTimelineRevision: stale.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({ code: "prompts.failed", retryable: true });

  const failed = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(failed).toMatchObject({
    status: "failed",
    storyboardRevision: ready.storyboardRevision,
    promptManifestRevision: ready.promptManifestRevision,
  });
  expect(
    failed.shots.every(
      (shot) =>
        shot.promptStatus === "failed" &&
        !("prompt" in shot) &&
        !("negativePrompt" in shot),
    ),
  ).toBe(true);
});

test("Storyboard snapshots expose only source ratios compatible with the Project Primary Aspect Ratio", async () => {
  const fixture = await createStoryboardFixture();
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_storyboard_before_ratio_projection",
  });
  const manifestPath = join(fixture.packagePath, "project.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    imageGeneration: { allowedSourceRatios: string[] };
  };
  manifest.imageGeneration.allowedSourceRatios = ["9:16", "16:9", "4:3"];
  await writeFile(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  const reopened = createProductionEngine({ agentRunner: fixture.agentRunner });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_storyboard_for_ratio_projection",
    input: { packagePath: fixture.packagePath },
  });

  const snapshot = await reopened.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(snapshot.allowedSourceRatios).toEqual(["9:16"]);
});

test("Storyboard inspection rejects a snapshot assembled across a Project revision change", async () => {
  const projectStore = new ProjectStore();
  const fixture = await createStoryboardFixture({ projectStore });
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const originalReadPrompt =
    projectStore.readEpisodePromptManifest.bind(projectStore);
  let releaseRead!: () => void;
  const readReleased = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let announceRead!: () => void;
  const readCaptured = new Promise<void>((resolve) => {
    announceRead = resolve;
  });
  vi.spyOn(projectStore, "readEpisodePromptManifest").mockImplementationOnce(
    async (episodeId) => {
      const captured = await originalReadPrompt(episodeId);
      announceRead();
      await readReleased;
      return captured;
    },
  );

  const mixedSnapshot = fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const mixedSnapshotAssertion = expect(mixedSnapshot).rejects.toMatchObject({
    code: "project.revision_stale",
    retryable: true,
  });
  await readCaptured;
  await fixture.engine.execute({
    type: "project.image_generation.model.update",
    commandId: "command_update_model_during_storyboard_inspection",
    input: {
      expectedProjectRevision: before.projectRevision,
      model: "jimeng-4.1",
    },
  });
  releaseRead();
  await mixedSnapshotAssertion;

  const current = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(current).toMatchObject({
    projectImageModel: "jimeng-4.1",
    promptManifestRevision: null,
  });
});

test("manual Storyboard approval returns before Prompt Writer and compilation resumes from the approved revision", async () => {
  const fixture = await createStoryboardFixture();
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_storyboard_for_review",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: fixture.rhythm.projectRevision,
      expectedTimelineRevision: fixture.rhythm.timelineRevision,
      approvalMode: "manual",
    },
  });
  const waiting = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(waiting).toMatchObject({
    status: "waiting_approval",
    approvalStatus: "unapproved",
    storyboardRevision: 1,
    promptManifestRevision: null,
  });
  expect(fixture.agentRunner.storyboardRunCount).toBe(1);
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(0);

  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_edit_storyboard_before_approval",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_001",
      expectedProjectRevision: waiting.projectRevision,
      expectedStoryboardRevision: waiting.storyboardRevision!,
      patch: { visualDescription: "审批前确认的首镜画面" },
    },
  });
  const edited = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(edited).toMatchObject({
    status: "waiting_approval",
    approvalStatus: "unapproved",
    storyboardRevision: 2,
    promptManifestRevision: null,
  });
  expect(edited.shots[0]).toMatchObject({
    visualDescription: "审批前确认的首镜画面",
    userEdited: true,
  });

  await fixture.engine.execute({
    type: "episode.storyboard.approve",
    commandId: "command_approve_storyboard_review",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: edited.projectRevision,
      expectedStoryboardRevision: edited.storyboardRevision!,
    },
  });
  const approved = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(approved).toMatchObject({
    status: "compiling_prompts",
    approvalStatus: "approved",
    storyboardRevision: 3,
    promptManifestRevision: null,
  });
  expect(approved.shots[0]).toMatchObject({
    visualDescription: "审批前确认的首镜画面",
    userEdited: true,
  });
  expect(fixture.agentRunner.storyboardRunCount).toBe(1);
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(0);

  await fixture.engine.execute({
    type: "episode.prompts.compile",
    commandId: "command_compile_prompts_after_storyboard_review",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: approved.projectRevision,
    },
  });
  const compiled = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(compiled).toMatchObject({
    status: "ready",
    approvalStatus: "approved",
    storyboardRevision: 3,
    promptManifestRevision: 1,
  });
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(1);
});

test("a failed Storyboard DAG publication never exposes the unpublished first Storyboard", async () => {
  const projectStore = new ProjectStore();
  const fixture = await createStoryboardFixture({ projectStore });
  vi.spyOn(
    projectStore,
    "markEpisodeStoryboardSucceeded",
  ).mockRejectedValueOnce(
    new Error("fixture first Storyboard DAG publication failed"),
  );

  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_fail_first_storyboard_dag_publication",
      input: {
        target: { kind: "storyboard", episodeId: fixture.episodeId },
        expectedProjectRevision: fixture.rhythm.projectRevision,
        expectedTimelineRevision: fixture.rhythm.timelineRevision,
        approvalMode: "manual",
      },
    }),
  ).rejects.toBeInstanceOf(Error);

  const failed = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(failed).toMatchObject({
    status: "failed",
    approvalStatus: null,
    storyboardRevision: null,
    promptManifestRevision: null,
    shots: [],
  });
});

test("a Storyboard publication is not observable until its matching DAG success state is durable", async () => {
  const projectStore = new ProjectStore();
  const fixture = await createStoryboardFixture({ projectStore });
  const originalMarkSucceeded =
    projectStore.markEpisodeStoryboardSucceeded.bind(projectStore);
  let announcePublication!: () => void;
  const publicationStarted = new Promise<void>((resolve) => {
    announcePublication = resolve;
  });
  let releasePublication!: () => void;
  const publicationReleased = new Promise<void>((resolve) => {
    releasePublication = resolve;
  });
  vi.spyOn(
    projectStore,
    "markEpisodeStoryboardSucceeded",
  ).mockImplementationOnce(async (...arguments_) => {
    announcePublication();
    await publicationReleased;
    return originalMarkSucceeded(...arguments_);
  });

  const generation = fixture.engine.execute({
    type: "production.run",
    commandId: "command_observe_atomic_storyboard_publication",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: fixture.rhythm.projectRevision,
      expectedTimelineRevision: fixture.rhythm.timelineRevision,
      approvalMode: "manual",
    },
  });
  await publicationStarted;

  expect(() => projectStore.inspect()).toThrowError(
    expect.objectContaining({
      code: "project.revision_stale",
      retryable: true,
    }),
  );
  await expect(
    fixture.engine.inspect({
      type: "episode.storyboard",
      input: { episodeId: fixture.episodeId },
    }),
  ).rejects.toMatchObject({
    code: "project.revision_stale",
    retryable: true,
  });

  releasePublication();
  await generation;
  await expect(
    fixture.engine.inspect({
      type: "episode.storyboard",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    status: "waiting_approval",
    storyboardRevision: 1,
  });
});

test("a post-commit Storyboard DAG durability error requires reopen instead of rolling back only the manifest", async () => {
  const projectStore = new ProjectStore();
  const fixture = await createStoryboardFixture({ projectStore });
  const originalMarkSucceeded =
    projectStore.markEpisodeStoryboardSucceeded.bind(projectStore);
  vi.spyOn(
    projectStore,
    "markEpisodeStoryboardSucceeded",
  ).mockImplementationOnce(async (...arguments_) => {
    await originalMarkSucceeded(...arguments_);
    throw new Error("fixture DAG directory sync failed after rename");
  });

  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_fail_after_storyboard_dag_commit",
      input: {
        target: { kind: "storyboard", episodeId: fixture.episodeId },
        expectedProjectRevision: fixture.rhythm.projectRevision,
        expectedTimelineRevision: fixture.rhythm.timelineRevision,
        approvalMode: "manual",
      },
    }),
  ).rejects.toMatchObject({ code: "project.recovery_required" });
  await expect(
    fixture.engine.inspect({
      type: "episode.storyboard",
      input: { episodeId: fixture.episodeId },
    }),
  ).rejects.toMatchObject({ code: "project.recovery_required" });

  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_after_storyboard_dag_durability_error",
  });
  const reopened = createProductionEngine({ agentRunner: fixture.agentRunner });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_after_storyboard_dag_durability_error",
    input: { packagePath: fixture.packagePath },
  });
  await expect(
    reopened.inspect({
      type: "episode.storyboard",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toMatchObject({
    status: "waiting_approval",
    storyboardRevision: 1,
  });
});

test("a failed approval DAG publication restores the unapproved Storyboard", async () => {
  const projectStore = new ProjectStore();
  const fixture = await createStoryboardFixture({ projectStore });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_storyboard_before_failed_approval",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: fixture.rhythm.projectRevision,
      expectedTimelineRevision: fixture.rhythm.timelineRevision,
      approvalMode: "manual",
    },
  });
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  vi.spyOn(
    projectStore,
    "markEpisodeStoryboardSucceeded",
  ).mockRejectedValueOnce(new Error("fixture approval DAG publication failed"));

  await expect(
    fixture.engine.execute({
      type: "episode.storyboard.approve",
      commandId: "command_fail_storyboard_approval_dag_publication",
      input: {
        episodeId: fixture.episodeId,
        expectedProjectRevision: before.projectRevision,
        expectedStoryboardRevision: before.storyboardRevision!,
      },
    }),
  ).rejects.toBeInstanceOf(Error);

  const restored = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(restored).toMatchObject({
    status: "waiting_approval",
    approvalStatus: "unapproved",
    storyboardRevision: before.storyboardRevision,
    promptManifestRevision: null,
  });
  expect(restored.shots).toEqual(before.shots);
});

test("a failed Prompt DAG publication never exposes the unpublished Prompt Manifest", async () => {
  const projectStore = new ProjectStore();
  const fixture = await createStoryboardFixture({ projectStore });
  vi.spyOn(
    projectStore,
    "markEpisodePromptCompilationSucceeded",
  ).mockRejectedValueOnce(new Error("fixture Prompt DAG publication failed"));

  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_fail_first_prompt_dag_publication",
      input: {
        target: { kind: "storyboard", episodeId: fixture.episodeId },
        expectedProjectRevision: fixture.rhythm.projectRevision,
        expectedTimelineRevision: fixture.rhythm.timelineRevision,
      },
    }),
  ).rejects.toBeInstanceOf(Error);

  const failed = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(failed).toMatchObject({
    status: "failed",
    approvalStatus: "approved",
    storyboardRevision: 1,
    promptManifestRevision: null,
  });
  expect(failed.shots).toHaveLength(3);
  expect(failed.shots.every((shot) => shot.prompt === undefined)).toBe(true);
});

test("an unapproved Shot save restores its Storyboard authority when the DAG publication fails", async () => {
  const projectStore = new ProjectStore();
  const fixture = await createStoryboardFixture({ projectStore });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_storyboard_for_failed_unapproved_save",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: fixture.rhythm.projectRevision,
      expectedTimelineRevision: fixture.rhythm.timelineRevision,
      approvalMode: "manual",
    },
  });
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  vi.spyOn(
    projectStore,
    "markEpisodeStoryboardSucceeded",
  ).mockRejectedValueOnce(
    new Error("fixture Storyboard DAG publication failed"),
  );

  await expect(
    fixture.engine.execute({
      type: "episode.storyboard.shot.save",
      commandId: "command_fail_unapproved_storyboard_dag_publication",
      input: {
        episodeId: fixture.episodeId,
        shotId: "shot_001",
        expectedProjectRevision: before.projectRevision,
        expectedStoryboardRevision: before.storyboardRevision!,
        patch: { visualDescription: "这次审批前保存必须回滚。" },
      },
    }),
  ).rejects.toMatchObject({ code: "storyboard.save_failed" });

  const restored = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(restored).toMatchObject({
    status: "waiting_approval",
    approvalStatus: "unapproved",
    storyboardRevision: before.storyboardRevision,
    promptManifestRevision: null,
  });
  expect(restored.shots).toEqual(before.shots);
});

test("saving one shot preserves Timeline boundaries and recompiles only its local prompt authority", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_save_storyboard_shot",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: before.projectRevision,
      expectedStoryboardRevision: before.storyboardRevision!,
      patch: {
        visualDescription: "少年在云海前停步。",
        prompt: "仙侠写实漫画，少年停在古朴山门前，云海翻涌",
        negativePrompt: "文字，水印",
        motion: {
          type: "slow_pull_out",
          startCrop: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
          endCrop: { x: 0, y: 0, width: 1, height: 1 },
          easing: "ease_in_out",
        },
      },
    },
  });

  const saved = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(saved).toMatchObject({
    status: "ready",
    storyboardRevision: before.storyboardRevision! + 1,
    promptManifestRevision: before.promptManifestRevision! + 1,
  });
  expect(
    saved.shots.map(({ startFrame, endFrame }) => [startFrame, endFrame]),
  ).toEqual(
    before.shots.map(({ startFrame, endFrame }) => [startFrame, endFrame]),
  );
  expect(saved.shots[0]).toEqual(before.shots[0]);
  expect(saved.shots[2]).toEqual(before.shots[2]);
  expect(saved.shots[1]).toMatchObject({
    id: "shot_002",
    visualDescription: "少年在云海前停步。",
    prompt: "二次元仙侠世界，仙侠写实漫画，少年停在古朴山门前，云海翻涌",
    negativePrompt: "",
    imageModel: "jimeng-5.0-lite",
    userEdited: true,
    motion: { type: "slow_pull_out" },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_reuse_user_edited_storyboard_shot",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: saved.projectRevision,
      expectedTimelineRevision: saved.timelineRevision,
    },
  });
  await expect(
    fixture.engine.inspect({
      type: "episode.storyboard",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toEqual(saved);
  expect(fixture.agentRunner.storyboardRunCount).toBe(1);
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(1);
});

test("saving a semantic Shot edit without a matching prompt edit invalidates the stale Prompt Manifest", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_invalidate_stale_prompt_after_action_edit",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: before.projectRevision,
      expectedStoryboardRevision: before.storyboardRevision!,
      patch: {
        action: "少年突然奔跑穿过山门",
        prompt: before.shots[1]!.prompt!,
        negativePrompt: before.shots[1]!.negativePrompt!,
      },
    },
  });

  const saved = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(saved).toMatchObject({
    storyboardRevision: before.storyboardRevision! + 1,
    promptManifestRevision: null,
  });
  expect(saved.shots[1]).toMatchObject({
    action: "少年突然奔跑穿过山门",
    promptStatus: "missing",
    userEdited: true,
  });
  expect(saved.shots[1]).not.toHaveProperty("prompt");
});

test("semantic Prompt invalidation rebases unchanged Candidate lineages after reopening", async () => {
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  for (const shotId of ["shot_001", "shot_002", "shot_003"]) {
    browser.candidateOrdinalsByShot.set(shotId, [1, 2, 3, 4]);
  }
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  fixture.agentRunner.preserveUnchangedPromptLineages = true;
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_candidates_before_semantic_invalidation",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  let candidatesBefore = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(candidatesBefore.status).toBe("ready");
  const manuallySelected = candidatesBefore.shots[0]!.candidates.find(
    ({ ordinal }) => ordinal === 4,
  )!;
  await fixture.engine.execute({
    type: "episode.images.selection.set",
    commandId: "command_select_candidate_before_semantic_invalidation",
    input: {
      episodeId: fixture.episodeId,
      shotId: candidatesBefore.shots[0]!.shotId,
      generationInputSha256: candidatesBefore.shots[0]!.generationInputSha256,
      candidateId: manuallySelected.id,
      candidateOrdinal: manuallySelected.ordinal,
      candidateArtifactSha256: manuallySelected.sha256,
      expectedProjectRevision: candidatesBefore.projectRevision,
      expectedCandidateManifestRevision:
        candidatesBefore.candidateManifestRevision!,
      expectedSelectionManifestRevision:
        candidatesBefore.selectionManifestRevision!,
    },
  });
  candidatesBefore = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(candidatesBefore.shots[0]!.selection).toMatchObject({
    candidateId: manuallySelected.id,
    mode: "manual",
  });

  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_checkpoint_candidates_for_prompt_regeneration",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: candidatesBefore.projectRevision,
      expectedStoryboardRevision: storyboard.storyboardRevision!,
      patch: { action: "少年突然拔剑冲过山门" },
    },
  });
  const invalidated = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(invalidated.promptManifestRevision).toBeNull();
  const invalidatedManifest = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as {
    episodes: Array<{
      id: string;
      promptManifest?: unknown;
      candidateManifest?: unknown;
      candidateRebaseSource?: {
        relativePath: string;
        sha256: string;
        revision: number;
        promptManifestRevision: number;
        promptManifestSha256: string;
        imageGenerationConfigurationSha256: string;
      };
      selectionManifest?: {
        revision: number;
        candidateManifestRevision: number;
        candidateManifestSha256: string;
      };
    }>;
  };
  const invalidatedEpisode = invalidatedManifest.episodes.find(
    ({ id }) => id === fixture.episodeId,
  )!;
  expect(invalidatedEpisode).not.toHaveProperty("promptManifest");
  expect(invalidatedEpisode).not.toHaveProperty("candidateManifest");
  expect(invalidatedEpisode.candidateRebaseSource).toMatchObject({
    revision: candidatesBefore.candidateManifestRevision,
    promptManifestRevision: candidatesBefore.promptManifestRevision,
  });
  expect(invalidatedEpisode.selectionManifest).toMatchObject({
    revision: candidatesBefore.selectionManifestRevision,
    candidateManifestRevision: candidatesBefore.candidateManifestRevision,
    candidateManifestSha256: invalidatedEpisode.candidateRebaseSource!.sha256,
  });

  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_edit_storyboard_again_before_prompt_regeneration",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: invalidated.projectRevision,
      expectedStoryboardRevision: invalidated.storyboardRevision!,
      patch: { action: "少年突然拔剑跃过山门" },
    },
  });
  const invalidatedAgain = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(invalidatedAgain.promptManifestRevision).toBeNull();
  const invalidatedAgainManifest = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as typeof invalidatedManifest;
  const invalidatedAgainEpisode = invalidatedAgainManifest.episodes.find(
    ({ id }) => id === fixture.episodeId,
  )!;
  expect(invalidatedAgainEpisode.candidateRebaseSource).toEqual(
    invalidatedEpisode.candidateRebaseSource,
  );
  expect(invalidatedAgainEpisode.selectionManifest).toEqual(
    invalidatedEpisode.selectionManifest,
  );

  const promptRunsBeforeReopen = fixture.agentRunner.promptCompilationRunCount;
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_with_candidate_rebase_source",
  });
  const reopened = createProductionEngine({
    agentRunner: fixture.agentRunner,
    browserImageGenerator: browser,
  });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_with_candidate_rebase_source",
    input: { packagePath: fixture.packagePath },
  });
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(
    promptRunsBeforeReopen,
  );
  const reopenedStoryboard = await reopened.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(reopenedStoryboard.promptManifestRevision).toBeNull();

  await reopened.execute({
    type: "production.run",
    commandId: "command_explicitly_regenerate_prompt_from_rebase_source",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: reopenedStoryboard.projectRevision,
      expectedTimelineRevision: reopenedStoryboard.timelineRevision,
    },
  });
  const candidatesAfter = await reopened.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  const beforeByShotId = new Map(
    candidatesBefore.shots.map((shot) => [shot.shotId, shot]),
  );
  const afterByShotId = new Map(
    candidatesAfter.shots.map((shot) => [shot.shotId, shot]),
  );
  for (const shotId of ["shot_001"]) {
    expect(afterByShotId.get(shotId)).toMatchObject({
      generationInputSha256: beforeByShotId.get(shotId)!.generationInputSha256,
      status: "ready",
      candidates: beforeByShotId.get(shotId)!.candidates,
    });
  }
  expect(afterByShotId.get("shot_002")).toMatchObject({
    status: "not_started",
    candidates: [],
  });
  expect(afterByShotId.get("shot_002")!.generationInputSha256).not.toBe(
    beforeByShotId.get("shot_002")!.generationInputSha256,
  );
  expect(afterByShotId.get("shot_003")).toMatchObject({
    status: "not_started",
    candidates: [],
  });
  expect(afterByShotId.get("shot_003")!.generationInputSha256).not.toBe(
    beforeByShotId.get("shot_003")!.generationInputSha256,
  );
  expect(candidatesAfter.candidateManifestRevision).toBe(
    candidatesBefore.candidateManifestRevision! + 1,
  );
  expect(candidatesAfter.shots[0]!.selection).toMatchObject({
    candidateId: manuallySelected.id,
    ordinal: 4,
    mode: "manual",
  });
  expect(candidatesAfter.shots[1]!.selection).toBeNull();
  expect(candidatesAfter.shots[2]!.selection).toBeNull();
  const rebasedDag = JSON.parse(
    await readFile(join(fixture.packagePath, "dag/state.json"), "utf8"),
  ) as {
    nodes: Array<{
      type: string;
      scope: { shotId?: string };
      status: string;
      outputs: Array<{ sha256: string }>;
    }>;
  };
  const statusFor = (type: string, shotId: string) =>
    rebasedDag.nodes.find(
      (node) => node.type === type && node.scope.shotId === shotId,
    )?.status;
  expect(statusFor("images.generate", "shot_001")).toBe("succeeded");
  expect(statusFor("images.generate", "shot_002")).toBe("ready");
  expect(statusFor("images.generate", "shot_003")).toBe("ready");
  expect(statusFor("images.select_default", "shot_001")).toBe("succeeded");
  expect(statusFor("images.select_default", "shot_002")).toBe("pending");
  expect(statusFor("images.select_default", "shot_003")).toBe("pending");
  expect(browser.generateCalls).toHaveLength(9);

  const regeneratedManifest = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as { episodes: Array<{ id: string; candidateRebaseSource?: unknown }> };
  expect(
    regeneratedManifest.episodes.find(({ id }) => id === fixture.episodeId),
  ).not.toHaveProperty("candidateRebaseSource");
});

test("a tampered Candidate rebase source fails closed without blocking new Prompt production", async () => {
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  for (const shotId of ["shot_001", "shot_002", "shot_003"]) {
    browser.candidateOrdinalsByShot.set(shotId, [1, 2, 3, 4]);
  }
  const fixture = await createStoryboardFixture({
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_candidates_before_rebase_tampering",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const candidates = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_checkpoint_candidates_before_rebase_tampering",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: candidates.projectRevision,
      expectedStoryboardRevision: storyboard.storyboardRevision!,
      patch: { action: "少年挥剑冲进山门" },
    },
  });
  const invalidated = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const manifest = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as {
    episodes: Array<{
      id: string;
      candidateRebaseSource?: { relativePath: string };
    }>;
  };
  const source = manifest.episodes.find(
    ({ id }) => id === fixture.episodeId,
  )!.candidateRebaseSource!;

  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_candidate_rebase_tampering",
  });
  await writeFile(
    join(fixture.packagePath, source.relativePath),
    "{}\n",
    "utf8",
  );
  const reopened = createProductionEngine({
    agentRunner: fixture.agentRunner,
    browserImageGenerator: browser,
  });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_with_tampered_candidate_rebase_source",
    input: { packagePath: fixture.packagePath },
  });

  await expect(
    reopened.execute({
      type: "production.run",
      commandId: "command_regenerate_prompt_without_tampered_candidates",
      input: {
        target: { kind: "storyboard", episodeId: fixture.episodeId },
        expectedProjectRevision: invalidated.projectRevision,
        expectedTimelineRevision: invalidated.timelineRevision,
      },
    }),
  ).resolves.toMatchObject({ status: "accepted" });
  const regenerated = await reopened.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(regenerated).toMatchObject({
    status: "ready",
    promptManifestRevision: 1,
  });
  const candidatesAfter = await reopened.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(candidatesAfter.shots).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ shotId: "shot_001", candidates: [] }),
      expect.objectContaining({ shotId: "shot_002", candidates: [] }),
      expect.objectContaining({ shotId: "shot_003", candidates: [] }),
    ]),
  );
  expect(browser.generateCalls).toHaveLength(9);
  const afterManifest = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as { episodes: Array<{ id: string; candidateRebaseSource?: unknown }> };
  expect(
    afterManifest.episodes.find(({ id }) => id === fixture.episodeId),
  ).not.toHaveProperty("candidateRebaseSource");
});

test("Prompt Agent and publication failures retain the Candidate rebase source for an explicit retry", async () => {
  const projectStore = new ProjectStore();
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  for (const shotId of ["shot_001", "shot_002", "shot_003"]) {
    browser.candidateOrdinalsByShot.set(shotId, [1, 2, 3, 4]);
  }
  const fixture = await createStoryboardFixture({
    projectStore,
    browserImageGenerator: browser,
  });
  fixture.agentRunner.preserveUnchangedPromptLineages = true;
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_candidates_before_prompt_failures",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const candidatesBefore = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_checkpoint_candidates_before_prompt_failures",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: candidatesBefore.projectRevision,
      expectedStoryboardRevision: storyboard.storyboardRevision!,
      patch: { action: "少年纵身穿过山门" },
    },
  });
  const invalidated = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const readRebaseSource = async () => {
    const manifest = JSON.parse(
      await readFile(join(fixture.packagePath, "project.json"), "utf8"),
    ) as {
      episodes: Array<{
        id: string;
        promptManifest?: unknown;
        candidateManifest?: unknown;
        candidateRebaseSource?: unknown;
      }>;
    };
    return manifest.episodes.find(({ id }) => id === fixture.episodeId)!;
  };
  const sourceBefore = (await readRebaseSource()).candidateRebaseSource;
  expect(sourceBefore).toBeDefined();

  fixture.agentRunner.failPromptCompilationRunAt = 2;
  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_fail_prompt_agent_with_candidate_checkpoint",
      input: {
        target: { kind: "storyboard", episodeId: fixture.episodeId },
        expectedProjectRevision: invalidated.projectRevision,
        expectedTimelineRevision: invalidated.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({ code: "prompts.failed" });
  expect(await readRebaseSource()).toMatchObject({
    candidateRebaseSource: sourceBefore,
  });
  expect(await readRebaseSource()).not.toHaveProperty("promptManifest");

  vi.spyOn(projectStore, "persistEpisodePromptManifest").mockRejectedValueOnce(
    new Error("fixture Prompt publication failed"),
  );
  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_fail_prompt_publication_with_candidate_checkpoint",
      input: {
        target: { kind: "storyboard", episodeId: fixture.episodeId },
        expectedProjectRevision: invalidated.projectRevision,
        expectedTimelineRevision: invalidated.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({ code: "prompts.failed" });
  expect(await readRebaseSource()).toMatchObject({
    candidateRebaseSource: sourceBefore,
  });
  expect(await readRebaseSource()).not.toHaveProperty("promptManifest");

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_retry_prompt_publication_from_candidate_checkpoint",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: invalidated.projectRevision,
      expectedTimelineRevision: invalidated.timelineRevision,
    },
  });
  const candidatesAfter = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  const beforeByShotId = new Map(
    candidatesBefore.shots.map((shot) => [shot.shotId, shot]),
  );
  expect(
    candidatesAfter.shots.find(({ shotId }) => shotId === "shot_001"),
  ).toMatchObject({
    status: "ready",
    candidates: beforeByShotId.get("shot_001")!.candidates,
  });
  for (const shotId of ["shot_002", "shot_003"]) {
    expect(
      candidatesAfter.shots.find((shot) => shot.shotId === shotId),
    ).toMatchObject({ status: "not_started", candidates: [] });
  }
  expect(await readRebaseSource()).not.toHaveProperty("candidateRebaseSource");
  expect(browser.generateCalls).toHaveLength(9);
});

test("a semantic Shot edit cannot silently discard a saved user Prompt override", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const generated = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_save_prompt_override_before_semantic_edit",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: generated.projectRevision,
      expectedStoryboardRevision: generated.storyboardRevision!,
      patch: {
        prompt: "用户唯一的第二镜提示词",
        negativePrompt: "用户唯一的第二镜反向提示词",
      },
    },
  });
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await expect(
    fixture.engine.execute({
      type: "episode.storyboard.shot.save",
      commandId: "command_reject_semantic_edit_with_stale_prompt_override",
      input: {
        episodeId: fixture.episodeId,
        shotId: "shot_002",
        expectedProjectRevision: before.projectRevision,
        expectedStoryboardRevision: before.storyboardRevision!,
        patch: {
          action: "少年快速奔跑穿过山门",
          prompt: before.shots[1]!.prompt!,
          negativePrompt: before.shots[1]!.negativePrompt!,
        },
      },
    }),
  ).rejects.toMatchObject({
    code: "storyboard.prompt_update_required",
    retryable: true,
  });
  await expect(
    fixture.engine.inspect({
      type: "episode.storyboard",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toEqual(before);
});

test("a legacy negative Prompt edit is discarded and regeneration keeps the active negative Prompt empty", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_save_action_with_negative_prompt_override",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: before.projectRevision,
      expectedStoryboardRevision: before.storyboardRevision!,
      patch: {
        action: "少年拔剑冲过山门",
        negativePrompt: "用户保留的反向约束",
      },
    },
  });
  const stale = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(stale.promptManifestRevision).toBeNull();
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_regenerate_prompt_with_negative_override",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: stale.projectRevision,
      expectedTimelineRevision: stale.timelineRevision,
    },
  });
  const regenerated = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(regenerated.shots[1]).toMatchObject({
    action: "少年拔剑冲过山门",
    negativePrompt: "",
    userEdited: true,
  });
  expect(regenerated.shots[1]!.prompt).toContain("动作：少年拔剑冲过山门");
});

test("a failed Shot save restores an uncertain paid submission checkpoint", async () => {
  const projectStore = new ProjectStore();
  const browser = new RecoveryRequiredBrowserGenerator();
  const fixture = await createStoryboardFixture({
    projectStore,
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const storyboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_create_paid_checkpoint_before_failed_shot_save",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: storyboard.projectRevision,
      expectedPromptManifestRevision: storyboard.promptManifestRevision!,
    },
  });
  const waitingBefore = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(waitingBefore).toMatchObject({
    status: "waiting_for_user",
    interaction: { kind: "recovery_required", shotId: "shot_001" },
    shots: [
      { shotId: "shot_001", status: "waiting_for_user", attempts: 1 },
      { shotId: "shot_002", status: "not_started", attempts: 0 },
      { shotId: "shot_003", status: "not_started", attempts: 0 },
    ],
  });
  vi.spyOn(projectStore, "persistEpisodePromptManifest").mockRejectedValueOnce(
    new Error("fixture Prompt publication failed with paid checkpoint"),
  );

  await expect(
    fixture.engine.execute({
      type: "episode.storyboard.shot.save",
      commandId: "command_fail_shot_save_with_paid_checkpoint",
      input: {
        episodeId: fixture.episodeId,
        shotId: "shot_002",
        expectedProjectRevision: waitingBefore.projectRevision,
        expectedStoryboardRevision: storyboard.storyboardRevision!,
        patch: { prompt: "新的第二镜提示词，剑光照亮山门石阶" },
      },
    }),
  ).rejects.toMatchObject({ code: "prompts.failed" });

  const waitingAfter = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(waitingAfter).toMatchObject({
    status: waitingBefore.status,
    promptManifestRevision: waitingBefore.promptManifestRevision,
    candidateManifestRevision: waitingBefore.candidateManifestRevision,
    shots: waitingBefore.shots,
    interaction: waitingBefore.interaction,
  });
});

test("a Prompt Manifest persistence failure restores the previous Storyboard Prompt and Candidate authorities", async () => {
  const projectStore = new ProjectStore();
  const browser = new CandidateFixtureBrowserGenerator();
  browser.humanReady = true;
  browser.requiresShotOneVerification = false;
  browser.failsFirstShotTwoAttempt = false;
  for (const shotId of ["shot_001", "shot_002", "shot_003"]) {
    browser.candidateOrdinalsByShot.set(shotId, [1, 2, 3, 4]);
  }
  const fixture = await createStoryboardFixture({
    projectStore,
    browserImageGenerator: browser,
  });
  await generateStoryboard(fixture);
  const generated = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_save_prompt_before_failed_shot_save",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_001",
      expectedProjectRevision: generated.projectRevision,
      expectedStoryboardRevision: generated.storyboardRevision!,
      patch: { prompt: "用户锁定的第一镜，少年立于山门晨雾之中" },
    },
  });
  const candidateReadyStoryboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_candidates_before_failed_shot_save",
    input: {
      target: { kind: "candidate_images", episodeId: fixture.episodeId },
      expectedProjectRevision: candidateReadyStoryboard.projectRevision,
      expectedPromptManifestRevision:
        candidateReadyStoryboard.promptManifestRevision!,
    },
  });
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const candidatesBefore = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(candidatesBefore.status).toBe("ready");
  const manifestBefore = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as {
    episodes: Array<{
      id: string;
      storyboard?: { relativePath: string; sha256: string; revision: number };
      promptManifest?: {
        relativePath: string;
        sha256: string;
        revision: number;
      };
      candidateManifest?: {
        relativePath: string;
        sha256: string;
        revision: number;
        promptManifestRevision: number;
        promptManifestSha256: string;
        imageGenerationConfigurationSha256: string;
      };
      selectionManifest?: {
        relativePath: string;
        sha256: string;
        revision: number;
        candidateManifestRevision: number;
        candidateManifestSha256: string;
      };
    }>;
  };
  const refsBefore = structuredClone(
    manifestBefore.episodes.find(({ id }) => id === fixture.episodeId)!,
  );
  vi.spyOn(projectStore, "persistEpisodePromptManifest").mockRejectedValueOnce(
    new Error("fixture prompt manifest persistence failed"),
  );

  await expect(
    fixture.engine.execute({
      type: "episode.storyboard.shot.save",
      commandId: "command_fail_prompt_manifest_during_shot_save",
      input: {
        episodeId: fixture.episodeId,
        shotId: "shot_002",
        expectedProjectRevision: before.projectRevision,
        expectedStoryboardRevision: before.storyboardRevision!,
        patch: {
          visualDescription: "这次保存必须整体回滚。",
          prompt: "这次新的第二镜提示词也必须整体回滚",
        },
      },
    }),
  ).rejects.toMatchObject({ code: "prompts.failed", retryable: true });

  const restored = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(restored).toMatchObject({
    status: "ready",
    storyboardRevision: before.storyboardRevision,
    promptManifestRevision: before.promptManifestRevision,
  });
  expect(restored.shots).toEqual(before.shots);
  expect(restored.shots[0]!.prompt).toBe(
    "二次元仙侠世界，用户锁定的第一镜，少年立于山门晨雾之中",
  );
  const candidatesAfter = await fixture.engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: fixture.episodeId },
  });
  expect(candidatesAfter).toMatchObject({
    candidateManifestRevision: candidatesBefore.candidateManifestRevision,
    status: "ready",
    shots: candidatesBefore.shots,
  });
  const manifestAfter = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as typeof manifestBefore;
  expect(
    manifestAfter.episodes.find(({ id }) => id === fixture.episodeId),
  ).toMatchObject(refsBefore);
  expect(
    manifestAfter.episodes.find(({ id }) => id === fixture.episodeId)!
      .candidateManifest,
  ).toEqual(refsBefore.candidateManifest);
  expect(
    manifestAfter.episodes.find(({ id }) => id === fixture.episodeId)!
      .selectionManifest,
  ).toEqual(refsBefore.selectionManifest);
});

test("a delayed failed Shot save never rolls back a newer successful authority", async () => {
  const projectStore = new ProjectStore();
  const fixture = await createStoryboardFixture({ projectStore });
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const originalPersistPromptManifest =
    projectStore.persistEpisodePromptManifest.bind(projectStore);
  let unblockFirstPersistence!: () => void;
  const firstPersistenceBlocked = new Promise<void>((resolve) => {
    unblockFirstPersistence = resolve;
  });
  let announceFirstPersistence!: () => void;
  const firstPersistenceEntered = new Promise<void>((resolve) => {
    announceFirstPersistence = resolve;
  });
  let persistenceCount = 0;
  vi.spyOn(projectStore, "persistEpisodePromptManifest").mockImplementation(
    async (document, projectRevision, storyboardRevision, inputHashes) => {
      persistenceCount += 1;
      if (persistenceCount === 1) {
        announceFirstPersistence();
        await firstPersistenceBlocked;
        throw new Error("fixture delayed Prompt persistence failed");
      }
      return originalPersistPromptManifest(
        document,
        projectRevision,
        storyboardRevision,
        inputHashes,
      );
    },
  );

  const delayedSave = fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_delay_failed_storyboard_shot_save",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_001",
      expectedProjectRevision: before.projectRevision,
      expectedStoryboardRevision: before.storyboardRevision!,
      patch: {
        visualDescription: "延迟失败的保存不得回滚新版本。",
        prompt: "延迟失败的新提示词",
      },
    },
  });
  await firstPersistenceEntered;
  const delayedPublished = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_save_newer_storyboard_while_old_save_waits",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_003",
      expectedProjectRevision: delayedPublished.projectRevision,
      expectedStoryboardRevision: delayedPublished.storyboardRevision!,
      patch: { visualDescription: "稍后成功的新版本必须保留。" },
    },
  });
  const newerStoryboard = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_compile_newer_prompt_while_old_save_waits",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: newerStoryboard.projectRevision,
      expectedTimelineRevision: newerStoryboard.timelineRevision,
    },
  });
  const newerReady = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(newerReady.shots[2]!.visualDescription).toBe(
    "稍后成功的新版本必须保留。",
  );

  unblockFirstPersistence();
  await expect(delayedSave).rejects.toMatchObject({
    code: "project.recovery_required",
  });
  await expect(
    fixture.engine.inspect({
      type: "episode.storyboard",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toEqual(newerReady);
});

test("saving only a motion type cannot persist crops with the opposite zoom direction", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const originalMotion = before.shots[0]!.motion;

  await expect(
    fixture.engine.execute({
      type: "episode.storyboard.shot.save",
      commandId: "command_reject_incoherent_storyboard_motion_type",
      input: {
        episodeId: fixture.episodeId,
        shotId: before.shots[0]!.id,
        expectedProjectRevision: before.projectRevision,
        expectedStoryboardRevision: before.storyboardRevision!,
        patch: {
          motion: {
            ...originalMotion,
            type: "slow_pull_out",
          },
        },
      },
    }),
  ).rejects.toMatchObject({ code: "storyboard.semantic_invalid" });

  await expect(
    fixture.engine.inspect({
      type: "episode.storyboard",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toEqual(before);
});

test("editing one Shot time atomically moves its two shared boundaries", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_save_storyboard_shot_time",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: before.projectRevision,
      expectedStoryboardRevision: before.storyboardRevision!,
      patch: { startFrame: 120, endFrame: 210 },
    },
  });

  const saved = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(
    saved.shots.map(({ startFrame, endFrame }) => [startFrame, endFrame]),
  ).toEqual([
    [0, 120],
    [120, 210],
    [210, 300],
  ]);
  expect(saved).toMatchObject({
    status: "ready",
    storyboardRevision: before.storyboardRevision! + 1,
    promptManifestRevision: before.promptManifestRevision! + 1,
  });
  expect(saved.shots[1]).toMatchObject({ id: "shot_002", userEdited: true });
  expect(saved.shots.map(({ prompt }) => prompt)).toEqual(
    before.shots.map(({ prompt }) => prompt),
  );
});

test("editing one Shot time rejects a boundary that would empty its neighbor", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  await expect(
    fixture.engine.execute({
      type: "episode.storyboard.shot.save",
      commandId: "command_reject_empty_neighbor_storyboard_time",
      input: {
        episodeId: fixture.episodeId,
        shotId: "shot_002",
        expectedProjectRevision: before.projectRevision,
        expectedStoryboardRevision: before.storyboardRevision!,
        patch: { startFrame: 0 },
      },
    }),
  ).rejects.toMatchObject({ code: "storyboard.patch_invalid" });
  await expect(
    fixture.engine.inspect({
      type: "episode.storyboard",
      input: { episodeId: fixture.episodeId },
    }),
  ).resolves.toEqual(before);
});

test("retrying one shot keeps every other shot stable while auditing fresh Agent runs", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const readStoredStoryboard = async () => {
    const project = JSON.parse(
      await readFile(join(fixture.packagePath, "project.json"), "utf8"),
    ) as {
      episodes: Array<{ id: string; storyboard?: { relativePath: string } }>;
    };
    const reference = project.episodes.find(
      ({ id }) => id === fixture.episodeId,
    )!.storyboard!;
    return JSON.parse(
      await readFile(join(fixture.packagePath, reference.relativePath), "utf8"),
    ) as { agentRunId: string; agentRunIds?: string[] };
  };
  const storedBefore = await readStoredStoryboard();

  await fixture.engine.execute({
    type: "episode.storyboard.shot.retry",
    commandId: "command_retry_storyboard_shot",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: before.projectRevision,
      expectedStoryboardRevision: before.storyboardRevision!,
    },
  });

  const retried = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(retried).toMatchObject({
    status: "ready",
    storyboardRevision: before.storyboardRevision! + 1,
    promptManifestRevision: before.promptManifestRevision! + 1,
  });
  expect(retried.shots[0]).toEqual(before.shots[0]);
  expect(retried.shots[2]).toEqual(before.shots[2]);
  expect(retried.shots[1]).toMatchObject({
    id: "shot_002",
    visualDescription: "shot_002 第 2 次生成的画面描述",
    userEdited: false,
  });
  expect(retried.shots[1]!.prompt).toMatch(
    /^二次元仙侠世界，延续上一个画面，shot_002 第 2 次生成的画面描述；/u,
  );
  expect(
    retried.shots.map(({ startFrame, endFrame }) => [startFrame, endFrame]),
  ).toEqual(
    before.shots.map(({ startFrame, endFrame }) => [startFrame, endFrame]),
  );
  expect(fixture.agentRunner.storyboardRunCount).toBe(2);
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(2);
  const storedAfter = await readStoredStoryboard();
  expect(storedAfter.agentRunIds).toEqual([
    ...(storedBefore.agentRunIds ?? [storedBefore.agentRunId]),
    storedAfter.agentRunId,
  ]);
});

test("retrying one shot accepts a fresh Agent Shot id for the locked frame range", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  fixture.agentRunner.replaceRetriedShotId = true;

  await fixture.engine.execute({
    type: "episode.storyboard.shot.retry",
    commandId: "command_retry_storyboard_shot_with_fresh_id",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: before.projectRevision,
      expectedStoryboardRevision: before.storyboardRevision!,
    },
  });

  const retried = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(retried.shots[0]).toEqual(before.shots[0]);
  expect(retried.shots[2]).toEqual(before.shots[2]);
  expect(retried.shots[1]).toMatchObject({
    id: "shot_002",
    visualDescription: "shot_retry_candidate_002 第 2 次生成的画面描述",
  });
  expect(retried.shots[1]!.prompt).toMatch(
    /^二次元仙侠世界，延续上一个画面，shot_retry_candidate_002 第 2 次生成的画面描述；/u,
  );
  expect(fixture.agentRunner.storyboardTaskContexts.at(-1)).toMatchObject({
    retryTarget: {
      shotId: "shot_002",
      startFrame: 90,
      endFrame: 240,
    },
  });
});

test("creative-only Storyboard inference can retry one locked Shot", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  fixture.agentRunner.returnCreativeStoryboardInference = true;

  await fixture.engine.execute({
    type: "episode.storyboard.shot.retry",
    commandId: "command_retry_storyboard_shot_from_creative_inference",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_002",
      expectedProjectRevision: before.projectRevision,
      expectedStoryboardRevision: before.storyboardRevision!,
    },
  });

  const retried = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(retried).toMatchObject({ status: "ready" });
  expect(retried.shots[1]).toMatchObject({
    id: "shot_002",
    startFrame: before.shots[1]!.startFrame,
    endFrame: before.shots[1]!.endFrame,
    narrationSegmentIds: before.shots[1]!.narrationSegmentIds,
  });
});

test("retrying a Shot in a narration gap keeps its referenced narration context", async () => {
  const fixture = await createStoryboardFixture({
    narrationCoverageRatio: 0.2,
  });
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(before.shots[1]).toMatchObject({
    id: "shot_002",
    startFrame: 90,
    endFrame: 240,
  });

  await expect(
    fixture.engine.execute({
      type: "episode.storyboard.shot.retry",
      commandId: "command_retry_storyboard_shot_in_narration_gap",
      input: {
        episodeId: fixture.episodeId,
        shotId: "shot_002",
        expectedProjectRevision: before.projectRevision,
        expectedStoryboardRevision: before.storyboardRevision!,
      },
    }),
  ).resolves.toBeDefined();
  expect(fixture.agentRunner.storyboardTaskContexts.at(-1)).toMatchObject({
    retryTarget: { shotId: "shot_002", startFrame: 90, endFrame: 240 },
    window: {
      narrationSegments: [
        { id: before.shots[1]!.narrationSegmentIds[0], endFrame: 60 },
      ],
    },
  });
});

test("retrying one shot rejects the old id when its Agent result leaves the locked frame range", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  fixture.agentRunner.misalignRetriedShotWithOriginalId = true;

  await expect(
    fixture.engine.execute({
      type: "episode.storyboard.shot.retry",
      commandId: "command_reject_misaligned_retry_with_original_id",
      input: {
        episodeId: fixture.episodeId,
        shotId: "shot_002",
        expectedProjectRevision: before.projectRevision,
        expectedStoryboardRevision: before.storyboardRevision!,
      },
    }),
  ).rejects.toMatchObject({ code: "storyboard.retry_invalid" });
  const failed = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(failed.status).toBe("failed");
  expect(failed.shots).toEqual(before.shots);
});

test("a failed Shot retry preserves the last authority and exposes a retryable Storyboard problem", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  fixture.agentRunner.failStoryboardRunAt = 2;

  await expect(
    fixture.engine.execute({
      type: "episode.storyboard.shot.retry",
      commandId: "command_fail_storyboard_shot_retry",
      input: {
        episodeId: fixture.episodeId,
        shotId: "shot_002",
        expectedProjectRevision: before.projectRevision,
        expectedStoryboardRevision: before.storyboardRevision!,
      },
    }),
  ).rejects.toMatchObject({ code: "storyboard.failed", retryable: true });
  const failed = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  expect(failed).toMatchObject({
    status: "failed",
    storyboardRevision: before.storyboardRevision,
    promptManifestRevision: before.promptManifestRevision,
    problem: {
      code: "storyboard.failed",
      messageKey: "storyboard.failed",
      retryable: true,
    },
  });
  expect(failed.shots).toEqual(before.shots);
});

test("a Prompt Writer failure during Shot retry restores the complete previous authorities", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const generated = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "episode.storyboard.shot.save",
    commandId: "command_save_prompt_before_failed_retry",
    input: {
      episodeId: fixture.episodeId,
      shotId: "shot_001",
      expectedProjectRevision: generated.projectRevision,
      expectedStoryboardRevision: generated.storyboardRevision!,
      patch: { prompt: "用户锁定的第一镜，少年迎着晨光踏上石阶" },
    },
  });
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  fixture.agentRunner.failPromptCompilationRunAt = 2;

  await expect(
    fixture.engine.execute({
      type: "episode.storyboard.shot.retry",
      commandId: "command_fail_prompt_writer_during_shot_retry",
      input: {
        episodeId: fixture.episodeId,
        shotId: "shot_002",
        expectedProjectRevision: before.projectRevision,
        expectedStoryboardRevision: before.storyboardRevision!,
      },
    }),
  ).rejects.toMatchObject({ code: "prompts.failed", retryable: true });

  const restored = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(restored).toMatchObject({
    status: "ready",
    storyboardRevision: before.storyboardRevision,
    promptManifestRevision: before.promptManifestRevision,
  });
  expect(restored.shots).toEqual(before.shots);
  expect(restored.shots[0]!.prompt).toBe(
    "二次元仙侠世界，用户锁定的第一镜，少年迎着晨光踏上石阶",
  );
});

test("a repeated Prompt failure during Shot retry restores a Storyboard that never had a Prompt Manifest", async () => {
  const fixture = await createStoryboardFixture();
  fixture.agentRunner.failPromptCompilationRunAt = 1;
  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_fail_initial_prompt_before_shot_retry",
      input: {
        target: { kind: "storyboard", episodeId: fixture.episodeId },
        expectedProjectRevision: fixture.rhythm.projectRevision,
        expectedTimelineRevision: fixture.rhythm.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({ code: "prompts.failed", retryable: true });
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(before).toMatchObject({
    status: "failed",
    approvalStatus: "approved",
    storyboardRevision: 1,
    promptManifestRevision: null,
  });
  fixture.agentRunner.failPromptCompilationRunAt = 2;

  await expect(
    fixture.engine.execute({
      type: "episode.storyboard.shot.retry",
      commandId: "command_fail_prompt_again_during_shot_retry",
      input: {
        episodeId: fixture.episodeId,
        shotId: "shot_002",
        expectedProjectRevision: before.projectRevision,
        expectedStoryboardRevision: before.storyboardRevision!,
      },
    }),
  ).rejects.toMatchObject({ code: "prompts.failed", retryable: true });

  const restored = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(restored).toMatchObject({
    storyboardRevision: before.storyboardRevision,
    promptManifestRevision: null,
  });
  expect(
    restored.shots.map(({ promptStatus: _promptStatus, ...shot }) => shot),
  ).toEqual(
    before.shots.map(({ promptStatus: _promptStatus, ...shot }) => shot),
  );
  expect(
    restored.shots.every(({ promptStatus }) => promptStatus === "missing"),
  ).toBe(true);
});

test("Shot retry never republishes a previous Prompt CAS that changed during the Agent run", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  const projectBefore = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as {
    episodes: Array<{
      id: string;
      promptManifest?: { relativePath: string };
    }>;
  };
  const previousPromptPath = projectBefore.episodes.find(
    ({ id }) => id === fixture.episodeId,
  )!.promptManifest!.relativePath;
  fixture.agentRunner.failPromptCompilationRunAt = 2;
  fixture.agentRunner.beforeFailedPromptCompilation = () =>
    writeFile(
      join(fixture.packagePath, previousPromptPath),
      '{"changed":"outside-authority"}\n',
      "utf8",
    );

  await expect(
    fixture.engine.execute({
      type: "episode.storyboard.shot.retry",
      commandId: "command_reject_changed_prompt_cas_restore",
      input: {
        episodeId: fixture.episodeId,
        shotId: "shot_002",
        expectedProjectRevision: before.projectRevision,
        expectedStoryboardRevision: before.storyboardRevision!,
      },
    }),
  ).rejects.toMatchObject({ code: "project.recovery_required" });

  const projectAfter = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as {
    episodes: Array<{
      id: string;
      storyboard?: { revision: number };
      promptManifest?: { relativePath: string };
    }>;
  };
  const episodeAfter = projectAfter.episodes.find(
    ({ id }) => id === fixture.episodeId,
  )!;
  expect(episodeAfter.storyboard?.revision).toBe(
    before.storyboardRevision! + 1,
  );
  expect(episodeAfter.promptManifest).toBeUndefined();
});

test("reopening the project restores the active Storyboard and Prompt Manifest without rerunning Agents", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_storyboard_before_reopen",
  });

  const reopened = createProductionEngine({
    agentRunner: fixture.agentRunner,
  });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_storyboard_project",
    input: { packagePath: fixture.packagePath },
  });
  const restored = await reopened.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });

  expect(restored).toEqual(before);
  expect(fixture.agentRunner.storyboardRunCount).toBe(1);
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(1);
});

test("a changed local Agent runtime reopens the old Storyboard as stale and regenerates both authorities", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const before = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_storyboard_before_runtime_change",
  });
  fixture.agentRunner.storyboardExecutionFingerprint = "9".repeat(64);
  fixture.agentRunner.promptExecutionFingerprint = "a".repeat(64);

  const reopened = createProductionEngine({
    agentRunner: fixture.agentRunner,
  });
  engines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_storyboard_with_changed_runtime",
    input: { packagePath: fixture.packagePath },
  });
  const stale = await reopened.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(stale).toMatchObject({
    status: "stale",
    storyboardRevision: before.storyboardRevision,
    promptManifestRevision: before.promptManifestRevision,
  });
  expect(stale.shots).toEqual(before.shots);
  expect(fixture.agentRunner.storyboardRunCount).toBe(1);
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(1);

  await reopened.execute({
    type: "production.run",
    commandId: "command_regenerate_storyboard_for_changed_runtime",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: stale.projectRevision,
      expectedTimelineRevision: stale.timelineRevision,
    },
  });
  const regenerated = await reopened.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(regenerated.status).toBe("ready");
  expect(fixture.agentRunner.storyboardRunCount).toBe(2);
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(2);
});

test("a changed Beat Map deterministically invalidates and regenerates Storyboard and Prompt inputs", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const ready = await fixture.engine.inspect({
    type: "episode.bgm",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "episode.bgm.plan.save",
    commandId: "command_change_storyboard_beat_map",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: ready.projectRevision,
      expectedTimelineRevision: ready.timelineRevision,
      plan: {
        snapToleranceFrames: ready.snapToleranceFrames,
        ducking: ready.ducking,
        clips: ready.clips.map((clip) => ({ ...clip, gainDb: -17 })),
      },
    },
  });
  const staleRhythm = await fixture.engine.inspect({
    type: "episode.bgm",
    input: { episodeId: fixture.episodeId },
  });
  expect(staleRhythm.roughMix).toBeNull();
  await fixture.engine.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_regenerate_storyboard_rough_mix",
    input: {
      episodeId: fixture.episodeId,
      expectedProjectRevision: staleRhythm.projectRevision,
      expectedTimelineRevision: staleRhythm.timelineRevision,
      snapToleranceFrames: staleRhythm.snapToleranceFrames,
    },
  });
  const refreshedRhythm = await fixture.engine.inspect({
    type: "episode.bgm",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_regenerate_storyboard_after_beat_map_change",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: refreshedRhythm.projectRevision,
      expectedTimelineRevision: refreshedRhythm.timelineRevision,
    },
  });

  const regenerated = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(regenerated.status).toBe("ready");
  expect(fixture.agentRunner.storyboardRunCount).toBe(2);
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(2);
});

test("a changed Character identity deterministically invalidates downstream Storyboard prompts", async () => {
  const fixture = await createStoryboardFixture();
  await generateStoryboard(fixture);
  const catalog = await fixture.engine.inspect({
    type: "source.character_designs",
    input: { sourceId: fixture.sourceId },
  });
  const project = await fixture.engine.inspect({ type: "project.snapshot" });
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_change_storyboard_character_identity",
    input: {
      sourceId: fixture.sourceId,
      expectedProjectRevision: project.revision,
      expectedCatalogRevision: catalog.catalog!.revision,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_storyboard_hero",
        identityPrompt: "少年，朴素青布短衫，高束发，眼神坚定",
      },
    },
  });
  const changedCatalog = await fixture.engine.inspect({
    type: "source.character_designs",
    input: { sourceId: fixture.sourceId },
  });
  const afterIdentityEdit = await fixture.engine.inspect({
    type: "project.snapshot",
  });
  const timelineBeforeApproval = await fixture.engine.inspect({
    type: "episode.timeline_review",
    input: { episodeId: fixture.episodeId },
  });
  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_reject_unapproved_storyboard_identity",
      input: {
        target: { kind: "storyboard", episodeId: fixture.episodeId },
        expectedProjectRevision: afterIdentityEdit.revision,
        expectedTimelineRevision: timelineBeforeApproval.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({ code: "storyboard.inputs_required" });
  expect(fixture.agentRunner.storyboardRunCount).toBe(1);
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(1);
  await fixture.engine.execute({
    type: "characters.catalog.change",
    commandId: "command_reapprove_storyboard_character_identity",
    input: {
      sourceId: fixture.sourceId,
      expectedProjectRevision: afterIdentityEdit.revision,
      expectedCatalogRevision: changedCatalog.catalog!.revision,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_storyboard_hero",
        approvalStatus: "approved",
      },
    },
  });
  const changedProject = await fixture.engine.inspect({
    type: "project.snapshot",
  });
  const timeline = await fixture.engine.inspect({
    type: "episode.timeline_review",
    input: { episodeId: fixture.episodeId },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_regenerate_storyboard_after_character_change",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: changedProject.revision,
      expectedTimelineRevision: timeline.timelineRevision,
    },
  });

  const regenerated = await fixture.engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: fixture.episodeId },
  });
  expect(regenerated.status).toBe("ready");
  expect(fixture.agentRunner.storyboardRunCount).toBe(2);
  expect(fixture.agentRunner.promptCompilationRunCount).toBe(2);
});

async function createStoryboardFixture(
  options: {
    projectStore?: ProjectStore;
    browserImageGenerator?: BrowserImageGenerator;
    renderAdapter?: RenderAdapter;
    spokenText?: string;
    narrationSentences?: string[];
    useAllNarrationSegments?: boolean;
    narrationOnly?: boolean;
    durationFrames?: number;
    narrationCoverageRatio?: number;
    useWindowLocalShotIds?: boolean;
  } = {},
) {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-storyboard-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "分镜提示词.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  const bgmPath = join(rootPath, "节拍.wav");
  const spokenText = options.spokenText ?? "少年踏入山门，抬头看见云海翻涌。";
  const durationFrames = options.durationFrames ?? 300;
  const durationMilliseconds = Math.round((durationFrames / 30) * 1_000);
  await writeFile(sourcePath, `【正文】：\n${spokenText}`, "utf8");
  await writeFile(bgmPath, deterministicWaveFixture(durationFrames));

  const narrationSentences = options.narrationSentences ?? [spokenText];
  const agentRunner = new StoryboardFixtureAgentRunner(
    spokenText,
    options.useAllNarrationSegments ?? false,
    options.useWindowLocalShotIds ?? false,
  );
  const bgmAdapter: BgmAdapter = {
    analysisVersion: "storyboard-fixture-analysis-v1",
    async analyze() {
      return {
        durationFrames,
        sampleRateHz: 8_000,
        channels: 1,
        bpm: 120,
        integratedLoudnessLufs: -18,
        waveform: [0.1, 0.6, 1, 0.4],
        beats: [
          { frame: 0, strength: 1, kind: "downbeat" },
          { frame: 90, strength: 0.8, kind: "beat" },
          { frame: 240, strength: 0.9, kind: "beat" },
        ],
        sections: [
          {
            startFrame: 0,
            endFrame: durationFrames,
            energy: 0.6,
            label: "推进",
          },
        ],
      };
    },
    async renderRoughMix(input) {
      const audioBytes = deterministicWaveFixture(
        input.durationFrames,
        48_000,
        2,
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
  const engine = createProductionEngine({
    ...(options.projectStore === undefined
      ? {}
      : { projectStore: options.projectStore }),
    agentRunner,
    narrationAdapter: new FakeAsyncNarrationAdapter([
      {
        taskId: "task_storyboard_fixture",
        fileId: "file_storyboard_fixture",
        processingQueries: 0,
        artifact: {
          audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
          mediaType: "audio/mpeg",
          durationMilliseconds,
          sampleRateHz: 32_000,
          channels: 1,
          sentenceTimings: narrationSentences.map((text, index) => ({
            id: `sentence_storyboard_fixture_${index + 1}`,
            text,
            startMilliseconds: Math.floor(
              (durationMilliseconds * index) / narrationSentences.length,
            ),
            endMilliseconds: Math.floor(
              ((durationMilliseconds * (index + 1)) /
                narrationSentences.length) *
                (options.narrationCoverageRatio ?? 1),
            ),
          })),
        },
      },
    ]),
    narrationPollIntervalMs: 1,
    bgmAdapter,
    ...(options.browserImageGenerator === undefined
      ? {}
      : { browserImageGenerator: options.browserImageGenerator }),
    ...(options.renderAdapter === undefined
      ? {}
      : { renderAdapter: options.renderAdapter }),
  });
  engines.push(engine);

  await engine.execute({
    type: "project.create",
    commandId: "command_create_storyboard_fixture",
    input: {
      packagePath,
      title: "分镜提示词",
      primaryAspectRatio: "9:16",
    },
  });
  const created = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_storyboard_source",
    input: { sourcePath, expectedProjectRevision: created.revision },
  });
  const source = (await engine.inspect({ type: "project.sources" }))
    .sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_storyboard_source",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  await engine.execute({
    type: "production.run",
    commandId: "command_design_storyboard_characters",
    input: {
      target: { kind: "character_designs", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  const generatedCharacters = await engine.inspect({
    type: "source.character_designs",
    input: { sourceId: source.id },
  });
  const afterCharacters = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "characters.catalog.change",
    commandId: "command_approve_storyboard_character",
    input: {
      sourceId: source.id,
      expectedProjectRevision: afterCharacters.revision,
      expectedCatalogRevision: generatedCharacters.catalog!.revision,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_storyboard_hero",
        approvalStatus: "approved",
      },
    },
  });
  const approvedCharacter = await engine.inspect({
    type: "source.character_designs",
    input: { sourceId: source.id },
  });
  const afterCharacterApproval = await engine.inspect({
    type: "project.snapshot",
  });
  await engine.execute({
    type: "characters.catalog.change",
    commandId: "command_approve_storyboard_setting",
    input: {
      sourceId: source.id,
      expectedProjectRevision: afterCharacterApproval.revision,
      expectedCatalogRevision: approvedCharacter.catalog!.revision,
      change: {
        type: "text_identity.set",
        textIdentityId: "identity_storyboard_gate",
        approvalStatus: "approved",
      },
    },
  });
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_storyboard_narration",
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
  const narration = await engine.inspect({
    type: "source.narration",
    input: { sourceId: source.id },
  });
  await engine.execute({
    type: "narration.lock",
    commandId: "command_lock_storyboard_narration",
    input: {
      sourceId: source.id,
      expectedGenerationId: narration.generationId!,
    },
  });
  await engine.execute({
    type: "production.run",
    commandId: "command_compile_storyboard_timeline",
    input: {
      target: { kind: "episode_timelines", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  const index = await engine.inspect({ type: "project.episode_index" });
  const episodeId = index.sources[0]!.episodes[0]!.id;
  const timeline = await engine.inspect({
    type: "episode.timeline_review",
    input: { episodeId },
  });
  if (options.narrationOnly === true) {
    await engine.execute({
      type: "episode.bgm.narration_led.generate",
      commandId: "command_generate_storyboard_narration_led_beat_map",
      input: {
        episodeId,
        expectedProjectRevision: index.projectRevision,
        expectedTimelineRevision: timeline.timelineRevision,
      },
    });
    const rhythm = await engine.inspect({
      type: "episode.bgm",
      input: { episodeId },
    });
    return {
      engine,
      episodeId,
      rhythm,
      agentRunner,
      packagePath,
      sourceId: source.id,
    };
  }
  await engine.execute({
    type: "episode.bgm.import",
    commandId: "command_import_storyboard_bgm",
    input: {
      episodeId,
      sourcePath: bgmPath,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: timeline.timelineRevision,
    },
  });
  const imported = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await engine.execute({
    type: "episode.bgm.plan.save",
    commandId: "command_save_storyboard_bgm_plan",
    input: {
      episodeId,
      expectedProjectRevision: imported.projectRevision,
      expectedTimelineRevision: imported.timelineRevision,
      plan: {
        snapToleranceFrames: 6,
        ducking: {
          enabled: true,
          targetGainDb: -20,
          attackFrames: 4,
          releaseFrames: 12,
        },
        clips: [
          {
            id: "bgm_clip_storyboard",
            artifactId: imported.tracks[0]!.artifactId,
            timelineStartFrame: 0,
            timelineEndFrame: durationFrames,
            sourceStartFrame: 0,
            sourceEndFrame: durationFrames,
            gainDb: -12,
            loop: false,
            fadeInFrames: 6,
            fadeOutFrames: 12,
          },
        ],
      },
    },
  });
  const planned = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  await engine.execute({
    type: "episode.bgm.rough_mix.generate",
    commandId: "command_mix_storyboard_bgm",
    input: {
      episodeId,
      expectedProjectRevision: planned.projectRevision,
      expectedTimelineRevision: planned.timelineRevision,
      snapToleranceFrames: planned.snapToleranceFrames,
    },
  });
  const rhythm = await engine.inspect({
    type: "episode.bgm",
    input: { episodeId },
  });
  return {
    engine,
    episodeId,
    rhythm,
    agentRunner,
    packagePath,
    sourceId: source.id,
  };
}

const candidateFixturePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

const candidateFixtureWebp = Buffer.from(
  "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
  "base64",
);

class PackageFixtureRenderAdapter implements RenderAdapter {
  renderCalls = 0;
  verifyCalls = 0;

  constructor(readonly renderVersion: string = "package-fixture-render/v1") {}

  async verifyOutput(request: RenderOutputVerificationRequest): Promise<void> {
    this.verifyCalls += 1;
    const expected = Buffer.from("package-render-preview", "utf8");
    const bytes = Buffer.alloc(expected.byteLength);
    const bytesRead = readSync(
      request.fileDescriptor,
      bytes,
      0,
      bytes.byteLength,
      0,
    );
    if (bytesRead !== expected.byteLength || !bytes.equals(expected)) {
      throw new Error("package fixture media is unavailable");
    }
  }

  async render(request: RenderRequest): Promise<RenderOutput> {
    this.renderCalls += 1;
    await mkdir(join(request.stagingDirectory, "render-intermediates"), {
      recursive: true,
    });
    const intermediates: RenderIntermediate[] = [];
    for (const [index, shot] of request.shots.entries()) {
      const relativePath =
        `render-intermediates/shot-${String(index + 1).padStart(5, "0")}-` +
        `${shot.inputIdentity.slice(0, 24)}.mp4`;
      const bytes = Buffer.from(`package-render-shot-${shot.shotId}`, "utf8");
      await writeFile(join(request.stagingDirectory, relativePath), bytes, {
        mode: 0o600,
      });
      const intermediate: RenderIntermediate = {
        kind: "shot",
        shotId: shot.shotId,
        inputIdentity: shot.inputIdentity,
        relativePath,
        mediaType: "video/mp4",
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        width: request.width,
        height: request.height,
        fps: 30,
        durationFrames: shot.endFrame - shot.startFrame,
        videoCodec: "h264",
      };
      intermediates.push(intermediate);
      await request.onIntermediate?.(intermediate);
    }
    const outputBytes = Buffer.from("package-render-preview", "utf8");
    await writeFile(
      join(request.stagingDirectory, request.outputRelativePath),
      outputBytes,
      { mode: 0o600 },
    );
    return {
      kind: request.kind,
      relativePath: request.outputRelativePath,
      mediaType: "video/mp4",
      bytes: outputBytes.byteLength,
      sha256: createHash("sha256").update(outputBytes).digest("hex"),
      width: request.width,
      height: request.height,
      fps: 30,
      durationFrames: request.durationFrames,
      videoCodec: "h264",
      audioCodec: "aac",
      subtitleCodec: "mov_text",
      hasAudio: true,
      hasSubtitles: true,
      intermediates,
    };
  }

  cancel(): void {}
}

class CandidateFixtureBrowserGenerator implements BrowserImageGenerator {
  readonly adapterVersion = "jimeng-browser/v1" as const;
  humanReady = false;
  requiresShotOneVerification = true;
  failsFirstShotTwoAttempt = true;
  candidateMediaType: "image/png" | "image/webp" = "image/png";
  blockSubmittedShotId: string | null = null;
  blockCompletionShotId: string | null = null;
  readonly generateCalls: Array<{
    shotId: string;
    submissionId: string | null;
  }> = [];
  readonly releasedTokens: string[] = [];
  readonly requests: BrowserImageGenerationRequest[] = [];
  readonly receivedPhasesByShot = new Map<
    string,
    Array<BrowserImageGenerationCheckpoint["phase"] | null>
  >();
  readonly candidateOrdinalsByShot = new Map<string, Array<1 | 2 | 3 | 4>>();
  readonly incompleteReasonByShot = new Map<
    string,
    "provider_busy" | "result_incomplete" | "candidate_download_failed"
  >();
  readonly failureBeforeSubmissionByShot = new Map<
    string,
    BrowserImageGeneratorProblem
  >();
  private shot2Attempts = 0;
  private readonly verificationReturned = new Set<string>();
  private resolveSubmittedBlock!: () => void;
  private readonly submittedBlock = new Promise<void>((resolve) => {
    this.resolveSubmittedBlock = resolve;
  });
  private announceCompletionBlock!: () => void;
  private readonly completionBlock = new Promise<void>((resolve) => {
    this.announceCompletionBlock = resolve;
  });
  private releaseBlockedCompletion!: () => void;
  private readonly completionRelease = new Promise<void>((resolve) => {
    this.releaseBlockedCompletion = resolve;
  });

  waitForSubmittedBlock(): Promise<void> {
    return this.submittedBlock;
  }

  waitForCompletionBlock(): Promise<void> {
    return this.completionBlock;
  }

  releaseCompletionBlock(): void {
    this.releaseBlockedCompletion();
  }

  async open() {
    return { status: this.humanReady ? "ready" : "login_required" } as const;
  }

  async acknowledgeHumanTakeover() {
    return { status: this.humanReady ? "ready" : "login_required" } as const;
  }

  async generate(
    request: BrowserImageGenerationRequest,
    checkpoint?: BrowserImageGenerationCheckpoint,
    signal?: AbortSignal,
  ): Promise<BrowserImageGenerationOutcome> {
    this.requests.push(structuredClone(request));
    const receivedPhases = this.receivedPhasesByShot.get(request.shotId) ?? [];
    receivedPhases.push(checkpoint?.phase ?? null);
    this.receivedPhasesByShot.set(request.shotId, receivedPhases);
    this.generateCalls.push({
      shotId: request.shotId,
      submissionId:
        checkpoint?.phase === "submitted" ? checkpoint.submissionId : null,
    });
    const configuredFailure = this.failureBeforeSubmissionByShot.get(
      request.shotId,
    );
    if (checkpoint === undefined && configuredFailure !== undefined) {
      this.failureBeforeSubmissionByShot.delete(request.shotId);
      throw configuredFailure;
    }
    if (
      request.shotId === "shot_002" &&
      this.failsFirstShotTwoAttempt &&
      checkpoint === undefined
    ) {
      this.shot2Attempts += 1;
      if (this.shot2Attempts === 1) {
        throw new BrowserImageGeneratorProblem(
          "browser.generation_failed",
          true,
        );
      }
    }
    if (checkpoint === undefined) {
      return {
        status: "submitting",
        checkpoint: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitting",
          shotId: request.shotId,
          generationInputSha256: request.generationInputSha256,
          baselineSubmissionIds: [],
          startedAt: "2026-07-29T00:00:00.000Z",
        },
      };
    }
    if (checkpoint.phase === "submitting") {
      return {
        status: "submitted",
        checkpoint: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitted",
          shotId: request.shotId,
          generationInputSha256: request.generationInputSha256,
          submissionId: `submission_fixture_${request.shotId}`,
        },
      };
    }
    if (
      this.requiresShotOneVerification &&
      request.shotId === "shot_001" &&
      !this.verificationReturned.has(request.shotId)
    ) {
      this.verificationReturned.add(request.shotId);
      return { status: "verification_required", checkpoint };
    }
    if (
      checkpoint.phase === "submitted" &&
      request.shotId === this.blockSubmittedShotId
    ) {
      this.resolveSubmittedBlock();
      await new Promise<void>((_resolve, reject) => {
        const timeout = setTimeout(
          () =>
            reject(
              new BrowserImageGeneratorProblem(
                "browser.generation_failed",
                true,
              ),
            ),
          1_000,
        );
        const abort = () => {
          clearTimeout(timeout);
          this.blockSubmittedShotId = null;
          reject(new BrowserImageGeneratorProblem("browser.aborted", true));
        };
        signal?.addEventListener("abort", abort, { once: true });
      });
    }
    if (
      checkpoint.phase === "submitted" &&
      request.shotId === this.blockCompletionShotId
    ) {
      this.announceCompletionBlock();
      await this.completionRelease;
      this.blockCompletionShotId = null;
    }
    const candidateOrdinals = this.candidateOrdinalsByShot.get(
      request.shotId,
    ) ?? [1];
    const incompleteReason = this.incompleteReasonByShot.get(request.shotId);
    return {
      status: "completed",
      submissionId: checkpoint.submissionId,
      candidates: await Promise.all(
        candidateOrdinals.map((ordinal) =>
          this.stageCandidate(request.shotId, ordinal),
        ),
      ),
      failedOrdinals: ([1, 2, 3, 4] as const).filter(
        (ordinal) => !candidateOrdinals.includes(ordinal),
      ),
      ...(incompleteReason === undefined ? {} : { incompleteReason }),
    };
  }

  async releaseStagedCandidate(stagingToken: string): Promise<void> {
    this.releasedTokens.push(stagingToken);
  }

  async close(): Promise<void> {}

  private async stageCandidate(shotId: string, ordinal: 1 | 2 | 3 | 4) {
    const root = await mkdtemp(join(tmpdir(), "static-comic-image-stage-"));
    temporaryRoots.push(root);
    const stagingToken = `image_stage_${shotId}_${ordinal}_${this.generateCalls.length}`;
    const bytes =
      this.candidateMediaType === "image/webp"
        ? candidateFixtureWebp
        : candidateFixturePng;
    const extension = this.candidateMediaType === "image/webp" ? "webp" : "png";
    const stagingPath = join(root, `${stagingToken}.${extension}`);
    await writeFile(stagingPath, bytes, { mode: 0o600 });
    return {
      ordinal,
      stagingToken,
      stagingPath,
      byteLength: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      mediaType: this.candidateMediaType,
      width: 1,
      height: 1,
    };
  }
}

class CheckpointOrderingBrowserGenerator implements BrowserImageGenerator {
  readonly adapterVersion = "jimeng-browser/v1" as const;
  episodeId = "";
  readonly observations: Array<{
    receivedPhase: BrowserImageGenerationCheckpoint["phase"] | null;
    receivedSubmissionId: string | null;
    durablePhase: BrowserImageGenerationCheckpoint["phase"] | null;
    durableSubmissionId: string | null;
  }> = [];

  constructor(private readonly projectStore: ProjectStore) {}

  async open() {
    return { status: "ready" as const };
  }

  async acknowledgeHumanTakeover() {
    return { status: "ready" as const };
  }

  async generate(
    request: BrowserImageGenerationRequest,
    checkpoint?: BrowserImageGenerationCheckpoint,
  ): Promise<BrowserImageGenerationOutcome> {
    const dag = await this.projectStore.inspectEpisodeImageGenerationDagState(
      this.episodeId,
    );
    const durable = dag.shots.find(({ shotId }) => shotId === request.shotId)
      ?.node.checkpoint as
      { browser?: BrowserImageGenerationCheckpoint } | undefined;
    this.observations.push({
      receivedPhase: checkpoint?.phase ?? null,
      receivedSubmissionId:
        checkpoint?.phase === "submitted" ? checkpoint.submissionId : null,
      durablePhase: durable?.browser?.phase ?? null,
      durableSubmissionId:
        durable?.browser?.phase === "submitted"
          ? durable.browser.submissionId
          : null,
    });
    if (checkpoint === undefined) {
      return {
        status: "submitting",
        checkpoint: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitting",
          shotId: request.shotId,
          generationInputSha256: request.generationInputSha256,
          baselineSubmissionIds: [],
          startedAt: "2026-07-29T00:00:00.000Z",
        },
      };
    }
    if (checkpoint.phase === "submitting") {
      return {
        status: "submitted",
        checkpoint: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitted",
          shotId: request.shotId,
          generationInputSha256: request.generationInputSha256,
          submissionId: `submission_fixture_${request.shotId}`,
        },
      };
    }
    if (checkpoint.submissionId === `submission_fixture_${request.shotId}`) {
      return {
        status: "resynchronized",
        checkpoint: {
          ...checkpoint,
          submissionId: `submission_recovered_${request.shotId}`,
        },
      };
    }
    const root = await mkdtemp(
      join(tmpdir(), "static-comic-image-checkpoint-"),
    );
    temporaryRoots.push(root);
    const stagingToken = `image_stage_checkpoint_${request.shotId}`;
    const stagingPath = join(root, `${stagingToken}.png`);
    await writeFile(stagingPath, candidateFixturePng);
    return {
      status: "completed",
      submissionId: checkpoint.submissionId,
      candidates: [
        {
          ordinal: 1,
          stagingToken,
          stagingPath,
          byteLength: candidateFixturePng.byteLength,
          sha256: createHash("sha256")
            .update(candidateFixturePng)
            .digest("hex"),
          mediaType: "image/png",
          width: 1,
          height: 1,
        },
      ],
      failedOrdinals: [2, 3, 4],
    };
  }

  async releaseStagedCandidate(): Promise<void> {}

  async close(): Promise<void> {}
}

class SubmittingVerificationBrowserGenerator implements BrowserImageGenerator {
  readonly adapterVersion = "jimeng-browser/v1" as const;
  readonly receivedPhases: Array<null | "submitting" | "submitted"> = [];

  async open() {
    return { status: "ready" } as const;
  }

  async acknowledgeHumanTakeover() {
    return { status: "ready" } as const;
  }

  async generate(
    request: BrowserImageGenerationRequest,
    checkpoint?: BrowserImageGenerationCheckpoint,
  ): Promise<BrowserImageGenerationOutcome> {
    this.receivedPhases.push(checkpoint?.phase ?? null);
    if (checkpoint === undefined) {
      return {
        status: "submitting",
        checkpoint: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitting",
          shotId: request.shotId,
          generationInputSha256: request.generationInputSha256,
          baselineSubmissionIds: [],
          startedAt: "2026-07-29T00:00:00.000Z",
        },
      };
    }
    if (checkpoint.phase === "submitting") {
      return { status: "verification_required", checkpoint };
    }
    throw new BrowserImageGeneratorProblem("browser.result_invalid", false);
  }

  async releaseStagedCandidate(): Promise<void> {}

  async close(): Promise<void> {}
}

class SubmittingLoginExpiryBrowserGenerator implements BrowserImageGenerator {
  readonly adapterVersion = "jimeng-browser/v1" as const;
  humanReady = false;
  paidClickCount = 0;

  async open() {
    return { status: "ready" as const };
  }

  async acknowledgeHumanTakeover() {
    return {
      status: this.humanReady
        ? ("ready" as const)
        : ("login_required" as const),
    };
  }

  async generate(
    request: BrowserImageGenerationRequest,
    checkpoint?: BrowserImageGenerationCheckpoint,
  ): Promise<BrowserImageGenerationOutcome> {
    if (request.shotId !== "shot_001") {
      throw new BrowserImageGeneratorProblem("browser.generation_failed", true);
    }
    if (checkpoint === undefined) {
      return {
        status: "submitting",
        checkpoint: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitting",
          shotId: request.shotId,
          generationInputSha256: request.generationInputSha256,
          baselineSubmissionIds: ["submission_existing"],
          startedAt: "2026-07-30T00:00:00.000Z",
        },
      };
    }
    if (checkpoint.phase === "submitting") {
      if (!this.humanReady) {
        return { status: "login_required" };
      }
      this.paidClickCount += 1;
      return {
        status: "submitted",
        checkpoint: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitted",
          shotId: request.shotId,
          generationInputSha256: request.generationInputSha256,
          submissionId: "submission_after_login_restore",
        },
      };
    }
    const root = await mkdtemp(
      join(tmpdir(), "static-comic-image-login-resume-"),
    );
    temporaryRoots.push(root);
    const stagingToken = "image_stage_login_resume_shot_001";
    const stagingPath = join(root, `${stagingToken}.png`);
    await writeFile(stagingPath, candidateFixturePng);
    return {
      status: "completed",
      submissionId: checkpoint.submissionId,
      candidates: [
        {
          ordinal: 1,
          stagingToken,
          stagingPath,
          byteLength: candidateFixturePng.byteLength,
          sha256: createHash("sha256")
            .update(candidateFixturePng)
            .digest("hex"),
          mediaType: "image/png",
          width: 1,
          height: 1,
        },
      ],
      failedOrdinals: [2, 3, 4],
    };
  }

  async releaseStagedCandidate(): Promise<void> {}

  async close(): Promise<void> {}
}

class RecoveryRequiredBrowserGenerator implements BrowserImageGenerator {
  readonly adapterVersion = "jimeng-browser/v1" as const;
  readonly receivedPhases: Array<
    BrowserImageGenerationCheckpoint["phase"] | null
  > = [];

  async open() {
    return { status: "ready" as const };
  }

  async acknowledgeHumanTakeover() {
    return { status: "ready" as const };
  }

  async generate(
    request: BrowserImageGenerationRequest,
    checkpoint?: BrowserImageGenerationCheckpoint,
  ): Promise<BrowserImageGenerationOutcome> {
    this.receivedPhases.push(checkpoint?.phase ?? null);
    if (checkpoint === undefined) {
      return {
        status: "submitting",
        checkpoint: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitting",
          shotId: request.shotId,
          generationInputSha256: request.generationInputSha256,
          baselineSubmissionIds: [],
          startedAt: "2026-07-29T00:00:00.000Z",
        },
      };
    }
    if (checkpoint.phase !== "submitting") {
      throw new Error("recovery fixture received a submitted checkpoint");
    }
    return { status: "recovery_required", checkpoint };
  }

  async releaseStagedCandidate(): Promise<void> {}

  async close(): Promise<void> {}
}

class ResumeCheckpointBrowserGenerator implements BrowserImageGenerator {
  readonly adapterVersion = "jimeng-browser/v1" as const;
  readonly received: Array<{
    shotId: string;
    phase: BrowserImageGenerationCheckpoint["phase"] | null;
  }> = [];

  async open() {
    return { status: "ready" as const };
  }

  async acknowledgeHumanTakeover() {
    return { status: "ready" as const };
  }

  async generate(
    request: BrowserImageGenerationRequest,
    checkpoint?: BrowserImageGenerationCheckpoint,
  ): Promise<BrowserImageGenerationOutcome> {
    this.received.push({
      shotId: request.shotId,
      phase: checkpoint?.phase ?? null,
    });
    if (checkpoint?.phase === "submitting") {
      return { status: "recovery_required", checkpoint };
    }
    if (checkpoint?.phase !== "submitted") {
      throw new Error("resume fixture must never create a new submission");
    }
    const root = await mkdtemp(join(tmpdir(), "static-comic-image-resume-"));
    temporaryRoots.push(root);
    const stagingToken = `image_stage_resume_${request.shotId}`;
    const stagingPath = join(root, `${stagingToken}.png`);
    await writeFile(stagingPath, candidateFixturePng);
    return {
      status: "completed",
      submissionId: checkpoint.submissionId,
      candidates: [
        {
          ordinal: 1,
          stagingToken,
          stagingPath,
          byteLength: candidateFixturePng.byteLength,
          sha256: createHash("sha256")
            .update(candidateFixturePng)
            .digest("hex"),
          mediaType: "image/png",
          width: 1,
          height: 1,
        },
      ],
      failedOrdinals: [2, 3, 4],
    };
  }

  async releaseStagedCandidate(): Promise<void> {}

  async close(): Promise<void> {}
}

class StoryboardFixtureAgentRunner implements BatchAgentRunner {
  storyboardRunCount = 0;
  promptCompilationRunCount = 0;
  failStoryboardRunAt: number | null = null;
  schemaInvalidStoryboardRuns = new Set<number>();
  semanticInvalidStoryboardRuns = new Set<number>();
  repairableStoryboardDriftRunAt: number | null = null;
  oversizedCreativeReferencesRunAt: number | null = null;
  returnCreativeStoryboardInference = false;
  failPromptCompilationRunAt: number | null = null;
  beforeFailedPromptCompilation: (() => Promise<void>) | null = null;
  replaceRetriedShotId = false;
  misalignRetriedShotWithOriginalId = false;
  storyboardTaskContexts: Array<Record<string, any>> = [];
  storyboardSourceTexts: string[] = [];
  storyboardExecutionFingerprint = "8".repeat(64);
  promptExecutionFingerprint = "8".repeat(64);
  preserveUnchangedPromptLineages = false;

  async cancel(_runId: string): Promise<boolean> {
    return false;
  }

  constructor(
    private readonly sentence: string,
    private readonly useAllNarrationSegments = false,
    private readonly useWindowLocalShotIds = false,
  ) {}

  async resolve(request: BatchAgentResolveRequest) {
    const executionFingerprint =
      request.profileId === "agent_profile_storyboard_director"
        ? this.storyboardExecutionFingerprint
        : request.profileId === "agent_profile_prompt_writer"
          ? this.promptExecutionFingerprint
          : "8".repeat(64);
    return {
      kind: "codex" as const,
      installationId: "cli_installation_codex_storyboard_fixture",
      version: "1.0.0",
      model: "gpt-fixture",
      adapterVersion: "storyboard-fixture-v1",
      executionFingerprint,
      executablePath: "/fixture/codex",
    };
  }

  async run(request: BatchAgentRunRequest) {
    const context = request.taskContext as unknown as
      Record<string, any> | undefined;
    if (context?.kind === "character_design") {
      const startCharacter = request.sourceText.indexOf(this.sentence);
      const evidence = [
        {
          startCharacter,
          endCharacter: startCharacter + this.sentence.length,
        },
      ];
      return {
        structuredOutput: {
          schemaVersion: 1,
          sourceId: request.source.id,
          sourceSha256: request.source.sha256,
          analysisSha256: context.analysisSha256,
          agentRunId: request.runId,
          protagonists: [
            {
              id: "character_storyboard_hero",
              name: "少年",
              aliases: [],
              evidence,
              states: [
                {
                  id: "character_state_storyboard_hero",
                  label: "少年时期",
                  triggerDescription: "少年进入山门",
                  clothingDescription: "朴素青布短衫",
                  evidence,
                  characterDesign: {
                    id: "character_design_storyboard_hero",
                    identityPrompt: "少年，朴素青布短衫，束发",
                    negativePrompt: "现代服装",
                    visualProfile: {
                      height: "一米七五",
                      occupation: "外门弟子",
                      temperament: "沉静坚韧",
                      personality: "克制果决",
                      age: "十六岁",
                      facialFeatures: "眉眼清朗，黑发高束",
                      costumeAndProps: "朴素青布短衫、旧木剑",
                    },
                  },
                },
              ],
            },
          ],
          textIdentities: [
            {
              id: "identity_storyboard_gate",
              kind: "setting",
              name: "山门",
              aliases: [],
              description: "云海之间的古朴石质山门",
              negativeDescription: "现代建筑",
              evidence,
            },
          ],
        },
      };
    }
    if (context?.kind === "storyboard") {
      this.storyboardRunCount += 1;
      this.storyboardTaskContexts.push(structuredClone(context));
      this.storyboardSourceTexts.push(request.sourceText);
      if (this.storyboardRunCount === this.failStoryboardRunAt) {
        throw new Error("fixture storyboard retry failed");
      }
      const timeline = context.timeline as {
        episodeId: string;
      };
      const window = context.window as {
        narrationSegments: Array<{ id: string }>;
        shotSlots: Array<{
          ordinal: number;
          startFrame: number;
          endFrame: number;
          narrationSegmentIds: string[];
        }>;
      };
      const motionTypes = [
        "slow_push_in",
        "pan_horizontal",
        "slow_pull_out",
      ] as const;
      const shots = window.shotSlots.map((slot, index) => {
        const isRetry = context.retryTarget !== undefined;
        const narrationSegmentIds = this.useAllNarrationSegments
          ? window.narrationSegments.map(({ id }) => id)
          : slot.narrationSegmentIds;
        return storyboardShot(
          this.replaceRetriedShotId && isRetry
            ? "shot_retry_candidate_002"
            : isRetry
              ? String(context.retryTarget.shotId)
              : `shot_${String(
                  this.useWindowLocalShotIds ? index + 1 : slot.ordinal,
                ).padStart(3, "0")}`,
          slot.startFrame,
          this.misalignRetriedShotWithOriginalId && isRetry
            ? Math.max(slot.startFrame + 1, slot.endFrame - 30)
            : slot.endFrame,
          narrationSegmentIds,
          motionTypes[index % motionTypes.length]!,
          this.storyboardRunCount,
        );
      });
      if (
        this.semanticInvalidStoryboardRuns.has(this.storyboardRunCount) &&
        shots.length > 1
      ) {
        shots.pop();
      }
      if (
        this.schemaInvalidStoryboardRuns.has(this.storyboardRunCount) &&
        shots[0] !== undefined
      ) {
        shots[0] = { ...shots[0], composition: "" };
      }
      if (
        this.storyboardRunCount === this.repairableStoryboardDriftRunAt &&
        shots[0] !== undefined
      ) {
        shots[0] = {
          ...shots[0],
          endFrame: Math.max(shots[0].startFrame + 1, shots[0].endFrame - 1),
          sourceRatio: "16:9",
          characterStateIds: ["character_state_unknown"],
          textIdentityIds: ["identity_unknown"],
          narrationSegmentIds: ["narration_segment_unknown"],
          motion: {
            type: "slow_push_in",
            startCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
            endCrop: { x: 0, y: 0, width: 1, height: 1 },
            easing: "ease_in_out",
          },
        };
      }
      if (
        this.storyboardRunCount === this.oversizedCreativeReferencesRunAt &&
        shots[0] !== undefined
      ) {
        shots[0] = {
          ...shots[0],
          characterStateIds: Array.from(
            { length: 193 },
            (_, index) => `character_state_unknown_${index + 1}`,
          ),
        };
      }
      const structuredOutput = this.returnCreativeStoryboardInference
        ? {
            shots: shots.map(
              ({
                narrativeBeat,
                visualDescription,
                scene,
                characters,
                action,
                expression,
                composition,
                lighting,
                props,
                characterStateIds,
                textIdentityIds,
                motion,
              }) => ({
                narrativeBeat,
                visualDescription,
                scene,
                characters,
                action,
                expression,
                composition,
                lighting,
                props,
                characterStateIds,
                textIdentityIds,
                motion: { type: motion.type, easing: motion.easing },
              }),
            ),
          }
        : {
          schemaVersion: 1,
          projectId: context.timeline.projectId,
          sourceId: context.timeline.sourceId,
          episodeId: timeline.episodeId,
          timelineSha256: context.timelineSha256,
          beatMapSha256: context.beatMapSha256,
          characterDesignsSha256: context.characterDesignsSha256,
          agentRunId: request.runId,
          fps: 30,
          durationFrames: context.timeline.durationFrames,
          primaryAspectRatio: context.timeline.primaryAspectRatio,
          allowedSourceRatios: context.allowedSourceRatios,
          shots,
        };
      return {
        structuredOutput,
      };
    }
    if (context?.kind === "prompt_compilation") {
      this.promptCompilationRunCount += 1;
      if (this.promptCompilationRunCount === this.failPromptCompilationRunAt) {
        await this.beforeFailedPromptCompilation?.();
        throw new Error("fixture prompt retry failed");
      }
      return {
        structuredOutput: {
          schemaVersion: 1,
          projectId: context.storyboard.projectId,
          sourceId: context.storyboard.sourceId,
          episodeId: context.storyboard.episodeId,
          storyboardSha256: context.storyboardSha256,
          characterDesignsSha256: context.characterDesignsSha256,
          imageGenerationConfigurationSha256:
            context.imageGenerationConfigurationSha256,
          agentRunId: request.runId,
          prompts: context.storyboard.shots.map(
            (shot: {
              id: string;
              characterStateIds: string[];
              textIdentityIds: string[];
            }) => ({
              id: `prompt_${shot.id.slice("shot_".length)}`,
              shotId: shot.id,
              prompt:
                this.preserveUnchangedPromptLineages && shot.id !== "shot_002"
                  ? `仙侠写实漫画，${shot.id}，稳定提示词，人物面部清晰`
                  : `仙侠写实漫画，${shot.id}，第 ${this.promptCompilationRunCount} 次提示词，人物面部清晰`,
              negativePrompt: "",
              characterStateIds: shot.characterStateIds,
              textIdentityIds: shot.textIdentityIds,
            }),
          ),
        },
      };
    }

    const startCharacter = request.sourceText.indexOf(this.sentence);
    const sourceSpan = {
      startCharacter,
      endCharacter: startCharacter + this.sentence.length,
    };
    return {
      structuredOutput: {
        schemaVersion: 2,
        sourceId: request.source.id,
        sourceSha256: request.source.sha256,
        agentRunId: request.runId,
        sections: request.structure.sections,
        narrationText: request.structure.narrationText,
        narrationUnits: [
          {
            id: "narration_unit_storyboard",
            text: this.sentence,
            kind: "sentence",
            sourceSpan,
          },
        ],
        storyBeats: [
          {
            id: "story_beat_storyboard",
            summary: this.sentence,
            kind: "ending_hook",
            sourceSpan,
            importance: 0.8,
          },
        ],
        boundaryCandidates: [
          {
            id: "boundary_storyboard",
            afterNarrationUnitId: "narration_unit_storyboard",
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

async function generateStoryboard(
  fixture: Awaited<ReturnType<typeof createStoryboardFixture>>,
): Promise<void> {
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_generate_storyboard_for_cache",
    input: {
      target: { kind: "storyboard", episodeId: fixture.episodeId },
      expectedProjectRevision: fixture.rhythm.projectRevision,
      expectedTimelineRevision: fixture.rhythm.timelineRevision,
    },
  });
}

function storyboardShot(
  id: string,
  startFrame: number,
  endFrame: number,
  narrationSegmentIds: string[],
  motionType:
    "slow_push_in" | "slow_pull_out" | "pan_horizontal" | "pan_vertical",
  generation: number,
) {
  const fullCrop = { x: 0, y: 0, width: 1, height: 1 };
  const closeCrop = { x: 0.05, y: 0.05, width: 0.9, height: 0.9 };
  const motionCrops = {
    slow_push_in: { startCrop: fullCrop, endCrop: closeCrop },
    slow_pull_out: { startCrop: closeCrop, endCrop: fullCrop },
    pan_horizontal: {
      startCrop: { x: 0, y: 0.05, width: 0.9, height: 0.9 },
      endCrop: { x: 0.1, y: 0.05, width: 0.9, height: 0.9 },
    },
    pan_vertical: {
      startCrop: { x: 0.05, y: 0, width: 0.9, height: 0.9 },
      endCrop: { x: 0.05, y: 0.1, width: 0.9, height: 0.9 },
    },
  } as const;
  return {
    id,
    startFrame,
    endFrame,
    narrationSegmentIds: [...narrationSegmentIds],
    narrativeBeat: "少年进入山门",
    visualDescription: `${id} 第 ${generation} 次生成的画面描述`,
    scene: "云海中的山门",
    characters: ["少年"],
    action: "少年抬头看向翻涌云海",
    expression: "沉静而坚定",
    composition: "中景，低角度，主体居中，保留纵向裁切空间",
    lighting: "清晨柔光",
    props: [],
    characterStateIds: ["character_state_storyboard_hero"],
    textIdentityIds: ["identity_storyboard_gate"],
    sourceRatio: "9:16",
    motion: {
      type: motionType,
      ...motionCrops[motionType],
      easing: "ease_in_out",
    },
  };
}

function deterministicWaveFixture(
  durationFrames: number,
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
  return bytes;
}

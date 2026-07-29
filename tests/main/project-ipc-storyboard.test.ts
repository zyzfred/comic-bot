import { afterEach, expect, test, vi } from "vitest";

import {
  ProductionProblem,
  type ProductionEngine,
} from "../../src/engine/production-engine";
import { registerProjectIpc } from "../../src/main/project-ipc";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [],
    getFocusedWindow: () => null,
  },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      electronBoundary.handlers.set(channel, handler);
    }),
  },
}));

vi.mock("../../src/main/trusted-ipc", () => ({
  isTrustedMainFrame: () => true,
}));

afterEach(() => {
  electronBoundary.handlers.clear();
});

test("Storyboard IPC inspects and generates one revision-bound Episode workspace", async () => {
  const snapshot = storyboardSnapshot();
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_storyboard",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }));

  const episodeRequest = { episodeId: "episode_fixture_001" };
  await expect(
    handler(desktopChannels.episodeStoryboard)({}, episodeRequest),
  ).resolves.toEqual({ ok: true, value: snapshot });

  const generationRequest = {
    ...episodeRequest,
    expectedProjectRevision: "a".repeat(64),
    expectedTimelineRevision: 2,
    approvalMode: "manual" as const,
  };
  await expect(
    handler(desktopChannels.episodeStoryboardGenerate)(
      {},
      generationRequest,
    ),
  ).resolves.toEqual({ ok: true, value: snapshot });

  expect(execute).toHaveBeenCalledWith({
    type: "production.run",
    commandId: expect.stringMatching(/^command_/u),
    input: {
      target: { kind: "storyboard", episodeId: episodeRequest.episodeId },
      expectedProjectRevision: generationRequest.expectedProjectRevision,
      expectedTimelineRevision: generationRequest.expectedTimelineRevision,
      approvalMode: "manual",
    },
  });
  expect(inspect).toHaveBeenCalledWith({
    type: "episode.storyboard",
    input: episodeRequest,
  });

  execute.mockClear();
  await expect(
    handler(desktopChannels.episodeStoryboardGenerate)({}, {
      ...generationRequest,
      profileId: "agent_profile_must_not_cross_ipc",
    }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(execute).not.toHaveBeenCalled();
});

test("Candidate Images IPC exposes only bounded metadata and maps browser open, generate, continue, and Shot retry commands", async () => {
  const snapshot = candidateImagesSnapshot();
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_candidate_images",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }));
  const episodeRequest = { episodeId: "episode_fixture_001" };
  const generationRequest = {
    ...episodeRequest,
    expectedProjectRevision: "b".repeat(64),
    expectedPromptManifestRevision: 1,
  };

  await expect(
    handler(desktopChannels.episodeCandidateImages)({}, episodeRequest),
  ).resolves.toEqual({ ok: true, value: snapshot });
  await expect(
    handler(desktopChannels.episodeCandidateImageBrowserOpen)(
      {},
      generationRequest,
    ),
  ).resolves.toEqual({ ok: true, value: snapshot });
  await expect(
    handler(desktopChannels.episodeCandidateImagesGenerate)(
      {},
      generationRequest,
    ),
  ).resolves.toEqual({ ok: true, value: snapshot });
  await expect(
    handler(desktopChannels.episodeCandidateImagesContinue)(
      {},
      generationRequest,
    ),
  ).resolves.toEqual({ ok: true, value: snapshot });
  await expect(
    handler(desktopChannels.episodeCandidateImageShotRetry)({}, {
      ...generationRequest,
      shotId: "shot_fixture_001",
    }),
  ).resolves.toEqual({ ok: true, value: snapshot });

  expect(execute.mock.calls.map(([command]) => command)).toEqual([
    {
      type: "episode.images.browser.open",
      commandId: expect.stringMatching(/^command_/u),
      input: generationRequest,
    },
    {
      type: "production.run",
      commandId: expect.stringMatching(/^command_/u),
      input: {
        target: {
          kind: "candidate_images",
          episodeId: "episode_fixture_001",
        },
        expectedProjectRevision: "b".repeat(64),
        expectedPromptManifestRevision: 1,
      },
    },
    {
      type: "episode.images.continue",
      commandId: expect.stringMatching(/^command_/u),
      input: generationRequest,
    },
    {
      type: "episode.images.shot.retry",
      commandId: expect.stringMatching(/^command_/u),
      input: { ...generationRequest, shotId: "shot_fixture_001" },
    },
  ]);
  expect(inspect).toHaveBeenCalledWith({
    type: "episode.candidate_images",
    input: episodeRequest,
  });

  execute.mockClear();
  await expect(
    handler(desktopChannels.episodeCandidateImageBrowserOpen)({}, {
      ...generationRequest,
      packagePath: "/Users/private/project.staticcomic",
    }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  await expect(
    handler(desktopChannels.episodeCandidateImagesGenerate)({}, {
      ...generationRequest,
      packagePath: "/Users/private/project.staticcomic",
    }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(execute).not.toHaveBeenCalled();
});

test("Storyboard IPC accepts a stale Episode whose invalidated authority has no Shots", async () => {
  const snapshot = {
    ...storyboardSnapshot(),
    status: "stale",
    approvalStatus: null,
    storyboardRevision: null,
    promptManifestRevision: null,
    shots: [],
  };
  registerProjectIpc(
    engineWith({ execute: vi.fn(), inspect: vi.fn().mockResolvedValue(snapshot) }),
  );

  await expect(
    handler(desktopChannels.episodeStoryboard)(
      {},
      { episodeId: "episode_fixture_001" },
    ),
  ).resolves.toEqual({ ok: true, value: snapshot });
});

test("Storyboard IPC saves one atomic Shot patch without exposing Timeline hash authority", async () => {
  const snapshot = storyboardSnapshot();
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_storyboard_save",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }));
  const request = {
    episodeId: "episode_fixture_001",
    shotId: "shot_fixture.001",
    expectedProjectRevision: "a".repeat(64),
    expectedStoryboardRevision: 1,
    patch: {
      startFrame: 0,
      endFrame: 300,
      visualDescription: "低机位看少年攀上碎骨崖。",
      imageModelOverride: null,
      prompt: "仙侠写实漫画，少年攀崖，低机位中景",
      negativePrompt: "文字，水印，模糊",
      motion: {
        type: "slow_push_in" as const,
        startCrop: { x: 0.125, y: 0, width: 0.75, height: 1 },
        endCrop: { x: 0.2, y: 0.1, width: 0.6, height: 0.8 },
        easing: "ease_in_out" as const,
      },
    },
  };

  await expect(
    handler(desktopChannels.episodeStoryboardShotSave)({}, request),
  ).resolves.toEqual({ ok: true, value: snapshot });
  expect(execute).toHaveBeenCalledWith({
    type: "episode.storyboard.shot.save",
    commandId: expect.stringMatching(/^command_/u),
    input: request,
  });

  execute.mockClear();
  await expect(
    handler(desktopChannels.episodeStoryboardShotSave)({}, {
      ...request,
      patch: { ...request.patch, timelineSha256: "b".repeat(64) },
    }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(execute).not.toHaveBeenCalled();
});

test("Storyboard IPC retries only the selected revision-bound Shot", async () => {
  const snapshot = storyboardSnapshot();
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_storyboard_retry",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }));
  const request = {
    episodeId: "episode_fixture_001",
    shotId: "shot_fixture.001",
    expectedProjectRevision: "a".repeat(64),
    expectedStoryboardRevision: 1,
  };

  await expect(
    handler(desktopChannels.episodeStoryboardShotRetry)({}, request),
  ).resolves.toEqual({ ok: true, value: snapshot });
  expect(execute).toHaveBeenCalledWith({
    type: "episode.storyboard.shot.retry",
    commandId: expect.stringMatching(/^command_/u),
    input: request,
  });

  execute.mockClear();
  await expect(
    handler(desktopChannels.episodeStoryboardShotRetry)({}, {
      ...request,
      prompt: "must be saved before retry",
    }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(execute).not.toHaveBeenCalled();
});

test("Storyboard IPC updates the Project JiMeng model with revision binding", async () => {
  const snapshot = { ...storyboardSnapshot(), projectImageModel: "jimeng-4.1" };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_project_image_model",
    status: "accepted",
  });
  const inspect = vi
    .fn()
    .mockResolvedValueOnce(projectEpisodeIndexSnapshot())
    .mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }));
  const request = {
    episodeId: "episode_fixture_001",
    expectedProjectRevision: "a".repeat(64),
    model: "jimeng-4.1" as const,
  };

  await expect(
    handler(desktopChannels.episodeStoryboardProjectModelUpdate)({}, request),
  ).resolves.toEqual({ ok: true, value: snapshot });
  expect(execute).toHaveBeenCalledWith({
    type: "project.image_generation.model.update",
    commandId: expect.stringMatching(/^command_/u),
    input: {
      expectedProjectRevision: request.expectedProjectRevision,
      model: request.model,
    },
  });
  expect(inspect).toHaveBeenCalledWith({
    type: "episode.storyboard",
    input: { episodeId: request.episodeId },
  });

  execute.mockClear();
  await expect(
    handler(desktopChannels.episodeStoryboardProjectModelUpdate)({}, {
      ...request,
      model: "jimeng-9.9",
    }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(execute).not.toHaveBeenCalled();
});

test("Storyboard IPC rejects an unknown Episode before changing the Project image model", async () => {
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_project_image_model_unknown_episode",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue({
    projectRevision: "a".repeat(64),
    sources: [],
  });
  registerProjectIpc(engineWith({ execute, inspect }));

  const result = await handler(
    desktopChannels.episodeStoryboardProjectModelUpdate,
  )({}, {
    episodeId: "episode_missing_001",
    expectedProjectRevision: "a".repeat(64),
    model: "jimeng-4.1",
  });

  expect(result).toEqual({
    ok: false,
    problem: { code: "episode.not_found" },
  });
  expect(inspect).toHaveBeenCalledWith({ type: "project.episode_index" });
  expect(execute).not.toHaveBeenCalled();
});

test("Storyboard IPC approves one revision and exposes only safe problem metadata", async () => {
  const snapshot = { ...storyboardSnapshot(), approvalStatus: "approved" };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_storyboard_approve",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }));
  const request = {
    episodeId: "episode_fixture_001",
    expectedProjectRevision: "a".repeat(64),
    expectedStoryboardRevision: 1,
  };

  await expect(
    handler(desktopChannels.episodeStoryboardApprove)({}, request),
  ).resolves.toEqual({ ok: true, value: snapshot });
  expect(execute).toHaveBeenCalledWith({
    type: "episode.storyboard.approve",
    commandId: expect.stringMatching(/^command_/u),
    input: request,
  });

  execute.mockRejectedValueOnce(
    new ProductionProblem(
      "storyboard.revision_stale",
      "raw utility failure at /Users/private/project.staticcomic",
      { retryable: true },
    ),
  );
  const failure = await handler(desktopChannels.episodeStoryboardApprove)(
    {},
    request,
  );
  expect(failure).toEqual({
    ok: false,
    problem: { code: "storyboard.revision_stale", retryable: true },
  });
  expect(JSON.stringify(failure)).not.toMatch(/raw utility|\/Users\/private/u);
});

test("Storyboard IPC rejects an unexpected Utility projection without leaking it", async () => {
  const inspect = vi.fn().mockResolvedValue({
    ...storyboardSnapshot(),
    relativePath: "/Users/private/project.staticcomic/storyboard.json",
  });
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect }));

  const result = await handler(desktopChannels.episodeStoryboard)(
    {},
    { episodeId: "episode_fixture_001" },
  );

  expect(result).toEqual({
    ok: false,
    problem: { code: "storyboard.workspace_failed" },
  });
  expect(JSON.stringify(result)).not.toContain("/Users/private");
});

test("Storyboard IPC fails closed on semantic coverage, ratio, crop, and motion violations", async () => {
  const invalidSnapshots = [
    (() => {
      const value = structuredClone(storyboardSnapshot());
      value.shots[0]!.startFrame = 30;
      return value;
    })(),
    (() => {
      const value = structuredClone(storyboardSnapshot());
      value.allowedSourceRatios.push("16:9");
      return value;
    })(),
    (() => {
      const value = structuredClone(storyboardSnapshot());
      value.shots[0]!.sourceRatio = "16:9";
      return value;
    })(),
    (() => {
      const value = structuredClone(storyboardSnapshot());
      value.shots[0]!.motion.startCrop = {
        x: 0.1,
        y: 0,
        width: 0.8,
        height: 1,
      };
      return value;
    })(),
    (() => {
      const value = structuredClone(storyboardSnapshot());
      value.shots[0]!.motion.endCrop = {
        ...value.shots[0]!.motion.startCrop,
      };
      return value;
    })(),
    (() => {
      const value = structuredClone(storyboardSnapshot());
      value.shots[0]!.id = "shot_.fixture";
      return value;
    })(),
    (() => {
      const value = structuredClone(storyboardSnapshot());
      value.shots[0]!.promptStatus = "failed";
      return value;
    })(),
  ];

  for (const invalidSnapshot of invalidSnapshots) {
    const inspect = vi.fn().mockResolvedValue(invalidSnapshot);
    registerProjectIpc(engineWith({ execute: vi.fn(), inspect }));

    await expect(
      handler(desktopChannels.episodeStoryboard)(
        {},
        { episodeId: "episode_fixture_001" },
      ),
    ).resolves.toEqual({
      ok: false,
      problem: { code: "storyboard.workspace_failed" },
    });
  }
});

function handler(channel: string): (...args: unknown[]) => unknown {
  const registered = electronBoundary.handlers.get(channel);
  expect(registered, channel).toBeDefined();
  return registered!;
}

function engineWith(overrides: {
  execute: ReturnType<typeof vi.fn>;
  inspect: ReturnType<typeof vi.fn>;
}): ProductionEngine & { retryRecovery(): Promise<null> } {
  return {
    ...overrides,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
}

function storyboardSnapshot() {
  return {
    projectRevision: "b".repeat(64),
    storyboardRevision: 1,
    promptManifestRevision: 1,
    timelineRevision: 2,
    episodeId: "episode_fixture_001",
    status: "ready",
    approvalStatus: "unapproved",
    fps: 30,
    durationFrames: 300,
    primaryAspectRatio: "9:16",
    allowedSourceRatios: ["9:16", "3:4", "4:3"],
    projectImageModel: "jimeng-4.5",
    shots: [
      {
        id: "shot_fixture_001",
        startFrame: 0,
        endFrame: 300,
        narrationSegmentIds: ["narration_segment_fixture_001"],
        narrationExcerpt: "少年踏入山门。",
        narrativeBeat: "少年进入山门",
        visualDescription: "低机位看少年踏入山门。",
        scene: "清晨的山门",
        characters: ["少年"],
        action: "抬头望向云海",
        expression: "坚定",
        composition: "低机位中景",
        lighting: "清晨柔光",
        props: ["旧布包"],
        characterStateIds: ["character_state_young"],
        textIdentityIds: ["identity_mountain_gate"],
        sourceRatio: "3:4",
        imageModel: "jimeng-4.5",
        motion: {
          type: "slow_push_in",
          startCrop: { x: 0.125, y: 0, width: 0.75, height: 1 },
          endCrop: { x: 0.2, y: 0.1, width: 0.6, height: 0.8 },
          easing: "ease_in_out",
        },
        promptId: "prompt_fixture_001",
        prompt: "仙侠写实漫画，少年踏入山门",
        negativePrompt: "文字，水印，模糊",
        promptStatus: "ready",
        userEdited: false,
        problem: null,
      },
    ],
    problem: null,
  };
}

function candidateImagesSnapshot() {
  return {
    projectRevision: "b".repeat(64),
    episodeId: "episode_fixture_001",
    promptManifestRevision: 1,
    candidateManifestRevision: 1,
    selectionManifestRevision: null,
    status: "partial",
    requestedCandidates: 4,
    totalShotCount: 1,
    completedShotCount: 1,
    shots: [
      {
        shotId: "shot_fixture_001",
        prompt: "仙侠写实漫画，少年踏入山门",
        negativePrompt: "文字，水印，模糊",
        model: "jimeng-4.5",
        sourceRatio: "3:4",
        generationInputSha256: "c".repeat(64),
        status: "partial",
        attempts: 1,
        candidates: [
          {
            id: "candidate_fixture_001_01",
            ordinal: 1,
            sha256: "d".repeat(64),
            mediaType: "image/png",
            bytes: 68,
            width: 1,
            height: 1,
          },
        ],
        failedOrdinals: [2, 3, 4],
        selection: null,
        problem: null,
      },
    ],
    interaction: null,
  };
}

function projectEpisodeIndexSnapshot() {
  return {
    projectRevision: "a".repeat(64),
    sources: [
      {
        sourceId: "source_fixture_001",
        sourceLabel: "示例源稿",
        status: "ready",
        episodes: [
          {
            id: "episode_fixture_001",
            sourceId: "source_fixture_001",
            ordinal: 1,
            status: "ready",
            actualDurationFrames: 300,
            manualPaddingFrames: 0,
            sourceStartFrame: 0,
            sourceEndFrame: 300,
            timelineRevision: 2,
          },
        ],
        problem: null,
      },
    ],
  };
}

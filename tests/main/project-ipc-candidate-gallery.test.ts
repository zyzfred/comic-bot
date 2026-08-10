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
    handle: vi.fn(
      (channel: string, handler: (...args: unknown[]) => unknown) => {
        electronBoundary.handlers.set(channel, handler);
      },
    ),
  },
}));

vi.mock("../../src/main/trusted-ipc", () => ({
  isTrustedMainFrame: () => true,
}));

afterEach(() => {
  electronBoundary.handlers.clear();
});

test("Candidate selection IPC persists one exact revision-bound choice and returns the overlaid snapshot", async () => {
  const snapshot = candidateImagesSnapshot();
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_candidate_selection",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }));
  const request = candidateSelectionRequest();

  await expect(
    handler(desktopChannels.episodeCandidateImageSelect)({}, request),
  ).resolves.toEqual({ ok: true, value: snapshot });
  expect(execute).toHaveBeenCalledWith({
    type: "episode.images.selection.set",
    commandId: expect.stringMatching(/^command_/u),
    input: request,
  });
  expect(inspect).toHaveBeenCalledWith({
    type: "episode.candidate_images",
    input: { episodeId: request.episodeId },
  });
});

test("Candidate Images IPC saves the Project JiMeng model before any image submission", async () => {
  const snapshot = {
    ...candidateImagesSnapshot(),
    projectRevision: "c".repeat(64),
    projectImageModel: "jimeng-5.0-lite",
    promptManifestRevision: null,
    candidateManifestRevision: null,
    selectionManifestRevision: null,
    status: "not_started",
    totalShotCount: 0,
    completedShotCount: 0,
    shots: [],
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_candidate_model",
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
    model: "jimeng-5.0-lite" as const,
  };

  await expect(
    handler(desktopChannels.episodeCandidateImageModelUpdate)({}, request),
  ).resolves.toEqual({ ok: true, value: snapshot });
  expect(execute).toHaveBeenCalledWith({
    type: "project.image_generation.model.update",
    commandId: expect.stringMatching(/^command_/u),
    input: {
      expectedProjectRevision: request.expectedProjectRevision,
      model: request.model,
    },
  });
  expect(inspect).toHaveBeenLastCalledWith({
    type: "episode.candidate_images",
    input: { episodeId: request.episodeId },
  });
  expect(
    execute.mock.calls.some(
      ([command]) => command?.type === "episode.images.browser.open",
    ),
  ).toBe(false);

  execute.mockClear();
  await expect(
    handler(desktopChannels.episodeCandidateImageModelUpdate)(
      {},
      {
        ...request,
        model: "jimeng-9.9",
      },
    ),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(execute).not.toHaveBeenCalled();
});

test("Candidate Images IPC rejects an unknown Episode before changing its model", async () => {
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_candidate_model_unknown_episode",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue({
    projectRevision: "a".repeat(64),
    sources: [],
  });
  registerProjectIpc(engineWith({ execute, inspect }));

  const result = await handler(
    desktopChannels.episodeCandidateImageModelUpdate,
  )(
    {},
    {
      episodeId: "episode_missing_001",
      expectedProjectRevision: "a".repeat(64),
      model: "jimeng-4.0",
    },
  );

  expect(result).toEqual({
    ok: false,
    problem: { code: "episode.not_found" },
  });
  expect(inspect).toHaveBeenCalledWith({ type: "project.episode_index" });
  expect(execute).not.toHaveBeenCalled();
});

test("Candidate Images IPC compiles prompts without opening the JiMeng browser", async () => {
  const snapshot = candidateImagesSnapshot();
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_candidate_prompts",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }));
  const request = {
    episodeId: "episode_fixture_001",
    expectedProjectRevision: "a".repeat(64),
  };

  await expect(
    handler(desktopChannels.episodeCandidateImagePromptsCompile)({}, request),
  ).resolves.toEqual({ ok: true, value: snapshot });
  expect(execute).toHaveBeenCalledWith({
    type: "episode.prompts.compile",
    commandId: expect.stringMatching(/^command_/u),
    input: request,
  });
  expect(
    execute.mock.calls.some(
      ([command]) => command?.type === "episode.images.browser.open",
    ),
  ).toBe(false);
});

test("Candidate preview IPC grants only the current Utility authority as an opaque image capability", async () => {
  const request = candidatePreviewRequest();
  const authority = candidatePreviewAuthority();
  const projectIdentity = {
    schemaVersion: 2,
    projectId: "project_fixture_001",
    packagePath: "/Users/private/fixture.staticcomic",
    device: "16777234",
    inode: "987654",
  };
  const inspect = vi.fn(async (query: { type: string }) =>
    query.type === "project.runtime_identity" ? projectIdentity : authority,
  );
  const grantCandidateImage = vi.fn().mockResolvedValue({
    mediaUrl: "static-comic-media://image/0123456789abcdef0123456789abcdef",
    mediaType: "image/png",
    byteLength: 42,
  });
  const release = vi.fn();
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      grantCandidateImage,
      release,
      revokeAll: vi.fn(),
    },
  });

  const result = await handler(desktopChannels.episodeCandidateImagePreview)(
    {},
    request,
  );

  expect(result).toEqual({
    ok: true,
    value: {
      mediaUrl: "static-comic-media://image/0123456789abcdef0123456789abcdef",
      mediaType: "image/png",
      byteLength: 42,
    },
  });
  expect(JSON.stringify(result)).not.toMatch(/Users|relativePath|episodes\//u);
  expect(grantCandidateImage).toHaveBeenCalledWith({
    projectIdentity,
    episodeId: request.episodeId,
    shotId: request.shotId,
    candidateId: request.candidateId,
    relativePath: authority.relativePath,
    sha256: request.expectedCandidateSha256,
    mediaType: "image/png",
    bytes: 68,
  });
  expect(inspect).toHaveBeenCalledWith({ type: "project.runtime_identity" });
  expect(inspect).toHaveBeenCalledWith({
    type: "episode.candidate_image_media",
    input: {
      episodeId: request.episodeId,
      shotId: request.shotId,
      candidateId: request.candidateId,
    },
  });
  expect(release).not.toHaveBeenCalled();
});

test("Candidate preview IPC never grants media authority for a newer read-only Project", async () => {
  const request = candidatePreviewRequest();
  const authority = candidatePreviewAuthority();
  const projectIdentity = {
    schemaVersion: 3,
    projectId: "project_fixture_001",
    packagePath: "/Users/private/fixture.staticcomic",
    device: "16777234",
    inode: "987654",
  };
  const inspect = vi.fn(async (query: { type: string }) =>
    query.type === "project.runtime_identity" ? projectIdentity : authority,
  );
  const grantCandidateImage = vi.fn();
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      grantCandidateImage,
      release: vi.fn(),
      revokeAll: vi.fn(),
    },
  });

  await expect(
    handler(desktopChannels.episodeCandidateImagePreview)({}, request),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "project.read_only", retryable: false },
  });
  expect(grantCandidateImage).not.toHaveBeenCalled();
});

test("Candidate selection IPC rejects unknown fields and exposes only stable stale metadata", async () => {
  const execute = vi.fn();
  const inspect = vi.fn().mockResolvedValue(candidateImagesSnapshot());
  registerProjectIpc(engineWith({ execute, inspect }));
  const request = candidateSelectionRequest();

  await expect(
    handler(desktopChannels.episodeCandidateImageSelect)(
      {},
      {
        ...request,
        relativePath:
          "/Users/private/fixture.staticcomic/episodes/episode_fixture_001/candidate.png",
      },
    ),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(execute).not.toHaveBeenCalled();

  execute.mockRejectedValueOnce(
    new ProductionProblem(
      "selection_manifest.revision_stale",
      "raw Utility failure at /Users/private/fixture.staticcomic",
      { retryable: true },
    ),
  );
  const stale = await handler(desktopChannels.episodeCandidateImageSelect)(
    {},
    request,
  );
  expect(stale).toEqual({
    ok: false,
    problem: {
      code: "selection_manifest.revision_stale",
      retryable: true,
    },
  });
  expect(JSON.stringify(stale)).not.toMatch(/raw Utility|\/Users\/private/u);
  expect(inspect).not.toHaveBeenCalled();
});

test("Candidate preview IPC fails closed on stale CAS and revokes a grant if authority changes", async () => {
  const request = candidatePreviewRequest();
  const authority = candidatePreviewAuthority();
  const projectIdentity = {
    schemaVersion: 2,
    projectId: "project_fixture_001",
    packagePath: "/Users/private/fixture.staticcomic",
    device: "16777234",
    inode: "987654",
  };
  let mediaReads = 0;
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") return projectIdentity;
    mediaReads += 1;
    return mediaReads === 1
      ? authority
      : { ...authority, projectRevision: "e".repeat(64) };
  });
  const mediaUrl =
    "static-comic-media://image/fedcba9876543210fedcba9876543210";
  const grantCandidateImage = vi.fn().mockResolvedValue({
    mediaUrl,
    mediaType: authority.mediaType,
    byteLength: authority.bytes,
  });
  const release = vi.fn();
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      grantCandidateImage,
      release,
      revokeAll: vi.fn(),
    },
  });

  const result = await handler(desktopChannels.episodeCandidateImagePreview)(
    {},
    request,
  );

  expect(result).toEqual({
    ok: false,
    problem: { code: "images.preview_stale", retryable: true },
  });
  expect(grantCandidateImage).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledWith(mediaUrl);
  expect(JSON.stringify(result)).not.toMatch(/Users|relativePath|episodes\//u);

  mediaReads = 0;
  inspect.mockImplementation(async (query: { type: string }) =>
    query.type === "project.runtime_identity" ? projectIdentity : authority,
  );
  grantCandidateImage.mockClear();
  release.mockClear();
  const staleRequest = {
    ...request,
    expectedCandidateManifestRevision: 1,
  };
  await expect(
    handler(desktopChannels.episodeCandidateImagePreview)({}, staleRequest),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "images.preview_stale", retryable: true },
  });
  expect(grantCandidateImage).not.toHaveBeenCalled();
  expect(release).not.toHaveBeenCalled();
});

test("Candidate preview IPC revokes a delayed grant when the active Project session changes", async () => {
  const request = candidatePreviewRequest();
  const authority = candidatePreviewAuthority();
  const firstProject = {
    schemaVersion: 2,
    projectId: "project_first_001",
    packagePath: "/Users/private/first.staticcomic",
    device: "16777234",
    inode: "987654",
  };
  const secondProject = {
    ...firstProject,
    projectId: "project_second_001",
    packagePath: "/Users/private/second.staticcomic",
    inode: "987655",
  };
  let identityReads = 0;
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type !== "project.runtime_identity") return authority;
    identityReads += 1;
    return identityReads < 3 ? firstProject : secondProject;
  });
  const mediaUrl =
    "static-comic-media://image/abcdef0123456789abcdef0123456789";
  const grantCandidateImage = vi.fn().mockResolvedValue({
    mediaUrl,
    mediaType: authority.mediaType,
    byteLength: authority.bytes,
  });
  const release = vi.fn();
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      grantCandidateImage,
      release,
      revokeAll: vi.fn(),
    },
  });

  await expect(
    handler(desktopChannels.episodeCandidateImagePreview)({}, request),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "images.preview_stale", retryable: true },
  });

  expect(grantCandidateImage).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledWith(mediaUrl);
});

test("Candidate preview IPC rejects extra request or Utility fields without exposing a path", async () => {
  const request = candidatePreviewRequest();
  const inspect = vi.fn().mockResolvedValue({
    ...candidatePreviewAuthority(),
    packagePath: "/Users/private/fixture.staticcomic",
  });
  const grantCandidateImage = vi.fn();
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      grantCandidateImage,
      release: vi.fn(),
      revokeAll: vi.fn(),
    },
  });

  await expect(
    handler(desktopChannels.episodeCandidateImagePreview)(
      {},
      {
        ...request,
        ordinal: 1,
      },
    ),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(inspect).not.toHaveBeenCalled();

  const identity = {
    schemaVersion: 2,
    projectId: "project_fixture_001",
    packagePath: "/Users/private/fixture.staticcomic",
    device: "16777234",
    inode: "987654",
  };
  inspect.mockImplementation(async (query: { type: string }) =>
    query.type === "project.runtime_identity"
      ? identity
      : {
          ...candidatePreviewAuthority(),
          packagePath: "/Users/private/fixture.staticcomic",
        },
  );
  const malformed = await handler(desktopChannels.episodeCandidateImagePreview)(
    {},
    request,
  );
  expect(malformed).toEqual({
    ok: false,
    problem: { code: "images.preview_unavailable" },
  });
  expect(JSON.stringify(malformed)).not.toContain("/Users/private");
  expect(grantCandidateImage).not.toHaveBeenCalled();
});

test("Candidate preview release accepts only an opaque image token", async () => {
  const release = vi.fn();
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect: vi.fn() }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      grantCandidateImage: vi.fn(),
      release,
      revokeAll: vi.fn(),
    },
  });
  const mediaUrl =
    "static-comic-media://image/0123456789abcdef0123456789abcdef";

  await expect(
    handler(desktopChannels.episodeCandidateImagePreviewRelease)(
      {},
      { mediaUrl },
    ),
  ).resolves.toEqual({ ok: true, value: null });
  expect(release).toHaveBeenCalledWith(mediaUrl);

  release.mockClear();
  await expect(
    handler(desktopChannels.episodeCandidateImagePreviewRelease)(
      {},
      {
        mediaUrl: "static-comic-media://audio/0123456789abcdef0123456789abcdef",
      },
    ),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(release).not.toHaveBeenCalled();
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

function candidateSelectionRequest() {
  return {
    episodeId: "episode_fixture_001",
    shotId: "shot_fixture_001",
    generationInputSha256: "c".repeat(64),
    candidateId: "candidate_fixture_001_01",
    candidateOrdinal: 1 as const,
    candidateArtifactSha256: "d".repeat(64),
    expectedProjectRevision: "a".repeat(64),
    expectedCandidateManifestRevision: 2,
    expectedSelectionManifestRevision: 1,
  };
}

function candidatePreviewRequest() {
  return {
    episodeId: "episode_fixture_001",
    shotId: "shot_fixture_001",
    candidateId: "candidate_fixture_001_01",
    expectedProjectRevision: "a".repeat(64),
    expectedCandidateManifestRevision: 2,
    expectedCandidateSha256: "d".repeat(64),
  };
}

function candidatePreviewAuthority() {
  const request = candidatePreviewRequest();
  return {
    episodeId: request.episodeId,
    shotId: request.shotId,
    candidateId: request.candidateId,
    projectRevision: request.expectedProjectRevision,
    candidateManifestRevision: request.expectedCandidateManifestRevision,
    relativePath:
      `episodes/${request.episodeId}/images/${request.shotId}/` +
      `candidate_01.${request.expectedCandidateSha256}.png`,
    sha256: request.expectedCandidateSha256,
    mediaType: "image/png" as const,
    bytes: 68,
  };
}

function candidateImagesSnapshot() {
  return {
    projectRevision: "b".repeat(64),
    projectImageModel: "jimeng-4.6",
    episodeId: "episode_fixture_001",
    promptManifestRevision: 1,
    candidateManifestRevision: 2,
    selectionManifestRevision: 2,
    status: "partial",
    requestedCandidates: 4,
    totalShotCount: 1,
    completedShotCount: 1,
    shots: [
      {
        shotId: "shot_fixture_001",
        prompt: "仙侠写实漫画，少年踏入山门",
        negativePrompt: "",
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
        selection: {
          candidateId: "candidate_fixture_001_01",
          ordinal: 1,
          sha256: "d".repeat(64),
          mode: "manual",
        },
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

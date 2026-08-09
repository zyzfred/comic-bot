import { afterEach, expect, test, vi } from "vitest";

import type { ProductionEngine } from "../../src/engine/production-engine";
import { registerProjectIpc } from "../../src/main/project-ipc";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  showItemInFolder: vi.fn(),
}));

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [],
    getFocusedWindow: () => null,
  },
  dialog: { showOpenDialog: vi.fn() },
  shell: { showItemInFolder: electronBoundary.showItemInFolder },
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
  electronBoundary.showItemInFolder.mockReset();
});

test("render IPC starts and cancels only revision-bound background runs", async () => {
  const snapshot = renderSnapshot();
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_render_fixture",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }));
  const start = renderStartRequest();

  await expect(
    handler(desktopChannels.episodeRenderStart)({}, start),
  ).resolves.toEqual({ ok: true, value: snapshot });
  expect(execute).toHaveBeenCalledWith({
    type: "episode.render.start",
    commandId: expect.stringMatching(/^command_/u),
    input: start,
  });
  expect(inspect).toHaveBeenCalledWith({
    type: "episode.render",
    input: { episodeId: start.episodeId },
  });

  execute.mockClear();
  inspect.mockClear();
  const cancel = {
    episodeId: start.episodeId,
    runId: "render_run_fixture_001",
  };
  await expect(
    handler(desktopChannels.episodeRenderCancel)({}, cancel),
  ).resolves.toEqual({ ok: true, value: snapshot });
  expect(execute).toHaveBeenCalledWith({
    type: "episode.render.cancel",
    commandId: expect.stringMatching(/^command_/u),
    input: cancel,
  });
});

test("render video IPC grants only a current Utility authority as an opaque capability", async () => {
  const request = renderVideoRequest();
  const authority = renderVideoAuthority();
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
  const grantVideo = vi.fn().mockResolvedValue({
    mediaUrl: "static-comic-media://video/0123456789abcdef0123456789abcdef",
    mediaType: "video/mp4",
    byteLength: authority.bytes,
  });
  const release = vi.fn();
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      grantVideo,
      release,
      revokeAll: vi.fn(),
    },
  });

  const result = await handler(desktopChannels.episodeRenderVideo)({}, request);

  expect(result).toEqual({
    ok: true,
    value: {
      mediaUrl:
        "static-comic-media://video/0123456789abcdef0123456789abcdef",
      mediaType: "video/mp4",
      byteLength: authority.bytes,
    },
  });
  expect(JSON.stringify(result)).not.toMatch(/Users|relativePath|episodes\//u);
  expect(grantVideo).toHaveBeenCalledWith({
    projectIdentity,
    episodeId: authority.episodeId,
    kind: authority.kind,
    relativePath: authority.relativePath,
    sha256: authority.sha256,
    bytes: authority.bytes,
  });
  expect(inspect).toHaveBeenCalledWith({
    type: "episode.render_media",
    input: { episodeId: request.episodeId, kind: request.kind },
  });
  expect(release).not.toHaveBeenCalled();
});

test("render reveal IPC validates current final authority and shows only that MP4 in Finder", async () => {
  const request = { ...renderVideoRequest(), kind: "final" as const };
  const authority = { ...renderVideoAuthority(), kind: "final" as const };
  authority.relativePath = `episodes/${request.episodeId}/renders/final.mp4`;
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
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect }));

  const result = await handler(desktopChannels.episodeRenderReveal)(
    {},
    request,
  );

  expect(result).toEqual({ ok: true, value: null });
  expect(electronBoundary.showItemInFolder).toHaveBeenCalledWith(
    "/Users/private/fixture.staticcomic/episodes/episode_fixture_001/renders/final.mp4",
  );
  expect(JSON.stringify(result)).not.toMatch(/Users|relativePath|episodes\//u);
  expect(inspect).toHaveBeenCalledWith({
    type: "episode.render_media",
    input: { episodeId: request.episodeId, kind: "final" },
  });
});

test("render reveal IPC refuses to locate a final whose authority changes during the request", async () => {
  const request = { ...renderVideoRequest(), kind: "final" as const };
  const authority = {
    ...renderVideoAuthority(),
    kind: "final" as const,
    relativePath: `episodes/${request.episodeId}/renders/final.mp4`,
  };
  const projectIdentity = {
    schemaVersion: 2,
    projectId: "project_fixture_001",
    packagePath: "/Users/private/fixture.staticcomic",
    device: "16777234",
    inode: "987654",
  };
  let authorityReads = 0;
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") return projectIdentity;
    authorityReads += 1;
    return authorityReads === 1
      ? authority
      : { ...authority, sha256: "c".repeat(64) };
  });
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect }));

  await expect(
    handler(desktopChannels.episodeRenderReveal)({}, request),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "render.video_stale", retryable: true },
  });
  expect(electronBoundary.showItemInFolder).not.toHaveBeenCalled();
});

test("render video IPC fails closed and revokes the capability when authority changes", async () => {
  const request = renderVideoRequest();
  const authority = renderVideoAuthority();
  const projectIdentity = {
    schemaVersion: 2,
    projectId: "project_fixture_001",
    packagePath: "/Users/private/fixture.staticcomic",
    device: "16777234",
    inode: "987654",
  };
  let authorityReads = 0;
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") return projectIdentity;
    authorityReads += 1;
    return authorityReads === 1
      ? authority
      : { ...authority, sha256: "c".repeat(64) };
  });
  const mediaUrl =
    "static-comic-media://video/fedcba9876543210fedcba9876543210";
  const grantVideo = vi.fn().mockResolvedValue({
    mediaUrl,
    mediaType: "video/mp4",
    byteLength: authority.bytes,
  });
  const release = vi.fn();
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      grantVideo,
      release,
      revokeAll: vi.fn(),
    },
  });

  await expect(
    handler(desktopChannels.episodeRenderVideo)({}, request),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "render.video_stale", retryable: true },
  });
  expect(grantVideo).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledWith(mediaUrl);
});

test("render IPC rejects unknown fields and releases only opaque video tokens", async () => {
  const execute = vi.fn();
  const release = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect: vi.fn() }), {
    narrationMediaGrants: {
      grant: vi.fn(),
      grantVideo: vi.fn(),
      release,
      revokeAll: vi.fn(),
    },
  });

  await expect(
    handler(desktopChannels.episodeRenderStart)({}, {
      ...renderStartRequest(),
      browserSession: "jimeng",
    }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(execute).not.toHaveBeenCalled();

  const mediaUrl =
    "static-comic-media://video/0123456789abcdef0123456789abcdef";
  await expect(
    handler(desktopChannels.episodeRenderVideoRelease)({}, { mediaUrl }),
  ).resolves.toEqual({ ok: true, value: null });
  expect(release).toHaveBeenCalledWith(mediaUrl);

  release.mockClear();
  await expect(
    handler(desktopChannels.episodeRenderVideoRelease)({}, {
      mediaUrl:
        "static-comic-media://image/0123456789abcdef0123456789abcdef",
    }),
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

function renderStartRequest() {
  return {
    episodeId: "episode_fixture_001",
    target: "preview" as const,
    expectedProjectRevision: "a".repeat(64),
    expectedTimelineRevision: 2,
    expectedCandidateManifestRevision: 3,
    expectedSelectionManifestRevision: 2,
  };
}

function renderVideoRequest() {
  return {
    episodeId: "episode_fixture_001",
    kind: "preview" as const,
    expectedProjectRevision: "a".repeat(64),
    expectedTimelineRevision: 2,
    expectedSha256: "b".repeat(64),
  };
}

function renderVideoAuthority() {
  const request = renderVideoRequest();
  return {
    episodeId: request.episodeId,
    kind: request.kind,
    projectRevision: request.expectedProjectRevision,
    timelineRevision: request.expectedTimelineRevision,
    renderManifestRevision: 4,
    relativePath: `episodes/${request.episodeId}/renders/${request.kind}.mp4`,
    sha256: request.expectedSha256,
    bytes: 1024,
    mediaType: "video/mp4" as const,
  };
}

function renderSnapshot() {
  return {
    projectRevision: "a".repeat(64),
    timelineRevision: 2,
    episodeId: "episode_fixture_001",
    runId: "render_run_fixture_001",
    status: "running",
    activeTarget: "preview",
    retryTarget: null,
    completedShotCount: 1,
    totalShotCount: 3,
    finalTimeline: {
      revision: 1,
      durationFrames: 9_000,
      fps: 30,
      width: 2_560,
      height: 1_440,
      shotCount: 3,
      subtitleCount: 4,
    },
    preview: null,
    final: null,
    warning: null,
    problem: null,
  };
}

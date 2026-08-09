import { expect, test, vi } from "vitest";

import type { ProductionEngine } from "../../src/engine/production-engine";
import { registerProjectIpc } from "../../src/main/project-ipc";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  showOpenDialog: vi.fn(),
}));

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [],
    getFocusedWindow: () => null,
  },
  dialog: {
    showOpenDialog: electronBoundary.showOpenDialog,
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      electronBoundary.handlers.set(channel, handler);
    }),
  },
}));

vi.mock("../../src/main/trusted-ipc", () => ({
  isTrustedMainFrame: () => true,
}));

test("the Episode BGM IPC returns an artifact-opaque workspace projection", async () => {
  const workspace = {
    projectRevision: "a".repeat(64),
    timelineRevision: 2,
    episodeId: "episode_fixture_001",
    status: "ready" as const,
    fps: 30 as const,
    snapToleranceFrames: 9,
    ducking: {
      enabled: true as const,
      targetGainDb: -18,
      attackFrames: 3,
      releaseFrames: 12,
    },
    tracks: [
      {
        artifactId: `artifact_bgm_${"b".repeat(64)}`,
        originalFilename: "山门.wav",
        relativePath:
          `episodes/episode_fixture_001/bgm/assets/artifact_bgm_${"b".repeat(64)}.wav`,
        absolutePath: "/Users/fixture/Music/山门.wav",
        sha256: "b".repeat(64),
        mediaType: "audio/wav" as const,
        durationFrames: 300,
        sampleRateHz: 48_000,
        channels: 2,
        bpm: 120,
        integratedLoudnessLufs: -16,
        waveform: [0.1, 0.8, 0.4],
        beats: [{ frame: 0, strength: 1, kind: "downbeat" as const }],
        sections: [
          { startFrame: 0, endFrame: 300, energy: 0.7, label: "主段" },
        ],
      },
    ],
    clips: [
      {
        id: "bgm_clip_fixture",
        artifactId: `artifact_bgm_${"b".repeat(64)}`,
        timelineStartFrame: 0,
        timelineEndFrame: 300,
        sourceStartFrame: 0,
        sourceEndFrame: 300,
        gainDb: -12,
        loop: false,
      },
    ],
    roughMix: {
      sha256: "c".repeat(64),
      mediaType: "audio/wav" as const,
      durationFrames: 300,
      sampleRateHz: 48_000,
      channels: 2,
      integratedLoudnessLufs: -15,
      relativePath:
        `episodes/episode_fixture_001/bgm/rough-mix.${"c".repeat(64)}.wav`,
    },
    problem: null,
  };
  const inspect = vi.fn().mockResolvedValue(workspace);
  const engine = {
    execute: vi.fn(),
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);

  const handler = electronBoundary.handlers.get(desktopChannels.episodeBgm);
  await expect(
    handler!({}, { episodeId: "episode_fixture_001" }),
  ).resolves.toEqual({
    ok: true,
    value: {
      projectRevision: workspace.projectRevision,
      timelineRevision: 2,
      episodeId: "episode_fixture_001",
      status: "ready",
      fps: 30,
      snapToleranceFrames: 9,
      ducking: workspace.ducking,
      tracks: [
        {
          trackId: "bgm_track_01",
          originalFilename: "山门.wav",
          mediaType: "audio/wav",
          durationFrames: 300,
          sampleRateHz: 48_000,
          channels: 2,
          bpm: 120,
          integratedLoudnessLufs: -16,
          waveform: [0.1, 0.8, 0.4],
          beats: [{ frame: 0, strength: 1, kind: "downbeat" }],
          sections: [
            { startFrame: 0, endFrame: 300, energy: 0.7, label: "主段" },
          ],
        },
      ],
      clips: [
        {
          id: "bgm_clip_fixture",
          trackId: "bgm_track_01",
          timelineStartFrame: 0,
          timelineEndFrame: 300,
          sourceStartFrame: 0,
          sourceEndFrame: 300,
          gainDb: -12,
          loop: false,
        },
      ],
      roughMix: {
        mediaType: "audio/wav",
        durationFrames: 300,
        sampleRateHz: 48_000,
        channels: 2,
        integratedLoudnessLufs: -15,
      },
      problem: null,
    },
  });
  expect(inspect).toHaveBeenCalledWith({
    type: "episode.bgm",
    input: { episodeId: "episode_fixture_001" },
  });
  const serialized = JSON.stringify(
    await handler!({}, { episodeId: "episode_fixture_001" }),
  );
  expect(serialized).not.toContain("relativePath");
  expect(serialized).not.toContain("/Users/fixture");
  expect(serialized).not.toContain("artifact_bgm_");
  expect(serialized).not.toContain(`"sha256":"${"b".repeat(64)}"`);
  expect(serialized).not.toContain(`"sha256":"${"c".repeat(64)}"`);
});

test("the Episode BGM import IPC keeps the chosen host path inside Main", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/Users/fixture/Music/山门.wav"],
  });
  const imported = {
    projectRevision: "d".repeat(64),
    timelineRevision: 2,
    episodeId: "episode_fixture_001",
    status: "selected" as const,
    fps: 30 as const,
    snapToleranceFrames: 9,
    ducking: {
      enabled: true as const,
      targetGainDb: -18,
      attackFrames: 3,
      releaseFrames: 12,
    },
    tracks: [],
    clips: [],
    roughMix: null,
    problem: null,
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue(imported);
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const request = {
    episodeId: "episode_fixture_001",
    expectedProjectRevision: "a".repeat(64),
    expectedTimelineRevision: 2,
  };

  const handler = electronBoundary.handlers.get(
    desktopChannels.chooseAndImportEpisodeBgm,
  );
  const result = await handler!({}, request);

  expect(execute).toHaveBeenCalledWith({
    type: "episode.bgm.import",
    commandId: expect.stringMatching(/^command_/u),
    input: {
      ...request,
      sourcePath: "/Users/fixture/Music/山门.wav",
    },
  });
  expect(result).toEqual({ ok: true, value: imported });
  expect(JSON.stringify(result)).not.toContain("/Users/fixture");
  expect(electronBoundary.showOpenDialog).toHaveBeenCalledWith({
    properties: ["openFile"],
    filters: [{ name: "音乐库", extensions: ["mp3", "wav", "flac"] }],
  });
});

test("the Episode BGM default IPC imports the packaged track without exposing its path", async () => {
  const selected = {
    projectRevision: "d".repeat(64),
    timelineRevision: 2,
    episodeId: "episode_fixture_001",
    status: "selected" as const,
    fps: 30 as const,
    snapToleranceFrames: 9,
    ducking: {
      enabled: true as const,
      targetGainDb: -18,
      attackFrames: 3,
      releaseFrames: 12,
    },
    tracks: [],
    clips: [],
    roughMix: null,
    problem: null,
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const engine = {
    execute,
    inspect: vi.fn().mockResolvedValue(selected),
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const request = {
    episodeId: "episode_fixture_001",
    expectedProjectRevision: "a".repeat(64),
    expectedTimelineRevision: 2,
  };

  const handler = electronBoundary.handlers.get(
    desktopChannels.episodeBgmDefaultEnsure,
  );
  await expect(handler!({}, request)).resolves.toEqual({
    ok: true,
    value: selected,
  });
  expect(execute).toHaveBeenCalledWith({
    type: "episode.bgm.default.ensure",
    commandId: expect.stringMatching(/^command_/u),
    input: request,
  });
});

test("the Episode BGM plan IPC saves one complete revision-bound value", async () => {
  const artifactId = `artifact_bgm_${"b".repeat(64)}`;
  const saved = {
    projectRevision: "e".repeat(64),
    timelineRevision: 2,
    episodeId: "episode_fixture_001",
    status: "selected" as const,
    fps: 30 as const,
    snapToleranceFrames: 12,
    ducking: {
      enabled: true as const,
      targetGainDb: -20,
      attackFrames: 4,
      releaseFrames: 10,
    },
    tracks: [],
    clips: [],
    roughMix: null,
    problem: null,
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const engine = {
    execute,
    inspect: vi
      .fn()
      .mockResolvedValueOnce({
        ...saved,
        projectRevision: "d".repeat(64),
        tracks: [{ artifactId }],
      })
      .mockResolvedValueOnce(saved),
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const request = {
    episodeId: "episode_fixture_001",
    expectedProjectRevision: "d".repeat(64),
    expectedTimelineRevision: 2,
    plan: {
      snapToleranceFrames: 12,
      ducking: {
        enabled: true as const,
        targetGainDb: -20,
        attackFrames: 4,
        releaseFrames: 10,
      },
      clips: [
        {
          id: "bgm_clip_fixture",
          trackId: "bgm_track_01",
          timelineStartFrame: 0,
          timelineEndFrame: 300,
          sourceStartFrame: 15,
          sourceEndFrame: 240,
          gainDb: -12,
          loop: true,
          fadeInFrames: 12,
          fadeOutFrames: 12,
        },
      ],
    },
  };

  const handler = electronBoundary.handlers.get(
    desktopChannels.episodeBgmPlanSave,
  );
  await expect(handler!({}, request)).resolves.toEqual({
    ok: true,
    value: saved,
  });
  const { trackId: _trackId, ...engineClip } = request.plan.clips[0]!;
  expect(execute).toHaveBeenCalledWith({
    type: "episode.bgm.plan.save",
    commandId: expect.stringMatching(/^command_/u),
    input: {
      ...request,
      plan: {
        ...request.plan,
        clips: [
          {
            ...engineClip,
            artifactId,
          },
        ],
      },
    },
  });
});

test("the Episode BGM rough-mix IPC forwards one bounded generation command", async () => {
  const generated = {
    projectRevision: "f".repeat(64),
    timelineRevision: 2,
    episodeId: "episode_fixture_001",
    status: "ready" as const,
    fps: 30 as const,
    snapToleranceFrames: 9,
    ducking: {
      enabled: true as const,
      targetGainDb: -18,
      attackFrames: 3,
      releaseFrames: 12,
    },
    tracks: [],
    clips: [],
    roughMix: {
      sha256: "c".repeat(64),
      mediaType: "audio/wav" as const,
      durationFrames: 300,
      sampleRateHz: 48_000,
      channels: 2,
      integratedLoudnessLufs: -15,
    },
    problem: null,
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const engine = {
    execute,
    inspect: vi.fn().mockResolvedValue(generated),
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const request = {
    episodeId: "episode_fixture_001",
    expectedProjectRevision: "e".repeat(64),
    expectedTimelineRevision: 2,
    snapToleranceFrames: 9,
  };

  const handler = electronBoundary.handlers.get(
    desktopChannels.episodeBgmRoughMixGenerate,
  );
  const { sha256: _sha256, ...desktopRoughMix } = generated.roughMix;
  await expect(handler!({}, request)).resolves.toEqual({
    ok: true,
    value: { ...generated, roughMix: desktopRoughMix },
  });
  expect(execute).toHaveBeenCalledWith({
    type: "episode.bgm.rough_mix.generate",
    commandId: expect.stringMatching(/^command_/u),
    input: request,
  });
});

test("the narration-led Beat Map IPC submits no music path or rough-mix settings", async () => {
  const generated = {
    projectRevision: "f".repeat(64),
    timelineRevision: 2,
    episodeId: "episode_fixture_001",
    status: "ready" as const,
    fps: 30 as const,
    snapToleranceFrames: 9,
    ducking: {
      enabled: true as const,
      targetGainDb: -18,
      attackFrames: 3,
      releaseFrames: 12,
    },
    tracks: [],
    clips: [],
    roughMix: null,
    problem: null,
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const engine = {
    execute,
    inspect: vi.fn().mockResolvedValue(generated),
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const request = {
    episodeId: "episode_fixture_001",
    expectedProjectRevision: "e".repeat(64),
    expectedTimelineRevision: 2,
  };

  const handler = electronBoundary.handlers.get(
    desktopChannels.episodeBgmNarrationLedGenerate,
  );
  await expect(handler!({}, request)).resolves.toEqual({
    ok: true,
    value: generated,
  });
  expect(execute).toHaveBeenCalledWith({
    type: "episode.bgm.narration_led.generate",
    commandId: expect.stringMatching(/^command_/u),
    input: request,
  });
});

test("the Episode BGM audio IPC grants and releases a path-free track capability", async () => {
  const identity = {
    schemaVersion: 2,
    projectId: "project_fixture",
    packagePath: "/tmp/project_fixture.staticcomic",
    device: "1",
    inode: "2",
  };
  const artifactId = `artifact_bgm_${"b".repeat(64)}`;
  const reference = {
    mediaType: "audio/wav" as const,
    relativePath:
      `episodes/episode_fixture_001/bgm/assets/${artifactId}.wav`,
    sha256: "b".repeat(64),
  };
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") {
      return identity;
    }
    if (query.type === "episode.bgm") {
      return {
        projectRevision: "a".repeat(64),
        timelineRevision: 2,
        tracks: [{ artifactId }],
      };
    }
    return reference;
  });
  const grant = vi.fn().mockResolvedValue({
    mediaType: "audio/wav",
    playbackUrl: "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    byteLength: 48_000,
  });
  const release = vi.fn();
  const engine = {
    execute: vi.fn(),
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine, {
    narrationMediaGrants: { grant, release, revokeAll: vi.fn() },
  });
  const request = {
    episodeId: "episode_fixture_001",
    expectedProjectRevision: "a".repeat(64),
    expectedTimelineRevision: 2,
    target: { kind: "track" as const, trackId: "bgm_track_01" },
  };

  const handler = electronBoundary.handlers.get(desktopChannels.episodeBgmAudio);
  const result = await handler!({}, request);

  expect(result).toEqual({
    ok: true,
    value: {
      mediaType: "audio/wav",
      playbackUrl: "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      byteLength: 48_000,
    },
  });
  expect(JSON.stringify(result)).not.toMatch(
    /project_fixture\.staticcomic|episodes\/|relativePath|sha256|audioBytes/u,
  );
  expect(inspect).toHaveBeenCalledWith({
    type: "episode.bgm.audio",
    input: {
      episodeId: "episode_fixture_001",
      target: { kind: "track", artifactId },
    },
  });
  expect(grant).toHaveBeenCalledWith({
    projectIdentity: identity,
    ...reference,
  });

  const releaseHandler = electronBoundary.handlers.get(
    desktopChannels.episodeBgmAudioRelease,
  );
  await expect(
    releaseHandler!({}, {
      playbackUrl: "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    }),
  ).resolves.toEqual({ ok: true, value: null });
  expect(release).toHaveBeenCalledWith(
    "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  );
});

test.each([
  ["Project", "a".repeat(64), 3, "project.revision_stale"],
  ["Timeline", "b".repeat(64), 2, "episode.timeline_revision_stale"],
])(
  "an Episode BGM audio request from an old %s revision cannot authorize the current track mapping",
  async (_authority, expectedProjectRevision, expectedTimelineRevision, problemCode) => {
    const identity = {
      schemaVersion: 2,
      projectId: "project_fixture",
      packagePath: "/tmp/project_fixture.staticcomic",
      device: "1",
      inode: "2",
    };
    const currentArtifactId = `artifact_bgm_${"c".repeat(64)}`;
    const inspect = vi.fn(async (query: { type: string }) => {
      if (query.type === "project.runtime_identity") {
        return identity;
      }
      if (query.type === "episode.bgm") {
        return {
          projectRevision: "b".repeat(64),
          timelineRevision: 3,
          tracks: [{ artifactId: currentArtifactId }],
        };
      }
      throw new Error("A stale request must not resolve a media reference.");
    });
    const grant = vi.fn();
    const engine = {
      execute: vi.fn(),
      inspect,
      events: vi.fn(),
      retryRecovery: vi.fn(),
    } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
    registerProjectIpc(engine, {
      narrationMediaGrants: { grant, release: vi.fn(), revokeAll: vi.fn() },
    });

    const handler = electronBoundary.handlers.get(desktopChannels.episodeBgmAudio);
    const result = await handler!({}, {
      episodeId: "episode_fixture_001",
      expectedProjectRevision,
      expectedTimelineRevision,
      target: { kind: "track", trackId: "bgm_track_01" },
    });

    expect(result).toEqual({ ok: false, problem: { code: problemCode } });
    expect(inspect).not.toHaveBeenCalledWith({
      type: "episode.bgm.audio",
      input: expect.anything(),
    });
    expect(grant).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toMatch(/artifact_bgm_|sha256|\.staticcomic/u);
  },
);

test("a Project switch during authority lookup is rejected before resolving a BGM target", async () => {
  const firstIdentity = {
    schemaVersion: 2,
    projectId: "project_fixture",
    packagePath: "/tmp/project_fixture.staticcomic",
    device: "1",
    inode: "2",
  };
  const changedIdentity = {
    ...firstIdentity,
    projectId: "project_other",
    packagePath: "/tmp/project_other.staticcomic",
    inode: "3",
  };
  let identityReads = 0;
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") {
      identityReads += 1;
      return identityReads === 1 ? firstIdentity : changedIdentity;
    }
    if (query.type === "episode.bgm") {
      return {
        projectRevision: "a".repeat(64),
        timelineRevision: 2,
        tracks: [{ artifactId: `artifact_bgm_${"c".repeat(64)}` }],
      };
    }
    throw new Error("A switched Project must not resolve a media reference.");
  });
  const grant = vi.fn();
  const engine = {
    execute: vi.fn(),
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine, {
    narrationMediaGrants: { grant, release: vi.fn(), revokeAll: vi.fn() },
  });

  const handler = electronBoundary.handlers.get(desktopChannels.episodeBgmAudio);
  await expect(
    handler!({}, {
      episodeId: "episode_fixture_001",
      expectedProjectRevision: "a".repeat(64),
      expectedTimelineRevision: 2,
      target: { kind: "track", trackId: "bgm_track_01" },
    }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "bgm.audio_unavailable" },
  });
  expect(inspect).not.toHaveBeenCalledWith({
    type: "episode.bgm.audio",
    input: expect.anything(),
  });
  expect(grant).not.toHaveBeenCalled();
});

test("the Episode BGM audio IPC grants a rough-mix capability from current authority", async () => {
  const identity = {
    schemaVersion: 2,
    projectId: "project_fixture",
    packagePath: "/tmp/project_fixture.staticcomic",
    device: "1",
    inode: "2",
  };
  const reference = {
    mediaType: "audio/wav" as const,
    relativePath:
      `episodes/episode_fixture_001/bgm/rough-mix.${"c".repeat(64)}.wav`,
    sha256: "c".repeat(64),
  };
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") {
      return identity;
    }
    if (query.type === "episode.bgm") {
      return {
        projectRevision: "a".repeat(64),
        timelineRevision: 2,
        tracks: [],
      };
    }
    return reference;
  });
  const grant = vi.fn().mockResolvedValue({
    mediaType: "audio/wav",
    playbackUrl: "static-comic-media://audio/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    byteLength: 96_000,
  });
  const engine = {
    execute: vi.fn(),
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine, {
    narrationMediaGrants: { grant, release: vi.fn(), revokeAll: vi.fn() },
  });
  const request = {
    episodeId: "episode_fixture_001",
    expectedProjectRevision: "a".repeat(64),
    expectedTimelineRevision: 2,
    target: { kind: "rough_mix" as const },
  };

  const handler = electronBoundary.handlers.get(desktopChannels.episodeBgmAudio);
  await expect(handler!({}, request)).resolves.toEqual({
    ok: true,
    value: {
      mediaType: "audio/wav",
      playbackUrl: "static-comic-media://audio/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      byteLength: 96_000,
    },
  });
  expect(inspect).toHaveBeenCalledWith({
    type: "episode.bgm.audio",
    input: {
      episodeId: "episode_fixture_001",
      target: { kind: "rough_mix" },
    },
  });
  expect(grant).toHaveBeenCalledWith({
    projectIdentity: identity,
    ...reference,
  });
});

test("a BGM playback capability is revoked if the open Project changes after grant", async () => {
  const firstIdentity = {
    schemaVersion: 2,
    projectId: "project_fixture",
    packagePath: "/tmp/project_fixture.staticcomic",
    device: "1",
    inode: "2",
  };
  const changedIdentity = {
    ...firstIdentity,
    projectId: "project_other",
    packagePath: "/tmp/project_other.staticcomic",
    inode: "3",
  };
  const reference = {
    mediaType: "audio/wav" as const,
    relativePath:
      `episodes/episode_fixture_001/bgm/rough-mix.${"c".repeat(64)}.wav`,
    sha256: "c".repeat(64),
  };
  let identityReads = 0;
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "episode.bgm") {
      return {
        projectRevision: "a".repeat(64),
        timelineRevision: 2,
        tracks: [],
      };
    }
    if (query.type === "episode.bgm.audio") {
      return reference;
    }
    identityReads += 1;
    return identityReads < 4 ? firstIdentity : changedIdentity;
  });
  const playbackUrl =
    "static-comic-media://audio/cccccccccccccccccccccccccccccccc";
  const release = vi.fn();
  const engine = {
    execute: vi.fn(),
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine, {
    narrationMediaGrants: {
      grant: vi.fn().mockResolvedValue({
        mediaType: "audio/wav",
        playbackUrl,
        byteLength: 96_000,
      }),
      release,
      revokeAll: vi.fn(),
    },
  });
  const handler = electronBoundary.handlers.get(desktopChannels.episodeBgmAudio);

  await expect(
    handler!({}, {
      episodeId: "episode_fixture_001",
      expectedProjectRevision: "a".repeat(64),
      expectedTimelineRevision: 2,
      target: { kind: "rough_mix" },
    }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "bgm.audio_unavailable" },
  });
  expect(release).toHaveBeenCalledWith(playbackUrl);
});

test("a BGM playback capability is revoked if its Episode authority changes after grant", async () => {
  const identity = {
    schemaVersion: 2,
    projectId: "project_fixture",
    packagePath: "/tmp/project_fixture.staticcomic",
    device: "1",
    inode: "2",
  };
  const reference = {
    mediaType: "audio/wav" as const,
    relativePath:
      `episodes/episode_fixture_001/bgm/rough-mix.${"c".repeat(64)}.wav`,
    sha256: "c".repeat(64),
  };
  let authorityReads = 0;
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "project.runtime_identity") {
      return identity;
    }
    if (query.type === "episode.bgm") {
      authorityReads += 1;
      return {
        projectRevision: "a".repeat(64),
        timelineRevision: authorityReads < 3 ? 2 : 3,
        tracks: [],
      };
    }
    return reference;
  });
  const playbackUrl =
    "static-comic-media://audio/dddddddddddddddddddddddddddddddd";
  const release = vi.fn();
  const engine = {
    execute: vi.fn(),
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine, {
    narrationMediaGrants: {
      grant: vi.fn().mockResolvedValue({
        mediaType: "audio/wav",
        playbackUrl,
        byteLength: 96_000,
      }),
      release,
      revokeAll: vi.fn(),
    },
  });
  const handler = electronBoundary.handlers.get(desktopChannels.episodeBgmAudio);

  await expect(
    handler!({}, {
      episodeId: "episode_fixture_001",
      expectedProjectRevision: "a".repeat(64),
      expectedTimelineRevision: 2,
      target: { kind: "rough_mix" },
    }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "episode.timeline_revision_stale" },
  });
  expect(release).toHaveBeenCalledWith(playbackUrl);
});

test.each([
  [
    "episode.bgm.plan-save",
    {
      episodeId: "episode_fixture_001",
      expectedProjectRevision: "a".repeat(64),
      expectedTimelineRevision: 2,
      plan: {
        snapToleranceFrames: 9,
        ducking: {
          enabled: true,
          targetGainDb: -18,
          attackFrames: 3,
          releaseFrames: 12,
        },
        clips: [],
        sourcePath: "/must/not/cross",
      },
    },
  ],
  [
    "episode.bgm.rough-mix-generate",
    {
      episodeId: "episode_fixture_001",
      expectedProjectRevision: "a".repeat(64),
      expectedTimelineRevision: 2,
      snapToleranceFrames: 91,
    },
  ],
  [
    "episode.bgm.audio",
    {
      episodeId: "episode_fixture_001",
      expectedProjectRevision: "a".repeat(64),
      expectedTimelineRevision: 2,
      target: { kind: "track", artifactId: "../../Music/山门.wav" },
    },
  ],
  [
    "episode.bgm.audio",
    {
      episodeId: "episode_fixture_001",
      expectedProjectRevision: "a".repeat(64),
      expectedTimelineRevision: 2,
      target: { kind: "rough_mix", relativePath: "episodes/secret.wav" },
    },
  ],
  [
    "episode.bgm.audio",
    {
      episodeId: "episode_fixture_001",
      target: { kind: "track", trackId: "bgm_track_01" },
    },
  ],
])("the Episode BGM IPC rejects malformed input on %s", async (channel, request) => {
  const execute = vi.fn();
  const inspect = vi.fn();
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);

  const handler = electronBoundary.handlers.get(channel);
  await expect(handler!({}, request)).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(execute).not.toHaveBeenCalled();
  expect(inspect).not.toHaveBeenCalled();
});

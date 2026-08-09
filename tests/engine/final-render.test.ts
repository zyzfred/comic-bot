import { expect, test } from "vitest";

import { createProductionEngine } from "../../src/engine/create-production-engine";
import type { ProjectStore } from "../../src/project-store/project-store";
import { RefreshableRenderAdapter } from "../../src/render/refreshable-render-adapter";
import {
  RenderAdapterProblem,
  type RenderAdapter,
  type RenderIntermediate,
  type RenderOutput,
  type RenderRequest,
} from "../../src/render/render-adapter";
import type { FinalTimelineDocument } from "../../src/shared/render-contract";
import {
  assertValidEpisodeRenderMediaReference,
  assertValidEpisodeRenderSnapshot,
} from "../../src/shared/render-api";

test("render start returns while work continues and the current run can be inspected and cancelled", async () => {
  const store = new RenderStoreFixture();
  const adapter = new BlockingRenderAdapter();
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
    renderAdapter: adapter,
  });

  await expect(
    engine.execute({
      type: "episode.render.start",
      commandId: "render_run_001",
      input: {
        episodeId: store.episodeId,
        target: "final",
        expectedProjectRevision: store.projectRevision,
        expectedTimelineRevision: 7,
        expectedCandidateManifestRevision: 11,
        expectedSelectionManifestRevision: 13,
      },
    }),
  ).resolves.toEqual({ commandId: "render_run_001", status: "accepted" });
  await adapter.started;

  const running = await engine.inspect({
    type: "episode.render",
    input: { episodeId: store.episodeId },
  });
  expect(running).toMatchObject({
    projectRevision: store.projectRevision,
    timelineRevision: 7,
    episodeId: store.episodeId,
    runId: "render_run_001",
    status: "running",
    activeTarget: "final",
    retryTarget: null,
    completedShotCount: 0,
    totalShotCount: 1,
    finalTimeline: {
      revision: 3,
      durationFrames: 30,
      fps: 30,
      width: 2_560,
      height: 1_440,
      subtitleCount: 1,
      shotCount: 1,
    },
    warning: {
      code: "render.manual_padding",
      frames: 6,
      seconds: 0.2,
      blocking: false,
    },
    problem: null,
  });
  expect(JSON.stringify(running)).not.toContain("relativePath");

  await expect(
    engine.execute({
      type: "episode.render.start",
      commandId: "render_run_conflict",
      input: {
        episodeId: store.episodeId,
        target: "preview",
        expectedProjectRevision: store.projectRevision,
        expectedTimelineRevision: 7,
        expectedCandidateManifestRevision: 11,
        expectedSelectionManifestRevision: 13,
      },
    }),
  ).rejects.toMatchObject({ code: "render.already_running" });

  await expect(
    engine.execute({
      type: "episode.render.cancel",
      commandId: "cancel_render_001",
      input: { episodeId: store.episodeId, runId: "render_run_001" },
    }),
  ).resolves.toEqual({ commandId: "cancel_render_001", status: "accepted" });

  expect(adapter.cancelCalls).toBe(0);
  await expect(
    engine.inspect({
      type: "episode.render",
      input: { episodeId: store.episodeId },
    }),
  ).resolves.toMatchObject({
    runId: null,
    status: "cancelled",
    activeTarget: null,
    retryTarget: "final",
    problem: { code: "render.cancelled", retryable: true },
  });

  await engine.execute({
    type: "episode.render.start",
    commandId: "render_retry_001",
    input: {
      episodeId: store.episodeId,
      target: "preview",
      expectedProjectRevision: store.projectRevision,
      expectedTimelineRevision: 7,
      expectedCandidateManifestRevision: 11,
      expectedSelectionManifestRevision: 13,
    },
  });
  await expect(
    waitForRenderStatus(engine, store.episodeId, "ready"),
  ).resolves.toMatchObject({ status: "ready", preview: { kind: "preview" } });
  expect(new Set(store.renderConfigurationHashes)).toHaveProperty("size", 1);
  expect(store.runtimeAuthorityReconciliations.length).toBeGreaterThan(0);
  expect(
    new Set(
      store.runtimeAuthorityReconciliations.map(
        ({ renderConfigurationSha256 }) => renderConfigurationSha256,
      ),
    ),
  ).toEqual(new Set(store.renderConfigurationHashes));
});

test("render inspection stays valid when the active run finishes during an async authority read", async () => {
  const store = new RenderStoreFixture();
  const adapter = new BlockingRenderAdapter();
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
    renderAdapter: adapter,
  });

  await engine.execute({
    type: "episode.render.start",
    commandId: "render_inspection_race_001",
    input: {
      episodeId: store.episodeId,
      target: "final",
      expectedProjectRevision: store.projectRevision,
      expectedTimelineRevision: 7,
      expectedCandidateManifestRevision: 11,
      expectedSelectionManifestRevision: 13,
    },
  });
  await adapter.started;

  const gate = store.blockNextRenderInspection();
  const inspecting = engine.inspect({
    type: "episode.render",
    input: { episodeId: store.episodeId },
  });
  const progress = await Promise.race([
    gate.started.then(() => ({ kind: "store_started" as const })),
    inspecting.then((snapshot) => ({ kind: "completed" as const, snapshot })),
  ]);
  const cancel = engine.execute({
    type: "episode.render.cancel",
    commandId: "cancel_inspection_race_001",
    input: {
      episodeId: store.episodeId,
      runId: "render_inspection_race_001",
    },
  });
  if (progress.kind === "store_started") {
    await cancel;
    gate.release();
  } else {
    gate.release();
    await cancel;
  }

  const snapshot =
    progress.kind === "completed" ? progress.snapshot : await inspecting;
  expect(() =>
    assertValidEpisodeRenderSnapshot(snapshot, store.episodeId),
  ).not.toThrow();
});

test("render inspection never mixes lifecycles when start races an async authority read", async () => {
  const store = new RenderStoreFixture();
  const adapter = new BlockingRenderAdapter();
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
    renderAdapter: adapter,
  });

  const gate = store.blockNextTimelineRead();
  const inspecting = engine.inspect({
    type: "episode.render",
    input: { episodeId: store.episodeId },
  });
  const progress = await Promise.race([
    gate.started.then(() => ({ kind: "store_started" as const })),
    inspecting.then((snapshot) => ({ kind: "completed" as const, snapshot })),
  ]);

  let runStarted = false;
  if (progress.kind === "store_started") {
    const starting = engine.execute({
      type: "episode.render.start",
      commandId: "render_inspection_start_race_001",
      input: {
        episodeId: store.episodeId,
        target: "final",
        expectedProjectRevision: store.projectRevision,
        expectedTimelineRevision: 7,
        expectedCandidateManifestRevision: 11,
        expectedSelectionManifestRevision: 13,
      },
    });
    if (store.renderPreparationEntered) {
      await adapter.started;
    }
    gate.release();
    await starting;
    await adapter.started;
    runStarted = true;
  } else {
    gate.release();
  }

  const snapshot =
    progress.kind === "completed" ? progress.snapshot : await inspecting;
  expect(() =>
    assertValidEpisodeRenderSnapshot(snapshot, store.episodeId),
  ).not.toThrow();

  if (runStarted) {
    await engine.execute({
      type: "episode.render.cancel",
      commandId: "cancel_inspection_start_race_001",
      input: {
        episodeId: store.episodeId,
        runId: "render_inspection_start_race_001",
      },
    });
  }
});

test("an active render keeps its staged Final Timeline when persisted inspection is transiently unavailable", async () => {
  const store = new RenderStoreFixture();
  const adapter = new BlockingRenderAdapter();
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
    renderAdapter: adapter,
  });

  await engine.execute({
    type: "episode.render.start",
    commandId: "render_active_timeline_001",
    input: {
      episodeId: store.episodeId,
      target: "final",
      expectedProjectRevision: store.projectRevision,
      expectedTimelineRevision: 7,
      expectedCandidateManifestRevision: 11,
      expectedSelectionManifestRevision: 13,
    },
  });
  await adapter.started;
  store.omitFinalTimelineFromNextRenderInspection();

  const snapshot = await engine.inspect({
    type: "episode.render",
    input: { episodeId: store.episodeId },
  });
  expect(() =>
    assertValidEpisodeRenderSnapshot(snapshot, store.episodeId),
  ).not.toThrow();
  expect(snapshot).toMatchObject({
    runId: "render_active_timeline_001",
    status: "running",
    totalShotCount: 1,
    finalTimeline: { revision: 3, shotCount: 1 },
  });

  await engine.execute({
    type: "episode.render.cancel",
    commandId: "cancel_active_timeline_001",
    input: {
      episodeId: store.episodeId,
      runId: "render_active_timeline_001",
    },
  });
});

test("render preparation is observable and cancellable while media staging is blocked", async () => {
  const store = new RenderStoreFixture();
  const staging = store.blockNextStaging();
  const adapter = new CompletingRenderAdapter();
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
    renderAdapter: adapter,
  });

  let accepted = false;
  const starting = engine
    .execute({
      type: "episode.render.start",
      commandId: "render_preparing_001",
      input: {
        episodeId: store.episodeId,
        target: "preview",
        expectedProjectRevision: store.projectRevision,
        expectedTimelineRevision: 7,
        expectedCandidateManifestRevision: 11,
        expectedSelectionManifestRevision: 13,
      },
    })
    .then((result) => {
      accepted = true;
      return result;
    });

  await staging.started;
  await Promise.resolve();
  expect(accepted).toBe(true);
  await expect(starting).resolves.toEqual({
    commandId: "render_preparing_001",
    status: "accepted",
  });
  await expect(
    engine.inspect({
      type: "episode.render",
      input: { episodeId: store.episodeId },
    }),
  ).resolves.toMatchObject({
    runId: "render_preparing_001",
    status: "preparing",
    activeTarget: "preview",
    retryTarget: null,
  });

  await expect(
    engine.execute({
      type: "episode.render.cancel",
      commandId: "cancel_preparing_001",
      input: {
        episodeId: store.episodeId,
        runId: "render_preparing_001",
      },
    }),
  ).resolves.toEqual({
    commandId: "cancel_preparing_001",
    status: "accepted",
  });
  await expect(
    engine.inspect({
      type: "episode.render",
      input: { episodeId: store.episodeId },
    }),
  ).resolves.toMatchObject({
    runId: null,
    status: "cancelled",
    activeTarget: null,
    retryTarget: "preview",
    problem: { code: "render.cancelled", retryable: true },
  });
  expect(adapter.renderCalls).toBe(0);
});

test("a runtime upgrade withholds the stored final while its replacement is still preparing", async () => {
  const store = new RenderStoreFixture();
  store.installStoredFinal();
  store.invalidateStoredFinalOnRuntimeReconcile = true;
  const staging = store.blockNextStaging();
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
    renderAdapter: new CompletingRenderAdapter(),
  });

  await engine.execute({
    type: "episode.render.start",
    commandId: "render_replace_old_final",
    input: {
      episodeId: store.episodeId,
      target: "final",
      expectedProjectRevision: store.projectRevision,
      expectedTimelineRevision: 7,
      expectedCandidateManifestRevision: 11,
      expectedSelectionManifestRevision: 13,
    },
  });
  await staging.started;

  await expect(
    engine.inspect({
      type: "episode.render_media",
      input: { episodeId: store.episodeId, kind: "final" },
    }),
  ).rejects.toThrow("Fixture render media is unavailable");
  expect(store.runtimeAuthorityReconciliations).toHaveLength(1);

  await engine.execute({
    type: "episode.render.cancel",
    commandId: "cancel_replace_old_final",
    input: {
      episodeId: store.episodeId,
      runId: "render_replace_old_final",
    },
  });
});

test("a transiently unavailable renderer never replaces stored final authority with its sentinel version", async () => {
  const store = new RenderStoreFixture();
  store.installStoredFinal();
  store.invalidateStoredFinalOnRuntimeReconcile = true;
  const renderAdapter = new RefreshableRenderAdapter();
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
    renderAdapter,
  });

  await expect(
    engine.inspect({
      type: "episode.render",
      input: { episodeId: store.episodeId },
    }),
  ).resolves.toMatchObject({ status: "complete", final: { kind: "final" } });
  await expect(
    engine.inspect({
      type: "episode.render_media",
      input: { episodeId: store.episodeId, kind: "final" },
    }),
  ).rejects.toMatchObject({ code: "render.tools_missing" });
  expect(store.runtimeAuthorityReconciliations).toEqual([]);

  renderAdapter.replace(new CompletingRenderAdapter());
  await expect(
    engine.inspect({
      type: "episode.render_media",
      input: { episodeId: store.episodeId, kind: "final" },
    }),
  ).rejects.toThrow("Fixture render media is unavailable");
  expect(store.runtimeAuthorityReconciliations).toHaveLength(1);
});

test("a completed preview publishes resumable progress and exposes media authority only through the Utility query", async () => {
  const store = new RenderStoreFixture();
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
    renderAdapter: new CompletingRenderAdapter(),
  });

  await engine.execute({
    type: "episode.render.start",
    commandId: "render_preview_001",
    input: {
      episodeId: store.episodeId,
      target: "preview",
      expectedProjectRevision: store.projectRevision,
      expectedTimelineRevision: 7,
      expectedCandidateManifestRevision: 11,
      expectedSelectionManifestRevision: 13,
    },
  });

  const completed = await waitForRenderStatus(engine, store.episodeId, "ready");
  expect(completed).toMatchObject({
    runId: null,
    status: "ready",
    activeTarget: null,
    retryTarget: null,
    completedShotCount: 1,
    preview: {
      kind: "preview",
      sha256: "7".repeat(64),
      bytes: 1_024,
      frameCount: 30,
      fps: 30,
      width: 2_560,
      height: 1_440,
    },
  });
  expect(JSON.stringify(completed)).not.toContain("relativePath");

  await expect(
    engine.inspect({
      type: "episode.render_media",
      input: { episodeId: store.episodeId, kind: "preview" },
    }),
  ).resolves.toEqual({
    episodeId: store.episodeId,
    kind: "preview",
    projectRevision: store.projectRevision,
    timelineRevision: 7,
    renderManifestRevision: 1,
    relativePath: `episodes/${store.episodeId}/renders/preview.mp4`,
    sha256: "7".repeat(64),
    bytes: 1_024,
    mediaType: "video/mp4",
  });
});

test("a bounded adapter failure is persisted with its stable actionable code", async () => {
  const store = new RenderStoreFixture();
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
    renderAdapter: {
      renderVersion: "fixture-render/v1",
      async render() {
        throw new RenderAdapterProblem("render.timeout", true);
      },
      cancel() {},
    },
  });

  await engine.execute({
    type: "episode.render.start",
    commandId: "render_timeout_001",
    input: {
      episodeId: store.episodeId,
      target: "final",
      expectedProjectRevision: store.projectRevision,
      expectedTimelineRevision: 7,
      expectedCandidateManifestRevision: 11,
      expectedSelectionManifestRevision: 13,
    },
  });

  await expect(
    waitForRenderStatus(engine, store.episodeId, "failed"),
  ).resolves.toMatchObject({
    runId: null,
    status: "failed",
    activeTarget: null,
    retryTarget: "final",
    problem: { code: "render.timeout", retryable: true },
  });
});

test("a failed terminal write keeps one valid retryable projection in the current session", async () => {
  const store = new RenderStoreFixture();
  store.failNextFailurePersistence();
  let renderCalls = 0;
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
    renderAdapter: {
      renderVersion: "fixture-render/v1",
      async render(request, signal) {
        renderCalls += 1;
        if (renderCalls === 1) {
          throw new RenderAdapterProblem("render.timeout", true);
        }
        return new CompletingRenderAdapter().render(request, signal);
      },
      cancel() {},
    },
  });

  await engine.execute({
    type: "episode.render.start",
    commandId: "render_failed_terminal_write",
    input: {
      episodeId: store.episodeId,
      target: "final",
      expectedProjectRevision: store.projectRevision,
      expectedTimelineRevision: 7,
      expectedCandidateManifestRevision: 11,
      expectedSelectionManifestRevision: 13,
    },
  });
  const recovery = await waitForRenderStatus(engine, store.episodeId, "failed");
  expect(recovery).toMatchObject({
    runId: null,
    status: "failed",
    activeTarget: null,
    retryTarget: "final",
    problem: { code: "render.timeout", retryable: true },
  });
  expect(
    assertValidEpisodeRenderSnapshot(recovery, store.episodeId),
  ).toMatchObject({
    runId: null,
    status: "failed",
    activeTarget: null,
    retryTarget: "final",
    problem: { code: "render.timeout", retryable: true },
  });
  expect(store.storedStatus).toBe("running");

  await engine.execute({
    type: "episode.render.start",
    commandId: "render_after_failed_terminal_write",
    input: {
      episodeId: store.episodeId,
      target: "preview",
      expectedProjectRevision: store.projectRevision,
      expectedTimelineRevision: 7,
      expectedCandidateManifestRevision: 11,
      expectedSelectionManifestRevision: 13,
    },
  });
  await expect(
    waitForRenderStatus(engine, store.episodeId, "ready"),
  ).resolves.toMatchObject({ status: "ready", retryTarget: null });
});

test("a cancelled terminal write stays inspectable and an exact retry can replace it", async () => {
  const store = new RenderStoreFixture();
  store.failNextCancellationPersistence();
  const adapter = new BlockingRenderAdapter();
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
    renderAdapter: adapter,
  });
  await engine.execute({
    type: "episode.render.start",
    commandId: "render_cancelled_terminal_write",
    input: {
      episodeId: store.episodeId,
      target: "final",
      expectedProjectRevision: store.projectRevision,
      expectedTimelineRevision: 7,
      expectedCandidateManifestRevision: 11,
      expectedSelectionManifestRevision: 13,
    },
  });
  await adapter.started;

  await engine.execute({
    type: "episode.render.cancel",
    commandId: "cancel_failed_terminal_write",
    input: {
      episodeId: store.episodeId,
      runId: "render_cancelled_terminal_write",
    },
  });
  const recovery = await engine.inspect({
    type: "episode.render",
    input: { episodeId: store.episodeId },
  });
  expect(recovery).toMatchObject({
    runId: null,
    status: "cancelled",
    activeTarget: null,
    retryTarget: "final",
    problem: { code: "render.interrupted", retryable: true },
  });
  expect(
    assertValidEpisodeRenderSnapshot(recovery, store.episodeId),
  ).toMatchObject({
    runId: null,
    status: "cancelled",
    activeTarget: null,
    retryTarget: "final",
    problem: { code: "render.interrupted", retryable: true },
  });
  expect(store.storedStatus).toBe("running");

  await engine.execute({
    type: "episode.render.start",
    commandId: "render_after_cancelled_terminal_write",
    input: {
      episodeId: store.episodeId,
      target: "preview",
      expectedProjectRevision: store.projectRevision,
      expectedTimelineRevision: 7,
      expectedCandidateManifestRevision: 11,
      expectedSelectionManifestRevision: 13,
    },
  });
  await expect(
    waitForRenderStatus(engine, store.episodeId, "ready"),
  ).resolves.toMatchObject({ status: "ready", retryTarget: null });
});

test("Project close waits for the active render to cancel before storage closes", async () => {
  const store = new RenderStoreFixture();
  const adapter = new BlockingRenderAdapter();
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
    renderAdapter: adapter,
  });
  await engine.execute({
    type: "episode.render.start",
    commandId: "render_close_001",
    input: {
      episodeId: store.episodeId,
      target: "final",
      expectedProjectRevision: store.projectRevision,
      expectedTimelineRevision: 7,
      expectedCandidateManifestRevision: 11,
      expectedSelectionManifestRevision: 13,
    },
  });
  await adapter.started;

  await expect(
    engine.execute({
      type: "project.close",
      commandId: "close_render_project",
    }),
  ).resolves.toEqual({ commandId: "close_render_project", status: "accepted" });
  expect(store.statusObservedAtClose).toBe("cancelled");
});

test("render IPC contracts reject extra paths, authority mismatches, and invalid dimensions", () => {
  const episodeId = "episode_render_contract";
  const snapshot = {
    projectRevision: "9".repeat(64),
    timelineRevision: 7,
    episodeId,
    runId: null,
    status: "ready",
    activeTarget: null,
    retryTarget: null,
    completedShotCount: 1,
    totalShotCount: 1,
    finalTimeline: {
      revision: 3,
      durationFrames: 30,
      fps: 30,
      width: 2_560,
      height: 1_440,
      subtitleCount: 1,
      shotCount: 1,
    },
    preview: {
      kind: "preview",
      sha256: "7".repeat(64),
      bytes: 1_024,
      frameCount: 30,
      fps: 30,
      width: 2_560,
      height: 1_440,
    },
    final: null,
    warning: {
      code: "render.manual_padding",
      frames: 6,
      seconds: 0.2,
      blocking: false,
    },
    problem: null,
  } as const;
  expect(assertValidEpisodeRenderSnapshot(snapshot, episodeId)).toBe(snapshot);
  expect(
    assertValidEpisodeRenderSnapshot(
      {
        ...snapshot,
        status: "ready",
        completedShotCount: 0,
        totalShotCount: 0,
        finalTimeline: null,
        preview: null,
      },
      episodeId,
    ),
  ).toMatchObject({ status: "ready", finalTimeline: null });
  expect(
    assertValidEpisodeRenderSnapshot(
      {
        ...snapshot,
        status: "failed",
        retryTarget: "final",
        problem: { code: "render.timeout", retryable: true },
      },
      episodeId,
    ),
  ).toMatchObject({
    status: "failed",
    activeTarget: null,
    retryTarget: "final",
  });
  expect(
    assertValidEpisodeRenderSnapshot(
      {
        ...snapshot,
        status: "cancelled",
        retryTarget: "preview",
        problem: { code: "render.interrupted", retryable: true },
      },
      episodeId,
    ),
  ).toMatchObject({
    status: "cancelled",
    retryTarget: "preview",
    problem: { code: "render.interrupted" },
  });
  for (const invalidTargetState of [
    { ...snapshot, retryTarget: "preview" },
    {
      ...snapshot,
      status: "running",
      runId: "render_run_contract",
      activeTarget: "preview",
      retryTarget: "preview",
    },
    {
      ...snapshot,
      status: "failed",
      retryTarget: null,
      problem: { code: "render.timeout", retryable: true },
    },
    {
      ...snapshot,
      status: "failed",
      activeTarget: "final",
      retryTarget: "final",
      problem: { code: "render.timeout", retryable: true },
    },
  ] as const) {
    expect(() =>
      assertValidEpisodeRenderSnapshot(invalidTargetState, episodeId),
    ).toThrow(expect.objectContaining({ code: "render.snapshot_invalid" }));
  }
  expect(() =>
    assertValidEpisodeRenderSnapshot(
      { ...snapshot, relativePath: "episodes/private/final.mp4" },
      episodeId,
    ),
  ).toThrow(expect.objectContaining({ code: "render.snapshot_invalid" }));
  expect(() =>
    assertValidEpisodeRenderSnapshot(
      {
        ...snapshot,
        finalTimeline: { ...snapshot.finalTimeline, width: 1_440 },
      },
      episodeId,
    ),
  ).toThrow(expect.objectContaining({ code: "render.snapshot_invalid" }));

  const media = {
    episodeId,
    kind: "preview",
    projectRevision: "9".repeat(64),
    timelineRevision: 7,
    renderManifestRevision: 1,
    relativePath: `episodes/${episodeId}/renders/preview.mp4`,
    sha256: "7".repeat(64),
    bytes: 1_024,
    mediaType: "video/mp4",
  } as const;
  expect(
    assertValidEpisodeRenderMediaReference(media, {
      episodeId,
      kind: "preview",
    }),
  ).toBe(media);
  expect(() =>
    assertValidEpisodeRenderMediaReference(
      { ...media, relativePath: `episodes/${episodeId}/renders/final.mp4` },
      { episodeId, kind: "preview" },
    ),
  ).toThrow(
    expect.objectContaining({ code: "render.media_reference_invalid" }),
  );
});

class CompletingRenderAdapter implements RenderAdapter {
  readonly renderVersion = "fixture-render/v1";
  renderCalls = 0;

  async render(
    request: RenderRequest,
    _signal?: AbortSignal,
  ): Promise<RenderOutput> {
    this.renderCalls += 1;
    const intermediate: RenderIntermediate = {
      kind: "shot",
      shotId: "shot_001",
      inputIdentity: "5".repeat(64),
      relativePath: "intermediates/shot_001.mp4",
      mediaType: "video/mp4",
      bytes: 512,
      sha256: "6".repeat(64),
      width: 2_560,
      height: 1_440,
      fps: 30,
      durationFrames: 30,
      videoCodec: "h264",
    };
    await request.onIntermediate?.(intermediate);
    return {
      kind: request.kind,
      relativePath: request.outputRelativePath,
      mediaType: "video/mp4",
      bytes: 1_024,
      sha256: "7".repeat(64),
      width: 2_560,
      height: 1_440,
      fps: 30,
      durationFrames: 30,
      videoCodec: "h264",
      audioCodec: "aac",
      subtitleCodec: "mov_text",
      hasAudio: true,
      hasSubtitles: true,
      intermediates: [intermediate],
    };
  }

  cancel(): void {}
}

class BlockingRenderAdapter implements RenderAdapter {
  readonly renderVersion = "fixture-render/v1";
  readonly started: Promise<void>;
  cancelCalls = 0;
  private renderCalls = 0;
  private markStarted!: () => void;

  constructor() {
    this.started = new Promise((resolve) => {
      this.markStarted = resolve;
    });
  }

  async render(
    request: RenderRequest,
    signal?: AbortSignal,
  ): Promise<RenderOutput> {
    this.renderCalls += 1;
    if (this.renderCalls > 1) {
      return new CompletingRenderAdapter().render(request, signal);
    }
    this.markStarted();
    return new Promise<RenderOutput>((_, reject) => {
      const abort = () =>
        reject(new RenderAdapterProblem("render.aborted", true));
      if (signal?.aborted === true) {
        abort();
        return;
      }
      signal?.addEventListener("abort", abort, { once: true });
    });
  }

  cancel(): void {
    this.cancelCalls += 1;
  }
}

class RenderStoreFixture {
  readonly projectRevision = "9".repeat(64);
  readonly projectId = "project_render_fixture";
  readonly sourceId = "source_render_fixture";
  readonly episodeId = "episode_render_fixture";
  readonly renderConfigurationHashes: string[] = [];
  readonly runtimeAuthorityReconciliations: Array<{
    adapterFingerprintSha256: string;
    renderConfigurationSha256: string;
  }> = [];
  private hasEnteredRenderPreparation = false;
  failurePersistenceAttempts = 0;
  statusObservedAtClose: string | null = null;
  private failFailurePersistence = false;
  private failCancellationPersistence = false;
  private status: "ready" | "running" | "failed" | "cancelled" | "complete" =
    "ready";
  private activeTarget: "preview" | "final" | null = null;
  private retryTarget: "preview" | "final" | null = null;
  private problem: { code: string; retryable: boolean } | null = null;
  private completedShotCount = 0;
  invalidateStoredFinalOnRuntimeReconcile = false;
  private omitFinalTimelineOnce = false;
  private stagedBlock: {
    readonly started: Promise<void>;
    readonly markStarted: () => void;
  } | null = null;
  private renderInspectionBlock: {
    readonly started: Promise<void>;
    readonly markStarted: () => void;
    readonly released: Promise<void>;
    readonly release: () => void;
  } | null = null;
  private timelineReadBlock: {
    readonly started: Promise<void>;
    readonly markStarted: () => void;
    readonly released: Promise<void>;
    readonly release: () => void;
  } | null = null;
  private preview: null | {
    kind: "preview";
    relativePath: string;
    sha256: string;
    bytes: number;
    frameCount: number;
    fps: 30;
    width: 2_560;
    height: 1_440;
  } = null;
  private final: null | {
    kind: "final";
    relativePath: string;
    sha256: string;
    bytes: number;
    frameCount: number;
    fps: 30;
    width: 2_560;
    height: 1_440;
  } = null;
  private readonly finalTimeline = finalTimelineFixture(
    this.projectId,
    this.sourceId,
    this.episodeId,
  );

  inspect() {
    return {
      revision: this.projectRevision,
      manifest: { id: this.projectId, episodes: [] },
    };
  }

  async compileEpisodeFinalTimeline(input: {
    episodeId: string;
    expectedProjectRevision: string;
    expectedTimelineRevision: number;
    expectedCandidateManifestRevision: number;
    expectedSelectionManifestRevision: number;
  }) {
    this.hasEnteredRenderPreparation = true;
    expect(input).toEqual({
      episodeId: this.episodeId,
      expectedProjectRevision: this.projectRevision,
      expectedTimelineRevision: 7,
      expectedCandidateManifestRevision: 11,
      expectedSelectionManifestRevision: 13,
    });
    return {
      projectId: this.projectId,
      sourceId: this.sourceId,
      episodeId: this.episodeId,
      projectRevision: this.projectRevision,
      timelineRevision: 7,
      candidateManifestRevision: 11,
      selectionManifestRevision: 13,
      finalTimeline: {
        document: this.finalTimeline,
        relativePath: "private-final-timeline.json",
        sha256: "a".repeat(64),
      },
      warning: {
        code: "render.manual_padding" as const,
        manualPaddingFrames: 6,
        blocking: false as const,
      },
    };
  }

  async stageEpisodeVideoRender(input: {
    prepared: Awaited<
      ReturnType<RenderStoreFixture["compileEpisodeFinalTimeline"]>
    >;
    target: "preview" | "final";
    stagingDirectory: string;
    adapterFingerprintSha256: string;
    renderConfigurationSha256: string;
    signal?: AbortSignal;
  }) {
    expect(input.signal?.aborted).toBe(false);
    const stagedBlock = this.stagedBlock;
    if (stagedBlock !== null) {
      stagedBlock.markStarted();
      await new Promise<void>((resolve, reject) => {
        const abort = () =>
          reject(new RenderAdapterProblem("render.aborted", true));
        if (input.signal?.aborted === true) {
          abort();
          return;
        }
        input.signal?.addEventListener("abort", abort, { once: true });
        void resolve;
      });
    }
    expect(input.adapterFingerprintSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(input.renderConfigurationSha256).toMatch(/^[a-f0-9]{64}$/u);
    this.renderConfigurationHashes.push(input.renderConfigurationSha256);
    return {
      ...input.prepared,
      target: input.target,
      adapterFingerprintSha256: input.adapterFingerprintSha256,
      renderConfigurationSha256: input.renderConfigurationSha256,
      inputHashes: {
        final_timeline_sha256: "a".repeat(64),
        render_configuration_sha256: input.renderConfigurationSha256,
        render_adapter_sha256: input.adapterFingerprintSha256,
      },
      checkpoint: {
        schemaVersion: 1 as const,
        baselineProjectRevision: this.projectRevision,
        target: input.target,
        completedShotIntermediates: [],
      },
      request: {
        ...renderRequestFixture(input.stagingDirectory, this.finalTimeline),
        kind: input.target,
        outputRelativePath: `${input.target}.mp4`,
      },
    };
  }

  async beginEpisodeVideoRender(staged: { target: "preview" | "final" }) {
    this.status = "running";
    this.activeTarget = staged.target;
    this.retryTarget = null;
  }

  async persistEpisodeRenderIntermediate(
    _staged: unknown,
    artifact: RenderIntermediate,
  ) {
    this.completedShotCount = 1;
    return artifact;
  }

  async publishEpisodeVideoRender(input: { output: RenderOutput }) {
    this.activeTarget = null;
    this.retryTarget = null;
    this.problem = null;
    if (input.output.kind === "preview") {
      this.status = "ready";
      this.preview = {
        kind: "preview",
        relativePath: `episodes/${this.episodeId}/renders/preview.mp4`,
        sha256: input.output.sha256,
        bytes: input.output.bytes,
        frameCount: input.output.durationFrames,
        fps: input.output.fps,
        width: 2_560,
        height: 1_440,
      };
    } else {
      this.status = "complete";
    }
    return this.inspectEpisodeRender();
  }

  async failEpisodeVideoRender(
    staged: { target: "preview" | "final" },
    problem: { code: string; retryable: boolean },
  ) {
    this.failurePersistenceAttempts += 1;
    if (this.failFailurePersistence) {
      this.failFailurePersistence = false;
      throw new Error("fixture failure terminal persistence error");
    }
    this.status = "failed";
    this.activeTarget = null;
    this.retryTarget = staged.target;
    this.problem = problem;
  }

  async cancelEpisodeVideoRender(staged: { target: "preview" | "final" }) {
    if (this.failCancellationPersistence) {
      this.failCancellationPersistence = false;
      throw new Error("fixture cancellation terminal persistence error");
    }
    this.status = "cancelled";
    this.activeTarget = null;
    this.retryTarget = staged.target;
    this.problem = { code: "render.cancelled", retryable: true };
  }

  async inspectEpisodeRender() {
    const finalTimeline = this.omitFinalTimelineOnce
      ? null
      : {
          document: this.finalTimeline,
          relativePath: "private-final-timeline.json",
          sha256: "a".repeat(64),
        };
    this.omitFinalTimelineOnce = false;
    const snapshot = {
      projectRevision: this.projectRevision,
      timelineRevision: 7,
      episodeId: this.episodeId,
      status: this.status,
      activeTarget: this.activeTarget,
      retryTarget: this.retryTarget,
      completedShotCount: this.completedShotCount,
      finalTimeline,
      preview: this.preview,
      final: this.final,
      problem: this.problem,
      warning: {
        code: "render.manual_padding" as const,
        manualPaddingFrames: 6,
        blocking: false as const,
      },
    };
    const block = this.renderInspectionBlock;
    if (block !== null) {
      this.renderInspectionBlock = null;
      block.markStarted();
      await block.released;
    }
    return snapshot;
  }

  async reconcileEpisodeRenderRuntimeAuthority(input: {
    expectedFinalTimelineSha256: string;
    adapterFingerprintSha256: string;
    renderConfigurationSha256: string;
  }) {
    expect(input.expectedFinalTimelineSha256).toBe("a".repeat(64));
    this.runtimeAuthorityReconciliations.push({
      adapterFingerprintSha256: input.adapterFingerprintSha256,
      renderConfigurationSha256: input.renderConfigurationSha256,
    });
    if (!this.invalidateStoredFinalOnRuntimeReconcile) return false;
    this.final = null;
    this.status = "ready";
    return true;
  }

  async readEpisodeTimelineBundle() {
    const block = this.timelineReadBlock;
    if (block !== null) {
      this.timelineReadBlock = null;
      block.markStarted();
      await block.released;
    }
    return {
      timeline: {
        revision: 7,
        subtitleEvents: [{ id: "subtitle_001" }],
      },
    };
  }

  async inspectEpisodeRenderMedia(
    episodeId: string,
    kind: "preview" | "final",
  ) {
    const output = kind === "preview" ? this.preview : this.final;
    if (episodeId !== this.episodeId || output === null) {
      throw new Error("Fixture render media is unavailable.");
    }
    return {
      episodeId,
      kind,
      projectRevision: this.projectRevision,
      timelineRevision: 7,
      renderManifestRevision: 1,
      relativePath: output.relativePath,
      sha256: output.sha256,
      bytes: output.bytes,
    };
  }

  installStoredFinal(): void {
    this.status = "complete";
    this.final = {
      kind: "final",
      relativePath: `episodes/${this.episodeId}/renders/final.mp4`,
      sha256: "8".repeat(64),
      bytes: 2_048,
      frameCount: 30,
      fps: 30,
      width: 2_560,
      height: 1_440,
    };
  }

  async close() {
    this.statusObservedAtClose = this.status;
  }

  failNextFailurePersistence(): void {
    this.failFailurePersistence = true;
  }

  failNextCancellationPersistence(): void {
    this.failCancellationPersistence = true;
  }

  blockNextStaging(): { readonly started: Promise<void> } {
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    this.stagedBlock = { started, markStarted };
    return { started };
  }

  blockNextRenderInspection(): {
    readonly started: Promise<void>;
    readonly release: () => void;
  } {
    let markStarted!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.renderInspectionBlock = { started, markStarted, released, release };
    return { started, release };
  }

  blockNextTimelineRead(): {
    readonly started: Promise<void>;
    readonly release: () => void;
  } {
    let markStarted!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.timelineReadBlock = { started, markStarted, released, release };
    return { started, release };
  }

  omitFinalTimelineFromNextRenderInspection(): void {
    this.omitFinalTimelineOnce = true;
  }

  get storedStatus(): string {
    return this.status;
  }

  get renderPreparationEntered(): boolean {
    return this.hasEnteredRenderPreparation;
  }
}

async function waitForRenderStatus(
  engine: ReturnType<typeof createProductionEngine>,
  episodeId: string,
  expectedStatus: "ready" | "complete" | "failed",
) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const snapshot = await engine.inspect({
      type: "episode.render",
      input: { episodeId },
    });
    if (snapshot.status === expectedStatus) return snapshot;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`Render did not reach ${expectedStatus}.`);
}

function finalTimelineFixture(
  projectId: string,
  sourceId: string,
  episodeId: string,
): FinalTimelineDocument {
  return {
    schemaVersion: 1,
    projectId,
    sourceId,
    episodeId,
    revision: 3,
    inputSha256: "b".repeat(64),
    fps: 30,
    primaryAspectRatio: "16:9",
    width: 2_560,
    height: 1_440,
    durationFrames: 30,
    manualPaddingFrames: 6,
    bindings: {
      baseTimeline: { revision: 7, sha256: "c".repeat(64) },
      srt: { relativePath: "subtitles.srt", sha256: "d".repeat(64) },
      roughMix: {
        relativePath: "rough-mix.wav",
        sha256: "e".repeat(64),
        durationFrames: 30,
        sampleRateHz: 48_000,
        channels: 2,
      },
      storyboard: { revision: 9, sha256: "f".repeat(64) },
      candidateManifest: { revision: 11, sha256: "1".repeat(64) },
      selectionManifest: { revision: 13, sha256: "2".repeat(64) },
    },
    shots: [
      {
        shotId: "shot_001",
        startFrame: 0,
        endFrame: 30,
        sourceRatio: "16:9",
        selectedImage: {
          candidateId: "candidate_001",
          ordinal: 1,
          generationInputSha256: "3".repeat(64),
          artifactId: "artifact_001",
          relativePath: "selected.png",
          sha256: "4".repeat(64),
          mediaType: "image/png",
          bytes: 16,
          width: 2_560,
          height: 1_440,
        },
        motion: {
          type: "slow_push_in",
          startCrop: { x: 0, y: 0, width: 1, height: 1 },
          endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
          easing: "ease_in_out",
        },
      },
    ],
  };
}

function renderRequestFixture(
  stagingDirectory: string,
  timeline: FinalTimelineDocument,
): RenderRequest {
  return {
    kind: "final",
    stagingDirectory,
    outputRelativePath: "final.mp4",
    fps: 30,
    primaryAspectRatio: "16:9",
    width: 2_560,
    height: 1_440,
    durationFrames: 30,
    audio: {
      relativePath: "rough-mix.wav",
      sha256: "e".repeat(64),
      mediaType: "audio/wav",
    },
    subtitles: {
      relativePath: "subtitles.srt",
      sha256: "d".repeat(64),
    },
    shots: timeline.shots.map((shot) => ({
      shotId: shot.shotId,
      inputIdentity: "5".repeat(64),
      startFrame: shot.startFrame,
      endFrame: shot.endFrame,
      image: {
        relativePath: "selected.png",
        sha256: shot.selectedImage.sha256,
        mediaType: shot.selectedImage.mediaType,
        width: shot.selectedImage.width,
        height: shot.selectedImage.height,
      },
      motion: shot.motion,
    })),
    reusableIntermediates: [],
  };
}

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import { createProductionEngine } from "../../src/engine/create-production-engine";
import { ProductionEventStore } from "../../src/project-store/production-event-store";
import type { ProjectStore } from "../../src/project-store/project-store";
import type { RenderAdapter } from "../../src/render/render-adapter";

test("Delivery Bundle export is reachable through the Production Engine and is repeatable without upstream work", async () => {
  const store = new DeliveryStoreFixture();
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
  });

  await expect(
    engine.execute({
      type: "episode.delivery.export",
      commandId: "delivery_export_001",
      input: {
        episodeId: store.episodeId,
        expectedProjectRevision: store.projectRevision,
        expectedTimelineRevision: 7,
        expectedFinalVideoSha256: store.finalVideoSha256,
        expectedRenderManifestRevision: 3,
      },
    }),
  ).resolves.toEqual({
    commandId: "delivery_export_001",
    status: "accepted",
  });
  await expect(
    engine.execute({
      type: "episode.delivery.export",
      commandId: "delivery_export_001",
      input: {
        episodeId: store.episodeId,
        expectedProjectRevision: store.projectRevision,
        expectedTimelineRevision: 7,
        expectedFinalVideoSha256: store.finalVideoSha256,
        expectedRenderManifestRevision: 3,
      },
    }),
  ).resolves.toEqual({
    commandId: "delivery_export_001",
    status: "accepted",
  });

  const first = await engine.inspect({
    type: "episode.delivery",
    input: { episodeId: store.episodeId },
  });
  expect(first).toEqual({
    projectRevision: store.projectRevision,
    timelineRevision: 7,
    episodeId: store.episodeId,
    status: "complete",
    bundleId: `delivery_${"d".repeat(64)}`,
    bundleName: `第 1 集.delivery_${"d".repeat(12)}.staticcomic-delivery`,
    fileCount: 18,
    totalBytes: 12_345,
    verification: {
      schemasValid: true,
      filesPresent: true,
      videoPlayable: true,
      videoPropertiesMatch: true,
      secretsScanPassed: true,
    },
    warning: {
      code: "delivery.manual_padding_required",
      frames: 90,
      seconds: 3,
      blocking: false,
    },
    problem: null,
  });

  await engine.execute({
    type: "episode.delivery.export",
    commandId: "delivery_export_002",
    input: {
      episodeId: store.episodeId,
      expectedProjectRevision: store.projectRevision,
      expectedTimelineRevision: 7,
      expectedFinalVideoSha256: store.finalVideoSha256,
      expectedRenderManifestRevision: 3,
    },
  });

  store.failNextExport = true;
  await expect(
    engine.execute({
      type: "episode.delivery.export",
      commandId: "delivery_export_003",
      input: {
        episodeId: store.episodeId,
        expectedProjectRevision: store.projectRevision,
        expectedTimelineRevision: 7,
        expectedFinalVideoSha256: store.finalVideoSha256,
        expectedRenderManifestRevision: 3,
      },
    }),
  ).rejects.toThrow("fixture delivery failure");

  const stream = engine
    .events({
      projectId: store.projectId,
      afterCursor: 0,
    })
    [Symbol.asyncIterator]();
  const events = [];
  for (let index = 0; index < 6; index += 1) {
    const next = await stream.next();
    expect(next.done).toBe(false);
    events.push(next.value!);
  }
  await stream.return?.();
  expect(events).toMatchObject([
    {
      type: "episode.delivery.started",
      operationId:
        "operation_cb0c286adb8c634507d8b13daa9d56c2c00e3c591ef3b21f53c4823dc0bb8a23",
    },
    {
      type: "episode.delivery.completed",
      deliveryId: `delivery_${"d".repeat(64)}`,
      operationId:
        "operation_cb0c286adb8c634507d8b13daa9d56c2c00e3c591ef3b21f53c4823dc0bb8a23",
    },
    {
      type: "episode.delivery.started",
      operationId:
        "operation_38047f6528406d67fd601e96f832856879a9a6ab31e552440d0f670d7ac02228",
    },
    {
      type: "episode.delivery.completed",
      deliveryId: `delivery_${"d".repeat(64)}`,
      operationId:
        "operation_38047f6528406d67fd601e96f832856879a9a6ab31e552440d0f670d7ac02228",
    },
    {
      type: "episode.delivery.started",
      operationId:
        "operation_32efbc6ce74e260ba2dd47be87109fc208c65462457fca46d48e47aa7203d8f5",
    },
    {
      type: "episode.delivery.failed",
      operationId:
        "operation_32efbc6ce74e260ba2dd47be87109fc208c65462457fca46d48e47aa7203d8f5",
    },
  ]);
  expect(JSON.stringify(events)).not.toContain("delivery_export_");

  expect(store.exportCalls).toBe(3);
  expect(store.upstreamCalls).toBe(0);
  expect(store.publishedBundles).toBe(1);
});

test("Delivery query and export reject a final made by an older renderer contract", async () => {
  const renderAdapter: RenderAdapter = {
    renderVersion: "fixture-render/v2-smooth-motion",
    async render() {
      throw new Error("render is not expected in this fixture");
    },
    cancel() {},
  };
  const queryStore = new DeliveryStoreFixture();
  queryStore.invalidateRuntimeOnReconcile = true;
  const queryEngine = createProductionEngine({
    projectStore: queryStore as unknown as ProjectStore,
    renderAdapter,
  });

  await expect(
    queryEngine.inspect({
      type: "episode.delivery",
      input: { episodeId: queryStore.episodeId },
    }),
  ).resolves.toMatchObject({ status: "not_ready", bundleId: null });
  expect(queryStore.runtimeAuthorityReconciliations).toBe(1);
  expect(queryStore.exportCalls).toBe(0);

  const exportStore = new DeliveryStoreFixture();
  exportStore.invalidateRuntimeOnReconcile = true;
  const exportEngine = createProductionEngine({
    projectStore: exportStore as unknown as ProjectStore,
    renderAdapter,
  });
  await expect(
    exportEngine.execute({
      type: "episode.delivery.export",
      commandId: "delivery_export_old_renderer",
      input: {
        episodeId: exportStore.episodeId,
        expectedProjectRevision: exportStore.projectRevision,
        expectedTimelineRevision: 7,
        expectedFinalVideoSha256: exportStore.finalVideoSha256,
        expectedRenderManifestRevision: 3,
      },
    }),
  ).rejects.toThrow("fixture old final is not exportable");
  expect(exportStore.runtimeAuthorityReconciliations).toBe(1);
  expect(exportStore.exportCalls).toBe(1);
  expect(exportStore.publishedBundles).toBe(0);
});

test("concurrent Delivery commands with the same identity share one export and one terminal event", async () => {
  const store = new DeliveryStoreFixture();
  let announceExportStarted!: () => void;
  let releaseExport!: () => void;
  const exportStarted = new Promise<void>((resolve) => {
    announceExportStarted = resolve;
  });
  const exportRelease = new Promise<void>((resolve) => {
    releaseExport = resolve;
  });
  store.exportHook = async () => {
    announceExportStarted();
    await exportRelease;
  };
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
  });
  const command = {
    type: "episode.delivery.export",
    commandId: "delivery_export_concurrent_same_command",
    input: {
      episodeId: store.episodeId,
      expectedProjectRevision: store.projectRevision,
      expectedTimelineRevision: 7,
      expectedFinalVideoSha256: store.finalVideoSha256,
      expectedRenderManifestRevision: 3,
    },
  } as const;

  const first = engine.execute(command);
  await exportStarted;
  const second = engine.execute(command);
  releaseExport();

  await expect(Promise.all([first, second])).resolves.toEqual([
    { commandId: command.commandId, status: "accepted" },
    { commandId: command.commandId, status: "accepted" },
  ]);
  expect(store.exportCalls).toBe(1);
  await expect(
    engine.inspect({ type: "project.snapshot" }),
  ).resolves.toMatchObject({ eventCursor: 2 });

  const stream = engine
    .events({
      projectId: store.projectId,
      afterCursor: 0,
    })
    [Symbol.asyncIterator]();
  await expect(stream.next()).resolves.toMatchObject({
    value: { cursor: 1, type: "episode.delivery.started" },
  });
  await expect(stream.next()).resolves.toMatchObject({
    value: { cursor: 2, type: "episode.delivery.completed" },
  });
  await stream.return?.();
});

test("concurrent Delivery commands with different identities never terminalize one another as interrupted", async () => {
  const store = new DeliveryStoreFixture();
  let startedCount = 0;
  let announceBothStarted!: () => void;
  let releaseExports!: () => void;
  const bothStarted = new Promise<void>((resolve) => {
    announceBothStarted = resolve;
  });
  const exportRelease = new Promise<void>((resolve) => {
    releaseExports = resolve;
  });
  store.exportHook = async () => {
    startedCount += 1;
    if (startedCount === 2) announceBothStarted();
    await exportRelease;
  };
  const engine = createProductionEngine({
    projectStore: store as unknown as ProjectStore,
  });
  const input = {
    episodeId: store.episodeId,
    expectedProjectRevision: store.projectRevision,
    expectedTimelineRevision: 7,
    expectedFinalVideoSha256: store.finalVideoSha256,
    expectedRenderManifestRevision: 3,
  } as const;

  const first = engine.execute({
    type: "episode.delivery.export",
    commandId: "delivery_export_concurrent_first",
    input,
  });
  const second = engine.execute({
    type: "episode.delivery.export",
    commandId: "delivery_export_concurrent_second",
    input,
  });
  await bothStarted;
  releaseExports();
  await expect(Promise.all([first, second])).resolves.toHaveLength(2);

  const stream = engine
    .events({
      projectId: store.projectId,
      afterCursor: 0,
    })
    [Symbol.asyncIterator]();
  const eventTypes: string[] = [];
  for (let index = 0; index < 4; index += 1) {
    const next = await stream.next();
    expect(next.done).toBe(false);
    eventTypes.push(next.value!.type);
  }
  await stream.return?.();
  expect(eventTypes).toEqual([
    "episode.delivery.started",
    "episode.delivery.started",
    "episode.delivery.completed",
    "episode.delivery.completed",
  ]);
  expect(store.exportCalls).toBe(2);
});

class DeliveryStoreFixture {
  readonly projectRevision = "a".repeat(64);
  readonly projectId = "project_delivery_fixture";
  readonly episodeId = "episode_delivery_fixture";
  readonly finalVideoSha256 = "f".repeat(64);
  exportCalls = 0;
  exportHook: (() => Promise<void>) | null = null;
  failNextExport = false;
  invalidateRuntimeOnReconcile = false;
  runtimeAuthorityInvalidated = false;
  runtimeAuthorityReconciliations = 0;
  upstreamCalls = 0;
  publishedBundles = 0;

  inspect() {
    return {
      packagePath: "/tmp/fixture.staticcomic",
      revision: this.projectRevision,
      manifest: {
        id: this.projectId,
        title: "交付测试",
        primaryAspectRatio: "16:9" as const,
        createdAt: "2026-07-27T00:00:00.000Z",
        updatedAt: "2026-07-27T00:00:00.000Z",
        output: { width: 2_560, height: 1_440, fps: 30 as const },
      },
    };
  }

  async exportEpisodeDelivery(input: {
    episodeId: string;
    expectedProjectRevision: string;
    expectedTimelineRevision: number;
    expectedFinalVideoSha256: string;
    expectedRenderManifestRevision: number;
  }) {
    this.exportCalls += 1;
    expect(input).toEqual({
      episodeId: this.episodeId,
      expectedProjectRevision: this.projectRevision,
      expectedTimelineRevision: 7,
      expectedFinalVideoSha256: this.finalVideoSha256,
      expectedRenderManifestRevision: 3,
    });
    if (this.runtimeAuthorityInvalidated) {
      throw new Error("fixture old final is not exportable");
    }
    await this.exportHook?.();
    if (this.failNextExport) {
      this.failNextExport = false;
      throw new Error("fixture delivery failure");
    }
    if (this.publishedBundles === 0) this.publishedBundles += 1;
    return this.inspectEpisodeDelivery(this.episodeId);
  }

  async inspectEpisodeDelivery(episodeId: string) {
    expect(episodeId).toBe(this.episodeId);
    if (this.runtimeAuthorityInvalidated) {
      return {
        projectRevision: this.projectRevision,
        timelineRevision: 7,
        episodeId: this.episodeId,
        status: "not_ready" as const,
        bundleId: null,
        bundleName: null,
        fileCount: 0,
        totalBytes: 0,
        verification: null,
        warning: null,
        problem: null,
      };
    }
    return {
      projectRevision: this.projectRevision,
      timelineRevision: 7,
      episodeId: this.episodeId,
      status: "complete" as const,
      bundleId: `delivery_${"d".repeat(64)}`,
      bundleName: `第 1 集.delivery_${"d".repeat(12)}.staticcomic-delivery`,
      fileCount: 18,
      totalBytes: 12_345,
      verification: {
        schemasValid: true,
        filesPresent: true,
        videoPlayable: true,
        videoPropertiesMatch: true,
        secretsScanPassed: true,
      },
      warning: {
        code: "delivery.manual_padding_required" as const,
        frames: 90,
        seconds: 3,
        blocking: false as const,
      },
      problem: null,
    };
  }

  async inspectEpisodeRender(episodeId: string) {
    expect(episodeId).toBe(this.episodeId);
    return {
      episodeId: this.episodeId,
      finalTimeline: {
        document: { fps: 30, width: 2_560, height: 1_440 },
        relativePath: "episodes/fixture/final-timeline.json",
        sha256: "e".repeat(64),
      },
    };
  }

  async reconcileEpisodeRenderRuntimeAuthority(input: {
    episodeId: string;
    expectedFinalTimelineSha256: string;
    adapterFingerprintSha256: string;
    renderConfigurationSha256: string;
  }) {
    expect(input.episodeId).toBe(this.episodeId);
    expect(input.expectedFinalTimelineSha256).toBe("e".repeat(64));
    expect(input.adapterFingerprintSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(input.renderConfigurationSha256).toMatch(/^[a-f0-9]{64}$/u);
    this.runtimeAuthorityReconciliations += 1;
    if (!this.invalidateRuntimeOnReconcile) return false;
    this.runtimeAuthorityInvalidated = true;
    return true;
  }
}

test("production events and their monotonic cursor recover after a real Project restart", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-events-"));
  const packagePath = join(rootPath, "事件恢复.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, "第一章：重新开始。", "utf8");
  const first = createProductionEngine();
  let reopened: ReturnType<typeof createProductionEngine> | null = null;
  try {
    await first.execute({
      type: "project.create",
      commandId: "events_create",
      input: { packagePath, title: "事件恢复", primaryAspectRatio: "16:9" },
    });
    const created = await first.inspect({ type: "project.snapshot" });
    await first.execute({
      type: "source.import",
      commandId: "events_import",
      input: { sourcePath, expectedProjectRevision: created.revision },
    });
    const beforeRestart = await first.inspect({ type: "project.snapshot" });
    expect(beforeRestart.eventCursor).toBeGreaterThanOrEqual(2);
    await first.execute({ type: "project.close", commandId: "events_close" });

    reopened = createProductionEngine();
    await reopened.execute({
      type: "project.open",
      commandId: "events_reopen",
      input: { packagePath },
    });
    const afterRestart = await reopened.inspect({ type: "project.snapshot" });
    expect(afterRestart.eventCursor).toBeGreaterThan(beforeRestart.eventCursor);

    const stream = reopened
      .events({
        projectId: created.project.id,
        afterCursor: 0,
      })
      [Symbol.asyncIterator]();
    const recoveredTypes: string[] = [];
    for (let index = 0; index < afterRestart.eventCursor; index += 1) {
      const next = await stream.next();
      expect(next.done).toBe(false);
      recoveredTypes.push(next.value!.type);
    }
    await stream.return?.();
    expect(recoveredTypes).toEqual(
      expect.arrayContaining([
        "project.created",
        "source.imported",
        "project.closed",
        "project.opened",
      ]),
    );
  } finally {
    await reopened?.execute({
      type: "project.close",
      commandId: "events_reopened_close",
    });
    await rm(rootPath, { recursive: true, force: true });
  }
});

test("a UUID Project recovers 65,536 events and persists open and close lifecycle events", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-long-events-"));
  const packagePath = join(rootPath, "长事件恢复.staticcomic");
  const creating = createProductionEngine();
  let reopened: ReturnType<typeof createProductionEngine> | null = null;
  try {
    await creating.execute({
      type: "project.create",
      commandId: "long_events_create",
      input: { packagePath, title: "长事件恢复", primaryAspectRatio: "16:9" },
    });
    const created = await creating.inspect({ type: "project.snapshot" });
    await creating.execute({
      type: "project.close",
      commandId: "long_events_close",
    });
    expect(created.project.id).toMatch(
      /^project_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    const occurredAt = "2026-07-29T00:00:00.000Z";
    const persistedEventCount = 65_536;
    const persisted = Array.from({ length: persistedEventCount }, (_, index) =>
      JSON.stringify({
        cursor: index + 1,
        type: "project.replay_fixture",
        projectId: created.project.id,
        occurredAt,
      }),
    ).join("\n");
    await writeFile(
      join(packagePath, "logs/production.jsonl"),
      `${persisted}\n`,
      "utf8",
    );

    reopened = createProductionEngine();
    await reopened.execute({
      type: "project.open",
      commandId: "long_events_reopen",
      input: { packagePath },
    });
    await expect(
      reopened.inspect({ type: "project.snapshot" }),
    ).resolves.toMatchObject({ eventCursor: persistedEventCount + 1 });
    const firstStream = reopened
      .events({
        projectId: created.project.id,
        afterCursor: 0,
      })
      [Symbol.asyncIterator]();
    await expect(firstStream.next()).resolves.toMatchObject({
      done: false,
      value: { cursor: 1, type: "project.replay_fixture" },
    });
    await firstStream.return?.();
    const boundaryStream = reopened
      .events({
        projectId: created.project.id,
        afterCursor: persistedEventCount - 1,
      })
      [Symbol.asyncIterator]();
    await expect(boundaryStream.next()).resolves.toMatchObject({
      done: false,
      value: {
        cursor: persistedEventCount,
        type: "project.replay_fixture",
      },
    });
    await expect(boundaryStream.next()).resolves.toMatchObject({
      done: false,
      value: { cursor: persistedEventCount + 1, type: "project.opened" },
    });
    await boundaryStream.return?.();
    await reopened.execute({
      type: "project.close",
      commandId: "long_events_reopened_close",
    });
    reopened = null;
    const durableEvents = (
      await readFile(join(packagePath, "logs/production.jsonl"), "utf8")
    )
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(durableEvents).toHaveLength(persistedEventCount + 2);
    expect(durableEvents.slice(-2)).toMatchObject([
      { cursor: persistedEventCount + 1, type: "project.opened" },
      { cursor: persistedEventCount + 2, type: "project.closed" },
    ]);
  } finally {
    await reopened?.execute({
      type: "project.close",
      commandId: "long_events_reopened_close",
    });
    await rm(rootPath, { recursive: true, force: true });
  }
});

test("project open durably terminalizes a Delivery operation left started by process death", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-delivery-interrupted-"),
  );
  const packagePath = join(rootPath, "交付中断.staticcomic");
  const creating = createProductionEngine();
  let reopened: ReturnType<typeof createProductionEngine> | null = null;
  try {
    await creating.execute({
      type: "project.create",
      commandId: "interrupted_delivery_create",
      input: { packagePath, title: "交付中断", primaryAspectRatio: "16:9" },
    });
    const created = await creating.inspect({ type: "project.snapshot" });
    await creating.execute({
      type: "project.close",
      commandId: "interrupted_delivery_close",
    });
    const operationId = `operation_${"a".repeat(64)}`;
    const eventStore = new ProductionEventStore();
    await eventStore.open(packagePath, created.project.id);
    eventStore.append(packagePath, {
      type: "episode.delivery.started",
      projectId: created.project.id,
      episodeId: "episode_interrupted_delivery",
      operationId,
      occurredAt: "2026-07-29T00:00:00.000Z",
    });
    await eventStore.close(packagePath);

    reopened = createProductionEngine();
    await reopened.execute({
      type: "project.open",
      commandId: "interrupted_delivery_reopen",
      input: { packagePath },
    });
    const events = (
      await readFile(join(packagePath, "logs/production.jsonl"), "utf8")
    )
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(
      events.filter(
        (event) =>
          event.operationId === operationId &&
          event.type === "episode.delivery.started",
      ),
    ).toHaveLength(1);
    expect(
      events.filter(
        (event) =>
          event.operationId === operationId &&
          event.type === "episode.delivery.failed",
      ),
    ).toHaveLength(1);
    await reopened.execute({
      type: "project.close",
      commandId: "interrupted_delivery_reopened_close",
    });
    reopened = null;
  } finally {
    await reopened?.execute({
      type: "project.close",
      commandId: "interrupted_delivery_cleanup_close",
    });
    await rm(rootPath, { recursive: true, force: true });
  }
});

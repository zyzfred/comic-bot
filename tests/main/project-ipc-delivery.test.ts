import { afterEach, expect, test, vi } from "vitest";

import type { ProductionEngine } from "../../src/engine/production-engine";
import { ProductionProblem } from "../../src/engine/production-engine";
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

test("Delivery IPC 让 Engine 在事件边界内校验成片 authority 并只返回无路径快照", async () => {
  const delivery = completeDeliverySnapshot();
  const inspect = vi.fn(async (query: { type: string }) => {
    if (query.type === "episode.delivery") return delivery;
    throw new Error("unexpected query");
  });
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_delivery_fixture",
    status: "accepted",
  });
  registerProjectIpc(engineWith({ execute, inspect }));
  const request = {
    episodeId: delivery.episodeId,
    expectedProjectRevision: delivery.projectRevision,
    expectedTimelineRevision: delivery.timelineRevision,
    expectedFinalVideoSha256: "b".repeat(64),
  };

  await expect(
    handler(desktopChannels.episodeDeliveryExport)({}, request),
  ).resolves.toEqual({ ok: true, value: delivery });

  expect(execute).toHaveBeenCalledWith({
    type: "episode.delivery.export",
    commandId: expect.stringMatching(/^command_/u),
    input: request,
  });
  expect(JSON.stringify(delivery)).not.toContain("packagePath");
  expect(JSON.stringify(delivery)).not.toContain("relativePath");
});

test("Delivery IPC 保留同 Timeline 成片 SHA 变化的 authority 失败", async () => {
  const delivery = completeDeliverySnapshot();
  const inspect = vi.fn();
  const execute = vi.fn().mockRejectedValue(
    new ProductionProblem(
      "delivery.authority_changed",
      "fixture authority changed",
      { retryable: true },
    ),
  );
  registerProjectIpc(engineWith({ execute, inspect }));

  await expect(
    handler(desktopChannels.episodeDeliveryExport)({}, {
      episodeId: delivery.episodeId,
      expectedProjectRevision: delivery.projectRevision,
      expectedTimelineRevision: delivery.timelineRevision,
      expectedFinalVideoSha256: "c".repeat(64),
    }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "delivery.authority_changed", retryable: true },
  });
  expect(execute).toHaveBeenCalledOnce();
  expect(inspect).not.toHaveBeenCalled();
});

test("Delivery IPC 查询快照并拒绝任何额外字段", async () => {
  const delivery = completeDeliverySnapshot();
  const inspect = vi.fn().mockResolvedValue(delivery);
  const execute = vi.fn();
  registerProjectIpc(engineWith({ execute, inspect }));

  await expect(
    handler(desktopChannels.episodeDelivery)({}, {
      episodeId: delivery.episodeId,
    }),
  ).resolves.toEqual({ ok: true, value: delivery });
  expect(inspect).toHaveBeenCalledWith({
    type: "episode.delivery",
    input: { episodeId: delivery.episodeId },
  });

  inspect.mockClear();
  await expect(
    handler(desktopChannels.episodeDeliveryExport)({}, {
      episodeId: delivery.episodeId,
      expectedProjectRevision: delivery.projectRevision,
      expectedTimelineRevision: delivery.timelineRevision,
      expectedFinalVideoSha256: "b".repeat(64),
      packagePath: "/Users/private/fixture.staticcomic",
    }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(inspect).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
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

function completeDeliverySnapshot() {
  const bundleId = `delivery_${"d".repeat(64)}`;
  return {
    projectRevision: "a".repeat(64),
    timelineRevision: 7,
    episodeId: "episode_delivery_fixture",
    status: "complete" as const,
    bundleId,
    bundleName: `第 1 集.${bundleId.slice(0, 21)}.staticcomic-delivery`,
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

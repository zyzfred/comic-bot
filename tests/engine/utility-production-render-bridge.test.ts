import { EventEmitter } from "node:events";

import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fork: vi.fn() }));

vi.mock("electron", () => ({ utilityProcess: { fork: mocks.fork } }));

import { UtilityProductionEngine } from "../../src/engine/utility-production-engine";
import type { ProductionQuery } from "../../src/engine/production-engine";
import { productionUtilityProtocolVersion } from "../../src/engine/utility-transport";

beforeEach(() => {
  mocks.fork.mockReset();
});

test("the Utility bridge rejects malformed Render requests before crossing the process boundary", async () => {
  const child = new FakeUtilityProcess();
  const engine = await startedEngine(child);

  await expect(
    engine.execute({
      type: "episode.render.start",
      commandId: "command_render_invalid",
      input: {
        episodeId: "episode_fixture_001",
        target: "preview",
        expectedProjectRevision: "a".repeat(64),
        expectedTimelineRevision: 1,
        expectedCandidateManifestRevision: 1,
        expectedSelectionManifestRevision: 0,
      },
    }),
  ).rejects.toMatchObject({ code: "engine.request_invalid" });
  await expect(
    engine.inspect({
      type: "episode.render_media",
      input: {
        episodeId: "episode_fixture_001",
        kind: "poster" as "preview",
      },
    }),
  ).rejects.toMatchObject({ code: "engine.request_invalid" });
  expect(requests(child)).toHaveLength(0);

  await engine.shutdown();
});

test("starting a Render refreshes local video tools before submitting the command", async () => {
  const child = new FakeUtilityProcess();
  const engine = await startedEngine(child);

  const starting = engine.execute({
    type: "episode.render.start",
    commandId: "command_render_after_tool_install",
    input: {
      episodeId: "episode_fixture_001",
      target: "preview",
      expectedProjectRevision: "a".repeat(64),
      expectedTimelineRevision: 1,
      expectedCandidateManifestRevision: 1,
      expectedSelectionManifestRevision: 1,
    },
  });

  await vi.waitFor(() => expect(requests(child)).toHaveLength(1));
  expect(requests(child)[0]).toMatchObject({
    operation: "refresh-render-tools",
  });
  child.respond(requests(child)[0]!, null);

  await vi.waitFor(() => expect(requests(child)).toHaveLength(2));
  expect(requests(child)[1]).toMatchObject({
    operation: "execute",
    payload: { type: "episode.render.start" },
  });
  child.respond(requests(child)[1]!, {
    commandId: "command_render_after_tool_install",
    status: "accepted",
  });

  await expect(starting).resolves.toEqual({
    commandId: "command_render_after_tool_install",
    status: "accepted",
  });
  await engine.shutdown();
});

test("a newer read-only Project rejects Render before refreshing local video tools", async () => {
  const child = new FakeUtilityProcess();
  const engine = await startedEngine(child);
  const maximumLengthProjectId = `project_${"a".repeat(152)}`;
  const opening = engine.execute({
    type: "project.open",
    commandId: "command_open_read_only_project",
    input: { packagePath: "/Users/private/future.staticcomic" },
  });

  await vi.waitFor(() => expect(requests(child)).toHaveLength(1));
  child.respond(requests(child)[0]!, {
    commandId: "command_open_read_only_project",
    status: "accepted",
  });
  await vi.waitFor(() => expect(requests(child)).toHaveLength(2));
  child.respond(requests(child)[1]!, {
    schemaVersion: 3,
    projectId: maximumLengthProjectId,
    packagePath: "/Users/private/future.staticcomic",
    device: "16777234",
    inode: "987654",
  });
  await expect(opening).resolves.toMatchObject({ status: "accepted" });

  const requestCountBeforeRender = requests(child).length;
  const rendering = engine.execute({
    type: "episode.render.start",
    commandId: "command_render_read_only_project",
    input: {
      episodeId: "episode_fixture_001",
      target: "preview",
      expectedProjectRevision: "a".repeat(64),
      expectedTimelineRevision: 1,
      expectedCandidateManifestRevision: 1,
      expectedSelectionManifestRevision: 1,
    },
  });
  let outcome:
    | { status: "pending" }
    | { status: "resolved"; value: unknown }
    | { status: "rejected"; error: unknown } = { status: "pending" };
  const observed = rendering.then(
    (value) => (outcome = { status: "resolved", value }),
    (error: unknown) => (outcome = { status: "rejected", error }),
  );
  await vi.waitFor(() => {
    expect(
      outcome.status !== "pending" ||
        requests(child).length > requestCountBeforeRender,
    ).toBe(true);
  });
  if (outcome.status === "pending") {
    child.respond(requests(child)[requestCountBeforeRender]!, null);
    await vi.waitFor(() =>
      expect(requests(child).length).toBeGreaterThan(
        requestCountBeforeRender + 1,
      ),
    );
    child.respond(requests(child)[requestCountBeforeRender + 1]!, {
      commandId: "command_render_read_only_project",
      status: "accepted",
    });
  }
  await observed;

  expect(outcome).toMatchObject({
    status: "rejected",
    error: { code: "project.read_only" },
  });
  expect(requests(child)).toHaveLength(requestCountBeforeRender);

  const closing = engine.execute({
    type: "project.close",
    commandId: "command_close_read_only_project",
  });
  await vi.waitFor(() =>
    expect(requests(child)).toHaveLength(requestCountBeforeRender + 1),
  );
  child.respond(requests(child)[requestCountBeforeRender]!, {
    commandId: "command_close_read_only_project",
    status: "accepted",
  });
  await closing;
  await engine.shutdown();
});

test("installing missing video tools lets the next Render retry cross the Utility boundary", async () => {
  const child = new FakeUtilityProcess();
  const engine = await startedEngine(child);
  const command = {
    type: "episode.render.start",
    commandId: "command_render_tool_recovery",
    input: {
      episodeId: "episode_fixture_001",
      target: "final",
      expectedProjectRevision: "a".repeat(64),
      expectedTimelineRevision: 1,
      expectedCandidateManifestRevision: 1,
      expectedSelectionManifestRevision: 1,
    },
  } as const;

  const missing = engine.execute(command);
  await vi.waitFor(() => expect(requests(child)).toHaveLength(1));
  child.reject(requests(child)[0]!, "render.tools_missing", true);
  await expect(missing).rejects.toMatchObject({
    code: "render.tools_missing",
    retryable: true,
  });
  expect(requests(child)).toHaveLength(1);

  const retrying = engine.execute(command);
  await vi.waitFor(() => expect(requests(child)).toHaveLength(2));
  child.respond(requests(child)[1]!, null);
  await vi.waitFor(() => expect(requests(child)).toHaveLength(3));
  child.respond(requests(child)[2]!, {
    commandId: command.commandId,
    status: "accepted",
  });

  await expect(retrying).resolves.toMatchObject({ status: "accepted" });
  await engine.shutdown();
});

test("the Utility bridge strictly decodes Render snapshots and media authorities", async () => {
  const child = new FakeUtilityProcess();
  const engine = await startedEngine(child);
  const episodeId = "episode_fixture_001";
  const snapshot = renderSnapshot(episodeId);

  const inspecting = engine.inspect({
    type: "episode.render",
    input: { episodeId },
  });
  await vi.waitFor(() => expect(requests(child)).toHaveLength(1));
  child.respond(requests(child)[0]!, snapshot);
  await expect(inspecting).resolves.toEqual(snapshot);

  const malformedInspect = engine.inspect({
    type: "episode.render",
    input: { episodeId },
  });
  await vi.waitFor(() => expect(requests(child)).toHaveLength(2));
  child.respond(requests(child)[1]!, {
    ...snapshot,
    relativePath: "/Users/private/final.mp4",
  });
  await expect(malformedInspect).rejects.toMatchObject({
    code: "engine.response_invalid",
  });

  const mediaQuery = {
    type: "episode.render_media",
    input: { episodeId, kind: "preview" },
  } as const satisfies ProductionQuery;
  const media = {
    episodeId,
    kind: "preview",
    projectRevision: "a".repeat(64),
    timelineRevision: 1,
    renderManifestRevision: 1,
    relativePath: `episodes/${episodeId}/renders/preview.mp4`,
    sha256: "b".repeat(64),
    bytes: 1_024,
    mediaType: "video/mp4",
  } as const;
  const inspectingMedia = engine.inspect(mediaQuery);
  await vi.waitFor(() => expect(requests(child)).toHaveLength(3));
  child.respond(requests(child)[2]!, media);
  await expect(inspectingMedia).resolves.toEqual(media);

  const malformedMedia = engine.inspect(mediaQuery);
  await vi.waitFor(() => expect(requests(child)).toHaveLength(4));
  child.respond(requests(child)[3]!, {
    ...media,
    relativePath: `episodes/${episodeId}/renders/final.mp4`,
  });
  await expect(malformedMedia).rejects.toMatchObject({
    code: "engine.response_invalid",
  });

  await engine.shutdown();
});

test("a Delivery integrity inspection keeps running past the ordinary query deadline", async () => {
  vi.useFakeTimers();
  const child = new FakeUtilityProcess();
  const engine = await startedEngine(child);
  try {
    const inspectingDelivery = engine.inspect({
      type: "episode.delivery",
      input: { episodeId: "episode_fixture_001" },
    });
    let deliveryOutcome: "pending" | "resolved" | "rejected" = "pending";
    void inspectingDelivery.then(
      () => {
        deliveryOutcome = "resolved";
      },
      () => {
        deliveryOutcome = "rejected";
      },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(requests(child)).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(15_001);
    expect(deliveryOutcome).toBe("pending");

    child.respond(requests(child)[0]!, { status: "ready" });
    await expect(inspectingDelivery).resolves.toEqual({ status: "ready" });

    const stalledDelivery = engine.inspect({
      type: "episode.delivery",
      input: { episodeId: "episode_fixture_001" },
    });
    const stalledDeliveryOutcome = expect(
      stalledDelivery,
    ).rejects.toMatchObject({
      code: "engine.request_timed_out",
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(requests(child)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(15 * 60 * 1_000);
    await stalledDeliveryOutcome;

    const ordinaryInspect = engine.inspect({ type: "project.snapshot" });
    const ordinaryOutcome = expect(ordinaryInspect).rejects.toMatchObject({
      code: "engine.request_timed_out",
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(requests(child)).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(15_000);
    await ordinaryOutcome;
  } finally {
    vi.useRealTimers();
    await engine.shutdown();
  }
});

async function startedEngine(child: FakeUtilityProcess) {
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;
  return engine;
}

function requests(
  child: FakeUtilityProcess,
): Array<{ id: string; operation: string; payload?: unknown }> {
  return child.posted.filter(
    (
      message,
    ): message is {
      kind: "request";
      id: string;
      operation: string;
      payload?: unknown;
    } =>
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "request" &&
      "id" in message &&
      typeof message.id === "string" &&
      "operation" in message &&
      typeof message.operation === "string",
  );
}

function renderSnapshot(episodeId: string) {
  return {
    projectRevision: "a".repeat(64),
    timelineRevision: 1,
    episodeId,
    runId: null,
    status: "ready",
    activeTarget: null,
    retryTarget: null,
    completedShotCount: 1,
    totalShotCount: 1,
    finalTimeline: {
      revision: 1,
      durationFrames: 30,
      fps: 30,
      width: 2_560,
      height: 1_440,
      subtitleCount: 1,
      shotCount: 1,
    },
    preview: {
      kind: "preview",
      sha256: "b".repeat(64),
      bytes: 1_024,
      frameCount: 30,
      fps: 30,
      width: 2_560,
      height: 1_440,
    },
    final: null,
    warning: null,
    problem: null,
  } as const;
}

class FakeUtilityProcess extends EventEmitter {
  readonly posted: unknown[] = [];

  postMessage(message: unknown): void {
    this.posted.push(message);
    if (
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "shutdown" &&
      "id" in message &&
      typeof message.id === "string"
    ) {
      const id = message.id;
      queueMicrotask(() =>
        this.emit("message", {
          kind: "shutdown-complete",
          protocolVersion: productionUtilityProtocolVersion,
          id,
        }),
      );
    }
  }

  respond(request: { id: string }, value: unknown): void {
    this.emit("message", {
      kind: "response",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id,
      ok: true,
      value,
    });
  }

  reject(request: { id: string }, code: string, retryable: boolean): void {
    this.emit("message", {
      kind: "response",
      protocolVersion: productionUtilityProtocolVersion,
      id: request.id,
      ok: false,
      problem: { code, message: code, retryable },
    });
  }

  kill(): boolean {
    return true;
  }
}

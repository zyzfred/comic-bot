import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import type {
  BatchAgentResolveRequest,
  BatchAgentRunRequest,
  BatchAgentRunner,
  BatchAgentRunResult,
} from "../../src/agents/batch-agent-runner";
import {
  ProductionProblem,
  type ProjectSnapshot,
  type ProjectSourcesSnapshot,
} from "../../src/engine/production-engine";
import { createProductionEngine } from "../../src/engine/create-production-engine";
import {
  ProductionEventStore,
  ProductionEventStoreProblem,
  type PendingProductionEvent,
  type PersistedProductionEvent,
} from "../../src/project-store/production-event-store";
import {
  startProductionUtilityHost,
  type ProductionUtilityParentPort,
} from "../../src/engine/production-utility-host";
import {
  productionUtilityProtocolVersion,
  type ProductionUtilityMessage,
} from "../../src/engine/utility-transport";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((rootPath) => rm(rootPath, { recursive: true, force: true })),
  );
});

test("a Script Analysis cancel bypasses a blocked production run and targets its exact Agent run", async () => {
  const temporaryRoot = await mkdtemp(
    join(tmpdir(), "static-comic-utility-cancel-"),
  );
  temporaryRoots.push(temporaryRoot);
  const parentPort = new FixtureParentPort();
  const runner = new BlockingScriptAnalysisRunner();
  let projectOpen = false;

  startProductionUtilityHost({
    parentPort,
    createRuntime: async () => ({
      engineOptions: { agentRunner: runner },
      cancel() {},
      async close() {},
    }),
  });

  try {
    await parentPort.waitForMessage(
      (message) => message.kind === "ready",
    );
    const packagePath = join(temporaryRoot, "取消控制.staticcomic");
    await sendRequest(parentPort, "request_create", "execute", {
      type: "project.create",
      commandId: "command_create_cancel_fixture",
      input: {
        packagePath,
        title: "取消控制",
        primaryAspectRatio: "9:16",
      },
    });
    projectOpen = true;
    const project = (await sendRequest(
      parentPort,
      "request_project_snapshot",
      "inspect",
      { type: "project.snapshot" },
    )) as ProjectSnapshot;
    await sendRequest(parentPort, "request_import", "execute", {
      type: "source.import",
      commandId: "command_import_cancel_fixture",
      input: {
        sourcePath: join(
          process.cwd(),
          "tests/fixtures/fanren-script-sample.txt",
        ),
        expectedProjectRevision: project.revision,
      },
    });
    const sources = (await sendRequest(
      parentPort,
      "request_sources",
      "inspect",
      { type: "project.sources" },
    )) as ProjectSourcesSnapshot;
    const source = sources.sources[0]!;
    parentPort.receive({
      kind: "subscribe",
      protocolVersion: productionUtilityProtocolVersion,
      subscriptionId: "subscription_cancel_fixture",
      scope: {
        projectId: project.project.id,
        afterCursor: project.eventCursor,
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    parentPort.receive({
      kind: "request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "request_run",
      operation: "execute",
      payload: {
        type: "production.run",
        commandId: "command_run_cancel_fixture",
        input: {
          target: { kind: "script_analysis", sourceId: source.id },
          expectedSourceSha256: source.sha256,
        },
      },
    });
    const started = await parentPort.waitForMessage(
      (message) =>
        message.kind === "event" &&
        message.subscriptionId === "subscription_cancel_fixture" &&
        message.event.type === "script.analysis.started",
    );
    if (
      started.kind !== "event" ||
      started.event.type !== "script.analysis.started" ||
      started.event.runId === undefined
    ) {
      throw new Error("Script Analysis did not publish an active run ID.");
    }
    const runId = started.event.runId;

    parentPort.receive({
      kind: "request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "request_cancel",
      operation: "execute",
      payload: {
        type: "production.cancel",
        commandId: "command_cancel_fixture",
        input: {
          target: { kind: "script_analysis", sourceId: source.id },
          expectedRunId: runId,
        },
      },
    });

    await expect(
      parentPort.waitForMessage(
        (message) =>
          message.kind === "response" && message.id === "request_cancel",
      ),
    ).resolves.toMatchObject({
      kind: "response",
      id: "request_cancel",
      ok: true,
      value: {
        commandId: "command_cancel_fixture",
        status: "accepted",
      },
    });
    expect(runner.cancelledRunIds).toEqual([runId]);
    await expect(
      parentPort.waitForMessage(
        (message) =>
          message.kind === "response" && message.id === "request_run",
      ),
    ).resolves.toMatchObject({
      kind: "response",
      id: "request_run",
      ok: false,
      problem: {
        code: "agent.batch_cancelled",
        retryable: false,
      },
    });
    await parentPort.waitForMessage(
      (message) =>
        message.kind === "event" &&
        message.subscriptionId === "subscription_cancel_fixture" &&
        message.event.type === "script.analysis.cancelled",
    );
    const productionEvents = parentPort.posted.flatMap((message) =>
      message.kind === "event" &&
      message.subscriptionId === "subscription_cancel_fixture"
        ? [message.event]
        : [],
    );
    expect(
      productionEvents.filter(
        (event) => event.type === "script.analysis.cancelled",
      ),
    ).toEqual([
      expect.objectContaining({
        sourceId: source.id,
        runId,
      }),
    ]);
    expect(
      productionEvents.find(
        (event) => event.type === "script.analysis.started",
      ),
    ).toMatchObject({ sourceId: source.id, runId });

    const agentRun = JSON.parse(
      await readFile(
        join(packagePath, "agents/runs", `${runId}.json`),
        "utf8",
      ),
    ) as { id: string; status: string };
    expect(agentRun).toMatchObject({ id: runId, status: "cancelled" });
    const dagState = JSON.parse(
      await readFile(join(packagePath, "dag/state.json"), "utf8"),
    ) as {
      nodes: Array<{
        type: string;
        scope: { sourceId?: string };
        status: string;
      }>;
    };
    expect(
      dagState.nodes.find(
        (node) =>
          node.type === "script.analyze" &&
          node.scope.sourceId === source.id,
      ),
    ).toMatchObject({ status: "cancelled" });
  } finally {
    runner.forceCancel();
    await Promise.allSettled([
      parentPort.waitForMessage(
        (message) =>
          message.kind === "response" && message.id === "request_run",
      ),
      parentPort.waitForMessage(
        (message) =>
          message.kind === "response" && message.id === "request_cancel",
      ),
    ]);
    if (projectOpen) {
      parentPort.receive({
        kind: "unsubscribe",
        protocolVersion: productionUtilityProtocolVersion,
        subscriptionId: "subscription_cancel_fixture",
      });
      await sendRequest(parentPort, "request_close", "execute", {
        type: "project.close",
        commandId: "command_close_cancel_fixture",
      });
    }
    parentPort.receive({
      kind: "shutdown",
      protocolVersion: productionUtilityProtocolVersion,
      id: "shutdown_cancel_fixture",
    });
    await parentPort.waitForMessage(
      (message) =>
        message.kind === "shutdown-complete" &&
        message.id === "shutdown_cancel_fixture",
    );
  }
});

test("a published Script Analysis start is immediately cancellable", async () => {
  const temporaryRoot = await mkdtemp(
    join(tmpdir(), "static-comic-start-cancel-race-"),
  );
  temporaryRoots.push(temporaryRoot);
  const packagePath = join(temporaryRoot, "启动即停止.staticcomic");
  const runner = new BlockingScriptAnalysisRunner();
  const engine = createProductionEngine({ agentRunner: runner });
  await engine.execute({
    type: "project.create",
    commandId: "command_create_start_cancel_race",
    input: {
      packagePath,
      title: "启动即停止",
      primaryAspectRatio: "9:16",
    },
  });
  const created = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_start_cancel_race",
    input: {
      sourcePath: join(
        process.cwd(),
        "tests/fixtures/fanren-script-sample.txt",
      ),
      expectedProjectRevision: created.revision,
    },
  });
  const source = (await engine.inspect({ type: "project.sources" })).sources[0]!;
  const beforeRun = await engine.inspect({ type: "project.snapshot" });
  const events = engine.events({
    projectId: beforeRun.project.id,
    afterCursor: beforeRun.eventCursor,
  })[Symbol.asyncIterator]();

  try {
    const run = engine.execute({
      type: "production.run",
      commandId: "command_start_then_immediately_cancel",
      input: {
        target: { kind: "script_analysis", sourceId: source.id },
        expectedSourceSha256: source.sha256,
      },
    });
    const runOutcome = run.catch((error: unknown) => error);
    const started = await events.next();
    expect(started).toMatchObject({
      done: false,
      value: {
        type: "script.analysis.started",
        sourceId: source.id,
        runId: expect.stringMatching(/^agent_run_/u),
      },
    });
    const runId = started.value!.runId!;

    await expect(
      engine.execute({
        type: "production.cancel",
        commandId: "command_cancel_at_started_event",
        input: {
          target: { kind: "script_analysis", sourceId: source.id },
          expectedRunId: runId,
        },
      }),
    ).resolves.toMatchObject({ status: "accepted" });
    await expect(runOutcome).resolves.toMatchObject({
      code: "agent.batch_cancelled",
    });
    expect(runner.startedRunIds).toEqual([runId]);
    expect(runner.cancelledRunIds).toEqual([runId]);
  } finally {
    runner.forceCancel();
    await events.return?.();
    await engine
      .execute({
        type: "project.close",
        commandId: "command_close_start_cancel_race",
      })
      .catch(() => undefined);
  }
});

test("a failed started-event flush cancels the already registered Agent run", async () => {
  const temporaryRoot = await mkdtemp(
    join(tmpdir(), "static-comic-start-flush-failure-"),
  );
  temporaryRoots.push(temporaryRoot);
  const packagePath = join(temporaryRoot, "启动事件写入失败.staticcomic");
  const runner = new BlockingScriptAnalysisRunner();
  const engine = createProductionEngine({
    agentRunner: runner,
    productionEventStore: new StartedFlushFailureEventStore(),
  });
  await engine.execute({
    type: "project.create",
    commandId: "command_create_start_flush_failure",
    input: {
      packagePath,
      title: "启动事件写入失败",
      primaryAspectRatio: "9:16",
    },
  });
  const created = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_start_flush_failure",
    input: {
      sourcePath: join(
        process.cwd(),
        "tests/fixtures/fanren-script-sample.txt",
      ),
      expectedProjectRevision: created.revision,
    },
  });
  const source = (await engine.inspect({ type: "project.sources" })).sources[0]!;

  try {
    const runOutcome = engine
      .execute({
        type: "production.run",
        commandId: "command_run_with_start_flush_failure",
        input: {
          target: { kind: "script_analysis", sourceId: source.id },
          expectedSourceSha256: source.sha256,
        },
      })
      .catch((error: unknown) => error);
    const runId = await runner.waitUntilStarted();

    await expect(runOutcome).resolves.toMatchObject({
      code: "script.analysis_failed",
    });
    expect(runner.cancelledRunIds).toEqual([runId]);
  } finally {
    runner.forceCancel();
    await engine
      .execute({
        type: "project.close",
        commandId: "command_close_start_flush_failure",
      })
      .catch(() => undefined);
  }
});

test("a late cancel for an old Run cannot terminate its explicit retry", async () => {
  const temporaryRoot = await mkdtemp(
    join(tmpdir(), "static-comic-late-cancel-"),
  );
  temporaryRoots.push(temporaryRoot);
  const packagePath = join(temporaryRoot, "迟到取消.staticcomic");
  const runner = new BlockingScriptAnalysisRunner();
  const engine = createProductionEngine({ agentRunner: runner });
  await engine.execute({
    type: "project.create",
    commandId: "command_create_late_cancel_fixture",
    input: {
      packagePath,
      title: "迟到取消",
      primaryAspectRatio: "9:16",
    },
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_late_cancel_fixture",
    input: {
      sourcePath: join(
        process.cwd(),
        "tests/fixtures/fanren-script-sample.txt",
      ),
      expectedProjectRevision: project.revision,
    },
  });
  const source = (await engine.inspect({ type: "project.sources" })).sources[0]!;

  const firstRun = engine.execute({
    type: "production.run",
    commandId: "command_start_first_late_cancel_run",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  const firstRunOutcome = firstRun.catch((error: unknown) => error);
  const firstRunId = await runner.waitUntilStarted(0);
  await expect(
    engine.execute({
      type: "production.cancel",
      commandId: "command_cancel_first_late_cancel_run",
      input: {
        target: { kind: "script_analysis", sourceId: source.id },
        expectedRunId: firstRunId,
      },
    }),
  ).resolves.toMatchObject({ status: "accepted" });
  await expect(firstRunOutcome).resolves.toMatchObject({
    code: "agent.batch_cancelled",
  });

  const retryRun = engine.execute({
    type: "production.run",
    commandId: "command_start_retry_after_cancel",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
      intent: { kind: "retry", expectedRunId: firstRunId },
    },
  });
  const retryRunOutcome = retryRun.catch((error: unknown) => error);
  const retryRunId = await runner.waitUntilStarted(1);
  expect(retryRunId).not.toBe(firstRunId);

  await expect(
    engine.execute({
      type: "production.cancel",
      commandId: "command_late_cancel_old_run",
      input: {
        target: { kind: "script_analysis", sourceId: source.id },
        expectedRunId: firstRunId,
      },
    }),
  ).rejects.toMatchObject({ code: "script.analysis_not_running" });
  expect(runner.cancelledRunIds).toEqual([firstRunId]);

  await engine.execute({
    type: "production.cancel",
    commandId: "command_cancel_retry_cleanup",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedRunId: retryRunId,
    },
  });
  await expect(retryRunOutcome).resolves.toMatchObject({
    code: "agent.batch_cancelled",
  });
  expect(runner.cancelledRunIds).toEqual([firstRunId, retryRunId]);
  await engine.execute({
    type: "project.close",
    commandId: "command_close_late_cancel_fixture",
  });
});

class FixtureParentPort implements ProductionUtilityParentPort {
  readonly posted: ProductionUtilityMessage[] = [];
  readonly #listeners = new Set<(event: { data: unknown }) => void>();

  postMessage(message: ProductionUtilityMessage): void {
    this.posted.push(message);
  }

  on(
    event: "message",
    listener: (event: { data: unknown }) => void,
  ): unknown {
    expect(event).toBe("message");
    this.#listeners.add(listener);
    return this;
  }

  receive(data: unknown): void {
    for (const listener of this.#listeners) {
      listener({ data });
    }
  }

  async waitForMessage(
    predicate: (message: ProductionUtilityMessage) => boolean,
    timeout = 2_000,
  ): Promise<ProductionUtilityMessage> {
    await vi.waitFor(
      () => {
        expect(this.posted.some(predicate)).toBe(true);
      },
      { timeout },
    );
    return this.posted.find(predicate)!;
  }
}

class BlockingScriptAnalysisRunner implements BatchAgentRunner {
  readonly cancelledRunIds: string[] = [];
  readonly startedRunIds: string[] = [];
  #activeRunId: string | null = null;
  #reject: ((error: unknown) => void) | null = null;

  async resolve(_request: BatchAgentResolveRequest) {
    return {
      kind: "codex" as const,
      installationId: "cli_installation_cancel_fixture",
      version: "1.0.0",
      model: "fixture-model",
      adapterVersion: "cancel-fixture/v1",
      executionFingerprint: "a".repeat(64),
    };
  }

  run(request: BatchAgentRunRequest): Promise<BatchAgentRunResult> {
    this.#activeRunId = request.runId;
    this.startedRunIds.push(request.runId);
    return new Promise<BatchAgentRunResult>((_resolve, reject) => {
      this.#reject = reject;
    });
  }

  async cancel(runId: string): Promise<boolean> {
    this.cancelledRunIds.push(runId);
    if (this.#activeRunId !== runId) {
      return false;
    }
    this.forceCancel();
    return true;
  }

  async waitUntilStarted(index = 0): Promise<string> {
    await vi.waitFor(() => {
      expect(this.startedRunIds.length).toBeGreaterThan(index);
    });
    return this.startedRunIds[index]!;
  }

  forceCancel(): void {
    const reject = this.#reject;
    this.#reject = null;
    this.#activeRunId = null;
    reject?.(
      new ProductionProblem(
        "agent.batch_cancelled",
        "The batch Agent run was cancelled.",
      ),
    );
  }
}

class StartedFlushFailureEventStore extends ProductionEventStore {
  #failNextFlush = false;

  override append(
    packagePath: string,
    pendingEvent: PendingProductionEvent,
  ): PersistedProductionEvent {
    const event = super.append(packagePath, pendingEvent);
    if (event.type === "script.analysis.started") {
      this.#failNextFlush = true;
    }
    return event;
  }

  override async flush(packagePath: string): Promise<void> {
    await super.flush(packagePath);
    if (this.#failNextFlush) {
      this.#failNextFlush = false;
      throw new ProductionEventStoreProblem("production_event.unavailable");
    }
  }
}

async function sendRequest(
  parentPort: FixtureParentPort,
  id: string,
  operation: "execute" | "inspect",
  payload: unknown,
): Promise<unknown> {
  parentPort.receive({
    kind: "request",
    protocolVersion: productionUtilityProtocolVersion,
    id,
    operation,
    payload,
  });
  const response = await parentPort.waitForMessage(
    (message) => message.kind === "response" && message.id === id,
  );
  if (response.kind !== "response" || !response.ok) {
    throw new Error(
      response.kind === "response" ? response.problem.code : "No response.",
    );
  }
  return response.value;
}

import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fork: vi.fn() }));

vi.mock("electron", () => ({ utilityProcess: { fork: mocks.fork } }));

import type {
  BatchAgentResolveRequest,
  BatchAgentRunRequest,
  BatchAgentRunner,
} from "../../src/agents/batch-agent-runner";
import { createProductionEngine } from "../../src/engine/create-production-engine";
import {
  ProductionProblem,
  type ProductionCommand,
  type ProductionQuery,
} from "../../src/engine/production-engine";
import type {
  NarrationAdapter,
  NarrationDownloadedArtifact,
  NarrationOperationOptions,
  NarrationSynthesisRequest,
  NarrationVoiceCatalogAdapter,
} from "../../src/narration/narration-adapter";
import { NarrationAdapterProblem } from "../../src/narration/narration-adapter";
import { RemoteNarrationAdapter } from "../../src/narration/remote-narration-adapter";
import { RemoteBatchAgentRunner } from "../../src/engine/remote-batch-agent-runner";
import { UtilityProductionEngine } from "../../src/engine/utility-production-engine";
import {
  productionUtilityProtocolVersion,
  type ProductionUtilityRequest,
  type ProductionUtilityResponse,
} from "../../src/engine/utility-transport";

class FakeUtilityProcess extends EventEmitter {
  readonly posted: unknown[] = [];
  killed = false;
  private openPackagePath: string | null = null;

  constructor(private failNextProjectResume = false) {
    super();
  }

  postMessage(message: unknown): void {
    this.posted.push(message);
    if (!isRecord(message) || message.kind !== "request") {
      return;
    }
    const id = typeof message.id === "string" ? message.id : "invalid";
    if (
      message.operation === "execute" &&
      isRecord(message.payload) &&
      (message.payload.type === "project.create" ||
        message.payload.type === "project.open") &&
      isRecord(message.payload.input) &&
      typeof message.payload.input.packagePath === "string"
    ) {
      const payload = message.payload;
      const input = payload.input as Record<string, unknown>;
      this.openPackagePath = input.packagePath as string;
      queueMicrotask(() =>
        this.emit("message", {
          kind: "response",
          protocolVersion: productionUtilityProtocolVersion,
          id,
          ok: true,
          value: {
            commandId: payload.commandId,
            status: "accepted",
          },
        }),
      );
      return;
    }
    if (
      message.operation === "inspect" &&
      isRecord(message.payload) &&
      message.payload.type === "project.runtime_identity" &&
      this.openPackagePath !== null
    ) {
      queueMicrotask(() =>
        this.emit("message", {
          kind: "response",
          protocolVersion: productionUtilityProtocolVersion,
          id,
          ok: true,
          value: fixtureProjectIdentity(this.openPackagePath!),
        }),
      );
      return;
    }
    if (
      message.operation === "execute" &&
      isRecord(message.payload) &&
      message.payload.type === "project.resume" &&
      this.openPackagePath !== null
    ) {
      const payload = message.payload;
      const fail = this.failNextProjectResume;
      this.failNextProjectResume = false;
      queueMicrotask(() =>
        this.emit("message", {
          kind: "response",
          protocolVersion: productionUtilityProtocolVersion,
          id,
          ...(fail
            ? {
                ok: false,
                problem: {
                  code: "engine.operation_failed",
                  message: "engine.operation_failed",
                  retryable: false,
                },
              }
            : {
                ok: true,
                value: {
                  commandId: payload.commandId,
                  status: "accepted",
                },
              }),
        }),
      );
      return;
    }
    if (
      message.operation === "execute" &&
      isRecord(message.payload) &&
      message.payload.type === "project.close"
    ) {
      const payload = message.payload;
      this.openPackagePath = null;
      queueMicrotask(() =>
        this.emit("message", {
          kind: "response",
          protocolVersion: productionUtilityProtocolVersion,
          id,
          ok: true,
          value: {
            commandId: payload.commandId,
            status: "accepted",
          },
        }),
      );
    }
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

beforeEach(() => mocks.fork.mockReset());

it("delegates all provider-neutral narration operations and sanitizes results before posting", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const adapter: NarrationAdapter & NarrationVoiceCatalogAdapter = {
    listVoices: vi.fn().mockResolvedValue([
      {
        id: "Chinese (Mandarin)_Gentleman",
        name: "Gentleman",
        gender: "male",
        origin: "system",
        secret: "must-not-cross",
      },
      {
        id: "my_clone_001",
        name: "my_clone_001",
        gender: null,
        origin: "cloned",
      },
    ]),
    preview: vi.fn().mockResolvedValue({
      ...fixtureArtifact([]),
      secret: "must-not-cross",
      providerUrl: "https://provider.invalid",
    }),
    submit: vi.fn().mockResolvedValue({
      taskId: "task_1",
      accessToken: "must-not-cross",
    }),
    query: vi.fn().mockResolvedValue({
      taskId: "task_1",
      status: "succeeded",
      fileId: "file_1",
      rawProviderResponse: "must-not-cross",
    }),
    download: vi.fn().mockResolvedValue({
      ...fixtureArtifact(),
      authorization: "must-not-cross",
    }),
  };
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    adapter,
  );
  await startAndAuthorize(engine, child);

  child.emit(
    "message",
    narrationRequest("voices_1", "list_voices", {}),
  );
  child.emit(
    "message",
    narrationRequest("preview_1", "preview", fixtureRequest()),
  );
  child.emit(
    "message",
    narrationRequest("submit_1", "submit", fixtureRequest()),
  );
  child.emit(
    "message",
    narrationRequest("query_1", "query", { taskId: "task_1" }),
  );
  child.emit(
    "message",
    narrationRequest("download_1", "download", { fileId: "file_1" }),
  );
  await vi.waitFor(() => expect(narrationResponses(child)).toHaveLength(5));

  expect(adapter.listVoices).toHaveBeenCalledWith({
    signal: expect.any(AbortSignal),
  });
  expect(adapter.preview).toHaveBeenCalledWith(fixtureRequest(), {
    signal: expect.any(AbortSignal),
  });
  expect(adapter.submit).toHaveBeenCalledWith(fixtureRequest(), {
    signal: expect.any(AbortSignal),
  });
  expect(adapter.query).toHaveBeenCalledWith("task_1", {
    signal: expect.any(AbortSignal),
  });
  expect(adapter.download).toHaveBeenCalledWith("file_1", {
    signal: expect.any(AbortSignal),
  });

  expect(narrationResponse(child, "voices_1")).toEqual({
    kind: "narration-adapter-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: "voices_1",
    ok: true,
    value: [
      {
        id: "Chinese (Mandarin)_Gentleman",
        name: "Gentleman",
        gender: "male",
        origin: "system",
      },
      {
        id: "my_clone_001",
        name: "my_clone_001",
        gender: null,
        origin: "cloned",
      },
    ],
  });
  expect(narrationResponse(child, "preview_1")).toEqual({
    kind: "narration-adapter-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: "preview_1",
    ok: true,
    value: fixtureArtifact([]),
  });
  expect(narrationResponse(child, "submit_1")).toMatchObject({
    ok: true,
    value: { taskId: "task_1" },
  });
  expect(narrationResponse(child, "query_1")).toMatchObject({
    ok: true,
    value: { taskId: "task_1", status: "succeeded", fileId: "file_1" },
  });
  expect(narrationResponse(child, "download_1")).toMatchObject({
    ok: true,
    value: fixtureArtifact(),
  });
  expect(JSON.stringify(narrationResponses(child))).not.toMatch(
    /must-not-cross|providerUrl|accessToken|authorization|rawProviderResponse/u,
  );

  await engine.shutdown();
});

it("forwards an adapter-declared local artifact resume compatibility through the Utility bridge", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const runner: BatchAgentRunner = {
    cancel: vi.fn().mockResolvedValue(false),
    resolve: vi.fn().mockResolvedValue({
      kind: "codex",
      installationId: "cli_installation_codex_narration_bridge_fixture",
      version: "1.0.0",
      model: "provider_default",
      adapterVersion: "staticcomic-batch/v8",
      executionFingerprint: "8".repeat(64),
      legacyArtifactResume: {
        priorAdapterVersions: ["staticcomic-batch/v7"],
      },
    }),
    run: vi.fn(),
  };
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    runner,
  );
  await startAndAuthorize(engine, child);

  const packagePath = "/tmp/narration.staticcomic";
  child.emit("message", {
    kind: "batch-agent-request",
    protocolVersion: productionUtilityProtocolVersion,
    id: "resolve_legacy_resume_1",
    operation: "resolve",
    payload: {
      profileId: "agent_profile_script_editor",
      projectPath: packagePath,
      expectedProjectIdentity: fixtureProjectIdentity(packagePath),
    },
  });

  await vi.waitFor(() =>
    expect(batchAgentResponse(child, "resolve_legacy_resume_1")).toEqual({
      kind: "batch-agent-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: "resolve_legacy_resume_1",
      ok: true,
      value: {
        kind: "codex",
        installationId: "cli_installation_codex_narration_bridge_fixture",
        version: "1.0.0",
        model: "provider_default",
        adapterVersion: "staticcomic-batch/v8",
        executionFingerprint: "8".repeat(64),
        legacyArtifactResume: {
          priorAdapterVersions: ["staticcomic-batch/v7"],
        },
      },
    }),
  );

  await engine.shutdown();
});

it("rolls back the opened Project when the authorized second recovery phase fails", async () => {
  const child = new FakeUtilityProcess(true);
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;
  const firstOpen = {
    type: "project.open" as const,
    commandId: "command_open_then_fail_deferred_recovery",
    input: { packagePath: "/tmp/rollback-narration.staticcomic" },
  };

  await expect(engine.execute(firstOpen)).rejects.toMatchObject({
    code: "engine.operation_failed",
  });
  expect(child.posted).toContainEqual(
    expect.objectContaining({
      kind: "request",
      operation: "execute",
      payload: expect.objectContaining({ type: "project.close" }),
    }),
  );

  await expect(
    engine.execute({
      ...firstOpen,
      commandId: "command_open_after_deferred_recovery_rollback",
    }),
  ).resolves.toMatchObject({
    commandId: "command_open_after_deferred_recovery_rollback",
    status: "accepted",
  });
  await engine.shutdown();
});

it("preserves a local narration-service configuration problem when Main responds to Utility", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const adapter: NarrationAdapter = {
    preview: vi.fn(),
    submit: vi
      .fn()
      .mockRejectedValue(
        new NarrationAdapterProblem(
          "narration.configuration_unavailable",
          false,
        ),
      ),
    query: vi.fn(),
    download: vi.fn(),
  };
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    adapter,
  );
  await startAndAuthorize(engine, child);

  child.emit(
    "message",
    narrationRequest(
      "submit_configuration_failure",
      "submit",
      fixtureRequest(),
    ),
  );
  await vi.waitFor(() =>
    expect(narrationResponse(child, "submit_configuration_failure")).toEqual({
      kind: "narration-adapter-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: "submit_configuration_failure",
      ok: false,
      problem: {
        code: "narration.configuration_unavailable",
        message: "narration.configuration_unavailable",
        retryable: false,
      },
    }),
  );

  await engine.shutdown();
});

it("moves a formal narration artifact across the Main to Utility boundary as a releasable verified staging file", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-staging-"),
  );
  const stagingPath = join(rootPath, "narration.audio.mp3");
  const audioBytes = Uint8Array.from([0x49, 0x44, 0x33, 0x04]);
  await writeFile(stagingPath, audioBytes, { mode: 0o600 });
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const releaseStagedArtifact = vi.fn(async () => undefined);
  const adapter = {
    preview: vi.fn(),
    submit: vi.fn(),
    query: vi.fn(),
    download: vi.fn(() => {
      throw new Error("formal downloads must use the staging seam");
    }),
    downloadStaged: vi.fn().mockResolvedValue({
      audioFile: {
        token: "narration_staging_fixture",
        path: stagingPath,
        sha256: createHash("sha256").update(audioBytes).digest("hex"),
        byteLength: audioBytes.byteLength,
      },
      mediaType: "audio/mpeg",
      durationMilliseconds: 1_000,
      sampleRateHz: 32_000,
      channels: 1,
      sentenceTimings: [
        {
          id: "sentence_1",
          text: "正文。",
          startMilliseconds: 0,
          endMilliseconds: 1_000,
        },
      ],
    }),
    releaseStagedArtifact,
  } as unknown as NarrationAdapter;
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    adapter,
  );

  try {
    await startAndAuthorize(engine, child);
    child.emit(
      "message",
      narrationRequest("download_staged_1", "download", { fileId: "file_1" }),
    );
    await vi.waitFor(() =>
      expect(narrationResponse(child, "download_staged_1")).toBeDefined(),
    );

    expect(
      (adapter as never as { downloadStaged: ReturnType<typeof vi.fn> })
        .downloadStaged,
    ).toHaveBeenCalledWith("file_1", { signal: expect.any(AbortSignal) });
    expect(
      (adapter as never as { download: ReturnType<typeof vi.fn> }).download,
    ).not.toHaveBeenCalled();
    const response = narrationResponse(child, "download_staged_1");
    expect(response).toMatchObject({
      ok: true,
      value: {
        audioFile: {
          token: "narration_staging_fixture",
          path: stagingPath,
          byteLength: audioBytes.byteLength,
        },
        mediaType: "audio/mpeg",
      },
    });
    expect(JSON.stringify(response)).not.toContain("audioBytes");
    child.emit("message", {
      kind: "narration-staged-artifact-release",
      protocolVersion: productionUtilityProtocolVersion,
      token: "narration_staging_fixture",
    });
    await vi.waitFor(() =>
      expect(releaseStagedArtifact).toHaveBeenCalledWith(
        "narration_staging_fixture",
      ),
    );
  } finally {
    await engine.shutdown();
    await rm(rootPath, { recursive: true, force: true });
  }
});

it("releases a staged result that completes after Utility cancellation", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  let completeDownload!: (value: unknown) => void;
  const releaseStagedArtifact = vi.fn(async () => undefined);
  const adapter = {
    preview: vi.fn(),
    submit: vi.fn(),
    query: vi.fn(),
    download: vi.fn(),
    downloadStaged: vi.fn(
      () =>
        new Promise((resolve) => {
          completeDownload = resolve;
        }),
    ),
    releaseStagedArtifact,
  } as unknown as NarrationAdapter;
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    adapter,
  );

  await startAndAuthorize(engine, child);
  child.emit(
    "message",
    narrationRequest("download_cancelled_late", "download", {
      fileId: "file_1",
    }),
  );
  await vi.waitFor(() =>
    expect(
      (adapter as never as { downloadStaged: ReturnType<typeof vi.fn> })
        .downloadStaged,
    ).toHaveBeenCalled(),
  );
  child.emit("message", {
    kind: "narration-adapter-cancel",
    protocolVersion: productionUtilityProtocolVersion,
    id: "download_cancelled_late",
  });
  completeDownload({
    audioFile: {
      token: "narration_staging_cancelled_late",
      path: "/private/tmp/narration.audio.mp3",
      sha256: "a".repeat(64),
      byteLength: 4,
    },
    mediaType: "audio/mpeg",
    durationMilliseconds: 1_000,
    sampleRateHz: 32_000,
    channels: 1,
    sentenceTimings: [
      {
        id: "sentence_1",
        text: "正文。",
        startMilliseconds: 0,
        endMilliseconds: 1_000,
      },
    ],
  });

  await vi.waitFor(() =>
    expect(releaseStagedArtifact).toHaveBeenCalledWith(
      "narration_staging_cancelled_late",
    ),
  );
  expect(narrationResponse(child, "download_cancelled_late")).toBeUndefined();
  await engine.shutdown();
});

it("expires an unacknowledged staging lease in Main", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const releaseStagedArtifact = vi.fn(async () => undefined);
  const adapter = {
    preview: vi.fn(),
    submit: vi.fn(),
    query: vi.fn(),
    download: vi.fn(),
    downloadStaged: vi.fn().mockResolvedValue({
      audioFile: {
        token: "narration_staging_expiring",
        path: "/private/tmp/narration.audio.mp3",
        sha256: "a".repeat(64),
        byteLength: 4,
      },
      mediaType: "audio/mpeg",
      durationMilliseconds: 1_000,
      sampleRateHz: 32_000,
      channels: 1,
      sentenceTimings: [
        {
          id: "sentence_1",
          text: "正文。",
          startMilliseconds: 0,
          endMilliseconds: 1_000,
        },
      ],
    }),
    releaseStagedArtifact,
  } as unknown as NarrationAdapter;
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    adapter,
  );

  await startAndAuthorize(engine, child);
  vi.useFakeTimers();
  try {
    child.emit(
      "message",
      narrationRequest("download_expiring", "download", { fileId: "file_1" }),
    );
    await vi.waitFor(() =>
      expect(narrationResponse(child, "download_expiring")).toBeDefined(),
    );
    await vi.advanceTimersByTimeAsync(10 * 60 * 1_000);
    expect(releaseStagedArtifact).toHaveBeenCalledWith(
      "narration_staging_expiring",
    );
  } finally {
    vi.useRealTimers();
    await engine.shutdown();
  }
});

it("rejects secret-bearing malformed utility payloads before invoking the narration adapter", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const adapter: NarrationAdapter = {
    preview: vi.fn(),
    submit: vi.fn(),
    query: vi.fn(),
    download: vi.fn(),
  };
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    adapter,
  );
  await startAndAuthorize(engine, child);

  child.emit(
    "message",
    narrationRequest("invalid_1", "submit", {
      ...fixtureRequest(),
      apiKey: "must-not-cross",
    }),
  );
  child.emit(
    "message",
    narrationRequest("invalid_2", "query", {
      taskId: "task_1",
      baseUrl: "https://provider.invalid",
    }),
  );
  await tick();

  expect(adapter.submit).not.toHaveBeenCalled();
  expect(adapter.query).not.toHaveBeenCalled();
  expect(narrationResponses(child)).toHaveLength(0);
  await engine.shutdown();
});

it("propagates utility cancellation and drains Main-owned narration work on shutdown", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  let querySignal: AbortSignal | undefined;
  let finishQuery:
    ((value: { taskId: string; status: "processing" }) => void) | undefined;
  const adapter: NarrationAdapter = {
    preview: vi.fn(),
    submit: vi.fn(),
    query: vi.fn(
      async (taskId: string, options: NarrationOperationOptions = {}) => {
        querySignal = options.signal;
        return new Promise<{ taskId: string; status: "processing" }>(
          (resolve) => {
            finishQuery = resolve;
          },
        );
      },
    ),
    download: vi.fn(),
  };
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    undefined,
    adapter,
  );
  await startAndAuthorize(engine, child);

  child.emit(
    "message",
    narrationRequest("query_cancel_1", "query", { taskId: "task_1" }),
  );
  await vi.waitFor(() => expect(adapter.query).toHaveBeenCalledTimes(1));
  child.emit("message", {
    kind: "narration-adapter-cancel",
    protocolVersion: productionUtilityProtocolVersion,
    id: "query_cancel_1",
  });
  expect(querySignal?.aborted).toBe(true);
  finishQuery?.({ taskId: "task_1", status: "processing" });
  await tick();
  expect(narrationResponse(child, "query_cancel_1")).toBeUndefined();

  child.emit(
    "message",
    narrationRequest("query_shutdown_1", "query", { taskId: "task_2" }),
  );
  await vi.waitFor(() => expect(adapter.query).toHaveBeenCalledTimes(2));
  const shutdownSignal = (adapter.query as ReturnType<typeof vi.fn>).mock
    .calls[1]?.[1]?.signal as AbortSignal | undefined;
  await engine.shutdown();

  expect(shutdownSignal?.aborted).toBe(true);
  expect(child.posted).toContainEqual({
    kind: "narration-adapter-close",
    protocolVersion: productionUtilityProtocolVersion,
  });
});

it("authorizes the first resumed narration query only after the initial Project identity handshake", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-utility-narration-"),
  );
  const packagePath = join(rootPath, "恢复旁白.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");

  const setupAdapter = new BlockingQueryNarrationAdapter();
  const setupEngine = createProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: setupAdapter,
    narrationPollIntervalMs: 1,
  });
  let engine: UtilityProductionEngine | null = null;
  try {
    const source = await createAnalyzedSource(
      setupEngine,
      packagePath,
      sourcePath,
    );
    await setupEngine.execute({
      type: "narration.generate",
      commandId: "command_generate_before_utility_restart",
      input: {
        sourceId: source.id,
        expectedSourceSha256: source.sha256,
        voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" },
        preferredCharactersPerMinute: 320,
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
        setupEngine.inspect({
          type: "source.narration",
          input: { sourceId: source.id },
        }),
      ).resolves.toMatchObject({ status: "processing" });
    });
    await setupEngine.execute({
      type: "project.close",
      commandId: "command_suspend_before_utility_restart",
    });

    const resumedAdapter = new BlockingQueryNarrationAdapter();
    const child = new InProcessNarrationUtility(resumedAdapter);
    mocks.fork.mockReturnValue(child);
    engine = new UtilityProductionEngine(
      "/app/production-utility.js",
      new FixtureScriptAnalysisRunner(),
      resumedAdapter,
    );
    const starting = engine.start();
    child.emit("message", {
      kind: "ready",
      protocolVersion: productionUtilityProtocolVersion,
    });
    await starting;

    await engine.execute({
      type: "project.open",
      commandId: "command_open_with_persisted_narration",
      input: { packagePath },
    });

    await vi.waitFor(() => {
      expect(resumedAdapter.queries).toEqual(["task_persisted_polling"]);
    });
    await expect(
      engine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ status: "processing", problem: null });
  } finally {
    await engine?.shutdown();
    await setupEngine
      .execute({
        type: "project.close",
        commandId: "command_cleanup_setup_engine",
      })
      .catch(() => undefined);
    await rm(rootPath, { recursive: true, force: true });
  }
});

it("waits for an explicit local Script Analysis recovery before continuing its persisted narration task", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-utility-legacy-resume-"),
  );
  const packagePath = join(rootPath, "旧分析恢复.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");

  const v7Runner = new FixtureScriptAnalysisRunner({
    model: "provider_default",
    adapterVersion: "staticcomic-batch/v7",
    executionFingerprint: "7".repeat(64),
  });
  const setupAdapter = new BlockingQueryNarrationAdapter();
  const setupEngine = createProductionEngine({
    agentRunner: v7Runner,
    narrationAdapter: setupAdapter,
    narrationPollIntervalMs: 1,
  });
  let engine: UtilityProductionEngine | null = null;
  try {
    const source = await createAnalyzedSource(
      setupEngine,
      packagePath,
      sourcePath,
    );
    const legacyRunId = v7Runner.runRequests[0]?.runId;
    expect(legacyRunId).toMatch(/^agent_run_/u);

    await setupEngine.execute({
      type: "narration.generate",
      commandId: "command_generate_before_legacy_resume",
      input: {
        sourceId: source.id,
        expectedSourceSha256: source.sha256,
        voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" },
        preferredCharactersPerMinute: 320,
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
        setupEngine.inspect({
          type: "source.narration",
          input: { sourceId: source.id },
        }),
      ).resolves.toMatchObject({ status: "processing" });
    });
    await setupEngine.execute({
      type: "project.close",
      commandId: "command_close_before_legacy_resume",
    });

    const v8Runner = new FixtureScriptAnalysisRunner({
      model: "provider_default",
      adapterVersion: "staticcomic-batch/v8",
      executionFingerprint: "8".repeat(64),
      legacyArtifactResume: {
        priorAdapterVersions: ["staticcomic-batch/v7"],
      },
    });
    const resumedAdapter = new CompletedResumableNarrationAdapter();
    const child = new InProcessNarrationUtility(resumedAdapter);
    mocks.fork.mockReturnValue(child);
    engine = new UtilityProductionEngine(
      "/app/production-utility.js",
      v8Runner,
      resumedAdapter,
    );
    const starting = engine.start();
    child.emit("message", {
      kind: "ready",
      protocolVersion: productionUtilityProtocolVersion,
    });
    await starting;

    await engine.execute({
      type: "project.open",
      commandId: "command_open_with_legacy_analysis",
      input: { packagePath },
    });

    await expect(
      engine.inspect({
        type: "source.analysis",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({
      status: "stale",
      agentRunAction: { kind: "resume", runId: legacyRunId },
    });
    expect(resumedAdapter.queries).toEqual([]);
    expect(resumedAdapter.downloads).toEqual([]);
    expect(resumedAdapter.submissions).toBe(0);
    expect(v8Runner.runRequests).toEqual([]);

    await engine.execute({
      type: "production.run",
      commandId: "command_explicit_legacy_analysis_resume",
      input: {
        target: { kind: "script_analysis", sourceId: source.id },
        expectedSourceSha256: source.sha256,
        intent: { kind: "resume", expectedRunId: legacyRunId! },
      },
    });
    await vi.waitFor(async () => {
      await expect(
        engine!.inspect({
          type: "source.narration",
          input: { sourceId: source.id },
        }),
      ).resolves.toMatchObject({ status: "ready_to_lock", problem: null });
    });
    expect(resumedAdapter.queries).toEqual(["task_persisted_polling"]);
    expect(resumedAdapter.downloads).toEqual(["file_persisted_polling"]);
    expect(resumedAdapter.submissions).toBe(0);
    expect(v8Runner.runRequests).toEqual([]);
  } finally {
    await engine?.shutdown();
    await setupEngine
      .execute({
        type: "project.close",
        commandId: "command_cleanup_legacy_resume_setup",
      })
      .catch(() => undefined);
    await rm(rootPath, { recursive: true, force: true });
  }
});

it("keeps the Utility responsive while a tracked preview is blocked and aborts it on Project close", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-utility-preview-"),
  );
  const packagePath = join(rootPath, "试听中止.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"海".repeat(1_200)}。`, "utf8");

  const setupEngine = createProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
  });
  let engine: UtilityProductionEngine | null = null;
  const previewAdapter = new BlockingPreviewNarrationAdapter();
  try {
    const source = await createAnalyzedSource(
      setupEngine,
      packagePath,
      sourcePath,
    );
    await setupEngine.execute({
      type: "project.close",
      commandId: "command_close_before_preview_bridge",
    });

    const child = new InProcessNarrationUtility(previewAdapter);
    mocks.fork.mockReturnValue(child);
    engine = new UtilityProductionEngine(
      "/app/production-utility.js",
      new FixtureScriptAnalysisRunner(),
      previewAdapter,
    );
    const starting = engine.start();
    child.emit("message", {
      kind: "ready",
      protocolVersion: productionUtilityProtocolVersion,
    });
    await starting;
    await engine.execute({
      type: "project.open",
      commandId: "command_open_for_blocking_preview",
      input: { packagePath },
    });

    let commandSettled = false;
    const previewCommand = engine
      .execute({
        type: "narration.preview",
        commandId: "command_start_blocking_preview",
        input: {
          sourceId: source.id,
          expectedSourceSha256: source.sha256,
          voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" },
          preferredCharactersPerMinute: 320,
          pausesSeconds: {
            intraSentence: 0.1,
            interSentence: 0.1,
            paragraph: 0.1,
          },
        },
      })
      .then(() => {
        commandSettled = true;
      });
    await vi.waitFor(() =>
      expect(previewAdapter.previewSignals).toHaveLength(1),
    );
    await tick();
    const settledWhileProviderBlocked = commandSettled;
    if (!settledWhileProviderBlocked) {
      previewAdapter.completePreview();
      await previewCommand;
    }
    expect(settledWhileProviderBlocked).toBe(true);

    await expect(
      engine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ preview: { status: "generating" } });

    await engine.execute({
      type: "project.close",
      commandId: "command_close_during_blocking_preview",
    });
    expect(previewAdapter.previewSignals[0]?.aborted).toBe(true);
  } finally {
    previewAdapter.completePreview();
    await engine?.shutdown();
    await setupEngine
      .execute({
        type: "project.close",
        commandId: "command_cleanup_preview_setup_engine",
      })
      .catch(() => undefined);
    await rm(rootPath, { recursive: true, force: true });
  }
});

function narrationRequest(
  id: string,
  operation: string,
  payload: unknown,
): Record<string, unknown> {
  return {
    kind: "narration-adapter-request",
    protocolVersion: productionUtilityProtocolVersion,
    id,
    operation,
    payload,
  };
}

function narrationResponses(
  child: FakeUtilityProcess,
): Array<Record<string, unknown>> {
  return child.posted.filter(
    (message): message is Record<string, unknown> =>
      isRecord(message) && message.kind === "narration-adapter-response",
  );
}

function narrationResponse(
  child: FakeUtilityProcess,
  id: string,
): Record<string, unknown> | undefined {
  return narrationResponses(child).find((message) => message.id === id);
}

function batchAgentResponse(
  child: FakeUtilityProcess,
  id: string,
): Record<string, unknown> | undefined {
  return child.posted.find(
    (message): message is Record<string, unknown> =>
      isRecord(message) &&
      message.kind === "batch-agent-response" &&
      message.id === id,
  );
}

async function startAndAuthorize(
  engine: UtilityProductionEngine,
  child: FakeUtilityProcess,
): Promise<void> {
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;
  await engine.execute({
    type: "project.open",
    commandId: "command_open_narration_bridge",
    input: { packagePath: "/tmp/narration.staticcomic" },
  });
}

function fixtureProjectIdentity(packagePath: string) {
  return {
    schemaVersion: 2,
    projectId: "project_narration_bridge",
    packagePath,
    device: "1",
    inode: "1",
  };
}

function fixtureRequest(): NarrationSynthesisRequest {
  return {
    text: "正文。",
    model: "speech-2.8-hd",
    voiceId: "audiobook_male_1",
    language: "zh-CN",
    charactersPerMinute: 300,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    pronunciationDictionary: [{ term: "韩立", pronunciation: "han2 li4" }],
    audio: {
      format: "mp3",
      sampleRateHz: 32_000,
      bitrateBitsPerSecond: 128_000,
      channels: 1,
    },
  };
}

function fixtureArtifact(
  sentenceTimings = [
    {
      id: "sentence_1",
      text: "正文。",
      startMilliseconds: 0,
      endMilliseconds: 1_000,
    },
  ],
): NarrationDownloadedArtifact {
  return {
    audioBytes: Uint8Array.from([1, 2, 3]),
    mediaType: "audio/mpeg",
    durationMilliseconds: 1_000,
    sampleRateHz: 32_000,
    channels: 1,
    sentenceTimings,
  };
}

class InProcessNarrationUtility extends EventEmitter {
  readonly posted: unknown[] = [];
  killed = false;
  private operationQueue = Promise.resolve();
  private readonly remoteAdapter: RemoteNarrationAdapter;
  private readonly remoteBatchAgentRunner: RemoteBatchAgentRunner;
  private readonly engine: ReturnType<typeof createProductionEngine>;

  constructor(_mainOwnedAdapter: NarrationAdapter) {
    super();
    this.remoteBatchAgentRunner = new RemoteBatchAgentRunner((message) => {
      queueMicrotask(() => this.emit("message", message));
    });
    this.remoteAdapter = new RemoteNarrationAdapter((message) => {
      queueMicrotask(() => this.emit("message", message));
    });
    this.engine = createProductionEngine({
      agentRunner: this.remoteBatchAgentRunner,
      deferPostOpenRecovery: true,
      narrationAdapter: this.remoteAdapter,
      narrationPollIntervalMs: 1,
    });
  }

  postMessage(message: unknown): void {
    this.posted.push(message);
    if (!isRecord(message)) {
      return;
    }
    if (message.kind === "narration-adapter-response") {
      this.remoteAdapter.receive(message);
      return;
    }
    if (message.kind === "batch-agent-response") {
      this.remoteBatchAgentRunner.receive(message);
      return;
    }
    if (message.kind === "narration-adapter-close") {
      this.remoteAdapter.close();
      return;
    }
    if (message.kind === "batch-agent-close") {
      this.remoteBatchAgentRunner.close();
      return;
    }
    if (message.kind !== "request") {
      return;
    }
    const request = message as unknown as ProductionUtilityRequest;
    const response = this.operationQueue.then(() =>
      this.handleRequest(request),
    );
    this.operationQueue = response.then(
      () => undefined,
      () => undefined,
    );
    void response.then((value) => this.emit("message", value));
  }

  kill(): boolean {
    this.killed = true;
    this.remoteBatchAgentRunner.close();
    this.remoteAdapter.close();
    return true;
  }

  private async handleRequest(
    request: ProductionUtilityRequest,
  ): Promise<ProductionUtilityResponse> {
    try {
      const value =
        request.operation === "execute"
          ? await this.engine.execute(request.payload as ProductionCommand)
          : await this.engine.inspect(request.payload as ProductionQuery);
      return {
        kind: "response",
        protocolVersion: productionUtilityProtocolVersion,
        id: request.id,
        ok: true,
        value,
      };
    } catch (error) {
      return {
        kind: "response",
        protocolVersion: productionUtilityProtocolVersion,
        id: request.id,
        ok: false,
        problem: {
          code:
            error instanceof ProductionProblem
              ? error.code
              : "engine.operation_failed",
          message: error instanceof Error ? error.message : "Unknown failure.",
          retryable:
            error instanceof ProductionProblem && error.retryable === true,
        },
      };
    }
  }
}

class BlockingQueryNarrationAdapter implements NarrationAdapter {
  readonly queries: string[] = [];

  async preview(): Promise<NarrationDownloadedArtifact> {
    throw new Error("preview is not used by the restart fixture");
  }

  async submit(): Promise<{ taskId: string }> {
    return { taskId: "task_persisted_polling" };
  }

  async query(
    taskId: string,
    options: NarrationOperationOptions = {},
  ): Promise<never> {
    this.queries.push(taskId);
    return new Promise<never>((_resolve, reject) => {
      const abort = () => {
        options.signal?.removeEventListener("abort", abort);
        reject(
          new NarrationAdapterProblem("narration.request_cancelled", true),
        );
      };
      options.signal?.addEventListener("abort", abort, { once: true });
      if (options.signal?.aborted === true) {
        abort();
      }
    });
  }

  async download(): Promise<NarrationDownloadedArtifact> {
    throw new Error("download is not used by the polling restart fixture");
  }
}

class CompletedResumableNarrationAdapter implements NarrationAdapter {
  readonly queries: string[] = [];
  readonly downloads: string[] = [];
  submissions = 0;

  async preview(): Promise<NarrationDownloadedArtifact> {
    throw new Error("preview is not used by the legacy recovery fixture");
  }

  async submit(): Promise<never> {
    this.submissions += 1;
    throw new Error("a persisted narration task must not be submitted twice");
  }

  async query(taskId: string) {
    this.queries.push(taskId);
    return {
      taskId,
      status: "succeeded" as const,
      fileId: "file_persisted_polling",
    };
  }

  async download(fileId: string): Promise<NarrationDownloadedArtifact> {
    this.downloads.push(fileId);
    return fixtureArtifact();
  }
}

class BlockingPreviewNarrationAdapter implements NarrationAdapter {
  readonly previewSignals: AbortSignal[] = [];
  private finishPreview: (() => void) | null = null;

  async preview(
    _request: NarrationSynthesisRequest,
    options: NarrationOperationOptions = {},
  ): Promise<NarrationDownloadedArtifact> {
    const signal = options.signal;
    if (signal === undefined) {
      throw new Error("preview must receive a cancellation signal");
    }
    this.previewSignals.push(signal);
    return new Promise<NarrationDownloadedArtifact>((resolve, reject) => {
      const cleanup = () => {
        signal.removeEventListener("abort", abort);
        this.finishPreview = null;
      };
      const abort = () => {
        cleanup();
        reject(
          new NarrationAdapterProblem("narration.request_cancelled", true),
        );
      };
      this.finishPreview = () => {
        cleanup();
        resolve(fixtureArtifact([]));
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) {
        abort();
      }
    });
  }

  completePreview(): void {
    this.finishPreview?.();
  }

  async submit(): Promise<never> {
    throw new Error("submit is not used by the preview fixture");
  }

  async query(): Promise<never> {
    throw new Error("query is not used by the preview fixture");
  }

  async download(): Promise<never> {
    throw new Error("download is not used by the preview fixture");
  }
}

class FixtureScriptAnalysisRunner implements BatchAgentRunner {
  readonly runRequests: BatchAgentRunRequest[] = [];

  constructor(
    private readonly runtime: {
      model?: string;
      adapterVersion?: string;
      executionFingerprint?: string;
      legacyArtifactResume?: { priorAdapterVersions: readonly string[] };
    } = {},
  ) {}

  async cancel(_runId: string): Promise<boolean> {
    return false;
  }

  async resolve(_request: BatchAgentResolveRequest) {
    return {
      kind: "codex" as const,
      installationId: "cli_installation_codex_narration_bridge_fixture",
      version: "1.0.0",
      model: this.runtime.model ?? "gpt-fixture",
      adapterVersion:
        this.runtime.adapterVersion ?? "narration-bridge-fixture-v1",
      executionFingerprint: this.runtime.executionFingerprint ?? "7".repeat(64),
      ...(this.runtime.legacyArtifactResume === undefined
        ? {}
        : { legacyArtifactResume: this.runtime.legacyArtifactResume }),
      executablePath: "/fixture/codex",
    };
  }

  async run(request: BatchAgentRunRequest) {
    this.runRequests.push(request);
    const units = request.structure.sections.map((section, index) => ({
      id: `narration_unit_${index + 1}`,
      text: section.content,
      kind: "sentence" as const,
      sourceSpan: section.sourceSpan,
    }));
    return {
      structuredOutput: {
        schemaVersion: 2 as const,
        sourceId: request.source.id,
        sourceSha256: request.source.sha256,
        agentRunId: request.runId,
        sections: request.structure.sections,
        narrationText: request.structure.narrationText,
        narrationUnits: units,
        storyBeats: request.structure.sections.map((section, index) => ({
          id: `story_beat_${index + 1}`,
          summary: section.content.slice(0, 24),
          kind: "setup" as const,
          sourceSpan: section.sourceSpan,
          importance: 0.8,
        })),
        boundaryCandidates: [
          {
            id: "boundary_1",
            afterNarrationUnitId: units.at(-1)!.id,
            storyCompleteness: 0.8,
            reason: "样例结尾完整",
            endsWithHook: false,
          },
        ],
        protagonistCandidates: [],
      },
    };
  }
}

async function createAnalyzedSource(
  engine: ReturnType<typeof createProductionEngine>,
  packagePath: string,
  sourcePath: string,
) {
  await engine.execute({
    type: "project.create",
    commandId: "command_create_narration_bridge_project",
    input: {
      packagePath,
      title: "恢复旁白",
      primaryAspectRatio: "9:16",
    },
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_narration_bridge_source",
    input: { sourcePath, expectedProjectRevision: project.revision },
  });
  const source = (await engine.inspect({ type: "project.sources" }))
    .sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_narration_bridge_source",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  return source;
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

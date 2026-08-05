import { EventEmitter } from "node:events";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fork: vi.fn() }));

vi.mock("electron", () => ({ utilityProcess: { fork: mocks.fork } }));

import type {
  BatchAgentRunResult,
  BatchAgentRunner,
} from "../../src/agents/batch-agent-runner";
import type { ProductionCommand } from "../../src/engine/production-engine";
import { UtilityProductionEngine } from "../../src/engine/utility-production-engine";
import {
  isProductionCancelCommand,
  productionUtilityProtocolVersion,
} from "../../src/engine/utility-transport";
import { assertValidCharacterDesignCatalog } from "../../src/shared/character-design-contract";
import {
  assertValidStoryboardDocument,
  createStoryboardDocument,
} from "../../src/shared/storyboard-contract";

it("uses utility protocol v20 for cancellable production commands", () => {
  expect(productionUtilityProtocolVersion).toBe(20);
});

it("strictly validates the maximum Source ID at the production cancel boundary", () => {
  const command = {
    type: "production.cancel",
    commandId: "command_cancel_boundary",
    input: {
      target: {
        kind: "script_analysis",
        sourceId: `source_${"a".repeat(153)}`,
      },
      expectedRunId: "agent_run_boundary",
    },
  };

  expect(isProductionCancelCommand(command)).toBe(true);
  expect(
    isProductionCancelCommand({
      ...command,
      input: {
        ...command.input,
        target: {
          ...command.input.target,
          sourceId: `source_${"a".repeat(154)}`,
        },
      },
    }),
  ).toBe(false);
  expect(isProductionCancelCommand({ ...command, unexpected: true })).toBe(
    false,
  );
});

it("strictly validates Candidate Image cancellation at the concurrent utility boundary", () => {
  const command = {
    type: "production.cancel",
    commandId: "command_cancel_candidate_images",
    input: {
      target: {
        kind: "candidate_images",
        episodeId: "episode_fixture",
      },
    },
  };

  expect(isProductionCancelCommand(command)).toBe(true);
  expect(
    isProductionCancelCommand({
      ...command,
      input: {
        ...command.input,
        expectedRunId: "agent_run_must_not_cross_candidate_cancel",
      },
    }),
  ).toBe(false);
  expect(
    isProductionCancelCommand({
      ...command,
      input: {
        target: { ...command.input.target, episodeId: "../episode" },
      },
    }),
  ).toBe(false);
});

class FakeUtilityProcess extends EventEmitter {
  readonly posted: unknown[] = [];
  killed = false;
  killResult = true;
  pid: number | undefined;
  autoAcknowledgeShutdown = true;
  private openPackagePath: string | null = null;

  constructor(
    private readonly authoritativePackagePath?: string,
    private readonly identity?: {
      schemaVersion?: number;
      projectId: string;
      device: string;
      inode: string;
    },
    private readonly identityResponse?: unknown,
  ) {
    super();
  }

  postMessage(message: unknown): void {
    this.posted.push(message);
    if (
      this.autoAcknowledgeShutdown &&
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
      return;
    }
    if (
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "request" &&
      "id" in message &&
      typeof message.id === "string" &&
      "payload" in message &&
      typeof message.payload === "object" &&
      message.payload !== null &&
      "type" in message.payload &&
      (message.payload.type === "project.create" ||
        message.payload.type === "project.open" ||
        message.payload.type === "project.resume" ||
        message.payload.type === "project.close")
    ) {
      const requestId = message.id;
      const payload = message.payload;
      if (
        (payload.type === "project.create" ||
          payload.type === "project.open") &&
        "input" in payload &&
        typeof payload.input === "object" &&
        payload.input !== null &&
        "packagePath" in payload.input &&
        typeof payload.input.packagePath === "string"
      ) {
        this.openPackagePath =
          this.authoritativePackagePath ?? payload.input.packagePath;
      } else if (payload.type === "project.close") {
        this.openPackagePath = null;
      }
      queueMicrotask(() =>
        this.emit("message", {
          kind: "response",
          protocolVersion: productionUtilityProtocolVersion,
          id: requestId,
          ok: true,
          value: {
            commandId:
              "commandId" in payload && typeof payload.commandId === "string"
                ? payload.commandId
                : "command_fixture",
            status: "accepted",
          },
        }),
      );
      return;
    }
    if (
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "request" &&
      "id" in message &&
      typeof message.id === "string" &&
      "operation" in message &&
      message.operation === "inspect" &&
      "payload" in message &&
      typeof message.payload === "object" &&
      message.payload !== null &&
      "type" in message.payload &&
      message.payload.type === "project.snapshot" &&
      this.openPackagePath !== null
    ) {
      const requestId = message.id;
      queueMicrotask(() =>
        this.emit("message", {
          kind: "response",
          protocolVersion: productionUtilityProtocolVersion,
          id: requestId,
          ok: true,
          value: {
            revision: "a".repeat(64),
            eventCursor: 0,
            project: {
              id: "project_fixture",
              title: "Fixture",
              packagePath: this.openPackagePath,
              primaryAspectRatio: "9:16",
              createdAt: "2026-07-28T00:00:00.000Z",
              updatedAt: "2026-07-28T00:00:00.000Z",
              output: { width: 1440, height: 2560, fps: 30 },
            },
          },
        }),
      );
      return;
    }
    if (
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "request" &&
      "id" in message &&
      typeof message.id === "string" &&
      "operation" in message &&
      message.operation === "inspect" &&
      "payload" in message &&
      typeof message.payload === "object" &&
      message.payload !== null &&
      "type" in message.payload &&
      message.payload.type === "project.runtime_identity" &&
      this.openPackagePath !== null
    ) {
      const requestId = message.id;
      queueMicrotask(() =>
        this.emit("message", {
          kind: "response",
          protocolVersion: productionUtilityProtocolVersion,
          id: requestId,
          ok: true,
          value: this.identityResponse ?? {
            schemaVersion: this.identity?.schemaVersion ?? 2,
            projectId: this.identity?.projectId ?? "project_fixture",
            packagePath: this.openPackagePath,
            device: this.identity?.device ?? "1",
            inode: this.identity?.inode ?? "1",
          },
        }),
      );
    }
  }

  kill(): boolean {
    this.killed = true;
    return this.killResult;
  }
}

beforeEach(() => mocks.fork.mockReset());

it.each([
  {
    label: "an unexpected field",
    input: {
      target: { kind: "script_analysis", sourceId: "source_valid" },
      expectedRunId: "agent_run_valid",
      unexpected: true,
    },
  },
  {
    label: "a malformed Agent run ID",
    input: {
      target: { kind: "script_analysis", sourceId: "source_valid" },
      expectedRunId: "successor_run",
    },
  },
  {
    label: "a malformed Source ID",
    input: {
      target: { kind: "script_analysis", sourceId: "../source" },
      expectedRunId: "agent_run_valid",
    },
  },
])(
  "rejects production.cancel with $label before transport",
  async ({ input }) => {
    const engine = new UtilityProductionEngine("/app/production-utility.js");
    await expect(
      engine.execute({
        type: "production.cancel",
        commandId: "command_cancel_invalid",
        input,
      } as unknown as ProductionCommand),
    ).rejects.toMatchObject({
      code: "engine.request_invalid",
      retryable: false,
    });
    expect(mocks.fork).not.toHaveBeenCalled();
    await engine.shutdown();
  },
);

it.each([true, false])(
  "waits for Utility exit when kill returns %s",
  async (killResult) => {
    const child = new FakeUtilityProcess();
    child.autoAcknowledgeShutdown = false;
    child.killResult = killResult;
    child.pid = 42_001;
    mocks.fork.mockReturnValue(child);
    const engine = new UtilityProductionEngine("/app/production-utility.js");
    const starting = engine.start();
    child.emit("message", {
      kind: "ready",
      protocolVersion: productionUtilityProtocolVersion,
    });
    await starting;

    const shutdown = engine.shutdown();
    await vi.waitFor(() => {
      expect(child.posted).toContainEqual(
        expect.objectContaining({
          kind: "shutdown",
          protocolVersion: productionUtilityProtocolVersion,
          id: expect.any(String),
        }),
      );
    });
    expect(child.killed).toBe(false);
    const close = child.posted.find(
      (message): message is { kind: "shutdown"; id: string } =>
        typeof message === "object" &&
        message !== null &&
        "kind" in message &&
        message.kind === "shutdown" &&
        "id" in message &&
        typeof message.id === "string",
    );
    child.emit("message", {
      kind: "shutdown-complete",
      protocolVersion: productionUtilityProtocolVersion,
      id: close!.id,
    });

    let shutdownSettled = false;
    void shutdown.finally(() => {
      shutdownSettled = true;
    });
    await vi.waitFor(() => expect(child.killed).toBe(true));
    await Promise.resolve();
    expect(shutdownSettled).toBe(false);
    child.emit("exit", 0);
    await shutdown;
    expect(child.killed).toBe(true);
  },
);

it("preserves a utility operation problem's retryability", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;

  const execution = engine.execute({
    type: "production.run",
    commandId: "command_transport_non_retryable_problem",
    input: {
      target: { kind: "script_analysis", sourceId: "source_fixture" },
      expectedSourceSha256: "a".repeat(64),
    },
  });
  await vi.waitFor(() => {
    expect(
      child.posted.some(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          "kind" in message &&
          message.kind === "request" &&
          "operation" in message &&
          message.operation === "execute" &&
          "payload" in message &&
          typeof message.payload === "object" &&
          message.payload !== null &&
          "type" in message.payload &&
          message.payload.type === "production.run",
      ),
    ).toBe(true);
  });
  const request = child.posted.find(
    (message): message is { kind: "request"; id: string } =>
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "request" &&
      "id" in message &&
      typeof message.id === "string" &&
      "payload" in message &&
      typeof message.payload === "object" &&
      message.payload !== null &&
      "type" in message.payload &&
      message.payload.type === "production.run",
  );
  expect(request).toBeDefined();
  child.emit("message", {
    kind: "response",
    protocolVersion: productionUtilityProtocolVersion,
    id: request!.id,
    ok: false,
    problem: {
      code: "script_analysis.resource_limit",
      message: "validator details must stay internal",
      retryable: false,
    },
  });

  await expect(execution).rejects.toMatchObject({
    code: "script_analysis.resource_limit",
    retryable: false,
  });
  await engine.shutdown();
});

it("rejects a malformed Character Designs mutation receipt from the utility boundary", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;

  const execution = engine.execute({
    type: "characters.catalog.change",
    commandId: "command_malformed_character_receipt",
    input: {
      sourceId: "source_fixture",
      expectedProjectRevision: "a".repeat(64),
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "approved",
      },
    },
  });
  await vi.waitFor(() => expect(child.posted).toHaveLength(1));
  const request = child.posted[0] as { id: string };
  child.emit("message", {
    kind: "response",
    protocolVersion: productionUtilityProtocolVersion,
    id: request.id,
    ok: true,
    value: {
      commandId: "command_malformed_character_receipt",
      status: "accepted",
      characterDesignInvalidation: {
        promptIds: "prompt_must_not_be_a_string",
        imageJobIds: [],
        candidateSelectionIds: [],
        renderIds: [],
      },
    },
  });

  await expect(execution).rejects.toMatchObject({
    code: "engine.response_invalid",
  });
  await engine.shutdown();
});

it("rejects a Character Designs mutation receipt without invalidation impact", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;

  const execution = engine.execute({
    type: "characters.catalog.change",
    commandId: "command_missing_character_invalidation",
    input: {
      sourceId: "source_fixture",
      expectedProjectRevision: "a".repeat(64),
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "approved",
      },
    },
  });
  await vi.waitFor(() => expect(child.posted).toHaveLength(1));
  const request = child.posted[0] as { id: string };
  child.emit("message", {
    kind: "response",
    protocolVersion: productionUtilityProtocolVersion,
    id: request.id,
    ok: true,
    value: {
      commandId: "command_missing_character_invalidation",
      status: "accepted",
    },
  });

  await expect(execution).rejects.toMatchObject({
    code: "engine.response_invalid",
  });
  await engine.shutdown();
});

it("decodes a valid Character Designs invalidation receipt from the utility boundary", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;

  const execution = engine.execute({
    type: "characters.catalog.change",
    commandId: "command_valid_character_receipt",
    input: {
      sourceId: "source_fixture",
      expectedProjectRevision: "a".repeat(64),
      expectedCatalogRevision: 1,
      change: {
        type: "character_design.set",
        characterDesignId: "character_design_young",
        approvalStatus: "approved",
      },
    },
  });
  await vi.waitFor(() => expect(child.posted).toHaveLength(1));
  const request = child.posted[0] as { id: string };
  const impact = {
    promptIds: ["prompt_young"],
    imageJobIds: ["image_job_young"],
    candidateSelectionIds: ["selection_young"],
    renderIds: ["render_episode_01"],
  };
  child.emit("message", {
    kind: "response",
    protocolVersion: productionUtilityProtocolVersion,
    id: request.id,
    ok: true,
    value: {
      commandId: "command_valid_character_receipt",
      status: "accepted",
      characterDesignInvalidation: impact,
    },
  });

  await expect(execution).resolves.toEqual({
    commandId: "command_valid_character_receipt",
    status: "accepted",
    characterDesignInvalidation: impact,
  });
  await engine.shutdown();
});

it("rejects a malformed Character Designs query snapshot from the utility boundary", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;

  const inspection = engine.inspect({
    type: "source.character_designs",
    input: { sourceId: "source_fixture" },
  });
  await vi.waitFor(() => expect(child.posted).toHaveLength(1));
  const request = child.posted[0] as { id: string };
  child.emit("message", {
    kind: "response",
    protocolVersion: productionUtilityProtocolVersion,
    id: request.id,
    ok: true,
    value: {
      sourceId: "source_fixture",
      status: "ready",
      catalog: { revision: "not-an-integer" },
      problem: null,
    },
  });

  await expect(inspection).rejects.toMatchObject({
    code: "engine.response_invalid",
  });
  await engine.shutdown();
});

it.each([
  ["matching local Project authority", {}, undefined, true],
  [
    "a valid role-reference generation projection",
    {},
    [
      {
        characterDesignId: "character_design_young",
        model: "jimeng-5.0-lite",
        inputMatchesCurrent: true,
        status: "failed",
        prompt: "2D 中国仙侠风，白色背景，正面全身。",
        negativePrompt: "",
        attempts: 1,
        generatedReferenceCount: 0,
        interaction: null,
        recoveryStage: null,
        problem: {
          code: "character_reference.result_invalid",
          retryable: false,
        },
      },
    ],
    true,
  ],
  ["another Project", { projectId: "project_other" }, undefined, false],
  [
    "an incorrect source hash",
    { sourceSha256: "2".repeat(64) },
    undefined,
    false,
  ],
  [
    "an incorrect analysis hash",
    { analysisSha256: "3".repeat(64) },
    undefined,
    false,
  ],
])(
  "validates a Character Designs snapshot claiming %s",
  async (_description, identityClaim, referenceGenerations, accepted) => {
    const temporaryRoot = await mkdtemp(
      join(tmpdir(), "static-comic-character-snapshot-"),
    );
    const packagePath = join(temporaryRoot, "story.staticcomic");
    await mkdir(packagePath);
    const projectDocument = JSON.parse(
      await readFile(
        join(process.cwd(), "docs/schemas/examples/minimal-project.json"),
        "utf8",
      ),
    ) as {
      id: string;
      sources: Array<{
        id: string;
        sha256: string;
        analysisPath: string;
      }>;
    };
    await writeFile(
      join(packagePath, "project.json"),
      `${JSON.stringify(projectDocument, null, 2)}\n`,
      "utf8",
    );
    const metadata = await lstat(packagePath, { bigint: true });
    const child = new FakeUtilityProcess(packagePath, {
      projectId: projectDocument.id,
      device: metadata.dev.toString(),
      inode: metadata.ino.toString(),
    });
    mocks.fork.mockReturnValue(child);
    const engine = new UtilityProductionEngine("/app/production-utility.js");

    try {
      const starting = engine.start();
      child.emit("message", {
        kind: "ready",
        protocolVersion: productionUtilityProtocolVersion,
      });
      await starting;
      await authorizeProject(engine, packagePath);

      const source = projectDocument.sources[0]!;
      const analysisSha256 = source.analysisPath.match(
        /\.([a-f0-9]{64})\.analysis\.json$/u,
      )![1]!;
      const inspection = engine.inspect({
        type: "source.character_designs",
        input: { sourceId: source.id },
      });
      await vi.waitFor(() =>
        expect(findCharacterDesignsInspectRequest(child)).toBeDefined(),
      );
      const request = findCharacterDesignsInspectRequest(child)!;
      const authoritativeCatalog = {
        schemaVersion: 1 as const,
        projectId: projectDocument.id,
        sourceId: source.id,
        sourceSha256: source.sha256,
        analysisSha256,
        agentRunId: "agent_run_fixture",
        revision: 1,
        protagonists: [
          {
            id: "character_hero",
            name: "阿青",
            aliases: [],
            states: [
              {
                id: "character_state_young",
                label: "少年",
                triggerDescription: "故事开篇",
                ageDescription: "十五岁",
                characterDesignId: "character_design_young",
              },
            ],
          },
        ],
        characterDesigns: [
          {
            id: "character_design_young",
            stateId: "character_state_young",
            identityPrompt: "清瘦少年，束发，青布短衫",
            localReferences: [],
            approvalStatus: "approved" as const,
            userEdited: false,
          },
        ],
        textIdentities: [],
      };
      expect(
        assertValidCharacterDesignCatalog(authoritativeCatalog, {
          projectId: projectDocument.id,
          sourceId: source.id,
          sourceSha256: source.sha256,
          analysisSha256,
        }),
      ).toBe(authoritativeCatalog);
      child.emit("message", {
        kind: "response",
        protocolVersion: productionUtilityProtocolVersion,
        id: request.id,
        ok: true,
        value: {
          sourceId: source.id,
          status: "ready",
          catalog: {
            ...authoritativeCatalog,
            ...identityClaim,
          },
          problem: null,
          ...(referenceGenerations === undefined
            ? {}
            : { referenceGenerations }),
        },
      });

      if (accepted) {
        await expect(inspection).resolves.toMatchObject({
          sourceId: source.id,
          status: "ready",
          catalog: authoritativeCatalog,
        });
      } else {
        await expect(inspection).rejects.toMatchObject({
          code: "engine.response_invalid",
        });
      }
    } finally {
      await engine.shutdown();
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  },
);

it("delegates a utility batch resolution to the injected main-process runner", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const runner: BatchAgentRunner = {
    resolve: vi.fn().mockResolvedValue({
      kind: "codex",
      installationId: "codex_default",
      version: "1.0.0",
      model: "gpt-5",
      adapterVersion: "script-analysis-v1",
      executionFingerprint: "a".repeat(64),
      executablePath: "/private/runtime/codex",
      secretValues: ["must-not-cross-processes"],
    }),
    run: vi.fn(),
    cancel: vi.fn().mockResolvedValue(false),
  };
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    runner,
  );
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;
  await authorizeProject(engine, "/tmp/story.staticcomic");

  child.emit("message", {
    kind: "batch-agent-request",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_resolve_1",
    operation: "resolve",
    payload: {
      profileId: "profile_script_editor",
      projectPath: "/tmp/story.staticcomic",
      expectedProjectIdentity: fixtureProjectIdentity("/tmp/story.staticcomic"),
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(runner.resolve).toHaveBeenCalledWith({
    profileId: "profile_script_editor",
    projectPath: "/tmp/story.staticcomic",
    expectedProjectIdentity: fixtureProjectIdentity("/tmp/story.staticcomic"),
  });
  expect(child.posted).toContainEqual({
    kind: "batch-agent-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_resolve_1",
    ok: true,
    value: {
      kind: "codex",
      installationId: "codex_default",
      version: "1.0.0",
      model: "gpt-5",
      adapterVersion: "script-analysis-v1",
      executionFingerprint: "a".repeat(64),
    },
  });
  expect(JSON.stringify(child.posted)).not.toMatch(
    /executablePath|secretValues|must-not-cross-processes/,
  );

  await engine.shutdown();
});

it.each(
  (["installationId", "version", "model", "adapterVersion"] as const).flatMap(
    (field) => [
      {
        field,
        violation: "oversized",
        invalidValue: `runtime-boundary-${field}-${"x".repeat(129)}`,
      },
      {
        field,
        violation: "control-character",
        invalidValue: `runtime-boundary-${field}\u0000hidden`,
      },
      {
        field,
        violation: "c1-control-character",
        invalidValue: `runtime-boundary-${field}\u0085hidden`,
      },
    ],
  ),
)(
  "rejects a $violation $field before a runtime identity crosses into the utility process",
  async ({ field, violation, invalidValue }) => {
    const child = new FakeUtilityProcess();
    mocks.fork.mockReturnValue(child);
    const runner: BatchAgentRunner = {
      resolve: vi.fn().mockResolvedValue({
        kind: "codex",
        installationId: "codex_default",
        version: "1.0.0",
        model: "gpt-5",
        adapterVersion: "script-analysis-v1",
        executionFingerprint: "a".repeat(64),
        [field]: invalidValue,
      }),
      run: vi.fn(),
      cancel: vi.fn().mockResolvedValue(false),
    };
    const engine = new UtilityProductionEngine(
      "/app/production-utility.js",
      runner,
    );
    const starting = engine.start();
    child.emit("message", {
      kind: "ready",
      protocolVersion: productionUtilityProtocolVersion,
    });
    await starting;
    await authorizeProject(engine, "/tmp/story.staticcomic");

    child.emit("message", {
      kind: "batch-agent-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: `batch_resolve_${violation}_${field}`,
      operation: "resolve",
      payload: {
        profileId: "profile_script_editor",
        projectPath: "/tmp/story.staticcomic",
        expectedProjectIdentity: fixtureProjectIdentity(
          "/tmp/story.staticcomic",
        ),
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(child.posted).toContainEqual({
      kind: "batch-agent-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: `batch_resolve_${violation}_${field}`,
      ok: true,
      value: null,
    });
    expect(JSON.stringify(child.posted)).not.toContain(invalidValue);
    await engine.shutdown();
  },
);

it.each([
  {
    label: "an oversized historical Adapter version",
    legacyArtifactResume: {
      priorAdapterVersions: [`staticcomic-batch/${"x".repeat(129)}`],
    },
  },
  {
    label: "a C0 control character in a historical Adapter version",
    legacyArtifactResume: {
      priorAdapterVersions: ["staticcomic-batch/\u0001v7"],
    },
  },
  {
    label: "a C1 control character in a historical Adapter version",
    legacyArtifactResume: {
      priorAdapterVersions: ["staticcomic-batch/\u0085v7"],
    },
  },
  {
    label: "an unexpected historical-compatibility field",
    legacyArtifactResume: {
      priorAdapterVersions: ["staticcomic-batch/v7"],
      unexpected: true,
    },
  },
])(
  "rejects $label before historical runtime compatibility crosses into the utility process",
  async ({ legacyArtifactResume }) => {
    const child = new FakeUtilityProcess();
    mocks.fork.mockReturnValue(child);
    const runner: BatchAgentRunner = {
      resolve: vi.fn().mockResolvedValue({
        kind: "codex",
        installationId: "codex_default",
        version: "1.0.0",
        model: "gpt-5",
        adapterVersion: "staticcomic-batch/v8",
        executionFingerprint: "a".repeat(64),
        legacyArtifactResume,
      }),
      run: vi.fn(),
      cancel: vi.fn().mockResolvedValue(false),
    };
    const engine = new UtilityProductionEngine(
      "/app/production-utility.js",
      runner,
    );
    const starting = engine.start();
    child.emit("message", {
      kind: "ready",
      protocolVersion: productionUtilityProtocolVersion,
    });
    await starting;
    await authorizeProject(engine, "/tmp/story.staticcomic");

    child.emit("message", {
      kind: "batch-agent-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: "batch_resolve_invalid_legacy_compatibility",
      operation: "resolve",
      payload: {
        profileId: "profile_script_editor",
        projectPath: "/tmp/story.staticcomic",
        expectedProjectIdentity: fixtureProjectIdentity(
          "/tmp/story.staticcomic",
        ),
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(child.posted).toContainEqual({
      kind: "batch-agent-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: "batch_resolve_invalid_legacy_compatibility",
      ok: true,
      value: null,
    });
    await engine.shutdown();
  },
);

it("delegates a structured batch run without transporting runtime secrets", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const runner: BatchAgentRunner = {
    resolve: vi.fn(),
    run: vi.fn().mockResolvedValue({ structuredOutput: { schemaVersion: 1 } }),
    cancel: vi.fn().mockResolvedValue(false),
  };
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    runner,
  );
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;
  await authorizeProject(engine, "/tmp/story.staticcomic");
  const payload = {
    runId: "agent_run_1",
    expectedOutputSchemaSha256: "b".repeat(64),
    expectedRuntimeIdentity: {
      kind: "codex" as const,
      installationId: "codex_default",
      version: "1.0.0",
      model: "gpt-5",
      adapterVersion: "script-analysis-v1",
      executionFingerprint: "a".repeat(64),
    },
    profileId: "profile_script_editor",
    projectPath: "/tmp/story.staticcomic",
    expectedProjectIdentity: fixtureProjectIdentity("/tmp/story.staticcomic"),
    source: {
      id: "source_1",
      relativePath: "sources/source_1.txt",
      originalFilename: "story.txt",
      sha256: "a".repeat(64),
      importedAt: "2026-07-28T00:00:00.000Z",
      analysisStatus: "ready" as const,
    },
    sourceText: "正文",
    structure: { narrationText: "正文", sections: [] },
  };

  child.emit("message", {
    kind: "batch-agent-request",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_run_1",
    operation: "run",
    payload,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(runner.run).toHaveBeenCalledWith(payload);
  const response = child.posted.find(
    (message) =>
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "batch-agent-response",
  );
  expect(response).toEqual({
    kind: "batch-agent-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_run_1",
    ok: true,
    value: { structuredOutput: { schemaVersion: 1 } },
  });
  expect(JSON.stringify(response)).not.toMatch(/executablePath|secretValues/i);

  for (const [index, expectedOutputSchemaSha256] of [
    "B".repeat(64),
    "b".repeat(63),
  ].entries()) {
    child.emit("message", {
      kind: "batch-agent-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: `batch_run_invalid_schema_hash_${index}`,
      operation: "run",
      payload: { ...payload, expectedOutputSchemaSha256 },
    });
  }
  const {
    expectedOutputSchemaSha256: _omittedSchemaHash,
    ...payloadWithoutSchemaHash
  } = payload;
  child.emit("message", {
    kind: "batch-agent-request",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_run_missing_schema_hash",
    operation: "run",
    payload: payloadWithoutSchemaHash,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(runner.run).toHaveBeenCalledTimes(1);

  await engine.shutdown();
});

it("keeps an explicitly cancelled batch request pending for its terminal response", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  let finish: ((value: BatchAgentRunResult) => void) | undefined;
  const runner: BatchAgentRunner = {
    resolve: vi.fn(),
    run: vi.fn(
      (): Promise<BatchAgentRunResult> =>
        new Promise<BatchAgentRunResult>((resolve) => {
          finish = resolve;
        }),
    ),
    cancel: vi.fn().mockResolvedValue(true),
  };
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    runner,
  );
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;
  await authorizeProject(engine, "/tmp/story.staticcomic");
  const payload = {
    runId: "agent_run_explicit_cancel",
    expectedOutputSchemaSha256: "b".repeat(64),
    expectedRuntimeIdentity: {
      kind: "codex" as const,
      installationId: "codex_default",
      version: "1.0.0",
      model: "gpt-5",
      adapterVersion: "script-analysis-v1",
      executionFingerprint: "a".repeat(64),
    },
    profileId: "profile_script_editor",
    projectPath: "/tmp/story.staticcomic",
    expectedProjectIdentity: fixtureProjectIdentity("/tmp/story.staticcomic"),
    source: {
      id: "source_1",
      relativePath: "sources/source_1.txt",
      originalFilename: "story.txt",
      sha256: "a".repeat(64),
      importedAt: "2026-07-28T00:00:00.000Z",
      analysisStatus: "ready" as const,
    },
    sourceText: "正文",
    structure: { narrationText: "正文", sections: [] },
  };

  child.emit("message", {
    kind: "batch-agent-request",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_explicit_cancel",
    operation: "run",
    payload,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  child.emit("message", {
    kind: "batch-agent-cancel",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_explicit_cancel",
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(runner.cancel).toHaveBeenCalledWith("agent_run_explicit_cancel");
  expect(
    child.posted.filter(
      (message) =>
        typeof message === "object" &&
        message !== null &&
        "kind" in message &&
        message.kind === "batch-agent-response" &&
        "id" in message &&
        message.id === "batch_explicit_cancel",
    ),
  ).toHaveLength(0);

  finish?.({ structuredOutput: { schemaVersion: 1 } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(child.posted).toContainEqual({
    kind: "batch-agent-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_explicit_cancel",
    ok: true,
    value: { structuredOutput: { schemaVersion: 1 } },
  });

  await engine.shutdown();
});

it("delegates a validated Prompt Writer context across the Utility batch bridge", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const runner: BatchAgentRunner = {
    resolve: vi.fn(),
    run: vi.fn().mockResolvedValue({
      structuredOutput: { schemaVersion: 1, prompts: [] },
    }),
    cancel: vi.fn().mockResolvedValue(false),
  };
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    runner,
  );
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;
  await authorizeProject(engine, "/tmp/story.staticcomic");
  const payload = promptWriterBatchPayload();

  child.emit("message", {
    kind: "batch-agent-request",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_prompt_writer_1",
    operation: "run",
    payload,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(runner.run).toHaveBeenCalledWith(payload);
  expect(child.posted).toContainEqual({
    kind: "batch-agent-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_prompt_writer_1",
    ok: true,
    value: { structuredOutput: { schemaVersion: 1, prompts: [] } },
  });
  await engine.shutdown();
});

it("drops a late batch completion after main-process shutdown", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  let finish: ((value: BatchAgentRunResult) => void) | undefined;
  const runner: BatchAgentRunner & { cancel: ReturnType<typeof vi.fn> } = {
    resolve: vi.fn(),
    run: vi.fn(
      (): Promise<BatchAgentRunResult> =>
        new Promise<BatchAgentRunResult>((resolve) => {
          finish = resolve;
        }),
    ),
    cancel: vi.fn().mockResolvedValue(true),
  };
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    runner,
  );
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;
  await authorizeProject(engine, "/tmp/project.staticcomic");
  child.emit("message", {
    kind: "batch-agent-request",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_pending_1",
    operation: "run",
    payload: {
      runId: "agent_run_pending",
      expectedOutputSchemaSha256: "b".repeat(64),
      expectedRuntimeIdentity: {
        kind: "codex",
        installationId: "codex_default",
        version: "1.0.0",
        model: "gpt-5",
        adapterVersion: "script-analysis-v1",
        executionFingerprint: "a".repeat(64),
      },
      profileId: "profile",
      projectPath: "/tmp/project.staticcomic",
      expectedProjectIdentity: fixtureProjectIdentity(
        "/tmp/project.staticcomic",
      ),
      source: {
        id: "source_1",
        relativePath: "sources/source_1.txt",
        originalFilename: "story.txt",
        sha256: "a".repeat(64),
        importedAt: "2026-07-28T00:00:00.000Z",
        analysisStatus: "ready",
      },
      sourceText: "正文",
      structure: { narrationText: "正文", sections: [] },
    },
  });
  await engine.shutdown();
  const responseCount = child.posted.filter(
    (message) =>
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "batch-agent-response",
  ).length;

  expect(runner.cancel).toHaveBeenCalledWith("agent_run_pending");
  finish?.({ structuredOutput: { schemaVersion: 1 } });
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(child.posted).toContainEqual({
    kind: "batch-agent-close",
    protocolVersion: productionUtilityProtocolVersion,
  });
  expect(
    child.posted.filter(
      (message) =>
        typeof message === "object" &&
        message !== null &&
        "kind" in message &&
        message.kind === "batch-agent-response",
    ),
  ).toHaveLength(responseCount);
});

it("rejects a utility batch request outside the currently open Project", async () => {
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const runner: BatchAgentRunner = {
    resolve: vi.fn().mockResolvedValue({
      kind: "codex",
      installationId: "cli_installation_codex_default",
      version: "1.0.0",
      model: "provider_default",
      adapterVersion: "staticcomic-batch/v1",
      executionFingerprint: "a".repeat(64),
    }),
    run: vi.fn(),
    cancel: vi.fn().mockResolvedValue(false),
  };
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    runner,
  );
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;
  await authorizeProject(engine, "/tmp/authorized.staticcomic");

  child.emit("message", {
    kind: "batch-agent-request",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_unauthorized_1",
    operation: "resolve",
    payload: {
      profileId: "agent_profile_script_editor",
      projectPath: "/tmp/other.staticcomic",
      expectedProjectIdentity: fixtureProjectIdentity("/tmp/other.staticcomic"),
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(runner.resolve).not.toHaveBeenCalled();
  expect(child.posted).toContainEqual({
    kind: "batch-agent-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_unauthorized_1",
    ok: false,
    problem: {
      code: "agent.batch_project_unauthorized",
      message: "agent.batch_project_unauthorized",
      retryable: false,
    },
  });

  await engine.shutdown();
});

it("never authorizes a main-process Provider for a newer read-only Project", async () => {
  const packagePath = "/tmp/future.staticcomic";
  const child = new FakeUtilityProcess(undefined, {
    schemaVersion: 3,
    projectId: "project_future",
    device: "1",
    inode: "1",
  });
  mocks.fork.mockReturnValue(child);
  const runner: BatchAgentRunner = {
    resolve: vi.fn(),
    run: vi.fn(),
    cancel: vi.fn().mockResolvedValue(false),
  };
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    runner,
  );
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;
  await authorizeProject(engine, packagePath);

  child.emit("message", {
    kind: "batch-agent-request",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_read_only_project",
    operation: "resolve",
    payload: {
      profileId: "agent_profile_script_editor",
      projectPath: packagePath,
      expectedProjectIdentity: {
        schemaVersion: 3,
        projectId: "project_future",
        packagePath,
        device: "1",
        inode: "1",
      },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(runner.resolve).not.toHaveBeenCalled();
  expect(child.posted).toContainEqual({
    kind: "batch-agent-response",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_read_only_project",
    ok: false,
    problem: {
      code: "agent.batch_project_unauthorized",
      message: "agent.batch_project_unauthorized",
      retryable: false,
    },
  });

  await engine.shutdown();
});

it("rejects a utility batch request when the path matches but its Project identity does not", async () => {
  const packagePath = "/tmp/identity-mismatch.staticcomic";
  const child = new FakeUtilityProcess();
  mocks.fork.mockReturnValue(child);
  const runner: BatchAgentRunner = {
    resolve: vi.fn().mockResolvedValue({
      kind: "codex",
      installationId: "cli_installation_codex_default",
      version: "1.0.0",
      model: "provider_default",
      adapterVersion: "staticcomic-batch/v2",
      executionFingerprint: "a".repeat(64),
    }),
    run: vi.fn(),
    cancel: vi.fn().mockResolvedValue(false),
  };
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    runner,
  );
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;
  await authorizeProject(engine, packagePath);

  const mismatchedIdentities = [
    {
      ...fixtureProjectIdentity(packagePath),
      projectId: "project_replaced",
    },
    { ...fixtureProjectIdentity(packagePath), device: "2" },
    { ...fixtureProjectIdentity(packagePath), inode: "2" },
    { ...fixtureProjectIdentity(packagePath), schemaVersion: 3 },
  ];
  for (const [
    index,
    expectedProjectIdentity,
  ] of mismatchedIdentities.entries()) {
    child.emit("message", {
      kind: "batch-agent-request",
      protocolVersion: productionUtilityProtocolVersion,
      id: `batch_identity_mismatch_${index}`,
      operation: "resolve",
      payload: {
        profileId: "agent_profile_script_editor",
        projectPath: packagePath,
        expectedProjectIdentity,
      },
    });
  }
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(runner.resolve).not.toHaveBeenCalled();
  for (const index of mismatchedIdentities.keys()) {
    expect(child.posted).toContainEqual({
      kind: "batch-agent-response",
      protocolVersion: productionUtilityProtocolVersion,
      id: `batch_identity_mismatch_${index}`,
      ok: false,
      problem: {
        code: "agent.batch_project_unauthorized",
        message: "agent.batch_project_unauthorized",
        retryable: false,
      },
    });
  }

  await engine.shutdown();
});

it("authorizes batch requests against the utility's canonical Project path", async () => {
  const canonicalPackagePath = "/private/var/tmp/story.staticcomic";
  const child = new FakeUtilityProcess(canonicalPackagePath);
  mocks.fork.mockReturnValue(child);
  const runner: BatchAgentRunner = {
    resolve: vi.fn().mockResolvedValue({
      kind: "codex",
      installationId: "codex_default",
      version: "1.0.0",
      model: "provider_default",
      adapterVersion: "staticcomic-batch/v2",
      executionFingerprint: "a".repeat(64),
    }),
    run: vi.fn(),
    cancel: vi.fn().mockResolvedValue(false),
  };
  const engine = new UtilityProductionEngine(
    "/app/production-utility.js",
    runner,
  );
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;
  await authorizeProject(engine, "/var/tmp/story.staticcomic");

  child.emit("message", {
    kind: "batch-agent-request",
    protocolVersion: productionUtilityProtocolVersion,
    id: "batch_canonical_project_1",
    operation: "resolve",
    payload: {
      profileId: "agent_profile_script_editor",
      projectPath: canonicalPackagePath,
      expectedProjectIdentity: fixtureProjectIdentity(canonicalPackagePath),
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(runner.resolve).toHaveBeenCalledWith({
    profileId: "agent_profile_script_editor",
    projectPath: canonicalPackagePath,
    expectedProjectIdentity: fixtureProjectIdentity(canonicalPackagePath),
  });
  await engine.shutdown();
});

it("accepts a new worker's low event cursors after a utility restart", async () => {
  const firstChild = new FakeUtilityProcess();
  const secondChild = new FakeUtilityProcess();
  mocks.fork
    .mockImplementationOnce(() => {
      queueMicrotask(() =>
        firstChild.emit("message", {
          kind: "ready",
          protocolVersion: productionUtilityProtocolVersion,
        }),
      );
      return firstChild;
    })
    .mockImplementationOnce(() => {
      queueMicrotask(() =>
        secondChild.emit("message", {
          kind: "ready",
          protocolVersion: productionUtilityProtocolVersion,
        }),
      );
      return secondChild;
    });
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const iterator = engine
    .events({ projectId: "project_cursor_reset" })
    [Symbol.asyncIterator]();
  const firstEvent = iterator.next();

  await vi.waitFor(() => {
    expect(findSubscribeMessage(firstChild)).toBeDefined();
  });
  const firstSubscription = findSubscribeMessage(firstChild)!;
  firstChild.emit("message", {
    kind: "event",
    protocolVersion: productionUtilityProtocolVersion,
    subscriptionId: firstSubscription.subscriptionId,
    event: {
      cursor: 9,
      type: "script.analysis.completed",
      projectId: "project_cursor_reset",
      occurredAt: "2026-07-28T00:00:00.000Z",
    },
  });
  await expect(firstEvent).resolves.toMatchObject({
    done: false,
    value: { cursor: 9 },
  });

  firstChild.emit("exit", 1);
  await vi.waitFor(() => {
    expect(findSubscribeMessage(secondChild)).toBeDefined();
  });
  const restartedSubscription = findSubscribeMessage(secondChild)!;

  expect(restartedSubscription.scope).toEqual({
    projectId: "project_cursor_reset",
  });
  const restartedEvent = iterator.next();
  secondChild.emit("message", {
    kind: "event",
    protocolVersion: productionUtilityProtocolVersion,
    subscriptionId: restartedSubscription.subscriptionId,
    event: {
      cursor: 1,
      type: "script.analysis.started",
      projectId: "project_cursor_reset",
      occurredAt: "2026-07-28T00:00:01.000Z",
    },
  });
  await expect(restartedEvent).resolves.toMatchObject({
    done: false,
    value: { cursor: 1 },
  });

  await iterator.return?.();
  await engine.shutdown();
});

it("clears parent event replay and cursors when a future Project is authorized", async () => {
  const identity = {
    schemaVersion: 2,
    projectId: "project_prior_event_buffer",
    device: "1",
    inode: "1",
  };
  const child = new FakeUtilityProcess(undefined, identity);
  mocks.fork.mockReturnValue(child);
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const starting = engine.start();
  child.emit("message", {
    kind: "ready",
    protocolVersion: productionUtilityProtocolVersion,
  });
  await starting;

  const existingEvents = engine.events({})[Symbol.asyncIterator]();
  const firstPriorEvent = existingEvents.next();
  await vi.waitFor(() => {
    expect(findSubscribeMessages(child)).toHaveLength(1);
  });
  const existingSubscription = findSubscribeMessages(child)[0]!;
  child.emit("message", {
    kind: "event",
    protocolVersion: productionUtilityProtocolVersion,
    subscriptionId: existingSubscription.subscriptionId,
    event: {
      cursor: 8,
      type: "project.opened",
      projectId: identity.projectId,
      occurredAt: "2026-07-29T00:00:00.000Z",
    },
  });
  await expect(firstPriorEvent).resolves.toMatchObject({
    done: false,
    value: { cursor: 8, projectId: "project_prior_event_buffer" },
  });
  child.emit("message", {
    kind: "event",
    protocolVersion: productionUtilityProtocolVersion,
    subscriptionId: existingSubscription.subscriptionId,
    event: {
      cursor: 9,
      type: "script.analysis.completed",
      projectId: identity.projectId,
      occurredAt: "2026-07-29T00:00:01.000Z",
    },
  });

  await engine.execute({
    type: "project.close",
    commandId: "command_close_prior_event_buffer",
  });
  identity.schemaVersion = 3;
  identity.projectId = "project_future_event_buffer";
  await authorizeProject(engine, "/tmp/future-event-buffer.staticcomic");

  const newEvents = engine.events({})[Symbol.asyncIterator]();
  const existingNext = existingEvents.next();
  const newNext = newEvents.next();
  await vi.waitFor(() => {
    expect(findSubscribeMessages(child)).toHaveLength(2);
  });
  const newSubscription = findSubscribeMessages(child)[1]!;

  await engine.execute({
    type: "project.close",
    commandId: "command_close_future_event_buffer",
  });
  identity.schemaVersion = 2;
  identity.projectId = "project_next_event_buffer";
  await engine.execute({
    type: "project.create",
    commandId: "command_create_next_event_buffer",
    input: {
      packagePath: "/tmp/next-event-buffer.staticcomic",
      title: "Next",
      primaryAspectRatio: "9:16",
    },
  });
  for (const subscription of [existingSubscription, newSubscription]) {
    child.emit("message", {
      kind: "event",
      protocolVersion: productionUtilityProtocolVersion,
      subscriptionId: subscription.subscriptionId,
      event: {
        cursor: 1,
        type: "project.created",
        projectId: identity.projectId,
        occurredAt: "2026-07-29T00:00:02.000Z",
      },
    });
  }

  await expect(Promise.all([existingNext, newNext])).resolves.toEqual([
    {
      done: false,
      value: expect.objectContaining({
        cursor: 1,
        projectId: "project_next_event_buffer",
        type: "project.created",
      }),
    },
    {
      done: false,
      value: expect.objectContaining({
        cursor: 1,
        projectId: "project_next_event_buffer",
        type: "project.created",
      }),
    },
  ]);

  await existingEvents.return?.();
  await newEvents.return?.();
  await engine.shutdown();
});

it("refuses recovery when another Project replaces the open package path", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-recovery-"));
  const packagePath = join(temporaryRoot, "story.staticcomic");
  const movedPackagePath = join(temporaryRoot, "story-original.staticcomic");
  await mkdir(packagePath);
  const originalMetadata = await lstat(packagePath, { bigint: true });
  const firstChild = new FakeUtilityProcess(packagePath, {
    projectId: "project_original",
    device: originalMetadata.dev.toString(),
    inode: originalMetadata.ino.toString(),
  });
  const replacementChild = new FakeUtilityProcess(packagePath, {
    projectId: "project_replacement",
    device: originalMetadata.dev.toString(),
    inode: originalMetadata.ino.toString(),
  });
  mocks.fork
    .mockImplementationOnce(() => {
      queueMicrotask(() =>
        firstChild.emit("message", {
          kind: "ready",
          protocolVersion: productionUtilityProtocolVersion,
        }),
      );
      return firstChild;
    })
    .mockImplementationOnce(() => {
      queueMicrotask(() =>
        replacementChild.emit("message", {
          kind: "ready",
          protocolVersion: productionUtilityProtocolVersion,
        }),
      );
      return replacementChild;
    });
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const problems: string[] = [];
  engine.onProblem((problem) => problems.push(problem.code));

  try {
    await engine.start();
    await authorizeProject(engine, packagePath);
    await rename(packagePath, movedPackagePath);
    await mkdir(packagePath);

    firstChild.emit("exit", 1);

    await vi.waitFor(() => {
      expect(problems).toContain("engine.recovery_failed");
    });
    expect(replacementChild.posted).not.toContainEqual(
      expect.objectContaining({
        kind: "request",
        operation: "execute",
        payload: expect.objectContaining({ type: "project.open" }),
      }),
    );
  } finally {
    await engine.shutdown();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

it("refuses recovery when the Project document identity changes in place", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-recovery-"));
  const packagePath = join(temporaryRoot, "story.staticcomic");
  await mkdir(packagePath);
  const metadata = await lstat(packagePath, { bigint: true });
  const physicalIdentity = {
    device: metadata.dev.toString(),
    inode: metadata.ino.toString(),
  };
  const firstChild = new FakeUtilityProcess(packagePath, {
    projectId: "project_original",
    ...physicalIdentity,
  });
  const replacementChild = new FakeUtilityProcess(packagePath, {
    projectId: "project_replacement",
    ...physicalIdentity,
  });
  mocks.fork
    .mockImplementationOnce(() => {
      queueMicrotask(() =>
        firstChild.emit("message", {
          kind: "ready",
          protocolVersion: productionUtilityProtocolVersion,
        }),
      );
      return firstChild;
    })
    .mockImplementationOnce(() => {
      queueMicrotask(() =>
        replacementChild.emit("message", {
          kind: "ready",
          protocolVersion: productionUtilityProtocolVersion,
        }),
      );
      return replacementChild;
    });
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const problems: string[] = [];
  engine.onProblem((problem) => problems.push(problem.code));

  try {
    await engine.start();
    await authorizeProject(engine, packagePath);
    firstChild.emit("exit", 1);

    await vi.waitFor(() => {
      expect(problems).toContain("engine.recovery_failed");
    });
    expect(replacementChild.posted).toContainEqual(
      expect.objectContaining({
        kind: "request",
        operation: "execute",
        payload: expect.objectContaining({
          type: "project.open",
          input: {
            packagePath,
            expectedRuntimeIdentity: {
              schemaVersion: 2,
              projectId: "project_original",
              packagePath,
              ...physicalIdentity,
            },
          },
        }),
      }),
    );
  } finally {
    await engine.shutdown();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

it("fails closed when a newer read-only Project is replaced by v2 during recovery", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "static-comic-recovery-"));
  const packagePath = join(temporaryRoot, "story.staticcomic");
  await mkdir(packagePath);
  const metadata = await lstat(packagePath, { bigint: true });
  const physicalIdentity = {
    device: metadata.dev.toString(),
    inode: metadata.ino.toString(),
  };
  const firstChild = new FakeUtilityProcess(packagePath, {
    schemaVersion: 3,
    projectId: "project_same",
    ...physicalIdentity,
  });
  const replacementChild = new FakeUtilityProcess(packagePath, {
    schemaVersion: 2,
    projectId: "project_same",
    ...physicalIdentity,
  });
  mocks.fork
    .mockImplementationOnce(() => {
      queueMicrotask(() =>
        firstChild.emit("message", {
          kind: "ready",
          protocolVersion: productionUtilityProtocolVersion,
        }),
      );
      return firstChild;
    })
    .mockImplementationOnce(() => {
      queueMicrotask(() =>
        replacementChild.emit("message", {
          kind: "ready",
          protocolVersion: productionUtilityProtocolVersion,
        }),
      );
      return replacementChild;
    });
  const engine = new UtilityProductionEngine("/app/production-utility.js");
  const problems: string[] = [];
  engine.onProblem((problem) => problems.push(problem.code));

  try {
    await engine.start();
    await authorizeProject(engine, packagePath);
    firstChild.emit("exit", 1);

    await vi.waitFor(() => {
      expect(problems).toContain("engine.recovery_failed");
    });
    expect(replacementChild.killed).toBe(true);
    expect(replacementChild.posted).toContainEqual(
      expect.objectContaining({
        kind: "request",
        operation: "execute",
        payload: expect.objectContaining({
          type: "project.open",
          input: {
            packagePath,
            expectedRuntimeIdentity: {
              schemaVersion: 3,
              projectId: "project_same",
              packagePath,
              ...physicalIdentity,
            },
          },
        }),
      }),
    );
  } finally {
    await engine.shutdown();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

it("discards a worker when the initial open identity handshake is invalid", async () => {
  const firstChild = new FakeUtilityProcess(
    "/tmp/identity-handshake.staticcomic",
    undefined,
    {},
  );
  const replacementChild = new FakeUtilityProcess();
  mocks.fork
    .mockImplementationOnce(() => {
      queueMicrotask(() =>
        firstChild.emit("message", {
          kind: "ready",
          protocolVersion: productionUtilityProtocolVersion,
        }),
      );
      return firstChild;
    })
    .mockImplementationOnce(() => {
      queueMicrotask(() =>
        replacementChild.emit("message", {
          kind: "ready",
          protocolVersion: productionUtilityProtocolVersion,
        }),
      );
      return replacementChild;
    });
  const engine = new UtilityProductionEngine("/app/production-utility.js");

  await expect(
    authorizeProject(engine, "/tmp/identity-handshake.staticcomic"),
  ).rejects.toMatchObject({ code: "engine.project_identity_invalid" });
  expect(firstChild.killed).toBe(true);
  await expect(
    authorizeProject(engine, "/tmp/retry-identity-handshake.staticcomic"),
  ).resolves.toBeUndefined();

  await engine.shutdown();
});

function findSubscribeMessage(child: FakeUtilityProcess):
  | {
      kind: "subscribe";
      subscriptionId: string;
      scope: { projectId?: string; afterCursor?: number };
    }
  | undefined {
  return child.posted.find(
    (
      message,
    ): message is {
      kind: "subscribe";
      subscriptionId: string;
      scope: { projectId?: string; afterCursor?: number };
    } =>
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "subscribe" &&
      "subscriptionId" in message &&
      typeof message.subscriptionId === "string" &&
      "scope" in message &&
      typeof message.scope === "object" &&
      message.scope !== null,
  );
}

function findSubscribeMessages(child: FakeUtilityProcess): Array<{
  kind: "subscribe";
  subscriptionId: string;
  scope: { projectId?: string; afterCursor?: number };
}> {
  return child.posted.filter(
    (
      message,
    ): message is {
      kind: "subscribe";
      subscriptionId: string;
      scope: { projectId?: string; afterCursor?: number };
    } =>
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "subscribe" &&
      "subscriptionId" in message &&
      typeof message.subscriptionId === "string" &&
      "scope" in message &&
      typeof message.scope === "object" &&
      message.scope !== null,
  );
}

function promptWriterBatchPayload() {
  const source = {
    id: "source_storyboard_contract",
    relativePath: "sources/source_storyboard_contract.txt",
    originalFilename: "story.txt",
    sha256: "a".repeat(64),
    importedAt: "2026-07-28T00:00:00.000Z",
    analysisStatus: "ready" as const,
  };
  const characterDesigns = {
    schemaVersion: 1 as const,
    projectId: "project_storyboard_contract",
    sourceId: source.id,
    sourceSha256: source.sha256,
    analysisSha256: "b".repeat(64),
    agentRunId: "agent_run_character_storyboard_contract",
    revision: 1,
    protagonists: [
      {
        id: "character_hero",
        name: "韩渊",
        aliases: [],
        states: [
          {
            id: "character_state_young",
            label: "少年",
            triggerDescription: "故事开篇",
            clothingDescription: "青布短衫",
            characterDesignId: "character_design_young",
          },
        ],
      },
    ],
    characterDesigns: [
      {
        id: "character_design_young",
        stateId: "character_state_young",
        identityPrompt: "束发少年，青布短衫",
        localReferences: [],
        approvalStatus: "approved" as const,
        userEdited: false,
      },
    ],
    textIdentities: [
      {
        id: "identity_cliff",
        kind: "setting" as const,
        name: "碎骨崖",
        aliases: [],
        description: "陡峭的灰黑色山崖",
        approvalStatus: "approved" as const,
        userEdited: false,
      },
      {
        id: "identity_rope",
        kind: "prop" as const,
        name: "磨损的绳索",
        aliases: [],
        description: "粗糙且严重磨损的麻绳",
        approvalStatus: "approved" as const,
        userEdited: false,
      },
    ],
  };
  const allowedSourceRatios = ["9:16"] as const;
  assertValidCharacterDesignCatalog(characterDesigns, {
    projectId: characterDesigns.projectId,
    sourceId: source.id,
    sourceSha256: source.sha256,
    analysisSha256: characterDesigns.analysisSha256,
  });
  const storyboard = createStoryboardDocument(
    {
      schemaVersion: 1,
      projectId: characterDesigns.projectId,
      sourceId: source.id,
      episodeId: "episode_storyboard_contract",
      timelineSha256: "1".repeat(64),
      beatMapSha256: "2".repeat(64),
      characterDesignsSha256: "3".repeat(64),
      agentRunId: "agent_run_storyboard_contract",
      fps: 30,
      durationFrames: 300,
      primaryAspectRatio: "9:16",
      allowedSourceRatios: [...allowedSourceRatios],
      shots: [
        {
          id: "shot_001",
          startFrame: 0,
          endFrame: 300,
          narrationSegmentIds: ["narration_segment_001"],
          narrativeBeat: "少年攀上碎骨崖",
          visualDescription: "低机位看少年沿着绳索攀爬。",
          scene: "暮色中的碎骨崖",
          characters: ["韩渊"],
          action: "双手扣住岩缝向上攀爬",
          expression: "坚定",
          composition: "低机位中景",
          lighting: "暮色侧逆光",
          props: ["磨损的绳索"],
          characterStateIds: ["character_state_young"],
          textIdentityIds: ["identity_cliff", "identity_rope"],
          sourceRatio: "9:16",
          motion: {
            type: "slow_push_in",
            startCrop: { x: 0, y: 0, width: 1, height: 1 },
            endCrop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
            easing: "ease_in_out",
          },
        },
      ],
    },
    { approvalStatus: "approved" },
  );
  assertValidStoryboardDocument(storyboard);
  return {
    runId: "agent_run_prompt_writer_1",
    expectedOutputSchemaSha256: "c".repeat(64),
    expectedRuntimeIdentity: {
      kind: "codex" as const,
      installationId: "codex_default",
      version: "1.0.0",
      model: "gpt-5",
      adapterVersion: "storyboard-v1",
      executionFingerprint: "d".repeat(64),
    },
    profileId: "agent_profile_prompt_writer",
    projectPath: "/tmp/story.staticcomic",
    expectedProjectIdentity: fixtureProjectIdentity("/tmp/story.staticcomic"),
    source,
    sourceText: "少年攀上碎骨崖。",
    structure: { narrationText: "少年攀上碎骨崖。", sections: [] },
    taskContext: {
      kind: "prompt_compilation" as const,
      storyboardSha256: "4".repeat(64),
      storyboard,
      characterDesignsSha256: "3".repeat(64),
      characterDesigns,
      imageGenerationConfigurationSha256: "5".repeat(64),
      imageGeneration: {
        model: "jimeng-5.0-lite" as const,
        quality: "2k" as const,
        stylePrefix: "二次元仙侠世界",
        allowedSourceRatios: [...allowedSourceRatios],
      },
    },
  };
}

function findCharacterDesignsInspectRequest(
  child: FakeUtilityProcess,
): { id: string } | undefined {
  return child.posted.find(
    (message): message is { id: string } =>
      typeof message === "object" &&
      message !== null &&
      "id" in message &&
      typeof message.id === "string" &&
      "operation" in message &&
      message.operation === "inspect" &&
      "payload" in message &&
      typeof message.payload === "object" &&
      message.payload !== null &&
      "type" in message.payload &&
      message.payload.type === "source.character_designs",
  );
}

async function authorizeProject(
  engine: UtilityProductionEngine,
  packagePath: string,
): Promise<void> {
  await engine.execute({
    type: "project.open",
    commandId: "command_open_batch_bridge_fixture",
    input: { packagePath },
  });
}

function fixtureProjectIdentity(packagePath: string) {
  return {
    schemaVersion: 2,
    projectId: "project_fixture",
    packagePath,
    device: "1",
    inode: "1",
  };
}

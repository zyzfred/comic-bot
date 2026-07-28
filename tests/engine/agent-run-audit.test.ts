import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import type {
  BatchAgentResolveRequest,
  BatchAgentRunRequest,
  BatchAgentRunner,
} from "../../src/agents/batch-agent-runner";
import {
  buildBatchAgentPrompt,
  serializeBatchAgentTask,
} from "../../src/agents/batch-agent-task";
import { createProductionEngine } from "../../src/engine/create-production-engine";
import type { ProductionEngine } from "../../src/engine/production-engine";
import { DagStateStore } from "../../src/project-store/dag-state-store";
import { ProjectStore } from "../../src/project-store/project-store";
import {
  serializeAgentRunDocument,
  serializeAgentRunEvent,
  type AgentRunDocument,
} from "../../src/shared/agent-run-contract";

const temporaryRoots: string[] = [];
const openEngines: ProductionEngine[] = [];

afterEach(async () => {
  await Promise.all(
    openEngines.splice(0).map((engine) =>
      engine
        .execute({
          type: "project.close",
          commandId: "command_test_cleanup_agent_audit",
        })
        .catch(() => undefined),
    ),
  );
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((rootPath) => rm(rootPath, { recursive: true, force: true })),
  );
});

test("a successful Script Analysis persists a portable Agent Run and append-only events", async () => {
  const runner = new AuditFixtureRunner();
  const fixture = await createAuditFixture(runner);

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_run_audited_analysis",
    input: {
      target: { kind: "script_analysis", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_reuse_audited_analysis",
    input: {
      target: { kind: "script_analysis", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });

  const runFiles = await readdir(join(fixture.packagePath, "agents/runs"));
  expect(runFiles.filter((name) => name.endsWith(".json"))).toHaveLength(1);
  expect(
    runFiles.filter((name) => name.endsWith(".events.jsonl")),
  ).toHaveLength(1);
  const documentFilename = runFiles.find((name) => name.endsWith(".json"));
  expect(documentFilename).toBeDefined();
  const documentPath = join(
    fixture.packagePath,
    "agents/runs",
    documentFilename!,
  );
  const document = JSON.parse(await readFile(documentPath, "utf8")) as Record<
    string,
    unknown
  >;
  expect(document).toMatchObject({
    schemaVersion: 2,
    projectId: fixture.projectId,
    sourceId: fixture.source.id,
    profileId: "agent_profile_script_editor",
    role: "script_editor",
    attempt: 1,
    status: "succeeded",
    runner: {
      kind: "codex",
      installationId: "cli_installation_codex_audit_fixture",
      version: "1.2.3",
      adapterVersion: "fixture-audit/v1",
      executionFingerprint: "a".repeat(64),
      argumentsRedacted: [],
    },
    model: "fixture-audit-model",
    skills: [
      {
        id: "staticcomic-script-editor",
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      },
    ],
    inputHashes: {
      source: fixture.source.sha256,
      runtime: "a".repeat(64),
    },
    output: {
      relativePath: expect.stringMatching(/^sources\/analysis\//u),
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      schemaId: "script-analysis/v2",
      valid: true,
    },
    usage: { inputTokens: 101, cachedInputTokens: 23, outputTokens: 47 },
    secretSlotIds: [],
  });
  expect(document).toMatchObject({
    profileSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    outputSchemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    promptSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    startedAt: expect.any(String),
    finishedAt: expect.any(String),
  });

  const profiles = JSON.parse(
    await readFile(join(fixture.packagePath, "agents/profiles.json"), "utf8"),
  ) as {
    profiles: Array<{
      id: string;
      outputSchemaPath: string;
      promptTemplate: string;
      skills: Array<{ id: string; invocation: "explicit" | "implicit" }>;
    }>;
  };
  const profile = profiles.profiles.find(
    ({ id }) => id === "agent_profile_script_editor",
  );
  expect(profile).toBeDefined();
  expect(runner.lastRequest).not.toBeNull();
  const profileSha256 = sha256Text(JSON.stringify(profile));
  const outputSchemaSha256 = createHash("sha256")
    .update(
      await readFile(join(fixture.packagePath, profile!.outputSchemaPath)),
    )
    .digest("hex");
  expect(runner.lastRequest!.expectedOutputSchemaSha256).toBe(
    outputSchemaSha256,
  );
  const promptSha256 = sha256Text(
    buildBatchAgentPrompt(profile!.promptTemplate, profile!.skills),
  );
  const expectedRuntime = await runner.resolve({} as BatchAgentResolveRequest);
  const cacheSha256 = sha256Text(
    JSON.stringify({
      contract: "script-analysis/v2",
      sourceSha256: fixture.source.sha256,
      profileSha256,
      outputSchemaSha256,
      runtime: expectedRuntime,
    }),
  );
  expect(document).toMatchObject({
    profileSha256,
    outputSchemaSha256,
    promptSha256,
    inputHashes: {
      source: fixture.source.sha256,
      structure: sha256Text(JSON.stringify(runner.lastRequest!.structure)),
      task: sha256Text(serializeBatchAgentTask(runner.lastRequest!)),
      profile: profileSha256,
      outputSchema: outputSchemaSha256,
      prompt: promptSha256,
      runtime: expectedRuntime.executionFingerprint,
      cache: cacheSha256,
    },
  });

  const output = document.output as { relativePath: string; sha256: string };
  const outputBytes = await readFile(
    join(fixture.packagePath, output.relativePath),
  );
  expect(createHash("sha256").update(outputBytes).digest("hex")).toBe(
    output.sha256,
  );
  const eventText = await readFile(
    join(fixture.packagePath, document.eventsPath as string),
    "utf8",
  );
  const events = eventText
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as { sequence: number; type: string });
  expect(events).toEqual([
    expect.objectContaining({ sequence: 1, type: "started" }),
    expect.objectContaining({ sequence: 2, type: "succeeded" }),
  ]);
  expect(`${await readFile(documentPath, "utf8")}\n${eventText}`).not.toMatch(
    /SECRET_AUDIT_MARKER|指甲抠进岩缝|executablePath|secretValues/u,
  );

  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_audited_project",
  });
  const persistedBeforeReopen = await readFile(documentPath, "utf8");
  const reopened = createProductionEngine({
    agentRunner: new AuditFixtureRunner(),
  });
  openEngines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_audited_project",
    input: { packagePath: fixture.packagePath },
  });
  await reopened.execute({
    type: "project.close",
    commandId: "command_close_reopened_audited_project",
  });
  await expect(readFile(documentPath, "utf8")).resolves.toBe(
    persistedBeforeReopen,
  );
});

test("a live Script Analysis persists its running DAG checkpoint before invoking the Agent", async () => {
  const runner = new AuditFixtureRunner();
  let releaseAgent!: () => void;
  let reportAgentStarted!: () => void;
  runner.runBarrier = new Promise<void>((resolve) => {
    releaseAgent = resolve;
  });
  const agentStarted = new Promise<void>((resolve) => {
    reportAgentStarted = resolve;
  });
  runner.onRunStarted = reportAgentStarted;
  const fixture = await createAuditFixture(runner);

  const execution = fixture.engine.execute({
    type: "production.run",
    commandId: "command_observe_running_dag_checkpoint",
    input: {
      target: { kind: "script_analysis", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });
  try {
    await agentStarted;
    await expect(
      readScriptAnalysisDagNode(fixture.packagePath, fixture.source.id),
    ).resolves.toMatchObject({
      status: "running",
      attempts: 1,
      startedAt: expect.any(String),
      inputHashes: {
        source_sha256: fixture.source.sha256,
        agent_profile_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
        output_schema_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
        runtime_execution_fingerprint: "a".repeat(64),
        contract_version: sha256Text("script-analysis/v2"),
      },
    });
  } finally {
    releaseAgent();
  }
  await expect(execution).resolves.toMatchObject({ status: "accepted" });
});

test.each([
  [
    "provider failure",
    "throw" as const,
    "agent.fixture_failed",
    "script.analysis_failed",
    "script.analysis.failed",
    true,
  ],
  [
    "invalid structured output",
    "invalid" as const,
    "script_analysis.schema_invalid",
    "script_analysis.schema_invalid",
    "script.analysis.invalid",
    true,
  ],
  [
    "semantically invalid structured output",
    "semantic_invalid" as const,
    "script_analysis.semantic_invalid",
    "script_analysis.semantic_invalid",
    "script.analysis.invalid",
    true,
  ],
  [
    "resource-limited structured output",
    "resource_limit" as const,
    "script_analysis.resource_limit",
    "script_analysis.resource_limit",
    "script.analysis.resource_limit",
    false,
  ],
])(
  "a %s persists a redacted failed Agent Run",
  async (
    _label,
    mode,
    thrownCode,
    auditCode,
    expectedMessageKey,
    retryable,
  ) => {
    const runner = new AuditFixtureRunner();
    runner.mode = mode;
    const fixture = await createAuditFixture(runner);

    await expect(
      fixture.engine.execute({
        type: "production.run",
        commandId: `command_run_failed_audit_${mode}`,
        input: {
          target: { kind: "script_analysis", sourceId: fixture.source.id },
          expectedSourceSha256: fixture.source.sha256,
        },
      }),
    ).rejects.toMatchObject({ code: thrownCode, retryable });

    const runFiles = await readdir(join(fixture.packagePath, "agents/runs"));
    const documentFilename = runFiles.find((name) => name.endsWith(".json"));
    expect(documentFilename).toBeDefined();
    const documentPath = join(
      fixture.packagePath,
      "agents/runs",
      documentFilename!,
    );
    const serializedDocument = await readFile(documentPath, "utf8");
    const document = JSON.parse(serializedDocument) as {
      status: string;
      eventsPath: string;
      problem: { code: string; messageKey: string; retryable: boolean };
    };
    expect(document).toMatchObject({
      status: "failed",
      problem: {
        code: auditCode,
        messageKey: expectedMessageKey,
        retryable,
      },
    });
    const eventText = await readFile(
      join(fixture.packagePath, document.eventsPath),
      "utf8",
    );
    expect(
      eventText
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as { type: string }),
    ).toEqual([
      expect.objectContaining({ type: "started" }),
      expect.objectContaining({ type: "failed" }),
    ]);
    expect(`${serializedDocument}\n${eventText}`).not.toContain(
      "SECRET_AUDIT_MARKER",
    );

    const dagNode = await readScriptAnalysisDagNode(
      fixture.packagePath,
      fixture.source.id,
    );
    expect(dagNode).toMatchObject({
      status: "failed",
      attempts: 1,
      problem: {
        code: auditCode,
        messageKey: expectedMessageKey,
        severity: "error",
        retryable,
      },
    });
    await expect(
      fixture.engine.inspect({
        type: "source.analysis",
        input: { sourceId: fixture.source.id },
      }),
    ).resolves.toMatchObject({
      status: "failed",
      analysis: null,
      problem: { code: auditCode, retryable },
    });

    await fixture.engine.execute({
      type: "project.close",
      commandId: `command_close_failed_audit_${mode}`,
    });
    const reopened = createProductionEngine({ agentRunner: runner });
    openEngines.push(reopened);
    await reopened.execute({
      type: "project.open",
      commandId: `command_reopen_failed_audit_${mode}`,
      input: { packagePath: fixture.packagePath },
    });
    await expect(
      reopened.inspect({
        type: "source.analysis",
        input: { sourceId: fixture.source.id },
      }),
    ).resolves.toMatchObject({
      status: "failed",
      problem: {
        code: auditCode,
        messageKey: expectedMessageKey,
        retryable,
      },
    });
  },
);

test("invalid or untrusted provider usage is omitted from the Agent Run audit", async () => {
  const runner = new AuditFixtureRunner();
  runner.invalidUsage = true;
  const fixture = await createAuditFixture(runner);

  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_run_invalid_usage_audit",
    input: {
      target: { kind: "script_analysis", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });

  const documentFilename = (
    await readdir(join(fixture.packagePath, "agents/runs"))
  ).find((name) => name.endsWith(".json"));
  const documentText = await readFile(
    join(fixture.packagePath, "agents/runs", documentFilename!),
    "utf8",
  );
  const document = JSON.parse(documentText) as AgentRunDocument;
  expect(document.usage).toBeUndefined();
  const eventText = await readFile(
    join(fixture.packagePath, document.eventsPath),
    "utf8",
  );
  expect(`${documentText}\n${eventText}`).not.toContain("SECRET_AUDIT_MARKER");
});

test("a repeated failed Script Analysis forms one explicit retry chain", async () => {
  const runner = new AuditFixtureRunner();
  runner.mode = "invalid";
  const fixture = await createAuditFixture(runner);

  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_run_failed_retry_origin",
      input: {
        target: { kind: "script_analysis", sourceId: fixture.source.id },
        expectedSourceSha256: fixture.source.sha256,
      },
    }),
  ).rejects.toMatchObject({ code: "script_analysis.schema_invalid" });
  runner.mode = "valid";
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_run_successful_retry",
    input: {
      target: { kind: "script_analysis", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });

  const filenames = (
    await readdir(join(fixture.packagePath, "agents/runs"))
  ).filter((name) => name.endsWith(".json"));
  expect(filenames).toHaveLength(2);
  const documents = await Promise.all(
    filenames.map(
      async (filename) =>
        JSON.parse(
          await readFile(
            join(fixture.packagePath, "agents/runs", filename),
            "utf8",
          ),
        ) as AgentRunDocument,
    ),
  );
  const failed = documents.find((document) => document.status === "failed");
  const succeeded = documents.find(
    (document) => document.status === "succeeded",
  );
  expect(failed).toMatchObject({ attempt: 1 });
  expect(succeeded).toMatchObject({
    attempt: 2,
    retryOfRunId: failed?.id,
  });
});

test("a retry remains ordered when the wall clock moves backwards", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-07-28T00:02:00.000Z"));
    const runner = new AuditFixtureRunner();
    runner.mode = "invalid";
    const fixture = await createAuditFixture(runner);

    await expect(
      fixture.engine.execute({
        type: "production.run",
        commandId: "command_run_before_clock_rollback",
        input: {
          target: { kind: "script_analysis", sourceId: fixture.source.id },
          expectedSourceSha256: fixture.source.sha256,
        },
      }),
    ).rejects.toMatchObject({ code: "script_analysis.schema_invalid" });

    vi.setSystemTime(new Date("2026-07-28T00:01:00.000Z"));
    runner.mode = "valid";
    await expect(
      fixture.engine.execute({
        type: "production.run",
        commandId: "command_retry_after_clock_rollback",
        input: {
          target: { kind: "script_analysis", sourceId: fixture.source.id },
          expectedSourceSha256: fixture.source.sha256,
        },
      }),
    ).resolves.toMatchObject({ status: "accepted" });

    const documents = await readAgentRunDocuments(fixture.packagePath);
    const first = documents.find(({ attempt }) => attempt === 1);
    const retry = documents.find(({ attempt }) => attempt === 2);
    expect(first).toMatchObject({
      status: "failed",
      finishedAt: "2026-07-28T00:02:00.000Z",
    });
    expect(retry).toMatchObject({
      status: "succeeded",
      retryOfRunId: first?.id,
      startedAt: "2026-07-28T00:02:00.000Z",
      finishedAt: "2026-07-28T00:02:00.000Z",
    });
  } finally {
    vi.useRealTimers();
  }
});

test("a succeeded but unactivated Agent Run is reused without another Agent call", async () => {
  const runner = new AuditFixtureRunner();
  const fixture = await createAuditFixture(runner);
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_run_before_activation_recovery",
    input: {
      target: { kind: "script_analysis", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_activation_recovery",
  });

  const manifestPath = join(fixture.packagePath, "project.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    sources: Array<Record<string, unknown>>;
  };
  delete manifest.sources[0]!.analysisPath;
  delete manifest.sources[0]!.analysisCacheKey;
  delete manifest.sources[0]!.analysisConfigurationKey;
  await writeFile(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  const runFilename = (
    await readdir(join(fixture.packagePath, "agents/runs"))
  ).find((name) => name.endsWith(".json"))!;
  const terminalRun = JSON.parse(
    await readFile(
      join(fixture.packagePath, "agents/runs", runFilename),
      "utf8",
    ),
  ) as AgentRunDocument;
  const dagStore = new DagStateStore();
  await dagStore.invalidateScriptAnalysis(
    fixture.packagePath,
    fixture.projectId,
    fixture.source.id,
    fixture.source.sha256,
  );
  await dagStore.markScriptAnalysisRunning(
    fixture.packagePath,
    fixture.projectId,
    fixture.source.id,
    {
      source_sha256: terminalRun.inputHashes.source!,
      agent_profile_sha256: terminalRun.inputHashes.profile!,
      output_schema_sha256: terminalRun.inputHashes.outputSchema!,
      runtime_execution_fingerprint: terminalRun.inputHashes.runtime!,
      contract_version: terminalRun.inputHashes.contract!,
    },
  );

  const reopenOperations = new Map<string, number>();
  const projectStore = new ProjectStore({
    onReopenOperation: (operation, count) => {
      reopenOperations.set(
        operation,
        (reopenOperations.get(operation) ?? 0) + count,
      );
    },
  });
  const reopened = createProductionEngine({ agentRunner: runner, projectStore });
  openEngines.push(reopened);
  await reopened.execute({
    type: "project.open",
    commandId: "command_open_for_activation_recovery",
    input: { packagePath: fixture.packagePath },
  });
  expect(reopenOperations).toEqual(
    new Map([
      ["runs.scan", 1],
      ["run.indexed", 1],
      ["run.lookup", 1],
    ]),
  );
  await expect(
    reopened.inspect({
      type: "source.analysis",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({ status: "complete" });
  await expect(
    readScriptAnalysisDagNode(fixture.packagePath, fixture.source.id),
  ).resolves.toMatchObject({ status: "succeeded", attempts: 2 });
  await reopened.execute({
    type: "production.run",
    commandId: "command_recover_unactivated_success",
    input: {
      target: { kind: "script_analysis", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });

  expect(runner.runCount).toBe(1);
  await expect(
    reopened.inspect({
      type: "source.analysis",
      input: { sourceId: fixture.source.id },
    }),
  ).resolves.toMatchObject({ status: "complete" });
  const runFiles = await readdir(join(fixture.packagePath, "agents/runs"));
  expect(runFiles.filter((name) => name.endsWith(".json"))).toHaveLength(1);
});

test("a cancelled Script Analysis records a non-retryable cancelled run", async () => {
  const runner = new AuditFixtureRunner();
  runner.mode = "cancel";
  const fixture = await createAuditFixture(runner);

  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_run_cancelled_audit",
      input: {
        target: { kind: "script_analysis", sourceId: fixture.source.id },
        expectedSourceSha256: fixture.source.sha256,
      },
    }),
  ).rejects.toMatchObject({
    code: "agent.batch_cancelled",
    retryable: false,
  });

  const documentFilename = (
    await readdir(join(fixture.packagePath, "agents/runs"))
  ).find((name) => name.endsWith(".json"));
  const document = JSON.parse(
    await readFile(
      join(fixture.packagePath, "agents/runs", documentFilename!),
      "utf8",
    ),
  ) as AgentRunDocument;
  expect(document).toMatchObject({
    status: "cancelled",
    problem: {
      code: "agent.batch_cancelled",
      messageKey: "script.analysis.cancelled",
      retryable: false,
    },
  });
  const events = (
    await readFile(join(fixture.packagePath, document.eventsPath), "utf8")
  )
    .trimEnd()
    .split("\n")
    .map((line) => (JSON.parse(line) as { type: string }).type);
  expect(events).toEqual(["started", "cancelled"]);
});

test("opening a Project records an interrupted running Agent Run exactly once", async () => {
  const fixture = await createAuditFixture(new AuditFixtureRunner());
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_interrupted_audit_fixture",
  });
  const runId = "agent_run_interrupted_fixture";
  const startedAt = "2026-07-28T00:00:00.000Z";
  const eventsPath = `agents/runs/${runId}.events.jsonl`;
  const runningDocument: AgentRunDocument = {
    schemaVersion: 2,
    id: runId,
    projectId: fixture.projectId,
    sourceId: fixture.source.id,
    profileId: "agent_profile_script_editor",
    role: "script_editor",
    attempt: 1,
    status: "running",
    startedAt,
    profileSha256: "a".repeat(64),
    outputSchemaSha256: "b".repeat(64),
    promptSha256: "c".repeat(64),
    runner: {
      kind: "codex",
      installationId: "cli_installation_codex_audit_fixture",
      version: "1.2.3",
      adapterVersion: "fixture-audit/v1",
      executionFingerprint: "d".repeat(64),
      argumentsRedacted: [],
    },
    model: "fixture-audit-model",
    skills: [],
    inputHashes: {
      source: fixture.source.sha256,
      profile: "a".repeat(64),
      outputSchema: "b".repeat(64),
      runtime: "d".repeat(64),
      contract: "e".repeat(64),
    },
    eventsPath,
    secretSlotIds: [],
  };
  const documentPath = join(
    fixture.packagePath,
    "agents/runs",
    `${runId}.json`,
  );
  await writeFile(documentPath, serializeAgentRunDocument(runningDocument));
  await writeFile(
    join(fixture.packagePath, eventsPath),
    serializeAgentRunEvent({
      schemaVersion: 2,
      runId,
      sequence: 1,
      type: "started",
      occurredAt: startedAt,
    }),
  );

  const reopen = async (commandSuffix: string) => {
    const engine = createProductionEngine({
      agentRunner: new AuditFixtureRunner(),
    });
    openEngines.push(engine);
    await engine.execute({
      type: "project.open",
      commandId: `command_recover_interrupted_audit_${commandSuffix}`,
      input: { packagePath: fixture.packagePath },
    });
    await engine.execute({
      type: "project.close",
      commandId: `command_close_recovered_audit_${commandSuffix}`,
    });
  };
  await reopen("first");
  const recoveredDocument = JSON.parse(
    await readFile(documentPath, "utf8"),
  ) as AgentRunDocument;
  const recoveredEvents = await readFile(
    join(fixture.packagePath, eventsPath),
    "utf8",
  );
  expect(recoveredDocument).toMatchObject({
    status: "cancelled",
    finishedAt: expect.any(String),
    problem: {
      code: "agent.run_interrupted",
      messageKey: "script.analysis.interrupted",
      retryable: true,
    },
  });
  expect(
    recoveredEvents
      .trimEnd()
      .split("\n")
      .map((line) => (JSON.parse(line) as { type: string }).type),
  ).toEqual(["started", "interrupted"]);
  await expect(
    readScriptAnalysisDagNode(fixture.packagePath, fixture.source.id),
  ).resolves.toMatchObject({
    status: "failed",
    attempts: 1,
    problem: {
      code: "agent.run_interrupted",
      messageKey: "script.analysis.interrupted",
      severity: "error",
      retryable: true,
    },
  });

  await reopen("second");
  await expect(readFile(documentPath, "utf8")).resolves.toBe(
    serializeAgentRunDocument(recoveredDocument),
  );
  await expect(
    readFile(join(fixture.packagePath, eventsPath), "utf8"),
  ).resolves.toBe(recoveredEvents);
});

async function createAuditFixture(runner: AuditFixtureRunner) {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agent-audit-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "Agent 审计.staticcomic");
  const sourcePath = join(
    process.cwd(),
    "tests/fixtures/fanren-script-sample.txt",
  );
  const engine = createProductionEngine({ agentRunner: runner });
  openEngines.push(engine);
  await engine.execute({
    type: "project.create",
    commandId: "command_create_agent_audit_project",
    input: {
      packagePath,
      title: "Agent 审计",
      primaryAspectRatio: "9:16",
    },
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_agent_audit_source",
    input: {
      sourcePath,
      expectedProjectRevision: project.revision,
    },
  });
  const sources = await engine.inspect({ type: "project.sources" });
  return {
    engine,
    packagePath,
    projectId: project.project.id,
    source: sources.sources[0]!,
  };
}

async function readAgentRunDocuments(
  packagePath: string,
): Promise<AgentRunDocument[]> {
  const filenames = (await readdir(join(packagePath, "agents/runs"))).filter(
    (name) => name.endsWith(".json"),
  );
  return Promise.all(
    filenames.map(
      async (filename) =>
        JSON.parse(
          await readFile(join(packagePath, "agents/runs", filename), "utf8"),
        ) as AgentRunDocument,
    ),
  );
}

class AuditFixtureRunner implements BatchAgentRunner {
  mode:
    | "valid"
    | "invalid"
    | "resource_limit"
    | "semantic_invalid"
    | "throw"
    | "cancel" = "valid";
  runCount = 0;
  invalidUsage = false;
  lastRequest: BatchAgentRunRequest | null = null;
  onRunStarted?: () => void;
  runBarrier?: Promise<void>;

  async resolve(_request: BatchAgentResolveRequest) {
    return {
      kind: "codex" as const,
      installationId: "cli_installation_codex_audit_fixture",
      version: "1.2.3",
      model: "fixture-audit-model",
      adapterVersion: "fixture-audit/v1",
      executionFingerprint: "a".repeat(64),
    };
  }

  async run(request: BatchAgentRunRequest) {
    this.runCount += 1;
    this.lastRequest = request;
    this.onRunStarted?.();
    await this.runBarrier;
    if (this.mode === "throw") {
      throw Object.assign(new Error("SECRET_AUDIT_MARKER provider output"), {
        code: "agent.fixture_failed",
        retryable: true,
      });
    }
    if (this.mode === "cancel") {
      throw Object.assign(new Error("SECRET_AUDIT_MARKER cancelled"), {
        code: "agent.batch_cancelled",
        retryable: false,
      });
    }
    if (this.mode === "invalid") {
      return {
        structuredOutput: {
          raw: "SECRET_AUDIT_MARKER invalid structured output",
        },
        usage: { inputTokens: 101, cachedInputTokens: 23, outputTokens: 47 },
      };
    }
    const narrationUnits = request.structure.sections.map((section, index) => ({
      id: `narration_unit_${index + 1}`,
      text: section.content,
      kind: section.content.includes("“")
        ? ("dialogue" as const)
        : ("sentence" as const),
      sourceSpan: section.sourceSpan,
    }));
    const structuredOutput = {
        schemaVersion: 2,
        sourceId:
          this.mode === "semantic_invalid"
            ? "source_unrelated"
            : request.source.id,
        sourceSha256: request.source.sha256,
        agentRunId: request.runId,
        sections: request.structure.sections,
        narrationText: request.structure.narrationText,
        narrationUnits,
        storyBeats: request.structure.sections.map((section, index) => ({
          id: `story_beat_${index + 1}`,
          summary: section.content.slice(0, 24),
          kind:
            section.kind === "ending_hook"
              ? ("ending_hook" as const)
              : ("setup" as const),
          sourceSpan: section.sourceSpan,
          importance: 0.8,
        })),
        boundaryCandidates: [
          {
            id: "boundary_1",
            afterNarrationUnitId: narrationUnits.at(-1)!.id,
            storyCompleteness: 1,
            reason: "正文形成完整结束",
          },
        ],
        protagonistCandidates: [],
        ...(this.mode === "resource_limit"
          ? { warnings: new Array(1_025).fill("提醒") }
          : {}),
      };
    return {
      structuredOutput,
      usage: this.invalidUsage
        ? {
            inputTokens: -1,
            cachedInputTokens: 1.5,
            outputTokens: Number.POSITIVE_INFINITY,
            providerCost: Number.NaN,
            currency: "SECRET_AUDIT_MARKER",
          }
        : { inputTokens: 101, cachedInputTokens: 23, outputTokens: 47 },
    };
  }
}

function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function readScriptAnalysisDagNode(
  packagePath: string,
  sourceId: string,
): Promise<Record<string, unknown>> {
  const state = JSON.parse(
    await readFile(join(packagePath, "dag/state.json"), "utf8"),
  ) as { nodes: Array<Record<string, unknown>> };
  const node = state.nodes.find(
    (candidate) =>
      candidate.type === "script.analyze" &&
      (candidate.scope as { sourceId?: string }).sourceId === sourceId,
  );
  if (node === undefined) {
    throw new Error("Expected the Source Script Analysis DAG node.");
  }
  return node;
}

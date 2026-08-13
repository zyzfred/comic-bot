import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  DagStateStore,
  type DagCharacterDesignInputHashes,
  type DagEpisodeBgmAuthority,
  type DagEpisodeStoryboardAuthority,
  type DagImageGenerationCheckpoint,
  type DagImageGenerationInputHashes,
  type DagImageSelectionInputHashes,
  type DagNarrationAlignmentInputHashes,
  type DagPromptCompilationInputHashes,
  type DagStateDocument,
  type DagStoryboardInputHashes,
  type DagVideoRenderCheckpoint,
  type DagVideoRenderInputHashes,
} from "../../src/project-store/dag-state-store";
import type { NarrationGenerationCheckpoint } from "../../src/shared/narration-production-contract";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("create atomically persists one canonical empty DAG snapshot", async () => {
  const packagePath = await createProjectPackage();
  const store = new DagStateStore({
    now: () => "2026-07-28T01:00:00.000Z",
  });
  const expected = {
    schemaVersion: 1 as const,
    graphVersion: "static-comic-production-v1",
    projectId: "project_dag_fixture",
    revision: 1,
    updatedAt: "2026-07-28T01:00:00.000Z",
    nodes: [],
    pendingInteractions: [],
  };

  await expect(store.create(packagePath, expected.projectId)).resolves.toEqual(
    expected,
  );
  const statePath = join(packagePath, "dag/state.json");
  await expect(readFile(statePath, "utf8")).resolves.toBe(
    canonicalJson(expected),
  );
  const bytesBeforeRepeat = await readFile(statePath);

  await expect(store.create(packagePath, expected.projectId)).resolves.toEqual(
    expected,
  );
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
  await expect(
    store.create(packagePath, "project_other"),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
});

test("inspection started after a mutation observes its committed authority", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = ["2026-07-28T01:00:00.000Z", "2026-07-28T01:01:00.000Z"];
  const store = new DagStateStore({ now: () => timestamps.shift()! });
  const projectId = "project_dag_fixture";
  await store.create(packagePath, projectId);

  const mutation = store.registerSource(
    packagePath,
    projectId,
    "source_linearized_inspection",
    "a".repeat(64),
  );
  const inspection = store.inspect(packagePath, projectId);
  const [committed, inspected] = await Promise.all([mutation, inspection]);

  expect(inspected).toEqual(committed);
  expect(inspected.revision).toBe(2);
});

test("mutation started during an inspection waits for that reader", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = ["2026-07-28T01:00:00.000Z", "2026-07-28T01:01:00.000Z"];
  let gateNextRead = false;
  let markReadStarted!: () => void;
  let releaseRead!: () => void;
  const readStarted = new Promise<void>((resolve) => {
    markReadStarted = resolve;
  });
  const readReleased = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const store = new DagStateStore({
    now: () => timestamps.shift()!,
    onOperation: async (operation) => {
      if (operation !== "dag.read" || !gateNextRead) return;
      gateNextRead = false;
      markReadStarted();
      await readReleased;
    },
  });
  const projectId = "project_dag_fixture";
  await store.create(packagePath, projectId);

  gateNextRead = true;
  let inspectionSettled = false;
  const inspection = store.inspect(packagePath, projectId).finally(() => {
    inspectionSettled = true;
  });
  await readStarted;
  let mutationSettled = false;
  const mutation = store
    .registerSource(
      packagePath,
      projectId,
      "source_reader_first",
      "b".repeat(64),
    )
    .finally(() => {
      mutationSettled = true;
    });
  await new Promise<void>((resolve) => setImmediate(resolve));

  const inspectionSettledBeforeRelease = inspectionSettled;
  const mutationSettledBeforeRelease = mutationSettled;
  releaseRead();
  const [inspected, committed] = await Promise.all([inspection, mutation]);

  expect(inspectionSettledBeforeRelease).toBe(false);
  expect(mutationSettledBeforeRelease).toBe(false);
  expect(inspected).toMatchObject({ revision: 1 });
  expect(committed).toMatchObject({ revision: 2 });
});

test("registerSource creates one analysis node and its direct per-Source dependants", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = [
    "2026-07-28T01:00:00.000Z",
    "2026-07-28T01:01:00.000Z",
    "2026-07-28T01:02:00.000Z",
  ];
  const store = new DagStateStore({ now: () => timestamps.shift()! });
  const projectId = "project_dag_fixture";
  const sourceId = "source_dag_fixture";
  const sourceHash = "a".repeat(64);
  await store.create(packagePath, projectId);

  const registered = await store.registerSource(
    packagePath,
    projectId,
    sourceId,
    sourceHash,
  );

  expect(registered).toEqual({
    schemaVersion: 1,
    graphVersion: "static-comic-production-v1",
    projectId,
    revision: 2,
    updatedAt: "2026-07-28T01:01:00.000Z",
    pendingInteractions: [],
    nodes: [
      {
        id: `node_script_analyze_${sourceId}`,
        type: "script.analyze",
        version: 1,
        scope: { projectId, sourceId },
        dependencies: [],
        status: "ready",
        executor: "agent",
        resourceClass: "agent",
        inputHashes: { source_sha256: sourceHash },
        outputs: [],
        attempts: 0,
        maxAttempts: 10_000,
      },
      {
        id: `node_characters_extract_${sourceId}`,
        type: "characters.extract",
        version: 1,
        scope: { projectId, sourceId },
        dependencies: [`node_script_analyze_${sourceId}`],
        status: "pending",
        executor: "agent",
        resourceClass: "agent",
        inputHashes: {},
        outputs: [],
        attempts: 0,
        maxAttempts: 3,
      },
      {
        id: `node_narration_synthesize_${sourceId}`,
        type: "narration.synthesize",
        version: 1,
        scope: { projectId, sourceId },
        dependencies: [`node_script_analyze_${sourceId}`],
        status: "pending",
        executor: "external",
        resourceClass: "tts",
        inputHashes: {},
        outputs: [],
        attempts: 0,
        maxAttempts: 3,
      },
    ],
  });
  const statePath = join(packagePath, "dag/state.json");
  const bytesBeforeRepeat = await readFile(statePath);

  await expect(
    store.registerSource(packagePath, projectId, sourceId, sourceHash),
  ).resolves.toEqual(registered);
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
  await expect(
    store.registerSource(packagePath, projectId, sourceId, "b".repeat(64)),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
});

test("registerSources registers one validated batch with one revision and one atomic write", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = [
    "2026-07-28T01:00:00.000Z",
    "2026-07-28T01:01:00.000Z",
    "2026-07-28T01:02:00.000Z",
  ];
  const operations: Array<[string, number]> = [];
  const store = new DagStateStore({
    now: () => timestamps.shift()!,
    onOperation: (operation, count) => operations.push([operation, count]),
  });
  const projectId = "project_dag_fixture";
  const sources = [
    { sourceId: "source_bulk_a", sourceHash: "a".repeat(64) },
    { sourceId: "source_bulk_b", sourceHash: "b".repeat(64) },
    { sourceId: "source_bulk_c", sourceHash: "c".repeat(64) },
  ] as const;
  await store.create(packagePath, projectId);

  const registered = await store.registerSources(
    packagePath,
    projectId,
    sources,
  );

  expect(registered).toMatchObject({
    revision: 2,
    updatedAt: "2026-07-28T01:01:00.000Z",
  });
  expect(registered.nodes).toHaveLength(9);
  expect(new Set(registered.nodes.map(({ id }) => id)).size).toBe(9);
  for (const source of sources) {
    expect(
      registered.nodes.filter(
        ({ scope }) => scope.sourceId === source.sourceId,
      ),
    ).toMatchObject([
      {
        id: `node_script_analyze_${source.sourceId}`,
        inputHashes: { source_sha256: source.sourceHash },
      },
      { id: `node_characters_extract_${source.sourceId}` },
      { id: `node_narration_synthesize_${source.sourceId}` },
    ]);
  }
  expect(operations.filter(([operation]) => operation === "dag.write")).toEqual(
    [["dag.write", 1]],
  );
  const statePath = join(packagePath, "dag/state.json");
  const bytesAfterBatch = await readFile(statePath);

  await expect(
    store.registerSources(packagePath, projectId, sources),
  ).resolves.toEqual(registered);
  await expect(readFile(statePath)).resolves.toEqual(bytesAfterBatch);
  expect(operations.filter(([operation]) => operation === "dag.write")).toEqual(
    [["dag.write", 1]],
  );
});

test("registerSources rejects duplicate or conflicting source hashes without partially persisting the batch", async () => {
  const packagePath = await createProjectPackage();
  const store = new DagStateStore({
    now: () => "2026-07-28T01:00:00.000Z",
  });
  const projectId = "project_dag_fixture";
  const sourceId = "source_bulk_existing";
  const sourceHash = "a".repeat(64);
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  const statePath = join(packagePath, "dag/state.json");
  const bytesBeforeFailure = await readFile(statePath);

  await expect(
    store.registerSources(packagePath, projectId, [
      { sourceId: "source_bulk_new", sourceHash: "b".repeat(64) },
      { sourceId, sourceHash: "c".repeat(64) },
    ]),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeFailure);

  await expect(
    store.registerSources(packagePath, projectId, [
      { sourceId: "source_bulk_duplicate", sourceHash: "d".repeat(64) },
      { sourceId: "source_bulk_duplicate", sourceHash: "d".repeat(64) },
    ]),
  ).rejects.toMatchObject({ code: "dag_state.invalid" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeFailure);

  await expect(
    store.registerSources(packagePath, projectId, [
      { sourceId: "source_bulk_bad_hash", sourceHash: "not-a-sha256" },
    ]),
  ).rejects.toMatchObject({ code: "dag_state.invalid" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeFailure);
});

test("registerSources rejects an incomplete existing source node group without repairing authority implicitly", async () => {
  const packagePath = await createProjectPackage();
  const store = new DagStateStore({
    now: () => "2026-07-28T01:00:00.000Z",
  });
  const projectId = "project_dag_fixture";
  const sourceId = "source_bulk_incomplete";
  const sourceHash = "a".repeat(64);
  const created = await store.create(packagePath, projectId);
  const statePath = join(packagePath, "dag/state.json");
  const incomplete = {
    ...created,
    nodes: [
      {
        id: `node_script_analyze_${sourceId}`,
        type: "script.analyze",
        version: 1,
        scope: { projectId, sourceId },
        dependencies: [],
        status: "ready",
        executor: "agent",
        resourceClass: "agent",
        inputHashes: { source_sha256: sourceHash },
        outputs: [],
        attempts: 0,
        maxAttempts: 10_000,
      },
    ],
  };
  await writeFile(statePath, canonicalJson(incomplete), "utf8");
  const bytesBeforeFailure = await readFile(statePath);

  await expect(
    store.registerSources(packagePath, projectId, [{ sourceId, sourceHash }]),
  ).rejects.toMatchObject({ code: "dag_state.invalid" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeFailure);
});

test("markScriptAnalysisRunning persists one attempt without readying dependants", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = [
    "2026-07-28T01:00:00.000Z",
    "2026-07-28T01:01:00.000Z",
    "2026-07-28T01:02:00.000Z",
  ];
  const store = new DagStateStore({ now: () => timestamps.shift()! });
  const projectId = "project_dag_fixture";
  const sourceId = "source_dag_fixture";
  const sourceHash = "a".repeat(64);
  const inputHashes = scriptAnalysisInputHashes(sourceHash);
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);

  const running = await store.markScriptAnalysisRunning(
    packagePath,
    projectId,
    sourceId,
    inputHashes,
  );

  expect(running).toMatchObject({
    revision: 3,
    updatedAt: "2026-07-28T01:02:00.000Z",
    nodes: [
      {
        id: `node_script_analyze_${sourceId}`,
        status: "running",
        inputHashes,
        cacheKey: expect.stringMatching(/^[a-f0-9]{64}$/u),
        outputs: [],
        attempts: 1,
        startedAt: "2026-07-28T01:02:00.000Z",
      },
      {
        id: `node_characters_extract_${sourceId}`,
        status: "pending",
        inputHashes: {},
      },
      {
        id: `node_narration_synthesize_${sourceId}`,
        status: "pending",
        inputHashes: {},
      },
    ],
  });
  expect(running.nodes[0]).not.toHaveProperty("finishedAt");
  expect(running.nodes[0]).not.toHaveProperty("problem");
  const statePath = join(packagePath, "dag/state.json");
  const bytesBeforeRepeat = await readFile(statePath);

  await expect(
    store.markScriptAnalysisRunning(
      packagePath,
      projectId,
      sourceId,
      inputHashes,
    ),
  ).resolves.toEqual(running);
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
  await expect(
    store.markScriptAnalysisRunning(packagePath, projectId, sourceId, {
      ...inputHashes,
      agent_profile_sha256: "9".repeat(64),
    }),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
});

test("markScriptAnalysisFailed persists one allowlisted terminal problem for the running attempt", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = [
    "2026-07-28T01:00:00.000Z",
    "2026-07-28T01:01:00.000Z",
    "2026-07-28T01:02:00.000Z",
    "2026-07-28T01:03:00.000Z",
  ];
  const store = new DagStateStore({ now: () => timestamps.shift()! });
  const projectId = "project_dag_fixture";
  const sourceId = "source_dag_fixture";
  const sourceHash = "a".repeat(64);
  const problem = {
    code: "agent.batch_timed_out",
    messageKey: "script.analysis.failed",
    severity: "error" as const,
    retryable: true,
  };
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  const statePath = join(packagePath, "dag/state.json");
  const bytesBeforeRunning = await readFile(statePath);

  await expect(
    store.markScriptAnalysisFailed(packagePath, projectId, sourceId, problem),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRunning);

  await store.markScriptAnalysisRunning(
    packagePath,
    projectId,
    sourceId,
    scriptAnalysisInputHashes(sourceHash),
  );
  const failed = await store.markScriptAnalysisFailed(
    packagePath,
    projectId,
    sourceId,
    problem,
  );

  expect(failed).toMatchObject({
    revision: 4,
    updatedAt: "2026-07-28T01:03:00.000Z",
    nodes: [
      {
        id: `node_script_analyze_${sourceId}`,
        status: "failed",
        outputs: [],
        attempts: 1,
        startedAt: "2026-07-28T01:02:00.000Z",
        finishedAt: "2026-07-28T01:03:00.000Z",
        problem,
      },
      {
        id: `node_characters_extract_${sourceId}`,
        status: "pending",
        inputHashes: {},
      },
      {
        id: `node_narration_synthesize_${sourceId}`,
        status: "pending",
        inputHashes: {},
      },
    ],
  });
  const bytesBeforeRepeat = await readFile(statePath);

  await expect(
    store.markScriptAnalysisFailed(packagePath, projectId, sourceId, problem),
  ).resolves.toEqual(failed);
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
  await expect(
    store.markScriptAnalysisFailed(packagePath, projectId, sourceId, {
      ...problem,
      retryable: false,
    }),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(
    store.markScriptAnalysisFailed(packagePath, projectId, sourceId, {
      code: "provider.secret_leaked",
      messageKey: "provider.secret_leaked",
      severity: "error",
      retryable: false,
      detailsRedacted: { rawException: "must not persist" },
    }),
  ).rejects.toMatchObject({ code: "dag_state.invalid" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
});

test("markScriptAnalysisCancelled terminates the running attempt without increasing attempts", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = [
    "2026-07-28T01:00:00.000Z",
    "2026-07-28T01:01:00.000Z",
    "2026-07-28T01:02:00.000Z",
    "2026-07-28T01:03:00.000Z",
  ];
  const store = new DagStateStore({ now: () => timestamps.shift()! });
  const projectId = "project_dag_fixture";
  const sourceId = "source_dag_fixture";
  const sourceHash = "a".repeat(64);
  const inputHashes = scriptAnalysisInputHashes(sourceHash);
  const problem = {
    code: "agent.batch_cancelled",
    messageKey: "script.analysis.cancelled",
    severity: "error" as const,
    retryable: false,
  };
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  await store.markScriptAnalysisRunning(
    packagePath,
    projectId,
    sourceId,
    inputHashes,
  );

  const cancelled = await store.markScriptAnalysisCancelled(
    packagePath,
    projectId,
    sourceId,
    problem,
  );

  expect(cancelled).toMatchObject({
    revision: 4,
    updatedAt: "2026-07-28T01:03:00.000Z",
    nodes: [
      {
        id: `node_script_analyze_${sourceId}`,
        status: "cancelled",
        inputHashes,
        outputs: [],
        attempts: 1,
        startedAt: "2026-07-28T01:02:00.000Z",
        finishedAt: "2026-07-28T01:03:00.000Z",
        problem,
      },
      {
        id: `node_characters_extract_${sourceId}`,
        status: "pending",
        inputHashes: {},
      },
      {
        id: `node_narration_synthesize_${sourceId}`,
        status: "pending",
        inputHashes: {},
      },
    ],
  });
  const statePath = join(packagePath, "dag/state.json");
  const bytesBeforeRepeat = await readFile(statePath);

  await expect(
    store.markScriptAnalysisCancelled(
      packagePath,
      projectId,
      sourceId,
      problem,
    ),
  ).resolves.toEqual(cancelled);
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
});

test.each(["running", "failed"] as const)(
  "markScriptAnalysisRecovered publishes a persisted result from %s without adding an attempt",
  async (terminalStatus) => {
    const packagePath = await createProjectPackage();
    const timestamps = [
      "2026-07-28T01:00:00.000Z",
      "2026-07-28T01:01:00.000Z",
      "2026-07-28T01:02:00.000Z",
      "2026-07-28T01:03:00.000Z",
      "2026-07-28T01:04:00.000Z",
    ];
    const store = new DagStateStore({ now: () => timestamps.shift()! });
    const projectId = "project_dag_fixture";
    const sourceId = `source_recovered_${terminalStatus}`;
    const sourceHash = "a".repeat(64);
    const inputHashes = scriptAnalysisInputHashes(sourceHash);
    const output = {
      name: "script_analysis",
      artifactId: `artifact_script_analysis_${sourceId}`,
      sha256: "c".repeat(64),
    };
    await store.create(packagePath, projectId);
    await store.registerSource(packagePath, projectId, sourceId, sourceHash);
    await store.markScriptAnalysisRunning(
      packagePath,
      projectId,
      sourceId,
      inputHashes,
    );
    if (terminalStatus === "failed") {
      await store.markScriptAnalysisFailed(packagePath, projectId, sourceId, {
        code: "agent.batch_timed_out",
        messageKey: "script.analysis.failed",
        severity: "error",
        retryable: true,
      });
    }
    const statePath = join(packagePath, "dag/state.json");
    const bytesBeforeFingerprintConflict = await readFile(statePath);

    await expect(
      store.markScriptAnalysisRecovered(
        packagePath,
        projectId,
        sourceId,
        {
          ...inputHashes,
          runtime_execution_fingerprint: "9".repeat(64),
        },
        output,
      ),
    ).rejects.toMatchObject({ code: "dag_state.conflict" });
    await expect(readFile(statePath)).resolves.toEqual(
      bytesBeforeFingerprintConflict,
    );

    const recovered = await store.markScriptAnalysisRecovered(
      packagePath,
      projectId,
      sourceId,
      inputHashes,
      output,
    );

    expect(recovered).toMatchObject({
      revision: terminalStatus === "running" ? 4 : 5,
      updatedAt:
        terminalStatus === "running"
          ? "2026-07-28T01:03:00.000Z"
          : "2026-07-28T01:04:00.000Z",
      nodes: [
        {
          id: `node_script_analyze_${sourceId}`,
          status: "succeeded",
          inputHashes,
          outputs: [output],
          attempts: 1,
          startedAt: "2026-07-28T01:02:00.000Z",
          finishedAt:
            terminalStatus === "running"
              ? "2026-07-28T01:03:00.000Z"
              : "2026-07-28T01:04:00.000Z",
        },
        {
          id: `node_characters_extract_${sourceId}`,
          status: "ready",
          inputHashes: { analysis: output.sha256 },
        },
        {
          id: `node_narration_synthesize_${sourceId}`,
          status: "ready",
          inputHashes: { analysis: output.sha256 },
        },
      ],
    });
    expect(recovered.nodes[0]).not.toHaveProperty("problem");
    const bytesBeforeRepeat = await readFile(statePath);

    await expect(
      store.markScriptAnalysisRecovered(
        packagePath,
        projectId,
        sourceId,
        inputHashes,
        output,
      ),
    ).resolves.toEqual(recovered);
    await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
  },
);

test("markScriptAnalysisSucceeded completes a running attempt without counting it twice", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = [
    "2026-07-28T01:00:00.000Z",
    "2026-07-28T01:01:00.000Z",
    "2026-07-28T01:02:00.000Z",
    "2026-07-28T01:03:00.000Z",
  ];
  const store = new DagStateStore({ now: () => timestamps.shift()! });
  const projectId = "project_dag_fixture";
  const sourceId = "source_dag_fixture";
  const sourceHash = "a".repeat(64);
  const inputHashes = scriptAnalysisInputHashes(sourceHash);
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  await store.markScriptAnalysisRunning(
    packagePath,
    projectId,
    sourceId,
    inputHashes,
  );

  const succeeded = await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    sourceId,
    inputHashes,
    {
      name: "script_analysis",
      artifactId: `artifact_script_analysis_${sourceId}`,
      sha256: "c".repeat(64),
    },
  );

  expect(succeeded.nodes[0]).toMatchObject({
    status: "succeeded",
    attempts: 1,
    startedAt: "2026-07-28T01:02:00.000Z",
    finishedAt: "2026-07-28T01:03:00.000Z",
  });
});

test("markScriptAnalysisSucceeded records the output and readies direct dependants once", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = [
    "2026-07-28T01:00:00.000Z",
    "2026-07-28T01:01:00.000Z",
    "2026-07-28T01:02:00.000Z",
  ];
  const store = new DagStateStore({ now: () => timestamps.shift()! });
  const projectId = "project_dag_fixture";
  const sourceId = "source_dag_fixture";
  const sourceHash = "a".repeat(64);
  const inputHashes = scriptAnalysisInputHashes(sourceHash);
  const output = {
    name: "script_analysis",
    artifactId: `artifact_script_analysis_${sourceId}`,
    sha256: "c".repeat(64),
  };
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  const statePath = join(packagePath, "dag/state.json");
  const bytesBeforeInvalidInput = await readFile(statePath);

  await expect(
    store.markScriptAnalysisSucceeded(
      packagePath,
      projectId,
      sourceId,
      { source_sha256: sourceHash },
      output,
    ),
  ).rejects.toMatchObject({ code: "dag_state.invalid" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeInvalidInput);

  const succeeded = await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    sourceId,
    inputHashes,
    output,
  );

  expect(succeeded).toMatchObject({
    revision: 3,
    updatedAt: "2026-07-28T01:02:00.000Z",
    nodes: [
      {
        id: `node_script_analyze_${sourceId}`,
        status: "succeeded",
        inputHashes,
        cacheKey: expect.stringMatching(/^[a-f0-9]{64}$/u),
        outputs: [output],
        attempts: 1,
        finishedAt: "2026-07-28T01:02:00.000Z",
      },
      {
        id: `node_characters_extract_${sourceId}`,
        status: "ready",
        inputHashes: { analysis: output.sha256 },
      },
      {
        id: `node_narration_synthesize_${sourceId}`,
        status: "ready",
        inputHashes: { analysis: output.sha256 },
      },
    ],
  });
  const bytesBeforeRepeat = await readFile(statePath);

  await expect(
    store.markScriptAnalysisSucceeded(
      packagePath,
      projectId,
      sourceId,
      inputHashes,
      output,
    ),
  ).resolves.toEqual(succeeded);
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
  await expect(
    store.markScriptAnalysisSucceeded(
      packagePath,
      projectId,
      sourceId,
      { ...inputHashes, source_sha256: "d".repeat(64) },
      output,
    ),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
});

test("a completed reanalysis readies stale dependants that never produced artifacts", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = [
    "2026-07-28T01:00:00.000Z",
    "2026-07-28T01:01:00.000Z",
    "2026-07-28T01:02:00.000Z",
    "2026-07-28T01:03:00.000Z",
    "2026-07-28T01:04:00.000Z",
    "2026-07-28T01:05:00.000Z",
  ];
  const store = new DagStateStore({ now: () => timestamps.shift()! });
  const projectId = "project_dag_fixture";
  const sourceId = "source_dag_fixture";
  const sourceHash = "a".repeat(64);
  const firstInputHashes = scriptAnalysisInputHashes(sourceHash);
  const reanalysisInputHashes = {
    ...firstInputHashes,
    agent_profile_sha256: "9".repeat(64),
  };
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    sourceId,
    firstInputHashes,
    {
      name: "script_analysis",
      artifactId: `artifact_script_analysis_${sourceId}`,
      sha256: "c".repeat(64),
    },
  );
  await store.markScriptAnalysisRunning(
    packagePath,
    projectId,
    sourceId,
    reanalysisInputHashes,
  );
  await store.invalidateScriptAnalysisDependants(
    packagePath,
    projectId,
    sourceId,
  );

  const reanalyzed = await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    sourceId,
    reanalysisInputHashes,
    {
      name: "script_analysis",
      artifactId: `artifact_script_analysis_${sourceId}`,
      sha256: "d".repeat(64),
    },
  );

  expect(
    reanalyzed.nodes
      .filter(({ dependencies }) =>
        dependencies.includes(`node_script_analyze_${sourceId}`),
      )
      .map(({ status }) => status),
  ).toEqual(["ready", "ready"]);
});

test("invalidateSource transitively marks descendants stale and preserves attempt history", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = [
    "2026-07-28T01:00:00.000Z",
    "2026-07-28T01:01:00.000Z",
    "2026-07-28T01:02:00.000Z",
    "2026-07-28T01:03:00.000Z",
  ];
  const store = new DagStateStore({ now: () => timestamps.shift()! });
  const projectId = "project_dag_fixture";
  const sourceId = "source_dag_fixture";
  const sourceHash = "a".repeat(64);
  const outputHash = "c".repeat(64);
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  const statePath = join(packagePath, "dag/state.json");
  const bytesBeforeUnchangedInvalidation = await readFile(statePath);

  await expect(
    store.invalidateSource(packagePath, projectId, sourceId, sourceHash),
  ).resolves.toMatchObject({ revision: 2 });
  await expect(readFile(statePath)).resolves.toEqual(
    bytesBeforeUnchangedInvalidation,
  );

  const succeeded = await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    sourceId,
    scriptAnalysisInputHashes(sourceHash),
    {
      name: "script_analysis",
      artifactId: `artifact_script_analysis_${sourceId}`,
      sha256: outputHash,
    },
  );
  const seeded = structuredClone(succeeded);
  const characters = seeded.nodes.find(
    (node) => node.type === "characters.extract",
  )!;
  Object.assign(characters, {
    status: "failed",
    cacheKey: "characters-cache",
    outputs: [],
    attempts: 2,
    startedAt: "2026-07-28T01:02:10.000Z",
    finishedAt: "2026-07-28T01:02:20.000Z",
    checkpoint: { providerTaskId: "redacted" },
    problem: {
      code: "characters.warning",
      messageKey: "characters.warning",
      severity: "warning",
      retryable: true,
    },
  });
  const narration = seeded.nodes.find(
    (node) => node.type === "narration.synthesize",
  )!;
  Object.assign(narration, {
    status: "succeeded",
    inputHashes: {
      source_sha256: sourceHash,
      analysis_sha256: outputHash,
      narration_text_sha256: "d".repeat(64),
      narration_configuration_sha256: "e".repeat(64),
    },
    cacheKey: "narration-cache",
    outputs: [
      {
        name: "narration_audio",
        artifactId: `artifact_narration_${sourceId}`,
        sha256: "e".repeat(64),
      },
    ],
    attempts: 2,
    startedAt: "2026-07-28T01:02:30.000Z",
    finishedAt: "2026-07-28T01:02:40.000Z",
    checkpoint: narrationCheckpoint({
      phase: "downloaded",
      sourceSha256: sourceHash,
      analysisSha256: outputHash,
      spokenTextSha256: "d".repeat(64),
      configurationSha256: "e".repeat(64),
      providerTaskId: "task_redacted",
      providerFileId: "file_redacted",
      draft: {
        durationFrames: 8_700,
        audio: {
          path: "sources/narration/narration_generation_fixture.audio.mp3",
          sha256: "e".repeat(64),
        },
        timestamps: {
          path: "sources/narration/narration_generation_fixture.timestamps.json",
          sha256: "f".repeat(64),
        },
      },
    }),
  });
  const narrationLockId = `node_narration_lock_${sourceId}`;
  seeded.nodes.push({
    id: narrationLockId,
    type: "narration.lock",
    version: 1,
    scope: { projectId, sourceId },
    dependencies: [narration.id],
    status: "succeeded",
    executor: "human",
    resourceClass: "human",
    inputHashes: { narration: "e".repeat(64) },
    cacheKey: "lock-cache",
    outputs: [
      {
        name: "narration_master",
        artifactId: `artifact_narration_master_${sourceId}`,
        sha256: "f".repeat(64),
      },
    ],
    attempts: 5,
    maxAttempts: 5,
    startedAt: "2026-07-28T01:02:50.000Z",
    finishedAt: "2026-07-28T01:02:59.000Z",
  });
  seeded.pendingInteractions = [
    {
      id: "interaction_dag_fixture",
      nodeId: narrationLockId,
      kind: "approval",
      titleKey: "narration.lock.title",
      messageKey: "narration.lock.message",
      createdAt: "2026-07-28T01:02:50.000Z",
      actions: [
        {
          id: "approve",
          labelKey: "common.approve",
          role: "default",
        },
      ],
    },
  ];
  await writeFile(statePath, canonicalJson(seeded), "utf8");

  const invalidated = await store.invalidateSource(
    packagePath,
    projectId,
    sourceId,
    "9".repeat(64),
  );

  expect(invalidated.revision).toBe(4);
  expect(invalidated.updatedAt).toBe("2026-07-28T01:03:00.000Z");
  expect(invalidated.pendingInteractions).toEqual([]);
  expect(invalidated.nodes.map(({ status }) => status)).toEqual([
    "stale",
    "stale",
    "stale",
    "stale",
  ]);
  expect(invalidated.nodes.map(({ attempts }) => attempts)).toEqual([
    1, 2, 2, 5,
  ]);
  expect(invalidated.nodes[0]?.inputHashes).toEqual({
    source_sha256: "9".repeat(64),
  });
  for (const node of invalidated.nodes.slice(1)) {
    expect(node.inputHashes).toEqual({});
  }
  for (const node of invalidated.nodes) {
    expect(node.outputs).toEqual([]);
    expect(node).not.toHaveProperty("cacheKey");
    expect(node).not.toHaveProperty("startedAt");
    expect(node).not.toHaveProperty("finishedAt");
    expect(node).not.toHaveProperty("checkpoint");
    expect(node).not.toHaveProperty("problem");
  }
  const bytesBeforeRepeat = await readFile(statePath);

  await expect(
    store.invalidateSource(packagePath, projectId, sourceId, "9".repeat(64)),
  ).resolves.toEqual(invalidated);
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
});

test("invalidateScriptAnalysis stales cached analysis inputs even when the Source hash is unchanged", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = [
    "2026-07-28T01:00:00.000Z",
    "2026-07-28T01:01:00.000Z",
    "2026-07-28T01:02:00.000Z",
    "2026-07-28T01:03:00.000Z",
  ];
  const store = new DagStateStore({ now: () => timestamps.shift()! });
  const projectId = "project_dag_fixture";
  const sourceId = "source_dag_fixture";
  const sourceHash = "a".repeat(64);
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    sourceId,
    scriptAnalysisInputHashes(sourceHash),
    {
      name: "script_analysis",
      artifactId: `artifact_script_analysis_${sourceId}`,
      sha256: "c".repeat(64),
    },
  );

  const invalidated = await store.invalidateScriptAnalysis(
    packagePath,
    projectId,
    sourceId,
    sourceHash,
  );

  expect(invalidated).toMatchObject({
    revision: 4,
    updatedAt: "2026-07-28T01:03:00.000Z",
    nodes: [
      {
        id: `node_script_analyze_${sourceId}`,
        status: "stale",
        inputHashes: { source_sha256: sourceHash },
        outputs: [],
        attempts: 1,
      },
      {
        id: `node_characters_extract_${sourceId}`,
        status: "stale",
        inputHashes: {},
        outputs: [],
        attempts: 0,
      },
      {
        id: `node_narration_synthesize_${sourceId}`,
        status: "stale",
        inputHashes: {},
        outputs: [],
        attempts: 0,
      },
    ],
  });
  for (const node of invalidated.nodes) {
    expect(node).not.toHaveProperty("cacheKey");
    expect(node).not.toHaveProperty("startedAt");
    expect(node).not.toHaveProperty("finishedAt");
    expect(node).not.toHaveProperty("checkpoint");
    expect(node).not.toHaveProperty("problem");
  }
  const statePath = join(packagePath, "dag/state.json");
  const bytesBeforeRepeat = await readFile(statePath);

  await expect(
    store.invalidateScriptAnalysis(
      packagePath,
      projectId,
      sourceId,
      sourceHash,
    ),
  ).resolves.toEqual(invalidated);
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
  await expect(
    store.invalidateScriptAnalysis(
      packagePath,
      projectId,
      sourceId,
      "9".repeat(64),
    ),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
});

test("invalidateScriptAnalyses validates every Source before atomically staling all analysis lineages", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = [
    "2026-07-28T01:00:00.000Z",
    "2026-07-28T01:01:00.000Z",
    "2026-07-28T01:02:00.000Z",
    "2026-07-28T01:03:00.000Z",
    "2026-07-28T01:04:00.000Z",
    "2026-07-28T01:05:00.000Z",
  ];
  const operations: Array<[string, number]> = [];
  const store = new DagStateStore({
    now: () => timestamps.shift()!,
    onOperation: (operation, count) => operations.push([operation, count]),
  });
  const projectId = "project_dag_fixture";
  const sources = [
    { sourceId: "source_batch_a", sourceHash: "a".repeat(64) },
    { sourceId: "source_batch_b", sourceHash: "b".repeat(64) },
  ];
  await store.create(packagePath, projectId);
  for (const source of sources) {
    await store.registerSource(
      packagePath,
      projectId,
      source.sourceId,
      source.sourceHash,
    );
  }
  for (const [index, source] of sources.entries()) {
    await store.markScriptAnalysisSucceeded(
      packagePath,
      projectId,
      source.sourceId,
      scriptAnalysisInputHashes(source.sourceHash),
      {
        name: "script_analysis",
        artifactId: `artifact_script_analysis_${source.sourceId}`,
        sha256: String(index + 3).repeat(64),
      },
    );
  }
  const statePath = join(packagePath, "dag/state.json");
  const seeded = JSON.parse(
    await readFile(statePath, "utf8"),
  ) as DagStateDocument;
  const narration = seeded.nodes.find(
    (node) =>
      node.type === "narration.synthesize" &&
      node.scope.sourceId === sources[0]!.sourceId,
  )!;
  const lockId = `node_narration_lock_${sources[0]!.sourceId}`;
  seeded.nodes.push({
    id: lockId,
    type: "narration.lock",
    version: 1,
    scope: { projectId, sourceId: sources[0]!.sourceId },
    dependencies: [narration.id],
    status: "waiting_for_user",
    executor: "human",
    resourceClass: "human",
    inputHashes: { narration: "e".repeat(64) },
    outputs: [],
    attempts: 2,
    maxAttempts: 3,
  });
  seeded.pendingInteractions = [
    {
      id: "interaction_batch_lock",
      nodeId: lockId,
      kind: "approval",
      titleKey: "narration.lock.title",
      messageKey: "narration.lock.message",
      createdAt: "2026-07-28T01:04:30.000Z",
      actions: [{ id: "approve", labelKey: "common.approve", role: "default" }],
    },
  ];
  await writeFile(statePath, canonicalJson(seeded), "utf8");
  operations.length = 0;

  const invalidated = await store.invalidateScriptAnalyses(
    packagePath,
    projectId,
    sources,
  );

  expect(operations).toEqual([
    ["dag.read", 1],
    ["dag.node_indexed", 7],
    ["dag.dependency_indexed", 5],
    ["dag.source_lookup", 2],
    ["dag.write", 1],
  ]);
  expect(invalidated.revision).toBe(6);
  expect(invalidated.updatedAt).toBe("2026-07-28T01:05:00.000Z");
  expect(invalidated.nodes).toHaveLength(7);
  expect(invalidated.nodes.every((node) => node.status === "stale")).toBe(true);
  expect(invalidated.pendingInteractions).toEqual([]);
  for (const source of sources) {
    expect(
      invalidated.nodes.find(
        (node) =>
          node.type === "script.analyze" &&
          node.scope.sourceId === source.sourceId,
      ),
    ).toMatchObject({
      inputHashes: { source_sha256: source.sourceHash },
      outputs: [],
      attempts: 1,
    });
  }
  for (const node of invalidated.nodes) {
    if (node.type !== "script.analyze") {
      expect(node.inputHashes).toEqual({});
    }
    expect(node.outputs).toEqual([]);
    expect(node).not.toHaveProperty("cacheKey");
    expect(node).not.toHaveProperty("startedAt");
    expect(node).not.toHaveProperty("finishedAt");
    expect(node).not.toHaveProperty("checkpoint");
    expect(node).not.toHaveProperty("problem");
  }
  const bytesBeforeRepeat = await readFile(statePath);

  await expect(
    store.invalidateScriptAnalyses(packagePath, projectId, sources),
  ).resolves.toEqual(invalidated);
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
  expect(operations.filter(([operation]) => operation === "dag.write")).toEqual(
    [["dag.write", 1]],
  );
});

test("invalidateScriptAnalyses writes nothing when any Source hash conflicts", async () => {
  const packagePath = await createProjectPackage();
  const store = new DagStateStore({
    now: () => "2026-07-28T01:00:00.000Z",
  });
  const projectId = "project_dag_fixture";
  const sources = [
    { sourceId: "source_batch_a", sourceHash: "a".repeat(64) },
    { sourceId: "source_batch_b", sourceHash: "b".repeat(64) },
  ];
  await store.create(packagePath, projectId);
  for (const source of sources) {
    await store.registerSource(
      packagePath,
      projectId,
      source.sourceId,
      source.sourceHash,
    );
  }
  const statePath = join(packagePath, "dag/state.json");
  const bytesBeforeConflict = await readFile(statePath);

  await expect(
    store.invalidateScriptAnalyses(packagePath, projectId, [
      sources[0]!,
      { ...sources[1]!, sourceHash: "9".repeat(64) },
    ]),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeConflict);
});

test("reconcileScriptAnalysisFreshness atomically preserves a local-resume lineage while staling another Source", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = [
    "2026-07-28T01:00:00.000Z",
    "2026-07-28T01:01:00.000Z",
    "2026-07-28T01:02:00.000Z",
    "2026-07-28T01:03:00.000Z",
    "2026-07-28T01:04:00.000Z",
    "2026-07-28T01:05:00.000Z",
  ];
  const operations: Array<[string, number]> = [];
  const store = new DagStateStore({
    now: () => timestamps.shift()!,
    onOperation: (operation, count) => operations.push([operation, count]),
  });
  const projectId = "project_dag_fixture";
  const localSource = {
    sourceId: "source_local_resume",
    sourceHash: "a".repeat(64),
    artifactSha256: "c".repeat(64),
  };
  const staleSource = {
    sourceId: "source_ordinary_stale",
    sourceHash: "b".repeat(64),
  };
  await store.create(packagePath, projectId);
  await store.registerSource(
    packagePath,
    projectId,
    localSource.sourceId,
    localSource.sourceHash,
  );
  await store.registerSource(
    packagePath,
    projectId,
    staleSource.sourceId,
    staleSource.sourceHash,
  );
  await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    localSource.sourceId,
    scriptAnalysisInputHashes(localSource.sourceHash),
    {
      name: "script_analysis",
      artifactId: `artifact_script_analysis_${localSource.sourceId}`,
      sha256: localSource.artifactSha256,
    },
  );
  await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    staleSource.sourceId,
    scriptAnalysisInputHashes(staleSource.sourceHash),
    {
      name: "script_analysis",
      artifactId: `artifact_script_analysis_${staleSource.sourceId}`,
      sha256: "d".repeat(64),
    },
  );
  const statePath = join(packagePath, "dag/state.json");
  const seeded = await store.inspect(packagePath, projectId);
  const localNarrationBefore = seeded.nodes.find(
    (node) =>
      node.type === "narration.synthesize" &&
      node.scope.sourceId === localSource.sourceId,
  );
  const bytesBeforeInvalidPlan = await readFile(statePath);
  operations.length = 0;

  await expect(
    store.reconcileScriptAnalysisFreshness(packagePath, projectId, {
      staleSources: [staleSource],
      localResumeSources: [{ ...localSource, artifactSha256: "9".repeat(64) }],
    }),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeInvalidPlan);

  operations.length = 0;
  const reconciled = await store.reconcileScriptAnalysisFreshness(
    packagePath,
    projectId,
    {
      staleSources: [staleSource],
      localResumeSources: [localSource],
    },
  );

  expect(operations).toEqual([
    ["dag.read", 1],
    ["dag.node_indexed", 6],
    ["dag.dependency_indexed", 4],
    ["dag.source_lookup", 2],
    ["dag.write", 1],
  ]);
  const localAnalysis = reconciled.nodes.find(
    (node) =>
      node.type === "script.analyze" &&
      node.scope.sourceId === localSource.sourceId,
  );
  expect(localAnalysis).toMatchObject({
    status: "succeeded",
    inputHashes: {
      ...scriptAnalysisInputHashes(localSource.sourceHash),
      local_resume_artifact_sha256: localSource.artifactSha256,
    },
    outputs: [
      {
        name: "script_analysis",
        artifactId: `artifact_script_analysis_${localSource.sourceId}`,
        sha256: localSource.artifactSha256,
      },
    ],
  });
  expect(localAnalysis).not.toHaveProperty("localResumeRequired");
  expect(Object.keys(localAnalysis ?? {}).sort()).toEqual([
    "attempts",
    "cacheKey",
    "dependencies",
    "executor",
    "finishedAt",
    "id",
    "inputHashes",
    "maxAttempts",
    "outputs",
    "resourceClass",
    "scope",
    "status",
    "type",
    "version",
  ]);
  expect(
    reconciled.nodes.find(
      (node) =>
        node.type === "narration.synthesize" &&
        node.scope.sourceId === localSource.sourceId,
    ),
  ).toEqual(localNarrationBefore);
  expect(
    reconciled.nodes
      .filter((node) => node.scope.sourceId === staleSource.sourceId)
      .every((node) => node.status === "stale"),
  ).toBe(true);
});

test("invalidateNarration stores its strict provenance and only stales the narration lineage", async () => {
  const packagePath = await createProjectPackage();
  const timestamps = [
    "2026-07-28T01:00:00.000Z",
    "2026-07-28T01:01:00.000Z",
    "2026-07-28T01:02:00.000Z",
    "2026-07-28T01:03:00.000Z",
  ];
  const store = new DagStateStore({ now: () => timestamps.shift()! });
  const projectId = "project_dag_fixture";
  const sourceId = "source_narration_fixture";
  const sourceHash = "a".repeat(64);
  const analysisHash = "c".repeat(64);
  const narrationTextHash = "d".repeat(64);
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    sourceId,
    scriptAnalysisInputHashes(sourceHash),
    {
      name: "script_analysis",
      artifactId: `artifact_script_analysis_${sourceId}`,
      sha256: analysisHash,
    },
  );
  const statePath = join(packagePath, "dag/state.json");
  const seeded = JSON.parse(
    await readFile(statePath, "utf8"),
  ) as DagStateDocument;
  const characters = seeded.nodes.find(
    (node) => node.type === "characters.extract",
  )!;
  const narration = seeded.nodes.find(
    (node) => node.type === "narration.synthesize",
  )!;
  Object.assign(narration, {
    status: "failed",
    cacheKey: "narration-cache",
    outputs: [],
    attempts: 2,
    startedAt: "2026-07-28T01:02:10.000Z",
    finishedAt: "2026-07-28T01:02:20.000Z",
    checkpoint: { providerTaskId: "redacted" },
    problem: {
      code: "narration.failed",
      messageKey: "narration.failed",
      severity: "error",
      retryable: true,
    },
  });
  const lockId = `node_narration_lock_${sourceId}`;
  const dependantId = `node_downstream_fixture_${sourceId}`;
  seeded.nodes.push(
    {
      id: lockId,
      type: "narration.lock",
      version: 1,
      scope: { projectId, sourceId },
      dependencies: [narration.id],
      status: "waiting_for_user",
      executor: "human",
      resourceClass: "human",
      inputHashes: { narration: "e".repeat(64) },
      outputs: [],
      attempts: 1,
      maxAttempts: 3,
    },
    {
      id: dependantId,
      type: "downstream.fixture",
      version: 1,
      scope: { projectId, sourceId },
      dependencies: [lockId],
      status: "succeeded",
      executor: "local",
      resourceClass: "project_writer",
      inputHashes: { narration_master: "f".repeat(64) },
      outputs: [
        {
          name: "derived_output",
          artifactId: `artifact_downstream_${sourceId}`,
          sha256: "1".repeat(64),
        },
      ],
      attempts: 1,
      maxAttempts: 3,
      finishedAt: "2026-07-28T01:02:30.000Z",
    },
  );
  seeded.pendingInteractions = [
    {
      id: "interaction_narration_lock",
      nodeId: lockId,
      kind: "approval",
      titleKey: "narration.lock.title",
      messageKey: "narration.lock.message",
      createdAt: "2026-07-28T01:02:25.000Z",
      actions: [{ id: "approve", labelKey: "common.approve", role: "default" }],
    },
    {
      id: "interaction_unrelated_character",
      nodeId: characters.id,
      kind: "warning",
      titleKey: "characters.warning.title",
      messageKey: "characters.warning.message",
      createdAt: "2026-07-28T01:02:26.000Z",
      actions: [{ id: "dismiss", labelKey: "common.dismiss", role: "cancel" }],
    },
  ];
  await writeFile(statePath, canonicalJson(seeded), "utf8");
  const inputHashes = {
    source_sha256: sourceHash,
    analysis_sha256: analysisHash,
    narration_text_sha256: narrationTextHash,
  };

  const invalidated = await store.invalidateNarration(
    packagePath,
    projectId,
    sourceId,
    inputHashes,
  );

  expect(invalidated.revision).toBe(4);
  expect(invalidated.updatedAt).toBe("2026-07-28T01:03:00.000Z");
  expect(invalidated.pendingInteractions.map(({ id }) => id)).toEqual([
    "interaction_unrelated_character",
  ]);
  expect(
    invalidated.nodes.find((node) => node.type === "script.analyze"),
  ).toMatchObject({ status: "succeeded", outputs: [{ sha256: analysisHash }] });
  expect(
    invalidated.nodes.find((node) => node.type === "characters.extract"),
  ).toMatchObject({
    status: "ready",
    inputHashes: { analysis: analysisHash },
  });
  const affected = invalidated.nodes.filter((node) =>
    [narration.id, lockId, dependantId].includes(node.id),
  );
  expect(affected.map(({ status }) => status)).toEqual([
    "stale",
    "stale",
    "stale",
  ]);
  expect(affected.map(({ attempts }) => attempts)).toEqual([2, 1, 1]);
  expect(affected[0]?.inputHashes).toEqual(inputHashes);
  expect(affected[1]?.inputHashes).toEqual({});
  expect(affected[2]?.inputHashes).toEqual({});
  for (const node of affected) {
    expect(node.outputs).toEqual([]);
    expect(node).not.toHaveProperty("cacheKey");
    expect(node).not.toHaveProperty("startedAt");
    expect(node).not.toHaveProperty("finishedAt");
    expect(node).not.toHaveProperty("checkpoint");
    expect(node).not.toHaveProperty("problem");
  }
  const bytesBeforeRepeat = await readFile(statePath);

  await expect(
    store.invalidateNarration(packagePath, projectId, sourceId, inputHashes),
  ).resolves.toEqual(invalidated);
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
});

test("invalidateNarration rejects invalid provenance without changing the DAG", async () => {
  const packagePath = await createProjectPackage();
  const store = new DagStateStore({
    now: () => "2026-07-28T01:00:00.000Z",
  });
  const projectId = "project_dag_fixture";
  const sourceId = "source_narration_fixture";
  const sourceHash = "a".repeat(64);
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  const statePath = join(packagePath, "dag/state.json");
  const bytesBeforeConflict = await readFile(statePath);
  const provenance = {
    source_sha256: sourceHash,
    analysis_sha256: "c".repeat(64),
    narration_text_sha256: "d".repeat(64),
  };

  await expect(
    store.invalidateNarration(packagePath, projectId, sourceId, provenance),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeConflict);

  await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    sourceId,
    scriptAnalysisInputHashes(sourceHash),
    {
      name: "script_analysis",
      artifactId: `artifact_script_analysis_${sourceId}`,
      sha256: provenance.analysis_sha256,
    },
  );
  const bytesBeforeHashConflicts = await readFile(statePath);
  await expect(
    store.invalidateNarration(packagePath, projectId, sourceId, {
      ...provenance,
      source_sha256: "9".repeat(64),
    }),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(
    store.invalidateNarration(packagePath, projectId, sourceId, {
      ...provenance,
      analysis_sha256: "9".repeat(64),
    }),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(
    store.invalidateNarration(packagePath, projectId, sourceId, {
      ...provenance,
      unexpected_sha256: "e".repeat(64),
    }),
  ).rejects.toMatchObject({ code: "dag_state.invalid" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeHashConflicts);

  const ambiguous = JSON.parse(
    await readFile(statePath, "utf8"),
  ) as DagStateDocument;
  const analysis = ambiguous.nodes.find(
    (node) => node.type === "script.analyze",
  )!;
  analysis.outputs.push({
    name: "unexpected_second_analysis",
    artifactId: `artifact_second_analysis_${sourceId}`,
    sha256: "e".repeat(64),
  });
  await writeFile(statePath, canonicalJson(ambiguous), "utf8");
  const bytesBeforeAmbiguousOutput = await readFile(statePath);

  await expect(
    store.invalidateNarration(packagePath, projectId, sourceId, provenance),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(readFile(statePath)).resolves.toEqual(
    bytesBeforeAmbiguousOutput,
  );
});

test.each([
  [
    "Project scope",
    (document: DagStateDocument) => {
      document.nodes[0]!.scope.projectId = "project_other";
    },
  ],
  [
    "Source scope",
    (document: DagStateDocument) => {
      document.nodes[1]!.scope.sourceId = "source_other";
    },
  ],
  [
    "retry budget",
    (document: DagStateDocument) => {
      document.nodes[0]!.attempts = document.nodes[0]!.maxAttempts + 1;
    },
  ],
  [
    "idle execution metadata",
    (document: DagStateDocument) => {
      document.nodes[0]!.startedAt = "2026-07-28T01:01:00.000Z";
    },
  ],
  [
    "running state without a startedAt",
    (document: DagStateDocument) => {
      document.nodes[0]!.status = "running";
      document.nodes[0]!.attempts = 1;
    },
  ],
  [
    "succeeded state without an output",
    (document: DagStateDocument) => {
      document.nodes[0]!.status = "succeeded";
      document.nodes[0]!.attempts = 1;
      document.nodes[0]!.finishedAt = "2026-07-28T01:01:00.000Z";
    },
  ],
  [
    "failed state without a problem",
    (document: DagStateDocument) => {
      document.nodes[0]!.status = "failed";
      document.nodes[0]!.attempts = 1;
      document.nodes[0]!.startedAt = "2026-07-28T01:01:00.000Z";
      document.nodes[0]!.finishedAt = "2026-07-28T01:02:00.000Z";
    },
  ],
  [
    "terminal timestamp order",
    (document: DagStateDocument) => {
      document.nodes[0]!.status = "failed";
      document.nodes[0]!.attempts = 1;
      document.nodes[0]!.startedAt = "2026-07-28T01:02:00.000Z";
      document.nodes[0]!.finishedAt = "2026-07-28T01:01:00.000Z";
      document.nodes[0]!.problem = {
        code: "script.analysis_failed",
        messageKey: "script.analysis.failed",
        severity: "error",
        retryable: true,
      };
    },
  ],
] as const)(
  "inspect rejects a node with invalid %s",
  async (_label, mutate) => {
    const packagePath = await createProjectPackage();
    const projectId = "project_dag_fixture";
    const store = new DagStateStore({
      now: () => "2026-07-28T01:00:00.000Z",
    });
    await store.create(packagePath, projectId);
    await store.registerSource(
      packagePath,
      projectId,
      "source_dag_fixture",
      "a".repeat(64),
    );
    const statePath = join(packagePath, "dag/state.json");
    const document = JSON.parse(
      await readFile(statePath, "utf8"),
    ) as DagStateDocument;
    mutate(document);
    await writeFile(statePath, canonicalJson(document), "utf8");
    const bytesBeforeInspect = await readFile(statePath);

    await expect(store.inspect(packagePath, projectId)).rejects.toMatchObject({
      code: "dag_state.invalid",
    });
    await expect(readFile(statePath)).resolves.toEqual(bytesBeforeInspect);
  },
);

test("inspect rejects another Project identity without changing the snapshot", async () => {
  const packagePath = await createProjectPackage();
  const store = new DagStateStore({
    now: () => "2026-07-28T01:00:00.000Z",
  });
  await store.create(packagePath, "project_dag_fixture");
  const statePath = join(packagePath, "dag/state.json");
  const bytesBeforeInspect = await readFile(statePath);

  await expect(
    store.inspect(packagePath, "project_other"),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeInspect);
});

test("inspect rejects a symbolic state file and never reads its target", async () => {
  const packagePath = await createProjectPackage();
  const store = new DagStateStore({
    now: () => "2026-07-28T01:00:00.000Z",
  });
  await store.create(packagePath, "project_dag_fixture");
  const statePath = join(packagePath, "dag/state.json");
  const targetPath = join(packagePath, "outside-state.json");
  await writeFile(targetPath, "outside", "utf8");
  await rm(statePath);
  await symlink(targetPath, statePath);

  await expect(
    store.inspect(packagePath, "project_dag_fixture"),
  ).rejects.toMatchObject({ code: "dag_state.layout_invalid" });
  await expect(readFile(targetPath, "utf8")).resolves.toBe("outside");
});

test("create rejects a symbolic dag directory", async () => {
  const packagePath = await createProjectPackage();
  const dagPath = join(packagePath, "dag");
  const movedDagPath = join(packagePath, "real-dag");
  await rename(dagPath, movedDagPath);
  await symlink(movedDagPath, dagPath);

  await expect(
    new DagStateStore().create(packagePath, "project_dag_fixture"),
  ).rejects.toMatchObject({ code: "dag_state.layout_invalid" });
});

test("inspect rejects an oversized state before JSON parsing", async () => {
  const packagePath = await createProjectPackage();
  const store = new DagStateStore({
    now: () => "2026-07-28T01:00:00.000Z",
  });
  await store.create(packagePath, "project_dag_fixture");
  const statePath = join(packagePath, "dag/state.json");
  await writeFile(statePath, Buffer.alloc(64 * 1024 * 1024 + 1, 0x20));

  await expect(
    store.inspect(packagePath, "project_dag_fixture"),
  ).rejects.toMatchObject({ code: "dag_state.resource_limit" });
});

test("a narration task checkpoints provider identity, downloads artifacts, and waits for an explicit lock", async () => {
  const packagePath = await createProjectPackage();
  let tick = 0;
  const store = new DagStateStore({
    now: () => `2026-07-28T02:0${tick++}:00.000Z`,
  });
  const projectId = "project_dag_fixture";
  const sourceId = "source_dag_fixture";
  const sourceHash = "a".repeat(64);
  const analysisHash = "b".repeat(64);
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    sourceId,
    scriptAnalysisInputHashes(sourceHash),
    {
      name: "script_analysis",
      artifactId: "artifact_script_analysis_fixture",
      sha256: analysisHash,
    },
  );

  const inputHashes = {
    source_sha256: sourceHash,
    analysis_sha256: analysisHash,
    narration_text_sha256: "c".repeat(64),
    narration_configuration_sha256: "d".repeat(64),
  };
  const submitting = narrationCheckpoint({ phase: "submitting" });
  const running = await store.markNarrationRunning(
    packagePath,
    projectId,
    sourceId,
    inputHashes,
    submitting,
  );
  expect(
    running.nodes.find(({ type }) => type === "narration.synthesize"),
  ).toMatchObject({
    status: "running",
    attempts: 1,
    inputHashes,
    checkpoint: submitting,
  });

  const polling = narrationCheckpoint({
    phase: "polling",
    providerTaskId: "95157322514444",
  });
  await store.updateNarrationCheckpoint(
    packagePath,
    projectId,
    sourceId,
    polling,
  );
  const downloaded = narrationCheckpoint({
    phase: "downloaded",
    providerTaskId: "95157322514444",
    providerFileId: "95157322514496",
    draft: {
      durationFrames: 8_700,
      audio: {
        path: "sources/narration/narration_generation_fixture.audio.mp3",
        sha256: "e".repeat(64),
      },
      timestamps: {
        path: "sources/narration/narration_generation_fixture.timestamps.json",
        sha256: "f".repeat(64),
      },
    },
  });
  const downloadedState = await store.markNarrationSucceeded(
    packagePath,
    projectId,
    sourceId,
    inputHashes,
    downloaded,
    [
      {
        name: "narration_audio",
        artifactId: "artifact_narration_audio_fixture",
        sha256: "e".repeat(64),
      },
      {
        name: "provider_timestamps",
        artifactId: "artifact_narration_timestamps_fixture",
        sha256: "f".repeat(64),
      },
    ],
  );
  expect(
    downloadedState.nodes.find(({ type }) => type === "narration.synthesize"),
  ).toMatchObject({ status: "succeeded", checkpoint: downloaded });
  expect(
    downloadedState.nodes.find(({ type }) => type === "narration.lock"),
  ).toMatchObject({
    status: "waiting_for_user",
    dependencies: [`node_narration_synthesize_${sourceId}`],
    inputHashes: {
      narration_draft_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    },
  });

  const locked = await store.markNarrationLocked(
    packagePath,
    projectId,
    sourceId,
    {
      name: "narration_master",
      artifactId: "artifact_narration_master_fixture",
      sha256: "9".repeat(64),
    },
  );
  expect(
    locked.nodes.find(({ type }) => type === "narration.lock"),
  ).toMatchObject({ status: "succeeded", attempts: 1 });
});

test("a checkpoint-free ready narration node starts a fresh budget for current analysis authority", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_narration_fresh_analysis";
  const sourceId = "source_narration_fresh_analysis";
  const sourceHash = "a".repeat(64);
  const analysisHash = "b".repeat(64);
  const store = new DagStateStore({
    now: () => "2026-07-28T02:00:00.000Z",
  });
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    sourceId,
    scriptAnalysisInputHashes(sourceHash),
    {
      name: "script_analysis",
      artifactId: "artifact_script_analysis_fresh",
      sha256: analysisHash,
    },
  );

  const statePath = join(packagePath, "dag/state.json");
  const exhausted = JSON.parse(
    await readFile(statePath, "utf8"),
  ) as DagStateDocument;
  const narration = exhausted.nodes.find(
    (node) =>
      node.type === "narration.synthesize" && node.scope.sourceId === sourceId,
  )!;
  narration.attempts = narration.maxAttempts;
  await writeFile(statePath, canonicalJson(exhausted), "utf8");

  const inputHashes = {
    source_sha256: sourceHash,
    analysis_sha256: analysisHash,
    narration_text_sha256: "c".repeat(64),
    narration_configuration_sha256: "d".repeat(64),
  };
  const running = await store.markNarrationRunning(
    packagePath,
    projectId,
    sourceId,
    inputHashes,
    narrationCheckpoint({ phase: "submitting" }),
  );

  expect(
    running.nodes.find(({ type }) => type === "narration.synthesize"),
  ).toMatchObject({
    status: "running",
    attempts: 1,
    inputHashes,
  });
});

test("a confirmed pre-task narration recovery resets its budget without reopening recorded provider work", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_narration_pre_task_recovery";
  const sourceId = "source_narration_pre_task_recovery";
  const sourceHash = "a".repeat(64);
  const analysisHash = "b".repeat(64);
  const store = new DagStateStore({
    now: () => "2026-07-28T02:00:00.000Z",
  });
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    sourceId,
    scriptAnalysisInputHashes(sourceHash),
    {
      name: "script_analysis",
      artifactId: "artifact_script_analysis_pre_task_recovery",
      sha256: analysisHash,
    },
  );
  const inputHashes = {
    source_sha256: sourceHash,
    analysis_sha256: analysisHash,
    narration_text_sha256: "c".repeat(64),
    narration_configuration_sha256: "d".repeat(64),
  };
  const initialCheckpoint = narrationCheckpoint({ phase: "submitting" });
  await store.markNarrationRunning(
    packagePath,
    projectId,
    sourceId,
    inputHashes,
    initialCheckpoint,
  );
  await store.markNarrationFailed(packagePath, projectId, sourceId, {
    code: "narration.credentials_rejected",
    messageKey: "narration.failed",
    severity: "error",
    retryable: false,
  });

  const statePath = join(packagePath, "dag/state.json");
  const exhausted = JSON.parse(
    await readFile(statePath, "utf8"),
  ) as DagStateDocument;
  const narration = exhausted.nodes.find(
    (node) =>
      node.type === "narration.synthesize" && node.scope.sourceId === sourceId,
  )!;
  narration.attempts = narration.maxAttempts;
  await writeFile(statePath, canonicalJson(exhausted), "utf8");

  const recoveredCheckpoint = narrationCheckpoint({
    generationId: "narration_generation_pre_task_recovery",
  });
  const recovered = await store.markNarrationRunning(
    packagePath,
    projectId,
    sourceId,
    inputHashes,
    recoveredCheckpoint,
  );
  expect(
    recovered.nodes.find(({ type }) => type === "narration.synthesize"),
  ).toMatchObject({
    status: "running",
    attempts: 1,
    checkpoint: recoveredCheckpoint,
  });

  const pollingCheckpoint = narrationCheckpoint({
    generationId: recoveredCheckpoint.generationId,
    phase: "polling",
    providerTaskId: "95157322514444",
  });
  await store.updateNarrationCheckpoint(
    packagePath,
    projectId,
    sourceId,
    pollingCheckpoint,
  );
  await store.markNarrationFailed(packagePath, projectId, sourceId, {
    code: "narration.provider_task_failed",
    messageKey: "narration.failed",
    severity: "error",
    retryable: true,
  });
  const exhaustedProviderWork = JSON.parse(
    await readFile(statePath, "utf8"),
  ) as DagStateDocument;
  exhaustedProviderWork.nodes.find(
    (node) =>
      node.type === "narration.synthesize" && node.scope.sourceId === sourceId,
  )!.attempts = 3;
  await writeFile(statePath, canonicalJson(exhaustedProviderWork), "utf8");

  await expect(
    store.markNarrationRunning(
      packagePath,
      projectId,
      sourceId,
      {
        ...inputHashes,
        narration_configuration_sha256: "e".repeat(64),
      },
      narrationCheckpoint({
        generationId: "narration_generation_recorded_provider_retry",
        configurationSha256: "e".repeat(64),
      }),
    ),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
});

test("locked Narration authority advances P50, P60, and per-Episode P70 in dependency order", async () => {
  const fixture = await createLockedNarrationDag();
  const { packagePath, projectId, sourceId, sourceHash, analysisHash, store } =
    fixture;
  const alignmentNodeId = `node_narration_align_${sourceId}`;
  const finalizationNodeId = `node_episodes_finalize_${sourceId}`;
  const episodeId = "episode_dag_fixture_001";

  expect(
    fixture.locked.nodes.find(({ id }) => id === alignmentNodeId),
  ).toMatchObject({
    type: "narration.align",
    status: "ready",
    dependencies: [`node_narration_lock_${sourceId}`],
    executor: "local",
    resourceClass: "audio",
  });
  expect(
    fixture.locked.nodes.find(({ id }) => id === finalizationNodeId),
  ).toMatchObject({
    type: "episodes.finalize",
    status: "pending",
    dependencies: [`node_script_analyze_${sourceId}`, alignmentNodeId],
    executor: "local",
    resourceClass: "project_writer",
  });

  const alignmentSha256 = "5".repeat(64);
  const alignmentInputHashes = {
    source_sha256: sourceHash,
    analysis_sha256: analysisHash,
    spoken_text_sha256: "c".repeat(64),
    narration_master_sha256: "9".repeat(64),
    alignment_contract_sha256: "1".repeat(64),
  };
  const aligned = await store.markNarrationAlignmentSucceeded(
    packagePath,
    projectId,
    sourceId,
    alignmentInputHashes,
    {
      name: "aligned_narration_segments",
      artifactId: `artifact_narration_alignment_${sourceId}`,
      sha256: alignmentSha256,
    },
  );

  expect(aligned.nodes.find(({ id }) => id === alignmentNodeId)).toMatchObject({
    status: "succeeded",
    attempts: 1,
    inputHashes: alignmentInputHashes,
    outputs: [{ sha256: alignmentSha256 }],
  });
  expect(
    aligned.nodes.find(({ id }) => id === finalizationNodeId),
  ).toMatchObject({ status: "ready", outputs: [] });

  const episodeSha256 = "6".repeat(64);
  const finalizationInputHashes = {
    source_sha256: sourceHash,
    analysis_sha256: analysisHash,
    narration_alignment_sha256: alignmentSha256,
    narration_master_sha256: "9".repeat(64),
    episode_policy_sha256: "2".repeat(64),
  };
  const finalized = await store.markEpisodesFinalized(
    packagePath,
    projectId,
    sourceId,
    finalizationInputHashes,
    [
      {
        episodeId,
        output: {
          name: "episode_manifest",
          artifactId: `artifact_episode_manifest_${episodeId}`,
          sha256: episodeSha256,
        },
      },
    ],
  );
  const timelineNodeId = `node_timeline_compile_base_${episodeId}`;

  expect(
    finalized.nodes.find(({ id }) => id === finalizationNodeId),
  ).toMatchObject({
    status: "succeeded",
    attempts: 1,
    inputHashes: finalizationInputHashes,
    outputs: [{ sha256: episodeSha256 }],
  });
  expect(finalized.nodes.find(({ id }) => id === timelineNodeId)).toMatchObject(
    {
      type: "timeline.compile_base",
      scope: { projectId, sourceId, episodeId },
      dependencies: [finalizationNodeId],
      status: "ready",
      inputHashes: { episode_sha256: episodeSha256 },
      executor: "local",
      resourceClass: "project_writer",
    },
  );

  const timelineInputHashes = {
    episode_sha256: episodeSha256,
    narration_alignment_sha256: alignmentSha256,
    narration_master_sha256: "9".repeat(64),
    primary_aspect_ratio_sha256: "3".repeat(64),
    timeline_contract_sha256: "4".repeat(64),
  };
  const compiled = await store.markTimelineCompiled(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    timelineInputHashes,
    [
      {
        name: "base_timeline",
        artifactId: `artifact_base_timeline_${episodeId}`,
        sha256: "7".repeat(64),
      },
      {
        name: "srt",
        artifactId: `artifact_srt_${episodeId}`,
        sha256: "8".repeat(64),
      },
    ],
  );

  expect(compiled.nodes.find(({ id }) => id === timelineNodeId)).toMatchObject({
    status: "succeeded",
    attempts: 1,
    inputHashes: timelineInputHashes,
    outputs: [
      { name: "base_timeline", sha256: "7".repeat(64) },
      { name: "srt", sha256: "8".repeat(64) },
    ],
  });
  const subtitleEdited = await store.replaceTimelineDerivedOutputs(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    episodeSha256,
    [
      {
        name: "base_timeline",
        artifactId: `artifact_base_timeline_edited_${episodeId}`,
        sha256: "d".repeat(64),
      },
      {
        name: "srt",
        artifactId: `artifact_srt_edited_${episodeId}`,
        sha256: "e".repeat(64),
      },
    ],
  );
  expect(
    subtitleEdited.nodes.find(({ id }) => id === timelineNodeId),
  ).toMatchObject({
    status: "succeeded",
    attempts: 1,
    inputHashes: timelineInputHashes,
    outputs: [
      { name: "base_timeline", sha256: "d".repeat(64) },
      { name: "srt", sha256: "e".repeat(64) },
    ],
  });
  await expect(
    new DagStateStore().inspect(packagePath, projectId),
  ).resolves.toEqual(subtitleEdited);
});

test("P50 retry budget resets for a new Narration Master fingerprint", async () => {
  const fixture = await createLockedNarrationDag();
  const { packagePath, projectId, sourceId, sourceHash, analysisHash, store } =
    fixture;
  const firstInput: DagNarrationAlignmentInputHashes = {
    source_sha256: sourceHash,
    analysis_sha256: analysisHash,
    spoken_text_sha256: "c".repeat(64),
    narration_master_sha256: "9".repeat(64),
    alignment_contract_sha256: "1".repeat(64),
  };
  const checkpoint = {
    schemaVersion: 1 as const,
    baselineProjectRevision: "2".repeat(64),
    baselineAuthoritySha256: "3".repeat(64),
  };
  const problem = {
    code: "episode_timeline.compile_failed",
    messageKey: "episode_timeline.compile_failed",
    severity: "error" as const,
    retryable: true,
  };
  const failedAttempts: number[] = [];
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const running = await store.markEpisodeTimelineCompilationRunning(
      packagePath,
      projectId,
      sourceId,
      firstInput,
      checkpoint,
    );
    if (attempt === 2) {
      await expect(
        store.markEpisodeTimelineCompilationRunning(
          packagePath,
          projectId,
          sourceId,
          firstInput,
          checkpoint,
        ),
      ).resolves.toEqual(running);
      await expect(
        store.markEpisodeTimelineCompilationRunning(
          packagePath,
          projectId,
          sourceId,
          firstInput,
          { ...checkpoint, previousTerminalProblem: problem },
        ),
      ).resolves.toEqual(running);
      await expect(
        store.markEpisodeTimelineCompilationRunning(
          packagePath,
          projectId,
          sourceId,
          firstInput,
          {
            ...checkpoint,
            previousTerminalProblem: { ...problem, retryable: false },
          },
        ),
      ).rejects.toMatchObject({ code: "dag_state.conflict" });
      await expect(
        store.markEpisodeTimelineCompilationRunning(
          packagePath,
          projectId,
          sourceId,
          firstInput,
          { ...checkpoint, baselineAuthoritySha256: "4".repeat(64) },
        ),
      ).rejects.toMatchObject({ code: "dag_state.conflict" });
      await expect(
        store.markEpisodeTimelineCompilationRunning(
          packagePath,
          projectId,
          sourceId,
          { ...firstInput, alignment_contract_sha256: "6".repeat(64) },
          checkpoint,
        ),
      ).rejects.toMatchObject({ code: "dag_state.conflict" });
    }
    const failed = await store.markEpisodeTimelineCompilationFailed(
      packagePath,
      projectId,
      sourceId,
      firstInput,
      problem,
    );
    failedAttempts.push(
      failed.nodes.find(({ type }) => type === "narration.align")!.attempts,
    );
  }
  expect(failedAttempts).toEqual([1, 2, 3]);
  await expect(
    store.markEpisodeTimelineCompilationRunning(
      packagePath,
      projectId,
      sourceId,
      firstInput,
      checkpoint,
    ),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });

  await store.reconcileNarrationAuthority(packagePath, projectId, sourceId, {
    name: "narration_master",
    artifactId: "artifact_narration_master_replacement",
    sha256: "8".repeat(64),
  });
  const nextInput: DagNarrationAlignmentInputHashes = {
    ...firstInput,
    narration_master_sha256: "8".repeat(64),
  };
  const restarted = await store.markEpisodeTimelineCompilationRunning(
    packagePath,
    projectId,
    sourceId,
    nextInput,
    {
      ...checkpoint,
      baselineProjectRevision: "4".repeat(64),
      baselineAuthoritySha256: "5".repeat(64),
    },
  );
  expect(
    restarted.nodes.find(({ type }) => type === "narration.align"),
  ).toMatchObject({
    status: "running",
    attempts: 1,
    inputHashes: nextInput,
  });
});

test("P50 retry budget resets when the alignment contract changes after failure", async () => {
  const fixture = await createLockedNarrationDag();
  const { packagePath, projectId, sourceId, sourceHash, analysisHash, store } =
    fixture;
  const exhaustedInput: DagNarrationAlignmentInputHashes = {
    source_sha256: sourceHash,
    analysis_sha256: analysisHash,
    spoken_text_sha256: "c".repeat(64),
    narration_master_sha256: "9".repeat(64),
    alignment_contract_sha256: "1".repeat(64),
  };
  const checkpoint = {
    schemaVersion: 1 as const,
    baselineProjectRevision: "2".repeat(64),
    baselineAuthoritySha256: "3".repeat(64),
  };
  const problem = {
    code: "episode_timeline.compile_failed",
    messageKey: "episode_timeline.compile_failed",
    severity: "error" as const,
    retryable: true,
  };

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await store.markEpisodeTimelineCompilationRunning(
      packagePath,
      projectId,
      sourceId,
      exhaustedInput,
      checkpoint,
    );
    await store.markEpisodeTimelineCompilationFailed(
      packagePath,
      projectId,
      sourceId,
      exhaustedInput,
      problem,
    );
  }

  const revisedInput = {
    ...exhaustedInput,
    alignment_contract_sha256: "6".repeat(64),
  };
  const restarted = await store.markEpisodeTimelineCompilationRunning(
    packagePath,
    projectId,
    sourceId,
    revisedInput,
    checkpoint,
  );

  expect(
    restarted.nodes.find(({ type }) => type === "narration.align"),
  ).toMatchObject({
    status: "running",
    attempts: 1,
    inputHashes: revisedInput,
  });
});

test("reconciling a different locked Narration authority stales P50, P60, and P70 transitively", async () => {
  const fixture = await createLockedNarrationDag();
  const { packagePath, projectId, sourceId, sourceHash, analysisHash, store } =
    fixture;
  const alignmentSha256 = "5".repeat(64);
  const episodeSha256 = "6".repeat(64);
  const episodeId = "episode_dag_fixture_001";
  await store.markNarrationAlignmentSucceeded(
    packagePath,
    projectId,
    sourceId,
    {
      source_sha256: sourceHash,
      analysis_sha256: analysisHash,
      spoken_text_sha256: "c".repeat(64),
      narration_master_sha256: "9".repeat(64),
      alignment_contract_sha256: "1".repeat(64),
    },
    {
      name: "aligned_narration_segments",
      artifactId: `artifact_narration_alignment_${sourceId}`,
      sha256: alignmentSha256,
    },
  );
  await store.markEpisodesFinalized(
    packagePath,
    projectId,
    sourceId,
    {
      source_sha256: sourceHash,
      analysis_sha256: analysisHash,
      narration_alignment_sha256: alignmentSha256,
      narration_master_sha256: "9".repeat(64),
      episode_policy_sha256: "2".repeat(64),
    },
    [
      {
        episodeId,
        output: {
          name: "episode_manifest",
          artifactId: `artifact_episode_manifest_${episodeId}`,
          sha256: episodeSha256,
        },
      },
    ],
  );
  await store.markTimelineCompiled(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    {
      episode_sha256: episodeSha256,
      narration_alignment_sha256: alignmentSha256,
      narration_master_sha256: "9".repeat(64),
      primary_aspect_ratio_sha256: "3".repeat(64),
      timeline_contract_sha256: "4".repeat(64),
    },
    [
      {
        name: "base_timeline",
        artifactId: `artifact_base_timeline_${episodeId}`,
        sha256: "7".repeat(64),
      },
      {
        name: "srt",
        artifactId: `artifact_srt_${episodeId}`,
        sha256: "8".repeat(64),
      },
    ],
  );

  const reconciled = await store.reconcileNarrationAuthority(
    packagePath,
    projectId,
    sourceId,
    {
      name: "narration_master",
      artifactId: "artifact_narration_master_recovered",
      sha256: "0".repeat(64),
    },
  );

  expect(
    reconciled.nodes.find(({ type }) => type === "narration.lock"),
  ).toMatchObject({
    status: "succeeded",
    outputs: [{ sha256: "0".repeat(64) }],
  });
  const derived = reconciled.nodes.filter(({ type }) =>
    ["narration.align", "episodes.finalize", "timeline.compile_base"].includes(
      type,
    ),
  );
  expect(derived.map(({ status }) => status)).toEqual([
    "stale",
    "stale",
    "stale",
  ]);
  expect(derived.map(({ attempts }) => attempts)).toEqual([1, 1, 1]);
  for (const node of derived) {
    expect(node.inputHashes).toEqual({});
    expect(node.outputs).toEqual([]);
    expect(node).not.toHaveProperty("cacheKey");
    expect(node).not.toHaveProperty("startedAt");
    expect(node).not.toHaveProperty("finishedAt");
  }
});

test("reconciling an existing P45 authority idempotently adds the missing P50 and P60 frontier", async () => {
  const fixture = await createLockedNarrationDag();
  const { packagePath, projectId, sourceId, store } = fixture;
  const statePath = join(packagePath, "dag/state.json");
  const legacy = structuredClone(fixture.locked);
  legacy.nodes = legacy.nodes.filter(
    ({ type }) => !["narration.align", "episodes.finalize"].includes(type),
  );
  const legacyLock = structuredClone(
    legacy.nodes.find(({ type }) => type === "narration.lock")!,
  );
  await writeFile(statePath, canonicalJson(legacy), "utf8");
  const authority = {
    name: "narration_master" as const,
    artifactId: "artifact_narration_master_fixture",
    sha256: "9".repeat(64),
  };

  const reconciled = await store.reconcileNarrationAuthority(
    packagePath,
    projectId,
    sourceId,
    authority,
  );

  expect(
    reconciled.nodes.find(({ type }) => type === "narration.align"),
  ).toMatchObject({ status: "ready", outputs: [] });
  expect(
    reconciled.nodes.find(({ type }) => type === "episodes.finalize"),
  ).toMatchObject({ status: "pending", outputs: [] });
  expect(
    reconciled.nodes.find(({ type }) => type === "narration.lock"),
  ).toEqual(legacyLock);
  const bytesBeforeRepeat = await readFile(statePath);
  await expect(
    store.reconcileNarrationAuthority(
      packagePath,
      projectId,
      sourceId,
      authority,
    ),
  ).resolves.toEqual(reconciled);
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);
});

test("manifest Episode authority atomically repairs P50 through P70 and can rewind to the locked frontier", async () => {
  const fixture = await createLockedNarrationDag();
  const { packagePath, projectId, sourceId, sourceHash, analysisHash, store } =
    fixture;
  const episodeId = "episode_reconciled_001";
  const episodeSha256 = "6".repeat(64);
  const alignmentSha256 = "5".repeat(64);
  const authority = {
    alignment: {
      inputHashes: {
        source_sha256: sourceHash,
        analysis_sha256: analysisHash,
        spoken_text_sha256: "c".repeat(64),
        narration_master_sha256: "9".repeat(64),
        alignment_contract_sha256: "1".repeat(64),
      },
      output: {
        name: "aligned_narration_segments" as const,
        artifactId: `artifact_narration_alignment_${sourceId}`,
        sha256: alignmentSha256,
      },
    },
    finalization: {
      inputHashes: {
        source_sha256: sourceHash,
        analysis_sha256: analysisHash,
        narration_alignment_sha256: alignmentSha256,
        narration_master_sha256: "9".repeat(64),
        episode_policy_sha256: "2".repeat(64),
      },
      episodes: [
        {
          episodeId,
          output: {
            name: "episode_manifest" as const,
            artifactId: `artifact_episode_manifest_${episodeId}`,
            sha256: episodeSha256,
          },
          timeline: {
            inputHashes: {
              episode_sha256: episodeSha256,
              narration_alignment_sha256: alignmentSha256,
              narration_master_sha256: "9".repeat(64),
              primary_aspect_ratio_sha256: "3".repeat(64),
              timeline_contract_sha256: "4".repeat(64),
            },
            outputs: [
              {
                name: "base_timeline" as const,
                artifactId: `artifact_base_timeline_${episodeId}`,
                sha256: "7".repeat(64),
              },
              {
                name: "srt" as const,
                artifactId: `artifact_srt_${episodeId}`,
                sha256: "8".repeat(64),
              },
            ],
          },
        },
      ],
    },
  };

  const reconciled = await store.reconcileEpisodeTimelineAuthority(
    packagePath,
    projectId,
    sourceId,
    authority,
  );
  expect(
    reconciled.nodes.find(({ type }) => type === "narration.align"),
  ).toMatchObject({
    status: "succeeded",
    outputs: [{ sha256: alignmentSha256 }],
  });
  expect(
    reconciled.nodes.find(({ type }) => type === "episodes.finalize"),
  ).toMatchObject({
    status: "succeeded",
    outputs: [{ sha256: episodeSha256 }],
  });
  expect(
    reconciled.nodes.find(({ type }) => type === "timeline.compile_base"),
  ).toMatchObject({
    status: "succeeded",
    outputs: [{ sha256: "7".repeat(64) }, { sha256: "8".repeat(64) }],
  });

  const changedTimeline = structuredClone(authority);
  changedTimeline.finalization.episodes[0]!.timeline.outputs = [
    {
      name: "base_timeline",
      artifactId: `artifact_base_timeline_edited_${episodeId}`,
      sha256: "d".repeat(64),
    },
    {
      name: "srt",
      artifactId: `artifact_srt_edited_${episodeId}`,
      sha256: "e".repeat(64),
    },
  ];
  const repaired = await store.reconcileEpisodeTimelineAuthority(
    packagePath,
    projectId,
    sourceId,
    changedTimeline,
  );
  expect(
    repaired.nodes.find(({ type }) => type === "timeline.compile_base"),
  ).toMatchObject({
    status: "succeeded",
    outputs: [{ sha256: "d".repeat(64) }, { sha256: "e".repeat(64) }],
  });

  const rewound = await store.reconcileEpisodeTimelineAuthority(
    packagePath,
    projectId,
    sourceId,
    null,
  );
  expect(
    rewound.nodes.find(({ type }) => type === "narration.align"),
  ).toMatchObject({ status: "ready", inputHashes: {}, outputs: [] });
  expect(
    rewound.nodes.find(({ type }) => type === "episodes.finalize"),
  ).toMatchObject({ status: "pending", inputHashes: {}, outputs: [] });
  expect(
    rewound.nodes.find(({ type }) => type === "timeline.compile_base"),
  ).toMatchObject({ status: "stale", inputHashes: {}, outputs: [] });
});

test("changing reconciled P70 outputs stales its Episode downstream and clears its pending interaction", async () => {
  const fixture = await createLockedNarrationDag();
  const { packagePath, projectId, sourceId, sourceHash, analysisHash, store } =
    fixture;
  const episodeId = "episode_downstream_invalidation_001";
  const episodeSha256 = "6".repeat(64);
  const alignmentSha256 = "5".repeat(64);
  const authority = {
    alignment: {
      inputHashes: {
        source_sha256: sourceHash,
        analysis_sha256: analysisHash,
        spoken_text_sha256: "c".repeat(64),
        narration_master_sha256: "9".repeat(64),
        alignment_contract_sha256: "1".repeat(64),
      },
      output: {
        name: "aligned_narration_segments" as const,
        artifactId: `artifact_narration_alignment_${sourceId}`,
        sha256: alignmentSha256,
      },
    },
    finalization: {
      inputHashes: {
        source_sha256: sourceHash,
        analysis_sha256: analysisHash,
        narration_alignment_sha256: alignmentSha256,
        narration_master_sha256: "9".repeat(64),
        episode_policy_sha256: "2".repeat(64),
      },
      episodes: [
        {
          episodeId,
          output: {
            name: "episode_manifest" as const,
            artifactId: `artifact_episode_manifest_${episodeId}`,
            sha256: episodeSha256,
          },
          timeline: {
            inputHashes: {
              episode_sha256: episodeSha256,
              narration_alignment_sha256: alignmentSha256,
              narration_master_sha256: "9".repeat(64),
              primary_aspect_ratio_sha256: "3".repeat(64),
              timeline_contract_sha256: "4".repeat(64),
            },
            outputs: [
              {
                name: "base_timeline" as const,
                artifactId: `artifact_base_timeline_${episodeId}`,
                sha256: "7".repeat(64),
              },
              {
                name: "srt" as const,
                artifactId: `artifact_srt_${episodeId}`,
                sha256: "8".repeat(64),
              },
            ],
          },
        },
      ],
    },
  };
  const reconciled = await store.reconcileEpisodeTimelineAuthority(
    packagePath,
    projectId,
    sourceId,
    authority,
  );
  const timelineNode = reconciled.nodes.find(
    (node) =>
      node.type === "timeline.compile_base" &&
      node.scope.episodeId === episodeId,
  )!;
  const downstreamNodeId = `node_bgm_select_and_analyze_${episodeId}`;
  const seeded: DagStateDocument = {
    ...reconciled,
    nodes: [
      ...reconciled.nodes,
      {
        id: downstreamNodeId,
        type: "bgm.select_and_analyze",
        version: 1,
        scope: { projectId, sourceId, episodeId },
        dependencies: [timelineNode.id],
        status: "waiting_for_user",
        executor: "local",
        resourceClass: "audio",
        inputHashes: {
          analysis_version_sha256: "1".repeat(64),
          narration_master_sha256: "9".repeat(64),
          timeline_sha256: "7".repeat(64),
          track_set_sha256: "3".repeat(64),
        },
        cacheKey: "downstream-cache",
        outputs: [
          {
            name: "beat_map",
            artifactId: `artifact_beat_map_${episodeId}`,
            sha256: "a".repeat(64),
          },
        ],
        attempts: 2,
        maxAttempts: 3,
        startedAt: "2026-07-28T02:10:00.000Z",
        checkpoint: { selectedAssetId: "artifact_bgm_fixture" },
      },
    ],
    pendingInteractions: [
      {
        id: "interaction_bgm_selection_fixture",
        nodeId: downstreamNodeId,
        kind: "selection",
        titleKey: "bgm.selection.title",
        messageKey: "bgm.selection.message",
        createdAt: "2026-07-28T02:10:00.000Z",
        actions: [
          {
            id: "confirm",
            labelKey: "common.confirm",
            role: "default",
          },
        ],
      },
    ],
  };
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(seeded),
    "utf8",
  );

  const changed = structuredClone(authority);
  changed.finalization.episodes[0]!.timeline.outputs = [
    {
      name: "base_timeline",
      artifactId: `artifact_base_timeline_changed_${episodeId}`,
      sha256: "d".repeat(64),
    },
    {
      name: "srt",
      artifactId: `artifact_srt_changed_${episodeId}`,
      sha256: "e".repeat(64),
    },
  ];
  const updated = await store.reconcileEpisodeTimelineAuthority(
    packagePath,
    projectId,
    sourceId,
    changed,
  );

  expect(updated.nodes.find(({ id }) => id === timelineNode.id)).toMatchObject({
    status: "succeeded",
    outputs: [{ sha256: "d".repeat(64) }, { sha256: "e".repeat(64) }],
  });
  const downstream = updated.nodes.find(({ id }) => id === downstreamNodeId)!;
  expect(downstream).toMatchObject({
    status: "stale",
    inputHashes: {},
    outputs: [],
    attempts: 2,
  });
  expect(downstream).not.toHaveProperty("cacheKey");
  expect(downstream).not.toHaveProperty("startedAt");
  expect(downstream).not.toHaveProperty("checkpoint");
  expect(updated.pendingInteractions).toEqual([]);
});

test("one DAG mutation interrupts every resumable submission in a large legal snapshot", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_bulk_narration_interrupt";
  const sourceIds = Array.from(
    { length: 700 },
    (_, index) => `source_bulk_interrupt_${index + 1}`,
  );
  const startedAt = "2026-07-28T02:00:00.000Z";
  const document: DagStateDocument = {
    schemaVersion: 1,
    graphVersion: "static-comic-production-v1",
    projectId,
    revision: 8,
    updatedAt: startedAt,
    pendingInteractions: [],
    nodes: sourceIds.flatMap((sourceId, index) => {
      const analysisId = `node_script_analyze_${sourceId}`;
      const checkpoint = narrationCheckpoint({
        generationId: `narration_generation_bulk_${index + 1}`,
      });
      return [
        {
          id: analysisId,
          type: "script.analyze",
          version: 1,
          scope: { projectId, sourceId },
          dependencies: [],
          status: "ready" as const,
          executor: "agent" as const,
          resourceClass: "agent" as const,
          inputHashes: { source_sha256: checkpoint.sourceSha256 },
          outputs: [],
          attempts: 0,
          maxAttempts: 10_000,
        },
        {
          id: `node_narration_synthesize_${sourceId}`,
          type: "narration.synthesize",
          version: 1,
          scope: { projectId, sourceId },
          dependencies: [analysisId],
          status: "running" as const,
          executor: "external" as const,
          resourceClass: "tts" as const,
          inputHashes: {
            source_sha256: checkpoint.sourceSha256,
            analysis_sha256: checkpoint.analysisSha256,
            narration_text_sha256: checkpoint.spokenTextSha256,
            narration_configuration_sha256: checkpoint.configurationSha256,
          },
          outputs: [],
          attempts: 1,
          maxAttempts: 10_000,
          startedAt,
          checkpoint,
        },
      ];
    }),
  };
  const serialized = canonicalJson(document);
  expect(Buffer.byteLength(serialized, "utf8")).toBeLessThan(4 * 1024 * 1024);
  await writeFile(join(packagePath, "dag/state.json"), serialized, "utf8");
  const store = new DagStateStore({
    now: () => "2026-07-28T02:01:00.000Z",
  });

  const interrupted = await store.markInterruptedNarrationSubmissions(
    packagePath,
    projectId,
    sourceIds,
    {
      code: "narration.interrupted_before_checkpoint",
      messageKey: "narration.failed",
      severity: "error",
      retryable: true,
    },
  );

  expect(interrupted.revision).toBe(9);
  const narrationNodes = interrupted.nodes.filter(
    ({ type }) => type === "narration.synthesize",
  );
  expect(narrationNodes).toHaveLength(sourceIds.length);
  expect(
    narrationNodes.every(
      (node) =>
        node.status === "failed" &&
        typeof node.checkpoint === "object" &&
        node.checkpoint !== null &&
        "phase" in node.checkpoint &&
        node.checkpoint.phase === "submitting" &&
        node.problem?.code === "narration.interrupted_before_checkpoint" &&
        node.finishedAt === "2026-07-28T02:01:00.000Z",
    ),
  ).toBe(true);
  await expect(store.inspect(packagePath, projectId)).resolves.toEqual(
    interrupted,
  );
});

test("concurrent mutations serialize revisions without losing a Source", async () => {
  const packagePath = await createProjectPackage();
  let tick = 0;
  const store = new DagStateStore({
    now: () => `2026-07-28T01:0${tick++}:00.000Z`,
  });
  const projectId = "project_dag_fixture";
  await store.create(packagePath, projectId);
  const registrations = [
    { sourceId: "source_concurrent_a", hash: "a".repeat(64) },
    { sourceId: "source_concurrent_b", hash: "b".repeat(64) },
  ];

  const results = await Promise.allSettled(
    registrations.map(({ sourceId, hash }) =>
      store.registerSource(packagePath, projectId, sourceId, hash),
    ),
  );

  expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(
    2,
  );
  const afterRace = await store.inspect(packagePath, projectId);
  expect(afterRace.revision).toBe(3);
  expect(afterRace.nodes).toHaveLength(6);
  expect(new Set(afterRace.nodes.map(({ scope }) => scope.sourceId))).toEqual(
    new Set(registrations.map(({ sourceId }) => sourceId)),
  );
});

test("one indexed Character reconcile handles every Source at the 128-Source Project limit", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_character_reconcile_limit";
  const sourceIds = Array.from(
    { length: 128 },
    (_, index) => `source_character_limit_${index + 1}`,
  );
  const inputHashesBySource = new Map<string, DagCharacterDesignInputHashes>();
  const document: DagStateDocument = {
    schemaVersion: 1,
    graphVersion: "static-comic-production-v1",
    projectId,
    revision: 8,
    updatedAt: "2026-07-28T02:00:00.000Z",
    pendingInteractions: [],
    nodes: sourceIds.flatMap((sourceId, index) => {
      const sourceHash = index.toString(16).padStart(64, "0");
      const analysisHash = (index + sourceIds.length)
        .toString(16)
        .padStart(64, "0");
      const inputHashes = characterDesignInputHashes(sourceHash, analysisHash);
      inputHashesBySource.set(sourceId, inputHashes);
      const analysisId = `node_script_analyze_${sourceId}`;
      const characterId = `node_characters_extract_${sourceId}`;
      return [
        {
          id: analysisId,
          type: "script.analyze",
          version: 1,
          scope: { projectId, sourceId },
          dependencies: [],
          status: "succeeded" as const,
          executor: "agent" as const,
          resourceClass: "agent" as const,
          inputHashes: scriptAnalysisInputHashes(sourceHash),
          outputs: [
            {
              name: "script_analysis",
              artifactId: `artifact_script_analysis_${sourceId}`,
              sha256: analysisHash,
            },
          ],
          attempts: 1,
          maxAttempts: 10_000,
          finishedAt: "2026-07-28T02:00:00.000Z",
        },
        {
          id: characterId,
          type: "characters.extract",
          version: 1,
          scope: { projectId, sourceId },
          dependencies: [analysisId],
          status: "succeeded" as const,
          executor: "agent" as const,
          resourceClass: "agent" as const,
          inputHashes,
          outputs: [
            {
              name: "character_designs",
              artifactId: `artifact_character_designs_${sourceId}`,
              sha256: "a".repeat(64),
            },
          ],
          attempts: 1,
          maxAttempts: 3,
          finishedAt: "2026-07-28T02:00:00.000Z",
        },
        {
          id: `node_narration_synthesize_${sourceId}`,
          type: "narration.synthesize",
          version: 1,
          scope: { projectId, sourceId },
          dependencies: [analysisId],
          status: "ready" as const,
          executor: "external" as const,
          resourceClass: "tts" as const,
          inputHashes: { analysis: analysisHash },
          outputs: [],
          attempts: 0,
          maxAttempts: 3,
        },
        {
          id: `node_character_consumer_${sourceId}`,
          type: "prompts.generate",
          version: 1,
          scope: { projectId, sourceId },
          dependencies: [characterId],
          status: "succeeded" as const,
          executor: "local" as const,
          resourceClass: "filesystem" as const,
          inputHashes: { character_designs_sha256: "a".repeat(64) },
          outputs: [
            {
              name: "prompts",
              artifactId: `artifact_prompts_${sourceId}`,
              sha256: "b".repeat(64),
            },
          ],
          attempts: 1,
          maxAttempts: 3,
          finishedAt: "2026-07-28T02:00:00.000Z",
        },
      ];
    }),
  };
  const serialized = canonicalJson(document);
  expect(Buffer.byteLength(serialized, "utf8")).toBeLessThan(4 * 1024 * 1024);
  await writeFile(join(packagePath, "dag/state.json"), serialized, "utf8");
  const operationCounts = new Map<string, number>();
  const store = new DagStateStore({
    now: () => "2026-07-28T02:01:00.000Z",
    onOperation: (operation, count) => {
      operationCounts.set(
        operation,
        (operationCounts.get(operation) ?? 0) + count,
      );
    },
  });
  const staleSourceIds = sourceIds.slice(0, sourceIds.length / 2);
  const repairedSourceIds = sourceIds.slice(sourceIds.length / 2);

  const reconciled = await store.reconcileCharacterDesigns(
    packagePath,
    projectId,
    {
      staleSourceIds,
      outputRepairs: repairedSourceIds.map((sourceId) => ({
        sourceId,
        inputHashes: inputHashesBySource.get(sourceId)!,
        output: {
          name: "character_designs",
          artifactId: `artifact_character_designs_${sourceId}`,
          sha256: "c".repeat(64),
        },
      })),
    },
  );

  expect(reconciled.revision).toBe(9);
  expect(operationCounts).toEqual(
    new Map([
      ["dag.read", 1],
      ["dag.node_indexed", document.nodes.length],
      ["dag.dependency_indexed", sourceIds.length * 3],
      ["dag.source_lookup", sourceIds.length],
      ["dag.write", 1],
    ]),
  );
  const reconciledCharacters = new Map(
    reconciled.nodes
      .filter(({ type }) => type === "characters.extract")
      .map((node) => [node.scope.sourceId!, node]),
  );
  expect(
    staleSourceIds.every(
      (sourceId) => reconciledCharacters.get(sourceId)?.status === "stale",
    ),
  ).toBe(true);
  expect(
    repairedSourceIds.every(
      (sourceId) =>
        reconciledCharacters.get(sourceId)?.status === "succeeded" &&
        reconciledCharacters.get(sourceId)?.outputs[0]?.sha256 ===
          "c".repeat(64),
    ),
  ).toBe(true);
  const staleConsumers = reconciled.nodes.filter(
    (node) =>
      node.type === "prompts.generate" &&
      staleSourceIds.includes(node.scope.sourceId!),
  );
  expect(staleConsumers.every(({ status }) => status === "stale")).toBe(true);
});

test("Character Design artifact refresh preserves attempts and profile invalidation only stales its lineage", async () => {
  const packagePath = await createProjectPackage();
  let minute = 0;
  const store = new DagStateStore({
    now: () => `2026-07-28T02:${String(minute++).padStart(2, "0")}:00.000Z`,
  });
  const projectId = "project_dag_fixture";
  const sourceId = "source_character_fixture";
  const sourceHash = "a".repeat(64);
  const analysisHash = "b".repeat(64);
  const inputHashes = characterDesignInputHashes(sourceHash, analysisHash);
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    sourceId,
    scriptAnalysisInputHashes(sourceHash),
    {
      name: "script_analysis",
      artifactId: `artifact_script_analysis_${sourceId}`,
      sha256: analysisHash,
    },
  );
  await store.markCharacterDesignsRunning(
    packagePath,
    projectId,
    sourceId,
    inputHashes,
  );
  await store.markCharacterDesignsSucceeded(
    packagePath,
    projectId,
    sourceId,
    inputHashes,
    {
      name: "character_designs",
      artifactId: `artifact_character_designs_${sourceId}`,
      sha256: "c".repeat(64),
    },
  );

  const refreshed = await store.markCharacterDesignsSucceeded(
    packagePath,
    projectId,
    sourceId,
    inputHashes,
    {
      name: "character_designs",
      artifactId: `artifact_character_designs_${sourceId}`,
      sha256: "d".repeat(64),
    },
  );
  expect(
    refreshed.nodes.find(({ type }) => type === "characters.extract"),
  ).toMatchObject({
    status: "succeeded",
    attempts: 1,
    outputs: [{ sha256: "d".repeat(64) }],
  });

  const invalidated = await store.invalidateCharacterDesigns(
    packagePath,
    projectId,
    [sourceId],
  );
  expect(
    invalidated.nodes.find(({ type }) => type === "script.analyze"),
  ).toMatchObject({ status: "succeeded", outputs: [{ sha256: analysisHash }] });
  expect(
    invalidated.nodes.find(({ type }) => type === "characters.extract"),
  ).toMatchObject({
    status: "stale",
    attempts: 1,
    inputHashes: {},
    outputs: [],
  });
  expect(
    invalidated.nodes.find(({ type }) => type === "narration.synthesize"),
  ).toMatchObject({
    status: "ready",
    inputHashes: { analysis: analysisHash },
  });
});

test("P100, optional P105 approval, and P110 persist one episode-scoped storyboard lineage", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_storyboard_dag";
  const sourceId = "source_storyboard_dag";
  const episodeId = "episode_storyboard_dag";
  const store = new DagStateStore({
    now: (() => {
      let minute = 0;
      return () => `2026-07-29T01:${String(minute++).padStart(2, "0")}:00.000Z`;
    })(),
  });
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(storyboardReadyDag(projectId, sourceId, episodeId)),
    "utf8",
  );
  const storyboardInputHashes: DagStoryboardInputHashes = {
    timeline_sha256: "7".repeat(64),
    beat_map_sha256: "8".repeat(64),
    character_designs_sha256: "6".repeat(64),
    primary_aspect_ratio_sha256: "a".repeat(64),
    allowed_source_ratios_sha256: "b".repeat(64),
    agent_profile_sha256: "c".repeat(64),
    output_schema_sha256: "d".repeat(64),
    runtime_execution_fingerprint: "e".repeat(64),
    contract_version: "f".repeat(64),
  };
  const running = await store.markEpisodeStoryboardRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    storyboardInputHashes,
    {
      schemaVersion: 1,
      baselineProjectRevision: "1".repeat(64),
      roughMixSha256: "9".repeat(64),
    },
  );

  expect(
    running.nodes.find(({ type }) => type === "storyboard.generate"),
  ).toMatchObject({
    status: "running",
    dependencies: [
      `node_characters_extract_${sourceId}`,
      `node_timeline_compile_base_${episodeId}`,
      `node_bgm_rough_mix_${episodeId}`,
    ],
    inputHashes: storyboardInputHashes,
    checkpoint: { roughMixSha256: "9".repeat(64) },
  });

  const storyboardOutput = {
    name: "storyboard_shots",
    artifactId: `artifact_storyboard_${episodeId}`,
    sha256: "2".repeat(64),
  };
  const storyboardSucceeded = await store.markEpisodeStoryboardSucceeded(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    storyboardInputHashes,
    storyboardOutput,
    "approved",
  );
  expect(
    storyboardSucceeded.nodes.find(({ type }) => type === "storyboard.review"),
  ).toMatchObject({
    status: "succeeded",
    dependencies: [`node_storyboard_generate_${episodeId}`],
    outputs: [{ name: "approved_storyboard", sha256: "2".repeat(64) }],
  });

  const promptInputHashes: DagPromptCompilationInputHashes = {
    storyboard_sha256: "2".repeat(64),
    character_designs_sha256: "6".repeat(64),
    image_generation_configuration_sha256: "3".repeat(64),
    agent_profile_sha256: "4".repeat(64),
    output_schema_sha256: "5".repeat(64),
    runtime_execution_fingerprint: "a".repeat(64),
    contract_version: "b".repeat(64),
  };
  await store.markEpisodePromptCompilationRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    promptInputHashes,
    {
      schemaVersion: 1,
      baselineProjectRevision: "c".repeat(64),
      baselinePromptManifestSha256: null,
    },
  );
  const succeeded = await store.markEpisodePromptCompilationSucceeded(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    promptInputHashes,
    {
      name: "prompt_manifest",
      artifactId: `artifact_prompt_manifest_${episodeId}`,
      sha256: "d".repeat(64),
    },
  );

  expect(
    succeeded.nodes.find(({ type }) => type === "prompts.compile"),
  ).toMatchObject({
    status: "succeeded",
    dependencies: [`node_storyboard_review_${episodeId}`],
    inputHashes: promptInputHashes,
    outputs: [{ name: "prompt_manifest", sha256: "d".repeat(64) }],
  });
  await expect(store.inspect(packagePath, projectId)).resolves.toEqual(
    succeeded,
  );
});

test("P120 refreshes a browser takeover without leaving the persisted waiting state", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_images_takeover_refresh";
  const sourceId = "source_images_takeover_refresh";
  const episodeId = "episode_images_takeover_refresh";
  const store = new DagStateStore({
    now: (() => {
      let minute = 0;
      return () => `2026-07-29T07:${String(minute++).padStart(2, "0")}:00.000Z`;
    })(),
  });
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(storyboardReadyDag(projectId, sourceId, episodeId)),
    "utf8",
  );
  await store.reconcileEpisodeStoryboardAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    storyboardAuthority(episodeId),
  );
  const promptManifestSha256 = "d".repeat(64);
  const inputHashes = imageGenerationInputHashes("1");
  await store.reconcileEpisodeImageGenerationNodes(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    promptManifestSha256,
    [{ shotId: "shot_001", inputHashes, outputs: [] }],
  );
  const initialCheckpoint: DagImageGenerationCheckpoint = {
    schemaVersion: 1,
    baselineProjectRevision: "a".repeat(64),
    promptManifestRevision: 1,
    promptManifestSha256,
    shotId: "shot_001",
    generationInputSha256: inputHashes.generation_input_sha256,
  };
  await store.markEpisodeImageGenerationRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    inputHashes,
    initialCheckpoint,
  );
  const submittingCheckpoint: DagImageGenerationCheckpoint = {
    ...initialCheckpoint,
    browser: {
      adapterVersion: "jimeng-browser/v1",
      phase: "submitting",
      shotId: "shot_001",
      generationInputSha256: inputHashes.generation_input_sha256,
      baselineSubmissionIds: ["submission_legacy_001"],
      startedAt: "2026-07-29T07:03:00.000Z",
    },
  };
  await store.checkpointEpisodeImageGenerationSubmission(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    inputHashes,
    submittingCheckpoint,
  );
  const waiting = await store.markEpisodeImageGenerationWaiting(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    inputHashes,
    submittingCheckpoint,
    "recovery_required",
  );
  const waitingNode = waiting.nodes.find(
    ({ type, scope }) =>
      type === "images.generate" && scope.shotId === "shot_001",
  );

  const refreshed = await store.refreshEpisodeImageGenerationWaiting(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    inputHashes,
    "login_required",
  );

  expect(refreshed.revision).toBe(waiting.revision + 1);
  expect(
    refreshed.nodes.find(
      ({ type, scope }) =>
        type === "images.generate" && scope.shotId === "shot_001",
    ),
  ).toEqual(waitingNode);
  expect(refreshed.pendingInteractions).toEqual([
    expect.objectContaining({
      nodeId: `node_images_generate_${episodeId}_shot_001`,
      formSchema: {
        type: "object",
        additionalProperties: false,
        properties: { reason: { const: "login_required" } },
      },
    }),
  ]);
});

test("P120 resumes a submitted historical task at the legacy attempt cap without consuming another attempt", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_images_submitted_cap";
  const sourceId = "source_images_submitted_cap";
  const episodeId = "episode_images_submitted_cap";
  const store = new DagStateStore({
    now: () => "2026-08-04T13:00:00.000Z",
  });
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(storyboardReadyDag(projectId, sourceId, episodeId)),
    "utf8",
  );
  await store.reconcileEpisodeStoryboardAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    storyboardAuthority(episodeId),
  );
  const promptManifestSha256 = "d".repeat(64);
  const inputHashes = imageGenerationInputHashes("1");
  await store.reconcileEpisodeImageGenerationNodes(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    promptManifestSha256,
    [{ shotId: "shot_001", inputHashes, outputs: [] }],
  );
  const checkpoint: DagImageGenerationCheckpoint = {
    schemaVersion: 1,
    baselineProjectRevision: "a".repeat(64),
    promptManifestRevision: 1,
    promptManifestSha256,
    shotId: "shot_001",
    generationInputSha256: inputHashes.generation_input_sha256,
    browser: {
      adapterVersion: "jimeng-browser/v1",
      phase: "submitted",
      shotId: "shot_001",
      generationInputSha256: inputHashes.generation_input_sha256,
      submissionId: "submission_existing_shot_001",
    },
  };
  await store.markEpisodeImageGenerationRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    inputHashes,
    checkpoint,
  );
  await store.markEpisodeImageGenerationFailed(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    inputHashes,
    {
      code: "images.generation_failed",
      messageKey: "images.problem.generationFailed.body",
      severity: "error",
      retryable: true,
    },
  );

  const statePath = join(packagePath, "dag/state.json");
  const historical = JSON.parse(
    await readFile(statePath, "utf8"),
  ) as DagStateDocument;
  const imageNode = historical.nodes.find(
    (node) =>
      node.type === "images.generate" && node.scope.shotId === "shot_001",
  )!;
  imageNode.attempts = imageNode.maxAttempts;
  await writeFile(statePath, canonicalJson(historical), "utf8");

  const resumed = await store.markEpisodeImageGenerationRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    inputHashes,
    checkpoint,
  );

  expect(
    resumed.nodes.find(
      (node) =>
        node.type === "images.generate" && node.scope.shotId === "shot_001",
    ),
  ).toMatchObject({
    status: "running",
    attempts: 3,
    checkpoint,
  });
});

test("P120 checkpoints one browser takeover and retries only the failed Shot", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_images_dag";
  const sourceId = "source_images_dag";
  const episodeId = "episode_images_dag";
  const store = new DagStateStore({
    now: (() => {
      let minute = 0;
      return () => `2026-07-29T08:${String(minute++).padStart(2, "0")}:00.000Z`;
    })(),
  });
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(storyboardReadyDag(projectId, sourceId, episodeId)),
    "utf8",
  );
  await store.reconcileEpisodeStoryboardAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    storyboardAuthority(episodeId),
  );
  const promptManifestSha256 = "d".repeat(64);
  const firstInput = imageGenerationInputHashes("1");
  const secondInput = imageGenerationInputHashes("2");
  const prepared = await store.reconcileEpisodeImageGenerationNodes(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    promptManifestSha256,
    [
      { shotId: "shot_001", inputHashes: firstInput, outputs: [] },
      { shotId: "shot_002", inputHashes: secondInput, outputs: [] },
    ],
  );
  expect(
    prepared.nodes
      .filter(({ type }) => type === "images.generate")
      .map(({ scope, status, dependencies }) => ({
        shotId: scope.shotId,
        status,
        dependencies,
      })),
  ).toEqual([
    {
      shotId: "shot_001",
      status: "ready",
      dependencies: [`node_prompts_compile_${episodeId}`],
    },
    {
      shotId: "shot_002",
      status: "ready",
      dependencies: [`node_prompts_compile_${episodeId}`],
    },
  ]);

  const initialCheckpoint: DagImageGenerationCheckpoint = {
    schemaVersion: 1,
    baselineProjectRevision: "a".repeat(64),
    promptManifestRevision: 1,
    promptManifestSha256,
    shotId: "shot_001",
    generationInputSha256: firstInput.generation_input_sha256,
  };
  await store.markEpisodeImageGenerationRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    firstInput,
    initialCheckpoint,
  );
  const submittingCheckpoint: DagImageGenerationCheckpoint = {
    ...initialCheckpoint,
    browser: {
      adapterVersion: "jimeng-browser/v1",
      phase: "submitting",
      shotId: "shot_001",
      generationInputSha256: firstInput.generation_input_sha256,
      baselineSubmissionIds: ["submission_legacy_001"],
      startedAt: "2026-07-29T08:03:00.000Z",
    },
  };
  await store.checkpointEpisodeImageGenerationSubmission(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    firstInput,
    submittingCheckpoint,
  );
  const recoveryWait = await store.markEpisodeImageGenerationWaiting(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    firstInput,
    submittingCheckpoint,
    "recovery_required",
  );
  expect(recoveryWait.pendingInteractions[0]?.formSchema).toMatchObject({
    properties: { reason: { const: "recovery_required" } },
  });
  await store.resumeEpisodeImageGeneration(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    firstInput,
  );
  const submittedCheckpoint: DagImageGenerationCheckpoint = {
    ...initialCheckpoint,
    browser: {
      adapterVersion: "jimeng-browser/v1",
      phase: "submitted",
      shotId: "shot_001",
      generationInputSha256: firstInput.generation_input_sha256,
      submissionId: "submission_fixture_001",
    },
  };
  await store.checkpointEpisodeImageGenerationSubmission(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    firstInput,
    submittedCheckpoint,
  );
  const phaseLedger = JSON.parse(
    await readFile(
      join(packagePath, "dag/retired-image-submissions.json"),
      "utf8",
    ),
  ) as {
    entries: Array<{ checkpoint: DagImageGenerationCheckpoint }>;
  };
  expect(phaseLedger.entries).toContainEqual(
    expect.objectContaining({ checkpoint: submittingCheckpoint }),
  );
  const waiting = await store.markEpisodeImageGenerationWaiting(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    firstInput,
    submittedCheckpoint,
    "verification_required",
  );
  expect(
    waiting.nodes.find(
      ({ type, scope }) =>
        type === "images.generate" && scope.shotId === "shot_001",
    ),
  ).toMatchObject({ status: "waiting_for_user", attempts: 1 });
  expect(waiting.pendingInteractions).toEqual([
    expect.objectContaining({
      nodeId: `node_images_generate_${episodeId}_shot_001`,
      kind: "browser_takeover",
      titleKey: "browser.verification.title",
      messageKey: "browser.verification.body",
      actions: [
        {
          id: "continue",
          labelKey: "browser.verification.done",
          role: "default",
        },
      ],
    }),
  ]);

  const resumed = await store.resumeEpisodeImageGeneration(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    firstInput,
  );
  expect(
    resumed.nodes.find(({ scope }) => scope.shotId === "shot_001"),
  ).toMatchObject({ status: "running", attempts: 1 });
  expect(resumed.pendingInteractions).toEqual([]);

  const firstSucceeded = await store.markEpisodeImageGenerationSucceeded(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_001",
    firstInput,
    [
      {
        name: "candidate_image",
        artifactId: "artifact_shot_001_candidate_01",
        sha256: "3".repeat(64),
      },
      {
        name: "candidate_image",
        artifactId: "artifact_shot_001_candidate_03",
        sha256: "4".repeat(64),
      },
    ],
  );
  expect(
    firstSucceeded.nodes.find(({ scope }) => scope.shotId === "shot_001"),
  ).toMatchObject({ status: "succeeded", attempts: 1 });

  const secondCheckpoint: DagImageGenerationCheckpoint = {
    ...initialCheckpoint,
    baselineProjectRevision: "b".repeat(64),
    shotId: "shot_002",
    generationInputSha256: secondInput.generation_input_sha256,
  };
  await store.markEpisodeImageGenerationRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_002",
    secondInput,
    secondCheckpoint,
  );
  await store.markEpisodeImageGenerationFailed(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_002",
    secondInput,
    {
      code: "images.generation_failed",
      messageKey: "images.problem.generationFailed.body",
      severity: "error",
      retryable: true,
    },
  );
  const retried = await store.markEpisodeImageGenerationRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "shot_002",
    secondInput,
    secondCheckpoint,
  );
  expect(
    retried.nodes.find(({ scope }) => scope.shotId === "shot_001"),
  ).toMatchObject({ status: "succeeded", attempts: 1 });
  expect(
    retried.nodes.find(({ scope }) => scope.shotId === "shot_002"),
  ).toMatchObject({ status: "running", attempts: 2 });
});

test("P130 changes only one Shot selection and stales render descendants", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_image_selection_dag";
  const sourceId = "source_image_selection_dag";
  const episodeId = "episode_image_selection_dag";
  const store = new DagStateStore({
    now: (() => {
      let minute = 0;
      return () => `2026-07-29T09:${String(minute++).padStart(2, "0")}:00.000Z`;
    })(),
  });
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(storyboardReadyDag(projectId, sourceId, episodeId)),
    "utf8",
  );
  await store.reconcileEpisodeStoryboardAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    storyboardAuthority(episodeId),
  );

  const firstGeneration = imageGenerationInputHashes("1");
  const secondGeneration = imageGenerationInputHashes("2");
  const firstCandidate = {
    name: "candidate_image",
    artifactId: "artifact_shot_001_candidate_01",
    sha256: "3".repeat(64),
  } as const;
  const alternateCandidate = {
    name: "candidate_image",
    artifactId: "artifact_shot_001_candidate_04",
    sha256: "4".repeat(64),
  } as const;
  const secondCandidate = {
    name: "candidate_image",
    artifactId: "artifact_shot_002_candidate_02",
    sha256: "5".repeat(64),
  } as const;
  await store.reconcileEpisodeImageGenerationNodes(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "d".repeat(64),
    [
      {
        shotId: "shot_001",
        inputHashes: firstGeneration,
        outputs: [firstCandidate, alternateCandidate],
      },
      {
        shotId: "shot_002",
        inputHashes: secondGeneration,
        outputs: [secondCandidate],
      },
    ],
  );

  const firstSelection: DagImageSelectionInputHashes = {
    generation_input_sha256: firstGeneration.generation_input_sha256,
    candidate_set_sha256: "6".repeat(64),
    selection_policy_sha256: "7".repeat(64),
  };
  const secondSelection: DagImageSelectionInputHashes = {
    generation_input_sha256: secondGeneration.generation_input_sha256,
    candidate_set_sha256: "8".repeat(64),
    selection_policy_sha256: "7".repeat(64),
  };
  const selected = await store.reconcileEpisodeImageSelectionNodes(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    [
      {
        shotId: "shot_001",
        inputHashes: firstSelection,
        output: {
          name: "image_selection",
          artifactId: firstCandidate.artifactId,
          sha256: firstCandidate.sha256,
        },
      },
      {
        shotId: "shot_002",
        inputHashes: secondSelection,
        output: {
          name: "image_selection",
          artifactId: secondCandidate.artifactId,
          sha256: secondCandidate.sha256,
        },
      },
    ],
  );
  expect(
    selected.nodes
      .filter(({ type }) => type === "images.select_default")
      .map(({ scope, status, dependencies, outputs }) => ({
        shotId: scope.shotId,
        status,
        dependencies,
        outputs,
      })),
  ).toEqual([
    {
      shotId: "shot_001",
      status: "succeeded",
      dependencies: [`node_images_generate_${episodeId}_shot_001`],
      outputs: [
        {
          name: "image_selection",
          artifactId: firstCandidate.artifactId,
          sha256: firstCandidate.sha256,
        },
      ],
    },
    {
      shotId: "shot_002",
      status: "succeeded",
      dependencies: [`node_images_generate_${episodeId}_shot_002`],
      outputs: [
        {
          name: "image_selection",
          artifactId: secondCandidate.artifactId,
          sha256: secondCandidate.sha256,
        },
      ],
    },
  ]);

  const firstSelectionBefore = selected.nodes.find(
    ({ type, scope }) =>
      type === "images.select_default" && scope.shotId === "shot_001",
  )!;
  const secondSelectionBefore = selected.nodes.find(
    ({ type, scope }) =>
      type === "images.select_default" && scope.shotId === "shot_002",
  )!;
  const generationNodesBefore = selected.nodes.filter(
    ({ type }) => type === "images.generate",
  );
  const promptBefore = selected.nodes.find(
    ({ type }) => type === "prompts.compile",
  );
  const renderNode = {
    id: `node_timeline_compile_final_${episodeId}`,
    type: "timeline.compile_final",
    version: 1,
    scope: { projectId, sourceId, episodeId },
    dependencies: [firstSelectionBefore.id, secondSelectionBefore.id],
    status: "succeeded",
    executor: "local",
    resourceClass: "project_writer",
    inputHashes: {
      base_timeline_sha256: "7".repeat(64),
      srt_sha256: "c".repeat(64),
      rough_mix_sha256: "9".repeat(64),
      storyboard_sha256: "2".repeat(64),
      candidate_manifest_sha256: "8".repeat(64),
      selection_manifest_sha256: "9".repeat(64),
      final_timeline_contract_sha256: "b".repeat(64),
    },
    outputs: [
      {
        name: "final_timeline",
        artifactId: `artifact_final_timeline_${episodeId}`,
        sha256: "a".repeat(64),
      },
    ],
    attempts: 1,
    maxAttempts: 3,
    startedAt: "2026-07-29T09:10:00.000Z",
    finishedAt: "2026-07-29T09:11:00.000Z",
  } as const;
  const videoNode = {
    id: `node_video_render_${episodeId}`,
    type: "video.render",
    version: 1,
    scope: { projectId, sourceId, episodeId },
    dependencies: [renderNode.id],
    status: "succeeded",
    executor: "local",
    resourceClass: "render",
    inputHashes: {
      final_timeline_sha256: renderNode.outputs[0].sha256,
      render_configuration_sha256: "d".repeat(64),
      render_adapter_sha256: "e".repeat(64),
    },
    outputs: [
      {
        name: "final_mp4",
        artifactId: `artifact_final_video_${episodeId}`,
        sha256: "f".repeat(64),
      },
    ],
    attempts: 1,
    maxAttempts: 3,
    startedAt: "2026-07-29T09:12:00.000Z",
    finishedAt: "2026-07-29T09:13:00.000Z",
  } as const;
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson({
      ...selected,
      nodes: [...selected.nodes, renderNode, videoNode],
    }),
    "utf8",
  );

  const changed = await store.reconcileEpisodeImageSelectionNodes(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    [
      {
        shotId: "shot_001",
        inputHashes: firstSelection,
        output: {
          name: "image_selection",
          artifactId: alternateCandidate.artifactId,
          sha256: alternateCandidate.sha256,
        },
      },
      {
        shotId: "shot_002",
        inputHashes: secondSelection,
        output: {
          name: "image_selection",
          artifactId: secondCandidate.artifactId,
          sha256: secondCandidate.sha256,
        },
      },
    ],
  );

  expect(
    changed.nodes.find(
      ({ type, scope }) =>
        type === "images.select_default" && scope.shotId === "shot_001",
    ),
  ).toMatchObject({
    status: "succeeded",
    inputHashes: firstSelection,
    outputs: [
      {
        name: "image_selection",
        artifactId: alternateCandidate.artifactId,
        sha256: alternateCandidate.sha256,
      },
    ],
  });
  expect(
    changed.nodes.find(
      ({ type, scope }) =>
        type === "images.select_default" && scope.shotId === "shot_002",
    ),
  ).toEqual(secondSelectionBefore);
  expect(
    changed.nodes.filter(({ type }) => type === "images.generate"),
  ).toEqual(generationNodesBefore);
  expect(changed.nodes.find(({ type }) => type === "prompts.compile")).toEqual(
    promptBefore,
  );
  expect(
    changed.nodes.find(({ type }) => type === "timeline.compile_final"),
  ).toMatchObject({ status: "stale", inputHashes: {}, outputs: [] });
  expect(
    changed.nodes.find(({ type }) => type === "video.render"),
  ).toMatchObject({ status: "stale", inputHashes: {}, outputs: [] });

  const candidatesChanged = await store.reconcileEpisodeImageGenerationNodes(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "d".repeat(64),
    [
      {
        shotId: "shot_001",
        inputHashes: firstGeneration,
        outputs: [alternateCandidate],
      },
      {
        shotId: "shot_002",
        inputHashes: secondGeneration,
        outputs: [secondCandidate],
      },
    ],
  );
  expect(
    candidatesChanged.nodes.find(
      ({ type, scope }) =>
        type === "images.select_default" && scope.shotId === "shot_001",
    ),
  ).toMatchObject({ status: "stale", inputHashes: {}, outputs: [] });
  expect(
    candidatesChanged.nodes.find(
      ({ type, scope }) =>
        type === "images.select_default" && scope.shotId === "shot_002",
    ),
  ).toEqual(secondSelectionBefore);
  expect(
    candidatesChanged.nodes.find(({ type }) => type === "prompts.compile"),
  ).toEqual(promptBefore);
});

test("P130 reconciles a large Shot set with one node index and linear lookups", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_image_selection_scale";
  const sourceId = "source_image_selection_scale";
  const episodeId = "episode_image_selection_scale";
  const finishedAt = "2026-07-29T10:00:00.000Z";
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(storyboardReadyDag(projectId, sourceId, episodeId)),
    "utf8",
  );
  const setupStore = new DagStateStore({ now: () => finishedAt });
  const storyboardReady = await setupStore.reconcileEpisodeStoryboardAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    storyboardAuthority(episodeId),
  );
  const shotCount = 256;
  const reconciliations: Array<{
    shotId: string;
    inputHashes: DagImageSelectionInputHashes;
    output: {
      name: "image_selection";
      artifactId: string;
      sha256: string;
    };
  }> = [];
  const imageNodes: DagStateDocument["nodes"] = [];
  for (let index = 0; index < shotCount; index += 1) {
    const suffix = String(index + 1).padStart(4, "0");
    const shotId = `shot_scale_${suffix}`;
    const generationInputSha256 = (index + 1).toString(16).padStart(64, "0");
    const firstSha256 = (shotCount + index + 1).toString(16).padStart(64, "0");
    const alternateSha256 = (shotCount * 2 + index + 1)
      .toString(16)
      .padStart(64, "0");
    const generationInput: DagImageGenerationInputHashes = {
      generation_input_sha256: generationInputSha256,
      prompt_item_sha256: "3".repeat(64),
      reference_assets_sha256: "4".repeat(64),
      image_generation_configuration_sha256: "5".repeat(64),
      browser_adapter_sha256: "6".repeat(64),
      candidate_contract_sha256: "7".repeat(64),
    };
    const selectionInput: DagImageSelectionInputHashes = {
      generation_input_sha256: generationInputSha256,
      candidate_set_sha256: (shotCount * 3 + index + 1)
        .toString(16)
        .padStart(64, "0"),
      selection_policy_sha256: "8".repeat(64),
    };
    const firstArtifactId = `artifact_${shotId}_candidate_01`;
    const alternateArtifactId = `artifact_${shotId}_candidate_04`;
    const generationNodeId = `node_images_generate_${episodeId}_${shotId}`;
    imageNodes.push(
      {
        id: generationNodeId,
        type: "images.generate",
        version: 1,
        scope: { projectId, sourceId, episodeId, shotId },
        dependencies: [`node_prompts_compile_${episodeId}`],
        status: "succeeded",
        executor: "external",
        resourceClass: "chrome",
        inputHashes: generationInput,
        outputs: [
          {
            name: "candidate_image",
            artifactId: firstArtifactId,
            sha256: firstSha256,
          },
          {
            name: "candidate_image",
            artifactId: alternateArtifactId,
            sha256: alternateSha256,
          },
        ],
        attempts: 1,
        maxAttempts: 3,
        finishedAt,
      },
      {
        id: `node_images_select_${episodeId}_${shotId}`,
        type: "images.select_default",
        version: 1,
        scope: { projectId, sourceId, episodeId, shotId },
        dependencies: [generationNodeId],
        status: "succeeded",
        executor: "local",
        resourceClass: "project_writer",
        inputHashes: selectionInput,
        outputs: [
          {
            name: "image_selection",
            artifactId: firstArtifactId,
            sha256: firstSha256,
          },
        ],
        attempts: 1,
        maxAttempts: 1,
        finishedAt,
      },
    );
    reconciliations.push({
      shotId,
      inputHashes: selectionInput,
      output: {
        name: "image_selection",
        artifactId: alternateArtifactId,
        sha256: alternateSha256,
      },
    });
  }
  const document: DagStateDocument = {
    ...storyboardReady,
    nodes: [...storyboardReady.nodes, ...imageNodes],
  };
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(document),
    "utf8",
  );
  const operationCounts = new Map<string, number>();
  const store = new DagStateStore({
    now: () => "2026-07-29T10:01:00.000Z",
    onOperation: (operation, count) => {
      operationCounts.set(
        operation,
        (operationCounts.get(operation) ?? 0) + count,
      );
    },
  });

  const reconciled = await store.reconcileEpisodeImageSelectionNodes(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    reconciliations,
  );

  const dependencyCount = document.nodes.reduce(
    (count, node) => count + node.dependencies.length,
    0,
  );
  expect(operationCounts).toEqual(
    new Map([
      ["dag.read", 1],
      ["dag.node_indexed", document.nodes.length],
      ["dag.dependency_indexed", dependencyCount],
      ["dag.image_selection_lookup", shotCount * 2],
      ["dag.write", 1],
    ]),
  );
  expect(
    reconciled.nodes
      .filter(({ type }) => type === "images.select_default")
      .every(
        ({ outputs }) =>
          outputs[0]?.artifactId.endsWith("candidate_04") === true,
      ),
  ).toBe(true);
});

test("P140 waits for every Episode selection and reconciles one verified final Timeline before P150 becomes ready", async () => {
  const {
    packagePath,
    projectId,
    sourceId,
    episodeId,
    store,
    selectionNodeIds,
  } = await createImageSelectedDagFixture();
  const inputHashes = {
    base_timeline_sha256: "7".repeat(64),
    srt_sha256: "c".repeat(64),
    rough_mix_sha256: "9".repeat(64),
    storyboard_sha256: "2".repeat(64),
    candidate_manifest_sha256: "3".repeat(64),
    selection_manifest_sha256: "4".repeat(64),
    final_timeline_contract_sha256: "5".repeat(64),
  } as const;

  const ready = await store.reconcileEpisodeFinalTimelineNode(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    null,
  );

  expect(
    ready.nodes.find(({ type }) => type === "timeline.compile_final"),
  ).toMatchObject({
    id: `node_timeline_compile_final_${episodeId}`,
    dependencies: selectionNodeIds,
    status: "ready",
    inputHashes,
    outputs: [],
    attempts: 0,
  });
  expect(ready.nodes.find(({ type }) => type === "video.render")).toMatchObject(
    {
      id: `node_video_render_${episodeId}`,
      dependencies: [`node_timeline_compile_final_${episodeId}`],
      status: "pending",
      inputHashes: {},
      outputs: [],
      attempts: 0,
    },
  );

  const output = {
    name: "final_timeline",
    artifactId: `artifact_final_timeline_${episodeId}`,
    sha256: "6".repeat(64),
  } as const;
  const reconciled = await store.reconcileEpisodeFinalTimelineNode(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    output,
  );

  expect(
    reconciled.nodes.find(({ type }) => type === "timeline.compile_final"),
  ).toMatchObject({
    status: "succeeded",
    inputHashes,
    outputs: [output],
    attempts: 1,
  });
  expect(
    reconciled.nodes.find(({ type }) => type === "video.render"),
  ).toMatchObject({
    status: "ready",
    inputHashes: {},
    outputs: [],
    attempts: 0,
  });
});

test("P140 stays pending until every Episode P130 selection is succeeded", async () => {
  const { packagePath, projectId, sourceId, episodeId, store } =
    await createImageSelectedDagFixture();
  const selected = await store.inspect(packagePath, projectId);
  const selections = selected.nodes
    .filter(({ type }) => type === "images.select_default")
    .sort((left, right) => left.id.localeCompare(right.id));
  await store.reconcileEpisodeImageSelectionNodes(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    selections.map((node, index) => ({
      shotId: node.scope.shotId!,
      inputHashes: node.inputHashes as DagImageSelectionInputHashes,
      output: index === 0 ? node.outputs[0]! : null,
    })),
  );
  const inputHashes = {
    base_timeline_sha256: "7".repeat(64),
    srt_sha256: "c".repeat(64),
    rough_mix_sha256: "9".repeat(64),
    storyboard_sha256: "2".repeat(64),
    candidate_manifest_sha256: "3".repeat(64),
    selection_manifest_sha256: "4".repeat(64),
    final_timeline_contract_sha256: "5".repeat(64),
  } as const;
  const pending = await store.reconcileEpisodeFinalTimelineNode(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    null,
  );
  expect(
    pending.nodes.find(({ type }) => type === "timeline.compile_final"),
  ).toMatchObject({
    status: "pending",
    dependencies: selections.map(({ id }) => id),
    inputHashes,
  });
  expect(
    pending.nodes.find(({ type }) => type === "video.render"),
  ).toMatchObject({ status: "pending", inputHashes: {}, outputs: [] });
  await expect(
    store.reconcileEpisodeFinalTimelineNode(
      packagePath,
      projectId,
      sourceId,
      episodeId,
      inputHashes,
      {
        name: "final_timeline",
        artifactId: `artifact_final_timeline_${episodeId}`,
        sha256: "6".repeat(64),
      },
    ),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
});

test("P150 starts from its exact render inputs and advances a bounded resumable checkpoint", async () => {
  const {
    packagePath,
    projectId,
    sourceId,
    episodeId,
    store,
    finalTimelineOutput,
  } = await createFinalTimelineDagFixture();
  const inputHashes = videoRenderInputHashes(finalTimelineOutput.sha256);
  const checkpoint: DagVideoRenderCheckpoint = {
    schemaVersion: 1,
    baselineProjectRevision: "a".repeat(64),
    target: "final",
    completedShotIntermediates: [],
  };

  const ready = await store.reconcileEpisodeVideoRenderNode(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    [],
  );
  expect(ready.nodes.find(({ type }) => type === "video.render")).toMatchObject(
    {
      status: "ready",
      inputHashes,
      attempts: 0,
    },
  );

  const running = await store.markEpisodeVideoRenderRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    checkpoint,
  );
  expect(
    running.nodes.find(({ type }) => type === "video.render"),
  ).toMatchObject({
    status: "running",
    inputHashes,
    outputs: [],
    attempts: 1,
    checkpoint,
  });

  const advancedCheckpoint: DagVideoRenderCheckpoint = {
    ...checkpoint,
    completedShotIntermediates: [
      {
        shotId: "shot_001",
        artifactId: "artifact_render_intermediate_shot_001",
        sha256: "b".repeat(64),
      },
    ],
  };
  const checkpointed = await store.updateEpisodeVideoRenderCheckpoint(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    advancedCheckpoint,
  );
  expect(
    checkpointed.nodes.find(({ type }) => type === "video.render"),
  ).toMatchObject({
    status: "running",
    attempts: 1,
    checkpoint: advancedCheckpoint,
  });
});

test("P150 exposes preview artifacts as ready work and only final output succeeds the render", async () => {
  const {
    packagePath,
    projectId,
    sourceId,
    episodeId,
    store,
    finalTimelineOutput,
  } = await createFinalTimelineDagFixture();
  const inputHashes = videoRenderInputHashes(finalTimelineOutput.sha256);
  await store.reconcileEpisodeVideoRenderNode(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    [],
  );
  const previewCheckpoint: DagVideoRenderCheckpoint = {
    schemaVersion: 1,
    baselineProjectRevision: "a".repeat(64),
    target: "preview",
    completedShotIntermediates: [],
  };
  await store.markEpisodeVideoRenderRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    previewCheckpoint,
  );
  const previewOutputs = [
    {
      name: "preview_mp4",
      artifactId: `artifact_preview_${episodeId}`,
      sha256: "b".repeat(64),
    },
    {
      name: "render_manifest",
      artifactId: `artifact_render_manifest_${episodeId}`,
      sha256: "c".repeat(64),
    },
  ] as const;

  const previewReady = await store.markEpisodeVideoPreviewReady(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    previewOutputs,
  );
  const previewNode = previewReady.nodes.find(
    ({ type }) => type === "video.render",
  );
  expect(previewNode).toMatchObject({
    status: "ready",
    inputHashes,
    outputs: previewOutputs,
    attempts: 1,
  });
  expect(previewNode).not.toHaveProperty("checkpoint");

  const finalCheckpoint: DagVideoRenderCheckpoint = {
    ...previewCheckpoint,
    target: "final",
  };
  const finalRunning = await store.markEpisodeVideoRenderRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    finalCheckpoint,
  );
  expect(
    finalRunning.nodes.find(({ type }) => type === "video.render"),
  ).toMatchObject({
    status: "running",
    outputs: previewOutputs,
    attempts: 1,
  });

  const cancelledFinal = await store.markEpisodeVideoRenderCancelled(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    {
      code: "render.user_cancelled",
      messageKey: "render.cancelled",
      severity: "error",
      retryable: true,
    },
  );
  expect(
    cancelledFinal.nodes.find(({ type }) => type === "video.render"),
  ).toMatchObject({ status: "cancelled", outputs: previewOutputs });

  const finalRetried = await store.markEpisodeVideoRenderRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    finalCheckpoint,
  );
  expect(
    finalRetried.nodes.find(({ type }) => type === "video.render"),
  ).toMatchObject({ status: "running", outputs: previewOutputs, attempts: 2 });

  const finalOutput = {
    name: "final_mp4",
    artifactId: `artifact_final_video_${episodeId}`,
    sha256: "d".repeat(64),
  } as const;
  const succeeded = await store.markEpisodeVideoRenderSucceeded(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    [...previewOutputs, finalOutput],
  );
  const succeededNode = succeeded.nodes.find(
    ({ type }) => type === "video.render",
  );
  expect(succeededNode).toMatchObject({
    status: "succeeded",
    inputHashes,
    outputs: [...previewOutputs, finalOutput],
    attempts: 2,
  });
  expect(succeededNode).not.toHaveProperty("checkpoint");
});

test("P160 becomes ready only after a final render and records an idempotent Delivery Bundle authority", async () => {
  const {
    packagePath,
    projectId,
    sourceId,
    episodeId,
    store,
    finalTimelineOutput,
  } = await createFinalTimelineDagFixture();
  const renderInputHashes = videoRenderInputHashes(finalTimelineOutput.sha256);
  await store.reconcileEpisodeVideoRenderNode(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    renderInputHashes,
    [],
  );
  await store.markEpisodeVideoRenderRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    renderInputHashes,
    {
      schemaVersion: 1,
      baselineProjectRevision: "a".repeat(64),
      target: "final",
      completedShotIntermediates: [],
    },
  );
  const renderOutputs = [
    {
      name: "render_manifest",
      artifactId: `artifact_render_manifest_${episodeId}`,
      sha256: "b".repeat(64),
    },
    {
      name: "final_mp4",
      artifactId: `artifact_final_video_${episodeId}`,
      sha256: "c".repeat(64),
    },
  ] as const;
  const rendered = await store.markEpisodeVideoRenderSucceeded(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    renderInputHashes,
    renderOutputs,
  );
  expect(
    rendered.nodes.find(({ type }) => type === "delivery.package"),
  ).toMatchObject({
    status: "ready",
    dependencies: [`node_video_render_${episodeId}`],
    attempts: 0,
  });

  const deliveryInputHashes = {
    final_video_sha256: "c".repeat(64),
    render_manifest_sha256: "b".repeat(64),
    delivery_contract_sha256: "d".repeat(64),
  };
  const deliveryOutputs = [
    {
      name: "delivery_bundle",
      artifactId: `artifact_delivery_${episodeId}`,
      sha256: "e".repeat(64),
    },
    {
      name: "delivery_manifest",
      artifactId: `artifact_delivery_manifest_${episodeId}`,
      sha256: "f".repeat(64),
    },
  ] as const;
  const deliveryFailure = {
    code: "delivery.secret_detected",
    messageKey: "delivery.failed",
    severity: "error",
    retryable: false,
  } as const;
  const failedDelivery = await store.markEpisodeDeliveryFailed(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    deliveryInputHashes,
    deliveryFailure,
  );
  expect(
    failedDelivery.nodes.find(({ type }) => type === "delivery.package"),
  ).toMatchObject({
    status: "failed",
    inputHashes: deliveryInputHashes,
    outputs: [],
    attempts: 1,
    problem: deliveryFailure,
  });
  const delivered = await store.markEpisodeDeliverySucceeded(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    deliveryInputHashes,
    deliveryOutputs,
  );
  expect(
    delivered.nodes.find(({ type }) => type === "delivery.package"),
  ).toMatchObject({
    status: "succeeded",
    inputHashes: deliveryInputHashes,
    outputs: deliveryOutputs,
    attempts: 2,
  });

  const repeated = await store.markEpisodeDeliverySucceeded(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    deliveryInputHashes,
    deliveryOutputs,
  );
  expect(repeated.revision).toBe(delivered.revision);
});

test("P150 preserves resumable failures and cancellations while a changed input resets attempts and stales descendants", async () => {
  const {
    packagePath,
    projectId,
    sourceId,
    episodeId,
    store,
    finalTimelineOutput,
  } = await createFinalTimelineDagFixture();
  const inputHashes = videoRenderInputHashes(finalTimelineOutput.sha256);
  const checkpoint: DagVideoRenderCheckpoint = {
    schemaVersion: 1,
    baselineProjectRevision: "a".repeat(64),
    target: "final",
    completedShotIntermediates: [
      {
        shotId: "shot_001",
        artifactId: "artifact_resume_render_shot_001",
        sha256: "b".repeat(64),
      },
    ],
  };
  await store.reconcileEpisodeVideoRenderNode(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    [],
  );
  await store.markEpisodeVideoRenderRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    checkpoint,
  );
  const failure = {
    code: "render.ffmpeg_failed",
    messageKey: "render.failed",
    severity: "error",
    retryable: true,
  } as const;
  const failed = await store.markEpisodeVideoRenderFailed(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    failure,
  );
  expect(
    failed.nodes.find(({ type }) => type === "video.render"),
  ).toMatchObject({
    status: "failed",
    attempts: 1,
    checkpoint,
    problem: failure,
  });

  const retried = await store.markEpisodeVideoRenderRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    checkpoint,
  );
  expect(
    retried.nodes.find(({ type }) => type === "video.render"),
  ).toMatchObject({ status: "running", attempts: 2, checkpoint });
  const cancellation = {
    code: "render.user_cancelled",
    messageKey: "render.cancelled",
    severity: "error",
    retryable: true,
  } as const;
  const cancelled = await store.markEpisodeVideoRenderCancelled(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    cancellation,
  );
  expect(
    cancelled.nodes.find(({ type }) => type === "video.render"),
  ).toMatchObject({
    status: "cancelled",
    attempts: 2,
    checkpoint,
    problem: cancellation,
  });

  const renderNodeId = `node_video_render_${episodeId}`;
  const deliveryNode = {
    id: `node_delivery_package_${episodeId}`,
    type: "delivery.package",
    version: 1,
    scope: { projectId, sourceId, episodeId },
    dependencies: [renderNodeId],
    status: "ready",
    executor: "local",
    resourceClass: "project_writer",
    inputHashes: {},
    outputs: [],
    attempts: 0,
    maxAttempts: 3,
  } as const;
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson({
      ...cancelled,
      nodes: [...cancelled.nodes, deliveryNode],
    }),
    "utf8",
  );
  const changedInput: DagVideoRenderInputHashes = {
    ...inputHashes,
    render_configuration_sha256: "e".repeat(64),
  };
  const changed = await store.reconcileEpisodeVideoRenderNode(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    changedInput,
    [],
  );
  expect(changed.nodes.find(({ id }) => id === renderNodeId)).toMatchObject({
    status: "ready",
    inputHashes: changedInput,
    attempts: 0,
  });
  expect(
    changed.nodes.find(({ type }) => type === "delivery.package"),
  ).toMatchObject({ status: "stale", inputHashes: {}, outputs: [] });

  const restarted = await store.markEpisodeVideoRenderRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    changedInput,
    { ...checkpoint, baselineProjectRevision: "f".repeat(64) },
  );
  expect(
    restarted.nodes.find(({ type }) => type === "video.render"),
  ).toMatchObject({ status: "running", attempts: 1 });
});

test("P150 rejects oversized or regressive checkpoints without changing persisted state", async () => {
  const {
    packagePath,
    projectId,
    sourceId,
    episodeId,
    store,
    finalTimelineOutput,
  } = await createFinalTimelineDagFixture();
  const inputHashes = videoRenderInputHashes(finalTimelineOutput.sha256);
  const ready = await store.reconcileEpisodeVideoRenderNode(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    [],
  );
  const oversized = {
    schemaVersion: 1,
    baselineProjectRevision: "a".repeat(64),
    target: "final",
    completedShotIntermediates: Array.from({ length: 4_097 }, (_, index) => ({
      shotId: `shot_${String(index).padStart(4, "0")}`,
      artifactId: `artifact_render_${String(index).padStart(4, "0")}`,
      sha256: index.toString(16).padStart(64, "0"),
    })),
  } as const;
  await expect(
    store.markEpisodeVideoRenderRunning(
      packagePath,
      projectId,
      sourceId,
      episodeId,
      inputHashes,
      oversized as unknown as DagVideoRenderCheckpoint,
    ),
  ).rejects.toMatchObject({ code: "dag_state.invalid" });
  await expect(store.inspect(packagePath, projectId)).resolves.toEqual(ready);

  const checkpoint: DagVideoRenderCheckpoint = {
    schemaVersion: 1,
    baselineProjectRevision: "a".repeat(64),
    target: "final",
    completedShotIntermediates: [
      {
        shotId: "shot_001",
        artifactId: "artifact_render_checkpoint_shot_001",
        sha256: "b".repeat(64),
      },
    ],
  };
  const running = await store.markEpisodeVideoRenderRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    checkpoint,
  );
  await expect(
    store.updateEpisodeVideoRenderCheckpoint(
      packagePath,
      projectId,
      sourceId,
      episodeId,
      inputHashes,
      { ...checkpoint, completedShotIntermediates: [] },
    ),
  ).rejects.toMatchObject({ code: "dag_state.conflict" });
  await expect(store.inspect(packagePath, projectId)).resolves.toEqual(running);
});

test("P100 keeps its semantic cache key when only the P90 rough-mix audit gate changes", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_storyboard_cache";
  const sourceId = "source_storyboard_cache";
  const episodeId = "episode_storyboard_cache";
  const store = new DagStateStore({
    now: (() => {
      let minute = 0;
      return () => `2026-07-29T02:${String(minute++).padStart(2, "0")}:00.000Z`;
    })(),
  });
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(storyboardReadyDag(projectId, sourceId, episodeId)),
    "utf8",
  );
  const inputHashes: DagStoryboardInputHashes = {
    timeline_sha256: "7".repeat(64),
    beat_map_sha256: "8".repeat(64),
    character_designs_sha256: "6".repeat(64),
    primary_aspect_ratio_sha256: "a".repeat(64),
    allowed_source_ratios_sha256: "b".repeat(64),
    agent_profile_sha256: "c".repeat(64),
    output_schema_sha256: "d".repeat(64),
    runtime_execution_fingerprint: "e".repeat(64),
    contract_version: "f".repeat(64),
  };
  const first = await store.markEpisodeStoryboardRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    {
      schemaVersion: 1,
      baselineProjectRevision: "1".repeat(64),
      roughMixSha256: "9".repeat(64),
    },
  );
  const firstCacheKey = first.nodes.find(
    ({ type }) => type === "storyboard.generate",
  )!.cacheKey;
  const failed = await store.markEpisodeStoryboardFailed(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    {
      code: "agent.batch_failed",
      messageKey: "storyboard.failed",
      severity: "error",
      retryable: true,
    },
  );
  expect(
    failed.nodes.find(({ type }) => type === "storyboard.generate"),
  ).toMatchObject({ status: "failed", attempts: 1 });

  await store.reconcileEpisodeBgmAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    {
      analysis: {
        inputHashes: {
          timeline_sha256: "7".repeat(64),
          narration_master_sha256: "5".repeat(64),
          track_set_sha256: "d".repeat(64),
          analysis_version_sha256: "e".repeat(64),
        },
        mixPlanSha256: "f".repeat(64),
        output: {
          name: "beat_map",
          artifactId: `artifact_beat_map_${episodeId}`,
          sha256: "8".repeat(64),
        },
      },
      roughMix: {
        inputHashes: {
          timeline_sha256: "7".repeat(64),
          narration_master_sha256: "5".repeat(64),
          beat_map_sha256: "8".repeat(64),
          mix_plan_sha256: "f".repeat(64),
        },
        output: {
          name: "rough_mix",
          artifactId: `artifact_rough_mix_${episodeId}`,
          sha256: "0".repeat(64),
        },
      },
    },
  );
  const retried = await store.markEpisodeStoryboardRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    {
      schemaVersion: 1,
      baselineProjectRevision: "2".repeat(64),
      roughMixSha256: "0".repeat(64),
    },
  );
  const retriedNode = retried.nodes.find(
    ({ type }) => type === "storyboard.generate",
  )!;

  expect(retriedNode.cacheKey).toBe(firstCacheKey);
  expect(retriedNode.attempts).toBe(1);
  expect(retriedNode.checkpoint).toMatchObject({
    roughMixSha256: "0".repeat(64),
  });
});

test("an explicit Storyboard retry extends its audit budget instead of permanently blocking the user", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_storyboard_user_retry";
  const sourceId = "source_storyboard_user_retry";
  const episodeId = "episode_storyboard_user_retry";
  const store = new DagStateStore({
    now: (() => {
      let second = 0;
      return () => `2026-07-29T02:20:${String(second++).padStart(2, "0")}.000Z`;
    })(),
  });
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(storyboardReadyDag(projectId, sourceId, episodeId)),
    "utf8",
  );
  const inputHashes: DagStoryboardInputHashes = {
    timeline_sha256: "7".repeat(64),
    beat_map_sha256: "8".repeat(64),
    character_designs_sha256: "6".repeat(64),
    primary_aspect_ratio_sha256: "a".repeat(64),
    allowed_source_ratios_sha256: "b".repeat(64),
    agent_profile_sha256: "c".repeat(64),
    output_schema_sha256: "d".repeat(64),
    runtime_execution_fingerprint: "e".repeat(64),
    contract_version: "f".repeat(64),
  };
  const checkpoint = {
    schemaVersion: 1 as const,
    baselineProjectRevision: "1".repeat(64),
    roughMixSha256: "9".repeat(64),
  };
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await store.markEpisodeStoryboardRunning(
      packagePath,
      projectId,
      sourceId,
      episodeId,
      inputHashes,
      checkpoint,
    );
    await store.markEpisodeStoryboardFailed(
      packagePath,
      projectId,
      sourceId,
      episodeId,
      inputHashes,
      {
        code: "storyboard_director.semantic_invalid",
        messageKey: "storyboard.failed",
        severity: "error",
        retryable: true,
      },
    );
  }

  const retried = await store.markEpisodeStoryboardRunning(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    inputHashes,
    checkpoint,
  );
  expect(
    retried.nodes.find(({ type }) => type === "storyboard.generate"),
  ).toMatchObject({ status: "running", attempts: 4, maxAttempts: 10_000 });
});

test("reconciling a completed rough mix atomically unlocks the Storyboard lifecycle", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_storyboard_unlock";
  const sourceId = "source_storyboard_unlock";
  const episodeId = "episode_storyboard_unlock";
  const store = new DagStateStore({
    now: () => "2026-07-29T02:30:00.000Z",
  });
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(storyboardReadyDag(projectId, sourceId, episodeId)),
    "utf8",
  );

  const reconciled = await store.reconcileEpisodeBgmAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    {
      analysis: {
        inputHashes: {
          timeline_sha256: "7".repeat(64),
          narration_master_sha256: "5".repeat(64),
          track_set_sha256: "d".repeat(64),
          analysis_version_sha256: "e".repeat(64),
        },
        mixPlanSha256: "f".repeat(64),
        output: {
          name: "beat_map",
          artifactId: `artifact_beat_map_${episodeId}`,
          sha256: "8".repeat(64),
        },
      },
      roughMix: {
        inputHashes: {
          timeline_sha256: "7".repeat(64),
          narration_master_sha256: "5".repeat(64),
          beat_map_sha256: "8".repeat(64),
          mix_plan_sha256: "f".repeat(64),
        },
        output: {
          name: "rough_mix",
          artifactId: `artifact_rough_mix_${episodeId}`,
          sha256: "9".repeat(64),
        },
      },
    },
  );

  expect(storyboardNodeProjection(reconciled, episodeId)).toEqual([
    { type: "storyboard.generate", status: "ready", inputs: 0, outputs: 0 },
    { type: "storyboard.review", status: "pending", inputs: 0, outputs: 0 },
    { type: "prompts.compile", status: "pending", inputs: 0, outputs: 0 },
  ]);
  await expect(store.inspect(packagePath, projectId)).resolves.toEqual(
    reconciled,
  );
});

test("reconciling an existing rough mix upgrades its implementation-bound cache identity", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_rough_mix_cache_upgrade";
  const sourceId = "source_rough_mix_cache_upgrade";
  const episodeId = "episode_rough_mix_cache_upgrade";
  const store = new DagStateStore({
    now: () => "2026-07-29T02:35:00.000Z",
  });
  const legacy = storyboardReadyDag(projectId, sourceId, episodeId);
  const legacyRoughMix = legacy.nodes.find(
    ({ type }) => type === "bgm.rough_mix",
  )!;
  legacyRoughMix.cacheKey = "legacy-rough-mix-cache";
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(legacy),
    "utf8",
  );

  const reconciled = await store.reconcileEpisodeBgmAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    episodeBgmAuthorityFixture(episodeId, true),
  );
  const upgraded = reconciled.nodes.find(
    ({ type }) => type === "bgm.rough_mix",
  )!;

  expect(upgraded).toMatchObject({
    version: 3,
    status: "succeeded",
    attempts: 1,
    outputs: [{ name: "rough_mix", sha256: "9".repeat(64) }],
  });
  expect(upgraded.cacheKey).toMatch(/^[a-f0-9]{64}$/u);
  expect(upgraded.cacheKey).not.toBe("legacy-rough-mix-cache");
});

test("completing the rough mix promotes a pre-materialized pending Storyboard lifecycle", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_storyboard_pending_mix";
  const sourceId = "source_storyboard_pending_mix";
  const episodeId = "episode_storyboard_pending_mix";
  const store = new DagStateStore({
    now: () => "2026-07-29T02:40:00.000Z",
  });
  const initial = storyboardReadyDag(projectId, sourceId, episodeId);
  initial.nodes = initial.nodes.map(
    (node): DagStateDocument["nodes"][number] => {
      if (node.type !== "bgm.rough_mix") {
        return node;
      }
      const { finishedAt: _finishedAt, ...base } = node;
      return { ...base, status: "ready", outputs: [], attempts: 0 };
    },
  );
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(initial),
    "utf8",
  );
  const pending = await store.reconcileEpisodeStoryboardAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    null,
  );
  expect(storyboardNodeProjection(pending, episodeId)).toEqual([
    { type: "storyboard.generate", status: "pending", inputs: 0, outputs: 0 },
    { type: "storyboard.review", status: "pending", inputs: 0, outputs: 0 },
    { type: "prompts.compile", status: "pending", inputs: 0, outputs: 0 },
  ]);

  const completed = await store.reconcileEpisodeBgmAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    episodeBgmAuthorityFixture(episodeId, true),
  );

  expect(storyboardNodeProjection(completed, episodeId)).toEqual([
    { type: "storyboard.generate", status: "ready", inputs: 0, outputs: 0 },
    { type: "storyboard.review", status: "pending", inputs: 0, outputs: 0 },
    { type: "prompts.compile", status: "pending", inputs: 0, outputs: 0 },
  ]);
});

test.each(["a succeeded rough mix", "succeeded Character Designs"] as const)(
  "BGM reconciliation does not unlock Storyboard without %s",
  async (missing) => {
    const packagePath = await createProjectPackage();
    const projectId = `project_storyboard_blocked_${missing === "a succeeded rough mix" ? "mix" : "characters"}`;
    const sourceId = `source_storyboard_blocked_${missing === "a succeeded rough mix" ? "mix" : "characters"}`;
    const episodeId = `episode_storyboard_blocked_${missing === "a succeeded rough mix" ? "mix" : "characters"}`;
    const store = new DagStateStore({
      now: () => "2026-07-29T02:45:00.000Z",
    });
    const initial = storyboardReadyDag(projectId, sourceId, episodeId);
    initial.nodes = initial.nodes.filter(({ type }) =>
      missing === "a succeeded rough mix"
        ? type !== "bgm.rough_mix"
        : type !== "characters.extract",
    );
    await writeFile(
      join(packagePath, "dag/state.json"),
      canonicalJson(initial),
      "utf8",
    );

    const reconciled = await store.reconcileEpisodeBgmAuthority(
      packagePath,
      projectId,
      sourceId,
      episodeId,
      episodeBgmAuthorityFixture(
        episodeId,
        missing !== "a succeeded rough mix",
      ),
    );

    expect(storyboardNodeProjection(reconciled, episodeId)).toEqual([]);
  },
);

test("completing Character Designs after the rough mix unlocks Storyboard without reopening", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_storyboard_reverse_unlock";
  const sourceId = "source_storyboard_reverse_unlock";
  const episodeId = "episode_storyboard_reverse_unlock";
  const store = new DagStateStore({
    now: () => "2026-07-29T02:50:00.000Z",
  });
  const initial = storyboardReadyDag(projectId, sourceId, episodeId);
  initial.nodes = initial.nodes.map(
    (node): DagStateDocument["nodes"][number] => {
      if (node.type === "script.analyze") {
        return {
          ...node,
          status: "succeeded",
          inputHashes: scriptAnalysisInputHashes("1".repeat(64)),
          outputs: [
            {
              name: "script_analysis",
              artifactId: `artifact_script_analysis_${sourceId}`,
              sha256: "2".repeat(64),
            },
          ],
          attempts: 1,
          finishedAt: "2026-07-29T02:00:00.000Z",
        };
      }
      if (node.type === "characters.extract") {
        const { finishedAt: _finishedAt, ...base } = node;
        return {
          ...base,
          status: "ready",
          inputHashes: {},
          outputs: [],
          attempts: 0,
        };
      }
      return node;
    },
  );
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(initial),
    "utf8",
  );
  const pending = await store.reconcileEpisodeStoryboardAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    null,
  );
  expect(storyboardNodeProjection(pending, episodeId)).toEqual([
    { type: "storyboard.generate", status: "pending", inputs: 0, outputs: 0 },
    { type: "storyboard.review", status: "pending", inputs: 0, outputs: 0 },
    { type: "prompts.compile", status: "pending", inputs: 0, outputs: 0 },
  ]);

  const completed = await store.markCharacterDesignsSucceeded(
    packagePath,
    projectId,
    sourceId,
    characterDesignInputHashes("1".repeat(64), "2".repeat(64)),
    {
      name: "character_designs",
      artifactId: `artifact_character_designs_${sourceId}`,
      sha256: "6".repeat(64),
    },
  );

  expect(storyboardNodeProjection(completed, episodeId)).toEqual([
    { type: "storyboard.generate", status: "ready", inputs: 0, outputs: 0 },
    { type: "storyboard.review", status: "pending", inputs: 0, outputs: 0 },
    { type: "prompts.compile", status: "pending", inputs: 0, outputs: 0 },
  ]);
});

test("reconcile restores active Storyboard and Prompt Manifest authority idempotently", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_storyboard_reconcile";
  const sourceId = "source_storyboard_reconcile";
  const episodeId = "episode_storyboard_reconcile";
  const store = new DagStateStore({
    now: () => "2026-07-29T03:00:00.000Z",
  });
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(storyboardReadyDag(projectId, sourceId, episodeId)),
    "utf8",
  );
  const inputHashes: DagStoryboardInputHashes = {
    timeline_sha256: "7".repeat(64),
    beat_map_sha256: "8".repeat(64),
    character_designs_sha256: "6".repeat(64),
    primary_aspect_ratio_sha256: "a".repeat(64),
    allowed_source_ratios_sha256: "b".repeat(64),
    agent_profile_sha256: "c".repeat(64),
    output_schema_sha256: "d".repeat(64),
    runtime_execution_fingerprint: "e".repeat(64),
    contract_version: "f".repeat(64),
  };
  const promptInputHashes: DagPromptCompilationInputHashes = {
    storyboard_sha256: "2".repeat(64),
    character_designs_sha256: "6".repeat(64),
    image_generation_configuration_sha256: "3".repeat(64),
    agent_profile_sha256: "4".repeat(64),
    output_schema_sha256: "5".repeat(64),
    runtime_execution_fingerprint: "a".repeat(64),
    contract_version: "b".repeat(64),
  };
  const authority = {
    storyboard: {
      inputHashes,
      roughMixSha256: "9".repeat(64),
      approvalStatus: "approved" as const,
      output: {
        name: "storyboard_shots",
        artifactId: `artifact_storyboard_${episodeId}`,
        sha256: "2".repeat(64),
      },
    },
    promptManifest: {
      inputHashes: promptInputHashes,
      output: {
        name: "prompt_manifest",
        artifactId: `artifact_prompt_manifest_${episodeId}`,
        sha256: "d".repeat(64),
      },
    },
  };
  const reconciled = await store.reconcileEpisodeStoryboardAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    authority,
  );
  expect(
    reconciled.nodes
      .filter(({ scope }) => scope.episodeId === episodeId)
      .slice(-3)
      .map(({ type, status }) => ({ type, status })),
  ).toEqual([
    { type: "storyboard.generate", status: "succeeded" },
    { type: "storyboard.review", status: "succeeded" },
    { type: "prompts.compile", status: "succeeded" },
  ]);
  const imageInput = imageGenerationInputHashes("7");
  await store.reconcileEpisodeImageGenerationNodes(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    authority.promptManifest.output.sha256,
    [{ shotId: "shot_001", inputHashes: imageInput, outputs: [] }],
  );
  const runningWithPaidCheckpoint =
    await store.markEpisodeImageGenerationRunning(
      packagePath,
      projectId,
      sourceId,
      episodeId,
      "shot_001",
      imageInput,
      {
        schemaVersion: 1,
        baselineProjectRevision: "1".repeat(64),
        promptManifestRevision: 1,
        promptManifestSha256: authority.promptManifest.output.sha256,
        shotId: "shot_001",
        generationInputSha256: imageInput.generation_input_sha256,
        browser: {
          adapterVersion: "jimeng-browser/v1",
          phase: "submitted",
          shotId: "shot_001",
          generationInputSha256: imageInput.generation_input_sha256,
          submissionId: "submission_paid_reopen",
        },
      },
    );
  const statePath = join(packagePath, "dag/state.json");
  const bytesBeforeRepeat = await readFile(statePath);

  await expect(
    store.reconcileEpisodeStoryboardAuthority(
      packagePath,
      projectId,
      sourceId,
      episodeId,
      authority,
    ),
  ).resolves.toEqual(runningWithPaidCheckpoint);
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeRepeat);

  const changed = await store.reconcileEpisodeStoryboardAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    {
      ...authority,
      promptManifest: {
        inputHashes: {
          ...authority.promptManifest.inputHashes,
          image_generation_configuration_sha256: "7".repeat(64),
        },
        output: {
          ...authority.promptManifest.output,
          sha256: "e".repeat(64),
        },
      },
    },
  );
  expect(
    changed.nodes.find(
      ({ type, scope }) =>
        type === "images.generate" && scope.shotId === "shot_001",
    ),
  ).toMatchObject({ status: "stale", attempts: 1, outputs: [] });
  const retiredLedger = JSON.parse(
    await readFile(
      join(packagePath, "dag/retired-image-submissions.json"),
      "utf8",
    ),
  ) as {
    schemaVersion: number;
    entries: Array<{
      reason: string;
      inputHashes: Record<string, string>;
      checkpoint: DagImageGenerationCheckpoint;
    }>;
  };
  expect(retiredLedger).toMatchObject({
    schemaVersion: 1,
    entries: [
      {
        reason: "checkpoint_replaced",
        inputHashes: imageInput,
        checkpoint: {
          browser: {
            phase: "submitted",
            submissionId: "submission_paid_reopen",
          },
        },
      },
    ],
  });
  expect(changed).not.toHaveProperty("retiredImageGenerationCheckpoints");
});

test("missing Storyboard authority leaves a legacy Source-only DAG unchanged", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_legacy_source_only";
  const sourceId = "source_legacy_source_only";
  const episodeId = "episode_legacy_source_only";
  const store = new DagStateStore({
    now: () => "2026-07-29T03:30:00.000Z",
  });
  await store.create(packagePath, projectId);
  const sourceOnly = await store.registerSource(
    packagePath,
    projectId,
    sourceId,
    "1".repeat(64),
  );
  const statePath = join(packagePath, "dag/state.json");
  const bytesBeforeReconcile = await readFile(statePath);

  await expect(
    store.reconcileEpisodeStoryboardAuthority(
      packagePath,
      projectId,
      sourceId,
      episodeId,
      null,
    ),
  ).resolves.toEqual(sourceOnly);
  await expect(readFile(statePath)).resolves.toEqual(bytesBeforeReconcile);
});

test("missing reopen authority resets P100 while explicit upstream invalidation stales P100/P105/P110", async () => {
  const packagePath = await createProjectPackage();
  const projectId = "project_storyboard_authority_loss";
  const sourceId = "source_storyboard_authority_loss";
  const episodeId = "episode_storyboard_authority_loss";
  const store = new DagStateStore({
    now: () => "2026-07-29T04:00:00.000Z",
  });
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(storyboardReadyDag(projectId, sourceId, episodeId)),
    "utf8",
  );
  const authority = storyboardAuthority(episodeId);
  await store.reconcileEpisodeStoryboardAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    authority,
  );

  const unavailable = await store.reconcileEpisodeStoryboardAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    null,
  );
  expect(storyboardNodeProjection(unavailable, episodeId)).toEqual([
    { type: "storyboard.generate", status: "ready", inputs: 0, outputs: 0 },
    { type: "storyboard.review", status: "pending", inputs: 0, outputs: 0 },
    { type: "prompts.compile", status: "pending", inputs: 0, outputs: 0 },
  ]);

  await store.reconcileEpisodeStoryboardAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    authority,
  );
  const invalidated = await store.invalidateEpisodeStoryboards(
    packagePath,
    projectId,
    [episodeId],
  );
  expect(storyboardNodeProjection(invalidated, episodeId)).toEqual([
    { type: "storyboard.generate", status: "stale", inputs: 0, outputs: 0 },
    { type: "storyboard.review", status: "stale", inputs: 0, outputs: 0 },
    { type: "prompts.compile", status: "stale", inputs: 0, outputs: 0 },
  ]);
});

async function createProjectPackage(): Promise<string> {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-dag-state-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "DAG State.staticcomic");
  await mkdir(join(packagePath, "dag"), { recursive: true });
  return packagePath;
}

function canonicalJson(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

function scriptAnalysisInputHashes(sourceHash: string): Record<string, string> {
  return {
    source_sha256: sourceHash,
    agent_profile_sha256: "1".repeat(64),
    output_schema_sha256: "2".repeat(64),
    runtime_execution_fingerprint: "3".repeat(64),
    contract_version: "4".repeat(64),
  };
}

function characterDesignInputHashes(
  sourceHash: string,
  analysisHash: string,
): DagCharacterDesignInputHashes {
  return {
    source_sha256: sourceHash,
    analysis_sha256: analysisHash,
    agent_profile_sha256: "5".repeat(64),
    output_schema_sha256: "6".repeat(64),
    runtime_execution_fingerprint: "7".repeat(64),
    contract_version: "8".repeat(64),
  };
}

function imageGenerationInputHashes(
  seed: string,
): DagImageGenerationInputHashes {
  return {
    generation_input_sha256: seed.repeat(64),
    prompt_item_sha256: "3".repeat(64),
    reference_assets_sha256: "4".repeat(64),
    image_generation_configuration_sha256: "5".repeat(64),
    browser_adapter_sha256: "6".repeat(64),
    candidate_contract_sha256: "7".repeat(64),
  };
}

function videoRenderInputHashes(
  finalTimelineSha256: string,
): DagVideoRenderInputHashes {
  return {
    final_timeline_sha256: finalTimelineSha256,
    render_configuration_sha256: "8".repeat(64),
    render_adapter_sha256: "9".repeat(64),
  };
}

async function createImageSelectedDagFixture() {
  const packagePath = await createProjectPackage();
  const projectId = "project_final_timeline_dag";
  const sourceId = "source_final_timeline_dag";
  const episodeId = "episode_final_timeline_dag";
  const store = new DagStateStore({
    now: (() => {
      let minute = 0;
      return () => `2026-07-29T11:${String(minute++).padStart(2, "0")}:00.000Z`;
    })(),
  });
  await writeFile(
    join(packagePath, "dag/state.json"),
    canonicalJson(storyboardReadyDag(projectId, sourceId, episodeId)),
    "utf8",
  );
  await store.reconcileEpisodeStoryboardAuthority(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    storyboardAuthority(episodeId),
  );

  const firstGeneration = imageGenerationInputHashes("1");
  const secondGeneration = imageGenerationInputHashes("2");
  const firstCandidate = {
    name: "candidate_image",
    artifactId: "artifact_final_timeline_shot_001_candidate_01",
    sha256: "3".repeat(64),
  } as const;
  const secondCandidate = {
    name: "candidate_image",
    artifactId: "artifact_final_timeline_shot_002_candidate_01",
    sha256: "4".repeat(64),
  } as const;
  await store.reconcileEpisodeImageGenerationNodes(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    "d".repeat(64),
    [
      {
        shotId: "shot_001",
        inputHashes: firstGeneration,
        outputs: [firstCandidate],
      },
      {
        shotId: "shot_002",
        inputHashes: secondGeneration,
        outputs: [secondCandidate],
      },
    ],
  );
  const selected = await store.reconcileEpisodeImageSelectionNodes(
    packagePath,
    projectId,
    sourceId,
    episodeId,
    [
      {
        shotId: "shot_001",
        inputHashes: {
          generation_input_sha256: firstGeneration.generation_input_sha256,
          candidate_set_sha256: "5".repeat(64),
          selection_policy_sha256: "6".repeat(64),
        },
        output: {
          name: "image_selection",
          artifactId: firstCandidate.artifactId,
          sha256: firstCandidate.sha256,
        },
      },
      {
        shotId: "shot_002",
        inputHashes: {
          generation_input_sha256: secondGeneration.generation_input_sha256,
          candidate_set_sha256: "7".repeat(64),
          selection_policy_sha256: "6".repeat(64),
        },
        output: {
          name: "image_selection",
          artifactId: secondCandidate.artifactId,
          sha256: secondCandidate.sha256,
        },
      },
    ],
  );

  return {
    packagePath,
    projectId,
    sourceId,
    episodeId,
    store,
    selectionNodeIds: selected.nodes
      .filter(({ type }) => type === "images.select_default")
      .map(({ id }) => id)
      .sort(),
  };
}

async function createFinalTimelineDagFixture() {
  const fixture = await createImageSelectedDagFixture();
  const finalTimelineOutput = {
    name: "final_timeline",
    artifactId: `artifact_final_timeline_${fixture.episodeId}`,
    sha256: "6".repeat(64),
  } as const;
  await fixture.store.reconcileEpisodeFinalTimelineNode(
    fixture.packagePath,
    fixture.projectId,
    fixture.sourceId,
    fixture.episodeId,
    {
      base_timeline_sha256: "7".repeat(64),
      srt_sha256: "c".repeat(64),
      rough_mix_sha256: "9".repeat(64),
      storyboard_sha256: "2".repeat(64),
      candidate_manifest_sha256: "3".repeat(64),
      selection_manifest_sha256: "4".repeat(64),
      final_timeline_contract_sha256: "5".repeat(64),
    },
    finalTimelineOutput,
  );
  return { ...fixture, finalTimelineOutput };
}

function storyboardReadyDag(
  projectId: string,
  sourceId: string,
  episodeId: string,
): DagStateDocument {
  const finishedAt = "2026-07-29T00:00:00.000Z";
  return {
    schemaVersion: 1,
    graphVersion: "static-comic-production-v1",
    projectId,
    revision: 1,
    updatedAt: finishedAt,
    pendingInteractions: [],
    nodes: [
      {
        id: `node_script_analyze_${sourceId}`,
        type: "script.analyze",
        version: 1,
        scope: { projectId, sourceId },
        dependencies: [],
        status: "ready",
        executor: "agent",
        resourceClass: "agent",
        inputHashes: { source_sha256: "1".repeat(64) },
        outputs: [],
        attempts: 0,
        maxAttempts: 10_000,
      },
      {
        id: `node_characters_extract_${sourceId}`,
        type: "characters.extract",
        version: 1,
        scope: { projectId, sourceId },
        dependencies: [`node_script_analyze_${sourceId}`],
        status: "succeeded",
        executor: "agent",
        resourceClass: "agent",
        inputHashes: characterDesignInputHashes("1".repeat(64), "2".repeat(64)),
        outputs: [
          {
            name: "character_designs",
            artifactId: `artifact_character_designs_${sourceId}`,
            sha256: "6".repeat(64),
          },
        ],
        attempts: 1,
        maxAttempts: 3,
        finishedAt,
      },
      {
        id: `node_narration_synthesize_${sourceId}`,
        type: "narration.synthesize",
        version: 1,
        scope: { projectId, sourceId },
        dependencies: [`node_script_analyze_${sourceId}`],
        status: "ready",
        executor: "external",
        resourceClass: "tts",
        inputHashes: {},
        outputs: [],
        attempts: 0,
        maxAttempts: 3,
      },
      {
        id: `node_narration_lock_${sourceId}`,
        type: "narration.lock",
        version: 1,
        scope: { projectId, sourceId },
        dependencies: [`node_narration_synthesize_${sourceId}`],
        status: "ready",
        executor: "human",
        resourceClass: "human",
        inputHashes: {},
        outputs: [],
        attempts: 0,
        maxAttempts: 1,
      },
      {
        id: `node_narration_align_${sourceId}`,
        type: "narration.align",
        version: 1,
        scope: { projectId, sourceId },
        dependencies: [`node_narration_lock_${sourceId}`],
        status: "ready",
        executor: "local",
        resourceClass: "audio",
        inputHashes: {},
        outputs: [],
        attempts: 0,
        maxAttempts: 3,
      },
      {
        id: `node_episodes_finalize_${sourceId}`,
        type: "episodes.finalize",
        version: 1,
        scope: { projectId, sourceId },
        dependencies: [
          `node_script_analyze_${sourceId}`,
          `node_narration_align_${sourceId}`,
        ],
        status: "ready",
        executor: "local",
        resourceClass: "project_writer",
        inputHashes: {},
        outputs: [],
        attempts: 0,
        maxAttempts: 3,
      },
      {
        id: `node_timeline_compile_base_${episodeId}`,
        type: "timeline.compile_base",
        version: 1,
        scope: { projectId, sourceId, episodeId },
        dependencies: [`node_episodes_finalize_${sourceId}`],
        status: "succeeded",
        executor: "local",
        resourceClass: "project_writer",
        inputHashes: {
          episode_sha256: "3".repeat(64),
          narration_alignment_sha256: "4".repeat(64),
          narration_master_sha256: "5".repeat(64),
          primary_aspect_ratio_sha256: "a".repeat(64),
          timeline_contract_sha256: "b".repeat(64),
        },
        outputs: [
          {
            name: "base_timeline",
            artifactId: `artifact_timeline_${episodeId}`,
            sha256: "7".repeat(64),
          },
          {
            name: "srt",
            artifactId: `artifact_srt_${episodeId}`,
            sha256: "c".repeat(64),
          },
        ],
        attempts: 1,
        maxAttempts: 3,
        finishedAt,
      },
      {
        id: `node_bgm_select_and_analyze_${episodeId}`,
        type: "bgm.select_and_analyze",
        version: 1,
        scope: { projectId, sourceId, episodeId },
        dependencies: [`node_timeline_compile_base_${episodeId}`],
        status: "succeeded",
        executor: "local",
        resourceClass: "audio",
        inputHashes: {
          timeline_sha256: "7".repeat(64),
          narration_master_sha256: "5".repeat(64),
          track_set_sha256: "d".repeat(64),
          analysis_version_sha256: "e".repeat(64),
        },
        outputs: [
          {
            name: "beat_map",
            artifactId: `artifact_beat_map_${episodeId}`,
            sha256: "8".repeat(64),
          },
        ],
        attempts: 1,
        maxAttempts: 3,
        finishedAt,
      },
      {
        id: `node_bgm_rough_mix_${episodeId}`,
        type: "bgm.rough_mix",
        version: 1,
        scope: { projectId, sourceId, episodeId },
        dependencies: [`node_bgm_select_and_analyze_${episodeId}`],
        status: "succeeded",
        executor: "local",
        resourceClass: "audio",
        inputHashes: {
          timeline_sha256: "7".repeat(64),
          narration_master_sha256: "5".repeat(64),
          beat_map_sha256: "8".repeat(64),
          mix_plan_sha256: "f".repeat(64),
        },
        outputs: [
          {
            name: "rough_mix",
            artifactId: `artifact_rough_mix_${episodeId}`,
            sha256: "9".repeat(64),
          },
        ],
        attempts: 1,
        maxAttempts: 3,
        finishedAt,
      },
    ],
  };
}

function storyboardAuthority(episodeId: string): DagEpisodeStoryboardAuthority {
  return {
    storyboard: {
      inputHashes: {
        timeline_sha256: "7".repeat(64),
        beat_map_sha256: "8".repeat(64),
        character_designs_sha256: "6".repeat(64),
        primary_aspect_ratio_sha256: "a".repeat(64),
        allowed_source_ratios_sha256: "b".repeat(64),
        agent_profile_sha256: "c".repeat(64),
        output_schema_sha256: "d".repeat(64),
        runtime_execution_fingerprint: "e".repeat(64),
        contract_version: "f".repeat(64),
      },
      roughMixSha256: "9".repeat(64),
      approvalStatus: "approved",
      output: {
        name: "storyboard_shots",
        artifactId: `artifact_storyboard_${episodeId}`,
        sha256: "2".repeat(64),
      },
    },
    promptManifest: {
      inputHashes: {
        storyboard_sha256: "2".repeat(64),
        character_designs_sha256: "6".repeat(64),
        image_generation_configuration_sha256: "3".repeat(64),
        agent_profile_sha256: "4".repeat(64),
        output_schema_sha256: "5".repeat(64),
        runtime_execution_fingerprint: "a".repeat(64),
        contract_version: "b".repeat(64),
      },
      output: {
        name: "prompt_manifest",
        artifactId: `artifact_prompt_manifest_${episodeId}`,
        sha256: "d".repeat(64),
      },
    },
  };
}

function episodeBgmAuthorityFixture(
  episodeId: string,
  hasRoughMix: boolean,
): DagEpisodeBgmAuthority {
  return {
    analysis: {
      inputHashes: {
        timeline_sha256: "7".repeat(64),
        narration_master_sha256: "5".repeat(64),
        track_set_sha256: "d".repeat(64),
        analysis_version_sha256: "e".repeat(64),
      },
      mixPlanSha256: "f".repeat(64),
      output: {
        name: "beat_map",
        artifactId: `artifact_beat_map_${episodeId}`,
        sha256: "8".repeat(64),
      },
    },
    roughMix: hasRoughMix
      ? {
          inputHashes: {
            timeline_sha256: "7".repeat(64),
            narration_master_sha256: "5".repeat(64),
            beat_map_sha256: "8".repeat(64),
            mix_plan_sha256: "f".repeat(64),
          },
          output: {
            name: "rough_mix",
            artifactId: `artifact_rough_mix_${episodeId}`,
            sha256: "9".repeat(64),
          },
        }
      : null,
  };
}

function storyboardNodeProjection(
  document: DagStateDocument,
  episodeId: string,
) {
  return document.nodes
    .filter(
      ({ scope, type }) =>
        scope.episodeId === episodeId &&
        [
          "storyboard.generate",
          "storyboard.review",
          "prompts.compile",
        ].includes(type),
    )
    .map(({ type, status, inputHashes, outputs }) => ({
      type,
      status,
      inputs: Object.keys(inputHashes).length,
      outputs: outputs.length,
    }));
}

async function createLockedNarrationDag(): Promise<{
  packagePath: string;
  projectId: string;
  sourceId: string;
  sourceHash: string;
  analysisHash: string;
  store: DagStateStore;
  locked: DagStateDocument;
}> {
  const packagePath = await createProjectPackage();
  const projectId = "project_dag_fixture";
  const sourceId = "source_dag_fixture";
  const sourceHash = "a".repeat(64);
  const analysisHash = "b".repeat(64);
  let tick = 0;
  const store = new DagStateStore({
    now: () => new Date(Date.UTC(2026, 6, 28, 2, tick++, 0)).toISOString(),
  });
  await store.create(packagePath, projectId);
  await store.registerSource(packagePath, projectId, sourceId, sourceHash);
  await store.markScriptAnalysisSucceeded(
    packagePath,
    projectId,
    sourceId,
    scriptAnalysisInputHashes(sourceHash),
    {
      name: "script_analysis",
      artifactId: "artifact_script_analysis_fixture",
      sha256: analysisHash,
    },
  );
  const narrationInputHashes = {
    source_sha256: sourceHash,
    analysis_sha256: analysisHash,
    narration_text_sha256: "c".repeat(64),
    narration_configuration_sha256: "d".repeat(64),
  };
  await store.markNarrationRunning(
    packagePath,
    projectId,
    sourceId,
    narrationInputHashes,
    narrationCheckpoint({ phase: "submitting" }),
  );
  const downloaded = narrationCheckpoint({
    phase: "downloaded",
    providerTaskId: "95157322514444",
    providerFileId: "95157322514496",
    draft: {
      durationFrames: 9_000,
      audio: {
        path: "sources/narration/narration_generation_fixture.audio.mp3",
        sha256: "e".repeat(64),
      },
      timestamps: {
        path: "sources/narration/narration_generation_fixture.timestamps.json",
        sha256: "f".repeat(64),
      },
    },
  });
  await store.markNarrationSucceeded(
    packagePath,
    projectId,
    sourceId,
    narrationInputHashes,
    downloaded,
    [
      {
        name: "narration_audio",
        artifactId: "artifact_narration_audio_fixture",
        sha256: "e".repeat(64),
      },
      {
        name: "provider_timestamps",
        artifactId: "artifact_narration_timestamps_fixture",
        sha256: "f".repeat(64),
      },
    ],
  );
  const locked = await store.markNarrationLocked(
    packagePath,
    projectId,
    sourceId,
    {
      name: "narration_master",
      artifactId: "artifact_narration_master_fixture",
      sha256: "9".repeat(64),
    },
  );
  return {
    packagePath,
    projectId,
    sourceId,
    sourceHash,
    analysisHash,
    store,
    locked,
  };
}

function narrationCheckpoint(
  overrides: Partial<NarrationGenerationCheckpoint>,
): NarrationGenerationCheckpoint {
  return {
    schemaVersion: 1,
    generationId: "narration_generation_fixture",
    phase: "submitting",
    sourceSha256: "a".repeat(64),
    analysisSha256: "b".repeat(64),
    spokenTextSha256: "c".repeat(64),
    configurationSha256: "d".repeat(64),
    settings: {
      provider: "minimax",
      model: "speech-2.8-hd",
      voice: { id: "audiobook_male_1", gender: "male" },
      preferredCharactersPerMinute: 320,
      charactersPerMinute: 300,
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
      audio: {
        format: "mp3",
        mediaType: "audio/mpeg",
        sampleRateHz: 32_000,
        bitrateBitsPerSecond: 128_000,
        channels: 1,
      },
    },
    ...overrides,
  };
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, child]) => [key, sortKeys(child)]),
    );
  }
  return value;
}

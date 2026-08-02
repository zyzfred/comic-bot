import {
  appendFile,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { AgentRunStore } from "../../src/project-store/agent-run-store";
import {
  serializeAgentRunDocument,
  serializeAgentRunEvent,
  type AgentRunDocument,
} from "../../src/shared/agent-run-contract";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("begin creates one canonical running Agent Run and started event", async () => {
  const packagePath = await createProjectPackage();
  const document = runningAgentRun("agent_run_begin");
  const store = new AgentRunStore();

  await expect(
    store.begin(packagePath, document.projectId, document),
  ).resolves.toEqual(document);

  await expect(
    readFile(join(packagePath, "agents/runs/agent_run_begin.json"), "utf8"),
  ).resolves.toBe(serializeAgentRunDocument(document));
  const serializedEvents = await readFile(
    join(packagePath, "agents/runs/agent_run_begin.events.jsonl"),
    "utf8",
  );
  expect(
    serializedEvents
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown),
  ).toEqual([
    {
      occurredAt: document.startedAt,
      runId: document.id,
      schemaVersion: 2,
      sequence: 1,
      type: "started",
    },
  ]);
});

test("begin accepts a 160-character Agent Run ID and rejects 161 characters", async () => {
  const packagePath = await createProjectPackage();
  const store = new AgentRunStore();
  const maximumRun = runningAgentRun(`agent_run_${"a".repeat(150)}`);

  await expect(
    store.begin(packagePath, maximumRun.projectId, maximumRun),
  ).resolves.toEqual(maximumRun);

  const oversizedRun = runningAgentRun(`agent_run_${"b".repeat(151)}`);
  await expect(
    store.begin(packagePath, oversizedRun.projectId, oversizedRun),
  ).rejects.toMatchObject({ code: "agent_run.invalid" });
});

test("finish persists a succeeded recovery event and terminal document", async () => {
  const packagePath = await createProjectPackage();
  const running = runningAgentRun("agent_run_succeeded");
  const store = new AgentRunStore();
  await store.begin(packagePath, running.projectId, running);
  const output = {
    relativePath: `sources/analysis/source_agent_run_store.${"2".repeat(64)}.analysis.json`,
    sha256: "2".repeat(64),
    schemaId: "script-analysis/v2",
    valid: true as const,
  };

  const finished = await store.finish(
    packagePath,
    running.projectId,
    running.id,
    {
      status: "succeeded",
      finishedAt: "2026-07-28T00:01:00.000Z",
      output,
      usage: { inputTokens: 100, outputTokens: 25 },
    },
  );

  expect(finished).toEqual({
    ...running,
    status: "succeeded",
    finishedAt: "2026-07-28T00:01:00.000Z",
    output,
    usage: { inputTokens: 100, outputTokens: 25 },
  });
  const serializedEvents = await readFile(
    join(packagePath, "agents/runs/agent_run_succeeded.events.jsonl"),
    "utf8",
  );
  expect(
    serializedEvents
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown),
  ).toEqual([
    {
      occurredAt: running.startedAt,
      runId: running.id,
      schemaVersion: 2,
      sequence: 1,
      type: "started",
    },
    {
      occurredAt: "2026-07-28T00:01:00.000Z",
      output,
      runId: running.id,
      schemaVersion: 2,
      sequence: 2,
      type: "succeeded",
      usage: { inputTokens: 100, outputTokens: 25 },
    },
  ]);
  await expect(
    readFile(join(packagePath, "agents/runs/agent_run_succeeded.json"), "utf8"),
  ).resolves.toBe(serializeAgentRunDocument(finished));
});

test("read returns the exact validated Agent Run instead of a retry-lineage candidate", async () => {
  const packagePath = await createProjectPackage();
  const store = new AgentRunStore();
  const first = runningAgentRun("agent_run_exact_first");
  await store.begin(packagePath, first.projectId, first);
  const succeeded = await store.finish(packagePath, first.projectId, first.id, {
    status: "succeeded",
    finishedAt: "2026-07-28T00:01:00.000Z",
    output: {
      relativePath: `sources/analysis/source_agent_run_store.${"2".repeat(64)}.analysis.json`,
      sha256: "2".repeat(64),
      schemaId: "script-analysis/v2",
      valid: true,
    },
  });
  const second = {
    ...runningAgentRun("agent_run_exact_later_failure"),
    attempt: 2,
    retryOfRunId: first.id,
    startedAt: "2026-07-28T00:02:00.000Z",
  };
  await store.begin(packagePath, second.projectId, second);
  await store.finish(packagePath, second.projectId, second.id, {
    status: "failed",
    finishedAt: "2026-07-28T00:03:00.000Z",
    problem: {
      code: "agent.run_failed",
      messageKey: "script.analysis.failed",
      retryable: true,
    },
  });

  await expect(
    store.read(packagePath, first.projectId, first.id),
  ).resolves.toEqual(succeeded);
  await expect(
    store.read(packagePath, first.projectId, "agent_run_missing"),
  ).resolves.toBeNull();
});

test("recovery rebuilds a succeeded document from its durable terminal event", async () => {
  const packagePath = await createProjectPackage();
  const running = runningAgentRun("agent_run_rebuild_succeeded");
  const store = new AgentRunStore();
  await store.begin(packagePath, running.projectId, running);
  const eventsPath = join(packagePath, running.eventsPath);
  const terminalEvent = {
    schemaVersion: 2,
    runId: running.id,
    sequence: 2,
    type: "succeeded",
    occurredAt: "2026-07-28T00:02:00.000Z",
    output: {
      relativePath: `sources/analysis/source_agent_run_store.${"3".repeat(64)}.analysis.json`,
      sha256: "3".repeat(64),
      schemaId: "script-analysis/v2",
      valid: true,
    },
    usage: { inputTokens: 80, cachedInputTokens: 20, outputTokens: 15 },
  } as const;
  await appendFile(eventsPath, serializeAgentRunEvent(terminalEvent), "utf8");
  const eventsBeforeRecovery = await readFile(eventsPath, "utf8");

  const recovered = await store.recoverInterrupted(
    packagePath,
    running.projectId,
  );

  expect(recovered).toEqual([
    {
      ...running,
      status: "succeeded",
      finishedAt: terminalEvent.occurredAt,
      output: terminalEvent.output,
      usage: terminalEvent.usage,
    },
  ]);
  await expect(readFile(eventsPath, "utf8")).resolves.toBe(
    eventsBeforeRecovery,
  );
  await expect(
    readFile(
      join(packagePath, "agents/runs/agent_run_rebuild_succeeded.json"),
      "utf8",
    ),
  ).resolves.toBe(serializeAgentRunDocument(recovered[0]));
});

test.each([
  {
    label: "failed",
    event: {
      type: "failed" as const,
      problem: {
        code: "agent.provider_failed",
        messageKey: "script.analysis.failed",
        retryable: true,
      },
      usage: { inputTokens: 55, outputTokens: 8 },
    },
    expected: {
      status: "failed",
      problem: {
        code: "agent.provider_failed",
        messageKey: "script.analysis.failed",
        retryable: true,
      },
      usage: { inputTokens: 55, outputTokens: 8 },
    },
  },
  {
    label: "cancelled",
    event: {
      type: "cancelled" as const,
      problem: {
        code: "agent.user_cancelled",
        messageKey: "script.analysis.cancelled",
        retryable: true,
      },
    },
    expected: {
      status: "cancelled",
      problem: {
        code: "agent.user_cancelled",
        messageKey: "script.analysis.cancelled",
        retryable: true,
      },
    },
  },
  {
    label: "interrupted",
    event: {
      type: "interrupted" as const,
      problem: {
        code: "agent.run_interrupted",
        messageKey: "script.analysis.interrupted",
        retryable: true,
      },
      usage: { inputTokens: 34, outputTokens: 5 },
    },
    expected: {
      status: "cancelled",
      problem: {
        code: "agent.run_interrupted",
        messageKey: "script.analysis.interrupted",
        retryable: true,
      },
      usage: { inputTokens: 34, outputTokens: 5 },
    },
  },
])(
  "recovery rebuilds a $label document and preserves terminal metadata",
  async ({ label, event, expected }) => {
    const packagePath = await createProjectPackage();
    const running = runningAgentRun(`agent_run_rebuild_${label}`);
    const store = new AgentRunStore();
    await store.begin(packagePath, running.projectId, running);
    const terminalEvent = {
      schemaVersion: 2 as const,
      runId: running.id,
      sequence: 2,
      occurredAt: "2026-07-28T00:02:00.000Z",
      ...event,
    };
    const eventsPath = join(packagePath, running.eventsPath);
    await appendFile(eventsPath, serializeAgentRunEvent(terminalEvent), "utf8");
    const eventsBeforeRecovery = await readFile(eventsPath, "utf8");

    const recovered = await store.recoverInterrupted(
      packagePath,
      running.projectId,
    );

    expect(recovered).toEqual([
      {
        ...running,
        ...expected,
        finishedAt: terminalEvent.occurredAt,
      },
    ]);
    await expect(readFile(eventsPath, "utf8")).resolves.toBe(
      eventsBeforeRecovery,
    );
  },
);

test("recovery appends one interruption and cancels an unfinished Agent Run", async () => {
  const packagePath = await createProjectPackage();
  const running = runningAgentRun("agent_run_interrupted");
  const store = new AgentRunStore({
    now: () => "2026-07-28T00:03:00.000Z",
  });
  await store.begin(packagePath, running.projectId, running);

  const firstRecovery = await store.recoverInterrupted(
    packagePath,
    running.projectId,
  );
  const expected = {
    ...running,
    status: "cancelled" as const,
    finishedAt: "2026-07-28T00:03:00.000Z",
    problem: {
      code: "agent.run_interrupted",
      messageKey: "script.analysis.interrupted",
      retryable: true,
    },
  };
  expect(firstRecovery).toEqual([expected]);
  const eventsPath = join(packagePath, running.eventsPath);
  const eventsAfterFirstRecovery = await readFile(eventsPath, "utf8");
  expect(
    eventsAfterFirstRecovery
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown),
  ).toEqual([
    {
      occurredAt: running.startedAt,
      runId: running.id,
      schemaVersion: 2,
      sequence: 1,
      type: "started",
    },
    {
      occurredAt: "2026-07-28T00:03:00.000Z",
      problem: expected.problem,
      runId: running.id,
      schemaVersion: 2,
      sequence: 2,
      type: "interrupted",
    },
  ]);

  await expect(
    store.recoverInterrupted(packagePath, running.projectId),
  ).resolves.toEqual([]);
  await expect(readFile(eventsPath, "utf8")).resolves.toBe(
    eventsAfterFirstRecovery,
  );
});

test("one recovery scan returns the complete Script and Character run snapshot", async () => {
  const packagePath = await createProjectPackage();
  const scriptRun = runningAgentRun("agent_run_snapshot_script");
  const characterRun: AgentRunDocument = {
    ...runningAgentRun("agent_run_snapshot_character"),
    sourceId: "source_agent_run_store_character",
    profileId: "agent_profile_character_designer",
    role: "character_designer",
  };
  let runScans = 0;
  const store = new AgentRunStore({
    now: () => "2026-07-28T00:03:00.000Z",
    onOperation: (operation, count) => {
      if (operation === "runs.scan") {
        runScans += count;
      }
    },
  });
  await store.begin(packagePath, scriptRun.projectId, scriptRun);
  await store.begin(packagePath, characterRun.projectId, characterRun);

  const snapshot = await store.recoverInterruptedWithSnapshot(
    packagePath,
    scriptRun.projectId,
  );

  expect(runScans).toBe(1);
  expect(snapshot.runs.map(({ id }) => id).sort()).toEqual(
    [scriptRun.id, characterRun.id].sort(),
  );
  expect(snapshot.recoveredRuns).toHaveLength(2);
  expect(snapshot.runs.every(({ status }) => status === "cancelled")).toBe(
    true,
  );
});

test("recovery maps an interrupted Character Designer run to Character Designs copy", async () => {
  const packagePath = await createProjectPackage();
  const base = runningAgentRun("agent_run_character_interrupted");
  const running: AgentRunDocument = {
    ...base,
    profileId: "agent_profile_character_designer",
    role: "character_designer",
  };
  const store = new AgentRunStore({
    now: () => "2026-07-28T00:03:00.000Z",
  });
  await store.begin(packagePath, running.projectId, running);

  await expect(
    store.recoverInterrupted(packagePath, running.projectId),
  ).resolves.toMatchObject([
    {
      id: running.id,
      status: "cancelled",
      problem: {
        code: "agent.run_interrupted",
        messageKey: "character_designs.failed",
        retryable: true,
      },
    },
  ]);
});

test("recovery discards one torn terminal event tail before recording interruption", async () => {
  const packagePath = await createProjectPackage();
  const running = runningAgentRun("agent_run_torn_terminal_event");
  const store = new AgentRunStore({
    now: () => "2026-07-28T00:04:00.000Z",
  });
  await store.begin(packagePath, running.projectId, running);
  const eventsPath = join(packagePath, running.eventsPath);
  await appendFile(eventsPath, Buffer.from([0x7b, 0x22, 0xe4, 0xb8]));

  await expect(
    store.recoverInterrupted(packagePath, running.projectId),
  ).resolves.toEqual([
    expect.objectContaining({
      id: running.id,
      status: "cancelled",
      finishedAt: "2026-07-28T00:04:00.000Z",
      problem: {
        code: "agent.run_interrupted",
        messageKey: "script.analysis.interrupted",
        retryable: true,
      },
    }),
  ]);
  expect(
    (await readFile(eventsPath, "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as { sequence: number; type: string }),
  ).toEqual([
    expect.objectContaining({ sequence: 1, type: "started" }),
    expect.objectContaining({ sequence: 2, type: "interrupted" }),
  ]);
});

test("recovery never finishes an Agent Run before its recorded start", async () => {
  const packagePath = await createProjectPackage();
  const running = runningAgentRun("agent_run_clock_rollback");
  const store = new AgentRunStore({
    now: () => "2026-07-27T23:59:00.000Z",
  });
  await store.begin(packagePath, running.projectId, running);

  await expect(
    store.recoverInterrupted(packagePath, running.projectId),
  ).resolves.toEqual([
    expect.objectContaining({
      id: running.id,
      status: "cancelled",
      finishedAt: running.startedAt,
    }),
  ]);
});

test("recovery removes a fully validated orphan started event left by begin", async () => {
  const packagePath = await createProjectPackage();
  const runId = "agent_run_orphan_started";
  const eventsPath = join(packagePath, "agents/runs", `${runId}.events.jsonl`);
  await writeFile(
    eventsPath,
    serializeAgentRunEvent({
      schemaVersion: 2,
      runId,
      sequence: 1,
      type: "started",
      occurredAt: "2026-07-28T00:00:00.000Z",
    }),
    { encoding: "utf8", mode: 0o600 },
  );
  const store = new AgentRunStore();

  await expect(
    store.recoverInterrupted(packagePath, "project_agent_run_store"),
  ).resolves.toEqual([]);
  await expect(readFile(eventsPath, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(
    store.recoverInterrupted(packagePath, "project_agent_run_store"),
  ).resolves.toEqual([]);
});

test.each([
  {
    label: "empty",
    runId: "agent_run_orphan_empty",
    contents: Buffer.alloc(0),
  },
  {
    label: "partial JSON",
    runId: "agent_run_orphan_partial_json",
    contents: Buffer.from('{"occurredAt":"2026-07-28T00:00:00.000Z"'),
  },
  {
    label: "partial UTF-8",
    runId: "agent_run_orphan_partial_utf8",
    contents: Buffer.from([0x7b, 0x22, 0xe4, 0xb8]),
  },
])(
  "recovery removes an orphan $label first-event write left by begin",
  async ({ runId, contents }) => {
    const packagePath = await createProjectPackage();
    const eventsPath = join(
      packagePath,
      "agents/runs",
      `${runId}.events.jsonl`,
    );
    await writeFile(eventsPath, contents, { mode: 0o600 });

    await expect(
      new AgentRunStore().recoverInterrupted(
        packagePath,
        "project_agent_run_store",
      ),
    ).resolves.toEqual([]);
    await expect(readFile(eventsPath)).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

test.each([
  {
    label: "a complete terminal event after started",
    runId: "agent_run_orphan_complete_terminal",
    contentsFor: (runId: string) => {
      const started = serializeAgentRunEvent({
        schemaVersion: 2,
        runId,
        sequence: 1,
        type: "started",
        occurredAt: "2026-07-28T00:00:00.000Z",
      });
      const failed = serializeAgentRunEvent({
        schemaVersion: 2,
        runId,
        sequence: 2,
        type: "failed",
        occurredAt: "2026-07-28T00:01:00.000Z",
        problem: {
          code: "agent.run_failed",
          messageKey: "script.analysis.failed",
          retryable: true,
        },
      });
      return Buffer.from(`${started}${failed}`);
    },
  },
  {
    label: "a complete terminal event without a JSONL delimiter",
    runId: "agent_run_orphan_terminal_without_newline",
    contentsFor: (runId: string) => {
      const failed = serializeAgentRunEvent({
        schemaVersion: 2,
        runId,
        sequence: 2,
        type: "failed",
        occurredAt: "2026-07-28T00:01:00.000Z",
        problem: {
          code: "agent.run_failed",
          messageKey: "script.analysis.failed",
          retryable: true,
        },
      });
      return Buffer.from(failed.slice(0, -1));
    },
  },
  {
    label: "a partial terminal-only first record",
    runId: "agent_run_orphan_partial_terminal_only",
    contentsFor: (runId: string) => {
      const failed = serializeAgentRunEvent({
        schemaVersion: 2,
        runId,
        sequence: 2,
        type: "failed",
        occurredAt: "2026-07-28T00:01:00.000Z",
        problem: {
          code: "agent.run_failed",
          messageKey: "script.analysis.failed",
          retryable: true,
        },
      });
      return Buffer.from(failed.slice(0, failed.indexOf(',"runId"')));
    },
  },
  {
    label: "a partial terminal-event tail",
    runId: "agent_run_orphan_partial_terminal",
    contentsFor: (runId: string) => {
      const started = serializeAgentRunEvent({
        schemaVersion: 2,
        runId,
        sequence: 1,
        type: "started",
        occurredAt: "2026-07-28T00:00:00.000Z",
      });
      const failed = serializeAgentRunEvent({
        schemaVersion: 2,
        runId,
        sequence: 2,
        type: "failed",
        occurredAt: "2026-07-28T00:01:00.000Z",
        problem: {
          code: "agent.run_failed",
          messageKey: "script.analysis.failed",
          retryable: true,
        },
      });
      return Buffer.from(`${started}${failed.slice(0, -2)}`);
    },
  },
  {
    label: "multiple nonterminal records",
    runId: "agent_run_orphan_multiple_started",
    contentsFor: (runId: string) => {
      const started = serializeAgentRunEvent({
        schemaVersion: 2,
        runId,
        sequence: 1,
        type: "started",
        occurredAt: "2026-07-28T00:00:00.000Z",
      });
      return Buffer.from(`${started}${started}`);
    },
  },
])(
  "recovery rejects and preserves an orphan containing $label",
  async ({ runId, contentsFor }) => {
    const packagePath = await createProjectPackage();
    const eventsPath = join(
      packagePath,
      "agents/runs",
      `${runId}.events.jsonl`,
    );
    const contents = contentsFor(runId);
    await writeFile(eventsPath, contents, { mode: 0o600 });

    await expect(
      new AgentRunStore().recoverInterrupted(
        packagePath,
        "project_agent_run_store",
      ),
    ).rejects.toMatchObject({ code: "agent_run.invalid" });
    await expect(readFile(eventsPath)).resolves.toEqual(contents);
  },
);

test("recovery rejects symbolic links in the fixed Agent Run directory", async () => {
  const packagePath = await createProjectPackage();
  const targetPath = join(packagePath, "outside-agent-run.json");
  await writeFile(targetPath, "{}\n", "utf8");
  await symlink(
    targetPath,
    join(packagePath, "agents/runs/agent_run_symbolic.json"),
  );

  await expect(
    new AgentRunStore().recoverInterrupted(
      packagePath,
      "project_agent_run_store",
    ),
  ).rejects.toMatchObject({ code: "agent_run.layout_invalid" });
});

test("finish never follows a replaced events symlink or changes its target", async () => {
  const packagePath = await createProjectPackage();
  const running = runningAgentRun("agent_run_events_symlink");
  const store = new AgentRunStore();
  await store.begin(packagePath, running.projectId, running);
  const eventsPath = join(packagePath, running.eventsPath);
  const targetPath = join(packagePath, "outside-agent-events.jsonl");
  const targetContents = serializeAgentRunEvent({
    schemaVersion: 2,
    runId: running.id,
    sequence: 1,
    type: "started",
    occurredAt: running.startedAt,
  });
  await writeFile(targetPath, targetContents, "utf8");
  await rm(eventsPath);
  await symlink(targetPath, eventsPath);

  await expect(
    store.finish(packagePath, running.projectId, running.id, {
      status: "cancelled",
      finishedAt: "2026-07-28T00:01:00.000Z",
      problem: {
        code: "agent.cancelled",
        messageKey: "script.analysis.cancelled",
        retryable: true,
      },
    }),
  ).rejects.toMatchObject({ code: "agent_run.layout_invalid" });
  await expect(readFile(targetPath, "utf8")).resolves.toBe(targetContents);
});

test("finish rejects a hard-linked events file without appending outside the Project", async () => {
  const packagePath = await createProjectPackage();
  const running = runningAgentRun("agent_run_events_hard_link");
  const store = new AgentRunStore();
  await store.begin(packagePath, running.projectId, running);
  const eventsPath = join(packagePath, running.eventsPath);
  const outsidePath = join(dirname(packagePath), "outside-agent-events.jsonl");
  await link(eventsPath, outsidePath);
  const outsideBefore = await readFile(outsidePath, "utf8");

  await expect(
    store.finish(packagePath, running.projectId, running.id, {
      status: "failed",
      finishedAt: "2026-07-28T00:01:00.000Z",
      problem: {
        code: "agent.failed",
        messageKey: "script.analysis.failed",
        retryable: true,
      },
    }),
  ).rejects.toMatchObject({ code: "agent_run.layout_invalid" });
  await expect(readFile(outsidePath, "utf8")).resolves.toBe(outsideBefore);
});

test("recovery removes a bounded regular atomic-write temporary file", async () => {
  const packagePath = await createProjectPackage();
  const temporaryPath = join(
    packagePath,
    "agents/runs/.agent_run_crash.json.tmp-00000000-0000-4000-8000-000000000000",
  );
  await writeFile(temporaryPath, "partial", { encoding: "utf8", mode: 0o600 });

  await expect(
    new AgentRunStore().recoverInterrupted(
      packagePath,
      "project_agent_run_store",
    ),
  ).resolves.toEqual([]);
  await expect(readFile(temporaryPath, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("finish rejects a document/event time split without changing audit bytes", async () => {
  const packagePath = await createProjectPackage();
  const running = runningAgentRun("agent_run_split_started_at");
  const store = new AgentRunStore();
  await store.begin(packagePath, running.projectId, running);
  const documentPath = join(packagePath, "agents/runs", `${running.id}.json`);
  const eventsPath = join(packagePath, running.eventsPath);
  await writeFile(
    eventsPath,
    serializeAgentRunEvent({
      schemaVersion: 2,
      runId: running.id,
      sequence: 1,
      type: "started",
      occurredAt: "2026-07-28T00:00:30.000Z",
    }),
    "utf8",
  );
  const documentBefore = await readFile(documentPath, "utf8");
  const eventsBefore = await readFile(eventsPath, "utf8");

  await expect(
    store.finish(packagePath, running.projectId, running.id, {
      status: "failed",
      finishedAt: "2026-07-28T00:01:00.000Z",
      problem: {
        code: "agent.failed",
        messageKey: "script.analysis.failed",
        retryable: true,
      },
    }),
  ).rejects.toMatchObject({ code: "agent_run.invalid" });
  await expect(readFile(documentPath, "utf8")).resolves.toBe(documentBefore);
  await expect(readFile(eventsPath, "utf8")).resolves.toBe(eventsBefore);
});

test("recovery bounds the number of Agent Run event records before parsing them", async () => {
  const packagePath = await createProjectPackage();
  const running = runningAgentRun("agent_run_event_count_limit");
  const store = new AgentRunStore();
  await store.begin(packagePath, running.projectId, running);
  const startedLine = serializeAgentRunEvent({
    schemaVersion: 2,
    runId: running.id,
    sequence: 1,
    type: "started",
    occurredAt: running.startedAt,
  });
  await writeFile(
    join(packagePath, running.eventsPath),
    startedLine.repeat(4_097),
    "utf8",
  );

  await expect(
    store.recoverInterrupted(packagePath, running.projectId),
  ).rejects.toMatchObject({ code: "agent_run.resource_limit" });
});

test.each([
  [
    "cross-Run identity",
    (running: AgentRunDocument) =>
      serializeAgentRunEvent({
        schemaVersion: 2,
        runId: "agent_run_other",
        sequence: 1,
        type: "started",
        occurredAt: running.startedAt,
      }),
  ],
  [
    "bad sequence",
    (running: AgentRunDocument) =>
      serializeAgentRunEvent({
        schemaVersion: 2,
        runId: running.id,
        sequence: 2,
        type: "started",
        occurredAt: running.startedAt,
      }),
  ],
  [
    "raw provider payload",
    (running: AgentRunDocument) =>
      `${JSON.stringify({
        schemaVersion: 2,
        runId: running.id,
        sequence: 1,
        type: "started",
        occurredAt: running.startedAt,
        rawProviderPayload: "SECRET_RAW_PROVIDER_PAYLOAD",
      })}\n`,
  ],
] as const)(
  "recovery rejects %s without rewriting audit files",
  async (_label, eventText) => {
    const packagePath = await createProjectPackage();
    const running = runningAgentRun("agent_run_invalid_event");
    const store = new AgentRunStore();
    await store.begin(packagePath, running.projectId, running);
    const documentPath = join(packagePath, "agents/runs", `${running.id}.json`);
    const eventsPath = join(packagePath, running.eventsPath);
    await writeFile(eventsPath, eventText(running), "utf8");
    const documentBefore = await readFile(documentPath, "utf8");
    const eventsBefore = await readFile(eventsPath, "utf8");

    await expect(
      store.recoverInterrupted(packagePath, running.projectId),
    ).rejects.toMatchObject({ code: "agent_run.invalid" });
    await expect(readFile(documentPath, "utf8")).resolves.toBe(documentBefore);
    await expect(readFile(eventsPath, "utf8")).resolves.toBe(eventsBefore);
  },
);

test("finish rejects a path-like Run ID before touching the package", async () => {
  const packagePath = await createProjectPackage();
  const sentinelPath = join(packagePath, "agents/outside.json");
  await writeFile(sentinelPath, "sentinel", "utf8");

  await expect(
    new AgentRunStore().finish(
      packagePath,
      "project_agent_run_store",
      "agent_run_../../outside",
      {
        status: "failed",
        finishedAt: "2026-07-28T00:01:00.000Z",
        problem: {
          code: "agent.failed",
          messageKey: "script.analysis.failed",
          retryable: true,
        },
      },
    ),
  ).rejects.toMatchObject({ code: "agent_run.invalid" });
  await expect(readFile(sentinelPath, "utf8")).resolves.toBe("sentinel");
});

test("recovery rejects invalid UTF-8 instead of normalizing persistent audit bytes", async () => {
  const packagePath = await createProjectPackage();
  const running = runningAgentRun("agent_run_invalid_utf8");
  const store = new AgentRunStore();
  await store.begin(packagePath, running.projectId, running);
  const documentPath = join(packagePath, "agents/runs", `${running.id}.json`);
  const invalidDocument = await readFile(documentPath);
  const modelOffset = invalidDocument.indexOf(
    Buffer.from('"model": "provider_default"'),
  );
  expect(modelOffset).toBeGreaterThanOrEqual(0);
  invalidDocument[modelOffset + '"model": "'.length] = 0xff;
  await writeFile(documentPath, invalidDocument);
  const eventsPath = join(packagePath, running.eventsPath);
  const eventsBefore = await readFile(eventsPath);

  await expect(
    store.recoverInterrupted(packagePath, running.projectId),
  ).rejects.toMatchObject({ code: "agent_run.invalid" });
  await expect(readFile(documentPath)).resolves.toEqual(invalidDocument);
  await expect(readFile(eventsPath)).resolves.toEqual(eventsBefore);
});

test("findRetry returns the latest retryable Run for one Source Profile and cache", async () => {
  const packagePath = await createProjectPackage();
  const store = new AgentRunStore();
  const first = runningAgentRun("agent_run_retry_first");
  const second = {
    ...runningAgentRun("agent_run_retry_second"),
    retryOfRunId: first.id,
    attempt: 2,
    startedAt: "2026-07-28T00:02:00.000Z",
  };
  const otherCache = {
    ...runningAgentRun("agent_run_retry_other_cache"),
    inputHashes: {
      source: "f".repeat(64),
      cache: "9".repeat(64),
    },
    startedAt: "2026-07-28T00:04:00.000Z",
  };
  for (const [document, finishedAt] of [
    [first, "2026-07-28T00:01:00.000Z"],
    [second, "2026-07-28T00:03:00.000Z"],
    [otherCache, "2026-07-28T00:05:00.000Z"],
  ] as const) {
    await store.begin(packagePath, document.projectId, document);
    await store.finish(packagePath, document.projectId, document.id, {
      status: "failed",
      finishedAt,
      problem: {
        code: "agent.run_failed",
        messageKey: "script.analysis.failed",
        retryable: true,
      },
      usage: { inputTokens: document.attempt * 10 },
    });
  }

  await expect(
    store.findRetry(packagePath, first.projectId, {
      sourceId: first.sourceId!,
      profileId: first.profileId,
      cacheFingerprint: first.inputHashes.cache!,
    }),
  ).resolves.toMatchObject({
    id: second.id,
    retryOfRunId: first.id,
    attempt: 2,
    status: "failed",
    usage: { inputTokens: 20 },
  });
});

test.each([
  [
    "an attempt after the first without a predecessor",
    (_first: AgentRunDocument) => ({
      ...runningAgentRun("agent_run_retry_missing_parent"),
      attempt: 2,
      startedAt: "2026-07-28T00:02:00.000Z",
    }),
  ],
  [
    "an attempt number that does not directly follow its predecessor",
    (first: AgentRunDocument) => ({
      ...runningAgentRun("agent_run_retry_skipped_attempt"),
      retryOfRunId: first.id,
      attempt: 3,
      startedAt: "2026-07-28T00:02:00.000Z",
    }),
  ],
  [
    "a predecessor from another Source",
    (first: AgentRunDocument) => ({
      ...runningAgentRun("agent_run_retry_other_source"),
      sourceId: "source_other",
      retryOfRunId: first.id,
      attempt: 2,
      startedAt: "2026-07-28T00:02:00.000Z",
    }),
  ],
  [
    "a predecessor from another Profile",
    (first: AgentRunDocument) => ({
      ...runningAgentRun("agent_run_retry_other_profile"),
      profileId: "agent_profile_other",
      retryOfRunId: first.id,
      attempt: 2,
      startedAt: "2026-07-28T00:02:00.000Z",
    }),
  ],
  [
    "a predecessor from another cache fingerprint",
    (first: AgentRunDocument) => ({
      ...runningAgentRun("agent_run_retry_other_fingerprint"),
      retryOfRunId: first.id,
      attempt: 2,
      startedAt: "2026-07-28T00:02:00.000Z",
      inputHashes: {
        source: "f".repeat(64),
        cache: "9".repeat(64),
      },
    }),
  ],
] as const)("begin rejects %s", async (_label, candidateFor) => {
  const packagePath = await createProjectPackage();
  const store = new AgentRunStore();
  const first = runningAgentRun("agent_run_retry_lineage_root");
  await store.begin(packagePath, first.projectId, first);
  await finishRetryable(store, packagePath, first);

  await expect(
    store.begin(packagePath, first.projectId, candidateFor(first)),
  ).rejects.toMatchObject({ code: "agent_run.conflict" });
});

test("begin rejects a retry fork from a predecessor that already has a child", async () => {
  const packagePath = await createProjectPackage();
  const store = new AgentRunStore();
  const first = runningAgentRun("agent_run_retry_fork_root");
  const second = {
    ...runningAgentRun("agent_run_retry_fork_first_child"),
    retryOfRunId: first.id,
    attempt: 2,
    startedAt: "2026-07-28T00:02:00.000Z",
  };
  await store.begin(packagePath, first.projectId, first);
  await finishRetryable(store, packagePath, first);
  await store.begin(packagePath, second.projectId, second);
  await finishRetryable(store, packagePath, second);

  await expect(
    store.begin(packagePath, first.projectId, {
      ...second,
      id: "agent_run_retry_fork_second_child",
      eventsPath: "agents/runs/agent_run_retry_fork_second_child.events.jsonl",
    }),
  ).rejects.toMatchObject({ code: "agent_run.conflict" });
});

test("begin rejects a second root for one Source Profile and cache fingerprint", async () => {
  const packagePath = await createProjectPackage();
  const store = new AgentRunStore();
  const first = runningAgentRun("agent_run_duplicate_root_first");
  const second = {
    ...runningAgentRun("agent_run_duplicate_root_second"),
    startedAt: "2026-07-28T00:02:00.000Z",
  };
  await store.begin(packagePath, first.projectId, first);
  await finishRetryable(store, packagePath, first);

  await expect(
    store.begin(packagePath, second.projectId, second),
  ).rejects.toMatchObject({ code: "agent_run.conflict" });
});

test("concurrent begin calls persist only one retry-chain root", async () => {
  const packagePath = await createProjectPackage();
  const store = new AgentRunStore();
  const first = runningAgentRun("agent_run_concurrent_root_first");
  const second = runningAgentRun("agent_run_concurrent_root_second");

  const results = await Promise.allSettled([
    store.begin(packagePath, first.projectId, first),
    store.begin(packagePath, second.projectId, second),
  ]);

  expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(
    1,
  );
  const rejection = results.find(({ status }) => status === "rejected");
  expect(rejection).toMatchObject({
    status: "rejected",
    reason: { code: "agent_run.conflict" },
  });
});

test("findRetry rejects a persisted broken retry chain", async () => {
  const packagePath = await createProjectPackage();
  const store = new AgentRunStore();
  const first = runningAgentRun("agent_run_retry_integrity_root");
  const second = {
    ...runningAgentRun("agent_run_retry_integrity_child"),
    retryOfRunId: first.id,
    attempt: 2,
    startedAt: "2026-07-28T00:02:00.000Z",
  };
  await store.begin(packagePath, first.projectId, first);
  await finishRetryable(store, packagePath, first);
  await store.begin(packagePath, second.projectId, second);
  const finishedSecond = await finishRetryable(store, packagePath, second);
  await writeFile(
    join(packagePath, "agents/runs", `${second.id}.json`),
    serializeAgentRunDocument({
      ...finishedSecond,
      retryOfRunId: "agent_run_retry_missing",
    }),
    "utf8",
  );

  await expect(
    store.findRetry(packagePath, first.projectId, {
      sourceId: first.sourceId!,
      profileId: first.profileId,
      cacheFingerprint: first.inputHashes.cache!,
    }),
  ).rejects.toMatchObject({ code: "agent_run.conflict" });
});

test("findRetry returns a non-retryable terminal Run as the next lineage predecessor", async () => {
  const packagePath = await createProjectPackage();
  const store = new AgentRunStore();
  const first = runningAgentRun("agent_run_nonretryable_root");
  const second = {
    ...runningAgentRun("agent_run_nonretryable_child"),
    retryOfRunId: first.id,
    attempt: 2,
    startedAt: "2026-07-28T00:02:00.000Z",
  };
  await store.begin(packagePath, first.projectId, first);
  await finishRetryable(store, packagePath, first);
  await store.begin(packagePath, second.projectId, second);
  await store.finish(packagePath, second.projectId, second.id, {
    status: "cancelled",
    finishedAt: "2026-07-28T00:03:00.000Z",
    problem: {
      code: "agent.batch_cancelled",
      messageKey: "script.analysis.cancelled",
      retryable: false,
    },
  });

  await expect(
    store.findRetry(packagePath, first.projectId, {
      sourceId: first.sourceId!,
      profileId: first.profileId,
      cacheFingerprint: first.inputHashes.cache!,
    }),
  ).resolves.toMatchObject({
    id: second.id,
    attempt: 2,
    status: "cancelled",
    problem: { retryable: false },
  });
});

async function createProjectPackage(): Promise<string> {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-agent-runs-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "Agent Run.staticcomic");
  await mkdir(join(packagePath, "agents/runs"), { recursive: true });
  return packagePath;
}

function runningAgentRun(id: string): AgentRunDocument {
  return {
    schemaVersion: 2,
    id,
    projectId: "project_agent_run_store",
    sourceId: "source_agent_run_store",
    profileId: "agent_profile_script_editor",
    role: "script_editor",
    attempt: 1,
    status: "running",
    startedAt: "2026-07-28T00:00:00.000Z",
    profileSha256: "a".repeat(64),
    outputSchemaSha256: "b".repeat(64),
    promptSha256: "c".repeat(64),
    runner: {
      kind: "codex",
      installationId: "cli_installation_codex_default",
      version: "1.2.3",
      adapterVersion: "staticcomic-batch/v2",
      executionFingerprint: "d".repeat(64),
      argumentsRedacted: [],
    },
    model: "provider_default",
    reasoningEffort: "provider_default",
    skills: [{ id: "staticcomic-script-editor", sha256: "e".repeat(64) }],
    inputHashes: {
      source: "f".repeat(64),
      cache: "1".repeat(64),
    },
    eventsPath: `agents/runs/${id}.events.jsonl`,
    secretSlotIds: [],
  };
}

async function finishRetryable(
  store: AgentRunStore,
  packagePath: string,
  document: AgentRunDocument,
): Promise<AgentRunDocument> {
  return store.finish(packagePath, document.projectId, document.id, {
    status: "failed",
    finishedAt: new Date(Date.parse(document.startedAt) + 60_000).toISOString(),
    problem: {
      code: "agent.run_failed",
      messageKey: "script.analysis.failed",
      retryable: true,
    },
  });
}

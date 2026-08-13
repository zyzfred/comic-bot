import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, test } from "vitest";

import {
  LocalBatchAgentProblem,
  LocalBatchAgentRunner,
  type LocalBatchAgentDiagnostics,
  type LocalBatchAgentRuntime,
  type LocalBatchAgentRunnerOptions,
} from "../../src/agents/local-batch-agent-runner";
import type { BatchAgentRunRequest } from "../../src/agents/batch-agent-runner";

const fixturePath = fileURLToPath(
  new URL("../fixtures/fake-batch-agent.mjs", import.meta.url),
);
const temporaryRoots: string[] = [];
const emergencyPids = new Set<number>();

afterEach(async () => {
  for (const pid of emergencyPids) {
    if (processExists(pid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // The runner may have reaped the process between the probe and kill.
      }
    }
  }
  emergencyPids.clear();
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("timeout rejects with a stable problem and kills the whole owned process group", async () => {
  const context = await processContext("hang-with-descendant", 100);
  const running = context.runner.run(context.request);
  const [leaderPid, descendantPid] = await Promise.all([
    waitForPid(context.leaderPidPath),
    waitForPid(context.descendantPidPath),
  ]);
  emergencyPids.add(leaderPid);
  emergencyPids.add(descendantPid);

  await expect(running).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_timed_out", true),
  );
  expect(await eventuallyProcessGone(leaderPid)).toBe(true);
  expect(await eventuallyProcessGone(descendantPid)).toBe(true);
});

test("cancel(runId) interrupts an active run and reaps its descendants", async () => {
  const context = await processContext("hang-with-descendant", 5_000);
  const running = context.runner.run(context.request);
  const descendantPid = await waitForPid(context.descendantPidPath);
  emergencyPids.add(descendantPid);

  await expect(context.runner.cancel(context.request.runId)).resolves.toBe(
    true,
  );
  await expect(running).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_cancelled", false),
  );
  expect(await eventuallyProcessGone(descendantPid)).toBe(true);
  await expect(context.runner.cancel(context.request.runId)).resolves.toBe(
    false,
  );
});

test("a successful leader cannot leave a background descendant alive", async () => {
  const context = await processContext("linger-after-success", 2_000);
  const result = await context.runner.run(context.request);
  const descendantPid = await waitForPid(context.descendantPidPath);
  emergencyPids.add(descendantPid);

  expect(result.structuredOutput).toEqual({
    authority: "codex-output-last-message",
  });
  expect(await eventuallyProcessGone(descendantPid)).toBe(true);
});

test("a stable Codex final result completes even when its process group stays alive", async () => {
  const context = await processContext(
    "result-then-hang-with-descendant",
    2_000,
  );
  const running = context.runner.run(context.request);
  const [leaderPid, descendantPid] = await Promise.all([
    waitForPid(context.leaderPidPath),
    waitForPid(context.descendantPidPath),
  ]);
  emergencyPids.add(leaderPid);
  emergencyPids.add(descendantPid);

  await expect(running).resolves.toMatchObject({
    structuredOutput: { authority: "codex-output-last-message" },
  });
  expect(await eventuallyProcessGone(leaderPid)).toBe(true);
  expect(await eventuallyProcessGone(descendantPid)).toBe(true);
});

test("a verified Codex final result cannot be replaced during process cleanup", async () => {
  const context = await processContext("result-replaced-on-sigint", 2_000);

  await expect(context.runner.run(context.request)).resolves.toMatchObject({
    structuredOutput: { authority: "codex-output-last-message" },
  });
});

test("a Codex failure observed after a result file still wins before acceptance", async () => {
  const context = await processContext(
    "result-followed-by-turn-failed",
    2_000,
  );

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_process_failed", false),
  );
});

test("a terminal Codex failure completes even when its process group stays alive", async () => {
  const context = await processContext(
    "codex-turn-failed-hang-with-descendant",
    500,
  );
  const running = context.runner.run(context.request);
  const [leaderPid, descendantPid] = await Promise.all([
    waitForPid(context.leaderPidPath),
    waitForPid(context.descendantPidPath),
  ]);
  emergencyPids.add(leaderPid);
  emergencyPids.add(descendantPid);

  await expect(running).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_process_failed", false),
  );
  expect(await eventuallyProcessGone(leaderPid)).toBe(true);
  expect(await eventuallyProcessGone(descendantPid)).toBe(true);
});

test("Kimi exit 75 is retryable while an ordinary non-zero exit is permanent", async () => {
  const temporary = await processContext("exit-75", 2_000, "kimi");
  await expect(temporary.runner.run(temporary.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_process_failed", true),
  );

  const permanent = await processContext("exit-1", 2_000, "kimi");
  await expect(permanent.runner.run(permanent.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_process_failed", false),
  );
});

test("a failed Codex turn reports only safe process, protocol, and failure-class metadata", async () => {
  const diagnostics: unknown[] = [];
  const context = await processContext(
    "codex-turn-failed-exit-23",
    2_000,
    "codex",
    diagnosticOptions((diagnostic: unknown) => diagnostics.push(diagnostic)),
  );

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_authentication_required", true),
  );
  expect(diagnostics).toEqual([
    {
      schemaVersion: 1,
      runId: "agent_run_codex-turn-failed-exit-23",
      exitCode: 23,
      signal: "none",
      protocolStage: "turn_failed",
      failureClass: "authentication",
    },
  ]);
  expect(JSON.stringify(diagnostics)).not.toMatch(
    /PRIVATE_|stderr|message|prompt|token/iu,
  );
});

test("a nonzero Codex exit still reports its safe stage when the stream is interrupted", async () => {
  const diagnostics: unknown[] = [];
  const context = await processContext(
    "codex-turn-failed-invalid-tail-exit-23",
    2_000,
    "codex",
    diagnosticOptions((diagnostic) => diagnostics.push(diagnostic)),
  );

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_stream_invalid", false),
  );
  expect(diagnostics).toEqual([
    {
      schemaVersion: 1,
      runId: "agent_run_codex-turn-failed-invalid-tail-exit-23",
      exitCode: 23,
      signal: "none",
      protocolStage: "turn_failed",
      failureClass: "unknown",
    },
  ]);
});

test("a signalled Codex process reports a normalized signal", async () => {
  const diagnostics: unknown[] = [];
  const context = await processContext(
    "signal-term",
    2_000,
    "codex",
    diagnosticOptions((diagnostic) => diagnostics.push(diagnostic)),
  );

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_process_failed", false),
  );
  expect(diagnostics).toEqual([
    {
      schemaVersion: 1,
      runId: "agent_run_signal-term",
      exitCode: null,
      signal: "SIGTERM",
      protocolStage: "before_protocol_output",
      failureClass: "unknown",
    },
  ]);
});

test("a diagnostic sink failure never replaces the Codex business error", async () => {
  const context = await processContext(
    "exit-1",
    2_000,
    "codex",
    diagnosticOptions(() => {
      throw new Error("local diagnostic unavailable");
    }),
  );

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_process_failed", false),
  );
});

test("shutdown awaits a bounded diagnostic flush and absorbs its failure", async () => {
  let releaseFlush: (() => void) | undefined;
  let flushStarted = false;
  const context = await processContext(
    "success",
    2_000,
    "codex",
    diagnosticOptions(
      () => undefined,
      () =>
        new Promise<void>((resolve) => {
          flushStarted = true;
          releaseFlush = resolve;
        }),
    ),
  );
  let shutdownSettled = false;
  const shutdown = context.runner.shutdown().then(() => {
    shutdownSettled = true;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));

  expect(flushStarted).toBe(true);
  expect(shutdownSettled).toBe(false);
  releaseFlush?.();
  await expect(shutdown).resolves.toBeUndefined();

  const failing = await processContext(
    "success",
    2_000,
    "codex",
    diagnosticOptions(
      () => undefined,
      async () => {
        throw new Error("local diagnostic flush unavailable");
      },
    ),
  );
  await expect(failing.runner.shutdown()).resolves.toBeUndefined();
});

async function processContext(
  scenario: string,
  timeoutMs: number,
  protocol: "codex" | "kimi" = "codex",
  runnerOptions: LocalBatchAgentRunnerOptions = {},
) {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-batch-process-"));
  temporaryRoots.push(rootPath);
  const projectPath = join(rootPath, "project.staticcomic");
  const schemaPath = join(projectPath, "agents/schemas/result.schema.json");
  const leaderPidPath = join(rootPath, "leader.pid");
  const descendantPidPath = join(rootPath, "descendant.pid");
  const schemaContents = JSON.stringify({
    type: "object",
    additionalProperties: false,
    required: [],
    properties: {},
  });
  await mkdir(dirname(schemaPath), { recursive: true });
  await writeFile(schemaPath, schemaContents, "utf8");

  const runtime: LocalBatchAgentRuntime = {
    identity: {
      kind: protocol,
      installationId: `cli_installation_${protocol}_fixture`,
      version: "1.0.0",
      model: "fixture-model",
      adapterVersion: "staticcomic-batch/v1",
      executionFingerprint: "a".repeat(64),
    },
    protocol,
    executablePath: process.execPath,
    executableArguments: [fixturePath],
    capabilities:
      protocol === "codex" ? ["batch_jsonl", "output_schema"] : ["stream_json"],
    model: { strategy: "provider_default" },
    promptTemplate: "Read TASK.json and return JSON.",
    outputSchemaPath: schemaPath,
    environment: {
      FAKE_BATCH_PROTOCOL: protocol,
      FAKE_BATCH_SCENARIO: scenario,
      FAKE_BATCH_PID_PATH: leaderPidPath,
      FAKE_BATCH_DESCENDANT_PID_PATH: descendantPidPath,
    },
    secretValues: [],
    timeoutMs,
  };
  return {
    descendantPidPath,
    leaderPidPath,
    request: fixtureRequest(
      projectPath,
      `agent_run_${scenario}`,
      runtime.identity,
      createHash("sha256").update(schemaContents).digest("hex"),
    ),
    runner: new LocalBatchAgentRunner(
      {
        async resolve() {
          return runtime;
        },
      },
      runnerOptions,
    ),
  };
}

function diagnosticOptions(
  report: LocalBatchAgentDiagnostics["report"],
  flush: LocalBatchAgentDiagnostics["flush"] = async () => undefined,
): LocalBatchAgentRunnerOptions {
  return { diagnostics: { flush, report } };
}

function fixtureRequest(
  projectPath: string,
  runId: string,
  expectedRuntimeIdentity: LocalBatchAgentRuntime["identity"],
  expectedOutputSchemaSha256: string,
): BatchAgentRunRequest {
  return {
    runId,
    expectedOutputSchemaSha256,
    expectedRuntimeIdentity,
    profileId: "agent_profile_script_editor",
    projectPath,
    expectedProjectIdentity: {
      schemaVersion: 2,
      projectId: "project_batch_process_fixture",
      packagePath: projectPath,
      device: "1",
      inode: "1",
    },
    source: {
      id: "source_fixture_1",
      relativePath: "sources/source_fixture_1.txt",
      originalFilename: "source.txt",
      sha256: "b".repeat(64),
      importedAt: "2026-07-28T00:00:00.000Z",
      analysisStatus: "ready",
    },
    sourceText: "",
    structure: { sections: [], narrationText: "" },
  };
}

async function waitForPid(path: string): Promise<number> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      const pid = Number.parseInt(await readFile(path, "utf8"), 10);
      if (Number.isSafeInteger(pid) && pid > 0) {
        return pid;
      }
    } catch {
      // The process has not written its PID yet.
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`PID file was not written: ${path}`);
}

async function eventuallyProcessGone(pid: number): Promise<boolean> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (!processExists(pid)) {
      emergencyPids.delete(pid);
      return true;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  return !processExists(pid);
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  access,
  mkdtemp,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";
import { build } from "vite";

import { createProductionEngine } from "../../src/engine/create-production-engine";
import type { ProductionEngine } from "../../src/engine/production-engine";
import type { AgentRunDocument } from "../../src/shared/agent-run-contract";
import { DurableScriptAnalysisRunner } from "../support/durable-script-analysis-runner";

test(
  "a SIGKILL after a durable provider checkpoint reopens without repeating completed provider work",
  async () => {
    const rootPath = await mkdtemp(
      join(tmpdir(), "static-comic-checkpoint-kill-"),
    );
    const packagePath = join(rootPath, "进程级断点恢复.staticcomic");
    const workerBuildPath = join(rootPath, "worker");
    const workerEntryPath = join(
      process.cwd(),
      "tests/process-fixtures/checkpoint-kill-worker.ts",
    );
    const workerPath = join(workerBuildPath, "checkpoint-kill-worker.mjs");
    const readyPath = join(rootPath, "checkpoint-ready.json");
    const metadataPath = join(rootPath, "checkpoint-metadata.json");
    const providerCallLogPath = join(rootPath, "provider-calls.log");
    let engine: ProductionEngine | null = null;
    let worker: ReturnType<typeof spawn> | null = null;

    try {
      await build({
        configFile: false,
        logLevel: "silent",
        ssr: { noExternal: true },
        build: {
          emptyOutDir: true,
          minify: false,
          outDir: workerBuildPath,
          ssr: workerEntryPath,
          rollupOptions: {
            output: {
              entryFileNames: "checkpoint-kill-worker.mjs",
              format: "es",
            },
          },
        },
      });

      worker = spawn(process.execPath, [workerPath], {
        cwd: process.cwd(),
        env: {
          NODE_ENV: "test",
          STATIC_COMIC_CHECKPOINT_PACKAGE: packagePath,
          STATIC_COMIC_CHECKPOINT_READY: readyPath,
          STATIC_COMIC_CHECKPOINT_METADATA: metadataPath,
          STATIC_COMIC_CHECKPOINT_PROVIDER_CALLS: providerCallLogPath,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const workerOutput = captureOutput(worker);

      await waitForFile(readyPath, worker, workerOutput);
      const metadata = JSON.parse(await readFile(metadataPath, "utf8")) as {
        projectId: string;
        sourceId: string;
        sourceSha256: string;
      };
      const runBeforeKill = await readOnlyAgentRun(packagePath);
      expect(runBeforeKill).toMatchObject({
        projectId: metadata.projectId,
        sourceId: metadata.sourceId,
        status: "succeeded",
        output: {
          relativePath: expect.stringMatching(/\.analysis\.json$/u),
          sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
          schemaId: "script-analysis/v2",
          valid: true,
        },
      });
      await expect(
        access(join(packagePath, runBeforeKill.output!.relativePath)),
      ).resolves.toBeUndefined();
      await expect(
        readScriptAnalysisDagNode(packagePath, metadata.sourceId),
      ).resolves.toMatchObject({
        status: "running",
        attempts: 1,
      });
      expect(await readProviderCalls(providerCallLogPath)).toEqual([
        runBeforeKill.id,
      ]);
      await expect(
        readAgentRunEventTypes(packagePath, runBeforeKill),
      ).resolves.toEqual(["started", "succeeded"]);

      expect(worker.pid).toEqual(expect.any(Number));
      expect(worker.pid).not.toBe(process.pid);
      const [exitCode, exitSignal] = await killWorker(worker);
      expect(exitCode).toBeNull();
      expect(exitSignal).toBe("SIGKILL");

      const resumedRunner = new DurableScriptAnalysisRunner(
        providerCallLogPath,
      );
      engine = createProductionEngine({ agentRunner: resumedRunner });
      await engine.execute({
        type: "project.open",
        commandId: "command_reopen_sigkilled_checkpoint_project",
        input: { packagePath },
      });
      await expect(
        engine.inspect({
          type: "source.analysis",
          input: { sourceId: metadata.sourceId },
        }),
      ).resolves.toMatchObject({
        status: "failed",
        problem: {
          code: "script.analysis_resume_available",
          messageKey: "script.analysis.resume_available",
        },
        agentRunAction: { kind: "resume", runId: runBeforeKill.id },
      });
      await expect(
        readScriptAnalysisDagNode(packagePath, metadata.sourceId),
      ).resolves.toMatchObject({
        status: "failed",
        problem: {
          code: "script.analysis_resume_available",
          messageKey: "script.analysis.resume_available",
        },
      });

      await expect(
        engine.execute({
          type: "production.run",
          commandId: "command_reject_implicit_sigkill_checkpoint_resume",
          input: {
            target: {
              kind: "script_analysis",
              sourceId: metadata.sourceId,
            },
            expectedSourceSha256: metadata.sourceSha256,
          },
        }),
      ).rejects.toMatchObject({ code: "script.analysis_resume_required" });
      expect(resumedRunner.runCount).toBe(0);

      await engine.execute({
        type: "production.run",
        commandId: "command_resume_sigkilled_checkpoint_analysis",
        input: {
          target: { kind: "script_analysis", sourceId: metadata.sourceId },
          expectedSourceSha256: metadata.sourceSha256,
          intent: { kind: "resume", expectedRunId: runBeforeKill.id },
        },
      });

      expect(resumedRunner.runCount).toBe(0);
      expect(await readProviderCalls(providerCallLogPath)).toEqual([
        runBeforeKill.id,
      ]);
      expect(await readAgentRuns(packagePath)).toHaveLength(1);
      await expect(readOnlyAgentRun(packagePath)).resolves.toEqual(
        runBeforeKill,
      );
      await expect(
        engine.inspect({
          type: "source.analysis",
          input: { sourceId: metadata.sourceId },
        }),
      ).resolves.toMatchObject({ status: "complete" });
      await expect(
        readScriptAnalysisDagNode(packagePath, metadata.sourceId),
      ).resolves.toMatchObject({ status: "succeeded", attempts: 1 });
    } finally {
      if (worker !== null) {
        await killWorker(worker).catch(() => undefined);
      }
      if (engine !== null) {
        await engine
          .execute({
            type: "project.close",
            commandId: "command_close_sigkill_checkpoint_fixture",
          })
          .catch(() => undefined);
      }
      await rm(rootPath, { recursive: true, force: true });
    }
  },
  30_000,
);

function captureOutput(worker: ReturnType<typeof spawn>): () => string {
  let output = "";
  const append = (chunk: Buffer | string) => {
    output = `${output}${chunk.toString()}`.slice(-8_192);
  };
  worker.stdout?.on("data", append);
  worker.stderr?.on("data", append);
  return () => output;
}

async function waitForFile(
  path: string,
  worker: ReturnType<typeof spawn>,
  output: () => string,
): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      await access(path);
      return;
    } catch {
      if (worker.exitCode !== null || worker.signalCode !== null) {
        throw new Error(
          `The checkpoint worker exited before the durable boundary.\n${output()}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  throw new Error(`The checkpoint worker did not become ready.\n${output()}`);
}

async function readOnlyAgentRun(
  packagePath: string,
): Promise<AgentRunDocument> {
  const runs = await readAgentRuns(packagePath);
  expect(runs).toHaveLength(1);
  return runs[0]!;
}

async function readAgentRuns(
  packagePath: string,
): Promise<AgentRunDocument[]> {
  const runPath = join(packagePath, "agents/runs");
  const filenames = (await readdir(runPath)).filter((name) =>
    name.endsWith(".json"),
  );
  return Promise.all(
    filenames.map(
      async (filename) =>
        JSON.parse(
          await readFile(join(runPath, filename), "utf8"),
        ) as AgentRunDocument,
    ),
  );
}

async function readAgentRunEventTypes(
  packagePath: string,
  run: AgentRunDocument,
): Promise<string[]> {
  return (await readFile(join(packagePath, run.eventsPath), "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => (JSON.parse(line) as { type: string }).type);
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
    throw new Error("Expected the Script Analysis DAG checkpoint.");
  }
  return node;
}

async function readProviderCalls(path: string): Promise<string[]> {
  return (await readFile(path, "utf8"))
    .trimEnd()
    .split("\n")
    .filter((line) => line.length > 0);
}

async function killWorker(
  worker: ReturnType<typeof spawn>,
): Promise<[number | null, NodeJS.Signals | null]> {
  if (worker.exitCode !== null || worker.signalCode !== null) {
    return [worker.exitCode, worker.signalCode];
  }
  const exit = once(worker, "exit") as Promise<
    [number | null, NodeJS.Signals | null]
  >;
  if (!worker.kill("SIGKILL")) {
    throw new Error("The checkpoint worker could not be killed.");
  }
  return exit;
}

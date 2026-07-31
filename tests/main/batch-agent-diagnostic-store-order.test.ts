import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { afterEach, expect, test } from "vitest";

import { BatchAgentDiagnosticStore } from "../../src/main/batch-agent-diagnostic-store";

const execFileAsync = promisify(execFile);
const helperSourcePath = fileURLToPath(
  new URL("../fixtures/fake-batch-diagnostic-helper.c", import.meta.url),
);
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("concurrent records leave the last public call as the persisted latest document", async () => {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-batch-diagnostic-order-")),
  );
  temporaryRoots.push(rootPath);
  const resourcesPath = join(rootPath, "Resources");
  const applicationSupportDirectory = join(rootPath, "Application Support");
  const helperPath = join(resourcesPath, "static-comic-safe-delivery-fs");
  await Promise.all([
    mkdir(resourcesPath, { mode: 0o700 }),
    mkdir(applicationSupportDirectory, { mode: 0o700 }),
  ]);
  await compileHelper(helperPath);

  await withHelperResourcesPath(resourcesPath, async () => {
    const store = new BatchAgentDiagnosticStore(applicationSupportDirectory, {
      now: () => new Date("2026-07-31T06:00:00.000Z"),
    });
    await Promise.all([
      store.record({
        schemaVersion: 1,
        runId: "agent_run_first",
        exitCode: 23,
        signal: "none",
        protocolStage: "turn_failed",
        failureClass: "unknown",
      }),
      store.record({
        schemaVersion: 1,
        runId: "agent_run_second",
        exitCode: 24,
        signal: "none",
        protocolStage: "turn_failed",
        failureClass: "unknown",
      }),
    ]);

    const latest = JSON.parse(
      await readFile(
        join(
          applicationSupportDirectory,
          "runtime/diagnostics/latest-batch-agent-failure.v1.json",
        ),
        "utf8",
      ),
    ) as { runId: string };
    expect(latest.runId).toBe("agent_run_second");
  });
});

test("flush rejects after its bounded timeout while startup recovery continues", async () => {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-batch-diagnostic-timeout-")),
  );
  temporaryRoots.push(rootPath);
  const resourcesPath = join(rootPath, "Resources");
  const applicationSupportDirectory = join(rootPath, "Application Support");
  const helperPath = join(resourcesPath, "static-comic-safe-delivery-fs");
  await Promise.all([
    mkdir(resourcesPath, { mode: 0o700 }),
    mkdir(applicationSupportDirectory, { mode: 0o700 }),
  ]);
  await compileHelper(helperPath, [
    "-DRECOVERY_DELAY_NANOSECONDS=200000000L",
  ]);

  await withHelperResourcesPath(resourcesPath, async () => {
    const store = new BatchAgentDiagnosticStore(applicationSupportDirectory);
    await expect(store.flush(10)).rejects.toThrow(
      "Batch Agent diagnostic flush timed out.",
    );
    await expect(store.flush(1_000)).resolves.toBeUndefined();
  });
});

test("session initialization waits for complete helper output after parent exit", async () => {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-batch-diagnostic-output-")),
  );
  temporaryRoots.push(rootPath);
  const resourcesPath = join(rootPath, "Resources");
  const applicationSupportDirectory = join(rootPath, "Application Support");
  const helperPath = join(resourcesPath, "static-comic-safe-delivery-fs");
  await Promise.all([
    mkdir(resourcesPath, { mode: 0o700 }),
    mkdir(applicationSupportDirectory, { mode: 0o700 }),
  ]);
  await compileHelper(helperPath, [
    "-DSESSION_OUTPUT_CHILD_DELAY_NANOSECONDS=100000000L",
  ]);

  await withHelperResourcesPath(resourcesPath, async () => {
    const store = new BatchAgentDiagnosticStore(applicationSupportDirectory);
    await expect(store.flush(1_000)).resolves.toBeUndefined();
    await expect(
      store.record({
        schemaVersion: 1,
        runId: "agent_run_complete_output",
        exitCode: 23,
        signal: "none",
        protocolStage: "turn_failed",
        failureClass: "unknown",
      }),
    ).resolves.toBeUndefined();
  });
});

async function compileHelper(
  helperPath: string,
  compilerArguments: readonly string[] = [],
): Promise<void> {
  await execFileAsync("xcrun", [
    "--sdk",
    "macosx",
    "clang",
    "-std=c11",
    "-O2",
    "-Wall",
    "-Wextra",
    "-Werror",
    ...compilerArguments,
    helperSourcePath,
    "-o",
    helperPath,
  ]);
  await chmod(helperPath, 0o755);
}

async function withHelperResourcesPath<T>(
  resourcesPath: string,
  operation: () => Promise<T>,
): Promise<T> {
  const mutableProcess = process as NodeJS.Process & { resourcesPath?: string };
  const previousDescriptor = Object.getOwnPropertyDescriptor(
    mutableProcess,
    "resourcesPath",
  );
  Object.defineProperty(mutableProcess, "resourcesPath", {
    configurable: true,
    value: resourcesPath,
  });
  try {
    return await operation();
  } finally {
    if (previousDescriptor === undefined) {
      Reflect.deleteProperty(mutableProcess, "resourcesPath");
    } else {
      Object.defineProperty(
        mutableProcess,
        "resourcesPath",
        previousDescriptor,
      );
    }
  }
}

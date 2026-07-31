import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { BatchAgentDiagnosticStore } from "../../src/main/batch-agent-diagnostic-store";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("record writes one bounded local failure document outside the Project", async () => {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-batch-diagnostic-")),
  );
  temporaryRoots.push(rootPath);
  const applicationSupportDirectory = join(rootPath, "Application Support");
  const store = new BatchAgentDiagnosticStore(applicationSupportDirectory, {
    now: () => new Date("2026-07-31T06:00:00.000Z"),
  });

  await store.record({
    schemaVersion: 1,
    runId: "agent_run_fixture",
    exitCode: 23,
    signal: "none",
    protocolStage: "turn_failed",
  });

  const diagnosticPath = join(
    applicationSupportDirectory,
    "runtime/diagnostics/latest-batch-agent-failure.v1.json",
  );
  expect(JSON.parse(await readFile(diagnosticPath, "utf8"))).toEqual({
    schemaVersion: 1,
    runId: "agent_run_fixture",
    recordedAt: "2026-07-31T06:00:00.000Z",
    exitCode: 23,
    signal: "none",
    protocolStage: "turn_failed",
  });
  expect((await stat(diagnosticPath)).mode & 0o777).toBe(0o600);
  expect(diagnosticPath.startsWith(applicationSupportDirectory)).toBe(true);
});

test("record rejects a diagnostic path that is already a symbolic link", async () => {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-batch-diagnostic-")),
  );
  temporaryRoots.push(rootPath);
  const applicationSupportDirectory = join(rootPath, "Application Support");
  const diagnosticDirectory = join(
    applicationSupportDirectory,
    "runtime/diagnostics",
  );
  const diagnosticPath = join(
    diagnosticDirectory,
    "latest-batch-agent-failure.v1.json",
  );
  const outsidePath = join(rootPath, "outside.json");
  await mkdir(diagnosticDirectory, { recursive: true });
  await writeFile(outsidePath, "PRIVATE_OUTSIDE_CONTENT", "utf8");
  await symlink(outsidePath, diagnosticPath);
  const store = new BatchAgentDiagnosticStore(applicationSupportDirectory);

  await expect(
    store.record({
      schemaVersion: 1,
      runId: "agent_run_fixture",
      exitCode: 23,
      signal: "none",
      protocolStage: "turn_failed",
    }),
  ).rejects.toThrow("unsafe");
  expect(await readFile(outsidePath, "utf8")).toBe("PRIVATE_OUTSIDE_CONTENT");
  expect((await lstat(diagnosticPath)).isSymbolicLink()).toBe(true);
});

test("the production sink absorbs a local persistence failure", async () => {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-batch-diagnostic-")),
  );
  temporaryRoots.push(rootPath);
  const applicationSupportDirectory = join(rootPath, "Application Support");
  const diagnosticDirectory = join(
    applicationSupportDirectory,
    "runtime/diagnostics",
  );
  const diagnosticPath = join(
    diagnosticDirectory,
    "latest-batch-agent-failure.v1.json",
  );
  await mkdir(diagnosticDirectory, { recursive: true });
  await symlink(join(rootPath, "outside.json"), diagnosticPath);
  const sink = new BatchAgentDiagnosticStore(
    applicationSupportDirectory,
  ).createSink();

  expect(() =>
    sink({
      schemaVersion: 1,
      runId: "agent_run_fixture",
      exitCode: 23,
      signal: "none",
      protocolStage: "turn_failed",
    }),
  ).not.toThrow();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect((await lstat(diagnosticPath)).isSymbolicLink()).toBe(true);
});

test("record rejects a linked diagnostic directory without chmodding its target", async () => {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-batch-diagnostic-")),
  );
  temporaryRoots.push(rootPath);
  const applicationSupportDirectory = join(rootPath, "Application Support");
  const runtimeDirectory = join(applicationSupportDirectory, "runtime");
  const diagnosticDirectory = join(runtimeDirectory, "diagnostics");
  const outsideDirectory = join(rootPath, "outside");
  await mkdir(runtimeDirectory, { recursive: true });
  await mkdir(outsideDirectory, { mode: 0o755 });
  await symlink(outsideDirectory, diagnosticDirectory);
  const store = new BatchAgentDiagnosticStore(applicationSupportDirectory);

  await expect(
    store.record({
      schemaVersion: 1,
      runId: "agent_run_fixture",
      exitCode: 23,
      signal: "none",
      protocolStage: "turn_failed",
    }),
  ).rejects.toThrow("unsafe");
  expect((await stat(outsideDirectory)).mode & 0o777).toBe(0o755);
});

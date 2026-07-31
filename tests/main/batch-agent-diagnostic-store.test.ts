import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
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

test("flush reports a failed diagnostic session initialization", async () => {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-batch-diagnostic-")),
  );
  temporaryRoots.push(rootPath);
  const missingApplicationSupportDirectory = join(
    rootPath,
    "Missing Application Support",
  );
  const store = new BatchAgentDiagnosticStore(
    missingApplicationSupportDirectory,
  );

  await expect(store.flush()).rejects.toMatchObject({
    code: "safe_delivery_fs.destination_invalid",
  });
});

test("record writes one bounded local failure document outside the Project", async () => {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-batch-diagnostic-")),
  );
  temporaryRoots.push(rootPath);
  const applicationSupportDirectory = join(rootPath, "Application Support");
  await mkdir(applicationSupportDirectory, { mode: 0o700 });
  const store = new BatchAgentDiagnosticStore(applicationSupportDirectory, {
    now: () => new Date("2026-07-31T06:00:00.000Z"),
  });

  await store.record({
    schemaVersion: 1,
    runId: "agent_run_fixture",
    exitCode: 23,
    signal: "none",
    protocolStage: "turn_failed",
    failureClass: "authentication",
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
    failureClass: "authentication",
  });
  expect((await stat(diagnosticPath)).mode & 0o777).toBe(0o600);
  const diagnosticDirectory = join(
    applicationSupportDirectory,
    "runtime/diagnostics",
  );
  expect((await stat(diagnosticDirectory)).mode & 0o777).toBe(0o700);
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
      failureClass: "unknown",
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.conflict" });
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
  const store = new BatchAgentDiagnosticStore(applicationSupportDirectory);
  const sink = store.createSink();

  expect(() =>
    sink({
      schemaVersion: 1,
      runId: "agent_run_fixture",
      exitCode: 23,
      signal: "none",
      protocolStage: "turn_failed",
      failureClass: "unknown",
    }),
  ).not.toThrow();
  await expect(
    store.record({
      schemaVersion: 1,
      runId: "agent_run_after_sink",
      exitCode: 24,
      signal: "none",
      protocolStage: "turn_failed",
      failureClass: "unknown",
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.conflict" });
  expect((await lstat(diagnosticPath)).isSymbolicLink()).toBe(true);
});

test("record rejects an existing diagnostic with another hard link", async () => {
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
  const outsidePath = join(rootPath, "outside-hard-link.json");
  await mkdir(diagnosticDirectory, { recursive: true });
  await writeFile(diagnosticPath, "ORIGINAL_DIAGNOSTIC", "utf8");
  await link(diagnosticPath, outsidePath);
  const store = new BatchAgentDiagnosticStore(applicationSupportDirectory);

  await expect(
    store.record({
      schemaVersion: 1,
      runId: "agent_run_fixture",
      exitCode: 23,
      signal: "none",
      protocolStage: "turn_failed",
      failureClass: "unknown",
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.conflict" });
  expect(await readFile(outsidePath, "utf8")).toBe("ORIGINAL_DIAGNOSTIC");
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
      failureClass: "unknown",
    }),
  ).rejects.toMatchObject({
    code: "safe_delivery_fs.destination_invalid",
  });
  expect((await stat(outsideDirectory)).mode & 0o777).toBe(0o755);
});

test("record never creates diagnostics through a linked runtime directory", async () => {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-batch-diagnostic-")),
  );
  temporaryRoots.push(rootPath);
  const applicationSupportDirectory = join(rootPath, "Application Support");
  const runtimeDirectory = join(applicationSupportDirectory, "runtime");
  const outsideDirectory = join(rootPath, "outside");
  await mkdir(applicationSupportDirectory, { recursive: true });
  await mkdir(outsideDirectory);
  await symlink(outsideDirectory, runtimeDirectory, "dir");
  const store = new BatchAgentDiagnosticStore(applicationSupportDirectory);

  await expect(
    store.record({
      schemaVersion: 1,
      runId: "agent_run_fixture",
      exitCode: 23,
      signal: "none",
      protocolStage: "turn_failed",
      failureClass: "unknown",
    }),
  ).rejects.toThrow();
  await expect(
    lstat(join(outsideDirectory, "diagnostics")),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

test("startup recovery removes a linked pending name without truncating its external inode", async () => {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-batch-diagnostic-")),
  );
  temporaryRoots.push(rootPath);
  const applicationSupportDirectory = join(rootPath, "Application Support");
  const diagnosticDirectory = join(
    applicationSupportDirectory,
    "runtime/diagnostics",
  );
  const pendingPath = join(
    diagnosticDirectory,
    ".latest-batch-agent-failure.pending-v1",
  );
  const outsidePath = join(rootPath, "interrupted-hard-link.json");
  await mkdir(diagnosticDirectory, { recursive: true });
  await writeFile(pendingPath, "PRIVATE_INTERRUPTED_DIAGNOSTIC", "utf8");
  await link(pendingPath, outsidePath);

  const store = new BatchAgentDiagnosticStore(applicationSupportDirectory);
  await store.flush();

  await expect(lstat(pendingPath)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(outsidePath, "utf8")).toBe(
    "PRIVATE_INTERRUPTED_DIAGNOSTIC",
  );
});

test("startup recovery unlinks its pending name without mutating a held inode", async () => {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-batch-diagnostic-")),
  );
  temporaryRoots.push(rootPath);
  const applicationSupportDirectory = join(rootPath, "Application Support");
  const diagnosticDirectory = join(
    applicationSupportDirectory,
    "runtime/diagnostics",
  );
  const pendingPath = join(
    diagnosticDirectory,
    ".latest-batch-agent-failure.pending-v1",
  );
  const contents = "PRIVATE_INTERRUPTED_DIAGNOSTIC";
  await mkdir(diagnosticDirectory, { recursive: true });
  await writeFile(pendingPath, contents, "utf8");
  const held = await open(pendingPath, "r");
  try {
    const store = new BatchAgentDiagnosticStore(applicationSupportDirectory);
    await store.flush();

    await expect(lstat(pendingPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(held.readFile({ encoding: "utf8" })).resolves.toBe(contents);
  } finally {
    await held.close();
  }
});

test("an older Store instance cannot overwrite a newer same-millisecond diagnostic", async () => {
  const rootPath = await realpath(
    await mkdtemp(join(tmpdir(), "static-comic-batch-diagnostic-")),
  );
  temporaryRoots.push(rootPath);
  const applicationSupportDirectory = join(rootPath, "Application Support");
  await mkdir(applicationSupportDirectory, { mode: 0o700 });
  const older = new BatchAgentDiagnosticStore(applicationSupportDirectory, {
    now: () => new Date("2026-07-31T06:00:00.000Z"),
  });
  await older.flush();
  const newer = new BatchAgentDiagnosticStore(applicationSupportDirectory, {
    now: () => new Date("2026-07-31T06:00:00.000Z"),
  });
  await newer.flush();

  await newer.record({
    schemaVersion: 1,
    runId: "agent_run_newer",
    exitCode: 24,
    signal: "none",
    protocolStage: "turn_failed",
    failureClass: "unknown",
  });
  await older.record({
    schemaVersion: 1,
    runId: "agent_run_older",
    exitCode: 23,
    signal: "none",
    protocolStage: "turn_failed",
    failureClass: "unknown",
  });

  const latest = JSON.parse(
    await readFile(
      join(
        applicationSupportDirectory,
        "runtime/diagnostics/latest-batch-agent-failure.v1.json",
      ),
      "utf8",
    ),
  ) as { runId: string };
  expect(latest.runId).toBe("agent_run_newer");
});

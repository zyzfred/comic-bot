import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, test } from "vitest";

const browserContract = "tests/images/jimeng-browser-adapter.test.ts";
const execFileAsync = promisify(execFile);
const fakeHangingProcessTreePath = fileURLToPath(
  new URL("../fixtures/fake-hanging-process-tree.mjs", import.meta.url),
);
const fakeRunnerMarkerPath = fileURLToPath(
  new URL("../fixtures/fake-test-runner-marker.mjs", import.meta.url),
);
const testRunnerPath = fileURLToPath(
  new URL("../../scripts/run-tests.mjs", import.meta.url),
);
const temporaryRoots: string[] = [];
const emergencyPids = new Set<number>();

interface TestCommandPlan {
  mode: "browser" | "default" | "desktop-safe" | "watch";
  timeoutMs: number | null;
  vitestArgs: string[];
}

afterEach(async () => {
  for (const pid of emergencyPids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // The bounded runner normally reaps both processes before this fallback.
    }
  }
  emergencyPids.clear();
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((rootPath) => rm(rootPath, { recursive: true, force: true })),
  );
});

describe("desktop-safe test command policy", () => {
  test("projects browser-safe behavior through the public package commands", async () => {
    const [ordinary, watch, desktopSafe, browser] = await Promise.all([
      inspectPackageCommand("test"),
      inspectPackageCommand("test:watch"),
      inspectPackageCommand("test:desktop-safe"),
      inspectPackageCommand("test:browser"),
    ]);

    expect({ ordinary, watch, desktopSafe, browser }).toEqual({
      ordinary: {
        mode: "default",
        timeoutMs: null,
        vitestArgs: [
          "run",
          "--maxWorkers=4",
          "--exclude",
          browserContract,
        ],
      },
      watch: {
        mode: "watch",
        timeoutMs: null,
        vitestArgs: ["watch", "--exclude", browserContract],
      },
      desktopSafe: {
        mode: "desktop-safe",
        timeoutMs: 1_800_000,
        vitestArgs: [
          "run",
          "--maxWorkers=1",
          "--exclude",
          browserContract,
        ],
      },
      browser: {
        mode: "browser",
        timeoutMs: null,
        vitestArgs: ["run", "--maxWorkers=1", browserContract],
      },
    });
  });

  test("does not let the ordinary package command opt into browser mode", async () => {
    const result = await runPackageCommand("test", [
      "--mode=browser",
      "--print-plan",
    ]);

    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).not.toContain('"mode":"browser"');
  });

  test("the bounded command times out and reaps its owned process group", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-test-command-"));
    temporaryRoots.push(rootPath);
    const leaderPidPath = join(rootPath, "leader.pid");
    const descendantPidPath = join(rootPath, "descendant.pid");

    const exitCode = await runCommand(
      process.execPath,
      [
        testRunnerPath,
        "--mode=desktop-safe",
        `--internal-runner-entry=${fakeHangingProcessTreePath}`,
        "--internal-timeout-ms=500",
      ],
      {
        ...process.env,
        NODE_ENV: "test",
        STATIC_COMIC_TEST_DESCENDANT_PID_PATH: descendantPidPath,
        STATIC_COMIC_TEST_LEADER_PID_PATH: leaderPidPath,
      },
    );

    expect(exitCode).toBe(124);
    const [leaderPid, descendantPid] = await Promise.all([
      readPid(leaderPidPath),
      readPid(descendantPidPath),
    ]);
    emergencyPids.add(leaderPid);
    emergencyPids.add(descendantPid);
    expect(await eventuallyProcessGone(leaderPid)).toBe(true);
    expect(await eventuallyProcessGone(descendantPid)).toBe(true);
  });

  test("the total deadline covers preparation and prevents the test runner from starting", async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-test-preparation-"));
    temporaryRoots.push(rootPath);
    const leaderPidPath = join(rootPath, "preparation-leader.pid");
    const descendantPidPath = join(rootPath, "preparation-descendant.pid");
    const runnerStartedPath = join(rootPath, "runner-started");

    const exitCode = await runCommand(
      "pnpm",
      [
        "run",
        "test:desktop-safe",
        "--",
        `--internal-preparation-entry=${fakeHangingProcessTreePath}`,
        `--internal-runner-entry=${fakeRunnerMarkerPath}`,
        "--internal-timeout-ms=500",
      ],
      {
        ...process.env,
        NODE_ENV: "test",
        STATIC_COMIC_TEST_DESCENDANT_PID_PATH: descendantPidPath,
        STATIC_COMIC_TEST_LEADER_PID_PATH: leaderPidPath,
        STATIC_COMIC_TEST_RUNNER_STARTED_PATH: runnerStartedPath,
      },
    );

    expect(exitCode).toBe(124);
    const [leaderPid, descendantPid] = await Promise.all([
      readPid(leaderPidPath),
      readPid(descendantPidPath),
    ]);
    emergencyPids.add(leaderPid);
    emergencyPids.add(descendantPid);
    expect(await eventuallyProcessGone(leaderPid)).toBe(true);
    expect(await eventuallyProcessGone(descendantPid)).toBe(true);
    expect(await fileExists(runnerStartedPath)).toBe(false);
  });
});

async function inspectPackageCommand(
  scriptName: string,
): Promise<TestCommandPlan> {
  const { stdout } = await execFileAsync(
    "pnpm",
    ["run", scriptName, "--", "--print-plan"],
    {
      cwd: new URL("../..", import.meta.url),
      encoding: "utf8",
    },
  );
  const prefix = "STATIC_COMIC_TEST_PLAN=";
  const planLine = stdout
    .split("\n")
    .find((line) => line.startsWith(prefix));
  if (planLine === undefined) {
    throw new Error(`Missing test plan for ${scriptName}`);
  }
  return JSON.parse(planLine.slice(prefix.length)) as TestCommandPlan;
}

async function runPackageCommand(
  scriptName: string,
  args: string[],
): Promise<{ exitCode: number | null; stdout: string }> {
  try {
    const { stdout } = await execFileAsync(
      "pnpm",
      ["run", scriptName, "--", ...args],
      {
        cwd: new URL("../..", import.meta.url),
        encoding: "utf8",
      },
    );
    return { exitCode: 0, stdout };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stdout?: string };
    return {
      exitCode: typeof failure.code === "number" ? failure.code : null,
      stdout: failure.stdout ?? "",
    };
  }
}

function runCommand(
  executable: string,
  args: string[],
  environment: NodeJS.ProcessEnv,
): Promise<number | null> {
  return new Promise((resolveExitCode) => {
    const child = spawn(executable, args, {
      env: environment,
      stdio: "ignore",
    });
    child.once("error", () => resolveExitCode(null));
    child.once("close", (exitCode) => resolveExitCode(exitCode));
  });
}

async function readPid(path: string): Promise<number> {
  return Number.parseInt(await readFile(path, "utf8"), 10);
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await readFile(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

async function eventuallyProcessGone(pid: number): Promise<boolean> {
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline) {
    if (!processExists(pid)) {
      return true;
    }
    await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 10));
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

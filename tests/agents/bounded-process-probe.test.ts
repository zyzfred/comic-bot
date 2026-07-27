import { copyFile, mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { runBoundedProcessProbe } from "../../src/agents/bounded-process-probe";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) =>
      rm(path, { recursive: true, force: true })
    )
  );
});

test("a successful probe cannot leave its owned background process alive", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bounded-probe-"));
  temporaryRoots.push(rootPath);
  const fixtureDirectory = join(rootPath, "successful-background-child");
  await mkdir(fixtureDirectory);
  const fixturePath = join(fixtureDirectory, "kimi");
  await copyFile("tests/fixtures/fake-agent-cli", fixturePath);

  const result = await runBoundedProcessProbe({
    executable: process.execPath,
    args: [fixturePath, "--version"],
    environment: { PATH: "/usr/bin:/bin" },
    workingDirectory: rootPath,
    timeoutMs: 2_000,
    outputLimitBytes: 64 * 1024
  });
  const descendantPid = Number.parseInt(
    await readFile(join(fixtureDirectory, "probe-descendant.pid"), "utf8"),
    10
  );

  try {
    expect(result).toEqual({
      status: "completed",
      exitCode: 0,
      output: "0.21.1\n"
    });
    expect(processExists(descendantPid)).toBe(false);
  } finally {
    if (processExists(descendantPid)) {
      process.kill(descendantPid, "SIGKILL");
    }
  }
});

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

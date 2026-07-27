import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import { startPtySession } from "../../src/agents/pty-session";

const fixturePath = fileURLToPath(
  new URL("../fixtures/fake-interactive-agent.mjs", import.meta.url)
);

test("a PTY session accepts input and redacts streamed secret output before observers see it", async () => {
  const sentinel = "ticket-02-secret-crossing-chunks";
  let visibleOutput = "";
  const session = startPtySession(
    {
      executable: process.execPath,
      args: [fixturePath, "interactive"],
      cwd: process.cwd(),
      environment: {
        PATH: process.env.PATH ?? "",
        STATIC_COMIC_FIXTURE_SECRET: sentinel
      },
      redactionValues: [sentinel],
      columns: 80,
      rows: 24
    },
    {
      onData: (chunk) => {
        visibleOutput += chunk;
      }
    }
  );

  await eventually(() => visibleOutput.includes("READY"));
  session.write("PING\r");
  await eventually(() => visibleOutput.includes("PONG"));
  session.write("ECHO_SECRET\r");
  await eventually(() => visibleOutput.includes("[\u5df2隐藏]"));
  session.write("SPAWN_CHILD\r");
  await eventually(() => /CHILD_PID \d+/u.test(visibleOutput));
  const childPid = Number(visibleOutput.match(/CHILD_PID (\d+)/u)?.[1]);

  expect(visibleOutput).not.toContain(sentinel);
  try {
    await session.cancel();
    await expect(session.completed).resolves.toMatchObject({
      reason: "cancelled"
    });
    await eventually(() => !processIsAlive(childPid));
  } finally {
    if (processIsAlive(childPid)) {
      process.kill(childPid, "SIGKILL");
    }
  }
});

test("a normally exiting PTY leader cannot leave its owned background process alive", async () => {
  let visibleOutput = "";
  const session = startPtySession(
    {
      executable: process.execPath,
      args: [fixturePath, "interactive"],
      cwd: process.cwd(),
      environment: { PATH: process.env.PATH ?? "" },
      redactionValues: [],
      columns: 80,
      rows: 24
    },
    {
      onData: (chunk) => {
        visibleOutput += chunk;
      }
    }
  );

  await eventually(() => visibleOutput.includes("READY"));
  session.write("SPAWN_CHILD_AND_EXIT\r");
  await eventually(() => /CHILD_PID \d+/u.test(visibleOutput));
  const childPid = Number(visibleOutput.match(/CHILD_PID (\d+)/u)?.[1]);

  try {
    await expect(session.completed).resolves.toMatchObject({
      reason: "exited",
      exitCode: 0
    });
    await eventually(() => !processIsAlive(childPid));
  } finally {
    if (processIsAlive(childPid)) {
      process.kill(childPid, "SIGKILL");
    }
  }
});

function processIsAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function eventually(assertion: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (assertion()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  expect(assertion()).toBe(true);
}

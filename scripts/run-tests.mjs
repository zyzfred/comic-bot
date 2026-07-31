import { spawn } from "node:child_process";
import { resolve } from "node:path";

const browserContract = "tests/images/jimeng-browser-adapter.test.ts";
const desktopSafeTimeoutMs = 30 * 60 * 1_000;
const planPrefix = "STATIC_COMIC_TEST_PLAN=";
const supportedModes = new Set(["browser", "default", "desktop-safe", "watch"]);
const rawArguments = process.argv
  .slice(2)
  .filter((argument) => argument !== "--");
const modeArguments = rawArguments.filter((argument) =>
  argument.startsWith("--mode="),
);
if (modeArguments.length > 1) {
  throw new Error("Only one test mode can be selected");
}
const mode = modeArguments[0]?.slice("--mode=".length) ?? "default";
if (!supportedModes.has(mode)) {
  throw new Error(`Unsupported test mode: ${mode}`);
}
const printPlan = rawArguments.includes("--print-plan");
const internalRunnerEntry = readInternalArgument(
  rawArguments,
  "--internal-runner-entry=",
);
const internalPreparationEntry = readInternalArgument(
  rawArguments,
  "--internal-preparation-entry=",
);
const internalTimeout = readInternalArgument(
  rawArguments,
  "--internal-timeout-ms=",
);
if (
  (internalRunnerEntry !== undefined ||
    internalPreparationEntry !== undefined ||
    internalTimeout !== undefined) &&
  process.env.NODE_ENV !== "test"
) {
  throw new Error("Internal test-runner overrides require NODE_ENV=test");
}
const requestedTests = rawArguments.filter(
  (argument) =>
    !argument.startsWith("--mode=") &&
    !argument.startsWith("--internal-runner-entry=") &&
    !argument.startsWith("--internal-preparation-entry=") &&
    !argument.startsWith("--internal-timeout-ms=") &&
    argument !== "--print-plan",
);
const plan = createTestPlan(mode, requestedTests);

if (printPlan) {
  console.log(`${planPrefix}${JSON.stringify(plan)}`);
} else {
  const runnerEntry =
    internalRunnerEntry ?? resolve("node_modules/vitest/vitest.mjs");
  const workerEntry = resolve("scripts/run-tests-worker.mjs");
  const timeoutMs =
    internalTimeout === undefined
      ? plan.timeoutMs
      : parsePositiveInteger(internalTimeout, "internal timeout");
  const exitCode = await runOwnedProcess(
    workerEntry,
    [runnerEntry, internalPreparationEntry ?? "", ...plan.vitestArgs],
    timeoutMs,
  );
  if (exitCode === 124) {
    console.error(`Test command exceeded ${timeoutMs} ms.`);
  }
  process.exitCode = exitCode;
}

function createTestPlan(mode, requestedTests) {
  const hasExplicitWorkerLimit = requestedTests.some(
    (argument) =>
      argument === "--maxWorkers" || argument.startsWith("--maxWorkers="),
  );

  if (
    (mode === "browser" || mode === "desktop-safe") &&
    hasExplicitWorkerLimit
  ) {
    throw new Error(`${mode} mode owns its single-worker limit`);
  }

  if (mode === "watch") {
    return {
      mode,
      timeoutMs: null,
      vitestArgs: ["watch", "--exclude", browserContract, ...requestedTests],
    };
  }

  if (mode === "browser") {
    return {
      mode,
      timeoutMs: null,
      vitestArgs: ["run", "--maxWorkers=1", browserContract, ...requestedTests],
    };
  }

  if (mode === "desktop-safe") {
    return {
      mode,
      timeoutMs: desktopSafeTimeoutMs,
      vitestArgs: [
        "run",
        "--maxWorkers=1",
        "--exclude",
        browserContract,
        ...requestedTests,
      ],
    };
  }

  const workerLimit = hasExplicitWorkerLimit ? [] : ["--maxWorkers=4"];
  return {
    mode,
    timeoutMs: null,
    vitestArgs: [
      "run",
      ...workerLimit,
      "--exclude",
      browserContract,
      ...requestedTests,
    ],
  };
}

function readInternalArgument(argumentsList, prefix) {
  const matches = argumentsList.filter((argument) => argument.startsWith(prefix));
  if (matches.length > 1) {
    throw new Error(`Only one ${prefix} override can be selected`);
  }
  return matches[0]?.slice(prefix.length);
}

function parsePositiveInteger(value, label) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return parsed;
}

function runOwnedProcess(entry, args, timeoutMs) {
  return new Promise((resolveExitCode) => {
    const ownsProcessGroup = process.platform !== "win32";
    const timeoutDeadline =
      timeoutMs === null ? null : Date.now() + timeoutMs;
    let child;
    try {
      child = spawn(process.execPath, [entry, ...args], {
        cwd: process.cwd(),
        detached: ownsProcessGroup,
        env: process.env,
        shell: false,
        stdio: "inherit",
      });
    } catch {
      resolveExitCode(1);
      return;
    }

    let requestedExitCode = null;
    let timeout;
    let settled = false;

    const requestStop = (exitCode) => {
      if (requestedExitCode !== null) {
        return;
      }
      requestedExitCode = exitCode;
      terminateOwnedProcess(child, ownsProcessGroup);
    };
    const onInterrupt = () => requestStop(130);
    const onTerminate = () => requestStop(143);
    process.once("SIGINT", onInterrupt);
    process.once("SIGTERM", onTerminate);

    const settle = async (exitCode) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeout !== undefined) {
        clearTimeout(timeout);
      }
      process.removeListener("SIGINT", onInterrupt);
      process.removeListener("SIGTERM", onTerminate);
      if (ownsProcessGroup && child.pid !== undefined) {
        terminateOwnedProcess(child, true);
        const processGroupStopped = await waitForProcessGroupExit(child.pid);
        if (!processGroupStopped) {
          console.error("Unable to confirm that the owned test process group stopped.");
          resolveExitCode(1);
          return;
        }
      }
      resolveExitCode(requestedExitCode ?? exitCode ?? 1);
    };

    child.once("error", () => {
      void settle(1);
    });
    child.once("exit", () => {
      if (ownsProcessGroup) {
        terminateOwnedProcess(child, true);
      }
    });
    child.once("close", (exitCode) => {
      void settle(exitCode);
    });
    if (timeoutDeadline !== null) {
      timeout = setTimeout(
        () => requestStop(124),
        Math.max(0, timeoutDeadline - Date.now()),
      );
    }
  });
}

function terminateOwnedProcess(child, ownsProcessGroup) {
  try {
    if (ownsProcessGroup && child.pid !== undefined) {
      process.kill(-child.pid, "SIGKILL");
      return;
    }
    child.kill("SIGKILL");
  } catch {
    // ESRCH means the owned process or group has already exited.
  }
}

async function waitForProcessGroupExit(processGroupId) {
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline && processGroupExists(processGroupId)) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
  }
  return !processGroupExists(processGroupId);
}

function processGroupExists(processGroupId) {
  try {
    process.kill(-processGroupId, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

import { spawn } from "node:child_process";

import { buildSafeDeliveryFileSystem } from "./build-safe-delivery-fs.mjs";

const [runnerEntry, preparationEntry, ...runnerArgs] = process.argv.slice(2);

if (runnerEntry === undefined || runnerEntry.length === 0) {
  throw new Error("The test worker requires a runner entry");
}
if (preparationEntry !== undefined && preparationEntry.length > 0) {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Internal preparation overrides require NODE_ENV=test");
  }
  const preparationExitCode = await runNodeProcess(preparationEntry, []);
  if (preparationExitCode !== 0) {
    process.exitCode = preparationExitCode;
  } else {
    process.exitCode = await runNodeProcess(runnerEntry, runnerArgs);
  }
} else {
  await buildSafeDeliveryFileSystem();
  process.exitCode = await runNodeProcess(runnerEntry, runnerArgs);
}

function runNodeProcess(entry, args) {
  return new Promise((resolveExitCode) => {
    const child = spawn(process.execPath, [entry, ...args], {
      cwd: process.cwd(),
      env: process.env,
      shell: false,
      stdio: "inherit",
    });
    child.once("error", () => resolveExitCode(1));
    child.once("close", (exitCode) => resolveExitCode(exitCode ?? 1));
  });
}

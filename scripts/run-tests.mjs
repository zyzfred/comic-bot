import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { buildSafeDeliveryFileSystem } from "./build-safe-delivery-fs.mjs";

await buildSafeDeliveryFileSystem();

const requestedTests = process.argv.slice(2).filter((argument) => argument !== "--");
const vitestEntry = resolve("node_modules/vitest/vitest.mjs");
const hasExplicitWorkerLimit = requestedTests.some(
  (argument) =>
    argument === "--maxWorkers" || argument.startsWith("--maxWorkers="),
);
// Media integration tests launch Chrome and audio subprocesses. Capping the
// full-suite fan-out keeps their real deadline assertions about product code,
// instead of turning host scheduler saturation into random test failures.
const workerLimit = hasExplicitWorkerLimit ? [] : ["--maxWorkers=4"];
const result = spawnSync(process.execPath, [
  vitestEntry,
  "run",
  ...workerLimit,
  ...requestedTests,
], {
  stdio: "inherit"
});

process.exitCode = result.status ?? 1;

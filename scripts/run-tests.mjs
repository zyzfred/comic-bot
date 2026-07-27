import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const requestedTests = process.argv.slice(2).filter((argument) => argument !== "--");
const vitestEntry = resolve("node_modules/vitest/vitest.mjs");
const result = spawnSync(process.execPath, [vitestEntry, "run", ...requestedTests], {
  stdio: "inherit"
});

process.exitCode = result.status ?? 1;

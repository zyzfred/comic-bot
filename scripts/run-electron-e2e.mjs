import { spawnSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

const testDirectory = resolve("tests/e2e");
const playwrightEntry = resolve("node_modules/@playwright/test/cli.js");
const configPath = resolve("playwright.electron.config.ts");
const specifications = (await readdir(testDirectory))
  .filter((fileName) => fileName.endsWith(".spec.ts"))
  .sort((left, right) => left.localeCompare(right, "en"));

if (specifications.length === 0) {
  throw new Error("No Electron E2E specifications were found.");
}

for (const specification of specifications) {
  // Electron journeys own utility and PTY descendants. A fresh Playwright
  // driver per spec prevents completed process trees from contaminating the
  // next independent application launch.
  const result = spawnSync(
    process.execPath,
    [
      playwrightEntry,
      "test",
      `--config=${configPath}`,
      join(testDirectory, specification)
    ],
    { stdio: "inherit" }
  );

  if (result.error !== undefined) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    break;
  }
}

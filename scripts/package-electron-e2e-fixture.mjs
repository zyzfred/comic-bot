import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { api, utils } from "@electron-forge/core";
import { createJiti } from "jiti";

const releaseAsarPath = resolve(
  "out/静态漫工作台-darwin-arm64/静态漫工作台.app/Contents/Resources/app.asar",
);
const projectDirectory = resolve(".");
const jiti = createJiti(import.meta.url);

const before = await sha256(releaseAsarPath);
const fixtureModule = await jiti.import(
  resolve("forge.e2e.config.ts"),
);
utils.registerForgeConfigForDirectory(projectDirectory, fixtureModule.default);
try {
  await api.package({
    dir: projectDirectory,
    interactive: false,
    platform: "darwin",
    arch: "arm64",
  });
} finally {
  utils.unregisterForgeConfigForDirectory(projectDirectory);
}
const after = await sha256(releaseAsarPath);
if (after !== before) {
  throw new Error("Fixture packaging modified the release app.asar.");
}

async function sha256(path) {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

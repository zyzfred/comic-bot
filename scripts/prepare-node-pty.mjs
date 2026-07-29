import { access, chmod, readdir } from "node:fs/promises";
import { join } from "node:path";

import { buildSafeDeliveryFileSystem } from "./build-safe-delivery-fs.mjs";

if (process.platform !== "win32") {
  const prebuildsPath = join("node_modules", "node-pty", "prebuilds");
  const prebuildDirectories = await readdir(prebuildsPath, {
    withFileTypes: true
  }).catch(() => []);
  const candidates = [
    ...prebuildDirectories
      .filter(
        (entry) =>
          entry.isDirectory() && entry.name.startsWith(`${process.platform}-`)
      )
      .map((entry) => join(prebuildsPath, entry.name, "spawn-helper")),
    join("node_modules", "node-pty", "build", "Release", "spawn-helper")
  ];
  let prepared = false;
  for (const candidate of candidates) {
    try {
      await access(candidate);
      await chmod(candidate, 0o755);
      prepared = true;
    } catch {
      // A package contains either a compatible prebuild or a local build.
    }
  }
  if (!prepared) {
    throw new Error("node-pty spawn-helper is missing for this platform.");
  }
}

await buildSafeDeliveryFileSystem();

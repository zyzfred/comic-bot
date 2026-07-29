import { spawn } from "node:child_process";
import { chmod, mkdir, rename, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = join(
  repositoryRoot,
  "native",
  "darwin-safe-delivery-fs.c",
);
const outputPath = join(
  repositoryRoot,
  ".native-build",
  "static-comic-safe-delivery-fs",
);

export async function buildSafeDeliveryFileSystem() {
  if (process.platform !== "darwin") {
    throw new Error("The Delivery file-system helper requires macOS.");
  }
  const [source, output] = await Promise.all([
    stat(sourcePath),
    stat(outputPath).catch(() => undefined),
  ]);
  if (output !== undefined && output.mtimeMs >= source.mtimeMs) {
    await chmod(outputPath, 0o755);
    return outputPath;
  }

  await mkdir(dirname(outputPath), { recursive: true, mode: 0o700 });
  const temporaryPath = `${outputPath}.building-${process.pid}`;
  await run("xcrun", [
    "--sdk",
    "macosx",
    "clang",
    "-std=c11",
    "-O2",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-Wno-deprecated-declarations",
    "-mmacosx-version-min=12.0",
    sourcePath,
    "-o",
    temporaryPath,
  ]);
  await chmod(temporaryPath, 0o755);
  await rename(temporaryPath, outputPath);
  return outputPath;
}

async function run(command, args) {
  await new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd: repositoryRoot,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 64 * 1024) stderr += chunk;
    });
    child.once("error", rejectRun);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolveRun();
        return;
      }
      rejectRun(
        new Error(
          `Unable to build the Delivery file-system helper (${String(
            signal ?? code,
          )}).\n${stderr.slice(0, 64 * 1024)}`,
        ),
      );
    });
  });
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await buildSafeDeliveryFileSystem();
}

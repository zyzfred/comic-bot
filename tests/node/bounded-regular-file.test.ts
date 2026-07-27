import { execFile } from "node:child_process";
import { constants as fileSystemConstants } from "node:fs";
import { link, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, expect, test } from "vitest";

import {
  BoundedRegularFileProblem,
  readBoundedRegularFileUtf8
} from "../../src/node/bounded-regular-file";

const execFileAsync = promisify(execFile);
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((rootPath) =>
      rm(rootPath, { recursive: true, force: true })
    )
  );
});

test("single-link enforcement is opt-in for stable hard-linked files", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bounded-file-"));
  temporaryRoots.push(rootPath);
  const sourcePath = join(rootPath, "source.json");
  const hardLinkPath = join(rootPath, "backup.json");
  await writeFile(sourcePath, '{"portable":true}\n');
  await link(sourcePath, hardLinkPath);

  await expect(
    readBoundedRegularFileUtf8(hardLinkPath, 1_024)
  ).resolves.toBe('{"portable":true}\n');
  await expect(
    readBoundedRegularFileUtf8(hardLinkPath, 1_024, {
      requireSingleLink: true
    })
  ).rejects.toEqual(
    expect.objectContaining<Partial<BoundedRegularFileProblem>>({
      reason: "not_regular"
    })
  );
});

test.skipIf(process.platform === "win32")(
  "a named pipe is rejected without waiting for a writer",
  async () => {
    const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bounded-file-"));
    temporaryRoots.push(rootPath);
    const pipePath = join(rootPath, "config.json");
    await execFileAsync("mkfifo", [pipePath]);

    let settled = false;
    let rescue: Promise<void> | null = null;
    const startedAt = Date.now();
    const rescueTimer = setTimeout(() => {
      if (settled) {
        return;
      }
      rescue = open(pipePath, fileSystemConstants.O_WRONLY).then(
        async (handle) => handle.close()
      );
    }, 250);

    try {
      await expect(
        readBoundedRegularFileUtf8(pipePath, 1_024).finally(() => {
          settled = true;
        })
      ).rejects.toEqual(
        expect.objectContaining<Partial<BoundedRegularFileProblem>>({
          reason: "not_regular"
        })
      );
      expect(Date.now() - startedAt).toBeLessThan(125);
    } finally {
      clearTimeout(rescueTimer);
      await rescue;
    }
  }
);

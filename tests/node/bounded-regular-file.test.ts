import { execFile } from "node:child_process";
import { constants as fileSystemConstants } from "node:fs";
import { link, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, expect, test } from "vitest";

import {
  BoundedRegularFileProblem,
  inspectBoundedRegularFileIdentity,
  readBoundedRegularFileBytesWithIdentity,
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

test("bounded reads expose the exact stable file identity used for their bytes", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-bounded-file-"));
  temporaryRoots.push(rootPath);
  const path = join(rootPath, "candidate.png");
  await writeFile(path, "first");

  const read = await readBoundedRegularFileBytesWithIdentity(path, 1_024, {
    requireSingleLink: true
  });
  const inspected = await inspectBoundedRegularFileIdentity(path, 1_024, {
    requireSingleLink: true
  });

  expect(read.bytes.toString("utf8")).toBe("first");
  expect(read.identity).toEqual(inspected);
  expect(read.identity).toMatchObject({ size: 5n, hardLinkCount: 1n });

  await writeFile(path, "second!");
  await expect(
    inspectBoundedRegularFileIdentity(path, 1_024, {
      requireSingleLink: true
    })
  ).resolves.toEqual(
    expect.objectContaining({
      device: read.identity.device,
      inode: read.identity.inode,
      size: 7n,
      hardLinkCount: 1n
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

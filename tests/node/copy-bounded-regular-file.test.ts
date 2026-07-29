import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { copyBoundedRegularFile } from "../../src/node/copy-bounded-regular-file";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((path) =>
      rm(path, { recursive: true, force: true }),
    ),
  );
});

test("copies a large regular file through a bounded stream and proves its identity", async () => {
  const root = await mkdtemp(join(tmpdir(), "static-comic-copy-bounded-"));
  temporaryRoots.push(root);
  const sourcePath = join(root, "rough-mix.wav");
  const destinationPath = join(root, "staged-rough-mix.wav");
  const bytes = Buffer.alloc(3 * 1024 * 1024 + 37, 0x5a);
  const expectedSha256 = sha256(bytes);
  await writeFile(sourcePath, bytes, { mode: 0o600 });

  const copied = await copyBoundedRegularFile({
    sourcePath,
    destinationPath,
    expectedBytes: bytes.byteLength,
    expectedSha256,
    maximumBytes: 4 * 1024 * 1024,
  });

  expect(copied).toEqual({
    byteLength: bytes.byteLength,
    sha256: expectedSha256,
  });
  expect(await readFile(destinationPath)).toEqual(bytes);
});

test("refuses to stage a symbolic-link input", async () => {
  const root = await mkdtemp(join(tmpdir(), "static-comic-copy-symlink-"));
  temporaryRoots.push(root);
  const targetPath = join(root, "target.wav");
  const sourcePath = join(root, "rough-mix.wav");
  const destinationPath = join(root, "staged-rough-mix.wav");
  const bytes = Buffer.from("not a trusted Project file", "utf8");
  await writeFile(targetPath, bytes, { mode: 0o600 });
  await symlink(targetPath, sourcePath);

  await expect(
    copyBoundedRegularFile({
      sourcePath,
      destinationPath,
      expectedBytes: bytes.byteLength,
      expectedSha256: sha256(bytes),
      maximumBytes: 1024,
    }),
  ).rejects.toMatchObject({ code: "copy_bounded.source_invalid" });
  await expect(readFile(destinationPath)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("retains a replacement when its destination path changes before verification", async () => {
  const root = await mkdtemp(join(tmpdir(), "static-comic-copy-replaced-"));
  temporaryRoots.push(root);
  const sourcePath = join(root, "rough-mix.wav");
  const destinationPath = join(root, "staged-rough-mix.wav");
  const displacedPath = join(root, "displaced-staged-rough-mix.wav");
  const sourceBytes = Buffer.from("trusted Project media", "utf8");
  const replacementBytes = Buffer.from("concurrent replacement", "utf8");
  await writeFile(sourcePath, sourceBytes, { mode: 0o600 });

  await expect(
    copyBoundedRegularFile({
      sourcePath,
      destinationPath,
      expectedBytes: sourceBytes.byteLength,
      expectedSha256: sha256(sourceBytes),
      maximumBytes: 1024,
      beforePathVerification: async () => {
        await rename(destinationPath, displacedPath);
        await writeFile(destinationPath, replacementBytes, { mode: 0o600 });
      },
    }),
  ).rejects.toMatchObject({ code: "copy_bounded.source_invalid" });

  expect(await readFile(destinationPath)).toEqual(replacementBytes);
  expect(await readFile(displacedPath)).toEqual(sourceBytes);
});

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

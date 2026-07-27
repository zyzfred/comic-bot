import { constants as fileSystemConstants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";

export type BoundedRegularFileProblemReason =
  | "changed"
  | "missing"
  | "not_regular"
  | "symlink"
  | "too_large"
  | "unavailable";

export class BoundedRegularFileProblem extends Error {
  constructor(
    readonly reason: BoundedRegularFileProblemReason,
    options?: ErrorOptions
  ) {
    super(reason, options);
    this.name = "BoundedRegularFileProblem";
  }
}

interface FileSnapshot {
  changedAtNanoseconds: bigint;
  device: bigint;
  inode: bigint;
  modifiedAtNanoseconds: bigint;
  size: bigint;
}

const readChunkBytes = 64 * 1024;

export async function readBoundedRegularFileUtf8(
  path: string,
  maximumBytes: number
): Promise<string> {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 0) {
    throw new RangeError("maximumBytes must be a non-negative safe integer.");
  }

  const handle = await openWithoutFollowing(path);
  let snapshot: FileSnapshot;
  let contents: string;
  try {
    const openedMetadata = await handle.stat({ bigint: true });
    if (!openedMetadata.isFile()) {
      throw new BoundedRegularFileProblem("not_regular");
    }
    if (openedMetadata.size > BigInt(maximumBytes)) {
      throw new BoundedRegularFileProblem("too_large");
    }
    snapshot = snapshotFile(openedMetadata);
    const byteLength = Number(openedMetadata.size);

    const chunks: Buffer[] = [];
    const chunk = Buffer.allocUnsafe(Math.min(readChunkBytes, maximumBytes || 1));
    let bytesReadTotal = 0;
    while (bytesReadTotal < byteLength) {
      const { bytesRead } = await handle.read(
        chunk,
        0,
        Math.min(chunk.byteLength, byteLength - bytesReadTotal),
        null
      );
      if (bytesRead === 0) {
        break;
      }
      bytesReadTotal += bytesRead;
      chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
    }

    const finalMetadata = await handle.stat({ bigint: true });
    if (
      bytesReadTotal !== byteLength ||
      !finalMetadata.isFile() ||
      !matchesSnapshot(finalMetadata, snapshot)
    ) {
      throw new BoundedRegularFileProblem("changed");
    }
    contents = Buffer.concat(chunks, bytesReadTotal).toString("utf8");
  } catch (error) {
    if (error instanceof BoundedRegularFileProblem) {
      throw error;
    }
    throw new BoundedRegularFileProblem("unavailable", { cause: error });
  } finally {
    await handle.close();
  }

  const finalPathMetadata = await inspectCurrentPath(path);
  if (
    finalPathMetadata.isSymbolicLink() ||
    !finalPathMetadata.isFile() ||
    !matchesSnapshot(finalPathMetadata, snapshot)
  ) {
    throw new BoundedRegularFileProblem(
      finalPathMetadata.isSymbolicLink() ? "symlink" : "changed"
    );
  }
  return contents;
}

async function inspectCurrentPath(path: string): Promise<BigIntStats> {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    throw new BoundedRegularFileProblem(
      hasErrorCode(error, "ENOENT") || hasErrorCode(error, "ENOTDIR")
        ? "changed"
        : "unavailable",
      { cause: error }
    );
  }
}

async function openWithoutFollowing(path: string) {
  try {
    return await open(
      path,
      fileSystemConstants.O_RDONLY |
        fileSystemConstants.O_NOFOLLOW |
        fileSystemConstants.O_NONBLOCK
    );
  } catch (error) {
    const reason: BoundedRegularFileProblemReason = hasErrorCode(error, "ELOOP")
      ? "symlink"
      : hasErrorCode(error, "ENOENT") || hasErrorCode(error, "ENOTDIR")
        ? "missing"
        : "unavailable";
    throw new BoundedRegularFileProblem(reason, { cause: error });
  }
}

function snapshotFile(metadata: BigIntStats): FileSnapshot {
  return {
    changedAtNanoseconds: metadata.ctimeNs,
    device: metadata.dev,
    inode: metadata.ino,
    modifiedAtNanoseconds: metadata.mtimeNs,
    size: metadata.size
  };
}

function matchesSnapshot(
  metadata: BigIntStats,
  snapshot: FileSnapshot
): boolean {
  return (
    metadata.dev === snapshot.device &&
    metadata.ino === snapshot.inode &&
    metadata.size === snapshot.size &&
    metadata.mtimeNs === snapshot.modifiedAtNanoseconds &&
    metadata.ctimeNs === snapshot.changedAtNanoseconds
  );
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

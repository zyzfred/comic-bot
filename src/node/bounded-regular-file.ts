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

export interface BoundedRegularFileIdentity {
  changedAtNanoseconds: bigint;
  device: bigint;
  hardLinkCount: bigint;
  inode: bigint;
  modifiedAtNanoseconds: bigint;
  size: bigint;
}

export interface BoundedRegularFileReadOptions {
  requireSingleLink?: boolean;
  signal?: AbortSignal;
}

export interface BoundedRegularFileReadResult {
  bytes: Buffer;
  identity: BoundedRegularFileIdentity;
}

export function sameBoundedRegularFileIdentity(
  left: Readonly<BoundedRegularFileIdentity>,
  right: Readonly<BoundedRegularFileIdentity>,
): boolean {
  return (
    left.changedAtNanoseconds === right.changedAtNanoseconds &&
    left.device === right.device &&
    left.hardLinkCount === right.hardLinkCount &&
    left.inode === right.inode &&
    left.modifiedAtNanoseconds === right.modifiedAtNanoseconds &&
    left.size === right.size
  );
}

export async function readBoundedRegularFileUtf8(
  path: string,
  maximumBytes: number,
  options: Readonly<BoundedRegularFileReadOptions> = {}
): Promise<string> {
  return (
    await readBoundedRegularFileBytes(path, maximumBytes, options)
  ).toString("utf8");
}

export async function readBoundedRegularFileBytes(
  path: string,
  maximumBytes: number,
  options: Readonly<BoundedRegularFileReadOptions> = {}
): Promise<Buffer> {
  return (
    await readBoundedRegularFileBytesWithIdentity(path, maximumBytes, options)
  ).bytes;
}

export async function readBoundedRegularFileBytesWithIdentity(
  path: string,
  maximumBytes: number,
  options: Readonly<BoundedRegularFileReadOptions> = {}
): Promise<BoundedRegularFileReadResult> {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 0) {
    throw new RangeError("maximumBytes must be a non-negative safe integer.");
  }
  options.signal?.throwIfAborted();

  const handle = await openWithoutFollowing(path);
  let snapshot: BoundedRegularFileIdentity;
  let contents: Buffer;
  try {
    options.signal?.throwIfAborted();
    const openedMetadata = await handle.stat({ bigint: true });
    if (
      !openedMetadata.isFile() ||
      violatesLinkPolicy(openedMetadata, options)
    ) {
      throw new BoundedRegularFileProblem("not_regular");
    }
    if (openedMetadata.size > BigInt(maximumBytes)) {
      throw new BoundedRegularFileProblem("too_large");
    }
    snapshot = snapshotFile(openedMetadata);
    const byteLength = Number(openedMetadata.size);

    contents = Buffer.allocUnsafe(byteLength);
    let bytesReadTotal = 0;
    while (bytesReadTotal < byteLength) {
      options.signal?.throwIfAborted();
      const { bytesRead } = await handle.read(
        contents,
        bytesReadTotal,
        byteLength - bytesReadTotal,
        bytesReadTotal
      );
      if (bytesRead === 0) {
        break;
      }
      bytesReadTotal += bytesRead;
    }

    options.signal?.throwIfAborted();
    const finalMetadata = await handle.stat({ bigint: true });
    if (
      bytesReadTotal !== byteLength ||
      !finalMetadata.isFile() ||
      violatesLinkPolicy(finalMetadata, options) ||
      !matchesSnapshot(finalMetadata, snapshot)
    ) {
      throw new BoundedRegularFileProblem("changed");
    }
  } catch (error) {
    if (error instanceof BoundedRegularFileProblem) {
      throw error;
    }
    throw new BoundedRegularFileProblem("unavailable", { cause: error });
  } finally {
    await handle.close();
  }

  options.signal?.throwIfAborted();
  const finalPathMetadata = await inspectCurrentPath(path);
  if (
    finalPathMetadata.isSymbolicLink() ||
    !finalPathMetadata.isFile() ||
    violatesLinkPolicy(finalPathMetadata, options) ||
    !matchesSnapshot(finalPathMetadata, snapshot)
  ) {
    throw new BoundedRegularFileProblem(
      finalPathMetadata.isSymbolicLink() ? "symlink" : "changed"
    );
  }
  return { bytes: contents, identity: snapshot };
}

export async function inspectBoundedRegularFileIdentity(
  path: string,
  maximumBytes: number,
  options: Readonly<BoundedRegularFileReadOptions> = {}
): Promise<BoundedRegularFileIdentity> {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 0) {
    throw new RangeError("maximumBytes must be a non-negative safe integer.");
  }
  options.signal?.throwIfAborted();

  const handle = await openWithoutFollowing(path);
  let snapshot: BoundedRegularFileIdentity;
  try {
    options.signal?.throwIfAborted();
    const openedMetadata = await handle.stat({ bigint: true });
    if (
      !openedMetadata.isFile() ||
      violatesLinkPolicy(openedMetadata, options)
    ) {
      throw new BoundedRegularFileProblem("not_regular");
    }
    if (openedMetadata.size > BigInt(maximumBytes)) {
      throw new BoundedRegularFileProblem("too_large");
    }
    snapshot = snapshotFile(openedMetadata);
  } catch (error) {
    if (error instanceof BoundedRegularFileProblem) {
      throw error;
    }
    throw new BoundedRegularFileProblem("unavailable", { cause: error });
  } finally {
    await handle.close();
  }

  options.signal?.throwIfAborted();
  const finalPathMetadata = await inspectCurrentPath(path);
  if (
    finalPathMetadata.isSymbolicLink() ||
    !finalPathMetadata.isFile() ||
    violatesLinkPolicy(finalPathMetadata, options) ||
    !matchesSnapshot(finalPathMetadata, snapshot)
  ) {
    throw new BoundedRegularFileProblem(
      finalPathMetadata.isSymbolicLink() ? "symlink" : "changed"
    );
  }
  return snapshot;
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

function snapshotFile(metadata: BigIntStats): BoundedRegularFileIdentity {
  return {
    changedAtNanoseconds: metadata.ctimeNs,
    device: metadata.dev,
    hardLinkCount: metadata.nlink,
    inode: metadata.ino,
    modifiedAtNanoseconds: metadata.mtimeNs,
    size: metadata.size
  };
}

function matchesSnapshot(
  metadata: BigIntStats,
  snapshot: BoundedRegularFileIdentity
): boolean {
  return sameBoundedRegularFileIdentity(snapshotFile(metadata), snapshot);
}

function violatesLinkPolicy(
  metadata: BigIntStats,
  options: Readonly<BoundedRegularFileReadOptions>
): boolean {
  return options.requireSingleLink === true && metadata.nlink !== 1n;
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

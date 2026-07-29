import { createHash } from "node:crypto";
import { constants as fileSystemConstants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { lstat, open, unlink } from "node:fs/promises";

const streamChunkBytes = 1024 * 1024;

export type CopyBoundedRegularFileProblemCode =
  | "copy_bounded.request_invalid"
  | "copy_bounded.source_invalid"
  | "copy_bounded.destination_invalid"
  | "copy_bounded.content_mismatch"
  | "copy_bounded.aborted"
  | "copy_bounded.failed";

export class CopyBoundedRegularFileProblem extends Error {
  constructor(
    readonly code: CopyBoundedRegularFileProblemCode,
    options: ErrorOptions = {},
  ) {
    super(code, options);
    this.name = "CopyBoundedRegularFileProblem";
  }
}

export interface CopyBoundedRegularFileInput {
  sourcePath: string;
  destinationPath: string;
  expectedSha256: string;
  expectedBytes?: number;
  maximumBytes: number;
  signal?: AbortSignal;
  beforeDestinationOpen?: () => void | Promise<void>;
  beforePathVerification?: () => void | Promise<void>;
}

export interface CopiedBoundedRegularFile {
  byteLength: number;
  sha256: string;
}

interface RegularFileSnapshot {
  device: bigint;
  inode: bigint;
  size: bigint;
  modifiedAtNanoseconds: bigint;
  changedAtNanoseconds: bigint;
  hardLinkCount: bigint;
}

interface FileIdentity {
  device: bigint;
  inode: bigint;
}

export async function copyBoundedRegularFile(
  input: Readonly<CopyBoundedRegularFileInput>,
): Promise<CopiedBoundedRegularFile> {
  assertRequest(input);
  throwIfAborted(input.signal);

  let createdDestinationIdentity: FileIdentity | undefined;
  try {
    const source = await openSource(input.sourcePath);
    let sourceSnapshot: RegularFileSnapshot;
    let destinationSnapshot: RegularFileSnapshot;
    let byteLength: number;
    let observedSha256: string;
    try {
      const sourceMetadata = await source.stat({ bigint: true });
      if (!isSingleLinkedRegularFile(sourceMetadata)) {
        throw new CopyBoundedRegularFileProblem(
          "copy_bounded.source_invalid",
        );
      }
      if (sourceMetadata.size > BigInt(input.maximumBytes)) {
        throw new CopyBoundedRegularFileProblem(
          "copy_bounded.source_invalid",
        );
      }
      sourceSnapshot = snapshot(sourceMetadata);
      byteLength = Number(sourceMetadata.size);
      if (
        input.expectedBytes !== undefined &&
        input.expectedBytes !== byteLength
      ) {
        throw new CopyBoundedRegularFileProblem(
          "copy_bounded.content_mismatch",
        );
      }

      await input.beforeDestinationOpen?.();
      throwIfAborted(input.signal);
      const destination = await openDestination(input.destinationPath);
      try {
        const destinationCreatedMetadata = await destination.stat({
          bigint: true,
        });
        if (!isSingleLinkedRegularFile(destinationCreatedMetadata)) {
          throw new CopyBoundedRegularFileProblem(
            "copy_bounded.destination_invalid",
          );
        }
        createdDestinationIdentity = identity(destinationCreatedMetadata);

        const digest = createHash("sha256");
        const buffer = Buffer.allocUnsafe(
          Math.min(streamChunkBytes, Math.max(1, byteLength)),
        );
        let position = 0;
        while (position < byteLength) {
          throwIfAborted(input.signal);
          const requested = Math.min(buffer.byteLength, byteLength - position);
          const { bytesRead } = await source.read(
            buffer,
            0,
            requested,
            position,
          );
          if (bytesRead <= 0) {
            throw new CopyBoundedRegularFileProblem(
              "copy_bounded.source_invalid",
            );
          }
          digest.update(buffer.subarray(0, bytesRead));
          let written = 0;
          while (written < bytesRead) {
            throwIfAborted(input.signal);
            const result = await destination.write(
              buffer,
              written,
              bytesRead - written,
              position + written,
            );
            if (result.bytesWritten <= 0) {
              throw new CopyBoundedRegularFileProblem(
                "copy_bounded.destination_invalid",
              );
            }
            written += result.bytesWritten;
          }
          position += bytesRead;
        }
        observedSha256 = digest.digest("hex");
        if (observedSha256 !== input.expectedSha256) {
          throw new CopyBoundedRegularFileProblem(
            "copy_bounded.content_mismatch",
          );
        }

        const [sourceAfter, destinationAfter] = await Promise.all([
          source.stat({ bigint: true }),
          destination.stat({ bigint: true }),
        ]);
        if (
          !matches(sourceAfter, sourceSnapshot) ||
          !isSingleLinkedRegularFile(destinationAfter) ||
          destinationAfter.size !== BigInt(byteLength)
        ) {
          throw new CopyBoundedRegularFileProblem(
            "copy_bounded.source_invalid",
          );
        }
        destinationSnapshot = snapshot(destinationAfter);
        await destination.sync();
      } finally {
        await destination.close();
      }
    } finally {
      await source.close();
    }

    throwIfAborted(input.signal);
    await input.beforePathVerification?.();
    const [sourcePathMetadata, destinationPathMetadata] = await Promise.all([
      lstat(input.sourcePath, { bigint: true }),
      lstat(input.destinationPath, { bigint: true }),
    ]);
    if (
      sourcePathMetadata.isSymbolicLink() ||
      !matches(sourcePathMetadata, sourceSnapshot!) ||
      destinationPathMetadata.isSymbolicLink() ||
      !matches(destinationPathMetadata, destinationSnapshot!)
    ) {
      throw new CopyBoundedRegularFileProblem(
        "copy_bounded.source_invalid",
      );
    }
    return { byteLength: byteLength!, sha256: observedSha256! };
  } catch (error) {
    if (createdDestinationIdentity !== undefined) {
      await unlinkIfOwnedRegularFile(
        input.destinationPath,
        createdDestinationIdentity,
      ).catch(() => undefined);
    }
    if (error instanceof CopyBoundedRegularFileProblem) {
      throw error;
    }
    if (input.signal?.aborted === true || isAbortError(error)) {
      throw new CopyBoundedRegularFileProblem("copy_bounded.aborted", {
        cause: error,
      });
    }
    throw new CopyBoundedRegularFileProblem("copy_bounded.failed", {
      cause: error,
    });
  }
}

function assertRequest(input: Readonly<CopyBoundedRegularFileInput>): void {
  if (
    typeof input.sourcePath !== "string" ||
    input.sourcePath.length === 0 ||
    typeof input.destinationPath !== "string" ||
    input.destinationPath.length === 0 ||
    !/^[a-f0-9]{64}$/u.test(input.expectedSha256) ||
    !Number.isSafeInteger(input.maximumBytes) ||
    input.maximumBytes < 0 ||
    (input.expectedBytes !== undefined &&
      (!Number.isSafeInteger(input.expectedBytes) ||
        input.expectedBytes < 0 ||
        input.expectedBytes > input.maximumBytes))
  ) {
    throw new CopyBoundedRegularFileProblem("copy_bounded.request_invalid");
  }
}

async function openSource(path: string) {
  try {
    return await open(
      path,
      fileSystemConstants.O_RDONLY |
        fileSystemConstants.O_NOFOLLOW |
        fileSystemConstants.O_NONBLOCK,
    );
  } catch (error) {
    throw new CopyBoundedRegularFileProblem("copy_bounded.source_invalid", {
      cause: error,
    });
  }
}

async function openDestination(path: string) {
  try {
    return await open(
      path,
      fileSystemConstants.O_WRONLY |
        fileSystemConstants.O_CREAT |
        fileSystemConstants.O_EXCL |
        fileSystemConstants.O_NOFOLLOW,
      0o600,
    );
  } catch (error) {
    throw new CopyBoundedRegularFileProblem(
      "copy_bounded.destination_invalid",
      { cause: error },
    );
  }
}

function isSingleLinkedRegularFile(metadata: BigIntStats): boolean {
  return metadata.isFile() && !metadata.isSymbolicLink() && metadata.nlink === 1n;
}

function snapshot(metadata: BigIntStats): RegularFileSnapshot {
  return {
    device: metadata.dev,
    inode: metadata.ino,
    size: metadata.size,
    modifiedAtNanoseconds: metadata.mtimeNs,
    changedAtNanoseconds: metadata.ctimeNs,
    hardLinkCount: metadata.nlink,
  };
}

function identity(metadata: BigIntStats): FileIdentity {
  return {
    device: metadata.dev,
    inode: metadata.ino,
  };
}

async function unlinkIfOwnedRegularFile(
  path: string,
  expectedIdentity: Readonly<FileIdentity>,
): Promise<void> {
  const metadata = await lstat(path, { bigint: true });
  if (
    !metadata.isSymbolicLink() &&
    metadata.isFile() &&
    metadata.dev === expectedIdentity.device &&
    metadata.ino === expectedIdentity.inode
  ) {
    await unlink(path);
  }
}

function matches(
  metadata: BigIntStats,
  expected: Readonly<RegularFileSnapshot>,
): boolean {
  return (
    metadata.isFile() &&
    metadata.dev === expected.device &&
    metadata.ino === expected.inode &&
    metadata.size === expected.size &&
    metadata.mtimeNs === expected.modifiedAtNanoseconds &&
    metadata.ctimeNs === expected.changedAtNanoseconds &&
    metadata.nlink === expected.hardLinkCount
  );
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw new CopyBoundedRegularFileProblem("copy_bounded.aborted");
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

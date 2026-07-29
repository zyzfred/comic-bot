import { createHash } from "node:crypto";
import { constants as fileSystemConstants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";

import {
  assertStableDirectoryChain,
  captureStableDirectoryChain,
} from "../node/stable-directory-chain";
import type { SecretStore } from "../settings/secret-store";
import {
  assertValidDeliverySecretScanFiles,
  DeliverySecretScanProblem,
  type DeliverySecretScanFileDescriptor,
} from "../shared/delivery-secret-scan";

type SecretResolver = Pick<SecretStore, "resolveConfiguredSecrets">;

export interface MainDeliverySecretScannerOptions {
  chunkBytes?: number;
  beforeFileOpen?(
    file: Readonly<DeliverySecretScanFileDescriptor>,
  ): void | Promise<void>;
}

export class MainDeliverySecretScanner {
  private readonly chunkBytes: number;

  constructor(
    private readonly secretStore: SecretResolver,
    private readonly options: Readonly<MainDeliverySecretScannerOptions> = {},
  ) {
    const chunkBytes = options.chunkBytes ?? 64 * 1_024;
    if (
      !Number.isSafeInteger(chunkBytes) ||
      chunkBytes < 1 ||
      chunkBytes > 1024 * 1024
    ) {
      throw new RangeError("chunkBytes must be between 1 byte and 1 MiB.");
    }
    this.chunkBytes = chunkBytes;
  }

  async scan(
    packagePath: string,
    untrustedFiles: unknown,
    signal?: AbortSignal,
  ): Promise<void> {
    let files: readonly DeliverySecretScanFileDescriptor[];
    try {
      files = assertValidDeliverySecretScanFiles(untrustedFiles);
    } catch (error) {
      throw asScanFailure(error);
    }

    const secretBuffers: Buffer[] = [];
    try {
      const configuredSecrets =
        await this.secretStore.resolveConfiguredSecrets();
      if (configuredSecrets.length === 0) {
        return;
      }
      for (const value of configuredSecrets) {
        const secret = Buffer.from(value, "utf8");
        if (secret.byteLength < 1) {
          secret.fill(0);
          throw scanUnavailable();
        }
        secretBuffers.push(secret);
      }
      const canonicalPackagePath = await realpath(packagePath);
      for (const file of files) {
        signal?.throwIfAborted();
        await scanFile(
          canonicalPackagePath,
          file,
          secretBuffers,
          this.chunkBytes,
          signal,
          this.options.beforeFileOpen,
        );
      }
    } catch (error) {
      if (error instanceof DeliverySecretScanProblem) {
        throw error;
      }
      throw asScanFailure(error);
    } finally {
      for (const secret of secretBuffers) {
        secret.fill(0);
      }
    }
  }
}

async function scanFile(
  packagePath: string,
  file: Readonly<DeliverySecretScanFileDescriptor>,
  secrets: readonly Buffer[],
  chunkBytes: number,
  signal?: AbortSignal,
  beforeFileOpen?: (
    file: Readonly<DeliverySecretScanFileDescriptor>,
  ) => void | Promise<void>,
): Promise<void> {
  signal?.throwIfAborted();
  const path = join(packagePath, ...file.relativePath.split("/"));
  const directoryChain = await captureStableDirectoryChain(packagePath, path);
  await beforeFileOpen?.(file);
  await assertStableDirectoryChain(directoryChain);
  if ((await realpath(path)) !== path) {
    throw scanUnavailable();
  }
  await assertStableDirectoryChain(directoryChain);
  const handle = await open(
    path,
    fileSystemConstants.O_RDONLY |
      fileSystemConstants.O_NOFOLLOW |
      fileSystemConstants.O_NONBLOCK,
  );
  let snapshot: FileSnapshot;
  try {
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile() ||
      opened.nlink !== 1n ||
      opened.size !== BigInt(file.bytes)
    ) {
      throw scanUnavailable();
    }
    snapshot = fileSnapshot(opened);
    const digest = createHash("sha256");
    const matchers = secrets.map((secret) => new BytePatternMatcher(secret));
    const buffer = Buffer.allocUnsafe(
      Math.min(chunkBytes, Math.max(1, file.bytes)),
    );
    let position = 0;
    while (position < file.bytes) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.byteLength, file.bytes - position),
        position,
      );
      if (bytesRead < 1) {
        throw scanUnavailable();
      }
      const chunk = buffer.subarray(0, bytesRead);
      digest.update(chunk);
      if (matchers.some((matcher) => matcher.push(chunk))) {
        throw new DeliverySecretScanProblem(
          "delivery.secret_detected",
          false,
        );
      }
      position += bytesRead;
    }
    const afterRead = await handle.stat({ bigint: true });
    if (
      !sameFileSnapshot(afterRead, snapshot) ||
      digest.digest("hex") !== file.sha256
    ) {
      throw scanUnavailable();
    }
  } finally {
    await handle.close();
  }
  await assertStableDirectoryChain(directoryChain);
  const afterPath = await lstat(path, { bigint: true });
  if (afterPath.isSymbolicLink() || !sameFileSnapshot(afterPath, snapshot!)) {
    throw scanUnavailable();
  }
  await assertStableDirectoryChain(directoryChain);
}

class BytePatternMatcher {
  private readonly prefix: number[];
  private matchedBytes = 0;

  constructor(private readonly pattern: Buffer) {
    this.prefix = buildPrefixTable(pattern);
  }

  push(chunk: Buffer): boolean {
    for (const byte of chunk) {
      while (
        this.matchedBytes > 0 &&
        byte !== this.pattern[this.matchedBytes]
      ) {
        this.matchedBytes = this.prefix[this.matchedBytes - 1]!;
      }
      if (byte === this.pattern[this.matchedBytes]) {
        this.matchedBytes += 1;
      }
      if (this.matchedBytes === this.pattern.byteLength) {
        return true;
      }
    }
    return false;
  }
}

function buildPrefixTable(pattern: Buffer): number[] {
  const prefix = Array.from({ length: pattern.byteLength }, () => 0);
  let matched = 0;
  for (let index = 1; index < pattern.byteLength; index += 1) {
    while (matched > 0 && pattern[index] !== pattern[matched]) {
      matched = prefix[matched - 1]!;
    }
    if (pattern[index] === pattern[matched]) {
      matched += 1;
      prefix[index] = matched;
    }
  }
  return prefix;
}

interface FileSnapshot {
  changedAtNanoseconds: bigint;
  device: bigint;
  hardLinkCount: bigint;
  inode: bigint;
  modifiedAtNanoseconds: bigint;
  size: bigint;
}

function fileSnapshot(metadata: BigIntStats): FileSnapshot {
  return {
    changedAtNanoseconds: metadata.ctimeNs,
    device: metadata.dev,
    hardLinkCount: metadata.nlink,
    inode: metadata.ino,
    modifiedAtNanoseconds: metadata.mtimeNs,
    size: metadata.size,
  };
}

function sameFileSnapshot(
  metadata: BigIntStats,
  snapshot: Readonly<FileSnapshot>,
): boolean {
  return (
    metadata.isFile() &&
    metadata.ctimeNs === snapshot.changedAtNanoseconds &&
    metadata.dev === snapshot.device &&
    metadata.nlink === snapshot.hardLinkCount &&
    metadata.ino === snapshot.inode &&
    metadata.mtimeNs === snapshot.modifiedAtNanoseconds &&
    metadata.size === snapshot.size
  );
}

function scanUnavailable(): DeliverySecretScanProblem {
  return new DeliverySecretScanProblem(
    "delivery.secret_scan_failed",
    true,
  );
}

function asScanFailure(error: unknown): DeliverySecretScanProblem {
  return error instanceof DeliverySecretScanProblem
    ? error
    : new DeliverySecretScanProblem(
        "delivery.secret_scan_failed",
        true,
        { cause: error },
      );
}

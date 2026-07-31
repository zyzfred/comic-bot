import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants as fileSystemConstants } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { lstat, open, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";

const maximumHelperOutputBytes = 64 * 1024;
const helperFilename = "static-comic-safe-delivery-fs";

export type DarwinSafeDeliveryFileSystemProblemCode =
  | "safe_delivery_fs.aborted"
  | "safe_delivery_fs.conflict"
  | "safe_delivery_fs.content_mismatch"
  | "safe_delivery_fs.destination_invalid"
  | "safe_delivery_fs.request_invalid"
  | "safe_delivery_fs.recovery_required"
  | "safe_delivery_fs.resource_limit"
  | "safe_delivery_fs.source_invalid"
  | "safe_delivery_fs.unavailable";

export class DarwinSafeDeliveryFileSystemProblem extends Error {
  constructor(
    readonly code: DarwinSafeDeliveryFileSystemProblemCode,
    options: ErrorOptions = {},
  ) {
    super(code, options);
    this.name = "DarwinSafeDeliveryFileSystemProblem";
  }
}

export interface SafeDeliveryDirectoryIdentity {
  device: bigint;
  inode: bigint;
}

export interface SafeProjectMigrationFileIdentity {
  device: bigint;
  inode: bigint;
  byteLength: number;
  sha256: string;
}

export async function safeReplaceBatchAgentDiagnostic(input: {
  applicationSupportDirectory: string;
  contents: Uint8Array;
  sessionGeneration: string;
  sequence: string;
}): Promise<void> {
  if (
    !isPositiveUint64(input.sessionGeneration) ||
    !isPositiveUint64(input.sequence)
  ) {
    throw new DarwinSafeDeliveryFileSystemProblem(
      "safe_delivery_fs.request_invalid",
    );
  }
  await runBatchDiagnosticHelper(input.applicationSupportDirectory, {
    arguments: [
      "batch-diagnostic-replace",
      String(input.contents.byteLength),
      createHash("sha256").update(input.contents).digest("hex"),
      input.sessionGeneration,
      input.sequence,
    ],
    input: input.contents,
  });
}

export async function safeBeginBatchAgentDiagnosticSession(input: {
  applicationSupportDirectory: string;
}): Promise<string> {
  const output = await runBatchDiagnosticHelper(
    input.applicationSupportDirectory,
    {
      arguments: ["batch-diagnostic-begin-session"],
    },
  );
  const match = /^([1-9][0-9]*)\n$/u.exec(output);
  if (match?.[1] === undefined || !isPositiveUint64(match[1])) {
    throw new DarwinSafeDeliveryFileSystemProblem(
      "safe_delivery_fs.destination_invalid",
    );
  }
  return match[1];
}

function isPositiveUint64(value: string): boolean {
  if (!/^[1-9][0-9]{0,19}$/u.test(value)) return false;
  try {
    return BigInt(value) <= 18_446_744_073_709_551_615n;
  } catch {
    return false;
  }
}

async function runBatchDiagnosticHelper(
  applicationSupportDirectory: string,
  request: Pick<HelperRunRequest, "arguments" | "input">,
): Promise<string> {
  let directory: FileHandle | undefined;
  try {
    const [canonicalPath, pathMetadata] = await Promise.all([
      realpath(applicationSupportDirectory),
      lstat(applicationSupportDirectory, { bigint: true }),
    ]);
    if (
      canonicalPath !== applicationSupportDirectory ||
      pathMetadata.isSymbolicLink() ||
      !pathMetadata.isDirectory()
    ) {
      throw new Error("unsafe Application Support directory");
    }
    directory = await open(
      applicationSupportDirectory,
      fileSystemConstants.O_RDONLY |
        fileSystemConstants.O_DIRECTORY |
        fileSystemConstants.O_NOFOLLOW,
    );
    const heldMetadata = await directory.stat({ bigint: true });
    if (
      !heldMetadata.isDirectory() ||
      heldMetadata.dev !== pathMetadata.dev ||
      heldMetadata.ino !== pathMetadata.ino
    ) {
      throw new Error("Application Support directory changed");
    }
    return await runHelper({
      ...request,
      descriptors: [directory.fd],
      nonInterruptible: true,
    });
  } catch (error) {
    if (error instanceof DarwinSafeDeliveryFileSystemProblem) {
      throw error;
    }
    throw new DarwinSafeDeliveryFileSystemProblem(
      "safe_delivery_fs.destination_invalid",
      { cause: error },
    );
  } finally {
    await directory?.close().catch(() => undefined);
  }
}

export async function safeAssertNoProjectMigrationEvidence(input: {
  packageDirectory: FileHandle;
  signal?: AbortSignal;
}): Promise<void> {
  await runHelper({
    arguments: ["project-migration-assert-no-evidence"],
    descriptors: [input.packageDirectory.fd],
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
}

export async function safeAssertCommittedProjectMigrationEvidence(input: {
  packageDirectory: FileHandle;
  signal?: AbortSignal;
}): Promise<void> {
  await runHelper({
    arguments: ["project-migration-assert-committed-evidence"],
    descriptors: [input.packageDirectory.fd],
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
}

export async function safeWriteProjectMigrationFile(input: {
  packageDirectory: FileHandle;
  name: string;
  contents: Uint8Array;
  expectedSha256: string;
  allowExisting?: boolean;
  injectBackupPublicationRace?: boolean;
  signal?: AbortSignal;
}): Promise<SafeProjectMigrationFileIdentity> {
  const output = await runHelper({
    arguments: [
      "project-migration-write",
      input.name,
      String(input.contents.byteLength),
      input.expectedSha256,
      input.allowExisting === true ? "1" : "0",
      input.allowExisting === true
        ? `.project.json.migration-v1-v2-rollback-${randomUUID()}`
        : "-",
      input.injectBackupPublicationRace === true ? "1" : "0",
    ],
    descriptors: [input.packageDirectory.fd],
    input: input.contents,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
  return parseProjectMigrationFileIdentity(output);
}

export async function safeVerifyProjectMigrationFile(input: {
  packageDirectory: FileHandle;
  name: string;
  expectedIdentity: Readonly<SafeProjectMigrationFileIdentity>;
  signal?: AbortSignal;
}): Promise<SafeProjectMigrationFileIdentity> {
  const output = await runHelper({
    arguments: [
      "project-migration-verify",
      input.name,
      input.expectedIdentity.device.toString(10),
      input.expectedIdentity.inode.toString(10),
      String(input.expectedIdentity.byteLength),
      input.expectedIdentity.sha256,
    ],
    descriptors: [input.packageDirectory.fd],
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
  return parseProjectMigrationFileIdentity(output);
}

export async function safeReplaceProjectMigrationFile(input: {
  packageDirectory: FileHandle;
  stageName: string;
  stageIdentity: Readonly<SafeProjectMigrationFileIdentity>;
  currentProjectIdentity: Readonly<SafeProjectMigrationFileIdentity>;
  backupName: string;
  backupIdentity: Readonly<SafeProjectMigrationFileIdentity>;
  rollbackName: string;
  injectPostReplaceFailure?: boolean;
  injectRollbackFailure?: boolean;
  injectStageNameSubstitution?: boolean;
  injectPostCommitMarkerSubstitution?: boolean;
  signal?: AbortSignal;
}): Promise<SafeProjectMigrationFileIdentity> {
  const output = await runHelper({
    arguments: [
      "project-migration-replace",
      input.stageName,
      ...serializeProjectMigrationFileIdentity(input.stageIdentity),
      ...serializeProjectMigrationFileIdentity(input.currentProjectIdentity),
      input.backupName,
      ...serializeProjectMigrationFileIdentity(input.backupIdentity),
      input.rollbackName,
      input.injectPostReplaceFailure === true ? "1" : "0",
      input.injectRollbackFailure === true ? "1" : "0",
      input.injectStageNameSubstitution === true ? "1" : "0",
      `.project.json.migration-v1-v2-committed-${randomUUID()}`,
      input.injectPostCommitMarkerSubstitution === true ? "1" : "0",
    ],
    descriptors: [input.packageDirectory.fd],
    nonInterruptible: true,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
  return parseProjectMigrationFileIdentity(output);
}

export async function safeCreateDeliveryStage(input: {
  deliveryDirectory: FileHandle;
  stageName: string;
  signal?: AbortSignal;
}): Promise<SafeDeliveryDirectoryIdentity> {
  const output = await runHelper({
    arguments: ["create-stage", input.stageName],
    descriptors: [input.deliveryDirectory.fd],
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
  const match = /^(\d+) (\d+)\n$/u.exec(output);
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new DarwinSafeDeliveryFileSystemProblem(
      "safe_delivery_fs.destination_invalid",
    );
  }
  return { device: BigInt(match[1]), inode: BigInt(match[2]) };
}

export async function safeCopyDeliveryFile(input: {
  packageDirectory: FileHandle;
  deliveryDirectory: FileHandle;
  stageName: string;
  stageIdentity: Readonly<SafeDeliveryDirectoryIdentity>;
  sourceRelativePath: string;
  destinationRelativePath: string;
  expectedBytes: number;
  expectedSha256: string;
  expectedDirectoryIdentities: readonly SafeDeliveryDirectoryIdentity[];
  signal?: AbortSignal;
}): Promise<SafeDeliveryDirectoryIdentity[]> {
  const output = await runHelper({
    arguments: [
      "copy",
      input.stageName,
      input.stageIdentity.device.toString(10),
      input.stageIdentity.inode.toString(10),
      input.sourceRelativePath,
      input.destinationRelativePath,
      String(input.expectedBytes),
      input.expectedSha256,
      String(input.expectedDirectoryIdentities.length),
      ...input.expectedDirectoryIdentities.flatMap((identity) => [
        identity.device.toString(10),
        identity.inode.toString(10),
      ]),
    ],
    descriptors: [input.packageDirectory.fd, input.deliveryDirectory.fd],
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
  const expectedCount =
    input.destinationRelativePath.split("/").length - 1;
  const lines = output.length === 0 ? [] : output.trimEnd().split("\n");
  if (lines.length !== expectedCount) {
    throw new DarwinSafeDeliveryFileSystemProblem(
      "safe_delivery_fs.destination_invalid",
    );
  }
  return lines.map((line) => {
    const match = /^(\d+) (\d+)$/u.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) {
      throw new DarwinSafeDeliveryFileSystemProblem(
        "safe_delivery_fs.destination_invalid",
      );
    }
    return { device: BigInt(match[1]), inode: BigInt(match[2]) };
  });
}

export async function safeWriteDeliveryFile(input: {
  deliveryDirectory: FileHandle;
  stageName: string;
  stageIdentity: Readonly<SafeDeliveryDirectoryIdentity>;
  destinationRelativePath: string;
  contents: Uint8Array;
  expectedSha256: string;
  signal?: AbortSignal;
}): Promise<void> {
  await runHelper({
    arguments: [
      "write",
      input.stageName,
      input.stageIdentity.device.toString(10),
      input.stageIdentity.inode.toString(10),
      input.destinationRelativePath,
      String(input.contents.byteLength),
      input.expectedSha256,
    ],
    descriptors: [input.deliveryDirectory.fd],
    input: input.contents,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
}

export async function safePublishDeliveryStage(input: {
  deliveryDirectory: FileHandle;
  stageName: string;
  stageIdentity: Readonly<SafeDeliveryDirectoryIdentity>;
  bundleName: string;
  signal?: AbortSignal;
}): Promise<void> {
  await runHelper({
    arguments: [
      "publish",
      input.stageName,
      input.stageIdentity.device.toString(10),
      input.stageIdentity.inode.toString(10),
      input.bundleName,
    ],
    descriptors: [input.deliveryDirectory.fd],
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
}

export async function safeRetainDeliveryStage(input: {
  deliveryDirectory: FileHandle;
  stageName: string;
  retainedName: string;
  stageIdentity: Readonly<SafeDeliveryDirectoryIdentity>;
  signal?: AbortSignal;
}): Promise<void> {
  await runHelper({
    arguments: [
      "retain-stage",
      input.stageName,
      input.retainedName,
      input.stageIdentity.device.toString(10),
      input.stageIdentity.inode.toString(10),
    ],
    descriptors: [input.deliveryDirectory.fd],
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
}

export async function safeRecoverDeliveryStages(input: {
  deliveryDirectory: FileHandle;
  deliveryIdentity: Readonly<SafeDeliveryDirectoryIdentity>;
  maximumScanEntries: number;
  maximumStages: number;
  maximumTreeEntries: number;
  signal?: AbortSignal;
}): Promise<void> {
  await runHelper({
    arguments: [
      "recover",
      input.deliveryIdentity.device.toString(10),
      String(input.maximumScanEntries),
      String(input.maximumStages),
      String(input.maximumTreeEntries),
    ],
    descriptors: [input.deliveryDirectory.fd],
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
}

interface HelperRunRequest {
  arguments: readonly string[];
  descriptors: readonly number[];
  input?: Uint8Array;
  nonInterruptible?: boolean;
  signal?: AbortSignal;
}

function serializeProjectMigrationFileIdentity(
  identity: Readonly<SafeProjectMigrationFileIdentity>,
): string[] {
  return [
    identity.device.toString(10),
    identity.inode.toString(10),
    String(identity.byteLength),
    identity.sha256,
  ];
}

function parseProjectMigrationFileIdentity(
  output: string,
): SafeProjectMigrationFileIdentity {
  const match = /^(\d+) (\d+) (\d+) ([a-f0-9]{64})\n$/u.exec(output);
  if (
    match?.[1] === undefined ||
    match[2] === undefined ||
    match[3] === undefined ||
    match[4] === undefined
  ) {
    throw new DarwinSafeDeliveryFileSystemProblem(
      "safe_delivery_fs.destination_invalid",
    );
  }
  const byteLength = Number(match[3]);
  if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
    throw new DarwinSafeDeliveryFileSystemProblem(
      "safe_delivery_fs.destination_invalid",
    );
  }
  return {
    device: BigInt(match[1]),
    inode: BigInt(match[2]),
    byteLength,
    sha256: match[4],
  };
}

async function runHelper(request: Readonly<HelperRunRequest>): Promise<string> {
  request.signal?.throwIfAborted();
  const executablePath = await resolveHelperExecutable();
  request.signal?.throwIfAborted();
  const helperSignal =
    request.nonInterruptible === true ? undefined : request.signal;
  return new Promise<string>((resolveRun, rejectRun) => {
    let settled = false;
    let stdout: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let stderr: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      callback();
    };
    const child = spawn(executablePath, [...request.arguments], {
      stdio: [
        request.input === undefined ? "ignore" : "pipe",
        "pipe",
        "pipe",
        ...request.descriptors,
      ],
      ...(helperSignal === undefined ? {} : { signal: helperSignal }),
    });
    child.stdout!.on("data", (chunk: Buffer) => {
      stdout = appendBounded(stdout, chunk, child);
    });
    child.stderr!.on("data", (chunk: Buffer) => {
      stderr = appendBounded(stderr, chunk, child);
    });
    child.once("error", (error) => {
      finish(() => {
        rejectRun(asSpawnProblem(error, helperSignal));
      });
    });
    child.once("close", (code, signal) => {
      finish(() => {
        if (code === 0) {
          resolveRun(stdout.toString("utf8"));
          return;
        }
        rejectRun(
          helperExitProblem(
            code,
            signal,
            stderr.toString("utf8"),
            helperSignal,
          ),
        );
      });
    });
    if (request.input !== undefined && child.stdin !== null) {
      child.stdin.on("error", (error) => {
        finish(() => rejectRun(asSpawnProblem(error, helperSignal)));
      });
      child.stdin.end(request.input);
    }
  });
}

function appendBounded(
  current: Buffer<ArrayBufferLike>,
  chunk: Buffer,
  child: ReturnType<typeof spawn>,
): Buffer<ArrayBufferLike> {
  if (current.byteLength + chunk.byteLength > maximumHelperOutputBytes) {
    child.kill("SIGKILL");
    return current;
  }
  return Buffer.concat([current, chunk]);
}

function helperExitProblem(
  code: number | null,
  signal: NodeJS.Signals | null,
  stderr: string,
  abortSignal: AbortSignal | undefined,
): DarwinSafeDeliveryFileSystemProblem {
  if (abortSignal?.aborted === true) {
    return new DarwinSafeDeliveryFileSystemProblem("safe_delivery_fs.aborted");
  }
  const label = /^problem:(\w+)\n$/u.exec(stderr)?.[1];
  const problemCode =
    label === "request"
      ? "safe_delivery_fs.request_invalid"
      : label === "source"
        ? "safe_delivery_fs.source_invalid"
        : label === "content"
          ? "safe_delivery_fs.content_mismatch"
          : label === "resource"
            ? "safe_delivery_fs.resource_limit"
            : label === "conflict"
              ? "safe_delivery_fs.conflict"
              : label === "recovery"
                ? "safe_delivery_fs.recovery_required"
              : "safe_delivery_fs.destination_invalid";
  return new DarwinSafeDeliveryFileSystemProblem(problemCode, {
    cause: new Error(`Delivery file-system helper exited: ${String(signal ?? code)}`),
  });
}

function asSpawnProblem(
  error: unknown,
  signal: AbortSignal | undefined,
): DarwinSafeDeliveryFileSystemProblem {
  if (
    signal?.aborted === true ||
    (error instanceof Error && error.name === "AbortError")
  ) {
    return new DarwinSafeDeliveryFileSystemProblem("safe_delivery_fs.aborted", {
      cause: error,
    });
  }
  return new DarwinSafeDeliveryFileSystemProblem(
    "safe_delivery_fs.unavailable",
    { cause: error },
  );
}

async function resolveHelperExecutable(): Promise<string> {
  if (process.platform !== "darwin") {
    throw new DarwinSafeDeliveryFileSystemProblem(
      "safe_delivery_fs.unavailable",
    );
  }
  const resourcesPath = (
    process as NodeJS.Process & { resourcesPath?: string }
  ).resourcesPath;
  const candidates = resourcesPath === undefined
    ? [resolve(".native-build", helperFilename)]
    : [join(resourcesPath, helperFilename)];
  for (const candidate of candidates) {
    try {
      const metadata = await lstat(candidate);
      if (
        metadata.isFile() &&
        !metadata.isSymbolicLink() &&
        (metadata.mode & fileSystemConstants.S_IXUSR) !== 0
      ) {
        return candidate;
      }
    } catch {
      // Packaged and development candidates are intentionally independent.
    }
  }
  throw new DarwinSafeDeliveryFileSystemProblem("safe_delivery_fs.unavailable");
}

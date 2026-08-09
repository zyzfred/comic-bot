import { createHash, randomUUID } from "node:crypto";
import { constants as fileSystemConstants } from "node:fs";
import type { BigIntStats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { lstat, open, opendir } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

import {
  DarwinSafeDeliveryFileSystemProblem,
  safeCopyDeliveryFile,
  safeCreateDeliveryStage,
  safePublishDeliveryStage,
  safeRecoverDeliveryStages,
  safeRetainDeliveryStage,
  safeWriteDeliveryFile,
} from "../node/darwin-safe-delivery-fs";
import {
  DELIVERY_MANIFEST_FILENAME,
  DeliveryContractProblem,
  MAXIMUM_DELIVERY_MANIFEST_FILES,
  assertValidDeliveryManifestDocument,
} from "../shared/delivery-contract";
import type {
  DeliveryManifestDocument,
  DeliveryManifestFile,
} from "../shared/delivery-contract";
import { unicodeCaseFold } from "../shared/unicode-case-fold";

const maximumBundleBytes = 128 * 1024 * 1024 * 1024;
const maximumBundleTreeEntries = MAXIMUM_DELIVERY_MANIFEST_FILES * 3 + 1;
const maximumBundlePathDepth = 32;
const maximumSerializedManifestBytes = 64 * 1024 * 1024;
const maximumFinderMetadataBytes = 16 * 1024 * 1024;
const finderDesktopServicesStorePrefix = Uint8Array.of(
  0x00,
  0x00,
  0x00,
  0x01,
  0x42,
  0x75,
  0x64,
  0x31,
);
const maximumRecoveredBundleStages = 64;
const maximumDeliveryDirectoryScanEntries = 4_096;
const deliveryTransactionTails = new Map<string, Promise<void>>();

export interface DeliveryBundleEntry {
  sourceRelativePath: string;
  file: DeliveryManifestFile;
}

export interface DeliveryBundleExportRequest {
  packagePath: string;
  bundleRelativePath: string;
  manifest: DeliveryManifestDocument;
  entries: readonly DeliveryBundleEntry[];
  signal?: AbortSignal;
}

export interface DeliveryBundleExportResult {
  bundleRelativePath: string;
  status: "created" | "reused";
}

export interface DeliveryBundleInspectionRequest {
  packagePath: string;
  bundleRelativePath: string;
  manifest: DeliveryManifestDocument;
  signal?: AbortSignal;
}

export interface DeliveryBundleStoreFileSystemBoundary {
  beforeOrphanStageRecovery?(): void | Promise<void>;
  beforeDestinationFileOpen?(
    destinationRelativePath: string,
  ): void | Promise<void>;
  beforeSourcePathVerification?(
    sourceRelativePath: string,
  ): void | Promise<void>;
  beforePublish?(bundleRelativePath: string): void | Promise<void>;
  afterPublish?(bundleRelativePath: string): void | Promise<void>;
}

export interface InspectDeliverySourceFileRequest {
  packagePath: string;
  sourceRelativePath: string;
  expectedSha256?: string;
  maximumBytes: number;
  signal?: AbortSignal;
}

export interface InspectedDeliverySourceFile {
  bytes: number;
  sha256: string;
}

export class DeliveryBundleStoreProblem extends Error {
  constructor(
    readonly code:
      | "delivery_bundle.aborted"
      | "delivery_bundle.conflict"
      | "delivery_bundle.content_mismatch"
      | "delivery_bundle.destination_invalid"
      | "delivery_bundle.failed"
      | "delivery_bundle.request_invalid"
      | "delivery_bundle.resource_limit"
      | "delivery_bundle.source_invalid",
    options: ErrorOptions = {},
  ) {
    super(code, options);
    this.name = "DeliveryBundleStoreProblem";
  }
}

export async function inspectDeliverySourceFile(
  request: Readonly<InspectDeliverySourceFileRequest>,
): Promise<InspectedDeliverySourceFile> {
  try {
    if (
      typeof request.packagePath !== "string" ||
      request.packagePath.length === 0 ||
      !isAbsolute(request.packagePath) ||
      !isProjectRelativePath(request.sourceRelativePath) ||
      !Number.isSafeInteger(request.maximumBytes) ||
      request.maximumBytes < 0 ||
      (request.expectedSha256 !== undefined &&
        !/^[a-f0-9]{64}$/u.test(request.expectedSha256))
    ) {
      throw new DeliveryBundleStoreProblem("delivery_bundle.request_invalid");
    }
    request.signal?.throwIfAborted();
    const packageRoot = await assertSourceRootDirectory(request.packagePath);
    const sourceDirectories = await captureSourceDirectoryIdentities(
      request.packagePath,
      request.sourceRelativePath,
      packageRoot,
    );
    await assertSourceDirectoryIdentities(sourceDirectories);
    const inspected = await inspectBoundedRegularFile({
      path: join(
        request.packagePath,
        ...request.sourceRelativePath.split("/"),
      ),
      maximumBytes: request.maximumBytes,
      ...(request.expectedSha256 === undefined
        ? {}
        : { expectedSha256: request.expectedSha256 }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      beforePathVerification: async () => {
        await assertSourceDirectoryIdentities(sourceDirectories);
      },
    });
    await assertSourceDirectoryIdentities(sourceDirectories);
    return inspected;
  } catch (error) {
    const problem = asDeliveryBundleStoreProblem(error);
    if (problem.code !== "delivery_bundle.failed") throw problem;
    throw new DeliveryBundleStoreProblem("delivery_bundle.source_invalid", {
      cause: error,
    });
  }
}

export class DeliveryBundleStore {
  constructor(
    private readonly fileSystemBoundary: Readonly<DeliveryBundleStoreFileSystemBoundary> = {},
  ) {}

  async recoverOrphanStages(
    packagePath: string,
    signal?: AbortSignal,
  ): Promise<void> {
    try {
      if (
        typeof packagePath !== "string" ||
        packagePath.length === 0 ||
        !isAbsolute(packagePath)
      ) {
        throw new DeliveryBundleStoreProblem("delivery_bundle.request_invalid");
      }
      return await withDeliveryTransaction(packagePath, () =>
        this.recoverOrphanStagesExclusive(packagePath, signal),
      );
    } catch (error) {
      throw asDeliveryBundleStoreProblem(error);
    }
  }

  private async recoverOrphanStagesExclusive(
    packagePath: string,
    signal?: AbortSignal,
  ): Promise<void> {
    try {
      if (
        typeof packagePath !== "string" ||
        packagePath.length === 0 ||
        !isAbsolute(packagePath)
      ) {
        throw new DeliveryBundleStoreProblem("delivery_bundle.request_invalid");
      }
      signal?.throwIfAborted();
      const packageRoot = await assertDirectory(packagePath);
      const deliveryPath = join(packagePath, "delivery");
      const deliveryDirectory = await assertDirectory(deliveryPath);
      if (packageRoot.device !== deliveryDirectory.device) {
        throw new DeliveryBundleStoreProblem(
          "delivery_bundle.destination_invalid",
        );
      }
      const deliveryHandle = await openAnchoredDirectory(
        deliveryPath,
        deliveryDirectory,
      );
      try {
        await this.fileSystemBoundary.beforeOrphanStageRecovery?.();
        await safeRecoverDeliveryStages({
          deliveryDirectory: deliveryHandle,
          deliveryIdentity: deliveryDirectory,
          maximumScanEntries: maximumDeliveryDirectoryScanEntries,
          maximumStages: maximumRecoveredBundleStages,
          maximumTreeEntries: maximumBundleTreeEntries,
          ...(signal === undefined ? {} : { signal }),
        });
        await assertDirectoryIdentity(deliveryPath, deliveryDirectory);
      } finally {
        await deliveryHandle.close();
      }
    } catch (error) {
      throw asDeliveryBundleStoreProblem(error);
    }
  }

  async inspectBundle(
    request: Readonly<DeliveryBundleInspectionRequest>,
  ): Promise<boolean> {
    try {
      assertBundleLocationRequest(request);
      const manifest = canonicalManifest(request.manifest);
      assertValidDeliveryManifestDocument(manifest);
      assertManifestTreeResourceLimit(manifest.files);
      request.signal?.throwIfAborted();
      const packageRoot = await assertDirectory(request.packagePath);
      const deliveryPath = join(request.packagePath, "delivery");
      const deliveryDirectory = await assertDirectory(deliveryPath);
      if (packageRoot.device !== deliveryDirectory.device) {
        throw new DeliveryBundleStoreProblem(
          "delivery_bundle.destination_invalid",
        );
      }
      const bundlePath = join(request.packagePath, request.bundleRelativePath);
      const existing = await lstatIfPresent(bundlePath);
      if (
        existing === null ||
        existing.isSymbolicLink() ||
        !existing.isDirectory()
      ) {
        return false;
      }
      const serializedManifest = `${JSON.stringify(manifest, null, 2)}\n`;
      assertSerializedManifestResourceLimit(serializedManifest);
      return existingBundleMatches({
        bundlePath,
        files: manifest.files,
        serializedManifest,
        ...(request.signal === undefined
          ? {}
          : { signal: request.signal }),
      });
    } catch (error) {
      throw asDeliveryBundleStoreProblem(error);
    }
  }

  async exportBundle(
    request: Readonly<DeliveryBundleExportRequest>,
  ): Promise<DeliveryBundleExportResult> {
    try {
      assertRequest(request);
      return await withDeliveryTransaction(request.packagePath, () =>
        this.exportBundleExclusive(request),
      );
    } catch (error) {
      throw asDeliveryBundleStoreProblem(error);
    }
  }

  private async exportBundleExclusive(
    request: Readonly<DeliveryBundleExportRequest>,
  ): Promise<DeliveryBundleExportResult> {
    try {
      assertRequest(request);
      const manifest = canonicalManifest(request.manifest);
      const entries = canonicalEntries(request.entries);
      assertValidDeliveryManifestDocument(manifest);
      assertManifestTreeResourceLimit(manifest.files);
      request.signal?.throwIfAborted();
      const packageRoot = await assertDirectory(request.packagePath);
      const deliveryPath = join(request.packagePath, "delivery");
      const deliveryDirectory = await assertDirectory(deliveryPath);
      if (
        packageRoot.device !== deliveryDirectory.device ||
        request.bundleRelativePath.split("/").length !== 2
      ) {
        throw new DeliveryBundleStoreProblem(
          "delivery_bundle.destination_invalid",
        );
      }
      const packageHandle = await openAnchoredDirectory(
        request.packagePath,
        packageRoot,
      );
      let deliveryHandle: FileHandle;
      try {
        deliveryHandle = await openAnchoredDirectory(
          deliveryPath,
          deliveryDirectory,
        );
      } catch (error) {
        await packageHandle.close();
        throw error;
      }
      try {
        await this.fileSystemBoundary.beforeOrphanStageRecovery?.();
        await safeRecoverDeliveryStages({
          deliveryDirectory: deliveryHandle,
          deliveryIdentity: deliveryDirectory,
          maximumScanEntries: maximumDeliveryDirectoryScanEntries,
          maximumStages: maximumRecoveredBundleStages,
          maximumTreeEntries: maximumBundleTreeEntries,
          ...(request.signal === undefined
            ? {}
            : { signal: request.signal }),
        });
        await assertDirectoryIdentity(deliveryPath, deliveryDirectory);
        const bundlePath = join(
          request.packagePath,
          request.bundleRelativePath,
        );
        const serializedManifest = `${JSON.stringify(manifest, null, 2)}\n`;
        assertSerializedManifestResourceLimit(serializedManifest);
        const existing = await lstatIfPresent(bundlePath);
        if (existing !== null) {
          if (
            !existing.isSymbolicLink() &&
            existing.isDirectory() &&
            (await existingBundleMatches({
              bundlePath,
              files: manifest.files,
              serializedManifest,
              ...(request.signal === undefined
                ? {}
                : { signal: request.signal }),
            }))
          ) {
            return {
              bundleRelativePath: request.bundleRelativePath,
              status: "reused",
            };
          }
          throw new DeliveryBundleStoreProblem("delivery_bundle.conflict");
        }

        const stageName = `.delivery-bundle-stage-${randomUUID()}`;
        const stagePath = join(deliveryPath, stageName);
        const stageIdentity = await safeCreateDeliveryStage({
          deliveryDirectory: deliveryHandle,
          stageName,
          ...(request.signal === undefined
            ? {}
            : { signal: request.signal }),
        });
        const destinationDirectoryIdentities = new Map<
          string,
          DirectoryIdentity
        >();
        try {
          for (const entry of entries) {
            request.signal?.throwIfAborted();
            const sourceDirectories = await captureSourceDirectoryIdentities(
              request.packagePath,
              entry.sourceRelativePath,
              packageRoot,
            );
            await assertSourceDirectoryIdentities(sourceDirectories);
            await this.fileSystemBoundary.beforeDestinationFileOpen?.(
              entry.file.relativePath,
            );
            await assertSourceDirectoryIdentities(sourceDirectories);
            const destinationDirectoryPaths = entry.file.relativePath
              .split("/")
              .slice(0, -1)
              .map((_, index, segments) =>
                segments.slice(0, index + 1).join("/"),
              );
            const expectedDirectoryIdentities: DirectoryIdentity[] = [];
            for (const relativeDirectory of destinationDirectoryPaths) {
              const expected = destinationDirectoryIdentities.get(
                pathIdentity(relativeDirectory),
              );
              if (expected === undefined) break;
              expectedDirectoryIdentities.push(expected);
            }
            const observedDirectoryIdentities = await safeCopyDeliveryFile({
              packageDirectory: packageHandle,
              deliveryDirectory: deliveryHandle,
              stageName,
              stageIdentity,
              sourceRelativePath: entry.sourceRelativePath,
              destinationRelativePath: entry.file.relativePath,
              expectedSha256: entry.file.sha256,
              expectedBytes: entry.file.bytes,
              expectedDirectoryIdentities,
              ...(request.signal === undefined
                ? {}
                : { signal: request.signal }),
            });
            for (const [index, relativeDirectory] of
              destinationDirectoryPaths.entries()) {
              const observed = observedDirectoryIdentities[index]!;
              const key = pathIdentity(relativeDirectory);
              const expected = destinationDirectoryIdentities.get(key);
              if (
                expected !== undefined &&
                (expected.device !== observed.device ||
                  expected.inode !== observed.inode)
              ) {
                throw new DeliveryBundleStoreProblem(
                  "delivery_bundle.destination_invalid",
                );
              }
              destinationDirectoryIdentities.set(key, observed);
            }
            await this.fileSystemBoundary.beforeSourcePathVerification?.(
              entry.sourceRelativePath,
            );
            await assertSourceDirectoryIdentities(sourceDirectories);
            await assertDirectoryIdentity(stagePath, stageIdentity);
          }

          const manifestBytes = Buffer.from(serializedManifest, "utf8");
          await safeWriteDeliveryFile({
            deliveryDirectory: deliveryHandle,
            stageName,
            stageIdentity,
            destinationRelativePath: DELIVERY_MANIFEST_FILENAME,
            contents: manifestBytes,
            expectedSha256: sha256(manifestBytes),
            ...(request.signal === undefined
              ? {}
              : { signal: request.signal }),
          });
          if (
            !(await existingBundleMatches({
              bundlePath: stagePath,
              files: manifest.files,
              serializedManifest,
              ...(request.signal === undefined
                ? {}
                : { signal: request.signal }),
            }))
          ) {
            throw new DeliveryBundleStoreProblem(
              "delivery_bundle.destination_invalid",
            );
          }
          await this.fileSystemBoundary.beforePublish?.(
            request.bundleRelativePath,
          );
          await assertDirectoryIdentity(stagePath, stageIdentity);
          await assertDirectoryIdentity(deliveryPath, deliveryDirectory);
          await safePublishDeliveryStage({
            deliveryDirectory: deliveryHandle,
            stageName,
            stageIdentity,
            bundleName: request.bundleRelativePath.split("/")[1]!,
            ...(request.signal === undefined
              ? {}
              : { signal: request.signal }),
          });
          await assertDirectoryIdentity(deliveryPath, deliveryDirectory);
          await this.fileSystemBoundary.afterPublish?.(
            request.bundleRelativePath,
          );
          if (
            !(await existingBundleMatches({
              bundlePath,
              files: manifest.files,
              serializedManifest,
              ...(request.signal === undefined
                ? {}
                : { signal: request.signal }),
            }))
          ) {
            throw new DeliveryBundleStoreProblem(
              "delivery_bundle.destination_invalid",
            );
          }
          return {
            bundleRelativePath: request.bundleRelativePath,
            status: "created",
          };
        } catch (error) {
          await safeRetainDeliveryStage({
            deliveryDirectory: deliveryHandle,
            stageName,
            retainedName: stageName.replace(
              ".delivery-bundle-stage-",
              ".delivery-bundle-retained-",
            ),
            stageIdentity,
          }).catch(() => undefined);
          throw error;
        }
      } finally {
        await Promise.all([
          packageHandle.close(),
          deliveryHandle.close(),
        ]);
      }
    } catch (error) {
      throw asDeliveryBundleStoreProblem(error);
    }
  }
}

async function existingBundleMatches(input: {
  bundlePath: string;
  files: readonly DeliveryManifestFile[];
  serializedManifest: string;
  signal?: AbortSignal;
}): Promise<boolean> {
  try {
    const bundleIdentity = await assertDirectory(input.bundlePath);
    const manifestBytes = Buffer.from(input.serializedManifest, "utf8");
    const manifestDirectories = await captureDestinationDirectoryIdentities(
      input.bundlePath,
      DELIVERY_MANIFEST_FILENAME,
      bundleIdentity,
    );
    await assertDestinationDirectoryIdentities(manifestDirectories);
    await inspectBoundedRegularFile({
      path: join(input.bundlePath, DELIVERY_MANIFEST_FILENAME),
      expectedBytes: manifestBytes.byteLength,
      maximumBytes: manifestBytes.byteLength,
      expectedSha256: sha256(manifestBytes),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      beforePathVerification: async () => {
        await assertDestinationDirectoryIdentities(manifestDirectories);
      },
    });
    await assertDestinationDirectoryIdentities(manifestDirectories);
    for (const file of input.files) {
      const fileDirectories = await captureDestinationDirectoryIdentities(
        input.bundlePath,
        file.relativePath,
        bundleIdentity,
      );
      await assertDestinationDirectoryIdentities(fileDirectories);
      await inspectBoundedRegularFile({
        path: join(input.bundlePath, ...file.relativePath.split("/")),
        expectedBytes: file.bytes,
        maximumBytes: file.bytes,
        expectedSha256: file.sha256,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        beforePathVerification: async () => {
          await assertDestinationDirectoryIdentities(fileDirectories);
        },
      });
      await assertDestinationDirectoryIdentities(fileDirectories);
    }
    if (!(await bundleTreeMatches(input.bundlePath, input.files))) {
      return false;
    }
    await assertDirectoryIdentity(input.bundlePath, bundleIdentity);
    return true;
  } catch (error) {
    if (
      input.signal?.aborted === true ||
      (error instanceof Error && error.name === "AbortError")
    ) {
      throw error;
    }
    return false;
  }
}

async function bundleTreeMatches(
  bundlePath: string,
  files: readonly DeliveryManifestFile[],
): Promise<boolean> {
  const expected = new Set<string>();
  addExpectedFile(expected, DELIVERY_MANIFEST_FILENAME);
  for (const file of files) {
    addExpectedFile(expected, file.relativePath);
  }
  const observed = new Set<string>();
  let visited = 0;

  const visit = async (
    directoryPath: string,
    relativeDirectory: string,
    depth: number,
  ): Promise<boolean> => {
    if (depth > maximumBundlePathDepth) return false;
    const directory = await opendir(directoryPath);
    for await (const entry of directory) {
      visited += 1;
      if (visited > maximumBundleTreeEntries) return false;
      const relativePath =
        relativeDirectory.length === 0
          ? entry.name
          : `${relativeDirectory}/${entry.name}`;
      const path = join(directoryPath, entry.name);
      const metadata = await lstat(path, { bigint: true });
      if (metadata.isSymbolicLink()) return false;
      if (metadata.isDirectory()) {
        if (!addObserved(observed, `directory:${pathIdentity(relativePath)}`)) {
          return false;
        }
        if (!(await visit(path, relativePath, depth + 1))) return false;
      } else if (metadata.isFile() && entry.name === ".DS_Store") {
        await inspectBoundedRegularFile({
          path,
          maximumBytes: maximumFinderMetadataBytes,
          expectedPrefix: finderDesktopServicesStorePrefix,
        });
      } else if (metadata.isFile()) {
        if (!addObserved(observed, `file:${pathIdentity(relativePath)}`)) {
          return false;
        }
      } else {
        return false;
      }
    }
    return true;
  };

  if (!(await visit(bundlePath, "", 0)) || observed.size !== expected.size) {
    return false;
  }
  return [...expected].every((entry) => observed.has(entry));
}

function addExpectedFile(entries: Set<string>, relativePath: string): void {
  const segments = relativePath.split("/");
  for (let index = 1; index < segments.length; index += 1) {
    entries.add(
      `directory:${pathIdentity(segments.slice(0, index).join("/"))}`,
    );
  }
  entries.add(`file:${pathIdentity(relativePath)}`);
}

function addObserved(entries: Set<string>, entry: string): boolean {
  if (entries.has(entry)) return false;
  entries.add(entry);
  return true;
}

function pathIdentity(relativePath: string): string {
  return unicodeCaseFold(relativePath);
}

async function inspectBoundedRegularFile(input: {
  path: string;
  expectedBytes?: number;
  expectedSha256?: string;
  expectedPrefix?: Uint8Array;
  maximumBytes: number;
  signal?: AbortSignal;
  beforePathVerification?: () => void | Promise<void>;
}): Promise<InspectedDeliverySourceFile> {
  input.signal?.throwIfAborted();
  const handle = await open(
    input.path,
    fileSystemConstants.O_RDONLY |
      fileSystemConstants.O_NOFOLLOW |
      fileSystemConstants.O_NONBLOCK,
  );
  let snapshot: RegularFileSnapshot;
  try {
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile() ||
      opened.nlink !== 1n ||
      opened.size > BigInt(input.maximumBytes) ||
      (input.expectedPrefix !== undefined &&
        opened.size < BigInt(input.expectedPrefix.byteLength)) ||
      (input.expectedBytes !== undefined &&
        opened.size !== BigInt(input.expectedBytes))
    ) {
      throw new Error("delivery bundle file identity mismatch");
    }
    snapshot = regularFileSnapshot(opened);
    const digest = createHash("sha256");
    const byteLength = Number(opened.size);
    const buffer = Buffer.allocUnsafe(
      Math.min(1024 * 1024, Math.max(1, byteLength)),
    );
    let position = 0;
    let prefixPosition = 0;
    while (position < byteLength) {
      input.signal?.throwIfAborted();
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.byteLength, byteLength - position),
        position,
      );
      if (bytesRead <= 0) {
        throw new Error("delivery bundle file changed while reading");
      }
      if (
        input.expectedPrefix !== undefined &&
        prefixPosition < input.expectedPrefix.byteLength
      ) {
        const comparedBytes = Math.min(
          bytesRead,
          input.expectedPrefix.byteLength - prefixPosition,
        );
        for (let index = 0; index < comparedBytes; index += 1) {
          if (buffer[index] !== input.expectedPrefix[prefixPosition + index]) {
            throw new Error("delivery bundle file signature mismatch");
          }
        }
        prefixPosition += comparedBytes;
      }
      digest.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    const afterRead = await handle.stat({ bigint: true });
    const observedSha256 = digest.digest("hex");
    if (!regularFileMatches(afterRead, snapshot)) {
      throw new Error("delivery bundle file changed while reading");
    }
    if (
      input.expectedSha256 !== undefined &&
      observedSha256 !== input.expectedSha256
    ) {
      throw new DeliveryBundleStoreProblem(
        "delivery_bundle.content_mismatch",
      );
    }
    input.signal?.throwIfAborted();
    await input.beforePathVerification?.();
    const pathMetadata = await lstat(input.path, { bigint: true });
    if (
      pathMetadata.isSymbolicLink() ||
      !regularFileMatches(pathMetadata, snapshot)
    ) {
      throw new Error("delivery bundle file path changed");
    }
    return { bytes: byteLength, sha256: observedSha256 };
  } finally {
    await handle.close();
  }
}

interface RegularFileSnapshot {
  device: bigint;
  inode: bigint;
  size: bigint;
  modifiedAtNanoseconds: bigint;
  changedAtNanoseconds: bigint;
  hardLinkCount: bigint;
}

function regularFileSnapshot(metadata: BigIntStats): RegularFileSnapshot {
  return {
    device: metadata.dev,
    inode: metadata.ino,
    size: metadata.size,
    modifiedAtNanoseconds: metadata.mtimeNs,
    changedAtNanoseconds: metadata.ctimeNs,
    hardLinkCount: metadata.nlink,
  };
}

function regularFileMatches(
  metadata: BigIntStats,
  expected: Readonly<RegularFileSnapshot>,
): boolean {
  return (
    metadata.isFile() &&
    !metadata.isSymbolicLink() &&
    metadata.dev === expected.device &&
    metadata.ino === expected.inode &&
    metadata.size === expected.size &&
    metadata.mtimeNs === expected.modifiedAtNanoseconds &&
    metadata.ctimeNs === expected.changedAtNanoseconds &&
    metadata.nlink === expected.hardLinkCount
  );
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertRequest(request: Readonly<DeliveryBundleExportRequest>): void {
  if (
    !isValidBundleLocationRequest(request) ||
    request.entries.length === 0 ||
    request.entries.length !== request.manifest.files.length
  ) {
    throw new DeliveryBundleStoreProblem("delivery_bundle.request_invalid");
  }
  if (request.entries.length > MAXIMUM_DELIVERY_MANIFEST_FILES) {
    throw new DeliveryBundleStoreProblem("delivery_bundle.resource_limit");
  }
  let totalBytes = 0;
  const destinations = new Set<string>();
  const destinationDirectories = new Set<string>();
  const manifestFilesByPath = new Map(
    request.manifest.files.map((file) => [
      pathIdentity(file.relativePath),
      file,
    ]),
  );
  for (const entry of request.entries) {
    const manifestFile = manifestFilesByPath.get(
      pathIdentity(entry.file.relativePath),
    );
    if (
      manifestFile === undefined ||
      !sameManifestFile(entry.file, manifestFile) ||
      !isProjectRelativePath(entry.sourceRelativePath) ||
      !isProjectRelativePath(entry.file.relativePath) ||
      entry.file.relativePath === DELIVERY_MANIFEST_FILENAME ||
      typeof entry.file.mediaType !== "string" ||
      entry.file.mediaType.length === 0 ||
      !/^[a-f0-9]{64}$/u.test(entry.file.sha256) ||
      !Number.isSafeInteger(entry.file.bytes) ||
      entry.file.bytes < 0
    ) {
      throw new DeliveryBundleStoreProblem("delivery_bundle.request_invalid");
    }
    const foldedDestination = unicodeCaseFold(entry.file.relativePath);
    if (destinations.has(foldedDestination)) {
      throw new DeliveryBundleStoreProblem("delivery_bundle.request_invalid");
    }
    const destinationSegments = foldedDestination.split("/");
    for (let index = 1; index < destinationSegments.length; index += 1) {
      const parent = destinationSegments.slice(0, index).join("/");
      if (destinations.has(parent)) {
        throw new DeliveryBundleStoreProblem("delivery_bundle.request_invalid");
      }
      destinationDirectories.add(parent);
    }
    if (destinationDirectories.has(foldedDestination)) {
      throw new DeliveryBundleStoreProblem("delivery_bundle.request_invalid");
    }
    destinations.add(foldedDestination);
    totalBytes += entry.file.bytes;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > maximumBundleBytes) {
      throw new DeliveryBundleStoreProblem("delivery_bundle.resource_limit");
    }
  }
}

function sameManifestFile(
  left: Readonly<DeliveryManifestFile>,
  right: Readonly<DeliveryManifestFile>,
): boolean {
  return (
    left.role === right.role &&
    left.relativePath === right.relativePath &&
    left.sha256 === right.sha256 &&
    left.mediaType === right.mediaType &&
    left.bytes === right.bytes
  );
}

function canonicalEntries(
  entries: readonly DeliveryBundleEntry[],
): DeliveryBundleEntry[] {
  return [...entries].sort((left, right) =>
    compareCodeUnits(left.file.relativePath, right.file.relativePath),
  );
}

function assertBundleLocationRequest(
  request: Readonly<DeliveryBundleInspectionRequest>,
): void {
  if (!isValidBundleLocationRequest(request)) {
    throw new DeliveryBundleStoreProblem("delivery_bundle.request_invalid");
  }
}

function isValidBundleLocationRequest(
  request: Readonly<{
    packagePath: string;
    bundleRelativePath: string;
  }>,
): boolean {
  if (
    typeof request.packagePath !== "string" ||
    request.packagePath.length === 0 ||
    !isAbsolute(request.packagePath) ||
    typeof request.bundleRelativePath !== "string"
  ) {
    return false;
  }
  const segments = request.bundleRelativePath.split("/");
  return (
    isProjectRelativePath(request.bundleRelativePath) &&
    request.bundleRelativePath.startsWith("delivery/") &&
    segments.length === 2 &&
    segments[1] !== undefined &&
    !segments[1].startsWith(".")
  );
}

function canonicalManifest(
  manifest: Readonly<DeliveryManifestDocument>,
): DeliveryManifestDocument {
  return {
    ...manifest,
    files: [...manifest.files].sort((left, right) =>
      compareCodeUnits(left.relativePath, right.relativePath),
    ),
  };
}

function assertManifestTreeResourceLimit(
  files: readonly DeliveryManifestFile[],
): void {
  const treeEntries = new Set<string>([
    `file:${pathIdentity(DELIVERY_MANIFEST_FILENAME)}`,
  ]);
  for (const file of files) {
    const segments = file.relativePath.split("/");
    if (segments.length - 1 > maximumBundlePathDepth) {
      throw new DeliveryBundleStoreProblem("delivery_bundle.resource_limit");
    }
    for (let index = 1; index < segments.length; index += 1) {
      treeEntries.add(
        `directory:${pathIdentity(segments.slice(0, index).join("/"))}`,
      );
      if (treeEntries.size > maximumBundleTreeEntries) {
        throw new DeliveryBundleStoreProblem(
          "delivery_bundle.resource_limit",
        );
      }
    }
    treeEntries.add(`file:${pathIdentity(file.relativePath)}`);
    if (treeEntries.size > maximumBundleTreeEntries) {
      throw new DeliveryBundleStoreProblem("delivery_bundle.resource_limit");
    }
  }
}

function assertSerializedManifestResourceLimit(serialized: string): void {
  if (Buffer.byteLength(serialized, "utf8") > maximumSerializedManifestBytes) {
    throw new DeliveryBundleStoreProblem("delivery_bundle.resource_limit");
  }
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isProjectRelativePath(value: string): boolean {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 1_024 ||
    value.startsWith("/") ||
    /^[A-Za-z]:\//u.test(value) ||
    value.includes("\\") ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    return false;
  }
  const segments = value.split("/");
  return segments.every(
    (segment) => segment.length > 0 && segment !== "." && segment !== "..",
  );
}

interface DirectoryIdentity {
  device: bigint;
  inode: bigint;
}

interface SourceDirectoryIdentity extends DirectoryIdentity {
  path: string;
}

interface DestinationDirectoryIdentity extends DirectoryIdentity {
  path: string;
}

async function captureSourceDirectoryIdentities(
  packagePath: string,
  sourceRelativePath: string,
  packageRoot: Readonly<DirectoryIdentity>,
): Promise<SourceDirectoryIdentity[]> {
  const identities: SourceDirectoryIdentity[] = [
    { path: packagePath, ...packageRoot },
  ];
  const parentSegments = sourceRelativePath.split("/").slice(0, -1);
  let currentPath = packagePath;
  for (const segment of parentSegments) {
    currentPath = join(currentPath, segment);
    let metadata;
    try {
      metadata = await lstat(currentPath, { bigint: true });
    } catch (error) {
      throw new DeliveryBundleStoreProblem("delivery_bundle.source_invalid", {
        cause: error,
      });
    }
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new DeliveryBundleStoreProblem("delivery_bundle.source_invalid");
    }
    identities.push({
      path: currentPath,
      device: metadata.dev,
      inode: metadata.ino,
    });
  }
  return identities;
}

async function assertSourceDirectoryIdentities(
  identities: readonly SourceDirectoryIdentity[],
): Promise<void> {
  for (const identity of identities) {
    let metadata;
    try {
      metadata = await lstat(identity.path, { bigint: true });
    } catch (error) {
      throw new DeliveryBundleStoreProblem("delivery_bundle.source_invalid", {
        cause: error,
      });
    }
    if (
      metadata.isSymbolicLink() ||
      !metadata.isDirectory() ||
      metadata.dev !== identity.device ||
      metadata.ino !== identity.inode
    ) {
      throw new DeliveryBundleStoreProblem("delivery_bundle.source_invalid");
    }
  }
}

async function captureDestinationDirectoryIdentities(
  stagePath: string,
  destinationRelativePath: string,
  stageRoot: Readonly<DirectoryIdentity>,
): Promise<DestinationDirectoryIdentity[]> {
  const identities: DestinationDirectoryIdentity[] = [
    { path: stagePath, ...stageRoot },
  ];
  const parentSegments = destinationRelativePath.split("/").slice(0, -1);
  let currentPath = stagePath;
  for (const segment of parentSegments) {
    currentPath = join(currentPath, segment);
    let metadata;
    try {
      metadata = await lstat(currentPath, { bigint: true });
    } catch (error) {
      throw new DeliveryBundleStoreProblem(
        "delivery_bundle.destination_invalid",
        { cause: error },
      );
    }
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new DeliveryBundleStoreProblem(
        "delivery_bundle.destination_invalid",
      );
    }
    identities.push({
      path: currentPath,
      device: metadata.dev,
      inode: metadata.ino,
    });
  }
  return identities;
}

async function assertDestinationDirectoryIdentities(
  identities: readonly DestinationDirectoryIdentity[],
): Promise<void> {
  for (const identity of identities) {
    let metadata;
    try {
      metadata = await lstat(identity.path, { bigint: true });
    } catch (error) {
      throw new DeliveryBundleStoreProblem(
        "delivery_bundle.destination_invalid",
        { cause: error },
      );
    }
    if (
      metadata.isSymbolicLink() ||
      !metadata.isDirectory() ||
      metadata.dev !== identity.device ||
      metadata.ino !== identity.inode
    ) {
      throw new DeliveryBundleStoreProblem(
        "delivery_bundle.destination_invalid",
      );
    }
  }
}

async function assertDirectory(path: string): Promise<DirectoryIdentity> {
  let metadata;
  try {
    metadata = await lstat(path, { bigint: true });
  } catch (error) {
    throw new DeliveryBundleStoreProblem("delivery_bundle.destination_invalid", {
      cause: error,
    });
  }
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new DeliveryBundleStoreProblem("delivery_bundle.destination_invalid");
  }
  return { device: metadata.dev, inode: metadata.ino };
}

async function assertSourceRootDirectory(
  path: string,
): Promise<DirectoryIdentity> {
  try {
    const metadata = await lstat(path, { bigint: true });
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new DeliveryBundleStoreProblem("delivery_bundle.source_invalid");
    }
    return { device: metadata.dev, inode: metadata.ino };
  } catch (error) {
    if (error instanceof DeliveryBundleStoreProblem) throw error;
    throw new DeliveryBundleStoreProblem("delivery_bundle.source_invalid", {
      cause: error,
    });
  }
}

async function directoryIdentity(path: string): Promise<DirectoryIdentity> {
  return assertDirectory(path);
}

async function assertDirectoryIdentity(
  path: string,
  expected: Readonly<DirectoryIdentity>,
): Promise<void> {
  const observed = await assertDirectory(path);
  if (observed.device !== expected.device || observed.inode !== expected.inode) {
    throw new DeliveryBundleStoreProblem("delivery_bundle.destination_invalid");
  }
}

async function openAnchoredDirectory(
  path: string,
  expected: Readonly<DirectoryIdentity>,
): Promise<FileHandle> {
  const handle = await open(
    path,
    fileSystemConstants.O_RDONLY |
      fileSystemConstants.O_DIRECTORY |
      fileSystemConstants.O_NOFOLLOW |
      fileSystemConstants.O_NONBLOCK,
  );
  try {
    const metadata = await handle.stat({ bigint: true });
    if (
      !metadata.isDirectory() ||
      metadata.dev !== expected.device ||
      metadata.ino !== expected.inode
    ) {
      throw new DeliveryBundleStoreProblem(
        "delivery_bundle.destination_invalid",
      );
    }
    return handle;
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

async function lstatIfPresent(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return null;
    }
    throw error;
  }
}

async function withDeliveryTransaction<T>(
  packagePath: string,
  operation: () => Promise<T>,
): Promise<T> {
  const key = resolve(packagePath);
  const previous = deliveryTransactionTails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolveGate) => {
    release = resolveGate;
  });
  const tail = previous.then(() => gate);
  deliveryTransactionTails.set(key, tail);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (deliveryTransactionTails.get(key) === tail) {
      deliveryTransactionTails.delete(key);
    }
  }
}

function asDeliveryBundleStoreProblem(
  error: unknown,
): DeliveryBundleStoreProblem {
  if (error instanceof DeliveryBundleStoreProblem) return error;
  if (error instanceof DeliveryContractProblem) {
    return new DeliveryBundleStoreProblem("delivery_bundle.request_invalid", {
      cause: error,
    });
  }
  if (
    error instanceof DarwinSafeDeliveryFileSystemProblem ||
    isDarwinSafeDeliveryFileSystemProblem(error)
  ) {
    const code = error.code;
    if (code === "safe_delivery_fs.aborted") {
      return new DeliveryBundleStoreProblem("delivery_bundle.aborted", {
        cause: error,
      });
    }
    if (code === "safe_delivery_fs.content_mismatch") {
      return new DeliveryBundleStoreProblem(
        "delivery_bundle.content_mismatch",
        { cause: error },
      );
    }
    if (code === "safe_delivery_fs.source_invalid") {
      return new DeliveryBundleStoreProblem("delivery_bundle.source_invalid", {
        cause: error,
      });
    }
    if (
      code === "safe_delivery_fs.destination_invalid" ||
      code === "safe_delivery_fs.unavailable"
    ) {
      return new DeliveryBundleStoreProblem(
        "delivery_bundle.destination_invalid",
        { cause: error },
      );
    }
    if (code === "safe_delivery_fs.request_invalid") {
      return new DeliveryBundleStoreProblem("delivery_bundle.request_invalid", {
        cause: error,
      });
    }
    if (code === "safe_delivery_fs.resource_limit") {
      return new DeliveryBundleStoreProblem("delivery_bundle.resource_limit", {
        cause: error,
      });
    }
    if (code === "safe_delivery_fs.conflict") {
      return new DeliveryBundleStoreProblem("delivery_bundle.conflict", {
        cause: error,
      });
    }
  }
  if (error instanceof Error && error.name === "AbortError") {
    return new DeliveryBundleStoreProblem("delivery_bundle.aborted", {
      cause: error,
    });
  }
  return new DeliveryBundleStoreProblem("delivery_bundle.failed", {
    cause: error,
  });
}

function isDarwinSafeDeliveryFileSystemProblem(
  error: unknown,
): error is { code: DarwinSafeDeliveryFileSystemProblem["code"] } {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code.startsWith("safe_delivery_fs.")
  );
}

import { createHash, randomUUID } from "node:crypto";
import { constants as fileSystemConstants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname } from "node:path";

import { ProductionProblem } from "../engine/production-engine";
import {
  readBoundedRegularFileBytesWithIdentity,
  type BoundedRegularFileIdentity,
} from "../node/bounded-regular-file";
import {
  DarwinSafeDeliveryFileSystemProblem,
  safeAssertCommittedProjectMigrationEvidence,
  safeAssertNoProjectMigrationEvidence,
  safeReplaceProjectMigrationFile,
  safeVerifyProjectMigrationFile,
  safeWriteProjectMigrationFile,
  type SafeProjectMigrationFileIdentity,
} from "../node/darwin-safe-delivery-fs";
import { isProjectId } from "../shared/project-id";
import {
  assertProjectDocument,
  assertProjectV1Document,
  migrateProjectV1Document,
  serializeProject,
  type LegacyProjectDocument,
} from "./project-document";
import type { ProjectManifest } from "./project-manifest";

export const currentProjectSchemaVersion = 2 as const;
export const maximumProjectDocumentBytes = 64 * 1024 * 1024;

export type ProjectFormatMigrationPhase =
  | "backup"
  | "stage"
  | "validation"
  | "publish";

export type ClassifiedProjectDocument =
  | {
      kind: "current";
      bytes: Buffer;
      identity: BoundedRegularFileIdentity;
      manifest: ProjectManifest;
    }
  | {
      kind: "legacy_v1";
      bytes: Buffer;
      identity: BoundedRegularFileIdentity;
      manifest: LegacyProjectDocument;
    }
  | {
      kind: "future";
      bytes: Buffer;
      identity: BoundedRegularFileIdentity;
      header: FutureProjectHeader;
    };

export interface FutureProjectHeader {
  schemaVersion: number;
  id: string;
  title: string;
}

export interface ProjectFormatMigrationBoundary {
  beforePhase?(phase: ProjectFormatMigrationPhase): void | Promise<void>;
  injectFailureAfterAtomicReplace?(): boolean | Promise<boolean>;
  injectRollbackFailure?(): boolean | Promise<boolean>;
}

export async function readClassifiedProjectDocument(
  projectPath: string,
): Promise<ClassifiedProjectDocument> {
  let bytes: Buffer;
  let identity: BoundedRegularFileIdentity;
  try {
    const read = await readBoundedRegularFileBytesWithIdentity(
      projectPath,
      maximumProjectDocumentBytes,
      { requireSingleLink: true },
    );
    bytes = read.bytes;
    identity = read.identity;
  } catch (error) {
    throw projectDocumentProblem(error);
  }

  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw projectDocumentProblem(error);
  }
  const schemaVersion = readSchemaVersion(value);
  if (schemaVersion === currentProjectSchemaVersion) {
    assertProjectDocument(value);
    return { kind: "current", bytes, identity, manifest: value };
  }
  if (schemaVersion === 1) {
    assertProjectV1Document(value);
    return { kind: "legacy_v1", bytes, identity, manifest: value };
  }
  const header = readFutureProjectHeader(value, schemaVersion);
  return { kind: "future", bytes, identity, header };
}

export function sameClassifiedProjectBytes(
  left: ClassifiedProjectDocument,
  right: ClassifiedProjectDocument,
): boolean {
  return left.kind === right.kind && left.bytes.equals(right.bytes);
}

export async function assertCommittedProjectMigrationEvidence(
  projectPath: string,
): Promise<void> {
  const packagePath = dirname(projectPath);
  let packageHandle: FileHandle | null = null;
  try {
    packageHandle = await open(
      packagePath,
      fileSystemConstants.O_RDONLY |
        fileSystemConstants.O_DIRECTORY |
        fileSystemConstants.O_NOFOLLOW,
    );
    await assertMigrationDirectoryBound(packagePath, packageHandle);
    await safeAssertCommittedProjectMigrationEvidence({
      packageDirectory: packageHandle,
    });
    await assertMigrationDirectoryBound(packagePath, packageHandle);
  } catch (error) {
    if (error instanceof ProductionProblem) {
      throw error;
    }
    throw projectMigrationRecoveryProblem(error);
  } finally {
    await packageHandle?.close().catch(() => undefined);
  }
}

export async function migrateProjectV1File(
  projectPath: string,
  classified: Extract<ClassifiedProjectDocument, { kind: "legacy_v1" }>,
  boundary: Readonly<ProjectFormatMigrationBoundary> = {},
): Promise<ProjectManifest> {
  const packagePath = dirname(projectPath);
  const projectName = basename(projectPath);
  const migrated = migrateProjectV1Document(classified.manifest);
  const migratedBytes = Buffer.from(serializeProject(migrated), "utf8");
  const sourceIdentity = projectMigrationIdentity(
    classified.identity,
    classified.bytes,
  );
  const backupName = `${projectName}.backup-v1-${sourceIdentity.sha256}`;
  const stageName = `.${projectName}.migration-v1-v2-${randomUUID()}`;
  const rollbackName =
    `.${projectName}.migration-v1-v2-rollback-${randomUUID()}`;
  let packageHandle: FileHandle | null = null;
  let backupIdentity: SafeProjectMigrationFileIdentity | null = null;
  let stageIdentity: SafeProjectMigrationFileIdentity | null = null;
  let operation: ProjectFormatMigrationPhase = "backup";
  let retainedEvidenceMayExist = false;

  try {
    packageHandle = await open(
      packagePath,
      fileSystemConstants.O_RDONLY |
        fileSystemConstants.O_DIRECTORY |
        fileSystemConstants.O_NOFOLLOW,
    );
    await assertMigrationDirectoryBound(packagePath, packageHandle);
    await safeAssertNoProjectMigrationEvidence({
      packageDirectory: packageHandle,
    });

    operation = "backup";
    await boundary.beforePhase?.(operation);
    await assertMigrationDirectoryBound(packagePath, packageHandle);
    retainedEvidenceMayExist = true;
    backupIdentity = await safeWriteProjectMigrationFile({
      packageDirectory: packageHandle,
      name: backupName,
      contents: classified.bytes,
      expectedSha256: sourceIdentity.sha256,
      allowExisting: true,
    });
    retainedEvidenceMayExist = false;

    operation = "stage";
    await boundary.beforePhase?.(operation);
    await assertMigrationDirectoryBound(packagePath, packageHandle);
    retainedEvidenceMayExist = true;
    stageIdentity = await safeWriteProjectMigrationFile({
      packageDirectory: packageHandle,
      name: stageName,
      contents: migratedBytes,
      expectedSha256: sha256(migratedBytes),
    });

    operation = "validation";
    await boundary.beforePhase?.(operation);
    await assertMigrationDirectoryBound(packagePath, packageHandle);
    await safeVerifyProjectMigrationFile({
      packageDirectory: packageHandle,
      name: stageName,
      expectedIdentity: stageIdentity,
    });
    const stagedValue: unknown = JSON.parse(migratedBytes.toString("utf8"));
    assertProjectDocument(stagedValue);

    operation = "publish";
    await boundary.beforePhase?.(operation);
    await assertMigrationDirectoryBound(packagePath, packageHandle);
    const current = await readClassifiedProjectDocument(projectPath);
    if (!sameClassifiedProjectBytes(classified, current)) {
      throw new ProductionProblem(
        "project.document_changed",
        "Project document changed while its format was being migrated.",
      );
    }
    const injectPostReplaceFailure =
      (await boundary.injectFailureAfterAtomicReplace?.()) === true;
    const injectRollbackFailure =
      (await boundary.injectRollbackFailure?.()) === true;
    await assertMigrationDirectoryBound(packagePath, packageHandle);
    await safeReplaceProjectMigrationFile({
      packageDirectory: packageHandle,
      stageName,
      stageIdentity,
      currentProjectIdentity: projectMigrationIdentity(
        current.identity,
        current.bytes,
      ),
      backupName,
      backupIdentity,
      rollbackName,
      injectPostReplaceFailure,
      injectRollbackFailure,
    });
    await assertMigrationDirectoryBound(packagePath, packageHandle);
    return migrated;
  } catch (error) {
    if (
      operation === "backup" &&
      error instanceof DarwinSafeDeliveryFileSystemProblem &&
      (error.code === "safe_delivery_fs.conflict" ||
        error.code === "safe_delivery_fs.content_mismatch")
    ) {
      throw new ProductionProblem(
        "project.migration_backup_conflict",
        "The existing Project migration backup does not match project.json.",
        { cause: error },
      );
    }
    if (
      retainedEvidenceMayExist ||
      (error instanceof DarwinSafeDeliveryFileSystemProblem &&
        error.code === "safe_delivery_fs.recovery_required")
    ) {
      throw projectMigrationRecoveryProblem(error);
    }
    if (error instanceof ProductionProblem) {
      throw error;
    }
    throw new ProductionProblem(
      "project.migration_failed",
      "Project format migration could not be completed safely.",
      { cause: error },
    );
  } finally {
    await packageHandle?.close().catch(() => undefined);
  }
}

function projectMigrationRecoveryProblem(error?: unknown): ProductionProblem {
  return new ProductionProblem(
    "project.recovery_required",
    "Project migration could not prove a committed or restored authority.",
    { cause: error },
  );
}

function projectMigrationIdentity(
  identity: BoundedRegularFileIdentity,
  bytes: Uint8Array,
): SafeProjectMigrationFileIdentity {
  return {
    device: identity.device,
    inode: identity.inode,
    byteLength: bytes.byteLength,
    sha256: sha256(bytes),
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function readSchemaVersion(value: unknown): number {
  if (
    typeof value !== "object" ||
    value === null ||
    !("schemaVersion" in value) ||
    !Number.isSafeInteger(value.schemaVersion) ||
    (value.schemaVersion as number) < 1
  ) {
    throw projectDocumentProblem();
  }
  return value.schemaVersion as number;
}

function readFutureProjectHeader(
  value: unknown,
  schemaVersion: number,
): FutureProjectHeader {
  if (
    schemaVersion <= currentProjectSchemaVersion ||
    typeof value !== "object" ||
    value === null ||
    !("id" in value) ||
    !isProjectId(value.id) ||
    !("title" in value) ||
    typeof value.title !== "string" ||
    value.title.length < 1 ||
    value.title.length > 200
  ) {
    throw projectDocumentProblem();
  }
  return { schemaVersion, id: value.id, title: value.title };
}

async function assertMigrationDirectoryBound(
  packagePath: string,
  packageHandle: FileHandle,
): Promise<void> {
  let opened: BigIntStats;
  let current: BigIntStats;
  try {
    [opened, current] = await Promise.all([
      packageHandle.stat({ bigint: true }),
      lstat(packagePath, { bigint: true }),
    ]);
  } catch (error) {
    throw projectRootChangedProblem(error);
  }
  if (
    !opened.isDirectory() ||
    !current.isDirectory() ||
    current.isSymbolicLink() ||
    opened.dev !== current.dev ||
    opened.ino !== current.ino
  ) {
    throw projectRootChangedProblem();
  }
}

function projectRootChangedProblem(cause?: unknown): ProductionProblem {
  return new ProductionProblem(
    "project.root_changed",
    "Project root changed while its format was being migrated.",
    cause === undefined ? undefined : { cause },
  );
}

function projectDocumentProblem(cause?: unknown): ProductionProblem {
  return new ProductionProblem(
    "project.document_invalid",
    "Project document does not match a supported format.",
    cause === undefined ? undefined : { cause },
  );
}

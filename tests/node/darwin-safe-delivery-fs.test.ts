import { createHash, randomUUID } from "node:crypto";
import { constants as fileSystemConstants } from "node:fs";
import {
  lstat,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  safeAssertCommittedProjectMigrationEvidence,
  safeAssertNoProjectMigrationEvidence,
  safeCreateDeliveryStage,
  safeReplaceProjectMigrationFile,
  safeVerifyProjectMigrationFile,
  safeWriteProjectMigrationFile,
  type SafeProjectMigrationFileIdentity,
} from "../../src/node/darwin-safe-delivery-fs";

const temporaryRoots: string[] = [];
const openDirectories: FileHandle[] = [];

afterEach(async () => {
  await Promise.all(
    openDirectories.splice(0).map((handle) => handle.close()),
  );
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("a packaged runtime never falls back to the development helper", async () => {
  const fixture = await createPackageFixture();
  const mutableProcess = process as NodeJS.Process & { resourcesPath?: string };
  const previousDescriptor = Object.getOwnPropertyDescriptor(
    mutableProcess,
    "resourcesPath",
  );
  Object.defineProperty(mutableProcess, "resourcesPath", {
    configurable: true,
    value: fixture.path,
  });
  try {
    await expect(
      safeCreateDeliveryStage({
        deliveryDirectory: fixture.directory,
        stageName: `.delivery-bundle-stage-${randomUUID()}`,
      }),
    ).rejects.toMatchObject({ code: "safe_delivery_fs.unavailable" });
  } finally {
    if (previousDescriptor === undefined) {
      Reflect.deleteProperty(mutableProcess, "resourcesPath");
    } else {
      Object.defineProperty(
        mutableProcess,
        "resourcesPath",
        previousDescriptor,
      );
    }
  }
});

test("blocks retry when any reserved migration evidence remains", async () => {
  const fixture = await createPackageFixture();
  await expect(
    safeAssertNoProjectMigrationEvidence({
      packageDirectory: fixture.directory,
    }),
  ).resolves.toBeUndefined();
  const bytes = Buffer.from("retained migration evidence\n", "utf8");
  await safeWriteProjectMigrationFile({
    packageDirectory: fixture.directory,
    name: migrationStageName(),
    contents: bytes,
    expectedSha256: sha256(bytes),
  });

  await expect(
    safeAssertNoProjectMigrationEvidence({
      packageDirectory: fixture.directory,
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.recovery_required" });
});

test("writes, reuses, and verifies an exact migration backup", async () => {
  const fixture = await createPackageFixture();
  const bytes = Buffer.from("legacy project bytes\n", "utf8");
  const expectedSha256 = sha256(bytes);
  const backupName = `project.json.backup-v1-${expectedSha256}`;

  const created = await safeWriteProjectMigrationFile({
    packageDirectory: fixture.directory,
    name: backupName,
    contents: bytes,
    expectedSha256,
    allowExisting: true,
  });
  const reused = await safeWriteProjectMigrationFile({
    packageDirectory: fixture.directory,
    name: backupName,
    contents: bytes,
    expectedSha256,
    allowExisting: true,
  });

  expect(reused).toEqual(created);
  await expect(
    safeVerifyProjectMigrationFile({
      packageDirectory: fixture.directory,
      name: backupName,
      expectedIdentity: created,
    }),
  ).resolves.toEqual(created);
});

test("retains owned evidence and fails closed when an identical backup wins publication", async () => {
  const fixture = await createPackageFixture();
  const bytes = Buffer.from("legacy project publication race\n", "utf8");
  const expectedSha256 = sha256(bytes);
  const backupName = `project.json.backup-v1-${expectedSha256}`;

  await expect(
    safeWriteProjectMigrationFile({
      packageDirectory: fixture.directory,
      name: backupName,
      contents: bytes,
      expectedSha256,
      allowExisting: true,
      injectBackupPublicationRace: true,
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.recovery_required" });

  await expect(readFile(join(fixture.path, backupName))).resolves.toEqual(bytes);
  const retainedNames = (await readdir(fixture.path)).filter((name) =>
    name.startsWith(".project.json.migration-v1-v2-rollback-"),
  );
  expect(retainedNames).toHaveLength(1);
  await expect(
    readFile(join(fixture.path, retainedNames[0]!)),
  ).resolves.toEqual(bytes);
});

test("rejects different bytes for an existing migration backup", async () => {
  const fixture = await createPackageFixture();
  const bytes = Buffer.from("legacy project bytes\n", "utf8");
  const differentBytes = Buffer.from("forged project bytes\n", "utf8");
  const expectedSha256 = sha256(bytes);
  const backupName = `project.json.backup-v1-${expectedSha256}`;
  await safeWriteProjectMigrationFile({
    packageDirectory: fixture.directory,
    name: backupName,
    contents: bytes,
    expectedSha256,
    allowExisting: true,
  });

  await expect(
    safeWriteProjectMigrationFile({
      packageDirectory: fixture.directory,
      name: backupName,
      contents: differentBytes,
      expectedSha256,
      allowExisting: true,
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.content_mismatch" });
  await expect(readFile(join(fixture.path, backupName))).resolves.toEqual(bytes);
});

test("requires the crash-safe publish path for permanent migration backups", async () => {
  const fixture = await createPackageFixture();
  const bytes = Buffer.from("legacy project bytes\n", "utf8");
  const expectedSha256 = sha256(bytes);
  const backupName = `project.json.backup-v1-${expectedSha256}`;

  await expect(
    safeWriteProjectMigrationFile({
      packageDirectory: fixture.directory,
      name: backupName,
      contents: bytes,
      expectedSha256,
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.request_invalid" });
  await expect(lstat(join(fixture.path, backupName))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("only replace can create a committed migration marker", async () => {
  const fixture = await createPackageFixture();
  const bytes = Buffer.from("forged commit marker\n", "utf8");

  await expect(
    safeWriteProjectMigrationFile({
      packageDirectory: fixture.directory,
      name: `.project.json.migration-v1-v2-committed-${randomUUID()}`,
      contents: bytes,
      expectedSha256: sha256(bytes),
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.request_invalid" });
});

test("atomically publishes a verified Project migration and preserves its exact backup", async () => {
  const fixture = await createPackageFixture();
  const migration = await prepareMigration(fixture);

  const published = await safeReplaceProjectMigrationFile({
    packageDirectory: fixture.directory,
    stageName: migration.stageName,
    stageIdentity: migration.stageIdentity,
    currentProjectIdentity: migration.currentProjectIdentity,
    backupName: migration.backupName,
    backupIdentity: migration.backupIdentity,
    rollbackName: migration.rollbackName,
  });

  expect(published).toEqual(migration.stageIdentity);
  await expect(
    safeAssertCommittedProjectMigrationEvidence({
      packageDirectory: fixture.directory,
    }),
  ).resolves.toBeUndefined();
  await expect(readFile(join(fixture.path, "project.json"))).resolves.toEqual(
    migration.nextBytes,
  );
  await expect(readFile(join(fixture.path, migration.backupName))).resolves.toEqual(
    migration.previousBytes,
  );
  await expect(readFile(join(fixture.path, migration.stageName))).resolves.toEqual(
    migration.previousBytes,
  );
  await expect(readFile(join(fixture.path, migration.rollbackName))).resolves.toEqual(
    migration.previousBytes,
  );
});

test("rolls project.json back before reporting an injected post-replace failure", async () => {
  const fixture = await createPackageFixture();
  const migration = await prepareMigration(fixture);

  await expect(
    safeReplaceProjectMigrationFile({
      packageDirectory: fixture.directory,
      stageName: migration.stageName,
      stageIdentity: migration.stageIdentity,
      currentProjectIdentity: migration.currentProjectIdentity,
      backupName: migration.backupName,
      backupIdentity: migration.backupIdentity,
      rollbackName: migration.rollbackName,
      injectPostReplaceFailure: true,
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.recovery_required" });

  await expect(readFile(join(fixture.path, "project.json"))).resolves.toEqual(
    migration.previousBytes,
  );
  await expect(readFile(join(fixture.path, migration.backupName))).resolves.toEqual(
    migration.previousBytes,
  );
  await expect(readFile(join(fixture.path, migration.stageName))).resolves.toEqual(
    migration.nextBytes,
  );
  await expect(readFile(join(fixture.path, migration.rollbackName))).resolves.toEqual(
    migration.previousBytes,
  );
  await expect(
    safeAssertNoProjectMigrationEvidence({
      packageDirectory: fixture.directory,
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.recovery_required" });
});

test("reports recovery-required separately when rollback cannot be completed", async () => {
  const fixture = await createPackageFixture();
  const migration = await prepareMigration(fixture);

  await expect(
    safeReplaceProjectMigrationFile({
      packageDirectory: fixture.directory,
      stageName: migration.stageName,
      stageIdentity: migration.stageIdentity,
      currentProjectIdentity: migration.currentProjectIdentity,
      backupName: migration.backupName,
      backupIdentity: migration.backupIdentity,
      rollbackName: migration.rollbackName,
      injectPostReplaceFailure: true,
      injectRollbackFailure: true,
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.recovery_required" });

  await expect(readFile(join(fixture.path, "project.json"))).resolves.toEqual(
    migration.nextBytes,
  );
  await expect(readFile(join(fixture.path, migration.backupName))).resolves.toEqual(
    migration.previousBytes,
  );
  await expect(
    safeAssertCommittedProjectMigrationEvidence({
      packageDirectory: fixture.directory,
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.recovery_required" });
});

test("restores the exact original project when the stage name changes before publication", async () => {
  const fixture = await createPackageFixture();
  const migration = await prepareMigration(fixture);

  await expect(
    safeReplaceProjectMigrationFile({
      packageDirectory: fixture.directory,
      stageName: migration.stageName,
      stageIdentity: migration.stageIdentity,
      currentProjectIdentity: migration.currentProjectIdentity,
      backupName: migration.backupName,
      backupIdentity: migration.backupIdentity,
      rollbackName: migration.rollbackName,
      injectStageNameSubstitution: true,
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.recovery_required" });

  await expect(readFile(join(fixture.path, "project.json"))).resolves.toEqual(
    migration.previousBytes,
  );
  const restored = await lstat(join(fixture.path, "project.json"), {
    bigint: true,
  });
  expect(restored.dev).toBe(migration.currentProjectIdentity.device);
  expect(restored.ino).toBe(migration.currentProjectIdentity.inode);
  await expect(readFile(join(fixture.path, migration.backupName))).resolves.toEqual(
    migration.previousBytes,
  );
  await expect(readFile(join(fixture.path, migration.stageName))).resolves.toEqual(
    migration.previousBytes,
  );
  await expect(readFile(join(fixture.path, migration.rollbackName))).resolves.toEqual(
    migration.nextBytes,
  );
});

test("rechecks every held name after commit-marker fsync and rolls back on substitution", async () => {
  const fixture = await createPackageFixture();
  const migration = await prepareMigration(fixture);

  await expect(
    safeReplaceProjectMigrationFile({
      packageDirectory: fixture.directory,
      stageName: migration.stageName,
      stageIdentity: migration.stageIdentity,
      currentProjectIdentity: migration.currentProjectIdentity,
      backupName: migration.backupName,
      backupIdentity: migration.backupIdentity,
      rollbackName: migration.rollbackName,
      injectPostCommitMarkerSubstitution: true,
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.recovery_required" });

  await expect(readFile(join(fixture.path, "project.json"))).resolves.toEqual(
    migration.previousBytes,
  );
  await expect(readFile(join(fixture.path, migration.backupName))).resolves.toEqual(
    migration.previousBytes,
  );
  await expect(
    safeAssertNoProjectMigrationEvidence({
      packageDirectory: fixture.directory,
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.recovery_required" });
});

test("refuses publication when the backup pathname no longer has its pinned identity", async () => {
  const fixture = await createPackageFixture();
  const migration = await prepareMigration(fixture);
  const backupPath = join(fixture.path, migration.backupName);
  await rm(backupPath);
  await writeFile(backupPath, migration.previousBytes, { mode: 0o600 });

  await expect(
    safeReplaceProjectMigrationFile({
      packageDirectory: fixture.directory,
      stageName: migration.stageName,
      stageIdentity: migration.stageIdentity,
      currentProjectIdentity: migration.currentProjectIdentity,
      backupName: migration.backupName,
      backupIdentity: migration.backupIdentity,
      rollbackName: migration.rollbackName,
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.recovery_required" });

  await expect(readFile(join(fixture.path, "project.json"))).resolves.toEqual(
    migration.previousBytes,
  );
  await expect(readFile(join(fixture.path, migration.stageName))).resolves.toEqual(
    migration.nextBytes,
  );
  await expect(
    lstat(join(fixture.path, migration.rollbackName)),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

test("the committed gate binds immutable evidence without hash-locking later v2 saves", async () => {
  const fixture = await createPackageFixture();
  const migration = await prepareMigration(fixture);
  await safeReplaceProjectMigrationFile({
    packageDirectory: fixture.directory,
    stageName: migration.stageName,
    stageIdentity: migration.stageIdentity,
    currentProjectIdentity: migration.currentProjectIdentity,
    backupName: migration.backupName,
    backupIdentity: migration.backupIdentity,
    rollbackName: migration.rollbackName,
  });
  const committedNames = (await readdir(fixture.path)).filter((name) =>
    name.startsWith(".project.json.migration-v1-v2-committed-"),
  );
  expect(committedNames).toHaveLength(1);

  await writeFile(
    join(fixture.path, "project.json"),
    Buffer.from('{"schemaVersion":2,"savedAgain":true}\n', "utf8"),
  );
  await expect(
    safeAssertCommittedProjectMigrationEvidence({
      packageDirectory: fixture.directory,
    }),
  ).resolves.toBeUndefined();

  await writeFile(
    join(fixture.path, migration.backupName),
    Buffer.alloc(migration.previousBytes.byteLength, 0x20),
  );
  await expect(
    safeAssertCommittedProjectMigrationEvidence({
      packageDirectory: fixture.directory,
    }),
  ).rejects.toMatchObject({ code: "safe_delivery_fs.recovery_required" });
});

async function createPackageFixture(): Promise<{
  path: string;
  directory: FileHandle;
}> {
  const path = await mkdtemp(join(tmpdir(), "static-comic-project-migration-fs-"));
  temporaryRoots.push(path);
  const directory = await open(
    path,
    fileSystemConstants.O_RDONLY |
      fileSystemConstants.O_DIRECTORY |
      fileSystemConstants.O_NOFOLLOW,
  );
  openDirectories.push(directory);
  return { path, directory };
}

async function prepareMigration(fixture: {
  path: string;
  directory: FileHandle;
}): Promise<{
  previousBytes: Buffer;
  nextBytes: Buffer;
  currentProjectIdentity: SafeProjectMigrationFileIdentity;
  backupName: string;
  backupIdentity: SafeProjectMigrationFileIdentity;
  stageName: string;
  stageIdentity: SafeProjectMigrationFileIdentity;
  rollbackName: string;
}> {
  const previousBytes = Buffer.from('{"schemaVersion":1}\n', "utf8");
  const nextBytes = Buffer.from('{"schemaVersion":2}\n', "utf8");
  const projectPath = join(fixture.path, "project.json");
  await writeFile(projectPath, previousBytes, { mode: 0o600 });
  const projectMetadata = await lstat(projectPath, { bigint: true });
  const currentProjectIdentity: SafeProjectMigrationFileIdentity = {
    device: projectMetadata.dev,
    inode: projectMetadata.ino,
    byteLength: previousBytes.byteLength,
    sha256: sha256(previousBytes),
  };
  const backupName = `project.json.backup-v1-${currentProjectIdentity.sha256}`;
  const backupIdentity = await safeWriteProjectMigrationFile({
    packageDirectory: fixture.directory,
    name: backupName,
    contents: previousBytes,
    expectedSha256: currentProjectIdentity.sha256,
    allowExisting: true,
  });
  const stageName = migrationStageName();
  const stageIdentity = await safeWriteProjectMigrationFile({
    packageDirectory: fixture.directory,
    name: stageName,
    contents: nextBytes,
    expectedSha256: sha256(nextBytes),
  });
  return {
    previousBytes,
    nextBytes,
    currentProjectIdentity,
    backupName,
    backupIdentity,
    stageName,
    stageIdentity,
    rollbackName: `.project.json.migration-v1-v2-rollback-${randomUUID()}`,
  };
}

function migrationStageName(): string {
  return `.project.json.migration-v1-v2-${randomUUID()}`;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

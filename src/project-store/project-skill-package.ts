import { createHash } from "node:crypto";
import { constants as fileSystemConstants } from "node:fs";
import type { BigIntStats } from "node:fs";
import {
  lstat,
  open,
  opendir,
  realpath
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import { ProductionProblem } from "../engine/production-engine";

interface ProjectSkillPackageEntrySnapshot {
  changedAtNanoseconds: bigint;
  device: bigint;
  inode: bigint;
  modifiedAtNanoseconds: bigint;
  size: bigint;
}

interface ProjectSkillPackageFile {
  absolutePath: string;
  byteLength: number;
  relativePathBytes: Buffer;
  snapshot: ProjectSkillPackageEntrySnapshot;
}

interface ProjectSkillPackageDirectory {
  absolutePath: string;
  snapshot: ProjectSkillPackageEntrySnapshot;
}

const maximumProjectSkillPackageFiles = 512;
const maximumProjectSkillPackageEntries = 1_024;
const maximumProjectSkillPackageDirectoryDepth = 32;
const maximumProjectSkillFileBytes = 16 * 1024 * 1024;
const maximumProjectSkillPackageBytes = 64 * 1024 * 1024;
const projectSkillHashChunkBytes = 64 * 1024;

export async function hashProjectSkillPackage(
  input: {
    agentsDirectory: string;
    packagePath: string;
    skillDirectory: string;
    skillsDirectory: string;
  }
): Promise<string> {
  const packageRealPath = await realpath(input.packagePath);
  const agentsDirectoryMetadata = await lstat(input.agentsDirectory, {
    bigint: true
  });
  assertDirectory(agentsDirectoryMetadata);
  const agentsDirectorySnapshot = snapshotEntry(agentsDirectoryMetadata);
  const agentsDirectoryRealPath = await realpath(input.agentsDirectory);
  if (
    agentsDirectoryRealPath === packageRealPath ||
    !isPathContainedBy(packageRealPath, agentsDirectoryRealPath)
  ) {
    throw skillPackageProblem();
  }

  const skillsDirectoryMetadata = await lstat(input.skillsDirectory, {
    bigint: true
  });
  assertDirectory(skillsDirectoryMetadata);
  const skillsDirectorySnapshot = snapshotEntry(skillsDirectoryMetadata);
  const skillsDirectoryRealPath = await realpath(input.skillsDirectory);
  if (
    skillsDirectoryRealPath === agentsDirectoryRealPath ||
    !isPathContainedBy(agentsDirectoryRealPath, skillsDirectoryRealPath)
  ) {
    throw skillPackageProblem();
  }
  await assertContainedEntrySnapshot(
    input.skillsDirectory,
    skillsDirectorySnapshot,
    skillsDirectoryRealPath,
    "directory"
  );

  const skillDirectoryMetadata = await lstat(input.skillDirectory, {
    bigint: true
  });
  assertDirectory(skillDirectoryMetadata);
  const skillDirectoryRealPath = await realpath(input.skillDirectory);
  if (
    skillDirectoryRealPath === skillsDirectoryRealPath ||
    !isPathContainedBy(skillsDirectoryRealPath, skillDirectoryRealPath)
  ) {
    throw skillPackageProblem();
  }

  const budget = { entries: 0 };
  const directories: ProjectSkillPackageDirectory[] = [];
  const files: ProjectSkillPackageFile[] = [];
  await collectProjectSkillPackageFiles(
    input.skillDirectory,
    [],
    budget,
    directories,
    files,
    skillDirectoryRealPath,
    snapshotEntry(skillDirectoryMetadata)
  );
  assertPackageByteLimit(files);
  files.sort((left, right) =>
    Buffer.compare(left.relativePathBytes, right.relativePathBytes)
  );

  const hash = createHash("sha256");
  const chunk = Buffer.allocUnsafe(projectSkillHashChunkBytes);
  hash.update("staticcomic-skill-package-v1\0", "utf8");
  for (const file of files) {
    await assertContainedEntrySnapshot(
      file.absolutePath,
      file.snapshot,
      skillDirectoryRealPath,
      "file"
    );
    const handle = await openProjectSkillFile(file.absolutePath);
    try {
      const openedMetadata = await handle.stat({ bigint: true });
      if (
        !openedMetadata.isFile() ||
        !matchesSnapshot(openedMetadata, file.snapshot)
      ) {
        throw skillPackageChangedProblem();
      }

      hash.update(unsignedIntegerBytes(file.relativePathBytes.byteLength, 4));
      hash.update(file.relativePathBytes);
      hash.update(unsignedIntegerBytes(file.byteLength, 8));

      let bytesReadTotal = 0;
      while (bytesReadTotal < file.byteLength) {
        const { bytesRead } = await handle.read(
          chunk,
          0,
          Math.min(chunk.byteLength, file.byteLength - bytesReadTotal),
          null
        );
        if (bytesRead === 0) {
          break;
        }
        bytesReadTotal += bytesRead;
        hash.update(chunk.subarray(0, bytesRead));
      }

      const finalMetadata = await handle.stat({ bigint: true });
      if (
        bytesReadTotal !== file.byteLength ||
        !finalMetadata.isFile() ||
        !matchesSnapshot(finalMetadata, file.snapshot)
      ) {
        throw skillPackageChangedProblem();
      }
    } finally {
      await handle.close();
    }
    await assertContainedEntrySnapshot(
      file.absolutePath,
      file.snapshot,
      skillDirectoryRealPath,
      "file"
    );
  }

  for (const directory of directories) {
    await assertContainedEntrySnapshot(
      directory.absolutePath,
      directory.snapshot,
      skillDirectoryRealPath,
      "directory"
    );
  }

  await assertContainedEntrySnapshot(
    input.skillsDirectory,
    skillsDirectorySnapshot,
    skillsDirectoryRealPath,
    "directory"
  );
  await assertContainedEntrySnapshot(
    input.agentsDirectory,
    agentsDirectorySnapshot,
    agentsDirectoryRealPath,
    "directory"
  );
  if ((await realpath(input.packagePath)) !== packageRealPath) {
    throw skillPackageChangedProblem();
  }
  return hash.digest("hex");
}

async function collectProjectSkillPackageFiles(
  directory: string,
  relativeSegments: string[],
  budget: { entries: number },
  directories: ProjectSkillPackageDirectory[],
  files: ProjectSkillPackageFile[],
  skillDirectoryRealPath: string,
  expectedDirectorySnapshot: ProjectSkillPackageEntrySnapshot
): Promise<void> {
  await assertContainedEntrySnapshot(
    directory,
    expectedDirectorySnapshot,
    skillDirectoryRealPath,
    "directory"
  );
  directories.push({
    absolutePath: directory,
    snapshot: expectedDirectorySnapshot
  });
  const entries = await opendir(directory);
  for await (const entry of entries) {
    if (budget.entries >= maximumProjectSkillPackageEntries) {
      throw skillPackageLimitProblem();
    }
    budget.entries += 1;
    if (!isSafeProjectSkillPathSegment(entry.name)) {
      throw skillPackageProblem();
    }
    const absolutePath = join(directory, entry.name);
    const metadata = await lstat(absolutePath, { bigint: true });
    if (entry.isSymbolicLink() || metadata.isSymbolicLink()) {
      throw projectSymlinkProblem();
    }
    const nextSegments = [...relativeSegments, entry.name];
    if (metadata.isDirectory()) {
      if (nextSegments.length > maximumProjectSkillPackageDirectoryDepth) {
        throw skillPackageLimitProblem();
      }
      await collectProjectSkillPackageFiles(
        absolutePath,
        nextSegments,
        budget,
        directories,
        files,
        skillDirectoryRealPath,
        snapshotEntry(metadata)
      );
      continue;
    }
    if (!metadata.isFile()) {
      throw skillPackageProblem();
    }
    const byteLength = boundedFileByteLength(metadata.size);
    if (files.length >= maximumProjectSkillPackageFiles) {
      throw skillPackageLimitProblem();
    }
    const relativePath = nextSegments.join("/");
    const snapshot = snapshotEntry(metadata);
    await assertContainedEntrySnapshot(
      absolutePath,
      snapshot,
      skillDirectoryRealPath,
      "file"
    );
    files.push({
      absolutePath,
      byteLength,
      relativePathBytes: Buffer.from(relativePath, "utf8"),
      snapshot
    });
  }
  await assertContainedEntrySnapshot(
    directory,
    expectedDirectorySnapshot,
    skillDirectoryRealPath,
    "directory"
  );
}

async function assertContainedEntrySnapshot(
  path: string,
  expectedSnapshot: ProjectSkillPackageEntrySnapshot,
  skillDirectoryRealPath: string,
  kind: "directory" | "file"
): Promise<void> {
  const metadata = await lstat(path, { bigint: true });
  if (metadata.isSymbolicLink()) {
    throw projectSymlinkProblem();
  }
  if (
    (kind === "directory" ? !metadata.isDirectory() : !metadata.isFile()) ||
    !matchesSnapshot(metadata, expectedSnapshot)
  ) {
    throw skillPackageChangedProblem();
  }
  const entryRealPath = await realpath(path);
  if (!isPathContainedBy(skillDirectoryRealPath, entryRealPath)) {
    throw skillPackageProblem();
  }
}

async function openProjectSkillFile(path: string): Promise<FileHandle> {
  try {
    return await open(
      path,
      fileSystemConstants.O_RDONLY | fileSystemConstants.O_NOFOLLOW
    );
  } catch (error) {
    if (hasErrorCode(error, "ELOOP")) {
      throw projectSymlinkProblem();
    }
    throw error;
  }
}

function assertPackageByteLimit(files: ProjectSkillPackageFile[]): void {
  let packageByteLength = 0;
  for (const file of files) {
    if (
      file.byteLength >
      maximumProjectSkillPackageBytes - packageByteLength
    ) {
      throw skillPackageLimitProblem();
    }
    packageByteLength += file.byteLength;
  }
}

function boundedFileByteLength(size: bigint): number {
  if (size < 0n || size > BigInt(maximumProjectSkillFileBytes)) {
    throw skillPackageLimitProblem();
  }
  return Number(size);
}

function snapshotEntry(
  metadata: BigIntStats
): ProjectSkillPackageEntrySnapshot {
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
  expected: ProjectSkillPackageEntrySnapshot
): boolean {
  return (
    metadata.dev === expected.device &&
    metadata.ino === expected.inode &&
    metadata.size === expected.size &&
    metadata.mtimeNs === expected.modifiedAtNanoseconds &&
    metadata.ctimeNs === expected.changedAtNanoseconds
  );
}

function assertDirectory(metadata: BigIntStats): void {
  if (metadata.isSymbolicLink()) {
    throw projectSymlinkProblem();
  }
  if (!metadata.isDirectory()) {
    throw skillPackageProblem();
  }
}

function isPathContainedBy(rootPath: string, candidatePath: string): boolean {
  const relativePath = relative(rootPath, candidatePath);
  return (
    relativePath === "" ||
    (relativePath !== ".." &&
      !relativePath.startsWith(`..${sep}`) &&
      !isAbsolute(relativePath))
  );
}

function isSafeProjectSkillPathSegment(value: string): boolean {
  return (
    value.length > 0 &&
    value !== "." &&
    value !== ".." &&
    !value.includes("/") &&
    !value.includes("\\")
  );
}

function unsignedIntegerBytes(value: number, byteLength: 4 | 8): Buffer {
  const bytes = Buffer.alloc(byteLength);
  if (byteLength === 4) {
    bytes.writeUInt32BE(value);
  } else {
    bytes.writeBigUInt64BE(BigInt(value));
  }
  return bytes;
}

function projectSymlinkProblem(): ProductionProblem {
  return new ProductionProblem(
    "agent.project_symlink_forbidden",
    "Agent Profile assets cannot use symbolic links."
  );
}

function skillPackageProblem(): ProductionProblem {
  return new ProductionProblem(
    "agent.skill_package_invalid",
    "An Agent Skill package contains an unsupported entry."
  );
}

function skillPackageChangedProblem(): ProductionProblem {
  return new ProductionProblem(
    "agent.skill_package_changed",
    "An Agent Skill package changed while it was being inspected."
  );
}

function skillPackageLimitProblem(): ProductionProblem {
  return new ProductionProblem(
    "agent.skill_package_limit_exceeded",
    "An Agent Skill package exceeds the supported size limits."
  );
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

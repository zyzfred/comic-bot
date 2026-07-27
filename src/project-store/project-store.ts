import { randomUUID } from "node:crypto";
import {
  access,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  unlink
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { ProductionProblem } from "../engine/production-engine";
import type { PrimaryAspectRatio } from "../shared/production-contract";
import { projectPackageSuffix } from "../shared/project-package";
import {
  assertProjectDocument,
  projectRevision,
  serializeProject
} from "./project-document";
import type { ProjectManifest } from "./project-manifest";

export interface OpenProject {
  packagePath: string;
  manifest: ProjectManifest;
  revision: string;
}

interface CreateProjectInput {
  packagePath: string;
  title: string;
  primaryAspectRatio: PrimaryAspectRatio;
}

export class ProjectStore {
  private currentProject: OpenProject | null = null;
  private lockHandle: FileHandle | null = null;

  async create(input: CreateProjectInput): Promise<OpenProject> {
    this.assertNoProjectOpen();
    assertPackagePath(input.packagePath);
    const title = input.title.trim();
    if (title.length === 0 || title.length > 200) {
      throw new ProductionProblem(
        "project.title_invalid",
        "Project title must contain between 1 and 200 characters."
      );
    }

    await assertPathMissing(input.packagePath);
    const temporaryPackagePath = `${input.packagePath}.tmp-${randomUUID()}`;
    const manifest = createProjectManifest(title, input.primaryAspectRatio);
    assertProjectDocument(manifest);

    try {
      await mkdir(temporaryPackagePath);
      await createPackageDirectories(temporaryPackagePath);
      await atomicWriteFile(
        join(temporaryPackagePath, "project.json"),
        serializeProject(manifest)
      );
      await syncDirectory(temporaryPackagePath);
      await rename(temporaryPackagePath, input.packagePath);
      await syncDirectory(dirname(input.packagePath));
    } catch (error) {
      await rm(temporaryPackagePath, { recursive: true, force: true });
      throw asProjectProblem("project.create_failed", error);
    }

    return this.open(input.packagePath);
  }

  async open(packagePath: string): Promise<OpenProject> {
    this.assertNoProjectOpen();
    assertPackagePath(packagePath);
    await this.acquireLock(packagePath);

    try {
      const serializedProject = await readFile(
        join(packagePath, "project.json"),
        "utf8"
      );
      const value: unknown = JSON.parse(serializedProject);
      assertProjectDocument(value);
      this.currentProject = {
        packagePath,
        manifest: value,
        revision: projectRevision(serializeProject(value))
      };
      return this.currentProject;
    } catch (error) {
      await this.releaseLock(packagePath);
      throw asProjectProblem("project.open_failed", error);
    }
  }

  inspect(): OpenProject {
    if (this.currentProject === null) {
      throw new ProductionProblem(
        "project.not_open",
        "No Project is currently open."
      );
    }
    return this.currentProject;
  }

  async close(): Promise<void> {
    if (this.currentProject === null) {
      return;
    }
    const { packagePath } = this.currentProject;
    this.currentProject = null;
    await this.releaseLock(packagePath);
  }

  private assertNoProjectOpen(): void {
    if (this.currentProject !== null || this.lockHandle !== null) {
      throw new ProductionProblem(
        "project.already_open",
        "Close the current Project before opening another one."
      );
    }
  }

  private async acquireLock(packagePath: string): Promise<void> {
    const lockPath = join(packagePath, "project.lock");

    for (let attempt = 0; attempt < 2; attempt += 1) {
      let candidateHandle: FileHandle | null = null;
      try {
        candidateHandle = await open(lockPath, "wx");
        await candidateHandle.writeFile(`${process.pid}\n`, "utf8");
        await candidateHandle.sync();
        this.lockHandle = candidateHandle;
        return;
      } catch (error) {
        await candidateHandle?.close();
        if (candidateHandle !== null) {
          await unlinkIfPresent(lockPath);
        }
        this.lockHandle = null;

        const mayRetry =
          attempt === 0 &&
          isExistingPathError(error) &&
          (await removeStaleLock(lockPath));
        if (!mayRetry) {
          throw asProjectProblem("project.locked", error);
        }
      }
    }
  }

  private async releaseLock(packagePath: string): Promise<void> {
    const handle = this.lockHandle;
    this.lockHandle = null;
    await handle?.close();
    try {
      await unlink(join(packagePath, "project.lock"));
    } catch (error) {
      if (!isMissingPathError(error)) {
        throw error;
      }
    }
  }
}

function createProjectManifest(
  title: string,
  primaryAspectRatio: PrimaryAspectRatio
): ProjectManifest {
  const timestamp = new Date().toISOString();
  const output =
    primaryAspectRatio === "9:16"
      ? { width: 1440, height: 2560 }
      : { width: 2560, height: 1440 };
  const allowedSourceRatios =
    primaryAspectRatio === "9:16"
      ? (["9:16", "3:4", "4:3"] as const)
      : (["16:9", "21:9", "4:3"] as const);

  return {
    schemaVersion: 1,
    id: `project_${randomUUID()}`,
    title,
    createdAt: timestamp,
    updatedAt: timestamp,
    primaryAspectRatio,
    output: {
      resolutionPreset: "2k",
      fps: 30,
      width: output.width,
      height: output.height,
      videoCodec: "h264",
      audioCodec: "aac"
    },
    durationPolicy: {
      minimumSeconds: 300,
      preferredCharactersPerMinute: 320,
      fallbackCharactersPerMinute: 300,
      allowStoryExtension: true,
      shortfallPolicy: "manual_editing"
    },
    narration: {
      provider: "minimax",
      model: "speech-02-hd",
      defaultGender: "male",
      voiceId: "fantasy-male-default",
      secretSlotId: "secret_slot_minimax_api_key",
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1
      }
    },
    imageGeneration: {
      provider: "jimeng_chrome",
      model: "jimeng-4.6",
      quality: "2k",
      requestedCandidates: 4,
      selectionPolicy: "first_successful",
      allowedSourceRatios: [...allowedSourceRatios],
      maxAttemptsPerShot: 3
    },
    sources: [],
    episodes: [],
    agentProfileRefs: {
      scriptEditor: "profile_script_editor",
      characterDesigner: "profile_character_designer",
      storyboardDirector: "profile_storyboard_director",
      promptWriter: "profile_prompt_writer",
      timelineReviewer: "profile_timeline_reviewer"
    },
    defaultBgmAssetIds: []
  };
}

async function createPackageDirectories(packagePath: string): Promise<void> {
  const directories = [
    "sources/analysis",
    "characters/references",
    "episodes",
    "agents/runs",
    "dag",
    "artifacts",
    "logs",
    "delivery"
  ];
  await Promise.all(
    directories.map((relativePath) =>
      mkdir(join(packagePath, relativePath), { recursive: true })
    )
  );
}

async function atomicWriteFile(path: string, contents: string): Promise<void> {
  const directory = dirname(path);
  const temporaryPath = join(
    directory,
    `.${basename(path)}.tmp-${randomUUID()}`
  );
  let handle: FileHandle | null = null;

  try {
    handle = await open(temporaryPath, "wx");
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(temporaryPath, path);
    await syncDirectory(directory);
  } catch (error) {
    await handle?.close();
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function assertPathMissing(path: string): Promise<void> {
  try {
    await access(path);
  } catch (error) {
    if (isMissingPathError(error)) {
      return;
    }
    throw error;
  }
  throw new ProductionProblem(
    "project.already_exists",
    "A file or folder already exists at the selected Project path."
  );
}

function assertPackagePath(packagePath: string): void {
  if (!packagePath.endsWith(projectPackageSuffix)) {
    throw new ProductionProblem(
      "project.path_invalid",
      `Project packages must end with ${projectPackageSuffix}.`
    );
  }
}

function isMissingPathError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function isExistingPathError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "EEXIST"
  );
}

async function removeStaleLock(lockPath: string): Promise<boolean> {
  let ownerText: string;
  try {
    ownerText = await readFile(lockPath, "utf8");
  } catch (error) {
    if (isMissingPathError(error)) {
      return true;
    }
    throw error;
  }

  const ownerPid = parseLockOwnerPid(ownerText);
  if (ownerPid === null || isProcessAlive(ownerPid)) {
    return false;
  }

  await unlinkIfPresent(lockPath);
  return true;
}

function parseLockOwnerPid(ownerText: string): number | null {
  const normalized = ownerText.trim();
  if (!/^[1-9]\d*$/u.test(normalized)) {
    return null;
  }
  const ownerPid = Number(normalized);
  return Number.isSafeInteger(ownerPid) ? ownerPid : null;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(
      error instanceof Error &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ESRCH"
    );
  }
}

async function unlinkIfPresent(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (!isMissingPathError(error)) {
      throw error;
    }
  }
}

function asProjectProblem(code: string, error: unknown): ProductionProblem {
  if (error instanceof ProductionProblem) {
    return error;
  }
  return new ProductionProblem(code, "The Project operation could not be completed.", {
    cause: error
  });
}

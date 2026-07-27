import { createHash, randomUUID } from "node:crypto";
import {
  access,
  lstat,
  mkdir,
  open,
  opendir,
  readFile,
  rename,
  rm,
  unlink
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { ProductionProblem } from "../engine/production-engine";
import {
  BoundedRegularFileProblem,
  readBoundedRegularFileUtf8
} from "../node/bounded-regular-file";
import {
  createDefaultAgentProfiles,
  defaultAgentSchemaFiles,
  defaultProjectSkillFiles,
  isAgentProfilesDocument,
  serializeAgentProfilesDocument
} from "../shared/agent-profile-contract";
import type {
  AgentProfile,
  AgentProfilesDocument,
  AgentProfilesSnapshot,
  ProjectSkill
} from "../shared/agent-profile-contract";
import type { PrimaryAspectRatio } from "../shared/production-contract";
import { projectPackageSuffix } from "../shared/project-package";
import {
  assertProjectDocument,
  projectRevision,
  serializeProject
} from "./project-document";
import type { ProjectManifest } from "./project-manifest";
import { hashProjectSkillPackage } from "./project-skill-package";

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
      await ensureDefaultAgentProfiles(temporaryPackagePath);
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
      await ensureDefaultAgentProfiles(packagePath);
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

  async inspectAgentProfiles(): Promise<AgentProfilesSnapshot> {
    const { packagePath } = this.inspect();
    return readAgentProfilesSnapshot(packagePath);
  }

  async inspectProjectSkills(): Promise<ProjectSkill[]> {
    const { packagePath } = this.inspect();
    return discoverProjectSkills(packagePath);
  }

  async updateAgentProfile(
    profile: AgentProfile,
    expectedRevision: string
  ): Promise<void> {
    const { packagePath } = this.inspect();
    const current = await readAgentProfilesDocument(packagePath);
    if (current.revision !== expectedRevision) {
      throw new ProductionProblem(
        "agent.profiles_stale",
        "Agent Profiles changed since they were last read."
      );
    }

    const profileIndex = current.document.profiles.findIndex(
      (candidate) => candidate.id === profile.id
    );
    if (profileIndex < 0) {
      throw new ProductionProblem(
        "agent.profile_not_found",
        "The Agent Profile could not be found."
      );
    }

    const profiles = [...current.document.profiles];
    profiles[profileIndex] = profile;
    const updated: AgentProfilesDocument = {
      schemaVersion: 1,
      profiles
    };
    if (!isAgentProfilesDocument(updated)) {
      throw new ProductionProblem(
        "agent.profiles_invalid",
        "Agent Profiles do not match the supported schema."
      );
    }
    const discoveredSkills = new Map(
      (await discoverProjectSkills(packagePath)).map((skill) => [
        skill.id,
        skill.sha256
      ])
    );
    if (
      profile.skills.some(
        (skill) => discoveredSkills.get(skill.id) !== skill.sha256
      )
    ) {
      throw new ProductionProblem(
        "agent.skill_unavailable",
        "An Agent Skill is missing or changed."
      );
    }

    const serializedUpdated = serializeBoundedAgentProfilesDocument(updated);
    try {
      await atomicWriteFile(
        join(packagePath, "agents/profiles.json"),
        serializedUpdated
      );
    } catch (error) {
      throw asProjectProblem("agent.profiles_update_failed", error);
    }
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
      scriptEditor: "agent_profile_script_editor",
      characterDesigner: "agent_profile_character_designer",
      storyboardDirector: "agent_profile_storyboard_director",
      promptWriter: "agent_profile_prompt_writer",
      timelineReviewer: "agent_profile_timeline_reviewer"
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
    "agents/schemas",
    "agents/skills",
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

async function ensureDefaultAgentProfiles(
  packagePath: string
): Promise<void> {
  const agentsPath = join(packagePath, "agents");
  const schemasPath = join(agentsPath, "schemas");
  const skillsPath = join(agentsPath, "skills");
  const profilesPath = join(packagePath, "agents/profiles.json");
  await ensureRealDirectory(agentsPath);
  await ensureRealDirectory(schemasPath);
  await ensureRealDirectory(skillsPath);

  const profilesExist = await realFileExists(profilesPath);
  for (const file of defaultAgentSchemaFiles) {
    const absolutePath = join(packagePath, file.relativePath);
    await realFileExists(absolutePath);
  }
  await discoverProjectSkills(packagePath);
  if (profilesExist) {
    await readAgentProfilesDocument(packagePath);
    return;
  }

  for (const file of defaultAgentSchemaFiles) {
    const absolutePath = join(packagePath, file.relativePath);
    if (!(await realFileExists(absolutePath))) {
      await atomicWriteFile(absolutePath, file.contents);
    }
  }
  for (const file of defaultProjectSkillFiles) {
    const absolutePath = join(packagePath, file.relativePath);
    await ensureRealDirectory(dirname(absolutePath));
    if (!(await realFileExists(absolutePath))) {
      await atomicWriteFile(absolutePath, file.contents);
    }
  }

  const skills = await discoverProjectSkills(packagePath);
  const skillHashes = new Map(skills.map((skill) => [skill.id, skill.sha256]));
  const document = createDefaultAgentProfiles(skillHashes);
  if (!isAgentProfilesDocument(document)) {
    throw new ProductionProblem(
      "agent.profiles_invalid",
      "Default Agent Profiles do not match the supported schema."
    );
  }
  await atomicWriteFile(
    profilesPath,
    serializeBoundedAgentProfilesDocument(document)
  );
}

async function readAgentProfilesSnapshot(
  packagePath: string
): Promise<AgentProfilesSnapshot> {
  const current = await readAgentProfilesDocument(packagePath);
  return {
    revision: current.revision,
    profiles: current.document.profiles
  };
}

interface LoadedAgentProfiles {
  document: AgentProfilesDocument;
  revision: string;
}

async function readAgentProfilesDocument(
  packagePath: string
): Promise<LoadedAgentProfiles> {
  try {
    await assertRealDirectory(join(packagePath, "agents"));
    const profilesPath = join(packagePath, "agents/profiles.json");
    const serialized = await readBoundedRegularFileUtf8(
      profilesPath,
      maximumAgentProfilesBytes
    );
    const value: unknown = JSON.parse(serialized);
    if (!isAgentProfilesDocument(value)) {
      throw new ProductionProblem(
        "agent.profiles_invalid",
        "Agent Profiles do not match the supported schema."
      );
    }
    return {
      revision: sha256(serialized),
      document: value
    };
  } catch (error) {
    if (error instanceof BoundedRegularFileProblem) {
      if (error.reason === "symlink") {
        throw projectSymlinkProblem();
      }
      if (error.reason === "missing" || error.reason === "unavailable") {
        throw asProjectProblem("agent.profiles_unavailable", error);
      }
    }
    throw asProjectProblem("agent.profiles_invalid", error);
  }
}

const maximumAgentProfilesBytes = 1024 * 1024;

function serializeBoundedAgentProfilesDocument(
  document: AgentProfilesDocument
): string {
  const serialized = serializeAgentProfilesDocument(document);
  if (
    Buffer.byteLength(serialized, "utf8") > maximumAgentProfilesBytes
  ) {
    throw new ProductionProblem(
      "agent.profiles_invalid",
      "Agent Profiles exceed the supported file size."
    );
  }
  return serialized;
}

async function discoverProjectSkills(
  packagePath: string
): Promise<ProjectSkill[]> {
  const agentsDirectory = join(packagePath, "agents");
  const skillsDirectory = join(agentsDirectory, "skills");
  await assertRealDirectory(agentsDirectory);
  await assertRealDirectory(skillsDirectory);
  const skillIds: string[] = [];
  const entries = await opendir(skillsDirectory);
  let entryCount = 0;

  for await (const entry of entries) {
    if (entryCount >= maximumProjectSkillsDirectoryEntries) {
      throw projectSkillDiscoveryLimitProblem();
    }
    entryCount += 1;
    if (entry.isSymbolicLink()) {
      throw projectSymlinkProblem();
    }
    if (
      !entry.isDirectory() ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(entry.name)
    ) {
      continue;
    }
    if (skillIds.length >= maximumProjectSkillCandidates) {
      throw projectSkillDiscoveryLimitProblem();
    }
    skillIds.push(entry.name);
  }

  const skills: ProjectSkill[] = [];
  for (const skillId of skillIds.sort(compareAscii)) {
    const skillDirectory = join(skillsDirectory, skillId);
    await assertRealDirectory(skillDirectory);
    const skillPath = join(skillDirectory, "SKILL.md");
    if (!(await realFileExists(skillPath))) {
      continue;
    }
    skills.push({
      id: skillId,
      sha256: await hashProjectSkillPackage({
        agentsDirectory,
        packagePath,
        skillDirectory,
        skillsDirectory
      })
    });
  }

  return skills;
}

const maximumProjectSkillsDirectoryEntries = 1_024;
const maximumProjectSkillCandidates = 256;

function compareAscii(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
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

async function ensureRealDirectory(path: string): Promise<void> {
  let metadata = await lstatIfPresent(path);
  if (metadata === null) {
    await mkdir(path);
    metadata = await lstat(path);
  }
  if (metadata.isSymbolicLink()) {
    throw projectSymlinkProblem();
  }
  if (!metadata.isDirectory()) {
    throw projectLayoutProblem();
  }
}

async function assertRealDirectory(path: string): Promise<void> {
  const metadata = await lstatIfPresent(path);
  if (metadata?.isSymbolicLink()) {
    throw projectSymlinkProblem();
  }
  if (metadata === null || !metadata.isDirectory()) {
    throw projectLayoutProblem();
  }
}

async function realFileExists(path: string): Promise<boolean> {
  const metadata = await lstatIfPresent(path);
  if (metadata === null) {
    return false;
  }
  if (metadata.isSymbolicLink()) {
    throw projectSymlinkProblem();
  }
  if (!metadata.isFile()) {
    throw projectLayoutProblem();
  }
  return true;
}

async function lstatIfPresent(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (isMissingPathError(error)) {
      return null;
    }
    throw error;
  }
}

function projectSymlinkProblem(): ProductionProblem {
  return new ProductionProblem(
    "agent.project_symlink_forbidden",
    "Agent Profile assets cannot use symbolic links."
  );
}

function projectLayoutProblem(): ProductionProblem {
  return new ProductionProblem(
    "agent.project_layout_invalid",
    "Agent Profile assets do not match the supported Project layout."
  );
}

function projectSkillDiscoveryLimitProblem(): ProductionProblem {
  return new ProductionProblem(
    "agent.skill_package_limit_exceeded",
    "Agent Skill discovery exceeds the supported entry limits."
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

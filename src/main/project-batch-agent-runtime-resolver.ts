import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join } from "node:path";

import type {
  LocalBatchAgentRuntime,
  LocalBatchAgentRuntimeResolver,
} from "../agents/local-batch-agent-runner";
import { LocalBatchAgentProblem } from "../agents/local-batch-agent-runner";
import type {
  CliInstallationRecord,
  CliInstallationStore,
} from "../agents/cli-installation-store";
import { readBoundedRegularFileBytes } from "../node/bounded-regular-file";
import { hashProjectSkillPackage } from "../project-store/project-skill-package";
import { isAgentProfilesDocument } from "../shared/agent-profile-contract";
import type {
  AgentProfile,
  AgentRole,
} from "../shared/agent-profile-contract";
import type { BatchAgentResolveRequest } from "../agents/batch-agent-runner";
import {
  evaluateProductionAgentAdmission,
  productionAgentUnavailableProblemCode,
} from "../shared/production-agent-admission";

const maximumProfilesBytes = 1024 * 1024;
const maximumProjectDocumentBytes = 64 * 1024 * 1024;
const maximumOutputSchemaBytes = 8 * 1024 * 1024;
const adapterVersion = "staticcomic-batch/v2";
const supportedProductionBatchRoles: ReadonlySet<AgentRole> = new Set<AgentRole>([
  "script_editor",
  "character_designer",
  "storyboard_director",
  "prompt_writer",
]);

export interface ProjectBatchAgentRuntimeResolverOptions {
  homePath: string;
  pathValue: string;
  installationStore: Pick<CliInstallationStore, "list">;
  synchronizeCliInstallations(): Promise<unknown>;
}

export class ProjectBatchAgentRuntimeResolver implements LocalBatchAgentRuntimeResolver {
  private readonly providerDefaultSessionNonce = randomUUID();
  private installationSynchronization: Promise<void> | null = null;

  constructor(
    private readonly options: ProjectBatchAgentRuntimeResolverOptions,
  ) {}

  async resolve(
    request: BatchAgentResolveRequest,
  ): Promise<LocalBatchAgentRuntime> {
    try {
      await assertExpectedProjectIdentity(request);
      const profile = await readProfile(request);
      await this.synchronizeInstallations();
      const installation = findInstallation(
        await this.options.installationStore.list(),
        profile,
      );
      assertBatchProfileConfiguration(profile);
      const executableIdentity = await verifiedExecutableIdentity(
        installation.executablePath,
      );
      const skillDirectories = await verifiedSkillDirectories(
        request.projectPath,
        profile,
      );
      if (profile.secretSlotIds.length > 0) {
        // A portable Secret Slot declaration is not a local Credential Grant.
        // Until grants are configured, no secret-bearing runtime may be built.
        throw configurationProblem();
      }

      const protocol = profile.runner.kind;
      if (protocol !== "codex") {
        throw configurationProblem();
      }
      const outputSchemaPath = join(
        request.projectPath,
        profile.outputSchemaPath,
      );
      const outputSchemaBytes = await readBoundedRegularFileBytes(
        outputSchemaPath,
        maximumOutputSchemaBytes,
      );
      const identityBase = {
        kind: protocol,
        installationId: installation.installationId,
        version: installation.version,
        model:
          profile.model.strategy === "provider_default"
            ? "provider_default"
            : profile.model.model,
        adapterVersion,
      } as const;
      const runtime: LocalBatchAgentRuntime = {
        identity: {
          ...identityBase,
          executionFingerprint: executionFingerprint({
            identity: identityBase,
            executableIdentity,
            capabilities: installation.capabilities,
            profile,
            outputSchemaBytes,
            providerDefaultSessionNonce:
              profile.model.strategy === "provider_default"
                ? this.providerDefaultSessionNonce
                : null,
          }),
        },
        protocol,
        executablePath: executableIdentity.path,
        capabilities: installation.capabilities,
        model: profile.model,
        promptTemplate: profile.promptTemplate,
        outputSchemaPath,
        skillDirectories,
        skillBindings: profile.skills,
        filesystem: profile.permissions.filesystem,
        environment: runtimeEnvironment({
          executablePath: executableIdentity.path,
          homePath: this.options.homePath,
          pathValue: this.options.pathValue,
        }),
        secretValues: [],
        timeoutMs: profile.timeoutSeconds * 1_000,
      };
      await assertExpectedProjectIdentity(request);
      return runtime;
    } catch (error) {
      if (error instanceof LocalBatchAgentProblem) {
        throw error;
      }
      throw configurationProblem(error);
    }
  }

  private async synchronizeInstallations(): Promise<void> {
    if (this.installationSynchronization !== null) {
      await this.installationSynchronization;
      return;
    }
    const synchronization = Promise.resolve(
      this.options.synchronizeCliInstallations(),
    ).then(() => undefined);
    this.installationSynchronization = synchronization;
    try {
      await synchronization;
    } finally {
      if (this.installationSynchronization === synchronization) {
        this.installationSynchronization = null;
      }
    }
  }
}

async function assertExpectedProjectIdentity(
  request: BatchAgentResolveRequest,
): Promise<void> {
  const identity = request.expectedProjectIdentity;
  if (
    identity.schemaVersion !== 2 ||
    !isAbsolute(request.projectPath) ||
    identity.packagePath !== request.projectPath ||
    !/^project_[A-Za-z0-9_-]{1,153}$/u.test(identity.projectId) ||
    !/^\d+$/u.test(identity.device) ||
    !/^\d+$/u.test(identity.inode)
  ) {
    throw configurationProblem();
  }
  const metadata = await lstat(request.projectPath, { bigint: true });
  if (
    metadata.isSymbolicLink() ||
    !metadata.isDirectory() ||
    metadata.dev.toString() !== identity.device ||
    metadata.ino.toString() !== identity.inode ||
    (await realpath(request.projectPath)) !== identity.packagePath
  ) {
    throw configurationProblem();
  }
  const projectBytes = await readBoundedRegularFileBytes(
    join(request.projectPath, "project.json"),
    maximumProjectDocumentBytes,
  );
  let project: unknown;
  try {
    project = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(projectBytes),
    ) as unknown;
  } catch (error) {
    throw configurationProblem(error);
  }
  if (
    typeof project !== "object" ||
    project === null ||
    !("schemaVersion" in project) ||
    project.schemaVersion !== identity.schemaVersion ||
    !("id" in project) ||
    project.id !== identity.projectId
  ) {
    throw configurationProblem();
  }
}

async function readProfile(
  request: BatchAgentResolveRequest,
): Promise<AgentProfile> {
  if (!isAbsolute(request.projectPath)) {
    throw configurationProblem();
  }
  const bytes = await readBoundedRegularFileBytes(
    join(request.projectPath, "agents/profiles.json"),
    maximumProfilesBytes,
  );
  let value: unknown;
  try {
    value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    ) as unknown;
  } catch (error) {
    throw configurationProblem(error);
  }
  if (!isAgentProfilesDocument(value)) {
    throw configurationProblem();
  }
  const profile = value.profiles.find(({ id }) => id === request.profileId);
  if (
    profile === undefined ||
    !profile.enabled ||
    !supportedProductionBatchRoles.has(profile.role)
  ) {
    throw configurationProblem();
  }
  return profile;
}

function assertBatchProfileConfiguration(profile: AgentProfile): void {
  if (
    profile.runner.mode !== "batch" ||
    profile.runner.workingDirectoryPolicy !== "isolated_stage" ||
    profile.runner.sessionResume === true ||
    (profile.runner.kind === "codex" &&
      profile.runner.structuredOutput !== "jsonl_and_schema") ||
    (profile.runner.kind === "kimi" &&
      profile.runner.structuredOutput !== "stream_json")
  ) {
    throw configurationProblem();
  }
}

function findInstallation(
  installations: readonly CliInstallationRecord[],
  profile: AgentProfile,
): CliInstallationRecord {
  const installation = installations.find(
    ({ installationId }) => installationId === profile.runner.installationId,
  );
  if (
    installation === undefined ||
    installation.kind !== profile.runner.kind
  ) {
    throw new LocalBatchAgentProblem(
      productionAgentUnavailableProblemCode,
      false,
    );
  }
  const admission = evaluateProductionAgentAdmission(installation);
  if (!admission.admitted) {
    throw new LocalBatchAgentProblem(admission.problemCode, false);
  }
  if (!isAbsolute(installation.executablePath)) {
    throw configurationProblem();
  }
  return installation;
}

async function verifiedSkillDirectories(
  projectPath: string,
  profile: AgentProfile,
): Promise<string[]> {
  const agentsDirectory = join(projectPath, "agents");
  const skillsDirectory = join(agentsDirectory, "skills");
  const directories: string[] = [];
  for (const skill of profile.skills) {
    const skillDirectory = join(skillsDirectory, skill.id);
    const actualHash = await hashProjectSkillPackage({
      packagePath: projectPath,
      agentsDirectory,
      skillsDirectory,
      skillDirectory,
    });
    if (actualHash !== skill.sha256) {
      throw configurationProblem();
    }
    directories.push(skillDirectory);
  }
  return directories;
}

function executionFingerprint(input: {
  identity: {
    kind: "codex";
    installationId: string;
    version: string;
    model: string;
    adapterVersion: string;
  };
  executableIdentity: {
    path: string;
    device: string;
    inode: string;
    size: string;
    modifiedNanoseconds: string;
  };
  capabilities: readonly string[];
  profile: AgentProfile;
  outputSchemaBytes: Buffer;
  providerDefaultSessionNonce: string | null;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        contract: "staticcomic-execution-plan/v1",
        identity: input.identity,
        executableIdentity: input.executableIdentity,
        capabilities: [...input.capabilities].sort(),
        profile: input.profile,
        providerDefaultSessionNonce: input.providerDefaultSessionNonce,
        outputSchemaSha256: createHash("sha256")
          .update(input.outputSchemaBytes)
          .digest("hex"),
      }),
    )
    .digest("hex");
}

async function verifiedExecutableIdentity(executablePath: string): Promise<{
  path: string;
  device: string;
  inode: string;
  size: string;
  modifiedNanoseconds: string;
}> {
  const path = await realpath(executablePath);
  const [metadata] = await Promise.all([
    stat(path, { bigint: true }),
    access(path, constants.X_OK),
  ]);
  if (!metadata.isFile() || !isAbsolute(path)) {
    throw configurationProblem();
  }
  return {
    path,
    device: metadata.dev.toString(),
    inode: metadata.ino.toString(),
    size: metadata.size.toString(),
    modifiedNanoseconds: metadata.mtimeNs.toString(),
  };
}

function runtimeEnvironment(input: {
  executablePath: string;
  homePath: string;
  pathValue: string;
}): Readonly<Record<string, string>> {
  if (!isAbsolute(input.homePath)) {
    throw configurationProblem();
  }
  const pathDirectories = input.pathValue
    .split(delimiter)
    .filter((path) => path.length > 0 && isAbsolute(path));
  return {
    HOME: input.homePath,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    NO_COLOR: "1",
    PATH: [
      ...new Set([dirname(input.executablePath), ...pathDirectories]),
    ].join(delimiter),
  };
}

function configurationProblem(cause?: unknown): LocalBatchAgentProblem {
  return new LocalBatchAgentProblem(
    "agent.batch_configuration_invalid",
    false,
    cause === undefined ? undefined : { cause },
  );
}

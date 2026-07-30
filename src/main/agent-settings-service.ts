import { basename } from "node:path";

import type {
  CliInstallationRecord,
  CliInstallationStore
} from "../agents/cli-installation-store";
import {
  isAgentProfilesDocument,
  type AgentProfile,
  type AgentProfilesSnapshot,
  type ProjectSkill
} from "../shared/agent-profile-contract";
import type {
  AgentSettingsSnapshot,
  CliInstallationProjection,
  UpdateAgentProfileRequest
} from "../shared/agent-settings-contract";
import {
  evaluateProductionAgentAdmission,
  productionAgentUnavailableProblemCode
} from "../shared/production-agent-admission";

interface AgentSettingsServiceDependencies {
  loadProfiles(): Promise<AgentProfilesSnapshot>;
  loadSkills(): Promise<ProjectSkill[]>;
  updateProfile(request: UpdateAgentProfileRequest): Promise<unknown>;
  installationStore: Pick<CliInstallationStore, "list" | "addCustom">;
  synchronizeCliInstallations(): Promise<unknown>;
}

export type AgentSettingsProblemCode =
  | "agent.profile_not_found"
  | "agent.profile_read_only"
  | "agent.profile_update_rejected"
  | "agent.cli_unavailable"
  | typeof productionAgentUnavailableProblemCode
  | "agent.model_invalid"
  | "agent.skills_invalid";

export class AgentSettingsProblem extends Error {
  constructor(readonly code: AgentSettingsProblemCode) {
    super(code);
    this.name = "AgentSettingsProblem";
  }
}

export class AgentSettingsService {
  readonly #dependencies: AgentSettingsServiceDependencies;

  constructor(dependencies: AgentSettingsServiceDependencies) {
    this.#dependencies = dependencies;
  }

  async inspect(): Promise<AgentSettingsSnapshot> {
    await this.#dependencies.synchronizeCliInstallations();
    const [profiles, skills, installations] = await Promise.all([
      this.#dependencies.loadProfiles(),
      this.#dependencies.loadSkills(),
      this.#dependencies.installationStore.list()
    ]);
    return {
      profiles,
      skills,
      installations: installations.map(toCliInstallationProjection)
    };
  }

  async update(
    request: unknown
  ): Promise<AgentSettingsSnapshot> {
    assertUpdateRequest(request);
    await this.#dependencies.synchronizeCliInstallations();
    const [profiles, skills, installations] = await Promise.all([
      this.#dependencies.loadProfiles(),
      this.#dependencies.loadSkills(),
      this.#dependencies.installationStore.list()
    ]);
    const current = profiles.profiles.find(
      ({ id }) => id === request.profile.id
    );
    if (current === undefined) {
      throw new AgentSettingsProblem("agent.profile_not_found");
    }
    if (current.userEditable === false) {
      throw new AgentSettingsProblem("agent.profile_read_only");
    }

    const installation = installations.find(
      ({ installationId }) =>
        installationId === request.profile.runner.installationId
    );
    if (
      installation === undefined ||
      installation.kind !== request.profile.runner.kind
    ) {
      throw new AgentSettingsProblem(productionAgentUnavailableProblemCode);
    }
    const admission = evaluateProductionAgentAdmission(installation);
    if (!admission.admitted) {
      throw new AgentSettingsProblem(admission.problemCode);
    }
    assertModel(request.profile.model, installation);
    assertSkills(request.profile.skills, skills);

    const profile: AgentProfile = {
      ...current,
      runner: runnerBindingFor(installation),
      model: { ...request.profile.model },
      skills: request.profile.skills.map((skill) => ({ ...skill }))
    };
    await this.#dependencies.updateProfile({
      expectedRevision: request.expectedRevision,
      profile
    });
    return this.inspect();
  }

  async registerCustom(
    executablePath: string
  ): Promise<CliInstallationProjection> {
    const installation = await this.#dependencies.installationStore.addCustom({
      executablePath,
      capabilities: ["interactive"]
    });
    return toCliInstallationProjection(installation);
  }
}

function runnerBindingFor(
  installation: CliInstallationRecord
): AgentProfile["runner"] {
  if (installation.kind === "custom") {
    return {
      kind: "custom",
      installationId: installation.installationId,
      mode: "interactive",
      workingDirectoryPolicy: "project_root",
      structuredOutput: "none",
      sessionResume: false
    };
  }
  return {
    kind: installation.kind,
    installationId: installation.installationId,
    mode: "batch",
    workingDirectoryPolicy: "isolated_stage",
    structuredOutput:
      installation.kind === "codex" ? "jsonl_and_schema" : "stream_json",
    sessionResume: false
  };
}

export function toCliInstallationProjection(
  installation: CliInstallationRecord
): CliInstallationProjection {
  return {
    installationId: installation.installationId,
    kind: installation.kind,
    label:
      installation.kind === "codex"
        ? "Codex CLI"
        : installation.kind === "kimi"
          ? "Kimi CLI"
          : basename(installation.executablePath),
    version: installation.version,
    capabilities: [...installation.capabilities]
  };
}

function assertUpdateRequest(
  request: unknown
): asserts request is UpdateAgentProfileRequest {
  if (
    typeof request !== "object" ||
    request === null ||
    Object.keys(request).sort().join(",") !== "expectedRevision,profile" ||
    !("expectedRevision" in request) ||
    typeof request.expectedRevision !== "string" ||
    !/^[a-f0-9]{64}$/u.test(request.expectedRevision) ||
    !("profile" in request) ||
    !isAgentProfilesDocument({ schemaVersion: 1, profiles: [request.profile] })
  ) {
    throw new AgentSettingsProblem("agent.profile_update_rejected");
  }
}

function assertModel(
  model: AgentProfile["model"],
  installation: CliInstallationRecord
): void {
  if (
    model.strategy === "pinned" &&
    (installation.kind === "custom" ||
      !installation.capabilities.includes("model_selection") ||
      model.model !== model.model.trim() ||
      model.model.length > 128 ||
      /[\u0000-\u001f\u007f]/u.test(model.model))
  ) {
    throw new AgentSettingsProblem("agent.model_invalid");
  }
}

function assertSkills(
  bindings: AgentProfile["skills"],
  availableSkills: readonly ProjectSkill[]
): void {
  const available = new Map(
    availableSkills.map((skill) => [skill.id, skill.sha256])
  );
  if (
    bindings.length === 0 ||
    new Set(bindings.map(({ id }) => id)).size !== bindings.length ||
    bindings.some(({ id, sha256 }) => available.get(id) !== sha256)
  ) {
    throw new AgentSettingsProblem("agent.skills_invalid");
  }
}

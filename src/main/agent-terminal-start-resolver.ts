import copy from "../../docs/copy.zh-CN.json";
import type { CliInstallationRecord } from "../agents/cli-installation-store";
import {
  buildInteractiveInvocation,
  resolveGrantedSecretSlot,
  type LocalCredentialGrant,
} from "../agents/agent-runner-adapter";
import type { AgentProfilesSnapshot } from "../shared/agent-profile-contract";
import type { StartAgentTerminalRequest } from "../shared/agent-terminal-contract";
import type { ProjectSnapshot } from "../shared/production-contract";
import { selectInteractiveAgentInstallation } from "./agent-terminal-installation";
import type { ResolvedAgentTerminalStart } from "./agent-terminal-ipc";

export interface InteractiveAgentTerminalStartContext {
  profiles: AgentProfilesSnapshot;
  project: ProjectSnapshot;
  installations: readonly CliInstallationRecord[];
  homePath: string;
  localGrants: readonly LocalCredentialGrant[];
  getSecret(slotId: string): Promise<string | null>;
}

export class AgentTerminalStartProblem extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "AgentTerminalStartProblem";
  }
}

export async function resolveInteractiveAgentTerminalStart(
  request: StartAgentTerminalRequest,
  context: InteractiveAgentTerminalStartContext,
): Promise<ResolvedAgentTerminalStart> {
  const profile = context.profiles.profiles.find(
    ({ id }) => id === request.profileId,
  );
  if (profile === undefined || !profile.enabled) {
    throw new AgentTerminalStartProblem("agent.profile_unavailable");
  }
  const selection = selectInteractiveAgentInstallation(
    context.installations,
    profile,
    request.installationId,
  );
  if (selection === null) {
    throw new AgentTerminalStartProblem("agent.cli_unavailable");
  }
  const { installation } = selection;
  const model = selection.usesProfileBinding
    ? profile.model
    : ({ strategy: "provider_default" } as const);
  const grantedSecretSlot = resolveGrantedSecretSlot({
    kind: installation.kind,
    installationId: installation.installationId,
    profileSecretSlotIds: profile.secretSlotIds,
    localGrants: context.localGrants,
  });
  const secret =
    grantedSecretSlot === null
      ? null
      : await context.getSecret(grantedSecretSlot);

  return {
    invocation: buildInteractiveInvocation({
      kind: installation.kind,
      capabilities: installation.capabilities,
      executablePath: installation.executablePath,
      projectPath: context.project.project.packagePath,
      homePath: context.homePath,
      model,
      secret,
      columns: request.columns,
      rows: request.rows,
    }),
    projection: {
      profileId: profile.id,
      profileLabel: profile.label,
      runnerKind: installation.kind,
      model:
        model.strategy === "provider_default"
          ? copy["agent.model.providerDefault"]
          : model.model,
      skillIds: profile.skills.map(({ id }) => id),
    },
  };
}

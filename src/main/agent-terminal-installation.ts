import type { CliInstallationRecord } from "../agents/cli-installation-store";
import type { AgentRunnerBinding } from "../shared/agent-profile-contract";

export interface InteractiveAgentInstallationSelection {
  installation: CliInstallationRecord;
  usesProfileBinding: boolean;
}

export function selectInteractiveAgentInstallation(
  installations: readonly CliInstallationRecord[],
  profile: {
    runner: Pick<AgentRunnerBinding, "installationId" | "kind">;
  },
  requestedInstallationId?: string,
): InteractiveAgentInstallationSelection | null {
  const installationId =
    requestedInstallationId ?? profile.runner.installationId;
  const installation = installations.find(
    (candidate) => candidate.installationId === installationId,
  );
  if (
    installation === undefined ||
    !installation.capabilities.includes("interactive")
  ) {
    return null;
  }
  return {
    installation,
    usesProfileBinding:
      installation.installationId === profile.runner.installationId &&
      installation.kind === profile.runner.kind,
  };
}

import { delimiter, dirname, isAbsolute } from "node:path";

import type { CliInstallationCapability } from "./cli-installation-store";
import type { PtySessionOptions } from "./pty-session-contract";

export type AgentRunnerKind = "codex" | "kimi" | "custom";

export type AgentModelSelector =
  | { strategy: "provider_default" }
  | { strategy: "pinned"; model: string };

export interface InteractiveInvocationRequest {
  kind: AgentRunnerKind;
  capabilities: readonly CliInstallationCapability[];
  executablePath: string;
  projectPath: string;
  homePath: string;
  model: AgentModelSelector;
  secret: string | null;
  columns: number;
  rows: number;
}

export interface LocalCredentialGrant {
  installationId: string;
  secretSlotId: string;
}

export interface GrantedSecretSlotRequest {
  kind: AgentRunnerKind;
  installationId: string;
  profileSecretSlotIds: readonly string[];
  localGrants: readonly LocalCredentialGrant[];
}

export class AgentRunnerProblem extends Error {
  constructor(
    readonly code:
      | "agent.invocation_rejected"
      | "agent.credential_grant_required"
  ) {
    super(code);
    this.name = "AgentRunnerProblem";
  }
}

export function buildInteractiveInvocation(
  request: InteractiveInvocationRequest
): PtySessionOptions {
  validateRequest(request);
  if (request.kind === "custom" && request.secret !== null) {
    throw new AgentRunnerProblem("agent.credential_grant_required");
  }
  if (
    request.kind === "kimi" &&
    request.secret !== null &&
    request.model.strategy === "provider_default"
  ) {
    throw new AgentRunnerProblem("agent.invocation_rejected");
  }

  const environment: Record<string, string> = {
    HOME: request.homePath,
    LANG: "zh_CN.UTF-8",
    LC_ALL: "zh_CN.UTF-8",
    PATH: invocationPath(request.executablePath),
    TERM: "xterm-256color"
  };
  const args: string[] = [];
  if (
    request.kind !== "custom" &&
    request.model.strategy === "pinned"
  ) {
    args.push("--model", request.model.model);
  }
  if (request.secret !== null) {
    if (request.kind === "codex") {
      environment.CODEX_API_KEY = request.secret;
    } else if (request.kind === "kimi") {
      environment.KIMI_MODEL_API_KEY = request.secret;
      if (request.model.strategy === "pinned") {
        environment.KIMI_MODEL_NAME = request.model.model;
      }
    }
  }

  return {
    executable: request.executablePath,
    args,
    cwd: request.projectPath,
    environment,
    redactionValues: request.secret === null ? [] : [request.secret],
    columns: request.columns,
    rows: request.rows
  };
}

export function resolveGrantedSecretSlot(
  request: GrantedSecretSlotRequest
): string | null {
  const fixedSlotId =
    request.kind === "codex"
      ? "secret_slot_codex_api_key"
      : request.kind === "kimi"
        ? "secret_slot_kimi_api_key"
        : null;
  if (
    fixedSlotId === null ||
    !request.profileSecretSlotIds.includes(fixedSlotId) ||
    !request.localGrants.some(
      ({ installationId, secretSlotId }) =>
        installationId === request.installationId &&
        secretSlotId === fixedSlotId
    )
  ) {
    return null;
  }
  return fixedSlotId;
}

function invocationPath(executablePath: string): string {
  return [
    dirname(executablePath),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin"
  ]
    .filter((path, index, all) => all.indexOf(path) === index)
    .join(delimiter);
}

function validateRequest(request: InteractiveInvocationRequest): void {
  const pinnedModel =
    request.model.strategy === "pinned" ? request.model.model : null;
  if (
    !isAbsolute(request.executablePath) ||
    !isAbsolute(request.projectPath) ||
    !isAbsolute(request.homePath) ||
    !request.capabilities.includes("interactive") ||
    (pinnedModel !== null &&
      (request.kind === "custom" ||
        !request.capabilities.includes("model_selection"))) ||
    (pinnedModel !== null &&
      (pinnedModel.trim().length === 0 ||
        pinnedModel !== pinnedModel.trim() ||
        pinnedModel.length > 128 ||
        /[\u0000-\u001f\u007f]/u.test(pinnedModel))) ||
    (request.secret !== null && request.secret.length === 0)
  ) {
    throw new AgentRunnerProblem("agent.invocation_rejected");
  }
}

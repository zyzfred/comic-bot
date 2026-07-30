import type {
  AgentProfile,
  AgentProfilesSnapshot,
  ProjectSkill
} from "./agent-profile-contract";
import { productionBatchCapability } from "./production-agent-admission";

export type PublicCliInstallationCapability =
  | typeof productionBatchCapability
  | "interactive"
  | "batch_jsonl"
  | "output_schema"
  | "stream_json"
  | "model_selection"
  | "skill_directories";

export interface CliInstallationProjection {
  installationId: string;
  kind: "codex" | "kimi" | "custom";
  label: string;
  version: string;
  capabilities: PublicCliInstallationCapability[];
}

export interface AgentSettingsSnapshot {
  profiles: AgentProfilesSnapshot;
  skills: ProjectSkill[];
  installations: CliInstallationProjection[];
}

export interface UpdateAgentProfileRequest {
  expectedRevision: string;
  profile: AgentProfile;
}

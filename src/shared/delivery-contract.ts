import { createHash } from "node:crypto";

import Ajv2020, { type ErrorObject } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import deliveryManifestSchema from "../../docs/schemas/delivery-manifest.schema.json";
import { unicodeCaseFold } from "./unicode-case-fold";

export const DELIVERY_MANIFEST_FILENAME = "delivery-manifest.json";
export const DELIVERY_CONTRACT_ID = "delivery-manifest/v1";
export const MAXIMUM_DELIVERY_MANIFEST_FILES = 100_000;

export const DELIVERY_MANIFEST_FILE_ROLES = [
  "final_video",
  "preview_video",
  "project_manifest",
  "source_script",
  "script_analysis",
  "narration_master",
  "narration_audio",
  "narration_timestamps",
  "pronunciation_lexicon",
  "episode",
  "bgm_track",
  "beat_map",
  "bgm_mix",
  "srt",
  "base_timeline",
  "final_timeline",
  "character_designs",
  "local_reference",
  "storyboard",
  "prompt_manifest",
  "candidate_manifest",
  "candidate_image",
  "selection_manifest",
  "selected_image",
  "render_manifest",
  "agent_profile",
  "agent_skill",
  "agent_run",
  "agent_event",
  "agent_output",
  "dag_snapshot",
  "production_log",
  "delivery_checklist",
] as const;

export type DeliveryManifestFileRole =
  (typeof DELIVERY_MANIFEST_FILE_ROLES)[number];

export const REQUIRED_DELIVERY_MANIFEST_FILE_ROLES = [
  "final_video",
  "project_manifest",
  "source_script",
  "script_analysis",
  "narration_master",
  "narration_audio",
  "narration_timestamps",
  "episode",
  "bgm_track",
  "beat_map",
  "bgm_mix",
  "srt",
  "base_timeline",
  "final_timeline",
  "character_designs",
  "storyboard",
  "prompt_manifest",
  "candidate_manifest",
  "candidate_image",
  "selection_manifest",
  "render_manifest",
  "agent_profile",
  "agent_run",
  "agent_event",
  "agent_output",
  "production_log",
  "delivery_checklist",
] as const satisfies readonly DeliveryManifestFileRole[];

const SINGLETON_DELIVERY_MANIFEST_FILE_ROLES = new Set<DeliveryManifestFileRole>([
  "final_video",
  "preview_video",
  "project_manifest",
  "source_script",
  "script_analysis",
  "narration_master",
  "narration_audio",
  "narration_timestamps",
  "pronunciation_lexicon",
  "episode",
  "beat_map",
  "bgm_mix",
  "srt",
  "base_timeline",
  "final_timeline",
  "character_designs",
  "storyboard",
  "prompt_manifest",
  "candidate_manifest",
  "selection_manifest",
  "render_manifest",
  "dag_snapshot",
  "delivery_checklist",
]);

export interface DeliveryManifestFile {
  role: DeliveryManifestFileRole;
  relativePath: string;
  sha256: string;
  mediaType: string;
  bytes: number;
}

export interface DeliveryManifestManualPaddingWarning {
  code: "manual_padding_required";
  messageKey: "delivery.warning.manualPadding";
  blocking: false;
  valueFrames: number;
}

export interface DeliveryManifestMissingCandidateWarning {
  code: "missing_optional_candidate";
  messageKey: "delivery.warning.missingOptionalCandidate";
  blocking: false;
}

export interface DeliveryManifestProviderWarning {
  code: "provider_warning";
  messageKey: "delivery.warning.provider";
  blocking: false;
}

export type DeliveryManifestWarning =
  | DeliveryManifestManualPaddingWarning
  | DeliveryManifestMissingCandidateWarning
  | DeliveryManifestProviderWarning;

export interface DeliveryManifestVerification {
  schemasValid: boolean;
  filesPresent: boolean;
  videoPlayable: boolean;
  videoPropertiesMatch: boolean;
  secretsScanPassed: boolean;
  checkedAt: string;
}

export interface DeliveryManifestDocument {
  schemaVersion: 1;
  bundleId: string;
  projectId: string;
  episodeId: string;
  createdAt: string;
  primaryAspectRatio: "9:16" | "16:9";
  width: 1_440 | 2_560;
  height: 1_440 | 2_560;
  fps: 30;
  durationFrames: number;
  files: DeliveryManifestFile[];
  warnings: DeliveryManifestWarning[];
  verification: DeliveryManifestVerification;
}

export interface DeliveryBundleIdentityAuthority {
  projectId: string;
  episodeId: string;
  finalTimelineSha256: string;
  renderManifestSha256: string;
  finalVideoSha256: string;
  deliveryContractSha256: string;
}

export class DeliveryContractProblem extends Error {
  constructor(
    readonly code:
      | "delivery_manifest.resource_limit"
      | "delivery_manifest.schema_invalid"
      | "delivery_manifest.semantic_invalid",
    readonly issues: readonly string[] = [],
  ) {
    super(code);
    this.name = "DeliveryContractProblem";
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateDeliveryManifest =
  ajv.compile<DeliveryManifestDocument>(deliveryManifestSchema);

export const DELIVERY_CONTRACT_SHA256 = canonicalSha256(
  deliveryManifestSchema,
);

export function deliveryContractSha256(): string {
  return DELIVERY_CONTRACT_SHA256;
}

export function deliveryBundleId(
  authority: Readonly<DeliveryBundleIdentityAuthority>,
): string {
  if (
    !/^project_[a-z0-9][a-z0-9_-]{0,127}$/u.test(authority.projectId) ||
    !/^episode_[a-z0-9][a-z0-9_-]{0,127}$/u.test(authority.episodeId) ||
    ![
      authority.finalTimelineSha256,
      authority.renderManifestSha256,
      authority.finalVideoSha256,
      authority.deliveryContractSha256,
    ].every((sha256) => /^[a-f0-9]{64}$/u.test(sha256))
  ) {
    throw new DeliveryContractProblem(
      "delivery_manifest.semantic_invalid",
      ["bundleId.authority"],
    );
  }
  return `delivery_${canonicalSha256({
    projectId: authority.projectId,
    episodeId: authority.episodeId,
    finalTimelineSha256: authority.finalTimelineSha256,
    renderManifestSha256: authority.renderManifestSha256,
    finalVideoSha256: authority.finalVideoSha256,
    deliveryContractSha256: authority.deliveryContractSha256,
  })}`;
}

export function assertValidDeliveryManifestDocument(
  value: unknown,
): DeliveryManifestDocument {
  if (
    value !== null &&
    typeof value === "object" &&
    "files" in value &&
    Array.isArray(value.files) &&
    value.files.length > MAXIMUM_DELIVERY_MANIFEST_FILES
  ) {
    throw new DeliveryContractProblem(
      "delivery_manifest.resource_limit",
      ["files"],
    );
  }
  if (!validateDeliveryManifest(value)) {
    throw new DeliveryContractProblem(
      "delivery_manifest.schema_invalid",
      schemaIssues(validateDeliveryManifest.errors),
    );
  }
  const relativePaths = new Set<string>();
  const roles = new Set<DeliveryManifestFileRole>();
  const roleCounts = new Map<DeliveryManifestFileRole, number>();
  for (const file of value.files) {
    const identity = unicodeCaseFold(file.relativePath);
    if (identity === DELIVERY_MANIFEST_FILENAME) {
      throw new DeliveryContractProblem(
        "delivery_manifest.semantic_invalid",
        ["files.delivery_manifest"],
      );
    }
    if (relativePaths.has(identity)) {
      throw new DeliveryContractProblem(
        "delivery_manifest.semantic_invalid",
        ["files.relativePath.duplicate"],
      );
    }
    relativePaths.add(identity);
    roles.add(file.role);
    const roleCount = (roleCounts.get(file.role) ?? 0) + 1;
    roleCounts.set(file.role, roleCount);
    if (
      roleCount > 1 &&
      SINGLETON_DELIVERY_MANIFEST_FILE_ROLES.has(file.role)
    ) {
      throw new DeliveryContractProblem(
        "delivery_manifest.semantic_invalid",
        [`files.role.duplicate:${file.role}`],
      );
    }
  }
  const missingRoles = REQUIRED_DELIVERY_MANIFEST_FILE_ROLES.filter(
    (role) => !roles.has(role),
  );
  if (missingRoles.length > 0) {
    throw new DeliveryContractProblem(
      "delivery_manifest.semantic_invalid",
      missingRoles.map((role) => `files.role.missing:${role}`),
    );
  }
  const authorityFile = (role: DeliveryManifestFileRole) =>
    value.files.find((file) => file.role === role)!;
  const expectedBundleId = deliveryBundleId({
    projectId: value.projectId,
    episodeId: value.episodeId,
    finalTimelineSha256: authorityFile("final_timeline").sha256,
    renderManifestSha256: authorityFile("render_manifest").sha256,
    finalVideoSha256: authorityFile("final_video").sha256,
    deliveryContractSha256: DELIVERY_CONTRACT_SHA256,
  });
  if (value.bundleId !== expectedBundleId) {
    throw new DeliveryContractProblem(
      "delivery_manifest.semantic_invalid",
      ["bundleId.authority"],
    );
  }
  const expectedDimensions =
    value.primaryAspectRatio === "16:9"
      ? { width: 2_560, height: 1_440 }
      : { width: 1_440, height: 2_560 };
  if (
    value.width !== expectedDimensions.width ||
    value.height !== expectedDimensions.height
  ) {
    throw new DeliveryContractProblem(
      "delivery_manifest.semantic_invalid",
      ["output.primaryAspectRatio"],
    );
  }
  if (
    new Set(value.warnings.map((warning) => warning.code)).size !==
    value.warnings.length
  ) {
    throw new DeliveryContractProblem(
      "delivery_manifest.semantic_invalid",
      ["warnings.code.duplicate"],
    );
  }
  for (const field of [
    "schemasValid",
    "filesPresent",
    "videoPlayable",
    "videoPropertiesMatch",
    "secretsScanPassed",
  ] as const) {
    if (!value.verification[field]) {
      throw new DeliveryContractProblem(
        "delivery_manifest.semantic_invalid",
        [`verification.failed:${field}`],
      );
    }
  }
  return value;
}

function schemaIssues(errors: ErrorObject[] | null | undefined): string[] {
  return (errors ?? []).map(
    (error) => `${error.instancePath || "/"}:${error.keyword}`,
  );
}

function canonicalSha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new DeliveryContractProblem(
        "delivery_manifest.semantic_invalid",
        ["canonical.number"],
      );
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  throw new DeliveryContractProblem(
    "delivery_manifest.semantic_invalid",
    ["canonical.value"],
  );
}

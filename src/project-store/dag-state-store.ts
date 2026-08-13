import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { constants as fileSystemConstants } from "node:fs";
import { link, lstat, open, rename, rm } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { TextDecoder } from "node:util";

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import dagStateSchema from "../../docs/schemas/dag-state.schema.json";
import {
  BoundedRegularFileProblem,
  readBoundedRegularFileBytes,
} from "../node/bounded-regular-file";
import {
  assertNarrationGenerationCheckpoint,
  canRestartNarrationBeforeProviderTask,
  canRetryExistingNarrationDownload,
  type NarrationGenerationCheckpoint,
} from "../shared/narration-production-contract";

export interface DagArtifactOutput {
  name: string;
  artifactId: string;
  sha256: string;
}

export interface DagScriptAnalysisInvalidationSource {
  sourceId: string;
  sourceHash: string;
}

export interface DagScriptAnalysisLocalResumeSource extends DagScriptAnalysisInvalidationSource {
  artifactSha256: string;
}

export interface DagScriptAnalysisFreshnessReconciliation {
  staleSources: readonly DagScriptAnalysisInvalidationSource[];
  localResumeSources: readonly DagScriptAnalysisLocalResumeSource[];
}

/**
 * A v1-compatible input-hash marker. Older builds accept unknown input-hash
 * names, retain the succeeded analysis, and can therefore reopen the Project
 * safely; newer builds interpret the marker as an explicit local-recovery
 * gate instead of treating the analysis as current authority.
 */
export const localResumeArtifactSha256InputKey = "local_resume_artifact_sha256";

export interface DagNarrationInvalidationInputHashes extends Record<
  string,
  string
> {
  source_sha256: string;
  analysis_sha256: string;
  narration_text_sha256: string;
}

export interface DagNarrationGenerationInputHashes extends Record<
  string,
  string
> {
  source_sha256: string;
  analysis_sha256: string;
  narration_text_sha256: string;
  narration_configuration_sha256: string;
}

export interface DagNarrationMasterAuthority {
  name: "narration_master";
  artifactId: string;
  sha256: string;
}

export interface DagCharacterDesignInputHashes extends Record<string, string> {
  source_sha256: string;
  analysis_sha256: string;
  agent_profile_sha256: string;
  output_schema_sha256: string;
  runtime_execution_fingerprint: string;
  contract_version: string;
}

export interface DagNarrationAlignmentInputHashes extends Record<
  string,
  string
> {
  source_sha256: string;
  analysis_sha256: string;
  spoken_text_sha256: string;
  narration_master_sha256: string;
  alignment_contract_sha256: string;
}

export interface DagEpisodeTimelineCompilationCheckpoint {
  schemaVersion: 1;
  baselineProjectRevision: string;
  baselineAuthoritySha256: string;
  previousTerminalProblem?: DagStateProblem;
}

export interface DagEpisodeFinalizationInputHashes extends Record<
  string,
  string
> {
  source_sha256: string;
  analysis_sha256: string;
  narration_alignment_sha256: string;
  narration_master_sha256: string;
  episode_policy_sha256: string;
}

export interface DagTimelineCompilationInputHashes extends Record<
  string,
  string
> {
  episode_sha256: string;
  narration_alignment_sha256: string;
  narration_master_sha256: string;
  primary_aspect_ratio_sha256: string;
  timeline_contract_sha256: string;
}

export interface DagBgmAnalysisInputHashes extends Record<string, string> {
  timeline_sha256: string;
  narration_master_sha256: string;
  track_set_sha256: string;
  analysis_version_sha256: string;
}

export interface DagBgmAnalysisCheckpoint {
  schemaVersion: 1;
  baselineProjectRevision: string;
  baselineBeatMapSha256: string | null;
  baselineAnalysisInputHashes: DagBgmAnalysisInputHashes | null;
}

export interface DagBgmRoughMixInputHashes extends Record<string, string> {
  timeline_sha256: string;
  narration_master_sha256: string;
  beat_map_sha256: string;
  mix_plan_sha256: string;
}

export interface DagBgmRoughMixCheckpoint {
  schemaVersion: 1;
  baselineProjectRevision: string;
  baselineRoughMixSha256: string | null;
}

export interface DagEpisodeBgmAuthority {
  analysis: {
    inputHashes: DagBgmAnalysisInputHashes;
    mixPlanSha256: string;
    output: DagArtifactOutput;
  };
  roughMix: null | {
    inputHashes: DagBgmRoughMixInputHashes;
    output: DagArtifactOutput;
  };
}

export interface DagStoryboardInputHashes extends Record<string, string> {
  timeline_sha256: string;
  beat_map_sha256: string;
  character_designs_sha256: string;
  primary_aspect_ratio_sha256: string;
  allowed_source_ratios_sha256: string;
  agent_profile_sha256: string;
  output_schema_sha256: string;
  runtime_execution_fingerprint: string;
  contract_version: string;
}

export interface DagStoryboardCheckpoint {
  schemaVersion: 1;
  baselineProjectRevision: string;
  roughMixSha256: string;
}

export interface DagPromptCompilationInputHashes extends Record<
  string,
  string
> {
  storyboard_sha256: string;
  character_designs_sha256: string;
  image_generation_configuration_sha256: string;
  agent_profile_sha256: string;
  output_schema_sha256: string;
  runtime_execution_fingerprint: string;
  contract_version: string;
}

export interface DagPromptCompilationCheckpoint {
  schemaVersion: 1;
  baselineProjectRevision: string;
  baselinePromptManifestSha256: string | null;
}

export interface DagImageGenerationInputHashes extends Record<string, string> {
  generation_input_sha256: string;
  prompt_item_sha256: string;
  reference_assets_sha256: string;
  image_generation_configuration_sha256: string;
  browser_adapter_sha256: string;
  candidate_contract_sha256: string;
}

interface DagImageGenerationBrowserCheckpointBase {
  adapterVersion: "jimeng-browser/v1";
  shotId: string;
  generationInputSha256: string;
}

export interface DagImageGenerationSubmittingCheckpoint extends DagImageGenerationBrowserCheckpointBase {
  phase: "submitting";
  baselineSubmissionIds: string[];
  startedAt: string;
}

export interface DagImageGenerationSubmittedCheckpoint extends DagImageGenerationBrowserCheckpointBase {
  phase: "submitted";
  submissionId: string;
}

export type DagImageGenerationBrowserCheckpoint =
  | DagImageGenerationSubmittingCheckpoint
  | DagImageGenerationSubmittedCheckpoint;

export interface DagImageGenerationCheckpoint {
  schemaVersion: 1;
  baselineProjectRevision: string;
  promptManifestRevision: number;
  promptManifestSha256: string;
  shotId: string;
  generationInputSha256: string;
  browser?: DagImageGenerationBrowserCheckpoint;
}

export interface DagRetiredImageGenerationCheckpoint {
  id: string;
  nodeId: string;
  sourceId: string;
  episodeId: string;
  shotId: string;
  retiredAt: string;
  reason: "checkpoint_replaced";
  inputHashes: DagImageGenerationInputHashes;
  checkpoint: DagImageGenerationCheckpoint & {
    browser: DagImageGenerationBrowserCheckpoint;
  };
}

interface RetiredImageGenerationCheckpointLedger {
  schemaVersion: 1;
  entries: DagRetiredImageGenerationCheckpoint[];
}

export interface DagImageGenerationReconciliationShot {
  shotId: string;
  inputHashes: DagImageGenerationInputHashes;
  outputs: DagArtifactOutput[];
}

export interface DagImageSelectionInputHashes extends Record<string, string> {
  generation_input_sha256: string;
  candidate_set_sha256: string;
  selection_policy_sha256: string;
}

export interface DagImageSelectionReconciliationShot {
  shotId: string;
  inputHashes: DagImageSelectionInputHashes;
  output: DagArtifactOutput | null;
}

export interface DagFinalTimelineInputHashes extends Record<string, string> {
  base_timeline_sha256: string;
  srt_sha256: string;
  rough_mix_sha256: string;
  storyboard_sha256: string;
  candidate_manifest_sha256: string;
  selection_manifest_sha256: string;
  final_timeline_contract_sha256: string;
}

export interface DagVideoRenderInputHashes extends Record<string, string> {
  final_timeline_sha256: string;
  render_configuration_sha256: string;
  render_adapter_sha256: string;
}

export interface DagDeliveryInputHashes extends Record<string, string> {
  final_video_sha256: string;
  render_manifest_sha256: string;
  delivery_contract_sha256: string;
}

export interface DagVideoRenderCompletedShotIntermediate {
  shotId: string;
  artifactId: string;
  sha256: string;
}

export interface DagVideoRenderCheckpoint {
  schemaVersion: 1;
  baselineProjectRevision: string;
  target: "preview" | "final";
  completedShotIntermediates: DagVideoRenderCompletedShotIntermediate[];
}

export interface DagEpisodeStoryboardAuthority {
  storyboard: {
    inputHashes: DagStoryboardInputHashes;
    roughMixSha256: string;
    approvalStatus: "unapproved" | "approved";
    output: DagArtifactOutput;
  };
  promptManifest: null | {
    inputHashes: DagPromptCompilationInputHashes;
    output: DagArtifactOutput;
  };
}

export interface DagFinalizedEpisode {
  episodeId: string;
  output: DagArtifactOutput;
}

export interface DagEpisodeTimelineAuthority {
  alignment: {
    inputHashes: DagNarrationAlignmentInputHashes;
    output: DagArtifactOutput;
  };
  finalization: {
    inputHashes: DagEpisodeFinalizationInputHashes;
    episodes: Array<
      DagFinalizedEpisode & {
        timeline: {
          inputHashes: DagTimelineCompilationInputHashes;
          outputs: DagArtifactOutput[];
        };
      }
    >;
  };
}

export interface DagStateProblem {
  code: string;
  messageKey: string;
  severity: "info" | "warning" | "error";
  retryable: boolean;
  detailsRedacted?: Record<string, unknown>;
}

export interface DagStateNode {
  id: string;
  type: string;
  version: number;
  scope: {
    projectId: string;
    sourceId?: string;
    episodeId?: string;
    shotId?: string;
  };
  dependencies: string[];
  status:
    | "pending"
    | "ready"
    | "running"
    | "waiting_for_user"
    | "succeeded"
    | "failed"
    | "stale"
    | "cancelled"
    | "skipped";
  executor: "local" | "agent" | "human" | "external";
  resourceClass:
    | "filesystem"
    | "project_writer"
    | "agent"
    | "tts"
    | "chrome"
    | "audio"
    | "render"
    | "human";
  inputHashes: Record<string, string>;
  cacheKey?: string;
  outputs: DagArtifactOutput[];
  attempts: number;
  maxAttempts: number;
  startedAt?: string;
  finishedAt?: string;
  checkpoint?: unknown;
  problem?: DagStateProblem;
}

export function isScriptAnalysisLocalResumePending(
  node: DagStateNode,
): boolean {
  return (
    node.type === "script.analyze" &&
    node.status === "succeeded" &&
    node.outputs.length === 1 &&
    node.inputHashes[localResumeArtifactSha256InputKey] ===
      node.outputs[0]?.sha256
  );
}

export interface DagPendingInteraction {
  id: string;
  nodeId: string;
  kind:
    | "cli_input"
    | "browser_takeover"
    | "approval"
    | "selection"
    | "missing_configuration"
    | "warning";
  titleKey: string;
  messageKey: string;
  createdAt: string;
  formSchema?: Record<string, unknown>;
  actions: Array<{
    id: string;
    labelKey: string;
    role: "default" | "cancel" | "destructive";
  }>;
}

export interface DagStateDocument {
  schemaVersion: 1;
  graphVersion: "static-comic-production-v1";
  projectId: string;
  revision: number;
  updatedAt: string;
  nodes: DagStateNode[];
  pendingInteractions: DagPendingInteraction[];
}

export interface DagStateStoreOptions {
  now?: () => string;
  onOperation?(
    operation:
      | "dag.read"
      | "dag.write"
      | "dag.node_indexed"
      | "dag.dependency_indexed"
      | "dag.image_selection_lookup"
      | "dag.source_lookup",
    count: number,
  ): void;
}

export interface DagSourceRegistration {
  sourceId: string;
  sourceHash: string;
}

export interface DagSourceInvalidation {
  sourceId: string;
  newSourceHash: string;
}

export interface DagCharacterDesignOutputRepair {
  sourceId: string;
  inputHashes: DagCharacterDesignInputHashes;
  output: DagArtifactOutput;
}

export class DagStateStoreProblem extends Error {
  constructor(
    readonly code:
      | "dag_state.conflict"
      | "dag_state.invalid"
      | "dag_state.layout_invalid"
      | "dag_state.not_found"
      | "dag_state.resource_limit",
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = "DagStateStoreProblem";
  }
}

export const maximumDagStateBytes = 64 * 1024 * 1024;
export const BGM_ROUGH_MIX_NODE_VERSION = 3;
const scriptAnalysisCacheInputKeys = [
  "agent_profile_sha256",
  "contract_version",
  "output_schema_sha256",
  "runtime_execution_fingerprint",
  "source_sha256",
] as const;
const characterDesignInputKeys = [
  "agent_profile_sha256",
  "analysis_sha256",
  "contract_version",
  "output_schema_sha256",
  "runtime_execution_fingerprint",
  "source_sha256",
] as const;
const narrationAlignmentInputKeys = [
  "alignment_contract_sha256",
  "analysis_sha256",
  "narration_master_sha256",
  "source_sha256",
  "spoken_text_sha256",
] as const;
const episodeFinalizationInputKeys = [
  "analysis_sha256",
  "episode_policy_sha256",
  "narration_alignment_sha256",
  "narration_master_sha256",
  "source_sha256",
] as const;
const timelineCompilationInputKeys = [
  "episode_sha256",
  "narration_alignment_sha256",
  "narration_master_sha256",
  "primary_aspect_ratio_sha256",
  "timeline_contract_sha256",
] as const;
const bgmAnalysisInputKeys = [
  "analysis_version_sha256",
  "narration_master_sha256",
  "timeline_sha256",
  "track_set_sha256",
] as const;
const bgmRoughMixInputKeys = [
  "beat_map_sha256",
  "mix_plan_sha256",
  "narration_master_sha256",
  "timeline_sha256",
] as const;
const storyboardInputKeys = [
  "agent_profile_sha256",
  "allowed_source_ratios_sha256",
  "beat_map_sha256",
  "character_designs_sha256",
  "contract_version",
  "output_schema_sha256",
  "primary_aspect_ratio_sha256",
  "runtime_execution_fingerprint",
  "timeline_sha256",
] as const;
const promptCompilationInputKeys = [
  "agent_profile_sha256",
  "character_designs_sha256",
  "contract_version",
  "image_generation_configuration_sha256",
  "output_schema_sha256",
  "runtime_execution_fingerprint",
  "storyboard_sha256",
] as const;
const imageGenerationInputKeys = [
  "browser_adapter_sha256",
  "candidate_contract_sha256",
  "generation_input_sha256",
  "image_generation_configuration_sha256",
  "prompt_item_sha256",
  "reference_assets_sha256",
] as const;
const imageSelectionInputKeys = [
  "candidate_set_sha256",
  "generation_input_sha256",
  "selection_policy_sha256",
] as const;
const finalTimelineInputKeys = [
  "base_timeline_sha256",
  "candidate_manifest_sha256",
  "final_timeline_contract_sha256",
  "rough_mix_sha256",
  "selection_manifest_sha256",
  "srt_sha256",
  "storyboard_sha256",
] as const;
const videoRenderInputKeys = [
  "final_timeline_sha256",
  "render_adapter_sha256",
  "render_configuration_sha256",
] as const;
const deliveryInputKeys = [
  "delivery_contract_sha256",
  "final_video_sha256",
  "render_manifest_sha256",
] as const;
const narrationInvalidationInputKeys = [
  "analysis_sha256",
  "narration_text_sha256",
  "source_sha256",
] as const;
const narrationGenerationInputKeys = [
  "analysis_sha256",
  "narration_configuration_sha256",
  "narration_text_sha256",
  "source_sha256",
] as const;
const scriptAnalysisProblemMessageKeys = new Map<string, string>([
  ["agent.cli_production_unavailable", "script.analysis.failed"],
  ["agent.batch_cancelled", "script.analysis.cancelled"],
  ["agent.batch_configuration_changed", "script.analysis.failed"],
  ["agent.batch_configuration_invalid", "script.analysis.failed"],
  ["agent.batch_failed", "script.analysis.failed"],
  ["agent.batch_output_limit", "script.analysis.failed"],
  ["agent.batch_parent_unavailable", "script.analysis.failed"],
  ["agent.batch_process_failed", "script.analysis.failed"],
  ["agent.batch_project_unauthorized", "script.analysis.failed"],
  ["agent.batch_response_invalid", "script.analysis.failed"],
  ["agent.batch_result_invalid", "script.analysis.failed"],
  ["agent.batch_run_conflict", "script.analysis.failed"],
  ["agent.batch_secret_detected", "script.analysis.failed"],
  ["agent.batch_spawn_failed", "script.analysis.failed"],
  ["agent.batch_stream_invalid", "script.analysis.failed"],
  ["agent.batch_timed_out", "script.analysis.failed"],
  ["agent.batch_unavailable", "script.analysis.failed"],
  ["agent.run_interrupted", "script.analysis.interrupted"],
  ["script.analysis_resume_available", "script.analysis.resume_available"],
  ["script.analysis_failed", "script.analysis.failed"],
  ["script.analysis_invalid", "script.analysis.invalid"],
  ["script_analysis.resource_limit", "script.analysis.resource_limit"],
  ["script_analysis.schema_invalid", "script.analysis.invalid"],
  ["script_analysis.semantic_invalid", "script.analysis.invalid"],
  ["source.analysis_save_failed", "script.analysis.failed"],
  ["source.changed", "script.analysis.failed"],
]);
const mutationTails = new Map<string, Promise<void>>();
const dagStateOperationContext = new AsyncLocalStorage<{
  active: boolean;
  key: string;
}>();
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateDagStateSchema = ajv.compile<DagStateDocument>(dagStateSchema);

export class DagStateStore {
  constructor(private readonly options: DagStateStoreOptions = {}) {}

  async create(
    packagePath: string,
    projectId: string,
  ): Promise<DagStateDocument> {
    assertProjectId(projectId);
    return withDagStateMutation(packagePath, async () => {
      const statePath = await stateDocumentPath(packagePath);
      const existing = await inspectExistingPath(statePath);
      if (existing === "file") {
        return this.inspect(packagePath, projectId);
      }
      if (existing !== "missing") {
        throw new DagStateStoreProblem("dag_state.layout_invalid");
      }
      const document = assertDagStateDocument({
        schemaVersion: 1,
        graphVersion: "static-comic-production-v1",
        projectId,
        revision: 1,
        updatedAt: this.now(),
        nodes: [],
        pendingInteractions: [],
      });
      try {
        await atomicCreateFile(statePath, serializeDagState(document));
        return document;
      } catch (error) {
        if (hasErrorCode(error, "EEXIST")) {
          return this.inspect(packagePath, projectId);
        }
        throw asDagStateProblem(error);
      }
    });
  }

  async inspect(
    packagePath: string,
    projectId: string,
  ): Promise<DagStateDocument> {
    assertProjectId(projectId);
    return withDagStateMutation(packagePath, async () => {
      try {
        const statePath = await stateDocumentPath(packagePath);
        const serialized = await readStoredUtf8(
          statePath,
          maximumDagStateBytes,
        );
        let value: unknown;
        try {
          value = JSON.parse(serialized) as unknown;
        } catch (error) {
          throw new DagStateStoreProblem("dag_state.invalid", { cause: error });
        }
        const document = assertDagStateDocument(value);
        if (
          document.projectId !== projectId ||
          serializeDagState(document) !== serialized
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        await this.options.onOperation?.("dag.read", 1);
        return document;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async inspectRetiredImageGenerationCheckpoints(
    packagePath: string,
    projectId: string,
  ): Promise<DagRetiredImageGenerationCheckpoint[]> {
    assertProjectId(projectId);
    return withDagStateMutation(packagePath, async () => {
      try {
        const statePath = await stateDocumentPath(packagePath);
        await this.inspect(packagePath, projectId);
        const ledgerPath = join(
          dirname(statePath),
          "retired-image-submissions.json",
        );
        const existing = await inspectExistingPath(ledgerPath);
        if (existing === "missing") return [];
        if (existing !== "file") {
          throw new DagStateStoreProblem("dag_state.layout_invalid");
        }
        const serialized = await readStoredUtf8(
          ledgerPath,
          maximumDagStateBytes,
        );
        let value: unknown;
        try {
          value = JSON.parse(serialized) as unknown;
        } catch (error) {
          throw new DagStateStoreProblem("dag_state.invalid", {
            cause: error,
          });
        }
        const ledger = assertRetiredImageGenerationCheckpointLedger(value);
        if (
          serializeRetiredImageGenerationCheckpointLedger(ledger) !==
          serialized
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        return structuredClone(ledger.entries);
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async registerSource(
    packagePath: string,
    projectId: string,
    sourceId: string,
    sourceHash: string,
  ): Promise<DagStateDocument> {
    return this.registerSources(packagePath, projectId, [
      { sourceId, sourceHash },
    ]);
  }

  async registerSources(
    packagePath: string,
    projectId: string,
    sources: readonly DagSourceRegistration[],
  ): Promise<DagStateDocument> {
    assertProjectId(projectId);
    const requestedSourceIds = new Set<string>();
    for (const { sourceId, sourceHash } of sources) {
      assertSourceId(sourceId);
      assertSha256(sourceHash);
      if (requestedSourceIds.has(sourceId)) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
      requestedSourceIds.add(sourceId);
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const scopedNodesBySource = new Map<string, DagStateNode[]>();
        for (const node of document.nodes) {
          const sourceId = node.scope.sourceId;
          if (sourceId === undefined || !requestedSourceIds.has(sourceId)) {
            continue;
          }
          const scopedNodes = scopedNodesBySource.get(sourceId) ?? [];
          scopedNodes.push(node);
          scopedNodesBySource.set(sourceId, scopedNodes);
        }
        const addedNodes: DagStateNode[] = [];
        for (const { sourceId, sourceHash } of sources) {
          const scopedNodes = scopedNodesBySource.get(sourceId) ?? [];
          if (scopedNodes.length === 0) {
            const analysisId = analysisNodeId(sourceId);
            addedNodes.push(
              {
                id: analysisId,
                type: "script.analyze",
                version: 1,
                scope: { projectId, sourceId },
                dependencies: [],
                status: "ready",
                executor: "agent",
                resourceClass: "agent",
                inputHashes: { source_sha256: sourceHash },
                outputs: [],
                attempts: 0,
                maxAttempts: 10_000,
              },
              {
                id: charactersNodeId(sourceId),
                type: "characters.extract",
                version: 1,
                scope: { projectId, sourceId },
                dependencies: [analysisId],
                status: "pending",
                executor: "agent",
                resourceClass: "agent",
                inputHashes: {},
                outputs: [],
                attempts: 0,
                maxAttempts: 3,
              },
              {
                id: narrationNodeId(sourceId),
                type: "narration.synthesize",
                version: 1,
                scope: { projectId, sourceId },
                dependencies: [analysisId],
                status: "pending",
                executor: "external",
                resourceClass: "tts",
                inputHashes: {},
                outputs: [],
                attempts: 0,
                maxAttempts: 3,
              },
            );
            continue;
          }
          const analysis = scopedNodes.find(
            (node) => node.type === "script.analyze",
          );
          const characters = scopedNodes.find(
            (node) => node.type === "characters.extract",
          );
          const narration = scopedNodes.find(
            (node) => node.type === "narration.synthesize",
          );
          if (
            analysis === undefined ||
            characters === undefined ||
            narration === undefined ||
            characters.dependencies.length !== 1 ||
            characters.dependencies[0] !== analysis.id ||
            narration.dependencies.length !== 1 ||
            narration.dependencies[0] !== analysis.id
          ) {
            throw new DagStateStoreProblem("dag_state.invalid");
          }
          if (analysis.inputHashes.source_sha256 !== sourceHash) {
            throw new DagStateStoreProblem("dag_state.conflict");
          }
        }
        if (addedNodes.length === 0) {
          return document;
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: this.now(),
          nodes: [...document.nodes, ...addedNodes],
        });
        const statePath = await stateDocumentPath(packagePath);
        await atomicReplaceFile(
          statePath,
          serializeDagState(next),
          serializeDagState(document),
        );
        this.options.onOperation?.("dag.write", 1);
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markScriptAnalysisSucceeded(
    packagePath: string,
    projectId: string,
    sourceId: string,
    inputHashes: Record<string, string>,
    output: DagArtifactOutput,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertScriptAnalysisInputHashes(inputHashes);
    assertArtifactOutput(output);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = document.nodes.find(
          (node) =>
            node.type === "script.analyze" && node.scope.sourceId === sourceId,
        );
        if (analysis === undefined) {
          throw new DagStateStoreProblem("dag_state.not_found");
        }
        if (analysis.inputHashes.source_sha256 !== inputHashes.source_sha256) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (analysis.status === "succeeded") {
          if (
            equalJson(analysis.inputHashes, inputHashes) &&
            analysis.outputs.length === 1 &&
            equalJson(analysis.outputs[0], output)
          ) {
            return document;
          }
        }
        if (
          analysis.status === "running" &&
          (analysis.startedAt === undefined ||
            !equalJson(analysis.inputHashes, inputHashes))
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (
          ![
            "ready",
            "running",
            "succeeded",
            "failed",
            "stale",
            "cancelled",
          ].includes(analysis.status) ||
          (analysis.status !== "running" &&
            analysis.attempts >= analysis.maxAttempts)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const completingRunningAttempt = analysis.status === "running";
        const observedAt = this.now();
        const finishedAt = completingRunningAttempt
          ? terminalTimestamp(observedAt, analysis.startedAt!)
          : observedAt;
        const hasGeneratedNarration = document.nodes.some(
          ({ id }) => id === narrationLockNodeId(sourceId),
        );
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id === analysis.id) {
            const base = withoutDerivedExecutionState(node);
            return {
              ...base,
              status: "succeeded",
              inputHashes: { ...inputHashes },
              cacheKey: hashCanonical(inputHashes),
              outputs: [{ ...output }],
              attempts: node.attempts + (completingRunningAttempt ? 0 : 1),
              ...(completingRunningAttempt
                ? { startedAt: analysis.startedAt }
                : {}),
              finishedAt,
            };
          }
          if (
            node.scope.sourceId === sourceId &&
            node.dependencies.includes(analysis.id)
          ) {
            if (isUnsafeNarrationSubmissionState(node)) {
              return node;
            }
            const base = withoutDerivedExecutionState(node);
            if (
              node.status === "stale" &&
              node.type === "narration.synthesize" &&
              (node.attempts > 0 || hasGeneratedNarration)
            ) {
              return {
                ...base,
                status: "stale",
                inputHashes: {},
                outputs: [],
              };
            }
            return {
              ...base,
              status: "ready",
              inputHashes: { analysis: output.sha256 },
              outputs: [],
            };
          }
          return node;
        });
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        const statePath = await stateDocumentPath(packagePath);
        await atomicReplaceFile(
          statePath,
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markScriptAnalysisRecovered(
    packagePath: string,
    projectId: string,
    sourceId: string,
    inputHashes: Record<string, string>,
    output: DagArtifactOutput,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertScriptAnalysisInputHashes(inputHashes);
    assertArtifactOutput(output);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = document.nodes.find(
          (node) =>
            node.type === "script.analyze" && node.scope.sourceId === sourceId,
        );
        if (analysis === undefined) {
          throw new DagStateStoreProblem("dag_state.not_found");
        }
        if (analysis.inputHashes.source_sha256 !== inputHashes.source_sha256) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (analysis.status === "succeeded") {
          if (
            equalJson(analysis.inputHashes, inputHashes) &&
            analysis.outputs.length === 1 &&
            equalJson(analysis.outputs[0], output)
          ) {
            return document;
          }
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (
          !["running", "failed"].includes(analysis.status) ||
          analysis.startedAt === undefined ||
          !equalJson(analysis.inputHashes, inputHashes)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const startedAt = analysis.startedAt;
        const finishedAt = terminalTimestamp(this.now(), startedAt);
        const hasGeneratedNarration = document.nodes.some(
          ({ id }) => id === narrationLockNodeId(sourceId),
        );
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id === analysis.id) {
            const base = withoutDerivedExecutionState(node);
            return {
              ...base,
              status: "succeeded",
              inputHashes: { ...inputHashes },
              cacheKey: hashCanonical(inputHashes),
              outputs: [{ ...output }],
              attempts: node.attempts,
              startedAt,
              finishedAt,
            };
          }
          if (
            node.scope.sourceId === sourceId &&
            node.dependencies.includes(analysis.id)
          ) {
            if (isUnsafeNarrationSubmissionState(node)) {
              return node;
            }
            const base = withoutDerivedExecutionState(node);
            if (
              node.status === "stale" &&
              node.type === "narration.synthesize" &&
              (node.attempts > 0 || hasGeneratedNarration)
            ) {
              return {
                ...base,
                status: "stale",
                inputHashes: {},
                outputs: [],
              };
            }
            return {
              ...base,
              status: "ready",
              inputHashes: { analysis: output.sha256 },
              outputs: [],
            };
          }
          return node;
        });
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        const statePath = await stateDocumentPath(packagePath);
        await atomicReplaceFile(
          statePath,
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async rebaseScriptAnalysisCache(
    packagePath: string,
    projectId: string,
    sourceId: string,
    inputHashes: Record<string, string>,
    output: DagArtifactOutput,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertScriptAnalysisInputHashes(inputHashes);
    assertArtifactOutput(output);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = document.nodes.find(
          (node) =>
            node.type === "script.analyze" && node.scope.sourceId === sourceId,
        );
        if (analysis === undefined) {
          throw new DagStateStoreProblem("dag_state.not_found");
        }
        if (analysis.inputHashes.source_sha256 !== inputHashes.source_sha256) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (!["succeeded", "stale"].includes(analysis.status)) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (
          analysis.status === "succeeded" &&
          (analysis.outputs.length !== 1 ||
            analysis.outputs[0]?.sha256 !== output.sha256)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const preservesEquivalentDependants =
          isScriptAnalysisLocalResumePending(analysis);
        const observedAt = this.now();
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id === analysis.id) {
            const base = withoutDerivedExecutionState(node);
            return {
              ...base,
              status: "succeeded",
              inputHashes: { ...inputHashes },
              cacheKey: hashCanonical(inputHashes),
              outputs: [{ ...output }],
              attempts: analysis.attempts,
              ...(analysis.startedAt === undefined
                ? {}
                : { startedAt: analysis.startedAt }),
              finishedAt: analysis.finishedAt ?? observedAt,
            };
          }
          if (
            node.scope.sourceId === sourceId &&
            node.dependencies.includes(analysis.id) &&
            node.status === "stale" &&
            !preservesEquivalentDependants
          ) {
            if (isUnsafeNarrationSubmissionState(node)) {
              return node;
            }
            const base = withoutDerivedExecutionState(node);
            return {
              ...base,
              status: "ready",
              inputHashes: { analysis: output.sha256 },
              outputs: [],
            };
          }
          return node;
        });
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: observedAt,
          nodes,
        });
        const statePath = await stateDocumentPath(packagePath);
        await atomicReplaceFile(
          statePath,
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markScriptAnalysisRunning(
    packagePath: string,
    projectId: string,
    sourceId: string,
    inputHashes: Record<string, string>,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertScriptAnalysisInputHashes(inputHashes);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = document.nodes.find(
          (node) =>
            node.type === "script.analyze" && node.scope.sourceId === sourceId,
        );
        if (analysis === undefined) {
          throw new DagStateStoreProblem("dag_state.not_found");
        }
        if (analysis.inputHashes.source_sha256 !== inputHashes.source_sha256) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (analysis.status === "running") {
          if (equalJson(analysis.inputHashes, inputHashes)) {
            return document;
          }
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (
          !["ready", "succeeded", "failed", "stale", "cancelled"].includes(
            analysis.status,
          ) ||
          analysis.attempts >= analysis.maxAttempts
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const startedAt = this.now();
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id !== analysis.id) {
            return node;
          }
          const base = withoutDerivedExecutionState(node);
          return {
            ...base,
            status: "running",
            inputHashes: { ...inputHashes },
            cacheKey: hashCanonical(inputHashes),
            outputs: [],
            attempts: node.attempts + 1,
            startedAt,
          };
        });
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: startedAt,
          nodes,
        });
        const statePath = await stateDocumentPath(packagePath);
        await atomicReplaceFile(
          statePath,
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markScriptAnalysisFailed(
    packagePath: string,
    projectId: string,
    sourceId: string,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertScriptAnalysisProblem(problem);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = document.nodes.find(
          (node) =>
            node.type === "script.analyze" && node.scope.sourceId === sourceId,
        );
        if (analysis === undefined) {
          throw new DagStateStoreProblem("dag_state.not_found");
        }
        if (analysis.status === "failed") {
          if (equalJson(analysis.problem, problem)) {
            return document;
          }
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (analysis.status !== "running" || analysis.startedAt === undefined) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = terminalTimestamp(this.now(), analysis.startedAt);
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id !== analysis.id) {
            return node;
          }
          return {
            ...node,
            status: "failed",
            outputs: [],
            finishedAt,
            problem: { ...problem },
          };
        });
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        const statePath = await stateDocumentPath(packagePath);
        await atomicReplaceFile(
          statePath,
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markScriptAnalysisCancelled(
    packagePath: string,
    projectId: string,
    sourceId: string,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertScriptAnalysisCancellationProblem(problem);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = document.nodes.find(
          (node) =>
            node.type === "script.analyze" && node.scope.sourceId === sourceId,
        );
        if (analysis === undefined) {
          throw new DagStateStoreProblem("dag_state.not_found");
        }
        if (analysis.status === "cancelled") {
          if (equalJson(analysis.problem, problem)) {
            return document;
          }
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (analysis.status !== "running" || analysis.startedAt === undefined) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = terminalTimestamp(this.now(), analysis.startedAt);
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id !== analysis.id) {
            return node;
          }
          return {
            ...node,
            status: "cancelled",
            outputs: [],
            finishedAt,
            problem: { ...problem },
          };
        });
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        const statePath = await stateDocumentPath(packagePath);
        await atomicReplaceFile(
          statePath,
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markCharacterDesignsRunning(
    packagePath: string,
    projectId: string,
    sourceId: string,
    inputHashes: DagCharacterDesignInputHashes,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertCharacterDesignInputHashes(inputHashes);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = scriptAnalysisNodeFor(document, sourceId);
        const characters = characterDesignNode(document, sourceId);
        assertCharacterDesignAnalysisAuthority(analysis, inputHashes);
        if (characters.status === "running") {
          if (equalJson(characters.inputHashes, inputHashes)) {
            return document;
          }
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (
          !["ready", "succeeded", "failed", "stale", "cancelled"].includes(
            characters.status,
          ) ||
          characters.attempts >= characters.maxAttempts
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const startedAt = this.now();
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id !== characters.id) {
            return node;
          }
          return {
            ...withoutDerivedExecutionState(node),
            status: "running",
            inputHashes: { ...inputHashes },
            cacheKey: hashCanonical(inputHashes),
            outputs: [],
            attempts: node.attempts + 1,
            startedAt,
          };
        });
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: startedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markCharacterDesignsSucceeded(
    packagePath: string,
    projectId: string,
    sourceId: string,
    inputHashes: DagCharacterDesignInputHashes,
    output: DagArtifactOutput,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertCharacterDesignInputHashes(inputHashes);
    assertArtifactOutput(output);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = scriptAnalysisNodeFor(document, sourceId);
        const characters = characterDesignNode(document, sourceId);
        assertCharacterDesignAnalysisAuthority(analysis, inputHashes);
        if (
          characters.status === "succeeded" &&
          equalJson(characters.inputHashes, inputHashes) &&
          characters.outputs.length === 1 &&
          equalJson(characters.outputs[0], output)
        ) {
          return document;
        }
        if (
          ![
            "ready",
            "running",
            "succeeded",
            "failed",
            "stale",
            "cancelled",
          ].includes(characters.status) ||
          (!["running", "succeeded"].includes(characters.status) &&
            characters.attempts >= characters.maxAttempts) ||
          (characters.status === "running" &&
            !equalJson(characters.inputHashes, inputHashes))
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const observedAt = this.now();
        const finishedAt =
          characters.status === "running" && characters.startedAt !== undefined
            ? terminalTimestamp(observedAt, characters.startedAt)
            : observedAt;
        let nodes = document.nodes.map((node): DagStateNode => {
          if (node.id !== characters.id) {
            return node;
          }
          return {
            ...withoutDerivedExecutionState(node),
            status: "succeeded",
            inputHashes: { ...inputHashes },
            cacheKey: hashCanonical(inputHashes),
            outputs: [{ ...output }],
            attempts:
              node.attempts +
              (["running", "succeeded"].includes(characters.status) ? 0 : 1),
            ...(characters.status === "running" &&
            characters.startedAt !== undefined
              ? { startedAt: characters.startedAt }
              : {}),
            finishedAt,
          };
        });
        nodes = materializeReadyStoryboardLifecycles(document, nodes, sourceId);
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markCharacterDesignsFailed(
    packagePath: string,
    projectId: string,
    sourceId: string,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertCharacterDesignProblem(problem);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const characters = characterDesignNode(document, sourceId);
        if (
          characters.status !== "running" ||
          characters.startedAt === undefined
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = terminalTimestamp(this.now(), characters.startedAt);
        const nodes = document.nodes.map((node): DagStateNode =>
          node.id === characters.id
            ? {
                ...node,
                status: "failed",
                outputs: [],
                finishedAt,
                problem: { ...problem },
              }
            : node,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markNarrationRunning(
    packagePath: string,
    projectId: string,
    sourceId: string,
    inputHashes: DagNarrationGenerationInputHashes,
    checkpoint: NarrationGenerationCheckpoint,
    confirmedUncertainGenerationId?: string,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertNarrationGenerationInputHashes(inputHashes);
    assertNarrationCheckpointMatchesInput(checkpoint, inputHashes);
    if (checkpoint.phase !== "submitting") {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = document.nodes.find(
          (node) =>
            node.type === "script.analyze" && node.scope.sourceId === sourceId,
        );
        const narration = document.nodes.find(
          (node) =>
            node.type === "narration.synthesize" &&
            node.scope.sourceId === sourceId,
        );
        if (
          analysis === undefined ||
          narration === undefined ||
          analysis.status !== "succeeded" ||
          analysis.inputHashes.source_sha256 !== inputHashes.source_sha256 ||
          analysis.outputs.length !== 1 ||
          analysis.outputs[0]!.sha256 !== inputHashes.analysis_sha256
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (narration.status === "running") {
          if (
            equalJson(narration.inputHashes, inputHashes) &&
            equalJson(narration.checkpoint, checkpoint)
          ) {
            return document;
          }
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const uncertainCheckpoint =
          narration.status === "failed" &&
          narration.problem?.code === "narration.submission_uncertain" &&
          narration.checkpoint !== undefined
            ? assertNarrationGenerationCheckpoint(narration.checkpoint)
            : null;
        if (
          narration.status === "failed" &&
          narration.problem?.code === "narration.checkpoint_invalid"
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (
          (uncertainCheckpoint !== null &&
            confirmedUncertainGenerationId !==
              uncertainCheckpoint.generationId) ||
          (uncertainCheckpoint === null &&
            confirmedUncertainGenerationId !== undefined)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const retriesCurrentInput = equalJson(
          narration.inputHashes,
          inputHashes,
        );
        const restartsPreTaskFailure =
          isRestartableNarrationPreTaskFailure(
            narration,
            inputHashes.narration_configuration_sha256,
          );
        const startsNewAnalysisAuthority =
          narration.status === "ready" &&
          narration.checkpoint === undefined &&
          !retriesCurrentInput;
        const resetsAttemptBudget =
          restartsPreTaskFailure || startsNewAnalysisAuthority;
        if (
          !["ready", "failed", "stale", "cancelled", "succeeded"].includes(
            narration.status,
          ) ||
          (!resetsAttemptBudget && narration.attempts >= narration.maxAttempts)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const startedAt = this.now();
        const lockId = narrationLockNodeId(sourceId);
        const staleDescendants = document.nodes.some(({ id }) => id === lockId)
          ? transitiveDependants(document.nodes, lockId)
          : new Set<string>();
        staleDescendants.delete(lockId);
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id === narration.id) {
            const base = withoutDerivedExecutionState(node);
            return {
              ...base,
              status: "running",
              inputHashes: { ...inputHashes },
              cacheKey: hashCanonical(inputHashes),
              outputs: [],
              attempts: resetsAttemptBudget ? 1 : node.attempts + 1,
              startedAt,
              checkpoint: structuredClone(checkpoint),
            };
          }
          if (node.id === lockId) {
            const base = withoutDerivedExecutionState(node);
            return {
              ...base,
              status: "pending",
              inputHashes: {},
              outputs: [],
            };
          }
          if (staleDescendants.has(node.id)) {
            const base = withoutDerivedExecutionState(node);
            return {
              ...base,
              status: "stale",
              inputHashes: {},
              outputs: [],
            };
          }
          return node;
        });
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: startedAt,
          nodes,
          pendingInteractions: document.pendingInteractions.filter(
            ({ nodeId }) => nodeId !== lockId,
          ),
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  /**
   * Reopens only a previously recorded provider-file download. This does not
   * create a provider task, consume the narration attempt budget, or alter the
   * recorded checkpoint identity.
   */
  async retryNarrationDownload(
    packagePath: string,
    projectId: string,
    sourceId: string,
    inputHashes: DagNarrationGenerationInputHashes,
    checkpoint: NarrationGenerationCheckpoint,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertNarrationGenerationInputHashes(inputHashes);
    assertNarrationCheckpointMatchesInput(checkpoint, inputHashes);
    if (
      !canRetryExistingNarrationDownload(
        checkpoint,
        inputHashes.narration_configuration_sha256,
      )
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = document.nodes.find(
          (node) =>
            node.type === "script.analyze" && node.scope.sourceId === sourceId,
        );
        const narration = narrationSynthesisNode(document, sourceId);
        if (
          analysis === undefined ||
          narration.status !== "failed" && narration.status !== "cancelled" ||
          analysis.status !== "succeeded" ||
          analysis.inputHashes.source_sha256 !== inputHashes.source_sha256 ||
          analysis.outputs.length !== 1 ||
          analysis.outputs[0]!.sha256 !== inputHashes.analysis_sha256 ||
          !equalJson(narration.inputHashes, inputHashes)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const recordedCheckpoint = assertNarrationGenerationCheckpoint(
          narration.checkpoint,
        );
        if (
          !equalJson(recordedCheckpoint, checkpoint) ||
          !canRetryExistingNarrationDownload(
            recordedCheckpoint,
            inputHashes.narration_configuration_sha256,
          )
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const startedAt = this.now();
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id !== narration.id) {
            return node;
          }
          const base = withoutDerivedExecutionState(node);
          return {
            ...base,
            status: "running",
            inputHashes: { ...inputHashes },
            cacheKey: hashCanonical(inputHashes),
            outputs: [],
            attempts: node.attempts,
            startedAt,
            checkpoint: structuredClone(checkpoint),
          };
        });
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: startedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async updateNarrationCheckpoint(
    packagePath: string,
    projectId: string,
    sourceId: string,
    checkpoint: NarrationGenerationCheckpoint,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertNarrationGenerationCheckpoint(checkpoint);
    if (checkpoint.phase === "downloaded") {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const narration = narrationSynthesisNode(document, sourceId);
        if (
          narration.status !== "running" ||
          narration.startedAt === undefined
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        assertNarrationGenerationInputHashes(
          narration.inputHashes as DagNarrationGenerationInputHashes,
        );
        assertNarrationCheckpointMatchesInput(
          checkpoint,
          narration.inputHashes as DagNarrationGenerationInputHashes,
        );
        const previous = assertNarrationGenerationCheckpoint(
          narration.checkpoint,
        );
        if (previous.generationId !== checkpoint.generationId) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (equalJson(previous, checkpoint)) {
          return document;
        }
        const updatedAt = terminalTimestamp(this.now(), narration.startedAt);
        const nodes = document.nodes.map((node): DagStateNode =>
          node.id === narration.id
            ? { ...node, checkpoint: structuredClone(checkpoint) }
            : node,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markNarrationSucceeded(
    packagePath: string,
    projectId: string,
    sourceId: string,
    inputHashes: DagNarrationGenerationInputHashes,
    checkpoint: NarrationGenerationCheckpoint,
    outputs: readonly DagArtifactOutput[],
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertNarrationGenerationInputHashes(inputHashes);
    assertNarrationCheckpointMatchesInput(checkpoint, inputHashes);
    if (checkpoint.phase !== "downloaded" || outputs.length < 2) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    outputs.forEach(assertArtifactOutput);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const narration = narrationSynthesisNode(document, sourceId);
        if (
          narration.status !== "running" ||
          narration.startedAt === undefined ||
          !equalJson(narration.inputHashes, inputHashes)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const startedAt = narration.startedAt;
        const previous = assertNarrationGenerationCheckpoint(
          narration.checkpoint,
        );
        if (previous.generationId !== checkpoint.generationId) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = terminalTimestamp(this.now(), startedAt);
        const lockId = narrationLockNodeId(sourceId);
        const draftSha = hashCanonical(checkpoint.draft);
        let foundLock = false;
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id === narration.id) {
            const base = withoutDerivedExecutionState(node);
            return {
              ...base,
              status: "succeeded",
              inputHashes: { ...inputHashes },
              cacheKey: hashCanonical(inputHashes),
              outputs: outputs.map((output) => ({ ...output })),
              attempts: node.attempts,
              startedAt,
              finishedAt,
              checkpoint: structuredClone(checkpoint),
            };
          }
          if (node.id === lockId) {
            foundLock = true;
            const base = withoutDerivedExecutionState(node);
            return {
              ...base,
              status: "waiting_for_user",
              inputHashes: { narration_draft_sha256: draftSha },
              outputs: [],
            };
          }
          return node;
        });
        if (!foundLock) {
          nodes.push({
            id: lockId,
            type: "narration.lock",
            version: 1,
            scope: { projectId, sourceId },
            dependencies: [narration.id],
            status: "waiting_for_user",
            executor: "human",
            resourceClass: "human",
            inputHashes: { narration_draft_sha256: draftSha },
            outputs: [],
            attempts: 0,
            maxAttempts: 10_000,
          });
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async replaceNarrationDownloadedDraft(
    packagePath: string,
    projectId: string,
    sourceId: string,
    expectedGenerationId: string,
    checkpoint: NarrationGenerationCheckpoint,
    outputs: readonly DagArtifactOutput[],
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    if (
      checkpoint.phase !== "downloaded" ||
      checkpoint.generationId === expectedGenerationId ||
      checkpoint.retime === undefined ||
      outputs.length < 2
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    outputs.forEach(assertArtifactOutput);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const narration = narrationSynthesisNode(document, sourceId);
        const lock = document.nodes.find(
          (node) => node.id === narrationLockNodeId(sourceId),
        );
        const previous = assertNarrationGenerationCheckpoint(
          narration.checkpoint,
        );
        assertNarrationGenerationInputHashes(
          narration.inputHashes as DagNarrationGenerationInputHashes,
        );
        assertNarrationCheckpointMatchesInput(
          checkpoint,
          narration.inputHashes as DagNarrationGenerationInputHashes,
        );
        if (
          narration.status !== "succeeded" ||
          lock?.status !== "waiting_for_user" ||
          previous.phase !== "downloaded" ||
          previous.generationId !== expectedGenerationId
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const updatedAt = this.now();
        const draftSha = hashCanonical(checkpoint.draft);
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id === narration.id) {
            return {
              ...node,
              cacheKey: hashCanonical({
                inputHashes: node.inputHashes,
                draft: checkpoint.draft,
              }),
              outputs: outputs.map((output) => ({ ...output })),
              finishedAt: updatedAt,
              checkpoint: structuredClone(checkpoint),
            };
          }
          if (node.id === lock.id) {
            return {
              ...withoutDerivedExecutionState(node),
              status: "waiting_for_user",
              inputHashes: { narration_draft_sha256: draftSha },
              outputs: [],
            };
          }
          return node;
        });
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markNarrationFailed(
    packagePath: string,
    projectId: string,
    sourceId: string,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    return this.markNarrationTerminal(
      packagePath,
      projectId,
      sourceId,
      "failed",
      problem,
    );
  }

  async markInterruptedNarrationSubmissions(
    packagePath: string,
    projectId: string,
    sourceIds: readonly string[],
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    sourceIds.forEach(assertSourceId);
    if (new Set(sourceIds).size !== sourceIds.length) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    assertNarrationProblem(problem, "failed");
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const requestedSourceIds = new Set(sourceIds);
        const narrationSourceIds = new Set(
          document.nodes
            .filter(
              (node) =>
                node.type === "narration.synthesize" &&
                node.scope.sourceId !== undefined,
            )
            .map((node) => node.scope.sourceId!),
        );
        for (const sourceId of requestedSourceIds) {
          if (!narrationSourceIds.has(sourceId)) {
            throw new DagStateStoreProblem("dag_state.not_found");
          }
        }
        const now = this.now();
        let changed = false;
        const nodes = document.nodes.map((node): DagStateNode => {
          const sourceId = node.scope.sourceId;
          if (
            node.type !== "narration.synthesize" ||
            sourceId === undefined ||
            !requestedSourceIds.has(sourceId) ||
            node.status !== "running" ||
            node.startedAt === undefined
          ) {
            return node;
          }
          const checkpoint =
            node.checkpoint === undefined
              ? null
              : assertNarrationGenerationCheckpoint(node.checkpoint);
          if (checkpoint !== null && checkpoint.phase !== "submitting") {
            return node;
          }
          changed = true;
          return {
            ...node,
            status: "failed",
            outputs: [],
            finishedAt: terminalTimestamp(now, node.startedAt),
            problem: { ...problem },
          };
        });
        if (!changed) {
          return document;
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: now,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markNarrationCancelled(
    packagePath: string,
    projectId: string,
    sourceId: string,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    return this.markNarrationTerminal(
      packagePath,
      projectId,
      sourceId,
      "cancelled",
      problem,
    );
  }

  private async markNarrationTerminal(
    packagePath: string,
    projectId: string,
    sourceId: string,
    status: "failed" | "cancelled",
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertNarrationProblem(problem, status);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const narration = narrationSynthesisNode(document, sourceId);
        if (narration.status === status) {
          if (equalJson(narration.problem, problem)) {
            return document;
          }
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (
          narration.status !== "running" ||
          narration.startedAt === undefined
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = terminalTimestamp(this.now(), narration.startedAt);
        const nodes = document.nodes.map((node): DagStateNode =>
          node.id === narration.id
            ? {
                ...node,
                status,
                outputs: [],
                finishedAt,
                problem: { ...problem },
              }
            : node,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markNarrationLocked(
    packagePath: string,
    projectId: string,
    sourceId: string,
    output: DagArtifactOutput,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertArtifactOutput(output);
    if (output.name !== "narration_master") {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const narration = narrationSynthesisNode(document, sourceId);
        const lock = document.nodes.find(
          (node) => node.id === narrationLockNodeId(sourceId),
        );
        if (
          narration.status !== "succeeded" ||
          lock === undefined ||
          lock.status !== "waiting_for_user"
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = this.now();
        const alignmentId = narrationAlignmentNodeId(sourceId);
        const finalizationId = episodeFinalizationNodeId(sourceId);
        let foundAlignment = false;
        let foundFinalization = false;
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id === lock.id) {
            const base = withoutDerivedExecutionState(node);
            return {
              ...base,
              status: "succeeded",
              inputHashes: { ...lock.inputHashes },
              cacheKey: hashCanonical(lock.inputHashes),
              outputs: [{ ...output }],
              attempts: node.attempts + 1,
              startedAt: finishedAt,
              finishedAt,
            };
          }
          if (node.id === alignmentId) {
            foundAlignment = true;
            return {
              ...withoutDerivedExecutionState(node),
              status: "ready",
              inputHashes: {},
              outputs: [],
            };
          }
          if (node.id === finalizationId) {
            foundFinalization = true;
            return {
              ...withoutDerivedExecutionState(node),
              status: "pending",
              inputHashes: {},
              outputs: [],
            };
          }
          return node;
        });
        if (!foundAlignment) {
          nodes.push(narrationAlignmentNode(projectId, sourceId, "ready"));
        }
        if (!foundFinalization) {
          nodes.push(episodeFinalizationNode(projectId, sourceId, "pending"));
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markNarrationAlignmentSucceeded(
    packagePath: string,
    projectId: string,
    sourceId: string,
    inputHashes: DagNarrationAlignmentInputHashes,
    output: DagArtifactOutput,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertNarrationAlignmentInputHashes(inputHashes);
    assertArtifactOutput(output);
    if (output.name !== "aligned_narration_segments") {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = scriptAnalysisNodeFor(document, sourceId);
        const narration = narrationSynthesisNode(document, sourceId);
        const lock = narrationLockNode(document, sourceId);
        const alignment = narrationAlignmentNodeFor(document, sourceId);
        const finalization = episodeFinalizationNodeFor(document, sourceId);
        if (
          analysis.status !== "succeeded" ||
          analysis.inputHashes.source_sha256 !== inputHashes.source_sha256 ||
          analysis.outputs.length !== 1 ||
          analysis.outputs[0]!.sha256 !== inputHashes.analysis_sha256 ||
          narration.status !== "succeeded" ||
          narration.inputHashes.source_sha256 !== inputHashes.source_sha256 ||
          narration.inputHashes.analysis_sha256 !==
            inputHashes.analysis_sha256 ||
          narration.inputHashes.narration_text_sha256 !==
            inputHashes.spoken_text_sha256 ||
          lock.status !== "succeeded" ||
          lock.outputs.length !== 1 ||
          lock.outputs[0]!.sha256 !== inputHashes.narration_master_sha256
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (
          alignment.status === "succeeded" &&
          equalJson(alignment.inputHashes, inputHashes) &&
          alignment.outputs.length === 1 &&
          equalJson(alignment.outputs[0], output)
        ) {
          return document;
        }
        if (
          alignment.status !== "ready" ||
          alignment.attempts >= alignment.maxAttempts ||
          !["pending", "ready", "stale"].includes(finalization.status)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = this.now();
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id === alignment.id) {
            const base = withoutDerivedExecutionState(node);
            return {
              ...base,
              status: "succeeded",
              inputHashes: { ...inputHashes },
              cacheKey: hashCanonical(inputHashes),
              outputs: [{ ...output }],
              attempts: node.attempts + 1,
              startedAt: finishedAt,
              finishedAt,
            };
          }
          if (node.id === finalization.id) {
            return {
              ...withoutDerivedExecutionState(node),
              status: "ready",
              inputHashes: {
                analysis_sha256: inputHashes.analysis_sha256,
                narration_alignment_sha256: output.sha256,
                narration_master_sha256: inputHashes.narration_master_sha256,
              },
              outputs: [],
            };
          }
          return node;
        });
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeTimelineCompilationRunning(
    packagePath: string,
    projectId: string,
    sourceId: string,
    inputHashes: DagNarrationAlignmentInputHashes,
    checkpoint: DagEpisodeTimelineCompilationCheckpoint,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertNarrationAlignmentInputHashes(inputHashes);
    assertEpisodeTimelineCompilationCheckpoint(checkpoint);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        assertNarrationAlignmentUpstreamAuthority(
          document,
          sourceId,
          inputHashes,
        );
        const alignment = narrationAlignmentNodeFor(document, sourceId);
        if (alignment.status === "running") {
          if (
            equalJson(alignment.inputHashes, inputHashes) &&
            episodeTimelineCompilationCheckpointMatches(
              alignment.checkpoint,
              checkpoint,
            )
          ) {
            return document;
          }
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const retriesCurrentInput = equalJson(
          alignment.inputHashes,
          inputHashes,
        );
        if (
          !["ready", "succeeded", "failed", "stale"].includes(
            alignment.status,
          ) ||
          (retriesCurrentInput && alignment.attempts >= alignment.maxAttempts)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const startedAt = this.now();
        const previousTerminalProblem =
          retriesCurrentInput && alignment.status === "failed"
            ? alignment.problem
            : undefined;
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id !== alignment.id) {
            return node;
          }
          return {
            ...withoutDerivedExecutionState(node),
            status: "running",
            inputHashes: { ...inputHashes },
            cacheKey: hashCanonical(inputHashes),
            outputs: [],
            attempts: retriesCurrentInput ? node.attempts + 1 : 1,
            startedAt,
            checkpoint: {
              schemaVersion: checkpoint.schemaVersion,
              baselineProjectRevision: checkpoint.baselineProjectRevision,
              baselineAuthoritySha256: checkpoint.baselineAuthoritySha256,
              ...(previousTerminalProblem === undefined
                ? {}
                : {
                    previousTerminalProblem: {
                      ...previousTerminalProblem,
                    },
                  }),
            },
          };
        });
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: startedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeTimelineCompilationFailed(
    packagePath: string,
    projectId: string,
    sourceId: string,
    inputHashes: DagNarrationAlignmentInputHashes,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertNarrationAlignmentInputHashes(inputHashes);
    assertEpisodeTimelineCompilationProblem(problem);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const alignment = narrationAlignmentNodeFor(document, sourceId);
        if (
          alignment.status === "failed" &&
          equalJson(alignment.inputHashes, inputHashes) &&
          equalJson(alignment.problem, problem)
        ) {
          return document;
        }
        if (
          alignment.status !== "running" ||
          alignment.startedAt === undefined ||
          !equalJson(alignment.inputHashes, inputHashes) ||
          alignment.checkpoint === undefined
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        assertEpisodeTimelineCompilationCheckpoint(alignment.checkpoint);
        const finishedAt = terminalTimestamp(this.now(), alignment.startedAt);
        const nodes = document.nodes.map((node): DagStateNode =>
          node.id === alignment.id
            ? {
                ...node,
                status: "failed",
                outputs: [],
                finishedAt,
                problem: { ...problem },
              }
            : node,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodesFinalized(
    packagePath: string,
    projectId: string,
    sourceId: string,
    inputHashes: DagEpisodeFinalizationInputHashes,
    episodes: readonly DagFinalizedEpisode[],
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeFinalizationInputHashes(inputHashes);
    assertFinalizedEpisodes(episodes);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = scriptAnalysisNodeFor(document, sourceId);
        const lock = narrationLockNode(document, sourceId);
        const alignment = narrationAlignmentNodeFor(document, sourceId);
        const finalization = episodeFinalizationNodeFor(document, sourceId);
        const outputs = episodes.map(({ output }) => ({ ...output }));
        if (
          analysis.status !== "succeeded" ||
          analysis.inputHashes.source_sha256 !== inputHashes.source_sha256 ||
          analysis.outputs.length !== 1 ||
          analysis.outputs[0]!.sha256 !== inputHashes.analysis_sha256 ||
          lock.status !== "succeeded" ||
          lock.outputs.length !== 1 ||
          lock.outputs[0]!.sha256 !== inputHashes.narration_master_sha256 ||
          alignment.status !== "succeeded" ||
          alignment.outputs.length !== 1 ||
          alignment.outputs[0]!.sha256 !==
            inputHashes.narration_alignment_sha256
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (
          finalization.status === "succeeded" &&
          equalJson(finalization.inputHashes, inputHashes) &&
          equalJson(finalization.outputs, outputs)
        ) {
          return document;
        }
        if (
          finalization.status !== "ready" ||
          finalization.attempts >= finalization.maxAttempts
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = this.now();
        const episodeByNodeId = new Map(
          episodes.map((episode) => [
            timelineCompilationNodeId(episode.episodeId),
            episode,
          ]),
        );
        const foundTimelineNodeIds = new Set<string>();
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id === finalization.id) {
            const base = withoutDerivedExecutionState(node);
            return {
              ...base,
              status: "succeeded",
              inputHashes: { ...inputHashes },
              cacheKey: hashCanonical(inputHashes),
              outputs,
              attempts: node.attempts + 1,
              startedAt: finishedAt,
              finishedAt,
            };
          }
          if (
            node.type !== "timeline.compile_base" ||
            node.scope.sourceId !== sourceId
          ) {
            return node;
          }
          const episode = episodeByNodeId.get(node.id);
          if (episode === undefined) {
            return {
              ...withoutDerivedExecutionState(node),
              status: "stale",
              inputHashes: {},
              outputs: [],
            };
          }
          foundTimelineNodeIds.add(node.id);
          return {
            ...withoutDerivedExecutionState(node),
            status: "ready",
            inputHashes: { episode_sha256: episode.output.sha256 },
            outputs: [],
          };
        });
        for (const episode of episodes) {
          const nodeId = timelineCompilationNodeId(episode.episodeId);
          if (!foundTimelineNodeIds.has(nodeId)) {
            nodes.push(
              timelineCompilationNode(
                projectId,
                sourceId,
                episode.episodeId,
                episode.output.sha256,
              ),
            );
          }
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markTimelineCompiled(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagTimelineCompilationInputHashes,
    outputs: readonly DagArtifactOutput[],
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertTimelineCompilationInputHashes(inputHashes);
    assertTimelineCompilationOutputs(outputs);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const lock = narrationLockNode(document, sourceId);
        const alignment = narrationAlignmentNodeFor(document, sourceId);
        const finalization = episodeFinalizationNodeFor(document, sourceId);
        const timeline = timelineCompilationNodeFor(
          document,
          sourceId,
          episodeId,
        );
        if (
          lock.status !== "succeeded" ||
          lock.outputs.length !== 1 ||
          lock.outputs[0]!.sha256 !== inputHashes.narration_master_sha256 ||
          alignment.status !== "succeeded" ||
          alignment.outputs.length !== 1 ||
          alignment.outputs[0]!.sha256 !==
            inputHashes.narration_alignment_sha256 ||
          finalization.status !== "succeeded" ||
          !finalization.outputs.some(
            (output) => output.sha256 === inputHashes.episode_sha256,
          ) ||
          timeline.inputHashes.episode_sha256 !== inputHashes.episode_sha256
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (
          timeline.status === "succeeded" &&
          equalJson(timeline.inputHashes, inputHashes) &&
          equalJson(timeline.outputs, outputs)
        ) {
          return document;
        }
        if (
          timeline.status !== "ready" ||
          timeline.attempts >= timeline.maxAttempts
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = this.now();
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id !== timeline.id) {
            return node;
          }
          const base = withoutDerivedExecutionState(node);
          return {
            ...base,
            status: "succeeded",
            inputHashes: { ...inputHashes },
            cacheKey: hashCanonical(inputHashes),
            outputs: outputs.map((output) => ({ ...output })),
            attempts: node.attempts + 1,
            startedAt: finishedAt,
            finishedAt,
          };
        });
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async replaceTimelineDerivedOutputs(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    expectedEpisodeSha256: string,
    outputs: readonly DagArtifactOutput[],
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertSha256(expectedEpisodeSha256);
    assertTimelineCompilationOutputs(outputs);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const timeline = timelineCompilationNodeFor(
          document,
          sourceId,
          episodeId,
        );
        if (
          timeline.status !== "succeeded" ||
          timeline.inputHashes.episode_sha256 !== expectedEpisodeSha256
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (equalJson(timeline.outputs, outputs)) {
          return document;
        }
        const affectedNodeIds = transitiveDependants(
          document.nodes,
          timeline.id,
        );
        affectedNodeIds.delete(timeline.id);
        const finishedAt = this.now();
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id === timeline.id) {
            return {
              ...node,
              cacheKey: hashCanonical({
                inputHashes: node.inputHashes,
                outputs,
              }),
              outputs: outputs.map((output) => ({ ...output })),
              finishedAt,
            };
          }
          if (!affectedNodeIds.has(node.id)) {
            return node;
          }
          return {
            ...withoutDerivedExecutionState(node),
            status: "stale",
            outputs: [],
          };
        });
        const pendingInteractions = document.pendingInteractions.filter(
          ({ nodeId }) => !affectedNodeIds.has(nodeId),
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
          pendingInteractions,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async reconcileEpisodeTimelineAuthority(
    packagePath: string,
    projectId: string,
    sourceId: string,
    authority: DagEpisodeTimelineAuthority | null,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    if (authority !== null) {
      assertEpisodeTimelineAuthority(authority);
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = scriptAnalysisNodeFor(document, sourceId);
        const narration = narrationSynthesisNode(document, sourceId);
        const lock = narrationLockNode(document, sourceId);
        if (lock.status !== "succeeded" || lock.outputs.length !== 1) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (
          authority !== null &&
          (analysis.status !== "succeeded" ||
            analysis.inputHashes.source_sha256 !==
              authority.alignment.inputHashes.source_sha256 ||
            analysis.outputs.length !== 1 ||
            analysis.outputs[0]!.sha256 !==
              authority.alignment.inputHashes.analysis_sha256 ||
            narration.status !== "succeeded" ||
            narration.inputHashes.source_sha256 !==
              authority.alignment.inputHashes.source_sha256 ||
            narration.inputHashes.analysis_sha256 !==
              authority.alignment.inputHashes.analysis_sha256 ||
            narration.inputHashes.narration_text_sha256 !==
              authority.alignment.inputHashes.spoken_text_sha256 ||
            lock.outputs[0]!.sha256 !==
              authority.alignment.inputHashes.narration_master_sha256)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }

        const finishedAt = this.now();
        const alignmentId = narrationAlignmentNodeId(sourceId);
        const finalizationId = episodeFinalizationNodeId(sourceId);
        const existingAlignment = document.nodes.find(
          ({ id }) => id === alignmentId,
        );
        const existingFinalization = document.nodes.find(
          ({ id }) => id === finalizationId,
        );
        const alignmentBase =
          existingAlignment ??
          narrationAlignmentNode(projectId, sourceId, "ready");
        const finalizationBase =
          existingFinalization ??
          episodeFinalizationNode(projectId, sourceId, "pending");
        const desiredNodes = new Map<string, DagStateNode>();

        if (authority === null) {
          desiredNodes.set(
            alignmentId,
            resetReconciledNode(alignmentBase, "ready"),
          );
          desiredNodes.set(
            finalizationId,
            resetReconciledNode(finalizationBase, "pending"),
          );
        } else {
          desiredNodes.set(
            alignmentId,
            reconcileSucceededNode(
              alignmentBase,
              authority.alignment.inputHashes,
              [authority.alignment.output],
              finishedAt,
              false,
            ),
          );
          const finalizationOutputs = authority.finalization.episodes.map(
            ({ output }) => ({ ...output }),
          );
          desiredNodes.set(
            finalizationId,
            reconcileSucceededNode(
              finalizationBase,
              authority.finalization.inputHashes,
              finalizationOutputs,
              finishedAt,
              false,
            ),
          );
          for (const episode of authority.finalization.episodes) {
            const timelineId = timelineCompilationNodeId(episode.episodeId);
            const timelineBase =
              document.nodes.find(({ id }) => id === timelineId) ??
              timelineCompilationNode(
                projectId,
                sourceId,
                episode.episodeId,
                episode.output.sha256,
              );
            desiredNodes.set(
              timelineId,
              reconcileSucceededNode(
                timelineBase,
                episode.timeline.inputHashes,
                episode.timeline.outputs,
                finishedAt,
                true,
              ),
            );
          }
        }

        const affectedNodeIds = new Set<string>();
        for (const [nodeId, desired] of desiredNodes) {
          const existing = document.nodes.find(({ id }) => id === nodeId);
          if (existing !== undefined && !equalJson(existing, desired)) {
            for (const affected of transitiveDependants(
              document.nodes,
              nodeId,
            )) {
              affectedNodeIds.add(affected);
            }
          }
        }
        const desiredTimelineIds = new Set(
          [...desiredNodes.keys()].filter((id) =>
            id.startsWith("node_timeline_compile_base_"),
          ),
        );
        for (const node of document.nodes) {
          if (
            node.type === "timeline.compile_base" &&
            node.scope.sourceId === sourceId &&
            !desiredTimelineIds.has(node.id)
          ) {
            for (const affected of transitiveDependants(
              document.nodes,
              node.id,
            )) {
              affectedNodeIds.add(affected);
            }
          }
        }

        const foundDesiredIds = new Set<string>();
        const nodes = document.nodes.map((node): DagStateNode => {
          const desired = desiredNodes.get(node.id);
          if (desired !== undefined) {
            foundDesiredIds.add(node.id);
            return desired;
          }
          if (
            (node.type === "timeline.compile_base" &&
              node.scope.sourceId === sourceId &&
              !desiredTimelineIds.has(node.id)) ||
            affectedNodeIds.has(node.id)
          ) {
            return staleReconciledNode(node);
          }
          return node;
        });
        for (const [nodeId, desired] of desiredNodes) {
          if (!foundDesiredIds.has(nodeId)) {
            nodes.push(desired);
          }
        }
        const pendingInteractions = document.pendingInteractions.filter(
          ({ nodeId }) => !affectedNodeIds.has(nodeId),
        );
        if (
          equalJson(nodes, document.nodes) &&
          equalJson(pendingInteractions, document.pendingInteractions)
        ) {
          return document;
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
          pendingInteractions,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async reconcileEpisodeBgmAuthority(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    authority: DagEpisodeBgmAuthority | null,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    if (authority !== null) {
      assertEpisodeBgmAuthority(authority);
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const timeline = document.nodes.find(
          (node) =>
            node.id === timelineCompilationNodeId(episodeId) &&
            node.scope.sourceId === sourceId,
        );
        if (timeline === undefined || timeline.status !== "succeeded") {
          if (authority === null) {
            return document;
          }
          if (timeline === undefined) {
            throw new DagStateStoreProblem("dag_state.not_found");
          }
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (
          authority !== null &&
          !timeline.outputs.some(
            ({ name, sha256 }) =>
              name === "base_timeline" &&
              sha256 === authority.analysis.inputHashes.timeline_sha256,
          )
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = this.now();
        const analysisId = bgmAnalysisNodeId(episodeId);
        const roughMixId = bgmRoughMixNodeId(episodeId);
        const analysisBase =
          document.nodes.find(({ id }) => id === analysisId) ??
          bgmAnalysisNode(projectId, sourceId, episodeId);
        const roughMixBase =
          document.nodes.find(({ id }) => id === roughMixId) ??
          bgmRoughMixNode(projectId, sourceId, episodeId);
        const desiredAnalysis =
          authority === null
            ? resetReconciledNode(analysisBase, "ready")
            : reconcileSucceededNode(
                analysisBase,
                authority.analysis.inputHashes,
                [authority.analysis.output],
                finishedAt,
                true,
              );
        const pendingRoughMixInputHashes: DagBgmRoughMixInputHashes | null =
          authority === null
            ? null
            : {
                timeline_sha256: authority.analysis.inputHashes.timeline_sha256,
                narration_master_sha256:
                  authority.analysis.inputHashes.narration_master_sha256,
                beat_map_sha256: authority.analysis.output.sha256,
                mix_plan_sha256: authority.analysis.mixPlanSha256,
              };
        const desiredRoughMix =
          authority?.roughMix !== undefined && authority.roughMix !== null
            ? reconcileSucceededNode(
                roughMixBase,
                authority.roughMix.inputHashes,
                [authority.roughMix.output],
                finishedAt,
                true,
                BGM_ROUGH_MIX_NODE_VERSION,
              )
            : pendingRoughMixInputHashes === null
              ? resetReconciledNode(roughMixBase, "pending")
              : {
                  ...withoutDerivedExecutionState(roughMixBase),
                  version: BGM_ROUGH_MIX_NODE_VERSION,
                  status: "ready" as const,
                  attempts: 0,
                  inputHashes: pendingRoughMixInputHashes,
                  outputs: [],
                };
        const desiredById = new Map<string, DagStateNode>([
          [analysisId, desiredAnalysis],
          [roughMixId, desiredRoughMix],
        ]);
        const projectedNodes = document.nodes.map(
          (node) => desiredById.get(node.id) ?? node,
        );
        const projectedNodeIds = new Set(projectedNodes.map(({ id }) => id));
        for (const desired of desiredById.values()) {
          if (!projectedNodeIds.has(desired.id)) {
            projectedNodeIds.add(desired.id);
            projectedNodes.push(desired);
          }
        }
        const projectedDocument = { ...document, nodes: projectedNodes };
        if (
          storyboardUpstreamIsSucceeded(projectedDocument, sourceId, episodeId)
        ) {
          const storyboardLifecycleIds = new Set([
            storyboardGenerationNodeId(episodeId),
            storyboardReviewNodeId(episodeId),
            promptCompilationNodeId(episodeId),
          ]);
          const lifecycleProjection = materializeReadyStoryboardLifecycles(
            document,
            projectedNodes,
            sourceId,
            [episodeId],
          );
          for (const node of lifecycleProjection) {
            if (!storyboardLifecycleIds.has(node.id)) {
              continue;
            }
            const existing = document.nodes.find(({ id }) => id === node.id);
            if (existing === undefined || isUntouchedPendingNode(existing)) {
              desiredById.set(node.id, node);
            }
          }
        }
        const affectedNodeIds = new Set<string>();
        for (const [nodeId, desired] of desiredById) {
          const existing = document.nodes.find(({ id }) => id === nodeId);
          if (existing !== undefined && !equalJson(existing, desired)) {
            for (const affected of transitiveDependants(
              document.nodes,
              nodeId,
            )) {
              if (!desiredById.has(affected)) {
                affectedNodeIds.add(affected);
              }
            }
          }
        }
        const found = new Set<string>();
        let nodes = document.nodes.map((node): DagStateNode => {
          const desired = desiredById.get(node.id);
          if (desired !== undefined) {
            found.add(node.id);
            return desired;
          }
          return affectedNodeIds.has(node.id)
            ? staleReconciledNode(node)
            : node;
        });
        for (const [nodeId, desired] of desiredById) {
          if (!found.has(nodeId)) {
            nodes.push(desired);
          }
        }
        nodes = materializeReadyStoryboardLifecycles(
          document,
          nodes,
          sourceId,
          [episodeId],
        );
        const pendingInteractions = document.pendingInteractions.filter(
          ({ nodeId }) =>
            !affectedNodeIds.has(nodeId) && !desiredById.has(nodeId),
        );
        if (
          equalJson(nodes, document.nodes) &&
          equalJson(pendingInteractions, document.pendingInteractions)
        ) {
          return document;
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
          pendingInteractions,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeBgmAnalysisRunning(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagBgmAnalysisInputHashes,
    checkpoint: DagBgmAnalysisCheckpoint,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertBgmAnalysisInputHashes(inputHashes);
    assertBgmAnalysisCheckpoint(checkpoint);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const timeline = timelineCompilationNodeFor(
          document,
          sourceId,
          episodeId,
        );
        if (
          timeline.status !== "succeeded" ||
          !timeline.outputs.some(
            ({ name, sha256 }) =>
              name === "base_timeline" &&
              sha256 === inputHashes.timeline_sha256,
          )
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const analysisId = bgmAnalysisNodeId(episodeId);
        const roughMixId = bgmRoughMixNodeId(episodeId);
        const analysisBase =
          document.nodes.find(({ id }) => id === analysisId) ??
          bgmAnalysisNode(projectId, sourceId, episodeId);
        if (
          analysisBase.status === "running" &&
          equalJson(analysisBase.inputHashes, inputHashes) &&
          equalJson(analysisBase.checkpoint, checkpoint)
        ) {
          return document;
        }
        const retriesCurrentInput = equalJson(
          analysisBase.inputHashes,
          inputHashes,
        );
        if (
          ![
            "ready",
            "succeeded",
            "failed",
            "stale",
            "cancelled",
            "waiting_for_user",
          ].includes(analysisBase.status) ||
          (retriesCurrentInput &&
            analysisBase.attempts >= analysisBase.maxAttempts)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const startedAt = this.now();
        const desiredAnalysis: DagStateNode = {
          ...withoutDerivedExecutionState(analysisBase),
          status: "running",
          inputHashes: { ...inputHashes },
          cacheKey: hashCanonical(inputHashes),
          outputs: [],
          attempts: retriesCurrentInput ? analysisBase.attempts + 1 : 1,
          startedAt,
          checkpoint: structuredClone(checkpoint),
        };
        const roughMixBase =
          document.nodes.find(({ id }) => id === roughMixId) ??
          bgmRoughMixNode(projectId, sourceId, episodeId);
        const desiredRoughMix = resetReconciledNode(roughMixBase, "pending");
        const desiredById = new Map<string, DagStateNode>([
          [analysisId, desiredAnalysis],
          [roughMixId, desiredRoughMix],
        ]);
        const affectedNodeIds = new Set<string>();
        for (const nodeId of desiredById.keys()) {
          for (const affected of transitiveDependants(document.nodes, nodeId)) {
            if (!desiredById.has(affected)) {
              affectedNodeIds.add(affected);
            }
          }
        }
        const found = new Set<string>();
        const nodes = document.nodes.map((node): DagStateNode => {
          const desired = desiredById.get(node.id);
          if (desired !== undefined) {
            found.add(node.id);
            return desired;
          }
          return affectedNodeIds.has(node.id)
            ? staleReconciledNode(node)
            : node;
        });
        for (const [nodeId, desired] of desiredById) {
          if (!found.has(nodeId)) {
            nodes.push(desired);
          }
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: startedAt,
          nodes,
          pendingInteractions: document.pendingInteractions.filter(
            ({ nodeId }) =>
              !desiredById.has(nodeId) && !affectedNodeIds.has(nodeId),
          ),
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeBgmAnalysisFailed(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagBgmAnalysisInputHashes,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertBgmAnalysisInputHashes(inputHashes);
    assertBgmExecutionProblem(problem, "rhythm.problem.analysisFailed.body");
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = document.nodes.find(
          ({ id }) => id === bgmAnalysisNodeId(episodeId),
        );
        if (
          analysis?.status === "failed" &&
          equalJson(analysis.inputHashes, inputHashes) &&
          equalJson(analysis.problem, problem)
        ) {
          return document;
        }
        if (
          analysis === undefined ||
          analysis.status !== "running" ||
          analysis.startedAt === undefined ||
          !equalJson(analysis.inputHashes, inputHashes)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = terminalTimestamp(this.now(), analysis.startedAt);
        const nodes = document.nodes.map((node): DagStateNode =>
          node.id === analysis.id
            ? {
                ...node,
                status: "failed",
                outputs: [],
                finishedAt,
                problem: { ...problem },
              }
            : node,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeBgmRoughMixRunning(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagBgmRoughMixInputHashes,
    checkpoint: DagBgmRoughMixCheckpoint,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertBgmRoughMixInputHashes(inputHashes);
    assertBgmRoughMixCheckpoint(checkpoint);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = document.nodes.find(
          ({ id }) => id === bgmAnalysisNodeId(episodeId),
        );
        const roughMixId = bgmRoughMixNodeId(episodeId);
        const roughMix =
          document.nodes.find(({ id }) => id === roughMixId) ??
          bgmRoughMixNode(projectId, sourceId, episodeId);
        if (
          analysis === undefined ||
          analysis.status !== "succeeded" ||
          analysis.inputHashes.timeline_sha256 !==
            inputHashes.timeline_sha256 ||
          analysis.inputHashes.narration_master_sha256 !==
            inputHashes.narration_master_sha256 ||
          !analysis.outputs.some(
            ({ name, sha256 }) =>
              name === "beat_map" && sha256 === inputHashes.beat_map_sha256,
          ) ||
          !equalJson(roughMix.inputHashes, inputHashes)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (
          roughMix.status === "running" &&
          equalJson(roughMix.inputHashes, inputHashes) &&
          equalJson(roughMix.checkpoint, checkpoint)
        ) {
          return document;
        }
        const retriesCurrentInput = equalJson(
          roughMix.inputHashes,
          inputHashes,
        ) && roughMix.version === BGM_ROUGH_MIX_NODE_VERSION;
        if (
          !["ready", "succeeded", "failed", "stale", "cancelled"].includes(
            roughMix.status,
          ) ||
          (retriesCurrentInput && roughMix.attempts >= roughMix.maxAttempts)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const startedAt = this.now();
        const desired: DagStateNode = {
          ...withoutDerivedExecutionState(roughMix),
          version: BGM_ROUGH_MIX_NODE_VERSION,
          status: "running",
          inputHashes: { ...inputHashes },
          cacheKey: hashCanonical({
            version: BGM_ROUGH_MIX_NODE_VERSION,
            inputHashes,
          }),
          outputs: [],
          attempts: retriesCurrentInput ? roughMix.attempts + 1 : 1,
          startedAt,
          checkpoint: structuredClone(checkpoint),
        };
        const affectedNodeIds = transitiveDependants(
          document.nodes,
          roughMixId,
        );
        affectedNodeIds.delete(roughMixId);
        let found = false;
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id === roughMixId) {
            found = true;
            return desired;
          }
          return affectedNodeIds.has(node.id)
            ? staleReconciledNode(node)
            : node;
        });
        if (!found) {
          nodes.push(desired);
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: startedAt,
          nodes,
          pendingInteractions: document.pendingInteractions.filter(
            ({ nodeId }) =>
              nodeId !== roughMixId && !affectedNodeIds.has(nodeId),
          ),
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeBgmRoughMixFailed(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagBgmRoughMixInputHashes,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertBgmRoughMixInputHashes(inputHashes);
    assertBgmExecutionProblem(
      problem,
      problem.code === "bgm.resource_limit"
        ? "rhythm.problem.resourceLimit.body"
        : "rhythm.problem.roughMixFailed.body",
    );
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const roughMix = document.nodes.find(
          ({ id }) => id === bgmRoughMixNodeId(episodeId),
        );
        if (
          roughMix?.status === "failed" &&
          equalJson(roughMix.inputHashes, inputHashes) &&
          equalJson(roughMix.problem, problem)
        ) {
          return document;
        }
        if (
          roughMix === undefined ||
          roughMix.status !== "running" ||
          roughMix.startedAt === undefined ||
          !equalJson(roughMix.inputHashes, inputHashes)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = terminalTimestamp(this.now(), roughMix.startedAt);
        const nodes = document.nodes.map((node): DagStateNode =>
          node.id === roughMix.id
            ? {
                ...node,
                status: "failed",
                outputs: [],
                finishedAt,
                problem: { ...problem },
              }
            : node,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeStoryboardRunning(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagStoryboardInputHashes,
    checkpoint: DagStoryboardCheckpoint,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertStoryboardInputHashes(inputHashes);
    assertStoryboardCheckpoint(checkpoint);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        assertStoryboardUpstreamAuthority(
          document,
          sourceId,
          episodeId,
          inputHashes,
          checkpoint.roughMixSha256,
        );
        const storyboardId = storyboardGenerationNodeId(episodeId);
        const reviewId = storyboardReviewNodeId(episodeId);
        const promptId = promptCompilationNodeId(episodeId);
        const storyboard =
          document.nodes.find(({ id }) => id === storyboardId) ??
          storyboardGenerationNode(projectId, sourceId, episodeId);
        if (
          storyboard.status === "running" &&
          equalJson(storyboard.inputHashes, inputHashes) &&
          equalJson(storyboard.checkpoint, checkpoint)
        ) {
          return document;
        }
        const retriesCurrentInput = equalJson(
          storyboard.inputHashes,
          inputHashes,
        );
        if (
          ![
            "ready",
            "succeeded",
            "failed",
            "stale",
            "cancelled",
            "waiting_for_user",
          ].includes(storyboard.status) ||
          (retriesCurrentInput && storyboard.attempts >= 10_000)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const startedAt = this.now();
        const attempts = retriesCurrentInput ? storyboard.attempts + 1 : 1;
        const desiredStoryboard: DagStateNode = {
          ...withoutDerivedExecutionState(storyboard),
          status: "running",
          inputHashes: { ...inputHashes },
          cacheKey: hashCanonical(inputHashes),
          outputs: [],
          attempts,
          maxAttempts: 10_000,
          startedAt,
          checkpoint: structuredClone(checkpoint),
        };
        const desiredReview = resetReconciledNode(
          document.nodes.find(({ id }) => id === reviewId) ??
            storyboardReviewNode(projectId, sourceId, episodeId),
          "pending",
        );
        const desiredPrompt = resetReconciledNode(
          document.nodes.find(({ id }) => id === promptId) ??
            promptCompilationNode(projectId, sourceId, episodeId),
          "pending",
        );
        const desiredById = new Map<string, DagStateNode>([
          [storyboardId, desiredStoryboard],
          [reviewId, desiredReview],
          [promptId, desiredPrompt],
        ]);
        const nodes = replaceAndStaleTransitiveNodes(
          document.nodes,
          desiredById,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: startedAt,
          nodes,
          pendingInteractions: document.pendingInteractions.filter(
            ({ nodeId }) => !desiredById.has(nodeId),
          ),
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeStoryboardSucceeded(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagStoryboardInputHashes,
    output: DagArtifactOutput,
    approvalStatus: "unapproved" | "approved",
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertStoryboardInputHashes(inputHashes);
    assertArtifactOutput(output);
    if (
      output.name !== "storyboard_shots" ||
      !["unapproved", "approved"].includes(approvalStatus)
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const storyboardId = storyboardGenerationNodeId(episodeId);
        const reviewId = storyboardReviewNodeId(episodeId);
        const promptId = promptCompilationNodeId(episodeId);
        const storyboard = document.nodes.find(({ id }) => id === storyboardId);
        if (
          storyboard === undefined ||
          !["running", "succeeded"].includes(storyboard.status) ||
          !equalJson(storyboard.inputHashes, inputHashes) ||
          storyboard.startedAt === undefined
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = terminalTimestamp(this.now(), storyboard.startedAt);
        const desiredStoryboard: DagStateNode = {
          ...withoutDerivedExecutionState(storyboard),
          status: "succeeded",
          inputHashes: { ...inputHashes },
          cacheKey: storyboard.cacheKey ?? hashCanonical(inputHashes),
          outputs: [{ ...output }],
          attempts: Math.max(1, storyboard.attempts),
          startedAt: storyboard.startedAt,
          finishedAt: storyboard.finishedAt ?? finishedAt,
        };
        const reviewBase =
          document.nodes.find(({ id }) => id === reviewId) ??
          storyboardReviewNode(projectId, sourceId, episodeId);
        const reviewInputHashes = { storyboard_sha256: output.sha256 };
        const desiredReview: DagStateNode =
          approvalStatus === "approved"
            ? reconcileSucceededNode(
                reviewBase,
                reviewInputHashes,
                [
                  {
                    name: "approved_storyboard",
                    artifactId: output.artifactId,
                    sha256: output.sha256,
                  },
                ],
                finishedAt,
                false,
              )
            : {
                ...withoutDerivedExecutionState(reviewBase),
                status: "waiting_for_user",
                inputHashes: reviewInputHashes,
                cacheKey: hashCanonical(reviewInputHashes),
                outputs: [],
                attempts: Math.max(1, reviewBase.attempts),
                startedAt: reviewBase.startedAt ?? finishedAt,
              };
        const promptBase =
          document.nodes.find(({ id }) => id === promptId) ??
          promptCompilationNode(projectId, sourceId, episodeId);
        const desiredPrompt = resetReconciledNode(
          promptBase,
          approvalStatus === "approved" ? "ready" : "pending",
        );
        const desiredById = new Map<string, DagStateNode>([
          [storyboardId, desiredStoryboard],
          [reviewId, desiredReview],
          [promptId, desiredPrompt],
        ]);
        const nodes = replaceAndStaleTransitiveNodes(
          document.nodes,
          desiredById,
        );
        const pendingInteractions = document.pendingInteractions.filter(
          ({ nodeId }) => nodeId !== reviewId && nodeId !== promptId,
        );
        if (approvalStatus === "unapproved") {
          pendingInteractions.push(
            storyboardApprovalInteraction(reviewId, finishedAt),
          );
        }
        if (
          equalJson(nodes, document.nodes) &&
          equalJson(pendingInteractions, document.pendingInteractions)
        ) {
          return document;
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
          pendingInteractions,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeStoryboardFailed(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagStoryboardInputHashes,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertStoryboardInputHashes(inputHashes);
    assertStoryboardProblem(problem, "storyboard.failed");
    return this.markEpisodeAgentNodeFailed(
      packagePath,
      projectId,
      sourceId,
      episodeId,
      storyboardGenerationNodeId(episodeId),
      inputHashes,
      problem,
    );
  }

  async markEpisodePromptCompilationRunning(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagPromptCompilationInputHashes,
    checkpoint: DagPromptCompilationCheckpoint,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertPromptCompilationInputHashes(inputHashes);
    assertPromptCompilationCheckpoint(checkpoint);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const characters = characterDesignNode(document, sourceId);
        const review = document.nodes.find(
          ({ id }) => id === storyboardReviewNodeId(episodeId),
        );
        if (
          characters.status !== "succeeded" ||
          !characters.outputs.some(
            ({ name, sha256 }) =>
              name === "character_designs" &&
              sha256 === inputHashes.character_designs_sha256,
          ) ||
          review?.status !== "succeeded" ||
          !review.outputs.some(
            ({ name, sha256 }) =>
              name === "approved_storyboard" &&
              sha256 === inputHashes.storyboard_sha256,
          )
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const promptId = promptCompilationNodeId(episodeId);
        const prompt =
          document.nodes.find(({ id }) => id === promptId) ??
          promptCompilationNode(projectId, sourceId, episodeId);
        if (
          prompt.status === "running" &&
          equalJson(prompt.inputHashes, inputHashes) &&
          equalJson(prompt.checkpoint, checkpoint)
        ) {
          return document;
        }
        const retriesCurrentInput = equalJson(prompt.inputHashes, inputHashes);
        if (
          ![
            "pending",
            "ready",
            "succeeded",
            "failed",
            "stale",
            "cancelled",
          ].includes(prompt.status) ||
          (retriesCurrentInput && prompt.attempts >= prompt.maxAttempts)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const startedAt = this.now();
        const desired: DagStateNode = {
          ...withoutDerivedExecutionState(prompt),
          status: "running",
          inputHashes: { ...inputHashes },
          cacheKey: hashCanonical(inputHashes),
          outputs: [],
          attempts: retriesCurrentInput ? prompt.attempts + 1 : 1,
          startedAt,
          checkpoint: structuredClone(checkpoint),
        };
        const desiredById = new Map([[promptId, desired]]);
        const nodes = replaceAndStaleTransitiveNodes(
          document.nodes,
          desiredById,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: startedAt,
          nodes,
          pendingInteractions: document.pendingInteractions.filter(
            ({ nodeId }) => nodeId !== promptId,
          ),
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodePromptCompilationSucceeded(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagPromptCompilationInputHashes,
    output: DagArtifactOutput,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertPromptCompilationInputHashes(inputHashes);
    assertArtifactOutput(output);
    if (output.name !== "prompt_manifest") {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const promptId = promptCompilationNodeId(episodeId);
        const prompt = document.nodes.find(({ id }) => id === promptId);
        if (
          prompt === undefined ||
          !["running", "succeeded"].includes(prompt.status) ||
          !equalJson(prompt.inputHashes, inputHashes) ||
          prompt.startedAt === undefined ||
          (prompt.status === "succeeded" &&
            !equalJson(prompt.outputs, [output]))
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (prompt.status === "succeeded") {
          return document;
        }
        const promptStartedAt = prompt.startedAt;
        const finishedAt = terminalTimestamp(this.now(), promptStartedAt);
        const nodes = document.nodes.map((node): DagStateNode =>
          node.id === promptId
            ? {
                ...withoutDerivedExecutionState(node),
                status: "succeeded",
                inputHashes: { ...inputHashes },
                cacheKey: prompt.cacheKey ?? hashCanonical(inputHashes),
                outputs: [{ ...output }],
                attempts: Math.max(1, prompt.attempts),
                startedAt: promptStartedAt,
                finishedAt,
              }
            : node,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodePromptCompilationFailed(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagPromptCompilationInputHashes,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertPromptCompilationInputHashes(inputHashes);
    assertStoryboardProblem(problem, "prompts.failed");
    return this.markEpisodeAgentNodeFailed(
      packagePath,
      projectId,
      sourceId,
      episodeId,
      promptCompilationNodeId(episodeId),
      inputHashes,
      problem,
    );
  }

  async reconcileEpisodeImageGenerationNodes(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    promptManifestSha256: string,
    shots: readonly DagImageGenerationReconciliationShot[],
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertSha256(promptManifestSha256);
    if (
      shots.length < 1 ||
      shots.length > 4_096 ||
      new Set(shots.map(({ shotId }) => shotId)).size !== shots.length
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    for (const shot of shots) {
      assertShotId(shot.shotId);
      assertImageGenerationInputHashes(shot.inputHashes);
      assertCandidateImageOutputs(shot.outputs, true);
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        assertPromptManifestAuthority(
          document,
          sourceId,
          episodeId,
          promptManifestSha256,
        );
        const finishedAt = this.now();
        const desiredById = new Map<string, DagStateNode>();
        for (const shot of shots) {
          const nodeId = imageGenerationNodeId(episodeId, shot.shotId);
          const existing =
            document.nodes.find(({ id }) => id === nodeId) ??
            imageGenerationNode(projectId, sourceId, episodeId, shot.shotId);
          let desired: DagStateNode;
          if (shot.outputs.length > 0) {
            desired = reconcileSucceededNode(
              existing,
              shot.inputHashes,
              shot.outputs,
              finishedAt,
              false,
            );
          } else if (
            equalJson(existing.inputHashes, shot.inputHashes) &&
            ["ready", "running", "waiting_for_user", "failed"].includes(
              existing.status,
            )
          ) {
            desired = existing;
          } else {
            const sameInput = equalJson(existing.inputHashes, shot.inputHashes);
            desired = {
              ...withoutDerivedExecutionState(existing),
              status: "ready",
              inputHashes: { ...shot.inputHashes },
              outputs: [],
              attempts: sameInput ? existing.attempts : 0,
            };
          }
          desiredById.set(nodeId, desired);
        }
        const currentShotNodeIds = new Set(desiredById.keys());
        let nodes = replaceAndStaleTransitiveNodes(document.nodes, desiredById);
        const removedById = new Map<string, DagStateNode>();
        for (const node of nodes) {
          if (
            node.type === "images.generate" &&
            node.scope.episodeId === episodeId &&
            !currentShotNodeIds.has(node.id)
          ) {
            removedById.set(node.id, staleReconciledNode(node));
          }
        }
        if (removedById.size > 0) {
          nodes = replaceAndStaleTransitiveNodes(nodes, removedById);
        }
        const activeNodeIds = new Set(
          nodes
            .filter(
              ({ type, scope }) =>
                type === "images.generate" && scope.episodeId === episodeId,
            )
            .map(({ id }) => id),
        );
        const pendingInteractions = document.pendingInteractions.filter(
          ({ nodeId }) =>
            !activeNodeIds.has(nodeId) ||
            nodes.some(
              (node) =>
                node.id === nodeId && node.status === "waiting_for_user",
            ),
        );
        if (
          equalJson(nodes, document.nodes) &&
          equalJson(pendingInteractions, document.pendingInteractions)
        ) {
          return document;
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
          pendingInteractions,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async reconcileEpisodeImageSelectionNodes(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    shots: readonly DagImageSelectionReconciliationShot[],
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    if (
      shots.length < 1 ||
      shots.length > 4_096 ||
      new Set(shots.map(({ shotId }) => shotId)).size !== shots.length
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    for (const shot of shots) {
      assertShotId(shot.shotId);
      assertImageSelectionInputHashes(shot.inputHashes);
      if (shot.output !== null) {
        assertImageSelectionOutput(shot.output);
      }
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const finishedAt = this.now();
        const nodeIndex = indexDagNodes(document.nodes);
        this.options.onOperation?.("dag.node_indexed", document.nodes.length);
        this.options.onOperation?.(
          "dag.dependency_indexed",
          nodeIndex.dependencyCount,
        );
        this.options.onOperation?.(
          "dag.image_selection_lookup",
          shots.length * 2,
        );
        const desiredById = new Map<string, DagStateNode>();
        for (const shot of shots) {
          const generation = imageGenerationNodeFor(
            document,
            sourceId,
            episodeId,
            shot.shotId,
            nodeIndex.nodeById,
          );
          if (
            generation.inputHashes.generation_input_sha256 !==
            shot.inputHashes.generation_input_sha256
          ) {
            throw new DagStateStoreProblem("dag_state.conflict");
          }
          const nodeId = imageSelectionNodeId(episodeId, shot.shotId);
          const existing =
            nodeIndex.nodeById.get(nodeId) ??
            imageSelectionNode(projectId, sourceId, episodeId, shot.shotId);
          let desired: DagStateNode;
          if (shot.output === null) {
            desired = resetReconciledNode(existing, "pending");
          } else {
            if (
              generation.status !== "succeeded" ||
              !generation.outputs.some(
                ({ artifactId, sha256 }) =>
                  artifactId === shot.output!.artifactId &&
                  sha256 === shot.output!.sha256,
              )
            ) {
              throw new DagStateStoreProblem("dag_state.conflict");
            }
            desired = reconcileSucceededNode(
              existing,
              shot.inputHashes,
              [shot.output],
              finishedAt,
              true,
            );
          }
          desiredById.set(nodeId, desired);
        }
        const currentShotNodeIds = new Set(desiredById.keys());
        let nodes = replaceAndStaleTransitiveNodes(
          document.nodes,
          desiredById,
          nodeIndex,
        );
        const removedById = new Map<string, DagStateNode>();
        for (const node of nodes) {
          if (
            node.type === "images.select_default" &&
            node.scope.episodeId === episodeId &&
            !currentShotNodeIds.has(node.id)
          ) {
            removedById.set(node.id, staleReconciledNode(node));
          }
        }
        if (removedById.size > 0) {
          nodes = replaceAndStaleTransitiveNodes(nodes, removedById);
        }
        if (equalJson(nodes, document.nodes)) {
          return document;
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        this.options.onOperation?.("dag.write", 1);
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async reconcileEpisodeFinalTimelineNode(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagFinalTimelineInputHashes,
    output: DagArtifactOutput | null,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertFinalTimelineInputHashes(inputHashes);
    if (output !== null) {
      assertFinalTimelineOutput(output);
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const selections = document.nodes
          .filter(
            ({ type, scope }) =>
              type === "images.select_default" &&
              scope.sourceId === sourceId &&
              scope.episodeId === episodeId,
          )
          .sort((left, right) => compareCodeUnits(left.id, right.id));
        if (selections.length < 1 || selections.length > 4_096) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const dependencies = selections.map(({ id }) => id);
        const selectionsSucceeded = selections.every(
          ({ status }) => status === "succeeded",
        );
        if (output !== null && !selectionsSucceeded) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }

        const finishedAt = this.now();
        const finalTimelineId = finalTimelineNodeId(episodeId);
        const currentFinalTimeline =
          document.nodes.find(({ id }) => id === finalTimelineId) ??
          finalTimelineNode(projectId, sourceId, episodeId, dependencies);
        const finalTimelineBase = {
          ...currentFinalTimeline,
          dependencies,
        };
        const desiredFinalTimeline =
          output === null
            ? {
                ...withoutDerivedExecutionState(finalTimelineBase),
                status: selectionsSucceeded
                  ? ("ready" as const)
                  : ("pending" as const),
                inputHashes: { ...inputHashes },
                outputs: [],
                attempts: equalJson(
                  currentFinalTimeline.inputHashes,
                  inputHashes,
                )
                  ? currentFinalTimeline.attempts
                  : 0,
              }
            : reconcileSucceededNode(
                finalTimelineBase,
                inputHashes,
                [output],
                finishedAt,
                false,
              );

        const renderId = videoRenderNodeId(episodeId);
        const currentRender =
          document.nodes.find(({ id }) => id === renderId) ??
          videoRenderNode(projectId, sourceId, episodeId);
        let desiredRender: DagStateNode;
        if (desiredFinalTimeline.status !== "succeeded") {
          desiredRender = resetReconciledNode(currentRender, "pending");
        } else if (
          currentRender.status !== "pending" &&
          currentRender.inputHashes.final_timeline_sha256 ===
            desiredFinalTimeline.outputs[0]!.sha256
        ) {
          desiredRender = currentRender;
        } else {
          desiredRender = resetReconciledNode(currentRender, "ready");
        }

        const nodes = replaceAndStaleTransitiveNodes(
          document.nodes,
          new Map([
            [finalTimelineId, desiredFinalTimeline],
            [renderId, desiredRender],
          ]),
        );
        if (equalJson(nodes, document.nodes)) {
          return document;
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async reconcileEpisodeVideoRenderNode(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagVideoRenderInputHashes,
    outputs: readonly DagArtifactOutput[],
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertVideoRenderInputHashes(inputHashes);
    if (outputs.length > 0) {
      if (outputs.some(({ name }) => name === "final_mp4")) {
        assertFinalVideoOutputs(outputs);
      } else {
        assertVideoPreviewOutputs(outputs);
      }
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        assertFinalTimelineAuthority(
          document,
          sourceId,
          episodeId,
          inputHashes.final_timeline_sha256,
        );
        const node = videoRenderNodeFor(document, sourceId, episodeId);
        const sameInput = equalJson(node.inputHashes, inputHashes);
        let desired: DagStateNode;
        if (outputs.some(({ name }) => name === "final_mp4")) {
          desired = reconcileSucceededNode(
            sameInput ? node : { ...node, attempts: 0 },
            inputHashes,
            outputs,
            this.now(),
            true,
          );
        } else if (outputs.length > 0) {
          desired = {
            ...withoutDerivedExecutionState(node),
            status: "ready",
            inputHashes: { ...inputHashes },
            outputs: outputs.map((output) => ({ ...output })),
            attempts: sameInput ? Math.max(1, node.attempts) : 1,
          };
        } else if (
          sameInput &&
          ["ready", "running", "failed", "cancelled"].includes(node.status)
        ) {
          desired = node;
        } else {
          desired = {
            ...withoutDerivedExecutionState(node),
            status: "ready",
            inputHashes: { ...inputHashes },
            outputs: [],
            attempts: sameInput ? node.attempts : 0,
          };
        }
        const nodes = replaceAndStaleTransitiveNodes(
          document.nodes,
          new Map([[node.id, desired]]),
        );
        if (equalJson(nodes, document.nodes)) {
          return document;
        }
        const updatedAt = this.now();
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeVideoRenderRunning(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagVideoRenderInputHashes,
    checkpoint: DagVideoRenderCheckpoint,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertVideoRenderInputHashes(inputHashes);
    assertVideoRenderCheckpoint(checkpoint);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        assertFinalTimelineAuthority(
          document,
          sourceId,
          episodeId,
          inputHashes.final_timeline_sha256,
        );
        const node = videoRenderNodeFor(document, sourceId, episodeId);
        if (
          node.status === "running" &&
          equalJson(node.inputHashes, inputHashes) &&
          equalJson(node.checkpoint, checkpoint)
        ) {
          return document;
        }
        const retriesCurrentInput = equalJson(node.inputHashes, inputHashes);
        let retriesCurrentTarget = false;
        if (retriesCurrentInput && node.checkpoint !== undefined) {
          assertVideoRenderCheckpoint(node.checkpoint);
          retriesCurrentTarget = node.checkpoint.target === checkpoint.target;
        } else if (
          retriesCurrentInput &&
          node.status === "ready" &&
          node.outputs.length > 0 &&
          checkpoint.target === "preview"
        ) {
          assertVideoPreviewOutputs(node.outputs);
          retriesCurrentTarget = true;
        }
        if (
          !["ready", "failed", "stale", "cancelled"].includes(node.status) ||
          (retriesCurrentTarget && node.attempts >= node.maxAttempts)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const startedAt = this.now();
        let committedOutputs: DagArtifactOutput[] = [];
        if (
          retriesCurrentInput &&
          checkpoint.target === "final" &&
          node.outputs.length > 0
        ) {
          assertVideoPreviewOutputs(node.outputs);
          committedOutputs = node.outputs.map((output) => ({ ...output }));
        }
        const desired: DagStateNode = {
          ...withoutDerivedExecutionState(node),
          status: "running",
          inputHashes: { ...inputHashes },
          cacheKey: hashCanonical(inputHashes),
          outputs: committedOutputs,
          attempts: retriesCurrentTarget ? node.attempts + 1 : 1,
          startedAt,
          checkpoint: structuredClone(checkpoint),
        };
        const nodes = replaceAndStaleTransitiveNodes(
          document.nodes,
          new Map([[node.id, desired]]),
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: startedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async updateEpisodeVideoRenderCheckpoint(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagVideoRenderInputHashes,
    checkpoint: DagVideoRenderCheckpoint,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertVideoRenderInputHashes(inputHashes);
    assertVideoRenderCheckpoint(checkpoint);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const node = videoRenderNodeFor(document, sourceId, episodeId);
        if (
          node.status !== "running" ||
          !equalJson(node.inputHashes, inputHashes) ||
          node.checkpoint === undefined
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        assertVideoRenderCheckpoint(node.checkpoint);
        if (
          node.checkpoint.baselineProjectRevision !==
            checkpoint.baselineProjectRevision ||
          node.checkpoint.target !== checkpoint.target ||
          !videoRenderCheckpointProgresses(node.checkpoint, checkpoint)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (equalJson(node.checkpoint, checkpoint)) {
          return document;
        }
        const updatedAt = this.now();
        const nodes = document.nodes.map((candidate): DagStateNode =>
          candidate.id === node.id
            ? { ...candidate, checkpoint: structuredClone(checkpoint) }
            : candidate,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeVideoPreviewReady(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagVideoRenderInputHashes,
    outputs: readonly DagArtifactOutput[],
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertVideoRenderInputHashes(inputHashes);
    assertVideoPreviewOutputs(outputs);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        assertFinalTimelineAuthority(
          document,
          sourceId,
          episodeId,
          inputHashes.final_timeline_sha256,
        );
        const node = videoRenderNodeFor(document, sourceId, episodeId);
        if (
          node.status === "ready" &&
          equalJson(node.inputHashes, inputHashes) &&
          equalJson(node.outputs, outputs)
        ) {
          return document;
        }
        if (
          node.status !== "running" ||
          node.startedAt === undefined ||
          !equalJson(node.inputHashes, inputHashes) ||
          node.checkpoint === undefined
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        assertVideoRenderCheckpoint(node.checkpoint);
        if (node.checkpoint.target !== "preview") {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const desired: DagStateNode = {
          ...withoutDerivedExecutionState(node),
          status: "ready",
          inputHashes: { ...inputHashes },
          outputs: outputs.map((output) => ({ ...output })),
          attempts: node.attempts,
        };
        const nodes = replaceAndStaleTransitiveNodes(
          document.nodes,
          new Map([[node.id, desired]]),
        );
        const updatedAt = this.now();
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeVideoRenderSucceeded(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagVideoRenderInputHashes,
    outputs: readonly DagArtifactOutput[],
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertVideoRenderInputHashes(inputHashes);
    assertFinalVideoOutputs(outputs);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        assertFinalTimelineAuthority(
          document,
          sourceId,
          episodeId,
          inputHashes.final_timeline_sha256,
        );
        const node = videoRenderNodeFor(document, sourceId, episodeId);
        const existingDelivery = document.nodes.find(
          ({ id }) => id === deliveryPackageNodeId(episodeId),
        );
        const renderAlreadySucceeded =
          node.status === "succeeded" &&
          equalJson(node.inputHashes, inputHashes) &&
          equalJson(node.outputs, outputs);
        if (renderAlreadySucceeded && existingDelivery !== undefined) {
          return document;
        }
        if (
          !renderAlreadySucceeded &&
          (node.status !== "running" ||
            node.startedAt === undefined ||
            !equalJson(node.inputHashes, inputHashes) ||
            node.checkpoint === undefined)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (!renderAlreadySucceeded) {
          assertVideoRenderCheckpoint(node.checkpoint);
          if (node.checkpoint.target !== "final") {
            throw new DagStateStoreProblem("dag_state.conflict");
          }
        }
        const finishedAt = renderAlreadySucceeded
          ? node.finishedAt!
          : terminalTimestamp(this.now(), node.startedAt!);
        const desired: DagStateNode = renderAlreadySucceeded
          ? node
          : {
              ...withoutDerivedExecutionState(node),
              status: "succeeded",
              inputHashes: { ...inputHashes },
              cacheKey: hashCanonical({ inputHashes, outputs }),
              outputs: outputs.map((output) => ({ ...output })),
              attempts: node.attempts,
              startedAt: node.startedAt!,
              finishedAt,
            };
        const desiredDelivery =
          existingDelivery === undefined
            ? deliveryPackageNode(projectId, sourceId, episodeId, "ready")
            : renderAlreadySucceeded
              ? existingDelivery
              : resetReconciledNode(existingDelivery, "ready");
        const nodes = replaceAndStaleTransitiveNodes(
          document.nodes,
          new Map([
            [node.id, desired],
            [desiredDelivery.id, desiredDelivery],
          ]),
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeDeliverySucceeded(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagDeliveryInputHashes,
    outputs: readonly DagArtifactOutput[],
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertDeliveryInputHashes(inputHashes);
    assertDeliveryOutputs(outputs);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const render = videoRenderNodeFor(document, sourceId, episodeId);
        if (
          render.status !== "succeeded" ||
          !render.outputs.some(
            ({ name, sha256 }) =>
              name === "final_mp4" && sha256 === inputHashes.final_video_sha256,
          ) ||
          !render.outputs.some(
            ({ name, sha256 }) =>
              name === "render_manifest" &&
              sha256 === inputHashes.render_manifest_sha256,
          )
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const node =
          document.nodes.find(
            ({ id }) => id === deliveryPackageNodeId(episodeId),
          ) ?? deliveryPackageNode(projectId, sourceId, episodeId, "ready");
        if (
          node.status === "succeeded" &&
          equalJson(node.inputHashes, inputHashes) &&
          equalJson(node.outputs, outputs)
        ) {
          return document;
        }
        if (!["ready", "stale", "failed", "succeeded"].includes(node.status)) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = this.now();
        const sameInput = equalJson(node.inputHashes, inputHashes);
        const desired: DagStateNode = {
          ...withoutDerivedExecutionState(node),
          status: "succeeded",
          inputHashes: { ...inputHashes },
          cacheKey: hashCanonical({ inputHashes, outputs }),
          outputs: outputs.map((output) => ({ ...output })),
          attempts: sameInput
            ? Math.min(node.maxAttempts, node.attempts + 1)
            : 1,
          startedAt: finishedAt,
          finishedAt,
        };
        const nodes = replaceAndStaleTransitiveNodes(
          document.nodes,
          new Map([[node.id, desired]]),
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeDeliveryFailed(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagDeliveryInputHashes,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertDeliveryInputHashes(inputHashes);
    assertDeliveryProblem(problem);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const render = videoRenderNodeFor(document, sourceId, episodeId);
        if (
          render.status !== "succeeded" ||
          !render.outputs.some(
            ({ name, sha256 }) =>
              name === "final_mp4" && sha256 === inputHashes.final_video_sha256,
          ) ||
          !render.outputs.some(
            ({ name, sha256 }) =>
              name === "render_manifest" &&
              sha256 === inputHashes.render_manifest_sha256,
          )
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const node =
          document.nodes.find(
            ({ id }) => id === deliveryPackageNodeId(episodeId),
          ) ?? deliveryPackageNode(projectId, sourceId, episodeId, "ready");
        if (
          node.status === "failed" &&
          equalJson(node.inputHashes, inputHashes) &&
          equalJson(node.problem, problem)
        ) {
          return document;
        }
        if (!["ready", "stale", "failed", "succeeded"].includes(node.status)) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const failedAt = this.now();
        const sameInput = equalJson(node.inputHashes, inputHashes);
        const desired: DagStateNode = {
          ...withoutDerivedExecutionState(node),
          status: "failed",
          inputHashes: { ...inputHashes },
          outputs: [],
          attempts: sameInput
            ? Math.min(node.maxAttempts, node.attempts + 1)
            : 1,
          startedAt: failedAt,
          finishedAt: failedAt,
          problem: { ...problem },
        };
        const nodes = replaceAndStaleTransitiveNodes(
          document.nodes,
          new Map([[node.id, desired]]),
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: failedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeVideoRenderFailed(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagVideoRenderInputHashes,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertVideoRenderProblem(problem, "failed");
    return this.markEpisodeVideoRenderTerminalProblem(
      packagePath,
      projectId,
      sourceId,
      episodeId,
      inputHashes,
      "failed",
      problem,
    );
  }

  async markEpisodeVideoRenderCancelled(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagVideoRenderInputHashes,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertVideoRenderProblem(problem, "cancelled");
    return this.markEpisodeVideoRenderTerminalProblem(
      packagePath,
      projectId,
      sourceId,
      episodeId,
      inputHashes,
      "cancelled",
      problem,
    );
  }

  private async markEpisodeVideoRenderTerminalProblem(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagVideoRenderInputHashes,
    status: "failed" | "cancelled",
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertVideoRenderInputHashes(inputHashes);
    assertVideoRenderProblem(problem, status);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        assertFinalTimelineAuthority(
          document,
          sourceId,
          episodeId,
          inputHashes.final_timeline_sha256,
        );
        const node = videoRenderNodeFor(document, sourceId, episodeId);
        if (
          node.status === status &&
          equalJson(node.inputHashes, inputHashes) &&
          equalJson(node.problem, problem)
        ) {
          return document;
        }
        if (
          node.status !== "running" ||
          node.startedAt === undefined ||
          !equalJson(node.inputHashes, inputHashes) ||
          node.checkpoint === undefined
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        assertVideoRenderCheckpoint(node.checkpoint);
        const finishedAt = terminalTimestamp(this.now(), node.startedAt);
        const desired: DagStateNode = {
          ...node,
          status,
          finishedAt,
          problem: { ...problem },
        };
        const nodes = replaceAndStaleTransitiveNodes(
          document.nodes,
          new Map([[node.id, desired]]),
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeImageGenerationRunning(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
    checkpoint: DagImageGenerationCheckpoint,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertShotId(shotId);
    assertImageGenerationInputHashes(inputHashes);
    assertImageGenerationCheckpoint(checkpoint, shotId, inputHashes);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const node = imageGenerationNodeFor(
          document,
          sourceId,
          episodeId,
          shotId,
        );
        if (
          node.status === "running" &&
          equalJson(node.inputHashes, inputHashes) &&
          equalJson(node.checkpoint, checkpoint)
        ) {
          return document;
        }
        const retriesCurrentInput = equalJson(node.inputHashes, inputHashes);
        const resumesCurrentProviderWork =
          retriesCurrentInput &&
          checkpoint.browser !== undefined &&
          node.checkpoint !== undefined &&
          equalJson(node.checkpoint, checkpoint);
        if (!resumesCurrentProviderWork) {
          assertPromptManifestAuthority(
            document,
            sourceId,
            episodeId,
            checkpoint.promptManifestSha256,
          );
        }
        if (
          !["ready", "failed", "stale", "cancelled"].includes(node.status) ||
          (retriesCurrentInput &&
            !resumesCurrentProviderWork &&
            node.attempts >= node.maxAttempts)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const startedAt = this.now();
        const desired: DagStateNode = {
          ...withoutDerivedExecutionState(node),
          status: "running",
          inputHashes: { ...inputHashes },
          cacheKey: hashCanonical(inputHashes),
          outputs: [],
          attempts: retriesCurrentInput
            ? resumesCurrentProviderWork
              ? node.attempts
              : node.attempts + 1
            : 1,
          startedAt,
          checkpoint: structuredClone(checkpoint),
        };
        const nodes = document.nodes.map((candidate) =>
          candidate.id === node.id ? desired : candidate,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: startedAt,
          nodes,
          pendingInteractions: document.pendingInteractions.filter(
            ({ nodeId }) => nodeId !== node.id,
          ),
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async resetEpisodeImageGenerationForUser(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertShotId(shotId);
    assertImageGenerationInputHashes(inputHashes);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const node = imageGenerationNodeFor(
          document,
          sourceId,
          episodeId,
          shotId,
        );
        if (
          !equalJson(node.inputHashes, inputHashes) ||
          node.status === "running"
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const reset: DagStateNode = {
          ...withoutDerivedExecutionState(node),
          status: "ready",
          inputHashes: { ...inputHashes },
          outputs: [],
          attempts: 0,
        };
        const nodes = replaceAndStaleTransitiveNodes(
          document.nodes,
          new Map([[node.id, reset]]),
        );
        const updatedAt = this.now();
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt,
          nodes,
          pendingInteractions: document.pendingInteractions.filter(
            ({ nodeId }) => nodeId !== node.id,
          ),
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async checkpointEpisodeImageGenerationSubmission(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
    checkpoint: DagImageGenerationCheckpoint,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertShotId(shotId);
    assertImageGenerationInputHashes(inputHashes);
    assertImageGenerationCheckpoint(checkpoint, shotId, inputHashes);
    if (checkpoint.browser === undefined) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const node = imageGenerationNodeFor(
          document,
          sourceId,
          episodeId,
          shotId,
        );
        if (
          node.status !== "running" ||
          node.startedAt === undefined ||
          node.checkpoint === undefined ||
          !equalJson(node.inputHashes, inputHashes)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        assertImageGenerationCheckpoint(node.checkpoint, shotId, inputHashes);
        const { browser: previousBrowser, ...previousBase } = node.checkpoint;
        const { browser: nextBrowser, ...nextBase } = checkpoint;
        if (
          !equalJson(previousBase, nextBase) ||
          !validImageBrowserCheckpointTransition(previousBrowser, nextBrowser)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (equalJson(node.checkpoint, checkpoint)) {
          return document;
        }
        const updatedAt = this.now();
        const nodes = document.nodes.map((candidate): DagStateNode =>
          candidate.id === node.id
            ? { ...candidate, checkpoint: structuredClone(checkpoint) }
            : candidate,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeImageGenerationWaiting(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
    checkpoint: DagImageGenerationCheckpoint,
    reason: "login_required" | "verification_required" | "recovery_required",
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertShotId(shotId);
    assertImageGenerationInputHashes(inputHashes);
    assertImageGenerationCheckpoint(checkpoint, shotId, inputHashes);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const node = imageGenerationNodeFor(
          document,
          sourceId,
          episodeId,
          shotId,
        );
        if (
          node.status !== "running" ||
          node.startedAt === undefined ||
          !equalJson(node.inputHashes, inputHashes) ||
          node.checkpoint === undefined ||
          !equalJson(node.checkpoint, checkpoint)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const interaction = imageGenerationInteraction(
          node.id,
          reason,
          this.now(),
        );
        const desired: DagStateNode = {
          ...node,
          status: "waiting_for_user",
          checkpoint: structuredClone(checkpoint),
        };
        const nodes = document.nodes.map((candidate) =>
          candidate.id === node.id ? desired : candidate,
        );
        const pendingInteractions = document.pendingInteractions.filter(
          ({ nodeId }) => nodeId !== node.id,
        );
        pendingInteractions.push(interaction);
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: interaction.createdAt,
          nodes,
          pendingInteractions,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async resumeEpisodeImageGeneration(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertShotId(shotId);
    assertImageGenerationInputHashes(inputHashes);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const node = imageGenerationNodeFor(
          document,
          sourceId,
          episodeId,
          shotId,
        );
        if (
          node.status !== "waiting_for_user" ||
          node.startedAt === undefined ||
          node.checkpoint === undefined ||
          !equalJson(node.inputHashes, inputHashes)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const updatedAt = this.now();
        const nodes = document.nodes.map((candidate): DagStateNode =>
          candidate.id === node.id
            ? { ...candidate, status: "running" }
            : candidate,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt,
          nodes,
          pendingInteractions: document.pendingInteractions.filter(
            ({ nodeId }) => nodeId !== node.id,
          ),
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async refreshEpisodeImageGenerationWaiting(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
    reason: "login_required" | "verification_required" | "recovery_required",
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertShotId(shotId);
    assertImageGenerationInputHashes(inputHashes);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const node = imageGenerationNodeFor(
          document,
          sourceId,
          episodeId,
          shotId,
        );
        if (
          node.status !== "waiting_for_user" ||
          node.startedAt === undefined ||
          node.checkpoint === undefined ||
          !equalJson(node.inputHashes, inputHashes)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        assertImageGenerationCheckpoint(node.checkpoint, shotId, inputHashes);
        const interaction = imageGenerationInteraction(
          node.id,
          reason,
          this.now(),
        );
        const pendingInteractions = document.pendingInteractions.filter(
          ({ nodeId }) => nodeId !== node.id,
        );
        pendingInteractions.push(interaction);
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: interaction.createdAt,
          pendingInteractions,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeImageGenerationSucceeded(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
    outputs: readonly DagArtifactOutput[],
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertShotId(shotId);
    assertImageGenerationInputHashes(inputHashes);
    assertCandidateImageOutputs(outputs, false);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const node = imageGenerationNodeFor(
          document,
          sourceId,
          episodeId,
          shotId,
        );
        if (
          !["running", "succeeded"].includes(node.status) ||
          node.startedAt === undefined ||
          !equalJson(node.inputHashes, inputHashes) ||
          (node.status === "succeeded" && !equalJson(node.outputs, outputs))
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        if (node.status === "succeeded") {
          return document;
        }
        const finishedAt = terminalTimestamp(this.now(), node.startedAt);
        const desired: DagStateNode = {
          ...withoutDerivedExecutionState(node),
          status: "succeeded",
          inputHashes: { ...inputHashes },
          cacheKey: node.cacheKey ?? hashCanonical(inputHashes),
          outputs: outputs.map((output) => ({ ...output })),
          attempts: node.attempts,
          startedAt: node.startedAt,
          finishedAt,
        };
        const nodes = document.nodes.map((candidate) =>
          candidate.id === node.id ? desired : candidate,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
          pendingInteractions: document.pendingInteractions.filter(
            ({ nodeId }) => nodeId !== node.id,
          ),
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeImageGenerationRecoveredStale(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertShotId(shotId);
    assertImageGenerationInputHashes(inputHashes);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const node = imageGenerationNodeFor(
          document,
          sourceId,
          episodeId,
          shotId,
        );
        const checkpoint = node.checkpoint as
          | DagImageGenerationCheckpoint
          | undefined;
        if (
          node.status !== "running" ||
          node.startedAt === undefined ||
          !equalJson(node.inputHashes, inputHashes) ||
          checkpoint?.browser === undefined
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const desired: DagStateNode = {
          ...withoutDerivedExecutionState(node),
          status: "stale",
          inputHashes: { ...inputHashes },
          outputs: [],
          attempts: node.attempts,
        };
        const nodes = document.nodes.map((candidate) =>
          candidate.id === node.id ? desired : candidate,
        );
        const updatedAt = this.now();
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt,
          nodes,
          pendingInteractions: document.pendingInteractions.filter(
            ({ nodeId }) => nodeId !== node.id,
          ),
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeImageGenerationFailed(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertShotId(shotId);
    assertImageGenerationInputHashes(inputHashes);
    assertImageGenerationProblem(problem);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const node = imageGenerationNodeFor(
          document,
          sourceId,
          episodeId,
          shotId,
        );
        if (
          node.status !== "running" ||
          node.startedAt === undefined ||
          !equalJson(node.inputHashes, inputHashes)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const startedAt = node.startedAt;
        assertImageGenerationCheckpoint(node.checkpoint, shotId, inputHashes);
        const checkpoint =
          problem.code === "images.provider_busy" &&
          node.checkpoint.browser !== undefined
            ? (({ browser: _browser, ...base }) => base)(node.checkpoint)
            : structuredClone(node.checkpoint);
        const finishedAt = terminalTimestamp(this.now(), startedAt);
        const nodes = document.nodes.map((candidate): DagStateNode =>
          candidate.id === node.id
            ? {
                ...candidate,
                status: "failed",
                inputHashes: { ...inputHashes },
                cacheKey: node.cacheKey ?? hashCanonical(inputHashes),
                outputs: [],
                attempts: node.attempts,
                startedAt,
                finishedAt,
                checkpoint,
                problem: { ...problem },
              }
            : candidate,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
          pendingInteractions: document.pendingInteractions.filter(
            ({ nodeId }) => nodeId !== node.id,
          ),
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async reconcileEpisodeStoryboardAuthority(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    authority: DagEpisodeStoryboardAuthority | null,
    imageGenerationProjection: {
      shots: ReadonlyArray<{
        shotId: string;
        node: DagStateNode;
        pendingInteraction: DagPendingInteraction | null;
      }>;
    } | null = null,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    if (authority !== null) {
      assertEpisodeStoryboardAuthority(authority);
    }
    if (imageGenerationProjection !== null) {
      if (
        new Set(imageGenerationProjection.shots.map(({ shotId }) => shotId))
          .size !== imageGenerationProjection.shots.length
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
      for (const {
        shotId,
        node,
        pendingInteraction,
      } of imageGenerationProjection.shots) {
        assertShotId(shotId);
        if (
          node.id !== imageGenerationNodeId(episodeId, shotId) ||
          node.type !== "images.generate" ||
          node.scope.projectId !== projectId ||
          node.scope.sourceId !== sourceId ||
          node.scope.episodeId !== episodeId ||
          node.scope.shotId !== shotId ||
          (pendingInteraction !== null && pendingInteraction.nodeId !== node.id)
        ) {
          throw new DagStateStoreProblem("dag_state.invalid");
        }
      }
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const storyboardId = storyboardGenerationNodeId(episodeId);
        const reviewId = storyboardReviewNodeId(episodeId);
        const promptId = promptCompilationNodeId(episodeId);
        const storyboardBase =
          document.nodes.find(({ id }) => id === storyboardId) ??
          storyboardGenerationNode(projectId, sourceId, episodeId);
        const reviewBase =
          document.nodes.find(({ id }) => id === reviewId) ??
          storyboardReviewNode(projectId, sourceId, episodeId);
        const promptBase =
          document.nodes.find(({ id }) => id === promptId) ??
          promptCompilationNode(projectId, sourceId, episodeId);
        const hasStoryboardLifecycle = document.nodes.some(
          ({ id }) => id === storyboardId || id === reviewId || id === promptId,
        );
        const hasStoryboardDependencies = [
          charactersNodeId(sourceId),
          timelineCompilationNodeId(episodeId),
          bgmRoughMixNodeId(episodeId),
        ].every((dependencyId) =>
          document.nodes.some(({ id }) => id === dependencyId),
        );
        if (
          authority === null &&
          !hasStoryboardLifecycle &&
          !hasStoryboardDependencies
        ) {
          return document;
        }
        const upstreamReady = storyboardUpstreamIsSucceeded(
          document,
          sourceId,
          episodeId,
        );
        if (authority !== null) {
          assertStoryboardUpstreamAuthority(
            document,
            sourceId,
            episodeId,
            authority.storyboard.inputHashes,
            authority.storyboard.roughMixSha256,
          );
        }
        const finishedAt = this.now();
        let desiredStoryboard: DagStateNode;
        let desiredReview: DagStateNode;
        let desiredPrompt: DagStateNode;
        let pendingInteractions = document.pendingInteractions.filter(
          ({ nodeId }) => nodeId !== reviewId && nodeId !== promptId,
        );
        if (authority === null) {
          const preserveExecution =
            upstreamReady &&
            ["running", "failed"].includes(storyboardBase.status);
          desiredStoryboard = preserveExecution
            ? storyboardBase
            : resetReconciledNode(
                storyboardBase,
                upstreamReady ? "ready" : "pending",
              );
          desiredReview = resetReconciledNode(reviewBase, "pending");
          desiredPrompt = resetReconciledNode(promptBase, "pending");
        } else {
          desiredStoryboard = reconcileSucceededNode(
            storyboardBase,
            authority.storyboard.inputHashes,
            [authority.storyboard.output],
            finishedAt,
            false,
          );
          const reviewInputHashes = {
            storyboard_sha256: authority.storyboard.output.sha256,
          };
          if (authority.storyboard.approvalStatus === "approved") {
            desiredReview = reconcileSucceededNode(
              reviewBase,
              reviewInputHashes,
              [
                {
                  name: "approved_storyboard",
                  artifactId: authority.storyboard.output.artifactId,
                  sha256: authority.storyboard.output.sha256,
                },
              ],
              finishedAt,
              false,
            );
          } else {
            desiredReview = {
              ...withoutDerivedExecutionState(reviewBase),
              status: "waiting_for_user",
              inputHashes: reviewInputHashes,
              cacheKey: hashCanonical(reviewInputHashes),
              outputs: [],
              attempts: Math.max(1, reviewBase.attempts),
              startedAt: reviewBase.startedAt ?? finishedAt,
            };
            pendingInteractions.push(
              storyboardApprovalInteraction(reviewId, finishedAt),
            );
          }
          desiredPrompt =
            authority.promptManifest === null
              ? resetReconciledNode(
                  promptBase,
                  authority.storyboard.approvalStatus === "approved"
                    ? "ready"
                    : "pending",
                )
              : reconcileSucceededNode(
                  promptBase,
                  authority.promptManifest.inputHashes,
                  [authority.promptManifest.output],
                  finishedAt,
                  false,
                );
        }
        const desiredById = new Map<string, DagStateNode>([
          [storyboardId, desiredStoryboard],
          [reviewId, desiredReview],
          [promptId, desiredPrompt],
        ]);
        let nodes = replaceAndStaleTransitiveNodes(document.nodes, desiredById);
        if (imageGenerationProjection !== null) {
          const restoredById = new Map(
            imageGenerationProjection.shots.map(({ node }) => [
              node.id,
              structuredClone(node),
            ]),
          );
          const episodeImageNodeIds = new Set(
            nodes
              .filter(
                (node) =>
                  node.type === "images.generate" &&
                  node.scope.sourceId === sourceId &&
                  node.scope.episodeId === episodeId,
              )
              .map(({ id }) => id),
          );
          for (const nodeId of restoredById.keys()) {
            episodeImageNodeIds.add(nodeId);
          }
          nodes = nodes.map((node) => {
            const restored = restoredById.get(node.id);
            if (restored === undefined) return node;
            restoredById.delete(node.id);
            return restored;
          });
          nodes.push(...restoredById.values());
          pendingInteractions = pendingInteractions.filter(
            ({ nodeId }) => !episodeImageNodeIds.has(nodeId),
          );
          pendingInteractions.push(
            ...imageGenerationProjection.shots.flatMap(
              ({ pendingInteraction }) =>
                pendingInteraction === null
                  ? []
                  : [structuredClone(pendingInteraction)],
            ),
          );
        }
        if (
          equalJson(nodes, document.nodes) &&
          equalJson(pendingInteractions, document.pendingInteractions)
        ) {
          return document;
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
          pendingInteractions,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async invalidateEpisodeStoryboards(
    packagePath: string,
    projectId: string,
    episodeIds: readonly string[],
  ): Promise<DagStateDocument> {
    return this.invalidateEpisodeStoryboardNodes(
      packagePath,
      projectId,
      episodeIds,
      new Set(["storyboard.generate", "storyboard.review", "prompts.compile"]),
    );
  }

  async invalidateEpisodePromptCompilations(
    packagePath: string,
    projectId: string,
    episodeIds: readonly string[],
  ): Promise<DagStateDocument> {
    return this.invalidateEpisodeStoryboardNodes(
      packagePath,
      projectId,
      episodeIds,
      new Set(["prompts.compile"]),
    );
  }

  private async invalidateEpisodeStoryboardNodes(
    packagePath: string,
    projectId: string,
    episodeIds: readonly string[],
    nodeTypes: ReadonlySet<string>,
  ): Promise<DagStateDocument> {
    const uniqueEpisodeIds = new Set(episodeIds);
    uniqueEpisodeIds.forEach(assertEpisodeId);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        let changed = false;
        const affectedIds = new Set<string>();
        for (const node of document.nodes) {
          if (
            node.scope.episodeId !== undefined &&
            uniqueEpisodeIds.has(node.scope.episodeId) &&
            nodeTypes.has(node.type)
          ) {
            for (const affected of transitiveDependants(
              document.nodes,
              node.id,
            )) {
              affectedIds.add(affected);
            }
          }
        }
        const nodes = document.nodes.map((node): DagStateNode => {
          if (!affectedIds.has(node.id)) return node;
          changed = true;
          return staleReconciledNode(node);
        });
        if (!changed) return document;
        const updatedAt = this.now();
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt,
          nodes,
          pendingInteractions: document.pendingInteractions.filter(
            ({ nodeId }) => !affectedIds.has(nodeId),
          ),
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  private async markEpisodeAgentNodeFailed(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    nodeId: string,
    inputHashes: Readonly<Record<string, string>>,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const execution = document.nodes.find(({ id }) => id === nodeId);
        if (
          execution?.status === "failed" &&
          equalJson(execution.inputHashes, inputHashes) &&
          equalJson(execution.problem, problem)
        ) {
          return document;
        }
        if (
          execution === undefined ||
          execution.status !== "running" ||
          execution.startedAt === undefined ||
          !equalJson(execution.inputHashes, inputHashes)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const finishedAt = terminalTimestamp(this.now(), execution.startedAt);
        const nodes = document.nodes.map((node): DagStateNode =>
          node.id === nodeId
            ? {
                ...node,
                status: "failed",
                outputs: [],
                finishedAt,
                problem: { ...problem },
              }
            : node,
        );
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async markEpisodeBgmAnalysisWaitingForTools(
    packagePath: string,
    projectId: string,
    sourceId: string,
    episodeId: string,
    inputHashes: DagBgmAnalysisInputHashes,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertEpisodeId(episodeId);
    assertBgmAnalysisInputHashes(inputHashes);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const timeline = timelineCompilationNodeFor(
          document,
          sourceId,
          episodeId,
        );
        if (
          timeline.status !== "succeeded" ||
          !timeline.outputs.some(
            ({ name, sha256 }) =>
              name === "base_timeline" &&
              sha256 === inputHashes.timeline_sha256,
          )
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const analysisId = bgmAnalysisNodeId(episodeId);
        const roughMixId = bgmRoughMixNodeId(episodeId);
        const analysisBase =
          document.nodes.find(({ id }) => id === analysisId) ??
          bgmAnalysisNode(projectId, sourceId, episodeId);
        const roughMixBase =
          document.nodes.find(({ id }) => id === roughMixId) ??
          bgmRoughMixNode(projectId, sourceId, episodeId);
        const desiredAnalysis: DagStateNode = {
          ...withoutDerivedExecutionState(analysisBase),
          status: "waiting_for_user",
          inputHashes: { ...inputHashes },
          outputs: [],
          problem: {
            code: "bgm.tools_missing",
            messageKey: "rhythm.problem.toolsMissing.body",
            severity: "warning",
            retryable: false,
          },
        };
        const desiredRoughMix = resetReconciledNode(roughMixBase, "pending");
        const desiredById = new Map<string, DagStateNode>([
          [analysisId, desiredAnalysis],
          [roughMixId, desiredRoughMix],
        ]);
        const affectedNodeIds = new Set<string>();
        for (const nodeId of desiredById.keys()) {
          for (const affected of transitiveDependants(document.nodes, nodeId)) {
            if (!desiredById.has(affected)) {
              affectedNodeIds.add(affected);
            }
          }
        }
        const found = new Set<string>();
        const nodes = document.nodes.map((node): DagStateNode => {
          const desired = desiredById.get(node.id);
          if (desired !== undefined) {
            found.add(node.id);
            return desired;
          }
          return affectedNodeIds.has(node.id)
            ? staleReconciledNode(node)
            : node;
        });
        for (const [nodeId, desired] of desiredById) {
          if (!found.has(nodeId)) {
            nodes.push(desired);
          }
        }
        const updatedAt = this.now();
        const pendingInteractions = [
          ...document.pendingInteractions.filter(
            ({ nodeId }) =>
              !desiredById.has(nodeId) && !affectedNodeIds.has(nodeId),
          ),
          {
            id: `interaction_bgm_tools_${episodeId}`,
            nodeId: analysisId,
            kind: "missing_configuration" as const,
            titleKey: "rhythm.problem.toolsMissing.title",
            messageKey: "rhythm.problem.toolsMissing.body",
            createdAt: updatedAt,
            actions: [
              {
                id: "open_settings",
                labelKey: "action.openSettings",
                role: "default" as const,
              },
            ],
          },
        ];
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt,
          nodes,
          pendingInteractions,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async reconcileNarrationAuthority(
    packagePath: string,
    projectId: string,
    sourceId: string,
    authority: DagNarrationMasterAuthority | null,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    if (authority !== null) {
      assertArtifactOutput(authority);
      if (authority.name !== "narration_master") {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const narration = narrationSynthesisNode(document, sourceId);
        const lock = document.nodes.find(
          (node) => node.id === narrationLockNodeId(sourceId),
        );

        if (authority === null) {
          if (lock?.status !== "succeeded") {
            return document;
          }
          const affectedNodeIds = transitiveDependants(
            document.nodes,
            narration.id,
          );
          const nodes = document.nodes.map((node): DagStateNode => {
            if (!affectedNodeIds.has(node.id)) {
              return node;
            }
            const base = withoutDerivedExecutionState(node);
            return {
              ...base,
              status: "stale",
              outputs: [],
            };
          });
          const pendingInteractions = document.pendingInteractions.filter(
            ({ nodeId }) => !affectedNodeIds.has(nodeId),
          );
          const next = assertDagStateDocument({
            ...document,
            revision: nextRevision(document.revision),
            updatedAt: this.now(),
            nodes,
            pendingInteractions,
          });
          await atomicReplaceFile(
            await stateDocumentPath(packagePath),
            serializeDagState(next),
            serializeDagState(document),
          );
          return next;
        }

        if (
          narration.status !== "succeeded" ||
          lock === undefined ||
          !["waiting_for_user", "succeeded"].includes(lock.status)
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const authorityMatches =
          lock.status === "succeeded" &&
          lock.outputs.length === 1 &&
          equalJson(lock.outputs[0], authority);
        if (
          authorityMatches &&
          document.nodes.some(
            ({ id }) => id === narrationAlignmentNodeId(sourceId),
          ) &&
          document.nodes.some(
            ({ id }) => id === episodeFinalizationNodeId(sourceId),
          )
        ) {
          return document;
        }
        const finishedAt = this.now();
        const staleDescendantIds =
          lock.status === "succeeded" && !authorityMatches
            ? transitiveDependants(document.nodes, lock.id)
            : new Set<string>();
        staleDescendantIds.delete(lock.id);
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id === lock.id) {
            if (authorityMatches) {
              return node;
            }
            const base = withoutDerivedExecutionState(node);
            return {
              ...base,
              status: "succeeded",
              cacheKey: hashCanonical(lock.inputHashes),
              outputs: [{ ...authority }],
              attempts:
                lock.status === "waiting_for_user"
                  ? lock.attempts + 1
                  : lock.attempts,
              startedAt:
                lock.status === "waiting_for_user"
                  ? finishedAt
                  : (lock.startedAt ?? finishedAt),
              finishedAt,
            };
          }
          if (staleDescendantIds.has(node.id)) {
            return {
              ...withoutDerivedExecutionState(node),
              status: "stale",
              inputHashes: {},
              outputs: [],
            };
          }
          return node;
        });
        const alignment = nodes.find(
          ({ id }) => id === narrationAlignmentNodeId(sourceId),
        );
        if (alignment === undefined) {
          nodes.push(narrationAlignmentNode(projectId, sourceId, "ready"));
        }
        if (
          !nodes.some(({ id }) => id === episodeFinalizationNodeId(sourceId))
        ) {
          nodes.push(
            episodeFinalizationNode(
              projectId,
              sourceId,
              alignment?.status === "succeeded" ? "ready" : "pending",
            ),
          );
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: finishedAt,
          nodes,
          pendingInteractions: document.pendingInteractions.filter(
            ({ nodeId }) => nodeId !== lock.id,
          ),
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async invalidateScriptAnalysis(
    packagePath: string,
    projectId: string,
    sourceId: string,
    currentSourceHash: string,
  ): Promise<DagStateDocument> {
    return this.invalidateScriptAnalyses(packagePath, projectId, [
      { sourceId, sourceHash: currentSourceHash },
    ]);
  }

  async markScriptAnalysisAwaitingLocalResume(
    packagePath: string,
    projectId: string,
    sourceId: string,
    sourceHash: string,
    artifactSha256: string,
  ): Promise<DagStateDocument> {
    return this.reconcileScriptAnalysisFreshness(packagePath, projectId, {
      staleSources: [],
      localResumeSources: [{ sourceId, sourceHash, artifactSha256 }],
    });
  }

  async reconcileScriptAnalysisFreshness(
    packagePath: string,
    projectId: string,
    reconciliation: DagScriptAnalysisFreshnessReconciliation,
  ): Promise<DagStateDocument> {
    assertScriptAnalysisFreshnessReconciliation(reconciliation);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const nodeIndex = indexDagNodes(document.nodes);
        this.options.onOperation?.("dag.node_indexed", document.nodes.length);
        this.options.onOperation?.(
          "dag.dependency_indexed",
          nodeIndex.dependencyCount,
        );
        const sourceCount =
          reconciliation.staleSources.length +
          reconciliation.localResumeSources.length;
        this.options.onOperation?.("dag.source_lookup", sourceCount);
        const staleAnalyses = reconciliation.staleSources.map(
          ({ sourceId, sourceHash }) => {
            const analysis = nodeIndex.nodeById.get(analysisNodeId(sourceId));
            if (
              analysis?.type !== "script.analyze" ||
              analysis.scope.sourceId !== sourceId
            ) {
              throw new DagStateStoreProblem("dag_state.not_found");
            }
            if (analysis.inputHashes.source_sha256 !== sourceHash) {
              throw new DagStateStoreProblem("dag_state.conflict");
            }
            return { analysis, sourceHash };
          },
        );
        const localResumeAnalyses = reconciliation.localResumeSources.map(
          ({ sourceId, sourceHash, artifactSha256 }) => {
            const analysis = nodeIndex.nodeById.get(analysisNodeId(sourceId));
            if (
              analysis?.type !== "script.analyze" ||
              analysis.scope.sourceId !== sourceId ||
              analysis.inputHashes.source_sha256 !== sourceHash
            ) {
              throw new DagStateStoreProblem("dag_state.conflict");
            }
            if (
              isScriptAnalysisLocalResumePending(analysis) &&
              analysis.inputHashes.source_sha256 === sourceHash &&
              analysis.inputHashes[localResumeArtifactSha256InputKey] ===
                artifactSha256
            ) {
              return { analysis, sourceHash, alreadyMarked: true };
            }
            if (
              analysis.status !== "succeeded" ||
              analysis.outputs.length !== 1 ||
              analysis.outputs[0]?.sha256 !== artifactSha256
            ) {
              throw new DagStateStoreProblem("dag_state.conflict");
            }
            return { analysis, sourceHash, alreadyMarked: false };
          },
        );
        const rootSourceHashes = new Map(
          staleAnalyses.map(({ analysis, sourceHash }) => [
            analysis.id,
            sourceHash,
          ]),
        );
        const affectedNodeIds = transitiveDependantsFromRoots(
          nodeIndex.dependantsById,
          staleAnalyses.map(({ analysis }) => analysis.id),
        );
        const localResumeByNodeId = new Map(
          localResumeAnalyses.map((resume) => [resume.analysis.id, resume]),
        );
        for (const nodeId of localResumeByNodeId.keys()) {
          if (affectedNodeIds.has(nodeId)) {
            throw new DagStateStoreProblem("dag_state.conflict");
          }
        }
        const nodes = document.nodes.map((node): DagStateNode => {
          const localResume = localResumeByNodeId.get(node.id);
          if (localResume !== undefined) {
            if (localResume.alreadyMarked) {
              return node;
            }
            return {
              ...node,
              inputHashes: {
                ...node.inputHashes,
                [localResumeArtifactSha256InputKey]:
                  localResume.analysis.outputs[0]!.sha256,
              },
            };
          }
          if (
            !affectedNodeIds.has(node.id) ||
            isUnsafeNarrationSubmissionState(node)
          ) {
            return node;
          }
          const base = withoutDerivedExecutionState(node);
          return {
            ...base,
            status: "stale",
            inputHashes: rootSourceHashes.has(node.id)
              ? { source_sha256: rootSourceHashes.get(node.id)! }
              : {},
            outputs: [],
          };
        });
        const pendingInteractions = document.pendingInteractions.filter(
          (interaction) => !affectedNodeIds.has(interaction.nodeId),
        );
        if (
          equalJson(nodes, document.nodes) &&
          equalJson(pendingInteractions, document.pendingInteractions)
        ) {
          return document;
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: this.now(),
          nodes,
          pendingInteractions,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        this.options.onOperation?.("dag.write", 1);
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async invalidateCharacterDesigns(
    packagePath: string,
    projectId: string,
    sourceIds: readonly string[],
  ): Promise<DagStateDocument> {
    return this.reconcileCharacterDesigns(packagePath, projectId, {
      staleSourceIds: sourceIds,
      outputRepairs: [],
    });
  }

  async reconcileCharacterDesigns(
    packagePath: string,
    projectId: string,
    reconciliation: {
      staleSourceIds: readonly string[];
      outputRepairs: readonly DagCharacterDesignOutputRepair[];
    },
  ): Promise<DagStateDocument> {
    reconciliation.staleSourceIds.forEach(assertSourceId);
    reconciliation.outputRepairs.forEach(
      ({ sourceId, inputHashes, output }) => {
        assertSourceId(sourceId);
        assertCharacterDesignInputHashes(inputHashes);
        assertArtifactOutput(output);
      },
    );
    const requestedSourceIds = [
      ...reconciliation.staleSourceIds,
      ...reconciliation.outputRepairs.map(({ sourceId }) => sourceId),
    ];
    if (new Set(requestedSourceIds).size !== requestedSourceIds.length) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysisBySourceId = new Map<string, DagStateNode>();
        const characterBySourceId = new Map<string, DagStateNode>();
        const dependantsById = new Map<string, string[]>();
        let dependencyCount = 0;
        for (const node of document.nodes) {
          if (node.scope.sourceId !== undefined) {
            if (node.type === "script.analyze") {
              analysisBySourceId.set(node.scope.sourceId, node);
            } else if (node.type === "characters.extract") {
              characterBySourceId.set(node.scope.sourceId, node);
            }
          }
          for (const dependency of node.dependencies) {
            const dependants = dependantsById.get(dependency) ?? [];
            dependants.push(node.id);
            dependantsById.set(dependency, dependants);
            dependencyCount += 1;
          }
        }
        this.options.onOperation?.("dag.node_indexed", document.nodes.length);
        this.options.onOperation?.("dag.dependency_indexed", dependencyCount);
        this.options.onOperation?.(
          "dag.source_lookup",
          requestedSourceIds.length,
        );

        const staleCharacterNodes = reconciliation.staleSourceIds.map(
          (sourceId) => {
            const node = characterBySourceId.get(sourceId);
            if (node === undefined) {
              throw new DagStateStoreProblem("dag_state.not_found");
            }
            return node;
          },
        );
        const repairsByNodeId = new Map<
          string,
          DagCharacterDesignOutputRepair
        >();
        for (const repair of reconciliation.outputRepairs) {
          const analysis = analysisBySourceId.get(repair.sourceId);
          const characters = characterBySourceId.get(repair.sourceId);
          if (analysis === undefined || characters === undefined) {
            throw new DagStateStoreProblem("dag_state.not_found");
          }
          assertCharacterDesignAnalysisAuthority(analysis, repair.inputHashes);
          if (
            characters.status === "succeeded" &&
            !equalJson(characters.inputHashes, repair.inputHashes)
          ) {
            throw new DagStateStoreProblem("dag_state.conflict");
          }
          repairsByNodeId.set(characters.id, repair);
        }

        const affectedNodeIds = new Set<string>();
        const pendingNodeIds = staleCharacterNodes.map(({ id }) => id);
        for (let index = 0; index < pendingNodeIds.length; index += 1) {
          const nodeId = pendingNodeIds[index]!;
          if (affectedNodeIds.has(nodeId)) {
            continue;
          }
          affectedNodeIds.add(nodeId);
          for (const dependantId of dependantsById.get(nodeId) ?? []) {
            pendingNodeIds.push(dependantId);
          }
        }
        const updatedAt = this.now();
        const nodes = document.nodes.map((node): DagStateNode => {
          if (affectedNodeIds.has(node.id)) {
            return {
              ...withoutDerivedExecutionState(node),
              status: "stale",
              inputHashes: {},
              outputs: [],
            };
          }
          const repair = repairsByNodeId.get(node.id);
          if (repair === undefined) {
            return node;
          }
          return {
            ...withoutDerivedExecutionState(node),
            status: "succeeded",
            inputHashes: { ...repair.inputHashes },
            cacheKey: hashCanonical(repair.inputHashes),
            outputs: [{ ...repair.output }],
            attempts: node.attempts,
            ...(node.startedAt === undefined
              ? {}
              : { startedAt: node.startedAt }),
            finishedAt: updatedAt,
          };
        });
        const pendingInteractions = document.pendingInteractions.filter(
          ({ nodeId }) => !affectedNodeIds.has(nodeId),
        );
        if (
          equalJson(nodes, document.nodes) &&
          equalJson(pendingInteractions, document.pendingInteractions)
        ) {
          return document;
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt,
          nodes,
          pendingInteractions,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        this.options.onOperation?.("dag.write", 1);
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async invalidateScriptAnalysisDependants(
    packagePath: string,
    projectId: string,
    sourceId: string,
  ): Promise<DagStateDocument> {
    return this.invalidateScriptAnalysisDependantsForSources(
      packagePath,
      projectId,
      [sourceId],
    );
  }

  async invalidateScriptAnalysisDependantsForSources(
    packagePath: string,
    projectId: string,
    sourceIds: readonly string[],
  ): Promise<DagStateDocument> {
    sourceIds.forEach(assertSourceId);
    if (new Set(sourceIds).size !== sourceIds.length) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const nodeIndex = indexDagNodes(document.nodes);
        this.options.onOperation?.("dag.node_indexed", document.nodes.length);
        this.options.onOperation?.(
          "dag.dependency_indexed",
          nodeIndex.dependencyCount,
        );
        this.options.onOperation?.("dag.source_lookup", sourceIds.length);
        const rootNodeIds = sourceIds.map((sourceId) => {
          const analysisId = analysisNodeId(sourceId);
          const analysis = nodeIndex.nodeById.get(analysisId);
          if (
            analysis?.type !== "script.analyze" ||
            analysis.scope.sourceId !== sourceId
          ) {
            throw new DagStateStoreProblem("dag_state.not_found");
          }
          return analysisId;
        });
        const affectedNodeIds = transitiveDependantsFromRoots(
          nodeIndex.dependantsById,
          rootNodeIds,
        );
        for (const rootNodeId of rootNodeIds) {
          affectedNodeIds.delete(rootNodeId);
        }
        const nodes = document.nodes.map((node): DagStateNode => {
          if (!affectedNodeIds.has(node.id)) {
            return node;
          }
          if (isUnsafeNarrationSubmissionState(node)) {
            return node;
          }
          const base = withoutDerivedExecutionState(node);
          return {
            ...base,
            status: "stale",
            inputHashes: {},
            outputs: [],
          };
        });
        const pendingInteractions = document.pendingInteractions.filter(
          ({ nodeId }) => !affectedNodeIds.has(nodeId),
        );
        if (
          equalJson(nodes, document.nodes) &&
          equalJson(pendingInteractions, document.pendingInteractions)
        ) {
          return document;
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: this.now(),
          nodes,
          pendingInteractions,
        });
        await atomicReplaceFile(
          await stateDocumentPath(packagePath),
          serializeDagState(next),
          serializeDagState(document),
        );
        this.options.onOperation?.("dag.write", 1);
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async invalidateScriptAnalyses(
    packagePath: string,
    projectId: string,
    sources: readonly DagScriptAnalysisInvalidationSource[],
  ): Promise<DagStateDocument> {
    return this.reconcileScriptAnalysisFreshness(packagePath, projectId, {
      staleSources: sources,
      localResumeSources: [],
    });
  }

  async invalidateNarration(
    packagePath: string,
    projectId: string,
    sourceId: string,
    inputHashes: DagNarrationInvalidationInputHashes,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertNarrationInvalidationInputHashes(inputHashes);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analysis = document.nodes.find(
          (node) =>
            node.type === "script.analyze" && node.scope.sourceId === sourceId,
        );
        const narration = document.nodes.find(
          (node) =>
            node.type === "narration.synthesize" &&
            node.scope.sourceId === sourceId,
        );
        if (analysis === undefined || narration === undefined) {
          throw new DagStateStoreProblem("dag_state.not_found");
        }
        if (
          analysis.status !== "succeeded" ||
          analysis.inputHashes.source_sha256 !== inputHashes.source_sha256 ||
          analysis.outputs.length !== 1 ||
          analysis.outputs[0]!.sha256 !== inputHashes.analysis_sha256
        ) {
          throw new DagStateStoreProblem("dag_state.conflict");
        }
        const affectedNodeIds = transitiveDependants(
          document.nodes,
          narration.id,
        );
        const nodes = document.nodes.map((node): DagStateNode => {
          if (!affectedNodeIds.has(node.id)) {
            return node;
          }
          if (
            node.id === narration.id &&
            isUnsafeNarrationSubmissionState(node)
          ) {
            return node;
          }
          const base = withoutDerivedExecutionState(node);
          return {
            ...base,
            status: "stale",
            inputHashes: node.id === narration.id ? { ...inputHashes } : {},
            outputs: [],
          };
        });
        const pendingInteractions = document.pendingInteractions.filter(
          (interaction) => !affectedNodeIds.has(interaction.nodeId),
        );
        if (
          equalJson(nodes, document.nodes) &&
          equalJson(pendingInteractions, document.pendingInteractions)
        ) {
          return document;
        }
        const updatedAt = this.now();
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt,
          nodes,
          pendingInteractions,
        });
        const statePath = await stateDocumentPath(packagePath);
        await atomicReplaceFile(
          statePath,
          serializeDagState(next),
          serializeDagState(document),
        );
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  async invalidateSource(
    packagePath: string,
    projectId: string,
    sourceId: string,
    newSourceHash: string,
  ): Promise<DagStateDocument> {
    return this.invalidateSources(packagePath, projectId, [
      { sourceId, newSourceHash },
    ]);
  }

  async invalidateSources(
    packagePath: string,
    projectId: string,
    sources: readonly DagSourceInvalidation[],
  ): Promise<DagStateDocument> {
    const requestedSourceIds = new Set<string>();
    for (const { sourceId, newSourceHash } of sources) {
      assertSourceId(sourceId);
      assertSha256(newSourceHash);
      if (requestedSourceIds.has(sourceId)) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
      requestedSourceIds.add(sourceId);
    }
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const nodeIndex = indexDagNodes(document.nodes);
        this.options.onOperation?.("dag.node_indexed", document.nodes.length);
        this.options.onOperation?.(
          "dag.dependency_indexed",
          nodeIndex.dependencyCount,
        );
        this.options.onOperation?.("dag.source_lookup", sources.length);
        const desiredById = new Map<string, DagStateNode>();
        for (const { sourceId, newSourceHash } of sources) {
          const analysis = nodeIndex.nodeById.get(analysisNodeId(sourceId));
          if (
            analysis?.type !== "script.analyze" ||
            analysis.scope.sourceId !== sourceId
          ) {
            throw new DagStateStoreProblem("dag_state.not_found");
          }
          if (analysis.inputHashes.source_sha256 === newSourceHash) continue;
          desiredById.set(analysis.id, {
            ...withoutDerivedExecutionState(analysis),
            status: "stale",
            inputHashes: { source_sha256: newSourceHash },
            outputs: [],
          });
        }
        const invalidatedNodes = replaceAndStaleTransitiveNodes(
          document.nodes,
          desiredById,
          nodeIndex,
        );
        const nodes = invalidatedNodes.map((node, index) => {
          const previous = document.nodes[index]!;
          return isUnsafeNarrationSubmissionState(previous) ? previous : node;
        });
        const affectedNodeIds = new Set(
          nodes
            .filter((node, index) => node !== document.nodes[index])
            .map(({ id }) => id),
        );
        const pendingInteractions = document.pendingInteractions.filter(
          (interaction) => !affectedNodeIds.has(interaction.nodeId),
        );
        if (
          equalJson(nodes, document.nodes) &&
          equalJson(pendingInteractions, document.pendingInteractions)
        ) {
          return document;
        }
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: this.now(),
          nodes,
          pendingInteractions,
        });
        const statePath = await stateDocumentPath(packagePath);
        await atomicReplaceFile(
          statePath,
          serializeDagState(next),
          serializeDagState(document),
        );
        this.options.onOperation?.("dag.write", 1);
        return next;
      } catch (error) {
        throw asDagStateProblem(error);
      }
    });
  }

  private now(): string {
    return this.options.now?.() ?? new Date().toISOString();
  }
}

function isUnsafeNarrationSubmissionState(node: DagStateNode): boolean {
  if (node.type !== "narration.synthesize" || node.status !== "failed") {
    return false;
  }
  if (node.problem?.code === "narration.checkpoint_invalid") {
    return true;
  }
  if (
    node.problem?.code !== "narration.submission_uncertain" ||
    node.checkpoint === undefined
  ) {
    return false;
  }
  assertNarrationGenerationCheckpoint(node.checkpoint);
  return true;
}

function isRestartableNarrationPreTaskFailure(
  node: DagStateNode,
  nextConfigurationSha256: string,
): boolean {
  if (
    node.type !== "narration.synthesize" ||
    node.status !== "failed" ||
    node.checkpoint === undefined
  ) {
    return false;
  }
  const checkpoint = assertNarrationGenerationCheckpoint(node.checkpoint);
  return canRestartNarrationBeforeProviderTask(
    node.problem?.code,
    checkpoint,
    nextConfigurationSha256,
  );
}

function assertDagStateDocument(value: unknown): DagStateDocument {
  if (!validateDagStateSchema(value)) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  if (
    value.graphVersion !== "static-comic-production-v1" ||
    !Number.isSafeInteger(value.revision)
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  const nodeIds = new Set<string>();
  for (const node of value.nodes) {
    if (
      node.scope.projectId !== value.projectId ||
      (node.scope.sourceId !== undefined &&
        !/^source_[A-Za-z0-9_-]{1,153}$/u.test(node.scope.sourceId)) ||
      (node.scope.episodeId !== undefined &&
        !/^episode_[A-Za-z0-9_-]{1,152}$/u.test(node.scope.episodeId)) ||
      (node.scope.shotId !== undefined &&
        !/^shot_[A-Za-z0-9][A-Za-z0-9._-]{0,154}$/u.test(node.scope.shotId)) ||
      nodeIds.has(node.id) ||
      !Number.isSafeInteger(node.attempts) ||
      !Number.isSafeInteger(node.maxAttempts) ||
      node.attempts > node.maxAttempts
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    assertNodeExecutionState(node);
    nodeIds.add(node.id);
  }
  if (
    value.nodes.some((node) =>
      node.dependencies.some(
        (dependency) => dependency === node.id || !nodeIds.has(dependency),
      ),
    ) ||
    value.pendingInteractions.some(
      (interaction) => !nodeIds.has(interaction.nodeId),
    )
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  assertNodeScopes(value.nodes);
  assertAcyclic(value.nodes);
  return value;
}

function assertNodeExecutionState(node: DagStateNode): void {
  if (
    Object.hasOwn(node.inputHashes, localResumeArtifactSha256InputKey) &&
    !isScriptAnalysisLocalResumePending(node)
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  if (
    node.startedAt !== undefined &&
    node.finishedAt !== undefined &&
    Date.parse(node.finishedAt) < Date.parse(node.startedAt)
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  if (
    node.status === "ready" &&
    node.type !== "video.render" &&
    node.outputs.length > 0
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  if (node.type === "narration.synthesize") {
    if (node.status === "running" || node.status === "succeeded") {
      const checkpoint = validateNarrationCheckpoint(node.checkpoint);
      try {
        assertNarrationGenerationInputHashes(
          node.inputHashes as DagNarrationGenerationInputHashes,
        );
        assertNarrationCheckpointMatchesInput(
          checkpoint,
          node.inputHashes as DagNarrationGenerationInputHashes,
        );
      } catch {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
      if (
        (node.status === "running" && checkpoint.phase === "downloaded") ||
        (node.status === "succeeded" && checkpoint.phase !== "downloaded")
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (
      node.checkpoint !== undefined &&
      node.status !== "failed" &&
      node.status !== "cancelled"
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
  } else if (
    node.type === "characters.extract" &&
    (node.status === "running" || node.status === "succeeded")
  ) {
    assertCharacterDesignInputHashes(
      node.inputHashes as DagCharacterDesignInputHashes,
    );
  } else if (node.type === "narration.align") {
    if (node.status === "succeeded") {
      assertNarrationAlignmentInputHashes(
        node.inputHashes as DagNarrationAlignmentInputHashes,
      );
      if (
        node.outputs.length !== 1 ||
        node.outputs[0]!.name !== "aligned_narration_segments"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.status === "running" || node.status === "failed") {
      assertNarrationAlignmentInputHashes(
        node.inputHashes as DagNarrationAlignmentInputHashes,
      );
      assertEpisodeTimelineCompilationCheckpoint(node.checkpoint);
      if (node.status === "failed") {
        assertEpisodeTimelineCompilationProblem(node.problem!);
      }
    }
  } else if (node.type === "episodes.finalize" && node.status === "succeeded") {
    assertEpisodeFinalizationInputHashes(
      node.inputHashes as DagEpisodeFinalizationInputHashes,
    );
    if (
      node.outputs.length === 0 ||
      node.outputs.some(({ name }) => name !== "episode_manifest")
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
  } else if (
    node.type === "timeline.compile_base" &&
    node.status === "succeeded"
  ) {
    assertTimelineCompilationInputHashes(
      node.inputHashes as DagTimelineCompilationInputHashes,
    );
    assertTimelineCompilationOutputs(node.outputs);
  } else if (
    node.type === "bgm.select_and_analyze" &&
    ["running", "waiting_for_user", "failed", "succeeded"].includes(node.status)
  ) {
    assertBgmAnalysisInputHashes(node.inputHashes as DagBgmAnalysisInputHashes);
    if (node.status === "running" || node.status === "failed") {
      assertBgmAnalysisCheckpoint(node.checkpoint);
    }
    if (node.status === "failed") {
      assertBgmExecutionProblem(
        node.problem!,
        "rhythm.problem.analysisFailed.body",
      );
    }
    if (
      (node.status === "succeeded" && node.outputs.length !== 1) ||
      (node.status === "succeeded" && node.outputs[0]!.name !== "beat_map")
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
  } else if (
    node.type === "bgm.rough_mix" &&
    ["ready", "running", "failed", "succeeded"].includes(node.status)
  ) {
    assertBgmRoughMixInputHashes(node.inputHashes as DagBgmRoughMixInputHashes);
    if (node.status === "running" || node.status === "failed") {
      assertBgmRoughMixCheckpoint(node.checkpoint);
    }
    if (node.status === "failed") {
      assertBgmExecutionProblem(
        node.problem!,
        node.problem!.code === "bgm.resource_limit"
          ? "rhythm.problem.resourceLimit.body"
          : "rhythm.problem.roughMixFailed.body",
      );
    }
    if (
      node.status === "succeeded" &&
      (node.outputs.length !== 1 ||
        !["rough_mix", "narration_master"].includes(
          node.outputs[0]!.name,
        ) ||
        (node.outputs[0]!.name === "narration_master" &&
          node.outputs[0]!.sha256 !==
            (node.inputHashes as DagBgmRoughMixInputHashes)
              .narration_master_sha256))
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
  } else if (
    node.type === "storyboard.generate" &&
    ["running", "failed", "succeeded"].includes(node.status)
  ) {
    assertStoryboardInputHashes(node.inputHashes as DagStoryboardInputHashes);
    if (node.status === "running" || node.status === "failed") {
      assertStoryboardCheckpoint(node.checkpoint);
    }
    if (node.status === "failed") {
      assertStoryboardProblem(node.problem!, "storyboard.failed");
    }
    if (
      node.status === "succeeded" &&
      (node.outputs.length !== 1 ||
        node.outputs[0]!.name !== "storyboard_shots")
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
  } else if (node.type === "storyboard.review") {
    if (
      ["waiting_for_user", "succeeded"].includes(node.status) &&
      (Object.keys(node.inputHashes).length !== 1 ||
        !/^([a-f0-9]{64})$/u.test(node.inputHashes.storyboard_sha256 ?? ""))
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    if (
      node.status === "succeeded" &&
      (node.outputs.length !== 1 ||
        node.outputs[0]!.name !== "approved_storyboard")
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
  } else if (
    node.type === "prompts.compile" &&
    ["running", "failed", "succeeded"].includes(node.status)
  ) {
    assertPromptCompilationInputHashes(
      node.inputHashes as DagPromptCompilationInputHashes,
    );
    if (node.status === "running" || node.status === "failed") {
      assertPromptCompilationCheckpoint(node.checkpoint);
    }
    if (node.status === "failed") {
      assertStoryboardProblem(node.problem!, "prompts.failed");
    }
    if (
      node.status === "succeeded" &&
      (node.outputs.length !== 1 || node.outputs[0]!.name !== "prompt_manifest")
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
  } else if (
    node.type === "images.generate" &&
    ["ready", "running", "waiting_for_user", "failed", "succeeded"].includes(
      node.status,
    )
  ) {
    assertImageGenerationInputHashes(
      node.inputHashes as DagImageGenerationInputHashes,
    );
    if (
      node.status === "running" ||
      node.status === "waiting_for_user" ||
      node.status === "failed"
    ) {
      assertImageGenerationCheckpoint(
        node.checkpoint,
        node.scope.shotId,
        node.inputHashes as DagImageGenerationInputHashes,
      );
    }
    if (node.status === "waiting_for_user" && node.startedAt === undefined) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    if (node.status === "failed") {
      assertImageGenerationProblem(node.problem!);
    }
    if (node.status === "succeeded") {
      assertCandidateImageOutputs(node.outputs, false);
    }
  } else if (node.type === "images.select_default") {
    if (["ready", "succeeded"].includes(node.status)) {
      assertImageSelectionInputHashes(
        node.inputHashes as DagImageSelectionInputHashes,
      );
    }
    if (
      node.status === "succeeded" &&
      (node.outputs.length !== 1 || node.outputs[0]!.name !== "image_selection")
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
  } else if (node.type === "timeline.compile_final") {
    if (["pending", "ready", "succeeded"].includes(node.status)) {
      assertFinalTimelineInputHashes(
        node.inputHashes as DagFinalTimelineInputHashes,
      );
    }
    if (node.status === "succeeded") {
      if (node.outputs.length !== 1) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
      assertFinalTimelineOutput(node.outputs[0]!);
    }
  } else if (node.type === "video.render") {
    if (Object.keys(node.inputHashes).length > 0) {
      assertVideoRenderInputHashes(
        node.inputHashes as DagVideoRenderInputHashes,
      );
    }
    if (["running", "failed", "cancelled"].includes(node.status)) {
      assertVideoRenderCheckpoint(node.checkpoint);
      const checkpoint = node.checkpoint;
      if (node.outputs.length > 0) {
        if (checkpoint.target !== "final") {
          throw new DagStateStoreProblem("dag_state.invalid");
        }
        assertVideoPreviewOutputs(node.outputs);
      }
    }
    if (node.status === "failed" || node.status === "cancelled") {
      assertVideoRenderProblem(node.problem!, node.status);
    }
    if (node.status === "ready" && node.outputs.length > 0) {
      assertVideoPreviewOutputs(node.outputs);
    }
    if (node.status === "succeeded") {
      assertFinalVideoOutputs(node.outputs);
    }
  } else if (node.type === "delivery.package") {
    if (Object.keys(node.inputHashes).length > 0) {
      assertDeliveryInputHashes(node.inputHashes as DagDeliveryInputHashes);
    }
    if (node.status === "succeeded") {
      assertDeliveryOutputs(node.outputs);
    }
    if (node.status === "failed") {
      assertDeliveryProblem(node.problem!);
    }
  } else if (node.type === "narration.lock" && node.checkpoint !== undefined) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertNodeScopes(nodes: readonly DagStateNode[]): void {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const imageSelectionIdsBySourceAndEpisode = new Map<
    string,
    Map<string, string[]>
  >();
  for (const node of nodes) {
    if (
      node.type !== "images.select_default" ||
      node.scope.sourceId === undefined ||
      node.scope.episodeId === undefined
    ) {
      continue;
    }
    let byEpisode = imageSelectionIdsBySourceAndEpisode.get(
      node.scope.sourceId,
    );
    if (byEpisode === undefined) {
      byEpisode = new Map<string, string[]>();
      imageSelectionIdsBySourceAndEpisode.set(node.scope.sourceId, byEpisode);
    }
    const selectionIds = byEpisode.get(node.scope.episodeId) ?? [];
    selectionIds.push(node.id);
    byEpisode.set(node.scope.episodeId, selectionIds);
  }
  for (const byEpisode of imageSelectionIdsBySourceAndEpisode.values()) {
    for (const selectionIds of byEpisode.values()) {
      selectionIds.sort(compareCodeUnits);
    }
  }
  for (const node of nodes) {
    for (const dependencyId of node.dependencies) {
      const dependency = byId.get(dependencyId);
      if (
        node.scope.sourceId !== undefined &&
        dependency?.scope.sourceId !== undefined &&
        node.scope.sourceId !== dependency.scope.sourceId
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    }
    const sourceId = node.scope.sourceId;
    if (node.type === "script.analyze") {
      if (
        sourceId === undefined ||
        node.id !== analysisNodeId(sourceId) ||
        node.dependencies.length !== 0
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "characters.extract") {
      if (
        sourceId === undefined ||
        node.id !== charactersNodeId(sourceId) ||
        node.dependencies.length !== 1 ||
        node.dependencies[0] !== analysisNodeId(sourceId)
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "narration.synthesize") {
      if (
        sourceId === undefined ||
        node.id !== narrationNodeId(sourceId) ||
        node.dependencies.length !== 1 ||
        node.dependencies[0] !== analysisNodeId(sourceId)
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "narration.lock") {
      if (
        sourceId === undefined ||
        node.id !== narrationLockNodeId(sourceId) ||
        node.dependencies.length !== 1 ||
        node.dependencies[0] !== narrationNodeId(sourceId) ||
        node.executor !== "human" ||
        node.resourceClass !== "human"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "narration.align") {
      if (
        sourceId === undefined ||
        node.scope.episodeId !== undefined ||
        node.id !== narrationAlignmentNodeId(sourceId) ||
        node.dependencies.length !== 1 ||
        node.dependencies[0] !== narrationLockNodeId(sourceId) ||
        node.executor !== "local" ||
        node.resourceClass !== "audio"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "episodes.finalize") {
      if (
        sourceId === undefined ||
        node.scope.episodeId !== undefined ||
        node.id !== episodeFinalizationNodeId(sourceId) ||
        !equalJson(node.dependencies, [
          analysisNodeId(sourceId),
          narrationAlignmentNodeId(sourceId),
        ]) ||
        node.executor !== "local" ||
        node.resourceClass !== "project_writer"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "timeline.compile_base") {
      const episodeId = node.scope.episodeId;
      if (
        sourceId === undefined ||
        episodeId === undefined ||
        node.id !== timelineCompilationNodeId(episodeId) ||
        node.dependencies.length !== 1 ||
        node.dependencies[0] !== episodeFinalizationNodeId(sourceId) ||
        node.executor !== "local" ||
        node.resourceClass !== "project_writer"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "bgm.select_and_analyze") {
      const episodeId = node.scope.episodeId;
      if (
        sourceId === undefined ||
        episodeId === undefined ||
        node.id !== bgmAnalysisNodeId(episodeId) ||
        node.dependencies.length !== 1 ||
        node.dependencies[0] !== timelineCompilationNodeId(episodeId) ||
        node.executor !== "local" ||
        node.resourceClass !== "audio"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "bgm.rough_mix") {
      const episodeId = node.scope.episodeId;
      if (
        sourceId === undefined ||
        episodeId === undefined ||
        node.id !== bgmRoughMixNodeId(episodeId) ||
        node.dependencies.length !== 1 ||
        node.dependencies[0] !== bgmAnalysisNodeId(episodeId) ||
        node.executor !== "local" ||
        node.resourceClass !== "audio"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "storyboard.generate") {
      const episodeId = node.scope.episodeId;
      if (
        sourceId === undefined ||
        episodeId === undefined ||
        node.id !== storyboardGenerationNodeId(episodeId) ||
        !equalJson(node.dependencies, [
          charactersNodeId(sourceId),
          timelineCompilationNodeId(episodeId),
          bgmRoughMixNodeId(episodeId),
        ]) ||
        node.executor !== "agent" ||
        node.resourceClass !== "agent"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "storyboard.review") {
      const episodeId = node.scope.episodeId;
      if (
        sourceId === undefined ||
        episodeId === undefined ||
        node.id !== storyboardReviewNodeId(episodeId) ||
        !equalJson(node.dependencies, [
          storyboardGenerationNodeId(episodeId),
        ]) ||
        node.executor !== "human" ||
        node.resourceClass !== "human"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "prompts.compile") {
      const episodeId = node.scope.episodeId;
      if (
        sourceId === undefined ||
        episodeId === undefined ||
        node.id !== promptCompilationNodeId(episodeId) ||
        !equalJson(node.dependencies, [storyboardReviewNodeId(episodeId)]) ||
        node.executor !== "agent" ||
        node.resourceClass !== "agent"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "images.generate") {
      const episodeId = node.scope.episodeId;
      const shotId = node.scope.shotId;
      if (
        sourceId === undefined ||
        episodeId === undefined ||
        shotId === undefined ||
        node.id !== imageGenerationNodeId(episodeId, shotId) ||
        !equalJson(node.dependencies, [promptCompilationNodeId(episodeId)]) ||
        node.executor !== "external" ||
        node.resourceClass !== "chrome"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "images.select_default") {
      const episodeId = node.scope.episodeId;
      const shotId = node.scope.shotId;
      if (
        sourceId === undefined ||
        episodeId === undefined ||
        shotId === undefined ||
        node.id !== imageSelectionNodeId(episodeId, shotId) ||
        !equalJson(node.dependencies, [
          imageGenerationNodeId(episodeId, shotId),
        ]) ||
        node.executor !== "local" ||
        node.resourceClass !== "project_writer"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "timeline.compile_final") {
      const episodeId = node.scope.episodeId;
      const expectedDependencies =
        (sourceId === undefined || episodeId === undefined
          ? undefined
          : imageSelectionIdsBySourceAndEpisode
              .get(sourceId)
              ?.get(episodeId)) ?? [];
      if (
        sourceId === undefined ||
        episodeId === undefined ||
        node.scope.shotId !== undefined ||
        node.id !== finalTimelineNodeId(episodeId) ||
        expectedDependencies.length < 1 ||
        !equalJson(node.dependencies, expectedDependencies) ||
        node.executor !== "local" ||
        node.resourceClass !== "project_writer"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "video.render") {
      const episodeId = node.scope.episodeId;
      if (
        sourceId === undefined ||
        episodeId === undefined ||
        node.scope.shotId !== undefined ||
        node.id !== videoRenderNodeId(episodeId) ||
        !equalJson(node.dependencies, [finalTimelineNodeId(episodeId)]) ||
        node.executor !== "local" ||
        node.resourceClass !== "render"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    } else if (node.type === "delivery.package") {
      const episodeId = node.scope.episodeId;
      if (
        sourceId === undefined ||
        episodeId === undefined ||
        node.scope.shotId !== undefined ||
        node.id !== deliveryPackageNodeId(episodeId) ||
        !equalJson(node.dependencies, [videoRenderNodeId(episodeId)]) ||
        node.executor !== "local" ||
        node.resourceClass !== "project_writer"
      ) {
        throw new DagStateStoreProblem("dag_state.invalid");
      }
    }
  }
}

function assertAcyclic(nodes: readonly DagStateNode[]): void {
  const remainingDependencies = new Map<string, number>();
  const dependants = new Map<string, string[]>();
  for (const node of nodes) {
    remainingDependencies.set(node.id, node.dependencies.length);
    for (const dependency of node.dependencies) {
      const scopedDependants = dependants.get(dependency) ?? [];
      scopedDependants.push(node.id);
      dependants.set(dependency, scopedDependants);
    }
  }
  const ready = nodes
    .filter((node) => node.dependencies.length === 0)
    .map((node) => node.id);
  let visited = 0;
  for (let index = 0; index < ready.length; index += 1) {
    const nodeId = ready[index]!;
    visited += 1;
    for (const dependant of dependants.get(nodeId) ?? []) {
      const nextCount = (remainingDependencies.get(dependant) ?? 0) - 1;
      remainingDependencies.set(dependant, nextCount);
      if (nextCount === 0) {
        ready.push(dependant);
      }
    }
  }
  if (visited !== nodes.length) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function serializeDagState(value: unknown): string {
  const document = assertDagStateDocument(value);
  const serialized = `${JSON.stringify(sortKeys(document), null, 2)}\n`;
  if (Buffer.byteLength(serialized, "utf8") > maximumDagStateBytes) {
    throw new DagStateStoreProblem("dag_state.resource_limit");
  }
  return serialized;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => compareCodeUnits(left, right))
        .map(([key, child]) => [key, sortKeys(child)]),
    );
  }
  return value;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function assertProjectId(projectId: string): void {
  if (!/^project_[A-Za-z0-9_-]{1,153}$/u.test(projectId)) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertSourceId(sourceId: string): void {
  if (!/^source_[A-Za-z0-9_-]{1,153}$/u.test(sourceId)) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertEpisodeId(episodeId: string): void {
  if (!/^episode_[A-Za-z0-9_-]{1,152}$/u.test(episodeId)) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertShotId(shotId: string): void {
  if (!/^shot_[A-Za-z0-9][A-Za-z0-9._-]{0,154}$/u.test(shotId)) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertSha256(value: string): void {
  if (!/^[a-f0-9]{64}$/u.test(value)) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertInputHashes(value: Record<string, string>): void {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  const entries = Object.entries(value);
  if (
    entries.length === 0 ||
    entries.length > 64 ||
    entries.some(
      ([key, hash]) =>
        !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(key) ||
        !/^[a-f0-9]{64}$/u.test(hash),
    )
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertScriptAnalysisInputHashes(value: Record<string, string>): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== scriptAnalysisCacheInputKeys.length ||
    keys.some((key, index) => key !== scriptAnalysisCacheInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertCharacterDesignInputHashes(
  value: DagCharacterDesignInputHashes,
): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== characterDesignInputKeys.length ||
    keys.some((key, index) => key !== characterDesignInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertNarrationAlignmentInputHashes(
  value: DagNarrationAlignmentInputHashes,
): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== narrationAlignmentInputKeys.length ||
    keys.some((key, index) => key !== narrationAlignmentInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertNarrationAlignmentUpstreamAuthority(
  document: DagStateDocument,
  sourceId: string,
  inputHashes: DagNarrationAlignmentInputHashes,
): void {
  const analysis = scriptAnalysisNodeFor(document, sourceId);
  const narration = narrationSynthesisNode(document, sourceId);
  const lock = narrationLockNode(document, sourceId);
  if (
    analysis.status !== "succeeded" ||
    analysis.inputHashes.source_sha256 !== inputHashes.source_sha256 ||
    analysis.outputs.length !== 1 ||
    analysis.outputs[0]!.sha256 !== inputHashes.analysis_sha256 ||
    narration.status !== "succeeded" ||
    narration.inputHashes.source_sha256 !== inputHashes.source_sha256 ||
    narration.inputHashes.analysis_sha256 !== inputHashes.analysis_sha256 ||
    narration.inputHashes.narration_text_sha256 !==
      inputHashes.spoken_text_sha256 ||
    lock.status !== "succeeded" ||
    lock.outputs.length !== 1 ||
    lock.outputs[0]!.sha256 !== inputHashes.narration_master_sha256
  ) {
    throw new DagStateStoreProblem("dag_state.conflict");
  }
}

function assertEpisodeFinalizationInputHashes(
  value: DagEpisodeFinalizationInputHashes,
): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== episodeFinalizationInputKeys.length ||
    keys.some((key, index) => key !== episodeFinalizationInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertTimelineCompilationInputHashes(
  value: DagTimelineCompilationInputHashes,
): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== timelineCompilationInputKeys.length ||
    keys.some((key, index) => key !== timelineCompilationInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertBgmAnalysisInputHashes(value: DagBgmAnalysisInputHashes): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== bgmAnalysisInputKeys.length ||
    keys.some((key, index) => key !== bgmAnalysisInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertBgmAnalysisCheckpoint(
  value: unknown,
): asserts value is DagBgmAnalysisCheckpoint {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).sort(compareCodeUnits).join(",") !==
      "baselineAnalysisInputHashes,baselineBeatMapSha256,baselineProjectRevision,schemaVersion" ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== 1 ||
    !("baselineProjectRevision" in value) ||
    typeof value.baselineProjectRevision !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.baselineProjectRevision) ||
    !("baselineBeatMapSha256" in value) ||
    (value.baselineBeatMapSha256 !== null &&
      (typeof value.baselineBeatMapSha256 !== "string" ||
        !/^[a-f0-9]{64}$/u.test(value.baselineBeatMapSha256))) ||
    !("baselineAnalysisInputHashes" in value)
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  if (value.baselineAnalysisInputHashes !== null) {
    assertBgmAnalysisInputHashes(
      value.baselineAnalysisInputHashes as DagBgmAnalysisInputHashes,
    );
  }
}

function assertBgmRoughMixInputHashes(value: DagBgmRoughMixInputHashes): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== bgmRoughMixInputKeys.length ||
    keys.some((key, index) => key !== bgmRoughMixInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertBgmRoughMixCheckpoint(
  value: unknown,
): asserts value is DagBgmRoughMixCheckpoint {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).sort(compareCodeUnits).join(",") !==
      "baselineProjectRevision,baselineRoughMixSha256,schemaVersion" ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== 1 ||
    !("baselineProjectRevision" in value) ||
    typeof value.baselineProjectRevision !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.baselineProjectRevision) ||
    !("baselineRoughMixSha256" in value) ||
    (value.baselineRoughMixSha256 !== null &&
      (typeof value.baselineRoughMixSha256 !== "string" ||
        !/^[a-f0-9]{64}$/u.test(value.baselineRoughMixSha256)))
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertStoryboardInputHashes(value: DagStoryboardInputHashes): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== storyboardInputKeys.length ||
    keys.some((key, index) => key !== storyboardInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertStoryboardCheckpoint(
  value: unknown,
): asserts value is DagStoryboardCheckpoint {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).sort(compareCodeUnits).join(",") !==
      "baselineProjectRevision,roughMixSha256,schemaVersion" ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== 1 ||
    !("baselineProjectRevision" in value) ||
    typeof value.baselineProjectRevision !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.baselineProjectRevision) ||
    !("roughMixSha256" in value) ||
    typeof value.roughMixSha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.roughMixSha256)
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertPromptCompilationInputHashes(
  value: DagPromptCompilationInputHashes,
): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== promptCompilationInputKeys.length ||
    keys.some((key, index) => key !== promptCompilationInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertPromptCompilationCheckpoint(
  value: unknown,
): asserts value is DagPromptCompilationCheckpoint {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).sort(compareCodeUnits).join(",") !==
      "baselineProjectRevision,baselinePromptManifestSha256,schemaVersion" ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== 1 ||
    !("baselineProjectRevision" in value) ||
    typeof value.baselineProjectRevision !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.baselineProjectRevision) ||
    !("baselinePromptManifestSha256" in value) ||
    (value.baselinePromptManifestSha256 !== null &&
      (typeof value.baselinePromptManifestSha256 !== "string" ||
        !/^[a-f0-9]{64}$/u.test(value.baselinePromptManifestSha256)))
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertImageGenerationInputHashes(
  value: DagImageGenerationInputHashes,
): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== imageGenerationInputKeys.length ||
    keys.some((key, index) => key !== imageGenerationInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertImageSelectionInputHashes(
  value: DagImageSelectionInputHashes,
): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== imageSelectionInputKeys.length ||
    keys.some((key, index) => key !== imageSelectionInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertFinalTimelineInputHashes(
  value: DagFinalTimelineInputHashes,
): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== finalTimelineInputKeys.length ||
    keys.some((key, index) => key !== finalTimelineInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertVideoRenderInputHashes(value: DagVideoRenderInputHashes): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== videoRenderInputKeys.length ||
    keys.some((key, index) => key !== videoRenderInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertDeliveryInputHashes(value: DagDeliveryInputHashes): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== deliveryInputKeys.length ||
    keys.some((key, index) => key !== deliveryInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertVideoRenderCheckpoint(
  value: unknown,
): asserts value is DagVideoRenderCheckpoint {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  const checkpoint = value as Record<string, unknown>;
  if (
    Object.keys(checkpoint).sort(compareCodeUnits).join(",") !==
      "baselineProjectRevision,completedShotIntermediates,schemaVersion,target" ||
    checkpoint.schemaVersion !== 1 ||
    typeof checkpoint.baselineProjectRevision !== "string" ||
    !/^[a-f0-9]{64}$/u.test(checkpoint.baselineProjectRevision) ||
    !["preview", "final"].includes(checkpoint.target as string) ||
    !Array.isArray(checkpoint.completedShotIntermediates) ||
    checkpoint.completedShotIntermediates.length > 4_096
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  let previousShotId: string | undefined;
  for (const intermediate of checkpoint.completedShotIntermediates) {
    if (
      intermediate === null ||
      typeof intermediate !== "object" ||
      Array.isArray(intermediate) ||
      Object.getPrototypeOf(intermediate) !== Object.prototype
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    const record = intermediate as Record<string, unknown>;
    if (
      Object.keys(record).sort(compareCodeUnits).join(",") !==
        "artifactId,sha256,shotId" ||
      typeof record.shotId !== "string" ||
      typeof record.artifactId !== "string" ||
      !/^artifact_[A-Za-z0-9_-]{1,151}$/u.test(record.artifactId) ||
      typeof record.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(record.sha256)
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    assertShotId(record.shotId);
    if (
      previousShotId !== undefined &&
      compareCodeUnits(previousShotId, record.shotId) >= 0
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    previousShotId = record.shotId;
  }
}

function videoRenderCheckpointProgresses(
  previous: DagVideoRenderCheckpoint,
  next: DagVideoRenderCheckpoint,
): boolean {
  const nextByShotId = new Map(
    next.completedShotIntermediates.map((item) => [item.shotId, item]),
  );
  return previous.completedShotIntermediates.every((item) =>
    equalJson(nextByShotId.get(item.shotId), item),
  );
}

function assertImageGenerationCheckpoint(
  value: unknown,
  expectedShotId?: string,
  expectedInputHashes?: DagImageGenerationInputHashes,
): asserts value is DagImageGenerationCheckpoint {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort(compareCodeUnits).join(",");
  if (
    keys !==
      ("browser" in record
        ? "baselineProjectRevision,browser,generationInputSha256,promptManifestRevision,promptManifestSha256,schemaVersion,shotId"
        : "baselineProjectRevision,generationInputSha256,promptManifestRevision,promptManifestSha256,schemaVersion,shotId") ||
    record.schemaVersion !== 1 ||
    typeof record.baselineProjectRevision !== "string" ||
    !/^[a-f0-9]{64}$/u.test(record.baselineProjectRevision) ||
    !Number.isSafeInteger(record.promptManifestRevision) ||
    (record.promptManifestRevision as number) < 1 ||
    typeof record.promptManifestSha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(record.promptManifestSha256) ||
    typeof record.shotId !== "string" ||
    typeof record.generationInputSha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(record.generationInputSha256)
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  assertShotId(record.shotId);
  if (
    (expectedShotId !== undefined && record.shotId !== expectedShotId) ||
    (expectedInputHashes !== undefined &&
      record.generationInputSha256 !==
        expectedInputHashes.generation_input_sha256)
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  if ("browser" in record) {
    const browser = record.browser;
    if (
      browser === null ||
      typeof browser !== "object" ||
      Array.isArray(browser) ||
      Object.getPrototypeOf(browser) !== Object.prototype
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    const checkpoint = browser as Record<string, unknown>;
    const commonIsInvalid =
      checkpoint.adapterVersion !== "jimeng-browser/v1" ||
      checkpoint.shotId !== record.shotId ||
      checkpoint.generationInputSha256 !== record.generationInputSha256;
    const submittedIsValid =
      checkpoint.phase === "submitted" &&
      Object.keys(checkpoint).sort(compareCodeUnits).join(",") ===
        "adapterVersion,generationInputSha256,phase,shotId,submissionId" &&
      typeof checkpoint.submissionId === "string" &&
      /^submission_[A-Za-z0-9_-]{1,128}$/u.test(checkpoint.submissionId);
    const submittingIsValid =
      checkpoint.phase === "submitting" &&
      Object.keys(checkpoint).sort(compareCodeUnits).join(",") ===
        "adapterVersion,baselineSubmissionIds,generationInputSha256,phase,shotId,startedAt" &&
      validImageSubmissionBaseline(checkpoint.baselineSubmissionIds) &&
      validImageCheckpointTimestamp(checkpoint.startedAt);
    if (commonIsInvalid || (!submittedIsValid && !submittingIsValid)) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
  }
}

function validImageSubmissionBaseline(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 256 &&
    value.every(
      (id) =>
        typeof id === "string" && /^submission_[A-Za-z0-9_-]{1,128}$/u.test(id),
    ) &&
    new Set(value).size === value.length &&
    value.every((id, index) => index === 0 || value[index - 1]! < id)
  );
}

function validImageCheckpointTimestamp(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)
  ) {
    return false;
  }
  const parsed = new Date(value);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString() === value;
}

function validImageBrowserCheckpointTransition(
  previous: DagImageGenerationBrowserCheckpoint | undefined,
  next: DagImageGenerationBrowserCheckpoint | undefined,
): boolean {
  if (next === undefined) return false;
  if (previous === undefined || equalJson(previous, next)) return true;
  return (
    ((previous.phase === "submitting" && next.phase === "submitted") ||
      (previous.phase === "submitted" &&
        next.phase === "submitted" &&
        previous.submissionId !== next.submissionId)) &&
    next.phase === "submitted" &&
    previous.adapterVersion === next.adapterVersion &&
    previous.shotId === next.shotId &&
    previous.generationInputSha256 === next.generationInputSha256
  );
}

function assertCandidateImageOutputs(
  outputs: readonly DagArtifactOutput[],
  allowEmpty: boolean,
): void {
  if (
    !Array.isArray(outputs) ||
    outputs.length > 4 ||
    (!allowEmpty && outputs.length < 1) ||
    new Set(outputs.map(({ artifactId }) => artifactId)).size !== outputs.length
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  for (const output of outputs) {
    assertArtifactOutput(output);
    if (output.name !== "candidate_image") {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
  }
}

function assertImageSelectionOutput(output: DagArtifactOutput): void {
  assertArtifactOutput(output);
  if (output.name !== "image_selection") {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertFinalTimelineOutput(output: DagArtifactOutput): void {
  assertArtifactOutput(output);
  if (output.name !== "final_timeline") {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertVideoPreviewOutputs(
  outputs: readonly DagArtifactOutput[],
): void {
  assertNamedRenderOutputs(outputs, ["preview_mp4", "render_manifest"]);
}

function assertFinalVideoOutputs(outputs: readonly DagArtifactOutput[]): void {
  if (
    outputs.length < 1 ||
    outputs.length > 3 ||
    !outputs.some(({ name }) => name === "final_mp4") ||
    outputs.some(
      ({ name }) =>
        !["preview_mp4", "render_manifest", "final_mp4"].includes(name),
    ) ||
    new Set(outputs.map(({ name }) => name)).size !== outputs.length ||
    new Set(outputs.map(({ artifactId }) => artifactId)).size !== outputs.length
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  outputs.forEach(assertArtifactOutput);
}

function assertDeliveryOutputs(outputs: readonly DagArtifactOutput[]): void {
  if (
    outputs.length !== 2 ||
    !equalJson(outputs.map(({ name }) => name).sort(compareCodeUnits), [
      "delivery_bundle",
      "delivery_manifest",
    ]) ||
    new Set(outputs.map(({ artifactId }) => artifactId)).size !== 2
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  outputs.forEach(assertArtifactOutput);
}

function assertNamedRenderOutputs(
  outputs: readonly DagArtifactOutput[],
  expectedNames: readonly string[],
): void {
  if (
    outputs.length !== expectedNames.length ||
    !equalJson(
      outputs.map(({ name }) => name).sort(compareCodeUnits),
      [...expectedNames].sort(compareCodeUnits),
    ) ||
    new Set(outputs.map(({ artifactId }) => artifactId)).size !== outputs.length
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  outputs.forEach(assertArtifactOutput);
}

function assertImageGenerationProblem(problem: DagStateProblem): void {
  if (
    problem === null ||
    typeof problem !== "object" ||
    Array.isArray(problem) ||
    Object.getPrototypeOf(problem) !== Object.prototype ||
    typeof problem.code !== "string" ||
    !/^images\.[a-z0-9_.-]{1,120}$/u.test(problem.code) ||
    ![
      "images.problem.generationFailed.body",
      "images.problem.downloadFailed.body",
      "images.problem.providerBusy.body",
      "images.problem.resultIncomplete.body",
      "images.problem.resultTimeout.body",
      "images.problem.taskNotFound.body",
      "images.problem.pageChanged.body",
      "images.problem.resourceLimit.body",
      "images.problem.interrupted.body",
      "images.problem.retryLimit.body",
    ].includes(problem.messageKey) ||
    problem.severity !== "error" ||
    typeof problem.retryable !== "boolean" ||
    problem.detailsRedacted !== undefined
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertVideoRenderProblem(
  problem: DagStateProblem,
  status: "failed" | "cancelled",
): void {
  if (
    problem === null ||
    typeof problem !== "object" ||
    Array.isArray(problem) ||
    Object.getPrototypeOf(problem) !== Object.prototype ||
    typeof problem.code !== "string" ||
    !/^render\.[a-z0-9_.-]{1,120}$/u.test(problem.code) ||
    problem.messageKey !==
      (status === "failed" ? "render.failed" : "render.cancelled") ||
    problem.severity !== "error" ||
    typeof problem.retryable !== "boolean" ||
    problem.detailsRedacted !== undefined
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertDeliveryProblem(problem: DagStateProblem): void {
  if (
    problem === null ||
    typeof problem !== "object" ||
    Array.isArray(problem) ||
    Object.getPrototypeOf(problem) !== Object.prototype ||
    typeof problem.code !== "string" ||
    !/^delivery\.[a-z0-9_.-]{1,120}$/u.test(problem.code) ||
    problem.messageKey !== "delivery.failed" ||
    problem.severity !== "error" ||
    typeof problem.retryable !== "boolean" ||
    problem.detailsRedacted !== undefined
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertPromptManifestAuthority(
  document: DagStateDocument,
  sourceId: string,
  episodeId: string,
  promptManifestSha256: string,
): void {
  const prompt = document.nodes.find(
    ({ id }) => id === promptCompilationNodeId(episodeId),
  );
  if (
    prompt?.scope.sourceId !== sourceId ||
    prompt.status !== "succeeded" ||
    !prompt.outputs.some(
      ({ name, sha256 }) =>
        name === "prompt_manifest" && sha256 === promptManifestSha256,
    )
  ) {
    throw new DagStateStoreProblem("dag_state.conflict");
  }
}

function assertFinalTimelineAuthority(
  document: DagStateDocument,
  sourceId: string,
  episodeId: string,
  finalTimelineSha256: string,
): void {
  const timeline = document.nodes.find(
    ({ id }) => id === finalTimelineNodeId(episodeId),
  );
  if (
    timeline?.scope.sourceId !== sourceId ||
    timeline.status !== "succeeded" ||
    timeline.outputs.length !== 1 ||
    timeline.outputs[0]!.name !== "final_timeline" ||
    timeline.outputs[0]!.sha256 !== finalTimelineSha256
  ) {
    throw new DagStateStoreProblem("dag_state.conflict");
  }
}

function assertStoryboardProblem(
  problem: DagStateProblem,
  messageKey: "storyboard.failed" | "prompts.failed",
): void {
  if (
    problem === null ||
    typeof problem !== "object" ||
    Array.isArray(problem) ||
    Object.getPrototypeOf(problem) !== Object.prototype ||
    typeof problem.code !== "string" ||
    !/^[a-z][a-z0-9_.-]{0,127}$/u.test(problem.code) ||
    problem.messageKey !== messageKey ||
    problem.severity !== "error" ||
    typeof problem.retryable !== "boolean" ||
    problem.detailsRedacted !== undefined
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertStoryboardUpstreamAuthority(
  document: DagStateDocument,
  sourceId: string,
  episodeId: string,
  inputHashes: DagStoryboardInputHashes,
  roughMixSha256: string,
): void {
  const characters = characterDesignNode(document, sourceId);
  const timeline = timelineCompilationNodeFor(document, sourceId, episodeId);
  const beatMap = document.nodes.find(
    ({ id }) => id === bgmAnalysisNodeId(episodeId),
  );
  const roughMix = document.nodes.find(
    ({ id }) => id === bgmRoughMixNodeId(episodeId),
  );
  if (
    characters.status !== "succeeded" ||
    !characters.outputs.some(
      ({ name, sha256 }) =>
        name === "character_designs" &&
        sha256 === inputHashes.character_designs_sha256,
    ) ||
    timeline.status !== "succeeded" ||
    !timeline.outputs.some(
      ({ name, sha256 }) =>
        name === "base_timeline" && sha256 === inputHashes.timeline_sha256,
    ) ||
    beatMap?.status !== "succeeded" ||
    !beatMap.outputs.some(
      ({ name, sha256 }) =>
        name === "beat_map" && sha256 === inputHashes.beat_map_sha256,
    ) ||
    roughMix?.status !== "succeeded" ||
    !roughMix.outputs.some(
      ({ name, sha256 }) =>
        (name === "rough_mix" && sha256 === roughMixSha256) ||
        (name === "narration_master" &&
          sha256 === roughMixSha256 &&
          roughMix.inputHashes.narration_master_sha256 === roughMixSha256),
    )
  ) {
    throw new DagStateStoreProblem("dag_state.conflict");
  }
}

function storyboardUpstreamIsSucceeded(
  document: DagStateDocument,
  sourceId: string,
  episodeId: string,
): boolean {
  const characters = document.nodes.find(
    ({ id }) => id === charactersNodeId(sourceId),
  );
  const timeline = document.nodes.find(
    ({ id }) => id === timelineCompilationNodeId(episodeId),
  );
  const beatMap = document.nodes.find(
    ({ id }) => id === bgmAnalysisNodeId(episodeId),
  );
  const roughMix = document.nodes.find(
    ({ id }) => id === bgmRoughMixNodeId(episodeId),
  );
  return (
    characters?.status === "succeeded" &&
    characters.outputs.some(({ name }) => name === "character_designs") &&
    timeline?.status === "succeeded" &&
    timeline.outputs.some(({ name }) => name === "base_timeline") &&
    beatMap?.status === "succeeded" &&
    beatMap.outputs.some(({ name }) => name === "beat_map") &&
    roughMix?.status === "succeeded" &&
    roughMix.outputs.some(
      ({ name, sha256 }) =>
        name === "rough_mix" ||
        (name === "narration_master" &&
          sha256 === roughMix.inputHashes.narration_master_sha256),
    )
  );
}

function materializeReadyStoryboardLifecycles(
  document: DagStateDocument,
  nodes: DagStateNode[],
  sourceId: string,
  episodeIds: readonly string[] = [
    ...new Set(
      nodes.flatMap((node) =>
        node.type === "timeline.compile_base" &&
        node.scope.sourceId === sourceId &&
        node.scope.episodeId !== undefined
          ? [node.scope.episodeId]
          : [],
      ),
    ),
  ],
): DagStateNode[] {
  const projectedDocument = { ...document, nodes };
  const existingById = new Map(nodes.map((node) => [node.id, node]));
  const replacements = new Map<string, DagStateNode>();
  const additions: DagStateNode[] = [];
  for (const episodeId of episodeIds) {
    if (
      !storyboardUpstreamIsSucceeded(projectedDocument, sourceId, episodeId)
    ) {
      continue;
    }
    for (const lifecycleNode of [
      storyboardGenerationNode(document.projectId, sourceId, episodeId),
      storyboardReviewNode(document.projectId, sourceId, episodeId),
      promptCompilationNode(document.projectId, sourceId, episodeId),
    ]) {
      const existing = existingById.get(lifecycleNode.id);
      if (existing === undefined) {
        existingById.set(lifecycleNode.id, lifecycleNode);
        additions.push(lifecycleNode);
      } else if (
        existing.type === "storyboard.generate" &&
        isUntouchedPendingNode(existing)
      ) {
        replacements.set(existing.id, { ...existing, status: "ready" });
      }
    }
  }
  if (replacements.size === 0 && additions.length === 0) {
    return nodes;
  }
  return [
    ...nodes.map((node) => replacements.get(node.id) ?? node),
    ...additions,
  ];
}

function isUntouchedPendingNode(node: DagStateNode): boolean {
  return (
    node.status === "pending" &&
    node.attempts === 0 &&
    Object.keys(node.inputHashes).length === 0 &&
    node.outputs.length === 0 &&
    node.cacheKey === undefined &&
    node.startedAt === undefined &&
    node.finishedAt === undefined &&
    node.checkpoint === undefined &&
    node.problem === undefined
  );
}

function assertEpisodeStoryboardAuthority(
  authority: DagEpisodeStoryboardAuthority,
): void {
  if (
    authority === null ||
    typeof authority !== "object" ||
    Array.isArray(authority) ||
    Object.getPrototypeOf(authority) !== Object.prototype ||
    Object.keys(authority).sort(compareCodeUnits).join(",") !==
      "promptManifest,storyboard" ||
    authority.storyboard === null ||
    typeof authority.storyboard !== "object" ||
    Array.isArray(authority.storyboard) ||
    Object.keys(authority.storyboard).sort(compareCodeUnits).join(",") !==
      "approvalStatus,inputHashes,output,roughMixSha256"
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  assertStoryboardInputHashes(authority.storyboard.inputHashes);
  assertSha256(authority.storyboard.roughMixSha256);
  assertArtifactOutput(authority.storyboard.output);
  if (
    authority.storyboard.output.name !== "storyboard_shots" ||
    !["unapproved", "approved"].includes(authority.storyboard.approvalStatus)
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  if (authority.promptManifest !== null) {
    if (
      typeof authority.promptManifest !== "object" ||
      Array.isArray(authority.promptManifest) ||
      Object.keys(authority.promptManifest).sort(compareCodeUnits).join(",") !==
        "inputHashes,output"
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    assertPromptCompilationInputHashes(authority.promptManifest.inputHashes);
    assertArtifactOutput(authority.promptManifest.output);
    if (
      authority.storyboard.approvalStatus !== "approved" ||
      authority.promptManifest.output.name !== "prompt_manifest" ||
      authority.promptManifest.inputHashes.storyboard_sha256 !==
        authority.storyboard.output.sha256 ||
      authority.promptManifest.inputHashes.character_designs_sha256 !==
        authority.storyboard.inputHashes.character_designs_sha256
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
  }
}

function assertEpisodeBgmAuthority(authority: DagEpisodeBgmAuthority): void {
  if (
    authority === null ||
    typeof authority !== "object" ||
    Array.isArray(authority) ||
    Object.keys(authority).sort(compareCodeUnits).join(",") !==
      "analysis,roughMix" ||
    authority.analysis === null ||
    typeof authority.analysis !== "object" ||
    Object.keys(authority.analysis).sort(compareCodeUnits).join(",") !==
      "inputHashes,mixPlanSha256,output"
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  assertBgmAnalysisInputHashes(authority.analysis.inputHashes);
  assertSha256(authority.analysis.mixPlanSha256);
  assertArtifactOutput(authority.analysis.output);
  if (authority.analysis.output.name !== "beat_map") {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  if (authority.roughMix !== null) {
    assertBgmRoughMixInputHashes(authority.roughMix.inputHashes);
    assertArtifactOutput(authority.roughMix.output);
    if (
      !["rough_mix", "narration_master"].includes(
        authority.roughMix.output.name,
      ) ||
      (authority.roughMix.output.name === "narration_master" &&
        authority.roughMix.output.sha256 !==
          authority.roughMix.inputHashes.narration_master_sha256) ||
      authority.roughMix.inputHashes.timeline_sha256 !==
        authority.analysis.inputHashes.timeline_sha256 ||
      authority.roughMix.inputHashes.narration_master_sha256 !==
        authority.analysis.inputHashes.narration_master_sha256 ||
      authority.roughMix.inputHashes.beat_map_sha256 !==
        authority.analysis.output.sha256 ||
      authority.roughMix.inputHashes.mix_plan_sha256 !==
        authority.analysis.mixPlanSha256
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
  }
}

function assertFinalizedEpisodes(
  episodes: readonly DagFinalizedEpisode[],
): void {
  if (!Array.isArray(episodes) || episodes.length === 0) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  const episodeIds = new Set<string>();
  const artifactIds = new Set<string>();
  const outputHashes = new Set<string>();
  for (const episode of episodes) {
    if (
      episode === null ||
      typeof episode !== "object" ||
      Array.isArray(episode) ||
      Object.getPrototypeOf(episode) !== Object.prototype ||
      Object.keys(episode).sort(compareCodeUnits).join(",") !==
        "episodeId,output"
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    assertEpisodeId(episode.episodeId);
    assertArtifactOutput(episode.output);
    if (
      episode.output.name !== "episode_manifest" ||
      episodeIds.has(episode.episodeId) ||
      artifactIds.has(episode.output.artifactId) ||
      outputHashes.has(episode.output.sha256)
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    episodeIds.add(episode.episodeId);
    artifactIds.add(episode.output.artifactId);
    outputHashes.add(episode.output.sha256);
  }
}

function assertEpisodeTimelineAuthority(
  authority: DagEpisodeTimelineAuthority,
): void {
  if (
    authority === null ||
    typeof authority !== "object" ||
    Array.isArray(authority) ||
    authority.alignment === null ||
    typeof authority.alignment !== "object" ||
    authority.finalization === null ||
    typeof authority.finalization !== "object" ||
    !Array.isArray(authority.finalization.episodes) ||
    authority.finalization.episodes.length === 0
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  assertNarrationAlignmentInputHashes(authority.alignment.inputHashes);
  assertArtifactOutput(authority.alignment.output);
  assertEpisodeFinalizationInputHashes(authority.finalization.inputHashes);
  if (authority.alignment.output.name !== "aligned_narration_segments") {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  assertFinalizedEpisodes(
    authority.finalization.episodes.map(({ episodeId, output }) => ({
      episodeId,
      output,
    })),
  );
  if (
    authority.finalization.inputHashes.source_sha256 !==
      authority.alignment.inputHashes.source_sha256 ||
    authority.finalization.inputHashes.analysis_sha256 !==
      authority.alignment.inputHashes.analysis_sha256 ||
    authority.finalization.inputHashes.narration_alignment_sha256 !==
      authority.alignment.output.sha256 ||
    authority.finalization.inputHashes.narration_master_sha256 !==
      authority.alignment.inputHashes.narration_master_sha256
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  for (const episode of authority.finalization.episodes) {
    if (
      episode.timeline === null ||
      typeof episode.timeline !== "object" ||
      Array.isArray(episode.timeline)
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    assertTimelineCompilationInputHashes(episode.timeline.inputHashes);
    assertTimelineCompilationOutputs(episode.timeline.outputs);
    if (
      episode.timeline.inputHashes.episode_sha256 !== episode.output.sha256 ||
      episode.timeline.inputHashes.narration_alignment_sha256 !==
        authority.alignment.output.sha256 ||
      episode.timeline.inputHashes.narration_master_sha256 !==
        authority.alignment.inputHashes.narration_master_sha256
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
  }
}

function assertTimelineCompilationOutputs(
  outputs: readonly DagArtifactOutput[],
): void {
  if (!Array.isArray(outputs) || outputs.length !== 2) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  outputs.forEach(assertArtifactOutput);
  if (
    outputs[0]!.name !== "base_timeline" ||
    outputs[1]!.name !== "srt" ||
    outputs[0]!.artifactId === outputs[1]!.artifactId ||
    outputs[0]!.sha256 === outputs[1]!.sha256
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertScriptAnalysisInvalidationSources(
  sources: readonly DagScriptAnalysisInvalidationSource[],
): void {
  if (!Array.isArray(sources)) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  const sourceIds = new Set<string>();
  for (const source of sources) {
    if (
      source === null ||
      typeof source !== "object" ||
      Array.isArray(source) ||
      Object.getPrototypeOf(source) !== Object.prototype ||
      sourceIds.has(source.sourceId)
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    assertSourceId(source.sourceId);
    assertSha256(source.sourceHash);
    sourceIds.add(source.sourceId);
  }
}

function assertScriptAnalysisFreshnessReconciliation(
  value: DagScriptAnalysisFreshnessReconciliation,
): void {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  assertScriptAnalysisInvalidationSources(value.staleSources);
  if (!Array.isArray(value.localResumeSources)) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  const sourceIds = new Set(value.staleSources.map(({ sourceId }) => sourceId));
  for (const source of value.localResumeSources) {
    if (
      source === null ||
      typeof source !== "object" ||
      Array.isArray(source) ||
      Object.getPrototypeOf(source) !== Object.prototype ||
      sourceIds.has(source.sourceId)
    ) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    assertSourceId(source.sourceId);
    assertSha256(source.sourceHash);
    assertSha256(source.artifactSha256);
    sourceIds.add(source.sourceId);
  }
}

function assertNarrationInvalidationInputHashes(
  value: DagNarrationInvalidationInputHashes,
): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== narrationInvalidationInputKeys.length ||
    keys.some((key, index) => key !== narrationInvalidationInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertNarrationGenerationInputHashes(
  value: DagNarrationGenerationInputHashes,
): void {
  assertInputHashes(value);
  const keys = Object.keys(value).sort(compareCodeUnits);
  if (
    keys.length !== narrationGenerationInputKeys.length ||
    keys.some((key, index) => key !== narrationGenerationInputKeys[index])
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertNarrationCheckpointMatchesInput(
  checkpoint: NarrationGenerationCheckpoint,
  inputHashes: DagNarrationGenerationInputHashes,
): void {
  const validated = validateNarrationCheckpoint(checkpoint);
  if (
    validated.sourceSha256 !== inputHashes.source_sha256 ||
    validated.analysisSha256 !== inputHashes.analysis_sha256 ||
    validated.spokenTextSha256 !== inputHashes.narration_text_sha256 ||
    validated.configurationSha256 !== inputHashes.narration_configuration_sha256
  ) {
    throw new DagStateStoreProblem("dag_state.conflict");
  }
}

function validateNarrationCheckpoint(
  value: unknown,
): NarrationGenerationCheckpoint {
  try {
    return assertNarrationGenerationCheckpoint(value);
  } catch {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertScriptAnalysisProblem(problem: DagStateProblem): void {
  const expectedMessageKey =
    problem !== null &&
    typeof problem === "object" &&
    typeof problem.code === "string"
      ? scriptAnalysisProblemMessageKeys.get(problem.code)
      : undefined;
  if (
    problem === null ||
    typeof problem !== "object" ||
    Array.isArray(problem) ||
    Object.getPrototypeOf(problem) !== Object.prototype ||
    !equalJson(Object.keys(problem).sort(compareCodeUnits), [
      "code",
      "messageKey",
      "retryable",
      "severity",
    ]) ||
    expectedMessageKey === undefined ||
    typeof problem.messageKey !== "string" ||
    expectedMessageKey !== problem.messageKey ||
    problem.severity !== "error" ||
    typeof problem.retryable !== "boolean"
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertScriptAnalysisCancellationProblem(
  problem: DagStateProblem,
): void {
  assertScriptAnalysisProblem(problem);
  if (problem.code !== "agent.batch_cancelled" || problem.retryable) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertEpisodeTimelineCompilationProblem(
  problem: DagStateProblem,
): void {
  if (
    problem === null ||
    typeof problem !== "object" ||
    Array.isArray(problem) ||
    Object.getPrototypeOf(problem) !== Object.prototype ||
    !equalJson(Object.keys(problem).sort(compareCodeUnits), [
      "code",
      "messageKey",
      "retryable",
      "severity",
    ]) ||
    typeof problem.code !== "string" ||
    !/^[a-z][a-z0-9_.-]{0,127}$/u.test(problem.code) ||
    problem.messageKey !== "episode_timeline.compile_failed" ||
    problem.severity !== "error" ||
    typeof problem.retryable !== "boolean"
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertBgmExecutionProblem(
  problem: DagStateProblem,
  messageKey:
    | "rhythm.problem.analysisFailed.body"
    | "rhythm.problem.roughMixFailed.body"
    | "rhythm.problem.resourceLimit.body",
): void {
  if (
    problem === null ||
    typeof problem !== "object" ||
    Array.isArray(problem) ||
    Object.getPrototypeOf(problem) !== Object.prototype ||
    !equalJson(Object.keys(problem).sort(compareCodeUnits), [
      "code",
      "messageKey",
      "retryable",
      "severity",
    ]) ||
    typeof problem.code !== "string" ||
    !/^bgm\.[a-z0-9_]{1,96}$/u.test(problem.code) ||
    problem.messageKey !== messageKey ||
    problem.severity !== "error" ||
    typeof problem.retryable !== "boolean"
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertEpisodeTimelineCompilationCheckpoint(
  value: unknown,
): asserts value is DagEpisodeTimelineCompilationCheckpoint {
  const expectedKeys = [
    "baselineAuthoritySha256",
    "baselineProjectRevision",
    "schemaVersion",
  ];
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    !equalJson(
      Object.keys(value).sort(compareCodeUnits),
      ("previousTerminalProblem" in value
        ? [...expectedKeys, "previousTerminalProblem"]
        : expectedKeys
      ).sort(compareCodeUnits),
    ) ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== 1 ||
    !("baselineProjectRevision" in value) ||
    typeof value.baselineProjectRevision !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.baselineProjectRevision) ||
    !("baselineAuthoritySha256" in value) ||
    typeof value.baselineAuthoritySha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.baselineAuthoritySha256)
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  if ("previousTerminalProblem" in value) {
    assertEpisodeTimelineCompilationProblem(
      value.previousTerminalProblem as DagStateProblem,
    );
  }
}

function episodeTimelineCompilationCheckpointMatches(
  persisted: unknown,
  expected: DagEpisodeTimelineCompilationCheckpoint,
): boolean {
  assertEpisodeTimelineCompilationCheckpoint(persisted);
  return (
    persisted.schemaVersion === expected.schemaVersion &&
    persisted.baselineProjectRevision === expected.baselineProjectRevision &&
    persisted.baselineAuthoritySha256 === expected.baselineAuthoritySha256 &&
    (expected.previousTerminalProblem === undefined ||
      equalJson(
        persisted.previousTerminalProblem,
        expected.previousTerminalProblem,
      ))
  );
}

function assertNarrationProblem(
  problem: DagStateProblem,
  status: "failed" | "cancelled",
): void {
  const expectedMessageKey =
    status === "cancelled" ? "narration.cancelled" : "narration.failed";
  if (
    problem === null ||
    typeof problem !== "object" ||
    Array.isArray(problem) ||
    Object.getPrototypeOf(problem) !== Object.prototype ||
    !equalJson(Object.keys(problem).sort(compareCodeUnits), [
      "code",
      "messageKey",
      "retryable",
      "severity",
    ]) ||
    typeof problem.code !== "string" ||
    !/^narration\.[a-z0-9_]{1,96}$/u.test(problem.code) ||
    problem.messageKey !== expectedMessageKey ||
    problem.severity !== "error" ||
    typeof problem.retryable !== "boolean"
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertCharacterDesignProblem(problem: DagStateProblem): void {
  if (
    problem === null ||
    typeof problem !== "object" ||
    Array.isArray(problem) ||
    Object.getPrototypeOf(problem) !== Object.prototype ||
    typeof problem.code !== "string" ||
    !/^[a-z][a-z0-9_.-]{0,127}$/u.test(problem.code) ||
    ![
      "character_designs.failed",
      "character_designs.invalid",
      "character_designs.resource_limit",
      "character_designs.cancelled",
    ].includes(problem.messageKey) ||
    problem.severity !== "error" ||
    typeof problem.retryable !== "boolean" ||
    problem.detailsRedacted !== undefined
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertArtifactOutput(output: DagArtifactOutput): void {
  if (
    output === null ||
    typeof output !== "object" ||
    Object.keys(output).length !== 3 ||
    typeof output.name !== "string" ||
    !/^artifact_[A-Za-z0-9_-]+$/u.test(output.artifactId) ||
    !/^[a-f0-9]{64}$/u.test(output.sha256)
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function withoutDerivedExecutionState(node: DagStateNode): DagStateNode {
  const {
    cacheKey: _cacheKey,
    startedAt: _startedAt,
    finishedAt: _finishedAt,
    checkpoint: _checkpoint,
    problem: _problem,
    ...base
  } = node;
  const {
    [localResumeArtifactSha256InputKey]: _localResumeArtifactSha256,
    ...inputHashes
  } = base.inputHashes;
  return { ...base, inputHashes };
}

function resetReconciledNode(
  node: DagStateNode,
  status: "pending" | "ready",
): DagStateNode {
  const base = withoutDerivedExecutionState(node);
  return {
    ...base,
    status,
    inputHashes: {},
    outputs: [],
  };
}

function staleReconciledNode(node: DagStateNode): DagStateNode {
  const base = withoutDerivedExecutionState(node);
  return {
    ...base,
    status: "stale",
    inputHashes: {},
    outputs: [],
  };
}

function retiredImageGenerationCheckpoint(
  node: Readonly<DagStateNode>,
  retiredAt: string,
): DagRetiredImageGenerationCheckpoint | null {
  if (
    node.type !== "images.generate" ||
    node.scope.sourceId === undefined ||
    node.scope.episodeId === undefined ||
    node.scope.shotId === undefined ||
    node.checkpoint === undefined
  ) {
    return null;
  }
  const inputHashes = node.inputHashes as DagImageGenerationInputHashes;
  assertImageGenerationInputHashes(inputHashes);
  assertImageGenerationCheckpoint(
    node.checkpoint,
    node.scope.shotId,
    inputHashes,
  );
  const checkpoint = node.checkpoint as DagImageGenerationCheckpoint;
  if (checkpoint.browser === undefined) return null;
  const retiredCheckpoint: DagRetiredImageGenerationCheckpoint = {
    id: retiredImageGenerationCheckpointId(node.id, inputHashes, checkpoint),
    nodeId: node.id,
    sourceId: node.scope.sourceId,
    episodeId: node.scope.episodeId,
    shotId: node.scope.shotId,
    retiredAt,
    reason: "checkpoint_replaced",
    inputHashes: structuredClone(inputHashes),
    checkpoint: structuredClone(
      checkpoint,
    ) as DagRetiredImageGenerationCheckpoint["checkpoint"],
  };
  return retiredCheckpoint;
}

function retiredImageGenerationCheckpointId(
  nodeId: string,
  inputHashes: Readonly<DagImageGenerationInputHashes>,
  checkpoint: Readonly<DagImageGenerationCheckpoint>,
): string {
  return `retired_image_submission_${hashCanonical({
    nodeId,
    inputHashes,
    checkpoint,
  }).slice(0, 32)}`;
}

function reconcileSucceededNode(
  node: DagStateNode,
  inputHashes: Readonly<Record<string, string>>,
  outputs: readonly DagArtifactOutput[],
  finishedAt: string,
  bindOutputsToCacheKey: boolean,
  cacheVersion?: number,
): DagStateNode {
  if (
    node.status === "succeeded" &&
    equalJson(node.inputHashes, inputHashes) &&
    equalJson(node.outputs, outputs) &&
    (cacheVersion === undefined || node.version === cacheVersion)
  ) {
    return node;
  }
  const base = withoutDerivedExecutionState(node);
  return {
    ...base,
    ...(cacheVersion === undefined ? {} : { version: cacheVersion }),
    status: "succeeded",
    inputHashes: { ...inputHashes },
    cacheKey: hashCanonical(
      bindOutputsToCacheKey
        ? {
            ...(cacheVersion === undefined ? {} : { version: cacheVersion }),
            inputHashes,
            outputs,
          }
        : inputHashes,
    ),
    outputs: outputs.map((output) => ({ ...output })),
    attempts: Math.max(1, node.attempts),
    startedAt: node.startedAt ?? finishedAt,
    finishedAt,
  };
}

function equalJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(sortKeys(left)) === JSON.stringify(sortKeys(right));
}

function hashCanonical(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(sortKeys(value)))
    .digest("hex");
}

function terminalTimestamp(now: string, startedAt: string): string {
  return Date.parse(now) >= Date.parse(startedAt) ? now : startedAt;
}

function transitiveDependants(
  nodes: readonly DagStateNode[],
  rootNodeId: string,
): Set<string> {
  return transitiveDependantsFromRoots(indexDagNodes(nodes).dependantsById, [
    rootNodeId,
  ]);
}

function transitiveDependantsFromRoots(
  dependantsById: ReadonlyMap<string, readonly string[]>,
  rootNodeIds: readonly string[],
): Set<string> {
  const affected = new Set(rootNodeIds);
  const queue = [...rootNodeIds];
  for (let index = 0; index < queue.length; index += 1) {
    for (const dependant of dependantsById.get(queue[index]!) ?? []) {
      if (!affected.has(dependant)) {
        affected.add(dependant);
        queue.push(dependant);
      }
    }
  }
  return affected;
}

interface DagNodeIndex {
  nodeById: ReadonlyMap<string, DagStateNode>;
  dependantsById: ReadonlyMap<string, readonly string[]>;
  dependencyCount: number;
}

function indexDagNodes(nodes: readonly DagStateNode[]): DagNodeIndex {
  const nodeById = new Map<string, DagStateNode>();
  const dependantsById = new Map<string, string[]>();
  let dependencyCount = 0;
  for (const node of nodes) {
    nodeById.set(node.id, node);
    for (const dependency of node.dependencies) {
      const dependants = dependantsById.get(dependency) ?? [];
      dependants.push(node.id);
      dependantsById.set(dependency, dependants);
      dependencyCount += 1;
    }
  }
  return { nodeById, dependantsById, dependencyCount };
}

function replaceAndStaleTransitiveNodes(
  nodes: readonly DagStateNode[],
  desiredById: ReadonlyMap<string, DagStateNode>,
  nodeIndex: DagNodeIndex = indexDagNodes(nodes),
): DagStateNode[] {
  const affectedNodeIds = new Set<string>();
  const queue: string[] = [];
  for (const [nodeId, desired] of desiredById) {
    const current = nodeIndex.nodeById.get(nodeId);
    if (current !== undefined && equalJson(current, desired)) {
      continue;
    }
    if (!affectedNodeIds.has(nodeId)) {
      affectedNodeIds.add(nodeId);
      queue.push(nodeId);
    }
  }
  for (let index = 0; index < queue.length; index += 1) {
    for (const dependant of nodeIndex.dependantsById.get(queue[index]!) ?? []) {
      if (!affectedNodeIds.has(dependant)) {
        affectedNodeIds.add(dependant);
        queue.push(dependant);
      }
    }
  }
  const found = new Set<string>();
  const next = nodes.map((node): DagStateNode => {
    const desired = desiredById.get(node.id);
    if (desired !== undefined) {
      found.add(node.id);
      return desired;
    }
    return affectedNodeIds.has(node.id) ? staleReconciledNode(node) : node;
  });
  for (const [nodeId, desired] of desiredById) {
    if (!found.has(nodeId)) {
      next.push(desired);
    }
  }
  return next;
}

function storyboardApprovalInteraction(
  nodeId: string,
  createdAt: string,
): DagPendingInteraction {
  const episodeId = nodeId.slice("node_storyboard_review_".length);
  return {
    id: `interaction_storyboard_approval_${episodeId}`,
    nodeId,
    kind: "approval",
    titleKey: "storyboard.approval.title",
    messageKey: "storyboard.approval.message",
    createdAt,
    actions: [
      {
        id: "approve",
        labelKey: "storyboard.approval.approve",
        role: "default",
      },
    ],
  };
}

function imageGenerationInteraction(
  nodeId: string,
  reason: "login_required" | "verification_required" | "recovery_required",
  createdAt: string,
): DagPendingInteraction {
  return {
    id: `interaction_browser_takeover_${createHash("sha256")
      .update(nodeId)
      .digest("hex")
      .slice(0, 24)}`,
    nodeId,
    kind: "browser_takeover",
    titleKey: "browser.verification.title",
    messageKey: "browser.verification.body",
    createdAt,
    formSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        reason: { const: reason },
      },
    },
    actions: [
      {
        id: "continue",
        labelKey: "browser.verification.done",
        role: "default",
      },
    ],
  };
}

function nextRevision(revision: number): number {
  if (!Number.isSafeInteger(revision) || revision >= Number.MAX_SAFE_INTEGER) {
    throw new DagStateStoreProblem("dag_state.resource_limit");
  }
  return revision + 1;
}

function analysisNodeId(sourceId: string): string {
  return `node_script_analyze_${sourceId}`;
}

function scriptAnalysisNodeFor(
  document: DagStateDocument,
  sourceId: string,
): DagStateNode {
  const node = document.nodes.find(
    (candidate) =>
      candidate.type === "script.analyze" &&
      candidate.scope.sourceId === sourceId,
  );
  if (node === undefined) {
    throw new DagStateStoreProblem("dag_state.not_found");
  }
  return node;
}

function characterDesignNode(
  document: DagStateDocument,
  sourceId: string,
): DagStateNode {
  const node = document.nodes.find(
    (candidate) =>
      candidate.type === "characters.extract" &&
      candidate.scope.sourceId === sourceId,
  );
  if (node === undefined) {
    throw new DagStateStoreProblem("dag_state.not_found");
  }
  return node;
}

function assertCharacterDesignAnalysisAuthority(
  analysis: DagStateNode,
  inputHashes: DagCharacterDesignInputHashes,
): void {
  if (
    analysis.status !== "succeeded" ||
    analysis.inputHashes.source_sha256 !== inputHashes.source_sha256 ||
    analysis.outputs.length !== 1 ||
    analysis.outputs[0]!.sha256 !== inputHashes.analysis_sha256
  ) {
    throw new DagStateStoreProblem("dag_state.conflict");
  }
}

function charactersNodeId(sourceId: string): string {
  return `node_characters_extract_${sourceId}`;
}

function narrationNodeId(sourceId: string): string {
  return `node_narration_synthesize_${sourceId}`;
}

function narrationLockNodeId(sourceId: string): string {
  return `node_narration_lock_${sourceId}`;
}

function narrationAlignmentNodeId(sourceId: string): string {
  return `node_narration_align_${sourceId}`;
}

function episodeFinalizationNodeId(sourceId: string): string {
  return `node_episodes_finalize_${sourceId}`;
}

function timelineCompilationNodeId(episodeId: string): string {
  return `node_timeline_compile_base_${episodeId}`;
}

function bgmAnalysisNodeId(episodeId: string): string {
  return `node_bgm_select_and_analyze_${episodeId}`;
}

function bgmRoughMixNodeId(episodeId: string): string {
  return `node_bgm_rough_mix_${episodeId}`;
}

function storyboardGenerationNodeId(episodeId: string): string {
  return `node_storyboard_generate_${episodeId}`;
}

function storyboardReviewNodeId(episodeId: string): string {
  return `node_storyboard_review_${episodeId}`;
}

function promptCompilationNodeId(episodeId: string): string {
  return `node_prompts_compile_${episodeId}`;
}

function imageGenerationNodeId(episodeId: string, shotId: string): string {
  return `node_images_generate_${episodeId}_${shotId}`;
}

function imageSelectionNodeId(episodeId: string, shotId: string): string {
  return `node_images_select_${episodeId}_${shotId}`;
}

function finalTimelineNodeId(episodeId: string): string {
  return `node_timeline_compile_final_${episodeId}`;
}

function videoRenderNodeId(episodeId: string): string {
  return `node_video_render_${episodeId}`;
}

function deliveryPackageNodeId(episodeId: string): string {
  return `node_delivery_package_${episodeId}`;
}

function narrationAlignmentNode(
  projectId: string,
  sourceId: string,
  status: "pending" | "ready",
): DagStateNode {
  return {
    id: narrationAlignmentNodeId(sourceId),
    type: "narration.align",
    version: 1,
    scope: { projectId, sourceId },
    dependencies: [narrationLockNodeId(sourceId)],
    status,
    executor: "local",
    resourceClass: "audio",
    inputHashes: {},
    outputs: [],
    attempts: 0,
    maxAttempts: 3,
  };
}

function episodeFinalizationNode(
  projectId: string,
  sourceId: string,
  status: "pending" | "ready",
): DagStateNode {
  return {
    id: episodeFinalizationNodeId(sourceId),
    type: "episodes.finalize",
    version: 1,
    scope: { projectId, sourceId },
    dependencies: [
      analysisNodeId(sourceId),
      narrationAlignmentNodeId(sourceId),
    ],
    status,
    executor: "local",
    resourceClass: "project_writer",
    inputHashes: {},
    outputs: [],
    attempts: 0,
    maxAttempts: 3,
  };
}

function timelineCompilationNode(
  projectId: string,
  sourceId: string,
  episodeId: string,
  episodeSha256: string,
): DagStateNode {
  return {
    id: timelineCompilationNodeId(episodeId),
    type: "timeline.compile_base",
    version: 1,
    scope: { projectId, sourceId, episodeId },
    dependencies: [episodeFinalizationNodeId(sourceId)],
    status: "ready",
    executor: "local",
    resourceClass: "project_writer",
    inputHashes: { episode_sha256: episodeSha256 },
    outputs: [],
    attempts: 0,
    maxAttempts: 3,
  };
}

function bgmAnalysisNode(
  projectId: string,
  sourceId: string,
  episodeId: string,
): DagStateNode {
  return {
    id: bgmAnalysisNodeId(episodeId),
    type: "bgm.select_and_analyze",
    version: 1,
    scope: { projectId, sourceId, episodeId },
    dependencies: [timelineCompilationNodeId(episodeId)],
    status: "ready",
    executor: "local",
    resourceClass: "audio",
    inputHashes: {},
    outputs: [],
    attempts: 0,
    maxAttempts: 3,
  };
}

function bgmRoughMixNode(
  projectId: string,
  sourceId: string,
  episodeId: string,
): DagStateNode {
  return {
    id: bgmRoughMixNodeId(episodeId),
    type: "bgm.rough_mix",
    version: BGM_ROUGH_MIX_NODE_VERSION,
    scope: { projectId, sourceId, episodeId },
    dependencies: [bgmAnalysisNodeId(episodeId)],
    status: "pending",
    executor: "local",
    resourceClass: "audio",
    inputHashes: {},
    outputs: [],
    attempts: 0,
    maxAttempts: 3,
  };
}

function storyboardGenerationNode(
  projectId: string,
  sourceId: string,
  episodeId: string,
): DagStateNode {
  return {
    id: storyboardGenerationNodeId(episodeId),
    type: "storyboard.generate",
    version: 1,
    scope: { projectId, sourceId, episodeId },
    dependencies: [
      charactersNodeId(sourceId),
      timelineCompilationNodeId(episodeId),
      bgmRoughMixNodeId(episodeId),
    ],
    status: "ready",
    executor: "agent",
    resourceClass: "agent",
    inputHashes: {},
    outputs: [],
    attempts: 0,
    maxAttempts: 10_000,
  };
}

function storyboardReviewNode(
  projectId: string,
  sourceId: string,
  episodeId: string,
): DagStateNode {
  return {
    id: storyboardReviewNodeId(episodeId),
    type: "storyboard.review",
    version: 1,
    scope: { projectId, sourceId, episodeId },
    dependencies: [storyboardGenerationNodeId(episodeId)],
    status: "pending",
    executor: "human",
    resourceClass: "human",
    inputHashes: {},
    outputs: [],
    attempts: 0,
    maxAttempts: 1,
  };
}

function promptCompilationNode(
  projectId: string,
  sourceId: string,
  episodeId: string,
): DagStateNode {
  return {
    id: promptCompilationNodeId(episodeId),
    type: "prompts.compile",
    version: 1,
    scope: { projectId, sourceId, episodeId },
    dependencies: [storyboardReviewNodeId(episodeId)],
    status: "pending",
    executor: "agent",
    resourceClass: "agent",
    inputHashes: {},
    outputs: [],
    attempts: 0,
    maxAttempts: 3,
  };
}

function imageGenerationNode(
  projectId: string,
  sourceId: string,
  episodeId: string,
  shotId: string,
): DagStateNode {
  return {
    id: imageGenerationNodeId(episodeId, shotId),
    type: "images.generate",
    version: 1,
    scope: { projectId, sourceId, episodeId, shotId },
    dependencies: [promptCompilationNodeId(episodeId)],
    status: "ready",
    executor: "external",
    resourceClass: "chrome",
    inputHashes: {},
    outputs: [],
    attempts: 0,
    maxAttempts: 3,
  };
}

function imageSelectionNode(
  projectId: string,
  sourceId: string,
  episodeId: string,
  shotId: string,
): DagStateNode {
  return {
    id: imageSelectionNodeId(episodeId, shotId),
    type: "images.select_default",
    version: 1,
    scope: { projectId, sourceId, episodeId, shotId },
    dependencies: [imageGenerationNodeId(episodeId, shotId)],
    status: "pending",
    executor: "local",
    resourceClass: "project_writer",
    inputHashes: {},
    outputs: [],
    attempts: 0,
    maxAttempts: 1,
  };
}

function finalTimelineNode(
  projectId: string,
  sourceId: string,
  episodeId: string,
  dependencies: readonly string[],
): DagStateNode {
  return {
    id: finalTimelineNodeId(episodeId),
    type: "timeline.compile_final",
    version: 1,
    scope: { projectId, sourceId, episodeId },
    dependencies: [...dependencies],
    status: "pending",
    executor: "local",
    resourceClass: "project_writer",
    inputHashes: {},
    outputs: [],
    attempts: 0,
    maxAttempts: 3,
  };
}

function videoRenderNode(
  projectId: string,
  sourceId: string,
  episodeId: string,
): DagStateNode {
  return {
    id: videoRenderNodeId(episodeId),
    type: "video.render",
    version: 1,
    scope: { projectId, sourceId, episodeId },
    dependencies: [finalTimelineNodeId(episodeId)],
    status: "pending",
    executor: "local",
    resourceClass: "render",
    inputHashes: {},
    outputs: [],
    attempts: 0,
    maxAttempts: 3,
  };
}

function deliveryPackageNode(
  projectId: string,
  sourceId: string,
  episodeId: string,
  status: "pending" | "ready",
): DagStateNode {
  return {
    id: deliveryPackageNodeId(episodeId),
    type: "delivery.package",
    version: 1,
    scope: { projectId, sourceId, episodeId },
    dependencies: [videoRenderNodeId(episodeId)],
    status,
    executor: "local",
    resourceClass: "project_writer",
    inputHashes: {},
    outputs: [],
    attempts: 0,
    maxAttempts: 3,
  };
}

function imageGenerationNodeFor(
  document: DagStateDocument,
  sourceId: string,
  episodeId: string,
  shotId: string,
  nodeById?: ReadonlyMap<string, DagStateNode>,
): DagStateNode {
  const nodeId = imageGenerationNodeId(episodeId, shotId);
  const node =
    nodeById?.get(nodeId) ?? document.nodes.find(({ id }) => id === nodeId);
  if (
    node === undefined ||
    node.scope.sourceId !== sourceId ||
    node.scope.episodeId !== episodeId ||
    node.scope.shotId !== shotId
  ) {
    throw new DagStateStoreProblem("dag_state.not_found");
  }
  return node;
}

function videoRenderNodeFor(
  document: DagStateDocument,
  sourceId: string,
  episodeId: string,
): DagStateNode {
  const node = document.nodes.find(
    ({ id }) => id === videoRenderNodeId(episodeId),
  );
  if (
    node === undefined ||
    node.scope.sourceId !== sourceId ||
    node.scope.episodeId !== episodeId ||
    node.scope.shotId !== undefined
  ) {
    throw new DagStateStoreProblem("dag_state.not_found");
  }
  return node;
}

function narrationSynthesisNode(
  document: DagStateDocument,
  sourceId: string,
): DagStateNode {
  const narration = document.nodes.find(
    (node) =>
      node.type === "narration.synthesize" && node.scope.sourceId === sourceId,
  );
  if (narration === undefined) {
    throw new DagStateStoreProblem("dag_state.not_found");
  }
  return narration;
}

function narrationLockNode(
  document: DagStateDocument,
  sourceId: string,
): DagStateNode {
  const lock = document.nodes.find(
    (node) => node.id === narrationLockNodeId(sourceId),
  );
  if (lock === undefined) {
    throw new DagStateStoreProblem("dag_state.not_found");
  }
  return lock;
}

function narrationAlignmentNodeFor(
  document: DagStateDocument,
  sourceId: string,
): DagStateNode {
  const alignment = document.nodes.find(
    (node) => node.id === narrationAlignmentNodeId(sourceId),
  );
  if (alignment === undefined) {
    throw new DagStateStoreProblem("dag_state.not_found");
  }
  return alignment;
}

function episodeFinalizationNodeFor(
  document: DagStateDocument,
  sourceId: string,
): DagStateNode {
  const finalization = document.nodes.find(
    (node) => node.id === episodeFinalizationNodeId(sourceId),
  );
  if (finalization === undefined) {
    throw new DagStateStoreProblem("dag_state.not_found");
  }
  return finalization;
}

function timelineCompilationNodeFor(
  document: DagStateDocument,
  sourceId: string,
  episodeId: string,
): DagStateNode {
  const timeline = document.nodes.find(
    (node) =>
      node.id === timelineCompilationNodeId(episodeId) &&
      node.scope.sourceId === sourceId,
  );
  if (timeline === undefined) {
    throw new DagStateStoreProblem("dag_state.not_found");
  }
  return timeline;
}

async function withDagStateMutation<T>(
  packagePath: string,
  operation: () => Promise<T>,
): Promise<T> {
  const key = join(packagePath, "dag/state.json");
  const activeContext = dagStateOperationContext.getStore();
  if (activeContext?.active === true && activeContext.key === key) {
    return operation();
  }
  const previous = mutationTails.get(key) ?? Promise.resolve();
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.catch(() => undefined).then(() => gate);
  mutationTails.set(key, tail);
  await previous.catch(() => undefined);
  const context = { active: true, key };
  try {
    return await dagStateOperationContext.run(context, operation);
  } finally {
    context.active = false;
    release();
    if (mutationTails.get(key) === tail) {
      mutationTails.delete(key);
    }
  }
}

async function stateDocumentPath(packagePath: string): Promise<string> {
  const dagPath = join(packagePath, "dag");
  await assertRealDirectory(packagePath);
  await assertRealDirectory(dagPath);
  return join(dagPath, "state.json");
}

async function assertRealDirectory(path: string): Promise<void> {
  try {
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new DagStateStoreProblem("dag_state.layout_invalid");
    }
  } catch (error) {
    throw asDagStateProblem(error, "dag_state.layout_invalid");
  }
}

async function inspectExistingPath(
  path: string,
): Promise<"missing" | "file" | "invalid"> {
  try {
    const metadata = await lstat(path);
    return metadata.isFile() && !metadata.isSymbolicLink() ? "file" : "invalid";
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) {
      return "missing";
    }
    throw error;
  }
}

async function readStoredUtf8(
  path: string,
  maximumBytes: number,
): Promise<string> {
  const bytes = await readBoundedRegularFileBytes(path, maximumBytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new DagStateStoreProblem("dag_state.invalid", { cause: error });
  }
}

async function atomicCreateFile(path: string, contents: string): Promise<void> {
  const directory = dirname(path);
  const temporaryPath = join(
    directory,
    `.${basename(path)}.tmp-${randomUUID()}`,
  );
  let handle: FileHandle | null = null;
  try {
    handle = await open(
      temporaryPath,
      fileSystemConstants.O_WRONLY |
        fileSystemConstants.O_CREAT |
        fileSystemConstants.O_EXCL |
        fileSystemConstants.O_NOFOLLOW,
      0o600,
    );
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await link(temporaryPath, path);
    await syncDirectory(directory);
  } finally {
    await handle?.close();
    await rm(temporaryPath, { force: true });
  }
}

async function archiveReplacedImageGenerationCheckpoints(
  statePath: string,
  previousSerialized: string,
  nextSerialized: string,
): Promise<void> {
  const previous = assertDagStateDocument(JSON.parse(previousSerialized));
  const next = assertDagStateDocument(JSON.parse(nextSerialized));
  const nextNodeById = new Map(next.nodes.map((node) => [node.id, node]));
  const retired = previous.nodes.flatMap((node) => {
    const record = retiredImageGenerationCheckpoint(node, next.updatedAt);
    if (record === null) return [];
    const nextNode = nextNodeById.get(node.id);
    const nextCheckpoint = nextNode?.checkpoint as
      DagImageGenerationCheckpoint | undefined;
    if (
      nextNode !== undefined &&
      equalJson(nextNode.inputHashes, node.inputHashes) &&
      equalJson(nextCheckpoint, node.checkpoint)
    ) {
      return [];
    }
    return [record];
  });
  if (retired.length === 0) return;

  const ledgerPath = join(dirname(statePath), "retired-image-submissions.json");
  const existingKind = await inspectExistingPath(ledgerPath);
  if (existingKind === "invalid") {
    throw new DagStateStoreProblem("dag_state.layout_invalid");
  }
  if (existingKind === "missing") {
    const ledger: RetiredImageGenerationCheckpointLedger = {
      schemaVersion: 1,
      entries: uniqueRetiredImageGenerationCheckpoints(retired),
    };
    await atomicCreateFile(
      ledgerPath,
      serializeRetiredImageGenerationCheckpointLedger(ledger),
    );
    return;
  }

  const previousLedgerSerialized = await readStoredUtf8(
    ledgerPath,
    maximumDagStateBytes,
  );
  const previousLedger = assertRetiredImageGenerationCheckpointLedger(
    JSON.parse(previousLedgerSerialized),
  );
  const nextEntries = uniqueRetiredImageGenerationCheckpoints([
    ...previousLedger.entries,
    ...retired,
  ]);
  if (nextEntries.length === previousLedger.entries.length) return;
  const nextLedger: RetiredImageGenerationCheckpointLedger = {
    schemaVersion: 1,
    entries: nextEntries,
  };
  await atomicReplaceFile(
    ledgerPath,
    serializeRetiredImageGenerationCheckpointLedger(nextLedger),
    previousLedgerSerialized,
  );
}

function uniqueRetiredImageGenerationCheckpoints(
  entries: readonly DagRetiredImageGenerationCheckpoint[],
): DagRetiredImageGenerationCheckpoint[] {
  const byId = new Map<string, DagRetiredImageGenerationCheckpoint>();
  for (const entry of entries) {
    if (!byId.has(entry.id)) {
      byId.set(entry.id, structuredClone(entry));
    }
  }
  return [...byId.values()];
}

function assertRetiredImageGenerationCheckpointLedger(
  value: unknown,
): RetiredImageGenerationCheckpointLedger {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  const ledger = value as Partial<RetiredImageGenerationCheckpointLedger>;
  if (
    Object.keys(value).sort(compareCodeUnits).join(",") !==
      "entries,schemaVersion" ||
    ledger.schemaVersion !== 1 ||
    !Array.isArray(ledger.entries)
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  const ids = new Set<string>();
  for (const entry of ledger.entries) {
    assertRetiredImageGenerationCheckpoint(entry);
    if (ids.has(entry.id)) {
      throw new DagStateStoreProblem("dag_state.invalid");
    }
    ids.add(entry.id);
  }
  return ledger as RetiredImageGenerationCheckpointLedger;
}

function assertRetiredImageGenerationCheckpoint(
  entry: DagRetiredImageGenerationCheckpoint,
): void {
  if (
    entry === null ||
    typeof entry !== "object" ||
    Array.isArray(entry) ||
    Object.getPrototypeOf(entry) !== Object.prototype ||
    Object.keys(entry).sort(compareCodeUnits).join(",") !==
      "checkpoint,episodeId,id,inputHashes,nodeId,reason,retiredAt,shotId,sourceId"
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
  assertImageGenerationInputHashes(entry.inputHashes);
  assertImageGenerationCheckpoint(
    entry.checkpoint,
    entry.shotId,
    entry.inputHashes,
  );
  if (
    entry.id !==
      retiredImageGenerationCheckpointId(
        entry.nodeId,
        entry.inputHashes,
        entry.checkpoint,
      ) ||
    entry.nodeId !== imageGenerationNodeId(entry.episodeId, entry.shotId) ||
    entry.checkpoint.browser === undefined ||
    entry.checkpoint.shotId !== entry.shotId ||
    entry.reason !== "checkpoint_replaced" ||
    !/^source_[A-Za-z0-9_-]{1,153}$/u.test(entry.sourceId) ||
    !/^episode_[A-Za-z0-9_-]{1,152}$/u.test(entry.episodeId) ||
    !/^shot_[A-Za-z0-9][A-Za-z0-9._-]{0,154}$/u.test(entry.shotId) ||
    !Number.isFinite(Date.parse(entry.retiredAt))
  ) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function serializeRetiredImageGenerationCheckpointLedger(
  ledger: RetiredImageGenerationCheckpointLedger,
): string {
  const validated = assertRetiredImageGenerationCheckpointLedger(ledger);
  const serialized = `${JSON.stringify(sortKeys(validated), null, 2)}\n`;
  if (Buffer.byteLength(serialized, "utf8") > maximumDagStateBytes) {
    throw new DagStateStoreProblem("dag_state.resource_limit");
  }
  return serialized;
}

async function atomicReplaceFile(
  path: string,
  contents: string,
  expectedContents: string,
): Promise<void> {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink() || !metadata.isFile()) {
    throw new DagStateStoreProblem("dag_state.layout_invalid");
  }
  if ((await readStoredUtf8(path, maximumDagStateBytes)) !== expectedContents) {
    throw new DagStateStoreProblem("dag_state.conflict");
  }
  const confirmed = await lstat(path);
  if (
    confirmed.isSymbolicLink() ||
    !confirmed.isFile() ||
    confirmed.dev !== metadata.dev ||
    confirmed.ino !== metadata.ino
  ) {
    throw new DagStateStoreProblem("dag_state.conflict");
  }
  const directory = dirname(path);
  if (basename(path) === "state.json" && basename(directory) === "dag") {
    await archiveReplacedImageGenerationCheckpoints(
      path,
      expectedContents,
      contents,
    );
  }
  const temporaryPath = join(
    directory,
    `.${basename(path)}.tmp-${randomUUID()}`,
  );
  let handle: FileHandle | null = null;
  try {
    handle = await open(
      temporaryPath,
      fileSystemConstants.O_WRONLY |
        fileSystemConstants.O_CREAT |
        fileSystemConstants.O_EXCL |
        fileSystemConstants.O_NOFOLLOW,
      0o600,
    );
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    const current = await lstat(path);
    if (
      current.isSymbolicLink() ||
      !current.isFile() ||
      current.dev !== metadata.dev ||
      current.ino !== metadata.ino
    ) {
      throw new DagStateStoreProblem("dag_state.conflict");
    }
    await rename(temporaryPath, path);
    await syncDirectory(directory);
  } finally {
    await handle?.close();
    await rm(temporaryPath, { force: true });
  }
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, fileSystemConstants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function asDagStateProblem(
  error: unknown,
  fallback: DagStateStoreProblem["code"] = "dag_state.invalid",
): DagStateStoreProblem {
  if (error instanceof DagStateStoreProblem) {
    return error;
  }
  if (error instanceof BoundedRegularFileProblem) {
    const code: DagStateStoreProblem["code"] =
      error.reason === "too_large"
        ? "dag_state.resource_limit"
        : error.reason === "symlink" || error.reason === "not_regular"
          ? "dag_state.layout_invalid"
          : error.reason === "missing"
            ? "dag_state.not_found"
            : error.reason === "changed"
              ? "dag_state.conflict"
              : fallback;
    return new DagStateStoreProblem(code, { cause: error });
  }
  return new DagStateStoreProblem(fallback, { cause: error });
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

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
      | "dag.source_lookup",
    count: number,
  ): void;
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

const maximumStateBytes = 4 * 1024 * 1024;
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
  ["script.analysis_failed", "script.analysis.failed"],
  ["script.analysis_invalid", "script.analysis.invalid"],
  ["script_analysis.resource_limit", "script.analysis.resource_limit"],
  ["script_analysis.schema_invalid", "script.analysis.invalid"],
  ["script_analysis.semantic_invalid", "script.analysis.invalid"],
  ["source.analysis_save_failed", "script.analysis.failed"],
  ["source.changed", "script.analysis.failed"],
]);
const mutationTails = new Map<string, Promise<void>>();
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
    try {
      const statePath = await stateDocumentPath(packagePath);
      const serialized = await readStoredUtf8(statePath, maximumStateBytes);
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
      this.options.onOperation?.("dag.read", 1);
      return document;
    } catch (error) {
      throw asDagStateProblem(error);
    }
  }

  async registerSource(
    packagePath: string,
    projectId: string,
    sourceId: string,
    sourceHash: string,
  ): Promise<DagStateDocument> {
    assertSourceId(sourceId);
    assertSha256(sourceHash);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const scopedNodes = document.nodes.filter(
          (node) => node.scope.sourceId === sourceId,
        );
        if (scopedNodes.length > 0) {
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
          return document;
        }

        const analysisId = analysisNodeId(sourceId);
        const next = assertDagStateDocument({
          ...document,
          revision: nextRevision(document.revision),
          updatedAt: this.now(),
          nodes: [
            ...document.nodes,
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
          ],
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
          !["ready", "running", "succeeded", "failed", "stale", "cancelled"].includes(
            characters.status,
          ) ||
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
        const nodes = document.nodes.map((node): DagStateNode => {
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
        if (
          ![
            "ready",
            "failed",
            "stale",
            "cancelled",
            "succeeded",
          ].includes(narration.status) ||
          narration.attempts >= narration.maxAttempts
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
                attempts: node.attempts + 1,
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
          const { checkpoint: _checkpoint, ...nodeWithoutCheckpoint } = node;
          return {
            ...nodeWithoutCheckpoint,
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
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id !== lock.id) {
            return node;
          }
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
        if (
          lock.status === "succeeded" &&
          lock.outputs.length === 1 &&
          equalJson(lock.outputs[0], authority)
        ) {
          return document;
        }
        const finishedAt = this.now();
        const nodes = document.nodes.map((node): DagStateNode => {
          if (node.id !== lock.id) {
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
                : lock.startedAt ?? finishedAt,
            finishedAt,
          };
        });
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
    reconciliation.outputRepairs.forEach(({ sourceId, inputHashes, output }) => {
      assertSourceId(sourceId);
      assertCharacterDesignInputHashes(inputHashes);
      assertArtifactOutput(output);
    });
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
        this.options.onOperation?.(
          "dag.node_indexed",
          document.nodes.length,
        );
        this.options.onOperation?.(
          "dag.dependency_indexed",
          dependencyCount,
        );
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
            characters.status !== "succeeded" ||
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
    assertSourceId(sourceId);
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
        const affectedNodeIds = transitiveDependants(
          document.nodes,
          analysis.id,
        );
        affectedNodeIds.delete(analysis.id);
        const nodes = document.nodes.map((node): DagStateNode => {
          if (!affectedNodeIds.has(node.id)) {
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
    assertScriptAnalysisInvalidationSources(sources);
    return withDagStateMutation(packagePath, async () => {
      try {
        const document = await this.inspect(packagePath, projectId);
        const analyses = sources.map(({ sourceId, sourceHash }) => {
          const analysis = document.nodes.find(
            (node) =>
              node.type === "script.analyze" &&
              node.scope.sourceId === sourceId,
          );
          if (analysis === undefined) {
            throw new DagStateStoreProblem("dag_state.not_found");
          }
          if (analysis.inputHashes.source_sha256 !== sourceHash) {
            throw new DagStateStoreProblem("dag_state.conflict");
          }
          return { analysis, sourceHash };
        });
        const rootSourceHashes = new Map(
          analyses.map(({ analysis, sourceHash }) => [analysis.id, sourceHash]),
        );
        const affectedNodeIds = new Set<string>();
        for (const { analysis } of analyses) {
          for (const nodeId of transitiveDependants(
            document.nodes,
            analysis.id,
          )) {
            affectedNodeIds.add(nodeId);
          }
        }
        const nodes = document.nodes.map((node): DagStateNode => {
          if (!affectedNodeIds.has(node.id)) {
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
    assertSourceId(sourceId);
    assertSha256(newSourceHash);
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
        if (analysis.inputHashes.source_sha256 === newSourceHash) {
          return document;
        }
        const affectedNodeIds = transitiveDependants(
          document.nodes,
          analysis.id,
        );
        const nodes = document.nodes.map((node): DagStateNode => {
          if (!affectedNodeIds.has(node.id)) {
            return node;
          }
          const base = withoutDerivedExecutionState(node);
          return {
            ...base,
            status: "stale",
            inputHashes:
              node.id === analysis.id ? { source_sha256: newSourceHash } : {},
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

  private now(): string {
    return this.options.now?.() ?? new Date().toISOString();
  }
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
    node.startedAt !== undefined &&
    node.finishedAt !== undefined &&
    Date.parse(node.finishedAt) < Date.parse(node.startedAt)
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
  } else if (node.type === "narration.lock" && node.checkpoint !== undefined) {
    throw new DagStateStoreProblem("dag_state.invalid");
  }
}

function assertNodeScopes(nodes: readonly DagStateNode[]): void {
  const byId = new Map(nodes.map((node) => [node.id, node]));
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
  if (Buffer.byteLength(serialized, "utf8") > maximumStateBytes) {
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
    validated.configurationSha256 !==
      inputHashes.narration_configuration_sha256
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
  return base;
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
  const dependants = new Map<string, string[]>();
  for (const node of nodes) {
    for (const dependency of node.dependencies) {
      const scopedDependants = dependants.get(dependency) ?? [];
      scopedDependants.push(node.id);
      dependants.set(dependency, scopedDependants);
    }
  }
  const affected = new Set([rootNodeId]);
  const queue = [rootNodeId];
  for (let index = 0; index < queue.length; index += 1) {
    for (const dependant of dependants.get(queue[index]!) ?? []) {
      if (!affected.has(dependant)) {
        affected.add(dependant);
        queue.push(dependant);
      }
    }
  }
  return affected;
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

function narrationSynthesisNode(
  document: DagStateDocument,
  sourceId: string,
): DagStateNode {
  const narration = document.nodes.find(
    (node) =>
      node.type === "narration.synthesize" &&
      node.scope.sourceId === sourceId,
  );
  if (narration === undefined) {
    throw new DagStateStoreProblem("dag_state.not_found");
  }
  return narration;
}

async function withDagStateMutation<T>(
  packagePath: string,
  operation: () => Promise<T>,
): Promise<T> {
  const key = join(packagePath, "dag/state.json");
  const previous = mutationTails.get(key) ?? Promise.resolve();
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.catch(() => undefined).then(() => gate);
  mutationTails.set(key, tail);
  await previous.catch(() => undefined);
  try {
    return await operation();
  } finally {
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

async function atomicReplaceFile(
  path: string,
  contents: string,
  expectedContents: string,
): Promise<void> {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink() || !metadata.isFile()) {
    throw new DagStateStoreProblem("dag_state.layout_invalid");
  }
  if ((await readStoredUtf8(path, maximumStateBytes)) !== expectedContents) {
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

import { randomUUID } from "node:crypto";

import type {
  BatchAgentResolveRequest,
  BatchAgentRunRequest,
  BatchAgentRunner,
  BatchAgentRunResult,
  BatchAgentRuntimeIdentity,
} from "../agents/batch-agent-runner";
import { ProductionProblem } from "./production-engine";
import type {
  ProductionUtilityBatchAgentCancel,
  ProductionUtilityBatchAgentRequest,
  ProductionUtilityBatchAgentResponse,
} from "./utility-transport";
import { productionUtilityProtocolVersion } from "./utility-transport";

type PendingBatchAgentRequest = {
  operation: "resolve" | "run";
  runId?: string;
  resolve(value: unknown): void;
  reject(error: unknown): void;
};

type BatchAgentOutboundMessage =
  ProductionUtilityBatchAgentRequest | ProductionUtilityBatchAgentCancel;

export class RemoteBatchAgentRunner implements BatchAgentRunner {
  private readonly pending = new Map<string, PendingBatchAgentRequest>();
  private closed = false;

  constructor(
    private readonly postMessage: (message: BatchAgentOutboundMessage) => void,
  ) {}

  resolve(
    request: BatchAgentResolveRequest,
  ): Promise<BatchAgentRuntimeIdentity> {
    return this.send("resolve", request);
  }

  run(request: BatchAgentRunRequest): Promise<BatchAgentRunResult> {
    return this.send("run", request);
  }

  async cancel(runId: string): Promise<boolean> {
    if (this.closed) {
      return false;
    }
    for (const [id, pending] of this.pending) {
      if (pending.operation !== "run" || pending.runId !== runId) {
        continue;
      }
      try {
        this.postMessage({
          kind: "batch-agent-cancel",
          protocolVersion: productionUtilityProtocolVersion,
          id,
        });
      } catch (error) {
        throw new ProductionProblem(
          "agent.batch_parent_unavailable",
          "The batch Agent cancellation could not be sent to the main process.",
          { cause: error },
        );
      }
      return true;
    }
    return false;
  }

  receive(message: unknown): void {
    if (!isBatchAgentResponse(message)) {
      return;
    }
    const pending = this.pending.get(message.id);
    if (pending === undefined) {
      return;
    }
    this.pending.delete(message.id);
    if (!message.ok) {
      pending.reject(
        new ProductionProblem(message.problem.code, message.problem.message, {
          retryable: message.problem.retryable,
        }),
      );
      return;
    }
    if (
      (pending.operation === "resolve" &&
        !isBatchAgentRuntimeIdentity(message.value)) ||
      (pending.operation === "run" && !isBatchAgentRunResult(message.value))
    ) {
      pending.reject(
        new ProductionProblem(
          "agent.batch_response_invalid",
          "The batch Agent returned an invalid response.",
        ),
      );
      return;
    }
    pending.resolve(message.value);
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    const problem = new ProductionProblem(
      "agent.batch_parent_unavailable",
      "The main process is no longer available for batch Agent work.",
    );
    for (const [id, pending] of this.pending) {
      try {
        this.postMessage({
          kind: "batch-agent-cancel",
          protocolVersion: productionUtilityProtocolVersion,
          id,
        });
      } catch {
        // Closing the parent boundary is already the cancellation signal.
      }
      pending.reject(problem);
    }
    this.pending.clear();
  }

  private send<T>(
    operation: "resolve" | "run",
    payload: BatchAgentResolveRequest | BatchAgentRunRequest,
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(
        new ProductionProblem(
          "agent.batch_parent_unavailable",
          "The main process is no longer available for batch Agent work.",
        ),
      );
    }
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        operation,
        ...(operation === "run"
          ? { runId: (payload as BatchAgentRunRequest).runId }
          : {}),
        resolve: (value) => resolve(value as T),
        reject,
      });
      try {
        this.postMessage({
          kind: "batch-agent-request",
          protocolVersion: productionUtilityProtocolVersion,
          id,
          operation,
          payload,
        } as ProductionUtilityBatchAgentRequest);
      } catch (error) {
        this.pending.delete(id);
        reject(
          new ProductionProblem(
            "agent.batch_parent_unavailable",
            "The batch Agent request could not be sent to the main process.",
            { cause: error },
          ),
        );
      }
    });
  }
}

function isBatchAgentResponse(
  value: unknown,
): value is ProductionUtilityBatchAgentResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "batch-agent-response" &&
    "protocolVersion" in value &&
    value.protocolVersion === productionUtilityProtocolVersion &&
    "id" in value &&
    typeof value.id === "string" &&
    "ok" in value &&
    typeof value.ok === "boolean" &&
    (value.ok
      ? "value" in value
      : "problem" in value &&
        typeof value.problem === "object" &&
        value.problem !== null &&
        "code" in value.problem &&
        typeof value.problem.code === "string" &&
        "message" in value.problem &&
        typeof value.problem.message === "string" &&
        "retryable" in value.problem &&
        typeof value.problem.retryable === "boolean")
  );
}

function isBatchAgentRuntimeIdentity(
  value: unknown,
): value is BatchAgentRuntimeIdentity {
  const candidate = value as Record<string, unknown>;
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    (value.kind === "codex" ||
      value.kind === "kimi" ||
      value.kind === "custom") &&
    "installationId" in value &&
    isBatchRuntimeText(value.installationId) &&
    "version" in value &&
    isBatchRuntimeText(value.version) &&
    "model" in value &&
    isBatchRuntimeText(value.model) &&
    "adapterVersion" in value &&
    isBatchRuntimeText(value.adapterVersion) &&
    "executionFingerprint" in value &&
    typeof value.executionFingerprint === "string" &&
    /^[a-f0-9]{64}$/u.test(value.executionFingerprint) &&
    (!Object.hasOwn(candidate, "legacyArtifactResume") ||
      candidate.legacyArtifactResume === undefined ||
      isLegacyArtifactResume(candidate.legacyArtifactResume))
  );
}

function isLegacyArtifactResume(value: unknown): value is {
  priorAdapterVersions: readonly string[];
} {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).length === 1 &&
    "priorAdapterVersions" in value &&
    Array.isArray(value.priorAdapterVersions) &&
    value.priorAdapterVersions.length > 0 &&
    value.priorAdapterVersions.length <= 16 &&
    value.priorAdapterVersions.every((version) =>
      isBatchRuntimeText(version),
    ) &&
    new Set(value.priorAdapterVersions).size ===
      value.priorAdapterVersions.length
  );
}

function isBatchAgentRunResult(value: unknown): value is BatchAgentRunResult {
  return (
    typeof value === "object" &&
    value !== null &&
    "structuredOutput" in value &&
    (!("usage" in value) ||
      value.usage === undefined ||
      (typeof value.usage === "object" && value.usage !== null))
  );
}

function isBatchRuntimeText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(value)
  );
}

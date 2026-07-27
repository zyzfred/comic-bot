import type { BatchAgentRunResult } from "./batch-agent-runner";

export type BatchProviderProtocol = "codex" | "kimi";

export type BatchProviderModel =
  | {
      strategy: "provider_default";
      reasoningEffort?: BatchProviderReasoningEffort;
    }
  | {
      strategy: "pinned";
      model: string;
      reasoningEffort?: BatchProviderReasoningEffort;
    };

export type BatchProviderReasoningEffort =
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "provider_default";

export interface BatchProviderAdapterRequest {
  protocol: BatchProviderProtocol;
  executableArguments: readonly string[];
  model: BatchProviderModel;
  prompt: string;
  stagePath: string;
  schemaPath: string;
  resultPath: string;
  skillDirectories: readonly string[];
  filesystem: "read_only" | "stage_workspace_write";
}

export interface BatchProviderAdapter {
  readonly args: readonly string[];
  acceptRecord(record: unknown): void;
  finish(authoritativeFileText?: string): BatchAgentRunResult;
}

export class BatchProviderAdapterProblem extends Error {
  constructor(readonly reason: "result_invalid") {
    super(reason);
    this.name = "BatchProviderAdapterProblem";
  }
}

export function createBatchProviderAdapter(
  request: BatchProviderAdapterRequest
): BatchProviderAdapter {
  return request.protocol === "codex"
    ? new CodexBatchProviderAdapter(request)
    : new KimiBatchProviderAdapter(request);
}

abstract class BaseBatchProviderAdapter implements BatchProviderAdapter {
  abstract readonly args: readonly string[];
  protected usage: BatchAgentRunResult["usage"];

  acceptRecord(record: unknown): void {
    const usage = findUsage(record);
    if (usage !== undefined) {
      this.usage = usage;
    }
    this.acceptProviderRecord(record);
  }

  abstract finish(authoritativeFileText?: string): BatchAgentRunResult;

  protected acceptProviderRecord(_record: unknown): void {}

  protected result(structuredOutput: unknown): BatchAgentRunResult {
    assertStructuredJson(structuredOutput);
    return this.usage === undefined
      ? { structuredOutput }
      : { structuredOutput, usage: this.usage };
  }
}

class CodexBatchProviderAdapter extends BaseBatchProviderAdapter {
  readonly args: readonly string[];

  constructor(request: BatchProviderAdapterRequest) {
    super();
    const stageAccess =
      request.filesystem === "read_only" ? "read" : "write";
    const args = [
      ...request.executableArguments,
      "exec",
      "--ephemeral",
      "--json",
      "--strict-config",
      "--config",
      'default_permissions="staticcomic_stage"',
      "--config",
      `permissions.staticcomic_stage.filesystem={ ":minimal" = "read", ":workspace_roots" = { "." = "${stageAccess}" } }`,
      "--config",
      "permissions.staticcomic_stage.network.enabled=false",
      "--output-schema",
      request.schemaPath,
      "--output-last-message",
      request.resultPath,
      "--ignore-user-config",
      "--ignore-rules",
      "--skip-git-repo-check",
      "-C",
      request.stagePath
    ];
    appendCodexModel(args, request.model);
    args.push(request.prompt);
    this.args = args;
  }

  finish(authoritativeFileText?: string): BatchAgentRunResult {
    if (authoritativeFileText === undefined) {
      throw new BatchProviderAdapterProblem("result_invalid");
    }
    return this.result(parseStructuredJson(authoritativeFileText));
  }
}

class KimiBatchProviderAdapter extends BaseBatchProviderAdapter {
  readonly args: readonly string[];
  #lastOrdinaryAssistant: string | undefined;

  constructor(request: BatchProviderAdapterRequest) {
    super();
    const args = [
      ...request.executableArguments,
      "--prompt",
      request.prompt,
      "--output-format",
      "stream-json"
    ];
    if (request.model.strategy === "pinned") {
      args.push("--model", request.model.model);
    }
    for (const skillDirectory of request.skillDirectories) {
      args.push("--skills-dir", skillDirectory);
    }
    this.args = args;
  }

  protected acceptProviderRecord(record: unknown): void {
    const message = ordinaryAssistant(record);
    if (message !== undefined) {
      this.#lastOrdinaryAssistant = message;
    }
  }

  finish(): BatchAgentRunResult {
    if (this.#lastOrdinaryAssistant === undefined) {
      throw new BatchProviderAdapterProblem("result_invalid");
    }
    return this.result(parseStructuredJson(this.#lastOrdinaryAssistant));
  }
}

function appendCodexModel(args: string[], model: BatchProviderModel): void {
  if (model.strategy === "pinned") {
    args.push("--model", model.model);
  }
  if (
    model.reasoningEffort !== undefined &&
    model.reasoningEffort !== "provider_default"
  ) {
    args.push(
      "--config",
      `model_reasoning_effort=${JSON.stringify(model.reasoningEffort)}`
    );
  }
}

function ordinaryAssistant(record: unknown): string | undefined {
  if (!isRecord(record)) {
    return undefined;
  }
  const candidate =
    isRecord(record.message) &&
    (record.type === "assistant" || record.type === "message")
      ? record.message
      : record;
  if (
    candidate.role !== "assistant" &&
    candidate.type !== "assistant"
  ) {
    return undefined;
  }
  if (
    "tool_calls" in candidate &&
    candidate.tool_calls !== undefined &&
    (!Array.isArray(candidate.tool_calls) || candidate.tool_calls.length > 0)
  ) {
    return undefined;
  }
  return typeof candidate.content === "string" ? candidate.content : undefined;
}

function findUsage(record: unknown): BatchAgentRunResult["usage"] {
  if (!isRecord(record)) {
    return undefined;
  }
  const directUsage = isRecord(record.usage) ? record.usage : undefined;
  const messageUsage =
    isRecord(record.message) && isRecord(record.message.usage)
      ? record.message.usage
      : undefined;
  const usage = directUsage ?? messageUsage;
  if (usage === undefined) {
    return undefined;
  }

  const normalized: NonNullable<BatchAgentRunResult["usage"]> = {};
  assignNonNegativeInteger(
    normalized,
    "inputTokens",
    usage.input_tokens ?? usage.inputTokens
  );
  assignNonNegativeInteger(
    normalized,
    "cachedInputTokens",
    usage.cached_input_tokens ?? usage.cachedInputTokens
  );
  assignNonNegativeInteger(
    normalized,
    "outputTokens",
    usage.output_tokens ?? usage.outputTokens
  );
  const providerCost = usage.provider_cost ?? usage.providerCost;
  if (
    typeof providerCost === "number" &&
    Number.isFinite(providerCost) &&
    providerCost >= 0
  ) {
    normalized.providerCost = providerCost;
  }
  if (
    typeof usage.currency === "string" &&
    usage.currency.length > 0 &&
    usage.currency.length <= 16
  ) {
    normalized.currency = usage.currency;
  }
  return Object.keys(normalized).length === 0 ? undefined : normalized;
}

function assignNonNegativeInteger(
  target: NonNullable<BatchAgentRunResult["usage"]>,
  key: "inputTokens" | "cachedInputTokens" | "outputTokens",
  value: unknown
): void {
  if (Number.isSafeInteger(value) && (value as number) >= 0) {
    target[key] = value as number;
  }
}

function parseStructuredJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BatchProviderAdapterProblem("result_invalid");
  }
}

function assertStructuredJson(value: unknown): void {
  if (!isRecord(value) && !Array.isArray(value)) {
    throw new BatchProviderAdapterProblem("result_invalid");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

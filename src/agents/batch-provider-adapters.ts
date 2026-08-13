import { isDeepStrictEqual } from "node:util";

import characterDesignerOutputSchema from "../../docs/schemas/character-designer-output.schema.json";
import scriptAnalysisSchema from "../../docs/schemas/script-analysis.schema.json";
import storyboardDirectorOutputSchema from "../../docs/schemas/storyboard-director-output.schema.json";

import type { ScriptStructure } from "../shared/script-analysis-contract";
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
  "low" | "medium" | "high" | "xhigh" | "max" | "provider_default";

export type BatchProviderFailureDiagnosticStage =
  | "before_protocol_output"
  | "thread_started"
  | "turn_started"
  | "turn_error_observed"
  | "turn_failed"
  | "turn_completed";

export type BatchProviderFailureClass =
  | "authentication"
  | "authorization_or_quota"
  | "network"
  | "service"
  | "configuration"
  | "unknown";

export type BatchProviderTerminalState = "pending" | "succeeded" | "failed";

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
  readonly terminalState: BatchProviderTerminalState;
  readonly failureDiagnosticStage:
    BatchProviderFailureDiagnosticStage | undefined;
  readonly failureDiagnosticClass: BatchProviderFailureClass | undefined;
  acceptRecord(record: unknown): void;
  finish(authoritativeFileText?: string): BatchAgentRunResult;
}

export interface BatchProviderOutputSchemaContext {
  scriptStructure?: ScriptStructure;
}

export class BatchProviderAdapterProblem extends Error {
  constructor(readonly reason: "result_invalid") {
    super(reason);
    this.name = "BatchProviderAdapterProblem";
  }
}

export function createBatchProviderAdapter(
  request: BatchProviderAdapterRequest,
): BatchProviderAdapter {
  return request.protocol === "codex"
    ? new CodexBatchProviderAdapter(request)
    : new KimiBatchProviderAdapter(request);
}

export function compileBatchProviderOutputSchema(
  protocol: BatchProviderProtocol,
  schema: unknown,
  portableSchemaBytes: Buffer,
  context: BatchProviderOutputSchemaContext = {},
): Buffer {
  if (protocol === "kimi") {
    return Buffer.from(portableSchemaBytes);
  }
  return Buffer.from(
    JSON.stringify(compileCodexOutputSchema(schema, context)),
    "utf8",
  );
}

abstract class BaseBatchProviderAdapter implements BatchProviderAdapter {
  abstract readonly args: readonly string[];
  protected usage: BatchAgentRunResult["usage"];

  get terminalState(): BatchProviderTerminalState {
    return "pending";
  }

  get failureDiagnosticStage():
    BatchProviderFailureDiagnosticStage | undefined {
    return undefined;
  }

  get failureDiagnosticClass(): BatchProviderFailureClass | undefined {
    return undefined;
  }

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
  #terminalState: BatchProviderTerminalState = "pending";
  #failureDiagnostic = {
    protocolStage:
      "before_protocol_output" as BatchProviderFailureDiagnosticStage,
    failureClass: "unknown" as BatchProviderFailureClass,
  };

  constructor(request: BatchProviderAdapterRequest) {
    super();
    const stageAccess = request.filesystem === "read_only" ? "read" : "write";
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
      request.stagePath,
    ];
    appendCodexModel(args, request.model);
    args.push(request.prompt);
    this.args = args;
  }

  override get failureDiagnosticStage(): BatchProviderFailureDiagnosticStage {
    return this.#failureDiagnostic.protocolStage;
  }

  override get failureDiagnosticClass(): BatchProviderFailureClass {
    return this.#failureDiagnostic.failureClass;
  }

  override get terminalState(): BatchProviderTerminalState {
    return this.#terminalState;
  }

  protected override acceptProviderRecord(record: unknown): void {
    this.#terminalState = observeCodexTerminalState(
      this.#terminalState,
      record,
    );
    this.#failureDiagnostic = observeCodexFailureDiagnostic(
      this.#failureDiagnostic,
      record,
    );
  }

  finish(authoritativeFileText?: string): BatchAgentRunResult {
    if (authoritativeFileText === undefined) {
      throw new BatchProviderAdapterProblem("result_invalid");
    }
    return this.result(parseStructuredJson(authoritativeFileText));
  }
}

function observeCodexTerminalState(
  current: BatchProviderTerminalState,
  record: unknown,
): BatchProviderTerminalState {
  if (current !== "pending" || !isRecord(record)) {
    return current;
  }
  if (record.type === "turn.completed") {
    return "succeeded";
  }
  if (record.type === "turn.failed") {
    return "failed";
  }
  return current;
}

function observeCodexFailureDiagnostic(
  current: Readonly<{
    protocolStage: BatchProviderFailureDiagnosticStage;
    failureClass: BatchProviderFailureClass;
  }>,
  record: unknown,
): {
  protocolStage: BatchProviderFailureDiagnosticStage;
  failureClass: BatchProviderFailureClass;
} {
  if (!isRecord(record) || typeof record.type !== "string") {
    return current;
  }
  const protocolStage = observeCodexFailureDiagnosticStage(
    current.protocolStage,
    record,
  );
  const classified = classifyCodexFailure(record);
  return {
    protocolStage,
    failureClass: classified === "unknown" ? current.failureClass : classified,
  };
}

function observeCodexFailureDiagnosticStage(
  current: BatchProviderFailureDiagnosticStage,
  record: Record<string, unknown>,
): BatchProviderFailureDiagnosticStage {
  switch (record.type) {
    case "thread.started":
      return "thread_started";
    case "turn.started":
      return "turn_started";
    case "error":
      return "turn_error_observed";
    case "turn.failed":
      return "turn_failed";
    case "turn.completed":
      return "turn_completed";
    case "item.completed":
      return isRecord(record.item) && record.item.type === "error"
        ? "turn_error_observed"
        : current;
    default:
      return current;
  }
}

const maximumCodexFailureHintCharacters = 1_024;

function classifyCodexFailure(
  record: Record<string, unknown>,
): BatchProviderFailureClass {
  switch (record.type) {
    case "error":
    case "turn.failed":
      return classifyCodexFailurePayload(record);
    case "item.completed": {
      const item = isRecord(record.item) ? record.item : undefined;
      return item !== undefined && item.type === "error"
        ? classifyCodexFailurePayload(item)
        : "unknown";
    }
    default:
      return "unknown";
  }
}

function classifyCodexFailurePayload(
  payload: Record<string, unknown>,
): BatchProviderFailureClass {
  const nestedError = payload.error;
  const error = isRecord(nestedError) ? nestedError : undefined;

  // Error hints are only inspected in-memory and immediately reduced to a
  // fixed enum. Regular provider records, prompts, and responses are excluded.
  for (const candidate of [
    payload.code,
    payload.message,
    nestedError,
    error?.code,
    error?.type,
    error?.message,
  ]) {
    if (
      typeof candidate !== "string" ||
      candidate.length === 0 ||
      candidate.length > maximumCodexFailureHintCharacters
    ) {
      continue;
    }
    const failureClass = classifyCodexFailureHint(candidate);
    if (failureClass !== "unknown") {
      return failureClass;
    }
  }
  return "unknown";
}

function classifyCodexFailureHint(hint: string): BatchProviderFailureClass {
  const normalized = hint
    .toLowerCase()
    .replace(/[_-]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (
    includesFailureHint(normalized, [
      "authentication",
      "unauthorized",
      "unauthorised",
      "invalid api key",
      "auth required",
      "login required",
      "token expired",
    ])
  ) {
    return "authentication";
  }
  if (
    includesFailureHint(normalized, [
      "forbidden",
      "permission denied",
      "access denied",
      "insufficient quota",
      "rate limit",
      "usage limit",
      "model access",
      "model not found",
      "not entitled",
    ])
  ) {
    return "authorization_or_quota";
  }
  if (
    includesFailureHint(normalized, [
      "network",
      "connection",
      "dns",
      "tls",
      "proxy",
      "timed out",
      "timeout",
    ])
  ) {
    return "network";
  }
  if (
    includesFailureHint(normalized, [
      "server error",
      "service unavailable",
      "overloaded",
      "internal error",
    ])
  ) {
    return "service";
  }
  if (
    includesFailureHint(normalized, [
      "invalid request",
      "output schema",
      "configuration",
      "unsupported",
      "unknown option",
    ])
  ) {
    return "configuration";
  }
  return "unknown";
}

function includesFailureHint(
  value: string,
  allowedHints: readonly string[],
): boolean {
  return allowedHints.some((hint) => value.includes(hint));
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
      "stream-json",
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
      `model_reasoning_effort=${JSON.stringify(model.reasoningEffort)}`,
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
  if (candidate.role !== "assistant" && candidate.type !== "assistant") {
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
    usage.input_tokens ?? usage.inputTokens,
  );
  assignNonNegativeInteger(
    normalized,
    "cachedInputTokens",
    usage.cached_input_tokens ?? usage.cachedInputTokens,
  );
  assignNonNegativeInteger(
    normalized,
    "outputTokens",
    usage.output_tokens ?? usage.outputTokens,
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
  value: unknown,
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

const maximumCodexSchemaDepth = 10;
const maximumCodexSchemaNodes = 4_096;
const maximumCodexSchemaStringCharacters = 120_000;
const maximumCodexSchemaEnumValues = 1_000;
const largeCodexStringEnumThreshold = 250;
const maximumLargeCodexStringEnumCharacters = 15_000;
const unsupportedCodexSchemaKeywords = [
  "allOf",
  "oneOf",
  "not",
  "dependentRequired",
  "dependentSchemas",
  "dependencies",
  "if",
  "then",
  "else",
  "prefixItems",
  "contains",
  "patternProperties",
  "propertyNames",
  "minProperties",
  "maxProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
] as const;
// The portable Project Schema remains the validation authority. Codex uses
// strict Structured Outputs, whose fine-tuned paths reject these validation
// keywords even though they are valid JSON Schema. Project the constraints out
// only at this Provider boundary, then validate the returned result locally
// against the unchanged portable contract.
const codexValidationKeywordsToOmit = [
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "minimum",
  "maximum",
  "multipleOf",
  "minItems",
  "maxItems",
  "uniqueItems",
] as const;
const supportedCodexSchemaTypes = new Set([
  "string",
  "number",
  "boolean",
  "integer",
  "object",
  "array",
  "null",
]);

interface CodexSchemaCompilationState {
  nodes: number;
  stringCharacters: number;
  enumValues: number;
}

function compileCodexOutputSchema(
  value: unknown,
  context: BatchProviderOutputSchemaContext,
): Record<string, unknown> {
  const providerSchema =
    compileCodexScriptAnalysisInferenceSchema(value, context.scriptStructure) ??
    compileCodexCharacterDesignerInferenceSchema(
      value,
      context.scriptStructure,
    ) ?? compileCodexStoryboardInferenceSchema(value) ??
    value;
  if (!isRecord(providerSchema) || providerSchema.anyOf !== undefined) {
    throw new Error("Codex output Schema root must be an object Schema");
  }
  if (providerSchema.type !== "object") {
    throw new Error("Codex output Schema root must have object type");
  }
  const compiled = compileCodexSchemaNode(
    providerSchema,
    { nodes: 0, stringCharacters: 0, enumValues: 0 },
    0,
  );
  if (!isRecord(compiled)) {
    throw new Error("Codex output Schema root must be an object Schema");
  }
  return compiled;
}

function compileCodexStoryboardInferenceSchema(
  value: unknown,
): Record<string, unknown> | null {
  if (!isDeepStrictEqual(value, storyboardDirectorOutputSchema)) {
    return null;
  }
  const descriptiveList = {
    type: "array",
    items: { type: "string" },
  };
  const referenceIds = {
    type: "array",
    items: { type: "string" },
  };
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://staticcomic.local/schemas/storyboard-director-inference.schema.json",
    title: "Storyboard Director Inference",
    type: "object",
    additionalProperties: false,
    required: ["shots"],
    properties: {
      shots: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "narrativeBeat",
            "visualDescription",
            "scene",
            "characters",
            "action",
            "expression",
            "composition",
            "lighting",
            "props",
            "characterStateIds",
            "textIdentityIds",
            "motion",
          ],
          properties: {
            narrativeBeat: { type: "string" },
            visualDescription: { type: "string" },
            scene: { type: "string" },
            characters: descriptiveList,
            action: { type: "string" },
            expression: { type: "string" },
            composition: { type: "string" },
            lighting: { type: "string" },
            props: descriptiveList,
            characterStateIds: referenceIds,
            textIdentityIds: referenceIds,
            motion: {
              type: "object",
              additionalProperties: false,
              required: ["type", "easing"],
              properties: {
                type: {
                  type: "string",
                  enum: [
                    "slow_push_in",
                    "slow_pull_out",
                    "pan_horizontal",
                    "pan_vertical",
                  ],
                },
                easing: {
                  type: "string",
                  enum: ["linear", "ease_in_out"],
                },
              },
            },
          },
        },
      },
    },
  };
}

function compileCodexScriptAnalysisInferenceSchema(
  value: unknown,
  structure: ScriptStructure | undefined,
): Record<string, unknown> | null {
  if (
    !isDeepStrictEqual(value, scriptAnalysisSchema) ||
    structure === undefined ||
    structure.sections.length === 0
  ) {
    return null;
  }
  const sectionIds = structure.sections.map(({ id }) => id);
  const sectionIdSchema = () => ({ type: "string", enum: sectionIds });
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://staticcomic.local/schemas/script-analysis-inference.schema.json",
    title: "Script Analysis Inference",
    type: "object",
    additionalProperties: false,
    required: [
      "storyBeats",
      "boundaryCandidates",
      "protagonistCandidates",
      "warnings",
    ],
    properties: {
      storyBeats: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["summary", "kind", "sectionId", "importance"],
          properties: {
            summary: { type: "string" },
            kind: {
              type: "string",
              enum: [
                "hook",
                "setup",
                "escalation",
                "turn",
                "climax",
                "resolution",
                "ending_hook",
                "transition",
              ],
            },
            sectionId: sectionIdSchema(),
            importance: { type: "number" },
          },
        },
      },
      boundaryCandidates: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "afterSectionId",
            "storyCompleteness",
            "reason",
            "endsWithHook",
          ],
          properties: {
            afterSectionId: sectionIdSchema(),
            storyCompleteness: { type: "number" },
            reason: { type: "string" },
            endsWithHook: { type: "boolean" },
          },
        },
      },
      protagonistCandidates: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["name", "aliases", "evidenceSectionIds", "confidence"],
          properties: {
            name: { type: "string" },
            aliases: { type: "array", items: { type: "string" } },
            evidenceSectionIds: {
              type: "array",
              items: sectionIdSchema(),
            },
            confidence: { type: "number" },
          },
        },
      },
      warnings: { type: "array", items: { type: "string" } },
    },
  };
}

function compileCodexCharacterDesignerInferenceSchema(
  value: unknown,
  structure: ScriptStructure | undefined,
): Record<string, unknown> | null {
  if (
    !isDeepStrictEqual(value, characterDesignerOutputSchema) ||
    structure === undefined ||
    structure.sections.length === 0
  ) {
    return null;
  }
  const sectionIds = structure.sections.map(({ id }) => id);
  const sectionIdSchema = () => ({ type: "string", enum: sectionIds });
  const nullableTextSchema = () => ({ type: ["string", "null"] });
  const visualProfile = {
    type: "object",
    additionalProperties: false,
    required: [
      "height",
      "occupation",
      "temperament",
      "personality",
      "age",
      "facialFeatures",
      "costumeAndProps",
    ],
    properties: {
      height: { type: "string" },
      occupation: { type: "string" },
      temperament: { type: "string" },
      personality: { type: "string" },
      age: { type: "string" },
      facialFeatures: { type: "string" },
      costumeAndProps: { type: "string" },
    },
  };
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://staticcomic.local/schemas/character-designer-inference.schema.json",
    title: "Character Designer Inference",
    type: "object",
    additionalProperties: false,
    required: ["protagonists", "textIdentities"],
    properties: {
      protagonists: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["name", "aliases", "evidenceSectionIds", "states"],
          properties: {
            name: { type: "string" },
            aliases: { type: "array", items: { type: "string" } },
            evidenceSectionIds: {
              type: "array",
              items: sectionIdSchema(),
            },
            states: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: [
                  "label",
                  "stateBasis",
                  "stateDescription",
                  "evidenceSectionIds",
                  "identityPrompt",
                  "negativePrompt",
                  "visualProfile",
                ],
                properties: {
                  label: { type: "string" },
                  stateBasis: {
                    type: "string",
                    enum: ["age", "clothing", "form"],
                  },
                  stateDescription: { type: "string" },
                  evidenceSectionIds: {
                    type: "array",
                    items: sectionIdSchema(),
                  },
                  identityPrompt: { type: "string" },
                  negativePrompt: nullableTextSchema(),
                  visualProfile,
                },
              },
            },
          },
        },
      },
      textIdentities: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "kind",
            "name",
            "aliases",
            "description",
            "negativeDescription",
            "evidenceSectionIds",
          ],
          properties: {
            kind: {
              type: "string",
              enum: ["supporting_character", "setting", "prop"],
            },
            name: { type: "string" },
            aliases: { type: "array", items: { type: "string" } },
            description: { type: "string" },
            negativeDescription: nullableTextSchema(),
            evidenceSectionIds: {
              type: "array",
              items: sectionIdSchema(),
            },
          },
        },
      },
    },
  };
}

function compileCodexSchemaNode(
  value: unknown,
  state: CodexSchemaCompilationState,
  depth: number,
): Record<string, unknown> {
  if (depth > maximumCodexSchemaDepth) {
    throw new Error("Codex output Schema exceeds its depth budget");
  }
  state.nodes += 1;
  if (state.nodes > maximumCodexSchemaNodes) {
    throw new Error("Codex output Schema exceeds its node budget");
  }
  if (typeof value === "boolean") {
    throw new Error("Codex output Schema does not support boolean schemas");
  }
  if (!isRecord(value)) {
    throw new Error("Codex output Schema contains an invalid child Schema");
  }
  for (const keyword of unsupportedCodexSchemaKeywords) {
    if (value[keyword] !== undefined) {
      throw new Error(`Codex output Schema does not support ${keyword}`);
    }
  }
  assertSupportedCodexSchemaType(value.type);
  accountCodexSchemaLiteralBudgets(value, state);

  const compiled = Object.fromEntries(Object.entries(value));
  projectCodexConst(value, compiled);
  for (const keyword of codexValidationKeywordsToOmit) {
    delete compiled[keyword];
  }
  const properties = compileSchemaMap(
    value.properties,
    state,
    depth,
    "properties",
  );
  if (properties !== undefined) {
    compiled.properties = properties;
  }
  for (const keyword of ["$defs", "definitions"] as const) {
    const definitions = compileSchemaMap(value[keyword], state, depth, keyword);
    if (definitions !== undefined) {
      compiled[keyword] = definitions;
    }
  }
  if (value.items !== undefined) {
    compiled.items = compileCodexSchemaNode(value.items, state, depth + 1);
  }
  if (value.anyOf !== undefined) {
    if (
      !isRedundantPresenceAnyOf(value.anyOf, value.properties, state, depth)
    ) {
      if (!Array.isArray(value.anyOf) || value.anyOf.length === 0) {
        throw new Error("Codex output Schema contains an invalid anyOf");
      }
      compiled.anyOf = value.anyOf.map((alternative) =>
        compileCodexSchemaNode(alternative, state, depth + 1),
      );
    } else {
      delete compiled.anyOf;
    }
  }

  const types = schemaTypes(compiled.type);
  const hasObjectKeywords =
    properties !== undefined ||
    value.required !== undefined ||
    value.additionalProperties !== undefined;
  if (types.includes("object") || hasObjectKeywords) {
    const strictProperties = properties ?? {};
    if (
      compiled.type !== undefined &&
      !schemaTypes(compiled.type).includes("object")
    ) {
      throw new Error("Codex output Schema contains conflicting object type");
    }
    if (value.additionalProperties !== false) {
      throw new Error("Codex output Schema cannot project an open object");
    }
    if (value.const !== undefined || value.enum !== undefined) {
      throw new Error(
        "Codex output Schema cannot project object const or enum",
      );
    }
    assertDeclaredRequiredProperties(value.required, strictProperties);
    compiled.type ??= "object";
    compiled.properties = strictProperties;
    compiled.required = Object.keys(strictProperties);
    compiled.additionalProperties = false;
  }
  return compiled;
}

function projectCodexConst(
  schema: Readonly<Record<string, unknown>>,
  compiled: Record<string, unknown>,
): void {
  if (schema.const === undefined) {
    return;
  }
  compiled.enum = codexProjectedEnumValues(schema);
  delete compiled.const;
}

function accountCodexSchemaLiteralBudgets(
  schema: Readonly<Record<string, unknown>>,
  state: CodexSchemaCompilationState,
): void {
  const enumValues = codexProjectedEnumValues(schema);
  if (enumValues === undefined) {
    return;
  }
  state.enumValues += enumValues.length;
  if (state.enumValues > maximumCodexSchemaEnumValues) {
    throw new Error("Codex output Schema exceeds its enum value budget");
  }
  const enumStringCharacters = enumValues.reduce<number>(
    (total, value) => total + schemaLiteralStringCharacters(value),
    0,
  );
  if (
    enumValues.length > largeCodexStringEnumThreshold &&
    enumStringCharacters > maximumLargeCodexStringEnumCharacters
  ) {
    throw new Error("Codex output Schema exceeds its large enum budget");
  }
  addCodexSchemaStringCharacters(state, enumStringCharacters);
}

function codexProjectedEnumValues(
  schema: Readonly<Record<string, unknown>>,
): readonly unknown[] | undefined {
  if (schema.const !== undefined) {
    if (
      schema.enum !== undefined &&
      (!Array.isArray(schema.enum) ||
        !schema.enum.some((value) => isDeepStrictEqual(value, schema.const)))
    ) {
      throw new Error("Codex output Schema has conflicting const and enum");
    }
    return [schema.const];
  }
  if (schema.enum === undefined) {
    return undefined;
  }
  if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
    throw new Error("Codex output Schema contains an invalid enum");
  }
  return schema.enum;
}

function schemaLiteralStringCharacters(value: unknown): number {
  if (typeof value === "string") {
    return value.length;
  }
  return JSON.stringify(value)?.length ?? 0;
}

function addCodexSchemaStringCharacters(
  state: CodexSchemaCompilationState,
  characters: number,
): void {
  state.stringCharacters += characters;
  if (state.stringCharacters > maximumCodexSchemaStringCharacters) {
    throw new Error("Codex output Schema exceeds its string character budget");
  }
}

function assertSupportedCodexSchemaType(value: unknown): void {
  if (value === undefined) {
    return;
  }
  if (typeof value === "string") {
    if (!supportedCodexSchemaTypes.has(value)) {
      throw new Error("Codex output Schema contains an unsupported type");
    }
    return;
  }
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    new Set(value).size !== 2 ||
    !value.includes("null") ||
    value.some(
      (type) =>
        typeof type !== "string" || !supportedCodexSchemaTypes.has(type),
    )
  ) {
    throw new Error("Codex output Schema contains an unsupported type union");
  }
}

function assertDeclaredRequiredProperties(
  value: unknown,
  properties: Readonly<Record<string, unknown>>,
): void {
  if (value === undefined) {
    return;
  }
  if (
    !Array.isArray(value) ||
    value.some((name) => typeof name !== "string") ||
    new Set(value).size !== value.length ||
    value.some((name) => !Object.hasOwn(properties, name as string))
  ) {
    throw new Error("Codex output Schema contains undeclared required fields");
  }
}

function compileSchemaMap(
  value: unknown,
  state: CodexSchemaCompilationState,
  depth: number,
  keyword: string,
): Record<string, Record<string, unknown>> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error(`Codex output Schema contains invalid ${keyword}`);
  }
  return Object.fromEntries(
    Object.entries(value).map(([name, schema]) => {
      addCodexSchemaStringCharacters(state, name.length);
      return [name, compileCodexSchemaNode(schema, state, depth + 1)];
    }),
  );
}

function isRedundantPresenceAnyOf(
  value: unknown,
  declaredProperties: unknown,
  state: CodexSchemaCompilationState,
  depth: number,
): boolean {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !isRecord(declaredProperties)
  ) {
    return false;
  }
  let omittedSchemaNodes = 0;
  for (const alternative of value) {
    if (!isRecord(alternative)) {
      return false;
    }
    const keys = Object.keys(alternative);
    const alternativeProperties = alternative.properties;
    const alternativeRequired = alternative.required;
    if (
      keys.some((key) => key !== "properties" && key !== "required") ||
      !isRecord(alternativeProperties) ||
      !Array.isArray(alternativeRequired)
    ) {
      return false;
    }
    const propertyNames = Object.keys(alternativeProperties);
    if (
      propertyNames.length === 0 ||
      propertyNames.length !== alternativeRequired.length ||
      alternativeRequired.some((name) => typeof name !== "string")
    ) {
      return false;
    }
    const requiredNames = new Set(alternativeRequired as string[]);
    if (
      requiredNames.size !== propertyNames.length ||
      propertyNames.some(
        (name) =>
          alternativeProperties[name] !== true ||
          !requiredNames.has(name) ||
          !Object.hasOwn(declaredProperties, name),
      )
    ) {
      return false;
    }
    if (depth + 2 > maximumCodexSchemaDepth) {
      throw new Error("Codex output Schema exceeds its depth budget");
    }
    omittedSchemaNodes += 1 + propertyNames.length;
    if (state.nodes + omittedSchemaNodes > maximumCodexSchemaNodes) {
      throw new Error("Codex output Schema exceeds its node budget");
    }
  }
  state.nodes += omittedSchemaNodes;
  return true;
}

function schemaTypes(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [value];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

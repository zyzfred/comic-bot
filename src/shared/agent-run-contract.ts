import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import agentRunSchema from "../../docs/schemas/agent-run.schema.json";
import type { AgentRole } from "./agent-profile-contract";

export type AgentRunStatus =
  | "queued"
  | "running"
  | "waiting_for_user"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface AgentRunProblem {
  code: string;
  messageKey: string;
  retryable: boolean;
}

export interface AgentRunOutput {
  relativePath: string;
  sha256: string;
  schemaId: string;
  valid: true;
}

export interface AgentRunTokenUsage {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
}

export type AgentRunUsage = AgentRunTokenUsage &
  (
    | { providerCost: number; currency: string }
    | { providerCost?: never; currency?: never }
  );

export interface AgentRunDocument {
  schemaVersion: 2;
  id: string;
  projectId: string;
  sourceId?: string;
  retryOfRunId?: string;
  profileId: string;
  role: AgentRole;
  attempt: number;
  status: AgentRunStatus;
  startedAt: string;
  finishedAt?: string;
  profileSha256: string;
  outputSchemaSha256: string;
  promptSha256: string;
  runner: {
    kind: "codex" | "kimi" | "custom";
    installationId: string;
    version: string;
    adapterVersion: string;
    executionFingerprint: string;
    argumentsRedacted: "<redacted>"[];
  };
  model: string;
  reasoningEffort?:
    "low" | "medium" | "high" | "xhigh" | "max" | "provider_default";
  skills: Array<{ id: string; sha256: string }>;
  inputHashes: Record<string, string>;
  output?: AgentRunOutput;
  eventsPath: string;
  usage?: AgentRunUsage;
  problem?: AgentRunProblem;
  secretSlotIds: string[];
}

export type AgentRunEventType =
  "started" | "succeeded" | "failed" | "cancelled" | "interrupted";

export interface AgentRunEvent {
  schemaVersion: 2;
  runId: string;
  sequence: number;
  type: AgentRunEventType;
  occurredAt: string;
  output?: AgentRunOutput;
  usage?: AgentRunUsage;
  problem?: AgentRunProblem;
}

export class AgentRunContractProblem extends Error {
  constructor(readonly code: "agent_run.invalid" | "agent_run.resource_limit") {
    super(code);
    this.name = "AgentRunContractProblem";
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const MAX_VALUE_DEPTH = 16;
const MAX_VALUE_NODES = 10_000;
const MAX_VALUE_STRING_UNITS = 1_000_000;
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const MAX_EVENT_BYTES = 128 * 1024;
const validateAgentRunDocument = ajv.compile<AgentRunDocument>(agentRunSchema);
const validateAgentRunEvent = ajv.compile<AgentRunEvent>({
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "runId", "sequence", "type", "occurredAt"],
  properties: {
    schemaVersion: { const: 2 },
    runId: {
      type: "string",
      pattern: "^agent_run_[A-Za-z0-9_-]{1,150}$",
      maxLength: 160,
    },
    sequence: { type: "integer", minimum: 1, maximum: 1_000_000 },
    type: {
      enum: ["started", "succeeded", "failed", "cancelled", "interrupted"],
    },
    occurredAt: { type: "string", format: "date-time" },
    output: { $ref: `${agentRunSchema.$id}#/properties/output` },
    usage: { $ref: `${agentRunSchema.$id}#/properties/usage` },
    problem: { $ref: `${agentRunSchema.$id}#/$defs/problem` },
  },
  allOf: [
    {
      if: {
        properties: { type: { const: "succeeded" } },
        required: ["type"],
      },
      then: {
        properties: { output: true, usage: true, problem: false },
        required: ["output"],
      },
    },
    {
      if: {
        properties: { type: { enum: ["failed", "interrupted"] } },
        required: ["type"],
      },
      then: {
        properties: { output: false, usage: true, problem: true },
        required: ["problem"],
      },
    },
    {
      if: {
        properties: { type: { const: "cancelled" } },
        required: ["type"],
      },
      then: {
        properties: { output: false, usage: false, problem: true },
        required: ["problem"],
      },
    },
    {
      if: {
        properties: { type: { const: "started" } },
        required: ["type"],
      },
      then: {
        properties: { output: false, usage: false, problem: false },
      },
    },
  ],
});

export function assertAgentRunDocument(value: unknown): AgentRunDocument {
  assertJsonResourceBudget(value);
  if (!validateAgentRunDocument(value)) {
    throw new AgentRunContractProblem("agent_run.invalid");
  }
  if (value.eventsPath !== `agents/runs/${value.id}.events.jsonl`) {
    throw new AgentRunContractProblem("agent_run.invalid");
  }
  if (value.retryOfRunId === value.id) {
    throw new AgentRunContractProblem("agent_run.invalid");
  }
  if (
    value.finishedAt !== undefined &&
    Date.parse(value.finishedAt) < Date.parse(value.startedAt)
  ) {
    throw new AgentRunContractProblem("agent_run.invalid");
  }
  return value;
}

export function assertAgentRunEvent(value: unknown): AgentRunEvent {
  assertJsonResourceBudget(value);
  if (!validateAgentRunEvent(value)) {
    throw new AgentRunContractProblem("agent_run.invalid");
  }
  return value;
}

export function serializeAgentRunDocument(value: unknown): string {
  return serializeCanonical(
    assertAgentRunDocument(value),
    MAX_DOCUMENT_BYTES,
    true,
  );
}

export function serializeAgentRunEvent(value: unknown): string {
  return serializeCanonical(assertAgentRunEvent(value), MAX_EVENT_BYTES, false);
}

function serializeCanonical(
  value: unknown,
  maxBytes: number,
  pretty: boolean,
): string {
  const serialized = `${JSON.stringify(
    sortObjectKeys(value),
    null,
    pretty ? 2 : undefined,
  )}\n`;
  if (new TextEncoder().encode(serialized).byteLength > maxBytes) {
    throw new AgentRunContractProblem("agent_run.resource_limit");
  }
  return serialized;
}

function assertJsonResourceBudget(value: unknown): void {
  let nodes = 0;
  let stringUnits = 0;
  const active = new WeakSet<object>();

  function visit(current: unknown, depth: number): void {
    nodes += 1;
    if (nodes > MAX_VALUE_NODES || depth > MAX_VALUE_DEPTH) {
      throw new AgentRunContractProblem("agent_run.resource_limit");
    }
    if (typeof current === "string") {
      stringUnits += current.length;
      if (stringUnits > MAX_VALUE_STRING_UNITS) {
        throw new AgentRunContractProblem("agent_run.resource_limit");
      }
      return;
    }
    if (current === null || typeof current !== "object") {
      return;
    }
    if (active.has(current)) {
      throw new AgentRunContractProblem("agent_run.resource_limit");
    }
    active.add(current);
    for (const [key, child] of Object.entries(current)) {
      stringUnits += key.length;
      if (stringUnits > MAX_VALUE_STRING_UNITS) {
        throw new AgentRunContractProblem("agent_run.resource_limit");
      }
      visit(child, depth + 1);
    }
    active.delete(current);
  }

  visit(value, 0);
}

function sortObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortObjectKeys);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, child]) => [key, sortObjectKeys(child)]),
    );
  }
  return value;
}

import { expect, test } from "vitest";

import {
  assertAgentRunDocument,
  assertAgentRunEvent,
  serializeAgentRunDocument,
  serializeAgentRunEvent,
  type AgentRunDocument,
} from "../../src/shared/agent-run-contract";

test("a completed Agent Run keeps only portable audit provenance", () => {
  const document = portableSucceededAgentRun();

  expect(assertAgentRunDocument(document)).toEqual(document);
});

test("an Agent Run accepts provider cost only with a three-letter uppercase currency", () => {
  const document = portableSucceededAgentRun();
  document.usage = {
    ...document.usage,
    providerCost: 0.25,
    currency: "USD",
  };

  expect(assertAgentRunDocument(document)).toEqual(document);
});

test.each([
  ["provider cost without currency", { providerCost: 0.25 }],
  ["currency without provider cost", { currency: "USD" }],
  ["lowercase currency", { providerCost: 0.25, currency: "usd" }],
  [
    "non-ISO-shaped currency",
    { providerCost: 0.25, currency: "TOKEN_FRAGMENT" },
  ],
] as const)("an Agent Run rejects usage with %s", (_label, usage) => {
  const document = portableSucceededAgentRun();
  (document as unknown as { usage: unknown }).usage = usage;

  expect(() => assertAgentRunDocument(document)).toThrowError(
    expect.objectContaining({ code: "agent_run.invalid" }),
  );
});

test("an Agent Run event applies the provider cost and currency pairing rule", () => {
  const event = {
    ...portableSucceededEvent(),
    usage: { providerCost: 0.25 },
  };

  expect(() => assertAgentRunEvent(event)).toThrowError(
    expect.objectContaining({ code: "agent_run.invalid" }),
  );
});

test.each(["inputTokens", "cachedInputTokens", "outputTokens"] as const)(
  "an Agent Run rejects an unsafe %s integer",
  (field) => {
    const document = portableSucceededAgentRun();
    document.usage = { [field]: Number.MAX_SAFE_INTEGER + 1 };

    expect(() => assertAgentRunDocument(document)).toThrowError(
      expect.objectContaining({ code: "agent_run.invalid" }),
    );
  },
);

test("Agent Run documents and events accept a 160-character Run ID", () => {
  const runId = runIdWithLength(160);
  const document = portableSucceededAgentRun();
  document.id = runId;
  document.eventsPath = `agents/runs/${runId}.events.jsonl`;
  const event = { ...portableSucceededEvent(), runId };

  expect(assertAgentRunDocument(document)).toEqual(document);
  expect(assertAgentRunEvent(event)).toEqual(event);
});

test("Agent Run documents and events reject a 161-character Run ID", () => {
  const runId = runIdWithLength(161);
  const document = portableSucceededAgentRun();
  document.id = runId;
  document.eventsPath = `agents/runs/${runId}.events.jsonl`;
  const event = { ...portableSucceededEvent(), runId };

  expect(() => assertAgentRunDocument(document)).toThrowError(
    expect.objectContaining({ code: "agent_run.invalid" }),
  );
  expect(() => assertAgentRunEvent(event)).toThrowError(
    expect.objectContaining({ code: "agent_run.invalid" }),
  );
});

test("Agent Run v2 rejects provisional v1 document and event records", () => {
  const document = {
    ...portableSucceededAgentRun(),
    schemaVersion: 1,
  };
  const event = {
    ...portableSucceededEvent(),
    schemaVersion: 1,
  };

  expect(() => assertAgentRunDocument(document)).toThrowError(
    expect.objectContaining({ code: "agent_run.invalid" }),
  );
  expect(() => assertAgentRunEvent(event)).toThrowError(
    expect.objectContaining({ code: "agent_run.invalid" }),
  );
});

test.each(["Legacy_Skill", "trailing-", "s".repeat(128)])(
  "an Agent Run accepts a safe legacy Profile v1 Skill ID: %s",
  (skillId) => {
    const document = portableSucceededAgentRun();
    document.skills[0]!.id = skillId;

    expect(assertAgentRunDocument(document)).toEqual(document);
  },
);

test.each(["", "../private", "s".repeat(129)])(
  "an Agent Run rejects an empty, path-like, or oversized Skill ID: %s",
  (skillId) => {
    const document = portableSucceededAgentRun();
    document.skills[0]!.id = skillId;

    expect(() => assertAgentRunDocument(document)).toThrowError(
      expect.objectContaining({ code: "agent_run.invalid" }),
    );
  },
);

test("a running Agent Run has no terminal fields yet", () => {
  const document = {
    schemaVersion: 2,
    id: "agent_run_running",
    projectId: "project_contract",
    profileId: "agent_profile_script_editor",
    role: "script_editor",
    attempt: 1,
    status: "running",
    startedAt: "2026-07-28T00:00:00.000Z",
    profileSha256: "a".repeat(64),
    outputSchemaSha256: "b".repeat(64),
    promptSha256: "c".repeat(64),
    runner: {
      kind: "codex",
      installationId: "cli_installation_codex_default",
      version: "1.2.3",
      adapterVersion: "staticcomic-batch/v2",
      executionFingerprint: "d".repeat(64),
      argumentsRedacted: [],
    },
    model: "provider_default",
    reasoningEffort: "provider_default",
    skills: [],
    inputHashes: { source: "f".repeat(64) },
    eventsPath: "agents/runs/agent_run_running.events.jsonl",
    secretSlotIds: [],
  };

  expect(assertAgentRunDocument(document)).toEqual(document);
});

test("Agent Run document serialization is canonical and newline terminated", () => {
  const first = portableSucceededAgentRun();
  first.inputHashes = {
    source: "f".repeat(64),
    structure: "3".repeat(64),
  };
  const second = portableSucceededAgentRun();
  second.inputHashes = {
    structure: "3".repeat(64),
    source: "f".repeat(64),
  };

  const serialized = serializeAgentRunDocument(first);
  expect(serialized).toBe(serializeAgentRunDocument(second));
  expect(serialized.endsWith("\n")).toBe(true);
});

test("an Agent Run events path must belong to that Run ID", () => {
  const document = portableSucceededAgentRun();
  document.eventsPath = "agents/runs/agent_run_other.events.jsonl";

  expect(() => assertAgentRunDocument(document)).toThrowError(
    expect.objectContaining({ code: "agent_run.invalid" }),
  );
});

test("an Agent Run cannot identify itself as its retry origin", () => {
  const document = portableSucceededAgentRun();
  document.retryOfRunId = document.id;

  expect(() => assertAgentRunDocument(document)).toThrowError(
    expect.objectContaining({ code: "agent_run.invalid" }),
  );
});

test("an Agent Run cannot finish before it starts", () => {
  const document = portableSucceededAgentRun();
  document.finishedAt = "2026-07-27T23:59:59.000Z";

  expect(() => assertAgentRunDocument(document)).toThrowError(
    expect.objectContaining({ code: "agent_run.invalid" }),
  );
});

test("failed and cancelled Agent Runs preserve a safe recovery problem", () => {
  for (const status of ["failed", "cancelled"] as const) {
    const document = portableSucceededAgentRun();
    document.status = status;
    delete document.output;
    document.problem = {
      code:
        status === "cancelled" ? "agent.run_interrupted" : "agent.run_failed",
      messageKey:
        status === "cancelled"
          ? "script.analysis.interrupted"
          : "script.analysis.failed",
      retryable: true,
    };

    expect(assertAgentRunDocument(document)).toEqual(document);
  }
});

test("a succeeded Agent Run requires one validated output", () => {
  const document = portableSucceededAgentRun();
  delete document.output;

  expect(() => assertAgentRunDocument(document)).toThrowError(
    expect.objectContaining({ code: "agent_run.invalid" }),
  );
});

test.each([
  [
    "succeeded with a problem",
    (document: AgentRunDocument) => {
      document.problem = {
        code: "agent.run_failed",
        messageKey: "script.analysis.failed",
        retryable: false,
      };
    },
  ],
  [
    "failed without a problem",
    (document: AgentRunDocument) => {
      document.status = "failed";
      delete document.output;
    },
  ],
  [
    "failed with an output",
    (document: AgentRunDocument) => {
      document.status = "failed";
      document.problem = {
        code: "agent.run_failed",
        messageKey: "script.analysis.failed",
        retryable: true,
      };
    },
  ],
  [
    "interrupted without a problem",
    (document: AgentRunDocument) => {
      (document as unknown as { status: string }).status = "interrupted";
      delete document.output;
    },
  ],
  [
    "cancelled with an output",
    (document: AgentRunDocument) => {
      document.status = "cancelled";
    },
  ],
] as const)("an Agent Run rejects %s", (_label, mutate) => {
  const document = portableSucceededAgentRun();
  mutate(document);

  expect(() => assertAgentRunDocument(document)).toThrowError(
    expect.objectContaining({ code: "agent_run.invalid" }),
  );
});

test("an Agent Run event accepts only canonical audit fields", () => {
  const event = {
    schemaVersion: 2,
    runId: "agent_run_contract",
    sequence: 1,
    type: "started",
    occurredAt: "2026-07-28T00:00:00.000Z",
  } as const;

  expect(assertAgentRunEvent(event)).toEqual(event);
});

test("a succeeded event carries the validated output needed for recovery", () => {
  const event = portableSucceededEvent();

  expect(assertAgentRunEvent(event)).toEqual(event);
});

test("a failed or interrupted event carries a safe problem and may carry usage", () => {
  for (const type of ["failed", "interrupted"] as const) {
    const event = {
      schemaVersion: 2,
      runId: "agent_run_contract",
      sequence: 4,
      type,
      occurredAt: "2026-07-28T00:01:00.000Z",
      problem: {
        code: "agent.run_interrupted",
        messageKey: "script.analysis.interrupted",
        retryable: true,
      },
      usage: { inputTokens: 100, outputTokens: 10 },
    } as const;

    expect(assertAgentRunEvent(event)).toEqual(event);
  }
});

test("a cancelled event requires a safe problem", () => {
  const event = {
    schemaVersion: 2,
    runId: "agent_run_contract",
    sequence: 5,
    type: "cancelled",
    occurredAt: "2026-07-28T00:01:00.000Z",
    problem: {
      code: "agent.run_cancelled",
      messageKey: "script.analysis.cancelled",
      retryable: false,
    },
  } as const;

  expect(assertAgentRunEvent(event)).toEqual(event);
});

test("Agent Run event serialization is canonical JSONL", () => {
  const serialized = serializeAgentRunEvent(portableSucceededEvent());

  expect(serialized.endsWith("\n")).toBe(true);
  expect(serialized.slice(0, -1)).not.toContain("\n");
  expect(JSON.parse(serialized)).toEqual(portableSucceededEvent());
});

test("Agent Run serializers reject cyclic values before traversing them", () => {
  const cyclic = portableSucceededAgentRun() as unknown as Record<
    string,
    unknown
  >;
  cyclic.cyclic = cyclic;

  expect(() => serializeAgentRunDocument(cyclic)).toThrowError(
    expect.objectContaining({ code: "agent_run.resource_limit" }),
  );
});

test.each(["rawProviderPayload", "rawError"])(
  "an Agent Run event rejects %s",
  (forbiddenField) => {
    const event: Record<string, unknown> = {
      schemaVersion: 2,
      runId: "agent_run_contract",
      sequence: 2,
      type: "failed",
      occurredAt: "2026-07-28T00:01:00.000Z",
      problem: {
        code: "agent.run_failed",
        messageKey: "script.analysis.failed",
        retryable: true,
      },
      [forbiddenField]: { message: "provider output must not persist" },
    };

    expect(() => assertAgentRunEvent(event)).toThrowError(
      expect.objectContaining({ code: "agent_run.invalid" }),
    );
  },
);

test.each([
  [
    "started",
    {
      code: "agent.unexpected",
      messageKey: "script.analysis.failed",
      retryable: false,
    },
  ],
  [
    "succeeded",
    {
      code: "agent.unexpected",
      messageKey: "script.analysis.failed",
      retryable: false,
    },
  ],
  ["failed", undefined],
  ["cancelled", undefined],
  ["interrupted", undefined],
] as const)(
  "an Agent Run %s event rejects an inconsistent problem",
  (type, problem) => {
    const event = {
      schemaVersion: 2,
      runId: "agent_run_contract",
      sequence: 3,
      type,
      occurredAt: "2026-07-28T00:01:00.000Z",
      ...(problem === undefined ? {} : { problem }),
    };

    expect(() => assertAgentRunEvent(event)).toThrowError(
      expect.objectContaining({ code: "agent_run.invalid" }),
    );
  },
);

test.each([
  ["started", "output"],
  ["started", "usage"],
  ["succeeded", "missing output"],
  ["failed", "output"],
  ["interrupted", "output"],
  ["cancelled", "usage"],
] as const)("a %s event rejects terminal metadata state %s", (type, state) => {
  const event: Record<string, unknown> = {
    schemaVersion: 2,
    runId: "agent_run_contract",
    sequence: 6,
    type,
    occurredAt: "2026-07-28T00:01:00.000Z",
  };
  if (["failed", "interrupted", "cancelled"].includes(type)) {
    event.problem = {
      code: "agent.run_failed",
      messageKey: "script.analysis.failed",
      retryable: true,
    };
  }
  if (state === "output") {
    event.output = portableSucceededAgentRun().output;
  }
  if (state === "usage") {
    event.usage = { inputTokens: 1 };
  }

  expect(() => assertAgentRunEvent(event)).toThrowError(
    expect.objectContaining({ code: "agent_run.invalid" }),
  );
});

function portableSucceededEvent() {
  const document = portableSucceededAgentRun();
  return {
    schemaVersion: 2,
    runId: document.id,
    sequence: 2,
    type: "succeeded",
    occurredAt: document.finishedAt,
    output: document.output,
    usage: document.usage,
  } as const;
}

function runIdWithLength(length: number): string {
  return `agent_run_${"a".repeat(length - "agent_run_".length)}`;
}

function portableSucceededAgentRun(): AgentRunDocument {
  return {
    schemaVersion: 2,
    id: "agent_run_contract",
    projectId: "project_contract",
    sourceId: "source_contract",
    profileId: "agent_profile_script_editor",
    role: "script_editor",
    attempt: 1,
    status: "succeeded",
    startedAt: "2026-07-28T00:00:00.000Z",
    finishedAt: "2026-07-28T00:01:00.000Z",
    profileSha256: "a".repeat(64),
    outputSchemaSha256: "b".repeat(64),
    promptSha256: "c".repeat(64),
    runner: {
      kind: "codex",
      installationId: "cli_installation_codex_default",
      version: "1.2.3",
      adapterVersion: "staticcomic-batch/v2",
      executionFingerprint: "d".repeat(64),
      argumentsRedacted: ["<redacted>"],
    },
    model: "provider_default",
    reasoningEffort: "provider_default",
    skills: [
      {
        id: "staticcomic-script-editor",
        sha256: "e".repeat(64),
      },
    ],
    inputHashes: {
      source: "f".repeat(64),
    },
    output: {
      relativePath:
        `sources/analysis/source_contract.${"2".repeat(64)}.` +
        `${"1".repeat(64)}.analysis.json`,
      sha256: "1".repeat(64),
      schemaId: "script-analysis/v2",
      valid: true,
    },
    eventsPath: "agents/runs/agent_run_contract.events.jsonl",
    secretSlotIds: [],
    usage: {
      inputTokens: 100,
      cachedInputTokens: 25,
      outputTokens: 50,
    },
  };
}

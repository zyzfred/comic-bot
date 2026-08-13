import { createHash } from "node:crypto";
import {
  link,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, test, vi } from "vitest";

import {
  LocalBatchAgentProblem,
  LocalBatchAgentRunner,
  type LocalBatchAgentRunnerOptions,
  type LocalBatchAgentRuntime,
  type LocalBatchAgentRuntimeResolver,
} from "../../src/agents/local-batch-agent-runner";
import type { BatchAgentRunRequest } from "../../src/agents/batch-agent-runner";
import { createBatchProviderAdapter } from "../../src/agents/batch-provider-adapters";
import { hashProjectSkillPackage } from "../../src/project-store/project-skill-package";
import type { AgentSkillBinding } from "../../src/shared/agent-profile-contract";

const skillHardLinkRace = vi.hoisted(() => ({
  outsidePath: null as string | null,
  targetPath: null as string | null,
  triggered: false,
}));
const skillAncestorSwapRace = vi.hoisted(() => ({
  destinationSuffix: null as string | null,
  outsideDirectory: null as string | null,
  preservedDirectory: null as string | null,
  restored: false,
  sourceDirectory: null as string | null,
  swapped: false,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: async (...arguments_: Parameters<typeof actual.lstat>) => {
      const metadata = await actual.lstat(...arguments_);
      if (
        !skillAncestorSwapRace.swapped &&
        String(arguments_[0]) === skillAncestorSwapRace.sourceDirectory &&
        skillAncestorSwapRace.outsideDirectory !== null &&
        skillAncestorSwapRace.preservedDirectory !== null
      ) {
        await actual.rename(
          arguments_[0],
          skillAncestorSwapRace.preservedDirectory,
        );
        await actual.symlink(
          skillAncestorSwapRace.outsideDirectory,
          arguments_[0],
          "dir",
        );
        skillAncestorSwapRace.swapped = true;
      }
      return metadata;
    },
    open: async (...arguments_: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...arguments_);
      if (
        !skillHardLinkRace.triggered &&
        String(arguments_[0]) === skillHardLinkRace.targetPath &&
        skillHardLinkRace.outsidePath !== null
      ) {
        await actual.link(arguments_[0], skillHardLinkRace.outsidePath);
        skillHardLinkRace.triggered = true;
      }
      return handle;
    },
    writeFile: async (...arguments_: Parameters<typeof actual.writeFile>) => {
      await actual.writeFile(...arguments_);
      if (
        skillAncestorSwapRace.swapped &&
        !skillAncestorSwapRace.restored &&
        skillAncestorSwapRace.destinationSuffix !== null &&
        String(arguments_[0]).endsWith(
          skillAncestorSwapRace.destinationSuffix,
        ) &&
        skillAncestorSwapRace.sourceDirectory !== null &&
        skillAncestorSwapRace.preservedDirectory !== null
      ) {
        await actual.unlink(skillAncestorSwapRace.sourceDirectory);
        await actual.rename(
          skillAncestorSwapRace.preservedDirectory,
          skillAncestorSwapRace.sourceDirectory,
        );
        skillAncestorSwapRace.restored = true;
      }
    },
  };
});

const fixturePath = fileURLToPath(
  new URL("../fixtures/fake-batch-agent.mjs", import.meta.url),
);
const productionScriptAnalysisSchemaPath = fileURLToPath(
  new URL("../../docs/schemas/script-analysis.schema.json", import.meta.url),
);
const productionCharacterDesignerSchemaPath = fileURLToPath(
  new URL(
    "../../docs/schemas/character-designer-output.schema.json",
    import.meta.url,
  ),
);
const productionStoryboardDirectorSchemaPath = fileURLToPath(
  new URL(
    "../../docs/schemas/storyboard-director-output.schema.json",
    import.meta.url,
  ),
);

test("provider adapters own safe failure-stage observation", () => {
  const request = {
    executableArguments: [],
    model: { strategy: "provider_default" as const },
    prompt: "fixture",
    stagePath: "/tmp/static-comic-provider-stage",
    schemaPath: "/tmp/static-comic-provider-schema.json",
    resultPath: "/tmp/static-comic-provider-result.json",
    skillDirectories: [],
    filesystem: "stage_workspace_write" as const,
  };
  const codex = createBatchProviderAdapter({ ...request, protocol: "codex" });
  const kimi = createBatchProviderAdapter({ ...request, protocol: "kimi" });

  expect(codex.failureDiagnosticStage).toBe("before_protocol_output");
  expect(codex.terminalState).toBe("pending");
  codex.acceptRecord({
    type: "turn.failed",
    error: { message: "authentication failed: PRIVATE_PROVIDER_TEXT" },
  });
  kimi.acceptRecord({ type: "turn.failed" });

  expect(codex.failureDiagnosticStage).toBe("turn_failed");
  expect(codex.failureDiagnosticClass).toBe("authentication");
  expect(codex.terminalState).toBe("failed");
  expect(kimi.failureDiagnosticStage).toBeUndefined();
  expect(kimi.failureDiagnosticClass).toBeUndefined();
  expect(kimi.terminalState).toBe("pending");
  expect(
    JSON.stringify({
      stage: codex.failureDiagnosticStage,
      failureClass: codex.failureDiagnosticClass,
    }),
  ).not.toContain("PRIVATE_PROVIDER_TEXT");
});

test("Codex classifies only error-shaped records with a fixed allowlist", () => {
  const request = {
    executableArguments: [],
    model: { strategy: "provider_default" as const },
    prompt: "fixture",
    stagePath: "/tmp/static-comic-provider-stage",
    schemaPath: "/tmp/static-comic-provider-schema.json",
    resultPath: "/tmp/static-comic-provider-result.json",
    skillDirectories: [],
    filesystem: "stage_workspace_write" as const,
  };
  const codex = createBatchProviderAdapter({ ...request, protocol: "codex" });

  codex.acceptRecord({
    type: "item.completed",
    item: {
      type: "error",
      error: { code: "rate_limit_exceeded" },
    },
  });

  expect(codex.failureDiagnosticStage).toBe("turn_error_observed");
  expect(codex.failureDiagnosticClass).toBe("authorization_or_quota");
});

test.each([
  ["认证", "authentication required: PRIVATE_PROVIDER_TEXT", "authentication"],
  [
    "权限或额度",
    "rate limit exceeded: PRIVATE_PROVIDER_TEXT",
    "authorization_or_quota",
  ],
  ["网络", "connection timed out: PRIVATE_PROVIDER_TEXT", "network"],
  ["服务端", "service unavailable: PRIVATE_PROVIDER_TEXT", "service"],
  ["配置", "invalid output schema: PRIVATE_PROVIDER_TEXT", "configuration"],
  ["未知", "PRIVATE_PROVIDER_TEXT", "unknown"],
] as const)(
  "Codex reduces %s hints to a fixed failure class",
  (_label, hint, expected) => {
    const codex = createBatchProviderAdapter({
      executableArguments: [],
      protocol: "codex",
      model: { strategy: "provider_default" },
      prompt: "fixture",
      stagePath: "/tmp/static-comic-provider-stage",
      schemaPath: "/tmp/static-comic-provider-schema.json",
      resultPath: "/tmp/static-comic-provider-result.json",
      skillDirectories: [],
      filesystem: "stage_workspace_write",
    });

    codex.acceptRecord({ type: "error", message: hint });

    expect(codex.failureDiagnosticClass).toBe(expected);
    expect(JSON.stringify(codex.failureDiagnosticClass)).not.toContain(
      "PRIVATE_PROVIDER_TEXT",
    );
  },
);

test("Codex does not classify an ordinary provider item", () => {
  const codex = createBatchProviderAdapter({
    executableArguments: [],
    protocol: "codex",
    model: { strategy: "provider_default" },
    prompt: "fixture",
    stagePath: "/tmp/static-comic-provider-stage",
    schemaPath: "/tmp/static-comic-provider-schema.json",
    resultPath: "/tmp/static-comic-provider-result.json",
    skillDirectories: [],
    filesystem: "stage_workspace_write",
  });

  codex.acceptRecord({
    type: "item.completed",
    item: {
      type: "assistant_message",
      message: "network PRIVATE_PROVIDER_TEXT",
    },
  });

  expect(codex.failureDiagnosticClass).toBe("unknown");
});
const productionPromptWriterSchemaPath = fileURLToPath(
  new URL(
    "../../docs/schemas/prompt-writer-output.schema.json",
    import.meta.url,
  ),
);
const temporaryRoots: string[] = [];

afterEach(async () => {
  skillHardLinkRace.outsidePath = null;
  skillHardLinkRace.targetPath = null;
  skillHardLinkRace.triggered = false;
  skillAncestorSwapRace.destinationSuffix = null;
  skillAncestorSwapRace.outsideDirectory = null;
  skillAncestorSwapRace.preservedDirectory = null;
  skillAncestorSwapRace.restored = false;
  skillAncestorSwapRace.sourceDirectory = null;
  skillAncestorSwapRace.swapped = false;
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("Codex accepts JSONL progress but reads the result only from --output-last-message", async () => {
  const context = await testContext("codex", "success");
  const result = await context.runner.run(context.request);

  expect(result).toEqual({
    structuredOutput: { authority: "codex-output-last-message" },
    usage: { inputTokens: 11, cachedInputTokens: 3, outputTokens: 7 },
  });
  const args = JSON.parse(await readFile(context.argvPath, "utf8")) as string[];
  expect(args).toContain("--json");
  expect(args).toContain("--output-schema");
  expect(args).toContain("--output-last-message");
  expect(args).toContain("--ephemeral");
  expect(args).toContain("--strict-config");
  expect(args).not.toContain("--sandbox");
  expect(args).toContain('default_permissions="staticcomic_stage"');
  expect(args).toContain(
    'permissions.staticcomic_stage.filesystem={ ":minimal" = "read", ":workspace_roots" = { "." = "write" } }',
  );
  expect(args).toContain("permissions.staticcomic_stage.network.enabled=false");
});

test("Codex read-only roles receive only minimal platform and staged read access", async () => {
  const context = await testContext("codex", "success");
  context.runtime.filesystem = "read_only";

  await context.runner.run(context.request);

  const args = JSON.parse(await readFile(context.argvPath, "utf8")) as string[];
  expect(args).toContain(
    'permissions.staticcomic_stage.filesystem={ ":minimal" = "read", ":workspace_roots" = { "." = "read" } }',
  );
  expect(args).not.toContain("--sandbox");
});

test("Codex compiles the production Script Analysis contract into a strict Provider Schema", async () => {
  const schemaContents = await readFile(
    productionScriptAnalysisSchemaPath,
    "utf8",
  );
  const context = await testContext(
    "codex",
    "strict-output-schema",
    {},
    undefined,
    schemaContents,
  );

  await expect(context.runner.run(context.request)).resolves.toMatchObject({
    structuredOutput: { authority: "codex-output-last-message" },
  });
  await expect(
    readFile(context.runtime.outputSchemaPath, "utf8"),
  ).resolves.toBe(schemaContents);
});

test("Codex retains portable Schema identity needed by relative references", async () => {
  const schemaContents = JSON.stringify({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://staticcomic.local/schemas/relative-root.schema.json",
    title: "Relative Reference Root",
    type: "object",
    additionalProperties: false,
    properties: {
      span: { $ref: "definitions/source-span.schema.json" },
    },
    required: ["span"],
  });
  const context = await testContext(
    "codex",
    "strict-schema-identity",
    {},
    undefined,
    schemaContents,
  );

  await expect(context.runner.run(context.request)).resolves.toMatchObject({
    structuredOutput: { authority: "codex-output-last-message" },
  });
  await expect(
    readFile(context.runtime.outputSchemaPath, "utf8"),
  ).resolves.toBe(schemaContents);
});

test.each([
  ["Script Analysis", productionScriptAnalysisSchemaPath],
  ["Character Designer", productionCharacterDesignerSchemaPath],
  ["Storyboard Director", productionStoryboardDirectorSchemaPath],
  ["Prompt Writer", productionPromptWriterSchemaPath],
] as const)(
  "Codex projects unsupported type validation constraints out of the production %s Provider Schema",
  async (_role, schemaPath) => {
    const schemaContents = await readFile(schemaPath, "utf8");
    const context = await testContext(
      "codex",
      "strict-type-constrained-output-schema",
      {},
      undefined,
      schemaContents,
    );

    await expect(context.runner.run(context.request)).resolves.toMatchObject({
      structuredOutput: { authority: "codex-output-last-message" },
    });
    await expect(
      readFile(context.runtime.outputSchemaPath, "utf8"),
    ).resolves.toBe(schemaContents);
  },
);

test("Codex omits deterministic Script Analysis fields from its temporary Provider Schema", async () => {
  const schemaContents = await readFile(
    productionScriptAnalysisSchemaPath,
    "utf8",
  );
  const context = await testContext(
    "codex",
    "strict-script-analysis-canonical-projection",
    {},
    undefined,
    schemaContents,
  );

  await expect(context.runner.run(context.request)).resolves.toMatchObject({
    structuredOutput: { authority: "codex-output-last-message" },
  });
  await expect(
    readFile(context.runtime.outputSchemaPath, "utf8"),
  ).resolves.toBe(schemaContents);
});

test("Codex omits deterministic Character Designer fields from its temporary Provider Schema", async () => {
  const schemaContents = await readFile(
    productionCharacterDesignerSchemaPath,
    "utf8",
  );
  const context = await testContext(
    "codex",
    "strict-character-designer-inference-projection",
    {},
    undefined,
    schemaContents,
  );

  await expect(context.runner.run(context.request)).resolves.toMatchObject({
    structuredOutput: { authority: "codex-output-last-message" },
  });
  await expect(
    readFile(context.runtime.outputSchemaPath, "utf8"),
  ).resolves.toBe(schemaContents);
});

test("Codex omits deterministic Storyboard fields from its temporary Provider Schema", async () => {
  const schemaContents = await readFile(
    productionStoryboardDirectorSchemaPath,
    "utf8",
  );
  const context = await testContext(
    "codex",
    "strict-storyboard-inference-projection",
    {},
    undefined,
    schemaContents,
  );

  await expect(context.runner.run(context.request)).resolves.toMatchObject({
    structuredOutput: { authority: "codex-output-last-message" },
  });
  await expect(
    readFile(context.runtime.outputSchemaPath, "utf8"),
  ).resolves.toBe(schemaContents);
});

test("Codex limits Script Analysis canonical projection to the exact shipped contract", async () => {
  const sourceSchema = JSON.parse(
    await readFile(productionScriptAnalysisSchemaPath, "utf8"),
  ) as Record<string, unknown>;
  const schemaContents = JSON.stringify({
    ...sourceSchema,
    title: "Different Script Analysis Contract",
  });
  const context = await testContext(
    "codex",
    "strict-script-analysis-same-id-not-projected",
    {},
    undefined,
    schemaContents,
  );

  await expect(context.runner.run(context.request)).resolves.toMatchObject({
    structuredOutput: { authority: "codex-output-last-message" },
  });
  await expect(
    readFile(context.runtime.outputSchemaPath, "utf8"),
  ).resolves.toBe(schemaContents);
});

test.each([
  ["Script Analysis", productionScriptAnalysisSchemaPath],
  ["Character Designer", productionCharacterDesignerSchemaPath],
  ["Storyboard Director", productionStoryboardDirectorSchemaPath],
  ["Prompt Writer", productionPromptWriterSchemaPath],
] as const)(
  "Codex projects every retained production %s const constraint into a single-value enum",
  async (_role, schemaPath) => {
    const schemaContents = await readFile(schemaPath, "utf8");
    const sourceSchema = JSON.parse(schemaContents) as unknown;
    const context = await testContext(
      "codex",
      "strict-const-as-enum-output-schema",
      {},
      undefined,
      schemaContents,
    );
    const derivedSchemaPath = join(
      dirname(context.argvPath),
      "derived-provider-schema.json",
    );
    context.runtime.environment = {
      ...context.runtime.environment,
      FAKE_BATCH_DERIVED_SCHEMA_PATH: derivedSchemaPath,
    };

    await expect(context.runner.run(context.request)).resolves.toMatchObject({
      structuredOutput: { authority: "codex-output-last-message" },
    });
    await expect(
      readFile(context.runtime.outputSchemaPath, "utf8"),
    ).resolves.toBe(schemaContents);
    const providerSchema = JSON.parse(
      await readFile(derivedSchemaPath, "utf8"),
    ) as unknown;
    const projections = collectCodexConstProjections(
      sourceSchema,
      providerSchema,
    );
    expect(projections).not.toHaveLength(0);
    for (const projection of projections) {
      const omittedDeterministicConst =
        (schemaPath === productionScriptAnalysisSchemaPath &&
          (projection.path === "/properties/schemaVersion" ||
            projection.path.startsWith("/properties/sections/"))) ||
        (schemaPath === productionCharacterDesignerSchemaPath &&
          projection.path === "/properties/schemaVersion") ||
        schemaPath === productionStoryboardDirectorSchemaPath;
      if (omittedDeterministicConst) {
        expect(projection.providerConst).toBeUndefined();
        expect(projection.providerEnum).toBeUndefined();
        continue;
      }
      expect(projection.providerConst).toBeUndefined();
      expect(projection.providerEnum).toEqual([projection.sourceConst]);
    }
  },
);

test("Codex preserves non-Schema literal data and special property names while projecting const", async () => {
  const schemaContents = JSON.stringify({
    type: "object",
    additionalProperties: false,
    properties: Object.fromEntries([
      ["properties", { type: "string" }],
      ["constructor", { type: "string" }],
      ["__proto__", { type: "string" }],
      [
        "literal",
        {
          const: {
            type: "object",
            properties: { untouched: true },
            uniqueItems: true,
          },
        },
      ],
    ]),
  });
  const context = await testContext(
    "codex",
    "strict-schema-data",
    {},
    undefined,
    schemaContents,
  );

  await expect(context.runner.run(context.request)).resolves.toMatchObject({
    structuredOutput: { authority: "codex-output-last-message" },
  });
});

test("Codex removes a redundant presence anyOf from the Character Designer Provider Schema", async () => {
  const schemaContents = await readFile(
    productionCharacterDesignerSchemaPath,
    "utf8",
  );
  const context = await testContext(
    "codex",
    "strict-character-output-schema",
    {},
    undefined,
    schemaContents,
  );

  await expect(context.runner.run(context.request)).resolves.toMatchObject({
    structuredOutput: { authority: "codex-output-last-message" },
  });
});

test.each([
  ["Storyboard Director", productionStoryboardDirectorSchemaPath],
  ["Prompt Writer", productionPromptWriterSchemaPath],
] as const)(
  "Codex compiles the production %s contract into a strict Provider Schema",
  async (_role, schemaPath) => {
    const schemaContents = await readFile(schemaPath, "utf8");
    const context = await testContext(
      "codex",
      "strict-output-schema",
      {},
      undefined,
      schemaContents,
    );

    await expect(context.runner.run(context.request)).resolves.toMatchObject({
      structuredOutput: { authority: "codex-output-last-message" },
    });
  },
);

test.each([
  ["depth", deeplyNestedSchema(11)],
  ["node count", wideSchema(4_097)],
  ["omitted anyOf node count", redundantPresenceSchema(2_100)],
  ["enum value count", enumSchema(1_001, 1)],
  ["schema string character count", longPropertyNameSchema(120_001)],
  ["large string enum", enumSchema(251, 61)],
] as const)(
  "Codex rejects a Provider Schema beyond the %s budget before launch",
  async (_boundary, schemaContents) => {
    const context = await testContext(
      "codex",
      "success",
      {},
      undefined,
      schemaContents,
    );

    await expect(context.runner.run(context.request)).rejects.toEqual(
      new LocalBatchAgentProblem("agent.batch_configuration_invalid", false),
    );
    await expect(readFile(context.argvPath, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

test("Codex rejects more than one thousand const constraints after projecting them into enums", async () => {
  const context = await testContext(
    "codex",
    "success",
    {},
    undefined,
    constSchema(1_001),
  );

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_configuration_invalid", false),
  );
  await expect(readFile(context.argvPath, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("Codex budgets a const-plus-enum constraint as its projected one-value enum", async () => {
  const context = await testContext(
    "codex",
    "success",
    {},
    undefined,
    constWithLargeEnumSchema(1_001),
  );

  await expect(context.runner.run(context.request)).resolves.toMatchObject({
    structuredOutput: { authority: "codex-output-last-message" },
  });
});

test("Codex applies its large-string enum budget to the projected const singleton", async () => {
  const context = await testContext(
    "codex",
    "success",
    {},
    undefined,
    constWithLargeEnumSchema(251, 61),
  );

  await expect(context.runner.run(context.request)).resolves.toMatchObject({
    structuredOutput: { authority: "codex-output-last-message" },
  });
});

test.each([
  ["a non-object root", { type: "string" }],
  [
    "a conflicting root type",
    { type: "string", properties: { value: { type: "string" } } },
  ],
  [
    "a nullable root",
    {
      type: ["object", "null"],
      additionalProperties: false,
      properties: {},
    },
  ],
  [
    "a root anyOf",
    {
      type: "object",
      properties: {},
      anyOf: [{ type: "object", properties: {} }],
    },
  ],
  [
    "an unsupported composition",
    {
      type: "object",
      properties: {
        value: { allOf: [{ type: "string" }] },
      },
    },
  ],
  [
    "an undeclared required property",
    {
      type: "object",
      additionalProperties: false,
      properties: {},
      required: ["missing"],
    },
  ],
  [
    "an open object",
    {
      type: "object",
      additionalProperties: true,
      properties: { known: { type: "string" } },
    },
  ],
  [
    "an object cardinality constraint",
    {
      type: "object",
      additionalProperties: false,
      maxProperties: 1,
      properties: {
        first: { type: "string" },
        second: { type: "string" },
      },
    },
  ],
  [
    "an object const constraint",
    {
      type: "object",
      additionalProperties: false,
      properties: { value: { type: "string" } },
      const: {},
    },
  ],
  [
    "a boolean child Schema",
    {
      type: "object",
      additionalProperties: false,
      properties: { value: true },
    },
  ],
  [
    "an unsupported child type",
    {
      type: "object",
      additionalProperties: false,
      properties: { value: { type: "mystery" } },
    },
  ],
  [
    "a non-null type union",
    {
      type: "object",
      additionalProperties: false,
      properties: { value: { type: ["string", "number"] } },
    },
  ],
  [
    "an implicit open object branch",
    {
      type: "object",
      additionalProperties: false,
      properties: {
        payload: {
          anyOf: [{ required: ["missing"] }, { type: "string" }],
        },
      },
    },
  ],
] as const)(
  "Codex rejects %s before provider launch",
  async (_boundary, schema) => {
    const context = await testContext(
      "codex",
      "success",
      {},
      undefined,
      JSON.stringify(schema),
    );

    await expect(context.runner.run(context.request)).rejects.toEqual(
      new LocalBatchAgentProblem("agent.batch_configuration_invalid", false),
    );
    await expect(readFile(context.argvPath, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

test("Codex rejects a derived Provider Schema beyond the byte budget before launch", async () => {
  const schemaContents = JSON.stringify({
    type: "object",
    properties: {
      alpha: { type: "string" },
      beta: { type: "string" },
    },
  });
  const context = await testContext(
    "codex",
    "success",
    { maximumSchemaBytes: Buffer.byteLength(schemaContents) },
    undefined,
    schemaContents,
  );

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_configuration_invalid", false),
  );
  await expect(readFile(context.argvPath, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("Kimi stages the original portable output Schema bytes unchanged", async () => {
  const schemaContents = '{\n  "type": "object",\n  "properties": {}\n}\n';
  const context = await testContext(
    "kimi",
    "original-output-schema",
    {},
    undefined,
    schemaContents,
  );
  context.runtime.environment = {
    ...context.runtime.environment,
    FAKE_BATCH_EXPECTED_SCHEMA_BASE64: Buffer.from(
      schemaContents,
      "utf8",
    ).toString("base64"),
  };

  await expect(context.runner.run(context.request)).resolves.toMatchObject({
    structuredOutput: { authority: "kimi-last-ordinary-assistant" },
  });
});

test("the local batch runtime does not start the provider when the staged output Schema differs from its expected hash", async () => {
  const context = await testContext("codex", "schema-integrity-mismatch");
  const expectedSchemaBytes = await readFile(context.runtime.outputSchemaPath);
  Object.assign(context.request, {
    expectedOutputSchemaSha256: createHash("sha256")
      .update(expectedSchemaBytes)
      .digest("hex"),
  });
  await writeFile(
    context.runtime.outputSchemaPath,
    JSON.stringify({ type: "string" }),
    "utf8",
  );

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_configuration_invalid", false),
  );
  await expect(readFile(context.argvPath, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("Kimi selects the final ordinary assistant and ignores assistants with tool calls", async () => {
  const context = await testContext("kimi", "success");
  const result = await context.runner.run(context.request);

  expect(result).toEqual({
    structuredOutput: { authority: "kimi-last-ordinary-assistant" },
    usage: { inputTokens: 13, outputTokens: 5 },
  });
  const args = JSON.parse(await readFile(context.argvPath, "utf8")) as string[];
  expect(args).toContain("--output-format");
  expect(args).toContain("stream-json");
});

test.each(["invalid-jsonl", "invalid-utf8"] as const)(
  "strict JSONL rejects %s output without returning provider text",
  async (scenario) => {
    const context = await testContext("kimi", scenario);

    await expect(context.runner.run(context.request)).rejects.toEqual(
      new LocalBatchAgentProblem("agent.batch_stream_invalid", false),
    );
  },
);

test("bounded stdout terminates a flooding provider", async () => {
  const context = await testContext("kimi", "stdout-flood", {
    maximumStdoutBytes: 1_024,
  });

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_output_limit", false),
  );
});

test("a secret sentinel in structured output is rejected and never appears in the error", async () => {
  const secret = "batch-secret-sentinel-must-not-leak";
  const context = await testContext("codex", "secret-result", {}, secret);

  let caught: unknown;
  try {
    await context.runner.run(context.request);
  } catch (error) {
    caught = error;
  }

  expect(caught).toEqual(
    new LocalBatchAgentProblem("agent.batch_secret_detected", false),
  );
  expect(String(caught)).not.toContain(secret);
});

test("the authoritative result file is read with a hard byte limit", async () => {
  const context = await testContext("codex", "oversized-result", {
    maximumResultBytes: 1_024,
  });

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_output_limit", false),
  );
});

test("the runtime resolver is constructor-injected and no secret-bearing resolution is cached", async () => {
  const context = await testContext("codex", "success");

  await expect(
    context.runner.resolve({
      profileId: context.request.profileId,
      projectPath: context.request.projectPath,
      expectedProjectIdentity: context.request.expectedProjectIdentity,
    }),
  ).resolves.toEqual(context.runtime.identity);
  await context.runner.run(context.request);

  expect(context.resolver.resolveCount).toBe(3);
});

test("a batch request rejects an Agent Run ID longer than 160 characters", async () => {
  const context = await testContext("codex", "success");
  context.request.runId = `agent_run_${"a".repeat(151)}`;

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_configuration_invalid", false),
  );
  expect(context.resolver.resolveCount).toBe(0);
});

test.each(["B".repeat(64), "b".repeat(63)])(
  "a batch request rejects a non-canonical output Schema hash: %s",
  async (expectedOutputSchemaSha256) => {
    const context = await testContext("codex", "success");
    context.request.expectedOutputSchemaSha256 = expectedOutputSchemaSha256;

    await expect(context.runner.run(context.request)).rejects.toEqual(
      new LocalBatchAgentProblem("agent.batch_configuration_invalid", false),
    );
    expect(context.resolver.resolveCount).toBe(0);
  },
);

test("a changed execution fingerprint aborts before the staged Agent starts", async () => {
  const context = await testContext("codex", "success");
  let resolution = 0;
  const runner = new LocalBatchAgentRunner({
    async resolve() {
      resolution += 1;
      if (resolution === 1) {
        return context.runtime;
      }
      return {
        ...context.runtime,
        identity: {
          ...context.runtime.identity,
          executionFingerprint: "b".repeat(64),
        },
      };
    },
  });

  await expect(runner.run(context.request)).rejects.toEqual(
    expect.objectContaining({
      code: "agent.batch_configuration_invalid",
      retryable: false,
    }),
  );
});

test("a changed executable plan aborts before either staged Agent starts", async () => {
  const context = await testContext("codex", "success");
  let resolution = 0;
  const runner = new LocalBatchAgentRunner({
    async resolve() {
      resolution += 1;
      return resolution === 1
        ? context.runtime
        : {
            ...context.runtime,
            executablePath: join(
              dirname(context.runtime.executablePath),
              "replacement-agent-that-must-not-run",
            ),
          };
    },
  });

  await expect(runner.run(context.request)).rejects.toMatchObject({
    code: "agent.batch_configuration_invalid",
    retryable: false,
  });
  await expect(readFile(context.argvPath, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test.each([
  ["explicit", true],
  ["implicit", false],
] as const)(
  "the final provider prompt handles an %s Skill binding explicitly only when requested",
  async (invocation, mentionsSkill) => {
    const context = await testContext("codex", "success");
    await configureFixtureSkill(context, invocation);

    await context.runner.run(context.request);

    const args = JSON.parse(
      await readFile(context.argvPath, "utf8"),
    ) as string[];
    const providerPrompt = args.at(-1);
    expect(providerPrompt).toBeDefined();
    if (mentionsSkill) {
      expect(providerPrompt).toContain("$fixture-skill");
    } else {
      expect(providerPrompt).not.toContain("$fixture-skill");
    }
  },
);

test.each(["Legacy_Skill", "S".repeat(128)])(
  "the local batch runtime stages a safe legacy Profile v1 Skill ID: %s",
  async (skillId) => {
    const context = await testContext("codex", "success");
    await configureFixtureSkill(context, "explicit", skillId);

    await expect(context.runner.run(context.request)).resolves.toMatchObject({
      structuredOutput: { authority: "codex-output-last-message" },
    });
    const args = JSON.parse(
      await readFile(context.argvPath, "utf8"),
    ) as string[];
    expect(args.at(-1)).toContain(`$${skillId}`);
  },
);

test.each(["", "../private", "s".repeat(129)])(
  "the local batch runtime rejects an empty, path-like, or oversized Skill ID: %s",
  async (skillId) => {
    const context = await testContext("codex", "success");
    await configureFixtureSkill(context, "explicit");
    context.runtime.skillBindings = [
      { ...context.runtime.skillBindings![0]!, id: skillId },
    ];

    await expect(context.runner.run(context.request)).rejects.toEqual(
      new LocalBatchAgentProblem("agent.batch_configuration_invalid", false),
    );
  },
);

test.each([
  {
    label: "invocation",
    mutate: (binding: AgentSkillBinding): AgentSkillBinding => ({
      ...binding,
      invocation: "implicit",
    }),
  },
  {
    label: "hash",
    mutate: (binding: AgentSkillBinding): AgentSkillBinding => ({
      ...binding,
      sha256: "d".repeat(64),
    }),
  },
])(
  "a changed Skill binding $label in the second runtime plan aborts before Agent start",
  async ({ mutate }) => {
    const context = await testContext("codex", "success");
    await configureFixtureSkill(context, "explicit");
    const originalBinding = context.runtime.skillBindings?.[0];
    expect(originalBinding).toBeDefined();
    let resolution = 0;
    const runner = new LocalBatchAgentRunner({
      async resolve() {
        resolution += 1;
        return resolution === 1
          ? context.runtime
          : {
              ...context.runtime,
              skillBindings: [mutate(originalBinding!)],
            };
      },
    });

    await expect(runner.run(context.request)).rejects.toMatchObject({
      code: "agent.batch_configuration_invalid",
      retryable: false,
    });
    expect(resolution).toBe(2);
    await expect(readFile(context.argvPath, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

test.each(["codex", "kimi"] as const)(
  "%s receives an authorized Skill copy inside the isolated stage",
  async (protocol) => {
    const context = await testContext(protocol, "skill-stage");
    const skillDirectory = await configureFixtureSkill(context, "explicit");

    await expect(context.runner.run(context.request)).resolves.toMatchObject({
      structuredOutput: { skill: expect.stringContaining("# Staged Skill") },
    });
    const args = JSON.parse(
      await readFile(context.argvPath, "utf8"),
    ) as string[];
    expect(args.join("\n")).not.toContain(skillDirectory);
    if (protocol === "kimi") {
      const skillsFlag = args.indexOf("--skills-dir");
      expect(args[skillsFlag + 1]).toContain("static-comic-batch-agent-");
    }
  },
);

test("the local batch runtime matches Skill bindings by ID instead of array position", async () => {
  const context = await testContext("codex", "skill-stage");
  const firstDirectory = await configureFixtureSkill(context, "explicit");
  const firstBinding = context.runtime.skillBindings?.[0];
  if (firstBinding === undefined) {
    throw new Error("Expected the first fixture Skill binding.");
  }
  const secondSkillId = "fixture-review";
  const secondDirectory = join(
    context.request.projectPath,
    "agents/skills",
    secondSkillId,
  );
  await mkdir(secondDirectory);
  await writeFile(
    join(secondDirectory, "SKILL.md"),
    `---\nname: ${secondSkillId}\ndescription: Fixture Review\n---\n\n# Review\n`,
    "utf8",
  );
  const secondBinding: AgentSkillBinding = {
    id: secondSkillId,
    invocation: "implicit",
    sha256: await hashProjectSkillPackage({
      agentsDirectory: join(context.request.projectPath, "agents"),
      packagePath: context.request.projectPath,
      skillDirectory: secondDirectory,
      skillsDirectory: join(context.request.projectPath, "agents/skills"),
    }),
  };
  context.runtime.skillDirectories = [firstDirectory, secondDirectory];
  context.runtime.skillBindings = [secondBinding, firstBinding];

  await expect(context.runner.run(context.request)).resolves.toMatchObject({
    structuredOutput: { skill: expect.stringContaining("# Staged Skill") },
  });
});

test("the local batch runtime rejects an outside file hard-linked into a Skill", async () => {
  const context = await testContext("codex", "skill-stage-hard-link");
  const skillDirectory = await configureFixtureSkill(context, "explicit");
  const outsidePath = join(
    dirname(context.request.projectPath),
    "outside-runtime-skill.txt",
  );
  await writeFile(outsidePath, "outside runtime Skill\n", "utf8");
  await link(outsidePath, join(skillDirectory, "outside.txt"));

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_configuration_invalid", false),
  );
  await expect(readFile(context.argvPath, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("the local batch runtime rejects an outside hard link added after its Skill file preflight", async () => {
  const context = await testContext("codex", "skill-stage-hard-link-race");
  const skillDirectory = await configureFixtureSkill(context, "explicit");
  const sourcePath = join(skillDirectory, "race.txt");
  const outsidePath = join(
    dirname(context.request.projectPath),
    "outside-runtime-skill-race.txt",
  );
  await writeFile(sourcePath, "race-safe contents\n", "utf8");
  await refreshFixtureSkillHash(context);
  skillHardLinkRace.targetPath = sourcePath;
  skillHardLinkRace.outsidePath = outsidePath;

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_configuration_invalid", false),
  );
  expect(skillHardLinkRace.triggered).toBe(true);
  await expect(readFile(context.argvPath, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("the local batch runtime does not start the provider when staged Skill bytes differ from their binding", async () => {
  const context = await testContext("codex", "skill-stage-payload");
  const skillDirectory = await configureFixtureSkill(context, "explicit");
  const sourceDirectory = join(skillDirectory, "assets");
  const sourcePayloadPath = join(sourceDirectory, "payload.txt");
  const raceRoot = dirname(context.request.projectPath);
  const outsideDirectory = join(raceRoot, "outside-skill-assets");
  const preservedDirectory = join(raceRoot, "preserved-skill-assets");
  await mkdir(sourceDirectory);
  await writeFile(sourcePayloadPath, "authorized project bytes\n", "utf8");
  await mkdir(outsideDirectory);
  await writeFile(
    join(outsideDirectory, "payload.txt"),
    "unbound staged bytes\n",
    "utf8",
  );
  await refreshFixtureSkillHash(context);
  skillAncestorSwapRace.sourceDirectory = sourceDirectory;
  skillAncestorSwapRace.outsideDirectory = outsideDirectory;
  skillAncestorSwapRace.preservedDirectory = preservedDirectory;
  skillAncestorSwapRace.destinationSuffix =
    "/.agents/skills/fixture-skill/assets/payload.txt";

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_configuration_invalid", false),
  );
  expect(skillAncestorSwapRace.swapped).toBe(true);
  expect(skillAncestorSwapRace.restored).toBe(true);
  await expect(readFile(context.argvPath, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("the local batch runtime accepts a Skill at the directory-depth boundary", async () => {
  const context = await testContext("codex", "skill-stage-depth-boundary");
  const skillDirectory = await configureFixtureSkill(context, "explicit");
  await createNestedSkillAsset(skillDirectory, 16);
  await refreshFixtureSkillHash(context);

  await expect(context.runner.run(context.request)).resolves.toMatchObject({
    structuredOutput: { authority: "codex-output-last-message" },
  });
});

test("the local batch runtime rejects a Skill beyond the directory-depth boundary", async () => {
  const context = await testContext("codex", "skill-stage-too-deep");
  const skillDirectory = await configureFixtureSkill(context, "explicit");
  await createNestedSkillAsset(skillDirectory, 17);

  await expect(context.runner.run(context.request)).rejects.toEqual(
    new LocalBatchAgentProblem("agent.batch_configuration_invalid", false),
  );
  await expect(readFile(context.argvPath, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

async function createNestedSkillAsset(
  skillDirectory: string,
  directoryDepth: number,
): Promise<void> {
  let nestedDirectory = skillDirectory;
  for (let depth = 0; depth < directoryDepth; depth += 1) {
    nestedDirectory = join(nestedDirectory, "nested");
    await mkdir(nestedDirectory);
  }
  await writeFile(join(nestedDirectory, "boundary.txt"), "boundary\n", "utf8");
}

async function configureFixtureSkill(
  context: TestContext,
  invocation: AgentSkillBinding["invocation"],
  skillId = "fixture-skill",
): Promise<string> {
  const skillDirectory = join(
    context.request.projectPath,
    "agents/skills",
    skillId,
  );
  await mkdir(skillDirectory, { recursive: true });
  await writeFile(
    join(skillDirectory, "SKILL.md"),
    `---\nname: ${skillId}\ndescription: Fixture Skill\n---\n\n# Staged Skill\n`,
    "utf8",
  );
  context.runtime.skillDirectories = [skillDirectory];
  context.runtime.skillBindings = [
    {
      id: skillId,
      sha256: await hashProjectSkillPackage({
        agentsDirectory: join(context.request.projectPath, "agents"),
        packagePath: context.request.projectPath,
        skillDirectory,
        skillsDirectory: join(context.request.projectPath, "agents/skills"),
      }),
      invocation,
    },
  ];
  if (context.runtime.protocol === "kimi") {
    context.runtime.capabilities = [
      ...context.runtime.capabilities,
      "skill_directories",
    ];
  }
  return skillDirectory;
}

async function refreshFixtureSkillHash(context: TestContext): Promise<void> {
  const bindings = context.runtime.skillBindings ?? [];
  const directories = new Map(
    (context.runtime.skillDirectories ?? []).map((directory) => [
      basename(directory),
      directory,
    ]),
  );
  context.runtime.skillBindings = await Promise.all(
    bindings.map(async (binding) => {
      const skillDirectory = directories.get(binding.id);
      if (skillDirectory === undefined) {
        throw new Error(`Missing fixture Skill directory: ${binding.id}`);
      }
      return {
        ...binding,
        sha256: await hashProjectSkillPackage({
          agentsDirectory: join(context.request.projectPath, "agents"),
          packagePath: context.request.projectPath,
          skillDirectory,
          skillsDirectory: join(context.request.projectPath, "agents/skills"),
        }),
      };
    }),
  );
}

interface TestContext {
  argvPath: string;
  request: BatchAgentRunRequest;
  resolver: FixtureResolver;
  runner: LocalBatchAgentRunner;
  runtime: LocalBatchAgentRuntime;
}

async function testContext(
  protocol: "codex" | "kimi",
  scenario: string,
  limits: NonNullable<LocalBatchAgentRunnerOptions["limits"]> = {},
  secret?: string,
  schemaContentsOverride?: string,
): Promise<TestContext> {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-batch-result-"));
  temporaryRoots.push(rootPath);
  const projectPath = join(rootPath, "project.staticcomic");
  const schemaPath = join(projectPath, "agents/schemas/result.schema.json");
  const argvPath = join(rootPath, "argv.json");
  const schemaContents =
    schemaContentsOverride ??
    JSON.stringify({
      type: "object",
      additionalProperties: false,
    });
  await mkdir(dirname(schemaPath), { recursive: true });
  await writeFile(schemaPath, schemaContents, "utf8");
  const environment: Record<string, string> = {
    FAKE_BATCH_PROTOCOL: protocol,
    FAKE_BATCH_SCENARIO: scenario,
    FAKE_BATCH_ARGV_PATH: argvPath,
  };
  if (secret !== undefined) {
    environment.FAKE_BATCH_SECRET = secret;
  }
  const runtime: LocalBatchAgentRuntime = {
    identity: {
      kind: protocol,
      installationId: `cli_installation_${protocol}_fixture`,
      version: "1.0.0",
      model: "fixture-model",
      adapterVersion: "staticcomic-batch/v1",
      executionFingerprint: "a".repeat(64),
    },
    protocol,
    executablePath: process.execPath,
    executableArguments: [fixturePath],
    capabilities:
      protocol === "codex"
        ? ["batch_jsonl", "output_schema", "model_selection"]
        : ["stream_json", "model_selection"],
    model: { strategy: "pinned", model: "fixture-model" },
    promptTemplate: "Analyze TASK.json and return only the requested JSON.",
    outputSchemaPath: schemaPath,
    environment,
    secretValues: secret === undefined ? [] : [secret],
    timeoutMs: 2_000,
  };
  const resolver = new FixtureResolver(runtime);
  return {
    argvPath,
    request: fixtureRequest(
      projectPath,
      runtime.identity,
      createHash("sha256").update(schemaContents).digest("hex"),
    ),
    resolver,
    runner: new LocalBatchAgentRunner(resolver, { limits }),
    runtime,
  };
}

class FixtureResolver implements LocalBatchAgentRuntimeResolver {
  resolveCount = 0;

  constructor(private readonly runtime: LocalBatchAgentRuntime) {}

  async resolve() {
    this.resolveCount += 1;
    return this.runtime;
  }
}

function fixtureRequest(
  projectPath: string,
  expectedRuntimeIdentity: LocalBatchAgentRuntime["identity"],
  expectedOutputSchemaSha256: string,
): BatchAgentRunRequest {
  return {
    runId: "agent_run_fixture_1",
    expectedOutputSchemaSha256,
    expectedRuntimeIdentity,
    profileId: "agent_profile_script_editor",
    projectPath,
    expectedProjectIdentity: {
      schemaVersion: 2,
      projectId: "project_batch_result_fixture",
      packagePath: projectPath,
      device: "1",
      inode: "1",
    },
    source: {
      id: "source_fixture_1",
      relativePath: "sources/source_fixture_1.txt",
      originalFilename: "source.txt",
      sha256: "a".repeat(64),
      importedAt: "2026-07-28T00:00:00.000Z",
      analysisStatus: "ready",
    },
    sourceText: "他走进了雨里。",
    structure: {
      sections: [
        {
          id: "section_1",
          kind: "body",
          heading: "",
          headingNarrated: false,
          content: "他走进了雨里。",
          sourceSpan: { startCharacter: 0, endCharacter: 7 },
        },
      ],
      narrationText: "他走进了雨里。",
    },
  };
}

function deeplyNestedSchema(depth: number): string {
  let schema: Record<string, unknown> = { type: "string" };
  for (let index = 0; index < depth; index += 1) {
    schema = {
      type: "object",
      additionalProperties: false,
      properties: { next: schema },
    };
  }
  return JSON.stringify(schema);
}

function wideSchema(propertyCount: number): string {
  return JSON.stringify({
    type: "object",
    additionalProperties: false,
    properties: Object.fromEntries(
      Array.from({ length: propertyCount }, (_value, index) => [
        `field_${index}`,
        { type: "string" },
      ]),
    ),
  });
}

function redundantPresenceSchema(propertyCount: number): string {
  const properties = Object.fromEntries(
    Array.from({ length: propertyCount }, (_value, index) => [
      `field_${index}`,
      { type: "string" },
    ]),
  );
  const propertyNames = Object.keys(properties);
  return JSON.stringify({
    type: "object",
    additionalProperties: false,
    properties: {
      nested: {
        type: "object",
        additionalProperties: false,
        properties,
        anyOf: [
          {
            properties: Object.fromEntries(
              propertyNames.map((name) => [name, true]),
            ),
            required: propertyNames,
          },
        ],
      },
    },
  });
}

function enumSchema(valueCount: number, valueLength: number): string {
  return JSON.stringify({
    type: "object",
    additionalProperties: false,
    properties: {
      choice: {
        enum: Array.from(
          { length: valueCount },
          (_value, index) => `${String(index).padStart(valueLength, "x")}`,
        ),
      },
    },
  });
}

function constSchema(valueCount: number): string {
  return JSON.stringify({
    type: "object",
    additionalProperties: false,
    properties: Object.fromEntries(
      Array.from({ length: valueCount }, (_value, index) => [
        `field_${index}`,
        { const: index },
      ]),
    ),
  });
}

function constWithLargeEnumSchema(
  valueCount: number,
  alternativeLength = 0,
): string {
  return JSON.stringify({
    type: "object",
    additionalProperties: false,
    properties: {
      choice: {
        const: "pinned",
        enum: [
          "pinned",
          ...Array.from(
            { length: valueCount - 1 },
            (_value, index) =>
              `alternative_${String(index).padStart(alternativeLength, "x")}`,
          ),
        ],
      },
    },
  });
}

function collectCodexConstProjections(
  sourceSchema: unknown,
  providerSchema: unknown,
): Array<{
  path: string;
  sourceConst: unknown;
  providerConst: unknown;
  providerEnum: unknown;
}> {
  const projections: Array<{
    path: string;
    sourceConst: unknown;
    providerConst: unknown;
    providerEnum: unknown;
  }> = [];
  visitSchemaPair(sourceSchema, providerSchema, "", projections);
  return projections;
}

function visitSchemaPair(
  sourceSchema: unknown,
  providerSchema: unknown,
  path: string,
  projections: Array<{
    path: string;
    sourceConst: unknown;
    providerConst: unknown;
    providerEnum: unknown;
  }>,
): void {
  if (!isSchemaRecord(sourceSchema)) {
    return;
  }
  const providerNode = isSchemaRecord(providerSchema) ? providerSchema : {};
  if (sourceSchema.const !== undefined) {
    projections.push({
      path,
      sourceConst: sourceSchema.const,
      providerConst: providerNode.const,
      providerEnum: providerNode.enum,
    });
  }
  for (const keyword of ["properties", "$defs", "definitions"] as const) {
    const sourceChildren = sourceSchema[keyword];
    if (!isSchemaRecord(sourceChildren)) {
      continue;
    }
    const providerChildren = providerNode[keyword];
    for (const [name, sourceChild] of Object.entries(sourceChildren)) {
      visitSchemaPair(
        sourceChild,
        isSchemaRecord(providerChildren) ? providerChildren[name] : undefined,
        `${path}/${keyword}/${name}`,
        projections,
      );
    }
  }
  if (sourceSchema.items !== undefined) {
    visitSchemaPair(
      sourceSchema.items,
      providerNode.items,
      `${path}/items`,
      projections,
    );
  }
  const providerAnyOf = providerNode.anyOf;
  if (Array.isArray(sourceSchema.anyOf)) {
    sourceSchema.anyOf.forEach((sourceChild, index) => {
      visitSchemaPair(
        sourceChild,
        Array.isArray(providerAnyOf) ? providerAnyOf[index] : undefined,
        `${path}/anyOf/${index}`,
        projections,
      );
    });
  }
}

function isSchemaRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function longPropertyNameSchema(length: number): string {
  return JSON.stringify({
    type: "object",
    additionalProperties: false,
    properties: {
      ["x".repeat(length)]: { type: "string" },
    },
  });
}

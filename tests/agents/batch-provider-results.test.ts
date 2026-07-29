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
  type LocalBatchAgentRuntime,
  type LocalBatchAgentRuntimeResolver,
} from "../../src/agents/local-batch-agent-runner";
import type { BatchAgentRunRequest } from "../../src/agents/batch-agent-runner";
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
  limits: ConstructorParameters<typeof LocalBatchAgentRunner>[1] = {},
  secret?: string,
): Promise<TestContext> {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-batch-result-"));
  temporaryRoots.push(rootPath);
  const projectPath = join(rootPath, "project.staticcomic");
  const schemaPath = join(projectPath, "agents/schemas/result.schema.json");
  const argvPath = join(rootPath, "argv.json");
  const schemaContents = JSON.stringify({
    type: "object",
    additionalProperties: true,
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
    runner: new LocalBatchAgentRunner(resolver, limits),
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

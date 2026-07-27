import { readFile } from "node:fs/promises";

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { expect, test } from "vitest";

import { isAgentProfilesDocument } from "../../src/shared/agent-profile-contract";

test("a portable Agent Profile references local capabilities without embedding host paths", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles();

  expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
});

test("a portable Agent Profile keeps its result contract inside the Project", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles(
    "/Users/creator/contracts/script-analysis.schema.json",
  );

  expect(validate(document)).toBe(false);
});

test("an Agent Profile limits its result contract path length", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles(
    `agents/schemas/${"a".repeat(500)}.json`,
  );

  expect(validate(document)).toBe(false);
});

test("an Agent Profile rejects a path-like Profile ID", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles();
  document.profiles[0]!.id = "agent_profile_../../private";

  expect(validate(document)).toBe(false);
});

test("an Agent Profile limits its Profile ID length", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles();
  document.profiles[0]!.id = `agent_profile_${"a".repeat(129)}`;

  expect(validate(document)).toBe(false);
});

test("an Agent Profile limits its display label length", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles();
  document.profiles[0]!.label = "角".repeat(201);

  expect(validate(document)).toBe(false);
});

test("an Agent Profile limits its CLI Installation ID length", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles();
  document.profiles[0]!.runner.installationId = `cli_installation_${"a".repeat(129)}`;

  expect(validate(document)).toBe(false);
});

test("an Agent Profile limits its pinned model name length", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles();
  const model = document.profiles[0]!.model as Record<string, unknown>;
  model.strategy = "pinned";
  model.model = "m".repeat(129);

  expect(validate(document)).toBe(false);
});

test("the Agent Profile validator rejects a padded pinned model", () => {
  const document = portableAgentProfiles();
  const model = document.profiles[0]!.model as Record<string, unknown>;
  model.strategy = "pinned";
  model.model = " padded-model ";

  expect(isAgentProfilesDocument(document)).toBe(false);
});

test("the Agent Profile validator rejects control characters in a pinned model", () => {
  const document = portableAgentProfiles();
  const model = document.profiles[0]!.model as Record<string, unknown>;
  model.strategy = "pinned";
  model.model = "model\u0000name";

  expect(isAgentProfilesDocument(document)).toBe(false);
});

test("the Agent Profile validator applies the runtime pinned-model length", () => {
  const document = portableAgentProfiles();
  const model = document.profiles[0]!.model as Record<string, unknown>;
  model.strategy = "pinned";
  model.model = "🧠".repeat(65);

  expect(isAgentProfilesDocument(document)).toBe(false);
});

test("an Agent Profile has at least one Skill", async () => {
  const validate = await compileAgentProfileSchema();
  const withoutSkills = portableAgentProfiles();
  withoutSkills.profiles[0]!.skills = [];
  expect(validate(withoutSkills)).toBe(false);
});

test("Agent Profiles limit the number of profiles in one Project", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles();
  const profile = document.profiles[0]!;
  document.profiles = Array.from({ length: 65 }, (_, index) => ({
    ...structuredClone(profile),
    id: `agent_profile_${index}`,
  }));

  expect(validate(document)).toBe(false);
});

test("an Agent Profile limits its Skill bindings", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles();
  const skill = document.profiles[0]!.skills[0]!;
  document.profiles[0]!.skills = Array.from({ length: 33 }, (_, index) => ({
    ...skill,
    id: `skill-${index}`,
  }));

  expect(validate(document)).toBe(false);
});

test("an Agent Profile limits its Secret Slot requirements", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles();
  document.profiles[0]!.secretSlotIds = Array.from(
    { length: 33 },
    (_, index) => `secret_slot_${index}`,
  );

  expect(validate(document)).toBe(false);
});

test("an Agent Profile limits each Secret Slot ID length", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles();
  document.profiles[0]!.secretSlotIds = [`secret_slot_${"a".repeat(129)}`];

  expect(validate(document)).toBe(false);
});

test("an Agent Profile limits its prompt template length", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles();
  document.profiles[0]!.promptTemplate = "提".repeat(65_537);

  expect(validate(document)).toBe(false);
});

test("an Agent Profile model selector cannot be provider-default and pinned", async () => {
  const validate = await compileAgentProfileSchema();
  const providerDefaultWithPinnedModel = portableAgentProfiles();
  (
    providerDefaultWithPinnedModel.profiles[0]!.model as Record<string, unknown>
  ).model = "host-specific-model";
  expect(validate(providerDefaultWithPinnedModel)).toBe(false);
});

test("a portable Agent Run records a symbolic installation identity", async () => {
  const validate = await compileAgentRunSchema();
  const document = portableAgentRun();

  expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
});

test("an Agent Run rejects a path-like Run ID", async () => {
  const validate = await compileAgentRunSchema();
  const document = portableAgentRun();
  document.id = "agent_run_../../private";

  expect(validate(document)).toBe(false);
});

test("an Agent Run rejects a path-like Agent Profile reference", async () => {
  const validate = await compileAgentRunSchema();
  const document = portableAgentRun();
  document.profileId = "agent_profile_../../private";

  expect(validate(document)).toBe(false);
});

test("an Agent Run rejects an executable path", async () => {
  const validate = await compileAgentRunSchema();
  const document = portableAgentRun();
  const withExecutablePath = structuredClone(document) as typeof document & {
    runner: { executable: string };
  };
  withExecutablePath.runner.executable = "/opt/homebrew/bin/codex";
  expect(validate(withExecutablePath)).toBe(false);
});

test("an Agent Run rejects a path-like Secret Slot ID", async () => {
  const validate = await compileAgentRunSchema();
  const withPathLikeSecretId = portableAgentRun();
  withPathLikeSecretId.secretSlotIds = ["secret_slot_../../private"];
  expect(validate(withPathLikeSecretId)).toBe(false);
});

test("a portable Agent Profile rejects host paths and secret environment grants", async () => {
  const validate = await compileAgentProfileSchema();
  const cases: Array<[string, (profile: Record<string, unknown>) => void]> = [
    [
      "executable path",
      (profile) => {
        const runner = profile.runner as Record<string, unknown>;
        runner.executable = "/opt/homebrew/bin/codex";
      },
    ],
    [
      "Skill path",
      (profile) => {
        const skills = profile.skills as Array<Record<string, unknown>>;
        skills[0]!.path = "/Users/creator/.agents/skills/editor";
      },
    ],
    [
      "working directory path",
      (profile) => {
        const runner = profile.runner as Record<string, unknown>;
        runner.workingDirectoryPolicy = "custom";
        runner.customWorkingDirectory = "/Users/creator/project";
      },
    ],
    [
      "secret environment grant",
      (profile) => {
        profile.secretBindings = [
          {
            environmentVariable: "CODEX_API_KEY",
            secretSlotId: "secret_slot_codex_api_key",
          },
        ];
      },
    ],
  ];

  for (const [label, mutate] of cases) {
    const document = portableAgentProfiles();
    const profile = document.profiles[0] as unknown as Record<string, unknown>;
    mutate(profile);
    expect(validate(document), label).toBe(false);
  }
});

test("an Agent Profile rejects a path-like Skill ID", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles();
  document.profiles[0]!.skills[0]!.id = "/Users/creator/.agents/editor";

  expect(validate(document)).toBe(false);
});

test("an Agent Profile limits each Skill ID length", async () => {
  const validate = await compileAgentProfileSchema();
  const document = portableAgentProfiles();
  document.profiles[0]!.skills[0]!.id = "s".repeat(129);

  expect(validate(document)).toBe(false);
});

test.each(["Uppercase", "under_score", "s".repeat(128)])(
  "an Agent Profile keeps accepting a legacy Skill ID: %s",
  async (skillId) => {
    const validate = await compileAgentProfileSchema();
    const document = portableAgentProfiles();
    document.profiles[0]!.skills[0]!.id = skillId;

    expect(validate(document)).toBe(true);
  },
);

test("an Agent Run rejects a path-like Skill ID", async () => {
  const validate = await compileAgentRunSchema();
  const document = portableAgentRun();
  document.skills[0]!.id = "../../private/editor";

  expect(validate(document)).toBe(false);
});

test("an Agent Run limits each Skill ID length", async () => {
  const validate = await compileAgentRunSchema();
  const document = portableAgentRun();
  document.skills[0]!.id = "s".repeat(129);

  expect(validate(document)).toBe(false);
});

test.each(["Uppercase", "under_score", "trailing-", "s".repeat(128)])(
  "an Agent Run accepts a safe legacy Profile v1 Skill ID: %s",
  async (skillId) => {
    const validate = await compileAgentRunSchema();
    const document = portableAgentRun();
    document.skills[0]!.id = skillId;

    expect(validate(document)).toBe(true);
  },
);

test("an Agent Run rejects an absolute output path", async () => {
  const validate = await compileAgentRunSchema();
  const document = portableAgentRun() as ReturnType<typeof portableAgentRun> & {
    output: Record<string, unknown>;
  };
  document.output = {
    relativePath: "/Users/creator/result.json",
    sha256: "c".repeat(64),
    schemaId: "result-contract",
    valid: true,
  };

  expect(validate(document)).toBe(false);
});

test("an Agent Run rejects a parent-traversing events path", async () => {
  const validate = await compileAgentRunSchema();
  const document = portableAgentRun();
  document.eventsPath = "../../private/events.jsonl";

  expect(validate(document)).toBe(false);
});

test("a portable Source Script Analysis records a safe Agent Run ID", async () => {
  const validate = await compileScriptAnalysisSchema();
  const document = portableScriptAnalysis();

  expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
});

test("a Source Script Analysis rejects a path-like Agent Run ID", async () => {
  const validate = await compileScriptAnalysisSchema();
  const document = portableScriptAnalysis();
  document.agentRunId = "agent_run_../../private";

  expect(validate(document)).toBe(false);
});

async function compileAgentProfileSchema() {
  const schema = JSON.parse(
    await readFile("docs/schemas/agent-profile.schema.json", "utf8"),
  ) as object;
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  return ajv.compile(schema);
}

async function compileAgentRunSchema() {
  const schema = JSON.parse(
    await readFile("docs/schemas/agent-run.schema.json", "utf8"),
  ) as object;
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  return ajv.compile(schema);
}

async function compileScriptAnalysisSchema() {
  const schema = JSON.parse(
    await readFile("docs/schemas/script-analysis.schema.json", "utf8"),
  ) as object;
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  return ajv.compile(schema);
}

function portableScriptAnalysis() {
  return {
    schemaVersion: 2,
    sourceId: "source_contract",
    sourceSha256: "d".repeat(64),
    agentRunId: "agent_run_script_analysis",
    sections: [
      {
        id: "section_1",
        kind: "body",
        heading: "",
        headingNarrated: false,
        content: "可旁白内容",
        sourceSpan: {
          startCharacter: 0,
          endCharacter: 6,
        },
      },
    ],
    narrationText: "可旁白内容",
    narrationUnits: [
      {
        id: "narration_unit_1",
        text: "可旁白内容",
        kind: "sentence",
        sourceSpan: {
          startCharacter: 0,
          endCharacter: 6,
        },
      },
    ],
    storyBeats: [
      {
        id: "story_beat_1",
        summary: "可旁白内容",
        kind: "setup",
        sourceSpan: { startCharacter: 0, endCharacter: 6 },
        importance: 0.8,
      },
    ],
    boundaryCandidates: [
      {
        id: "boundary_1",
        afterNarrationUnitId: "narration_unit_1",
        storyCompleteness: 1,
        reason: "正文在此完整结束",
      },
    ],
    protagonistCandidates: [],
  };
}

function portableAgentRun() {
  return {
    schemaVersion: 2,
    id: "agent_run_portable_contract",
    projectId: "project_portable_contract",
    profileId: "agent_profile_script_editor",
    role: "script_editor",
    attempt: 1,
    status: "succeeded",
    startedAt: "2026-07-27T00:00:00.000Z",
    finishedAt: "2026-07-27T00:01:00.000Z",
    profileSha256: "c".repeat(64),
    outputSchemaSha256: "d".repeat(64),
    promptSha256: "e".repeat(64),
    runner: {
      kind: "codex",
      installationId: "cli_installation_codex_default",
      version: "0.1.0",
      adapterVersion: "staticcomic-batch/v1",
      executionFingerprint: "f".repeat(64),
      argumentsRedacted: ["<redacted>", "<redacted>"],
    },
    model: "provider_default",
    skills: [
      {
        id: "staticcomic-script-editor",
        sha256: "a".repeat(64),
      },
    ],
    inputHashes: {
      source: "b".repeat(64),
    },
    output: {
      relativePath: "sources/analysis/source_contract.analysis.json",
      sha256: "c".repeat(64),
      schemaId: "script-analysis/v2",
      valid: true,
    },
    eventsPath: "agents/runs/agent_run_portable_contract.events.jsonl",
    secretSlotIds: ["secret_slot_codex_api_key"],
  };
}

function portableAgentProfiles(
  outputSchemaPath = "agents/schemas/script-analysis.schema.json",
) {
  return {
    schemaVersion: 1,
    profiles: [
      {
        id: "agent_profile_script_editor",
        label: "剧本整理",
        role: "script_editor",
        enabled: true,
        runner: {
          kind: "codex",
          installationId: "cli_installation_codex_default",
          mode: "batch",
          workingDirectoryPolicy: "isolated_stage",
          structuredOutput: "jsonl_and_schema",
          sessionResume: false,
        },
        model: {
          strategy: "provider_default",
          reasoningEffort: "provider_default",
        },
        skills: [
          {
            id: "staticcomic-script-editor",
            sha256: "a".repeat(64),
            invocation: "explicit",
          },
        ],
        promptTemplate: "整理叙事文本并返回结构化结果。",
        outputSchemaPath,
        permissions: {
          filesystem: "stage_workspace_write",
          network: "provider_only",
        },
        secretSlotIds: ["secret_slot_codex_api_key"],
        timeoutSeconds: 600,
      },
    ],
  };
}

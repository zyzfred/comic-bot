import { readFile, readdir } from "node:fs/promises";

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { expect, test } from "vitest";
import { parse } from "yaml";

import type { ProjectManifest } from "../../src/project-store/project-manifest";

interface DeliveryDag {
  nodes: Array<{ ticket: unknown }>;
}

const schemaValidNonDefaultProject = {
  schemaVersion: 1,
  id: "project_schema_contract",
  title: "契约测试",
  createdAt: "2026-07-27T00:00:00.000Z",
  updatedAt: "2026-07-27T00:00:00.000Z",
  primaryAspectRatio: "9:16",
  output: {
    resolutionPreset: "2k",
    fps: 30,
    width: 1440,
    height: 2560
  },
  durationPolicy: {
    minimumSeconds: 300,
    preferredCharactersPerMinute: 450,
    fallbackCharactersPerMinute: 300,
    allowStoryExtension: true,
    shortfallPolicy: "manual_editing"
  },
  narration: {
    provider: "minimax",
    defaultGender: "female",
    voiceId: "female-contract-voice",
    pausesSeconds: {
      intraSentence: 0.25,
      interSentence: 0.5,
      paragraph: 1
    },
    pronunciationLexiconPath: "sources/pronunciation.json"
  },
  imageGeneration: {
    provider: "jimeng_chrome",
    model: "jimeng-4.5",
    quality: "2k",
    requestedCandidates: 4,
    selectionPolicy: "first_successful",
    allowedSourceRatios: ["3:4"]
  },
  sources: [
    {
      id: "source_contract",
      relativePath: "sources/contract.txt",
      originalFilename: "contract.txt",
      sha256: "a".repeat(64),
      importedAt: "2026-07-27T00:00:00.000Z",
      analysisPath: "sources/analysis/contract.json"
    }
  ],
  episodes: [
    {
      id: "episode_contract",
      sourceId: "source_contract",
      relativePath: "episodes/episode_contract",
      ordinal: 1,
      status: "draft"
    }
  ],
  agentProfileRefs: {
    scriptEditor: "agent_profile_custom_script_editor",
    characterDesigner: "agent_profile_custom_character_designer",
    storyboardDirector: "agent_profile_custom_storyboard_director",
    promptWriter: "agent_profile_custom_prompt_writer",
    timelineReviewer: "agent_profile_custom_timeline_reviewer"
  },
  defaultBgmAssetIds: ["artifact_contract_bgm"]
} satisfies ProjectManifest;

test("the delivery DAG preserves every ticket as a two-digit string identifier", async () => {
  const source = await readFile("docs/delivery-dag.yaml", "utf8");
  const deliveryDag = parse(source) as DeliveryDag;

  expect(deliveryDag.nodes.map((node) => node.ticket)).toEqual([
    "01",
    "02",
    "03",
    "04",
    "05",
    "06",
    "07",
    "08",
    "09",
    "10",
    "11",
    "12",
    "13"
  ]);
});

test("every JSON Schema compiles and the published examples validate", async () => {
  const schemaDirectory = "docs/schemas";
  const schemaFilenames = (await readdir(schemaDirectory))
    .filter((filename) => filename.endsWith(".schema.json"))
    .sort();
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);

  for (const filename of schemaFilenames) {
    const schema = JSON.parse(
      await readFile(`${schemaDirectory}/${filename}`, "utf8")
    ) as object;
    ajv.addSchema(schema);
  }

  const examples = [
    {
      schemaId: "https://staticcomic.local/schemas/project.schema.json",
      path: "docs/schemas/examples/minimal-project.json"
    },
    {
      schemaId: "https://staticcomic.local/schemas/timeline.schema.json",
      path: "docs/schemas/examples/minimal-timeline.json"
    }
  ];

  for (const example of examples) {
    const validate = ajv.getSchema(example.schemaId);
    expect(validate, example.schemaId).toBeTypeOf("function");
    const value: unknown = JSON.parse(await readFile(example.path, "utf8"));
    expect(validate?.(value), JSON.stringify(validate?.errors)).toBe(true);
  }
});

test("the Project Manifest type accepts non-default values allowed by its JSON Schema", async () => {
  const projectSchema = JSON.parse(
    await readFile("docs/schemas/project.schema.json", "utf8")
  ) as object;
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  const validate = ajv.compile(projectSchema);

  expect(
    validate(schemaValidNonDefaultProject),
    JSON.stringify(validate.errors)
  ).toBe(true);
});

test.each([
  "scriptEditor",
  "characterDesigner",
  "storyboardDirector",
  "promptWriter",
  "timelineReviewer"
] as const)(
  "the Project rejects a path-like %s Agent Profile reference",
  async (profileRef) => {
    const projectSchema = JSON.parse(
      await readFile("docs/schemas/project.schema.json", "utf8")
    ) as object;
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    addFormats(ajv);
    const validate = ajv.compile(projectSchema);
    const document = structuredClone(
      schemaValidNonDefaultProject
    ) as ProjectManifest;
    document.agentProfileRefs[profileRef] = "agent_profile_../../private";

    expect(validate(document)).toBe(false);
  }
);

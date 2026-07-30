import { readFile, readdir } from "node:fs/promises";

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { expect, test } from "vitest";
import { parse } from "yaml";

import type { ProjectManifest } from "../../src/project-store/project-manifest";
import { assertProjectDocument } from "../../src/project-store/project-document";

interface DeliveryDag {
  nodes: Array<{
    id: string;
    ticket: unknown;
    release_blockers?: string[];
  }>;
}

interface ProductionDag {
  resource_limits: Record<string, number>;
  nodes: Array<{ id: string; resource: string }>;
}

const schemaValidNonDefaultProject = {
  schemaVersion: 2,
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
    pronunciationLexiconPath:
      `sources/narration/pronunciation-lexicon.${"8".repeat(64)}.json`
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
      relativePath: `sources/source_contract.${"a".repeat(64)}.txt`,
      originalFilename: "contract.txt",
      sha256: "a".repeat(64),
      importedAt: "2026-07-27T00:00:00.000Z",
      analysisPath:
        `sources/analysis/source_contract.${"b".repeat(64)}.` +
        `${"c".repeat(64)}.analysis.json`,
      analysisCacheKey: "b".repeat(64),
      analysisConfigurationKey: "d".repeat(64),
      narrationOverridePath:
        `sources/narration/source_contract.${"a".repeat(64)}.` +
        `${"e".repeat(64)}.txt`,
      narrationOverrideSha256: "e".repeat(64),
      narrationMasterPath:
        `sources/narration/source_contract.${"a".repeat(64)}.` +
        `${"f".repeat(64)}.master.json`,
      narrationMasterSha256: "f".repeat(64),
      characterDesignsPath:
        `characters/source_contract.${"a".repeat(64)}.` +
        `${"7".repeat(64)}.character-designs.json`,
      characterDesignsSha256: "7".repeat(64)
    }
  ],
  episodes: [
    {
      id: "episode_contract",
      sourceId: "source_contract",
      relativePath:
        `episodes/episode_contract/episode.${"1".repeat(64)}.json`,
      episodeSha256: "1".repeat(64),
      timelinePath:
        `episodes/episode_contract/timeline.${"2".repeat(64)}.json`,
      timelineSha256: "2".repeat(64),
      srtPath:
        `episodes/episode_contract/subtitles.${"3".repeat(64)}.srt`,
      srtSha256: "3".repeat(64),
      ordinal: 1,
      status: "draft",
      actualDurationFrames: 9000,
      manualPaddingFrames: 0,
      sourceStartFrame: 0,
      sourceEndFrame: 9000,
      timelineRevision: 1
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

const schemaValidBeatMap = {
  schemaVersion: 1,
  episodeId: "episode_schema_contract",
  fps: 30,
  timelineSha256: "1".repeat(64),
  narrationMasterSha256: "2".repeat(64),
  analysisVersion: "schema-contract-v1",
  tracks: [{
    artifactId: `artifact_bgm_${"3".repeat(64)}`,
    originalFilename: "节拍.wav",
    relativePath:
      `episodes/episode_schema_contract/bgm/assets/artifact_bgm_${"3".repeat(64)}.wav`,
    sha256: "3".repeat(64),
    mediaType: "audio/wav",
    sampleRateHz: 48_000,
    channels: 2,
    durationFrames: 300,
    bpm: 120,
    integratedLoudnessLufs: -18,
    waveform: [0.1, 1],
    beats: [{ frame: 0, strength: 1, kind: "downbeat" }],
    sections: [{ startFrame: 0, endFrame: 300, energy: 0.5, label: "平稳" }]
  }],
  mixPlan: {
    snapToleranceFrames: 9,
    ducking: {
      enabled: true,
      targetGainDb: -18,
      attackFrames: 3,
      releaseFrames: 12
    },
    clips: [{
      id: "bgm_clip_schema_contract",
      artifactId: `artifact_bgm_${"3".repeat(64)}`,
      timelineStartFrame: 0,
      timelineEndFrame: 300,
      sourceStartFrame: 0,
      sourceEndFrame: 300,
      gainDb: -12,
      loop: false
    }]
  }
};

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

test("every production DAG node uses a declared resource class", async () => {
  const productionDag = parse(
    await readFile("docs/production-dag.yaml", "utf8")
  ) as ProductionDag;
  const declaredResources = new Set(Object.keys(productionDag.resource_limits));

  expect(
    productionDag.nodes
      .filter((node) => !declaredResources.has(node.resource))
      .map((node) => `${node.id}:${node.resource}`)
  ).toEqual([]);
});

test("the release node records every completed Ticket 13 blocker", async () => {
  const deliveryDag = parse(
    await readFile("docs/delivery-dag.yaml", "utf8")
  ) as DeliveryDag;
  const issueDirectory = ".scratch/static-comic-studio/issues";
  const blockerFiles = (await readdir(issueDirectory))
    .filter((filename) => /^13[a-z]-.*\.md$/u.test(filename))
    .sort();
  const completedBlockers = (
    await Promise.all(
      blockerFiles.map(async (filename) => ({
        filename,
        source: await readFile(`${issueDirectory}/${filename}`, "utf8")
      }))
    )
  )
    .filter(({ source }) => /^\*\*Status:\*\* complete$/mu.test(source))
    .map(({ filename }) => filename.slice(0, 3).toUpperCase());
  const releaseNode = deliveryDag.nodes.find((node) => node.id === "D110");

  expect(releaseNode?.release_blockers?.slice().sort()).toEqual(completedBlockers);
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

test("the Beat Map Schema accepts only bounded portable clip IDs", async () => {
  const schema = JSON.parse(
    await readFile("docs/schemas/beat-map.schema.json", "utf8")
  ) as object;
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const validate = ajv.compile(schema);

  expect(validate(schemaValidBeatMap), JSON.stringify(validate.errors)).toBe(true);
  for (const id of [
    "bgm_clip_",
    "bgm_clip_schema/contract",
    `bgm_clip_${"a".repeat(152)}`
  ]) {
    const document = structuredClone(schemaValidBeatMap);
    document.mixPlan.clips[0]!.id = id;
    expect(validate(document), id).toBe(false);
  }
});

test("the pronunciation lexicon Schema accepts its portable document and rejects provider-shaped entries", async () => {
  const schema = JSON.parse(
    await readFile("docs/schemas/pronunciation-lexicon.schema.json", "utf8")
  ) as object;
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const validate = ajv.compile(schema);
  const document = {
    schemaVersion: 1,
    entries: [{ term: "韩立", pronunciation: "han2 li4" }]
  };

  expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
  expect(
    validate({
      ...document,
      entries: [{ term: "韩立", pronunciation: "han2 li4", tone: true }]
    })
  ).toBe(false);
});

test("DAG state accepts every resource class declared by the production DAG", async () => {
  const schema = JSON.parse(
    await readFile("docs/schemas/dag-state.schema.json", "utf8")
  ) as object;
  const productionDag = parse(
    await readFile("docs/production-dag.yaml", "utf8")
  ) as ProductionDag;
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  const validate = ajv.compile(schema);
  const document = {
    schemaVersion: 1,
    graphVersion: "static-comic-production-v1",
    projectId: "project_schema_contract",
    revision: 1,
    updatedAt: "2026-07-28T00:00:00.000Z",
    nodes: Object.keys(productionDag.resource_limits).map(
      (resourceClass, index) => ({
        id: `node_resource_${index}`,
        type: "project.open_or_create",
        version: 1,
        scope: { projectId: "project_schema_contract" },
        dependencies: [],
        status: "ready",
        executor: "local",
        resourceClass,
        inputHashes: {},
        outputs: [],
        attempts: 0,
        maxAttempts: 1
      })
    ),
    pendingInteractions: []
  };

  expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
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

test("the Project accepts only the pronunciation lexicon content-addressed location", async () => {
  const projectSchema = JSON.parse(
    await readFile("docs/schemas/project.schema.json", "utf8")
  ) as object;
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  const validate = ajv.compile(projectSchema);
  const document = structuredClone(schemaValidNonDefaultProject);

  expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
  expect(() => assertProjectDocument(document)).not.toThrow();

  document.narration.pronunciationLexiconPath = "sources/pronunciation.json";

  expect(validate(document)).toBe(false);
  expect(() => assertProjectDocument(document)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" })
  );
});

test("the Project accepts a UUID-scoped immutable SRT recovery path", async () => {
  const projectSchema = JSON.parse(
    await readFile("docs/schemas/project.schema.json", "utf8")
  ) as object;
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  const validate = ajv.compile(projectSchema);
  const document = structuredClone(
    schemaValidNonDefaultProject
  ) as ProjectManifest;
  document.episodes[0]!.srtPath =
    `episodes/episode_contract/subtitles.${"3".repeat(64)}.` +
    "recovery-123e4567-e89b-12d3-a456-426614174000.srt";

  expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
  expect(() => assertProjectDocument(document)).not.toThrow();

  document.episodes[0]!.srtPath =
    `episodes/episode_contract/subtitles.${"3".repeat(64)}.` +
    "recovery-../../outside.srt";
  expect(validate(document)).toBe(false);
  expect(() => assertProjectDocument(document)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" })
  );
});

test("the Project reader retains historical manifests beyond the 128-source writer cap", async () => {
  const projectSchema = JSON.parse(
    await readFile("docs/schemas/project.schema.json", "utf8")
  ) as object;
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  const validate = ajv.compile(projectSchema);
  const document = structuredClone(
    schemaValidNonDefaultProject
  ) as ProjectManifest;
  document.episodes = [];
  document.sources = Array.from({ length: 128 }, (_, index) => {
    const id = `source_capacity_${index + 1}`;
    const sha256 = index.toString(16).padStart(64, "0");
    return {
      id,
      relativePath: `sources/${id}.${sha256}.txt`,
      originalFilename: `${index + 1}.txt`,
      sha256,
      importedAt: "2026-07-27T00:00:00.000Z"
    };
  });

  expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
  expect(() => assertProjectDocument(document)).not.toThrow();

  document.sources.push({
    id: "source_capacity_129",
    relativePath: `sources/source_capacity_129.${"f".repeat(64)}.txt`,
    originalFilename: "129.txt",
    sha256: "f".repeat(64),
    importedAt: "2026-07-27T00:00:00.000Z"
  });

  expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
  expect(() => assertProjectDocument(document)).not.toThrow();
});

test.each([
  [
    "duplicate Source IDs",
    (document: ProjectManifest) => {
      document.sources.push(structuredClone(document.sources[0]!));
    }
  ],
  [
    "a Source path whose ID does not match its record",
    (document: ProjectManifest) => {
      document.sources[0]!.relativePath =
        `sources/source_other.${document.sources[0]!.sha256}.txt`;
    }
  ],
  [
    "an Analysis path whose cache key does not match its record",
    (document: ProjectManifest) => {
      document.sources[0]!.analysisPath =
        `sources/analysis/source_contract.${"d".repeat(64)}.` +
        `${"c".repeat(64)}.analysis.json`;
    }
  ],
  [
    "an unpaired Narration Override checksum",
    (document: ProjectManifest) => {
      delete document.sources[0]!.narrationOverridePath;
    }
  ],
  [
    "a Narration Override path for a different Source revision",
    (document: ProjectManifest) => {
      document.sources[0]!.narrationOverridePath =
        `sources/narration/source_contract.${"f".repeat(64)}.` +
        `${document.sources[0]!.narrationOverrideSha256}.txt`;
    }
  ],
  [
    "an unpaired Narration Master checksum",
    (document: ProjectManifest) => {
      delete document.sources[0]!.narrationMasterPath;
    }
  ],
  [
    "a Narration Master path for a different Source revision",
    (document: ProjectManifest) => {
      document.sources[0]!.narrationMasterPath =
        `sources/narration/source_contract.${"9".repeat(64)}.` +
        `${document.sources[0]!.narrationMasterSha256}.master.json`;
    }
  ],
  [
    "an unpaired Character Design catalog checksum",
    (document: ProjectManifest) => {
      delete document.sources[0]!.characterDesignsPath;
    }
  ],
  [
    "a Character Design catalog path for a different Source revision",
    (document: ProjectManifest) => {
      document.sources[0]!.characterDesignsPath =
        `characters/source_contract.${"8".repeat(64)}.` +
        `${document.sources[0]!.characterDesignsSha256}.character-designs.json`;
    }
  ],
  [
    "an Episode that references a missing Source",
    (document: ProjectManifest) => {
      document.episodes[0]!.sourceId = "source_missing";
    }
  ]
] as const)("the Project document rejects %s", (_label, mutate) => {
  const document = structuredClone(schemaValidNonDefaultProject);
  mutate(document);

  expect(() => assertProjectDocument(document)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" })
  );
});

import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import type {
  BatchAgentResolveRequest,
  BatchAgentRunRequest,
  BatchAgentRunner,
} from "../../src/agents/batch-agent-runner";
import { createProductionEngine } from "../../src/engine/create-production-engine";

const temporaryRoots: string[] = [];
const engines: Array<ReturnType<typeof createProductionEngine>> = [];

afterEach(async () => {
  await Promise.allSettled(
    engines.splice(0).map((engine) =>
      engine.execute({
        type: "project.close",
        commandId: "command_cleanup_narration_override_test",
      }),
    ),
  );
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((rootPath) => rm(rootPath, { recursive: true, force: true })),
  );
});

test("a narration edit is stored separately while reads return the effective narration", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-edit-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "旁白修改.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(
    sourcePath,
    "【爆款 Hook】：\n原始可朗读内容。\n【结尾钩子】：\n门在外面锁上了。\n",
    "utf8",
  );
  const engine = createProductionEngine({
    agentRunner: new ValidScriptAnalysisRunner(),
  });
  engines.push(engine);

  await engine.execute({
    type: "project.create",
    commandId: "command_create_narration_edit_project",
    input: {
      packagePath,
      title: "旁白修改",
      primaryAspectRatio: "9:16",
    },
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_narration_edit_source",
    input: {
      sourcePath,
      expectedProjectRevision: project.revision,
    },
  });
  const imported = await engine.inspect({ type: "project.sources" });
  const source = imported.sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_narration_edit_source",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });

  const analyzedSources = await engine.inspect({ type: "project.sources" });
  const before = await engine.inspect({
    type: "source.analysis",
    input: { sourceId: source.id },
  });
  const originalNarration = before.analysis!.narrationText;
  const manifestBefore = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as { sources: Array<{ analysisPath: string }> };
  const analysisPath = manifestBefore.sources[0]!.analysisPath;
  const analysisBytesBefore = await readFile(join(packagePath, analysisPath));
  const analysisSha256 = createHash("sha256")
    .update(analysisBytesBefore)
    .digest("hex");
  const editedNarration = "这是我确认后的可朗读内容。";

  await engine.execute({
    type: "source.narration.save",
    commandId: "command_save_effective_narration",
    input: {
      sourceId: source.id,
      narrationText: editedNarration,
      expectedProjectRevision: analyzedSources.revision,
      expectedSourceSha256: source.sha256,
    },
  });

  const after = await engine.inspect({
    type: "source.analysis",
    input: { sourceId: source.id },
  });
  expect(after.analysis?.narrationText).toBe(originalNarration);
  expect(after.effectiveNarrationText).toBe(editedNarration);

  const manifestAfter = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    sources: Array<{
      narrationOverridePath?: string;
      narrationOverrideSha256?: string;
    }>;
  };
  const override = manifestAfter.sources[0]!;
  expect(override.narrationOverrideSha256).toBe(
    createHash("sha256").update(editedNarration).digest("hex"),
  );
  expect(override.narrationOverridePath).toMatch(
    new RegExp(
      `^sources/narration/${source.id}\\.${source.sha256}\\.` +
        `${override.narrationOverrideSha256}\\.txt$`,
      "u",
    ),
  );
  await expect(
    readFile(join(packagePath, override.narrationOverridePath!), "utf8"),
  ).resolves.toBe(editedNarration);
  await expect(readFile(join(packagePath, analysisPath))).resolves.toEqual(
    analysisBytesBefore,
  );
  const dagAfterSave = JSON.parse(
    await readFile(join(packagePath, "dag/state.json"), "utf8"),
  ) as {
    nodes: Array<{
      type: string;
      status: string;
      inputHashes: Record<string, string>;
      outputs: Array<{ sha256: string }>;
    }>;
  };
  expect(
    dagAfterSave.nodes.find(({ type }) => type === "script.analyze"),
  ).toMatchObject({ status: "succeeded" });
  expect(
    dagAfterSave.nodes.find(({ type }) => type === "narration.synthesize"),
  ).toMatchObject({
    status: "stale",
    inputHashes: {
      source_sha256: source.sha256,
      analysis_sha256: analysisSha256,
      narration_text_sha256: override.narrationOverrideSha256,
    },
    outputs: [],
  });

  const [manifestBeforeNoop, dagBeforeNoop] = await Promise.all([
    readFile(join(packagePath, "project.json")),
    readFile(join(packagePath, "dag/state.json")),
  ]);
  const afterFirstSave = await engine.inspect({ type: "project.sources" });
  await engine.execute({
    type: "source.narration.save",
    commandId: "command_repeat_same_effective_narration",
    input: {
      sourceId: source.id,
      narrationText: editedNarration,
      expectedProjectRevision: afterFirstSave.revision,
      expectedSourceSha256: source.sha256,
    },
  });
  await expect(readFile(join(packagePath, "project.json"))).resolves.toEqual(
    manifestBeforeNoop,
  );
  await expect(readFile(join(packagePath, "dag/state.json"))).resolves.toEqual(
    dagBeforeNoop,
  );

  await engine.execute({
    type: "project.close",
    commandId: "command_close_narration_edit_project",
  });
  const tornDagPath = join(packagePath, "dag/state.json");
  const tornDag = JSON.parse(await readFile(tornDagPath, "utf8")) as {
    nodes: Array<{
      type: string;
      status: string;
      inputHashes: Record<string, string>;
    }>;
  };
  const tornNarration = tornDag.nodes.find(
    ({ type }) => type === "narration.synthesize",
  )!;
  tornNarration.status = "ready";
  tornNarration.inputHashes = { analysis: analysisSha256 };
  await writeFile(tornDagPath, `${JSON.stringify(tornDag, null, 2)}\n`, "utf8");
  await engine.execute({
    type: "project.open",
    commandId: "command_reopen_narration_edit_project",
    input: { packagePath },
  });
  await expect(
    engine.inspect({
      type: "source.analysis",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    analysis: { narrationText: originalNarration },
    effectiveNarrationText: editedNarration,
  });
  const recoveredDag = JSON.parse(
    await readFile(join(packagePath, "dag/state.json"), "utf8"),
  ) as {
    nodes: Array<{
      type: string;
      status: string;
      inputHashes: Record<string, string>;
    }>;
  };
  expect(
    recoveredDag.nodes.find(({ type }) => type === "narration.synthesize"),
  ).toMatchObject({
    status: "stale",
    inputHashes: {
      source_sha256: source.sha256,
      analysis_sha256: analysisSha256,
      narration_text_sha256: override.narrationOverrideSha256,
    },
  });
  const replacementPath = join(rootPath, "replacement.txt");
  await writeFile(replacementPath, "替换后的原文。\n", "utf8");
  await engine.execute({
    type: "source.replace",
    commandId: "command_replace_source_after_narration_edit",
    input: {
      sourceId: source.id,
      sourcePath: replacementPath,
      expectedSourceSha256: source.sha256,
    },
  });
  await expect(
    engine.inspect({
      type: "source.analysis",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "stale",
    analysis: null,
    effectiveNarrationText: null,
  });
  await expect(
    readFile(join(packagePath, override.narrationOverridePath!), "utf8"),
  ).resolves.toBe(editedNarration);
  await engine.execute({
    type: "project.close",
    commandId: "command_close_reopened_narration_edit_project",
  });
});

test("narration saves reject stale inputs and mark the related Episode for attention", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-guard-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "旁白并发保护.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, "【改写后小说内容】\n一段可朗读内容。\n", "utf8");
  const engine = createProductionEngine({
    agentRunner: new ValidScriptAnalysisRunner(),
  });
  engines.push(engine);

  await engine.execute({
    type: "project.create",
    commandId: "command_create_narration_guard_project",
    input: {
      packagePath,
      title: "旁白并发保护",
      primaryAspectRatio: "9:16",
    },
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_narration_guard_source",
    input: {
      sourcePath,
      expectedProjectRevision: project.revision,
    },
  });
  const imported = await engine.inspect({ type: "project.sources" });
  const source = imported.sources[0]!;
  await engine.execute({
    type: "project.close",
    commandId: "command_close_before_episode_fixture",
  });

  const manifestPath = join(packagePath, "project.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    episodes: Array<Record<string, unknown>>;
  };
  manifest.episodes.push({
    id: "episode_narration_guard",
    sourceId: source.id,
    relativePath:
      `episodes/episode_narration_guard/episode.${"1".repeat(64)}.json`,
    episodeSha256: "1".repeat(64),
    timelinePath:
      `episodes/episode_narration_guard/timeline.${"2".repeat(64)}.json`,
    timelineSha256: "2".repeat(64),
    srtPath:
      `episodes/episode_narration_guard/subtitles.${"3".repeat(64)}.srt`,
    srtSha256: "3".repeat(64),
    ordinal: 1,
    status: "ready",
    actualDurationFrames: 9_000,
    manualPaddingFrames: 0,
    sourceStartFrame: 0,
    sourceEndFrame: 9_000,
    timelineRevision: 1,
  });
  await writeFile(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  await engine.execute({
    type: "project.open",
    commandId: "command_reopen_with_episode_fixture",
    input: { packagePath },
  });
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_narration_guard_source",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  const beforeSave = await engine.inspect({ type: "project.sources" });

  await expect(
    engine.execute({
      type: "source.narration.save",
      commandId: "command_reject_changed_narration_source",
      input: {
        sourceId: source.id,
        narrationText: "不应被保存。",
        expectedProjectRevision: beforeSave.revision,
        expectedSourceSha256: "f".repeat(64),
      },
    }),
  ).rejects.toMatchObject({ code: "source.changed" });

  await engine.execute({
    type: "source.narration.save",
    commandId: "command_save_guarded_narration",
    input: {
      sourceId: source.id,
      narrationText: "人工确认的旁白。",
      expectedProjectRevision: beforeSave.revision,
      expectedSourceSha256: source.sha256,
    },
  });

  const savedManifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    episodes: Array<{ id: string; status: string }>;
  };
  expect(savedManifest.episodes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: "episode_narration_guard",
        status: "needs_attention",
        sourceId: source.id,
        ordinal: 1,
      }),
    ]),
  );
  await expect(
    engine.execute({
      type: "source.narration.save",
      commandId: "command_reject_stale_narration_revision",
      input: {
        sourceId: source.id,
        narrationText: "过期窗口里的修改。",
        expectedProjectRevision: beforeSave.revision,
        expectedSourceSha256: source.sha256,
      },
    }),
  ).rejects.toMatchObject({ code: "project.revision_stale" });

  await engine.execute({
    type: "project.close",
    commandId: "command_close_narration_guard_project",
  });
});

class ValidScriptAnalysisRunner implements BatchAgentRunner {
  async cancel(_runId: string): Promise<boolean> {
    return false;
  }

  async resolve(_request: BatchAgentResolveRequest) {
    return {
      kind: "codex" as const,
      installationId: "cli_installation_narration_edit_fixture",
      version: "1.0.0",
      model: "fixture-model",
      adapterVersion: "fixture/v1",
      executionFingerprint: "a".repeat(64),
    };
  }

  async run(request: BatchAgentRunRequest) {
    const narrationUnits = request.structure.sections.map((section, index) => ({
      id: `narration_unit_${index + 1}`,
      text: section.content,
      kind: "sentence" as const,
      sourceSpan: section.sourceSpan,
    }));
    const firstSection = request.structure.sections[0]!;
    return {
      structuredOutput: {
        schemaVersion: 2,
        sourceId: request.source.id,
        sourceSha256: request.source.sha256,
        agentRunId: request.runId,
        sections: request.structure.sections,
        narrationText: request.structure.narrationText,
        narrationUnits,
        storyBeats: [
          {
            id: "story_beat_1",
            summary: "剧情开始。",
            kind: "hook",
            sourceSpan: firstSection.sourceSpan,
            importance: 1,
          },
        ],
        boundaryCandidates: [
          {
            id: "boundary_1",
            afterNarrationUnitId: narrationUnits.at(-1)!.id,
            storyCompleteness: 1,
            reason: "已到最后一个旁白单元。",
            endsWithHook: true,
          },
        ],
        protagonistCandidates: [],
      },
    };
  }
}

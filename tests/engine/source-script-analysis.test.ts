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
import {
  serializeAgentRunDocument,
  serializeAgentRunEvent,
  type AgentRunDocument,
} from "../../src/shared/agent-run-contract";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((rootPath) => rm(rootPath, { recursive: true, force: true })),
  );
});

test("one imported Source Script excludes structural headings while preserving narratable content", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-script-analysis-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "凡人剧本.staticcomic");
  const sourcePath = join(
    process.cwd(),
    "tests/fixtures/fanren-script-sample.txt",
  );
  const sourceBytes = await readFile(sourcePath);
  const runner = new FixtureScriptAnalysisRunner();
  runner.returnInferenceResult = true;
  const engine = createProductionEngine({ agentRunner: runner });

  await engine.execute({
    type: "project.create",
    commandId: "command_create_script_analysis_project",
    input: {
      packagePath,
      title: "凡人剧本",
      primaryAspectRatio: "9:16",
    },
  });
  const project = await engine.inspect({ type: "project.snapshot" });

  await engine.execute({
    type: "source.import",
    commandId: "command_import_fanren_script",
    input: {
      sourcePath,
      expectedProjectRevision: project.revision,
    },
  });
  const sources = await engine.inspect({ type: "project.sources" });
  expect(sources.sources).toHaveLength(1);
  const source = sources.sources[0]!;
  expect(source).toMatchObject({
    originalFilename: "fanren-script-sample.txt",
    sha256: createHash("sha256").update(sourceBytes).digest("hex"),
    analysisStatus: "ready",
  });
  await expect(
    readFile(join(packagePath, source.relativePath)),
  ).resolves.toEqual(sourceBytes);

  const beforeAnalysis = await engine.inspect({ type: "project.snapshot" });
  const analysisEvents = engine
    .events({
      projectId: beforeAnalysis.project.id,
      afterCursor: beforeAnalysis.eventCursor,
    })
    [Symbol.asyncIterator]();
  const startedEvent = analysisEvents.next();

  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_fanren_script",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  await expect(startedEvent).resolves.toMatchObject({
    done: false,
    value: { type: "script.analysis.started", sourceId: source.id },
  });
  for (const phase of [
    "preparing",
    "cache_check",
    "agent",
    "validating",
    "saving",
  ]) {
    await expect(analysisEvents.next()).resolves.toMatchObject({
      done: false,
      value: {
        type: "script.analysis.progress",
        sourceId: source.id,
        phase,
      },
    });
  }
  await expect(analysisEvents.next()).resolves.toMatchObject({
    done: false,
    value: { type: "script.analysis.completed", sourceId: source.id },
  });
  await analysisEvents.return?.();

  const result = await engine.inspect({
    type: "source.analysis",
    input: { sourceId: source.id },
  });
  expect(result.status).toBe("complete");
  expect(result.agentRunAction).toBeNull();
  expect(result.analysis).not.toBeNull();
  expect(result.analysis).toMatchObject({
    schemaVersion: 2,
    sourceId: source.id,
    sourceSha256: source.sha256,
  });
  const narrationText = result.analysis!.narrationText;
  expect(narrationText).not.toContain("【爆款 Hook】：");
  expect(narrationText).not.toContain("【改写后小说内容】：");
  expect(narrationText).not.toContain("【结尾钩子】：");
  expect(narrationText).toContain("指甲抠进岩缝");
  expect(narrationText).toContain(
    "“正午前爬不上碎骨崖，就滚下山。”岳堂主的声音像铁片刮过耳膜。",
  );
  expect(narrationText).toContain("这地方，门是从外面锁死的。");
  expect(result.analysis!.sections.map(({ kind }) => kind)).toEqual([
    "hook",
    "body",
    "ending_hook",
  ]);
  expect(
    result.analysis!.sections.every(({ headingNarrated }) => !headingNarrated),
  ).toBe(true);
  expect(result.analysis!.narrationUnits).toEqual(
    result.analysis!.sections.map((section, index) => ({
      id: `narration_unit_${index + 1}`,
      text: section.content,
      kind: section.content.includes("“") ? "dialogue" : "sentence",
      sourceSpan: section.sourceSpan,
    })),
  );
  expect(runner.runCount).toBe(1);
  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    stageStates: {
      "stage.script": "complete",
      "stage.voice": "ready",
      "stage.episodes": "notStarted",
      "stage.rhythm": "notStarted",
      "stage.storyboard": "notStarted",
      "stage.images": "notStarted",
      "stage.final": "notStarted",
    },
  });

  await engine.execute({
    type: "production.run",
    commandId: "command_reanalyze_unchanged_fanren_script",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  const cached = await engine.inspect({
    type: "source.analysis",
    input: { sourceId: source.id },
  });
  expect(cached.analysis?.agentRunId).toBe(result.analysis!.agentRunId);
  expect(runner.runCount).toBe(1);

  const manifestWithCache = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as { sources: Array<{ analysisPath?: string }> };
  const malformedAnalysisPath = manifestWithCache.sources[0]!.analysisPath!;
  await writeFile(
    join(packagePath, malformedAnalysisPath),
    "{ malformed cached analysis",
    "utf8",
  );
  const malformedSnapshot = await engine.inspect({
    type: "source.analysis",
    input: { sourceId: source.id },
  });
  expect(malformedSnapshot).toMatchObject({
    sourceId: source.id,
    status: "failed",
    analysis: null,
    agentRunAction: {
      kind: "retry",
      runId: result.analysis!.agentRunId,
    },
  });
  await engine.execute({
    type: "production.run",
    commandId: "command_recover_malformed_analysis_cache",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
      intent: {
        kind: "retry",
        expectedRunId: result.analysis!.agentRunId,
      },
    },
  });
  const recoveredCache = await engine.inspect({
    type: "source.analysis",
    input: { sourceId: source.id },
  });
  expect(recoveredCache.analysis?.agentRunId).not.toBe(
    result.analysis!.agentRunId,
  );
  expect(runner.runCount).toBe(2);

  const profiles = await engine.inspect({ type: "agent.profiles" });
  const scriptEditor = profiles.profiles.find(
    ({ role }) => role === "script_editor",
  )!;
  await engine.execute({
    type: "agent.profile.update",
    commandId: "command_change_script_editor_prompt",
    input: {
      expectedRevision: profiles.revision,
      profile: {
        ...scriptEditor,
        promptTemplate: `${scriptEditor.promptTemplate}\n保留所有对话语气。`,
      },
    },
  });
  await expect(
    readScriptAnalysisDagNode(packagePath, source.id),
  ).resolves.toMatchObject({
    status: "stale",
    inputHashes: { source_sha256: source.sha256 },
    outputs: [],
  });
  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    sources: [{ id: source.id, analysisStatus: "stale" }],
  });
  await expect(
    readScriptAnalysisDagNode(packagePath, source.id),
  ).resolves.toMatchObject({ status: "stale", outputs: [] });
  await expect(
    engine.inspect({ type: "source.analysis", input: { sourceId: source.id } }),
  ).resolves.toMatchObject({
    sourceId: source.id,
    status: "stale",
    analysis: { agentRunId: recoveredCache.analysis!.agentRunId },
    effectiveNarrationText: recoveredCache.analysis!.narrationText,
  });
  await engine.execute({
    type: "production.run",
    commandId: "command_reanalyze_changed_profile",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  const changedProfileResult = await engine.inspect({
    type: "source.analysis",
    input: { sourceId: source.id },
  });
  expect(changedProfileResult.analysis?.agentRunId).not.toBe(
    result.analysis!.agentRunId,
  );
  expect(runner.runCount).toBe(3);

  const replacementPath = join(rootPath, "fanren-script-replacement.txt");
  const replacementBytes = Buffer.from(
    `${sourceBytes.toString("utf8")}\n新增的结尾。\n`,
    "utf8",
  );
  await writeFile(replacementPath, replacementBytes);
  await engine.execute({
    type: "source.replace",
    commandId: "command_replace_fanren_script",
    input: {
      sourceId: source.id,
      sourcePath: replacementPath,
      expectedSourceSha256: source.sha256,
    },
  });
  const staleSources = await engine.inspect({ type: "project.sources" });
  expect(staleSources.stageStates).toMatchObject({
    "stage.script": "stale",
    "stage.voice": "stale",
  });
  expect(staleSources.sources[0]).toMatchObject({
    id: source.id,
    analysisStatus: "stale",
    analysisPath: expect.any(String),
  });
  expect(staleSources.sources[0]!.sha256).not.toBe(source.sha256);
  expect(staleSources.sources[0]!.relativePath).not.toBe(source.relativePath);
  await expect(
    readFile(join(packagePath, source.relativePath)),
  ).resolves.toEqual(sourceBytes);
  await expect(
    readFile(join(packagePath, staleSources.sources[0]!.relativePath)),
  ).resolves.toEqual(replacementBytes);
  const staleAnalysis = await engine.inspect({
    type: "source.analysis",
    input: { sourceId: source.id },
  });
  expect(staleAnalysis).toMatchObject({
    sourceId: source.id,
    status: "stale",
    analysis: null,
    problem: null,
  });
  expect(runner.runCount).toBe(3);

  runner.returnInvalidResult = true;
  await expect(
    engine.execute({
      type: "production.run",
      commandId: "command_reanalyze_invalid_agent_result",
      input: {
        target: { kind: "script_analysis", sourceId: source.id },
        expectedSourceSha256: staleSources.sources[0]!.sha256,
      },
    }),
  ).rejects.toMatchObject({ code: "script_analysis.schema_invalid" });
  expect(runner.runCount).toBe(4);

  runner.returnInvalidResult = false;
  const failedAttempt = await engine.inspect({
    type: "source.analysis",
    input: { sourceId: source.id },
  });
  expect(failedAttempt.agentRunAction).toMatchObject({ kind: "retry" });
  await engine.execute({
    type: "production.run",
    commandId: "command_retry_valid_agent_result",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: staleSources.sources[0]!.sha256,
      intent: {
        kind: "retry",
        expectedRunId: failedAttempt.agentRunAction!.runId,
      },
    },
  });
  await expect(
    engine.inspect({ type: "source.analysis", input: { sourceId: source.id } }),
  ).resolves.toMatchObject({ status: "complete", problem: null });
  expect(runner.runCount).toBe(5);

  runner.model = "provider_default";
  for (const commandId of [
    "command_provider_default_first_run",
    "command_provider_default_second_run",
  ]) {
    await engine.execute({
      type: "production.run",
      commandId,
      input: {
        target: { kind: "script_analysis", sourceId: source.id },
        expectedSourceSha256: staleSources.sources[0]!.sha256,
      },
    });
  }
  expect(runner.runCount).toBe(6);

  await engine.execute({
    type: "project.close",
    commandId: "command_close_script_analysis_project",
  });
});

test("a runtime change immediately marks a completed Source analysis stale", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-script-analysis-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "运行环境过期.staticcomic");
  const sourcePath = join(
    process.cwd(),
    "tests/fixtures/fanren-script-sample.txt",
  );
  const runner = new FixtureScriptAnalysisRunner();
  const engine = createProductionEngine({ agentRunner: runner });

  await engine.execute({
    type: "project.create",
    commandId: "command_create_runtime_stale_project",
    input: {
      packagePath,
      title: "运行环境过期",
      primaryAspectRatio: "9:16",
    },
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_runtime_stale_source",
    input: {
      sourcePath,
      expectedProjectRevision: project.revision,
    },
  });
  const imported = await engine.inspect({ type: "project.sources" });
  const source = imported.sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_before_runtime_change",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });

  runner.executionFingerprint = "b".repeat(64);

  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    sources: [{ id: source.id, analysisStatus: "stale" }],
  });
  await expect(
    readScriptAnalysisDagNode(packagePath, source.id),
  ).resolves.toMatchObject({ status: "stale", outputs: [] });
  runner.executionFingerprint = "a".repeat(64);
  await expect(
    engine.inspect({ type: "source.analysis", input: { sourceId: source.id } }),
  ).resolves.toMatchObject({ status: "stale" });
  await engine.execute({
    type: "production.run",
    commandId: "command_reactivate_runtime_cache",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  await expect(
    engine.inspect({ type: "source.analysis", input: { sourceId: source.id } }),
  ).resolves.toMatchObject({ status: "complete" });
  expect(runner.runCount).toBe(1);
  await rm(join(packagePath, "agents/schemas/script-analysis.schema.json"));
  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    sources: [{ id: source.id, analysisStatus: "stale" }],
  });
  await expect(
    engine.inspect({ type: "source.analysis", input: { sourceId: source.id } }),
  ).resolves.toMatchObject({
    sourceId: source.id,
    status: "stale",
    analysis: { agentRunId: expect.any(String) },
  });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_runtime_stale_project",
  });

  const unavailableRuntimeEngine = createProductionEngine();
  await unavailableRuntimeEngine.execute({
    type: "project.open",
    commandId: "command_reopen_without_runtime",
    input: { packagePath },
  });
  await expect(
    unavailableRuntimeEngine.inspect({
      type: "source.analysis",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    sourceId: source.id,
    status: "stale",
    analysis: { agentRunId: expect.any(String) },
  });
  await unavailableRuntimeEngine.execute({
    type: "project.close",
    commandId: "command_close_without_runtime",
  });
});

test("a verified legacy provider-default analysis requires explicit local resume", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-provider-default-migration-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "默认模型迁移.staticcomic");
  const sourcePath = join(
    process.cwd(),
    "tests/fixtures/fanren-script-sample.txt",
  );
  const runner = new FixtureScriptAnalysisRunner();
  runner.model = "provider_default";
  runner.adapterVersion = "staticcomic-batch/v7";
  runner.executionFingerprint = "a".repeat(64);
  const initial = createProductionEngine({ agentRunner: runner });

  await initial.execute({
    type: "project.create",
    commandId: "command_create_provider_default_migration_project",
    input: {
      packagePath,
      title: "默认模型迁移",
      primaryAspectRatio: "9:16",
    },
  });
  const project = await initial.inspect({ type: "project.snapshot" });
  await initial.execute({
    type: "source.import",
    commandId: "command_import_provider_default_migration_source",
    input: { sourcePath, expectedProjectRevision: project.revision },
  });
  const source = (await initial.inspect({ type: "project.sources" }))
    .sources[0]!;
  await initial.execute({
    type: "production.run",
    commandId: "command_analyze_provider_default_before_migration",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  expect(runner.runCount).toBe(1);
  const legacyRunId = (
    await initial.inspect({
      type: "source.analysis",
      input: { sourceId: source.id },
    })
  ).analysis!.agentRunId;
  await initial.execute({
    type: "project.close",
    commandId: "command_close_provider_default_migration_project",
  });
  await appendLaterFailedRetry(packagePath, legacyRunId);

  runner.adapterVersion = "staticcomic-batch/v8";
  runner.executionFingerprint = "b".repeat(64);
  const reopened = createProductionEngine({ agentRunner: runner });
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_provider_default_migration_project",
    input: { packagePath },
  });

  await expect(
    reopened.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    sources: [{ id: source.id, analysisStatus: "stale" }],
    stageStates: { "stage.voice": "stale" },
  });
  await expect(
    reopened.inspect({ type: "source.analysis", input: { sourceId: source.id } }),
  ).resolves.toMatchObject({
    status: "stale",
    analysis: { agentRunId: legacyRunId },
    agentRunAction: null,
  });

  runner.legacyArtifactResume = {
    priorAdapterVersions: ["staticcomic-batch/v7"],
  };
  await expect(
    reopened.inspect({ type: "source.analysis", input: { sourceId: source.id } }),
  ).resolves.toMatchObject({
    status: "stale",
    agentRunAction: { kind: "resume", runId: legacyRunId },
  });
  await reopened.execute({
    type: "production.run",
    commandId: "command_resume_provider_default_legacy_analysis",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
      intent: { kind: "resume", expectedRunId: legacyRunId },
    },
  });
  await expect(
    reopened.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    sources: [{ id: source.id, analysisStatus: "complete" }],
    stageStates: { "stage.voice": "ready" },
  });
  await expect(
    readScriptAnalysisDagNode(packagePath, source.id),
  ).resolves.toMatchObject({ status: "succeeded", attempts: 1 });
  expect(runner.runCount).toBe(1);
  await reopened.execute({
    type: "project.close",
    commandId: "command_close_reopened_provider_default_migration_project",
  });
});

test("a failed runtime-stale reanalysis keeps the previous valid result readable", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-script-analysis-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "保留旧分析.staticcomic");
  const sourcePath = join(
    process.cwd(),
    "tests/fixtures/fanren-script-sample.txt",
  );
  const runner = new FixtureScriptAnalysisRunner();
  const engine = createProductionEngine({ agentRunner: runner });

  await engine.execute({
    type: "project.create",
    commandId: "command_create_readable_stale_project",
    input: {
      packagePath,
      title: "保留旧分析",
      primaryAspectRatio: "9:16",
    },
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_readable_stale_source",
    input: {
      sourcePath,
      expectedProjectRevision: project.revision,
    },
  });
  const imported = await engine.inspect({ type: "project.sources" });
  const source = imported.sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_before_failed_stale_retry",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  const completed = await engine.inspect({
    type: "source.analysis",
    input: { sourceId: source.id },
  });
  runner.executionFingerprint = "b".repeat(64);
  runner.returnInvalidResult = true;

  await expect(
    engine.execute({
      type: "production.run",
      commandId: "command_fail_runtime_stale_retry",
      input: {
        target: { kind: "script_analysis", sourceId: source.id },
        expectedSourceSha256: source.sha256,
      },
    }),
  ).rejects.toMatchObject({ code: "script_analysis.schema_invalid" });

  await expect(
    engine.inspect({ type: "source.analysis", input: { sourceId: source.id } }),
  ).resolves.toMatchObject({
    sourceId: source.id,
    status: "stale",
    analysis: { agentRunId: completed.analysis!.agentRunId },
    effectiveNarrationText: completed.analysis!.narrationText,
    problem: {
      code: "script_analysis.schema_invalid",
      messageKey: "script.analysis.invalid",
      retryable: true,
    },
  });
  await engine.execute({
    type: "project.close",
    commandId: "command_close_readable_stale_project",
  });

  const reopened = createProductionEngine({ agentRunner: runner });
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_readable_stale_project",
    input: { packagePath },
  });
  await expect(
    reopened.inspect({
      type: "source.analysis",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "stale",
    analysis: { agentRunId: completed.analysis!.agentRunId },
    problem: {
      code: "script_analysis.schema_invalid",
      messageKey: "script.analysis.invalid",
      retryable: true,
    },
  });
  await reopened.execute({
    type: "project.close",
    commandId: "command_close_reopened_readable_stale_project",
  });
});

test("an oversized Source line fails before Agent execution without corrupting restart state", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-script-analysis-limit-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "单行超限.staticcomic");
  const sourcePath = join(rootPath, "单行超限.txt");
  await writeFile(sourcePath, "甲".repeat(200_001), "utf8");
  const runner = new FixtureScriptAnalysisRunner();
  const engine = createProductionEngine({ agentRunner: runner });

  await engine.execute({
    type: "project.create",
    commandId: "command_create_oversized_line_project",
    input: {
      packagePath,
      title: "单行超限",
      primaryAspectRatio: "9:16",
    },
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_oversized_line_source",
    input: { sourcePath, expectedProjectRevision: project.revision },
  });
  const source = (await engine.inspect({ type: "project.sources" }))
    .sources[0]!;

  await expect(
    engine.execute({
      type: "production.run",
      commandId: "command_analyze_oversized_line_source",
      input: {
        target: { kind: "script_analysis", sourceId: source.id },
        expectedSourceSha256: source.sha256,
      },
    }),
  ).rejects.toMatchObject({
    code: "script_analysis.resource_limit",
    retryable: false,
  });
  expect(runner.runCount).toBe(0);
  await expect(
    engine.inspect({ type: "source.analysis", input: { sourceId: source.id } }),
  ).resolves.toMatchObject({ status: "ready", problem: null });

  await engine.execute({
    type: "project.close",
    commandId: "command_close_oversized_line_project",
  });
  const reopened = createProductionEngine({ agentRunner: runner });
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_oversized_line_project",
    input: { packagePath },
  });
  await expect(
    reopened.inspect({
      type: "source.analysis",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ status: "ready", problem: null });
  await reopened.execute({
    type: "project.close",
    commandId: "command_close_reopened_oversized_line_project",
  });
});

class FixtureScriptAnalysisRunner implements BatchAgentRunner {
  runCount = 0;
  returnInvalidResult = false;
  omitCanonicalClaims = false;
  returnInferenceResult = false;
  model = "fixture-script-model";
  adapterVersion = "fixture/v1";
  executionFingerprint = "a".repeat(64);
  legacyArtifactResume?: { priorAdapterVersions: readonly string[] };

  async cancel(_runId: string): Promise<boolean> {
    return false;
  }

  async resolve(_request: BatchAgentResolveRequest) {
    return {
      kind: "codex" as const,
      installationId: "cli_installation_codex_fixture",
      version: "1.0.0",
      model: this.model,
      adapterVersion: this.adapterVersion,
      executionFingerprint: this.executionFingerprint,
      ...(this.legacyArtifactResume === undefined
        ? {}
        : { legacyArtifactResume: this.legacyArtifactResume }),
    };
  }

  async run(request: BatchAgentRunRequest) {
    this.runCount += 1;
    if (this.returnInvalidResult) {
      return { structuredOutput: { schemaVersion: 2 } };
    }
    if (this.returnInferenceResult) {
      return {
        structuredOutput: {
          storyBeats: request.structure.sections.map((section) => ({
            summary: section.content.slice(0, 24),
            kind:
              section.kind === "ending_hook"
                ? "ending_hook"
                : section.kind === "hook"
                  ? "hook"
                  : "setup",
            sectionId: section.id,
            importance: 0.8,
          })),
          boundaryCandidates: [
            {
              afterSectionId: request.structure.sections.at(-1)!.id,
              storyCompleteness: 0.7,
              reason: "样例结尾形成完整钩子",
              endsWithHook: true,
            },
          ],
          protagonistCandidates: [
            {
              name: "我",
              aliases: [],
              evidenceSectionIds: [request.structure.sections[0]!.id],
              confidence: 0.9,
            },
          ],
          warnings: [],
        },
      };
    }
    const units = request.structure.sections.map((section, index) => ({
      id: `narration_unit_${index + 1}`,
      text: section.content,
      kind: section.content.includes("“")
        ? ("dialogue" as const)
        : ("sentence" as const),
      sourceSpan: section.sourceSpan,
    }));
    const inferredAnalysisFields = {
      storyBeats: request.structure.sections.map((section, index) => ({
        id: `story_beat_${index + 1}`,
        summary: section.content.slice(0, 24),
        kind:
          section.kind === "ending_hook"
            ? ("ending_hook" as const)
            : section.kind === "hook"
              ? ("hook" as const)
              : ("setup" as const),
        sourceSpan: section.sourceSpan,
        importance: 0.8,
      })),
      boundaryCandidates: [
        {
          id: "boundary_1",
          afterNarrationUnitId: units.at(-1)!.id,
          storyCompleteness: 0.7,
          reason: "样例结尾形成完整钩子",
          endsWithHook: true,
        },
      ],
      protagonistCandidates: [
        {
          name: "我",
          aliases: [],
          evidence: [request.structure.sections[1]!.sourceSpan],
          confidence: 0.9,
        },
      ],
    };
    return {
      structuredOutput: this.omitCanonicalClaims
        ? inferredAnalysisFields
        : {
            schemaVersion: 2,
            sourceId: request.source.id,
            sourceSha256: request.source.sha256,
            agentRunId: request.runId,
            sections: request.structure.sections,
            narrationText: request.structure.narrationText,
            narrationUnits: units,
            ...inferredAnalysisFields,
          },
      usage: {
        inputTokens: 100,
        outputTokens: 200,
      },
    };
  }
}

async function readScriptAnalysisDagNode(
  packagePath: string,
  sourceId: string,
): Promise<Record<string, unknown>> {
  const state = JSON.parse(
    await readFile(join(packagePath, "dag/state.json"), "utf8"),
  ) as { nodes: Array<Record<string, unknown>> };
  const node = state.nodes.find(
    (candidate) =>
      candidate.type === "script.analyze" &&
      (candidate.scope as { sourceId?: string }).sourceId === sourceId,
  );
  if (node === undefined) {
    throw new Error("Expected the Source Script Analysis DAG node.");
  }
  return node;
}

async function appendLaterFailedRetry(
  packagePath: string,
  predecessorRunId: string,
): Promise<void> {
  const predecessor = JSON.parse(
    await readFile(
      join(packagePath, "agents/runs", `${predecessorRunId}.json`),
      "utf8",
    ),
  ) as AgentRunDocument;
  const retryId = "agent_run_legacy_later_failed";
  const startedAt = new Date(
    Date.parse(predecessor.finishedAt ?? predecessor.startedAt) + 1_000,
  ).toISOString();
  const finishedAt = new Date(Date.parse(startedAt) + 1_000).toISOString();
  const problem = {
    code: "agent.run_failed",
    messageKey: "script.analysis.failed",
    retryable: true,
  } as const;
  const { finishedAt: _finishedAt, output: _output, usage: _usage, ...base } =
    predecessor;
  const retry: AgentRunDocument = {
    ...base,
    id: retryId,
    retryOfRunId: predecessor.id,
    attempt: predecessor.attempt + 1,
    status: "failed",
    startedAt,
    finishedAt,
    problem,
    eventsPath: `agents/runs/${retryId}.events.jsonl`,
  };
  await writeFile(
    join(packagePath, "agents/runs", `${retryId}.json`),
    serializeAgentRunDocument(retry),
    "utf8",
  );
  await writeFile(
    join(packagePath, "agents/runs", `${retryId}.events.jsonl`),
    [
      serializeAgentRunEvent({
        schemaVersion: 2,
        runId: retryId,
        sequence: 1,
        type: "started",
        occurredAt: startedAt,
      }),
      serializeAgentRunEvent({
        schemaVersion: 2,
        runId: retryId,
        sequence: 2,
        type: "failed",
        occurredAt: finishedAt,
        problem,
      }),
    ].join(""),
    "utf8",
  );
}

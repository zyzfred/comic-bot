import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import type {
  BatchAgentResolveRequest,
  BatchAgentRunRequest,
  BatchAgentRunner,
} from "../../src/agents/batch-agent-runner";
import { createProductionEngine } from "../../src/engine/create-production-engine";
import { ProductionProblem } from "../../src/engine/production-engine";
import { FakeAsyncNarrationAdapter } from "../../src/narration/fake-narration-adapter";
import {
  DagStateStore,
  type DagStateNode,
} from "../../src/project-store/dag-state-store";
import { ProjectStore } from "../../src/project-store/project-store";

const temporaryRoots: string[] = [];
const engines: Array<ReturnType<typeof createProductionEngine>> = [];

afterEach(async () => {
  await Promise.allSettled(
    engines.splice(0).map((engine) =>
      engine.execute({
        type: "project.close",
        commandId: "command_close_episode_timeline_fixture",
      }),
    ),
  );
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("locked narration compiles durable Source-local Episodes at the first eligible real-audio boundary", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-episodes-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "分集与字幕.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  const spokenSentences = [
    "甲踏入山门。",
    "乙揭开谜底。",
    "丙完成试炼。",
    "丁留下新钩子。",
  ];
  await writeFile(
    sourcePath,
    `【正文】：\n${spokenSentences.join("\n")}`,
    "utf8",
  );

  const adapter = new FakeAsyncNarrationAdapter([
    {
      taskId: "task_episode_timeline_fixture",
      fileId: "file_episode_timeline_fixture",
      processingQueries: 0,
      artifact: {
        audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
        mediaType: "audio/mpeg",
        durationMilliseconds: 850_000,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: [
          sentenceTiming(1, spokenSentences[0]!, 0, 290_000),
          sentenceTiming(2, spokenSentences[1]!, 290_000, 310_000),
          sentenceTiming(3, spokenSentences[2]!, 310_000, 650_000),
          sentenceTiming(4, spokenSentences[3]!, 650_000, 850_000),
        ],
      },
    },
  ]);
  const engine = trackEngine(
    createProductionEngine({
      agentRunner: new EpisodeScriptAnalysisRunner(spokenSentences),
      narrationAdapter: adapter,
      narrationPollIntervalMs: 1,
    }),
  );

  await engine.execute({
    type: "project.create",
    commandId: "command_create_episode_timeline_fixture",
    input: {
      packagePath,
      title: "分集与字幕",
      primaryAspectRatio: "9:16",
    },
  });
  const created = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_episode_timeline_source",
    input: { sourcePath, expectedProjectRevision: created.revision },
  });
  const source = (await engine.inspect({ type: "project.sources" }))
    .sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_episode_timeline_source",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_episode_timeline_narration",
    input: {
      sourceId: source.id,
      expectedSourceSha256: source.sha256,
      voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" },
      preferredCharactersPerMinute: 320,
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
      confirmLockedMasterInvalidation: false,
    },
  });
  await vi.waitFor(async () => {
    await expect(
      engine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ status: "ready_to_lock" });
  });
  const draft = await engine.inspect({
    type: "source.narration",
    input: { sourceId: source.id },
  });
  await engine.execute({
    type: "narration.lock",
    commandId: "command_lock_episode_timeline_narration",
    input: {
      sourceId: source.id,
      expectedGenerationId: draft.generationId!,
    },
  });

  await engine.execute({
    type: "production.run",
    commandId: "command_compile_episode_timelines",
    input: {
      target: { kind: "episode_timelines", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  const dagAfterInitialCompilation = await readFile(
    join(packagePath, "dag/state.json"),
  );

  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    stageStates: { "stage.episodes": "complete" },
  });

  const dagWithPendingTimeline = JSON.parse(
    dagAfterInitialCompilation.toString("utf8"),
  ) as { nodes: DagStateNode[] };
  dagWithPendingTimeline.nodes = dagWithPendingTimeline.nodes.map((node) =>
    node.type === "timeline.compile_base" && node.scope.sourceId === source.id
      ? (() => {
          const {
            cacheKey: _cacheKey,
            startedAt: _startedAt,
            finishedAt: _finishedAt,
            checkpoint: _checkpoint,
            problem: _problem,
            ...readyTimeline
          } = node;
          return { ...readyTimeline, status: "ready" as const, outputs: [] };
        })()
      : node,
  );
  await writeFile(
    join(packagePath, "dag/state.json"),
    `${JSON.stringify(sortJsonKeys(dagWithPendingTimeline), null, 2)}\n`,
    "utf8",
  );
  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    stageStates: { "stage.episodes": "ready" },
  });
  await writeFile(
    join(packagePath, "dag/state.json"),
    dagAfterInitialCompilation,
  );

  const index = await engine.inspect({ type: "project.episode_index" });
  expect(index).toMatchObject({
    sources: [
      {
        sourceId: source.id,
        status: "ready",
        episodes: [
          {
            ordinal: 1,
            actualDurationFrames: 9_300,
            sourceStartFrame: 0,
            sourceEndFrame: 9_300,
            manualPaddingFrames: 0,
          },
          {
            ordinal: 2,
            actualDurationFrames: 16_200,
            sourceStartFrame: 9_300,
            sourceEndFrame: 25_500,
            manualPaddingFrames: 0,
          },
        ],
      },
    ],
  });
  const episodeId = index.sources[0]!.episodes[0]!.id;
  const review = await engine.inspect({
    type: "episode.timeline_review",
    input: { episodeId },
  });
  expect(review).toMatchObject({
    timelineRevision: 1,
    fps: 30,
    episode: {
      id: episodeId,
      actualDurationFrames: 9_300,
    },
    boundaries: [
      {
        id: "boundary_2",
        frame: 9_300,
        storyCompleteness: 0.9,
      },
    ],
    subtitles: [
      { displayText: spokenSentences[0], spokenText: spokenSentences[0] },
      { displayText: spokenSentences[1], spokenText: spokenSentences[1] },
    ],
    problem: null,
  });
  expect(JSON.stringify(review)).not.toContain(packagePath);

  const lockedBeforeEdit = await engine.inspect({
    type: "source.narration",
    input: { sourceId: source.id },
  });
  const firstSubtitle = review.subtitles[0]!;
  await engine.execute({
    type: "episode.subtitle.save",
    commandId: "command_save_episode_subtitle",
    input: {
      episodeId,
      subtitleId: firstSubtitle.id,
      displayText: "甲踏入山门！",
      startFrame: firstSubtitle.startFrame,
      endFrame: firstSubtitle.endFrame - 30,
      expectedProjectRevision: index.projectRevision,
      expectedTimelineRevision: review.timelineRevision,
    },
  });
  const editedReview = await engine.inspect({
    type: "episode.timeline_review",
    input: { episodeId },
  });
  expect(editedReview.timelineRevision).toBe(2);
  expect(editedReview.subtitles[0]).toMatchObject({
    id: firstSubtitle.id,
    displayText: "甲踏入山门！",
    spokenText: spokenSentences[0],
    startFrame: firstSubtitle.startFrame,
    endFrame: firstSubtitle.endFrame - 30,
    edited: true,
    timingEdited: true,
  });
  await expect(
    engine.execute({
      type: "episode.subtitle.save",
      commandId: "command_reject_stale_episode_subtitle",
      input: {
        episodeId,
        subtitleId: firstSubtitle.id,
        displayText: "过期的字幕修改",
        startFrame: firstSubtitle.startFrame,
        endFrame: firstSubtitle.endFrame,
        expectedProjectRevision: index.projectRevision,
        expectedTimelineRevision: review.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({ code: "project.revision_stale" });
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "locked",
    master: {
      id: lockedBeforeEdit.master!.id,
      audio: { sha256: lockedBeforeEdit.master!.audio.sha256 },
    },
  });

  const editedIndex = await engine.inspect({ type: "project.episode_index" });
  await engine.execute({
    type: "production.run",
    commandId: "command_recompile_episode_timelines_after_subtitle_edit",
    input: {
      target: { kind: "episode_timelines", sourceId: source.id },
      expectedSourceSha256: source.sha256,
      expectedProjectRevision: editedIndex.projectRevision,
    },
  });
  const regeneratedReview = await engine.inspect({
    type: "episode.timeline_review",
    input: { episodeId },
  });
  expect(regeneratedReview.timelineRevision).toBe(3);
  expect(regeneratedReview.subtitles[0]).toMatchObject({
    id: firstSubtitle.id,
    displayText: "甲踏入山门！",
    spokenText: spokenSentences[0],
    startFrame: firstSubtitle.startFrame,
    endFrame: firstSubtitle.endFrame - 30,
    edited: true,
    timingEdited: true,
  });

  const manifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    sources: Array<{ id: string; narrationAlignmentPath: string }>;
    episodes: Array<{
      timelinePath: string;
      timelineSha256: string;
      srtPath: string;
      srtSha256: string;
    }>;
  };
  const episodeReference = manifest.episodes.find(({ timelinePath }) =>
    timelinePath.includes(episodeId),
  )!;
  await expect(
    readFile(join(packagePath, episodeReference.srtPath), "utf8"),
  ).resolves.toContain("00:00:00,000 --> 00:04:49,000\n甲踏入山门！");

  await rm(join(packagePath, episodeReference.srtPath));

  await engine.execute({
    type: "project.close",
    commandId: "command_close_before_episode_reopen",
  });
  await writeFile(
    join(packagePath, "dag/state.json"),
    dagAfterInitialCompilation,
  );
  const reopened = trackEngine(createProductionEngine());
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_episode_timeline_fixture",
    input: { packagePath },
  });
  const reopenedReview = await reopened.inspect({
    type: "episode.timeline_review",
    input: { episodeId },
  });
  expect(reopenedReview.timelineRevision).toBe(3);
  expect(reopenedReview.subtitles[0]).toMatchObject({
    id: firstSubtitle.id,
    displayText: "甲踏入山门！",
  });
  const repairedManifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    episodes: Array<{
      id: string;
      srtPath: string;
      srtSha256: string;
    }>;
  };
  const repairedEpisodeReference = repairedManifest.episodes.find(
    ({ id }) => id === episodeId,
  )!;
  expect(repairedEpisodeReference.srtPath).not.toBe(episodeReference.srtPath);
  expect(repairedEpisodeReference.srtPath).toMatch(
    new RegExp(
      `^episodes/${episodeId}/subtitles\\.${episodeReference.srtSha256}` +
        "\\.recovery-[a-f0-9-]{36}\\.srt$",
      "u",
    ),
  );
  const repairedSrtBytes = await readFile(
    join(packagePath, repairedEpisodeReference.srtPath),
  );
  expect(repairedSrtBytes.toString("utf8")).toContain("甲踏入山门！");
  expect(createHash("sha256").update(repairedSrtBytes).digest("hex")).toBe(
    repairedEpisodeReference.srtSha256,
  );

  const reopenedSnapshot = await reopened.inspect({ type: "project.snapshot" });
  const reconciledDag = await new DagStateStore().inspect(
    packagePath,
    reopenedSnapshot.project.id,
  );
  expect(
    reconciledDag.nodes.find(
      (node) =>
        node.type === "timeline.compile_base" &&
        node.scope.episodeId === episodeId,
    ),
  ).toMatchObject({
    status: "succeeded",
    outputs: [
      { sha256: episodeReference.timelineSha256 },
      { sha256: episodeReference.srtSha256 },
    ],
  });

  const sourceReference = manifest.sources.find(({ id }) => id === source.id)!;
  const alignmentPath = join(
    packagePath,
    sourceReference.narrationAlignmentPath,
  );
  const alignmentBytes = await readFile(alignmentPath);
  await rm(alignmentPath);
  await expect(
    reopened.inspect({ type: "project.episode_index" }),
  ).resolves.toMatchObject({
    sources: [
      {
        sourceId: source.id,
        status: "stale",
        problem: { code: "episode_timeline.alignment_invalid" },
      },
    ],
  });
  await expect(
    new DagStateStore().inspect(packagePath, reopenedSnapshot.project.id),
  ).resolves.toMatchObject({
    nodes: expect.arrayContaining([
      expect.objectContaining({
        type: "narration.align",
        status: "ready",
        outputs: [],
      }),
      expect.objectContaining({
        type: "episodes.finalize",
        status: "pending",
        outputs: [],
      }),
    ]),
  });
  await writeFile(alignmentPath, alignmentBytes);

  const reopenedProject = await reopened.inspect({ type: "project.snapshot" });
  await reopened.execute({
    type: "source.narration.save",
    commandId: "command_change_spoken_text_after_episode_compile",
    input: {
      sourceId: source.id,
      narrationText: `${spokenSentences.join("\n")}\n新的旁白。`,
      expectedProjectRevision: reopenedProject.revision,
      expectedSourceSha256: source.sha256,
      confirmLockedMasterInvalidation: true,
    },
  });
  await expect(
    reopened.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ status: "stale", master: null });
  await expect(
    reopened.inspect({ type: "project.episode_index" }),
  ).resolves.toMatchObject({
    sources: [
      {
        sourceId: source.id,
        status: "stale",
        episodes: expect.arrayContaining([
          expect.objectContaining({
            id: episodeId,
            status: "needs_attention",
          }),
        ]),
      },
    ],
  });
  await expect(
    reopened.inspect({
      type: "episode.timeline_review",
      input: { episodeId },
    }),
  ).resolves.toMatchObject({
    episode: { status: "needs_attention" },
    subtitles: expect.arrayContaining([
      expect.objectContaining({ displayText: "甲踏入山门！" }),
    ]),
  });

  await reopened.execute({
    type: "project.close",
    commandId: "command_close_after_srt_recovery_commit",
  });
  const reopenedAgain = trackEngine(createProductionEngine());
  await reopenedAgain.execute({
    type: "project.open",
    commandId: "command_reopen_after_srt_recovery_commit",
    input: { packagePath },
  });
  await expect(
    reopenedAgain.inspect({
      type: "episode.timeline_review",
      input: { episodeId },
    }),
  ).resolves.toMatchObject({
    subtitles: expect.arrayContaining([
      expect.objectContaining({ displayText: "甲踏入山门！" }),
    ]),
  });
  const twiceReopenedManifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as { episodes: Array<{ id: string; srtPath: string }> };
  expect(
    twiceReopenedManifest.episodes.find(({ id }) => id === episodeId)!.srtPath,
  ).toBe(repairedEpisodeReference.srtPath);
});

test("a narration override persists one effective-text-only Episode across reopen", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-override-episodes-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "旁白覆写分集.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  const sourceSentences = ["原文第一句。", "原文第二句。"];
  const overrideSegments = ["这是全新的", "旁白内容。"];
  const overrideText = overrideSegments.join("");
  await writeFile(
    sourcePath,
    `【正文】：\n${sourceSentences.join("\n")}`,
    "utf8",
  );

  const engine = trackEngine(
    createProductionEngine({
      agentRunner: new EpisodeScriptAnalysisRunner(sourceSentences),
      narrationAdapter: new FakeAsyncNarrationAdapter([
        {
          taskId: "task_override_episode_fixture",
          fileId: "file_override_episode_fixture",
          processingQueries: 0,
          artifact: {
            audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
            mediaType: "audio/mpeg",
            durationMilliseconds: 20_000,
            sampleRateHz: 32_000,
            channels: 1,
            sentenceTimings: [
              sentenceTiming(1, overrideSegments[0]!, 0, 8_000),
              sentenceTiming(2, overrideSegments[1]!, 8_000, 20_000),
            ],
          },
        },
      ]),
      narrationPollIntervalMs: 1,
    }),
  );

  await engine.execute({
    type: "project.create",
    commandId: "command_create_override_episode_fixture",
    input: { packagePath, title: "旁白覆写分集", primaryAspectRatio: "9:16" },
  });
  const created = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_override_episode_source",
    input: { sourcePath, expectedProjectRevision: created.revision },
  });
  const source = (await engine.inspect({ type: "project.sources" }))
    .sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_override_episode_source",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  const analyzed = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.narration.save",
    commandId: "command_save_override_episode_text",
    input: {
      sourceId: source.id,
      narrationText: overrideText,
      expectedProjectRevision: analyzed.revision,
      expectedSourceSha256: source.sha256,
      confirmLockedMasterInvalidation: false,
    },
  });
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_override_episode_narration",
    input: {
      sourceId: source.id,
      expectedSourceSha256: source.sha256,
      voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" },
      preferredCharactersPerMinute: 320,
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
      confirmLockedMasterInvalidation: false,
    },
  });
  await vi.waitFor(async () => {
    await expect(
      engine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ status: "ready_to_lock" });
  });
  const draft = await engine.inspect({
    type: "source.narration",
    input: { sourceId: source.id },
  });
  await engine.execute({
    type: "narration.lock",
    commandId: "command_lock_override_episode_narration",
    input: {
      sourceId: source.id,
      expectedGenerationId: draft.generationId!,
    },
  });
  await engine.execute({
    type: "production.run",
    commandId: "command_compile_override_episode_timeline",
    input: {
      target: { kind: "episode_timelines", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });

  const index = await engine.inspect({ type: "project.episode_index" });
  expect(index.sources).toMatchObject([
    {
      sourceId: source.id,
      status: "ready",
      episodes: [
        {
          ordinal: 1,
          sourceStartFrame: 0,
          sourceEndFrame: 600,
          actualDurationFrames: 600,
          manualPaddingFrames: 8_400,
        },
      ],
    },
  ]);
  const manifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    sources: Array<{
      id: string;
      narrationMasterSha256: string;
      narrationAlignmentPath: string;
      narrationAlignmentSha256: string;
    }>;
    episodes: Array<{ timelinePath: string }>;
  };
  const timeline = JSON.parse(
    await readFile(
      join(packagePath, manifest.episodes[0]!.timelinePath),
      "utf8",
    ),
  ) as {
    narrationSegments: Array<{
      narrationUnitIds: string[];
      spokenText: string;
    }>;
    markers: unknown[];
  };
  expect(timeline.narrationSegments).toEqual([
    expect.objectContaining({
      narrationUnitIds: [],
      spokenText: overrideSegments[0],
    }),
    expect.objectContaining({
      narrationUnitIds: [],
      spokenText: overrideSegments[1],
    }),
  ]);
  expect(timeline.markers).toEqual([]);

  await engine.execute({
    type: "project.close",
    commandId: "command_close_override_episode_fixture",
  });
  const reopened = trackEngine(createProductionEngine());
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_override_episode_fixture",
    input: { packagePath },
  });
  await expect(
    reopened.inspect({ type: "project.episode_index" }),
  ).resolves.toMatchObject({
    sources: [
      {
        sourceId: source.id,
        status: "ready",
        episodes: [expect.objectContaining({ ordinal: 1 })],
      },
    ],
  });

  await reopened.execute({
    type: "project.close",
    commandId: "command_close_valid_override_reopen",
  });
  const sourceReference = manifest.sources[0]!;
  const alignment = JSON.parse(
    await readFile(
      join(packagePath, sourceReference.narrationAlignmentPath),
      "utf8",
    ),
  ) as {
    segments: Array<{ narrationUnitIds: string[] }>;
  };
  alignment.segments.forEach((segment, index) => {
    segment.narrationUnitIds = [`narration_unit_${index + 1}`];
  });
  const tamperedAlignment = `${JSON.stringify(alignment, null, 2)}\n`;
  const tamperedAlignmentSha256 = createHash("sha256")
    .update(tamperedAlignment)
    .digest("hex");
  const tamperedAlignmentPath =
    `sources/narration/${source.id}.${sourceReference.narrationMasterSha256}.` +
    `${tamperedAlignmentSha256}.alignment.json`;
  await writeFile(
    join(packagePath, tamperedAlignmentPath),
    tamperedAlignment,
    "utf8",
  );
  sourceReference.narrationAlignmentPath = tamperedAlignmentPath;
  sourceReference.narrationAlignmentSha256 = tamperedAlignmentSha256;
  await writeFile(
    join(packagePath, "project.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  const tamperedReopen = trackEngine(createProductionEngine());
  await tamperedReopen.execute({
    type: "project.open",
    commandId: "command_reopen_semantically_tampered_override_alignment",
    input: { packagePath },
  });
  await expect(
    tamperedReopen.inspect({ type: "project.episode_index" }),
  ).resolves.toMatchObject({
    sources: [
      {
        sourceId: source.id,
        status: "stale",
        problem: { code: "episode_timeline.alignment_invalid" },
      },
    ],
  });
});

test("failed Episode compilation survives reopen and a successful retry clears the failure", async () => {
  const projectStore = new FailOnceEpisodeCompilationProjectStore();
  const fixture = await createLockedEpisodeCompilationFixture(projectStore);

  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_fail_episode_compilation",
      input: {
        target: { kind: "episode_timelines", sourceId: fixture.source.id },
        expectedSourceSha256: fixture.source.sha256,
      },
    }),
  ).rejects.toMatchObject({
    code: "episode_timeline.compile_failed",
    retryable: true,
  });
  await expect(
    fixture.engine.inspect({ type: "project.episode_index" }),
  ).resolves.toMatchObject({
    sources: [
      {
        sourceId: fixture.source.id,
        status: "failed",
        problem: {
          code: "episode_timeline.compile_failed",
          retryable: true,
        },
      },
    ],
  });
  const failedProject = await fixture.engine.inspect({
    type: "project.snapshot",
  });
  const failedDag = await new DagStateStore().inspect(
    fixture.packagePath,
    failedProject.project.id,
  );
  expect(
    failedDag.nodes.find(
      (node) =>
        node.type === "narration.align" &&
        node.scope.sourceId === fixture.source.id,
    ),
  ).toMatchObject({
    status: "failed",
    attempts: 1,
    inputHashes: {
      source_sha256: fixture.source.sha256,
      analysis_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      spoken_text_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      narration_master_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      alignment_contract_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    },
    checkpoint: {
      schemaVersion: 1,
      baselineProjectRevision: expect.stringMatching(/^[a-f0-9]{64}$/u),
      baselineAuthoritySha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    },
    problem: {
      code: "episode_timeline.compile_failed",
      retryable: true,
    },
  });

  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_failed_episode_compilation",
  });
  const reopened = trackEngine(createProductionEngine());
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_failed_episode_compilation",
    input: { packagePath: fixture.packagePath },
  });
  const failedIndex = await reopened.inspect({
    type: "project.episode_index",
  });
  expect(failedIndex).toMatchObject({
    sources: [
      {
        sourceId: fixture.source.id,
        status: "failed",
        problem: {
          code: "episode_timeline.compile_failed",
          retryable: true,
        },
      },
    ],
  });

  await reopened.execute({
    type: "production.run",
    commandId: "command_retry_episode_compilation",
    input: {
      target: { kind: "episode_timelines", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
      expectedProjectRevision: failedIndex.projectRevision,
    },
  });
  await expect(
    reopened.inspect({ type: "project.episode_index" }),
  ).resolves.toMatchObject({
    sources: [
      {
        sourceId: fixture.source.id,
        status: "ready",
        problem: null,
        episodes: expect.arrayContaining([
          expect.objectContaining({ ordinal: 1 }),
        ]),
      },
    ],
  });
  const succeededProject = await reopened.inspect({
    type: "project.snapshot",
  });
  const succeededDag = await new DagStateStore().inspect(
    fixture.packagePath,
    succeededProject.project.id,
  );
  expect(
    succeededDag.nodes.find(
      (node) =>
        node.type === "narration.align" &&
        node.scope.sourceId === fixture.source.id,
    ),
  ).toMatchObject({
    status: "succeeded",
    attempts: 2,
    outputs: [expect.objectContaining({ name: "aligned_narration_segments" })],
  });
  const succeededAlignment = succeededDag.nodes.find(
    (node) =>
      node.type === "narration.align" &&
      node.scope.sourceId === fixture.source.id,
  )!;
  expect(succeededAlignment).not.toHaveProperty("problem");
  expect(succeededAlignment).not.toHaveProperty("checkpoint");
});

test("a lifecycle-state save failure does not replace the compilation problem", async () => {
  const projectStore = new CompileAndStateFailureProjectStore();
  const fixture = await createLockedEpisodeCompilationFixture(projectStore);
  projectStore.bindPackagePath(fixture.packagePath);

  let rejection: unknown;
  try {
    await fixture.engine.execute({
      type: "production.run",
      commandId: "command_fail_episode_compilation_and_state_save",
      input: {
        target: { kind: "episode_timelines", sourceId: fixture.source.id },
        expectedSourceSha256: fixture.source.sha256,
      },
    });
  } catch (error) {
    rejection = error;
  }

  expect(rejection).toMatchObject({
    code: "episode_timeline.boundary_invalid",
    retryable: false,
    cause: expect.any(AggregateError),
  });
  expect((rejection as Error & { cause: AggregateError }).cause.errors).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        code: "episode_timeline.boundary_invalid",
      }),
      expect.objectContaining({
        code: "episode_timeline.state_save_failed",
      }),
    ]),
  );
});

test("reopen restores the previous concrete failure when its retry is interrupted", async () => {
  const projectStore = new FailOnceEpisodeCompilationProjectStore(
    "episode_timeline.boundary_invalid",
  );
  const fixture = await createLockedEpisodeCompilationFixture(projectStore);
  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_fail_before_interrupted_episode_retry",
      input: {
        target: { kind: "episode_timelines", sourceId: fixture.source.id },
        expectedSourceSha256: fixture.source.sha256,
      },
    }),
  ).rejects.toMatchObject({
    code: "episode_timeline.boundary_invalid",
    retryable: true,
  });
  const prepared = await projectStore.prepareEpisodeTimelineInput(
    fixture.source.id,
    fixture.source.sha256,
  );
  const retryInput = {
    sourceId: fixture.source.id,
    expectedProjectRevision: prepared.projectRevision,
    expectedSourceSha256: prepared.sourceSha256,
    expectedAnalysisSha256: prepared.analysis.sha256,
    expectedSpokenTextSha256: prepared.narrationMaster.spokenTextSha256,
    expectedNarrationMasterSha256: prepared.narrationMaster.sha256,
  };
  const retryHashes =
    await projectStore.beginEpisodeTimelineCompilation(retryInput);
  await expect(
    projectStore.beginEpisodeTimelineCompilation(retryInput),
  ).resolves.toEqual(retryHashes);
  await expect(
    fixture.engine.inspect({ type: "project.episode_index" }),
  ).resolves.toMatchObject({
    sources: [
      {
        sourceId: fixture.source.id,
        status: "running",
        problem: null,
      },
    ],
  });
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_interrupted_episode_retry",
  });

  const reopened = trackEngine(createProductionEngine());
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_interrupted_episode_retry",
    input: { packagePath: fixture.packagePath },
  });
  await expect(
    reopened.inspect({ type: "project.episode_index" }),
  ).resolves.toMatchObject({
    sources: [
      {
        sourceId: fixture.source.id,
        status: "failed",
        problem: {
          code: "episode_timeline.boundary_invalid",
          retryable: true,
        },
      },
    ],
  });
});

test("Episode index projects running while the current compilation is still saving", async () => {
  const projectStore = new BlockingEpisodeCompilationProjectStore();
  const fixture = await createLockedEpisodeCompilationFixture(projectStore);
  const running = fixture.engine.execute({
    type: "production.run",
    commandId: "command_run_blocked_episode_compilation",
    input: {
      target: { kind: "episode_timelines", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });
  await projectStore.waitUntilSaving();

  await expect(
    fixture.engine.inspect({ type: "project.episode_index" }),
  ).resolves.toMatchObject({
    sources: [
      {
        sourceId: fixture.source.id,
        status: "running",
        problem: null,
      },
    ],
  });

  projectStore.releaseSave();
  await running;
  await expect(
    fixture.engine.inspect({ type: "project.episode_index" }),
  ).resolves.toMatchObject({
    sources: [
      {
        sourceId: fixture.source.id,
        status: "ready",
        problem: null,
      },
    ],
  });
});

test("reopen lets a manifest published before P50 reconciliation win over its real running checkpoint", async () => {
  const dagStateStore = new BlockingEpisodeAuthorityDagStateStore();
  const fixture = await createLockedEpisodeCompilationFixture(
    new ProjectStore({}, dagStateStore),
  );
  const project = await fixture.engine.inspect({ type: "project.snapshot" });
  dagStateStore.failNextEpisodeAuthorityReconciliation();
  const publishing = fixture.engine.execute({
    type: "production.run",
    commandId: "command_publish_before_p50_crash",
    input: {
      target: { kind: "episode_timelines", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });
  await dagStateStore.waitUntilEpisodeAuthorityReconciliation();
  const [publishedManifestBytes, runningDagBytes] = await Promise.all([
    readFile(join(fixture.packagePath, "project.json")),
    readFile(join(fixture.packagePath, "dag/state.json")),
  ]);
  const crashWindowDag = JSON.parse(runningDagBytes.toString("utf8")) as {
    nodes: Array<{
      type: string;
      scope: { sourceId?: string };
      status: string;
    }>;
  };
  expect(
    crashWindowDag.nodes.find(
      (node) =>
        node.type === "narration.align" &&
        node.scope.sourceId === fixture.source.id,
    ),
  ).toMatchObject({ status: "running" });

  dagStateStore.releaseEpisodeAuthorityReconciliation();
  await expect(publishing).rejects.toMatchObject({
    code: "episode_timeline.save_failed",
  });
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_after_p50_reconciliation_failure",
  });
  await Promise.all([
    writeFile(
      join(fixture.packagePath, "project.json"),
      publishedManifestBytes,
    ),
    writeFile(join(fixture.packagePath, "dag/state.json"), runningDagBytes),
  ]);

  const reopened = trackEngine(createProductionEngine());
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_published_p50_crash_fixture",
    input: { packagePath: fixture.packagePath },
  });
  await expect(
    reopened.inspect({ type: "project.episode_index" }),
  ).resolves.toMatchObject({
    sources: [
      {
        sourceId: fixture.source.id,
        status: "ready",
        problem: null,
        episodes: expect.arrayContaining([
          expect.objectContaining({ ordinal: 1 }),
        ]),
      },
    ],
  });
  const repaired = await new DagStateStore().inspect(
    fixture.packagePath,
    project.project.id,
  );
  expect(
    repaired.nodes.find(
      (node) =>
        node.type === "narration.align" &&
        node.scope.sourceId === fixture.source.id,
    ),
  ).toMatchObject({
    status: "succeeded",
    outputs: [expect.objectContaining({ name: "aligned_narration_segments" })],
  });
  expect(repaired.nodes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: "episodes.finalize",
        scope: expect.objectContaining({ sourceId: fixture.source.id }),
        status: "succeeded",
      }),
      expect.objectContaining({
        type: "timeline.compile_base",
        scope: expect.objectContaining({ sourceId: fixture.source.id }),
        status: "succeeded",
      }),
    ]),
  );
});

test("reopen converts an unpublished local P50 run into a retryable interruption", async () => {
  const projectStore = new ProjectStore();
  const fixture = await createLockedEpisodeCompilationFixture(projectStore);
  const prepared = await projectStore.prepareEpisodeTimelineInput(
    fixture.source.id,
    fixture.source.sha256,
  );
  await projectStore.beginEpisodeTimelineCompilation({
    sourceId: fixture.source.id,
    expectedProjectRevision: prepared.projectRevision,
    expectedSourceSha256: prepared.sourceSha256,
    expectedAnalysisSha256: prepared.analysis.sha256,
    expectedSpokenTextSha256: prepared.narrationMaster.spokenTextSha256,
    expectedNarrationMasterSha256: prepared.narrationMaster.sha256,
  });
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_unpublished_p50_run",
  });

  const reopened = trackEngine(createProductionEngine());
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_unpublished_p50_run",
    input: { packagePath: fixture.packagePath },
  });
  await expect(
    reopened.inspect({ type: "project.episode_index" }),
  ).resolves.toMatchObject({
    sources: [
      {
        sourceId: fixture.source.id,
        status: "failed",
        problem: {
          code: "episode_timeline.interrupted",
          retryable: true,
        },
      },
    ],
  });
  const reopenedProject = await reopened.inspect({ type: "project.snapshot" });
  const interruptedDag = await new DagStateStore().inspect(
    fixture.packagePath,
    reopenedProject.project.id,
  );
  expect(
    interruptedDag.nodes.find(
      (node) =>
        node.type === "narration.align" &&
        node.scope.sourceId === fixture.source.id,
    ),
  ).toMatchObject({
    status: "failed",
    attempts: 1,
    problem: {
      code: "episode_timeline.interrupted",
      retryable: true,
    },
    checkpoint: {
      schemaVersion: 1,
      baselineProjectRevision: expect.stringMatching(/^[a-f0-9]{64}$/u),
      baselineAuthoritySha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    },
  });
});

test("a changed narration authority is not masked by an older compilation failure", async () => {
  const fixture = await createLockedEpisodeCompilationFixture(
    new FailOnceEpisodeCompilationProjectStore(),
  );
  await expect(
    fixture.engine.execute({
      type: "production.run",
      commandId: "command_fail_before_authority_change",
      input: {
        target: { kind: "episode_timelines", sourceId: fixture.source.id },
        expectedSourceSha256: fixture.source.sha256,
      },
    }),
  ).rejects.toMatchObject({ code: "episode_timeline.compile_failed" });
  const failedProject = await fixture.engine.inspect({
    type: "project.snapshot",
  });

  await fixture.engine.execute({
    type: "source.narration.save",
    commandId: "command_change_authority_after_episode_failure",
    input: {
      sourceId: fixture.source.id,
      narrationText: "新的旁白权威。",
      expectedProjectRevision: failedProject.revision,
      expectedSourceSha256: fixture.source.sha256,
      confirmLockedMasterInvalidation: true,
    },
  });

  await expect(
    fixture.engine.inspect({ type: "project.episode_index" }),
  ).resolves.toMatchObject({
    sources: [
      {
        sourceId: fixture.source.id,
        status: "not_ready",
        problem: null,
      },
    ],
  });
});

test("a stale old-Master Episode cannot save subtitles even when revisions match", async () => {
  const fixture = await createLockedEpisodeCompilationFixture(
    new ProjectStore(),
  );
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_compile_before_stale_episode_save",
    input: {
      target: { kind: "episode_timelines", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_stale_episode_save",
  });
  const stale = await rewriteFirstEpisodeAsStaleLineage(fixture.packagePath);

  const reopened = trackEngine(createProductionEngine());
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_stale_episode_save_fixture",
    input: { packagePath: fixture.packagePath },
  });
  const review = await reopened.inspect({
    type: "episode.timeline_review",
    input: { episodeId: stale.episodeId },
  });
  expect(review).toMatchObject({
    narrationMasterSha256: stale.staleNarrationMasterSha256,
    episode: { status: "draft" },
  });
  const subtitle = review.subtitles[0]!;
  const projectBefore = await readFile(
    join(fixture.packagePath, "project.json"),
  );
  const dagBefore = await readFile(join(fixture.packagePath, "dag/state.json"));

  await expect(
    reopened.execute({
      type: "episode.subtitle.save",
      commandId: "command_reject_stale_old_master_subtitle_save",
      input: {
        episodeId: stale.episodeId,
        subtitleId: subtitle.id,
        displayText: "旧谱系字幕不得写入",
        startFrame: subtitle.startFrame,
        endFrame: subtitle.endFrame,
        expectedProjectRevision: review.projectRevision,
        expectedTimelineRevision: review.timelineRevision,
      },
    }),
  ).rejects.toMatchObject({ code: "episode_timeline.artifact_invalid" });
  await expect(
    readFile(join(fixture.packagePath, "project.json")),
  ).resolves.toEqual(projectBefore);
  await expect(
    readFile(join(fixture.packagePath, "dag/state.json")),
  ).resolves.toEqual(dagBefore);
});

test("repairing stale-lineage SRT updates its manifest without publishing current P70 authority", async () => {
  const fixture = await createLockedEpisodeCompilationFixture(
    new ProjectStore(),
  );
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_compile_before_stale_srt_repair",
    input: {
      target: { kind: "episode_timelines", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_stale_srt_repair",
  });
  const stale = await rewriteFirstEpisodeAsStaleLineage(fixture.packagePath);

  const reopened = trackEngine(createProductionEngine());
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_stale_srt_repair_fixture",
    input: { packagePath: fixture.packagePath },
  });
  const project = await reopened.inspect({ type: "project.snapshot" });
  const dagStateStore = new DagStateStore();
  await dagStateStore.reconcileEpisodeTimelineAuthority(
    fixture.packagePath,
    project.project.id,
    fixture.source.id,
    null,
  );
  const dagBeforeRepair = await readFile(
    join(fixture.packagePath, "dag/state.json"),
  );
  await rm(join(fixture.packagePath, stale.srtPath));

  await expect(
    reopened.inspect({
      type: "episode.timeline_review",
      input: { episodeId: stale.episodeId },
    }),
  ).resolves.toMatchObject({
    narrationMasterSha256: stale.staleNarrationMasterSha256,
    episode: { status: "draft" },
  });
  const repairedManifest = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as {
    episodes: Array<{ id: string; srtPath: string }>;
  };
  expect(
    repairedManifest.episodes.find(({ id }) => id === stale.episodeId)?.srtPath,
  ).not.toBe(stale.srtPath);
  await expect(
    readFile(join(fixture.packagePath, "dag/state.json")),
  ).resolves.toEqual(dagBeforeRepair);
});

test("a non-SRT Project authority failure creates no SRT recovery artifact", async () => {
  const fixture = await createLockedEpisodeCompilationFixture(
    new ProjectStore(),
  );
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_compile_before_foreign_project_authority_read",
    input: {
      target: { kind: "episode_timelines", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_foreign_project_authority_read",
  });
  const foreign = await rewriteFirstEpisodeAsForeignProjectAuthority(
    fixture.packagePath,
  );

  const reopened = trackEngine(createProductionEngine());
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_foreign_project_authority_fixture",
    input: { packagePath: fixture.packagePath },
  });
  const manifestBefore = await readFile(
    join(fixture.packagePath, "project.json"),
  );
  const dagBefore = await readFile(join(fixture.packagePath, "dag/state.json"));
  const episodeDirectory = join(
    fixture.packagePath,
    "episodes",
    foreign.episodeId,
  );
  const episodeFilesBefore = (await readdir(episodeDirectory)).sort();

  await expect(
    reopened.inspect({
      type: "episode.timeline_review",
      input: { episodeId: foreign.episodeId },
    }),
  ).rejects.toMatchObject({ code: "episode_timeline.artifact_invalid" });
  await expect(
    readFile(join(fixture.packagePath, "project.json")),
  ).resolves.toEqual(manifestBefore);
  await expect(
    readFile(join(fixture.packagePath, "dag/state.json")),
  ).resolves.toEqual(dagBefore);
  await expect(readdir(episodeDirectory)).resolves.toEqual(episodeFilesBefore);
});

test("a missing SRT is not repaired before Project authority is verified", async () => {
  const fixture = await createLockedEpisodeCompilationFixture(
    new ProjectStore(),
  );
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_compile_before_untrusted_srt_repair",
    input: {
      target: { kind: "episode_timelines", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });
  await fixture.engine.execute({
    type: "project.close",
    commandId: "command_close_before_untrusted_srt_repair",
  });
  const foreign = await rewriteFirstEpisodeAsForeignProjectAuthority(
    fixture.packagePath,
  );

  const reopened = trackEngine(createProductionEngine());
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_untrusted_srt_repair_fixture",
    input: { packagePath: fixture.packagePath },
  });
  await rm(join(fixture.packagePath, foreign.srtPath));
  const manifestBefore = await readFile(
    join(fixture.packagePath, "project.json"),
  );
  const dagBefore = await readFile(join(fixture.packagePath, "dag/state.json"));
  const episodeDirectory = join(
    fixture.packagePath,
    "episodes",
    foreign.episodeId,
  );
  const episodeFilesBefore = (await readdir(episodeDirectory)).sort();

  await expect(
    reopened.inspect({
      type: "episode.timeline_review",
      input: { episodeId: foreign.episodeId },
    }),
  ).rejects.toMatchObject({ code: "episode_timeline.artifact_invalid" });
  await expect(
    readFile(join(fixture.packagePath, "project.json")),
  ).resolves.toEqual(manifestBefore);
  await expect(
    readFile(join(fixture.packagePath, "dag/state.json")),
  ).resolves.toEqual(dagBefore);
  await expect(readdir(episodeDirectory)).resolves.toEqual(episodeFilesBefore);
});

test("concurrent missing-SRT reviews publish one recovery generation", async () => {
  let missingSrtPath: string | undefined;
  let waitingReaders = 0;
  let releaseReaders = (): void => undefined;
  const bothReadersArrived = new Promise<void>((resolve) => {
    releaseReaders = resolve;
  });
  const projectStore = new ProjectStore({
    beforeEpisodeStorageAccess: async ({ operation, relativePath }) => {
      if (
        operation !== "read" ||
        missingSrtPath === undefined ||
        relativePath !== missingSrtPath ||
        waitingReaders >= 2
      ) {
        return;
      }
      waitingReaders += 1;
      if (waitingReaders === 2) {
        releaseReaders();
      }
      await bothReadersArrived;
    },
  });
  const fixture = await createLockedEpisodeCompilationFixture(projectStore);
  await fixture.engine.execute({
    type: "production.run",
    commandId: "command_compile_before_concurrent_srt_repair",
    input: {
      target: { kind: "episode_timelines", sourceId: fixture.source.id },
      expectedSourceSha256: fixture.source.sha256,
    },
  });
  const initialManifest = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as {
    id: string;
    episodes: Array<{
      id: string;
      timelineSha256: string;
      srtPath: string;
      srtSha256: string;
    }>;
  };
  const initialReference = initialManifest.episodes[0]!;
  missingSrtPath = initialReference.srtPath;
  await rm(join(fixture.packagePath, missingSrtPath));

  const reviewResults = await Promise.allSettled([
    fixture.engine.inspect({
      type: "episode.timeline_review",
      input: { episodeId: initialReference.id },
    }),
    fixture.engine.inspect({
      type: "episode.timeline_review",
      input: { episodeId: initialReference.id },
    }),
  ]);

  expect(waitingReaders).toBe(2);
  expect(reviewResults.map(({ status }) => status)).toEqual([
    "fulfilled",
    "fulfilled",
  ]);
  const [firstResult, secondResult] = reviewResults;
  if (
    firstResult?.status !== "fulfilled" ||
    secondResult?.status !== "fulfilled"
  ) {
    throw new Error("Both concurrent SRT reviews must resolve.");
  }
  const firstReview = firstResult.value;
  const secondReview = secondResult.value;
  expect(secondReview).toEqual(firstReview);
  const repairedManifest = JSON.parse(
    await readFile(join(fixture.packagePath, "project.json"), "utf8"),
  ) as typeof initialManifest;
  const repairedReference = repairedManifest.episodes[0]!;
  const recoveryFiles = (
    await readdir(join(fixture.packagePath, "episodes", initialReference.id))
  )
    .filter((name) => name.includes(".recovery-"))
    .sort();
  expect(recoveryFiles).toEqual([repairedReference.srtPath.split("/").at(-1)!]);
  expect(repairedReference.srtPath).not.toBe(initialReference.srtPath);
  expect(repairedReference.srtSha256).toBe(initialReference.srtSha256);

  const dag = await new DagStateStore().inspect(
    fixture.packagePath,
    initialManifest.id,
  );
  expect(
    dag.nodes.find(
      (node) =>
        node.type === "timeline.compile_base" &&
        node.scope.episodeId === initialReference.id,
    ),
  ).toMatchObject({
    status: "succeeded",
    outputs: [
      { name: "base_timeline", sha256: repairedReference.timelineSha256 },
      { name: "srt", sha256: repairedReference.srtSha256 },
    ],
  });
});

async function rewriteFirstEpisodeAsStaleLineage(packagePath: string): Promise<{
  episodeId: string;
  srtPath: string;
  staleNarrationMasterSha256: string;
}> {
  const manifestPath = join(packagePath, "project.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    episodes: Array<{
      id: string;
      relativePath: string;
      episodeSha256: string;
      timelinePath: string;
      timelineSha256: string;
      srtPath: string;
    }>;
  };
  const reference = manifest.episodes[0]!;
  const episode = JSON.parse(
    await readFile(join(packagePath, reference.relativePath), "utf8"),
  ) as {
    narrationMasterSha256: string;
  };
  const timeline = JSON.parse(
    await readFile(join(packagePath, reference.timelinePath), "utf8"),
  ) as {
    narrationMaster: { sha256: string };
  };
  const staleNarrationMasterSha256 =
    episode.narrationMasterSha256 === "f".repeat(64)
      ? "e".repeat(64)
      : "f".repeat(64);
  episode.narrationMasterSha256 = staleNarrationMasterSha256;
  timeline.narrationMaster.sha256 = staleNarrationMasterSha256;

  const episodeSerialized = `${JSON.stringify(episode, null, 2)}\n`;
  const timelineSerialized = `${JSON.stringify(timeline, null, 2)}\n`;
  const episodeSha256 = createHash("sha256")
    .update(episodeSerialized)
    .digest("hex");
  const timelineSha256 = createHash("sha256")
    .update(timelineSerialized)
    .digest("hex");
  const episodePrefix = `episodes/${reference.id}`;
  const relativePath = `${episodePrefix}/episode.${episodeSha256}.json`;
  const timelinePath = `${episodePrefix}/timeline.${timelineSha256}.json`;
  await writeFile(join(packagePath, relativePath), episodeSerialized, "utf8");
  await writeFile(join(packagePath, timelinePath), timelineSerialized, "utf8");
  Object.assign(reference, {
    relativePath,
    episodeSha256,
    timelinePath,
    timelineSha256,
  });
  await writeFile(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  return {
    episodeId: reference.id,
    srtPath: reference.srtPath,
    staleNarrationMasterSha256,
  };
}

async function rewriteFirstEpisodeAsForeignProjectAuthority(
  packagePath: string,
): Promise<{ episodeId: string; srtPath: string }> {
  const manifestPath = join(packagePath, "project.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    episodes: Array<{
      id: string;
      relativePath: string;
      episodeSha256: string;
      timelinePath: string;
      timelineSha256: string;
      srtPath: string;
    }>;
  };
  const reference = manifest.episodes[0]!;
  const episode = JSON.parse(
    await readFile(join(packagePath, reference.relativePath), "utf8"),
  ) as { projectId: string };
  const timeline = JSON.parse(
    await readFile(join(packagePath, reference.timelinePath), "utf8"),
  ) as { projectId: string };
  episode.projectId = "project_foreign_authority";
  timeline.projectId = "project_foreign_authority";

  const episodeSerialized = `${JSON.stringify(episode, null, 2)}\n`;
  const timelineSerialized = `${JSON.stringify(timeline, null, 2)}\n`;
  const episodeSha256 = createHash("sha256")
    .update(episodeSerialized)
    .digest("hex");
  const timelineSha256 = createHash("sha256")
    .update(timelineSerialized)
    .digest("hex");
  const episodePrefix = `episodes/${reference.id}`;
  const relativePath = `${episodePrefix}/episode.${episodeSha256}.json`;
  const timelinePath = `${episodePrefix}/timeline.${timelineSha256}.json`;
  await writeFile(join(packagePath, relativePath), episodeSerialized, "utf8");
  await writeFile(join(packagePath, timelinePath), timelineSerialized, "utf8");
  Object.assign(reference, {
    relativePath,
    episodeSha256,
    timelinePath,
    timelineSha256,
  });
  await writeFile(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  return { episodeId: reference.id, srtPath: reference.srtPath };
}

async function createLockedEpisodeCompilationFixture(
  projectStore: ProjectStore,
): Promise<{
  packagePath: string;
  source: { id: string; sha256: string };
  engine: ReturnType<typeof createProductionEngine>;
}> {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-episode-lifecycle-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "分集生命周期.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  const spokenSentences = ["甲跨过长夜。", "乙完成新章。"];
  await writeFile(
    sourcePath,
    `【正文】：\n${spokenSentences.join("\n")}`,
    "utf8",
  );
  const adapter = new FakeAsyncNarrationAdapter([
    {
      taskId: "task_episode_lifecycle_fixture",
      fileId: "file_episode_lifecycle_fixture",
      processingQueries: 0,
      artifact: {
        audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
        mediaType: "audio/mpeg",
        durationMilliseconds: 650_000,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: [
          sentenceTiming(1, spokenSentences[0]!, 0, 310_000),
          sentenceTiming(2, spokenSentences[1]!, 310_000, 650_000),
        ],
      },
    },
  ]);
  const engine = trackEngine(
    createProductionEngine({
      projectStore,
      agentRunner: new EpisodeScriptAnalysisRunner(spokenSentences),
      narrationAdapter: adapter,
      narrationPollIntervalMs: 1,
    }),
  );
  await engine.execute({
    type: "project.create",
    commandId: "command_create_episode_lifecycle_fixture",
    input: {
      packagePath,
      title: "分集生命周期",
      primaryAspectRatio: "9:16",
    },
  });
  const created = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_episode_lifecycle_source",
    input: { sourcePath, expectedProjectRevision: created.revision },
  });
  const source = (await engine.inspect({ type: "project.sources" }))
    .sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_episode_lifecycle_source",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_episode_lifecycle_narration",
    input: {
      sourceId: source.id,
      expectedSourceSha256: source.sha256,
      voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" },
      preferredCharactersPerMinute: 320,
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
      confirmLockedMasterInvalidation: false,
    },
  });
  await vi.waitFor(async () => {
    await expect(
      engine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ status: "ready_to_lock" });
  });
  const draft = await engine.inspect({
    type: "source.narration",
    input: { sourceId: source.id },
  });
  await engine.execute({
    type: "narration.lock",
    commandId: "command_lock_episode_lifecycle_narration",
    input: {
      sourceId: source.id,
      expectedGenerationId: draft.generationId!,
    },
  });
  return { packagePath, source, engine };
}

class FailOnceEpisodeCompilationProjectStore extends ProjectStore {
  private shouldFail = true;

  constructor(
    private readonly failureCode = "episode_timeline.compile_failed",
  ) {
    super();
  }

  override async persistEpisodeTimelineCompilation(
    input: Parameters<ProjectStore["persistEpisodeTimelineCompilation"]>[0],
  ): ReturnType<ProjectStore["persistEpisodeTimelineCompilation"]> {
    if (this.shouldFail) {
      this.shouldFail = false;
      throw new ProductionProblem(
        this.failureCode,
        "Fixture compilation failure.",
        { retryable: true },
      );
    }
    return super.persistEpisodeTimelineCompilation(input);
  }
}

class CompileAndStateFailureProjectStore extends ProjectStore {
  private packagePath: string | undefined;

  bindPackagePath(packagePath: string): void {
    this.packagePath = packagePath;
  }

  override async persistEpisodeTimelineCompilation(
    _input: Parameters<ProjectStore["persistEpisodeTimelineCompilation"]>[0],
  ): ReturnType<ProjectStore["persistEpisodeTimelineCompilation"]> {
    if (this.packagePath === undefined) {
      throw new Error("The fixture package path was not bound.");
    }
    await rm(join(this.packagePath, "dag/state.json"));
    throw new ProductionProblem(
      "episode_timeline.boundary_invalid",
      "Fixture compilation failure.",
      { retryable: false },
    );
  }
}

class BlockingEpisodeAuthorityDagStateStore extends DagStateStore {
  private shouldFailNextReconciliation = false;
  private notifyReconciliation!: () => void;
  private releaseReconciliation!: () => void;
  private readonly reconciliationStarted = new Promise<void>((resolve) => {
    this.notifyReconciliation = resolve;
  });
  private readonly reconciliationGate = new Promise<void>((resolve) => {
    this.releaseReconciliation = resolve;
  });

  failNextEpisodeAuthorityReconciliation(): void {
    this.shouldFailNextReconciliation = true;
  }

  async waitUntilEpisodeAuthorityReconciliation(): Promise<void> {
    await this.reconciliationStarted;
  }

  releaseEpisodeAuthorityReconciliation(): void {
    this.releaseReconciliation();
  }

  override async reconcileEpisodeTimelineAuthority(
    ...input: Parameters<DagStateStore["reconcileEpisodeTimelineAuthority"]>
  ): ReturnType<DagStateStore["reconcileEpisodeTimelineAuthority"]> {
    if (!this.shouldFailNextReconciliation) {
      return super.reconcileEpisodeTimelineAuthority(...input);
    }
    this.shouldFailNextReconciliation = false;
    this.notifyReconciliation();
    await this.reconciliationGate;
    throw new Error("Fixture P50 reconciliation failure.");
  }
}

class BlockingEpisodeCompilationProjectStore extends ProjectStore {
  private notifySaving!: () => void;
  private continueSave!: () => void;
  private readonly saving = new Promise<void>((resolve) => {
    this.notifySaving = resolve;
  });
  private readonly saveGate = new Promise<void>((resolve) => {
    this.continueSave = resolve;
  });

  async waitUntilSaving(): Promise<void> {
    await this.saving;
  }

  releaseSave(): void {
    this.continueSave();
  }

  override async persistEpisodeTimelineCompilation(
    input: Parameters<ProjectStore["persistEpisodeTimelineCompilation"]>[0],
  ): ReturnType<ProjectStore["persistEpisodeTimelineCompilation"]> {
    this.notifySaving();
    await this.saveGate;
    return super.persistEpisodeTimelineCompilation(input);
  }
}

function sentenceTiming(
  id: number,
  text: string,
  startMilliseconds: number,
  endMilliseconds: number,
) {
  return {
    id: `sentence_${id}`,
    text,
    startMilliseconds,
    endMilliseconds,
  };
}

function sortJsonKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonKeys);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, child]) => [key, sortJsonKeys(child)]),
    );
  }
  return value;
}

class EpisodeScriptAnalysisRunner implements BatchAgentRunner {
  constructor(private readonly sentences: readonly string[]) {}

  async cancel(_runId: string): Promise<boolean> {
    return false;
  }

  async resolve(_request: BatchAgentResolveRequest) {
    return {
      kind: "codex" as const,
      installationId: "cli_installation_codex_episode_fixture",
      version: "1.0.0",
      model: "gpt-fixture",
      adapterVersion: "episode-fixture-v1",
      executionFingerprint: "e".repeat(64),
      executablePath: "/fixture/codex",
    };
  }

  async run(request: BatchAgentRunRequest) {
    const units = this.sentences.map((text, index) => {
      const startCharacter = request.sourceText.indexOf(text);
      return {
        id: `narration_unit_${index + 1}`,
        text,
        kind: "sentence" as const,
        sourceSpan: {
          startCharacter,
          endCharacter: startCharacter + text.length,
        },
      };
    });
    return {
      structuredOutput: {
        schemaVersion: 2 as const,
        sourceId: request.source.id,
        sourceSha256: request.source.sha256,
        agentRunId: request.runId,
        sections: request.structure.sections,
        narrationText: request.structure.narrationText,
        narrationUnits: units,
        storyBeats: units.map((unit, index) => ({
          id: `story_beat_${index + 1}`,
          summary: unit.text,
          kind:
            index === units.length - 1
              ? ("ending_hook" as const)
              : ("setup" as const),
          sourceSpan: unit.sourceSpan,
          importance: 0.8,
        })),
        boundaryCandidates: units.map((unit, index) => ({
          id: `boundary_${index + 1}`,
          afterNarrationUnitId: unit.id,
          storyCompleteness: 0.9,
          reason: "叙事节点已完整",
          endsWithHook: index === units.length - 1,
        })),
        protagonistCandidates: [],
      },
    };
  }
}

function trackEngine<T extends ReturnType<typeof createProductionEngine>>(
  engine: T,
): T {
  engines.push(engine);
  return engine;
}

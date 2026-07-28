import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  ProjectStore,
  type PreparedEpisodeTimelineInput,
} from "../../src/project-store/project-store";
import { DagStateStore } from "../../src/project-store/dag-state-store";
import { extractScriptStructure } from "../../src/shared/script-analysis-contract";
import type { NarrationGenerationCheckpoint } from "../../src/shared/narration-production-contract";
import type {
  CompiledEpisode,
  VerifiedNarrationAlignmentArtifact,
} from "../../src/shared/episode-timeline-contract";

const temporaryRoots: string[] = [];
const stores: ProjectStore[] = [];

afterEach(async () => {
  await Promise.allSettled(stores.splice(0).map((store) => store.close()));
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((rootPath) => rm(rootPath, { recursive: true, force: true })),
  );
});

test("opening finishes a manifest-first Narration Master lock after a crash", async () => {
  const fixture = await createLockedNarrationFixture();
  await fixture.store.close();
  await writeFile(fixture.dagPath, fixture.dagBeforeLock);

  const reopened = trackStore(new ProjectStore());
  await reopened.open(fixture.packagePath);

  await expect(
    reopened.inspectNarrationState(fixture.source.id),
  ).resolves.toMatchObject({
    synthesis: { status: "succeeded" },
    lock: {
      status: "succeeded",
      outputs: [
        {
          name: "narration_master",
          artifactId: `artifact_narration_master_${fixture.generationId}`,
          sha256: fixture.masterSha256,
        },
      ],
    },
    master: { id: fixture.master.id },
  });
  await expect(reopened.inspectSources()).resolves.toMatchObject({
    stageStates: { "stage.voice": "complete" },
  });
});

test("opening a legacy locked Project restores the P50 and P60 frontier", async () => {
  const fixture = await createLockedNarrationFixture();
  const projectId = fixture.store.inspect().manifest.id;
  await fixture.store.close();
  const legacy = JSON.parse(await readFile(fixture.dagPath, "utf8")) as {
    nodes: Array<{ type: string }>;
  };
  legacy.nodes = legacy.nodes.filter(
    ({ type }) => !["narration.align", "episodes.finalize"].includes(type),
  );
  await writeFile(fixture.dagPath, `${JSON.stringify(legacy, null, 2)}\n`);

  const reopened = trackStore(new ProjectStore());
  await reopened.open(fixture.packagePath);
  const state = await new DagStateStore().inspect(fixture.packagePath, projectId);

  expect(state.nodes.find(({ type }) => type === "narration.align")).toMatchObject({
    status: "ready",
  });
  expect(state.nodes.find(({ type }) => type === "episodes.finalize")).toMatchObject({
    status: "pending",
  });
});

test("ProjectStore rejects an Episode collection that is not one continuous complete Source partition", async () => {
  const fixture = await createLockedNarrationFixture({
    durationMilliseconds: 1_200_000,
    timingText: `${"山".repeat(1_200)}。`,
  });
  const prepared = await fixture.store.prepareEpisodeTimelineInput(
    fixture.source.id,
    fixture.source.sha256,
  );
  const expectedInput = {
    sourceId: fixture.source.id,
    expectedProjectRevision: prepared.projectRevision,
    expectedSourceSha256: fixture.source.sha256,
    expectedAnalysisSha256: prepared.analysis.sha256,
    expectedNarrationMasterSha256: prepared.narrationMaster.sha256,
    alignment: episodeAlignmentFixture(prepared),
  };
  const invalidCollections = [
    episodeCompilationFixture(
      prepared,
      [
        [0, 9_000],
        [9_000, 18_000],
        [18_000, 36_000],
      ],
      [1, 3, 4],
    ),
    episodeCompilationFixture(prepared, [
      [1, 9_001],
      [9_001, 18_001],
      [18_001, 36_000],
    ]),
    episodeCompilationFixture(prepared, [
      [0, 9_000],
      [9_001, 18_001],
      [18_001, 36_000],
    ]),
    episodeCompilationFixture(prepared, [
      [0, 9_001],
      [9_000, 18_000],
      [18_000, 36_000],
    ]),
    episodeCompilationFixture(prepared, [
      [0, 9_000],
      [9_000, 18_000],
    ]),
    episodeCompilationFixture(prepared, [
      [0, 9_000],
      [9_000, 18_000],
      [18_000, 36_000],
    ]).map((compiled, index) =>
      index === 1
        ? {
            ...compiled,
            episode: { ...compiled.episode, sourceId: "source_other" },
            timeline: { ...compiled.timeline, sourceId: "source_other" },
          }
        : compiled,
    ),
  ];

  for (const compiledEpisodes of invalidCollections) {
    await expect(
      fixture.store.persistEpisodeTimelineCompilation({
        ...expectedInput,
        compiledEpisodes,
      }),
    ).rejects.toMatchObject({ code: "episode_timeline.output_invalid" });
  }
  expect(fixture.store.inspect().manifest.episodes).toEqual([]);
});

test("opening stales a DAG-first lock when the manifest has no Narration Master", async () => {
  const fixture = await createLockedNarrationFixture();
  await fixture.store.close();
  await writeFile(
    join(fixture.packagePath, "project.json"),
    fixture.manifestBeforeLock,
  );

  const reopened = trackStore(new ProjectStore());
  await reopened.open(fixture.packagePath);

  await expect(
    reopened.inspectNarrationState(fixture.source.id),
  ).resolves.toMatchObject({
    synthesis: { status: "stale", outputs: [] },
    lock: { status: "stale", outputs: [] },
    master: null,
  });
  await expect(reopened.inspectSources()).resolves.toMatchObject({
    stageStates: { "stage.voice": "stale" },
  });
});

test("a confirmed settings change immediately invalidates the locked Narration Master authority", async () => {
  const fixture = await createLockedNarrationFixture({ withEpisode: true });
  const masterPath = fixture.master.audio.path;
  const expectedProjectRevision = fixture.store.inspect().revision;

  await fixture.store.invalidateLockedNarrationMaster({
    sourceId: fixture.source.id,
    expectedProjectRevision,
  });

  const source = fixture.store.inspect().manifest.sources.find(
    ({ id }) => id === fixture.source.id,
  )!;
  expect(source).not.toHaveProperty("narrationMasterPath");
  expect(source).not.toHaveProperty("narrationMasterSha256");
  expect(
    fixture.store.inspect().manifest.episodes.find(
      ({ sourceId }) => sourceId === fixture.source.id,
    ),
  ).toMatchObject({ status: "needs_attention" });
  await expect(
    fixture.store.inspectNarrationState(fixture.source.id),
  ).resolves.toMatchObject({
    synthesis: { status: "stale", outputs: [] },
    lock: { status: "stale", outputs: [] },
    checkpoint: null,
    master: null,
  });
  await expect(stat(join(fixture.packagePath, masterPath))).resolves.toMatchObject({
    isFile: expect.any(Function),
  });
});

test("a failed settings invalidation rolls the manifest back to the locked authority", async () => {
  const fixture = await createLockedNarrationFixture({ withEpisode: true });
  const manifestBefore = await readFile(
    join(fixture.packagePath, "project.json"),
  );
  const lockedSourceBefore = fixture.store.inspect().manifest.sources.find(
    ({ id }) => id === fixture.source.id,
  );
  await writeFile(fixture.dagPath, "{}\n", "utf8");

  await expect(
    fixture.store.invalidateLockedNarrationMaster({
      sourceId: fixture.source.id,
      expectedProjectRevision: fixture.store.inspect().revision,
    }),
  ).rejects.toMatchObject({ code: "narration.invalidation_failed" });

  await expect(
    readFile(join(fixture.packagePath, "project.json")),
  ).resolves.toEqual(manifestBefore);
  expect(
    fixture.store.inspect().manifest.sources.find(
      ({ id }) => id === fixture.source.id,
    ),
  ).toEqual(lockedSourceBefore);
});

test("opening rejects a Narration Master whose referenced audio is missing", async () => {
  const fixture = await createLockedNarrationFixture();
  await fixture.store.close();
  await unlink(join(fixture.packagePath, fixture.master.audio.path));

  const reopened = trackStore(new ProjectStore());
  await expect(reopened.open(fixture.packagePath)).rejects.toMatchObject({
    code: "narration.master_invalid",
  });
  expect(() => reopened.inspect()).toThrowError(
    expect.objectContaining({ code: "project.not_open" }),
  );
});

test("an over-limit narration audio file cannot be reviewed or locked after reopening", async () => {
  const fixture = await createLockedNarrationFixture();
  await fixture.store.close();
  await Promise.all([
    writeFile(fixture.dagPath, fixture.dagBeforeLock),
    writeFile(
      join(fixture.packagePath, "project.json"),
      fixture.manifestBeforeLock,
    ),
  ]);
  await truncate(
    join(fixture.packagePath, fixture.master.audio.path),
    64 * 1024 * 1024 + 1,
  );

  const reopened = trackStore(new ProjectStore());
  await reopened.open(fixture.packagePath);

  await expect(
    reopened.readNarrationDraftAudio(fixture.source.id, fixture.generationId),
  ).rejects.toMatchObject({ code: "narration.artifact_invalid" });
  await expect(
    reopened.lockNarration(fixture.source.id, fixture.generationId),
  ).rejects.toMatchObject({ code: "narration.artifact_invalid" });
  expect(
    reopened.inspect().manifest.sources.find(
      ({ id }) => id === fixture.source.id,
    ),
  ).not.toHaveProperty("narrationMasterPath");
});

test("locking preserves the pronunciation dictionary in the Narration Master", async () => {
  const pronunciationDictionary = [
    { term: "韩立", pronunciation: "han2 li4" },
    { term: "掌天瓶", pronunciation: "zhang3 tian1 ping2" },
  ];
  const fixture = await createLockedNarrationFixture({
    pronunciationDictionary,
  });

  expect(fixture.master.pronunciationDictionary).toEqual(
    pronunciationDictionary,
  );

  await fixture.store.close();
  const reopened = trackStore(new ProjectStore());
  await reopened.open(fixture.packagePath);
  await expect(
    reopened.inspectNarrationState(fixture.source.id),
  ).resolves.toMatchObject({
    master: { pronunciationDictionary },
  });
});

test("saving the Project pronunciation lexicon leaves the locked Narration Master unchanged", async () => {
  const fixture = await createLockedNarrationFixture({
    pronunciationDictionary: [
      { term: "韩立", pronunciation: "han2 li4" },
    ],
  });
  const lockedMasterId = fixture.master.id;
  const saved = await fixture.store.savePronunciationLexicon({
    expectedProjectRevision: fixture.store.inspect().revision,
    entries: [{ term: "韩立", pronunciation: "han2 li3" }],
  });

  expect(saved.entries).toEqual([
    { term: "韩立", pronunciation: "han2 li3" },
  ]);
  await expect(
    fixture.store.inspectNarrationState(fixture.source.id),
  ).resolves.toMatchObject({
    synthesis: { status: "succeeded" },
    lock: { status: "succeeded" },
    master: {
      id: lockedMasterId,
      pronunciationDictionary: [
        { term: "韩立", pronunciation: "han2 li4" },
      ],
    },
  });
});

test("locking rejects timestamps whose duration no longer matches the downloaded audio", async () => {
  const fixture = await createLockedNarrationFixture();
  await fixture.store.close();
  await writeFile(
    join(fixture.packagePath, "project.json"),
    fixture.manifestBeforeLock,
  );

  const timestampPath = join(
    fixture.packagePath,
    fixture.master.timestamps.path,
  );
  const timestamps = JSON.parse(await readFile(timestampPath, "utf8")) as {
    durationFrames: number;
  };
  timestamps.durationFrames -= 1;
  const serializedTimestamps = `${JSON.stringify(timestamps, null, 2)}\n`;
  const timestampSha256 = createHash("sha256")
    .update(serializedTimestamps)
    .digest("hex");
  await writeFile(timestampPath, serializedTimestamps);

  const dag = JSON.parse(fixture.dagBeforeLock.toString("utf8")) as {
    nodes: Array<{
      type: string;
      scope: { sourceId?: string };
      outputs: Array<{ name: string; sha256: string }>;
      checkpoint?: {
        draft?: { timestamps: { sha256: string } };
      };
    }>;
  };
  const synthesis = dag.nodes.find(
    (node) =>
      node.type === "narration.synthesize" &&
      node.scope.sourceId === fixture.source.id,
  )!;
  synthesis.checkpoint!.draft!.timestamps.sha256 = timestampSha256;
  synthesis.outputs.find(({ name }) => name === "provider_timestamps")!.sha256 =
    timestampSha256;
  await writeFile(fixture.dagPath, `${JSON.stringify(dag, null, 2)}\n`);

  const reopened = trackStore(new ProjectStore());
  await reopened.open(fixture.packagePath);

  await expect(
    reopened.lockNarration(fixture.source.id, fixture.generationId),
  ).rejects.toMatchObject({ code: "narration.artifact_invalid" });
  expect(
    reopened.inspect().manifest.sources.find(
      ({ id }) => id === fixture.source.id,
    ),
  ).not.toHaveProperty("narrationMasterPath");
});

test("an over-limit timestamp artifact is never persisted or marked succeeded", async () => {
  const fixture = await createLockedNarrationFixture();
  await fixture.store.close();
  await Promise.all([
    writeFile(fixture.dagPath, fixture.dagBeforeLock),
    writeFile(
      join(fixture.packagePath, "project.json"),
      fixture.manifestBeforeLock,
    ),
  ]);

  const reopened = trackStore(new ProjectStore());
  await reopened.open(fixture.packagePath);
  const previous = await reopened.inspectNarrationState(fixture.source.id);
  const previousCheckpoint = previous.checkpoint!;
  const {
    providerTaskId: _previousProviderTaskId,
    providerFileId: _previousProviderFileId,
    draft: _previousDraft,
    ...checkpointAuthority
  } = previousCheckpoint;
  const generationId = "narration_generation_oversized_timestamps";
  const submitting: NarrationGenerationCheckpoint = {
    ...checkpointAuthority,
    generationId,
    phase: "submitting",
  };
  const inputHashes = {
    source_sha256: submitting.sourceSha256,
    analysis_sha256: submitting.analysisSha256,
    narration_text_sha256: submitting.spokenTextSha256,
    narration_configuration_sha256: submitting.configurationSha256,
  };
  await reopened.beginNarrationGeneration(
    fixture.source.id,
    inputHashes,
    submitting,
    false,
  );
  const downloading: NarrationGenerationCheckpoint = {
    ...submitting,
    phase: "downloading",
    providerTaskId: "task_oversized_timestamps",
    providerFileId: "file_oversized_timestamps",
  };
  await reopened.updateNarrationCheckpoint(fixture.source.id, downloading);

  await expect(
    reopened.persistNarrationDraft(
      fixture.source.id,
      inputHashes,
      downloading,
      {
        audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
        mediaType: "audio/mpeg",
        durationMilliseconds: 300_000,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: Array.from({ length: 1_700 }, (_, index) => ({
          id: `sentence_oversized_timestamps_${index + 1}`,
          text: "x".repeat(20_000),
          startMilliseconds: index * 100,
          endMilliseconds: (index + 1) * 100,
        })),
      },
    ),
  ).rejects.toMatchObject({ code: "narration.save_failed" });

  await expect(
    readFile(
      join(
        fixture.packagePath,
        `sources/narration/${generationId}.timestamps.json`,
      ),
    ),
  ).rejects.toMatchObject({ code: "ENOENT" });
  await expect(
    reopened.inspectNarrationState(fixture.source.id),
  ).resolves.not.toMatchObject({ synthesis: { status: "succeeded" } });
});

test("an exact-limit timestamp reads back while an over-limit master never locks", async () => {
  const fixture = await createLockedNarrationFixture();
  await fixture.store.close();
  await Promise.all([
    writeFile(fixture.dagPath, fixture.dagBeforeLock),
    writeFile(
      join(fixture.packagePath, "project.json"),
      fixture.manifestBeforeLock,
    ),
  ]);

  const reopened = trackStore(new ProjectStore());
  await reopened.open(fixture.packagePath);
  const previous = await reopened.inspectNarrationState(fixture.source.id);
  const {
    providerTaskId: _previousProviderTaskId,
    providerFileId: _previousProviderFileId,
    draft: _previousDraft,
    ...checkpointAuthority
  } = previous.checkpoint!;
  const generationId = "narration_generation_exact_timestamp_limit";
  const submitting: NarrationGenerationCheckpoint = {
    ...checkpointAuthority,
    generationId,
    phase: "submitting",
  };
  const inputHashes = {
    source_sha256: submitting.sourceSha256,
    analysis_sha256: submitting.analysisSha256,
    narration_text_sha256: submitting.spokenTextSha256,
    narration_configuration_sha256: submitting.configurationSha256,
  };
  await reopened.beginNarrationGeneration(
    fixture.source.id,
    inputHashes,
    submitting,
    false,
  );
  const downloading: NarrationGenerationCheckpoint = {
    ...submitting,
    phase: "downloading",
    providerTaskId: "task_exact_timestamp_limit",
    providerFileId: "file_exact_timestamp_limit",
  };
  await reopened.updateNarrationCheckpoint(fixture.source.id, downloading);
  const maximumBytes = 32 * 1024 * 1024;
  const sentenceTimings = narrationTimingsForSerializedSize(
    fixture.source.id,
    generationId,
    maximumBytes,
  );

  await reopened.persistNarrationDraft(
    fixture.source.id,
    inputHashes,
    downloading,
    {
      audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
      mediaType: "audio/mpeg",
      durationMilliseconds: 300_000,
      sampleRateHz: 32_000,
      channels: 1,
      sentenceTimings,
    },
  );
  const timestampPath = join(
    fixture.packagePath,
    `sources/narration/${generationId}.timestamps.json`,
  );
  await expect(stat(timestampPath)).resolves.toMatchObject({ size: maximumBytes });
  await expect(
    reopened.inspectNarrationDraftReview(fixture.source.id, generationId),
  ).resolves.toMatchObject({ generationId, durationFrames: 9_000 });

  await expect(
    reopened.lockNarration(fixture.source.id, generationId),
  ).rejects.toMatchObject({ code: "narration.lock_failed" });
  await expect(
    reopened.inspectNarrationState(fixture.source.id),
  ).resolves.toMatchObject({
    synthesis: { status: "succeeded" },
    lock: { status: "waiting_for_user", outputs: [] },
    master: null,
  });
  expect(
    reopened.inspect().manifest.sources.find(
      ({ id }) => id === fixture.source.id,
    ),
  ).not.toHaveProperty("narrationMasterPath");
});

test("a downloaded narration draft remains reviewable after reopening", async () => {
  const fixture = await createLockedNarrationFixture();
  await fixture.store.close();
  await Promise.all([
    writeFile(fixture.dagPath, fixture.dagBeforeLock),
    writeFile(
      join(fixture.packagePath, "project.json"),
      fixture.manifestBeforeLock,
    ),
  ]);

  const reopened = trackStore(new ProjectStore());
  await reopened.open(fixture.packagePath);

  await expect(
    reopened.inspectNarrationDraftReview(
      fixture.source.id,
      fixture.generationId,
    ),
  ).resolves.toEqual({
    generationId: fixture.generationId,
    durationFrames: 9_000,
    mediaType: "audio/mpeg",
    timingSegments: [
      {
        id: "narration_timing_1",
        text: "山海仍在。",
        startFrame: 0,
        endFrame: 8_970,
      },
    ],
  });
  await expect(
    reopened.readNarrationDraftAudio(
      fixture.source.id,
      fixture.generationId,
    ),
  ).resolves.toEqual({
    mediaType: "audio/mpeg",
    audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
  });
});

test("opening invalidates an old downloaded draft when a newer analysis manifest won a crash", async () => {
  const fixture = await createLockedNarrationFixture();
  await fixture.store.close();
  await Promise.all([
    writeFile(fixture.dagPath, fixture.dagBeforeLock),
    writeFile(
      join(fixture.packagePath, "project.json"),
      fixture.manifestBeforeLock,
    ),
  ]);

  const activating = trackStore(new ProjectStore());
  await activating.open(fixture.packagePath);
  const currentAnalysis = (await activating.readSourceAnalysis(
    fixture.source.id,
  )) as Record<string, unknown>;
  const configuration =
    await activating.inspectScriptEditorExecutionProfile();
  const cacheKey = "e".repeat(64);
  await activating.markSourceAnalysisRunning(fixture.source.id, {
    source_sha256: fixture.source.sha256,
    agent_profile_sha256: "5".repeat(64),
    output_schema_sha256: "6".repeat(64),
    runtime_execution_fingerprint: "7".repeat(64),
    contract_version: "8".repeat(64),
  });
  const artifact = await activating.stageSourceAnalysis(
    fixture.source.id,
    fixture.source.sha256,
    cacheKey,
    {
      ...currentAnalysis,
      agentRunId: "agent_run_manifest_first_crash_fixture",
      warnings: ["新的有效分析已经成为 Manifest 权威。"],
    },
  );
  await activating.markSourceAnalysisFailed(fixture.source.id, {
    code: "script.analysis_failed",
    messageKey: "script.analysis.failed",
    retryable: true,
  });
  const failedAnalysisDag = await readFile(fixture.dagPath);
  await activating.activateSourceAnalysis(
    fixture.source.id,
    fixture.source.sha256,
    configuration.configurationKey,
    cacheKey,
    artifact,
    false,
  );

  await writeFile(fixture.dagPath, failedAnalysisDag);
  await expect(
    activating.lockNarration(fixture.source.id, fixture.generationId),
  ).rejects.toMatchObject({ code: "narration.lock_unavailable" });
  await activating.close();

  // Simulate a crash after project.json committed the new analysis reference,
  // but before the old DAG narration dependants were invalidated.
  await writeFile(fixture.dagPath, failedAnalysisDag);
  const reopened = trackStore(new ProjectStore());
  await reopened.open(fixture.packagePath);

  await expect(
    reopened.inspectNarrationState(fixture.source.id),
  ).resolves.toMatchObject({
    synthesis: { status: "stale", outputs: [] },
    lock: { status: "stale", outputs: [] },
    checkpoint: null,
    master: null,
  });
  await expect(
    reopened.lockNarration(fixture.source.id, fixture.generationId),
  ).rejects.toMatchObject({ code: "narration.lock_unavailable" });
});

test("draft review rejects a different generation and a changed audio checksum", async () => {
  const fixture = await createLockedNarrationFixture();
  await fixture.store.close();
  await Promise.all([
    writeFile(fixture.dagPath, fixture.dagBeforeLock),
    writeFile(
      join(fixture.packagePath, "project.json"),
      fixture.manifestBeforeLock,
    ),
  ]);

  const reopened = trackStore(new ProjectStore());
  await reopened.open(fixture.packagePath);
  await expect(
    reopened.readNarrationDraftAudio(
      fixture.source.id,
      "narration_generation_other_fixture",
    ),
  ).rejects.toMatchObject({ code: "narration.draft_unavailable" });

  await writeFile(
    join(fixture.packagePath, fixture.master.audio.path),
    Uint8Array.from([0x49, 0x44, 0x33, 0xff]),
  );
  await expect(
    reopened.readNarrationDraftAudio(
      fixture.source.id,
      fixture.generationId,
    ),
  ).rejects.toMatchObject({ code: "narration.artifact_invalid" });
});

test("narration timestamp content addressing hashes raw bytes before UTF-8 decoding", async () => {
  const fixture = await createLockedNarrationFixture({ timingText: "\uFFFD" });
  const timestampPath = join(
    fixture.packagePath,
    fixture.master.timestamps.path,
  );
  await replaceFirstUtf8ReplacementCharacterWithInvalidByte(timestampPath);

  await expect(
    fixture.store.inspectNarrationState(fixture.source.id),
  ).rejects.toMatchObject({ code: "narration.master_invalid" });
});

test("Narration Master content addressing hashes raw bytes before UTF-8 decoding", async () => {
  const fixture = await createLockedNarrationFixture({ voiceId: "\uFFFD" });
  const source = fixture.store.inspect().manifest.sources.find(
    ({ id }) => id === fixture.source.id,
  )!;
  await replaceFirstUtf8ReplacementCharacterWithInvalidByte(
    join(fixture.packagePath, source.narrationMasterPath!),
  );

  await expect(
    fixture.store.inspectNarrationState(fixture.source.id),
  ).rejects.toMatchObject({ code: "narration.master_invalid" });
});

test("opening rejects a symbolic link used as the narration storage directory", async () => {
  const fixture = await createLockedNarrationFixture();
  await fixture.store.close();
  const narrationPath = join(fixture.packagePath, "sources/narration");
  const movedNarrationPath = join(fixture.rootPath, "narration-outside");
  await rename(narrationPath, movedNarrationPath);
  await symlink(movedNarrationPath, narrationPath, "dir");

  const reopened = trackStore(new ProjectStore());
  await expect(reopened.open(fixture.packagePath)).rejects.toMatchObject({
    code: "agent.project_symlink_forbidden",
  });
});

test("locking rejects a narration directory replaced by a symbolic link", async () => {
  const fixture = await createLockedNarrationFixture();
  await fixture.store.close();
  await Promise.all([
    writeFile(fixture.dagPath, fixture.dagBeforeLock),
    writeFile(
      join(fixture.packagePath, "project.json"),
      fixture.manifestBeforeLock,
    ),
  ]);
  const reopened = trackStore(new ProjectStore());
  await reopened.open(fixture.packagePath);

  const narrationPath = join(fixture.packagePath, "sources/narration");
  const movedNarrationPath = join(fixture.rootPath, "narration-after-open");
  await rename(narrationPath, movedNarrationPath);
  await symlink(movedNarrationPath, narrationPath, "dir");

  await expect(
    reopened.lockNarration(fixture.source.id, fixture.generationId),
  ).rejects.toMatchObject({ code: "agent.project_symlink_forbidden" });
});

test("reanalysis requires locked-master confirmation before Agent cost", async () => {
  const fixture = await createLockedNarrationFixture();

  await expect(
    fixture.store.assertSourceAnalysisCanStart(
      fixture.source.id,
      fixture.source.sha256,
      false,
    ),
  ).rejects.toMatchObject({ code: "narration.confirmation_required" });
  await expect(
    fixture.store.assertSourceAnalysisCanStart(
      fixture.source.id,
      fixture.source.sha256,
      true,
    ),
  ).resolves.toBeUndefined();
  await expect(
    fixture.store.inspectNarrationState(fixture.source.id),
  ).resolves.toMatchObject({
    lock: { status: "succeeded" },
    master: { id: fixture.master.id },
  });
});

test("confirmed analysis activation invalidates the locked master only after the new artifact is valid", async () => {
  const fixture = await createLockedNarrationFixture({ withEpisode: true });
  const currentAnalysis = (await fixture.store.readSourceAnalysis(
    fixture.source.id,
  )) as Record<string, unknown>;
  const cacheKey = "c".repeat(64);
  const inputHashes = {
    source_sha256: fixture.source.sha256,
    agent_profile_sha256: "5".repeat(64),
    output_schema_sha256: "6".repeat(64),
    runtime_execution_fingerprint: "7".repeat(64),
    contract_version: "8".repeat(64),
  };
  await fixture.store.markSourceAnalysisRunning(
    fixture.source.id,
    inputHashes,
  );
  const artifact = await fixture.store.stageSourceAnalysis(
    fixture.source.id,
    fixture.source.sha256,
    cacheKey,
    {
      ...currentAnalysis,
      agentRunId: "agent_run_confirmed_reanalysis_fixture",
      warnings: ["重新分析后的有效结果。"],
    },
  );

  await expect(
    fixture.store.activateSourceAnalysis(
      fixture.source.id,
      fixture.source.sha256,
      "d".repeat(64),
      cacheKey,
      artifact,
      false,
    ),
  ).rejects.toMatchObject({ code: "narration.confirmation_required" });
  await expect(
    fixture.store.inspectNarrationState(fixture.source.id),
  ).resolves.toMatchObject({ master: { id: fixture.master.id } });

  await fixture.store.activateSourceAnalysis(
    fixture.source.id,
    fixture.source.sha256,
    "d".repeat(64),
    cacheKey,
    artifact,
    true,
  );
  await fixture.store.markSourceAnalysisSucceeded(
    fixture.source.id,
    inputHashes,
    artifact,
  );

  const source = fixture.store.inspect().manifest.sources.find(
    ({ id }) => id === fixture.source.id,
  )!;
  expect(source).not.toHaveProperty("narrationMasterPath");
  expect(source).not.toHaveProperty("narrationMasterSha256");
  expect(
    fixture.store.inspect().manifest.episodes.find(
      ({ sourceId }) => sourceId === fixture.source.id,
    ),
  ).toMatchObject({ status: "needs_attention" });
  await expect(
    fixture.store.inspectNarrationState(fixture.source.id),
  ).resolves.toMatchObject({
    synthesis: { status: "stale", outputs: [] },
    lock: { status: "stale", outputs: [] },
    master: null,
  });
});

interface LockedNarrationFixture {
  rootPath: string;
  packagePath: string;
  dagPath: string;
  dagBeforeLock: Buffer;
  manifestBeforeLock: Buffer;
  store: ProjectStore;
  source: Awaited<ReturnType<ProjectStore["importSourceScript"]>>;
  generationId: string;
  masterSha256: string;
  master: Awaited<ReturnType<ProjectStore["lockNarration"]>>;
}

async function createLockedNarrationFixture(
  options: {
    withEpisode?: boolean;
    timingText?: string;
    durationMilliseconds?: number;
    voiceId?: string;
    pronunciationDictionary?: Array<{
      term: string;
      pronunciation: string;
    }>;
  } = {},
): Promise<LockedNarrationFixture> {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-authority-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "旁白权威恢复.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  const sourceText = `【正文】：\n${"山".repeat(1_200)}。`;
  await writeFile(sourcePath, sourceText, "utf8");

  const store = trackStore(new ProjectStore());
  const project = await store.create({
    packagePath,
    title: "旁白权威恢复",
    primaryAspectRatio: "9:16",
  });
  const source = await store.importSourceScript({
    sourcePath,
    expectedProjectRevision: project.revision,
  });
  if (options.withEpisode === true) {
    await store.close();
    const manifestPath = join(packagePath, "project.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      episodes: Array<Record<string, unknown>>;
    };
    manifest.episodes.push({
      id: "episode_narration_authority_fixture",
      sourceId: source.id,
      relativePath:
        `episodes/episode_narration_authority_fixture/episode.${"1".repeat(64)}.json`,
      episodeSha256: "1".repeat(64),
      timelinePath:
        `episodes/episode_narration_authority_fixture/timeline.${"2".repeat(64)}.json`,
      timelineSha256: "2".repeat(64),
      srtPath:
        `episodes/episode_narration_authority_fixture/subtitles.${"3".repeat(64)}.srt`,
      srtSha256: "3".repeat(64),
      ordinal: 1,
      status: "ready",
      actualDurationFrames: 9_000,
      manualPaddingFrames: 0,
      sourceStartFrame: 0,
      sourceEndFrame: 9_000,
      timelineRevision: 1,
    });
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    await store.open(packagePath);
  }
  const structure = extractScriptStructure(sourceText);
  const narrationUnits = structure.sections.map((section, index) => ({
    id: `narration_unit_${index + 1}`,
    text: section.content,
    kind: "sentence" as const,
    sourceSpan: section.sourceSpan,
  }));
  const configuration = await store.inspectScriptEditorExecutionProfile();
  const cacheKey = "b".repeat(64);
  const analysis = {
    schemaVersion: 2 as const,
    sourceId: source.id,
    sourceSha256: source.sha256,
    agentRunId: "agent_run_narration_authority_fixture",
    sections: structure.sections,
    narrationText: structure.narrationText,
    narrationUnits,
    storyBeats: structure.sections.map((section, index) => ({
      id: `story_beat_${index + 1}`,
      summary: section.content.slice(0, 24),
      kind: "setup" as const,
      sourceSpan: section.sourceSpan,
      importance: 0.8,
    })),
    boundaryCandidates: [
      {
        id: "boundary_authority_fixture",
        afterNarrationUnitId: narrationUnits.at(-1)!.id,
        storyCompleteness: 0.8,
        reason: "样例结尾完整",
        endsWithHook: false,
      },
    ],
    protagonistCandidates: [],
  };
  const artifact = await store.persistSourceAnalysis(
    source.id,
    source.sha256,
    configuration.configurationKey,
    cacheKey,
    analysis,
  );
  await store.markSourceAnalysisSucceeded(
    source.id,
    {
      source_sha256: source.sha256,
      agent_profile_sha256: "1".repeat(64),
      output_schema_sha256: "2".repeat(64),
      runtime_execution_fingerprint: "3".repeat(64),
      contract_version: "4".repeat(64),
    },
    artifact,
  );

  const prepared = await store.prepareNarrationInput(source.id, source.sha256);
  const settings = {
    provider: "minimax" as const,
    model: prepared.model,
    voice: {
      id: options.voiceId ?? "Chinese (Mandarin)_Gentleman",
      gender: "male" as const,
    },
    preferredCharactersPerMinute: 320,
    charactersPerMinute: 300,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    audio: {
      format: "mp3" as const,
      mediaType: "audio/mpeg" as const,
      sampleRateHz: 32_000,
      bitrateBitsPerSecond: 128_000,
      channels: 1 as const,
    },
    ...(options.pronunciationDictionary === undefined
      ? {}
      : { pronunciationDictionary: options.pronunciationDictionary }),
  };
  const configurationSha256 = createHash("sha256")
    .update(JSON.stringify(settings))
    .digest("hex");
  const generationId = "narration_generation_authority_fixture";
  const submitting: NarrationGenerationCheckpoint = {
    schemaVersion: 1,
    generationId,
    phase: "submitting",
    sourceSha256: prepared.sourceSha256,
    analysisSha256: prepared.analysisSha256,
    spokenTextSha256: prepared.spokenTextSha256,
    configurationSha256,
    settings,
  };
  const inputHashes = {
    source_sha256: prepared.sourceSha256,
    analysis_sha256: prepared.analysisSha256,
    narration_text_sha256: prepared.spokenTextSha256,
    narration_configuration_sha256: configurationSha256,
  };
  await store.beginNarrationGeneration(
    source.id,
    inputHashes,
    submitting,
    false,
  );
  const downloading: NarrationGenerationCheckpoint = {
    ...submitting,
    phase: "downloading",
    providerTaskId: "task_authority_fixture",
    providerFileId: "file_authority_fixture",
  };
  await store.updateNarrationCheckpoint(source.id, downloading);
  const downloaded = await store.persistNarrationDraft(
    source.id,
    inputHashes,
    downloading,
    {
      audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
      mediaType: "audio/mpeg",
      durationMilliseconds: options.durationMilliseconds ?? 300_000,
      sampleRateHz: 32_000,
      channels: 1,
      sentenceTimings: [
        {
          id: "sentence_authority_fixture",
          text: options.timingText ?? "山海仍在。",
          startMilliseconds: 0,
          endMilliseconds: (options.durationMilliseconds ?? 300_000) - 1_000,
        },
      ],
    },
  );
  const dagPath = join(packagePath, "dag/state.json");
  const dagBeforeLock = await readFile(dagPath);
  const manifestBeforeLock = await readFile(join(packagePath, "project.json"));
  const master = await store.lockNarration(source.id, downloaded.generationId);
  const lockedSource = store.inspect().manifest.sources.find(
    (candidate) => candidate.id === source.id,
  )!;

  return {
    rootPath,
    packagePath,
    dagPath,
    dagBeforeLock,
    manifestBeforeLock,
    store,
    source,
    generationId,
    masterSha256: lockedSource.narrationMasterSha256!,
    master,
  };
}

function episodeAlignmentFixture(
  prepared: PreparedEpisodeTimelineInput,
): VerifiedNarrationAlignmentArtifact {
  const firstUnit = prepared.analysis.narrationUnits[0]!;
  const lastUnit = prepared.analysis.narrationUnits.at(-1)!;
  return {
    schemaVersion: 1,
    kind: "verified_narration_alignment_v1",
    sourceId: prepared.analysis.sourceId,
    bindings: {
      analysisSha256: prepared.analysis.sha256,
      spokenTextSha256: prepared.narrationMaster.spokenTextSha256,
      narrationMasterSha256: prepared.narrationMaster.sha256,
    },
    segments: [
      {
        timingSegmentId: prepared.narrationMaster.timingSegments[0]!.id,
        narrationUnitIds: prepared.analysis.narrationUnits.map(({ id }) => id),
        spokenTextSpan: {
          startCharacter: 0,
          endCharacter: prepared.spokenText.length,
        },
        sourceSpan: {
          startCharacter: firstUnit.sourceSpan.startCharacter,
          endCharacter: lastUnit.sourceSpan.endCharacter,
        },
      },
    ],
  };
}

function episodeCompilationFixture(
  prepared: PreparedEpisodeTimelineInput,
  ranges: readonly (readonly [number, number])[],
  ordinals: readonly number[] = ranges.map((_, index) => index + 1),
): CompiledEpisode[] {
  return ranges.map(([sourceStartFrame, sourceEndFrame], index) => {
    const ordinal = ordinals[index]!;
    const id = `episode_collection_${index + 1}`;
    const durationFrames = sourceEndFrame - sourceStartFrame;
    const isTerminal =
      sourceEndFrame === prepared.narrationMaster.durationFrames;
    return {
      episode: {
        schemaVersion: 1,
        id,
        projectId: prepared.projectId,
        sourceId: prepared.analysis.sourceId,
        ordinal,
        status: "draft",
        narrationMasterId: prepared.narrationMaster.id,
        narrationMasterSha256: prepared.narrationMaster.sha256,
        narrationMasterDurationFrames:
          prepared.narrationMaster.durationFrames,
        spokenTextSha256: prepared.narrationMaster.spokenTextSha256,
        sourceStartFrame,
        sourceEndFrame,
        actualDurationFrames: durationFrames,
        manualPaddingFrames: 0,
        endBoundaryCandidateId: isTerminal
          ? null
          : prepared.analysis.boundaryCandidates[0]!.id,
      },
      timeline: {
        schemaVersion: 2,
        projectId: prepared.projectId,
        episodeId: id,
        revision: 1,
        fps: 30,
        primaryAspectRatio: prepared.primaryAspectRatio,
        durationFrames,
        manualPaddingFrames: 0,
        sourceId: prepared.analysis.sourceId,
        sourceStartFrame,
        sourceEndFrame,
        narrationMaster: {
          id: prepared.narrationMaster.id,
          sha256: prepared.narrationMaster.sha256,
          spokenTextSha256: prepared.narrationMaster.spokenTextSha256,
          durationFrames: prepared.narrationMaster.durationFrames,
          audio: { ...prepared.narrationMaster.audio },
        },
        narrationSegments: [],
        subtitleEvents: [],
        bgmClips: [],
        shots: [],
        markers: [],
      },
      srt: "",
    };
  });
}

function trackStore(store: ProjectStore): ProjectStore {
  stores.push(store);
  return store;
}

async function replaceFirstUtf8ReplacementCharacterWithInvalidByte(
  path: string,
): Promise<void> {
  const validBytes = await readFile(path);
  const replacementBytes = Buffer.from("\uFFFD", "utf8");
  const replacementOffset = validBytes.indexOf(replacementBytes);
  expect(replacementOffset).toBeGreaterThanOrEqual(0);
  await writeFile(
    path,
    Buffer.concat([
      validBytes.subarray(0, replacementOffset),
      Buffer.from([0xff]),
      validBytes.subarray(replacementOffset + replacementBytes.byteLength),
    ]),
  );
}

function narrationTimingsForSerializedSize(
  sourceId: string,
  generationId: string,
  targetBytes: number,
) {
  const timingCount = 1_700;
  const texts = Array.from({ length: timingCount }, () => "x");
  const serialize = () =>
    `${JSON.stringify(
      {
        schemaVersion: 1,
        sourceId,
        generationId,
        fps: 30,
        durationFrames: 9_000,
        segments: texts.map((text, index) => ({
          id: `narration_timing_${index + 1}`,
          text,
          startFrame: index * 3,
          endFrame: (index + 1) * 3,
        })),
      },
      null,
      2,
    )}\n`;
  let remainingBytes = targetBytes - Buffer.byteLength(serialize(), "utf8");
  for (let index = 0; index < texts.length && remainingBytes > 0; index += 1) {
    const addedBytes = Math.min(19_999, remainingBytes);
    texts[index] += "x".repeat(addedBytes);
    remainingBytes -= addedBytes;
  }
  if (remainingBytes !== 0 || Buffer.byteLength(serialize(), "utf8") !== targetBytes) {
    throw new Error("Could not construct the exact timestamp size boundary.");
  }
  return texts.map((text, index) => ({
    id: `sentence_exact_timestamp_limit_${index + 1}`,
    text,
    startMilliseconds: index * 100,
    endMilliseconds: (index + 1) * 100,
  }));
}

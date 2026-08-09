import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import type {
  BatchAgentResolveRequest,
  BatchAgentRunRequest,
  BatchAgentRunner,
} from "../../src/agents/batch-agent-runner";
import { createProductionEngine } from "../../src/engine/create-production-engine";
import { CalibratedNarrationAdapter } from "../../src/narration/calibrated-narration-adapter";
import { FakeAsyncNarrationAdapter } from "../../src/narration/fake-narration-adapter";
import { NarrationAdapterProblem } from "../../src/narration/narration-adapter";
import type {
  NarrationAdapter,
  NarrationDownloadedArtifact,
  NarrationSynthesisRequest,
} from "../../src/narration/narration-adapter";
import { ProjectStore } from "../../src/project-store/project-store";
import type { NarrationGenerationCheckpoint } from "../../src/shared/narration-production-contract";

const temporaryRoots: string[] = [];
const engines: Array<ReturnType<typeof createProductionEngine>> = [];

afterEach(async () => {
  await Promise.allSettled(
    engines.splice(0).map((engine) =>
      engine.execute({
        type: "project.close",
        commandId: "command_close_narration_test_project",
      }),
    ),
  );
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

test("the Production Engine exposes a provider-neutral narration voice catalog", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-voice-catalog-"));
  temporaryRoots.push(rootPath);
  const adapter = Object.assign(new FakeAsyncNarrationAdapter([]), {
    listVoices: vi.fn().mockResolvedValue([
      {
        id: "Chinese (Mandarin)_Gentleman",
        name: "Gentleman",
        gender: "male" as const,
        origin: "system" as const,
        providerInternalLabel: "must-not-reach-renderer",
      },
      {
        id: "my_clone_001",
        name: "my_clone_001",
        gender: null,
        origin: "cloned" as const,
      },
      {
        id: "Robot_Armor",
        name: "Robot Armor",
        gender: null,
        origin: "system" as const,
      },
    ]),
  });
  const engine = createTrackedProductionEngine({
    narrationAdapter: new CalibratedNarrationAdapter(() => adapter),
  });
  await engine.execute({
    type: "project.create",
    commandId: "command_create_voice_catalog_project",
    input: {
      packagePath: join(rootPath, "音色目录.staticcomic"),
      title: "音色目录",
      primaryAspectRatio: "9:16",
    },
  });

  await expect(
    engine.inspect({ type: "project.narration_voice_catalog" }),
  ).resolves.toEqual({
    voices: [
      {
        id: "Chinese (Mandarin)_Gentleman",
        name: "Gentleman",
        gender: "male",
        origin: "system",
      },
      {
        id: "my_clone_001",
        name: "my_clone_001",
        gender: null,
        origin: "cloned",
      },
      {
        id: "Robot_Armor",
        name: "Robot Armor",
        gender: null,
        origin: "system",
      },
    ],
  });

  await engine.execute({
    type: "project.narration_voice_gender.assign",
    commandId: "command_assign_clone_gender",
    input: { voiceId: "my_clone_001", gender: "female" },
  });
  await expect(
    engine.inspect({ type: "project.narration_voice_catalog" }),
  ).resolves.toMatchObject({
    voices: [
      { id: "Chinese (Mandarin)_Gentleman", gender: "male" },
      { id: "my_clone_001", gender: "female", origin: "cloned" },
      { id: "Robot_Armor", gender: null, origin: "system" },
    ],
  });
  await engine.execute({
    type: "project.narration_voice_gender.assign",
    commandId: "command_assign_unclassified_system_gender",
    input: { voiceId: "Robot_Armor", gender: "male" },
  });
  await expect(
    engine.inspect({ type: "project.narration_voice_catalog" }),
  ).resolves.toMatchObject({
    voices: [
      { id: "Chinese (Mandarin)_Gentleman", gender: "male" },
      { id: "my_clone_001", gender: "female", origin: "cloned" },
      { id: "Robot_Armor", gender: "male", origin: "system" },
    ],
  });
  expect(adapter.listVoices).toHaveBeenCalledTimes(5);
});

test("a voice preview is synthesized once and then reused from the Project asset cache", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-voice-preview-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "音色试听.staticcomic");
  const audioBytes = Uint8Array.from([0x49, 0x44, 0x33, 0x04, 1, 2, 3]);
  const adapter = Object.assign(
    new FakeAsyncNarrationAdapter([
      {
        taskId: "task_voice_preview_fixture",
        fileId: "file_voice_preview_fixture",
        processingQueries: 0,
        artifact: {
          audioBytes,
          mediaType: "audio/mpeg",
          durationMilliseconds: 2_400,
          sampleRateHz: 32_000,
          channels: 1,
          sentenceTimings: [
            {
              id: "sentence_voice_preview",
              text: "风起山门。",
              startMilliseconds: 0,
              endMilliseconds: 2_300,
            },
          ],
        },
      },
    ]),
    {
      listVoices: vi.fn().mockResolvedValue([
        {
          id: "Chinese (Mandarin)_Gentleman",
          name: "Gentleman",
          gender: "male" as const,
          origin: "system" as const,
        },
      ]),
    },
  );
  const preview = vi.spyOn(adapter, "preview");
  const engine = createTrackedProductionEngine({ narrationAdapter: adapter });
  await engine.execute({
    type: "project.create",
    commandId: "command_create_voice_preview_project",
    input: {
      packagePath,
      title: "音色试听",
      primaryAspectRatio: "9:16",
    },
  });
  const command = {
    type: "project.narration_voice_preview.generate" as const,
    input: { voiceId: "Chinese (Mandarin)_Gentleman" },
  };

  await engine.execute({
    ...command,
    commandId: "command_generate_voice_preview_first",
  });
  await engine.execute({
    ...command,
    commandId: "command_generate_voice_preview_cached",
  });
  const reference = await engine.inspect({
    type: "project.narration_voice_preview",
    input: command.input,
  });

  expect(preview).toHaveBeenCalledTimes(1);
  expect(adapter.listVoices).toHaveBeenCalledTimes(1);
  expect(reference).toMatchObject({
    voiceId: command.input.voiceId,
    relativePath: expect.stringMatching(
      /^sources\/narration\/voice-preview\.[a-f0-9]{64}\.mp3$/u,
    ),
    sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    mediaType: "audio/mpeg",
    byteLength: audioBytes.byteLength,
    durationMilliseconds: 2_400,
  });
  await expect(
    readFile(join(packagePath, reference.relativePath)),
  ).resolves.toEqual(Buffer.from(audioBytes));
});

test("a complete narration draft can be pitch-preservingly retimed before it is locked", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-narration-retime-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "整体语速.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  const sourceAudio = Uint8Array.from([0x49, 0x44, 0x33, 0x04]);
  const retimedAudio = Uint8Array.from([0x49, 0x44, 0x33, 0x05]);
  const narrationAdapter = new FakeAsyncNarrationAdapter([
    {
      taskId: "task_narration_retime",
      fileId: "file_narration_retime",
      processingQueries: 0,
      artifact: {
        audioBytes: sourceAudio,
        mediaType: "audio/mpeg",
        durationMilliseconds: 300_000,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: [
          {
            id: "sentence_retime",
            text: "山河初醒。",
            startMilliseconds: 0,
            endMilliseconds: 299_000,
          },
        ],
      },
    },
  ]);
  const retime = vi
    .fn()
    .mockResolvedValueOnce({
      audioBytes: retimedAudio,
      mediaType: "audio/mpeg",
      durationMilliseconds: 290_000,
      sampleRateHz: 32_000,
      channels: 1,
    })
    .mockResolvedValue({
      audioBytes: retimedAudio,
      mediaType: "audio/mpeg",
      durationMilliseconds: 250_000,
      sampleRateHz: 32_000,
      channels: 1,
    });
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter,
    narrationPollIntervalMs: 1,
    narrationRetimeAdapter: { retime },
  } as Parameters<typeof createTrackedProductionEngine>[0]);
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_retime",
    input: {
      sourceId: source.id,
      expectedSourceSha256: source.sha256,
      voice: { id: "audiobook_male_1", gender: "male" },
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
  const before = await engine.inspect({
    type: "source.narration",
    input: { sourceId: source.id },
  });

  await expect(
    engine.execute({
      type: "narration.draft.retime",
      commandId: "command_reject_wrong_retime_duration",
      input: {
        sourceId: source.id,
        expectedGenerationId: before.generationId!,
        speedRatio: 1.2,
      },
    }),
  ).rejects.toMatchObject({ code: "narration.retime_invalid" });
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ generationId: before.generationId });

  await engine.execute({
    type: "narration.draft.retime",
    commandId: "command_retime_complete_narration",
    input: {
      sourceId: source.id,
      expectedGenerationId: before.generationId!,
      speedRatio: 1.2,
    },
  });
  const after = await engine.inspect({
    type: "source.narration",
    input: { sourceId: source.id },
  });

  expect(after).toMatchObject({
    status: "ready_to_lock",
    generationId: expect.stringMatching(/^narration_generation_/u),
    draftReview: {
      durationFrames: 7_500,
      speedRatio: 1.2,
      timingSegments: [
        {
          id: "narration_timing_1",
          text: "山河初醒。",
          startFrame: 0,
          endFrame: 7_475,
        },
      ],
    },
  });
  expect(after.generationId).not.toBe(before.generationId);
  expect(retime).toHaveBeenCalledWith(
    expect.objectContaining({
      audioBytes: sourceAudio,
      mediaType: "audio/mpeg",
      speedRatio: 1.2,
    }),
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  await expect(
    readFile(
      join(
        packagePath,
        `sources/narration/${before.generationId!}.audio.mp3`,
      ),
    ),
  ).resolves.toEqual(Buffer.from(sourceAudio));

  await engine.execute({
    type: "narration.lock",
    commandId: "command_lock_retimed_narration",
    input: {
      sourceId: source.id,
      expectedGenerationId: after.generationId!,
    },
  });
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "locked",
    master: { durationFrames: 7_500, speedRatio: 1.2 },
  });
});

test("a downloaded narration draft becomes the locked temporal authority only after explicit approval", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-narration-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "旁白主文件.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(
    sourcePath,
    `【改写后小说内容】：\n${"山".repeat(1_200)}。`,
    "utf8",
  );
  const narrationAdapter = new FakeAsyncNarrationAdapter([
    {
      taskId: "task_narration_fixture",
      fileId: "file_narration_fixture",
      processingQueries: 1,
      artifact: {
        audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
        mediaType: "audio/mpeg",
        durationMilliseconds: 290_000,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: [
          {
            id: "sentence_1",
            text: "山海初开。",
            startMilliseconds: 0,
            endMilliseconds: 289_000,
          },
        ],
      },
    },
  ]);
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter,
    narrationPollIntervalMs: 1,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  const projectBeforeLexicon = await engine.inspect({
    type: "project.snapshot",
  });
  const pronunciationDictionary = [
    { term: "山海", pronunciation: "shan1 hai3" },
  ];
  await engine.execute({
    type: "project.pronunciation_lexicon.save",
    commandId: "command_save_test_pronunciation_lexicon",
    input: {
      expectedProjectRevision: projectBeforeLexicon.revision,
      entries: pronunciationDictionary,
    },
  });

  await engine.execute({
    type: "narration.preview",
    commandId: "command_preview_narration",
    input: {
      sourceId: source.id,
      expectedSourceSha256: source.sha256,
      voice: { id: "audiobook_male_1", gender: "male" },
      preferredCharactersPerMinute: 320,
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
    },
  });
  await vi.waitFor(async () => {
    await expect(
      engine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ preview: { status: "ready" } });
  });
  await expect(
    engine.inspect({
      type: "source.narration.preview_audio",
      input: { sourceId: source.id },
    }),
  ).resolves.toEqual({
    mediaType: "audio/mpeg",
    audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
  });

  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_narration",
    input: {
      sourceId: source.id,
      expectedSourceSha256: source.sha256,
      voice: { id: "audiobook_male_1", gender: "male" },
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
    ).resolves.toMatchObject({
      status: "ready_to_lock",
      pronunciationDictionary,
      draftReview: {
        generationId: expect.stringMatching(/^narration_generation_/u),
        durationFrames: 8_700,
        mediaType: "audio/mpeg",
        timingSegments: [
          {
            id: "narration_timing_1",
            text: "山海初开。",
            startFrame: 0,
            endFrame: 8_670,
          },
        ],
      },
      usedFallback: true,
      settings: { charactersPerMinute: 300 },
      manualPaddingGap: {
        durationFrames: 300,
        durationSeconds: 10,
        blocksProduction: false,
      },
    });
  });
  expect(narrationAdapter.submittedRequests()).toMatchObject([
    {
      charactersPerMinute: 300,
      voiceId: "audiobook_male_1",
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
    },
  ]);
  const draft = await engine.inspect({
    type: "source.narration",
    input: { sourceId: source.id },
  });
  expect(draft.generationId).toMatch(/^narration_generation_/u);
  expect(draft.master).toBeNull();
  await expect(
    engine.inspect({
      type: "source.narration.draft_audio",
      input: {
        sourceId: source.id,
        generationId: draft.generationId!,
      },
    }),
  ).resolves.toEqual({
    mediaType: "audio/mpeg",
    relativePath: `sources/narration/${draft.generationId!}.audio.mp3`,
    sha256: createHash("sha256")
      .update(Uint8Array.from([0x49, 0x44, 0x33, 0x04]))
      .digest("hex"),
  });
  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    stageStates: { "stage.voice": "waiting" },
  });

  await engine.execute({
    type: "narration.lock",
    commandId: "command_lock_narration",
    input: {
      sourceId: source.id,
      expectedGenerationId: draft.generationId!,
    },
  });
  const locked = await engine.inspect({
    type: "source.narration",
    input: { sourceId: source.id },
  });
  expect(locked).toMatchObject({
    status: "locked",
    manualPaddingGap: {
      durationFrames: 300,
      durationSeconds: 10,
      blocksProduction: false,
    },
    master: {
      sourceId: source.id,
      durationFrames: 8_700,
      fps: 30,
      voice: { id: "audiobook_male_1", gender: "male" },
      charactersPerMinute: 300,
      audio: {
        sha256: createHash("sha256")
          .update(Uint8Array.from([0x49, 0x44, 0x33, 0x04]))
          .digest("hex"),
      },
    },
  });
  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    stageStates: { "stage.voice": "complete" },
  });
  const manifest = JSON.parse(
    await readFile(join(packagePath, "project.json"), "utf8"),
  ) as {
    sources: Array<{
      narrationMasterPath?: string;
      narrationMasterSha256?: string;
    }>;
  };
  const masterReference = manifest.sources[0]!;
  expect(masterReference.narrationMasterPath).toContain(
    masterReference.narrationMasterSha256,
  );
  const serializedMaster = await readFile(
    join(packagePath, masterReference.narrationMasterPath!),
    "utf8",
  );
  expect(createHash("sha256").update(serializedMaster).digest("hex")).toBe(
    masterReference.narrationMasterSha256,
  );

  await engine.execute({
    type: "narration.preview",
    commandId: "command_preview_locked_narration_before_rejected_generation",
    input: {
      sourceId: source.id,
      expectedSourceSha256: source.sha256,
      voice: { id: "audiobook_male_1", gender: "male" },
      preferredCharactersPerMinute: 320,
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
    },
  });
  await vi.waitFor(async () => {
    await expect(
      engine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ preview: { status: "ready" } });
  });
  await expect(
    engine.execute({
      type: "narration.generate",
      commandId: "command_reject_locked_generation_without_confirmation",
      input: {
        sourceId: source.id,
        expectedSourceSha256: source.sha256,
        voice: {
          id: "Chinese (Mandarin)_Mature_Woman",
          gender: "female",
        },
        preferredCharactersPerMinute: 320,
        pausesSeconds: {
          intraSentence: 0.1,
          interSentence: 0.1,
          paragraph: 0.1,
        },
        confirmLockedMasterInvalidation: false,
      },
    }),
  ).rejects.toMatchObject({ code: "narration.confirmation_required" });
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ preview: { status: "ready" } });
  await expect(
    engine.inspect({
      type: "source.narration.preview_audio",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ mediaType: "audio/mpeg" });

  const lockedProject = await engine.inspect({ type: "project.snapshot" });
  const editedNarration = `${"海".repeat(1_200)}。`;
  await expect(
    engine.execute({
      type: "source.narration.save",
      commandId: "command_edit_locked_narration_without_confirmation",
      input: {
        sourceId: source.id,
        narrationText: editedNarration,
        expectedProjectRevision: lockedProject.revision,
        expectedSourceSha256: source.sha256,
      },
    }),
  ).rejects.toMatchObject({ code: "narration.confirmation_required" });

  await engine.execute({
    type: "source.narration.save",
    commandId: "command_edit_locked_narration_with_confirmation",
    input: {
      sourceId: source.id,
      narrationText: editedNarration,
      expectedProjectRevision: lockedProject.revision,
      expectedSourceSha256: source.sha256,
      confirmLockedMasterInvalidation: true,
    },
  });
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ status: "stale", master: null });
});

test("a pronunciation dictionary reaches preview and generation and participates in the deterministic configuration hash", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-pronunciation-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "发音词典.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"韩立".repeat(600)}。`, "utf8");
  const adapter = new DictionaryRecordingNarrationAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
    narrationPollIntervalMs: 10,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  const commonInput = {
    sourceId: source.id,
    expectedSourceSha256: source.sha256,
    voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" as const },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
  };
  const firstDictionary = [
    { pronunciation: "han2 li4", term: "韩立" },
    { pronunciation: "zhang3 tian1 ping2", term: "掌天瓶" },
  ];
  const secondDictionary = [
    { term: "韩立", pronunciation: "han2 li4" },
    { term: "掌天瓶", pronunciation: "zhang3 tian1 ping2" },
  ];

  await engine.execute({
    type: "narration.preview",
    commandId: "command_preview_with_pronunciation_dictionary",
    input: { ...commonInput, pronunciationDictionary: firstDictionary },
  });
  await vi.waitFor(() => expect(adapter.previewRequests).toHaveLength(1));
  await vi.waitFor(async () => {
    await expect(
      engine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({
      preview: {
        status: "ready",
        settings: {
          preferredCharactersPerMinute: 320,
          pronunciationDictionary: secondDictionary,
        },
      },
    });
  });

  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_with_first_dictionary_shape",
    input: {
      ...commonInput,
      pronunciationDictionary: firstDictionary,
      confirmLockedMasterInvalidation: false,
    },
  });
  await vi.waitFor(() => expect(adapter.submittedRequests).toHaveLength(1));
  const firstHash = await readNarrationConfigurationSha256(
    packagePath,
    source.id,
  );
  await engine.execute({
    type: "narration.cancel",
    commandId: "command_cancel_first_dictionary_generation",
    input: { sourceId: source.id },
  });

  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_with_second_dictionary_shape",
    input: {
      ...commonInput,
      pronunciationDictionary: secondDictionary,
      confirmLockedMasterInvalidation: false,
    },
  });
  await vi.waitFor(() => expect(adapter.submittedRequests).toHaveLength(2));
  const secondHash = await readNarrationConfigurationSha256(
    packagePath,
    source.id,
  );
  await engine.execute({
    type: "narration.cancel",
    commandId: "command_cancel_second_dictionary_generation",
    input: { sourceId: source.id },
  });

  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_without_pronunciation_dictionary",
    input: {
      ...commonInput,
      confirmLockedMasterInvalidation: false,
    },
  });
  await vi.waitFor(() => expect(adapter.submittedRequests).toHaveLength(3));
  const hashWithoutDictionary = await readNarrationConfigurationSha256(
    packagePath,
    source.id,
  );

  expect(adapter.previewRequests[0]).toMatchObject({
    pronunciationDictionary: secondDictionary,
  });
  expect(adapter.submittedRequests.slice(0, 2)).toMatchObject([
    { pronunciationDictionary: secondDictionary },
    { pronunciationDictionary: secondDictionary },
  ]);
  expect(adapter.submittedRequests[2]).not.toHaveProperty(
    "pronunciationDictionary",
  );
  expect(firstHash).toBe(secondHash);
  expect(hashWithoutDictionary).not.toBe(firstHash);

  await engine.execute({
    type: "narration.cancel",
    commandId: "command_cancel_dictionary_fixture",
    input: { sourceId: source.id },
  });
});

test("a custom preferred rate keeps its fallback decision before and after reopening", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-custom-rate-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "自定义语速.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_800)}。`, "utf8");
  const adapter = new FakeAsyncNarrationAdapter([
    {
      taskId: "task_custom_rate_fixture",
      fileId: "file_custom_rate_fixture",
      processingQueries: 0,
      artifact: {
        audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
        mediaType: "audio/mpeg",
        durationMilliseconds: 360_000,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: [
          {
            id: "sentence_custom_rate_fixture",
            text: "山海徐行。",
            startMilliseconds: 0,
            endMilliseconds: 359_000,
          },
        ],
      },
    },
  ]);
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
    narrationPollIntervalMs: 1,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_custom_preferred_rate",
    input: {
      sourceId: source.id,
      expectedSourceSha256: source.sha256,
      voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" },
      preferredCharactersPerMinute: 450,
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
    ).resolves.toMatchObject({
      status: "ready_to_lock",
      usedFallback: true,
      settings: {
        preferredCharactersPerMinute: 450,
        charactersPerMinute: 300,
      },
    });
  });

  await engine.execute({
    type: "project.close",
    commandId: "command_close_custom_rate_project",
  });
  const reopened = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
  });
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_custom_rate_project",
    input: { packagePath },
  });
  await expect(
    reopened.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "ready_to_lock",
    usedFallback: true,
    settings: {
      preferredCharactersPerMinute: 450,
      charactersPerMinute: 300,
    },
  });
});

test("opening an offline local engine retains a completed Script Analysis", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-offline-analysis-reopen-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "离线重开分析.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  const setup = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
  });
  const source = await createAnalyzedSource(setup, packagePath, sourcePath);
  await setup.execute({
    type: "project.close",
    commandId: "command_close_before_offline_analysis_reopen",
  });

  const offline = createTrackedProductionEngine({});
  await offline.execute({
    type: "project.open",
    commandId: "command_open_without_agent_runner",
    input: { packagePath },
  });

  await expect(
    offline.inspect({
      type: "source.analysis",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ status: "complete" });
});

test("a current Script Analysis starts narration without another Agent runtime resolve", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-current-analysis-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "当前分析旁白.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  const runner = new FixtureScriptAnalysisRunner();
  const narrationAdapter = new BlockingNarrationAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: runner,
    narrationAdapter,
    narrationPollIntervalMs: 10,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  const resolveCallsBeforeGeneration = runner.resolveCalls;

  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_with_current_analysis",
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

  await vi.waitFor(() => expect(narrationAdapter.submissions).toBe(1));
  expect(runner.resolveCalls).toBe(resolveCallsBeforeGeneration);
});

test("reanalysis of a locked Narration Master requires confirmation before Agent work", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-reanalysis-confirmation-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "重分析确认.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_600)}。`, "utf8");
  const runner = new FixtureScriptAnalysisRunner();
  const adapter = new FakeAsyncNarrationAdapter([
    {
      taskId: "task_reanalysis_confirmation",
      fileId: "file_reanalysis_confirmation",
      processingQueries: 0,
      artifact: {
        audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
        mediaType: "audio/mpeg",
        durationMilliseconds: 300_000,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: [
          {
            id: "sentence_reanalysis_confirmation",
            text: "山河入梦。",
            startMilliseconds: 0,
            endMilliseconds: 299_000,
          },
        ],
      },
    },
  ]);
  const engine = createTrackedProductionEngine({
    agentRunner: runner,
    narrationAdapter: adapter,
    narrationPollIntervalMs: 1,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);

  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_reanalysis",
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
    commandId: "command_lock_before_reanalysis",
    input: {
      sourceId: source.id,
      expectedGenerationId: draft.generationId!,
    },
  });

  runner.executionFingerprint = "8".repeat(64);
  const callsBeforeRejectedRun = {
    resolve: runner.resolveCalls,
    run: runner.runCalls,
  };
  await expect(
    engine.execute({
      type: "production.run",
      commandId: "command_reanalyze_locked_without_confirmation",
      input: {
        target: { kind: "script_analysis", sourceId: source.id },
        expectedSourceSha256: source.sha256,
      },
    }),
  ).rejects.toMatchObject({ code: "narration.confirmation_required" });
  expect({ resolve: runner.resolveCalls, run: runner.runCalls }).toEqual(
    callsBeforeRejectedRun,
  );

  await engine.execute({
    type: "production.run",
    commandId: "command_reanalyze_locked_with_confirmation",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
      confirmLockedMasterInvalidation: true,
    },
  });

  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ status: "stale", master: null });
  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    stageStates: { "stage.voice": "stale" },
  });
});

test("an explicit legacy analysis resume preserves a locked Narration Master", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-legacy-resume-master-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "本地恢复主文件.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_600)}。`, "utf8");
  const runner = new FixtureScriptAnalysisRunner();
  runner.model = "provider_default";
  runner.adapterVersion = "staticcomic-batch/v7";
  runner.executionFingerprint = "a".repeat(64);
  const adapter = new FakeAsyncNarrationAdapter([
    {
      taskId: "task_legacy_resume_master",
      fileId: "file_legacy_resume_master",
      processingQueries: 0,
      artifact: {
        audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
        mediaType: "audio/mpeg",
        durationMilliseconds: 300_000,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: [
          {
            id: "sentence_legacy_resume_master",
            text: "山河入梦。",
            startMilliseconds: 0,
            endMilliseconds: 299_000,
          },
        ],
      },
    },
  ]);
  const engine = createTrackedProductionEngine({
    agentRunner: runner,
    narrationAdapter: adapter,
    narrationPollIntervalMs: 1,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  const legacyRunId = (
    await engine.inspect({
      type: "source.analysis",
      input: { sourceId: source.id },
    })
  ).analysis!.agentRunId;
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_legacy_resume",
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
    commandId: "command_lock_before_legacy_resume",
    input: {
      sourceId: source.id,
      expectedGenerationId: draft.generationId!,
    },
  });
  const lockedBeforeResume = await engine.inspect({
    type: "source.narration",
    input: { sourceId: source.id },
  });

  runner.adapterVersion = "staticcomic-batch/v8";
  runner.executionFingerprint = "b".repeat(64);
  runner.legacyArtifactResume = {
    priorAdapterVersions: ["staticcomic-batch/v7"],
  };
  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    sources: [{ id: source.id, analysisStatus: "stale" }],
  });
  await expect(
    engine.inspect({ type: "source.analysis", input: { sourceId: source.id } }),
  ).resolves.toMatchObject({
    agentRunAction: { kind: "resume", runId: legacyRunId },
  });
  await expect(
    engine.execute({
      type: "narration.generate",
      commandId: "command_block_narration_until_legacy_resume",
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
    }),
  ).rejects.toMatchObject({ code: "source.analysis_required" });
  const callsBeforeResume = runner.runCalls;
  await engine.execute({
    type: "production.run",
    commandId: "command_resume_legacy_analysis_without_confirmation",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
      intent: { kind: "resume", expectedRunId: legacyRunId },
    },
  });

  expect(runner.runCalls).toBe(callsBeforeResume);
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "locked",
    master: lockedBeforeResume.master,
  });
});

test("a refreshed Script Analysis state preflights a pending legacy resume before narration reaches the provider", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-legacy-resume-narration-gate-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "旁白恢复门控.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_600)}。`, "utf8");
  const runner = new FixtureScriptAnalysisRunner();
  runner.model = "provider_default";
  runner.adapterVersion = "staticcomic-batch/v7";
  runner.executionFingerprint = "a".repeat(64);
  const narrationAdapter = new FakeAsyncNarrationAdapter([
    {
      taskId: "task_direct_legacy_resume_gate",
      fileId: "file_direct_legacy_resume_gate",
      processingQueries: 0,
      artifact: {
        audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
        mediaType: "audio/mpeg",
        durationMilliseconds: 300_000,
        sampleRateHz: 32_000,
        channels: 1,
        sentenceTimings: [
          {
            id: "sentence_direct_legacy_resume_gate",
            text: "山河相连。",
            startMilliseconds: 0,
            endMilliseconds: 299_000,
          },
        ],
      },
    },
  ]);
  const engine = createTrackedProductionEngine({
    agentRunner: runner,
    narrationAdapter,
    narrationPollIntervalMs: 1,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);

  runner.adapterVersion = "staticcomic-batch/v8";
  runner.executionFingerprint = "b".repeat(64);
  runner.legacyArtifactResume = {
    priorAdapterVersions: ["staticcomic-batch/v7"],
  };

  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    sources: [{ id: source.id, analysisStatus: "stale" }],
  });

  await expect(
    engine.execute({
      type: "narration.generate",
      commandId: "command_direct_narration_before_legacy_resume",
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
    }),
  ).rejects.toMatchObject({ code: "source.analysis_required" });
  expect(narrationAdapter.submittedRequests()).toEqual([]);
});

test("a failed earlier scan does not invalidate another Source's pending local resume or locked Master", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-legacy-resume-multiple-sources-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "多剧本本地恢复.staticcomic");
  const resumableSourcePath = join(rootPath, "first-source.txt");
  const failingSourcePath = join(rootPath, "second-source.txt");
  await writeFile(
    resumableSourcePath,
    `【正文】：\n${"山".repeat(1_600)}。`,
    "utf8",
  );
  await writeFile(
    failingSourcePath,
    `【正文】：\n${"海".repeat(1_200)}。`,
    "utf8",
  );
  const runner = new FixtureScriptAnalysisRunner();
  runner.model = "provider_default";
  runner.adapterVersion = "staticcomic-batch/v7";
  runner.executionFingerprint = "a".repeat(64);
  const projectStore = new FailNextSourceLoadProjectStore();
  const engine = createTrackedProductionEngine({
    projectStore,
    agentRunner: runner,
    narrationAdapter: new FakeAsyncNarrationAdapter([
      {
        taskId: "task_multi_source_legacy_resume",
        fileId: "file_multi_source_legacy_resume",
        processingQueries: 0,
        artifact: {
          audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
          mediaType: "audio/mpeg",
          durationMilliseconds: 300_000,
          sampleRateHz: 32_000,
          channels: 1,
          sentenceTimings: [
            {
              id: "sentence_multi_source_legacy_resume",
              text: "山海相连。",
              startMilliseconds: 0,
              endMilliseconds: 299_000,
            },
          ],
        },
      },
    ]),
    narrationPollIntervalMs: 1,
  });
  const resumableSource = await createAnalyzedSource(
    engine,
    packagePath,
    resumableSourcePath,
  );
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_second_legacy_resume_source",
    input: {
      sourcePath: failingSourcePath,
      expectedProjectRevision: project.revision,
    },
  });
  const failingSource = (
    await engine.inspect({ type: "project.sources" })
  ).sources.find((source) => source.id !== resumableSource.id)!;
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_failing_legacy_resume_source",
    input: {
      target: { kind: "script_analysis", sourceId: failingSource.id },
      expectedSourceSha256: failingSource.sha256,
    },
  });
  const legacyRunId = (
    await engine.inspect({
      type: "source.analysis",
      input: { sourceId: resumableSource.id },
    })
  ).analysis!.agentRunId;
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_multi_source_master",
    input: {
      sourceId: resumableSource.id,
      expectedSourceSha256: resumableSource.sha256,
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
        input: { sourceId: resumableSource.id },
      }),
    ).resolves.toMatchObject({ status: "ready_to_lock" });
  });
  const draft = await engine.inspect({
    type: "source.narration",
    input: { sourceId: resumableSource.id },
  });
  await engine.execute({
    type: "narration.lock",
    commandId: "command_lock_multi_source_master",
    input: {
      sourceId: resumableSource.id,
      expectedGenerationId: draft.generationId!,
    },
  });
  const lockedBeforeInspection = await engine.inspect({
    type: "source.narration",
    input: { sourceId: resumableSource.id },
  });

  const storedSnapshot = await projectStore.inspectSources();
  projectStore.scheduleNextSourceLoadFailure(failingSource.id, storedSnapshot);
  runner.adapterVersion = "staticcomic-batch/v8";
  runner.executionFingerprint = "b".repeat(64);
  runner.legacyArtifactResume = {
    priorAdapterVersions: ["staticcomic-batch/v7"],
  };

  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    sources: expect.arrayContaining([
      expect.objectContaining({
        id: failingSource.id,
        analysisStatus: "stale",
      }),
      expect.objectContaining({
        id: resumableSource.id,
        analysisStatus: "stale",
      }),
    ]),
  });
  await expect(
    engine.inspect({
      type: "source.analysis",
      input: { sourceId: resumableSource.id },
    }),
  ).resolves.toMatchObject({
    agentRunAction: { kind: "resume", runId: legacyRunId },
  });
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: resumableSource.id },
    }),
  ).resolves.toMatchObject({
    status: "locked",
    master: lockedBeforeInspection.master,
  });

  const callsBeforeResume = runner.runCalls;
  await engine.execute({
    type: "production.run",
    commandId: "command_resume_later_source_after_earlier_source_failure",
    input: {
      target: { kind: "script_analysis", sourceId: resumableSource.id },
      expectedSourceSha256: resumableSource.sha256,
      intent: { kind: "resume", expectedRunId: legacyRunId },
    },
  });
  expect(runner.runCalls).toBe(callsBeforeResume);
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: resumableSource.id },
    }),
  ).resolves.toMatchObject({
    status: "locked",
    master: lockedBeforeInspection.master,
  });
});

test("a persisted provider task resumes polling and downloads immediately after restart", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-resume-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "恢复旁白.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  const setupEngine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
  });
  const source = await createAnalyzedSource(
    setupEngine,
    packagePath,
    sourcePath,
  );
  await setupEngine.execute({
    type: "project.close",
    commandId: "command_close_before_recovery_fixture",
  });

  const store = new ProjectStore();
  await store.open(packagePath);
  const prepared = await store.prepareNarrationInput(source.id, source.sha256);
  const settings = {
    provider: "minimax" as const,
    model: prepared.model,
    voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" as const },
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
  };
  const configurationSha256 = createHash("sha256")
    .update(JSON.stringify(settings))
    .digest("hex");
  const submitting: NarrationGenerationCheckpoint = {
    schemaVersion: 1,
    generationId: "narration_generation_recovery_fixture",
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
  await store.updateNarrationCheckpoint(source.id, {
    ...submitting,
    phase: "polling",
    providerTaskId: "95157322514445",
  });
  await store.close();

  const resumedAdapter = new ResumeOnlyNarrationAdapter({
    audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
    mediaType: "audio/mpeg",
    durationMilliseconds: 301_000,
    sampleRateHz: 32_000,
    channels: 1,
    sentenceTimings: [
      {
        id: "sentence_resume",
        text: "山海重开。",
        startMilliseconds: 0,
        endMilliseconds: 300_000,
      },
    ],
  });
  const resumedEngine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: resumedAdapter,
    narrationPollIntervalMs: 1,
  });
  await resumedEngine.execute({
    type: "project.open",
    commandId: "command_reopen_for_narration_recovery",
    input: { packagePath },
  });
  await vi.waitFor(async () => {
    await expect(
      resumedEngine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ status: "ready_to_lock" });
  });
  expect(resumedAdapter.queries).toEqual(["95157322514445"]);
  expect(resumedAdapter.downloads).toEqual(["95157322514446"]);
});

test.each([
  "narration.configuration_unavailable",
  "narration.credentials_rejected",
  "narration.credentials_unavailable",
] as const)(
  "a recorded provider task blocks paid resubmission after %s",
  async (preTaskRecoveryProblemCode) => {
    const rootPath = await mkdtemp(
      join(tmpdir(), "static-comic-narration-credential-recovery-"),
    );
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "已记录语音任务.staticcomic");
    const sourcePath = join(rootPath, "source.txt");
    await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
    const adapter = new PreTaskRecoveryProblemOnQueryNarrationAdapter(
      preTaskRecoveryProblemCode,
    );
    const engine = createTrackedProductionEngine({
      agentRunner: new FixtureScriptAnalysisRunner(),
      narrationAdapter: adapter,
      narrationPollIntervalMs: 1,
    });
    const source = await createAnalyzedSource(engine, packagePath, sourcePath);
    const input = {
      sourceId: source.id,
      expectedSourceSha256: source.sha256,
      voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" as const },
      preferredCharactersPerMinute: 320,
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
      confirmLockedMasterInvalidation: false,
    };

    await engine.execute({
      type: "narration.generate",
      commandId: "command_generate_before_query_credential_rejection",
      input,
    });
    await vi.waitFor(async () => {
      await expect(
        engine.inspect({
          type: "source.narration",
          input: { sourceId: source.id },
        }),
      ).resolves.toMatchObject({
        status: "failed",
        preTaskResubmissionAllowed: false,
        problem: {
          code: preTaskRecoveryProblemCode,
          retryable: false,
        },
      });
    });

    await expect(
      engine.execute({
        type: "narration.generate",
        commandId: "command_block_recorded_task_credential_resubmission",
        input,
      }),
    ).rejects.toMatchObject({ code: preTaskRecoveryProblemCode });
    expect(adapter.submissions).toBe(1);
  },
);

test.each([
  "narration.configuration_unavailable",
  "narration.credentials_rejected",
] as const)(
  "a pre-task %s exposes a safe resubmission capability",
  async (problemCode) => {
    const rootPath = await mkdtemp(
      join(tmpdir(), "static-comic-narration-credential-before-task-"),
    );
    temporaryRoots.push(rootPath);
    const packagePath = join(rootPath, "未创建语音任务.staticcomic");
    const sourcePath = join(rootPath, "source.txt");
    await writeFile(sourcePath, `【正文】：\n${"海".repeat(1_200)}。`, "utf8");
    const adapter = new PreTaskFailureNarrationAdapter(problemCode);
    const engine = createTrackedProductionEngine({
      agentRunner: new FixtureScriptAnalysisRunner(),
      narrationAdapter: adapter,
      narrationPollIntervalMs: 1,
    });
    const source = await createAnalyzedSource(engine, packagePath, sourcePath);
    const input = {
      sourceId: source.id,
      expectedSourceSha256: source.sha256,
      voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" as const },
      preferredCharactersPerMinute: 320,
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
      confirmLockedMasterInvalidation: false,
    };

    await engine.execute({
      type: "narration.generate",
      commandId: "command_generate_before_pre_task_failure",
      input,
    });
    await vi.waitFor(async () => {
      await expect(
        engine.inspect({
          type: "source.narration",
          input: { sourceId: source.id },
        }),
      ).resolves.toMatchObject({
        status: "failed",
        preTaskResubmissionAllowed: true,
        problem: {
          code: problemCode,
          retryable: false,
        },
      });
    });

    await engine.execute({
      type: "narration.generate",
      commandId: "command_resubmit_after_pre_task_failure",
      input,
    });
    await vi.waitFor(() => expect(adapter.submissions).toBe(2));
  },
);

test("a corrected MiniMax model permits one explicit resubmission after a pre-task provider rejection", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-model-correction-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "旁白模型更正.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  const adapter = new ModelCorrectionNarrationAdapter();
  const setup = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
  });
  const source = await createAnalyzedSource(setup, packagePath, sourcePath);
  await setup.execute({
    type: "project.close",
    commandId: "command_close_before_setting_legacy_narration_model",
  });
  await rewriteNarrationModel(packagePath, "speech-2.8-hd");

  const firstAttempt = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
    narrationPollIntervalMs: 1,
  });
  await firstAttempt.execute({
    type: "project.open",
    commandId: "command_open_legacy_narration_model",
    input: { packagePath },
  });
  const input = {
    sourceId: source.id,
    expectedSourceSha256: source.sha256,
    voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" as const },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    confirmLockedMasterInvalidation: false,
  };
  await firstAttempt.execute({
    type: "narration.generate",
    commandId: "command_submit_legacy_narration_model",
    input,
  });
  await vi.waitFor(async () => {
    await expect(
      firstAttempt.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({
      status: "failed",
      preTaskResubmissionAllowed: false,
      problem: { code: "narration.provider_rejected", retryable: false },
    });
  });
  expect(adapter.submittedModels).toEqual(["speech-2.8-hd"]);

  await firstAttempt.execute({
    type: "project.close",
    commandId: "command_close_before_correcting_narration_model",
  });
  await rewriteNarrationModel(packagePath, "speech-2.8-turbo");

  const correctedAttempt = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
    narrationPollIntervalMs: 1,
  });
  await correctedAttempt.execute({
    type: "project.open",
    commandId: "command_open_corrected_narration_model",
    input: { packagePath },
  });
  await expect(
    correctedAttempt.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    preTaskResubmissionAllowed: true,
    problem: { code: "narration.provider_rejected", retryable: false },
  });

  await correctedAttempt.execute({
    type: "narration.generate",
    commandId: "command_submit_corrected_narration_model",
    input,
  });
  await vi.waitFor(async () => {
    await expect(
      correctedAttempt.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ status: "ready_to_lock" });
  });
  expect(adapter.submittedModels).toEqual([
    "speech-2.8-hd",
    "speech-2.8-turbo",
  ]);
});

test("an interrupted submission blocks blind paid resubmission until its exact generation is confirmed", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-uncertain-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "旁白提交待核对.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  const replacementPath = join(rootPath, "replacement.txt");
  await Promise.all([
    writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8"),
    writeFile(replacementPath, `【正文】：\n${"海".repeat(1_200)}。`, "utf8"),
  ]);
  const setupEngine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
  });
  const source = await createAnalyzedSource(
    setupEngine,
    packagePath,
    sourcePath,
  );
  await setupEngine.execute({
    type: "project.close",
    commandId: "command_close_before_uncertain_submission_fixture",
  });

  const store = new ProjectStore();
  await store.open(packagePath);
  const prepared = await store.prepareNarrationInput(source.id, source.sha256);
  const settings = {
    provider: "minimax" as const,
    model: prepared.model,
    voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" as const },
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
  };
  const configurationSha256 = createHash("sha256")
    .update(JSON.stringify(settings))
    .digest("hex");
  const uncertainGenerationId = "narration_generation_uncertain_fixture";
  const submitting: NarrationGenerationCheckpoint = {
    schemaVersion: 1,
    generationId: uncertainGenerationId,
    phase: "submitting",
    sourceSha256: prepared.sourceSha256,
    analysisSha256: prepared.analysisSha256,
    spokenTextSha256: prepared.spokenTextSha256,
    configurationSha256,
    settings,
  };
  await store.beginNarrationGeneration(
    source.id,
    {
      source_sha256: prepared.sourceSha256,
      analysis_sha256: prepared.analysisSha256,
      narration_text_sha256: prepared.spokenTextSha256,
      narration_configuration_sha256: configurationSha256,
    },
    submitting,
    false,
  );
  await store.close();

  const narrationAdapter = new FakeAsyncNarrationAdapter([
    narrationTaskFixture("confirmed_uncertain_retry", 300_000),
  ]);
  const recoveredEngine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter,
    narrationPollIntervalMs: 1,
  });
  await recoveredEngine.execute({
    type: "project.open",
    commandId: "command_open_uncertain_submission_fixture",
    input: { packagePath },
  });
  await expect(
    recoveredEngine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    generationId: uncertainGenerationId,
    problem: {
      code: "narration.submission_uncertain",
      retryable: false,
    },
  });

  const generationInput = {
    sourceId: source.id,
    expectedSourceSha256: source.sha256,
    voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" as const },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    confirmLockedMasterInvalidation: false,
  };
  await expect(
    recoveredEngine.execute({
      type: "narration.generate",
      commandId: "command_blind_uncertain_resubmission",
      input: generationInput,
    }),
  ).rejects.toMatchObject({
    code: "narration.uncertain_submission_confirmation_required",
  });
  await expect(
    recoveredEngine.execute({
      type: "narration.generate",
      commandId: "command_wrong_uncertain_resubmission_confirmation",
      input: {
        ...generationInput,
        confirmedUncertainGenerationId:
          "narration_generation_different_fixture",
      },
    }),
  ).rejects.toMatchObject({
    code: "narration.uncertain_submission_confirmation_required",
  });
  expect(narrationAdapter.submittedRequests()).toHaveLength(0);

  const projectBeforeNarrationEdit = await recoveredEngine.inspect({
    type: "project.snapshot",
  });
  await recoveredEngine.execute({
    type: "source.narration.save",
    commandId: "command_edit_text_while_submission_is_uncertain",
    input: {
      sourceId: source.id,
      narrationText: `${"山".repeat(1_199)}海。`,
      expectedProjectRevision: projectBeforeNarrationEdit.revision,
      expectedSourceSha256: source.sha256,
    },
  });
  await expect(
    recoveredEngine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    generationId: uncertainGenerationId,
    problem: {
      code: "narration.submission_uncertain",
      retryable: false,
    },
  });

  await recoveredEngine.execute({
    type: "source.replace",
    commandId: "command_replace_source_while_submission_is_uncertain",
    input: {
      sourceId: source.id,
      sourcePath: replacementPath,
      expectedSourceSha256: source.sha256,
    },
  });
  const replacedSource = (
    await recoveredEngine.inspect({ type: "project.sources" })
  ).sources[0]!;
  await expect(
    recoveredEngine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    generationId: uncertainGenerationId,
    problem: {
      code: "narration.submission_uncertain",
      retryable: false,
    },
  });
  await recoveredEngine.execute({
    type: "production.run",
    commandId: "command_reanalyze_while_submission_is_uncertain",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: replacedSource.sha256,
    },
  });
  await expect(
    recoveredEngine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    generationId: uncertainGenerationId,
    problem: {
      code: "narration.submission_uncertain",
      retryable: false,
    },
  });

  await recoveredEngine.execute({
    type: "narration.generate",
    commandId: "command_confirmed_uncertain_resubmission",
    input: {
      ...generationInput,
      expectedSourceSha256: replacedSource.sha256,
      confirmedUncertainGenerationId: uncertainGenerationId,
    },
  });
  await vi.waitFor(() =>
    expect(narrationAdapter.submittedRequests()).toHaveLength(1),
  );
});

test("a provider task accepted before its checkpoint write fails closed as uncertain", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-checkpoint-gap-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "旁白任务编号待落盘.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  const projectStore = new FailingNarrationCheckpointProjectStore();
  const narrationAdapter = new BlockingNarrationAdapter();
  const engine = createTrackedProductionEngine({
    projectStore,
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter,
    narrationPollIntervalMs: 1,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  projectStore.failNextNarrationCheckpoint = true;

  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_checkpoint_write_failure",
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
    ).resolves.toMatchObject({
      status: "failed",
      generationId: expect.stringMatching(/^narration_generation_/u),
      problem: {
        code: "narration.submission_uncertain",
        retryable: false,
      },
    });
  });
  expect(narrationAdapter.submissions).toBe(1);
});

test("a checkpoint commit whose acknowledgement is lost resumes the known provider task", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-checkpoint-ack-gap-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "旁白任务编号已落盘.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  const projectStore = new ThrowingAfterNarrationCheckpointProjectStore();
  const narrationAdapter = new FakeAsyncNarrationAdapter([
    narrationTaskFixture("checkpoint_ack_lost", 300_000),
  ]);
  const engine = createTrackedProductionEngine({
    projectStore,
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter,
    narrationPollIntervalMs: 1,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  projectStore.loseNextNarrationCheckpointAcknowledgement = true;

  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_checkpoint_ack_loss",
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
  expect(narrationAdapter.submittedRequests()).toHaveLength(1);
});

test("a persisted checkpoint-invalid failure blocks the paid path through the public engine", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-missing-checkpoint-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "旁白检查点缺失.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  const firstAdapter = new BlockingNarrationAdapter();
  const firstEngine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: firstAdapter,
    narrationPollIntervalMs: 1,
  });
  const source = await createAnalyzedSource(
    firstEngine,
    packagePath,
    sourcePath,
  );
  const generationInput = {
    sourceId: source.id,
    expectedSourceSha256: source.sha256,
    voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" as const },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    confirmLockedMasterInvalidation: false,
  };
  await firstEngine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_missing_checkpoint_fixture",
    input: generationInput,
  });
  await vi.waitFor(async () => {
    await expect(
      firstEngine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ status: "processing" });
  });
  await firstEngine.execute({
    type: "project.close",
    commandId: "command_close_before_missing_checkpoint_fixture",
  });

  const statePath = join(packagePath, "dag/state.json");
  const document = JSON.parse(await readFile(statePath, "utf8")) as {
    nodes: Array<{
      type: string;
      scope: { sourceId?: string };
      status: string;
      startedAt?: string;
      finishedAt?: string;
      outputs: unknown[];
      problem?: unknown;
      checkpoint?: unknown;
    }>;
  };
  const narration = document.nodes.find(
    (node) =>
      node.type === "narration.synthesize" && node.scope.sourceId === source.id,
  );
  expect(narration?.checkpoint).toBeDefined();
  Object.assign(narration!, {
    status: "failed",
    outputs: [],
    finishedAt: narration!.startedAt ?? "2026-07-30T00:00:00.000Z",
    problem: {
      code: "narration.checkpoint_invalid",
      messageKey: "narration.failed",
      severity: "error",
      retryable: false,
    },
  });
  delete narration!.checkpoint;
  await writeFile(
    statePath,
    `${JSON.stringify(sortJsonKeys(document), null, 2)}\n`,
    "utf8",
  );

  const resumedAdapter = new BlockingNarrationAdapter();
  const resumedEngine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: resumedAdapter,
    narrationPollIntervalMs: 1,
  });
  await resumedEngine.execute({
    type: "project.open",
    commandId: "command_open_missing_checkpoint_fixture",
    input: { packagePath },
  });
  await expect(
    resumedEngine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    problem: { code: "narration.checkpoint_invalid", retryable: false },
  });
  const projectBeforeEdit = await resumedEngine.inspect({
    type: "project.snapshot",
  });
  await resumedEngine.execute({
    type: "source.narration.save",
    commandId: "command_edit_while_checkpoint_is_invalid",
    input: {
      sourceId: source.id,
      narrationText: `${"山".repeat(1_199)}海。`,
      expectedProjectRevision: projectBeforeEdit.revision,
      expectedSourceSha256: source.sha256,
    },
  });
  await expect(
    resumedEngine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    problem: { code: "narration.checkpoint_invalid", retryable: false },
  });
  await expect(
    resumedEngine.execute({
      type: "narration.generate",
      commandId: "command_reject_missing_checkpoint_resubmission",
      input: generationInput,
    }),
  ).rejects.toMatchObject({ code: "narration.checkpoint_invalid" });
  expect(resumedAdapter.submissions).toBe(0);
});

test("a failed download retries the recorded output without submitting another narration task", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-download-recovery-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "已有旁白下载恢复.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  const adapter = new FailOnceDownloadNarrationAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
    narrationPollIntervalMs: 1,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  const input = {
    sourceId: source.id,
    expectedSourceSha256: source.sha256,
    voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" as const },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    confirmLockedMasterInvalidation: false,
  };

  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_download_failure",
    input,
  });
  await vi.waitFor(async () => {
    await expect(
      engine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({
      status: "failed",
      problem: { code: "narration.artifact_invalid", retryable: false },
    });
  });

  await engine.execute({
    type: "narration.generate",
    commandId: "command_retry_existing_download",
    input: {
      ...input,
      voice: {
        id: "Chinese (Mandarin)_Mature_Woman",
        gender: "female",
      },
      preferredCharactersPerMinute: 360,
      pausesSeconds: {
        intraSentence: 0.2,
        interSentence: 0.2,
        paragraph: 0.2,
      },
    },
  });
  await vi.waitFor(async () => {
    await expect(
      engine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ status: "ready_to_lock", problem: null });
  });
  expect(adapter.submissions).toBe(1);
  expect(adapter.downloads).toBe(2);
});

test("a corrupt downloaded draft reopens as recoverable and can be regenerated", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-corrupt-draft-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "损坏草稿恢复.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  const firstAdapter = new FakeAsyncNarrationAdapter([
    narrationTaskFixture("corrupt_draft_first", 300_000),
  ]);
  const firstEngine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: firstAdapter,
    narrationPollIntervalMs: 1,
  });
  const source = await createAnalyzedSource(
    firstEngine,
    packagePath,
    sourcePath,
  );
  const generationInput = {
    sourceId: source.id,
    expectedSourceSha256: source.sha256,
    voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" as const },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    confirmLockedMasterInvalidation: false,
  };
  await firstEngine.execute({
    type: "narration.generate",
    commandId: "command_generate_draft_before_corruption",
    input: generationInput,
  });
  await vi.waitFor(async () => {
    await expect(
      firstEngine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ status: "ready_to_lock" });
  });
  const dag = JSON.parse(
    await readFile(join(packagePath, "dag/state.json"), "utf8"),
  ) as {
    nodes: Array<{
      type: string;
      scope: { sourceId?: string };
      checkpoint?: { draft?: { audio: { path: string } } };
    }>;
  };
  const audioPath = dag.nodes.find(
    (node) =>
      node.type === "narration.synthesize" && node.scope.sourceId === source.id,
  )!.checkpoint!.draft!.audio.path;
  await firstEngine.execute({
    type: "project.close",
    commandId: "command_close_before_draft_corruption",
  });
  await writeFile(
    join(packagePath, audioPath),
    Uint8Array.from([0x49, 0x44, 0x33, 0xff]),
  );

  const replacementAdapter = new FakeAsyncNarrationAdapter([
    narrationTaskFixture("corrupt_draft_replacement", 301_000),
  ]);
  const reopened = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: replacementAdapter,
    narrationPollIntervalMs: 1,
  });
  await reopened.execute({
    type: "project.open",
    commandId: "command_reopen_corrupt_draft_project",
    input: { packagePath },
  });
  await expect(
    reopened.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "failed",
    draftReview: null,
    problem: { code: "narration.artifact_invalid", retryable: true },
  });

  await reopened.execute({
    type: "narration.generate",
    commandId: "command_regenerate_corrupt_draft",
    input: generationInput,
  });
  await vi.waitFor(async () => {
    await expect(
      reopened.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ status: "ready_to_lock", problem: null });
  });
  expect(replacementAdapter.submittedRequests()).toHaveLength(1);
});

test("a running narration can be cancelled and retried without losing its source", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-cancel-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "取消重试.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  const adapter = new BlockingNarrationAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
    narrationPollIntervalMs: 10,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  const generate = (commandId: string) =>
    engine.execute({
      type: "narration.generate",
      commandId,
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
  await generate("command_generate_before_cancel");
  await vi.waitFor(async () => {
    await expect(
      engine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ status: "processing" });
  });
  await engine.execute({
    type: "narration.cancel",
    commandId: "command_cancel_narration",
    input: { sourceId: source.id },
  });
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ status: "cancelled" });

  await generate("command_retry_cancelled_narration");
  await vi.waitFor(() => expect(adapter.submissions).toBe(2));
  await engine.execute({
    type: "narration.cancel",
    commandId: "command_cancel_retry",
    input: { sourceId: source.id },
  });
});

test("cancellation wins while a downloaded draft is still before its atomic DAG commit", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-persist-cancel-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "落盘前取消.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  let gateEnabled = false;
  let enterPersist!: () => void;
  const persistEntered = new Promise<void>((resolve) => {
    enterPersist = resolve;
  });
  let releasePersist!: () => void;
  const persistGate = new Promise<void>((resolve) => {
    releasePersist = resolve;
  });
  const projectStore = new ProjectStore({
    async beforeSourceStorageAccess(access) {
      if (
        gateEnabled &&
        access.access === "write" &&
        /narration_generation_.*\.timestamps\.json$/u.test(access.relativePath)
      ) {
        enterPersist();
        await persistGate;
      }
    },
  });
  const engine = createTrackedProductionEngine({
    projectStore,
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: new FakeAsyncNarrationAdapter([
      narrationTaskFixture("cancel_before_commit", 300_000),
    ]),
    narrationPollIntervalMs: 1,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  gateEnabled = true;
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_persist_cancel",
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
  await persistEntered;
  const beforeCancellation = await engine.inspect({
    type: "source.narration",
    input: { sourceId: source.id },
  });
  const generationId = beforeCancellation.generationId!;
  const timestampPath = join(
    packagePath,
    `sources/narration/${generationId}.timestamps.json`,
  );
  await writeFile(
    timestampPath,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        sourceId: source.id,
        generationId,
        fps: 30,
        durationFrames: 9_000,
        segments: [
          {
            id: "narration_timing_1",
            text: "山河仍在。",
            startFrame: 0,
            endFrame: 8_970,
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  const cancellation = engine.execute({
    type: "narration.cancel",
    commandId: "command_cancel_before_draft_commit",
    input: { sourceId: source.id },
  });
  releasePersist();
  await cancellation;

  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: "cancelled",
    draftReview: null,
    problem: { code: "narration.request_cancelled", retryable: true },
  });
  await expect(
    stat(join(packagePath, `sources/narration/${generationId}.audio.mp3`)),
  ).rejects.toMatchObject({ code: "ENOENT" });
  await expect(stat(timestampPath)).rejects.toMatchObject({ code: "ENOENT" });
});

test("cancelling a Source aborts its active narration preview", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-preview-cancel-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "取消试听.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  const adapter = new BlockingPreviewAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);

  await engine.execute({
    type: "narration.preview",
    commandId: "command_start_preview_before_cancel",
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
    },
  });
  await vi.waitFor(() => expect(adapter.previewSignal).toBeDefined());
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ preview: { status: "generating" } });

  await engine.execute({
    type: "narration.cancel",
    commandId: "command_cancel_active_preview",
    input: { sourceId: source.id },
  });

  expect(adapter.previewSignal?.aborted).toBe(true);
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    preview: {
      status: "failed",
      problem: { code: "narration.request_cancelled", retryable: true },
    },
  });
});

test("a blocked narration preview reaches a bounded retryable timeout", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-preview-timeout-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "试听超时.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"海".repeat(1_200)}。`, "utf8");
  const adapter = new BlockingPreviewAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
    narrationPreviewTimeoutMs: 10,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);

  await engine.execute({
    type: "narration.preview",
    commandId: "command_start_preview_before_timeout",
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
    },
  });

  await vi.waitFor(async () => {
    await expect(
      engine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({
      preview: {
        status: "failed",
        problem: { code: "narration.preview_timed_out", retryable: true },
      },
    });
  });
  expect(adapter.previewSignal?.aborted).toBe(true);
});

test("changing spoken text aborts its preview and ignores a late provider result", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-preview-stale-"));
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "过期试听.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"风".repeat(1_200)}。`, "utf8");
  const adapter = new DeferredPreviewAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);

  await engine.execute({
    type: "narration.preview",
    commandId: "command_start_preview_before_text_edit",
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
    },
  });
  await vi.waitFor(() => expect(adapter.previewStarted).toBe(true));
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.narration.save",
    commandId: "command_edit_text_during_preview",
    input: {
      sourceId: source.id,
      narrationText: `${"雨".repeat(1_200)}。`,
      expectedProjectRevision: project.revision,
      expectedSourceSha256: source.sha256,
    },
  });

  expect(adapter.previewSignal?.aborted).toBe(true);
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ preview: { status: "idle" } });

  adapter.completePreview();
  await Promise.resolve();

  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ preview: { status: "idle" } });
  await expect(
    engine.inspect({
      type: "source.narration.preview_audio",
      input: { sourceId: source.id },
    }),
  ).rejects.toMatchObject({ code: "narration.preview_unavailable" });
});

test("starting full generation aborts and clears an active preview", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-preview-generate-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "试听转生成.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"云".repeat(1_200)}。`, "utf8");
  const adapter = new BlockingPreviewAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
    narrationPollIntervalMs: 10,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  const input = {
    sourceId: source.id,
    expectedSourceSha256: source.sha256,
    voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" as const },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
  };

  await engine.execute({
    type: "narration.preview",
    commandId: "command_start_preview_before_generation",
    input,
  });
  await vi.waitFor(() => expect(adapter.previewSignal).toBeDefined());

  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_during_preview",
    input: { ...input, confirmLockedMasterInvalidation: false },
  });

  expect(adapter.previewSignal?.aborted).toBe(true);
  expect(adapter.submissions).toBe(1);
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ preview: { status: "idle" } });
});

test("a rejected stale narration edit leaves active paid generation running", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-rejected-generation-text-change-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "拒绝过期旁白修改.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"云".repeat(1_200)}。`, "utf8");
  const adapter = new BlockingNarrationAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
    narrationPollIntervalMs: 10,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_rejected_text_change",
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
  await vi.waitFor(() => expect(adapter.submissions).toBe(1));

  await expect(
    engine.execute({
      type: "source.narration.save",
      commandId: "command_reject_stale_text_change",
      input: {
        sourceId: source.id,
        narrationText: `${"雨".repeat(1_200)}。`,
        expectedProjectRevision: "f".repeat(64),
        expectedSourceSha256: source.sha256,
      },
    }),
  ).rejects.toMatchObject({ code: "project.revision_stale" });

  expect(adapter.generationSignals[0]?.aborted).toBe(false);
  const narrationAfterRejectedEdit = await engine.inspect({
    type: "source.narration",
    input: { sourceId: source.id },
  });
  expect(["submitting", "processing"]).toContain(
    narrationAfterRejectedEdit.status,
  );
  await engine.execute({
    type: "narration.cancel",
    commandId: "command_cleanup_rejected_text_change",
    input: { sourceId: source.id },
  });
});

test("a rejected Source replacement leaves active paid generation running", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-rejected-generation-source-change-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "拒绝无效源稿替换.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  const invalidReplacementPath = join(rootPath, "replacement.md");
  await Promise.all([
    writeFile(sourcePath, `【正文】：\n${"云".repeat(1_200)}。`, "utf8"),
    writeFile(invalidReplacementPath, "不支持的格式", "utf8"),
  ]);
  const adapter = new BlockingNarrationAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
    narrationPollIntervalMs: 10,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_rejected_source_change",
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
  await vi.waitFor(() => expect(adapter.submissions).toBe(1));

  await expect(
    engine.execute({
      type: "source.replace",
      commandId: "command_reject_invalid_source_change",
      input: {
        sourceId: source.id,
        sourcePath: invalidReplacementPath,
        expectedSourceSha256: source.sha256,
      },
    }),
  ).rejects.toMatchObject({ code: "source.filename_invalid" });

  expect(adapter.generationSignals[0]?.aborted).toBe(false);
  const narrationAfterRejectedReplacement = await engine.inspect({
    type: "source.narration",
    input: { sourceId: source.id },
  });
  expect(["submitting", "processing"]).toContain(
    narrationAfterRejectedReplacement.status,
  );
  await engine.execute({
    type: "narration.cancel",
    commandId: "command_cleanup_rejected_source_change",
    input: { sourceId: source.id },
  });
});

test("an unchanged narration save leaves active paid generation running", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-unchanged-generation-text-save-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "未变化旁白保存.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  const editedNarration = `${"雨".repeat(1_200)}。`;
  await writeFile(sourcePath, `【正文】：\n${"云".repeat(1_200)}。`, "utf8");
  const adapter = new BlockingNarrationAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
    narrationPollIntervalMs: 10,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.narration.save",
    commandId: "command_save_initial_override",
    input: {
      sourceId: source.id,
      narrationText: editedNarration,
      expectedProjectRevision: project.revision,
      expectedSourceSha256: source.sha256,
    },
  });
  const afterOverride = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_unchanged_text_save",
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
  await vi.waitFor(() => expect(adapter.submissions).toBe(1));

  await engine.execute({
    type: "source.narration.save",
    commandId: "command_repeat_unchanged_text_during_generation",
    input: {
      sourceId: source.id,
      narrationText: editedNarration,
      expectedProjectRevision: afterOverride.revision,
      expectedSourceSha256: source.sha256,
    },
  });

  expect(adapter.generationSignals[0]?.aborted).toBe(false);
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({
    status: expect.stringMatching(/submitting|processing/u),
  });
  await engine.execute({
    type: "narration.cancel",
    commandId: "command_cleanup_unchanged_text_save",
    input: { sourceId: source.id },
  });
});

test("an identical Source replacement leaves active paid generation running", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-identical-generation-source-replace-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "相同源稿替换.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  const replacementPath = join(rootPath, "replacement.txt");
  const sourceText = `【正文】：\n${"云".repeat(1_200)}。`;
  await Promise.all([
    writeFile(sourcePath, sourceText, "utf8"),
    writeFile(replacementPath, sourceText, "utf8"),
  ]);
  const adapter = new BlockingNarrationAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
    narrationPollIntervalMs: 10,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_identical_source_replace",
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
  await vi.waitFor(() => expect(adapter.submissions).toBe(1));

  await engine.execute({
    type: "source.replace",
    commandId: "command_replace_with_identical_source",
    input: {
      sourceId: source.id,
      sourcePath: replacementPath,
      expectedSourceSha256: source.sha256,
    },
  });

  expect(adapter.generationSignals[0]?.aborted).toBe(false);
  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    sources: [{ id: source.id, analysisStatus: "complete" }],
  });
  await engine.execute({
    type: "narration.cancel",
    commandId: "command_cleanup_identical_source_replace",
    input: { sourceId: source.id },
  });
});

test("changing spoken text drains active generation before invalidation and permits an immediate restart", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-generation-text-change-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "生成中修改旁白.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"云".repeat(1_200)}。`, "utf8");
  const adapter = new BlockingNarrationAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
    narrationPollIntervalMs: 10,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  const generationInput = {
    sourceId: source.id,
    expectedSourceSha256: source.sha256,
    voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" as const },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    confirmLockedMasterInvalidation: false,
  };

  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_text_change",
    input: generationInput,
  });
  await vi.waitFor(() => expect(adapter.submissions).toBe(1));
  const project = await engine.inspect({ type: "project.snapshot" });

  await engine.execute({
    type: "source.narration.save",
    commandId: "command_save_text_during_generation",
    input: {
      sourceId: source.id,
      narrationText: `${"雨".repeat(1_200)}。`,
      expectedProjectRevision: project.revision,
      expectedSourceSha256: source.sha256,
    },
  });

  expect(adapter.generationSignals[0]?.aborted).toBe(true);
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ status: "stale" });
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_after_text_change",
    input: generationInput,
  });
  await vi.waitFor(() => expect(adapter.submissions).toBe(2));
});

test("replacing a Source drains active generation before the production graph becomes stale", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-generation-source-change-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "生成中替换源稿.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  const replacementPath = join(rootPath, "replacement.txt");
  await writeFile(sourcePath, `【正文】：\n${"云".repeat(1_200)}。`, "utf8");
  await writeFile(
    replacementPath,
    `【正文】：\n${"风".repeat(1_200)}。`,
    "utf8",
  );
  const adapter = new BlockingNarrationAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: adapter,
    narrationPollIntervalMs: 10,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);

  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_source_change",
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
  await vi.waitFor(() => expect(adapter.submissions).toBe(1));

  await engine.execute({
    type: "source.replace",
    commandId: "command_replace_during_generation",
    input: {
      sourceId: source.id,
      sourcePath: replacementPath,
      expectedSourceSha256: source.sha256,
    },
  });

  expect(adapter.generationSignals[0]?.aborted).toBe(true);
  await expect(
    engine.inspect({ type: "project.sources" }),
  ).resolves.toMatchObject({
    sources: [{ id: source.id, analysisStatus: "stale" }],
    stageStates: {
      "stage.script": "stale",
      "stage.voice": "stale",
    },
  });
});

test("successful reanalysis drains the previous generation and immediately permits generation from the new analysis", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-generation-reanalysis-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "生成中重新分析.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"雷".repeat(1_200)}。`, "utf8");
  const runner = new FixtureScriptAnalysisRunner();
  const adapter = new BlockingNarrationAdapter();
  const engine = createTrackedProductionEngine({
    agentRunner: runner,
    narrationAdapter: adapter,
    narrationPollIntervalMs: 10,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  const generationInput = {
    sourceId: source.id,
    expectedSourceSha256: source.sha256,
    voice: { id: "Chinese (Mandarin)_Gentleman", gender: "male" as const },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    confirmLockedMasterInvalidation: false,
  };

  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_reanalysis",
    input: generationInput,
  });
  await vi.waitFor(() => expect(adapter.submissions).toBe(1));
  runner.executionFingerprint = "9".repeat(64);

  await engine.execute({
    type: "production.run",
    commandId: "command_reanalyze_during_generation",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });

  expect(adapter.generationSignals[0]?.aborted).toBe(true);
  await expect(
    engine.inspect({
      type: "source.narration",
      input: { sourceId: source.id },
    }),
  ).resolves.toMatchObject({ status: "stale" });
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_after_reanalysis",
    input: generationInput,
  });
  await vi.waitFor(() => expect(adapter.submissions).toBe(2));
});

test("failed analysis activation leaves the previous paid generation running", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-generation-activation-failure-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "分析提交失败.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"雷".repeat(1_200)}。`, "utf8");
  const runner = new FixtureScriptAnalysisRunner();
  const adapter = new BlockingNarrationAdapter();
  const projectStore = new FailingAnalysisActivationProjectStore();
  const engine = createTrackedProductionEngine({
    projectStore,
    agentRunner: runner,
    narrationAdapter: adapter,
    narrationPollIntervalMs: 10,
  });
  const source = await createAnalyzedSource(engine, packagePath, sourcePath);
  await engine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_failed_activation",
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
  await vi.waitFor(() => expect(adapter.submissions).toBe(1));

  runner.executionFingerprint = "9".repeat(64);
  projectStore.failNextActivation = true;
  await expect(
    engine.execute({
      type: "production.run",
      commandId: "command_reanalyze_with_failed_activation",
      input: {
        target: { kind: "script_analysis", sourceId: source.id },
        expectedSourceSha256: source.sha256,
      },
    }),
  ).rejects.toMatchObject({ code: "script.analysis_failed" });

  expect(adapter.generationSignals[0]?.aborted).toBe(false);
  await engine.execute({
    type: "narration.cancel",
    commandId: "command_cleanup_after_failed_activation",
    input: { sourceId: source.id },
  });
});

test("closing the application suspends a provider task so the next process can resume it", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-narration-suspend-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "重启续传.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  const firstAdapter = new BlockingNarrationAdapter();
  const firstEngine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: firstAdapter,
    narrationPollIntervalMs: 10,
  });
  const source = await createAnalyzedSource(
    firstEngine,
    packagePath,
    sourcePath,
  );
  await firstEngine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_application_restart",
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
  await vi.waitFor(() => expect(firstAdapter.submissions).toBe(1));
  await firstEngine.execute({
    type: "project.close",
    commandId: "command_close_for_application_restart",
  });

  const resumedAdapter = new ResumeOnlyNarrationAdapter({
    audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
    mediaType: "audio/mpeg",
    durationMilliseconds: 300_000,
    sampleRateHz: 32_000,
    channels: 1,
    sentenceTimings: [
      {
        id: "sentence_after_restart",
        text: "山河仍在。",
        startMilliseconds: 0,
        endMilliseconds: 299_000,
      },
    ],
  });
  const resumedEngine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: resumedAdapter,
    narrationPollIntervalMs: 1,
  });
  await resumedEngine.execute({
    type: "project.open",
    commandId: "command_open_after_application_restart",
    input: { packagePath },
  });
  await vi.waitFor(async () => {
    await expect(
      resumedEngine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ status: "ready_to_lock" });
  });
  expect(resumedAdapter.queries).toEqual(["task_blocking_1"]);
});

test("closing during a formal download preserves its checkpoint for restart instead of cancelling it", async () => {
  const rootPath = await mkdtemp(
    join(tmpdir(), "static-comic-download-suspend-"),
  );
  temporaryRoots.push(rootPath);
  const packagePath = join(rootPath, "下载期续传.staticcomic");
  const sourcePath = join(rootPath, "source.txt");
  await writeFile(sourcePath, `【正文】：\n${"山".repeat(1_200)}。`, "utf8");
  const firstAdapter = new BlockingDownloadNarrationAdapter();
  const firstEngine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: firstAdapter,
    narrationPollIntervalMs: 1,
  });
  const source = await createAnalyzedSource(
    firstEngine,
    packagePath,
    sourcePath,
  );
  await firstEngine.execute({
    type: "narration.generate",
    commandId: "command_generate_before_download_restart",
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
  await vi.waitFor(() => expect(firstAdapter.downloadSignals).toHaveLength(1));
  await firstEngine.execute({
    type: "project.close",
    commandId: "command_close_during_formal_download",
  });
  expect(firstAdapter.downloadSignals[0]?.aborted).toBe(true);

  const resumedAdapter = new ResumeOnlyNarrationAdapter({
    audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
    mediaType: "audio/mpeg",
    durationMilliseconds: 300_000,
    sampleRateHz: 32_000,
    channels: 1,
    sentenceTimings: [
      {
        id: "sentence_download_after_restart",
        text: "山河仍在。",
        startMilliseconds: 0,
        endMilliseconds: 299_000,
      },
    ],
  });
  const resumedEngine = createTrackedProductionEngine({
    agentRunner: new FixtureScriptAnalysisRunner(),
    narrationAdapter: resumedAdapter,
    narrationPollIntervalMs: 1,
  });
  await resumedEngine.execute({
    type: "project.open",
    commandId: "command_reopen_during_formal_download",
    input: { packagePath },
  });
  await vi.waitFor(async () => {
    await expect(
      resumedEngine.inspect({
        type: "source.narration",
        input: { sourceId: source.id },
      }),
    ).resolves.toMatchObject({ status: "ready_to_lock", problem: null });
  });
  expect(resumedAdapter.queries).toEqual([]);
  expect(resumedAdapter.downloads).toEqual(["file_blocking_download_1"]);
});

async function createAnalyzedSource(
  engine: ReturnType<typeof createProductionEngine>,
  packagePath: string,
  sourcePath: string,
) {
  await engine.execute({
    type: "project.create",
    commandId: "command_create_narration_project",
    input: {
      packagePath,
      title: "旁白主文件",
      primaryAspectRatio: "9:16",
    },
  });
  const project = await engine.inspect({ type: "project.snapshot" });
  await engine.execute({
    type: "source.import",
    commandId: "command_import_narration_source",
    input: { sourcePath, expectedProjectRevision: project.revision },
  });
  const source = (await engine.inspect({ type: "project.sources" }))
    .sources[0]!;
  await engine.execute({
    type: "production.run",
    commandId: "command_analyze_narration_source",
    input: {
      target: { kind: "script_analysis", sourceId: source.id },
      expectedSourceSha256: source.sha256,
    },
  });
  return source;
}

async function readNarrationConfigurationSha256(
  packagePath: string,
  sourceId: string,
): Promise<string> {
  const document = JSON.parse(
    await readFile(join(packagePath, "dag/state.json"), "utf8"),
  ) as {
    nodes: Array<{
      type: string;
      scope: { sourceId?: string };
      checkpoint?: { configurationSha256?: string };
    }>;
  };
  const checkpoint = document.nodes.find(
    (node) =>
      node.type === "narration.synthesize" && node.scope.sourceId === sourceId,
  )?.checkpoint;
  expect(checkpoint?.configurationSha256).toMatch(/^[a-f0-9]{64}$/u);
  return checkpoint!.configurationSha256!;
}

class FixtureScriptAnalysisRunner implements BatchAgentRunner {
  resolveCalls = 0;
  runCalls = 0;
  executionFingerprint = "7".repeat(64);
  model = "gpt-fixture";
  adapterVersion = "narration-fixture-v1";
  legacyArtifactResume?: { priorAdapterVersions: readonly string[] };

  async cancel(_runId: string): Promise<boolean> {
    return false;
  }

  async resolve(_request: BatchAgentResolveRequest) {
    this.resolveCalls += 1;
    return {
      kind: "codex" as const,
      installationId: "cli_installation_codex_narration_fixture",
      version: "1.0.0",
      model: this.model,
      adapterVersion: this.adapterVersion,
      executionFingerprint: this.executionFingerprint,
      ...(this.legacyArtifactResume === undefined
        ? {}
        : { legacyArtifactResume: this.legacyArtifactResume }),
      executablePath: "/fixture/codex",
    };
  }

  async run(request: BatchAgentRunRequest) {
    this.runCalls += 1;
    const units = request.structure.sections.map((section, index) => ({
      id: `narration_unit_${index + 1}`,
      text: section.content,
      kind: "sentence" as const,
      sourceSpan: section.sourceSpan,
    }));
    return {
      structuredOutput: {
        schemaVersion: 2 as const,
        sourceId: request.source.id,
        sourceSha256: request.source.sha256,
        agentRunId: request.runId,
        sections: request.structure.sections,
        narrationText: request.structure.narrationText,
        narrationUnits: units,
        storyBeats: request.structure.sections.map((section, index) => ({
          id: `story_beat_${index + 1}`,
          summary: section.content.slice(0, 24),
          kind: "setup" as const,
          sourceSpan: section.sourceSpan,
          importance: 0.8,
        })),
        boundaryCandidates: [
          {
            id: "boundary_1",
            afterNarrationUnitId: units.at(-1)!.id,
            storyCompleteness: 0.8,
            reason: "样例结尾完整",
            endsWithHook: false,
          },
        ],
        protagonistCandidates: [],
      },
    };
  }
}

class FailingAnalysisActivationProjectStore extends ProjectStore {
  failNextActivation = false;

  override async activateSourceAnalysis(
    ...args: Parameters<ProjectStore["activateSourceAnalysis"]>
  ): Promise<void> {
    if (this.failNextActivation) {
      this.failNextActivation = false;
      throw new Error("fixture activation failure");
    }
    await super.activateSourceAnalysis(...args);
  }
}

class FailNextSourceLoadProjectStore extends ProjectStore {
  failNextSourceLoadId: string | null = null;
  private nextInspection: {
    sourceId: string;
    snapshot: Awaited<ReturnType<ProjectStore["inspectSources"]>>;
  } | null = null;

  scheduleNextSourceLoadFailure(
    sourceId: string,
    snapshot: Awaited<ReturnType<ProjectStore["inspectSources"]>>,
  ): void {
    this.nextInspection = { sourceId, snapshot };
  }

  override async inspectSources(): Promise<
    Awaited<ReturnType<ProjectStore["inspectSources"]>>
  > {
    const scheduled = this.nextInspection;
    const snapshot =
      scheduled === null ? await super.inspectSources() : scheduled.snapshot;
    if (scheduled !== null) {
      const { sourceId } = scheduled;
      this.failNextSourceLoadId = sourceId;
      this.nextInspection = null;
      const source = snapshot.sources.find(({ id }) => id === sourceId);
      if (source === undefined) {
        throw new Error(
          "fixture source is unavailable for reordered inspection",
        );
      }
      const sources = [
        source,
        ...snapshot.sources.filter(({ id }) => id !== sourceId),
      ];
      const revalidationBySourceId = new Map(
        snapshot.analysisRevalidation.map((revalidation) => [
          revalidation.sourceId,
          revalidation,
        ]),
      );
      return {
        ...snapshot,
        sources,
        analysisRevalidation: sources.map(({ id }) =>
          revalidationBySourceId.get(id)!,
        ),
      };
    }
    return snapshot;
  }

  override async loadSourceScript(
    ...args: Parameters<ProjectStore["loadSourceScript"]>
  ): Promise<Awaited<ReturnType<ProjectStore["loadSourceScript"]>>> {
    if (args[0] === this.failNextSourceLoadId) {
      this.failNextSourceLoadId = null;
      throw new Error("fixture source load failure");
    }
    return super.loadSourceScript(...args);
  }
}

class FailingNarrationCheckpointProjectStore extends ProjectStore {
  failNextNarrationCheckpoint = false;

  override async updateNarrationCheckpoint(
    ...args: Parameters<ProjectStore["updateNarrationCheckpoint"]>
  ): Promise<void> {
    if (this.failNextNarrationCheckpoint) {
      this.failNextNarrationCheckpoint = false;
      throw new Error("fixture checkpoint write failure");
    }
    await super.updateNarrationCheckpoint(...args);
  }
}

class ThrowingAfterNarrationCheckpointProjectStore extends ProjectStore {
  loseNextNarrationCheckpointAcknowledgement = false;

  override async updateNarrationCheckpoint(
    ...args: Parameters<ProjectStore["updateNarrationCheckpoint"]>
  ): Promise<void> {
    await super.updateNarrationCheckpoint(...args);
    if (this.loseNextNarrationCheckpointAcknowledgement) {
      this.loseNextNarrationCheckpointAcknowledgement = false;
      throw new Error("fixture checkpoint acknowledgement loss");
    }
  }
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

function narrationTaskFixture(id: string, durationMilliseconds: number) {
  return {
    taskId: `task_${id}`,
    fileId: `file_${id}`,
    processingQueries: 0,
    artifact: {
      audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
      mediaType: "audio/mpeg" as const,
      durationMilliseconds,
      sampleRateHz: 32_000,
      channels: 1 as const,
      sentenceTimings: [
        {
          id: `sentence_${id}`,
          text: "山河仍在。",
          startMilliseconds: 0,
          endMilliseconds: durationMilliseconds - 1_000,
        },
      ],
    },
  };
}

class FailOnceDownloadNarrationAdapter implements NarrationAdapter {
  submissions = 0;
  downloads = 0;

  async preview(): Promise<never> {
    throw new Error("preview is not used during download recovery");
  }

  async submit() {
    this.submissions += 1;
    return { taskId: "task_existing_narration_output" };
  }

  async query(taskId: string) {
    return {
      taskId,
      status: "succeeded" as const,
      fileId: "file_existing_narration_output",
    };
  }

  async download(): Promise<NarrationDownloadedArtifact> {
    this.downloads += 1;
    if (this.downloads === 1) {
      throw new NarrationAdapterProblem("narration.artifact_invalid", false);
    }
    return {
      audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
      mediaType: "audio/mpeg",
      durationMilliseconds: 301_000,
      sampleRateHz: 32_000,
      channels: 1,
      sentenceTimings: [
        {
          id: "sentence_existing_narration_output",
          text: "山河仍在。",
          startMilliseconds: 0,
          endMilliseconds: 300_000,
        },
      ],
    };
  }
}

class ResumeOnlyNarrationAdapter implements NarrationAdapter {
  readonly queries: string[] = [];
  readonly downloads: string[] = [];

  constructor(private readonly artifact: NarrationDownloadedArtifact) {}

  async preview(): Promise<NarrationDownloadedArtifact> {
    throw new Error("preview is not used during recovery");
  }

  async submit(): Promise<never> {
    throw new Error("a persisted task must not be submitted twice");
  }

  async query(taskId: string) {
    this.queries.push(taskId);
    return {
      taskId,
      status: "succeeded" as const,
      fileId: "95157322514446",
    };
  }

  async download(fileId: string) {
    this.downloads.push(fileId);
    return this.artifact;
  }
}

class PreTaskRecoveryProblemOnQueryNarrationAdapter implements NarrationAdapter {
  submissions = 0;

  constructor(
    private readonly problemCode:
      | "narration.configuration_unavailable"
      | "narration.credentials_rejected"
      | "narration.credentials_unavailable",
  ) {}

  async preview(): Promise<never> {
    throw new Error("preview is not used by the pre-task recovery fixture");
  }

  async submit() {
    this.submissions += 1;
    return {
      taskId: `task_recorded_before_credential_rejection_${this.submissions}`,
    };
  }

  async query(): Promise<never> {
    throw new NarrationAdapterProblem(this.problemCode, false);
  }

  async download(): Promise<never> {
    throw new Error("download is not used after the pre-task recovery problem");
  }
}

class PreTaskFailureNarrationAdapter implements NarrationAdapter {
  submissions = 0;

  constructor(
    private readonly problemCode:
      "narration.configuration_unavailable" | "narration.credentials_rejected",
  ) {}

  async preview(): Promise<never> {
    throw new Error("preview is not used by the pre-task submission fixture");
  }

  async submit(): Promise<never> {
    this.submissions += 1;
    throw new NarrationAdapterProblem(this.problemCode, false);
  }

  async query(): Promise<never> {
    throw new Error("query is not reached before a provider task exists");
  }

  async download(): Promise<never> {
    throw new Error("download is not reached before a provider task exists");
  }
}

class ModelCorrectionNarrationAdapter implements NarrationAdapter {
  readonly submittedModels: string[] = [];

  async preview(): Promise<never> {
    throw new Error("preview is not used by the model-correction fixture");
  }

  async submit(request: NarrationSynthesisRequest) {
    this.submittedModels.push(request.model);
    if (request.model !== "speech-2.8-turbo") {
      throw new NarrationAdapterProblem("narration.provider_rejected", false);
    }
    return { taskId: "task_after_model_correction" };
  }

  async query(taskId: string) {
    return {
      taskId,
      status: "succeeded" as const,
      fileId: "file_after_model_correction",
    };
  }

  async download(): Promise<NarrationDownloadedArtifact> {
    return {
      audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
      mediaType: "audio/mpeg",
      durationMilliseconds: 301_000,
      sampleRateHz: 32_000,
      channels: 1,
      sentenceTimings: [
        {
          id: "sentence_after_model_correction",
          text: "山海重开。",
          startMilliseconds: 0,
          endMilliseconds: 300_000,
        },
      ],
    };
  }
}

class BlockingNarrationAdapter implements NarrationAdapter {
  submissions = 0;
  readonly generationSignals: AbortSignal[] = [];

  async preview(): Promise<NarrationDownloadedArtifact> {
    throw new Error("unused");
  }

  async submit(
    _request: Parameters<NarrationAdapter["submit"]>[0],
    options: Parameters<NarrationAdapter["submit"]>[1] = {},
  ) {
    this.submissions += 1;
    if (options.signal !== undefined) {
      this.generationSignals.push(options.signal);
    }
    return { taskId: `task_blocking_${this.submissions}` };
  }

  async query(taskId: string) {
    return { taskId, status: "processing" as const };
  }

  async download(): Promise<NarrationDownloadedArtifact> {
    throw new Error("unused");
  }
}

class BlockingDownloadNarrationAdapter implements NarrationAdapter {
  readonly downloadSignals: AbortSignal[] = [];

  async preview(): Promise<NarrationDownloadedArtifact> {
    throw new Error("preview is unused");
  }

  async submit() {
    return { taskId: "task_blocking_download_1" };
  }

  async query(taskId: string) {
    return {
      taskId,
      status: "succeeded" as const,
      fileId: "file_blocking_download_1",
    };
  }

  async download(
    _fileId: string,
    options: Parameters<NarrationAdapter["download"]>[1] = {},
  ): Promise<NarrationDownloadedArtifact> {
    const signal = options.signal;
    if (signal === undefined) {
      throw new Error("formal download must be cancellable");
    }
    this.downloadSignals.push(signal);
    return new Promise<NarrationDownloadedArtifact>((_resolve, reject) => {
      const abort = () => {
        signal.removeEventListener("abort", abort);
        reject(
          new NarrationAdapterProblem("narration.request_cancelled", true),
        );
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) {
        abort();
      }
    });
  }
}

class DictionaryRecordingNarrationAdapter implements NarrationAdapter {
  readonly previewRequests: NarrationSynthesisRequest[] = [];
  readonly submittedRequests: NarrationSynthesisRequest[] = [];

  async preview(
    request: NarrationSynthesisRequest,
  ): Promise<NarrationDownloadedArtifact> {
    this.previewRequests.push(structuredClone(request));
    return {
      audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
      mediaType: "audio/mpeg",
      durationMilliseconds: 1_000,
      sampleRateHz: 32_000,
      channels: 1,
      sentenceTimings: [],
    };
  }

  async submit(request: NarrationSynthesisRequest) {
    this.submittedRequests.push(structuredClone(request));
    return { taskId: `task_dictionary_${this.submittedRequests.length}` };
  }

  async query(taskId: string) {
    return { taskId, status: "processing" as const };
  }

  async download(): Promise<never> {
    throw new Error("download is not used by the dictionary fixture");
  }
}

class BlockingPreviewAdapter implements NarrationAdapter {
  previewSignal: AbortSignal | undefined;
  submissions = 0;

  async preview(
    _request: Parameters<NarrationAdapter["preview"]>[0],
    options: Parameters<NarrationAdapter["preview"]>[1] = {},
  ): Promise<NarrationDownloadedArtifact> {
    this.previewSignal = options.signal;
    return new Promise<NarrationDownloadedArtifact>((_resolve, reject) => {
      const abort = () => {
        options.signal?.removeEventListener("abort", abort);
        reject(
          new NarrationAdapterProblem("narration.request_cancelled", true),
        );
      };
      options.signal?.addEventListener("abort", abort, { once: true });
      if (options.signal?.aborted === true) {
        abort();
      }
    });
  }

  async submit() {
    this.submissions += 1;
    return { taskId: `task_after_preview_${this.submissions}` };
  }

  async query(taskId: string) {
    return { taskId, status: "processing" as const };
  }

  async download(): Promise<never> {
    throw new Error("download is not used by the preview cancellation fixture");
  }
}

class DeferredPreviewAdapter implements NarrationAdapter {
  previewStarted = false;
  previewSignal: AbortSignal | undefined;
  private resolvePreview:
    ((artifact: NarrationDownloadedArtifact) => void) | undefined;

  async preview(
    _request: Parameters<NarrationAdapter["preview"]>[0],
    options: Parameters<NarrationAdapter["preview"]>[1] = {},
  ): Promise<NarrationDownloadedArtifact> {
    this.previewStarted = true;
    this.previewSignal = options.signal;
    return new Promise<NarrationDownloadedArtifact>((resolve) => {
      this.resolvePreview = resolve;
    });
  }

  completePreview(): void {
    if (this.resolvePreview === undefined) {
      throw new Error("preview has not started");
    }
    this.resolvePreview({
      audioBytes: Uint8Array.from([0x49, 0x44, 0x33, 0x04]),
      mediaType: "audio/mpeg",
      durationMilliseconds: 1_000,
      sampleRateHz: 32_000,
      channels: 1,
      sentenceTimings: [],
    });
  }

  async submit(): Promise<never> {
    throw new Error("submit is not used by the stale preview fixture");
  }

  async query(): Promise<never> {
    throw new Error("query is not used by the stale preview fixture");
  }

  async download(): Promise<never> {
    throw new Error("download is not used by the stale preview fixture");
  }
}

function createTrackedProductionEngine(
  options: Parameters<typeof createProductionEngine>[0],
): ReturnType<typeof createProductionEngine> {
  const engine = createProductionEngine(options);
  engines.push(engine);
  return engine;
}

async function rewriteNarrationModel(
  packagePath: string,
  model: "speech-2.8-hd" | "speech-2.8-turbo",
): Promise<void> {
  const projectPath = join(packagePath, "project.json");
  const project = JSON.parse(await readFile(projectPath, "utf8")) as {
    narration: { model?: string };
    updatedAt: string;
  };
  project.narration.model = model;
  project.updatedAt = "2026-08-02T11:45:00.000Z";
  await writeFile(projectPath, `${JSON.stringify(project, null, 2)}\n`, "utf8");
}

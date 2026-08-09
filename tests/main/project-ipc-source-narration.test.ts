import { expect, test, vi } from "vitest";

import {
  ProductionProblem,
  type ProductionEngine
} from "../../src/engine/production-engine";
import { registerProjectIpc } from "../../src/main/project-ipc";

const electronBoundary = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  showOpenDialog: vi.fn()
}));

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [],
    getFocusedWindow: () => null
  },
  dialog: {
    showOpenDialog: electronBoundary.showOpenDialog
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      electronBoundary.handlers.set(channel, handler);
    })
  }
}));

vi.mock("../../src/main/trusted-ipc", () => ({
  isTrustedMainFrame: () => true
}));

test("the narration voice catalog IPC returns only the Production Engine projection", async () => {
  const catalog = {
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
    ],
  };
  const inspect = vi.fn().mockResolvedValue(catalog);
  const engine = {
    execute: vi.fn(),
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get(
    "project.narration-voice-catalog",
  );

  expect(handler).toBeDefined();
  await expect(handler!({})).resolves.toEqual({ ok: true, value: catalog });
  expect(inspect).toHaveBeenCalledWith({
    type: "project.narration_voice_catalog",
  });
});

test("the narration voice gender IPC accepts one exact cloned-voice assignment", async () => {
  const catalog = {
    voices: [
      {
        id: "my_clone_001",
        name: "my_clone_001",
        gender: "female",
        origin: "cloned",
      },
    ],
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue(catalog);
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get(
    "project.narration-voice-gender-assign",
  );

  expect(handler).toBeDefined();
  await expect(
    handler!({}, { voiceId: "my_clone_001", gender: "female" }),
  ).resolves.toEqual({ ok: true, value: catalog });
  expect(execute).toHaveBeenCalledWith({
    type: "project.narration_voice_gender.assign",
    commandId: expect.stringMatching(/^command_/u),
    input: { voiceId: "my_clone_001", gender: "female" },
  });
  expect(inspect).toHaveBeenCalledWith({
    type: "project.narration_voice_catalog",
  });

  await expect(
    handler!({}, {
      voiceId: "my_clone_001",
      gender: "female",
      provider: "must-not-cross",
    }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(execute).toHaveBeenCalledTimes(1);
});

test("the narration voice preview IPC generates one local asset and returns only an opaque playback handle", async () => {
  const reference = {
    voiceId: "Chinese (Mandarin)_Gentleman",
    relativePath: `sources/narration/voice-preview.${"b".repeat(64)}.mp3`,
    sha256: "b".repeat(64),
    mediaType: "audio/mpeg" as const,
    durationMilliseconds: 2_400,
    sampleRateHz: 32_000,
    channels: 1 as const,
  };
  const identity = {
    schemaVersion: 2,
    projectId: "project_fixture",
    packagePath: "/tmp/project_fixture.staticcomic",
    device: "1",
    inode: "2",
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const inspect = vi.fn(async (query: { type: string }) =>
    query.type === "project.runtime_identity" ? identity : reference,
  );
  const grant = vi.fn().mockResolvedValue({
    mediaType: "audio/mpeg",
    playbackUrl: "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    byteLength: 7,
  });
  const release = vi.fn();
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine, {
    narrationMediaGrants: { grant, release, revokeAll: vi.fn() },
  });
  const handler = electronBoundary.handlers.get(
    "project.narration-voice-preview",
  );
  const request = { voiceId: reference.voiceId };

  expect(handler).toBeDefined();
  await expect(handler!({}, request)).resolves.toEqual({
    ok: true,
    value: {
      voiceId: reference.voiceId,
      playbackUrl:
        "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      mediaType: "audio/mpeg",
      byteLength: 7,
      durationMilliseconds: 2_400,
    },
  });
  expect(execute).toHaveBeenCalledWith({
    type: "project.narration_voice_preview.generate",
    commandId: expect.stringMatching(/^command_/u),
    input: request,
  });
  expect(inspect).toHaveBeenCalledWith({
    type: "project.narration_voice_preview",
    input: request,
  });
  expect(grant).toHaveBeenCalledWith({
    projectIdentity: identity,
    relativePath: reference.relativePath,
    sha256: reference.sha256,
    mediaType: reference.mediaType,
  });

  await expect(
    handler!({}, { ...request, provider: "must-not-cross" }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(execute).toHaveBeenCalledTimes(1);
});

test("the narration retime IPC accepts only one exact lock-ready draft request", async () => {
  const narration = {
    sourceId: "source_fixture",
    status: "ready_to_lock",
    draftReview: { speedRatio: 1.15 },
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue(narration);
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.narration-retime");
  const request = {
    sourceId: "source_fixture",
    expectedGenerationId: "narration_generation_fixture",
    speedRatio: 1.15,
  };

  expect(handler).toBeDefined();
  await expect(handler!({}, request)).resolves.toEqual({
    ok: true,
    value: narration,
  });
  expect(execute).toHaveBeenCalledWith({
    type: "narration.draft.retime",
    commandId: expect.stringMatching(/^command_/u),
    input: request,
  });
  expect(inspect).toHaveBeenCalledWith({
    type: "source.narration",
    input: { sourceId: request.sourceId },
  });

  await expect(
    handler!({}, { ...request, provider: "must-not-cross" }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(execute).toHaveBeenCalledTimes(1);
});

test("the narration save IPC validates one portable command and returns the new Project revision", async () => {
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted"
  });
  const inspect = vi.fn().mockResolvedValue({
    revision: "b".repeat(64),
    sources: []
  });
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.narration-save");

  expect(handler).toBeDefined();
  const request = {
    sourceId: "source_fixture",
    narrationText: "人工确认的旁白。",
    expectedProjectRevision: "a".repeat(64),
    expectedSourceSha256: "c".repeat(64)
  };
  const result = await handler!({}, request);

  expect(execute).toHaveBeenCalledWith({
    type: "source.narration.save",
    commandId: expect.stringMatching(/^command_/u),
    input: request
  });
  expect(inspect).toHaveBeenCalledWith({ type: "project.sources" });
  expect(result).toEqual({
    ok: true,
    value: { revision: "b".repeat(64), sources: [] }
  });
});

test("the narration IPC queries and controls one Source through exact engine commands", async () => {
  const narration = {
    sourceId: "source_fixture",
    status: "ready",
    settings: {},
    estimatedDurationSeconds: 300,
    usedFallback: false,
    manualPaddingGap: null,
    master: null,
    problem: null,
    preview: { status: "idle" }
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted"
  });
  const inspect = vi.fn().mockResolvedValue(narration);
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);

  const base = {
    sourceId: "source_fixture",
    expectedSourceSha256: "a".repeat(64),
    voice: {
      id: "Chinese (Mandarin)_Gentleman",
      gender: "male" as const
    },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1
    },
    pronunciationDictionary: [
      { term: "韩立", pronunciation: "han2 li4" }
    ]
  };
  const calls = [
    ["source.narration", { sourceId: base.sourceId }],
    ["source.narration-preview", base],
    [
      "source.narration-generate",
      { ...base, confirmLockedMasterInvalidation: true }
    ],
    ["source.narration-cancel", { sourceId: base.sourceId }],
    [
      "source.narration-master-invalidate",
      {
        sourceId: base.sourceId,
        expectedProjectRevision: "b".repeat(64)
      }
    ],
    [
      "source.narration-lock",
      {
        sourceId: base.sourceId,
        expectedGenerationId: "narration_generation_fixture"
      }
    ]
  ] as const;

  for (const [channel, request] of calls) {
    const handler = electronBoundary.handlers.get(channel);
    expect(handler, channel).toBeDefined();
    await expect(handler!({}, request)).resolves.toEqual({
      ok: true,
      value: narration
    });
  }

  expect(execute.mock.calls.map(([command]) => command)).toEqual([
    {
      type: "narration.preview",
      commandId: expect.stringMatching(/^command_/u),
      input: base
    },
    {
      type: "narration.generate",
      commandId: expect.stringMatching(/^command_/u),
      input: { ...base, confirmLockedMasterInvalidation: true }
    },
    {
      type: "narration.cancel",
      commandId: expect.stringMatching(/^command_/u),
      input: { sourceId: base.sourceId }
    },
    {
      type: "narration.master.invalidate",
      commandId: expect.stringMatching(/^command_/u),
      input: {
        sourceId: base.sourceId,
        expectedProjectRevision: "b".repeat(64)
      }
    },
    {
      type: "narration.lock",
      commandId: expect.stringMatching(/^command_/u),
      input: {
        sourceId: base.sourceId,
        expectedGenerationId: "narration_generation_fixture"
      }
    }
  ]);
  expect(inspect).toHaveBeenCalledTimes(6);
  expect(inspect).toHaveBeenCalledWith({
    type: "source.narration",
    input: { sourceId: base.sourceId }
  });
});

test("the narration generation IPC forwards one exact uncertain submission confirmation", async () => {
  const narration = {
    sourceId: "source_fixture",
    status: "failed",
    problem: {
      code: "narration.submission_uncertain",
      retryable: false
    }
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted"
  });
  const inspect = vi.fn().mockResolvedValue(narration);
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.narration-generate");
  const request = {
    sourceId: "source_fixture",
    expectedSourceSha256: "a".repeat(64),
    voice: {
      id: "Chinese (Mandarin)_Gentleman",
      gender: "male" as const
    },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1
    },
    pronunciationDictionary: [
      { term: "韩立", pronunciation: "han2 li4" }
    ],
    confirmLockedMasterInvalidation: false,
    confirmedUncertainGenerationId:
      "narration_generation_uncertain_fixture"
  };

  await expect(handler!({}, request)).resolves.toEqual({
    ok: true,
    value: narration
  });
  expect(execute).toHaveBeenCalledWith({
    type: "narration.generate",
    commandId: expect.stringMatching(/^command_/u),
    input: request
  });
  expect(inspect).toHaveBeenCalledWith({
    type: "source.narration",
    input: { sourceId: request.sourceId }
  });
});

test.each([
  ["a non-string confirmation", true],
  [
    "an identifier without the narration generation prefix",
    "generation_fixture"
  ],
  [
    "an overlong narration generation identifier",
    `narration_generation_${"a".repeat(129)}`
  ],
  [
    "an identifier containing a forbidden separator",
    "narration_generation_bad/value"
  ]
] as const)(
  "the narration generation IPC rejects %s",
  async (_label, confirmedUncertainGenerationId) => {
    const execute = vi.fn();
    const inspect = vi.fn();
    const engine = {
      execute,
      inspect,
      events: vi.fn(),
      retryRecovery: vi.fn()
    } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
    registerProjectIpc(engine);
    const handler = electronBoundary.handlers.get(
      "source.narration-generate"
    );

    await expect(
      handler!({}, {
        sourceId: "source_fixture",
        expectedSourceSha256: "a".repeat(64),
        voice: {
          id: "Chinese (Mandarin)_Gentleman",
          gender: "male"
        },
        preferredCharactersPerMinute: 320,
        pausesSeconds: {
          intraSentence: 0.1,
          interSentence: 0.1,
          paragraph: 0.1
        },
        confirmLockedMasterInvalidation: false,
        confirmedUncertainGenerationId
      })
    ).resolves.toEqual({
      ok: false,
      problem: { code: "desktop.request_rejected" }
    });
    expect(execute).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  }
);

test("the narration generation IPC rejects an extra key alongside an uncertain submission confirmation", async () => {
  const execute = vi.fn();
  const inspect = vi.fn();
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.narration-generate");

  await expect(
    handler!({}, {
      sourceId: "source_fixture",
      expectedSourceSha256: "a".repeat(64),
      voice: {
        id: "Chinese (Mandarin)_Gentleman",
        gender: "male"
      },
      preferredCharactersPerMinute: 320,
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1
      },
      confirmLockedMasterInvalidation: false,
      confirmedUncertainGenerationId:
        "narration_generation_uncertain_fixture",
      provider: "must-not-cross"
    })
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" }
  });
  expect(execute).not.toHaveBeenCalled();
  expect(inspect).not.toHaveBeenCalled();
});

test("the narration IPC rejects malformed nested settings before calling the engine", async () => {
  const execute = vi.fn();
  const engine = {
    execute,
    inspect: vi.fn(),
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.narration-generate");

  const result = await handler!({}, {
    sourceId: "source_fixture",
    expectedSourceSha256: "a".repeat(64),
    voice: {
      id: "Chinese (Mandarin)_Gentleman",
      gender: "male",
      provider: "must-not-cross"
    },
    preferredCharactersPerMinute: 299,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1
    },
    confirmLockedMasterInvalidation: true
  });

  expect(result).toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" }
  });
  expect(execute).not.toHaveBeenCalled();
});

test.each([
  ["empty term", [{ term: "", pronunciation: "han2 li4" }]],
  ["untrimmed term", [{ term: " 韩立", pronunciation: "han2 li4" }]],
  ["term too long", [{ term: "韩".repeat(101), pronunciation: "han2" }]],
  ["pronunciation too long", [{ term: "韩立", pronunciation: "h".repeat(201) }]],
  ["slash protocol injection", [{ term: "韩立", pronunciation: "han2/li4" }]],
  ["control character", [{ term: "韩\u0000立", pronunciation: "han2 li4" }]],
  [
    "NFC duplicate term",
    [
      { term: "é", pronunciation: "e2" },
      { term: "e\u0301", pronunciation: "e4" }
    ]
  ],
  [
    "too many entries",
    Array.from({ length: 201 }, (_, index) => ({
      term: `词${index}`,
      pronunciation: `ci2 ${index}`
    }))
  ],
  [
    "extra entry key",
    [{ term: "韩立", pronunciation: "han2 li4", provider: "minimax" }]
  ]
] as const)("the narration IPC rejects an invalid pronunciation dictionary: %s", async (_label, pronunciationDictionary) => {
  const execute = vi.fn();
  const engine = {
    execute,
    inspect: vi.fn(),
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.narration-preview");

  await expect(handler!({}, {
    sourceId: "source_fixture",
    expectedSourceSha256: "a".repeat(64),
    voice: {
      id: "Chinese (Mandarin)_Gentleman",
      gender: "male"
    },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1
    },
    pronunciationDictionary
  })).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" }
  });
  expect(execute).not.toHaveBeenCalled();
});

test("the preview audio IPC returns only cloned media bytes from the engine query", async () => {
  const audio = {
    mediaType: "audio/mpeg" as const,
    audioBytes: Uint8Array.from([0x49, 0x44, 0x33])
  };
  const inspect = vi.fn().mockResolvedValue(audio);
  const engine = {
    execute: vi.fn(),
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get(
    "source.narration-preview-audio"
  );

  await expect(
    handler!({}, { sourceId: "source_fixture" })
  ).resolves.toEqual({ ok: true, value: audio });
  expect(inspect).toHaveBeenCalledWith({
    type: "source.narration.preview_audio",
    input: { sourceId: "source_fixture" }
  });
});

test("the narration draft audio IPC grants an opaque playback URL without returning Project paths or bytes", async () => {
  const reference = {
    mediaType: "audio/mpeg" as const,
    relativePath:
      "sources/narration/narration_generation_fixture.audio.mp3",
    sha256: "b".repeat(64)
  };
  const identity = {
    schemaVersion: 2,
    projectId: "project_fixture",
    packagePath: "/tmp/project_fixture.staticcomic",
    device: "1",
    inode: "2"
  };
  const inspect = vi.fn(async (query: { type: string }) =>
    query.type === "project.runtime_identity" ? identity : reference
  );
  const grant = vi.fn().mockResolvedValue({
    mediaType: "audio/mpeg",
    playbackUrl: "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    byteLength: 4
  });
  const release = vi.fn();
  const engine = {
    execute: vi.fn(),
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine, {
    narrationMediaGrants: { grant, release, revokeAll: vi.fn() }
  });
  const handler = electronBoundary.handlers.get(
    "source.narration-draft-audio"
  );

  const request = {
    sourceId: "source_fixture",
    generationId: "narration_generation_fixture"
  };
  await expect(handler!({}, request)).resolves.toEqual({
    ok: true,
    value: {
      mediaType: "audio/mpeg",
      playbackUrl: "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      byteLength: 4
    }
  });
  expect(JSON.stringify(await handler!({}, request))).not.toMatch(
    /audioBytes|project_fixture\.staticcomic|sources\/narration/u
  );
  expect(inspect).toHaveBeenCalledWith({ type: "project.runtime_identity" });
  expect(inspect).toHaveBeenCalledWith({
    type: "source.narration.draft_audio",
    input: request
  });
  expect(grant).toHaveBeenCalledWith({
    projectIdentity: identity,
    relativePath: reference.relativePath,
    sha256: reference.sha256,
    mediaType: reference.mediaType
  });

  const releaseHandler = electronBoundary.handlers.get(
    "source.narration-audio-release"
  );
  await expect(
    releaseHandler!({}, {
      playbackUrl: "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    })
  ).resolves.toEqual({ ok: true, value: null });
  expect(release).toHaveBeenCalledWith(
    "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  );
});

test.each([
  [
    "extra key",
    {
      sourceId: "source_fixture",
      generationId: "narration_generation_fixture",
      provider: "must-not-cross"
    }
  ],
  [
    "invalid Source identifier",
    {
      sourceId: "../source_fixture",
      generationId: "narration_generation_fixture"
    }
  ],
  [
    "invalid generation identifier",
    { sourceId: "source_fixture", generationId: "generation_fixture" }
  ]
])("the narration draft audio IPC rejects an input with %s", async (_label, request) => {
  const inspect = vi.fn();
  const engine = {
    execute: vi.fn(),
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get(
    "source.narration-draft-audio"
  );

  await expect(handler!({}, request)).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" }
  });
  expect(inspect).not.toHaveBeenCalled();
});

test("the pronunciation lexicon IPC returns the current portable Project projection", async () => {
  const lexicon = {
    revision: "b".repeat(64),
    entries: [{ term: "韩立", pronunciation: "han2 li4" }]
  };
  const inspect = vi.fn().mockResolvedValue(lexicon);
  const engine = {
    execute: vi.fn(),
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get(
    "project.pronunciation-lexicon"
  );

  await expect(handler!({})).resolves.toEqual({ ok: true, value: lexicon });
  expect(inspect).toHaveBeenCalledWith({
    type: "project.pronunciation_lexicon"
  });
});

test("the pronunciation lexicon save IPC executes with optimistic concurrency and returns a fresh inspection", async () => {
  const saved = {
    revision: "b".repeat(64),
    entries: [{ term: "韩立", pronunciation: "han2 li4" }]
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted"
  });
  const inspect = vi.fn().mockResolvedValue(saved);
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get(
    "project.pronunciation-lexicon-save"
  );

  const request = {
    expectedProjectRevision: "a".repeat(64),
    entries: saved.entries
  };
  await expect(handler!({}, request)).resolves.toEqual({
    ok: true,
    value: saved
  });
  expect(execute).toHaveBeenCalledWith({
    type: "project.pronunciation_lexicon.save",
    commandId: expect.stringMatching(/^command_/u),
    input: request
  });
  expect(inspect).toHaveBeenCalledWith({
    type: "project.pronunciation_lexicon"
  });
});

test.each([
  [
    "an invalid Project revision",
    {
      expectedProjectRevision: "A".repeat(64),
      entries: [{ term: "韩立", pronunciation: "han2 li4" }]
    }
  ],
  [
    "an extra outer key",
    {
      expectedProjectRevision: "a".repeat(64),
      entries: [{ term: "韩立", pronunciation: "han2 li4" }],
      provider: "must-not-cross"
    }
  ],
  [
    "an invalid dictionary entry",
    {
      expectedProjectRevision: "a".repeat(64),
      entries: [
        { term: "韩立", pronunciation: "han2 li4", provider: "minimax" }
      ]
    }
  ]
])("the pronunciation lexicon save IPC rejects %s", async (_label, request) => {
  const execute = vi.fn();
  const inspect = vi.fn();
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get(
    "project.pronunciation-lexicon-save"
  );

  await expect(handler!({}, request)).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" }
  });
  expect(execute).not.toHaveBeenCalled();
  expect(inspect).not.toHaveBeenCalled();
});

test("the pronunciation lexicon query rejects an unexpected payload", async () => {
  const inspect = vi.fn();
  const engine = {
    execute: vi.fn(),
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get(
    "project.pronunciation-lexicon"
  );

  await expect(handler!({}, {})).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" }
  });
  expect(inspect).not.toHaveBeenCalled();
});

test("the narration save IPC accepts only an explicit invalidation confirmation on retry", async () => {
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted"
  });
  const inspect = vi.fn().mockResolvedValue({
    revision: "b".repeat(64),
    sources: []
  });
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.narration-save");
  const request = {
    sourceId: "source_fixture",
    narrationText: "确认后保存的旁白。",
    expectedProjectRevision: "a".repeat(64),
    expectedSourceSha256: "c".repeat(64),
    confirmLockedMasterInvalidation: true
  };

  await expect(handler!({}, request)).resolves.toMatchObject({ ok: true });
  expect(execute).toHaveBeenCalledWith({
    type: "source.narration.save",
    commandId: expect.stringMatching(/^command_/u),
    input: request
  });
});

test("the source replacement IPC forwards an explicit locked-master invalidation confirmation", async () => {
  electronBoundary.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/tmp/replacement.txt"]
  });
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted"
  });
  const inspect = vi.fn().mockResolvedValue({
    revision: "b".repeat(64),
    sources: []
  });
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.choose-and-replace");

  const request = {
    sourceId: "source_fixture",
    expectedSourceSha256: "a".repeat(64),
    confirmLockedMasterInvalidation: true
  };
  await expect(handler!({}, request)).resolves.toMatchObject({ ok: true });
  expect(execute).toHaveBeenCalledWith({
    type: "source.replace",
    commandId: expect.stringMatching(/^command_/u),
    input: {
      sourceId: request.sourceId,
      sourcePath: "/tmp/replacement.txt",
      expectedSourceSha256: request.expectedSourceSha256,
      confirmLockedMasterInvalidation: true
    }
  });
});

test("the Script Analysis IPC preserves a non-retryable production problem", async () => {
  const execute = vi.fn().mockRejectedValue(
    new ProductionProblem(
      "script_analysis.resource_limit",
      "validator details must stay internal",
      { retryable: false }
    )
  );
  const inspect = vi.fn().mockResolvedValue({
    sourceId: "source_fixture",
    status: "ready",
    analysis: null,
    problem: null
  });
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.analysis-run");

  expect(handler).toBeDefined();
  const result = await handler!({}, {
    sourceId: "source_fixture",
    expectedSourceSha256: "a".repeat(64)
  });

  expect(result).toEqual({
    ok: false,
    problem: {
      code: "script_analysis.resource_limit",
      retryable: false
    }
  });
});

test("the Script Analysis IPC forwards only an explicit locked-master invalidation confirmation", async () => {
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted"
  });
  const inspect = vi.fn().mockResolvedValue({
    sourceId: "source_fixture",
    status: "complete",
    analysis: { agentRunId: "agent_run_fixture" },
    problem: null
  });
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.analysis-run");

  const confirmedRequest = {
    sourceId: "source_fixture",
    expectedSourceSha256: "a".repeat(64),
    confirmLockedMasterInvalidation: true
  };
  await expect(handler!({}, confirmedRequest)).resolves.toMatchObject({
    ok: true
  });
  expect(execute).toHaveBeenCalledWith({
    type: "production.run",
    commandId: expect.stringMatching(/^command_/u),
    input: {
      target: { kind: "script_analysis", sourceId: "source_fixture" },
      expectedSourceSha256: "a".repeat(64),
      confirmLockedMasterInvalidation: true
    }
  });

  execute.mockClear();
  await expect(
    handler!({}, {
      ...confirmedRequest,
      confirmLockedMasterInvalidation: "yes"
    })
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" }
  });
  expect(execute).not.toHaveBeenCalled();
});

test("the Script Analysis IPC forwards one resume intent and reports a resumed result", async () => {
  const expectedRunId = "agent_run_resume_fixture";
  const snapshot = {
    sourceId: "source_fixture",
    status: "complete",
    analysis: { agentRunId: expectedRunId },
    problem: null
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted"
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.analysis-run");
  const request = {
    sourceId: "source_fixture",
    expectedSourceSha256: "a".repeat(64),
    intent: { kind: "resume", expectedRunId } as const
  };

  await expect(handler!({}, request)).resolves.toEqual({
    ok: true,
    value: { snapshot, resultDisposition: "resumed" }
  });
  expect(execute).toHaveBeenCalledWith({
    type: "production.run",
    commandId: expect.stringMatching(/^command_/u),
    input: {
      target: { kind: "script_analysis", sourceId: "source_fixture" },
      expectedSourceSha256: "a".repeat(64),
      intent: { kind: "resume", expectedRunId }
    }
  });
});

test("the Script Analysis IPC accepts only exact start and retry intents", async () => {
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted"
  });
  const inspect = vi.fn().mockResolvedValue({
    sourceId: "source_fixture",
    status: "complete",
    analysis: { agentRunId: "agent_run_result_fixture" },
    problem: null
  });
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.analysis-run");
  const base = {
    sourceId: "source_fixture",
    expectedSourceSha256: "a".repeat(64)
  };
  const intents = [
    { kind: "start" },
    { kind: "retry", expectedRunId: "agent_run_retry_fixture" }
  ] as const;

  for (const intent of intents) {
    await expect(handler!({}, { ...base, intent })).resolves.toMatchObject({
      ok: true
    });
  }
  expect(
    execute.mock.calls.map(([command]) => command.input.intent)
  ).toEqual(intents);

  for (const intent of [
    { kind: "start", expectedRunId: "agent_run_unexpected" },
    { kind: "resume" },
    { kind: "retry", expectedRunId: "../../private" },
    { kind: "unknown" },
    {
      kind: "resume",
      expectedRunId: "agent_run_resume_fixture",
      provider: "must-not-cross"
    }
  ]) {
    await expect(handler!({}, { ...base, intent })).resolves.toEqual({
      ok: false,
      problem: { code: "desktop.request_rejected" }
    });
  }
  expect(execute).toHaveBeenCalledTimes(2);
});

test("the Script Analysis cancel IPC accepts only one run-bound request and returns the inspected snapshot", async () => {
  const snapshot = {
    sourceId: "source_fixture",
    status: "cancelled",
    analysis: null,
    problem: {
      code: "agent.batch_cancelled",
      messageKey: "script.analysis.cancelled",
      retryable: false
    }
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "command_fixture",
    status: "accepted"
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.analysis-cancel");
  const request = {
    sourceId: "source_fixture",
    expectedRunId: "agent_run_cancel_fixture"
  };

  expect(handler).toBeDefined();
  await expect(handler!({}, request)).resolves.toEqual({
    ok: true,
    value: snapshot
  });
  expect(execute).toHaveBeenCalledWith({
    type: "production.cancel",
    commandId: expect.stringMatching(/^command_/u),
    input: {
      target: { kind: "script_analysis", sourceId: "source_fixture" },
      expectedRunId: "agent_run_cancel_fixture"
    }
  });
  expect(inspect).toHaveBeenCalledWith({
    type: "source.analysis",
    input: { sourceId: "source_fixture" }
  });

  for (const malformed of [
    { ...request, provider: "must-not-cross" },
    { ...request, expectedRunId: "../../private" },
    { ...request, expectedRunId: "agent_run_fixture", sourceId: "source/../x" }
  ]) {
    await expect(handler!({}, malformed)).resolves.toEqual({
      ok: false,
      problem: { code: "desktop.request_rejected" }
    });
  }
  expect(execute).toHaveBeenCalledTimes(1);
});

test("the Script Analysis cancel IPC maps production failures into a DesktopResult", async () => {
  const execute = vi.fn().mockRejectedValue(
    new ProductionProblem(
      "script.analysis_not_running",
      "internal cancellation state must not cross IPC",
      { retryable: false }
    )
  );
  const inspect = vi.fn();
  const engine = {
    execute,
    inspect,
    events: vi.fn(),
    retryRecovery: vi.fn()
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
  registerProjectIpc(engine);
  const handler = electronBoundary.handlers.get("source.analysis-cancel");

  await expect(handler!({}, {
    sourceId: "source_fixture",
    expectedRunId: "agent_run_cancel_fixture"
  })).resolves.toEqual({
    ok: false,
    problem: {
      code: "script.analysis_not_running",
      retryable: false
    }
  });
  expect(inspect).not.toHaveBeenCalled();
});

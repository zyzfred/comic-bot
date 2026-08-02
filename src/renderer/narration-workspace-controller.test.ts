import { expect, test, vi } from "vitest";

import type { DesktopResult } from "../shared/desktop-api";
import type { SourceNarrationSnapshot } from "../shared/narration-production-contract";
import {
  NarrationDraftAudioLoader,
  canReuseNarrationInvalidationConfirmation,
  clearNarrationPreview,
  currentNarrationProjectRevision,
  isNarrationOperationContextCurrent,
  isNarrationEventForSource,
  narrationDraftAudioRequestFor,
  narrationGenerationRequestFor,
  narrationGenerationDesktopRequestFor,
  narrationPreviewMatchesWorkspaceSettings,
  narrationSnapshotWithProblem,
  narrationSnapshotForWorkspaceSettings,
  narrationWorkspaceSettingsCacheForProject,
  narrationWorkspaceSettingsFor,
  mountNarrationDraftAudioLoader,
  runNarrationActionAfterLexiconPersistence,
  runDesktopCommandWithNarrationConfirmation,
  runNarrationSettingsChange,
} from "./narration-workspace-controller";

test.each([
  "narration.checkpoint_invalid",
  "narration.submission_uncertain",
])("a persisted submission safety problem %s cannot be hidden by a transient problem", (code) => {
  const failedSnapshot: SourceNarrationSnapshot = {
    ...snapshot,
    status: "failed",
    problem: {
      code,
      retryable: false,
    },
  };

  expect(narrationSnapshotWithProblem(failedSnapshot, code)).toBe(
    failedSnapshot,
  );
  expect(
    narrationSnapshotWithProblem(failedSnapshot, "narration.reload_failed"),
  ).toBe(failedSnapshot);
});

test("narration commands use the latest Source projection revision instead of the Project-open revision", () => {
  expect(
    currentNarrationProjectRevision("a".repeat(64), "b".repeat(64)),
  ).toBe("b".repeat(64));
  expect(currentNarrationProjectRevision("a".repeat(64), null)).toBe(
    "a".repeat(64),
  );
});

test("a late narration operation cannot update a different Source or Project revision", () => {
  const started = {
    projectRevision: "a".repeat(64),
    sourceId: "source_first",
  };

  expect(isNarrationOperationContextCurrent(started, started)).toBe(true);
  expect(
    isNarrationOperationContextCurrent(started, {
      ...started,
      sourceId: "source_second",
    }),
  ).toBe(false);
  expect(
    isNarrationOperationContextCurrent(started, {
      ...started,
      projectRevision: "b".repeat(64),
    }),
  ).toBe(false);
});

const snapshot: SourceNarrationSnapshot = {
  sourceId: "source_fixture",
  status: "ready_to_lock",
  preTaskResubmissionAllowed: false,
  preTaskConfigurationCorrectionAllowed: false,
  existingDownloadRetryAllowed: false,
  draftReview: null,
  pronunciationDictionary: [
    { term: "掌天瓶", pronunciation: "zhang3 tian1 ping2" },
  ],
  settings: {
    provider: "minimax",
    model: "speech-fixture",
    voice: {
      id: "Chinese (Mandarin)_Gentleman",
      gender: "male",
    },
    preferredCharactersPerMinute: 320,
    charactersPerMinute: 300,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    pronunciationDictionary: [
      { term: "韩立", pronunciation: "han2 li4" },
    ],
    audio: {
      format: "mp3",
      mediaType: "audio/mpeg",
      sampleRateHz: 32_000,
      bitrateBitsPerSecond: 128_000,
      channels: 1,
    },
  },
  estimatedDurationSeconds: 310,
  usedFallback: true,
  manualPaddingGap: null,
  master: null,
  problem: null,
  preview: { status: "idle" },
};

test("confirmed narration settings survive revision changes but never cross Projects", () => {
  const confirmedSettings = {
    ...narrationWorkspaceSettingsFor(snapshot),
    voiceId: "Chinese (Mandarin)_Mature_Woman",
    voiceGender: "female" as const,
    preferredCharactersPerMinute: 360,
  };
  const cache = {
    projectId: "project_first",
    settingsBySource: { source_fixture: confirmedSettings },
  };

  expect(
    narrationWorkspaceSettingsCacheForProject(cache, {
      projectId: "project_first",
      projectRevision: "b".repeat(64),
    }),
  ).toBe(cache);
  expect(
    narrationWorkspaceSettingsCacheForProject(cache, {
      projectId: "project_second",
      projectRevision: "c".repeat(64),
    }),
  ).toEqual({ projectId: "project_second", settingsBySource: {} });
});

test("formal draft audio belongs only to its exact generation and every playback grant is released", async () => {
  let resolveFirst!: (result: DesktopResult<{
    mediaType: "audio/mpeg";
    playbackUrl: string;
    byteLength: number;
  }>) => void;
  const firstResult = new Promise<DesktopResult<{
    mediaType: "audio/mpeg";
    playbackUrl: string;
    byteLength: number;
  }>>((resolve) => {
    resolveFirst = resolve;
  });
  const getAudio = vi
    .fn()
    .mockReturnValueOnce(firstResult)
    .mockResolvedValueOnce({
      ok: true,
      value: {
        mediaType: "audio/mpeg",
        playbackUrl: "static-comic-media://audio/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        byteLength: 3,
      },
    });
  const releaseAudio = vi.fn();
  const presentedUrls: Array<string | null> = [];
  const problems: string[] = [];
  const loader = new NarrationDraftAudioLoader({
    getAudio,
    releaseAudio,
    presentUrl: (url) => presentedUrls.push(url),
    reportProblem: (code) => problems.push(code),
  });
  let firstGenerationIsCurrent = true;

  const staleLoad = loader.load(
    {
      sourceId: "source_first",
      generationId: "narration_generation_first",
    },
    () => firstGenerationIsCurrent,
  );
  firstGenerationIsCurrent = false;
  resolveFirst({
    ok: true,
    value: {
      mediaType: "audio/mpeg",
      playbackUrl: "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      byteLength: 3,
    },
  });
  await staleLoad;

  expect(releaseAudio).toHaveBeenCalledWith(
    "static-comic-media://audio/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  );
  expect(problems).toEqual([]);

  await loader.load(
    {
      sourceId: "source_second",
      generationId: "narration_generation_second",
    },
    () => true,
  );
  expect(getAudio).toHaveBeenLastCalledWith({
    sourceId: "source_second",
    generationId: "narration_generation_second",
  });
  expect(presentedUrls.at(-1)).toBe(
    "static-comic-media://audio/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  );

  loader.dispose();
  expect(releaseAudio).toHaveBeenLastCalledWith(
    "static-comic-media://audio/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  );
});

test("even tiny compressed formal audio is never expanded into PCM in Renderer", async () => {
  const fetchAudio = vi.fn();
  vi.stubGlobal("fetch", fetchAudio);
  const presentedUrls: Array<string | null> = [];
  const loader = new NarrationDraftAudioLoader({
    getAudio: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        mediaType: "audio/mpeg",
        playbackUrl: "static-comic-media://audio/cccccccccccccccccccccccccccccccc",
        byteLength: 1,
      },
    }),
    releaseAudio: vi.fn(),
    presentUrl: (url) => presentedUrls.push(url),
    reportProblem: vi.fn(),
  });

  try {
    await loader.load(
      {
        sourceId: "source_fixture",
        generationId: "narration_generation_verified_audio",
      },
      () => true,
    );
    expect(presentedUrls.at(-1)).toBe(
      "static-comic-media://audio/cccccccccccccccccccccccccccccccc",
    );
    expect(fetchAudio).not.toHaveBeenCalled();
  } finally {
    loader.dispose();
    vi.unstubAllGlobals();
  }
});

test("StrictMode effect replay mounts a fresh formal-audio loader", async () => {
  const presentedUrls: Array<string | null> = [];
  const target: { current: NarrationDraftAudioLoader | null } = {
    current: null,
  };
  const dependencies = {
    getAudio: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        mediaType: "audio/mpeg" as const,
        playbackUrl: "static-comic-media://audio/dddddddddddddddddddddddddddddddd",
        byteLength: 3,
      },
    }),
    releaseAudio: vi.fn(),
    presentUrl: (url: string | null) => presentedUrls.push(url),
    reportProblem: vi.fn(),
  };

  const cleanupFirstSetup = mountNarrationDraftAudioLoader(
    target,
    dependencies,
  );
  const firstLoader = target.current;
  cleanupFirstSetup();
  expect(target.current).toBeNull();

  const cleanupSecondSetup = mountNarrationDraftAudioLoader(
    target,
    dependencies,
  );
  expect(target.current).not.toBe(firstLoader);
  await target.current!.load(
    {
      sourceId: "source_after_strict_replay",
      generationId: "narration_generation_after_strict_replay",
    },
    () => true,
  );

  expect(presentedUrls.at(-1)).toBe(
    "static-comic-media://audio/dddddddddddddddddddddddddddddddd",
  );
  cleanupSecondSetup();
  expect(dependencies.releaseAudio).toHaveBeenCalledExactlyOnceWith(
    "static-comic-media://audio/dddddddddddddddddddddddddddddddd",
  );
});

test("a failed project lexicon save blocks the paid narration action and keeps the edited entries", async () => {
  const editedEntries = [
    { term: "掌天瓶", pronunciation: "zhang3 tian1 ping2" },
  ];
  const save = vi.fn().mockResolvedValue({
    ok: false,
    problem: { code: "pronunciation_lexicon.revision_conflict" },
  });
  const paidNarrationAction = vi.fn();

  await expect(
    runNarrationActionAfterLexiconPersistence(
      {
        expectedProjectRevision: "a".repeat(64),
        entries: editedEntries,
      },
      [],
      save,
      paidNarrationAction,
    ),
  ).resolves.toEqual({
    ready: false,
    problem: { code: "pronunciation_lexicon.revision_conflict" },
  });
  expect(save).toHaveBeenCalledWith({
    expectedProjectRevision: "a".repeat(64),
    entries: editedEntries,
  });
  expect(paidNarrationAction).not.toHaveBeenCalled();
  expect(editedEntries).toEqual([
    { term: "掌天瓶", pronunciation: "zhang3 tian1 ping2" },
  ]);
});

test("a successful lexicon save publishes its new Project revision even after the Source switches", async () => {
  let resolveSave!: (
    result: DesktopResult<{
      revision: string;
      entries: Array<{ term: string; pronunciation: string }>;
    }>,
  ) => void;
  const save = vi.fn().mockReturnValue(
    new Promise((resolve) => {
      resolveSave = resolve;
    }),
  );
  let sourceIsCurrent = true;
  let effectiveRevision = "a".repeat(64);
  const projectStateChanged = vi.fn();
  const action = vi.fn().mockImplementation(async () => ({
    stale: !sourceIsCurrent,
  }));

  const pending = runNarrationActionAfterLexiconPersistence(
    {
      expectedProjectRevision: effectiveRevision,
      entries: [{ term: "韩立", pronunciation: "han2 li4" }],
    },
    [],
    save,
    action,
    (lexicon, saved) => {
      if (saved) {
        effectiveRevision = lexicon.revision;
        projectStateChanged();
      }
    },
  );
  sourceIsCurrent = false;
  resolveSave({
    ok: true,
    value: {
      revision: "b".repeat(64),
      entries: [{ term: "韩立", pronunciation: "han2 li4" }],
    },
  });

  await expect(pending).resolves.toMatchObject({
    ready: true,
    saved: true,
    actionResult: { stale: true },
  });
  expect(effectiveRevision).toBe("b".repeat(64));
  expect(projectStateChanged).toHaveBeenCalledOnce();
  expect(action).toHaveBeenCalledAfter(projectStateChanged);
});

test("fallback output keeps the editable preferred rate while adopting persisted voice and pauses", () => {
  expect(narrationWorkspaceSettingsFor(snapshot)).toEqual({
    voiceId: "Chinese (Mandarin)_Gentleman",
    voiceGender: "male",
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    pronunciationDictionary: [
      { term: "掌天瓶", pronunciation: "zhang3 tian1 ping2" },
    ],
  });
  expect(
    narrationWorkspaceSettingsFor({
      ...snapshot,
      usedFallback: false,
      settings: {
        ...snapshot.settings,
        preferredCharactersPerMinute: 360,
        charactersPerMinute: 360,
      },
    }).preferredCharactersPerMinute,
  ).toBe(360);
});

test("preview and generation share a request that carries structured pronunciation entries", () => {
  const pronunciationDictionary = [
    { term: "韩立", pronunciation: "han2 li4" },
    { term: "掌天瓶", pronunciation: "zhang3 tian1 ping2" },
  ];
  const request = narrationGenerationRequestFor(
    { id: "source_fixture", sha256: "a".repeat(64) },
    {
      voiceId: "Chinese (Mandarin)_Gentleman",
      voiceGender: "male",
      preferredCharactersPerMinute: 320,
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
      pronunciationDictionary,
    },
  );

  expect(request).toEqual({
    sourceId: "source_fixture",
    expectedSourceSha256: "a".repeat(64),
    voice: {
      id: "Chinese (Mandarin)_Gentleman",
      gender: "male",
    },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    pronunciationDictionary,
  });
  expect(request?.pronunciationDictionary).not.toBe(pronunciationDictionary);
  expect(request?.pronunciationDictionary?.[0]).not.toBe(
    pronunciationDictionary[0],
  );
});

test("changing local narration settings discards audio generated from the previous settings", () => {
  const ready = {
    ...snapshot,
    preview: {
      status: "ready" as const,
      mediaType: "audio/mpeg",
      durationMilliseconds: 9_000,
    },
  };

  expect(clearNarrationPreview(ready)).toEqual({
    ...ready,
    preview: { status: "idle" },
  });
  expect(ready.preview.status).toBe("ready");
  expect(clearNarrationPreview(null)).toBeNull();
});

test("a confirmed locked-master settings change commits only after immediate domain invalidation", async () => {
  const nextSettings = {
    ...narrationWorkspaceSettingsFor(snapshot),
    preferredCharactersPerMinute: 360,
  };
  const invalidatedSnapshot = {
    ...snapshot,
    status: "stale" as const,
    master: null,
  };
  const order: string[] = [];
  const invalidate = vi.fn(
    async (): Promise<DesktopResult<SourceNarrationSnapshot>> => {
      order.push("invalidate");
      return { ok: true, value: invalidatedSnapshot };
    },
  );
  const refreshedProjectState = {
    revision: "b".repeat(64),
    sources: [],
  };
  const reload = vi.fn(async () => {
    order.push("reload");
    return refreshedProjectState;
  });
  const commit = vi.fn(() => order.push("commit"));
  const request = {
    sourceId: "source_fixture",
    expectedProjectRevision: "a".repeat(64),
  };

  await expect(
    runNarrationSettingsChange(
      nextSettings,
      request,
      invalidate,
      reload,
      commit,
    ),
  ).resolves.toBeNull();
  expect(order).toEqual(["invalidate", "reload", "commit"]);
  expect(commit).toHaveBeenCalledWith(
    nextSettings,
    invalidatedSnapshot,
    refreshedProjectState,
  );

  commit.mockClear();
  reload.mockClear();
  invalidate.mockResolvedValueOnce({
    ok: false,
    problem: { code: "narration.invalidation_failed" },
  });
  await expect(
    runNarrationSettingsChange(
      nextSettings,
      request,
      invalidate,
      reload,
      commit,
    ),
  ).resolves.toEqual({ code: "narration.invalidation_failed" });
  expect(reload).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();

  invalidate.mockClear();
  reload.mockClear();
  await expect(
    runNarrationSettingsChange(
      nextSettings,
      null,
      invalidate,
      reload,
      commit,
    ),
  ).resolves.toBeNull();
  expect(invalidate).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  expect(commit).toHaveBeenCalledWith(nextSettings, null, null);
});

test("a confirmed settings invalidation publishes its refreshed revision before the next command", async () => {
  const nextSettings = {
    ...narrationWorkspaceSettingsFor(snapshot),
    voiceId: "Chinese (Mandarin)_Mature_Woman",
    voiceGender: "female" as const,
  };
  const invalidatedSnapshot = {
    ...snapshot,
    status: "stale" as const,
    master: null,
  };
  let resolveReload!: (snapshot: {
    revision: string;
    sources: [];
  }) => void;
  const reload = vi.fn(
    () =>
      new Promise<{ revision: string; sources: [] }>((resolve) => {
        resolveReload = resolve;
      }),
  );
  const commit = vi.fn(
    (
      _settings,
      _snapshot,
      projectSources: { revision: string } | null,
    ) => {
      effectiveRevision = projectSources?.revision ?? effectiveRevision;
    },
  );
  const nextCommand = vi.fn();
  let effectiveRevision = "a".repeat(64);

  const pending = runNarrationSettingsChange(
    nextSettings,
    {
      sourceId: "source_fixture",
      expectedProjectRevision: effectiveRevision,
    },
    vi.fn().mockResolvedValue({ ok: true, value: invalidatedSnapshot }),
    reload,
    commit,
  );
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(commit).not.toHaveBeenCalled();

  resolveReload({ revision: "b".repeat(64), sources: [] });
  await expect(pending).resolves.toBeNull();
  await nextCommand({ expectedProjectRevision: effectiveRevision });

  expect(commit).toHaveBeenCalledWith(
    nextSettings,
    invalidatedSnapshot,
    { revision: "b".repeat(64), sources: [] },
  );
  expect(nextCommand).toHaveBeenCalledWith({
    expectedProjectRevision: "b".repeat(64),
  });
});

test("a successful domain invalidation commits its result but requires reload when revision refresh fails", async () => {
  const nextSettings = narrationWorkspaceSettingsFor(snapshot);
  const invalidatedSnapshot = {
    ...snapshot,
    status: "stale" as const,
    master: null,
  };
  const commit = vi.fn();

  await expect(
    runNarrationSettingsChange(
      nextSettings,
      {
        sourceId: "source_fixture",
        expectedProjectRevision: "a".repeat(64),
      },
      vi.fn().mockResolvedValue({
        ok: true,
        value: invalidatedSnapshot,
      }),
      vi.fn().mockResolvedValue(null),
      commit,
    ),
  ).resolves.toEqual({ code: "narration.project_reload_required" });
  expect(commit).toHaveBeenCalledWith(
    nextSettings,
    invalidatedSnapshot,
    null,
  );
});

test("a persisted preview is visible only beside the exact settings that generated it", () => {
  const local = {
    ...narrationWorkspaceSettingsFor(snapshot),
    pronunciationDictionary: (
      snapshot.settings.pronunciationDictionary ?? []
    ).map((entry) => ({ ...entry })),
  };

  expect(
    narrationPreviewMatchesWorkspaceSettings(snapshot.settings, local),
  ).toBe(true);
  expect(
    narrationPreviewMatchesWorkspaceSettings(snapshot.settings, {
      ...local,
      voiceId: "Chinese (Mandarin)_Mature_Woman",
      voiceGender: "female",
    }),
  ).toBe(false);
  expect(
    narrationPreviewMatchesWorkspaceSettings(snapshot.settings, {
      ...local,
      pronunciationDictionary: [
        { term: "韩立", pronunciation: "han2 li3" },
      ],
    }),
  ).toBe(false);
  expect(
    narrationSnapshotForWorkspaceSettings(
      {
        ...snapshot,
        preview: { status: "ready", settings: snapshot.settings },
      },
      { ...local, preferredCharactersPerMinute: 450 },
    ).preview,
  ).toEqual({ status: "idle" });
});

test("formal audio is requested for the exact review generation and remains playable after lock", () => {
  const reviewSnapshot: SourceNarrationSnapshot = {
    ...snapshot,
    draftReview: {
      generationId: "narration_generation_review_fixture",
      durationFrames: 300,
      mediaType: "audio/mpeg",
      timingSegments: [
        {
          id: "narration_timing_review_fixture",
          text: "确认正式旁白。",
          startFrame: 0,
          endFrame: 300,
        },
      ],
    },
  };

  expect(narrationDraftAudioRequestFor(reviewSnapshot)).toEqual({
    sourceId: "source_fixture",
    generationId: "narration_generation_review_fixture",
  });
  expect(
    narrationDraftAudioRequestFor({ ...reviewSnapshot, draftReview: null }),
  ).toBeNull();
  expect(
    narrationDraftAudioRequestFor({
      ...reviewSnapshot,
      status: "locked",
      generationId: "narration_generation_review_fixture",
      draftReview: null,
      master: { audio: { path: "kept-private" } } as never,
    }),
  ).toEqual({
    sourceId: "source_fixture",
    generationId: "narration_generation_review_fixture",
  });
});

test("only narration events for the selected Source request a fresh snapshot", () => {
  expect(
    isNarrationEventForSource(
      {
        cursor: 1,
        type: "narration.generation.processing",
        projectId: "project_fixture",
        sourceId: "source_fixture",
        occurredAt: "2026-07-28T00:00:00.000Z",
      },
      "source_fixture",
    ),
  ).toBe(true);
  expect(
    isNarrationEventForSource(
      {
        cursor: 2,
        type: "source.narration.saved",
        projectId: "project_fixture",
        sourceId: "source_fixture",
        occurredAt: "2026-07-28T00:00:01.000Z",
      },
      "source_fixture",
    ),
  ).toBe(true);
  expect(
    isNarrationEventForSource(
      {
        cursor: 3,
        type: "script.analysis.completed",
        projectId: "project_fixture",
        sourceId: "source_fixture",
        occurredAt: "2026-07-28T00:00:02.000Z",
      },
      "source_fixture",
    ),
  ).toBe(true);
  expect(
    isNarrationEventForSource(
      {
        cursor: 4,
        type: "source.replaced",
        projectId: "project_fixture",
        sourceId: "source_fixture",
        occurredAt: "2026-07-28T00:00:03.000Z",
      },
      "source_fixture",
    ),
  ).toBe(true);
  expect(
    isNarrationEventForSource(
      {
        cursor: 5,
        type: "script.analysis.progress",
        projectId: "project_fixture",
        sourceId: "source_fixture",
        occurredAt: "2026-07-28T00:00:04.000Z",
      },
      "source_fixture",
    ),
  ).toBe(false);
  expect(
    isNarrationEventForSource(
      {
        cursor: 6,
        type: "narration.master.locked",
        projectId: "project_fixture",
        sourceId: "source_other",
        occurredAt: "2026-07-28T00:00:05.000Z",
      },
      "source_fixture",
    ),
  ).toBe(false);
});

test("a settings confirmation can authorize its generation but never a different destructive intent", () => {
  expect(
    canReuseNarrationInvalidationConfirmation("settings", "settings"),
  ).toBe(true);
  expect(
    canReuseNarrationInvalidationConfirmation("settings", "generate"),
  ).toBe(true);
  expect(
    canReuseNarrationInvalidationConfirmation("settings", "retry"),
  ).toBe(true);
  expect(
    canReuseNarrationInvalidationConfirmation("settings", "spoken_text"),
  ).toBe(false);
  expect(
    canReuseNarrationInvalidationConfirmation("settings", "replace_source"),
  ).toBe(false);
  expect(
    canReuseNarrationInvalidationConfirmation("spoken_text", "generate"),
  ).toBe(false);
});

test("a confirmation-required command asks once and resends exactly once with approval", async () => {
  const rejected: DesktopResult<{ status: string }> = {
    ok: false,
    problem: { code: "narration.confirmation_required" },
  };
  const accepted: DesktopResult<{ status: string }> = {
    ok: true,
    value: { status: "submitting" },
  };
  const invoke = vi.fn()
    .mockResolvedValueOnce(rejected)
    .mockResolvedValueOnce(accepted);
  const confirm = vi.fn().mockResolvedValue(true);

  await expect(
    runDesktopCommandWithNarrationConfirmation(
      invoke,
      false,
      "generate",
      confirm,
    ),
  ).resolves.toEqual({ result: accepted, usedConfirmation: true });
  expect(invoke.mock.calls).toEqual([[false], [true]]);
  expect(confirm).toHaveBeenCalledOnce();

  invoke.mockClear();
  confirm.mockResolvedValue(false);
  invoke.mockResolvedValue(rejected);
  await expect(
    runDesktopCommandWithNarrationConfirmation(
      invoke,
      false,
      "spoken_text",
      confirm,
    ),
  ).resolves.toEqual({ result: rejected, usedConfirmation: false });
  expect(invoke).toHaveBeenCalledOnce();
});

test("an uncertain submission retry carries its exact generation confirmation once", async () => {
  const accepted: DesktopResult<{ status: string }> = {
    ok: true,
    value: { status: "submitting" },
  };
  const invoke = vi.fn().mockResolvedValue(accepted);
  const confirmLockedMasterInvalidation = vi.fn().mockResolvedValue(true);
  const generationId = "narration_generation_uncertain_controller";

  await expect(
    runDesktopCommandWithNarrationConfirmation(
      invoke,
      false,
      "retry",
      confirmLockedMasterInvalidation,
      generationId,
    ),
  ).resolves.toEqual({ result: accepted, usedConfirmation: false });

  expect(invoke.mock.calls).toEqual([[false, generationId]]);
  expect(confirmLockedMasterInvalidation).not.toHaveBeenCalled();
});

test("the paid narration desktop request includes only an explicitly confirmed uncertain generation", () => {
  const base = {
    sourceId: "source_fixture",
    expectedSourceSha256: "a".repeat(64),
    voice: {
      id: "Chinese (Mandarin)_Gentleman",
      gender: "male" as const,
    },
    preferredCharactersPerMinute: 320,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
  };

  expect(narrationGenerationDesktopRequestFor(base, false)).toEqual({
    ...base,
    confirmLockedMasterInvalidation: false,
  });
  expect(
    narrationGenerationDesktopRequestFor(
      base,
      false,
      "narration_generation_uncertain_request",
    ),
  ).toEqual({
    ...base,
    confirmLockedMasterInvalidation: false,
    confirmedUncertainGenerationId:
      "narration_generation_uncertain_request",
  });
});

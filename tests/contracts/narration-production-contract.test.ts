import { expect, test } from "vitest";

import {
  assertNarrationDraftReviewProjection,
  assertNarrationGenerationCheckpoint,
  canRestartNarrationBeforeProviderTask,
  canRetryExistingNarrationDownload,
  isNarrationPreTaskConfigurationCorrectionAllowed,
  type NarrationDraftReviewProjection,
  type NarrationGenerationCheckpoint,
} from "../../src/shared/narration-production-contract";

const draftReview: NarrationDraftReviewProjection = {
  generationId: "narration_generation_fixture",
  durationFrames: 8_700,
  mediaType: "audio/mpeg",
  timingSegments: [
    {
      id: "narration_timing_001",
      text: "他站在山巅上。",
      startFrame: 0,
      endFrame: 105,
    },
    {
      id: "narration_timing_002",
      text: "风吹过长袍。",
      startFrame: 105,
      endFrame: 210,
    },
  ],
};

const checkpoint: NarrationGenerationCheckpoint = {
  schemaVersion: 1,
  generationId: "narration_generation_fixture",
  phase: "polling",
  sourceSha256: "a".repeat(64),
  analysisSha256: "b".repeat(64),
  spokenTextSha256: "c".repeat(64),
  configurationSha256: "d".repeat(64),
  providerTaskId: "95157322514444",
  settings: {
    provider: "minimax",
    model: "speech-2.8-hd",
    voice: { id: "audiobook_male_1", gender: "male" },
    preferredCharactersPerMinute: 320,
    charactersPerMinute: 300,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    audio: {
      format: "mp3",
      mediaType: "audio/mpeg",
      sampleRateHz: 32_000,
      bitrateBitsPerSecond: 128_000,
      channels: 1,
    },
  },
};

test("a persisted MiniMax task checkpoint contains only resumable non-secret state", () => {
  expect(assertNarrationGenerationCheckpoint(checkpoint)).toEqual(checkpoint);
  expect(JSON.stringify(checkpoint)).not.toMatch(
    /api[_-]?key|authorization|bearer|task_token|https?:\/\//iu,
  );
});

test("a checkpoint keeps the preferred rate separate from its effective fallback", () => {
  expect(checkpoint.settings).toMatchObject({
    preferredCharactersPerMinute: 320,
    charactersPerMinute: 300,
  });
  const {
    preferredCharactersPerMinute: _preferredCharactersPerMinute,
    ...settingsWithoutPreference
  } = checkpoint.settings;
  expect(() =>
    assertNarrationGenerationCheckpoint({
      ...checkpoint,
      settings: settingsWithoutPreference,
    }),
  ).toThrowError("narration.checkpoint_invalid");
});

test("a provider rejection can be resubmitted only after its pre-task configuration changes", () => {
  const submittingWithoutProviderTask: NarrationGenerationCheckpoint = {
    ...checkpoint,
    phase: "submitting",
  };
  delete submittingWithoutProviderTask.providerTaskId;

  expect(
    canRestartNarrationBeforeProviderTask(
      "narration.provider_rejected",
      submittingWithoutProviderTask,
      "e".repeat(64),
    ),
  ).toBe(true);
  expect(
    canRestartNarrationBeforeProviderTask(
      "narration.provider_rejected",
      submittingWithoutProviderTask,
      submittingWithoutProviderTask.configurationSha256,
    ),
  ).toBe(false);
  expect(
    canRestartNarrationBeforeProviderTask(
      "narration.provider_rejected",
      checkpoint,
      "e".repeat(64),
    ),
  ).toBe(false);
});

test("a provider rejection exposes a configuration-correction capability only before a provider task exists", () => {
  const submittingWithoutProviderTask: NarrationGenerationCheckpoint = {
    ...checkpoint,
    phase: "submitting",
  };
  delete submittingWithoutProviderTask.providerTaskId;

  expect(
    isNarrationPreTaskConfigurationCorrectionAllowed(
      "narration.provider_rejected",
      submittingWithoutProviderTask,
    ),
  ).toBe(true);
  expect(
    isNarrationPreTaskConfigurationCorrectionAllowed(
      "narration.provider_rejected",
      checkpoint,
    ),
  ).toBe(false);
  expect(
    isNarrationPreTaskConfigurationCorrectionAllowed(
      "narration.credentials_rejected",
      submittingWithoutProviderTask,
    ),
  ).toBe(false);
});

test("a recorded output can be downloaded again only with its exact configuration", () => {
  const downloading: NarrationGenerationCheckpoint = {
    ...checkpoint,
    phase: "downloading",
    providerFileId: "95157322514496",
  };

  expect(
    canRetryExistingNarrationDownload(
      downloading,
      downloading.configurationSha256,
    ),
  ).toBe(true);
  expect(
    canRetryExistingNarrationDownload(downloading, "e".repeat(64)),
  ).toBe(false);
  expect(
    canRetryExistingNarrationDownload(checkpoint, checkpoint.configurationSha256),
  ).toBe(false);

  const missingFile = { ...downloading };
  delete missingFile.providerFileId;
  expect(
    canRetryExistingNarrationDownload(
      missingFile,
      downloading.configurationSha256,
    ),
  ).toBe(false);
});

test.each([
  ["a provider URL", { providerUrl: "https://temporary.invalid/audio" }],
  ["a task token", { taskToken: "provider-secret" }],
  ["an unknown field", { futureField: true }],
])("a narration checkpoint rejects %s", (_label, extra) => {
  expect(() =>
    assertNarrationGenerationCheckpoint({ ...checkpoint, ...extra }),
  ).toThrowError("narration.checkpoint_invalid");
});

test("a downloaded checkpoint binds content-addressed audio and timings", () => {
  const downloaded: NarrationGenerationCheckpoint = {
    ...checkpoint,
    phase: "downloaded",
    providerFileId: "95157322514496",
    draft: {
      durationFrames: 8_700,
      audio: {
        path: `sources/narration/${checkpoint.generationId}.audio.mp3`,
        sha256: "e".repeat(64),
      },
      timestamps: {
        path: `sources/narration/${checkpoint.generationId}.timestamps.json`,
        sha256: "f".repeat(64),
      },
    },
  };

  expect(assertNarrationGenerationCheckpoint(downloaded)).toEqual(downloaded);
  expect(() =>
    assertNarrationGenerationCheckpoint({
      ...downloaded,
      draft: {
        ...downloaded.draft!,
        audio: {
          ...downloaded.draft!.audio,
          path: "../escaped.mp3",
        },
      },
    }),
  ).toThrowError("narration.checkpoint_invalid");
});

test("a local retime reference is valid only on a downloaded draft", () => {
  const sourceGenerationId = "narration_generation_original";
  const retime = {
    sourceGenerationId,
    sourceDraft: {
      durationFrames: 9_000,
      audio: {
        path: `sources/narration/${sourceGenerationId}.audio.mp3`,
        sha256: "1".repeat(64),
      },
      timestamps: {
        path: `sources/narration/${sourceGenerationId}.timestamps.json`,
        sha256: "2".repeat(64),
      },
    },
    speedRatio: 1.2,
  };

  expect(() =>
    assertNarrationGenerationCheckpoint({ ...checkpoint, retime }),
  ).toThrowError("narration.checkpoint_invalid");

  expect(
    assertNarrationGenerationCheckpoint({
      ...checkpoint,
      phase: "downloaded",
      providerFileId: "95157322514496",
      draft: {
        durationFrames: 7_500,
        audio: {
          path: `sources/narration/${checkpoint.generationId}.audio.mp3`,
          sha256: "3".repeat(64),
        },
        timestamps: {
          path: `sources/narration/${checkpoint.generationId}.timestamps.json`,
          sha256: "4".repeat(64),
        },
      },
      retime,
    }),
  ).toMatchObject({ phase: "downloaded", retime });
});

test("a narration draft review projection exposes only portable review evidence", () => {
  expect(assertNarrationDraftReviewProjection(draftReview)).toEqual(draftReview);
});

test("a narration draft review projection rejects provider-only timing fields", () => {
  expect(() =>
    assertNarrationDraftReviewProjection({
      ...draftReview,
      timingSegments: [
        {
          ...draftReview.timingSegments[0],
          providerWordId: "secret-provider-detail",
        },
      ],
    }),
  ).toThrowError("narration.draft_review_invalid");
});

test("a narration draft review projection rejects timing that overlaps or exceeds its audio", () => {
  expect(() =>
    assertNarrationDraftReviewProjection({
      ...draftReview,
      timingSegments: [
        draftReview.timingSegments[0],
        {
          ...draftReview.timingSegments[1],
          startFrame: 104,
          endFrame: draftReview.durationFrames + 1,
        },
      ],
    }),
  ).toThrowError("narration.draft_review_invalid");
});

test.each([
  ["a provider URL", { ...draftReview, providerUrl: "https://invalid.test" }],
  ["an unsupported media type", { ...draftReview, mediaType: "audio/ogg" }],
  ["a malformed generation id", { ...draftReview, generationId: "draft-1" }],
  ["an empty timing list", { ...draftReview, timingSegments: [] }],
  [
    "duplicate timing ids",
    {
      ...draftReview,
      timingSegments: [
        draftReview.timingSegments[0],
        {
          ...draftReview.timingSegments[1],
          id: draftReview.timingSegments[0]!.id,
        },
      ],
    },
  ],
  [
    "an empty timing range",
    {
      ...draftReview,
      timingSegments: [
        {
          ...draftReview.timingSegments[0],
          endFrame: draftReview.timingSegments[0]!.startFrame,
        },
      ],
    },
  ],
])("a narration draft review projection rejects %s", (_label, value) => {
  expect(() => assertNarrationDraftReviewProjection(value)).toThrowError(
    "narration.draft_review_invalid",
  );
});

import { expect, test } from "vitest";

import { assertProjectDocument } from "../../src/project-store/project-document";
import type { ProjectManifest } from "../../src/project-store/project-manifest";

const sourceSha256 = "a".repeat(64);
const episodeSha256 = "1".repeat(64);
const timelineSha256 = "2".repeat(64);
const srtSha256 = "3".repeat(64);
const beatMapSha256 = "4".repeat(64);
const roughMixSha256 = "5".repeat(64);

function projectWithEpisodeBgm(): ProjectManifest {
  return {
    schemaVersion: 1,
    id: "project_bgm_contract",
    title: "配乐引用契约",
    createdAt: "2026-07-28T00:00:00.000Z",
    updatedAt: "2026-07-28T00:00:00.000Z",
    primaryAspectRatio: "9:16",
    output: {
      resolutionPreset: "2k",
      fps: 30,
      width: 1440,
      height: 2560,
    },
    durationPolicy: {
      minimumSeconds: 300,
      preferredCharactersPerMinute: 320,
      fallbackCharactersPerMinute: 300,
      allowStoryExtension: true,
      shortfallPolicy: "manual_editing",
    },
    narration: {
      provider: "minimax",
      defaultGender: "male",
      voiceId: "male-contract-voice",
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
    },
    imageGeneration: {
      provider: "jimeng_chrome",
      model: "jimeng-4.5",
      quality: "2k",
      requestedCandidates: 4,
      selectionPolicy: "first_successful",
      allowedSourceRatios: ["3:4"],
    },
    sources: [
      {
        id: "source_contract",
        relativePath: `sources/source_contract.${sourceSha256}.txt`,
        originalFilename: "contract.txt",
        sha256: sourceSha256,
        importedAt: "2026-07-28T00:00:00.000Z",
      },
    ],
    episodes: [
      {
        id: "episode_contract",
        sourceId: "source_contract",
        relativePath:
          `episodes/episode_contract/episode.${episodeSha256}.json`,
        episodeSha256,
        timelinePath:
          `episodes/episode_contract/timeline.${timelineSha256}.json`,
        timelineSha256,
        srtPath: `episodes/episode_contract/subtitles.${srtSha256}.srt`,
        srtSha256,
        ordinal: 1,
        status: "draft",
        actualDurationFrames: 9_000,
        manualPaddingFrames: 0,
        sourceStartFrame: 0,
        sourceEndFrame: 9_000,
        timelineRevision: 1,
        bgm: {
          beatMapPath:
            `episodes/episode_contract/bgm/beat-map.${beatMapSha256}.json`,
          beatMapSha256,
          roughMix: {
            relativePath:
              `episodes/episode_contract/bgm/rough-mix.${roughMixSha256}.wav`,
            sha256: roughMixSha256,
            mediaType: "audio/wav",
            durationFrames: 9_000,
            sampleRateHz: 48_000,
            channels: 2,
            integratedLoudnessLufs: -20,
          },
        },
      },
    ],
    agentProfileRefs: {
      scriptEditor: "agent_profile_default_script_editor",
      characterDesigner: "agent_profile_default_character_designer",
      storyboardDirector: "agent_profile_default_storyboard_director",
      promptWriter: "agent_profile_default_prompt_writer",
      timelineReviewer: "agent_profile_default_timeline_reviewer",
    },
  };
}

test("the Project accepts content-addressed Episode BGM references", () => {
  expect(() => assertProjectDocument(projectWithEpisodeBgm())).not.toThrow();
});

test("the Project accepts an immutable rough-mix recovery reference", () => {
  const document = projectWithEpisodeBgm();
  document.episodes[0]!.bgm!.roughMix!.relativePath =
    `episodes/episode_contract/bgm/rough-mix.${roughMixSha256}.` +
    "recovery-01234567-89ab-cdef-0123-456789abcdef.wav";

  expect(() => assertProjectDocument(document)).not.toThrow();
});

test("the Project rejects a Beat Map reference bound to another Episode", () => {
  const document = projectWithEpisodeBgm();
  document.episodes[0]!.bgm!.beatMapPath =
    `episodes/episode_other/bgm/beat-map.${beatMapSha256}.json`;

  expect(() => assertProjectDocument(document)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );
});

test("the Project rejects a rough mix reference bound to another Episode", () => {
  const document = projectWithEpisodeBgm();
  document.episodes[0]!.bgm!.roughMix!.relativePath =
    `episodes/episode_other/bgm/rough-mix.${roughMixSha256}.wav`;

  expect(() => assertProjectDocument(document)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );
});

test("the Project rejects a Beat Map path whose checksum does not match its reference", () => {
  const document = projectWithEpisodeBgm();
  document.episodes[0]!.bgm!.beatMapPath =
    `episodes/episode_contract/bgm/beat-map.${"6".repeat(64)}.json`;

  expect(() => assertProjectDocument(document)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );
});

test("the Project rejects a rough mix path whose checksum does not match its reference", () => {
  const document = projectWithEpisodeBgm();
  document.episodes[0]!.bgm!.roughMix!.relativePath =
    `episodes/episode_contract/bgm/rough-mix.${"6".repeat(64)}.wav`;

  expect(() => assertProjectDocument(document)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );
});

test("the Project rejects a recovery rough mix path whose checksum does not match its reference", () => {
  const document = projectWithEpisodeBgm();
  document.episodes[0]!.bgm!.roughMix!.relativePath =
    `episodes/episode_contract/bgm/rough-mix.${"6".repeat(64)}.` +
    "recovery-01234567-89ab-cdef-0123-456789abcdef.wav";

  expect(() => assertProjectDocument(document)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );
});

test("the Project rejects a non-portable Beat Map path", () => {
  const document = projectWithEpisodeBgm();
  document.episodes[0]!.bgm!.beatMapPath =
    `episodes/episode_contract/bgm/../beat-map.${beatMapSha256}.json`;

  expect(() => assertProjectDocument(document)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );
});

test("the Project rejects rough-mix metadata with a different Episode duration", () => {
  const document = projectWithEpisodeBgm();
  document.episodes[0]!.bgm!.roughMix!.durationFrames = 8_999;

  expect(() => assertProjectDocument(document)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );
});

test("the Project rejects rough mixes that are not 48 kHz stereo", () => {
  const valid = projectWithEpisodeBgm();
  const wrongRate = {
    ...valid,
    episodes: valid.episodes.map((episode) => ({
      ...episode,
      bgm: {
        ...episode.bgm!,
        roughMix: { ...episode.bgm!.roughMix!, sampleRateHz: 44_100 },
      },
    })),
  };
  const wrongChannels = {
    ...valid,
    episodes: valid.episodes.map((episode) => ({
      ...episode,
      bgm: {
        ...episode.bgm!,
        roughMix: { ...episode.bgm!.roughMix!, channels: 1 },
      },
    })),
  };

  expect(() => assertProjectDocument(wrongRate)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );
  expect(() => assertProjectDocument(wrongChannels)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );
});

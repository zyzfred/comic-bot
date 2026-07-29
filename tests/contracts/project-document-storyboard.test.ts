import { expect, test } from "vitest";

import { assertProjectDocument } from "../../src/project-store/project-document";
import type { ProjectManifest } from "../../src/project-store/project-manifest";

test("Storyboard and Prompt Manifest references bind their path and lineage to one Episode", () => {
  const document = storyboardProjectDocument();

  expect(() => assertProjectDocument(document)).not.toThrow();

  const wrongStoryboardEpisode = structuredClone(document);
  wrongStoryboardEpisode.episodes[0]!.storyboard!.relativePath =
    `episodes/episode_other/storyboard/storyboard.${"7".repeat(64)}.json`;
  expect(() => assertProjectDocument(wrongStoryboardEpisode)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );

  const wrongPromptHash = structuredClone(document);
  wrongPromptHash.episodes[0]!.promptManifest!.relativePath =
    `episodes/episode_storyboard/storyboard/prompt-manifest.${"9".repeat(64)}.json`;
  expect(() => assertProjectDocument(wrongPromptHash)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );

  const detachedPrompt = structuredClone(document);
  delete detachedPrompt.episodes[0]!.storyboard;
  expect(() => assertProjectDocument(detachedPrompt)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );
});

test("Storyboard recovery references remain valid without overwriting a damaged CAS path", () => {
  const document = storyboardProjectDocument();
  document.episodes[0]!.storyboard!.relativePath =
    `episodes/episode_storyboard/storyboard/storyboard.${"7".repeat(64)}.` +
    "recovery-12345678-1234-1234-1234-123456789abc.json";
  document.episodes[0]!.promptManifest!.relativePath =
    `episodes/episode_storyboard/storyboard/prompt-manifest.${"8".repeat(64)}.` +
    "recovery-abcdef12-3456-7890-abcd-ef1234567890.json";

  expect(() => assertProjectDocument(document)).not.toThrow();
});

test("a Candidate Manifest reference binds its content address and Prompt authority to one Episode", () => {
  const document = storyboardProjectDocument();
  const candidateManifestSha256 = "a".repeat(64);
  Object.assign(document.episodes[0]!, {
    candidateManifest: {
      relativePath:
        `episodes/episode_storyboard/images/candidate-manifest.` +
        `${candidateManifestSha256}.json`,
      sha256: candidateManifestSha256,
      revision: 2,
      promptManifestRevision: 1,
      promptManifestSha256: "8".repeat(64),
      imageGenerationConfigurationSha256: "9".repeat(64),
    },
  });

  expect(() => assertProjectDocument(document)).not.toThrow();

  const wrongEpisode = structuredClone(document) as typeof document & {
    episodes: Array<
      (typeof document.episodes)[number] & {
        candidateManifest: { relativePath: string };
      }
    >;
  };
  wrongEpisode.episodes[0]!.candidateManifest.relativePath =
    `episodes/episode_other/images/candidate-manifest.` +
    `${candidateManifestSha256}.json`;
  expect(() => assertProjectDocument(wrongEpisode)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );

  const wrongPrompt = structuredClone(document) as typeof document & {
    episodes: Array<
      (typeof document.episodes)[number] & {
        candidateManifest: { promptManifestSha256: string };
      }
    >;
  };
  wrongPrompt.episodes[0]!.candidateManifest.promptManifestSha256 =
    "b".repeat(64);
  expect(() => assertProjectDocument(wrongPrompt)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );
});

test("a Selection Manifest reference binds exactly to its Candidate authority", () => {
  const document = storyboardProjectDocument();
  const candidateManifestSha256 = "a".repeat(64);
  const selectionManifestSha256 = "b".repeat(64);
  const episode = document.episodes[0]! as (typeof document.episodes)[number] & {
    candidateManifest: {
      relativePath: string;
      sha256: string;
      revision: number;
      promptManifestRevision: number;
      promptManifestSha256: string;
      imageGenerationConfigurationSha256: string;
    };
    selectionManifest: {
      relativePath: string;
      sha256: string;
      revision: number;
      candidateManifestRevision: number;
      candidateManifestSha256: string;
    };
  };
  episode.candidateManifest = {
    relativePath:
      `episodes/episode_storyboard/images/candidate-manifest.` +
      `${candidateManifestSha256}.json`,
    sha256: candidateManifestSha256,
    revision: 2,
    promptManifestRevision: 1,
    promptManifestSha256: "8".repeat(64),
    imageGenerationConfigurationSha256: "9".repeat(64),
  };
  episode.selectionManifest = {
    relativePath:
      `episodes/episode_storyboard/images/selection-manifest.` +
      `${selectionManifestSha256}.json`,
    sha256: selectionManifestSha256,
    revision: 3,
    candidateManifestRevision: 2,
    candidateManifestSha256,
  };

  expect(() => assertProjectDocument(document)).not.toThrow();

  const wrongCandidate = structuredClone(document) as typeof document & {
    episodes: Array<{
      selectionManifest: { candidateManifestSha256: string };
    }>;
  };
  wrongCandidate.episodes[0]!.selectionManifest.candidateManifestSha256 =
    "c".repeat(64);
  expect(() => assertProjectDocument(wrongCandidate)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );

  const detached = structuredClone(document) as typeof document & {
    episodes: Array<{ candidateManifest?: unknown }>;
  };
  delete detached.episodes[0]!.candidateManifest;
  expect(() => assertProjectDocument(detached)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );

  const wrongEpisode = structuredClone(document) as typeof document & {
    episodes: Array<{ selectionManifest: { relativePath: string } }>;
  };
  wrongEpisode.episodes[0]!.selectionManifest.relativePath =
    `episodes/episode_other/images/selection-manifest.` +
    `${selectionManifestSha256}.json`;
  expect(() => assertProjectDocument(wrongEpisode)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );
});

test("a Candidate rebase source is path-bound recovery input, never active Prompt authority", () => {
  const document = storyboardProjectDocument();
  const candidateManifestSha256 = "a".repeat(64);
  const source = {
    relativePath:
      `episodes/episode_storyboard/images/candidate-manifest.` +
      `${candidateManifestSha256}.json`,
    sha256: candidateManifestSha256,
    revision: 2,
    promptManifestRevision: 1,
    promptManifestSha256: "8".repeat(64),
    imageGenerationConfigurationSha256: "9".repeat(64),
  };
  delete document.episodes[0]!.promptManifest;
  document.episodes[0]!.candidateRebaseSource = source;
  document.episodes[0]!.selectionManifest = {
    relativePath:
      `episodes/episode_storyboard/images/selection-manifest.` +
      `${"b".repeat(64)}.json`,
    sha256: "b".repeat(64),
    revision: 3,
    candidateManifestRevision: source.revision,
    candidateManifestSha256: source.sha256,
  };

  expect(() => assertProjectDocument(document)).not.toThrow();

  const wrongPath = structuredClone(document);
  wrongPath.episodes[0]!.candidateRebaseSource!.relativePath =
    `episodes/episode_other/images/candidate-manifest.` +
    `${candidateManifestSha256}.json`;
  expect(() => assertProjectDocument(wrongPath)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );

  const wrongSelectionLineage = structuredClone(document);
  wrongSelectionLineage.episodes[0]!.selectionManifest!
    .candidateManifestSha256 = "c".repeat(64);
  expect(() => assertProjectDocument(wrongSelectionLineage)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );

  const activePrompt = storyboardProjectDocument();
  activePrompt.episodes[0]!.candidateRebaseSource = structuredClone(source);
  expect(() => assertProjectDocument(activePrompt)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );

  const detached = structuredClone(document);
  delete detached.episodes[0]!.storyboard;
  expect(() => assertProjectDocument(detached)).toThrowError(
    expect.objectContaining({ code: "project.document_invalid" }),
  );
});

function storyboardProjectDocument(): ProjectManifest {
  const sourceSha256 = "1".repeat(64);
  const characterDesignsSha256 = "2".repeat(64);
  const episodeSha256 = "3".repeat(64);
  const timelineSha256 = "4".repeat(64);
  const srtSha256 = "5".repeat(64);
  const beatMapSha256 = "6".repeat(64);
  const storyboardSha256 = "7".repeat(64);
  const promptManifestSha256 = "8".repeat(64);
  return {
    schemaVersion: 1,
    id: "project_storyboard_document",
    title: "分镜文档",
    createdAt: "2026-07-29T00:00:00.000Z",
    updatedAt: "2026-07-29T00:00:00.000Z",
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
      voiceId: "voice_storyboard",
      pausesSeconds: {
        intraSentence: 0.1,
        interSentence: 0.1,
        paragraph: 0.1,
      },
    },
    imageGeneration: {
      provider: "jimeng_chrome",
      model: "jimeng-4.6",
      quality: "2k",
      requestedCandidates: 4,
      selectionPolicy: "first_successful",
      allowedSourceRatios: ["9:16", "3:4"],
    },
    sources: [
      {
        id: "source_storyboard",
        relativePath: `sources/source_storyboard.${sourceSha256}.txt`,
        originalFilename: "分镜.txt",
        sha256: sourceSha256,
        importedAt: "2026-07-29T00:00:00.000Z",
        characterDesignsPath:
          `characters/source_storyboard.${sourceSha256}.` +
          `${characterDesignsSha256}.character-designs.json`,
        characterDesignsSha256,
      },
    ],
    episodes: [
      {
        id: "episode_storyboard",
        sourceId: "source_storyboard",
        relativePath:
          `episodes/episode_storyboard/episode.${episodeSha256}.json`,
        episodeSha256,
        timelinePath:
          `episodes/episode_storyboard/timeline.${timelineSha256}.json`,
        timelineSha256,
        srtPath: `episodes/episode_storyboard/subtitles.${srtSha256}.srt`,
        srtSha256,
        ordinal: 1,
        status: "ready",
        actualDurationFrames: 9_000,
        manualPaddingFrames: 0,
        sourceStartFrame: 0,
        sourceEndFrame: 9_000,
        timelineRevision: 1,
        bgm: {
          beatMapPath:
            `episodes/episode_storyboard/bgm/beat-map.${beatMapSha256}.json`,
          beatMapSha256,
        },
        storyboard: {
          relativePath:
            `episodes/episode_storyboard/storyboard/storyboard.` +
            `${storyboardSha256}.json`,
          sha256: storyboardSha256,
          revision: 1,
          timelineSha256,
          beatMapSha256,
          characterDesignsSha256,
          approvalStatus: "approved",
        },
        promptManifest: {
          relativePath:
            `episodes/episode_storyboard/storyboard/prompt-manifest.` +
            `${promptManifestSha256}.json`,
          sha256: promptManifestSha256,
          revision: 1,
          storyboardSha256,
          characterDesignsSha256,
          imageGenerationConfigurationSha256: "9".repeat(64),
        },
      },
    ],
    agentProfileRefs: {
      scriptEditor: "agent_profile_script_editor",
      characterDesigner: "agent_profile_character_designer",
      storyboardDirector: "agent_profile_storyboard_director",
      promptWriter: "agent_profile_prompt_writer",
      timelineReviewer: "agent_profile_timeline_reviewer",
    },
  };
}

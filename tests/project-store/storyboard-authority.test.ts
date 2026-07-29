import { describe, expect, test } from "vitest";

import type { EpisodeRef } from "../../src/shared/generated/project-manifest";
import {
  promptDagAuthorityIsCurrent,
  replaceEpisodeBeatMapAuthority,
  storyboardDagAuthorityIsCurrent,
} from "../../src/project-store/storyboard-authority";

const hash = (value: string): string => value.repeat(64);

describe("Storyboard persistence authority", () => {
  test("a changed Beat Map drops mutable Storyboard refs while retaining immutable artifact identity", () => {
    const episode = episodeReference();

    const unchanged = replaceEpisodeBeatMapAuthority(episode, {
      beatMapPath: episode.bgm!.beatMapPath,
      beatMapSha256: episode.bgm!.beatMapSha256,
    });
    expect(unchanged).toMatchObject({
      storyboard: episode.storyboard,
      promptManifest: episode.promptManifest,
      candidateManifest: episode.candidateManifest,
    });
    expect(unchanged.bgm).not.toHaveProperty("roughMix");

    const changed = replaceEpisodeBeatMapAuthority(episode, {
      beatMapPath: `episodes/${episode.id}/bgm/beat-map.${hash("e")}.json`,
      beatMapSha256: hash("e"),
    });
    expect(changed).not.toHaveProperty("storyboard");
    expect(changed).not.toHaveProperty("promptManifest");
    expect(changed).not.toHaveProperty("candidateManifest");
    expect(changed).toMatchObject({
      id: episode.id,
      timelineSha256: episode.timelineSha256,
      bgm: { beatMapSha256: hash("e") },
    });

    const checkpointed = structuredClone(episode);
    checkpointed.candidateRebaseSource = checkpointed.candidateManifest!;
    delete checkpointed.promptManifest;
    delete checkpointed.candidateManifest;
    const changedCheckpoint = replaceEpisodeBeatMapAuthority(checkpointed, {
      beatMapPath: `episodes/${episode.id}/bgm/beat-map.${hash("f")}.json`,
      beatMapSha256: hash("f"),
    });
    expect(changedCheckpoint).not.toHaveProperty("candidateRebaseSource");
  });

  test.each([
    "timeline_sha256",
    "beat_map_sha256",
    "character_designs_sha256",
    "primary_aspect_ratio_sha256",
    "allowed_source_ratios_sha256",
    "agent_profile_sha256",
    "output_schema_sha256",
    "runtime_execution_fingerprint",
    "contract_version",
  ])("Storyboard authority rejects a reopened %s mismatch", (key) => {
    const fixture = storyboardProvenanceFixture();
    expect(
      storyboardDagAuthorityIsCurrent(
        { inputHashes: fixture.inputHashes },
        fixture.inputs,
        fixture.execution,
      ),
    ).toBe(true);

    expect(
      storyboardDagAuthorityIsCurrent(
        { inputHashes: { ...fixture.inputHashes, [key]: hash("0") } },
        fixture.inputs,
        fixture.execution,
      ),
    ).toBe(false);
  });

  test.each([
    "storyboard_sha256",
    "character_designs_sha256",
    "image_generation_configuration_sha256",
    "agent_profile_sha256",
    "output_schema_sha256",
    "runtime_execution_fingerprint",
    "contract_version",
  ])("Prompt authority rejects a reopened %s mismatch", (key) => {
    const fixture = promptProvenanceFixture();
    expect(
      promptDagAuthorityIsCurrent(
        { inputHashes: fixture.inputHashes },
        fixture.inputs,
        fixture.execution,
      ),
    ).toBe(true);

    expect(
      promptDagAuthorityIsCurrent(
        { inputHashes: { ...fixture.inputHashes, [key]: hash("0") } },
        fixture.inputs,
        fixture.execution,
      ),
    ).toBe(false);
  });

  test("missing persisted DAG nodes cannot be restored as active authority", () => {
    const storyboard = storyboardProvenanceFixture();
    const prompt = promptProvenanceFixture();
    expect(
      storyboardDagAuthorityIsCurrent(
        null,
        storyboard.inputs,
        storyboard.execution,
      ),
    ).toBe(false);
    expect(
      promptDagAuthorityIsCurrent(null, prompt.inputs, prompt.execution),
    ).toBe(false);
  });
});

function episodeReference(): EpisodeRef {
  return {
    id: "episode_storyboard_authority",
    sourceId: "source_storyboard_authority",
    relativePath: "episodes/episode_storyboard_authority/episode.json",
    episodeSha256: hash("1"),
    timelinePath: "episodes/episode_storyboard_authority/timeline.json",
    timelineSha256: hash("2"),
    srtPath: "episodes/episode_storyboard_authority/subtitles.srt",
    srtSha256: hash("3"),
    ordinal: 1,
    status: "ready",
    actualDurationFrames: 9_000,
    manualPaddingFrames: 0,
    sourceStartFrame: 0,
    sourceEndFrame: 9_000,
    timelineRevision: 1,
    bgm: {
      beatMapPath:
        "episodes/episode_storyboard_authority/bgm/beat-map.fixture.json",
      beatMapSha256: hash("4"),
      roughMix: {
        relativePath:
          "episodes/episode_storyboard_authority/bgm/rough-mix.fixture.wav",
        sha256: hash("5"),
        mediaType: "audio/wav",
        durationFrames: 9_000,
        sampleRateHz: 48_000,
        channels: 2,
        integratedLoudnessLufs: -16,
      },
    },
    storyboard: {
      relativePath:
        "episodes/episode_storyboard_authority/storyboard/storyboard.fixture.json",
      sha256: hash("6"),
      revision: 1,
      timelineSha256: hash("2"),
      beatMapSha256: hash("4"),
      characterDesignsSha256: hash("7"),
      approvalStatus: "approved",
    },
    promptManifest: {
      relativePath:
        "episodes/episode_storyboard_authority/storyboard/prompt-manifest.fixture.json",
      sha256: hash("8"),
      revision: 1,
      storyboardSha256: hash("6"),
      characterDesignsSha256: hash("7"),
      imageGenerationConfigurationSha256: hash("9"),
    },
    candidateManifest: {
      relativePath:
        "episodes/episode_storyboard_authority/images/candidate-manifest.fixture.json",
      sha256: hash("a"),
      revision: 1,
      promptManifestRevision: 1,
      promptManifestSha256: hash("8"),
      imageGenerationConfigurationSha256: hash("9"),
    },
  };
}

function storyboardProvenanceFixture() {
  const inputs = {
    timelineSha256: hash("1"),
    beatMapSha256: hash("2"),
    characterDesignsSha256: hash("3"),
    primaryAspectRatioSha256: hash("4"),
    allowedSourceRatiosSha256: hash("5"),
  };
  const execution = {
    profileSha256: hash("6"),
    outputSchemaSha256: hash("7"),
    runtimeExecutionFingerprint: hash("8"),
    contractSha256: hash("9"),
  };
  return {
    inputs,
    execution,
    inputHashes: {
      timeline_sha256: inputs.timelineSha256,
      beat_map_sha256: inputs.beatMapSha256,
      character_designs_sha256: inputs.characterDesignsSha256,
      primary_aspect_ratio_sha256: inputs.primaryAspectRatioSha256,
      allowed_source_ratios_sha256: inputs.allowedSourceRatiosSha256,
      agent_profile_sha256: execution.profileSha256,
      output_schema_sha256: execution.outputSchemaSha256,
      runtime_execution_fingerprint: execution.runtimeExecutionFingerprint,
      contract_version: execution.contractSha256,
    },
  };
}

function promptProvenanceFixture() {
  const inputs = {
    storyboardSha256: hash("1"),
    characterDesignsSha256: hash("2"),
    imageGenerationConfigurationSha256: hash("3"),
  };
  const execution = {
    profileSha256: hash("4"),
    outputSchemaSha256: hash("5"),
    runtimeExecutionFingerprint: hash("6"),
    contractSha256: hash("7"),
  };
  return {
    inputs,
    execution,
    inputHashes: {
      storyboard_sha256: inputs.storyboardSha256,
      character_designs_sha256: inputs.characterDesignsSha256,
      image_generation_configuration_sha256:
        inputs.imageGenerationConfigurationSha256,
      agent_profile_sha256: execution.profileSha256,
      output_schema_sha256: execution.outputSchemaSha256,
      runtime_execution_fingerprint: execution.runtimeExecutionFingerprint,
      contract_version: execution.contractSha256,
    },
  };
}

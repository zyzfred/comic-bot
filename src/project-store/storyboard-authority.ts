import type { DagStateNode } from "./dag-state-store";
import type { ProjectManifest } from "./project-manifest";

export interface CurrentAgentExecutionProvenance {
  profileSha256: string;
  outputSchemaSha256: string;
  runtimeExecutionFingerprint: string;
  contractSha256: string;
}

export interface CurrentStoryboardAuthorityInputs {
  timelineSha256: string;
  beatMapSha256: string;
  characterDesignsSha256: string;
  primaryAspectRatioSha256: string;
  allowedSourceRatiosSha256: string;
}

export interface CurrentPromptAuthorityInputs {
  storyboardSha256: string;
  characterDesignsSha256: string;
  imageGenerationConfigurationSha256: string;
}

export function storyboardDagAuthorityIsCurrent(
  node: Pick<DagStateNode, "inputHashes"> | null,
  inputs: CurrentStoryboardAuthorityInputs,
  execution: CurrentAgentExecutionProvenance,
): boolean {
  return (
    node !== null &&
    node.inputHashes.timeline_sha256 === inputs.timelineSha256 &&
    node.inputHashes.beat_map_sha256 === inputs.beatMapSha256 &&
    node.inputHashes.character_designs_sha256 ===
      inputs.characterDesignsSha256 &&
    node.inputHashes.primary_aspect_ratio_sha256 ===
      inputs.primaryAspectRatioSha256 &&
    node.inputHashes.allowed_source_ratios_sha256 ===
      inputs.allowedSourceRatiosSha256 &&
    node.inputHashes.agent_profile_sha256 === execution.profileSha256 &&
    node.inputHashes.output_schema_sha256 === execution.outputSchemaSha256 &&
    node.inputHashes.runtime_execution_fingerprint ===
      execution.runtimeExecutionFingerprint &&
    node.inputHashes.contract_version === execution.contractSha256
  );
}

export function promptDagAuthorityIsCurrent(
  node: Pick<DagStateNode, "inputHashes"> | null,
  inputs: CurrentPromptAuthorityInputs,
  execution: CurrentAgentExecutionProvenance,
): boolean {
  return (
    node !== null &&
    node.inputHashes.storyboard_sha256 === inputs.storyboardSha256 &&
    node.inputHashes.character_designs_sha256 ===
      inputs.characterDesignsSha256 &&
    node.inputHashes.image_generation_configuration_sha256 ===
      inputs.imageGenerationConfigurationSha256 &&
    node.inputHashes.agent_profile_sha256 === execution.profileSha256 &&
    node.inputHashes.output_schema_sha256 === execution.outputSchemaSha256 &&
    node.inputHashes.runtime_execution_fingerprint ===
      execution.runtimeExecutionFingerprint &&
    node.inputHashes.contract_version === execution.contractSha256
  );
}

export function withoutEpisodeStoryboardAuthority(
  episode: ProjectManifest["episodes"][number],
): ProjectManifest["episodes"][number] {
  const {
    storyboard: _staleStoryboard,
    promptManifest: _stalePromptManifest,
    candidateManifest: _staleCandidateManifest,
    candidateRebaseSource: _staleCandidateRebaseSource,
    selectionManifest: _staleSelectionManifest,
    ...withoutStoryboardArtifacts
  } = episode;
  void _staleStoryboard;
  void _stalePromptManifest;
  void _staleCandidateManifest;
  void _staleCandidateRebaseSource;
  void _staleSelectionManifest;
  return withoutStoryboardArtifacts;
}

export function replaceEpisodeBeatMapAuthority(
  episode: ProjectManifest["episodes"][number],
  beatMap: { beatMapPath: string; beatMapSha256: string },
): ProjectManifest["episodes"][number] {
  const current =
    episode.bgm?.beatMapSha256 === beatMap.beatMapSha256
      ? episode
      : withoutEpisodeStoryboardAuthority(episode);
  return { ...current, bgm: { ...beatMap } };
}

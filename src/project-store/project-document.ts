import { createHash } from "node:crypto";

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import projectSchema from "../../docs/schemas/project.schema.json";
import projectV1Schema from "../../docs/schemas/project-v1.schema.json";
import { ProductionProblem } from "../engine/production-engine";
import type { ProjectShape } from "../shared/generated/project-manifest";
import type { ProjectManifest } from "./project-manifest";

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
ajv.addSchema(projectSchema);
const validateProject = ajv.getSchema<ProjectManifest>(projectSchema.$id)!;
const validateProjectV1 = ajv.compile<LegacyProjectDocument>(projectV1Schema);

export type LegacyProjectDocument = Omit<
  ProjectShape,
  "agentProfileRefs" | "schemaVersion"
> & {
  schemaVersion: 1;
  agentProfileRefs: {
    scriptEditor: string;
    characterDesigner: string;
    storyboardDirector: string;
    promptWriter: string;
    timelineReviewer: string;
  };
};

export function serializeProject(manifest: ProjectManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function assertProjectDocument(value: unknown): asserts value is ProjectManifest {
  if (
    validateProject(value) &&
    hasValidProjectSemantics(value as ProjectManifest)
  ) {
    return;
  }

  throw new ProductionProblem(
    "project.document_invalid",
    "Project document does not match the supported schema."
  );
}

export function assertProjectV1Document(
  value: unknown,
): asserts value is LegacyProjectDocument {
  if (validateProjectV1(value)) {
    return;
  }

  throw new ProductionProblem(
    "project.document_invalid",
    "Project v1 document does not match a supported development format.",
  );
}

export function migrateProjectV1Document(
  value: LegacyProjectDocument,
): ProjectManifest {
  const profileIds = value.agentProfileRefs;
  const migrated: unknown = {
    ...value,
    schemaVersion: 2,
    agentProfileRefs: {
      scriptEditor: migrateLegacyProfileId(
        profileIds.scriptEditor,
        "profile_script_editor",
        "agent_profile_script_editor",
      ),
      characterDesigner: migrateLegacyProfileId(
        profileIds.characterDesigner,
        "profile_character_designer",
        "agent_profile_character_designer",
      ),
      storyboardDirector: migrateLegacyProfileId(
        profileIds.storyboardDirector,
        "profile_storyboard_director",
        "agent_profile_storyboard_director",
      ),
      promptWriter: migrateLegacyProfileId(
        profileIds.promptWriter,
        "profile_prompt_writer",
        "agent_profile_prompt_writer",
      ),
      timelineReviewer: migrateLegacyProfileId(
        profileIds.timelineReviewer,
        "profile_timeline_reviewer",
        "agent_profile_timeline_reviewer",
      ),
    },
  };
  assertProjectDocument(migrated);
  return migrated;
}

function migrateLegacyProfileId(
  value: string,
  legacyId: string,
  currentId: string,
): string {
  return value === legacyId ? currentId : value;
}

function hasValidProjectSemantics(manifest: ProjectManifest): boolean {
  if (
    manifest.narration.pronunciationLexiconPath !== undefined &&
    !/^sources\/narration\/pronunciation-lexicon\.[a-f0-9]{64}\.json$/u.test(
      manifest.narration.pronunciationLexiconPath
    )
  ) {
    return false;
  }

  const sourceIds = new Set<string>();
  const sourcePaths = new Set<string>();
  const sourceCharacterDesignsSha256 = new Map<string, string | undefined>();
  for (const source of manifest.sources) {
    if (
      sourceIds.has(source.id) ||
      sourcePaths.has(source.relativePath) ||
      source.relativePath !==
        `sources/${source.id}.${source.sha256}.txt`
    ) {
      return false;
    }
    sourceIds.add(source.id);
    sourcePaths.add(source.relativePath);
    sourceCharacterDesignsSha256.set(
      source.id,
      source.characterDesignsSha256,
    );

    if (source.analysisPath === undefined) {
      if (
        source.analysisCacheKey !== undefined ||
        source.analysisConfigurationKey !== undefined
      ) {
        return false;
      }
    } else {
      if (
        source.analysisCacheKey === undefined ||
        source.analysisConfigurationKey === undefined ||
        !source.analysisPath.startsWith(
          `sources/analysis/${source.id}.${source.analysisCacheKey}.`
        ) ||
        !source.analysisPath.endsWith(".analysis.json")
      ) {
        return false;
      }
      const contentHash = source.analysisPath.slice(
        `sources/analysis/${source.id}.${source.analysisCacheKey}.`.length,
        -".analysis.json".length
      );
      if (!/^[a-f0-9]{64}$/u.test(contentHash)) {
        return false;
      }
    }

    if (source.narrationOverridePath === undefined) {
      if (source.narrationOverrideSha256 !== undefined) {
        return false;
      }
    } else if (
      source.narrationOverrideSha256 === undefined ||
      source.narrationOverridePath !==
        `sources/narration/${source.id}.${source.sha256}.` +
          `${source.narrationOverrideSha256}.txt`
    ) {
      return false;
    }

    if (source.narrationMasterPath === undefined) {
      if (source.narrationMasterSha256 !== undefined) {
        return false;
      }
    } else if (
      source.narrationMasterSha256 === undefined ||
      source.narrationMasterPath !==
        `sources/narration/${source.id}.${source.sha256}.` +
          `${source.narrationMasterSha256}.master.json`
    ) {
      return false;
    }

    if (source.narrationAlignmentPath === undefined) {
      if (source.narrationAlignmentSha256 !== undefined) {
        return false;
      }
    } else if (
      source.narrationAlignmentSha256 === undefined ||
      source.narrationMasterSha256 === undefined ||
      source.narrationAlignmentPath !==
        `sources/narration/${source.id}.${source.narrationMasterSha256}.` +
          `${source.narrationAlignmentSha256}.alignment.json`
    ) {
      return false;
    }

    if (source.characterDesignsPath === undefined) {
      if (source.characterDesignsSha256 !== undefined) {
        return false;
      }
    } else if (
      source.characterDesignsSha256 === undefined ||
      source.characterDesignsPath !==
        `characters/${source.id}.${source.sha256}.` +
          `${source.characterDesignsSha256}.character-designs.json`
    ) {
      return false;
    }
  }

  const episodeIds = new Set<string>();
  const episodePaths = new Set<string>();
  const episodeOrdinalKeys = new Set<string>();
  for (const episode of manifest.episodes) {
    const ordinalKey = `${episode.sourceId}:${episode.ordinal}`;
    if (
      episodeIds.has(episode.id) ||
      !sourceIds.has(episode.sourceId) ||
      episodePaths.has(episode.relativePath) ||
      episodePaths.has(episode.timelinePath) ||
      episodePaths.has(episode.srtPath) ||
      episodeOrdinalKeys.has(ordinalKey) ||
      episode.relativePath !==
        `episodes/${episode.id}/episode.${episode.episodeSha256}.json` ||
      episode.timelinePath !==
        `episodes/${episode.id}/timeline.${episode.timelineSha256}.json` ||
      (episode.bgm !== undefined &&
        episode.bgm.beatMapPath !==
          `episodes/${episode.id}/bgm/beat-map.${episode.bgm.beatMapSha256}.json`) ||
      (episode.bgm?.roughMix !== undefined &&
        (!hasValidEpisodeBgmRoughMixPath(episode) ||
          episode.bgm.roughMix.durationFrames !==
            episode.actualDurationFrames)) ||
      !hasValidEpisodeStoryboardReferences(
        episode,
        sourceCharacterDesignsSha256.get(episode.sourceId),
      ) ||
      !hasValidEpisodeSrtPath(episode) ||
      episode.sourceEndFrame <= episode.sourceStartFrame ||
      episode.actualDurationFrames !==
        episode.sourceEndFrame - episode.sourceStartFrame
    ) {
      return false;
    }
    episodeIds.add(episode.id);
    episodePaths.add(episode.relativePath);
    episodePaths.add(episode.timelinePath);
    episodePaths.add(episode.srtPath);
    episodeOrdinalKeys.add(ordinalKey);
  }
  return true;
}

function hasValidEpisodeStoryboardReferences(
  episode: ProjectManifest["episodes"][number],
  characterDesignsSha256: string | undefined,
): boolean {
  const storyboard = episode.storyboard;
  const promptManifest = episode.promptManifest;
  const candidateManifest = episode.candidateManifest;
  const candidateHistory = episode.candidateHistory ?? [];
  const candidateRebaseSource = episode.candidateRebaseSource;
  const selectionManifest = episode.selectionManifest;
  const candidateHistoryKeys = new Set<string>();
  if (
    candidateHistory.length > 4_096 ||
    candidateHistory.some((reference) => {
      const key = `${reference.sha256}:${reference.relativePath}`;
      if (
        candidateHistoryKeys.has(key) ||
        !hasValidEpisodeCandidateManifestArtifactPath(
          episode.id,
          reference.sha256,
          reference.relativePath,
        )
      ) {
        return true;
      }
      candidateHistoryKeys.add(key);
      return false;
    })
  ) {
    return false;
  }
  if (storyboard === undefined) {
    return (
      promptManifest === undefined &&
      candidateManifest === undefined &&
      candidateRebaseSource === undefined &&
      selectionManifest === undefined
    );
  }
  if (
    characterDesignsSha256 === undefined ||
    storyboard.timelineSha256 !== episode.timelineSha256 ||
    storyboard.beatMapSha256 !== episode.bgm?.beatMapSha256 ||
    storyboard.characterDesignsSha256 !== characterDesignsSha256 ||
    !hasValidEpisodeStoryboardArtifactPath(
      episode.id,
      "storyboard",
      storyboard.sha256,
      storyboard.relativePath,
    )
  ) {
    return false;
  }
  if (promptManifest === undefined) {
    const rebaseSelectionIsValid =
      candidateRebaseSource !== undefined &&
      (selectionManifest === undefined ||
        (selectionManifest.candidateManifestRevision ===
          candidateRebaseSource.revision &&
          selectionManifest.candidateManifestSha256 ===
            candidateRebaseSource.sha256 &&
          hasValidEpisodeSelectionManifestArtifactPath(
            episode.id,
            selectionManifest.sha256,
            selectionManifest.relativePath,
          )));
    return (
      candidateManifest === undefined &&
      (candidateRebaseSource === undefined ||
        hasValidEpisodeCandidateManifestArtifactPath(
          episode.id,
          candidateRebaseSource.sha256,
          candidateRebaseSource.relativePath,
        )) &&
      (candidateRebaseSource === undefined
        ? selectionManifest === undefined
        : rebaseSelectionIsValid)
    );
  }
  if (candidateRebaseSource !== undefined) return false;
  if (
    !(
      storyboard.approvalStatus === "approved" &&
      promptManifest.storyboardSha256 === storyboard.sha256 &&
      promptManifest.characterDesignsSha256 === characterDesignsSha256 &&
      hasValidEpisodeStoryboardArtifactPath(
        episode.id,
        "prompt-manifest",
        promptManifest.sha256,
        promptManifest.relativePath,
      )
    )
  ) {
    return false;
  }
  if (candidateManifest === undefined) {
    return selectionManifest === undefined;
  }
  const candidateIsValid =
    candidateManifest.promptManifestRevision === promptManifest.revision &&
    candidateManifest.promptManifestSha256 === promptManifest.sha256 &&
    candidateManifest.imageGenerationConfigurationSha256 ===
      promptManifest.imageGenerationConfigurationSha256 &&
    hasValidEpisodeCandidateManifestArtifactPath(
      episode.id,
      candidateManifest.sha256,
      candidateManifest.relativePath,
    );
  if (!candidateIsValid) return false;
  return (
    selectionManifest === undefined ||
    (selectionManifest.candidateManifestRevision ===
      candidateManifest.revision &&
      selectionManifest.candidateManifestSha256 === candidateManifest.sha256 &&
      hasValidEpisodeSelectionManifestArtifactPath(
        episode.id,
        selectionManifest.sha256,
        selectionManifest.relativePath,
      ))
  );
}

function hasValidEpisodeStoryboardArtifactPath(
  episodeId: string,
  kind: "storyboard" | "prompt-manifest",
  artifactSha256: string,
  relativePath: string,
): boolean {
  const standard =
    `episodes/${episodeId}/storyboard/${kind}.${artifactSha256}`;
  if (relativePath === `${standard}.json`) {
    return true;
  }
  const recoveryPrefix = `${standard}.recovery-`;
  return (
    relativePath.startsWith(recoveryPrefix) &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/u.test(
      relativePath.slice(recoveryPrefix.length),
    )
  );
}

function hasValidEpisodeCandidateManifestArtifactPath(
  episodeId: string,
  artifactSha256: string,
  relativePath: string,
): boolean {
  const standard =
    `episodes/${episodeId}/images/candidate-manifest.${artifactSha256}`;
  if (relativePath === `${standard}.json`) {
    return true;
  }
  const recoveryPrefix = `${standard}.recovery-`;
  return (
    relativePath.startsWith(recoveryPrefix) &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/u.test(
      relativePath.slice(recoveryPrefix.length),
    )
  );
}

function hasValidEpisodeSelectionManifestArtifactPath(
  episodeId: string,
  artifactSha256: string,
  relativePath: string,
): boolean {
  const standard =
    `episodes/${episodeId}/images/selection-manifest.${artifactSha256}`;
  if (relativePath === `${standard}.json`) {
    return true;
  }
  const recoveryPrefix = `${standard}.recovery-`;
  return (
    relativePath.startsWith(recoveryPrefix) &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/u.test(
      relativePath.slice(recoveryPrefix.length),
    )
  );
}

function hasValidEpisodeBgmRoughMixPath(
  episode: ProjectManifest["episodes"][number]
): boolean {
  const roughMix = episode.bgm?.roughMix;
  if (roughMix === undefined) {
    return true;
  }
  const standardPath =
    `episodes/${episode.id}/bgm/rough-mix.${roughMix.sha256}`;
  if (roughMix.relativePath === `${standardPath}.wav`) {
    return true;
  }
  const recoveryPrefix = `${standardPath}.recovery-`;
  return (
    roughMix.relativePath.startsWith(recoveryPrefix) &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.wav$/u.test(
      roughMix.relativePath.slice(recoveryPrefix.length)
    )
  );
}

function hasValidEpisodeSrtPath(
  episode: ProjectManifest["episodes"][number]
): boolean {
  const standardPath =
    `episodes/${episode.id}/subtitles.${episode.srtSha256}`;
  if (episode.srtPath === `${standardPath}.srt`) {
    return true;
  }
  const recoveryPrefix = `${standardPath}.recovery-`;
  return (
    episode.srtPath.startsWith(recoveryPrefix) &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.srt$/u.test(
      episode.srtPath.slice(recoveryPrefix.length)
    )
  );
}

export function projectRevision(serializedProject: string): string {
  return createHash("sha256").update(serializedProject).digest("hex");
}

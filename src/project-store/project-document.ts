import { createHash } from "node:crypto";

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

import projectSchema from "../../docs/schemas/project.schema.json";
import { ProductionProblem } from "../engine/production-engine";
import type { ProjectManifest } from "./project-manifest";

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateProject = ajv.compile<ProjectManifest>(projectSchema);

export function serializeProject(manifest: ProjectManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function assertProjectDocument(value: unknown): asserts value is ProjectManifest {
  if (validateProject(value) && hasValidProjectSemantics(value)) {
    return;
  }

  throw new ProductionProblem(
    "project.document_invalid",
    "Project document does not match the supported schema."
  );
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
  for (const episode of manifest.episodes) {
    if (
      episodeIds.has(episode.id) ||
      !sourceIds.has(episode.sourceId)
    ) {
      return false;
    }
    episodeIds.add(episode.id);
  }
  return true;
}

export function projectRevision(serializedProject: string): string {
  return createHash("sha256").update(serializedProject).digest("hex");
}

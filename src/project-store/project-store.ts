import { createHash, randomUUID } from "node:crypto";
import { constants as fileSystemConstants } from "node:fs";
import {
  access,
  copyFile,
  lstat,
  link,
  mkdir,
  open,
  opendir,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, extname, join, relative } from "node:path";

import { ProductionProblem } from "../engine/production-engine";
import type { ProjectRuntimeIdentity } from "../engine/production-engine";
import {
  BoundedRegularFileProblem,
  readBoundedRegularFileBytes,
  readBoundedRegularFileUtf8,
} from "../node/bounded-regular-file";
import {
  createDefaultAgentProfiles,
  defaultAgentSchemaFiles,
  defaultProjectSkillFiles,
  isValidAgentOutputSchemaDocument,
  isAgentProfilesDocument,
  serializeAgentProfilesDocument,
} from "../shared/agent-profile-contract";
import type {
  AgentProfile,
  AgentProfilesDocument,
  AgentProfilesSnapshot,
  ProjectSkill,
} from "../shared/agent-profile-contract";
import type {
  PrimaryAspectRatio,
  ProductionStageState,
  ProductionStageStates,
} from "../shared/production-contract";
import {
  assertNarrationMasterDocument,
  type NarrationMasterDocument,
  type NarrationPronunciationEntry,
  type NarrationTimingSegment,
} from "../shared/narration-contract";
import {
  assertPronunciationLexiconDocument,
  serializePronunciationLexiconDocument,
  type PronunciationLexiconSnapshot,
} from "../shared/pronunciation-lexicon-contract";
import {
  assertNarrationGenerationCheckpoint,
  type NarrationDraftReviewProjection,
  type NarrationGenerationCheckpoint,
} from "../shared/narration-production-contract";
import type { NarrationDownloadedArtifact } from "../narration/narration-adapter";
import { assertValidScriptAnalysis } from "../shared/script-analysis-contract";
import type { ScriptAnalysisDocument } from "../shared/script-analysis-contract";
import {
  applyCharacterDesignCatalogChange,
  assertValidCharacterDesignCatalog,
  assertValidCharacterDesignerOutput,
  CHARACTER_DESIGNER_OUTPUT_SCHEMA_ID,
  CharacterDesignContractProblem,
  characterIdentityInvalidationImpact,
  type CharacterDesignCatalogDocument,
  type CharacterDesignCatalogChange,
  type CharacterDesignCatalogMutationResult,
  type CharacterDesignerOutputDocument,
  type CharacterIdentityPromptDependency,
} from "../shared/character-design-contract";
import {
  readLocalReferenceCandidate,
  maximumLocalReferenceBytes,
} from "../characters/local-reference-import";
import { projectPackageSuffix } from "../shared/project-package";
import type {
  AgentRunDocument,
  AgentRunProblem,
} from "../shared/agent-run-contract";
import { AgentRunStore, type AgentRunTerminalOutcome } from "./agent-run-store";
import {
  DagStateStore,
  type DagCharacterDesignInputHashes,
  type DagCharacterDesignOutputRepair,
  type DagNarrationGenerationInputHashes,
  type DagStateDocument,
  type DagStateNode,
  type DagStateProblem,
} from "./dag-state-store";
import {
  assertProjectDocument,
  projectRevision,
  serializeProject,
} from "./project-document";
import type { ProjectManifest } from "./project-manifest";
import {
  hashProjectSkillPackage,
  isValidAgentSkillName,
} from "./project-skill-package";

export interface OpenProject {
  packagePath: string;
  manifest: ProjectManifest;
  revision: string;
}

interface ProjectRootIdentity {
  dev: bigint;
  ino: bigint;
}

interface CreateProjectInput {
  packagePath: string;
  title: string;
  primaryAspectRatio: PrimaryAspectRatio;
}

interface ImportSourceScriptInput {
  sourcePath: string;
  expectedProjectRevision: string;
}

interface ReplaceSourceScriptInput {
  sourceId: string;
  sourcePath: string;
  expectedSourceSha256: string;
  confirmLockedMasterInvalidation?: boolean;
}

interface SaveSourceNarrationInput {
  sourceId: string;
  narrationText: string;
  expectedProjectRevision: string;
  expectedSourceSha256: string;
  confirmLockedMasterInvalidation?: boolean;
}

export interface InvalidateLockedNarrationMasterInput {
  sourceId: string;
  expectedProjectRevision: string;
}

export interface StoredSourceProjection {
  id: string;
  relativePath: string;
  originalFilename: string;
  sha256: string;
  importedAt: string;
  analysisPath?: string;
  analysisStatus: "ready" | "running" | "complete" | "stale" | "failed";
}

export interface LoadedSourceScript {
  source: StoredSourceProjection;
  sourceText: string;
}

export interface ScriptEditorExecutionProfile {
  profile: AgentProfile;
  profileSha256: string;
  outputSchemaSha256: string;
  configurationKey: string;
}

export type CharacterDesignerExecutionProfile = ScriptEditorExecutionProfile;

export interface StoredSourceAnalysisArtifact {
  relativePath: string;
  sha256: string;
}

export interface StoredCharacterDesignArtifact {
  relativePath: string;
  sha256: string;
}

export interface StoredCharacterDesignerOutputArtifact {
  relativePath: string;
  sha256: string;
}

export interface PreparedCharacterDesignInput {
  projectId: string;
  source: StoredSourceProjection;
  sourceText: string;
  analysis: ScriptAnalysisDocument;
  analysisSha256: string;
}

export interface UpdateCharacterDesignCatalogInput {
  sourceId: string;
  expectedProjectRevision: string;
  expectedCatalogRevision: number;
  change: CharacterDesignCatalogChange;
}

export interface ImportCharacterReferenceInput {
  sourceId: string;
  characterDesignId: string;
  sourcePath: string;
  expectedProjectRevision: string;
  expectedCatalogRevision: number;
}

export interface ScriptAnalysisInputHashes extends Record<string, string> {
  source_sha256: string;
  agent_profile_sha256: string;
  output_schema_sha256: string;
  runtime_execution_fingerprint: string;
  contract_version: string;
}

export type CharacterDesignInputHashes = DagCharacterDesignInputHashes;

export interface CharacterDesignDagState {
  status: DagStateNode["status"];
  problem: AgentRunProblem | null;
}

export interface CharacterDesignerRuntimeResolveRequest {
  profileId: string;
  projectPath: string;
  expectedProjectIdentity: ProjectRuntimeIdentity;
}

export type CharacterDesignerRuntimeResolver = (
  request: CharacterDesignerRuntimeResolveRequest,
) => Promise<{ executionFingerprint: string }>;

export interface SourceAnalysisDagState {
  status: DagStateNode["status"];
  problem: AgentRunProblem | null;
}

export interface PreparedNarrationInput {
  projectId: string;
  sourceId: string;
  sourceSha256: string;
  analysisSha256: string;
  spokenText: string;
  spokenTextSha256: string;
  model: string;
  defaultVoice: { id: string; gender: "male" | "female" };
}

export interface StoredNarrationState {
  synthesis: DagStateNode;
  lock: DagStateNode | null;
  checkpoint: NarrationGenerationCheckpoint | null;
  master: NarrationMasterDocument | null;
}

export interface ResumableNarrationTask {
  sourceId: string;
  checkpoint: NarrationGenerationCheckpoint | null;
}

export interface NarrationDraftAudio {
  mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
  audioBytes: Uint8Array;
}

export interface SavePronunciationLexiconInput {
  expectedProjectRevision: string;
  entries: readonly NarrationPronunciationEntry[];
}

export interface SourceStorageAccess {
  access: "read" | "write";
  relativePath: string;
}

export interface ProjectStoreFileSystemBoundary {
  beforeSourceStorageAccess?(
    access: Readonly<SourceStorageAccess>,
  ): void | Promise<void>;
  onReopenOperation?(
    operation: "runs.scan" | "run.indexed" | "run.lookup",
    count: number,
  ): void;
  beforeBundledAgentMigrationWrite?(access: {
    phase: "upgrade" | "rollback";
    relativePath: string;
  }): void | Promise<void>;
  beforeProjectStoragePathOperation?(access: {
    operation:
      | "cleanup"
      | "cleanup_verify"
      | "copy"
      | "link"
      | "rename"
      | "verify";
    purpose:
      | "agent_migration"
      | "agent_migration_backup"
      | "character_catalog"
      | "character_designer_output";
    phase?: "backup" | "create" | "rollback" | "upgrade";
    relativePath: string;
  }): void | Promise<void>;
}

export class ProjectStore {
  private readonly agentRunStore: AgentRunStore;
  private readonly dagStateStore: DagStateStore;
  private manifestWriteQueue: Promise<void> = Promise.resolve();
  private characterReferenceImportQueue: Promise<void> = Promise.resolve();
  private currentProject: OpenProject | null = null;
  private currentProjectRootIdentity: ProjectRootIdentity | null = null;
  private lockHandle: FileHandle | null = null;
  private lockIdentity: ProjectRootIdentity | null = null;

  constructor(
    private readonly fileSystemBoundary: Readonly<ProjectStoreFileSystemBoundary> = {},
  ) {
    this.agentRunStore = new AgentRunStore({
      onOperation: (operation, count) =>
        this.fileSystemBoundary.onReopenOperation?.(operation, count),
    });
    this.dagStateStore = new DagStateStore();
  }

  async create(input: CreateProjectInput): Promise<OpenProject> {
    this.assertNoProjectOpen();
    assertPackagePath(input.packagePath);
    const packagePath = await canonicalProjectPackagePath(input.packagePath);
    const title = input.title.trim();
    if (title.length === 0 || title.length > 200) {
      throw new ProductionProblem(
        "project.title_invalid",
        "Project title must contain between 1 and 200 characters.",
      );
    }

    await assertPathMissing(packagePath);
    const temporaryPackagePath = `${packagePath}.tmp-${randomUUID()}`;
    const manifest = createProjectManifest(title, input.primaryAspectRatio);
    assertProjectDocument(manifest);

    try {
      await mkdir(temporaryPackagePath);
      await createPackageDirectories(temporaryPackagePath);
      await ensureDefaultAgentProfiles(
        temporaryPackagePath,
        this.fileSystemBoundary,
      );
      await this.dagStateStore.create(temporaryPackagePath, manifest.id);
      await atomicWriteFile(
        join(temporaryPackagePath, "project.json"),
        serializeProject(manifest),
      );
      await syncDirectory(temporaryPackagePath);
      await rename(temporaryPackagePath, packagePath);
      await syncDirectory(dirname(packagePath));
    } catch (error) {
      await rm(temporaryPackagePath, { recursive: true, force: true });
      throw asProjectProblem("project.create_failed", error);
    }

    return this.open(packagePath);
  }

  async open(
    packagePath: string,
    expectedRuntimeIdentity?: ProjectRuntimeIdentity,
    resolveCharacterDesignerRuntime?: CharacterDesignerRuntimeResolver,
  ): Promise<OpenProject> {
    this.assertNoProjectOpen();
    assertPackagePath(packagePath);
    const canonicalPackagePath = await canonicalProjectPackagePath(packagePath);
    const rootIdentity = await readProjectRootIdentity(canonicalPackagePath);
    assertExpectedProjectRootIdentity(
      canonicalPackagePath,
      rootIdentity,
      expectedRuntimeIdentity,
    );
    await this.acquireLock(canonicalPackagePath, rootIdentity);

    try {
      await assertProjectRootIdentity(canonicalPackagePath, rootIdentity);
      const serializedProject = await readFile(
        join(canonicalPackagePath, "project.json"),
        "utf8",
      );
      const value: unknown = JSON.parse(serializedProject);
      assertProjectDocument(value);
      if (
        expectedRuntimeIdentity !== undefined &&
        value.id !== expectedRuntimeIdentity.projectId
      ) {
        throw projectRootChangedProblem();
      }
      await assertProjectRootIdentity(canonicalPackagePath, rootIdentity);
      await assertSourceStorageDirectories(canonicalPackagePath);
      await assertCharacterStorageDirectories(canonicalPackagePath);
      await ensureDefaultAgentProfiles(
        canonicalPackagePath,
        this.fileSystemBoundary,
      );
      await reconcileDagState(
        this.dagStateStore,
        canonicalPackagePath,
        value,
        this.fileSystemBoundary,
      );
      await reconcileScriptAnalysisConfiguration(
        this.dagStateStore,
        canonicalPackagePath,
        value,
      );
      await reconcileCharacterDesignConfiguration(
        this.dagStateStore,
        canonicalPackagePath,
        value,
        resolveCharacterDesignerRuntime,
        {
          profileId: value.agentProfileRefs.characterDesigner,
          projectPath: canonicalPackagePath,
          expectedProjectIdentity: {
            projectId: value.id,
            packagePath: canonicalPackagePath,
            device: rootIdentity.dev.toString(),
            inode: rootIdentity.ino.toString(),
          },
        },
      );
      this.currentProject = {
        packagePath: canonicalPackagePath,
        manifest: value,
        revision: projectRevision(serializeProject(value)),
      };
      this.currentProjectRootIdentity = rootIdentity;
      const runRecovery =
        await this.agentRunStore.recoverInterruptedWithSnapshot(
          canonicalPackagePath,
          value.id,
        );
      await reconcileInterruptedScriptAnalysisRuns(
        this.dagStateStore,
        canonicalPackagePath,
        value,
        runRecovery.recoveredRuns,
      );
      await reconcileInterruptedCharacterDesignRuns(
        this.dagStateStore,
        canonicalPackagePath,
        value,
        runRecovery.recoveredRuns,
      );
      await this.reconcileRunningAgentNodes(runRecovery.runs);
      await reconcileDagState(
        this.dagStateStore,
        canonicalPackagePath,
        this.inspect().manifest,
        this.fileSystemBoundary,
      );
      await assertProjectRootIdentity(canonicalPackagePath, rootIdentity);
      return this.currentProject;
    } catch (error) {
      this.currentProject = null;
      this.currentProjectRootIdentity = null;
      await this.releaseLock(canonicalPackagePath, rootIdentity);
      throw asProjectProblem("project.open_failed", error);
    }
  }

  inspect(): OpenProject {
    if (this.currentProject === null) {
      throw new ProductionProblem(
        "project.not_open",
        "No Project is currently open.",
      );
    }
    return this.currentProject;
  }

  async inspectRuntimeIdentity(): Promise<ProjectRuntimeIdentity> {
    const openProject = await this.inspectVerifiedProject();
    const rootIdentity = this.currentProjectRootIdentity;
    if (rootIdentity === null) {
      throw new ProductionProblem(
        "project.not_open",
        "No Project is currently open.",
      );
    }
    return {
      projectId: openProject.manifest.id,
      packagePath: openProject.packagePath,
      device: rootIdentity.dev.toString(),
      inode: rootIdentity.ino.toString(),
    };
  }

  async inspectAgentProfiles(): Promise<AgentProfilesSnapshot> {
    const { packagePath } = await this.inspectVerifiedProject();
    return readAgentProfilesSnapshot(packagePath);
  }

  async inspectProjectSkills(): Promise<ProjectSkill[]> {
    const { packagePath } = await this.inspectVerifiedProject();
    return discoverProjectSkills(packagePath);
  }

  async inspectScriptEditorExecutionProfile(): Promise<ScriptEditorExecutionProfile> {
    const openProject = await this.inspectVerifiedProject();
    const profiles = await readAgentProfilesDocument(openProject.packagePath);
    const profileId = openProject.manifest.agentProfileRefs.scriptEditor;
    const profile = profiles.document.profiles.find(
      (candidate) => candidate.id === profileId,
    );
    if (
      profile === undefined ||
      !profile.enabled ||
      profile.role !== "script_editor" ||
      profile.runner.mode !== "batch"
    ) {
      throw new ProductionProblem(
        "agent.profile_unavailable",
        "The Script Editor Agent Profile is not available for batch execution.",
      );
    }
    try {
      const schemaBytes = await readBoundedRegularFileBytes(
        join(openProject.packagePath, profile.outputSchemaPath),
        maximumAgentOutputSchemaBytes,
      );
      const profileSha256 = sha256(JSON.stringify(profile));
      const outputSchemaSha256 = sha256(schemaBytes);
      return {
        profile,
        profileSha256,
        outputSchemaSha256,
        configurationKey: scriptAnalysisConfigurationKey({
          profileSha256,
          outputSchemaSha256,
        }),
      };
    } catch (error) {
      throw asProjectProblem("agent.output_schema_unavailable", error);
    }
  }

  async inspectCharacterDesignerExecutionProfile(): Promise<CharacterDesignerExecutionProfile> {
    const openProject = await this.inspectVerifiedProject();
    const profiles = await readAgentProfilesDocument(openProject.packagePath);
    const profileId = openProject.manifest.agentProfileRefs.characterDesigner;
    const profile = profiles.document.profiles.find(
      (candidate) => candidate.id === profileId,
    );
    if (
      profile === undefined ||
      !profile.enabled ||
      profile.role !== "character_designer" ||
      profile.runner.mode !== "batch"
    ) {
      throw new ProductionProblem(
        "agent.profile_unavailable",
        "The Character Designer Agent Profile is not available for batch execution.",
      );
    }
    try {
      const schemaBytes = await readBoundedRegularFileBytes(
        join(openProject.packagePath, profile.outputSchemaPath),
        maximumAgentOutputSchemaBytes,
      );
      const profileSha256 = sha256(JSON.stringify(profile));
      const outputSchemaSha256 = sha256(schemaBytes);
      return {
        profile,
        profileSha256,
        outputSchemaSha256,
        configurationKey: characterDesignConfigurationKey({
          profileSha256,
          outputSchemaSha256,
        }),
      };
    } catch (error) {
      throw asProjectProblem("agent.output_schema_unavailable", error);
    }
  }

  async importSourceScript(
    input: ImportSourceScriptInput,
  ): Promise<StoredSourceProjection> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed since it was last read.",
      );
    }

    const { originalFilename, sourceBytes } = await readSourceCandidate(
      input.sourcePath,
    );

    const sourceId = `source_${randomUUID()}`;
    const importedAt = new Date().toISOString();
    const sourceSha256 = sha256(sourceBytes);
    const relativePath = `sources/${sourceId}.${sourceSha256}.txt`;
    const sourceReference: ProjectManifest["sources"][number] = {
      id: sourceId,
      relativePath,
      originalFilename,
      sha256: sourceSha256,
      importedAt,
    };
    const manifest: ProjectManifest = {
      ...openProject.manifest,
      updatedAt: importedAt,
      sources: [...openProject.manifest.sources, sourceReference],
    };
    assertProjectDocument(manifest);

    try {
      await assertSourceStorageDirectories(openProject.packagePath);
      await this.inspectVerifiedProject();
      await atomicCreateOrVerifyFile(
        join(openProject.packagePath, relativePath),
        sourceBytes,
        maximumSourceScriptBytes,
      );
      await this.replaceManifestWithDerivedState(
        manifest,
        openProject.revision,
        async () =>
        this.dagStateStore.registerSource(
          openProject.packagePath,
          openProject.manifest.id,
          sourceId,
          sourceSha256,
        ),
      );
    } catch (error) {
      throw asProjectProblem("source.import_failed", error);
    }

    return sourceProjection(sourceReference);
  }

  async replaceSourceScript(
    input: ReplaceSourceScriptInput,
  ): Promise<StoredSourceProjection> {
    const openProject = await this.inspectVerifiedProject();
    const sourceReference = findSourceReference(
      openProject.manifest,
      input.sourceId,
    );
    if (sourceReference.sha256 !== input.expectedSourceSha256) {
      throw new ProductionProblem(
        "source.changed",
        "The Source Script changed since it was last read.",
      );
    }

    const { originalFilename, sourceBytes } = await readSourceCandidate(
      input.sourcePath,
    );

    const importedAt = new Date().toISOString();
    const sourceSha256 = sha256(sourceBytes);
    const relativePath = `sources/${sourceReference.id}.${sourceSha256}.txt`;
    if (sourceSha256 === sourceReference.sha256) {
      try {
        await assertSourceStorageDirectories(openProject.packagePath);
        await this.inspectVerifiedProject();
        await atomicCreateOrVerifyFile(
          join(openProject.packagePath, sourceReference.relativePath),
          sourceBytes,
          maximumSourceScriptBytes,
        );
      } catch (error) {
        throw asProjectProblem("source.replace_failed", error);
      }
      return sourceProjection(sourceReference);
    }
    if (
      sourceReference.narrationMasterPath !== undefined &&
      input.confirmLockedMasterInvalidation !== true
    ) {
      throw new ProductionProblem(
        "narration.confirmation_required",
        "Replacing this Source Script will invalidate its locked Narration Master.",
      );
    }
    const {
      narrationOverridePath: _previousNarrationOverridePath,
      narrationOverrideSha256: _previousNarrationOverrideSha256,
      narrationMasterPath: _previousNarrationMasterPath,
      narrationMasterSha256: _previousNarrationMasterSha256,
      characterDesignsPath: _previousCharacterDesignsPath,
      characterDesignsSha256: _previousCharacterDesignsSha256,
      ...sourceWithoutNarrationState
    } = sourceReference;
    const updatedSource = {
      ...sourceWithoutNarrationState,
      relativePath,
      originalFilename,
      sha256: sourceSha256,
      importedAt,
    };
    const manifest: ProjectManifest = {
      ...openProject.manifest,
      updatedAt: importedAt,
      sources: openProject.manifest.sources.map((candidate) =>
        candidate.id === input.sourceId ? updatedSource : candidate,
      ),
      episodes: openProject.manifest.episodes.map((episode) =>
        episode.sourceId === input.sourceId
          ? { ...episode, status: "needs_attention" }
          : episode,
      ),
    };
    assertProjectDocument(manifest);
    try {
      await assertSourceStorageDirectories(openProject.packagePath);
      await this.inspectVerifiedProject();
      await atomicCreateOrVerifyFile(
        join(openProject.packagePath, relativePath),
        sourceBytes,
        maximumSourceScriptBytes,
      );
      await this.replaceManifestWithDerivedState(
        manifest,
        openProject.revision,
        async () =>
        this.dagStateStore.invalidateSource(
          openProject.packagePath,
          openProject.manifest.id,
          input.sourceId,
          sourceSha256,
        ),
      );
    } catch (error) {
      throw asProjectProblem("source.replace_failed", error);
    }
    return sourceProjection(updatedSource, "stale");
  }

  async inspectSources(): Promise<{
    revision: string;
    sources: StoredSourceProjection[];
    stageStates: ProductionStageStates;
  }> {
    const openProject = await this.inspectVerifiedProject();
    await assertSourceStorageDirectories(openProject.packagePath);
    await this.inspectVerifiedProject();
    let configurationKey: string | null = null;
    if (
      openProject.manifest.sources.some(
        ({ analysisPath }) => analysisPath !== undefined,
      )
    ) {
      try {
        configurationKey = (await this.inspectScriptEditorExecutionProfile())
          .configurationKey;
      } catch (error) {
        if (!isAnalysisConfigurationUnavailable(error)) {
          throw error;
        }
      }
    }
    const baseSources = await Promise.all(
      openProject.manifest.sources.map(async (source) =>
        sourceProjection(
          source,
          await analysisStatusForSource(
            openProject.packagePath,
            source,
            configurationKey,
            this.fileSystemBoundary,
          ),
        ),
      ),
    );
    const dagState = await reconcileDagState(
      this.dagStateStore,
      openProject.packagePath,
      openProject.manifest,
      this.fileSystemBoundary,
    );
    const sources = baseSources.map((source) => {
      const analysis = scriptAnalysisNode(dagState, source.id);
      return {
        ...source,
        analysisStatus: sourceAnalysisStatusFromDag(
          source.analysisStatus,
          analysis,
        ),
      };
    });
    return {
      revision: openProject.revision,
      sources,
      stageStates: productionStageStates(dagState, sources),
    };
  }

  async loadSourceScript(
    sourceId: string,
    expectedSha256?: string,
  ): Promise<LoadedSourceScript> {
    const openProject = await this.inspectVerifiedProject();
    await assertSourceStorageDirectories(openProject.packagePath);
    await this.inspectVerifiedProject();
    const sourceReference = findSourceReference(openProject.manifest, sourceId);
    if (
      expectedSha256 !== undefined &&
      sourceReference.sha256 !== expectedSha256
    ) {
      throw new ProductionProblem(
        "source.changed",
        "The Source Script changed since the analysis was requested.",
      );
    }

    let sourceBytes: Buffer;
    let sourceText: string;
    try {
      sourceBytes = await readBoundedRegularFileBytes(
        join(openProject.packagePath, sourceReference.relativePath),
        maximumSourceScriptBytes,
      );
      sourceText = fatalUtf8Decoder.decode(sourceBytes);
    } catch (error) {
      if (error instanceof BoundedRegularFileProblem) {
        throw asProjectProblem(sourceReadProblemCode(error), error);
      }
      throw asProjectProblem("source.encoding_invalid", error);
    }

    if (sha256(sourceBytes) !== sourceReference.sha256) {
      throw new ProductionProblem(
        "source.changed",
        "The imported Source Script no longer matches its recorded checksum.",
      );
    }
    return {
      source: sourceProjection(sourceReference),
      sourceText,
    };
  }

  async persistSourceAnalysis(
    sourceId: string,
    expectedSourceSha256: string,
    configurationKey: string,
    cacheKey: string,
    analysis: unknown,
  ): Promise<StoredSourceAnalysisArtifact> {
    const artifact = await this.stageSourceAnalysis(
      sourceId,
      expectedSourceSha256,
      cacheKey,
      analysis,
    );
    await this.activateSourceAnalysis(
      sourceId,
      expectedSourceSha256,
      configurationKey,
      cacheKey,
      artifact,
    );
    return artifact;
  }

  async stageSourceAnalysis(
    sourceId: string,
    expectedSourceSha256: string,
    cacheKey: string,
    analysis: unknown,
  ): Promise<StoredSourceAnalysisArtifact> {
    const openProject = await this.inspectVerifiedProject();
    const sourceReference = findSourceReference(openProject.manifest, sourceId);
    if (sourceReference.sha256 !== expectedSourceSha256) {
      throw new ProductionProblem(
        "source.changed",
        "The Source Script changed before its analysis could be saved.",
      );
    }
    const serialized = `${JSON.stringify(analysis, null, 2)}\n`;
    if (Buffer.byteLength(serialized, "utf8") > maximumAnalysisBytes) {
      throw new ProductionProblem(
        "source.analysis_too_large",
        "The Source Script analysis exceeds the supported file size.",
      );
    }
    const analysisSha256 = sha256(serialized);
    const analysisPath =
      `sources/analysis/${sourceId}.${cacheKey}.` +
      `${analysisSha256}.analysis.json`;

    try {
      await assertSourceStorageDirectories(openProject.packagePath);
      await this.loadSourceScript(sourceId, expectedSourceSha256);
      await createOrVerifySourceStorageFile(
        openProject.packagePath,
        analysisPath,
        serialized,
        maximumAnalysisBytes,
        this.fileSystemBoundary,
      );
      await this.loadSourceScript(sourceId, expectedSourceSha256);
    } catch (error) {
      throw asProjectProblem("source.analysis_save_failed", error);
    }
    return { relativePath: analysisPath, sha256: analysisSha256 };
  }

  async assertSourceAnalysisCanStart(
    sourceId: string,
    expectedSourceSha256: string,
    confirmLockedMasterInvalidation: boolean,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    if (source.sha256 !== expectedSourceSha256) {
      throw new ProductionProblem(
        "source.changed",
        "The Source Script changed before its analysis could start.",
      );
    }
    if (source.narrationMasterPath === undefined) {
      return;
    }
    await readNarrationMaster(
      openProject.packagePath,
      openProject.manifest.id,
      source,
      this.fileSystemBoundary,
    );
    if (!confirmLockedMasterInvalidation) {
      throw new ProductionProblem(
        "narration.confirmation_required",
        "Reanalyzing this Source Script will invalidate its locked Narration Master.",
      );
    }
  }

  async activateSourceAnalysis(
    sourceId: string,
    expectedSourceSha256: string,
    configurationKey: string,
    cacheKey: string,
    artifact: StoredSourceAnalysisArtifact,
    confirmLockedMasterInvalidation = false,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const sourceReference = findSourceReference(openProject.manifest, sourceId);
    if (sourceReference.sha256 !== expectedSourceSha256) {
      throw new ProductionProblem(
        "source.changed",
        "The Source Script changed before its analysis could be activated.",
      );
    }
    const expectedAnalysisPath =
      `sources/analysis/${sourceId}.${cacheKey}.` +
      `${artifact.sha256}.analysis.json`;
    if (
      artifact.relativePath !== expectedAnalysisPath ||
      !/^[a-f0-9]{64}$/u.test(artifact.sha256)
    ) {
      throw new ProductionProblem(
        "source.analysis_invalid",
        "The staged Source Script analysis reference is invalid.",
      );
    }

    try {
      await assertSourceStorageDirectories(openProject.packagePath);
      const serialized = await readSourceStorageContentAddressedUtf8(
        openProject.packagePath,
        artifact.relativePath,
        maximumAnalysisBytes,
        artifact.sha256,
        this.fileSystemBoundary,
      );
      if (serialized === null) {
        throw new ProductionProblem(
          "source.analysis_invalid",
          "The staged Source Script analysis no longer matches its checksum.",
        );
      }
      await this.loadSourceScript(sourceId, expectedSourceSha256);
      const previousAnalysisSha256 =
        sourceReference.analysisPath === undefined
          ? null
          : analysisContentSha256(sourceReference.analysisPath);
      const analysisContentChanged =
        previousAnalysisSha256 !== artifact.sha256;
      const replacesExistingAnalysis =
        previousAnalysisSha256 !== null && analysisContentChanged;
      if (
        analysisContentChanged &&
        sourceReference.narrationMasterPath !== undefined
      ) {
        await readNarrationMaster(
          openProject.packagePath,
          openProject.manifest.id,
          sourceReference,
          this.fileSystemBoundary,
        );
        if (!confirmLockedMasterInvalidation) {
          throw new ProductionProblem(
            "narration.confirmation_required",
            "Activating the new analysis will invalidate its locked Narration Master.",
          );
        }
      }
      if (
        sourceReference.analysisPath === artifact.relativePath &&
        sourceReference.analysisCacheKey === cacheKey &&
        sourceReference.analysisConfigurationKey === configurationKey
      ) {
        return;
      }
      const updatedAt = new Date().toISOString();
      const sourceAuthority = analysisContentChanged
        ? withoutCharacterDesignReference(
            withoutNarrationMasterReference(sourceReference),
          )
        : sourceReference;
      const updatedSource = {
        ...sourceAuthority,
        analysisPath: artifact.relativePath,
        analysisCacheKey: cacheKey,
        analysisConfigurationKey: configurationKey,
      };
      const manifest: ProjectManifest = {
        ...openProject.manifest,
        updatedAt,
        sources: openProject.manifest.sources.map((candidate) =>
          candidate.id === sourceId ? updatedSource : candidate,
        ),
        episodes: analysisContentChanged
          ? openProject.manifest.episodes.map((episode) =>
              episode.sourceId === sourceId
                ? { ...episode, status: "needs_attention" }
                : episode,
            )
          : openProject.manifest.episodes,
      };
      assertProjectDocument(manifest);
      if (replacesExistingAnalysis) {
        await this.replaceManifestWithDerivedState(
          manifest,
          openProject.revision,
          () =>
          this.dagStateStore.invalidateScriptAnalysisDependants(
            openProject.packagePath,
            openProject.manifest.id,
            sourceId,
          ),
        );
      } else {
        await this.replaceManifest(manifest, openProject.revision);
      }
    } catch (error) {
      throw asProjectProblem("source.analysis_save_failed", error);
    }
  }

  async readSourceAnalysisArtifact(
    sourceId: string,
    cacheKey: string,
    artifact: StoredSourceAnalysisArtifact,
  ): Promise<unknown | null> {
    const openProject = await this.inspectVerifiedProject();
    const expectedPath =
      `sources/analysis/${sourceId}.${cacheKey}.` +
      `${artifact.sha256}.analysis.json`;
    if (
      artifact.relativePath !== expectedPath ||
      !/^[a-f0-9]{64}$/u.test(artifact.sha256)
    ) {
      return null;
    }
    try {
      await assertSourceStorageDirectories(openProject.packagePath);
      const serialized = await readSourceStorageContentAddressedUtf8(
        openProject.packagePath,
        artifact.relativePath,
        maximumAnalysisBytes,
        artifact.sha256,
        this.fileSystemBoundary,
      );
      await this.inspectVerifiedProject();
      if (serialized === null) {
        return null;
      }
      return JSON.parse(serialized) as unknown;
    } catch (error) {
      if (error instanceof SyntaxError) {
        return null;
      }
      if (error instanceof BoundedRegularFileProblem) {
        if (error.reason === "symlink") {
          throw projectSymlinkProblem();
        }
        return null;
      }
      throw asProjectProblem("source.analysis_invalid", error);
    }
  }

  async beginAgentRun(document: AgentRunDocument): Promise<AgentRunDocument> {
    const openProject = await this.inspectVerifiedProject();
    try {
      const persisted = await this.agentRunStore.begin(
        openProject.packagePath,
        openProject.manifest.id,
        document,
      );
      await this.inspectVerifiedProject();
      return persisted;
    } catch (error) {
      throw asProjectProblem("agent.run_persistence_failed", error);
    }
  }

  async finishAgentRun(
    runId: string,
    outcome: AgentRunTerminalOutcome,
  ): Promise<AgentRunDocument> {
    const openProject = await this.inspectVerifiedProject();
    try {
      const persisted = await this.agentRunStore.finish(
        openProject.packagePath,
        openProject.manifest.id,
        runId,
        outcome,
      );
      await this.inspectVerifiedProject();
      return persisted;
    } catch (error) {
      throw asProjectProblem("agent.run_persistence_failed", error);
    }
  }

  async markSourceAnalysisSucceeded(
    sourceId: string,
    inputHashes: ScriptAnalysisInputHashes,
    artifact?: StoredSourceAnalysisArtifact,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    if (source.sha256 !== inputHashes.source_sha256) {
      throw new ProductionProblem(
        "source.changed",
        "The Source Script changed before its production state could be saved.",
      );
    }
    const output =
      artifact ??
      (source.analysisPath === undefined
        ? undefined
        : {
            relativePath: source.analysisPath,
            sha256: analysisContentSha256(source.analysisPath),
          });
    if (output === undefined || !/^[a-f0-9]{64}$/u.test(output.sha256)) {
      throw new ProductionProblem(
        "source.analysis_invalid",
        "The Source Script analysis artifact is unavailable.",
      );
    }
    try {
      await this.dagStateStore.markScriptAnalysisSucceeded(
        openProject.packagePath,
        openProject.manifest.id,
        sourceId,
        inputHashes,
        {
          name: "script_analysis",
          artifactId: `artifact_script_analysis_${sourceId}`,
          sha256: output.sha256,
        },
      );
      await this.inspectVerifiedProject();
    } catch (error) {
      throw asProjectProblem("source.analysis_save_failed", error);
    }
  }

  async markSourceAnalysisRunning(
    sourceId: string,
    inputHashes: ScriptAnalysisInputHashes,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    if (source.sha256 !== inputHashes.source_sha256) {
      throw new ProductionProblem(
        "source.changed",
        "The Source Script changed before its production state could be saved.",
      );
    }
    try {
      await this.dagStateStore.markScriptAnalysisRunning(
        openProject.packagePath,
        openProject.manifest.id,
        sourceId,
        inputHashes,
      );
      await this.inspectVerifiedProject();
    } catch (error) {
      throw asProjectProblem("source.analysis_save_failed", error);
    }
  }

  async markSourceAnalysisFailed(
    sourceId: string,
    problem: AgentRunProblem,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    findSourceReference(openProject.manifest, sourceId);
    try {
      await this.dagStateStore.markScriptAnalysisFailed(
        openProject.packagePath,
        openProject.manifest.id,
        sourceId,
        dagProblemFromAgentRun(problem),
      );
      await this.inspectVerifiedProject();
    } catch (error) {
      throw asProjectProblem("source.analysis_save_failed", error);
    }
  }

  async invalidateSourceAnalysis(sourceId: string): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    try {
      await this.dagStateStore.invalidateScriptAnalysis(
        openProject.packagePath,
        openProject.manifest.id,
        sourceId,
        source.sha256,
      );
      await this.inspectVerifiedProject();
    } catch (error) {
      throw asProjectProblem("source.analysis_save_failed", error);
    }
  }

  async inspectSourceAnalysisDagState(
    sourceId: string,
  ): Promise<SourceAnalysisDagState> {
    const openProject = await this.inspectVerifiedProject();
    findSourceReference(openProject.manifest, sourceId);
    try {
      const state = await this.dagStateStore.inspect(
        openProject.packagePath,
        openProject.manifest.id,
      );
      const node = scriptAnalysisNode(state, sourceId);
      return {
        status: node.status,
        problem:
          node.problem === undefined
            ? null
            : {
                code: node.problem.code,
                messageKey: node.problem.messageKey,
                retryable: node.problem.retryable,
              },
      };
    } catch (error) {
      throw asProjectProblem("source.analysis_invalid", error);
    }
  }

  async markCharacterDesignsRunning(
    sourceId: string,
    inputHashes: CharacterDesignInputHashes,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    findSourceReference(openProject.manifest, sourceId);
    try {
      await this.dagStateStore.markCharacterDesignsRunning(
        openProject.packagePath,
        openProject.manifest.id,
        sourceId,
        inputHashes,
      );
      await this.inspectVerifiedProject();
    } catch (error) {
      throw asProjectProblem("character_designs.save_failed", error);
    }
  }

  async markCharacterDesignsSucceeded(
    sourceId: string,
    inputHashes: CharacterDesignInputHashes,
    artifact: StoredCharacterDesignArtifact,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    findSourceReference(openProject.manifest, sourceId);
    try {
      await this.dagStateStore.markCharacterDesignsSucceeded(
        openProject.packagePath,
        openProject.manifest.id,
        sourceId,
        inputHashes,
        {
          name: "character_designs",
          artifactId: `artifact_character_designs_${sourceId}`,
          sha256: artifact.sha256,
        },
      );
      await this.inspectVerifiedProject();
    } catch (error) {
      throw asProjectProblem("character_designs.save_failed", error);
    }
  }

  private async refreshCharacterDesignArtifact(
    sourceId: string,
    artifact: StoredCharacterDesignArtifact,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const state = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const node = state.nodes.find(
      (candidate) =>
        candidate.type === "characters.extract" &&
        candidate.scope.sourceId === sourceId,
    );
    if (node?.status !== "succeeded") {
      return;
    }
    await this.markCharacterDesignsSucceeded(
      sourceId,
      node.inputHashes as CharacterDesignInputHashes,
      artifact,
    );
  }

  async markCharacterDesignsFailed(
    sourceId: string,
    problem: AgentRunProblem,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    findSourceReference(openProject.manifest, sourceId);
    try {
      await this.dagStateStore.markCharacterDesignsFailed(
        openProject.packagePath,
        openProject.manifest.id,
        sourceId,
        dagProblemFromAgentRun(problem),
      );
      await this.inspectVerifiedProject();
    } catch (error) {
      throw asProjectProblem("character_designs.save_failed", error);
    }
  }

  async inspectCharacterDesignDagState(
    sourceId: string,
  ): Promise<CharacterDesignDagState> {
    const openProject = await this.inspectVerifiedProject();
    findSourceReference(openProject.manifest, sourceId);
    try {
      const state = await this.dagStateStore.inspect(
        openProject.packagePath,
        openProject.manifest.id,
      );
      const node = state.nodes.find(
        (candidate) =>
          candidate.type === "characters.extract" &&
          candidate.scope.sourceId === sourceId,
      );
      if (node === undefined) {
        throw new ProductionProblem(
          "character_designs.invalid",
          "The Character Design production node is unavailable.",
        );
      }
      return {
        status: node.status,
        problem:
          node.problem === undefined
            ? null
            : {
                code: node.problem.code,
                messageKey: node.problem.messageKey,
                retryable: node.problem.retryable,
              },
      };
    } catch (error) {
      throw asProjectProblem("character_designs.invalid", error);
    }
  }

  async findAgentRunRetry(input: {
    sourceId: string;
    profileId: string;
    cacheFingerprint: string;
  }): Promise<AgentRunDocument | null> {
    const openProject = await this.inspectVerifiedProject();
    try {
      const candidate = await this.agentRunStore.findRetry(
        openProject.packagePath,
        openProject.manifest.id,
        input,
      );
      await this.inspectVerifiedProject();
      return candidate;
    } catch (error) {
      throw asProjectProblem("agent.run_persistence_failed", error);
    }
  }

  async readSourceAnalysis(sourceId: string): Promise<unknown | null> {
    const openProject = await this.inspectVerifiedProject();
    await assertSourceStorageDirectories(openProject.packagePath);
    await this.inspectVerifiedProject();
    const sourceReference = findSourceReference(openProject.manifest, sourceId);
    if (sourceReference.analysisPath === undefined) {
      return null;
    }
    try {
      const serialized = await readSourceStorageContentAddressedUtf8(
        openProject.packagePath,
        sourceReference.analysisPath,
        maximumAnalysisBytes,
        analysisContentSha256(sourceReference.analysisPath),
        this.fileSystemBoundary,
      );
      if (serialized === null) {
        return null;
      }
      return JSON.parse(serialized) as unknown;
    } catch (error) {
      if (error instanceof SyntaxError) {
        return null;
      }
      if (error instanceof BoundedRegularFileProblem) {
        if (error.reason === "symlink") {
          throw projectSymlinkProblem();
        }
        if (error.reason !== "not_regular") {
          return null;
        }
      }
      throw asProjectProblem("source.analysis_invalid", error);
    }
  }

  async prepareCharacterDesignInput(
    sourceId: string,
    expectedSourceSha256: string,
  ): Promise<PreparedCharacterDesignInput> {
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    if (source.sha256 !== expectedSourceSha256) {
      throw new ProductionProblem(
        "source.changed",
        "The Source Script changed before Character Designs could be prepared.",
      );
    }
    const loaded = await this.loadSourceScript(sourceId, expectedSourceSha256);
    const storedAnalysis = await this.readSourceAnalysis(sourceId);
    if (source.analysisPath === undefined || storedAnalysis === null) {
      throw new ProductionProblem(
        "source.analysis_required",
        "Analyze the current Source Script before extracting Character Designs.",
      );
    }
    const analysisSha256 = analysisContentSha256(source.analysisPath);
    let analysis: ScriptAnalysisDocument;
    try {
      analysis = assertValidScriptAnalysis(storedAnalysis, {
        sourceId,
        sourceSha256: source.sha256,
        agentRunId: narrationAnalysisRunId(storedAnalysis),
        sourceText: loaded.sourceText,
      });
    } catch (error) {
      throw new ProductionProblem(
        "source.analysis_required",
        "The current Script Analysis is not available for Character Designs.",
        { cause: error },
      );
    }
    const dagState = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const analysisNode = scriptAnalysisNode(dagState, sourceId);
    if (
      analysisNode.status !== "succeeded" ||
      analysisNode.outputs.length !== 1 ||
      analysisNode.outputs[0]!.sha256 !== analysisSha256
    ) {
      throw new ProductionProblem(
        "source.analysis_required",
        "Complete Script Analysis before extracting Character Designs.",
      );
    }
    return {
      projectId: openProject.manifest.id,
      source: loaded.source,
      sourceText: loaded.sourceText,
      analysis,
      analysisSha256,
    };
  }

  async readCharacterDesignCatalog(
    sourceId: string,
  ): Promise<CharacterDesignCatalogDocument | null> {
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    if (
      source.characterDesignsPath === undefined ||
      source.characterDesignsSha256 === undefined
    ) {
      return null;
    }
    if (source.analysisPath === undefined) {
      throw new ProductionProblem(
        "character_designs.invalid",
        "The Character Design catalog has no matching Script Analysis.",
      );
    }
    try {
      await assertCharacterStorageDirectories(openProject.packagePath);
      const serialized = await readContentAddressedUtf8(
        join(openProject.packagePath, source.characterDesignsPath),
        maximumCharacterDesignCatalogBytes,
        source.characterDesignsSha256,
      );
      await this.inspectVerifiedProject();
      if (serialized === null) {
        throw new ProductionProblem(
          "character_designs.invalid",
          "The Character Design catalog no longer matches its checksum.",
        );
      }
      const catalog = assertValidCharacterDesignCatalog(JSON.parse(serialized), {
        projectId: openProject.manifest.id,
        sourceId,
        sourceSha256: source.sha256,
        analysisSha256: analysisContentSha256(source.analysisPath),
      });
      for (const design of catalog.characterDesigns) {
        if (design.localReferences.length === 0) {
          continue;
        }
        await assertRealDirectory(
          join(
            openProject.packagePath,
            "characters/references",
            design.id,
          ),
        );
        for (const reference of design.localReferences) {
          await assertLocalReferenceMetadata(
            join(openProject.packagePath, reference.relativePath),
            reference.mediaType,
          );
        }
      }
      await this.inspectVerifiedProject();
      return catalog;
    } catch (error) {
      throw asProjectProblem("character_designs.invalid", error);
    }
  }

  async persistCharacterDesignerOutput(
    output: CharacterDesignerOutputDocument,
    expectedAgentRunId: string,
  ): Promise<StoredCharacterDesignerOutputArtifact> {
    const openProject = await this.inspectVerifiedProject();
    const loaded = await this.loadSourceScript(output.sourceId);
    const source = findSourceReference(openProject.manifest, output.sourceId);
    if (source.analysisPath === undefined) {
      throw new ProductionProblem(
        "source.analysis_required",
        "Complete Script Analysis before saving Character Designer output.",
      );
    }
    const validated = assertValidCharacterDesignerOutput(output, {
      sourceId: source.id,
      sourceSha256: source.sha256,
      analysisSha256: analysisContentSha256(source.analysisPath),
      agentRunId: expectedAgentRunId,
      sourceTextLength: loaded.sourceText.length,
    });
    const serialized = `${JSON.stringify(validated, null, 2)}\n`;
    if (
      Buffer.byteLength(serialized, "utf8") >
      maximumCharacterDesignerOutputBytes
    ) {
      throw new ProductionProblem(
        "character_designer.resource_limit",
        "The Character Designer output exceeds the supported file size.",
      );
    }
    const outputSha256 = sha256(serialized);
    const relativePath =
      `agents/outputs/${outputSha256}.` +
      "character-designer-output.json";
    try {
      await assertAgentOutputStorageDirectories(openProject.packagePath);
      await this.inspectVerifiedProject();
      await createOrVerifyProjectStorageFile(
        openProject.packagePath,
        relativePath,
        serialized,
        maximumCharacterDesignerOutputBytes,
        "character_designer_output",
        this.fileSystemBoundary,
      );
      await this.inspectVerifiedProject();
      return { relativePath, sha256: outputSha256 };
    } catch (error) {
      throw asProjectProblem("character_designs.save_failed", error);
    }
  }

  async readCharacterDesignerAgentOutput(
    run: AgentRunDocument,
  ): Promise<CharacterDesignerOutputDocument | null> {
    const openProject = await this.inspectVerifiedProject();
    const artifact = run.output;
    if (
      run.projectId !== openProject.manifest.id ||
      run.role !== "character_designer" ||
      run.status !== "succeeded" ||
      run.sourceId === undefined ||
      artifact === undefined ||
      artifact.schemaId !== CHARACTER_DESIGNER_OUTPUT_SCHEMA_ID ||
      artifact.relativePath !==
        `agents/outputs/${artifact.sha256}.character-designer-output.json`
    ) {
      return null;
    }
    const source = findSourceReference(openProject.manifest, run.sourceId);
    if (source.analysisPath === undefined) {
      return null;
    }
    try {
      await assertAgentOutputStorageDirectories(openProject.packagePath);
      const serialized = await readContentAddressedUtf8(
        join(openProject.packagePath, artifact.relativePath),
        maximumCharacterDesignerOutputBytes,
        artifact.sha256,
      );
      await this.inspectVerifiedProject();
      if (serialized === null) {
        return null;
      }
      const loaded = await this.loadSourceScript(source.id);
      return assertValidCharacterDesignerOutput(JSON.parse(serialized), {
        sourceId: source.id,
        sourceSha256: source.sha256,
        analysisSha256: analysisContentSha256(source.analysisPath),
        agentRunId: run.id,
        sourceTextLength: loaded.sourceText.length,
      });
    } catch (error) {
      if (
        error instanceof SyntaxError ||
        error instanceof CharacterDesignContractProblem
      ) {
        return null;
      }
      if (error instanceof BoundedRegularFileProblem) {
        if (error.reason === "symlink") {
          throw projectSymlinkProblem();
        }
        return null;
      }
      throw asProjectProblem("character_designs.invalid", error);
    }
  }

  async persistCharacterDesignCatalog(
    catalog: CharacterDesignCatalogDocument,
    expectedProjectRevision?: string,
  ): Promise<StoredCharacterDesignArtifact> {
    const openProject = await this.inspectVerifiedProject();
    if (
      expectedProjectRevision !== undefined &&
      openProject.revision !== expectedProjectRevision
    ) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before Character Designs could be saved.",
      );
    }
    const source = findSourceReference(openProject.manifest, catalog.sourceId);
    if (source.analysisPath === undefined) {
      throw new ProductionProblem(
        "source.analysis_required",
        "Complete Script Analysis before saving Character Designs.",
      );
    }
    const validated = assertValidCharacterDesignCatalog(catalog, {
      projectId: openProject.manifest.id,
      sourceId: source.id,
      sourceSha256: source.sha256,
      analysisSha256: analysisContentSha256(source.analysisPath),
    });
    const serialized = `${JSON.stringify(validated, null, 2)}\n`;
    if (
      Buffer.byteLength(serialized, "utf8") > maximumCharacterDesignCatalogBytes
    ) {
      throw new ProductionProblem(
        "character_designs.resource_limit",
        "The Character Design catalog exceeds the supported file size.",
      );
    }
    const catalogSha256 = sha256(serialized);
    const relativePath =
      `characters/${source.id}.${source.sha256}.` +
      `${catalogSha256}.character-designs.json`;
    try {
      await assertCharacterStorageDirectories(openProject.packagePath);
      await this.prepareCharacterDesignInput(source.id, source.sha256);
      await createOrVerifyProjectStorageFile(
        openProject.packagePath,
        relativePath,
        serialized,
        maximumCharacterDesignCatalogBytes,
        "character_catalog",
        this.fileSystemBoundary,
      );
      await this.prepareCharacterDesignInput(source.id, source.sha256);
      const currentProject = await this.inspectVerifiedProject();
      if (currentProject.revision !== openProject.revision) {
        throw new ProductionProblem(
          "project.revision_stale",
          "The Project changed before Character Designs could be saved.",
        );
      }
      const manifest: ProjectManifest = {
        ...currentProject.manifest,
        updatedAt: new Date().toISOString(),
        sources: currentProject.manifest.sources.map((candidate) =>
          candidate.id === source.id
            ? {
                ...candidate,
                characterDesignsPath: relativePath,
                characterDesignsSha256: catalogSha256,
              }
            : candidate,
        ),
      };
      assertProjectDocument(manifest);
      await this.replaceManifest(manifest, openProject.revision);
      return { relativePath, sha256: catalogSha256 };
    } catch (error) {
      throw asProjectProblem("character_designs.save_failed", error);
    }
  }

  async updateCharacterDesignCatalog(
    input: UpdateCharacterDesignCatalogInput,
    dependencies: readonly CharacterIdentityPromptDependency[],
    beforeCommit: (
      impact: CharacterDesignCatalogMutationResult["invalidation"],
    ) => void | Promise<void> = () => {},
  ): Promise<CharacterDesignCatalogMutationResult> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed since Character Designs were last read.",
      );
    }
    const catalog = await this.readCharacterDesignCatalog(input.sourceId);
    if (catalog === null) {
      throw new ProductionProblem(
        "character_designs.required",
        "Generate Character Designs before editing them.",
      );
    }
    if (catalog.revision !== input.expectedCatalogRevision) {
      throw new ProductionProblem(
        "character_designs.revision_stale",
        "Character Designs changed since they were last read.",
      );
    }
    let result: CharacterDesignCatalogMutationResult;
    try {
      result = applyCharacterDesignCatalogChange(
        catalog,
        input.change,
        dependencies,
      );
    } catch (error) {
      throw asProjectProblem("character_designs.change_invalid", error);
    }
    if (result.catalog === catalog) {
      return result;
    }
    await beforeCommit(result.invalidation);
    const artifact = await this.persistCharacterDesignCatalog(
      result.catalog,
      input.expectedProjectRevision,
    );
    await this.refreshCharacterDesignArtifact(input.sourceId, artifact);
    return result;
  }

  async importCharacterReference(
    input: ImportCharacterReferenceInput,
    dependencies: readonly CharacterIdentityPromptDependency[],
    beforeCommit: (
      impact: CharacterDesignCatalogMutationResult["invalidation"],
    ) => void | Promise<void> = () => {},
  ): Promise<CharacterDesignCatalogMutationResult> {
    const operation = this.characterReferenceImportQueue.then(() =>
      this.performCharacterReferenceImport(input, dependencies, beforeCommit),
    );
    this.characterReferenceImportQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async performCharacterReferenceImport(
    input: ImportCharacterReferenceInput,
    dependencies: readonly CharacterIdentityPromptDependency[],
    beforeCommit: (
      impact: CharacterDesignCatalogMutationResult["invalidation"],
    ) => void | Promise<void>,
  ): Promise<CharacterDesignCatalogMutationResult> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed since Character Designs were last read.",
      );
    }
    const catalog = await this.readCharacterDesignCatalog(input.sourceId);
    if (catalog === null) {
      throw new ProductionProblem(
        "character_designs.required",
        "Generate Character Designs before importing a Local Reference.",
      );
    }
    if (catalog.revision !== input.expectedCatalogRevision) {
      throw new ProductionProblem(
        "character_designs.revision_stale",
        "Character Designs changed since they were last read.",
      );
    }
    const design = catalog.characterDesigns.find(
      ({ id }) => id === input.characterDesignId,
    );
    if (design === undefined) {
      throw new ProductionProblem(
        "character_designs.change_invalid",
        "The Character Design could not be found.",
      );
    }

    const candidate = await readLocalReferenceCandidate(input.sourcePath);
    const existing = design.localReferences.find(
      ({ sha256: referenceSha256 }) => referenceSha256 === candidate.sha256,
    );
    if (existing !== undefined) {
      return {
        catalog,
        invalidation: {
          promptIds: [],
          imageJobIds: [],
          candidateSelectionIds: [],
          renderIds: [],
        },
      };
    }
    const relativePath =
      `characters/references/${design.id}/` +
      `${candidate.sha256}.${candidate.extension}`;
    const reference = {
      id: `local_reference_${sha256(
        `${design.id}\u0000${candidate.sha256}`,
      )}`,
      relativePath,
      sha256: candidate.sha256,
      mediaType: candidate.mediaType,
    } as const;
    const next = structuredClone(catalog);
    const nextDesign = next.characterDesigns.find(({ id }) => id === design.id)!;
    nextDesign.localReferences.push(reference);
    nextDesign.approvalStatus = "unapproved";
    nextDesign.userEdited = true;
    next.revision += 1;
    const invalidation = characterIdentityInvalidationImpact(
      catalog,
      { kind: "character_design", characterDesignId: design.id },
      dependencies,
    );
    let createdReference: CreatedFileIdentity | null = null;
    const destinationPath = join(openProject.packagePath, relativePath);
    try {
      assertValidCharacterDesignCatalog(next, {
        projectId: catalog.projectId,
        sourceId: catalog.sourceId,
        sourceSha256: catalog.sourceSha256,
        analysisSha256: catalog.analysisSha256,
      });
      await assertCharacterStorageDirectories(openProject.packagePath);
      const designDirectory = join(
        openProject.packagePath,
        "characters/references",
        design.id,
      );
      await ensureRealDirectory(designDirectory);
      const characterStorageIdentities =
        await captureCharacterStorageDirectoryIdentities(
          openProject.packagePath,
          design.id,
        );
      const currentProject = await this.inspectVerifiedProject();
      if (currentProject.revision !== input.expectedProjectRevision) {
        throw new ProductionProblem(
          "project.revision_stale",
          "The Project changed before the Local Reference could be saved.",
        );
      }
      const currentCatalog = await this.readCharacterDesignCatalog(
        input.sourceId,
      );
      if (currentCatalog?.revision !== input.expectedCatalogRevision) {
        throw new ProductionProblem(
          "character_designs.revision_stale",
          "Character Designs changed before the Local Reference could be saved.",
        );
      }
      await beforeCommit(invalidation);
      await assertCharacterStorageDirectoryIdentities(
        characterStorageIdentities,
      );
      createdReference = await atomicCreateOrVerifyFile(
        destinationPath,
        candidate.bytes,
        maximumLocalReferenceBytes,
        () =>
          assertCharacterStorageDirectoryIdentities(
            characterStorageIdentities,
          ),
      );
      await assertCharacterStorageDirectoryIdentities(
        characterStorageIdentities,
      );
      const artifact = await this.persistCharacterDesignCatalog(
        next,
        input.expectedProjectRevision,
      );
      await this.refreshCharacterDesignArtifact(input.sourceId, artifact);
    } catch (error) {
      if (createdReference?.created === true) {
        let active = true;
        try {
          const activeCatalog = await this.readCharacterDesignCatalog(
            input.sourceId,
          );
          active =
            activeCatalog?.characterDesigns
              .find(({ id }) => id === design.id)
              ?.localReferences.some(
                (candidateReference) =>
                  candidateReference.id === reference.id &&
                  candidateReference.relativePath === reference.relativePath &&
                  candidateReference.sha256 === reference.sha256,
              ) ?? false;
        } catch {
          // Keep the file when current authority cannot be established safely.
        }
        if (!active) {
          try {
            await rollbackCreatedRegularFile(
              destinationPath,
              createdReference,
            );
          } catch (rollbackError) {
            throw asProjectProblem(
              "character_reference.import_failed",
              new AggregateError([error, rollbackError]),
            );
          }
        }
      }
      throw asProjectProblem("character_reference.import_failed", error);
    }
    return {
      catalog: next,
      invalidation,
    };
  }

  async prepareNarrationInput(
    sourceId: string,
    expectedSourceSha256: string,
  ): Promise<PreparedNarrationInput> {
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    if (source.sha256 !== expectedSourceSha256) {
      throw new ProductionProblem(
        "source.changed",
        "The Source Script changed before narration could be prepared.",
      );
    }
    const loaded = await this.loadSourceScript(sourceId, expectedSourceSha256);
    const storedAnalysis = await this.readSourceAnalysis(sourceId);
    if (source.analysisPath === undefined || storedAnalysis === null) {
      throw new ProductionProblem(
        "source.analysis_required",
        "Analyze the current Source Script before generating narration.",
      );
    }
    let analysis;
    try {
      analysis = assertValidScriptAnalysis(storedAnalysis, {
        sourceId,
        sourceSha256: source.sha256,
        agentRunId: narrationAnalysisRunId(storedAnalysis),
        sourceText: loaded.sourceText,
      });
    } catch (error) {
      throw new ProductionProblem(
        "source.analysis_required",
        "The current Script Analysis is not available for narration.",
        { cause: error },
      );
    }
    const dagState = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const analysisNode = scriptAnalysisNode(dagState, sourceId);
    const analysisSha256 = analysisContentSha256(source.analysisPath);
    if (
      analysisNode.status !== "succeeded" ||
      analysisNode.outputs.length !== 1 ||
      analysisNode.outputs[0]!.sha256 !== analysisSha256
    ) {
      throw new ProductionProblem(
        "source.analysis_required",
        "Complete Script Analysis before generating narration.",
      );
    }
    const override = await this.readSourceNarrationOverride(sourceId);
    const spokenText = override ?? analysis.narrationText;
    return {
      projectId: openProject.manifest.id,
      sourceId,
      sourceSha256: source.sha256,
      analysisSha256,
      spokenText,
      spokenTextSha256: sha256(spokenText),
      model: openProject.manifest.narration.model ?? "speech-2.8-hd",
      defaultVoice: {
        id: openProject.manifest.narration.voiceId,
        gender: openProject.manifest.narration.defaultGender,
      },
    };
  }

  async beginNarrationGeneration(
    sourceId: string,
    inputHashes: DagNarrationGenerationInputHashes,
    checkpoint: NarrationGenerationCheckpoint,
    confirmLockedMasterInvalidation: boolean,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    if (
      source.sha256 !== inputHashes.source_sha256 ||
      checkpoint.sourceSha256 !== source.sha256
    ) {
      throw new ProductionProblem(
        "source.changed",
        "The Source Script changed before narration could start.",
      );
    }
    if (
      source.narrationMasterPath !== undefined &&
      !confirmLockedMasterInvalidation
    ) {
      throw new ProductionProblem(
        "narration.confirmation_required",
        "Replacing a locked Narration Master requires confirmation.",
      );
    }
    const begin = () =>
      this.dagStateStore.markNarrationRunning(
        openProject.packagePath,
        openProject.manifest.id,
        sourceId,
        inputHashes,
        checkpoint,
      );
    if (source.narrationMasterPath === undefined) {
      await begin();
      return;
    }
    const {
      narrationMasterPath: _narrationMasterPath,
      narrationMasterSha256: _narrationMasterSha256,
      ...sourceWithoutMaster
    } = source;
    const updatedAt = new Date().toISOString();
    const manifest: ProjectManifest = {
      ...openProject.manifest,
      updatedAt,
      sources: openProject.manifest.sources.map((candidate) =>
        candidate.id === sourceId ? sourceWithoutMaster : candidate,
      ),
      episodes: openProject.manifest.episodes.map((episode) =>
        episode.sourceId === sourceId
          ? { ...episode, status: "needs_attention" }
          : episode,
      ),
    };
    assertProjectDocument(manifest);
    await this.replaceManifestWithDerivedState(
      manifest,
      openProject.revision,
      begin,
    );
  }

  async updateNarrationCheckpoint(
    sourceId: string,
    checkpoint: NarrationGenerationCheckpoint,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    findSourceReference(openProject.manifest, sourceId);
    await this.dagStateStore.updateNarrationCheckpoint(
      openProject.packagePath,
      openProject.manifest.id,
      sourceId,
      checkpoint,
    );
  }

  async markNarrationFailed(
    sourceId: string,
    problem: { code: string; retryable: boolean },
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    findSourceReference(openProject.manifest, sourceId);
    await this.dagStateStore.markNarrationFailed(
      openProject.packagePath,
      openProject.manifest.id,
      sourceId,
      {
        code: problem.code,
        messageKey: "narration.failed",
        severity: "error",
        retryable: problem.retryable,
      },
    );
  }

  async markInterruptedNarrationSubmissions(
    sourceIds: readonly string[],
    problem: { code: string; retryable: boolean },
  ): Promise<void> {
    if (sourceIds.length === 0) {
      return;
    }
    const openProject = await this.inspectVerifiedProject();
    const projectSourceIds = new Set(
      openProject.manifest.sources.map(({ id }) => id),
    );
    if (
      new Set(sourceIds).size !== sourceIds.length ||
      sourceIds.some((sourceId) => !projectSourceIds.has(sourceId))
    ) {
      throw new ProductionProblem(
        "source.not_found",
        "A Source Script could not be found.",
      );
    }
    await this.dagStateStore.markInterruptedNarrationSubmissions(
      openProject.packagePath,
      openProject.manifest.id,
      sourceIds,
      {
        code: problem.code,
        messageKey: "narration.failed",
        severity: "error",
        retryable: problem.retryable,
      },
    );
  }

  async markNarrationCancelled(
    sourceId: string,
    problem: { code: string; retryable: boolean },
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    findSourceReference(openProject.manifest, sourceId);
    await this.dagStateStore.markNarrationCancelled(
      openProject.packagePath,
      openProject.manifest.id,
      sourceId,
      {
        code: problem.code,
        messageKey: "narration.cancelled",
        severity: "error",
        retryable: problem.retryable,
      },
    );
  }

  async persistNarrationDraft(
    sourceId: string,
    inputHashes: DagNarrationGenerationInputHashes,
    checkpoint: NarrationGenerationCheckpoint,
    artifact: NarrationDownloadedArtifact,
    options: { signal?: AbortSignal } = {},
  ): Promise<NarrationGenerationCheckpoint> {
    options.signal?.throwIfAborted();
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    if (
      source.sha256 !== inputHashes.source_sha256 ||
      checkpoint.phase !== "downloading" ||
      artifact.mediaType !== checkpoint.settings.audio.mediaType ||
      artifact.sampleRateHz !== checkpoint.settings.audio.sampleRateHz ||
      artifact.channels !== checkpoint.settings.audio.channels
    ) {
      throw new ProductionProblem(
        "narration.artifact_invalid",
        "The narration output does not match its requested format.",
      );
    }
    const durationFrames = millisecondsToFrames(
      artifact.durationMilliseconds,
    );
    const timings = normalizeNarrationTimings(
      artifact.sentenceTimings,
      durationFrames,
    );
    const audioBytes = Buffer.from(artifact.audioBytes);
    if (
      audioBytes.byteLength === 0 ||
      audioBytes.byteLength > maximumNarrationAudioBytes
    ) {
      throw new ProductionProblem(
        "narration.artifact_invalid",
        "The narration audio is outside the supported size.",
      );
    }
    const audioPath =
      `sources/narration/${checkpoint.generationId}.audio.` +
      checkpoint.settings.audio.format;
    const timestampPath =
      `sources/narration/${checkpoint.generationId}.timestamps.json`;
    const timestampDocument = {
      schemaVersion: 1,
      sourceId,
      generationId: checkpoint.generationId,
      fps: 30,
      durationFrames,
      segments: timings,
    } as const;
    const serializedTimestamps = `${JSON.stringify(timestampDocument, null, 2)}\n`;
    const audioSha256 = sha256(audioBytes);
    const timestampSha256 = sha256(serializedTimestamps);
    const downloaded: NarrationGenerationCheckpoint = {
      ...checkpoint,
      phase: "downloaded",
      draft: {
        durationFrames,
        audio: { path: audioPath, sha256: audioSha256 },
        timestamps: { path: timestampPath, sha256: timestampSha256 },
      },
    };
    assertNarrationGenerationCheckpoint(downloaded);
    const createdArtifacts: Array<{
      relativePath: string;
      identity: CreatedFileIdentity;
    }> = [];
    let commitStarted = false;
    try {
      await assertRealDirectory(openProject.packagePath);
      await assertRealDirectory(join(openProject.packagePath, "sources"));
      await ensureRealDirectory(join(openProject.packagePath, "sources/narration"));
      await this.inspectVerifiedProject();
      const audioIdentity = await createOrVerifySourceStorageFile(
        openProject.packagePath,
        audioPath,
        audioBytes,
        maximumNarrationAudioBytes,
        this.fileSystemBoundary,
      );
      createdArtifacts.push({ relativePath: audioPath, identity: audioIdentity });
      options.signal?.throwIfAborted();
      const timestampsIdentity = await createOrVerifySourceStorageFile(
        openProject.packagePath,
        timestampPath,
        serializedTimestamps,
        maximumNarrationTimestampsBytes,
        this.fileSystemBoundary,
      );
      createdArtifacts.push({
        relativePath: timestampPath,
        identity: timestampsIdentity,
      });
      // The following DAG mutation is the atomic commit point. Cancellation
      // may win before it starts; once it starts, the valid draft completes.
      options.signal?.throwIfAborted();
      commitStarted = true;
      await this.dagStateStore.markNarrationSucceeded(
        openProject.packagePath,
        openProject.manifest.id,
        sourceId,
        inputHashes,
        downloaded,
        [
          {
            name: "narration_audio",
            artifactId: narrationArtifactId("audio", checkpoint.generationId),
            sha256: audioSha256,
          },
          {
            name: "provider_timestamps",
            artifactId: narrationArtifactId(
              "timestamps",
              checkpoint.generationId,
            ),
            sha256: timestampSha256,
          },
        ],
      );
      return downloaded;
    } catch (error) {
      if (!commitStarted) {
        let canRollbackVerifiedExisting = false;
        if (options.signal?.aborted === true) {
          try {
            const state = await this.dagStateStore.inspect(
              openProject.packagePath,
              openProject.manifest.id,
            );
            const narration = narrationSynthesisNode(state, sourceId);
            const activeCheckpoint =
              narration.checkpoint === undefined
                ? null
                : assertNarrationGenerationCheckpoint(narration.checkpoint);
            canRollbackVerifiedExisting =
              narration.status === "running" &&
              activeCheckpoint?.generationId === checkpoint.generationId;
          } catch {
            // Keep pre-existing files if current uncommitted authority is unclear.
          }
        }
        await Promise.allSettled(
          createdArtifacts
            .filter(
              ({ identity }) =>
                identity.created || canRollbackVerifiedExisting,
            )
            .map(({ relativePath, identity }) =>
              rollbackCreatedSourceStorageFile(
                openProject.packagePath,
                relativePath,
                identity,
                this.fileSystemBoundary,
              ),
            ),
        );
      }
      throw asProjectProblem("narration.save_failed", error);
    }
  }

  async inspectNarrationState(sourceId: string): Promise<StoredNarrationState> {
    const openProject = await this.inspectVerifiedProject();
    await assertSourceStorageDirectories(openProject.packagePath);
    const source = findSourceReference(openProject.manifest, sourceId);
    const state = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const synthesis = narrationSynthesisNode(state, sourceId);
    const lock =
      state.nodes.find(
        (node) =>
          node.type === "narration.lock" && node.scope.sourceId === sourceId,
      ) ?? null;
    let checkpoint: NarrationGenerationCheckpoint | null = null;
    if (synthesis.checkpoint !== undefined) {
      try {
        checkpoint = assertNarrationGenerationCheckpoint(
          synthesis.checkpoint,
        );
      } catch (error) {
        throw new ProductionProblem(
          "narration.checkpoint_invalid",
          "The saved narration task checkpoint is invalid.",
          { cause: error },
        );
      }
    }
    return {
      synthesis,
      lock,
      checkpoint,
      master: await readNarrationMaster(
        openProject.packagePath,
        openProject.manifest.id,
        source,
        this.fileSystemBoundary,
      ),
    };
  }

  async inspectResumableNarrationTasks(): Promise<ResumableNarrationTask[]> {
    const openProject = await this.inspectVerifiedProject();
    const state = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const sourceIds = new Set(openProject.manifest.sources.map(({ id }) => id));
    const tasks: ResumableNarrationTask[] = [];
    for (const node of state.nodes) {
      if (
        node.type !== "narration.synthesize" ||
        node.status !== "running" ||
        node.scope.sourceId === undefined ||
        !sourceIds.has(node.scope.sourceId)
      ) {
        continue;
      }
      let checkpoint: NarrationGenerationCheckpoint | null = null;
      if (node.checkpoint !== undefined) {
        try {
          checkpoint = assertNarrationGenerationCheckpoint(node.checkpoint);
        } catch (error) {
          throw new ProductionProblem(
            "narration.checkpoint_invalid",
            "The narration checkpoint could not be read.",
            { cause: error },
          );
        }
      }
      tasks.push({ sourceId: node.scope.sourceId, checkpoint });
    }
    return tasks;
  }

  async inspectPronunciationLexicon(): Promise<PronunciationLexiconSnapshot> {
    const openProject = await this.inspectVerifiedProject();
    await assertSourceStorageDirectories(openProject.packagePath);
    const relativePath =
      openProject.manifest.narration.pronunciationLexiconPath;
    if (relativePath === undefined) {
      return { revision: openProject.revision, entries: [] };
    }
    try {
      const serialized = await readSourceStorageContentAddressedUtf8(
        openProject.packagePath,
        relativePath,
        maximumPronunciationLexiconBytes,
        pronunciationLexiconSha256(relativePath),
        this.fileSystemBoundary,
      );
      if (serialized === null) {
        throw new ProductionProblem(
          "pronunciation_lexicon.invalid",
          "The pronunciation lexicon no longer matches its checksum.",
        );
      }
      const document = assertPronunciationLexiconDocument(
        JSON.parse(serialized) as unknown,
      );
      return {
        revision: openProject.revision,
        entries: document.entries.map((entry) => ({ ...entry })),
      };
    } catch (error) {
      if (
        error instanceof BoundedRegularFileProblem &&
        error.reason === "symlink"
      ) {
        throw projectSymlinkProblem();
      }
      if (
        error instanceof ProductionProblem &&
        error.code === "pronunciation_lexicon.invalid"
      ) {
        throw error;
      }
      throw new ProductionProblem(
        "pronunciation_lexicon.invalid",
        "The pronunciation lexicon could not be read.",
        { cause: error },
      );
    }
  }

  async savePronunciationLexicon(
    input: SavePronunciationLexiconInput,
  ): Promise<PronunciationLexiconSnapshot> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed since the pronunciation lexicon was opened.",
      );
    }
    let serialized: string;
    try {
      serialized = serializePronunciationLexiconDocument({
        schemaVersion: 1,
        entries: input.entries.map((entry) => ({ ...entry })),
      });
    } catch (error) {
      throw new ProductionProblem(
        "pronunciation_lexicon.invalid",
        "The pronunciation lexicon does not match the supported contract.",
        { cause: error },
      );
    }
    if (Buffer.byteLength(serialized, "utf8") > maximumPronunciationLexiconBytes) {
      throw new ProductionProblem(
        "pronunciation_lexicon.invalid",
        "The pronunciation lexicon exceeds the supported file size.",
      );
    }
    const contentSha256 = sha256(serialized);
    const relativePath =
      `sources/narration/pronunciation-lexicon.${contentSha256}.json`;
    try {
      await assertSourceStorageDirectories(openProject.packagePath);
      await this.inspectVerifiedProject();
      await createOrVerifySourceStorageFile(
        openProject.packagePath,
        relativePath,
        serialized,
        maximumPronunciationLexiconBytes,
        this.fileSystemBoundary,
      );
      if (
        openProject.manifest.narration.pronunciationLexiconPath !== relativePath
      ) {
        const manifest: ProjectManifest = {
          ...openProject.manifest,
          updatedAt: new Date().toISOString(),
          narration: {
            ...openProject.manifest.narration,
            pronunciationLexiconPath: relativePath,
          },
        };
        assertProjectDocument(manifest);
        await this.replaceManifest(manifest, openProject.revision);
      }
      return this.inspectPronunciationLexicon();
    } catch (error) {
      if (error instanceof ProductionProblem) {
        throw error;
      }
      throw new ProductionProblem(
        "pronunciation_lexicon.save_failed",
        "The pronunciation lexicon could not be saved.",
        { cause: error },
      );
    }
  }

  async inspectNarrationDraftReview(
    sourceId: string,
    expectedGenerationId: string,
  ): Promise<NarrationDraftReviewProjection> {
    const openProject = await this.inspectVerifiedProject();
    await assertSourceStorageDirectories(openProject.packagePath);
    const state = await this.inspectNarrationState(sourceId);
    const verified = await readVerifiedNarrationDraft(
      openProject.packagePath,
      sourceId,
      expectedGenerationId,
      state,
      this.fileSystemBoundary,
    );
    return {
      generationId: verified.checkpoint.generationId,
      durationFrames: verified.timestamps.durationFrames,
      mediaType: verified.checkpoint.settings.audio.mediaType,
      timingSegments: verified.timestamps.segments.map((segment) => ({
        ...segment,
      })),
    };
  }

  async readNarrationDraftAudio(
    sourceId: string,
    expectedGenerationId: string,
  ): Promise<NarrationDraftAudio> {
    const openProject = await this.inspectVerifiedProject();
    await assertSourceStorageDirectories(openProject.packagePath);
    const state = await this.inspectNarrationState(sourceId);
    const verified = await readVerifiedNarrationDraft(
      openProject.packagePath,
      sourceId,
      expectedGenerationId,
      state,
      this.fileSystemBoundary,
    );
    return {
      mediaType: verified.checkpoint.settings.audio.mediaType,
      audioBytes: Uint8Array.from(verified.audioBytes),
    };
  }

  async lockNarration(
    sourceId: string,
    expectedGenerationId: string,
  ): Promise<NarrationMasterDocument> {
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    const state = await this.inspectNarrationState(sourceId);
    const checkpoint = state.checkpoint;
    if (
      state.synthesis.status !== "succeeded" ||
      state.lock?.status !== "waiting_for_user" ||
      checkpoint?.phase !== "downloaded" ||
      checkpoint.generationId !== expectedGenerationId ||
      checkpoint.draft === undefined
    ) {
      throw new ProductionProblem(
        "narration.lock_unavailable",
        "The narration draft is not ready to lock.",
      );
    }
    const activeSpokenTextSha256 =
      source.narrationOverrideSha256 ??
      (await activeAnalysisNarrationTextSha256(
        openProject.packagePath,
        source,
        this.fileSystemBoundary,
      ));
    if (
      source.analysisPath === undefined ||
      activeSpokenTextSha256 === null ||
      checkpoint.sourceSha256 !== source.sha256 ||
      checkpoint.analysisSha256 !==
        analysisContentSha256(source.analysisPath) ||
      checkpoint.spokenTextSha256 !== activeSpokenTextSha256
    ) {
      throw new ProductionProblem(
        "narration.lock_unavailable",
        "The narration draft no longer matches the active Source analysis.",
      );
    }
    const { audioBytes, timestamps } = await readVerifiedNarrationDraft(
      openProject.packagePath,
      sourceId,
      expectedGenerationId,
      state,
      this.fileSystemBoundary,
    );
    const lockedAt = new Date().toISOString();
    const master = assertNarrationMasterDocument({
      schemaVersion: 1,
      id: `narration_master_${randomUUID()}`,
      projectId: openProject.manifest.id,
      sourceId,
      spokenTextSha256: checkpoint.spokenTextSha256,
      lockedAt,
      fps: 30,
      durationFrames: checkpoint.draft.durationFrames,
      provider: "minimax",
      model: checkpoint.settings.model,
      voice: { ...checkpoint.settings.voice },
      charactersPerMinute: checkpoint.settings.charactersPerMinute,
      pausesSeconds: { ...checkpoint.settings.pausesSeconds },
      ...(checkpoint.settings.pronunciationDictionary === undefined
        ? {}
        : {
            pronunciationDictionary:
              checkpoint.settings.pronunciationDictionary.map((entry) => ({
                term: entry.term,
                pronunciation: entry.pronunciation,
              })),
          }),
      audio: {
        path: checkpoint.draft.audio.path,
        sha256: checkpoint.draft.audio.sha256,
        mediaType: checkpoint.settings.audio.mediaType,
        format: checkpoint.settings.audio.format,
        sampleRateHz: checkpoint.settings.audio.sampleRateHz,
        channels: checkpoint.settings.audio.channels,
      },
      timestamps: {
        path: checkpoint.draft.timestamps.path,
        sha256: checkpoint.draft.timestamps.sha256,
        format: "normalized_frames_v1",
        segments: timestamps.segments,
      },
    });
    const serializedMaster = `${JSON.stringify(master, null, 2)}\n`;
    const masterSha256 = sha256(serializedMaster);
    const masterPath =
      `sources/narration/${source.id}.${source.sha256}.` +
      `${masterSha256}.master.json`;
    try {
      await assertSourceStorageDirectories(openProject.packagePath);
      await createOrVerifySourceStorageFile(
        openProject.packagePath,
        masterPath,
        serializedMaster,
        maximumNarrationMasterBytes,
        this.fileSystemBoundary,
      );
      const updatedSource = {
        ...source,
        narrationMasterPath: masterPath,
        narrationMasterSha256: masterSha256,
      };
      const manifest: ProjectManifest = {
        ...openProject.manifest,
        updatedAt: lockedAt,
        sources: openProject.manifest.sources.map((candidate) =>
          candidate.id === sourceId ? updatedSource : candidate,
        ),
      };
      assertProjectDocument(manifest);
      await this.replaceManifestWithDerivedState(
        manifest,
        openProject.revision,
        () =>
        this.dagStateStore.markNarrationLocked(
          openProject.packagePath,
          openProject.manifest.id,
          sourceId,
          {
            name: "narration_master",
            artifactId: narrationArtifactId(
              "master",
              checkpoint.generationId,
            ),
            sha256: masterSha256,
          },
        ),
      );
      return master;
    } catch (error) {
      throw asProjectProblem("narration.lock_failed", error);
    }
  }

  async invalidateLockedNarrationMaster(
    input: InvalidateLockedNarrationMasterInput,
  ): Promise<boolean> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before the Narration Master could be invalidated.",
      );
    }
    const source = findSourceReference(openProject.manifest, input.sourceId);
    if (
      source.narrationMasterPath === undefined ||
      source.narrationMasterSha256 === undefined
    ) {
      return false;
    }
    try {
      const narrationOverrideSha256 = source.narrationOverrideSha256;
      const [master, analysisNarrationTextSha256] = await Promise.all([
        readNarrationMaster(
          openProject.packagePath,
          openProject.manifest.id,
          source,
          this.fileSystemBoundary,
        ),
        narrationOverrideSha256 === undefined
          ? activeAnalysisNarrationTextSha256(
              openProject.packagePath,
              source,
              this.fileSystemBoundary,
            )
          : Promise.resolve(narrationOverrideSha256),
      ]);
      const analysisPath = source.analysisPath;
      if (
        master === null ||
        analysisPath === undefined ||
        analysisNarrationTextSha256 === null
      ) {
        throw new ProductionProblem(
          "narration.master_invalid",
          "The locked Narration Master no longer matches its Source authority.",
        );
      }
      const updatedAt = new Date().toISOString();
      const sourceWithoutMaster = withoutNarrationMasterReference(source);
      const manifest: ProjectManifest = {
        ...openProject.manifest,
        updatedAt,
        sources: openProject.manifest.sources.map((candidate) =>
          candidate.id === source.id ? sourceWithoutMaster : candidate,
        ),
        episodes: openProject.manifest.episodes.map((episode) =>
          episode.sourceId === source.id
            ? { ...episode, status: "needs_attention" }
            : episode,
        ),
      };
      assertProjectDocument(manifest);
      await this.replaceManifestWithDerivedState(
        manifest,
        openProject.revision,
        async () =>
          this.dagStateStore.invalidateNarration(
            openProject.packagePath,
            openProject.manifest.id,
            source.id,
            {
              source_sha256: source.sha256,
              analysis_sha256: analysisContentSha256(analysisPath),
              narration_text_sha256: analysisNarrationTextSha256,
            },
          ),
      );
      return true;
    } catch (error) {
      throw asProjectProblem("narration.invalidation_failed", error);
    }
  }

  async saveSourceNarration(input: SaveSourceNarrationInput): Promise<boolean> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed since the narration edit was opened.",
      );
    }
    const sourceReference = findSourceReference(
      openProject.manifest,
      input.sourceId,
    );
    if (sourceReference.sha256 !== input.expectedSourceSha256) {
      throw new ProductionProblem(
        "source.changed",
        "The Source Script changed since the narration edit was opened.",
      );
    }
    if (
      input.narrationText.trim().length === 0 ||
      input.narrationText.length > maximumNarrationOverrideCharacters
    ) {
      throw new ProductionProblem(
        "source.narration_invalid",
        "Narration text must contain supported content.",
      );
    }
    const narrationBytes = Buffer.from(input.narrationText, "utf8");
    if (narrationBytes.byteLength > maximumNarrationOverrideBytes) {
      throw new ProductionProblem(
        "source.narration_too_large",
        "Narration text exceeds the supported file size.",
      );
    }
    const analysis = await this.readSourceAnalysis(input.sourceId);
    const analysisPath = sourceReference.analysisPath;
    if (
      analysisPath === undefined ||
      typeof analysis !== "object" ||
      analysis === null ||
      !("sourceSha256" in analysis) ||
      analysis.sourceSha256 !== sourceReference.sha256
    ) {
      throw new ProductionProblem(
        "source.analysis_required",
        "Analyze the current Source Script before saving narration edits.",
      );
    }

    const overrideSha256 = sha256(narrationBytes);
    const lockedMaster = await readNarrationMaster(
      openProject.packagePath,
      openProject.manifest.id,
      sourceReference,
      this.fileSystemBoundary,
    );
    const invalidatesLockedMaster =
      lockedMaster !== null &&
      lockedMaster.spokenTextSha256 !== overrideSha256;
    if (
      invalidatesLockedMaster &&
      input.confirmLockedMasterInvalidation !== true
    ) {
      throw new ProductionProblem(
        "narration.confirmation_required",
        "Changing the spoken text will invalidate its locked Narration Master.",
      );
    }
    const overridePath =
      `sources/narration/${sourceReference.id}.${sourceReference.sha256}.` +
      `${overrideSha256}.txt`;
    const updatedAt = new Date().toISOString();
    const sourceWithoutInvalidatedMaster = invalidatesLockedMaster
      ? withoutNarrationMasterReference(sourceReference)
      : sourceReference;
    const updatedSource = {
      ...sourceWithoutInvalidatedMaster,
      narrationOverridePath: overridePath,
      narrationOverrideSha256: overrideSha256,
    };
    const manifest: ProjectManifest = {
      ...openProject.manifest,
      updatedAt,
      sources: openProject.manifest.sources.map((candidate) =>
        candidate.id === input.sourceId ? updatedSource : candidate,
      ),
      episodes: openProject.manifest.episodes.map((episode) =>
        episode.sourceId === input.sourceId
          ? { ...episode, status: "needs_attention" }
          : episode,
      ),
    };
    assertProjectDocument(manifest);

    try {
      await assertRealDirectory(openProject.packagePath);
      await assertRealDirectory(join(openProject.packagePath, "sources"));
      await ensureRealDirectory(
        join(openProject.packagePath, "sources/narration"),
      );
      await this.inspectVerifiedProject();
      await createOrVerifySourceStorageFile(
        openProject.packagePath,
        overridePath,
        narrationBytes,
        maximumNarrationOverrideBytes,
        this.fileSystemBoundary,
      );
      if (
        sourceReference.narrationOverridePath === overridePath &&
        sourceReference.narrationOverrideSha256 === overrideSha256
      ) {
        return false;
      }
      await this.replaceManifestWithDerivedState(
        manifest,
        openProject.revision,
        async () =>
        this.dagStateStore.invalidateNarration(
          openProject.packagePath,
          openProject.manifest.id,
          sourceReference.id,
          {
            source_sha256: sourceReference.sha256,
            analysis_sha256: analysisContentSha256(analysisPath),
            narration_text_sha256: overrideSha256,
          },
        ),
      );
      return true;
    } catch (error) {
      throw asProjectProblem("source.narration_save_failed", error);
    }
  }

  async readSourceNarrationOverride(sourceId: string): Promise<string | null> {
    const openProject = await this.inspectVerifiedProject();
    const sourceReference = findSourceReference(openProject.manifest, sourceId);
    if (
      sourceReference.narrationOverridePath === undefined ||
      sourceReference.narrationOverrideSha256 === undefined
    ) {
      return null;
    }
    try {
      await assertRealDirectory(openProject.packagePath);
      await assertRealDirectory(join(openProject.packagePath, "sources"));
      await assertRealDirectory(
        join(openProject.packagePath, "sources/narration"),
      );
      await this.inspectVerifiedProject();
      const narrationBytes = await readSourceStorageBytes(
        openProject.packagePath,
        sourceReference.narrationOverridePath,
        maximumNarrationOverrideBytes,
        this.fileSystemBoundary,
      );
      if (sha256(narrationBytes) !== sourceReference.narrationOverrideSha256) {
        throw new ProductionProblem(
          "source.narration_invalid",
          "The saved narration no longer matches its recorded checksum.",
        );
      }
      return fatalUtf8Decoder.decode(narrationBytes);
    } catch (error) {
      throw asProjectProblem("source.narration_invalid", error);
    }
  }

  inspectSourceAnalysisCacheKey(sourceId: string): string | null {
    const source = findSourceReference(this.inspect().manifest, sourceId);
    return source.analysisCacheKey ?? null;
  }

  inspectSourceAnalysisConfigurationKey(sourceId: string): string | null {
    const source = findSourceReference(this.inspect().manifest, sourceId);
    return source.analysisConfigurationKey ?? null;
  }

  async updateAgentProfile(
    profile: AgentProfile,
    expectedRevision: string,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const { packagePath } = openProject;
    const current = await readAgentProfilesDocument(packagePath);
    if (current.revision !== expectedRevision) {
      throw new ProductionProblem(
        "agent.profiles_stale",
        "Agent Profiles changed since they were last read.",
      );
    }

    const profileIndex = current.document.profiles.findIndex(
      (candidate) => candidate.id === profile.id,
    );
    if (profileIndex < 0) {
      throw new ProductionProblem(
        "agent.profile_not_found",
        "The Agent Profile could not be found.",
      );
    }

    const profiles = [...current.document.profiles];
    profiles[profileIndex] = profile;
    const updated: AgentProfilesDocument = {
      schemaVersion: 1,
      profiles,
    };
    if (!isAgentProfilesDocument(updated)) {
      throw new ProductionProblem(
        "agent.profiles_invalid",
        "Agent Profiles do not match the supported schema.",
      );
    }
    const discoveredSkills = new Map(
      (await discoverProjectSkills(packagePath)).map((skill) => [
        skill.id,
        skill.sha256,
      ]),
    );
    if (
      profile.skills.some(
        (skill) => discoveredSkills.get(skill.id) !== skill.sha256,
      )
    ) {
      throw new ProductionProblem(
        "agent.skill_unavailable",
        "An Agent Skill is missing or changed.",
      );
    }

    const serializedUpdated = serializeBoundedAgentProfilesDocument(updated);
    const serializedPrevious = serializeBoundedAgentProfilesDocument(
      current.document,
    );
    if (serializedUpdated === serializedPrevious) {
      return;
    }
    let profileWasWritten = false;
    try {
      await this.inspectVerifiedProject();
      await atomicWriteFile(
        join(packagePath, "agents/profiles.json"),
        serializedUpdated,
      );
      profileWasWritten = true;
      if (profile.id === openProject.manifest.agentProfileRefs.scriptEditor) {
        await this.dagStateStore.invalidateScriptAnalyses(
          packagePath,
          openProject.manifest.id,
          openProject.manifest.sources.map((source) => ({
            sourceId: source.id,
            sourceHash: source.sha256,
          })),
        );
      }
      if (
        profile.id === openProject.manifest.agentProfileRefs.characterDesigner
      ) {
        await this.dagStateStore.invalidateCharacterDesigns(
          packagePath,
          openProject.manifest.id,
          openProject.manifest.sources.map(({ id }) => id),
        );
      }
      await this.inspectVerifiedProject();
    } catch (error) {
      if (profileWasWritten) {
        try {
          await atomicWriteFile(
            join(packagePath, "agents/profiles.json"),
            serializedPrevious,
          );
        } catch (rollbackError) {
          throw new ProductionProblem(
            "project.recovery_required",
            "The Project must be reopened to finish recovering a partial update.",
            { cause: new AggregateError([error, rollbackError]) },
          );
        }
      }
      throw asProjectProblem("agent.profiles_update_failed", error);
    }
  }

  private async reconcileRunningAgentNodes(
    runs: readonly AgentRunDocument[],
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const state = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const latestRunByRecoveryKey = indexLatestAgentRuns(runs);
    this.fileSystemBoundary.onReopenOperation?.("run.indexed", runs.length);
    for (const node of state.nodes) {
      if (
        node.type !== "script.analyze" ||
        node.status !== "running" ||
        node.scope.sourceId === undefined
      ) {
        continue;
      }
      const sourceId = node.scope.sourceId;
      this.fileSystemBoundary.onReopenOperation?.("run.lookup", 1);
      const recoveryKey = scriptAnalysisRecoveryKey(
        sourceId,
        node.inputHashes,
      );
      const terminalRun =
        recoveryKey === null
          ? undefined
          : latestRunByRecoveryKey.get(recoveryKey);
      if (
        terminalRun === undefined ||
        terminalRun.status === "queued" ||
        terminalRun.status === "running" ||
        terminalRun.status === "waiting_for_user"
      ) {
        await this.markSourceAnalysisFailed(sourceId, {
          code: "agent.run_interrupted",
          messageKey: "script.analysis.interrupted",
          retryable: true,
        });
        continue;
      }
      if (terminalRun.status !== "succeeded") {
        await this.markSourceAnalysisFailed(
          sourceId,
          terminalRun.problem ?? {
            code: "script.analysis_failed",
            messageKey: "script.analysis.failed",
            retryable: true,
          },
        );
        continue;
      }

      const inputHashes = scriptAnalysisInputHashesFromRun(terminalRun)!;
      const cacheKey = terminalRun.inputHashes.cache;
      const output = terminalRun.output;
      if (
        output === undefined ||
        output.schemaId !== "script-analysis/v2" ||
        cacheKey === undefined
      ) {
        await this.markSourceAnalysisFailed(
          sourceId,
          analysisRecoveryProblem(),
        );
        continue;
      }
      const storedAnalysis = await this.readSourceAnalysisArtifact(
        sourceId,
        cacheKey,
        output,
      );
      if (storedAnalysis === null) {
        await this.markSourceAnalysisFailed(
          sourceId,
          analysisRecoveryProblem(),
        );
        continue;
      }
      const loaded = await this.loadSourceScript(sourceId);
      try {
        assertValidScriptAnalysis(storedAnalysis, {
          sourceId,
          sourceSha256: loaded.source.sha256,
          agentRunId: terminalRun.id,
          sourceText: loaded.sourceText,
        });
      } catch {
        await this.markSourceAnalysisFailed(sourceId, {
          code: "script.analysis_invalid",
          messageKey: "script.analysis.invalid",
          retryable: true,
        });
        continue;
      }

      const source = findSourceReference(this.inspect().manifest, sourceId);
      const configurationKey = scriptAnalysisConfigurationKey({
        profileSha256: terminalRun.profileSha256,
        outputSchemaSha256: terminalRun.outputSchemaSha256,
      });
      if (
        source.analysisPath !== output.relativePath ||
        source.analysisCacheKey !== cacheKey ||
        source.analysisConfigurationKey !== configurationKey
      ) {
        await this.activateSourceAnalysis(
          sourceId,
          loaded.source.sha256,
          configurationKey,
          cacheKey,
          output,
        );
      }
      await this.markSourceAnalysisSucceeded(sourceId, inputHashes, output);
    }

    for (const node of state.nodes) {
      if (
        node.type !== "characters.extract" ||
        node.status !== "running" ||
        node.scope.sourceId === undefined
      ) {
        continue;
      }
      const sourceId = node.scope.sourceId;
      this.fileSystemBoundary.onReopenOperation?.("run.lookup", 1);
      const recoveryKey = characterDesignRecoveryKey(
        sourceId,
        node.inputHashes,
      );
      const terminalRun =
        recoveryKey === null
          ? undefined
          : latestRunByRecoveryKey.get(recoveryKey);
      if (
        terminalRun === undefined ||
        terminalRun.status === "queued" ||
        terminalRun.status === "running" ||
        terminalRun.status === "waiting_for_user"
      ) {
        await this.markCharacterDesignsFailed(
          sourceId,
          characterDesignRecoveryProblem(),
        );
        continue;
      }
      if (terminalRun.status !== "succeeded") {
        await this.markCharacterDesignsFailed(
          sourceId,
          characterProblemFromAgentRun(terminalRun.problem),
        );
        continue;
      }

      const inputHashes = characterDesignInputHashesFromRun(terminalRun)!;
      const agentOutput = await this.readCharacterDesignerAgentOutput(
        terminalRun,
      );
      let catalog: CharacterDesignCatalogDocument | null = null;
      try {
        catalog = await this.readCharacterDesignCatalog(sourceId);
      } catch {
        // A damaged immutable catalog remains visible to the normal query as
        // an actionable Project problem; the running DAG node must still end.
      }
      const source = findSourceReference(this.inspect().manifest, sourceId);
      if (
        agentOutput === null ||
        catalog === null ||
        catalog.agentRunId !== terminalRun.id ||
        source.characterDesignsPath === undefined ||
        source.characterDesignsSha256 === undefined
      ) {
        await this.markCharacterDesignsFailed(
          sourceId,
          characterDesignRecoveryProblem("character_designs.invalid"),
        );
        continue;
      }
      await this.markCharacterDesignsSucceeded(sourceId, inputHashes, {
        relativePath: source.characterDesignsPath,
        sha256: source.characterDesignsSha256,
      });
    }
  }

  async close(): Promise<void> {
    if (this.currentProject === null) {
      return;
    }
    const { packagePath } = this.currentProject;
    const rootIdentity = this.currentProjectRootIdentity;
    this.currentProject = null;
    this.currentProjectRootIdentity = null;
    await this.releaseLock(packagePath, rootIdentity);
  }

  private async replaceManifest(
    manifest: ProjectManifest,
    expectedRevision: string,
  ): Promise<string> {
    const operation = this.manifestWriteQueue.then(async () => {
      const openProject = await this.inspectVerifiedProject();
      if (
        openProject.revision !== expectedRevision
      ) {
        throw new ProductionProblem(
          "project.revision_stale",
          "The Project changed before its manifest could be saved.",
        );
      }
      const serialized = serializeProject(manifest);
      await atomicWriteFile(
        join(openProject.packagePath, "project.json"),
        serialized,
      );
      this.currentProject = {
        packagePath: openProject.packagePath,
        manifest,
        revision: projectRevision(serialized),
      };
      return this.currentProject.revision;
    });
    this.manifestWriteQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async replaceManifestWithDerivedState(
    manifest: ProjectManifest,
    expectedRevision: string,
    updateDerivedState: () => Promise<unknown>,
  ): Promise<void> {
    const previousProject = await this.inspectVerifiedProject();
    if (previousProject.revision !== expectedRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before its derived state could be saved.",
      );
    }
    const committedRevision = await this.replaceManifest(
      manifest,
      expectedRevision,
    );
    try {
      await updateDerivedState();
    } catch (error) {
      try {
        await this.replaceManifest(
          previousProject.manifest,
          committedRevision,
        );
      } catch (rollbackError) {
        throw new ProductionProblem(
          "project.recovery_required",
          "The Project must be reopened to finish recovering a partial update.",
          { cause: new AggregateError([error, rollbackError]) },
        );
      }
      throw error;
    }
  }

  private assertNoProjectOpen(): void {
    if (
      this.currentProject !== null ||
      this.currentProjectRootIdentity !== null ||
      this.lockHandle !== null ||
      this.lockIdentity !== null
    ) {
      throw new ProductionProblem(
        "project.already_open",
        "Close the current Project before opening another one.",
      );
    }
  }

  private async inspectVerifiedProject(): Promise<OpenProject> {
    const openProject = this.inspect();
    if (this.currentProjectRootIdentity === null) {
      throw new ProductionProblem(
        "project.not_open",
        "No Project is currently open.",
      );
    }
    await assertProjectRootIdentity(
      openProject.packagePath,
      this.currentProjectRootIdentity,
    );
    return openProject;
  }

  private async acquireLock(
    packagePath: string,
    rootIdentity: ProjectRootIdentity,
  ): Promise<void> {
    const lockPath = join(packagePath, "project.lock");

    for (let attempt = 0; attempt < 2; attempt += 1) {
      let candidateHandle: FileHandle | null = null;
      let candidateIdentity: ProjectRootIdentity | null = null;
      try {
        await assertProjectRootIdentity(packagePath, rootIdentity);
        candidateHandle = await open(lockPath, "wx");
        const candidateMetadata = await candidateHandle.stat({ bigint: true });
        candidateIdentity = {
          dev: candidateMetadata.dev,
          ino: candidateMetadata.ino,
        };
        await candidateHandle.writeFile(`${process.pid}\n`, "utf8");
        await candidateHandle.sync();
        await assertProjectRootIdentity(packagePath, rootIdentity);
        this.lockHandle = candidateHandle;
        this.lockIdentity = candidateIdentity;
        return;
      } catch (error) {
        await candidateHandle?.close();
        if (
          candidateIdentity !== null &&
          (await projectRootIdentityMatches(packagePath, rootIdentity)) &&
          (await regularFileIdentityMatches(lockPath, candidateIdentity))
        ) {
          await unlinkIfPresent(lockPath);
        }
        this.lockHandle = null;
        this.lockIdentity = null;

        const mayRetry =
          attempt === 0 &&
          isExistingPathError(error) &&
          (await removeStaleLock(lockPath));
        if (!mayRetry) {
          throw asProjectProblem("project.locked", error);
        }
      }
    }
  }

  private async releaseLock(
    packagePath: string,
    rootIdentity: ProjectRootIdentity | null,
  ): Promise<void> {
    const handle = this.lockHandle;
    const lockIdentity = this.lockIdentity;
    this.lockHandle = null;
    this.lockIdentity = null;
    await handle?.close();
    if (
      rootIdentity === null ||
      lockIdentity === null ||
      !(await projectRootIdentityMatches(packagePath, rootIdentity)) ||
      !(await regularFileIdentityMatches(
        join(packagePath, "project.lock"),
        lockIdentity,
      ))
    ) {
      return;
    }
    try {
      await unlink(join(packagePath, "project.lock"));
    } catch (error) {
      if (!isMissingPathError(error)) {
        throw error;
      }
    }
  }
}

function createProjectManifest(
  title: string,
  primaryAspectRatio: PrimaryAspectRatio,
): ProjectManifest {
  const timestamp = new Date().toISOString();
  const output =
    primaryAspectRatio === "9:16"
      ? { width: 1440, height: 2560 }
      : { width: 2560, height: 1440 };
  const allowedSourceRatios =
    primaryAspectRatio === "9:16"
      ? (["9:16", "3:4", "4:3"] as const)
      : (["16:9", "21:9", "4:3"] as const);

  return {
    schemaVersion: 1,
    id: `project_${randomUUID()}`,
    title,
    createdAt: timestamp,
    updatedAt: timestamp,
    primaryAspectRatio,
    output: {
      resolutionPreset: "2k",
      fps: 30,
      width: output.width,
      height: output.height,
      videoCodec: "h264",
      audioCodec: "aac",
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
      model: "speech-2.8-hd",
      defaultGender: "male",
      voiceId: "Chinese (Mandarin)_Gentleman",
      secretSlotId: "secret_slot_minimax_api_key",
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
      allowedSourceRatios: [...allowedSourceRatios],
      maxAttemptsPerShot: 3,
    },
    sources: [],
    episodes: [],
    agentProfileRefs: {
      scriptEditor: "agent_profile_script_editor",
      characterDesigner: "agent_profile_character_designer",
      storyboardDirector: "agent_profile_storyboard_director",
      promptWriter: "agent_profile_prompt_writer",
      timelineReviewer: "agent_profile_timeline_reviewer",
    },
    defaultBgmAssetIds: [],
  };
}

async function reconcileDagState(
  store: DagStateStore,
  packagePath: string,
  manifest: ProjectManifest,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<DagStateDocument> {
  let state = await store.create(packagePath, manifest.id);
  let sourceNodes = indexDagSourceNodes(state);
  for (const source of manifest.sources) {
    const analysis = sourceNodes.analysis.get(source.id);
    if (analysis === undefined) {
      state = await store.registerSource(
        packagePath,
        manifest.id,
        source.id,
        source.sha256,
      );
      sourceNodes = indexDagSourceNodes(state);
    } else if (analysis.inputHashes.source_sha256 !== source.sha256) {
      state = await store.invalidateSource(
        packagePath,
        manifest.id,
        source.id,
        source.sha256,
      );
      sourceNodes = indexDagSourceNodes(state);
    }
  }
  for (const source of manifest.sources) {
    if (source.analysisPath === undefined) {
      continue;
    }
    const analysis = sourceNodes.analysis.get(source.id);
    const narration = sourceNodes.narration.get(source.id);
    const analysisSha256 = analysisContentSha256(source.analysisPath);
    const analysisMatchesManifest =
      analysis?.status === "succeeded" &&
      analysis.outputs.length === 1 &&
      analysis.outputs[0]?.sha256 === analysisSha256;
    if (!analysisMatchesManifest) {
      state = await store.invalidateScriptAnalysisDependants(
        packagePath,
        manifest.id,
        source.id,
      );
      sourceNodes = indexDagSourceNodes(state);
      continue;
    }
    if (
      narration === undefined ||
      (source.narrationOverrideSha256 === undefined &&
        narration.checkpoint === undefined &&
        narration.outputs.length === 0)
    ) {
      continue;
    }
    const narrationTextSha256 =
      source.narrationOverrideSha256 ??
      (await activeAnalysisNarrationTextSha256(
        packagePath,
        source,
        boundary,
      )) ??
      sha256(`invalid-active-narration:${source.analysisPath}`);
    const desiredInputHashes = {
      source_sha256: source.sha256,
      analysis_sha256: analysisSha256,
      narration_text_sha256: narrationTextSha256,
    };
    if (
      sameNarrationInputHashes(narration.inputHashes, desiredInputHashes)
    ) {
      continue;
    }
    state = await store.invalidateNarration(
      packagePath,
      manifest.id,
      source.id,
      desiredInputHashes,
    );
    sourceNodes = indexDagSourceNodes(state);
  }
  for (const source of manifest.sources) {
    const lock = sourceNodes.narrationLock.get(source.id);
    const hasManifestMaster =
      source.narrationMasterPath !== undefined &&
      source.narrationMasterSha256 !== undefined;
    if (!hasManifestMaster && lock?.status !== "succeeded") {
      continue;
    }
    const master = await readNarrationMaster(
      packagePath,
      manifest.id,
      source,
    );
    const authority =
      master === null
        ? null
        : {
            name: "narration_master" as const,
            artifactId: narrationArtifactId(
              "master",
              narrationGenerationIdFromMaster(master),
            ),
            sha256: source.narrationMasterSha256!,
          };
    if (
      authority !== null &&
      lock?.status === "succeeded" &&
      lock.outputs.length === 1 &&
      lock.outputs[0]?.name === authority.name &&
      lock.outputs[0].artifactId === authority.artifactId &&
      lock.outputs[0].sha256 === authority.sha256
    ) {
      continue;
    }
    state = await store.reconcileNarrationAuthority(
      packagePath,
      manifest.id,
      source.id,
      authority,
    );
    sourceNodes = indexDagSourceNodes(state);
  }
  return state;
}

interface DagSourceNodeIndex {
  analysis: Map<string, DagStateNode>;
  characters: Map<string, DagStateNode>;
  narration: Map<string, DagStateNode>;
  narrationLock: Map<string, DagStateNode>;
}

function indexDagSourceNodes(state: DagStateDocument): DagSourceNodeIndex {
  const index: DagSourceNodeIndex = {
    analysis: new Map(),
    characters: new Map(),
    narration: new Map(),
    narrationLock: new Map(),
  };
  for (const node of state.nodes) {
    const sourceId = node.scope.sourceId;
    if (sourceId === undefined) {
      continue;
    }
    const target =
      node.type === "script.analyze"
        ? index.analysis
        : node.type === "characters.extract"
          ? index.characters
        : node.type === "narration.synthesize"
          ? index.narration
          : node.type === "narration.lock"
            ? index.narrationLock
            : null;
    if (target !== null && !target.has(sourceId)) {
      target.set(sourceId, node);
    }
  }
  return index;
}

async function reconcileScriptAnalysisConfiguration(
  store: DagStateStore,
  packagePath: string,
  manifest: ProjectManifest,
): Promise<void> {
  const currentConfigurationKey =
    await readScriptEditorConfigurationKey(packagePath, manifest);
  const staleSources = manifest.sources
    .filter(
      (source) =>
        source.analysisPath !== undefined &&
        (currentConfigurationKey === null ||
          source.analysisConfigurationKey !== currentConfigurationKey),
    )
    .map((source) => ({
      sourceId: source.id,
      sourceHash: source.sha256,
    }));
  if (staleSources.length > 0) {
    await store.invalidateScriptAnalyses(
      packagePath,
      manifest.id,
      staleSources,
    );
  }
}

async function reconcileCharacterDesignConfiguration(
  store: DagStateStore,
  packagePath: string,
  manifest: ProjectManifest,
  resolveRuntime: CharacterDesignerRuntimeResolver | undefined,
  resolveRequest: CharacterDesignerRuntimeResolveRequest,
): Promise<void> {
  const [state, configuration] = await Promise.all([
    store.inspect(packagePath, manifest.id),
    readCharacterDesignerConfiguration(packagePath, manifest),
  ]);
  const sourceNodes = indexDagSourceNodes(state);
  const hasSucceededCharacterDesigns = manifest.sources.some(
    ({ id }) => sourceNodes.characters.get(id)?.status === "succeeded",
  );
  const runtimeExecutionFingerprint = hasSucceededCharacterDesigns
    ? await resolveCharacterDesignerRuntimeExecutionFingerprint(
        resolveRuntime,
        resolveRequest,
      )
    : null;
  const staleSourceIds: string[] = [];
  const outputRepairs: DagCharacterDesignOutputRepair[] = [];
  for (const source of manifest.sources) {
    const node = sourceNodes.characters.get(source.id);
    if (node?.status !== "succeeded") {
      continue;
    }
    const configurationMatches =
      configuration !== null &&
      runtimeExecutionFingerprint !== null &&
      source.analysisPath !== undefined &&
      node.inputHashes.source_sha256 === source.sha256 &&
      node.inputHashes.analysis_sha256 ===
        analysisContentSha256(source.analysisPath) &&
      node.inputHashes.agent_profile_sha256 === configuration.profileSha256 &&
      node.inputHashes.output_schema_sha256 ===
        configuration.outputSchemaSha256 &&
      node.inputHashes.runtime_execution_fingerprint ===
        runtimeExecutionFingerprint &&
      node.inputHashes.contract_version ===
        sha256("character-designs/v1");
    if (
      !configurationMatches ||
      source.characterDesignsPath === undefined ||
      source.characterDesignsSha256 === undefined
    ) {
      staleSourceIds.push(source.id);
      continue;
    }
    if (
      node.outputs.length !== 1 ||
      node.outputs[0]?.sha256 !== source.characterDesignsSha256
    ) {
      outputRepairs.push({
        sourceId: source.id,
        inputHashes: node.inputHashes as CharacterDesignInputHashes,
        output: {
          name: "character_designs",
          artifactId: `artifact_character_designs_${source.id}`,
          sha256: source.characterDesignsSha256,
        },
      });
    }
  }
  if (staleSourceIds.length > 0 || outputRepairs.length > 0) {
    await store.reconcileCharacterDesigns(packagePath, manifest.id, {
      staleSourceIds,
      outputRepairs,
    });
  }
}

async function resolveCharacterDesignerRuntimeExecutionFingerprint(
  resolveRuntime: CharacterDesignerRuntimeResolver | undefined,
  request: CharacterDesignerRuntimeResolveRequest,
): Promise<string | null> {
  if (resolveRuntime === undefined) {
    return null;
  }
  try {
    const { executionFingerprint } = await resolveRuntime(request);
    return /^[a-f0-9]{64}$/u.test(executionFingerprint)
      ? executionFingerprint
      : null;
  } catch {
    return null;
  }
}

async function readCharacterDesignerConfiguration(
  packagePath: string,
  manifest: ProjectManifest,
): Promise<{
  profileSha256: string;
  outputSchemaSha256: string;
} | null> {
  const profiles = await readAgentProfilesDocument(packagePath);
  const profile = profiles.document.profiles.find(
    ({ id }) => id === manifest.agentProfileRefs.characterDesigner,
  );
  if (
    profile === undefined ||
    !profile.enabled ||
    profile.role !== "character_designer" ||
    profile.runner.mode !== "batch"
  ) {
    return null;
  }
  try {
    const outputSchemaBytes = await readBoundedRegularFileBytes(
      join(packagePath, profile.outputSchemaPath),
      maximumAgentOutputSchemaBytes,
    );
    return {
      profileSha256: sha256(JSON.stringify(profile)),
      outputSchemaSha256: sha256(outputSchemaBytes),
    };
  } catch {
    return null;
  }
}

async function readScriptEditorConfigurationKey(
  packagePath: string,
  manifest: ProjectManifest,
): Promise<string | null> {
  const profiles = await readAgentProfilesDocument(packagePath);
  const profile = profiles.document.profiles.find(
    ({ id }) => id === manifest.agentProfileRefs.scriptEditor,
  );
  if (
    profile === undefined ||
    !profile.enabled ||
    profile.role !== "script_editor" ||
    profile.runner.mode !== "batch"
  ) {
    return null;
  }
  try {
    const outputSchemaBytes = await readBoundedRegularFileBytes(
      join(packagePath, profile.outputSchemaPath),
      maximumAgentOutputSchemaBytes,
    );
    return scriptAnalysisConfigurationKey({
      profileSha256: sha256(JSON.stringify(profile)),
      outputSchemaSha256: sha256(outputSchemaBytes),
    });
  } catch {
    return null;
  }
}

function sameNarrationInputHashes(
  actual: Record<string, string>,
  expected: {
    source_sha256: string;
    analysis_sha256: string;
    narration_text_sha256: string;
  },
): boolean {
  return (
    actual.source_sha256 === expected.source_sha256 &&
    actual.analysis_sha256 === expected.analysis_sha256 &&
    actual.narration_text_sha256 === expected.narration_text_sha256
  );
}

async function activeAnalysisNarrationTextSha256(
  packagePath: string,
  source: ProjectManifest["sources"][number],
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<string | null> {
  if (source.analysisPath === undefined) {
    return null;
  }
  try {
    const serialized = await readSourceStorageContentAddressedUtf8(
      packagePath,
      source.analysisPath,
      maximumAnalysisBytes,
      analysisContentSha256(source.analysisPath),
      boundary,
    );
    if (serialized === null) {
      return null;
    }
    const value: unknown = JSON.parse(serialized);
    if (
      typeof value !== "object" ||
      value === null ||
      !("narrationText" in value) ||
      typeof value.narrationText !== "string" ||
      value.narrationText.length === 0
    ) {
      return null;
    }
    return sha256(value.narrationText);
  } catch {
    return null;
  }
}

async function reconcileInterruptedScriptAnalysisRuns(
  store: DagStateStore,
  packagePath: string,
  manifest: ProjectManifest,
  recoveredRuns: readonly AgentRunDocument[],
): Promise<void> {
  const sourceById = new Map(
    manifest.sources.map((source) => [source.id, source]),
  );
  for (const run of recoveredRuns) {
    if (run.role !== "script_editor" || run.sourceId === undefined) {
      continue;
    }
    const source = sourceById.get(run.sourceId);
    const inputHashes = scriptAnalysisInputHashesFromRun(run);
    if (
      source === undefined ||
      source.sha256 !== run.inputHashes.source ||
      inputHashes === null ||
      run.problem === undefined
    ) {
      continue;
    }

    let state = await store.inspect(packagePath, manifest.id);
    const analysis = scriptAnalysisNode(state, run.sourceId);
    if (analysis.status === "failed") {
      continue;
    }
    if (analysis.status !== "running") {
      state = await store.markScriptAnalysisRunning(
        packagePath,
        manifest.id,
        run.sourceId,
        inputHashes,
      );
    }
    const running = scriptAnalysisNode(state, run.sourceId);
    if (running.status === "running") {
      await store.markScriptAnalysisFailed(
        packagePath,
        manifest.id,
        run.sourceId,
        dagProblemFromAgentRun(run.problem),
      );
    }
  }
}

async function reconcileInterruptedCharacterDesignRuns(
  store: DagStateStore,
  packagePath: string,
  manifest: ProjectManifest,
  recoveredRuns: readonly AgentRunDocument[],
): Promise<void> {
  const sourceById = new Map(
    manifest.sources.map((source) => [source.id, source]),
  );
  for (const run of recoveredRuns) {
    if (run.role !== "character_designer" || run.sourceId === undefined) {
      continue;
    }
    const source = sourceById.get(run.sourceId);
    const inputHashes = characterDesignInputHashesFromRun(run);
    if (
      source === undefined ||
      source.analysisPath === undefined ||
      source.sha256 !== run.inputHashes.source ||
      analysisContentSha256(source.analysisPath) !== run.inputHashes.analysis ||
      inputHashes === null
    ) {
      continue;
    }

    let state = await store.inspect(packagePath, manifest.id);
    const characters = characterDesignNode(state, run.sourceId);
    if (characters.status === "failed" || characters.status === "succeeded") {
      continue;
    }
    if (characters.status !== "running") {
      state = await store.markCharacterDesignsRunning(
        packagePath,
        manifest.id,
        run.sourceId,
        inputHashes,
      );
    }
    const running = characterDesignNode(state, run.sourceId);
    if (running.status === "running") {
      await store.markCharacterDesignsFailed(
        packagePath,
        manifest.id,
        run.sourceId,
        dagProblemFromAgentRun(characterProblemFromAgentRun(run.problem)),
      );
    }
  }
}

function scriptAnalysisInputHashesFromRun(
  run: AgentRunDocument,
): ScriptAnalysisInputHashes | null {
  const inputHashes: ScriptAnalysisInputHashes = {
    source_sha256: run.inputHashes.source ?? "",
    agent_profile_sha256: run.inputHashes.profile ?? "",
    output_schema_sha256: run.inputHashes.outputSchema ?? "",
    runtime_execution_fingerprint: run.inputHashes.runtime ?? "",
    contract_version: run.inputHashes.contract ?? "",
  };
  if (
    Object.values(inputHashes).some((hash) => !/^[a-f0-9]{64}$/u.test(hash)) ||
    inputHashes.agent_profile_sha256 !== run.profileSha256 ||
    inputHashes.output_schema_sha256 !== run.outputSchemaSha256 ||
    inputHashes.runtime_execution_fingerprint !==
      run.runner.executionFingerprint
  ) {
    return null;
  }
  return inputHashes;
}

function characterDesignInputHashesFromRun(
  run: AgentRunDocument,
): CharacterDesignInputHashes | null {
  const inputHashes: CharacterDesignInputHashes = {
    source_sha256: run.inputHashes.source ?? "",
    analysis_sha256: run.inputHashes.analysis ?? "",
    agent_profile_sha256: run.inputHashes.profile ?? "",
    output_schema_sha256: run.inputHashes.outputSchema ?? "",
    runtime_execution_fingerprint: run.inputHashes.runtime ?? "",
    contract_version: run.inputHashes.contract ?? "",
  };
  if (
    Object.values(inputHashes).some((hash) => !/^[a-f0-9]{64}$/u.test(hash)) ||
    inputHashes.agent_profile_sha256 !== run.profileSha256 ||
    inputHashes.output_schema_sha256 !== run.outputSchemaSha256 ||
    inputHashes.runtime_execution_fingerprint !==
      run.runner.executionFingerprint
  ) {
    return null;
  }
  return inputHashes;
}

function indexLatestAgentRuns(
  runs: readonly AgentRunDocument[],
): Map<string, AgentRunDocument> {
  const latestByKey = new Map<string, AgentRunDocument>();
  for (const run of runs) {
    if (run.sourceId === undefined) {
      continue;
    }
    let key: string | null = null;
    if (run.role === "script_editor") {
      const inputHashes = scriptAnalysisInputHashesFromRun(run);
      if (inputHashes !== null) {
        key = scriptAnalysisRecoveryKey(run.sourceId, inputHashes);
      }
    } else if (run.role === "character_designer") {
      const inputHashes = characterDesignInputHashesFromRun(run);
      if (inputHashes !== null) {
        key = characterDesignRecoveryKey(run.sourceId, inputHashes);
      }
    }
    if (key === null) {
      continue;
    }
    const current = latestByKey.get(key);
    if (current === undefined || compareAgentRunRecency(run, current) < 0) {
      latestByKey.set(key, run);
    }
  }
  return latestByKey;
}

function scriptAnalysisRecoveryKey(
  sourceId: string,
  inputHashes: Readonly<Record<string, string>>,
): string | null {
  if (
    !sameScriptAnalysisInputHashes(
      inputHashes as ScriptAnalysisInputHashes,
      inputHashes,
    )
  ) {
    return null;
  }
  return [
    "script_editor",
    sourceId,
    inputHashes.source_sha256 ?? "",
    inputHashes.agent_profile_sha256 ?? "",
    inputHashes.output_schema_sha256 ?? "",
    inputHashes.runtime_execution_fingerprint ?? "",
    inputHashes.contract_version ?? "",
  ].join("\0");
}

function characterDesignRecoveryKey(
  sourceId: string,
  inputHashes: Readonly<Record<string, string>>,
): string | null {
  if (
    !sameCharacterDesignInputHashes(
      inputHashes as CharacterDesignInputHashes,
      inputHashes,
    )
  ) {
    return null;
  }
  return [
    "character_designer",
    sourceId,
    inputHashes.source_sha256 ?? "",
    inputHashes.analysis_sha256 ?? "",
    inputHashes.agent_profile_sha256 ?? "",
    inputHashes.output_schema_sha256 ?? "",
    inputHashes.runtime_execution_fingerprint ?? "",
    inputHashes.contract_version ?? "",
  ].join("\0");
}

function sameScriptAnalysisInputHashes(
  left: ScriptAnalysisInputHashes,
  right: Record<string, string>,
): boolean {
  const keys = [
    "agent_profile_sha256",
    "contract_version",
    "output_schema_sha256",
    "runtime_execution_fingerprint",
    "source_sha256",
  ] as const;
  return (
    Object.keys(right).length === keys.length &&
    keys.every((key) => left[key] === right[key])
  );
}

function sameCharacterDesignInputHashes(
  left: CharacterDesignInputHashes,
  right: Record<string, string>,
): boolean {
  const keys = [
    "agent_profile_sha256",
    "analysis_sha256",
    "contract_version",
    "output_schema_sha256",
    "runtime_execution_fingerprint",
    "source_sha256",
  ] as const;
  return (
    Object.keys(right).length === keys.length &&
    keys.every((key) => left[key] === right[key])
  );
}

function compareAgentRunRecency(
  left: AgentRunDocument,
  right: AgentRunDocument,
): number {
  if (right.attempt !== left.attempt) {
    return right.attempt - left.attempt;
  }
  const byFinishedAt = (right.finishedAt ?? "").localeCompare(
    left.finishedAt ?? "",
  );
  return byFinishedAt !== 0 ? byFinishedAt : right.id.localeCompare(left.id);
}

function analysisRecoveryProblem(): AgentRunProblem {
  return {
    code: "source.analysis_save_failed",
    messageKey: "script.analysis.failed",
    retryable: true,
  };
}

function characterDesignRecoveryProblem(
  messageKey: "character_designs.failed" | "character_designs.invalid" =
    "character_designs.failed",
): AgentRunProblem {
  return {
    code:
      messageKey === "character_designs.invalid"
        ? "character_designs.invalid"
        : "agent.run_interrupted",
    messageKey,
    retryable: true,
  };
}

function characterProblemFromAgentRun(
  problem: AgentRunProblem | undefined,
): AgentRunProblem {
  if (problem === undefined) {
    return characterDesignRecoveryProblem();
  }
  const messageKey =
    problem.code === "agent.batch_cancelled" ||
    problem.messageKey === "character_designs.cancelled"
      ? "character_designs.cancelled"
      : /resource_limit/u.test(problem.code)
        ? "character_designs.resource_limit"
        : /(?:invalid|schema|semantic)/u.test(problem.code)
          ? "character_designs.invalid"
          : "character_designs.failed";
  return { ...problem, messageKey };
}

function scriptAnalysisNode(
  state: DagStateDocument,
  sourceId: string,
): DagStateNode {
  const node = state.nodes.find(
    (candidate) =>
      candidate.type === "script.analyze" &&
      candidate.scope.sourceId === sourceId,
  );
  if (node === undefined) {
    throw new Error("The Script Analysis DAG node is unavailable.");
  }
  return node;
}

function characterDesignNode(
  state: DagStateDocument,
  sourceId: string,
): DagStateNode {
  const node = state.nodes.find(
    (candidate) =>
      candidate.type === "characters.extract" &&
      candidate.scope.sourceId === sourceId,
  );
  if (node === undefined) {
    throw new Error("The Character Designs DAG node is unavailable.");
  }
  return node;
}

function narrationSynthesisNode(
  state: DagStateDocument,
  sourceId: string,
): DagStateNode {
  const node = state.nodes.find(
    (candidate) =>
      candidate.type === "narration.synthesize" &&
      candidate.scope.sourceId === sourceId,
  );
  if (node === undefined) {
    throw new Error("The Narration Synthesis DAG node is unavailable.");
  }
  return node;
}

function narrationAnalysisRunId(value: unknown): string {
  return typeof value === "object" &&
    value !== null &&
    "agentRunId" in value &&
    typeof value.agentRunId === "string"
    ? value.agentRunId
    : "agent_run_invalid";
}

function millisecondsToFrames(milliseconds: number): number {
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) {
    throw new ProductionProblem(
      "narration.artifact_invalid",
      "The narration duration is invalid.",
    );
  }
  const frames = Math.round((milliseconds / 1_000) * 30);
  if (!Number.isSafeInteger(frames) || frames <= 0) {
    throw new ProductionProblem(
      "narration.artifact_invalid",
      "The narration duration is outside the supported range.",
    );
  }
  return frames;
}

function normalizeNarrationTimings(
  timings: NarrationDownloadedArtifact["sentenceTimings"],
  durationFrames: number,
): NarrationTimingSegment[] {
  if (!Array.isArray(timings) || timings.length === 0 || timings.length > 50_000) {
    throw new ProductionProblem(
      "narration.artifact_invalid",
      "The narration timestamps are invalid.",
    );
  }
  const normalized: NarrationTimingSegment[] = [];
  let previousEndFrame = 0;
  for (const [index, timing] of timings.entries()) {
    if (
      typeof timing.text !== "string" ||
      timing.text.trim().length === 0 ||
      timing.text.length > 20_000 ||
      !Number.isSafeInteger(timing.startMilliseconds) ||
      !Number.isSafeInteger(timing.endMilliseconds) ||
      timing.startMilliseconds < 0 ||
      timing.endMilliseconds <= timing.startMilliseconds
    ) {
      throw new ProductionProblem(
        "narration.artifact_invalid",
        "The narration timestamps are invalid.",
      );
    }
    const observedStart = Math.round((timing.startMilliseconds / 1_000) * 30);
    const observedEnd = Math.round((timing.endMilliseconds / 1_000) * 30);
    const startFrame = Math.max(previousEndFrame, observedStart);
    const endFrame = Math.max(startFrame + 1, observedEnd);
    if (endFrame > durationFrames) {
      throw new ProductionProblem(
        "narration.artifact_invalid",
        "The narration timestamps exceed the audio duration.",
      );
    }
    normalized.push({
      id: `narration_timing_${index + 1}`,
      text: timing.text,
      startFrame,
      endFrame,
    });
    previousEndFrame = endFrame;
  }
  return normalized;
}

function narrationArtifactId(
  kind: "audio" | "timestamps" | "master",
  generationId: string,
): string {
  return `artifact_narration_${kind}_${generationId}`;
}

interface NormalizedNarrationTimestamps {
  schemaVersion: 1;
  sourceId: string;
  generationId: string;
  fps: 30;
  durationFrames: number;
  segments: NarrationTimingSegment[];
}

async function readNarrationTimestamps(
  packagePath: string,
  relativePath: string,
  expectedSha256: string,
  sourceId: string,
  generationId: string,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<NormalizedNarrationTimestamps> {
  const serialized = await readSourceStorageContentAddressedUtf8(
    packagePath,
    relativePath,
    maximumNarrationTimestampsBytes,
    expectedSha256,
    boundary,
  );
  if (serialized === null) {
    throw new ProductionProblem(
      "narration.artifact_invalid",
      "The narration timestamps no longer match their checksum.",
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(serialized) as unknown;
  } catch (error) {
    throw new ProductionProblem(
      "narration.artifact_invalid",
      "The narration timestamps are not valid JSON.",
      { cause: error },
    );
  }
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(",") !==
      "durationFrames,fps,generationId,schemaVersion,segments,sourceId" ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== 1 ||
    !("sourceId" in value) ||
    value.sourceId !== sourceId ||
    !("generationId" in value) ||
    value.generationId !== generationId ||
    !("fps" in value) ||
    value.fps !== 30 ||
    !("durationFrames" in value) ||
    !Number.isSafeInteger(value.durationFrames) ||
    (value.durationFrames as number) <= 0 ||
    !("segments" in value) ||
    !Array.isArray(value.segments)
  ) {
    throw new ProductionProblem(
      "narration.artifact_invalid",
      "The narration timestamps do not match the supported contract.",
    );
  }
  const document = value as unknown as NormalizedNarrationTimestamps;
  assertNarrationMasterDocument({
    schemaVersion: 1,
    id: "narration_master_validation",
    projectId: "project_validation",
    sourceId,
    spokenTextSha256: "0".repeat(64),
    lockedAt: "2026-01-01T00:00:00.000Z",
    fps: 30,
    durationFrames: document.durationFrames,
    provider: "minimax",
    model: "validation",
    voice: { id: "validation", gender: "male" },
    charactersPerMinute: 300,
    pausesSeconds: {
      intraSentence: 0.1,
      interSentence: 0.1,
      paragraph: 0.1,
    },
    audio: {
      path: "sources/narration/validation.audio.mp3",
      sha256: "1".repeat(64),
      mediaType: "audio/mpeg",
      format: "mp3",
      sampleRateHz: 32_000,
      channels: 1,
    },
    timestamps: {
      path: relativePath,
      sha256: expectedSha256,
      format: "normalized_frames_v1",
      segments: document.segments,
    },
  });
  return document;
}

interface VerifiedNarrationDraft {
  checkpoint: NarrationGenerationCheckpoint & {
    phase: "downloaded";
    draft: NonNullable<NarrationGenerationCheckpoint["draft"]>;
  };
  audioBytes: Buffer;
  timestamps: NormalizedNarrationTimestamps;
}

async function readVerifiedNarrationDraft(
  packagePath: string,
  sourceId: string,
  expectedGenerationId: string,
  state: StoredNarrationState,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<VerifiedNarrationDraft> {
  const checkpoint = state.checkpoint;
  if (
    state.synthesis.status !== "succeeded" ||
    state.lock?.status !== "waiting_for_user" ||
    checkpoint?.phase !== "downloaded" ||
    checkpoint.generationId !== expectedGenerationId ||
    checkpoint.draft === undefined
  ) {
    throw new ProductionProblem(
      "narration.draft_unavailable",
      "The requested narration draft is not available for review.",
    );
  }
  try {
    await assertRealDirectory(packagePath);
    await assertRealDirectory(join(packagePath, "sources"));
    await assertRealDirectory(join(packagePath, "sources/narration"));
    const [audioBytes, timestamps] = await Promise.all([
      readSourceStorageBytes(
        packagePath,
        checkpoint.draft.audio.path,
        maximumNarrationAudioBytes,
        boundary,
      ),
      readNarrationTimestamps(
        packagePath,
        checkpoint.draft.timestamps.path,
        checkpoint.draft.timestamps.sha256,
        sourceId,
        checkpoint.generationId,
        boundary,
      ),
    ]);
    if (
      audioBytes.byteLength === 0 ||
      sha256(audioBytes) !== checkpoint.draft.audio.sha256 ||
      timestamps.durationFrames !== checkpoint.draft.durationFrames
    ) {
      throw new ProductionProblem(
        "narration.artifact_invalid",
        "The narration artifacts no longer match the downloaded audio authority.",
      );
    }
    return {
      checkpoint: checkpoint as VerifiedNarrationDraft["checkpoint"],
      audioBytes,
      timestamps,
    };
  } catch (error) {
    if (error instanceof ProductionProblem) {
      throw error;
    }
    if (
      error instanceof BoundedRegularFileProblem &&
      error.reason === "symlink"
    ) {
      throw projectSymlinkProblem();
    }
    throw new ProductionProblem(
      "narration.artifact_invalid",
      "The narration draft could not be verified.",
      { cause: error },
    );
  }
}

async function readNarrationMaster(
  packagePath: string,
  projectId: string,
  source: ProjectManifest["sources"][number],
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<NarrationMasterDocument | null> {
  if (
    source.narrationMasterPath === undefined ||
    source.narrationMasterSha256 === undefined
  ) {
    return null;
  }
  try {
    const serialized = await readSourceStorageContentAddressedUtf8(
      packagePath,
      source.narrationMasterPath,
      maximumNarrationMasterBytes,
      source.narrationMasterSha256,
      boundary,
    );
    if (serialized === null) {
      throw new ProductionProblem(
        "narration.master_invalid",
        "The Narration Master no longer matches its checksum.",
      );
    }
    const master = assertNarrationMasterDocument(JSON.parse(serialized));
    const generationId = narrationGenerationIdFromMaster(master);
    if (
      master.projectId !== projectId ||
      master.sourceId !== source.id
    ) {
      throw new ProductionProblem(
        "narration.master_invalid",
        "The Narration Master does not belong to this Source Script.",
      );
    }
    const [audioBytes, timestamps] = await Promise.all([
      readSourceStorageBytes(
        packagePath,
        master.audio.path,
        maximumNarrationAudioBytes,
        boundary,
      ),
      readNarrationTimestamps(
        packagePath,
        master.timestamps.path,
        master.timestamps.sha256,
        source.id,
        generationId,
        boundary,
      ),
    ]);
    if (
      audioBytes.byteLength === 0 ||
      sha256(audioBytes) !== master.audio.sha256 ||
      timestamps.durationFrames !== master.durationFrames ||
      JSON.stringify(timestamps.segments) !==
        JSON.stringify(master.timestamps.segments)
    ) {
      throw new ProductionProblem(
        "narration.master_invalid",
        "The Narration Master artifacts do not match their authority record.",
      );
    }
    return master;
  } catch (error) {
    if (
      error instanceof ProductionProblem &&
      error.code === "narration.master_invalid"
    ) {
      throw error;
    }
    throw new ProductionProblem(
      "narration.master_invalid",
      "The Narration Master could not be read.",
      { cause: error },
    );
  }
}

function narrationGenerationIdFromMaster(
  master: NarrationMasterDocument,
): string {
  const timestampMatch =
    /^sources\/narration\/(narration_generation_[A-Za-z0-9_-]{1,128})\.timestamps\.json$/u.exec(
      master.timestamps.path,
    );
  const generationId = timestampMatch?.[1];
  if (
    generationId === undefined ||
    master.audio.path !==
      `sources/narration/${generationId}.audio.${master.audio.format}`
  ) {
    throw new ProductionProblem(
      "narration.master_invalid",
      "The Narration Master artifact paths are invalid.",
    );
  }
  return generationId;
}

function dagProblemFromAgentRun(problem: AgentRunProblem): DagStateProblem {
  return {
    code: problem.code,
    messageKey: problem.messageKey,
    severity: "error",
    retryable: problem.retryable,
  };
}

function productionStageStates(
  state: DagStateDocument,
  sources: readonly StoredSourceProjection[],
): ProductionStageStates {
  const sourceIds = new Set(sources.map((source) => source.id));
  const script = aggregateStageStates(
    sources.map((source): ProductionStageState => {
      switch (source.analysisStatus) {
        case "ready":
          return "ready";
        case "running":
          return "running";
        case "complete":
          return "complete";
        case "stale":
          return "stale";
        case "failed":
          return "failed";
      }
    }),
  );
  let voice = aggregateStageStates(
    [...sourceIds].map((sourceId) => {
      const lock = state.nodes.find(
        (node) =>
          node.type === "narration.lock" && node.scope.sourceId === sourceId,
      );
      if (lock !== undefined) {
        return dagNodeStageState(lock);
      }
      const synthesis = narrationSynthesisNode(state, sourceId);
      return dagNodeStageState(synthesis);
    }),
  );
  if (script === "stale" || script === "failed") {
    voice = "stale";
  }
  return {
    "stage.script": script,
    "stage.voice": voice,
    "stage.rhythm": "notStarted",
    "stage.storyboard": "notStarted",
    "stage.images": "notStarted",
    "stage.final": "notStarted",
  };
}

function dagNodeStageState(node: DagStateNode): ProductionStageState {
  switch (node.status) {
    case "pending":
      return "notStarted";
    case "ready":
      return "ready";
    case "running":
      return "running";
    case "waiting_for_user":
      return "waiting";
    case "succeeded":
    case "skipped":
      return "complete";
    case "failed":
    case "cancelled":
      return "failed";
    case "stale":
      return "stale";
  }
}

function sourceAnalysisStatusFromDag(
  artifactStatus: StoredSourceProjection["analysisStatus"],
  node: DagStateNode,
): StoredSourceProjection["analysisStatus"] {
  switch (node.status) {
    case "running":
      return "running";
    case "stale":
      return "stale";
    case "failed":
    case "cancelled":
      return artifactStatus === "complete" || artifactStatus === "stale"
        ? "stale"
        : "failed";
    case "pending":
    case "ready":
    case "waiting_for_user":
    case "succeeded":
    case "skipped":
      return artifactStatus;
  }
}

function aggregateStageStates(
  states: readonly ProductionStageState[],
): ProductionStageState {
  if (states.length === 0) {
    return "notStarted";
  }
  if (states.every((state) => state === "complete")) {
    return "complete";
  }
  for (const state of [
    "running",
    "waiting",
    "failed",
    "stale",
    "ready",
    "notStarted",
  ] as const) {
    if (states.includes(state)) {
      return state;
    }
  }
  return "complete";
}

async function createPackageDirectories(packagePath: string): Promise<void> {
  const directories = [
    "sources/analysis",
    "sources/narration",
    "characters/references",
    "episodes",
    "agents/outputs",
    "agents/runs",
    "agents/schemas",
    "agents/skills",
    "dag",
    "artifacts",
    "logs",
    "delivery",
  ];
  await Promise.all(
    directories.map((relativePath) =>
      mkdir(join(packagePath, relativePath), { recursive: true }),
    ),
  );
}

async function ensureDefaultAgentProfiles(
  packagePath: string,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<void> {
  const agentsPath = join(packagePath, "agents");
  const schemasPath = join(agentsPath, "schemas");
  const skillsPath = join(agentsPath, "skills");
  const outputsPath = join(agentsPath, "outputs");
  const profilesPath = join(packagePath, "agents/profiles.json");
  await ensureRealDirectory(agentsPath);
  await ensureRealDirectory(schemasPath);
  await ensureRealDirectory(skillsPath);
  await createOrVerifyRealDirectory(outputsPath);

  const profilesExist = await realFileExists(profilesPath);
  const discoveredSkills = await discoverProjectSkills(packagePath);
  const schemaMigrations =
    await planKnownBundledAgentSchemaMigrations(packagePath);
  if (profilesExist) {
    const profiles = await readAgentProfilesDocument(packagePath);
    const characterDesignerMigration =
      await planHistoricalBundledCharacterDesignerMigration(
        packagePath,
        profiles,
        discoveredSkills,
      );
    await applyKnownBundledAgentSchemaMigrations(
      packagePath,
      schemaMigrations,
      boundary,
    );
    await applyHistoricalBundledCharacterDesignerMigration(
      packagePath,
      characterDesignerMigration,
      boundary,
    );
    return;
  }

  for (const file of defaultAgentSchemaFiles) {
    const absolutePath = join(packagePath, file.relativePath);
    if (!(await realFileExists(absolutePath))) {
      await atomicWriteFile(absolutePath, file.contents);
    }
  }
  for (const file of defaultProjectSkillFiles) {
    const absolutePath = join(packagePath, file.relativePath);
    await ensureRealDirectory(dirname(absolutePath));
    if (!(await realFileExists(absolutePath))) {
      await atomicWriteFile(absolutePath, file.contents);
    }
  }

  const skills = await discoverProjectSkills(packagePath);
  const skillHashes = new Map(skills.map((skill) => [skill.id, skill.sha256]));
  const document = createDefaultAgentProfiles(skillHashes);
  if (!isAgentProfilesDocument(document)) {
    throw new ProductionProblem(
      "agent.profiles_invalid",
      "Default Agent Profiles do not match the supported schema.",
    );
  }
  await atomicWriteFile(
    profilesPath,
    serializeBoundedAgentProfilesDocument(document),
  );
  await applyKnownBundledAgentSchemaMigrations(
    packagePath,
    schemaMigrations,
    boundary,
  );
}

const historicalBundledAgentSchemaSemanticHashes: Readonly<
  Record<string, readonly string[]>
> = {
  "agents/schemas/script-analysis.schema.json": [
    // Ticket 02 bundled default after recursively sorting object keys. This
    // deliberately ignores JSON formatting while preserving every constraint
    // and every array position, so a locally modified Schema never matches.
    "e7088d24e1a9f99e5a452fda39fa40e24758e8afc646ec29ef9dac5ae59be9bd",
  ],
};

function bundledAgentSchemaUpgrade(
  relativePath: string,
  serialized: string,
): string | null {
  const semanticSha256 = agentSchemaSemanticSha256(serialized);
  if (
    semanticSha256 === null ||
    !historicalBundledAgentSchemaSemanticHashes[relativePath]?.includes(
      semanticSha256,
    )
  ) {
    return null;
  }
  return (
    defaultAgentSchemaFiles.find(
      (candidate) => candidate.relativePath === relativePath,
    )?.contents ?? null
  );
}

function agentSchemaSemanticSha256(serialized: string): string | null {
  try {
    const value: unknown = JSON.parse(serialized);
    return createHash("sha256")
      .update(canonicalJsonValue(value))
      .digest("hex");
  } catch {
    return null;
  }
}

function canonicalJsonValue(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      throw new Error("The Agent output Schema contains a non-JSON value.");
    }
    return serialized;
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJsonValue).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map(
      (key) => `${JSON.stringify(key)}:${canonicalJsonValue(record[key])}`,
    )
    .join(",")}}`;
}

const historicalBundledCharacterDesignerSchemaSemanticSha256 =
  "49b6e1ccd098a749574ad50a1fbd5db48258cc60229ec68104c98f227253c802";
const historicalBundledCharacterDesignerSkillSha256 =
  "d5f56ddee633453fd2d2f31fb7608380db4f0b34f4985a4de73d0d711ec9557f";
const historicalBundledCharacterDesignerSkillPackageSha256 =
  "fab398e893c51f98b42d4caa4a3ca26218163f34688ea952bb678dee1b8295b1";

const historicalBundledCharacterDesignerProfile: AgentProfile = {
  id: "agent_profile_character_designer",
  label: "主角设计",
  role: "character_designer",
  enabled: true,
  runner: {
    kind: "codex",
    installationId: "cli_installation_codex_default",
    mode: "batch",
    workingDirectoryPolicy: "isolated_stage",
    structuredOutput: "jsonl_and_schema",
    sessionResume: false,
  },
  model: {
    strategy: "provider_default",
    reasoningEffort: "provider_default",
  },
  skills: [
    {
      id: "staticcomic-character-designer",
      sha256: historicalBundledCharacterDesignerSkillPackageSha256,
      invocation: "explicit",
    },
  ],
  promptTemplate:
    "提取主角、主角状态和 Text Identity，严格按输出 Schema 返回。",
  outputSchemaPath: "agents/schemas/character-designs.schema.json",
  permissions: {
    filesystem: "stage_workspace_write",
    network: "provider_only",
  },
  secretSlotIds: [],
  timeoutSeconds: 600,
  retryLimit: 1,
  userEditable: true,
};

interface BundledCharacterDesignerMigration {
  schema: BundledAgentSchemaMigration;
  skill: BundledAgentSchemaMigration;
  profiles: BundledAgentSchemaMigration;
  expectedSkillPackageSha256: string;
}

async function planHistoricalBundledCharacterDesignerMigration(
  packagePath: string,
  loadedProfiles: LoadedAgentProfiles,
  discoveredSkills: readonly ProjectSkill[],
): Promise<BundledCharacterDesignerMigration | null> {
  const schemaFile = defaultAgentSchemaFiles.find(
    ({ relativePath }) =>
      relativePath === "agents/schemas/character-designs.schema.json",
  );
  const skillFile = defaultProjectSkillFiles.find(
    ({ relativePath }) =>
      relativePath ===
      "agents/skills/staticcomic-character-designer/SKILL.md",
  );
  if (schemaFile === undefined || skillFile === undefined) {
    return null;
  }

  const schemaPath = join(packagePath, schemaFile.relativePath);
  const skillPath = join(packagePath, skillFile.relativePath);
  const profilesPath = join(packagePath, "agents/profiles.json");
  const [schemaBytes, skillBytes, profilesBytes] = await Promise.all([
    readBoundedRegularFileBytes(
      schemaPath,
      maximumAgentOutputSchemaBytes,
    ),
    readBoundedRegularFileBytes(skillPath, maximumAgentOutputSchemaBytes),
    readBoundedRegularFileBytes(profilesPath, maximumAgentProfilesBytes),
  ]);
  const profileIndex = loadedProfiles.document.profiles.findIndex(
    ({ id }) => id === historicalBundledCharacterDesignerProfile.id,
  );
  const profile = loadedProfiles.document.profiles[profileIndex];
  const discoveredSkill = discoveredSkills.find(
    ({ id }) => id === "staticcomic-character-designer",
  );
  if (
    agentSchemaSemanticSha256(schemaBytes.toString("utf8")) !==
      historicalBundledCharacterDesignerSchemaSemanticSha256 ||
    sha256(skillBytes) !== historicalBundledCharacterDesignerSkillSha256 ||
    discoveredSkill?.sha256 !==
      historicalBundledCharacterDesignerSkillPackageSha256 ||
    profile === undefined ||
    canonicalJsonValue(profile) !==
      canonicalJsonValue(historicalBundledCharacterDesignerProfile) ||
    sha256(profilesBytes) !== loadedProfiles.revision
  ) {
    return null;
  }

  const expectedSkillPackageSha256 = bundledSingleFileSkillPackageSha256(
    "SKILL.md",
    skillFile.contents,
  );
  const updatedProfiles: AgentProfilesDocument = {
    schemaVersion: 1,
    profiles: loadedProfiles.document.profiles.map((candidate, index) =>
      index === profileIndex
        ? {
            ...candidate,
            skills: candidate.skills.map((binding) =>
              binding.id === "staticcomic-character-designer"
                ? { ...binding, sha256: expectedSkillPackageSha256 }
                : binding,
            ),
          }
        : candidate,
    ),
  };
  if (!isAgentProfilesDocument(updatedProfiles)) {
    throw new Error(
      "The migrated Character Designer Agent Profile is invalid.",
    );
  }

  const schemaSha256 = sha256(schemaBytes);
  const skillSha256 = sha256(skillBytes);
  const profilesSha256 = sha256(profilesBytes);
  const migration: BundledCharacterDesignerMigration = {
    schema: {
      absolutePath: schemaPath,
      backupPath: `${schemaPath}.backup-${schemaSha256}`,
      originalBytes: schemaBytes,
      originalSha256: schemaSha256,
      upgrade: schemaFile.contents,
    },
    skill: {
      absolutePath: skillPath,
      backupPath: join(
        packagePath,
        "agents",
        `staticcomic-character-designer.SKILL.md.backup-${skillSha256}`,
      ),
      originalBytes: skillBytes,
      originalSha256: skillSha256,
      upgrade: skillFile.contents,
    },
    profiles: {
      absolutePath: profilesPath,
      backupPath: `${profilesPath}.backup-${profilesSha256}`,
      originalBytes: profilesBytes,
      originalSha256: profilesSha256,
      upgrade: serializeBoundedAgentProfilesDocument(updatedProfiles),
    },
    expectedSkillPackageSha256,
  };
  await Promise.all(
    [migration.schema, migration.skill, migration.profiles].map((file) =>
      assertCompatibleSchemaMigrationBackup(file),
    ),
  );
  return migration;
}

function bundledSingleFileSkillPackageSha256(
  relativePath: string,
  contents: string,
): string {
  const relativePathBytes = Buffer.from(relativePath, "utf8");
  const relativePathLength = Buffer.alloc(4);
  relativePathLength.writeUInt32BE(relativePathBytes.byteLength);
  const contentLength = Buffer.alloc(8);
  contentLength.writeBigUInt64BE(BigInt(Buffer.byteLength(contents, "utf8")));
  return createHash("sha256")
    .update("staticcomic-skill-package-v1\0", "utf8")
    .update(relativePathLength)
    .update(relativePathBytes)
    .update(contentLength)
    .update(contents, "utf8")
    .digest("hex");
}

async function applyHistoricalBundledCharacterDesignerMigration(
  packagePath: string,
  migration: BundledCharacterDesignerMigration | null,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<void> {
  if (migration === null) {
    return;
  }
  const files = [migration.schema, migration.skill, migration.profiles];
  const attempted: BundledAgentSchemaMigration[] = [];
  const createdBackups: CreatedSchemaMigrationBackup[] = [];
  try {
    await Promise.all(files.map(assertSchemaMigrationSourceUnchanged));
    for (const file of files) {
      const created = await createSchemaMigrationBackup(
        packagePath,
        file,
        boundary,
      );
      if (created !== null) {
        createdBackups.push(created);
      }
    }

    await beforeBundledAgentMigrationWrite(
      packagePath,
      migration.schema,
      "upgrade",
      boundary,
    );
    await assertSchemaMigrationSourceUnchanged(migration.schema);
    attempted.push(migration.schema);
    await conditionallyPublishBundledAgentMigrationFile(
      packagePath,
      migration.schema,
      "upgrade",
      maximumAgentOutputSchemaBytes,
      boundary,
      async (temporaryPath) => {
        const serialized = await readBoundedRegularFileUtf8(
          temporaryPath,
          maximumAgentOutputSchemaBytes,
        );
        if (
          serialized !== migration.schema.upgrade ||
          !isValidAgentOutputSchemaDocument(serialized)
        ) {
          throw new Error(
            "The migrated Character Designer output Schema is invalid.",
          );
        }
      },
    );

    await beforeBundledAgentMigrationWrite(
      packagePath,
      migration.skill,
      "upgrade",
      boundary,
    );
    await assertSchemaMigrationSourceUnchanged(migration.skill);
    attempted.push(migration.skill);
    await conditionallyPublishBundledAgentMigrationFile(
      packagePath,
      migration.skill,
      "upgrade",
      maximumAgentOutputSchemaBytes,
      boundary,
      async (temporaryPath) => {
        const serialized = await readBoundedRegularFileUtf8(
          temporaryPath,
          maximumAgentOutputSchemaBytes,
        );
        if (serialized !== migration.skill.upgrade) {
          throw new Error("The migrated Character Designer Skill is invalid.");
        }
      },
    );

    await beforeBundledAgentMigrationWrite(
      packagePath,
      migration.profiles,
      "upgrade",
      boundary,
    );
    await assertSchemaMigrationSourceUnchanged(migration.profiles);
    attempted.push(migration.profiles);
    await conditionallyPublishBundledAgentMigrationFile(
      packagePath,
      migration.profiles,
      "upgrade",
      maximumAgentProfilesBytes,
      boundary,
      async (temporaryPath) => {
        const serialized = await readBoundedRegularFileUtf8(
          temporaryPath,
          maximumAgentProfilesBytes,
        );
        const value: unknown = JSON.parse(serialized);
        if (
          serialized !== migration.profiles.upgrade ||
          !isAgentProfilesDocument(value)
        ) {
          throw new Error(
            "The migrated Character Designer Agent Profile is invalid.",
          );
        }
      },
    );

    const migratedSkill = (await discoverProjectSkills(packagePath)).find(
      ({ id }) => id === "staticcomic-character-designer",
    );
    const migratedProfiles = await readAgentProfilesDocument(packagePath);
    const migratedProfile = migratedProfiles.document.profiles.find(
      ({ id }) => id === "agent_profile_character_designer",
    );
    if (
      migratedSkill?.sha256 !== migration.expectedSkillPackageSha256 ||
      migratedProfile?.skills.length !== 1 ||
      migratedProfile.skills[0]?.sha256 !==
        migration.expectedSkillPackageSha256
    ) {
      throw new Error(
        "The migrated Character Designer Skill binding is inconsistent.",
      );
    }
  } catch (error) {
    const sourceRollbackErrors: unknown[] = [];
    for (const file of attempted.reverse()) {
      try {
        await rollbackBundledAgentMigrationFile(packagePath, file, boundary);
      } catch (rollbackError) {
        sourceRollbackErrors.push(rollbackError);
      }
    }
    const backupCleanupErrors: unknown[] = [];
    if (
      sourceRollbackErrors.length === 0 &&
      !(error instanceof BundledAgentMigrationConflict)
    ) {
      for (const created of createdBackups.reverse()) {
        try {
          await removeCreatedSchemaMigrationBackup(created);
        } catch (rollbackError) {
          backupCleanupErrors.push(rollbackError);
        }
      }
    }
    const rollbackErrors = [...sourceRollbackErrors, ...backupCleanupErrors];
    if (rollbackErrors.length > 0) {
      throw new AggregateError(
        [error, ...rollbackErrors],
        "Character Designer bundle migration could not be rolled back.",
      );
    }
    throw error;
  }
}

async function planKnownBundledAgentSchemaMigrations(
  packagePath: string,
): Promise<BundledAgentSchemaMigration[]> {
  const migrations: BundledAgentSchemaMigration[] = [];
  for (const file of defaultAgentSchemaFiles) {
    const absolutePath = join(packagePath, file.relativePath);
    if (!(await realFileExists(absolutePath))) {
      continue;
    }
    const schemaBytes = await readBoundedRegularFileBytes(
      absolutePath,
      maximumAgentOutputSchemaBytes,
    );
    const schemaSha256 = sha256(schemaBytes);
    const upgrade = bundledAgentSchemaUpgrade(
      file.relativePath,
      schemaBytes.toString("utf8"),
    );
    if (upgrade !== null) {
      const migration = {
        absolutePath,
        backupPath: `${absolutePath}.backup-${schemaSha256}`,
        originalBytes: schemaBytes,
        originalSha256: schemaSha256,
        upgrade,
      };
      await assertCompatibleSchemaMigrationBackup(migration);
      migrations.push(migration);
    }
  }
  return migrations;
}

async function applyKnownBundledAgentSchemaMigrations(
  packagePath: string,
  migrations: BundledAgentSchemaMigration[],
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<void> {
  const attempted: BundledAgentSchemaMigration[] = [];
  const createdBackups: CreatedSchemaMigrationBackup[] = [];
  try {
    for (const migration of migrations) {
      await assertSchemaMigrationSourceUnchanged(migration);
      const created = await createSchemaMigrationBackup(
        packagePath,
        migration,
        boundary,
      );
      if (created !== null) {
        createdBackups.push(created);
      }
      await beforeBundledAgentMigrationWrite(
        packagePath,
        migration,
        "upgrade",
        boundary,
      );
      await assertSchemaMigrationSourceUnchanged(migration);
      attempted.push(migration);
      await conditionallyPublishBundledAgentMigrationFile(
        packagePath,
        migration,
        "upgrade",
        maximumAgentOutputSchemaBytes,
        boundary,
        async (temporaryPath) => {
          const serialized = await readBoundedRegularFileUtf8(
            temporaryPath,
            maximumAgentOutputSchemaBytes,
          );
          if (
            serialized !== migration.upgrade ||
            !isValidAgentOutputSchemaDocument(serialized)
          ) {
            throw new Error("The migrated Agent output Schema is invalid.");
          }
        },
      );
    }
  } catch (error) {
    const sourceRollbackErrors: unknown[] = [];
    for (const migration of attempted.reverse()) {
      try {
        await rollbackBundledAgentMigrationFile(
          packagePath,
          migration,
          boundary,
        );
      } catch (rollbackError) {
        sourceRollbackErrors.push(rollbackError);
      }
    }
    const backupCleanupErrors: unknown[] = [];
    if (
      sourceRollbackErrors.length === 0 &&
      !(error instanceof BundledAgentMigrationConflict)
    ) {
      for (const created of createdBackups.reverse()) {
        try {
          await removeCreatedSchemaMigrationBackup(created);
        } catch (rollbackError) {
          backupCleanupErrors.push(rollbackError);
        }
      }
    }
    const rollbackErrors = [...sourceRollbackErrors, ...backupCleanupErrors];
    if (rollbackErrors.length > 0) {
      throw new AggregateError(
        [error, ...rollbackErrors],
        "Agent output Schema migration could not be rolled back.",
      );
    }
    throw error;
  }
}

interface BundledAgentSchemaMigration {
  absolutePath: string;
  backupPath: string;
  originalBytes: Buffer;
  originalSha256: string;
  upgrade: string;
}

interface CreatedSchemaMigrationBackup {
  migration: BundledAgentSchemaMigration;
  identity: CreatedFileIdentity;
  directoryIdentities: readonly SourceStorageDirectoryIdentity[];
}

class BundledAgentMigrationConflict extends Error {
  constructor(readonly recoveryRelativePath?: string, options?: ErrorOptions) {
    super(
      recoveryRelativePath === undefined
        ? "A bundled Agent asset changed while it was being migrated."
        : `A bundled Agent asset changed while it was being migrated; recover it from ${recoveryRelativePath}.`,
      options,
    );
    this.name = "BundledAgentMigrationConflict";
  }
}

async function conditionallyPublishBundledAgentMigrationFile(
  packagePath: string,
  migration: BundledAgentSchemaMigration,
  phase: "upgrade" | "rollback",
  maximumBytes: number,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  validateReplacement: (temporaryPath: string) => Promise<void>,
): Promise<void> {
  const targetPath = migration.absolutePath;
  const targetRelativePath = projectStorageRelativePath(packagePath, targetPath);
  const directory = dirname(targetPath);
  const identities = await captureProjectStorageDirectoryIdentities(
    packagePath,
    targetPath,
  );
  const expectedBytes =
    phase === "upgrade"
      ? migration.originalBytes
      : Buffer.from(migration.upgrade, "utf8");
  const replacementBytes =
    phase === "upgrade"
      ? Buffer.from(migration.upgrade, "utf8")
      : migration.originalBytes;
  if (
    expectedBytes.byteLength > maximumBytes ||
    replacementBytes.byteLength > maximumBytes
  ) {
    throw new BoundedRegularFileProblem("too_large");
  }

  const temporaryPath = join(
    directory,
    `.${basename(targetPath)}.migration-stage-${randomUUID()}`,
  );
  const guardPath = join(
    directory,
    `.${basename(targetPath).slice(0, 120)}.migration-recovery-${randomUUID()}`,
  );
  const recoveryRelativePath = projectStorageRelativePath(
    packagePath,
    guardPath,
  );
  let temporaryHandle: FileHandle | null = null;
  let temporaryIdentity: CreatedFileIdentity | null = null;
  let guardHandle: FileHandle | null = null;
  let guardIdentity: CreatedFileIdentity | null = null;
  let guardCaptured = false;
  let publishedIdentity: CreatedFileIdentity | null = null;

  const cleanupOwnedMigrationPath = (
    path: string,
    expected: CreatedFileIdentity,
    expectedOwnedBytes?: Buffer,
    ownedMaximumBytes = Number.MAX_SAFE_INTEGER,
    retainIsolated = false,
  ): Promise<boolean> =>
    unlinkCreatedFileIfIdentityMatches(
      path,
      expected,
      expectedOwnedBytes,
      ownedMaximumBytes,
      async () => {
        await boundary.beforeProjectStoragePathOperation?.({
          operation: "cleanup",
          purpose: "agent_migration",
          phase,
          relativePath: projectStorageRelativePath(packagePath, path),
        });
      },
      async () => {
        await boundary.beforeProjectStoragePathOperation?.({
          operation: "cleanup_verify",
          purpose: "agent_migration",
          phase,
          relativePath: projectStorageRelativePath(packagePath, path),
        });
      },
      retainIsolated,
      retainIsolated ? join(packagePath, "agents") : undefined,
    );

  const recoverCapturedAuthority = async (): Promise<void> => {
    if (!guardCaptured || guardIdentity === null) {
      return;
    }
    await assertStorageDirectoryIdentities(identities);
    if (
      (await readCreatedRegularFileBytes(
        guardPath,
        maximumBytes,
        guardIdentity,
      )) === null
    ) {
      throw new BundledAgentMigrationConflict(recoveryRelativePath);
    }
    if (publishedIdentity !== null) {
      const publishedBytes = await readCreatedRegularFileBytes(
        targetPath,
        maximumBytes,
        publishedIdentity,
      );
      if (publishedBytes === null || !publishedBytes.equals(replacementBytes)) {
        throw new BundledAgentMigrationConflict(recoveryRelativePath);
      }
      if (
        !(await cleanupOwnedMigrationPath(
          targetPath,
          publishedIdentity,
          replacementBytes,
          maximumBytes,
          true,
        ))
      ) {
        throw new BundledAgentMigrationConflict(recoveryRelativePath);
      }
      publishedIdentity = null;
    } else if ((await lstatBigIntIfPresent(targetPath)) !== null) {
      throw new BundledAgentMigrationConflict(recoveryRelativePath);
    }
    await assertStorageDirectoryIdentities(identities);
    if (
      (await readCreatedRegularFileBytes(
        guardPath,
        maximumBytes,
        guardIdentity,
      )) === null
    ) {
      throw new BundledAgentMigrationConflict(recoveryRelativePath);
    }
    try {
      await link(guardPath, targetPath);
    } catch (error) {
      if (isExistingPathError(error)) {
        throw new BundledAgentMigrationConflict(recoveryRelativePath, {
          cause: error,
        });
      }
      throw error;
    }
    await assertStorageDirectoryIdentities(identities);
    const restored = await lstat(targetPath, { bigint: true });
    if (
      restored.isSymbolicLink() ||
      !restored.isFile() ||
      restored.dev !== guardIdentity.device ||
      restored.ino !== guardIdentity.inode ||
      !(await cleanupOwnedMigrationPath(
        guardPath,
        guardIdentity,
        expectedBytes,
        maximumBytes,
        true,
      ))
    ) {
      throw new BundledAgentMigrationConflict(recoveryRelativePath);
    }
    guardCaptured = false;
    guardIdentity = null;
    await syncDirectory(directory);
  };

  try {
    temporaryHandle = await open(temporaryPath, "wx");
    const openedTemporaryMetadata = await temporaryHandle.stat({ bigint: true });
    if (!openedTemporaryMetadata.isFile() || openedTemporaryMetadata.nlink !== 1n) {
      throw new BundledAgentMigrationConflict();
    }
    temporaryIdentity = {
      created: true,
      device: openedTemporaryMetadata.dev,
      inode: openedTemporaryMetadata.ino,
    };
    await temporaryHandle.writeFile(replacementBytes);
    await temporaryHandle.sync();
    const temporaryMetadata = await temporaryHandle.stat({ bigint: true });
    if (
      !temporaryMetadata.isFile() ||
      temporaryMetadata.nlink !== 1n ||
      temporaryMetadata.dev !== temporaryIdentity.device ||
      temporaryMetadata.ino !== temporaryIdentity.inode
    ) {
      throw new BundledAgentMigrationConflict();
    }
    await temporaryHandle.close();
    temporaryHandle = null;
    await validateReplacement(temporaryPath);
    await assertStorageDirectoryIdentities(identities);

    guardHandle = await open(guardPath, "wx");
    const openedGuardMetadata = await guardHandle.stat({ bigint: true });
    if (!openedGuardMetadata.isFile() || openedGuardMetadata.nlink !== 1n) {
      throw new BundledAgentMigrationConflict();
    }
    guardIdentity = {
      created: true,
      device: openedGuardMetadata.dev,
      inode: openedGuardMetadata.ino,
    };
    await guardHandle.sync();
    const guardPlaceholderMetadata = await guardHandle.stat({ bigint: true });
    if (
      !guardPlaceholderMetadata.isFile() ||
      guardPlaceholderMetadata.nlink !== 1n ||
      guardPlaceholderMetadata.dev !== guardIdentity.device ||
      guardPlaceholderMetadata.ino !== guardIdentity.inode
    ) {
      throw new BundledAgentMigrationConflict();
    }
    await guardHandle.close();
    guardHandle = null;
    await syncDirectory(directory);
    await assertStorageDirectoryIdentities(identities);
    await boundary.beforeProjectStoragePathOperation?.({
      operation: "rename",
      purpose: "agent_migration",
      phase,
      relativePath: targetRelativePath,
    });
    await assertStorageDirectoryIdentities(identities);
    if (
      (await readCreatedRegularFileBytes(guardPath, 0, guardIdentity)) === null
    ) {
      throw new BundledAgentMigrationConflict(recoveryRelativePath);
    }
    await rename(targetPath, guardPath);
    guardCaptured = true;
    const capturedMetadata = await lstat(guardPath, { bigint: true });
    if (
      capturedMetadata.isSymbolicLink() ||
      !capturedMetadata.isFile() ||
      capturedMetadata.nlink !== 1n
    ) {
      throw new BundledAgentMigrationConflict(recoveryRelativePath);
    }
    guardIdentity = {
      created: false,
      device: capturedMetadata.dev,
      inode: capturedMetadata.ino,
    };
    await assertStorageDirectoryIdentities(identities);

    const capturedBytes = await readBoundedRegularFileBytes(
      guardPath,
      maximumBytes,
      { requireSingleLink: true },
    );
    if (!capturedBytes.equals(expectedBytes)) {
      throw new BundledAgentMigrationConflict();
    }

    await assertStorageDirectoryIdentities(identities);
    await boundary.beforeProjectStoragePathOperation?.({
      operation: "link",
      purpose: "agent_migration",
      phase,
      relativePath: targetRelativePath,
    });
    await assertStorageDirectoryIdentities(identities);
    if (
      temporaryIdentity === null ||
      !(
        await readCreatedRegularFileBytes(
          temporaryPath,
          maximumBytes,
          temporaryIdentity,
        )
      )?.equals(replacementBytes)
    ) {
      throw new BundledAgentMigrationConflict(recoveryRelativePath);
    }
    try {
      await link(temporaryPath, targetPath);
      publishedIdentity = temporaryIdentity;
    } catch (error) {
      if (isExistingPathError(error)) {
        throw new BundledAgentMigrationConflict(recoveryRelativePath, {
          cause: error,
        });
      }
      throw error;
    }
    if (
      temporaryIdentity === null ||
      !(await cleanupOwnedMigrationPath(
        temporaryPath,
        temporaryIdentity,
        replacementBytes,
        maximumBytes,
      ))
    ) {
      throw new BundledAgentMigrationConflict(recoveryRelativePath);
    }
    temporaryIdentity = null;
    await boundary.beforeProjectStoragePathOperation?.({
      operation: "verify",
      purpose: "agent_migration",
      phase,
      relativePath: targetRelativePath,
    });
    await assertStorageDirectoryIdentities(identities);
    const publishedBytes = await readBoundedRegularFileBytes(
      targetPath,
      maximumBytes,
      { requireSingleLink: true },
    );
    if (!publishedBytes.equals(replacementBytes)) {
      throw new BundledAgentMigrationConflict(recoveryRelativePath);
    }
    if (
      guardIdentity === null ||
      !(await cleanupOwnedMigrationPath(
        guardPath,
        guardIdentity,
        expectedBytes,
        maximumBytes,
        true,
      ))
    ) {
      throw new BundledAgentMigrationConflict(recoveryRelativePath);
    }
    guardCaptured = false;
    guardIdentity = null;
    await syncDirectory(directory);
  } catch (error) {
    const recoveryErrors: unknown[] = [];
    try {
      await temporaryHandle?.close();
    } catch (closeError) {
      recoveryErrors.push(closeError);
    }
    temporaryHandle = null;
    if (temporaryIdentity !== null) {
      try {
        if (
          !(await cleanupOwnedMigrationPath(
            temporaryPath,
            temporaryIdentity,
            replacementBytes,
            maximumBytes,
          ))
        ) {
          throw new BundledAgentMigrationConflict(
            projectStorageRelativePath(packagePath, temporaryPath),
          );
        }
        temporaryIdentity = null;
      } catch (cleanupError) {
        recoveryErrors.push(cleanupError);
      }
    }
    try {
      await guardHandle?.close();
    } catch (closeError) {
      recoveryErrors.push(closeError);
    }
    guardHandle = null;
    if (guardCaptured) {
      try {
        await recoverCapturedAuthority();
      } catch (recoveryError) {
        recoveryErrors.push(recoveryError);
      }
    } else if (guardIdentity !== null) {
      try {
        if (
          !(await cleanupOwnedMigrationPath(
            guardPath,
            guardIdentity,
            Buffer.alloc(0),
            0,
          ))
        ) {
          throw new BundledAgentMigrationConflict(recoveryRelativePath);
        }
        guardIdentity = null;
      } catch (cleanupError) {
        recoveryErrors.push(cleanupError);
      }
    }
    if (recoveryErrors.length > 0) {
      throw new BundledAgentMigrationConflict(
        recoveryRelativePath,
        {
          cause: new AggregateError(
            [error, ...recoveryErrors],
            `Bundled Agent migration recovery is retained at ${recoveryRelativePath}.`,
          ),
        },
      );
    }
    throw error;
  } finally {
    await temporaryHandle?.close();
    await guardHandle?.close();
  }
}

async function readCreatedRegularFileBytes(
  path: string,
  maximumBytes: number,
  expected: CreatedFileIdentity,
  requiredLinkCount?: bigint,
): Promise<Buffer | null> {
  const before = await lstatBigIntIfPresent(path);
  if (
    before === null ||
    before.isSymbolicLink() ||
    !before.isFile() ||
    before.dev !== expected.device ||
    before.ino !== expected.inode ||
    (requiredLinkCount !== undefined && before.nlink !== requiredLinkCount)
  ) {
    return null;
  }
  const bytes = await readBoundedRegularFileBytes(path, maximumBytes);
  const after = await lstatBigIntIfPresent(path);
  if (
    after === null ||
    after.isSymbolicLink() ||
    !after.isFile() ||
    after.dev !== expected.device ||
    after.ino !== expected.inode ||
    (requiredLinkCount !== undefined && after.nlink !== requiredLinkCount)
  ) {
    return null;
  }
  return bytes;
}

async function unlinkCreatedFileIfIdentityMatches(
  path: string,
  expected: CreatedFileIdentity,
  expectedBytes?: Buffer,
  maximumBytes = Number.MAX_SAFE_INTEGER,
  beforePathRemoval?: () => Promise<void>,
  afterIsolationVerified?: () => Promise<void>,
  retainIsolated = false,
  recoveryDirectory?: string,
): Promise<boolean> {
  const metadata = await lstatBigIntIfPresent(path);
  if (metadata === null) {
    return true;
  }
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.dev !== expected.device ||
    metadata.ino !== expected.inode
  ) {
    return false;
  }
  if (expectedBytes !== undefined) {
    const currentBytes = await readCreatedRegularFileBytes(
      path,
      maximumBytes,
      expected,
    );
    if (currentBytes === null || !currentBytes.equals(expectedBytes)) {
      return false;
    }
  }
  const latest = await lstatBigIntIfPresent(path);
  if (
    latest === null ||
    latest.isSymbolicLink() ||
    !latest.isFile() ||
    latest.dev !== expected.device ||
    latest.ino !== expected.inode
  ) {
    return false;
  }
  await beforePathRemoval?.();
  const directory = dirname(path);
  const isolationDirectory = recoveryDirectory ?? directory;
  if (recoveryDirectory !== undefined) {
    await assertRealDirectory(isolationDirectory);
  }
  const recoveryPath = join(
    isolationDirectory,
    recoveryDirectory === undefined
      ? `.${basename(path).slice(0, 120)}.cleanup-recovery-${randomUUID()}`
      : `.cleanup-recovery-${sha256(path).slice(0, 16)}-${randomUUID()}`,
  );
  try {
    await rename(path, recoveryPath);
  } catch (error) {
    if (isMissingPathError(error)) {
      return (await lstatBigIntIfPresent(path)) === null;
    }
    throw error;
  }
  await syncDirectory(directory);
  if (isolationDirectory !== directory) {
    await syncDirectory(isolationDirectory);
  }
  const isolatedBytes = await readCreatedRegularFileBytes(
    recoveryPath,
    maximumBytes,
    expected,
  );
  const isolatedMatches =
    isolatedBytes !== null &&
    (expectedBytes === undefined || isolatedBytes.equals(expectedBytes));
  const restoreIsolatedPath = async (): Promise<boolean> => {
    try {
      await link(recoveryPath, path);
      await syncDirectory(directory);
    } catch (error) {
      if (!isExistingPathError(error)) {
        throw new AggregateError(
          [error],
          `A concurrent file is retained at ${recoveryPath}.`,
        );
      }
    }
    return false;
  };
  if (!isolatedMatches) {
    return restoreIsolatedPath();
  }
  await afterIsolationVerified?.();
  const finalIsolatedBytes = await readCreatedRegularFileBytes(
    recoveryPath,
    maximumBytes,
    expected,
  );
  if (
    finalIsolatedBytes === null ||
    (expectedBytes !== undefined && !finalIsolatedBytes.equals(expectedBytes))
  ) {
    return restoreIsolatedPath();
  }
  if (retainIsolated) {
    return true;
  }
  await unlink(recoveryPath);
  await syncDirectory(isolationDirectory);
  return true;
}

async function assertCompatibleSchemaMigrationBackup(
  migration: BundledAgentSchemaMigration,
): Promise<boolean> {
  const metadata = await lstatIfPresent(migration.backupPath);
  if (metadata === null) {
    return false;
  }
  if (metadata.isSymbolicLink() || !metadata.isFile()) {
    throw new Error("The Agent output Schema migration backup is unavailable.");
  }
  const backupBytes = await readBoundedRegularFileBytes(
    migration.backupPath,
    maximumAgentOutputSchemaBytes,
  );
  if (sha256(backupBytes) !== migration.originalSha256) {
    throw new Error("The Agent output Schema migration backup conflicts.");
  }
  return true;
}

async function assertSchemaMigrationSourceUnchanged(
  migration: BundledAgentSchemaMigration,
): Promise<void> {
  const currentBytes = await readBoundedRegularFileBytes(
    migration.absolutePath,
    maximumAgentOutputSchemaBytes,
  );
  if (sha256(currentBytes) !== migration.originalSha256) {
    throw new BundledAgentMigrationConflict();
  }
}

async function beforeBundledAgentMigrationWrite(
  packagePath: string,
  migration: BundledAgentSchemaMigration,
  phase: "upgrade" | "rollback",
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
): Promise<void> {
  const relativePath = relative(packagePath, migration.absolutePath).replaceAll(
    "\\",
    "/",
  );
  if (
    relativePath.length === 0 ||
    relativePath === ".." ||
    relativePath.startsWith("../")
  ) {
    throw new BundledAgentMigrationConflict();
  }
  await boundary.beforeBundledAgentMigrationWrite?.({ phase, relativePath });
}

async function rollbackBundledAgentMigrationFile(
  packagePath: string,
  migration: BundledAgentSchemaMigration,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
): Promise<void> {
  await beforeBundledAgentMigrationWrite(
    packagePath,
    migration,
    "rollback",
    boundary,
  );
  const currentBytes = await readBoundedRegularFileBytes(
    migration.absolutePath,
    maximumAgentOutputSchemaBytes,
  );
  if (sha256(currentBytes) === migration.originalSha256) {
    return;
  }
  if (!currentBytes.equals(Buffer.from(migration.upgrade, "utf8"))) {
    throw new BundledAgentMigrationConflict();
  }
  await conditionallyPublishBundledAgentMigrationFile(
    packagePath,
    migration,
    "rollback",
    maximumAgentOutputSchemaBytes,
    boundary,
    async (temporaryPath) => {
      const restoredBytes = await readBoundedRegularFileBytes(
        temporaryPath,
        maximumAgentOutputSchemaBytes,
      );
      if (!restoredBytes.equals(migration.originalBytes)) {
        throw new BundledAgentMigrationConflict();
      }
    },
  );
}

async function createSchemaMigrationBackup(
  packagePath: string,
  migration: BundledAgentSchemaMigration,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
): Promise<CreatedSchemaMigrationBackup | null> {
  if (await assertCompatibleSchemaMigrationBackup(migration)) {
    return null;
  }
  const identityGroups = await Promise.all([
    captureProjectStorageDirectoryIdentities(
      packagePath,
      migration.absolutePath,
    ),
    captureProjectStorageDirectoryIdentities(packagePath, migration.backupPath),
  ]);
  const identityByPath = new Map<string, SourceStorageDirectoryIdentity>();
  for (const identity of identityGroups.flat()) {
    const existing = identityByPath.get(identity.path);
    if (
      existing !== undefined &&
      (existing.dev !== identity.dev || existing.ino !== identity.ino)
    ) {
      throw new BundledAgentMigrationConflict();
    }
    identityByPath.set(identity.path, identity);
  }
  const directoryIdentities = [...identityByPath.values()];
  const backupRelativePath = projectStorageRelativePath(
    packagePath,
    migration.backupPath,
  );
  let identity: CreatedFileIdentity | null = null;
  try {
    await assertStorageDirectoryIdentities(directoryIdentities);
    await assertSchemaMigrationSourceUnchanged(migration);
    await boundary.beforeProjectStoragePathOperation?.({
      operation: "copy",
      purpose: "agent_migration_backup",
      phase: "backup",
      relativePath: backupRelativePath,
    });
    await assertStorageDirectoryIdentities(directoryIdentities);
    await assertSchemaMigrationSourceUnchanged(migration);
    await copyFile(
      migration.absolutePath,
      migration.backupPath,
      fileSystemConstants.COPYFILE_EXCL,
    );
    const copiedMetadata = await lstat(migration.backupPath, { bigint: true });
    if (
      copiedMetadata.isSymbolicLink() ||
      !copiedMetadata.isFile() ||
      copiedMetadata.nlink !== 1n
    ) {
      throw new BundledAgentMigrationConflict(backupRelativePath);
    }
    identity = {
      created: true,
      device: copiedMetadata.dev,
      inode: copiedMetadata.ino,
    };
  } catch (error) {
    if (identity === null && isExistingPathError(error)) {
      await assertStorageDirectoryIdentities(directoryIdentities);
      await assertCompatibleSchemaMigrationBackup(migration);
      return null;
    }
    throw error;
  }
  try {
    await boundary.beforeProjectStoragePathOperation?.({
      operation: "verify",
      purpose: "agent_migration_backup",
      phase: "backup",
      relativePath: backupRelativePath,
    });
    await assertStorageDirectoryIdentities(directoryIdentities);
    await assertSchemaMigrationSourceUnchanged(migration);
    const copiedBytes = await readCreatedRegularFileBytes(
      migration.backupPath,
      maximumAgentOutputSchemaBytes,
      identity,
      1n,
    );
    if (copiedBytes === null || !copiedBytes.equals(migration.originalBytes)) {
      throw new BundledAgentMigrationConflict(backupRelativePath);
    }
    await syncFile(migration.backupPath);
    await syncDirectory(dirname(migration.backupPath));
    await assertStorageDirectoryIdentities(directoryIdentities);
    return { migration, identity, directoryIdentities };
  } catch (error) {
    const created = { migration, identity, directoryIdentities };
    if (error instanceof BundledAgentMigrationConflict) {
      throw new BundledAgentMigrationConflict(backupRelativePath, {
        cause: error,
      });
    }
    try {
      await removeCreatedSchemaMigrationBackup(created);
    } catch (recoveryError) {
      throw new AggregateError(
        [error, recoveryError],
        `The Agent migration backup is retained at ${backupRelativePath}.`,
      );
    }
    throw error;
  }
}

async function removeCreatedSchemaMigrationBackup(
  created: CreatedSchemaMigrationBackup,
): Promise<void> {
  await assertStorageDirectoryIdentities(created.directoryIdentities);
  if (
    !(await unlinkCreatedFileIfIdentityMatches(
      created.migration.backupPath,
      created.identity,
      created.migration.originalBytes,
      maximumAgentOutputSchemaBytes,
    ))
  ) {
    throw new BundledAgentMigrationConflict(
      created.migration.backupPath,
    );
  }
  await assertStorageDirectoryIdentities(created.directoryIdentities);
}

async function syncFile(path: string): Promise<void> {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function readAgentProfilesSnapshot(
  packagePath: string,
): Promise<AgentProfilesSnapshot> {
  const current = await readAgentProfilesDocument(packagePath);
  return {
    revision: current.revision,
    profiles: current.document.profiles,
  };
}

interface LoadedAgentProfiles {
  document: AgentProfilesDocument;
  revision: string;
}

async function readAgentProfilesDocument(
  packagePath: string,
): Promise<LoadedAgentProfiles> {
  try {
    await assertRealDirectory(join(packagePath, "agents"));
    const profilesPath = join(packagePath, "agents/profiles.json");
    const serialized = await readBoundedRegularFileUtf8(
      profilesPath,
      maximumAgentProfilesBytes,
    );
    const value: unknown = JSON.parse(serialized);
    if (!isAgentProfilesDocument(value)) {
      throw new ProductionProblem(
        "agent.profiles_invalid",
        "Agent Profiles do not match the supported schema.",
      );
    }
    return {
      revision: sha256(serialized),
      document: value,
    };
  } catch (error) {
    if (error instanceof BoundedRegularFileProblem) {
      if (error.reason === "symlink") {
        throw projectSymlinkProblem();
      }
      if (error.reason === "missing" || error.reason === "unavailable") {
        throw asProjectProblem("agent.profiles_unavailable", error);
      }
    }
    throw asProjectProblem("agent.profiles_invalid", error);
  }
}

const maximumAgentProfilesBytes = 1024 * 1024;
const maximumAgentOutputSchemaBytes = 8 * 1024 * 1024;
const maximumSourceScriptBytes = 4 * 1024 * 1024;
const maximumAnalysisBytes = 8 * 1024 * 1024;
const maximumCharacterDesignerOutputBytes = 16 * 1024 * 1024;
const maximumCharacterDesignCatalogBytes = 16 * 1024 * 1024;
const maximumNarrationOverrideBytes = 4 * 1024 * 1024;
const maximumNarrationOverrideCharacters = 2_000_000;
const maximumNarrationAudioBytes = 64 * 1024 * 1024;
const maximumNarrationTimestampsBytes = 32 * 1024 * 1024;
const maximumNarrationMasterBytes = 32 * 1024 * 1024;
const maximumPronunciationLexiconBytes = 256 * 1024;
const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

async function readContentAddressedUtf8(
  path: string,
  maximumBytes: number,
  expectedSha256: string,
): Promise<string | null> {
  const bytes = await readBoundedRegularFileBytes(path, maximumBytes);
  if (sha256(bytes) !== expectedSha256) {
    return null;
  }
  return fatalUtf8Decoder.decode(bytes);
}

interface SourceStorageDirectoryIdentity extends ProjectRootIdentity {
  path: string;
}

function projectStorageRelativePath(
  packagePath: string,
  absolutePath: string,
): string {
  const relativePath = relative(packagePath, absolutePath).replaceAll("\\", "/");
  if (
    relativePath.length === 0 ||
    relativePath === ".." ||
    relativePath.startsWith("../")
  ) {
    throw projectLayoutProblem();
  }
  return relativePath;
}

async function captureProjectStorageDirectoryIdentities(
  packagePath: string,
  targetPath: string,
): Promise<SourceStorageDirectoryIdentity[]> {
  projectStorageRelativePath(packagePath, targetPath);
  const reversed: string[] = [];
  let cursor = dirname(targetPath);
  for (let depth = 0; depth < 64; depth += 1) {
    reversed.push(cursor);
    if (cursor === packagePath) {
      break;
    }
    const parent = dirname(cursor);
    if (parent === cursor) {
      throw projectLayoutProblem();
    }
    cursor = parent;
  }
  if (reversed.at(-1) !== packagePath) {
    throw projectLayoutProblem();
  }
  const identities: SourceStorageDirectoryIdentity[] = [];
  for (const path of reversed.reverse()) {
    const metadata = await lstat(path, { bigint: true });
    if (metadata.isSymbolicLink()) {
      throw projectSymlinkProblem();
    }
    if (!metadata.isDirectory()) {
      throw projectLayoutProblem();
    }
    identities.push({ path, dev: metadata.dev, ino: metadata.ino });
  }
  return identities;
}

async function readSourceStorageBytes(
  packagePath: string,
  relativePath: string,
  maximumBytes: number,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<Buffer> {
  return withStableSourceStorageDirectories(
    packagePath,
    { access: "read", relativePath },
    boundary,
    () =>
      readBoundedRegularFileBytes(
        join(packagePath, relativePath),
        maximumBytes,
      ),
  );
}

async function readSourceStorageContentAddressedUtf8(
  packagePath: string,
  relativePath: string,
  maximumBytes: number,
  expectedSha256: string,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<string | null> {
  return withStableSourceStorageDirectories(
    packagePath,
    { access: "read", relativePath },
    boundary,
    () =>
      readContentAddressedUtf8(
        join(packagePath, relativePath),
        maximumBytes,
        expectedSha256,
      ),
  );
}

async function createOrVerifySourceStorageFile(
  packagePath: string,
  relativePath: string,
  contents: string | Buffer,
  maximumBytes: number,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<CreatedFileIdentity> {
  return withStableSourceStorageDirectories(
    packagePath,
    { access: "write", relativePath },
    boundary,
    () =>
      atomicCreateOrVerifyFile(
        join(packagePath, relativePath),
        contents,
        maximumBytes,
      ),
  );
}

async function createOrVerifyProjectStorageFile(
  packagePath: string,
  relativePath: string,
  contents: string | Buffer,
  maximumBytes: number,
  purpose: "character_catalog" | "character_designer_output",
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<CreatedFileIdentity> {
  const path = join(packagePath, relativePath);
  const identities = await captureProjectStorageDirectoryIdentities(
    packagePath,
    path,
  );
  const expectedBytes =
    typeof contents === "string" ? Buffer.from(contents, "utf8") : contents;
  let published: CreatedFileIdentity | null = null;
  try {
    published = await atomicCreateOrVerifyFile(
      path,
      expectedBytes,
      maximumBytes,
      async () => {
        await assertStorageDirectoryIdentities(identities);
        await boundary.beforeProjectStoragePathOperation?.({
          operation: "link",
          purpose,
          phase: "create",
          relativePath,
        });
        await assertStorageDirectoryIdentities(identities);
      },
    );
    await assertStorageDirectoryIdentities(identities);
    await boundary.beforeProjectStoragePathOperation?.({
      operation: "verify",
      purpose,
      phase: "create",
      relativePath,
    });
    await assertStorageDirectoryIdentities(identities);
    const publishedBytes = await readCreatedRegularFileBytes(
      path,
      maximumBytes,
      published,
    );
    if (publishedBytes === null || !publishedBytes.equals(expectedBytes)) {
      throw new Error("The project artifact changed while it was published.");
    }
    return published;
  } catch (error) {
    if (published?.created === true) {
      try {
        if (
          !(await unlinkCreatedFileIfIdentityMatches(
            path,
            published,
            expectedBytes,
            maximumBytes,
          ))
        ) {
          throw new Error(
            `The project artifact recovery is retained at ${relativePath}.`,
          );
        }
      } catch (recoveryError) {
        throw new AggregateError(
          [error, recoveryError],
          `The project artifact could not be recovered at ${relativePath}.`,
        );
      }
    }
    throw error;
  }
}

interface CreatedFileIdentity {
  created: boolean;
  device: bigint;
  inode: bigint;
}

async function rollbackCreatedRegularFile(
  path: string,
  expected: CreatedFileIdentity,
): Promise<void> {
  await assertRealDirectory(dirname(path));
  const metadata = await lstatBigIntIfPresent(path);
  if (
    metadata === null ||
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.nlink !== 1n ||
    metadata.dev !== expected.device ||
    metadata.ino !== expected.inode
  ) {
    return;
  }
  await unlink(path);
  await syncDirectory(dirname(path));
}

async function rollbackCreatedSourceStorageFile(
  packagePath: string,
  relativePath: string,
  expected: CreatedFileIdentity,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
): Promise<void> {
  await withStableSourceStorageDirectories(
    packagePath,
    { access: "write", relativePath },
    boundary,
    async () => {
      const path = join(packagePath, relativePath);
      const metadata = await lstatBigIntIfPresent(path);
      if (
        metadata === null ||
        metadata.isSymbolicLink() ||
        !metadata.isFile() ||
        metadata.nlink !== 1n ||
        metadata.dev !== expected.device ||
        metadata.ino !== expected.inode
      ) {
        return;
      }
      await unlink(path);
      await syncDirectory(dirname(path));
    },
  );
}

async function withStableSourceStorageDirectories<T>(
  packagePath: string,
  access: Readonly<SourceStorageAccess>,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  operation: () => Promise<T>,
): Promise<T> {
  const identities = await captureSourceStorageDirectoryIdentities(
    packagePath,
    access.relativePath,
  );
  await boundary.beforeSourceStorageAccess?.(access);
  let result: T;
  try {
    result = await operation();
  } catch (error) {
    await assertStorageDirectoryIdentities(identities);
    throw error;
  }
  await assertStorageDirectoryIdentities(identities);
  return result;
}

async function captureSourceStorageDirectoryIdentities(
  packagePath: string,
  relativePath: string,
): Promise<SourceStorageDirectoryIdentity[]> {
  const directories = sourceStorageDirectoriesFor(packagePath, relativePath);
  const identities: SourceStorageDirectoryIdentity[] = [];
  for (const path of directories) {
    const metadata = await lstat(path, { bigint: true });
    if (metadata.isSymbolicLink()) {
      throw projectSymlinkProblem();
    }
    if (!metadata.isDirectory()) {
      throw projectLayoutProblem();
    }
    identities.push({ path, dev: metadata.dev, ino: metadata.ino });
  }
  return identities;
}

async function assertStorageDirectoryIdentities(
  identities: readonly SourceStorageDirectoryIdentity[],
): Promise<void> {
  for (const identity of identities) {
    const metadata = await lstatBigIntIfPresent(identity.path);
    if (metadata?.isSymbolicLink()) {
      throw projectSymlinkProblem();
    }
    if (
      metadata === null ||
      !metadata.isDirectory() ||
      metadata.dev !== identity.dev ||
      metadata.ino !== identity.ino
    ) {
      throw projectLayoutProblem();
    }
  }
}

async function captureCharacterStorageDirectoryIdentities(
  packagePath: string,
  characterDesignId: string,
): Promise<SourceStorageDirectoryIdentity[]> {
  try {
    const identities: SourceStorageDirectoryIdentity[] = [];
    for (const path of [
      packagePath,
      join(packagePath, "characters"),
      join(packagePath, "characters/references"),
      join(packagePath, "characters/references", characterDesignId),
    ]) {
      const metadata = await lstat(path, { bigint: true });
      if (metadata.isSymbolicLink()) {
        throw projectSymlinkProblem();
      }
      if (!metadata.isDirectory()) {
        throw projectLayoutProblem();
      }
      identities.push({ path, dev: metadata.dev, ino: metadata.ino });
    }
    return identities;
  } catch (error) {
    throw characterReferenceStorageChangedProblem(error);
  }
}

async function assertCharacterStorageDirectoryIdentities(
  identities: readonly SourceStorageDirectoryIdentity[],
): Promise<void> {
  try {
    await assertStorageDirectoryIdentities(identities);
  } catch (error) {
    throw characterReferenceStorageChangedProblem(error);
  }
}

function characterReferenceStorageChangedProblem(
  cause: unknown,
): ProductionProblem {
  return new ProductionProblem(
    "character_reference.import_failed",
    "The Project reference directory changed during import.",
    { cause },
  );
}

async function lstatBigIntIfPresent(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (isMissingPathError(error)) {
      return null;
    }
    throw error;
  }
}

function sourceStorageDirectoriesFor(
  packagePath: string,
  relativePath: string,
): string[] {
  const sourcesPath = join(packagePath, "sources");
  if (relativePath.startsWith("sources/analysis/")) {
    return [packagePath, sourcesPath, join(sourcesPath, "analysis")];
  }
  if (relativePath.startsWith("sources/narration/")) {
    return [packagePath, sourcesPath, join(sourcesPath, "narration")];
  }
  throw new Error("The Source storage artifact path is outside its boundary.");
}

function serializeBoundedAgentProfilesDocument(
  document: AgentProfilesDocument,
): string {
  const serialized = serializeAgentProfilesDocument(document);
  if (Buffer.byteLength(serialized, "utf8") > maximumAgentProfilesBytes) {
    throw new ProductionProblem(
      "agent.profiles_invalid",
      "Agent Profiles exceed the supported file size.",
    );
  }
  return serialized;
}

async function discoverProjectSkills(
  packagePath: string,
): Promise<ProjectSkill[]> {
  const agentsDirectory = join(packagePath, "agents");
  const skillsDirectory = join(agentsDirectory, "skills");
  await assertRealDirectory(agentsDirectory);
  await assertRealDirectory(skillsDirectory);
  const skillIds: string[] = [];
  const entries = await opendir(skillsDirectory);
  let entryCount = 0;

  for await (const entry of entries) {
    if (entryCount >= maximumProjectSkillsDirectoryEntries) {
      throw projectSkillDiscoveryLimitProblem();
    }
    entryCount += 1;
    if (entry.isSymbolicLink()) {
      throw projectSymlinkProblem();
    }
    if (!entry.isDirectory() || !isValidAgentSkillName(entry.name)) {
      continue;
    }
    if (skillIds.length >= maximumProjectSkillCandidates) {
      throw projectSkillDiscoveryLimitProblem();
    }
    skillIds.push(entry.name);
  }

  const skills: ProjectSkill[] = [];
  for (const skillId of skillIds.sort(compareAscii)) {
    const skillDirectory = join(skillsDirectory, skillId);
    await assertRealDirectory(skillDirectory);
    const skillPath = join(skillDirectory, "SKILL.md");
    if (!(await realFileExists(skillPath))) {
      continue;
    }
    skills.push({
      id: skillId,
      sha256: await hashProjectSkillPackage({
        agentsDirectory,
        packagePath,
        skillDirectory,
        skillsDirectory,
      }),
    });
  }

  return skills;
}

const maximumProjectSkillsDirectoryEntries = 1_024;
const maximumProjectSkillCandidates = 256;

function compareAscii(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function scriptAnalysisConfigurationKey(input: {
  profileSha256: string;
  outputSchemaSha256: string;
}): string {
  return sha256(
    JSON.stringify({
      contract: "script-analysis-configuration/v1",
      profileSha256: input.profileSha256,
      outputSchemaSha256: input.outputSchemaSha256,
    }),
  );
}

function characterDesignConfigurationKey(input: {
  profileSha256: string;
  outputSchemaSha256: string;
}): string {
  return sha256(
    JSON.stringify({
      contract: "character-designs-configuration/v1",
      profileSha256: input.profileSha256,
      outputSchemaSha256: input.outputSchemaSha256,
    }),
  );
}

function sourceProjection(
  source: ProjectManifest["sources"][number],
  analysisStatus: StoredSourceProjection["analysisStatus"] = source.analysisPath ===
  undefined
    ? "ready"
    : "complete",
): StoredSourceProjection {
  return {
    id: source.id,
    relativePath: source.relativePath,
    originalFilename: source.originalFilename,
    sha256: source.sha256,
    importedAt: source.importedAt,
    ...(source.analysisPath === undefined
      ? {}
      : { analysisPath: source.analysisPath }),
    analysisStatus,
  };
}

async function analysisStatusForSource(
  packagePath: string,
  source: ProjectManifest["sources"][number],
  currentConfigurationKey: string | null,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<StoredSourceProjection["analysisStatus"]> {
  if (source.analysisPath === undefined) {
    return "ready";
  }
  if (
    currentConfigurationKey === null ||
    source.analysisConfigurationKey !== currentConfigurationKey
  ) {
    return "stale";
  }
  try {
    const serialized = await readSourceStorageContentAddressedUtf8(
      packagePath,
      source.analysisPath,
      maximumAnalysisBytes,
      analysisContentSha256(source.analysisPath),
      boundary,
    );
    if (serialized === null) {
      return "failed";
    }
    const value: unknown = JSON.parse(serialized);
    if (
      typeof value !== "object" ||
      value === null ||
      !("sourceSha256" in value) ||
      typeof value.sourceSha256 !== "string"
    ) {
      return "failed";
    }
    return value.sourceSha256 === source.sha256 ? "complete" : "stale";
  } catch {
    return "failed";
  }
}

function analysisContentSha256(analysisPath: string): string {
  const filename = basename(analysisPath);
  const suffix = ".analysis.json";
  const withoutSuffix = filename.slice(0, -suffix.length);
  return withoutSuffix.slice(withoutSuffix.lastIndexOf(".") + 1);
}

function pronunciationLexiconSha256(relativePath: string): string {
  const match =
    /^sources\/narration\/pronunciation-lexicon\.([a-f0-9]{64})\.json$/u.exec(
      relativePath,
    );
  if (match?.[1] === undefined) {
    throw new ProductionProblem(
      "pronunciation_lexicon.invalid",
      "The pronunciation lexicon path is invalid.",
    );
  }
  return match[1];
}

function findSourceReference(
  manifest: ProjectManifest,
  sourceId: string,
): ProjectManifest["sources"][number] {
  const source = manifest.sources.find(
    (candidate) => candidate.id === sourceId,
  );
  if (source === undefined) {
    throw new ProductionProblem(
      "source.not_found",
      "The Source Script could not be found.",
    );
  }
  return source;
}

function withoutNarrationMasterReference(
  source: ProjectManifest["sources"][number],
): ProjectManifest["sources"][number] {
  const {
    narrationMasterPath: _narrationMasterPath,
    narrationMasterSha256: _narrationMasterSha256,
    ...sourceWithoutMaster
  } = source;
  return sourceWithoutMaster;
}

function withoutCharacterDesignReference(
  source: ProjectManifest["sources"][number],
): ProjectManifest["sources"][number] {
  const {
    characterDesignsPath: _characterDesignsPath,
    characterDesignsSha256: _characterDesignsSha256,
    ...sourceWithoutCharacterDesigns
  } = source;
  return sourceWithoutCharacterDesigns;
}

function sourceReadProblemCode(error: BoundedRegularFileProblem): string {
  switch (error.reason) {
    case "too_large":
      return "source.too_large";
    case "symlink":
      return "source.symlink_forbidden";
    case "not_regular":
      return "source.not_regular";
    case "changed":
      return "source.changed";
    case "missing":
    case "unavailable":
      return "source.unavailable";
  }
}

async function readSourceCandidate(sourcePath: string): Promise<{
  originalFilename: string;
  sourceBytes: Buffer;
}> {
  const originalFilename = basename(sourcePath);
  if (
    !originalFilename.toLocaleLowerCase("en-US").endsWith(".txt") ||
    originalFilename.length > 255 ||
    /[\\/\u0000-\u001f\u007f]/u.test(originalFilename)
  ) {
    throw new ProductionProblem(
      "source.filename_invalid",
      "Source Scripts must be TXT files with a supported filename.",
    );
  }

  let sourceBytes: Buffer;
  let sourceText: string;
  try {
    sourceBytes = await readBoundedRegularFileBytes(
      sourcePath,
      maximumSourceScriptBytes,
    );
    sourceText = fatalUtf8Decoder.decode(sourceBytes);
  } catch (error) {
    if (error instanceof BoundedRegularFileProblem) {
      throw asProjectProblem(sourceReadProblemCode(error), error);
    }
    throw asProjectProblem("source.encoding_invalid", error);
  }
  if (sourceText.trim().length === 0) {
    throw new ProductionProblem(
      "source.empty",
      "The selected Source Script is empty.",
    );
  }
  return { originalFilename, sourceBytes };
}

async function atomicWriteFile(
  path: string,
  contents: string | Buffer,
  validateTemporaryFile?: (temporaryPath: string) => Promise<void>,
): Promise<void> {
  const directory = dirname(path);
  const temporaryPath = join(
    directory,
    `.${basename(path)}.tmp-${randomUUID()}`,
  );
  let handle: FileHandle | null = null;

  try {
    handle = await open(temporaryPath, "wx");
    if (typeof contents === "string") {
      await handle.writeFile(contents, "utf8");
    } else {
      await handle.writeFile(contents);
    }
    await handle.sync();
    await handle.close();
    handle = null;
    await validateTemporaryFile?.(temporaryPath);
    await rename(temporaryPath, path);
    await syncDirectory(directory);
  } catch (error) {
    await handle?.close();
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

async function atomicCreateOrVerifyFile(
  path: string,
  contents: string | Buffer,
  maximumBytes: number,
  beforeCreate?: () => Promise<void>,
): Promise<CreatedFileIdentity> {
  const directory = dirname(path);
  const temporaryPath = join(
    directory,
    `.${basename(path)}.tmp-${randomUUID()}`,
  );
  const expectedBytes =
    typeof contents === "string" ? Buffer.from(contents, "utf8") : contents;
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 0) {
    throw new RangeError("maximumBytes must be a non-negative safe integer.");
  }
  if (expectedBytes.byteLength > maximumBytes) {
    throw new BoundedRegularFileProblem("too_large");
  }
  let handle: FileHandle | null = null;
  let temporaryIdentity: CreatedFileIdentity | null = null;
  let operationError: unknown;

  try {
    handle = await open(temporaryPath, "wx");
    const openedTemporaryMetadata = await handle.stat({ bigint: true });
    if (
      !openedTemporaryMetadata.isFile() ||
      openedTemporaryMetadata.nlink !== 1n
    ) {
      throw new Error("The staged content-addressed artifact is unsafe.");
    }
    temporaryIdentity = {
      created: true,
      device: openedTemporaryMetadata.dev,
      inode: openedTemporaryMetadata.ino,
    };
    await handle.writeFile(expectedBytes);
    await handle.sync();
    const temporaryMetadata = await handle.stat({ bigint: true });
    if (
      !temporaryMetadata.isFile() ||
      temporaryMetadata.nlink !== 1n ||
      temporaryMetadata.dev !== temporaryIdentity.device ||
      temporaryMetadata.ino !== temporaryIdentity.inode
    ) {
      throw new Error("The staged content-addressed artifact is unsafe.");
    }
    await handle.close();
    handle = null;
    let linkedIdentity: CreatedFileIdentity | null = null;
    try {
      await beforeCreate?.();
      if (
        temporaryIdentity === null ||
        !(
          await readCreatedRegularFileBytes(
            temporaryPath,
            maximumBytes,
            temporaryIdentity,
            1n,
          )
        )?.equals(expectedBytes)
      ) {
        throw new Error(
          "The staged content-addressed artifact changed before publication.",
        );
      }
      await link(temporaryPath, path);
      linkedIdentity = temporaryIdentity;
      if (
        temporaryIdentity === null ||
        !(await unlinkCreatedFileIfIdentityMatches(
          temporaryPath,
          temporaryIdentity,
          expectedBytes,
          maximumBytes,
        ))
      ) {
        throw new Error(
          "The staged content-addressed artifact could not be removed safely.",
        );
      }
      temporaryIdentity = null;
      const persistedBytes = await readBoundedRegularFileBytes(
        path,
        maximumBytes,
        { requireSingleLink: true },
      );
      if (!persistedBytes.equals(expectedBytes)) {
        throw new Error("The content-addressed artifact was not persisted exactly.");
      }
      const persistedMetadata = await lstat(path, { bigint: true });
      if (
        persistedMetadata.isSymbolicLink() ||
        !persistedMetadata.isFile() ||
        persistedMetadata.nlink !== 1n ||
        linkedIdentity === null ||
        persistedMetadata.dev !== linkedIdentity.device ||
        persistedMetadata.ino !== linkedIdentity.inode
      ) {
        throw new Error("The content-addressed artifact path is unsafe.");
      }
      await syncDirectory(directory);
      return {
        created: true,
        device: persistedMetadata.dev,
        inode: persistedMetadata.ino,
      };
    } catch (error) {
      if (!isExistingPathError(error)) {
        if (linkedIdentity !== null) {
          try {
            if (
              !(await unlinkCreatedFileIfIdentityMatches(
                path,
                linkedIdentity,
                expectedBytes,
                maximumBytes,
              ))
            ) {
              throw new Error(
                "The published content-addressed artifact changed before rollback.",
              );
            }
          } catch (rollbackError) {
            throw new AggregateError(
              [error, rollbackError],
              "The content-addressed artifact creation could not be rolled back.",
            );
          }
        }
        throw error;
      }
    }

    const metadataBefore = await lstat(path, { bigint: true });
    if (
      metadataBefore.isSymbolicLink() ||
      !metadataBefore.isFile() ||
      metadataBefore.nlink !== 1n
    ) {
      throw new Error("The content-addressed artifact path is unsafe.");
    }
    const existingBytes = await readBoundedRegularFileBytes(path, maximumBytes);
    const metadataAfter = await lstat(path, { bigint: true });
    if (
      metadataAfter.isSymbolicLink() ||
      !metadataAfter.isFile() ||
      metadataAfter.nlink !== 1n ||
      metadataAfter.dev !== metadataBefore.dev ||
      metadataAfter.ino !== metadataBefore.ino ||
      !existingBytes.equals(expectedBytes)
    ) {
      throw new Error("The content-addressed artifact already differs.");
    }
    return {
      created: false,
      device: metadataAfter.dev,
      inode: metadataAfter.ino,
    };
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];
    try {
      await handle?.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    if (temporaryIdentity !== null) {
      try {
        if (
          !(await unlinkCreatedFileIfIdentityMatches(
            temporaryPath,
            temporaryIdentity,
            expectedBytes,
            maximumBytes,
          ))
        ) {
          throw new Error(
            `The staged content-addressed artifact is retained at ${temporaryPath}.`,
          );
        }
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        operationError === undefined
          ? cleanupErrors
          : [operationError, ...cleanupErrors],
        `The staged content-addressed artifact could not be recovered at ${temporaryPath}.`,
      );
    }
  }
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function assertPathMissing(path: string): Promise<void> {
  try {
    await access(path);
  } catch (error) {
    if (isMissingPathError(error)) {
      return;
    }
    throw error;
  }
  throw new ProductionProblem(
    "project.already_exists",
    "A file or folder already exists at the selected Project path.",
  );
}

async function ensureRealDirectory(path: string): Promise<void> {
  let metadata = await lstatIfPresent(path);
  if (metadata === null) {
    await mkdir(path);
    metadata = await lstat(path);
  }
  if (metadata.isSymbolicLink()) {
    throw projectSymlinkProblem();
  }
  if (!metadata.isDirectory()) {
    throw projectLayoutProblem();
  }
}

async function assertRealDirectory(path: string): Promise<void> {
  const metadata = await lstatIfPresent(path);
  if (metadata?.isSymbolicLink()) {
    throw projectSymlinkProblem();
  }
  if (metadata === null || !metadata.isDirectory()) {
    throw projectLayoutProblem();
  }
}

async function assertSourceStorageDirectories(
  packagePath: string,
): Promise<void> {
  await assertRealDirectory(packagePath);
  await assertRealDirectory(join(packagePath, "sources"));
  await assertRealDirectory(join(packagePath, "sources/analysis"));
  await assertRealDirectory(join(packagePath, "sources/narration"));
}

async function assertCharacterStorageDirectories(
  packagePath: string,
): Promise<void> {
  await assertRealDirectory(packagePath);
  await assertRealDirectory(join(packagePath, "characters"));
  await assertRealDirectory(join(packagePath, "characters/references"));
}

async function assertAgentOutputStorageDirectories(
  packagePath: string,
): Promise<void> {
  await assertRealDirectory(packagePath);
  await assertRealDirectory(join(packagePath, "agents"));
  await assertRealDirectory(join(packagePath, "agents/outputs"));
}

async function createOrVerifyRealDirectory(path: string): Promise<void> {
  try {
    await mkdir(path);
    await syncDirectory(dirname(path));
  } catch (error) {
    if (!isExistingPathError(error)) {
      throw error;
    }
  }
  await ensureRealDirectory(path);
}

async function assertLocalReferenceMetadata(
  path: string,
  mediaType: "image/jpeg" | "image/png" | "image/webp",
): Promise<void> {
  const metadata = await lstat(path, { bigint: true });
  const extension = extname(path).toLocaleLowerCase("en-US");
  const mediaTypeMatchesPath =
    (mediaType === "image/png" && extension === ".png") ||
    (mediaType === "image/webp" && extension === ".webp") ||
    (mediaType === "image/jpeg" &&
      (extension === ".jpg" || extension === ".jpeg"));
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.nlink !== 1n ||
    metadata.size <= 0n ||
    metadata.size > BigInt(maximumLocalReferenceBytes) ||
    !mediaTypeMatchesPath
  ) {
    throw new ProductionProblem(
      "character_designs.invalid",
      "A Local Reference has unsafe Project metadata.",
    );
  }
}

async function realFileExists(path: string): Promise<boolean> {
  const metadata = await lstatIfPresent(path);
  if (metadata === null) {
    return false;
  }
  if (metadata.isSymbolicLink()) {
    throw projectSymlinkProblem();
  }
  if (!metadata.isFile()) {
    throw projectLayoutProblem();
  }
  return true;
}

async function lstatIfPresent(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (isMissingPathError(error)) {
      return null;
    }
    throw error;
  }
}

function projectSymlinkProblem(): ProductionProblem {
  return new ProductionProblem(
    "agent.project_symlink_forbidden",
    "Agent Profile assets cannot use symbolic links.",
  );
}

function projectLayoutProblem(): ProductionProblem {
  return new ProductionProblem(
    "agent.project_layout_invalid",
    "Agent Profile assets do not match the supported Project layout.",
  );
}

function projectSkillDiscoveryLimitProblem(): ProductionProblem {
  return new ProductionProblem(
    "agent.skill_package_limit_exceeded",
    "Agent Skill discovery exceeds the supported entry limits.",
  );
}

function assertPackagePath(packagePath: string): void {
  if (!packagePath.endsWith(projectPackageSuffix)) {
    throw new ProductionProblem(
      "project.path_invalid",
      `Project packages must end with ${projectPackageSuffix}.`,
    );
  }
}

async function canonicalProjectPackagePath(
  packagePath: string,
): Promise<string> {
  return join(await realpath(dirname(packagePath)), basename(packagePath));
}

async function readProjectRootIdentity(
  packagePath: string,
): Promise<ProjectRootIdentity> {
  const metadata = await lstat(packagePath, { bigint: true });
  if (metadata.isSymbolicLink()) {
    throw projectSymlinkProblem();
  }
  if (!metadata.isDirectory()) {
    throw projectLayoutProblem();
  }
  return { dev: metadata.dev, ino: metadata.ino };
}

async function assertProjectRootIdentity(
  packagePath: string,
  expected: ProjectRootIdentity,
): Promise<void> {
  let metadata: Awaited<ReturnType<typeof lstat>>;
  try {
    metadata = await lstat(packagePath, { bigint: true });
  } catch (error) {
    if (isMissingPathError(error)) {
      throw projectRootChangedProblem();
    }
    throw error;
  }
  if (metadata.isSymbolicLink()) {
    throw projectSymlinkProblem();
  }
  if (
    !metadata.isDirectory() ||
    metadata.dev !== expected.dev ||
    metadata.ino !== expected.ino
  ) {
    throw projectRootChangedProblem();
  }
}

function assertExpectedProjectRootIdentity(
  packagePath: string,
  actual: ProjectRootIdentity,
  expected: ProjectRuntimeIdentity | undefined,
): void {
  if (
    expected !== undefined &&
    (packagePath !== expected.packagePath ||
      actual.dev.toString() !== expected.device ||
      actual.ino.toString() !== expected.inode)
  ) {
    throw projectRootChangedProblem();
  }
}

async function projectRootIdentityMatches(
  packagePath: string,
  expected: ProjectRootIdentity,
): Promise<boolean> {
  try {
    const metadata = await lstat(packagePath, { bigint: true });
    return (
      metadata.isDirectory() &&
      !metadata.isSymbolicLink() &&
      metadata.dev === expected.dev &&
      metadata.ino === expected.ino
    );
  } catch (error) {
    if (isMissingPathError(error)) {
      return false;
    }
    throw error;
  }
}

async function regularFileIdentityMatches(
  path: string,
  expected: ProjectRootIdentity,
): Promise<boolean> {
  try {
    const metadata = await lstat(path, { bigint: true });
    return (
      metadata.isFile() &&
      !metadata.isSymbolicLink() &&
      metadata.dev === expected.dev &&
      metadata.ino === expected.ino
    );
  } catch (error) {
    if (isMissingPathError(error)) {
      return false;
    }
    throw error;
  }
}

function projectRootChangedProblem(): ProductionProblem {
  return new ProductionProblem(
    "project.root_changed",
    "The Project folder changed after it was opened.",
  );
}

function isMissingPathError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function isExistingPathError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "EEXIST"
  );
}

async function removeStaleLock(lockPath: string): Promise<boolean> {
  let ownerText: string;
  try {
    ownerText = await readFile(lockPath, "utf8");
  } catch (error) {
    if (isMissingPathError(error)) {
      return true;
    }
    throw error;
  }

  const ownerPid = parseLockOwnerPid(ownerText);
  if (ownerPid === null || isProcessAlive(ownerPid)) {
    return false;
  }

  await unlinkIfPresent(lockPath);
  return true;
}

function parseLockOwnerPid(ownerText: string): number | null {
  const normalized = ownerText.trim();
  if (!/^[1-9]\d*$/u.test(normalized)) {
    return null;
  }
  const ownerPid = Number(normalized);
  return Number.isSafeInteger(ownerPid) ? ownerPid : null;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(
      error instanceof Error &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ESRCH"
    );
  }
}

async function unlinkIfPresent(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (!isMissingPathError(error)) {
      throw error;
    }
  }
}

function asProjectProblem(code: string, error: unknown): ProductionProblem {
  if (error instanceof ProductionProblem) {
    return error;
  }
  return new ProductionProblem(
    code,
    "The Project operation could not be completed.",
    {
      cause: error,
    },
  );
}

function isAnalysisConfigurationUnavailable(error: unknown): boolean {
  return (
    error instanceof ProductionProblem &&
    [
      "agent.profile_unavailable",
      "agent.profiles_invalid",
      "agent.profiles_unavailable",
      "agent.output_schema_unavailable",
    ].includes(error.code)
  );
}

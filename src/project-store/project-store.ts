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
import { basename, dirname, join } from "node:path";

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
import { assertValidScriptAnalysis } from "../shared/script-analysis-contract";
import { projectPackageSuffix } from "../shared/project-package";
import type {
  AgentRunDocument,
  AgentRunProblem,
} from "../shared/agent-run-contract";
import { AgentRunStore, type AgentRunTerminalOutcome } from "./agent-run-store";
import {
  DagStateStore,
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
}

interface SaveSourceNarrationInput {
  sourceId: string;
  narrationText: string;
  expectedProjectRevision: string;
  expectedSourceSha256: string;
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

export interface StoredSourceAnalysisArtifact {
  relativePath: string;
  sha256: string;
}

export interface ScriptAnalysisInputHashes extends Record<string, string> {
  source_sha256: string;
  agent_profile_sha256: string;
  output_schema_sha256: string;
  runtime_execution_fingerprint: string;
  contract_version: string;
}

export interface SourceAnalysisDagState {
  status: DagStateNode["status"];
  problem: AgentRunProblem | null;
}

export class ProjectStore {
  private readonly agentRunStore = new AgentRunStore();
  private readonly dagStateStore = new DagStateStore();
  private currentProject: OpenProject | null = null;
  private currentProjectRootIdentity: ProjectRootIdentity | null = null;
  private lockHandle: FileHandle | null = null;
  private lockIdentity: ProjectRootIdentity | null = null;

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
      await ensureDefaultAgentProfiles(temporaryPackagePath);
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
      await ensureDefaultAgentProfiles(canonicalPackagePath);
      await reconcileDagState(this.dagStateStore, canonicalPackagePath, value);
      await reconcileScriptAnalysisConfiguration(
        this.dagStateStore,
        canonicalPackagePath,
        value,
      );
      this.currentProject = {
        packagePath: canonicalPackagePath,
        manifest: value,
        revision: projectRevision(serializeProject(value)),
      };
      this.currentProjectRootIdentity = rootIdentity;
      const recoveredRuns = await this.agentRunStore.recoverInterrupted(
        canonicalPackagePath,
        value.id,
      );
      await reconcileInterruptedScriptAnalysisRuns(
        this.dagStateStore,
        canonicalPackagePath,
        value,
        recoveredRuns,
      );
      await this.reconcileRunningScriptAnalysisNodes();
      await reconcileDagState(
        this.dagStateStore,
        canonicalPackagePath,
        this.inspect().manifest,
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
      await this.replaceManifestWithDerivedState(manifest, async () =>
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
    const {
      narrationOverridePath: _previousNarrationOverridePath,
      narrationOverrideSha256: _previousNarrationOverrideSha256,
      ...sourceWithoutNarrationOverride
    } = sourceReference;
    const updatedSource = {
      ...sourceWithoutNarrationOverride,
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
      await this.replaceManifestWithDerivedState(manifest, async () =>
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
          ),
        ),
      ),
    );
    const dagState = await reconcileDagState(
      this.dagStateStore,
      openProject.packagePath,
      openProject.manifest,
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
      await atomicCreateOrVerifyFile(
        join(openProject.packagePath, analysisPath),
        serialized,
        maximumAnalysisBytes,
      );
      await this.loadSourceScript(sourceId, expectedSourceSha256);
    } catch (error) {
      throw asProjectProblem("source.analysis_save_failed", error);
    }
    return { relativePath: analysisPath, sha256: analysisSha256 };
  }

  async activateSourceAnalysis(
    sourceId: string,
    expectedSourceSha256: string,
    configurationKey: string,
    cacheKey: string,
    artifact: StoredSourceAnalysisArtifact,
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
      const serialized = await readBoundedRegularFileUtf8(
        join(openProject.packagePath, artifact.relativePath),
        maximumAnalysisBytes,
      );
      if (sha256(serialized) !== artifact.sha256) {
        throw new ProductionProblem(
          "source.analysis_invalid",
          "The staged Source Script analysis no longer matches its checksum.",
        );
      }
      await this.loadSourceScript(sourceId, expectedSourceSha256);
      const updatedAt = new Date().toISOString();
      const updatedSource = {
        ...sourceReference,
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
      };
      assertProjectDocument(manifest);
      await this.replaceManifest(manifest);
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
      const serialized = await readBoundedRegularFileUtf8(
        join(openProject.packagePath, artifact.relativePath),
        maximumAnalysisBytes,
      );
      await this.inspectVerifiedProject();
      if (sha256(serialized) !== artifact.sha256) {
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
      const serialized = await readBoundedRegularFileUtf8(
        join(openProject.packagePath, sourceReference.analysisPath),
        maximumAnalysisBytes,
      );
      if (
        sha256(serialized) !==
        analysisContentSha256(sourceReference.analysisPath)
      ) {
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

  async saveSourceNarration(input: SaveSourceNarrationInput): Promise<void> {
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
    const overridePath =
      `sources/narration/${sourceReference.id}.${sourceReference.sha256}.` +
      `${overrideSha256}.txt`;
    const updatedAt = new Date().toISOString();
    const updatedSource = {
      ...sourceReference,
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
      await atomicCreateOrVerifyFile(
        join(openProject.packagePath, overridePath),
        narrationBytes,
        maximumNarrationOverrideBytes,
      );
      if (
        sourceReference.narrationOverridePath === overridePath &&
        sourceReference.narrationOverrideSha256 === overrideSha256
      ) {
        return;
      }
      await this.replaceManifestWithDerivedState(manifest, async () =>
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
      const narrationBytes = await readBoundedRegularFileBytes(
        join(openProject.packagePath, sourceReference.narrationOverridePath),
        maximumNarrationOverrideBytes,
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

  private async reconcileRunningScriptAnalysisNodes(): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const [state, runs] = await Promise.all([
      this.dagStateStore.inspect(
        openProject.packagePath,
        openProject.manifest.id,
      ),
      this.agentRunStore.inspectAll(
        openProject.packagePath,
        openProject.manifest.id,
      ),
    ]);
    for (const node of state.nodes) {
      if (
        node.type !== "script.analyze" ||
        node.status !== "running" ||
        node.scope.sourceId === undefined
      ) {
        continue;
      }
      const sourceId = node.scope.sourceId;
      const matchingRuns = runs
        .filter((run) => {
          const inputHashes = scriptAnalysisInputHashesFromRun(run);
          return (
            run.role === "script_editor" &&
            run.sourceId === sourceId &&
            inputHashes !== null &&
            sameScriptAnalysisInputHashes(inputHashes, node.inputHashes)
          );
        })
        .sort(compareAgentRunRecency);
      const terminalRun = matchingRuns[0];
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

  private async replaceManifest(manifest: ProjectManifest): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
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
  }

  private async replaceManifestWithDerivedState(
    manifest: ProjectManifest,
    updateDerivedState: () => Promise<unknown>,
  ): Promise<void> {
    const previousManifest = (await this.inspectVerifiedProject()).manifest;
    await this.replaceManifest(manifest);
    try {
      await updateDerivedState();
    } catch (error) {
      try {
        await this.replaceManifest(previousManifest);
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
      model: "speech-02-hd",
      defaultGender: "male",
      voiceId: "fantasy-male-default",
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
): Promise<DagStateDocument> {
  let state = await store.create(packagePath, manifest.id);
  for (const source of manifest.sources) {
    const analysis = state.nodes.find(
      (node) =>
        node.type === "script.analyze" && node.scope.sourceId === source.id,
    );
    if (analysis === undefined) {
      state = await store.registerSource(
        packagePath,
        manifest.id,
        source.id,
        source.sha256,
      );
    } else if (analysis.inputHashes.source_sha256 !== source.sha256) {
      state = await store.invalidateSource(
        packagePath,
        manifest.id,
        source.id,
        source.sha256,
      );
    }
  }
  for (const source of manifest.sources) {
    if (
      source.analysisPath === undefined ||
      source.narrationOverrideSha256 === undefined
    ) {
      continue;
    }
    const analysis = state.nodes.find(
      (node) =>
        node.type === "script.analyze" && node.scope.sourceId === source.id,
    );
    const narration = state.nodes.find(
      (node) =>
        node.type === "narration.synthesize" &&
        node.scope.sourceId === source.id,
    );
    const desiredInputHashes = {
      source_sha256: source.sha256,
      analysis_sha256: analysisContentSha256(source.analysisPath),
      narration_text_sha256: source.narrationOverrideSha256,
    };
    if (
      analysis?.status !== "succeeded" ||
      analysis.outputs.length !== 1 ||
      analysis.outputs[0]?.sha256 !== desiredInputHashes.analysis_sha256 ||
      narration === undefined ||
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
  }
  return state;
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
    Object.keys(actual).length === 3 &&
    actual.source_sha256 === expected.source_sha256 &&
    actual.analysis_sha256 === expected.analysis_sha256 &&
    actual.narration_text_sha256 === expected.narration_text_sha256
  );
}

async function reconcileInterruptedScriptAnalysisRuns(
  store: DagStateStore,
  packagePath: string,
  manifest: ProjectManifest,
  recoveredRuns: readonly AgentRunDocument[],
): Promise<void> {
  for (const run of recoveredRuns) {
    if (run.role !== "script_editor" || run.sourceId === undefined) {
      continue;
    }
    const source = manifest.sources.find(({ id }) => id === run.sourceId);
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
    state.nodes
      .filter(
        (node) =>
          node.type === "narration.synthesize" &&
          node.scope.sourceId !== undefined &&
          sourceIds.has(node.scope.sourceId),
      )
      .map(dagNodeStageState),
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

async function ensureDefaultAgentProfiles(packagePath: string): Promise<void> {
  const agentsPath = join(packagePath, "agents");
  const schemasPath = join(agentsPath, "schemas");
  const skillsPath = join(agentsPath, "skills");
  const profilesPath = join(packagePath, "agents/profiles.json");
  await ensureRealDirectory(agentsPath);
  await ensureRealDirectory(schemasPath);
  await ensureRealDirectory(skillsPath);

  const profilesExist = await realFileExists(profilesPath);
  await discoverProjectSkills(packagePath);
  const schemaMigrations =
    await planKnownBundledAgentSchemaMigrations(packagePath);
  if (profilesExist) {
    await readAgentProfilesDocument(packagePath);
    await applyKnownBundledAgentSchemaMigrations(schemaMigrations);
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
  await applyKnownBundledAgentSchemaMigrations(schemaMigrations);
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
  migrations: BundledAgentSchemaMigration[],
): Promise<void> {
  const attempted: BundledAgentSchemaMigration[] = [];
  const createdBackups: BundledAgentSchemaMigration[] = [];
  try {
    for (const migration of migrations) {
      await assertSchemaMigrationSourceUnchanged(migration);
      if (await createSchemaMigrationBackup(migration)) {
        createdBackups.push(migration);
      }
      attempted.push(migration);
      await atomicWriteFile(
        migration.absolutePath,
        migration.upgrade,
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
        await atomicWriteFile(migration.absolutePath, migration.originalBytes);
      } catch (rollbackError) {
        sourceRollbackErrors.push(rollbackError);
      }
    }
    const backupCleanupErrors: unknown[] = [];
    if (sourceRollbackErrors.length === 0) {
      for (const migration of createdBackups.reverse()) {
        try {
          await unlinkIfPresent(migration.backupPath);
          await syncDirectory(dirname(migration.backupPath));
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
    throw new Error("The Agent output Schema changed during migration.");
  }
}

async function createSchemaMigrationBackup(
  migration: BundledAgentSchemaMigration,
): Promise<boolean> {
  if (await assertCompatibleSchemaMigrationBackup(migration)) {
    return false;
  }
  try {
    await link(migration.absolutePath, migration.backupPath);
  } catch (error) {
    if (isExistingPathError(error)) {
      await assertCompatibleSchemaMigrationBackup(migration);
      return false;
    }
    if (!isHardLinkUnavailableError(error)) {
      throw error;
    }
    try {
      await copyFile(
        migration.absolutePath,
        migration.backupPath,
        fileSystemConstants.COPYFILE_EXCL,
      );
    } catch (copyError) {
      if (isExistingPathError(copyError)) {
        await assertCompatibleSchemaMigrationBackup(migration);
        return false;
      }
      throw copyError;
    }
  }
  try {
    await assertCompatibleSchemaMigrationBackup(migration);
    await syncFile(migration.backupPath);
    await syncDirectory(dirname(migration.backupPath));
    return true;
  } catch (error) {
    await unlinkIfPresent(migration.backupPath);
    throw error;
  }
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
const maximumNarrationOverrideBytes = 4 * 1024 * 1024;
const maximumNarrationOverrideCharacters = 2_000_000;
const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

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
    const serialized = await readBoundedRegularFileUtf8(
      join(packagePath, source.analysisPath),
      maximumAnalysisBytes,
    );
    if (sha256(serialized) !== analysisContentSha256(source.analysisPath)) {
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
): Promise<void> {
  const directory = dirname(path);
  const temporaryPath = join(
    directory,
    `.${basename(path)}.tmp-${randomUUID()}`,
  );
  const expectedBytes =
    typeof contents === "string" ? Buffer.from(contents, "utf8") : contents;
  let handle: FileHandle | null = null;

  try {
    handle = await open(temporaryPath, "wx");
    await handle.writeFile(expectedBytes);
    await handle.sync();
    await handle.close();
    handle = null;
    try {
      await link(temporaryPath, path);
      await syncDirectory(directory);
      return;
    } catch (error) {
      if (!isExistingPathError(error)) {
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
  } finally {
    await handle?.close();
    await rm(temporaryPath, { force: true });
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

const hardLinkUnavailableErrorCodes = new Set([
  "EACCES",
  "EMLINK",
  "ENOSYS",
  "ENOTSUP",
  "EOPNOTSUPP",
  "EPERM",
  "EXDEV",
]);

function isHardLinkUnavailableError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    hardLinkUnavailableErrorCodes.has(
      (error as NodeJS.ErrnoException).code ?? "",
    )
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

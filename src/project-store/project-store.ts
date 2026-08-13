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
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
} from "node:path";

import { ProductionProblem } from "../engine/production-engine";
import type { ProjectRuntimeIdentity } from "../engine/production-engine";
import { renderPunctuationFreeSrt } from "../episodes/srt";
import {
  BoundedRegularFileProblem,
  readBoundedRegularFileBytes,
  readBoundedRegularFileUtf8,
} from "../node/bounded-regular-file";
import {
  CopyBoundedRegularFileProblem,
  copyBoundedRegularFile,
} from "../node/copy-bounded-regular-file";
import type {
  RenderIntermediate,
  RenderOutput,
  RenderOutputVerifier,
  RenderRequest,
} from "../render/render-adapter";
import { inspectCandidateImage } from "../images/candidate-image-file";
import {
  assertStableDirectoryChain,
  captureStableDirectoryChain,
  StableDirectoryChainProblem,
  type StableDirectoryIdentity,
} from "../node/stable-directory-chain";
import {
  characterDesignerPromptTemplate,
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
import { maximumWritableProjectSources } from "../shared/project-limits";
import { DEFAULT_NARRATION_MODEL } from "../shared/narration-policy";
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
  assertNarrationVoiceAssetsDocument,
  serializeNarrationVoiceAssetsDocument,
  type NarrationVoiceAssetsDocument,
  type NarrationVoiceGenderAssignment,
  type NarrationVoicePreviewAsset,
} from "../shared/narration-voice-assets-contract";
import {
  assertNarrationGenerationCheckpoint,
  type NarrationDraftReference,
  type NarrationDraftReviewProjection,
  type NarrationGenerationCheckpoint,
} from "../shared/narration-production-contract";
import type { NarrationDownloadedArtifact } from "../narration/narration-adapter";
import type { NarrationRetimeArtifact } from "../narration/narration-retime-adapter";
import { createNarrationAlignedBgmMixClip } from "../bgm/narration-aligned-loop";
import { assertValidScriptAnalysis } from "../shared/script-analysis-contract";
import type { ScriptAnalysisDocument } from "../shared/script-analysis-contract";
import type {
  CompiledEpisode,
  EpisodeSourceAnalysisArtifact,
  SourceNarrationMasterArtifact,
  VerifiedNarrationAlignmentArtifact,
} from "../shared/episode-timeline-contract";
import {
  assertVerifiedNarrationAlignmentArtifact,
  assertVerifiedNarrationAlignmentAuthority,
} from "../shared/episode-timeline-contract";
import {
  normalizeEpisodeSubtitleDisplayText,
  type ProjectEpisodeIndexSnapshot,
  type SaveEpisodeSubtitleInput,
} from "../shared/episode-timeline-api";
import {
  assertBgmBeatMapDocument,
  assertBgmRoughMixArtifact,
  assertBgmTrackAnalysis,
  DEFAULT_BGM_SNAP_TOLERANCE_FRAMES,
  isNarrationLedBeatMap,
  NARRATION_LED_BEAT_MAP_ANALYSIS_VERSION,
  type BgmBeatMapDocument,
  type BgmMediaType,
  type BgmRoughMixOutput,
  type BgmTrackAnalysis,
  type BgmTrackDocument,
} from "../shared/bgm-contract";
import {
  applyCharacterDesignCatalogChange,
  assertValidCharacterDesignCatalog,
  assertValidCharacterDesignerOutput,
  CHARACTER_DESIGNER_OUTPUT_SCHEMA_ID,
  CharacterDesignContractProblem,
  characterDesignCatalogStatus,
  characterIdentityInvalidationImpact,
  type CharacterDesignCatalogDocument,
  type CharacterDesignCatalogChange,
  type CharacterDesignCatalogMutationResult,
  type CharacterDesignerOutputDocument,
  type CharacterIdentityPromptDependency,
  type LocalReference,
} from "../shared/character-design-contract";
import {
  assertValidCharacterReferenceGeneration,
  type CharacterReferenceGenerationDocument,
} from "../shared/character-reference-generation-contract";
import {
  assertValidPromptManifest,
  assertValidPromptWriterOutput,
  assertValidStoryboardDirectorOutput,
  assertValidStoryboardDocument,
  PROMPT_MANIFEST_SCHEMA_ID,
  PROMPT_COMPILATION_CONTRACT_VERSION,
  STORYBOARD_CONTRACT_VERSION,
  STORYBOARD_LEGACY_CONTRACT_VERSIONS,
  storyboardSourceRatiosForPrimaryAspectRatio,
  StoryboardContractProblem,
  type PromptManifestDocument,
  type PromptManifestItem,
  type PromptWriterOutputDocument,
  type StoryboardDocument,
  type StoryboardDirectorOutputDocument,
  type StoryboardImageModel,
  type StoryboardValidationExpectations,
  type StoryboardSourceRatio,
} from "../shared/storyboard-contract";
import {
  CANDIDATE_IMAGE_CONTRACT_LIMITS,
  assertValidCandidateManifestDocument,
  candidateImageExtension,
  candidateGenerationInputHashes,
  type CandidateGenerationInputHashes,
  type CandidateImage,
  type CandidateImageMediaType,
  type CandidateImageOrdinal,
  type CandidateManifestDocument,
} from "../shared/candidate-image-contract";
import {
  assertValidSelectionManifestDocument,
  reconcileSelectionManifest,
  type SelectionManifestDocument,
} from "../shared/candidate-selection-contract";
import {
  FINAL_TIMELINE_SCHEMA_ID,
  RENDER_CONTRACT_LIMITS,
  assertValidFinalTimelineDocument,
  assertValidRenderManifestDocument,
  buildFinalTimelineDocument,
  buildRenderManifestDocument,
  finalTimelineInputSha256,
  isNarrationMasterAudioBinding,
  renderShotInputSha256,
  type FinalTimelineAudioBinding,
  type FinalTimelineDocument,
  type RenderManifestDocument,
  type RenderOutputMetadata,
} from "../shared/render-contract";
import {
  DELIVERY_CONTRACT_SHA256,
  DELIVERY_MANIFEST_FILENAME,
  DeliveryContractProblem,
  assertValidDeliveryManifestDocument,
  deliveryBundleId,
  type DeliveryManifestDocument,
  type DeliveryManifestFile,
  type DeliveryManifestFileRole,
  type DeliveryManifestWarning,
} from "../shared/delivery-contract";
import type {
  EpisodeDeliverySnapshot,
  ExportEpisodeDeliveryInput,
} from "../shared/delivery-api";
import {
  DeliverySecretScanProblem,
  type DeliverySecretScanner,
  type DeliverySecretScanFileDescriptor,
} from "../shared/delivery-secret-scan";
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
  BGM_ROUGH_MIX_NODE_VERSION,
  DagStateStore,
  isScriptAnalysisLocalResumePending,
  maximumDagStateBytes,
  type DagCharacterDesignInputHashes,
  type DagCharacterDesignOutputRepair,
  type DagBgmAnalysisCheckpoint,
  type DagBgmAnalysisInputHashes,
  type DagBgmRoughMixCheckpoint,
  type DagBgmRoughMixInputHashes,
  type DagPromptCompilationCheckpoint,
  type DagPromptCompilationInputHashes,
  type DagStoryboardCheckpoint,
  type DagStoryboardInputHashes,
  type DagEpisodeTimelineCompilationCheckpoint,
  type DagNarrationAlignmentInputHashes,
  type DagNarrationGenerationInputHashes,
  type DagEpisodeTimelineAuthority,
  type DagEpisodeBgmAuthority,
  type DagEpisodeStoryboardAuthority,
  type DagArtifactOutput,
  type DagImageGenerationCheckpoint,
  type DagImageGenerationInputHashes,
  type DagImageGenerationReconciliationShot,
  type DagRetiredImageGenerationCheckpoint,
  type DagImageSelectionReconciliationShot,
  type DagFinalTimelineInputHashes,
  type DagVideoRenderCheckpoint,
  type DagVideoRenderInputHashes,
  type DagDeliveryInputHashes,
  type DagPendingInteraction,
  type DagStateDocument,
  type DagStateNode,
  type DagStateProblem,
} from "./dag-state-store";
import {
  DeliveryBundleStore,
  DeliveryBundleStoreProblem,
  inspectDeliverySourceFile,
  type DeliveryBundleEntry,
} from "./delivery-bundle-store";
import {
  assertProjectDocument,
  projectRevision,
  serializeProject,
} from "./project-document";
import {
  assertCommittedProjectMigrationEvidence,
  currentProjectSchemaVersion,
  migrateProjectV1File,
  readClassifiedProjectDocument,
  sameClassifiedProjectBytes,
  type ClassifiedProjectDocument,
  type FutureProjectHeader,
  type ProjectFormatMigrationPhase,
} from "./project-format";
import type { ProjectManifest } from "./project-manifest";
import {
  promptDagAuthorityIsCurrent,
  replaceEpisodeBeatMapAuthority,
  storyboardDagAuthorityIsCurrent,
  withoutEpisodeStoryboardAuthority,
} from "./storyboard-authority";
import {
  EpisodeTimelineStore,
  type EpisodeManifestReference,
  type StoredEpisodeAuthority,
  type StoredEpisodeBundle,
} from "./episode-timeline-store";
import {
  hashProjectSkillPackage,
  isValidAgentSkillName,
} from "./project-skill-package";
import {
  CandidateImageArtifactVerifier,
  type CandidateImageStorageWorkObservation,
} from "./candidate-image-artifact-verifier";
import {
  DEFAULT_IMAGE_STYLE_PREFIX,
  effectiveImageStylePrefix,
  isImageStylePrefix,
} from "../shared/image-generation-style";

export type { CandidateImageStorageWorkObservation } from "./candidate-image-artifact-verifier";

const projectImageGenerationConfigurationPath = "config/image-generation.json";
const maximumProjectImageGenerationConfigurationBytes = 1_024;

export interface OpenProject {
  packagePath: string;
  manifest: ProjectManifest;
  revision: string;
  imageStylePrefix: string;
}

export type ProjectAccess =
  | {
      mode: "read_write";
      schemaVersion: typeof currentProjectSchemaVersion;
    }
  | {
      mode: "read_only_compatibility";
      schemaVersion: number;
      supportedSchemaVersion: typeof currentProjectSchemaVersion;
      reason: "newer_project_version";
    };

export type ProjectSession =
  | (OpenProject & {
      access: Extract<ProjectAccess, { mode: "read_write" }>;
    })
  | {
      packagePath: string;
      revision: string;
      header: FutureProjectHeader;
      access: Extract<ProjectAccess, { mode: "read_only_compatibility" }>;
    };

interface ProjectRootIdentity {
  dev: bigint;
  ino: bigint;
}

interface CreateProjectInput {
  packagePath: string;
  title: string;
  primaryAspectRatio: PrimaryAspectRatio;
  stylePrefix?: string;
}

interface ImportSourceScriptInput {
  sourcePath: string;
  expectedProjectRevision: string;
}

interface ImportSourceScriptsInput {
  sourcePaths: readonly string[];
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

export interface StoredSourceAnalysisRevalidationProjection {
  sourceId: string;
  dagStatus: DagStateNode["status"];
  localResumeRequired: boolean;
  analysisCacheKey: string | null;
}

export interface StoredProjectSourcesProjection {
  revision: string;
  sources: StoredSourceProjection[];
  stageStates: ProductionStageStates;
  analysisRevalidation: StoredSourceAnalysisRevalidationProjection[];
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
export type StoryboardDirectorExecutionProfile = ScriptEditorExecutionProfile;
export type PromptWriterExecutionProfile = ScriptEditorExecutionProfile;

export interface StoredSourceAnalysisArtifact {
  relativePath: string;
  sha256: string;
}

export interface StoredCharacterDesignArtifact {
  relativePath: string;
  sha256: string;
}

export interface PersistCharacterDesignCatalogOptions {
  /**
   * A Local Reference changes visual guidance but never rewrites authored
   * Storyboard text. Downstream image work is handled by the explicit
   * Character Identity invalidation adapter instead.
   */
  preserveEpisodeStoryboardAuthority?: boolean;
}

export interface StoredCharacterDesignerOutputArtifact {
  relativePath: string;
  sha256: string;
}

export interface StoredStoryboardArtifact<TDocument> {
  document: TDocument;
  relativePath: string;
  sha256: string;
}

export interface EpisodeStoryboardDagState {
  storyboard: DagStateNode | null;
  review: DagStateNode | null;
  promptCompilation: DagStateNode | null;
}

export interface PreparedEpisodeStoryboardGeneration {
  projectId: string;
  packagePath: string;
  projectRevision: string;
  source: StoredSourceProjection;
  sourceText: string;
  episode: StoredEpisodeBundle["episode"];
  timeline: StoredEpisodeBundle["timeline"];
  timelineSha256: string;
  beatMap: BgmBeatMapDocument;
  beatMapSha256: string;
  characterCatalog: CharacterDesignCatalogDocument;
  characterDesignsSha256: string;
  roughMixSha256: string;
  primaryAspectRatio: PrimaryAspectRatio;
  allowedSourceRatios: StoryboardSourceRatio[];
  imageGeneration: ProjectManifest["imageGeneration"] & {
    stylePrefix: string;
  };
  imageGenerationConfigurationSha256: string;
  storyboard: StoredStoryboardArtifact<StoryboardDocument> | null;
  promptManifest: StoredStoryboardArtifact<PromptManifestDocument> | null;
  dag: EpisodeStoryboardDagState;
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
  expectedStaged?: {
    byteLength: number;
    sha256: string;
    mediaType: LocalReference["mediaType"];
  };
  expectedProjectRevision: string;
  expectedCatalogRevision: number;
}

export interface ReadCharacterReferenceGenerationInput {
  sourceId: string;
  characterDesignId: string;
  generationInputSha256: string;
}

export interface ReadCharacterReferenceGenerationHistoryInput {
  sourceId: string;
  characterDesignId: string;
}

export interface ScriptAnalysisInputHashes extends Record<string, string> {
  source_sha256: string;
  agent_profile_sha256: string;
  output_schema_sha256: string;
  runtime_execution_fingerprint: string;
  contract_version: string;
}

export interface InspectScriptAnalysisContinuationInput {
  sourceId: string;
  profileId: string;
  cacheFingerprint: string;
  runtimeExecutionFingerprint: string;
}

export type ScriptAnalysisContinuation =
  | { kind: "none" }
  | {
      kind: "retry";
      runId: string;
      attempt: number;
      finishedAt: string;
    }
  | {
      kind: "resume";
      runId: string;
      inputHashes: ScriptAnalysisInputHashes;
      artifact: StoredSourceAnalysisArtifact;
      configurationKey: string;
    };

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

export interface PreparedEpisodeTimelineInput {
  projectId: string;
  projectRevision: string;
  primaryAspectRatio: PrimaryAspectRatio;
  minimumStoryCompleteness: number;
  sourceLabel: string;
  sourceSha256: string;
  spokenText: string;
  analysis: EpisodeSourceAnalysisArtifact;
  narrationMaster: SourceNarrationMasterArtifact;
}

export interface PersistEpisodeTimelineCompilationInput {
  sourceId: string;
  expectedProjectRevision: string;
  expectedSourceSha256: string;
  expectedAnalysisSha256: string;
  expectedNarrationMasterSha256: string;
  alignment: VerifiedNarrationAlignmentArtifact;
  compiledEpisodes: readonly CompiledEpisode[];
}

export interface BeginEpisodeTimelineCompilationInput {
  sourceId: string;
  expectedProjectRevision: string;
  expectedSourceSha256: string;
  expectedAnalysisSha256: string;
  expectedSpokenTextSha256: string;
  expectedNarrationMasterSha256: string;
}

export interface EpisodeTimelineCompilationDagState {
  status: "running" | "failed" | null;
  problem: { code: string; retryable: boolean } | null;
}

interface EpisodeBgmArtifactStorageAuthority {
  readonly projectRootPath: string;
  readonly directoryChain: readonly StableDirectoryIdentity[];
}

export interface StagedEpisodeBgmTrack {
  projectRevision: string;
  timelineRevision: number;
  timelineSha256: string;
  narrationMasterSha256: string;
  episodeId: string;
  episodeDurationFrames: number;
  artifactId: string;
  originalFilename: string;
  relativePath: string;
  absolutePath: string;
  storageAuthority: EpisodeBgmArtifactStorageAuthority;
  sha256: string;
  mediaType: BgmMediaType;
}

export interface PreparedEpisodeBgmRoughMix {
  projectRevision: string;
  timelineRevision: number;
  episodeId: string;
  episodeDurationFrames: number;
  narration: {
    path: string;
    sha256: string;
    sourceStartFrame: number;
    sourceEndFrame: number;
    storageAuthority: EpisodeBgmArtifactStorageAuthority;
  };
  speechRanges: Array<{ startFrame: number; endFrame: number }>;
  beatMap: BgmBeatMapDocument;
  tracks: Array<{
    artifactId: string;
    inputPath: string;
    expectedByteLength: number;
    expectedSha256: string;
    expectedMediaType: BgmMediaType;
    expectedDurationFrames: number;
    expectedSampleRateHz: number;
    expectedChannels: number;
    storageAuthority: EpisodeBgmArtifactStorageAuthority;
  }>;
}

export interface StoredEpisodeBgmState {
  projectRevision: string;
  timelineRevision: number;
  episodeId: string;
  beatMap: BgmBeatMapDocument | null;
  roughMix: NonNullable<
    NonNullable<ProjectManifest["episodes"][number]["bgm"]>["roughMix"]
  > | null;
  problem: null | { code: string; retryable: boolean };
}

export interface StoredEpisodeBgmAudioReference {
  mediaType: BgmMediaType;
  relativePath: string;
  sha256: string;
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

export interface NarrationDraftRetimeSource {
  audioBytes: Uint8Array;
  mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
  format: "mp3" | "wav" | "flac";
  sampleRateHz: number;
  channels: 1 | 2;
  bitrateBitsPerSecond: number;
  sourceGenerationId: string;
  sourceDraft: NarrationDraftReference;
}

export interface SavePronunciationLexiconInput {
  expectedProjectRevision: string;
  entries: readonly NarrationPronunciationEntry[];
}

export interface SourceStorageAccess {
  access: "read" | "write";
  relativePath: string;
}

export type ProjectStorageArtifactPurpose =
  | "character_catalog"
  | "character_designer_output"
  | "storyboard_director_output"
  | "prompt_writer_output"
  | "storyboard"
  | "prompt_manifest"
  | "candidate_image"
  | "candidate_manifest"
  | "selection_manifest"
  | "final_timeline"
  | "render_manifest"
  | "render_intermediate"
  | "render_output"
  | "delivery_subtitle"
  | "delivery_checklist";

export interface StagedCandidateImageDescriptor {
  stagingToken: string;
  stagingPath: string;
  byteLength: number;
  sha256: string;
  mediaType: CandidateImageMediaType;
  width: number;
  height: number;
}

export interface PersistStagedCandidateImageArtifactInput {
  packagePath: string;
  episodeId: string;
  shotId: string;
  ordinal: CandidateImageOrdinal;
  downloadedAt: string;
  staged: Readonly<StagedCandidateImageDescriptor>;
  fileSystemBoundary?: Readonly<ProjectStoreFileSystemBoundary>;
}

export interface PersistStagedCandidateImageInput extends Omit<
  PersistStagedCandidateImageArtifactInput,
  "packagePath" | "fileSystemBoundary"
> {
  expectedProjectRevision: string;
}

export interface CandidateReferenceArtifact extends LocalReference {
  artifactId: string;
  bytes: number;
}

export interface StoredCandidateManifestArtifact {
  document: CandidateManifestDocument;
  relativePath: string;
  sha256: string;
}

export interface StoredSelectionManifestArtifact {
  document: SelectionManifestDocument;
  relativePath: string;
  sha256: string;
}

export interface EpisodeCandidateImageMediaReference {
  episodeId: string;
  shotId: string;
  candidateId: string;
  projectRevision: string;
  candidateManifestRevision: number;
  relativePath: string;
  sha256: string;
  mediaType: CandidateImageMediaType;
  bytes: number;
}

type CandidateImageArtifactVerification =
  { kind: "all" } | { kind: "metadata_only" };

export interface PreparedEpisodeCandidateSelection {
  projectId: string;
  sourceId: string;
  episodeId: string;
  projectRevision: string;
  candidateManifest: StoredCandidateManifestArtifact;
  selectionManifest: StoredSelectionManifestArtifact | null;
}

export interface StoredFinalTimelineArtifact {
  document: FinalTimelineDocument;
  relativePath: string;
  sha256: string;
}

export interface EpisodeRenderWarning {
  code: "render.manual_padding";
  manualPaddingFrames: number;
  blocking: false;
}

export interface PreparedEpisodeFinalTimeline {
  projectId: string;
  sourceId: string;
  episodeId: string;
  projectRevision: string;
  timelineRevision: number;
  candidateManifestRevision: number;
  selectionManifestRevision: number;
  finalTimeline: StoredFinalTimelineArtifact;
  warning: EpisodeRenderWarning | null;
}

export interface StagedEpisodeVideoRender {
  projectId: string;
  sourceId: string;
  episodeId: string;
  projectRevision: string;
  timelineRevision: number;
  target: "preview" | "final";
  finalTimeline: StoredFinalTimelineArtifact;
  adapterFingerprintSha256: string;
  renderConfigurationSha256: string;
  renderManifestRevision: number;
  retainedRenderOutputs: RenderOutputMetadata[];
  inputHashes: DagVideoRenderInputHashes;
  checkpoint: DagVideoRenderCheckpoint;
  request: RenderRequest;
  warning: EpisodeRenderWarning | null;
}

export interface StoredEpisodeRenderOutput {
  kind: "preview" | "final";
  relativePath: string;
  sha256: string;
  bytes: number;
  frameCount: number;
  width: 1_440 | 2_560;
  height: 1_440 | 2_560;
  fps: 30;
}

export interface StoredEpisodeRenderState {
  projectRevision: string;
  timelineRevision: number;
  episodeId: string;
  status:
    "not_started" | "ready" | "running" | "failed" | "cancelled" | "complete";
  activeTarget: "preview" | "final" | null;
  retryTarget: "preview" | "final" | null;
  completedShotCount: number;
  finalTimeline: StoredFinalTimelineArtifact | null;
  preview: StoredEpisodeRenderOutput | null;
  final: StoredEpisodeRenderOutput | null;
  problem: null | { code: string; retryable: boolean };
  warning: EpisodeRenderWarning | null;
}

interface PreparedEpisodeDeliveryAuthority {
  openProject: OpenProject;
  episode: ProjectManifest["episodes"][number];
  dag: DagStateDocument;
  finalTimeline: StoredFinalTimelineArtifact;
  renderManifest: StoredStoryboardArtifact<RenderManifestDocument>;
  finalOutput: StoredEpisodeRenderOutput;
  bundleId: string;
  bundleName: string;
  bundleRelativePath: string;
}

export interface PreparedEpisodeCandidateGeneration {
  projectId: string;
  sourceId: string;
  episodeId: string;
  projectRevision: string;
  projectIdentity: {
    projectId: string;
    device: string;
    inode: string;
  };
  promptManifest: StoredStoryboardArtifact<PromptManifestDocument>;
  imageGenerationConfigurationSha256: string;
  shotGenerationInputs: Array<{
    shotId: string;
    inputHashes: CandidateGenerationInputHashes;
  }>;
  referenceArtifactsById: Record<string, CandidateReferenceArtifact>;
  continuityReferenceArtifactsByShotId: Record<
    string,
    CandidateReferenceArtifact
  >;
  candidateManifest: StoredCandidateManifestArtifact | null;
}

export interface EpisodeImageGenerationDagState {
  shots: Array<{
    shotId: string;
    node: DagStateNode;
    pendingInteraction: DagPendingInteraction | null;
  }>;
}

export interface BgmAudioStorageWorkObservation {
  purpose:
    | "import_source"
    | "staged_track"
    | "narration_master"
    | "rough_mix_output"
    | "published_audio";
  mode: "whole_file_buffer" | "stream_chunk";
  byteLength: number;
}

export interface ProjectStoreFileSystemBoundary {
  beforeProjectFormatMigration?(
    phase: ProjectFormatMigrationPhase,
  ): void | Promise<void>;
  injectProjectFormatMigrationFailureAfterAtomicReplace?():
    boolean | Promise<boolean>;
  injectProjectFormatMigrationRollbackFailure?(): boolean | Promise<boolean>;
  beforeSourceStorageAccess?(
    access: Readonly<SourceStorageAccess>,
  ): void | Promise<void>;
  onReopenOperation?(
    operation: "runs.scan" | "run.indexed" | "run.lookup",
    count: number,
  ): void;
  onProjectSourcesProjectionWork?(
    operation:
      "dag.node_indexed" | "dag.source_node_lookup" | "dag.episode_node_lookup",
    count: number,
  ): void;
  beforeEpisodeStorageAccess?(access: {
    operation: "read" | "write";
    relativePath: string;
  }): void | Promise<void>;
  afterEpisodeStorageAccess?(access: {
    operation: "read" | "write";
    relativePath: string;
  }): void | Promise<void>;
  beforeBgmAudioPublishLink?(access: {
    relativePath: string;
  }): void | Promise<void>;
  afterBgmAudioPublishLink?(access: {
    relativePath: string;
  }): void | Promise<void>;
  beforeBgmAudioStageClaim?(access: {
    reused: boolean;
    stagePath: string;
  }): void | Promise<void>;
  beforeBgmAudioStageUnlink?(access: {
    stagePath: string;
    reason: "invalid" | "orphan" | "redundant" | "rollback";
  }): void | Promise<void>;
  onBgmAudioStorageWork?(
    observation: Readonly<BgmAudioStorageWorkObservation>,
  ): void;
  onCandidateImageStorageWork?(
    observation: Readonly<CandidateImageStorageWorkObservation>,
  ): void;
  beforeRenderIntermediateStageCopy?(access: {
    shotId: string;
    relativePath: string;
  }): void | Promise<void>;
  afterRenderIntermediatePublishLink?(access: {
    shotId: string;
    relativePath: string;
  }): void | Promise<void>;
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
      | "read"
      | "rename"
      | "verify";
    purpose:
      | "agent_migration"
      | "agent_migration_backup"
      | ProjectStorageArtifactPurpose;
    phase?: "backup" | "create" | "rollback" | "upgrade";
    relativePath: string;
  }): void | Promise<void>;
}

export class ProjectStore {
  private readonly agentRunStore: AgentRunStore;
  private readonly dagStateStore: DagStateStore;
  private readonly episodeTimelineStore: EpisodeTimelineStore;
  private readonly deliveryBundleStore = new DeliveryBundleStore();
  private readonly candidateImageArtifactVerifier: CandidateImageArtifactVerifier;
  private readonly candidateSelectionAuthorityInspectionCache = new Map<
    string,
    Promise<PreparedEpisodeCandidateSelection>
  >();
  private manifestWriteQueue: Promise<void> = Promise.resolve();
  private manifestPublicationInProgress = false;
  private projectRecoveryRequired = false;
  private characterReferenceImportQueue: Promise<void> = Promise.resolve();
  private characterReferenceGenerationQueue: Promise<void> = Promise.resolve();
  private narrationVoiceAssetsWriteQueue: Promise<void> = Promise.resolve();
  private currentProject: OpenProject | null = null;
  private currentCompatibilityProject: Extract<
    ProjectSession,
    { access: { mode: "read_only_compatibility" } }
  > | null = null;
  private currentProjectRootIdentity: ProjectRootIdentity | null = null;
  private lockHandle: FileHandle | null = null;
  private lockIdentity: ProjectRootIdentity | null = null;

  constructor(
    private readonly fileSystemBoundary: Readonly<ProjectStoreFileSystemBoundary> = {},
    dagStateStore: DagStateStore = new DagStateStore(),
    private readonly deliverySecretScanner?: DeliverySecretScanner,
    private readonly deliveryVideoVerifier?: RenderOutputVerifier,
  ) {
    this.agentRunStore = new AgentRunStore({
      onOperation: (operation, count) =>
        this.fileSystemBoundary.onReopenOperation?.(operation, count),
    });
    this.dagStateStore = dagStateStore;
    this.episodeTimelineStore = new EpisodeTimelineStore({
      beforeAccess: (access) =>
        this.fileSystemBoundary.beforeEpisodeStorageAccess?.(access),
    });
    this.candidateImageArtifactVerifier = new CandidateImageArtifactVerifier({
      beforeRead: (relativePath) =>
        this.fileSystemBoundary.beforeProjectStoragePathOperation?.({
          operation: "read",
          purpose: "candidate_image",
          relativePath,
        }),
      onStorageWork: (observation) =>
        this.fileSystemBoundary.onCandidateImageStorageWork?.(observation),
    });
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
    if (
      input.stylePrefix !== undefined &&
      !isImageStylePrefix(input.stylePrefix)
    ) {
      throw new ProductionProblem(
        "project.image_style_invalid",
        "Image style must contain between 1 and 200 characters.",
      );
    }
    const stylePrefix = effectiveImageStylePrefix(input.stylePrefix);
    const manifest = createProjectManifest(title, input.primaryAspectRatio);
    assertProjectDocument(manifest);

    try {
      await mkdir(temporaryPackagePath);
      await createPackageDirectories(temporaryPackagePath);
      await atomicWriteFile(
        join(temporaryPackagePath, projectImageGenerationConfigurationPath),
        serializeProjectImageGenerationConfiguration(stylePrefix),
      );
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

  async openSession(
    packagePath: string,
    expectedRuntimeIdentity?: ProjectRuntimeIdentity,
    resolveCharacterDesignerRuntime?: CharacterDesignerRuntimeResolver,
    deferRuntimeAuthorityReconciliation = false,
    expectedProjectId?: string,
  ): Promise<ProjectSession> {
    this.assertNoProjectOpen();
    assertPackagePath(packagePath);
    const canonicalPackagePath = await canonicalProjectPackagePath(packagePath);
    const rootIdentity = await readProjectRootIdentity(canonicalPackagePath);
    assertExpectedProjectRootIdentity(
      canonicalPackagePath,
      rootIdentity,
      expectedRuntimeIdentity,
    );
    await assertProjectRootIdentity(canonicalPackagePath, rootIdentity);
    const classified = await readClassifiedProjectDocument(
      join(canonicalPackagePath, "project.json"),
    );
    assertExpectedProjectSchemaVersion(classified, expectedRuntimeIdentity);
    const actualProjectId =
      classified.kind === "future"
        ? classified.header.id
        : classified.manifest.id;
    if (
      expectedProjectId !== undefined &&
      actualProjectId !== expectedProjectId
    ) {
      throw new ProductionProblem(
        "project.catalog_entry_mismatch",
        "The Project at the recorded path no longer matches the catalog entry.",
      );
    }
    await assertProjectRootIdentity(canonicalPackagePath, rootIdentity);
    if (classified.kind !== "future") {
      const opened = await this.open(
        canonicalPackagePath,
        expectedRuntimeIdentity,
        resolveCharacterDesignerRuntime,
        deferRuntimeAuthorityReconciliation,
      );
      return {
        ...opened,
        access: {
          mode: "read_write",
          schemaVersion: currentProjectSchemaVersion,
        },
      };
    }
    if (
      expectedRuntimeIdentity !== undefined &&
      classified.header.id !== expectedRuntimeIdentity.projectId
    ) {
      throw projectRootChangedProblem();
    }
    const session = {
      packagePath: canonicalPackagePath,
      revision: projectRevision(classified.bytes.toString("utf8")),
      header: classified.header,
      access: {
        mode: "read_only_compatibility" as const,
        schemaVersion: classified.header.schemaVersion,
        supportedSchemaVersion: currentProjectSchemaVersion,
        reason: "newer_project_version" as const,
      },
    };
    this.currentCompatibilityProject = session;
    this.currentProjectRootIdentity = rootIdentity;
    this.projectRecoveryRequired = false;
    return session;
  }

  async open(
    packagePath: string,
    expectedRuntimeIdentity?: ProjectRuntimeIdentity,
    resolveCharacterDesignerRuntime?: CharacterDesignerRuntimeResolver,
    deferRuntimeAuthorityReconciliation = false,
  ): Promise<OpenProject> {
    this.assertNoProjectOpen();
    this.candidateImageArtifactVerifier.clear();
    this.candidateSelectionAuthorityInspectionCache.clear();
    assertPackagePath(packagePath);
    const canonicalPackagePath = await canonicalProjectPackagePath(packagePath);
    const rootIdentity = await readProjectRootIdentity(canonicalPackagePath);
    assertExpectedProjectRootIdentity(
      canonicalPackagePath,
      rootIdentity,
      expectedRuntimeIdentity,
    );
    const projectPath = join(canonicalPackagePath, "project.json");
    await assertProjectRootIdentity(canonicalPackagePath, rootIdentity);
    const preflightProject = await readClassifiedProjectDocument(projectPath);
    assertExpectedProjectSchemaVersion(
      preflightProject,
      expectedRuntimeIdentity,
    );
    if (preflightProject.kind === "future") {
      throw new ProductionProblem(
        "project.version_unsupported",
        "Project format is newer than this writable ProjectStore session.",
      );
    }
    if (
      expectedRuntimeIdentity !== undefined &&
      preflightProject.manifest.id !== expectedRuntimeIdentity.projectId
    ) {
      throw projectRootChangedProblem();
    }
    await assertProjectRootIdentity(canonicalPackagePath, rootIdentity);
    await this.acquireLock(canonicalPackagePath, rootIdentity);

    try {
      await assertProjectRootIdentity(canonicalPackagePath, rootIdentity);
      const lockedProject = await readClassifiedProjectDocument(projectPath);
      if (!sameClassifiedProjectBytes(preflightProject, lockedProject)) {
        throw new ProductionProblem(
          "project.document_changed",
          "Project document changed before the writer lock was acquired.",
        );
      }
      if (lockedProject.kind === "future") {
        throw new ProductionProblem(
          "project.document_changed",
          "Project format changed before the writer lock was acquired.",
        );
      }
      if (lockedProject.kind === "current") {
        await assertCommittedProjectMigrationEvidence(projectPath);
        await assertProjectRootIdentity(canonicalPackagePath, rootIdentity);
      }
      const migratedFromV1 = lockedProject.kind === "legacy_v1";
      const value =
        lockedProject.kind === "legacy_v1"
          ? await migrateProjectV1File(projectPath, lockedProject, {
              beforePhase: (phase) =>
                this.fileSystemBoundary.beforeProjectFormatMigration?.(phase),
              injectFailureAfterAtomicReplace: () =>
                this.fileSystemBoundary.injectProjectFormatMigrationFailureAfterAtomicReplace?.() ??
                false,
              injectRollbackFailure: () =>
                this.fileSystemBoundary.injectProjectFormatMigrationRollbackFailure?.() ??
                false,
            })
          : lockedProject.manifest;
      if (
        expectedRuntimeIdentity !== undefined &&
        value.id !== expectedRuntimeIdentity.projectId
      ) {
        throw projectRootChangedProblem();
      }
      await assertProjectRootIdentity(canonicalPackagePath, rootIdentity);
      if (migratedFromV1) {
        await createOrVerifyRealDirectory(
          join(canonicalPackagePath, "sources/narration"),
        );
      }
      await assertSourceStorageDirectories(canonicalPackagePath);
      await this.deliveryBundleStore.recoverOrphanStages(canonicalPackagePath);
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
      if (!deferRuntimeAuthorityReconciliation) {
        await reconcileCharacterDesignConfiguration(
          this.dagStateStore,
          this.agentRunStore,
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
              schemaVersion: value.schemaVersion,
            },
          },
        );
      }
      const imageStylePrefix =
        await readProjectImageStylePrefix(canonicalPackagePath);
      this.currentProject = {
        packagePath: canonicalPackagePath,
        manifest: value,
        revision: projectRevision(serializeProject(value)),
        imageStylePrefix,
      };
      this.projectRecoveryRequired = false;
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
      await this.reconcileEpisodeTimelineAuthorities();
      await this.reconcileEpisodeBgmAuthorities();
      await this.reconcileInterruptedEpisodeBgmRuns();
      await this.reconcileInterruptedEpisodeStoryboardRuns();
      if (!deferRuntimeAuthorityReconciliation) {
        await this.reconcileEpisodeStoryboardAuthorities(
          resolveCharacterDesignerRuntime,
        );
      }
      await this.reconcileEpisodeRenderAuthorities();
      await assertProjectRootIdentity(canonicalPackagePath, rootIdentity);
      return this.currentProject;
    } catch (error) {
      this.currentProject = null;
      this.currentProjectRootIdentity = null;
      this.projectRecoveryRequired = false;
      this.candidateImageArtifactVerifier.clear();
      this.candidateSelectionAuthorityInspectionCache.clear();
      await this.releaseLock(canonicalPackagePath, rootIdentity);
      throw asProjectProblem("project.open_failed", error);
    }
  }

  inspect(): OpenProject {
    if (this.currentCompatibilityProject !== null) {
      throw new ProductionProblem(
        "project.read_only",
        "This newer Project is open in read-only compatibility mode.",
      );
    }
    if (this.projectRecoveryRequired) {
      throw new ProductionProblem(
        "project.recovery_required",
        "Reopen the Project before continuing.",
      );
    }
    if (this.manifestPublicationInProgress) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project authority is being published.",
        { retryable: true },
      );
    }
    if (this.currentProject === null) {
      throw new ProductionProblem(
        "project.not_open",
        "No Project is currently open.",
      );
    }
    return this.currentProject;
  }

  inspectSession(): ProjectSession {
    if (this.currentCompatibilityProject !== null) {
      return this.currentCompatibilityProject;
    }
    return {
      ...this.inspect(),
      access: {
        mode: "read_write",
        schemaVersion: currentProjectSchemaVersion,
      },
    };
  }

  isReadOnlyCompatibilitySession(): boolean {
    return this.currentCompatibilityProject !== null;
  }

  async inspectRuntimeIdentity(): Promise<ProjectRuntimeIdentity> {
    const session = this.inspectSession();
    const rootIdentity = this.currentProjectRootIdentity;
    if (rootIdentity === null) {
      throw new ProductionProblem(
        "project.not_open",
        "No Project is currently open.",
      );
    }
    await assertProjectRootIdentity(session.packagePath, rootIdentity);
    return {
      projectId: "header" in session ? session.header.id : session.manifest.id,
      packagePath: session.packagePath,
      device: rootIdentity.dev.toString(),
      inode: rootIdentity.ino.toString(),
      schemaVersion: session.access.schemaVersion,
    };
  }

  /**
   * Reconcile DAG authorities that require an Agent runtime. A Utility-hosted
   * Project calls this only after Main has verified its runtime identity, so a
   * remote resolve request cannot race the Project-open authorization phase.
   */
  async reconcileAgentRuntimeAuthorities(
    resolveRuntime?: CharacterDesignerRuntimeResolver,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const projectIdentity = await this.inspectRuntimeIdentity();
    await reconcileCharacterDesignConfiguration(
      this.dagStateStore,
      this.agentRunStore,
      openProject.packagePath,
      openProject.manifest,
      resolveRuntime,
      {
        profileId: openProject.manifest.agentProfileRefs.characterDesigner,
        projectPath: openProject.packagePath,
        expectedProjectIdentity: projectIdentity,
      },
    );
    await this.reconcileEpisodeStoryboardAuthorities(resolveRuntime);
    await this.inspectVerifiedProject();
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

  async inspectStoryboardDirectorExecutionProfile(): Promise<StoryboardDirectorExecutionProfile> {
    return this.inspectEpisodeAgentExecutionProfile(
      "storyboardDirector",
      "storyboard_director",
    );
  }

  async inspectPromptWriterExecutionProfile(): Promise<PromptWriterExecutionProfile> {
    return this.inspectEpisodeAgentExecutionProfile(
      "promptWriter",
      "prompt_writer",
    );
  }

  private async inspectEpisodeAgentExecutionProfile(
    reference: "storyboardDirector" | "promptWriter",
    role: "storyboard_director" | "prompt_writer",
  ): Promise<ScriptEditorExecutionProfile> {
    const openProject = await this.inspectVerifiedProject();
    const profiles = await readAgentProfilesDocument(openProject.packagePath);
    const profileId = openProject.manifest.agentProfileRefs[reference];
    const profile = profiles.document.profiles.find(
      (candidate) => candidate.id === profileId,
    );
    if (
      profile === undefined ||
      !profile.enabled ||
      profile.role !== role ||
      profile.runner.mode !== "batch"
    ) {
      throw new ProductionProblem(
        "agent.profile_unavailable",
        "The Episode Agent Profile is not available for batch execution.",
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
        configurationKey: sha256Canonical({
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
    const source = (
      await this.importSourceScripts({
        sourcePaths: [input.sourcePath],
        expectedProjectRevision: input.expectedProjectRevision,
      })
    )[0];
    if (source === undefined) {
      throw new ProductionProblem(
        "source.import_failed",
        "The Source Script was not imported.",
      );
    }
    return source;
  }

  async importSourceScripts(
    input: ImportSourceScriptsInput,
  ): Promise<StoredSourceProjection[]> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed since it was last read.",
      );
    }
    if (input.sourcePaths.length === 0) {
      throw new ProductionProblem(
        "source.import_failed",
        "Select at least one Source Script.",
      );
    }
    if (
      input.sourcePaths.length >
      maximumWritableProjectSources - openProject.manifest.sources.length
    ) {
      throw new ProductionProblem(
        "source.resource_limit",
        "A Project can import at most 128 new Source Scripts.",
      );
    }
    if (new Set(input.sourcePaths).size !== input.sourcePaths.length) {
      throw new ProductionProblem(
        "source.duplicate_selection",
        "Choose each Source Script only once per import.",
      );
    }

    const sourceReferences: ProjectManifest["sources"] = [];
    const createdSourceFiles: Array<{
      relativePath: string;
      identity: CreatedFileIdentity;
    }> = [];
    try {
      await assertSourceStorageDirectories(openProject.packagePath);
      await this.inspectVerifiedProject();
      for (const sourcePath of input.sourcePaths) {
        const { originalFilename, sourceBytes } =
          await readSourceCandidate(sourcePath);
        const sourceId = `source_${randomUUID()}`;
        const importedAt = new Date().toISOString();
        const sourceSha256 = sha256(sourceBytes);
        const sourceReference = {
          id: sourceId,
          relativePath: `sources/${sourceId}.${sourceSha256}.txt`,
          originalFilename,
          sha256: sourceSha256,
          importedAt,
        } satisfies ProjectManifest["sources"][number];
        await this.inspectVerifiedProject();
        const identity = await createOrVerifySourceStorageFile(
          openProject.packagePath,
          sourceReference.relativePath,
          sourceBytes,
          maximumSourceScriptBytes,
          this.fileSystemBoundary,
        );
        sourceReferences.push(sourceReference);
        createdSourceFiles.push({
          relativePath: sourceReference.relativePath,
          identity,
        });
      }
      const manifest: ProjectManifest = {
        ...openProject.manifest,
        updatedAt: sourceReferences.at(-1)!.importedAt,
        sources: [...openProject.manifest.sources, ...sourceReferences],
      };
      assertProjectDocument(manifest);
      await this.replaceManifestWithDerivedState(
        manifest,
        openProject.revision,
        async () =>
          this.dagStateStore.registerSources(
            openProject.packagePath,
            openProject.manifest.id,
            sourceReferences.map((source) => ({
              sourceId: source.id,
              sourceHash: source.sha256,
            })),
          ),
      );
    } catch (error) {
      if (!(
        error instanceof ProductionProblem &&
        error.code === "project.recovery_required"
      )) {
        const rollbackErrors: unknown[] = [];
        for (const sourceFile of createdSourceFiles.reverse()) {
          if (!sourceFile.identity.created) continue;
          try {
            await this.inspectVerifiedProject();
            await rollbackCreatedSourceStorageFile(
              openProject.packagePath,
              sourceFile.relativePath,
              sourceFile.identity,
              this.fileSystemBoundary,
            );
          } catch (rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }
        if (rollbackErrors.length > 0) {
          throw asProjectProblem(
            "source.import_failed",
            new AggregateError([error, ...rollbackErrors]),
          );
        }
      }
      throw asProjectProblem("source.import_failed", error);
    }

    return sourceReferences.map((source) => sourceProjection(source));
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
      narrationAlignmentPath: _previousNarrationAlignmentPath,
      narrationAlignmentSha256: _previousNarrationAlignmentSha256,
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

  async inspectSources(): Promise<StoredProjectSourcesProjection> {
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
    const baseSources = await mapWithConcurrency(
      openProject.manifest.sources,
      maximumSourceAnalysisArtifactConcurrency,
      async (source) =>
        sourceProjection(
          source,
          await analysisStatusForSource(
            openProject.packagePath,
            source,
            configurationKey,
            this.fileSystemBoundary,
          ),
        ),
    );
    const dagState = await reconcileDagState(
      this.dagStateStore,
      openProject.packagePath,
      openProject.manifest,
      this.fileSystemBoundary,
    );
    const projectionWork: DagProjectionLookupWork = {
      sourceNodeLookups: 0,
      episodeNodeLookups: 0,
    };
    const dagNodes = indexDagSourceNodes(dagState, (count) =>
      this.fileSystemBoundary.onProjectSourcesProjectionWork?.(
        "dag.node_indexed",
        count,
      ),
    );
    const analysisRevalidation: StoredSourceAnalysisRevalidationProjection[] =
      [];
    const sources = baseSources.map((source, index) => {
      const analysis = indexedDagValue(
        dagNodes.analysis,
        source.id,
        projectionWork,
        "source",
      );
      if (analysis === undefined) {
        throw new Error("The Script Analysis DAG node is unavailable.");
      }
      const manifestSource = openProject.manifest.sources[index];
      if (manifestSource?.id !== source.id) {
        throw new Error("The Source Script projection order changed.");
      }
      analysisRevalidation.push({
        sourceId: source.id,
        dagStatus: analysis.status,
        localResumeRequired: isScriptAnalysisLocalResumePending(analysis),
        analysisCacheKey: manifestSource.analysisCacheKey ?? null,
      });
      return {
        ...source,
        analysisStatus: sourceAnalysisStatusFromDag(
          source.analysisStatus,
          analysis,
        ),
      };
    });
    const stageStates = productionStageStates(
      dagNodes,
      sources,
      projectionWork,
    );
    this.fileSystemBoundary.onProjectSourcesProjectionWork?.(
      "dag.source_node_lookup",
      projectionWork.sourceNodeLookups,
    );
    this.fileSystemBoundary.onProjectSourcesProjectionWork?.(
      "dag.episode_node_lookup",
      projectionWork.episodeNodeLookups,
    );
    return {
      revision: openProject.revision,
      sources,
      stageStates,
      analysisRevalidation,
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
      const analysisContentChanged = previousAnalysisSha256 !== artifact.sha256;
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

  async rebaseSourceAnalysisCache(
    sourceId: string,
    expectedSourceSha256: string,
    configurationKey: string,
    cacheKey: string,
    inputHashes: ScriptAnalysisInputHashes,
    artifact: StoredSourceAnalysisArtifact,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    if (
      source.sha256 !== expectedSourceSha256 ||
      inputHashes.source_sha256 !== expectedSourceSha256 ||
      source.analysisPath === undefined ||
      source.analysisConfigurationKey !== configurationKey ||
      analysisContentSha256(source.analysisPath) !== artifact.sha256
    ) {
      throw new ProductionProblem(
        "source.analysis_invalid",
        "The Source Script analysis cache cannot be rebased.",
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
        "The rebased Source Script analysis reference is invalid.",
      );
    }

    try {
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
          "The rebased Source Script analysis is unavailable.",
        );
      }
      await this.loadSourceScript(sourceId, expectedSourceSha256);
      const updatedSource = {
        ...source,
        analysisPath: artifact.relativePath,
        analysisCacheKey: cacheKey,
        analysisConfigurationKey: configurationKey,
      };
      const manifest: ProjectManifest = {
        ...openProject.manifest,
        updatedAt: new Date().toISOString(),
        sources: openProject.manifest.sources.map((candidate) =>
          candidate.id === sourceId ? updatedSource : candidate,
        ),
      };
      assertProjectDocument(manifest);
      await this.replaceManifestWithDerivedState(
        manifest,
        openProject.revision,
        () =>
          this.dagStateStore.rebaseScriptAnalysisCache(
            openProject.packagePath,
            openProject.manifest.id,
            sourceId,
            inputHashes,
            {
              name: "script_analysis",
              artifactId: `artifact_script_analysis_${sourceId}`,
              sha256: artifact.sha256,
            },
          ),
      );
    } catch (error) {
      throw asProjectProblem("source.analysis_save_failed", error);
    }
  }

  private async readSourceAnalysisArtifact(
    sourceId: string,
    cacheKey: string,
    artifact: StoredSourceAnalysisArtifact,
  ): Promise<unknown | null> {
    const openProject = await this.inspectVerifiedProject();
    findSourceReference(openProject.manifest, sourceId);
    const expectedPath =
      `sources/analysis/${sourceId}.${cacheKey}.` +
      `${artifact.sha256}.analysis.json`;
    if (
      !/^[a-f0-9]{64}$/u.test(cacheKey) ||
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

  async markSourceAnalysisRecovered(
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
    const recoveredArtifact =
      artifact ??
      (source.analysisPath === undefined
        ? undefined
        : {
            relativePath: source.analysisPath,
            sha256: analysisContentSha256(source.analysisPath),
          });
    if (
      recoveredArtifact === undefined ||
      !/^[a-f0-9]{64}$/u.test(recoveredArtifact.sha256)
    ) {
      throw new ProductionProblem(
        "source.analysis_invalid",
        "The Source Script analysis artifact is unavailable.",
      );
    }
    try {
      await this.dagStateStore.markScriptAnalysisRecovered(
        openProject.packagePath,
        openProject.manifest.id,
        sourceId,
        inputHashes,
        {
          name: "script_analysis",
          artifactId: `artifact_script_analysis_${sourceId}`,
          sha256: recoveredArtifact.sha256,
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

  async markSourceAnalysisCancelled(
    sourceId: string,
    problem: AgentRunProblem,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    findSourceReference(openProject.manifest, sourceId);
    try {
      await this.dagStateStore.markScriptAnalysisCancelled(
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
    await this.invalidateSourceAnalyses([sourceId]);
  }

  async markSourceAnalysisAwaitingLocalResume(sourceId: string): Promise<void> {
    await this.reconcileSourceAnalysisFreshness({
      staleSourceIds: [],
      localResumeSourceIds: [sourceId],
    });
  }

  async invalidateSourceAnalyses(sourceIds: readonly string[]): Promise<void> {
    await this.reconcileSourceAnalysisFreshness({
      staleSourceIds: sourceIds,
      localResumeSourceIds: [],
    });
  }

  async reconcileSourceAnalysisFreshness(input: {
    staleSourceIds: readonly string[];
    localResumeSourceIds: readonly string[];
  }): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const requestedSourceIds = [
      ...input.staleSourceIds,
      ...input.localResumeSourceIds,
    ];
    if (new Set(requestedSourceIds).size !== requestedSourceIds.length) {
      throw new ProductionProblem(
        "source.analysis_invalid",
        "The Source Script analysis freshness plan is invalid.",
      );
    }
    if (requestedSourceIds.length === 0) return;
    const sourceById = new Map(
      openProject.manifest.sources.map((source) => [source.id, source]),
    );
    const staleSources = input.staleSourceIds.map((sourceId) => {
      const source = sourceById.get(sourceId);
      if (source === undefined) {
        throw new ProductionProblem(
          "source.not_found",
          "The Source Script could not be found.",
        );
      }
      return { sourceId, sourceHash: source.sha256 };
    });
    const localResumeSources = input.localResumeSourceIds.map((sourceId) => {
      const source = sourceById.get(sourceId);
      if (source === undefined) {
        throw new ProductionProblem(
          "source.not_found",
          "The Source Script could not be found.",
        );
      }
      if (source.analysisPath === undefined) {
        throw new ProductionProblem(
          "source.analysis_invalid",
          "The Source Script analysis is unavailable for local resume.",
        );
      }
      return {
        sourceId,
        sourceHash: source.sha256,
        artifactSha256: analysisContentSha256(source.analysisPath),
      };
    });
    try {
      await this.dagStateStore.reconcileScriptAnalysisFreshness(
        openProject.packagePath,
        openProject.manifest.id,
        { staleSources, localResumeSources },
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

  async refreshCharacterDesignArtifact(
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

  async readAgentRun(runId: string): Promise<AgentRunDocument | null> {
    const openProject = await this.inspectVerifiedProject();
    try {
      const candidate = await this.agentRunStore.read(
        openProject.packagePath,
        openProject.manifest.id,
        runId,
      );
      await this.inspectVerifiedProject();
      return candidate;
    } catch (error) {
      throw asProjectProblem("agent.run_persistence_failed", error);
    }
  }

  async inspectScriptAnalysisContinuation(
    input: InspectScriptAnalysisContinuationInput,
  ): Promise<ScriptAnalysisContinuation> {
    const openProject = await this.inspectVerifiedProject();
    findSourceReference(openProject.manifest, input.sourceId);
    let candidate: AgentRunDocument | null;
    try {
      candidate = await this.agentRunStore.findRetry(
        openProject.packagePath,
        openProject.manifest.id,
        input,
      );
    } catch (error) {
      throw asProjectProblem("agent.run_persistence_failed", error);
    }
    if (candidate === null) {
      return { kind: "none" };
    }
    return this.evaluateScriptAnalysisContinuation(
      openProject,
      input,
      candidate,
    );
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
      const catalog = assertValidCharacterDesignCatalog(
        JSON.parse(serialized),
        {
          projectId: openProject.manifest.id,
          sourceId,
          sourceSha256: source.sha256,
          analysisSha256: analysisContentSha256(source.analysisPath),
        },
      );
      for (const design of catalog.characterDesigns) {
        if (design.localReferences.length === 0) {
          continue;
        }
        await assertRealDirectory(
          join(openProject.packagePath, "characters/references", design.id),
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

  async readCharacterReferenceGeneration(
    input: Readonly<ReadCharacterReferenceGenerationInput>,
  ): Promise<CharacterReferenceGenerationDocument | null> {
    assertCharacterReferenceGenerationInput(input);
    const openProject = await this.inspectVerifiedProject();
    const relativePath = characterReferenceGenerationRelativePath(input);
    try {
      await assertCharacterStorageDirectories(openProject.packagePath);
      const generationDirectory = join(
        openProject.packagePath,
        "characters/reference-generations",
      );
      if (!(await hasRealDirectory(generationDirectory))) {
        return null;
      }
      if (
        !(await hasRealDirectory(join(generationDirectory, input.sourceId)))
      ) {
        return null;
      }
      const serialized = await readBoundedRegularFileUtf8(
        join(openProject.packagePath, relativePath),
        maximumCharacterReferenceGenerationBytes,
        { requireSingleLink: true },
      );
      await this.inspectVerifiedProject();
      return assertValidCharacterReferenceGeneration(
        JSON.parse(serialized),
        input,
      );
    } catch (error) {
      if (
        error instanceof BoundedRegularFileProblem &&
        error.reason === "missing"
      ) {
        return null;
      }
      throw asProjectProblem("character_reference.recovery_required", error);
    }
  }

  async readCharacterReferenceGenerationHistory(
    input: Readonly<ReadCharacterReferenceGenerationHistoryInput>,
  ): Promise<CharacterReferenceGenerationDocument[]> {
    assertCharacterReferenceGenerationHistoryInput(input);
    const openProject = await this.inspectVerifiedProject();
    try {
      await assertCharacterStorageDirectories(openProject.packagePath);
      const generationDirectory = join(
        openProject.packagePath,
        "characters/reference-generations",
        input.sourceId,
      );
      if (!(await hasRealDirectory(generationDirectory))) {
        return [];
      }
      const prefix = `${input.characterDesignId}.`;
      const stateNames: string[] = [];
      let scannedEntryCount = 0;
      const entries = await opendir(generationDirectory);
      for await (const entry of entries) {
        if (
          scannedEntryCount >=
          maximumCharacterReferenceGenerationDirectoryEntries
        ) {
          throw new ProductionProblem(
            "character_reference.resource_limit",
            "The Character Reference generation directory exceeds the supported entry limit.",
          );
        }
        scannedEntryCount += 1;
        if (entry.isSymbolicLink()) {
          throw projectSymlinkProblem();
        }
        if (!entry.isFile() || !entry.name.startsWith(prefix)) {
          continue;
        }
        const generationInputSha256 = entry.name.slice(
          prefix.length,
          -".json".length,
        );
        if (
          !entry.name.endsWith(".json") ||
          !/^[a-f0-9]{64}$/u.test(generationInputSha256)
        ) {
          continue;
        }
        if (
          stateNames.length >= maximumCharacterReferenceGenerationStateEntries
        ) {
          throw new ProductionProblem(
            "character_reference.resource_limit",
            "The Character Reference generation history exceeds the supported entry limit.",
          );
        }
        stateNames.push(generationInputSha256);
      }
      const history = await Promise.all(
        stateNames.sort(compareAscii).map((generationInputSha256) =>
          this.readCharacterReferenceGeneration({
            ...input,
            generationInputSha256,
          }),
        ),
      );
      if (history.some((document) => document === null)) {
        throw new ProductionProblem(
          "character_reference.recovery_required",
          "A Character Reference generation state changed while it was being read.",
        );
      }
      return history
        .filter(
          (document): document is CharacterReferenceGenerationDocument =>
            document !== null,
        )
        .sort((left, right) => left.startedAt.localeCompare(right.startedAt));
    } catch (error) {
      throw asProjectProblem("character_reference.recovery_required", error);
    }
  }

  async writeCharacterReferenceGeneration(
    document: CharacterReferenceGenerationDocument,
  ): Promise<void> {
    const operation = this.characterReferenceGenerationQueue.then(() =>
      this.performCharacterReferenceGenerationWrite(document),
    );
    this.characterReferenceGenerationQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async performCharacterReferenceGenerationWrite(
    document: CharacterReferenceGenerationDocument,
  ): Promise<void> {
    const validated = assertValidCharacterReferenceGeneration(document, {
      sourceId: document.sourceId,
      characterDesignId: document.characterDesignId,
      generationInputSha256: document.generationInputSha256,
    });
    const openProject = await this.inspectVerifiedProject();
    const catalog = await this.readCharacterDesignCatalog(validated.sourceId);
    if (
      catalog?.characterDesigns.some(
        ({ id }) => id === validated.characterDesignId,
      ) !== true
    ) {
      throw new ProductionProblem(
        "character_reference.design_not_found",
        "The Character Design is unavailable for reference generation.",
      );
    }
    const relativePath = characterReferenceGenerationRelativePath(validated);
    const serialized = `${JSON.stringify(validated, null, 2)}\n`;
    if (
      Buffer.byteLength(serialized, "utf8") >
      maximumCharacterReferenceGenerationBytes
    ) {
      throw new ProductionProblem(
        "character_reference.resource_limit",
        "The Character Reference generation state exceeds the supported file size.",
      );
    }
    try {
      await assertCharacterStorageDirectories(openProject.packagePath);
      await createOrVerifyRealDirectory(
        join(openProject.packagePath, "characters/reference-generations"),
      );
      await createOrVerifyRealDirectory(
        join(
          openProject.packagePath,
          "characters/reference-generations",
          validated.sourceId,
        ),
      );
      await this.inspectVerifiedProject();
      await atomicWriteFile(
        join(openProject.packagePath, relativePath),
        serialized,
      );
      await this.inspectVerifiedProject();
    } catch (error) {
      throw asProjectProblem("character_reference.state_save_failed", error);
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
      `agents/outputs/${outputSha256}.` + "character-designer-output.json";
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
    options: Readonly<PersistCharacterDesignCatalogOptions> = {},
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
      const currentSource = findSourceReference(
        currentProject.manifest,
        source.id,
      );
      const authorityChanged =
        currentSource.characterDesignsSha256 !== catalogSha256;
      const affectedEpisodeIds =
        authorityChanged && options.preserveEpisodeStoryboardAuthority !== true
          ? currentProject.manifest.episodes
              .filter((episode) => episode.sourceId === source.id)
              .map(({ id }) => id)
          : [];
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
        episodes: currentProject.manifest.episodes.map((candidate) => {
          if (
            !authorityChanged ||
            options.preserveEpisodeStoryboardAuthority === true ||
            candidate.sourceId !== source.id
          ) {
            return candidate;
          }
          return withoutEpisodeStoryboardAuthority(candidate);
        }),
      };
      assertProjectDocument(manifest);
      await this.replaceManifestWithDerivedState(
        manifest,
        openProject.revision,
        () =>
          affectedEpisodeIds.length === 0
            ? Promise.resolve()
            : this.dagStateStore.invalidateEpisodeStoryboards(
                openProject.packagePath,
                openProject.manifest.id,
                affectedEpisodeIds,
              ),
      );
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
    if (
      input.expectedStaged !== undefined &&
      (candidate.bytes.byteLength !== input.expectedStaged.byteLength ||
        candidate.sha256 !== input.expectedStaged.sha256 ||
        candidate.mediaType !== input.expectedStaged.mediaType)
    ) {
      throw new ProductionProblem(
        "character_reference.invalid",
        "The generated Character Reference changed before it could be saved.",
      );
    }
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
      id: `local_reference_${sha256(`${design.id}\u0000${candidate.sha256}`)}`,
      relativePath,
      sha256: candidate.sha256,
      mediaType: candidate.mediaType,
    } as const;
    const next = structuredClone(catalog);
    const nextDesign = next.characterDesigns.find(
      ({ id }) => id === design.id,
    )!;
    nextDesign.localReferences.push(reference);
    nextDesign.selectedLocalReferenceId ??=
      nextDesign.localReferences[0]?.id ?? reference.id;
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
          assertCharacterStorageDirectoryIdentities(characterStorageIdentities),
      );
      await assertCharacterStorageDirectoryIdentities(
        characterStorageIdentities,
      );
      const artifact = await this.persistCharacterDesignCatalog(
        next,
        input.expectedProjectRevision,
        { preserveEpisodeStoryboardAuthority: true },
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
            await rollbackCreatedRegularFile(destinationPath, createdReference);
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

  async prepareEpisodeStoryboardGeneration(
    episodeId: string,
    expectedProjectRevision: string,
    expectedTimelineRevision: number,
  ): Promise<PreparedEpisodeStoryboardGeneration> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before Storyboard generation could start.",
      );
    }
    const reference = findEpisodeReference(openProject.manifest, episodeId);
    if (reference.timelineRevision !== expectedTimelineRevision) {
      throw new ProductionProblem(
        "storyboard.timeline_changed",
        "The Timeline changed before Storyboard generation could start.",
      );
    }
    const [bundle, loadedSource, characterCatalog] = await Promise.all([
      this.readEpisodeTimelineBundle(episodeId),
      this.loadSourceScript(reference.sourceId),
      this.readCharacterDesignCatalog(reference.sourceId),
    ]);
    if (
      characterCatalog === null ||
      characterDesignCatalogStatus(characterCatalog) !== "ready" ||
      reference.bgm === undefined
    ) {
      throw new ProductionProblem(
        "storyboard.inputs_required",
        "Complete Character Designs and the Episode rhythm before generating Storyboard Shots.",
      );
    }
    const beatMap = await readEpisodeBeatMap(
      openProject.packagePath,
      reference,
      bundle.timeline.durationFrames,
      bundle.timeline.narrationMaster.sha256,
      this.fileSystemBoundary,
    );
    if (beatMap === null) {
      throw new ProductionProblem(
        "storyboard.inputs_required",
        "Complete the Beat Map before generating Storyboard Shots.",
      );
    }
    const narrationLed = isNarrationLedBeatMap(beatMap);
    const roughMix = reference.bgm.roughMix;
    if (!narrationLed && roughMix === undefined) {
      throw new ProductionProblem(
        "storyboard.inputs_required",
        "Complete the Episode rhythm before generating Storyboard Shots.",
      );
    }
    if (narrationLed) {
      await verifyEpisodeBgmNarrationForRoughMix(
        openProject.packagePath,
        bundle.timeline.narrationMaster.audio.path,
        bundle.timeline.narrationMaster.audio.sha256,
        this.fileSystemBoundary,
      );
    } else {
      await verifyEpisodeBgmRoughMixAuthority(
        openProject.packagePath,
        roughMix!,
        this.fileSystemBoundary,
      );
    }
    const rhythmAuthoritySha256 = narrationLed
      ? bundle.timeline.narrationMaster.sha256
      : roughMix!.sha256;
    const rhythmOutputName = narrationLed ? "narration_master" : "rough_mix";
    const dagState = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const roughMixNode = dagState.nodes.find(
      (node) =>
        node.type === "bgm.rough_mix" && node.scope.episodeId === reference.id,
    );
    if (
      roughMixNode?.status !== "succeeded" ||
      !roughMixNode.outputs.some(
        ({ name, sha256: outputSha256 }) =>
          name === rhythmOutputName && outputSha256 === rhythmAuthoritySha256,
      )
    ) {
      throw new ProductionProblem(
        "storyboard.rough_mix_required",
        "Complete the current Episode rough mix before generating Storyboard Shots.",
      );
    }
    const [storyboard, promptManifest, dag] = await Promise.all([
      this.readEpisodeStoryboard(episodeId),
      this.readEpisodePromptManifest(episodeId),
      this.inspectEpisodeStoryboardDagState(episodeId),
    ]);
    const current = await this.inspectVerifiedProject();
    if (
      current.revision !== expectedProjectRevision ||
      findEpisodeReference(current.manifest, episodeId).timelineRevision !==
        expectedTimelineRevision
    ) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed while Storyboard inputs were prepared.",
      );
    }
    const imageGeneration = {
      ...structuredClone(openProject.manifest.imageGeneration),
      stylePrefix: openProject.imageStylePrefix,
    };
    const allowedSourceRatios = storyboardSourceRatiosForPrimaryAspectRatio(
      openProject.manifest.primaryAspectRatio,
      openProject.manifest.imageGeneration.allowedSourceRatios,
    );
    if (allowedSourceRatios.length === 0) {
      throw new ProductionProblem(
        "storyboard.inputs_required",
        "Configure at least one source ratio matching the Project aspect ratio.",
      );
    }
    const characterDesignsSha256 = referenceSourceCharacterDesignsSha256(
      openProject.manifest,
      reference.sourceId,
    );
    const imageGenerationConfigurationSha256 =
      episodeImageGenerationConfigurationSha256(imageGeneration);
    const activeStoryboard =
      storyboard !== null &&
      storyboard.document.timelineSha256 === reference.timelineSha256 &&
      storyboard.document.beatMapSha256 === reference.bgm.beatMapSha256 &&
      storyboard.document.characterDesignsSha256 === characterDesignsSha256 &&
      storyboard.document.primaryAspectRatio ===
        openProject.manifest.primaryAspectRatio &&
      JSON.stringify(storyboard.document.allowedSourceRatios) ===
        JSON.stringify(allowedSourceRatios)
        ? storyboard
        : null;
    const activePromptManifest =
      promptManifest !== null &&
      activeStoryboard !== null &&
      promptManifest.document.storyboardSha256 === activeStoryboard.sha256 &&
      promptManifest.document.characterDesignsSha256 ===
        characterDesignsSha256 &&
      promptManifest.document.imageGenerationConfigurationSha256 ===
        imageGenerationConfigurationSha256
        ? promptManifest
        : null;
    const prepared: PreparedEpisodeStoryboardGeneration = {
      projectId: openProject.manifest.id,
      packagePath: openProject.packagePath,
      projectRevision: openProject.revision,
      source: loadedSource.source,
      sourceText: loadedSource.sourceText,
      episode: bundle.episode,
      timeline: bundle.timeline,
      timelineSha256: reference.timelineSha256,
      beatMap,
      beatMapSha256: reference.bgm.beatMapSha256,
      characterCatalog,
      characterDesignsSha256,
      roughMixSha256: rhythmAuthoritySha256,
      primaryAspectRatio: openProject.manifest.primaryAspectRatio,
      allowedSourceRatios,
      imageGeneration,
      imageGenerationConfigurationSha256,
      storyboard: activeStoryboard,
      promptManifest: activePromptManifest,
      dag,
    };
    if (prepared.storyboard !== null) {
      assertValidStoryboardDocument(
        prepared.storyboard.document,
        storyboardValidationExpectations(
          prepared,
          prepared.storyboard.document.agentRunId,
        ),
      );
    }
    if (prepared.promptManifest !== null) {
      if (prepared.storyboard === null) {
        throw new ProductionProblem(
          "prompt_manifest.invalid",
          "The Prompt Manifest has no active Storyboard authority.",
        );
      }
      assertValidPromptManifest(prepared.promptManifest.document, {
        projectId: prepared.projectId,
        sourceId: prepared.source.id,
        episodeId: prepared.episode.id,
        storyboardSha256: prepared.storyboard.sha256,
        characterDesignsSha256: prepared.characterDesignsSha256,
        imageGenerationConfigurationSha256:
          prepared.promptManifest.document.imageGenerationConfigurationSha256,
        storyboard: prepared.storyboard.document,
        characterCatalog: prepared.characterCatalog,
        defaultImageModel: prepared.imageGeneration.model,
        quality: "2k",
      });
    }
    return prepared;
  }

  async readEpisodeStoryboard(
    episodeId: string,
  ): Promise<StoredStoryboardArtifact<StoryboardDocument> | null> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    const reference = episode.storyboard;
    if (reference === undefined) {
      return null;
    }
    try {
      assertEpisodeStoryboardArtifactPath(
        episode.id,
        reference.relativePath,
        reference.sha256,
        "storyboard",
      );
      const serialized = await readProjectStorageContentAddressedUtf8(
        openProject.packagePath,
        reference.relativePath,
        maximumStoryboardDocumentBytes,
        reference.sha256,
        "storyboard",
        this.fileSystemBoundary,
      );
      if (serialized === null) {
        throw new ProductionProblem(
          "storyboard.invalid",
          "The Storyboard no longer matches its checksum.",
        );
      }
      const document = assertValidStoryboardDocument(JSON.parse(serialized));
      if (
        document.projectId !== openProject.manifest.id ||
        document.sourceId !== episode.sourceId ||
        document.episodeId !== episode.id ||
        document.timelineSha256 !== reference.timelineSha256 ||
        document.beatMapSha256 !== reference.beatMapSha256 ||
        document.characterDesignsSha256 !== reference.characterDesignsSha256 ||
        document.revision !== reference.revision ||
        document.approvalStatus !== reference.approvalStatus
      ) {
        throw new ProductionProblem(
          "storyboard.invalid",
          "The Storyboard does not match its Episode authority.",
        );
      }
      await this.inspectVerifiedProject();
      return {
        document,
        relativePath: reference.relativePath,
        sha256: reference.sha256,
      };
    } catch (error) {
      throw asProjectProblem("storyboard.invalid", error);
    }
  }

  async readEpisodePromptManifest(
    episodeId: string,
  ): Promise<StoredStoryboardArtifact<PromptManifestDocument> | null> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    const reference = episode.promptManifest;
    if (reference === undefined) {
      return null;
    }
    try {
      assertEpisodeStoryboardArtifactPath(
        episode.id,
        reference.relativePath,
        reference.sha256,
        "prompt-manifest",
      );
      const serialized = await readProjectStorageContentAddressedUtf8(
        openProject.packagePath,
        reference.relativePath,
        maximumPromptManifestBytes,
        reference.sha256,
        "prompt_manifest",
        this.fileSystemBoundary,
      );
      if (serialized === null) {
        throw new ProductionProblem(
          "prompt_manifest.invalid",
          "The Prompt Manifest no longer matches its checksum.",
        );
      }
      const document = assertValidPromptManifest(JSON.parse(serialized));
      if (
        document.projectId !== openProject.manifest.id ||
        document.sourceId !== episode.sourceId ||
        document.episodeId !== episode.id ||
        document.storyboardSha256 !== reference.storyboardSha256 ||
        document.characterDesignsSha256 !== reference.characterDesignsSha256 ||
        document.imageGenerationConfigurationSha256 !==
          reference.imageGenerationConfigurationSha256 ||
        document.revision !== reference.revision
      ) {
        throw new ProductionProblem(
          "prompt_manifest.invalid",
          "The Prompt Manifest does not match its Episode authority.",
        );
      }
      await this.inspectVerifiedProject();
      return {
        document,
        relativePath: reference.relativePath,
        sha256: reference.sha256,
      };
    } catch (error) {
      throw asProjectProblem("prompt_manifest.invalid", error);
    }
  }

  async persistStagedCandidateImage(
    input: Readonly<PersistStagedCandidateImageInput>,
  ): Promise<CandidateImage> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before the Candidate Image could be saved.",
      );
    }
    findEpisodeReference(openProject.manifest, input.episodeId);
    const stored = await persistStagedCandidateImageArtifact({
      packagePath: openProject.packagePath,
      episodeId: input.episodeId,
      shotId: input.shotId,
      ordinal: input.ordinal,
      downloadedAt: input.downloadedAt,
      staged: input.staged,
      fileSystemBoundary: this.fileSystemBoundary,
    });
    if (
      (await this.inspectVerifiedProject()).revision !==
      input.expectedProjectRevision
    ) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed while the Candidate Image was saved.",
      );
    }
    return stored;
  }

  async prepareEpisodeCandidateGeneration(
    episodeId: string,
    expectedProjectRevision: string,
    expectedPromptManifestRevision: number,
  ): Promise<PreparedEpisodeCandidateGeneration> {
    return this.prepareEpisodeCandidateGenerationWithVerification(
      episodeId,
      expectedProjectRevision,
      expectedPromptManifestRevision,
      { kind: "all" },
    );
  }

  async inspectEpisodeCandidateGenerationAuthority(
    episodeId: string,
    expectedProjectRevision: string,
    expectedPromptManifestRevision: number,
  ): Promise<PreparedEpisodeCandidateGeneration> {
    return this.prepareEpisodeCandidateGenerationWithVerification(
      episodeId,
      expectedProjectRevision,
      expectedPromptManifestRevision,
      { kind: "metadata_only" },
    );
  }

  private async prepareEpisodeCandidateGenerationWithVerification(
    episodeId: string,
    expectedProjectRevision: string,
    expectedPromptManifestRevision: number,
    artifactVerification: Readonly<CandidateImageArtifactVerification>,
  ): Promise<PreparedEpisodeCandidateGeneration> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before Candidate Image generation could start.",
      );
    }
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    if (
      episode.promptManifest === undefined ||
      episode.promptManifest.revision !== expectedPromptManifestRevision
    ) {
      throw new ProductionProblem(
        "candidate_manifest.prompt_changed",
        "The Prompt Manifest changed before Candidate Image generation could start.",
      );
    }
    const storyboardPrepared = await this.prepareEpisodeStoryboardGeneration(
      episodeId,
      expectedProjectRevision,
      episode.timelineRevision,
    );
    const promptManifest = storyboardPrepared.promptManifest;
    if (
      promptManifest === null ||
      promptManifest.document.revision !== expectedPromptManifestRevision ||
      promptManifest.sha256 !== episode.promptManifest.sha256
    ) {
      throw new ProductionProblem(
        "candidate_manifest.prompt_required",
        "Complete the Prompt Manifest before generating Candidate Images.",
      );
    }
    const storedCandidateManifest =
      await this.readEpisodeCandidateManifestStoredAuthority(
        openProject,
        episode,
        artifactVerification,
      );
    const storedSelectionManifest =
      storedCandidateManifest === null
        ? null
        : await this.readEpisodeSelectionManifestWithAuthority(
            openProject,
            episode,
            storedCandidateManifest,
          );
    const [dagState, retiredImageGenerationCheckpoints] = await Promise.all([
      this.dagStateStore.inspect(
        openProject.packagePath,
        openProject.manifest.id,
      ),
      this.dagStateStore.inspectRetiredImageGenerationCheckpoints(
        openProject.packagePath,
        openProject.manifest.id,
      ),
    ]);
    const {
      referenceArtifactsById,
      continuityReferenceArtifactsByShotId,
      shotGenerationInputs,
    } = await prepareCandidateGenerationInputAuthority({
      packagePath: openProject.packagePath,
      promptManifest: promptManifest.document,
      characterCatalog: storyboardPrepared.characterCatalog,
      imageGenerationConfigurationSha256:
        storyboardPrepared.imageGenerationConfigurationSha256,
      candidateManifest: storedCandidateManifest?.document ?? null,
      selectionManifest: storedSelectionManifest?.document ?? null,
      lockedGenerationInputsByShotId: lockedCandidateGenerationInputs(
        dagState,
        episode.id,
        storedCandidateManifest?.document ?? null,
        retiredImageGenerationCheckpoints,
      ),
    });
    const rootIdentity = this.currentProjectRootIdentity;
    if (rootIdentity === null) {
      throw new ProductionProblem(
        "project.not_open",
        "No Project is currently open.",
      );
    }
    const candidateManifest = validatePreparedCandidateManifestInputs(
      storedCandidateManifest,
      shotGenerationInputs,
    );
    if (
      (await this.inspectVerifiedProject()).revision !== expectedProjectRevision
    ) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed while Candidate Image inputs were prepared.",
      );
    }
    return {
      projectId: openProject.manifest.id,
      sourceId: episode.sourceId,
      episodeId: episode.id,
      projectRevision: openProject.revision,
      projectIdentity: {
        projectId: openProject.manifest.id,
        device: rootIdentity.dev.toString(),
        inode: rootIdentity.ino.toString(),
      },
      promptManifest,
      imageGenerationConfigurationSha256:
        episode.promptManifest.imageGenerationConfigurationSha256,
      shotGenerationInputs,
      referenceArtifactsById,
      continuityReferenceArtifactsByShotId,
      candidateManifest,
    };
  }

  async readEpisodeCandidateManifest(
    episodeId: string,
  ): Promise<StoredCandidateManifestArtifact | null> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    if (episode.promptManifest === undefined) return null;
    return (
      await this.prepareEpisodeCandidateGeneration(
        episodeId,
        openProject.revision,
        episode.promptManifest.revision,
      )
    ).candidateManifest;
  }

  async inspectEpisodeCandidateImageMedia(
    episodeId: string,
    shotId: string,
    candidateId: string,
  ): Promise<EpisodeCandidateImageMediaReference> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    const candidateReference = episode.candidateManifest;
    if (candidateReference === undefined) {
      throw new ProductionProblem(
        "candidate_image.preview_unavailable",
        "Candidate Image preview is not available.",
      );
    }
    const prepared = await this.inspectEpisodeCandidateSelectionAuthority(
      episodeId,
      openProject.revision,
      candidateReference.revision,
    );
    const candidateManifest = prepared.candidateManifest;
    const current = await this.inspectVerifiedProject();
    const currentEpisode = findEpisodeReference(current.manifest, episodeId);
    if (
      current.revision !== openProject.revision ||
      currentEpisode.candidateManifest?.revision !==
        candidateReference.revision ||
      currentEpisode.candidateManifest?.sha256 !== candidateManifest.sha256
    ) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Candidate Manifest changed while preview inputs were prepared.",
      );
    }
    const shot = candidateManifest.document.shots.find(
      (candidateShot) => candidateShot.shotId === shotId,
    );
    const candidate = shot?.candidates.find((item) => item.id === candidateId);
    if (candidate === undefined) {
      throw new ProductionProblem(
        "candidate_image.preview_unavailable",
        "Candidate Image preview is not available.",
      );
    }
    await this.verifyCandidateManifestArtifact(
      openProject.packagePath,
      candidateManifest.document,
      shotId,
      candidate,
    );
    const verifiedCurrent = await this.inspectVerifiedProject();
    const verifiedEpisode = findEpisodeReference(
      verifiedCurrent.manifest,
      episodeId,
    );
    if (
      verifiedCurrent.revision !== openProject.revision ||
      verifiedEpisode.candidateManifest?.revision !==
        candidateReference.revision ||
      verifiedEpisode.candidateManifest?.sha256 !== candidateManifest.sha256
    ) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Candidate Manifest changed while its preview was verified.",
      );
    }
    return {
      episodeId,
      shotId,
      candidateId,
      projectRevision: openProject.revision,
      candidateManifestRevision: candidateManifest.document.revision,
      relativePath: candidate.artifact.relativePath,
      sha256: candidate.artifact.sha256,
      mediaType: candidate.artifact.mediaType,
      bytes: candidate.artifact.bytes,
    };
  }

  async prepareEpisodeCandidateSelection(
    episodeId: string,
    expectedProjectRevision: string,
    expectedCandidateManifestRevision: number,
  ): Promise<PreparedEpisodeCandidateSelection> {
    return this.prepareEpisodeCandidateSelectionWithVerification(
      episodeId,
      expectedProjectRevision,
      expectedCandidateManifestRevision,
      { kind: "all" },
    );
  }

  async inspectEpisodeCandidateSelectionAuthority(
    episodeId: string,
    expectedProjectRevision: string,
    expectedCandidateManifestRevision: number,
  ): Promise<PreparedEpisodeCandidateSelection> {
    const openProject = this.inspect();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    const reference = episode.candidateManifest;
    if (
      openProject.revision !== expectedProjectRevision ||
      reference?.revision !== expectedCandidateManifestRevision
    ) {
      return this.prepareEpisodeCandidateSelectionWithVerification(
        episodeId,
        expectedProjectRevision,
        expectedCandidateManifestRevision,
        { kind: "metadata_only" },
      );
    }
    const rootIdentity = this.currentProjectRootIdentity;
    const cacheKey = JSON.stringify([
      openProject.packagePath,
      rootIdentity?.dev.toString() ?? "missing",
      rootIdentity?.ino.toString() ?? "missing",
      expectedProjectRevision,
      episodeId,
      reference.revision,
      reference.sha256,
    ]);
    const cached =
      this.candidateSelectionAuthorityInspectionCache.get(cacheKey);
    if (cached !== undefined) {
      this.candidateSelectionAuthorityInspectionCache.delete(cacheKey);
      this.candidateSelectionAuthorityInspectionCache.set(cacheKey, cached);
      return cached;
    }
    const pending = this.prepareEpisodeCandidateSelectionWithVerification(
      episodeId,
      expectedProjectRevision,
      expectedCandidateManifestRevision,
      { kind: "metadata_only" },
    );
    while (this.candidateSelectionAuthorityInspectionCache.size >= 16) {
      const oldest = this.candidateSelectionAuthorityInspectionCache
        .keys()
        .next().value;
      if (oldest === undefined) break;
      this.candidateSelectionAuthorityInspectionCache.delete(oldest);
    }
    this.candidateSelectionAuthorityInspectionCache.set(cacheKey, pending);
    try {
      return await pending;
    } catch (error) {
      if (
        this.candidateSelectionAuthorityInspectionCache.get(cacheKey) ===
        pending
      ) {
        this.candidateSelectionAuthorityInspectionCache.delete(cacheKey);
      }
      throw error;
    }
  }

  private async prepareEpisodeCandidateSelectionWithVerification(
    episodeId: string,
    expectedProjectRevision: string,
    expectedCandidateManifestRevision: number,
    artifactVerification: Readonly<CandidateImageArtifactVerification>,
  ): Promise<PreparedEpisodeCandidateSelection> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before Candidate selection could start.",
      );
    }
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    const reference = episode.candidateManifest;
    if (reference === undefined) {
      throw new ProductionProblem(
        "selection_manifest.candidate_required",
        "Complete Candidate Image generation before selecting an image.",
      );
    }
    if (reference.revision !== expectedCandidateManifestRevision) {
      throw new ProductionProblem(
        "candidate_manifest.revision_stale",
        "The Candidate Manifest changed before selection could start.",
      );
    }
    const candidateManifest =
      await this.readEpisodeCandidateManifestForSelectionAuthority(
        openProject,
        episode,
        artifactVerification,
      );
    const selectionManifest =
      await this.readEpisodeSelectionManifestWithAuthority(
        openProject,
        episode,
        candidateManifest,
      );
    const current = await this.inspectVerifiedProject();
    const currentEpisode = findEpisodeReference(current.manifest, episodeId);
    if (
      current.revision !== expectedProjectRevision ||
      currentEpisode.candidateManifest?.revision !==
        expectedCandidateManifestRevision ||
      currentEpisode.candidateManifest?.sha256 !== candidateManifest.sha256
    ) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Candidate Manifest changed while selection inputs were prepared.",
      );
    }
    return {
      projectId: openProject.manifest.id,
      sourceId: episode.sourceId,
      episodeId: episode.id,
      projectRevision: openProject.revision,
      candidateManifest,
      selectionManifest,
    };
  }

  async readEpisodeSelectionManifest(
    episodeId: string,
  ): Promise<StoredSelectionManifestArtifact | null> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    if (episode.candidateManifest === undefined) return null;
    return (
      await this.prepareEpisodeCandidateSelection(
        episodeId,
        openProject.revision,
        episode.candidateManifest.revision,
      )
    ).selectionManifest;
  }

  async compileEpisodeFinalTimeline(input: {
    episodeId: string;
    expectedProjectRevision: string;
    expectedTimelineRevision: number;
    expectedCandidateManifestRevision: number;
    expectedSelectionManifestRevision: number;
  }): Promise<PreparedEpisodeFinalTimeline> {
    const openProject = await this.inspectVerifiedProject();
    const episode = assertEpisodeFinalTimelineRequestAuthority(
      openProject,
      input,
    );
    let storyboardPrepared: PreparedEpisodeStoryboardGeneration;
    let candidatePrepared: PreparedEpisodeCandidateSelection;
    try {
      [storyboardPrepared, candidatePrepared] = await Promise.all([
        this.prepareEpisodeStoryboardGeneration(
          episode.id,
          openProject.revision,
          episode.timelineRevision,
        ),
        this.inspectEpisodeCandidateSelectionAuthority(
          episode.id,
          openProject.revision,
          input.expectedCandidateManifestRevision,
        ),
      ]);
    } catch (error) {
      throw asEpisodeRenderInputProblem(error);
    }
    const storyboard = storyboardPrepared.storyboard;
    const selectionManifest = candidatePrepared.selectionManifest;
    const audioBinding = episodeFinalTimelineAudioBinding(
      episode,
      storyboardPrepared.timeline,
      storyboardPrepared.beatMap,
    );
    const storyboardRhythmAuthoritySha256 = isNarrationLedBeatMap(
      storyboardPrepared.beatMap,
    )
      ? storyboardPrepared.timeline.narrationMaster.sha256
      : audioBinding.sha256;
    if (
      storyboard === null ||
      selectionManifest === null ||
      storyboard.sha256 !== episode.storyboard?.sha256 ||
      storyboardPrepared.timelineSha256 !== episode.timelineSha256 ||
      storyboardPrepared.roughMixSha256 !== storyboardRhythmAuthoritySha256 ||
      candidatePrepared.candidateManifest.sha256 !==
        episode.candidateManifest?.sha256 ||
      selectionManifest.sha256 !== episode.selectionManifest?.sha256 ||
      selectionManifest.document.revision !==
        input.expectedSelectionManifestRevision
    ) {
      throw renderInputsMissingProblem();
    }

    try {
      await Promise.all([
        inspectProjectRenderRegularFile(
          openProject.packagePath,
          episode.srtPath,
          episode.srtSha256,
          maximumEpisodeSrtBytes,
        ),
        inspectProjectRenderRegularFile(
          openProject.packagePath,
          audioBinding.relativePath,
          audioBinding.sha256,
          maximumFinalTimelineAudioBytes(audioBinding),
        ),
      ]);
    } catch (error) {
      throw asEpisodeRenderInputProblem(error);
    }

    const finalTimelineBase = {
      baseTimeline: {
        document: storyboardPrepared.timeline,
        sha256: episode.timelineSha256,
      },
      srt: {
        relativePath: episode.srtPath,
        sha256: episode.srtSha256,
      },
      roughMix: audioBinding,
      storyboard: {
        document: storyboard.document,
        sha256: storyboard.sha256,
      },
      candidateManifest: {
        document: candidatePrepared.candidateManifest.document,
        sha256: candidatePrepared.candidateManifest.sha256,
      },
      selectionManifest: {
        document: selectionManifest.document,
        sha256: selectionManifest.sha256,
      },
    } as const;
    const inputSha256 = await finalTimelineInputSha256({
      revision: 1,
      ...finalTimelineBase,
    });
    const previous = await this.readCurrentEpisodeFinalTimeline(
      openProject,
      episode,
    );
    const revision =
      previous === null
        ? 1
        : previous.document.inputSha256 === inputSha256
          ? previous.document.revision
          : previous.document.revision + 1;
    let document: FinalTimelineDocument;
    try {
      document = await buildFinalTimelineDocument({
        revision,
        ...finalTimelineBase,
      });
      for (const shot of document.shots) {
        const verified = await inspectProjectRenderRegularFile(
          openProject.packagePath,
          shot.selectedImage.relativePath,
          shot.selectedImage.sha256,
          RENDER_CONTRACT_LIMITS.selectedImageBytes,
        );
        if (verified.bytes !== shot.selectedImage.bytes) {
          throw renderInputsMissingProblem();
        }
      }
    } catch (error) {
      throw asEpisodeRenderInputProblem(error);
    }
    const serialized = serializeBoundedEpisodeAgentDocument(
      document,
      maximumFinalTimelineBytes,
      "render.final_timeline_resource_limit",
    );
    const artifactSha256 = sha256(serialized);
    const relativePath =
      `episodes/${episode.id}/renders/` +
      `final-timeline.${artifactSha256}.json`;

    try {
      await ensureEpisodeRenderDirectories(openProject.packagePath, episode.id);
      await createOrVerifyProjectStorageFile(
        openProject.packagePath,
        relativePath,
        serialized,
        maximumFinalTimelineBytes,
        "final_timeline",
        this.fileSystemBoundary,
      );
      await this.assertPreparedEpisodeRenderAuthority({
        projectId: openProject.manifest.id,
        sourceId: episode.sourceId,
        episodeId: episode.id,
        projectRevision: openProject.revision,
        timelineRevision: episode.timelineRevision,
        candidateManifestRevision: input.expectedCandidateManifestRevision,
        selectionManifestRevision: input.expectedSelectionManifestRevision,
      });
      const inputHashes: DagFinalTimelineInputHashes = {
        base_timeline_sha256: episode.timelineSha256,
        srt_sha256: episode.srtSha256,
        rough_mix_sha256: audioBinding.sha256,
        storyboard_sha256: storyboard.sha256,
        candidate_manifest_sha256: candidatePrepared.candidateManifest.sha256,
        selection_manifest_sha256: selectionManifest.sha256,
        final_timeline_contract_sha256: sha256Canonical({
          schemaId: FINAL_TIMELINE_SCHEMA_ID,
          contract: "project-store-final-timeline/v1",
        }),
      };
      await this.dagStateStore.reconcileEpisodeFinalTimelineNode(
        openProject.packagePath,
        openProject.manifest.id,
        episode.sourceId,
        episode.id,
        inputHashes,
        {
          name: "final_timeline",
          artifactId: `artifact_final_timeline_${artifactSha256}`,
          sha256: artifactSha256,
        },
      );
    } catch (error) {
      throw asProjectProblem("render.final_timeline_save_failed", error);
    }
    const warning = renderWarningFor(document.manualPaddingFrames);
    return {
      projectId: openProject.manifest.id,
      sourceId: episode.sourceId,
      episodeId: episode.id,
      projectRevision: openProject.revision,
      timelineRevision: episode.timelineRevision,
      candidateManifestRevision: input.expectedCandidateManifestRevision,
      selectionManifestRevision: input.expectedSelectionManifestRevision,
      finalTimeline: { document, relativePath, sha256: artifactSha256 },
      warning,
    };
  }

  async stageEpisodeVideoRender(input: {
    prepared: PreparedEpisodeFinalTimeline;
    target: "preview" | "final";
    stagingDirectory: string;
    adapterFingerprintSha256: string;
    renderConfigurationSha256: string;
    signal?: AbortSignal;
  }): Promise<StagedEpisodeVideoRender> {
    assertSha256Value(input.adapterFingerprintSha256, "render.adapter_invalid");
    assertSha256Value(
      input.renderConfigurationSha256,
      "render.configuration_invalid",
    );
    if (input.target !== "preview" && input.target !== "final") {
      throw new ProductionProblem("render.request_invalid", "渲染目标无效。");
    }
    const { openProject, episode } =
      await this.assertPreparedEpisodeRenderAuthority(input.prepared);
    await this.assertStoredFinalTimelineAuthority(
      openProject,
      episode,
      input.prepared.finalTimeline,
    );
    const relativeToProject = relative(
      openProject.packagePath,
      input.stagingDirectory,
    );
    if (
      !isAbsolute(input.stagingDirectory) ||
      !basename(input.stagingDirectory).startsWith("static-comic-render-") ||
      relativeToProject.length === 0 ||
      (!relativeToProject.startsWith("../") &&
        relativeToProject !== ".." &&
        !isAbsolute(relativeToProject))
    ) {
      throw new ProductionProblem(
        "render.stage_invalid",
        "渲染临时空间不可用。",
      );
    }
    let rootMetadata;
    try {
      rootMetadata = await lstat(input.stagingDirectory, { bigint: true });
    } catch (error) {
      throw new ProductionProblem(
        "render.stage_invalid",
        "渲染临时空间不可用。",
        { cause: error },
      );
    }
    if (rootMetadata.isSymbolicLink() || !rootMetadata.isDirectory()) {
      throw new ProductionProblem(
        "render.stage_invalid",
        "渲染临时空间不可用。",
      );
    }
    const shotsDirectory = join(input.stagingDirectory, "shots");
    try {
      await mkdir(shotsDirectory, { mode: 0o700 });
    } catch (error) {
      throw new ProductionProblem(
        "render.stage_invalid",
        "渲染临时空间不是空目录。",
        { cause: error },
      );
    }
    await assertRenderStagingRootIdentity(
      input.stagingDirectory,
      rootMetadata.dev,
      rootMetadata.ino,
    );

    const finalTimeline = input.prepared.finalTimeline.document;
    const audioBinding = finalTimeline.bindings.roughMix;
    const audioRelativePath =
      stagedFinalTimelineAudioRelativePath(audioBinding);
    const subtitleRelativePath = "subtitles.srt";
    const sourceSubtitleRelativePath = "source-subtitles.srt";
    let renderedSubtitleSha256: string | null = null;
    try {
      await copyBoundedRegularFile({
        sourcePath: join(
          openProject.packagePath,
          finalTimeline.bindings.roughMix.relativePath,
        ),
        destinationPath: join(input.stagingDirectory, audioRelativePath),
        expectedSha256: audioBinding.sha256,
        maximumBytes: maximumFinalTimelineAudioBytes(audioBinding),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
      await copyBoundedRegularFile({
        sourcePath: join(
          openProject.packagePath,
          finalTimeline.bindings.srt.relativePath,
        ),
        destinationPath: join(
          input.stagingDirectory,
          sourceSubtitleRelativePath,
        ),
        expectedSha256: finalTimeline.bindings.srt.sha256,
        maximumBytes: maximumEpisodeSrtBytes,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
      const sourceSubtitles = await readBoundedRegularFileUtf8(
        join(input.stagingDirectory, sourceSubtitleRelativePath),
        maximumEpisodeSrtBytes,
        { requireSingleLink: true },
      );
      const renderedSubtitles = renderPunctuationFreeSrt(sourceSubtitles);
      if (
        Buffer.byteLength(renderedSubtitles, "utf8") > maximumEpisodeSrtBytes
      ) {
        throw renderInputsMissingProblem();
      }
      await atomicWriteFile(
        join(input.stagingDirectory, subtitleRelativePath),
        renderedSubtitles,
      );
      renderedSubtitleSha256 = sha256(renderedSubtitles);
      for (const [index, shot] of finalTimeline.shots.entries()) {
        const extension = candidateImageExtension(shot.selectedImage.mediaType);
        const stagedRelativePath = `shots/shot-${String(index + 1).padStart(5, "0")}.${extension}`;
        await copyBoundedRegularFile({
          sourcePath: join(
            openProject.packagePath,
            shot.selectedImage.relativePath,
          ),
          destinationPath: join(input.stagingDirectory, stagedRelativePath),
          expectedSha256: shot.selectedImage.sha256,
          expectedBytes: shot.selectedImage.bytes,
          maximumBytes: RENDER_CONTRACT_LIMITS.selectedImageBytes,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
      }
    } catch (error) {
      throw asEpisodeRenderInputProblem(error);
    }
    await assertRenderStagingRootIdentity(
      input.stagingDirectory,
      rootMetadata.dev,
      rootMetadata.ino,
    );
    await this.assertPreparedEpisodeRenderAuthority(input.prepared);
    if (renderedSubtitleSha256 === null) {
      throw renderInputsMissingProblem();
    }

    const shots = await Promise.all(
      finalTimeline.shots.map(async (shot, index) => {
        const extension = candidateImageExtension(shot.selectedImage.mediaType);
        return {
          shotId: shot.shotId,
          inputIdentity: await renderShotInputSha256({
            shot,
            fps: finalTimeline.fps,
            width: finalTimeline.width,
            height: finalTimeline.height,
            adapterFingerprintSha256: input.adapterFingerprintSha256,
            renderConfigurationSha256: input.renderConfigurationSha256,
          }),
          startFrame: shot.startFrame,
          endFrame: shot.endFrame,
          image: {
            relativePath: `shots/shot-${String(index + 1).padStart(5, "0")}.${extension}`,
            sha256: shot.selectedImage.sha256,
            mediaType: shot.selectedImage.mediaType,
            width: shot.selectedImage.width,
            height: shot.selectedImage.height,
          },
          motion: structuredClone(shot.motion),
        };
      }),
    );
    const inputHashes: DagVideoRenderInputHashes = {
      final_timeline_sha256: input.prepared.finalTimeline.sha256,
      render_configuration_sha256: input.renderConfigurationSha256,
      render_adapter_sha256: input.adapterFingerprintSha256,
    };
    const previousRenderManifest = await this.readCurrentEpisodeRenderManifest(
      openProject,
      episode,
      input.prepared.finalTimeline,
    );
    const retainedRenderOutputs =
      input.target === "final" && previousRenderManifest !== null
        ? await this.readRetainedEpisodePreviewMetadata(
            openProject,
            episode,
            previousRenderManifest.document,
            input.adapterFingerprintSha256,
            input.renderConfigurationSha256,
          )
        : [];
    const reusable = await this.stageReusableEpisodeRenderIntermediates({
      openProject,
      episode,
      finalTimeline: input.prepared.finalTimeline,
      inputHashes,
      shots,
      stagingDirectory: input.stagingDirectory,
      previousRenderManifest: previousRenderManifest?.document ?? null,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    await assertRenderStagingRootIdentity(
      input.stagingDirectory,
      rootMetadata.dev,
      rootMetadata.ino,
    );
    await this.assertStoredFinalTimelineAuthority(
      openProject,
      episode,
      input.prepared.finalTimeline,
    );
    const checkpoint: DagVideoRenderCheckpoint = {
      schemaVersion: 1,
      baselineProjectRevision: openProject.revision,
      target: input.target,
      completedShotIntermediates: reusable.checkpointItems,
    };
    return {
      projectId: openProject.manifest.id,
      sourceId: episode.sourceId,
      episodeId: episode.id,
      projectRevision: openProject.revision,
      timelineRevision: episode.timelineRevision,
      target: input.target,
      finalTimeline: input.prepared.finalTimeline,
      adapterFingerprintSha256: input.adapterFingerprintSha256,
      renderConfigurationSha256: input.renderConfigurationSha256,
      renderManifestRevision:
        previousRenderManifest === null
          ? 1
          : previousRenderManifest.document.revision + 1,
      retainedRenderOutputs,
      inputHashes,
      checkpoint,
      request: {
        kind: input.target,
        stagingDirectory: input.stagingDirectory,
        outputRelativePath:
          input.target === "preview" ? "preview.mp4" : "final.mp4",
        fps: 30,
        primaryAspectRatio: finalTimeline.primaryAspectRatio,
        width: finalTimeline.width,
        height: finalTimeline.height,
        durationFrames: finalTimeline.durationFrames,
        audio: {
          relativePath: audioRelativePath,
          sha256: audioBinding.sha256,
          mediaType: isNarrationMasterAudioBinding(audioBinding)
            ? audioBinding.mediaType
            : "audio/wav",
        },
        subtitles: {
          relativePath: subtitleRelativePath,
          sha256: renderedSubtitleSha256,
        },
        shots,
        reusableIntermediates: reusable.artifacts,
      },
      warning: input.prepared.warning,
    };
  }

  async beginEpisodeVideoRender(
    staged: StagedEpisodeVideoRender,
  ): Promise<void> {
    const { openProject, episode } =
      await this.assertStagedEpisodeRenderAuthority(staged);
    await this.dagStateStore.reconcileEpisodeVideoRenderNode(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      staged.inputHashes,
      [],
    );
    await this.dagStateStore.markEpisodeVideoRenderRunning(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      staged.inputHashes,
      staged.checkpoint,
    );
  }

  async persistEpisodeRenderIntermediate(
    staged: StagedEpisodeVideoRender,
    artifact: Readonly<RenderIntermediate>,
  ): Promise<RenderIntermediate> {
    const { openProject, episode } =
      await this.assertStagedEpisodeRenderAuthority(staged);
    const shotIndex = staged.request.shots.findIndex(
      ({ shotId }) => shotId === artifact.shotId,
    );
    const shot = staged.request.shots[shotIndex];
    const expectedRelativePath =
      shot === undefined
        ? ""
        : renderAdapterIntermediateRelativePath(shotIndex, shot.inputIdentity);
    if (
      artifact.kind !== "shot" ||
      shot === undefined ||
      artifact.inputIdentity !== shot.inputIdentity ||
      artifact.relativePath !== expectedRelativePath ||
      artifact.mediaType !== "video/mp4" ||
      artifact.width !== staged.finalTimeline.document.width ||
      artifact.height !== staged.finalTimeline.document.height ||
      artifact.fps !== 30 ||
      artifact.durationFrames !== shot.endFrame - shot.startFrame ||
      artifact.videoCodec !== "h264" ||
      !Number.isSafeInteger(artifact.bytes) ||
      artifact.bytes < 1 ||
      artifact.bytes > RENDER_CONTRACT_LIMITS.intermediateBytes ||
      !isRenderSha256(artifact.sha256)
    ) {
      throw new ProductionProblem(
        "render.intermediate_invalid",
        "渲染中间片段无效，请重试。",
        { retryable: true },
      );
    }
    const destinationRelativePath =
      `episodes/${episode.id}/renders/intermediates/` +
      `${artifact.shotId}.${artifact.inputIdentity}.mp4`;
    try {
      await publishContentAddressedRenderFile({
        packagePath: openProject.packagePath,
        sourcePath: join(
          staged.request.stagingDirectory,
          artifact.relativePath,
        ),
        shotId: artifact.shotId,
        destinationRelativePath,
        expectedSha256: artifact.sha256,
        expectedBytes: artifact.bytes,
        maximumBytes: RENDER_CONTRACT_LIMITS.intermediateBytes,
        boundary: this.fileSystemBoundary,
      });
      await this.assertStagedEpisodeRenderAuthority(staged);
      const completed = [
        ...staged.checkpoint.completedShotIntermediates.filter(
          ({ shotId }) => shotId !== artifact.shotId,
        ),
        {
          shotId: artifact.shotId,
          artifactId: `artifact_render_intermediate_${artifact.sha256}`,
          sha256: artifact.sha256,
        },
      ].sort((left, right) => compareCodeUnits(left.shotId, right.shotId));
      const checkpoint: DagVideoRenderCheckpoint = {
        ...staged.checkpoint,
        completedShotIntermediates: completed,
      };
      if (JSON.stringify(checkpoint) !== JSON.stringify(staged.checkpoint)) {
        await this.dagStateStore.updateEpisodeVideoRenderCheckpoint(
          openProject.packagePath,
          openProject.manifest.id,
          episode.sourceId,
          episode.id,
          staged.inputHashes,
          checkpoint,
        );
        staged.checkpoint = checkpoint;
      }
    } catch (error) {
      if (error instanceof ProductionProblem) throw error;
      throw new ProductionProblem(
        "render.intermediate_save_failed",
        "渲染中间片段无法保存，请重试。",
        { cause: error, retryable: true },
      );
    }
    return { ...artifact };
  }

  async publishEpisodeVideoRender(input: {
    staged: StagedEpisodeVideoRender;
    output: Readonly<RenderOutput>;
  }): Promise<StoredEpisodeRenderState> {
    const { staged, output } = input;
    const { openProject, episode } =
      await this.assertStagedEpisodeRenderAuthority(staged);
    assertEpisodeRenderOutput(staged, output);
    for (const intermediate of output.intermediates) {
      await this.persistEpisodeRenderIntermediate(staged, intermediate);
    }
    if (
      staged.checkpoint.completedShotIntermediates.length !==
      staged.finalTimeline.document.shots.length
    ) {
      throw new ProductionProblem(
        "render.intermediate_invalid",
        "渲染中间片段不完整，请重试。",
        { retryable: true },
      );
    }
    const currentRenderManifest =
      staged.target === "final" && staged.retainedRenderOutputs.length > 0
        ? await this.readCurrentEpisodeRenderManifest(
            openProject,
            episode,
            staged.finalTimeline,
          )
        : null;
    const retainedRenderOutputs =
      currentRenderManifest === null
        ? []
        : await this.readRetainedEpisodePreviewMetadata(
            openProject,
            episode,
            currentRenderManifest.document,
            staged.adapterFingerprintSha256,
            staged.renderConfigurationSha256,
          );
    const manifest = await buildRenderManifestDocument({
      revision: staged.renderManifestRevision,
      finalTimeline: staged.finalTimeline,
      adapterFingerprintSha256: staged.adapterFingerprintSha256,
      renderConfigurationSha256: staged.renderConfigurationSha256,
      intermediates: output.intermediates.map((intermediate) => ({
        shotId: intermediate.shotId,
        sha256: intermediate.sha256,
        bytes: intermediate.bytes,
        frameCount: intermediate.durationFrames,
        fps: intermediate.fps,
        width: intermediate.width as 1_440 | 2_560,
        height: intermediate.height as 1_440 | 2_560,
        videoCodec: intermediate.videoCodec,
      })),
      outputs: [...retainedRenderOutputs, renderOutputMetadata(output)],
    });
    const serializedManifest = serializeBoundedEpisodeAgentDocument(
      manifest,
      maximumRenderManifestBytes,
      "render.manifest_resource_limit",
    );
    const manifestSha256 = sha256(serializedManifest);
    const manifestRelativePath =
      `episodes/${episode.id}/renders/` +
      `render-manifest.${manifestSha256}.json`;
    const outputRelativePath = `episodes/${episode.id}/renders/${staged.target}.mp4`;
    const outputs: DagArtifactOutput[] = [
      ...retainedRenderOutputs.map((retained): DagArtifactOutput => ({
        name: retained.kind === "preview" ? "preview_mp4" : "final_mp4",
        artifactId: `artifact_${retained.kind}_mp4_${retained.sha256}`,
        sha256: retained.sha256,
      })),
      {
        name: staged.target === "preview" ? "preview_mp4" : "final_mp4",
        artifactId: `artifact_${staged.target}_mp4_${output.sha256}`,
        sha256: output.sha256,
      },
      {
        name: "render_manifest",
        artifactId: `artifact_render_manifest_${manifestSha256}`,
        sha256: manifestSha256,
      },
    ];
    try {
      await createOrVerifyProjectStorageFile(
        openProject.packagePath,
        manifestRelativePath,
        serializedManifest,
        maximumRenderManifestBytes,
        "render_manifest",
        this.fileSystemBoundary,
      );
      await atomicPublishRenderOutput({
        packagePath: openProject.packagePath,
        sourcePath: join(
          staged.request.stagingDirectory,
          staged.request.outputRelativePath,
        ),
        destinationRelativePath: outputRelativePath,
        expectedSha256: output.sha256,
        expectedBytes: output.bytes,
        maximumBytes: RENDER_CONTRACT_LIMITS.outputBytes,
        onPublished: async () => {
          await this.assertStagedEpisodeRenderAuthority(staged);
          if (staged.target === "preview") {
            await this.dagStateStore.markEpisodeVideoPreviewReady(
              openProject.packagePath,
              openProject.manifest.id,
              episode.sourceId,
              episode.id,
              staged.inputHashes,
              outputs,
            );
          } else {
            await this.dagStateStore.markEpisodeVideoRenderSucceeded(
              openProject.packagePath,
              openProject.manifest.id,
              episode.sourceId,
              episode.id,
              staged.inputHashes,
              outputs,
            );
          }
        },
      });
    } catch (error) {
      if (error instanceof ProductionProblem) throw error;
      throw asProjectProblem("render.output_save_failed", error);
    }
    return this.inspectEpisodeRender(episode.id);
  }

  async failEpisodeVideoRender(
    staged: StagedEpisodeVideoRender,
    problem: { code: string; retryable: boolean },
  ): Promise<void> {
    const { openProject, episode } =
      await this.inspectStagedEpisodeRenderTerminalContext(staged);
    await this.dagStateStore.markEpisodeVideoRenderFailed(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      staged.inputHashes,
      {
        code: /^render\.[a-z0-9_.-]{1,120}$/u.test(problem.code)
          ? problem.code
          : "render.failed",
        messageKey: "render.failed",
        severity: "error",
        retryable: problem.retryable,
      },
    );
  }

  async cancelEpisodeVideoRender(
    staged: StagedEpisodeVideoRender,
  ): Promise<void> {
    const { openProject, episode } =
      await this.inspectStagedEpisodeRenderTerminalContext(staged);
    await this.dagStateStore.markEpisodeVideoRenderCancelled(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      staged.inputHashes,
      {
        code: "render.cancelled",
        messageKey: "render.cancelled",
        severity: "error",
        retryable: true,
      },
    );
  }

  async reconcileEpisodeRenderRuntimeAuthority(input: {
    episodeId: string;
    expectedFinalTimelineSha256: string;
    adapterFingerprintSha256: string;
    renderConfigurationSha256: string;
  }): Promise<boolean> {
    assertSha256Value(
      input.expectedFinalTimelineSha256,
      "render.authority_changed",
    );
    assertSha256Value(input.adapterFingerprintSha256, "render.adapter_invalid");
    assertSha256Value(
      input.renderConfigurationSha256,
      "render.configuration_invalid",
    );
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, input.episodeId);
    const dag = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const finalTimeline = await this.readCurrentEpisodeFinalTimeline(
      openProject,
      episode,
      dag,
    );
    if (
      finalTimeline === null ||
      finalTimeline.sha256 !== input.expectedFinalTimelineSha256
    ) {
      throw new ProductionProblem(
        "render.authority_changed",
        "成片依据已更新。请重试。",
        { retryable: true },
      );
    }
    const renderNode = dag.nodes.find(
      ({ type, scope }) =>
        type === "video.render" && scope.episodeId === episode.id,
    );
    const expectedInputHashes: DagVideoRenderInputHashes = {
      final_timeline_sha256: finalTimeline.sha256,
      render_configuration_sha256: input.renderConfigurationSha256,
      render_adapter_sha256: input.adapterFingerprintSha256,
    };
    if (
      renderNode?.inputHashes.final_timeline_sha256 ===
        expectedInputHashes.final_timeline_sha256 &&
      renderNode.inputHashes.render_configuration_sha256 ===
        expectedInputHashes.render_configuration_sha256 &&
      renderNode.inputHashes.render_adapter_sha256 ===
        expectedInputHashes.render_adapter_sha256
    ) {
      return false;
    }
    await this.dagStateStore.reconcileEpisodeVideoRenderNode(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      expectedInputHashes,
      [],
    );
    return true;
  }

  async inspectEpisodeRender(
    episodeId: string,
  ): Promise<StoredEpisodeRenderState> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    const dag = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const finalTimeline = await this.readCurrentEpisodeFinalTimeline(
      openProject,
      episode,
      dag,
    );
    const renderNode = dag.nodes.find(
      ({ type, scope }) =>
        type === "video.render" && scope.episodeId === episode.id,
    );
    const manifest =
      finalTimeline === null
        ? null
        : await this.readCurrentEpisodeRenderManifest(
            openProject,
            episode,
            finalTimeline,
            dag,
          );
    const outputs = await inspectStoredEpisodeRenderOutputs(
      openProject.packagePath,
      episode.id,
      renderNode,
      manifest?.document ?? null,
    );
    return {
      projectRevision: openProject.revision,
      timelineRevision: episode.timelineRevision,
      episodeId: episode.id,
      status:
        renderNode === undefined || renderNode.status === "pending"
          ? finalTimeline === null
            ? "not_started"
            : "ready"
          : renderNode.status === "succeeded"
            ? "complete"
            : renderNode.status === "stale" ||
                renderNode.status === "waiting_for_user" ||
                renderNode.status === "skipped"
              ? "ready"
              : renderNode.status,
      activeTarget:
        renderNode?.status !== "running" || renderNode.checkpoint === undefined
          ? null
          : (renderNode.checkpoint as DagVideoRenderCheckpoint).target,
      retryTarget:
        (renderNode?.status !== "failed" &&
          renderNode?.status !== "cancelled") ||
        renderNode.checkpoint === undefined
          ? null
          : (renderNode.checkpoint as DagVideoRenderCheckpoint).target,
      completedShotCount:
        renderNode?.checkpoint === undefined
          ? 0
          : (renderNode.checkpoint as DagVideoRenderCheckpoint)
              .completedShotIntermediates.length,
      finalTimeline,
      preview: outputs.preview,
      final: outputs.final,
      problem:
        renderNode?.problem === undefined
          ? null
          : {
              code: renderNode.problem.code,
              retryable: renderNode.problem.retryable,
            },
      warning: renderWarningFor(episode.manualPaddingFrames),
    };
  }

  async inspectEpisodeRenderMedia(
    episodeId: string,
    kind: "preview" | "final",
  ): Promise<{
    episodeId: string;
    kind: "preview" | "final";
    projectRevision: string;
    timelineRevision: number;
    renderManifestRevision: number;
    relativePath: string;
    sha256: string;
    bytes: number;
  }> {
    if (kind !== "preview" && kind !== "final") {
      throw new ProductionProblem("render.media_not_found", "成片媒体不存在。");
    }
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    const dag = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const renderNode = dag.nodes.find(
      ({ type, scope }) =>
        type === "video.render" && scope.episodeId === episode.id,
    );
    const namedOutput = renderNode?.outputs.find(
      ({ name }) => name === (kind === "preview" ? "preview_mp4" : "final_mp4"),
    );
    const finalTimeline = await this.readCurrentEpisodeFinalTimeline(
      openProject,
      episode,
      dag,
    );
    if (namedOutput === undefined || finalTimeline === null) {
      throw new ProductionProblem(
        "render.media_not_found",
        kind === "preview" ? "预览尚未生成。" : "成片尚未生成。",
      );
    }
    const manifest = await this.readCurrentEpisodeRenderManifest(
      openProject,
      episode,
      finalTimeline,
      dag,
    );
    const output = manifest?.document.outputs.find(
      (candidate) => candidate.kind === kind,
    );
    if (manifest === null || output === undefined) {
      throw new ProductionProblem(
        "render.media_invalid",
        "成片媒体权威无法验证。请重新渲染。",
        { retryable: true },
      );
    }
    const expectedRelativePath = `episodes/${episode.id}/renders/${kind}.mp4`;
    try {
      if (
        output.relativePath !== expectedRelativePath ||
        output.sha256 !== namedOutput.sha256
      ) {
        throw new Error("render output authority mismatch");
      }
      const verified = await inspectProjectRenderRegularFile(
        openProject.packagePath,
        expectedRelativePath,
        output.sha256,
        RENDER_CONTRACT_LIMITS.outputBytes,
      );
      if (verified.bytes !== output.bytes) {
        throw new Error("render output size mismatch");
      }
      const current = await this.inspectVerifiedProject();
      if (current.revision !== openProject.revision) {
        throw new ProductionProblem(
          "project.revision_stale",
          "项目已更新。请重试。",
          { retryable: true },
        );
      }
      return {
        episodeId: episode.id,
        kind,
        projectRevision: openProject.revision,
        timelineRevision: episode.timelineRevision,
        renderManifestRevision: manifest.document.revision,
        relativePath: output.relativePath,
        sha256: output.sha256,
        bytes: output.bytes,
      };
    } catch (error) {
      if (error instanceof ProductionProblem) throw error;
      throw new ProductionProblem(
        "render.media_invalid",
        "成片媒体已损坏或发生变化。请重新渲染。",
        { cause: error, retryable: true },
      );
    }
  }

  async inspectEpisodeDelivery(
    episodeId: string,
  ): Promise<EpisodeDeliverySnapshot> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    const warning = deliveryWarningFor(episode.manualPaddingFrames);
    let authority: PreparedEpisodeDeliveryAuthority;
    try {
      authority = await this.prepareEpisodeDeliveryAuthority(episode.id);
    } catch (error) {
      if (
        error instanceof ProductionProblem &&
        ["delivery.not_ready", "render.media_not_found"].includes(error.code)
      ) {
        return emptyEpisodeDeliverySnapshot(
          openProject.revision,
          episode,
          "not_ready",
          warning,
          null,
        );
      }
      return emptyEpisodeDeliverySnapshot(
        openProject.revision,
        episode,
        "failed",
        warning,
        { code: "delivery.authority_invalid", retryable: true },
      );
    }
    let manifest: DeliveryManifestDocument | null;
    try {
      await this.assertEpisodeDeliveryFinalMedia(authority);
    } catch (error) {
      const problem = new ProductionProblem(
        "delivery.authority_invalid",
        "成片校验未通过。请重新渲染后再试。",
        { cause: error, retryable: true },
      );
      try {
        await this.markEpisodeDeliveryDagFailed(authority, problem);
      } catch {
        return emptyEpisodeDeliverySnapshot(
          authority.openProject.revision,
          authority.episode,
          "failed",
          warning,
          { code: "delivery.state_failed", retryable: true },
        );
      }
      return emptyEpisodeDeliverySnapshot(
        authority.openProject.revision,
        authority.episode,
        "failed",
        warning,
        { code: "delivery.authority_invalid", retryable: true },
      );
    }
    try {
      manifest = await this.readExistingEpisodeDeliveryManifest(authority);
      if (manifest === null) {
        const failedNode = authority.dag.nodes.find(
          (node) =>
            node.type === "delivery.package" &&
            node.scope.episodeId === authority.episode.id &&
            node.status === "failed",
        );
        if (failedNode?.problem !== undefined) {
          return emptyEpisodeDeliverySnapshot(
            authority.openProject.revision,
            authority.episode,
            "failed",
            warning,
            {
              code: failedNode.problem.code,
              retryable: failedNode.problem.retryable,
            },
          );
        }
        return emptyEpisodeDeliverySnapshot(
          authority.openProject.revision,
          authority.episode,
          "ready",
          warning,
          null,
        );
      }
      if (
        !(await this.deliveryBundleStore.inspectBundle({
          packagePath: authority.openProject.packagePath,
          bundleRelativePath: authority.bundleRelativePath,
          manifest,
        }))
      ) {
        throw new Error("Delivery Bundle files no longer match the manifest.");
      }
      await this.scanExistingEpisodeDeliveryBundle(authority, manifest);
      await this.markEpisodeDeliveryDag(authority, manifest);
    } catch (error) {
      const problem = asEpisodeDeliveryProblem(error);
      const isSecretScanProblem =
        problem.code === "delivery.secret_detected" ||
        problem.code === "delivery.secret_scan_failed";
      const recordedProblem = isSecretScanProblem
        ? problem
        : new ProductionProblem(
            "delivery.bundle_invalid",
            "现有素材包已损坏。请移走后重试。",
            { cause: error, retryable: false },
          );
      try {
        await this.markEpisodeDeliveryDagFailed(authority, recordedProblem);
      } catch {
        return emptyEpisodeDeliverySnapshot(
          authority.openProject.revision,
          authority.episode,
          "failed",
          warning,
          { code: "delivery.state_failed", retryable: true },
        );
      }
      return emptyEpisodeDeliverySnapshot(
        authority.openProject.revision,
        authority.episode,
        "failed",
        warning,
        isSecretScanProblem
          ? {
              code: recordedProblem.code,
              retryable: recordedProblem.retryable === true,
            }
          : { code: "delivery.bundle_invalid", retryable: false },
      );
    }
    return completedEpisodeDeliverySnapshot(
      authority.openProject.revision,
      authority.episode,
      authority.bundleName,
      manifest,
    );
  }

  async inspectDeliveryAuditEntries(): Promise<DeliveryBundleEntry[]> {
    const openProject = await this.inspectVerifiedProject();
    return this.collectDeliveryAuditEntries(openProject);
  }

  async exportEpisodeDelivery(
    input: Readonly<ExportEpisodeDeliveryInput>,
  ): Promise<EpisodeDeliverySnapshot> {
    const authority = await this.prepareEpisodeDeliveryAuthority(
      input.episodeId,
    );
    if (
      authority.openProject.revision !== input.expectedProjectRevision ||
      authority.episode.timelineRevision !== input.expectedTimelineRevision ||
      authority.finalOutput.sha256 !== input.expectedFinalVideoSha256 ||
      (input.expectedRenderManifestRevision !== undefined &&
        authority.renderManifest.document.revision !==
          input.expectedRenderManifestRevision)
    ) {
      throw new ProductionProblem(
        "delivery.authority_changed",
        "交付内容已更新。请重新载入后再试。",
        { retryable: true },
      );
    }
    try {
      await this.assertEpisodeDeliveryFinalMedia(authority);
      let existing: DeliveryManifestDocument | null;
      try {
        existing = await this.readExistingEpisodeDeliveryManifest(authority);
      } catch (error) {
        throw asEpisodeDeliveryProblem(error);
      }
      if (existing !== null) {
        if (
          !(await this.deliveryBundleStore.inspectBundle({
            packagePath: authority.openProject.packagePath,
            bundleRelativePath: authority.bundleRelativePath,
            manifest: existing,
          }))
        ) {
          throw new ProductionProblem(
            "delivery.bundle_invalid",
            "现有素材包已损坏。请移走后重试。",
            { retryable: false },
          );
        }
        await this.scanExistingEpisodeDeliveryBundle(authority, existing);
        await this.markEpisodeDeliveryDag(authority, existing);
        return completedEpisodeDeliverySnapshot(
          authority.openProject.revision,
          authority.episode,
          authority.bundleName,
          existing,
        );
      }

      let entries: DeliveryBundleEntry[];
      try {
        const deliverySecretScanner = this.requireDeliverySecretScanner();
        entries = await this.buildEpisodeDeliveryEntries(authority);
        await deliverySecretScanner.scan(
          deliverySecretScanFilesForEntries(entries),
        );
      } catch (error) {
        throw asEpisodeDeliveryProblem(error);
      }
      const now = new Date().toISOString();
      const files = entries.map(({ file }) => file);
      const candidateManifest =
        await this.readEpisodeCandidateManifestForSelectionAuthority(
          authority.openProject,
          authority.episode,
        );
      const warnings: DeliveryManifestWarning[] = [
        ...(authority.episode.manualPaddingFrames > 0
          ? [
              {
                code: "manual_padding_required" as const,
                messageKey: "delivery.warning.manualPadding" as const,
                blocking: false as const,
                valueFrames: authority.episode.manualPaddingFrames,
              },
            ]
          : []),
        ...(candidateManifest.document.shots.some(
          ({ candidates }) => candidates.length < 4,
        )
          ? [
              {
                code: "missing_optional_candidate" as const,
                messageKey:
                  "delivery.warning.missingOptionalCandidate" as const,
                blocking: false as const,
              },
            ]
          : []),
      ];
      const manifest = assertValidDeliveryManifestDocument({
        schemaVersion: 1,
        bundleId: authority.bundleId,
        projectId: authority.openProject.manifest.id,
        episodeId: authority.episode.id,
        createdAt: now,
        primaryAspectRatio: authority.openProject.manifest.primaryAspectRatio,
        width: authority.finalTimeline.document.width,
        height: authority.finalTimeline.document.height,
        fps: 30,
        durationFrames: authority.finalTimeline.document.durationFrames,
        files,
        warnings,
        verification: {
          schemasValid: true,
          filesPresent: true,
          videoPlayable: true,
          videoPropertiesMatch: true,
          secretsScanPassed: true,
          checkedAt: now,
        },
      });
      assertDeliveryValueContainsNoSecrets(manifest);
      if (containsHighConfidenceSecret(JSON.stringify(manifest))) {
        throw deliverySecretDetectedProblem();
      }
      try {
        await this.deliveryBundleStore.exportBundle({
          packagePath: authority.openProject.packagePath,
          bundleRelativePath: authority.bundleRelativePath,
          manifest,
          entries,
        });
        if (
          !(await this.deliveryBundleStore.inspectBundle({
            packagePath: authority.openProject.packagePath,
            bundleRelativePath: authority.bundleRelativePath,
            manifest,
          }))
        ) {
          throw new Error("Published Delivery Bundle could not be verified.");
        }
        await this.markEpisodeDeliveryDag(authority, manifest);
      } catch (error) {
        throw asEpisodeDeliveryProblem(error);
      }
      return completedEpisodeDeliverySnapshot(
        authority.openProject.revision,
        authority.episode,
        authority.bundleName,
        manifest,
      );
    } catch (error) {
      const problem = asEpisodeDeliveryProblem(error);
      try {
        await this.markEpisodeDeliveryDagFailed(authority, problem);
      } catch (stateError) {
        throw new ProductionProblem(
          "delivery.state_failed",
          "导出失败，且恢复状态未能保存。请重新打开项目后再试。",
          {
            cause: new AggregateError([problem, stateError]),
            retryable: true,
          },
        );
      }
      throw problem;
    }
  }

  private async prepareEpisodeDeliveryAuthority(
    episodeId: string,
  ): Promise<PreparedEpisodeDeliveryAuthority> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    const dag = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const finalTimeline = await this.readCurrentEpisodeFinalTimeline(
      openProject,
      episode,
      dag,
    );
    if (finalTimeline === null) {
      throw new ProductionProblem("delivery.not_ready", "请先渲染成片。", {
        retryable: true,
      });
    }
    const renderManifest = await this.readCurrentEpisodeRenderManifest(
      openProject,
      episode,
      finalTimeline,
      dag,
    );
    const final = renderManifest?.document.outputs.find(
      ({ kind }) => kind === "final",
    );
    if (renderManifest === null || final === undefined) {
      throw new ProductionProblem("delivery.not_ready", "请先渲染成片。", {
        retryable: true,
      });
    }
    const id = deliveryBundleId({
      projectId: openProject.manifest.id,
      episodeId: episode.id,
      finalTimelineSha256: finalTimeline.sha256,
      renderManifestSha256: renderManifest.sha256,
      finalVideoSha256: final.sha256,
      deliveryContractSha256: DELIVERY_CONTRACT_SHA256,
    });
    const bundleName = episodeDeliveryBundleName(episode, id);
    return {
      openProject,
      episode,
      dag,
      finalTimeline,
      renderManifest,
      finalOutput: {
        kind: "final",
        relativePath: final.relativePath,
        sha256: final.sha256,
        bytes: final.bytes,
        frameCount: final.frameCount,
        width: final.width,
        height: final.height,
        fps: final.fps,
      },
      bundleId: id,
      bundleName,
      bundleRelativePath: `delivery/${bundleName}`,
    };
  }

  private async assertEpisodeDeliveryFinalMedia(
    authority: Readonly<PreparedEpisodeDeliveryAuthority>,
  ): Promise<void> {
    const media = await this.inspectEpisodeRenderMedia(
      authority.episode.id,
      "final",
    );
    const final = authority.renderManifest.document.outputs.find(
      ({ kind }) => kind === "final",
    );
    if (
      final === undefined ||
      media.projectRevision !== authority.openProject.revision ||
      media.timelineRevision !== authority.episode.timelineRevision ||
      media.renderManifestRevision !==
        authority.renderManifest.document.revision ||
      media.sha256 !== authority.finalOutput.sha256 ||
      media.bytes !== authority.finalOutput.bytes ||
      final.frameCount !== authority.finalTimeline.document.durationFrames ||
      final.width !== authority.finalTimeline.document.width ||
      final.height !== authority.finalTimeline.document.height ||
      final.fps !== 30 ||
      !final.audio.present ||
      !final.subtitles.present
    ) {
      throw new ProductionProblem(
        "delivery.authority_invalid",
        "成片校验未通过。请重新渲染后再试。",
        { retryable: true },
      );
    }
    if (this.deliveryVideoVerifier === undefined) {
      throw new ProductionProblem(
        "delivery.video_verification_failed",
        "无法验证成片是否可播放。请重新载入后再试。",
        { retryable: true },
      );
    }
    let openedMedia: OpenedVerifiedProjectRenderFile | null = null;
    try {
      openedMedia = await openVerifiedProjectRenderRegularFile(
        authority.openProject.packagePath,
        media.relativePath,
        media.sha256,
        RENDER_CONTRACT_LIMITS.outputBytes,
      );
      if (openedMedia.bytes !== media.bytes) {
        throw new Error(
          "final media size changed before delivery verification",
        );
      }
      await this.deliveryVideoVerifier.verifyOutput({
        fileDescriptor: openedMedia.handle.fd,
        width: authority.finalTimeline.document.width,
        height: authority.finalTimeline.document.height,
        fps: 30,
        durationFrames: authority.finalTimeline.document.durationFrames,
      });
      const verifiedAgain = await inspectOpenedBgmAudioFile(
        openedMedia.handle,
        RENDER_CONTRACT_LIMITS.outputBytes,
        {
          purpose: "published_audio",
          boundary: {},
          requireSingleLink: true,
          expectedIdentity: openedMedia.identity,
        },
      );
      if (
        verifiedAgain.sha256 !== media.sha256 ||
        verifiedAgain.byteLength !== media.bytes
      ) {
        throw new Error("final media changed during delivery verification");
      }
      await assertStorageDirectoryIdentities(openedMedia.directoryIdentities);
      await assertBgmAudioPathIdentity(
        openedMedia.absolutePath,
        openedMedia.identity,
        true,
      );
    } catch (error) {
      if (
        error instanceof ProductionProblem &&
        error.code === "delivery.video_verification_failed"
      ) {
        throw error;
      }
      throw new ProductionProblem(
        "delivery.video_verification_failed",
        "成片无法播放或参数不一致。请重新渲染后再试。",
        { cause: error, retryable: true },
      );
    } finally {
      await openedMedia?.handle.close();
    }
  }

  private async readExistingEpisodeDeliveryManifest(
    authority: Readonly<PreparedEpisodeDeliveryAuthority>,
  ): Promise<DeliveryManifestDocument | null> {
    const relativePath = `${authority.bundleRelativePath}/${DELIVERY_MANIFEST_FILENAME}`;
    let serialized: string;
    try {
      serialized = await readBoundedRegularFileUtf8(
        join(authority.openProject.packagePath, relativePath),
        maximumDeliveryManifestBytes,
        { requireSingleLink: true },
      );
    } catch (error) {
      if (
        error instanceof BoundedRegularFileProblem &&
        error.reason === "missing"
      ) {
        return null;
      }
      throw error;
    }
    const manifest = assertValidDeliveryManifestDocument(
      JSON.parse(serialized) as unknown,
    );
    if (
      manifest.bundleId !== authority.bundleId ||
      manifest.projectId !== authority.openProject.manifest.id ||
      manifest.episodeId !== authority.episode.id ||
      manifest.primaryAspectRatio !==
        authority.openProject.manifest.primaryAspectRatio ||
      manifest.width !== authority.finalTimeline.document.width ||
      manifest.height !== authority.finalTimeline.document.height ||
      manifest.durationFrames !==
        authority.finalTimeline.document.durationFrames
    ) {
      throw new ProductionProblem(
        "delivery.bundle_invalid",
        "现有素材包与当前成片不一致。",
        { retryable: false },
      );
    }
    const manualPaddingWarning = manifest.warnings.find(
      (warning) => warning.code === "manual_padding_required",
    );
    if (
      (authority.episode.manualPaddingFrames > 0 &&
        (manualPaddingWarning?.code !== "manual_padding_required" ||
          manualPaddingWarning.valueFrames !==
            authority.episode.manualPaddingFrames)) ||
      (authority.episode.manualPaddingFrames === 0 &&
        manualPaddingWarning !== undefined)
    ) {
      throw new ProductionProblem(
        "delivery.bundle_invalid",
        "现有素材包的时长缺口提示与当前分集不一致。",
        { retryable: false },
      );
    }
    await this.assertExistingEpisodeDeliveryInventory(authority, manifest);
    return manifest;
  }

  private async scanExistingEpisodeDeliveryBundle(
    authority: Readonly<PreparedEpisodeDeliveryAuthority>,
    manifest: Readonly<DeliveryManifestDocument>,
  ): Promise<void> {
    const manifestRelativePath = `${authority.bundleRelativePath}/${DELIVERY_MANIFEST_FILENAME}`;
    await assertDeliveryTextContainsNoSecrets(
      authority.openProject.packagePath,
      manifestRelativePath,
      maximumDeliveryManifestBytes,
      "application/json",
    );
    for (const file of manifest.files) {
      if (!isDeliveryTextScanMediaType(file.mediaType)) continue;
      await assertDeliveryTextContainsNoSecrets(
        authority.openProject.packagePath,
        `${authority.bundleRelativePath}/${file.relativePath}`,
        Math.min(file.bytes, maximumDeliveryTextScanBytes),
        file.mediaType,
      );
    }

    const deliverySecretScanner = this.requireDeliverySecretScanner();
    let serialized: string;
    try {
      serialized = await readBoundedRegularFileUtf8(
        join(authority.openProject.packagePath, manifestRelativePath),
        maximumDeliveryManifestBytes,
        { requireSingleLink: true },
      );
    } catch (error) {
      throw new DeliverySecretScanProblem("delivery.secret_scan_failed", true, {
        cause: error,
      });
    }
    const descriptors: DeliverySecretScanFileDescriptor[] = [
      {
        relativePath: manifestRelativePath,
        bytes: Buffer.byteLength(serialized, "utf8"),
        sha256: sha256(serialized),
      },
      ...manifest.files.map((file) => ({
        relativePath: `${authority.bundleRelativePath}/${file.relativePath}`,
        bytes: file.bytes,
        sha256: file.sha256,
      })),
    ];
    await deliverySecretScanner.scan(descriptors);
  }

  private requireDeliverySecretScanner(): DeliverySecretScanner {
    if (this.deliverySecretScanner === undefined) {
      throw new DeliverySecretScanProblem("delivery.secret_scan_failed", true);
    }
    return this.deliverySecretScanner;
  }

  private async assertExistingEpisodeDeliveryInventory(
    authority: Readonly<PreparedEpisodeDeliveryAuthority>,
    manifest: Readonly<DeliveryManifestDocument>,
  ): Promise<void> {
    const expectedEntries = await this.buildEpisodeDeliveryEntries(authority, {
      includeAuditSnapshots: false,
    });
    const expectedFilesByPath = new Map(
      expectedEntries.map(({ file }) => [file.relativePath, file]),
    );
    const auditSnapshotsByPath = new Map<
      string,
      Pick<DeliveryManifestFile, "role" | "relativePath" | "mediaType">
    >([
      [
        "audit/dag-state.json",
        {
          role: "dag_snapshot",
          relativePath: "audit/dag-state.json",
          mediaType: "application/json",
        },
      ],
      [
        "audit/production.jsonl",
        {
          role: "production_log",
          relativePath: "audit/production.jsonl",
          mediaType: "application/x-ndjson",
        },
      ],
    ]);
    if (
      manifest.files.length !==
      expectedFilesByPath.size + auditSnapshotsByPath.size
    ) {
      throw episodeDeliveryInventoryInvalidProblem();
    }
    for (const observed of manifest.files) {
      const expected = expectedFilesByPath.get(observed.relativePath);
      if (expected !== undefined) {
        if (!sameEpisodeDeliveryManifestFile(observed, expected)) {
          throw episodeDeliveryInventoryInvalidProblem();
        }
        expectedFilesByPath.delete(observed.relativePath);
        continue;
      }
      const snapshot = auditSnapshotsByPath.get(observed.relativePath);
      if (
        snapshot === undefined ||
        observed.role !== snapshot.role ||
        observed.mediaType !== snapshot.mediaType
      ) {
        throw episodeDeliveryInventoryInvalidProblem();
      }
      auditSnapshotsByPath.delete(observed.relativePath);
    }
    if (expectedFilesByPath.size > 0 || auditSnapshotsByPath.size > 0) {
      throw episodeDeliveryInventoryInvalidProblem();
    }
  }

  private async markEpisodeDeliveryDag(
    authority: Readonly<PreparedEpisodeDeliveryAuthority>,
    manifest: Readonly<DeliveryManifestDocument>,
  ): Promise<void> {
    const inputHashes: DagDeliveryInputHashes = {
      final_video_sha256: authority.finalOutput.sha256,
      render_manifest_sha256: authority.renderManifest.sha256,
      delivery_contract_sha256: DELIVERY_CONTRACT_SHA256,
    };
    const canonicalManifest: DeliveryManifestDocument = {
      ...manifest,
      files: [...manifest.files].sort((left, right) =>
        compareCodeUnits(left.relativePath, right.relativePath),
      ),
    };
    const manifestSha256 = sha256(
      `${JSON.stringify(canonicalManifest, null, 2)}\n`,
    );
    await this.dagStateStore.markEpisodeDeliverySucceeded(
      authority.openProject.packagePath,
      authority.openProject.manifest.id,
      authority.episode.sourceId,
      authority.episode.id,
      inputHashes,
      [
        {
          name: "delivery_bundle",
          artifactId: `artifact_${authority.bundleId}`,
          sha256: authority.bundleId.slice("delivery_".length),
        },
        {
          name: "delivery_manifest",
          artifactId:
            `artifact_delivery_manifest_` +
            authority.bundleId.slice("delivery_".length, 25),
          sha256: manifestSha256,
        },
      ],
    );
  }

  private async markEpisodeDeliveryDagFailed(
    authority: Readonly<PreparedEpisodeDeliveryAuthority>,
    problem: Readonly<ProductionProblem>,
  ): Promise<void> {
    const inputHashes: DagDeliveryInputHashes = {
      final_video_sha256: authority.finalOutput.sha256,
      render_manifest_sha256: authority.renderManifest.sha256,
      delivery_contract_sha256: DELIVERY_CONTRACT_SHA256,
    };
    await this.dagStateStore.markEpisodeDeliveryFailed(
      authority.openProject.packagePath,
      authority.openProject.manifest.id,
      authority.episode.sourceId,
      authority.episode.id,
      inputHashes,
      {
        code: problem.code.startsWith("delivery.")
          ? problem.code
          : "delivery.export_failed",
        messageKey: "delivery.failed",
        severity: "error",
        retryable: problem.retryable !== false,
      },
    );
  }

  private async buildEpisodeDeliveryEntries(
    authority: Readonly<PreparedEpisodeDeliveryAuthority>,
    options: Readonly<{ includeAuditSnapshots?: boolean }> = {},
  ): Promise<DeliveryBundleEntry[]> {
    const { openProject, episode } = authority;
    const source = findSourceReference(openProject.manifest, episode.sourceId);
    const [
      timelineBundle,
      narration,
      bgm,
      storyboard,
      promptManifest,
      selection,
      characterCatalog,
      runs,
      _agentProfiles,
    ] = await Promise.all([
      this.episodeTimelineStore.readEpisodeBundle(
        openProject.packagePath,
        episode,
      ),
      this.inspectNarrationState(source.id),
      this.inspectEpisodeBgmState(episode.id),
      this.readEpisodeStoryboard(episode.id),
      this.readEpisodePromptManifest(episode.id),
      this.inspectEpisodeCandidateSelectionAuthority(
        episode.id,
        openProject.revision,
        episode.candidateManifest?.revision ?? -1,
      ),
      this.readCharacterDesignCatalog(source.id),
      this.agentRunStore.inspectAll(
        openProject.packagePath,
        openProject.manifest.id,
      ),
      this.inspectAgentProfiles(),
    ]);
    await this.assertEpisodeTimelineBundleAuthority(
      openProject,
      timelineBundle,
    );
    const master = narration.master;
    const beatMap = bgm.beatMap;
    const roughMix = bgm.roughMix;
    const narrationLed = beatMap !== null && isNarrationLedBeatMap(beatMap);
    if (
      master === null ||
      source.narrationMasterPath === undefined ||
      source.narrationMasterSha256 === undefined ||
      beatMap === null ||
      (!narrationLed && roughMix === null) ||
      storyboard === null ||
      promptManifest === null ||
      selection.selectionManifest === null
    ) {
      throw new ProductionProblem(
        "delivery.inputs_missing",
        "交付材料不完整。请先完成所有生产步骤。",
        { retryable: true },
      );
    }
    const candidateManifest = selection.candidateManifest;
    const entries: DeliveryBundleEntry[] = [];
    const destinationPaths = new Set<string>();
    const add = async (input: {
      sourceRelativePath: string;
      relativePath: string;
      role: DeliveryManifestFileRole;
      mediaType: string;
      maximumBytes: number;
      expectedSha256?: string;
      expectedBytes?: number;
      alreadyVerified?: boolean;
      scanText?: boolean;
    }): Promise<void> => {
      if (destinationPaths.has(input.relativePath)) return;
      let inspected: { sha256: string; bytes: number };
      if (
        input.alreadyVerified === true &&
        input.expectedSha256 !== undefined &&
        input.expectedBytes !== undefined
      ) {
        inspected = {
          sha256: input.expectedSha256,
          bytes: input.expectedBytes,
        };
      } else {
        inspected = await inspectDeliverySourceFile({
          packagePath: openProject.packagePath,
          sourceRelativePath: input.sourceRelativePath,
          maximumBytes: input.maximumBytes,
          ...(input.expectedSha256 === undefined
            ? {}
            : { expectedSha256: input.expectedSha256 }),
        });
        if (
          input.expectedBytes !== undefined &&
          inspected.bytes !== input.expectedBytes
        ) {
          throw new ProductionProblem(
            "delivery.input_changed",
            "交付材料已发生变化。请重新载入后再试。",
            { retryable: true },
          );
        }
      }
      if (inspected.bytes < 1) {
        throw new ProductionProblem(
          "delivery.input_invalid",
          "交付材料包含空文件。请检查后重试。",
          { retryable: true },
        );
      }
      if (input.scanText === true) {
        await assertDeliveryTextContainsNoSecrets(
          openProject.packagePath,
          input.sourceRelativePath,
          Math.min(input.maximumBytes, maximumDeliveryTextScanBytes),
          input.mediaType,
        );
      }
      const file: DeliveryManifestFile = {
        role: input.role,
        relativePath: input.relativePath,
        sha256: inspected.sha256,
        mediaType: input.mediaType,
        bytes: inspected.bytes,
      };
      destinationPaths.add(input.relativePath);
      entries.push({ sourceRelativePath: input.sourceRelativePath, file });
    };

    await add({
      sourceRelativePath: "project.json",
      relativePath: "metadata/project.json",
      role: "project_manifest",
      mediaType: "application/json",
      maximumBytes: maximumProjectDocumentBytes,
      expectedSha256: openProject.revision,
      scanText: true,
    });
    await add({
      sourceRelativePath: source.relativePath,
      relativePath: "source/source.txt",
      role: "source_script",
      mediaType: "text/plain; charset=utf-8",
      maximumBytes: maximumSourceScriptBytes,
      expectedSha256: source.sha256,
      scanText: true,
    });
    if (source.analysisPath !== undefined) {
      await add({
        sourceRelativePath: source.analysisPath,
        relativePath: "source/script-analysis.json",
        role: "script_analysis",
        mediaType: "application/json",
        maximumBytes: maximumAnalysisBytes,
        expectedSha256: analysisContentSha256(source.analysisPath),
        scanText: true,
      });
    }
    await add({
      sourceRelativePath: source.narrationMasterPath,
      relativePath: "audio/narration-master.json",
      role: "narration_master",
      mediaType: "application/json",
      maximumBytes: maximumNarrationMasterBytes,
      expectedSha256: source.narrationMasterSha256,
      scanText: true,
    });
    await add({
      sourceRelativePath: master.audio.path,
      relativePath: `audio/narration.${master.audio.format}`,
      role: "narration_audio",
      mediaType: master.audio.mediaType,
      maximumBytes: maximumNarrationAudioBytes,
      expectedSha256: master.audio.sha256,
    });
    await add({
      sourceRelativePath: master.timestamps.path,
      relativePath: "audio/narration-timestamps.json",
      role: "narration_timestamps",
      mediaType: "application/json",
      maximumBytes: maximumNarrationTimestampsBytes,
      expectedSha256: master.timestamps.sha256,
      scanText: true,
    });
    if (openProject.manifest.narration.pronunciationLexiconPath !== undefined) {
      await add({
        sourceRelativePath:
          openProject.manifest.narration.pronunciationLexiconPath,
        relativePath: "audio/pronunciation-lexicon.json",
        role: "pronunciation_lexicon",
        mediaType: "application/json",
        maximumBytes: maximumPronunciationLexiconBytes,
        scanText: true,
      });
    }
    await add({
      sourceRelativePath: episode.relativePath,
      relativePath: "timeline/episode.json",
      role: "episode",
      mediaType: "application/json",
      maximumBytes: maximumEpisodeDocumentBytes,
      expectedSha256: episode.episodeSha256,
      scanText: true,
    });
    await add({
      sourceRelativePath: episode.timelinePath,
      relativePath: "timeline/base-timeline.json",
      role: "base_timeline",
      mediaType: "application/json",
      maximumBytes: maximumBaseTimelineBytes,
      expectedSha256: episode.timelineSha256,
      scanText: true,
    });
    await add({
      sourceRelativePath: await this.persistEpisodeDeliverySubtitles(
        openProject,
        episode,
        timelineBundle.srt,
      ),
      relativePath: "subtitles/subtitles.srt",
      role: "srt",
      mediaType: "application/x-subrip",
      maximumBytes: maximumEpisodeSrtBytes,
      expectedSha256: sha256(renderPunctuationFreeSrt(timelineBundle.srt)),
      scanText: true,
    });
    await add({
      sourceRelativePath: episode.bgm!.beatMapPath,
      relativePath: narrationLed
        ? "audio/rhythm/beat-map.json"
        : "audio/bgm/beat-map.json",
      role: "beat_map",
      mediaType: "application/json",
      maximumBytes: maximumBeatMapBytes,
      expectedSha256: episode.bgm!.beatMapSha256,
      scanText: true,
    });
    for (const [index, track] of beatMap.tracks.entries()) {
      await add({
        sourceRelativePath: track.relativePath,
        relativePath:
          `audio/bgm/tracks/${String(index + 1).padStart(2, "0")}.` +
          bgmExtensionForMediaType(track.mediaType),
        role: "bgm_track",
        mediaType: track.mediaType,
        maximumBytes: maximumBgmAudioBytes,
        expectedSha256: track.sha256,
      });
    }
    if (!narrationLed) {
      await add({
        sourceRelativePath: roughMix!.relativePath,
        relativePath: "audio/bgm/final-mix.wav",
        role: "bgm_mix",
        mediaType: roughMix!.mediaType,
        maximumBytes: maximumBgmAudioBytes,
        expectedSha256: roughMix!.sha256,
      });
    }
    if (
      source.characterDesignsPath !== undefined &&
      source.characterDesignsSha256 !== undefined &&
      characterCatalog !== null
    ) {
      await add({
        sourceRelativePath: source.characterDesignsPath,
        relativePath: "characters/character-designs.json",
        role: "character_designs",
        mediaType: "application/json",
        maximumBytes: maximumCharacterDesignCatalogBytes,
        expectedSha256: source.characterDesignsSha256,
        scanText: true,
      });
      for (const design of characterCatalog.characterDesigns) {
        for (const reference of design.localReferences) {
          await add({
            sourceRelativePath: reference.relativePath,
            relativePath:
              `characters/references/${design.id}/` +
              `${reference.id}${extname(reference.relativePath)}`,
            role: "local_reference",
            mediaType: reference.mediaType,
            maximumBytes: maximumLocalReferenceBytes,
            expectedSha256: reference.sha256,
          });
        }
      }
    }
    await add({
      sourceRelativePath: storyboard.relativePath,
      relativePath: "storyboard/storyboard.json",
      role: "storyboard",
      mediaType: "application/json",
      maximumBytes: maximumStoryboardDocumentBytes,
      expectedSha256: storyboard.sha256,
      scanText: true,
    });
    await add({
      sourceRelativePath: promptManifest.relativePath,
      relativePath: "storyboard/prompt-manifest.json",
      role: "prompt_manifest",
      mediaType: "application/json",
      maximumBytes: maximumPromptManifestBytes,
      expectedSha256: promptManifest.sha256,
      scanText: true,
    });
    await add({
      sourceRelativePath: candidateManifest.relativePath,
      relativePath: "images/candidate-manifest.json",
      role: "candidate_manifest",
      mediaType: "application/json",
      maximumBytes: maximumCandidateManifestBytes,
      expectedSha256: candidateManifest.sha256,
      scanText: true,
    });
    await add({
      sourceRelativePath: selection.selectionManifest.relativePath,
      relativePath: "images/selection-manifest.json",
      role: "selection_manifest",
      mediaType: "application/json",
      maximumBytes: maximumSelectionManifestBytes,
      expectedSha256: selection.selectionManifest.sha256,
      scanText: true,
    });
    for (const shot of candidateManifest.document.shots) {
      for (const candidate of shot.candidates) {
        const extension = candidateImageExtension(candidate.artifact.mediaType);
        await add({
          sourceRelativePath: candidate.artifact.relativePath,
          relativePath:
            `images/candidates/${shot.shotId}/candidate-` +
            `${String(candidate.ordinal).padStart(2, "0")}.${extension}`,
          role: "candidate_image",
          mediaType: candidate.artifact.mediaType,
          maximumBytes: CANDIDATE_IMAGE_CONTRACT_LIMITS.artifactBytes,
          expectedSha256: candidate.artifact.sha256,
          expectedBytes: candidate.artifact.bytes,
          alreadyVerified: true,
        });
      }
    }
    await add({
      sourceRelativePath: authority.finalTimeline.relativePath,
      relativePath: "timeline/final-timeline.json",
      role: "final_timeline",
      mediaType: "application/json",
      maximumBytes: maximumFinalTimelineBytes,
      expectedSha256: authority.finalTimeline.sha256,
      scanText: true,
    });
    await add({
      sourceRelativePath: authority.renderManifest.relativePath,
      relativePath: "render/render-manifest.json",
      role: "render_manifest",
      mediaType: "application/json",
      maximumBytes: maximumRenderManifestBytes,
      expectedSha256: authority.renderManifest.sha256,
      scanText: true,
    });
    const preview = authority.renderManifest.document.outputs.find(
      ({ kind }) => kind === "preview",
    );
    if (preview !== undefined) {
      await add({
        sourceRelativePath: preview.relativePath,
        relativePath: "video/preview.mp4",
        role: "preview_video",
        mediaType: "video/mp4",
        maximumBytes: RENDER_CONTRACT_LIMITS.outputBytes,
        expectedSha256: preview.sha256,
        expectedBytes: preview.bytes,
        alreadyVerified: true,
      });
    }
    await add({
      sourceRelativePath: authority.finalOutput.relativePath,
      relativePath: "video/final.mp4",
      role: "final_video",
      mediaType: "video/mp4",
      maximumBytes: RENDER_CONTRACT_LIMITS.outputBytes,
      expectedSha256: authority.finalOutput.sha256,
      expectedBytes: authority.finalOutput.bytes,
      alreadyVerified: true,
    });
    await add({
      sourceRelativePath: "agents/profiles.json",
      relativePath: "agents/profiles.json",
      role: "agent_profile",
      mediaType: "application/json",
      maximumBytes: maximumAgentProfilesBytes,
      scanText: true,
    });
    const relevantRuns = runs
      .filter((run) => run.sourceId === undefined || run.sourceId === source.id)
      .sort((left, right) => compareCodeUnits(left.id, right.id));
    for (const run of relevantRuns) {
      await add({
        sourceRelativePath: `agents/runs/${run.id}.json`,
        relativePath: `agents/runs/${run.id}.json`,
        role: "agent_run",
        mediaType: "application/json",
        maximumBytes: maximumDeliveryAgentRecordBytes,
        scanText: true,
      });
      await add({
        sourceRelativePath: run.eventsPath,
        relativePath: `agents/runs/${run.id}.events.jsonl`,
        role: "agent_event",
        mediaType: "application/x-ndjson",
        maximumBytes: maximumDeliveryAgentEventsBytes,
        scanText: true,
      });
      if (run.output !== undefined) {
        await add({
          sourceRelativePath: run.output.relativePath,
          relativePath:
            `agents/outputs/${run.id}/` + basename(run.output.relativePath),
          role: "agent_output",
          mediaType: "application/json",
          maximumBytes: maximumDeliveryAgentOutputBytes,
          expectedSha256: run.output.sha256,
          scanText: true,
        });
      }
    }
    if (options.includeAuditSnapshots !== false) {
      for (const entry of await this.collectDeliveryAuditEntries(openProject)) {
        if (!destinationPaths.has(entry.file.relativePath)) {
          destinationPaths.add(entry.file.relativePath);
          entries.push(entry);
        }
      }
    }

    const checklist = episodeDeliveryChecklist(
      authority,
      candidateManifest.document.shots.reduce(
        (count, shot) => count + shot.candidates.length,
        0,
      ),
      relevantRuns.length,
    );
    const checklistSha256 = sha256(checklist);
    const checklistRelativePath = `artifacts/delivery-checklist.${checklistSha256}.md`;
    await createOrVerifyProjectStorageFile(
      openProject.packagePath,
      checklistRelativePath,
      checklist,
      maximumDeliveryChecklistBytes,
      "delivery_checklist",
      this.fileSystemBoundary,
    );
    await add({
      sourceRelativePath: checklistRelativePath,
      relativePath: "checklist/交付检查单.md",
      role: "delivery_checklist",
      mediaType: "text/markdown; charset=utf-8",
      maximumBytes: maximumDeliveryChecklistBytes,
      expectedSha256: checklistSha256,
      scanText: true,
    });

    entries.sort((left, right) =>
      compareCodeUnits(left.file.relativePath, right.file.relativePath),
    );
    return entries;
  }

  private async persistEpisodeDeliverySubtitles(
    openProject: Readonly<OpenProject>,
    episode: ProjectManifest["episodes"][number],
    sourceSrt: string,
  ): Promise<string> {
    const subtitles = renderPunctuationFreeSrt(sourceSrt);
    const artifactSha256 = sha256(subtitles);
    const relativePath =
      `episodes/${episode.id}/renders/` +
      `delivery-subtitles.${artifactSha256}.srt`;
    await createOrVerifyProjectStorageFile(
      openProject.packagePath,
      relativePath,
      subtitles,
      maximumEpisodeSrtBytes,
      "delivery_subtitle",
      this.fileSystemBoundary,
    );
    return relativePath;
  }

  private async collectDeliveryAuditEntries(
    openProject: Readonly<OpenProject>,
  ): Promise<DeliveryBundleEntry[]> {
    const sources: ReadonlyArray<{
      sourceRelativePath: string;
      relativePath: string;
      role: DeliveryManifestFileRole;
      mediaType: string;
      maximumBytes: number;
    }> = [
      {
        sourceRelativePath: "dag/state.json",
        relativePath: "audit/dag-state.json",
        role: "dag_snapshot",
        mediaType: "application/json",
        maximumBytes: maximumDagStateBytes,
      },
      {
        sourceRelativePath: "logs/production.jsonl",
        relativePath: "audit/production.jsonl",
        role: "production_log",
        mediaType: "application/x-ndjson",
        maximumBytes: maximumDeliveryProductionLogBytes,
      },
    ];
    const entries: DeliveryBundleEntry[] = [];
    for (const source of sources) {
      const inspected = await inspectDeliverySourceFile({
        packagePath: openProject.packagePath,
        sourceRelativePath: source.sourceRelativePath,
        maximumBytes: source.maximumBytes,
      });
      if (inspected.bytes < 1) {
        throw new ProductionProblem(
          "delivery.input_invalid",
          "交付材料包含空文件。请检查后重试。",
          { retryable: true },
        );
      }
      await assertDeliveryTextContainsNoSecrets(
        openProject.packagePath,
        source.sourceRelativePath,
        Math.min(source.maximumBytes, maximumDeliveryTextScanBytes),
        source.mediaType,
      );
      entries.push({
        sourceRelativePath: source.sourceRelativePath,
        file: {
          role: source.role,
          relativePath: source.relativePath,
          sha256: inspected.sha256,
          mediaType: source.mediaType,
          bytes: inspected.bytes,
        },
      });
    }
    return entries;
  }

  private async currentEpisodeFinalTimelineAudioBinding(
    openProject: OpenProject,
    episode: ProjectManifest["episodes"][number],
  ): Promise<FinalTimelineAudioBinding> {
    const bundle = await this.episodeTimelineStore.readEpisodeBundle(
      openProject.packagePath,
      episode,
    );
    await this.assertEpisodeTimelineBundleAuthority(openProject, bundle);
    const beatMap = await readEpisodeBeatMap(
      openProject.packagePath,
      episode,
      bundle.timeline.durationFrames,
      bundle.timeline.narrationMaster.sha256,
      this.fileSystemBoundary,
    );
    if (beatMap === null) {
      throw renderInputsMissingProblem();
    }
    return episodeFinalTimelineAudioBinding(episode, bundle.timeline, beatMap);
  }

  private async assertPreparedEpisodeRenderAuthority(
    prepared: Pick<
      PreparedEpisodeFinalTimeline,
      | "projectId"
      | "sourceId"
      | "episodeId"
      | "projectRevision"
      | "timelineRevision"
      | "candidateManifestRevision"
      | "selectionManifestRevision"
    >,
  ): Promise<{
    openProject: OpenProject;
    episode: ProjectManifest["episodes"][number];
  }> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(
      openProject.manifest,
      prepared.episodeId,
    );
    if (
      openProject.manifest.id !== prepared.projectId ||
      openProject.revision !== prepared.projectRevision ||
      episode.sourceId !== prepared.sourceId ||
      episode.timelineRevision !== prepared.timelineRevision ||
      episode.candidateManifest?.revision !==
        prepared.candidateManifestRevision ||
      episode.selectionManifest?.revision !== prepared.selectionManifestRevision
    ) {
      throw new ProductionProblem(
        "render.inputs_changed",
        "时间线或选图已更新。请重新打开“成片”后再试。",
        { retryable: true },
      );
    }
    return { openProject, episode };
  }

  private async assertStagedEpisodeRenderAuthority(
    staged: StagedEpisodeVideoRender,
  ): Promise<{
    openProject: OpenProject;
    episode: ProjectManifest["episodes"][number];
  }> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(
      openProject.manifest,
      staged.episodeId,
    );
    const timeline = staged.finalTimeline.document;
    if (
      openProject.manifest.id !== staged.projectId ||
      openProject.revision !== staged.projectRevision ||
      episode.sourceId !== staged.sourceId ||
      episode.timelineRevision !== staged.timelineRevision ||
      episode.timelineSha256 !== timeline.bindings.baseTimeline.sha256 ||
      episode.srtSha256 !== timeline.bindings.srt.sha256 ||
      episode.storyboard?.sha256 !== timeline.bindings.storyboard.sha256 ||
      episode.candidateManifest?.sha256 !==
        timeline.bindings.candidateManifest.sha256 ||
      episode.selectionManifest?.sha256 !==
        timeline.bindings.selectionManifest.sha256 ||
      staged.inputHashes.final_timeline_sha256 !==
        staged.finalTimeline.sha256 ||
      staged.inputHashes.render_configuration_sha256 !==
        staged.renderConfigurationSha256 ||
      staged.inputHashes.render_adapter_sha256 !==
        staged.adapterFingerprintSha256
    ) {
      throw new ProductionProblem(
        "render.inputs_changed",
        "渲染输入已更新。请重新打开“成片”后再试。",
        { retryable: true },
      );
    }
    let audioBinding: FinalTimelineAudioBinding;
    try {
      audioBinding = await this.currentEpisodeFinalTimelineAudioBinding(
        openProject,
        episode,
      );
    } catch {
      throw new ProductionProblem(
        "render.inputs_changed",
        "渲染输入已更新。请重新打开“成片”后再试。",
        { retryable: true },
      );
    }
    if (
      JSON.stringify(audioBinding) !==
      JSON.stringify(timeline.bindings.roughMix)
    ) {
      throw new ProductionProblem(
        "render.inputs_changed",
        "渲染输入已更新。请重新打开“成片”后再试。",
        { retryable: true },
      );
    }
    await this.assertStoredFinalTimelineAuthority(
      openProject,
      episode,
      staged.finalTimeline,
    );
    return { openProject, episode };
  }

  /**
   * A terminal transition is conditional on the current DAG run, not on the
   * Project-wide revision that existed when rendering began. Unrelated Project
   * edits must not strand that run as `running`; the DAG mutation still checks
   * the exact Final Timeline and render-input hashes atomically.
   */
  private async inspectStagedEpisodeRenderTerminalContext(
    staged: Pick<
      StagedEpisodeVideoRender,
      "episodeId" | "projectId" | "sourceId"
    >,
  ): Promise<{
    openProject: OpenProject;
    episode: ProjectManifest["episodes"][number];
  }> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(
      openProject.manifest,
      staged.episodeId,
    );
    if (
      openProject.manifest.id !== staged.projectId ||
      episode.sourceId !== staged.sourceId
    ) {
      throw new ProductionProblem(
        "render.inputs_changed",
        "渲染输入已更新。请重新打开“成片”后再试。",
        { retryable: true },
      );
    }
    return { openProject, episode };
  }

  private async assertStoredFinalTimelineAuthority(
    openProject: OpenProject,
    episode: ProjectManifest["episodes"][number],
    artifact: Readonly<StoredFinalTimelineArtifact>,
  ): Promise<void> {
    const expectedPath =
      `episodes/${episode.id}/renders/` +
      `final-timeline.${artifact.sha256}.json`;
    if (artifact.relativePath !== expectedPath) {
      throw renderInputsMissingProblem();
    }
    let serialized: string | null;
    let stored: FinalTimelineDocument;
    try {
      serialized = await readProjectStorageContentAddressedUtf8(
        openProject.packagePath,
        artifact.relativePath,
        maximumFinalTimelineBytes,
        artifact.sha256,
        "final_timeline",
        this.fileSystemBoundary,
      );
      if (serialized === null) throw renderInputsMissingProblem();
      stored = await assertValidFinalTimelineDocument(JSON.parse(serialized));
    } catch (error) {
      throw asEpisodeRenderInputProblem(error);
    }
    if (
      JSON.stringify(stored) !== JSON.stringify(artifact.document) ||
      stored.projectId !== openProject.manifest.id ||
      stored.sourceId !== episode.sourceId ||
      stored.episodeId !== episode.id ||
      stored.bindings.baseTimeline.sha256 !== episode.timelineSha256 ||
      stored.bindings.srt.sha256 !== episode.srtSha256 ||
      stored.bindings.storyboard.sha256 !== episode.storyboard?.sha256 ||
      stored.bindings.candidateManifest.sha256 !==
        episode.candidateManifest?.sha256 ||
      stored.bindings.selectionManifest.sha256 !==
        episode.selectionManifest?.sha256
    ) {
      throw renderInputsMissingProblem();
    }
    let audioBinding: FinalTimelineAudioBinding;
    try {
      audioBinding = await this.currentEpisodeFinalTimelineAudioBinding(
        openProject,
        episode,
      );
    } catch {
      throw renderInputsMissingProblem();
    }
    if (
      JSON.stringify(stored.bindings.roughMix) !== JSON.stringify(audioBinding)
    ) {
      throw renderInputsMissingProblem();
    }
    const dag = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const node = dag.nodes.find(
      ({ type, scope }) =>
        type === "timeline.compile_final" && scope.episodeId === episode.id,
    );
    if (
      node?.status !== "succeeded" ||
      !node.outputs.some(
        ({ name, sha256: outputSha256 }) =>
          name === "final_timeline" && outputSha256 === artifact.sha256,
      )
    ) {
      throw new ProductionProblem(
        "render.inputs_changed",
        "最终时间线已更新。请重试。",
        { retryable: true },
      );
    }
  }

  private async readCurrentEpisodeFinalTimeline(
    openProject: OpenProject,
    episode: ProjectManifest["episodes"][number],
    inspectedDag?: DagStateDocument,
  ): Promise<StoredFinalTimelineArtifact | null> {
    try {
      const dag =
        inspectedDag ??
        (await this.dagStateStore.inspect(
          openProject.packagePath,
          openProject.manifest.id,
        ));
      const node = dag.nodes.find(
        ({ type, scope }) =>
          type === "timeline.compile_final" && scope.episodeId === episode.id,
      );
      const output =
        node?.status === "succeeded"
          ? node.outputs.find(({ name }) => name === "final_timeline")
          : undefined;
      if (output === undefined) return null;
      const relativePath = `episodes/${episode.id}/renders/final-timeline.${output.sha256}.json`;
      const serialized = await readProjectStorageContentAddressedUtf8(
        openProject.packagePath,
        relativePath,
        maximumFinalTimelineBytes,
        output.sha256,
        "final_timeline",
        this.fileSystemBoundary,
      );
      if (serialized === null) return null;
      const parsed = await assertValidFinalTimelineDocument(
        JSON.parse(serialized),
      );
      const [storyboardPrepared, candidatePrepared] = await Promise.all([
        this.prepareEpisodeStoryboardGeneration(
          episode.id,
          openProject.revision,
          episode.timelineRevision,
        ),
        this.inspectEpisodeCandidateSelectionAuthority(
          episode.id,
          openProject.revision,
          episode.candidateManifest?.revision ?? -1,
        ),
      ]);
      const storyboard = storyboardPrepared.storyboard;
      const selectionManifest = candidatePrepared.selectionManifest;
      const audioBinding = episodeFinalTimelineAudioBinding(
        episode,
        storyboardPrepared.timeline,
        storyboardPrepared.beatMap,
      );
      const storyboardRhythmAuthoritySha256 = isNarrationLedBeatMap(
        storyboardPrepared.beatMap,
      )
        ? storyboardPrepared.timeline.narrationMaster.sha256
        : audioBinding.sha256;
      if (
        storyboard === null ||
        selectionManifest === null ||
        storyboard.sha256 !== episode.storyboard?.sha256 ||
        storyboardPrepared.timelineSha256 !== episode.timelineSha256 ||
        storyboardPrepared.roughMixSha256 !== storyboardRhythmAuthoritySha256 ||
        candidatePrepared.candidateManifest.sha256 !==
          episode.candidateManifest?.sha256 ||
        selectionManifest.sha256 !== episode.selectionManifest?.sha256
      ) {
        return null;
      }
      const document = await assertValidFinalTimelineDocument(parsed, {
        revision: parsed.revision,
        baseTimeline: {
          document: storyboardPrepared.timeline,
          sha256: episode.timelineSha256,
        },
        srt: {
          relativePath: episode.srtPath,
          sha256: episode.srtSha256,
        },
        roughMix: audioBinding,
        storyboard: {
          document: storyboard.document,
          sha256: storyboard.sha256,
        },
        candidateManifest: {
          document: candidatePrepared.candidateManifest.document,
          sha256: candidatePrepared.candidateManifest.sha256,
        },
        selectionManifest: {
          document: selectionManifest.document,
          sha256: selectionManifest.sha256,
        },
      });
      if (
        document.projectId !== openProject.manifest.id ||
        document.sourceId !== episode.sourceId ||
        document.episodeId !== episode.id ||
        document.bindings.baseTimeline.sha256 !== episode.timelineSha256 ||
        document.bindings.srt.sha256 !== episode.srtSha256 ||
        JSON.stringify(document.bindings.roughMix) !==
          JSON.stringify(audioBinding) ||
        document.bindings.storyboard.sha256 !== episode.storyboard?.sha256 ||
        document.bindings.candidateManifest.sha256 !==
          episode.candidateManifest?.sha256 ||
        document.bindings.selectionManifest.sha256 !==
          episode.selectionManifest?.sha256
      ) {
        return null;
      }
      return { document, relativePath, sha256: output.sha256 };
    } catch {
      return null;
    }
  }

  private async stageReusableEpisodeRenderIntermediates(input: {
    openProject: OpenProject;
    episode: ProjectManifest["episodes"][number];
    finalTimeline: StoredFinalTimelineArtifact;
    inputHashes: DagVideoRenderInputHashes;
    shots: RenderRequest["shots"];
    stagingDirectory: string;
    previousRenderManifest: RenderManifestDocument | null;
    signal?: AbortSignal;
  }): Promise<{
    artifacts: RenderIntermediate[];
    checkpointItems: DagVideoRenderCheckpoint["completedShotIntermediates"];
  }> {
    const dag = await this.dagStateStore.inspect(
      input.openProject.packagePath,
      input.openProject.manifest.id,
    );
    const renderNode = dag.nodes.find(
      ({ type, scope }) =>
        type === "video.render" && scope.episodeId === input.episode.id,
    );
    const nodeInputMatches =
      renderNode?.inputHashes.final_timeline_sha256 ===
        input.inputHashes.final_timeline_sha256 &&
      renderNode.inputHashes.render_configuration_sha256 ===
        input.inputHashes.render_configuration_sha256 &&
      renderNode.inputHashes.render_adapter_sha256 ===
        input.inputHashes.render_adapter_sha256;
    const priorCheckpoint =
      nodeInputMatches && renderNode?.checkpoint !== undefined
        ? (renderNode.checkpoint as DagVideoRenderCheckpoint)
        : null;
    const checkpointByShotId = new Map(
      (priorCheckpoint?.completedShotIntermediates ?? []).map((item) => [
        item.shotId,
        item,
      ]),
    );
    const manifestByShotId = new Map(
      (input.previousRenderManifest?.finalTimelineSha256 ===
        input.finalTimeline.sha256 &&
      input.previousRenderManifest.adapter.fingerprintSha256 ===
        input.inputHashes.render_adapter_sha256 &&
      input.previousRenderManifest.adapter.configurationSha256 ===
        input.inputHashes.render_configuration_sha256
        ? input.previousRenderManifest.intermediates
        : []
      ).map((item) => [item.shotId, item]),
    );
    if (checkpointByShotId.size === 0 && manifestByShotId.size === 0) {
      return { artifacts: [], checkpointItems: [] };
    }

    const reusableDirectory = join(
      input.stagingDirectory,
      "render-intermediates",
    );
    try {
      await mkdir(reusableDirectory, { mode: 0o700 });
    } catch (error) {
      throw new ProductionProblem(
        "render.stage_invalid",
        "渲染临时空间不是空目录。",
        { cause: error },
      );
    }
    const artifacts: RenderIntermediate[] = [];
    const checkpointItems: DagVideoRenderCheckpoint["completedShotIntermediates"] =
      [];
    for (const [index, shot] of input.shots.entries()) {
      const manifestItem = manifestByShotId.get(shot.shotId);
      const checkpointItem = checkpointByShotId.get(shot.shotId);
      if (
        manifestItem !== undefined &&
        manifestItem.inputSha256 !== shot.inputIdentity
      ) {
        continue;
      }
      const sha256 = manifestItem?.sha256 ?? checkpointItem?.sha256;
      if (sha256 === undefined || !isRenderSha256(sha256)) continue;
      const packageRelativePath =
        `episodes/${input.episode.id}/renders/intermediates/` +
        `${shot.shotId}.${shot.inputIdentity}.mp4`;
      if (
        manifestItem !== undefined &&
        manifestItem.relativePath !== packageRelativePath
      ) {
        continue;
      }
      const stagingRelativePath = renderAdapterIntermediateRelativePath(
        index,
        shot.inputIdentity,
      );
      try {
        await this.fileSystemBoundary.beforeRenderIntermediateStageCopy?.({
          shotId: shot.shotId,
          relativePath: packageRelativePath,
        });
        input.signal?.throwIfAborted();
        const copied = await copyBoundedRegularFile({
          sourcePath: join(input.openProject.packagePath, packageRelativePath),
          destinationPath: join(input.stagingDirectory, stagingRelativePath),
          expectedSha256: sha256,
          ...(manifestItem === undefined
            ? {}
            : { expectedBytes: manifestItem.bytes }),
          maximumBytes: RENDER_CONTRACT_LIMITS.intermediateBytes,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        const artifact: RenderIntermediate = {
          kind: "shot",
          shotId: shot.shotId,
          inputIdentity: shot.inputIdentity,
          relativePath: stagingRelativePath,
          mediaType: "video/mp4",
          bytes: copied.byteLength,
          sha256,
          width: input.finalTimeline.document.width,
          height: input.finalTimeline.document.height,
          fps: 30,
          durationFrames: shot.endFrame - shot.startFrame,
          videoCodec: "h264",
        };
        artifacts.push(artifact);
        checkpointItems.push({
          shotId: shot.shotId,
          artifactId:
            checkpointItem?.artifactId ??
            `artifact_render_intermediate_${sha256}`,
          sha256,
        });
      } catch (error) {
        if (
          input.signal?.aborted === true ||
          (error instanceof CopyBoundedRegularFileProblem &&
            error.code === "copy_bounded.aborted")
        ) {
          throw error;
        }
        // A stale or damaged cache entry is ignored; the adapter regenerates it.
      }
    }
    checkpointItems.sort((left, right) =>
      compareCodeUnits(left.shotId, right.shotId),
    );
    return { artifacts, checkpointItems };
  }

  private async readCurrentEpisodeRenderManifest(
    openProject: OpenProject,
    episode: ProjectManifest["episodes"][number],
    finalTimeline: Readonly<StoredFinalTimelineArtifact>,
    inspectedDag?: DagStateDocument,
  ): Promise<{
    document: RenderManifestDocument;
    relativePath: string;
    sha256: string;
  } | null> {
    try {
      const dag =
        inspectedDag ??
        (await this.dagStateStore.inspect(
          openProject.packagePath,
          openProject.manifest.id,
        ));
      const node = dag.nodes.find(
        ({ type, scope }) =>
          type === "video.render" && scope.episodeId === episode.id,
      );
      const output = node?.outputs.find(
        ({ name }) => name === "render_manifest",
      );
      if (output === undefined) return null;
      const relativePath = `episodes/${episode.id}/renders/render-manifest.${output.sha256}.json`;
      const serialized = await readProjectStorageContentAddressedUtf8(
        openProject.packagePath,
        relativePath,
        maximumRenderManifestBytes,
        output.sha256,
        "render_manifest",
        this.fileSystemBoundary,
      );
      if (serialized === null) return null;
      const parsed = await assertValidRenderManifestDocument(
        JSON.parse(serialized),
      );
      const adapterFingerprintSha256 = node?.inputHashes.render_adapter_sha256;
      const renderConfigurationSha256 =
        node?.inputHashes.render_configuration_sha256;
      if (
        node?.inputHashes.final_timeline_sha256 !== finalTimeline.sha256 ||
        !isRenderSha256(adapterFingerprintSha256) ||
        !isRenderSha256(renderConfigurationSha256)
      ) {
        return null;
      }
      const document = await assertValidRenderManifestDocument(parsed, {
        revision: parsed.revision,
        finalTimeline,
        adapterFingerprintSha256,
        renderConfigurationSha256,
        intermediates: parsed.intermediates.map(
          ({
            inputSha256: _inputSha256,
            relativePath: _relativePath,
            ...metadata
          }) => metadata,
        ),
        outputs: parsed.outputs.map(
          ({ relativePath: _relativePath, ...metadata }) => metadata,
        ),
      });
      if (
        document.projectId !== openProject.manifest.id ||
        document.sourceId !== episode.sourceId ||
        document.episodeId !== episode.id ||
        document.finalTimelineSha256 !== finalTimeline.sha256
      ) {
        return null;
      }
      return { document, relativePath, sha256: output.sha256 };
    } catch {
      return null;
    }
  }

  private async readRetainedEpisodePreviewMetadata(
    openProject: OpenProject,
    episode: ProjectManifest["episodes"][number],
    manifest: RenderManifestDocument,
    adapterFingerprintSha256: string,
    renderConfigurationSha256: string,
  ): Promise<RenderOutputMetadata[]> {
    if (
      manifest.adapter.fingerprintSha256 !== adapterFingerprintSha256 ||
      manifest.adapter.configurationSha256 !== renderConfigurationSha256
    ) {
      return [];
    }
    const preview = manifest.outputs.find(({ kind }) => kind === "preview");
    if (preview === undefined) return [];
    try {
      const dag = await this.dagStateStore.inspect(
        openProject.packagePath,
        openProject.manifest.id,
      );
      const renderNode = dag.nodes.find(
        ({ type, scope }) =>
          type === "video.render" && scope.episodeId === episode.id,
      );
      if (
        !renderNode?.outputs.some(
          ({ name, sha256: outputSha256 }) =>
            name === "preview_mp4" && outputSha256 === preview.sha256,
        )
      ) {
        return [];
      }
      const verified = await inspectProjectRenderRegularFile(
        openProject.packagePath,
        preview.relativePath,
        preview.sha256,
        RENDER_CONTRACT_LIMITS.outputBytes,
      );
      return verified.bytes === preview.bytes
        ? [renderManifestOutputMetadata(preview)]
        : [];
    } catch {
      return [];
    }
  }

  private async reconcileEpisodeRenderAuthorities(): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    for (const episode of openProject.manifest.episodes) {
      let dag = await this.dagStateStore.inspect(
        openProject.packagePath,
        openProject.manifest.id,
      );
      const finalNode = dag.nodes.find(
        ({ type, scope }) =>
          type === "timeline.compile_final" && scope.episodeId === episode.id,
      );
      if (finalNode === undefined) continue;
      const finalTimeline = await this.readCurrentEpisodeFinalTimeline(
        openProject,
        episode,
        dag,
      );
      if (finalNode.status === "succeeded" && finalTimeline === null) {
        try {
          await this.dagStateStore.reconcileEpisodeFinalTimelineNode(
            openProject.packagePath,
            openProject.manifest.id,
            episode.sourceId,
            episode.id,
            finalNode.inputHashes as DagFinalTimelineInputHashes,
            null,
          );
        } catch {
          // Damaged derived render state stays unavailable without blocking open.
        }
        continue;
      }
      if (finalTimeline === null) continue;
      dag = await this.dagStateStore.inspect(
        openProject.packagePath,
        openProject.manifest.id,
      );
      const renderNode = dag.nodes.find(
        ({ type, scope }) =>
          type === "video.render" && scope.episodeId === episode.id,
      );
      if (renderNode === undefined) continue;
      const inputHashes = renderNode.inputHashes as DagVideoRenderInputHashes;
      if (renderNode.status === "running") {
        try {
          await this.dagStateStore.markEpisodeVideoRenderCancelled(
            openProject.packagePath,
            openProject.manifest.id,
            episode.sourceId,
            episode.id,
            inputHashes,
            {
              code: "render.interrupted",
              messageKey: "render.cancelled",
              severity: "error",
              retryable: true,
            },
          );
        } catch {
          // The next explicit retry still revalidates every persisted input.
        }
        continue;
      }
      if (renderNode.status !== "succeeded") continue;
      const manifest = await this.readCurrentEpisodeRenderManifest(
        openProject,
        episode,
        finalTimeline,
        dag,
      );
      const outputs = await inspectStoredEpisodeRenderOutputs(
        openProject.packagePath,
        episode.id,
        renderNode,
        manifest?.document ?? null,
      );
      if (manifest !== null && outputs.final !== null) continue;
      try {
        await this.dagStateStore.reconcileEpisodeVideoRenderNode(
          openProject.packagePath,
          openProject.manifest.id,
          episode.sourceId,
          episode.id,
          inputHashes,
          [],
        );
      } catch {
        // Invalid derived media is withheld even if reconciliation cannot write.
      }
    }
  }

  private async readEpisodeCandidateManifestForSelectionAuthority(
    openProject: OpenProject,
    episode: ProjectManifest["episodes"][number],
    artifactVerification: Readonly<CandidateImageArtifactVerification> = {
      kind: "all",
    },
  ): Promise<StoredCandidateManifestArtifact> {
    const reference = episode.candidateManifest;
    const promptReference = episode.promptManifest;
    const storyboardReference = episode.storyboard;
    if (
      reference === undefined ||
      promptReference === undefined ||
      storyboardReference === undefined
    ) {
      throw candidateManifestInvalidProblem();
    }
    try {
      const [storyboard, promptManifest, characterCatalog] = await Promise.all([
        this.readEpisodeStoryboard(episode.id),
        this.readEpisodePromptManifest(episode.id),
        this.readCharacterDesignCatalog(episode.sourceId),
      ]);
      if (
        storyboard === null ||
        promptManifest === null ||
        characterCatalog === null ||
        storyboard.sha256 !== storyboardReference.sha256 ||
        promptManifest.sha256 !== promptReference.sha256
      ) {
        throw candidateManifestInvalidProblem();
      }
      const imageGenerationConfigurationSha256 =
        episodeImageGenerationConfigurationSha256({
          ...openProject.manifest.imageGeneration,
          stylePrefix: openProject.imageStylePrefix,
        });
      if (
        promptReference.imageGenerationConfigurationSha256 !==
          imageGenerationConfigurationSha256 ||
        reference.imageGenerationConfigurationSha256 !==
          imageGenerationConfigurationSha256
      ) {
        throw candidateManifestInvalidProblem();
      }
      assertValidPromptManifest(promptManifest.document, {
        projectId: openProject.manifest.id,
        sourceId: episode.sourceId,
        episodeId: episode.id,
        storyboardSha256: storyboard.sha256,
        characterDesignsSha256: referenceSourceCharacterDesignsSha256(
          openProject.manifest,
          episode.sourceId,
        ),
        imageGenerationConfigurationSha256,
        storyboard: storyboard.document,
        characterCatalog,
        defaultImageModel: openProject.manifest.imageGeneration.model,
        quality: "2k",
      });
      const storedCandidateManifest =
        await this.readEpisodeCandidateManifestStoredAuthority(
          openProject,
          episode,
          artifactVerification,
        );
      if (storedCandidateManifest === null) {
        throw candidateManifestInvalidProblem();
      }
      const [dagState, retiredImageGenerationCheckpoints] = await Promise.all([
        this.dagStateStore.inspect(
          openProject.packagePath,
          openProject.manifest.id,
        ),
        this.dagStateStore.inspectRetiredImageGenerationCheckpoints(
          openProject.packagePath,
          openProject.manifest.id,
        ),
      ]);
      const { shotGenerationInputs } =
        await prepareCandidateGenerationInputAuthority({
          packagePath: openProject.packagePath,
          promptManifest: promptManifest.document,
          characterCatalog,
          imageGenerationConfigurationSha256,
          candidateManifest: storedCandidateManifest.document,
          selectionManifest: null,
          lockedGenerationInputsByShotId: lockedCandidateGenerationInputs(
            dagState,
            episode.id,
            storedCandidateManifest.document,
            retiredImageGenerationCheckpoints,
          ),
        });
      const candidateManifest = validatePreparedCandidateManifestInputs(
        storedCandidateManifest,
        shotGenerationInputs,
      );
      if (candidateManifest === null) {
        throw candidateManifestInvalidProblem();
      }
      return candidateManifest;
    } catch (error) {
      throw asProjectProblem("candidate_manifest.invalid", error);
    }
  }

  private async readEpisodeSelectionManifestWithAuthority(
    openProject: OpenProject,
    episode: ProjectManifest["episodes"][number],
    candidateManifest: StoredCandidateManifestArtifact,
  ): Promise<StoredSelectionManifestArtifact | null> {
    const reference = episode.selectionManifest;
    if (reference === undefined) return null;
    try {
      if (
        reference.candidateManifestRevision !==
          candidateManifest.document.revision ||
        reference.candidateManifestSha256 !== candidateManifest.sha256
      ) {
        throw selectionManifestInvalidProblem();
      }
      assertEpisodeSelectionManifestArtifactPath(
        episode.id,
        reference.relativePath,
        reference.sha256,
      );
      const serialized = await readProjectStorageContentAddressedUtf8(
        openProject.packagePath,
        reference.relativePath,
        maximumSelectionManifestBytes,
        reference.sha256,
        "selection_manifest",
        this.fileSystemBoundary,
      );
      if (serialized === null) throw selectionManifestInvalidProblem();
      const document = assertValidSelectionManifestDocument(
        JSON.parse(serialized),
        {
          candidateManifest: candidateManifest.document,
          candidateManifestSha256: candidateManifest.sha256,
          revision: reference.revision,
        },
      );
      return {
        document,
        relativePath: reference.relativePath,
        sha256: reference.sha256,
      };
    } catch (error) {
      throw selectionManifestInvalidProblem(error);
    }
  }

  private async readEpisodeCandidateRebaseSourceWithAuthority(
    openProject: OpenProject,
    episode: ProjectManifest["episodes"][number],
    expectedImageGenerationConfigurationSha256: string,
  ): Promise<StoredCandidateManifestArtifact | null> {
    const reference = episode.candidateRebaseSource;
    if (reference === undefined) return null;
    try {
      if (
        reference.imageGenerationConfigurationSha256 !==
        expectedImageGenerationConfigurationSha256
      ) {
        throw candidateManifestInvalidProblem();
      }
      assertEpisodeCandidateManifestArtifactPath(
        episode.id,
        reference.relativePath,
        reference.sha256,
      );
      const serialized = await readProjectStorageContentAddressedUtf8(
        openProject.packagePath,
        reference.relativePath,
        maximumCandidateManifestBytes,
        reference.sha256,
        "candidate_manifest",
        this.fileSystemBoundary,
      );
      if (serialized === null) throw candidateManifestInvalidProblem();
      const value = JSON.parse(
        serialized,
      ) as Partial<CandidateManifestDocument>;
      const shotGenerationInputs = Array.isArray(value.shots)
        ? value.shots.map((shot) => ({
            shotId: shot.shotId,
            generationInputSha256: shot.generationInputSha256,
          }))
        : [];
      const document = assertValidCandidateManifestDocument(value, {
        projectId: openProject.manifest.id,
        sourceId: episode.sourceId,
        episodeId: episode.id,
        revision: reference.revision,
        promptManifestRevision: reference.promptManifestRevision,
        promptManifestSha256: reference.promptManifestSha256,
        imageGenerationConfigurationSha256:
          reference.imageGenerationConfigurationSha256,
        shotGenerationInputs,
      });
      return {
        document,
        relativePath: reference.relativePath,
        sha256: reference.sha256,
      };
    } catch (error) {
      if (
        error instanceof ProductionProblem &&
        error.code !== "candidate_manifest.invalid"
      ) {
        throw error;
      }
      throw candidateManifestInvalidProblem(error);
    }
  }

  private async readEpisodeCandidateManifestWithAuthority(
    openProject: OpenProject,
    episode: ProjectManifest["episodes"][number],
    shotGenerationInputs: PreparedEpisodeCandidateGeneration["shotGenerationInputs"],
    artifactVerification: Readonly<CandidateImageArtifactVerification> = {
      kind: "all",
    },
  ): Promise<StoredCandidateManifestArtifact | null> {
    const stored = await this.readEpisodeCandidateManifestStoredAuthority(
      openProject,
      episode,
      artifactVerification,
    );
    if (stored === null) return null;
    try {
      assertValidCandidateManifestDocument(stored.document, {
        projectId: openProject.manifest.id,
        sourceId: episode.sourceId,
        episodeId: episode.id,
        revision: stored.document.revision,
        promptManifestRevision: stored.document.promptManifestRevision,
        promptManifestSha256: stored.document.promptManifestSha256,
        imageGenerationConfigurationSha256:
          stored.document.imageGenerationConfigurationSha256,
        shotGenerationInputs: shotGenerationInputs.map(
          ({ shotId, inputHashes }) => ({
            shotId,
            generationInputSha256: inputHashes.generation_input_sha256,
          }),
        ),
      });
      return stored;
    } catch (error) {
      throw asProjectProblem("candidate_manifest.invalid", error);
    }
  }

  private async readEpisodeCandidateManifestStoredAuthority(
    openProject: OpenProject,
    episode: ProjectManifest["episodes"][number],
    artifactVerification: Readonly<CandidateImageArtifactVerification> = {
      kind: "all",
    },
  ): Promise<StoredCandidateManifestArtifact | null> {
    const reference = episode.candidateManifest;
    if (reference === undefined) return null;
    const promptReference = episode.promptManifest;
    if (promptReference === undefined) throw candidateManifestInvalidProblem();
    try {
      assertEpisodeCandidateManifestArtifactPath(
        episode.id,
        reference.relativePath,
        reference.sha256,
      );
      const serialized = await readProjectStorageContentAddressedUtf8(
        openProject.packagePath,
        reference.relativePath,
        maximumCandidateManifestBytes,
        reference.sha256,
        "candidate_manifest",
        this.fileSystemBoundary,
      );
      if (serialized === null) throw candidateManifestInvalidProblem();
      const value = JSON.parse(
        serialized,
      ) as Partial<CandidateManifestDocument>;
      const shotGenerationInputs = Array.isArray(value.shots)
        ? value.shots.map((shot) => ({
            shotId: shot.shotId,
            generationInputSha256: shot.generationInputSha256,
          }))
        : [];
      const document = assertValidCandidateManifestDocument(value, {
        projectId: openProject.manifest.id,
        sourceId: episode.sourceId,
        episodeId: episode.id,
        revision: reference.revision,
        promptManifestRevision: promptReference.revision,
        promptManifestSha256: promptReference.sha256,
        imageGenerationConfigurationSha256:
          promptReference.imageGenerationConfigurationSha256,
        shotGenerationInputs,
      });
      if (artifactVerification.kind === "all") {
        await this.verifyCandidateManifestArtifacts(
          openProject.packagePath,
          document,
        );
      }
      await this.inspectVerifiedProject();
      return {
        document,
        relativePath: reference.relativePath,
        sha256: reference.sha256,
      };
    } catch (error) {
      throw asProjectProblem("candidate_manifest.invalid", error);
    }
  }

  private async verifyCandidateManifestArtifacts(
    packagePath: string,
    document: Readonly<CandidateManifestDocument>,
  ): Promise<void> {
    const rootIdentity = this.currentProjectRootIdentity;
    if (rootIdentity === null) {
      throw new ProductionProblem(
        "project.not_open",
        "No Project is currently open.",
      );
    }
    try {
      await this.candidateImageArtifactVerifier.verifyManifestArtifacts({
        packagePath,
        projectRootIdentity: {
          device: rootIdentity.dev,
          inode: rootIdentity.ino,
        },
        document,
      });
    } catch (error) {
      throw candidateManifestInvalidProblem(error);
    }
  }

  private async verifyCandidateManifestArtifact(
    packagePath: string,
    document: Readonly<CandidateManifestDocument>,
    shotId: string,
    candidate: Readonly<CandidateImage>,
  ): Promise<void> {
    const rootIdentity = this.currentProjectRootIdentity;
    if (rootIdentity === null) {
      throw new ProductionProblem(
        "project.not_open",
        "No Project is currently open.",
      );
    }
    try {
      await this.candidateImageArtifactVerifier.verifyArtifact(
        {
          packagePath,
          projectRootIdentity: {
            device: rootIdentity.dev,
            inode: rootIdentity.ino,
          },
          document,
        },
        shotId,
        candidate,
      );
    } catch (error) {
      throw candidateManifestInvalidProblem(error);
    }
  }

  async publishEpisodeCandidateManifest(
    document: CandidateManifestDocument,
    expectedProjectRevision: string,
    updateDerivedState?: (
      stored: Readonly<StoredCandidateManifestArtifact>,
      selection: Readonly<StoredSelectionManifestArtifact>,
    ) => Promise<unknown>,
  ): Promise<StoredCandidateManifestArtifact> {
    const prepared = await this.prepareEpisodeCandidateGeneration(
      document.episodeId,
      expectedProjectRevision,
      document.promptManifestRevision,
    );
    let previousSelectionManifest: StoredSelectionManifestArtifact | null =
      null;
    if (prepared.candidateManifest !== null) {
      const current = await this.inspectVerifiedProject();
      const currentEpisode = findEpisodeReference(
        current.manifest,
        document.episodeId,
      );
      if (
        current.revision !== expectedProjectRevision ||
        currentEpisode.candidateManifest?.revision !==
          prepared.candidateManifest.document.revision ||
        currentEpisode.candidateManifest.sha256 !==
          prepared.candidateManifest.sha256
      ) {
        throw new ProductionProblem(
          "project.revision_stale",
          "The Candidate Manifest changed before it could be replaced.",
        );
      }
      previousSelectionManifest =
        await this.readEpisodeSelectionManifestWithAuthority(
          current,
          currentEpisode,
          prepared.candidateManifest,
        );
    }
    const expectedRevision =
      prepared.candidateManifest === null
        ? 1
        : prepared.candidateManifest.document.revision + 1;
    if (document.revision !== expectedRevision) {
      throw new ProductionProblem(
        "candidate_manifest.revision_stale",
        "The Candidate Manifest changed before it could be saved.",
      );
    }
    const validated = assertValidCandidateManifestDocument(document, {
      projectId: prepared.projectId,
      sourceId: prepared.sourceId,
      episodeId: prepared.episodeId,
      revision: expectedRevision,
      promptManifestRevision: prepared.promptManifest.document.revision,
      promptManifestSha256: prepared.promptManifest.sha256,
      imageGenerationConfigurationSha256:
        prepared.imageGenerationConfigurationSha256,
      shotGenerationInputs: prepared.shotGenerationInputs.map(
        ({ shotId, inputHashes }) => ({
          shotId,
          generationInputSha256: inputHashes.generation_input_sha256,
        }),
      ),
    });
    await this.verifyCandidateManifestArtifacts(
      (await this.inspectVerifiedProject()).packagePath,
      validated,
    );
    const serialized = serializeBoundedEpisodeAgentDocument(
      validated,
      maximumCandidateManifestBytes,
      "candidate_manifest.resource_limit",
    );
    const artifact = await this.persistEpisodeCandidateManifestJson(
      validated.episodeId,
      serialized,
    );
    const selectionDocument = reconcileSelectionManifest({
      candidateManifest: validated,
      candidateManifestSha256: artifact.sha256,
      revision:
        previousSelectionManifest === null
          ? 1
          : previousSelectionManifest.document.revision + 1,
      previousSelectionManifest: previousSelectionManifest?.document ?? null,
    });
    const serializedSelectionManifest = serializeBoundedEpisodeAgentDocument(
      selectionDocument,
      maximumSelectionManifestBytes,
      "selection_manifest.resource_limit",
    );
    const selectionArtifact = await this.persistEpisodeSelectionManifestJson(
      validated.episodeId,
      serializedSelectionManifest,
    );
    try {
      const current = await this.inspectVerifiedProject();
      if (current.revision !== expectedProjectRevision) {
        throw new ProductionProblem(
          "project.revision_stale",
          "The Project changed before the Candidate Manifest could be saved.",
        );
      }
      const manifest: ProjectManifest = {
        ...current.manifest,
        updatedAt: new Date().toISOString(),
        episodes: current.manifest.episodes.map((episode) => {
          if (episode.id !== validated.episodeId) return episode;
          return {
            ...episode,
            candidateManifest: {
              relativePath: artifact.relativePath,
              sha256: artifact.sha256,
              revision: validated.revision,
              promptManifestRevision: validated.promptManifestRevision,
              promptManifestSha256: validated.promptManifestSha256,
              imageGenerationConfigurationSha256:
                validated.imageGenerationConfigurationSha256,
            },
            selectionManifest: {
              relativePath: selectionArtifact.relativePath,
              sha256: selectionArtifact.sha256,
              revision: selectionDocument.revision,
              candidateManifestRevision:
                selectionDocument.candidateManifestRevision,
              candidateManifestSha256:
                selectionDocument.candidateManifestSha256,
            },
          };
        }),
      };
      assertProjectDocument(manifest);
      const stored = { document: validated, ...artifact };
      const storedSelection = {
        document: selectionDocument,
        ...selectionArtifact,
      };
      await this.replaceManifestWithDerivedState(
        manifest,
        expectedProjectRevision,
        () =>
          updateDerivedState?.(stored, storedSelection) ?? Promise.resolve(),
      );
      return stored;
    } catch (error) {
      throw asProjectProblem("candidate_manifest.save_failed", error);
    }
  }

  private async persistEpisodeCandidateManifestJson(
    episodeId: string,
    serialized: string,
  ): Promise<{ relativePath: string; sha256: string }> {
    const openProject = await this.inspectVerifiedProject();
    findEpisodeReference(openProject.manifest, episodeId);
    const episodeDirectory = join(
      openProject.packagePath,
      "episodes",
      episodeId,
    );
    await assertRealDirectory(episodeDirectory);
    await createOrVerifyRealDirectory(join(episodeDirectory, "images"));
    const artifactSha256 = sha256(serialized);
    const base = `episodes/${episodeId}/images/candidate-manifest.${artifactSha256}`;
    const standardPath = `${base}.json`;
    try {
      await createOrVerifyProjectStorageFile(
        openProject.packagePath,
        standardPath,
        serialized,
        maximumCandidateManifestBytes,
        "candidate_manifest",
        this.fileSystemBoundary,
      );
      return { relativePath: standardPath, sha256: artifactSha256 };
    } catch (error) {
      if (
        !(await isRetainedDamagedRegularFile(
          join(openProject.packagePath, standardPath),
          maximumCandidateManifestBytes,
          artifactSha256,
        ))
      ) {
        throw error;
      }
      const recoveryPath = `${base}.recovery-${randomUUID()}.json`;
      await createOrVerifyProjectStorageFile(
        openProject.packagePath,
        recoveryPath,
        serialized,
        maximumCandidateManifestBytes,
        "candidate_manifest",
        this.fileSystemBoundary,
      );
      return { relativePath: recoveryPath, sha256: artifactSha256 };
    }
  }

  async publishEpisodeSelectionManifest(
    document: SelectionManifestDocument,
    expectedProjectRevision: string,
    expectedCandidateManifestRevision: number,
    updateDerivedState?: (
      stored: Readonly<StoredSelectionManifestArtifact>,
    ) => Promise<unknown>,
  ): Promise<StoredSelectionManifestArtifact> {
    const prepared = await this.prepareEpisodeCandidateSelection(
      document.episodeId,
      expectedProjectRevision,
      expectedCandidateManifestRevision,
    );
    const expectedSelectionRevision =
      prepared.selectionManifest === null
        ? 1
        : prepared.selectionManifest.document.revision + 1;
    if (document.revision !== expectedSelectionRevision) {
      throw new ProductionProblem(
        "selection_manifest.revision_stale",
        "The Selection Manifest changed before it could be saved.",
      );
    }
    const validated = assertValidSelectionManifestDocument(document, {
      candidateManifest: prepared.candidateManifest.document,
      candidateManifestSha256: prepared.candidateManifest.sha256,
      revision: expectedSelectionRevision,
    });
    const serialized = serializeBoundedEpisodeAgentDocument(
      validated,
      maximumSelectionManifestBytes,
      "selection_manifest.resource_limit",
    );
    const artifact = await this.persistEpisodeSelectionManifestJson(
      validated.episodeId,
      serialized,
    );
    try {
      const current = await this.inspectVerifiedProject();
      if (current.revision !== expectedProjectRevision) {
        throw new ProductionProblem(
          "project.revision_stale",
          "The Project changed before the Selection Manifest could be saved.",
        );
      }
      const currentEpisode = findEpisodeReference(
        current.manifest,
        validated.episodeId,
      );
      if (
        currentEpisode.candidateManifest?.revision !==
          expectedCandidateManifestRevision ||
        currentEpisode.candidateManifest.sha256 !==
          prepared.candidateManifest.sha256
      ) {
        throw new ProductionProblem(
          "candidate_manifest.revision_stale",
          "The Candidate Manifest changed before selection could be saved.",
        );
      }
      const manifest: ProjectManifest = {
        ...current.manifest,
        updatedAt: new Date().toISOString(),
        episodes: current.manifest.episodes.map((episode) =>
          episode.id === validated.episodeId
            ? {
                ...episode,
                selectionManifest: {
                  relativePath: artifact.relativePath,
                  sha256: artifact.sha256,
                  revision: validated.revision,
                  candidateManifestRevision:
                    validated.candidateManifestRevision,
                  candidateManifestSha256: validated.candidateManifestSha256,
                },
              }
            : episode,
        ),
      };
      assertProjectDocument(manifest);
      const stored = { document: validated, ...artifact };
      await this.replaceManifestWithDerivedState(
        manifest,
        expectedProjectRevision,
        () => updateDerivedState?.(stored) ?? Promise.resolve(),
      );
      return stored;
    } catch (error) {
      throw asProjectProblem("selection_manifest.save_failed", error);
    }
  }

  private async persistEpisodeSelectionManifestJson(
    episodeId: string,
    serialized: string,
  ): Promise<{ relativePath: string; sha256: string }> {
    const openProject = await this.inspectVerifiedProject();
    findEpisodeReference(openProject.manifest, episodeId);
    const episodeDirectory = join(
      openProject.packagePath,
      "episodes",
      episodeId,
    );
    await assertRealDirectory(episodeDirectory);
    await createOrVerifyRealDirectory(join(episodeDirectory, "images"));
    const artifactSha256 = sha256(serialized);
    const base = `episodes/${episodeId}/images/selection-manifest.${artifactSha256}`;
    const standardPath = `${base}.json`;
    try {
      await createOrVerifyProjectStorageFile(
        openProject.packagePath,
        standardPath,
        serialized,
        maximumSelectionManifestBytes,
        "selection_manifest",
        this.fileSystemBoundary,
      );
      return { relativePath: standardPath, sha256: artifactSha256 };
    } catch (error) {
      if (
        !(await isRetainedDamagedRegularFile(
          join(openProject.packagePath, standardPath),
          maximumSelectionManifestBytes,
          artifactSha256,
        ))
      ) {
        throw error;
      }
      const recoveryPath = `${base}.recovery-${randomUUID()}.json`;
      await createOrVerifyProjectStorageFile(
        openProject.packagePath,
        recoveryPath,
        serialized,
        maximumSelectionManifestBytes,
        "selection_manifest",
        this.fileSystemBoundary,
      );
      return { relativePath: recoveryPath, sha256: artifactSha256 };
    }
  }

  async reconcileEpisodeImageGenerationNodes(
    episodeId: string,
    shots: readonly DagImageGenerationReconciliationShot[],
  ): Promise<DagStateDocument> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    if (episode.promptManifest === undefined) {
      throw new ProductionProblem(
        "candidate_manifest.prompt_required",
        "Complete the Prompt Manifest before generating Candidate Images.",
      );
    }
    return this.dagStateStore.reconcileEpisodeImageGenerationNodes(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      episode.promptManifest.sha256,
      shots,
    );
  }

  async reconcileEpisodeImageSelectionNodes(
    episodeId: string,
    candidateManifest: Readonly<StoredCandidateManifestArtifact>,
    selectionManifest: Readonly<StoredSelectionManifestArtifact>,
  ): Promise<DagStateDocument> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    if (
      candidateManifest.document.projectId !== openProject.manifest.id ||
      candidateManifest.document.sourceId !== episode.sourceId ||
      candidateManifest.document.episodeId !== episodeId ||
      selectionManifest.document.projectId !== openProject.manifest.id ||
      selectionManifest.document.sourceId !== episode.sourceId ||
      selectionManifest.document.episodeId !== episodeId ||
      selectionManifest.document.candidateManifestRevision !==
        candidateManifest.document.revision ||
      selectionManifest.document.candidateManifestSha256 !==
        candidateManifest.sha256
    ) {
      throw new ProductionProblem(
        "selection_manifest.authority_invalid",
        "The Candidate selection no longer matches the current authority.",
      );
    }
    const selectionByShotId = new Map(
      selectionManifest.document.selections.map((selection) => [
        selection.shotId,
        selection,
      ]),
    );
    const policySha256 = sha256Canonical({
      contract: "image-selection-policy/v1",
      selectionPolicy: selectionManifest.document.selectionPolicy,
    });
    const shots: DagImageSelectionReconciliationShot[] =
      candidateManifest.document.shots.map((shot) => {
        const selection = selectionByShotId.get(shot.shotId);
        const selectedCandidate =
          selection === undefined
            ? undefined
            : shot.candidates.find(
                (candidate) =>
                  candidate.id === selection.candidateId &&
                  candidate.ordinal === selection.candidateOrdinal &&
                  candidate.artifact.sha256 ===
                    selection.candidateArtifactSha256,
              );
        if (
          (shot.candidates.length === 0 && selection !== undefined) ||
          (shot.candidates.length > 0 && selectedCandidate === undefined)
        ) {
          throw new ProductionProblem(
            "selection_manifest.authority_invalid",
            "The Candidate selection no longer matches the current authority.",
          );
        }
        return {
          shotId: shot.shotId,
          inputHashes: {
            generation_input_sha256: shot.generationInputSha256,
            candidate_set_sha256: sha256Canonical({
              contract: "candidate-set/v1",
              candidates: shot.candidates.map((candidate) => ({
                id: candidate.id,
                ordinal: candidate.ordinal,
                artifactId: candidate.artifact.artifactId,
                sha256: candidate.artifact.sha256,
              })),
            }),
            selection_policy_sha256: policySha256,
          },
          output:
            selectedCandidate === undefined
              ? null
              : {
                  name: "image_selection",
                  artifactId: selectedCandidate.artifact.artifactId,
                  sha256: selectedCandidate.artifact.sha256,
                },
        };
      });
    return this.dagStateStore.reconcileEpisodeImageSelectionNodes(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episodeId,
      shots,
    );
  }

  async markEpisodeImageGenerationRunning(
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
    checkpoint: DagImageGenerationCheckpoint,
  ): Promise<DagStateDocument> {
    const { openProject, episode } =
      await this.episodeImageGenerationAuthority(episodeId);
    return this.dagStateStore.markEpisodeImageGenerationRunning(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      shotId,
      inputHashes,
      checkpoint,
    );
  }

  async resetEpisodeImageGenerationForUser(
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
  ): Promise<{ dag: DagStateDocument; projectRevision: string }> {
    const { openProject, episode } =
      await this.episodeImageGenerationAuthority(episodeId);
    const prepared = await this.prepareEpisodeCandidateGeneration(
      episode.id,
      openProject.revision,
      episode.promptManifest!.revision,
    );
    let dag: DagStateDocument | undefined;
    const resetDag = async () => {
      dag = await this.dagStateStore.resetEpisodeImageGenerationForUser(
        openProject.packagePath,
        openProject.manifest.id,
        episode.sourceId,
        episode.id,
        shotId,
        inputHashes,
      );
    };
    if (prepared.candidateManifest !== null) {
      const resetShotIds = new Set([shotId]);
      for (const prompt of prepared.promptManifest.document.prompts) {
        if (
          prompt.continuityReferenceShotId !== undefined &&
          resetShotIds.has(prompt.continuityReferenceShotId)
        ) {
          resetShotIds.add(prompt.shotId);
        }
      }
      const nextGeneration: CandidateManifestDocument = {
        ...structuredClone(prepared.candidateManifest.document),
        revision: prepared.candidateManifest.document.revision + 1,
        shots: prepared.candidateManifest.document.shots.map((shot) =>
          resetShotIds.has(shot.shotId)
            ? {
                shotId: shot.shotId,
                generationInputSha256: shot.generationInputSha256,
                candidates: [],
              }
            : structuredClone(shot),
        ),
      };
      await this.publishEpisodeCandidateManifest(
        nextGeneration,
        openProject.revision,
        resetDag,
      );
    } else {
      await resetDag();
    }
    if (dag === undefined) {
      throw new ProductionProblem(
        "images.state_invalid",
        "The Candidate Image Shot could not be reset for regeneration.",
      );
    }
    return { dag, projectRevision: this.inspect().revision };
  }

  async checkpointEpisodeImageGenerationSubmission(
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
    checkpoint: DagImageGenerationCheckpoint,
  ): Promise<DagStateDocument> {
    const { openProject, episode } =
      await this.episodeImageGenerationAuthority(episodeId);
    return this.dagStateStore.checkpointEpisodeImageGenerationSubmission(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      shotId,
      inputHashes,
      checkpoint,
    );
  }

  async markEpisodeImageGenerationWaiting(
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
    checkpoint: DagImageGenerationCheckpoint,
    reason: "login_required" | "verification_required" | "recovery_required",
  ): Promise<DagStateDocument> {
    const { openProject, episode } =
      await this.episodeImageGenerationAuthority(episodeId);
    return this.dagStateStore.markEpisodeImageGenerationWaiting(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      shotId,
      inputHashes,
      checkpoint,
      reason,
    );
  }

  async refreshEpisodeImageGenerationWaiting(
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
    reason: "login_required" | "verification_required" | "recovery_required",
  ): Promise<DagStateDocument> {
    const { openProject, episode } =
      await this.episodeImageGenerationAuthority(episodeId);
    return this.dagStateStore.refreshEpisodeImageGenerationWaiting(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      shotId,
      inputHashes,
      reason,
    );
  }

  async resumeEpisodeImageGeneration(
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
  ): Promise<DagStateDocument> {
    const { openProject, episode } =
      await this.episodeImageGenerationAuthority(episodeId);
    return this.dagStateStore.resumeEpisodeImageGeneration(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      shotId,
      inputHashes,
    );
  }

  async markEpisodeImageGenerationSucceeded(
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
    outputs: readonly DagArtifactOutput[],
  ): Promise<DagStateDocument> {
    const { openProject, episode } =
      await this.episodeImageGenerationAuthority(episodeId);
    return this.dagStateStore.markEpisodeImageGenerationSucceeded(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      shotId,
      inputHashes,
      outputs,
    );
  }

  async markEpisodeImageGenerationRecoveredStale(
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
  ): Promise<DagStateDocument> {
    const { openProject, episode } =
      await this.episodeImageGenerationAuthority(episodeId);
    return this.dagStateStore.markEpisodeImageGenerationRecoveredStale(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      shotId,
      inputHashes,
    );
  }

  async markEpisodeImageGenerationFailed(
    episodeId: string,
    shotId: string,
    inputHashes: DagImageGenerationInputHashes,
    problem: DagStateProblem,
  ): Promise<DagStateDocument> {
    const { openProject, episode } =
      await this.episodeImageGenerationAuthority(episodeId);
    return this.dagStateStore.markEpisodeImageGenerationFailed(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      shotId,
      inputHashes,
      problem,
    );
  }

  async inspectEpisodeImageGenerationDagState(
    episodeId: string,
  ): Promise<EpisodeImageGenerationDagState> {
    const { openProject, episode } =
      await this.episodeImageGenerationAuthority(episodeId);
    const dag = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const nodes = dag.nodes
      .filter(
        (node) =>
          node.type === "images.generate" &&
          node.scope.sourceId === episode.sourceId &&
          node.scope.episodeId === episode.id &&
          node.scope.shotId !== undefined,
      )
      .sort((left, right) =>
        left.scope.shotId!.localeCompare(right.scope.shotId!),
      );
    const interactionByNodeId = new Map(
      dag.pendingInteractions.map((interaction) => [
        interaction.nodeId,
        interaction,
      ]),
    );
    return {
      shots: nodes.map((node) => ({
        shotId: node.scope.shotId!,
        node,
        pendingInteraction: interactionByNodeId.get(node.id) ?? null,
      })),
    };
  }

  private async episodeImageGenerationAuthority(episodeId: string): Promise<{
    openProject: OpenProject;
    episode: ProjectManifest["episodes"][number];
  }> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    if (episode.promptManifest === undefined) {
      throw new ProductionProblem(
        "candidate_manifest.prompt_required",
        "Complete the Prompt Manifest before generating Candidate Images.",
      );
    }
    return { openProject, episode };
  }

  async persistStoryboardDirectorOutput(
    output: StoryboardDirectorOutputDocument,
    expectedAgentRunId: string,
    cadenceWindow?: Pick<
      StoryboardValidationExpectations,
      "coverageStartFrame" | "coverageEndFrame" | "shotSlots"
    >,
  ): Promise<{ relativePath: string; sha256: string }> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(
      openProject.manifest,
      output.episodeId,
    );
    const prepared = await this.prepareEpisodeStoryboardGeneration(
      episode.id,
      openProject.revision,
      episode.timelineRevision,
    );
    const validated = assertValidStoryboardDirectorOutput(output, {
      ...storyboardValidationExpectations(prepared, expectedAgentRunId),
      ...cadenceWindow,
    });
    const serialized = serializeBoundedEpisodeAgentDocument(
      validated,
      maximumStoryboardDirectorOutputBytes,
      "storyboard_director.resource_limit",
    );
    const outputSha256 = sha256(serialized);
    const relativePath = `agents/outputs/${outputSha256}.storyboard-director-output.json`;
    try {
      await assertAgentOutputStorageDirectories(openProject.packagePath);
      await createOrVerifyProjectStorageFile(
        openProject.packagePath,
        relativePath,
        serialized,
        maximumStoryboardDirectorOutputBytes,
        "storyboard_director_output",
        this.fileSystemBoundary,
      );
      await this.inspectVerifiedProject();
      return { relativePath, sha256: outputSha256 };
    } catch (error) {
      throw asProjectProblem("storyboard.save_failed", error);
    }
  }

  async readStoryboardDirectorOutput(
    relativePath: string,
    expectedSha256: string,
    cadenceWindow?: Pick<
      StoryboardValidationExpectations,
      "coverageStartFrame" | "coverageEndFrame" | "shotSlots"
    >,
  ): Promise<StoryboardDirectorOutputDocument | null> {
    const match =
      /^agents\/outputs\/([a-f0-9]{64})\.storyboard-director-output\.json$/u.exec(
        relativePath,
      );
    if (match?.[1] !== expectedSha256) {
      return null;
    }
    const openProject = await this.inspectVerifiedProject();
    try {
      const serialized = await readProjectStorageContentAddressedUtf8(
        openProject.packagePath,
        relativePath,
        maximumStoryboardDirectorOutputBytes,
        expectedSha256,
        "storyboard_director_output",
        this.fileSystemBoundary,
      );
      if (serialized === null) return null;
      const value = JSON.parse(serialized) as StoryboardDirectorOutputDocument;
      const episode = findEpisodeReference(
        openProject.manifest,
        value.episodeId,
      );
      const prepared = await this.prepareEpisodeStoryboardGeneration(
        episode.id,
        openProject.revision,
        episode.timelineRevision,
      );
      return assertValidStoryboardDirectorOutput(value, {
        ...storyboardValidationExpectations(prepared, value.agentRunId),
        ...cadenceWindow,
      });
    } catch (error) {
      if (
        error instanceof SyntaxError ||
        error instanceof StoryboardContractProblem
      ) {
        return null;
      }
      throw asProjectProblem("storyboard.invalid", error);
    }
  }

  async persistEpisodeStoryboard(
    document: StoryboardDocument,
    expectedProjectRevision: string,
    expectedTimelineRevision: number,
    inputHashes: DagStoryboardInputHashes,
  ): Promise<StoredStoryboardArtifact<StoryboardDocument>> {
    const prepared = await this.prepareEpisodeStoryboardGeneration(
      document.episodeId,
      expectedProjectRevision,
      expectedTimelineRevision,
    );
    const validated = assertValidStoryboardDocument(
      document,
      storyboardValidationExpectations(prepared, document.agentRunId),
    );
    const serialized = serializeBoundedEpisodeAgentDocument(
      validated,
      maximumStoryboardDocumentBytes,
      "storyboard.resource_limit",
    );
    const artifact = await this.persistEpisodeStoryboardJson(
      document.episodeId,
      "storyboard",
      serialized,
      maximumStoryboardDocumentBytes,
    );
    try {
      const current = await this.inspectVerifiedProject();
      if (current.revision !== expectedProjectRevision) {
        throw new ProductionProblem(
          "project.revision_stale",
          "The Project changed before the Storyboard could be saved.",
        );
      }
      const manifest: ProjectManifest = {
        ...current.manifest,
        updatedAt: new Date().toISOString(),
        episodes: current.manifest.episodes.map((candidate) => {
          if (candidate.id !== document.episodeId) return candidate;
          const {
            promptManifest: _stalePrompt,
            candidateManifest: _staleCandidates,
            candidateRebaseSource: _existingCandidateRebaseSource,
            selectionManifest: _staleSelectionManifest,
            ...withoutPrompt
          } = candidate;
          void _stalePrompt;
          const candidateRebaseSource =
            _staleCandidates ?? _existingCandidateRebaseSource;
          return {
            ...withoutPrompt,
            ...(candidateRebaseSource === undefined
              ? {}
              : {
                  candidateRebaseSource: structuredClone(candidateRebaseSource),
                  ...(_staleSelectionManifest === undefined
                    ? {}
                    : {
                        selectionManifest: structuredClone(
                          _staleSelectionManifest,
                        ),
                      }),
                }),
            storyboard: {
              relativePath: artifact.relativePath,
              sha256: artifact.sha256,
              revision: validated.revision,
              timelineSha256: validated.timelineSha256,
              beatMapSha256: validated.beatMapSha256,
              characterDesignsSha256: validated.characterDesignsSha256,
              approvalStatus: validated.approvalStatus,
            },
          };
        }),
      };
      assertProjectDocument(manifest);
      const stored = { document: validated, ...artifact };
      await this.replaceManifestWithDerivedState(
        manifest,
        expectedProjectRevision,
        () =>
          this.markEpisodeStoryboardSucceeded(
            document.episodeId,
            inputHashes,
            stored,
          ),
      );
      return stored;
    } catch (error) {
      throw asProjectProblem("storyboard.save_failed", error);
    }
  }

  async persistPromptWriterOutput(
    output: PromptWriterOutputDocument,
    expectedAgentRunId: string,
  ): Promise<{ relativePath: string; sha256: string }> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(
      openProject.manifest,
      output.episodeId,
    );
    const prepared = await this.prepareEpisodeStoryboardGeneration(
      episode.id,
      openProject.revision,
      episode.timelineRevision,
    );
    if (prepared.storyboard === null) {
      throw new ProductionProblem(
        "prompt_manifest.storyboard_required",
        "Save the current Storyboard before compiling prompts.",
      );
    }
    const validated = assertValidPromptWriterOutput(output, {
      projectId: prepared.projectId,
      sourceId: prepared.source.id,
      episodeId: prepared.episode.id,
      storyboardSha256: prepared.storyboard.sha256,
      characterDesignsSha256: prepared.characterDesignsSha256,
      imageGenerationConfigurationSha256:
        prepared.imageGenerationConfigurationSha256,
      agentRunId: expectedAgentRunId,
      storyboard: prepared.storyboard.document,
    });
    const serialized = serializeBoundedEpisodeAgentDocument(
      validated,
      maximumPromptWriterOutputBytes,
      "prompt_writer.resource_limit",
    );
    const outputSha256 = sha256(serialized);
    const relativePath = `agents/outputs/${outputSha256}.prompt-writer-output.json`;
    try {
      await assertAgentOutputStorageDirectories(openProject.packagePath);
      await createOrVerifyProjectStorageFile(
        openProject.packagePath,
        relativePath,
        serialized,
        maximumPromptWriterOutputBytes,
        "prompt_writer_output",
        this.fileSystemBoundary,
      );
      await this.inspectVerifiedProject();
      return { relativePath, sha256: outputSha256 };
    } catch (error) {
      throw asProjectProblem("prompt_manifest.save_failed", error);
    }
  }

  async readPromptWriterOutput(
    relativePath: string,
    expectedSha256: string,
  ): Promise<PromptWriterOutputDocument | null> {
    const match =
      /^agents\/outputs\/([a-f0-9]{64})\.prompt-writer-output\.json$/u.exec(
        relativePath,
      );
    if (match?.[1] !== expectedSha256) return null;
    const openProject = await this.inspectVerifiedProject();
    try {
      const serialized = await readProjectStorageContentAddressedUtf8(
        openProject.packagePath,
        relativePath,
        maximumPromptWriterOutputBytes,
        expectedSha256,
        "prompt_writer_output",
        this.fileSystemBoundary,
      );
      if (serialized === null) return null;
      const value = JSON.parse(serialized) as PromptWriterOutputDocument;
      const episode = findEpisodeReference(
        openProject.manifest,
        value.episodeId,
      );
      const prepared = await this.prepareEpisodeStoryboardGeneration(
        episode.id,
        openProject.revision,
        episode.timelineRevision,
      );
      if (prepared.storyboard === null) return null;
      return assertValidPromptWriterOutput(value, {
        projectId: prepared.projectId,
        sourceId: prepared.source.id,
        episodeId: prepared.episode.id,
        storyboardSha256: prepared.storyboard.sha256,
        characterDesignsSha256: prepared.characterDesignsSha256,
        imageGenerationConfigurationSha256:
          prepared.imageGenerationConfigurationSha256,
        agentRunId: value.agentRunId,
        storyboard: prepared.storyboard.document,
      });
    } catch (error) {
      if (
        error instanceof SyntaxError ||
        error instanceof StoryboardContractProblem
      )
        return null;
      throw asProjectProblem("prompt_manifest.invalid", error);
    }
  }

  async persistEpisodePromptManifest(
    document: PromptManifestDocument,
    expectedProjectRevision: string,
    expectedStoryboardRevision: number,
    inputHashes: DagPromptCompilationInputHashes,
    previousCandidateManifest: StoredCandidateManifestArtifact | null = null,
  ): Promise<StoredStoryboardArtifact<PromptManifestDocument>> {
    if (document.prompts.some(({ negativePrompt }) => negativePrompt !== "")) {
      throw new ProductionProblem(
        "prompt_manifest.invalid",
        "A new Prompt Manifest cannot contain a negative Prompt.",
      );
    }
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(
      openProject.manifest,
      document.episodeId,
    );
    const prepared = await this.prepareEpisodeStoryboardGeneration(
      episode.id,
      expectedProjectRevision,
      episode.timelineRevision,
    );
    if (
      prepared.storyboard === null ||
      prepared.storyboard.document.revision !== expectedStoryboardRevision
    ) {
      throw new ProductionProblem(
        "storyboard.revision_stale",
        "The Storyboard changed before the Prompt Manifest could be saved.",
      );
    }
    const validated = assertValidPromptManifest(document, {
      projectId: prepared.projectId,
      sourceId: prepared.source.id,
      episodeId: prepared.episode.id,
      storyboardSha256: prepared.storyboard.sha256,
      characterDesignsSha256: prepared.characterDesignsSha256,
      imageGenerationConfigurationSha256:
        prepared.imageGenerationConfigurationSha256,
      storyboard: prepared.storyboard.document,
      characterCatalog: prepared.characterCatalog,
      defaultImageModel: prepared.imageGeneration.model,
      quality: "2k",
    });
    let durableCandidateRebaseSource: StoredCandidateManifestArtifact | null =
      null;
    if (episode.candidateRebaseSource !== undefined) {
      try {
        durableCandidateRebaseSource =
          await this.readEpisodeCandidateRebaseSourceWithAuthority(
            openProject,
            episode,
            prepared.imageGenerationConfigurationSha256,
          );
      } catch (error) {
        if (!isCandidateRebaseSourceInvalid(error)) throw error;
      }
    }
    if (
      durableCandidateRebaseSource !== null &&
      previousCandidateManifest !== null &&
      (durableCandidateRebaseSource.relativePath !==
        previousCandidateManifest.relativePath ||
        durableCandidateRebaseSource.sha256 !==
          previousCandidateManifest.sha256)
    ) {
      throw candidateManifestInvalidProblem();
    }
    const candidateRebaseSource =
      episode.candidateRebaseSource === undefined
        ? previousCandidateManifest
        : durableCandidateRebaseSource;
    let selectionRebaseSource: StoredSelectionManifestArtifact | null = null;
    if (
      candidateRebaseSource !== null &&
      episode.selectionManifest !== undefined
    ) {
      try {
        selectionRebaseSource =
          await this.readEpisodeSelectionManifestWithAuthority(
            openProject,
            episode,
            candidateRebaseSource,
          );
      } catch (error) {
        if (
          !(error instanceof ProductionProblem) ||
          error.code !== "selection_manifest.invalid"
        ) {
          throw error;
        }
      }
    }
    const serialized = serializeBoundedEpisodeAgentDocument(
      validated,
      maximumPromptManifestBytes,
      "prompt_manifest.resource_limit",
    );
    const artifact = await this.persistEpisodeStoryboardJson(
      document.episodeId,
      "prompt-manifest",
      serialized,
      maximumPromptManifestBytes,
    );
    try {
      const current = await this.inspectVerifiedProject();
      if (current.revision !== expectedProjectRevision) {
        throw new ProductionProblem(
          "project.revision_stale",
          "The Project changed before the Prompt Manifest could be saved.",
        );
      }
      let rebasedCandidateManifest: StoredCandidateManifestArtifact | null =
        null;
      let rebasedSelectionManifest: StoredSelectionManifestArtifact | null =
        null;
      let rebasedShotGenerationInputs:
        PreparedEpisodeCandidateGeneration["shotGenerationInputs"] | null =
        null;
      if (candidateRebaseSource !== null) {
        try {
          const rebased = await this.persistRebasedEpisodeCandidateManifest(
            prepared,
            validated,
            artifact.sha256,
            candidateRebaseSource,
            selectionRebaseSource?.document ?? null,
          );
          rebasedCandidateManifest = rebased.manifest;
          rebasedShotGenerationInputs = rebased.shotGenerationInputs;
        } catch (error) {
          if (!isCandidateRebaseSourceInvalid(error)) throw error;
        }
      }
      if (rebasedCandidateManifest !== null) {
        const selectionDocument = reconcileSelectionManifest({
          candidateManifest: rebasedCandidateManifest.document,
          candidateManifestSha256: rebasedCandidateManifest.sha256,
          revision:
            selectionRebaseSource === null
              ? 1
              : selectionRebaseSource.document.revision + 1,
          previousSelectionManifest: selectionRebaseSource?.document ?? null,
        });
        const selectionSerialized = serializeBoundedEpisodeAgentDocument(
          selectionDocument,
          maximumSelectionManifestBytes,
          "selection_manifest.resource_limit",
        );
        rebasedSelectionManifest = {
          document: selectionDocument,
          ...(await this.persistEpisodeSelectionManifestJson(
            document.episodeId,
            selectionSerialized,
          )),
        };
      }
      const manifest: ProjectManifest = {
        ...current.manifest,
        updatedAt: new Date().toISOString(),
        episodes: current.manifest.episodes.map((candidate) => {
          if (candidate.id !== document.episodeId) return candidate;
          const {
            candidateManifest: _staleCandidates,
            candidateRebaseSource: _consumedCandidateRebaseSource,
            selectionManifest: _staleSelectionManifest,
            ...withoutCandidates
          } = candidate;
          void _staleCandidates;
          void _consumedCandidateRebaseSource;
          void _staleSelectionManifest;
          return {
            ...withoutCandidates,
            promptManifest: {
              relativePath: artifact.relativePath,
              sha256: artifact.sha256,
              revision: validated.revision,
              storyboardSha256: validated.storyboardSha256,
              characterDesignsSha256: validated.characterDesignsSha256,
              imageGenerationConfigurationSha256:
                validated.imageGenerationConfigurationSha256,
            },
            ...(rebasedCandidateManifest === null
              ? {}
              : {
                  candidateManifest: {
                    relativePath: rebasedCandidateManifest.relativePath,
                    sha256: rebasedCandidateManifest.sha256,
                    revision: rebasedCandidateManifest.document.revision,
                    promptManifestRevision:
                      rebasedCandidateManifest.document.promptManifestRevision,
                    promptManifestSha256:
                      rebasedCandidateManifest.document.promptManifestSha256,
                    imageGenerationConfigurationSha256:
                      rebasedCandidateManifest.document
                        .imageGenerationConfigurationSha256,
                  },
                  selectionManifest: {
                    relativePath: rebasedSelectionManifest!.relativePath,
                    sha256: rebasedSelectionManifest!.sha256,
                    revision: rebasedSelectionManifest!.document.revision,
                    candidateManifestRevision:
                      rebasedSelectionManifest!.document
                        .candidateManifestRevision,
                    candidateManifestSha256:
                      rebasedSelectionManifest!.document
                        .candidateManifestSha256,
                  },
                }),
          };
        }),
      };
      assertProjectDocument(manifest);
      const stored = { document: validated, ...artifact };
      await this.replaceManifestWithDerivedState(
        manifest,
        expectedProjectRevision,
        async () => {
          await this.markEpisodePromptCompilationSucceeded(
            document.episodeId,
            inputHashes,
            stored,
          );
          if (
            rebasedCandidateManifest !== null &&
            rebasedSelectionManifest !== null &&
            rebasedShotGenerationInputs !== null
          ) {
            const candidateByShotId = new Map(
              rebasedCandidateManifest.document.shots.map((shot) => [
                shot.shotId,
                shot,
              ]),
            );
            await this.dagStateStore.reconcileEpisodeImageGenerationNodes(
              openProject.packagePath,
              openProject.manifest.id,
              episode.sourceId,
              episode.id,
              stored.sha256,
              rebasedShotGenerationInputs.map(({ shotId, inputHashes }) => ({
                shotId,
                inputHashes,
                outputs: (candidateByShotId.get(shotId)?.candidates ?? []).map(
                  ({ artifact: candidateArtifact }) => ({
                    name: "candidate_image",
                    artifactId: candidateArtifact.artifactId,
                    sha256: candidateArtifact.sha256,
                  }),
                ),
              })),
            );
            await this.reconcileEpisodeImageSelectionNodes(
              episode.id,
              rebasedCandidateManifest,
              rebasedSelectionManifest,
            );
          }
        },
      );
      return stored;
    } catch (error) {
      throw asProjectProblem("prompt_manifest.save_failed", error);
    }
  }

  private async persistRebasedEpisodeCandidateManifest(
    prepared: PreparedEpisodeStoryboardGeneration,
    promptManifest: PromptManifestDocument,
    promptManifestSha256: string,
    previous: StoredCandidateManifestArtifact,
    previousSelection: SelectionManifestDocument | null,
  ): Promise<{
    manifest: StoredCandidateManifestArtifact;
    shotGenerationInputs: PreparedEpisodeCandidateGeneration["shotGenerationInputs"];
  }> {
    if (
      previous.document.projectId !== prepared.projectId ||
      previous.document.sourceId !== prepared.source.id ||
      previous.document.episodeId !== prepared.episode.id ||
      previous.document.imageGenerationConfigurationSha256 !==
        prepared.imageGenerationConfigurationSha256
    ) {
      throw candidateManifestInvalidProblem();
    }
    await this.verifyCandidateManifestArtifacts(
      prepared.packagePath,
      previous.document,
    );
    const { shotGenerationInputs } =
      await prepareCandidateGenerationInputAuthority({
        packagePath: prepared.packagePath,
        promptManifest,
        characterCatalog: prepared.characterCatalog,
        imageGenerationConfigurationSha256:
          prepared.imageGenerationConfigurationSha256,
        candidateManifest: previous.document,
        selectionManifest: previousSelection,
      });
    const previousByShotId = new Map(
      previous.document.shots.map((shot) => [shot.shotId, shot]),
    );
    const document: CandidateManifestDocument = {
      schemaVersion: 1,
      projectId: prepared.projectId,
      sourceId: prepared.source.id,
      episodeId: prepared.episode.id,
      revision: previous.document.revision + 1,
      promptManifestRevision: promptManifest.revision,
      promptManifestSha256,
      imageGenerationConfigurationSha256:
        prepared.imageGenerationConfigurationSha256,
      shots: shotGenerationInputs.map(({ shotId, inputHashes }) => {
        const previousShot = previousByShotId.get(shotId);
        return {
          shotId,
          generationInputSha256: inputHashes.generation_input_sha256,
          candidates:
            previousShot?.generationInputSha256 ===
            inputHashes.generation_input_sha256
              ? structuredClone(previousShot.candidates)
              : [],
          ...(previousShot?.generationInputSha256 ===
            inputHashes.generation_input_sha256 &&
          previousShot.incompleteReason !== undefined
            ? { incompleteReason: previousShot.incompleteReason }
            : {}),
        };
      }),
    };
    const validated = assertValidCandidateManifestDocument(document, {
      projectId: prepared.projectId,
      sourceId: prepared.source.id,
      episodeId: prepared.episode.id,
      revision: document.revision,
      promptManifestRevision: promptManifest.revision,
      promptManifestSha256,
      imageGenerationConfigurationSha256:
        prepared.imageGenerationConfigurationSha256,
      shotGenerationInputs: shotGenerationInputs.map(
        ({ shotId, inputHashes }) => ({
          shotId,
          generationInputSha256: inputHashes.generation_input_sha256,
        }),
      ),
    });
    await this.verifyCandidateManifestArtifacts(
      prepared.packagePath,
      validated,
    );
    const serialized = serializeBoundedEpisodeAgentDocument(
      validated,
      maximumCandidateManifestBytes,
      "candidate_manifest.resource_limit",
    );
    const artifact = await this.persistEpisodeCandidateManifestJson(
      prepared.episode.id,
      serialized,
    );
    return {
      manifest: { document: validated, ...artifact },
      shotGenerationInputs,
    };
  }

  private async persistEpisodeStoryboardJson(
    episodeId: string,
    kind: "storyboard" | "prompt-manifest",
    serialized: string,
    maximumBytes: number,
  ): Promise<{ relativePath: string; sha256: string }> {
    const openProject = await this.inspectVerifiedProject();
    findEpisodeReference(openProject.manifest, episodeId);
    const episodeDirectory = join(
      openProject.packagePath,
      "episodes",
      episodeId,
    );
    await assertRealDirectory(episodeDirectory);
    await createOrVerifyRealDirectory(join(episodeDirectory, "storyboard"));
    const artifactSha256 = sha256(serialized);
    const base = `episodes/${episodeId}/storyboard/${kind}.${artifactSha256}`;
    const standardPath = `${base}.json`;
    try {
      await createOrVerifyProjectStorageFile(
        openProject.packagePath,
        standardPath,
        serialized,
        maximumBytes,
        kind === "storyboard" ? "storyboard" : "prompt_manifest",
        this.fileSystemBoundary,
      );
      return { relativePath: standardPath, sha256: artifactSha256 };
    } catch (error) {
      if (
        !(await isRetainedDamagedRegularFile(
          join(openProject.packagePath, standardPath),
          maximumBytes,
          artifactSha256,
        ))
      ) {
        throw error;
      }
      const recoveryPath = `${base}.recovery-${randomUUID()}.json`;
      await createOrVerifyProjectStorageFile(
        openProject.packagePath,
        recoveryPath,
        serialized,
        maximumBytes,
        kind === "storyboard" ? "storyboard" : "prompt_manifest",
        this.fileSystemBoundary,
      );
      return { relativePath: recoveryPath, sha256: artifactSha256 };
    }
  }

  async restoreEpisodeStoryboardAuthority(input: {
    episodeId: string;
    expectedProjectRevision: string;
    storyboard: StoredStoryboardArtifact<StoryboardDocument>;
    promptManifest: StoredStoryboardArtifact<PromptManifestDocument> | null;
    candidateManifest: StoredCandidateManifestArtifact | null;
    selectionManifest: StoredSelectionManifestArtifact | null;
    imageGenerationDagState: EpisodeImageGenerationDagState | null;
    dagAuthority: DagEpisodeStoryboardAuthority;
    expectedCurrentAuthority: {
      storyboardSha256: string;
      promptManifestSha256: string | null;
    };
  }): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before the previous Storyboard could be restored.",
      );
    }
    const episode = findEpisodeReference(openProject.manifest, input.episodeId);
    if (
      (input.imageGenerationDagState !== null &&
        input.promptManifest === null) ||
      (input.candidateManifest !== null &&
        input.imageGenerationDagState === null) ||
      (input.selectionManifest !== null && input.candidateManifest === null)
    ) {
      throw new ProductionProblem(
        "storyboard.retry_restore_failed",
        "无法完整恢复此前的候选图执行状态。",
      );
    }
    if (
      episode.storyboard?.sha256 !==
        input.expectedCurrentAuthority.storyboardSha256 ||
      (episode.promptManifest?.sha256 ?? null) !==
        input.expectedCurrentAuthority.promptManifestSha256
    ) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Storyboard changed before the previous authority could be restored.",
      );
    }
    assertEpisodeStoryboardArtifactPath(
      episode.id,
      input.storyboard.relativePath,
      input.storyboard.sha256,
      "storyboard",
    );
    if (input.promptManifest !== null) {
      assertEpisodeStoryboardArtifactPath(
        episode.id,
        input.promptManifest.relativePath,
        input.promptManifest.sha256,
        "prompt-manifest",
      );
    }
    if (input.candidateManifest !== null) {
      if (input.promptManifest === null) {
        throw new ProductionProblem(
          "storyboard.retry_restore_failed",
          "Candidate Image authority cannot be restored without its Prompt Manifest.",
        );
      }
      assertEpisodeCandidateManifestArtifactPath(
        episode.id,
        input.candidateManifest.relativePath,
        input.candidateManifest.sha256,
      );
    }
    if (input.selectionManifest !== null) {
      assertEpisodeSelectionManifestArtifactPath(
        episode.id,
        input.selectionManifest.relativePath,
        input.selectionManifest.sha256,
      );
    }
    let storyboard: StoryboardDocument;
    let promptManifest: PromptManifestDocument | null;
    let candidateManifest: CandidateManifestDocument | null;
    let selectionManifest: SelectionManifestDocument | null;
    try {
      const [
        serializedStoryboard,
        serializedPromptManifest,
        serializedCandidateManifest,
        serializedSelectionManifest,
      ] = await Promise.all([
        readProjectStorageContentAddressedUtf8(
          openProject.packagePath,
          input.storyboard.relativePath,
          maximumStoryboardDocumentBytes,
          input.storyboard.sha256,
          "storyboard",
          this.fileSystemBoundary,
        ),
        input.promptManifest === null
          ? Promise.resolve(null)
          : readProjectStorageContentAddressedUtf8(
              openProject.packagePath,
              input.promptManifest.relativePath,
              maximumPromptManifestBytes,
              input.promptManifest.sha256,
              "prompt_manifest",
              this.fileSystemBoundary,
            ),
        input.candidateManifest === null
          ? Promise.resolve(null)
          : readProjectStorageContentAddressedUtf8(
              openProject.packagePath,
              input.candidateManifest.relativePath,
              maximumCandidateManifestBytes,
              input.candidateManifest.sha256,
              "candidate_manifest",
              this.fileSystemBoundary,
            ),
        input.selectionManifest === null
          ? Promise.resolve(null)
          : readProjectStorageContentAddressedUtf8(
              openProject.packagePath,
              input.selectionManifest.relativePath,
              maximumSelectionManifestBytes,
              input.selectionManifest.sha256,
              "selection_manifest",
              this.fileSystemBoundary,
            ),
      ]);
      if (
        serializedStoryboard === null ||
        (input.promptManifest !== null && serializedPromptManifest === null) ||
        (input.candidateManifest !== null &&
          serializedCandidateManifest === null) ||
        (input.selectionManifest !== null &&
          serializedSelectionManifest === null)
      ) {
        throw new ProductionProblem(
          "storyboard.retry_restore_failed",
          "The previous Storyboard files no longer match their checksums.",
        );
      }
      storyboard = assertValidStoryboardDocument(
        JSON.parse(serializedStoryboard),
      );
      promptManifest =
        input.promptManifest === null
          ? null
          : assertValidPromptManifest(JSON.parse(serializedPromptManifest!));
      candidateManifest =
        input.candidateManifest === null
          ? null
          : assertValidCandidateManifestDocument(
              JSON.parse(serializedCandidateManifest!),
              {
                projectId: openProject.manifest.id,
                sourceId: episode.sourceId,
                episodeId: episode.id,
                revision: input.candidateManifest.document.revision,
                promptManifestRevision: input.promptManifest!.document.revision,
                promptManifestSha256: input.promptManifest!.sha256,
                imageGenerationConfigurationSha256:
                  input.promptManifest!.document
                    .imageGenerationConfigurationSha256,
                shotGenerationInputs:
                  input.candidateManifest.document.shots.map(
                    ({ shotId, generationInputSha256 }) => ({
                      shotId,
                      generationInputSha256,
                    }),
                  ),
              },
            );
      if (candidateManifest !== null) {
        await this.verifyCandidateManifestArtifacts(
          openProject.packagePath,
          candidateManifest,
        );
      }
      selectionManifest =
        input.selectionManifest === null || candidateManifest === null
          ? null
          : assertValidSelectionManifestDocument(
              JSON.parse(serializedSelectionManifest!),
              {
                candidateManifest,
                candidateManifestSha256: input.candidateManifest!.sha256,
                revision: input.selectionManifest.document.revision,
              },
            );
    } catch (error) {
      if (error instanceof ProductionProblem) throw error;
      throw asProjectProblem("storyboard.retry_restore_failed", error);
    }
    if (
      storyboard.projectId !== openProject.manifest.id ||
      storyboard.sourceId !== episode.sourceId ||
      storyboard.episodeId !== episode.id ||
      storyboard.timelineSha256 !== episode.timelineSha256 ||
      input.dagAuthority.storyboard.output.sha256 !== input.storyboard.sha256 ||
      (input.promptManifest === null
        ? promptManifest !== null || input.dagAuthority.promptManifest !== null
        : promptManifest === null ||
          promptManifest.projectId !== openProject.manifest.id ||
          promptManifest.sourceId !== episode.sourceId ||
          promptManifest.episodeId !== episode.id ||
          promptManifest.storyboardSha256 !== input.storyboard.sha256 ||
          input.dagAuthority.promptManifest?.output.sha256 !==
            input.promptManifest.sha256) ||
      (input.candidateManifest === null
        ? candidateManifest !== null
        : candidateManifest === null ||
          promptManifest === null ||
          candidateManifest.promptManifestRevision !==
            promptManifest.revision ||
          candidateManifest.promptManifestSha256 !==
            input.promptManifest?.sha256 ||
          candidateManifest.imageGenerationConfigurationSha256 !==
            promptManifest.imageGenerationConfigurationSha256) ||
      (input.selectionManifest === null
        ? selectionManifest !== null
        : selectionManifest === null)
    ) {
      throw new ProductionProblem(
        "storyboard.retry_restore_failed",
        "The previous Storyboard authority no longer matches this Episode.",
      );
    }
    const manifest: ProjectManifest = {
      ...openProject.manifest,
      updatedAt: new Date().toISOString(),
      episodes: openProject.manifest.episodes.map((candidate) => {
        if (candidate.id !== episode.id) return candidate;
        const {
          promptManifest: discardedPromptManifest,
          candidateManifest: discardedCandidateManifest,
          candidateRebaseSource: discardedCandidateRebaseSource,
          selectionManifest: discardedSelectionManifest,
          ...candidateWithoutPromptManifest
        } = candidate;
        void discardedPromptManifest;
        void discardedCandidateManifest;
        void discardedCandidateRebaseSource;
        void discardedSelectionManifest;
        return {
          ...candidateWithoutPromptManifest,
          storyboard: {
            relativePath: input.storyboard.relativePath,
            sha256: input.storyboard.sha256,
            revision: storyboard.revision,
            timelineSha256: storyboard.timelineSha256,
            beatMapSha256: storyboard.beatMapSha256,
            characterDesignsSha256: storyboard.characterDesignsSha256,
            approvalStatus: storyboard.approvalStatus,
          },
          ...(input.promptManifest === null || promptManifest === null
            ? {}
            : {
                promptManifest: {
                  relativePath: input.promptManifest.relativePath,
                  sha256: input.promptManifest.sha256,
                  revision: promptManifest.revision,
                  storyboardSha256: promptManifest.storyboardSha256,
                  characterDesignsSha256: promptManifest.characterDesignsSha256,
                  imageGenerationConfigurationSha256:
                    promptManifest.imageGenerationConfigurationSha256,
                },
              }),
          ...(input.candidateManifest === null || candidateManifest === null
            ? {}
            : {
                candidateManifest: {
                  relativePath: input.candidateManifest.relativePath,
                  sha256: input.candidateManifest.sha256,
                  revision: candidateManifest.revision,
                  promptManifestRevision:
                    candidateManifest.promptManifestRevision,
                  promptManifestSha256: candidateManifest.promptManifestSha256,
                  imageGenerationConfigurationSha256:
                    candidateManifest.imageGenerationConfigurationSha256,
                },
              }),
          ...(input.selectionManifest === null || selectionManifest === null
            ? {}
            : {
                selectionManifest: {
                  relativePath: input.selectionManifest.relativePath,
                  sha256: input.selectionManifest.sha256,
                  revision: selectionManifest.revision,
                  candidateManifestRevision:
                    selectionManifest.candidateManifestRevision,
                  candidateManifestSha256:
                    selectionManifest.candidateManifestSha256,
                },
              }),
        };
      }),
    };
    assertProjectDocument(manifest);
    try {
      await this.replaceManifestWithDerivedState(
        manifest,
        input.expectedProjectRevision,
        async () => {
          await this.dagStateStore.reconcileEpisodeStoryboardAuthority(
            openProject.packagePath,
            openProject.manifest.id,
            episode.sourceId,
            episode.id,
            input.dagAuthority,
            input.imageGenerationDagState,
          );
          if (
            input.candidateManifest !== null &&
            input.selectionManifest !== null
          ) {
            await this.reconcileEpisodeImageSelectionNodes(
              episode.id,
              input.candidateManifest,
              input.selectionManifest,
            );
          }
        },
      );
    } catch (error) {
      if (error instanceof ProductionProblem) throw error;
      throw asProjectProblem("storyboard.retry_restore_failed", error);
    }
  }

  async markEpisodeStoryboardRunning(
    episodeId: string,
    inputHashes: DagStoryboardInputHashes,
    checkpoint: DagStoryboardCheckpoint,
  ): Promise<DagStateDocument> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    return this.dagStateStore.markEpisodeStoryboardRunning(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      inputHashes,
      checkpoint,
    );
  }

  async markEpisodeStoryboardSucceeded(
    episodeId: string,
    inputHashes: DagStoryboardInputHashes,
    artifact: StoredStoryboardArtifact<StoryboardDocument>,
  ): Promise<DagStateDocument> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    return this.dagStateStore.markEpisodeStoryboardSucceeded(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      inputHashes,
      {
        name: "storyboard_shots",
        artifactId: `artifact_storyboard_${episode.id}`,
        sha256: artifact.sha256,
      },
      artifact.document.approvalStatus,
    );
  }

  async markEpisodeStoryboardFailed(
    episodeId: string,
    inputHashes: DagStoryboardInputHashes,
    problem: AgentRunProblem,
  ): Promise<DagStateDocument> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    return this.dagStateStore.markEpisodeStoryboardFailed(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      inputHashes,
      episodeAgentDagProblem(problem, "storyboard.failed"),
    );
  }

  async markEpisodePromptCompilationRunning(
    episodeId: string,
    inputHashes: DagPromptCompilationInputHashes,
    checkpoint: DagPromptCompilationCheckpoint,
  ): Promise<DagStateDocument> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    return this.dagStateStore.markEpisodePromptCompilationRunning(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      inputHashes,
      checkpoint,
    );
  }

  async markEpisodePromptCompilationSucceeded(
    episodeId: string,
    inputHashes: DagPromptCompilationInputHashes,
    artifact: StoredStoryboardArtifact<PromptManifestDocument>,
  ): Promise<DagStateDocument> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    return this.dagStateStore.markEpisodePromptCompilationSucceeded(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      inputHashes,
      {
        name: "prompt_manifest",
        artifactId: `artifact_prompt_manifest_${episode.id}`,
        sha256: artifact.sha256,
      },
    );
  }

  async markEpisodePromptCompilationFailed(
    episodeId: string,
    inputHashes: DagPromptCompilationInputHashes,
    problem: AgentRunProblem,
  ): Promise<DagStateDocument> {
    const openProject = await this.inspectVerifiedProject();
    const episode = findEpisodeReference(openProject.manifest, episodeId);
    return this.dagStateStore.markEpisodePromptCompilationFailed(
      openProject.packagePath,
      openProject.manifest.id,
      episode.sourceId,
      episode.id,
      inputHashes,
      episodeAgentDagProblem(problem, "prompts.failed"),
    );
  }

  async inspectEpisodeStoryboardDagState(
    episodeId: string,
  ): Promise<EpisodeStoryboardDagState> {
    const openProject = await this.inspectVerifiedProject();
    findEpisodeReference(openProject.manifest, episodeId);
    const state = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const findNode = (type: string): DagStateNode | null =>
      state.nodes.find(
        (node) => node.type === type && node.scope.episodeId === episodeId,
      ) ?? null;
    return {
      storyboard: findNode("storyboard.generate"),
      review: findNode("storyboard.review"),
      promptCompilation: findNode("prompts.compile"),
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
      isScriptAnalysisLocalResumePending(analysisNode) ||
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
      model: openProject.manifest.narration.model ?? DEFAULT_NARRATION_MODEL,
      defaultVoice: {
        id: openProject.manifest.narration.voiceId,
        gender: openProject.manifest.narration.defaultGender,
      },
    };
  }

  async prepareEpisodeTimelineInput(
    sourceId: string,
    expectedSourceSha256: string,
  ): Promise<PreparedEpisodeTimelineInput> {
    const preparedNarration = await this.prepareNarrationInput(
      sourceId,
      expectedSourceSha256,
    );
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    const [storedAnalysis, narrationState] = await Promise.all([
      this.readSourceAnalysis(sourceId),
      this.inspectNarrationState(sourceId),
    ]);
    if (
      source.analysisPath === undefined ||
      source.narrationMasterPath === undefined ||
      source.narrationMasterSha256 === undefined ||
      storedAnalysis === null ||
      narrationState.master === null ||
      narrationState.lock?.status !== "succeeded" ||
      narrationState.lock.outputs.length !== 1 ||
      narrationState.lock.outputs[0]!.sha256 !== source.narrationMasterSha256
    ) {
      throw new ProductionProblem(
        "episode_timeline.narration_required",
        "Lock the current narration before creating Episodes.",
      );
    }
    let analysis: ScriptAnalysisDocument;
    try {
      analysis = assertValidScriptAnalysis(storedAnalysis, {
        sourceId,
        sourceSha256: source.sha256,
        agentRunId: narrationAnalysisRunId(storedAnalysis),
        sourceText: (await this.loadSourceScript(sourceId, source.sha256))
          .sourceText,
      });
    } catch (error) {
      throw new ProductionProblem(
        "episode_timeline.analysis_required",
        "Complete Script Analysis before creating Episodes.",
        { cause: error },
      );
    }
    const master = narrationState.master;
    if (
      master.spokenTextSha256 !== preparedNarration.spokenTextSha256 ||
      master.sourceId !== sourceId ||
      master.projectId !== openProject.manifest.id
    ) {
      throw new ProductionProblem(
        "episode_timeline.narration_stale",
        "The locked narration no longer matches the active spoken text.",
      );
    }
    return {
      projectId: openProject.manifest.id,
      projectRevision: openProject.revision,
      primaryAspectRatio: openProject.manifest.primaryAspectRatio,
      minimumStoryCompleteness:
        openProject.manifest.durationPolicy.minimumStoryCompleteness ?? 0.8,
      sourceLabel: source.originalFilename,
      sourceSha256: source.sha256,
      spokenText: preparedNarration.spokenText,
      analysis: {
        sha256: preparedNarration.analysisSha256,
        sourceId,
        narrationUnits: analysis.narrationUnits.map((unit) => ({
          id: unit.id,
          text: unit.text,
          sourceSpan: { ...unit.sourceSpan },
        })),
        boundaryCandidates: analysis.boundaryCandidates.map((candidate) => ({
          id: candidate.id,
          afterNarrationUnitId: candidate.afterNarrationUnitId,
          storyCompleteness: candidate.storyCompleteness,
        })),
      },
      narrationMaster: {
        id: master.id,
        sha256: source.narrationMasterSha256,
        sourceId,
        spokenTextSha256: master.spokenTextSha256,
        durationFrames: master.durationFrames,
        audio: {
          path: master.audio.path,
          sha256: master.audio.sha256,
          mediaType: master.audio.mediaType,
        },
        timingSegments: master.timestamps.segments.map((segment) => ({
          ...segment,
        })),
      },
    };
  }

  async beginEpisodeTimelineCompilation(
    input: BeginEpisodeTimelineCompilationInput,
  ): Promise<DagNarrationAlignmentInputHashes> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before Episode generation started.",
      );
    }
    const source = findSourceReference(openProject.manifest, input.sourceId);
    if (
      source.sha256 !== input.expectedSourceSha256 ||
      source.analysisPath === undefined ||
      analysisContentSha256(source.analysisPath) !==
        input.expectedAnalysisSha256 ||
      source.narrationMasterSha256 !== input.expectedNarrationMasterSha256
    ) {
      throw new ProductionProblem(
        "episode_timeline.input_changed",
        "The Source analysis or locked narration changed before Episode generation started.",
      );
    }
    const inputHashes = episodeTimelineCompilationInputHashes({
      sourceSha256: input.expectedSourceSha256,
      analysisSha256: input.expectedAnalysisSha256,
      spokenTextSha256: input.expectedSpokenTextSha256,
      narrationMasterSha256: input.expectedNarrationMasterSha256,
    });
    try {
      await this.dagStateStore.markEpisodeTimelineCompilationRunning(
        openProject.packagePath,
        openProject.manifest.id,
        source.id,
        inputHashes,
        {
          schemaVersion: 1,
          baselineProjectRevision: openProject.revision,
          baselineAuthoritySha256: episodeTimelineManifestAuthoritySha256(
            openProject.manifest,
            source.id,
          ),
        },
      );
      await this.inspectVerifiedProject();
      return inputHashes;
    } catch (error) {
      throw asProjectProblem("episode_timeline.state_save_failed", error);
    }
  }

  async failEpisodeTimelineCompilation(
    sourceId: string,
    inputHashes: DagNarrationAlignmentInputHashes,
    problem: { code: string; retryable: boolean },
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    findSourceReference(openProject.manifest, sourceId);
    try {
      await this.dagStateStore.markEpisodeTimelineCompilationFailed(
        openProject.packagePath,
        openProject.manifest.id,
        sourceId,
        inputHashes,
        {
          code: /^[a-z][a-z0-9_.-]{0,127}$/u.test(problem.code)
            ? problem.code
            : "episode_timeline.compile_failed",
          messageKey: "episode_timeline.compile_failed",
          severity: "error",
          retryable: problem.retryable,
        },
      );
      await this.inspectVerifiedProject();
    } catch (error) {
      throw asProjectProblem("episode_timeline.state_save_failed", error);
    }
  }

  async inspectEpisodeTimelineCompilationDagState(
    sourceId: string,
    verifiedMaster: NarrationMasterDocument | null,
  ): Promise<EpisodeTimelineCompilationDagState> {
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    if (
      verifiedMaster === null ||
      source.analysisPath === undefined ||
      source.narrationMasterSha256 === undefined ||
      verifiedMaster.projectId !== openProject.manifest.id ||
      verifiedMaster.sourceId !== source.id
    ) {
      return { status: null, problem: null };
    }
    const state = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    return episodeTimelineCompilationDagStateFromSnapshot({
      manifest: openProject.manifest,
      source,
      verifiedMaster,
      nodes: state.nodes,
    });
  }

  async persistEpisodeTimelineCompilation(
    input: PersistEpisodeTimelineCompilationInput,
  ): Promise<StoredEpisodeBundle[]> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before its Episodes could be saved.",
      );
    }
    const source = findSourceReference(openProject.manifest, input.sourceId);
    const activeMaster = await readNarrationMaster(
      openProject.packagePath,
      openProject.manifest.id,
      source,
      this.fileSystemBoundary,
    );
    if (
      source.sha256 !== input.expectedSourceSha256 ||
      source.analysisPath === undefined ||
      analysisContentSha256(source.analysisPath) !==
        input.expectedAnalysisSha256 ||
      source.narrationMasterSha256 !== input.expectedNarrationMasterSha256
    ) {
      throw new ProductionProblem(
        "episode_timeline.input_changed",
        "The Source analysis or locked narration changed before the Episodes were saved.",
      );
    }
    if (
      input.alignment.sourceId !== source.id ||
      input.alignment.bindings.analysisSha256 !==
        input.expectedAnalysisSha256 ||
      input.alignment.bindings.narrationMasterSha256 !==
        input.expectedNarrationMasterSha256 ||
      activeMaster === null ||
      input.alignment.bindings.spokenTextSha256 !==
        activeMaster.spokenTextSha256 ||
      input.compiledEpisodes.length === 0 ||
      input.compiledEpisodes.some(
        ({ episode, timeline }) =>
          episode.sourceId !== source.id ||
          timeline.sourceId !== source.id ||
          episode.narrationMasterSha256 !==
            input.expectedNarrationMasterSha256 ||
          !episodeTimelineMatchesProjectAuthority(
            openProject.manifest,
            source,
            activeMaster,
            episode,
            timeline,
          ),
      )
    ) {
      throw new ProductionProblem(
        "episode_timeline.output_invalid",
        "The compiled Episodes do not match their Source authority.",
      );
    }
    assertCompleteSourceEpisodePartition(
      input.compiledEpisodes.map(({ episode }) => episode),
      source.id,
      activeMaster.durationFrames,
    );
    assertVerifiedNarrationAlignmentArtifact(input.alignment);

    try {
      const [alignment, bundles] = await Promise.all([
        this.episodeTimelineStore.writeAlignment(
          openProject.packagePath,
          source.id,
          input.expectedNarrationMasterSha256,
          input.alignment,
        ),
        this.episodeTimelineStore.writeCompilation(
          openProject.packagePath,
          input.compiledEpisodes,
        ),
      ]);
      const updatedSource = {
        ...source,
        narrationAlignmentPath: alignment.relativePath,
        narrationAlignmentSha256: alignment.sha256,
      };
      const nextEpisodes = [
        ...openProject.manifest.episodes.filter(
          ({ sourceId }) => sourceId !== source.id,
        ),
        ...bundles.map(({ reference }) => reference),
      ];
      const manifest: ProjectManifest = {
        ...openProject.manifest,
        updatedAt: new Date().toISOString(),
        sources: openProject.manifest.sources.map((candidate) =>
          candidate.id === source.id ? updatedSource : candidate,
        ),
        episodes: nextEpisodes,
      };
      assertProjectDocument(manifest);
      await this.replaceManifestWithDerivedState(
        manifest,
        openProject.revision,
        () =>
          this.dagStateStore.reconcileEpisodeTimelineAuthority(
            openProject.packagePath,
            openProject.manifest.id,
            source.id,
            episodeTimelineDagAuthority(
              manifest,
              updatedSource,
              input.alignment,
              activeMaster.durationFrames,
            ),
          ),
      );
      return bundles;
    } catch (error) {
      throw asProjectProblem("episode_timeline.save_failed", error);
    }
  }

  async inspectEpisodeTimelineManifest(): Promise<{
    revision: string;
    sources: ProjectManifest["sources"];
    episodes: ProjectManifest["episodes"];
  }> {
    const openProject = await this.inspectVerifiedProject();
    return {
      revision: openProject.revision,
      sources: openProject.manifest.sources.map((source) => ({ ...source })),
      episodes: openProject.manifest.episodes.map((episode) => ({
        ...episode,
      })),
    };
  }

  async inspectEpisodeTimelineIndex(): Promise<ProjectEpisodeIndexSnapshot> {
    const openProject = await this.inspectVerifiedProject();
    const state = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const sourceNodes = indexDagSourceNodes(state);
    const episodesBySourceId = new Map<string, ProjectManifest["episodes"]>();
    const episodesById = new Map<string, ProjectManifest["episodes"][number]>();
    for (const episode of openProject.manifest.episodes) {
      episodesById.set(episode.id, episode);
      const references = episodesBySourceId.get(episode.sourceId);
      if (references === undefined) {
        episodesBySourceId.set(episode.sourceId, [episode]);
      } else {
        references.push(episode);
      }
    }
    for (const references of episodesBySourceId.values()) {
      references.sort(
        (left, right) =>
          left.ordinal - right.ordinal ||
          (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
      );
    }

    type AuthorityInspection = {
      hasCurrentLockedMaster: boolean;
      hasValidAlignment: boolean;
      lifecycle: EpisodeTimelineCompilationDagState;
      alignmentProblem: boolean;
    };
    const authorityBySourceId = new Map<string, AuthorityInspection>();
    const sourcesWithNarrationAuthority = openProject.manifest.sources.filter(
      (source) =>
        source.narrationMasterPath !== undefined ||
        source.narrationMasterSha256 !== undefined,
    );
    const inspectedAuthorities = await mapWithConcurrency(
      sourcesWithNarrationAuthority,
      maximumEpisodeIndexArtifactConcurrency,
      async (source): Promise<[string, AuthorityInspection]> => {
        const references = episodesBySourceId.get(source.id) ?? [];
        let currentMaster: NarrationMasterDocument | null = null;
        let lifecycle: EpisodeTimelineCompilationDagState = {
          status: null,
          problem: null,
        };
        try {
          const synthesis = sourceNodes.narration.get(source.id);
          if (synthesis === undefined) {
            throw new Error("The Narration Synthesis DAG node is unavailable.");
          }
          if (synthesis.checkpoint !== undefined) {
            assertNarrationGenerationCheckpoint(synthesis.checkpoint);
          }
          currentMaster = await readNarrationMaster(
            openProject.packagePath,
            openProject.manifest.id,
            source,
            this.fileSystemBoundary,
          );
          lifecycle = episodeTimelineCompilationDagStateFromSnapshot({
            manifest: openProject.manifest,
            source,
            verifiedMaster: currentMaster,
            nodes: episodeTimelineLifecycleNodes(
              sourceNodes,
              source.id,
              references,
            ),
            episodesById,
          });
        } catch {
          currentMaster = null;
        }
        let hasValidAlignment = false;
        let alignmentProblem = false;
        try {
          hasValidAlignment =
            (await this.readVerifiedNarrationAlignment(
              openProject,
              source,
              currentMaster,
            )) !== null;
        } catch {
          hasValidAlignment = false;
          alignmentProblem = references.length > 0;
        }
        return [
          source.id,
          {
            hasCurrentLockedMaster: currentMaster !== null,
            hasValidAlignment,
            lifecycle,
            alignmentProblem,
          },
        ];
      },
    );
    for (const [sourceId, authority] of inspectedAuthorities) {
      authorityBySourceId.set(sourceId, authority);
    }

    let authorityReconciliationRequired = false;
    const sources: ProjectEpisodeIndexSnapshot["sources"] =
      openProject.manifest.sources.map((source) => {
        const references = episodesBySourceId.get(source.id) ?? [];
        const authority = authorityBySourceId.get(source.id) ?? {
          hasCurrentLockedMaster: false,
          hasValidAlignment: false,
          lifecycle: { status: null, problem: null },
          alignmentProblem: false,
        };
        let status: ProjectEpisodeIndexSnapshot["sources"][number]["status"] =
          "not_ready";
        let problem: ProjectEpisodeIndexSnapshot["sources"][number]["problem"] =
          authority.alignmentProblem
            ? {
                code: "episode_timeline.alignment_invalid",
                retryable: true,
              }
            : null;
        if (
          references.length > 0 &&
          authority.hasCurrentLockedMaster &&
          !authority.hasValidAlignment &&
          problem === null
        ) {
          problem = {
            code: "episode_timeline.alignment_invalid",
            retryable: true,
          };
        }
        if (authority.hasCurrentLockedMaster) {
          status = "ready";
        }
        if (references.length > 0) {
          if (
            !authority.hasCurrentLockedMaster ||
            references.some(({ status: episodeStatus }) =>
              ["needs_attention", "processing"].includes(episodeStatus),
            ) ||
            !authority.hasValidAlignment
          ) {
            status = "stale";
            if (
              authority.hasCurrentLockedMaster &&
              !authority.hasValidAlignment
            ) {
              authorityReconciliationRequired = true;
            }
          } else {
            status = "ready";
          }
        }
        if (authority.lifecycle.status === "running") {
          status = "running";
          problem = null;
        } else if (authority.lifecycle.status === "failed") {
          status = "failed";
          problem = authority.lifecycle.problem;
        }
        return {
          sourceId: source.id,
          sourceLabel: source.originalFilename,
          status,
          episodes: references.map((episode) => ({
            id: episode.id,
            sourceId: episode.sourceId,
            ordinal: episode.ordinal,
            status: episode.status,
            actualDurationFrames: episode.actualDurationFrames,
            manualPaddingFrames: episode.manualPaddingFrames,
            sourceStartFrame: episode.sourceStartFrame,
            sourceEndFrame: episode.sourceEndFrame,
            timelineRevision: episode.timelineRevision,
          })),
          problem,
        };
      });
    if (authorityReconciliationRequired) {
      await this.reconcileEpisodeTimelineAuthorities();
    }
    return { projectRevision: openProject.revision, sources };
  }

  async stageEpisodeBgmTrack(input: {
    episodeId: string;
    sourcePath: string;
    expectedProjectRevision: string;
    expectedTimelineRevision: number;
  }): Promise<StagedEpisodeBgmTrack> {
    const openProject = await this.inspectVerifiedProject();
    const reference = assertEpisodeBgmRequestAuthority(
      openProject,
      input.episodeId,
      input.expectedProjectRevision,
      input.expectedTimelineRevision,
    );
    const bundle = await this.episodeTimelineStore.readEpisodeBundle(
      openProject.packagePath,
      reference,
    );
    await this.assertEpisodeTimelineBundleAuthority(openProject, bundle);
    const imported = await readLocalBgmTrack(
      input.sourcePath,
      this.fileSystemBoundary,
    );
    const trackSha256 = imported.file.sha256;
    const artifactId = `artifact_bgm_${trackSha256}`;
    const relativePath =
      `episodes/${reference.id}/bgm/assets/${artifactId}.` + imported.extension;
    const absolutePath = join(openProject.packagePath, relativePath);
    let storageAuthority: EpisodeBgmArtifactStorageAuthority;
    try {
      await ensureEpisodeBgmDirectories(openProject.packagePath, reference.id);
      await this.inspectVerifiedProject();
      const stored =
        await createOrVerifyEpisodeBgmStorageFileFromSourceWithAuthority(
          openProject.packagePath,
          relativePath,
          imported.sourcePath,
          imported.file,
          maximumBgmAudioBytes,
          this.fileSystemBoundary,
          "import_source",
        );
      storageAuthority = stored.storageAuthority;
      await this.inspectVerifiedProject();
    } catch (error) {
      throw asProjectProblem("bgm.import_failed", error);
    }
    return {
      projectRevision: openProject.revision,
      timelineRevision: reference.timelineRevision,
      timelineSha256: reference.timelineSha256,
      narrationMasterSha256: bundle.timeline.narrationMaster.sha256,
      episodeId: reference.id,
      episodeDurationFrames: bundle.timeline.durationFrames,
      artifactId,
      originalFilename: imported.originalFilename,
      relativePath,
      absolutePath,
      storageAuthority,
      sha256: trackSha256,
      mediaType: imported.mediaType,
    };
  }

  async markEpisodeBgmAnalysisWaitingForTools(
    staged: StagedEpisodeBgmTrack,
    analysisVersion: string,
  ): Promise<void> {
    const { openProject, reference, inputHashes } =
      await this.prepareEpisodeBgmAnalysisDag(staged, analysisVersion);
    await this.dagStateStore.markEpisodeBgmAnalysisWaitingForTools(
      openProject.packagePath,
      openProject.manifest.id,
      reference.sourceId,
      reference.id,
      inputHashes,
    );
  }

  async beginEpisodeBgmAnalysis(
    staged: StagedEpisodeBgmTrack,
    analysisVersion: string,
  ): Promise<void> {
    const { openProject, reference, inputHashes, checkpoint } =
      await this.prepareEpisodeBgmAnalysisDag(staged, analysisVersion);
    await this.dagStateStore.markEpisodeBgmAnalysisRunning(
      openProject.packagePath,
      openProject.manifest.id,
      reference.sourceId,
      reference.id,
      inputHashes,
      checkpoint,
    );
  }

  async failEpisodeBgmAnalysis(
    staged: StagedEpisodeBgmTrack,
    analysisVersion: string,
    problem: { code: string; retryable: boolean },
  ): Promise<void> {
    const { openProject, reference, inputHashes } =
      await this.prepareEpisodeBgmAnalysisDag(staged, analysisVersion);
    await this.dagStateStore.markEpisodeBgmAnalysisFailed(
      openProject.packagePath,
      openProject.manifest.id,
      reference.sourceId,
      reference.id,
      inputHashes,
      {
        code: problem.code,
        messageKey: "rhythm.problem.analysisFailed.body",
        severity: "error",
        retryable: problem.retryable,
      },
    );
  }

  private async prepareEpisodeBgmAnalysisDag(
    staged: StagedEpisodeBgmTrack,
    analysisVersion: string,
  ) {
    const openProject = await this.inspectVerifiedProject();
    const reference = assertEpisodeBgmRequestAuthority(
      openProject,
      staged.episodeId,
      staged.projectRevision,
      staged.timelineRevision,
    );
    const bundle = await this.episodeTimelineStore.readEpisodeBundle(
      openProject.packagePath,
      reference,
    );
    await this.assertEpisodeTimelineBundleAuthority(openProject, bundle);
    if (
      reference.timelineSha256 !== staged.timelineSha256 ||
      bundle.timeline.narrationMaster.sha256 !== staged.narrationMasterSha256
    ) {
      throw new ProductionProblem(
        "bgm.input_changed",
        "The Episode timing authority changed before BGM analysis started.",
      );
    }
    const current = await readEpisodeBeatMap(
      openProject.packagePath,
      reference,
      bundle.timeline.durationFrames,
      bundle.timeline.narrationMaster.sha256,
      this.fileSystemBoundary,
    );
    const reusableCurrent =
      current !== null && current.analysisVersion === analysisVersion
        ? current
        : null;
    const selectedTracks = [
      ...(reusableCurrent?.tracks ?? [])
        .filter(({ artifactId }) => artifactId !== staged.artifactId)
        .map(({ artifactId, sha256: trackSha256 }) => ({
          artifactId,
          sha256: trackSha256,
        })),
      { artifactId: staged.artifactId, sha256: staged.sha256 },
    ].sort((left, right) => left.artifactId.localeCompare(right.artifactId));
    const inputHashes = episodeBgmAnalysisInputHashes({
      timelineSha256: reference.timelineSha256,
      narrationMasterSha256: bundle.timeline.narrationMaster.sha256,
      tracks: selectedTracks,
      analysisVersion,
    });
    const checkpoint: DagBgmAnalysisCheckpoint = {
      schemaVersion: 1,
      baselineProjectRevision: openProject.revision,
      baselineBeatMapSha256: reference.bgm?.beatMapSha256 ?? null,
      baselineAnalysisInputHashes:
        current === null
          ? null
          : episodeBgmDagAuthority(
              reference,
              current,
              bundle.timeline.narrationMaster.sha256,
            ).analysis.inputHashes,
    };
    return { openProject, reference, inputHashes, checkpoint };
  }

  async persistEpisodeBgmTrackAnalysis(input: {
    staged: StagedEpisodeBgmTrack;
    analysisVersion: string;
    analysis: BgmTrackAnalysis;
  }): Promise<StoredEpisodeBgmState> {
    const analysis = assertBgmTrackAnalysis(input.analysis);
    if (
      input.analysisVersion.length === 0 ||
      input.analysisVersion.length > 128 ||
      /[\u0000-\u001f\u007f]/u.test(input.analysisVersion)
    ) {
      throw new ProductionProblem(
        "bgm.analysis_invalid",
        "The BGM analysis identity is invalid.",
      );
    }
    const openProject = await this.inspectVerifiedProject();
    const reference = assertEpisodeBgmRequestAuthority(
      openProject,
      input.staged.episodeId,
      input.staged.projectRevision,
      input.staged.timelineRevision,
    );
    const bundle = await this.episodeTimelineStore.readEpisodeBundle(
      openProject.packagePath,
      reference,
    );
    await this.assertEpisodeTimelineBundleAuthority(openProject, bundle);
    assertStagedBgmTrackAuthority(input.staged, openProject, reference, bundle);
    const stagedFile = await inspectEpisodeBgmStorageAudioWithAuthority(
      openProject.packagePath,
      input.staged.relativePath,
      maximumBgmAudioBytes,
      this.fileSystemBoundary,
      {
        code: "bgm.input_changed",
        message: "The imported BGM storage changed during analysis.",
      },
      "staged_track",
    );
    if (stagedFile.result.sha256 !== input.staged.sha256) {
      throw new ProductionProblem(
        "bgm.input_changed",
        "The imported BGM no longer matches its content identity.",
      );
    }

    const previous = await readEpisodeBeatMap(
      openProject.packagePath,
      reference,
      bundle.timeline.durationFrames,
      bundle.timeline.narrationMaster.sha256,
      this.fileSystemBoundary,
    );
    const currentLineage =
      previous !== null &&
      previous.timelineSha256 === reference.timelineSha256 &&
      previous.narrationMasterSha256 ===
        bundle.timeline.narrationMaster.sha256 &&
      previous.analysisVersion === input.analysisVersion;
    const previousTracks = currentLineage ? previous.tracks : [];
    const previousClips = currentLineage ? previous.mixPlan.clips : [];
    const track = {
      artifactId: input.staged.artifactId,
      originalFilename: input.staged.originalFilename,
      relativePath: input.staged.relativePath,
      sha256: input.staged.sha256,
      mediaType: input.staged.mediaType,
      ...analysis,
    };
    const tracks = [
      ...previousTracks.filter(
        ({ artifactId }) => artifactId !== input.staged.artifactId,
      ),
      track,
    ];
    const clipId = `bgm_clip_${input.staged.sha256.slice(0, 32)}`;
    const clips = previousClips.some(
      ({ artifactId }) => artifactId === input.staged.artifactId,
    )
      ? previousClips
      : [
          ...previousClips,
          createNarrationAlignedBgmMixClip({
            id: clipId,
            artifactId: input.staged.artifactId,
            timelineDurationFrames: bundle.timeline.durationFrames,
            sourceDurationFrames: analysis.durationFrames,
          }),
        ];
    const beatMap = assertBgmBeatMapDocument(
      {
        schemaVersion: 1,
        episodeId: reference.id,
        fps: 30,
        timelineSha256: reference.timelineSha256,
        narrationMasterSha256: bundle.timeline.narrationMaster.sha256,
        analysisVersion: input.analysisVersion,
        tracks,
        mixPlan: {
          snapToleranceFrames:
            currentLineage && previous !== null
              ? previous.mixPlan.snapToleranceFrames
              : DEFAULT_BGM_SNAP_TOLERANCE_FRAMES,
          ducking:
            currentLineage && previous !== null
              ? previous.mixPlan.ducking
              : {
                  enabled: true,
                  targetGainDb: -18,
                  attackFrames: 3,
                  releaseFrames: 12,
                },
          clips,
        },
      },
      bundle.timeline.durationFrames,
    );
    const serialized = serializeBgmBeatMap(beatMap);
    const beatMapSha256 = sha256(serialized);
    const beatMapPath = `episodes/${reference.id}/bgm/beat-map.${beatMapSha256}.json`;
    try {
      await ensureEpisodeBgmDirectories(openProject.packagePath, reference.id);
      await createOrVerifyEpisodeBgmStorageFile(
        openProject.packagePath,
        beatMapPath,
        serialized,
        maximumBeatMapBytes,
        this.fileSystemBoundary,
      );
      const manifest: ProjectManifest = {
        ...openProject.manifest,
        updatedAt: new Date().toISOString(),
        episodes: openProject.manifest.episodes.map((candidate) => {
          if (candidate.id !== reference.id) {
            return candidate;
          }
          return replaceEpisodeBeatMapAuthority(candidate, {
            beatMapPath,
            beatMapSha256,
          });
        }),
      };
      assertProjectDocument(manifest);
      await this.replaceManifestWithDerivedState(
        manifest,
        openProject.revision,
        () =>
          this.dagStateStore.reconcileEpisodeBgmAuthority(
            openProject.packagePath,
            openProject.manifest.id,
            reference.sourceId,
            reference.id,
            episodeBgmDagAuthority(
              findEpisodeReference(manifest, reference.id),
              beatMap,
              bundle.timeline.narrationMaster.sha256,
            ),
          ),
      );
    } catch (error) {
      throw asProjectProblem("bgm.analysis_save_failed", error);
    }
    return this.inspectEpisodeBgmState(reference.id);
  }

  async createNarrationLedEpisodeBeatMap(input: {
    episodeId: string;
    expectedProjectRevision: string;
    expectedTimelineRevision: number;
  }): Promise<StoredEpisodeBgmState> {
    const openProject = await this.inspectVerifiedProject();
    const reference = assertEpisodeBgmRequestAuthority(
      openProject,
      input.episodeId,
      input.expectedProjectRevision,
      input.expectedTimelineRevision,
    );
    const bundle = await this.episodeTimelineStore.readEpisodeBundle(
      openProject.packagePath,
      reference,
    );
    await this.assertEpisodeTimelineBundleAuthority(openProject, bundle);
    const current = await readEpisodeBeatMap(
      openProject.packagePath,
      reference,
      bundle.timeline.durationFrames,
      bundle.timeline.narrationMaster.sha256,
      this.fileSystemBoundary,
    );
    if (current !== null && isNarrationLedBeatMap(current)) {
      return this.inspectEpisodeBgmState(reference.id);
    }
    if (reference.bgm !== undefined) {
      throw new ProductionProblem(
        "bgm.narration_only_unavailable",
        "Remove the existing BGM plan before switching this Episode to narration-only rhythm.",
        { retryable: true },
      );
    }
    const beatMap = assertBgmBeatMapDocument(
      {
        schemaVersion: 1,
        episodeId: reference.id,
        fps: 30,
        timelineSha256: reference.timelineSha256,
        narrationMasterSha256: bundle.timeline.narrationMaster.sha256,
        analysisVersion: NARRATION_LED_BEAT_MAP_ANALYSIS_VERSION,
        tracks: [],
        mixPlan: {
          snapToleranceFrames: DEFAULT_BGM_SNAP_TOLERANCE_FRAMES,
          ducking: {
            enabled: true,
            targetGainDb: -18,
            attackFrames: 3,
            releaseFrames: 12,
          },
          clips: [],
        },
      },
      bundle.timeline.durationFrames,
    );
    try {
      await this.persistEpisodeBgmPlanWithinRevision(
        openProject,
        reference,
        beatMap,
        bundle.timeline.narrationMaster.sha256,
      );
    } catch (error) {
      throw asProjectProblem("bgm.narration_only_save_failed", error);
    }
    return this.inspectEpisodeBgmState(reference.id);
  }

  async prepareEpisodeBgmRoughMix(input: {
    episodeId: string;
    expectedProjectRevision: string;
    expectedTimelineRevision: number;
    snapToleranceFrames: number;
  }): Promise<PreparedEpisodeBgmRoughMix> {
    if (
      !Number.isSafeInteger(input.snapToleranceFrames) ||
      input.snapToleranceFrames < 0 ||
      input.snapToleranceFrames > 90
    ) {
      throw new ProductionProblem(
        "bgm.plan_invalid",
        "The visual beat snap tolerance is outside the supported range.",
      );
    }
    const openProject = await this.inspectVerifiedProject();
    const reference = assertEpisodeBgmRequestAuthority(
      openProject,
      input.episodeId,
      input.expectedProjectRevision,
      input.expectedTimelineRevision,
    );
    const bundle = await this.episodeTimelineStore.readEpisodeBundle(
      openProject.packagePath,
      reference,
    );
    await this.assertEpisodeTimelineBundleAuthority(openProject, bundle);
    const current = await readEpisodeBeatMap(
      openProject.packagePath,
      reference,
      bundle.timeline.durationFrames,
      bundle.timeline.narrationMaster.sha256,
      this.fileSystemBoundary,
    );
    if (
      current === null ||
      current.timelineSha256 !== reference.timelineSha256 ||
      current.narrationMasterSha256 !== bundle.timeline.narrationMaster.sha256
    ) {
      throw new ProductionProblem(
        "bgm.selection_required",
        "Select and analyze BGM before generating the rough mix.",
      );
    }
    const beatMap =
      input.snapToleranceFrames === current.mixPlan.snapToleranceFrames
        ? current
        : assertBgmBeatMapDocument(
            {
              ...current,
              mixPlan: {
                ...current.mixPlan,
                snapToleranceFrames: input.snapToleranceFrames,
              },
            },
            bundle.timeline.durationFrames,
          );
    if (beatMap !== current) {
      await this.persistEpisodeBgmPlanWithinRevision(
        openProject,
        reference,
        beatMap,
        bundle.timeline.narrationMaster.sha256,
      );
      const refreshed = await this.inspectVerifiedProject();
      return this.prepareEpisodeBgmRoughMix({
        ...input,
        expectedProjectRevision: refreshed.revision,
      });
    }
    const referencedArtifactIds = [
      ...new Set(beatMap.mixPlan.clips.map(({ artifactId }) => artifactId)),
    ];
    const tracks: PreparedEpisodeBgmRoughMix["tracks"] = [];
    for (const artifactId of referencedArtifactIds) {
      const track = beatMap.tracks.find(
        (candidate) => candidate.artifactId === artifactId,
      )!;
      tracks.push(
        await verifyEpisodeBgmTrackForRoughMix(
          openProject.packagePath,
          track,
          this.fileSystemBoundary,
        ),
      );
    }
    const narrationPath = join(
      openProject.packagePath,
      bundle.timeline.narrationMaster.audio.path,
    );
    const narrationStorageAuthority =
      await verifyEpisodeBgmNarrationForRoughMix(
        openProject.packagePath,
        bundle.timeline.narrationMaster.audio.path,
        bundle.timeline.narrationMaster.audio.sha256,
        this.fileSystemBoundary,
      );
    return {
      projectRevision: openProject.revision,
      timelineRevision: reference.timelineRevision,
      episodeId: reference.id,
      episodeDurationFrames: bundle.timeline.durationFrames,
      narration: {
        path: narrationPath,
        sha256: bundle.timeline.narrationMaster.audio.sha256,
        sourceStartFrame: bundle.timeline.sourceStartFrame,
        sourceEndFrame: bundle.timeline.sourceEndFrame,
        storageAuthority: narrationStorageAuthority,
      },
      speechRanges: bundle.timeline.narrationSegments.map(
        ({ startFrame, endFrame }) => ({ startFrame, endFrame }),
      ),
      beatMap,
      tracks,
    };
  }

  async beginEpisodeBgmRoughMix(
    prepared: PreparedEpisodeBgmRoughMix,
  ): Promise<void> {
    const { openProject, reference, inputHashes, checkpoint } =
      await this.prepareEpisodeBgmRoughMixDag(prepared);
    await this.dagStateStore.markEpisodeBgmRoughMixRunning(
      openProject.packagePath,
      openProject.manifest.id,
      reference.sourceId,
      reference.id,
      inputHashes,
      checkpoint,
    );
  }

  async failEpisodeBgmRoughMix(
    prepared: PreparedEpisodeBgmRoughMix,
    problem: { code: string; retryable: boolean },
  ): Promise<void> {
    const { openProject, reference, inputHashes } =
      await this.prepareEpisodeBgmRoughMixDag(prepared);
    await this.dagStateStore.markEpisodeBgmRoughMixFailed(
      openProject.packagePath,
      openProject.manifest.id,
      reference.sourceId,
      reference.id,
      inputHashes,
      {
        code: problem.code,
        messageKey:
          problem.code === "bgm.resource_limit"
            ? "rhythm.problem.resourceLimit.body"
            : "rhythm.problem.roughMixFailed.body",
        severity: "error",
        retryable: problem.retryable,
      },
    );
  }

  private async prepareEpisodeBgmRoughMixDag(
    prepared: PreparedEpisodeBgmRoughMix,
  ) {
    const openProject = await this.inspectVerifiedProject();
    const reference = assertEpisodeBgmRequestAuthority(
      openProject,
      prepared.episodeId,
      prepared.projectRevision,
      prepared.timelineRevision,
    );
    const bundle = await this.episodeTimelineStore.readEpisodeBundle(
      openProject.packagePath,
      reference,
    );
    await this.assertEpisodeTimelineBundleAuthority(openProject, bundle);
    const current = await readEpisodeBeatMap(
      openProject.packagePath,
      reference,
      bundle.timeline.durationFrames,
      bundle.timeline.narrationMaster.sha256,
      this.fileSystemBoundary,
    );
    if (
      current === null ||
      reference.bgm === undefined ||
      serializeBgmBeatMap(current) !== serializeBgmBeatMap(prepared.beatMap)
    ) {
      throw new ProductionProblem(
        "bgm.input_changed",
        "The BGM plan changed before rough-mix rendering started.",
      );
    }
    const inputHashes: DagBgmRoughMixInputHashes = {
      timeline_sha256: reference.timelineSha256,
      narration_master_sha256: current.narrationMasterSha256,
      beat_map_sha256: reference.bgm.beatMapSha256,
      mix_plan_sha256: sha256(JSON.stringify(current.mixPlan)),
    };
    const checkpoint: DagBgmRoughMixCheckpoint = {
      schemaVersion: 1,
      baselineProjectRevision: openProject.revision,
      baselineRoughMixSha256: reference.bgm.roughMix?.sha256 ?? null,
    };
    return { openProject, reference, inputHashes, checkpoint };
  }

  async saveEpisodeBgmPlan(input: {
    episodeId: string;
    expectedProjectRevision: string;
    expectedTimelineRevision: number;
    plan: BgmBeatMapDocument["mixPlan"];
  }): Promise<StoredEpisodeBgmState> {
    const openProject = await this.inspectVerifiedProject();
    const reference = assertEpisodeBgmRequestAuthority(
      openProject,
      input.episodeId,
      input.expectedProjectRevision,
      input.expectedTimelineRevision,
    );
    const bundle = await this.episodeTimelineStore.readEpisodeBundle(
      openProject.packagePath,
      reference,
    );
    await this.assertEpisodeTimelineBundleAuthority(openProject, bundle);
    const current = await readEpisodeBeatMap(
      openProject.packagePath,
      reference,
      bundle.timeline.durationFrames,
      bundle.timeline.narrationMaster.sha256,
      this.fileSystemBoundary,
    );
    if (
      current === null ||
      current.timelineSha256 !== reference.timelineSha256 ||
      current.narrationMasterSha256 !== bundle.timeline.narrationMaster.sha256
    ) {
      throw new ProductionProblem(
        "bgm.selection_required",
        "Select and analyze BGM before editing the mix plan.",
      );
    }
    const beatMap = assertBgmBeatMapDocument(
      { ...current, mixPlan: structuredClone(input.plan) },
      bundle.timeline.durationFrames,
    );
    try {
      await this.persistEpisodeBgmPlanWithinRevision(
        openProject,
        reference,
        beatMap,
        bundle.timeline.narrationMaster.sha256,
      );
    } catch (error) {
      throw asProjectProblem("bgm.plan_save_failed", error);
    }
    return this.inspectEpisodeBgmState(reference.id);
  }

  async persistEpisodeBgmRoughMix(input: {
    prepared: PreparedEpisodeBgmRoughMix;
    output: BgmRoughMixOutput;
  }): Promise<StoredEpisodeBgmState> {
    const output = assertBgmRoughMixArtifact(
      input.output,
      input.prepared.episodeDurationFrames,
      input.output.audioFile.path,
    );
    const openProject = await this.inspectVerifiedProject();
    const reference = assertEpisodeBgmRequestAuthority(
      openProject,
      input.prepared.episodeId,
      input.prepared.projectRevision,
      input.prepared.timelineRevision,
    );
    const bundle = await this.episodeTimelineStore.readEpisodeBundle(
      openProject.packagePath,
      reference,
    );
    await this.assertEpisodeTimelineBundleAuthority(openProject, bundle);
    const current = await readEpisodeBeatMap(
      openProject.packagePath,
      reference,
      bundle.timeline.durationFrames,
      bundle.timeline.narrationMaster.sha256,
      this.fileSystemBoundary,
    );
    if (
      current === null ||
      serializeBgmBeatMap(current) !==
        serializeBgmBeatMap(input.prepared.beatMap) ||
      input.prepared.episodeDurationFrames !== bundle.timeline.durationFrames
    ) {
      throw new ProductionProblem(
        "bgm.input_changed",
        "The BGM plan changed before the rough mix could be saved.",
      );
    }
    const outputFile = await inspectBgmAudioFile(
      output.audioFile.path,
      maximumBgmAudioBytes,
      {
        purpose: "rough_mix_output",
        boundary: this.fileSystemBoundary,
        requireSingleLink: true,
      },
    );
    if (
      outputFile.byteLength !== output.audioFile.byteLength ||
      outputFile.sha256 !== output.audioFile.sha256
    ) {
      throw new ProductionProblem(
        "bgm.mix_invalid",
        "The rendered rough mix does not match its output identity.",
      );
    }
    assertPcmWaveMetadata(outputFile.header, outputFile.byteLength, {
      durationFrames: output.durationFrames,
      sampleRateHz: output.sampleRateHz,
      channels: output.channels,
    });
    const standardRelativePath = `episodes/${reference.id}/bgm/rough-mix.${output.audioFile.sha256}.wav`;
    let relativePath = standardRelativePath;
    const declaredRoughMix = reference.bgm?.roughMix;
    if (declaredRoughMix?.sha256 === output.audioFile.sha256) {
      try {
        await verifyEpisodeBgmRoughMixAuthority(
          openProject.packagePath,
          declaredRoughMix,
          this.fileSystemBoundary,
        );
        relativePath = declaredRoughMix.relativePath;
      } catch (error) {
        if (!isEpisodeBgmRoughMixInvalidProblem(error)) {
          throw error;
        }
        if (
          !isMissingEpisodeBgmRoughMixProblem(error) ||
          declaredRoughMix.relativePath !== standardRelativePath
        ) {
          relativePath =
            `episodes/${reference.id}/bgm/rough-mix.${output.audioFile.sha256}.` +
            `recovery-${randomUUID()}.wav`;
        }
      }
    }
    try {
      await ensureEpisodeBgmDirectories(openProject.packagePath, reference.id);
      await createOrVerifyEpisodeBgmStorageFileFromSourceWithAuthority(
        openProject.packagePath,
        relativePath,
        output.audioFile.path,
        outputFile,
        maximumBgmAudioBytes,
        this.fileSystemBoundary,
        "rough_mix_output",
      );
      const manifest: ProjectManifest = {
        ...openProject.manifest,
        updatedAt: new Date().toISOString(),
        episodes: openProject.manifest.episodes.map((candidate) =>
          candidate.id === reference.id
            ? {
                ...candidate,
                bgm: {
                  beatMapPath: reference.bgm!.beatMapPath,
                  beatMapSha256: reference.bgm!.beatMapSha256,
                  roughMix: {
                    relativePath,
                    sha256: output.audioFile.sha256,
                    mediaType: output.mediaType,
                    durationFrames: output.durationFrames,
                    sampleRateHz: 48_000,
                    channels: 2,
                    integratedLoudnessLufs: output.integratedLoudnessLufs,
                  },
                },
              }
            : candidate,
        ),
      };
      assertProjectDocument(manifest);
      await this.replaceManifestWithDerivedState(
        manifest,
        openProject.revision,
        () =>
          this.dagStateStore.reconcileEpisodeBgmAuthority(
            openProject.packagePath,
            openProject.manifest.id,
            reference.sourceId,
            reference.id,
            episodeBgmDagAuthority(
              findEpisodeReference(manifest, reference.id),
              current,
              bundle.timeline.narrationMaster.sha256,
            ),
          ),
      );
    } catch (error) {
      throw asProjectProblem("bgm.mix_save_failed", error);
    }
    return this.inspectEpisodeBgmState(reference.id);
  }

  async inspectEpisodeBgmState(
    episodeId: string,
  ): Promise<StoredEpisodeBgmState> {
    const openProject = await this.inspectVerifiedProject();
    const reference = findEpisodeReference(openProject.manifest, episodeId);
    const bundle = await this.episodeTimelineStore.readEpisodeBundle(
      openProject.packagePath,
      reference,
    );
    await this.assertEpisodeTimelineBundleAuthority(openProject, bundle);
    const beatMap = await readEpisodeBeatMap(
      openProject.packagePath,
      reference,
      bundle.timeline.durationFrames,
      bundle.timeline.narrationMaster.sha256,
      this.fileSystemBoundary,
    );
    const declaredRoughMix = reference.bgm?.roughMix ?? null;
    let roughMix = declaredRoughMix;
    let roughMixProblem: StoredEpisodeBgmState["problem"] = null;
    if (declaredRoughMix !== null) {
      try {
        await verifyEpisodeBgmRoughMixAuthority(
          openProject.packagePath,
          declaredRoughMix,
          this.fileSystemBoundary,
        );
      } catch (error) {
        if (!isEpisodeBgmRoughMixInvalidProblem(error)) {
          throw error;
        }
        roughMix = null;
        roughMixProblem = { code: "bgm.mix_invalid", retryable: true };
      }
    }
    const dagState = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const problemNode = dagState.nodes.find(
      (node) =>
        node.scope.episodeId === reference.id &&
        ["bgm.select_and_analyze", "bgm.rough_mix"].includes(node.type) &&
        ["waiting_for_user", "failed"].includes(node.status) &&
        node.problem !== undefined,
    );
    return {
      projectRevision: openProject.revision,
      timelineRevision: reference.timelineRevision,
      episodeId: reference.id,
      beatMap,
      roughMix: roughMix === null ? null : { ...roughMix },
      problem:
        roughMixProblem ??
        (problemNode?.problem === undefined
          ? null
          : {
              code:
                problemNode.type === "bgm.rough_mix" &&
                problemNode.problem.code === "bgm.input_invalid"
                  ? "bgm.rough_mix_failed"
                  : problemNode.problem.code,
              retryable: problemNode.problem.retryable,
            }),
    };
  }

  async inspectEpisodeBgmAudioReference(
    episodeId: string,
    target: { kind: "track"; artifactId: string } | { kind: "rough_mix" },
  ): Promise<StoredEpisodeBgmAudioReference> {
    const openProject = await this.inspectVerifiedProject();
    const reference = findEpisodeReference(openProject.manifest, episodeId);
    const bundle = await this.episodeTimelineStore.readEpisodeBundle(
      openProject.packagePath,
      reference,
    );
    await this.assertEpisodeTimelineBundleAuthority(openProject, bundle);
    const beatMap = await readEpisodeBeatMap(
      openProject.packagePath,
      reference,
      bundle.timeline.durationFrames,
      bundle.timeline.narrationMaster.sha256,
      this.fileSystemBoundary,
    );
    if (target.kind === "track") {
      const track = beatMap?.tracks.find(
        ({ artifactId }) => artifactId === target.artifactId,
      );
      if (track === undefined) {
        throw new ProductionProblem(
          "bgm.audio_not_found",
          "The selected BGM audio is no longer available.",
        );
      }
      const extension = bgmExtensionForMediaType(track.mediaType);
      if (
        track.artifactId !== `artifact_bgm_${track.sha256}` ||
        track.relativePath !==
          `episodes/${reference.id}/bgm/assets/${track.artifactId}.${extension}`
      ) {
        throw new ProductionProblem(
          "bgm.audio_invalid",
          "The selected BGM audio reference is invalid.",
        );
      }
      const verified = await inspectEpisodeBgmStorageAudioWithAuthority(
        openProject.packagePath,
        track.relativePath,
        maximumBgmAudioBytes,
        this.fileSystemBoundary,
        {
          code: "bgm.audio_invalid",
          message: "The selected BGM audio is unavailable.",
        },
        "staged_track",
      );
      if (
        verified.result.sha256 !== track.sha256 ||
        !hasExpectedAudioSignature(verified.result.header, extension)
      ) {
        throw new ProductionProblem(
          "bgm.audio_invalid",
          "The selected BGM audio no longer matches its identity.",
        );
      }
      return {
        mediaType: track.mediaType,
        relativePath: track.relativePath,
        sha256: track.sha256,
      };
    }
    const roughMix = reference.bgm?.roughMix;
    if (roughMix === undefined) {
      throw new ProductionProblem(
        "bgm.audio_not_found",
        "Generate a rough mix before previewing it.",
      );
    }
    const verified = await inspectEpisodeBgmStorageAudioWithAuthority(
      openProject.packagePath,
      roughMix.relativePath,
      maximumBgmAudioBytes,
      this.fileSystemBoundary,
      {
        code: "bgm.audio_invalid",
        message: "The rough mix audio is unavailable.",
      },
      "published_audio",
    );
    if (verified.result.sha256 !== roughMix.sha256) {
      throw new ProductionProblem(
        "bgm.audio_invalid",
        "The rough mix no longer matches its identity.",
      );
    }
    assertPcmWaveMetadata(
      verified.result.header,
      verified.result.byteLength,
      roughMix,
    );
    return {
      mediaType: roughMix.mediaType,
      relativePath: roughMix.relativePath,
      sha256: roughMix.sha256,
    };
  }

  private async persistEpisodeBgmPlanWithinRevision(
    openProject: OpenProject,
    reference: ProjectManifest["episodes"][number],
    beatMap: BgmBeatMapDocument,
    narrationMasterSha256: string,
  ): Promise<void> {
    const serialized = serializeBgmBeatMap(beatMap);
    const beatMapSha256 = sha256(serialized);
    const beatMapPath = `episodes/${reference.id}/bgm/beat-map.${beatMapSha256}.json`;
    await ensureEpisodeBgmDirectories(openProject.packagePath, reference.id);
    await createOrVerifyEpisodeBgmStorageFile(
      openProject.packagePath,
      beatMapPath,
      serialized,
      maximumBeatMapBytes,
      this.fileSystemBoundary,
    );
    const manifest: ProjectManifest = {
      ...openProject.manifest,
      updatedAt: new Date().toISOString(),
      episodes: openProject.manifest.episodes.map((candidate) => {
        if (candidate.id !== reference.id) {
          return candidate;
        }
        return replaceEpisodeBeatMapAuthority(candidate, {
          beatMapPath,
          beatMapSha256,
        });
      }),
    };
    assertProjectDocument(manifest);
    await this.replaceManifestWithDerivedState(
      manifest,
      openProject.revision,
      () =>
        this.dagStateStore.reconcileEpisodeBgmAuthority(
          openProject.packagePath,
          openProject.manifest.id,
          reference.sourceId,
          reference.id,
          episodeBgmDagAuthority(
            findEpisodeReference(manifest, reference.id),
            beatMap,
            narrationMasterSha256,
          ),
        ),
    );
  }

  async inspectNarrationAlignmentArtifact(
    sourceId: string,
    verifiedMaster?: NarrationMasterDocument | null,
  ): Promise<VerifiedNarrationAlignmentArtifact | null> {
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    return this.readVerifiedNarrationAlignment(
      openProject,
      source,
      verifiedMaster,
    );
  }

  async reconcileEpisodeTimelineAuthorities(): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const state = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const lockedSourceIds = new Set(
      state.nodes
        .filter(
          (node) =>
            node.type === "narration.lock" &&
            node.status === "succeeded" &&
            node.scope.sourceId !== undefined,
        )
        .map((node) => node.scope.sourceId!),
    );
    for (const source of openProject.manifest.sources) {
      if (!lockedSourceIds.has(source.id)) {
        continue;
      }
      let authority: DagEpisodeTimelineAuthority | null = null;
      try {
        const activeMaster = await readNarrationMaster(
          openProject.packagePath,
          openProject.manifest.id,
          source,
          this.fileSystemBoundary,
        );
        const lifecycleNode = state.nodes.find(
          (node) =>
            node.type === "narration.align" &&
            node.scope.sourceId === source.id,
        );
        const alignment = await this.readVerifiedNarrationAlignment(
          openProject,
          source,
          activeMaster,
        );
        const episodes = openProject.manifest.episodes.filter(
          ({ sourceId }) => sourceId === source.id,
        );
        if (
          alignment !== null &&
          activeMaster !== null &&
          episodes.length > 0
        ) {
          authority = episodeTimelineDagAuthority(
            openProject.manifest,
            source,
            alignment,
            activeMaster.durationFrames,
          );
        }
        const currentInputHashes =
          activeMaster !== null &&
          source.analysisPath !== undefined &&
          source.narrationMasterSha256 !== undefined
            ? episodeTimelineCompilationInputHashes({
                sourceSha256: source.sha256,
                analysisSha256: analysisContentSha256(source.analysisPath),
                spokenTextSha256: activeMaster.spokenTextSha256,
                narrationMasterSha256: source.narrationMasterSha256,
              })
            : null;
        const checkpoint = episodeTimelineCompilationCheckpoint(lifecycleNode);
        const currentAuthoritySha256 = episodeTimelineManifestAuthoritySha256(
          openProject.manifest,
          source.id,
        );
        const lifecycleMatchesCurrentAuthority =
          currentInputHashes !== null &&
          lifecycleNode !== undefined &&
          ["running", "failed"].includes(lifecycleNode.status) &&
          sameEpisodeTimelineCompilationInputHashes(
            lifecycleNode.inputHashes,
            currentInputHashes,
          );
        const noPublishedAuthority =
          source.narrationAlignmentPath === undefined &&
          source.narrationAlignmentSha256 === undefined &&
          episodes.length === 0;
        if (
          lifecycleMatchesCurrentAuthority &&
          checkpoint !== null &&
          checkpoint.baselineAuthoritySha256 === currentAuthoritySha256 &&
          (authority !== null || noPublishedAuthority)
        ) {
          if (lifecycleNode.status === "running") {
            await this.dagStateStore.markEpisodeTimelineCompilationFailed(
              openProject.packagePath,
              openProject.manifest.id,
              source.id,
              currentInputHashes,
              checkpoint.previousTerminalProblem ?? {
                code: "episode_timeline.interrupted",
                messageKey: "episode_timeline.compile_failed",
                severity: "error",
                retryable: true,
              },
            );
          }
          continue;
        }
      } catch {
        authority = null;
      }
      await this.dagStateStore.reconcileEpisodeTimelineAuthority(
        openProject.packagePath,
        openProject.manifest.id,
        source.id,
        authority,
      );
    }
  }

  private async reconcileInterruptedEpisodeBgmRuns(): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const state = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    for (const node of state.nodes) {
      if (
        node.status !== "running" ||
        node.scope.sourceId === undefined ||
        node.scope.episodeId === undefined
      ) {
        continue;
      }
      if (node.type === "bgm.select_and_analyze") {
        const inputHashes: DagBgmAnalysisInputHashes = {
          timeline_sha256: node.inputHashes.timeline_sha256!,
          narration_master_sha256: node.inputHashes.narration_master_sha256!,
          track_set_sha256: node.inputHashes.track_set_sha256!,
          analysis_version_sha256: node.inputHashes.analysis_version_sha256!,
        };
        await this.dagStateStore.markEpisodeBgmAnalysisFailed(
          openProject.packagePath,
          openProject.manifest.id,
          node.scope.sourceId,
          node.scope.episodeId,
          inputHashes,
          {
            code: "bgm.analysis_interrupted",
            messageKey: "rhythm.problem.analysisFailed.body",
            severity: "error",
            retryable: true,
          },
        );
      } else if (node.type === "bgm.rough_mix") {
        const inputHashes: DagBgmRoughMixInputHashes = {
          timeline_sha256: node.inputHashes.timeline_sha256!,
          narration_master_sha256: node.inputHashes.narration_master_sha256!,
          beat_map_sha256: node.inputHashes.beat_map_sha256!,
          mix_plan_sha256: node.inputHashes.mix_plan_sha256!,
        };
        await this.dagStateStore.markEpisodeBgmRoughMixFailed(
          openProject.packagePath,
          openProject.manifest.id,
          node.scope.sourceId,
          node.scope.episodeId,
          inputHashes,
          {
            code: "bgm.rough_mix_interrupted",
            messageKey: "rhythm.problem.roughMixFailed.body",
            severity: "error",
            retryable: true,
          },
        );
      }
    }
  }

  private async reconcileEpisodeBgmAuthorities(): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const state = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    for (const reference of openProject.manifest.episodes) {
      let authority: DagEpisodeBgmAuthority | null = null;
      let roughMixInvalid = false;
      try {
        const bundle = await this.episodeTimelineStore.readEpisodeBundle(
          openProject.packagePath,
          reference,
        );
        await this.assertEpisodeTimelineBundleAuthority(openProject, bundle);
        const beatMap = await readEpisodeBeatMap(
          openProject.packagePath,
          reference,
          bundle.timeline.durationFrames,
          bundle.timeline.narrationMaster.sha256,
          this.fileSystemBoundary,
        );
        if (beatMap !== null) {
          for (const track of beatMap.tracks) {
            await verifyEpisodeBgmTrackForRoughMix(
              openProject.packagePath,
              track,
              this.fileSystemBoundary,
            );
          }
          authority = episodeBgmDagAuthority(
            reference,
            beatMap,
            bundle.timeline.narrationMaster.sha256,
          );
          if (reference.bgm?.roughMix !== undefined) {
            try {
              await verifyEpisodeBgmRoughMixAuthority(
                openProject.packagePath,
                reference.bgm.roughMix,
                this.fileSystemBoundary,
              );
            } catch (error) {
              if (!isEpisodeBgmRoughMixInvalidProblem(error)) {
                throw error;
              }
              roughMixInvalid = true;
              authority = { ...authority, roughMix: null };
            }
          }
        }
      } catch {
        authority = null;
        roughMixInvalid = false;
      }
      const analysisNode = state.nodes.find(
        (node) =>
          node.type === "bgm.select_and_analyze" &&
          node.scope.episodeId === reference.id,
      );
      const roughMixNode = state.nodes.find(
        (node) =>
          node.type === "bgm.rough_mix" &&
          node.scope.episodeId === reference.id,
      );
      if (
        !roughMixInvalid &&
        shouldPreserveEpisodeBgmLifecycle(
          openProject.revision,
          analysisNode,
          roughMixNode,
          authority,
          reference.bgm !== undefined,
        )
      ) {
        continue;
      }
      await this.dagStateStore.reconcileEpisodeBgmAuthority(
        openProject.packagePath,
        openProject.manifest.id,
        reference.sourceId,
        reference.id,
        authority,
      );
    }
  }

  private async reconcileInterruptedEpisodeStoryboardRuns(): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const state = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    for (const node of state.nodes) {
      if (node.status !== "running" || node.scope.episodeId === undefined) {
        continue;
      }
      if (node.type === "storyboard.generate") {
        await this.markEpisodeStoryboardFailed(
          node.scope.episodeId,
          node.inputHashes as DagStoryboardInputHashes,
          {
            code: "agent.run_interrupted",
            messageKey: "storyboard.failed",
            retryable: true,
          },
        );
      } else if (node.type === "prompts.compile") {
        await this.markEpisodePromptCompilationFailed(
          node.scope.episodeId,
          node.inputHashes as DagPromptCompilationInputHashes,
          {
            code: "agent.run_interrupted",
            messageKey: "prompts.failed",
            retryable: true,
          },
        );
      }
    }
  }

  private async reconcileEpisodeStoryboardAuthorities(
    resolveRuntime?: CharacterDesignerRuntimeResolver,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const needsStoryboardConfiguration = openProject.manifest.episodes.some(
      ({ storyboard }) => storyboard !== undefined,
    );
    const needsPromptConfiguration = openProject.manifest.episodes.some(
      ({ promptManifest }) => promptManifest !== undefined,
    );
    const projectIdentity = await this.inspectRuntimeIdentity();
    const resolveConfiguration = async (
      profileId: string,
      inspectProfile: () => Promise<ScriptEditorExecutionProfile>,
    ): Promise<{
      profileSha256: string;
      outputSchemaSha256: string;
      runtimeExecutionFingerprint: string;
    } | null> => {
      if (resolveRuntime === undefined) return null;
      try {
        const before = await inspectProfile();
        const runtime = await resolveRuntime({
          profileId,
          projectPath: openProject.packagePath,
          expectedProjectIdentity: projectIdentity,
        });
        const after = await inspectProfile();
        if (
          before.profileSha256 !== after.profileSha256 ||
          before.outputSchemaSha256 !== after.outputSchemaSha256 ||
          !/^[a-f0-9]{64}$/u.test(runtime.executionFingerprint)
        ) {
          return null;
        }
        return {
          profileSha256: after.profileSha256,
          outputSchemaSha256: after.outputSchemaSha256,
          runtimeExecutionFingerprint: runtime.executionFingerprint,
        };
      } catch {
        return null;
      }
    };
    const storyboardConfiguration = needsStoryboardConfiguration
      ? await resolveConfiguration(
          openProject.manifest.agentProfileRefs.storyboardDirector,
          () => this.inspectStoryboardDirectorExecutionProfile(),
        )
      : null;
    const promptConfiguration = needsPromptConfiguration
      ? await resolveConfiguration(
          openProject.manifest.agentProfileRefs.promptWriter,
          () => this.inspectPromptWriterExecutionProfile(),
        )
      : null;
    for (const reference of openProject.manifest.episodes) {
      let authority: DagEpisodeStoryboardAuthority | null = null;
      let recoverableImageGenerationProjection: EpisodeImageGenerationDagState | null =
        null;
      try {
        const prepared = await this.prepareEpisodeStoryboardGeneration(
          reference.id,
          openProject.revision,
          reference.timelineRevision,
        );
        if (prepared.promptManifest !== null) {
          const imageGenerationProjection =
            await this.inspectEpisodeImageGenerationDagState(reference.id);
          const recoverableShots = imageGenerationProjection.shots.filter(
            ({ node }) => {
              const checkpoint = node.checkpoint as
                DagImageGenerationCheckpoint | undefined;
              return (
                checkpoint?.browser !== undefined &&
                checkpoint.promptManifestRevision ===
                  prepared.promptManifest!.document.revision &&
                checkpoint.promptManifestSha256 ===
                  prepared.promptManifest!.sha256 &&
                checkpoint.generationInputSha256 ===
                  node.inputHashes.generation_input_sha256
              );
            },
          );
          if (recoverableShots.length > 0) {
            recoverableImageGenerationProjection = {
              shots: recoverableShots,
            };
          }
        }
        const storyboardNode = prepared.dag.storyboard;
        const persistedStoryboardInputHashes = storyboardNode?.inputHashes as
          DagStoryboardInputHashes | undefined;
        const legacyStoryboardContractSha256 =
          STORYBOARD_LEGACY_CONTRACT_VERSIONS.map((version) =>
            sha256(version),
          ).find(
            (contractSha256) =>
              persistedStoryboardInputHashes?.contract_version ===
              contractSha256,
          );
        const storyboardExecution =
          legacyStoryboardContractSha256 !== undefined &&
          storyboardNode !== null &&
          persistedStoryboardInputHashes !== undefined
            ? {
                profileSha256:
                  persistedStoryboardInputHashes.agent_profile_sha256,
                outputSchemaSha256:
                  persistedStoryboardInputHashes.output_schema_sha256,
                runtimeExecutionFingerprint:
                  persistedStoryboardInputHashes.runtime_execution_fingerprint,
                contractSha256: legacyStoryboardContractSha256,
              }
            : storyboardConfiguration === null
              ? null
              : {
                  ...storyboardConfiguration,
                  contractSha256: sha256(STORYBOARD_CONTRACT_VERSION),
                };
        const currentStoryboardInputs = {
          timelineSha256: prepared.timelineSha256,
          beatMapSha256: prepared.beatMapSha256,
          characterDesignsSha256: prepared.characterDesignsSha256,
          primaryAspectRatioSha256: sha256Canonical(
            prepared.primaryAspectRatio,
          ),
          allowedSourceRatiosSha256: sha256Canonical(
            prepared.allowedSourceRatios,
          ),
        };
        const storyboardInputHashes =
          prepared.storyboard !== null &&
          storyboardNode !== null &&
          storyboardExecution !== null
            ? storyboardDagAuthorityIsCurrent(
                storyboardNode,
                currentStoryboardInputs,
                storyboardExecution,
              )
              ? (storyboardNode.inputHashes as DagStoryboardInputHashes)
              : await this.recoverStoryboardInputHashesFromAgentRuns({
                  prepared,
                  profileId:
                    openProject.manifest.agentProfileRefs.storyboardDirector,
                  execution: storyboardExecution,
                  currentInputs: currentStoryboardInputs,
                })
            : null;
        if (
          prepared.storyboard !== null &&
          storyboardNode !== null &&
          storyboardInputHashes !== null
        ) {
          const promptNode = prepared.dag.promptCompilation;
          const persistedPromptInputHashes = promptNode?.inputHashes as
            DagPromptCompilationInputHashes | undefined;
          const promptExecution =
            legacyStoryboardContractSha256 !== undefined &&
            promptNode !== null &&
            persistedPromptInputHashes !== undefined &&
            persistedPromptInputHashes.contract_version ===
              sha256(PROMPT_MANIFEST_SCHEMA_ID)
              ? {
                  profileSha256:
                    persistedPromptInputHashes.agent_profile_sha256,
                  outputSchemaSha256:
                    persistedPromptInputHashes.output_schema_sha256,
                  runtimeExecutionFingerprint:
                    persistedPromptInputHashes.runtime_execution_fingerprint,
                  contractSha256: persistedPromptInputHashes.contract_version,
                }
              : promptConfiguration === null
                ? null
                : {
                    ...promptConfiguration,
                    contractSha256: sha256(PROMPT_COMPILATION_CONTRACT_VERSION),
                  };
          const currentPromptInputs = {
            storyboardSha256: prepared.storyboard.sha256,
            characterDesignsSha256: prepared.characterDesignsSha256,
            imageGenerationConfigurationSha256:
              prepared.imageGenerationConfigurationSha256,
          };
          const promptInputHashes =
            prepared.promptManifest !== null &&
            promptNode !== null &&
            promptExecution !== null
              ? promptDagAuthorityIsCurrent(
                  promptNode,
                  currentPromptInputs,
                  promptExecution,
                )
                ? (promptNode.inputHashes as DagPromptCompilationInputHashes)
                : await this.recoverPromptInputHashesFromAgentRun({
                    prepared,
                    profileId:
                      openProject.manifest.agentProfileRefs.promptWriter,
                    execution: promptExecution,
                    currentInputs: currentPromptInputs,
                  })
              : null;
          const promptAuthority =
            prepared.promptManifest !== null && promptInputHashes !== null
              ? {
                  inputHashes: promptInputHashes,
                  output: {
                    name: "prompt_manifest",
                    artifactId: `artifact_prompt_manifest_${reference.id}`,
                    sha256: prepared.promptManifest.sha256,
                  },
                }
              : null;
          authority = {
            storyboard: {
              inputHashes: storyboardInputHashes,
              roughMixSha256: prepared.roughMixSha256,
              approvalStatus: prepared.storyboard.document.approvalStatus,
              output: {
                name: "storyboard_shots",
                artifactId: `artifact_storyboard_${reference.id}`,
                sha256: prepared.storyboard.sha256,
              },
            },
            promptManifest: promptAuthority,
          };
        }
      } catch {
        authority = null;
      }
      await this.dagStateStore.reconcileEpisodeStoryboardAuthority(
        openProject.packagePath,
        openProject.manifest.id,
        reference.sourceId,
        reference.id,
        authority,
        recoverableImageGenerationProjection,
      );
    }
  }

  private async recoverStoryboardInputHashesFromAgentRuns(input: {
    prepared: PreparedEpisodeStoryboardGeneration;
    profileId: string;
    execution: {
      profileSha256: string;
      outputSchemaSha256: string;
      runtimeExecutionFingerprint: string;
      contractSha256: string;
    };
    currentInputs: {
      timelineSha256: string;
      beatMapSha256: string;
      characterDesignsSha256: string;
      primaryAspectRatioSha256: string;
      allowedSourceRatiosSha256: string;
    };
  }): Promise<DagStoryboardInputHashes | null> {
    const storyboard = input.prepared.storyboard?.document;
    if (storyboard === undefined) return null;
    const runIds = storyboard.agentRunIds ?? [storyboard.agentRunId];
    if (runIds.length === 0 || new Set(runIds).size !== runIds.length) {
      return null;
    }
    const runs = await Promise.all(
      runIds.map((runId) =>
        this.agentRunStore.read(
          input.prepared.packagePath,
          input.prepared.projectId,
          runId,
        ),
      ),
    );
    if (
      runs.some(
        (run) =>
          run === null ||
          run.status !== "succeeded" ||
          run.role !== "storyboard_director" ||
          run.sourceId !== input.prepared.source.id ||
          run.profileId !== input.profileId ||
          run.profileSha256 !== input.execution.profileSha256 ||
          run.outputSchemaSha256 !== input.execution.outputSchemaSha256 ||
          run.runner.executionFingerprint !==
            input.execution.runtimeExecutionFingerprint ||
          run.inputHashes.profile !== input.execution.profileSha256 ||
          run.inputHashes.outputSchema !== input.execution.outputSchemaSha256 ||
          run.inputHashes.runtime !==
            input.execution.runtimeExecutionFingerprint ||
          run.inputHashes.contract !== input.execution.contractSha256 ||
          run.inputHashes.timeline !== input.currentInputs.timelineSha256 ||
          run.inputHashes.beatMap !== input.currentInputs.beatMapSha256 ||
          run.inputHashes.characterDesigns !==
            input.currentInputs.characterDesignsSha256 ||
          run.output?.valid !== true,
      )
    ) {
      return null;
    }
    return {
      timeline_sha256: input.currentInputs.timelineSha256,
      beat_map_sha256: input.currentInputs.beatMapSha256,
      character_designs_sha256: input.currentInputs.characterDesignsSha256,
      primary_aspect_ratio_sha256: input.currentInputs.primaryAspectRatioSha256,
      allowed_source_ratios_sha256:
        input.currentInputs.allowedSourceRatiosSha256,
      agent_profile_sha256: input.execution.profileSha256,
      output_schema_sha256: input.execution.outputSchemaSha256,
      runtime_execution_fingerprint:
        input.execution.runtimeExecutionFingerprint,
      contract_version: input.execution.contractSha256,
    };
  }

  private async recoverPromptInputHashesFromAgentRun(input: {
    prepared: PreparedEpisodeStoryboardGeneration;
    profileId: string;
    execution: {
      profileSha256: string;
      outputSchemaSha256: string;
      runtimeExecutionFingerprint: string;
      contractSha256: string;
    };
    currentInputs: {
      storyboardSha256: string;
      characterDesignsSha256: string;
      imageGenerationConfigurationSha256: string;
    };
  }): Promise<DagPromptCompilationInputHashes | null> {
    const promptManifest = input.prepared.promptManifest?.document;
    if (promptManifest === undefined) return null;
    const run = await this.agentRunStore.read(
      input.prepared.packagePath,
      input.prepared.projectId,
      promptManifest.agentRunId,
    );
    if (
      run === null ||
      run.status !== "succeeded" ||
      run.role !== "prompt_writer" ||
      run.sourceId !== input.prepared.source.id ||
      run.profileId !== input.profileId ||
      run.profileSha256 !== input.execution.profileSha256 ||
      run.outputSchemaSha256 !== input.execution.outputSchemaSha256 ||
      run.runner.executionFingerprint !==
        input.execution.runtimeExecutionFingerprint ||
      run.inputHashes.profile !== input.execution.profileSha256 ||
      run.inputHashes.outputSchema !== input.execution.outputSchemaSha256 ||
      run.inputHashes.runtime !== input.execution.runtimeExecutionFingerprint ||
      run.inputHashes.contract !== input.execution.contractSha256 ||
      run.inputHashes.storyboard !== input.currentInputs.storyboardSha256 ||
      run.inputHashes.characterDesigns !==
        input.currentInputs.characterDesignsSha256 ||
      run.inputHashes.imageGeneration !==
        input.currentInputs.imageGenerationConfigurationSha256 ||
      run.output?.valid !== true
    ) {
      return null;
    }
    return {
      storyboard_sha256: input.currentInputs.storyboardSha256,
      character_designs_sha256: input.currentInputs.characterDesignsSha256,
      image_generation_configuration_sha256:
        input.currentInputs.imageGenerationConfigurationSha256,
      agent_profile_sha256: input.execution.profileSha256,
      output_schema_sha256: input.execution.outputSchemaSha256,
      runtime_execution_fingerprint:
        input.execution.runtimeExecutionFingerprint,
      contract_version: input.execution.contractSha256,
    };
  }

  async readEpisodeTimelineBundle(
    episodeId: string,
  ): Promise<StoredEpisodeBundle> {
    const openProject = await this.inspectVerifiedProject();
    const reference = findEpisodeReference(openProject.manifest, episodeId);
    try {
      const bundle = await this.episodeTimelineStore.readEpisodeBundle(
        openProject.packagePath,
        reference,
      );
      await this.assertEpisodeTimelineBundleAuthority(openProject, bundle);
      return bundle;
    } catch (error) {
      if (!isRepairableDerivedSrtProblem(error)) {
        throw error;
      }
      return this.enqueueManifestMutation(() =>
        this.repairDerivedSrtWithinManifestMutation(episodeId),
      );
    }
  }

  private async repairDerivedSrtWithinManifestMutation(
    episodeId: string,
  ): Promise<StoredEpisodeBundle> {
    const openProject = await this.inspectVerifiedProject();
    const reference = findEpisodeReference(openProject.manifest, episodeId);
    try {
      const current = await this.episodeTimelineStore.readEpisodeBundle(
        openProject.packagePath,
        reference,
      );
      await this.assertEpisodeTimelineBundleAuthority(openProject, current);
      return current;
    } catch (error) {
      if (!isRepairableDerivedSrtProblem(error)) {
        throw error;
      }
    }

    const authority =
      await this.episodeTimelineStore.readEpisodeAuthorityBundle(
        openProject.packagePath,
        reference,
      );
    await this.assertEpisodeTimelineBundleAuthority(openProject, authority);
    const repaired = await this.episodeTimelineStore.repairDerivedSrt(
      openProject.packagePath,
      reference,
    );
    await this.assertEpisodeTimelineBundleAuthority(openProject, repaired);
    const manifest: ProjectManifest = {
      ...openProject.manifest,
      updatedAt: new Date().toISOString(),
      episodes: openProject.manifest.episodes.map((candidate) =>
        candidate.id === reference.id ? repaired.reference : candidate,
      ),
    };
    assertProjectDocument(manifest);
    const source = findSourceReference(
      openProject.manifest,
      reference.sourceId,
    );
    let activeMaster: NarrationMasterDocument | null = null;
    let alignment: VerifiedNarrationAlignmentArtifact | null = null;
    try {
      activeMaster = await readNarrationMaster(
        openProject.packagePath,
        openProject.manifest.id,
        source,
        this.fileSystemBoundary,
      );
      alignment = await this.readVerifiedNarrationAlignment(
        openProject,
        source,
        activeMaster,
      );
    } catch {
      activeMaster = null;
      alignment = null;
    }
    if (
      activeMaster === null ||
      alignment === null ||
      !this.episodeTimelineBundleHasActivePublishAuthority(
        openProject,
        source,
        activeMaster,
        alignment,
        repaired,
      )
    ) {
      await this.replaceManifestNow(manifest, openProject.revision);
    } else {
      await this.replaceManifestWithDerivedStateNow(
        manifest,
        openProject.revision,
        () =>
          this.dagStateStore.reconcileEpisodeTimelineAuthority(
            openProject.packagePath,
            openProject.manifest.id,
            reference.sourceId,
            episodeTimelineDagAuthority(
              manifest,
              source,
              alignment,
              activeMaster.durationFrames,
            ),
          ),
      );
    }
    return repaired;
  }

  async saveEpisodeSubtitle(
    input: SaveEpisodeSubtitleInput,
  ): Promise<StoredEpisodeBundle> {
    const displayText = normalizeEpisodeSubtitleDisplayText(input.displayText);
    if (
      displayText === null ||
      !Number.isSafeInteger(input.startFrame) ||
      !Number.isSafeInteger(input.endFrame) ||
      input.startFrame < 0 ||
      input.endFrame <= input.startFrame
    ) {
      throw new ProductionProblem(
        "episode.subtitle_invalid",
        "Subtitle text and frame boundaries must contain supported values.",
      );
    }
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== input.expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed since the subtitle was opened.",
      );
    }
    const reference = findEpisodeReference(
      openProject.manifest,
      input.episodeId,
    );
    const source = findSourceReference(
      openProject.manifest,
      reference.sourceId,
    );
    if (reference.timelineRevision !== input.expectedTimelineRevision) {
      throw new ProductionProblem(
        "episode.timeline_revision_stale",
        "The Timeline changed since the subtitle was opened.",
      );
    }
    try {
      const activeMaster = await readNarrationMaster(
        openProject.packagePath,
        openProject.manifest.id,
        source,
        this.fileSystemBoundary,
      );
      if (activeMaster === null) {
        throw new ProductionProblem(
          "episode_timeline.artifact_invalid",
          "The Episode Timeline no longer has an active Narration Master.",
        );
      }
      const alignment = await this.readVerifiedNarrationAlignment(
        openProject,
        source,
        activeMaster,
      );
      if (alignment === null) {
        throw new ProductionProblem(
          "episode_timeline.alignment_invalid",
          "The saved narration alignment is unavailable.",
        );
      }
      const current = await this.episodeTimelineStore.readEpisodeBundle(
        openProject.packagePath,
        reference,
      );
      this.assertActiveEditableEpisodeTimelineAuthority(
        openProject,
        source,
        activeMaster,
        alignment,
        current,
      );
      const updated = await this.episodeTimelineStore.writeSubtitleRevision(
        openProject.packagePath,
        current,
        input.subtitleId,
        displayText,
        input.startFrame,
        input.endFrame,
      );
      const manifest: ProjectManifest = {
        ...openProject.manifest,
        updatedAt: new Date().toISOString(),
        episodes: openProject.manifest.episodes.map((candidate) =>
          candidate.id === reference.id ? updated.reference : candidate,
        ),
      };
      assertProjectDocument(manifest);
      await this.replaceManifestWithDerivedState(
        manifest,
        openProject.revision,
        () =>
          this.dagStateStore.reconcileEpisodeTimelineAuthority(
            openProject.packagePath,
            openProject.manifest.id,
            reference.sourceId,
            episodeTimelineDagAuthority(
              manifest,
              source,
              alignment,
              updated.timeline.narrationMaster.durationFrames,
            ),
          ),
      );
      return updated;
    } catch (error) {
      throw asProjectProblem("episode.subtitle_save_failed", error);
    }
  }

  async beginNarrationGeneration(
    sourceId: string,
    inputHashes: DagNarrationGenerationInputHashes,
    checkpoint: NarrationGenerationCheckpoint,
    confirmLockedMasterInvalidation: boolean,
    confirmedUncertainGenerationId?: string,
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
        confirmedUncertainGenerationId,
      );
    if (source.narrationMasterPath === undefined) {
      await begin();
      return;
    }
    const sourceWithoutMaster = withoutNarrationMasterReference(source);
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

  async retryNarrationDownload(
    sourceId: string,
    inputHashes: DagNarrationGenerationInputHashes,
    checkpoint: NarrationGenerationCheckpoint,
  ): Promise<void> {
    const openProject = await this.inspectVerifiedProject();
    const source = findSourceReference(openProject.manifest, sourceId);
    if (
      source.sha256 !== inputHashes.source_sha256 ||
      checkpoint.sourceSha256 !== source.sha256
    ) {
      throw new ProductionProblem(
        "source.changed",
        "The Source Script changed before its recorded narration output could be downloaded.",
      );
    }
    if (source.narrationMasterPath !== undefined) {
      throw new ProductionProblem(
        "narration.confirmation_required",
        "A locked Narration Master prevents replacing the prior narration output.",
      );
    }
    await this.dagStateStore.retryNarrationDownload(
      openProject.packagePath,
      openProject.manifest.id,
      sourceId,
      inputHashes,
      checkpoint,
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
    const durationFrames = millisecondsToFrames(artifact.durationMilliseconds);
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
    const timestampPath = `sources/narration/${checkpoint.generationId}.timestamps.json`;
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
      await ensureRealDirectory(
        join(openProject.packagePath, "sources/narration"),
      );
      await this.inspectVerifiedProject();
      const audioIdentity = await createOrVerifySourceStorageFile(
        openProject.packagePath,
        audioPath,
        audioBytes,
        maximumNarrationAudioBytes,
        this.fileSystemBoundary,
      );
      createdArtifacts.push({
        relativePath: audioPath,
        identity: audioIdentity,
      });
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
              ({ identity }) => identity.created || canRollbackVerifiedExisting,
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
        checkpoint = assertNarrationGenerationCheckpoint(synthesis.checkpoint);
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

  async inspectResumableNarrationTasks(
    requestedSourceIds?: readonly string[],
  ): Promise<ResumableNarrationTask[]> {
    const openProject = await this.inspectVerifiedProject();
    const state = await this.dagStateStore.inspect(
      openProject.packagePath,
      openProject.manifest.id,
    );
    const sourceIds = new Set(openProject.manifest.sources.map(({ id }) => id));
    const requestedSourceIdSet =
      requestedSourceIds === undefined
        ? undefined
        : new Set(requestedSourceIds);
    const tasks: ResumableNarrationTask[] = [];
    for (const node of state.nodes) {
      if (
        node.type !== "narration.synthesize" ||
        node.status !== "running" ||
        node.scope.sourceId === undefined ||
        !sourceIds.has(node.scope.sourceId) ||
        (requestedSourceIdSet !== undefined &&
          !requestedSourceIdSet.has(node.scope.sourceId))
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
    if (
      Buffer.byteLength(serialized, "utf8") > maximumPronunciationLexiconBytes
    ) {
      throw new ProductionProblem(
        "pronunciation_lexicon.invalid",
        "The pronunciation lexicon exceeds the supported file size.",
      );
    }
    const contentSha256 = sha256(serialized);
    const relativePath = `sources/narration/pronunciation-lexicon.${contentSha256}.json`;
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

  async inspectNarrationVoiceAssets(): Promise<NarrationVoiceAssetsDocument> {
    const openProject = await this.inspectVerifiedProject();
    await assertSourceStorageDirectories(openProject.packagePath);
    const path = join(
      openProject.packagePath,
      narrationVoiceAssetsRelativePath,
    );
    try {
      if (!(await realFileExists(path))) {
        return emptyNarrationVoiceAssetsDocument();
      }
      const serialized = await readBoundedRegularFileUtf8(
        path,
        maximumNarrationVoiceAssetsBytes,
        { requireSingleLink: true },
      );
      return cloneNarrationVoiceAssetsDocument(
        assertNarrationVoiceAssetsDocument(JSON.parse(serialized) as unknown),
      );
    } catch (error) {
      if (
        error instanceof BoundedRegularFileProblem &&
        error.reason === "symlink"
      ) {
        throw projectSymlinkProblem();
      }
      if (
        error instanceof ProductionProblem &&
        error.code === "agent.project_symlink_forbidden"
      ) {
        throw error;
      }
      throw new ProductionProblem(
        "narration.voice_assets_invalid",
        "The local narration voice assets could not be read.",
        { cause: error },
      );
    }
  }

  async assignNarrationVoiceGender(
    assignment: NarrationVoiceGenderAssignment,
  ): Promise<NarrationVoiceAssetsDocument> {
    const operation = this.narrationVoiceAssetsWriteQueue.then(() =>
      this.performNarrationVoiceGenderAssignment(assignment),
    );
    this.narrationVoiceAssetsWriteQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async performNarrationVoiceGenderAssignment(
    assignment: NarrationVoiceGenderAssignment,
  ): Promise<NarrationVoiceAssetsDocument> {
    const openProject = await this.inspectVerifiedProject();
    const current = await this.inspectNarrationVoiceAssets();
    const nextAssignments = current.genderAssignments.filter(
      ({ voiceId }) => voiceId !== assignment.voiceId,
    );
    nextAssignments.push({ ...assignment });
    let serialized: string;
    try {
      serialized = serializeNarrationVoiceAssetsDocument({
        ...current,
        genderAssignments: nextAssignments,
      });
    } catch (error) {
      throw new ProductionProblem(
        "narration.voice_assets_invalid",
        "The narration voice assignment is invalid.",
        { cause: error },
      );
    }
    if (
      Buffer.byteLength(serialized, "utf8") > maximumNarrationVoiceAssetsBytes
    ) {
      throw new ProductionProblem(
        "narration.voice_assets_invalid",
        "The narration voice assets exceed the supported file size.",
      );
    }
    try {
      await assertSourceStorageDirectories(openProject.packagePath);
      await assertProjectMutableFileTarget(
        join(openProject.packagePath, narrationVoiceAssetsRelativePath),
      );
      await atomicWriteFile(
        join(openProject.packagePath, narrationVoiceAssetsRelativePath),
        serialized,
      );
      return this.inspectNarrationVoiceAssets();
    } catch (error) {
      if (error instanceof ProductionProblem) {
        throw error;
      }
      throw new ProductionProblem(
        "narration.voice_assets_save_failed",
        "The local narration voice assignment could not be saved.",
        { cause: error },
      );
    }
  }

  async inspectNarrationVoicePreviewModel(): Promise<string> {
    const openProject = await this.inspectVerifiedProject();
    return openProject.manifest.narration.model ?? DEFAULT_NARRATION_MODEL;
  }

  async inspectNarrationVoicePreview(
    cacheKey: string,
  ): Promise<(NarrationVoicePreviewAsset & { byteLength: number }) | null> {
    if (!/^[a-f0-9]{64}$/u.test(cacheKey)) {
      throw new ProductionProblem(
        "narration.voice_preview_invalid",
        "The narration voice preview cache key is invalid.",
      );
    }
    const openProject = await this.inspectVerifiedProject();
    const assets = await this.inspectNarrationVoiceAssets();
    const preview = assets.previews.find(
      (candidate) => candidate.cacheKey === cacheKey,
    );
    if (preview === undefined) {
      return null;
    }
    try {
      const bytes = await readSourceStorageContentAddressedBytes(
        openProject.packagePath,
        preview.relativePath,
        maximumNarrationVoicePreviewBytes,
        preview.sha256,
        this.fileSystemBoundary,
      );
      if (
        bytes === null ||
        (preview.byteLength !== undefined &&
          bytes.byteLength !== preview.byteLength)
      ) {
        throw new Error("checksum");
      }
      return { ...preview, byteLength: bytes.byteLength };
    } catch (error) {
      if (
        error instanceof BoundedRegularFileProblem &&
        error.reason === "symlink"
      ) {
        throw projectSymlinkProblem();
      }
      throw new ProductionProblem(
        "narration.voice_preview_invalid",
        "The cached narration voice preview could not be verified.",
        { cause: error },
      );
    }
  }

  async persistNarrationVoicePreview(input: {
    voiceId: string;
    cacheKey: string;
    artifact: NarrationDownloadedArtifact;
  }): Promise<NarrationVoicePreviewAsset & { byteLength: number }> {
    const operation = this.narrationVoiceAssetsWriteQueue.then(() =>
      this.performPersistNarrationVoicePreview(input),
    );
    this.narrationVoiceAssetsWriteQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async performPersistNarrationVoicePreview(input: {
    voiceId: string;
    cacheKey: string;
    artifact: NarrationDownloadedArtifact;
  }): Promise<NarrationVoicePreviewAsset & { byteLength: number }> {
    const openProject = await this.inspectVerifiedProject();
    const audioBytes = Buffer.from(input.artifact.audioBytes);
    if (
      !/^[a-f0-9]{64}$/u.test(input.cacheKey) ||
      input.artifact.mediaType !== "audio/mpeg" ||
      audioBytes.byteLength === 0 ||
      audioBytes.byteLength > maximumNarrationVoicePreviewBytes
    ) {
      throw new ProductionProblem(
        "narration.voice_preview_invalid",
        "The narration voice preview does not match the local asset contract.",
      );
    }
    const audioSha256 = sha256(audioBytes);
    const preview: NarrationVoicePreviewAsset & { byteLength: number } = {
      voiceId: input.voiceId,
      cacheKey: input.cacheKey,
      relativePath: `sources/narration/voice-preview.${audioSha256}.mp3`,
      sha256: audioSha256,
      byteLength: audioBytes.byteLength,
      mediaType: "audio/mpeg",
      durationMilliseconds: input.artifact.durationMilliseconds,
      sampleRateHz: input.artifact.sampleRateHz,
      channels: input.artifact.channels,
    };
    try {
      const current = await this.inspectNarrationVoiceAssets();
      const serialized = serializeNarrationVoiceAssetsDocument({
        ...current,
        previews: [
          ...current.previews.filter(
            ({ cacheKey }) => cacheKey !== input.cacheKey,
          ),
          preview,
        ],
      });
      if (
        Buffer.byteLength(serialized, "utf8") > maximumNarrationVoiceAssetsBytes
      ) {
        throw new Error("voice assets limit");
      }
      await assertSourceStorageDirectories(openProject.packagePath);
      await createOrVerifySourceStorageFile(
        openProject.packagePath,
        preview.relativePath,
        audioBytes,
        maximumNarrationVoicePreviewBytes,
        this.fileSystemBoundary,
      );
      await assertProjectMutableFileTarget(
        join(openProject.packagePath, narrationVoiceAssetsRelativePath),
      );
      await atomicWriteFile(
        join(openProject.packagePath, narrationVoiceAssetsRelativePath),
        serialized,
      );
      const verified = await this.inspectNarrationVoicePreview(input.cacheKey);
      if (verified === null) {
        throw new Error("voice preview publication");
      }
      return verified;
    } catch (error) {
      if (error instanceof ProductionProblem) {
        throw error;
      }
      throw new ProductionProblem(
        "narration.voice_preview_save_failed",
        "The narration voice preview could not be saved locally.",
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
      ...(verified.checkpoint.retime === undefined
        ? {}
        : { speedRatio: verified.checkpoint.retime.speedRatio }),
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

  async readNarrationDraftRetimeSource(
    sourceId: string,
    expectedGenerationId: string,
  ): Promise<NarrationDraftRetimeSource> {
    const openProject = await this.inspectVerifiedProject();
    await assertSourceStorageDirectories(openProject.packagePath);
    const state = await this.inspectNarrationState(sourceId);
    const current = await readVerifiedNarrationDraft(
      openProject.packagePath,
      sourceId,
      expectedGenerationId,
      state,
      this.fileSystemBoundary,
    );
    const sourceGenerationId =
      current.checkpoint.retime?.sourceGenerationId ??
      current.checkpoint.generationId;
    const sourceDraft =
      current.checkpoint.retime?.sourceDraft ?? current.checkpoint.draft;
    const source =
      sourceGenerationId === current.checkpoint.generationId
        ? current
        : await readVerifiedNarrationDraft(
            openProject.packagePath,
            sourceId,
            sourceGenerationId,
            {
              ...state,
              checkpoint: narrationSourceDraftCheckpoint(
                current.checkpoint,
                sourceGenerationId,
                sourceDraft,
              ),
            },
            this.fileSystemBoundary,
          );
    return {
      audioBytes: Uint8Array.from(source.audioBytes),
      mediaType: source.checkpoint.settings.audio.mediaType,
      format: source.checkpoint.settings.audio.format,
      sampleRateHz: source.checkpoint.settings.audio.sampleRateHz,
      channels: source.checkpoint.settings.audio.channels,
      bitrateBitsPerSecond:
        source.checkpoint.settings.audio.bitrateBitsPerSecond,
      sourceGenerationId,
      sourceDraft: structuredClone(sourceDraft),
    };
  }

  async persistRetimedNarrationDraft(input: {
    sourceId: string;
    expectedGenerationId: string;
    speedRatio: number;
    artifact: NarrationRetimeArtifact;
  }): Promise<NarrationGenerationCheckpoint> {
    if (
      !Number.isFinite(input.speedRatio) ||
      input.speedRatio < 0.75 ||
      input.speedRatio > 1.25
    ) {
      throw new ProductionProblem(
        "narration.retime_invalid",
        "The narration speed adjustment is outside the supported range.",
      );
    }
    const openProject = await this.inspectVerifiedProject();
    const state = await this.inspectNarrationState(input.sourceId);
    const current = await readVerifiedNarrationDraft(
      openProject.packagePath,
      input.sourceId,
      input.expectedGenerationId,
      state,
      this.fileSystemBoundary,
    );
    const sourceGenerationId =
      current.checkpoint.retime?.sourceGenerationId ??
      current.checkpoint.generationId;
    const sourceDraft =
      current.checkpoint.retime?.sourceDraft ?? current.checkpoint.draft;
    const original =
      sourceGenerationId === current.checkpoint.generationId
        ? current
        : await readVerifiedNarrationDraft(
            openProject.packagePath,
            input.sourceId,
            sourceGenerationId,
            {
              ...state,
              checkpoint: narrationSourceDraftCheckpoint(
                current.checkpoint,
                sourceGenerationId,
                sourceDraft,
              ),
            },
            this.fileSystemBoundary,
          );
    const audioBytes = Buffer.from(input.artifact.audioBytes);
    if (
      input.artifact.mediaType !==
        current.checkpoint.settings.audio.mediaType ||
      input.artifact.sampleRateHz !==
        current.checkpoint.settings.audio.sampleRateHz ||
      input.artifact.channels !== current.checkpoint.settings.audio.channels ||
      !Number.isSafeInteger(input.artifact.durationMilliseconds) ||
      input.artifact.durationMilliseconds <= 0 ||
      audioBytes.byteLength === 0 ||
      audioBytes.byteLength > maximumNarrationAudioBytes
    ) {
      throw new ProductionProblem(
        "narration.retime_invalid",
        "The adjusted narration audio does not match the draft format.",
      );
    }
    const durationFrames = millisecondsToFrames(
      input.artifact.durationMilliseconds,
    );
    const expectedDurationFrames = Math.round(
      original.timestamps.durationFrames / input.speedRatio,
    );
    if (
      Math.abs(durationFrames - expectedDurationFrames) >
      maximumNarrationRetimeDurationDriftFrames
    ) {
      throw new ProductionProblem(
        "narration.retime_invalid",
        "The adjusted narration duration does not match the requested speed.",
      );
    }
    const timingSegments = scaleNarrationTimingSegments(
      original.timestamps.segments,
      original.timestamps.durationFrames,
      durationFrames,
    );
    const generationId = `narration_generation_${randomUUID()}`;
    const audioPath =
      `sources/narration/${generationId}.audio.` +
      current.checkpoint.settings.audio.format;
    const timestampPath = `sources/narration/${generationId}.timestamps.json`;
    const serializedTimestamps = `${JSON.stringify(
      {
        schemaVersion: 1,
        sourceId: input.sourceId,
        generationId,
        fps: 30,
        durationFrames,
        segments: timingSegments,
      },
      null,
      2,
    )}\n`;
    const audioSha256 = sha256(audioBytes);
    const timestampSha256 = sha256(serializedTimestamps);
    const checkpoint = assertNarrationGenerationCheckpoint({
      ...current.checkpoint,
      generationId,
      draft: {
        durationFrames,
        audio: { path: audioPath, sha256: audioSha256 },
        timestamps: { path: timestampPath, sha256: timestampSha256 },
      },
      retime: {
        sourceGenerationId,
        sourceDraft: structuredClone(sourceDraft),
        speedRatio: input.speedRatio,
      },
    });
    const createdArtifacts: Array<{
      relativePath: string;
      identity: CreatedFileIdentity;
    }> = [];
    let commitStarted = false;
    try {
      await assertSourceStorageDirectories(openProject.packagePath);
      const audioIdentity = await createOrVerifySourceStorageFile(
        openProject.packagePath,
        audioPath,
        audioBytes,
        maximumNarrationAudioBytes,
        this.fileSystemBoundary,
      );
      createdArtifacts.push({
        relativePath: audioPath,
        identity: audioIdentity,
      });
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
      commitStarted = true;
      await this.dagStateStore.replaceNarrationDownloadedDraft(
        openProject.packagePath,
        openProject.manifest.id,
        input.sourceId,
        input.expectedGenerationId,
        checkpoint,
        [
          {
            name: "narration_audio",
            artifactId: narrationArtifactId("audio", generationId),
            sha256: audioSha256,
          },
          {
            name: "provider_timestamps",
            artifactId: narrationArtifactId("timestamps", generationId),
            sha256: timestampSha256,
          },
        ],
      );
      return checkpoint;
    } catch (error) {
      if (!commitStarted) {
        await Promise.allSettled(
          createdArtifacts
            .filter(({ identity }) => identity.created)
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
      throw asProjectProblem("narration.retime_failed", error);
    }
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
      ...(checkpoint.retime === undefined
        ? {}
        : { speedRatio: checkpoint.retime.speedRatio }),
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
      lockedMaster !== null && lockedMaster.spokenTextSha256 !== overrideSha256;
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

  async updateProjectImageModel(
    model: StoryboardImageModel,
    expectedProjectRevision: string,
  ): Promise<void> {
    if (
      model !== "jimeng-4.0" &&
      model !== "jimeng-4.1" &&
      model !== "jimeng-4.5" &&
      model !== "jimeng-4.6" &&
      model !== "jimeng-5.0-lite"
    ) {
      throw new ProductionProblem(
        "storyboard.image_model_invalid",
        "The selected Project image model is not supported.",
      );
    }
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== expectedProjectRevision) {
      throw new ProductionProblem(
        "project.revision_stale",
        "The Project changed before its image model could be saved.",
      );
    }
    if (openProject.manifest.imageGeneration.model === model) return;

    const manifest: ProjectManifest = {
      ...openProject.manifest,
      updatedAt: new Date().toISOString(),
      imageGeneration: {
        ...openProject.manifest.imageGeneration,
        model,
      },
      episodes: openProject.manifest.episodes.map((episode) => {
        const {
          promptManifest: _stalePromptManifest,
          candidateManifest: _staleCandidates,
          candidateRebaseSource: _staleCandidateRebaseSource,
          selectionManifest: _staleSelectionManifest,
          ...withoutPrompt
        } = episode;
        void _stalePromptManifest;
        void _staleCandidates;
        void _staleCandidateRebaseSource;
        void _staleSelectionManifest;
        return withoutPrompt;
      }),
    };
    assertProjectDocument(manifest);
    try {
      await this.replaceManifestWithDerivedState(
        manifest,
        expectedProjectRevision,
        () =>
          this.dagStateStore.invalidateEpisodePromptCompilations(
            openProject.packagePath,
            openProject.manifest.id,
            openProject.manifest.episodes.map(({ id }) => id),
          ),
      );
    } catch (error) {
      if (error instanceof ProductionProblem) throw error;
      throw asProjectProblem("storyboard.image_model_save_failed", error);
    }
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
      if (
        profile.id === openProject.manifest.agentProfileRefs.storyboardDirector
      ) {
        await this.dagStateStore.invalidateEpisodeStoryboards(
          packagePath,
          openProject.manifest.id,
          openProject.manifest.episodes.map(({ id }) => id),
        );
      }
      if (profile.id === openProject.manifest.agentProfileRefs.promptWriter) {
        await this.dagStateStore.invalidateEpisodePromptCompilations(
          packagePath,
          openProject.manifest.id,
          openProject.manifest.episodes.map(({ id }) => id),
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

  private async evaluateScriptAnalysisContinuation(
    openProject: OpenProject,
    input: InspectScriptAnalysisContinuationInput,
    candidate: AgentRunDocument,
  ): Promise<ScriptAnalysisContinuation> {
    const retry = {
      kind: "retry" as const,
      runId: candidate.id,
      attempt: candidate.attempt,
      finishedAt: candidate.finishedAt!,
    };
    if (candidate.status !== "succeeded") {
      const isExplicitUserCancellation =
        scriptAnalysisCancellationProblem(candidate) !== null;
      return candidate.problem?.retryable === false &&
        !isExplicitUserCancellation
        ? { kind: "none" }
        : retry;
    }
    const source = findSourceReference(openProject.manifest, input.sourceId);
    const inputHashes = scriptAnalysisInputHashesFromRun(candidate);
    if (
      candidate.role !== "script_editor" ||
      candidate.sourceId !== input.sourceId ||
      candidate.profileId !== input.profileId ||
      candidate.inputHashes.cache !== input.cacheFingerprint ||
      candidate.runner.executionFingerprint !==
        input.runtimeExecutionFingerprint ||
      inputHashes === null ||
      inputHashes.source_sha256 !== source.sha256 ||
      inputHashes.runtime_execution_fingerprint !==
        input.runtimeExecutionFingerprint ||
      inputHashes.contract_version !== sha256("script-analysis/v2")
    ) {
      return retry;
    }

    const executionProfile = await this.inspectScriptEditorExecutionProfile();
    if (
      executionProfile.profile.id !== input.profileId ||
      executionProfile.profileSha256 !== candidate.profileSha256 ||
      executionProfile.outputSchemaSha256 !== candidate.outputSchemaSha256
    ) {
      return retry;
    }

    const output = candidate.output;
    if (
      output === undefined ||
      output.schemaId !== "script-analysis/v2" ||
      output.valid !== true
    ) {
      return retry;
    }
    const storedAnalysis = await this.readSourceAnalysisArtifact(
      input.sourceId,
      input.cacheFingerprint,
      output,
    );
    if (storedAnalysis === null) {
      return retry;
    }
    const loaded = await this.loadSourceScript(input.sourceId, source.sha256);
    try {
      assertValidScriptAnalysis(storedAnalysis, {
        sourceId: input.sourceId,
        sourceSha256: source.sha256,
        agentRunId: candidate.id,
        sourceText: loaded.sourceText,
      });
    } catch {
      return retry;
    }

    const configurationKey = executionProfile.configurationKey;
    const currentSource = findSourceReference(
      this.inspect().manifest,
      input.sourceId,
    );
    if (
      currentSource.analysisPath === output.relativePath &&
      currentSource.analysisCacheKey === input.cacheFingerprint &&
      currentSource.analysisConfigurationKey === configurationKey
    ) {
      return { kind: "none" };
    }
    return {
      kind: "resume",
      runId: candidate.id,
      inputHashes,
      artifact: {
        relativePath: output.relativePath,
        sha256: output.sha256,
      },
      configurationKey,
    };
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
      const isFailedCheckpoint = node.status === "failed";
      if (
        node.type !== "script.analyze" ||
        (node.status !== "running" && !isFailedCheckpoint) ||
        node.scope.sourceId === undefined
      ) {
        continue;
      }
      const sourceId = node.scope.sourceId;
      this.fileSystemBoundary.onReopenOperation?.("run.lookup", 1);
      const recoveryKey = scriptAnalysisRecoveryKey(sourceId, node.inputHashes);
      const terminalRun =
        recoveryKey === null
          ? undefined
          : latestRunByRecoveryKey.get(recoveryKey);
      if (isFailedCheckpoint) {
        const cacheKey = terminalRun?.inputHashes.cache;
        if (
          terminalRun !== undefined &&
          terminalRun.status !== "queued" &&
          terminalRun.status !== "running" &&
          terminalRun.status !== "waiting_for_user" &&
          cacheKey !== undefined
        ) {
          const continuation = await this.evaluateScriptAnalysisContinuation(
            openProject,
            {
              sourceId,
              profileId: openProject.manifest.agentProfileRefs.scriptEditor,
              cacheFingerprint: cacheKey,
              runtimeExecutionFingerprint:
                node.inputHashes.runtime_execution_fingerprint ?? "",
            },
            terminalRun,
          );
          const inputHashes = scriptAnalysisInputHashesFromRun(terminalRun);
          if (
            continuation.kind === "none" &&
            inputHashes !== null &&
            terminalRun.output !== undefined
          ) {
            await this.markSourceAnalysisRecovered(
              sourceId,
              inputHashes,
              terminalRun.output,
            );
          }
        }
        continue;
      }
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
      const cancellationProblem =
        scriptAnalysisCancellationProblem(terminalRun);
      if (cancellationProblem !== null) {
        await this.markSourceAnalysisCancelled(sourceId, cancellationProblem);
        continue;
      }
      const cacheKey = terminalRun.inputHashes.cache;
      if (cacheKey === undefined) {
        await this.markSourceAnalysisFailed(
          sourceId,
          terminalRun.problem ?? analysisRecoveryProblem(),
        );
        continue;
      }
      const continuation = await this.evaluateScriptAnalysisContinuation(
        openProject,
        {
          sourceId,
          profileId: openProject.manifest.agentProfileRefs.scriptEditor,
          cacheFingerprint: cacheKey,
          runtimeExecutionFingerprint:
            node.inputHashes.runtime_execution_fingerprint ?? "",
        },
        terminalRun,
      );
      if (continuation.kind !== "none") {
        await this.markSourceAnalysisFailed(
          sourceId,
          continuation.kind === "resume"
            ? analysisResumeAvailableProblem()
            : terminalRun.status === "succeeded"
              ? analysisRecoveryProblem()
              : (terminalRun.problem ?? analysisRecoveryProblem()),
        );
        continue;
      }
      const inputHashes = scriptAnalysisInputHashesFromRun(terminalRun);
      const output = terminalRun.output;
      if (inputHashes === null || output === undefined) {
        await this.markSourceAnalysisFailed(sourceId, {
          code: "script.analysis_invalid",
          messageKey: "script.analysis.invalid",
          retryable: true,
        });
        continue;
      }
      await this.markSourceAnalysisRecovered(sourceId, inputHashes, output);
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
      const agentOutput =
        await this.readCharacterDesignerAgentOutput(terminalRun);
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
    this.candidateImageArtifactVerifier.clear();
    this.candidateSelectionAuthorityInspectionCache.clear();
    if (
      this.currentProject === null &&
      this.currentCompatibilityProject === null
    ) {
      return;
    }
    const writableProject = this.currentProject;
    const packagePath =
      writableProject?.packagePath ??
      this.currentCompatibilityProject!.packagePath;
    const rootIdentity = this.currentProjectRootIdentity;
    this.currentProject = null;
    this.currentCompatibilityProject = null;
    this.currentProjectRootIdentity = null;
    this.projectRecoveryRequired = false;
    if (writableProject !== null) {
      await this.releaseLock(packagePath, rootIdentity);
    }
  }

  private async readVerifiedNarrationAlignment(
    openProject: OpenProject,
    source: ProjectManifest["sources"][number],
    verifiedMaster?: NarrationMasterDocument | null,
  ): Promise<VerifiedNarrationAlignmentArtifact | null> {
    if (
      source.narrationAlignmentPath === undefined &&
      source.narrationAlignmentSha256 === undefined
    ) {
      return null;
    }
    if (
      source.narrationAlignmentPath === undefined ||
      source.narrationAlignmentSha256 === undefined ||
      source.analysisPath === undefined ||
      source.narrationMasterPath === undefined ||
      source.narrationMasterSha256 === undefined
    ) {
      throw new ProductionProblem(
        "episode_timeline.alignment_invalid",
        "The saved narration alignment no longer has its authority bindings.",
      );
    }
    const [alignment, master, storedAnalysis, loadedSource, narrationOverride] =
      await Promise.all([
        this.episodeTimelineStore.readAlignment(
          openProject.packagePath,
          source.narrationAlignmentPath,
          source.narrationAlignmentSha256,
          assertVerifiedNarrationAlignmentArtifact,
        ),
        verifiedMaster === undefined
          ? readNarrationMaster(
              openProject.packagePath,
              openProject.manifest.id,
              source,
              this.fileSystemBoundary,
            )
          : Promise.resolve(verifiedMaster),
        this.readSourceAnalysis(source.id),
        this.loadSourceScript(source.id, source.sha256),
        this.readSourceNarrationOverride(source.id),
      ]);
    if (
      master === null ||
      storedAnalysis === null ||
      alignment.sourceId !== source.id ||
      alignment.bindings.analysisSha256 !==
        analysisContentSha256(source.analysisPath) ||
      alignment.bindings.spokenTextSha256 !== master.spokenTextSha256 ||
      alignment.bindings.narrationMasterSha256 !== source.narrationMasterSha256
    ) {
      throw new ProductionProblem(
        "episode_timeline.alignment_invalid",
        "The saved narration alignment no longer matches its Source authority.",
      );
    }
    try {
      const analysis = assertValidScriptAnalysis(storedAnalysis, {
        sourceId: source.id,
        sourceSha256: source.sha256,
        agentRunId: narrationAnalysisRunId(storedAnalysis),
        sourceText: loadedSource.sourceText,
      });
      const spokenText = narrationOverride ?? analysis.narrationText;
      if (sha256(spokenText) !== master.spokenTextSha256) {
        throw new Error("spokenTextSha256");
      }
      return assertVerifiedNarrationAlignmentAuthority({
        spokenText,
        analysis: {
          sha256: analysisContentSha256(source.analysisPath),
          sourceId: source.id,
          narrationUnits: analysis.narrationUnits.map((unit) => ({
            id: unit.id,
            text: unit.text,
            sourceSpan: { ...unit.sourceSpan },
          })),
          boundaryCandidates: analysis.boundaryCandidates.map((candidate) => ({
            id: candidate.id,
            afterNarrationUnitId: candidate.afterNarrationUnitId,
            storyCompleteness: candidate.storyCompleteness,
          })),
        },
        narrationMaster: {
          id: master.id,
          sha256: source.narrationMasterSha256,
          sourceId: master.sourceId,
          spokenTextSha256: master.spokenTextSha256,
          durationFrames: master.durationFrames,
          audio: {
            path: master.audio.path,
            sha256: master.audio.sha256,
            mediaType: master.audio.mediaType,
          },
          timingSegments: master.timestamps.segments.map((segment) => ({
            ...segment,
          })),
        },
        alignment,
      });
    } catch (error) {
      throw new ProductionProblem(
        "episode_timeline.alignment_invalid",
        "The saved narration alignment no longer matches its Source authority.",
        { cause: error },
      );
    }
  }

  private async assertEpisodeTimelineBundleAuthority(
    openProject: OpenProject,
    bundle: StoredEpisodeAuthority,
  ): Promise<void> {
    const source = findSourceReference(
      openProject.manifest,
      bundle.reference.sourceId,
    );
    const activeMaster =
      source.narrationMasterSha256 === bundle.episode.narrationMasterSha256
        ? await readNarrationMasterAuthorityDocument(
            openProject.packagePath,
            openProject.manifest.id,
            source,
            this.fileSystemBoundary,
          )
        : null;
    if (
      !episodeTimelineMatchesProjectAuthority(
        openProject.manifest,
        source,
        activeMaster,
        bundle.episode,
        bundle.timeline,
      )
    ) {
      throw new ProductionProblem(
        "episode_timeline.artifact_invalid",
        "The saved Episode Timeline does not match its Project authority.",
      );
    }
  }

  private assertActiveEditableEpisodeTimelineAuthority(
    openProject: OpenProject,
    source: ProjectManifest["sources"][number],
    activeMaster: NarrationMasterDocument,
    alignment: VerifiedNarrationAlignmentArtifact,
    bundle: StoredEpisodeBundle,
  ): void {
    if (
      !this.episodeTimelineBundleHasActivePublishAuthority(
        openProject,
        source,
        activeMaster,
        alignment,
        bundle,
      )
    ) {
      throw new ProductionProblem(
        "episode_timeline.artifact_invalid",
        "The Episode Timeline is stale and cannot accept subtitle edits.",
      );
    }
  }

  private episodeTimelineBundleHasActivePublishAuthority(
    openProject: OpenProject,
    source: ProjectManifest["sources"][number],
    activeMaster: NarrationMasterDocument,
    alignment: VerifiedNarrationAlignmentArtifact,
    bundle: StoredEpisodeBundle,
  ): boolean {
    return !(
      ["needs_attention", "processing"].includes(bundle.reference.status) ||
      ["needs_attention", "processing"].includes(bundle.episode.status) ||
      alignment.sourceId !== source.id ||
      alignment.bindings.narrationMasterSha256 !==
        source.narrationMasterSha256 ||
      !episodeTimelineMatchesProjectAuthority(
        openProject.manifest,
        source,
        activeMaster,
        bundle.episode,
        bundle.timeline,
      )
    );
  }

  private async replaceManifest(
    manifest: ProjectManifest,
    expectedRevision: string,
  ): Promise<string> {
    return this.enqueueManifestMutation(() =>
      this.replaceManifestNow(manifest, expectedRevision),
    );
  }

  private async enqueueManifestMutation<T>(
    mutation: () => Promise<T>,
  ): Promise<T> {
    const operation = this.manifestWriteQueue.then(mutation);
    this.manifestWriteQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async replaceManifestNow(
    manifest: ProjectManifest,
    expectedRevision: string,
  ): Promise<string> {
    const openProject = await this.inspectVerifiedProject();
    if (openProject.revision !== expectedRevision) {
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
      imageStylePrefix: openProject.imageStylePrefix,
    };
    return this.currentProject.revision;
  }

  private async replaceManifestWithDerivedState(
    manifest: ProjectManifest,
    expectedRevision: string,
    updateDerivedState: () => Promise<unknown>,
  ): Promise<void> {
    await this.enqueueManifestMutation(() =>
      this.replaceManifestWithDerivedStateNow(
        manifest,
        expectedRevision,
        updateDerivedState,
      ),
    );
  }

  private async replaceManifestWithDerivedStateNow(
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
    const serializedManifest = serializeProject(manifest);
    const committedProject: OpenProject = {
      packagePath: previousProject.packagePath,
      manifest,
      revision: projectRevision(serializedManifest),
      imageStylePrefix: previousProject.imageStylePrefix,
    };
    const previousDagRevision = (
      await this.dagStateStore.inspect(
        previousProject.packagePath,
        previousProject.manifest.id,
      )
    ).revision;
    let manifestWasCommitted = false;
    this.manifestPublicationInProgress = true;
    try {
      try {
        await atomicWriteFile(
          join(previousProject.packagePath, "project.json"),
          serializedManifest,
          undefined,
          () => {
            manifestWasCommitted = true;
          },
        );
        await updateDerivedState();
        this.currentProject = committedProject;
      } catch (error) {
        if (!manifestWasCommitted) {
          throw error;
        }
        let dagStateChanged = true;
        let dagInspectionError: unknown;
        try {
          dagStateChanged =
            (
              await this.dagStateStore.inspect(
                previousProject.packagePath,
                previousProject.manifest.id,
              )
            ).revision !== previousDagRevision;
        } catch (inspectionError) {
          dagInspectionError = inspectionError;
        }
        if (dagStateChanged) {
          this.currentProject = committedProject;
          this.projectRecoveryRequired = true;
          this.candidateImageArtifactVerifier.clear();
          this.candidateSelectionAuthorityInspectionCache.clear();
          throw new ProductionProblem(
            "project.recovery_required",
            "Reopen the Project to verify a partially durable authority update.",
            {
              cause:
                dagInspectionError === undefined
                  ? error
                  : new AggregateError([error, dagInspectionError]),
            },
          );
        }
        try {
          await atomicWriteFile(
            join(previousProject.packagePath, "project.json"),
            serializeProject(previousProject.manifest),
          );
          this.currentProject = previousProject;
        } catch (rollbackError) {
          this.currentProject = committedProject;
          this.projectRecoveryRequired = true;
          this.candidateImageArtifactVerifier.clear();
          this.candidateSelectionAuthorityInspectionCache.clear();
          throw new ProductionProblem(
            "project.recovery_required",
            "The Project must be reopened to finish recovering a partial update.",
            { cause: new AggregateError([error, rollbackError]) },
          );
        }
        throw error;
      }
    } finally {
      this.manifestPublicationInProgress = false;
    }
  }

  private assertNoProjectOpen(): void {
    if (
      this.currentProject !== null ||
      this.currentCompatibilityProject !== null ||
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
    if (this.projectRecoveryRequired) {
      throw new ProductionProblem(
        "project.recovery_required",
        "Reopen the Project before continuing.",
      );
    }
    const openProject = this.currentProject;
    if (openProject === null || this.currentProjectRootIdentity === null) {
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
  const allowedSourceRatios = [primaryAspectRatio] as const;

  return {
    schemaVersion: 2,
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
      minimumStoryCompleteness: 0.8,
      allowStoryExtension: true,
      shortfallPolicy: "manual_editing",
    },
    narration: {
      provider: "minimax",
      model: DEFAULT_NARRATION_MODEL,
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
      model: "jimeng-5.0-lite",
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
  const missingSources = manifest.sources
    .filter((source) => !sourceNodes.analysis.has(source.id))
    .map((source) => ({
      sourceId: source.id,
      sourceHash: source.sha256,
    }));
  if (missingSources.length > 0) {
    state = await store.registerSources(
      packagePath,
      manifest.id,
      missingSources,
    );
    sourceNodes = indexDagSourceNodes(state);
  }
  const sourceHashInvalidations = manifest.sources.flatMap((source) => {
    const analysis = sourceNodes.analysis.get(source.id);
    return analysis !== undefined &&
      analysis.inputHashes.source_sha256 !== source.sha256
      ? [{ sourceId: source.id, newSourceHash: source.sha256 }]
      : [];
  });
  if (sourceHashInvalidations.length > 0) {
    state = await store.invalidateSources(
      packagePath,
      manifest.id,
      sourceHashInvalidations,
    );
    sourceNodes = indexDagSourceNodes(state);
  }
  const sourcesWithCurrentAnalysisAuthority: Array<{
    source: ProjectManifest["sources"][number];
    analysisSha256: string;
  }> = [];
  const analysisAuthorityMismatchSourceIds: string[] = [];
  for (const source of manifest.sources) {
    if (source.analysisPath === undefined) continue;
    const analysis = sourceNodes.analysis.get(source.id);
    const analysisSha256 = analysisContentSha256(source.analysisPath);
    const analysisMatchesManifest =
      analysis?.status === "succeeded" &&
      analysis.outputs.length === 1 &&
      analysis.outputs[0]?.sha256 === analysisSha256;
    if (!analysisMatchesManifest) {
      analysisAuthorityMismatchSourceIds.push(source.id);
    } else {
      sourcesWithCurrentAnalysisAuthority.push({ source, analysisSha256 });
    }
  }
  if (analysisAuthorityMismatchSourceIds.length > 0) {
    state = await store.invalidateScriptAnalysisDependantsForSources(
      packagePath,
      manifest.id,
      analysisAuthorityMismatchSourceIds,
    );
    sourceNodes = indexDagSourceNodes(state);
  }
  for (const {
    source,
    analysisSha256,
  } of sourcesWithCurrentAnalysisAuthority) {
    const narration = sourceNodes.narration.get(source.id);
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
    if (sameNarrationInputHashes(narration.inputHashes, desiredInputHashes)) {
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
    const master = await readNarrationMaster(packagePath, manifest.id, source);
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
      lock.outputs[0].sha256 === authority.sha256 &&
      sourceNodes.narrationAlignment.has(source.id) &&
      sourceNodes.episodeFinalization.has(source.id)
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
  narrationAlignment: Map<string, DagStateNode>;
  episodeFinalization: Map<string, DagStateNode>;
  episode: {
    baseTimeline: Map<string, DagStateNode>;
    bgmAnalysis: Map<string, DagStateNode>;
    roughMix: Map<string, DagStateNode>;
    storyboard: Map<string, DagStateNode>;
    prompt: Map<string, DagStateNode>;
    imageGenerations: Map<string, DagStateNode[]>;
    imageSelections: Map<string, DagStateNode[]>;
    finalTimeline: Map<string, DagStateNode>;
    render: Map<string, DagStateNode>;
  };
}

function episodeTimelineLifecycleNodes(
  index: DagSourceNodeIndex,
  sourceId: string,
  references: readonly ProjectManifest["episodes"][number][],
): DagStateNode[] {
  const nodes: DagStateNode[] = [];
  const alignment = index.narrationAlignment.get(sourceId);
  if (alignment !== undefined) {
    nodes.push(alignment);
  }
  const finalization = index.episodeFinalization.get(sourceId);
  if (finalization !== undefined) {
    nodes.push(finalization);
  }
  for (const reference of references) {
    const timeline = index.episode.baseTimeline.get(reference.id);
    if (timeline !== undefined && timeline.scope.sourceId === sourceId) {
      nodes.push(timeline);
    }
  }
  return nodes;
}

function indexDagSourceNodes(
  state: DagStateDocument,
  onNodesIndexed?: (count: number) => void,
): DagSourceNodeIndex {
  const index: DagSourceNodeIndex = {
    analysis: new Map(),
    characters: new Map(),
    narration: new Map(),
    narrationLock: new Map(),
    narrationAlignment: new Map(),
    episodeFinalization: new Map(),
    episode: {
      baseTimeline: new Map(),
      bgmAnalysis: new Map(),
      roughMix: new Map(),
      storyboard: new Map(),
      prompt: new Map(),
      imageGenerations: new Map(),
      imageSelections: new Map(),
      finalTimeline: new Map(),
      render: new Map(),
    },
  };
  for (const node of state.nodes) {
    const sourceId = node.scope.sourceId;
    if (sourceId !== undefined) {
      const target =
        node.type === "script.analyze"
          ? index.analysis
          : node.type === "characters.extract"
            ? index.characters
            : node.type === "narration.synthesize"
              ? index.narration
              : node.type === "narration.lock"
                ? index.narrationLock
                : node.type === "narration.align"
                  ? index.narrationAlignment
                  : node.type === "episodes.finalize"
                    ? index.episodeFinalization
                    : null;
      if (target !== null && !target.has(sourceId)) {
        target.set(sourceId, node);
      }
    }

    const episodeId = node.scope.episodeId;
    if (episodeId === undefined) {
      continue;
    }
    const episodeTarget =
      node.type === "timeline.compile_base"
        ? index.episode.baseTimeline
        : node.type === "bgm.select_and_analyze"
          ? index.episode.bgmAnalysis
          : node.type === "bgm.rough_mix"
            ? index.episode.roughMix
            : node.type === "storyboard.generate"
              ? index.episode.storyboard
              : node.type === "prompts.compile"
                ? index.episode.prompt
                : node.type === "timeline.compile_final"
                  ? index.episode.finalTimeline
                  : node.type === "video.render"
                    ? index.episode.render
                    : null;
    if (episodeTarget !== null && !episodeTarget.has(episodeId)) {
      episodeTarget.set(episodeId, node);
    }
    if (node.type === "images.generate") {
      appendDagNode(index.episode.imageGenerations, episodeId, node);
    } else if (node.type === "images.select_default") {
      appendDagNode(index.episode.imageSelections, episodeId, node);
    }
  }
  onNodesIndexed?.(state.nodes.length);
  return index;
}

interface DagProjectionLookupWork {
  sourceNodeLookups: number;
  episodeNodeLookups: number;
}

function indexedDagValue<T>(
  index: ReadonlyMap<string, T>,
  scopeId: string,
  work: DagProjectionLookupWork,
  scope: "source" | "episode",
): T | undefined {
  if (scope === "source") {
    work.sourceNodeLookups += 1;
  } else {
    work.episodeNodeLookups += 1;
  }
  return index.get(scopeId);
}

function appendDagNode(
  index: Map<string, DagStateNode[]>,
  scopeId: string,
  node: DagStateNode,
): void {
  const nodes = index.get(scopeId);
  if (nodes === undefined) {
    index.set(scopeId, [node]);
    return;
  }
  nodes.push(node);
}

async function reconcileScriptAnalysisConfiguration(
  store: DagStateStore,
  packagePath: string,
  manifest: ProjectManifest,
): Promise<void> {
  const currentConfigurationKey = await readScriptEditorConfigurationKey(
    packagePath,
    manifest,
  );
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
  agentRunStore: AgentRunStore,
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
  const catalogs = new Map<string, CharacterDesignCatalogDocument>();
  await Promise.all(
    manifest.sources.map(async (source) => {
      const catalog = await readRecoverableCharacterDesignCatalog(
        packagePath,
        manifest.id,
        source,
      );
      if (catalog !== null) catalogs.set(source.id, catalog);
    }),
  );
  const needsAgentRuntime = manifest.sources.some(({ id }) => {
    const node = sourceNodes.characters.get(id);
    return (
      (node?.status === "succeeded" &&
        !isManualCharacterDesignInputHashes(node.inputHashes)) ||
      catalogs.get(id)?.agentRunId !== undefined
    );
  });
  const runtimeExecutionFingerprint = needsAgentRuntime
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
      const catalog = catalogs.get(source.id);
      const recovered =
        catalog === undefined ||
        configuration === null ||
        runtimeExecutionFingerprint === null
          ? null
          : await recoverCharacterDesignOutputFromAgentRun({
              agentRunStore,
              packagePath,
              projectId: manifest.id,
              source,
              catalog,
              profileId: manifest.agentProfileRefs.characterDesigner,
              configuration,
              runtimeExecutionFingerprint,
            });
      if (recovered !== null) outputRepairs.push(recovered);
      continue;
    }
    const configurationMatches = isManualCharacterDesignInputHashes(
      node.inputHashes,
    )
      ? source.analysisPath !== undefined &&
        node.inputHashes.source_sha256 === source.sha256 &&
        node.inputHashes.analysis_sha256 ===
          analysisContentSha256(source.analysisPath)
      : configuration !== null &&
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
        node.inputHashes.contract_version === sha256("character-designs/v1");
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

async function readRecoverableCharacterDesignCatalog(
  packagePath: string,
  projectId: string,
  source: ProjectManifest["sources"][number],
): Promise<CharacterDesignCatalogDocument | null> {
  if (
    source.characterDesignsPath === undefined ||
    source.characterDesignsSha256 === undefined ||
    source.analysisPath === undefined
  ) {
    return null;
  }
  try {
    const serialized = await readContentAddressedUtf8(
      join(packagePath, source.characterDesignsPath),
      maximumCharacterDesignCatalogBytes,
      source.characterDesignsSha256,
    );
    if (serialized === null) return null;
    return assertValidCharacterDesignCatalog(JSON.parse(serialized), {
      projectId,
      sourceId: source.id,
      sourceSha256: source.sha256,
      analysisSha256: analysisContentSha256(source.analysisPath),
    });
  } catch {
    return null;
  }
}

async function recoverCharacterDesignOutputFromAgentRun(input: {
  agentRunStore: AgentRunStore;
  packagePath: string;
  projectId: string;
  source: ProjectManifest["sources"][number];
  catalog: CharacterDesignCatalogDocument;
  profileId: string;
  configuration: {
    profileSha256: string;
    outputSchemaSha256: string;
  };
  runtimeExecutionFingerprint: string;
}): Promise<DagCharacterDesignOutputRepair | null> {
  const runId = input.catalog.agentRunId;
  if (
    runId === undefined ||
    input.source.analysisPath === undefined ||
    input.source.characterDesignsSha256 === undefined
  ) {
    return null;
  }
  const run = await input.agentRunStore.read(
    input.packagePath,
    input.projectId,
    runId,
  );
  const analysisSha256 = analysisContentSha256(input.source.analysisPath);
  const contractSha256 = sha256("character-designs/v1");
  if (
    run === null ||
    run.status !== "succeeded" ||
    run.role !== "character_designer" ||
    run.sourceId !== input.source.id ||
    run.profileId !== input.profileId ||
    run.profileSha256 !== input.configuration.profileSha256 ||
    run.outputSchemaSha256 !== input.configuration.outputSchemaSha256 ||
    run.runner.executionFingerprint !== input.runtimeExecutionFingerprint ||
    run.inputHashes.profile !== input.configuration.profileSha256 ||
    run.inputHashes.outputSchema !== input.configuration.outputSchemaSha256 ||
    run.inputHashes.runtime !== input.runtimeExecutionFingerprint ||
    run.inputHashes.contract !== contractSha256 ||
    run.inputHashes.source !== input.source.sha256 ||
    run.inputHashes.analysis !== analysisSha256 ||
    run.output?.valid !== true
  ) {
    return null;
  }
  return {
    sourceId: input.source.id,
    inputHashes: {
      source_sha256: input.source.sha256,
      analysis_sha256: analysisSha256,
      agent_profile_sha256: input.configuration.profileSha256,
      output_schema_sha256: input.configuration.outputSchemaSha256,
      runtime_execution_fingerprint: input.runtimeExecutionFingerprint,
      contract_version: contractSha256,
    },
    output: {
      name: "character_designs",
      artifactId: `artifact_character_designs_${input.source.id}`,
      sha256: input.source.characterDesignsSha256,
    },
  };
}

function isManualCharacterDesignInputHashes(
  value: Readonly<Record<string, string>>,
): boolean {
  return value.contract_version === sha256("character-designs/manual/v1");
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
      const cancellationProblem = scriptAnalysisCancellationProblem(run);
      if (cancellationProblem === null) {
        await store.markScriptAnalysisFailed(
          packagePath,
          manifest.id,
          run.sourceId,
          dagProblemFromAgentRun(run.problem),
        );
      } else {
        await store.markScriptAnalysisCancelled(
          packagePath,
          manifest.id,
          run.sourceId,
          dagProblemFromAgentRun(cancellationProblem),
        );
      }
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

function analysisResumeAvailableProblem(): AgentRunProblem {
  return {
    code: "script.analysis_resume_available",
    messageKey: "script.analysis.resume_available",
    retryable: true,
  };
}

function characterDesignRecoveryProblem(
  messageKey:
    | "character_designs.failed"
    | "character_designs.invalid" = "character_designs.failed",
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
  if (
    !Array.isArray(timings) ||
    timings.length === 0 ||
    timings.length > 50_000
  ) {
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

function scaleNarrationTimingSegments(
  timings: readonly NarrationTimingSegment[],
  sourceDurationFrames: number,
  targetDurationFrames: number,
): NarrationTimingSegment[] {
  if (
    timings.length === 0 ||
    targetDurationFrames < timings.length ||
    sourceDurationFrames <= 0
  ) {
    throw new ProductionProblem(
      "narration.retime_invalid",
      "The narration timing segments cannot fit the adjusted duration.",
    );
  }
  const scale = targetDurationFrames / sourceDurationFrames;
  let previousEndFrame = 0;
  return timings.map((timing, index) => {
    const remainingSegments = timings.length - index - 1;
    const latestEndFrame = targetDurationFrames - remainingSegments;
    const startFrame = Math.min(
      latestEndFrame - 1,
      Math.max(previousEndFrame, Math.round(timing.startFrame * scale)),
    );
    const endFrame = Math.min(
      latestEndFrame,
      Math.max(startFrame + 1, Math.round(timing.endFrame * scale)),
    );
    previousEndFrame = endFrame;
    return { ...timing, startFrame, endFrame };
  });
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

function narrationSourceDraftCheckpoint(
  checkpoint: NarrationGenerationCheckpoint,
  generationId: string,
  draft: NarrationDraftReference,
): NarrationGenerationCheckpoint {
  const { retime: _retime, ...providerCheckpoint } = checkpoint;
  return {
    ...providerCheckpoint,
    generationId,
    draft: structuredClone(draft),
  };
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
  try {
    const master = await readNarrationMasterAuthorityDocument(
      packagePath,
      projectId,
      source,
      boundary,
    );
    if (master === null) {
      return null;
    }
    const generationId = narrationGenerationIdFromMaster(master);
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

async function readNarrationMasterAuthorityDocument(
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
    narrationGenerationIdFromMaster(master);
    if (master.projectId !== projectId || master.sourceId !== source.id) {
      throw new ProductionProblem(
        "narration.master_invalid",
        "The Narration Master does not belong to this Source Script.",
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

function scriptAnalysisCancellationProblem(
  run: AgentRunDocument,
): AgentRunProblem | null {
  const problem = run.problem;
  return run.status === "cancelled" &&
    problem?.code === "agent.batch_cancelled" &&
    problem.messageKey === "script.analysis.cancelled" &&
    problem.retryable === false
    ? problem
    : null;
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
  nodes: DagSourceNodeIndex,
  sources: readonly StoredSourceProjection[],
  work: DagProjectionLookupWork,
): ProductionStageStates {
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
    sources.map(({ id: sourceId }) => {
      const lock = indexedDagValue(
        nodes.narrationLock,
        sourceId,
        work,
        "source",
      );
      if (lock !== undefined) {
        return dagNodeStageState(lock);
      }
      const synthesis = indexedDagValue(
        nodes.narration,
        sourceId,
        work,
        "source",
      );
      if (synthesis === undefined) {
        throw new Error("The Narration Synthesis DAG node is unavailable.");
      }
      return dagNodeStageState(synthesis);
    }),
  );
  if (script === "stale" || script === "failed") {
    voice = "stale";
  }
  return {
    "stage.script": script,
    "stage.voice": voice,
    "stage.episodes": episodesStageState(nodes, sources, work),
    "stage.rhythm": rhythmStageState(nodes.episode, work),
    "stage.characters": characterStageState(nodes, sources, work),
    "stage.storyboard": storyboardStageState(nodes.episode, work),
    "stage.images": imageGenerationStageState(nodes.episode, work),
    "stage.final": finalStageState(nodes.episode, work),
  };
}

function characterStageState(
  nodes: DagSourceNodeIndex,
  sources: readonly StoredSourceProjection[],
  work: DagProjectionLookupWork,
): ProductionStageState {
  return aggregateStageStates(
    sources.map((source): ProductionStageState => {
      if (source.analysisStatus === "stale") return "stale";
      if (source.analysisStatus === "failed") return "failed";
      if (source.analysisStatus !== "complete") return "notStarted";
      const characters = indexedDagValue(
        nodes.characters,
        source.id,
        work,
        "source",
      );
      return characters === undefined ? "ready" : dagNodeStageState(characters);
    }),
  );
}

function episodesStageState(
  nodes: DagSourceNodeIndex,
  sources: readonly StoredSourceProjection[],
  work: DagProjectionLookupWork,
): ProductionStageState {
  const sourceIds = new Set(sources.map(({ id }) => id));
  const timelineStatesBySourceAndEpisodeSha256 = new Map<
    string,
    Map<string, ProductionStageState>
  >();
  for (const timeline of nodes.episode.baseTimeline.values()) {
    const sourceId = timeline.scope.sourceId;
    const episodeSha256 = timeline.inputHashes.episode_sha256;
    if (sourceId === undefined || episodeSha256 === undefined) {
      continue;
    }
    let statesByEpisodeSha256 =
      timelineStatesBySourceAndEpisodeSha256.get(sourceId);
    if (statesByEpisodeSha256 === undefined) {
      statesByEpisodeSha256 = new Map();
      timelineStatesBySourceAndEpisodeSha256.set(
        sourceId,
        statesByEpisodeSha256,
      );
    }
    const previous = statesByEpisodeSha256.get(episodeSha256);
    const state = dagNodeStageState(timeline);
    statesByEpisodeSha256.set(
      episodeSha256,
      previous === undefined ? state : aggregateStageStates([previous, state]),
    );
  }
  const states = [...nodes.narrationAlignment.entries()].flatMap(
    ([sourceId, alignment]): ProductionStageState[] => {
      if (!sourceIds.has(sourceId)) {
        return [];
      }
      if (alignment.status !== "succeeded") {
        return [dagNodeStageState(alignment)];
      }
      const finalization = indexedDagValue(
        nodes.episodeFinalization,
        sourceId,
        work,
        "source",
      );
      if (finalization === undefined || finalization.status !== "succeeded") {
        return [
          finalization === undefined
            ? "ready"
            : dagNodeStageState(finalization),
        ];
      }
      const timelineStates =
        timelineStatesBySourceAndEpisodeSha256.get(sourceId);
      return [
        aggregateStageStates(
          finalization.outputs.map(
            ({ sha256 }) => timelineStates?.get(sha256) ?? "ready",
          ),
        ),
      ];
    },
  );
  if (states.length < sources.length) {
    states.push("notStarted");
  }
  return aggregateStageStates(states);
}

function finalStageState(
  nodes: DagSourceNodeIndex["episode"],
  work: DagProjectionLookupWork,
): ProductionStageState {
  return aggregateStageStates(
    [...nodes.imageSelections.entries()].map(
      ([episodeId, selections]): ProductionStageState => {
        if (!selections.every(({ status }) => status === "succeeded")) {
          return aggregateStageStates(selections.map(dagNodeStageState));
        }
        const finalTimeline = indexedDagValue(
          nodes.finalTimeline,
          episodeId,
          work,
          "episode",
        );
        if (finalTimeline === undefined) return "ready";
        if (finalTimeline.status !== "succeeded") {
          return dagNodeStageState(finalTimeline);
        }
        const render = indexedDagValue(
          nodes.render,
          episodeId,
          work,
          "episode",
        );
        return render === undefined ? "ready" : dagNodeStageState(render);
      },
    ),
  );
}

function rhythmStageState(
  nodes: DagSourceNodeIndex["episode"],
  work: DagProjectionLookupWork,
): ProductionStageState {
  return aggregateStageStates(
    [...nodes.baseTimeline.entries()].map(
      ([episodeId, timeline]): ProductionStageState => {
        if (timeline.status !== "succeeded") {
          return dagNodeStageState(timeline);
        }
        const analysis = indexedDagValue(
          nodes.bgmAnalysis,
          episodeId,
          work,
          "episode",
        );
        if (analysis === undefined) {
          return "ready";
        }
        if (analysis.status !== "succeeded") {
          return dagNodeStageState(analysis);
        }
        const roughMix = indexedDagValue(
          nodes.roughMix,
          episodeId,
          work,
          "episode",
        );
        return roughMix === undefined ? "ready" : dagNodeStageState(roughMix);
      },
    ),
  );
}

function storyboardStageState(
  nodes: DagSourceNodeIndex["episode"],
  work: DagProjectionLookupWork,
): ProductionStageState {
  return aggregateStageStates(
    [...nodes.baseTimeline.entries()].map(
      ([episodeId, timeline]): ProductionStageState => {
        if (timeline.status !== "succeeded") return "notStarted";
        const storyboard = indexedDagValue(
          nodes.storyboard,
          episodeId,
          work,
          "episode",
        );
        if (storyboard !== undefined) return dagNodeStageState(storyboard);
        const prompt = indexedDagValue(
          nodes.prompt,
          episodeId,
          work,
          "episode",
        );
        if (prompt !== undefined) return dagNodeStageState(prompt);
        return rhythmEpisodeIsComplete(nodes, episodeId, work)
          ? "ready"
          : "notStarted";
      },
    ),
  );
}

function imageGenerationStageState(
  nodes: DagSourceNodeIndex["episode"],
  work: DagProjectionLookupWork,
): ProductionStageState {
  return aggregateStageStates(
    [...nodes.prompt.entries()].map(
      ([episodeId, prompt]): ProductionStageState => {
        if (prompt.status !== "succeeded") {
          return prompt.status === "stale" || prompt.status === "failed"
            ? "stale"
            : "notStarted";
        }
        const shots =
          indexedDagValue(nodes.imageGenerations, episodeId, work, "episode") ??
          [];
        return shots.length === 0
          ? "ready"
          : aggregateStageStates(shots.map(dagNodeStageState));
      },
    ),
  );
}

function rhythmEpisodeIsComplete(
  nodes: DagSourceNodeIndex["episode"],
  episodeId: string,
  work: DagProjectionLookupWork,
): boolean {
  const roughMix = indexedDagValue(nodes.roughMix, episodeId, work, "episode");
  return roughMix?.status === "succeeded";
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
  if (isScriptAnalysisLocalResumePending(node)) {
    return "stale";
  }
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
    "config",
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

function serializeProjectImageGenerationConfiguration(
  stylePrefix: string,
): string {
  return `${JSON.stringify({ schemaVersion: 1, stylePrefix }, null, 2)}\n`;
}

async function readProjectImageStylePrefix(
  packagePath: string,
): Promise<string> {
  const configurationPath = join(
    packagePath,
    projectImageGenerationConfigurationPath,
  );
  try {
    if (!(await realFileExists(configurationPath))) {
      return DEFAULT_IMAGE_STYLE_PREFIX;
    }
    const serialized = await readBoundedRegularFileUtf8(
      configurationPath,
      maximumProjectImageGenerationConfigurationBytes,
      { requireSingleLink: true },
    );
    const value: unknown = JSON.parse(serialized);
    if (
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      Object.keys(value).sort().join(",") !== "schemaVersion,stylePrefix" ||
      !("schemaVersion" in value) ||
      value.schemaVersion !== 1 ||
      !("stylePrefix" in value) ||
      !isImageStylePrefix(value.stylePrefix)
    ) {
      throw new Error("Invalid image generation configuration.");
    }
    return value.stylePrefix;
  } catch (error) {
    if (error instanceof ProductionProblem) throw error;
    throw new ProductionProblem(
      "project.image_style_invalid",
      "The Project image style configuration is invalid.",
      { cause: error },
    );
  }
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
    const mayNeedVisualPromptMigration =
      hasHistoricalBundledVisualSkills(discoveredSkills);
    const characterDesignerMigration =
      (await planPreReferencePromptCharacterDesignerMigration(
        packagePath,
        profiles,
        discoveredSkills,
      )) ??
      (await planHistoricalBundledCharacterDesignerMigration(
        packagePath,
        profiles,
        discoveredSkills,
      ));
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
    if (mayNeedVisualPromptMigration) {
      const refreshedProfiles = await readAgentProfilesDocument(packagePath);
      const refreshedSkills = await discoverProjectSkills(packagePath);
      const visualPromptMigration =
        await planHistoricalBundledVisualPromptMigration(
          packagePath,
          refreshedProfiles,
          refreshedSkills,
        );
      await applyHistoricalBundledVisualPromptMigration(
        packagePath,
        visualPromptMigration,
        boundary,
      );
    }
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
  "agents/schemas/storyboard-director-output.schema.json": [
    // Ticket 14 moved image-model choice out of Storyboard Shots. Projects
    // created before that change retain the retired imageModelOverride field.
    "7d4a28d5fff931225d76ba197353454f8e742fd55b9375438d9ff9d73fa8f2a6",
  ],
  "agents/schemas/prompt-writer-output.schema.json": [
    // Historical bundled Prompt Writer contract allowed exclusion text.
    "6e53df2455633eac3a4e0b6d2d0cbb6d15ff0c4bd90a9a25c5ea1f974ac1c259",
  ],
  "agents/schemas/prompt-manifest.schema.json": [
    // Historical bundled Prompt Manifest predates JiMeng 5.0 Lite. Runtime
    // compatibility remains permissive here so active legacy manifests can be
    // opened, while new Prompt Writer output is required to return "".
    "4ee8d99828261c29546f5a1daa16911503282e518a59a12fd447e652527ad517",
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
    return createHash("sha256").update(canonicalJsonValue(value)).digest("hex");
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
    .map((key) => `${JSON.stringify(key)}:${canonicalJsonValue(record[key])}`)
    .join(",")}}`;
}

const historicalBundledCharacterDesignerSchemaSemanticSha256 =
  "49b6e1ccd098a749574ad50a1fbd5db48258cc60229ec68104c98f227253c802";
const historicalBundledCharacterDesignerSkillSha256 =
  "d5f56ddee633453fd2d2f31fb7608380db4f0b34f4985a4de73d0d711ec9557f";
const historicalBundledCharacterDesignerSkillPackageSha256 =
  "fab398e893c51f98b42d4caa4a3ca26218163f34688ea952bb678dee1b8295b1";
const preReferencePromptCharacterDesignerSchemaSemanticSha256 =
  "04290018552103404958de2d6bff25f0c07e7421974d34321ac607499ae08b78";
const preReferencePromptCharacterDesignerSkillSha256 =
  "ee0aedfd05be761c77363e73629b4e3384a5b62bdb8a780f5d17c02172afd039";
const preReferencePromptCharacterDesignerSkillPackageSha256 =
  "66100f406320c361328282ff0c86a439301b4ff4bf5b1f1fa7fda9b9a7c116fa";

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

const preReferencePromptCharacterDesignerProfile: AgentProfile = {
  ...historicalBundledCharacterDesignerProfile,
  skills: [
    {
      id: "staticcomic-character-designer",
      sha256: preReferencePromptCharacterDesignerSkillPackageSha256,
      invocation: "explicit",
    },
  ],
};

interface BundledCharacterDesignerBaseline {
  schemaSemanticSha256: string;
  skillSha256: string;
  skillPackageSha256: string;
  profile: AgentProfile;
}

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
  return planBundledCharacterDesignerMigration(
    packagePath,
    loadedProfiles,
    discoveredSkills,
    {
      schemaSemanticSha256:
        historicalBundledCharacterDesignerSchemaSemanticSha256,
      skillSha256: historicalBundledCharacterDesignerSkillSha256,
      skillPackageSha256: historicalBundledCharacterDesignerSkillPackageSha256,
      profile: historicalBundledCharacterDesignerProfile,
    },
  );
}

async function planPreReferencePromptCharacterDesignerMigration(
  packagePath: string,
  loadedProfiles: LoadedAgentProfiles,
  discoveredSkills: readonly ProjectSkill[],
): Promise<BundledCharacterDesignerMigration | null> {
  return planBundledCharacterDesignerMigration(
    packagePath,
    loadedProfiles,
    discoveredSkills,
    {
      schemaSemanticSha256:
        preReferencePromptCharacterDesignerSchemaSemanticSha256,
      skillSha256: preReferencePromptCharacterDesignerSkillSha256,
      skillPackageSha256: preReferencePromptCharacterDesignerSkillPackageSha256,
      profile: preReferencePromptCharacterDesignerProfile,
    },
  );
}

async function planBundledCharacterDesignerMigration(
  packagePath: string,
  loadedProfiles: LoadedAgentProfiles,
  discoveredSkills: readonly ProjectSkill[],
  baseline: BundledCharacterDesignerBaseline,
): Promise<BundledCharacterDesignerMigration | null> {
  const schemaFile = defaultAgentSchemaFiles.find(
    ({ relativePath }) =>
      relativePath === "agents/schemas/character-designs.schema.json",
  );
  const skillFile = defaultProjectSkillFiles.find(
    ({ relativePath }) =>
      relativePath === "agents/skills/staticcomic-character-designer/SKILL.md",
  );
  if (schemaFile === undefined || skillFile === undefined) {
    return null;
  }

  const schemaPath = join(packagePath, schemaFile.relativePath);
  const skillPath = join(packagePath, skillFile.relativePath);
  const profilesPath = join(packagePath, "agents/profiles.json");
  const [schemaBytes, skillBytes, profilesBytes] = await Promise.all([
    readBoundedRegularFileBytes(schemaPath, maximumAgentOutputSchemaBytes),
    readBoundedRegularFileBytes(skillPath, maximumAgentOutputSchemaBytes),
    readBoundedRegularFileBytes(profilesPath, maximumAgentProfilesBytes),
  ]);
  const profileIndex = loadedProfiles.document.profiles.findIndex(
    ({ id }) => id === baseline.profile.id,
  );
  const profile = loadedProfiles.document.profiles[profileIndex];
  const discoveredSkill = discoveredSkills.find(
    ({ id }) => id === "staticcomic-character-designer",
  );
  if (
    agentSchemaSemanticSha256(schemaBytes.toString("utf8")) !==
      baseline.schemaSemanticSha256 ||
    sha256(skillBytes) !== baseline.skillSha256 ||
    discoveredSkill?.sha256 !== baseline.skillPackageSha256 ||
    profile === undefined ||
    canonicalJsonValue(profile) !== canonicalJsonValue(baseline.profile) ||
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
            promptTemplate: characterDesignerPromptTemplate,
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

const historicalBundledVisualSkillBaselines = [
  {
    id: "staticcomic-storyboard",
    profileId: "agent_profile_storyboard_director",
    relativePath: "agents/skills/staticcomic-storyboard/SKILL.md",
    fileSha256:
      "9fd9169678906610baa730af396fa73ece0acdd0bfc790ef5a49aa4283c39839",
    packageSha256:
      "a8a4cc03ce6af05ea8f535c7e77db75629eb2fe8e1cf57b908a92eed7b368fdb",
    promptTemplate:
      "按 Timeline 与 Beat Map 的帧范围生成完整 Storyboard Shots，复用角色身份引用并严格按输出 Schema 返回。",
  },
  {
    id: "staticcomic-jimeng-prompt",
    profileId: "agent_profile_prompt_writer",
    relativePath: "agents/skills/staticcomic-jimeng-prompt/SKILL.md",
    fileSha256:
      "bcde89110e9b5730bf40aa01bedb3ef5244328f7bb657e10a2b72ff43a22a2b5",
    packageSha256:
      "50aa83ad30714204beddc45fd6e3da56fc23f93cb19112eb001d7d409ba5cad5",
    promptTemplate:
      "为每个已批准 Storyboard Shot 恰好生成一组即梦提示词与负向约束，严格按输出 Schema 返回。",
  },
] as const;

function hasHistoricalBundledVisualSkills(
  discoveredSkills: readonly ProjectSkill[],
): boolean {
  return historicalBundledVisualSkillBaselines.some((baseline) =>
    discoveredSkills.some(
      ({ id, sha256: skillSha256 }) =>
        id === baseline.id && skillSha256 === baseline.packageSha256,
    ),
  );
}

interface BundledVisualSkillMigration {
  id: string;
  profileId: string;
  file: BundledAgentSchemaMigration;
  expectedPackageSha256: string;
}

interface BundledVisualPromptMigration {
  skills: readonly BundledVisualSkillMigration[];
  profiles: BundledAgentSchemaMigration;
  expectedProfiles: ReadonlyMap<string, AgentProfile>;
}

async function planHistoricalBundledVisualPromptMigration(
  packagePath: string,
  loadedProfiles: LoadedAgentProfiles,
  discoveredSkills: readonly ProjectSkill[],
): Promise<BundledVisualPromptMigration | null> {
  const skillHashes = new Map(
    discoveredSkills.map(({ id, sha256: skillSha256 }) => [id, skillSha256]),
  );
  const currentDefaults = createDefaultAgentProfiles(skillHashes);
  const plannedSkills: BundledVisualSkillMigration[] = [];
  const desiredSkillHashes = new Map(skillHashes);

  for (const baseline of historicalBundledVisualSkillBaselines) {
    const defaultSkill = defaultProjectSkillFiles.find(
      ({ relativePath }) => relativePath === baseline.relativePath,
    );
    const currentDefaultProfile = currentDefaults.profiles.find(
      ({ id }) => id === baseline.profileId,
    );
    const loadedProfile = loadedProfiles.document.profiles.find(
      ({ id }) => id === baseline.profileId,
    );
    const discoveredSkill = discoveredSkills.find(
      ({ id }) => id === baseline.id,
    );
    if (
      defaultSkill === undefined ||
      currentDefaultProfile === undefined ||
      loadedProfile === undefined ||
      discoveredSkill?.sha256 !== baseline.packageSha256
    ) {
      continue;
    }
    const skillPath = join(packagePath, baseline.relativePath);
    const skillBytes = await readBoundedRegularFileBytes(
      skillPath,
      maximumAgentOutputSchemaBytes,
    );
    if (
      sha256(skillBytes) !== baseline.fileSha256 ||
      canonicalJsonValue(loadedProfile) !==
        canonicalJsonValue({
          ...currentDefaultProfile,
          promptTemplate: baseline.promptTemplate,
        })
    ) {
      continue;
    }
    const expectedPackageSha256 = bundledSingleFileSkillPackageSha256(
      "SKILL.md",
      defaultSkill.contents,
    );
    desiredSkillHashes.set(baseline.id, expectedPackageSha256);
    plannedSkills.push({
      id: baseline.id,
      profileId: baseline.profileId,
      expectedPackageSha256,
      file: {
        absolutePath: skillPath,
        backupPath: join(
          packagePath,
          "agents",
          `${baseline.id}.SKILL.md.backup-${baseline.fileSha256}`,
        ),
        originalBytes: skillBytes,
        originalSha256: baseline.fileSha256,
        upgrade: defaultSkill.contents,
      },
    });
  }

  if (plannedSkills.length === 0) return null;

  const desiredDefaults = createDefaultAgentProfiles(desiredSkillHashes);
  const expectedProfiles = new Map<string, AgentProfile>();
  for (const plannedSkill of plannedSkills) {
    const profile = desiredDefaults.profiles.find(
      ({ id }) => id === plannedSkill.profileId,
    );
    if (profile === undefined) return null;
    expectedProfiles.set(profile.id, profile);
  }
  const updatedProfiles: AgentProfilesDocument = {
    schemaVersion: 1,
    profiles: loadedProfiles.document.profiles.map(
      (profile) => expectedProfiles.get(profile.id) ?? profile,
    ),
  };
  if (!isAgentProfilesDocument(updatedProfiles)) {
    throw new Error("The migrated visual Agent Profiles are invalid.");
  }
  const profilesPath = join(packagePath, "agents/profiles.json");
  const profilesBytes = await readBoundedRegularFileBytes(
    profilesPath,
    maximumAgentProfilesBytes,
  );
  if (sha256(profilesBytes) !== loadedProfiles.revision) return null;
  const profilesSha256 = sha256(profilesBytes);
  const migration: BundledVisualPromptMigration = {
    skills: plannedSkills,
    profiles: {
      absolutePath: profilesPath,
      backupPath: `${profilesPath}.backup-${profilesSha256}`,
      originalBytes: profilesBytes,
      originalSha256: profilesSha256,
      upgrade: serializeBoundedAgentProfilesDocument(updatedProfiles),
    },
    expectedProfiles,
  };
  await Promise.all(
    [...migration.skills.map(({ file }) => file), migration.profiles].map(
      (file) => assertCompatibleSchemaMigrationBackup(file),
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
      migratedProfile.skills[0]?.sha256 !== migration.expectedSkillPackageSha256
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

async function applyHistoricalBundledVisualPromptMigration(
  packagePath: string,
  migration: BundledVisualPromptMigration | null,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<void> {
  if (migration === null) return;
  const files = [
    ...migration.skills.map(({ file }) => file),
    migration.profiles,
  ];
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
      if (created !== null) createdBackups.push(created);
    }

    for (const skill of migration.skills) {
      await beforeBundledAgentMigrationWrite(
        packagePath,
        skill.file,
        "upgrade",
        boundary,
      );
      await assertSchemaMigrationSourceUnchanged(skill.file);
      attempted.push(skill.file);
      await conditionallyPublishBundledAgentMigrationFile(
        packagePath,
        skill.file,
        "upgrade",
        maximumAgentOutputSchemaBytes,
        boundary,
        async (temporaryPath) => {
          const serialized = await readBoundedRegularFileUtf8(
            temporaryPath,
            maximumAgentOutputSchemaBytes,
          );
          if (serialized !== skill.file.upgrade) {
            throw new Error(`The migrated ${skill.id} Skill is invalid.`);
          }
        },
      );
    }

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
          throw new Error("The migrated visual Agent Profiles are invalid.");
        }
      },
    );

    const [migratedSkills, migratedProfiles] = await Promise.all([
      discoverProjectSkills(packagePath),
      readAgentProfilesDocument(packagePath),
    ]);
    for (const skill of migration.skills) {
      const migratedSkill = migratedSkills.find(({ id }) => id === skill.id);
      const expectedProfile = [...migration.expectedProfiles.values()].find(
        ({ skills }) => skills.some(({ id }) => id === skill.id),
      );
      const migratedProfile = migratedProfiles.document.profiles.find(
        ({ id }) => id === expectedProfile?.id,
      );
      if (
        migratedSkill?.sha256 !== skill.expectedPackageSha256 ||
        expectedProfile === undefined ||
        migratedProfile === undefined ||
        canonicalJsonValue(migratedProfile) !==
          canonicalJsonValue(expectedProfile)
      ) {
        throw new Error("The migrated visual Skill binding is inconsistent.");
      }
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
        "Visual Agent bundle migration could not be rolled back.",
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
  constructor(
    readonly recoveryRelativePath?: string,
    options?: ErrorOptions,
  ) {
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
  const targetRelativePath = projectStorageRelativePath(
    packagePath,
    targetPath,
  );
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
    const openedTemporaryMetadata = await temporaryHandle.stat({
      bigint: true,
    });
    if (
      !openedTemporaryMetadata.isFile() ||
      openedTemporaryMetadata.nlink !== 1n
    ) {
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
      throw new BundledAgentMigrationConflict(recoveryRelativePath, {
        cause: new AggregateError(
          [error, ...recoveryErrors],
          `Bundled Agent migration recovery is retained at ${recoveryRelativePath}.`,
        ),
      });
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
    throw new BundledAgentMigrationConflict(created.migration.backupPath);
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

function assertCharacterReferenceGenerationInput(
  input: Readonly<ReadCharacterReferenceGenerationInput>,
): void {
  if (
    !isCharacterReferenceGenerationHistoryInput(input) ||
    !/^[a-f0-9]{64}$/u.test(input.generationInputSha256)
  ) {
    throw new ProductionProblem(
      "character_reference.request_invalid",
      "The Character Reference generation request is invalid.",
    );
  }
}

function assertCharacterReferenceGenerationHistoryInput(
  input: Readonly<ReadCharacterReferenceGenerationHistoryInput>,
): void {
  if (!isCharacterReferenceGenerationHistoryInput(input)) {
    throw new ProductionProblem(
      "character_reference.request_invalid",
      "The Character Reference generation request is invalid.",
    );
  }
}

function isCharacterReferenceGenerationHistoryInput(
  input: Readonly<ReadCharacterReferenceGenerationHistoryInput>,
): boolean {
  return (
    /^source_[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/u.test(input.sourceId) &&
    /^character_design_[A-Za-z0-9][A-Za-z0-9._-]{0,103}$/u.test(
      input.characterDesignId,
    )
  );
}

function characterReferenceGenerationRelativePath(
  input: Readonly<
    Pick<
      CharacterReferenceGenerationDocument,
      "sourceId" | "characterDesignId" | "generationInputSha256"
    >
  >,
): string {
  return (
    `characters/reference-generations/${input.sourceId}/` +
    `${input.characterDesignId}.${input.generationInputSha256}.json`
  );
}

const maximumAgentProfilesBytes = 1024 * 1024;
const maximumAgentOutputSchemaBytes = 8 * 1024 * 1024;
const maximumProjectDocumentBytes = 64 * 1024 * 1024;
const maximumEpisodeIndexArtifactConcurrency = 8;
const maximumSourceAnalysisArtifactConcurrency = 8;
const maximumEpisodeDocumentBytes = 1024 * 1024;
const maximumBaseTimelineBytes = 32 * 1024 * 1024;
const maximumSourceScriptBytes = 4 * 1024 * 1024;
const maximumAnalysisBytes = 8 * 1024 * 1024;
const maximumCharacterDesignerOutputBytes = 16 * 1024 * 1024;
const maximumCharacterDesignCatalogBytes = 16 * 1024 * 1024;
const maximumCharacterReferenceGenerationBytes = 256 * 1024;
const maximumCharacterReferenceGenerationStateEntries = 64;
const maximumCharacterReferenceGenerationDirectoryEntries = 4_096;
const maximumStoryboardDirectorOutputBytes = 32 * 1024 * 1024;
const maximumStoryboardDocumentBytes = 32 * 1024 * 1024;
const maximumPromptWriterOutputBytes = 32 * 1024 * 1024;
const maximumPromptManifestBytes = 32 * 1024 * 1024;
const maximumCandidateManifestBytes = 32 * 1024 * 1024;
const maximumSelectionManifestBytes = 32 * 1024 * 1024;
const maximumEpisodeSrtBytes = 32 * 1024 * 1024;
const maximumFinalTimelineBytes = 32 * 1024 * 1024;
const maximumRenderManifestBytes = 32 * 1024 * 1024;
const maximumDeliveryManifestBytes = 64 * 1024 * 1024;
const maximumDeliveryTextScanBytes = 64 * 1024 * 1024;
const maximumDeliveryAgentRecordBytes = 2 * 1024 * 1024;
const maximumDeliveryAgentEventsBytes = 8 * 1024 * 1024;
const maximumDeliveryAgentOutputBytes = 32 * 1024 * 1024;
const maximumDeliveryProductionLogBytes = 8 * 1024 * 1024;
const maximumDeliveryChecklistBytes = 1024 * 1024;
const maximumNarrationOverrideBytes = 4 * 1024 * 1024;
const maximumNarrationOverrideCharacters = 2_000_000;
const maximumNarrationAudioBytes = 64 * 1024 * 1024;
const maximumNarrationTimestampsBytes = 32 * 1024 * 1024;
const maximumNarrationMasterBytes = 32 * 1024 * 1024;
const maximumNarrationRetimeDurationDriftFrames = 3;
const maximumPronunciationLexiconBytes = 256 * 1024;
const maximumNarrationVoiceAssetsBytes = 1024 * 1024;
const maximumNarrationVoicePreviewBytes = 16 * 1024 * 1024;
const narrationVoiceAssetsRelativePath =
  "sources/narration/voice-assets.v1.json";
const maximumBgmAudioBytes = 512 * 1024 * 1024;
const maximumBgmAudioStreamChunkBytes = 64 * 1024;
const maximumBgmAudioHeaderBytes = 1024 * 1024;
const maximumRetainedBgmAudioStageEntries = 64;
const maximumScannedBgmAudioStageEntries = 128;
const bgmAudioStageDirectoryName = ".bgm-audio-stages";
const bgmAudioStagePrefix = ".bgm-audio-stage-";
const bgmAudioStageName =
  /^\.bgm-audio-stage-([a-f0-9]{64})-([a-f0-9]{64})-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/u;
const activeBgmAudioStageOwners = new Map<string, symbol>();
const maximumBeatMapBytes = 32 * 1024 * 1024;
const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

function assertEpisodeFinalTimelineRequestAuthority(
  openProject: OpenProject,
  input: {
    episodeId: string;
    expectedProjectRevision: string;
    expectedTimelineRevision: number;
    expectedCandidateManifestRevision: number;
    expectedSelectionManifestRevision: number;
  },
): ProjectManifest["episodes"][number] {
  if (openProject.revision !== input.expectedProjectRevision) {
    throw new ProductionProblem(
      "project.revision_stale",
      "项目已更新。请重新打开“成片”后再试。",
      { retryable: true },
    );
  }
  const episode = findEpisodeReference(openProject.manifest, input.episodeId);
  if (
    episode.timelineRevision !== input.expectedTimelineRevision ||
    episode.candidateManifest?.revision !==
      input.expectedCandidateManifestRevision ||
    episode.selectionManifest?.revision !==
      input.expectedSelectionManifestRevision
  ) {
    throw new ProductionProblem(
      "render.inputs_changed",
      "时间线或选图已更新。请确认后重试。",
      { retryable: true },
    );
  }
  return episode;
}

function renderInputsMissingProblem(cause?: unknown): ProductionProblem {
  return new ProductionProblem(
    "render.inputs_missing",
    "所选图片或渲染素材缺失。请返回“候选图”确认选择后重试。",
    { cause, retryable: true },
  );
}

function asEpisodeRenderInputProblem(error: unknown): ProductionProblem {
  if (
    error instanceof CopyBoundedRegularFileProblem &&
    error.code === "copy_bounded.aborted"
  ) {
    return new ProductionProblem("render.cancelled", "已取消渲染。", {
      cause: error,
      retryable: true,
    });
  }
  if (
    error instanceof ProductionProblem &&
    [
      "project.revision_stale",
      "project.root_changed",
      "project.recovery_required",
      "render.inputs_changed",
      "render.inputs_missing",
    ].includes(error.code)
  ) {
    return error;
  }
  if (
    error instanceof CopyBoundedRegularFileProblem ||
    error instanceof BoundedRegularFileProblem ||
    (error instanceof ProductionProblem &&
      [
        "candidate_manifest.invalid",
        "selection_manifest.invalid",
        "selection_manifest.candidate_required",
        "selection_manifest.authority_invalid",
        "storyboard.inputs_required",
        "storyboard.rough_mix_required",
        "bgm.mix_invalid",
      ].includes(error.code)) ||
    isMissingPathError(error)
  ) {
    return renderInputsMissingProblem(error);
  }
  return new ProductionProblem(
    "render.input_invalid",
    "渲染素材无法验证。请检查时间线与选图后重试。",
    { cause: error, retryable: true },
  );
}

function renderWarningFor(
  manualPaddingFrames: number,
): EpisodeRenderWarning | null {
  return manualPaddingFrames > 0
    ? {
        code: "render.manual_padding",
        manualPaddingFrames,
        blocking: false,
      }
    : null;
}

function deliveryWarningFor(
  manualPaddingFrames: number,
): EpisodeDeliverySnapshot["warning"] {
  return manualPaddingFrames > 0
    ? {
        code: "delivery.manual_padding_required",
        frames: manualPaddingFrames,
        seconds: manualPaddingFrames / 30,
        blocking: false,
      }
    : null;
}

function sameEpisodeDeliveryManifestFile(
  observed: Readonly<DeliveryManifestFile>,
  expected: Readonly<DeliveryManifestFile>,
): boolean {
  return (
    observed.role === expected.role &&
    observed.relativePath === expected.relativePath &&
    observed.sha256 === expected.sha256 &&
    observed.mediaType === expected.mediaType &&
    observed.bytes === expected.bytes
  );
}

function episodeDeliveryInventoryInvalidProblem(): ProductionProblem {
  return new ProductionProblem(
    "delivery.bundle_invalid",
    "现有素材包清单与当前成片材料不一致。",
    { retryable: false },
  );
}

function emptyEpisodeDeliverySnapshot(
  projectRevision: string,
  episode: ProjectManifest["episodes"][number],
  status: "not_ready" | "ready" | "failed",
  warning: EpisodeDeliverySnapshot["warning"],
  problem: EpisodeDeliverySnapshot["problem"],
): EpisodeDeliverySnapshot {
  return {
    projectRevision,
    timelineRevision: episode.timelineRevision,
    episodeId: episode.id,
    status,
    bundleId: null,
    bundleName: null,
    fileCount: 0,
    totalBytes: 0,
    verification: null,
    warning,
    problem,
  };
}

function completedEpisodeDeliverySnapshot(
  projectRevision: string,
  episode: ProjectManifest["episodes"][number],
  bundleName: string,
  manifest: Readonly<DeliveryManifestDocument>,
): EpisodeDeliverySnapshot {
  const manualPadding = manifest.warnings.find(
    (warning) => warning.code === "manual_padding_required",
  );
  return {
    projectRevision,
    timelineRevision: episode.timelineRevision,
    episodeId: episode.id,
    status: "complete",
    bundleId: manifest.bundleId,
    bundleName,
    fileCount: manifest.files.length,
    totalBytes: manifest.files.reduce((total, file) => total + file.bytes, 0),
    verification: {
      schemasValid: manifest.verification.schemasValid,
      filesPresent: manifest.verification.filesPresent,
      videoPlayable: manifest.verification.videoPlayable,
      videoPropertiesMatch: manifest.verification.videoPropertiesMatch,
      secretsScanPassed: manifest.verification.secretsScanPassed,
    },
    warning:
      manualPadding?.code === "manual_padding_required"
        ? deliveryWarningFor(manualPadding.valueFrames)
        : null,
    problem: null,
  };
}

function episodeDeliveryBundleName(
  episode: ProjectManifest["episodes"][number],
  bundleId: string,
): string {
  const suffix = `.${bundleId.slice(0, 21)}.staticcomic-delivery`;
  const fallback = `第 ${episode.ordinal} 集`;
  const cleaned =
    (episode.title?.trim() || fallback)
      .normalize("NFC")
      .replace(/[\\/:\u0000-\u001f\u007f]/gu, "-")
      .replace(/\s+/gu, " ")
      .replace(/^[. ]+|[. ]+$/gu, "") || fallback;
  const maximumBaseBytes = 240 - Buffer.byteLength(suffix, "utf8");
  let base = "";
  for (const scalar of cleaned) {
    if (Buffer.byteLength(base + scalar, "utf8") > maximumBaseBytes) break;
    base += scalar;
  }
  base = base.replace(/[. ]+$/gu, "") || fallback;
  return `${base}${suffix}`;
}

function episodeDeliveryChecklist(
  authority: Readonly<PreparedEpisodeDeliveryAuthority>,
  candidateCount: number,
  agentRunCount: number,
): string {
  const paddingFrames = authority.episode.manualPaddingFrames;
  const paddingLine =
    paddingFrames > 0
      ? `- [ ] 手动补齐缺口：${paddingFrames} 帧（${(
          paddingFrames / 30
        ).toFixed(3)} 秒，30 fps；以帧数为准）`
      : "- [x] 无需手动补齐时长";
  return [
    "# 静态漫画交付检查单",
    "",
    `- 项目：${authority.openProject.manifest.title}`,
    `- 分集：${authority.episode.title ?? `第 ${authority.episode.ordinal} 集`}`,
    `- 分集 ID：${authority.episode.id}`,
    `- 交付 ID：${authority.bundleId}`,
    `- 画面：${authority.finalTimeline.document.width} × ${authority.finalTimeline.document.height}，30 fps`,
    `- 时长：${authority.finalTimeline.document.durationFrames} 帧`,
    `- 候选图：${candidateCount} 张`,
    `- Agent 运行记录：${agentRunCount} 条`,
    "",
    "## 自动校验",
    "",
    "- [x] 数据结构有效",
    "- [x] 文件齐全且校验和一致",
    "- [x] 成片可播放，规格与项目一致",
    "- [x] 未发现凭据或浏览器认证数据",
    "",
    "## 人工交付",
    "",
    paddingLine,
    "- [ ] 抽查字幕、配音、音乐（如有）与画面同步",
    "- [ ] 确认发布平台标题、封面和版权信息",
    "",
  ].join("\n");
}

function deliverySecretScanFilesForEntries(
  entries: readonly Readonly<DeliveryBundleEntry>[],
): DeliverySecretScanFileDescriptor[] {
  const bySourcePath = new Map<string, DeliverySecretScanFileDescriptor>();
  for (const { sourceRelativePath, file } of entries) {
    const descriptor = {
      relativePath: sourceRelativePath,
      bytes: file.bytes,
      sha256: file.sha256,
    };
    const previous = bySourcePath.get(sourceRelativePath);
    if (
      previous !== undefined &&
      (previous.bytes !== descriptor.bytes ||
        previous.sha256 !== descriptor.sha256)
    ) {
      throw new DeliverySecretScanProblem("delivery.secret_scan_failed", true);
    }
    bySourcePath.set(sourceRelativePath, descriptor);
  }
  return [...bySourcePath.values()].sort((left, right) =>
    compareCodeUnits(left.relativePath, right.relativePath),
  );
}

function isDeliveryTextScanMediaType(mediaType: string): boolean {
  return (
    mediaType === "application/json" ||
    mediaType === "application/x-ndjson" ||
    mediaType === "application/x-subrip" ||
    mediaType === "text/plain; charset=utf-8" ||
    mediaType === "text/markdown; charset=utf-8"
  );
}

async function assertDeliveryTextContainsNoSecrets(
  packagePath: string,
  relativePath: string,
  maximumBytes: number,
  mediaType: string,
): Promise<void> {
  let serialized: string;
  try {
    serialized = await readBoundedRegularFileUtf8(
      join(packagePath, relativePath),
      maximumBytes,
      { requireSingleLink: true },
    );
  } catch (error) {
    throw new ProductionProblem(
      "delivery.secret_scan_failed",
      "无法安全检查交付材料。请重新载入后再试。",
      { cause: error, retryable: true },
    );
  }
  if (containsHighConfidenceSecret(serialized)) {
    throw deliverySecretDetectedProblem();
  }
  try {
    if (mediaType === "application/json") {
      assertDeliveryValueContainsNoSecrets(JSON.parse(serialized) as unknown);
    } else if (mediaType === "application/x-ndjson") {
      for (const line of serialized.split(/\r?\n/u)) {
        if (line.trim().length === 0) continue;
        assertDeliveryValueContainsNoSecrets(JSON.parse(line) as unknown);
      }
    }
  } catch (error) {
    if (
      error instanceof ProductionProblem &&
      error.code === "delivery.secret_detected"
    ) {
      throw error;
    }
    throw new ProductionProblem(
      "delivery.secret_scan_failed",
      "交付材料无法完成安全检查。请重新生成相关材料。",
      { cause: error, retryable: true },
    );
  }
}

function assertDeliveryValueContainsNoSecrets(value: unknown): void {
  const pending: Array<{ value: unknown; depth: number }> = [
    { value, depth: 0 },
  ];
  let visited = 0;
  while (pending.length > 0) {
    const current = pending.pop()!;
    visited += 1;
    if (visited > 1_000_000 || current.depth > 64) {
      throw new ProductionProblem(
        "delivery.secret_scan_failed",
        "交付材料过于复杂，无法完成安全检查。",
        { retryable: false },
      );
    }
    if (typeof current.value === "string") {
      if (containsHighConfidenceSecret(current.value)) {
        throw deliverySecretDetectedProblem();
      }
      continue;
    }
    if (Array.isArray(current.value)) {
      for (const child of current.value) {
        pending.push({ value: child, depth: current.depth + 1 });
      }
      continue;
    }
    if (current.value === null || typeof current.value !== "object") continue;
    for (const [key, child] of Object.entries(
      current.value as Record<string, unknown>,
    )) {
      if (isDeliverySensitiveFieldName(key)) {
        throw deliverySecretDetectedProblem();
      }
      pending.push({ value: child, depth: current.depth + 1 });
    }
  }
}

function isDeliverySensitiveFieldName(key: string): boolean {
  const normalized = key.replace(/[-_\s]/gu, "").toLowerCase();
  if (
    [
      "secretslotid",
      "secretslotids",
      "secretsscanpassed",
      "inputtokens",
      "cachedinputtokens",
      "outputtokens",
      "tokenusage",
    ].includes(normalized)
  ) {
    return false;
  }
  return /(?:authorization|cookie|credential|password|passphrase|secret|apikey|accesstoken|refreshtoken|sessiontoken)/u.test(
    normalized,
  );
}

function containsHighConfidenceSecret(value: string): boolean {
  return [
    /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/u,
    /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/iu,
    /\bsk-[A-Za-z0-9_-]{16,}\b/u,
    /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{16,}\b/u,
    /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/u,
    /\bAKIA[A-Z0-9]{16}\b/u,
    /\bAIza[0-9A-Za-z_-]{30,}\b/u,
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/u,
  ].some((pattern) => pattern.test(value));
}

function deliverySecretDetectedProblem(): ProductionProblem {
  return new ProductionProblem(
    "delivery.secret_detected",
    "交付材料中发现疑似凭据。请移除后再导出。",
    { retryable: false },
  );
}

function asEpisodeDeliveryProblem(error: unknown): ProductionProblem {
  if (error instanceof DeliverySecretScanProblem) {
    return new ProductionProblem(
      error.code,
      error.code === "delivery.secret_detected"
        ? "交付材料中发现已配置的凭据。请移除后再导出。"
        : "无法安全检查交付材料。请重新载入后再试。",
      { cause: error, retryable: error.retryable },
    );
  }
  if (
    error instanceof ProductionProblem &&
    error.code.startsWith("delivery.")
  ) {
    return error;
  }
  if (
    error instanceof ProductionProblem &&
    ["render.media_invalid", "render.media_not_found"].includes(error.code)
  ) {
    return new ProductionProblem(
      "delivery.authority_invalid",
      "成片校验未通过。请重新渲染后再试。",
      { cause: error, retryable: true },
    );
  }
  if (error instanceof DeliveryBundleStoreProblem) {
    const retryable = [
      "delivery_bundle.aborted",
      "delivery_bundle.failed",
      "delivery_bundle.source_invalid",
    ].includes(error.code);
    return new ProductionProblem(
      error.code === "delivery_bundle.conflict"
        ? "delivery.bundle_conflict"
        : error.code === "delivery_bundle.resource_limit"
          ? "delivery.resource_limit"
          : "delivery.export_failed",
      error.code === "delivery_bundle.conflict"
        ? "已有同名素材包与当前内容不一致。请移走后重试。"
        : error.code === "delivery_bundle.resource_limit"
          ? "交付材料超过安全上限。请减少素材后重试。"
          : "素材包导出失败。请检查项目文件后重试。",
      { cause: error, retryable },
    );
  }
  if (error instanceof DeliveryContractProblem) {
    return new ProductionProblem(
      "delivery.manifest_invalid",
      "交付清单校验失败。请重新生成相关材料。",
      { cause: error, retryable: false },
    );
  }
  if (error instanceof BoundedRegularFileProblem) {
    return new ProductionProblem(
      "delivery.inputs_invalid",
      "交付材料缺失或已发生变化。请重新载入后再试。",
      { cause: error, retryable: true },
    );
  }
  return new ProductionProblem(
    "delivery.export_failed",
    "素材包导出失败。请检查项目文件后重试。",
    {
      cause: error,
      retryable:
        error instanceof ProductionProblem ? error.retryable !== false : true,
    },
  );
}

function assertSha256Value(value: string, code: string): void {
  if (!isRenderSha256(value)) {
    throw new ProductionProblem(code, "渲染配置无效。");
  }
}

function isRenderSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

async function ensureEpisodeRenderDirectories(
  packagePath: string,
  episodeId: string,
): Promise<void> {
  await assertRealDirectory(packagePath);
  await assertRealDirectory(join(packagePath, "episodes"));
  const episodeDirectory = join(packagePath, "episodes", episodeId);
  await assertRealDirectory(episodeDirectory);
  const renderDirectory = join(episodeDirectory, "renders");
  await createOrVerifyRealDirectory(renderDirectory);
  await createOrVerifyRealDirectory(join(renderDirectory, "intermediates"));
}

interface OpenedVerifiedProjectRenderFile {
  readonly handle: FileHandle;
  readonly absolutePath: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly identity: BgmAudioFileIdentity;
  readonly directoryIdentities: readonly SourceStorageDirectoryIdentity[];
}

async function openVerifiedProjectRenderRegularFile(
  packagePath: string,
  relativePath: string,
  expectedSha256: string,
  maximumBytes: number,
): Promise<OpenedVerifiedProjectRenderFile> {
  if (
    !isRenderSha256(expectedSha256) ||
    !Number.isSafeInteger(maximumBytes) ||
    maximumBytes < 1
  ) {
    throw new BoundedRegularFileProblem("not_regular");
  }
  const absolutePath = join(packagePath, relativePath);
  const directoryIdentities = await captureProjectStorageDirectoryIdentities(
    packagePath,
    absolutePath,
  );
  await assertStorageDirectoryIdentities(directoryIdentities);
  const handle = await openBgmAudioFileWithoutFollowing(absolutePath);
  try {
    const verified = await inspectOpenedBgmAudioFile(handle, maximumBytes, {
      purpose: "published_audio",
      boundary: {},
      requireSingleLink: true,
    });
    await assertStorageDirectoryIdentities(directoryIdentities);
    await assertBgmAudioPathIdentity(absolutePath, verified.identity, true);
    if (verified.byteLength < 1 || verified.sha256 !== expectedSha256) {
      throw new BoundedRegularFileProblem("changed");
    }
    return {
      handle,
      absolutePath,
      bytes: verified.byteLength,
      sha256: verified.sha256,
      identity: verified.identity,
      directoryIdentities,
    };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

async function inspectProjectRenderRegularFile(
  packagePath: string,
  relativePath: string,
  expectedSha256: string,
  maximumBytes: number,
  minimumBytes = 1,
  requireSingleLink = true,
): Promise<{
  bytes: number;
  sha256: string;
  identity: Readonly<{
    device: bigint;
    inode: bigint;
    hardLinkCount: bigint;
  }>;
}> {
  if (
    !isRenderSha256(expectedSha256) ||
    !Number.isSafeInteger(maximumBytes) ||
    maximumBytes < 1 ||
    !Number.isSafeInteger(minimumBytes) ||
    minimumBytes < 0
  ) {
    throw new BoundedRegularFileProblem("not_regular");
  }
  const absolutePath = join(packagePath, relativePath);
  const identities = await captureProjectStorageDirectoryIdentities(
    packagePath,
    absolutePath,
  );
  await assertStorageDirectoryIdentities(identities);
  const verified = await inspectBgmAudioFile(absolutePath, maximumBytes, {
    purpose: "published_audio",
    boundary: {},
    requireSingleLink,
  });
  await assertStorageDirectoryIdentities(identities);
  if (
    verified.byteLength < minimumBytes ||
    verified.sha256 !== expectedSha256
  ) {
    throw new BoundedRegularFileProblem("changed");
  }
  return {
    bytes: verified.byteLength,
    sha256: verified.sha256,
    identity: {
      device: verified.identity.device,
      inode: verified.identity.inode,
      hardLinkCount: verified.identity.hardLinkCount,
    },
  };
}

function renderAdapterIntermediateRelativePath(
  zeroBasedIndex: number,
  inputIdentity: string,
): string {
  return (
    `render-intermediates/shot-${String(zeroBasedIndex + 1).padStart(5, "0")}-` +
    `${inputIdentity.slice(0, 24)}.mp4`
  );
}

async function assertRenderStagingRootIdentity(
  path: string,
  device: bigint,
  inode: bigint,
): Promise<void> {
  try {
    const metadata = await lstat(path, { bigint: true });
    if (
      !metadata.isSymbolicLink() &&
      metadata.isDirectory() &&
      metadata.dev === device &&
      metadata.ino === inode
    ) {
      return;
    }
  } catch {
    // Mapped to one stable Product problem below.
  }
  throw new ProductionProblem(
    "render.stage_invalid",
    "渲染临时空间已发生变化。请重试。",
    { retryable: true },
  );
}

async function publishContentAddressedRenderFile(input: {
  packagePath: string;
  sourcePath: string;
  shotId: string;
  destinationRelativePath: string;
  expectedSha256: string;
  expectedBytes: number;
  maximumBytes: number;
  boundary: Readonly<ProjectStoreFileSystemBoundary>;
}): Promise<void> {
  const destinationPath = join(
    input.packagePath,
    input.destinationRelativePath,
  );
  const directory = dirname(destinationPath);
  const identities = await captureProjectStorageDirectoryIdentities(
    input.packagePath,
    destinationPath,
  );
  await assertStorageDirectoryIdentities(identities);
  const existing = await lstatBigIntIfPresent(destinationPath);
  if (existing !== null) {
    if (existing.nlink === 2n) {
      await recoverInterruptedRenderIntermediatePublish({
        ...input,
        destinationPath,
        identities,
      });
      return;
    }
    const verified = await inspectProjectRenderRegularFile(
      input.packagePath,
      input.destinationRelativePath,
      input.expectedSha256,
      input.maximumBytes,
    );
    if (verified.bytes !== input.expectedBytes) {
      throw new BoundedRegularFileProblem("changed");
    }
    return;
  }
  const stagePath = join(
    directory,
    `${renderIntermediatePublishStagePrefix(input.destinationRelativePath)}` +
      randomUUID(),
  );
  let stageIdentity: { device: bigint; inode: bigint } | null = null;
  let linked = false;
  try {
    await copyBoundedRegularFile({
      sourcePath: input.sourcePath,
      destinationPath: stagePath,
      expectedSha256: input.expectedSha256,
      expectedBytes: input.expectedBytes,
      maximumBytes: input.maximumBytes,
    });
    const staged = await lstat(stagePath, { bigint: true });
    if (
      staged.isSymbolicLink() ||
      !staged.isFile() ||
      staged.nlink !== 1n ||
      staged.size !== BigInt(input.expectedBytes)
    ) {
      throw new BoundedRegularFileProblem("not_regular");
    }
    stageIdentity = { device: staged.dev, inode: staged.ino };
    await assertStorageDirectoryIdentities(identities);
    await link(stagePath, destinationPath);
    linked = true;
    // Make the no-overwrite publication durable before dropping its stage
    // alias. A process interruption here leaves one recognizable nlink=2
    // pair that an exact retry can converge safely.
    await syncDirectory(directory);
    await input.boundary.afterRenderIntermediatePublishLink?.({
      shotId: input.shotId,
      relativePath: input.destinationRelativePath,
    });
    await assertStorageDirectoryIdentities(identities);
    if (
      !(await unlinkReservedRenderIntermediatePublishStage(
        stagePath,
        destinationPath,
        stageIdentity,
        2n,
      ))
    ) {
      throw new BoundedRegularFileProblem("changed");
    }
    await syncDirectory(directory);
    const verified = await inspectProjectRenderRegularFile(
      input.packagePath,
      input.destinationRelativePath,
      input.expectedSha256,
      input.maximumBytes,
    );
    if (verified.bytes !== input.expectedBytes) {
      throw new BoundedRegularFileProblem("changed");
    }
    await assertStorageDirectoryIdentities(identities);
  } catch (error) {
    if (!linked && stageIdentity !== null) {
      try {
        if (
          !(await unlinkReservedRenderIntermediatePublishStage(
            stagePath,
            null,
            stageIdentity,
            1n,
          ))
        ) {
          throw new Error("The unpublished render intermediate stage changed.");
        }
        await syncDirectory(directory);
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError]);
      }
    }
    throw error;
  }
}

const renderIntermediatePublishStageUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const maximumRenderIntermediatePublishStageMatches = 64;

function renderIntermediatePublishStagePrefix(
  destinationRelativePath: string,
): string {
  return (
    `.render-intermediate-publish-` +
    `${sha256(destinationRelativePath).slice(0, 32)}-`
  );
}

async function recoverInterruptedRenderIntermediatePublish(input: {
  packagePath: string;
  destinationRelativePath: string;
  expectedSha256: string;
  expectedBytes: number;
  maximumBytes: number;
  destinationPath: string;
  identities: readonly SourceStorageDirectoryIdentity[];
}): Promise<void> {
  const destination = await inspectProjectRenderRegularFile(
    input.packagePath,
    input.destinationRelativePath,
    input.expectedSha256,
    input.maximumBytes,
    1,
    false,
  );
  if (
    destination.bytes !== input.expectedBytes ||
    destination.identity.hardLinkCount !== 2n
  ) {
    throw new BoundedRegularFileProblem("changed");
  }
  const directory = dirname(input.destinationPath);
  const stagePrefix = renderIntermediatePublishStagePrefix(
    input.destinationRelativePath,
  );
  const matchingAliases: string[] = [];
  let reservedStageMatches = 0;
  const entries = await opendir(directory);
  for await (const entry of entries) {
    if (!entry.name.startsWith(stagePrefix)) continue;
    const suffix = entry.name.slice(stagePrefix.length);
    if (!renderIntermediatePublishStageUuid.test(suffix)) continue;
    reservedStageMatches += 1;
    if (reservedStageMatches > maximumRenderIntermediatePublishStageMatches) {
      throw new BoundedRegularFileProblem("not_regular");
    }
    const stagePath = join(directory, entry.name);
    const staged = await lstatBigIntIfPresent(stagePath);
    if (
      staged !== null &&
      !staged.isSymbolicLink() &&
      staged.isFile() &&
      staged.nlink === 2n &&
      staged.dev === destination.identity.device &&
      staged.ino === destination.identity.inode
    ) {
      matchingAliases.push(stagePath);
    }
  }
  if (matchingAliases.length !== 1) {
    throw new BoundedRegularFileProblem("changed");
  }
  await assertStorageDirectoryIdentities(input.identities);
  // The destination entry is already durable. Node does not expose
  // unlinkat(2), so removal is confined to the strictly named, inactive
  // stage alias after both paths have been matched by inode.
  if (
    !(await unlinkReservedRenderIntermediatePublishStage(
      matchingAliases[0]!,
      input.destinationPath,
      {
        device: destination.identity.device,
        inode: destination.identity.inode,
      },
      2n,
    ))
  ) {
    throw new BoundedRegularFileProblem("changed");
  }
  await syncDirectory(directory);
  await assertStorageDirectoryIdentities(input.identities);
  const recovered = await inspectProjectRenderRegularFile(
    input.packagePath,
    input.destinationRelativePath,
    input.expectedSha256,
    input.maximumBytes,
  );
  if (
    recovered.bytes !== input.expectedBytes ||
    recovered.identity.device !== destination.identity.device ||
    recovered.identity.inode !== destination.identity.inode
  ) {
    throw new BoundedRegularFileProblem("changed");
  }
}

async function unlinkReservedRenderIntermediatePublishStage(
  stagePath: string,
  destinationPath: string | null,
  expected: Readonly<{ device: bigint; inode: bigint }>,
  expectedLinkCount: bigint,
): Promise<boolean> {
  const stageName = basename(stagePath);
  if (!stageName.startsWith(".render-intermediate-publish-")) return false;
  const stage = await lstatBigIntIfPresent(stagePath);
  if (
    stage === null ||
    stage.isSymbolicLink() ||
    !stage.isFile() ||
    stage.nlink !== expectedLinkCount ||
    stage.dev !== expected.device ||
    stage.ino !== expected.inode
  ) {
    return false;
  }
  if (destinationPath !== null) {
    const destination = await lstatBigIntIfPresent(destinationPath);
    if (
      destination === null ||
      destination.isSymbolicLink() ||
      !destination.isFile() ||
      destination.nlink !== expectedLinkCount ||
      destination.dev !== expected.device ||
      destination.ino !== expected.inode
    ) {
      return false;
    }
  }
  await unlink(stagePath);
  const [removed, destination] = await Promise.all([
    lstatBigIntIfPresent(stagePath),
    destinationPath === null
      ? Promise.resolve(null)
      : lstatBigIntIfPresent(destinationPath),
  ]);
  return (
    removed === null &&
    (destinationPath === null ||
      (destination !== null &&
        !destination.isSymbolicLink() &&
        destination.isFile() &&
        destination.nlink === expectedLinkCount - 1n &&
        destination.dev === expected.device &&
        destination.ino === expected.inode))
  );
}

async function atomicPublishRenderOutput(input: {
  packagePath: string;
  sourcePath: string;
  destinationRelativePath: string;
  expectedSha256: string;
  expectedBytes: number;
  maximumBytes: number;
  onPublished: () => Promise<void>;
}): Promise<void> {
  const destinationPath = join(
    input.packagePath,
    input.destinationRelativePath,
  );
  const directory = dirname(destinationPath);
  const identities = await captureProjectStorageDirectoryIdentities(
    input.packagePath,
    destinationPath,
  );
  const temporaryPath = join(
    directory,
    `.${basename(destinationPath)}.publish-${randomUUID()}`,
  );
  const rollbackPath = join(
    directory,
    `.${basename(destinationPath)}.rollback-${randomUUID()}`,
  );
  let rollbackLinked = false;
  let publishedIdentity: { device: bigint; inode: bigint } | null = null;
  let outputPublished = false;
  try {
    await copyBoundedRegularFile({
      sourcePath: input.sourcePath,
      destinationPath: temporaryPath,
      expectedSha256: input.expectedSha256,
      expectedBytes: input.expectedBytes,
      maximumBytes: input.maximumBytes,
    });
    await assertStorageDirectoryIdentities(identities);
    const current = await lstatBigIntIfPresent(destinationPath);
    if (
      current !== null &&
      (current.isSymbolicLink() || !current.isFile() || current.nlink !== 1n)
    ) {
      throw new BoundedRegularFileProblem("not_regular");
    }
    if (current !== null) {
      await link(destinationPath, rollbackPath);
      rollbackLinked = true;
    }
    const temporary = await lstat(temporaryPath, { bigint: true });
    if (
      temporary.isSymbolicLink() ||
      !temporary.isFile() ||
      temporary.nlink !== 1n
    ) {
      throw new BoundedRegularFileProblem("not_regular");
    }
    publishedIdentity = {
      device: temporary.dev,
      inode: temporary.ino,
    };
    await rename(temporaryPath, destinationPath);
    outputPublished = true;
    try {
      await syncDirectory(directory);
      await input.onPublished();
    } catch (error) {
      try {
        if (rollbackLinked) {
          await rename(rollbackPath, destinationPath);
          rollbackLinked = false;
        } else {
          const published = await lstatBigIntIfPresent(destinationPath);
          if (
            published === null ||
            published.isSymbolicLink() ||
            !published.isFile() ||
            publishedIdentity === null ||
            published.dev !== publishedIdentity.device ||
            published.ino !== publishedIdentity.inode
          ) {
            throw new Error(
              "The failed render output changed before rollback.",
            );
          }
          await unlink(destinationPath);
        }
        outputPublished = false;
        await syncDirectory(directory);
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError]);
      }
      throw error;
    }
    if (rollbackLinked) {
      await unlinkIfPresent(rollbackPath).catch(() => undefined);
      rollbackLinked = false;
      await syncDirectory(directory);
    }
  } catch (error) {
    if (!outputPublished) {
      await unlinkIfPresent(temporaryPath);
    }
    if (rollbackLinked && !outputPublished) {
      await unlinkIfPresent(rollbackPath);
    }
    throw error;
  }
}

function assertEpisodeRenderOutput(
  staged: Readonly<StagedEpisodeVideoRender>,
  output: Readonly<RenderOutput>,
): void {
  const timeline = staged.finalTimeline.document;
  const expectedRelativePath =
    staged.target === "preview" ? "preview.mp4" : "final.mp4";
  if (
    output.kind !== staged.target ||
    output.relativePath !== expectedRelativePath ||
    output.mediaType !== "video/mp4" ||
    !Number.isSafeInteger(output.bytes) ||
    output.bytes < 1 ||
    output.bytes > RENDER_CONTRACT_LIMITS.outputBytes ||
    !isRenderSha256(output.sha256) ||
    output.width !== timeline.width ||
    output.height !== timeline.height ||
    output.fps !== 30 ||
    output.durationFrames !== timeline.durationFrames ||
    output.videoCodec !== "h264" ||
    output.audioCodec !== "aac" ||
    output.subtitleCodec !== "mov_text" ||
    output.hasAudio !== true ||
    output.hasSubtitles !== true ||
    output.intermediates.length !== timeline.shots.length ||
    new Set(output.intermediates.map(({ shotId }) => shotId)).size !==
      timeline.shots.length
  ) {
    throw new ProductionProblem(
      "render.output_invalid",
      "渲染输出无法验证。请重试。",
      { retryable: true },
    );
  }
}

function renderOutputMetadata(output: Readonly<RenderOutput>) {
  return {
    kind: output.kind,
    sha256: output.sha256,
    bytes: output.bytes,
    frameCount: output.durationFrames,
    fps: output.fps,
    width: output.width as 1_440 | 2_560,
    height: output.height as 1_440 | 2_560,
    videoCodec: output.videoCodec,
    audio: {
      present: true as const,
      codec: output.audioCodec,
      sampleRateHz: 48_000 as const,
      channels: 2 as const,
    },
    subtitles: {
      present: true as const,
      codec: output.subtitleCodec,
    },
  };
}

function renderManifestOutputMetadata(
  output: RenderManifestDocument["outputs"][number],
): RenderOutputMetadata {
  return {
    kind: output.kind,
    sha256: output.sha256,
    bytes: output.bytes,
    frameCount: output.frameCount,
    fps: output.fps,
    width: output.width,
    height: output.height,
    videoCodec: output.videoCodec,
    audio: { ...output.audio },
    subtitles: { ...output.subtitles },
  };
}

async function inspectStoredEpisodeRenderOutputs(
  packagePath: string,
  episodeId: string,
  node: DagStateNode | undefined,
  manifest: RenderManifestDocument | null,
): Promise<{
  preview: StoredEpisodeRenderOutput | null;
  final: StoredEpisodeRenderOutput | null;
}> {
  const inspected: {
    preview: StoredEpisodeRenderOutput | null;
    final: StoredEpisodeRenderOutput | null;
  } = { preview: null, final: null };
  if (node === undefined || manifest === null) return inspected;
  for (const output of manifest.outputs) {
    const outputName = output.kind === "preview" ? "preview_mp4" : "final_mp4";
    if (
      !node.outputs.some(
        ({ name, sha256: outputSha256 }) =>
          name === outputName && outputSha256 === output.sha256,
      )
    ) {
      continue;
    }
    try {
      const expectedPath = `episodes/${episodeId}/renders/${output.kind}.mp4`;
      if (output.relativePath !== expectedPath) continue;
      const verified = await inspectProjectRenderRegularFile(
        packagePath,
        output.relativePath,
        output.sha256,
        RENDER_CONTRACT_LIMITS.outputBytes,
      );
      if (verified.bytes !== output.bytes) continue;
      inspected[output.kind] = {
        kind: output.kind,
        relativePath: output.relativePath,
        sha256: output.sha256,
        bytes: output.bytes,
        frameCount: output.frameCount,
        width: output.width,
        height: output.height,
        fps: output.fps,
      };
    } catch {
      // Invalid derived media stays unavailable; authority is never guessed.
    }
  }
  return inspected;
}

async function prepareCandidateGenerationInputAuthority(input: {
  packagePath: string;
  promptManifest: Readonly<PromptManifestDocument>;
  characterCatalog: Readonly<CharacterDesignCatalogDocument>;
  imageGenerationConfigurationSha256: string;
  candidateManifest: Readonly<CandidateManifestDocument> | null;
  selectionManifest: Readonly<SelectionManifestDocument> | null;
  lockedGenerationInputsByShotId?: ReadonlyMap<
    string,
    CandidateGenerationInputHashes
  >;
}): Promise<{
  referenceArtifactsById: Record<string, CandidateReferenceArtifact>;
  continuityReferenceArtifactsByShotId: Record<
    string,
    CandidateReferenceArtifact
  >;
  shotGenerationInputs: PreparedEpisodeCandidateGeneration["shotGenerationInputs"];
}> {
  const localReferenceById = new Map<string, LocalReference>();
  for (const design of input.characterCatalog.characterDesigns) {
    for (const reference of design.localReferences) {
      if (localReferenceById.has(reference.id)) {
        throw candidateManifestInvalidProblem();
      }
      localReferenceById.set(reference.id, reference);
    }
  }
  const usedReferenceIds = new Set(
    input.promptManifest.prompts.flatMap(
      ({ localReferenceIds }) => localReferenceIds,
    ),
  );
  const referenceArtifactsById: Record<string, CandidateReferenceArtifact> = {};
  for (const referenceId of usedReferenceIds) {
    const reference = localReferenceById.get(referenceId);
    if (reference === undefined) throw candidateManifestInvalidProblem();
    referenceArtifactsById[referenceId] =
      await inspectProjectCandidateReferenceArtifact(
        input.packagePath,
        reference,
      );
  }

  const storedShotById = new Map(
    (input.candidateManifest?.shots ?? []).map((shot) => [shot.shotId, shot]),
  );
  const selectionByShotId = new Map(
    (input.selectionManifest?.selections ?? []).map((selection) => [
      selection.shotId,
      selection,
    ]),
  );
  const continuityReferenceArtifactsByShotId: Record<
    string,
    CandidateReferenceArtifact
  > = {};
  const generationInputSha256ByShotId = new Map<string, string>();
  const shotGenerationInputs: PreparedEpisodeCandidateGeneration["shotGenerationInputs"] =
    [];
  for (const prompt of input.promptManifest.prompts) {
    const continuityShotId = prompt.continuityReferenceShotId;
    const storedContinuityShot =
      continuityShotId === undefined
        ? undefined
        : storedShotById.get(continuityShotId);
    const continuitySourceIsCurrent =
      continuityShotId !== undefined &&
      storedContinuityShot !== undefined &&
      storedContinuityShot.generationInputSha256 ===
        generationInputSha256ByShotId.get(continuityShotId);
    const continuitySelection =
      continuityShotId === undefined
        ? undefined
        : selectionByShotId.get(continuityShotId);
    const selectedCandidate = continuitySourceIsCurrent
      ? continuitySelection === undefined
        ? [...storedContinuityShot.candidates].sort(
            (left, right) => left.ordinal - right.ordinal,
          )[0]
        : storedContinuityShot.candidates.find(
            (candidate) =>
              candidate.id === continuitySelection.candidateId &&
              candidate.ordinal === continuitySelection.candidateOrdinal &&
              candidate.artifact.sha256 ===
                continuitySelection.candidateArtifactSha256,
          )
      : undefined;
    if (
      continuitySourceIsCurrent &&
      continuitySelection !== undefined &&
      selectedCandidate === undefined
    ) {
      throw candidateManifestInvalidProblem();
    }
    if (selectedCandidate !== undefined) {
      continuityReferenceArtifactsByShotId[prompt.shotId] = {
        id: selectedCandidate.artifact.artifactId,
        artifactId: selectedCandidate.artifact.artifactId,
        relativePath: selectedCandidate.artifact.relativePath,
        sha256: selectedCandidate.artifact.sha256,
        mediaType: selectedCandidate.artifact.mediaType,
        bytes: selectedCandidate.artifact.bytes,
      };
    }
    const lockedInputHashes = input.lockedGenerationInputsByShotId?.get(
      prompt.shotId,
    );
    if (lockedInputHashes !== undefined) {
      const inputHashes = structuredClone(lockedInputHashes);
      shotGenerationInputs.push({ shotId: prompt.shotId, inputHashes });
      generationInputSha256ByShotId.set(
        prompt.shotId,
        inputHashes.generation_input_sha256,
      );
      continue;
    }
    const continuityReferenceArtifact =
      continuityReferenceArtifactsByShotId[prompt.shotId] ??
      pendingContinuityReference(prompt);
    const inputHashes = await candidateGenerationInputHashes({
      promptItem: prompt,
      referenceArtifacts: prompt.localReferenceIds.map(
        (referenceId) => referenceArtifactsById[referenceId]!,
      ),
      ...(continuityReferenceArtifact === undefined
        ? {}
        : { continuityReferenceArtifact }),
      imageGenerationConfigurationSha256:
        input.imageGenerationConfigurationSha256,
      adapterVersion: "jimeng-browser/v1",
      requestedCandidates: 4,
    });
    shotGenerationInputs.push({ shotId: prompt.shotId, inputHashes });
    generationInputSha256ByShotId.set(
      prompt.shotId,
      inputHashes.generation_input_sha256,
    );
  }
  return {
    referenceArtifactsById,
    continuityReferenceArtifactsByShotId,
    shotGenerationInputs,
  };
}

function lockedCandidateGenerationInputs(
  dag: Readonly<DagStateDocument>,
  episodeId: string,
  candidateManifest: Readonly<CandidateManifestDocument> | null,
  retiredCheckpoints: readonly DagRetiredImageGenerationCheckpoint[],
): ReadonlyMap<string, CandidateGenerationInputHashes> {
  const locked = new Map<string, CandidateGenerationInputHashes>();
  const candidateShotById = new Map(
    (candidateManifest?.shots ?? []).map((shot) => [shot.shotId, shot]),
  );
  for (const node of dag.nodes) {
    const checkpoint = node.checkpoint as
      DagImageGenerationCheckpoint | undefined;
    if (
      node.type !== "images.generate" ||
      node.scope.episodeId !== episodeId ||
      node.scope.shotId === undefined ||
      node.inputHashes === undefined
    ) {
      continue;
    }
    const candidateShot = candidateShotById.get(node.scope.shotId);
    const completedInputIsDurable =
      node.status === "succeeded" &&
      candidateShot !== undefined &&
      candidateShot.candidates.length > 0 &&
      node.inputHashes.generation_input_sha256 ===
        candidateShot.generationInputSha256;
    if (checkpoint?.browser === undefined && !completedInputIsDurable) {
      continue;
    }
    locked.set(
      node.scope.shotId,
      structuredClone(node.inputHashes) as CandidateGenerationInputHashes,
    );
  }
  const retiredByShotId = new Map<string, CandidateGenerationInputHashes>();
  for (const retired of retiredCheckpoints) {
    if (retired.episodeId !== episodeId || locked.has(retired.shotId)) {
      continue;
    }
    const candidateShot = candidateShotById.get(retired.shotId);
    if (
      candidateShot === undefined ||
      candidateShot.candidates.length === 0 ||
      retired.inputHashes.generation_input_sha256 !==
        candidateShot.generationInputSha256
    ) {
      continue;
    }
    const previous = retiredByShotId.get(retired.shotId);
    if (
      previous !== undefined &&
      !sameCandidateGenerationInputHashes(previous, retired.inputHashes)
    ) {
      throw candidateManifestInvalidProblem();
    }
    retiredByShotId.set(
      retired.shotId,
      structuredClone(retired.inputHashes) as CandidateGenerationInputHashes,
    );
  }
  for (const [shotId, inputHashes] of retiredByShotId) {
    locked.set(shotId, inputHashes);
  }
  return locked;
}

function sameCandidateGenerationInputHashes(
  left: Readonly<CandidateGenerationInputHashes>,
  right: Readonly<DagImageGenerationInputHashes>,
): boolean {
  return (
    left.generation_input_sha256 === right.generation_input_sha256 &&
    left.prompt_item_sha256 === right.prompt_item_sha256 &&
    left.reference_assets_sha256 === right.reference_assets_sha256 &&
    left.image_generation_configuration_sha256 ===
      right.image_generation_configuration_sha256 &&
    left.browser_adapter_sha256 === right.browser_adapter_sha256 &&
    left.candidate_contract_sha256 === right.candidate_contract_sha256
  );
}

function pendingContinuityReference(
  prompt: Readonly<PromptManifestItem>,
): LocalReference | undefined {
  const previousShotId = prompt.continuityReferenceShotId;
  if (previousShotId === undefined) return undefined;
  return {
    id: `continuity_pending_${previousShotId}`,
    relativePath: `pending/${previousShotId}`,
    sha256: "0".repeat(64),
    mediaType: "image/png",
  };
}

function validatePreparedCandidateManifestInputs(
  stored: StoredCandidateManifestArtifact | null,
  shotGenerationInputs: PreparedEpisodeCandidateGeneration["shotGenerationInputs"],
): StoredCandidateManifestArtifact | null {
  if (stored === null) return null;
  const expectedByShotId = new Map(
    shotGenerationInputs.map(({ shotId, inputHashes }) => [
      shotId,
      inputHashes.generation_input_sha256,
    ]),
  );
  if (
    stored.document.shots.length !== expectedByShotId.size ||
    stored.document.shots.some(
      (shot) =>
        !expectedByShotId.has(shot.shotId) ||
        (shot.candidates.length > 0 &&
          shot.generationInputSha256 !== expectedByShotId.get(shot.shotId)),
    )
  ) {
    throw candidateManifestInvalidProblem();
  }
  return {
    ...stored,
    document: {
      ...stored.document,
      shots: stored.document.shots.map((shot) => ({
        ...shot,
        generationInputSha256:
          shot.candidates.length === 0
            ? expectedByShotId.get(shot.shotId)!
            : shot.generationInputSha256,
      })),
    },
  };
}

export async function inspectProjectCandidateReferenceArtifact(
  packagePath: string,
  reference: Readonly<LocalReference>,
): Promise<CandidateReferenceArtifact> {
  const match =
    /^characters\/references\/(character_design_[A-Za-z0-9][A-Za-z0-9._-]{0,103})\/([a-f0-9]{64})\.(png|jpg|jpeg|webp)$/u.exec(
      reference.relativePath,
    );
  const expectedExtension =
    reference.mediaType === "image/png"
      ? "png"
      : reference.mediaType === "image/webp"
        ? "webp"
        : null;
  if (
    !/^local_reference_[A-Za-z0-9][A-Za-z0-9._-]{0,102}$/u.test(reference.id) ||
    match === null ||
    match[2] !== reference.sha256 ||
    (expectedExtension === null
      ? match[3] !== "jpg" && match[3] !== "jpeg"
      : match[3] !== expectedExtension)
  ) {
    throw candidateManifestInvalidProblem();
  }
  await assertRealDirectory(packagePath);
  await assertRealDirectory(join(packagePath, "characters"));
  await assertRealDirectory(join(packagePath, "characters/references"));
  await assertRealDirectory(
    join(packagePath, "characters/references", match[1]!),
  );
  let inspected;
  try {
    inspected = await readLocalReferenceCandidate(
      join(packagePath, reference.relativePath),
    );
  } catch (error) {
    throw candidateManifestInvalidProblem(error);
  }
  if (
    inspected.sha256 !== reference.sha256 ||
    inspected.mediaType !== reference.mediaType
  ) {
    throw candidateManifestInvalidProblem();
  }
  return {
    ...reference,
    artifactId: `artifact_${reference.id}`,
    bytes: inspected.bytes.byteLength,
  };
}

export async function persistStagedCandidateImageArtifact(
  input: Readonly<PersistStagedCandidateImageArtifactInput>,
): Promise<CandidateImage> {
  assertCandidateArtifactIdentity(input.episodeId, input.shotId, input.ordinal);
  const downloadedAt = new Date(input.downloadedAt);
  if (
    !Number.isFinite(downloadedAt.getTime()) ||
    downloadedAt.toISOString() !== input.downloadedAt
  ) {
    throw candidateImageInvalidProblem();
  }

  let bytes: Buffer;
  try {
    bytes = await readBoundedRegularFileBytes(
      input.staged.stagingPath,
      CANDIDATE_IMAGE_CONTRACT_LIMITS.artifactBytes,
      { requireSingleLink: true },
    );
  } catch (error) {
    throw candidateImageInvalidProblem(error);
  }
  const actualSha256 = sha256(bytes);
  const inspected = inspectCandidateImage(bytes);
  if (
    !Number.isSafeInteger(input.staged.byteLength) ||
    input.staged.byteLength !== bytes.byteLength ||
    input.staged.sha256 !== actualSha256 ||
    inspected === null ||
    inspected.mediaType !== input.staged.mediaType ||
    inspected.width !== input.staged.width ||
    inspected.height !== input.staged.height
  ) {
    throw candidateImageInvalidProblem();
  }

  const episodeDirectory = join(input.packagePath, "episodes", input.episodeId);
  await assertRealDirectory(input.packagePath);
  await assertRealDirectory(join(input.packagePath, "episodes"));
  await assertRealDirectory(episodeDirectory);
  const imagesDirectory = join(episodeDirectory, "images");
  await createOrVerifyRealDirectory(imagesDirectory);
  await createOrVerifyRealDirectory(join(imagesDirectory, input.shotId));

  const paddedOrdinal = String(input.ordinal).padStart(2, "0");
  const extension = candidateImageExtension(input.staged.mediaType);
  const relativePath =
    `episodes/${input.episodeId}/images/${input.shotId}/` +
    `candidate_${paddedOrdinal}.${actualSha256}.${extension}`;
  try {
    await createOrVerifyProjectStorageFile(
      input.packagePath,
      relativePath,
      bytes,
      CANDIDATE_IMAGE_CONTRACT_LIMITS.artifactBytes,
      "candidate_image",
      input.fileSystemBoundary ?? {},
    );
  } catch (error) {
    throw new ProductionProblem(
      "candidate_image.save_failed",
      "The Candidate Image could not be saved safely.",
      { cause: error },
    );
  }

  return {
    id: `candidate_${input.shotId.slice("shot_".length)}_${paddedOrdinal}`,
    ordinal: input.ordinal,
    artifact: {
      artifactId: `artifact_${input.shotId}_candidate_${paddedOrdinal}`,
      relativePath,
      sha256: actualSha256,
      mediaType: input.staged.mediaType,
      bytes: bytes.byteLength,
      width: inspected.width,
      height: inspected.height,
      downloadedAt: input.downloadedAt,
    },
  };
}

function assertCandidateArtifactIdentity(
  episodeId: string,
  shotId: string,
  ordinal: number,
): void {
  if (
    !/^episode_[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(episodeId) ||
    episodeId.length > 160 ||
    !/^shot_[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(shotId) ||
    shotId.length > 160 ||
    ![1, 2, 3, 4].includes(ordinal)
  ) {
    throw candidateImageInvalidProblem();
  }
}

function candidateImageInvalidProblem(cause?: unknown): ProductionProblem {
  return new ProductionProblem(
    "candidate_image.invalid",
    "The downloaded Candidate Image is invalid or changed before it could be saved.",
    { cause },
  );
}

function candidateManifestInvalidProblem(cause?: unknown): ProductionProblem {
  return new ProductionProblem(
    "candidate_manifest.invalid",
    "The Candidate Manifest or one of its images is invalid.",
    { cause },
  );
}

function selectionManifestInvalidProblem(cause?: unknown): ProductionProblem {
  return new ProductionProblem(
    "selection_manifest.invalid",
    "The Selection Manifest is invalid or no longer matches the Candidate Manifest.",
    { cause },
  );
}

function isCandidateRebaseSourceInvalid(error: unknown): boolean {
  return (
    error instanceof ProductionProblem &&
    error.code === "candidate_manifest.invalid"
  );
}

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

export async function readProjectStorageContentAddressedUtf8(
  packagePath: string,
  relativePath: string,
  maximumBytes: number,
  expectedSha256: string,
  purpose: ProjectStorageArtifactPurpose,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<string | null> {
  const path = join(packagePath, relativePath);
  const identities = await captureProjectStorageDirectoryIdentities(
    packagePath,
    path,
  );
  await assertStorageDirectoryIdentities(identities);
  await boundary.beforeProjectStoragePathOperation?.({
    operation: "read",
    purpose,
    relativePath,
  });
  await assertStorageDirectoryIdentities(identities);
  let serialized: string | null;
  try {
    serialized = await readContentAddressedUtf8(
      path,
      maximumBytes,
      expectedSha256,
    );
  } catch (error) {
    await assertStorageDirectoryIdentities(identities);
    throw error;
  }
  await assertStorageDirectoryIdentities(identities);
  return serialized;
}

interface SourceStorageDirectoryIdentity extends ProjectRootIdentity {
  path: string;
}

function projectStorageRelativePath(
  packagePath: string,
  absolutePath: string,
): string {
  const relativePath = relative(packagePath, absolutePath).replaceAll(
    "\\",
    "/",
  );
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

async function inspectSourceStorageBgmAudioWithAuthority(
  packagePath: string,
  relativePath: string,
  maximumBytes: number,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<StableEpisodeBgmStorageAccess<VerifiedBgmAudioFile>> {
  const accessed = await accessStableSourceStorageDirectories(
    packagePath,
    { access: "read", relativePath },
    boundary,
    () =>
      inspectBgmAudioFile(join(packagePath, relativePath), maximumBytes, {
        purpose: "narration_master",
        boundary,
        requireSingleLink: true,
      }),
  );
  return {
    result: accessed.result,
    storageAuthority: episodeBgmArtifactStorageAuthorityFromChain(
      accessed.directoryIdentities.map(({ path, dev, ino }) => ({
        path,
        device: dev,
        inode: ino,
      })),
    ),
  };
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

async function readSourceStorageContentAddressedBytes(
  packagePath: string,
  relativePath: string,
  maximumBytes: number,
  expectedSha256: string,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<Buffer | null> {
  return withStableSourceStorageDirectories(
    packagePath,
    { access: "read", relativePath },
    boundary,
    async () => {
      const bytes = await readBoundedRegularFileBytes(
        join(packagePath, relativePath),
        maximumBytes,
        { requireSingleLink: true },
      );
      return sha256(bytes) === expectedSha256 ? bytes : null;
    },
  );
}

async function createOrVerifySourceStorageFile(
  packagePath: string,
  relativePath: string,
  contents: string | Buffer,
  maximumBytes: number,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<CreatedFileIdentity> {
  const access = await accessStableSourceStorageDirectories(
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
  return {
    ...access.result,
    sourceStorageDirectoryIdentities: access.directoryIdentities,
  };
}

async function createOrVerifyProjectStorageFile(
  packagePath: string,
  relativePath: string,
  contents: string | Buffer,
  maximumBytes: number,
  purpose: ProjectStorageArtifactPurpose,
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
  sourceStorageDirectoryIdentities?: readonly SourceStorageDirectoryIdentity[];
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
  const originalDirectories = expected.sourceStorageDirectoryIdentities;
  if (originalDirectories !== undefined) {
    await assertStorageDirectoryIdentities(originalDirectories);
  }
  await withStableSourceStorageDirectories(
    packagePath,
    { access: "write", relativePath },
    boundary,
    async () => {
      if (originalDirectories !== undefined) {
        await assertStorageDirectoryIdentities(originalDirectories);
      }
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
      if (originalDirectories !== undefined) {
        await assertStorageDirectoryIdentities(originalDirectories);
      }
      await unlink(path);
      await syncDirectory(dirname(path));
    },
  );
}

interface StableSourceStorageAccess<T> {
  result: T;
  directoryIdentities: readonly SourceStorageDirectoryIdentity[];
}

async function accessStableSourceStorageDirectories<T>(
  packagePath: string,
  access: Readonly<SourceStorageAccess>,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  operation: () => Promise<T>,
): Promise<StableSourceStorageAccess<T>> {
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
  return { result, directoryIdentities: identities };
}

async function withStableSourceStorageDirectories<T>(
  packagePath: string,
  access: Readonly<SourceStorageAccess>,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  operation: () => Promise<T>,
): Promise<T> {
  return (
    await accessStableSourceStorageDirectories(
      packagePath,
      access,
      boundary,
      operation,
    )
  ).result;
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
  if (
    /^sources\/source_[A-Za-z0-9_-]{1,128}\.[a-f0-9]{64}\.txt$/u.test(
      relativePath,
    )
  ) {
    return [packagePath, sourcesPath];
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

function sha256Canonical(value: unknown): string {
  return sha256(JSON.stringify(sortCanonicalValue(value)));
}

function sortCanonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortCanonicalValue);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => compareAscii(left, right))
        .map(([key, child]) => [key, sortCanonicalValue(child)]),
    );
  }
  return value;
}

function episodeImageGenerationConfigurationSha256(
  imageGeneration: ProjectManifest["imageGeneration"] & {
    stylePrefix: string;
  },
): string {
  return sha256Canonical({
    model: imageGeneration.model,
    quality: imageGeneration.quality,
    stylePrefix: imageGeneration.stylePrefix,
    allowedSourceRatios: imageGeneration.allowedSourceRatios,
  });
}

function referenceSourceCharacterDesignsSha256(
  manifest: ProjectManifest,
  sourceId: string,
): string {
  const source = findSourceReference(manifest, sourceId);
  if (source.characterDesignsSha256 === undefined) {
    throw new ProductionProblem(
      "storyboard.inputs_required",
      "Complete Character Designs before generating Storyboard Shots.",
    );
  }
  return source.characterDesignsSha256;
}

function storyboardValidationExpectations(
  prepared: PreparedEpisodeStoryboardGeneration,
  agentRunId: string,
) {
  return {
    projectId: prepared.projectId,
    sourceId: prepared.source.id,
    episodeId: prepared.episode.id,
    timelineSha256: prepared.timelineSha256,
    beatMapSha256: prepared.beatMapSha256,
    characterDesignsSha256: prepared.characterDesignsSha256,
    agentRunId,
    durationFrames: prepared.timeline.durationFrames,
    primaryAspectRatio: prepared.primaryAspectRatio,
    allowedSourceRatios: prepared.allowedSourceRatios,
    narrationSegmentIds: prepared.timeline.narrationSegments.map(
      ({ id }) => id,
    ),
    characterStateIds: prepared.characterCatalog.protagonists.flatMap(
      ({ states }) => states.map(({ id }) => id),
    ),
    textIdentityIds: prepared.characterCatalog.textIdentities.map(
      ({ id }) => id,
    ),
  };
}

function serializeBoundedEpisodeAgentDocument(
  document: unknown,
  maximumBytes: number,
  resourceLimitCode: string,
): string {
  const serialized = `${JSON.stringify(document, null, 2)}\n`;
  if (Buffer.byteLength(serialized, "utf8") > maximumBytes) {
    throw new ProductionProblem(
      resourceLimitCode,
      "The Episode Agent artifact exceeds the supported file size.",
    );
  }
  return serialized;
}

function assertEpisodeStoryboardArtifactPath(
  episodeId: string,
  relativePath: string,
  expectedSha256: string,
  kind: "storyboard" | "prompt-manifest",
): void {
  const standard = `episodes/${episodeId}/storyboard/${kind}.${expectedSha256}`;
  if (relativePath === `${standard}.json`) {
    return;
  }
  const recoveryPrefix = `${standard}.recovery-`;
  if (
    relativePath.startsWith(recoveryPrefix) &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/u.test(
      relativePath.slice(recoveryPrefix.length),
    )
  ) {
    return;
  }
  throw new ProductionProblem(
    kind === "storyboard" ? "storyboard.invalid" : "prompt_manifest.invalid",
    "The Episode Agent artifact reference is invalid.",
  );
}

function assertEpisodeCandidateManifestArtifactPath(
  episodeId: string,
  relativePath: string,
  expectedSha256: string,
): void {
  const standard = `episodes/${episodeId}/images/candidate-manifest.${expectedSha256}`;
  if (relativePath === `${standard}.json`) return;
  const recoveryPrefix = `${standard}.recovery-`;
  if (
    relativePath.startsWith(recoveryPrefix) &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/u.test(
      relativePath.slice(recoveryPrefix.length),
    )
  ) {
    return;
  }
  throw candidateManifestInvalidProblem();
}

function assertEpisodeSelectionManifestArtifactPath(
  episodeId: string,
  relativePath: string,
  expectedSha256: string,
): void {
  const standard = `episodes/${episodeId}/images/selection-manifest.${expectedSha256}`;
  if (relativePath === `${standard}.json`) return;
  const recoveryPrefix = `${standard}.recovery-`;
  if (
    relativePath.startsWith(recoveryPrefix) &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/u.test(
      relativePath.slice(recoveryPrefix.length),
    )
  ) {
    return;
  }
  throw selectionManifestInvalidProblem();
}

async function isRetainedDamagedRegularFile(
  path: string,
  maximumBytes: number,
  expectedSha256: string,
): Promise<boolean> {
  const metadata = await lstatIfPresent(path);
  if (metadata === null || metadata.isSymbolicLink() || !metadata.isFile()) {
    return false;
  }
  try {
    const bytes = await readBoundedRegularFileBytes(path, maximumBytes, {
      requireSingleLink: true,
    });
    return sha256(bytes) !== expectedSha256;
  } catch (error) {
    return error instanceof BoundedRegularFileProblem;
  }
}

function episodeAgentDagProblem(
  problem: AgentRunProblem,
  messageKey: "storyboard.failed" | "prompts.failed",
): DagStateProblem {
  return {
    code: problem.code,
    messageKey,
    severity: "error",
    retryable: problem.retryable,
  };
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

function findEpisodeReference(
  manifest: ProjectManifest,
  episodeId: string,
): EpisodeManifestReference {
  const episode = manifest.episodes.find(
    (candidate) => candidate.id === episodeId,
  );
  if (episode === undefined) {
    throw new ProductionProblem(
      "episode.not_found",
      "The Episode could not be found.",
    );
  }
  return episode;
}

function episodeTimelineCompilationInputHashes(input: {
  sourceSha256: string;
  analysisSha256: string;
  spokenTextSha256: string;
  narrationMasterSha256: string;
}): DagNarrationAlignmentInputHashes {
  return {
    source_sha256: input.sourceSha256,
    analysis_sha256: input.analysisSha256,
    spoken_text_sha256: input.spokenTextSha256,
    narration_master_sha256: input.narrationMasterSha256,
    alignment_contract_sha256: sha256(
      "verified_narration_alignment_v1:punctuation_compatible",
    ),
  };
}

function episodeTimelineCompilationDagStateFromSnapshot(input: {
  manifest: ProjectManifest;
  source: ProjectManifest["sources"][number];
  verifiedMaster: NarrationMasterDocument | null;
  nodes: readonly DagStateNode[];
  episodesById?: ReadonlyMap<string, ProjectManifest["episodes"][number]>;
}): EpisodeTimelineCompilationDagState {
  if (
    input.verifiedMaster === null ||
    input.source.analysisPath === undefined ||
    input.source.narrationMasterSha256 === undefined ||
    input.verifiedMaster.projectId !== input.manifest.id ||
    input.verifiedMaster.sourceId !== input.source.id
  ) {
    return { status: null, problem: null };
  }
  const expectedInputHashes = episodeTimelineCompilationInputHashes({
    sourceSha256: input.source.sha256,
    analysisSha256: analysisContentSha256(input.source.analysisPath),
    spokenTextSha256: input.verifiedMaster.spokenTextSha256,
    narrationMasterSha256: input.source.narrationMasterSha256,
  });
  const relevant = input.nodes.filter(
    (node) =>
      node.scope.sourceId === input.source.id &&
      [
        "narration.align",
        "episodes.finalize",
        "timeline.compile_base",
      ].includes(node.type) &&
      ["running", "failed"].includes(node.status) &&
      episodeTimelineLifecycleNodeMatchesCurrentAuthority(
        node,
        expectedInputHashes,
        input.source,
        input.manifest,
        input.episodesById,
      ),
  );
  const running = relevant.find(({ status }) => status === "running");
  if (running !== undefined) {
    return { status: "running", problem: null };
  }
  const failed = relevant.find(({ status }) => status === "failed");
  if (failed === undefined) {
    return { status: null, problem: null };
  }
  return {
    status: "failed",
    problem: {
      code: failed.problem?.code ?? "episode_timeline.compile_failed",
      retryable: failed.problem?.retryable ?? true,
    },
  };
}

function episodeTimelineManifestAuthoritySha256(
  manifest: ProjectManifest,
  sourceId: string,
): string {
  const source = findSourceReference(manifest, sourceId);
  return sha256(
    JSON.stringify({
      narrationAlignmentPath: source.narrationAlignmentPath ?? null,
      narrationAlignmentSha256: source.narrationAlignmentSha256 ?? null,
      episodes: manifest.episodes
        .filter((episode) => episode.sourceId === sourceId)
        .sort(
          (left, right) =>
            left.ordinal - right.ordinal ||
            (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
        )
        .map((episode) => ({ ...episode })),
    }),
  );
}

function episodeTimelineCompilationCheckpoint(
  node: DagStateNode | undefined,
): DagEpisodeTimelineCompilationCheckpoint | null {
  const value = node?.checkpoint;
  const hasPreviousTerminalProblem =
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "previousTerminalProblem" in value;
  const expectedKeys = [
    "baselineAuthoritySha256",
    "baselineProjectRevision",
    ...(hasPreviousTerminalProblem ? ["previousTerminalProblem"] : []),
    "schemaVersion",
  ].sort();
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    JSON.stringify(Object.keys(value).sort()) !==
      JSON.stringify(expectedKeys) ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== 1 ||
    !("baselineProjectRevision" in value) ||
    typeof value.baselineProjectRevision !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.baselineProjectRevision) ||
    !("baselineAuthoritySha256" in value) ||
    typeof value.baselineAuthoritySha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.baselineAuthoritySha256)
  ) {
    return null;
  }
  const previousTerminalProblem = hasPreviousTerminalProblem
    ? episodeTimelineCompilationProblem(value.previousTerminalProblem)
    : null;
  if (hasPreviousTerminalProblem && previousTerminalProblem === null) {
    return null;
  }
  return {
    schemaVersion: 1,
    baselineProjectRevision: value.baselineProjectRevision,
    baselineAuthoritySha256: value.baselineAuthoritySha256,
    ...(previousTerminalProblem === null ? {} : { previousTerminalProblem }),
  };
}

function episodeTimelineCompilationProblem(
  value: unknown,
): DagStateProblem | null {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    JSON.stringify(Object.keys(value).sort()) !==
      JSON.stringify(["code", "messageKey", "retryable", "severity"]) ||
    !("code" in value) ||
    typeof value.code !== "string" ||
    !/^[a-z][a-z0-9_.-]{0,127}$/u.test(value.code) ||
    !("messageKey" in value) ||
    value.messageKey !== "episode_timeline.compile_failed" ||
    !("severity" in value) ||
    value.severity !== "error" ||
    !("retryable" in value) ||
    typeof value.retryable !== "boolean"
  ) {
    return null;
  }
  return {
    code: value.code,
    messageKey: "episode_timeline.compile_failed",
    severity: "error",
    retryable: value.retryable,
  };
}

function sameEpisodeTimelineCompilationInputHashes(
  actual: Readonly<Record<string, string>>,
  expected: DagNarrationAlignmentInputHashes,
): boolean {
  return (
    Object.keys(actual).length === Object.keys(expected).length &&
    Object.entries(expected).every(([key, value]) => actual[key] === value)
  );
}

function episodeTimelineLifecycleNodeMatchesCurrentAuthority(
  node: DagStateNode,
  expected: DagNarrationAlignmentInputHashes,
  source: ProjectManifest["sources"][number],
  manifest: ProjectManifest,
  episodesById?: ReadonlyMap<string, ProjectManifest["episodes"][number]>,
): boolean {
  if (node.type === "narration.align") {
    return sameEpisodeTimelineCompilationInputHashes(
      node.inputHashes,
      expected,
    );
  }
  if (node.type === "episodes.finalize") {
    return (
      source.narrationAlignmentSha256 !== undefined &&
      node.inputHashes.source_sha256 === expected.source_sha256 &&
      node.inputHashes.analysis_sha256 === expected.analysis_sha256 &&
      node.inputHashes.narration_master_sha256 ===
        expected.narration_master_sha256 &&
      node.inputHashes.narration_alignment_sha256 ===
        source.narrationAlignmentSha256
    );
  }
  if (node.type === "timeline.compile_base") {
    const episode =
      episodesById === undefined
        ? manifest.episodes.find(
            (candidate) =>
              candidate.id === node.scope.episodeId &&
              candidate.sourceId === source.id,
          )
        : node.scope.episodeId === undefined
          ? undefined
          : episodesById.get(node.scope.episodeId);
    return (
      episode !== undefined &&
      episode.sourceId === source.id &&
      source.narrationAlignmentSha256 !== undefined &&
      node.inputHashes.episode_sha256 === episode.episodeSha256 &&
      node.inputHashes.narration_master_sha256 ===
        expected.narration_master_sha256 &&
      node.inputHashes.narration_alignment_sha256 ===
        source.narrationAlignmentSha256
    );
  }
  return false;
}

async function mapWithConcurrency<Value, Result>(
  values: readonly Value[],
  maximumConcurrency: number,
  task: (value: Value, index: number) => Promise<Result>,
): Promise<Result[]> {
  const results = new Array<Result>(values.length);
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await task(values[index]!, index);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(maximumConcurrency, values.length) }, () =>
      worker(),
    ),
  );
  return results;
}

function episodeTimelineMatchesProjectAuthority(
  manifest: ProjectManifest,
  source: ProjectManifest["sources"][number],
  activeMaster: NarrationMasterDocument | null,
  episode: CompiledEpisode["episode"],
  timeline: CompiledEpisode["timeline"],
): boolean {
  if (
    episode.projectId !== manifest.id ||
    timeline.projectId !== manifest.id ||
    episode.sourceId !== source.id ||
    timeline.sourceId !== source.id ||
    timeline.primaryAspectRatio !== manifest.primaryAspectRatio ||
    episode.narrationMasterId !== timeline.narrationMaster.id ||
    episode.narrationMasterSha256 !== timeline.narrationMaster.sha256 ||
    episode.narrationMasterDurationFrames !==
      timeline.narrationMaster.durationFrames ||
    episode.spokenTextSha256 !== timeline.narrationMaster.spokenTextSha256
  ) {
    return false;
  }
  if (activeMaster === null) {
    return true;
  }
  return (
    activeMaster.projectId === manifest.id &&
    activeMaster.sourceId === source.id &&
    source.narrationMasterSha256 === episode.narrationMasterSha256 &&
    episode.narrationMasterId === activeMaster.id &&
    episode.narrationMasterDurationFrames === activeMaster.durationFrames &&
    episode.spokenTextSha256 === activeMaster.spokenTextSha256 &&
    timeline.narrationMaster.audio.path === activeMaster.audio.path &&
    timeline.narrationMaster.audio.sha256 === activeMaster.audio.sha256 &&
    timeline.narrationMaster.audio.mediaType === activeMaster.audio.mediaType
  );
}

function isRepairableDerivedSrtProblem(error: unknown): boolean {
  return (
    error instanceof ProductionProblem &&
    (error.code === "episode_timeline.srt_missing" ||
      error.code === "episode_timeline.srt_corrupt")
  );
}

function episodeFinalTimelineAudioBinding(
  reference: ProjectManifest["episodes"][number],
  timeline: StoredEpisodeBundle["timeline"],
  beatMap: BgmBeatMapDocument,
): FinalTimelineAudioBinding {
  if (isNarrationLedBeatMap(beatMap)) {
    return {
      kind: "narration_master",
      relativePath: timeline.narrationMaster.audio.path,
      sha256: timeline.narrationMaster.audio.sha256,
      durationFrames: timeline.durationFrames,
      mediaType: timeline.narrationMaster.audio.mediaType,
    };
  }
  const roughMix = reference.bgm?.roughMix;
  if (roughMix === undefined) {
    throw renderInputsMissingProblem();
  }
  return {
    relativePath: roughMix.relativePath,
    sha256: roughMix.sha256,
    durationFrames: roughMix.durationFrames,
    sampleRateHz: roughMix.sampleRateHz,
    channels: roughMix.channels,
  };
}

function maximumFinalTimelineAudioBytes(
  binding: FinalTimelineAudioBinding,
): number {
  return isNarrationMasterAudioBinding(binding)
    ? maximumNarrationAudioBytes
    : maximumBgmAudioBytes;
}

function stagedFinalTimelineAudioRelativePath(
  binding: FinalTimelineAudioBinding,
): string {
  if (!isNarrationMasterAudioBinding(binding)) {
    return "rough-mix.wav";
  }
  const extensionByMediaType = {
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "audio/flac": "flac",
  } as const;
  return `narration.${extensionByMediaType[binding.mediaType]}`;
}

function episodeBgmDagAuthority(
  reference: ProjectManifest["episodes"][number],
  beatMap: BgmBeatMapDocument,
  narrationMasterSha256: string,
): DagEpisodeBgmAuthority {
  if (
    reference.bgm === undefined ||
    reference.bgm.beatMapSha256 !== sha256(serializeBgmBeatMap(beatMap)) ||
    beatMap.episodeId !== reference.id ||
    beatMap.timelineSha256 !== reference.timelineSha256 ||
    beatMap.narrationMasterSha256 !== narrationMasterSha256
  ) {
    throw new ProductionProblem(
      "bgm.beat_map_invalid",
      "The Beat Map does not match its manifest authority.",
    );
  }
  const mixPlanSha256 = sha256(JSON.stringify(beatMap.mixPlan));
  const inputHashes = episodeBgmAnalysisInputHashes({
    timelineSha256: reference.timelineSha256,
    narrationMasterSha256: beatMap.narrationMasterSha256,
    tracks: beatMap.tracks,
    analysisVersion: beatMap.analysisVersion,
  });
  const analysis = {
    inputHashes,
    mixPlanSha256,
    output: {
      name: "beat_map",
      artifactId: `artifact_beat_map_${reference.id}`,
      sha256: reference.bgm.beatMapSha256,
    },
  };
  const roughMix = reference.bgm.roughMix;
  const narrationLed = isNarrationLedBeatMap(beatMap);
  return {
    analysis,
    roughMix: narrationLed
      ? {
          inputHashes: {
            timeline_sha256: reference.timelineSha256,
            narration_master_sha256: beatMap.narrationMasterSha256,
            beat_map_sha256: reference.bgm.beatMapSha256,
            mix_plan_sha256: mixPlanSha256,
          },
          output: {
            name: "narration_master",
            artifactId: `artifact_episode_narration_master_${reference.id}`,
            sha256: beatMap.narrationMasterSha256,
          },
        }
      : roughMix === undefined
        ? null
        : {
            inputHashes: {
              timeline_sha256: reference.timelineSha256,
              narration_master_sha256: beatMap.narrationMasterSha256,
              beat_map_sha256: reference.bgm.beatMapSha256,
              mix_plan_sha256: mixPlanSha256,
            },
            output: {
              name: "rough_mix",
              artifactId: `artifact_rough_mix_${reference.id}`,
              sha256: roughMix.sha256,
            },
          },
  };
}

function episodeBgmAnalysisInputHashes(input: {
  timelineSha256: string;
  narrationMasterSha256: string;
  tracks: readonly { artifactId: string; sha256: string }[];
  analysisVersion: string;
}): DagBgmAnalysisInputHashes {
  return {
    timeline_sha256: input.timelineSha256,
    narration_master_sha256: input.narrationMasterSha256,
    track_set_sha256: sha256(
      JSON.stringify(
        input.tracks
          .map(({ artifactId, sha256: trackSha256 }) => ({
            artifactId,
            sha256: trackSha256,
          }))
          .sort((left, right) =>
            left.artifactId.localeCompare(right.artifactId),
          ),
      ),
    ),
    analysis_version_sha256: sha256(input.analysisVersion),
  };
}

function episodeTimelineDagAuthority(
  manifest: ProjectManifest,
  source: ProjectManifest["sources"][number],
  alignment: VerifiedNarrationAlignmentArtifact,
  narrationMasterDurationFrames: number,
): DagEpisodeTimelineAuthority {
  if (
    source.analysisPath === undefined ||
    source.narrationMasterSha256 === undefined ||
    source.narrationAlignmentSha256 === undefined ||
    alignment.sourceId !== source.id ||
    alignment.bindings.analysisSha256 !==
      analysisContentSha256(source.analysisPath) ||
    alignment.bindings.narrationMasterSha256 !== source.narrationMasterSha256
  ) {
    throw new ProductionProblem(
      "episode_timeline.alignment_invalid",
      "The Episode authority does not match its Source bindings.",
    );
  }
  const episodes = manifest.episodes
    .filter(({ sourceId }) => sourceId === source.id)
    .sort((left, right) => left.ordinal - right.ordinal);
  assertCompleteSourceEpisodePartition(
    episodes,
    source.id,
    narrationMasterDurationFrames,
  );
  const alignmentSha256 = source.narrationAlignmentSha256;
  const narrationMasterSha256 = source.narrationMasterSha256;
  return {
    alignment: {
      inputHashes: {
        source_sha256: source.sha256,
        analysis_sha256: alignment.bindings.analysisSha256,
        spoken_text_sha256: alignment.bindings.spokenTextSha256,
        narration_master_sha256: narrationMasterSha256,
        alignment_contract_sha256: episodeTimelineCompilationInputHashes({
          sourceSha256: source.sha256,
          analysisSha256: alignment.bindings.analysisSha256,
          spokenTextSha256: alignment.bindings.spokenTextSha256,
          narrationMasterSha256,
        }).alignment_contract_sha256,
      },
      output: {
        name: "aligned_narration_segments",
        artifactId: artifactIdFor(
          "narration_alignment",
          source.id,
          alignmentSha256,
        ),
        sha256: alignmentSha256,
      },
    },
    finalization: {
      inputHashes: {
        source_sha256: source.sha256,
        analysis_sha256: alignment.bindings.analysisSha256,
        narration_alignment_sha256: alignmentSha256,
        narration_master_sha256: narrationMasterSha256,
        episode_policy_sha256: sha256(
          JSON.stringify({
            minimumSeconds: manifest.durationPolicy.minimumSeconds,
            minimumStoryCompleteness:
              manifest.durationPolicy.minimumStoryCompleteness ?? 0.8,
            shortfallPolicy: manifest.durationPolicy.shortfallPolicy,
          }),
        ),
      },
      episodes: episodes.map((episode) => ({
        episodeId: episode.id,
        output: {
          name: "episode_manifest",
          artifactId: artifactIdFor(
            "episode_manifest",
            episode.id,
            episode.episodeSha256,
          ),
          sha256: episode.episodeSha256,
        },
        timeline: {
          inputHashes: {
            episode_sha256: episode.episodeSha256,
            narration_alignment_sha256: alignmentSha256,
            narration_master_sha256: narrationMasterSha256,
            primary_aspect_ratio_sha256: sha256(manifest.primaryAspectRatio),
            timeline_contract_sha256: sha256("timeline/v2"),
          },
          outputs: [
            {
              name: "base_timeline",
              artifactId: artifactIdFor(
                "base_timeline",
                episode.id,
                episode.timelineSha256,
              ),
              sha256: episode.timelineSha256,
            },
            {
              name: "srt",
              artifactId: artifactIdFor("srt", episode.id, episode.srtSha256),
              sha256: episode.srtSha256,
            },
          ],
        },
      })),
    },
  };
}

function assertCompleteSourceEpisodePartition(
  episodes: readonly {
    sourceId: string;
    ordinal: number;
    sourceStartFrame: number;
    sourceEndFrame: number;
  }[],
  sourceId: string,
  narrationMasterDurationFrames: number,
): void {
  const ordered = [...episodes].sort(
    (left, right) => left.ordinal - right.ordinal,
  );
  let expectedStartFrame = 0;
  const invalid =
    !Number.isSafeInteger(narrationMasterDurationFrames) ||
    narrationMasterDurationFrames <= 0 ||
    ordered.length === 0 ||
    ordered.some((episode, index) => {
      const isInvalid =
        episode.sourceId !== sourceId ||
        episode.ordinal !== index + 1 ||
        episode.sourceStartFrame !== expectedStartFrame ||
        episode.sourceEndFrame <= episode.sourceStartFrame ||
        episode.sourceEndFrame > narrationMasterDurationFrames;
      expectedStartFrame = episode.sourceEndFrame;
      return isInvalid;
    }) ||
    expectedStartFrame !== narrationMasterDurationFrames;
  if (invalid) {
    throw new ProductionProblem(
      "episode_timeline.output_invalid",
      "The Episodes must continuously and completely partition one locked Narration Master.",
    );
  }
}

function artifactIdFor(
  kind: string,
  authorityId: string,
  contentSha256: string,
): string {
  return `artifact_${kind}_${authorityId}_${contentSha256.slice(0, 16)}`;
}

function withoutNarrationMasterReference(
  source: ProjectManifest["sources"][number],
): ProjectManifest["sources"][number] {
  const {
    narrationMasterPath: _narrationMasterPath,
    narrationMasterSha256: _narrationMasterSha256,
    narrationAlignmentPath: _narrationAlignmentPath,
    narrationAlignmentSha256: _narrationAlignmentSha256,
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
  onCommitted?: () => void,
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
    onCommitted?.();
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
        throw new Error(
          "The content-addressed artifact was not persisted exactly.",
        );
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

async function hasRealDirectory(path: string): Promise<boolean> {
  const metadata = await lstatIfPresent(path);
  if (metadata === null) return false;
  if (metadata.isSymbolicLink()) {
    throw projectSymlinkProblem();
  }
  if (!metadata.isDirectory()) {
    throw projectLayoutProblem();
  }
  return true;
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

async function assertProjectMutableFileTarget(path: string): Promise<void> {
  const metadata = await lstatIfPresent(path);
  if (metadata === null) {
    return;
  }
  if (metadata.isSymbolicLink()) {
    throw projectSymlinkProblem();
  }
  if (!metadata.isFile() || metadata.nlink !== 1) {
    throw projectLayoutProblem();
  }
}

function emptyNarrationVoiceAssetsDocument(): NarrationVoiceAssetsDocument {
  return { schemaVersion: 1, genderAssignments: [], previews: [] };
}

function cloneNarrationVoiceAssetsDocument(
  document: NarrationVoiceAssetsDocument,
): NarrationVoiceAssetsDocument {
  return {
    schemaVersion: 1,
    genderAssignments: document.genderAssignments.map((entry) => ({
      ...entry,
    })),
    previews: document.previews.map((entry) => ({ ...entry })),
  };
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

function assertExpectedProjectSchemaVersion(
  classified: ClassifiedProjectDocument,
  expected: ProjectRuntimeIdentity | undefined,
): void {
  const actualSchemaVersion =
    classified.kind === "future"
      ? classified.header.schemaVersion
      : classified.manifest.schemaVersion;
  if (
    expected !== undefined &&
    actualSchemaVersion !== expected.schemaVersion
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

function assertEpisodeBgmRequestAuthority(
  openProject: OpenProject,
  episodeId: string,
  expectedProjectRevision: string,
  expectedTimelineRevision: number,
): ProjectManifest["episodes"][number] {
  if (openProject.revision !== expectedProjectRevision) {
    throw new ProductionProblem(
      "project.revision_stale",
      "The Project changed since the BGM workspace was opened.",
    );
  }
  const reference = findEpisodeReference(openProject.manifest, episodeId);
  if (reference.timelineRevision !== expectedTimelineRevision) {
    throw new ProductionProblem(
      "episode.timeline_revision_stale",
      "The Timeline changed since the BGM workspace was opened.",
    );
  }
  return reference;
}

function assertStagedBgmTrackAuthority(
  staged: StagedEpisodeBgmTrack,
  openProject: OpenProject,
  reference: ProjectManifest["episodes"][number],
  bundle: StoredEpisodeBundle,
): void {
  if (
    staged.projectRevision !== openProject.revision ||
    staged.timelineRevision !== reference.timelineRevision ||
    staged.timelineSha256 !== reference.timelineSha256 ||
    staged.narrationMasterSha256 !== bundle.timeline.narrationMaster.sha256 ||
    staged.episodeId !== reference.id ||
    staged.episodeDurationFrames !== bundle.timeline.durationFrames ||
    staged.absolutePath !==
      join(openProject.packagePath, staged.relativePath) ||
    staged.artifactId !== `artifact_bgm_${staged.sha256}` ||
    !staged.relativePath.startsWith(
      `episodes/${reference.id}/bgm/assets/${staged.artifactId}.`,
    )
  ) {
    throw new ProductionProblem(
      "bgm.input_changed",
      "The Episode or imported BGM changed before analysis completed.",
    );
  }
}

interface BgmAudioFileIdentity {
  readonly device: bigint;
  readonly inode: bigint;
  readonly hardLinkCount: bigint;
  readonly byteLength: number;
  readonly modifiedAtNanoseconds: bigint;
  readonly changedAtNanoseconds: bigint;
}

interface VerifiedBgmAudioFile {
  readonly byteLength: number;
  readonly sha256: string;
  readonly header: Buffer;
  readonly identity: BgmAudioFileIdentity;
}

interface InspectBgmAudioFileOptions {
  readonly purpose: BgmAudioStorageWorkObservation["purpose"];
  readonly boundary: Readonly<ProjectStoreFileSystemBoundary>;
  readonly requireSingleLink?: boolean;
  readonly expectedIdentity?: Readonly<BgmAudioFileIdentity>;
}

async function inspectBgmAudioFile(
  path: string,
  maximumBytes: number,
  options: Readonly<InspectBgmAudioFileOptions>,
): Promise<VerifiedBgmAudioFile> {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 0) {
    throw new RangeError("maximumBytes must be a non-negative safe integer.");
  }
  const handle = await openBgmAudioFileWithoutFollowing(path);
  let verified: VerifiedBgmAudioFile;
  try {
    verified = await inspectOpenedBgmAudioFile(handle, maximumBytes, options);
  } finally {
    await handle.close();
  }
  await assertBgmAudioPathIdentity(
    path,
    verified.identity,
    options.requireSingleLink === true,
  );
  return verified;
}

async function inspectOpenedBgmAudioFile(
  handle: FileHandle,
  maximumBytes: number,
  options: Readonly<InspectBgmAudioFileOptions>,
): Promise<VerifiedBgmAudioFile> {
  const opened = await handle.stat({ bigint: true });
  if (
    !opened.isFile() ||
    (options.requireSingleLink === true && opened.nlink !== 1n) ||
    opened.size > BigInt(maximumBytes) ||
    opened.size > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    throw new BoundedRegularFileProblem(
      opened.size > BigInt(maximumBytes) ? "too_large" : "not_regular",
    );
  }
  const identity = bgmAudioFileIdentity(opened);
  if (
    options.expectedIdentity !== undefined &&
    !sameBgmAudioFileIdentity(identity, options.expectedIdentity)
  ) {
    throw new BoundedRegularFileProblem("changed");
  }
  const digest = createHash("sha256");
  const header = Buffer.allocUnsafe(
    Math.min(identity.byteLength, maximumBgmAudioHeaderBytes),
  );
  const chunk = Buffer.allocUnsafe(
    Math.max(1, Math.min(identity.byteLength, maximumBgmAudioStreamChunkBytes)),
  );
  let offset = 0;
  let headerOffset = 0;
  while (offset < identity.byteLength) {
    const requested = Math.min(chunk.byteLength, identity.byteLength - offset);
    const { bytesRead } = await handle.read(chunk, 0, requested, offset);
    if (bytesRead === 0) {
      break;
    }
    const contents = chunk.subarray(0, bytesRead);
    digest.update(contents);
    const headerBytes = Math.min(bytesRead, header.byteLength - headerOffset);
    if (headerBytes > 0) {
      contents.copy(header, headerOffset, 0, headerBytes);
      headerOffset += headerBytes;
    }
    options.boundary.onBgmAudioStorageWork?.(
      Object.freeze({
        purpose: options.purpose,
        mode: "stream_chunk" as const,
        byteLength: bytesRead,
      }),
    );
    offset += bytesRead;
  }
  const completed = await handle.stat({ bigint: true });
  if (
    offset !== identity.byteLength ||
    !sameBgmAudioFileIdentity(bgmAudioFileIdentity(completed), identity)
  ) {
    throw new BoundedRegularFileProblem("changed");
  }
  return {
    byteLength: identity.byteLength,
    sha256: digest.digest("hex"),
    header: header.subarray(0, headerOffset),
    identity,
  };
}

async function copyVerifiedBgmAudioFileToHandle(
  sourcePath: string,
  source: Readonly<VerifiedBgmAudioFile>,
  destination: FileHandle,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  sourcePurpose: BgmAudioStorageWorkObservation["purpose"],
): Promise<void> {
  const sourceHandle = await openBgmAudioFileWithoutFollowing(sourcePath);
  try {
    const sourceMetadata = await sourceHandle.stat({ bigint: true });
    if (
      !sourceMetadata.isFile() ||
      !sameBgmAudioFileIdentity(
        bgmAudioFileIdentity(sourceMetadata),
        source.identity,
      )
    ) {
      throw new BoundedRegularFileProblem("changed");
    }
    const destinationMetadata = await destination.stat({ bigint: true });
    if (
      !destinationMetadata.isFile() ||
      destinationMetadata.nlink !== 1n ||
      destinationMetadata.size !== 0n
    ) {
      throw new Error("The staged BGM audio file is unsafe.");
    }
    const destinationIdentity: CreatedFileIdentity = {
      created: true,
      device: destinationMetadata.dev,
      inode: destinationMetadata.ino,
    };
    const digest = createHash("sha256");
    const chunk = Buffer.allocUnsafe(
      Math.max(1, Math.min(source.byteLength, maximumBgmAudioStreamChunkBytes)),
    );
    let offset = 0;
    while (offset < source.byteLength) {
      const requested = Math.min(chunk.byteLength, source.byteLength - offset);
      const { bytesRead } = await sourceHandle.read(
        chunk,
        0,
        requested,
        offset,
      );
      if (bytesRead === 0) {
        break;
      }
      let written = 0;
      while (written < bytesRead) {
        const result = await destination.write(
          chunk,
          written,
          bytesRead - written,
          offset + written,
        );
        if (result.bytesWritten === 0) {
          throw new Error("The staged BGM audio write made no progress.");
        }
        written += result.bytesWritten;
      }
      digest.update(chunk.subarray(0, bytesRead));
      boundary.onBgmAudioStorageWork?.(
        Object.freeze({
          purpose: sourcePurpose,
          mode: "stream_chunk" as const,
          byteLength: bytesRead,
        }),
      );
      offset += bytesRead;
    }
    const [completedSource, completedDestination] = await Promise.all([
      sourceHandle.stat({ bigint: true }),
      destination.stat({ bigint: true }),
    ]);
    if (
      offset !== source.byteLength ||
      digest.digest("hex") !== source.sha256 ||
      !sameBgmAudioFileIdentity(
        bgmAudioFileIdentity(completedSource),
        source.identity,
      ) ||
      !completedDestination.isFile() ||
      completedDestination.nlink !== 1n ||
      completedDestination.dev !== destinationIdentity.device ||
      completedDestination.ino !== destinationIdentity.inode ||
      completedDestination.size !== BigInt(source.byteLength)
    ) {
      throw new BoundedRegularFileProblem("changed");
    }
    await destination.sync();
  } finally {
    await sourceHandle.close();
  }
  await assertBgmAudioPathIdentity(sourcePath, source.identity, false);
}

function claimBgmAudioStage(stagePath: string): symbol {
  if (activeBgmAudioStageOwners.has(stagePath)) {
    throw bgmAudioRecoveryRequired(
      new Error("The reusable BGM audio stage already has an owner."),
    );
  }
  const ownerToken = Symbol("bgm-audio-stage-owner");
  activeBgmAudioStageOwners.set(stagePath, ownerToken);
  return ownerToken;
}

function assertBgmAudioStageOwner(stagePath: string, ownerToken: symbol): void {
  if (activeBgmAudioStageOwners.get(stagePath) !== ownerToken) {
    throw bgmAudioRecoveryRequired(
      new Error("The BGM audio stage owner changed before publication."),
    );
  }
}

async function atomicCreateOrVerifyBgmAudioFile(
  path: string,
  stageDirectoryPath: string,
  relativePath: string,
  sourcePath: string,
  source: Readonly<VerifiedBgmAudioFile>,
  maximumBytes: number,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  sourcePurpose: BgmAudioStorageWorkObservation["purpose"],
  assertStorageAuthority: () => Promise<void>,
): Promise<CreatedFileIdentity> {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 0) {
    throw new RangeError("maximumBytes must be a non-negative safe integer.");
  }
  if (source.byteLength > maximumBytes) {
    throw new BoundedRegularFileProblem("too_large");
  }
  await assertBgmAudioPathIdentity(sourcePath, source.identity, false);
  const existingBeforeStage = await inspectExistingBgmAudioFileForCreate(
    path,
    stageDirectoryPath,
    relativePath,
    source,
    maximumBytes,
    boundary,
    assertStorageAuthority,
  );
  if (existingBeforeStage !== null) {
    await discardRedundantBgmAudioStages(
      stageDirectoryPath,
      path,
      existingBeforeStage,
      boundary,
      assertStorageAuthority,
    );
    return {
      created: false,
      device: existingBeforeStage.identity.device,
      inode: existingBeforeStage.identity.inode,
    };
  }
  const reusableStage = await inspectReusableBgmAudioStage(
    stageDirectoryPath,
    relativePath,
    source,
    maximumBytes,
    boundary,
    assertStorageAuthority,
  );
  const directory = dirname(path);
  const temporaryPath =
    reusableStage?.path ??
    join(
      stageDirectoryPath,
      `${bgmAudioStagePrefix}${sha256(relativePath)}-${source.sha256}-` +
        randomUUID(),
    );
  let temporaryHandle: FileHandle | null = null;
  let temporaryIdentity: CreatedFileIdentity | null =
    reusableStage === null
      ? null
      : {
          created: true,
          device: reusableStage.file.identity.device,
          inode: reusableStage.file.identity.inode,
        };
  let verifiedTemporaryIdentity: BgmAudioFileIdentity | null =
    reusableStage?.file.identity ?? null;
  let stageOwnerToken: symbol | null = null;
  let linkedIdentity: CreatedFileIdentity | null = null;
  let operationError: unknown;
  try {
    await boundary.beforeBgmAudioStageClaim?.({
      reused: reusableStage !== null,
      stagePath: temporaryPath,
    });
    stageOwnerToken = claimBgmAudioStage(temporaryPath);
    if (reusableStage !== null) {
      await assertBgmAudioPathIdentity(
        temporaryPath,
        reusableStage.file.identity,
        true,
      );
    }
    if (reusableStage === null) {
      await assertStorageAuthority();
      temporaryHandle = await open(temporaryPath, "wx");
      const temporaryMetadata = await temporaryHandle.stat({ bigint: true });
      if (!temporaryMetadata.isFile() || temporaryMetadata.nlink !== 1n) {
        throw new Error("The staged BGM audio file is unsafe.");
      }
      temporaryIdentity = {
        created: true,
        device: temporaryMetadata.dev,
        inode: temporaryMetadata.ino,
      };
      await assertStorageAuthority();
      await copyVerifiedBgmAudioFileToHandle(
        sourcePath,
        source,
        temporaryHandle,
        boundary,
        sourcePurpose,
      );
      await temporaryHandle.close();
      temporaryHandle = null;
    }
    verifiedTemporaryIdentity = (
      await assertVerifiedBgmAudioFile(
        temporaryPath,
        source,
        maximumBytes,
        boundary,
        true,
      )
    ).identity;
    await assertStorageAuthority();
    await boundary.beforeBgmAudioPublishLink?.({ relativePath });
    await assertStorageAuthority();
    if (verifiedTemporaryIdentity === null) {
      throw new Error("The staged BGM audio identity is unavailable.");
    }
    await assertBgmAudioPathIdentity(
      temporaryPath,
      verifiedTemporaryIdentity,
      true,
    );
    assertBgmAudioStageOwner(temporaryPath, stageOwnerToken);
    try {
      await assertStorageAuthority();
      await link(temporaryPath, path);
      linkedIdentity = temporaryIdentity;
      await assertStorageAuthority();
      // The target and stage now live in different directories. Persist the
      // content-addressed target before removing its recoverable stage alias.
      await syncDirectory(directory);
      await assertStorageAuthority();
      await boundary.afterBgmAudioPublishLink?.({ relativePath });
      await assertStorageAuthority();
    } catch (error) {
      if (linkedIdentity !== null) {
        throw bgmAudioRecoveryRequired(error);
      }
      if (!isExistingPathError(error)) {
        throw error;
      }
      const existing = await inspectExistingBgmAudioFileForCreate(
        path,
        stageDirectoryPath,
        relativePath,
        source,
        maximumBytes,
        boundary,
        assertStorageAuthority,
      );
      if (existing === null) {
        throw new BoundedRegularFileProblem("changed", { cause: error });
      }
      await discardRedundantBgmAudioStages(
        stageDirectoryPath,
        path,
        existing,
        boundary,
        assertStorageAuthority,
      );
      return {
        created: false,
        device: existing.identity.device,
        inode: existing.identity.inode,
      };
    }
    if (
      temporaryIdentity === null ||
      !(await discardPublishedBgmAudioStage(
        temporaryPath,
        temporaryIdentity,
        path,
        assertStorageAuthority,
      ))
    ) {
      throw new Error("The staged BGM audio file could not be removed safely.");
    }
    temporaryIdentity = null;
    const persisted = await assertVerifiedBgmAudioFile(
      path,
      source,
      maximumBytes,
      boundary,
      true,
    );
    if (
      linkedIdentity === null ||
      persisted.identity.device !== linkedIdentity.device ||
      persisted.identity.inode !== linkedIdentity.inode
    ) {
      throw new Error("The published BGM audio identity changed.");
    }
    await syncDirectory(directory);
    return {
      created: true,
      device: persisted.identity.device,
      inode: persisted.identity.inode,
    };
  } catch (error) {
    operationError = error;
    if (linkedIdentity !== null) {
      throw error instanceof ProductionProblem &&
        error.code === "project.recovery_required"
        ? error
        : bgmAudioRecoveryRequired(error);
    }
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];
    try {
      await temporaryHandle?.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    if (
      temporaryIdentity !== null &&
      linkedIdentity === null &&
      stageOwnerToken !== null
    ) {
      try {
        if (
          !(await discardUnpublishedBgmAudioStage(
            temporaryPath,
            temporaryIdentity,
            boundary,
            assertStorageAuthority,
            {
              activity: "owned_active",
              allowAlreadyMissing: true,
              ownerToken: stageOwnerToken,
              reason: "rollback",
            },
          ))
        ) {
          throw new Error(
            `The staged BGM audio is retained at ${temporaryPath}.`,
          );
        }
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (
      stageOwnerToken !== null &&
      activeBgmAudioStageOwners.get(temporaryPath) === stageOwnerToken
    ) {
      activeBgmAudioStageOwners.delete(temporaryPath);
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        operationError === undefined
          ? cleanupErrors
          : [operationError, ...cleanupErrors],
        `The staged BGM audio could not be recovered at ${temporaryPath}.`,
      );
    }
  }
}

async function inspectExistingBgmAudioFileForCreate(
  path: string,
  stageDirectoryPath: string,
  relativePath: string,
  source: Readonly<VerifiedBgmAudioFile>,
  maximumBytes: number,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  assertStorageAuthority: () => Promise<void>,
): Promise<VerifiedBgmAudioFile | null> {
  try {
    return await assertVerifiedBgmAudioFile(
      path,
      source,
      maximumBytes,
      boundary,
      true,
    );
  } catch (error) {
    if (
      error instanceof BoundedRegularFileProblem &&
      error.reason === "missing"
    ) {
      return null;
    }
    if (
      error instanceof BoundedRegularFileProblem &&
      error.reason === "not_regular"
    ) {
      const recovered = await recoverInterruptedBgmAudioPair({
        path,
        stageDirectoryPath,
        relativePath,
        source,
        maximumBytes,
        boundary,
        assertStorageAuthority,
      });
      if (recovered !== null) {
        return recovered;
      }
    }
    throw error;
  }
}

interface ReservedBgmAudioStage {
  path: string;
  pathSha256: string;
  contentSha256: string;
  identity: BgmAudioFileIdentity;
}

interface ReservedBgmAudioStageScan {
  stages: ReservedBgmAudioStage[];
  truncated: boolean;
}

async function scanReservedBgmAudioStages(
  directoryPath: string,
  assertStorageAuthority: () => Promise<void>,
): Promise<ReservedBgmAudioStageScan> {
  try {
    await assertStorageAuthority();
    const stages: ReservedBgmAudioStage[] = [];
    let truncated = false;
    try {
      const directory = await opendir(directoryPath);
      for await (const entry of directory) {
        if (stages.length >= maximumScannedBgmAudioStageEntries) {
          truncated = true;
          break;
        }
        const match = bgmAudioStageName.exec(entry.name);
        if (match === null || entry.isSymbolicLink() || !entry.isFile()) {
          throw bgmAudioRecoveryRequired(
            new Error("The reserved BGM audio stage set is invalid."),
          );
        }
        const stagePath = join(directoryPath, entry.name);
        const metadata = await lstat(stagePath, { bigint: true });
        if (
          metadata.isSymbolicLink() ||
          !metadata.isFile() ||
          metadata.nlink < 1n
        ) {
          throw bgmAudioRecoveryRequired(
            new Error("A reserved BGM audio stage is invalid."),
          );
        }
        stages.push({
          path: stagePath,
          pathSha256: match[1]!,
          contentSha256: match[2]!,
          identity: bgmAudioFileIdentity(metadata),
        });
      }
    } finally {
      await assertStorageAuthority();
    }
    return { stages, truncated };
  } catch (error) {
    throw error instanceof ProductionProblem &&
      error.code === "project.recovery_required"
      ? error
      : bgmAudioRecoveryRequired(error);
  }
}

async function discardRedundantBgmAudioStages(
  stageDirectoryPath: string,
  destinationPath: string,
  destination: Readonly<VerifiedBgmAudioFile>,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  assertStorageAuthority: () => Promise<void>,
): Promise<void> {
  try {
    await convergeReservedBgmAudioStages(
      stageDirectoryPath,
      null,
      "redundant",
      boundary,
      assertStorageAuthority,
    );
    await assertBgmAudioPathIdentity(
      destinationPath,
      destination.identity,
      true,
    );
  } catch (error) {
    throw error instanceof ProductionProblem &&
      error.code === "project.recovery_required"
      ? error
      : bgmAudioRecoveryRequired(error);
  }
}

async function convergeReservedBgmAudioStages(
  directoryPath: string,
  preservedPathSha256: string | null,
  reason: "orphan" | "redundant",
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  assertStorageAuthority: () => Promise<void>,
): Promise<ReservedBgmAudioStage[]> {
  const initial = await scanReservedBgmAudioStages(
    directoryPath,
    assertStorageAuthority,
  );
  let removedStages = 0;
  for (const stage of initial.stages) {
    if (
      stage.pathSha256 === preservedPathSha256 ||
      stage.identity.hardLinkCount !== 1n ||
      activeBgmAudioStageOwners.has(stage.path)
    ) {
      continue;
    }
    try {
      const removed = await discardUnpublishedBgmAudioStage(
        stage.path,
        {
          created: true,
          device: stage.identity.device,
          inode: stage.identity.inode,
        },
        boundary,
        assertStorageAuthority,
        {
          activity: "inactive",
          allowAlreadyMissing: false,
          expectedFileIdentity: stage.identity,
          reason,
        },
      );
      if (removed) {
        removedStages += 1;
      }
    } catch (error) {
      throw bgmAudioRecoveryRequired(error);
    }
  }
  const retained = await scanReservedBgmAudioStages(
    directoryPath,
    assertStorageAuthority,
  );
  if (retained.truncated) {
    throw bgmAudioRecoveryRequired(
      new Error(
        removedStages > 0
          ? "A bounded BGM audio stage cleanup batch completed; retry recovery."
          : "Too many active, linked, or preserved BGM audio stages remain.",
      ),
    );
  }
  if (retained.stages.length > maximumRetainedBgmAudioStageEntries) {
    throw bgmAudioRecoveryRequired(
      new Error("Too many BGM audio stages remain active or linked."),
    );
  }
  return retained.stages;
}

async function inspectReusableBgmAudioStage(
  stageDirectoryPath: string,
  relativePath: string,
  source: Readonly<VerifiedBgmAudioFile>,
  maximumBytes: number,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  assertStorageAuthority: () => Promise<void>,
): Promise<{ path: string; file: VerifiedBgmAudioFile } | null> {
  const expectedPathSha256 = sha256(relativePath);
  const matchingPathStages = (
    await convergeReservedBgmAudioStages(
      stageDirectoryPath,
      expectedPathSha256,
      "orphan",
      boundary,
      assertStorageAuthority,
    )
  )
    .filter((stage) => stage.pathSha256 === expectedPathSha256)
    .sort((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    );
  if (matchingPathStages.length === 0) {
    return null;
  }
  if (
    matchingPathStages.some(
      (stage) =>
        stage.identity.hardLinkCount !== 1n ||
        activeBgmAudioStageOwners.has(stage.path),
    )
  ) {
    throw bgmAudioRecoveryRequired(
      new Error("The unpublished BGM audio stage is active or linked."),
    );
  }

  let reusable: { path: string; file: VerifiedBgmAudioFile } | null = null;
  for (const stage of matchingPathStages) {
    let discardReason: "invalid" | "redundant" = "invalid";
    let discardCause: unknown = new Error(
      "The unpublished BGM audio stage names different content.",
    );
    if (stage.contentSha256 === source.sha256) {
      try {
        const file = await inspectBgmAudioFile(stage.path, maximumBytes, {
          purpose: "published_audio",
          boundary,
          requireSingleLink: true,
          expectedIdentity: stage.identity,
        });
        if (
          file.byteLength === source.byteLength &&
          file.sha256 === source.sha256
        ) {
          if (reusable === null) {
            reusable = { path: stage.path, file };
            continue;
          }
          discardReason = "redundant";
          discardCause = new Error(
            "The unpublished BGM audio stage duplicates the selected stage.",
          );
        } else {
          discardCause = new Error(
            "The unpublished BGM audio stage contains incomplete content.",
          );
        }
      } catch (error) {
        if (
          !(error instanceof BoundedRegularFileProblem) ||
          error.reason !== "too_large"
        ) {
          throw bgmAudioRecoveryRequired(error);
        }
        discardCause = error;
      }
    }

    try {
      if (
        !(await discardUnpublishedBgmAudioStage(
          stage.path,
          {
            created: true,
            device: stage.identity.device,
            inode: stage.identity.inode,
          },
          boundary,
          assertStorageAuthority,
          {
            activity: "inactive",
            allowAlreadyMissing: false,
            expectedFileIdentity: stage.identity,
            reason: discardReason,
          },
        ))
      ) {
        throw new Error("The BGM audio stage changed during cleanup.");
      }
    } catch (error) {
      throw bgmAudioRecoveryRequired(
        new AggregateError(
          [discardCause, error],
          "The BGM audio stage could not be removed safely.",
        ),
      );
    }
  }
  return reusable;
}

async function recoverInterruptedBgmAudioPair(input: {
  path: string;
  stageDirectoryPath: string;
  relativePath: string;
  source: Readonly<VerifiedBgmAudioFile>;
  maximumBytes: number;
  boundary: Readonly<ProjectStoreFileSystemBoundary>;
  assertStorageAuthority: () => Promise<void>;
}): Promise<VerifiedBgmAudioFile | null> {
  const targetMetadata = await lstatBigIntIfPresent(input.path);
  if (
    targetMetadata === null ||
    targetMetadata.isSymbolicLink() ||
    !targetMetadata.isFile() ||
    targetMetadata.nlink !== 2n
  ) {
    return null;
  }
  const target = await assertVerifiedBgmAudioFile(
    input.path,
    input.source,
    input.maximumBytes,
    input.boundary,
    false,
  );
  const expectedPathSha256 = sha256(input.relativePath);
  const matchingStagePaths = (
    await convergeReservedBgmAudioStages(
      input.stageDirectoryPath,
      expectedPathSha256,
      "orphan",
      input.boundary,
      input.assertStorageAuthority,
    )
  )
    .filter(
      (stage) =>
        stage.pathSha256 === expectedPathSha256 &&
        stage.contentSha256 === input.source.sha256 &&
        sameBgmAudioFileIdentity(stage.identity, target.identity),
    )
    .map(({ path }) => path);
  if (matchingStagePaths.length === 0) {
    return null;
  }
  if (matchingStagePaths.length !== 1) {
    throw bgmAudioRecoveryRequired(
      new Error("The interrupted BGM audio stage is ambiguous."),
    );
  }
  const stagePath = matchingStagePaths[0]!;
  if (activeBgmAudioStageOwners.has(stagePath)) {
    throw bgmAudioRecoveryRequired(
      new Error("The interrupted BGM audio stage is active or ambiguous."),
    );
  }
  await assertVerifiedBgmAudioFile(
    stagePath,
    input.source,
    input.maximumBytes,
    input.boundary,
    false,
  );
  await input.assertStorageAuthority();
  await assertBgmAudioPathIdentity(input.path, target.identity, false);
  await assertBgmAudioPathIdentity(stagePath, target.identity, false);
  // Make the recovered target entry durable before dropping the stage alias.
  await syncDirectory(dirname(input.path));
  await input.assertStorageAuthority();
  // Node does not expose unlinkat(2). This unlink is limited to one reserved,
  // inactive stage alias; the content-addressed destination is never removed.
  await input.assertStorageAuthority();
  await unlink(stagePath);
  await input.assertStorageAuthority();
  await syncDirectory(input.stageDirectoryPath);
  await input.assertStorageAuthority();
  if ((await lstatBigIntIfPresent(stagePath)) !== null) {
    throw bgmAudioRecoveryRequired(
      new Error("The interrupted BGM audio stage still exists."),
    );
  }
  try {
    return await assertVerifiedBgmAudioFile(
      input.path,
      input.source,
      input.maximumBytes,
      input.boundary,
      true,
    );
  } catch (error) {
    throw bgmAudioRecoveryRequired(error);
  }
}

function bgmAudioRecoveryRequired(cause: unknown): ProductionProblem {
  return new ProductionProblem(
    "project.recovery_required",
    "Reopen the Project before BGM audio storage can continue.",
    { cause },
  );
}

async function discardPublishedBgmAudioStage(
  stagePath: string,
  expected: Readonly<CreatedFileIdentity>,
  destinationPath: string,
  assertStorageAuthority: () => Promise<void>,
): Promise<boolean> {
  await assertStorageAuthority();
  if (!bgmAudioStageName.test(basename(stagePath))) {
    return false;
  }
  const [stage, destination] = await Promise.all([
    lstatBigIntIfPresent(stagePath),
    lstatBigIntIfPresent(destinationPath),
  ]);
  if (
    stage === null ||
    destination === null ||
    stage.isSymbolicLink() ||
    destination.isSymbolicLink() ||
    !stage.isFile() ||
    !destination.isFile() ||
    stage.nlink !== 2n ||
    destination.nlink !== 2n ||
    stage.dev !== expected.device ||
    destination.dev !== expected.device ||
    stage.ino !== expected.inode ||
    destination.ino !== expected.inode
  ) {
    return false;
  }
  // Node does not expose unlinkat(2). This final pathname unlink is confined
  // to the reserved stage alias; the content-addressed destination is never
  // removed. An interruption before it leaves a recognizable recovery pair.
  await assertStorageAuthority();
  await unlink(stagePath);
  await assertStorageAuthority();
  await syncDirectory(dirname(stagePath));
  await assertStorageAuthority();
  const persisted = await lstatBigIntIfPresent(destinationPath);
  return (
    (await lstatBigIntIfPresent(stagePath)) === null &&
    persisted !== null &&
    !persisted.isSymbolicLink() &&
    persisted.isFile() &&
    persisted.nlink === 1n &&
    persisted.dev === expected.device &&
    persisted.ino === expected.inode
  );
}

async function assertVerifiedBgmAudioFile(
  path: string,
  expected: Readonly<VerifiedBgmAudioFile>,
  maximumBytes: number,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  requireSingleLink: boolean,
): Promise<VerifiedBgmAudioFile> {
  const verified = await inspectBgmAudioFile(path, maximumBytes, {
    purpose: "published_audio",
    boundary,
    requireSingleLink,
  });
  if (
    verified.byteLength !== expected.byteLength ||
    verified.sha256 !== expected.sha256
  ) {
    throw new Error("The BGM audio content identity changed.");
  }
  return verified;
}

async function discardUnpublishedBgmAudioStage(
  path: string,
  expected: Readonly<CreatedFileIdentity>,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  assertStorageAuthority: () => Promise<void>,
  options: Readonly<{
    activity: "inactive" | "owned_active";
    allowAlreadyMissing?: boolean;
    expectedFileIdentity?: Readonly<BgmAudioFileIdentity>;
    ownerToken?: symbol;
    reason: "invalid" | "orphan" | "redundant" | "rollback";
  }>,
): Promise<boolean> {
  await assertStorageAuthority();
  if (!bgmAudioStageName.test(basename(path))) {
    return false;
  }
  const activeOwner = activeBgmAudioStageOwners.get(path);
  if (
    (options.activity === "inactive" && activeOwner !== undefined) ||
    (options.activity === "owned_active" &&
      (options.ownerToken === undefined || activeOwner !== options.ownerToken))
  ) {
    return false;
  }
  const before = await lstatBigIntIfPresent(path);
  if (before === null) {
    return options.allowAlreadyMissing !== false;
  }
  if (
    before.isSymbolicLink() ||
    !before.isFile() ||
    before.nlink !== 1n ||
    before.dev !== expected.device ||
    before.ino !== expected.inode ||
    (options.expectedFileIdentity !== undefined &&
      !sameBgmAudioFileIdentity(
        bgmAudioFileIdentity(before),
        options.expectedFileIdentity,
      ))
  ) {
    return false;
  }
  const beforeIdentity = bgmAudioFileIdentity(before);
  await boundary.beforeBgmAudioStageUnlink?.({
    stagePath: path,
    reason: options.reason,
  });
  await assertStorageAuthority();
  const finalStage = await lstatBigIntIfPresent(path);
  if (
    finalStage === null ||
    finalStage.isSymbolicLink() ||
    !finalStage.isFile() ||
    finalStage.nlink !== 1n ||
    !sameBgmAudioFileIdentity(
      bgmAudioFileIdentity(finalStage),
      beforeIdentity,
    ) ||
    activeBgmAudioStageOwners.get(path) !== activeOwner
  ) {
    return false;
  }
  // Node does not expose unlinkat(2). This final pathname unlink is confined
  // to a recognizable reserved stage alias. An interruption before unlink
  // leaves it discoverable; an interruption after unlink leaves no alias.
  await assertStorageAuthority();
  await unlink(path);
  await assertStorageAuthority();
  await syncDirectory(dirname(path));
  await assertStorageAuthority();
  return (await lstatBigIntIfPresent(path)) === null;
}

async function openBgmAudioFileWithoutFollowing(
  path: string,
): Promise<FileHandle> {
  try {
    return await open(
      path,
      fileSystemConstants.O_RDONLY |
        fileSystemConstants.O_NOFOLLOW |
        fileSystemConstants.O_NONBLOCK,
    );
  } catch (error) {
    throw new BoundedRegularFileProblem(
      isMissingPathError(error) ? "missing" : "unavailable",
      { cause: error },
    );
  }
}

function bgmAudioFileIdentity(metadata: {
  dev: bigint;
  ino: bigint;
  nlink: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}): BgmAudioFileIdentity {
  return {
    device: metadata.dev,
    inode: metadata.ino,
    hardLinkCount: metadata.nlink,
    byteLength: Number(metadata.size),
    modifiedAtNanoseconds: metadata.mtimeNs,
    changedAtNanoseconds: metadata.ctimeNs,
  };
}

function sameBgmAudioFileIdentity(
  left: Readonly<BgmAudioFileIdentity>,
  right: Readonly<BgmAudioFileIdentity>,
): boolean {
  return (
    left.device === right.device &&
    left.inode === right.inode &&
    left.hardLinkCount === right.hardLinkCount &&
    left.byteLength === right.byteLength &&
    left.modifiedAtNanoseconds === right.modifiedAtNanoseconds &&
    left.changedAtNanoseconds === right.changedAtNanoseconds
  );
}

async function assertBgmAudioPathIdentity(
  path: string,
  expected: Readonly<BgmAudioFileIdentity>,
  requireSingleLink: boolean,
): Promise<void> {
  const metadata = await lstat(path, { bigint: true });
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    (requireSingleLink && metadata.nlink !== 1n) ||
    !sameBgmAudioFileIdentity(bgmAudioFileIdentity(metadata), expected)
  ) {
    throw new BoundedRegularFileProblem("changed");
  }
}

async function readLocalBgmTrack(
  sourcePath: string,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<{
  sourcePath: string;
  originalFilename: string;
  extension: "mp3" | "wav" | "flac";
  mediaType: BgmMediaType;
  file: VerifiedBgmAudioFile;
}> {
  if (
    typeof sourcePath !== "string" ||
    sourcePath.length === 0 ||
    sourcePath.length > 4_096 ||
    /[\u0000-\u001f\u007f]/u.test(sourcePath)
  ) {
    throw new ProductionProblem(
      "bgm.input_invalid",
      "Choose a supported local audio file.",
    );
  }
  const originalFilename = basename(sourcePath);
  if (
    originalFilename.length === 0 ||
    originalFilename.length > 255 ||
    /[/\\\u0000-\u001f\u007f]/u.test(originalFilename)
  ) {
    throw new ProductionProblem(
      "bgm.input_invalid",
      "The selected BGM filename is not supported.",
    );
  }
  const extension = extname(originalFilename).slice(1).toLowerCase();
  const mediaTypeByExtension = {
    mp3: "audio/mpeg",
    wav: "audio/wav",
    flac: "audio/flac",
  } as const;
  if (!(extension in mediaTypeByExtension)) {
    throw new ProductionProblem(
      "bgm.input_invalid",
      "Choose an MP3, WAV, or FLAC audio file.",
    );
  }
  let file: VerifiedBgmAudioFile;
  try {
    file = await inspectBgmAudioFile(sourcePath, maximumBgmAudioBytes, {
      purpose: "import_source",
      boundary,
    });
  } catch (error) {
    throw asProjectProblem("bgm.input_unavailable", error);
  }
  if (
    file.byteLength === 0 ||
    !hasExpectedAudioSignature(file.header, extension)
  ) {
    throw new ProductionProblem(
      "bgm.input_invalid",
      "The selected BGM is not a supported audio file.",
    );
  }
  const typedExtension = extension as keyof typeof mediaTypeByExtension;
  return {
    sourcePath,
    originalFilename,
    extension: typedExtension,
    mediaType: mediaTypeByExtension[typedExtension],
    file,
  };
}

function hasExpectedAudioSignature(bytes: Buffer, extension: string): boolean {
  if (extension === "wav") {
    return (
      bytes.byteLength >= 44 &&
      bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WAVE"
    );
  }
  if (extension === "flac") {
    return bytes.byteLength >= 4 && bytes.toString("ascii", 0, 4) === "fLaC";
  }
  return (
    (bytes.byteLength >= 3 && bytes.toString("ascii", 0, 3) === "ID3") ||
    (bytes.byteLength >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)
  );
}

function bgmExtensionForMediaType(
  mediaType: BgmMediaType,
): "mp3" | "wav" | "flac" {
  switch (mediaType) {
    case "audio/mpeg":
      return "mp3";
    case "audio/wav":
      return "wav";
    case "audio/flac":
      return "flac";
  }
}

async function ensureEpisodeBgmDirectories(
  packagePath: string,
  episodeId: string,
): Promise<void> {
  if (!/^episode_[A-Za-z0-9_-]{1,160}$/u.test(episodeId)) {
    throw new ProductionProblem(
      "bgm.storage_invalid",
      "The Episode BGM storage identity is invalid.",
    );
  }
  const directories = [
    packagePath,
    join(packagePath, "episodes"),
    join(packagePath, "episodes", episodeId),
    join(packagePath, "episodes", episodeId, "bgm"),
    join(packagePath, "episodes", episodeId, "bgm", "assets"),
    join(packagePath, "episodes", episodeId, "bgm", bgmAudioStageDirectoryName),
  ];
  for (const [index, directory] of directories.entries()) {
    if (index >= 3) {
      try {
        await mkdir(directory, { mode: 0o700 });
      } catch (error) {
        if (!isExistingPathError(error)) {
          throw error;
        }
      }
    }
    const metadata = await lstat(directory, { bigint: true });
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new ProductionProblem(
        "bgm.storage_invalid",
        "The Episode BGM storage directory is unavailable.",
      );
    }
  }
}

interface EpisodeBgmStorageProblem {
  code: string;
  message: string;
}

interface StableEpisodeBgmStorageAccess<T> {
  result: T;
  storageAuthority: EpisodeBgmArtifactStorageAuthority;
}

async function accessStableEpisodeBgmStorage<T>(
  packagePath: string,
  relativePath: string,
  operation: "read" | "write",
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  problem: Readonly<EpisodeBgmStorageProblem>,
  access: (beforeCreate: () => Promise<void>) => Promise<T>,
): Promise<StableEpisodeBgmStorageAccess<T>> {
  const targetPath = join(packagePath, relativePath);
  let directoryChain: StableDirectoryIdentity[];
  try {
    directoryChain = await captureStableDirectoryChain(packagePath, targetPath);
    await boundary.beforeEpisodeStorageAccess?.({ operation, relativePath });
    await assertStableDirectoryChain(directoryChain);
    let result: T;
    try {
      result = await access(() => assertStableDirectoryChain(directoryChain));
    } catch (error) {
      await assertStableDirectoryChain(directoryChain);
      throw error;
    }
    await assertStableDirectoryChain(directoryChain);
    await boundary.afterEpisodeStorageAccess?.({ operation, relativePath });
    return {
      result,
      storageAuthority:
        episodeBgmArtifactStorageAuthorityFromChain(directoryChain),
    };
  } catch (error) {
    if (error instanceof StableDirectoryChainProblem) {
      throw new ProductionProblem(problem.code, problem.message, {
        cause: error,
      });
    }
    throw error;
  }
}

async function withStableEpisodeBgmStorage<T>(
  packagePath: string,
  relativePath: string,
  operation: "read" | "write",
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  problem: Readonly<EpisodeBgmStorageProblem>,
  access: (beforeCreate: () => Promise<void>) => Promise<T>,
): Promise<T> {
  return (
    await accessStableEpisodeBgmStorage(
      packagePath,
      relativePath,
      operation,
      boundary,
      problem,
      access,
    )
  ).result;
}

async function createOrVerifyEpisodeBgmStorageFile(
  packagePath: string,
  relativePath: string,
  contents: string | Buffer,
  maximumBytes: number,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
): Promise<CreatedFileIdentity> {
  return withStableEpisodeBgmStorage(
    packagePath,
    relativePath,
    "write",
    boundary,
    {
      code: "bgm.storage_invalid",
      message: "The Episode BGM storage changed while it was updated.",
    },
    (beforeCreate) =>
      atomicCreateOrVerifyFile(
        join(packagePath, relativePath),
        contents,
        maximumBytes,
        beforeCreate,
      ),
  );
}

async function createOrVerifyEpisodeBgmStorageFileWithAuthority(
  packagePath: string,
  relativePath: string,
  contents: string | Buffer,
  maximumBytes: number,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
): Promise<StableEpisodeBgmStorageAccess<CreatedFileIdentity>> {
  return accessStableEpisodeBgmStorage(
    packagePath,
    relativePath,
    "write",
    boundary,
    {
      code: "bgm.storage_invalid",
      message: "The Episode BGM storage changed while it was updated.",
    },
    (beforeCreate) =>
      atomicCreateOrVerifyFile(
        join(packagePath, relativePath),
        contents,
        maximumBytes,
        beforeCreate,
      ),
  );
}

async function createOrVerifyEpisodeBgmStorageFileFromSourceWithAuthority(
  packagePath: string,
  relativePath: string,
  sourcePath: string,
  source: Readonly<VerifiedBgmAudioFile>,
  maximumBytes: number,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  sourcePurpose: BgmAudioStorageWorkObservation["purpose"],
): Promise<StableEpisodeBgmStorageAccess<CreatedFileIdentity>> {
  const relativePathSegments = relativePath.split("/");
  const episodeId = relativePathSegments[1];
  if (
    relativePathSegments[0] !== "episodes" ||
    episodeId === undefined ||
    !/^episode_[A-Za-z0-9_-]{1,160}$/u.test(episodeId) ||
    relativePathSegments[2] !== "bgm"
  ) {
    throw new ProductionProblem(
      "bgm.storage_invalid",
      "The Episode BGM storage identity is invalid.",
    );
  }
  const stageDirectoryPath = join(
    packagePath,
    "episodes",
    episodeId,
    "bgm",
    bgmAudioStageDirectoryName,
  );
  let stageDirectoryChain: StableDirectoryIdentity[];
  try {
    stageDirectoryChain = await captureStableDirectoryChain(
      packagePath,
      join(stageDirectoryPath, ".storage-authority"),
    );
  } catch (error) {
    if (error instanceof StableDirectoryChainProblem) {
      throw new ProductionProblem(
        "bgm.storage_invalid",
        "The Episode BGM storage changed while it was updated.",
        { cause: error },
      );
    }
    throw error;
  }
  return accessStableEpisodeBgmStorage(
    packagePath,
    relativePath,
    "write",
    boundary,
    {
      code: "bgm.storage_invalid",
      message: "The Episode BGM storage changed while it was updated.",
    },
    async (beforeCreate) => {
      const assertStorageAuthority = async (): Promise<void> => {
        await beforeCreate();
        await assertStableDirectoryChain(stageDirectoryChain);
      };
      await assertStorageAuthority();
      const result = await atomicCreateOrVerifyBgmAudioFile(
        join(packagePath, relativePath),
        stageDirectoryPath,
        relativePath,
        sourcePath,
        source,
        maximumBytes,
        boundary,
        sourcePurpose,
        assertStorageAuthority,
      );
      await assertStorageAuthority();
      return result;
    },
  );
}

async function readEpisodeBgmStorageBytes(
  packagePath: string,
  relativePath: string,
  maximumBytes: number,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  problem: Readonly<EpisodeBgmStorageProblem>,
): Promise<Buffer> {
  return withStableEpisodeBgmStorage(
    packagePath,
    relativePath,
    "read",
    boundary,
    problem,
    () =>
      readBoundedRegularFileBytes(
        join(packagePath, relativePath),
        maximumBytes,
        {
          requireSingleLink: true,
        },
      ),
  );
}

async function inspectEpisodeBgmStorageAudioWithAuthority(
  packagePath: string,
  relativePath: string,
  maximumBytes: number,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
  problem: Readonly<EpisodeBgmStorageProblem>,
  purpose: BgmAudioStorageWorkObservation["purpose"],
): Promise<StableEpisodeBgmStorageAccess<VerifiedBgmAudioFile>> {
  return accessStableEpisodeBgmStorage(
    packagePath,
    relativePath,
    "read",
    boundary,
    problem,
    () =>
      inspectBgmAudioFile(join(packagePath, relativePath), maximumBytes, {
        purpose,
        boundary,
        requireSingleLink: true,
      }),
  );
}

function episodeBgmArtifactStorageAuthorityFromChain(
  captured: readonly StableDirectoryIdentity[],
): EpisodeBgmArtifactStorageAuthority {
  const directoryChain = Object.freeze(
    captured.map((identity) => Object.freeze({ ...identity })),
  );
  return Object.freeze({
    projectRootPath: directoryChain[0]!.path,
    directoryChain,
  });
}

async function verifyEpisodeBgmNarrationForRoughMix(
  packagePath: string,
  relativePath: string,
  expectedSha256: string,
  boundary: Readonly<ProjectStoreFileSystemBoundary>,
): Promise<EpisodeBgmArtifactStorageAuthority> {
  try {
    const verified = await inspectSourceStorageBgmAudioWithAuthority(
      packagePath,
      relativePath,
      maximumNarrationAudioBytes,
      boundary,
    );
    if (
      verified.result.byteLength === 0 ||
      verified.result.sha256 !== expectedSha256
    ) {
      throw new ProductionProblem(
        "bgm.input_changed",
        "The narration audio changed before BGM rendering.",
      );
    }
    return verified.storageAuthority;
  } catch (error) {
    if (
      error instanceof ProductionProblem &&
      error.code === "bgm.input_changed"
    ) {
      throw error;
    }
    throw new ProductionProblem(
      "bgm.input_changed",
      "The narration audio changed before BGM rendering.",
      { cause: error },
    );
  }
}

async function verifyEpisodeBgmTrackForRoughMix(
  packagePath: string,
  track: BgmTrackDocument,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<PreparedEpisodeBgmRoughMix["tracks"][number]> {
  const inputPath = join(packagePath, track.relativePath);
  try {
    const verifiedStorage = await inspectEpisodeBgmStorageAudioWithAuthority(
      packagePath,
      track.relativePath,
      maximumBgmAudioBytes,
      boundary,
      {
        code: "bgm.input_changed",
        message: "The selected BGM must be imported again before rendering.",
      },
      "staged_track",
    );
    const file = verifiedStorage.result;
    if (
      file.byteLength === 0 ||
      file.sha256 !== track.sha256 ||
      !hasExpectedAudioSignature(
        file.header,
        bgmExtensionForMediaType(track.mediaType),
      )
    ) {
      throw new ProductionProblem(
        "bgm.input_changed",
        "The selected BGM no longer matches its Beat Map identity.",
      );
    }
    return {
      artifactId: track.artifactId,
      inputPath,
      expectedByteLength: file.byteLength,
      expectedSha256: track.sha256,
      expectedMediaType: track.mediaType,
      expectedDurationFrames: track.durationFrames,
      expectedSampleRateHz: track.sampleRateHz,
      expectedChannels: track.channels,
      storageAuthority: verifiedStorage.storageAuthority,
    };
  } catch (error) {
    if (
      error instanceof ProductionProblem &&
      error.code === "bgm.input_changed"
    ) {
      throw error;
    }
    throw new ProductionProblem(
      "bgm.input_changed",
      "The selected BGM must be imported again before rendering.",
      { cause: error },
    );
  }
}

async function verifyEpisodeBgmRoughMixAuthority(
  packagePath: string,
  roughMix: NonNullable<
    NonNullable<ProjectManifest["episodes"][number]["bgm"]>["roughMix"]
  >,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<void> {
  let verified: StableEpisodeBgmStorageAccess<VerifiedBgmAudioFile>;
  try {
    verified = await inspectEpisodeBgmStorageAudioWithAuthority(
      packagePath,
      roughMix.relativePath,
      maximumBgmAudioBytes,
      boundary,
      {
        code: "bgm.storage_invalid",
        message: "The Episode BGM storage changed while it was read.",
      },
      "published_audio",
    );
  } catch (error) {
    if (
      error instanceof BoundedRegularFileProblem &&
      ["missing", "too_large"].includes(error.reason)
    ) {
      throw new ProductionProblem(
        "bgm.mix_invalid",
        "The saved rough mix is unavailable.",
        { cause: error, retryable: true },
      );
    }
    throw error;
  }
  if (verified.result.sha256 !== roughMix.sha256) {
    throw new ProductionProblem(
      "bgm.mix_invalid",
      "The saved rough mix no longer matches its checksum.",
      { retryable: true },
    );
  }
  assertPcmWaveMetadata(
    verified.result.header,
    verified.result.byteLength,
    roughMix,
  );
}

function isEpisodeBgmRoughMixInvalidProblem(
  error: unknown,
): error is ProductionProblem {
  return error instanceof ProductionProblem && error.code === "bgm.mix_invalid";
}

function isMissingEpisodeBgmRoughMixProblem(error: ProductionProblem): boolean {
  return (
    error.cause instanceof BoundedRegularFileProblem &&
    error.cause.reason === "missing"
  );
}

function shouldPreserveEpisodeBgmLifecycle(
  currentProjectRevision: string,
  analysisNode: DagStateNode | undefined,
  roughMixNode: DagStateNode | undefined,
  authority: DagEpisodeBgmAuthority | null,
  manifestDeclaredAuthority: boolean,
): boolean {
  if (authority === null && manifestDeclaredAuthority) {
    return false;
  }
  if (
    analysisNode !== undefined &&
    ["running", "waiting_for_user", "failed"].includes(analysisNode.status)
  ) {
    if (analysisNode.status !== "running") {
      return true;
    }
    const checkpoint = analysisNode.checkpoint as DagBgmAnalysisCheckpoint;
    const publishedAnalysisBelongsToAttempt =
      authority !== null &&
      currentProjectRevision !== checkpoint.baselineProjectRevision &&
      authority.analysis.output.sha256 !== checkpoint.baselineBeatMapSha256 &&
      sameBgmAnalysisInputHashes(
        analysisNode.inputHashes,
        authority.analysis.inputHashes,
      ) &&
      (checkpoint.baselineAnalysisInputHashes === null ||
        !sameBgmAnalysisInputHashes(
          analysisNode.inputHashes,
          checkpoint.baselineAnalysisInputHashes,
        ));
    if (!publishedAnalysisBelongsToAttempt) {
      return true;
    }
  }
  if (
    roughMixNode !== undefined &&
    ["running", "failed"].includes(roughMixNode.status)
  ) {
    if (
      roughMixNode.status === "failed" &&
      roughMixNode.version !== BGM_ROUGH_MIX_NODE_VERSION
    ) {
      return false;
    }
    if (roughMixNode.status !== "running") {
      return true;
    }
    const checkpoint = roughMixNode.checkpoint as DagBgmRoughMixCheckpoint;
    const publishedRoughMixBelongsToAttempt =
      authority?.roughMix !== null &&
      authority?.roughMix !== undefined &&
      currentProjectRevision !== checkpoint.baselineProjectRevision &&
      authority.roughMix.output.sha256 !== checkpoint.baselineRoughMixSha256 &&
      sameBgmRoughMixInputHashes(
        roughMixNode.inputHashes,
        authority.roughMix.inputHashes,
      );
    if (!publishedRoughMixBelongsToAttempt) {
      return true;
    }
  }
  return false;
}

function sameBgmAnalysisInputHashes(
  left: Readonly<Record<string, string>>,
  right: Readonly<DagBgmAnalysisInputHashes>,
): boolean {
  return (
    left.timeline_sha256 === right.timeline_sha256 &&
    left.narration_master_sha256 === right.narration_master_sha256 &&
    left.track_set_sha256 === right.track_set_sha256 &&
    left.analysis_version_sha256 === right.analysis_version_sha256
  );
}

function sameBgmRoughMixInputHashes(
  left: Readonly<Record<string, string>>,
  right: Readonly<DagBgmRoughMixInputHashes>,
): boolean {
  return (
    left.timeline_sha256 === right.timeline_sha256 &&
    left.narration_master_sha256 === right.narration_master_sha256 &&
    left.beat_map_sha256 === right.beat_map_sha256 &&
    left.mix_plan_sha256 === right.mix_plan_sha256
  );
}

async function readEpisodeBeatMap(
  packagePath: string,
  reference: ProjectManifest["episodes"][number],
  episodeDurationFrames: number,
  narrationMasterSha256: string,
  boundary: Readonly<ProjectStoreFileSystemBoundary> = {},
): Promise<BgmBeatMapDocument | null> {
  if (reference.bgm === undefined) {
    return null;
  }
  if (
    reference.bgm.beatMapPath !==
    `episodes/${reference.id}/bgm/beat-map.${reference.bgm.beatMapSha256}.json`
  ) {
    throw new ProductionProblem(
      "bgm.beat_map_invalid",
      "The Beat Map reference is invalid.",
    );
  }
  const bytes = await readEpisodeBgmStorageBytes(
    packagePath,
    reference.bgm.beatMapPath,
    maximumBeatMapBytes,
    boundary,
    {
      code: "bgm.beat_map_invalid",
      message: "The Beat Map storage changed while it was read.",
    },
  );
  if (sha256(bytes) !== reference.bgm.beatMapSha256) {
    throw new ProductionProblem(
      "bgm.beat_map_invalid",
      "The Beat Map no longer matches its checksum.",
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8")) as unknown;
  } catch (error) {
    throw new ProductionProblem(
      "bgm.beat_map_invalid",
      "The Beat Map file is invalid.",
      { cause: error },
    );
  }
  const beatMap = assertBgmBeatMapDocument(value, episodeDurationFrames);
  if (
    beatMap.episodeId !== reference.id ||
    beatMap.timelineSha256 !== reference.timelineSha256 ||
    beatMap.narrationMasterSha256 !== narrationMasterSha256 ||
    beatMap.tracks.some(
      ({ artifactId, relativePath, sha256 }) =>
        artifactId !== `artifact_bgm_${sha256}` ||
        !relativePath.startsWith(
          `episodes/${reference.id}/bgm/assets/${artifactId}.`,
        ),
    )
  ) {
    throw new ProductionProblem(
      "bgm.beat_map_invalid",
      "The Beat Map does not match its Episode authority.",
    );
  }
  return beatMap;
}

function serializeBgmBeatMap(value: BgmBeatMapDocument): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function assertPcmWaveMetadata(
  header: Buffer,
  totalByteLength: number,
  expected: {
    durationFrames: number;
    sampleRateHz: number;
    channels: number;
  },
): void {
  try {
    if (
      header.byteLength < 12 ||
      header.toString("ascii", 0, 4) !== "RIFF" ||
      header.toString("ascii", 8, 12) !== "WAVE" ||
      header.readUInt32LE(4) + 8 !== totalByteLength
    ) {
      throw new Error("Missing RIFF/WAVE signature.");
    }
    let offset = 12;
    let audioFormat: number | undefined;
    let channels: number | undefined;
    let sampleRateHz: number | undefined;
    let bitsPerSample: number | undefined;
    let blockAlign: number | undefined;
    let dataBytes: number | undefined;
    while (offset + 8 <= header.byteLength) {
      const id = header.toString("ascii", offset, offset + 4);
      const size = header.readUInt32LE(offset + 4);
      const payload = offset + 8;
      const paddedChunkEnd = payload + size + (size % 2);
      if (paddedChunkEnd > totalByteLength) {
        throw new Error("A WAV chunk exceeds the file boundary.");
      }
      if (id === "fmt " && size >= 16) {
        if (payload + 16 > header.byteLength) {
          throw new Error(
            "The WAV format metadata exceeds the header boundary.",
          );
        }
        audioFormat = header.readUInt16LE(payload);
        channels = header.readUInt16LE(payload + 2);
        sampleRateHz = header.readUInt32LE(payload + 4);
        blockAlign = header.readUInt16LE(payload + 12);
        bitsPerSample = header.readUInt16LE(payload + 14);
      } else if (id === "data") {
        dataBytes = size;
        break;
      }
      if (paddedChunkEnd > header.byteLength) {
        throw new Error("The WAV data metadata exceeds the bounded header.");
      }
      offset = paddedChunkEnd;
    }
    if (
      audioFormat !== 1 ||
      bitsPerSample !== 16 ||
      channels !== expected.channels ||
      sampleRateHz !== expected.sampleRateHz ||
      blockAlign !== channels * 2 ||
      dataBytes === undefined ||
      dataBytes % blockAlign !== 0
    ) {
      throw new Error("The rough mix PCM format does not match its metadata.");
    }
    const sampleFrames = dataBytes / blockAlign;
    if (sampleFrames * 30 !== expected.durationFrames * sampleRateHz) {
      throw new Error(
        "The rough mix duration does not match its frame authority.",
      );
    }
  } catch (error) {
    throw new ProductionProblem(
      "bgm.mix_invalid",
      "The rough mix WAV metadata is invalid.",
      { cause: error },
    );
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

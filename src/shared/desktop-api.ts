import type {
  PrimaryAspectRatio,
  ProjectSnapshot
} from "./production-contract";
import type {
  OpenCatalogProjectRequest,
  ProjectCatalogSnapshot,
} from "./project-catalog-contract";
import type {
  ProjectSourcesSnapshot,
  SourceAnalysisSnapshot
} from "./script-analysis-contract";
import type {
  NarrationPausesSeconds,
  NarrationPronunciationEntry,
} from "./narration-contract";
import type {
  NarrationVoiceCatalogSnapshot,
  SourceNarrationSnapshot,
} from "./narration-production-contract";
import type { PronunciationLexiconSnapshot } from "./pronunciation-lexicon-contract";
import type {
  CharacterDesignCatalogChange,
  CharacterDesignsSnapshot,
  CharacterIdentityInvalidationImpact,
  ManualCharacterDesignDraft,
} from "./character-design-contract";
import type { CharacterLibrarySnapshot } from "./character-library-contract";
import type {
  AgentTerminalCancelRequest,
  AgentTerminalInputRequest,
  AgentTerminalPublicEvent,
  AgentTerminalResizeRequest,
  AgentTerminalSessionProjection,
  StartAgentTerminalRequest
} from "./agent-terminal-contract";
import type {
  AgentSettingsSnapshot,
  CliInstallationProjection,
  UpdateAgentProfileRequest
} from "./agent-settings-contract";
import type {
  CliCapability,
  PutSecretRequest,
  RemoveSecretRequest,
  SecretStoreStatus,
  UpdateNarrationServiceRegionRequest,
  ImageGenerationBrowserSession
} from "./settings-contract";
import type {
  EpisodeTimelineReviewSnapshot,
  ProjectEpisodeIndexSnapshot,
  SaveEpisodeSubtitleInput,
} from "./episode-timeline-api";
import type { BgmMediaType, BgmTrackAnalysis } from "./bgm-contract";
import type {
  EpisodeStoryboardSnapshot,
  StoryboardShotPatch,
} from "./storyboard-api";
import type {
  CandidateImageBrowserModel,
  EpisodeCandidateImagesSnapshot,
} from "./candidate-image-api";
import type {
  CancelEpisodeRenderInput,
  EpisodeRenderSnapshot,
  EpisodeRenderTarget,
  StartEpisodeRenderInput,
} from "./render-api";
import type {
  EpisodeDeliverySnapshot,
  ExportEpisodeDeliveryInput,
} from "./delivery-api";

export type { PronunciationLexiconSnapshot } from "./pronunciation-lexicon-contract";
export type { NarrationVoiceCatalogSnapshot } from "./narration-production-contract";
export type {
  EpisodeTimelineReviewSnapshot,
  ProjectEpisodeIndexSnapshot,
  SaveEpisodeSubtitleInput,
} from "./episode-timeline-api";
export type {
  EpisodeStoryboardSnapshot,
  StoryboardShotPatch,
} from "./storyboard-api";
export type { EpisodeCandidateImagesSnapshot } from "./candidate-image-api";
export type { EpisodeRenderSnapshot } from "./render-api";
export type { EpisodeDeliverySnapshot } from "./delivery-api";
export type {
  OpenCatalogProjectRequest,
  ProjectCatalogSnapshot,
} from "./project-catalog-contract";

export const desktopChannels = {
  chooseCreateDirectory: "project.choose-create-directory",
  createProject: "project.create",
  chooseAndOpenProject: "project.choose-and-open",
  projectCatalog: "project.catalog",
  projectCatalogOpen: "project.catalog-open",
  closeProject: "project.close",
  chooseAndImportSourceScript: "source.choose-and-import",
  chooseAndReplaceSourceScript: "source.choose-and-replace",
  sourceNarrationSave: "source.narration-save",
  projectEpisodeIndex: "project.episode-index",
  episodeTimelineReview: "episode.timeline-review",
  sourceEpisodeTimelinesRun: "source.episode-timelines-run",
  episodeSubtitleSave: "episode.subtitle-save",
  episodeBgm: "episode.bgm",
  episodeBgmDefaultEnsure: "episode.bgm.default-ensure",
  chooseAndImportEpisodeBgm: "episode.bgm.choose-and-import",
  episodeBgmPlanSave: "episode.bgm.plan-save",
  episodeBgmRoughMixGenerate: "episode.bgm.rough-mix-generate",
  episodeBgmNarrationLedGenerate: "episode.bgm.narration-led-generate",
  episodeBgmAudio: "episode.bgm.audio",
  episodeBgmAudioRelease: "episode.bgm.audio-release",
  episodeStoryboard: "episode.storyboard",
  episodeStoryboardGenerate: "episode.storyboard.generate",
  episodeStoryboardShotSave: "episode.storyboard.shot-save",
  episodeStoryboardShotRetry: "episode.storyboard.shot-retry",
  episodeStoryboardApprove: "episode.storyboard.approve",
  episodeCandidateImages: "episode.candidate-images",
  episodeCandidateImageModelUpdate: "episode.candidate-images.model-update",
  episodeCandidateImagePromptsCompile:
    "episode.candidate-images.prompts-compile",
  episodeCandidateImageBrowserOpen: "episode.candidate-images.browser-open",
  episodeCandidateImagesGenerate: "episode.candidate-images.generate",
  episodeCandidateImagesStop: "episode.candidate-images.stop",
  episodeCandidateImagesContinue: "episode.candidate-images.continue",
  episodeCandidateImageShotRetry: "episode.candidate-images.shot-retry",
  episodeCandidateImageShotRegenerate:
    "episode.candidate-images.shot-regenerate",
  episodeCandidateImageSelect: "episode.candidate-images.select",
  episodeCandidateImagePreview: "episode.candidate-images.preview",
  episodeCandidateImagePreviewRelease:
    "episode.candidate-images.preview-release",
  episodeRender: "episode.render",
  episodeRenderStart: "episode.render.start",
  episodeRenderCancel: "episode.render.cancel",
  episodeRenderVideo: "episode.render.video",
  episodeRenderReveal: "episode.render.reveal",
  episodeRenderVideoRelease: "episode.render.video-release",
  episodeDelivery: "episode.delivery",
  episodeDeliveryExport: "episode.delivery.export",
  sourceNarration: "source.narration",
  sourceNarrationPreviewAudio: "source.narration-preview-audio",
  sourceNarrationDraftAudio: "source.narration-draft-audio",
  sourceNarrationAudioRelease: "source.narration-audio-release",
  sourceNarrationPreview: "source.narration-preview",
  sourceNarrationGenerate: "source.narration-generate",
  sourceNarrationCancel: "source.narration-cancel",
  sourceNarrationRetime: "source.narration-retime",
  sourceNarrationLock: "source.narration-lock",
  sourceNarrationMasterInvalidate: "source.narration-master-invalidate",
  projectNarrationVoiceCatalog: "project.narration-voice-catalog",
  projectNarrationVoiceGenderAssign:
    "project.narration-voice-gender-assign",
  projectNarrationVoicePreview: "project.narration-voice-preview",
  projectPronunciationLexicon: "project.pronunciation-lexicon",
  projectPronunciationLexiconSave: "project.pronunciation-lexicon-save",
  projectSources: "source.project-list",
  sourceAnalysis: "source.analysis",
  sourceAnalysisRun: "source.analysis-run",
  sourceAnalysisCancel: "source.analysis-cancel",
  sourceCharacterDesigns: "source.character-designs",
  sourceCharacterDesignsRun: "source.character-designs-run",
  sourceCharacterDesignsManualCreate: "source.character-designs-manual-create",
  sourceCharacterDesignsChange: "source.character-designs-change",
  characterLibrary: "characters.library",
  chooseCharacterLibraryDirectory: "characters.library.choose-directory",
  openCharacterLibrary: "characters.library.open",
  characterLibraryPublish: "characters.library.publish",
  characterLibraryRename: "characters.library.rename",
  characterLibraryImport: "characters.library.import",
  chooseAndImportCharacterReference: "source.character-reference-import",
  sourceCharacterReferenceGenerate: "source.character-reference-generate",
  sourceCharacterReferenceContinue: "source.character-reference-continue",
  sourceCharacterReferenceAbandon: "source.character-reference-abandon",
  characterReferenceImage: "source.character-reference-image",
  productionEvent: "engine.production-event",
  engineProblem: "engine.problem",
  retryEngineRecovery: "engine.retry-recovery",
  secretStatus: "settings.secret-status",
  putSecret: "settings.secret-put",
  removeSecret: "settings.secret-remove",
  updateNarrationServiceRegion: "settings.narration-service-region-update",
  imageGenerationBrowserOpen: "settings.image-generation-browser-open",
  discoverCliCapabilities: "settings.cli-discover",
  agentTerminalStart: "agent.terminal-start",
  agentTerminalInput: "agent.terminal-input",
  agentTerminalResize: "agent.terminal-resize",
  agentTerminalCancel: "agent.terminal-cancel",
  agentTerminalEvent: "agent.terminal-event",
  agentSettings: "agent.settings",
  agentProfileUpdate: "agent.profile-update",
  chooseCustomCliInstallation: "agent.choose-custom-cli"
} as const;

export interface DesktopProblem {
  code: string;
  retryable?: boolean;
}

export type DesktopResult<T> =
  | { ok: true; value: T; notice?: DesktopProblem }
  | { ok: false; problem: DesktopProblem };

export interface CreateProjectRequest {
  title: string;
  primaryAspectRatio: PrimaryAspectRatio;
  stylePrefix?: string;
}

export interface ImportSourceScriptRequest {
  expectedProjectRevision: string;
}

export interface ReplaceSourceScriptRequest {
  sourceId: string;
  expectedSourceSha256: string;
  confirmLockedMasterInvalidation?: boolean;
}

export interface SaveSourceNarrationRequest {
  sourceId: string;
  narrationText: string;
  expectedProjectRevision: string;
  expectedSourceSha256: string;
  confirmLockedMasterInvalidation?: boolean;
}

export interface EpisodeTimelineReviewRequest {
  episodeId: string;
}

export interface EpisodeBgmRequest {
  episodeId: string;
}

export interface ImportEpisodeBgmRequest extends EpisodeBgmRequest {
  expectedProjectRevision: string;
  expectedTimelineRevision: number;
}

export interface EpisodeBgmWorkspaceTrack extends BgmTrackAnalysis {
  trackId: string;
  originalFilename: string;
  mediaType: BgmMediaType;
}

export interface EpisodeBgmWorkspaceClip {
  id: string;
  trackId: string;
  timelineStartFrame: number;
  timelineEndFrame: number;
  sourceStartFrame: number;
  sourceEndFrame: number;
  gainDb: number;
  loop: boolean;
  fadeInFrames?: number;
  fadeOutFrames?: number;
}

export interface EpisodeBgmMixPlan {
  snapToleranceFrames: number;
  ducking: {
    enabled: true;
    targetGainDb: number;
    attackFrames: number;
    releaseFrames: number;
  };
  clips: EpisodeBgmWorkspaceClip[];
}

export interface EpisodeBgmWorkspaceSnapshot {
  projectRevision: string;
  timelineRevision: number;
  episodeId: string;
  status: "empty" | "selected" | "ready";
  fps: 30;
  snapToleranceFrames: number;
  ducking: EpisodeBgmMixPlan["ducking"];
  tracks: EpisodeBgmWorkspaceTrack[];
  clips: EpisodeBgmWorkspaceClip[];
  roughMix: null | {
    mediaType: "audio/wav";
    durationFrames: number;
    sampleRateHz: number;
    channels: number;
    integratedLoudnessLufs: number;
  };
  problem: null | { code: string; retryable: boolean };
}

export interface SaveEpisodeBgmPlanRequest extends ImportEpisodeBgmRequest {
  plan: EpisodeBgmMixPlan;
}

export interface GenerateEpisodeBgmRoughMixRequest
  extends ImportEpisodeBgmRequest {
  snapToleranceFrames: number;
}

export interface GenerateNarrationLedEpisodeBeatMapRequest
  extends ImportEpisodeBgmRequest {}

export interface EpisodeBgmAudioRequest extends ImportEpisodeBgmRequest {
  target: { kind: "track"; trackId: string } | { kind: "rough_mix" };
}

export interface EpisodeBgmAudio {
  mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
  playbackUrl: string;
  byteLength: number;
}

export interface ReleaseEpisodeBgmAudioRequest {
  playbackUrl: string;
}

export interface EpisodeStoryboardRequest {
  episodeId: string;
}

export interface GenerateEpisodeStoryboardRequest
  extends EpisodeStoryboardRequest {
  expectedProjectRevision: string;
  expectedTimelineRevision: number;
  approvalMode?: "automatic" | "manual";
}

export interface SaveEpisodeStoryboardShotRequest
  extends EpisodeStoryboardRequest {
  shotId: string;
  expectedProjectRevision: string;
  expectedStoryboardRevision: number;
  patch: StoryboardShotPatch;
}

export interface UpdateEpisodeCandidateImageModelRequest
  extends EpisodeCandidateImagesRequest {
  expectedProjectRevision: string;
  model: CandidateImageBrowserModel;
}

export interface RetryEpisodeStoryboardShotRequest
  extends EpisodeStoryboardRequest {
  shotId: string;
  expectedProjectRevision: string;
  expectedStoryboardRevision: number;
}

export interface ApproveEpisodeStoryboardRequest
  extends EpisodeStoryboardRequest {
  expectedProjectRevision: string;
  expectedStoryboardRevision: number;
}

export interface EpisodeCandidateImagesRequest {
  episodeId: string;
}

export interface CompileEpisodeCandidateImagePromptsRequest
  extends EpisodeCandidateImagesRequest {
  expectedProjectRevision: string;
}

export interface GenerateEpisodeCandidateImagesRequest
  extends EpisodeCandidateImagesRequest {
  expectedProjectRevision: string;
  expectedPromptManifestRevision: number;
}

export type StopEpisodeCandidateImagesRequest = EpisodeCandidateImagesRequest;

export interface RetryEpisodeCandidateImageShotRequest
  extends GenerateEpisodeCandidateImagesRequest {
  shotId: string;
}

export type RegenerateEpisodeCandidateImageShotRequest =
  RetryEpisodeCandidateImageShotRequest;

export interface SelectEpisodeCandidateImageRequest
  extends EpisodeCandidateImagesRequest {
  shotId: string;
  generationInputSha256: string;
  candidateId: string;
  candidateOrdinal: 1 | 2 | 3 | 4;
  candidateArtifactSha256: string;
  expectedProjectRevision: string;
  expectedCandidateManifestRevision: number;
  expectedSelectionManifestRevision: number;
}

export interface EpisodeCandidateImagePreviewRequest
  extends EpisodeCandidateImagesRequest {
  shotId: string;
  candidateId: string;
  expectedProjectRevision: string;
  expectedCandidateManifestRevision: number;
  expectedCandidateSha256: string;
}

export interface EpisodeCandidateImagePreviewHandle {
  mediaUrl: string;
  mediaType: "image/png" | "image/jpeg" | "image/webp";
  byteLength: number;
}

export interface ReleaseEpisodeCandidateImagePreviewRequest {
  mediaUrl: string;
}

export interface EpisodeRenderRequest {
  episodeId: string;
}

export type StartEpisodeRenderRequest = StartEpisodeRenderInput;

export type CancelEpisodeRenderRequest = CancelEpisodeRenderInput;

export interface EpisodeRenderVideoRequest extends EpisodeRenderRequest {
  kind: EpisodeRenderTarget;
  expectedProjectRevision: string;
  expectedTimelineRevision: number;
  expectedSha256: string;
}

export interface EpisodeRenderVideoHandle {
  mediaUrl: string;
  mediaType: "video/mp4";
  byteLength: number;
}

export interface ReleaseEpisodeRenderVideoRequest {
  mediaUrl: string;
}

export interface EpisodeDeliveryRequest {
  episodeId: string;
}

export type ExportEpisodeDeliveryRequest = Omit<
  ExportEpisodeDeliveryInput,
  "expectedRenderManifestRevision"
>;

export interface RunEpisodeTimelinesRequest {
  sourceId: string;
  expectedProjectRevision: string;
  expectedSourceSha256: string;
}

export interface SourceAnalysisRequest {
  sourceId: string;
}

export interface RunSourceAnalysisRequest extends SourceAnalysisRequest {
  expectedSourceSha256: string;
  confirmLockedMasterInvalidation?: boolean;
  intent?:
    | { kind: "start" }
    | { kind: "resume"; expectedRunId: string }
    | { kind: "retry"; expectedRunId: string };
}

export interface RunSourceAnalysisResult {
  snapshot: SourceAnalysisSnapshot;
  resultDisposition: "generated" | "reused" | "resumed";
}

export interface CancelSourceAnalysisRequest extends SourceAnalysisRequest {
  expectedRunId: string;
}

export interface CharacterDesignsRequest {
  sourceId: string;
}

export interface RunCharacterDesignsRequest extends CharacterDesignsRequest {
  expectedSourceSha256: string;
}

export interface CreateManualCharacterDesignsRequest
  extends CharacterDesignsRequest {
  expectedProjectRevision: string;
  draft: ManualCharacterDesignDraft;
}

export interface ChangeCharacterDesignsRequest
  extends CharacterDesignsRequest {
  expectedProjectRevision: string;
  expectedCatalogRevision: number;
  change: CharacterDesignCatalogChange;
}

export interface CharacterReferenceGenerationRequest
  extends CharacterDesignsRequest {
  characterDesignId: string;
  expectedProjectRevision: string;
  expectedCatalogRevision: number;
}

export interface ImportCharacterReferenceRequest
  extends CharacterReferenceGenerationRequest {}

export interface PublishCharacterLibraryEntryRequest
  extends CharacterDesignsRequest {
  characterDesignId: string;
  /** Optional human-facing Library entry name; paths never cross this boundary. */
  name?: string;
}

export interface RenameCharacterLibraryEntryRequest {
  entryId: string;
  name: string;
}

export interface ImportCharacterLibraryEntryRequest
  extends CharacterDesignsRequest {
  entryId: string;
}

export interface CharacterReferenceImageRequest
  extends CharacterDesignsRequest {
  characterDesignId: string;
  referenceId: string;
}

export interface CharacterReferenceImage {
  mediaType: "image/jpeg" | "image/png" | "image/webp";
  imageBytes: Uint8Array;
}

export interface CharacterDesignDesktopMutationResult {
  snapshot: CharacterDesignsSnapshot;
  invalidation: CharacterIdentityInvalidationImpact;
}

export interface SourceNarrationRequest {
  sourceId: string;
}

export interface AssignNarrationVoiceGenderRequest {
  voiceId: string;
  gender: "male" | "female";
}

export interface NarrationVoicePreviewRequest {
  voiceId: string;
}

export interface NarrationVoicePreviewAudio {
  voiceId: string;
  mediaType: "audio/mpeg";
  playbackUrl: string;
  byteLength: number;
  durationMilliseconds: number;
}

export interface NarrationDraftAudioRequest extends SourceNarrationRequest {
  generationId: string;
}

export interface RetimeNarrationDraftRequest extends SourceNarrationRequest {
  expectedGenerationId: string;
  speedRatio: number;
}

export interface NarrationGenerationDesktopRequest
  extends SourceNarrationRequest {
  expectedSourceSha256: string;
  voice: {
    id: string;
    gender: "male" | "female";
  };
  preferredCharactersPerMinute: number;
  pausesSeconds: NarrationPausesSeconds;
  pronunciationDictionary?: NarrationPronunciationEntry[];
}

export interface GenerateNarrationRequest
  extends NarrationGenerationDesktopRequest {
  confirmLockedMasterInvalidation: boolean;
  confirmedUncertainGenerationId?: string;
}

export interface LockNarrationRequest extends SourceNarrationRequest {
  expectedGenerationId: string;
}

export interface InvalidateNarrationMasterRequest
  extends SourceNarrationRequest {
  expectedProjectRevision: string;
}

export interface NarrationPreviewAudio {
  mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
  audioBytes: Uint8Array;
}

export interface NarrationDraftAudio {
  mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
  playbackUrl: string;
  byteLength: number;
}

export interface ReleaseNarrationAudioRequest {
  playbackUrl: string;
}

export interface SavePronunciationLexiconRequest {
  expectedProjectRevision: string;
  entries: NarrationPronunciationEntry[];
}

export type ScriptAnalysisProgressPhase =
  | "preparing"
  | "cache_check"
  | "agent"
  | "validating"
  | "saving";

export interface DesktopProductionEvent {
  cursor: number;
  type: string;
  projectId: string;
  occurredAt: string;
  sourceId?: string;
  episodeId?: string;
  deliveryId?: string;
  operationId?: string;
  runId?: string;
  phase?: ScriptAnalysisProgressPhase;
}

export interface StaticComicDesktopApi {
  bridgeVersion: 1;
  chooseCreateDirectory(): Promise<DesktopResult<string | null>>;
  createProject(
    request: CreateProjectRequest
  ): Promise<DesktopResult<ProjectSnapshot>>;
  chooseAndOpenProject(): Promise<DesktopResult<ProjectSnapshot | null>>;
  getProjectCatalog(): Promise<DesktopResult<ProjectCatalogSnapshot>>;
  openCatalogProject(
    request: OpenCatalogProjectRequest
  ): Promise<DesktopResult<ProjectSnapshot>>;
  closeProject(): Promise<DesktopResult<null>>;
  chooseAndImportSourceScript(
    request: ImportSourceScriptRequest
  ): Promise<DesktopResult<ProjectSourcesSnapshot | null>>;
  chooseAndReplaceSourceScript(
    request: ReplaceSourceScriptRequest
  ): Promise<DesktopResult<ProjectSourcesSnapshot | null>>;
  saveSourceNarration(
    request: SaveSourceNarrationRequest
  ): Promise<DesktopResult<ProjectSourcesSnapshot>>;
  getProjectEpisodeIndex(): Promise<DesktopResult<ProjectEpisodeIndexSnapshot>>;
  getEpisodeTimelineReview(
    request: EpisodeTimelineReviewRequest
  ): Promise<DesktopResult<EpisodeTimelineReviewSnapshot>>;
  runEpisodeTimelines(
    request: RunEpisodeTimelinesRequest
  ): Promise<DesktopResult<ProjectEpisodeIndexSnapshot>>;
  saveEpisodeSubtitle(
    request: SaveEpisodeSubtitleInput
  ): Promise<DesktopResult<EpisodeTimelineReviewSnapshot>>;
  getEpisodeBgm(
    request: EpisodeBgmRequest
  ): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot>>;
  ensureEpisodeDefaultBgm(
    request: ImportEpisodeBgmRequest
  ): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot>>;
  chooseAndImportEpisodeBgm(
    request: ImportEpisodeBgmRequest
  ): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot | null>>;
  saveEpisodeBgmPlan(
    request: SaveEpisodeBgmPlanRequest
  ): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot>>;
  generateEpisodeBgmRoughMix(
    request: GenerateEpisodeBgmRoughMixRequest
  ): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot>>;
  generateNarrationLedEpisodeBeatMap(
    request: GenerateNarrationLedEpisodeBeatMapRequest
  ): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot>>;
  getEpisodeBgmAudio(
    request: EpisodeBgmAudioRequest
  ): Promise<DesktopResult<EpisodeBgmAudio>>;
  releaseEpisodeBgmAudio(
    request: ReleaseEpisodeBgmAudioRequest
  ): Promise<DesktopResult<null>>;
  getEpisodeStoryboard(
    request: EpisodeStoryboardRequest
  ): Promise<DesktopResult<EpisodeStoryboardSnapshot>>;
  generateEpisodeStoryboard(
    request: GenerateEpisodeStoryboardRequest
  ): Promise<DesktopResult<EpisodeStoryboardSnapshot>>;
  saveEpisodeStoryboardShot(
    request: SaveEpisodeStoryboardShotRequest
  ): Promise<DesktopResult<EpisodeStoryboardSnapshot>>;
  retryEpisodeStoryboardShot(
    request: RetryEpisodeStoryboardShotRequest
  ): Promise<DesktopResult<EpisodeStoryboardSnapshot>>;
  approveEpisodeStoryboard(
    request: ApproveEpisodeStoryboardRequest
  ): Promise<DesktopResult<EpisodeStoryboardSnapshot>>;
  getEpisodeCandidateImages(
    request: EpisodeCandidateImagesRequest
  ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>>;
  updateEpisodeCandidateImageModel(
    request: UpdateEpisodeCandidateImageModelRequest
  ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>>;
  compileEpisodeCandidateImagePrompts(
    request: CompileEpisodeCandidateImagePromptsRequest
  ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>>;
  openEpisodeCandidateImageBrowser(
    request: GenerateEpisodeCandidateImagesRequest
  ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>>;
  generateEpisodeCandidateImages(
    request: GenerateEpisodeCandidateImagesRequest
  ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>>;
  stopEpisodeCandidateImages(
    request: StopEpisodeCandidateImagesRequest
  ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>>;
  continueEpisodeCandidateImages(
    request: GenerateEpisodeCandidateImagesRequest
  ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>>;
  retryEpisodeCandidateImageShot(
    request: RetryEpisodeCandidateImageShotRequest
  ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>>;
  regenerateEpisodeCandidateImageShot(
    request: RegenerateEpisodeCandidateImageShotRequest
  ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>>;
  selectEpisodeCandidateImage(
    request: SelectEpisodeCandidateImageRequest
  ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>>;
  getEpisodeCandidateImagePreview(
    request: EpisodeCandidateImagePreviewRequest
  ): Promise<DesktopResult<EpisodeCandidateImagePreviewHandle>>;
  releaseEpisodeCandidateImagePreview(
    request: ReleaseEpisodeCandidateImagePreviewRequest
  ): Promise<DesktopResult<null>>;
  getEpisodeRender(
    request: EpisodeRenderRequest
  ): Promise<DesktopResult<EpisodeRenderSnapshot>>;
  startEpisodeRender(
    request: StartEpisodeRenderRequest
  ): Promise<DesktopResult<EpisodeRenderSnapshot>>;
  cancelEpisodeRender(
    request: CancelEpisodeRenderRequest
  ): Promise<DesktopResult<EpisodeRenderSnapshot>>;
  getEpisodeRenderVideo(
    request: EpisodeRenderVideoRequest
  ): Promise<DesktopResult<EpisodeRenderVideoHandle>>;
  revealEpisodeRenderVideo(
    request: EpisodeRenderVideoRequest
  ): Promise<DesktopResult<null>>;
  releaseEpisodeRenderVideo(
    request: ReleaseEpisodeRenderVideoRequest
  ): Promise<DesktopResult<null>>;
  getEpisodeDelivery(
    request: EpisodeDeliveryRequest
  ): Promise<DesktopResult<EpisodeDeliverySnapshot>>;
  exportEpisodeDelivery(
    request: ExportEpisodeDeliveryRequest
  ): Promise<DesktopResult<EpisodeDeliverySnapshot>>;
  getSourceNarration(
    request: SourceNarrationRequest
  ): Promise<DesktopResult<SourceNarrationSnapshot>>;
  getNarrationVoiceCatalog(): Promise<
    DesktopResult<NarrationVoiceCatalogSnapshot>
  >;
  assignNarrationVoiceGender(
    request: AssignNarrationVoiceGenderRequest
  ): Promise<DesktopResult<NarrationVoiceCatalogSnapshot>>;
  getNarrationVoicePreview(
    request: NarrationVoicePreviewRequest
  ): Promise<DesktopResult<NarrationVoicePreviewAudio>>;
  getNarrationPreviewAudio(
    request: SourceNarrationRequest
  ): Promise<DesktopResult<NarrationPreviewAudio>>;
  getNarrationDraftAudio(
    request: NarrationDraftAudioRequest
  ): Promise<DesktopResult<NarrationDraftAudio>>;
  releaseNarrationAudio(
    request: ReleaseNarrationAudioRequest
  ): Promise<DesktopResult<null>>;
  getPronunciationLexicon(): Promise<
    DesktopResult<PronunciationLexiconSnapshot>
  >;
  savePronunciationLexicon(
    request: SavePronunciationLexiconRequest
  ): Promise<DesktopResult<PronunciationLexiconSnapshot>>;
  previewNarration(
    request: NarrationGenerationDesktopRequest
  ): Promise<DesktopResult<SourceNarrationSnapshot>>;
  generateNarration(
    request: GenerateNarrationRequest
  ): Promise<DesktopResult<SourceNarrationSnapshot>>;
  cancelNarration(
    request: SourceNarrationRequest
  ): Promise<DesktopResult<SourceNarrationSnapshot>>;
  retimeNarrationDraft(
    request: RetimeNarrationDraftRequest
  ): Promise<DesktopResult<SourceNarrationSnapshot>>;
  lockNarration(
    request: LockNarrationRequest
  ): Promise<DesktopResult<SourceNarrationSnapshot>>;
  invalidateNarrationMaster(
    request: InvalidateNarrationMasterRequest
  ): Promise<DesktopResult<SourceNarrationSnapshot>>;
  getProjectSources(): Promise<DesktopResult<ProjectSourcesSnapshot>>;
  getSourceAnalysis(
    request: SourceAnalysisRequest
  ): Promise<DesktopResult<SourceAnalysisSnapshot>>;
  runSourceAnalysis(
    request: RunSourceAnalysisRequest
  ): Promise<DesktopResult<RunSourceAnalysisResult>>;
  cancelSourceAnalysis(
    request: CancelSourceAnalysisRequest
  ): Promise<DesktopResult<SourceAnalysisSnapshot>>;
  getCharacterDesigns(
    request: CharacterDesignsRequest
  ): Promise<DesktopResult<CharacterDesignsSnapshot>>;
  runCharacterDesigns(
    request: RunCharacterDesignsRequest
  ): Promise<DesktopResult<CharacterDesignsSnapshot>>;
  createManualCharacterDesigns(
    request: CreateManualCharacterDesignsRequest
  ): Promise<DesktopResult<CharacterDesignDesktopMutationResult>>;
  changeCharacterDesigns(
    request: ChangeCharacterDesignsRequest
  ): Promise<DesktopResult<CharacterDesignDesktopMutationResult>>;
  getCharacterLibrary(): Promise<DesktopResult<CharacterLibrarySnapshot>>;
  chooseCharacterLibraryDirectory(): Promise<
    DesktopResult<CharacterLibrarySnapshot | null>
  >;
  openCharacterLibrary(): Promise<DesktopResult<null>>;
  publishCharacterLibraryEntry(
    request: PublishCharacterLibraryEntryRequest
  ): Promise<DesktopResult<CharacterLibrarySnapshot>>;
  renameCharacterLibraryEntry(
    request: RenameCharacterLibraryEntryRequest
  ): Promise<DesktopResult<CharacterLibrarySnapshot>>;
  importCharacterLibraryEntry(
    request: ImportCharacterLibraryEntryRequest
  ): Promise<DesktopResult<CharacterDesignDesktopMutationResult>>;
  chooseAndImportCharacterReference(
    request: ImportCharacterReferenceRequest
  ): Promise<DesktopResult<CharacterDesignDesktopMutationResult | null>>;
  generateCharacterReference(
    request: CharacterReferenceGenerationRequest
  ): Promise<DesktopResult<CharacterDesignsSnapshot>>;
  continueCharacterReference(
    request: CharacterReferenceGenerationRequest
  ): Promise<DesktopResult<CharacterDesignsSnapshot>>;
  abandonCharacterReference(
    request: CharacterReferenceGenerationRequest
  ): Promise<DesktopResult<CharacterDesignsSnapshot>>;
  getCharacterReferenceImage(
    request: CharacterReferenceImageRequest
  ): Promise<DesktopResult<CharacterReferenceImage>>;
  onProductionEvent(
    listener: (event: DesktopProductionEvent) => void
  ): () => void;
  retryEngineRecovery(): Promise<DesktopResult<ProjectSnapshot | null>>;
  onEngineProblem(listener: (problem: DesktopProblem) => void): () => void;
  getSecretStatus(): Promise<DesktopResult<SecretStoreStatus>>;
  putSecret(request: PutSecretRequest): Promise<DesktopResult<SecretStoreStatus>>;
  removeSecret(
    request: RemoveSecretRequest
  ): Promise<DesktopResult<SecretStoreStatus>>;
  updateNarrationServiceRegion(
    request: UpdateNarrationServiceRegionRequest
  ): Promise<DesktopResult<SecretStoreStatus>>;
  openImageGenerationBrowserSession(): Promise<
    DesktopResult<ImageGenerationBrowserSession>
  >;
  discoverCliCapabilities(): Promise<DesktopResult<CliCapability[]>>;
  startAgentTerminal(
    request: StartAgentTerminalRequest
  ): Promise<DesktopResult<AgentTerminalSessionProjection>>;
  sendAgentTerminalInput(
    request: AgentTerminalInputRequest
  ): Promise<DesktopResult<null>>;
  resizeAgentTerminal(
    request: AgentTerminalResizeRequest
  ): Promise<DesktopResult<null>>;
  cancelAgentTerminal(
    request: AgentTerminalCancelRequest
  ): Promise<DesktopResult<null>>;
  onAgentTerminalEvent(
    listener: (event: AgentTerminalPublicEvent) => void
  ): () => void;
  getAgentSettings(): Promise<DesktopResult<AgentSettingsSnapshot>>;
  updateAgentProfile(
    request: UpdateAgentProfileRequest
  ): Promise<DesktopResult<AgentSettingsSnapshot>>;
  chooseCustomCliInstallation(): Promise<
    DesktopResult<CliInstallationProjection | null>
  >;
}

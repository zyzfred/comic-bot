import type {
  PrimaryAspectRatio,
  ProjectSnapshot,
} from "../shared/production-contract";
import type {
  AgentProfile,
  AgentProfilesSnapshot,
  ProjectSkill,
} from "../shared/agent-profile-contract";
import type {
  ProjectSourcesSnapshot,
  SourceAnalysisSnapshot,
} from "../shared/script-analysis-contract";
import type {
  NarrationPausesSeconds,
  NarrationPronunciationEntry,
} from "../shared/narration-contract";
import type {
  NarrationVoiceCatalogSnapshot,
  NarrationVoicePreviewReference,
  SourceNarrationSnapshot,
} from "../shared/narration-production-contract";
import type { PronunciationLexiconSnapshot } from "../shared/pronunciation-lexicon-contract";
import type {
  CharacterDesignCatalogChange,
  CharacterDesignsSnapshot,
  CharacterIdentityInvalidationImpact,
  ManualCharacterDesignDraft,
} from "../shared/character-design-contract";
import type {
  EpisodeTimelineReviewSnapshot,
  ProjectEpisodeIndexSnapshot,
  SaveEpisodeSubtitleInput,
} from "../shared/episode-timeline-api";
import type {
  BgmMediaType,
  EpisodeBgmWorkspaceSnapshot,
} from "../shared/bgm-contract";
import type { BgmBeatMapDocument } from "../shared/bgm-contract";
import type {
  EpisodeStoryboardSnapshot,
  StoryboardImageModel,
  StoryboardShotPatch,
} from "../shared/storyboard-api";
import type { EpisodeCandidateImagesSnapshot } from "../shared/candidate-image-api";
import type { CandidateImageMediaType } from "../shared/candidate-image-contract";
import type {
  CancelEpisodeRenderInput,
  EpisodeRenderMediaReference,
  EpisodeRenderSnapshot,
  StartEpisodeRenderInput,
} from "../shared/render-api";
import type {
  EpisodeDeliverySnapshot,
  ExportEpisodeDeliveryInput,
} from "../shared/delivery-api";

export type {
  EpisodeRenderMediaReference,
  EpisodeRenderSnapshot,
  EpisodeRenderTarget,
} from "../shared/render-api";

export type { EpisodeDeliverySnapshot } from "../shared/delivery-api";

export type {
  AgentProfilesSnapshot,
  AgentProfile,
  ProjectSkill,
} from "../shared/agent-profile-contract";

export type {
  PrimaryAspectRatio,
  ProjectProjection,
  ProjectSnapshot,
} from "../shared/production-contract";

export type {
  ProjectSourcesSnapshot,
  SourceAnalysisSnapshot,
  SourceScriptProjection,
} from "../shared/script-analysis-contract";

export type ProductionRunInput =
  | {
      target: { kind: "script_analysis"; sourceId: string };
      expectedProjectRevision?: string;
      expectedSourceSha256: string;
      confirmLockedMasterInvalidation?: boolean;
      intent?:
        | { kind: "start" }
        | { kind: "resume"; expectedRunId: string }
        | { kind: "retry"; expectedRunId: string };
    }
  | {
      target: {
        kind: "character_designs" | "episode_timelines";
        sourceId: string;
      };
      expectedProjectRevision?: string;
      expectedSourceSha256: string;
      confirmLockedMasterInvalidation?: boolean;
      intent?: never;
    }
  | {
      target: { kind: "storyboard"; episodeId: string };
      expectedProjectRevision: string;
      expectedTimelineRevision: number;
      approvalMode?: "automatic" | "manual";
    }
  | {
      target: { kind: "candidate_images"; episodeId: string };
      expectedProjectRevision: string;
      expectedPromptManifestRevision: number;
    };

export type ProductionCommand =
  | {
      type: "project.create";
      commandId: string;
      input: {
        packagePath: string;
        title: string;
        primaryAspectRatio: PrimaryAspectRatio;
        stylePrefix?: string;
      };
    }
  | {
      type: "project.open";
      commandId: string;
      input: {
        packagePath: string;
        expectedRuntimeIdentity?: ProjectRuntimeIdentity;
        expectedProjectId?: string;
      };
    }
  | {
      /**
       * Internal second phase for a Utility-hosted Project open. It is sent
       * only after Main has verified and authorized the runtime identity.
       */
      type: "project.resume";
      commandId: string;
    }
  | {
      type: "project.close";
      commandId: string;
    }
  | {
      type: "project.image_generation.model.update";
      commandId: string;
      input: {
        expectedProjectRevision: string;
        model: StoryboardImageModel;
      };
    }
  | {
      type: "agent.profile.update";
      commandId: string;
      input: {
        expectedRevision: string;
        profile: AgentProfile;
      };
    }
  | {
      type: "source.import";
      commandId: string;
      input: {
        sourcePath: string;
        expectedProjectRevision: string;
      };
    }
  | {
      type: "source.import_batch";
      commandId: string;
      input: {
        sourcePaths: readonly string[];
        expectedProjectRevision: string;
      };
    }
  | {
      type: "source.replace";
      commandId: string;
      input: {
        sourceId: string;
        sourcePath: string;
        expectedSourceSha256: string;
        confirmLockedMasterInvalidation?: boolean;
      };
    }
  | {
      type: "source.narration.save";
      commandId: string;
      input: {
        sourceId: string;
        narrationText: string;
        expectedProjectRevision: string;
        expectedSourceSha256: string;
        confirmLockedMasterInvalidation?: boolean;
      };
    }
  | {
      type: "narration.preview";
      commandId: string;
      input: NarrationGenerationRequest;
    }
  | {
      type: "narration.generate";
      commandId: string;
      input: NarrationGenerationRequest & {
        confirmLockedMasterInvalidation: boolean;
        confirmedUncertainGenerationId?: string;
      };
    }
  | {
      type: "narration.cancel";
      commandId: string;
      input: { sourceId: string };
    }
  | {
      type: "narration.lock";
      commandId: string;
      input: { sourceId: string; expectedGenerationId: string };
    }
  | {
      type: "narration.master.invalidate";
      commandId: string;
      input: { sourceId: string; expectedProjectRevision: string };
    }
  | {
      type: "project.pronunciation_lexicon.save";
      commandId: string;
      input: {
        expectedProjectRevision: string;
        entries: readonly NarrationPronunciationEntry[];
      };
    }
  | {
      type: "project.narration_voice_gender.assign";
      commandId: string;
      input: {
        voiceId: string;
        gender: "male" | "female";
      };
    }
  | {
      type: "project.narration_voice_preview.generate";
      commandId: string;
      input: { voiceId: string };
    }
  | {
      type: "narration.draft.retime";
      commandId: string;
      input: {
        sourceId: string;
        expectedGenerationId: string;
        speedRatio: number;
      };
    }
  | {
      type: "characters.catalog.change";
      commandId: string;
      input: {
        sourceId: string;
        expectedProjectRevision: string;
        expectedCatalogRevision: number;
        change: CharacterDesignCatalogChange;
      };
    }
  | {
      type: "characters.catalog.create_manual";
      commandId: string;
      input: {
        sourceId: string;
        expectedProjectRevision: string;
        draft: ManualCharacterDesignDraft;
      };
    }
  | {
      type: "characters.catalog.import_library";
      commandId: string;
      input: {
        sourceId: string;
        expectedProjectRevision: string;
        expectedCatalogRevision: number | null;
        libraryEntryId: string;
        draft: ManualCharacterDesignDraft;
      };
    }
  | {
      type: "characters.reference.import";
      commandId: string;
      input: {
        sourceId: string;
        characterDesignId: string;
        sourcePath: string;
        expectedProjectRevision: string;
        expectedCatalogRevision: number;
      };
    }
  | {
      type: "characters.reference.generate";
      commandId: string;
      input: {
        sourceId: string;
        characterDesignId: string;
        expectedProjectRevision: string;
        expectedCatalogRevision: number;
      };
    }
  | {
      type: "characters.reference.continue";
      commandId: string;
      input: {
        sourceId: string;
        characterDesignId: string;
        expectedProjectRevision: string;
        expectedCatalogRevision: number;
      };
    }
  | {
      type: "characters.reference.abandon";
      commandId: string;
      input: {
        sourceId: string;
        characterDesignId: string;
        expectedProjectRevision: string;
        expectedCatalogRevision: number;
      };
    }
  | {
      type: "episode.subtitle.save";
      commandId: string;
      input: SaveEpisodeSubtitleInput;
    }
  | {
      type: "episode.bgm.import";
      commandId: string;
      input: {
        episodeId: string;
        sourcePath: string;
        expectedProjectRevision: string;
        expectedTimelineRevision: number;
      };
    }
  | {
      type: "episode.bgm.default.ensure";
      commandId: string;
      input: {
        episodeId: string;
        expectedProjectRevision: string;
        expectedTimelineRevision: number;
      };
    }
  | {
      type: "episode.bgm.rough_mix.generate";
      commandId: string;
      input: {
        episodeId: string;
        expectedProjectRevision: string;
        expectedTimelineRevision: number;
        snapToleranceFrames: number;
      };
    }
  | {
      type: "episode.bgm.narration_led.generate";
      commandId: string;
      input: {
        episodeId: string;
        expectedProjectRevision: string;
        expectedTimelineRevision: number;
      };
    }
  | {
      type: "episode.bgm.plan.save";
      commandId: string;
      input: {
        episodeId: string;
        expectedProjectRevision: string;
        expectedTimelineRevision: number;
        plan: BgmBeatMapDocument["mixPlan"];
      };
    }
  | {
      type: "episode.storyboard.shot.save";
      commandId: string;
      input: {
        episodeId: string;
        shotId: string;
        expectedProjectRevision: string;
        expectedStoryboardRevision: number;
        patch: StoryboardShotPatch;
      };
    }
  | {
      type: "episode.storyboard.shot.retry";
      commandId: string;
      input: {
        episodeId: string;
        shotId: string;
        expectedProjectRevision: string;
        expectedStoryboardRevision: number;
      };
    }
  | {
      type: "episode.storyboard.approve";
      commandId: string;
      input: {
        episodeId: string;
        expectedProjectRevision: string;
        expectedStoryboardRevision: number;
      };
    }
  | {
      type: "episode.prompts.compile";
      commandId: string;
      input: {
        episodeId: string;
        expectedProjectRevision: string;
      };
    }
  | {
      type: "episode.images.browser.open";
      commandId: string;
      input: {
        episodeId: string;
        expectedProjectRevision: string;
        expectedPromptManifestRevision: number;
      };
    }
  | {
      type: "episode.images.continue";
      commandId: string;
      input: {
        episodeId: string;
        expectedProjectRevision: string;
        expectedPromptManifestRevision: number;
      };
    }
  | {
      type: "episode.images.shot.retry";
      commandId: string;
      input: {
        episodeId: string;
        shotId: string;
        expectedProjectRevision: string;
        expectedPromptManifestRevision: number;
      };
    }
  | {
      type: "episode.images.shot.regenerate";
      commandId: string;
      input: {
        episodeId: string;
        shotId: string;
        expectedProjectRevision: string;
        expectedPromptManifestRevision: number;
      };
    }
  | {
      type: "episode.images.selection.set";
      commandId: string;
      input: {
        episodeId: string;
        shotId: string;
        generationInputSha256: string;
        candidateId: string;
        candidateOrdinal: 1 | 2 | 3 | 4;
        candidateArtifactSha256: string;
        expectedProjectRevision: string;
        expectedCandidateManifestRevision: number;
        expectedSelectionManifestRevision: number;
      };
    }
  | {
      type: "episode.render.start";
      commandId: string;
      input: StartEpisodeRenderInput;
    }
  | {
      type: "episode.render.cancel";
      commandId: string;
      input: CancelEpisodeRenderInput;
    }
  | {
      type: "episode.delivery.export";
      commandId: string;
      input: ExportEpisodeDeliveryInput;
    }
  | {
      type: "production.run";
      commandId: string;
      input: ProductionRunInput;
    }
  | {
      type: "production.cancel";
      commandId: string;
      input:
        | {
            target: { kind: "script_analysis"; sourceId: string };
            expectedRunId: string;
          }
        | {
            target: { kind: "candidate_images"; episodeId: string };
          };
    };

export type ProductionQuery =
  | { type: "project.snapshot" }
  | { type: "project.runtime_identity" }
  | { type: "agent.profiles" }
  | { type: "agent.skills" }
  | { type: "project.sources" }
  | { type: "project.pronunciation_lexicon" }
  | { type: "project.narration_voice_catalog" }
  | {
      type: "project.narration_voice_preview";
      input: { voiceId: string };
    }
  | {
      type: "source.analysis";
      input: { sourceId: string };
    }
  | {
      type: "source.narration";
      input: { sourceId: string };
    }
  | {
      type: "source.narration.preview_audio";
      input: { sourceId: string };
    }
  | {
      type: "source.narration.draft_audio";
      input: { sourceId: string; generationId: string };
    }
  | {
      type: "source.character_designs";
      input: { sourceId: string };
    }
  | { type: "project.episode_index" }
  | {
      type: "episode.timeline_review";
      input: { episodeId: string };
    }
  | {
      type: "episode.bgm";
      input: { episodeId: string };
    }
  | {
      type: "episode.bgm.audio";
      input: {
        episodeId: string;
        target: { kind: "track"; artifactId: string } | { kind: "rough_mix" };
      };
    }
  | {
      type: "episode.storyboard";
      input: { episodeId: string };
    }
  | {
      type: "episode.candidate_images";
      input: { episodeId: string };
    }
  | {
      type: "episode.candidate_image_media";
      input: { episodeId: string; shotId: string; candidateId: string };
    }
  | {
      type: "episode.render";
      input: { episodeId: string };
    }
  | {
      type: "episode.render_media";
      input: { episodeId: string; kind: "preview" | "final" };
    }
  | {
      type: "episode.delivery";
      input: { episodeId: string };
    };

export interface NarrationPreviewAudio {
  mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
  audioBytes: Uint8Array;
}

export interface NarrationDraftAudio {
  mediaType: "audio/mpeg" | "audio/wav" | "audio/flac";
  relativePath: string;
  sha256: string;
}

export interface EpisodeBgmAudioReference {
  mediaType: BgmMediaType;
  relativePath: string;
  sha256: string;
}

/** Main/Utility-only authority reference. Never expose relativePath to Renderer. */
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

export interface NarrationGenerationRequest {
  sourceId: string;
  expectedSourceSha256: string;
  voice: { id: string; gender: "male" | "female" };
  preferredCharactersPerMinute: number;
  pausesSeconds: NarrationPausesSeconds;
  pronunciationDictionary?: readonly NarrationPronunciationEntry[];
}

interface AcceptedCommandReceipt {
  commandId: string;
  status: "accepted";
}

export type CharacterDesignMutationCommand = Extract<
  ProductionCommand,
  {
    type:
      | "characters.catalog.change"
      | "characters.catalog.create_manual"
      | "characters.catalog.import_library"
      | "characters.reference.import";
  }
>;

export type CommandReceipt<C extends ProductionCommand = ProductionCommand> =
  C extends CharacterDesignMutationCommand
    ? AcceptedCommandReceipt & {
        characterDesignInvalidation: CharacterIdentityInvalidationImpact;
      }
    : AcceptedCommandReceipt & { characterDesignInvalidation?: never };

export type CharacterDesignCommandReceipt =
  CommandReceipt<CharacterDesignMutationCommand>;

export const supportedProjectSchemaVersion = 2 as const;

export interface ProjectRuntimeIdentity {
  schemaVersion: number;
  projectId: string;
  packagePath: string;
  device: string;
  inode: string;
}

export type QueryResult<Q extends ProductionQuery> =
  Q["type"] extends "project.snapshot"
    ? ProjectSnapshot
    : Q["type"] extends "project.runtime_identity"
      ? ProjectRuntimeIdentity
      : Q["type"] extends "agent.profiles"
        ? AgentProfilesSnapshot
        : Q["type"] extends "agent.skills"
          ? ProjectSkill[]
          : Q["type"] extends "project.pronunciation_lexicon"
            ? PronunciationLexiconSnapshot
            : Q["type"] extends "project.narration_voice_catalog"
              ? NarrationVoiceCatalogSnapshot
            : Q["type"] extends "project.narration_voice_preview"
              ? NarrationVoicePreviewReference
            : Q["type"] extends "project.sources"
              ? ProjectSourcesSnapshot
              : Q["type"] extends "source.analysis"
                ? SourceAnalysisSnapshot
                : Q["type"] extends "source.narration"
                  ? SourceNarrationSnapshot
                  : Q["type"] extends "source.narration.preview_audio"
                    ? NarrationPreviewAudio
                    : Q["type"] extends "source.narration.draft_audio"
                      ? NarrationDraftAudio
                      : Q["type"] extends "source.character_designs"
                        ? CharacterDesignsSnapshot
                        : Q["type"] extends "project.episode_index"
                          ? ProjectEpisodeIndexSnapshot
                          : Q["type"] extends "episode.timeline_review"
                            ? EpisodeTimelineReviewSnapshot
                            : Q["type"] extends "episode.bgm"
                              ? EpisodeBgmWorkspaceSnapshot
                              : Q["type"] extends "episode.storyboard"
                                ? EpisodeStoryboardSnapshot
                                : Q["type"] extends "episode.candidate_images"
                                  ? EpisodeCandidateImagesSnapshot
                                  : Q["type"] extends "episode.candidate_image_media"
                                    ? EpisodeCandidateImageMediaReference
                                    : Q["type"] extends "episode.render"
                                      ? EpisodeRenderSnapshot
                                      : Q["type"] extends "episode.render_media"
                                        ? EpisodeRenderMediaReference
                                        : Q["type"] extends "episode.delivery"
                                          ? EpisodeDeliverySnapshot
                                          : Q["type"] extends "episode.bgm.audio"
                                            ? EpisodeBgmAudioReference
                                            : never;

export interface ProductionEvent {
  cursor: number;
  type: string;
  projectId: string;
  occurredAt: string;
  sourceId?: string;
  episodeId?: string;
  deliveryId?: string;
  operationId?: string;
  runId?: string;
  phase?: "preparing" | "cache_check" | "agent" | "validating" | "saving";
}

export interface EventScope {
  projectId?: string;
  afterCursor?: number;
}

export interface ProductionEngine {
  execute<C extends ProductionCommand>(command: C): Promise<CommandReceipt<C>>;
  inspect<Q extends ProductionQuery>(query: Q): Promise<QueryResult<Q>>;
  events(scope: EventScope): AsyncIterable<ProductionEvent>;
}

export class ProductionProblem extends Error {
  readonly retryable: boolean | undefined;

  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions & { retryable?: boolean },
  ) {
    super(message, options);
    this.name = "ProductionProblem";
    this.retryable = options?.retryable;
  }
}

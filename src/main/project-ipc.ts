import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { BrowserWindow, dialog, ipcMain } from "electron";
import type { OpenDialogOptions } from "electron";

import copy from "../../docs/copy.zh-CN.json";
import type {
  CharacterDesignCommandReceipt,
  ProductionEngine
} from "../engine/production-engine";
import { ProductionProblem } from "../engine/production-engine";
import { readLocalReferenceCandidate } from "../characters/local-reference-import";
import type {
  CreateProjectRequest,
  ChangeCharacterDesignsRequest,
  CharacterDesignDesktopMutationResult,
  CharacterDesignsRequest,
  CharacterReferenceImage,
  CharacterReferenceImageRequest,
  DesktopResult,
  EpisodeTimelineReviewRequest,
  ImportSourceScriptRequest,
  GenerateNarrationRequest,
  InvalidateNarrationMasterRequest,
  LockNarrationRequest,
  NarrationDraftAudio,
  NarrationDraftAudioRequest,
  NarrationGenerationDesktopRequest,
  PronunciationLexiconSnapshot,
  ReplaceSourceScriptRequest,
  ReleaseNarrationAudioRequest,
  SaveSourceNarrationRequest,
  RunSourceAnalysisRequest,
  RunSourceAnalysisResult,
  RunCharacterDesignsRequest,
  RunEpisodeTimelinesRequest,
  SavePronunciationLexiconRequest,
  SourceAnalysisRequest,
  SourceNarrationRequest,
  ImportCharacterReferenceRequest
} from "../shared/desktop-api";
import type {
  EpisodeIndexEntry,
  EpisodeSourceIndexEntry,
  EpisodeTimelineReviewSnapshot,
  ProjectEpisodeIndexSnapshot,
  SaveEpisodeSubtitleInput,
} from "../shared/episode-timeline-api";
import { normalizeEpisodeSubtitleDisplayText } from "../shared/episode-timeline-api";
import type {
  CharacterDesignCatalogChange,
  CharacterIdentityInvalidationImpact
} from "../shared/character-design-contract";
import { desktopChannels } from "../shared/desktop-api";
import { isNarrationPronunciationDictionary } from "../shared/narration-contract";
import { projectPackageSuffix } from "../shared/project-package";
import { isTrustedMainFrame } from "./trusted-ipc";
import type { NarrationMediaGrantStore } from "./narration-media-grant-store";

interface RecoverableProductionEngine extends ProductionEngine {
  retryRecovery(): Promise<Awaited<ReturnType<typeof inspectProject>> | null>;
}

export function registerProjectIpc(
  engine: RecoverableProductionEngine,
  options: {
    narrationMediaGrants?: Pick<
      NarrationMediaGrantStore,
      "grant" | "release" | "revokeAll"
    >;
  } = {},
): void {
  let selectedCreateDirectory: string | null = null;

  ipcMain.handle(
    desktopChannels.chooseCreateDirectory,
    async (event): Promise<DesktopResult<string | null>> => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        const selection = await showDirectoryDialog();
        if (selection === null) {
          return { ok: true, value: null };
        }
        selectedCreateDirectory = selection;
        return { ok: true, value: selection };
      } catch (error) {
        return problemResult(error, "project.location_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.createProject,
    async (
      event,
      request: CreateProjectRequest
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectProject>>>> => {
      if (!isTrustedMainFrame(event) || !isCreateProjectRequest(request)) {
        return rejectedRequest();
      }
      if (selectedCreateDirectory === null) {
        return { ok: false, problem: { code: "project.location_required" } };
      }

      try {
        const packagePath = join(
          selectedCreateDirectory,
          `${safeProjectFilename(request.title)}${projectPackageSuffix}`
        );
        await engine.execute({
          type: "project.create",
          commandId: `command_${randomUUID()}`,
          input: {
            packagePath,
            title: request.title,
            primaryAspectRatio: request.primaryAspectRatio
          }
        });
        options.narrationMediaGrants?.revokeAll();
        selectedCreateDirectory = null;
        return { ok: true, value: await inspectProject(engine) };
      } catch (error) {
        return problemResult(error, "project.create_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.chooseAndOpenProject,
    async (event): Promise<DesktopResult<Awaited<ReturnType<typeof inspectProject>> | null>> => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        const packagePath = await showDirectoryDialog();
        if (packagePath === null) {
          return { ok: true, value: null };
        }
        await engine.execute({
          type: "project.open",
          commandId: `command_${randomUUID()}`,
          input: { packagePath }
        });
        options.narrationMediaGrants?.revokeAll();
        return { ok: true, value: await inspectProject(engine) };
      } catch (error) {
        return problemResult(error, "project.open_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.chooseAndImportSourceScript,
    async (
      event,
      request: ImportSourceScriptRequest
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectSources>> | null>> => {
      if (!isTrustedMainFrame(event) || !isImportSourceScriptRequest(request)) {
        return rejectedRequest();
      }
      try {
        const sourcePath = await showSourceScriptDialog();
        if (sourcePath === null) {
          return { ok: true, value: null };
        }
        await engine.execute({
          type: "source.import",
          commandId: `command_${randomUUID()}`,
          input: {
            sourcePath,
            expectedProjectRevision: request.expectedProjectRevision
          }
        });
        return { ok: true, value: await inspectSources(engine) };
      } catch (error) {
        return problemResult(error, "source.import_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.chooseAndReplaceSourceScript,
    async (
      event,
      request: ReplaceSourceScriptRequest
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectSources>> | null>> => {
      if (!isTrustedMainFrame(event) || !isReplaceSourceScriptRequest(request)) {
        return rejectedRequest();
      }
      try {
        const sourcePath = await showSourceScriptDialog();
        if (sourcePath === null) {
          return { ok: true, value: null };
        }
        await engine.execute({
          type: "source.replace",
          commandId: `command_${randomUUID()}`,
          input: {
            sourceId: request.sourceId,
            sourcePath,
            expectedSourceSha256: request.expectedSourceSha256,
            ...(request.confirmLockedMasterInvalidation === undefined
              ? {}
              : {
                  confirmLockedMasterInvalidation:
                    request.confirmLockedMasterInvalidation
                })
          }
        });
        return { ok: true, value: await inspectSources(engine) };
      } catch (error) {
        return problemResult(error, "source.replace_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.projectSources,
    async (event): Promise<DesktopResult<Awaited<ReturnType<typeof inspectSources>>>> => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        return { ok: true, value: await inspectSources(engine) };
      } catch (error) {
        return problemResult(error, "source.list_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.projectEpisodeIndex,
    async (
      event,
      request: unknown,
    ): Promise<DesktopResult<ProjectEpisodeIndexSnapshot>> => {
      if (!isTrustedMainFrame(event) || request !== undefined) {
        return rejectedRequest();
      }
      try {
        return { ok: true, value: await inspectProjectEpisodeIndex(engine) };
      } catch (error) {
        return problemResult(error, "episode_timeline.index_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeTimelineReview,
    async (
      event,
      request: EpisodeTimelineReviewRequest,
    ): Promise<DesktopResult<EpisodeTimelineReviewSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isEpisodeTimelineReviewRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        return {
          ok: true,
          value: await inspectEpisodeTimelineReview(engine, request),
        };
      } catch (error) {
        return problemResult(error, "episode_timeline.review_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceEpisodeTimelinesRun,
    async (
      event,
      request: RunEpisodeTimelinesRequest,
    ): Promise<DesktopResult<ProjectEpisodeIndexSnapshot>> => {
      if (!isTrustedMainFrame(event) || !isRunEpisodeTimelinesRequest(request)) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "production.run",
          commandId: `command_${randomUUID()}`,
          input: {
            target: {
              kind: "episode_timelines",
              sourceId: request.sourceId,
            },
            expectedProjectRevision: request.expectedProjectRevision,
            expectedSourceSha256: request.expectedSourceSha256,
          },
        });
        return { ok: true, value: await inspectProjectEpisodeIndex(engine) };
      } catch (error) {
        return problemResult(error, "episode_timeline.run_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeSubtitleSave,
    async (
      event,
      request: SaveEpisodeSubtitleInput,
    ): Promise<DesktopResult<EpisodeTimelineReviewSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isSaveEpisodeSubtitleInput(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.subtitle.save",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectEpisodeTimelineReview(engine, {
            episodeId: request.episodeId,
          }),
        };
      } catch (error) {
        return problemResult(error, "episode_timeline.subtitle_save_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationSave,
    async (
      event,
      request: SaveSourceNarrationRequest
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectSources>>>> => {
      if (!isTrustedMainFrame(event) || !isSaveSourceNarrationRequest(request)) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "source.narration.save",
          commandId: `command_${randomUUID()}`,
          input: request
        });
        return { ok: true, value: await inspectSources(engine) };
      } catch (error) {
        return problemResult(error, "source.narration_save_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.sourceNarration,
    async (
      event,
      request: SourceNarrationRequest
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectNarration>>>> => {
      if (!isTrustedMainFrame(event) || !isSourceNarrationRequest(request)) {
        return rejectedRequest();
      }
      try {
        return {
          ok: true,
          value: await inspectNarration(engine, request.sourceId)
        };
      } catch (error) {
        return problemResult(error, "source.narration_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationPreviewAudio,
    async (
      event,
      request: SourceNarrationRequest
    ): Promise<
      DesktopResult<Awaited<ReturnType<typeof inspectNarrationPreviewAudio>>>
    > => {
      if (!isTrustedMainFrame(event) || !isSourceNarrationRequest(request)) {
        return rejectedRequest();
      }
      try {
        return {
          ok: true,
          value: await inspectNarrationPreviewAudio(engine, request.sourceId)
        };
      } catch (error) {
        return problemResult(error, "narration.preview_unavailable");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationDraftAudio,
    async (
      event,
      request: NarrationDraftAudioRequest
    ): Promise<
      DesktopResult<NarrationDraftAudio>
    > => {
      if (!isTrustedMainFrame(event) || !isNarrationDraftAudioRequest(request)) {
        return rejectedRequest();
      }
      try {
        if (options.narrationMediaGrants === undefined) {
          throw new Error("Narration media protocol is unavailable.");
        }
        const identityBefore = await engine.inspect({
          type: "project.runtime_identity",
        });
        const reference = await inspectNarrationDraftAudio(engine, request);
        const identityAfter = await engine.inspect({
          type: "project.runtime_identity",
        });
        if (!sameRuntimeIdentity(identityBefore, identityAfter)) {
          throw new Error("Project identity changed while granting audio.");
        }
        const playback = await options.narrationMediaGrants.grant({
            projectIdentity: identityAfter,
            relativePath: reference.relativePath,
            sha256: reference.sha256,
            mediaType: reference.mediaType,
          });
        const identityFinal = await engine.inspect({
          type: "project.runtime_identity",
        });
        if (!sameRuntimeIdentity(identityAfter, identityFinal)) {
          options.narrationMediaGrants.release(playback.playbackUrl);
          throw new Error("Project identity changed after granting audio.");
        }
        return {
          ok: true,
          value: playback
        };
      } catch (error) {
        return problemResult(error, "narration.draft_unavailable");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationAudioRelease,
    async (
      event,
      request: ReleaseNarrationAudioRequest,
    ): Promise<DesktopResult<null>> => {
      if (!isTrustedMainFrame(event) || !isReleaseNarrationAudioRequest(request)) {
        return rejectedRequest();
      }
      options.narrationMediaGrants?.release(request.playbackUrl);
      return { ok: true, value: null };
    },
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationPreview,
    async (
      event,
      request: NarrationGenerationDesktopRequest
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectNarration>>>> => {
      if (!isTrustedMainFrame(event) || !isNarrationGenerationRequest(request)) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "narration.preview",
          commandId: `command_${randomUUID()}`,
          input: request
        });
        return {
          ok: true,
          value: await inspectNarration(engine, request.sourceId)
        };
      } catch (error) {
        return problemResult(error, "narration.preview_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationGenerate,
    async (
      event,
      request: GenerateNarrationRequest
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectNarration>>>> => {
      if (!isTrustedMainFrame(event) || !isGenerateNarrationRequest(request)) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "narration.generate",
          commandId: `command_${randomUUID()}`,
          input: request
        });
        return {
          ok: true,
          value: await inspectNarration(engine, request.sourceId)
        };
      } catch (error) {
        return problemResult(error, "narration.generate_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationCancel,
    async (
      event,
      request: SourceNarrationRequest
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectNarration>>>> => {
      if (!isTrustedMainFrame(event) || !isSourceNarrationRequest(request)) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "narration.cancel",
          commandId: `command_${randomUUID()}`,
          input: request
        });
        return {
          ok: true,
          value: await inspectNarration(engine, request.sourceId)
        };
      } catch (error) {
        return problemResult(error, "narration.cancel_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationLock,
    async (
      event,
      request: LockNarrationRequest
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectNarration>>>> => {
      if (!isTrustedMainFrame(event) || !isLockNarrationRequest(request)) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "narration.lock",
          commandId: `command_${randomUUID()}`,
          input: request
        });
        return {
          ok: true,
          value: await inspectNarration(engine, request.sourceId)
        };
      } catch (error) {
        return problemResult(error, "narration.lock_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationMasterInvalidate,
    async (
      event,
      request: InvalidateNarrationMasterRequest,
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectNarration>>>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isInvalidateNarrationMasterRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "narration.master.invalidate",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectNarration(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "narration.invalidation_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.projectPronunciationLexicon,
    async (
      event,
      request?: unknown
    ): Promise<DesktopResult<PronunciationLexiconSnapshot>> => {
      if (!isTrustedMainFrame(event) || request !== undefined) {
        return rejectedRequest();
      }
      try {
        return { ok: true, value: await inspectPronunciationLexicon(engine) };
      } catch (error) {
        return problemResult(error, "pronunciation_lexicon.load_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.projectPronunciationLexiconSave,
    async (
      event,
      request: SavePronunciationLexiconRequest
    ): Promise<DesktopResult<PronunciationLexiconSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isSavePronunciationLexiconRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "project.pronunciation_lexicon.save",
          commandId: `command_${randomUUID()}`,
          input: request
        });
        return { ok: true, value: await inspectPronunciationLexicon(engine) };
      } catch (error) {
        return problemResult(error, "pronunciation_lexicon.save_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.sourceAnalysis,
    async (
      event,
      request: SourceAnalysisRequest
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectAnalysis>>>> => {
      if (!isTrustedMainFrame(event) || !isSourceAnalysisRequest(request)) {
        return rejectedRequest();
      }
      try {
        return {
          ok: true,
          value: await inspectAnalysis(engine, request.sourceId)
        };
      } catch (error) {
        return problemResult(error, "source.analysis_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.sourceAnalysisRun,
    async (
      event,
      request: RunSourceAnalysisRequest
    ): Promise<DesktopResult<RunSourceAnalysisResult>> => {
      if (!isTrustedMainFrame(event) || !isRunSourceAnalysisRequest(request)) {
        return rejectedRequest();
      }
      try {
        const previousRunId = await currentAnalysisRunId(
          engine,
          request.sourceId
        );
        await engine.execute({
          type: "production.run",
          commandId: `command_${randomUUID()}`,
          input: {
            target: {
              kind: "script_analysis",
              sourceId: request.sourceId
            },
            expectedSourceSha256: request.expectedSourceSha256,
            ...(request.confirmLockedMasterInvalidation === undefined
              ? {}
              : {
                  confirmLockedMasterInvalidation:
                    request.confirmLockedMasterInvalidation
                })
          }
        });
        const snapshot = await inspectAnalysis(engine, request.sourceId);
        const nextRunId = snapshot.analysis?.agentRunId ?? null;
        return {
          ok: true,
          value: {
            snapshot,
            resultDisposition:
              previousRunId !== null && previousRunId === nextRunId
                ? "reused"
                : "generated"
          }
        };
      } catch (error) {
        return problemResult(error, "source.analysis_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.sourceCharacterDesigns,
    async (
      event,
      request: CharacterDesignsRequest
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectCharacterDesigns>>>> => {
      if (!isTrustedMainFrame(event) || !isCharacterDesignsRequest(request)) {
        return rejectedRequest();
      }
      try {
        return {
          ok: true,
          value: await inspectCharacterDesigns(engine, request.sourceId)
        };
      } catch (error) {
        return problemResult(error, "character_designs.load_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.sourceCharacterDesignsRun,
    async (
      event,
      request: RunCharacterDesignsRequest
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectCharacterDesigns>>>> => {
      if (!isTrustedMainFrame(event) || !isRunCharacterDesignsRequest(request)) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "production.run",
          commandId: `command_${randomUUID()}`,
          input: {
            target: {
              kind: "character_designs",
              sourceId: request.sourceId
            },
            expectedSourceSha256: request.expectedSourceSha256
          }
        });
        return {
          ok: true,
          value: await inspectCharacterDesigns(engine, request.sourceId)
        };
      } catch (error) {
        return problemResult(error, "character_designs.run_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.sourceCharacterDesignsChange,
    async (
      event,
      request: ChangeCharacterDesignsRequest
    ): Promise<DesktopResult<CharacterDesignDesktopMutationResult>> => {
      if (!isTrustedMainFrame(event) || !isChangeCharacterDesignsRequest(request)) {
        return rejectedRequest();
      }
      try {
        const receipt = await engine.execute({
          type: "characters.catalog.change",
          commandId: `command_${randomUUID()}`,
          input: request
        });
        return {
          ok: true,
          value: {
            snapshot: await inspectCharacterDesigns(engine, request.sourceId),
            invalidation: characterInvalidationFromReceipt(receipt)
          }
        };
      } catch (error) {
        return problemResult(error, "character_designs.change_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.chooseAndImportCharacterReference,
    async (
      event,
      request: ImportCharacterReferenceRequest
    ): Promise<DesktopResult<CharacterDesignDesktopMutationResult | null>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isImportCharacterReferenceRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        const sourcePath = await showCharacterReferenceDialog();
        if (sourcePath === null) {
          return { ok: true, value: null };
        }
        const receipt = await engine.execute({
          type: "characters.reference.import",
          commandId: `command_${randomUUID()}`,
          input: { ...request, sourcePath }
        });
        return {
          ok: true,
          value: {
            snapshot: await inspectCharacterDesigns(engine, request.sourceId),
            invalidation: characterInvalidationFromReceipt(receipt)
          }
        };
      } catch (error) {
        return problemResult(error, "character_reference.import_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.characterReferenceImage,
    async (
      event,
      request: CharacterReferenceImageRequest
    ): Promise<DesktopResult<CharacterReferenceImage>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isCharacterReferenceImageRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        const project = await inspectProject(engine);
        const snapshot = await inspectCharacterDesigns(
          engine,
          request.sourceId
        );
        const design = snapshot.catalog?.characterDesigns.find(
          ({ id }) => id === request.characterDesignId
        );
        const reference = design?.localReferences.find(
          ({ id }) => id === request.referenceId
        );
        if (reference === undefined) {
          throw new Error("character_reference.preview_unavailable");
        }
        const candidate = await readLocalReferenceCandidate(
          join(project.project.packagePath, reference.relativePath)
        );
        if (
          candidate.sha256 !== reference.sha256 ||
          candidate.mediaType !== reference.mediaType
        ) {
          throw new Error("character_reference.preview_unavailable");
        }
        return {
          ok: true,
          value: {
            mediaType: candidate.mediaType,
            imageBytes: new Uint8Array(candidate.bytes)
          }
        };
      } catch (error) {
        return problemResult(error, "character_reference.preview_unavailable");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.retryEngineRecovery,
    async (event): Promise<
      DesktopResult<Awaited<ReturnType<typeof inspectProject>> | null>
    > => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        return { ok: true, value: await engine.retryRecovery() };
      } catch (error) {
        return problemResult(error, "engine.recovery_failed");
      }
    }
  );
}

function isCreateProjectRequest(value: unknown): value is CreateProjectRequest {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).sort().join(",") === "primaryAspectRatio,title" &&
    "title" in value &&
    typeof value.title === "string" &&
    "primaryAspectRatio" in value &&
    (value.primaryAspectRatio === "9:16" || value.primaryAspectRatio === "16:9")
  );
}

function isImportSourceScriptRequest(
  value: unknown
): value is ImportSourceScriptRequest {
  return (
    hasExactObjectKeys(value, ["expectedProjectRevision"]) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision)
  );
}

function isReplaceSourceScriptRequest(
  value: unknown
): value is ReplaceSourceScriptRequest {
  return (
    (hasExactObjectKeys(value, ["expectedSourceSha256", "sourceId"]) ||
      hasExactObjectKeys(value, [
        "confirmLockedMasterInvalidation",
        "expectedSourceSha256",
        "sourceId"
      ])) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedSourceSha256 === "string" &&
    sha256Pattern.test(value.expectedSourceSha256) &&
    (!("confirmLockedMasterInvalidation" in value) ||
      typeof value.confirmLockedMasterInvalidation === "boolean")
  );
}

function isSourceAnalysisRequest(
  value: unknown
): value is SourceAnalysisRequest {
  return hasExactObjectKeys(value, ["sourceId"]) && isSourceId(value.sourceId);
}

function isEpisodeTimelineReviewRequest(
  value: unknown,
): value is EpisodeTimelineReviewRequest {
  return (
    hasExactObjectKeys(value, ["episodeId"]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId)
  );
}

function isRunEpisodeTimelinesRequest(
  value: unknown,
): value is RunEpisodeTimelinesRequest {
  return (
    hasExactObjectKeys(value, [
      "expectedProjectRevision",
      "expectedSourceSha256",
      "sourceId",
    ]) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    typeof value.expectedSourceSha256 === "string" &&
    sha256Pattern.test(value.expectedSourceSha256)
  );
}

function isSaveEpisodeSubtitleInput(
  value: unknown,
): value is SaveEpisodeSubtitleInput {
  return (
    hasExactObjectKeys(value, [
      "displayText",
      "endFrame",
      "episodeId",
      "expectedProjectRevision",
      "expectedTimelineRevision",
      "startFrame",
      "subtitleId",
    ]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId) &&
    typeof value.subtitleId === "string" &&
    subtitleIdPattern.test(value.subtitleId) &&
    typeof value.displayText === "string" &&
    normalizeEpisodeSubtitleDisplayText(value.displayText) !== null &&
    Number.isSafeInteger(value.startFrame) &&
    (value.startFrame as number) >= 0 &&
    Number.isSafeInteger(value.endFrame) &&
    (value.endFrame as number) > (value.startFrame as number) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    Number.isSafeInteger(value.expectedTimelineRevision) &&
    (value.expectedTimelineRevision as number) >= 1
  );
}

function isSaveSourceNarrationRequest(
  value: unknown
): value is SaveSourceNarrationRequest {
  return (
    (hasExactObjectKeys(value, [
      "expectedProjectRevision",
      "expectedSourceSha256",
      "narrationText",
      "sourceId"
    ]) ||
      hasExactObjectKeys(value, [
        "confirmLockedMasterInvalidation",
        "expectedProjectRevision",
        "expectedSourceSha256",
        "narrationText",
        "sourceId"
      ])) &&
    isSourceId(value.sourceId) &&
    typeof value.narrationText === "string" &&
    value.narrationText.trim().length > 0 &&
    value.narrationText.length <= 2_000_000 &&
    !value.narrationText.includes("\u0000") &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    typeof value.expectedSourceSha256 === "string" &&
    sha256Pattern.test(value.expectedSourceSha256) &&
    (!("confirmLockedMasterInvalidation" in value) ||
      typeof value.confirmLockedMasterInvalidation === "boolean")
  );
}

function isSourceNarrationRequest(
  value: unknown
): value is SourceNarrationRequest {
  return hasExactObjectKeys(value, ["sourceId"]) && isSourceId(value.sourceId);
}

function isNarrationDraftAudioRequest(
  value: unknown
): value is NarrationDraftAudioRequest {
  return (
    hasExactObjectKeys(value, ["generationId", "sourceId"]) &&
    isSourceId(value.sourceId) &&
    typeof value.generationId === "string" &&
    narrationGenerationIdPattern.test(value.generationId)
  );
}

function isReleaseNarrationAudioRequest(
  value: unknown,
): value is ReleaseNarrationAudioRequest {
  return (
    hasExactObjectKeys(value, ["playbackUrl"]) &&
    typeof value.playbackUrl === "string" &&
    /^static-comic-media:\/\/audio\/[a-f0-9]{32}$/u.test(value.playbackUrl)
  );
}

function sameRuntimeIdentity(
  left: { projectId: string; packagePath: string; device: string; inode: string },
  right: { projectId: string; packagePath: string; device: string; inode: string },
): boolean {
  return (
    left.projectId === right.projectId &&
    left.packagePath === right.packagePath &&
    left.device === right.device &&
    left.inode === right.inode
  );
}

function isSavePronunciationLexiconRequest(
  value: unknown
): value is SavePronunciationLexiconRequest {
  return (
    hasExactObjectKeys(value, ["entries", "expectedProjectRevision"]) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    isNarrationPronunciationDictionary(value.entries)
  );
}

function isNarrationGenerationRequest(
  value: unknown
): value is NarrationGenerationDesktopRequest {
  return (
    (hasExactObjectKeys(value, [
      "expectedSourceSha256",
      "pausesSeconds",
      "preferredCharactersPerMinute",
      "sourceId",
      "voice"
    ]) ||
      hasExactObjectKeys(value, [
        "expectedSourceSha256",
        "pausesSeconds",
        "preferredCharactersPerMinute",
        "pronunciationDictionary",
        "sourceId",
        "voice"
      ])) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedSourceSha256 === "string" &&
    sha256Pattern.test(value.expectedSourceSha256) &&
    isNarrationVoice(value.voice) &&
    Number.isSafeInteger(value.preferredCharactersPerMinute) &&
    (value.preferredCharactersPerMinute as number) >= 300 &&
    (value.preferredCharactersPerMinute as number) <= 500 &&
    isNarrationPauses(value.pausesSeconds) &&
    (!("pronunciationDictionary" in value) ||
      isPronunciationDictionary(value.pronunciationDictionary))
  );
}

function isGenerateNarrationRequest(
  value: unknown
): value is GenerateNarrationRequest {
  if (
    !(hasExactObjectKeys(value, [
      "confirmLockedMasterInvalidation",
      "expectedSourceSha256",
      "pausesSeconds",
      "preferredCharactersPerMinute",
      "sourceId",
      "voice"
    ]) ||
      hasExactObjectKeys(value, [
        "confirmLockedMasterInvalidation",
        "expectedSourceSha256",
        "pausesSeconds",
        "preferredCharactersPerMinute",
        "pronunciationDictionary",
        "sourceId",
        "voice"
      ])) ||
    typeof value.confirmLockedMasterInvalidation !== "boolean"
  ) {
    return false;
  }
  const { confirmLockedMasterInvalidation: _confirmation, ...base } = value;
  return isNarrationGenerationRequest(base);
}

function isLockNarrationRequest(value: unknown): value is LockNarrationRequest {
  return (
    hasExactObjectKeys(value, ["expectedGenerationId", "sourceId"]) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedGenerationId === "string" &&
    narrationGenerationIdPattern.test(value.expectedGenerationId)
  );
}

function isInvalidateNarrationMasterRequest(
  value: unknown,
): value is InvalidateNarrationMasterRequest {
  return (
    hasExactObjectKeys(value, ["expectedProjectRevision", "sourceId"]) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision)
  );
}

function isNarrationVoice(
  value: unknown
): value is NarrationGenerationDesktopRequest["voice"] {
  return (
    hasExactObjectKeys(value, ["gender", "id"]) &&
    (value.gender === "male" || value.gender === "female") &&
    isPortableIdentifier(value.id, 128)
  );
}

function isNarrationPauses(
  value: unknown
): value is NarrationGenerationDesktopRequest["pausesSeconds"] {
  return (
    hasExactObjectKeys(value, [
      "interSentence",
      "intraSentence",
      "paragraph"
    ]) &&
    isFiniteRange(value.intraSentence, 0, 3) &&
    isFiniteRange(value.interSentence, 0, 3) &&
    isFiniteRange(value.paragraph, 0, 5)
  );
}

function isPronunciationDictionary(value: unknown): boolean {
  return isNarrationPronunciationDictionary(value);
}

function isPortableIdentifier(value: unknown, maximumLength: number): boolean {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximumLength &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function isFiniteRange(
  value: unknown,
  minimum: number,
  maximum: number
): boolean {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= minimum &&
    value <= maximum
  );
}

function isRunSourceAnalysisRequest(
  value: unknown
): value is RunSourceAnalysisRequest {
  return (
    (hasExactObjectKeys(value, ["expectedSourceSha256", "sourceId"]) ||
      hasExactObjectKeys(value, [
        "confirmLockedMasterInvalidation",
        "expectedSourceSha256",
        "sourceId"
      ])) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedSourceSha256 === "string" &&
    sha256Pattern.test(value.expectedSourceSha256) &&
    (!("confirmLockedMasterInvalidation" in value) ||
      typeof value.confirmLockedMasterInvalidation === "boolean")
  );
}

function isCharacterDesignsRequest(
  value: unknown
): value is CharacterDesignsRequest {
  return hasExactObjectKeys(value, ["sourceId"]) && isSourceId(value.sourceId);
}

function isRunCharacterDesignsRequest(
  value: unknown
): value is RunCharacterDesignsRequest {
  return (
    hasExactObjectKeys(value, ["expectedSourceSha256", "sourceId"]) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedSourceSha256 === "string" &&
    sha256Pattern.test(value.expectedSourceSha256)
  );
}

function isChangeCharacterDesignsRequest(
  value: unknown
): value is ChangeCharacterDesignsRequest {
  return (
    hasExactObjectKeys(value, [
      "change",
      "expectedCatalogRevision",
      "expectedProjectRevision",
      "sourceId"
    ]) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    isCatalogRevision(value.expectedCatalogRevision) &&
    isCharacterDesignCatalogChange(value.change)
  );
}

function isImportCharacterReferenceRequest(
  value: unknown
): value is ImportCharacterReferenceRequest {
  return (
    hasExactObjectKeys(value, [
      "characterDesignId",
      "expectedCatalogRevision",
      "expectedProjectRevision",
      "sourceId"
    ]) &&
    isSourceId(value.sourceId) &&
    isCharacterDesignId(value.characterDesignId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    isCatalogRevision(value.expectedCatalogRevision)
  );
}

function isCharacterReferenceImageRequest(
  value: unknown
): value is CharacterReferenceImageRequest {
  return (
    hasExactObjectKeys(value, [
      "characterDesignId",
      "referenceId",
      "sourceId"
    ]) &&
    isSourceId(value.sourceId) &&
    isCharacterDesignId(value.characterDesignId) &&
    isLocalReferenceId(value.referenceId)
  );
}

function isCharacterDesignCatalogChange(
  value: unknown
): value is CharacterDesignCatalogChange {
  if (
    typeof value !== "object" ||
    value === null ||
    !("type" in value) ||
    typeof value.type !== "string"
  ) {
    return false;
  }
  const change = value as Record<string, unknown>;
  switch (change.type) {
    case "character_design.set":
      return (
        hasRequiredAllowedKeys(
          change,
          ["characterDesignId", "type"],
          [
            "approvalStatus",
            "characterDesignId",
            "identityPrompt",
            "negativePrompt",
            "type"
          ]
        ) &&
        Object.keys(change).length >= 3 &&
        isCharacterDesignId(change.characterDesignId) &&
        (!Object.hasOwn(change, "identityPrompt") ||
          isBoundedCatalogText(change.identityPrompt, 4_096)) &&
        (!Object.hasOwn(change, "negativePrompt") ||
          change.negativePrompt === null ||
          isBoundedCatalogText(change.negativePrompt, 4_096)) &&
        (!Object.hasOwn(change, "approvalStatus") ||
          isCharacterApprovalStatus(change.approvalStatus))
      );
    case "protagonist_state.add":
      return (
        hasExactObjectKeys(change, [
          "characterDesign",
          "protagonistId",
          "state",
          "type"
        ]) &&
        isProtagonistId(change.protagonistId) &&
        isProtagonistState(change.state) &&
        isNewCharacterDesign(change.characterDesign) &&
        change.state.characterDesignId === change.characterDesign.id &&
        change.characterDesign.stateId === change.state.id
      );
    case "protagonist_state.set":
      return (
        hasRequiredAllowedKeys(
          change,
          ["stateId", "type"],
          [
            "ageDescription",
            "clothingDescription",
            "formDescription",
            "label",
            "stateId",
            "triggerDescription",
            "type"
          ]
        ) &&
        Object.keys(change).length >= 3 &&
        isCharacterStateId(change.stateId) &&
        (!Object.hasOwn(change, "label") ||
          isBoundedCatalogText(change.label, 256)) &&
        (!Object.hasOwn(change, "triggerDescription") ||
          isBoundedCatalogText(change.triggerDescription, 4_096)) &&
        isNullableOptionalCatalogText(change, "ageDescription") &&
        isNullableOptionalCatalogText(change, "clothingDescription") &&
        isNullableOptionalCatalogText(change, "formDescription")
      );
    case "protagonist_state.remove":
      return (
        hasExactObjectKeys(change, ["stateId", "type"]) &&
        isCharacterStateId(change.stateId)
      );
    case "text_identity.set":
      return (
        hasRequiredAllowedKeys(
          change,
          ["textIdentityId", "type"],
          [
            "approvalStatus",
            "description",
            "negativeDescription",
            "textIdentityId",
            "type"
          ]
        ) &&
        Object.keys(change).length >= 3 &&
        isTextIdentityId(change.textIdentityId) &&
        (!Object.hasOwn(change, "description") ||
          isBoundedCatalogText(change.description, 4_096)) &&
        (!Object.hasOwn(change, "negativeDescription") ||
          change.negativeDescription === null ||
          isBoundedCatalogText(change.negativeDescription, 4_096)) &&
        (!Object.hasOwn(change, "approvalStatus") ||
          isCharacterApprovalStatus(change.approvalStatus))
      );
    default:
      return false;
  }
}

function isProtagonistState(value: unknown): value is {
  id: string;
  label: string;
  triggerDescription: string;
  ageDescription?: string;
  clothingDescription?: string;
  formDescription?: string;
  characterDesignId: string;
} {
  return (
    hasRequiredAllowedKeys(
      value,
      ["characterDesignId", "id", "label", "triggerDescription"],
      [
        "ageDescription",
        "characterDesignId",
        "clothingDescription",
        "formDescription",
        "id",
        "label",
        "triggerDescription"
      ]
    ) &&
    isCharacterStateId(value.id) &&
    isCharacterDesignId(value.characterDesignId) &&
    isBoundedCatalogText(value.label, 256) &&
    isBoundedCatalogText(value.triggerDescription, 4_096) &&
    isOptionalCatalogText(value, "ageDescription") &&
    isOptionalCatalogText(value, "clothingDescription") &&
    isOptionalCatalogText(value, "formDescription")
  );
}

function isNewCharacterDesign(value: unknown): value is {
  id: string;
  stateId: string;
  identityPrompt: string;
  negativePrompt?: string;
  localReferences: [];
  approvalStatus: "unapproved" | "approved";
  userEdited: boolean;
} {
  return (
    (hasExactObjectKeys(value, [
      "approvalStatus",
      "id",
      "identityPrompt",
      "localReferences",
      "stateId",
      "userEdited"
    ]) ||
      hasExactObjectKeys(value, [
        "approvalStatus",
        "id",
        "identityPrompt",
        "localReferences",
        "negativePrompt",
        "stateId",
        "userEdited"
      ])) &&
    isCharacterDesignId(value.id) &&
    isCharacterStateId(value.stateId) &&
    isBoundedCatalogText(value.identityPrompt, 4_096) &&
    (!Object.hasOwn(value, "negativePrompt") ||
      isBoundedCatalogText(value.negativePrompt, 4_096)) &&
    Array.isArray(value.localReferences) &&
    value.localReferences.length === 0 &&
    isCharacterApprovalStatus(value.approvalStatus) &&
    typeof value.userEdited === "boolean"
  );
}

function isCatalogRevision(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1;
}

function isCharacterApprovalStatus(
  value: unknown
): value is "unapproved" | "approved" {
  return value === "unapproved" || value === "approved";
}

function isBoundedCatalogText(value: unknown, maximumLength: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximumLength &&
    value === value.trim() &&
    !value.includes("\u0000")
  );
}

function isOptionalCatalogText(
  value: Record<string, unknown>,
  key: string
): boolean {
  return !Object.hasOwn(value, key) || isBoundedCatalogText(value[key], 4_096);
}

function isNullableOptionalCatalogText(
  value: Record<string, unknown>,
  key: string
): boolean {
  return (
    !Object.hasOwn(value, key) ||
    value[key] === null ||
    isBoundedCatalogText(value[key], 4_096)
  );
}

function hasRequiredAllowedKeys(
  value: unknown,
  required: readonly string[],
  allowed: readonly string[]
): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const keys = Object.keys(value);
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    keys.every((key) => allowed.includes(key))
  );
}

function isCharacterDesignId(value: unknown): value is string {
  return (
    typeof value === "string" && characterDesignIdPattern.test(value)
  );
}

function isCharacterStateId(value: unknown): value is string {
  return typeof value === "string" && characterStateIdPattern.test(value);
}

function isProtagonistId(value: unknown): value is string {
  return typeof value === "string" && protagonistIdPattern.test(value);
}

function isTextIdentityId(value: unknown): value is string {
  return typeof value === "string" && textIdentityIdPattern.test(value);
}

function isLocalReferenceId(value: unknown): value is string {
  return typeof value === "string" && localReferenceIdPattern.test(value);
}

function hasExactObjectKeys(
  value: unknown,
  keys: readonly string[]
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).sort().join(",") === [...keys].sort().join(",")
  );
}

function isSourceId(value: unknown): value is string {
  return typeof value === "string" && sourceIdPattern.test(value);
}

function rejectedRequest<T>(): DesktopResult<T> {
  return { ok: false, problem: { code: "desktop.request_rejected" } };
}

async function inspectProject(engine: ProductionEngine) {
  return engine.inspect({ type: "project.snapshot" });
}

async function inspectSources(engine: ProductionEngine) {
  return engine.inspect({ type: "project.sources" });
}

async function inspectProjectEpisodeIndex(
  engine: ProductionEngine,
): Promise<ProjectEpisodeIndexSnapshot> {
  const value = await engine.inspect({
    type: "project.episode_index",
  });
  return projectEpisodeIndexProjection(value);
}

async function inspectEpisodeTimelineReview(
  engine: ProductionEngine,
  request: EpisodeTimelineReviewRequest,
): Promise<EpisodeTimelineReviewSnapshot> {
  const value = await engine.inspect({
    type: "episode.timeline_review",
    input: request,
  });
  return episodeTimelineReviewProjection(value, request.episodeId);
}

function projectEpisodeIndexProjection(
  value: unknown,
): ProjectEpisodeIndexSnapshot {
  if (
    !isRecord(value) ||
    typeof value.projectRevision !== "string" ||
    !sha256Pattern.test(value.projectRevision) ||
    !Array.isArray(value.sources) ||
    value.sources.length > 128
  ) {
    throw new TypeError("Invalid Episode index projection.");
  }
  return {
    projectRevision: value.projectRevision,
    sources: value.sources.map(sourceEpisodeIndexProjection),
  };
}

function sourceEpisodeIndexProjection(value: unknown): EpisodeSourceIndexEntry {
  if (
    !isRecord(value) ||
    typeof value.sourceId !== "string" ||
    !sourceIdPattern.test(value.sourceId) ||
    !isSafeLabel(value.sourceLabel) ||
    !isEpisodeTimelineSourceStatus(value.status) ||
    !Array.isArray(value.episodes) ||
    value.episodes.length > 50_000
  ) {
    throw new TypeError("Invalid Source Episode index projection.");
  }
  return {
    sourceId: value.sourceId,
    sourceLabel: value.sourceLabel,
    status: value.status,
    episodes: value.episodes.map(episodeIndexEntryProjection),
    problem: episodeTimelineProblemProjection(value.problem),
  };
}

function episodeIndexEntryProjection(value: unknown): EpisodeIndexEntry {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !episodeIdPattern.test(value.id) ||
    typeof value.sourceId !== "string" ||
    !sourceIdPattern.test(value.sourceId) ||
    !isPositiveSafeInteger(value.ordinal) ||
    !isEpisodeProductionStatus(value.status) ||
    !isNullablePositiveSafeInteger(value.timelineRevision) ||
    !isPositiveSafeInteger(value.actualDurationFrames) ||
    !isNonNegativeSafeInteger(value.manualPaddingFrames) ||
    !isNonNegativeSafeInteger(value.sourceStartFrame) ||
    !isPositiveSafeInteger(value.sourceEndFrame) ||
    value.sourceEndFrame <= value.sourceStartFrame ||
    value.actualDurationFrames !== value.sourceEndFrame - value.sourceStartFrame
  ) {
    throw new TypeError("Invalid Episode index entry projection.");
  }
  return {
    id: value.id,
    sourceId: value.sourceId,
    ordinal: value.ordinal,
    status: value.status,
    actualDurationFrames: value.actualDurationFrames,
    manualPaddingFrames: value.manualPaddingFrames,
    sourceStartFrame: value.sourceStartFrame,
    sourceEndFrame: value.sourceEndFrame,
    timelineRevision: value.timelineRevision,
  };
}

function episodeTimelineReviewProjection(
  value: unknown,
  expectedEpisodeId: string,
): EpisodeTimelineReviewSnapshot {
  if (
    !isRecord(value) ||
    typeof value.projectRevision !== "string" ||
    !sha256Pattern.test(value.projectRevision) ||
    !isPositiveSafeInteger(value.timelineRevision) ||
    typeof value.narrationMasterSha256 !== "string" ||
    !sha256Pattern.test(value.narrationMasterSha256) ||
    value.fps !== 30 ||
    !isRecord(value.episode) ||
    value.episode.id !== expectedEpisodeId ||
    typeof value.episode.id !== "string" ||
    !episodeIdPattern.test(value.episode.id) ||
    typeof value.episode.sourceId !== "string" ||
    !sourceIdPattern.test(value.episode.sourceId) ||
    !isSafeLabel(value.episode.sourceLabel) ||
    !isPositiveSafeInteger(value.episode.ordinal) ||
    !isEpisodeProductionStatus(value.episode.status) ||
    !isPositiveSafeInteger(value.episode.actualDurationFrames) ||
    !isNonNegativeSafeInteger(value.episode.manualPaddingFrames) ||
    !isNonNegativeSafeInteger(value.episode.sourceStartFrame) ||
    !isPositiveSafeInteger(value.episode.sourceEndFrame) ||
    value.episode.sourceEndFrame <= value.episode.sourceStartFrame ||
    value.episode.actualDurationFrames !==
      value.episode.sourceEndFrame - value.episode.sourceStartFrame ||
    !Array.isArray(value.boundaries) ||
    value.boundaries.length > 20_000 ||
    !Array.isArray(value.narrationSegments) ||
    value.narrationSegments.length > 50_000 ||
    !Array.isArray(value.subtitles) ||
    value.subtitles.length > 50_000
  ) {
    throw new TypeError("Invalid Episode Timeline review projection.");
  }
  const durationFrames = value.episode.actualDurationFrames;
  const boundaries = value.boundaries.map((boundary) => {
    if (
      !isRecord(boundary) ||
      typeof boundary.id !== "string" ||
      !boundaryIdPattern.test(boundary.id) ||
      !isNonNegativeSafeInteger(boundary.frame) ||
      boundary.frame > durationFrames ||
      typeof boundary.storyCompleteness !== "number" ||
      !Number.isFinite(boundary.storyCompleteness) ||
      boundary.storyCompleteness < 0 ||
      boundary.storyCompleteness > 1
    ) {
      throw new TypeError("Invalid Episode boundary projection.");
    }
    return {
      id: boundary.id,
      frame: boundary.frame,
      storyCompleteness: boundary.storyCompleteness,
    };
  });
  const narrationSegments = value.narrationSegments.map((segment) => {
    if (
      !isRecord(segment) ||
      typeof segment.id !== "string" ||
      !narrationSegmentIdPattern.test(segment.id) ||
      !isReviewText(segment.spokenText, 200_000) ||
      !isTimelineRange(segment, durationFrames)
    ) {
      throw new TypeError("Invalid narration segment projection.");
    }
    return {
      id: segment.id,
      spokenText: segment.spokenText,
      startFrame: segment.startFrame,
      endFrame: segment.endFrame,
    };
  });
  const subtitles = value.subtitles.map((subtitle) => {
    if (
      !isRecord(subtitle) ||
      typeof subtitle.id !== "string" ||
      !subtitleIdPattern.test(subtitle.id) ||
      !isReviewText(subtitle.displayText, 4_096) ||
      !isReviewText(subtitle.spokenText, 200_000) ||
      !isTimelineRange(subtitle, durationFrames) ||
      typeof subtitle.edited !== "boolean" ||
      typeof subtitle.timingEdited !== "boolean"
    ) {
      throw new TypeError("Invalid subtitle projection.");
    }
    return {
      id: subtitle.id,
      displayText: subtitle.displayText,
      spokenText: subtitle.spokenText,
      startFrame: subtitle.startFrame,
      endFrame: subtitle.endFrame,
      edited: subtitle.edited,
      timingEdited: subtitle.timingEdited,
    };
  });
  return {
    projectRevision: value.projectRevision,
    timelineRevision: value.timelineRevision,
    narrationMasterSha256: value.narrationMasterSha256,
    fps: 30,
    episode: {
      id: value.episode.id,
      sourceId: value.episode.sourceId,
      sourceLabel: value.episode.sourceLabel,
      ordinal: value.episode.ordinal,
      status: value.episode.status,
      actualDurationFrames: value.episode.actualDurationFrames,
      manualPaddingFrames: value.episode.manualPaddingFrames,
      sourceStartFrame: value.episode.sourceStartFrame,
      sourceEndFrame: value.episode.sourceEndFrame,
    },
    boundaries,
    narrationSegments,
    subtitles,
    problem: episodeTimelineProblemProjection(value.problem),
  };
}

function episodeTimelineProblemProjection(
  value: unknown,
): { code: string; retryable: boolean } | null {
  if (value === null) {
    return null;
  }
  if (
    !isRecord(value) ||
    typeof value.code !== "string" ||
    !/^[a-z][a-z0-9_.-]{0,159}$/u.test(value.code) ||
    typeof value.retryable !== "boolean"
  ) {
    throw new TypeError("Invalid Episode Timeline problem projection.");
  }
  return { code: value.code, retryable: value.retryable };
}

function isTimelineRange(
  value: Record<string, unknown>,
  durationFrames: number,
): value is Record<string, unknown> & {
  startFrame: number;
  endFrame: number;
} {
  return (
    isNonNegativeSafeInteger(value.startFrame) &&
    isPositiveSafeInteger(value.endFrame) &&
    value.endFrame > value.startFrame &&
    value.endFrame <= durationFrames
  );
}

function isReviewText(value: unknown, maximumLength: number): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maximumLength &&
    !value.includes("\u0000")
  );
}

function isSafeLabel(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 255 &&
    !/[\\/\u0000-\u001F\u007F]/u.test(value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isNullablePositiveSafeInteger(value: unknown): value is number | null {
  return value === null || isPositiveSafeInteger(value);
}

function isEpisodeTimelineSourceStatus(
  value: unknown,
): value is EpisodeSourceIndexEntry["status"] {
  return ["not_ready", "running", "ready", "stale", "failed"].includes(
    value as EpisodeSourceIndexEntry["status"],
  );
}

function isEpisodeProductionStatus(
  value: unknown,
): value is EpisodeIndexEntry["status"] {
  return [
    "draft",
    "processing",
    "needs_attention",
    "ready",
    "exported",
  ].includes(value as EpisodeIndexEntry["status"]);
}

async function inspectAnalysis(engine: ProductionEngine, sourceId: string) {
  return engine.inspect({
    type: "source.analysis",
    input: { sourceId }
  });
}

async function inspectCharacterDesigns(
  engine: ProductionEngine,
  sourceId: string
) {
  return engine.inspect({
    type: "source.character_designs",
    input: { sourceId }
  });
}

async function inspectNarration(engine: ProductionEngine, sourceId: string) {
  return engine.inspect({
    type: "source.narration",
    input: { sourceId }
  });
}

async function inspectNarrationPreviewAudio(
  engine: ProductionEngine,
  sourceId: string
) {
  return engine.inspect({
    type: "source.narration.preview_audio",
    input: { sourceId }
  });
}

async function inspectNarrationDraftAudio(
  engine: ProductionEngine,
  request: NarrationDraftAudioRequest
) {
  return engine.inspect({
    type: "source.narration.draft_audio",
    input: request
  });
}

async function inspectPronunciationLexicon(
  engine: ProductionEngine
): Promise<PronunciationLexiconSnapshot> {
  return engine.inspect({ type: "project.pronunciation_lexicon" });
}

async function currentAnalysisRunId(
  engine: ProductionEngine,
  sourceId: string
): Promise<string | null> {
  try {
    return (await inspectAnalysis(engine, sourceId)).analysis?.agentRunId ?? null;
  } catch {
    return null;
  }
}

async function showDirectoryDialog(): Promise<string | null> {
  const options: OpenDialogOptions = {
    properties: ["openDirectory", "createDirectory"]
  };
  const focusedWindow = BrowserWindow.getFocusedWindow();
  const result =
    focusedWindow === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(focusedWindow, options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

async function showSourceScriptDialog(): Promise<string | null> {
  const options: OpenDialogOptions = {
    properties: ["openFile"],
    filters: [
      {
        name: copy["script.fileFilter"],
        extensions: ["txt"]
      }
    ]
  };
  const focusedWindow = BrowserWindow.getFocusedWindow();
  const result =
    focusedWindow === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(focusedWindow, options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

async function showCharacterReferenceDialog(): Promise<string | null> {
  const options: OpenDialogOptions = {
    properties: ["openFile"],
    filters: [
      {
        name: copy["stage.images"],
        extensions: ["png", "jpg", "jpeg", "webp"]
      }
    ]
  };
  const focusedWindow = BrowserWindow.getFocusedWindow();
  const result =
    focusedWindow === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(focusedWindow, options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

function characterInvalidationFromReceipt(
  receipt: CharacterDesignCommandReceipt
): CharacterIdentityInvalidationImpact {
  return receipt.characterDesignInvalidation;
}

function safeProjectFilename(title: string): string {
  const filename = title
    .trim()
    .replace(/[\\/:]/g, "-")
    .replace(/^\.+|\.+$/g, "")
    .trim();
  if (filename.length === 0) {
    throw new ProductionProblem(
      "project.title_invalid",
      "Project title does not produce a usable package name."
    );
  }
  return filename;
}

function problemResult<T>(
  error: unknown,
  fallbackCode: string
): DesktopResult<T> {
  return {
    ok: false,
    problem: {
      code: error instanceof ProductionProblem ? error.code : fallbackCode,
      ...(error instanceof ProductionProblem && error.retryable !== undefined
        ? { retryable: error.retryable }
        : {})
    }
  };
}

const sha256Pattern = /^[a-f0-9]{64}$/u;
const sourceIdPattern = /^source_[A-Za-z0-9_-]{1,153}$/u;
const episodeIdPattern = /^episode_[A-Za-z0-9_-]{1,152}$/u;
const subtitleIdPattern = /^subtitle_[A-Za-z0-9_-]{1,153}$/u;
const boundaryIdPattern = /^boundary_[A-Za-z0-9_-]{1,153}$/u;
const narrationSegmentIdPattern =
  /^narration_segment_[A-Za-z0-9_-]{1,143}$/u;
const characterDesignIdPattern =
  /^character_design_[A-Za-z0-9][A-Za-z0-9._-]{0,103}$/u;
const characterStateIdPattern =
  /^character_state_[A-Za-z0-9][A-Za-z0-9._-]{0,104}$/u;
const protagonistIdPattern =
  /^character_[A-Za-z0-9][A-Za-z0-9._-]{0,110}$/u;
const textIdentityIdPattern =
  /^identity_[A-Za-z0-9][A-Za-z0-9._-]{0,113}$/u;
const localReferenceIdPattern =
  /^local_reference_[A-Za-z0-9][A-Za-z0-9._-]{0,102}$/u;
const narrationGenerationIdPattern =
  /^narration_generation_[A-Za-z0-9_-]{1,128}$/u;

import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { BrowserWindow, dialog, ipcMain, shell } from "electron";
import type { OpenDialogOptions } from "electron";

import copy from "../../docs/copy.zh-CN.json";
import type {
  CharacterDesignCommandReceipt,
  EpisodeCandidateImageMediaReference,
  EpisodeRenderMediaReference,
  ProjectRuntimeIdentity,
  ProductionEngine,
} from "../engine/production-engine";
import {
  ProductionProblem,
  supportedProjectSchemaVersion,
} from "../engine/production-engine";
import { readLocalReferenceCandidate } from "../characters/local-reference-import";
import { isImageStylePrefix } from "../shared/image-generation-style";
import {
  CharacterLibraryProblem,
  CharacterLibraryService,
} from "../characters/character-library";
import {
  ProjectCatalog,
  ProjectCatalogProblem,
} from "./project-catalog";
import type {
  CreateProjectRequest,
  CancelSourceAnalysisRequest,
  ChangeCharacterDesignsRequest,
  CreateManualCharacterDesignsRequest,
  CharacterDesignDesktopMutationResult,
  CharacterDesignsRequest,
  ApproveEpisodeStoryboardRequest,
  CharacterReferenceImage,
  CharacterReferenceImageRequest,
  DesktopProblem,
  DesktopResult,
  AssignNarrationVoiceGenderRequest,
  EpisodeBgmAudio,
  EpisodeBgmAudioRequest,
  EpisodeBgmRequest,
  EpisodeBgmWorkspaceSnapshot,
  EpisodeStoryboardRequest,
  EpisodeStoryboardSnapshot,
  EpisodeTimelineReviewRequest,
  ImportSourceScriptRequest,
  ImportEpisodeBgmRequest,
  GenerateNarrationRequest,
  GenerateEpisodeBgmRoughMixRequest,
  GenerateNarrationLedEpisodeBeatMapRequest,
  GenerateEpisodeStoryboardRequest,
  GenerateEpisodeCandidateImagesRequest,
  StopEpisodeCandidateImagesRequest,
  CompileEpisodeCandidateImagePromptsRequest,
  InvalidateNarrationMasterRequest,
  LockNarrationRequest,
  NarrationDraftAudio,
  NarrationDraftAudioRequest,
  NarrationGenerationDesktopRequest,
  NarrationVoiceCatalogSnapshot,
  NarrationVoicePreviewAudio,
  NarrationVoicePreviewRequest,
  PronunciationLexiconSnapshot,
  ReplaceSourceScriptRequest,
  RetimeNarrationDraftRequest,
  ReleaseNarrationAudioRequest,
  ReleaseEpisodeBgmAudioRequest,
  RetryEpisodeStoryboardShotRequest,
  RetryEpisodeCandidateImageShotRequest,
  RegenerateEpisodeCandidateImageShotRequest,
  EpisodeCandidateImagePreviewHandle,
  EpisodeCandidateImagePreviewRequest,
  EpisodeRenderRequest,
  EpisodeRenderVideoHandle,
  EpisodeRenderVideoRequest,
  EpisodeRenderSnapshot,
  EpisodeDeliveryRequest,
  EpisodeDeliverySnapshot,
  ExportEpisodeDeliveryRequest,
  StartEpisodeRenderRequest,
  CancelEpisodeRenderRequest,
  ReleaseEpisodeRenderVideoRequest,
  ReleaseEpisodeCandidateImagePreviewRequest,
  SelectEpisodeCandidateImageRequest,
  SaveSourceNarrationRequest,
  SaveEpisodeBgmPlanRequest,
  SaveEpisodeStoryboardShotRequest,
  RunSourceAnalysisRequest,
  RunSourceAnalysisResult,
  RunCharacterDesignsRequest,
  RunEpisodeTimelinesRequest,
  SavePronunciationLexiconRequest,
  SourceAnalysisRequest,
  SourceNarrationRequest,
  CharacterReferenceGenerationRequest,
  ImportCharacterReferenceRequest,
  ImportCharacterLibraryEntryRequest,
  PublishCharacterLibraryEntryRequest,
  RenameCharacterLibraryEntryRequest,
  UpdateEpisodeCandidateImageModelRequest,
} from "../shared/desktop-api";
import type {
  EpisodeCandidateImagesRequest,
  EpisodeCandidateImagesSnapshot,
} from "../shared/desktop-api";
import type {
  BgmBeatMapDocument,
  EpisodeBgmWorkspaceSnapshot as EngineEpisodeBgmWorkspaceSnapshot,
} from "../shared/bgm-contract";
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
  CharacterIdentityInvalidationImpact,
  ManualCharacterDesignDraft,
} from "../shared/character-design-contract";
import {
  manualCharacterDesignDraftFromLibraryEntry,
  type CharacterLibrarySnapshot,
} from "../shared/character-library-contract";
import { desktopChannels } from "../shared/desktop-api";
import {
  assertValidEpisodeStoryboardSnapshot,
  isStoryboardShotPatch,
} from "../shared/storyboard-api";
import { assertValidEpisodeCandidateImagesSnapshot } from "../shared/candidate-image-api";
import {
  CANDIDATE_IMAGE_CONTRACT_LIMITS,
  candidateImageExtension,
} from "../shared/candidate-image-contract";
import {
  assertValidEpisodeRenderMediaReference,
  assertValidEpisodeRenderSnapshot,
} from "../shared/render-api";
import { assertValidEpisodeDeliverySnapshot } from "../shared/delivery-api";
import { isNarrationPronunciationDictionary } from "../shared/narration-contract";
import { isProjectId } from "../shared/project-id";
import { maximumReadableProjectSources } from "../shared/project-limits";
import { projectPackageSuffix } from "../shared/project-package";
import { isTrustedMainFrame } from "./trusted-ipc";
import type { NarrationMediaGrantStore } from "./narration-media-grant-store";

interface RecoverableProductionEngine extends ProductionEngine {
  retryRecovery(): Promise<Awaited<ReturnType<typeof inspectProject>> | null>;
}

async function closeProjectSession(
  engine: ProductionEngine,
  onClosed: () => void,
  failureMessage: string,
): Promise<void> {
  let closeFailure: unknown;
  try {
    await engine.execute({
      type: "project.close",
      commandId: `command_${randomUUID()}`,
    });
  } catch (error) {
    closeFailure = error;
  }
  let revokeFailure: unknown;
  try {
    onClosed();
  } catch (error) {
    revokeFailure = error;
  }
  if (closeFailure !== undefined || revokeFailure !== undefined) {
    throw new ProductionProblem("project.session_lost", failureMessage, {
      cause:
        closeFailure !== undefined && revokeFailure !== undefined
          ? new AggregateError([closeFailure, revokeFailure])
          : (closeFailure ?? revokeFailure),
    });
  }
}

async function replaceOpenProject(
  engine: ProductionEngine,
  packagePath: string,
  onClosed: () => void,
  expectedProjectId?: string,
): Promise<{
  project: Awaited<ReturnType<typeof inspectProject>>;
  notice?: DesktopProblem;
}> {
  let currentProjectIdentity = null;
  let currentProjectSessionMustClose = false;
  try {
    currentProjectIdentity = await engine.inspect({
      type: "project.runtime_identity",
    });
  } catch (error) {
    if (
      error instanceof ProductionProblem &&
      (error.code === "project.root_changed" ||
        error.code === "project.recovery_required")
    ) {
      currentProjectSessionMustClose = true;
    } else if (
      !(error instanceof ProductionProblem) ||
      error.code !== "project.not_open"
    ) {
      throw error;
    }
  }
  if (currentProjectIdentity !== null || currentProjectSessionMustClose) {
    await closeProjectSession(
      engine,
      onClosed,
      "The current Project session and its media grants could not be closed reliably.",
    );
  }
  let selectedProjectOpened = false;
  try {
    await engine.execute({
      type: "project.open",
      commandId: `command_${randomUUID()}`,
      input: {
        packagePath,
        ...(expectedProjectId === undefined ? {} : { expectedProjectId }),
      },
    });
    selectedProjectOpened = true;
    const project = await inspectProject(engine);
    if (
      expectedProjectId !== undefined &&
      project.project.id !== expectedProjectId
    ) {
      throw new ProductionProblem(
        "project.catalog_entry_mismatch",
        "The Project at the recorded path no longer matches the catalog entry.",
      );
    }
    return { project };
  } catch (openError) {
    if (selectedProjectOpened) {
      try {
        await engine.execute({
          type: "project.close",
          commandId: `command_${randomUUID()}`,
        });
      } catch (cleanupError) {
        throw new ProductionProblem(
          "project.session_lost",
          "The selected Project could not be validated or closed.",
          { cause: new AggregateError([openError, cleanupError]) },
        );
      }
    }
    if (currentProjectIdentity === null) {
      if (currentProjectSessionMustClose) {
        throw new ProductionProblem(
          "project.session_lost",
          "The previous Project session could not be inspected and the selected Project could not be opened.",
          { cause: openError },
        );
      }
      throw openError;
    }
    try {
      await engine.execute({
        type: "project.open",
        commandId: `command_${randomUUID()}`,
        input: {
          packagePath: currentProjectIdentity.packagePath,
          expectedRuntimeIdentity: currentProjectIdentity,
        },
      });
      const restoredProject = await inspectProject(engine);
      return {
        project: restoredProject,
        notice: desktopProblem(openError, "project.open_failed"),
      };
    } catch (restoreError) {
      throw new ProductionProblem(
        "project.session_lost",
        "The selected Project could not be opened and the previous Project could not be restored.",
        { cause: new AggregateError([openError, restoreError]) },
      );
    }
  }
}

export function registerProjectIpc(
  engine: RecoverableProductionEngine,
  options: {
    narrationMediaGrants?: Pick<
      NarrationMediaGrantStore,
      "grant" | "release" | "revokeAll"
    > &
      Partial<
        Pick<NarrationMediaGrantStore, "grantCandidateImage" | "grantVideo">
      >;
    /** App-local file library; never persisted in Project packages. */
    characterLibrary?: CharacterLibraryService;
    /** App-local Project navigation index; never persisted in Project packages. */
    projectCatalog?: ProjectCatalog;
  } = {},
): void {
  let selectedCreateDirectory: string | null = null;
  const characterLibrary =
    options.characterLibrary ?? new CharacterLibraryService();
  const projectCatalog = options.projectCatalog ?? new ProjectCatalog();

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
    },
  );

  ipcMain.handle(
    desktopChannels.createProject,
    async (
      event,
      request: CreateProjectRequest,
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
          `${safeProjectFilename(request.title)}${projectPackageSuffix}`,
        );
        await engine.execute({
          type: "project.create",
          commandId: `command_${randomUUID()}`,
          input: {
            packagePath,
            title: request.title,
            primaryAspectRatio: request.primaryAspectRatio,
            ...(request.stylePrefix === undefined
              ? {}
              : { stylePrefix: request.stylePrefix }),
          },
        });
        options.narrationMediaGrants?.revokeAll();
        selectedCreateDirectory = null;
        const project = await inspectProject(engine);
        const notice = await rememberProjectForNavigation(
          projectCatalog,
          project,
        );
        return {
          ok: true,
          value: project,
          ...(notice === undefined ? {} : { notice }),
        };
      } catch (error) {
        return problemResult(error, "project.create_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.projectCatalog,
    async (event, request) => {
      if (!isTrustedMainFrame(event) || request !== undefined) {
        return rejectedRequest();
      }
      try {
        return { ok: true, value: await projectCatalog.snapshot() };
      } catch (error) {
        return projectCatalogProblemResult(error);
      }
    },
  );

  ipcMain.handle(
    desktopChannels.projectCatalogOpen,
    async (event, request) => {
      if (
        !isTrustedMainFrame(event) ||
        !hasExactObjectKeys(request, ["projectId"]) ||
        !isProjectId(request.projectId)
      ) {
        return rejectedRequest();
      }
      try {
        const entry = await projectCatalog.find(request.projectId);
        if (entry === null) {
          return {
            ok: false,
            problem: { code: "project.catalog_entry_missing" },
          };
        }
        const replacement = await replaceOpenProject(
          engine,
          entry.packagePath,
          () => options.narrationMediaGrants?.revokeAll(),
          request.projectId,
        );
        const catalogNotice = await rememberProjectForNavigation(
          projectCatalog,
          replacement.project,
        );
        const notice = replacement.notice ?? catalogNotice;
        return {
          ok: true,
          value: replacement.project,
          ...(notice === undefined ? {} : { notice }),
        };
      } catch (error) {
        return problemResult(error, "project.open_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.closeProject,
    async (event, request): Promise<DesktopResult<null>> => {
      if (!isTrustedMainFrame(event) || request !== undefined) {
        return rejectedRequest();
      }
      try {
        await closeProjectSession(
          engine,
          () => options.narrationMediaGrants?.revokeAll(),
          "The Project session could not be closed reliably.",
        );
        return { ok: true, value: null };
      } catch (error) {
        return problemResult(error, "project.close_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.chooseAndOpenProject,
    async (
      event,
    ): Promise<
      DesktopResult<Awaited<ReturnType<typeof inspectProject>> | null>
    > => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        const packagePath = await showDirectoryDialog();
        if (packagePath === null) {
          return { ok: true, value: null };
        }
        const replacement = await replaceOpenProject(engine, packagePath, () =>
          options.narrationMediaGrants?.revokeAll(),
        );
        const catalogNotice = await rememberProjectForNavigation(
          projectCatalog,
          replacement.project,
        );
        const notice = replacement.notice ?? catalogNotice;
        return {
          ok: true,
          value: replacement.project,
          ...(notice === undefined ? {} : { notice }),
        };
      } catch (error) {
        return problemResult(error, "project.open_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.chooseAndImportSourceScript,
    async (
      event,
      request: ImportSourceScriptRequest,
    ): Promise<
      DesktopResult<Awaited<ReturnType<typeof inspectSources>> | null>
    > => {
      if (!isTrustedMainFrame(event) || !isImportSourceScriptRequest(request)) {
        return rejectedRequest();
      }
      try {
        const sourcePaths = await showSourceScriptDialog(true);
        if (sourcePaths === null) {
          return { ok: true, value: null };
        }
        await engine.execute({
          type: "source.import_batch",
          commandId: `command_${randomUUID()}`,
          input: {
            sourcePaths,
            expectedProjectRevision: request.expectedProjectRevision,
          },
        });
        return { ok: true, value: await inspectSources(engine) };
      } catch (error) {
        return sourceImportProblemResult(error);
      }
    },
  );

  ipcMain.handle(
    desktopChannels.chooseAndReplaceSourceScript,
    async (
      event,
      request: ReplaceSourceScriptRequest,
    ): Promise<
      DesktopResult<Awaited<ReturnType<typeof inspectSources>> | null>
    > => {
      if (
        !isTrustedMainFrame(event) ||
        !isReplaceSourceScriptRequest(request)
      ) {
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
                    request.confirmLockedMasterInvalidation,
                }),
          },
        });
        return { ok: true, value: await inspectSources(engine) };
      } catch (error) {
        return problemResult(error, "source.replace_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.projectSources,
    async (
      event,
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectSources>>>> => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        return { ok: true, value: await inspectSources(engine) };
      } catch (error) {
        return problemResult(error, "source.list_failed");
      }
    },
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
    desktopChannels.episodeBgm,
    async (
      event,
      request: EpisodeBgmRequest,
    ): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot>> => {
      if (!isTrustedMainFrame(event) || !isEpisodeBgmRequest(request)) {
        return rejectedRequest();
      }
      try {
        const workspace = await engine.inspect({
          type: "episode.bgm",
          input: request,
        });
        return { ok: true, value: projectEpisodeBgmWorkspace(workspace) };
      } catch (error) {
        return problemResult(error, "bgm.workspace_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeBgmDefaultEnsure,
    async (
      event,
      request: ImportEpisodeBgmRequest,
    ): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot>> => {
      if (!isTrustedMainFrame(event) || !isImportEpisodeBgmRequest(request)) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.bgm.default.ensure",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        const workspace = await engine.inspect({
          type: "episode.bgm",
          input: { episodeId: request.episodeId },
        });
        return { ok: true, value: projectEpisodeBgmWorkspace(workspace) };
      } catch (error) {
        return problemResult(error, "bgm.default_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.chooseAndImportEpisodeBgm,
    async (
      event,
      request: ImportEpisodeBgmRequest,
    ): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot | null>> => {
      if (!isTrustedMainFrame(event) || !isImportEpisodeBgmRequest(request)) {
        return rejectedRequest();
      }
      try {
        const sourcePath = await showEpisodeBgmDialog();
        if (sourcePath === null) {
          return { ok: true, value: null };
        }
        await engine.execute({
          type: "episode.bgm.import",
          commandId: `command_${randomUUID()}`,
          input: { ...request, sourcePath },
        });
        const workspace = await engine.inspect({
          type: "episode.bgm",
          input: { episodeId: request.episodeId },
        });
        return { ok: true, value: projectEpisodeBgmWorkspace(workspace) };
      } catch (error) {
        return problemResult(error, "bgm.import_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeBgmPlanSave,
    async (
      event,
      request: SaveEpisodeBgmPlanRequest,
    ): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot>> => {
      if (!isTrustedMainFrame(event) || !isSaveEpisodeBgmPlanRequest(request)) {
        return rejectedRequest();
      }
      try {
        const authority = await engine.inspect({
          type: "episode.bgm",
          input: { episodeId: request.episodeId },
        });
        await engine.execute({
          type: "episode.bgm.plan.save",
          commandId: `command_${randomUUID()}`,
          input: {
            episodeId: request.episodeId,
            expectedProjectRevision: request.expectedProjectRevision,
            expectedTimelineRevision: request.expectedTimelineRevision,
            plan: resolveEpisodeBgmPlan(request, authority),
          },
        });
        const workspace = await engine.inspect({
          type: "episode.bgm",
          input: { episodeId: request.episodeId },
        });
        return { ok: true, value: projectEpisodeBgmWorkspace(workspace) };
      } catch (error) {
        return problemResult(error, "bgm.plan_save_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeBgmRoughMixGenerate,
    async (
      event,
      request: GenerateEpisodeBgmRoughMixRequest,
    ): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isGenerateEpisodeBgmRoughMixRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.bgm.rough_mix.generate",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        const workspace = await engine.inspect({
          type: "episode.bgm",
          input: { episodeId: request.episodeId },
        });
        return { ok: true, value: projectEpisodeBgmWorkspace(workspace) };
      } catch (error) {
        return problemResult(error, "bgm.rough_mix_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeBgmNarrationLedGenerate,
    async (
      event,
      request: GenerateNarrationLedEpisodeBeatMapRequest,
    ): Promise<DesktopResult<EpisodeBgmWorkspaceSnapshot>> => {
      if (!isTrustedMainFrame(event) || !isImportEpisodeBgmRequest(request)) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.bgm.narration_led.generate",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        const workspace = await engine.inspect({
          type: "episode.bgm",
          input: { episodeId: request.episodeId },
        });
        return { ok: true, value: projectEpisodeBgmWorkspace(workspace) };
      } catch (error) {
        return problemResult(error, "bgm.narration_only_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeBgmAudio,
    async (
      event,
      request: EpisodeBgmAudioRequest,
    ): Promise<DesktopResult<EpisodeBgmAudio>> => {
      if (!isTrustedMainFrame(event) || !isEpisodeBgmAudioRequest(request)) {
        return rejectedRequest();
      }
      try {
        if (options.narrationMediaGrants === undefined) {
          throw new Error("Project audio protocol is unavailable.");
        }
        const identityBefore = await engine.inspect({
          type: "project.runtime_identity",
        });
        assertWritableProjectRuntimeIdentity(identityBefore);
        const authority = await engine.inspect({
          type: "episode.bgm",
          input: { episodeId: request.episodeId },
        });
        const identityBeforeTarget = await engine.inspect({
          type: "project.runtime_identity",
        });
        if (!sameRuntimeIdentity(identityBefore, identityBeforeTarget)) {
          throw new Error(
            "Project identity changed before resolving BGM audio.",
          );
        }
        assertEpisodeBgmAudioAuthority(request, authority);
        const target =
          request.target.kind === "rough_mix"
            ? request.target
            : {
                kind: "track" as const,
                artifactId: resolveEpisodeBgmTrackArtifact(
                  request.target.trackId,
                  authority,
                ),
              };
        const reference = await engine.inspect({
          type: "episode.bgm.audio",
          input: { episodeId: request.episodeId, target },
        });
        const identityBeforeGrant = await engine.inspect({
          type: "project.runtime_identity",
        });
        const authorityBeforeGrant = await engine.inspect({
          type: "episode.bgm",
          input: { episodeId: request.episodeId },
        });
        if (!sameRuntimeIdentity(identityBefore, identityBeforeGrant)) {
          throw new Error("Project identity changed while granting BGM audio.");
        }
        assertEpisodeBgmAudioAuthority(request, authorityBeforeGrant);
        const playback = await options.narrationMediaGrants.grant({
          projectIdentity: identityBeforeGrant,
          relativePath: reference.relativePath,
          sha256: reference.sha256,
          mediaType: reference.mediaType,
        });
        try {
          const identityAfterGrant = await engine.inspect({
            type: "project.runtime_identity",
          });
          const authorityAfterGrant = await engine.inspect({
            type: "episode.bgm",
            input: { episodeId: request.episodeId },
          });
          if (!sameRuntimeIdentity(identityBeforeGrant, identityAfterGrant)) {
            throw new Error(
              "Project identity changed after granting BGM audio.",
            );
          }
          assertEpisodeBgmAudioAuthority(request, authorityAfterGrant);
          return { ok: true, value: playback };
        } catch (error) {
          options.narrationMediaGrants.release(playback.playbackUrl);
          throw error;
        }
      } catch (error) {
        return problemResult(error, "bgm.audio_unavailable");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeBgmAudioRelease,
    async (
      event,
      request: ReleaseEpisodeBgmAudioRequest,
    ): Promise<DesktopResult<null>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isReleaseEpisodeBgmAudioRequest(request)
      ) {
        return rejectedRequest();
      }
      options.narrationMediaGrants?.release(request.playbackUrl);
      return { ok: true, value: null };
    },
  );

  ipcMain.handle(
    desktopChannels.episodeStoryboard,
    async (
      event,
      request: EpisodeStoryboardRequest,
    ): Promise<DesktopResult<EpisodeStoryboardSnapshot>> => {
      if (!isTrustedMainFrame(event) || !isEpisodeStoryboardRequest(request)) {
        return rejectedRequest();
      }
      try {
        return {
          ok: true,
          value: await inspectEpisodeStoryboard(engine, request),
        };
      } catch (error) {
        return problemResult(error, "storyboard.workspace_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeStoryboardGenerate,
    async (
      event,
      request: GenerateEpisodeStoryboardRequest,
    ): Promise<DesktopResult<EpisodeStoryboardSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isGenerateEpisodeStoryboardRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "production.run",
          commandId: `command_${randomUUID()}`,
          input: {
            target: { kind: "storyboard", episodeId: request.episodeId },
            expectedProjectRevision: request.expectedProjectRevision,
            expectedTimelineRevision: request.expectedTimelineRevision,
            ...(request.approvalMode === undefined
              ? {}
              : { approvalMode: request.approvalMode }),
          },
        });
        return {
          ok: true,
          value: await inspectEpisodeStoryboard(engine, request),
        };
      } catch (error) {
        return problemResult(error, "storyboard.generate_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeStoryboardShotSave,
    async (
      event,
      request: SaveEpisodeStoryboardShotRequest,
    ): Promise<DesktopResult<EpisodeStoryboardSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isSaveEpisodeStoryboardShotRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.storyboard.shot.save",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectEpisodeStoryboard(engine, request),
        };
      } catch (error) {
        return problemResult(error, "storyboard.shot_save_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeStoryboardShotRetry,
    async (
      event,
      request: RetryEpisodeStoryboardShotRequest,
    ): Promise<DesktopResult<EpisodeStoryboardSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isRetryEpisodeStoryboardShotRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.storyboard.shot.retry",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectEpisodeStoryboard(engine, request),
        };
      } catch (error) {
        return problemResult(error, "storyboard.shot_retry_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeStoryboardApprove,
    async (
      event,
      request: ApproveEpisodeStoryboardRequest,
    ): Promise<DesktopResult<EpisodeStoryboardSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isApproveEpisodeStoryboardRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.storyboard.approve",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectEpisodeStoryboard(engine, request),
        };
      } catch (error) {
        return problemResult(error, "storyboard.approve_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeCandidateImages,
    async (
      event,
      request: EpisodeCandidateImagesRequest,
    ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isEpisodeCandidateImagesRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        return {
          ok: true,
          value: await inspectEpisodeCandidateImages(engine, request),
        };
      } catch (error) {
        return problemResult(error, "images.workspace_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeCandidateImageModelUpdate,
    async (
      event,
      request: UpdateEpisodeCandidateImageModelRequest,
    ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isUpdateEpisodeCandidateImageModelRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        const episodeIndex = await inspectProjectEpisodeIndex(engine);
        if (
          !episodeIndex.sources.some((source) =>
            source.episodes.some(({ id }) => id === request.episodeId),
          )
        ) {
          throw new ProductionProblem(
            "episode.not_found",
            "The Episode could not be found.",
          );
        }
        await engine.execute({
          type: "project.image_generation.model.update",
          commandId: `command_${randomUUID()}`,
          input: {
            expectedProjectRevision: request.expectedProjectRevision,
            model: request.model,
          },
        });
        return {
          ok: true,
          value: await inspectEpisodeCandidateImages(engine, request),
        };
      } catch (error) {
        return problemResult(error, "images.model_save_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeCandidateImagePromptsCompile,
    async (
      event,
      request: CompileEpisodeCandidateImagePromptsRequest,
    ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isCompileEpisodeCandidateImagePromptsRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.prompts.compile",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectEpisodeCandidateImages(engine, request),
        };
      } catch (error) {
        return problemResult(error, "images.prompt_compile_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeCandidateImageBrowserOpen,
    async (
      event,
      request: GenerateEpisodeCandidateImagesRequest,
    ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isGenerateEpisodeCandidateImagesRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.images.browser.open",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectEpisodeCandidateImages(engine, request),
        };
      } catch (error) {
        return problemResult(error, "images.browser_open_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeCandidateImagesGenerate,
    async (
      event,
      request: GenerateEpisodeCandidateImagesRequest,
    ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isGenerateEpisodeCandidateImagesRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "production.run",
          commandId: `command_${randomUUID()}`,
          input: {
            target: {
              kind: "candidate_images",
              episodeId: request.episodeId,
            },
            expectedProjectRevision: request.expectedProjectRevision,
            expectedPromptManifestRevision:
              request.expectedPromptManifestRevision,
          },
        });
        return {
          ok: true,
          value: await inspectEpisodeCandidateImages(engine, request),
        };
      } catch (error) {
        return problemResult(error, "images.generate_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeCandidateImagesStop,
    async (
      event,
      request: StopEpisodeCandidateImagesRequest,
    ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isEpisodeCandidateImagesRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "production.cancel",
          commandId: `command_${randomUUID()}`,
          input: {
            target: {
              kind: "candidate_images",
              episodeId: request.episodeId,
            },
          },
        });
        return {
          ok: true,
          value: await inspectEpisodeCandidateImages(engine, request),
        };
      } catch (error) {
        return problemResult(error, "images.stop_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeCandidateImagesContinue,
    async (
      event,
      request: GenerateEpisodeCandidateImagesRequest,
    ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isGenerateEpisodeCandidateImagesRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.images.continue",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectEpisodeCandidateImages(engine, request),
        };
      } catch (error) {
        return problemResult(error, "images.continue_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeCandidateImageShotRetry,
    async (
      event,
      request: RetryEpisodeCandidateImageShotRequest,
    ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isRetryEpisodeCandidateImageShotRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.images.shot.retry",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectEpisodeCandidateImages(engine, request),
        };
      } catch (error) {
        return problemResult(error, "images.shot_retry_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeCandidateImageShotRegenerate,
    async (
      event,
      request: RegenerateEpisodeCandidateImageShotRequest,
    ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isRetryEpisodeCandidateImageShotRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.images.shot.regenerate",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectEpisodeCandidateImages(engine, request),
        };
      } catch (error) {
        return problemResult(error, "images.shot_regenerate_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeCandidateImageSelect,
    async (
      event,
      request: SelectEpisodeCandidateImageRequest,
    ): Promise<DesktopResult<EpisodeCandidateImagesSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isSelectEpisodeCandidateImageRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.images.selection.set",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectEpisodeCandidateImages(engine, request),
        };
      } catch (error) {
        return problemResult(error, "images.selection_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeCandidateImagePreview,
    async (
      event,
      request: EpisodeCandidateImagePreviewRequest,
    ): Promise<DesktopResult<EpisodeCandidateImagePreviewHandle>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isEpisodeCandidateImagePreviewRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        if (options.narrationMediaGrants?.grantCandidateImage === undefined) {
          throw new ProductionProblem(
            "images.preview_unavailable",
            "Candidate Image preview protocol is unavailable.",
            { retryable: true },
          );
        }
        const identityBefore = projectRuntimeIdentityProjection(
          await engine.inspect({ type: "project.runtime_identity" }),
        );
        const authorityBefore = candidateImageMediaAuthorityProjection(
          await engine.inspect({
            type: "episode.candidate_image_media",
            input: candidateImageMediaQueryInput(request),
          }),
          request,
        );
        const identityBeforeGrant = projectRuntimeIdentityProjection(
          await engine.inspect({ type: "project.runtime_identity" }),
        );
        assertCandidateImagePreviewAuthority(
          request,
          identityBefore,
          authorityBefore,
          identityBeforeGrant,
          authorityBefore,
        );

        const granted = await options.narrationMediaGrants.grantCandidateImage({
          projectIdentity: identityBeforeGrant,
          episodeId: authorityBefore.episodeId,
          shotId: authorityBefore.shotId,
          candidateId: authorityBefore.candidateId,
          relativePath: authorityBefore.relativePath,
          sha256: authorityBefore.sha256,
          mediaType: authorityBefore.mediaType,
          bytes: authorityBefore.bytes,
        });
        try {
          const identityAfterGrant = projectRuntimeIdentityProjection(
            await engine.inspect({ type: "project.runtime_identity" }),
          );
          const authorityAfterGrant = candidateImageMediaAuthorityProjection(
            await engine.inspect({
              type: "episode.candidate_image_media",
              input: candidateImageMediaQueryInput(request),
            }),
            request,
          );
          assertCandidateImagePreviewAuthority(
            request,
            identityBeforeGrant,
            authorityBefore,
            identityAfterGrant,
            authorityAfterGrant,
          );
          return {
            ok: true,
            value: candidateImagePreviewHandleProjection(granted),
          };
        } catch (error) {
          options.narrationMediaGrants.release(granted.mediaUrl);
          throw error;
        }
      } catch (error) {
        return problemResult(error, "images.preview_unavailable");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeCandidateImagePreviewRelease,
    async (
      event,
      request: ReleaseEpisodeCandidateImagePreviewRequest,
    ): Promise<DesktopResult<null>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isReleaseEpisodeCandidateImagePreviewRequest(request)
      ) {
        return rejectedRequest();
      }
      options.narrationMediaGrants?.release(request.mediaUrl);
      return { ok: true, value: null };
    },
  );

  ipcMain.handle(
    desktopChannels.episodeRender,
    async (
      event,
      request: EpisodeRenderRequest,
    ): Promise<DesktopResult<EpisodeRenderSnapshot>> => {
      if (!isTrustedMainFrame(event) || !isEpisodeRenderRequest(request)) {
        return rejectedRequest();
      }
      try {
        return { ok: true, value: await inspectEpisodeRender(engine, request) };
      } catch (error) {
        return problemResult(error, "render.workspace_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeRenderStart,
    async (
      event,
      request: StartEpisodeRenderRequest,
    ): Promise<DesktopResult<EpisodeRenderSnapshot>> => {
      if (!isTrustedMainFrame(event) || !isStartEpisodeRenderRequest(request)) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.render.start",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return { ok: true, value: await inspectEpisodeRender(engine, request) };
      } catch (error) {
        return problemResult(error, "render.start_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeRenderCancel,
    async (
      event,
      request: CancelEpisodeRenderRequest,
    ): Promise<DesktopResult<EpisodeRenderSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isCancelEpisodeRenderRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.render.cancel",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return { ok: true, value: await inspectEpisodeRender(engine, request) };
      } catch (error) {
        return problemResult(error, "render.cancel_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeRenderVideo,
    async (
      event,
      request: EpisodeRenderVideoRequest,
    ): Promise<DesktopResult<EpisodeRenderVideoHandle>> => {
      if (!isTrustedMainFrame(event) || !isEpisodeRenderVideoRequest(request)) {
        return rejectedRequest();
      }
      try {
        if (options.narrationMediaGrants?.grantVideo === undefined) {
          throw new ProductionProblem(
            "render.video_unavailable",
            "Episode render video protocol is unavailable.",
            { retryable: true },
          );
        }
        const identityBefore = projectRuntimeIdentityProjection(
          await engine.inspect({ type: "project.runtime_identity" }),
        );
        const authorityBefore = episodeRenderMediaAuthorityProjection(
          await engine.inspect({
            type: "episode.render_media",
            input: { episodeId: request.episodeId, kind: request.kind },
          }),
          request,
        );
        const identityBeforeGrant = projectRuntimeIdentityProjection(
          await engine.inspect({ type: "project.runtime_identity" }),
        );
        assertEpisodeRenderVideoAuthority(
          request,
          identityBefore,
          authorityBefore,
          identityBeforeGrant,
          authorityBefore,
        );

        const granted = await options.narrationMediaGrants.grantVideo({
          projectIdentity: identityBeforeGrant,
          episodeId: authorityBefore.episodeId,
          kind: authorityBefore.kind,
          relativePath: authorityBefore.relativePath,
          sha256: authorityBefore.sha256,
          bytes: authorityBefore.bytes,
        });
        try {
          const identityAfterGrant = projectRuntimeIdentityProjection(
            await engine.inspect({ type: "project.runtime_identity" }),
          );
          const authorityAfterGrant = episodeRenderMediaAuthorityProjection(
            await engine.inspect({
              type: "episode.render_media",
              input: { episodeId: request.episodeId, kind: request.kind },
            }),
            request,
          );
          assertEpisodeRenderVideoAuthority(
            request,
            identityBeforeGrant,
            authorityBefore,
            identityAfterGrant,
            authorityAfterGrant,
          );
          return {
            ok: true,
            value: episodeRenderVideoHandleProjection(
              granted,
              authorityAfterGrant,
            ),
          };
        } catch (error) {
          options.narrationMediaGrants.release(granted.mediaUrl);
          throw error;
        }
      } catch (error) {
        return problemResult(error, "render.video_unavailable");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeRenderVideoRelease,
    async (
      event,
      request: ReleaseEpisodeRenderVideoRequest,
    ): Promise<DesktopResult<null>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isReleaseEpisodeRenderVideoRequest(request)
      ) {
        return rejectedRequest();
      }
      options.narrationMediaGrants?.release(request.mediaUrl);
      return { ok: true, value: null };
    },
  );

  ipcMain.handle(
    desktopChannels.episodeRenderReveal,
    async (
      event,
      request: EpisodeRenderVideoRequest,
    ): Promise<DesktopResult<null>> => {
      if (!isTrustedMainFrame(event) || !isEpisodeRenderVideoRequest(request)) {
        return rejectedRequest();
      }
      try {
        const identityBefore = projectRuntimeIdentityProjection(
          await engine.inspect({ type: "project.runtime_identity" }),
        );
        const authorityBefore = episodeRenderMediaAuthorityProjection(
          await engine.inspect({
            type: "episode.render_media",
            input: { episodeId: request.episodeId, kind: request.kind },
          }),
          request,
        );
        const identityAfter = projectRuntimeIdentityProjection(
          await engine.inspect({ type: "project.runtime_identity" }),
        );
        const authorityAfter = episodeRenderMediaAuthorityProjection(
          await engine.inspect({
            type: "episode.render_media",
            input: { episodeId: request.episodeId, kind: request.kind },
          }),
          request,
        );
        assertEpisodeRenderVideoAuthority(
          request,
          identityBefore,
          authorityBefore,
          identityAfter,
          authorityAfter,
        );
        shell.showItemInFolder(
          join(
            identityAfter.packagePath,
            ...authorityAfter.relativePath.split("/"),
          ),
        );
        return { ok: true, value: null };
      } catch (error) {
        return problemResult(error, "render.reveal_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeDelivery,
    async (
      event,
      request: EpisodeDeliveryRequest,
    ): Promise<DesktopResult<EpisodeDeliverySnapshot>> => {
      if (!isTrustedMainFrame(event) || !isEpisodeDeliveryRequest(request)) {
        return rejectedRequest();
      }
      try {
        return {
          ok: true,
          value: await inspectEpisodeDelivery(engine, request),
        };
      } catch (error) {
        return problemResult(error, "delivery.workspace_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.episodeDeliveryExport,
    async (
      event,
      request: ExportEpisodeDeliveryRequest,
    ): Promise<DesktopResult<EpisodeDeliverySnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isExportEpisodeDeliveryRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "episode.delivery.export",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectEpisodeDelivery(engine, request),
        };
      } catch (error) {
        return problemResult(error, "delivery.export_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceEpisodeTimelinesRun,
    async (
      event,
      request: RunEpisodeTimelinesRequest,
    ): Promise<DesktopResult<ProjectEpisodeIndexSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isRunEpisodeTimelinesRequest(request)
      ) {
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
      if (!isTrustedMainFrame(event) || !isSaveEpisodeSubtitleInput(request)) {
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
      request: SaveSourceNarrationRequest,
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectSources>>>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isSaveSourceNarrationRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "source.narration.save",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return { ok: true, value: await inspectSources(engine) };
      } catch (error) {
        return problemResult(error, "source.narration_save_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceNarration,
    async (
      event,
      request: SourceNarrationRequest,
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectNarration>>>> => {
      if (!isTrustedMainFrame(event) || !isSourceNarrationRequest(request)) {
        return rejectedRequest();
      }
      try {
        return {
          ok: true,
          value: await inspectNarration(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "source.narration_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationPreviewAudio,
    async (
      event,
      request: SourceNarrationRequest,
    ): Promise<
      DesktopResult<Awaited<ReturnType<typeof inspectNarrationPreviewAudio>>>
    > => {
      if (!isTrustedMainFrame(event) || !isSourceNarrationRequest(request)) {
        return rejectedRequest();
      }
      try {
        return {
          ok: true,
          value: await inspectNarrationPreviewAudio(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "narration.preview_unavailable");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationDraftAudio,
    async (
      event,
      request: NarrationDraftAudioRequest,
    ): Promise<DesktopResult<NarrationDraftAudio>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isNarrationDraftAudioRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        if (options.narrationMediaGrants === undefined) {
          throw new Error("Narration media protocol is unavailable.");
        }
        const identityBefore = await engine.inspect({
          type: "project.runtime_identity",
        });
        assertWritableProjectRuntimeIdentity(identityBefore);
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
          value: playback,
        };
      } catch (error) {
        return problemResult(error, "narration.draft_unavailable");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationAudioRelease,
    async (
      event,
      request: ReleaseNarrationAudioRequest,
    ): Promise<DesktopResult<null>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isReleaseNarrationAudioRequest(request)
      ) {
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
      request: NarrationGenerationDesktopRequest,
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectNarration>>>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isNarrationGenerationRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "narration.preview",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectNarration(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "narration.preview_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationGenerate,
    async (
      event,
      request: GenerateNarrationRequest,
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectNarration>>>> => {
      if (!isTrustedMainFrame(event) || !isGenerateNarrationRequest(request)) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "narration.generate",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectNarration(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "narration.generate_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationCancel,
    async (
      event,
      request: SourceNarrationRequest,
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectNarration>>>> => {
      if (!isTrustedMainFrame(event) || !isSourceNarrationRequest(request)) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "narration.cancel",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectNarration(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "narration.cancel_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationLock,
    async (
      event,
      request: LockNarrationRequest,
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectNarration>>>> => {
      if (!isTrustedMainFrame(event) || !isLockNarrationRequest(request)) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "narration.lock",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectNarration(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "narration.lock_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceNarrationRetime,
    async (
      event,
      request: RetimeNarrationDraftRequest,
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectNarration>>>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isRetimeNarrationDraftRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "narration.draft.retime",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectNarration(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "narration.retime_failed");
      }
    },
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
    desktopChannels.projectNarrationVoiceCatalog,
    async (
      event,
      request?: unknown,
    ): Promise<DesktopResult<NarrationVoiceCatalogSnapshot>> => {
      if (!isTrustedMainFrame(event) || request !== undefined) {
        return rejectedRequest();
      }
      try {
        return {
          ok: true,
          value: await engine.inspect({
            type: "project.narration_voice_catalog",
          }),
        };
      } catch (error) {
        return problemResult(error, "narration.voice_catalog_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.projectNarrationVoiceGenderAssign,
    async (
      event,
      request: AssignNarrationVoiceGenderRequest,
    ): Promise<DesktopResult<NarrationVoiceCatalogSnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isAssignNarrationVoiceGenderRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "project.narration_voice_gender.assign",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await engine.inspect({
            type: "project.narration_voice_catalog",
          }),
        };
      } catch (error) {
        return problemResult(error, "narration.voice_assignment_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.projectNarrationVoicePreview,
    async (
      event,
      request: NarrationVoicePreviewRequest,
    ): Promise<DesktopResult<NarrationVoicePreviewAudio>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isNarrationVoicePreviewRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        if (options.narrationMediaGrants === undefined) {
          throw new Error("Narration media protocol is unavailable.");
        }
        await engine.execute({
          type: "project.narration_voice_preview.generate",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        const identityBefore = await engine.inspect({
          type: "project.runtime_identity",
        });
        assertWritableProjectRuntimeIdentity(identityBefore);
        const referenceBefore = await inspectNarrationVoicePreview(
          engine,
          request,
        );
        const identityAfter = await engine.inspect({
          type: "project.runtime_identity",
        });
        if (!sameRuntimeIdentity(identityBefore, identityAfter)) {
          throw new Error("Project identity changed while granting audio.");
        }
        const playback = await options.narrationMediaGrants.grant({
          projectIdentity: identityAfter,
          relativePath: referenceBefore.relativePath,
          sha256: referenceBefore.sha256,
          mediaType: referenceBefore.mediaType,
        });
        const [identityFinal, referenceFinal] = await Promise.all([
          engine.inspect({ type: "project.runtime_identity" }),
          inspectNarrationVoicePreview(engine, request),
        ]);
        if (
          !sameRuntimeIdentity(identityAfter, identityFinal) ||
          !sameNarrationVoicePreviewReference(referenceBefore, referenceFinal)
        ) {
          options.narrationMediaGrants.release(playback.playbackUrl);
          throw new Error(
            "Project voice preview changed after granting audio.",
          );
        }
        return {
          ok: true,
          value: {
            voiceId: referenceFinal.voiceId,
            playbackUrl: playback.playbackUrl,
            mediaType: "audio/mpeg",
            byteLength: playback.byteLength,
            durationMilliseconds: referenceFinal.durationMilliseconds,
          },
        };
      } catch (error) {
        return problemResult(error, "narration.voice_preview_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.projectPronunciationLexicon,
    async (
      event,
      request?: unknown,
    ): Promise<DesktopResult<PronunciationLexiconSnapshot>> => {
      if (!isTrustedMainFrame(event) || request !== undefined) {
        return rejectedRequest();
      }
      try {
        return { ok: true, value: await inspectPronunciationLexicon(engine) };
      } catch (error) {
        return problemResult(error, "pronunciation_lexicon.load_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.projectPronunciationLexiconSave,
    async (
      event,
      request: SavePronunciationLexiconRequest,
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
          input: request,
        });
        return { ok: true, value: await inspectPronunciationLexicon(engine) };
      } catch (error) {
        return problemResult(error, "pronunciation_lexicon.save_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceAnalysis,
    async (
      event,
      request: SourceAnalysisRequest,
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectAnalysis>>>> => {
      if (!isTrustedMainFrame(event) || !isSourceAnalysisRequest(request)) {
        return rejectedRequest();
      }
      try {
        return {
          ok: true,
          value: await inspectAnalysis(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "source.analysis_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceAnalysisRun,
    async (
      event,
      request: RunSourceAnalysisRequest,
    ): Promise<DesktopResult<RunSourceAnalysisResult>> => {
      if (!isTrustedMainFrame(event) || !isRunSourceAnalysisRequest(request)) {
        return rejectedRequest();
      }
      try {
        const previousRunId = await currentAnalysisRunId(
          engine,
          request.sourceId,
        );
        await engine.execute({
          type: "production.run",
          commandId: `command_${randomUUID()}`,
          input: {
            target: {
              kind: "script_analysis",
              sourceId: request.sourceId,
            },
            expectedSourceSha256: request.expectedSourceSha256,
            ...(request.intent === undefined ? {} : { intent: request.intent }),
            ...(request.confirmLockedMasterInvalidation === undefined
              ? {}
              : {
                  confirmLockedMasterInvalidation:
                    request.confirmLockedMasterInvalidation,
                }),
          },
        });
        const snapshot = await inspectAnalysis(engine, request.sourceId);
        const nextRunId = snapshot.analysis?.agentRunId ?? null;
        return {
          ok: true,
          value: {
            snapshot,
            resultDisposition:
              request.intent?.kind === "resume"
                ? "resumed"
                : previousRunId !== null && previousRunId === nextRunId
                  ? "reused"
                  : "generated",
          },
        };
      } catch (error) {
        return problemResult(error, "source.analysis_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceAnalysisCancel,
    async (
      event,
      request: CancelSourceAnalysisRequest,
    ): Promise<DesktopResult<Awaited<ReturnType<typeof inspectAnalysis>>>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isCancelSourceAnalysisRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "production.cancel",
          commandId: `command_${randomUUID()}`,
          input: {
            target: {
              kind: "script_analysis",
              sourceId: request.sourceId,
            },
            expectedRunId: request.expectedRunId,
          },
        });
        return {
          ok: true,
          value: await inspectAnalysis(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "script.analysis_cancel_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceCharacterDesigns,
    async (
      event,
      request: CharacterDesignsRequest,
    ): Promise<
      DesktopResult<Awaited<ReturnType<typeof inspectCharacterDesigns>>>
    > => {
      if (!isTrustedMainFrame(event) || !isCharacterDesignsRequest(request)) {
        return rejectedRequest();
      }
      try {
        return {
          ok: true,
          value: await inspectCharacterDesigns(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "character_designs.load_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.characterLibrary,
    async (event): Promise<DesktopResult<CharacterLibrarySnapshot>> => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        return { ok: true, value: await characterLibrary.snapshot() };
      } catch (error) {
        return characterLibraryProblemResult(
          error,
          "character_library.load_failed",
        );
      }
    },
  );

  ipcMain.handle(
    desktopChannels.chooseCharacterLibraryDirectory,
    async (event): Promise<DesktopResult<CharacterLibrarySnapshot | null>> => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        const selection = await showDirectoryDialog();
        if (selection === null) {
          return { ok: true, value: null };
        }
        return { ok: true, value: await characterLibrary.configure(selection) };
      } catch (error) {
        return characterLibraryProblemResult(
          error,
          "character_library.choose_failed",
        );
      }
    },
  );

  ipcMain.handle(
    desktopChannels.openCharacterLibrary,
    async (event): Promise<DesktopResult<null>> => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        const openFailure = await shell.openPath(
          await characterLibrary.rootForFinder(),
        );
        if (openFailure.length > 0) {
          throw new CharacterLibraryProblem("character_library.unavailable");
        }
        return { ok: true, value: null };
      } catch (error) {
        return characterLibraryProblemResult(
          error,
          "character_library.open_failed",
        );
      }
    },
  );

  ipcMain.handle(
    desktopChannels.characterLibraryPublish,
    async (
      event,
      request: PublishCharacterLibraryEntryRequest,
    ): Promise<DesktopResult<CharacterLibrarySnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isPublishCharacterLibraryEntryRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        const [project, characterDesigns] = await Promise.all([
          inspectProject(engine),
          inspectCharacterDesigns(engine, request.sourceId),
        ]);
        const design = characterDesigns.catalog?.characterDesigns.find(
          ({ id }) => id === request.characterDesignId,
        );
        const protagonist = characterDesigns.catalog?.protagonists.find(
          ({ states }) =>
            states.some(
              ({ characterDesignId }) =>
                characterDesignId === request.characterDesignId,
            ),
        );
        const state = protagonist?.states.find(
          ({ characterDesignId }) =>
            characterDesignId === request.characterDesignId,
        );
        if (
          design === undefined ||
          protagonist === undefined ||
          state === undefined ||
          design.approvalStatus !== "approved"
        ) {
          throw new ProductionProblem(
            "character_library.approval_required",
            "An approved Character Design is required before publishing to the Character Library.",
            { retryable: false },
          );
        }
        await characterLibrary.publish({
          ...(request.name === undefined ? {} : { name: request.name }),
          characterName: protagonist.name,
          stateLabel: state.label,
          triggerDescription: state.triggerDescription,
          ...(state.ageDescription === undefined
            ? {}
            : { ageDescription: state.ageDescription }),
          ...(state.clothingDescription === undefined
            ? {}
            : { clothingDescription: state.clothingDescription }),
          ...(state.formDescription === undefined
            ? {}
            : { formDescription: state.formDescription }),
          identityPrompt: design.identityPrompt,
          ...(design.referencePrompt === undefined
            ? {}
            : { referencePrompt: design.referencePrompt }),
          ...(design.negativePrompt === undefined
            ? {}
            : { negativePrompt: design.negativePrompt }),
          referenceSourcePaths: design.localReferences.map(({ relativePath }) =>
            join(project.project.packagePath, relativePath),
          ),
        });
        return { ok: true, value: await characterLibrary.snapshot() };
      } catch (error) {
        return characterLibraryProblemResult(
          error,
          "character_library.publish_failed",
        );
      }
    },
  );

  ipcMain.handle(
    desktopChannels.characterLibraryRename,
    async (
      event,
      request: RenameCharacterLibraryEntryRequest,
    ): Promise<DesktopResult<CharacterLibrarySnapshot>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isRenameCharacterLibraryEntryRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        return {
          ok: true,
          value: await characterLibrary.renameEntry(
            request.entryId,
            request.name,
          ),
        };
      } catch (error) {
        return characterLibraryProblemResult(
          error,
          "character_library.rename_failed",
        );
      }
    },
  );

  ipcMain.handle(
    desktopChannels.characterLibraryImport,
    async (
      event,
      request: ImportCharacterLibraryEntryRequest,
    ): Promise<DesktopResult<CharacterDesignDesktopMutationResult>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isImportCharacterLibraryEntryRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        const material = await characterLibrary.readImport(request.entryId);
        const [project, before] = await Promise.all([
          inspectProject(engine),
          inspectCharacterDesigns(engine, request.sourceId),
        ]);
        const catalogReceipt = await engine.execute({
          type: "characters.catalog.import_library",
          commandId: `command_${randomUUID()}`,
          input: {
            sourceId: request.sourceId,
            expectedProjectRevision: project.revision,
            expectedCatalogRevision: before.catalog?.revision ?? null,
            libraryEntryId: material.entry.id,
            draft: manualCharacterDesignDraftFromLibraryEntry(material.entry),
          },
        });
        let invalidation = characterInvalidationFromReceipt(catalogReceipt);
        let characterDesigns = await inspectCharacterDesigns(
          engine,
          request.sourceId,
        );
        const design = characterDesigns.catalog?.characterDesigns.find(
          ({ libraryEntryId }) => libraryEntryId === material.entry.id,
        );
        if (design === undefined) {
          throw new ProductionProblem(
            "character_library.import_failed",
            "The Character Library entry could not be added to this Project.",
          );
        }
        for (const sourcePath of material.referenceSourcePaths) {
          const [latestProject, latestDesigns] = await Promise.all([
            inspectProject(engine),
            inspectCharacterDesigns(engine, request.sourceId),
          ]);
          const latestCatalog = latestDesigns.catalog;
          if (latestCatalog === null) {
            throw new ProductionProblem(
              "character_library.import_failed",
              "The Character Library entry could not be materialized in this Project.",
            );
          }
          const referenceReceipt = await engine.execute({
            type: "characters.reference.import",
            commandId: `command_${randomUUID()}`,
            input: {
              sourceId: request.sourceId,
              characterDesignId: design.id,
              sourcePath,
              expectedProjectRevision: latestProject.revision,
              expectedCatalogRevision: latestCatalog.revision,
            },
          });
          invalidation = mergeCharacterInvalidation(
            invalidation,
            characterInvalidationFromReceipt(referenceReceipt),
          );
          characterDesigns = await inspectCharacterDesigns(
            engine,
            request.sourceId,
          );
        }
        return {
          ok: true,
          value: { snapshot: characterDesigns, invalidation },
        };
      } catch (error) {
        return characterLibraryProblemResult(
          error,
          "character_library.import_failed",
        );
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceCharacterDesignsRun,
    async (
      event,
      request: RunCharacterDesignsRequest,
    ): Promise<
      DesktopResult<Awaited<ReturnType<typeof inspectCharacterDesigns>>>
    > => {
      if (
        !isTrustedMainFrame(event) ||
        !isRunCharacterDesignsRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "production.run",
          commandId: `command_${randomUUID()}`,
          input: {
            target: {
              kind: "character_designs",
              sourceId: request.sourceId,
            },
            expectedSourceSha256: request.expectedSourceSha256,
          },
        });
        return {
          ok: true,
          value: await inspectCharacterDesigns(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "character_designs.run_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceCharacterDesignsManualCreate,
    async (
      event,
      request: CreateManualCharacterDesignsRequest,
    ): Promise<DesktopResult<CharacterDesignDesktopMutationResult>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isCreateManualCharacterDesignsRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        const receipt = await engine.execute({
          type: "characters.catalog.create_manual",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: {
            snapshot: await inspectCharacterDesigns(engine, request.sourceId),
            invalidation: characterInvalidationFromReceipt(receipt),
          },
        };
      } catch (error) {
        return problemResult(error, "character_designs.manual_create_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceCharacterDesignsChange,
    async (
      event,
      request: ChangeCharacterDesignsRequest,
    ): Promise<DesktopResult<CharacterDesignDesktopMutationResult>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isChangeCharacterDesignsRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        const receipt = await engine.execute({
          type: "characters.catalog.change",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: {
            snapshot: await inspectCharacterDesigns(engine, request.sourceId),
            invalidation: characterInvalidationFromReceipt(receipt),
          },
        };
      } catch (error) {
        return problemResult(error, "character_designs.change_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceCharacterReferenceGenerate,
    async (
      event,
      request: CharacterReferenceGenerationRequest,
    ): Promise<
      DesktopResult<Awaited<ReturnType<typeof inspectCharacterDesigns>>>
    > => {
      if (
        !isTrustedMainFrame(event) ||
        !isCharacterReferenceGenerationRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "characters.reference.generate",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectCharacterDesigns(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "character_reference.generate_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceCharacterReferenceContinue,
    async (
      event,
      request: CharacterReferenceGenerationRequest,
    ): Promise<
      DesktopResult<Awaited<ReturnType<typeof inspectCharacterDesigns>>>
    > => {
      if (
        !isTrustedMainFrame(event) ||
        !isCharacterReferenceGenerationRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "characters.reference.continue",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectCharacterDesigns(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "character_reference.continue_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.sourceCharacterReferenceAbandon,
    async (
      event,
      request: CharacterReferenceGenerationRequest,
    ): Promise<
      DesktopResult<Awaited<ReturnType<typeof inspectCharacterDesigns>>>
    > => {
      if (
        !isTrustedMainFrame(event) ||
        !isCharacterReferenceGenerationRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await engine.execute({
          type: "characters.reference.abandon",
          commandId: `command_${randomUUID()}`,
          input: request,
        });
        return {
          ok: true,
          value: await inspectCharacterDesigns(engine, request.sourceId),
        };
      } catch (error) {
        return problemResult(error, "character_reference.abandon_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.chooseAndImportCharacterReference,
    async (
      event,
      request: ImportCharacterReferenceRequest,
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
          input: { ...request, sourcePath },
        });
        return {
          ok: true,
          value: {
            snapshot: await inspectCharacterDesigns(engine, request.sourceId),
            invalidation: characterInvalidationFromReceipt(receipt),
          },
        };
      } catch (error) {
        return problemResult(error, "character_reference.import_failed");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.characterReferenceImage,
    async (
      event,
      request: CharacterReferenceImageRequest,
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
          request.sourceId,
        );
        const design = snapshot.catalog?.characterDesigns.find(
          ({ id }) => id === request.characterDesignId,
        );
        const reference = design?.localReferences.find(
          ({ id }) => id === request.referenceId,
        );
        if (reference === undefined) {
          throw new Error("character_reference.preview_unavailable");
        }
        const candidate = await readLocalReferenceCandidate(
          join(project.project.packagePath, reference.relativePath),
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
            imageBytes: new Uint8Array(candidate.bytes),
          },
        };
      } catch (error) {
        return problemResult(error, "character_reference.preview_unavailable");
      }
    },
  );

  ipcMain.handle(
    desktopChannels.retryEngineRecovery,
    async (
      event,
    ): Promise<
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
    },
  );
}

function isCreateProjectRequest(value: unknown): value is CreateProjectRequest {
  return (
    typeof value === "object" &&
    value !== null &&
    (Object.keys(value).sort().join(",") === "primaryAspectRatio,title" ||
      Object.keys(value).sort().join(",") ===
        "primaryAspectRatio,stylePrefix,title") &&
    "title" in value &&
    typeof value.title === "string" &&
    "primaryAspectRatio" in value &&
    (value.primaryAspectRatio === "9:16" ||
      value.primaryAspectRatio === "16:9") &&
    (!("stylePrefix" in value) || isImageStylePrefix(value.stylePrefix))
  );
}

function isImportSourceScriptRequest(
  value: unknown,
): value is ImportSourceScriptRequest {
  return (
    hasExactObjectKeys(value, ["expectedProjectRevision"]) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision)
  );
}

function isReplaceSourceScriptRequest(
  value: unknown,
): value is ReplaceSourceScriptRequest {
  return (
    (hasExactObjectKeys(value, ["expectedSourceSha256", "sourceId"]) ||
      hasExactObjectKeys(value, [
        "confirmLockedMasterInvalidation",
        "expectedSourceSha256",
        "sourceId",
      ])) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedSourceSha256 === "string" &&
    sha256Pattern.test(value.expectedSourceSha256) &&
    (!("confirmLockedMasterInvalidation" in value) ||
      typeof value.confirmLockedMasterInvalidation === "boolean")
  );
}

function isSourceAnalysisRequest(
  value: unknown,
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

function isEpisodeBgmRequest(value: unknown): value is EpisodeBgmRequest {
  return (
    hasExactObjectKeys(value, ["episodeId"]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId)
  );
}

function isEpisodeStoryboardRequest(
  value: unknown,
): value is EpisodeStoryboardRequest {
  return (
    hasExactObjectKeys(value, ["episodeId"]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId)
  );
}

function isGenerateEpisodeStoryboardRequest(
  value: unknown,
): value is GenerateEpisodeStoryboardRequest {
  return (
    (hasExactObjectKeys(value, [
      "episodeId",
      "expectedProjectRevision",
      "expectedTimelineRevision",
    ]) ||
      hasExactObjectKeys(value, [
        "approvalMode",
        "episodeId",
        "expectedProjectRevision",
        "expectedTimelineRevision",
      ])) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    Number.isSafeInteger(value.expectedTimelineRevision) &&
    (value.expectedTimelineRevision as number) >= 1 &&
    (!Object.hasOwn(value, "approvalMode") ||
      value.approvalMode === "automatic" ||
      value.approvalMode === "manual")
  );
}

function isSaveEpisodeStoryboardShotRequest(
  value: unknown,
): value is SaveEpisodeStoryboardShotRequest {
  return (
    hasExactObjectKeys(value, [
      "episodeId",
      "expectedProjectRevision",
      "expectedStoryboardRevision",
      "patch",
      "shotId",
    ]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId) &&
    typeof value.shotId === "string" &&
    storyboardShotIdPattern.test(value.shotId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    Number.isSafeInteger(value.expectedStoryboardRevision) &&
    (value.expectedStoryboardRevision as number) >= 1 &&
    isStoryboardShotPatch(value.patch)
  );
}

function isUpdateEpisodeCandidateImageModelRequest(
  value: unknown,
): value is UpdateEpisodeCandidateImageModelRequest {
  return (
    hasExactObjectKeys(value, [
      "episodeId",
      "expectedProjectRevision",
      "model",
    ]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    (value.model === "jimeng-4.0" ||
      value.model === "jimeng-4.1" ||
      value.model === "jimeng-4.5" ||
      value.model === "jimeng-4.6" ||
      value.model === "jimeng-5.0-lite")
  );
}

function isRetryEpisodeStoryboardShotRequest(
  value: unknown,
): value is RetryEpisodeStoryboardShotRequest {
  return (
    hasExactObjectKeys(value, [
      "episodeId",
      "expectedProjectRevision",
      "expectedStoryboardRevision",
      "shotId",
    ]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId) &&
    typeof value.shotId === "string" &&
    storyboardShotIdPattern.test(value.shotId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    Number.isSafeInteger(value.expectedStoryboardRevision) &&
    (value.expectedStoryboardRevision as number) >= 1
  );
}

function isApproveEpisodeStoryboardRequest(
  value: unknown,
): value is ApproveEpisodeStoryboardRequest {
  return (
    hasExactObjectKeys(value, [
      "episodeId",
      "expectedProjectRevision",
      "expectedStoryboardRevision",
    ]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    Number.isSafeInteger(value.expectedStoryboardRevision) &&
    (value.expectedStoryboardRevision as number) >= 1
  );
}

function isEpisodeCandidateImagesRequest(
  value: unknown,
): value is EpisodeCandidateImagesRequest {
  return (
    hasExactObjectKeys(value, ["episodeId"]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId)
  );
}

function isCompileEpisodeCandidateImagePromptsRequest(
  value: unknown,
): value is CompileEpisodeCandidateImagePromptsRequest {
  return (
    hasExactObjectKeys(value, ["episodeId", "expectedProjectRevision"]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision)
  );
}

function isGenerateEpisodeCandidateImagesRequest(
  value: unknown,
): value is GenerateEpisodeCandidateImagesRequest {
  return (
    hasExactObjectKeys(value, [
      "episodeId",
      "expectedProjectRevision",
      "expectedPromptManifestRevision",
    ]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    Number.isSafeInteger(value.expectedPromptManifestRevision) &&
    (value.expectedPromptManifestRevision as number) >= 1
  );
}

function isRetryEpisodeCandidateImageShotRequest(
  value: unknown,
): value is RetryEpisodeCandidateImageShotRequest {
  return (
    hasExactObjectKeys(value, [
      "episodeId",
      "expectedProjectRevision",
      "expectedPromptManifestRevision",
      "shotId",
    ]) &&
    typeof value.shotId === "string" &&
    storyboardShotIdPattern.test(value.shotId) &&
    isGenerateEpisodeCandidateImagesRequest({
      episodeId: value.episodeId,
      expectedProjectRevision: value.expectedProjectRevision,
      expectedPromptManifestRevision: value.expectedPromptManifestRevision,
    })
  );
}

function isSelectEpisodeCandidateImageRequest(
  value: unknown,
): value is SelectEpisodeCandidateImageRequest {
  if (
    !hasExactObjectKeys(value, [
      "candidateArtifactSha256",
      "candidateId",
      "candidateOrdinal",
      "episodeId",
      "expectedCandidateManifestRevision",
      "expectedProjectRevision",
      "expectedSelectionManifestRevision",
      "generationInputSha256",
      "shotId",
    ]) ||
    typeof value.episodeId !== "string" ||
    !episodeIdPattern.test(value.episodeId) ||
    typeof value.shotId !== "string" ||
    !storyboardShotIdPattern.test(value.shotId) ||
    !Number.isSafeInteger(value.candidateOrdinal) ||
    ![1, 2, 3, 4].includes(value.candidateOrdinal as number) ||
    typeof value.candidateId !== "string" ||
    value.candidateId !==
      `candidate_${value.shotId.slice("shot_".length)}_${String(value.candidateOrdinal).padStart(2, "0")}` ||
    typeof value.generationInputSha256 !== "string" ||
    !sha256Pattern.test(value.generationInputSha256) ||
    typeof value.candidateArtifactSha256 !== "string" ||
    !sha256Pattern.test(value.candidateArtifactSha256) ||
    typeof value.expectedProjectRevision !== "string" ||
    !sha256Pattern.test(value.expectedProjectRevision)
  ) {
    return false;
  }
  return (
    isPositiveSafeInteger(value.expectedCandidateManifestRevision) &&
    isPositiveSafeInteger(value.expectedSelectionManifestRevision)
  );
}

function isEpisodeCandidateImagePreviewRequest(
  value: unknown,
): value is EpisodeCandidateImagePreviewRequest {
  return (
    hasExactObjectKeys(value, [
      "candidateId",
      "episodeId",
      "expectedCandidateManifestRevision",
      "expectedCandidateSha256",
      "expectedProjectRevision",
      "shotId",
    ]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId) &&
    typeof value.shotId === "string" &&
    storyboardShotIdPattern.test(value.shotId) &&
    typeof value.candidateId === "string" &&
    candidateIdMatchesShot(value.candidateId, value.shotId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    isPositiveSafeInteger(value.expectedCandidateManifestRevision) &&
    typeof value.expectedCandidateSha256 === "string" &&
    sha256Pattern.test(value.expectedCandidateSha256)
  );
}

function isReleaseEpisodeCandidateImagePreviewRequest(
  value: unknown,
): value is ReleaseEpisodeCandidateImagePreviewRequest {
  return (
    hasExactObjectKeys(value, ["mediaUrl"]) &&
    typeof value.mediaUrl === "string" &&
    /^static-comic-media:\/\/image\/[a-f0-9]{32}$/u.test(value.mediaUrl)
  );
}

function isEpisodeRenderRequest(value: unknown): value is EpisodeRenderRequest {
  return (
    hasExactObjectKeys(value, ["episodeId"]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId)
  );
}

function isStartEpisodeRenderRequest(
  value: unknown,
): value is StartEpisodeRenderRequest {
  return (
    hasExactObjectKeys(value, [
      "episodeId",
      "expectedCandidateManifestRevision",
      "expectedProjectRevision",
      "expectedSelectionManifestRevision",
      "expectedTimelineRevision",
      "target",
    ]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId) &&
    (value.target === "preview" || value.target === "final") &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    isPositiveSafeInteger(value.expectedTimelineRevision) &&
    isPositiveSafeInteger(value.expectedCandidateManifestRevision) &&
    isPositiveSafeInteger(value.expectedSelectionManifestRevision)
  );
}

function isCancelEpisodeRenderRequest(
  value: unknown,
): value is CancelEpisodeRenderRequest {
  return (
    hasExactObjectKeys(value, ["episodeId", "runId"]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId) &&
    typeof value.runId === "string" &&
    /^[A-Za-z][A-Za-z0-9._-]{0,191}$/u.test(value.runId)
  );
}

function isEpisodeRenderVideoRequest(
  value: unknown,
): value is EpisodeRenderVideoRequest {
  return (
    hasExactObjectKeys(value, [
      "episodeId",
      "expectedProjectRevision",
      "expectedSha256",
      "expectedTimelineRevision",
      "kind",
    ]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId) &&
    (value.kind === "preview" || value.kind === "final") &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    isPositiveSafeInteger(value.expectedTimelineRevision) &&
    typeof value.expectedSha256 === "string" &&
    sha256Pattern.test(value.expectedSha256)
  );
}

function isReleaseEpisodeRenderVideoRequest(
  value: unknown,
): value is ReleaseEpisodeRenderVideoRequest {
  return (
    hasExactObjectKeys(value, ["mediaUrl"]) &&
    typeof value.mediaUrl === "string" &&
    /^static-comic-media:\/\/video\/[a-f0-9]{32}$/u.test(value.mediaUrl)
  );
}

function isEpisodeDeliveryRequest(
  value: unknown,
): value is EpisodeDeliveryRequest {
  return (
    hasExactObjectKeys(value, ["episodeId"]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId)
  );
}

function isExportEpisodeDeliveryRequest(
  value: unknown,
): value is ExportEpisodeDeliveryRequest {
  return (
    hasExactObjectKeys(value, [
      "episodeId",
      "expectedFinalVideoSha256",
      "expectedProjectRevision",
      "expectedTimelineRevision",
    ]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    isPositiveSafeInteger(value.expectedTimelineRevision) &&
    typeof value.expectedFinalVideoSha256 === "string" &&
    sha256Pattern.test(value.expectedFinalVideoSha256)
  );
}

function candidateIdMatchesShot(candidateId: string, shotId: string): boolean {
  return [1, 2, 3, 4].some(
    (ordinal) =>
      candidateId ===
      `candidate_${shotId.slice("shot_".length)}_${String(ordinal).padStart(2, "0")}`,
  );
}

function isImportEpisodeBgmRequest(
  value: unknown,
): value is ImportEpisodeBgmRequest {
  return (
    hasExactObjectKeys(value, [
      "episodeId",
      "expectedProjectRevision",
      "expectedTimelineRevision",
    ]) &&
    typeof value.episodeId === "string" &&
    episodeIdPattern.test(value.episodeId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    Number.isSafeInteger(value.expectedTimelineRevision) &&
    (value.expectedTimelineRevision as number) >= 1
  );
}

function isSaveEpisodeBgmPlanRequest(
  value: unknown,
): value is SaveEpisodeBgmPlanRequest {
  return (
    hasExactObjectKeys(value, [
      "episodeId",
      "expectedProjectRevision",
      "expectedTimelineRevision",
      "plan",
    ]) &&
    isImportEpisodeBgmRequest({
      episodeId: value.episodeId,
      expectedProjectRevision: value.expectedProjectRevision,
      expectedTimelineRevision: value.expectedTimelineRevision,
    }) &&
    isEpisodeBgmMixPlan(value.plan)
  );
}

function isGenerateEpisodeBgmRoughMixRequest(
  value: unknown,
): value is GenerateEpisodeBgmRoughMixRequest {
  return (
    hasExactObjectKeys(value, [
      "episodeId",
      "expectedProjectRevision",
      "expectedTimelineRevision",
      "snapToleranceFrames",
    ]) &&
    isImportEpisodeBgmRequest({
      episodeId: value.episodeId,
      expectedProjectRevision: value.expectedProjectRevision,
      expectedTimelineRevision: value.expectedTimelineRevision,
    }) &&
    Number.isSafeInteger(value.snapToleranceFrames) &&
    (value.snapToleranceFrames as number) >= 0 &&
    (value.snapToleranceFrames as number) <= 90
  );
}

function isEpisodeBgmAudioRequest(
  value: unknown,
): value is EpisodeBgmAudioRequest {
  if (
    !hasExactObjectKeys(value, [
      "episodeId",
      "expectedProjectRevision",
      "expectedTimelineRevision",
      "target",
    ]) ||
    !isImportEpisodeBgmRequest({
      episodeId: value.episodeId,
      expectedProjectRevision: value.expectedProjectRevision,
      expectedTimelineRevision: value.expectedTimelineRevision,
    }) ||
    typeof value.target !== "object" ||
    value.target === null ||
    !("kind" in value.target)
  ) {
    return false;
  }
  const target = value.target;
  if (target.kind === "rough_mix") {
    return hasExactObjectKeys(target, ["kind"]);
  }
  if (
    target.kind !== "track" ||
    !hasExactObjectKeys(target, ["kind", "trackId"]) ||
    !("trackId" in target)
  ) {
    return false;
  }
  return (
    typeof target.trackId === "string" &&
    bgmWorkspaceTrackIdPattern.test(target.trackId)
  );
}

function assertEpisodeBgmAudioAuthority(
  request: EpisodeBgmAudioRequest,
  authority: EngineEpisodeBgmWorkspaceSnapshot,
): void {
  if (authority.projectRevision !== request.expectedProjectRevision) {
    throw new ProductionProblem(
      "project.revision_stale",
      "The Project changed since the BGM playback request was created.",
    );
  }
  if (authority.timelineRevision !== request.expectedTimelineRevision) {
    throw new ProductionProblem(
      "episode.timeline_revision_stale",
      "The Timeline changed since the BGM playback request was created.",
    );
  }
}

function isReleaseEpisodeBgmAudioRequest(
  value: unknown,
): value is ReleaseEpisodeBgmAudioRequest {
  return (
    hasExactObjectKeys(value, ["playbackUrl"]) &&
    typeof value.playbackUrl === "string" &&
    /^static-comic-media:\/\/audio\/[a-f0-9]{32}$/u.test(value.playbackUrl)
  );
}

function isEpisodeBgmMixPlan(
  value: unknown,
): value is SaveEpisodeBgmPlanRequest["plan"] {
  if (
    !hasExactObjectKeys(value, ["clips", "ducking", "snapToleranceFrames"]) ||
    !Number.isSafeInteger(value.snapToleranceFrames) ||
    (value.snapToleranceFrames as number) < 0 ||
    (value.snapToleranceFrames as number) > 90 ||
    !isEpisodeBgmDucking(value.ducking) ||
    !Array.isArray(value.clips) ||
    value.clips.length > 128
  ) {
    return false;
  }
  return value.clips.every(isEpisodeBgmClip);
}

function isEpisodeBgmDucking(
  value: unknown,
): value is SaveEpisodeBgmPlanRequest["plan"]["ducking"] {
  return (
    hasExactObjectKeys(value, [
      "attackFrames",
      "enabled",
      "releaseFrames",
      "targetGainDb",
    ]) &&
    value.enabled === true &&
    isFiniteNumberInRange(value.targetGainDb, -60, 0) &&
    isNonNegativeSafeInteger(value.attackFrames) &&
    isNonNegativeSafeInteger(value.releaseFrames)
  );
}

function isEpisodeBgmClip(
  value: unknown,
): value is SaveEpisodeBgmPlanRequest["plan"]["clips"][number] {
  if (
    !hasRequiredAllowedKeys(
      value,
      [
        "gainDb",
        "id",
        "loop",
        "sourceEndFrame",
        "sourceStartFrame",
        "timelineEndFrame",
        "timelineStartFrame",
        "trackId",
      ],
      [
        "fadeInFrames",
        "fadeOutFrames",
        "gainDb",
        "id",
        "loop",
        "sourceEndFrame",
        "sourceStartFrame",
        "timelineEndFrame",
        "timelineStartFrame",
        "trackId",
      ],
    ) ||
    typeof value.id !== "string" ||
    !bgmClipIdPattern.test(value.id) ||
    typeof value.trackId !== "string" ||
    !bgmWorkspaceTrackIdPattern.test(value.trackId) ||
    !isNonNegativeSafeInteger(value.timelineStartFrame) ||
    !isPositiveSafeInteger(value.timelineEndFrame) ||
    (value.timelineEndFrame as number) <=
      (value.timelineStartFrame as number) ||
    !isNonNegativeSafeInteger(value.sourceStartFrame) ||
    !isPositiveSafeInteger(value.sourceEndFrame) ||
    (value.sourceEndFrame as number) <= (value.sourceStartFrame as number) ||
    !isFiniteNumberInRange(value.gainDb, -60, 12) ||
    typeof value.loop !== "boolean"
  ) {
    return false;
  }
  return (
    (!Object.hasOwn(value, "fadeInFrames") ||
      isNonNegativeSafeInteger(value.fadeInFrames)) &&
    (!Object.hasOwn(value, "fadeOutFrames") ||
      isNonNegativeSafeInteger(value.fadeOutFrames))
  );
}

function isFiniteNumberInRange(
  value: unknown,
  minimum: number,
  maximum: number,
): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= minimum &&
    value <= maximum
  );
}

function projectEpisodeBgmWorkspace(
  value: EngineEpisodeBgmWorkspaceSnapshot,
): EpisodeBgmWorkspaceSnapshot {
  const trackIdsByArtifact = new Map(
    value.tracks.map((track, index) => [
      track.artifactId,
      episodeBgmTrackId(index),
    ]),
  );
  return {
    projectRevision: value.projectRevision,
    timelineRevision: value.timelineRevision,
    episodeId: value.episodeId,
    status: value.status,
    fps: value.fps,
    snapToleranceFrames: value.snapToleranceFrames,
    ducking: { ...value.ducking },
    tracks: value.tracks.map((track, index) => ({
      trackId: episodeBgmTrackId(index),
      originalFilename: track.originalFilename,
      mediaType: track.mediaType,
      durationFrames: track.durationFrames,
      sampleRateHz: track.sampleRateHz,
      channels: track.channels,
      bpm: track.bpm,
      integratedLoudnessLufs: track.integratedLoudnessLufs,
      waveform: track.waveform.slice(),
      beats: track.beats.map((beat) => ({ ...beat })),
      sections: track.sections.map((section) => ({ ...section })),
    })),
    clips: value.clips.map(({ artifactId, ...clip }) => {
      const trackId = trackIdsByArtifact.get(artifactId);
      if (trackId === undefined) {
        throw new Error("BGM clip references an unknown track.");
      }
      return { ...clip, trackId };
    }),
    roughMix:
      value.roughMix === null
        ? null
        : {
            mediaType: value.roughMix.mediaType,
            durationFrames: value.roughMix.durationFrames,
            sampleRateHz: value.roughMix.sampleRateHz,
            channels: value.roughMix.channels,
            integratedLoudnessLufs: value.roughMix.integratedLoudnessLufs,
          },
    problem: value.problem === null ? null : { ...value.problem },
  };
}

function episodeBgmTrackId(index: number): string {
  return `bgm_track_${String(index + 1).padStart(2, "0")}`;
}

function resolveEpisodeBgmPlan(
  request: SaveEpisodeBgmPlanRequest,
  authority: EngineEpisodeBgmWorkspaceSnapshot,
): BgmBeatMapDocument["mixPlan"] {
  if (authority.projectRevision !== request.expectedProjectRevision) {
    throw new ProductionProblem(
      "project.revision_stale",
      "The Project changed since the BGM workspace was opened.",
    );
  }
  if (authority.timelineRevision !== request.expectedTimelineRevision) {
    throw new ProductionProblem(
      "episode.timeline_revision_stale",
      "The Timeline changed since the BGM workspace was opened.",
    );
  }
  return {
    snapToleranceFrames: request.plan.snapToleranceFrames,
    ducking: { ...request.plan.ducking },
    clips: request.plan.clips.map(({ trackId, ...clip }) => ({
      ...clip,
      artifactId: resolveEpisodeBgmTrackArtifact(trackId, authority),
    })),
  };
}

function resolveEpisodeBgmTrackArtifact(
  trackId: string,
  authority: EngineEpisodeBgmWorkspaceSnapshot,
): string {
  const track = authority.tracks.find(
    (_candidate, index) => episodeBgmTrackId(index) === trackId,
  );
  if (track === undefined) {
    throw new ProductionProblem(
      "bgm.track_unavailable",
      "The selected BGM track is no longer available.",
    );
  }
  return track.artifactId;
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
  value: unknown,
): value is SaveSourceNarrationRequest {
  return (
    (hasExactObjectKeys(value, [
      "expectedProjectRevision",
      "expectedSourceSha256",
      "narrationText",
      "sourceId",
    ]) ||
      hasExactObjectKeys(value, [
        "confirmLockedMasterInvalidation",
        "expectedProjectRevision",
        "expectedSourceSha256",
        "narrationText",
        "sourceId",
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
  value: unknown,
): value is SourceNarrationRequest {
  return hasExactObjectKeys(value, ["sourceId"]) && isSourceId(value.sourceId);
}

function isNarrationDraftAudioRequest(
  value: unknown,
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
  left: ProjectRuntimeIdentity,
  right: ProjectRuntimeIdentity,
): boolean {
  return (
    left.schemaVersion === right.schemaVersion &&
    left.projectId === right.projectId &&
    left.packagePath === right.packagePath &&
    left.device === right.device &&
    left.inode === right.inode
  );
}

function isSavePronunciationLexiconRequest(
  value: unknown,
): value is SavePronunciationLexiconRequest {
  return (
    hasExactObjectKeys(value, ["entries", "expectedProjectRevision"]) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    isNarrationPronunciationDictionary(value.entries)
  );
}

function isAssignNarrationVoiceGenderRequest(
  value: unknown,
): value is AssignNarrationVoiceGenderRequest {
  return (
    hasExactObjectKeys(value, ["gender", "voiceId"]) &&
    isPortableIdentifier(value.voiceId, 256) &&
    (value.gender === "male" || value.gender === "female")
  );
}

function isNarrationVoicePreviewRequest(
  value: unknown,
): value is NarrationVoicePreviewRequest {
  return (
    hasExactObjectKeys(value, ["voiceId"]) &&
    isPortableIdentifier(value.voiceId, 256)
  );
}

function isNarrationGenerationRequest(
  value: unknown,
): value is NarrationGenerationDesktopRequest {
  return (
    (hasExactObjectKeys(value, [
      "expectedSourceSha256",
      "pausesSeconds",
      "preferredCharactersPerMinute",
      "sourceId",
      "voice",
    ]) ||
      hasExactObjectKeys(value, [
        "expectedSourceSha256",
        "pausesSeconds",
        "preferredCharactersPerMinute",
        "pronunciationDictionary",
        "sourceId",
        "voice",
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
  value: unknown,
): value is GenerateNarrationRequest {
  if (
    !hasRequiredAndOptionalObjectKeys(
      value,
      [
        "confirmLockedMasterInvalidation",
        "expectedSourceSha256",
        "pausesSeconds",
        "preferredCharactersPerMinute",
        "sourceId",
        "voice",
      ],
      ["confirmedUncertainGenerationId", "pronunciationDictionary"],
    ) ||
    typeof value.confirmLockedMasterInvalidation !== "boolean" ||
    ("confirmedUncertainGenerationId" in value &&
      (typeof value.confirmedUncertainGenerationId !== "string" ||
        !narrationGenerationIdPattern.test(
          value.confirmedUncertainGenerationId,
        )))
  ) {
    return false;
  }
  const {
    confirmLockedMasterInvalidation: _confirmation,
    confirmedUncertainGenerationId: _uncertainGenerationId,
    ...base
  } = value;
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

function isRetimeNarrationDraftRequest(
  value: unknown,
): value is RetimeNarrationDraftRequest {
  return (
    hasExactObjectKeys(value, [
      "expectedGenerationId",
      "sourceId",
      "speedRatio",
    ]) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedGenerationId === "string" &&
    narrationGenerationIdPattern.test(value.expectedGenerationId) &&
    typeof value.speedRatio === "number" &&
    Number.isFinite(value.speedRatio) &&
    value.speedRatio >= 0.75 &&
    value.speedRatio <= 1.25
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
  value: unknown,
): value is NarrationGenerationDesktopRequest["voice"] {
  return (
    hasExactObjectKeys(value, ["gender", "id"]) &&
    (value.gender === "male" || value.gender === "female") &&
    isPortableIdentifier(value.id, 128)
  );
}

function isNarrationPauses(
  value: unknown,
): value is NarrationGenerationDesktopRequest["pausesSeconds"] {
  return (
    hasExactObjectKeys(value, [
      "interSentence",
      "intraSentence",
      "paragraph",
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
  maximum: number,
): boolean {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= minimum &&
    value <= maximum
  );
}

function isRunSourceAnalysisRequest(
  value: unknown,
): value is RunSourceAnalysisRequest {
  return (
    hasRequiredAllowedKeys(
      value,
      ["expectedSourceSha256", "sourceId"],
      [
        "confirmLockedMasterInvalidation",
        "expectedSourceSha256",
        "intent",
        "sourceId",
      ],
    ) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedSourceSha256 === "string" &&
    sha256Pattern.test(value.expectedSourceSha256) &&
    (!("confirmLockedMasterInvalidation" in value) ||
      typeof value.confirmLockedMasterInvalidation === "boolean") &&
    (!("intent" in value) || isRunSourceAnalysisIntent(value.intent))
  );
}

function isRunSourceAnalysisIntent(
  value: unknown,
): value is NonNullable<RunSourceAnalysisRequest["intent"]> {
  return (
    (hasExactObjectKeys(value, ["kind"]) && value.kind === "start") ||
    (hasExactObjectKeys(value, ["expectedRunId", "kind"]) &&
      (value.kind === "resume" || value.kind === "retry") &&
      typeof value.expectedRunId === "string" &&
      agentRunIdPattern.test(value.expectedRunId))
  );
}

function isCancelSourceAnalysisRequest(
  value: unknown,
): value is CancelSourceAnalysisRequest {
  return (
    hasExactObjectKeys(value, ["expectedRunId", "sourceId"]) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedRunId === "string" &&
    agentRunIdPattern.test(value.expectedRunId)
  );
}

function isCharacterDesignsRequest(
  value: unknown,
): value is CharacterDesignsRequest {
  return hasExactObjectKeys(value, ["sourceId"]) && isSourceId(value.sourceId);
}

function isRunCharacterDesignsRequest(
  value: unknown,
): value is RunCharacterDesignsRequest {
  return (
    hasExactObjectKeys(value, ["expectedSourceSha256", "sourceId"]) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedSourceSha256 === "string" &&
    sha256Pattern.test(value.expectedSourceSha256)
  );
}

function isCreateManualCharacterDesignsRequest(
  value: unknown,
): value is CreateManualCharacterDesignsRequest {
  return (
    hasExactObjectKeys(value, [
      "draft",
      "expectedProjectRevision",
      "sourceId",
    ]) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    isManualCharacterDesignDraft(value.draft)
  );
}

function isManualCharacterDesignDraft(
  value: unknown,
): value is ManualCharacterDesignDraft {
  if (
    !hasRequiredAllowedKeys(
      value,
      ["identityPrompt", "name", "stateLabel", "triggerDescription"],
      [
        "ageDescription",
        "clothingDescription",
        "formDescription",
        "identityPrompt",
        "name",
        "negativePrompt",
        "referencePrompt",
        "stateLabel",
        "triggerDescription",
      ],
    ) ||
    !isBoundedCatalogText(value.name, 256) ||
    !isBoundedCatalogText(value.stateLabel, 256) ||
    !isBoundedCatalogText(value.triggerDescription, 4_096) ||
    !isBoundedCatalogText(value.identityPrompt, 4_096) ||
    !isOptionalCatalogText(value, "ageDescription") ||
    !isOptionalCatalogText(value, "clothingDescription") ||
    !isOptionalCatalogText(value, "formDescription") ||
    !isOptionalCatalogText(value, "referencePrompt") ||
    !isOptionalCatalogText(value, "negativePrompt")
  ) {
    return false;
  }
  return (
    Object.hasOwn(value, "ageDescription") ||
    Object.hasOwn(value, "clothingDescription") ||
    Object.hasOwn(value, "formDescription")
  );
}

function isChangeCharacterDesignsRequest(
  value: unknown,
): value is ChangeCharacterDesignsRequest {
  return (
    hasExactObjectKeys(value, [
      "change",
      "expectedCatalogRevision",
      "expectedProjectRevision",
      "sourceId",
    ]) &&
    isSourceId(value.sourceId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    isCatalogRevision(value.expectedCatalogRevision) &&
    isCharacterDesignCatalogChange(value.change)
  );
}

function isCharacterReferenceGenerationRequest(
  value: unknown,
): value is CharacterReferenceGenerationRequest {
  return (
    hasExactObjectKeys(value, [
      "characterDesignId",
      "expectedCatalogRevision",
      "expectedProjectRevision",
      "sourceId",
    ]) &&
    isSourceId(value.sourceId) &&
    isCharacterDesignId(value.characterDesignId) &&
    typeof value.expectedProjectRevision === "string" &&
    sha256Pattern.test(value.expectedProjectRevision) &&
    isCatalogRevision(value.expectedCatalogRevision)
  );
}

function isImportCharacterReferenceRequest(
  value: unknown,
): value is ImportCharacterReferenceRequest {
  return isCharacterReferenceGenerationRequest(value);
}

function isPublishCharacterLibraryEntryRequest(
  value: unknown,
): value is PublishCharacterLibraryEntryRequest {
  return (
    hasRequiredAllowedKeys(
      value,
      ["characterDesignId", "sourceId"],
      ["characterDesignId", "name", "sourceId"],
    ) &&
    isSourceId(value.sourceId) &&
    isCharacterDesignId(value.characterDesignId) &&
    (!Object.hasOwn(value, "name") || isBoundedCatalogText(value.name, 256))
  );
}

function isRenameCharacterLibraryEntryRequest(
  value: unknown,
): value is RenameCharacterLibraryEntryRequest {
  return (
    hasExactObjectKeys(value, ["entryId", "name"]) &&
    isCharacterLibraryEntryId(value.entryId) &&
    isBoundedCatalogText(value.name, 256)
  );
}

function isImportCharacterLibraryEntryRequest(
  value: unknown,
): value is ImportCharacterLibraryEntryRequest {
  return (
    hasExactObjectKeys(value, ["entryId", "sourceId"]) &&
    isSourceId(value.sourceId) &&
    isCharacterLibraryEntryId(value.entryId)
  );
}

function isCharacterReferenceImageRequest(
  value: unknown,
): value is CharacterReferenceImageRequest {
  return (
    hasExactObjectKeys(value, [
      "characterDesignId",
      "referenceId",
      "sourceId",
    ]) &&
    isSourceId(value.sourceId) &&
    isCharacterDesignId(value.characterDesignId) &&
    isLocalReferenceId(value.referenceId)
  );
}

function isCharacterDesignCatalogChange(
  value: unknown,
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
            "referencePrompt",
            "type",
          ],
        ) &&
        Object.keys(change).length >= 3 &&
        isCharacterDesignId(change.characterDesignId) &&
        (!Object.hasOwn(change, "identityPrompt") ||
          isBoundedCatalogText(change.identityPrompt, 4_096)) &&
        (!Object.hasOwn(change, "referencePrompt") ||
          change.referencePrompt === null ||
          isBoundedCatalogText(change.referencePrompt, 4_096)) &&
        (!Object.hasOwn(change, "negativePrompt") ||
          change.negativePrompt === null ||
          isBoundedCatalogText(change.negativePrompt, 4_096)) &&
        (!Object.hasOwn(change, "approvalStatus") ||
          isCharacterApprovalStatus(change.approvalStatus))
      );
    case "character_design.reference.select":
      return (
        hasExactObjectKeys(change, [
          "characterDesignId",
          "localReferenceId",
          "type",
        ]) &&
        isCharacterDesignId(change.characterDesignId) &&
        isLocalReferenceId(change.localReferenceId)
      );
    case "protagonist_state.add":
      return (
        hasExactObjectKeys(change, [
          "characterDesign",
          "protagonistId",
          "state",
          "type",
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
            "type",
          ],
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
            "type",
          ],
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
    case "text_identities.approve_all":
      return hasExactObjectKeys(change, ["type"]);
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
        "triggerDescription",
      ],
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
  referencePrompt?: string;
  negativePrompt?: string;
  localReferences: [];
  approvalStatus: "unapproved" | "approved";
  userEdited: boolean;
} {
  return (
    hasRequiredAllowedKeys(
      value,
      [
        "approvalStatus",
        "id",
        "identityPrompt",
        "localReferences",
        "stateId",
        "userEdited",
      ],
      [
        "approvalStatus",
        "id",
        "identityPrompt",
        "localReferences",
        "negativePrompt",
        "referencePrompt",
        "stateId",
        "userEdited",
      ],
    ) &&
    isCharacterDesignId(value.id) &&
    isCharacterStateId(value.stateId) &&
    isBoundedCatalogText(value.identityPrompt, 4_096) &&
    (!Object.hasOwn(value, "referencePrompt") ||
      isBoundedCatalogText(value.referencePrompt, 4_096)) &&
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
  value: unknown,
): value is "unapproved" | "approved" {
  return value === "unapproved" || value === "approved";
}

function isBoundedCatalogText(
  value: unknown,
  maximumLength: number,
): value is string {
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
  key: string,
): boolean {
  return !Object.hasOwn(value, key) || isBoundedCatalogText(value[key], 4_096);
}

function isNullableOptionalCatalogText(
  value: Record<string, unknown>,
  key: string,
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
  allowed: readonly string[],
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
  return typeof value === "string" && characterDesignIdPattern.test(value);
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

function isCharacterLibraryEntryId(value: unknown): value is string {
  return (
    typeof value === "string" && characterLibraryEntryIdPattern.test(value)
  );
}

function hasExactObjectKeys(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).sort().join(",") === [...keys].sort().join(",")
  );
}

function hasRequiredAndOptionalObjectKeys(
  value: unknown,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[],
): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const allowedKeys = new Set([...requiredKeys, ...optionalKeys]);
  return (
    requiredKeys.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => allowedKeys.has(key))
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

async function rememberProjectForNavigation(
  projectCatalog: ProjectCatalog,
  project: Awaited<ReturnType<typeof inspectProject>>,
): Promise<DesktopProblem | undefined> {
  try {
    await projectCatalog.remember(project);
    return undefined;
  } catch (error) {
    // The app-local navigation index is a convenience. A valid Project
    // session remains authoritative and usable when persistence is unavailable.
    return {
      code:
        error instanceof ProjectCatalogProblem
          ? error.code
          : "project.catalog_unavailable",
    };
  }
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

async function inspectEpisodeStoryboard(
  engine: ProductionEngine,
  request: EpisodeStoryboardRequest,
): Promise<EpisodeStoryboardSnapshot> {
  const value = await engine.inspect({
    type: "episode.storyboard",
    input: { episodeId: request.episodeId },
  });
  return assertValidEpisodeStoryboardSnapshot(value, request.episodeId);
}

async function inspectEpisodeCandidateImages(
  engine: ProductionEngine,
  request: EpisodeCandidateImagesRequest,
): Promise<EpisodeCandidateImagesSnapshot> {
  const value = await engine.inspect({
    type: "episode.candidate_images",
    input: { episodeId: request.episodeId },
  });
  return assertValidEpisodeCandidateImagesSnapshot(value, request.episodeId);
}

async function inspectEpisodeRender(
  engine: ProductionEngine,
  request: EpisodeRenderRequest,
): Promise<EpisodeRenderSnapshot> {
  const value = await engine.inspect({
    type: "episode.render",
    input: { episodeId: request.episodeId },
  });
  return assertValidEpisodeRenderSnapshot(value, request.episodeId);
}

async function inspectEpisodeDelivery(
  engine: ProductionEngine,
  request: EpisodeDeliveryRequest,
): Promise<EpisodeDeliverySnapshot> {
  const value = await engine.inspect({
    type: "episode.delivery",
    input: { episodeId: request.episodeId },
  });
  return assertValidEpisodeDeliverySnapshot(value, request.episodeId);
}

function candidateImageMediaQueryInput(
  request: EpisodeCandidateImagePreviewRequest,
): {
  episodeId: string;
  shotId: string;
  candidateId: string;
} {
  return {
    episodeId: request.episodeId,
    shotId: request.shotId,
    candidateId: request.candidateId,
  };
}

function projectRuntimeIdentityProjection(
  value: unknown,
): ProjectRuntimeIdentity {
  if (
    !hasExactObjectKeys(value, [
      "device",
      "inode",
      "packagePath",
      "projectId",
      "schemaVersion",
    ]) ||
    typeof value.schemaVersion !== "number" ||
    !Number.isSafeInteger(value.schemaVersion) ||
    value.schemaVersion < 1 ||
    !isProjectId(value.projectId) ||
    typeof value.packagePath !== "string" ||
    !value.packagePath.startsWith("/") ||
    value.packagePath.length > 4_096 ||
    value.packagePath.includes("\u0000") ||
    typeof value.device !== "string" ||
    !/^(?:0|[1-9][0-9]*)$/u.test(value.device) ||
    typeof value.inode !== "string" ||
    !/^(?:0|[1-9][0-9]*)$/u.test(value.inode)
  ) {
    throw new TypeError("Invalid Project runtime identity projection.");
  }
  const projection: ProjectRuntimeIdentity = {
    schemaVersion: value.schemaVersion,
    projectId: value.projectId,
    packagePath: value.packagePath,
    device: value.device,
    inode: value.inode,
  };
  assertWritableProjectRuntimeIdentity(projection);
  return projection;
}

function assertWritableProjectRuntimeIdentity(value: {
  schemaVersion: number;
}): void {
  if (value.schemaVersion !== supportedProjectSchemaVersion) {
    throw new ProductionProblem(
      "project.read_only",
      "The Project was created by a newer application version and is read-only.",
      { retryable: false },
    );
  }
}

function candidateImageMediaAuthorityProjection(
  value: unknown,
  request: EpisodeCandidateImagePreviewRequest,
): EpisodeCandidateImageMediaReference {
  if (
    !hasExactObjectKeys(value, [
      "bytes",
      "candidateId",
      "candidateManifestRevision",
      "episodeId",
      "mediaType",
      "projectRevision",
      "relativePath",
      "sha256",
      "shotId",
    ]) ||
    value.episodeId !== request.episodeId ||
    value.shotId !== request.shotId ||
    value.candidateId !== request.candidateId ||
    typeof value.projectRevision !== "string" ||
    !sha256Pattern.test(value.projectRevision) ||
    !isPositiveSafeInteger(value.candidateManifestRevision) ||
    typeof value.sha256 !== "string" ||
    !sha256Pattern.test(value.sha256) ||
    (value.mediaType !== "image/png" &&
      value.mediaType !== "image/jpeg" &&
      value.mediaType !== "image/webp") ||
    !isPositiveSafeInteger(value.bytes) ||
    value.bytes > CANDIDATE_IMAGE_CONTRACT_LIMITS.artifactBytes ||
    typeof value.relativePath !== "string"
  ) {
    throw new TypeError("Invalid Candidate Image media authority projection.");
  }
  const ordinal = value.candidateId.slice(-2);
  const extension = candidateImageExtension(value.mediaType);
  const expectedPath =
    `episodes/${value.episodeId}/images/${value.shotId}/` +
    `candidate_${ordinal}.${value.sha256}.${extension}`;
  if (value.relativePath !== expectedPath) {
    throw new TypeError("Invalid Candidate Image media authority projection.");
  }
  return {
    episodeId: value.episodeId,
    shotId: value.shotId,
    candidateId: value.candidateId,
    projectRevision: value.projectRevision,
    candidateManifestRevision: value.candidateManifestRevision,
    relativePath: value.relativePath,
    sha256: value.sha256,
    mediaType: value.mediaType,
    bytes: value.bytes,
  };
}

function assertCandidateImagePreviewAuthority(
  request: EpisodeCandidateImagePreviewRequest,
  identityBefore: ProjectRuntimeIdentity,
  authorityBefore: EpisodeCandidateImageMediaReference,
  identityAfter: ProjectRuntimeIdentity,
  authorityAfter: EpisodeCandidateImageMediaReference,
): void {
  if (
    !sameRuntimeIdentity(identityBefore, identityAfter) ||
    !sameCandidateImageMediaAuthority(authorityBefore, authorityAfter) ||
    authorityAfter.projectRevision !== request.expectedProjectRevision ||
    authorityAfter.candidateManifestRevision !==
      request.expectedCandidateManifestRevision ||
    authorityAfter.sha256 !== request.expectedCandidateSha256
  ) {
    throw new ProductionProblem(
      "images.preview_stale",
      "Candidate Image preview authority changed.",
      { retryable: true },
    );
  }
}

function sameCandidateImageMediaAuthority(
  left: EpisodeCandidateImageMediaReference,
  right: EpisodeCandidateImageMediaReference,
): boolean {
  return (
    left.episodeId === right.episodeId &&
    left.shotId === right.shotId &&
    left.candidateId === right.candidateId &&
    left.projectRevision === right.projectRevision &&
    left.candidateManifestRevision === right.candidateManifestRevision &&
    left.relativePath === right.relativePath &&
    left.sha256 === right.sha256 &&
    left.mediaType === right.mediaType &&
    left.bytes === right.bytes
  );
}

function candidateImagePreviewHandleProjection(
  value: unknown,
): EpisodeCandidateImagePreviewHandle {
  if (
    !hasExactObjectKeys(value, ["byteLength", "mediaType", "mediaUrl"]) ||
    typeof value.mediaUrl !== "string" ||
    !/^static-comic-media:\/\/image\/[a-f0-9]{32}$/u.test(value.mediaUrl) ||
    (value.mediaType !== "image/png" &&
      value.mediaType !== "image/jpeg" &&
      value.mediaType !== "image/webp") ||
    typeof value.byteLength !== "number" ||
    !Number.isSafeInteger(value.byteLength) ||
    value.byteLength <= 0 ||
    value.byteLength > CANDIDATE_IMAGE_CONTRACT_LIMITS.artifactBytes
  ) {
    throw new TypeError("Invalid Candidate Image preview handle.");
  }
  return {
    mediaUrl: value.mediaUrl,
    mediaType: value.mediaType,
    byteLength: value.byteLength,
  };
}

function episodeRenderMediaAuthorityProjection(
  value: unknown,
  request: EpisodeRenderVideoRequest,
): EpisodeRenderMediaReference {
  return assertValidEpisodeRenderMediaReference(value, {
    episodeId: request.episodeId,
    kind: request.kind,
  });
}

function assertEpisodeRenderVideoAuthority(
  request: EpisodeRenderVideoRequest,
  identityBefore: ProjectRuntimeIdentity,
  authorityBefore: EpisodeRenderMediaReference,
  identityAfter: ProjectRuntimeIdentity,
  authorityAfter: EpisodeRenderMediaReference,
): void {
  if (
    !sameRuntimeIdentity(identityBefore, identityAfter) ||
    !sameEpisodeRenderMediaAuthority(authorityBefore, authorityAfter) ||
    authorityAfter.projectRevision !== request.expectedProjectRevision ||
    authorityAfter.timelineRevision !== request.expectedTimelineRevision ||
    authorityAfter.sha256 !== request.expectedSha256
  ) {
    throw new ProductionProblem(
      "render.video_stale",
      "Episode render video authority changed.",
      { retryable: true },
    );
  }
}

function sameEpisodeRenderMediaAuthority(
  left: EpisodeRenderMediaReference,
  right: EpisodeRenderMediaReference,
): boolean {
  return (
    left.episodeId === right.episodeId &&
    left.kind === right.kind &&
    left.projectRevision === right.projectRevision &&
    left.timelineRevision === right.timelineRevision &&
    left.renderManifestRevision === right.renderManifestRevision &&
    left.relativePath === right.relativePath &&
    left.sha256 === right.sha256 &&
    left.bytes === right.bytes &&
    left.mediaType === right.mediaType
  );
}

function episodeRenderVideoHandleProjection(
  value: unknown,
  authority: EpisodeRenderMediaReference,
): EpisodeRenderVideoHandle {
  if (
    !hasExactObjectKeys(value, ["byteLength", "mediaType", "mediaUrl"]) ||
    typeof value.mediaUrl !== "string" ||
    !/^static-comic-media:\/\/video\/[a-f0-9]{32}$/u.test(value.mediaUrl) ||
    value.mediaType !== "video/mp4" ||
    value.mediaType !== authority.mediaType ||
    typeof value.byteLength !== "number" ||
    value.byteLength !== authority.bytes
  ) {
    throw new TypeError("Invalid Episode render video handle.");
  }
  return {
    mediaUrl: value.mediaUrl,
    mediaType: value.mediaType,
    byteLength: value.byteLength,
  };
}

function projectEpisodeIndexProjection(
  value: unknown,
): ProjectEpisodeIndexSnapshot {
  if (
    !isRecord(value) ||
    typeof value.projectRevision !== "string" ||
    !sha256Pattern.test(value.projectRevision) ||
    !Array.isArray(value.sources) ||
    value.sources.length > maximumReadableProjectSources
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
    input: { sourceId },
  });
}

async function inspectCharacterDesigns(
  engine: ProductionEngine,
  sourceId: string,
) {
  return engine.inspect({
    type: "source.character_designs",
    input: { sourceId },
  });
}

async function inspectNarration(engine: ProductionEngine, sourceId: string) {
  return engine.inspect({
    type: "source.narration",
    input: { sourceId },
  });
}

async function inspectNarrationPreviewAudio(
  engine: ProductionEngine,
  sourceId: string,
) {
  return engine.inspect({
    type: "source.narration.preview_audio",
    input: { sourceId },
  });
}

async function inspectNarrationDraftAudio(
  engine: ProductionEngine,
  request: NarrationDraftAudioRequest,
) {
  return engine.inspect({
    type: "source.narration.draft_audio",
    input: request,
  });
}

async function inspectNarrationVoicePreview(
  engine: ProductionEngine,
  request: NarrationVoicePreviewRequest,
) {
  return engine.inspect({
    type: "project.narration_voice_preview",
    input: request,
  });
}

function sameNarrationVoicePreviewReference(
  left: Awaited<ReturnType<typeof inspectNarrationVoicePreview>>,
  right: Awaited<ReturnType<typeof inspectNarrationVoicePreview>>,
): boolean {
  return (
    left.voiceId === right.voiceId &&
    left.relativePath === right.relativePath &&
    left.sha256 === right.sha256 &&
    left.byteLength === right.byteLength &&
    left.mediaType === right.mediaType &&
    left.durationMilliseconds === right.durationMilliseconds &&
    left.sampleRateHz === right.sampleRateHz &&
    left.channels === right.channels
  );
}

async function inspectPronunciationLexicon(
  engine: ProductionEngine,
): Promise<PronunciationLexiconSnapshot> {
  return engine.inspect({ type: "project.pronunciation_lexicon" });
}

async function currentAnalysisRunId(
  engine: ProductionEngine,
  sourceId: string,
): Promise<string | null> {
  try {
    return (
      (await inspectAnalysis(engine, sourceId)).analysis?.agentRunId ?? null
    );
  } catch {
    return null;
  }
}

async function showDirectoryDialog(): Promise<string | null> {
  const options: OpenDialogOptions = {
    properties: ["openDirectory", "createDirectory"],
  };
  const focusedWindow = BrowserWindow.getFocusedWindow();
  const result =
    focusedWindow === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(focusedWindow, options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

async function showSourceScriptDialog(multiple: true): Promise<string[] | null>;
async function showSourceScriptDialog(multiple?: false): Promise<string | null>;
async function showSourceScriptDialog(
  multiple = false,
): Promise<string | string[] | null> {
  const options: OpenDialogOptions = {
    properties: multiple ? ["openFile", "multiSelections"] : ["openFile"],
    filters: [
      {
        name: copy["script.fileFilter"],
        extensions: ["txt"],
      },
    ],
  };
  const focusedWindow = BrowserWindow.getFocusedWindow();
  const result =
    focusedWindow === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(focusedWindow, options);
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  return multiple ? result.filePaths : result.filePaths[0]!;
}

async function showCharacterReferenceDialog(): Promise<string | null> {
  const options: OpenDialogOptions = {
    properties: ["openFile"],
    filters: [
      {
        name: copy["stage.images"],
        extensions: ["png", "jpg", "jpeg", "webp"],
      },
    ],
  };
  const focusedWindow = BrowserWindow.getFocusedWindow();
  const result =
    focusedWindow === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(focusedWindow, options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

async function showEpisodeBgmDialog(): Promise<string | null> {
  const options: OpenDialogOptions = {
    properties: ["openFile"],
    filters: [
      {
        name: copy["rhythm.library.title"],
        extensions: ["mp3", "wav", "flac"],
      },
    ],
  };
  const focusedWindow = BrowserWindow.getFocusedWindow();
  const result =
    focusedWindow === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(focusedWindow, options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

function characterInvalidationFromReceipt(
  receipt: CharacterDesignCommandReceipt,
): CharacterIdentityInvalidationImpact {
  return receipt.characterDesignInvalidation;
}

function mergeCharacterInvalidation(
  left: CharacterIdentityInvalidationImpact,
  right: CharacterIdentityInvalidationImpact,
): CharacterIdentityInvalidationImpact {
  return {
    promptIds: [...new Set([...left.promptIds, ...right.promptIds])],
    imageJobIds: [...new Set([...left.imageJobIds, ...right.imageJobIds])],
    candidateSelectionIds: [
      ...new Set([
        ...left.candidateSelectionIds,
        ...right.candidateSelectionIds,
      ]),
    ],
    renderIds: [...new Set([...left.renderIds, ...right.renderIds])],
  };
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
      "Project title does not produce a usable package name.",
    );
  }
  return filename;
}

function problemResult<T>(
  error: unknown,
  fallbackCode: string,
): DesktopResult<T> {
  return {
    ok: false,
    problem: desktopProblem(error, fallbackCode),
  };
}

function characterLibraryProblemResult<T>(
  error: unknown,
  fallbackCode: string,
): DesktopResult<T> {
  if (error instanceof CharacterLibraryProblem) {
    return { ok: false, problem: { code: error.code } };
  }
  return problemResult(error, fallbackCode);
}

function projectCatalogProblemResult<T>(error: unknown): DesktopResult<T> {
  if (error instanceof ProjectCatalogProblem) {
    return { ok: false, problem: { code: error.code } };
  }
  return problemResult(error, "project.catalog_unavailable");
}

const sourceImportRetryProblemCodes = new Set([
  "project.revision_stale",
  "source.changed",
  "source.empty",
  "source.encoding_invalid",
  "source.filename_invalid",
  "source.not_regular",
  "source.symlink_forbidden",
  "source.too_large",
  "source.unavailable",
]);

function sourceImportProblemResult<T>(error: unknown): DesktopResult<T> {
  const problem = desktopProblem(error, "source.import_failed");
  return {
    ok: false,
    problem: sourceImportRetryProblemCodes.has(problem.code)
      ? { ...problem, code: "source.import_failed" }
      : problem,
  };
}

function desktopProblem(error: unknown, fallbackCode: string): DesktopProblem {
  return {
    code: error instanceof ProductionProblem ? error.code : fallbackCode,
    ...(error instanceof ProductionProblem && error.retryable !== undefined
      ? { retryable: error.retryable }
      : {}),
  };
}

const sha256Pattern = /^[a-f0-9]{64}$/u;
const sourceIdPattern = /^source_[A-Za-z0-9_-]{1,153}$/u;
const agentRunIdPattern = /^agent_run_[A-Za-z0-9_-]{1,150}$/u;
const episodeIdPattern = /^episode_[A-Za-z0-9_-]{1,152}$/u;
const storyboardShotIdPattern = /^shot_[A-Za-z0-9][A-Za-z0-9._-]{0,154}$/u;
const bgmClipIdPattern = /^bgm_clip_[A-Za-z0-9_-]{1,151}$/u;
const bgmWorkspaceTrackIdPattern = /^bgm_track_(?:0[1-9]|[12][0-9]|3[0-2])$/u;
const subtitleIdPattern = /^subtitle_[A-Za-z0-9_-]{1,153}$/u;
const boundaryIdPattern = /^boundary_[A-Za-z0-9_-]{1,153}$/u;
const narrationSegmentIdPattern = /^narration_segment_[A-Za-z0-9_-]{1,143}$/u;
const characterDesignIdPattern =
  /^character_design_[A-Za-z0-9][A-Za-z0-9._-]{0,103}$/u;
const characterLibraryEntryIdPattern =
  /^character_library_entry_[A-Za-z0-9][A-Za-z0-9._-]{0,92}$/u;
const characterStateIdPattern =
  /^character_state_[A-Za-z0-9][A-Za-z0-9._-]{0,104}$/u;
const protagonistIdPattern = /^character_[A-Za-z0-9][A-Za-z0-9._-]{0,110}$/u;
const textIdentityIdPattern = /^identity_[A-Za-z0-9][A-Za-z0-9._-]{0,113}$/u;
const localReferenceIdPattern =
  /^local_reference_[A-Za-z0-9][A-Za-z0-9._-]{0,102}$/u;
const narrationGenerationIdPattern =
  /^narration_generation_[A-Za-z0-9_-]{1,128}$/u;

import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { BrowserWindow, dialog, ipcMain } from "electron";
import type { OpenDialogOptions } from "electron";

import copy from "../../docs/copy.zh-CN.json";
import type { ProductionEngine } from "../engine/production-engine";
import { ProductionProblem } from "../engine/production-engine";
import type {
  CreateProjectRequest,
  DesktopResult,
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
  SavePronunciationLexiconRequest,
  SourceAnalysisRequest,
  SourceNarrationRequest
} from "../shared/desktop-api";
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

async function inspectAnalysis(engine: ProductionEngine, sourceId: string) {
  return engine.inspect({
    type: "source.analysis",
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
const narrationGenerationIdPattern =
  /^narration_generation_[A-Za-z0-9_-]{1,128}$/u;

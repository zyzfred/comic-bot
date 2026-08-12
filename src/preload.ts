import { contextBridge, ipcRenderer } from "electron";

import type {
  CreateProjectRequest,
  StaticComicDesktopApi
} from "./shared/desktop-api";
import { desktopChannels } from "./shared/desktop-api";

const desktopApi: StaticComicDesktopApi = {
  bridgeVersion: 1,
  chooseCreateDirectory: () =>
    ipcRenderer.invoke(desktopChannels.chooseCreateDirectory),
  createProject: (request: CreateProjectRequest) =>
    ipcRenderer.invoke(desktopChannels.createProject, request),
  chooseAndOpenProject: () =>
    ipcRenderer.invoke(desktopChannels.chooseAndOpenProject),
  getProjectCatalog: () =>
    ipcRenderer.invoke(desktopChannels.projectCatalog),
  openCatalogProject: (request) =>
    ipcRenderer.invoke(desktopChannels.projectCatalogOpen, request),
  closeProject: () => ipcRenderer.invoke(desktopChannels.closeProject),
  chooseAndImportSourceScript: (request) =>
    ipcRenderer.invoke(desktopChannels.chooseAndImportSourceScript, request),
  chooseAndReplaceSourceScript: (request) =>
    ipcRenderer.invoke(desktopChannels.chooseAndReplaceSourceScript, request),
  saveSourceNarration: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceNarrationSave, request),
  getProjectEpisodeIndex: () =>
    ipcRenderer.invoke(desktopChannels.projectEpisodeIndex),
  getEpisodeTimelineReview: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeTimelineReview, request),
  runEpisodeTimelines: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceEpisodeTimelinesRun, request),
  saveEpisodeSubtitle: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeSubtitleSave, request),
  getEpisodeBgm: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeBgm, request),
  ensureEpisodeDefaultBgm: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeBgmDefaultEnsure, request),
  chooseAndImportEpisodeBgm: (request) =>
    ipcRenderer.invoke(desktopChannels.chooseAndImportEpisodeBgm, request),
  saveEpisodeBgmPlan: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeBgmPlanSave, request),
  generateEpisodeBgmRoughMix: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeBgmRoughMixGenerate, request),
  generateNarrationLedEpisodeBeatMap: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeBgmNarrationLedGenerate, request),
  getEpisodeBgmAudio: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeBgmAudio, request),
  releaseEpisodeBgmAudio: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeBgmAudioRelease, request),
  getEpisodeStoryboard: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeStoryboard, request),
  generateEpisodeStoryboard: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeStoryboardGenerate, request),
  saveEpisodeStoryboardShot: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeStoryboardShotSave, request),
  retryEpisodeStoryboardShot: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeStoryboardShotRetry, request),
  approveEpisodeStoryboard: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeStoryboardApprove, request),
  getEpisodeCandidateImages: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeCandidateImages, request),
  updateEpisodeCandidateImageModel: (request) =>
    ipcRenderer.invoke(
      desktopChannels.episodeCandidateImageModelUpdate,
      request,
    ),
  compileEpisodeCandidateImagePrompts: (request) =>
    ipcRenderer.invoke(
      desktopChannels.episodeCandidateImagePromptsCompile,
      request,
    ),
  openEpisodeCandidateImageBrowser: (request) =>
    ipcRenderer.invoke(
      desktopChannels.episodeCandidateImageBrowserOpen,
      request
    ),
  generateEpisodeCandidateImages: (request) =>
    ipcRenderer.invoke(
      desktopChannels.episodeCandidateImagesGenerate,
      request
    ),
  stopEpisodeCandidateImages: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeCandidateImagesStop, request),
  continueEpisodeCandidateImages: (request) =>
    ipcRenderer.invoke(
      desktopChannels.episodeCandidateImagesContinue,
      request
    ),
  retryEpisodeCandidateImageShot: (request) =>
    ipcRenderer.invoke(
      desktopChannels.episodeCandidateImageShotRetry,
      request
    ),
  regenerateEpisodeCandidateImageShot: (request) =>
    ipcRenderer.invoke(
      desktopChannels.episodeCandidateImageShotRegenerate,
      request
    ),
  selectEpisodeCandidateImage: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeCandidateImageSelect, request),
  getEpisodeCandidateImagePreview: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeCandidateImagePreview, request),
  releaseEpisodeCandidateImagePreview: (request) =>
    ipcRenderer.invoke(
      desktopChannels.episodeCandidateImagePreviewRelease,
      request
    ),
  getEpisodeRender: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeRender, request),
  startEpisodeRender: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeRenderStart, request),
  cancelEpisodeRender: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeRenderCancel, request),
  getEpisodeRenderVideo: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeRenderVideo, request),
  revealEpisodeRenderVideo: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeRenderReveal, request),
  releaseEpisodeRenderVideo: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeRenderVideoRelease, request),
  getEpisodeDelivery: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeDelivery, request),
  exportEpisodeDelivery: (request) =>
    ipcRenderer.invoke(desktopChannels.episodeDeliveryExport, request),
  getSourceNarration: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceNarration, request),
  getNarrationVoiceCatalog: () =>
    ipcRenderer.invoke(desktopChannels.projectNarrationVoiceCatalog),
  assignNarrationVoiceGender: (request) =>
    ipcRenderer.invoke(
      desktopChannels.projectNarrationVoiceGenderAssign,
      request,
    ),
  getNarrationVoicePreview: (request) =>
    ipcRenderer.invoke(desktopChannels.projectNarrationVoicePreview, request),
  getNarrationPreviewAudio: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceNarrationPreviewAudio, request),
  getNarrationDraftAudio: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceNarrationDraftAudio, request),
  releaseNarrationAudio: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceNarrationAudioRelease, request),
  getPronunciationLexicon: () =>
    ipcRenderer.invoke(desktopChannels.projectPronunciationLexicon),
  savePronunciationLexicon: (request) =>
    ipcRenderer.invoke(
      desktopChannels.projectPronunciationLexiconSave,
      request
    ),
  previewNarration: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceNarrationPreview, request),
  generateNarration: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceNarrationGenerate, request),
  cancelNarration: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceNarrationCancel, request),
  retimeNarrationDraft: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceNarrationRetime, request),
  lockNarration: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceNarrationLock, request),
  invalidateNarrationMaster: (request) =>
    ipcRenderer.invoke(
      desktopChannels.sourceNarrationMasterInvalidate,
      request
    ),
  getProjectSources: () => ipcRenderer.invoke(desktopChannels.projectSources),
  getSourceAnalysis: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceAnalysis, request),
  runSourceAnalysis: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceAnalysisRun, request),
  cancelSourceAnalysis: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceAnalysisCancel, request),
  getCharacterDesigns: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceCharacterDesigns, request),
  runCharacterDesigns: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceCharacterDesignsRun, request),
  createManualCharacterDesigns: (request) =>
    ipcRenderer.invoke(
      desktopChannels.sourceCharacterDesignsManualCreate,
      request,
    ),
  changeCharacterDesigns: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceCharacterDesignsChange, request),
  getCharacterLibrary: () => ipcRenderer.invoke(desktopChannels.characterLibrary),
  chooseCharacterLibraryDirectory: () =>
    ipcRenderer.invoke(desktopChannels.chooseCharacterLibraryDirectory),
  openCharacterLibrary: () =>
    ipcRenderer.invoke(desktopChannels.openCharacterLibrary),
  publishCharacterLibraryEntry: (request) =>
    ipcRenderer.invoke(desktopChannels.characterLibraryPublish, request),
  renameCharacterLibraryEntry: (request) =>
    ipcRenderer.invoke(desktopChannels.characterLibraryRename, request),
  importCharacterLibraryEntry: (request) =>
    ipcRenderer.invoke(desktopChannels.characterLibraryImport, request),
  chooseAndImportCharacterReference: (request) =>
    ipcRenderer.invoke(
      desktopChannels.chooseAndImportCharacterReference,
      request
    ),
  generateCharacterReference: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceCharacterReferenceGenerate, request),
  continueCharacterReference: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceCharacterReferenceContinue, request),
  abandonCharacterReference: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceCharacterReferenceAbandon, request),
  getCharacterReferenceImage: (request) =>
    ipcRenderer.invoke(desktopChannels.characterReferenceImage, request),
  onProductionEvent: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      productionEvent: Parameters<typeof listener>[0]
    ) => listener(productionEvent);
    ipcRenderer.on(desktopChannels.productionEvent, handler);
    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      ipcRenderer.off(desktopChannels.productionEvent, handler);
    };
  },
  retryEngineRecovery: () =>
    ipcRenderer.invoke(desktopChannels.retryEngineRecovery),
  onEngineProblem: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      problem: { code: string }
    ) => {
      listener(problem);
    };
    ipcRenderer.on(desktopChannels.engineProblem, handler);
    return () => ipcRenderer.off(desktopChannels.engineProblem, handler);
  },
  getSecretStatus: () => ipcRenderer.invoke(desktopChannels.secretStatus),
  putSecret: (request) => ipcRenderer.invoke(desktopChannels.putSecret, request),
  removeSecret: (request) =>
    ipcRenderer.invoke(desktopChannels.removeSecret, request),
  updateNarrationServiceRegion: (request) =>
    ipcRenderer.invoke(desktopChannels.updateNarrationServiceRegion, request),
  openImageGenerationBrowserSession: () =>
    ipcRenderer.invoke(desktopChannels.imageGenerationBrowserOpen),
  discoverCliCapabilities: () =>
    ipcRenderer.invoke(desktopChannels.discoverCliCapabilities),
  startAgentTerminal: (request) =>
    ipcRenderer.invoke(desktopChannels.agentTerminalStart, request),
  sendAgentTerminalInput: (request) =>
    ipcRenderer.invoke(desktopChannels.agentTerminalInput, request),
  resizeAgentTerminal: (request) =>
    ipcRenderer.invoke(desktopChannels.agentTerminalResize, request),
  cancelAgentTerminal: (request) =>
    ipcRenderer.invoke(desktopChannels.agentTerminalCancel, request),
  onAgentTerminalEvent: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      terminalEvent: Parameters<typeof listener>[0]
    ) => listener(terminalEvent);
    ipcRenderer.on(desktopChannels.agentTerminalEvent, handler);
    return () => ipcRenderer.off(desktopChannels.agentTerminalEvent, handler);
  },
  getAgentSettings: () => ipcRenderer.invoke(desktopChannels.agentSettings),
  updateAgentProfile: (request) =>
    ipcRenderer.invoke(desktopChannels.agentProfileUpdate, request),
  chooseCustomCliInstallation: () =>
    ipcRenderer.invoke(desktopChannels.chooseCustomCliInstallation)
};

contextBridge.exposeInMainWorld("staticComic", desktopApi);

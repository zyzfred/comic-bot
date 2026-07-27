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
  chooseAndImportSourceScript: (request) =>
    ipcRenderer.invoke(desktopChannels.chooseAndImportSourceScript, request),
  chooseAndReplaceSourceScript: (request) =>
    ipcRenderer.invoke(desktopChannels.chooseAndReplaceSourceScript, request),
  saveSourceNarration: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceNarrationSave, request),
  getProjectSources: () => ipcRenderer.invoke(desktopChannels.projectSources),
  getSourceAnalysis: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceAnalysis, request),
  runSourceAnalysis: (request) =>
    ipcRenderer.invoke(desktopChannels.sourceAnalysisRun, request),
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

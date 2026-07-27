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
  }
};

contextBridge.exposeInMainWorld("staticComic", desktopApi);

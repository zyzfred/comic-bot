import { join } from "node:path";

import { app, BrowserWindow } from "electron";

import copy from "../docs/copy.zh-CN.json";
import { UtilityProductionEngine } from "./engine/utility-production-engine";
import { registerProjectIpc } from "./main/project-ipc";
import { desktopChannels } from "./shared/desktop-api";

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string;

app.setName(copy["app.name"]);
let productionEngine: UtilityProductionEngine | null = null;
let closingProject = false;

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1180,
    height: 720,
    minWidth: 1180,
    minHeight: 720,
    title: copy["app.name"],
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: "#0A0A0A",
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    void window.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    void window.loadFile(
      join(
        __dirname,
        `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`
      )
    );
  }

  return window;
}

void app.whenReady().then(async () => {
  const utilityEngine = new UtilityProductionEngine(
    join(__dirname, "production-utility.js")
  );
  utilityEngine.onProblem((problem) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(desktopChannels.engineProblem, {
          code: problem.code
        });
      }
    }
  });
  try {
    await utilityEngine.start();
  } catch {
    // The first Project action retries startup and maps failure to Chinese UI copy.
  }
  productionEngine = utilityEngine;
  registerProjectIpc(utilityEngine);
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  app.quit();
});

app.on("before-quit", (event) => {
  if (closingProject || productionEngine === null) {
    return;
  }
  event.preventDefault();
  closingProject = true;
  void productionEngine.shutdown().finally(() => app.quit());
});

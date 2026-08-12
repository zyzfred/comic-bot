import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { app, BrowserWindow, nativeImage } from "electron";

import copy from "../../docs/copy.zh-CN.json";
import type { BatchAgentRunner } from "../agents/batch-agent-runner";
import { discoverCliCapabilities } from "../agents/cli-discovery";
import type { DiscoveredCliCapability } from "../agents/cli-discovery";
import { CliInstallationStore } from "../agents/cli-installation-store";
import { UtilityAgentTerminal } from "../agents/utility-agent-terminal";
import {
  UtilityProductionEngine,
  type JimengBrowserAutomationFactory,
} from "../engine/utility-production-engine";
import type { NarrationAdapter } from "../narration/narration-adapter";
import { SecretStore } from "../settings/secret-store";
import { desktopChannels } from "../shared/desktop-api";
import type { MainDeliverySecretScannerAuthority } from "../shared/delivery-secret-scan";
import { registerAgentSettingsIpc } from "./agent-settings-ipc";
import { AgentSettingsService } from "./agent-settings-service";
import { registerAgentTerminalIpc } from "./agent-terminal-ipc";
import { resolveInteractiveAgentTerminalStart } from "./agent-terminal-start-resolver";
import { MainDeliverySecretScanner } from "./delivery-secret-scanner";
import { ElectronSecretProtection } from "./electron-secret-protection";
import {
  installNarrationMediaProtocol,
  registerNarrationMediaScheme,
} from "./narration-media-protocol";
import { createNativeImageCandidateImagePreviewEncoder } from "./candidate-image-preview-encoder";
import { NarrationMediaGrantStore } from "./narration-media-grant-store";
import { CharacterLibraryService } from "../characters/character-library";
import { registerProductionEventIpc } from "./production-event-ipc";
import { ProjectCatalog } from "./project-catalog";
import { registerProjectIpc } from "./project-ipc";
import { registerSettingsIpc } from "./settings-ipc";
import { shutdownApplicationServices } from "./shutdown-application-services";

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string;

export interface DesktopShutdownService {
  shutdown(): Promise<void>;
}

/** External-production adapters selected by an entry point at build time. */
export interface DesktopProductionServices {
  batchAgentRunner?: BatchAgentRunner & DesktopShutdownService;
  narrationAdapter?: NarrationAdapter;
  browserImageAutomationFactory?: JimengBrowserAutomationFactory;
  deliverySecretScanner?: MainDeliverySecretScannerAuthority;
  narrationFileStager?: DesktopShutdownService;
}

export interface DesktopProductionServicesContext {
  applicationSupportDirectory: string;
  homeDirectory: string;
  secretStore: SecretStore;
  installationStore: CliInstallationStore;
  synchronizeCliInstallations(): Promise<DiscoveredCliCapability[]>;
}

export interface DesktopApplicationOptions {
  applicationName: string;
  createProductionServices(
    context: DesktopProductionServicesContext,
  ): DesktopProductionServices | Promise<DesktopProductionServices>;
}

/**
 * Owns the real Electron lifecycle and IPC surface. Entry points vary only the
 * external-production adapters they compose before this host starts Utility.
 */
export function startDesktopApplication(
  options: Readonly<DesktopApplicationOptions>,
): void {
  app.setName(options.applicationName);
  registerNarrationMediaScheme();
  const hasSingleInstanceLock = app.requestSingleInstanceLock();
  if (!hasSingleInstanceLock) {
    app.quit();
  }

  let productionEngine: UtilityProductionEngine | null = null;
  let agentTerminal: UtilityAgentTerminal | null = null;
  let batchAgentRunner: (BatchAgentRunner & DesktopShutdownService) | null =
    null;
  let stopProductionEventIpc: (() => void) | null = null;
  let narrationFileStager: DesktopShutdownService | null = null;
  const narrationMediaGrants = new NarrationMediaGrantStore({
    candidateImagePreviewEncoder:
      createNativeImageCandidateImagePreviewEncoder(nativeImage),
  });
  let closingProject = false;

  const createWindow = (): BrowserWindow => {
    const window = new BrowserWindow({
      width: 1180,
      height: 720,
      minWidth: 1180,
      minHeight: 720,
      title: copy["app.name"],
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 16, y: 6 },
      backgroundColor: "#0A0A0A",
      webPreferences: {
        preload: join(__dirname, "preload.js"),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });

    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.on("will-attach-webview", (event) =>
      event.preventDefault(),
    );
    window.once("closed", () => narrationMediaGrants.revokeAll());

    if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
      void window.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
    } else {
      void window.loadFile(
        join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
      );
    }

    return window;
  };

  void app.whenReady().then(async () => {
    if (!hasSingleInstanceLock) {
      return;
    }
    installNarrationMediaProtocol(narrationMediaGrants);
    const terminal = new UtilityAgentTerminal(
      join(__dirname, "agent-utility.js"),
    );
    const applicationSupportDirectory = app.getPath("userData");
    const homeDirectory = app.getPath("home");
    const secretStore = new SecretStore({
      filePath: join(
        applicationSupportDirectory,
        "settings",
        "secrets.v1.json",
      ),
      protection: new ElectronSecretProtection(),
    });
    const installationStore = new CliInstallationStore(
      applicationSupportDirectory,
    );
    const characterLibrary = new CharacterLibraryService({
      settingsPath: join(
        applicationSupportDirectory,
        "settings",
        "character-library.v1.json",
      ),
    });
    const projectCatalog = new ProjectCatalog({
      filePath: join(
        applicationSupportDirectory,
        "settings",
        "projects.v1.json",
      ),
    });
    const synchronizeCliInstallations = async () => {
      const capabilities = await discoverCliCapabilities({
        homePath: homeDirectory,
        pathValue: process.env.PATH ?? "",
        parentEnvironment: process.env,
      });
      await installationStore.syncBuiltIn(capabilities);
      return capabilities;
    };
    const services = await options.createProductionServices({
      applicationSupportDirectory,
      homeDirectory,
      secretStore,
      installationStore,
      synchronizeCliInstallations,
    });
    const utilityEngine = new UtilityProductionEngine(
      join(__dirname, "production-utility.js"),
      services.batchAgentRunner,
      services.narrationAdapter,
      services.browserImageAutomationFactory,
      services.deliverySecretScanner ??
        new MainDeliverySecretScanner(secretStore),
    );
    utilityEngine.onProblem((problem) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(desktopChannels.engineProblem, {
            code: problem.code,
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
    agentTerminal = terminal;
    batchAgentRunner = services.batchAgentRunner ?? null;
    narrationFileStager = services.narrationFileStager ?? null;
    registerProjectIpc(utilityEngine, {
      narrationMediaGrants,
      characterLibrary,
      projectCatalog,
    });
    stopProductionEventIpc = registerProductionEventIpc(utilityEngine);
    registerSettingsIpc({
      secretStore,
      discoverCliCapabilities: synchronizeCliInstallations,
      openImageGenerationBrowserSession: () =>
        utilityEngine.openImageGenerationBrowserSession(),
    });
    const agentSettingsService = new AgentSettingsService({
      loadProfiles: () => utilityEngine.inspect({ type: "agent.profiles" }),
      loadSkills: () => utilityEngine.inspect({ type: "agent.skills" }),
      updateProfile: ({ expectedRevision, profile }) =>
        utilityEngine.execute({
          type: "agent.profile.update",
          commandId: `command_${randomUUID()}`,
          input: { expectedRevision, profile },
        }),
      installationStore,
      synchronizeCliInstallations,
    });
    registerAgentSettingsIpc({ service: agentSettingsService });
    registerAgentTerminalIpc({
      terminal,
      resolveStart: async (request) => {
        const [profiles, project] = await Promise.all([
          utilityEngine.inspect({ type: "agent.profiles" }),
          utilityEngine.inspect({ type: "project.snapshot" }),
          synchronizeCliInstallations(),
        ]);
        return resolveInteractiveAgentTerminalStart(request, {
          profiles,
          project,
          installations: await installationStore.list(),
          homePath: homeDirectory,
          // Credential Grants are application-local authority. Ticket 02 does
          // not expose grant management, so a portable Project declaration
          // alone can never release a configured secret.
          localGrants: [],
          getSecret: (slotId) => secretStore.get(slotId),
        });
      },
    });
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  if (hasSingleInstanceLock) {
    app.on("second-instance", () => {
      const window = BrowserWindow.getAllWindows()[0];
      if (window === undefined || window.isDestroyed()) {
        return;
      }
      if (window.isMinimized()) {
        window.restore();
      }
      window.focus();
    });
  }

  app.on("window-all-closed", () => {
    app.quit();
  });

  app.on("before-quit", (event) => {
    if (closingProject) {
      return;
    }
    event.preventDefault();
    closingProject = true;
    stopProductionEventIpc?.();
    stopProductionEventIpc = null;
    narrationMediaGrants.revokeAll();
    void shutdownApplicationServices({
      productionEngine,
      agentTerminal,
      batchAgentRunner,
      narrationFileStager,
    }).finally(() => app.quit());
  });
}

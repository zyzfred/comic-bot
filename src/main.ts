import { randomUUID } from "node:crypto";
import { constants as fileSystemConstants } from "node:fs";
import { access, lstat, realpath } from "node:fs/promises";
import { join } from "node:path";

import { app, BrowserWindow } from "electron";

import copy from "../docs/copy.zh-CN.json";
import {
  buildInteractiveInvocation,
  resolveGrantedSecretSlot
} from "./agents/agent-runner-adapter";
import { LocalBatchAgentRunner } from "./agents/local-batch-agent-runner";
import { discoverCliCapabilities } from "./agents/cli-discovery";
import { CliInstallationStore } from "./agents/cli-installation-store";
import { UtilityAgentTerminal } from "./agents/utility-agent-terminal";
import { UtilityProductionEngine } from "./engine/utility-production-engine";
import { BrowserImageGeneratorProblem } from "./images/browser-image-generator";
import { createProductionJimengBrowserImageGenerator } from "./images/jimeng-browser-adapter";
import { CalibratedNarrationAdapter } from "./narration/calibrated-narration-adapter";
import { MiniMaxAsyncNarrationAdapter } from "./narration/minimax-narration-adapter";
import { decodeMiniMaxDownloadedOutput } from "./narration/minimax-output-decoder";
import { MiniMaxNarrationFileStager } from "./narration/minimax-narration-file-stager";
import { WorkerMiniMaxNarrationFileDecoder } from "./narration/worker-minimax-narration-file-decoder";
import { registerAgentTerminalIpc } from "./main/agent-terminal-ipc";
import { registerAgentSettingsIpc } from "./main/agent-settings-ipc";
import { AgentSettingsService } from "./main/agent-settings-service";
import { ElectronSecretProtection } from "./main/electron-secret-protection";
import { registerProjectIpc } from "./main/project-ipc";
import { NarrationMediaGrantStore } from "./main/narration-media-grant-store";
import {
  installNarrationMediaProtocol,
  registerNarrationMediaScheme,
} from "./main/narration-media-protocol";
import { ProjectBatchAgentRuntimeResolver } from "./main/project-batch-agent-runtime-resolver";
import { registerProductionEventIpc } from "./main/production-event-ipc";
import { registerSettingsIpc } from "./main/settings-ipc";
import { MainDeliverySecretScanner } from "./main/delivery-secret-scanner";
import { shutdownApplicationServices } from "./main/shutdown-application-services";
import { SecretStore } from "./settings/secret-store";
import { desktopChannels } from "./shared/desktop-api";

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string;

app.setName(copy["app.name"]);
registerNarrationMediaScheme();
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}
let productionEngine: UtilityProductionEngine | null = null;
let agentTerminal: UtilityAgentTerminal | null = null;
let batchAgentRunner: LocalBatchAgentRunner | null = null;
let stopProductionEventIpc: (() => void) | null = null;
let narrationFileStager: MiniMaxNarrationFileStager | null = null;
const narrationMediaGrants = new NarrationMediaGrantStore();
let closingProject = false;

const trustedChromeExecutableCandidates = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
] as const;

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

  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  window.once("closed", () => narrationMediaGrants.revokeAll());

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
  if (!hasSingleInstanceLock) {
    return;
  }
  installNarrationMediaProtocol(narrationMediaGrants);
  const terminal = new UtilityAgentTerminal(join(__dirname, "agent-utility.js"));
  const secretStore = new SecretStore({
    filePath: join(app.getPath("userData"), "settings", "secrets.v1.json"),
    protection: new ElectronSecretProtection()
  });
  const installationStore = new CliInstallationStore(app.getPath("userData"));
  const discoverAndSyncCliInstallations = async () => {
    const capabilities = await discoverCliCapabilities({
      homePath: app.getPath("home"),
      pathValue: process.env.PATH ?? "",
      parentEnvironment: process.env
    });
    await installationStore.syncBuiltIn(capabilities);
    return capabilities;
  };
  const localBatchAgentRunner = new LocalBatchAgentRunner(
    new ProjectBatchAgentRuntimeResolver({
      homePath: app.getPath("home"),
      pathValue: process.env.PATH ?? "",
      installationStore,
      synchronizeCliInstallations: discoverAndSyncCliInstallations
    })
  );
  const fileDecoder = new WorkerMiniMaxNarrationFileDecoder(
    join(__dirname, "minimax-narration-decoder-worker.js")
  );
  const fileStager = new MiniMaxNarrationFileStager({
    stagingRoot: join(
      app.getPath("userData"),
      "runtime",
      "narration-staging",
    ),
    decodeFile: (request, signal) => fileDecoder.decodeFile(request, signal)
  });
  // A poisoned runtime staging directory disables formal provider downloads,
  // but must not prevent the local Project UI from opening for recovery.
  await fileStager.initialize().catch(() => undefined);
  const narrationAdapter = new CalibratedNarrationAdapter(
    (resolveProviderSpeed) =>
      new MiniMaxAsyncNarrationAdapter({
        resolveApiKey: () =>
          secretStore.get("secret_slot_minimax_api_key"),
        resolveProviderSpeed,
        decodeDownloadedOutput: decodeMiniMaxDownloadedOutput,
        stageDownloadedOutput: (input) =>
          fileStager.stageDownloadedOutput(input),
        releaseStagedOutput: (token) =>
          fileStager.releaseStagedOutput(token)
      })
  );
  const utilityEngine = new UtilityProductionEngine(
    join(__dirname, "production-utility.js"),
    localBatchAgentRunner,
    narrationAdapter,
    async () =>
      createProductionJimengBrowserImageGenerator({
        applicationSupportDirectory: app.getPath("userData"),
        trustedChromeExecutablePath: await discoverTrustedChromeExecutable()
      }),
    new MainDeliverySecretScanner(secretStore),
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
  agentTerminal = terminal;
  batchAgentRunner = localBatchAgentRunner;
  narrationFileStager = fileStager;
  registerProjectIpc(utilityEngine, { narrationMediaGrants });
  stopProductionEventIpc = registerProductionEventIpc(utilityEngine);
  registerSettingsIpc({
    secretStore,
    discoverCliCapabilities: discoverAndSyncCliInstallations
  });
  const agentSettingsService = new AgentSettingsService({
    loadProfiles: () => utilityEngine.inspect({ type: "agent.profiles" }),
    loadSkills: () => utilityEngine.inspect({ type: "agent.skills" }),
    updateProfile: ({ expectedRevision, profile }) =>
      utilityEngine.execute({
        type: "agent.profile.update",
        commandId: `command_${randomUUID()}`,
        input: { expectedRevision, profile }
      }),
    installationStore,
    synchronizeCliInstallations: discoverAndSyncCliInstallations
  });
  registerAgentSettingsIpc({ service: agentSettingsService });
  registerAgentTerminalIpc({
    terminal,
    resolveStart: async (request) => {
      const [profiles, project] = await Promise.all([
        utilityEngine.inspect({ type: "agent.profiles" }),
        utilityEngine.inspect({ type: "project.snapshot" }),
        discoverAndSyncCliInstallations()
      ]);
      const profile = profiles.profiles.find(({ id }) => id === request.profileId);
      if (profile === undefined || !profile.enabled) {
        throw new AgentStartProblem("agent.profile_unavailable");
      }
      const installation = (await installationStore.list()).find(
        ({ installationId }) =>
          installationId === profile.runner.installationId
      );
      if (
        installation === undefined ||
        installation.kind !== profile.runner.kind ||
        !installation.capabilities.includes("interactive")
      ) {
        throw new AgentStartProblem("agent.cli_unavailable");
      }
      const grantedSecretSlot = resolveGrantedSecretSlot({
        kind: profile.runner.kind,
        installationId: installation.installationId,
        profileSecretSlotIds: profile.secretSlotIds,
        // Credential Grants are application-local authority. Ticket 02 does
        // not expose grant management, so a portable Project declaration
        // alone can never release a configured secret.
        localGrants: []
      });
      const secret =
        grantedSecretSlot !== null
          ? await secretStore.get(grantedSecretSlot)
          : null;
      const invocation = buildInteractiveInvocation({
        kind: profile.runner.kind,
        capabilities: installation.capabilities,
        executablePath: installation.executablePath,
        projectPath: project.project.packagePath,
        homePath: app.getPath("home"),
        model: profile.model,
        secret,
        columns: request.columns,
        rows: request.rows
      });
      return {
        invocation,
        projection: {
          profileId: profile.id,
          profileLabel: profile.label,
          runnerKind: profile.runner.kind,
          model:
            profile.model.strategy === "provider_default"
              ? copy["agent.model.providerDefault"]
              : profile.model.model,
          skillIds: profile.skills.map(({ id }) => id)
        }
      };
    }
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
    narrationFileStager
  }).finally(() => app.quit());
});

class AgentStartProblem extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "AgentStartProblem";
  }
}

async function discoverTrustedChromeExecutable(): Promise<string> {
  for (const candidate of trustedChromeExecutableCandidates) {
    try {
      const before = await lstat(candidate, { bigint: true });
      if (
        before.isSymbolicLink() ||
        !before.isFile() ||
        (before.mode & 0o111n) === 0n
      ) {
        continue;
      }
      const canonical = await realpath(candidate);
      if (canonical !== candidate) {
        continue;
      }
      await access(candidate, fileSystemConstants.X_OK);
      const after = await lstat(candidate, { bigint: true });
      if (
        after.isSymbolicLink() ||
        !after.isFile() ||
        after.dev !== before.dev ||
        after.ino !== before.ino ||
        after.ctimeNs !== before.ctimeNs ||
        after.mode !== before.mode
      ) {
        continue;
      }
      return canonical;
    } catch {
      // Continue through the fixed application-owned discovery list.
    }
  }
  throw new BrowserImageGeneratorProblem("browser.chrome_unavailable", true);
}

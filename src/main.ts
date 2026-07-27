import { randomUUID } from "node:crypto";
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
import { registerAgentTerminalIpc } from "./main/agent-terminal-ipc";
import { registerAgentSettingsIpc } from "./main/agent-settings-ipc";
import { AgentSettingsService } from "./main/agent-settings-service";
import { ElectronSecretProtection } from "./main/electron-secret-protection";
import { registerProjectIpc } from "./main/project-ipc";
import { ProjectBatchAgentRuntimeResolver } from "./main/project-batch-agent-runtime-resolver";
import { registerProductionEventIpc } from "./main/production-event-ipc";
import { registerSettingsIpc } from "./main/settings-ipc";
import { SecretStore } from "./settings/secret-store";
import { desktopChannels } from "./shared/desktop-api";

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string;

app.setName(copy["app.name"]);
let productionEngine: UtilityProductionEngine | null = null;
let agentTerminal: UtilityAgentTerminal | null = null;
let batchAgentRunner: LocalBatchAgentRunner | null = null;
let stopProductionEventIpc: (() => void) | null = null;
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

  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());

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
  const utilityEngine = new UtilityProductionEngine(
    join(__dirname, "production-utility.js"),
    localBatchAgentRunner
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
  registerProjectIpc(utilityEngine);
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
  void Promise.allSettled([
    agentTerminal?.shutdown() ?? Promise.resolve(),
    productionEngine?.shutdown() ?? Promise.resolve(),
    batchAgentRunner?.shutdown() ?? Promise.resolve()
  ]).finally(() => app.quit());
});

class AgentStartProblem extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "AgentStartProblem";
  }
}

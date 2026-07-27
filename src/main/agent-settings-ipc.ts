import { BrowserWindow, dialog, ipcMain } from "electron";
import type { OpenDialogOptions } from "electron";

import { CliInstallationProblem } from "../agents/cli-installation-store";
import { ProductionProblem } from "../engine/production-engine";
import type {
  AgentSettingsSnapshot,
  CliInstallationProjection
} from "../shared/agent-settings-contract";
import type { DesktopResult } from "../shared/desktop-api";
import { desktopChannels } from "../shared/desktop-api";
import {
  AgentSettingsProblem,
  type AgentSettingsService
} from "./agent-settings-service";
import { isTrustedMainFrame } from "./trusted-ipc";

interface AgentSettingsIpcDependencies {
  service: AgentSettingsService;
}

export function registerAgentSettingsIpc({
  service
}: AgentSettingsIpcDependencies): void {
  ipcMain.handle(
    desktopChannels.agentSettings,
    async (event): Promise<DesktopResult<AgentSettingsSnapshot>> => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        return { ok: true, value: await service.inspect() };
      } catch (error) {
        return problemResult(error, "agent.settings_unavailable");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.agentProfileUpdate,
    async (
      event,
      request: unknown
    ): Promise<DesktopResult<AgentSettingsSnapshot>> => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        return { ok: true, value: await service.update(request) };
      } catch (error) {
        return problemResult(error, "agent.profile_update_failed");
      }
    }
  );

  ipcMain.handle(
    desktopChannels.chooseCustomCliInstallation,
    async (
      event
    ): Promise<DesktopResult<CliInstallationProjection | null>> => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        const executablePath = await showExecutableDialog();
        return {
          ok: true,
          value:
            executablePath === null
              ? null
              : await service.registerCustom(executablePath)
        };
      } catch (error) {
        return problemResult(error, "cli.installation_failed");
      }
    }
  );
}

async function showExecutableDialog(): Promise<string | null> {
  const options: OpenDialogOptions = {
    properties: ["openFile"]
  };
  const focusedWindow = BrowserWindow.getFocusedWindow();
  const result =
    focusedWindow === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(focusedWindow, options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

function rejectedRequest<T>(): DesktopResult<T> {
  return { ok: false, problem: { code: "desktop.request_rejected" } };
}

function problemResult<T>(
  error: unknown,
  fallbackCode: string
): DesktopResult<T> {
  return {
    ok: false,
    problem: {
      code:
        error instanceof AgentSettingsProblem ||
        error instanceof CliInstallationProblem ||
        error instanceof ProductionProblem
          ? error.code
          : fallbackCode
    }
  };
}

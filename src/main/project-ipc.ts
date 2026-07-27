import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { BrowserWindow, dialog, ipcMain } from "electron";
import type { OpenDialogOptions } from "electron";

import type { ProductionEngine } from "../engine/production-engine";
import { ProductionProblem } from "../engine/production-engine";
import type {
  CreateProjectRequest,
  DesktopResult
} from "../shared/desktop-api";
import { desktopChannels } from "../shared/desktop-api";
import { projectPackageSuffix } from "../shared/project-package";
import { isTrustedMainFrame } from "./trusted-ipc";

interface RecoverableProductionEngine extends ProductionEngine {
  retryRecovery(): Promise<Awaited<ReturnType<typeof inspectProject>> | null>;
}

export function registerProjectIpc(engine: RecoverableProductionEngine): void {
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
        return { ok: true, value: await inspectProject(engine) };
      } catch (error) {
        return problemResult(error, "project.open_failed");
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

function rejectedRequest<T>(): DesktopResult<T> {
  return { ok: false, problem: { code: "desktop.request_rejected" } };
}

async function inspectProject(engine: ProductionEngine) {
  return engine.inspect({ type: "project.snapshot" });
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
      code: error instanceof ProductionProblem ? error.code : fallbackCode
    }
  };
}

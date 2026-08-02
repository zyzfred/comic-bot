import { ipcMain } from "electron";

import type { DiscoveredCliCapability } from "../agents/cli-discovery";
import type { SecretStore } from "../settings/secret-store";
import { SecretProblem } from "../settings/secret-store";
import type {
  DesktopResult
} from "../shared/desktop-api";
import { desktopChannels } from "../shared/desktop-api";
import type {
  CliCapability,
  ImageGenerationBrowserSession,
  PutSecretRequest,
  RemoveSecretRequest,
  SecretStoreStatus,
  UpdateNarrationServiceRegionRequest
} from "../shared/settings-contract";
import {
  isBuiltInSecretSlotId,
  isNarrationServiceRegion
} from "../shared/settings-contract";
import { isTrustedMainFrame } from "./trusted-ipc";

interface SettingsIpcDependencies {
  secretStore: SecretStore;
  discoverCliCapabilities(): Promise<DiscoveredCliCapability[]>;
  openImageGenerationBrowserSession(): Promise<ImageGenerationBrowserSession>;
}

export function registerSettingsIpc({
  secretStore,
  discoverCliCapabilities,
  openImageGenerationBrowserSession,
}: SettingsIpcDependencies): void {
  ipcMain.handle(
    desktopChannels.secretStatus,
    async (event): Promise<DesktopResult<SecretStoreStatus>> => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        return { ok: true, value: await secretStore.status() };
      } catch (error) {
        return problemResult(error);
      }
    }
  );

  ipcMain.handle(
    desktopChannels.putSecret,
    async (
      event,
      request: PutSecretRequest
    ): Promise<DesktopResult<SecretStoreStatus>> => {
      if (!isTrustedMainFrame(event) || !isPutSecretRequest(request)) {
        return rejectedRequest();
      }
      try {
        await secretStore.put(request.slotId, request.value);
        return { ok: true, value: await secretStore.status() };
      } catch (error) {
        return problemResult(error);
      }
    }
  );

  ipcMain.handle(
    desktopChannels.removeSecret,
    async (
      event,
      request: RemoveSecretRequest
    ): Promise<DesktopResult<SecretStoreStatus>> => {
      if (!isTrustedMainFrame(event) || !isRemoveSecretRequest(request)) {
        return rejectedRequest();
      }
      try {
        await secretStore.delete(request.slotId);
        return { ok: true, value: await secretStore.status() };
      } catch (error) {
        return problemResult(error);
      }
    }
  );

  ipcMain.handle(
    desktopChannels.updateNarrationServiceRegion,
    async (
      event,
      request: UpdateNarrationServiceRegionRequest
    ): Promise<DesktopResult<SecretStoreStatus>> => {
      if (
        !isTrustedMainFrame(event) ||
        !isUpdateNarrationServiceRegionRequest(request)
      ) {
        return rejectedRequest();
      }
      try {
        await secretStore.setNarrationServiceRegion(request.region);
        return { ok: true, value: await secretStore.status() };
      } catch (error) {
        return problemResult(error);
      }
    }
  );

  ipcMain.handle(
    desktopChannels.imageGenerationBrowserOpen,
    async (
      event,
    ): Promise<DesktopResult<ImageGenerationBrowserSession>> => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        return { ok: true, value: await openImageGenerationBrowserSession() };
      } catch {
        return {
          ok: false,
          problem: { code: "images.login_unavailable", retryable: true },
        };
      }
    },
  );

  ipcMain.handle(
    desktopChannels.discoverCliCapabilities,
    async (event): Promise<DesktopResult<CliCapability[]>> => {
      if (!isTrustedMainFrame(event)) {
        return rejectedRequest();
      }
      try {
        const capabilities = await discoverCliCapabilities();
        return { ok: true, value: capabilities.map(toPublicCliCapability) };
      } catch {
        return {
          ok: false,
          problem: { code: "cli.discovery_failed" }
        };
      }
    }
  );
}

function toPublicCliCapability(
  capability: DiscoveredCliCapability
): CliCapability {
  if (capability.status === "available") {
    return {
      kind: capability.kind,
      status: capability.status,
      version: capability.version
    };
  }
  if (capability.status === "not_found") {
    return {
      kind: capability.kind,
      status: capability.status,
      version: capability.version
    };
  }
  return {
    kind: capability.kind,
    status: capability.status,
    version: capability.version
  };
}

function isPutSecretRequest(value: unknown): value is PutSecretRequest {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).sort().join(",") === "slotId,value" &&
    "slotId" in value &&
    isBuiltInSecretSlotId(value.slotId) &&
    "value" in value &&
    typeof value.value === "string"
  );
}

function isRemoveSecretRequest(value: unknown): value is RemoveSecretRequest {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).join(",") === "slotId" &&
    "slotId" in value &&
    isBuiltInSecretSlotId(value.slotId)
  );
}

function isUpdateNarrationServiceRegionRequest(
  value: unknown
): value is UpdateNarrationServiceRegionRequest {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).join(",") === "region" &&
    "region" in value &&
    isNarrationServiceRegion(value.region)
  );
}

function rejectedRequest<T>(): DesktopResult<T> {
  return { ok: false, problem: { code: "secret.request_rejected" } };
}

function problemResult<T>(error: unknown): DesktopResult<T> {
  return {
    ok: false,
    problem: {
      code:
        error instanceof SecretProblem
          ? error.code
          : "secret.store_unavailable"
    }
  };
}

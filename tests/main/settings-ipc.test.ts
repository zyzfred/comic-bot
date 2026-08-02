import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import { registerSettingsIpc } from "../../src/main/settings-ipc";
import {
  SecretStore,
  type SecretProtection,
} from "../../src/settings/secret-store";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => unknown>(),
}));

const temporaryRoots: string[] = [];

vi.mock("electron", () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: any[]) => unknown) => {
      electronBoundary.handlers.set(channel, handler);
    }),
  },
}));

vi.mock("../../src/main/trusted-ipc", () => ({
  isTrustedMainFrame: () => true,
}));

afterEach(async () => {
  electronBoundary.handlers.clear();
  await Promise.all(
    temporaryRoots.splice(0).map((path) =>
      rm(path, { recursive: true, force: true }),
    ),
  );
});

test("the narration-service region IPC accepts only a fixed region and returns no secret value", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-settings-ipc-"));
  temporaryRoots.push(rootPath);
  const store = new SecretStore({
    filePath: join(rootPath, "settings", "secrets.v1.json"),
    protection: new ReversibleTestProtection(),
  });
  const sentinel = "api-key-secret";
  await store.put("secret_slot_minimax_api_key", sentinel);
  registerSettingsIpc({
    secretStore: store,
    discoverCliCapabilities: vi.fn().mockResolvedValue([]),
    openImageGenerationBrowserSession: vi.fn().mockResolvedValue({
      status: "login_required",
    }),
  });
  const handler = electronBoundary.handlers.get(
    desktopChannels.updateNarrationServiceRegion,
  );

  await expect(handler!({ sender: {} }, { region: "china" })).resolves.toEqual({
    ok: true,
    value: {
      available: true,
      narrationServiceRegion: "china",
      slots: [{ id: "secret_slot_minimax_api_key", configured: true }],
    },
  });
  expect(
    JSON.stringify(await handler!({ sender: {} }, { region: "china" })),
  ).not.toContain(sentinel);

  await expect(
    handler!({ sender: {} }, { region: "https://example.invalid" }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "secret.request_rejected" },
  });
  await expect(store.getNarrationServiceRegion()).resolves.toBe("china");
});

test("the image-generation login IPC opens only the dedicated browser session", async () => {
  const rootPath = await mkdtemp(join(tmpdir(), "static-comic-settings-ipc-"));
  temporaryRoots.push(rootPath);
  const openImageGenerationBrowserSession = vi.fn().mockResolvedValue({
    status: "login_required",
  });
  const store = new SecretStore({
    filePath: join(rootPath, "settings", "secrets.v1.json"),
    protection: new ReversibleTestProtection(),
  });
  registerSettingsIpc({
    secretStore: store,
    discoverCliCapabilities: vi.fn().mockResolvedValue([]),
    openImageGenerationBrowserSession,
  });
  const handler = electronBoundary.handlers.get(
    desktopChannels.imageGenerationBrowserOpen,
  );

  await expect(handler!({ sender: {} })).resolves.toEqual({
    ok: true,
    value: { status: "login_required" },
  });
  expect(openImageGenerationBrowserSession).toHaveBeenCalledWith();
});

class ReversibleTestProtection implements SecretProtection {
  async isAvailable(): Promise<boolean> {
    return true;
  }

  async encryptString(value: string): Promise<Buffer> {
    return Buffer.from(value, "utf8");
  }

  async decryptString(
    value: Buffer,
  ): Promise<{ value: string; shouldReEncrypt: boolean }> {
    return { value: value.toString("utf8"), shouldReEncrypt: false };
  }
}

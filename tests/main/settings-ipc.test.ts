import { expect, test, vi } from "vitest";

import { registerSettingsIpc } from "../../src/main/settings-ipc";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => unknown>(),
}));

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

test("the MiniMax region IPC accepts only a fixed region and returns no secret value", async () => {
  const status = {
    available: true,
    minimaxApiRegion: "china" as const,
    slots: [{ id: "secret_slot_minimax_api_key" as const, configured: true as const }],
  };
  const setMiniMaxApiRegion = vi.fn().mockResolvedValue(undefined);
  registerSettingsIpc({
    secretStore: {
      status: vi.fn().mockResolvedValue(status),
      setMiniMaxApiRegion,
    } as never,
    discoverCliCapabilities: vi.fn().mockResolvedValue([]),
  });
  const handler = electronBoundary.handlers.get(
    desktopChannels.updateMiniMaxApiRegion,
  );

  await expect(handler!({ sender: {} }, { region: "china" })).resolves.toEqual({
    ok: true,
    value: status,
  });
  expect(setMiniMaxApiRegion).toHaveBeenCalledWith("china");
  expect(
    JSON.stringify(await handler!({ sender: {} }, { region: "china" })),
  ).not.toContain("api-key-secret");

  await expect(
    handler!({ sender: {} }, { region: "https://example.invalid" }),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "secret.request_rejected" },
  });
  expect(setMiniMaxApiRegion).toHaveBeenCalledTimes(2);
});

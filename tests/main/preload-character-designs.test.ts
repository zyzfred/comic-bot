import { expect, test, vi } from "vitest";

import type { StaticComicDesktopApi } from "../../src/shared/desktop-api";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
}));

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: electronBoundary.exposeInMainWorld },
  ipcRenderer: {
    invoke: electronBoundary.invoke,
    on: electronBoundary.on,
    off: electronBoundary.off,
  },
}));

await import("../../src/preload");

test("the preload forwards Character Designs and reference previews through provider-neutral channels", async () => {
  const api = electronBoundary.exposeInMainWorld.mock.calls[0]?.[1] as
    | StaticComicDesktopApi
    | undefined;
  expect(api).toBeDefined();
  const sourceRequest = { sourceId: "source_fixture" };
  const runRequest = {
    ...sourceRequest,
    expectedSourceSha256: "a".repeat(64),
  };
  const changeRequest = {
    ...sourceRequest,
    expectedProjectRevision: "b".repeat(64),
    expectedCatalogRevision: 1,
    change: {
      type: "text_identity.set" as const,
      textIdentityId: "identity_guard",
      approvalStatus: "approved" as const,
    },
  };
  const importRequest = {
    ...sourceRequest,
    characterDesignId: "character_design_young",
    expectedProjectRevision: "c".repeat(64),
    expectedCatalogRevision: 2,
  };
  const previewRequest = {
    ...sourceRequest,
    characterDesignId: "character_design_young",
    referenceId: "local_reference_young_1",
  };

  await api!.getCharacterDesigns(sourceRequest);
  await api!.runCharacterDesigns(runRequest);
  await api!.changeCharacterDesigns(changeRequest);
  await api!.chooseAndImportCharacterReference(importRequest);
  await api!.getCharacterReferenceImage(previewRequest);

  expect(electronBoundary.invoke.mock.calls).toEqual([
    [desktopChannels.sourceCharacterDesigns, sourceRequest],
    [desktopChannels.sourceCharacterDesignsRun, runRequest],
    [desktopChannels.sourceCharacterDesignsChange, changeRequest],
    [desktopChannels.chooseAndImportCharacterReference, importRequest],
    [desktopChannels.characterReferenceImage, previewRequest],
  ]);
});

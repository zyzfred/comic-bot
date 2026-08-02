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
  const manualRequest = {
    ...sourceRequest,
    expectedProjectRevision: "d".repeat(64),
    draft: {
      name: "阿青",
      stateLabel: "初入江湖",
      triggerDescription: "第一集至拜入宗门前",
      ageDescription: "十六岁",
      identityPrompt: "清瘦少年，黑色束发，背负竹剑",
      referencePrompt:
        "2D 中国仙侠风，白色背景，正面，全身站姿，完整脚部，人物居中，无文字，无水印",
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
  await api!.createManualCharacterDesigns(manualRequest);
  await api!.changeCharacterDesigns(changeRequest);
  await api!.chooseAndImportCharacterReference(importRequest);
  await api!.getCharacterReferenceImage(previewRequest);

  expect(electronBoundary.invoke.mock.calls).toEqual([
    [desktopChannels.sourceCharacterDesigns, sourceRequest],
    [desktopChannels.sourceCharacterDesignsRun, runRequest],
    [desktopChannels.sourceCharacterDesignsManualCreate, manualRequest],
    [desktopChannels.sourceCharacterDesignsChange, changeRequest],
    [desktopChannels.chooseAndImportCharacterReference, importRequest],
    [desktopChannels.characterReferenceImage, previewRequest],
  ]);
});

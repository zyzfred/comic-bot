import { afterEach, expect, test, vi } from "vitest";

import type { ProductionEngine } from "../../src/engine/production-engine";
import type { CharacterLibraryService } from "../../src/characters/character-library";
import { registerProjectIpc } from "../../src/main/project-ipc";
import { desktopChannels } from "../../src/shared/desktop-api";

const electronBoundary = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  showOpenDialog: vi.fn(),
  openPath: vi.fn(),
  readLocalReferenceCandidate: vi.fn(),
}));

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => [],
    getFocusedWindow: () => null,
  },
  dialog: { showOpenDialog: electronBoundary.showOpenDialog },
  shell: { openPath: electronBoundary.openPath },
  ipcMain: {
    handle: vi.fn(
      (channel: string, handler: (...args: unknown[]) => unknown) => {
        electronBoundary.handlers.set(channel, handler);
      },
    ),
  },
}));

vi.mock("../../src/main/trusted-ipc", () => ({
  isTrustedMainFrame: () => true,
}));

vi.mock("../../src/characters/local-reference-import", () => ({
  readLocalReferenceCandidate: electronBoundary.readLocalReferenceCandidate,
}));

afterEach(() => {
  electronBoundary.handlers.clear();
  electronBoundary.showOpenDialog.mockReset();
  electronBoundary.openPath.mockReset();
  electronBoundary.readLocalReferenceCandidate.mockReset();
});

test("Character Designs IPC exposes query, generation, and precise catalog mutation through narrow commands", async () => {
  const snapshot = characterSnapshot(2);
  const invalidation = {
    promptIds: ["prompt_young"],
    imageJobIds: ["image_job_young"],
    candidateSelectionIds: ["selection_young"],
    renderIds: ["render_episode_01"],
  };
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ commandId: "run", status: "accepted" })
    .mockResolvedValueOnce({
      commandId: "change",
      status: "accepted",
      characterDesignInvalidation: invalidation,
    });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }));

  const sourceRequest = { sourceId: "source_fixture" };
  await expect(
    handler(desktopChannels.sourceCharacterDesigns)({}, sourceRequest),
  ).resolves.toEqual({ ok: true, value: snapshot });

  const runRequest = {
    ...sourceRequest,
    expectedSourceSha256: "a".repeat(64),
  };
  await expect(
    handler(desktopChannels.sourceCharacterDesignsRun)({}, runRequest),
  ).resolves.toEqual({ ok: true, value: snapshot });

  const changeRequest = {
    ...sourceRequest,
    expectedProjectRevision: "b".repeat(64),
    expectedCatalogRevision: 1,
    change: {
      type: "character_design.set" as const,
      characterDesignId: "character_design_young",
      identityPrompt: "清瘦少年，高束发，深青短衫",
    },
  };
  await expect(
    handler(desktopChannels.sourceCharacterDesignsChange)({}, changeRequest),
  ).resolves.toEqual({
    ok: true,
    value: { snapshot, invalidation },
  });

  expect(execute.mock.calls.map(([command]) => command)).toEqual([
    {
      type: "production.run",
      commandId: expect.stringMatching(/^command_/u),
      input: {
        target: { kind: "character_designs", sourceId: "source_fixture" },
        expectedSourceSha256: "a".repeat(64),
      },
    },
    {
      type: "characters.catalog.change",
      commandId: expect.stringMatching(/^command_/u),
      input: changeRequest,
    },
  ]);
  expect(inspect).toHaveBeenCalledWith({
    type: "source.character_designs",
    input: sourceRequest,
  });
});

test("Character Designs IPC accepts the atomic text identity approval command", async () => {
  const snapshot = characterSnapshot(3);
  const execute = vi.fn().mockResolvedValue({
    commandId: "approve-text-identities",
    status: "accepted",
    characterDesignInvalidation: {
      promptIds: [],
      imageJobIds: [],
      candidateSelectionIds: [],
      renderIds: [],
    },
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }));

  const request = {
    sourceId: "source_fixture",
    expectedProjectRevision: "c".repeat(64),
    expectedCatalogRevision: 3,
    change: { type: "text_identities.approve_all" as const },
  };

  await expect(
    handler(desktopChannels.sourceCharacterDesignsChange)({}, request),
  ).resolves.toEqual({
    ok: true,
    value: {
      snapshot,
      invalidation: {
        promptIds: [],
        imageJobIds: [],
        candidateSelectionIds: [],
        renderIds: [],
      },
    },
  });
  expect(execute).toHaveBeenCalledWith({
    type: "characters.catalog.change",
    commandId: expect.stringMatching(/^command_/u),
    input: request,
  });
});

test("Character Designs IPC accepts a selection among persisted Local References", async () => {
  const snapshot = characterSnapshot(4);
  const invalidation = {
    promptIds: ["prompt_young"],
    imageJobIds: ["image_job_young"],
    candidateSelectionIds: ["selection_young"],
    renderIds: ["render_episode_01"],
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "select-character-reference",
    status: "accepted",
    characterDesignInvalidation: invalidation,
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }));

  const request = {
    sourceId: "source_fixture",
    expectedProjectRevision: "d".repeat(64),
    expectedCatalogRevision: 4,
    change: {
      type: "character_design.reference.select" as const,
      characterDesignId: "character_design_young",
      localReferenceId: "local_reference_young_alternate",
    },
  };

  await expect(
    handler(desktopChannels.sourceCharacterDesignsChange)({}, request),
  ).resolves.toEqual({
    ok: true,
    value: { snapshot, invalidation },
  });
  expect(execute).toHaveBeenCalledWith({
    type: "characters.catalog.change",
    commandId: expect.stringMatching(/^command_/u),
    input: request,
  });
});

test("manual Character Design IPC accepts only a bounded visual draft and never starts an Agent run", async () => {
  const snapshot = characterSnapshot(1);
  const invalidation = {
    promptIds: [],
    imageJobIds: [],
    candidateSelectionIds: [],
    renderIds: [],
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "manual",
    status: "accepted",
    characterDesignInvalidation: invalidation,
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }));
  const request = {
    sourceId: "source_fixture",
    expectedProjectRevision: "a".repeat(64),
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

  await expect(
    handler(desktopChannels.sourceCharacterDesignsManualCreate)({}, request),
  ).resolves.toEqual({
    ok: true,
    value: { snapshot, invalidation },
  });
  expect(execute).toHaveBeenCalledWith({
    type: "characters.catalog.create_manual",
    commandId: expect.stringMatching(/^command_/u),
    input: request,
  });

  execute.mockClear();
  await expect(
    handler(desktopChannels.sourceCharacterDesignsManualCreate)(
      {},
      {
        ...request,
        sourcePath: "/must/not/cross/ipc",
      },
    ),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(execute).not.toHaveBeenCalled();
});

test("Character Library IPC keeps paths in Main, publishes approved roles, and materializes an entry through narrow commands", async () => {
  const librarySnapshot = {
    configured: true,
    libraryName: "角色库",
    entries: [
      {
        id: "character_library_entry_aqing_young",
        name: "阿青－初入江湖",
        characterName: "阿青",
        stateLabel: "初入江湖",
        referenceCount: 1,
      },
    ],
  };
  const library = {
    snapshot: vi.fn().mockResolvedValue(librarySnapshot),
    configure: vi.fn().mockResolvedValue(librarySnapshot),
    rootForFinder: vi.fn().mockResolvedValue("/private/library"),
    publish: vi.fn().mockResolvedValue(librarySnapshot.entries[0]),
    renameEntry: vi.fn().mockResolvedValue(librarySnapshot),
    readImport: vi.fn().mockResolvedValue({
      entry: {
        schemaVersion: 1,
        id: "character_library_entry_aqing_young",
        name: "阿青－初入江湖",
        characterName: "阿青",
        stateLabel: "初入江湖",
        triggerDescription: "第一集至拜入宗门前",
        ageDescription: "十六岁",
        clothingDescription: "靛青短衫与竹剑",
        identityPrompt: "清瘦少年，黑色束发，背负竹剑",
        referencePrompt:
          "2D 中国仙侠风，白色背景，正面，全身站姿，完整脚部，人物居中，无文字，无水印",
        references: [],
      },
      referenceSourcePaths: ["/private/library/阿青/reference.png"],
    }),
  } as unknown as CharacterLibraryService;
  const characterDesigns = {
    sourceId: "source_fixture",
    status: "unapproved",
    problem: null,
    catalog: {
      revision: 4,
      protagonists: [
        {
          id: "character_aqing",
          name: "阿青",
          aliases: [],
          states: [
            {
              id: "character_state_young",
              label: "初入江湖",
              triggerDescription: "第一集至拜入宗门前",
              ageDescription: "十六岁",
              clothingDescription: "靛青短衫与竹剑",
              characterDesignId: "character_design_young",
            },
          ],
        },
      ],
      characterDesigns: [
        {
          id: "character_design_young",
          stateId: "character_state_young",
          libraryEntryId: "character_library_entry_aqing_young",
          identityPrompt: "清瘦少年，黑色束发，背负竹剑",
          referencePrompt:
            "2D 中国仙侠风，白色背景，正面，全身站姿，完整脚部，人物居中，无文字，无水印",
          localReferences: [
            {
              id: "local_reference_young_1",
              relativePath:
                "characters/references/character_design_young/a.png",
              sha256: "a".repeat(64),
              mediaType: "image/png",
            },
          ],
          approvalStatus: "approved",
          userEdited: true,
        },
      ],
      textIdentities: [],
    },
  };
  const invalidation = {
    promptIds: [],
    imageJobIds: [],
    candidateSelectionIds: [],
    renderIds: [],
  };
  const execute = vi.fn().mockResolvedValue({
    commandId: "library",
    status: "accepted",
    characterDesignInvalidation: invalidation,
  });
  const inspect = vi.fn((query: { type: string }) =>
    query.type === "project.snapshot"
      ? {
          revision: "a".repeat(64),
          project: { packagePath: "/project/fixture.staticcomic" },
        }
      : characterDesigns,
  );
  electronBoundary.showOpenDialog.mockResolvedValue({
    canceled: false,
    filePaths: ["/private/chosen-library"],
  });
  electronBoundary.openPath.mockResolvedValue("");
  registerProjectIpc(engineWith({ execute, inspect }), {
    characterLibrary: library,
  });

  await expect(handler(desktopChannels.characterLibrary)({})).resolves.toEqual({
    ok: true,
    value: librarySnapshot,
  });
  await expect(
    handler(desktopChannels.chooseCharacterLibraryDirectory)({}),
  ).resolves.toEqual({ ok: true, value: librarySnapshot });
  await expect(
    handler(desktopChannels.openCharacterLibrary)({}),
  ).resolves.toEqual({
    ok: true,
    value: null,
  });
  await expect(
    handler(desktopChannels.characterLibraryPublish)(
      {},
      {
        sourceId: "source_fixture",
        characterDesignId: "character_design_young",
        name: "阿青－初入江湖",
      },
    ),
  ).resolves.toEqual({ ok: true, value: librarySnapshot });
  await expect(
    handler(desktopChannels.characterLibraryImport)(
      {},
      {
        sourceId: "source_fixture",
        entryId: "character_library_entry_aqing_young",
      },
    ),
  ).resolves.toEqual({
    ok: true,
    value: { snapshot: characterDesigns, invalidation },
  });

  expect(library.configure).toHaveBeenCalledWith("/private/chosen-library");
  expect(electronBoundary.openPath).toHaveBeenCalledWith("/private/library");
  expect(library.publish).toHaveBeenCalledWith({
    name: "阿青－初入江湖",
    characterName: "阿青",
    stateLabel: "初入江湖",
    triggerDescription: "第一集至拜入宗门前",
    ageDescription: "十六岁",
    clothingDescription: "靛青短衫与竹剑",
    identityPrompt: "清瘦少年，黑色束发，背负竹剑",
    referencePrompt:
      "2D 中国仙侠风，白色背景，正面，全身站姿，完整脚部，人物居中，无文字，无水印",
    referenceSourcePaths: [
      "/project/fixture.staticcomic/characters/references/character_design_young/a.png",
    ],
  });
  expect(execute.mock.calls.map(([command]) => command)).toEqual([
    {
      type: "characters.catalog.import_library",
      commandId: expect.stringMatching(/^command_/u),
      input: {
        sourceId: "source_fixture",
        expectedProjectRevision: "a".repeat(64),
        expectedCatalogRevision: 4,
        libraryEntryId: "character_library_entry_aqing_young",
        draft: {
          name: "阿青",
          stateLabel: "初入江湖",
          triggerDescription: "第一集至拜入宗门前",
          ageDescription: "十六岁",
          clothingDescription: "靛青短衫与竹剑",
          identityPrompt: "清瘦少年，黑色束发，背负竹剑",
          referencePrompt:
            "2D 中国仙侠风，白色背景，正面，全身站姿，完整脚部，人物居中，无文字，无水印",
        },
      },
    },
    {
      type: "characters.reference.import",
      commandId: expect.stringMatching(/^command_/u),
      input: {
        sourceId: "source_fixture",
        characterDesignId: "character_design_young",
        sourcePath: "/private/library/阿青/reference.png",
        expectedProjectRevision: "a".repeat(64),
        expectedCatalogRevision: 4,
      },
    },
  ]);
});

test("Character Designs IPC owns the image picker and never sends an unvalidated path-shaped payload", async () => {
  const snapshot = characterSnapshot(3);
  const execute = vi.fn().mockResolvedValue({
    commandId: "import",
    status: "accepted",
    characterDesignInvalidation: {
      promptIds: ["prompt_young"],
      imageJobIds: [],
      candidateSelectionIds: [],
      renderIds: [],
    },
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  electronBoundary.showOpenDialog.mockResolvedValue({
    canceled: false,
    filePaths: ["/private/tmp/hero-reference.webp"],
  });
  registerProjectIpc(engineWith({ execute, inspect }));
  const request = {
    sourceId: "source_fixture",
    characterDesignId: "character_design_young",
    expectedProjectRevision: "b".repeat(64),
    expectedCatalogRevision: 2,
  };

  await expect(
    handler(desktopChannels.chooseAndImportCharacterReference)({}, request),
  ).resolves.toEqual({
    ok: true,
    value: {
      snapshot,
      invalidation: {
        promptIds: ["prompt_young"],
        imageJobIds: [],
        candidateSelectionIds: [],
        renderIds: [],
      },
    },
  });
  expect(electronBoundary.showOpenDialog).toHaveBeenCalledWith({
    properties: ["openFile"],
    filters: [
      {
        name: expect.any(String),
        extensions: ["png", "jpg", "jpeg", "webp"],
      },
    ],
  });
  expect(execute).toHaveBeenCalledWith({
    type: "characters.reference.import",
    commandId: expect.stringMatching(/^command_/u),
    input: {
      ...request,
      sourcePath: "/private/tmp/hero-reference.webp",
    },
  });

  execute.mockClear();
  electronBoundary.showOpenDialog.mockClear();
  await expect(
    handler(desktopChannels.chooseAndImportCharacterReference)(
      {},
      {
        ...request,
        sourcePath: "/must/not/cross/ipc",
      },
    ),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(electronBoundary.showOpenDialog).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
});

test("Character Reference actions cross IPC as bounded role commands without a provider payload", async () => {
  const snapshot = characterSnapshot(5);
  const execute = vi.fn().mockResolvedValue({
    commandId: "reference-generation",
    status: "accepted",
  });
  const inspect = vi.fn().mockResolvedValue(snapshot);
  registerProjectIpc(engineWith({ execute, inspect }));
  const request = {
    sourceId: "source_fixture",
    characterDesignId: "character_design_young",
    expectedProjectRevision: "e".repeat(64),
    expectedCatalogRevision: 5,
  };

  await expect(
    handler(desktopChannels.sourceCharacterReferenceGenerate)({}, request),
  ).resolves.toEqual({ ok: true, value: snapshot });
  await expect(
    handler(desktopChannels.sourceCharacterReferenceContinue)({}, request),
  ).resolves.toEqual({ ok: true, value: snapshot });
  await expect(
    handler(desktopChannels.sourceCharacterReferenceAbandon)({}, request),
  ).resolves.toEqual({ ok: true, value: snapshot });
  expect(execute.mock.calls.map(([command]) => command)).toEqual([
    {
      type: "characters.reference.generate",
      commandId: expect.stringMatching(/^command_/u),
      input: request,
    },
    {
      type: "characters.reference.continue",
      commandId: expect.stringMatching(/^command_/u),
      input: request,
    },
    {
      type: "characters.reference.abandon",
      commandId: expect.stringMatching(/^command_/u),
      input: request,
    },
  ]);

  execute.mockClear();
  await expect(
    handler(desktopChannels.sourceCharacterReferenceGenerate)(
      {},
      {
        ...request,
        prompt: "Provider payload must not cross IPC",
      },
    ),
  ).resolves.toEqual({
    ok: false,
    problem: { code: "desktop.request_rejected" },
  });
  expect(execute).not.toHaveBeenCalled();
});

test("Character Designs IPC returns only a catalog-bound, revalidated local reference preview", async () => {
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const referenceSha = "d".repeat(64);
  const snapshot = {
    sourceId: "source_fixture",
    status: "ready",
    problem: null,
    catalog: {
      revision: 3,
      protagonists: [],
      textIdentities: [],
      characterDesigns: [
        {
          id: "character_design_young",
          localReferences: [
            {
              id: "local_reference_young_1",
              relativePath: `characters/references/character_design_young/${referenceSha}.png`,
              sha256: referenceSha,
              mediaType: "image/png",
            },
          ],
        },
      ],
    },
  };
  const inspect = vi.fn(async (query: { type: string }) =>
    query.type === "project.snapshot"
      ? {
          revision: "a".repeat(64),
          project: { packagePath: "/project/fixture.staticcomic" },
        }
      : snapshot,
  );
  electronBoundary.readLocalReferenceCandidate.mockResolvedValue({
    bytes: pngBytes,
    extension: "png",
    mediaType: "image/png",
    sha256: referenceSha,
  });
  registerProjectIpc(engineWith({ execute: vi.fn(), inspect }));

  const request = {
    sourceId: "source_fixture",
    characterDesignId: "character_design_young",
    referenceId: "local_reference_young_1",
  };
  await expect(
    handler(desktopChannels.characterReferenceImage)({}, request),
  ).resolves.toEqual({
    ok: true,
    value: { mediaType: "image/png", imageBytes: new Uint8Array(pngBytes) },
  });
  expect(electronBoundary.readLocalReferenceCandidate).toHaveBeenCalledWith(
    `/project/fixture.staticcomic/characters/references/character_design_young/${referenceSha}.png`,
  );
});

function handler(channel: string): (...args: unknown[]) => unknown {
  const registered = electronBoundary.handlers.get(channel);
  expect(registered, channel).toBeDefined();
  return registered!;
}

function engineWith(overrides: {
  execute: ReturnType<typeof vi.fn>;
  inspect: ReturnType<typeof vi.fn>;
}): ProductionEngine & { retryRecovery(): Promise<null> } {
  return {
    ...overrides,
    events: vi.fn(),
    retryRecovery: vi.fn(),
  } as unknown as ProductionEngine & { retryRecovery(): Promise<null> };
}

function characterSnapshot(revision: number) {
  return {
    sourceId: "source_fixture",
    status: "unapproved",
    problem: null,
    catalog: {
      revision,
      characterDesigns: [],
      protagonists: [],
      textIdentities: [],
    },
  };
}

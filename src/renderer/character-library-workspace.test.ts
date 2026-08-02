import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import type { CharacterDesignsSnapshot } from "../shared/character-design-contract";
import {
  CharacterLibraryWorkspace,
  characterLibraryProjectRoles,
} from "./character-library-workspace";

const characterDesigns: CharacterDesignsSnapshot = {
  sourceId: "source_fixture",
  status: "ready",
  problem: null,
  catalog: {
    schemaVersion: 1,
    projectId: "project_fixture",
    sourceId: "source_fixture",
    sourceSha256: "a".repeat(64),
    analysisSha256: "b".repeat(64),
    revision: 2,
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
            characterDesignId: "character_design_young",
          },
        ],
      },
    ],
    characterDesigns: [
      {
        id: "character_design_young",
        stateId: "character_state_young",
        identityPrompt: "清瘦少年，黑色束发，背负竹剑",
        localReferences: [
          {
            id: "local_reference_young_1",
            relativePath: "characters/references/character_design_young/a.png",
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

function renderWorkspace(
  overrides: Partial<Parameters<typeof CharacterLibraryWorkspace>[0]> = {},
) {
  return renderToStaticMarkup(
    createElement(CharacterLibraryWorkspace, {
      sourceOptions: [{ id: "source_fixture", label: "凡人-01.txt" }],
      selectedSourceId: "source_fixture",
      characterDesigns,
      snapshot: {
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
      },
      loading: false,
      operation: null,
      problemCode: null,
      onSelectSource: vi.fn(),
      onChooseDirectory: vi.fn(),
      onOpenDirectory: vi.fn(),
      onReload: vi.fn(),
      onPublish: vi.fn(),
      onRename: vi.fn(),
      onImport: vi.fn(),
      ...overrides,
    }),
  );
}

test("本地角色库展示文件夹条目，并将导入说明为项目内复制", () => {
  const markup = renderWorkspace();

  expect(markup).toContain('aria-label="本地角色库"');
  expect(markup).toContain("在 Finder 中打开");
  expect(markup).toContain("角色库");
  expect(markup).toContain("阿青－初入江湖");
  expect(markup).toContain("导入到当前项目");
  expect(markup).toContain("移动或删除库文件不会影响项目");
  expect(markup).toContain("发布到角色库");
  expect(markup).toContain("将保存 1 张项目内参考图");
});

test("未配置角色库时显示错误并提供重新选择文件夹入口", () => {
  const markup = renderWorkspace({
    snapshot: { configured: false, libraryName: null, entries: [] },
    problemCode: "character_library.unavailable",
  });

  expect(markup).toContain("建立本地角色库");
  expect(markup).toContain("无法更新本地角色库");
  expect(markup).toContain("选择角色库文件夹…");
  expect(markup).not.toContain("导入到当前项目");
});

test("只将已确认的主角状态列为可发布角色", () => {
  expect(characterLibraryProjectRoles(characterDesigns.catalog)).toEqual([
    {
      characterDesignId: "character_design_young",
      characterName: "阿青",
      stateLabel: "初入江湖",
      referenceCount: 1,
    },
  ]);
  expect(
    characterLibraryProjectRoles({
      ...characterDesigns.catalog!,
      characterDesigns: [
        { ...characterDesigns.catalog!.characterDesigns[0]!, approvalStatus: "unapproved" },
      ],
    }),
  ).toEqual([]);
});

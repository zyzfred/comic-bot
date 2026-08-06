import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import type {
  CharacterDesignsSnapshot,
  CharacterIdentityInvalidationImpact,
} from "../shared/character-design-contract";
import {
  addStateControlInstanceKey,
  characterStateCardInstanceKey,
  CharacterDesignWorkspace,
  textIdentityCardInstanceKey,
} from "./character-design-workspace";

const emptySnapshot: CharacterDesignsSnapshot = {
  sourceId: "source_fixture",
  status: "empty",
  catalog: null,
  problem: null,
};

const unapprovedSnapshot: CharacterDesignsSnapshot = {
  sourceId: "source_fixture",
  status: "unapproved",
  catalog: {
    schemaVersion: 1,
    projectId: "project_fixture",
    sourceId: "source_fixture",
    sourceSha256: "source-sha",
    analysisSha256: "analysis-sha",
    agentRunId: "run_fixture",
    revision: 3,
    protagonists: [
      {
        id: "protagonist_aqing",
        name: "阿青",
        aliases: ["青儿"],
        states: [
          {
            id: "state_young",
            label: "少年",
            triggerDescription: "故事开篇至离开山村",
            ageDescription: "十六岁",
            clothingDescription: "靛青短衫",
            formDescription: "清瘦，目光坚定",
            characterDesignId: "design_aqing_young",
          },
        ],
      },
    ],
    characterDesigns: [
      {
        id: "design_aqing_young",
        stateId: "state_young",
        identityPrompt: "清瘦的东方少年，黑色束发，靛青短衫",
        referencePrompt:
          "2D 中国仙侠风，身高：修长；职业：游侠；气质：清峻；性格：坚韧；年龄：十六岁；面部特征：清瘦、黑色束发；服化道：靛青短衫与竹剑。白色背景，正面，全身，完整双脚，居中，无文字，无水印。",
        negativePrompt: "现代服饰",
        localReferences: [
          {
            id: "reference_aqing_young_1",
            relativePath: "references/aqing-young.png",
            sha256: "reference-sha",
            mediaType: "image/png",
          },
        ],
        approvalStatus: "unapproved",
        userEdited: false,
      },
    ],
    textIdentities: [
      {
        id: "identity_guard",
        kind: "supporting_character",
        name: "守门人",
        aliases: [],
        description: "年迈守门人，灰色粗布长袍",
        negativeDescription: "盔甲",
        approvalStatus: "unapproved",
        userEdited: false,
      },
    ],
  },
  problem: null,
};

const downstreamImpact: CharacterIdentityInvalidationImpact = {
  promptIds: ["prompt_1"],
  imageJobIds: ["image_job_1", "image_job_2"],
  candidateSelectionIds: ["selection_1"],
  renderIds: ["render_1"],
};

function renderWorkspace(
  overrides: Partial<Parameters<typeof CharacterDesignWorkspace>[0]> = {},
) {
  return renderToStaticMarkup(
    createElement(CharacterDesignWorkspace, {
      sourceOptions: [{ id: "source_fixture", label: "第一集.txt" }],
      selectedSourceId: "source_fixture",
      snapshot: emptySnapshot,
      loading: false,
      running: false,
      mutating: false,
      generationReady: true,
      problemCode: null,
      invalidation: null,
      selectedIdentity: null,
      referencePreviews: {},
      onSelectSource: vi.fn(),
      onGenerate: vi.fn(),
      onCreateManual: vi.fn(),
      onReload: vi.fn(),
      onOpenSettings: vi.fn(),
      onChange: vi.fn(),
      onImportReference: vi.fn(),
      onGenerateReference: vi.fn(),
      onContinueReference: vi.fn(),
      onAbandonReference: vi.fn(),
      onRetryReferencePreviews: vi.fn(),
      onSelectIdentity: vi.fn(),
      ...overrides,
    }),
  );
}

test("an empty Character Designs workspace explains the gate and offers one generation action", () => {
  const markup = renderWorkspace();

  expect(markup).toContain('role="region"');
  expect(markup).toContain('aria-label="角色设计工作区"');
  expect(markup).toContain("先建立角色身份");
  expect(markup).toContain("剧本分析完成后，生成主角状态和文字身份。");
  expect(markup).toContain(">从剧本提取<");
  expect(markup).toContain(">手工建立角色<");
  expect(markup).not.toContain("Codex");
  expect(markup).not.toContain("Kimi");
});

test("角色与文字身份界面不显示反向提示词或排除描述", () => {
  const markup = renderWorkspace({ snapshot: unapprovedSnapshot });

  expect(markup).not.toContain("排除描述");
  expect(markup).not.toContain("反向提示词");
  expect(markup).not.toContain("identity-negative-description");
});

test("generation stays gated until the selected script analysis is complete", () => {
  const markup = renderWorkspace({ generationReady: false });

  expect(markup).toContain("请先完成剧本分析，再生成角色。");
  expect(markup).toContain("disabled");
});

test("an unapproved catalog exposes protagonist state controls, visual references, and text-only supporting identities", () => {
  const markup = renderWorkspace({
    snapshot: unapprovedSnapshot,
    selectedIdentity: { kind: "character_design", id: "design_aqing_young" },
    referencePreviews: {
      reference_aqing_young_1: {
        status: "ready",
        url: "blob:reference-aqing-young-1",
      },
    },
  });

  expect(markup).toContain("2 项待确认");
  expect(markup).toContain("阿青");
  expect(markup).toContain("少年");
  expect(markup).toContain("故事开篇至离开山村");
  expect(markup).toContain("清瘦的东方少年，黑色束发，靛青短衫");
  expect(markup).toContain("角色生成提示词");
  expect(markup).toContain("白色背景，正面，全身");
  expect(markup).toContain("不会用于分镜候选图");
  expect(markup).toContain("保存状态");
  expect(markup).toContain("保存提示词");
  expect(markup).toContain("确认设计");
  expect(markup).toContain("添加状态");
  expect(markup).toContain("移除状态");
  expect(markup).toContain("选择参考图…");
  expect(markup).toContain('alt="阿青 · 少年 · 参考图 1"');
  expect(markup).toContain('src="blob:reference-aqing-young-1"');
  expect(markup).toContain("文字身份");
  expect(markup).toContain("守门人");
  expect(markup).toContain("年迈守门人，灰色粗布长袍");
  expect(markup.match(/选择参考图…/g)).toHaveLength(1);
});

test("a ready catalog and precise downstream impact stay user-facing", () => {
  const readySnapshot: CharacterDesignsSnapshot = {
    ...unapprovedSnapshot,
    status: "ready",
    catalog: {
      ...unapprovedSnapshot.catalog!,
      characterDesigns: unapprovedSnapshot.catalog!.characterDesigns.map(
        (design) => ({ ...design, approvalStatus: "approved" as const }),
      ),
      textIdentities: unapprovedSnapshot.catalog!.textIdentities.map(
        (identity) => ({ ...identity, approvalStatus: "approved" as const }),
      ),
    },
  };
  const markup = renderWorkspace({
    snapshot: readySnapshot,
    invalidation: downstreamImpact,
  });

  expect(markup).toContain("角色设计已就绪");
  expect(markup).toContain(
    "1 条提示词、2 项图片任务、1 个候选选择、1 个成片需要重新生成。",
  );
  expect(markup).not.toContain("prompt_1");
  expect(markup).not.toContain("image_job_1");
  expect(markup).not.toContain("render_1");
});

test("a selected state renders only four previews from a maximum reference catalog", () => {
  const references = Array.from({ length: 64 }, (_, index) => ({
    id: `reference_aqing_${index + 1}`,
    relativePath: `references/aqing-${index + 1}.png`,
    sha256: (index + 1).toString(16).padStart(64, "0"),
    mediaType: "image/png" as const,
  }));
  const snapshot: CharacterDesignsSnapshot = {
    ...unapprovedSnapshot,
    catalog: {
      ...unapprovedSnapshot.catalog!,
      characterDesigns: [
        {
          ...unapprovedSnapshot.catalog!.characterDesigns[0]!,
          localReferences: references,
        },
      ],
    },
  };
  const markup = renderWorkspace({
    snapshot,
    selectedIdentity: { kind: "character_design", id: "design_aqing_young" },
    referencePreviews: Object.fromEntries(
      references.map(({ id }) => [
        id,
        { status: "ready" as const, url: `blob:${id}` },
      ]),
    ),
  });

  expect(markup.match(/class="character-reference-card/g)).toHaveLength(4);
  expect(markup).toContain('role="tablist"');
  expect(markup.match(/role="tab"/g)).toHaveLength(4);
  expect(markup).toContain('aria-selected="true"');
  expect(markup).toContain('role="tabpanel"');
  expect(markup).toContain(
    'data-review-reference-id="reference_aqing_1"',
  );
  expect(markup).toContain('data-reference-orientation="portrait"');
  expect(markup).toContain('aria-expanded="false"');
  expect(markup).toContain("另有 60 张参考图未展开。");
  expect(markup).not.toContain('src="blob:reference_aqing_5"');
});

test("a failed Character Reference preview explains the failure and offers retry", () => {
  const markup = renderWorkspace({
    snapshot: unapprovedSnapshot,
    selectedIdentity: { kind: "character_design", id: "design_aqing_young" },
    referencePreviews: {
      reference_aqing_young_1: { status: "failed" },
    },
    onRetryReferencePreviews: vi.fn(),
  });

  expect(markup).toContain("无法读取预览。");
  expect(markup).toContain("重试");
  expect(markup).not.toContain("正在读取预览…");
  expect(markup).toContain('id="character-reference-tab-reference_aqing_young_1"');
  expect(markup).toContain('role="tab"');
  expect(markup).toContain(
    'aria-controls="character-reference-panel"',
  );
  expect(markup).toContain(
    'aria-labelledby="character-reference-tab-reference_aqing_young_1"',
  );
});

test("the current Local Reference remains visible and explicitly labeled when it is outside the first four", () => {
  const references = Array.from({ length: 6 }, (_, index) => ({
    id: `reference_aqing_${index + 1}`,
    relativePath: `references/aqing-${index + 1}.png`,
    sha256: (index + 1).toString(16).padStart(64, "0"),
    mediaType: "image/png" as const,
  }));
  const currentReference = references[5]!;
  const snapshot: CharacterDesignsSnapshot = {
    ...unapprovedSnapshot,
    catalog: {
      ...unapprovedSnapshot.catalog!,
      characterDesigns: [
        {
          ...unapprovedSnapshot.catalog!.characterDesigns[0]!,
          localReferences: references,
          selectedLocalReferenceId: currentReference.id,
        },
      ],
    },
  };

  const markup = renderWorkspace({
    snapshot,
    selectedIdentity: { kind: "character_design", id: "design_aqing_young" },
    referencePreviews: Object.fromEntries(
      references.map(({ id }) => [
        id,
        { status: "ready" as const, url: `blob:${id}` },
      ]),
    ),
  });

  expect(markup.match(/class="character-reference-card/g)).toHaveLength(4);
  expect(markup).toContain(`src="blob:${currentReference.id}"`);
  expect(markup).not.toContain('src="blob:reference_aqing_4"');
  expect(markup).toContain('alt="阿青 · 少年 · 参考图 6"');
  expect(markup).toContain("当前使用");
  expect(markup).toContain('data-selected="true"');
});

test("form instance keys preserve drafts across persisted content updates and reset only for a new scope or identity", () => {
  const catalog = unapprovedSnapshot.catalog!;
  const protagonist = catalog.protagonists[0]!;
  const state = protagonist.states[0]!;
  const design = catalog.characterDesigns[0]!;
  const identity = catalog.textIdentities[0]!;
  const stateKey = characterStateCardInstanceKey(
    catalog,
    protagonist,
    state,
    design,
  );
  const identityKey = textIdentityCardInstanceKey(catalog, identity);
  const addKey = addStateControlInstanceKey(catalog, protagonist);
  const catalogAfterAnotherCardUpdate = {
    ...catalog,
    revision: catalog.revision + 1,
  };

  expect(
    characterStateCardInstanceKey(
      catalogAfterAnotherCardUpdate,
      protagonist,
      state,
      design,
    ),
  ).toBe(stateKey);
  expect(
    textIdentityCardInstanceKey(catalogAfterAnotherCardUpdate, identity),
  ).toBe(identityKey);
  expect(
    characterStateCardInstanceKey(
      { ...catalog, projectId: "project_other" },
      protagonist,
      state,
      design,
    ),
  ).not.toBe(stateKey);
  expect(
    characterStateCardInstanceKey(
      { ...catalog, sourceId: "source_other" },
      protagonist,
      state,
      design,
    ),
  ).not.toBe(stateKey);
  expect(
    characterStateCardInstanceKey(catalog, protagonist, {
      ...state,
      label: "青年",
    }, design),
  ).toBe(stateKey);
  expect(
    characterStateCardInstanceKey(catalog, protagonist, state, {
      ...design,
      identityPrompt: "外部更新的形象",
    }),
  ).toBe(stateKey);
  expect(
    textIdentityCardInstanceKey(catalog, {
      ...identity,
      description: "外部更新的文字身份",
    }),
  ).toBe(identityKey);
  expect(
    textIdentityCardInstanceKey(
      { ...catalog, projectId: "project_other" },
      identity,
    ),
  ).not.toBe(identityKey);
  expect(
    textIdentityCardInstanceKey(
      { ...catalog, sourceId: "source_other" },
      identity,
    ),
  ).not.toBe(identityKey);
  expect(
    addStateControlInstanceKey(
      { ...catalog, projectId: "project_other" },
      protagonist,
    ),
  ).not.toBe(addKey);
  expect(
    addStateControlInstanceKey(
      { ...catalog, sourceId: "source_other" },
      protagonist,
    ),
  ).not.toBe(addKey);
});

test("a stale catalog is never presented as ready and disables every mutation path", () => {
  const markup = renderWorkspace({
    snapshot: {
      ...unapprovedSnapshot,
      status: "stale",
      catalog: {
        ...unapprovedSnapshot.catalog!,
        characterDesigns: unapprovedSnapshot.catalog!.characterDesigns.map(
          (design) => ({ ...design, approvalStatus: "approved" as const }),
        ),
        textIdentities: unapprovedSnapshot.catalog!.textIdentities.map(
          (identity) => ({ ...identity, approvalStatus: "approved" as const }),
        ),
      },
    },
    selectedIdentity: { kind: "character_design", id: "design_aqing_young" },
    generationReady: true,
  });

  expect(markup).toContain("角色设计需要更新");
  expect(markup).toContain("请重新生成后再继续编辑。");
  expect(markup).toContain(">重新生成<");
  expect(markup).toContain("需要更新");
  expect(markup).not.toContain("角色设计已就绪");
  expect(markup.match(/disabled=""/g)?.length ?? 0).toBeGreaterThan(5);
});

test("a failed catalog offers retry while keeping the old catalog read-only", () => {
  const markup = renderWorkspace({
    snapshot: { ...unapprovedSnapshot, status: "failed" },
    problemCode: "character_designs.run_failed",
    selectedIdentity: { kind: "character_design", id: "design_aqing_young" },
  });

  expect(markup).toContain("无法生成角色设计");
  expect(markup).toContain("旧内容仅供查看。请再试一次。");
  expect(markup).toContain(">再试一次<");
  expect(markup).toContain("生成失败");
});

test("an ineligible production Agent routes Character recovery only to Agent settings", () => {
  const markup = renderWorkspace({
    snapshot: { ...unapprovedSnapshot, status: "failed" },
    problemCode: "agent.cli_production_unavailable",
    selectedIdentity: { kind: "character_design", id: "design_aqing_young" },
  });

  expect(markup).toContain("无法用于生产任务");
  expect(markup).toContain(
    "当前命令行程序不可用于生产任务。请选择已通过生产检查的 Codex；Kimi 与自定义 CLI 仍可用于 Agent 控制台。",
  );
  expect(markup).toContain(">打开 Agent 设置<");
  expect(markup).not.toContain(">再试一次<");
  expect(markup).not.toContain("agent.cli_production_unavailable");
});

test("a mutation or reference-generation failure stays visible above a non-empty catalog and offers reload", () => {
  const mutationMarkup = renderWorkspace({
    snapshot: unapprovedSnapshot,
    problemCode: "character_designs.change_failed",
  });
  const importMarkup = renderWorkspace({
    snapshot: unapprovedSnapshot,
    problemCode: "character_reference.import_failed",
  });

  expect(mutationMarkup).toContain("无法保存角色更改");
  expect(mutationMarkup).toContain("更改仍保留在编辑器中。请刷新后再试。");
  expect(mutationMarkup).toContain(">刷新<");
  expect(mutationMarkup).toContain("阿青");
  expect(importMarkup).toContain("角色参考图未完成");
  expect(importMarkup).toContain(">刷新<");
  expect(importMarkup).toContain("阿青");
});

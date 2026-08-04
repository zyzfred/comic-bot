import {
  createElement,
  type Dispatch,
  type ReactElement,
  type ReactNode,
  type SetStateAction,
} from "react";
import { beforeEach, expect, test, vi } from "vitest";

import type {
  CharacterDesignCatalogChange,
  CharacterDesignsSnapshot,
  ManualCharacterDesignDraft,
} from "../shared/character-design-contract";

const hookHarness = vi.hoisted(() => ({
  activeComponent: null as string | null,
  cursor: 0,
  states: new Map<string, unknown[]>(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: <T>(initialState: T | (() => T)) => {
      const component = hookHarness.activeComponent;
      if (component === null) {
        throw new Error();
      }
      let values = hookHarness.states.get(component);
      if (values === undefined) {
        values = [];
        hookHarness.states.set(component, values);
      }
      const index = hookHarness.cursor;
      hookHarness.cursor += 1;
      if (!(index in values)) {
        values[index] =
          typeof initialState === "function"
            ? (initialState as () => T)()
            : initialState;
      }
      const setState: Dispatch<SetStateAction<T>> = (next) => {
        const current = values![index] as T;
        values![index] =
          typeof next === "function"
            ? (next as (value: T) => T)(current)
            : next;
      };
      return [values[index] as T, setState] as const;
    },
  };
});

import { CharacterDesignWorkspace } from "./character-design-workspace";

const initialSnapshot: CharacterDesignsSnapshot = {
  sourceId: "source_fixture",
  status: "unapproved",
  problem: null,
  catalog: {
    schemaVersion: 1,
    projectId: "project_fixture",
    sourceId: "source_fixture",
    sourceSha256: "a".repeat(64),
    analysisSha256: "b".repeat(64),
    agentRunId: "agent_run_fixture",
    revision: 3,
    protagonists: [
      {
        id: "protagonist_aqing",
        name: "阿青",
        aliases: [],
        states: [
          {
            id: "character_state_young",
            label: "少年",
            triggerDescription: "离开山村前",
            ageDescription: "十六岁",
            clothingDescription: "靛青短衫",
            formDescription: "清瘦",
            characterDesignId: "character_design_young",
          },
        ],
      },
    ],
    characterDesigns: [
      {
        id: "character_design_young",
        stateId: "character_state_young",
        identityPrompt: "黑色束发，靛青短衫",
        localReferences: [],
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
        description: "年迈守门人",
        negativeDescription: "盔甲",
        approvalStatus: "unapproved",
        userEdited: false,
      },
    ],
  },
};

beforeEach(() => {
  hookHarness.activeComponent = null;
  hookHarness.cursor = 0;
  hookHarness.states.clear();
});

test("批准形象会保存当前提示词，并保留同卡片未保存的状态草稿", () => {
  const changes: CharacterDesignCatalogChange[] = [];
  let snapshot = initialSnapshot;
  const render = () => renderWorkspace(snapshot, changes);

  let tree = render();
  changeControl(tree, "state-label", "青年");
  tree = render();
  changeControl(tree, "identity-prompt", "黑色高束发，深青劲装");
  tree = render();
  clickButton(tree, "确认设计");

  expect(changes).toEqual([
    {
      type: "character_design.set",
      characterDesignId: "character_design_young",
      identityPrompt: "黑色高束发，深青劲装",
      negativePrompt: null,
      approvalStatus: "approved",
    },
  ]);

  snapshot = {
    ...snapshot,
    catalog: {
      ...snapshot.catalog!,
      revision: 4,
      characterDesigns: snapshot.catalog!.characterDesigns.map((design) => ({
        ...design,
        identityPrompt: "黑色高束发，深青劲装",
        approvalStatus: "approved" as const,
        userEdited: true,
      })),
    },
  };
  tree = render();
  expect(controlValue(tree, "state-label")).toBe("青年");
  expect(controlValue(tree, "identity-prompt")).toBe("黑色高束发，深青劲装");
});

test("角色参考图提示词单独保存，且不会改写分镜身份提示词", () => {
  const changes: CharacterDesignCatalogChange[] = [];
  const snapshot: CharacterDesignsSnapshot = {
    ...initialSnapshot,
    catalog: {
      ...initialSnapshot.catalog!,
      characterDesigns: initialSnapshot.catalog!.characterDesigns.map(
        (design) => ({
          ...design,
          referencePrompt:
            "2D 中国仙侠风，白色背景，正面，全身，完整双脚，居中。",
        }),
      ),
    },
  };

  let tree = renderWorkspace(snapshot, changes);
  changeControl(
    tree,
    "reference-prompt",
    "2D 中国仙侠风，白色背景，正面，全身，完整双脚，居中，无文字。",
  );
  tree = renderWorkspace(snapshot, changes);
  submitForm(tree, "角色生成提示词");

  expect(changes).toEqual([
    {
      type: "character_design.set",
      characterDesignId: "character_design_young",
      identityPrompt: "黑色束发，靛青短衫",
      negativePrompt: null,
      referencePrompt:
        "2D 中国仙侠风，白色背景，正面，全身，完整双脚，居中，无文字。",
    },
  ]);
});

test("批准文字身份会保存当前描述而不会恢复旧文本", () => {
  const changes: CharacterDesignCatalogChange[] = [];
  let tree = renderWorkspace(initialSnapshot, changes);
  changeControl(tree, "identity-description", "左眉有疏的年迈守门人");
  tree = renderWorkspace(initialSnapshot, changes);
  changeControl(tree, "identity-negative-description", "无盔甲，无现代服饰");
  tree = renderWorkspace(initialSnapshot, changes);
  clickButton(tree, "确认身份");

  expect(changes).toEqual([
    {
      type: "text_identity.set",
      textIdentityId: "identity_guard",
      description: "左眉有疏的年迈守门人",
      negativeDescription: "无盔甲，无现代服饰",
      approvalStatus: "approved",
    },
  ]);
});

test("一键确认会原子批准其余配角、场景与道具", () => {
  const changes: CharacterDesignCatalogChange[] = [];
  const tree = renderWorkspace(initialSnapshot, changes);

  clickButton(tree, "一键确认其余 1 项");

  expect(changes).toEqual([{ type: "text_identities.approve_all" }]);
});

test("新状态分别保存年龄、服装、形态和独立身份提示词", () => {
  const changes: CharacterDesignCatalogChange[] = [];
  let tree = renderWorkspace(initialSnapshot, changes);
  clickButton(tree, "添加状态");
  tree = renderWorkspace(initialSnapshot, changes);
  changeControl(tree, "new-state-label", "成年");
  tree = renderWorkspace(initialSnapshot, changes);
  changeControl(tree, "new-state-trigger", "返回山村后");
  tree = renderWorkspace(initialSnapshot, changes);
  changeControl(tree, "new-state-age", "二十四岁");
  tree = renderWorkspace(initialSnapshot, changes);
  changeControl(tree, "new-state-identity-prompt", "黑色高束发，目光沉稳");
  tree = renderWorkspace(initialSnapshot, changes);
  submitForm(tree, "新状态");

  expect(changes).toHaveLength(1);
  expect(changes[0]).toMatchObject({
    type: "protagonist_state.add",
    protagonistId: "protagonist_aqing",
    state: {
      label: "成年",
      triggerDescription: "返回山村后",
      ageDescription: "二十四岁",
    },
    characterDesign: {
      identityPrompt: "黑色高束发，目光沉稳",
      approvalStatus: "unapproved",
      userEdited: true,
    },
  });
  if (changes[0]?.type !== "protagonist_state.add") {
    throw new Error();
  }
  expect(changes[0].state).not.toHaveProperty("clothingDescription");
  expect(changes[0].state).not.toHaveProperty("formDescription");
  expect(changes[0].characterDesign.identityPrompt).not.toBe(
    changes[0].state.ageDescription,
  );
});

test("手工建立第一位角色不会调用剧本提取，并保留独立的角色生成提示词", () => {
  const creates: ManualCharacterDesignDraft[] = [];
  const emptySnapshot: CharacterDesignsSnapshot = {
    sourceId: "source_fixture",
    status: "empty",
    catalog: null,
    problem: null,
  };
  const render = () =>
    renderWorkspace(emptySnapshot, [], {
      selectedIdentity: null,
      onCreateManual: (draft) => creates.push(draft),
    });

  let tree = render();
  clickButton(tree, "手工建立角色");
  tree = render();
  changeControl(tree, "manual-character-name", "阿青");
  tree = render();
  changeControl(tree, "manual-state-label", "初入江湖");
  tree = render();
  changeControl(tree, "manual-state-trigger", "第一集至拜入宗门前");
  tree = render();
  changeControl(tree, "manual-state-age", "十六岁");
  tree = render();
  changeControl(tree, "manual-identity-prompt", "清瘦少年，黑色束发，背负竹剑");
  tree = render();
  changeControl(
    tree,
    "manual-reference-prompt",
    "2D 中国仙侠风，白色背景，正面，全身站姿，完整脚部，人物居中，无文字，无水印",
  );
  tree = render();
  submitForm(tree, "手工建立角色");

  expect(creates).toEqual([
    {
      name: "阿青",
      stateLabel: "初入江湖",
      triggerDescription: "第一集至拜入宗门前",
      ageDescription: "十六岁",
      identityPrompt: "清瘦少年，黑色束发，背负竹剑",
      referencePrompt:
        "2D 中国仙侠风，白色背景，正面，全身站姿，完整脚部，人物居中，无文字，无水印",
    },
  ]);
});

test("新状态未填年龄、服装或形态时保留草稿并说明如何继续", () => {
  const changes: CharacterDesignCatalogChange[] = [];
  let tree = renderWorkspace(initialSnapshot, changes);
  clickButton(tree, "添加状态");
  tree = renderWorkspace(initialSnapshot, changes);
  changeControl(tree, "new-state-label", "成年");
  tree = renderWorkspace(initialSnapshot, changes);
  changeControl(tree, "new-state-trigger", "返回山村后");
  tree = renderWorkspace(initialSnapshot, changes);
  changeControl(tree, "new-state-identity-prompt", "黑色高束发，目光沉稳");
  tree = renderWorkspace(initialSnapshot, changes);
  submitForm(tree, "新状态");
  tree = renderWorkspace(initialSnapshot, changes);

  expect(changes).toEqual([]);
  expect(textContent(tree)).toContain("请至少填写年龄、服装或形态中的一项。");
  expect(controlValue(tree, "new-state-label")).toBe("成年");
  expect(controlValue(tree, "new-state-identity-prompt")).toBe(
    "黑色高束发，目光沉稳",
  );
});

test("参考图预览失败时用户可以直接重试", () => {
  const retry = vi.fn();
  const snapshot: CharacterDesignsSnapshot = {
    ...initialSnapshot,
    catalog: {
      ...initialSnapshot.catalog!,
      characterDesigns: initialSnapshot.catalog!.characterDesigns.map(
        (design) => ({
          ...design,
          localReferences: [
            {
              id: "local_reference_young_1",
              relativePath:
                "characters/references/character_design_young/reference.png",
              sha256: "c".repeat(64),
              mediaType: "image/png" as const,
            },
          ],
        }),
      ),
    },
  };
  const tree = renderWorkspace(snapshot, [], {
    referencePreviews: {
      local_reference_young_1: { status: "failed" },
    },
    onRetryReferencePreviews: retry,
  });

  clickButton(tree, "重试");
  expect(retry).toHaveBeenCalledOnce();
});

test("角色参考图默认使用首张成功候选，并可切换到任一已返回候选", () => {
  const changes: CharacterDesignCatalogChange[] = [];
  const references = [1, 2, 3, 4].map((index) => ({
    id: `local_reference_young_${index}`,
    relativePath:
      `characters/references/character_design_young/` +
      `reference-${index}.png`,
    sha256: String(index).repeat(64),
    mediaType: "image/png" as const,
  }));
  const snapshot: CharacterDesignsSnapshot = {
    ...initialSnapshot,
    catalog: {
      ...initialSnapshot.catalog!,
      characterDesigns: initialSnapshot.catalog!.characterDesigns.map(
        (design) => ({ ...design, localReferences: references }),
      ),
    },
  };

  const tree = renderWorkspace(snapshot, changes, {
    referencePreviews: Object.fromEntries(
      references.map((reference) => [
        reference.id,
        { status: "ready" as const, url: `blob:${reference.id}` },
      ]),
    ),
  });

  expect(textContent(tree)).toContain("参考图 1");
  expect(textContent(tree)).toContain("参考图 2");
  expect(textContent(tree)).toContain("参考图 3");
  expect(textContent(tree)).toContain("参考图 4");
  expect(textContent(tree)).toContain("当前使用");

  clickButton(tree, "使用此图");

  expect(changes).toEqual([
    {
      type: "character_design.reference.select",
      characterDesignId: "character_design_young",
      localReferenceId: "local_reference_young_2",
    },
  ]);
});

test("已确认角色在提交前显示项目当前即梦模型，并只提交该角色状态", () => {
  const generateReference = vi.fn();
  const snapshot: CharacterDesignsSnapshot = {
    ...initialSnapshot,
    catalog: {
      ...initialSnapshot.catalog!,
      characterDesigns: initialSnapshot.catalog!.characterDesigns.map(
        (design) => ({ ...design, approvalStatus: "approved" as const }),
      ),
    },
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        model: "jimeng-4.0",
        inputMatchesCurrent: true,
        status: "not_started",
        prompt:
          "黑色束发，靛青短衫；2D 中国仙侠风，白色背景，正面，全身站姿，完整脚部，人物居中，无文字，无水印",
        negativePrompt: "侧身，半身，裁切脚部，复杂背景，文字，水印，多角色",
        attempts: 0,
        generatedReferenceCount: 0,
        interaction: null,
        problem: null,
      },
    ],
  };
  const tree = renderWorkspace(snapshot, [], {
    onGenerateReference: generateReference,
  });

  expect(textContent(tree)).toContain("项目当前模型：jimeng-4.0");
  expect(textContent(tree)).toContain("最终角色提示词");
  expect(controlValue(tree, "character-reference-generation-prompt")).toContain(
    "白色背景，正面，全身站姿",
  );
  clickButton(tree, "生成角色参考图");
  expect(generateReference).toHaveBeenCalledWith("character_design_young");
});

test("已生成参考图后修改未保存的提示词时，必须重新保存并确认", () => {
  const snapshot: CharacterDesignsSnapshot = {
    ...initialSnapshot,
    catalog: {
      ...initialSnapshot.catalog!,
      characterDesigns: initialSnapshot.catalog!.characterDesigns.map(
        (design) => ({ ...design, approvalStatus: "approved" as const }),
      ),
    },
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        model: "jimeng-4.0",
        inputMatchesCurrent: true,
        status: "succeeded",
        prompt:
          "黑色束发，靛青短衫；2D 中国仙侠风，白色背景，正面，全身站姿，完整脚部，人物居中，无文字，无水印",
        negativePrompt: "侧身，半身，裁切脚部，复杂背景，文字，水印，多角色",
        attempts: 1,
        generatedReferenceCount: 1,
        interaction: null,
        problem: null,
      },
    ],
  };

  let tree = renderWorkspace(snapshot, []);
  changeControl(tree, "reference-prompt", "白衣剑修，神情冷峻");
  tree = renderWorkspace(snapshot, []);

  expect(controlValue(tree, "character-reference-generation-prompt")).toContain(
    "白衣剑修，神情冷峻",
  );
  expect(textContent(tree)).toContain("先保存并确认角色设计，再生成参考图。");
  expect(textContent(tree)).not.toContain("已保存 1 张项目内参考图。");
});

test("失败的角色参考图只在用户明确操作后提供重新生成", () => {
  const regenerateReference = vi.fn();
  const snapshot: CharacterDesignsSnapshot = {
    ...initialSnapshot,
    catalog: {
      ...initialSnapshot.catalog!,
      characterDesigns: initialSnapshot.catalog!.characterDesigns.map(
        (design) => ({ ...design, approvalStatus: "approved" as const }),
      ),
    },
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        model: "jimeng-4.0",
        inputMatchesCurrent: true,
        status: "failed",
        prompt: "已确认角色提示词",
        negativePrompt: "排除项",
        attempts: 1,
        generatedReferenceCount: 0,
        interaction: null,
        problem: {
          code: "character_reference.result_invalid",
          retryable: false,
        },
      },
    ],
  };

  const tree = renderWorkspace(snapshot, [], {
    onGenerateReference: regenerateReference,
  });

  expect(textContent(tree)).toContain(
    "尚未提交即梦任务。可手动重新生成。",
  );
  clickButton(tree, "重新生成角色参考图");
  expect(regenerateReference).toHaveBeenCalledWith("character_design_young");
});

test("已提交后的角色参考图失败不提供新的生成操作", () => {
  const snapshot: CharacterDesignsSnapshot = {
    ...initialSnapshot,
    catalog: {
      ...initialSnapshot.catalog!,
      characterDesigns: initialSnapshot.catalog!.characterDesigns.map(
        (design) => ({ ...design, approvalStatus: "approved" as const }),
      ),
    },
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        model: "jimeng-4.0",
        inputMatchesCurrent: true,
        status: "failed",
        prompt: "已确认角色提示词",
        negativePrompt: "排除项",
        attempts: 1,
        generatedReferenceCount: 0,
        interaction: null,
        problem: {
          code: "character_reference.generation_failed",
          retryable: true,
        },
      },
    ],
  };

  const tree = renderWorkspace(snapshot, []);

  expect(textContent(tree)).toContain("本次未生成参考图。请修改提示词后重新提交。");
  expect(
    allNodes(tree).some(
      (node) =>
        node.type === "button" &&
        textContent(node.children).endsWith("重新生成角色参考图"),
    ),
  ).toBe(false);
});

test("角色参考图等待浏览器验证时只提供显式继续操作", () => {
  const continueReference = vi.fn();
  const snapshot: CharacterDesignsSnapshot = {
    ...initialSnapshot,
    catalog: {
      ...initialSnapshot.catalog!,
      characterDesigns: initialSnapshot.catalog!.characterDesigns.map(
        (design) => ({ ...design, approvalStatus: "approved" as const }),
      ),
    },
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        model: "jimeng-4.0",
        inputMatchesCurrent: true,
        status: "waiting_for_user",
        prompt: "已确认角色提示词",
        negativePrompt: "排除项",
        attempts: 1,
        generatedReferenceCount: 0,
        interaction: "verification_required",
        problem: null,
      },
    ],
  };
  const tree = renderWorkspace(snapshot, [], {
    onContinueReference: continueReference,
  });

  expect(textContent(tree)).toContain("请在应用专属浏览器完成验证后继续。");
  expect(textContent(tree)).not.toContain("结束旧任务并重新编辑");
  clickButton(tree, "继续浏览器验证");
  expect(continueReference).toHaveBeenCalledWith("character_design_young");
});

test("角色参考图恢复时明确检查已有任务，不把检查说成再次生成", () => {
  const continueReference = vi.fn();
  const snapshot: CharacterDesignsSnapshot = {
    ...initialSnapshot,
    catalog: {
      ...initialSnapshot.catalog!,
      characterDesigns: initialSnapshot.catalog!.characterDesigns.map(
        (design) => ({ ...design, approvalStatus: "approved" as const }),
      ),
    },
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        model: "jimeng-4.0",
        inputMatchesCurrent: true,
        status: "waiting_for_user",
        prompt: "已确认角色提示词",
        negativePrompt: "排除项",
        attempts: 1,
        generatedReferenceCount: 0,
        interaction: "recovery_required",
        recoveryStage: "candidate_collection",
        problem: null,
      },
    ],
  };
  const tree = renderWorkspace(snapshot, [], {
    onContinueReference: continueReference,
  });

  expect(textContent(tree)).toContain("检查角色图任务状态后继续");
  expect(textContent(tree)).toContain("安全诊断：候选图收集");
  expect(textContent(tree)).not.toContain("生成角色参考图");
  clickButton(tree, "检查即梦任务");
  expect(continueReference).toHaveBeenCalledWith("character_design_young");
});

test("未认领的角色图任务只能由用户明确结束，随后才可重新编辑", () => {
  const abandonReference = vi.fn();
  const continueReference = vi.fn();
  const snapshot: CharacterDesignsSnapshot = {
    ...initialSnapshot,
    catalog: {
      ...initialSnapshot.catalog!,
      characterDesigns: initialSnapshot.catalog!.characterDesigns.map(
        (design) => ({ ...design, approvalStatus: "approved" as const }),
      ),
    },
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        model: "jimeng-4.0",
        inputMatchesCurrent: true,
        status: "waiting_for_user",
        prompt: "已确认角色提示词",
        negativePrompt: "排除项",
        attempts: 1,
        generatedReferenceCount: 0,
        interaction: "recovery_required",
        problem: null,
      },
    ],
  };
  const tree = renderWorkspace(snapshot, [], {
    onContinueReference: continueReference,
    onAbandonReference: abandonReference,
  });

  expect(textContent(tree)).toContain(
    "未找到可安全认领的旧任务。结束后可重新编辑角色，且不会再次提交即梦任务。",
  );
  expect(control(tree, "identity-prompt").props.disabled).toBe(true);
  clickButton(tree, "结束旧任务并重新编辑");
  expect(abandonReference).toHaveBeenCalledWith("character_design_young");
  expect(continueReference).not.toHaveBeenCalled();
});

test("已有角色图任务与当前提示词不一致时允许恢复原提示词，但不提供继续提交", () => {
  const snapshot: CharacterDesignsSnapshot = {
    ...initialSnapshot,
    catalog: {
      ...initialSnapshot.catalog!,
      characterDesigns: initialSnapshot.catalog!.characterDesigns.map(
        (design) => ({ ...design, approvalStatus: "approved" as const }),
      ),
    },
    referenceGenerations: [
      {
        characterDesignId: "character_design_young",
        model: "jimeng-4.0",
        inputMatchesCurrent: false,
        status: "waiting_for_user",
        prompt: "旧提示词",
        negativePrompt: "排除项",
        attempts: 1,
        generatedReferenceCount: 0,
        interaction: "recovery_required",
        problem: null,
      },
    ],
  };
  const tree = renderWorkspace(snapshot, []);

  expect(textContent(tree)).toContain(
    "角色提示词已变更。请恢复原提示词后检查已有任务。",
  );
  expect(control(tree, "identity-prompt").props.disabled).toBe(false);
  expect(
    allNodes(tree).some(
      (node) =>
        node.type === "button" &&
        textContent(node.children).endsWith("检查即梦任务"),
    ),
  ).toBe(false);
});

test("生产 Agent 不可用时角色工作台只打开 Agent 设置", () => {
  const openSettings = vi.fn();
  const generate = vi.fn();
  const reload = vi.fn();
  const tree = renderWorkspace({ ...initialSnapshot, status: "failed" }, [], {
    problemCode: "agent.cli_production_unavailable",
    onGenerate: generate,
    onReload: reload,
    onOpenSettings: openSettings,
  });

  clickButton(tree, "打开 Agent 设置");
  expect(openSettings).toHaveBeenCalledOnce();
  expect(generate).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});

test("即梦浏览器不可用时角色工作台打开 Agent 设置，而不冒充导入失败", () => {
  const openSettings = vi.fn();
  const reload = vi.fn();
  const tree = renderWorkspace(initialSnapshot, [], {
    problemCode: "character_reference.browser_unavailable",
    onOpenSettings: openSettings,
    onReload: reload,
  });

  expect(textContent(tree)).toContain("即梦浏览器不可用");
  expect(textContent(tree)).toContain("请在设置中检查即梦浏览器后再继续。");
  clickButton(tree, "打开 Agent 设置");
  expect(openSettings).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
});

type WorkspaceProps = Parameters<typeof CharacterDesignWorkspace>[0];

function renderWorkspace(
  snapshot: CharacterDesignsSnapshot,
  changes: CharacterDesignCatalogChange[],
  overrides: Partial<WorkspaceProps> = {},
): TestNode[] {
  const props: WorkspaceProps = {
    sourceOptions: [{ id: "source_fixture", label: "第一集.txt" }],
    selectedSourceId: "source_fixture",
    snapshot,
    loading: false,
    running: false,
    mutating: false,
    generationReady: true,
    problemCode: null,
    invalidation: null,
    selectedIdentity: {
      kind: "character_design",
      id: "character_design_young",
    },
    referencePreviews: {},
    onSelectSource: vi.fn(),
    onGenerate: vi.fn(),
    onCreateManual: vi.fn(),
    onReload: vi.fn(),
    onOpenSettings: vi.fn(),
    onChange: (change) => changes.push(change),
    onImportReference: vi.fn(),
    onGenerateReference: vi.fn(),
    onContinueReference: vi.fn(),
    onAbandonReference: vi.fn(),
    onRetryReferencePreviews: vi.fn(),
    onSelectIdentity: vi.fn(),
    ...overrides,
  };
  return resolveNode(createElement(CharacterDesignWorkspace, props), "root");
}

interface TestNode {
  type: string;
  props: Record<string, unknown>;
  children: Array<TestNode | string>;
}

function resolveNode(node: ReactNode, path: string): TestNode[] {
  if (Array.isArray(node)) {
    return node.flatMap((child, index) =>
      resolveNode(child, `${path}.${index}`),
    );
  }
  if (typeof node === "string" || typeof node === "number") {
    return [{ type: "#text", props: {}, children: [String(node)] }];
  }
  if (node === null || node === undefined || typeof node === "boolean") {
    return [];
  }
  const element = node as ReactElement<Record<string, unknown>>;
  const keyedPath = `${path}:${String(element.key ?? "unkeyed")}`;
  if (typeof element.type === "function") {
    const component = element.type as (
      props: Record<string, unknown>,
    ) => ReactNode;
    const componentPath = `${keyedPath}:${component.name || "component"}`;
    const previousComponent = hookHarness.activeComponent;
    const previousCursor = hookHarness.cursor;
    hookHarness.activeComponent = componentPath;
    hookHarness.cursor = 0;
    let rendered: ReactNode;
    try {
      rendered = component(element.props);
    } finally {
      hookHarness.activeComponent = previousComponent;
      hookHarness.cursor = previousCursor;
    }
    return resolveNode(rendered, `${componentPath}.render`);
  }
  if (typeof element.type !== "string") {
    return resolveNode(
      element.props.children as ReactNode,
      `${keyedPath}.fragment`,
    );
  }
  const children = resolveNode(
    element.props.children as ReactNode,
    `${keyedPath}.${element.type}`,
  );
  return [{ type: element.type, props: element.props, children }];
}

function allNodes(nodes: readonly TestNode[]): TestNode[] {
  return nodes.flatMap((node) => [
    node,
    ...allNodes(node.children.filter(isTestNode)),
  ]);
}

function isTestNode(value: TestNode | string): value is TestNode {
  return typeof value !== "string";
}

function control(tree: readonly TestNode[], name: string): TestNode {
  const result = allNodes(tree).find((node) => node.props.name === name);
  if (result === undefined) {
    throw new Error(`Missing form control: ${name}`);
  }
  return result;
}

function changeControl(
  tree: readonly TestNode[],
  name: string,
  value: string,
): void {
  const handler = control(tree, name).props.onChange as
    ((event: { currentTarget: { value: string } }) => void) | undefined;
  if (handler === undefined) {
    throw new Error(`Form control cannot change: ${name}`);
  }
  handler({ currentTarget: { value } });
}

function controlValue(tree: readonly TestNode[], name: string): unknown {
  return control(tree, name).props.value;
}

function clickButton(tree: readonly TestNode[], label: string): void {
  const button = allNodes(tree).find(
    (node) =>
      node.type === "button" && textContent(node.children).endsWith(label),
  );
  const handler = button?.props.onClick as (() => void) | undefined;
  if (handler === undefined) {
    throw new Error(`Missing button: ${label}`);
  }
  handler();
}

function submitForm(tree: readonly TestNode[], label: string): void {
  const form = allNodes(tree).find(
    (node) => node.type === "form" && node.props["aria-label"] === label,
  );
  const handler = form?.props.onSubmit as
    ((event: { preventDefault(): void }) => void) | undefined;
  if (handler === undefined) {
    throw new Error(`Missing form: ${label}`);
  }
  handler({ preventDefault: vi.fn() });
}

function textContent(children: readonly (TestNode | string)[]): string {
  return children
    .map((child) =>
      typeof child === "string" ? child : textContent(child.children),
    )
    .join("");
}

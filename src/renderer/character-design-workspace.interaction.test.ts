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
    useState: <T,>(initialState: T | (() => T)) => {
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
  expect(controlValue(tree, "identity-prompt")).toBe(
    "黑色高束发，深青劲装",
  );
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
  expect(textContent(tree)).toContain(
    "请至少填写年龄、服装或形态中的一项。",
  );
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

test("生产 Agent 不可用时角色工作台只打开 Agent 设置", () => {
  const openSettings = vi.fn();
  const generate = vi.fn();
  const reload = vi.fn();
  const tree = renderWorkspace(
    { ...initialSnapshot, status: "failed" },
    [],
    {
      problemCode: "agent.cli_production_unavailable",
      onGenerate: generate,
      onReload: reload,
      onOpenSettings: openSettings,
    },
  );

  clickButton(tree, "打开 Agent 设置");
  expect(openSettings).toHaveBeenCalledOnce();
  expect(generate).not.toHaveBeenCalled();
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
    return node.flatMap((child, index) => resolveNode(child, `${path}.${index}`));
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
    return resolveNode(element.props.children as ReactNode, `${keyedPath}.fragment`);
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
    | ((event: { currentTarget: { value: string } }) => void)
    | undefined;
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
    | ((event: { preventDefault(): void }) => void)
    | undefined;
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
